/* oxlint-disable eslint/no-await-in-loop -- matrix checks run sequentially against one server */
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { test } from 'node:test';

import { WebSocket } from 'ws';

import { createGameServer } from '../../server/GameServer.ts';

import {
    SocketBag,
    buildUpgradeRequest,
    closeHttpServerBounded,
    connectWelcomed,
    encodeMaskedFrame,
    expectUpgradeRejected,
    flushClientSocket,
    httpGet,
    inputPayload,
    openTestSocket,
    playerBodiesInPhysics,
    rawTcpExchange,
    rawWsConnect,
    readHttpServerPort,
    sendRawFramesAndWaitClose,
    sessionForPlayer,
    sleep,
    startStandaloneProcess,
    startTestServer,
    stopChildWithSignal,
    waitFor,
    waitForClose
} from './helpers.ts';

test(
    'standalone child survives oversized text, deflate bomb attempt, binary, invalid UTF-8 and malformed raw frames',
    { timeout: 30_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const proc = await startStandaloneProcess({}, bag);
        const { child, port } = proc;
        const url = `ws://127.0.0.1:${port}/ws`;

        const anchor = await connectWelcomed(url, {}, bag);
        await waitFor(() => anchor.lastSnapshot !== null);
        const anchorTickStart = anchor.lastSnapshot!.tick;
        assert.equal(anchor.welcomeCount, 1);

        // 32 KiB text > maxPayload 16 KiB
        const big32 = await openTestSocket(url, {}, bag);
        big32.sendRaw('a'.repeat(32 * 1024));
        assert.equal((await waitForClose(big32)).code, 1009);

        // A 1 MiB text frame is also rejected by maxPayload without crashing the process.
        const big1m = await openTestSocket(url, {}, bag);
        big1m.sendRaw('b'.repeat(1024 * 1024));
        assert.equal((await waitForClose(big1m)).code, 1009);

        // perMessageDeflate client: the server does not negotiate the extension.
        const deflateClient = await connectWelcomed(url, { perMessageDeflate: true }, bag);
        assert.ok(
            !deflateClient.ws.extensions.includes('permessage-deflate'),
            `extensions=${deflateClient.ws.extensions}`
        );
        deflateClient.sendRaw('A'.repeat(200_000));
        assert.equal((await waitForClose(deflateClient)).code, 1009);

        // A binary frame is closed with code 1003.
        const bin = await connectWelcomed(url, {}, bag);
        bin.ws.send(Buffer.from([1, 2, 3]), { binary: true });
        assert.equal((await waitForClose(bin)).code, 1003);

        // Invalid UTF-8 sequence in a text frame with a valid RFC6455 mask.
        const rawUtf8 = await rawWsConnect(port, '/ws');
        const utf8Outcome = await sendRawFramesAndWaitClose(
            rawUtf8,
            [encodeMaskedFrame(0x1, Uint8Array.of(0xff, 0xfe))],
            bag
        );
        assert.equal(utf8Outcome.closed, true);
        assert.equal(utf8Outcome.closeCode, 1007);

        // RSV1 bit without negotiated permessage-deflate: raw frame over TCP.
        const rawRsv = await rawWsConnect(port, '/ws');
        const rsvOutcome = await sendRawFramesAndWaitClose(
            rawRsv,
            [encodeMaskedFrame(0x1, Buffer.from('fake compressed payload'), { rsv1: true })],
            bag
        );
        assert.equal(rsvOutcome.closed, true);

        // Malformed close frame with invalid close code (999) and an unmasked client frame.
        const rawClose = await rawWsConnect(port, '/ws');
        const closeOutcome = await sendRawFramesAndWaitClose(
            rawClose,
            [encodeMaskedFrame(0x8, Uint8Array.of(0x03, 0xef))],
            bag
        );
        assert.equal(closeOutcome.closed, true);

        const rawUnmasked = await rawWsConnect(port, '/ws');
        const unmaskedOutcome = await sendRawFramesAndWaitClose(
            rawUnmasked,
            [encodeMaskedFrame(0x1, Buffer.from('{}'), { masked: false })],
            bag
        );
        assert.equal(unmaskedOutcome.closed, true);

        assert.equal(child.exitCode, null, `child exited: ${proc.getStderr()}`);
        assert.equal(child.signalCode, null);
        assert.equal(child.killed, false);
        assert.equal(anchor.closed, false, 'anchor client must stay connected');
        assert.equal(anchor.ws.readyState, WebSocket.OPEN);
        await waitFor(() => (anchor.lastSnapshot?.tick ?? 0) > anchorTickStart + 5, 3000);

        const fresh = await connectWelcomed(url, {}, bag);
        await waitFor(() => fresh.lastSnapshot !== null);
        const t0 = fresh.lastSnapshot!.tick;
        await waitFor(() => (fresh.lastSnapshot?.tick ?? 0) > t0);
        assert.equal(anchor.welcomeCount, 1);

        const exit = await stopChildWithSignal(child, 'SIGTERM', 3000);
        assert.equal(exit.code, 0);
        assert.equal(exit.signal, null);
    }
);

test(
    'standalone child survives bad upgrade URLs, Host port overflow, non-/ws path and pre-hello garbage',
    { timeout: 30_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const proc = await startStandaloneProcess({ ALLOWED_ORIGINS: 'https://game.example.com' }, bag);
        const { child, port } = proc;
        const url = `ws://127.0.0.1:${port}/ws`;
        const host = `127.0.0.1:${port}`;

        const badTargets = [
            { target: 'http://example.com:99999/ws', reqHost: 'example.com:99999' },
            { target: 'http://[invalid/ws', reqHost: host },
            { target: '/ws', reqHost: 'badhost:99999', headers: { Origin: 'https://evil.example' } },
            { target: '/other', reqHost: host }
        ];
        for (const item of badTargets) {
            const res = await rawTcpExchange(port, buildUpgradeRequest(item.target, item.reqHost, item.headers ?? {}));
            assert.equal(res.timedOut, false, `upgrade request hung for ${item.target}`);
            assert.equal(res.closed, true);
            assert.ok(!res.rawResponse.includes('101 Switching Protocols'), `unexpected 101 for ${item.target}`);
            if (res.statusLine !== null) {
                assert.ok(/^HTTP\/1\.1 (400|403|404) /.test(res.statusLine), `unexpected status ${res.statusLine}`);
            }
        }

        // Host with port 99999 and no Origin must not reach new URL or crash the server; upgrade to /ws succeeds.
        const hostOverflow = await new Promise<string>((resolve, reject) => {
            const sock = net.connect(port, '127.0.0.1');
            const timer = setTimeout(() => {
                sock.destroy();
                reject(new Error('Host: badhost:99999 upgrade timed out'));
            }, 2000);
            sock.on('connect', () => {
                sock.write(buildUpgradeRequest('/ws', 'badhost:99999'));
            });
            sock.on('data', (chunk: Buffer) => {
                clearTimeout(timer);
                const text = chunk.toString('utf8');
                sock.destroy();
                resolve(text);
            });
            sock.on('error', (err: Error) => {
                clearTimeout(timer);
                reject(err);
            });
        });
        assert.ok(hostOverflow.includes('101'), `expected 101 for Host: badhost:99999 without Origin: ${hostOverflow}`);

        // Malformed Origin http://[invalid is rejected with 403 without crashing.
        const badOriginUpgrade = await rawTcpExchange(
            port,
            buildUpgradeRequest('/ws', host, { Origin: 'http://[invalid' })
        );
        assert.equal(badOriginUpgrade.timedOut, false);
        assert.ok(!badOriginUpgrade.rawResponse.includes('101 Switching Protocols'));

        // ALLOWED_ORIGINS from the child process environment accepts the specified Origin.
        const allowedByEnv = await connectWelcomed(url, { origin: 'https://game.example.com' }, bag);
        assert.ok(allowedByEnv.id);

        // Before hello, invalid JSON and non-hello commands close with 1008; an incorrect version closes with 4002.
        const preInvalidJson = await openTestSocket(url, { onOpenSend: '{' }, bag);
        assert.equal((await waitForClose(preInvalidJson)).code, 1008);

        const preInput = await openTestSocket(
            url,
            { onOpenSend: JSON.stringify(inputPayload(1, { trigger: true })) },
            bag
        );
        assert.equal((await waitForClose(preInput)).code, 1008);

        for (const badVersionHello of ['{"v":2,"type":"hello"}', '{"v":99,"type":"hello"}', '{"type":"hello"}']) {
            const c = await openTestSocket(url, { onOpenSend: badVersionHello }, bag);
            assert.equal((await waitForClose(c)).code, 4002);
            assert.equal(c.welcomeCount, 0);
        }

        // Schema fuzzing on an authorized child-process socket: the socket remains open and functional.
        const schemaVictim = await connectWelcomed(url, {}, bag);
        const payloads = [
            '{',
            'null',
            '[]',
            '"str"',
            '123',
            '{}',
            '['.repeat(5000) + ']'.repeat(5000),
            '{"v":3,"type":"input","seq":1e999,"moveX":1e999,"moveY":0,"aimAngle":0,"running":false,"trigger":false,"dash":false}',
            JSON.stringify({ v: 3, type: 'switchWeapon', weaponId: 'laser-999' })
        ];
        for (const p of payloads) schemaVictim.sendRaw(p);
        schemaVictim.sendRaw(
            JSON.stringify({ ...inputPayload(500, { moveX: 0 }), sessionToken: 'attacker-token', damage: 9999 })
        );
        await flushClientSocket(schemaVictim);
        assert.equal(schemaVictim.ws.readyState, WebSocket.OPEN);
        assert.equal(schemaVictim.welcomeCount, 1);
        schemaVictim.sendJson(inputPayload(501, { trigger: false }));
        await flushClientSocket(schemaVictim);
        assert.equal(schemaVictim.ws.readyState, WebSocket.OPEN);

        // A query on /ws is allowed because pathname === '/ws'.
        const queryClient = await connectWelcomed(`ws://127.0.0.1:${port}/ws?foo=1`, {}, bag);
        assert.ok(queryClient.id);

        assert.equal(child.exitCode, null, `child exited: ${proc.getStderr()}`);
        assert.equal(child.killed, false);

        const fresh = await connectWelcomed(url, {}, bag);
        await waitFor(() => fresh.lastSnapshot !== null);
        const tick0 = fresh.lastSnapshot!.tick;
        await waitFor(() => (fresh.lastSnapshot?.tick ?? 0) > tick0);

        const exit = await stopChildWithSignal(child, 'SIGTERM', 3000);
        assert.equal(exit.code, 0);
        assert.equal(exit.signal, null);
    }
);

function embeddedCompanionUpgrade(req: http.IncomingMessage, socket: Duplex): void {
    if ((req.url ?? '').startsWith('/ws')) return;
    socket.write('HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 6\r\n\r\nhmr-ok');
    socket.destroy();
}

test(
    'embedded http.Server GameServer survives fuzz, rejects binary before JSON.parse and keeps Origin/upgrade rules',
    { timeout: 30_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const httpServer = http.createServer((_req, res) => {
            res.writeHead(200, { 'content-type': 'text/plain' });
            res.end('embedded-http-ok');
        });
        httpServer.on('upgrade', embeddedCompanionUpgrade);
        await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', () => resolve()));
        bag.addDisposer(async () => {
            httpServer.off('upgrade', embeddedCompanionUpgrade);
            await closeHttpServerBounded(httpServer);
        });

        const gs = createGameServer({ server: httpServer, embedded: true });
        await gs.start();
        bag.addDisposer(() => gs.stop());
        const port = readHttpServerPort(httpServer);
        const url = `ws://127.0.0.1:${port}/ws`;

        const anchor = await connectWelcomed(url, {}, bag);
        await waitFor(() => anchor.lastSnapshot !== null);

        // Binary frames: binaryRejected increases, parsedMessages does not (JSON.parse was not called).
        const binaryOnlyClients = await Promise.all([
            connectWelcomed(url, {}, bag),
            connectWelcomed(url, {}, bag),
            connectWelcomed(url, {}, bag)
        ]);
        await flushClientSocket(anchor);
        const statsBeforeBin = gs.getStats();
        for (const bc of binaryOnlyClients) {
            bc.ws.send(Buffer.from([1, 2, 3]), { binary: true });
        }
        for (const bc of binaryOnlyClients) {
            assert.equal((await waitForClose(bc)).code, 1003);
        }
        await flushClientSocket(anchor);
        const statsAfterBin = gs.getStats();
        assert.equal(statsAfterBin.binaryRejected - statsBeforeBin.binaryRejected, 3);
        assert.equal(
            statsAfterBin.parsedMessages - statsBeforeBin.parsedMessages,
            0,
            'binary frames must never be counted as parsed JSON messages'
        );

        const big = await openTestSocket(url, {}, bag);
        big.sendRaw('a'.repeat(32 * 1024));
        assert.equal((await waitForClose(big)).code, 1009);

        const deflateEmb = await connectWelcomed(url, { perMessageDeflate: true }, bag);
        assert.ok(!deflateEmb.ws.extensions.includes('permessage-deflate'));
        deflateEmb.sendRaw('A'.repeat(200_000));
        assert.equal((await waitForClose(deflateEmb)).code, 1009);

        const hostOverflowRaw = await rawWsConnect(port, '/ws', 3000, 'badhost:99999');
        assert.ok(hostOverflowRaw.statusLine.includes('101'));
        bag.trackRaw(hostOverflowRaw.socket).destroy();

        const rawUtf8 = await rawWsConnect(port, '/ws');
        const utf8Outcome = await sendRawFramesAndWaitClose(
            rawUtf8,
            [encodeMaskedFrame(0x1, Uint8Array.of(0xff, 0xfe))],
            bag
        );
        assert.equal(utf8Outcome.closed, true);
        assert.equal(utf8Outcome.closeCode, 1007);

        for (const target of ['http://example.com:99999/ws', 'http://[invalid/ws']) {
            const res = await rawTcpExchange(port, buildUpgradeRequest(target, 'example.com:99999'));
            assert.equal(res.timedOut, false);
            assert.ok(!res.rawResponse.includes('101 Switching Protocols'));
        }

        const otherUpgrade = await rawTcpExchange(port, buildUpgradeRequest('/other', `127.0.0.1:${port}`));
        assert.ok(
            otherUpgrade.rawResponse.includes('hmr-ok'),
            'embedded non-/ws upgrade must reach companion listener'
        );

        // Schema attacks on an established connection: v:3 with an invalid schema is ignored without closing.
        const tokenBefore = anchor.token!;
        const invalidBefore = gs.getStats().invalidMessages;
        const invalidPayloads: string[] = [
            '{',
            'null',
            '[]',
            '"str"',
            '123',
            '{}',
            '{"v":3,"type":"input","seq":1e999,"moveX":0,"moveY":0,"aimAngle":0,"running":false,"trigger":false,"dash":false}',
            '{"v":3,"type":"input","seq":2,"moveX":1e999,"moveY":0,"aimAngle":0,"running":false,"trigger":false,"dash":false}',
            '['.repeat(5000) + ']'.repeat(5000),
            JSON.stringify({ v: 3, type: 'switchWeapon', weaponId: 'laser-999' })
        ];
        for (const text of invalidPayloads) anchor.sendRaw(text);

        // Valid input with extra fields (sessionToken, damage, x, y): the validator strips the fields.
        anchor.sendRaw(
            JSON.stringify({
                ...inputPayload(900, { moveX: 0, moveY: 0, trigger: false }),
                sessionToken: 'attacker-token',
                damage: 9999,
                x: 1,
                y: 1
            })
        );
        await flushClientSocket(anchor);

        const afterAttacks = gs.getStats();
        assert.equal(afterAttacks.invalidMessages - invalidBefore, invalidPayloads.length);
        assert.equal(anchor.ws.readyState, WebSocket.OPEN, 'schema-invalid v3 messages must not close attached socket');
        assert.equal(anchor.welcomeCount, 1);
        const session = sessionForPlayer(gs, anchor.id!);
        assert.equal(session.token, tokenBefore);
        assert.equal(gs.sessionsByToken.has('attacker-token'), false, 'token in input payload must be ignored');
        assert.equal(session.player.lastInputSeq, 900);
        const maxAmmo = 24;
        assert.ok(session.player.hp >= 0 && session.player.hp <= 100);
        for (const v of Object.values(session.player.ammoByWeapon)) {
            assert.ok(v >= 0 && v <= maxAmmo);
        }

        anchor.sendJson(inputPayload(901));
        await flushClientSocket(anchor);
        assert.equal(session.player.lastInputSeq, 901, 'socket still applies valid input after schema attacks');

        const httpRes = await httpGet(port, '/');
        assert.equal(httpRes.statusCode, 200);
        assert.equal(httpRes.body, 'embedded-http-ok');

        const fresh = await connectWelcomed(url, {}, bag);
        await waitFor(() => fresh.lastSnapshot !== null);
        const t0 = fresh.lastSnapshot!.tick;
        await waitFor(() => (fresh.lastSnapshot?.tick ?? 0) > t0);
    }
);

test(
    'protocol version mismatch closes 4002 before and after hello without creating players',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);

        const badHellos: Record<string, unknown>[] = [
            { v: 2, type: 'hello' },
            { v: 99, type: 'hello' },
            { type: 'hello' }
        ];
        for (const h of badHellos) {
            const c = await openTestSocket(url, { onOpenSend: JSON.stringify(h) }, bag);
            const close = await waitForClose(c);
            assert.equal(close.code, 4002, `hello ${JSON.stringify(h)} must close 4002`);
            assert.equal(c.welcomeCount, 0);
        }
        await waitFor(() => server.pendingSockets.size === 0);
        assert.equal(server.world.players.size, 0, 'rejected hello must not create players');
        assert.equal(server.onlineCount, 0);

        const attached = await connectWelcomed(url, {}, bag);
        assert.equal(server.world.players.size, 1);
        attached.sendJson(inputPayload(1, { v: 2 }));
        assert.equal((await waitForClose(attached)).code, 4002, 'post-hello v:2 must close 4002');
        assert.equal(attached.welcomeCount, 1);
        await waitFor(() => server.onlineCount === 0);
    }
);

test(
    'Origin and CSWSH matrix enforces exact Host/allowedOrigins match and rejects malformed Origin cleanly',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, port, url } = await startTestServer({ allowedOrigins: ['https://game.example.com'] }, bag);

        const rejectedOrigins = [
            'https://evil.example',
            'http://[invalid',
            `http://127.0.0.1:${port}.evil.com`,
            'http://127.0.0.1.evil.com',
            'http://evil.com?',
            'https://game.example.com.evil.com'
        ];
        for (const origin of rejectedOrigins) {
            const res = await expectUpgradeRejected(url, { origin }, bag);
            assert.equal(res.welcomed, false, `origin ${origin} must not be welcomed`);
            assert.equal(res.statusCode, 403, `origin ${origin} must get HTTP 403`);
        }
        assert.equal(server.world.players.size, 0, 'rejected origins create zero players');
        assert.equal(server.onlineCount, 0);

        const noOrigin = await connectWelcomed(url, {}, bag);
        const sameHost = await connectWelcomed(url, { origin: `http://127.0.0.1:${port}` }, bag);
        const allowed = await connectWelcomed(url, { origin: 'https://game.example.com' }, bag);

        for (const c of [noOrigin, sameHost, allowed]) {
            assert.ok(c.id);
            await waitFor(() => c.lastSnapshot !== null);
        }
        assert.equal(server.world.players.size, 3);

        // After accepted connections, a bad Origin is still rejected and a new normal client succeeds.
        const evilAfter = await expectUpgradeRejected(url, { origin: 'https://evil.example' }, bag);
        assert.equal(evilAfter.welcomed, false);
        assert.equal(evilAfter.statusCode, 403);
        const fresh = await connectWelcomed(url, {}, bag);
        assert.ok(fresh.id);
    }
);

test(
    'hello timeout: silent socket closes 1008 with no player or physics body, server keeps serving good clients',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({ helloTimeoutMs: 250 }, bag);

        const silent = await openTestSocket(url, {}, bag);
        assert.equal(server.world.players.size, 0);
        assert.equal(playerBodiesInPhysics(server).length, 0);

        const start = performance.now();
        assert.equal((await waitForClose(silent, 2000)).code, 1008);
        assert.ok(performance.now() - start < 2000);
        assert.equal(silent.welcomeCount, 0);
        assert.equal(server.world.players.size, 0);
        assert.equal(playerBodiesInPhysics(server).length, 0);

        const good = await connectWelcomed(url, {}, bag);
        assert.ok(good.id);
        await waitFor(() => good.lastSnapshot !== null);
    }
);

test(
    'first message input before hello closes 1008 without spawning bullets or moving players',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);

        const projectilesBefore = server.world.projectiles.size;
        const c = await openTestSocket(
            url,
            { onOpenSend: JSON.stringify(inputPayload(1, { trigger: true, moveX: 1, dash: true })) },
            bag
        );
        assert.equal((await waitForClose(c)).code, 1008);
        assert.equal(c.welcomeCount, 0);
        assert.equal(server.world.players.size, 0);
        assert.equal(server.world.projectiles.size, projectilesBefore);
        assert.equal(playerBodiesInPhysics(server).length, 0);

        const good = await connectWelcomed(url, {}, bag);
        assert.ok(good.id);
    }
);

test('first message invalid JSON before hello closes 1008 and server survives', { timeout: 20_000 }, async (t) => {
    const bag = new SocketBag();
    t.after(() => bag.cleanup());
    const { server, url } = await startTestServer({}, bag);

    const c = await openTestSocket(url, { onOpenSend: '{' }, bag);
    assert.equal((await waitForClose(c)).code, 1008);
    assert.equal(c.welcomeCount, 0);
    assert.equal(server.world.players.size, 0);

    const good = await connectWelcomed(url, {}, bag);
    assert.ok(good.id);
    await waitFor(() => good.lastSnapshot !== null);
    const t0 = good.lastSnapshot!.tick;
    await sleep(40);
    await waitFor(() => (good.lastSnapshot?.tick ?? 0) > t0);
});
