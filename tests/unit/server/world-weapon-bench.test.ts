import assert from 'node:assert/strict';
import test from 'node:test';

import { hasBossLineOfSight, isCirclePathClear } from '../../../server/bossAi.ts';
import { defaultRespawnMs } from '../../../server/mapGen.ts';
import { World } from '../../../server/World.ts';
import {
    BARREL_LOCAL_X,
    BARREL_LOCAL_Y,
    BOSS_RADIUS,
    GRENADE_RADIUS,
    PLAYER_RADIUS,
    STEP_SECONDS,
    THIN_WALL_HP,
    WEAPON_BENCH_HEIGHT,
    WEAPON_BENCH_WIDTH
} from '../../../shared/constants.ts';
import {
    castRay,
    colliderFromRecord,
    colliderFromState,
    collidersOverlap,
    laserEndpoint,
    makeCircleShape
} from '../../../shared/geometry.ts';
import type { ColliderShape } from '../../../shared/geometry.ts';
import { LocalHeroPredictor } from '../../../shared/predictor.ts';
import { PROTOCOL_VERSION, type SnapshotMessage } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';

import { bodyInEngine, injectBullet, makeCleanWorld, placePlayer } from './worldTestUtils.ts';

function benchShapeOf(obj: {
    id: string;
    type: string;
    body: { position: { x: number; y: number }; angle: number };
}): ColliderShape {
    const shape = colliderFromRecord({
        id: obj.id,
        type: obj.type,
        x: obj.body.position.x,
        y: obj.body.position.y,
        angle: obj.body.angle
    });
    assert.ok(shape !== null);
    return shape;
}

test('weaponBench на карте World: ровно 1 станция, статика 192×120, health Infinity, валидный снапшот и respawnMs 0', () => {
    assert.equal(defaultRespawnMs('weaponBench'), 0);
    const world = new World({ seed: 11, mapSeed: 42 });
    const benches = [...world.worldObjects.values()].filter((o) => o.type === 'weaponBench');
    assert.equal(benches.length, 1);

    for (const b of benches) {
        assert.equal(b.inWorld, true);
        assert.equal(b.health, Number.POSITIVE_INFINITY);
        assert.equal(b.body.isStatic, true);
        assert.equal(bodyInEngine(world, b.body), true);
        assert.equal(b.template.type, 'weaponBench');
        assert.equal(b.template.respawnMs, 0);
        assert.equal(b.template.segmentIndex, null);
        assert.equal(b.template.angle, 0);
        assert.equal(b.body.angle, 0);

        assert.equal(b.body.vertices.length, 4);
        assert.ok(Math.abs(b.body.bounds.max.x - b.body.bounds.min.x - WEAPON_BENCH_WIDTH) < 1e-6);
        assert.ok(Math.abs(b.body.bounds.max.y - b.body.bounds.min.y - WEAPON_BENCH_HEIGHT) < 1e-6);

        const st = world.buildObjectStates().find((o) => o.id === b.id);
        assert.ok(st !== undefined);
        assert.equal(st.type, 'weaponBench');
        assert.equal(st.vx, 0);
        assert.equal(st.vy, 0);
        assert.ok(Number.isFinite(st.rotation));
        assert.equal(st.rotation, 0);
        assert.equal(st.radius, undefined);

        const shape = colliderFromRecord({
            id: b.id,
            type: b.type,
            x: b.body.position.x,
            y: b.body.position.y,
            angle: b.body.angle
        });
        assert.ok(shape !== null && shape.kind === 'box');
        assert.equal(shape.halfW, WEAPON_BENCH_WIDTH / 2);
        assert.equal(shape.halfH, WEAPON_BENCH_HEIGHT / 2);
    }

    const phys = world.physicalColliderShapes();
    for (const b of benches) {
        assert.ok(phys.some((s) => s.id === b.id && s.kind === 'box' && s.halfW === WEAPON_BENCH_WIDTH / 2));
    }

    // The full World snapshot passes server validation without losing any benches.
    const player = placePlayer(world, 'p-self', 1200, 1500);
    world.step(STEP_SECONDS, 16.7);
    const self = world.buildSelfState(player);
    const snapshot: SnapshotMessage = {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: world.tick,
        serverTimeMs: 1000,
        self,
        players: [],
        objects: world.buildObjectStates(),
        removedPlayers: [],
        removedObjects: [],
        events: []
    };
    const parsed = parseServerMessage(snapshot);
    assert.ok(parsed !== null && parsed.type === 'snapshot', 'полный снапшот с weaponBench валиден');
    const parsedBenches = parsed.objects.filter((o) => o.type === 'weaponBench');
    assert.equal(parsedBenches.length, 1);
    for (const pb of parsedBenches) {
        assert.equal(pb.vx, 0);
        assert.equal(pb.vy, 0);
        assert.equal(Number.isFinite(pb.rotation), true);
        assert.equal(world.worldObjects.has(pb.id), true);
    }

    // Direct spawnObject also creates a 192×120 bench, not a 32×32 thinWall from fallthrough.
    const clean = makeCleanWorld(5);
    const manual = clean.spawnObject('weaponBench', 3000, 3100, 0);
    assert.equal(manual.health, Number.POSITIVE_INFINITY);
    assert.equal(manual.body.isStatic, true);
    assert.ok(Math.abs(manual.body.bounds.max.x - manual.body.bounds.min.x - WEAPON_BENCH_WIDTH) < 1e-6);
    assert.ok(Math.abs(manual.body.bounds.max.y - manual.body.bounds.min.y - WEAPON_BENCH_HEIGHT) < 1e-6);
});

test('weaponBench останавливает пули rifle/assaultRifle/shotgun (включая piercing), не получая урона и не сдвигаясь', () => {
    for (const weaponId of ['rifle', 'assaultRifle', 'shotgun'] as const) {
        const world = makeCleanWorld(19);
        const bx = 3300;
        const by = 3000;
        const bench = world.spawnObject('weaponBench', bx, by, 0);
        const wallBehind = world.spawnObject('thinWall', 3500, by, 0, 0);
        const target = placePlayer(world, `target-${weaponId}`, 3750, by);
        const shooter = placePlayer(world, `shooter-${weaponId}`, 2650, by - BARREL_LOCAL_Y);
        shooter.selectedWeapon = weaponId;
        shooter.ammoByWeapon[weaponId] = 40;

        const muzzleX = shooter.body.position.x + BARREL_LOCAL_X;
        assert.ok(
            muzzleX < bx - WEAPON_BENCH_WIDTH / 2 - 100,
            `дуло далеко снаружи бенча (не в muzzleIgnoreIds): ${muzzleX}`
        );

        let nowMs = 0;
        let seq = 0;
        for (let i = 0; i < 102; i++) {
            nowMs += 1000 / 60;
            seq += 1;
            world.applyInput(shooter, {
                seq,
                moveX: 0,
                moveY: 0,
                aimAngle: 0,
                running: false,
                trigger: i < 12,
                dash: false
            });
            world.step(STEP_SECONDS, nowMs);
        }

        assert.ok(shooter.ammoByWeapon[weaponId] < 40, `${weaponId} действительно стрелял`);
        assert.equal(target.hp, 100, `${weaponId} не ранит цель за бенчем`);
        const wallObj = world.worldObjects.get(wallBehind.id);
        assert.ok(wallObj !== undefined, `${weaponId} не пробил бенч до thinWall за ним`);
        assert.equal(wallObj.health, THIN_WALL_HP);
        assert.equal(bench.inWorld, true);
        assert.equal(world.worldObjects.get(bench.id), bench);
        assert.equal(bench.health, Number.POSITIVE_INFINITY);
        assert.ok(Math.abs(bench.body.position.x - bx) < 1e-9 && Math.abs(bench.body.position.y - by) < 1e-9);

        // Control without the bench: the same line of fire hits the target.
        const openWorld = makeCleanWorld(19);
        const openTarget = placePlayer(openWorld, 'open-target', 3750, by);
        const openShooter = placePlayer(openWorld, 'open-shooter', 2650, by - BARREL_LOCAL_Y);
        openShooter.selectedWeapon = weaponId;
        openShooter.ammoByWeapon[weaponId] = 40;
        let t2 = 0;
        for (let i = 0; i < 102; i++) {
            t2 += 1000 / 60;
            openWorld.applyInput(openShooter, {
                seq: i + 1,
                moveX: 0,
                moveY: 0,
                aimAngle: 0,
                running: false,
                trigger: i < 12,
                dash: false
            });
            openWorld.step(STEP_SECONDS, t2);
        }
        assert.ok(openTarget.hp < 100, `контроль: без бенча ${weaponId} поражает цель (hp=${openTarget.hp})`);
    }

    // A piercing rifle bullet stops at the bench and never appears past its center.
    const world = makeCleanWorld(23);
    const bench = world.spawnObject('weaponBench', 3000, 3000, 0);
    const target = placePlayer(world, 'behind', 3300, 3000);
    const b = injectBullet(world, {
        id: 'pierce-bench',
        x: 2600,
        y: 3000,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 3600,
        damage: 55,
        piercing: true,
        weaponId: 'rifle'
    });
    let pastCenter = false;
    for (let k = 1; k <= 40; k++) {
        world.step(STEP_SECONDS, (k * 1000) / 60);
        const cur = world.projectiles.get(b.id);
        if (cur && cur.x > 3000) pastCenter = true;
    }
    assert.equal(pastCenter, false);
    assert.equal(world.projectiles.has(b.id), false);
    assert.equal(target.hp, 100);
    assert.equal(bench.health, Number.POSITIVE_INFINITY);
});

test('weaponBench в intersectLocalShape — box 120 высотой, а не круг oilTank: 50 от центра бьёт, 80 от центра пролетает', () => {
    const world = makeCleanWorld(29);
    const bx = 3300;
    const by = 3000;
    world.spawnObject('weaponBench', bx, by, 0);
    const wallInside = world.spawnObject('thinWall', bx + 220, by + 50, 0, 0);
    const wallOutside = world.spawnObject('thinWall', bx + 220, by + 80, 0, 0);

    injectBullet(world, {
        id: 'in-box',
        x: bx - 400,
        y: by + 50,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 3600,
        damage: 40,
        piercing: true
    });
    injectBullet(world, {
        id: 'outside-box',
        x: bx - 400,
        y: by + 80,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 3600,
        damage: 40,
        piercing: true
    });

    for (let k = 1; k <= 30; k++) world.step(STEP_SECONDS, (k * 1000) / 60);

    assert.equal(wallInside.health, THIN_WALL_HP, 'пуля на смещении 50 от центра остановлена бенчем (внутри halfH=60)');
    assert.equal(world.projectiles.has('in-box'), false);
    assert.ok(
        !world.worldObjects.has(wallOutside.id) || wallOutside.health < THIN_WALL_HP,
        'пуля на смещении 80 от центра пролетает над 120-px бенчем (ложный круг oilTank 102.4 её бы остановил)'
    );
});

test('weaponBench неуязвим и неподвижен к взрывам гранат и бочек, но соседний статичный thinWall разрушается', () => {
    const world = makeCleanWorld(31);
    const bx = 3200;
    const by = 3200;
    const angle = 0.37;
    const bench = world.spawnObject('weaponBench', bx, by, angle);
    // The edge is 200 px from the grenade, inside both the 400 damage and 560 knockback radii.
    world.grenades.set('grenade-near-bench', {
        id: 'grenade-near-bench',
        ownerId: 'nobody',
        x: 3000,
        y: 3200,
        prevX: 3000,
        prevY: 3200,
        vx: 0,
        vy: 0,
        rotation: 0,
        decel: 0,
        bornAtMs: 0,
        stopAtMs: 0,
        explodeAtMs: 1016.7
    });
    const wall = world.spawnObject('thinWall', 2890, 3200, 0, 0);

    let nowMs = 1000;
    const advanceTo = (targetMs: number): void => {
        while (nowMs < targetMs - 1e-6) {
            nowMs = Math.min(targetMs, nowMs + 1000 / 60);
            world.step(STEP_SECONDS, nowMs);
        }
    };
    advanceTo(1100);
    const grenadeEvents = world.drainEvents().filter((e) => e.type === 'explosion' && e.kind === 'grenade');
    assert.equal(grenadeEvents.length, 1, 'граната рядом с бенчем действительно взорвалась');
    assert.ok(
        !world.worldObjects.has(wall.id) || wall.health < THIN_WALL_HP,
        'соседний thinWall (тоже isStatic) получил урон/разрушен взрывом — защита не по isStatic'
    );

    // A barrel exploding next to the bench exercises the applyBlast branch.
    const barrel = world.spawnObject('barrel', bx + 170, by + 30, 0);
    world.queueExplosion(barrel.id, nowMs + 50);
    advanceTo(nowMs + 500);
    const barrelExploded = world
        .drainEvents()
        .some((e) => e.type === 'explosion' && e.kind === 'barrel' && e.id === barrel.id);
    assert.ok(barrelExploded, 'бочка рядом с бенчем взорвалась');
    assert.ok(!world.worldObjects.has(barrel.id));

    for (const t of [2000, 30_000, 120_000]) {
        advanceTo(t);
        assert.equal(world.worldObjects.get(bench.id), bench);
        assert.equal(bench.inWorld, true);
        assert.equal(bodyInEngine(world, bench.body), true);
        assert.equal(bench.health, Number.POSITIVE_INFINITY);
        assert.ok(Math.abs(bench.body.position.x - bx) < 1e-9, 'бенч не сдвинут по x');
        assert.ok(Math.abs(bench.body.position.y - by) < 1e-9, 'бенч не сдвинут по y');
        assert.ok(Math.abs(bench.body.angle - angle) < 1e-9, 'бенч не повёрнут');
        assert.equal(bench.body.velocity.x, 0, 'на статичный бенч не приложен импульс взрыва по vx');
        assert.equal(bench.body.velocity.y, 0, 'на статичный бенч не приложен импульс взрыва по vy');
        assert.equal(world.respawning.has(bench.id), false, 'бенч не попадает в очередь респавна');
    }
});

function runBenchGrenadeFlight(withBench: boolean): { maxX: number; finalX: number; sawReverse: boolean } {
    const world = makeCleanWorld(23);
    if (withBench) world.spawnObject('weaponBench', 3200, 3200, 0);
    world.grenades.set('gb', {
        id: 'gb',
        ownerId: 'nobody',
        x: 2900,
        y: 3200,
        prevX: 2900,
        prevY: 3200,
        vx: 1500,
        vy: 0,
        rotation: 0,
        decel: 0,
        bornAtMs: 0,
        stopAtMs: 10_000,
        explodeAtMs: 60_000
    });
    let maxX = 2900;
    let finalX = 2900;
    let sawReverse = false;
    for (let k = 1; k <= 30; k++) {
        world.step(STEP_SECONDS, k * (1000 / 60));
        const g = world.grenades.get('gb');
        assert.ok(g !== undefined);
        maxX = Math.max(maxX, g.x);
        finalX = g.x;
        if (g.vx < 0) sawReverse = true;
    }
    return { maxX, finalX, sawReverse };
}

test('weaponBench отскакивает от летящей гранаты (stepGrenades + physicalColliderShapes)', () => {
    const hit = runBenchGrenadeFlight(true);
    const benchLeftFace = 3200 - WEAPON_BENCH_WIDTH / 2;
    assert.ok(
        hit.maxX < benchLeftFace - GRENADE_RADIUS + 2,
        `граната не влетает в плоскость грани бенча: maxX=${hit.maxX}`
    );
    assert.equal(hit.sawReverse, true, 'граната отскочила назад (vx сменил знак)');
    assert.ok(hit.finalX < 3050, `граната улетела влево от бенча: finalX=${hit.finalX}`);

    const free = runBenchGrenadeFlight(false);
    assert.ok(free.maxX > 3500, `контроль без бенча: граната летит насквозь (maxX=${free.maxX})`);
});

test('weaponBench: colliderFromState, лазер castRay/laserEndpoint и LocalHeroPredictor видят OBB станка', () => {
    const world = makeCleanWorld(41);
    const bx = 3400;
    const by = 2900;
    const bench = world.spawnObject('weaponBench', bx, by, 0);
    const st = world.buildObjectStates().find((o) => o.id === bench.id)!;
    const shape = colliderFromState(st);
    assert.ok(shape !== null && shape.kind === 'box');
    assert.equal(shape.halfW, WEAPON_BENCH_WIDTH / 2);
    assert.equal(shape.halfH, WEAPON_BENCH_HEIGHT / 2);
    assert.equal(shape.angle, 0);
    assert.equal(shape.r, 0);

    const px = bx - 600;
    const hit = castRay(px, by, 1, 0, 2000, [shape], 0);
    assert.ok(hit.hit !== null && hit.hit.id === bench.id);
    assert.ok(Math.abs(hit.x - (bx - WEAPON_BENCH_WIDTH / 2)) < 1e-6, `луч упёрся в грань бенча x=${hit.x}`);
    const end = laserEndpoint(px, by, 0, 2400, [shape]);
    assert.ok(Math.hypot(end.x - hit.x, end.y - hit.y) < 1e-9);

    // On a head-on dash, both server and predictor stop at the 192×120 side and stay outside the OBB.
    const moveWorld = makeCleanWorld(12);
    const mb = moveWorld.spawnObject('weaponBench', bx, by, 0);
    const hero = placePlayer(moveWorld, 'head-on-bench', bx - 350, by);
    const pred = new LocalHeroPredictor({ x: bx - 350, y: by }, 0);
    pred.snapTo(bx - 350, by);
    const mbCollider = colliderFromState(moveWorld.buildObjectStates().find((o) => o.id === mb.id)!);
    assert.ok(mbCollider !== null);
    const mbShape = benchShapeOf(mb);

    for (let k = 1; k <= 120; k++) {
        const dash = k === 30 || k === 80;
        moveWorld.applyInput(hero, {
            seq: k,
            moveX: 1,
            moveY: 0,
            aimAngle: 0,
            running: true,
            trigger: false,
            dash
        });
        moveWorld.step(STEP_SECONDS, (k * 1000) / 60);
        pred.advance(STEP_SECONDS, { x: 1, y: 0 }, true, 0, [mbCollider], 6144, true, dash);
        assert.equal(
            collidersOverlap(
                makeCircleShape('srv', hero.body.position.x, hero.body.position.y, PLAYER_RADIUS - 1.5),
                mbShape,
                0
            ),
            false,
            `серверный герой не вошёл в OBB бенча на шаге ${k}`
        );
        assert.equal(
            collidersOverlap(makeCircleShape('cli', pred.simPos.x, pred.simPos.y, PLAYER_RADIUS - 0.5), mbShape, 0),
            false,
            `предиктор не вошёл в OBB бенча на шаге ${k}`
        );
    }
    const faceX = bx - WEAPON_BENCH_WIDTH / 2;
    const restX = faceX - PLAYER_RADIUS;
    assert.ok(
        hero.body.position.x < restX + 9 && hero.body.position.x > restX - 40,
        `сервер x=${hero.body.position.x}`
    );
    assert.ok(pred.simPos.x < restX + 9 && pred.simPos.x > restX - 40, `предиктор x=${pred.simPos.x}`);
    assert.ok(Math.abs(hero.body.position.y - by) < 1 && Math.abs(pred.simPos.y - by) < 1);
});

test('weaponBench как укрытие для босса: hasBossLineOfSight и isCirclePathClear блокируют луч и проход сквозь станок', () => {
    const world = makeCleanWorld(43);
    const bx = 3300;
    const by = 3000;
    world.spawnObject('weaponBench', bx, by, 0);
    const obstacles = world.physicalColliderShapes();

    assert.equal(hasBossLineOfSight(bx - 500, by, bx + 500, by, obstacles), false, 'луч через центр бенча закрыт');
    assert.equal(hasBossLineOfSight(bx - 500, by + 300, bx + 500, by + 300, obstacles), true, 'луч выше бенча открыт');
    assert.equal(
        isCirclePathClear(bx - 300, by, bx + 300, by, BOSS_RADIUS, obstacles),
        false,
        'путь босса сквозь центр бенча заблокирован'
    );
});
