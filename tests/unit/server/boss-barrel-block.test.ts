import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { isSegmentBlocked, stepBossAi, createBossAiState } from '../../../server/bossAi.ts';
import { World } from '../../../server/World.ts';
import {
    BOSS_ARM_MAX_FIRE_OMEGA,
    BOSS_FIRE_ANGLE_TOLERANCE,
    BOSS_SPREAD_RAD,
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
            targets: [{ id: 'p1', x: TRAP_TARGET_X, y: TRAP_TARGET_Y, vx: 0, vy: 0 }],
            rng
        });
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
    // Два высоких боковых бокса закрывают оба плеча/ствола, оставляя узкий коридор для линии центра y = 3000.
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
        // Периодические боковые рывки цели каждые 0.6 с по 250 мс.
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
