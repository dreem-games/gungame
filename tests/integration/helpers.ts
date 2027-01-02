/* oxlint-disable eslint/no-await-in-loop -- sequential condition polling and ordered network steps require await in loops */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import Matter from 'matter-js';
import { WebSocket } from 'ws';
import type { RawData } from 'ws';

import { createGameServer } from '../../server/GameServer.ts';
import type { GameServer, GameServerOptions, SessionEntry } from '../../server/GameServer.ts';
import type { ServerPlayer, World } from '../../server/World.ts';
import {
    BARREL_LOCAL_Y,
    BUNKER_SIZE,
    PLAYER_RADIUS,
    WALL_THICKNESS,
    WEAPON_BENCH_HEIGHT,
    WEAPON_BENCH_WIDTH
} from '../../shared/constants.ts';
import type { GameEvent, SelfState, SnapshotMessage, WelcomeMessage } from '../../shared/protocol.ts';
import { parseServerMessage } from '../../shared/validators.ts';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const SERVER_MAIN_PATH = path.join(REPO_ROOT, 'server', 'main.ts');

export function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export function withTimeoutFallback<T>(promise: Promise<T>, ms: number, fallback: () => T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback()), ms);
    });
    return Promise.race([promise, timeoutPromise]).finally(() => {
        if (timer !== null) clearTimeout(timer);
    });
}

export async function waitFor(
    predicate: () => boolean | Promise<boolean>,
    timeoutMs = 3000,
    intervalMs = 20
): Promise<void> {
    const start = performance.now();
    for (;;) {
        if (await predicate()) return;
        if (performance.now() - start > timeoutMs) {
            throw new Error(`waitFor timed out after ${timeoutMs}ms`);
        }
        await sleep(intervalMs);
    }
}

export function rawDataToString(data: RawData): string {
    if (Buffer.isBuffer(data)) return data.toString('utf8');
    if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
    return Buffer.from(data).toString('utf8');
}

export class TestClient {
    readonly ws: WebSocket;
    readonly errors: Error[] = [];
    readonly rawTypes: string[] = [];
    readonly snapshots: SnapshotMessage[] = [];
    readonly snapshotListeners = new Set<(s: SnapshotMessage) => void>();
    readonly events: GameEvent[] = [];
    welcomeCount = 0;
    snapshotCount = 0;
    baselineCount = 0;
    parseFailures = 0;
    lastWelcome: WelcomeMessage | null = null;
    lastSnapshot: SnapshotMessage | null = null;
    closeCode: number | null = null;
    closeReason = '';
    closed = false;
    readonly closePromise: Promise<{ code: number; reason: string }>;
    private closeResolve: ((v: { code: number; reason: string }) => void) | null = null;

    constructor(url: string, opts: { origin?: string; perMessageDeflate?: boolean } = {}) {
        const headers: Record<string, string> = {};
        if (opts.origin !== undefined) headers.Origin = opts.origin;
        this.ws = new WebSocket(url, {
            perMessageDeflate: opts.perMessageDeflate ?? false,
            headers
        });
        this.ws.on('error', (err: Error) => {
            this.errors.push(err);
        });
        this.closePromise = new Promise((resolve) => {
            this.closeResolve = resolve;
        });
        this.ws.on('message', (data: RawData) => {
            const text = rawDataToString(data);
            let parsedRaw: unknown;
            try {
                parsedRaw = JSON.parse(text);
            } catch {
                this.parseFailures += 1;
                this.rawTypes.push('non-json');
                return;
            }
            const msg = parseServerMessage(parsedRaw);
            if (!msg) {
                this.parseFailures += 1;
                const t =
                    typeof parsedRaw === 'object' &&
                    parsedRaw !== null &&
                    'type' in parsedRaw &&
                    typeof (parsedRaw as Record<string, unknown>).type === 'string'
                        ? String((parsedRaw as Record<string, unknown>).type)
                        : 'unknown';
                this.rawTypes.push(`unparsed:${t}`);
                return;
            }
            this.rawTypes.push(msg.type);
            if (msg.type === 'welcome') {
                this.welcomeCount += 1;
                this.lastWelcome = msg;
            } else {
                this.snapshotCount += 1;
                if (msg.baseline) this.baselineCount += 1;
                this.lastSnapshot = msg;
                this.snapshots.push(msg);
                if (this.snapshots.length > 120) this.snapshots.shift();
                for (const ev of msg.events) this.events.push(ev);
                for (const listener of this.snapshotListeners) listener(msg);
            }
        });
        this.ws.on('close', (code: number, reason: Buffer) => {
            this.closed = true;
            this.closeCode = code;
            this.closeReason = reason.toString('utf8');
            this.closeResolve?.({ code, reason: this.closeReason });
            this.closeResolve = null;
        });
    }

    get id(): string | null {
        return this.lastWelcome?.id ?? null;
    }

    get token(): string | null {
        return this.lastWelcome?.sessionToken ?? null;
    }

    get self(): SelfState | null {
        return this.lastSnapshot?.self ?? null;
    }

    sendJson(value: unknown): void {
        if (this.ws.readyState !== WebSocket.OPEN) {
            throw new Error(`sendJson on non-open socket (readyState=${this.ws.readyState})`);
        }
        this.ws.send(JSON.stringify(value));
    }

    sendRaw(text: string): void {
        if (this.ws.readyState !== WebSocket.OPEN) {
            throw new Error(`sendRaw on non-open socket (readyState=${this.ws.readyState})`);
        }
        this.ws.send(text);
    }
}

export class SocketBag {
    private readonly clients = new Set<WebSocket>();
    private readonly rawSockets = new Set<net.Socket>();
    private readonly children = new Set<ChildProcess>();
    private readonly disposers: Array<() => Promise<void> | void> = [];

    trackClient<T extends TestClient>(client: T): T {
        this.clients.add(client.ws);
        client.ws.on('close', () => this.clients.delete(client.ws));
        return client;
    }

    trackSocket<T extends WebSocket>(ws: T): T {
        ws.on('error', () => {});
        this.clients.add(ws);
        ws.on('close', () => this.clients.delete(ws));
        return ws;
    }

    trackRaw<T extends net.Socket>(sock: T): T {
        sock.on('error', () => {});
        this.rawSockets.add(sock);
        sock.on('close', () => this.rawSockets.delete(sock));
        return sock;
    }

    trackChild(cp: ChildProcess): ChildProcess {
        this.children.add(cp);
        cp.on('exit', () => this.children.delete(cp));
        return cp;
    }

    addDisposer(fn: () => Promise<void> | void): void {
        this.disposers.push(fn);
    }

    async cleanup(): Promise<void> {
        for (const ws of this.clients) {
            try {
                ws.terminate();
            } catch {
                // The socket is already closed.
            }
        }
        for (const sock of this.rawSockets) {
            sock.destroy();
        }

        for (let i = this.disposers.length - 1; i >= 0; i -= 1) {
            try {
                await this.disposers[i]();
            } catch {
                // Cleanup continues even if an individual disposer fails.
            }
        }
        this.disposers.length = 0;

        for (const cp of this.children) {
            if (cp.exitCode === null && cp.signalCode === null) {
                try {
                    cp.kill('SIGKILL');
                } catch {
                    // The process has already exited.
                }
            }
        }
        for (const ws of this.clients) {
            try {
                ws.terminate();
            } catch {
                // The socket is already closed.
            }
        }
        for (const sock of this.rawSockets) {
            sock.destroy();
        }
        await withTimeoutFallback(
            waitFor(
                () =>
                    [...this.clients].every((ws) => ws.readyState === WebSocket.CLOSED) &&
                    [...this.rawSockets].every((s) => s.destroyed),
                2000,
                20
            ).catch(() => {}),
            2100,
            () => {}
        );
        await withTimeoutFallback(
            waitFor(() => this.children.size === 0, 1500, 30).catch(() => {}),
            1600,
            () => {}
        );
    }
}

export async function flushClientSocket(client: TestClient, timeoutMs = 3000): Promise<void> {
    return new Promise((resolve) => {
        if (client.ws.readyState !== WebSocket.OPEN) {
            resolve();
            return;
        }
        const onPong = () => {
            cleanup();
            resolve();
        };
        const timer = setTimeout(() => {
            cleanup();
            resolve();
        }, timeoutMs);
        const cleanup = () => {
            clearTimeout(timer);
            client.ws.off('pong', onPong);
        };
        client.ws.on('pong', onPong);
        try {
            client.ws.ping();
        } catch {
            cleanup();
            resolve();
        }
    });
}

export interface OpenSocketOptions {
    origin?: string;
    perMessageDeflate?: boolean;
    onOpenSend?: string | ((ws: WebSocket) => void);
    timeoutMs?: number;
}

export async function openTestSocket(url: string, opts: OpenSocketOptions = {}, bag?: SocketBag): Promise<TestClient> {
    const client = new TestClient(url, { origin: opts.origin, perMessageDeflate: opts.perMessageDeflate });
    bag?.trackClient(client);
    const timeoutMs = opts.timeoutMs ?? 5000;

    return new Promise<TestClient>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            client.ws.terminate();
            reject(new Error(`WS open timed out after ${timeoutMs}ms for ${url}`));
        }, timeoutMs);

        const onOpen = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            client.ws.off('unexpected-response', onUnexpected);
            try {
                if (typeof opts.onOpenSend === 'string') client.ws.send(opts.onOpenSend);
                else if (typeof opts.onOpenSend === 'function') opts.onOpenSend(client.ws);
            } catch (err) {
                client.ws.terminate();
                reject(err instanceof Error ? err : new Error(String(err)));
                return;
            }
            resolve(client);
        };
        const onUnexpected = (_req: http.IncomingMessage, res: http.IncomingMessage) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            const status = res.statusCode;
            res.resume();
            res.socket?.destroy();
            client.ws.terminate();
            reject(new Error(`WS unexpected HTTP response status ${status}`));
        };
        const onClose = (code: number, reason: Buffer) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(new Error(`WS closed before open: code=${code} reason=${reason.toString('utf8')}`));
        };

        client.ws.once('open', onOpen);
        client.ws.on('unexpected-response', onUnexpected);
        client.ws.on('close', onClose);
    });
}

export async function connectWelcomed(
    url: string,
    opts: {
        sessionToken?: string;
        origin?: string;
        perMessageDeflate?: boolean;
        helloOverrides?: Record<string, unknown>;
        timeoutMs?: number;
    } = {},
    bag?: SocketBag
): Promise<TestClient> {
    const hello: Record<string, unknown> = { v: 3, type: 'hello' };
    if (opts.sessionToken !== undefined) hello.sessionToken = opts.sessionToken;
    if (opts.helloOverrides) Object.assign(hello, opts.helloOverrides);

    const client = await openTestSocket(
        url,
        {
            origin: opts.origin,
            perMessageDeflate: opts.perMessageDeflate,
            onOpenSend: JSON.stringify(hello),
            timeoutMs: opts.timeoutMs ?? 6000
        },
        bag
    );
    const timeoutMs = opts.timeoutMs ?? 6000;
    try {
        await waitFor(() => client.lastWelcome !== null || client.closed, timeoutMs, 5);
        if (client.closed && client.lastWelcome === null) {
            throw new Error(`Closed before welcome: code=${client.closeCode} reason=${client.closeReason}`);
        }
        if (client.lastWelcome === null) {
            throw new Error(`No welcome within ${timeoutMs}ms`);
        }
        return client;
    } catch (err) {
        client.ws.terminate();
        throw err;
    }
}

export interface RunningServer {
    server: GameServer;
    port: number;
    url: string;
}

export async function startTestServer(opts: GameServerOptions = {}, bag?: SocketBag): Promise<RunningServer> {
    const server = createGameServer({ host: '127.0.0.1', port: 0, ...opts });
    const { port } = await server.start();
    const realPort = port > 0 ? port : readHttpServerPort(server.httpServer);
    bag?.addDisposer(() => server.stop());
    return { server, port: realPort, url: `ws://127.0.0.1:${realPort}/ws` };
}

export function readHttpServerPort(httpServer: { address(): string | { port: number } | null } | null): number {
    assert.ok(httpServer, 'httpServer must exist');
    const addr = httpServer.address();
    assert.ok(addr && typeof addr === 'object', 'httpServer must have address');
    return addr.port;
}

export function getFreePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.once('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            if (!addr || typeof addr !== 'object') {
                srv.close();
                reject(new Error('Failed to get free port'));
                return;
            }
            const port = addr.port;
            srv.close((err) => {
                if (err) reject(err);
                else resolve(port);
            });
        });
    });
}

export function isPortClosedByTcp(port: number, timeoutMs = 2000): Promise<boolean> {
    const deadline = performance.now() + timeoutMs;
    const tryOnce = (): Promise<boolean> =>
        new Promise((resolve) => {
            const sock = net.connect(port, '127.0.0.1');
            let done = false;
            const finish = (connected: boolean) => {
                if (done) return;
                done = true;
                sock.destroy();
                resolve(connected);
            };
            const timer = setTimeout(() => finish(true), 500);
            sock.on('connect', () => {
                clearTimeout(timer);
                finish(true);
            });
            sock.on('error', () => {
                clearTimeout(timer);
                finish(false);
            });
        });
    return (async () => {
        for (;;) {
            const connected = await tryOnce();
            if (!connected) return true;
            if (performance.now() > deadline) return false;
            await sleep(50);
        }
    })();
}

export function sessionForPlayer(server: GameServer, playerId: string): SessionEntry {
    for (const entry of server.sessionsByToken.values()) {
        if (entry.id === playerId) return entry;
    }
    throw new Error(`Session not found for player ${playerId}`);
}

export function idleSessionCount(server: GameServer): number {
    let count = 0;
    for (const entry of server.sessionsByToken.values()) {
        if (entry.socket === null) count += 1;
    }
    return count;
}

export function playerBodiesInPhysics(server: GameServer): Matter.Body[] {
    return Matter.Composite.allBodies(server.world.engine.world).filter((b) => String(b.label).startsWith('player:'));
}

export function bodyRefCount(server: GameServer, player: ServerPlayer): number {
    return Matter.Composite.allBodies(server.world.engine.world).filter((b) => b === player.body).length;
}

export interface CloseOutcome {
    code: number;
    reason: string;
}

export async function waitForClose(client: TestClient, timeoutMs = 3000): Promise<CloseOutcome> {
    const result = await withTimeoutFallback(
        client.closePromise.then((r) => ({ ...r, timedOut: false })),
        timeoutMs,
        () => ({ code: -1, reason: 'close timeout', timedOut: true })
    );
    if (result.timedOut) {
        client.ws.terminate();
        throw new Error(`Socket did not close within ${timeoutMs}ms (code=${client.closeCode})`);
    }
    return { code: result.code, reason: result.reason };
}

export interface RawHttpResult {
    statusLine: string | null;
    rawResponse: string;
    closed: boolean;
    timedOut: boolean;
    errorMessage: string | null;
}

export function rawTcpExchange(port: number, payload: string, timeoutMs = 2500): Promise<RawHttpResult> {
    return new Promise((resolve) => {
        const sock = net.connect(port, '127.0.0.1');
        let raw = '';
        let closed = false;
        let timedOut = false;
        let errorMessage: string | null = null;
        let settled = false;

        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            sock.removeAllListeners('data');
            sock.destroy();
            const firstLine = raw.split('\r\n')[0] || null;
            resolve({
                statusLine: firstLine && firstLine.startsWith('HTTP/') ? firstLine : null,
                rawResponse: raw,
                closed,
                timedOut,
                errorMessage
            });
        };

        const timer = setTimeout(() => {
            timedOut = true;
            closed = true;
            finish();
        }, timeoutMs);

        sock.on('connect', () => {
            sock.write(payload);
        });
        sock.on('data', (chunk: Buffer) => {
            raw += chunk.toString('utf8');
        });
        sock.on('end', () => {
            closed = true;
            sock.destroy();
            finish();
        });
        sock.on('close', () => {
            closed = true;
            finish();
        });
        sock.on('error', (err: Error) => {
            errorMessage = err.message;
            closed = true;
            finish();
        });
    });
}

export function closeHttpServerBounded(httpServer: http.Server, timeoutMs = 2000): Promise<void> {
    httpServer.closeAllConnections();
    httpServer.closeIdleConnections();
    if (!httpServer.listening) return Promise.resolve();
    return withTimeoutFallback(new Promise<void>((resolve) => httpServer.close(() => resolve())), timeoutMs, () => {});
}

export function httpGet(
    port: number,
    pathName: string,
    timeoutMs = 3000
): Promise<{ statusCode: number; body: string }> {
    return new Promise((resolve, reject) => {
        const agent = new http.Agent({ keepAlive: false });
        const req = http.get({ host: '127.0.0.1', port, path: pathName, agent, timeout: timeoutMs }, (res) => {
            let body = '';
            res.setEncoding('utf8');
            res.on('data', (chunk: string) => {
                body += chunk;
            });
            res.on('end', () => {
                agent.destroy();
                resolve({ statusCode: res.statusCode ?? 0, body });
            });
        });
        req.on('timeout', () => {
            req.destroy(new Error('httpGet timed out'));
        });
        req.on('error', (err: Error) => {
            agent.destroy();
            reject(err);
        });
    });
}

export function buildUpgradeRequest(target: string, host: string, extraHeaders: Record<string, string> = {}): string {
    const headers: Record<string, string> = {
        Host: host,
        Upgrade: 'websocket',
        Connection: 'Upgrade',
        'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'),
        'Sec-WebSocket-Version': '13',
        ...extraHeaders
    };
    const lines = [`GET ${target} HTTP/1.1`];
    for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`);
    return `${lines.join('\r\n')}\r\n\r\n`;
}

export interface RawWsConnection {
    socket: net.Socket;
    statusLine: string;
    initialBytes: Buffer;
}

export function rawWsConnect(
    port: number,
    pathAndQuery = '/ws',
    timeoutMs = 3000,
    hostHeader?: string
): Promise<RawWsConnection> {
    return new Promise((resolve, reject) => {
        const sock = net.connect(port, '127.0.0.1');
        sock.setNoDelay(true);
        let buffer = Buffer.alloc(0);
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            sock.destroy();
            reject(new Error('rawWsConnect handshake timed out'));
        }, timeoutMs);

        const onError = (err: Error) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            sock.destroy();
            reject(err);
        };
        sock.on('error', onError);

        sock.on('connect', () => {
            sock.write(buildUpgradeRequest(pathAndQuery, hostHeader ?? `127.0.0.1:${port}`));
        });
        sock.on('data', (chunk: Buffer) => {
            if (settled) return;
            buffer = Buffer.concat([buffer, chunk]);
            const idx = buffer.indexOf('\r\n\r\n');
            if (idx === -1) return;
            const headerText = buffer.subarray(0, idx).toString('utf8');
            const statusLine = headerText.split('\r\n')[0];
            if (!statusLine.includes('101')) {
                settled = true;
                clearTimeout(timer);
                sock.destroy();
                reject(new Error(`rawWsConnect expected 101, got ${statusLine}`));
                return;
            }
            settled = true;
            clearTimeout(timer);
            sock.off('error', onError);
            sock.on('error', () => {});
            resolve({ socket: sock, statusLine, initialBytes: buffer.subarray(idx + 4) });
        });
        sock.on('close', () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            reject(new Error('rawWsConnect socket closed during handshake'));
        });
    });
}

export function encodeMaskedFrame(
    opcode: number,
    payload: Uint8Array,
    opts: { fin?: boolean; rsv1?: boolean; rsv2?: boolean; rsv3?: boolean; masked?: boolean } = {}
): Buffer {
    const fin = opts.fin ?? true;
    const masked = opts.masked ?? true;
    const b0 =
        (fin ? 0x80 : 0) | (opts.rsv1 ? 0x40 : 0) | (opts.rsv2 ? 0x20 : 0) | (opts.rsv3 ? 0x10 : 0) | (opcode & 0x0f);
    const len = payload.byteLength;
    const maskBit = masked ? 0x80 : 0;
    let header: Buffer;
    if (len < 126) {
        header = Buffer.from([b0, maskBit | len]);
    } else if (len < 65536) {
        header = Buffer.alloc(4);
        header[0] = b0;
        header[1] = maskBit | 126;
        header.writeUInt16BE(len, 2);
    } else {
        header = Buffer.alloc(10);
        header[0] = b0;
        header[1] = maskBit | 127;
        header.writeBigUInt64BE(BigInt(len), 2);
    }
    if (!masked) return Buffer.concat([header, Buffer.from(payload)]);
    const mask = crypto.randomBytes(4);
    const maskedPayload = Buffer.from(payload);
    for (let i = 0; i < maskedPayload.length; i += 1) maskedPayload[i] ^= mask[i % 4];
    return Buffer.concat([header, mask, maskedPayload]);
}

export interface RawFrameOutcome {
    closed: boolean;
    closeCode: number | null;
    bytesHex: string;
}

/** Sends raw frames over an established WS connection and waits for the server to close it. */
export function sendRawFramesAndWaitClose(
    raw: RawWsConnection,
    frames: Buffer[],
    bag?: SocketBag,
    timeoutMs = 3000
): Promise<RawFrameOutcome> {
    const sock = bag ? bag.trackRaw(raw.socket) : raw.socket;
    sock.on('error', () => {});
    return new Promise((resolve) => {
        let buf = raw.initialBytes;
        let closed = false;
        let closeCode: number | null = null;
        let settled = false;

        const parseCloseFrame = () => {
            let offset = 0;
            while (offset + 2 <= buf.length) {
                const b0 = buf[offset];
                const b1 = buf[offset + 1];
                const len = b1 & 0x7f;
                if (len === 126) {
                    if (offset + 4 > buf.length) break;
                    offset += 4;
                    continue;
                }
                if (offset + 2 + len > buf.length) break;
                if ((b0 & 0x0f) === 0x08 && len >= 2) {
                    closeCode = buf.readUInt16BE(offset + 2);
                    break;
                }
                offset += 2 + len;
            }
        };

        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            sock.destroy();
            resolve({ closed, closeCode, bytesHex: buf.toString('hex') });
        };
        parseCloseFrame();

        const timer = setTimeout(() => {
            finish();
        }, timeoutMs);

        sock.on('data', (chunk: Buffer) => {
            buf = Buffer.concat([buf, chunk]);
            parseCloseFrame();
        });
        sock.on('end', () => {
            closed = true;
        });
        sock.on('close', () => {
            closed = true;
            finish();
        });
        sock.on('error', () => {
            closed = true;
            finish();
        });

        for (const frame of frames) sock.write(frame);
    });
}

export async function expectUpgradeRejected(
    url: string,
    opts: { origin?: string; timeoutMs?: number } = {},
    bag?: SocketBag
): Promise<{ statusCode: number | null; closeCode: number | null; welcomed: boolean }> {
    const client = new TestClient(url, { origin: opts.origin, perMessageDeflate: false });
    bag?.trackClient(client);
    let statusCode: number | null = null;
    let settled = false;

    return new Promise((resolve, reject) => {
        const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            client.ws.terminate();
            resolve({ statusCode, closeCode: client.closeCode, welcomed: client.welcomeCount > 0 });
        };
        const timer = setTimeout(() => {
            client.ws.terminate();
            if (settled) return;
            settled = true;
            reject(new Error('expectUpgradeRejected timed out'));
        }, opts.timeoutMs ?? 4000);

        client.ws.on('unexpected-response', (_req, res) => {
            statusCode = res.statusCode ?? null;
            res.resume();
            res.on('end', finish);
            res.socket?.on('close', finish);
            setTimeout(finish, 300).unref();
        });
        client.ws.on('open', () => {
            client.sendJson({ v: 3, type: 'hello' });
        });
        client.ws.on('close', () => {
            finish();
        });
    });
}

export interface StandaloneProcess {
    child: ChildProcess;
    port: number;
    getStdout: () => string;
    getStderr: () => string;
}

export async function startStandaloneProcess(
    envExtra: Record<string, string> = {},
    bag?: SocketBag
): Promise<StandaloneProcess> {
    const child = spawn(process.execPath, [SERVER_MAIN_PATH], {
        cwd: REPO_ROOT,
        env: {
            ...process.env,
            PORT: '0',
            HOST: '127.0.0.1',
            ...envExtra
        },
        stdio: ['ignore', 'pipe', 'pipe']
    });
    bag?.trackChild(child);

    let stdout = '';
    let stderr = '';
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', (chunk: string) => {
        stdout += chunk;
    });
    child.stderr?.on('data', (chunk: string) => {
        stderr += chunk;
    });

    const port = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(() => {
            cleanup();
            reject(new Error(`Standalone server did not listen in 8s. stderr=${stderr} stdout=${stdout}`));
        }, 8000);
        const check = () => {
            const lines = stdout.split('\n');
            for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith('{')) continue;
                try {
                    const parsed: unknown = JSON.parse(trimmed);
                    if (typeof parsed === 'object' && parsed !== null && 'event' in parsed && 'port' in parsed) {
                        const rec = parsed as Record<string, unknown>;
                        if (rec.event === 'listening' && typeof rec.port === 'number' && rec.port > 0) {
                            cleanup();
                            resolve(rec.port);
                            return;
                        }
                    }
                } catch {
                    // Incomplete stdout line; wait for the rest.
                }
            }
        };
        const onExit = (code: number | null, sig: string | null) => {
            cleanup();
            reject(new Error(`Standalone server exited early code=${code} signal=${sig} stderr=${stderr}`));
        };
        const cleanup = () => {
            clearTimeout(timer);
            child.stdout?.off('data', check);
            child.off('exit', onExit);
        };
        child.stdout?.on('data', check);
        child.on('exit', onExit);
        check();
    });

    return { child, port, getStdout: () => stdout, getStderr: () => stderr };
}

export function stopChildWithSignal(
    child: ChildProcess,
    signal: NodeJS.Signals = 'SIGTERM',
    timeoutMs = 3000
): Promise<{ code: number | null; signal: NodeJS.Signals | null; elapsedMs: number }> {
    return new Promise((resolve, reject) => {
        const start = performance.now();
        if (child.exitCode !== null || child.signalCode !== null) {
            resolve({ code: child.exitCode, signal: child.signalCode, elapsedMs: 0 });
            return;
        }
        let settled = false;
        const onExit = (code: number | null, sig: NodeJS.Signals | null) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            resolve({ code, signal: sig, elapsedMs: performance.now() - start });
        };
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            child.off('exit', onExit);
            try {
                child.kill('SIGKILL');
            } catch {
                // Ignore SIGKILL errors when the process has already exited.
            }
            reject(new Error(`Child did not exit within ${timeoutMs}ms after ${signal}`));
        }, timeoutMs);
        child.on('exit', onExit);
        child.kill(signal);
    });
}

export function toFileUrl(p: string): string {
    return pathToFileURL(p).href;
}

export function findFreeTmpDir(prefix: string): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function pointToSegmentDistance(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq < 1e-9) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function approxObjectRadius(type: string): number {
    if (type === 'box') return 92;
    if (type === 'bunker') return (BUNKER_SIZE * Math.SQRT2) / 2;
    if (type === 'weaponBench') return Math.hypot(WEAPON_BENCH_WIDTH, WEAPON_BENCH_HEIGHT) / 2;
    if (type === 'barrel') return 66;
    if (type === 'oilTank') return 105;
    return 24;
}

/** Prepares the arena fixture by clearing obstacles and puddles from a corridor; subsequent combat uses only WS. */
export function prepareClearLane(world: World, x1: number, y1: number, x2: number, y2: number, halfWidth = 150): void {
    for (const obj of world.worldObjects.values()) {
        const r = approxObjectRadius(obj.type);
        const pos = obj.body.position;
        if (pointToSegmentDistance(pos.x, pos.y, x1, y1, x2, y2) < halfWidth + r) {
            world.removeWorldObjectNow(obj.id);
        }
    }
    world.respawning.clear();
    world.puddles.clear();
    world.scorches.clear();
}

export function placePlayerAt(_world: World, player: ServerPlayer, x: number, y: number): void {
    Matter.Body.setPosition(player.body, { x, y });
    Matter.Body.setVelocity(player.body, { x: 0, y: 0 });
    player.input.moveX = 0;
    player.input.moveY = 0;
    player.input.running = false;
    player.input.trigger = false;
    player.input.dash = false;
    player.knockback = { x: 0, y: 0 };
    player.dashUntilMs = 0;
    player.dashQueued = null;
}

/**
 * Exact analytical solution for the aim angle: a ray from muzzlePosition(P, a) in direction (cos a, sin a)
 * passes through target T if and only if dx*sin(a) - dy*cos(a) === -BARREL_LOCAL_Y
 * (the triangle area is invariant under muzzle rotation).
 */
export function aimAngleFromMuzzleTo(px: number, py: number, tx: number, ty: number): number {
    const dx = tx - px;
    const dy = ty - py;
    const r = Math.hypot(dx, dy);
    if (r < 1e-6) return 0;
    const phi = Math.atan2(dy, dx);
    const ratio = Math.max(-1, Math.min(1, -BARREL_LOCAL_Y / r));
    return Math.atan2(Math.sin(phi + Math.asin(ratio)), Math.cos(phi + Math.asin(ratio)));
}

export function inputPayload(seq: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        v: 3,
        type: 'input',
        seq,
        moveX: 0,
        moveY: 0,
        aimAngle: 0,
        running: false,
        trigger: false,
        dash: false,
        ...overrides
    };
}

export function isWithinArenaInnerBounds(x: number, y: number, worldSize: number): boolean {
    const min = WALL_THICKNESS + PLAYER_RADIUS;
    const max = worldSize - WALL_THICKNESS - PLAYER_RADIUS;
    return x >= min && x <= max && y >= min && y <= max;
}
