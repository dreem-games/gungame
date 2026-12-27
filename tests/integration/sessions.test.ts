/* oxlint-disable eslint/no-await-in-loop -- сессии в этом тесте подключаются и закрываются строго последовательно */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { WebSocket } from 'ws';

import {
    SocketBag,
    bodyRefCount,
    connectWelcomed,
    flushClientSocket,
    idleSessionCount,
    inputPayload,
    openTestSocket,
    placePlayerAt,
    playerBodiesInPhysics,
    sessionForPlayer,
    startTestServer,
    waitFor,
    waitForClose
} from './helpers.ts';

test(
    'token rotation, 4001 for old owner, late close isolation, dead old token and removedPlayers on disconnect',
    { timeout: 25_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);

        const a = await connectWelcomed(url, {}, bag);
        const idA = a.id!;
        const tok1 = a.token!;
        const playerA = server.world.players.get(idA)!;
        const sessionA = sessionForPlayer(server, idA);
        const aServerWs = sessionA.socket!;

        // Двигаем A реальным input по WS до смещения > 30 px
        const startX = playerA.body.position.x;
        a.sendJson(inputPayload(1, { moveX: 1, moveY: 0 }));
        await waitFor(() => Math.abs(playerA.body.position.x - startX) > 30, 3000);
        a.sendJson(inputPayload(2, { moveX: 0, moveY: 0 }));
        await waitFor(() => playerA.input.moveX === 0);
        await flushClientSocket(a);
        const xA = playerA.body.position.x;
        const yA = playerA.body.position.y;

        // Наблюдатель D рядом с A видит idA в списке players
        const d = await connectWelcomed(url, {}, bag);
        const playerD = server.world.players.get(d.id!)!;
        placePlayerAt(server.world, playerD, xA + 220, yA + 80);
        await waitFor(() => d.snapshots.some((s) => s.players.some((p) => p.id === idA)), 2000);
        const sessionD = sessionForPlayer(server, d.id!);
        assert.ok(sessionD.delta.prevPlayers.has(idA), 'observer D delta state tracks A');

        // B приходит с tok1: тот же id, новый токен, A получает close 4001
        const b = await connectWelcomed(url, { sessionToken: tok1 }, bag);
        assert.equal(b.id, idA);
        assert.notEqual(b.token, tok1);
        const tok2 = b.token!;

        const closeA = await waitForClose(a);
        assert.equal(closeA.code, 4001);
        assert.equal(a.welcomeCount, 1);
        assert.equal(server.sessionsByToken.has(tok1), false, 'old token removed from sessionsByToken on rotation');
        assert.equal(server.sessionsByToken.get(tok2), sessionA);
        assert.equal(server.sessionsByToken.size, 2);

        await waitFor(() => b.lastSnapshot !== null);
        const firstB = b.snapshots[0];
        assert.ok(
            Math.hypot(firstB.self.x - xA, firstB.self.y - yA) < 2,
            `B first snapshot position (${firstB.self.x}, ${firstB.self.y}) differs from saved (${xA}, ${yA})`
        );

        // Поздний close старого сокета A уже полностью обработан сервером — сессия остаётся за B
        await waitFor(() => !server.socketToSession.has(aServerWs));
        await flushClientSocket(b);
        const bServerWs = sessionA.socket;
        assert.ok(bServerWs !== null && bServerWs !== aServerWs);
        assert.equal(server.socketToSession.get(bServerWs), sessionA);
        assert.equal(sessionA.player.connected, true);

        // Виртуальный прогон истечения grace не должен удалять активную сессию B
        server.pruneExpiredSessions(server.simulationTimeMs + server.sessionGraceMs + 60_000);
        assert.equal(server.world.players.has(idA), true);
        assert.equal(playerA.connected, true);
        assert.equal(b.ws.readyState, 1);

        // B двигается по своим командам после чужого close
        const bxBefore = playerA.body.position.x;
        b.sendJson(inputPayload(1, { moveX: 1, moveY: 0 }));
        await waitFor(() => playerA.body.position.x - bxBefore > 20);
        b.sendJson(inputPayload(2, { moveX: 0, moveY: 0 }));

        // C со старым выведенным из индекса токеном tok1 получает нового игрока и не закрывает B
        const c = await connectWelcomed(url, { sessionToken: tok1 }, bag);
        assert.notEqual(c.id, idA);
        assert.notEqual(c.token, tok1);
        assert.notEqual(c.token, tok2);
        assert.equal(b.ws.readyState, 1, 'current owner B stays open when old token presented');
        assert.equal(playerA.connected, true);

        // B продолжает двигаться и после попытки входа по старому токену C
        const byBeforeC = playerA.body.position.y;
        b.sendJson(inputPayload(3, { moveX: 0, moveY: 1 }));
        await waitFor(() => playerA.body.position.y - byBeforeC > 15, 3000);
        b.sendJson(inputPayload(4, { moveX: 0, moveY: 0 }));
        assert.equal(b.ws.readyState, 1);

        // C отодвигаем подальше, чтобы не мешать проверкам
        placePlayerAt(server.world, server.world.players.get(c.id!)!, 5200, 5200);

        // Закрытие текущего владельца B: тело/игрок пропадают из buildPlayerStates, grace-сессия жива, D получает removedPlayers
        b.ws.close();
        await waitFor(() => !playerA.connected && sessionA.socket === null);
        assert.equal(server.sessionsByToken.get(sessionA.token), sessionA, 'grace session remains in sessionsByToken');
        assert.equal(
            server.world.buildPlayerStates().some((p) => p.id === idA),
            false,
            'buildPlayerStates excludes disconnected player'
        );
        assert.equal(bodyRefCount(server, playerA), 0);
        await waitFor(() => d.snapshots.some((s) => s.removedPlayers.includes(idA)), 2000);
    }
);

test(
    'idle session cap evicts oldest-expiring idle sessions without touching online slots and new players enter',
    { timeout: 25_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({ maxIdleSessions: 5 }, bag);

        const online1 = await connectWelcomed(url, {}, bag);
        const online2 = await connectWelcomed(url, {}, bag);
        assert.ok(online1.id && online2.id);
        assert.equal(server.onlineCount, 2);

        const closedInfo: Array<{ id: string; token: string }> = [];
        for (let i = 0; i < 8; i += 1) {
            const c = await connectWelcomed(url, {}, bag);
            assert.ok(idleSessionCount(server) <= 5, 'idle cap enforced on new session entry');
            const entry = sessionForPlayer(server, c.id!);
            const token = c.token!;
            closedInfo.push({ id: c.id!, token });
            c.ws.close();
            await waitFor(() => entry.socket === null);
        }

        assert.equal(server.onlineCount, 2, 'two persistent online players still connected');

        // После 8 последовательных входов с закрытием два самых старых idle-токена уже вытеснены автоматически
        assert.equal(server.sessionsByToken.has(closedInfo[0].token), false);
        assert.equal(server.world.players.has(closedInfo[0].id), false);
        assert.equal(server.sessionsByToken.has(closedInfo[1].token), false);
        assert.equal(server.world.players.has(closedInfo[1].id), false);

        // Детерминированная проверка критерия выселения: минимальное expiresAtMs (ближайшее к истечению)
        const idleEntries = [...server.sessionsByToken.values()].filter((e) => e.socket === null);
        assert.equal(idleEntries.length, 5, 'idle cap enforced on close');
        const extraPlayer = server.world.addPlayer('synthetic-idle-probe', { x: 450, y: 450 });
        const expectedEvicted = {
            ...idleEntries[0],
            id: extraPlayer.id,
            player: extraPlayer,
            token: 'synthetic-evict-token',
            expiresAtMs: 1000
        };
        const offsets = [3000, 4000, 6000, 2000, 5000];
        idleEntries.forEach((entry, idx) => {
            entry.expiresAtMs = offsets[idx];
        });
        server.sessionsByToken.set(expectedEvicted.token, expectedEvicted);

        server.enforceIdleSessionCap();

        assert.equal(idleSessionCount(server), 5);
        assert.equal(server.sessionsByToken.has(expectedEvicted.token), false);
        assert.equal(server.world.players.has(expectedEvicted.id), false);
        for (const entry of idleEntries) {
            if (entry === expectedEvicted) continue;
            assert.equal(server.sessionsByToken.get(entry.token), entry);
            assert.equal(server.world.players.has(entry.id), true);
        }
        assert.equal(server.onlineCount, 2, 'online sessions untouched by idle eviction');
        assert.equal(online1.ws.readyState, 1);
        assert.equal(online2.ws.readyState, 1);
        assert.equal(server.world.players.size, 7); // 2 онлайн + 5 idle

        // Новый игрок без токена входит нормально (лимит idle не вызывает 1013)
        const newcomer = await connectWelcomed(url, {}, bag);
        assert.ok(newcomer.id);
        assert.equal(server.onlineCount, 3);
        assert.ok(idleSessionCount(server) <= 5);
    }
);

test(
    '100 clients close(): all slots freed and 101st client gets welcome immediately',
    { timeout: 30_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({ maxPlayers: 100 }, bag);

        const clients = await Promise.all(Array.from({ length: 100 }, () => connectWelcomed(url, {}, bag)));
        assert.equal(new Set(clients.map((c) => c.id)).size, 100);
        assert.equal(server.onlineCount, 100);
        assert.equal([...server.world.players.values()].filter((p) => p.connected).length, 100);

        for (const c of clients) c.ws.close();
        await waitFor(() => server.onlineCount === 0, 5000);
        assert.equal(idleSessionCount(server), 100, 'idle grace sessions exist after close');
        assert.equal(playerBodiesInPhysics(server).length, 0);

        const next = await connectWelcomed(url, { timeoutMs: 3000 }, bag);
        assert.ok(next.id);
        assert.equal(next.closeCode, null);
        assert.equal(server.onlineCount, 1);
    }
);

test(
    '100 clients terminate(): all slots freed and 101st client gets welcome immediately',
    { timeout: 30_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({ maxPlayers: 100 }, bag);

        const clients = await Promise.all(Array.from({ length: 100 }, () => connectWelcomed(url, {}, bag)));
        assert.equal(new Set(clients.map((c) => c.id)).size, 100);
        assert.equal(server.onlineCount, 100);

        for (const c of clients) c.ws.terminate();
        await waitFor(() => server.onlineCount === 0, 5000);
        assert.equal(playerBodiesInPhysics(server).length, 0);

        const next = await connectWelcomed(url, { timeoutMs: 3000 }, bag);
        assert.ok(next.id);
        assert.equal(server.onlineCount, 1);
    }
);

test(
    'maxPlayers counts live sockets only: 4th gets 1013, after close new client welcomed with idle grace session kept',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({ maxPlayers: 3 }, bag);

        const c1 = await connectWelcomed(url, {}, bag);
        const c2 = await connectWelcomed(url, {}, bag);
        const c3 = await connectWelcomed(url, {}, bag);
        assert.equal(server.onlineCount, 3);

        const rejected = await openTestSocket(url, { onOpenSend: JSON.stringify({ v: 3, type: 'hello' }) }, bag);
        assert.equal((await waitForClose(rejected)).code, 1013);
        assert.equal(rejected.welcomeCount, 0);
        assert.equal(server.onlineCount, 3);
        assert.equal(server.world.players.size, 3);

        c1.ws.close();
        await waitFor(() => server.onlineCount === 2);
        assert.equal(idleSessionCount(server), 1);
        assert.equal(server.sessionsByToken.size, 3, 'one idle grace session still in sessionsByToken');

        const fresh = await connectWelcomed(url, {}, bag);
        assert.ok(fresh.id);
        assert.notEqual(fresh.id, c1.id);
        assert.equal(server.onlineCount, 3);
        assert.equal(server.sessionsByToken.size, 4);
        assert.equal([...server.world.players.values()].filter((p) => p.connected).length, 3);
        assert.ok(c2.ws.readyState === 1 && c3.ws.readyState === 1);
    }
);

test(
    'after resume replaced socket is detached from session and cannot poison lastInputSeq of new owner',
    { timeout: 15_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);

        const a = await connectWelcomed(url, {}, bag);
        const idA = a.id!;
        const session = sessionForPlayer(server, idA);
        const oldServerWs = session.socket!;
        assert.ok(oldServerWs);

        const b = await connectWelcomed(url, { sessionToken: session.token }, bag);
        assert.equal(b.id, idA);
        assert.notEqual(session.socket, oldServerWs);
        assert.equal(server.socketToSession.has(oldServerWs), false);

        const player = session.player;
        assert.equal(player.lastInputSeq, -1);

        // Даже если старый сокет ещё шлёт кадры до обработки close-фрейма, сервер их полностью игнорирует.
        const rawHandler = (
            server as unknown as {
                handleRawMessage(ws: WebSocket, data: Buffer, isBinary: boolean): void;
            }
        ).handleRawMessage.bind(server);
        rawHandler(oldServerWs, Buffer.from(JSON.stringify(inputPayload(999_999, { moveX: 1 }))), false);
        rawHandler(oldServerWs, Buffer.from(JSON.stringify({ v: 999, type: 'input' })), false);
        assert.equal(player.lastInputSeq, -1, 'старый сокет не должен менять lastInputSeq');
        assert.equal(b.closed, false, 'команды со старого сокета не закрывают сессию');

        b.sendJson(inputPayload(1, { moveX: 1 }));
        await waitFor(() => player.lastInputSeq === 1);
        assert.equal(player.input.moveX, 1);
    }
);

test(
    'heartbeat terminates sockets without pong (autoPong:false) and keeps responsive clients alive',
    { timeout: 15_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({ heartbeatIntervalMs: 80 }, bag);

        const good = await connectWelcomed(url, {}, bag);
        const deadWs = bag.trackSocket(new WebSocket(url, { autoPong: false }));
        let deadWelcomed = false;
        deadWs.on('message', (raw) => {
            const m = JSON.parse(String(raw)) as { type: string };
            if (m.type === 'welcome') deadWelcomed = true;
        });
        await new Promise<void>((resolve, reject) => {
            deadWs.once('open', () => {
                deadWs.send(JSON.stringify({ v: 3, type: 'hello' }));
                resolve();
            });
            deadWs.once('error', reject);
        });
        await waitFor(() => deadWelcomed && server.onlineCount === 2, 3000);
        assert.equal(good.closed, false);

        // Сервер сначала отправляет ping, на следующем интервале без pong вызывает terminate().
        await waitFor(() => deadWs.readyState === WebSocket.CLOSED, 2500);
        await waitFor(() => server.onlineCount === 1, 2000);
        assert.equal(sessionForPlayer(server, good.id!).socket !== null, true);

        await sleepMs(500);
        assert.equal(good.closed, false);
        assert.equal(good.ws.readyState, WebSocket.OPEN);
    }
);

function sleepMs(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}
