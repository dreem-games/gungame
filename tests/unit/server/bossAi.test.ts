import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    createBossAiState,
    bossMuzzlePosition,
    findBossPath,
    hasBossLineOfSight,
    isBossFiringSpot,
    isCirclePathClear,
    isSegmentBlocked,
    retargetBossOnHit,
    selectBossTarget,
    stepBossAi,
    type BossAiState,
    type BossMode,
    type BossTargetState
} from '../../../server/bossAi.ts';
import {
    BOSS_BURST_PAUSE_MS,
    BOSS_BURST_SHOTS,
    BOSS_FIRE_INTERVAL_MS,
    BOSS_FIRE_RANGE,
    BOSS_FLUSH_DISTANCE,
    BOSS_MAX_DISTANCE,
    BOSS_MIN_DISTANCE,
    BOSS_MOVE_SPEED,
    BOSS_MUZZLE_LOCAL_X,
    BOSS_MUZZLE_LOCAL_Y,
    BOSS_RADIUS,
    BOSS_RETARGET_COOLDOWN_MS,
    BOSS_SPREAD_RAD,
    BOSS_STEER_SAMPLE_STEP,
    BOSS_ZOMBIE_AGGRO_RANGE,
    STEP_MS,
    STEP_SECONDS,
    WORLD_SIZE
} from '../../../shared/constants.ts';
import {
    bossArmMuzzlePosition,
    borderWallShapes,
    makeBoxShape,
    resolveCircle,
    segmentShapeT,
    type ColliderShape
} from '../../../shared/geometry.ts';
import { mulberry32 } from '../../../shared/rng.ts';

interface RecordedShot {
    x: number;
    y: number;
    angle: number;
    dirX: number;
    dirY: number;
    atMs: number;
    bodyX: number;
    bodyY: number;
    bodyRotation: number;
    barrelSign: -1 | 1;
    armAngle: number;
}

interface SimOutcome {
    x: number;
    y: number;
    rotation: number;
    modes: Set<BossMode>;
    shots: RecordedShot[];
    everBlockedLos: boolean;
    overlapTicks: number;
    maxSpeed: number;
    travelled: number;
    ai: BossAiState;
}

function runSim(opts: {
    bossX: number;
    bossY: number;
    rotation?: number;
    targets: (nowMs: number) => BossTargetState[];
    obstacles?: ColliderShape[];
    durationMs: number;
    seed?: number;
    stopWhen?: (s: { x: number; y: number; nowMs: number; shots: number; canSee: boolean; ai: BossAiState }) => boolean;
}): SimOutcome {
    const worldSize = WORLD_SIZE;
    const obstacles = opts.obstacles ?? borderWallShapes(worldSize);
    const nonBorder = obstacles.filter((s) => !s.id.startsWith('border'));
    const ai = createBossAiState(0);
    const rng = mulberry32(opts.seed ?? 99);
    let x = opts.bossX;
    let y = opts.bossY;
    let rotation = opts.rotation ?? 0;
    const modes = new Set<BossMode>();
    const shots: RecordedShot[] = [];
    let everBlockedLos = false;
    let overlapTicks = 0;
    let maxSpeed = 0;
    let travelled = 0;
    const dtMs = STEP_MS;
    const ticks = Math.ceil(opts.durationMs / dtMs);

    for (let i = 1; i <= ticks; i++) {
        const nowMs = i * dtMs;
        const list = opts.targets(nowMs);
        const d = stepBossAi(ai, {
            x,
            y,
            rotation,
            nowMs,
            dtSeconds: STEP_SECONDS,
            worldSize,
            obstacles,
            targets: list,
            rng
        });
        modes.add(d.mode);
        const speed = Math.hypot(d.vx, d.vy);
        if (speed > maxSpeed) maxSpeed = speed;
        const prevX = x;
        const prevY = y;
        x += d.vx * STEP_SECONDS;
        y += d.vy * STEP_SECONDS;
        const resolved = resolveCircle(x, y, BOSS_RADIUS, obstacles, worldSize);
        x = resolved.x;
        y = resolved.y;
        travelled += Math.hypot(x - prevX, y - prevY);
        rotation = d.rotation;
        if (d.shot) {
            const barrelSign = d.shot.barrelSign;
            assert.ok(barrelSign === -1 || barrelSign === 1, 'ИИ возвращает barrelSign выстрелившего ствола');
            shots.push({
                ...d.shot,
                barrelSign,
                armAngle: d.armAngles[barrelSign === -1 ? 0 : 1],
                atMs: nowMs,
                bodyX: prevX,
                bodyY: prevY,
                bodyRotation: rotation
            });
        }

        for (const s of nonBorder) {
            const reach = s.kind === 'box' ? Math.hypot(s.halfW, s.halfH) : s.r;
            if (Math.hypot(s.x - x, s.y - y) > BOSS_RADIUS + reach + 10) continue;
            if (isSegmentBlocked(x, y, x, y, [s], BOSS_RADIUS - 1)) overlapTicks += 1;
        }

        const target = list.find((t) => t.id === ai.targetId);
        const canSee = target ? hasBossLineOfSight(x, y, target.x, target.y, obstacles) : false;
        if (target && !canSee) everBlockedLos = true;
        if (opts.stopWhen?.({ x, y, nowMs, shots: shots.length, canSee, ai })) break;
    }
    return { x, y, rotation, modes, shots, everBlockedLos, overlapTicks, maxSpeed, travelled, ai };
}

const station = (id: string, x: number, y: number, vx = 0, vy = 0): BossTargetState => ({ id, x, y, vx, vy });

test('bossAi: цель выбирается среди живых видимых, удерживается и сбрасывается при потере цели', () => {
    const obstacles = borderWallShapes(WORLD_SIZE);
    const ai = createBossAiState(0);

    const idle = stepBossAi(ai, {
        x: 2000,
        y: 2000,
        rotation: 0,
        nowMs: 0,
        dtSeconds: STEP_SECONDS,
        worldSize: WORLD_SIZE,
        obstacles,
        targets: [],
        rng: mulberry32(1)
    });
    assert.equal(idle.mode, 'idle');
    assert.equal(idle.vx, 0);
    assert.equal(idle.vy, 0);
    assert.equal(idle.shot, null);

    const targets = [station('far', 2000 + 1200, 2000), station('near', 2000 + 650, 2000)];
    const chosen = selectBossTarget(ai, 2000, 2000, obstacles, targets, 10);
    assert.equal(chosen?.id, 'near');
    assert.equal(ai.targetId, 'near');

    // A new, closer player does not take over the selected target without a hit.
    targets.push(station('closer', 2000 + 620, 2000));
    const kept = selectBossTarget(ai, 2000, 2000, obstacles, targets, 500);
    assert.equal(kept?.id, 'near');

    // Losing the target (death/disconnect) switches to the remaining player on the next tick.
    const afterDeath = stepBossAi(ai, {
        x: 2000,
        y: 2000,
        rotation: 0,
        nowMs: 600,
        dtSeconds: STEP_SECONDS,
        worldSize: WORLD_SIZE,
        obstacles,
        targets: targets.filter((t) => t.id !== 'near'),
        rng: mulberry32(1)
    });
    assert.notEqual(ai.targetId, null);
    assert.ok(ai.targetId !== 'near');
    assert.notEqual(afterDeath.mode, 'idle');

    // A player outside AGGRO still provides a hunt direction; the boss does not stand idle.
    const farOnly = createBossAiState(0);
    const hunted = stepBossAi(farOnly, {
        x: 1000,
        y: 1000,
        rotation: 0,
        nowMs: 0,
        dtSeconds: STEP_SECONDS,
        worldSize: WORLD_SIZE,
        obstacles,
        targets: [station('distant', 1000, 4600)],
        rng: mulberry32(2)
    });
    assert.equal(farOnly.targetId, 'distant');
    assert.ok(hunted.vy > 0, 'охота направлена на удалённого игрока');
});

test('bossAi: смерть/дисконнект цели между think-тиками сразу переключает на живого p2 и чистит targetId при пустом списке', () => {
    const obstacles = borderWallShapes(WORLD_SIZE);
    const ai = createBossAiState(0);
    const p1: BossTargetState = { id: 'p1', x: 2700, y: 3000, vx: 0, vy: 0 }; // 300 px: nearest target
    const p2: BossTargetState = { id: 'p2', x: 3800, y: 3000, vx: 0, vy: 0 }; // 800 px: next visible target
    const base = {
        x: 3000,
        y: 3000,
        rotation: 0,
        dtSeconds: STEP_SECONDS,
        worldSize: WORLD_SIZE,
        obstacles,
        rng: mulberry32(4)
    };

    const first = stepBossAi(ai, { ...base, nowMs: 10, targets: [p1, p2] });
    assert.equal(ai.targetId, 'p1');
    assert.notEqual(first.mode, 'idle');
    assert.ok(
        ai.nextThinkAtMs > 26,
        `nextThinkAtMs в будущем (${ai.nextThinkAtMs}), чтобы проверить пересмотр вне think-тика`
    );

    const second = stepBossAi(ai, { ...base, nowMs: 26, targets: [p2] });
    assert.equal(ai.targetId, 'p2', 'босс в тот же тик переключился на живого p2, а не держит мёртвого p1');
    assert.notEqual(second.mode, 'idle', 'босс не стоит в idle до следующего think-тика');

    const empty = stepBossAi(ai, { ...base, nowMs: 42, targets: [] });
    assert.equal(empty.mode, 'idle');
    assert.equal(ai.targetId, null, 'при исчезновении последней цели ai.targetId очищается в этот же тик');
});

test('bossAi: пустые/невалидные цели до nextThinkAtMs не бросают TypeError, не дают NaN и согласованно ставят targetId=null + idle', () => {
    const obstacles = borderWallShapes(WORLD_SIZE);
    const base = {
        x: 3000,
        y: 3000,
        rotation: 0.2,
        dtSeconds: STEP_SECONDS,
        worldSize: WORLD_SIZE,
        obstacles,
        rng: mulberry32(9)
    };

    const cases: Array<{
        prevId: string | null;
        targets: BossTargetState[];
        zombies?: BossTargetState[];
    }> = [
        { prevId: 'p-gone', targets: [] },
        {
            prevId: 'p-gone',
            targets: [],
            zombies: [
                { id: 'zombie-1', x: 3000 + BOSS_ZOMBIE_AGGRO_RANGE + 500, y: 3000, vx: 0, vy: 0 }, // outside zombie aggro radius
                { id: 'zombie-2', x: 6000, y: 6000, vx: 0, vy: 0 }
            ]
        },
        { prevId: 'zombie-7', targets: [], zombies: [] },
        {
            prevId: null,
            targets: [{ id: 'zombie-9', x: 3050, y: 3000, vx: 0, vy: 0 }]
        }
    ];

    for (const [i, c] of cases.entries()) {
        const ai = createBossAiState(0);
        ai.nextThinkAtMs = 10_000; // before think tick
        ai.targetId = c.prevId;
        const d = stepBossAi(ai, {
            ...base,
            nowMs: 50,
            targets: c.targets,
            ...(c.zombies ? { zombies: c.zombies } : {})
        });
        assert.equal(d.mode, 'idle', `case ${i}: режим idle без цели`);
        assert.equal(d.vx, 0);
        assert.equal(d.vy, 0);
        assert.equal(d.shot, null);
        assert.ok(
            Number.isFinite(d.rotation) && Number.isFinite(d.vx) && Number.isFinite(d.vy),
            `case ${i}: конечные числа`
        );
        assert.equal(ai.targetId, null, `case ${i}: мёртвая/несуществующая цель очищена из ai.targetId в том же тике`);
    }
});

test('bossAi: скрытый ближний игрок проигрывает видимому при первичном выборе', () => {
    const wall = makeBoxShape('bunker-cover', 2400, 2000, 64, 120, 0);
    const obstacles = [...borderWallShapes(WORLD_SIZE), wall];
    const ai = createBossAiState(0);
    // Boss at (2000, 2000): hidden player at (2600, 2000) behind wall x=2400, visible player at (2100, 2350) to the side.
    const chosen = selectBossTarget(
        ai,
        2000,
        2000,
        obstacles,
        [station('hidden', 2600, 2000), station('visible', 2100, 2350)],
        0
    );
    assert.equal(chosen?.id, 'visible');
});

test('bossAi: переключение от попадания — ближайший игрок со стороны прилёта пули, конус и cooldown', () => {
    const targets = [
        station('cur', 3400, 3000), // east: current target
        station('southNear', 3000, 3450), // south: nearest on incoming side
        station('southShooter', 3000, 3900), // south: shooter, but farther than southNear
        station('north', 3000, 2550) // north: opposite side
    ];
    const ai = createBossAiState(0);
    ai.targetId = 'cur';

    // Bullet travels north (dirY = -1), arriving from the south: select the nearest southern player, not simply the shooter.
    const switched = retargetBossOnHit(ai, 1000, 3000, 3000, 0, -1, 'southShooter', targets);
    assert.equal(switched, true);
    assert.equal(ai.targetId, 'southNear');

    // A hit from another player immediately after switching does not change target during cooldown.
    const tooSoon = retargetBossOnHit(ai, 1100, 3000, 3000, 0, 1, 'north', targets);
    assert.equal(tooSoon, false);
    assert.equal(ai.targetId, 'southNear');

    // Another hit from the current target never switches targets.
    ai.retargetReadyAtMs = 0;
    const selfShot = retargetBossOnHit(ai, 1200, 3000, 3000, -1, 0, 'southNear', targets);
    assert.equal(selfShot, false);
    assert.equal(ai.targetId, 'southNear');

    // After cooldown, an empty hit cone selects the living shooter.
    const fallbackToAttacker = retargetBossOnHit(
        ai,
        1000 + BOSS_RETARGET_COOLDOWN_MS + 50,
        3000,
        3000,
        1,
        0,
        'north', // bullet travels east → came from west; western sector empty, shooter north is to the north
        targets
    );
    assert.equal(fallbackToAttacker, true);
    assert.equal(ai.targetId, 'north');

    // A hit from an unknown/already dead shooter with no cone candidates preserves the target without NaN.
    const unknownShooter = retargetBossOnHit(ai, 5000, 3000, 3000, 0, 0, 'ghost', [station('north', 3000, 2550)]);
    assert.equal(unknownShooter, false);
    assert.equal(ai.targetId, 'north');
});

test('bossAi: геометрия двух дул при 0, π/2, π и схождение огня обоих стволов в одну точку', () => {
    const lx = BOSS_MUZZLE_LOCAL_X;
    const ly = BOSS_MUZZLE_LOCAL_Y;
    const top0 = bossMuzzlePosition(1000, 2000, 0, -1);
    const bot0 = bossMuzzlePosition(1000, 2000, 0, 1);
    assert.ok(Math.abs(top0.x - (1000 + lx)) < 1e-9 && Math.abs(top0.y - (2000 - ly)) < 1e-9);
    assert.ok(Math.abs(bot0.x - (1000 + lx)) < 1e-9 && Math.abs(bot0.y - (2000 + ly)) < 1e-9);

    const downTop = bossMuzzlePosition(1000, 2000, Math.PI / 2, -1);
    assert.ok(Math.abs(downTop.x - (1000 + ly)) < 1e-9 && Math.abs(downTop.y - (2000 + lx)) < 1e-6);
    const leftBot = bossMuzzlePosition(1000, 2000, Math.PI, 1);
    assert.ok(Math.abs(leftBot.x - (1000 - lx)) < 1e-6 && Math.abs(leftBot.y - (2000 - ly)) < 1e-6);

    // Stationary target in the open: each shot starts at its barrel's actual muzzle and follows the actual arm angle.
    const targetX = 1000 + 800;
    const targetY = 2000;
    const sim = runSim({
        bossX: 1000,
        bossY: 2000,
        rotation: 0,
        targets: () => [station('t', targetX, targetY)],
        durationMs: 4000
    });
    assert.ok(sim.shots.length >= 10, `ожидались очереди из двух автоматов, получено ${sim.shots.length}`);

    const barrelSigns: number[] = [];
    let maxMiss = 0;
    let sumMiss = 0;
    for (const s of sim.shots) {
        barrelSigns.push(s.barrelSign);
        const m = bossArmMuzzlePosition(s.bodyX, s.bodyY, s.bodyRotation, s.armAngle, s.barrelSign);
        assert.ok(
            Math.hypot(s.x - m.x, s.y - m.y) < 1e-6,
            'выстрел рождается ровно в bossArmMuzzlePosition фактического ствола'
        );
        const armErr = Math.abs(Math.atan2(Math.sin(s.angle - s.armAngle), Math.cos(s.angle - s.armAngle)));
        assert.ok(armErr <= BOSS_SPREAD_RAD + 1e-9, `угол пули в пределах разброса от ствола (${armErr})`);
        // Closest point on the bullet ray to the target center.
        const rx = targetX - s.x;
        const ry = targetY - s.y;
        const proj = rx * s.dirX + ry * s.dirY;
        const closestX = s.x + s.dirX * proj;
        const closestY = s.y + s.dirY * proj;
        const miss = Math.hypot(targetX - closestX, targetY - closestY);
        maxMiss = Math.max(maxMiss, miss);
        sumMiss += miss;
    }
    for (let i = 1; i < barrelSigns.length; i++) {
        assert.notEqual(barrelSigns[i], barrelSigns[i - 1], `стволы должны чередоваться: ${barrelSigns.join(',')}`);
    }
    // Measured at seed 99: maxMiss ≈ 75.5 px, meanMiss ≈ 38.0 px (previously maxMiss = 10.79 < 14, sniper-like).
    const meanMiss = sumMiss / sim.shots.length;
    assert.ok(maxMiss > 14, `разброс должен быть шире прежнего снайперского (<14 px): maxMiss=${maxMiss.toFixed(2)}`);
    assert.ok(maxMiss < 110, `разброс остаётся боевым, а не в пустоту: maxMiss=${maxMiss.toFixed(2)}`);
    assert.ok(meanMiss < 48, `средний промах по стоячей цели остаётся умеренным: meanMiss=${meanMiss.toFixed(2)}`);

    // Bursts are limited to BURST_SHOTS with a BURST_PAUSE_MS pause, leaving a window for return fire/cover.
    // The arm spring can delay an individual burst shot by ~0.1 s, so the eighth-shot window extends by 120 ms.
    const firstBurstCount = sim.shots.filter(
        (s) => s.atMs <= sim.shots[0].atMs + 7 * BOSS_FIRE_INTERVAL_MS + 120
    ).length;
    assert.ok(firstBurstCount <= BOSS_BURST_SHOTS, `в окне первой очереди не больше BURST_SHOTS: ${firstBurstCount}`);
    assert.equal(firstBurstCount, BOSS_BURST_SHOTS);
    const gapAfterBurst = sim.shots[BOSS_BURST_SHOTS].atMs - sim.shots[BOSS_BURST_SHOTS - 1].atMs;
    assert.ok(gapAfterBurst >= BOSS_BURST_PAUSE_MS - 1, `пауза после очереди ${gapAfterBurst} мс`);
});

test('bossAi: не подходит просто так близко — отступает от ближней цели и держит кольцо дистанции', () => {
    const close = runSim({
        bossX: 2000,
        bossY: 3000,
        rotation: 0,
        targets: () => [station('near', 2300, 3000)], // 300 px: closer than BOSS_MIN_DISTANCE
        durationMs: 2500
    });
    const finalCloseDist = Math.hypot(2300 - close.x, 3000 - close.y);
    assert.ok(finalCloseDist > 470, `босс должен отступать от вплотную стоящего игрока, dist=${finalCloseDist}`);
    assert.ok(close.modes.has('engage'));

    const orbit = runSim({
        bossX: 2000,
        bossY: 3000,
        targets: () => [station('band', 2800, 3000)], // 800 px: inside the ring
        durationMs: 3000
    });
    const orbitDist = Math.hypot(2800 - orbit.x, 3000 - orbit.y);
    assert.ok(orbitDist >= BOSS_MIN_DISTANCE * 0.85 && orbitDist <= BOSS_MAX_DISTANCE * 1.15);
    assert.ok(orbit.travelled > 250, `на кольце босс стрейфится, пройдено ${orbit.travelled.toFixed(0)} px`);
    assert.ok(orbit.maxSpeed <= BOSS_MOVE_SPEED + 1e-6, `скорость босса ${orbit.maxSpeed} выше лимита`);
});

test('bossAi: при укрытии игрока обходит бункер и находит прострел (hunt → flush → engage)', () => {
    const bunker = makeBoxShape('bunker-big', 2550, 3000, 64, 220, 0);
    const obstacles = [...borderWallShapes(WORLD_SIZE), bunker];
    const targetX = 3100;
    const targetY = 3000;
    assert.equal(hasBossLineOfSight(2000, 3000, targetX, targetY, obstacles), false);

    const sim = runSim({
        bossX: 2000,
        bossY: 3000,
        obstacles,
        targets: () => [station('hider', targetX, targetY)],
        durationMs: 12_000
    });
    assert.equal(sim.overlapTicks, 0, 'босс не должен проходить сквозь бункер на маршруте обхода');
    assert.ok(sim.everBlockedLos, 'цель изначально пряталась за укрытием');
    assert.ok(sim.modes.has('hunt') || sim.modes.has('flush'), `режимы: ${[...sim.modes].join(',')}`);
    assert.ok(
        sim.modes.has('engage'),
        `после обхода босс вошёл в режим огневого контакта, режимы: ${[...sim.modes].join(',')}`
    );
    assert.ok(sim.shots.length >= 10, `после обхода должна быть стрельба по цели, shots=${sim.shots.length}`);

    // Navigation around cover allowed approaching closer than the normal preferred ring.
    const dAfter = Math.hypot(targetX - sim.x, targetY - sim.y);
    assert.ok(dAfter <= 1250 + BOSS_FLUSH_DISTANCE);
});

test('bossAi: дальний видимый игрок (вне BOSS_FIRE_RANGE) вызывает сближение engage, а не боковой reposition', () => {
    const sim = runSim({
        bossX: 1000,
        bossY: 2000,
        rotation: 0,
        targets: () => [station('farVisible', 3000, 2000)], // 2000 px: LOS clear, but beyond BOSS_FIRE_RANGE
        durationMs: 3000
    });
    assert.ok(hasBossLineOfSight(1000, 2000, 3000, 2000, borderWallShapes(WORLD_SIZE)));
    assert.equal(sim.modes.has('reposition'), false, 'на открытом LOS дальше дальности стрельбы босс не в reposition');
    assert.ok(sim.modes.has('engage'), 'босс в режиме engage');
    const distAfter = Math.hypot(3000 - sim.x, 2000 - sim.y);
    assert.ok(distAfter < 1500, `босс сократил дистанцию с 2000 до ${distAfter.toFixed(0)}`);
});

test('bossAi: isCirclePathClear не ловит ложный t=0 у касающейся стены и не даёт идти сквозь неё; isBossFiringSpot ловит ствол в бункере', () => {
    // Box edge at x = -54: the boss of radius 54 is flush against its right side (center 0).
    const crate = makeBoxShape('touch-crate', -118, 0, 64, 64, 0);
    assert.equal(isCirclePathClear(0, 0, 96, 0, BOSS_RADIUS + 6, [crate]), true, 'от стены вправо свободно');
    assert.equal(isCirclePathClear(0, 0, -96, 0, BOSS_RADIUS + 6, [crate]), false, 'в стену влево заблокировано');

    // Target on +X with LOS: an open cell can fire, but a position with a bunker under the muzzles cannot.
    const tx = 3000 + 900;
    const ty = 3000;
    assert.equal(isBossFiringSpot(3000, 3000, tx, ty, borderWallShapes(WORLD_SIZE)), true);
    // Bunker next to the boss, covering both shoulders when aiming at the target.
    const rot = Math.atan2(ty - 3000, tx - 3000);
    const mTop = bossMuzzlePosition(3000, 3000, rot, -1);
    const mBot = bossMuzzlePosition(3000, 3000, rot, 1);
    const blockTop = makeBoxShape('mt', mTop.x, mTop.y, 50, 50, 0);
    const blockBot = makeBoxShape('mb', mBot.x, mBot.y, 50, 50, 0);
    assert.equal(isBossFiringSpot(3000, 3000, tx, ty, [blockTop, blockBot]), false, 'оба дула перекрыты — не огневая');
    assert.equal(isBossFiringSpot(3000, 3000, tx, ty, [blockBot]), true, 'один свободный ствол позволяет огонь');
    assert.equal(
        isBossFiringSpot(3000, 3000, 3000 + BOSS_FIRE_RANGE + 500, 3000, borderWallShapes(WORLD_SIZE)),
        false,
        'за пределами дальности огня клетка не огневая'
    );
});

test('findBossPath: обходит препятствие без пересечения отрезков пути и ограничен по времени на непроходимой цели', () => {
    const box = makeBoxShape('box-mid', 1500, 1500, 80, 80, 0);
    const obstacles = [...borderWallShapes(WORLD_SIZE), box];
    const path = findBossPath(1000, 1500, 2000, 1500, obstacles, WORLD_SIZE, true);
    assert.ok(Array.isArray(path));
    let px = 1000;
    let py = 1500;
    for (const wp of path) {
        assert.ok(Number.isFinite(wp.x) && Number.isFinite(wp.y));
        assert.equal(isSegmentBlocked(px, py, wp.x, wp.y, [box], BOSS_RADIUS), false);
        px = wp.x;
        py = wp.y;
    }

    // Target inside an enclosed box with a gap narrower than the boss body: search terminates and returns a valid array.
    const sealed = [
        makeBoxShape('w1', 3000, 2700, 200, 20, 0),
        makeBoxShape('w2', 3000, 3300, 200, 20, 0),
        makeBoxShape('w3', 2700, 3000, 20, 200, 0),
        makeBoxShape('w4a', 3300, 2860, 20, 60, 0),
        makeBoxShape('w4b', 3300, 3140, 20, 60, 0)
    ];
    const sealedObs = [...borderWallShapes(WORLD_SIZE), ...sealed];
    const sealedPath = findBossPath(2400, 3000, 3000, 3000, sealedObs, WORLD_SIZE, false);
    assert.ok(Array.isArray(sealedPath));
});

const naiveCirclePathClear = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    radius: number,
    obstacles: readonly ColliderShape[]
): boolean => {
    const dist = Math.hypot(x1 - x0, y1 - y0);
    const steps = Math.max(1, Math.ceil(dist / BOSS_STEER_SAMPLE_STEP));
    for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const px = x0 + (x1 - x0) * t;
        const py = y0 + (y1 - y0) * t;
        for (const s of obstacles) {
            if (segmentShapeT(s, px, py, px, py, radius) !== null) return false;
        }
    }
    return true;
};
const naiveSegmentBlocked = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    shapes: readonly ColliderShape[],
    pad: number
): boolean => {
    for (const s of shapes) {
        if (segmentShapeT(s, x0, y0, x1, y1, pad) !== null) return true;
    }
    return false;
};

test('broadphase эквивалентность: isCirclePathClear и isSegmentBlocked бит-в-бит совпадают с наивным перебором', () => {
    const rng = mulberry32(20261229);
    let circleTrue = 0;
    let circleFalse = 0;
    let segTrue = 0;
    let segFalse = 0;
    const N = 30_000;
    for (let iter = 0; iter < N; iter++) {
        const x0 = (rng() - 0.5) * 1200;
        const y0 = (rng() - 0.5) * 1200;
        const kind = iter % 4;
        const spread = kind === 0 ? 30 : kind === 1 ? 200 : kind === 2 ? 4000 : 0;
        const dx = spread === 0 ? 0 : (rng() - 0.5) * spread * 2;
        const dy = spread === 0 ? 0 : (rng() - 0.5) * spread * 2;
        const x1 = x0 + dx;
        const y1 = y0 + dy;
        const radius = [0, 2, 10, 42, 60, 90][iter % 6];
        const segPad = [0, 1, 2, 5, 30][iter % 5];
        const shapes: ColliderShape[] = [];
        const nShapes = iter % 3 === 0 ? 1 + Math.floor(rng() * 2) : 2 + Math.floor(rng() * 9);
        for (let k = 0; k < nShapes; k++) {
            let sx: number;
            let sy: number;
            if (k % 2 === 0) {
                // Place the shape near the expanded segment boundary (including tangencies to rotated box corners).
                const t = rng();
                const offA = (rng() - 0.5) * 2;
                const bound = radius + segPad + 80;
                sx = x0 + dx * t + offA * bound;
                sy = y0 + dy * t + (rng() - 0.5) * 2 * bound;
            } else {
                sx = (rng() - 0.5) * 2000;
                sy = (rng() - 0.5) * 2000;
            }
            if (rng() < 0.75) {
                shapes.push(makeBoxShape(`b${k}`, sx, sy, 20 + rng() * 100, 20 + rng() * 100, rng() * Math.PI * 2));
            } else {
                shapes.push({
                    id: `c${k}`,
                    kind: 'circle',
                    x: sx,
                    y: sy,
                    halfW: 0,
                    halfH: 0,
                    angle: 0,
                    r: 15 + rng() * 60
                });
            }
        }
        const cOpt = isCirclePathClear(x0, y0, x1, y1, radius, shapes);
        const cRef = naiveCirclePathClear(x0, y0, x1, y1, radius, shapes);
        const sOpt = isSegmentBlocked(x0, y0, x1, y1, shapes, segPad);
        const sRef = naiveSegmentBlocked(x0, y0, x1, y1, shapes, segPad);
        assert.equal(cOpt, cRef, `isCirclePathClear совпал с эталоном на iter=${iter}`);
        assert.equal(sOpt, sRef, `isSegmentBlocked совпал с эталоном на iter=${iter}`);
        if (cRef) circleTrue++;
        else circleFalse++;
        if (sRef) segTrue++;
        else segFalse++;
    }
    assert.ok(
        circleTrue > 100 && circleFalse > 1000,
        `оба исхода isCirclePathClear покрыты (${circleTrue}/${circleFalse})`
    );
    assert.ok(segTrue > 1000 && segFalse > 1000, `оба исхода isSegmentBlocked покрыты (${segTrue}/${segFalse})`);
});
