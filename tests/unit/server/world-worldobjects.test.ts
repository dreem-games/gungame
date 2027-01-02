import assert from 'node:assert/strict';
import test from 'node:test';

import Matter from 'matter-js';

import { World } from '../../../server/World.ts';
import {
    BARREL_CHAIN_DELAY_MS,
    BARREL_HP,
    BARREL_RADIUS,
    BARREL_RESPAWN_MIN_PLAYER_DIST,
    BARREL_RESPAWN_MS,
    BLAST_DAMAGE_RADIUS,
    BOX_SIZE,
    DEFAULT_VIEW_RADIUS,
    KNOCKBACK_DECAY_PER_SEC,
    OIL_PUDDLE_CENTER_RADIUS,
    OIL_PUDDLE_RING_DIST,
    OIL_PUDDLE_RING_RADIUS,
    OIL_PUDDLE_TTL_MS,
    OIL_TANK_HP,
    OIL_TANK_RESPAWN_MS,
    PLAYER_RADIUS,
    SCORCH_TTL_MS,
    SPAWN_UNSEEN_MARGIN_PX,
    STEP_SECONDS,
    THIN_WALL_HP,
    THIN_WALL_RESPAWN_MS,
    WALL_THICKNESS,
    explosionDamageAt
} from '../../../shared/constants.ts';
import {
    borderWallShapes,
    colliderFromRecord,
    collidersOverlap,
    makeBoxShape,
    makeCircleShape
} from '../../../shared/geometry.ts';

import { baseInput, bodyInEngine, injectBullet, makeCleanWorld, placePlayer } from './worldTestUtils.ts';

const DT_MS = 1000 * STEP_SECONDS;

function scheduledState(world: World): { ids: Set<string>; queueLength: number } {
    const internal = world.explosions;
    return { ids: internal.scheduledExplosionIds, queueLength: internal.explosionQueue.length };
}

function maxIdSuffix(ids: Iterable<string>): number {
    let max = 0;
    for (const id of ids) {
        const m = /-(\d+)$/.exec(id);
        if (m) max = Math.max(max, Number(m[1]));
    }
    return max;
}

test('explosionDamageAt: эталонные точки 0/100/250/300/480/500/501 и реальный урон игрокам в World на точных дистанциях', () => {
    const table: Array<[number, number]> = [
        [0, 100],
        [100, 96],
        [250, 75],
        [300, 64],
        [480, 8],
        [500, 0],
        [501, 0]
    ];
    for (const [d, expected] of table) {
        assert.equal(explosionDamageAt(d), expected, `explosionDamageAt(${d})`);
        assert.equal(BLAST_DAMAGE_RADIUS, 500);
    }

    // Non-contact initial distances (d >= 100 > R_barrel 64 + R_player 30 = 94): bodies do not separate before the blast.
    for (const d of [100, 250, 300, 480]) {
        const world = makeCleanWorld(7);
        const barrel = world.spawnObject('barrel', 3000, 3000);
        const player = placePlayer(world, 'p', 3000 + d, 3000);
        world.queueExplosion(barrel.id, 1000);
        world.step(STEP_SECONDS, 1000);

        const expectedDmg = explosionDamageAt(d);
        assert.equal(player.hp, 100 - expectedDmg, `hp при d=${d}`);
        const events = world.drainEvents();
        const dmgEvents = events.filter((e) => e.type === 'playerDamaged');
        assert.equal(dmgEvents.length, 1);
        assert.ok(dmgEvents[0].type === 'playerDamaged' && dmgEvents[0].damage === expectedDmg);
    }

    // At d >= 500: no damage or playerDamaged event (but explosion is present).
    for (const d of [500, 501]) {
        const world = makeCleanWorld(7);
        const barrel = world.spawnObject('barrel', 3000, 3000);
        const player = placePlayer(world, 'p', 3000 + d, 3000);
        world.queueExplosion(barrel.id, 1000);
        world.step(STEP_SECONDS, 1000);
        assert.equal(player.hp, 100);
        const events = world.drainEvents();
        assert.equal(events.filter((e) => e.type === 'playerDamaged').length, 0);
        assert.equal(events.filter((e) => e.type === 'explosion').length, 1);
    }

    // d = 0 (identical centers): no NaN in position or velocity/knockback; explosionDamageAt(0) = 100.
    {
        const world = makeCleanWorld(7);
        const barrel = world.spawnObject('barrel', 3000, 3000);
        const player = placePlayer(world, 'p', 3000, 3000);
        world.queueExplosion(barrel.id, 1000);
        world.step(STEP_SECONDS, 1000);
        assert.ok(Number.isFinite(player.body.position.x) && Number.isFinite(player.body.position.y));
        assert.ok(Number.isFinite(player.knockback.x) && Number.isFinite(player.knockback.y));
        assert.ok(Number.isFinite(player.body.velocity.x) && Number.isFinite(player.body.velocity.y));
        assert.ok(player.hp >= 0 && player.hp < 100);
    }
});

test('Разрушаемость от взрыва: thinWall умирает от взрыва и исчезает из engine.world; oilTank выживает при 96 урона и рвётся повторно', () => {
    const world = makeCleanWorld(7);
    const barrel = world.spawnObject('barrel', 3000, 3000);
    const wall = world.spawnObject('thinWall', 3100, 3000, 0); // d = 100, 30 HP against 96 damage
    assert.equal(wall.health, THIN_WALL_HP);
    assert.equal(bodyInEngine(world, wall.body), true);

    world.queueExplosion(barrel.id, 1000);
    world.step(STEP_SECONDS, 1000);
    assert.equal(world.worldObjects.has(wall.id), false, 'thinWall разрушен взрывом');
    assert.equal(bodyInEngine(world, wall.body), false, 'тело разрушенного сегмента удалено из engine.world');
    assert.equal(world.activeObjects.has(wall.id), false);

    // An oilTank at non-contact distance 170 takes exactly explosionDamageAt(170) damage and survives.
    const w2 = makeCleanWorld(7);
    const b1 = w2.spawnObject('barrel', 3000, 3000);
    w2.spawnObject('barrel', 3340, 3000); // second barrel 170 to the right of tank (60 ms chain delay)
    const tank = w2.spawnObject('oilTank', 3170, 3000); // exactly d = 170 from both barrels (> 166.4, no body overlap)
    w2.queueExplosion(b1.id, 2000);
    w2.step(STEP_SECONDS, 2000);
    assert.equal(w2.worldObjects.get(tank.id)?.health, OIL_TANK_HP - explosionDamageAt(170));
    assert.equal(w2.puddles.size, 0, 'после первого взрыва танк ещё не разорвался');
    assert.equal(w2.worldObjects.get(tank.id)?.health, 12); // 100 - round(100*(1-(170/500)^2)) = 100 - 88 = 12

    // The second chain explosion at t0+60 destroys the tank exactly once (9 puddles).
    w2.step(STEP_SECONDS, 2000 + BARREL_CHAIN_DELAY_MS);
    assert.equal(w2.worldObjects.has(tank.id), false, 'второй взрыв разорвал танк');
    assert.equal(w2.puddles.size, 9, 'танк разорвался ровно один раз с 9 лужами');

    // The tank rupture itself does NOT cause a second wave of damage to nearby players (ADR-4).
    const w3 = makeCleanWorld(7);
    const soloTank = w3.spawnObject('oilTank', 3500, 3000);
    const nearPlayer = placePlayer(w3, 'near', 3500 + 200, 3000); // 200px from tank center
    soloTank.health = 1;
    injectBullet(w3, { x: 3500 - 110, y: 3000, dirX: 1, dirY: 0, speedPxPerSec: 3600, damage: 10 });
    w3.step(STEP_SECONDS, 1000);
    assert.equal(w3.worldObjects.has(soloTank.id), false, 'танк разорвался от пули');
    assert.equal(w3.puddles.size, 9);
    assert.equal(nearPlayer.hp, 100, 'разрыв масляного танка не наносит игроку рядом волну урона');
    const w3Events = w3.drainEvents();
    assert.equal(w3Events.filter((e) => e.type === 'playerDamaged').length, 0);
    assert.equal(w3Events.filter((e) => e.type === 'explosion' && e.kind === 'oilTank').length, 1);
});

test('Копоти и лужи: геометрия 9 луж (центр 420 + кольцо 8×210 на 390), TTL луж 20000 мс и копоти 60000 мс точно на границе', () => {
    const world = makeCleanWorld(7);
    const tank = world.spawnObject('oilTank', 3200, 2800);
    tank.health = 1;
    const t0 = 50_000;
    injectBullet(world, { x: 3200 - 110, y: 2800, dirX: 1, dirY: 0, speedPxPerSec: 3600, damage: 10 });
    world.step(STEP_SECONDS, t0); // rupture occurs this tick at nowMs = t0

    const tankCenter = tank.body.position;
    assert.equal(world.puddles.size, 9);
    for (let i = 0; i <= 8; i++) {
        const p = world.puddles.get(`${tank.id}-puddle-${i}`);
        assert.ok(p !== undefined, `нет лужи ${tank.id}-puddle-${i}`);
        assert.equal(p.expiresAtMs, t0 + 20_000);
        assert.equal(p.expiresAtMs, t0 + OIL_PUDDLE_TTL_MS);
        if (i === 0) {
            assert.ok(
                Math.hypot(p.x - tankCenter.x, p.y - tankCenter.y) < 1e-9,
                'центральная лужа в точном центре танка'
            );
            assert.equal(p.radius, OIL_PUDDLE_CENTER_RADIUS);
            assert.equal(p.radius, 420);
        } else {
            assert.ok(Math.abs(Math.hypot(p.x - tankCenter.x, p.y - tankCenter.y) - OIL_PUDDLE_RING_DIST) < 1e-9);
            assert.equal(p.radius, OIL_PUDDLE_RING_RADIUS);
            assert.equal(p.radius, 210);
        }
    }
    const puddleObjects = world.buildObjectStates().filter((o) => o.type === 'oilPuddle');
    assert.equal(puddleObjects.length, 9, 'все 9 луж сериализуются в objects');
    assert.ok(puddleObjects.every((o) => o.radius !== undefined));

    // At t0 + 19900 ms all 9 remain; at exactly t0 + 20000 ms all disappear.
    world.step(STEP_SECONDS, t0 + 19_900);
    assert.equal(world.puddles.size, 9);
    world.step(STEP_SECONDS, t0 + 20_000);
    assert.equal(world.puddles.size, 0);
    assert.equal(world.buildObjectStates().filter((o) => o.type === 'oilPuddle').length, 0);

    // Barrel scorch: key scorch-${id}, TTL 60000 ms; another explosion overwrites the same key without duplicates.
    const barrel = world.spawnObject('barrel', 4500, 4500);
    world.queueExplosion(barrel.id, 100_000);
    world.step(STEP_SECONDS, 100_000);
    const scorchId = `scorch-${barrel.id}`;
    assert.equal(world.scorches.size, 1);
    assert.equal(world.scorches.get(scorchId)?.expiresAtMs, 100_000 + SCORCH_TTL_MS);
    assert.equal(world.scorches.get(scorchId)?.expiresAtMs, 100_000 + 60_000);

    // Wait for barrel respawn at BARREL_RESPAWN_MS and explode it again at t2 while the first scorch remains (50 s < 60 s TTL).
    world.step(STEP_SECONDS, 100_000 + BARREL_RESPAWN_MS);
    assert.equal(world.worldObjects.has(barrel.id), true, 'бочка возродилась из шаблона');
    const t2 = 100_000 + BARREL_RESPAWN_MS + 5_000;
    world.queueExplosion(barrel.id, t2);
    world.step(STEP_SECONDS, t2);
    assert.equal(world.scorches.size, 1, 'scorch хранится в Map по id и не плодит дубли');
    assert.equal(world.scorches.get(scorchId)?.expiresAtMs, t2 + 60_000, 'TTL копоти обновлён от нового взрыва');

    world.step(STEP_SECONDS, t2 + 59_900);
    assert.equal(world.scorches.size, 1, 'на +59900 мс копоть ещё жива');
    world.step(STEP_SECONDS, t2 + 60_000);
    assert.equal(world.scorches.size, 0, 'ровно на +60000 мс копоть удалена');
    assert.equal(world.buildObjectStates().filter((o) => o.type === 'scorch').length, 0);
});

test('Три полных цикла танка: ≤9 луж всегда, лужи исчезают на 20000 мс, танк возрождается на 60000 мс и рвётся снова', () => {
    const world = makeCleanWorld(7);
    const tank = world.spawnObject('oilTank', 3500, 3500);
    const tankId = tank.id;
    let t = 100_000;

    for (let cycle = 0; cycle < 3; cycle++) {
        // Advance the world exactly to t and destroy the live tank with one lethal bullet.
        const aliveTank = world.worldObjects.get(tankId);
        assert.ok(aliveTank !== undefined, `цикл ${cycle}: танк жив перед разрывом`);
        aliveTank.health = 1;
        world.drainEvents();
        injectBullet(world, { x: 3500 - 110, y: 3500, dirX: 1, dirY: 0, speedPxPerSec: 3600, damage: 10 });
        world.step(STEP_SECONDS, t);
        assert.equal(world.worldObjects.has(tankId), false, `цикл ${cycle}: танк разорван`);
        assert.equal(world.puddles.size, 9, `цикл ${cycle}: активных луж ровно 9 (не больше 9)`);
        assert.equal(world.buildObjectStates().filter((o) => o.type === 'oilPuddle').length, 9);

        // Check that puddles slow the player while present and stop after TTL.
        const p = placePlayer(world, `p${cycle}`, 3500, 3500);
        // The central puddle (r=420) covers the tank center: walking speed is 135.
        world.applyInput(p, baseInput({ seq: cycle * 10 + 1, moveX: 1, running: false }));
        world.step(STEP_SECONDS, t + 16.67);
        assert.ok(
            Math.abs(world.buildSelfState(p, t + 16.67).vx - 135) < 0.5,
            'игрок в центральной луже замедлен 0.45'
        );
        world.removePlayer(p);

        world.step(STEP_SECONDS, t + 19_900);
        assert.equal(world.puddles.size, 9);
        world.step(STEP_SECONDS, t + 20_000);
        assert.equal(world.puddles.size, 0, `цикл ${cycle}: на 20000 мс лужи истекли`);

        world.step(STEP_SECONDS, t + 59_900);
        assert.equal(world.worldObjects.has(tankId), false, 'танк не раньше 60000 мс');
        world.step(STEP_SECONDS, t + 60_000);
        assert.equal(world.worldObjects.has(tankId), true, `цикл ${cycle}: танк возродился ровно на 60000 мс`);
        t += 60_000;
    }
});

test('Отбрасывание: игрок смещается от бочки >15px за 10 тиков с затуханием exp(-8*dt), box отбрасываются и неразрушимы', () => {
    const world = makeCleanWorld(7);
    const barrel = world.spawnObject('barrel', 3000, 3000);
    const player = placePlayer(world, 'p', 3200, 3000); // d = 200 along +X from barrel
    const box1 = world.spawnObject('box', 2780, 3000); // 220 left of barrel (no overlap)
    const box2 = world.spawnObject('box', 3000, 3220); // 220 below barrel

    world.queueExplosion(barrel.id, 1000);
    world.step(STEP_SECONDS, 1000); // explosion tick

    const xAfterBlast = player.body.position.x;
    let prevKbMag = Math.hypot(player.knockback.x, player.knockback.y);
    assert.ok(prevKbMag > 500);

    for (let i = 1; i <= 10; i++) {
        world.step(STEP_SECONDS, 1000 + i * DT_MS);
        const kbMag = Math.hypot(player.knockback.x, player.knockback.y);
        if (kbMag > 5) {
            assert.ok(Math.abs(kbMag / prevKbMag - Math.exp(-KNOCKBACK_DECAY_PER_SEC * STEP_SECONDS)) < 1e-9);
        }
        prevKbMag = kbMag;
    }
    const dx = player.body.position.x - xAfterBlast;
    assert.ok(dx > 15, `за 10 тиков после взрыва игрок сместился от бочки на ${dx}px (>15)`);
    // The dot product with the direction away from the barrel (unit (1,0)) is positive and matches displacement (cos ≈ 1).
    const ux = 1;
    const uy = 0;
    const along = dx * ux + (player.body.position.y - 3000) * uy;
    assert.ok(along > 15 && Math.abs(along - dx) < 1e-6);

    // Knocked-back boxes moved away from the epicenter but survived with infinite HP.
    assert.ok(box1.body.position.x < 2780, `ящик слева отодвинут ещё левее: x=${box1.body.position.x}`);
    assert.ok(box2.body.position.y > 3220, `ящик ниже отодвинут ещё ниже: y=${box2.body.position.y}`);
    assert.equal(box1.health, Infinity);
    assert.equal(box2.health, Infinity);
    assert.equal(world.worldObjects.has(box1.id), true);
    assert.equal(world.worldObjects.has(box2.id), true);

    // By ~0.8–2 s the impulse nearly disappears (zeroed below the 5 px/s threshold).
    for (let i = 11; i <= 120; i++) {
        world.step(STEP_SECONDS, 1000 + i * DT_MS);
    }
    assert.equal(player.knockback.x, 0);
    assert.equal(player.knockback.y, 0);
});

test('Цепные взрывы не рекурсивны: 2 бочки отложены на 60 мс, 10 бочек волной по 60 мс, 50 бочек за <50 мс, очередь пуста', () => {
    const chainInfo = scheduledState;

    // Two barrels: the second is NOT destroyed in the same step(), but exactly +60 ms later; each explodes once.
    {
        const world = makeCleanWorld(7);
        const b1 = world.spawnObject('barrel', 3000, 3000);
        const b2 = world.spawnObject('barrel', 3300, 3000); // 300px apart (< 500)
        const t0 = 10_000;
        world.queueExplosion(b1.id, t0);
        world.queueExplosion(b1.id, t0); // repeated queueing is idempotent

        world.step(STEP_SECONDS, t0);
        assert.equal(world.worldObjects.has(b1.id), false, 'первая бочка взорвалась сразу');
        assert.equal(world.worldObjects.has(b2.id), true, 'вторая бочка НЕ взорвалась синхронно в том же шаге');

        world.step(STEP_SECONDS, t0 + 30);
        assert.equal(world.worldObjects.has(b2.id), true, 'на +30 мс вторая ещё жива');
        world.step(STEP_SECONDS, t0 + 70);
        assert.equal(world.worldObjects.has(b2.id), false, 'на +70 мс (>= +60) вторая взорвалась');

        // Another queueExplosion for an already destroyed barrel is a no-op.
        world.queueExplosion(b1.id, t0 + 80);
        world.queueExplosion(b2.id, t0 + 80);
        world.step(STEP_SECONDS, t0 + 200);
        const explosions = world.drainEvents().filter((e) => e.type === 'explosion');
        assert.equal(explosions.length, 2);
        assert.deepEqual(explosions.map((e) => e.id).toSorted(), [b1.id, b2.id].toSorted());
        const st = chainInfo(world);
        assert.equal(st.ids.size, 0, 'scheduledExplosionIds пуст после обработки');
        assert.equal(st.queueLength, 0, 'explosionQueue пуст после обработки');
    }

    // Ten barrels in a chain 300 px apart: waves are exactly BARREL_CHAIN_DELAY_MS = 60 ms apart.
    {
        const world = makeCleanWorld(7);
        const ids: string[] = [];
        for (let i = 0; i < 10; i++) ids.push(world.spawnObject('barrel', 800 + i * 300, 3000).id);
        const t0 = 50_000;
        world.queueExplosion(ids[0], t0);
        let totalExplosions = 0;
        const seenIds = new Set<string>();
        for (let k = 0; k < 10; k++) {
            world.step(STEP_SECONDS, t0 + k * BARREL_CHAIN_DELAY_MS);
            const exp = world.drainEvents().filter((e) => e.type === 'explosion');
            assert.equal(exp.length, 1, `на волне k=${k} взрывается ровно одна бочка`);
            assert.equal(exp[0].id, ids[k], `на волне k=${k} взрывается бочка №${k}`);
            for (const ev of exp) {
                assert.equal(seenIds.has(ev.id), false, 'каждая бочка взрывается ровно один раз');
                seenIds.add(ev.id);
            }
            totalExplosions += exp.length;
            assert.equal(world.worldObjects.size, 9 - k);
        }
        assert.equal(totalExplosions, 10);
        assert.equal(world.worldObjects.size, 0);
        assert.equal(chainInfo(world).ids.size, 0);
    }

    // Fifty barrels in a pile: no recursion/RangeError, under 50 ms, scheduledExplosionIds empty again.
    {
        const world = makeCleanWorld(7);
        for (let i = 0; i < 50; i++) world.spawnObject('barrel', 600 + i * 100, 3000);
        const t0 = 500_000;
        const firstId = [...world.worldObjects.keys()][0];
        world.queueExplosion(firstId, t0);

        const s0 = performance.now();
        let steps = 0;
        while (steps < 300 && world.worldObjects.size > 0) {
            world.step(STEP_SECONDS, t0 + steps * 70);
            steps++;
        }
        const elapsed = performance.now() - s0;

        assert.equal(world.worldObjects.size, 0, 'все 50 бочек цепочкой взорвались');
        assert.ok(elapsed < 50, `50 бочек отработали за ${elapsed.toFixed(1)} мс (ожидалось < 50)`);
        const idsExploded = new Set(
            world
                .drainEvents()
                .filter((e) => e.type === 'explosion')
                .map((e) => e.id)
        );
        assert.equal(idsExploded.size, 50);
        assert.equal(chainInfo(world).ids.size, 0, 'множество scheduledExplosionIds снова пустое (не растёт вечно)');
        assert.equal(chainInfo(world).queueLength, 0);
    }
});

test('Респавн объектов из spawnTemplates: точные границы таймаутов, тот же id и полное состояние', () => {
    const world = makeCleanWorld(7);
    assert.equal(BARREL_RESPAWN_MS, 50_000);
    assert.equal(THIN_WALL_RESPAWN_MS, 45_000);
    assert.equal(OIL_TANK_RESPAWN_MS, 60_000);

    const barrel = world.spawnObject('barrel', 2000, 2000);
    const wall = world.spawnObject('thinWall', 4000, 2000, 0, 0); // segmentIndex 0
    const tank = world.spawnObject('oilTank', 5200, 2000);
    const t0 = 100_000;

    // All three are destroyed at the same time t0 by different real mechanisms.
    world.queueExplosion(barrel.id, t0); // barrel destroyed by explosion

    // The wall segment and tank take direct projectile hits (lethal damage calls destroyObjectWithRespawn on tick t0).
    injectBullet(world, { x: 3950, y: 2000, dirX: 1, dirY: 0, speedPxPerSec: 3600, damage: 55, piercing: false });
    tank.health = 10;
    injectBullet(world, { x: 5120, y: 2000, dirX: 1, dirY: 0, speedPxPerSec: 3600, damage: 20, piercing: false });
    world.step(STEP_SECONDS, t0);

    assert.equal(world.worldObjects.has(barrel.id), false, 'бочка отсутствует сразу после взрыва');
    assert.equal(world.worldObjects.has(wall.id), false, 'сегмент стены разрушен пулей');
    assert.equal(world.worldObjects.has(tank.id), false, 'танк разорван пулей');

    assert.equal(world.respawning.get(barrel.id)?.respawnAtMs, t0 + BARREL_RESPAWN_MS);
    assert.equal(world.respawning.get(wall.id)?.respawnAtMs, t0 + THIN_WALL_RESPAWN_MS);
    assert.equal(world.respawning.get(tank.id)?.respawnAtMs, t0 + OIL_TANK_RESPAWN_MS);
    // Immutable templates are preserved.
    assert.equal(world.spawnTemplates.filter((t) => t.id === barrel.id).length, 1);
    assert.equal(world.spawnTemplates.filter((t) => t.id === wall.id).length, 1);

    // Before the wall timeout (45 s), none of the three objects exists.
    world.step(STEP_SECONDS, t0 + THIN_WALL_RESPAWN_MS - 100);
    assert.equal(world.worldObjects.has(barrel.id), false);
    assert.equal(world.worldObjects.has(wall.id), false);
    assert.equal(world.worldObjects.has(tank.id), false);

    // At +45000 the wall respawns with the same id and segmentIndex; the barrel (50 s) and tank (60 s) do not yet.
    world.step(STEP_SECONDS, t0 + THIN_WALL_RESPAWN_MS);
    const wallBack = world.worldObjects.get(wall.id);
    assert.ok(wallBack !== undefined);
    assert.equal(wallBack.health, THIN_WALL_HP);
    assert.equal(wallBack.template.segmentIndex, 0);
    assert.equal(world.worldObjects.has(barrel.id), false);
    assert.equal(world.worldObjects.has(tank.id), false);

    // At +49900 the barrel is absent; at +50000 (BARREL_RESPAWN_MS) it respawns at its point with full HP, before the tank.
    world.step(STEP_SECONDS, t0 + BARREL_RESPAWN_MS - 100);
    assert.equal(world.worldObjects.has(barrel.id), false);
    world.step(STEP_SECONDS, t0 + BARREL_RESPAWN_MS);
    const barrelBack = world.worldObjects.get(barrel.id);
    assert.ok(barrelBack !== undefined, 'бочка на BARREL_RESPAWN_MS снова в activeObjects');
    assert.equal(world.activeObjects.get(barrel.id), barrelBack);
    assert.equal(barrelBack.id, barrel.id);
    assert.equal(barrelBack.health, BARREL_HP);
    assert.equal(barrelBack.inWorld, true);
    assert.ok(Math.hypot(barrelBack.body.position.x - 2000, barrelBack.body.position.y - 2000) < 1e-6);
    assert.equal(world.respawning.has(barrel.id), false);
    assert.equal(world.worldObjects.has(tank.id), false);

    // At +59900 the tank is absent; at +60000 it is present with full HP.
    world.step(STEP_SECONDS, t0 + 59_900);
    assert.equal(world.worldObjects.has(tank.id), false);
    world.step(STEP_SECONDS, t0 + OIL_TANK_RESPAWN_MS);
    const tankBack = world.worldObjects.get(tank.id);
    assert.ok(tankBack !== undefined);
    assert.equal(tankBack.health, OIL_TANK_HP);
    assert.equal(world.respawning.size, 0, 'все респавны завершены и очищены из очереди');
});

test('Респавн в занятое место (игрок или ящик на точке шаблона) переносится на +1000 мс и не появляется внутри тела', () => {
    const world = makeCleanWorld(7);
    const b1 = world.spawnObject('barrel', 2000, 2000);
    const b2 = world.spawnObject('barrel', 4000, 2000);
    const t0 = 10_000;
    world.queueExplosion(b1.id, t0);
    world.queueExplosion(b2.id, t0);
    world.step(STEP_SECONDS, t0);
    assert.equal(world.worldObjects.has(b1.id), false);
    assert.equal(world.worldObjects.has(b2.id), false);

    // Place a player at b1 and a box at b2.
    const stander = placePlayer(world, 'blocker', 2000, 2000);
    const coverBox = world.spawnObject('box', 4000, 2000);

    world.step(STEP_SECONDS, t0 + BARREL_RESPAWN_MS);
    assert.equal(world.worldObjects.has(b1.id), false, 'бочка не появилась внутри игрока');
    assert.equal(world.worldObjects.has(b2.id), false, 'бочка не появилась внутри ящика');
    assert.equal(world.respawning.get(b1.id)?.respawnAtMs, t0 + BARREL_RESPAWN_MS + 1000, 'перенос ровно на +1000 мс');
    assert.equal(world.respawning.get(b2.id)?.respawnAtMs, t0 + BARREL_RESPAWN_MS + 1000);

    // At +900 ms after the deadline there is no retry yet (the next check is exactly at +1000 ms).
    world.step(STEP_SECONDS, t0 + BARREL_RESPAWN_MS + 900);
    assert.equal(world.worldObjects.has(b1.id), false);
    assert.equal(world.respawning.get(b1.id)?.respawnAtMs, t0 + BARREL_RESPAWN_MS + 1000);

    // Clear both points and step exactly at the scheduled time: both barrels appear without overlap.
    Matter.Body.setPosition(stander.body, { x: 5500, y: 5500 });
    Matter.Body.setVelocity(stander.body, { x: 0, y: 0 });
    Matter.Body.setPosition(coverBox.body, { x: 5600, y: 4500 });
    Matter.Body.setVelocity(coverBox.body, { x: 0, y: 0 });
    world.step(STEP_SECONDS, t0 + BARREL_RESPAWN_MS + 1000);

    assert.equal(world.worldObjects.has(b1.id), true);
    assert.equal(world.worldObjects.has(b2.id), true);
    assert.equal(world.respawning.size, 0);
    for (const id of [b1.id, b2.id]) {
        const obj = world.worldObjects.get(id)!;
        const circle = makeCircleShape('b', obj.body.position.x, obj.body.position.y, BARREL_RADIUS);
        assert.equal(
            collidersOverlap(
                circle,
                makeCircleShape('pl', stander.body.position.x, stander.body.position.y, PLAYER_RADIUS),
                0
            ),
            false
        );
        assert.equal(
            collidersOverlap(circle, makeBoxShape('cb', coverBox.body.position.x, coverBox.body.position.y, 64, 64), 0),
            false
        );
    }
});

test('Монотонные id через nextObjectSeq, а не array.length; сегменты thinWall несут segmentIndex 0..7', () => {
    const initial = new World({ seed: 7, mapSeed: 42 });

    const wallTemplates = initial.spawnTemplates.filter((t) => t.type === 'thinWall');
    assert.equal(wallTemplates.length, 8);
    assert.deepEqual(
        wallTemplates.map((t) => t.segmentIndex).toSorted((a, b) => Number(a) - Number(b)),
        [0, 1, 2, 3, 4, 5, 6, 7]
    );
    for (const t of wallTemplates) assert.ok(Number.isInteger(t.segmentIndex));

    const initialWorldCount = initial.worldObjects.size;
    const beforeTemplatesCount = initial.spawnTemplates.length;
    const beforeSeq = initial.nextObjectSeq;
    const maxBefore = maxIdSuffix(initial.spawnTemplates.map((t) => t.id));

    // Remove an entry from the middle of the Map.
    const idsList = [...initial.worldObjects.keys()];
    const middleId = idsList[Math.floor(idsList.length / 2)];
    const middleObj = initial.worldObjects.get(middleId)!;
    initial.removeWorldObjectNow(middleId);
    assert.equal(initial.worldObjects.has(middleId), false);
    assert.equal(bodyInEngine(initial, middleObj.body), false);
    assert.equal(initial.worldObjects.size, initialWorldCount - 1);
    assert.equal(initial.spawnTemplates.length, beforeTemplatesCount, 'шаблоны удалением активного тела не стираются');

    const added1 = initial.spawnObject('box', 2500, 2500);
    const added2 = initial.spawnObject('barrel', 2600, 2500);
    const suffix1 = Number(/-(\d+)$/.exec(added1.id)?.[1]);
    const suffix2 = Number(/-(\d+)$/.exec(added2.id)?.[1]);
    assert.ok(suffix1 > maxBefore, `новый id ${added1.id} больше всех прежних (${maxBefore})`);
    assert.ok(suffix2 > suffix1, 'счётчик строго монотонный');
    assert.equal(initial.nextObjectSeq, beforeSeq + 2);
    assert.equal(initial.worldObjects.size, initialWorldCount + 1, 'ни одна запись в Map не перезаписана коллизией id');
    assert.equal(new Set(initial.worldObjects.keys()).size, initial.worldObjects.size);
    assert.equal(new Set(initial.spawnTemplates.map((t) => t.id)).size, initial.spawnTemplates.length);

    // spawnObjectFromTemplate from an existing template does not duplicate its spawnTemplates entry.
    initial.spawnObjectFromTemplate(middleObj.template);
    assert.equal(initial.spawnTemplates.filter((t) => t.id === middleObj.template.id).length, 1);
});

function assertObjectsInsideBorderWalls(world: World, label: string): void {
    const walls = borderWallShapes(world.worldSize);
    for (const obj of world.worldObjects.values()) {
        if (obj.type !== 'box' && obj.type !== 'barrel' && obj.type !== 'oilTank') continue;
        const x = obj.body.position.x;
        const y = obj.body.position.y;
        assert.ok(Number.isFinite(x) && Number.isFinite(y), `${label}: конечные координаты ${obj.id}`);
        assert.ok(
            x >= WALL_THICKNESS - 1e-6 && x <= world.worldSize - WALL_THICKNESS + 1e-6,
            `${label}: ${obj.id} x внутри стен`
        );
        assert.ok(
            y >= WALL_THICKNESS - 1e-6 && y <= world.worldSize - WALL_THICKNESS + 1e-6,
            `${label}: ${obj.id} y внутри стен`
        );
        const col = colliderFromRecord({ id: obj.id, type: obj.type, x, y, angle: obj.body.angle });
        assert.ok(col !== null);
        for (const wall of walls) {
            assert.equal(
                collidersOverlap(col, wall, -0.05),
                false,
                `${label}: ${obj.type} ${obj.id} пересекает ${wall.id} в (${x.toFixed(1)}, ${y.toFixed(1)})`
            );
        }
    }
}

test('Возрождение бочки: порог 800 px и невидимость обязательны вместе; мёртвый подключённый блокирует зоной экрана, офлайн — нет', () => {
    const world = makeCleanWorld(7);
    const b = world.spawnObject('barrel', 2000, 2000);
    const t0 = 10_000;
    world.queueExplosion(b.id, t0);
    world.step(STEP_SECONDS, t0);
    assert.equal(world.worldObjects.has(b.id), false);

    // A player 1 px inside the threshold (but not overlapping the barrel collider) delays respawn by exactly +1000 ms.
    const near = placePlayer(world, 'near-dist', 2000 + BARREL_RESPAWN_MIN_PLAYER_DIST - 1, 2000);
    assert.equal(
        collidersOverlap(
            makeCircleShape('p', near.body.position.x, near.body.position.y, PLAYER_RADIUS),
            makeCircleShape('b', 2000, 2000, BARREL_RADIUS),
            2
        ),
        false,
        'герой не на точке шаблона: проверяется только радиус дистанции'
    );
    world.step(STEP_SECONDS, t0 + BARREL_RESPAWN_MS);
    assert.equal(world.worldObjects.has(b.id), false, 'при дистанции < MIN_DIST бочка не появляется');
    assert.equal(world.respawning.get(b.id)?.respawnAtMs, t0 + BARREL_RESPAWN_MS + 1000, 'перенос ровно на +1000 мс');

    // At exactly 800 px distance no longer blocks respawn, but the point remains in the player's viewRadius circle; wait.
    Matter.Body.setPosition(near.body, { x: 2000 + BARREL_RESPAWN_MIN_PLAYER_DIST, y: 2000 });
    world.step(STEP_SECONDS, t0 + BARREL_RESPAWN_MS + 1000);
    assert.equal(
        world.worldObjects.has(b.id),
        false,
        'на 800 px точка видна игроком — бочка НЕ возрождается на глазах'
    );
    assert.equal(world.respawning.get(b.id)?.respawnAtMs, t0 + BARREL_RESPAWN_MS + 2000);

    // The player moves beyond viewRadius + barrel extent + margin: the barrel appears on the scheduled tick.
    Matter.Body.setPosition(near.body, {
        x: 2000 + DEFAULT_VIEW_RADIUS + BARREL_RADIUS + SPAWN_UNSEEN_MARGIN_PX + 1,
        y: 2000
    });
    world.step(STEP_SECONDS, t0 + BARREL_RESPAWN_MS + 2000);
    const back = world.worldObjects.get(b.id);
    assert.ok(back !== undefined, 'бочка возрождается сразу, как только вышла из поля зрения');
    assert.equal(back.health, BARREL_HP);
    assert.ok(Math.hypot(back.body.position.x - 2000, back.body.position.y - 2000) < 1e-6);

    // A dead but connected player still watches the screen at the death location for ~2 s, delaying a visible barrel;
    // a disconnected player (offline in grace) does not, even if they stood at the template point before disconnecting.
    const w2 = makeCleanWorld(7);
    const bm = w2.spawnObject('barrel', 2000, 2000);
    const bo = w2.spawnObject('barrel', 5200, 5200);
    const tm = 20_000;
    w2.queueExplosion(bm.id, tm);
    w2.queueExplosion(bo.id, tm);
    w2.step(STEP_SECONDS, tm);
    const pm = placePlayer(w2, 'dead-watcher', 2850, 2000);
    w2.applyInput(pm, baseInput({ seq: 1, viewRadius: DEFAULT_VIEW_RADIUS, viewHalfWidth: 400, viewHalfHeight: 400 }));
    const po = placePlayer(w2, 'off-on-spot', 5200, 5200);
    w2.damagePlayer(pm, 1000, tm);
    assert.equal(pm.isDead, true);
    w2.setConnected(po, false);
    w2.step(STEP_SECONDS, tm + BARREL_RESPAWN_MS);
    assert.equal(
        w2.worldObjects.has(bm.id),
        false,
        'бочка в зоне экрана мёртвого подключённого игрока — ждёт до его отключения'
    );
    assert.equal(w2.worldObjects.has(bo.id), true, 'отключённый игрок не блокирует возрождение бочки');

    // The dead player's screen disappears on disconnect; the barrel respawns at the next check.
    w2.setConnected(pm, false);
    w2.step(STEP_SECONDS, tm + BARREL_RESPAWN_MS + 1000);
    assert.equal(w2.worldObjects.has(bm.id), true, 'после отключения последнего зрителя бочка сразу появляется');
});

test('Респавн объектов (бочки, бак, сегмент стены): ждут пока видны игроком (экран + запас), появляются сразу вне поля зрения', () => {
    const world = makeCleanWorld(7);
    const px = 1500;
    const py = 3000;
    const hw = 1280;
    const hh = 720;
    const bIn = world.spawnObject('barrel', px + 1000, py); // distance 1000 > 800, but inside screen
    const bMargin = world.spawnObject(
        'barrel',
        px + hw + BARREL_RADIUS + SPAWN_UNSEEN_MARGIN_PX - 4, // beyond screen edge but inside margin
        py - 500
    );
    const tank = world.spawnObject('oilTank', px + 1000, py + 400); // tank without the 800 rule also waits until off-screen
    const wall = world.spawnObject('thinWall', px + 1000, py - 400, 0, 0);
    const objs = [bIn, bMargin, tank, wall];

    const t0 = 10_000;
    for (const o of objs) {
        world.removeWorldObjectNow(o);
        world.respawning.set(o.template.id, { template: { ...o.template }, respawnAtMs: t0 + o.template.respawnMs });
    }

    const watcher = placePlayer(world, 'watcher', px, py);
    world.applyInput(
        watcher,
        baseInput({ seq: 1, viewRadius: DEFAULT_VIEW_RADIUS, viewHalfWidth: hw, viewHalfHeight: hh })
    );
    assert.equal(watcher.viewHalfWidth, hw);
    assert.equal(watcher.viewHalfHeight, hh);

    const dueAll = t0 + OIL_TANK_RESPAWN_MS;
    world.step(STEP_SECONDS, dueAll);
    for (const o of objs) {
        assert.equal(world.worldObjects.has(o.id), false, `${o.type} ${o.id} не появился, пока его видит игрок`);
        assert.equal(world.respawning.get(o.id)?.respawnAtMs, dueAll + 1000, `${o.type} отложен ровно на +1000 мс`);
    }

    // The check runs only on schedule (+1000 ms), not every tick; nothing changes at +500 ms.
    world.step(STEP_SECONDS, dueAll + 500);
    assert.equal(world.worldObjects.has(bIn.id), false);
    assert.equal(world.respawning.get(bIn.id)?.respawnAtMs, dueAll + 1000);

    // The viewer moves to the lower left edge: none of the 4 points is inside the clamped screen plus margin.
    Matter.Body.setPosition(watcher.body, { x: 200, y: 5900 });
    Matter.Body.setVelocity(watcher.body, { x: 0, y: 0 });
    world.step(STEP_SECONDS, dueAll + 1000);

    for (const o of objs) {
        const back = world.worldObjects.get(o.id);
        assert.ok(back !== undefined, `${o.type} ${o.id} появился на ближайшей проверке после того, как стал невидим`);
        assert.equal(back.id, o.id);
        assert.equal(
            back.health,
            o.template.type === 'barrel' ? BARREL_HP : o.template.type === 'oilTank' ? OIL_TANK_HP : THIN_WALL_HP
        );
        assert.ok(Math.hypot(back.body.position.x - o.template.x, back.body.position.y - o.template.y) < 1e-6);
    }
    assert.equal(world.respawning.size, 0);
});

test('Респавн сегмента стены после задержки невидимостью: не блокируется стоящим вплотную соседним сегментом, реальное пересечение держит', () => {
    const world = makeCleanWorld(7);
    const s0 = world.spawnObject('thinWall', 2000, 2000, 0, 0);
    const s1 = world.spawnObject('thinWall', 2000 + 32, 2000, 0, 1);
    const t0 = 10_000;

    // Neighbor s0 remains intact (one wall section was destroyed); s1 is destroyed and awaiting respawn.
    world.removeWorldObjectNow(s1);
    world.respawning.set(s1.template.id, { template: { ...s1.template }, respawnAtMs: t0 + THIN_WALL_RESPAWN_MS });
    const watcher = placePlayer(world, 'seg-watcher', 2032, 2500);
    world.applyInput(
        watcher,
        baseInput({ seq: 1, viewRadius: DEFAULT_VIEW_RADIUS, viewHalfWidth: 1280, viewHalfHeight: 100 })
    );

    world.step(STEP_SECONDS, t0 + THIN_WALL_RESPAWN_MS);
    assert.equal(world.worldObjects.has(s1.id), false, 'пока сегмент виден игроку — не возрождается');

    // The viewer has left and the segment is off-screen, but neighbor s0 touches it (32 px spacing and size): it must respawn.
    Matter.Body.setPosition(watcher.body, { x: 5200, y: 5200 });
    Matter.Body.setVelocity(watcher.body, { x: 0, y: 0 });
    world.step(STEP_SECONDS, t0 + THIN_WALL_RESPAWN_MS + 1000);
    const back = world.worldObjects.get(s1.id);
    assert.ok(back !== undefined, 'отложенный сегмент встаёт рядом с уже стоящим соседом, а не ждёт его разрушения');
    assert.equal(world.respawning.size, 0);
    assert.ok(Math.hypot(back.body.position.x - 2032, back.body.position.y - 2000) < 1e-6);
    assert.ok(world.worldObjects.has(s0.id));

    // Control: overlap with a body (a barrel at the template point) still blocks respawn.
    const world2 = makeCleanWorld(7);
    const wSeg = world2.spawnObject('thinWall', 2000, 2000, 0, 0);
    const blocker = world2.spawnObject('barrel', 2025, 2000);
    world2.removeWorldObjectNow(wSeg);
    world2.respawning.set(wSeg.template.id, { template: { ...wSeg.template }, respawnAtMs: t0 + THIN_WALL_RESPAWN_MS });
    world2.step(STEP_SECONDS, t0 + THIN_WALL_RESPAWN_MS);
    assert.equal(world2.worldObjects.has(wSeg.id), false, 'реальное пересечение с бочкой на точке сегмента блокирует');
    world2.removeWorldObjectNow(blocker);
    world2.step(STEP_SECONDS, t0 + THIN_WALL_RESPAWN_MS + 1000);
    assert.equal(world2.worldObjects.has(wSeg.id), true, 'после ухода бочки сегмент появляется');
});

test('Кламп периметра объектов: сильный напор 60 px/тик и взрыв не выталкивают ящики/бочки сквозь стены и срезы', () => {
    const world = makeCleanWorld(7);
    const walls = borderWallShapes(world.worldSize);
    const wSize = world.worldSize;
    const boxHalfDiag = BOX_SIZE * Math.SQRT2 * 0.5;
    // Four independent areas: left wall, right wall, upper-left cut and upper-right cut.
    const specs: Array<{ type: 'barrel' | 'box'; x: number; y: number; angle: number; nx: number; ny: number }> = [
        { type: 'barrel', x: WALL_THICKNESS + BARREL_RADIUS + 4, y: 3000, angle: 0, nx: -1, ny: 0 },
        { type: 'box', x: wSize - WALL_THICKNESS - boxHalfDiag - 4, y: 3300, angle: Math.PI / 4, nx: 1, ny: 0 },
        { type: 'barrel', x: 0, y: 0, angle: 0, nx: 0, ny: 0 },
        { type: 'box', x: 0, y: 0, angle: 0, nx: 0, ny: 0 }
    ];
    for (const [idx, cutId] of ['border-cut-0', 'border-cut-1'].entries()) {
        const cut = walls.find((w) => w.id === cutId)!;
        const cnx = Math.sin(cut.angle);
        const cny = -Math.cos(cut.angle);
        const reach = (idx === 0 ? BARREL_RADIUS : boxHalfDiag) + 4;
        specs[2 + idx] = {
            type: idx === 0 ? 'barrel' : 'box',
            x: cut.x + cnx * (cut.halfH + reach),
            y: cut.y + cny * (cut.halfH + reach),
            angle: idx === 0 ? 0 : Math.PI / 4,
            nx: -cnx,
            ny: -cny
        };
    }

    const targets = specs.map((s) => {
        const obj = world.spawnObject(s.type, s.x, s.y, s.angle);
        return { id: obj.id, outX: s.nx, outY: s.ny };
    });
    // Initial check: all target objects are inside the arena before the explosions.
    assertObjectsInsideBorderWalls(world, 'init');

    // Place a detonator 620 px inward from each target (0 damage, but a real impulse pushes it into the wall/cut).
    const t0 = 50_000;
    for (const s of specs) {
        const det = world.spawnObject('barrel', s.x - s.nx * 620, s.y - s.ny * 620);
        world.queueExplosion(det.id, t0 + DT_MS);
    }

    // Check for perimeter intersections every tick, and add velocity toward the wall again every 5 ticks.
    for (let i = 1; i <= 150; i++) {
        if (i % 5 === 0) {
            for (const t of targets) {
                const obj = world.worldObjects.get(t.id)!;
                Matter.Body.setVelocity(obj.body, { x: t.outX * 60, y: t.outY * 60 });
            }
        }
        world.step(STEP_SECONDS, t0 + i * DT_MS);
        for (const t of targets) {
            assert.equal(world.worldObjects.get(t.id)?.inWorld, true, `целевой ${t.id} не разрушен взрывом детонатора`);
        }
        assertObjectsInsideBorderWalls(world, `тик ${i}`);
    }
});

test('Цепной подрыв всех 16 бочек на реальной карте не выталкивает ни один box/barrel/oilTank за периметр и срезы', () => {
    const world = new World({ seed: 11, mapSeed: 42 });
    const t0 = 10_000;
    let barrels = 0;
    for (const obj of world.worldObjects.values()) {
        if (obj.type === 'barrel') {
            world.queueExplosion(obj.id, t0);
            barrels += 1;
        }
    }
    assert.equal(barrels, 16);
    for (let i = 1; i <= 240; i++) {
        world.step(STEP_SECONDS, t0 + i * DT_MS);
        assertObjectsInsideBorderWalls(world, `chain тик ${i}`);
    }
});
