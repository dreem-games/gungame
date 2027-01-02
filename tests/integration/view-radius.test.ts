import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { DEFAULT_VIEW_RADIUS, MAX_VIEW_RADIUS, MIN_VIEW_RADIUS } from '../../shared/constants.ts';
import type { SnapshotMessage } from '../../shared/protocol.ts';

import {
    SocketBag,
    TestClient,
    connectWelcomed,
    flushClientSocket,
    inputPayload,
    placePlayerAt,
    startTestServer,
    waitFor
} from './helpers.ts';

function attachClientMirror(client: TestClient, maxRadius: () => number) {
    const objects = new Set<string>();
    const players = new Set<string>();
    let synced = false;
    let lastTickSeen = -1;
    let baselines = 0;
    const aoiViolations: string[] = [];

    const apply = (s: SnapshotMessage): void => {
        if (s.tick <= lastTickSeen) return;
        lastTickSeen = s.tick;
        if (!s.baseline && !synced) return;
        if (s.baseline) {
            objects.clear();
            players.clear();
            synced = true;
            baselines += 1;
        }
        for (const id of s.removedObjects) objects.delete(id);
        for (const id of s.removedPlayers) players.delete(id);
        for (const o of s.objects) objects.add(o.id);
        for (const p of s.players) players.add(p.id);

        for (const o of s.objects) {
            if (Math.hypot(o.x - s.self.x, o.y - s.self.y) > maxRadius() + 0.5) {
                aoiViolations.push(`object ${o.id} вне радиуса на tick=${s.tick}`);
            }
        }
        for (const p of s.players) {
            if (Math.hypot(p.x - s.self.x, p.y - s.self.y) > maxRadius() + 0.5) {
                aoiViolations.push(`player ${p.id} вне радиуса на tick=${s.tick}`);
            }
        }
    };

    // Synchronous block without await: catch up on received frames from the ring buffer and subscribe to future ones.
    for (const s of client.snapshots) apply(s);
    client.snapshotListeners.add(apply);
    return {
        objects,
        players,
        aoiViolations,
        baselines: () => baselines,
        synced: () => synced,
        dispose: () => client.snapshotListeners.delete(apply)
    };
}

test(
    'WS viewRadius > 2900: рост доставляет дальние объекты/игроков, сужение убирает без призраков, всё обычными дельтами без baseline',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);

        const client = await connectWelcomed(url, {}, bag);
        const player = server.world.players.get(client.id!)!;
        const mirror = attachClientMirror(client, () => player.viewRadius);
        t.after(() => mirror.dispose());
        await waitFor(() => mirror.synced());

        const cx = 1400;
        const cy = 3072;
        placePlayerAt(server.world, player, cx, cy);

        const otherClient = await connectWelcomed(url, {}, bag);
        const otherPlayer = server.world.players.get(otherClient.id!)!;
        placePlayerAt(server.world, otherPlayer, cx + 3450, cy + 400); // ~3473 px from the observer (> 2900, < 5200)

        const boxes = [...server.world.worldObjects.values()].filter((o) => o.type === 'box');
        assert.ok(boxes.length >= 3);
        const [bNear, bMid, bFar] = boxes;
        Matter.Body.setPosition(bNear.body, { x: cx + 600, y: cy }); // ~600 px
        Matter.Body.setVelocity(bNear.body, { x: 0, y: 0 });
        Matter.Body.setPosition(bMid.body, { x: cx + 3300, y: cy }); // ~3300 px (> 2900)
        Matter.Body.setVelocity(bMid.body, { x: 0, y: 0 });
        Matter.Body.setPosition(bFar.body, { x: cx + 2600, y: cy + 3100 }); // ~4044 px (> 2900)
        Matter.Body.setVelocity(bFar.body, { x: 0, y: 0 });

        const playerDist = (x: number, y: number): number =>
            Math.hypot(x - player.body.position.x, y - player.body.position.y);

        // Phase A: narrow radius MIN_VIEW_RADIUS (1400): distant entities are hidden, the nearby one is visible.
        let seq = 1;
        client.sendJson(inputPayload(seq++, { viewRadius: MIN_VIEW_RADIUS }));
        await waitFor(() => player.viewRadius === MIN_VIEW_RADIUS);
        await waitFor(() => mirror.objects.has(bNear.id) && !mirror.objects.has(bMid.id));
        await waitFor(() => !mirror.objects.has(bFar.id) && !mirror.players.has(otherPlayer.id));
        assert.ok(playerDist(bMid.body.position.x, bMid.body.position.y) > 3000);
        assert.ok(playerDist(bFar.body.position.x, bFar.body.position.y) > 3700);
        assert.ok(
            Math.hypot(
                otherPlayer.body.position.x - player.body.position.x,
                otherPlayer.body.position.y - player.body.position.y
            ) > 3100
        );
        const baselinesAfterInit = mirror.baselines();

        // Phase B: increase to 5200: previously hidden distant objects (>2900) and player arrive in a delta, without baseline.
        client.sendJson(inputPayload(seq++, { viewRadius: 5200 }));
        await waitFor(() => player.viewRadius === 5200);
        await waitFor(
            () =>
                mirror.objects.has(bMid.id) &&
                mirror.objects.has(bFar.id) &&
                mirror.players.has(otherPlayer.id) &&
                mirror.objects.has(bNear.id)
        );
        assert.equal(
            mirror.baselines(),
            baselinesAfterInit,
            'рост радиуса доставил дальние сущности дельтой без baseline'
        );

        // Phase C: narrow back to 1400: distant entities are removed on the client (removedObjects/removedPlayers), nearby remains.
        client.sendJson(inputPayload(seq++, { viewRadius: 10 }));
        await waitFor(() => player.viewRadius === MIN_VIEW_RADIUS);
        await waitFor(
            () =>
                !mirror.objects.has(bMid.id) &&
                !mirror.objects.has(bFar.id) &&
                !mirror.players.has(otherPlayer.id) &&
                mirror.objects.has(bNear.id)
        );
        assert.equal(mirror.baselines(), baselinesAfterInit, 'сужение радиуса убрало дальние сущности без baseline');

        // Phase D: increase to 5200 again: everything returns without ghosts or duplicates.
        client.sendJson(inputPayload(seq++, { viewRadius: 5200 }));
        await waitFor(() => player.viewRadius === 5200);
        await waitFor(
            () =>
                mirror.objects.has(bMid.id) &&
                mirror.objects.has(bFar.id) &&
                mirror.players.has(otherPlayer.id) &&
                mirror.objects.has(bNear.id)
        );
        assert.equal(mirror.baselines(), baselinesAfterInit, 'повторный рост снова отработал обычной дельтой');

        assert.deepEqual(mirror.aoiViolations, [], 'сервер ни разу не прислал сущность вне текущего viewRadius');
        assert.equal(client.parseFailures, 0, 'все снапшоты проходят клиентский валидатор');
        assert.equal(client.ws.readyState, 1);
    }
);

test(
    'WS viewRadius = 10_000_000 ограничивается сервером MAX_VIEW_RADIUS, доставляет объекты дальше 2900 px',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);

        const client = await connectWelcomed(url, {}, bag);
        const player = server.world.players.get(client.id!)!;
        const mirror = attachClientMirror(client, () => player.viewRadius);
        t.after(() => mirror.dispose());
        await waitFor(() => mirror.synced());

        const cx = 1400;
        const cy = 3072;
        placePlayerAt(server.world, player, cx, cy);
        const targetBox = [...server.world.worldObjects.values()].find((o) => o.type === 'box');
        assert.ok(targetBox);
        Matter.Body.setPosition(targetBox.body, { x: cx + 3500, y: cy }); // ~3500 px: beyond the old 2900 limit
        Matter.Body.setVelocity(targetBox.body, { x: 0, y: 0 });

        client.sendJson(inputPayload(1, { viewRadius: 10_000_000 }));
        await waitFor(() => player.viewRadius !== DEFAULT_VIEW_RADIUS);
        assert.equal(player.viewRadius, MAX_VIEW_RADIUS, 'сервер прижал 10_000_000 к MAX_VIEW_RADIUS');
        assert.ok(MAX_VIEW_RADIUS > 2900, 'новый потолок выше 2900');
        await waitFor(() => mirror.objects.has(targetBox.id), 5000, 50);
        assert.ok(
            Math.hypot(
                targetBox.body.position.x - player.body.position.x,
                targetBox.body.position.y - player.body.position.y
            ) > 2900
        );

        // Even at maximum radius, snapshots do not contain objects beyond player.viewRadius.
        assert.deepEqual(mirror.aoiViolations, []);
        assert.equal(client.parseFailures, 0);
        assert.equal(client.ws.readyState, 1);
    }
);

test(
    'WS кламп снизу 1400, а viewRadius:null / 1e999 отбрасываются валидатором без изменения радиуса и закрытия сокета',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);

        const client = await connectWelcomed(url, {}, bag);
        const player = server.world.players.get(client.id!)!;
        await waitFor(() => client.lastSnapshot !== null);

        client.sendJson(inputPayload(1, { viewRadius: 4500 }));
        await waitFor(() => player.viewRadius === 4500);

        const parsedBefore = server.getStats().parsedMessages;
        // Send 3 invalid frames and a final valid input with seq=104 and viewRadius=4600: WS is ordered,
        // so lastInputSeq >= 104 guarantees all 4 frames have arrived and passed through handleRawMessage.
        const base = inputPayload(101, { viewRadius: 100 });
        client.ws.send(JSON.stringify({ ...base, viewRadius: null }));
        client.ws.send(JSON.stringify(base).replace('"viewRadius":100', '"viewRadius":1e999'));
        client.sendJson(inputPayload(103, { viewRadius: '5000' }));
        client.sendJson(inputPayload(104, { viewRadius: 4600 }));

        await waitFor(() => player.lastInputSeq >= 104);
        await waitFor(() => server.getStats().parsedMessages >= parsedBefore + 4);
        assert.equal(player.viewRadius, 4600, 'мусорные viewRadius не изменили радиус, валидный 4600 применился');

        client.sendJson(inputPayload(105, { viewRadius: -999 }));
        await waitFor(() => player.viewRadius === MIN_VIEW_RADIUS);
        assert.equal(player.viewRadius, 1400);

        client.sendJson(inputPayload(106, { viewRadius: 10_000_000 }));
        await waitFor(() => player.viewRadius === MAX_VIEW_RADIUS);
        assert.equal(player.viewRadius, MAX_VIEW_RADIUS);

        await flushClientSocket(client);
        assert.equal(client.closed, false);
        assert.equal(
            client.ws.readyState,
            1,
            'невалидный viewRadius после сессии игнорируется, сокет остаётся открытым'
        );
    }
);
