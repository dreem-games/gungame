import assert from 'node:assert/strict';
import test from 'node:test';

import Matter from 'matter-js';

import type { World, WorldObject } from '../../../server/World.ts';
import {
    BARREL_LOCAL_X,
    BARREL_LOCAL_Y,
    BARREL_RADIUS,
    BOX_HALF,
    BULLET_RADIUS,
    MUZZLE_IGNORE_RADIUS,
    OIL_TANK_HP,
    OIL_TANK_RADIUS,
    PLAYER_RADIUS,
    STEP_SECONDS,
    THIN_WALL_HP
} from '../../../shared/constants.ts';
import {
    bulletSpawnPoint,
    colliderFromState,
    collidersOverlap,
    makeBoxShape,
    makeCircleShape,
    muzzlePosition,
    segmentBoxT,
    segmentCircleT
} from '../../../shared/geometry.ts';

import {
    baseInput,
    bodyInEngine,
    countBodyInEngine,
    injectBullet,
    makeCleanWorld,
    placePlayer
} from './worldTestUtils.ts';

const DT_MS = 1000 * STEP_SECONDS;

function ensureWallAlive(world: World, wall: WorldObject): void {
    if (!wall.inWorld) {
        Matter.Composite.add(world.engine.world, wall.body);
        wall.inWorld = true;
    }
    world.worldObjects.set(wall.id, wall);
    world.respawning.delete(wall.id);
    wall.health = THIN_WALL_HP;
}

test('Туннель стены 32×32 на 3600 px/s (60px/тик): 620 фазовых сдвигов — 0 пролётов без урона (реальный World.step, rifle)', () => {
    const world = makeCleanWorld(7);
    const shooter = placePlayer(world, 'shooter', 1500, 3000);
    const wall = world.spawnObject('thinWall', 2000, 3000, 0);
    const muzzle = muzzlePosition(shooter.body.position.x, shooter.body.position.y, 0);

    let phases = 0;
    let destroyedByDamage = 0;
    let silentCrossings = 0;
    let clock = 10_000;

    for (let i = 0; i < 620; i++) {
        world.projectiles.clear();
        world.drainEvents();
        ensureWallAlive(world, wall);

        // The phase offset covers a full 32px wall-thickness period over 620 steps, plus a small offset along the face.
        const wallDist = 250 + (i * 32) / 620;
        const lateral = ((i % 16) - 8) * 1.5;
        Matter.Body.setPosition(wall.body, { x: muzzle.x + wallDist, y: muzzle.y + lateral });
        Matter.Body.setAngle(wall.body, 0);

        // Fire a real rifle (3600 px/s, spreadRad 0.01) from the muzzle.
        shooter.selectedWeapon = 'rifle';
        shooter.ammoByWeapon.rifle = 5;
        shooter.reloadUntilMs = 0;
        shooter.nextFireAtMs = 0;
        shooter.switchUntilMs = 0;
        const shotsBefore = world.shotsFired;
        world.applyInput(shooter, baseInput({ seq: i * 2 + 1, trigger: true, aimAngle: 0 }));
        clock += DT_MS;
        world.step(STEP_SECONDS, clock);
        world.applyInput(shooter, baseInput({ seq: i * 2 + 2, trigger: false, aimAngle: 0 }));
        assert.equal(world.shotsFired, shotsBefore + 1, 'в каждой фазе винтовка произвела ровно один выстрел');

        const wallCenterX = muzzle.x + wallDist;
        for (let t = 0; t < 20; t++) {
            for (const b of world.projectiles.values()) {
                if (b.x > wallCenterX + 16 && world.worldObjects.has(wall.id) && wall.health === THIN_WALL_HP) {
                    silentCrossings++;
                }
            }
            clock += DT_MS;
            world.step(STEP_SECONDS, clock);
            if (world.projectiles.size === 0) break;
        }

        const survived = world.worldObjects.get(wall.id);
        if (!survived) destroyedByDamage++;
        else if (survived.health < THIN_WALL_HP) {
            // A damaged wall must not be silently bypassed either.
            for (const b of world.projectiles.values()) {
                if (b.x > wallCenterX + 16) silentCrossings++;
            }
        }
        phases++;
    }

    assert.equal(phases, 620);
    assert.equal(silentCrossings, 0, '0 снарядов прошло за живую недобитую стену');
    assert.equal(destroyedByDamage, 620, 'каждая из 620 фаз нанесла урон и пробила 30 HP сегмент винтовкой');
});

test('Туннель на AR (1800 px/s, 30px/тик, непробивающая): 620 фаз — каждая пуля останавливается на стене и бьёт её 1 раз', () => {
    const world = makeCleanWorld(11);
    const wall = world.spawnObject('thinWall', 3000, 3000, 0);
    const startX = 2500;
    const startY = 3036;

    let arPhases = 0;
    let clock = 50_000;
    for (let i = 0; i < 620; i++) {
        world.projectiles.clear();
        ensureWallAlive(world, wall);
        const wallX = 2700 + (i * 32) / 620;
        Matter.Body.setPosition(wall.body, { x: wallX, y: startY });
        Matter.Body.setAngle(wall.body, 0);

        const b = injectBullet(world, {
            x: startX,
            y: startY,
            dirX: 1,
            dirY: 0,
            speedPxPerSec: 1800,
            damage: 10,
            piercing: false,
            weaponId: 'assaultRifle'
        });
        const id = b.id;
        for (let t = 0; t < 12 && world.projectiles.has(id); t++) {
            clock += DT_MS;
            world.step(STEP_SECONDS, clock);
            assert.equal(
                world.projectiles.has(id) && world.projectiles.get(id)!.x > wallX + 16,
                false,
                `AR снаряд прошёл сквозь живую стену на фазе ${i}`
            );
        }
        assert.equal(world.projectiles.has(id), false, 'непробивающая пуля погасла на стене');
        assert.equal(world.worldObjects.get(wall.id)?.health, THIN_WALL_HP - 10, 'стена получила ровно 10 урона');
        arPhases++;
    }
    assert.equal(arPhases, 620);

    // Pure slab geometry: 600 offsets of a 60px segment relative to a 32px wall never miss the intersection.
    let geomPhases = 0;
    for (let i = 0; i < 600; i++) {
        const shift = (i * 32) / 600;
        const wallX = 3000 + shift;
        const t = segmentBoxT(3000 - 60, 3000, 3000 + 59 * 60, 3000, wallX, 3000, 16, 16, BULLET_RADIUS, 0);
        assert.ok(t !== null && t >= 0 && t <= 1);
        geomPhases++;
    }
    assert.equal(geomPhases, 600);
});

test('Пробитие и гашение: AR останавливается на первой стене (реальный выстрел), rifle пробивает стену и бьёт цель за ней', () => {
    // Real AR shot (damage 10, piercing false).
    const w1 = makeCleanWorld(7);
    const p1 = placePlayer(w1, 'shooter', 3000, 3000);
    p1.selectedWeapon = 'assaultRifle';
    p1.ammoByWeapon.assaultRifle = 24;
    const m1 = muzzlePosition(3000, 3000, 0);
    const wall1 = w1.spawnObject('thinWall', m1.x + 200, m1.y, 0);
    const target1 = placePlayer(w1, 'target', m1.x + 400, m1.y);
    w1.applyInput(p1, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
    w1.step(STEP_SECONDS, 100);
    w1.applyInput(p1, baseInput({ seq: 2, trigger: false, aimAngle: 0 }));
    for (let i = 1; i <= 20; i++) w1.step(STEP_SECONDS, 100 + i * DT_MS);
    assert.equal(w1.worldObjects.get(wall1.id)?.health, 20, 'AR снял 10 HP со стены и остановился');
    assert.equal(target1.hp, 100, 'цель за целой стеной не получила урона от AR');

    // A real rifle shot (piercing true) passes through the wooden segment and stops at the player behind it.
    const w2 = makeCleanWorld(7);
    const p2 = placePlayer(w2, 'shooter', 3000, 3000);
    const m2 = muzzlePosition(3000, 3000, 0);
    const wall2 = w2.spawnObject('thinWall', m2.x + 150, m2.y, 0);
    const target2 = placePlayer(w2, 'target', m2.x + 400, m2.y);
    w2.applyInput(p2, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
    w2.step(STEP_SECONDS, 100);
    w2.applyInput(p2, baseInput({ seq: 2, trigger: false, aimAngle: 0 }));
    for (let i = 1; i <= 20; i++) w2.step(STEP_SECONDS, 100 + i * DT_MS);
    assert.equal(w2.worldObjects.has(wall2.id), false, '55 урона винтовки разрушает 30 HP сегмент');
    assert.equal(
        target2.hp,
        45,
        'винтовка пробила стену и нанесла ровно 55 урона игроку за ней (пуля погасла на игроке)'
    );

    // A piercing bullet passes through a wall THAT SURVIVES: both wall and player behind it take 10 damage.
    const w3 = makeCleanWorld(7);
    placePlayer(w3, 'shooter', 2000, 2000);
    const wall3 = w3.spawnObject('thinWall', 3000, 3036, 0);
    const target3 = placePlayer(w3, 'target', 3300, 3036);
    injectBullet(w3, {
        x: 2900,
        y: 3036,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 3600,
        damage: 10,
        piercing: true
    });
    for (let i = 1; i <= 10; i++) w3.step(STEP_SECONDS, i * DT_MS);
    assert.equal(w3.worldObjects.get(wall3.id)?.health, 20, 'уцелевший сегмент стены повреждён ровно один раз');
    assert.equal(target3.hp, 90, 'пробив пулю стену, снаряд продолжил полёт и попал в игрока, остановившись на нём');
});

test('hitIds: медленная пробивающая пуля внутри стены несколько тиков сносит HP стены только ОДИН раз', () => {
    const world = makeCleanWorld(7);
    const wall = world.spawnObject('thinWall', 3000, 3000, 0);
    const b = injectBullet(world, {
        x: 2990,
        y: 3000,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 60, // 1 px per tick: projectile remains inside the intersection on subsequent steps
        damage: 10,
        piercing: true,
        weaponId: 'rifle'
    });

    for (let i = 1; i <= 5; i++) world.step(STEP_SECONDS, i * DT_MS);
    assert.equal(b.hitIds.has(wall.id), true);
    assert.equal(world.projectiles.has(b.id), true, 'медленная пробивающая пуля не остановлена стеной');
    assert.equal(
        world.worldObjects.get(wall.id)?.health,
        20,
        'за 5 тиков внутри стены HP снято один раз (30→20), а не 5 раз'
    );

    // Two walls in the path: a piercing bullet hits each once; a non-piercing bullet stops at the first.
    const w2 = makeCleanWorld(7);
    const wallA = w2.spawnObject('thinWall', 3000, 3000, 0);
    const wallB = w2.spawnObject('thinWall', 3100, 3000, 0);
    injectBullet(w2, { x: 2900, y: 3000, dirX: 1, dirY: 0, speedPxPerSec: 1800, damage: 10, piercing: false });
    for (let i = 1; i <= 10; i++) w2.step(STEP_SECONDS, i * DT_MS);
    assert.equal(w2.worldObjects.get(wallA.id)?.health, 20);
    assert.equal(w2.worldObjects.get(wallB.id)?.health, 30, 'непробивающая не дошла до второй стены');
    assert.equal(w2.projectiles.size, 0);

    const w3 = makeCleanWorld(7);
    const wallC = w3.spawnObject('thinWall', 3000, 3000, 0);
    const wallD = w3.spawnObject('thinWall', 3100, 3000, 0);
    injectBullet(w3, { x: 2900, y: 3000, dirX: 1, dirY: 0, speedPxPerSec: 1800, damage: 10, piercing: true });
    for (let i = 1; i <= 10; i++) w3.step(STEP_SECONDS, i * DT_MS);
    assert.equal(w3.worldObjects.get(wallC.id)?.health, 20);
    assert.equal(w3.worldObjects.get(wallD.id)?.health, 20, 'пробивающая прошла обе стены, задев каждую по разу');
    assert.equal(w3.projectiles.size, 1, 'пробив обе стены, пуля продолжила полёт');
});

test('box (128×128) неразрушим и останавливает ЛЮБУЮ пулю (и rifle piercing, и AR): игрок за ящиком цел', () => {
    for (const weaponId of ['rifle', 'assaultRifle'] as const) {
        const world = makeCleanWorld(7);
        const shooter = placePlayer(world, 'shooter', 3000, 3000); // muzzle y = 3036
        const box = world.spawnObject('box', 3500, 3036, 0);
        const target = placePlayer(world, 'target', 3800, 3036);

        shooter.selectedWeapon = weaponId;
        world.applyInput(shooter, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
        world.step(STEP_SECONDS, 100);
        world.applyInput(shooter, baseInput({ seq: 2, trigger: false, aimAngle: 0 }));
        for (let i = 1; i <= 20; i++) world.step(STEP_SECONDS, 100 + i * DT_MS);

        assert.equal(box.health, Infinity, 'box получает бесконечное HP и никогда не разрушается');
        assert.equal(world.worldObjects.has(box.id), true);
        assert.equal(target.hp, 100, `игрок за ящиком цел при стрельбе из ${weaponId}`);
        assert.equal(world.drainEvents().filter((e) => e.type === 'playerDamaged').length, 0);
        assert.equal(world.projectiles.size, 0, 'все пули остановлены ящиком, ни одна не долетела дальше');
    }
});

test('barrel детонирует от ОДНОГО попадания любого оружия и гасит пулю (не летит сквозь взорванную бочку)', () => {
    for (const weaponId of ['rifle', 'assaultRifle', 'shotgun'] as const) {
        const world = makeCleanWorld(7);
        const barrel = world.spawnObject('barrel', 3500, 3036, 0);
        assert.equal(barrel.health, 50);
        // The player stands behind the barrel, 520 from its center: OUTSIDE the 500 blast damage radius but in the line of fire.
        const target = placePlayer(world, 'behind', 3500 + 520, 3036);

        injectBullet(world, {
            x: 3170,
            y: 3036,
            dirX: 1,
            dirY: 0,
            speedPxPerSec: 3600,
            damage: weaponId === 'rifle' ? 55 : weaponId === 'assaultRifle' ? 10 : 5,
            piercing: weaponId === 'rifle', // even a piercing rifle stops at the barrel!
            weaponId
        });

        let explodedTick = -1;
        for (let t = 0; t < 20; t++) {
            world.step(STEP_SECONDS, 100 + t * DT_MS);
            if (!world.worldObjects.has(barrel.id) && explodedTick === -1) {
                explodedTick = t;
                // On the detonation tick the bullet has already stopped at the barrel and does not continue.
                assert.equal(world.projectiles.size, 0, `пуля прошла дальше бочки (${weaponId})`);
            }
        }
        assert.ok(explodedTick >= 0, `бочка не детонировала от 1 попадания ${weaponId}`);
        assert.equal(target.hp, 100, 'за взорванной бочкой (вне радиуса взрыва) цель не получила урона от пули');
        const events = world.drainEvents();
        assert.equal(events.filter((e) => e.type === 'playerDamaged').length, 0);
        assert.equal(
            events.filter((e) => e.type === 'explosion' && e.id === barrel.id).length,
            1,
            'бочка взорвалась ровно один раз с событием explosion'
        );
    }

    // Separately check the explosion event and single detonation effect from a real shotgun volley into a barrel.
    const world = makeCleanWorld(7);
    const shooter = placePlayer(world, 'shooter', 3000, 3000);
    const mShot = muzzlePosition(3000, 3000, 0);
    const barrel = world.spawnObject('barrel', mShot.x + 130, mShot.y, 0);
    shooter.selectedWeapon = 'shotgun';
    shooter.ammoByWeapon.shotgun = 1;
    world.applyInput(shooter, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
    world.step(STEP_SECONDS, 100);
    world.applyInput(shooter, baseInput({ seq: 2, trigger: false, aimAngle: 0 }));
    for (let i = 1; i <= 5; i++) world.step(STEP_SECONDS, 100 + i * DT_MS);
    assert.equal(world.worldObjects.has(barrel.id), false, 'одиночная дробь из 32 попавших взрывает бочку');
    const expEvents = world.drainEvents().filter((e) => e.type === 'explosion' && e.id === barrel.id);
    assert.equal(expEvents.length, 1, 'бочка взрывается ровно один раз даже при попадании множества дробей в один тик');
});

test('oilTank: радиус столкновения 102.4, офсет 85 попадает и гасит пулю (даже rifle), офсет 130 промахивается', () => {
    assert.equal(OIL_TANK_RADIUS, 102.4);

    // Offset 85 < 102.4: hit.
    {
        const world = makeCleanWorld(7);
        const tank = world.spawnObject('oilTank', 3500, 3036 + 85);
        assert.ok(Math.abs((tank.body.circleRadius ?? 0) - 102.4) < 1e-6);
        const cs = colliderFromState({ id: tank.id, type: 'oilTank', x: 3500, y: 3121, rotation: 0 });
        assert.equal(cs?.r, 102.4);

        const behind = placePlayer(world, 'behind', 3800, 3036); // on the line of fire behind the tank
        injectBullet(world, { x: 3170, y: 3036, dirX: 1, dirY: 0, speedPxPerSec: 3600, damage: 55, piercing: true });
        for (let i = 1; i <= 15; i++) world.step(STEP_SECONDS, i * DT_MS);

        assert.equal(tank.health, OIL_TANK_HP - 55, 'танк получил damage пули и остановил её');
        assert.equal(world.projectiles.size, 0, 'пуля погасла на танке даже при piercing=true');
        assert.equal(behind.hp, 100, 'игрок за танком не пострадал');
    }

    // Offset 130 > 102.4 + BULLET_RADIUS (106.4): miss.
    {
        const world = makeCleanWorld(7);
        const tank = world.spawnObject('oilTank', 3500, 3036 + 130);
        const b = injectBullet(world, {
            x: 3170,
            y: 3036,
            dirX: 1,
            dirY: 0,
            speedPxPerSec: 3600,
            damage: 55,
            piercing: false
        });
        for (let i = 1; i <= 10; i++) world.step(STEP_SECONDS, i * DT_MS);
        assert.equal(tank.health, OIL_TANK_HP, 'мимо танка на дистанции 130 пуля не наносит урона');
        assert.ok(world.projectiles.get(b.id) !== undefined);
        assert.ok(world.projectiles.get(b.id)!.x > 3500 + OIL_TANK_RADIUS, 'пуля пролетела мимо танка вперёд');
    }

    // Several bullets kill the tank in one tick: rupture is scheduled and executed ONCE (exactly 9 puddles).
    {
        const world = makeCleanWorld(7);
        const tank = world.spawnObject('oilTank', 3500, 3000);
        for (let k = 0; k < 5; k++) {
            injectBullet(world, {
                x: 3380,
                y: 2960 + k * 20,
                dirX: 1,
                dirY: 0,
                speedPxPerSec: 3600,
                damage: 55,
                piercing: true,
                id: `kill-tank-${k}`
            });
        }
        world.step(STEP_SECONDS, 1000);
        assert.equal(world.worldObjects.has(tank.id), false);
        assert.equal(world.puddles.size, 9, '5 смертельных пуль в один тик создают ровно 9 луж, а не 45');
        assert.equal(world.respawning.get(tank.id)?.template.id, tank.id);
        assert.equal(world.respawning.size, 1);
        const ruptureEvents = world.drainEvents().filter((e) => e.type === 'explosion' && e.kind === 'oilTank');
        assert.equal(ruptureEvents.length, 1, 'событие разрыва танка эмитится ровно один раз');
    }
});

test('Навстречу дэшеру (3000 px/s, 50px/тик): 200 фаз на сближении для rifle и AR — 0 пропусков пересечений', () => {
    for (const weaponId of ['rifle', 'assaultRifle'] as const) {
        const world = makeCleanWorld(5);
        const N = 200;
        const period = (weaponId === 'rifle' ? 3600 : 1800) / 60 + 50;
        let intersectedTrials = 0;
        let hpDropTrials = 0;
        let tunnelMisses = 0;
        let sweptOnlyTicks = 0;

        for (let i = 0; i < N; i++) {
            const shooter = placePlayer(world, `s${i}`, 2000, 3000);
            shooter.selectedWeapon = weaponId;
            const mX = shooter.body.position.x + BARREL_LOCAL_X;
            const mY = shooter.body.position.y + BARREL_LOCAL_Y;
            const startDist = 700 + (i * period) / N; // 200 evenly spaced phases across the relative-step period
            const target = placePlayer(world, `t${i}`, mX + startDist, mY);

            let now = 100_000 + i * 50_000;
            world.applyInput(
                target,
                baseInput({
                    seq: 1,
                    moveX: -1,
                    moveY: 0,
                    aimAngle: Math.PI,
                    running: false,
                    trigger: false,
                    dash: true
                })
            );
            world.applyInput(
                shooter,
                baseInput({ seq: 1, moveX: 0, moveY: 0, aimAngle: 0, running: false, trigger: true })
            );

            let sawIntersect = false;
            let sawHit = false;
            for (let t = 0; t < 40; t++) {
                now += DT_MS;
                const hpBefore = target.hp;
                const txPrev = target.body.position.x;
                const tyPrev = target.body.position.y;
                const bulletsBefore = [...world.projectiles.values()].map((b) => ({
                    x: b.x,
                    y: b.y,
                    dirX: b.dirX,
                    dirY: b.dirY,
                    speedPxPerSec: b.speedPxPerSec
                }));
                world.step(STEP_SECONDS, now);
                const txNext = target.body.position.x;
                const tyNext = target.body.position.y;

                if (target.hp < hpBefore) sawHit = true;
                for (const b of bulletsBefore) {
                    // Compare relative movement: (bulletPrev - targetPrev) -> (bulletNext - targetNext).
                    const x0 = b.x - txPrev;
                    const y0 = b.y - tyPrev;
                    const bnx = b.x + b.dirX * b.speedPxPerSec * STEP_SECONDS;
                    const bny = b.y + b.dirY * b.speedPxPerSec * STEP_SECONDS;
                    const x1 = bnx - txNext;
                    const y1 = bny - tyNext;
                    const r = PLAYER_RADIUS + BULLET_RADIUS;
                    const relT = segmentCircleT(x0, y0, x1, y1, 0, 0, r);
                    if (relT !== null) {
                        sawIntersect = true;
                        if (Math.hypot(x0, y0) > r && Math.hypot(x1, y1) > r) sweptOnlyTicks++;
                        if (!(target.hp < hpBefore)) tunnelMisses++;
                    }
                }
                if (sawHit) break;
            }
            if (sawIntersect) intersectedTrials++;
            if (sawHit) hpDropTrials++;
            world.removePlayer(shooter);
            world.removePlayer(target);
            world.projectiles.clear();
            world.drainEvents();
        }

        assert.equal(intersectedTrials, N, `${weaponId}: все 200 фаз дают геометрическое пересечение за тик`);
        assert.equal(hpDropTrials, N, `${weaponId}: все 200 фаз нанесли урон цели`);
        assert.equal(tunnelMisses, 0, `${weaponId}: 0 пропусков при пересечении отрезков`);
        assert.ok(
            sweptOnlyTicks > 0,
            'тест реально проверяет swept-пересечение (обе концевые точки отрезка снаружи радиуса)'
        );
    }
});

test('ttlSec уменьшается ровно на dtSeconds и пуля удаляется по ttlSec <= 0 независимо от nowMs; тела удаляются из engine.world', () => {
    const world = makeCleanWorld(7);
    const b = injectBullet(world, {
        x: 3000,
        y: 3000,
        dirX: 0,
        dirY: -1,
        speedPxPerSec: 1000,
        ttlSec: 0.035
    });

    // Pass tiny nowMs increments (+0.01 ms) to prove TTL is independent of nowMs/Date.now clocks.
    let now = 500;
    for (let i = 1; i <= 3; i++) {
        now += 0.01;
        world.step(0.01, now);
    }
    assert.ok(world.projectiles.has(b.id), 'после 3 шагов по 0.01с ttlSec=0.005 > 0 — пуля ещё живёт');
    assert.ok(Math.abs(b.ttlSec - 0.005) < 1e-12, `ttlSec=${b.ttlSec}`);
    assert.ok(Math.abs(b.y - (3000 - 3 * 10)) < 1e-9, 'дистанция за шаг равна speed * dtSeconds');

    now += 0.01;
    world.step(0.01, now);
    assert.equal(world.projectiles.has(b.id), false, 'на 4-м шаге ttlSec < 0 — пуля удалена');

    // Player death removes the body from the physics world; the removed target receives no further hits.
    const target = placePlayer(world, 'victim', 3000, 2500);
    const bodyId = target.body.id;
    world.damagePlayer(target, 100, now);
    assert.equal(target.isDead, true);
    assert.equal(target.inWorld, false);
    assert.equal(countBodyInEngine(world, target.body), 0);
    assert.equal(bodyInEngine(world, target.body), false);
    assert.equal(
        Matter.Composite.allBodies(world.engine.world).some((body) => body.id === bodyId),
        false
    );
    world.drainEvents();

    // A bullet passing through a dead player's location neither damages the corpse nor emits playerDamaged.
    injectBullet(world, { x: 2900, y: 2500, dirX: 1, dirY: 0, speedPxPerSec: 1800, damage: 50 });
    for (let i = 0; i < 10; i++) {
        now += DT_MS;
        world.step(STEP_SECONDS, now);
    }
    assert.equal(world.drainEvents().filter((e) => e.type === 'playerDamaged').length, 0);
    assert.equal(target.hp, 0);

    // A destroyed object disappears from engine.world and activeObjects exactly once.
    const box = world.spawnObject('box', 3200, 2500);
    const boxBody = box.body;
    assert.equal(bodyInEngine(world, boxBody), true);
    world.removeWorldObjectNow(box);
    assert.equal(bodyInEngine(world, boxBody), false);
    assert.equal(world.activeObjects.has(box.id), false);
    world.removeWorldObjectNow(box.id); // repeated removal is a safe no-op
    assert.equal(bodyInEngine(world, boxBody), false);
});

const runScenario = (reverseMapOrder: boolean) => {
    const world = makeCleanWorld(77);
    // Create objects in the same order (same template IDs), but change Map iteration order in the second world.
    const b1 = world.spawnObject('barrel', 3500, 3036, 0);
    world.spawnObject('barrel', 3512, 3036, 0); // partially overlaps trajectory: nearest t matters
    world.spawnObject('thinWall', 3450, 3036, 0);
    const target = placePlayer(world, 'target', 4150, 3036);
    const shooter = placePlayer(world, 'shooter', 3000, 3000);

    if (reverseMapOrder) {
        const reversedEntries = [...world.worldObjects.entries()].toReversed();
        world.worldObjects.clear();
        for (const entry of reversedEntries) world.worldObjects.set(entry[0], entry[1]);
    }

    world.applyInput(shooter, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
    for (let tick = 1; tick <= 40; tick++) {
        world.step(STEP_SECONDS, tick * DT_MS);
    }
    assert.ok(b1 !== undefined);
    const objects = world.buildObjectStates().toSorted((a, b) => a.id.localeCompare(b.id));
    return {
        events: world.drainEvents(),
        objects,
        targetHp: target.hp,
        targetX: Math.round(target.body.position.x * 1000) / 1000,
        shotsFired: world.shotsFired
    };
};

test('Порядок попаданий по t детерминирован: разный порядок ключей в Map даёт побитово тот же исход', () => {
    const normal = runScenario(false);
    const reversed = runScenario(true);
    assert.deepEqual(reversed, normal);
});

test('Ближняя слепая зона P0-3/P0-5: сетка 30..1000 шаг 2px в 8 направлениях — ни один выстрел не проходит за первую преграду', () => {
    const world = makeCleanWorld(7);
    const p = placePlayer(world, 'shooter', 3000, 3000);
    let seq = 1;
    let clock = 20_000;

    const revive = (obj: typeof world.worldObjects extends Map<string, infer V> ? V : never, x: number, y: number) => {
        if (!obj.inWorld) {
            Matter.Composite.add(world.engine.world, obj.body);
            obj.inWorld = true;
        }
        world.worldObjects.set(obj.id, obj);
        world.respawning.delete(obj.id);
        obj.health = obj.type === 'box' ? Infinity : obj.type === 'barrel' ? 50 : 30;
        Matter.Body.setPosition(obj.body, { x, y });
        Matter.Body.setAngle(obj.body, 0);
        Matter.Body.setVelocity(obj.body, { x: 0, y: 0 });
        obj.body.force.x = 0;
        obj.body.force.y = 0;
    };

    // 1) A 32×32 thinWall ahead of the muzzle along M + d*dir: rifle reduces segment HP at all 3888 points,
    //    and spawn point S matches the muzzle and does not ignore the wall ahead of it.
    const wall = world.spawnObject('thinWall', 5000, 5000, 0);
    let twChecked = 0;
    for (let d = 30; d <= 1000; d += 2) {
        for (let k = 0; k < 8; k++) {
            const angle = (k * Math.PI * 2) / 8;
            const m = muzzlePosition(3000, 3000, angle);
            const wx = m.x + Math.cos(angle) * d;
            const wy = m.y + Math.sin(angle) * d;
            revive(wall, wx, wy);
            Matter.Body.setPosition(p.body, { x: 3000, y: 3000 });
            Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
            p.selectedWeapon = 'rifle';
            p.ammoByWeapon.rifle = 5;
            p.reloadUntilMs = 0;
            p.nextFireAtMs = 0;
            p.switchUntilMs = 0;

            const S = bulletSpawnPoint(3000, 3000, angle, world.nonPlayerObstacleShapes());
            assert.ok(Math.hypot(S.x - m.x, S.y - m.y) < 1e-6, `S не в дуле при d=${d}`);
            assert.equal(S.ignoreIds.has(wall.id), false, `Стена впереди дула попала в ignoreIds при d=${d}`);

            world.applyInput(
                p,
                baseInput({ seq: seq++, moveX: 0, moveY: 0, aimAngle: angle, running: false, trigger: true })
            );
            clock += DT_MS;
            world.step(STEP_SECONDS, clock);
            world.applyInput(
                p,
                baseInput({ seq: seq++, moveX: 0, moveY: 0, aimAngle: angle, running: false, trigger: false })
            );

            let damaged = false;
            for (let t = 0; t < 25; t++) {
                const cur = world.worldObjects.get(wall.id);
                if (!cur || cur.health < 30) {
                    damaged = true;
                    break;
                }
                if (world.projectiles.size === 0) break;
                clock += DT_MS;
                world.step(STEP_SECONDS, clock);
            }
            assert.equal(damaged, true, `thinWall не получил урон при d=${d}, angle=${angle}`);
            twChecked++;
            world.projectiles.clear();
        }
    }
    assert.equal(twChecked, 3888);

    // 2) box and barrel on the ray: objects on the trajectory that do not overlap the muzzle stop the bullet; overlapping or off-ray ones do not.
    for (const type of ['box', 'barrel'] as const) {
        const obj = world.spawnObject(type, 5000, 5000);
        let checked = 0;
        let overlappedCount = 0;
        for (let d = 30; d <= 1000; d += 2) {
            for (let k = 0; k < 8; k++) {
                const angle = (k * Math.PI * 2) / 8;
                const ux = Math.cos(angle);
                const uy = Math.sin(angle);
                const ox = 3000 + ux * d;
                const oy = 3000 + uy * d;
                // Flush scheduled chain explosions and respawn the shooter after damage/knockback from the previous blast.
                revive(obj, 5500, 5500);
                p.hp = 100;
                p.isDead = false;
                if (!p.inWorld) {
                    Matter.Composite.add(world.engine.world, p.body);
                    p.inWorld = true;
                }
                p.knockback = { x: 0, y: 0 };
                world.projectiles.clear();
                for (let f = 0; f < 8; f++) {
                    clock += DT_MS;
                    world.step(STEP_SECONDS, clock);
                }
                p.hp = 100;
                p.isDead = false;
                p.knockback = { x: 0, y: 0 };
                Matter.Body.setPosition(p.body, { x: 3000, y: 3000 });
                Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
                revive(obj, ox, oy);
                p.selectedWeapon = 'rifle';
                p.ammoByWeapon.rifle = 5;
                p.reloadUntilMs = 0;
                p.nextFireAtMs = 0;
                p.switchUntilMs = 0;

                const S = bulletSpawnPoint(3000, 3000, angle, world.nonPlayerObstacleShapes());
                const m = muzzlePosition(3000, 3000, angle);
                assert.ok(Math.hypot(S.x - m.x, S.y - m.y) < 1e-6, 'S должен быть в дуле');
                const rx = ox - S.x;
                const ry = oy - S.y;
                const mShape = makeCircleShape('muzzle', S.x, S.y, MUZZLE_IGNORE_RADIUS);
                const oShape =
                    type === 'box'
                        ? makeBoxShape(obj.id, ox, oy, BOX_HALF, BOX_HALF, 0)
                        : makeCircleShape(obj.id, ox, oy, BARREL_RADIUS);
                const overlapped = collidersOverlap(mShape, oShape);
                let tMax: number;
                if (type === 'barrel') {
                    const r = BARREL_RADIUS + BULLET_RADIUS;
                    const b = rx * ux + ry * uy;
                    const disc = b * b - (rx * rx + ry * ry - r * r);
                    tMax = disc >= 0 ? b + Math.sqrt(disc) : -Infinity;
                } else {
                    const h = BOX_HALF + BULLET_RADIUS;
                    let lo = -Infinity;
                    let hi = Infinity;
                    for (const [o, v] of [
                        [S.x - ox, ux],
                        [S.y - oy, uy]
                    ]) {
                        if (Math.abs(v) < 1e-12) {
                            if (Math.abs(o) > h) {
                                lo = Infinity;
                                hi = -Infinity;
                            }
                        } else {
                            let t1 = (-h - o) / v;
                            let t2 = (h - o) / v;
                            if (t1 > t2) [t1, t2] = [t2, t1];
                            lo = Math.max(lo, t1);
                            hi = Math.min(hi, t2);
                        }
                    }
                    tMax = hi;
                }
                assert.equal(
                    S.ignoreIds.has(obj.id),
                    overlapped,
                    `ignoreIds не совпадает с перекрытием дула: ${type} d=${d}`
                );

                const shotsBefore = world.shotsFired;
                world.applyInput(
                    p,
                    baseInput({ seq: seq++, moveX: 0, moveY: 0, aimAngle: angle, running: false, trigger: true })
                );
                clock += DT_MS;
                world.step(STEP_SECONDS, clock);
                assert.equal(world.shotsFired, shotsBefore + 1, `Выстрел не сработал при d=${d}, angle=${angle}`);
                world.applyInput(
                    p,
                    baseInput({ seq: seq++, moveX: 0, moveY: 0, aimAngle: angle, running: false, trigger: false })
                );

                const tracked = new Set([...world.projectiles.values()].map((b) => b.id));
                let passed = false;
                let bulletsGone = tracked.size === 0;
                for (let t = 0; t < 40 && !passed && !bulletsGone; t++) {
                    let alive = false;
                    for (const b of world.projectiles.values()) {
                        if (!tracked.has(b.id)) continue;
                        alive = true;
                        if ((b.x - S.x) * ux + (b.y - S.y) * uy > tMax + 10) passed = true;
                    }
                    if (!alive && !passed) bulletsGone = true;
                    if (passed || bulletsGone) break;
                    clock += DT_MS;
                    world.step(STEP_SECONDS, clock);
                }
                assert.equal(
                    bulletsGone,
                    !passed,
                    `${type} d=${d}, angle=${angle}: остаточные пули погашены iff пуля не прошла`
                );
                if (overlapped) {
                    overlappedCount++;
                    assert.equal(
                        passed,
                        true,
                        `${type} d=${d}, angle=${angle}: объект в ignoreIds, пуля обязана пройти`
                    );
                    assert.equal(obj.inWorld, true, `${type} d=${d}: объект в ignoreIds должен остаться в мире`);
                    assert.equal(
                        obj.health,
                        type === 'box' ? Infinity : 50,
                        `${type} d=${d}: объект в ignoreIds не должен получать урон`
                    );
                } else if (type === 'barrel') {
                    assert.equal(obj.inWorld, passed, `barrel d=${d}, angle=${angle}: бочка жива iff пуля прошла мимо`);
                }
                checked++;
                world.projectiles.clear();
            }
        }
        assert.equal(checked, 3888);
        assert.ok(overlappedCount > 100, `${type}: проверено перекрытий дула ${overlappedCount}`);
    }
});

test('Стрельба из-за укрытия: пули не гаснут о ближнюю грань, игнорируют преграду под дулом и бьют цель за ней', () => {
    for (const weaponId of ['rifle', 'assaultRifle'] as const) {
        // A) A box sits between shooter center and muzzle, but the muzzle is beyond its far face: S previously rolled back past the near face.
        const worldA = makeCleanWorld(7);
        const shooterA = placePlayer(worldA, 'shooter', 3000, 3000);
        const muzzleA = muzzlePosition(shooterA.body.position.x, shooterA.body.position.y, 0);
        // Box between shooter center and muzzle, far face 16 px behind the muzzle (muzzle beyond the box and outside muzzleIgnoreIds).
        const boxA = worldA.spawnObject('box', muzzleA.x - BOX_HALF - 16, muzzleA.y, 0);
        const targetA = placePlayer(worldA, 'target', 3500, muzzleA.y);

        shooterA.selectedWeapon = weaponId;
        worldA.applyInput(shooterA, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
        for (let i = 1; i <= 25; i++) worldA.step(STEP_SECONDS, 100 + i * DT_MS);
        assert.ok(targetA.hp < 100, `${weaponId}: цель за ящиком должна получить урон, hp=${targetA.hp}`);
        assert.equal(worldA.worldObjects.has(boxA.id), true);

        // B) The muzzle overlaps a box (firing over it): the bullet ignores the box and hits the target.
        const worldB = makeCleanWorld(7);
        const shooterB = placePlayer(worldB, 'shooter', 3000, 3000);
        const muzzleB = muzzlePosition(shooterB.body.position.x, shooterB.body.position.y, 0);
        const boxB = worldB.spawnObject('box', muzzleB.x + 10, muzzleB.y, 0); // muzzle overlaps the box
        const targetB = placePlayer(worldB, 'target', 3600, muzzleB.y);

        shooterB.selectedWeapon = weaponId;
        worldB.applyInput(shooterB, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
        for (let i = 1; i <= 25; i++) worldB.step(STEP_SECONDS, 100 + i * DT_MS);
        assert.ok(
            targetB.hp < 100,
            `${weaponId}: пуля над перекрывающим дуло ящиком должна поразить цель, hp=${targetB.hp}`
        );
        assert.equal(worldB.worldObjects.has(boxB.id), true);

        // C) When a thin wall overlaps the muzzle, a piercing bullet ignores it via ignoreIds (without even reducing wall HP).
        const worldC = makeCleanWorld(7);
        const shooterC = placePlayer(worldC, 'shooter', 3000, 3000);
        const muzzleC = muzzlePosition(shooterC.body.position.x, shooterC.body.position.y, 0);
        const wallC = worldC.spawnObject('thinWall', muzzleC.x, muzzleC.y, 0); // segment center exactly at the muzzle
        const targetC = placePlayer(worldC, 'target', 3600, muzzleC.y);
        shooterC.selectedWeapon = 'rifle';
        worldC.applyInput(shooterC, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
        for (let i = 1; i <= 25; i++) worldC.step(STEP_SECONDS, 100 + i * DT_MS);
        assert.ok(targetC.hp < 100, `rifle: цель за перекрытой дулом стеной должна быть ранена, hp=${targetC.hp}`);
        assert.equal(wallC.health, 30, 'Стена под дулом (ignoreIds) не должна получать урон');
    }
});
