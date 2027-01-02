import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { DEFAULT_VIEW_RADIUS, MAX_VIEW_RADIUS, MIN_VIEW_RADIUS } from '../../shared/constants.ts';
import { MAP_DATA } from '../../shared/mapData.ts';
import type { SnapshotMessage } from '../../shared/protocol.ts';

import {
    SocketBag,
    connectWelcomed,
    flushClientSocket,
    inputPayload,
    placePlayerAt,
    sessionForPlayer,
    sleep,
    startTestServer,
    waitFor
} from './helpers.ts';

test(
    'token bucket rate-limits flood before JSON.parse (drop-not-ban), observer ticks grow and input recovers',
    { timeout: 25_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);

        const attackers = await Promise.all([
            connectWelcomed(url, {}, bag),
            connectWelcomed(url, {}, bag),
            connectWelcomed(url, {}, bag)
        ]);
        const observer = await connectWelcomed(url, {}, bag);
        await waitFor(() => observer.lastSnapshot !== null);
        await Promise.all(attackers.map((a) => flushClientSocket(a)));

        const before = server.getStats();
        const obsTickBefore = observer.lastSnapshot!.tick;
        const totalMessages = 20_000;

        const sendStart = performance.now();
        for (let i = 0; i < totalMessages; i += 1) {
            const client = attackers[i % attackers.length];
            client.sendJson(inputPayload(i + 1, { moveX: 1, moveY: 0, running: false, trigger: false }));
        }
        const sendElapsedMs = performance.now() - sendStart;

        // Wait for all 20,000 messages to be processed: rate-limited messages are dropped before JSON.parse, the rest parsed.
        await Promise.all(attackers.map((a) => flushClientSocket(a, 10_000)));
        await waitFor(() => {
            const s = server.getStats();
            return (
                s.rateLimitedMessages - before.rateLimitedMessages + (s.parsedMessages - before.parsedMessages) >=
                totalMessages
            );
        }, 10_000);

        const after = server.getStats();
        const rateLimitedDelta = after.rateLimitedMessages - before.rateLimitedMessages;
        const parsedDelta = after.parsedMessages - before.parsedMessages;

        assert.ok(sendElapsedMs < 1500, `20k send loop took ${Math.round(sendElapsedMs)}ms (expected < 1500ms)`);
        assert.ok(rateLimitedDelta > 10_000, `rateLimitedMessages delta ${rateLimitedDelta} must be > 10000`);
        assert.ok(parsedDelta < 1500, `parsedMessages delta ${parsedDelta} must be < 1500 (token bucket budget)`);
        assert.ok(parsedDelta > 0, `bucket burst should pass some messages, got ${parsedDelta}`);
        assert.equal(rateLimitedDelta + parsedDelta, totalMessages);

        for (const a of attackers) {
            assert.equal(a.ws.readyState, 1, 'attacker socket must remain OPEN (drop-not-ban policy)');
            assert.equal(a.closed, false);
        }

        await waitFor(() => (observer.lastSnapshot?.tick ?? 0) > obsTickBefore + 5, 3000);

        // After traffic subsides, the bucket refills (~60/s) and fresh input moves the player again.
        const mover = attackers[0];
        const moverPlayer = server.world.players.get(mover.id!)!;
        const spawn = MAP_DATA.spawns[0];
        placePlayerAt(server.world, moverPlayer, spawn.x, spawn.y);
        placePlayerAt(server.world, server.world.players.get(attackers[1].id!)!, 4500, 4500);
        placePlayerAt(server.world, server.world.players.get(attackers[2].id!)!, 4500, 4700);

        const x0 = moverPlayer.body.position.x;
        let extraSeq = 0;
        const interval = setInterval(() => {
            mover.sendJson(inputPayload(30_000 + ++extraSeq, { moveX: 1, moveY: 0, running: false }));
        }, 80);
        try {
            await waitFor(() => moverPlayer.body.position.x - x0 > 20, 4000, 20);
        } finally {
            clearInterval(interval);
        }
        assert.ok(moverPlayer.body.position.x - x0 > 20);
    }
);

test(
    'WS input viewHalfWidth/viewHalfHeight доходят через GameServer до Player (пара валидируется, null fallback, self 16 ключей)',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);
        const client = await connectWelcomed(url, {}, bag);
        const player = server.world.players.get(client.id!)!;
        assert.equal(player.viewHalfWidth, null);
        assert.equal(player.viewHalfHeight, null);

        // A valid pair passes through parseClientCommand -> GameServer -> World.applyInput:
        client.sendJson(inputPayload(1, { viewRadius: 2715, viewHalfWidth: 1280, viewHalfHeight: 720 }));
        await waitFor(() => player.viewHalfWidth === 1280 && player.viewHalfHeight === 720);

        // Invalid pairs (single field, 0, string, null) are ignored after session creation without closing the socket or overwriting fields:
        client.sendJson(inputPayload(2, { viewHalfWidth: 900 }));
        client.sendJson(inputPayload(3, { viewHalfWidth: 0, viewHalfHeight: 720 }));
        client.sendJson(inputPayload(4, { viewHalfWidth: '1280', viewHalfHeight: 720 }));
        client.sendJson(inputPayload(5, { viewHalfWidth: null, viewHalfHeight: 720 }));
        client.sendJson(inputPayload(6, { viewHalfWidth: 640, viewHalfHeight: 360 }));
        await waitFor(() => player.viewHalfWidth === 640 && player.viewHalfHeight === 360);
        assert.equal(client.closed, false, 'невалидные input после сессии не закрывают сокет');
        assert.equal(player.lastInputSeq, 6, 'невалидные кадры отброшены валидатором до applyInput (lastInputSeq = 6)');

        // Omitting the fields resets both to null (conservative viewRadius circle):
        client.sendJson(inputPayload(7, { viewRadius: 3000 }));
        await waitFor(() => player.viewHalfWidth === null && player.viewHalfHeight === null);
        assert.equal(player.viewRadius, 3000);

        await waitFor(() => client.lastSnapshot !== null);
        assert.equal(
            Object.keys(client.lastSnapshot!.self).length,
            16,
            'self вне орды по реальному WS остаётся 16 ключей'
        );
    }
);

test(
    'viewRadius clamps to [MIN_VIEW_RADIUS, MAX_VIEW_RADIUS], defaults to 2715 and snapshots filter distant players/objects',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);

        const client = await connectWelcomed(url, {}, bag);
        const player = server.world.players.get(client.id!)!;
        assert.equal(player.viewRadius, DEFAULT_VIEW_RADIUS);
        assert.equal(DEFAULT_VIEW_RADIUS, 2715);

        // Input without viewRadius retains the safe default radius, not NaN.
        client.sendJson(inputPayload(1));
        await flushClientSocket(client);
        assert.equal(player.viewRadius, DEFAULT_VIEW_RADIUS);
        assert.ok(Number.isFinite(player.viewRadius));

        client.sendJson(inputPayload(2, { viewRadius: 10 }));
        await waitFor(() => player.viewRadius === MIN_VIEW_RADIUS);
        assert.equal(player.viewRadius, 1400);

        client.sendJson(inputPayload(3, { viewRadius: 999_999 }));
        await waitFor(() => player.viewRadius === MAX_VIEW_RADIUS);
        assert.equal(player.viewRadius, MAX_VIEW_RADIUS);

        // The arena center is open by map construction.
        const cx = 3072;
        const cy = 3072;
        placePlayerAt(server.world, player, cx, cy);

        const farClient = await connectWelcomed(url, {}, bag);
        const nearClient = await connectWelcomed(url, {}, bag);
        const farPlayer = server.world.players.get(farClient.id!)!;
        const nearPlayer = server.world.players.get(nearClient.id!)!;

        const farPos = { x: cx + 2200, y: cy + 1350 }; // ~2582 px: outside MIN_VIEW_RADIUS+100 but inside MAX_VIEW_RADIUS
        const nearPos = { x: cx + 500, y: cy + 40 }; // ~502 px
        placePlayerAt(server.world, farPlayer, farPos.x, farPos.y);
        placePlayerAt(server.world, nearPlayer, nearPos.x, nearPos.y);

        const boxes = [...server.world.worldObjects.values()].filter((o) => o.type === 'box');
        assert.ok(boxes.length >= 2);
        const farBox = boxes[0];
        const nearBox = boxes[1];
        Matter.Body.setPosition(farBox.body, farPos);
        Matter.Body.setVelocity(farBox.body, { x: 0, y: 0 });
        Matter.Body.setPosition(nearBox.body, nearPos);
        Matter.Body.setVelocity(nearBox.body, { x: 0, y: 0 });
        const farDist = Math.hypot(farPos.x - cx, farPos.y - cy);
        assert.ok(farDist > MIN_VIEW_RADIUS + 100 && farDist < MAX_VIEW_RADIUS);

        const session = sessionForPlayer(server, client.id!);

        async function collectWindowFromBaseline(radius: number): Promise<{
            visibleObjects: Set<string>;
            visiblePlayers: Set<string>;
        }> {
            const collected: SnapshotMessage[] = [];
            const listener = (s: SnapshotMessage) => collected.push(s);
            session.delta.needsBaseline = true;
            client.snapshotListeners.add(listener);
            try {
                await waitFor(() => collected.some((s) => s.baseline), 2000);
                await sleep(200);
            } finally {
                client.snapshotListeners.delete(listener);
            }
            const firstBaselineIdx = collected.findIndex((s) => s.baseline);
            assert.ok(firstBaselineIdx >= 0);
            const windowSnaps = collected.slice(firstBaselineIdx);
            assert.ok(windowSnaps.length >= 3, `expected >=3 snapshots after baseline, got ${windowSnaps.length}`);

            // Reconstruct the client visible sets using delta snapshot semantics.
            const visibleObjects = new Set<string>();
            const visiblePlayers = new Set<string>();
            for (const s of windowSnaps) {
                if (s.baseline) {
                    visibleObjects.clear();
                    visiblePlayers.clear();
                }
                for (const id of s.removedObjects) visibleObjects.delete(id);
                for (const id of s.removedPlayers) visiblePlayers.delete(id);
                for (const o of s.objects) visibleObjects.add(o.id);
                for (const p of s.players) visiblePlayers.add(p.id);
                for (const p of s.players) {
                    assert.ok(
                        Math.hypot(p.x - s.self.x, p.y - s.self.y) <= radius + 100,
                        `player ${p.id} outside radius ${radius}`
                    );
                }
                for (const o of s.objects) {
                    assert.ok(
                        Math.hypot(o.x - s.self.x, o.y - s.self.y) <= radius + 100,
                        `object ${o.id} (${o.type}) outside radius ${radius}`
                    );
                }
                if (radius === MIN_VIEW_RADIUS) {
                    assert.ok(!visibleObjects.has(farBox.id), 'far box must not be visible at 1400 radius');
                    assert.ok(!visiblePlayers.has(farPlayer.id), 'far player must not be visible at 1400 radius');
                }
            }
            return { visibleObjects, visiblePlayers };
        }

        // Narrow the radius to 1400: the distant player and box are hidden; nearby entities remain visible.
        client.sendJson(inputPayload(4, { viewRadius: 10 }));
        await waitFor(() => player.viewRadius === MIN_VIEW_RADIUS);
        await flushClientSocket(client);
        const narrow = await collectWindowFromBaseline(MIN_VIEW_RADIUS);
        assert.ok(narrow.visibleObjects.has(nearBox.id), 'near box must be visible at 1400');
        assert.ok(narrow.visiblePlayers.has(nearPlayer.id), 'near player must be visible at 1400');
        assert.ok(!narrow.visibleObjects.has(farBox.id));
        assert.ok(!narrow.visiblePlayers.has(farPlayer.id));

        // With a wide radius the same distant player and box are visible: filtering did not hide them permanently.
        client.sendJson(inputPayload(5, { viewRadius: 999_999 }));
        await waitFor(() => player.viewRadius === MAX_VIEW_RADIUS);
        await flushClientSocket(client);
        const wide = await collectWindowFromBaseline(MAX_VIEW_RADIUS);
        assert.ok(wide.visibleObjects.has(farBox.id), 'far box visible at MAX_VIEW_RADIUS');
        assert.ok(wide.visiblePlayers.has(farPlayer.id), 'far player visible at MAX_VIEW_RADIUS');
        assert.ok(wide.visibleObjects.has(nearBox.id));
    }
);
