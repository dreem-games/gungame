import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import type { ViteDevServer } from 'vite';
import { build, createServer, preview } from 'vite';
import { WebSocket } from 'ws';

import {
    REPO_ROOT,
    SocketBag,
    connectWelcomed,
    getFreePort,
    httpGet,
    isPortClosedByTcp,
    readHttpServerPort,
    waitFor
} from './helpers.ts';

function hmrPathFor(vite: ViteDevServer): string {
    const base = vite.config.base || '/';
    const normalizedBase = base.endsWith('/') ? base : `${base}/`;
    const hmrOpt = vite.config.server.hmr;
    const hmrPath =
        typeof hmrOpt === 'object' && hmrOpt !== null && typeof hmrOpt.path === 'string' ? hmrOpt.path : undefined;
    if (!hmrPath || hmrPath === '/') return normalizedBase;
    return `${normalizedBase}${hmrPath.replace(/^\/+/, '')}`;
}

async function expectHmrConnected(port: number, hmrPath: string, bag: SocketBag, timeoutMs = 5000): Promise<void> {
    return new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}${hmrPath}`, 'vite-hmr', { perMessageDeflate: false });
        bag.trackSocket(ws);
        let settled = false;

        const cleanup = () => {
            clearTimeout(timer);
            ws.off('message', onMessage);
        };
        const onMessage = (data: WebSocket.RawData) => {
            const text = data.toString();
            try {
                const parsed: unknown = JSON.parse(text);
                if (typeof parsed === 'object' && parsed !== null && 'type' in parsed) {
                    const t = (parsed as Record<string, unknown>).type;
                    if (t === 'connected' && !settled) {
                        settled = true;
                        cleanup();
                        ws.close();
                        resolve();
                    }
                }
            } catch {
                // Не JSON — пропускаем, ждём connected.
            }
        };
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            ws.terminate();
            reject(new Error(`HMR did not send {"type":"connected"} within ${timeoutMs}ms on ${hmrPath}`));
        }, timeoutMs);

        ws.on('message', onMessage);
        ws.on('unexpected-response', (_req, res) => {
            if (settled) return;
            settled = true;
            cleanup();
            const status = res.statusCode;
            res.socket?.destroy();
            ws.terminate();
            reject(new Error(`HMR upgrade unexpected HTTP ${status} on ${hmrPath}`));
        });
        ws.on('close', (code) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(new Error(`HMR socket closed with ${code} before connected message on ${hmrPath}`));
        });
    });
}

test(
    'Vite dev gameWs plugin: HMR on / survives, game /ws works before and after vite.restart(), clean close',
    { timeout: 90_000 },
    async (t) => {
        const bag = new SocketBag();
        let vite: ViteDevServer | null = null;
        t.after(async () => {
            await bag.cleanup();
            if (vite) await vite.close();
        });

        const configFile = path.resolve('vite.config.mts');
        const freePort = await getFreePort();
        vite = await createServer({
            configFile,
            server: { host: '127.0.0.1', port: freePort, strictPort: true },
            logLevel: 'silent',
            appType: 'spa'
        });
        await vite.listen();

        const http1 = vite.httpServer!;
        assert.ok(http1.listening);
        const port1 = readHttpServerPort(http1);
        const upgradesBeforeRestart = http1.listenerCount('upgrade');
        assert.ok(upgradesBeforeRestart >= 1);
        const hmrPath = hmrPathFor(vite);

        // Настоящий Vite HMR получает {"type":"connected"} — игра не перехватывает "/"
        await expectHmrConnected(port1, hmrPath, bag);

        const game1 = await connectWelcomed(`ws://127.0.0.1:${port1}/ws`, {}, bag);
        assert.ok(game1.id);
        assert.ok(game1.token);
        await waitFor(() => game1.lastSnapshot !== null);
        assert.equal(game1.snapshots[0].baseline, true);
        assert.equal(game1.lastSnapshot!.self.id, game1.id);
        const t1 = game1.lastSnapshot!.tick;
        await waitFor(() => (game1.lastSnapshot?.tick ?? 0) > t1);

        // Рестарт Vite 8: старый http.Server закрывается, старый GameServer останавливается
        await vite.restart();
        const http2 = vite.httpServer!;
        assert.ok(http2.listening, 'new httpServer must be listening after restart');
        const port2 = readHttpServerPort(http2);

        await waitFor(() => !http1.listening, 5000);
        assert.equal(http1.listening, false, 'old httpServer closed by restart');
        assert.equal(http1.listenerCount('upgrade'), 0, 'old httpServer has no leftover upgrade listeners');
        assert.equal(
            http2.listenerCount('upgrade'),
            upgradesBeforeRestart,
            'no duplicate upgrade listeners attached on restarted httpServer'
        );
        await waitFor(() => game1.closed, 4000);
        assert.equal(game1.closed, true, 'old GameServer instance stopped and closed its game sockets on restart');

        // После рестарта ОБА подключения снова работают на актуальном httpServer порту
        await expectHmrConnected(port2, hmrPath, bag);

        const game2 = await connectWelcomed(`ws://127.0.0.1:${port2}/ws`, {}, bag);
        assert.ok(game2.id);
        assert.notEqual(game2.id, null);
        await waitFor(() => game2.lastSnapshot !== null);
        assert.equal(game2.lastSnapshot!.self.id, game2.id);
        assert.equal(game2.welcomeCount, 1);
        const t2 = game2.lastSnapshot!.tick;
        await waitFor(() => (game2.lastSnapshot?.tick ?? 0) > t2);

        // Закрываем Vite и проверяем снятие всех upgrade listeners и закрытие порта по TCP
        await bag.cleanup();
        await vite.close();

        assert.equal(http2.listening, false);
        assert.equal(http2.listenerCount('upgrade'), 0);
        assert.equal(http1.listenerCount('upgrade'), 0);
        assert.equal(await isPortClosedByTcp(port2, 2000), true, 'TCP port closed after vite.close()');
    }
);

test(
    'Vite preview gameWs plugin via configurePreviewServer serves /ws hello welcome and closes cleanly',
    { timeout: 90_000 },
    async (t) => {
        const bag = new SocketBag();
        let previewServer: Awaited<ReturnType<typeof preview>> | null = null;
        t.after(async () => {
            await bag.cleanup();
            if (previewServer) await previewServer.close();
        });

        const configFile = path.resolve('vite.config.mts');
        if (!fs.existsSync(path.join(REPO_ROOT, 'dist', 'index.html'))) {
            await build({ configFile, logLevel: 'silent' });
        }

        const freePort = await getFreePort();
        previewServer = await preview({
            configFile,
            preview: { host: '127.0.0.1', port: freePort, strictPort: true },
            logLevel: 'silent'
        });

        const httpServer = previewServer.httpServer;
        assert.ok(httpServer, 'preview httpServer exists');
        assert.ok(httpServer.listening);
        const port = readHttpServerPort(httpServer);

        const client = await connectWelcomed(`ws://127.0.0.1:${port}/ws`, {}, bag);
        assert.ok(client.id);
        assert.ok(client.token);
        await waitFor(() => client.lastSnapshot !== null);
        assert.equal(client.lastSnapshot!.self.id, client.id);
        const tick0 = client.lastSnapshot!.tick;
        await waitFor(() => (client.lastSnapshot?.tick ?? 0) > tick0);

        const page = await httpGet(port, '/');
        assert.equal(page.statusCode, 200);
        assert.ok(page.body.toLowerCase().includes('<html'), 'preview serves index.html over HTTP');

        await bag.cleanup();
        await previewServer.close();

        assert.equal(httpServer.listening, false);
        assert.equal(httpServer.listenerCount('upgrade'), 0);
        assert.equal(await isPortClosedByTcp(port, 2000), true);
    }
);
