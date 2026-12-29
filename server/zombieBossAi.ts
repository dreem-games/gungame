import {
    BOSS_NAV_CELL,
    BOSS_PATH_GOAL_SHIFT,
    BOSS_RADIUS,
    BOSS_REPATH_MS,
    BOSS_WAYPOINT_RADIUS,
    ZB_BIG_HIT_DAMAGE,
    ZB_BULL_CHARGE_MS,
    ZB_BULL_COOLDOWN_MS,
    ZB_BULL_LOCK_MS,
    ZB_BULL_MAX_DIST,
    ZB_BULL_MIN_DIST,
    ZB_BULL_RECOVER_MS,
    ZB_BULL_SPEED,
    ZB_BULL_STAGGER_MS,
    ZB_BULL_TURN_RATE,
    ZB_BULL_WALL_STOP_RATIO,
    ZB_BULL_WALL_STOP_TICKS,
    ZB_BULL_WINDUP_MS,
    ZB_BURST_COOLDOWN_MS,
    ZB_BURST_MIN_DIST,
    ZB_BURST_MS,
    ZB_CHASE_STOP_DIST,
    ZB_DODGE_CLEAR_PAD,
    ZB_DODGE_COOLDOWN_MS,
    ZB_DODGE_DIST,
    ZB_DODGE_MS,
    ZB_DODGE_SPEED,
    ZB_GRENADE_DODGE_DIST,
    ZB_GRENADE_DODGE_JITTER_RAD,
    ZB_LUNGE_COOLDOWN_MS,
    ZB_LUNGE_MAX_DIST,
    ZB_LUNGE_MIN_DIST,
    ZB_LUNGE_MS,
    ZB_LUNGE_SPEED,
    ZB_LUNGE_WINDUP_MS,
    ZB_MELEE_INTERVAL_MS,
    ZB_MELEE_RANGE,
    ZB_MELEE_WINDUP_MS,
    ZB_NAV_CLEARANCE,
    ZB_POST_LUNGE_RECOVER_MS,
    ZB_POST_RUN_NO_DASH_MS,
    ZB_STIMULUS_TTL_MS,
    ZB_STEER_LOOKAHEAD_BURST_MULT,
    ZB_STEER_LOOKAHEAD_CHASE_MULT,
    ZB_STEER_LOOKAHEAD_SHORT_MULT,
    ZB_TURN_RAD_PER_SEC,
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
    ZOMBIE_BOSS_WALK_SURGE_AMP,
    WALL_THICKNESS
} from '../shared/constants.ts';
import type { ColliderShape, Point } from '../shared/geometry.ts';
import { canonicalAngle, turnTowards } from '../shared/movement.ts';

import { findBossPath, isCirclePathClear, isSegmentBlocked } from './bossAi.ts';

const EPS_MS = 1e-4;
const NEVER_AT_MS = -1e9;
const STEER_OFFSETS_RAD = [0, 0.4, -0.4, 0.8, -0.8, 1.2, -1.2, 1.65, -1.65, 2.2, -2.2] as const;
const LOS_PAD = 2;

export type ZombieBossStage = 1 | 2 | 3 | 4;

export function zombieBossStage(hpRatio: number): ZombieBossStage {
    if (hpRatio > ZOMBIE_BOSS_STAGE2_RATIO) return 1;
    if (hpRatio > ZOMBIE_BOSS_STAGE3_RATIO) return 2;
    if (hpRatio > ZOMBIE_BOSS_STAGE4_RATIO) return 3;
    return 4;
}

export type ZombieBossMode =
    | 'chase'
    | 'meleeWindup'
    | 'burst'
    | 'lungeWindup'
    | 'lunge'
    | 'lungeRecover'
    | 'dodge'
    | 'bullWindup'
    | 'bullCharge'
    | 'bullRecover'
    | 'stagger';

// Чистое сериализуемое (кроме Set попаданий, как у ServerProjectile) состояние ИИ зомби-босса; без Matter и часов.
export interface ZombieBossAiState {
    mode: ZombieBossMode;
    targetId: string | null;
    meleeTargetId: string | null;
    nextMeleeAtMs: number;
    burstReadyAtMs: number;
    runLockUntilMs: number;
    lungeReadyAtMs: number;
    lungeDirX: number;
    lungeDirY: number;
    lungeHitIds: Set<string>;
    dodgeReadyAtMs: number;
    dodgeDirX: number;
    dodgeDirY: number;
    zbLastDodgeAtMs: number;
    bullReadyAtMs: number;
    bullDirX: number;
    bullDirY: number;
    bullHitIds: Set<string>;
    bullStuckTicks: number;
    modeUntilMs: number;
    windupStartMs: number;
    // Направление ОТ источника урона К боссу (пули — dirX/dirY полёта, взрыв — от центра взрыва к боссу).
    bigHitAtMs: number;
    bigHitDirX: number;
    bigHitDirY: number;
    bigHitKind: 'projectile' | 'blast';
    // Фаза походки в циклах (не оборачивается): продвигается только по фактическому пути за Engine.update, не сериализуется.
    stridePhaseCycles: number;
    // Скалярная сурженая скорость bullCharge, заданная на предыдущем тике (для expectedPx стенного стопа).
    bullLastSpeedPxPerSec: number;
    zbFireAccumPx: number;
    zbLastX: number;
    zbLastY: number;
    path: Point[];
    pathGoalX: number;
    pathGoalY: number;
    repathAtMs: number;
}

export interface ZombieBossTarget {
    id: string;
    x: number;
    y: number;
}

export interface ZombieBossAiInput {
    x: number;
    y: number;
    rotation: number;
    nowMs: number;
    dtSeconds: number;
    stage: ZombieBossStage;
    worldSize: number;
    /** Укрытия для навигации/LOS: в стадии 1 включают box, в стадиях 2–4 уже без box. */
    obstacles: readonly ColliderShape[];
    /** Только живые подключённые игроки inWorld. */
    targets: readonly ZombieBossTarget[];
    /** Близкие опасные гранаты ({ x, y }); World уже отфильтровал минимальный возраст и живой фитиль. */
    grenades: readonly Point[];
    /** Фактически пройденный корпусом путь за предыдущий Engine.update (px). */
    movedSinceLastStepPx: number;
    rng: () => number;
}

export interface ZombieBossAiDecision {
    vx: number;
    vy: number;
    rotation: number;
    mode: ZombieBossMode;
    /** Не null только на тике старта замаха (melee / lunge / bull) — World шлёт zombieAttack с id босса. */
    windupAngle: number | null;
    /** Не null только на тике щелчка melee после замаха — World перепроверяет дистанцию/LOS и наносит удар. */
    meleeStrikeTargetId: string | null;
}

export function createZombieBossAiState(nowMs = 0, x = 0, y = 0): ZombieBossAiState {
    return {
        mode: 'chase',
        targetId: null,
        meleeTargetId: null,
        nextMeleeAtMs: nowMs,
        burstReadyAtMs: nowMs,
        runLockUntilMs: nowMs,
        lungeReadyAtMs: nowMs,
        lungeDirX: 1,
        lungeDirY: 0,
        lungeHitIds: new Set<string>(),
        dodgeReadyAtMs: nowMs,
        dodgeDirX: 1,
        dodgeDirY: 0,
        zbLastDodgeAtMs: NEVER_AT_MS,
        bullReadyAtMs: nowMs,
        bullDirX: 1,
        bullDirY: 0,
        bullHitIds: new Set<string>(),
        bullStuckTicks: 0,
        modeUntilMs: nowMs,
        windupStartMs: nowMs,
        bigHitAtMs: NEVER_AT_MS,
        bigHitDirX: 1,
        bigHitDirY: 0,
        bigHitKind: 'projectile',
        stridePhaseCycles: ZOMBIE_BOSS_REST_PHASE_U,
        bullLastSpeedPxPerSec: ZB_BULL_SPEED,
        zbFireAccumPx: 0,
        zbLastX: x,
        zbLastY: y,
        path: [],
        pathGoalX: 0,
        pathGoalY: 0,
        repathAtMs: nowMs
    };
}

// Регистрирует стимул уворота от крупного одиночного урона. hitDir — направление ОТ источника К боссу (нормируется).
export function recordZombieBossBigHit(
    ai: ZombieBossAiState,
    damage: number,
    nowMs: number,
    hitDir: Point | undefined,
    hitKind: 'projectile' | 'blast' = 'projectile'
): void {
    if (damage < ZB_BIG_HIT_DAMAGE) return;
    const rawX = hitDir ? hitDir.x : 1;
    const rawY = hitDir ? hitDir.y : 0;
    const len = Math.hypot(rawX, rawY);
    ai.bigHitAtMs = nowMs;
    ai.bigHitDirX = len > 1e-6 ? rawX / len : 1;
    ai.bigHitDirY = len > 1e-6 ? rawY / len : 0;
    ai.bigHitKind = hitKind;
}

function makeDecision(
    ai: ZombieBossAiState,
    vx: number,
    vy: number,
    rotation: number,
    windupAngle: number | null = null,
    meleeStrikeTargetId: string | null = null
): ZombieBossAiDecision {
    return { vx, vy, rotation, mode: ai.mode, windupAngle, meleeStrikeTargetId };
}

function pickTarget(x: number, y: number, targets: readonly ZombieBossTarget[]): ZombieBossTarget | null {
    let best: ZombieBossTarget | null = null;
    let bestD = Infinity;
    for (const t of targets) {
        const d = Math.hypot(t.x - x, t.y - y);
        if (d < bestD - 1e-6 || (Math.abs(d - bestD) <= 1e-6 && (best === null || t.id < best.id))) {
            best = t;
            bestD = d;
        }
    }
    return best;
}

// Локальный обход круга корпуса: сэмплируем направления вокруг желаемого курса, среди проходимых берём максимум
// проекции на желаемое направление (alignment == прогресс за единицу скорости). Без лишних рандомных сдвигов.
function steerVelocity(
    x: number,
    y: number,
    wantX: number,
    wantY: number,
    speed: number,
    obstacles: readonly ColliderShape[],
    lookahead: number
): Point {
    const len = Math.hypot(wantX, wantY);
    if (len < 1e-6 || speed <= 0) return { x: 0, y: 0 };
    const nx = wantX / len;
    const ny = wantY / len;
    const base = Math.atan2(ny, nx);
    const clearR = BOSS_RADIUS + ZB_NAV_CLEARANCE;
    for (const look of [lookahead, BOSS_RADIUS * ZB_STEER_LOOKAHEAD_SHORT_MULT]) {
        let bestX = 0;
        let bestY = 0;
        let bestScore = -Infinity;
        for (const off of STEER_OFFSETS_RAD) {
            const a = base + off;
            const ux = Math.cos(a);
            const uy = Math.sin(a);
            if (!isCirclePathClear(x, y, x + ux * look, y + uy * look, clearR, obstacles)) continue;
            const score = ux * nx + uy * ny;
            if (score > bestScore) {
                bestScore = score;
                bestX = ux * speed;
                bestY = uy * speed;
            }
        }
        if (bestScore > -Infinity) return { x: bestX, y: bestY };
    }
    return { x: 0, y: 0 };
}

// Центр свободной клетки A* в радиусе melee от цели с прямым прострелом melee до неё.
// nearestFreeIndex в findBossPath ищет ближайшую по индексам сетки клетку и у тонкой стены может выбрать клетку
// с ТОЙ ЖЕ стороны, где стоит босс — тогда A* ведёт вдоль своей стороны стены вместо обхода.
function findMeleeNavSpot(input: ZombieBossAiInput, targetX: number, targetY: number, clearR: number): Point | null {
    const { x, y, obstacles, worldSize } = input;
    const cell = BOSS_NAV_CELL;
    const minB = WALL_THICKNESS + clearR;
    const maxB = worldSize - WALL_THICKNESS - clearR;
    const ix0 = Math.floor((targetX - ZB_MELEE_RANGE) / cell);
    const ix1 = Math.floor((targetX + ZB_MELEE_RANGE) / cell);
    const iy0 = Math.floor((targetY - ZB_MELEE_RANGE) / cell);
    const iy1 = Math.floor((targetY + ZB_MELEE_RANGE) / cell);
    let best: Point | null = null;
    let bestScore = Infinity;
    for (let iy = iy0; iy <= iy1; iy++) {
        for (let ix = ix0; ix <= ix1; ix++) {
            const cx = (ix + 0.5) * cell;
            const cy = (iy + 0.5) * cell;
            if (cx < minB || cx > maxB || cy < minB || cy > maxB) continue;
            const dTarget = Math.hypot(cx - targetX, cy - targetY);
            if (dTarget > ZB_MELEE_RANGE) continue;
            if (isSegmentBlocked(cx, cy, cx, cy, obstacles, clearR)) continue;
            if (isSegmentBlocked(cx, cy, targetX, targetY, obstacles, LOS_PAD)) continue;
            const score = Math.hypot(cx - x, cy - y) + dTarget * 0.25;
            if (
                best === null ||
                score < bestScore - 1e-6 ||
                (Math.abs(score - bestScore) <= 1e-6 && (cx < best.x || (cx === best.x && cy < best.y)))
            ) {
                bestScore = score;
                best = { x: cx, y: cy };
            }
        }
    }
    return best;
}

// Возвращает единичное направление движения к цели: напрямую при чистом коридоре, иначе по кэшированному A* пути.
function navDirection(
    ai: ZombieBossAiState,
    input: ZombieBossAiInput,
    tx: number,
    ty: number,
    lookahead: number,
    meleeGoal = false
): Point {
    const { x, y, nowMs, obstacles, worldSize } = input;
    const clearR = BOSS_RADIUS + ZB_NAV_CLEARANCE;
    if (isCirclePathClear(x, y, tx, ty, clearR, obstacles)) {
        ai.path.length = 0;
        return steerVelocityUnit(x, y, tx - x, ty - y, obstacles, lookahead);
    }

    let goalTx = tx;
    let goalTy = ty;
    if (meleeGoal) {
        const spot = findMeleeNavSpot(input, tx, ty, clearR);
        if (spot) {
            goalTx = spot.x;
            goalTy = spot.y;
        }
    }

    while (ai.path.length > 1 && Math.hypot(ai.path[0].x - x, ai.path[0].y - y) <= BOSS_WAYPOINT_RADIUS) {
        ai.path.shift();
    }

    const goalShift = Math.hypot(goalTx - ai.pathGoalX, goalTy - ai.pathGoalY) > BOSS_PATH_GOAL_SHIFT;
    const pathDue = nowMs + EPS_MS >= ai.repathAtMs;

    if (goalShift || pathDue) {
        ai.path = findBossPath(x, y, goalTx, goalTy, obstacles, worldSize, false, clearR);
        ai.repathAtMs = nowMs + BOSS_REPATH_MS;
        ai.pathGoalX = goalTx;
        ai.pathGoalY = goalTy;
        while (ai.path.length > 1 && Math.hypot(ai.path[0].x - x, ai.path[0].y - y) <= BOSS_WAYPOINT_RADIUS) {
            ai.path.shift();
        }
    }

    const goal: Point = ai.path.length > 0 ? ai.path[0] : { x: goalTx, y: goalTy };
    const v = steerVelocity(x, y, goal.x - x, goal.y - y, 1, obstacles, lookahead);
    const len = Math.hypot(v.x, v.y);
    if (len > 1e-6) return { x: v.x / len, y: v.y / len };
    return steerVelocityUnit(x, y, tx - x, ty - y, obstacles, lookahead);
}

function steerVelocityUnit(
    x: number,
    y: number,
    wantX: number,
    wantY: number,
    obstacles: readonly ColliderShape[],
    lookahead: number
): Point {
    const v = steerVelocity(x, y, wantX, wantY, 1, obstacles, lookahead);
    const len = Math.hypot(v.x, v.y);
    return len > 1e-6 ? { x: v.x / len, y: v.y / len } : { x: 0, y: 0 };
}

// Сурж отталкивания ноги: период 0.5 в phaseCycles -> 2 суржа на полный шаговый цикл = ровно 1 сурж на каждую ногу.
// В liftoff (phaseCycles ≡ 0 и 0.5) множитель = 1 с положительной производной (разгон сразу при отталкивании),
// пик 1+amp в 0.125 (mod 0.5), впадина 1-amp в 0.375 (mod 0.5); среднее по любому целому числу полуциклов = ровно 1,
// а средняя скорость по пройденной земле за полный цикл (Δphase=1) = V_base * sqrt(1 - amp²) (гармоническая по фазе).
export function strideSurgeMultiplier(phaseCycles: number, amp: number): number {
    return 1 + amp * Math.sin(4 * Math.PI * phaseCycles);
}

// Период шага для режима, задавшего скорость текущего тика; в несурженых режимах возвращает null (фаза заморожена).
function surgeStridePeriodPx(mode: ZombieBossMode): number | null {
    if (mode === 'chase') return ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX;
    if (mode === 'burst' || mode === 'bullCharge') return ZOMBIE_BOSS_RUN_STRIDE_PERIOD_PX;
    return null;
}

// Продвигает фазу ТОЛЬКО по фактическому сдвигу корпуса за Engine.update (dGroundPx) и никогда от часов.
export function advanceZombieBossStridePhase(ai: ZombieBossAiState, mode: ZombieBossMode, dGroundPx: number): void {
    const periodPx = surgeStridePeriodPx(mode);
    if (periodPx !== null) ai.stridePhaseCycles += dGroundPx / periodPx;
}

function chaseDecision(
    ai: ZombieBossAiState,
    input: ZombieBossAiInput,
    target: ZombieBossTarget,
    baseSpeed: number
): ZombieBossAiDecision {
    const { x, y, dtSeconds, obstacles } = input;
    const dx = target.x - x;
    const dy = target.y - y;
    const dist = Math.hypot(dx, dy);
    const rotation = turnTowards(input.rotation, Math.atan2(dy, dx), ZB_TURN_RAD_PER_SEC * dtSeconds);
    // Останавливаемся у цели только при простреле melee: сквозь укрытие (даже внутри ZB_CHASE_STOP_DIST) идём по навигации в обход.
    if (dist <= ZB_CHASE_STOP_DIST && !isSegmentBlocked(x, y, target.x, target.y, obstacles, LOS_PAD)) {
        return makeDecision(ai, 0, 0, rotation);
    }
    const dir = navDirection(ai, input, target.x, target.y, BOSS_RADIUS * ZB_STEER_LOOKAHEAD_CHASE_MULT, true);
    const speed = baseSpeed * strideSurgeMultiplier(ai.stridePhaseCycles, ZOMBIE_BOSS_WALK_SURGE_AMP);
    if (dir.x === 0 && dir.y === 0) {
        // Путь к цели закрыт у самого корпуса — не встаём намертво, пробуем короткий локальный обход с тем же суржем.
        const fallback = steerVelocity(x, y, dx, dy, speed, obstacles, BOSS_RADIUS * ZB_STEER_LOOKAHEAD_SHORT_MULT);
        return makeDecision(ai, fallback.x, fallback.y, rotation);
    }
    return makeDecision(ai, dir.x * speed, dir.y * speed, rotation);
}

// Беговой рывок стадий 2–3: база ZOMBIE_BOSS_RUN_SPEED с суржем отталкивания на беговом шаге, без ранней остановки у цели.
function burstDecision(
    ai: ZombieBossAiState,
    input: ZombieBossAiInput,
    target: ZombieBossTarget
): ZombieBossAiDecision {
    const { x, y, dtSeconds, obstacles } = input;
    const dx = target.x - x;
    const dy = target.y - y;
    const rotation = turnTowards(input.rotation, Math.atan2(dy, dx), ZB_TURN_RAD_PER_SEC * dtSeconds);
    const speed = ZOMBIE_BOSS_RUN_SPEED * strideSurgeMultiplier(ai.stridePhaseCycles, ZOMBIE_BOSS_RUN_SURGE_AMP);
    const dir = navDirection(ai, input, target.x, target.y, BOSS_RADIUS * ZB_STEER_LOOKAHEAD_BURST_MULT);
    if (dir.x === 0 && dir.y === 0) {
        const fallback = steerVelocity(x, y, dx, dy, speed, obstacles, BOSS_RADIUS * ZB_STEER_LOOKAHEAD_SHORT_MULT);
        return makeDecision(ai, fallback.x, fallback.y, rotation);
    }
    return makeDecision(ai, dir.x * speed, dir.y * speed, rotation);
}

// Рывок быка строго вдоль залоченного bullDir с суржем скалярной скорости; heading/rotation не меняются.
function bullChargeDecision(ai: ZombieBossAiState, input: ZombieBossAiInput): ZombieBossAiDecision {
    const surgedSpeed = ZB_BULL_SPEED * strideSurgeMultiplier(ai.stridePhaseCycles, ZOMBIE_BOSS_BULL_SURGE_AMP);
    ai.bullLastSpeedPxPerSec = surgedSpeed;
    return makeDecision(ai, ai.bullDirX * surgedSpeed, ai.bullDirY * surgedSpeed, input.rotation);
}

function setRunLock(ai: ZombieBossAiState, nowMs: number): void {
    ai.runLockUntilMs = Math.max(ai.runLockUntilMs, nowMs + ZB_POST_RUN_NO_DASH_MS);
}

interface DodgeCandidate {
    kind: 'grenade' | 'bigHit';
    dirs: Point[];
}

function findDodgeCandidate(ai: ZombieBossAiState, input: ZombieBossAiInput): DodgeCandidate | null {
    let nearestG: Point | null = null;
    let nearestGD = ZB_GRENADE_DODGE_DIST;
    for (const g of input.grenades) {
        const d = Math.hypot(g.x - input.x, g.y - input.y);
        if (d <= nearestGD) {
            nearestGD = d;
            nearestG = g;
        }
    }
    if (nearestG) {
        const awayAngle = Math.atan2(input.y - nearestG.y, input.x - nearestG.x);
        const jittered = awayAngle + (input.rng() * 2 - 1) * ZB_GRENADE_DODGE_JITTER_RAD;
        return {
            kind: 'grenade',
            dirs: [
                { x: Math.cos(jittered), y: Math.sin(jittered) },
                { x: Math.cos(awayAngle + Math.PI / 2), y: Math.sin(awayAngle + Math.PI / 2) },
                { x: Math.cos(awayAngle - Math.PI / 2), y: Math.sin(awayAngle - Math.PI / 2) }
            ]
        };
    }

    if (input.nowMs - ai.bigHitAtMs <= ZB_STIMULUS_TTL_MS) {
        const hx = ai.bigHitDirX;
        const hy = ai.bigHitDirY;
        const len = Math.hypot(hx, hy);
        if (len > 1e-6) {
            const ux = hx / len;
            const uy = hy / len;
            if (ai.bigHitKind === 'blast') {
                return {
                    kind: 'bigHit',
                    dirs: [
                        { x: ux, y: uy },
                        { x: -uy, y: ux },
                        { x: uy, y: -ux }
                    ]
                };
            }
            const sign = input.rng() < 0.5 ? 1 : -1;
            // Боковой уворот поперёк линии полёта пули (перпендикуляр (-dy, dx)).
            return {
                kind: 'bigHit',
                dirs: [
                    { x: -uy * sign, y: ux * sign },
                    { x: uy * sign, y: -ux * sign }
                ]
            };
        }
    }
    return null;
}

export function stepZombieBossAi(ai: ZombieBossAiState, input: ZombieBossAiInput): ZombieBossAiDecision {
    const { x, y, nowMs, dtSeconds, stage, obstacles } = input;
    if (ai.bigHitAtMs > NEVER_AT_MS / 2 && nowMs - ai.bigHitAtMs > ZB_STIMULUS_TTL_MS) {
        ai.bigHitAtMs = NEVER_AT_MS;
    }

    const target = pickTarget(x, y, input.targets);
    ai.targetId = target ? target.id : null;
    if (!target) {
        // Потеря последней живой цели не должна обнулять уже заработанный кулдаун бега/быка или пост-беговой локаут.
        if (ai.mode === 'bullWindup' || ai.mode === 'bullCharge') {
            ai.bullReadyAtMs = Math.max(ai.bullReadyAtMs, nowMs + ZB_BULL_COOLDOWN_MS);
        } else if (ai.mode === 'burst') {
            ai.burstReadyAtMs = Math.max(ai.burstReadyAtMs, nowMs + ZB_BURST_COOLDOWN_MS);
            setRunLock(ai, nowMs);
        }
        ai.mode = 'chase';
        ai.path.length = 0;
        return makeDecision(ai, 0, 0, input.rotation);
    }
    const distToTarget = Math.hypot(target.x - x, target.y - y);
    const aimAngle = Math.atan2(target.y - y, target.x - x);

    // --- Незавершённые фазы текущего режима (при завершении часть режимов переходит в chase ниже). ---
    if (ai.mode === 'meleeWindup') {
        const mt = input.targets.find((t) => t.id === ai.meleeTargetId);
        const rot = mt
            ? turnTowards(input.rotation, Math.atan2(mt.y - y, mt.x - x), ZB_TURN_RAD_PER_SEC * dtSeconds)
            : input.rotation;
        if (nowMs + EPS_MS >= ai.modeUntilMs) {
            ai.mode = 'chase';
            const strikeId = ai.meleeTargetId;
            ai.meleeTargetId = null;
            return makeDecision(ai, 0, 0, rot, null, strikeId);
        }
        return makeDecision(ai, 0, 0, rot);
    }

    if (ai.mode === 'burst') {
        if (nowMs + EPS_MS >= ai.modeUntilMs) {
            ai.mode = 'chase';
            ai.burstReadyAtMs = nowMs + ZB_BURST_COOLDOWN_MS;
            setRunLock(ai, nowMs);
            ai.path.length = 0;
        } else {
            return burstDecision(ai, input, target);
        }
    }

    if (ai.mode === 'lungeWindup') {
        let rot = input.rotation;
        if (nowMs - ai.windupStartMs < ZB_LUNGE_WINDUP_MS / 2) {
            rot = turnTowards(rot, aimAngle, ZB_TURN_RAD_PER_SEC * dtSeconds);
            ai.lungeDirX = Math.cos(rot);
            ai.lungeDirY = Math.sin(rot);
        }
        if (nowMs + EPS_MS >= ai.modeUntilMs) {
            ai.mode = 'lunge';
            ai.modeUntilMs = nowMs + ZB_LUNGE_MS;
            ai.lungeHitIds.clear();
            ai.lungeDirX = Math.cos(rot);
            ai.lungeDirY = Math.sin(rot);
            return makeDecision(ai, ai.lungeDirX * ZB_LUNGE_SPEED, ai.lungeDirY * ZB_LUNGE_SPEED, rot);
        }
        return makeDecision(ai, 0, 0, rot);
    }

    if (ai.mode === 'lunge') {
        if (nowMs + EPS_MS >= ai.modeUntilMs) {
            ai.mode = 'lungeRecover';
            ai.modeUntilMs = nowMs + ZB_POST_LUNGE_RECOVER_MS;
        } else {
            return makeDecision(ai, ai.lungeDirX * ZB_LUNGE_SPEED, ai.lungeDirY * ZB_LUNGE_SPEED, input.rotation);
        }
    }

    if (ai.mode === 'lungeRecover') {
        if (nowMs + EPS_MS >= ai.modeUntilMs) {
            ai.mode = 'chase';
        } else {
            return makeDecision(ai, 0, 0, input.rotation);
        }
    }

    if (ai.mode === 'dodge') {
        if (nowMs + EPS_MS >= ai.modeUntilMs) {
            ai.mode = 'chase';
        } else {
            return makeDecision(
                ai,
                ai.dodgeDirX * ZB_DODGE_SPEED,
                ai.dodgeDirY * ZB_DODGE_SPEED,
                canonicalAngle(aimAngle)
            );
        }
    }

    if (ai.mode === 'bullWindup') {
        const lockAtMs = ai.windupStartMs + (ZB_BULL_WINDUP_MS - ZB_BULL_LOCK_MS);
        let rot = input.rotation;
        if (nowMs + EPS_MS < lockAtMs) {
            rot = turnTowards(rot, aimAngle, ZB_BULL_TURN_RATE * dtSeconds);
            ai.bullDirX = Math.cos(rot);
            ai.bullDirY = Math.sin(rot);
        }
        if (nowMs + EPS_MS >= ai.modeUntilMs) {
            ai.mode = 'bullCharge';
            ai.modeUntilMs = nowMs + ZB_BULL_CHARGE_MS;
            ai.bullHitIds.clear();
            ai.bullStuckTicks = 0;
            ai.zbFireAccumPx = 0;
            return bullChargeDecision(ai, input);
        }
        return makeDecision(ai, 0, 0, rot);
    }

    if (ai.mode === 'bullCharge') {
        // Ожидание сравнивается с сурженой скоростью ПРЕДЫДУЩЕГО тика, задавшей velocity этого сдвига: на впадине суржа ratio ≈ 1.
        const expectedPx = ai.bullLastSpeedPxPerSec * dtSeconds;
        if (input.movedSinceLastStepPx < expectedPx * ZB_BULL_WALL_STOP_RATIO) ai.bullStuckTicks += 1;
        else ai.bullStuckTicks = 0;

        if (ai.bullStuckTicks >= ZB_BULL_WALL_STOP_TICKS) {
            ai.mode = 'stagger';
            ai.modeUntilMs = nowMs + ZB_BULL_STAGGER_MS;
            ai.bullStuckTicks = 0;
            ai.bullLastSpeedPxPerSec = 0;
            setRunLock(ai, nowMs);
            ai.bullReadyAtMs = nowMs + ZB_BULL_COOLDOWN_MS; // кулдаун быка от конца рывка
            return makeDecision(ai, 0, 0, input.rotation);
        }
        if (nowMs + EPS_MS >= ai.modeUntilMs) {
            ai.mode = 'bullRecover';
            ai.modeUntilMs = nowMs + ZB_BULL_RECOVER_MS;
            ai.bullLastSpeedPxPerSec = 0;
            setRunLock(ai, nowMs);
            ai.bullReadyAtMs = nowMs + ZB_BULL_COOLDOWN_MS; // кулдаун быка от конца рывка
        } else {
            return bullChargeDecision(ai, input);
        }
    }

    if (ai.mode === 'bullRecover' || ai.mode === 'stagger') {
        if (nowMs + EPS_MS >= ai.modeUntilMs) {
            ai.mode = 'chase';
        } else {
            return makeDecision(ai, 0, 0, input.rotation);
        }
    }

    // --- Земля (chase): melee, уворот, бык (стадия 4), выпад (стадия 3), беговой рывок (стадии 2–3), шаг/погоня. ---
    ai.mode = 'chase';
    const canDodgeNow = nowMs + EPS_MS >= ai.runLockUntilMs;
    const canLungeNow = nowMs + EPS_MS >= ai.runLockUntilMs && nowMs + EPS_MS >= ai.lungeReadyAtMs;

    if (
        distToTarget <= ZB_MELEE_RANGE &&
        nowMs + EPS_MS >= ai.nextMeleeAtMs &&
        !isSegmentBlocked(x, y, target.x, target.y, obstacles, LOS_PAD)
    ) {
        ai.mode = 'meleeWindup';
        ai.modeUntilMs = nowMs + ZB_MELEE_WINDUP_MS;
        ai.nextMeleeAtMs = nowMs + ZB_MELEE_INTERVAL_MS; // интервал от старта замаха (как ZOMBIE_ATTACK_INTERVAL_MS у зомби)
        ai.meleeTargetId = target.id;
        ai.path.length = 0;
        return makeDecision(ai, 0, 0, canonicalAngle(aimAngle), canonicalAngle(aimAngle));
    }

    if (stage >= 3 && canDodgeNow && nowMs + EPS_MS >= ai.dodgeReadyAtMs) {
        const candidate = findDodgeCandidate(ai, input);
        if (candidate) {
            const clearR = BOSS_RADIUS + ZB_DODGE_CLEAR_PAD;
            for (const d of candidate.dirs) {
                if (!isCirclePathClear(x, y, x + d.x * ZB_DODGE_DIST, y + d.y * ZB_DODGE_DIST, clearR, obstacles)) {
                    continue;
                }
                ai.mode = 'dodge';
                ai.modeUntilMs = nowMs + ZB_DODGE_MS;
                ai.dodgeDirX = d.x;
                ai.dodgeDirY = d.y;
                ai.dodgeReadyAtMs = nowMs + ZB_DODGE_COOLDOWN_MS;
                ai.zbLastDodgeAtMs = nowMs;
                ai.bigHitAtMs = NEVER_AT_MS;
                return makeDecision(ai, d.x * ZB_DODGE_SPEED, d.y * ZB_DODGE_SPEED, canonicalAngle(aimAngle));
            }
        }
    }

    if (
        stage === 4 &&
        nowMs + EPS_MS >= ai.bullReadyAtMs &&
        nowMs + EPS_MS >= ai.runLockUntilMs &&
        distToTarget >= ZB_BULL_MIN_DIST &&
        distToTarget <= ZB_BULL_MAX_DIST
    ) {
        ai.mode = 'bullWindup';
        ai.windupStartMs = nowMs;
        ai.modeUntilMs = nowMs + ZB_BULL_WINDUP_MS;
        ai.bullDirX = Math.cos(aimAngle);
        ai.bullDirY = Math.sin(aimAngle);
        ai.path.length = 0;
        return makeDecision(ai, 0, 0, canonicalAngle(aimAngle), canonicalAngle(aimAngle));
    }

    if (stage === 3 && canLungeNow && distToTarget >= ZB_LUNGE_MIN_DIST && distToTarget <= ZB_LUNGE_MAX_DIST) {
        const ux = (target.x - x) / distToTarget;
        const uy = (target.y - y) / distToTarget;
        const travel = ZB_LUNGE_SPEED * (ZB_LUNGE_MS / 1000);
        if (isCirclePathClear(x, y, x + ux * travel, y + uy * travel, BOSS_RADIUS + ZB_DODGE_CLEAR_PAD, obstacles)) {
            ai.mode = 'lungeWindup';
            ai.windupStartMs = nowMs;
            ai.modeUntilMs = nowMs + ZB_LUNGE_WINDUP_MS;
            ai.lungeReadyAtMs = nowMs + ZB_LUNGE_COOLDOWN_MS;
            ai.lungeDirX = ux;
            ai.lungeDirY = uy;
            ai.path.length = 0;
            return makeDecision(ai, 0, 0, canonicalAngle(aimAngle), canonicalAngle(aimAngle));
        }
    }

    if ((stage === 2 || stage === 3) && nowMs + EPS_MS >= ai.burstReadyAtMs && distToTarget > ZB_BURST_MIN_DIST) {
        ai.mode = 'burst';
        ai.modeUntilMs = nowMs + ZB_BURST_MS;
        ai.path.length = 0;
        return burstDecision(ai, input, target);
    }

    const baseSpeed = stage === 1 ? ZOMBIE_BOSS_WALK_SPEED : ZOMBIE_BOSS_CHASE_SPEED;
    return chaseDecision(ai, input, target, baseSpeed);
}
