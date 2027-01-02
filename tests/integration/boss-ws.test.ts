/* oxlint-disable eslint/no-await-in-loop -- sequential aiming and waiting for the server response over WS */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { BOSS_ID } from '../../shared/constants.ts';

import {
    SocketBag,
    aimAngleFromMuzzleTo,
    connectWelcomed,
    inputPayload,
    placePlayerAt,
    startTestServer,
    waitFor
} from './helpers.ts';

test(
    'Босс по реальному WS: виден в players двух клиентов, стреляет, ранится игроками, взрывается и удаляется без слота сессии',
    { timeout: 30_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({ bossCount: 1, maxPlayers: 2 }, bag);
        const world = server.world;

        const c1 = await connectWelcomed(url, {}, bag);
        const c2 = await connectWelcomed(url, {}, bag);
        assert.equal(server.onlineCount, 2);

        // An open 3000×1600 clearing without cover around the arena center.
        for (const [id, obj] of world.worldObjects) {
            if (
                obj.body.position.x > 1500 &&
                obj.body.position.x < 4700 &&
                obj.body.position.y > 2200 &&
                obj.body.position.y < 3800
            ) {
                world.removeWorldObjectNow(id);
            }
        }
        world.respawning.clear();

        await waitFor(() => Boolean(world.boss && world.boss.inWorld), 3000, 10);
        const boss = world.boss;
        assert.ok(boss);

        const p1 = world.players.get(c1.id!);
        const p2 = world.players.get(c2.id!);
        assert.ok(p1 && p2);
        placePlayerAt(world, p1, 2400, 3000);
        placePlayerAt(world, p2, 2300, 3500);
        Matter.Body.setPosition(boss.body, { x: 3200, y: 3000 });
        Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });

        // Both clients validate snapshots containing the boss PlayerState (id 'boss', hp in 0..100).
        await waitFor(
            () =>
                c1.snapshots.some((s) => s.players.some((p) => p.id === BOSS_ID && p.hp > 0 && p.hp <= 100)) &&
                c2.snapshots.some((s) => s.players.some((p) => p.id === BOSS_ID)),
            5000,
            20
        );
        assert.equal(world.players.size, 2, 'босс не занимает запись игрока/сессии в world.players');

        // The boss fires its automatic weapons and damages the player (server self.hp and boss playerShot events).
        await waitFor(() => c1.events.some((e) => e.type === 'playerShot' && e.playerId === BOSS_ID), 5000, 20);
        await waitFor(
            () => (c1.self !== null && (c1.self.hp < 100 || c1.self.isDead)) || p1.hp < 100 || p1.isDead,
            8000,
            20
        );

        // The player kills the boss using real switchWeapon + input(trigger, aimAngle) commands against a live target.
        // The fixture keeps the shooter alive with a clear shot; combat (ammo, damage, bullets, boss death) is entirely server-side.
        boss.hp = 20;
        c1.sendJson({ v: 3, type: 'switchWeapon', weaponId: 'assaultRifle' });
        await waitFor(() => p1.selectedWeapon === 'assaultRifle', 3000, 10);

        let seq = 100;
        const startMs = performance.now();
        while (boss.inWorld && performance.now() - startMs < 10_000) {
            seq += 1;
            const bx = boss.body.position.x;
            const by = boss.body.position.y;
            if (!p1.isDead) p1.hp = 100;
            const dist = Math.hypot(p1.body.position.x - bx, p1.body.position.y - by);
            if (dist > 1000 || p1.body.position.x < 1800 || p1.body.position.y < 2400 || p1.body.position.y > 3600) {
                placePlayerAt(world, p1, Math.min(4200, Math.max(1900, bx - 650)), Math.min(3500, Math.max(2500, by)));
            }
            const sx = p1.body.position.x;
            const sy = p1.body.position.y;
            const leadSec = Math.hypot(bx - sx, by - sy) / 1800;
            const tx = bx + boss.body.velocity.x * 60 * leadSec * 0.6;
            const ty = by + boss.body.velocity.y * 60 * leadSec * 0.6;
            const angle = aimAngleFromMuzzleTo(sx, sy, tx, ty);
            c1.sendJson(inputPayload(seq, { aimAngle: angle, trigger: true }));
            await new Promise((r) => setTimeout(r, 30));
        }

        await waitFor(() => boss.inWorld === false, 3000, 20);
        assert.equal(
            world.buildPlayerStates().some((s) => s.id === BOSS_ID),
            false
        );
        assert.equal(server.onlineCount, 2, 'сессии обоих людей живы, слот босса сессией не являлся');

        // Both clients receive explosion with the boss id and removedPlayers=['boss'].
        await waitFor(
            () =>
                c1.events.some((e) => e.type === 'explosion' && e.id === BOSS_ID) &&
                c2.events.some((e) => e.type === 'explosion' && e.id === BOSS_ID),
            4000,
            20
        );
        await waitFor(
            () =>
                c1.snapshots.some((s) => s.removedPlayers.includes(BOSS_ID)) &&
                c2.snapshots.some((s) => s.removedPlayers.includes(BOSS_ID)),
            4000,
            20
        );

        c1.sendJson(inputPayload(999, { trigger: false }));
        const beforeCount = c1.snapshotCount;
        await waitFor(() => c1.snapshotCount >= beforeCount + 2, 2000, 10);

        assert.equal(c1.parseFailures, 0);
        assert.equal(c2.parseFailures, 0);
        assert.equal(c1.errors.length, 0);
        assert.equal(c2.errors.length, 0);
        assert.equal(c1.closed, false);
        assert.equal(c2.closed, false);
    }
);
