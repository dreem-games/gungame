import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import type { Duplex } from 'node:stream';

import { WebSocket, WebSocketServer } from 'ws';

import {
    BOSS_ID,
    BOSS_RADIUS,
    BROADCAST_HZ,
    COOP_GROUP_JOIN_WINDOW_MS,
    COOP_GROUP_MAX_MEMBERS,
    HEARTBEAT_INTERVAL_MS,
    HELLO_TIMEOUT_MS,
    INPUT_BUCKET_BURST,
    INPUT_BUCKET_RATE,
    MAX_FRAME_MS,
    MAX_IDLE_SESSIONS,
    MAX_PAYLOAD_BYTES,
    MAX_PLAYERS,
    MAX_WS_MESSAGE_BYTES,
    REPLACED_TERMINATE_MS,
    SERVER_TICK_STATS_REFRESH_MS,
    SERVER_TICK_STATS_WINDOW_MS,
    SESSION_GRACE_MS,
    STEP_MS,
    STEP_SECONDS,
    ZOMBIE_GROUP_SIZE,
    ZOMBIE_MAX_GROUP_SIZE,
    ZOMBIE_RADIUS
} from '../shared/constants.ts';
import { makeCircleShape } from '../shared/geometry.ts';
import { PROTOCOL_VERSION } from '../shared/protocol.ts';
import type { SelfState } from '../shared/protocol.ts';
import { parseClientCommand } from '../shared/validators.ts';

import { RecipientDelta } from './delta.ts';
import type { DeltaBuildInput, EventEntry, ObjectEntry, PlayerEntry } from './delta.ts';
import { chooseCoopSpawnNear } from './mapGen.ts';
import { World } from './World.ts';
import type { ServerPlayer } from './World.ts';

export interface GameServerOptions {
    host?: string;
    port?: number;
    server?: http.Server;
    embedded?: boolean;
    allowedOrigins?: string[];
    helloTimeoutMs?: number;
    sessionGraceMs?: number;
    maxPlayers?: number;
    maxIdleSessions?: number;
    seed?: number;
    mapSeed?: number;
    heartbeatIntervalMs?: number;
    bossCount?: 0 | 1;
    zombieCount?: number;
    autoScaleZombies?: boolean;
    zombieCorpseMs?: number;
}

export function zombieCountFromEnv(env: NodeJS.ProcessEnv = process.env): number {
    const fallback = env.GUNGAME_BOSSES === '0' ? 0 : ZOMBIE_GROUP_SIZE;
    const raw = env.GUNGAME_ZOMBIES;
    if (raw === undefined || raw.trim() === '') return fallback;
    const n = Number(raw);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(ZOMBIE_MAX_GROUP_SIZE, Math.floor(n)));
}

// Normal wave sizes and delays scale with player count only when GUNGAME_ZOMBIES is not explicitly set.
export function zombieAutoScaleFromEnv(env: NodeJS.ProcessEnv = process.env): boolean {
    const raw = env.GUNGAME_ZOMBIES;
    if (raw === undefined || raw.trim() === '') return true;
    return !Number.isFinite(Number(raw));
}

export interface SessionEntry {
    id: string;
    token: string;
    player: ServerPlayer;
    socket: WebSocket | null;
    expiresAtMs: number;
    delta: RecipientDelta;
    /** Optional join group from hello (local co-op), only for initial spawning near the group. */
    coopGroup?: string;
    /** simulationTimeMs of this session's first group join (not extended on resume); nearby spawn window starts with the first session. */
    coopGroupSinceMs?: number;
}

interface PendingSocket {
    ws: WebSocket;
    connectedAtSimMs: number;
    tokens: number;
    lastRefillSimMs: number;
}

export interface TokenBucket {
    tokens: number;
    lastRefillMs: number;
}

export function takeToken(
    bucket: TokenBucket,
    nowMs: number,
    rate = INPUT_BUCKET_RATE,
    burst = INPUT_BUCKET_BURST
): boolean {
    const elapsed = Math.max(0, nowMs - bucket.lastRefillMs);
    bucket.tokens = Math.min(burst, bucket.tokens + (elapsed / 1000) * rate);
    bucket.lastRefillMs = nowMs;
    if (bucket.tokens < 1) return false;
    bucket.tokens -= 1;
    return true;
}

function rejectUpgrade(socket: Duplex, statusCode: number): void {
    try {
        const text = statusCode === 403 ? 'Forbidden' : statusCode === 404 ? 'Not Found' : 'Bad Request';
        socket.write(`HTTP/1.1 ${statusCode} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    } catch {
        // The socket may already have closed.
    }
    socket.destroy();
}

export function isOriginAllowed(
    origin: string | undefined,
    hostHeader: string | undefined,
    allowedOrigins: readonly string[]
): boolean {
    if (origin === undefined || origin === '') return true;
    let parsedOrigin: string;
    let originHost: string;
    try {
        const url = new URL(origin);
        parsedOrigin = url.origin;
        originHost = url.host;
    } catch {
        return false;
    }
    if (hostHeader && originHost === hostHeader) return true;
    for (const allowed of allowedOrigins) {
        if (!allowed) continue;
        try {
            const allowedOrigin = new URL(allowed).origin;
            if (allowed === origin || allowedOrigin === parsedOrigin) return true;
        } catch {
            if (allowed === origin) return true;
        }
    }
    return false;
}

class NumericRing {
    private readonly values = new Float64Array(600);
    private index = 0;
    private count = 0;

    reset(): void {
        this.index = 0;
        this.count = 0;
    }

    push(value: number): void {
        this.values[this.index] = value;
        this.index = (this.index + 1) % this.values.length;
        if (this.count < this.values.length) this.count += 1;
    }

    percentile(p: number): number {
        if (this.count === 0) return 0;
        const slice = Array.from(this.values.subarray(0, this.count)).toSorted((a, b) => a - b);
        const idx = Math.min(slice.length - 1, Math.max(0, Math.ceil((p / 100) * slice.length) - 1));
        return slice[idx];
    }
}

/**
 * Sliding time window of server work durations (for the menu's five-minute P95/P99).
 * Percentiles are calculated without allocating arrays (reused scratch + TypedArray.sort),
 * so they can be calculated infrequently (once per second) without GC freezes.
 */
export class ServerFrameTimeWindow {
    private readonly times: Float64Array;
    private readonly values: Float64Array;
    private readonly scratch: Float64Array;
    private readonly capacity: number;
    private readonly windowMs: number;
    private head = 0;
    private count = 0;

    constructor(capacity = 32_768, windowMs = SERVER_TICK_STATS_WINDOW_MS) {
        this.capacity = capacity;
        this.windowMs = windowMs;
        this.times = new Float64Array(capacity);
        this.values = new Float64Array(capacity);
        this.scratch = new Float64Array(capacity);
    }

    reset(): void {
        this.head = 0;
        this.count = 0;
    }

    push(nowMs: number, durationMs: number): void {
        if (!Number.isFinite(nowMs) || !Number.isFinite(durationMs) || durationMs < 0) return;
        this.times[this.head] = nowMs;
        this.values[this.head] = durationMs;
        this.head = (this.head + 1) % this.capacity;
        if (this.count < this.capacity) this.count += 1;
    }

    percentiles(nowMs: number): { p95Ms: number; p99Ms: number } {
        const cutoff = nowMs - this.windowMs;
        const start = (this.head - this.count + this.capacity) % this.capacity;
        let n = 0;
        for (let k = 0; k < this.count; k++) {
            const idx = (start + k) % this.capacity;
            const t = this.times[idx];
            if (t >= cutoff && t <= nowMs) {
                this.scratch[n] = this.values[idx];
                n += 1;
            }
        }
        if (n === 0) return { p95Ms: 0, p99Ms: 0 };
        const slice = this.scratch.subarray(0, n);
        slice.sort();
        const pick = (p: number): number => slice[Math.min(n - 1, Math.max(0, Math.ceil((p / 100) * n) - 1))];
        return { p95Ms: pick(95), p99Ms: pick(99) };
    }
}

export class GameServer {
    world: World;
    readonly opts: GameServerOptions;
    readonly embedded: boolean;
    readonly allowedOrigins: string[];
    readonly helloTimeoutMs: number;
    readonly sessionGraceMs: number;
    readonly maxPlayers: number;
    readonly maxIdleSessions: number;

    httpServer: http.Server | null = null;
    wss: WebSocketServer | null = null;

    readonly sessionsByToken = new Map<string, SessionEntry>();
    readonly socketToSession = new Map<WebSocket, SessionEntry>();
    readonly pendingSockets = new Map<WebSocket, PendingSocket>();
    readonly bucketsBySocket = new Map<WebSocket, TokenBucket>();
    readonly bufferedOverrides = new Map<WebSocket, number>();

    simulationTimeMs = 0;
    readonly stats = {
        rateLimitedMessages: 0,
        parsedMessages: 0,
        invalidMessages: 0,
        binaryRejected: 0,
        broadcastMessagesSent: 0,
        backpressureSkips: 0,
        welcomesSent: 0,
        bytesSent: 0
    };

    private loopTimer: ReturnType<typeof setInterval> | null = null;
    private broadcastTimer: ReturnType<typeof setInterval> | null = null;
    private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
    private started = false;
    private startPromise: Promise<{ port: number }> | null = null;
    private stopPromise: Promise<void> | null = null;
    private broadcastCountInWindow = 0;
    private bBuildTotalMs = 0;
    private bSendTotalMs = 0;
    private simAccumulatorMs = 0;
    private lastRealMs = 0;
    private playerSeq = 0;
    private readonly forcedTerminations: { ws: WebSocket; atMs: number }[] = [];
    private readonly aliveSockets = new Set<WebSocket>();
    private readonly eventLoopHistogram = monitorEventLoopDelay({ resolution: 5 });
    private readonly simRing = new NumericRing();
    private readonly broadcastRing = new NumericRing();
    private readonly serverFrameWindow = new ServerFrameTimeWindow();
    private serverStatsJson = '{"p95Ms":0,"p99Ms":0}';
    private serverStatsCalculatedAtMs = Number.NEGATIVE_INFINITY;
    private metricsTimer: ReturnType<typeof setInterval> | null = null;
    private readonly metricsEnabled: boolean;

    constructor(options: GameServerOptions = {}) {
        this.opts = options;
        this.embedded = options.embedded ?? Boolean(options.server);
        this.allowedOrigins = (options.allowedOrigins ?? parseAllowedOrigins(process.env.ALLOWED_ORIGINS))
            .map((o) => o.trim())
            .filter((o) => o.length > 0);
        this.helloTimeoutMs = options.helloTimeoutMs ?? HELLO_TIMEOUT_MS;
        this.sessionGraceMs = options.sessionGraceMs ?? SESSION_GRACE_MS;
        this.maxPlayers = options.maxPlayers ?? MAX_PLAYERS;
        this.maxIdleSessions = options.maxIdleSessions ?? MAX_IDLE_SESSIONS;
        this.metricsEnabled = process.env.GAME_SERVER_METRICS_LOG === '1';
        this.world = this.createWorld();
    }

    private createWorld(): World {
        return new World({
            seed: this.opts.seed ?? 12345,
            mapSeed: this.opts.mapSeed ?? 42,
            bossCount: this.opts.bossCount ?? 0,
            zombieCount: this.opts.zombieCount ?? 0,
            autoScaleZombies: this.opts.autoScaleZombies ?? false,
            ...(this.opts.zombieCorpseMs !== undefined ? { zombieCorpseMs: this.opts.zombieCorpseMs } : {})
        });
    }

    get onlineCount(): number {
        let count = 0;
        for (const session of this.sessionsByToken.values()) {
            if (session.socket !== null) count += 1;
        }
        return count;
    }

    getStats(): {
        onlineCount: number;
        tick: number;
        rateLimitedMessages: number;
        parsedMessages: number;
        invalidMessages: number;
        binaryRejected: number;
        broadcastMessagesSent: number;
        backpressureSkips: number;
        welcomesSent: number;
    } {
        return {
            onlineCount: this.onlineCount,
            tick: this.world.tick,
            rateLimitedMessages: this.stats.rateLimitedMessages,
            parsedMessages: this.stats.parsedMessages,
            invalidMessages: this.stats.invalidMessages,
            binaryRejected: this.stats.binaryRejected,
            broadcastMessagesSent: this.stats.broadcastMessagesSent,
            backpressureSkips: this.stats.backpressureSkips,
            welcomesSent: this.stats.welcomesSent
        };
    }

    async start(opts: { host?: string; port?: number } = {}): Promise<{ port: number }> {
        if (this.startPromise) return this.startPromise;
        this.startPromise = this.startInternal(opts).catch((err) => {
            this.startPromise = null;
            throw err;
        });
        return this.startPromise;
    }

    private async startInternal(opts: { host?: string; port?: number }): Promise<{ port: number }> {
        if (this.started && this.httpServer?.listening) {
            const addr = this.httpServer.address();
            return { port: typeof addr === 'object' && addr ? addr.port : 0 };
        }
        if (this.started) {
            const addr = this.httpServer?.address();
            return { port: typeof addr === 'object' && addr ? addr.port : 0 };
        }

        this.world = this.createWorld();
        this.simulationTimeMs = 0;
        this.simAccumulatorMs = 0;
        this.serverFrameWindow.reset();
        this.serverStatsJson = '{"p95Ms":0,"p99Ms":0}';
        this.serverStatsCalculatedAtMs = Number.NEGATIVE_INFINITY;
        this.sessionsByToken.clear();
        this.socketToSession.clear();
        this.pendingSockets.clear();
        this.bucketsBySocket.clear();
        this.bufferedOverrides.clear();
        this.forcedTerminations.length = 0;
        this.aliveSockets.clear();

        this.wss = new WebSocketServer({
            noServer: true,
            maxPayload: MAX_PAYLOAD_BYTES,
            perMessageDeflate: false
        });
        this.wss.on('error', () => {});

        const ownsServer = !this.opts.server;
        if (ownsServer) {
            this.httpServer = http.createServer((req, res) => {
                if (req.url === '/healthz') {
                    res.writeHead(200, { 'content-type': 'text/plain' });
                    res.end('ok');
                    return;
                }
                res.writeHead(404, { 'content-type': 'text/plain' });
                res.end('Not Found');
            });
        } else {
            this.httpServer = this.opts.server ?? null;
        }
        if (!this.httpServer) throw new Error('HTTP server is not available');

        this.httpServer.on('upgrade', this.upgradeHandler);
        this.wss.on('connection', (ws, req) => this.onConnection(ws, req));

        const host = opts.host ?? this.opts.host ?? process.env.HOST ?? '127.0.0.1';
        const port = opts.port ?? this.opts.port ?? (process.env.PORT !== undefined ? Number(process.env.PORT) : 8080);

        if (ownsServer) {
            await new Promise<void>((resolve, reject) => {
                const server = this.httpServer;
                if (!server) return reject(new Error('HTTP server missing'));
                const onError = (err: Error) => {
                    server.off('listening', onListen);
                    reject(err);
                };
                const onListen = () => {
                    server.off('error', onError);
                    resolve();
                };
                server.once('error', onError);
                server.once('listening', onListen);
                server.listen(port, host);
            });
        }

        this.started = true;
        this.lastRealMs = performance.now();
        this.eventLoopHistogram.enable();
        this.loopTimer = setInterval(() => this.tickLoop(), 5);
        this.broadcastTimer = setInterval(() => this.broadcast(), 1000 / BROADCAST_HZ);
        this.heartbeatTimer = setInterval(
            () => this.sendHeartbeat(),
            this.opts.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS
        );
        if (this.metricsEnabled) {
            this.metricsTimer = setInterval(() => this.emitMetrics(), 2000);
        }

        const addr = this.httpServer.address();
        return { port: typeof addr === 'object' && addr ? addr.port : port };
    }

    async stop(): Promise<void> {
        if (this.stopPromise) return this.stopPromise;
        this.stopPromise = this.stopInternal().finally(() => {
            this.stopPromise = null;
        });
        return this.stopPromise;
    }

    private async stopInternal(): Promise<void> {
        if (!this.started && !this.httpServer) return;
        this.started = false;
        this.startPromise = null;

        if (this.loopTimer) clearInterval(this.loopTimer);
        if (this.broadcastTimer) clearInterval(this.broadcastTimer);
        if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
        if (this.metricsTimer) clearInterval(this.metricsTimer);
        this.loopTimer = null;
        this.broadcastTimer = null;
        this.heartbeatTimer = null;
        this.metricsTimer = null;
        this.eventLoopHistogram.disable();
        this.eventLoopHistogram.reset();

        const server = this.httpServer;
        const wss = this.wss;
        if (server) server.off('upgrade', this.upgradeHandler);

        for (const session of this.sessionsByToken.values()) {
            session.socket = null;
        }
        this.sessionsByToken.clear();
        this.socketToSession.clear();
        this.pendingSockets.clear();
        this.bucketsBySocket.clear();
        this.bufferedOverrides.clear();
        this.aliveSockets.clear();

        if (wss) {
            for (const ws of wss.clients) ws.terminate();
            wss.removeAllListeners('connection');
            wss.removeAllListeners('error');
        }

        if (server && this.opts.server === undefined) {
            await new Promise<void>((resolve) => {
                if (!server.listening) return resolve();
                server.close(() => resolve());
                server.closeAllConnections();
            });
        }
        this.httpServer = this.opts.server ?? null;
        this.wss = null;
    }

    private readonly upgradeHandler = (req: http.IncomingMessage, socket: Duplex, head: Buffer): void => {
        if (!this.wss) {
            socket.destroy();
            return;
        }
        let pathname: string;
        try {
            pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
        } catch {
            rejectUpgrade(socket, 400);
            return;
        }
        if (pathname !== '/ws') {
            if (this.embedded) return;
            rejectUpgrade(socket, 404);
            return;
        }
        if (!isOriginAllowed(req.headers.origin, req.headers.host, this.allowedOrigins)) {
            rejectUpgrade(socket, 403);
            return;
        }
        const wss = this.wss;
        try {
            wss.handleUpgrade(req, socket, head, (ws) => {
                wss.emit('connection', ws, req);
            });
        } catch {
            socket.destroy();
        }
    };

    private sendHeartbeat(): void {
        if (!this.wss) return;
        for (const ws of this.wss.clients) {
            if (ws.readyState !== WebSocket.OPEN) continue;
            if (!this.aliveSockets.delete(ws)) {
                ws.terminate();
                continue;
            }
            try {
                ws.ping();
            } catch {
                ws.terminate();
            }
        }
    }

    private onConnection(ws: WebSocket, _req: http.IncomingMessage): void {
        ws.on('error', () => {});
        ws.binaryType = 'nodebuffer';
        this.aliveSockets.add(ws);
        ws.on('pong', () => {
            if (ws.readyState === WebSocket.OPEN) this.aliveSockets.add(ws);
        });
        this.bucketsBySocket.set(ws, { tokens: INPUT_BUCKET_BURST, lastRefillMs: this.simulationTimeMs });
        this.pendingSockets.set(ws, {
            ws,
            connectedAtSimMs: this.simulationTimeMs,
            tokens: INPUT_BUCKET_BURST,
            lastRefillSimMs: this.simulationTimeMs
        });

        ws.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
            this.handleRawMessage(ws, data, isBinary);
        });
        ws.on('close', () => {
            this.onSocketClose(ws);
        });
    }

    private handleRawMessage(ws: WebSocket, data: WebSocket.RawData, isBinary: boolean): void {
        try {
            const session = this.socketToSession.get(ws);
            if (session && session.socket !== ws) return;
            if (isBinary) {
                this.stats.binaryRejected += 1;
                this.closeSocket(ws, 1003, 'binary-not-allowed');
                return;
            }

            const bucket = this.bucketsBySocket.get(ws);
            if (bucket) {
                if (!takeToken(bucket, this.simulationTimeMs)) {
                    this.stats.rateLimitedMessages += 1;
                    return;
                }
            }

            const byteLength = Buffer.isBuffer(data)
                ? data.byteLength
                : Array.isArray(data)
                  ? Buffer.concat(data).byteLength
                  : (data as ArrayBuffer).byteLength;
            if (byteLength > MAX_WS_MESSAGE_BYTES) {
                this.closeSocket(ws, 1009, 'message-too-big');
                return;
            }

            this.stats.parsedMessages += 1;
            let raw: unknown;
            try {
                const text = Buffer.isBuffer(data)
                    ? data.toString('utf8')
                    : Array.isArray(data)
                      ? Buffer.concat(data).toString('utf8')
                      : Buffer.from(data).toString('utf8');
                raw = JSON.parse(text);
            } catch {
                this.stats.invalidMessages += 1;
                if (!session) this.closeSocket(ws, 1008, 'invalid-json');
                return;
            }

            const parsed = parseClientCommand(raw);
            if (!parsed.ok) {
                this.stats.invalidMessages += 1;
                if (parsed.reason === 'unsupported-version') {
                    this.closeSocket(ws, 4002, 'unsupported-version');
                } else if (!session) {
                    this.closeSocket(ws, 1008, 'hello-required');
                }
                return;
            }

            const cmd = parsed.command;
            if (!session) {
                if (cmd.type !== 'hello') {
                    this.closeSocket(ws, 1008, 'hello-required');
                    return;
                }
                this.handleHello(ws, cmd.sessionToken, cmd.coopGroup);
                return;
            }

            const player = session.player;
            switch (cmd.type) {
                case 'hello':
                    break;
                case 'input':
                    if (player.connected) {
                        this.world.applyInput(player, {
                            seq: cmd.seq,
                            moveX: cmd.moveX,
                            moveY: cmd.moveY,
                            aimAngle: cmd.aimAngle,
                            running: cmd.running,
                            trigger: cmd.trigger,
                            dash: cmd.dash,
                            ...(cmd.viewRadius !== undefined ? { viewRadius: cmd.viewRadius } : {}),
                            ...(cmd.viewHalfWidth !== undefined && cmd.viewHalfHeight !== undefined
                                ? { viewHalfWidth: cmd.viewHalfWidth, viewHalfHeight: cmd.viewHalfHeight }
                                : {})
                        });
                    }
                    break;
                case 'reload':
                    this.world.queueReload(player);
                    break;
                case 'interact':
                    this.world.queueInteract(player);
                    break;
                case 'switchWeapon':
                    this.world.queueSwitchWeapon(player, cmd.weaponId);
                    break;
                case 'respawn':
                    this.world.queueRespawn(player);
                    break;
                case 'grenadeStart':
                    this.world.queueGrenadeStart(player);
                    break;
                case 'grenadeEnd':
                    this.world.queueGrenadeEnd(player);
                    break;
                case 'cheat':
                    this.world.queueCheat(player, cmd.cheat, cmd.enabled);
                    break;
            }
        } catch {
            this.stats.invalidMessages += 1;
        }
    }

    private handleHello(ws: WebSocket, requestedToken: string | undefined, coopGroup?: string): void {
        let session = requestedToken ? this.sessionsByToken.get(requestedToken) : undefined;

        if (!session) {
            if (this.onlineCount >= this.maxPlayers) {
                this.closeSocket(ws, 1013, 'server-full');
                return;
            }
            const id = `p${++this.playerSeq}`;
            const token = randomUUID();
            // A teammate with an explicit coopGroup spawns near a living group member (on the same co-op screen).
            const spawnNear = coopGroup ? this.findCoopSpawn(coopGroup) : null;
            const player = spawnNear ? this.world.addPlayer(id, spawnNear) : this.world.addPlayer(id);
            session = {
                id,
                token,
                player,
                socket: ws,
                expiresAtMs: Number.POSITIVE_INFINITY,
                delta: new RecipientDelta()
            };
            if (coopGroup) {
                session.coopGroup = coopGroup;
                session.coopGroupSinceMs = this.simulationTimeMs;
                player.coopGroup = coopGroup;
            }
            this.sessionsByToken.set(token, session);
        } else {
            const oldSocket = session.socket;
            const oldToken = session.token;
            this.sessionsByToken.delete(oldToken);
            const newToken = randomUUID();
            session.token = newToken;
            this.sessionsByToken.set(newToken, session);

            // Bind the session to the new socket BEFORE closing the old one: a late close sees it no longer owns the session.
            session.socket = ws;
            this.socketToSession.set(ws, session);
            session.player.lastInputSeq = -1;
            session.player.input.trigger = false;

            if (oldSocket && oldSocket !== ws) {
                this.socketToSession.delete(oldSocket);
                this.closeSocket(oldSocket, 4001, 'session-replaced');
                this.forcedTerminations.push({ ws: oldSocket, atMs: this.simulationTimeMs + REPLACED_TERMINATE_MS });
            }
        }

        session.socket = ws;
        session.expiresAtMs = Number.POSITIVE_INFINITY;
        session.delta.needsBaseline = true;
        session.delta.clearPendingEvents();
        this.socketToSession.set(ws, session);
        this.pendingSockets.delete(ws);
        this.bucketsBySocket.set(ws, { tokens: INPUT_BUCKET_BURST, lastRefillMs: this.simulationTimeMs });

        this.world.setConnected(session.player, true);
        session.player.input.trigger = false;
        session.player.consumedTriggerPressSeq = session.player.triggerPressSeq;
        session.player.input.dash = false;
        session.player.dashQueued = null;

        this.enforceIdleSessionCap();
        this.stats.welcomesSent += 1;
        this.sendRaw(
            ws,
            JSON.stringify({ v: PROTOCOL_VERSION, type: 'welcome', id: session.id, sessionToken: session.token })
        );
    }

    private findCoopSpawn(coopGroup: string): { x: number; y: number } | null {
        let buddy: { x: number; y: number } | null = null;
        const avoid: { x: number; y: number }[] = [];
        let groupSessions = 0;
        let firstJoinedAtMs = Number.POSITIVE_INFINITY;
        for (const s of this.sessionsByToken.values()) {
            // Count offline sessions in grace too, otherwise reconnects could bypass the four-member group limit.
            if (s.coopGroup === coopGroup && (s.socket !== null || s.expiresAtMs > this.simulationTimeMs)) {
                groupSessions += 1;
                firstJoinedAtMs = Math.min(firstJoinedAtMs, s.coopGroupSinceMs ?? this.simulationTimeMs);
            }
            if (!s.player.connected || s.player.isDead || !s.player.inWorld) continue;
            const pos = { x: s.player.body.position.x, y: s.player.body.position.y };
            avoid.push(pos);
            if (s.coopGroup === coopGroup) buddy = pos;
        }
        // Nearby starts are only for a compact group within COOP_GROUP_JOIN_WINDOW_MS of its first session.
        if (!buddy || groupSessions >= COOP_GROUP_MAX_MEMBERS) return null;
        if (this.simulationTimeMs - firstJoinedAtMs > COOP_GROUP_JOIN_WINDOW_MS) return null;
        const obstacles = this.world.nonPlayerObstacleShapes();
        // Living boss and zombie bodies are obstacles too: teammates must not spawn inside the boss or a zombie crowd.
        if (this.world.boss && this.world.boss.inWorld) {
            const b = this.world.boss.body.position;
            obstacles.push(makeCircleShape(BOSS_ID, b.x, b.y, BOSS_RADIUS));
        }
        for (const z of this.world.zombies) {
            if (!z.inWorld) continue;
            const zp = z.body.position;
            obstacles.push(makeCircleShape(z.id, zp.x, zp.y, ZOMBIE_RADIUS));
        }
        return chooseCoopSpawnNear(buddy, avoid, obstacles, this.world.worldSize, () => this.world.rng());
    }

    private onSocketClose(ws: WebSocket): void {
        this.pendingSockets.delete(ws);
        this.bucketsBySocket.delete(ws);
        this.aliveSockets.delete(ws);
        const session = this.socketToSession.get(ws);
        this.socketToSession.delete(ws);
        if (!session || session.socket !== ws) return;
        session.socket = null;
        session.expiresAtMs = this.simulationTimeMs + this.sessionGraceMs;
        session.delta.clearPendingEvents();
        this.world.setConnected(session.player, false);
        this.enforceIdleSessionCap();
    }

    private closeSocket(ws: WebSocket, code: number, reason: string): void {
        try {
            if (ws.readyState === WebSocket.CLOSING || ws.readyState === WebSocket.CLOSED) return;
            ws.close(code, reason);
        } catch {
            ws.terminate();
        }
    }

    private sendRaw(ws: WebSocket, text: string): boolean {
        try {
            if (ws.readyState !== WebSocket.OPEN) return false;
            ws.send(text);
            this.stats.bytesSent += Buffer.byteLength(text);
            return true;
        } catch {
            return false;
        }
    }

    pruneExpiredSessions(nowMs: number): void {
        for (const [token, session] of Array.from(this.sessionsByToken.entries())) {
            if (session.socket === null && nowMs >= session.expiresAtMs) {
                this.evictSession(session, token);
            }
        }
        for (let i = this.forcedTerminations.length - 1; i >= 0; i -= 1) {
            const item = this.forcedTerminations[i];
            if (nowMs >= item.atMs || item.ws.readyState === WebSocket.CLOSED) {
                this.forcedTerminations.splice(i, 1);
                if (item.ws.readyState !== WebSocket.CLOSED) item.ws.terminate();
            }
        }
    }

    enforceIdleSessionCap(): void {
        const idle = Array.from(this.sessionsByToken.entries())
            .filter(([, session]) => session.socket === null)
            .toSorted((a, b) => a[1].expiresAtMs - b[1].expiresAtMs);
        while (idle.length > this.maxIdleSessions) {
            const entry = idle.shift();
            if (!entry) break;
            this.evictSession(entry[1], entry[0]);
        }
    }

    private evictSession(session: SessionEntry, tokenKey: string): void {
        this.sessionsByToken.delete(tokenKey);
        if (session.token !== tokenKey) this.sessionsByToken.delete(session.token);
        if (session.socket) this.socketToSession.delete(session.socket);
        this.world.removePlayer(session.player);
    }

    private checkPendingHellos(): void {
        for (const [ws, pending] of Array.from(this.pendingSockets.entries())) {
            if (this.simulationTimeMs - pending.connectedAtSimMs >= this.helloTimeoutMs) {
                this.pendingSockets.delete(ws);
                this.closeSocket(ws, 1008, 'hello-timeout');
            }
        }
    }

    private tickLoop(): void {
        const now = performance.now();
        const deltaMs = Math.min(MAX_FRAME_MS, Math.max(0, now - this.lastRealMs));
        this.lastRealMs = now;
        this.simAccumulatorMs += deltaMs;

        let steps = 0;
        while (this.simAccumulatorMs >= STEP_MS && steps < 15) {
            const t0 = performance.now();
            this.simulationTimeMs += STEP_MS;
            this.world.step(STEP_SECONDS, this.simulationTimeMs);
            this.pruneExpiredSessions(this.simulationTimeMs);
            this.checkPendingHellos();
            const stepMs = performance.now() - t0;
            this.simRing.push(stepMs);
            this.serverFrameWindow.push(t0 + stepMs, stepMs);
            this.simAccumulatorMs -= STEP_MS;
            steps += 1;
        }
        if (this.simAccumulatorMs > STEP_MS * 15) this.simAccumulatorMs = 0;
    }

    broadcast(): void {
        const wss = this.wss;
        if (!wss || this.onlineCount === 0) {
            this.world.drainEvents();
            return;
        }
        const t0 = performance.now();
        const tick = this.world.tick;
        const serverTimeMs = this.simulationTimeMs;

        const playerStates = this.world.buildPlayerStates();
        const players: PlayerEntry[] = playerStates.map((p) => ({
            id: p.id,
            state: p,
            json: JSON.stringify(p),
            x: p.x,
            y: p.y
        }));

        const objectStates = this.world.buildObjectStates();
        const objects: ObjectEntry[] = objectStates.map((o) => ({
            id: o.id,
            json: JSON.stringify(o),
            x: o.x,
            y: o.y
        }));

        const eventEntries: EventEntry[] = this.world
            .drainEvents()
            .map((ev) => ({ event: ev, json: JSON.stringify(ev) }));

        const nowPerfMs = performance.now();
        if (nowPerfMs - this.serverStatsCalculatedAtMs >= SERVER_TICK_STATS_REFRESH_MS) {
            this.serverStatsCalculatedAtMs = nowPerfMs;
            const stats = this.serverFrameWindow.percentiles(nowPerfMs);
            this.serverStatsJson = `{"p95Ms":${Math.round(stats.p95Ms * 10) / 10},"p99Ms":${Math.round(stats.p99Ms * 10) / 10}}`;
        }

        for (const session of this.sessionsByToken.values()) {
            const ws = session.socket;
            if (!ws || ws.readyState !== WebSocket.OPEN) continue;
            const player = session.player;
            const cx = player.body.position.x;
            const cy = player.body.position.y;
            const radius = player.viewRadius;

            session.delta.collectEvents(eventEntries, cx, cy, radius, session.id);

            const buffered = this.bufferedOverrides.get(ws) ?? ws.bufferedAmount;
            if (!session.delta.canSend(buffered)) {
                session.delta.markBackpressureSkipped();
                this.stats.backpressureSkips += 1;
                continue;
            }

            const bs = performance.now();
            const self: SelfState = this.world.buildSelfState(player, this.world.lastNowMs);
            const input: DeltaBuildInput = {
                self,
                centerX: cx,
                centerY: cy,
                radius,
                players,
                objects,
                events: eventEntries,
                tick,
                serverTimeMs,
                ackInputSeq: player.tickAckInputSeq,
                serverStatsJson: this.serverStatsJson
            };
            const built = session.delta.buildJson(input);
            if (!built) continue;
            const bs2 = performance.now();
            this.bBuildTotalMs += bs2 - bs;
            const ss = performance.now();
            const ok = this.sendRaw(ws, built.json);
            this.bSendTotalMs += performance.now() - ss;
            if (ok) {
                session.delta.commitAfterSend(input);
                this.stats.broadcastMessagesSent += 1;
            } else {
                session.delta.markBackpressureSkipped();
            }
        }
        const broadcastEndMs = performance.now();
        const broadcastMs = broadcastEndMs - t0;
        this.broadcastRing.push(broadcastMs);
        this.serverFrameWindow.push(broadcastEndMs, broadcastMs);
        this.broadcastCountInWindow += 1;
    }

    setBufferedAmountForTest(ws: WebSocket, bytes: number): void {
        this.bufferedOverrides.set(ws, bytes);
    }

    clearBufferedAmountForTest(ws: WebSocket): void {
        this.bufferedOverrides.delete(ws);
    }

    private emitMetrics(): void {
        const eventLoopP95Ms = this.eventLoopHistogram.percentile(95) / 1e6;
        const simulateP95Ms = this.simRing.percentile(95);
        const broadcastP95Ms = this.broadcastRing.percentile(95);
        const n = Math.max(1, this.broadcastCountInWindow);
        const buildLoopMs = this.bBuildTotalMs / n;
        const sendLoopMs = this.bSendTotalMs / n;
        this.eventLoopHistogram.reset();
        this.simRing.reset();
        this.broadcastRing.reset();
        this.bBuildTotalMs = 0;
        this.bSendTotalMs = 0;
        this.broadcastCountInWindow = 0;
        console.log(
            JSON.stringify({
                event: 'metrics',
                tick: this.world.tick,
                online: this.onlineCount,
                eventLoopP95Ms: Math.round(eventLoopP95Ms * 100) / 100,
                simulateP95Ms: Math.round(simulateP95Ms * 1000) / 1000,
                broadcastP95Ms: Math.round(broadcastP95Ms * 1000) / 1000,
                shotsFired: this.world.shotsFired,
                backpressureSkips: this.stats.backpressureSkips,
                buildLoopMs: Math.round(buildLoopMs * 1000) / 1000,
                sendLoopMs: Math.round(sendLoopMs * 1000) / 1000
            })
        );
    }
}

export function parseAllowedOrigins(raw: string | undefined): string[] {
    if (!raw) return [];
    return raw
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
}

export function createGameServer(options: GameServerOptions = {}): GameServer {
    return new GameServer(options);
}
