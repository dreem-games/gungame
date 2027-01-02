import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { createBossAiState, hasBossLineOfSight, isSegmentBlocked, stepBossAi } from '../../../server/bossAi.ts';
import { World } from '../../../server/World.ts';
import {
    BOSS_ARM_MAX_FIRE_OMEGA,
    BOSS_ARM_YAW_MAX_RAD,
    BOSS_BURST_SHOTS,
    BOSS_FIRE_ANGLE_TOLERANCE,
    BOSS_FIRE_RANGE,
    BOSS_ID,
    BOSS_SPREAD_RAD,
    BOSS_TURN_RAD_PER_SEC,
    BULLET_RADIUS,
    HEALTH_MAX,
    STEP_MS,
    STEP_SECONDS,
    WORLD_SIZE
} from '../../../shared/constants.ts';
import {
    bossArmMuzzlePosition,
    bossShoulderPosition,
    borderWallShapes,
    makeBoxShape,
    type ColliderShape
} from '../../../shared/geometry.ts';
import { canonicalAngle } from '../../../shared/movement.ts';
import { mulberry32 } from '../../../shared/rng.ts';

import { placePlayer } from './worldTestUtils.ts';

const EPS_MS = 1e-4;
const angleDelta = (from: number, to: number): number => canonicalAngle(to - from);

function makeCleanBossWorld(seed = 17): World {
    const world = new World({ seed, mapSeed: 42, bossCount: 1 });
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
    world.drainEvents();
    return world;
}

function placeBossAt(world: World, x: number, y: number, angle = 0): void {
    const boss = world.boss;
    assert.ok(boss);
    Matter.Body.setPosition(boss.body, { x, y });
    Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });
    Matter.Body.setAngle(boss.body, angle);
}

test('робот: перпендикулярный рывок цели за 250 мс не разворачивает корпус (меньше 0.15 рад)', () => {
    const obstacles = borderWallShapes(WORLD_SIZE);
    const ai = createBossAiState(0);
    const rng = mulberry32(123);
    let x = 3000;
    let y = 3000;
    let rotation = 0;
    let nowMs = 0;

    // Aim for 1 s at a target 800 px in front of the boss.
    for (let i = 0; i < 60; i++) {
        nowMs += STEP_MS;
        const d = stepBossAi(ai, {
            x,
            y,
            rotation,
            nowMs,
            dtSeconds: STEP_SECONDS,
            worldSize: WORLD_SIZE,
            obstacles,
            targets: [{ id: 'p1', x: x + 800, y, vx: 0, vy: 0 }],
            rng
        });
        x += d.vx * STEP_SECONDS;
        y += d.vy * STEP_SECONDS;
        rotation = d.rotation;
    }

    // Perpendicular lateral dash of 750 px at 3000 px/s over 250 ms (15 ticks).
    const rot0 = rotation;
    const dashStartX = x + 800;
    const dashStartY = y;
    let maxTurnRad = 0;
    for (let i = 1; i <= 15; i++) {
        nowMs += STEP_MS;
        const ty = dashStartY + 3000 * i * STEP_SECONDS;
        const d = stepBossAi(ai, {
            x,
            y,
            rotation,
            nowMs,
            dtSeconds: STEP_SECONDS,
            worldSize: WORLD_SIZE,
            obstacles,
            targets: [{ id: 'p1', x: dashStartX, y: ty, vx: 0, vy: 3000 }],
            rng
        });
        // On the first movement tick, the head points exactly at the target's current position.
        assert.ok(
            Math.abs(angleDelta(Math.atan2(ty - y, dashStartX - x), d.headAngle)) < 1e-9,
            `голова мгновенно на цели на тике рывка ${i}`
        );
        x += d.vx * STEP_SECONDS;
        y += d.vy * STEP_SECONDS;
        rotation = d.rotation;
        maxTurnRad = Math.max(maxTurnRad, Math.abs(angleDelta(rot0, rotation)));
    }

    assert.ok(
        maxTurnRad < 0.15,
        `за 250 мс бокового рывка корпус повернулся на ${maxTurnRad.toFixed(3)} рад (${((maxTurnRad * 180) / Math.PI).toFixed(1)}°), ожидалось < 0.15 рад`
    );

    // Instant target shift to (530, 530) (~0.79 rad): the head turns immediately, the body does not jump to the target.
    const rotBeforeJump = rotation;
    const jx = x + 530;
    const jy = y + 530;
    const dJump = stepBossAi(ai, {
        x,
        y,
        rotation,
        nowMs: nowMs + STEP_MS,
        dtSeconds: STEP_SECONDS,
        worldSize: WORLD_SIZE,
        obstacles,
        targets: [{ id: 'p1', x: jx, y: jy, vx: 0, vy: 0 }],
        rng
    });
    assert.ok(Math.abs(angleDelta(Math.atan2(jy - y, jx - x), dJump.headAngle)) < 1e-9, 'голова сразу после скачка');
    assert.ok(
        Math.abs(angleDelta(rotBeforeJump, dJump.rotation)) < 0.15,
        'корпус не прыгает за мгновенным сдвигом цели'
    );
});

test('робот: разброс по стоячей цели на 800 px шире прежнего снайперского (maxMiss > 14 px)', () => {
    const obstacles = borderWallShapes(WORLD_SIZE);
    const ai = createBossAiState(0);
    const rng = mulberry32(99);
    const bx = 3000;
    const by = 3000;
    const tx = bx + 800;
    const ty = by;
    let x = bx;
    let y = by;
    let rotation = 0;
    let maxMiss = 0;
    let sumMiss = 0;
    let shots = 0;

    for (let i = 1; i <= 360; i++) {
        const nowMs = i * STEP_MS;
        const d = stepBossAi(ai, {
            x,
            y,
            rotation,
            nowMs,
            dtSeconds: STEP_SECONDS,
            worldSize: WORLD_SIZE,
            obstacles,
            targets: [{ id: 'p1', x: tx, y: ty, vx: 0, vy: 0 }],
            rng
        });
        x += d.vx * STEP_SECONDS;
        y += d.vy * STEP_SECONDS;
        rotation = d.rotation;
        const s = d.shot;
        if (!s) continue;
        shots += 1;
        assert.ok(Math.hypot(tx - s.x, ty - s.y) < BOSS_FIRE_RANGE + 200);
        const rx = tx - s.x;
        const ry = ty - s.y;
        const proj = rx * s.dirX + ry * s.dirY;
        const closestX = s.x + s.dirX * proj;
        const closestY = s.y + s.dirY * proj;
        const miss = Math.hypot(tx - closestX, ty - closestY);
        maxMiss = Math.max(maxMiss, miss);
        sumMiss += miss;
    }

    const meanMiss = shots > 0 ? sumMiss / shots : 0;
    assert.ok(shots >= 10, `босс стреляет по стоячей цели (shots=${shots})`);
    assert.ok(
        maxMiss > 14,
        `разброс должен быть шире прежнего снайперского: maxMiss=${maxMiss.toFixed(2)} px (meanMiss=${meanMiss.toFixed(2)} px)`
    );
    assert.ok(maxMiss < 120 && meanMiss < 50, `стрельба остаётся наведённой на цель: max=${maxMiss}, mean=${meanMiss}`);
});

test('робот: после скачка цели вбок на 0.8 рад стволы качаются из стороны в сторону, не стреляют в первые 120 мс и держат конус', () => {
    const obstacles = borderWallShapes(WORLD_SIZE);
    const ai = createBossAiState(0);
    const rng = mulberry32(7);
    let x = 3000;
    let y = 3000;
    let rotation = 0;
    let nowMs = 0;

    for (let i = 0; i < 180; i++) {
        nowMs += STEP_MS;
        const d = stepBossAi(ai, {
            x,
            y,
            rotation,
            nowMs,
            dtSeconds: STEP_SECONDS,
            worldSize: WORLD_SIZE,
            obstacles,
            targets: [{ id: 'p1', x: 3800, y: 3000, vx: 0, vy: 0 }],
            rng
        });
        x += d.vx * STEP_SECONDS;
        y += d.vy * STEP_SECONDS;
        rotation = d.rotation;
    }

    const bx = x;
    const by = y;
    const jumpRad = 0.8;
    const tx = bx + 800 * Math.cos(jumpRad);
    const ty = by + 800 * Math.sin(jumpRad);
    const signChanges: [number, number] = [0, 0];
    const prevSign: [number, number] = [0, 0];
    let shotsAfter120 = 0;

    for (let i = 1; i <= 120; i++) {
        nowMs += STEP_MS;
        const d = stepBossAi(ai, {
            x: bx,
            y: by,
            rotation,
            nowMs,
            dtSeconds: STEP_SECONDS,
            worldSize: WORLD_SIZE,
            obstacles,
            targets: [{ id: 'p1', x: tx, y: ty, vx: 0, vy: 0 }],
            rng
        });
        rotation = d.rotation;

        for (let idx = 0; idx < 2; idx++) {
            assert.ok(
                Math.abs(angleDelta(d.rotation, d.armAngles[idx])) <= BOSS_ARM_YAW_MAX_RAD + 1e-9,
                `ствол ${idx} не выходит за конус ±0.8 от корпуса`
            );
            if (i <= 72) {
                // The target is stationary after the jump (vx=vy=0), so wantWorld from the shoulder exactly matches the server.
                const sh = bossShoulderPosition(bx, by, d.rotation, idx === 0 ? -1 : 1);
                const want = Math.atan2(ty - sh.y, tx - sh.x);
                const s = Math.sign(angleDelta(want, d.armAngles[idx]));
                if (s !== 0 && prevSign[idx] !== 0 && s !== prevSign[idx]) signChanges[idx] += 1;
                if (s !== 0) prevSign[idx] = s;
            }
        }

        if (i * STEP_MS <= 120) {
            assert.equal(d.shot, null, `нет выстрелов в первые 120 мс после скачка (тик ${i})`);
        }
        if (d.shot) {
            shotsAfter120 += 1;
            const sign = d.shot.barrelSign;
            assert.ok(sign === -1 || sign === 1);
            const idx = sign === -1 ? 0 : 1;
            const sh = bossShoulderPosition(bx, by, d.rotation, sign);
            const want = Math.atan2(ty - sh.y, tx - sh.x);
            assert.ok(
                Math.abs(angleDelta(want, d.armAngles[idx])) <= BOSS_FIRE_ANGLE_TOLERANCE + 1e-9,
                'выстрел только при стволе в пределах BOSS_FIRE_ANGLE_TOLERANCE'
            );
            assert.ok(
                Math.abs(ai.armOmegas[idx]) <= BOSS_ARM_MAX_FIRE_OMEGA + 1e-9,
                'выстрел только при |armOmega| <= BOSS_ARM_MAX_FIRE_OMEGA'
            );
        }
    }

    assert.ok(
        Math.max(signChanges[0], signChanges[1]) >= 2,
        `хотя бы один ствол перелетает линию цели минимум 2 раза за 1.2 с (из стороны в сторону): ${signChanges}`
    );
    assert.ok(shotsAfter120 > 0, 'после перелёта и поиска стрельба всё-таки возобновляется');
});

test('робот: пружина доворачивает стволы к цели (не от неё), корпус идёт кратчайшей стороной через ±π, dt=0 без NaN', () => {
    const ai = createBossAiState(0);
    const rng = mulberry32(5);
    const base = {
        x: 3000,
        y: 3000,
        worldSize: WORLD_SIZE,
        obstacles: borderWallShapes(WORLD_SIZE) as readonly ColliderShape[],
        rng
    };

    // dtSeconds = 0 on the first call and while idle: finite angles without NaN or division by zero.
    const d0 = stepBossAi(ai, {
        ...base,
        rotation: 0.4,
        nowMs: 0,
        dtSeconds: 0,
        targets: []
    });
    assert.equal(d0.mode, 'idle');
    assert.ok(Number.isFinite(d0.rotation) && Number.isFinite(d0.headAngle));
    assert.ok(d0.armAngles.every((a) => Number.isFinite(a)));

    // The target is slightly above the +X axis (small positive angle): barrels must turn TOWARD it.
    const aiTurn = createBossAiState(0);
    const ty = 3000 + 260; // atan2(260, 800) ≈ 0.31 rad (> ENTER/spring error)
    let prevErr: number | null = null;
    let decreasedSteps = 0;
    let rotation = 0;
    for (let i = 1; i <= 8; i++) {
        const d = stepBossAi(aiTurn, {
            ...base,
            rotation,
            nowMs: i * STEP_MS,
            dtSeconds: STEP_SECONDS,
            targets: [{ id: 'p1', x: 3800, y: ty, vx: 0, vy: 0 }]
        });
        rotation = d.rotation;
        const sh = bossShoulderPosition(3000, 3000, d.rotation, 1);
        const want = Math.atan2(ty - sh.y, 3800 - sh.x);
        const errAbs = Math.abs(angleDelta(d.armAngles[1], want));
        if (prevErr !== null && errAbs < prevErr) decreasedSteps += 1;
        prevErr = errAbs;
    }
    assert.ok(
        decreasedSteps >= 4,
        `стволы в основном сокращают ошибку до цели, а не растут от неё (${decreasedSteps}/7)`
    );

    // Body near +π (3.05 rad), target across the π seam (−3.0 rad): turn the short way through +π, not −5 rad.
    const aiWrap = createBossAiState(0);
    const r3 = mulberry32(9);
    let rot = 3.05;
    const targetAngle = -3.0;
    let prevAbsErr = Math.abs(angleDelta(rot, targetAngle));
    for (let i = 1; i <= 90; i++) {
        const d = stepBossAi(aiWrap, {
            ...base,
            rotation: rot,
            nowMs: i * STEP_MS,
            dtSeconds: STEP_SECONDS,
            rng: r3,
            targets: [
                { id: 'p1', x: 3000 + 800 * Math.cos(targetAngle), y: 3000 + 800 * Math.sin(targetAngle), vx: 0, vy: 0 }
            ]
        });
        const step = angleDelta(rot, d.rotation);
        assert.ok(
            Math.abs(step) <= BOSS_TURN_RAD_PER_SEC * STEP_SECONDS + 1e-9,
            'шаг корпуса за тик в пределах лимита'
        );
        assert.ok(step >= -1e-9, 'корпус идёт к кратчайшей стороне (+через шов π), а не в обратную сторону');
        const absErr = Math.abs(angleDelta(d.rotation, targetAngle));
        assert.ok(absErr <= prevAbsErr + 1e-6, `ошибка корпуса не растёт по пути к цели (${absErr} <= ${prevAbsErr})`);
        prevAbsErr = absErr;
        rot = d.rotation;
    }
    // Hysteresis parks the body near the stationary target (measured 0.233 rad from 3.05 to −3.0: <0.5 ENTER and <<0.8 arm cone).
    assert.ok(prevAbsErr < 0.3, `корпус в итоге стоит вблизи курса на стоячую цель (<0.3 рад, факт ${prevAbsErr})`);

    // The decision's armAngles array is a fresh copy (mutating it does not corrupt AI state).
    const before = ai.armAngles[0];
    d0.armAngles[0] = 99;
    assert.equal(ai.armAngles[0], before, 'массив armAngles в решении скопирован');
});

test('робот: каждый выстрел из фактического дула своего ствола по фактическому углу с разбросом, стволы строго чередуются', () => {
    const obstacles = borderWallShapes(WORLD_SIZE);
    const ai = createBossAiState(0);
    const rng = mulberry32(321);
    let x = 3072;
    let y = 3072;
    let rotation = 0.2;
    let shotsCount = 0;
    let prevBarrelSign: -1 | 1 | null = null;

    for (let i = 1; i <= 600; i++) {
        const t = i * STEP_SECONDS;
        const bx = x;
        const by = y;
        const nowMs = i * STEP_MS;
        const tx = 3072 + 820 * Math.cos(t * 0.7);
        const ty = 3072 + 620 * Math.sin(t * 1.1);
        const vx = -820 * 0.7 * Math.sin(t * 0.7);
        const vy = 620 * 1.1 * Math.cos(t * 1.1);
        const d = stepBossAi(ai, {
            x: bx,
            y: by,
            rotation,
            nowMs,
            dtSeconds: STEP_SECONDS,
            worldSize: WORLD_SIZE,
            obstacles,
            targets: [{ id: 'p1', x: tx, y: ty, vx, vy }],
            rng
        });
        x += d.vx * STEP_SECONDS;
        y += d.vy * STEP_SECONDS;
        rotation = d.rotation;

        const s = d.shot;
        if (!s) continue;
        shotsCount += 1;
        const sign = s.barrelSign;
        assert.ok(sign === -1 || sign === 1, 'у выстрела ИИ есть barrelSign');
        const idx = sign === -1 ? 0 : 1;
        const armAngle = d.armAngles[idx];
        const m = bossArmMuzzlePosition(bx, by, d.rotation, armAngle, sign);
        assert.ok(Math.hypot(s.x - m.x, s.y - m.y) < 1e-9, 'координаты выстрела = bossArmMuzzlePosition ствола');
        assert.ok(
            Math.abs(angleDelta(armAngle, s.angle)) <= BOSS_SPREAD_RAD + 1e-9,
            'угол выстрела = armAngle + разброс в пределах BOSS_SPREAD_RAD'
        );
        assert.ok(Math.abs(Math.hypot(s.dirX, s.dirY) - 1) < 1e-12, 'dir нормализован');
        assert.ok(Math.abs(s.dirX - Math.cos(s.angle)) < 1e-12 && Math.abs(s.dirY - Math.sin(s.angle)) < 1e-12);
        if (prevBarrelSign !== null) assert.notEqual(sign, prevBarrelSign, 'стволы строго чередуются между выстрелами');
        prevBarrelSign = sign;
    }
    assert.ok(shotsCount >= 15, `за 10 с движущейся цели произведено достаточно выстрелов (${shotsCount})`);
});

test('робот: не стреляет сквозь укрытие на луче развёрнутой руки, даже когда центр босса видит цель', () => {
    const bx = 3000;
    const by = 3000;
    const tx = 3800;
    const ty = 3000;
    // Two side boxes block the muzzles/barrels (y≈2918 and y≈3082) but leave the center line y = 3000 clear.
    const obstacles = [
        ...borderWallShapes(WORLD_SIZE),
        makeBoxShape('cover-top', 3400, 2940, 40, 22, 0),
        makeBoxShape('cover-bot', 3400, 3060, 40, 22, 0)
    ];
    assert.equal(hasBossLineOfSight(bx, by, tx, ty, obstacles), true, 'центр босса видит цель напрямую');
    assert.equal(isSegmentBlocked(bx, by, tx, ty, obstacles, BULLET_RADIUS), false);

    const ai = createBossAiState(0);
    const rng = mulberry32(11);
    let rotation = 0;
    let blockedOnlyByArmLos = 0;
    let shots = 0;

    for (let i = 1; i <= 300; i++) {
        const nowMs = i * STEP_MS;
        const preferred = ai.nextBarrelSign;
        const nextShotAt = ai.nextShotAtMs;
        const burstEff = ai.burstLeft <= 0 && nowMs + EPS_MS >= ai.burstResumeAtMs ? BOSS_BURST_SHOTS : ai.burstLeft;

        const d = stepBossAi(ai, {
            x: bx,
            y: by,
            rotation,
            nowMs,
            dtSeconds: STEP_SECONDS,
            worldSize: WORLD_SIZE,
            obstacles,
            targets: [{ id: 'p1', x: tx, y: ty, vx: 0, vy: 0 }],
            rng
        });
        rotation = d.rotation;

        const checkBarrel = (sign: -1 | 1) => {
            const idx = sign === -1 ? 0 : 1;
            const armAngle = d.armAngles[idx];
            const sh = bossShoulderPosition(bx, by, d.rotation, sign);
            const want = Math.atan2(ty - sh.y, tx - sh.x);
            const m = bossArmMuzzlePosition(bx, by, d.rotation, armAngle, sign);
            const dxA = tx - m.x;
            const dyA = ty - m.y;
            const fwd = dxA * Math.cos(armAngle) + dyA * Math.sin(armAngle);
            const angleOk = Math.abs(angleDelta(want, armAngle)) <= BOSS_FIRE_ANGLE_TOLERANCE;
            const omegaOk = Math.abs(ai.armOmegas[idx]) <= BOSS_ARM_MAX_FIRE_OMEGA;
            const rangeOk = Math.hypot(dxA, dyA) <= BOSS_FIRE_RANGE;
            const los1 = !isSegmentBlocked(bx, by, m.x, m.y, obstacles, BULLET_RADIUS);
            const los2 = !isSegmentBlocked(m.x, m.y, tx, ty, obstacles, BULLET_RADIUS);
            const los3 =
                fwd > 0 &&
                !isSegmentBlocked(
                    m.x,
                    m.y,
                    m.x + Math.cos(armAngle) * fwd,
                    m.y + Math.sin(armAngle) * fwd,
                    obstacles,
                    BULLET_RADIUS
                );
            return { angleOk, omegaOk, rangeOk, fwdPos: fwd > 0, losOk: los1 && los2 && los3 };
        };

        if (d.shot) {
            shots += 1;
            assert.equal(d.shot.barrelSign, preferred, 'стреляет очередной ствол');
            const c = checkBarrel(preferred);
            assert.ok(
                c.angleOk && c.omegaOk && c.rangeOk && c.fwdPos && c.losOk,
                'каждый фактический выстрел проходит все гейты угла, скорости, дальности и 3 LOS ствола'
            );
        } else {
            const c = checkBarrel(preferred);
            if (
                nowMs + EPS_MS >= nextShotAt &&
                burstEff > 0 &&
                c.angleOk &&
                c.omegaOk &&
                c.rangeOk &&
                c.fwdPos &&
                !c.losOk
            ) {
                blockedOnlyByArmLos += 1;
            }
        }
    }

    assert.ok(shots > 0, `при открытом луче ствола босс стреляет (shots=${shots})`);
    assert.ok(
        blockedOnlyByArmLos > 50,
        `проверка не вакуумна: много тиков (${blockedOnlyByArmLos}), где только LOS ствола блокирует выстрел`
    );
});

test('World: после бокового рывка корпус не следует за рывком со скоростью >1.5 рад/с, голова и стволы в снимке, стоячая цель поражается', () => {
    const world = makeCleanBossWorld(17);
    const p = placePlayer(world, 'p1', 3100, 3000);
    world.step(STEP_SECONDS, STEP_MS);
    placeBossAt(world, 2300, 3000, 0);

    let nowMs = STEP_MS;
    p.cheats.invincible = true;
    for (let i = 0; i < 36; i++) {
        nowMs += STEP_MS;
        Matter.Body.setPosition(p.body, { x: 3100, y: 3000 });
        Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
        world.step(STEP_SECONDS, nowMs);
        world.drainEvents();
    }

    // Lateral dash of 750 px over 250 ms using actual World physics.
    const boss = world.boss;
    assert.ok(boss);
    const bodyAngleBeforeDash = boss.body.angle;
    for (let i = 1; i <= 15; i++) {
        nowMs += STEP_MS;
        Matter.Body.setPosition(p.body, { x: 3100, y: 3000 + 3000 * i * STEP_SECONDS });
        Matter.Body.setVelocity(p.body, { x: 0, y: 3000 });
        const preAngle: number = boss.body.angle;
        world.step(STEP_SECONDS, nowMs);
        assert.ok(
            Math.abs(angleDelta(preAngle, boss.body.angle)) <= BOSS_TURN_RAD_PER_SEC * STEP_SECONDS + 1e-6,
            'ограничение скорости поворота корпуса соблюдается на каждом тике'
        );
        world.drainEvents();
    }
    const bodyTurnDuringDash = Math.abs(angleDelta(bodyAngleBeforeDash, boss.body.angle));
    assert.ok(
        bodyTurnDuringDash < 0.15,
        `в World корпус за 250 мс рывка повернулся на ${bodyTurnDuringDash.toFixed(4)} рад (< 0.15)`
    );

    // Stationary target after the dash: disable invincible without adjusting HP; the player takes damage within 8 s.
    p.cheats.invincible = false;
    const px = p.body.position.x;
    const py = p.body.position.y;
    let firstHitAfterDashMs = -1;
    let shotEventsChecked = 0;
    const drainBossShots = () => {
        const shots = world.drainEvents().filter((ev) => ev.type === 'playerShot' && ev.playerId === BOSS_ID);
        for (const ev of shots) {
            assert.deepEqual(
                Object.keys(ev).toSorted(),
                ['angle', 'playerId', 'type', 'weaponId', 'x', 'y'].toSorted(),
                'playerShot босса имеет ровно 6 ключей без barrelSign и углов рук'
            );
        }
        return shots;
    };
    for (let i = 1; i <= 480 && firstHitAfterDashMs < 0; i++) {
        nowMs += STEP_MS;
        Matter.Body.setPosition(p.body, { x: px, y: py });
        Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
        world.step(STEP_SECONDS, nowMs);
        shotEventsChecked += drainBossShots().length;
        if (p.hp < HEALTH_MAX || p.isDead) firstHitAfterDashMs = i * STEP_MS;
    }
    assert.ok(
        firstHitAfterDashMs > 0,
        `стоячая после рывка цель получила урон за ${firstHitAfterDashMs} мс (≤ 8000 мс)`
    );

    // Chaotic target movement around the boss: body turn speed remains limited by BOSS_TURN_RAD_PER_SEC.
    for (let i = 1; i <= 600; i++) {
        nowMs += STEP_MS;
        const t = i * STEP_SECONDS;
        Matter.Body.setPosition(p.body, {
            x: boss.body.position.x + 800 * Math.cos(t * 2.7) + 150 * Math.sin(t * 19),
            y: boss.body.position.y + 750 * Math.sin(t * 3.3)
        });
        const preAngle: number = boss.body.angle;
        world.step(STEP_SECONDS, nowMs);
        assert.ok(
            Math.abs(angleDelta(preAngle, boss.body.angle)) <= BOSS_TURN_RAD_PER_SEC * STEP_SECONDS + 1e-6,
            `World тик ${i}: поворот корпуса ${angleDelta(preAngle, boss.body.angle)} не выше 1.5 рад/с`
        );
        shotEventsChecked += drainBossShots().length;
    }
    assert.ok(shotEventsChecked > 0, `босс стрелял и все playerShot проверены на 6 ключей (${shotEventsChecked})`);
});
