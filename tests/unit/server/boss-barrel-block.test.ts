import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { isSegmentBlocked, hasBossLineOfSight, stepBossAi, createBossAiState } from '../../../server/bossAi.ts';
import type { BossAiDecision, BossAiState } from '../../../server/bossAi.ts';
import { World } from '../../../server/World.ts';
import {
    BOSS_ARM_MAX_FIRE_OMEGA,
    BOSS_FIRE_ANGLE_TOLERANCE,
    BOSS_FIRE_RANGE,
    BOSS_SPREAD_RAD,
    BOSS_ARM_YAW_MAX_RAD,
    BOSS_NAV_CLEARANCE,
    BOSS_BARREL_BLOCK_REPOSITION_MS,
    BOSS_BARREL_REPOSITION_DIRECTIONS,
    BOSS_BARREL_REPOSITION_RADII_PX,
    BOSS_BARREL_ESCAPE_RETRY_MS,
    BOSS_BARREL_REPOSITION_STILL_SPEED,
    BOSS_ID,
    BOSS_RADIUS,
    BULLET_RADIUS,
    STEP_MS,
    STEP_SECONDS,
    WORLD_SIZE
} from '../../../shared/constants.ts';
import {
    bossArmMuzzlePosition,
    bossShoulderPosition,
    borderWallShapes,
    makeBoxShape,
    resolveCircle
} from '../../../shared/geometry.ts';
import type { ColliderShape } from '../../../shared/geometry.ts';
import { mulberry32 } from '../../../shared/rng.ts';

import { placePlayer } from './worldTestUtils.ts';

const angleDiff = (from: number, to: number): number => Math.atan2(Math.sin(to - from), Math.cos(to - from));

const TRAP_BOSS_X = 1984;
const TRAP_BOSS_Y = 3008;
const TRAP_TARGET_X = 2784;
const TRAP_TARGET_Y = 3008;

function trapObstacles() {
    return [
        ...borderWallShapes(WORLD_SIZE),
        makeBoxShape('trap-box-top', TRAP_BOSS_X, TRAP_BOSS_Y - 128, 64, 64, 0),
        makeBoxShape('trap-box-bottom', TRAP_BOSS_X, TRAP_BOSS_Y + 128, 64, 64, 0),
        makeBoxShape('trap-box-arm', TRAP_BOSS_X + 230, TRAP_BOSS_Y - 76, 64, 64, 0)
    ];
}

// Independent shot geometry check using actual angles/position (not internal AI helpers).
// The target is stationary in these tests (vx = vy = 0), so the lead point equals its coordinates.
function assertShotGeometry(
    d: BossAiDecision,
    ai: BossAiState,
    obstacles: readonly ColliderShape[],
    x: number,
    y: number,
    target: { x: number; y: number }
): void {
    const shot = d.shot;
    assert.ok(shot);
    const sign = shot.barrelSign;
    assert.ok(sign === -1 || sign === 1, 'd.shot.barrelSign равен -1 или 1');
    const idx = sign === -1 ? 0 : 1;
    const armAngle = d.armAngles[idx];
    const m = bossArmMuzzlePosition(x, y, d.rotation, armAngle, sign);
    assert.ok(
        Math.hypot(shot.x - m.x, shot.y - m.y) < 1e-6,
        `пуля рождается в дуле фактического armAngle (отклонение ${Math.hypot(shot.x - m.x, shot.y - m.y).toFixed(6)} px)`
    );

    const sh = bossShoulderPosition(x, y, d.rotation, sign);
    const wantAngle = Math.atan2(target.y - sh.y, target.x - sh.x);
    assert.ok(
        Math.abs(angleDiff(wantAngle, armAngle)) <= BOSS_FIRE_ANGLE_TOLERANCE + 1e-6,
        `angleOk: |angleDiff(want, armAngle)| = ${Math.abs(angleDiff(wantAngle, armAngle))} <= ${BOSS_FIRE_ANGLE_TOLERANCE}`
    );
    assert.ok(
        Math.abs(ai.armOmegas[idx]) <= BOSS_ARM_MAX_FIRE_OMEGA + 1e-6,
        `omegaOk: |armOmega| = ${Math.abs(ai.armOmegas[idx])} <= ${BOSS_ARM_MAX_FIRE_OMEGA}`
    );
    const dxA = target.x - m.x;
    const dyA = target.y - m.y;
    const fwd = dxA * Math.cos(armAngle) + dyA * Math.sin(armAngle);
    assert.ok(fwd > 0, `fwd > 0 (${fwd})`);
    assert.ok(Math.hypot(dxA, dyA) <= BOSS_FIRE_RANGE, 'дальность от дула до цели в пределах BOSS_FIRE_RANGE');
    assert.equal(isSegmentBlocked(x, y, m.x, m.y, obstacles, BULLET_RADIUS), false, 'LOS 1 (центр→дуло) чист');
    assert.equal(
        isSegmentBlocked(m.x, m.y, target.x, target.y, obstacles, BULLET_RADIUS),
        false,
        'LOS 2 (дуло→цель) чист'
    );
    assert.equal(
        isSegmentBlocked(
            m.x,
            m.y,
            m.x + Math.cos(armAngle) * fwd,
            m.y + Math.sin(armAngle) * fwd,
            obstacles,
            BULLET_RADIUS
        ),
        false,
        'LOS 3 (дуло→проекция вдоль ствола) чист'
    );
    assert.ok(
        Math.abs(angleDiff(shot.angle, armAngle)) <= BOSS_SPREAD_RAD + 1e-6,
        `|angleDiff(shot.angle, armAngle)| = ${Math.abs(angleDiff(shot.angle, armAngle))} <= BOSS_SPREAD_RAD`
    );
}

// Independently count findBarrelEscapeGoal candidates passing isBarrelFiringSpotForSign shot geometry
// for a stationary target: 0 means every findBarrelEscapeGoal call returns goal === null.
function countBarrelEscapeSpotsForSign(
    x: number,
    y: number,
    target: { x: number; y: number },
    sign: -1 | 1,
    obstacles: readonly ColliderShape[]
): number {
    let okCount = 0;
    for (const radius of BOSS_BARREL_REPOSITION_RADII_PX) {
        for (let k = 0; k < BOSS_BARREL_REPOSITION_DIRECTIONS; k++) {
            const angle = (k * Math.PI * 2) / BOSS_BARREL_REPOSITION_DIRECTIONS;
            const cx = x + radius * Math.cos(angle);
            const cy = y + radius * Math.sin(angle);
            if (cx < BOSS_RADIUS || cy < BOSS_RADIUS || cx > WORLD_SIZE - BOSS_RADIUS || cy > WORLD_SIZE - BOSS_RADIUS)
                continue;
            if (isSegmentBlocked(cx, cy, cx, cy, obstacles, BOSS_RADIUS + BOSS_NAV_CLEARANCE)) continue;
            if (isSegmentBlocked(cx, cy, target.x, target.y, obstacles, BULLET_RADIUS)) continue;
            const bodyAngle = Math.atan2(target.y - cy, target.x - cx);
            const sh = bossShoulderPosition(cx, cy, bodyAngle, sign);
            const wantAngle = Math.atan2(target.y - sh.y, target.x - sh.x);
            if (Math.abs(angleDiff(bodyAngle, wantAngle)) > BOSS_ARM_YAW_MAX_RAD - BOSS_FIRE_ANGLE_TOLERANCE) continue;
            const m = bossArmMuzzlePosition(cx, cy, bodyAngle, wantAngle, sign);
            const dxA = target.x - m.x;
            const dyA = target.y - m.y;
            const fwd = dxA * Math.cos(wantAngle) + dyA * Math.sin(wantAngle);
            if (fwd <= 0 || Math.hypot(dxA, dyA) > BOSS_FIRE_RANGE) continue;
            if (isSegmentBlocked(cx, cy, m.x, m.y, obstacles, BULLET_RADIUS)) continue;
            if (isSegmentBlocked(m.x, m.y, target.x, target.y, obstacles, BULLET_RADIUS)) continue;
            if (
                isSegmentBlocked(
                    m.x,
                    m.y,
                    m.x + Math.cos(wantAngle) * fwd,
                    m.y + Math.sin(wantAngle) * fwd,
                    obstacles,
                    BULLET_RADIUS
                )
            ) {
                continue;
            }
            okCount += 1;
        }
    }
    return okCount;
}

test('P1 (чистый ИИ): ловушка 3 боксов с заблокированным очередным стволом не глушит огонь навсегда — выстрелы идут и во второй половине', () => {
    const obstacles = trapObstacles();
    assert.equal(
        isSegmentBlocked(TRAP_BOSS_X, TRAP_BOSS_Y, TRAP_TARGET_X, TRAP_TARGET_Y, obstacles, BULLET_RADIUS),
        false,
        'центральный LOS чист'
    );

    const ai = createBossAiState(0);
    const rng = mulberry32(12345);
    let x = TRAP_BOSS_X;
    let y = TRAP_BOSS_Y;
    let rotation = 0;
    let totalShots = 0;
    let shotsInSecondHalf = 0;
    let firstShotAtMs = -1;
    let fallbackShots = 0;

    for (let i = 1; i <= 360; i++) {
        const nowMs = i * STEP_MS;
        const nextBefore = ai.nextBarrelSign;
        const stepX = x;
        const stepY = y;
        const d = stepBossAi(ai, {
            x,
            y,
            rotation,
            nowMs,
            dtSeconds: STEP_SECONDS,
            worldSize: WORLD_SIZE,
            obstacles,
            targets: [{ id: 'p1', x: TRAP_TARGET_X, y: TRAP_TARGET_Y, vx: 0, vy: 0 }],
            rng
        });
        if (d.shot) {
            assertShotGeometry(d, ai, obstacles, stepX, stepY, { x: TRAP_TARGET_X, y: TRAP_TARGET_Y });
            if (d.shot.barrelSign !== nextBefore) fallbackShots += 1;
        }
        x += d.vx * STEP_SECONDS;
        y += d.vy * STEP_SECONDS;
        const resolved = resolveCircle(x, y, BOSS_RADIUS, obstacles, WORLD_SIZE);
        x = resolved.x;
        y = resolved.y;
        rotation = d.rotation;

        if (d.shot) {
            totalShots += 1;
            if (firstShotAtMs < 0) firstShotAtMs = nowMs;
            if (nowMs > 3000) shotsInSecondHalf += 1;
        }
    }

    assert.ok(totalShots >= 5, `за 6 с ловушки босс произвёл выстрелы (ожидалось >= 5, факт ${totalShots})`);
    assert.ok(
        shotsInSecondHalf >= 3,
        `выстрелы идут и во второй половине прогона (ожидалось >= 3, факт ${shotsInSecondHalf})`
    );
    assert.ok(
        firstShotAtMs > 0 && firstShotAtMs <= 4500,
        `первый выстрел после блокировки не позднее 4.5 с (факт ${firstShotAtMs})`
    );
    assert.ok(
        fallbackShots >= 1,
        `в ловушке 3 боксов произошёл хотя бы 1 резервный выстрел other (факт ${fallbackShots})`
    );
});

test('P1 (World, настоящие тела box и physicalColliderShapes): заблокированный очередной ствол не даёт вечного молчания', () => {
    const world = new World({ seed: 12345, mapSeed: 42, bossCount: 1 });
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
    world.drainEvents();

    for (const [ox, oy] of [
        [TRAP_BOSS_X, TRAP_BOSS_Y - 128],
        [TRAP_BOSS_X, TRAP_BOSS_Y + 128],
        [TRAP_BOSS_X + 230, TRAP_BOSS_Y - 76]
    ]) {
        world.spawnObject('box', ox, oy, 0);
    }

    const p = placePlayer(world, 'p1', TRAP_TARGET_X, TRAP_TARGET_Y);
    p.cheats.invincible = true;

    let nowMs = 0;
    for (let i = 0; i < 3; i++) {
        nowMs += STEP_MS;
        world.step(STEP_SECONDS, nowMs);
        world.drainEvents();
    }

    const boss = world.boss;
    assert.ok(boss && boss.inWorld && boss.kind === 'robot');
    Matter.Body.setPosition(boss.body, { x: TRAP_BOSS_X, y: TRAP_BOSS_Y });
    Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });
    Matter.Body.setAngle(boss.body, 0);
    Matter.Body.setPosition(p.body, { x: TRAP_TARGET_X, y: TRAP_TARGET_Y });
    Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
    world.drainEvents();

    let totalShots = 0;
    let shotsInSecondHalf = 0;
    for (let i = 1; i <= 360; i++) {
        nowMs += STEP_MS;
        p.cheats.invincible = true;
        world.step(STEP_SECONDS, nowMs);
        for (const ev of world.drainEvents()) {
            if (ev.type === 'playerShot' && ev.playerId === BOSS_ID) {
                totalShots += 1;
                if (i * STEP_MS > 3000) shotsInSecondHalf += 1;
                assert.equal(Object.keys(ev).length, 6, 'playerShot остаётся 6-ключевым');
            }
        }
    }

    assert.equal(p.isDead, false, 'invincible игрок жив весь прогон');
    const robotEntry = world.buildPlayerStates().find((s) => s.id === BOSS_ID);
    assert.ok(robotEntry);
    assert.equal(Object.keys(robotEntry).length, 11, 'PlayerState робота остаётся 11 ключей');
    assert.ok(totalShots >= 5, `World: за 6 с в ловушке босс произвёл >= 5 выстрелов (факт ${totalShots})`);
    assert.ok(shotsInSecondHalf >= 3, `World: выстрелы есть во второй половине (факт ${shotsInSecondHalf})`);
});

test('P1 страховка безопасности: при закрытых лучах стволов ни один выстрел (в т.ч. резервный) не идёт сквозь укрытие или вне гейтов', () => {
    // Two tall side boxes block both shoulders/barrels, leaving a narrow corridor along the center line y = 3000.
    const obstacles = [
        ...borderWallShapes(WORLD_SIZE),
        makeBoxShape('both-top', 3400, 2940, 40, 45, 0),
        makeBoxShape('both-bottom', 3400, 3060, 40, 45, 0)
    ];
    const bx = 3000;
    const by = 3000;
    const tx = 3800;
    const ty = 3000;
    assert.equal(isSegmentBlocked(bx, by, tx, ty, obstacles, BULLET_RADIUS), false, 'центральный LOS чист');

    const ai = createBossAiState(0);
    const rng = mulberry32(77);
    let rotation = 0;
    let totalShots = 0;

    for (let i = 1; i <= 360; i++) {
        const nowMs = i * STEP_MS;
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
        if (!d.shot) continue;
        assertShotGeometry(d, ai, obstacles, bx, by, { x: tx, y: ty });
        totalShots += 1;
        const sign = d.shot.barrelSign;
        assert.ok(sign === -1 || sign === 1);
        const idx = sign === -1 ? 0 : 1;
        const armAngle = d.armAngles[idx];
        const m = bossArmMuzzlePosition(bx, by, d.rotation, armAngle, sign);
        const sh = bossShoulderPosition(bx, by, d.rotation, sign);
        const want = Math.atan2(ty - sh.y, tx - sh.x);
        const dxA = tx - m.x;
        const dyA = ty - m.y;
        const fwd = dxA * Math.cos(armAngle) + dyA * Math.sin(armAngle);
        assert.ok(fwd > 0, 'резервный выстрел тоже требует fwd > 0');
        assert.equal(
            isSegmentBlocked(bx, by, m.x, m.y, obstacles, BULLET_RADIUS),
            false,
            'нет выстрела через центр→дуло укрытие'
        );
        assert.equal(
            isSegmentBlocked(m.x, m.y, tx, ty, obstacles, BULLET_RADIUS),
            false,
            'нет выстрела через дуло→цель укрытие'
        );
        assert.equal(
            isSegmentBlocked(
                m.x,
                m.y,
                m.x + Math.cos(armAngle) * fwd,
                m.y + Math.sin(armAngle) * fwd,
                obstacles,
                BULLET_RADIUS
            ),
            false,
            'нет выстрела вдоль закрытого луча ствола'
        );
        assert.ok(
            Math.abs(angleDiff(want, armAngle)) <= BOSS_FIRE_ANGLE_TOLERANCE + 1e-9,
            'резервный выстрел проходит тот же гейт точности ствола angleOk'
        );
        assert.ok(
            Math.abs(angleDiff(d.shot.angle, armAngle)) <= BOSS_SPREAD_RAD + 1e-9,
            'угол пули — armAngle + spread'
        );
        assert.ok(
            Math.abs(ai.armOmegas[idx]) <= BOSS_ARM_MAX_FIRE_OMEGA + 1e-9,
            'omega ствола в пределах гейта выстрела'
        );
    }
    assert.equal(
        totalShots,
        0,
        'при закрытых ОБОИХ стволах и неподвижном боссе страховка молчит (0 выстрелов сквозь укрытие за 6 с > порога 1.5 с)'
    );
});

test('P1 открытое поле без регресса: при рывках и манёврах в открытом поле чередование стволов строгое и выстрелы не теряются', () => {
    const obstacles = borderWallShapes(WORLD_SIZE);
    const ai = createBossAiState(0);
    const rng = mulberry32(42);
    let x = 3072;
    let y = 3072;
    let rotation = 0;
    const signs: number[] = [];

    for (let i = 1; i <= 360; i++) {
        const nowMs = i * STEP_MS;
        // The target makes periodic lateral dashes every 0.6 s, lasting 250 ms each.
        const phase = (i - 1) % 36;
        const tx = 3072 + 800 + (phase < 15 ? phase * 40 : 600);
        const ty = 3072 + (phase < 15 ? phase * 50 : 750);
        const d = stepBossAi(ai, {
            x,
            y,
            rotation,
            nowMs,
            dtSeconds: STEP_SECONDS,
            worldSize: WORLD_SIZE,
            obstacles,
            targets: [{ id: 'p1', x: tx, y: ty, vx: phase < 15 ? 2000 : 0, vy: phase < 15 ? 2500 : 0 }],
            rng
        });
        x += d.vx * STEP_SECONDS;
        y += d.vy * STEP_SECONDS;
        rotation = d.rotation;
        if (d.shot) {
            signs.push(d.shot.barrelSign ?? 0);
        }
    }
    assert.ok(signs.length >= 10, `в открытом поле с рывками босс продолжает вести огонь (${signs.length})`);
    for (let i = 1; i < signs.length; i++) {
        assert.notEqual(signs[i], signs[i - 1], 'строгое чередование фактических стволов в открытом поле сохранено');
    }
});

test('P2 #1 (goal === null): без огневой точки выхода вектор движения штатного ИИ не подменяется, а повторный поиск ограничен BOSS_BARREL_ESCAPE_RETRY_MS', () => {
    const bx = 3000;
    const by = 3000;
    const tx = 3620;
    const ty = 3000;
    // A pocket around the boss has a narrow opening along y = by into a long channel to the target: the center ray passes,
    // the next barrel's ray (-1) is blocked by a wall, and none of the 80 stage A candidates can shoot the target.
    const innerHalf = 85;
    const slitHalf = 15;
    const wallHalfTh = 16;
    const pRightWallX = bx + innerHalf + wallHalfTh;
    const ruTop = by - innerHalf;
    const ruBot = by - slitHalf;
    const rlTop = by + slitHalf;
    const rlBot = by + innerHalf;
    const chLeft = bx + innerHalf + 2 * wallHalfTh;
    const chRight = tx + 41;
    const obstacles = [
        ...borderWallShapes(WORLD_SIZE),
        makeBoxShape('np-left', bx - innerHalf - wallHalfTh, by, wallHalfTh, innerHalf + wallHalfTh, 0),
        makeBoxShape('np-top', bx, by - innerHalf - wallHalfTh, innerHalf + wallHalfTh, wallHalfTh, 0),
        makeBoxShape('np-bot', bx, by + innerHalf + wallHalfTh, innerHalf + wallHalfTh, wallHalfTh, 0),
        makeBoxShape('np-ru', pRightWallX, (ruTop + ruBot) / 2, wallHalfTh, (ruBot - ruTop) / 2, 0),
        makeBoxShape('np-rl', pRightWallX, (rlTop + rlBot) / 2, wallHalfTh, (rlBot - rlTop) / 2, 0),
        makeBoxShape('np-ch-u', (chLeft + chRight) / 2, by - slitHalf - 100, (chRight - chLeft) / 2, 100, 0),
        makeBoxShape('np-ch-l', (chLeft + chRight) / 2, by + slitHalf + 100, (chRight - chLeft) / 2, 100, 0),
        makeBoxShape('np-back', chRight + wallHalfTh, by, wallHalfTh, 220, 0)
    ];
    const target = { id: 'p1', x: tx, y: ty, vx: 0, vy: 0 };
    assert.equal(hasBossLineOfSight(bx, by, tx, ty, obstacles), true, 'центральный LOS к цели чист');
    assert.equal(
        countBarrelEscapeSpotsForSign(bx, by, target, -1, obstacles),
        0,
        'независимая проверка: все 80 кандидатов стадии A отвергнуты → findBarrelEscapeGoal всегда возвращает null'
    );

    const ai = createBossAiState(0);
    const aiRef = createBossAiState(0);
    const rng = mulberry32(12345);
    const rngRef = mulberry32(12345);
    let stageATicks = 0;
    const retryRecords: Array<{ nowMs: number; retryAtMs: number }> = [];

    for (let i = 1; i <= 360; i++) {
        const nowMs = i * STEP_MS;
        assert.equal(ai.nextBarrelSign, -1, 'очередной ствол остаётся -1 (кандидаты выше проверены именно для -1)');
        const prevRetryAtMs = ai.barrelEscapeRetryAtMs;
        const d = stepBossAi(ai, {
            x: bx,
            y: by,
            rotation: 0,
            nowMs,
            dtSeconds: STEP_SECONDS,
            worldSize: WORLD_SIZE,
            obstacles,
            targets: [target],
            rng
        });
        const dRef = stepBossAi(aiRef, {
            x: bx,
            y: by,
            rotation: 0,
            nowMs,
            dtSeconds: STEP_SECONDS,
            worldSize: WORLD_SIZE,
            obstacles,
            targets: [target],
            rng: rngRef
        });
        // Reference normal AI without stage A intervention: resetting debt to 0 prevents stage A from overriding reference vx/vy.
        aiRef.barrelBlockDebtMs = 0;

        if (ai.barrelEscapeRetryAtMs !== prevRetryAtMs) {
            retryRecords.push({ nowMs, retryAtMs: ai.barrelEscapeRetryAtMs });
        }

        if (ai.barrelBlockDebtMs >= BOSS_BARREL_BLOCK_REPOSITION_MS) {
            stageATicks += 1;
            assert.ok(
                Math.hypot(dRef.vx, dRef.vy) < BOSS_BARREL_REPOSITION_STILL_SPEED,
                'эталонное штатное движение на этих тиках стоит (условие входа в стадию A выполняется)'
            );
            assert.equal(
                d.vx,
                dRef.vx,
                'при goal === null vx решения остаётся штатным (не подменяется направлением +X)'
            );
            assert.equal(d.vy, dRef.vy, 'при goal === null vy решения остаётся штатным');
            assert.equal(ai.barrelRepositioning, false, 'при goal === null barrelRepositioning не включается');
            if (retryRecords.length > 0) {
                assert.equal(ai.barrelEscapeGoalUntilMs, 0, 'после goal === null commit-таймер цели не взводится');
            }
        }
    }

    assert.ok(stageATicks >= 250, `стадия A по долгу активна на большинстве тиков прогона (${stageATicks}/360)`);
    assert.ok(
        retryRecords.length >= 3,
        `неудачный поиск повторяется через интервал retry (${retryRecords.length} поисков вместо >= 3)`
    );
    for (const r of retryRecords) {
        assert.ok(
            Math.abs(r.retryAtMs - (r.nowMs + BOSS_BARREL_ESCAPE_RETRY_MS)) < 1e-6,
            `barrelEscapeRetryAtMs = nowMs + BOSS_BARREL_ESCAPE_RETRY_MS (${r.retryAtMs} vs ${r.nowMs + BOSS_BARREL_ESCAPE_RETRY_MS})`
        );
    }
    for (let k = 1; k < retryRecords.length; k++) {
        const gapMs = retryRecords[k].nowMs - retryRecords[k - 1].nowMs;
        assert.ok(
            gapMs >= BOSS_BARREL_ESCAPE_RETRY_MS - 1e-3,
            `между повторными поисками при goal === null проходит >= BOSS_BARREL_ESCAPE_RETRY_MS (факт ${gapMs.toFixed(2)} мс)`
        );
    }
});
