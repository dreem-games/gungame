import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import http from 'node:http';
import type { Duplex } from 'node:stream';
import { test } from 'node:test';

import { createGameServer } from '../../server/GameServer.ts';

import {
    REPO_ROOT,
    SocketBag,
    bodyRefCount,
    buildUpgradeRequest,
    closeHttpServerBounded,
    connectWelcomed,
    httpGet,
    isPortClosedByTcp,
    rawTcpExchange,
    readHttpServerPort,
    sessionForPlayer,
    sleep,
    stopChildWithSignal,
    waitFor,
    startStandaloneProcess
} from './helpers.ts';

test('GameServer start(port 0) -> stop -> start on same instance, idempotent stop and listener/timer cleanup', async (t) => {
    const bag = new SocketBag();
    const gs = createGameServer({ host: '127.0.0.1', port: 0 });
    t.after(async () => {
        await gs.stop();
        await bag.cleanup();
    });

    const first = await gs.start({ host: '127.0.0.1', port: 0 });
    assert.ok(first.port > 0, 'start() must resolve real ephemeral port');
    assert.equal(first.port, readHttpServerPort(gs.httpServer));
    const http1 = gs.httpServer!;
    assert.equal(http1.listening, true);
    assert.equal(http1.listenerCount('upgrade'), 1);

    const health = await httpGet(first.port, '/healthz');
    assert.equal(health.statusCode, 200);
    assert.equal(health.body, 'ok');

    const c1 = await connectWelcomed(`ws://127.0.0.1:${first.port}/ws`, {}, bag);
    await waitFor(() => c1.lastSnapshot !== null && c1.lastSnapshot.tick > 0);
    assert.equal(gs.world.players.size, 1);
    const tickBeforeStop = c1.lastSnapshot!.tick;
    await waitFor(() => (c1.lastSnapshot?.tick ?? 0) > tickBeforeStop);

    await Promise.all([gs.stop(), gs.stop()]);
    await gs.stop();
    assert.equal(http1.listening, false);
    assert.equal(http1.listenerCount('upgrade'), 0);
    assert.equal(gs.onlineCount, 0);
    await waitFor(() => c1.closed, 3000);

    const frozenTick = gs.world.tick;
    await sleep(120);
    assert.equal(gs.world.tick, frozenTick, 'simulation interval must be cleared after stop');
    assert.equal(await isPortClosedByTcp(first.port, 1500), true, 'old port must refuse TCP after stop');

    const second = await gs.start({ port: 0 });
    assert.ok(second.port > 0);
    const http2 = gs.httpServer!;
    assert.equal(http2.listening, true);
    assert.equal(http2.listenerCount('upgrade'), 1);

    const c2 = await connectWelcomed(`ws://127.0.0.1:${second.port}/ws`, {}, bag);
    assert.ok(c2.id !== null && c1.id !== null);
    assert.equal(gs.world.players.size, 1, 'no leftover players from previous run');
    await waitFor(() => (c2.lastSnapshot?.tick ?? -1) >= 2);
    const tA = c2.lastSnapshot!.tick;
    await waitFor(() => (c2.lastSnapshot?.tick ?? 0) > tA);
    assert.equal(bodyRefCount(gs, gs.world.players.get(c2.id!)!), 1);
});

test(
    'subprocess loops 5x start -> hello welcome -> close -> stop and exits itself with code 0 in <5s without process.exit',
    { timeout: 20_000 },
    () => {
        const childScript = `
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
const root = ${JSON.stringify(REPO_ROOT)};
const require = createRequire(path.join(root, 'package.json'));
const { WebSocket } = require('ws');
const { createGameServer } = await import(pathToFileURL(path.join(root, 'server', 'GameServer.ts')).href);
for (let i = 0; i < 5; i++) {
    const gs = createGameServer({ host: '127.0.0.1', port: 0 });
    const { port } = await gs.start();
    if (!port || port <= 0) throw new Error('bad port ' + port);
    const ws = new WebSocket('ws://127.0.0.1:' + port + '/ws', { perMessageDeflate: false });
    ws.on('error', () => {});
    await new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('welcome timeout on iter ' + i)), 3000);
        ws.on('open', () => ws.send(JSON.stringify({ v: 3, type: 'hello' })));
        ws.on('message', (data) => {
            const msg = JSON.parse(data.toString());
            if (msg.type === 'welcome') {
                clearTimeout(timer);
                resolve(null);
            }
        });
        ws.on('close', (code) => {
            clearTimeout(timer);
            reject(new Error('closed before welcome ' + code));
        });
    });
    await new Promise((resolve) => {
        if (ws.readyState === 3) return resolve(null);
        ws.once('close', () => resolve(null));
        ws.close();
        setTimeout(() => ws.terminate(), 500).unref();
    });
    await gs.stop();
}
console.log('LOOP_DONE iterations=5');
`;
        const startMs = performance.now();
        const result = spawnSync(process.execPath, ['--input-type=module', '-e', childScript], {
            cwd: REPO_ROOT,
            encoding: 'utf8',
            timeout: 10_000
        });
        const elapsedMs = performance.now() - startMs;

        assert.equal(result.error, undefined, `spawnSync error: ${String(result.error)}`);
        assert.equal(result.signal, null, `child killed by signal ${result.signal}: ${result.stderr}`);
        assert.equal(result.status, 0, `child exit code ${result.status}, stderr: ${result.stderr}`);
        assert.ok(result.stdout.includes('LOOP_DONE iterations=5'), `missing completion marker: ${result.stdout}`);
        assert.ok(
            elapsedMs < 5000,
            `5 start/stop cycles with natural exit took ${Math.round(elapsedMs)}ms (>= 5000ms)`
        );
    }
);

test('standalone node server/main.ts serves /ws, HTTP health, rejects /other upgrade and exits 0 on SIGTERM <3s', async (t) => {
    const bag = new SocketBag();
    t.after(() => bag.cleanup());
    const proc = await startStandaloneProcess({}, bag);
    const { port, child } = proc;

    assert.ok(port > 0);
    const listeningLines = proc
        .getStdout()
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l.startsWith('{') && l.includes('"listening"'));
    assert.equal(listeningLines.length, 1, 'single listening JSON line printed');

    const wsUrl = `ws://127.0.0.1:${port}/ws`;
    const client = await connectWelcomed(wsUrl, {}, bag);
    assert.ok(client.id);
    await waitFor(() => client.lastSnapshot !== null);
    const snapTick = client.lastSnapshot!.tick;
    await waitFor(() => (client.lastSnapshot?.tick ?? 0) > snapTick);

    const health = await httpGet(port, '/healthz');
    assert.equal(health.statusCode, 200);
    const rootHttp = await httpGet(port, '/');
    assert.equal(rootHttp.statusCode, 404);

    const otherUpgrade = await rawTcpExchange(port, buildUpgradeRequest('/other', `127.0.0.1:${port}`));
    assert.equal(otherUpgrade.timedOut, false);
    assert.equal(otherUpgrade.closed, true);
    assert.ok(!otherUpgrade.rawResponse.includes('101 Switching Protocols'), 'standalone must not upgrade /other');

    client.ws.close();
    await waitFor(() => client.closed, 2000);

    const exit = await stopChildWithSignal(child, 'SIGTERM', 3000);
    assert.equal(exit.code, 0, `stderr: ${proc.getStderr()}`);
    assert.equal(exit.signal, null);
    assert.ok(exit.elapsedMs < 3000, `SIGTERM shutdown took ${Math.round(exit.elapsedMs)}ms`);
});

test('embedded external http.Server: start/stop preserves baseline upgrade listeners and leaves http.Server open', async (t) => {
    const bag = new SocketBag();
    t.after(() => bag.cleanup());
    const httpServer = http.createServer((req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end(`external:${req.url}`);
    });
    const baselineUpgradeListeners = httpServer.listenerCount('upgrade');
    assert.equal(baselineUpgradeListeners, 0);

    await new Promise<void>((resolve, reject) => {
        httpServer.once('error', reject);
        httpServer.listen(0, '127.0.0.1', () => resolve());
    });
    bag.addDisposer(async () => {
        httpServer.removeAllListeners('upgrade');
        await closeHttpServerBounded(httpServer);
    });

    const gs = createGameServer({ server: httpServer, embedded: true, port: 0 });
    bag.addDisposer(() => gs.stop());

    const { port } = await gs.start();
    assert.ok(port > 0);
    assert.equal(gs.httpServer, httpServer);
    assert.equal(httpServer.listening, true);
    assert.equal(httpServer.listenerCount('upgrade'), baselineUpgradeListeners + 1);

    const client = await connectWelcomed(`ws://127.0.0.1:${port}/ws`, {}, bag);
    assert.ok(client.id);
    await waitFor(() => client.lastSnapshot !== null);

    await gs.stop();
    assert.equal(httpServer.listenerCount('upgrade'), baselineUpgradeListeners, 'upgrade listener removed on stop');
    assert.equal(httpServer.listening, true, 'external http.Server must stay listening after GameServer.stop()');
    const httpStillOk = await httpGet(port, '/alive');
    assert.equal(httpStillOk.statusCode, 200);
    assert.equal(httpStillOk.body, 'external:/alive');
});

test('embedded GameServer leaves non-/ws upgrades to companion listener and ignores ?session= query token', async (t) => {
    const bag = new SocketBag();
    t.after(() => bag.cleanup());
    const httpServer = http.createServer((_req, res) => {
        res.writeHead(200);
        res.end('ok');
    });
    const seenPaths: string[] = [];
    const companion = (req: http.IncomingMessage, socket: Duplex) => {
        const url = req.url ?? '';
        if (url.startsWith('/ws')) return;
        seenPaths.push(url);
        socket.write(
            'HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 6\r\nContent-Type: text/plain\r\n\r\nhmr-ok'
        );
        socket.destroy();
    };
    httpServer.on('upgrade', companion);
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
    bag.addDisposer(async () => {
        httpServer.off('upgrade', companion);
        await closeHttpServerBounded(httpServer);
    });

    const gs = createGameServer({ server: httpServer, embedded: true });
    bag.addDisposer(() => gs.stop());
    await gs.start();
    const port = readHttpServerPort(httpServer);

    const victim = await connectWelcomed(`ws://127.0.0.1:${port}/ws`, {}, bag);
    const victimToken = victim.token!;

    const withQuery = await connectWelcomed(`ws://127.0.0.1:${port}/ws?foo=1`, {}, bag);
    assert.ok(withQuery.id);
    assert.notEqual(withQuery.id, victim.id);

    const evilQuery = await connectWelcomed(
        `ws://127.0.0.1:${port}/ws?session=${encodeURIComponent(victimToken)}`,
        {},
        bag
    );
    assert.notEqual(evilQuery.id, victim.id, 'session token in URL query must be ignored');
    assert.notEqual(evilQuery.token, victimToken);
    assert.equal(victim.ws.readyState, 1, 'victim socket must remain open');
    assert.equal(sessionForPlayer(gs, victim.id!).socket !== null, true);

    const other = await rawTcpExchange(port, buildUpgradeRequest('/other', `127.0.0.1:${port}`));
    assert.equal(other.timedOut, false);
    assert.ok(other.rawResponse.includes('hmr-ok'), `companion should answer /other, got: ${other.rawResponse}`);
    assert.ok(seenPaths.includes('/other'), 'companion upgrade listener observed /other');

    await gs.stop();
    assert.equal(httpServer.listenerCount('upgrade'), 1, 'only companion upgrade listener remains');
    const afterStopOther = await rawTcpExchange(port, buildUpgradeRequest('/other', `127.0.0.1:${port}`));
    assert.ok(afterStopOther.rawResponse.includes('hmr-ok'));
});
