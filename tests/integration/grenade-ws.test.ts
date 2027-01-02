import assert from 'node:assert/strict';
import { test } from 'node:test';

import { GRENADE_AMMO_COUNT, GRENADE_MIN_SPEED_PX_PER_SEC, GRENADE_STOP_MS } from '../../shared/constants.ts';

import {
    SocketBag,
    connectWelcomed,
    inputPayload,
    placePlayerAt,
    prepareClearLane,
    startTestServer,
    waitFor
} from './helpers.ts';

test(
    'Гранаты по реальному WS: start/end, античит power/координат, снапшоты objects и explosion у двух клиентов',
    { timeout: 25_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);
        const world = server.world;

        const c1 = await connectWelcomed(url, {}, bag);
        const c2 = await connectWelcomed(url, {}, bag);

        prepareClearLane(world, 850, 1650, 2600, 1950, 220);
        const p1 = world.players.get(c1.id!);
        const p2 = world.players.get(c2.id!);
        assert.ok(p1 && p2);
        placePlayerAt(world, p1, 1000, 1800);
        placePlayerAt(world, p2, 1350, 2350);

        await waitFor(
            () => c1.self?.grenadeAmmo === GRENADE_AMMO_COUNT && c2.self?.grenadeAmmo === GRENADE_AMMO_COUNT,
            5000,
            20
        );
        c1.sendJson(inputPayload(1, { aimAngle: 0 }));
        await waitFor(() => p1.lastInputSeq >= 1, 2000, 10);

        // Release without start is a strict no-op even with power/x/y fields; the socket stays open.
        c1.sendRaw(JSON.stringify({ v: 3, type: 'grenadeEnd', power: 1, x: 0, y: 0 }));
        const snapsBefore = c1.snapshotCount;
        await waitFor(() => c1.snapshotCount >= snapsBefore + 2, 2000, 10);
        assert.equal(world.grenades.size, 0);
        assert.equal(p1.grenadeAmmo, 2);

        // Charge for ~300 ms and send fake tiny power and coordinates in grenadeEnd; the server calculates them itself.
        c1.sendJson({ v: 3, type: 'grenadeStart' });
        await waitFor(() => p1.grenadeCharging === true, 2000, 5);
        await waitFor(() => world.lastNowMs - p1.grenadeChargeStartMs >= 300, 3000, 10);
        const heldMs = world.lastNowMs - p1.grenadeChargeStartMs;
        assert.ok(heldMs >= 300);
        c1.sendRaw(JSON.stringify({ v: 3, type: 'grenadeEnd', power: 0.01, x: 5, y: 5 }));

        await waitFor(() => world.grenades.size === 1, 3000, 10);
        const grenade = [...world.grenades.values()][0];
        const grenadeId = grenade.id;
        // decel = initialSpeed / (GRENADE_STOP_MS/1000): with a 1 s stop, it is numerically initialSpeed (px/s²).
        const initialSpeed = grenade.decel * (GRENADE_STOP_MS / 1000);
        assert.ok(
            initialSpeed > GRENADE_MIN_SPEED_PX_PER_SEC + 100,
            `реальная удержанная сила ${initialSpeed} вместо подсунутой power: 0.01`
        );
        assert.ok(grenade.x > 1000 && grenade.y < 2100, 'граната родилась у стрелка, а не в (5, 5)');

        await waitFor(() => c1.self?.grenadeAmmo === 1, 3000, 20);
        await waitFor(
            () =>
                c2.snapshots.some((s) =>
                    s.objects.some((o) => o.id === grenadeId && o.type === 'grenade' && o.x > 1000)
                ),
            3000,
            20
        );

        // Wait for the normal fuse explosion: both clients receive explosion kind='grenade' and the grenade disappears.
        await waitFor(
            () =>
                c1.events.some((e) => e.type === 'explosion' && e.kind === 'grenade' && e.id === grenadeId) &&
                c2.events.some((e) => e.type === 'explosion' && e.kind === 'grenade' && e.id === grenadeId),
            6000,
            20
        );
        assert.equal(world.grenades.size, 0);
        assert.equal(c1.parseFailures, 0);
        assert.equal(c2.parseFailures, 0);
        assert.equal(c1.closed, false);
        assert.equal(c2.closed, false);

        // The remaining grenade is consumed, after which grenadeStart at zero ammo does not start charging.
        c1.sendJson({ v: 3, type: 'grenadeStart' });
        await waitFor(() => p1.grenadeCharging === true, 2000, 10);
        c1.sendJson({ v: 3, type: 'grenadeEnd' });
        await waitFor(() => p1.grenadeAmmo === 0, 3000, 20);
        c1.sendJson({ v: 3, type: 'grenadeStart' });
        c1.sendJson({ v: 3, type: 'grenadeEnd' });
        const snapsAfterZero = c1.snapshotCount;
        await waitFor(() => c1.snapshotCount >= snapsAfterZero + 2, 2000, 10);
        assert.equal(p1.grenadeAmmo, 0);
        assert.equal(p1.grenadeCharging, false);
        assert.equal(c1.parseFailures, 0);
    }
);
