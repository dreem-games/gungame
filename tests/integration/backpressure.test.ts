import assert from 'node:assert/strict';
import { test } from 'node:test';

import { MAX_BUFFERED_BYTES, MAX_OBJECTS_PER_SNAPSHOT } from '../../shared/constants.ts';
import type { SnapshotMessage } from '../../shared/protocol.ts';

import {
    SocketBag,
    connectWelcomed,
    flushClientSocket,
    openTestSocket,
    placePlayerAt,
    sessionForPlayer,
    sleep,
    startTestServer,
    waitFor
} from './helpers.ts';

test(
    'backpressure skip: no frames sent, previous maps untouched, pending events cleared, tick grows, clean baseline recovery',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);
        const world = server.world;

        const client = await connectWelcomed(url, {}, bag);
        const other = await connectWelcomed(url, {}, bag);
        const cPlayer = world.players.get(client.id!)!;
        const bPlayer = world.players.get(other.id!)!;

        // B ставим недалеко от C, чтобы B попадал в prevPlayers получателя C
        placePlayerAt(world, bPlayer, cPlayer.body.position.x + 160, cPlayer.body.position.y);
        const session = sessionForPlayer(server, client.id!);
        const serverWs = session.socket!;

        await waitFor(() => client.baselineCount >= 1);
        await waitFor(() => !session.delta.needsBaseline && session.delta.prevPlayers.has(bPlayer.id), 3000);
        await flushClientSocket(client);

        const prevPlayersMap = session.delta.prevPlayers;
        const prevPlayersCopy = new Map(prevPlayersMap);
        const prevObjectsMap = session.delta.prevObjects;
        const prevObjectsCopy = new Map(prevObjectsMap);
        assert.ok(prevObjectsCopy.size > 0, 'recipient tracks visible objects in previous map');

        const overrideBytes = 66 * 1024;
        assert.ok(overrideBytes > MAX_BUFFERED_BYTES);
        server.setBufferedAmountForTest(serverWs, overrideBytes);

        const snapsBefore = client.snapshotCount;
        const skipsBefore = server.getStats().backpressureSkips;
        const tickBefore = world.tick;

        // Событие-маркер (damage: 7) и новый объект в радиусе видимости во время залипания буфера
        world.damagePlayer(bPlayer, 7, server.simulationTimeMs);
        const extraBox = world.spawnObject('box', cPlayer.body.position.x - 320, cPlayer.body.position.y);

        server.broadcast();
        server.broadcast();
        server.broadcast();
        await sleep(90); // периодические рассылки за 90 мс тоже должны пропускать этого получателя
        await flushClientSocket(client);

        assert.equal(client.snapshotCount, snapsBefore, 'zero snapshot frames delivered while bufferedAmount > limit');
        assert.ok(
            server.getStats().backpressureSkips - skipsBefore >= 3,
            'backpressure branch actually skipped multiple broadcasts'
        );
        assert.equal(session.delta.needsBaseline, true, 'needsBaseline raised on backpressure skip');
        assert.equal(session.delta.prevPlayers, prevPlayersMap, 'prevPlayers Map reference unchanged');
        assert.equal(session.delta.prevObjects, prevObjectsMap, 'prevObjects Map reference unchanged');
        assert.deepEqual(
            [...prevPlayersMap.entries()],
            [...prevPlayersCopy.entries()],
            'prevPlayers contents unchanged'
        );
        assert.deepEqual(
            [...prevObjectsMap.entries()],
            [...prevObjectsCopy.entries()],
            'prevObjects contents unchanged'
        );
        assert.equal(session.delta.pendingEvents.length, 0, 'stale pending events cleared on backpressure');
        assert.equal(session.delta.pendingEventJsons.length, 0, 'stale pending event JSONs cleared');
        assert.ok(
            world.tick > tickBefore,
            `simulation tick kept advancing during backpressure (${tickBefore} -> ${world.tick})`
        );

        // Снимаем залипание: получателю немедленно приходит полный baseline с актуальным миром и без старых событий
        const recoveryPromise = new Promise<SnapshotMessage>((resolve) => {
            const listener = (s: SnapshotMessage) => {
                if (s.baseline) {
                    client.snapshotListeners.delete(listener);
                    resolve(s);
                }
            };
            client.snapshotListeners.add(listener);
        });
        server.clearBufferedAmountForTest(serverWs);
        server.broadcast();
        const recovery = await recoveryPromise;

        assert.equal(recovery.baseline, true);
        assert.deepEqual(recovery.removedPlayers, [], 'baseline has empty removedPlayers');
        assert.deepEqual(recovery.removedObjects, [], 'baseline has empty removedObjects');
        assert.equal(recovery.self.id, client.id);

        const cx = cPlayer.body.position.x;
        const cy = cPlayer.body.position.y;
        const radius = cPlayer.viewRadius;
        const expectedObjectIds = new Set(
            world
                .buildObjectStates()
                .filter((o) => Math.hypot(o.x - cx, o.y - cy) <= radius)
                .map((o) => o.id)
        );
        assert.ok(expectedObjectIds.size < MAX_OBJECTS_PER_SNAPSHOT);
        assert.deepEqual(
            new Set(recovery.objects.map((o) => o.id)),
            expectedObjectIds,
            'baseline carries exact visible object set'
        );
        assert.ok(
            recovery.objects.some((o) => o.id === extraBox.id),
            'object spawned during stall present in recovery baseline'
        );
        assert.ok(
            recovery.players.some((p) => p.id === bPlayer.id),
            'visible player B present in recovery baseline'
        );
        const bInBaseline = recovery.players.find((p) => p.id === bPlayer.id)!;
        assert.equal(bInBaseline.hp, bPlayer.hp, 'recovered baseline state matches authoritative world');
        assert.ok(
            !recovery.events.some((e) => e.type === 'playerDamaged' && e.id === bPlayer.id && e.damage === 7),
            'stale pre-recovery marker event must not burst after stall'
        );
        assert.equal(session.delta.needsBaseline, false, 'commitAfterSend cleared needsBaseline after successful send');

        const snapsAfterRecovery = client.snapshotCount;
        await waitFor(() => client.snapshotCount > snapsAfterRecovery, 2000);
    }
);

test(
    'no synchronous broadcast on connect/close and mass 30-client connect/close never causes O(N^2) frame storm',
    { timeout: 25_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);

        const clients = await Promise.all(Array.from({ length: 30 }, () => openTestSocket(url, {}, bag)));
        await waitFor(() => server.pendingSockets.size === 30);
        assert.equal(server.onlineCount, 0);

        let broadcastCalls = 0;
        const origBroadcast = server.broadcast.bind(server);
        server.broadcast = () => {
            broadcastCalls += 1;
            origBroadcast();
        };
        t.after(() => {
            server.broadcast = origBroadcast;
        });

        await sleep(60);
        const sentBefore = server.getStats().broadcastMessagesSent;
        const t0 = performance.now();

        for (const c of clients) {
            c.sendJson({ v: 3, type: 'hello' });
        }
        await waitFor(() => clients.every((c) => c.lastWelcome !== null), 4000, 5);
        const connectElapsedMs = performance.now() - t0;
        const sentAtWelcome = server.getStats().broadcastMessagesSent;

        const maxPeriodicFramesConnect = (Math.ceil(connectElapsedMs / (1000 / 30)) + 2) * 30;
        const connectSentDelta = sentAtWelcome - sentBefore;
        assert.ok(
            connectSentDelta <= maxPeriodicFramesConnect && connectSentDelta < 300,
            `snapshot frames sent during 30-client connect: ${connectSentDelta} (periodic bound ${maxPeriodicFramesConnect}, O(N^2) would be >=465)`
        );
        for (const c of clients) {
            assert.equal(c.welcomeCount, 1);
            assert.equal(
                c.rawTypes[0],
                'welcome',
                `welcome must be first message on socket, got ${c.rawTypes.slice(0, 3).join(',')}`
            );
        }

        // Прямой синхронный вызов зарегистрированных обработчиков 'close' на серверном сокете:
        // ни одного вызова broadcast() и ни одного синхронно отправленного байта.
        const s0 = sessionForPlayer(server, clients[0].id!);
        const serverWs0 = s0.socket!;
        assert.ok(serverWs0.readyState === 1);
        const closeListeners = serverWs0.listeners('close');
        assert.ok(closeListeners.length >= 1);

        const broadcastCallsBeforeClose = broadcastCalls;
        const bytesBeforeClose = server.stats.bytesSent;
        const onlineBeforeClose = server.onlineCount;

        for (const listener of closeListeners) {
            Reflect.apply(listener, serverWs0, []);
        }

        assert.equal(
            broadcastCalls,
            broadcastCallsBeforeClose,
            'close handler does not call broadcast() synchronously'
        );
        assert.equal(server.stats.bytesSent, bytesBeforeClose, 'close handler sends zero bytes synchronously');
        assert.equal(s0.socket, null, 'close handler actually detached session');
        assert.equal(server.onlineCount, onlineBeforeClose - 1);

        // Массовое отключение оставшихся клиентов тоже не создаёт кадровой бури
        clients[0].ws.terminate();
        const sentBeforeMassClose = server.getStats().broadcastMessagesSent;
        const tClose = performance.now();
        for (let i = 1; i < clients.length; i += 1) {
            clients[i].ws.close();
        }
        await waitFor(() => server.onlineCount === 0, 4000, 10);
        const closeElapsedMs = performance.now() - tClose;
        const closeSentDelta = server.getStats().broadcastMessagesSent - sentBeforeMassClose;
        const maxPeriodicFramesClose = (Math.ceil(closeElapsedMs / (1000 / 30)) + 2) * 30;
        assert.ok(
            closeSentDelta <= maxPeriodicFramesClose && closeSentDelta < 300,
            `frames sent during 30-client close: ${closeSentDelta} (bound ${maxPeriodicFramesClose})`
        );
        await waitFor(() => server.pendingSockets.size === 0 && server.socketToSession.size === 0);
    }
);
