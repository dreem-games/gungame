import assert from 'node:assert/strict';
import test from 'node:test';

import {
    advanceZombieBossStridePhase,
    createZombieBossAiState,
    recordZombieBossBigHit,
    stepZombieBossAi,
    strideSurgeMultiplier,
    zombieBossStage,
    type ZombieBossAiInput,
    type ZombieBossAiState,
    type ZombieBossMode,
    type ZombieBossTarget
} from '../../../server/zombieBossAi.ts';
import {
    RUN_SPEED,
    STEP_MS,
    STEP_SECONDS,
    WALK_SPEED,
    WORLD_SIZE,
    ZB_BIG_HIT_DAMAGE,
    ZB_BULL_COOLDOWN_MS,
    ZB_BULL_LOCK_MS,
    ZB_BULL_SPEED,
    ZB_BULL_WINDUP_MS,
    ZB_BURST_COOLDOWN_MS,
    ZB_BURST_MS,
    ZB_CHASE_STOP_DIST,
    ZB_DODGE_COOLDOWN_MS,
    ZB_DODGE_MS,
    ZB_DODGE_SPEED,
    ZB_GRENADE_DODGE_DIST,
    ZB_LUNGE_COOLDOWN_MS,
    ZB_LUNGE_MS,
    ZB_LUNGE_SPEED,
    ZB_LUNGE_WINDUP_MS,
    ZB_MELEE_INTERVAL_MS,
    ZB_MELEE_WINDUP_MS,
    ZB_MELEE_WINDUP_SPEED,
    ZB_POST_RUN_NO_DASH_MS,
    ZOMBIE_BOSS_BULL_SURGE_AMP,
    ZOMBIE_BOSS_CHASE_SPEED,
    ZOMBIE_BOSS_REST_PHASE_U,
    ZOMBIE_BOSS_RUN_SPEED,
    ZOMBIE_BOSS_RUN_STRIDE_PERIOD_PX,
    ZOMBIE_BOSS_RUN_SURGE_AMP,
    ZOMBIE_BOSS_STAGE2_RATIO,
    ZOMBIE_BOSS_STAGE3_RATIO,
    ZOMBIE_BOSS_STAGE4_RATIO,
    ZOMBIE_BOSS_WALK_SPEED,
    ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX,
    ZOMBIE_BOSS_WALK_SURGE_AMP
} from '../../../shared/constants.ts';
import type { ColliderShape, Point } from '../../../shared/geometry.ts';
import { makeBoxShape } from '../../../shared/geometry.ts';
import { mulberry32 } from '../../../shared/rng.ts';

interface Pose {
    x: number;
    y: number;
    rotation: number;
}

function inputAt(nowMs: number, patch: Partial<ZombieBossAiInput> = {}): ZombieBossAiInput {
    return {
        x: 0,
        y: 0,
        rotation: 0,
        nowMs,
        dtSeconds: STEP_SECONDS,
        stage: 1,
        worldSize: WORLD_SIZE,
        obstacles: [],
        targets: [{ id: 'p1', x: 800, y: 0 }],
        grenades: [],
        movedSinceLastStepPx: 0,
        rng: mulberry32(123),
        ...patch
    };
}

function simStep(
    ai: ZombieBossAiState,
    pose: Pose,
    nowMs: number,
    prevMovedPx: number,
    patch: Partial<ZombieBossAiInput> = {}
): { d: ReturnType<typeof stepZombieBossAi>; movedPx: number } {
    const prevX = pose.x;
    const prevY = pose.y;
    const d = stepZombieBossAi(
        ai,
        inputAt(nowMs, {
            x: pose.x,
            y: pose.y,
            rotation: pose.rotation,
            movedSinceLastStepPx: prevMovedPx,
            ...patch
        })
    );
    pose.x += d.vx * STEP_SECONDS;
    pose.y += d.vy * STEP_SECONDS;
    pose.rotation = d.rotation;
    const movedPx = Math.hypot(pose.x - prevX, pose.y - prevY);
    // As in World after Engine.update: advance phase by actual distance this tick using the period of the mode that set velocity.
    advanceZombieBossStridePhase(ai, d.mode, movedPx);
    return { d, movedPx };
}

// Average ground speed over N full phase cycles (Δphase = N), linearly interpolating the phase crossing.
function measureDistanceMeanOverCycles(
    ai: ZombieBossAiState,
    pose: Pose,
    periodPx: number,
    patchForTick: (tickIndex: number, pose: Pose) => Partial<ZombieBossAiInput>,
    cycles: number
): number {
    const startPhase = ai.stridePhaseCycles;
    const targetPhase = startPhase + cycles;
    let prevPhase = startPhase;
    let nowMs = 0;
    for (let i = 0; i < 20000; i++) {
        const prevPoseX = pose.x;
        const prevPoseY = pose.y;
        const d = stepZombieBossAi(
            ai,
            inputAt(nowMs, { x: pose.x, y: pose.y, rotation: pose.rotation, ...patchForTick(i, pose) })
        );
        pose.x += d.vx * STEP_SECONDS;
        pose.y += d.vy * STEP_SECONDS;
        pose.rotation = d.rotation;
        const movedPx = Math.hypot(pose.x - prevPoseX, pose.y - prevPoseY);
        advanceZombieBossStridePhase(ai, d.mode, movedPx);
        const nextPhase = ai.stridePhaseCycles;
        if (nextPhase >= targetPhase) {
            const frac = nextPhase > prevPhase ? (targetPhase - prevPhase) / (nextPhase - prevPhase) : 1;
            const elapsedSec = (i + frac) * STEP_SECONDS;
            return (cycles * periodPx) / elapsedSec;
        }
        prevPhase = nextPhase;
        nowMs += STEP_MS;
    }
    throw new Error('Не удалось дойти до целевого числа фазовых циклов за 20000 тиков');
}

test('zombieBossStage и порог крупного урона: точные границы стадий и ZB_BIG_HIT_DAMAGE', () => {
    assert.equal(zombieBossStage(1), 1);
    assert.equal(zombieBossStage(ZOMBIE_BOSS_STAGE2_RATIO + 1e-6), 1);
    assert.equal(zombieBossStage(ZOMBIE_BOSS_STAGE2_RATIO), 2);
    assert.equal(zombieBossStage(ZOMBIE_BOSS_STAGE3_RATIO + 1e-6), 2);
    assert.equal(zombieBossStage(ZOMBIE_BOSS_STAGE3_RATIO), 3);
    assert.equal(zombieBossStage(ZOMBIE_BOSS_STAGE4_RATIO + 1e-6), 3);
    assert.equal(zombieBossStage(ZOMBIE_BOSS_STAGE4_RATIO), 4);
    assert.equal(zombieBossStage(0.1), 4);

    const ai = createZombieBossAiState(0);
    recordZombieBossBigHit(ai, ZB_BIG_HIT_DAMAGE - 1, 100, { x: 1, y: 0 });
    assert.ok(ai.bigHitAtMs < 0, 'урон ниже порога крупного не даёт стимула уворота');
    recordZombieBossBigHit(ai, ZB_BIG_HIT_DAMAGE, 120, { x: 0, y: 2 }, 'blast');
    assert.equal(ai.bigHitAtMs, 120);
    assert.equal(ai.bigHitDirX, 0);
    assert.equal(ai.bigHitDirY, 1);
    assert.equal(ai.bigHitKind, 'blast');
});

test('Стадия 1: средняя скорость ходьбы между шагом и бегом героя; melee — один zombieAttack и один удар на замах', () => {
    const walkAi = createZombieBossAiState(0);
    const pose: Pose = { x: 0, y: 0, rotation: 0 };
    let moved = 0;
    for (let i = 0; i < 120; i++) {
        const r = simStep(walkAi, pose, i * STEP_MS, moved, {
            stage: 1,
            targets: [{ id: 'p1', x: 10000, y: 0 }]
        });
        moved = r.movedPx;
        assert.equal(r.d.mode, 'chase');
        assert.equal(r.d.windupAngle, null);
    }
    const mean = pose.x / 2;
    assert.ok(
        mean > WALK_SPEED && mean < RUN_SPEED,
        `средняя скорость ${mean.toFixed(1)} в (${WALK_SPEED}, ${RUN_SPEED})`
    );
    assert.ok(Math.abs(mean - ZOMBIE_BOSS_WALK_SPEED) < ZOMBIE_BOSS_WALK_SPEED * 0.05, `около 350: ${mean.toFixed(1)}`);

    const meleeAi = createZombieBossAiState(0);
    const mPose: Pose = { x: 0, y: 0, rotation: 0 };
    let mMoved = 0;
    let windups = 0;
    let strikes = 0;
    let windupAtMs = 0;
    let strikeAtMs = 0;
    for (let i = 0; i < 60; i++) {
        const nowMs = i * STEP_MS;
        const r = simStep(meleeAi, mPose, nowMs, mMoved, {
            stage: 1,
            targets: [{ id: 'p1', x: 120, y: 0 }]
        });
        mMoved = r.movedPx;
        if (meleeAi.mode === 'meleeWindup' && r.d.windupAngle === null) {
            assert.ok(
                Math.abs(Math.hypot(r.d.vx, r.d.vy) - ZB_MELEE_WINDUP_SPEED) < 1e-6 || Math.hypot(r.d.vx, r.d.vy) === 0,
                'во время замаха melee босс либо подшагивает с ZB_MELEE_WINDUP_SPEED, либо стоит у препятствия'
            );
        }
        if (r.d.windupAngle !== null) {
            windups += 1;
            windupAtMs = nowMs;
            assert.equal(meleeAi.mode, 'meleeWindup');
        }
        if (r.d.meleeStrikeTargetId !== null) {
            strikes += 1;
            strikeAtMs = nowMs;
            assert.equal(r.d.meleeStrikeTargetId, 'p1');
        }
    }
    assert.equal(windups, 2, 'за 1 с два замаха при каденсе ZB_MELEE_INTERVAL_MS = 680 мс');
    assert.equal(strikes, 2, 'ровно один щелчок удара на каждый из двух замахов');
    assert.ok(
        strikeAtMs - windupAtMs >= ZB_MELEE_WINDUP_MS - STEP_MS - 1e-3,
        `удар после замаха: ${strikeAtMs - windupAtMs} мс`
    );

    // Windup stepping heads toward the target in the open and is blocked by a wall in its path.
    {
        const subAi = createZombieBossAiState(0);
        const startD = stepZombieBossAi(subAi, inputAt(0, { targets: [{ id: 'p1', x: 150, y: 50 }] }));
        assert.equal(startD.mode, 'meleeWindup');
        const openD = stepZombieBossAi(
            subAi,
            inputAt(STEP_MS, { rotation: startD.rotation, targets: [{ id: 'p1', x: 150, y: 50 }] })
        );
        const targetAng = Math.atan2(50, 150);
        assert.ok(
            Math.abs(Math.hypot(openD.vx, openD.vy) - ZB_MELEE_WINDUP_SPEED) < 1e-6,
            `скорость подшага замаха = ${ZB_MELEE_WINDUP_SPEED}: ${Math.hypot(openD.vx, openD.vy)}`
        );
        const moveAng = Math.atan2(openD.vy, openD.vx);
        assert.ok(Math.abs(moveAng - targetAng) < 1e-6, 'вектор подшага направлен точно на цель');
        const blockWall = makeBoxShape('windup-block', 56, 18, 6, 80, 0);
        const blockedD = stepZombieBossAi(
            subAi,
            inputAt(2 * STEP_MS, {
                rotation: openD.rotation,
                obstacles: [blockWall],
                targets: [{ id: 'p1', x: 150, y: 50 }]
            })
        );
        assert.equal(
            Math.hypot(blockedD.vx, blockedD.vy),
            0,
            'подшаг замаха не идёт сквозь препятствие перед корпусом'
        );
    }

    // Melee cadence: next windup starts ZB_MELEE_INTERVAL_MS (680 ms) after the previous start, not 240+680.
    const cadAi = createZombieBossAiState(0);
    const cPose: Pose = { x: 0, y: 0, rotation: 0 };
    let cMoved = 0;
    const windupTimes: number[] = [];
    const strikeTimes: number[] = [];
    for (let i = 0; i < 80; i++) {
        const tMs = i * STEP_MS;
        const r = simStep(cadAi, cPose, tMs, cMoved, { stage: 1, targets: [{ id: 'p1', x: 120, y: 0 }] });
        cMoved = r.movedPx;
        if (r.d.windupAngle !== null) windupTimes.push(tMs);
        if (r.d.meleeStrikeTargetId !== null) strikeTimes.push(tMs);
    }
    assert.equal(windupTimes.length, 2, 'за 80 тиков (~1.32 с) ровно 2 замаха melee при интервале 680 мс');
    assert.ok(
        Math.abs(windupTimes[1] - windupTimes[0] - ZB_MELEE_INTERVAL_MS) <= STEP_MS + 0.01,
        `период замахов ~${ZB_MELEE_INTERVAL_MS} мс, факт ${(windupTimes[1] - windupTimes[0]).toFixed(2)} мс`
    );
    for (let k = 0; k < strikeTimes.length; k++) {
        assert.ok(
            strikeTimes[k] - windupTimes[k] >= ZB_MELEE_WINDUP_MS - STEP_MS - 1e-3,
            `каждый щелчок строго после замаха (замах ${windupTimes[k]}, щелчок ${strikeTimes[k]})`
        );
    }

    // A melee path blocked by cover does not start a windup through the wall.
    const blockedAi = createZombieBossAiState(0);
    const wall: ColliderShape = makeBoxShape('bunker-1', 60, 0, 20, 60, 0);
    const dBlocked = stepZombieBossAi(
        blockedAi,
        inputAt(0, { stage: 1, obstacles: [wall], targets: [{ id: 'p1', x: 120, y: 0 }] })
    );
    assert.equal(dBlocked.windupAngle, null, 'без LOS melee-замах не стартует');
    assert.equal(blockedAi.mode, 'chase');
});

test('chase стоп в ZB_CHASE_STOP_DIST только при чистом melee LOS; при закрытом LOS босс идёт в обход по navDirection', () => {
    // (a) LOS clear, melee on cooldown (isolate chase stop from windup): stand within ZB_CHASE_STOP_DIST.
    const stopAi = createZombieBossAiState(0);
    stopAi.nextMeleeAtMs = 1_000_000;
    const dStop = stepZombieBossAi(
        stopAi,
        inputAt(0, {
            x: 2000,
            y: 2000,
            obstacles: [],
            targets: [{ id: 'p1', x: 2000 + ZB_CHASE_STOP_DIST - 2, y: 2000 }]
        })
    );
    assert.equal(dStop.mode, 'chase');
    assert.equal(dStop.vx, 0, 'при чистом LOS внутри ZB_CHASE_STOP_DIST босс не двигается по X');
    assert.equal(dStop.vy, 0, 'при чистом LOS внутри ZB_CHASE_STOP_DIST босс не двигается по Y');
    assert.equal(dStop.windupAngle, null);

    // Just beyond stop distance with clear LOS, normal chase has nonzero speed.
    const dOutside = stepZombieBossAi(
        stopAi,
        inputAt(STEP_MS, {
            x: 2000,
            y: 2000,
            obstacles: [],
            targets: [{ id: 'p1', x: 2000 + ZB_CHASE_STOP_DIST + 1, y: 2000 }]
        })
    );
    assert.ok(Math.hypot(dOutside.vx, dOutside.vy) > 0, 'за пределами ZB_CHASE_STOP_DIST погоня двигается');

    // (b) A 32×256 thin wall between boss (54 px from its face, no body overlap) and target (dist 119 <= 122):
    // NO chaseStop, no melee through the wall, nonzero velocity follows the A* navDirection path.
    const wall: ColliderShape = makeBoxShape('thinWall-test', 2070, 2000, 16, 128, 0);
    const navAi = createZombieBossAiState(0);
    const pose: Pose = { x: 2000, y: 2000, rotation: 0 };
    const target: ZombieBossTarget = { id: 'p1', x: 2119, y: 2000 };
    assert.ok(Math.hypot(target.x - pose.x, target.y - pose.y) <= ZB_CHASE_STOP_DIST);

    const first = simStep(navAi, pose, 0, 0, { stage: 1, obstacles: [wall], targets: [target] });
    assert.equal(first.d.mode, 'chase', 'сквозь стену melee не стартует — режим остаётся chase');
    assert.equal(first.d.windupAngle, null);
    assert.equal(first.d.meleeStrikeTargetId, null);
    assert.ok(
        Math.hypot(first.d.vx, first.d.vy) > 100,
        `при закрытом LOS внутри ZB_CHASE_STOP_DIST скорость ненулевая: ${Math.hypot(first.d.vx, first.d.vy).toFixed(1)}`
    );
    assert.ok(navAi.path.length > 0, 'navDirection построил A* путь в обход стены, а не остался в chaseStop');

    let nowMs = STEP_MS;
    let moved = first.movedPx;
    let windups = 0;
    let strikes = 0;
    for (let t = 1; t < 600; t++) {
        const r = simStep(navAi, pose, nowMs, moved, { stage: 1, obstacles: [wall], targets: [target] });
        moved = r.movedPx;
        if (r.d.windupAngle !== null) windups += 1;
        if (r.d.meleeStrikeTargetId === target.id) strikes += 1;
        nowMs += STEP_MS;
    }
    assert.ok(windups >= 1, `босс обошёл стену и получил прострел для melee-замаха (замахов: ${windups})`);
    assert.ok(strikes >= 1, `босс нанёс melee-удар после обхода стены (ударов: ${strikes})`);
});

test('Run lockout: после бега ни выпад, ни уворот не стартуют до runLockUntilMs; во время бега уворот не прерывает рывок', () => {
    const ai = createZombieBossAiState(0);
    const pose: Pose = { x: 0, y: 0, rotation: 0 };
    let nowMs = 0;
    let moved = 0;

    const first = simStep(ai, pose, nowMs, 0, { stage: 3, targets: [{ id: 'p1', x: 600, y: 0 }] });
    assert.equal(first.d.mode, 'burst', 'при dist 600 > 300 начинается беговой burst');
    const burstSpeed0 = Math.hypot(first.d.vx, first.d.vy);
    assert.ok(burstSpeed0 > RUN_SPEED, 'скорость burst быстрее бега игрока');
    assert.ok(
        Math.abs(burstSpeed0 - ZOMBIE_BOSS_RUN_SPEED) < 1e-6,
        `рывок идёт ровно на ZOMBIE_BOSS_RUN_SPEED=${ZOMBIE_BOSS_RUN_SPEED}: ${burstSpeed0.toFixed(3)}`
    );

    // Burst does not stop at the target: even inside ZB_CHASE_STOP_DIST (80 px), each burst tick surges at 656..984.
    const closeAi = createZombieBossAiState(0);
    closeAi.mode = 'burst';
    closeAi.modeUntilMs = ZB_BURST_MS;
    const closePose: Pose = { x: 0, y: 0, rotation: 0 };
    for (let i = 0; i < 10; i++) {
        const phaseBefore = closeAi.stridePhaseCycles;
        const r = stepZombieBossAi(
            closeAi,
            inputAt(i * STEP_MS, { x: closePose.x, y: 0, stage: 2, targets: [{ id: 'p1', x: 80, y: 0 }] })
        );
        assert.equal(r.mode, 'burst');
        const speed = Math.hypot(r.vx, r.vy);
        const expected = ZOMBIE_BOSS_RUN_SPEED * strideSurgeMultiplier(phaseBefore, ZOMBIE_BOSS_RUN_SURGE_AMP);
        assert.ok(Math.abs(speed - expected) < 1e-6, `сурж burst на фазе ${phaseBefore}: ${speed} ≈ ${expected}`);
        assert.ok(speed >= 655 && speed <= 985, `скорость burst в [656, 984] и не падает до 0: ${speed}`);
        closePose.x += r.vx * STEP_SECONDS;
        advanceZombieBossStridePhase(closeAi, r.mode, speed * STEP_SECONDS);
    }
    moved = first.movedPx;
    nowMs += STEP_MS;

    for (let guard = 0; guard < 120 && ai.mode === 'burst'; guard++) {
        const r = simStep(ai, pose, nowMs, moved, {
            stage: 3,
            targets: [{ id: 'p1', x: pose.x + 600, y: pose.y }]
        });
        moved = r.movedPx;
        nowMs += STEP_MS;
    }
    assert.equal(ai.mode, 'chase', 'burst завершился по таймеру ZB_BURST_MS');
    const burstEndNow = nowMs - STEP_MS;
    assert.ok(
        burstEndNow >= ZB_BURST_MS - 0.01 && burstEndNow <= ZB_BURST_MS + STEP_MS,
        `длительность burst ${burstEndNow} мс`
    );
    const lockUntil = ai.runLockUntilMs;
    assert.ok(lockUntil > nowMs, `runLockUntilMs (${lockUntil}) ещё в будущем (now=${nowMs})`);
    assert.ok(lockUntil <= nowMs + ZB_POST_RUN_NO_DASH_MS);

    // Keep target at 280 (lunge zone, outside melee and burst), with a big-hit stimulus and nearby grenade each tick.
    while (nowMs < lockUntil) {
        const r = stepZombieBossAi(
            ai,
            inputAt(nowMs, {
                x: pose.x,
                y: pose.y,
                rotation: pose.rotation,
                stage: 3,
                targets: [{ id: 'p1', x: pose.x + 280, y: pose.y }],
                grenades: [{ x: pose.x + 150, y: pose.y }]
            })
        );
        recordZombieBossBigHit(ai, ZB_BIG_HIT_DAMAGE, nowMs, { x: 1, y: 0 });
        assert.equal(r.mode, 'chase', `на ${nowMs.toFixed(1)} режим остаётся chase, а не ${r.mode}`);
        assert.equal(r.windupAngle, null, 'ни замаха выпада, ни замаха melee во время пост-бегового локаута');
        assert.ok(ai.zbLastDodgeAtMs < 0, 'уворот не выполнялся');
        nowMs += STEP_MS;
    }
    // First tick at/after runLockUntilMs: ready stimuli trigger a dodge or lunge.
    recordZombieBossBigHit(ai, ZB_BIG_HIT_DAMAGE, nowMs, { x: 1, y: 0 });
    const unlocked = stepZombieBossAi(
        ai,
        inputAt(nowMs, {
            x: pose.x,
            y: pose.y,
            rotation: pose.rotation,
            stage: 3,
            targets: [{ id: 'p1', x: pose.x + 280, y: pose.y }],
            grenades: [{ x: pose.x + 150, y: pose.y }]
        })
    );
    assert.ok(
        unlocked.mode === 'dodge' || unlocked.mode === 'lungeWindup',
        `после снятия локаута доступен dodge или lunge: ${unlocked.mode}`
    );

    // Separately test a lunge without grenades/big hits exactly at runLockUntilMs.
    const lAi = createZombieBossAiState(0);
    lAi.runLockUntilMs = 500;
    lAi.dodgeReadyAtMs = 5000;
    const lTarget = [{ id: 'p1', x: 280, y: 0 }];
    const beforeLock = stepZombieBossAi(lAi, inputAt(499, { stage: 3, targets: lTarget }));
    assert.equal(beforeLock.mode, 'chase');
    const afterLock = stepZombieBossAi(lAi, inputAt(500, { stage: 3, targets: lTarget }));
    assert.equal(afterLock.mode, 'lungeWindup');
    assert.notEqual(afterLock.windupAngle, null);

    // Dodge does NOT interrupt an active burst, even after runLockUntilMs with a fresh stimulus.
    const bAi = createZombieBossAiState(0);
    bAi.mode = 'burst';
    bAi.modeUntilMs = 1000;
    bAi.runLockUntilMs = 0;
    recordZombieBossBigHit(bAi, ZB_BIG_HIT_DAMAGE, 500, { x: 1, y: 0 });
    const duringBurst = stepZombieBossAi(bAi, inputAt(500, { stage: 3, targets: [{ id: 'p1', x: 900, y: 0 }] }));
    assert.equal(duringBurst.mode, 'burst', 'уворот не срывает идущий бег');
});

test('Боковой уворот: поперёк пули на большой урон, прочь от гранаты и прочь от взрыва; кулдаун и дальность гранаты', () => {
    const bulletAi = createZombieBossAiState(0);
    recordZombieBossBigHit(bulletAi, ZB_BIG_HIT_DAMAGE + 15, 100, { x: 1, y: 0 }, 'projectile');
    const dBullet = stepZombieBossAi(bulletAi, inputAt(100, { stage: 3, targets: [{ id: 'p1', x: 800, y: 0 }] }));
    assert.equal(dBullet.mode, 'dodge');
    assert.ok(Math.abs(dBullet.vx) < 1e-6, `боковой уворот перпендикулярен пуле +X: vx=${dBullet.vx}`);
    assert.ok(Math.abs(Math.abs(dBullet.vy) - ZB_DODGE_SPEED) < 1e-6, `скорость уворота ${dBullet.vy}`);
    assert.equal(dBullet.rotation, 0, 'корпус остаётся развёрнут к цели во время бокового уворота');
    assert.equal(bulletAi.dodgeReadyAtMs, 100 + ZB_DODGE_COOLDOWN_MS);

    // Cooldown blocks another dodge immediately after the dodge dash ends.
    const afterAi = createZombieBossAiState(0);
    afterAi.dodgeReadyAtMs = 100 + ZB_DODGE_COOLDOWN_MS;
    afterAi.mode = 'dodge';
    afterAi.modeUntilMs = 100 + ZB_DODGE_MS;
    afterAi.dodgeDirX = 0;
    afterAi.dodgeDirY = 1;
    recordZombieBossBigHit(afterAi, ZB_BIG_HIT_DAMAGE + 15, 100 + ZB_DODGE_MS, { x: 1, y: 0 });
    const cooldownBlocked = stepZombieBossAi(
        afterAi,
        inputAt(100 + ZB_DODGE_MS, { stage: 3, targets: [{ id: 'p1', x: 800, y: 0 }] })
    );
    assert.notEqual(cooldownBlocked.mode, 'dodge', 'во время кулдауна повторный уворот не запускается');

    const grenadeAi = createZombieBossAiState(0);
    const dGrenade = stepZombieBossAi(
        grenadeAi,
        inputAt(200, {
            stage: 3,
            targets: [{ id: 'p1', x: 800, y: 0 }],
            grenades: [{ x: 200, y: 0 }] // grenade on the right (+X) -> move left (-X)
        })
    );
    assert.equal(dGrenade.mode, 'dodge');
    assert.ok(dGrenade.vx < -ZB_DODGE_SPEED * 0.8, `уворот от гранаты прочь от неё: vx=${dGrenade.vx.toFixed(1)}`);

    const farGrenadeAi = createZombieBossAiState(0);
    const dFar = stepZombieBossAi(
        farGrenadeAi,
        inputAt(200, {
            stage: 3,
            targets: [{ id: 'p1', x: 800, y: 0 }],
            grenades: [{ x: ZB_GRENADE_DODGE_DIST + 60, y: 0 }]
        })
    );
    assert.notEqual(dFar.mode, 'dodge', 'далёкая граната за пределами ZB_GRENADE_DODGE_DIST не вызывает уворот');

    const blastAi = createZombieBossAiState(0);
    const away = { x: -0.6, y: -0.8 };
    recordZombieBossBigHit(blastAi, 80, 300, away, 'blast');
    const dBlast = stepZombieBossAi(blastAi, inputAt(300, { stage: 4, targets: [{ id: 'p1', x: 800, y: 0 }] }));
    assert.equal(dBlast.mode, 'dodge');
    assert.ok(dBlast.vx * away.x + dBlast.vy * away.y > 0, 'от взрыва босс уходит от эпицентра, а не поперёк');

    // Stages 1 and 2 do not dodge stimuli.
    for (const st of [1, 2] as const) {
        const lowAi = createZombieBossAiState(0);
        recordZombieBossBigHit(lowAi, 100, 10, { x: 1, y: 0 });
        const dLow = stepZombieBossAi(lowAi, inputAt(10, { stage: st }));
        assert.notEqual(dLow.mode, 'dodge');
    }
});

test('Выпад стадии 3: замах с событием один раз, лок направления во второй половине, путь ~400 px, кулдаун', () => {
    const ai = createZombieBossAiState(0);
    const pose: Pose = { x: 0, y: 0, rotation: 0 };
    let moved = 0;
    let nowMs = 0;
    let lungeWindupTicks = 0;
    let lungeWindupEvents = 0;
    let lungeTravelPx = 0;
    let sawLunge = false;
    let lockedAngle: number | null = null;

    for (let i = 0; i < 60; i++) {
        // Target starts on the right, then moves sideways midway through the second half of windup; lunge follows the old lock.
        const target: ZombieBossTarget =
            ai.mode === 'lungeWindup' && nowMs - ai.windupStartMs >= ZB_LUNGE_WINDUP_MS / 2
                ? { id: 'p1', x: 300, y: 220 }
                : { id: 'p1', x: 300, y: 0 };
        const r = simStep(ai, pose, nowMs, moved, { stage: 3, targets: [target] });
        moved = r.movedPx;
        if (r.d.mode === 'lungeWindup') {
            lungeWindupTicks += 1;
            if (r.d.windupAngle !== null) lungeWindupEvents += 1;
        }
        if (r.d.mode === 'lunge') {
            sawLunge = true;
            lungeTravelPx += r.movedPx;
            lockedAngle ??= Math.atan2(r.d.vy, r.d.vx);
            const ang = Math.atan2(r.d.vy, r.d.vx);
            assert.ok(Math.abs(ang - (lockedAngle ?? ang)) < 1e-9, 'направление выпада не меняется в полёте');
        }
        nowMs += STEP_MS;
    }

    assert.ok(sawLunge, 'выпад реально начался');
    assert.ok(lungeWindupTicks >= 10, `замах выпада длится несколько тиков: ${lungeWindupTicks}`);
    assert.equal(lungeWindupEvents, 1, 'zombieAttack/замах выпада эмитится ровно один раз на выпад');
    assert.ok(
        lungeTravelPx >= 350 && lungeTravelPx <= 450,
        `дальность выпада ~400 px (при 1750*0.23=402.5): факт ${lungeTravelPx.toFixed(1)}`
    );
    assert.ok(
        Math.abs(lungeTravelPx - ZB_LUNGE_SPEED * (ZB_LUNGE_MS / 1000)) < 25,
        `расчётная длина выпада: ${lungeTravelPx.toFixed(1)}`
    );
    const cdAi = createZombieBossAiState(0);
    cdAi.lungeReadyAtMs = ZB_LUNGE_COOLDOWN_MS;
    const tLunge = [{ id: 'p1', x: 280, y: 0 }];
    assert.equal(
        stepZombieBossAi(cdAi, inputAt(ZB_LUNGE_COOLDOWN_MS - 1, { stage: 3, targets: tLunge })).mode,
        'chase',
        'в кулдауне выпада повторный выпад не стартует'
    );
    assert.equal(
        stepZombieBossAi(cdAi, inputAt(ZB_LUNGE_COOLDOWN_MS, { stage: 3, targets: tLunge })).mode,
        'lungeWindup',
        'после кулдауна выпад снова доступен'
    );
});

test('Бык (стадия 4): жёсткий лок bullDir в последние 350 мс, рывок без наведения, стенной стоп в stagger и потеря темпа', () => {
    const ai = createZombieBossAiState(0);
    const pose: Pose = { x: 0, y: 0, rotation: 0 };
    let moved = 0;
    let nowMs = 0;
    let lockCheckedFrom: number | null = null;
    let bullDirAtLock: Point | null = null;
    let sawCharge = false;

    for (let i = 0; i < 220; i++) {
        const target: ZombieBossTarget = { id: 'p1', x: pose.x + 800, y: pose.y };
        // From the first lock-window tick, move the target 600 px sideways; bullDir and rotation must no longer change.
        const inLockWindow =
            ai.mode === 'bullWindup' && nowMs + 1e-4 >= ai.windupStartMs + (ZB_BULL_WINDUP_MS - ZB_BULL_LOCK_MS);
        const tgt: ZombieBossTarget =
            inLockWindow || ai.mode === 'bullCharge' ? { id: 'p1', x: pose.x + 800, y: pose.y + 600 } : target;
        const phaseBefore = ai.stridePhaseCycles;
        const r = simStep(ai, pose, nowMs, moved, { stage: 4, targets: [tgt] });
        moved = r.movedPx;
        if (inLockWindow) {
            lockCheckedFrom ??= nowMs;
            bullDirAtLock ??= { x: ai.bullDirX, y: ai.bullDirY };
            assert.ok(Math.abs(ai.bullDirX - bullDirAtLock.x) < 1e-12);
            assert.ok(Math.abs(ai.bullDirY - bullDirAtLock.y) < 1e-12);
        }
        if (r.d.mode === 'bullCharge') {
            sawCharge = true;
            assert.ok(bullDirAtLock !== null);
            const speed = Math.hypot(r.d.vx, r.d.vy);
            const expectedBull = ZB_BULL_SPEED * strideSurgeMultiplier(phaseBefore, ZOMBIE_BOSS_BULL_SURGE_AMP);
            assert.ok(Math.abs(speed - expectedBull) < 1e-6, `сурж скорости быка: ${speed} ≈ ${expectedBull}`);
            assert.ok(speed >= 1290 - 1e-6 && speed <= 1710 + 1e-6, `скорость быка в [1290, 1710]: ${speed}`);
            // Velocity follows locked bullDir exactly (surge changes magnitude only, with no sideways aiming or rotation).
            assert.ok(Math.abs(r.d.vx * bullDirAtLock.y - r.d.vy * bullDirAtLock.x) < 1e-6);
        }
        if (ai.mode === 'bullRecover') {
            assert.ok(bullDirAtLock !== null);
            assert.equal(ai.runLockUntilMs, nowMs + ZB_POST_RUN_NO_DASH_MS);
            assert.equal(ai.bullReadyAtMs, nowMs + ZB_BULL_COOLDOWN_MS);
            break;
        }
        nowMs += STEP_MS;
    }
    assert.ok(lockCheckedFrom !== null && sawCharge, 'замах с локом и рывок быка состоялись');

    // Wall stop: 2 ticks of almost no actual movement -> stagger, run lock, bull cooldown, zero speed.
    const wallAi = createZombieBossAiState(0);
    wallAi.mode = 'bullCharge';
    wallAi.modeUntilMs = 5000;
    wallAi.bullDirX = 1;
    wallAi.bullDirY = 0;
    wallAi.bullLastSpeedPxPerSec = ZB_BULL_SPEED * 1.14; // previous tick was at the surge peak of 1710 px/s
    const blockedMovedPx = 20 * STEP_SECONDS; // actual displacement only 20 px/s, far below 35% of any surged speed
    const t1 = stepZombieBossAi(wallAi, inputAt(100, { stage: 4, movedSinceLastStepPx: blockedMovedPx }));
    assert.equal(t1.mode, 'bullCharge', 'один тик замедления ещё не останов');
    const t2 = stepZombieBossAi(wallAi, inputAt(100 + STEP_MS, { stage: 4, movedSinceLastStepPx: blockedMovedPx }));
    assert.equal(t2.mode, 'stagger', 'второй тик стены подряд -> stagger');
    assert.equal(t2.vx, 0);
    assert.equal(t2.vy, 0);
    assert.ok(wallAi.runLockUntilMs > 100 + STEP_MS);
    assert.ok(wallAi.bullReadyAtMs >= 100 + STEP_MS + ZB_BULL_COOLDOWN_MS - 1e-3);

    // In the open, when actual distance exactly matches surged expectedPx, wall stop triggers at neither peak nor trough.
    const freeAi = createZombieBossAiState(0);
    freeAi.mode = 'bullCharge';
    freeAi.modeUntilMs = 5000;
    freeAi.stridePhaseCycles = ZOMBIE_BOSS_REST_PHASE_U;
    let prevCmdSpeed = freeAi.bullLastSpeedPxPerSec;
    let minSeenSpeed = Infinity;
    let maxSeenSpeed = -Infinity;
    for (let i = 0; i < 45; i++) {
        const movedPx = prevCmdSpeed * STEP_SECONDS;
        const r = stepZombieBossAi(freeAi, inputAt(100 + i * STEP_MS, { stage: 4, movedSinceLastStepPx: movedPx }));
        assert.equal(r.mode, 'bullCharge');
        assert.equal(freeAi.bullStuckTicks, 0, `на открытом грунте bullStuckTicks = 0 (тик ${i})`);
        prevCmdSpeed = Math.hypot(r.vx, r.vy);
        minSeenSpeed = Math.min(minSeenSpeed, prevCmdSpeed);
        maxSeenSpeed = Math.max(maxSeenSpeed, prevCmdSpeed);
        advanceZombieBossStridePhase(freeAi, r.mode, movedPx);
    }
    assert.ok(
        minSeenSpeed < 1300 && maxSeenSpeed > 1700,
        `цикл прошёл и пик и впадину суржа: ${minSeenSpeed}..${maxSeenSpeed}`
    );

    // Interrupting bull/run after losing the last living target does not reset bull/run cooldown or the post-run lockout.
    const abortBull = createZombieBossAiState(0);
    abortBull.mode = 'bullCharge';
    abortBull.modeUntilMs = 1000;
    const abortD = stepZombieBossAi(abortBull, inputAt(200, { stage: 4, targets: [] }));
    assert.equal(abortD.mode, 'chase');
    assert.equal(abortD.vx, 0);
    assert.ok(abortBull.bullReadyAtMs >= 200 + ZB_BULL_COOLDOWN_MS);

    const abortBurst = createZombieBossAiState(0);
    abortBurst.mode = 'burst';
    abortBurst.modeUntilMs = 1000;
    stepZombieBossAi(abortBurst, inputAt(200, { stage: 3, targets: [] }));
    assert.ok(abortBurst.burstReadyAtMs >= 200 + ZB_BURST_COOLDOWN_MS - 1e-6);
    assert.ok(abortBurst.runLockUntilMs >= 200 + ZB_POST_RUN_NO_DASH_MS - 1e-6);
});

test('strideSurgeMultiplier: период 0.5 (1 сурж на шаг обеих ног), liftoff 0/0.5 = 1 с ростом, пики/впадины, среднее ровно 1', () => {
    assert.equal(ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX, 152);
    assert.equal(ZOMBIE_BOSS_RUN_STRIDE_PERIOD_PX, 176);
    assert.equal(ZOMBIE_BOSS_REST_PHASE_U, 0.25);
    assert.equal(ZOMBIE_BOSS_WALK_SURGE_AMP, 0.2);
    assert.equal(ZOMBIE_BOSS_RUN_SURGE_AMP, 0.2);
    assert.equal(ZOMBIE_BOSS_BULL_SURGE_AMP, 0.14);

    const amp = ZOMBIE_BOSS_WALK_SURGE_AMP;
    assert.ok(Math.abs(strideSurgeMultiplier(0, amp) - 1) <= 1e-15);
    assert.ok(Math.abs(strideSurgeMultiplier(0.5, amp) - 1) <= 1e-15);
    assert.ok(Math.abs(strideSurgeMultiplier(1.0, amp) - 1) <= 1e-15);
    // Positive derivative immediately after both liftoffs (left and right foot).
    assert.ok(strideSurgeMultiplier(0.05, amp) > 1, 'после liftoff 0 скорость растёт выше базы');
    assert.ok(strideSurgeMultiplier(0.55, amp) > 1, 'после liftoff 0.5 скорость растёт выше базы');
    assert.ok(strideSurgeMultiplier(0.01, amp) > 1);

    for (const p of [0.125, 0.625]) {
        assert.ok(Math.abs(strideSurgeMultiplier(p, amp) - (1 + amp)) < 1e-12, `пик 1+amp при phase=${p}`);
    }
    for (const p of [0.375, 0.875]) {
        assert.ok(Math.abs(strideSurgeMultiplier(p, amp) - (1 - amp)) < 1e-12, `впадина 1-amp при phase=${p}`);
    }

    // Mean = 1 over one half-cycle (0.5) and 1, 3, 10 full cycles: exact sine mean over whole periods (midpoints).
    for (const span of [0.5, 1, 3, 10]) {
        const n = 200_000;
        let sum = 0;
        for (let i = 0; i < n; i++) sum += strideSurgeMultiplier(((i + 0.5) * span) / n, amp);
        assert.ok(Math.abs(sum / n - 1) < 1e-12, `среднее по Δphase=${span} равно 1: ${(sum / n).toFixed(15)}`);
    }

    // Ground average over a full cycle: 1 / mean(1/mult) = sqrt(1 - amp²) -> V_base * sqrt(1 - amp²) (harmonic surge mean).
    {
        const n = 200_000;
        let invSum = 0;
        for (let i = 0; i < n; i++) invSum += 1 / strideSurgeMultiplier((i + 0.5) / n, amp);
        const groundSpeedFactor = 1 / (invSum / n);
        assert.ok(Math.abs(groundSpeedFactor - Math.sqrt(1 - amp * amp)) < 1e-10);
        assert.ok(groundSpeedFactor < 1, 'средняя скорость по земле чуть ниже арифметической базы V_base');
    }
});

test('stridePhaseCycles: init из REST_PHASE_U, продвигается только от реального пути в сурженых режимах и не сбрасывается на смене периода', () => {
    const ai = createZombieBossAiState(0, 100, 200);
    assert.equal(ai.stridePhaseCycles, ZOMBIE_BOSS_REST_PHASE_U);

    const nonSurged: ZombieBossMode[] = [
        'meleeWindup',
        'lungeWindup',
        'lunge',
        'lungeRecover',
        'dodge',
        'bullWindup',
        'bullRecover',
        'stagger'
    ];
    for (const m of nonSurged) {
        const before: number = ai.stridePhaseCycles;
        advanceZombieBossStridePhase(ai, m, 500);
        assert.equal(ai.stridePhaseCycles, before, `режим ${m} не двигает фазу шага`);
    }

    // 76 px of ground in chase (period 152) = exactly +0.5 phase cycles (one step / one foot).
    advanceZombieBossStridePhase(ai, 'chase', ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX / 2);
    assert.ok(Math.abs(ai.stridePhaseCycles - (ZOMBIE_BOSS_REST_PHASE_U + 0.5)) < 1e-12);
    // Period change walk(152) -> run(176): phase is not reset; the next 88 px (half a run cycle) add another +0.5.
    advanceZombieBossStridePhase(ai, 'burst', ZOMBIE_BOSS_RUN_STRIDE_PERIOD_PX / 2);
    assert.ok(Math.abs(ai.stridePhaseCycles - (ZOMBIE_BOSS_REST_PHASE_U + 1.0)) < 1e-12);
    advanceZombieBossStridePhase(ai, 'bullCharge', ZOMBIE_BOSS_RUN_STRIDE_PERIOD_PX);
    assert.ok(Math.abs(ai.stridePhaseCycles - (ZOMBIE_BOSS_REST_PHASE_U + 2.0)) < 1e-12);
});

test('Чистая скорость/сурж walk, chase, burst, bullCharge: диапазоны скалярной скорости и средняя скорость по земле V*sqrt(1-a²)', () => {
    // Walk stage 1 (350) and chase stages 2–4 (460) both use stride 152 with amplitude 0.2.
    for (const [stage, base] of [
        [1, ZOMBIE_BOSS_WALK_SPEED],
        [2, ZOMBIE_BOSS_CHASE_SPEED]
    ] as const) {
        const ai = createZombieBossAiState(0);
        const pose: Pose = { x: 0, y: 0, rotation: 0 };
        let minV = Infinity;
        let maxV = -Infinity;
        const speedSamples: number[] = [];
        let nowMs = 0;
        for (let i = 0; i < 600; i++) {
            // Target at 240 px: outside melee (175), below stage 2 burst threshold (300), beyond stop distance (122): pure chase.
            const r = simStep(ai, pose, nowMs, 0, { stage, targets: [{ id: 'p1', x: pose.x + 240, y: pose.y }] });
            assert.equal(r.d.mode, 'chase');
            const sp = Math.hypot(r.d.vx, r.d.vy);
            minV = Math.min(minV, sp);
            maxV = Math.max(maxV, sp);
            speedSamples.push(sp);
            nowMs += STEP_MS;
        }
        assert.ok(
            minV >= base * 0.8 - 1e-6 && maxV <= base * 1.2 + 1e-6,
            `base ${base}: диапазон [${minV.toFixed(2)}, ${maxV.toFixed(2)}]`
        );
        // Phase integrates over ground, so over a long window both average speed (distance/time) and harmonic ground mean
        // approach V_base * sqrt(1 - amp²) = base * 0.9798 (below the arithmetic phase mean base).
        const meanGroundRate = speedSamples.reduce((a, b) => a + b, 0) / speedSamples.length;
        const expectedLongMean = base * Math.sqrt(1 - ZOMBIE_BOSS_WALK_SURGE_AMP ** 2);
        assert.ok(
            Math.abs(meanGroundRate - expectedLongMean) < base * 0.01,
            `средний темп ${meanGroundRate.toFixed(2)} около ${expectedLongMean.toFixed(2)}`
        );
    }

    const walkMean = measureDistanceMeanOverCycles(
        createZombieBossAiState(0),
        { x: 0, y: 0, rotation: 0 },
        ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX,
        (_i, p) => ({ stage: 1, targets: [{ id: 'p1', x: p.x + 100000, y: 0 }] }),
        40
    );
    assert.ok(
        Math.abs(walkMean - ZOMBIE_BOSS_WALK_SPEED * Math.sqrt(1 - 0.2 ** 2)) < 0.6,
        `walk mean by ground ${walkMean}`
    );

    const chaseMean = measureDistanceMeanOverCycles(
        createZombieBossAiState(0),
        { x: 0, y: 0, rotation: 0 },
        ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX,
        (_i, p) => ({ stage: 2, targets: [{ id: 'p1', x: p.x + 240, y: 0 }] }),
        30
    );
    assert.ok(
        Math.abs(chaseMean - ZOMBIE_BOSS_CHASE_SPEED * Math.sqrt(1 - 0.2 ** 2)) < 0.8,
        `chase mean by ground ${chaseMean}`
    );

    // Burst (stage 2): target always 600 px ahead to sustain burst with 0.2 surge around 820.
    const burstAi = createZombieBossAiState(0);
    const bPose: Pose = { x: 0, y: 0, rotation: 0 };
    let bMin = Infinity;
    let bMax = -Infinity;
    const burstSpeeds: number[] = [];
    let bNow = 0;
    for (let i = 0; i < 42; i++) {
        const r = simStep(burstAi, bPose, bNow, 0, { stage: 2, targets: [{ id: 'p1', x: bPose.x + 600, y: 0 }] });
        assert.equal(r.d.mode, 'burst');
        const sp = Math.hypot(r.d.vx, r.d.vy);
        bMin = Math.min(bMin, sp);
        bMax = Math.max(bMax, sp);
        burstSpeeds.push(sp);
        bNow += STEP_MS;
    }
    assert.ok(
        bMin >= 656 - 1e-6 && bMax <= 984 + 1e-6,
        `burst диапазон [${bMin.toFixed(2)}, ${bMax.toFixed(2)}] ⊂ [656, 984]`
    );

    // BullCharge (stage 4): initial phase 0.25, directly set bullCharge mode with a long timer.
    const bullAi = createZombieBossAiState(0);
    bullAi.mode = 'bullCharge';
    bullAi.modeUntilMs = 60_000;
    bullAi.bullDirX = 1;
    bullAi.bullDirY = 0;
    const bullPose: Pose = { x: 0, y: 0, rotation: 0 };
    let bullMin = Infinity;
    let bullMax = -Infinity;
    let bNow2 = 0;
    let bullPrevMoved = ZB_BULL_SPEED * STEP_SECONDS; // at init phase 0.25 the multiplier is exactly 1
    for (let i = 0; i < 300; i++) {
        const r = simStep(bullAi, bullPose, bNow2, bullPrevMoved, {
            stage: 4,
            targets: [{ id: 'p1', x: bullPose.x + 100000, y: 0 }]
        });
        assert.equal(r.d.mode, 'bullCharge');
        const sp = Math.hypot(r.d.vx, r.d.vy);
        bullMin = Math.min(bullMin, sp);
        bullMax = Math.max(bullMax, sp);
        assert.equal(bullAi.bullStuckTicks, 0);
        bullPrevMoved = r.movedPx;
        bNow2 += STEP_MS;
    }
    assert.ok(
        bullMin >= 1290 - 1e-6 && bullMax <= 1710 + 1e-6,
        `bull диапазон [${bullMin.toFixed(2)}, ${bullMax.toFixed(2)}] ⊂ [1290, 1710]`
    );

    // Non-surging modes: lunge remains exactly ZB_LUNGE_SPEED regardless of stride phase (set phase at surge peak).
    const lAi = createZombieBossAiState(0);
    lAi.mode = 'lunge';
    lAi.modeUntilMs = 10_000;
    lAi.lungeDirX = 1;
    lAi.lungeDirY = 0;
    lAi.stridePhaseCycles = 0.125; // peak surge phase
    const lR = stepZombieBossAi(
        lAi,
        inputAt(50, { x: 0, y: 0, rotation: 0, stage: 3, targets: [{ id: 'p1', x: 1000, y: 0 }] })
    );
    assert.equal(lR.mode, 'lunge');
    assert.equal(Math.hypot(lR.vx, lR.vy), ZB_LUNGE_SPEED, 'lunge не суржится');
});
