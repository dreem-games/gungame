import assert from 'node:assert/strict';
import { test } from 'node:test';

import { muzzlePosition } from '../../shared/geometry.ts';
import type { PlayerDamagedEvent, SnapshotMessage } from '../../shared/protocol.ts';
import { WEAPONS } from '../../shared/weapons.ts';

import {
    SocketBag,
    aimAngleFromMuzzleTo,
    connectWelcomed,
    inputPayload,
    placePlayerAt,
    prepareClearLane,
    sleep,
    startTestServer,
    waitFor
} from './helpers.ts';

test(
    'server-authoritative rifle combat over real WS ignores spoofed x/y/damage/speed and emits real damage/shot events',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);
        const world = server.world;

        const sClient = await connectWelcomed(url, {}, bag);
        const tClient = await connectWelcomed(url, {}, bag);
        const oClient = await connectWelcomed(url, {}, bag);

        prepareClearLane(world, 850, 1720, 2450, 1880, 180);
        const sx = 1000;
        const sy = 1800;
        const tx = 1500;
        const ty = 1800;
        const sPlayer = world.players.get(sClient.id!)!;
        const tPlayer = world.players.get(tClient.id!)!;
        const oPlayer = world.players.get(oClient.id!)!;
        placePlayerAt(world, sPlayer, sx, sy);
        placePlayerAt(world, tPlayer, tx, ty);
        placePlayerAt(world, oPlayer, 1300, 2280);
        await waitFor(
            () => oClient.lastSnapshot !== null && tClient.lastSnapshot !== null && sClient.lastSnapshot !== null
        );

        oClient.events.length = 0;
        tClient.events.length = 0;
        sClient.events.length = 0;

        const angle = aimAngleFromMuzzleTo(sx, sy, tx, ty);
        const expectedMuzzle = muzzlePosition(sx, sy, angle);

        const inProcessSpeeds: number[] = [];
        const inProcessDamages: number[] = [];
        const snapSpeeds: number[] = [];
        const pollInterval = setInterval(() => {
            for (const b of world.projectiles.values()) {
                if (b.ownerId !== sClient.id) continue;
                inProcessSpeeds.push(Math.hypot(b.dirX * b.speedPxPerSec, b.dirY * b.speedPxPerSec));
                inProcessDamages.push(b.damage);
            }
        }, 5);
        const snapListener = (s: SnapshotMessage) => {
            for (const o of s.objects) {
                if (o.type === 'projectile') snapSpeeds.push(Math.hypot(o.vx, o.vy));
            }
        };
        sClient.snapshotListeners.add(snapListener);

        try {
            // Malicious extra fields x, y (at the map corner), damage, and speed must be stripped by the validator.
            sClient.sendRaw(
                JSON.stringify({
                    v: 3,
                    type: 'input',
                    seq: 1,
                    moveX: 0,
                    moveY: 0,
                    aimAngle: angle,
                    running: false,
                    trigger: true,
                    dash: false,
                    x: 1,
                    y: 1,
                    damage: 9999,
                    speed: 99999,
                    muzzleX: 1,
                    muzzleY: 1
                })
            );

            await waitFor(() => tPlayer.hp < 100, 3000, 10);
        } finally {
            clearInterval(pollInterval);
            sClient.snapshotListeners.delete(snapListener);
            sClient.sendJson(inputPayload(2, { moveX: 0, moveY: 0, aimAngle: angle, trigger: false }));
        }

        assert.equal(tPlayer.hp, 45, `rifle must deal exactly 55 damage (100 -> 45), got ${tPlayer.hp}`);
        assert.equal(tPlayer.isDead, false);

        assert.ok(inProcessSpeeds.length > 0, 'saw rifle projectiles in world');
        for (const v of inProcessSpeeds) {
            assert.ok(Math.abs(v - WEAPONS.rifle.speedPxPerSec) < 0.001, `in-process bullet speed ${v} != 3600`);
        }
        for (const d of inProcessDamages) {
            assert.equal(d, WEAPONS.rifle.damage);
        }
        assert.ok(snapSpeeds.length > 0, 'saw projectiles in real WS snapshot objects');
        for (const v of snapSpeeds) {
            assert.ok(Math.abs(v - WEAPONS.rifle.speedPxPerSec) < 1, `snapshot bullet speed ${v} != 3600`);
        }

        await waitFor(
            () =>
                tClient.events.some((e) => e.type === 'playerDamaged' && e.id === tPlayer.id) &&
                oClient.events.some((e) => e.type === 'playerDamaged' && e.id === tPlayer.id) &&
                oClient.events.some((e) => e.type === 'playerShot' && e.playerId === sPlayer.id),
            2000
        );

        for (const source of [tClient, oClient]) {
            const dmgEvents = source.events.filter(
                (e): e is PlayerDamagedEvent => e.type === 'playerDamaged' && e.id === tPlayer.id
            );
            assert.ok(dmgEvents.length >= 1);
            assert.equal(dmgEvents[0].damage, WEAPONS.rifle.damage);
            assert.ok(
                Math.hypot(dmgEvents[0].x - tPlayer.body.position.x, dmgEvents[0].y - tPlayer.body.position.y) < 5,
                `playerDamaged coords (${dmgEvents[0].x}, ${dmgEvents[0].y}) far from real victim pos`
            );
        }

        const shotEvents = oClient.events.filter((e) => e.type === 'playerShot' && e.playerId === sPlayer.id);
        assert.ok(shotEvents.length >= 1);
        const ev0 = shotEvents[0];
        if (ev0.type === 'playerShot') {
            assert.equal(ev0.weaponId, 'rifle');
            assert.ok(
                Math.hypot(ev0.x - expectedMuzzle.x, ev0.y - expectedMuzzle.y) < 2,
                `playerShot muzzle (${ev0.x}, ${ev0.y}) != server muzzle (${expectedMuzzle.x}, ${expectedMuzzle.y})`
            );
        }
    }
);

test(
    'box cover intercepts piercing rifle bullets; removing box lets server bullets hit target on same line',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);
        const world = server.world;

        const sClient = await connectWelcomed(url, {}, bag);
        const tClient = await connectWelcomed(url, {}, bag);

        prepareClearLane(world, 850, 2500, 2250, 2700, 180);
        const sx = 1000;
        const sy = 2600;
        const tx = 1500;
        const ty = 2600;
        const sPlayer = world.players.get(sClient.id!)!;
        const tPlayer = world.players.get(tClient.id!)!;
        placePlayerAt(world, sPlayer, sx, sy);
        placePlayerAt(world, tPlayer, tx, ty);

        const angle = aimAngleFromMuzzleTo(sx, sy, tx, ty);
        const m = muzzlePosition(sx, sy, angle);
        const boxX = (m.x + tx) / 2;
        const boxY = (m.y + ty) / 2;
        const box = world.spawnObject('box', boxX, boxY);

        tClient.events.length = 0;
        const shotsBefore = world.shotsFired;

        // The shooter fires at a target behind a box for ~1.2 s (at least 2 rifle shots).
        sClient.sendJson(inputPayload(1, { aimAngle: angle, trigger: true }));
        await waitFor(() => world.shotsFired >= shotsBefore + 2, 3000, 10);
        await sleep(150);
        sClient.sendJson(inputPayload(2, { aimAngle: angle, trigger: false }));

        assert.equal(tPlayer.hp, 100, 'target behind box must stay at 100 HP');
        assert.equal(world.worldObjects.has(box.id), true, 'box is not destroyed by bullets');
        assert.equal(box.inWorld, true);
        assert.equal(
            tClient.events.filter((e) => e.type === 'playerDamaged').length,
            0,
            'no playerDamaged events for protected target'
        );

        // Remove the cover: the same line of fire immediately damages the target, proving the aim was correct.
        tClient.events.length = 0;
        world.removeWorldObjectNow(box.id);
        world.respawning.clear();

        sClient.sendJson(inputPayload(3, { aimAngle: angle, trigger: true }));
        await waitFor(() => tPlayer.hp < 100, 3000, 10);
        sClient.sendJson(inputPayload(4, { aimAngle: angle, trigger: false }));

        assert.equal(tPlayer.hp, 100 - WEAPONS.rifle.damage);
        await waitFor(() => tClient.events.some((e) => e.type === 'playerDamaged' && e.id === tPlayer.id), 2000);
    }
);

test(
    'rifle magazine cap and auto-reload over real WS: at most maxAmmo shots, no shots during reload, refilled ammo',
    { timeout: 25_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);
        const world = server.world;

        const sClient = await connectWelcomed(url, {}, bag);
        const sPlayer = world.players.get(sClient.id!)!;
        prepareClearLane(world, 900, 3300, 2900, 3520, 220);
        placePlayerAt(world, sPlayer, 1000, 3400);
        await waitFor(() => sClient.lastSnapshot !== null);

        type Phase = 'firing' | 'reloading' | 'done';
        let phase: Phase = 'firing';
        let magShots = 0;
        let steadyReloadSnapshots = 0;
        let minAmmoDuringReload = Infinity;
        let shotsDuringSteadyReload = 0;
        const reloadRemainingPositiveSamples: number[] = [];
        let postReloadAmmo: number | null = null;
        const worldShotsAtStart = world.shotsFired;

        const listener = (s: SnapshotMessage) => {
            const shotCount = s.events.filter((e) => e.type === 'playerShot' && e.playerId === sClient.id).length;
            if (phase === 'firing') {
                magShots += shotCount;
                if (s.self.reloadRemainingMs > 0) {
                    reloadRemainingPositiveSamples.push(s.self.reloadRemainingMs);
                    phase = 'reloading';
                }
            } else if (phase === 'reloading') {
                if (s.self.reloadRemainingMs > 0) {
                    steadyReloadSnapshots += 1;
                    shotsDuringSteadyReload += shotCount;
                    if (s.self.ammo < minAmmoDuringReload) minAmmoDuringReload = s.self.ammo;
                } else if (s.self.ammo > 0) {
                    postReloadAmmo = s.self.ammo;
                    phase = 'done';
                }
            }
        };
        sClient.snapshotListeners.add(listener);

        let seq = 0;
        sClient.sendJson(inputPayload(++seq, { aimAngle: 0, trigger: true }));
        const holdTrigger = setInterval(() => {
            if (sClient.ws.readyState === 1) {
                sClient.sendJson(inputPayload(++seq, { aimAngle: 0, trigger: true }));
            }
        }, 120);

        try {
            await waitFor(() => phase === 'done', 13_000, 25);
        } finally {
            clearInterval(holdTrigger);
            sClient.snapshotListeners.delete(listener);
            if (sClient.ws.readyState === 1) sClient.sendJson(inputPayload(++seq, { aimAngle: 0, trigger: false }));
        }

        const spec = WEAPONS.rifle;
        assert.equal(magShots, spec.maxAmmo, `first magazine must fire exactly maxAmmo=${spec.maxAmmo} shots`);
        assert.ok(steadyReloadSnapshots >= 30, `observed only ${steadyReloadSnapshots} steady reload snapshots`);
        assert.equal(minAmmoDuringReload, 0, 'self.ammo must be 0 throughout reload');
        assert.equal(shotsDuringSteadyReload, 0, 'no playerShot events may be emitted during reload');
        assert.ok(
            postReloadAmmo !== null && postReloadAmmo > 0,
            `ammo restored after reload, got ${String(postReloadAmmo)}`
        );
        assert.ok(postReloadAmmo <= spec.maxAmmo);
        assert.ok(reloadRemainingPositiveSamples[0] > 0 && reloadRemainingPositiveSamples[0] <= spec.reloadMs);
        const totalWorldShotsDelta = world.shotsFired - worldShotsAtStart;
        assert.ok(
            totalWorldShotsDelta >= spec.maxAmmo && totalWorldShotsDelta <= spec.maxAmmo + 1,
            `world.shotsFired delta ${totalWorldShotsDelta} outside expected [${spec.maxAmmo}, ${spec.maxAmmo + 1}]`
        );
    }
);

test(
    'shotgun fires exactly 32 pellets on one trigger shot with table damage and speedVariance over WS',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({}, bag);
        const world = server.world;

        const sClient = await connectWelcomed(url, {}, bag);
        const sPlayer = world.players.get(sClient.id!)!;
        prepareClearLane(world, 900, 4100, 2450, 4300, 200);
        placePlayerAt(world, sPlayer, 1000, 4200);
        await waitFor(() => sClient.lastSnapshot !== null);

        sClient.sendJson({ v: 3, type: 'switchWeapon', weaponId: 'shotgun' });
        await waitFor(
            () =>
                sClient.lastSnapshot?.self.weaponId === 'shotgun' && sClient.lastSnapshot.self.switchRemainingMs === 0,
            2000
        );

        sClient.events.length = 0;
        const seqBefore = world.nextProjectileSeq;
        const shotsBefore = world.shotsFired;
        const existingIds = new Set(world.projectiles.keys());

        sClient.sendJson(inputPayload(10, { aimAngle: 0, trigger: true }));
        await waitFor(() => world.shotsFired > shotsBefore, 2000, 2);
        sClient.sendJson(inputPayload(11, { aimAngle: 0, trigger: false }));

        const deltaProjectilesCreated = world.nextProjectileSeq - seqBefore;
        const deltaShots = world.shotsFired - shotsBefore;
        const newBullets = [...world.projectiles.values()].filter((b) => !existingIds.has(b.id));

        assert.equal(deltaShots, 1, 'single trigger pull fires exactly one shotgun shot');
        assert.equal(deltaProjectilesCreated, WEAPONS.shotgun.pellets, 'shotgun must create exactly 32 pellets');
        assert.equal(newBullets.length, 32, 'all 32 pellets spawned on the shot tick');
        assert.equal(sPlayer.ammoByWeapon.shotgun, 0);
        assert.ok(sPlayer.reloadUntilMs > 0, 'empty shotgun magazine starts auto reload');

        const spec = WEAPONS.shotgun;
        for (const b of newBullets) {
            assert.equal(b.weaponId, 'shotgun');
            assert.equal(b.ownerId, sClient.id);
            assert.equal(b.damage, spec.damage);
            const minSpeed = spec.speedPxPerSec * (spec.speedVariance?.[0] ?? 1);
            const maxSpeed = spec.speedPxPerSec * (spec.speedVariance?.[1] ?? 1);
            assert.ok(b.speedPxPerSec >= minSpeed - 1e-6 && b.speedPxPerSec <= maxSpeed + 1e-6);
        }

        await waitFor(() => sClient.events.some((e) => e.type === 'playerShot' && e.playerId === sClient.id), 2000);
        const shotEvents = sClient.events.filter((e) => e.type === 'playerShot');
        assert.equal(shotEvents.length, 1);
        assert.equal(shotEvents[0].type === 'playerShot' && shotEvents[0].weaponId, 'shotgun');
    }
);
