import {
    BOSS_ESCAPE_COMMIT_MS,
    BOSS_FINAL_WAYPOINT_RADIUS,
    BOSS_NAV_CELL,
    BOSS_PATH_GOAL_SHIFT,
    BOSS_PATH_MAX_EXPANSIONS,
    BOSS_RADIUS,
    BOSS_REPATH_MS,
    BOSS_STUCK_CHECK_MS,
    BOSS_STUCK_MIN_PROGRESS,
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
    ZB_MELEE_STEP_MS,
    ZB_MELEE_STEP_SPEED,
    ZB_MELEE_SWING_MS,
    ZB_MELEE_TURN_RAD_PER_SEC,
    ZB_MELEE_WINDUP_MS,
    ZB_MELEE_WINDUP_SPEED,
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
import type { BossAttackKind } from '../shared/protocol.ts';

import { findBossPath, isCirclePathClear, isSegmentBlocked } from './bossAi.ts';

const EPS_MS = 1e-4;
const NEVER_AT_MS = -1e9;
const ZB_MELEE_ATTACK_SEQUENCE = ['jabR', 'hookL', 'jabL', 'hookR'] as const;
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

// Pure serializable zombie boss AI state (except hit Sets, as in ServerProjectile); no Matter or clocks.
export interface ZombieBossAiState {
    mode: ZombieBossMode;
    targetId: string | null;
    meleeTargetId: string | null;
    meleeAttackIndex: number;
    meleeStepUntilMs: number;
    meleeStepDirX: number;
    meleeStepDirY: number;
    meleeSwingUntilMs: number;
    meleeSwingHitIds: Set<string>;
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
    // Direction FROM the damage source TO the boss (bullet flight dirX/dirY, or explosion center to boss).
    bigHitAtMs: number;
    bigHitDirX: number;
    bigHitDirY: number;
    bigHitKind: 'projectile' | 'blast';
    // Gait phase in cycles (unwrapped): advances only by actual travel during Engine.update, not serialized.
    stridePhaseCycles: number;
    // Scalar surged bullCharge speed set on the previous tick (for wall-stop expectedPx).
    bullLastSpeedPxPerSec: number;
    zbFireAccumPx: number;
    zbLastX: number;
    zbLastY: number;
    path: Point[];
    pathGoalX: number;
    pathGoalY: number;
    repathAtMs: number;
    // Active melee standoff: pathGoalX/Y is the exact off-grid point near the target (last path node equals it, not snapped to a cell center).
    standoffActive: boolean;
    // Chase progress detector and committed escape from a pocket (no clocks, uses nowMs).
    chaseProgressX: number;
    chaseProgressY: number;
    chaseProgressAtMs: number;
    chaseEscapeUntilMs: number;
    chaseEscapeDirX: number;
    chaseEscapeDirY: number;
    chaseEscapeSign: number;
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
    /** Navigation/LOS cover: includes boxes at stage 1, excludes them at stages 2–4. */
    obstacles: readonly ColliderShape[];
    /** Living connected inWorld players only. */
    targets: readonly ZombieBossTarget[];
    /** Nearby dangerous grenades ({ x, y }); World already filtered for minimum age and live fuse. */
    grenades: readonly Point[];
    /** Actual body travel during the previous Engine.update (px). */
    movedSinceLastStepPx: number;
    rng: () => number;
}

export interface ZombieBossAiDecision {
    vx: number;
    vy: number;
    rotation: number;
    mode: ZombieBossMode;
    /** Non-null only on the windup start tick (melee / lunge / bull); World sends zombieAttack with the boss id. */
    windupAngle: number | null;
    /** Non-null only on the windup start tick (melee / lunge / bull): attack kind for the boss's zombieAttack. */
    windupAttackKind: BossAttackKind | null;
    /** Non-null on the melee strike tick (turn target id); World computes area/arc damage in the meleeSwingUntilMs window. */
    meleeStrikeTargetId: string | null;
}

export function createZombieBossAiState(nowMs = 0, x = 0, y = 0): ZombieBossAiState {
    return {
        mode: 'chase',
        targetId: null,
        meleeTargetId: null,
        meleeAttackIndex: 0,
        meleeStepUntilMs: 0,
        meleeStepDirX: 1,
        meleeStepDirY: 0,
        meleeSwingUntilMs: 0,
        meleeSwingHitIds: new Set<string>(),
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
        repathAtMs: nowMs,
        standoffActive: false,
        chaseProgressX: x,
        chaseProgressY: y,
        chaseProgressAtMs: nowMs,
        chaseEscapeUntilMs: 0,
        chaseEscapeDirX: 1,
        chaseEscapeDirY: 0,
        chaseEscapeSign: 1
    };
}

// Record a dodge stimulus from a large single hit. hitDir points FROM the source TO the boss (normalized).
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
    meleeStrikeTargetId: string | null = null,
    windupAttackKind: BossAttackKind | null = null
): ZombieBossAiDecision {
    return { vx, vy, rotation, mode: ai.mode, windupAngle, windupAttackKind, meleeStrikeTargetId };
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

// Local body-circle steering: sample directions around the desired heading and choose the traversable one with maximum
// projection onto that heading (alignment == progress per unit speed). No extra random offsets.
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
        // Do not look past the target/waypoint: a segment beyond a nearby point into a wall would reject the correct heading.
        const effLook = Math.min(look, len);
        let bestX = 0;
        let bestY = 0;
        let bestScore = -Infinity;
        for (const off of STEER_OFFSETS_RAD) {
            const a = base + off;
            const ux = Math.cos(a);
            const uy = Math.sin(a);
            if (!isCirclePathClear(x, y, x + ux * effLook, y + uy * effLook, clearR, obstacles)) continue;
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

// Adaptive rays around the target: 64 directions × ≤ 2 points (inner standoff and LOS edge), without rng.
// Along a ray, LOS segments to the target are nested as r grows ⇒ visibility is monotonic (binary-search maximum clear rLos);
// all candidates are strictly within ZB_MELEE_RANGE windup distance (the strike reaches farther, to ZB_MELEE_HIT_RANGE).
const STANDOFF_RAYS = 64;
const STANDOFF_RAY_VECTORS: readonly Point[] = Array.from({ length: STANDOFF_RAYS }, (_, k) => {
    const a = (2 * Math.PI * k) / STANDOFF_RAYS;
    return { x: Math.cos(a), y: Math.sin(a) };
});
const MAX_STANDOFF_EXPANSIONS = BOSS_PATH_MAX_EXPANSIONS;
const STANDOFF_CONNECTORS_LIMIT = 8;
const STANDOFF_NAV_CELL = BOSS_NAV_CELL / 4; // 32 px: fine enough for narrow slots between a wall and bunker.
const FINE_STEER_OFFSETS_RAD: readonly number[] = (() => {
    const unit = Math.PI / 16;
    const out: number[] = [0];
    for (let m = 1; m <= 15; m++) out.push(m * unit, -m * unit);
    out.push(16 * unit);
    return out;
})();

// Dense local steering (32 directions at 11.25° instead of 11 coarse samples): check the segment at BOSS_RADIUS
// starting 16 px from the center so body contact with a wall does not block movement AWAY from it; off=0 is checked first.
function denseSteerVelocity(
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
    const shortLook = BOSS_RADIUS * ZB_STEER_LOOKAHEAD_SHORT_MULT;
    for (const rawLook of [lookahead, shortLook]) {
        const effLook = Math.min(rawLook, len);
        const back = Math.min(16, effLook * 0.5);
        const sxOff = back;
        const exOff = effLook;
        let bestX = 0;
        let bestY = 0;
        let bestScore = -Infinity;
        for (const off of FINE_STEER_OFFSETS_RAD) {
            const a = base + off;
            const ux = Math.cos(a);
            const uy = Math.sin(a);
            if (
                isSegmentBlocked(x + ux * sxOff, y + uy * sxOff, x + ux * exOff, y + uy * exOff, obstacles, BOSS_RADIUS)
            ) {
                continue;
            }
            const score = ux * nx + uy * ny;
            if (score > bestScore + 1e-9) {
                bestScore = score;
                bestX = ux * speed;
                bestY = uy * speed;
            }
        }
        if (bestScore > -Infinity) return { x: bestX, y: bestY };
    }
    return { x: 0, y: 0 };
}

interface StandoffCandidate {
    x: number;
    y: number;
    clearR: number;
    cellIdx: number;
    score: number;
}

interface FineGrid {
    cols: number;
    cell: number;
    isFree: (ix: number, iy: number) => boolean;
    centerOf: (idx: number) => Point;
}

function makeFineGrid(obstacles: readonly ColliderShape[], worldSize: number, clearR: number): FineGrid {
    const cell = STANDOFF_NAV_CELL;
    const cols = Math.max(1, Math.ceil(worldSize / cell));
    const minB = WALL_THICKNESS + clearR;
    const maxB = worldSize - WALL_THICKNESS - clearR;
    const memo = new Uint8Array(cols * cols); // 0 unknown, 1 free, 2 occupied.
    const isFree = (ix: number, iy: number): boolean => {
        if (ix < 0 || iy < 0 || ix >= cols || iy >= cols) return false;
        const idx = iy * cols + ix;
        const m = memo[idx];
        if (m !== 0) return m === 1;
        const cx = (ix + 0.5) * cell;
        const cy = (iy + 0.5) * cell;
        const free =
            cx >= minB &&
            cx <= maxB &&
            cy >= minB &&
            cy <= maxB &&
            !isSegmentBlocked(cx, cy, cx, cy, obstacles, clearR);
        memo[idx] = free ? 1 : 2;
        return free;
    };
    const centerOf = (idx: number): Point => ({
        x: ((idx % cols) + 0.5) * cell,
        y: (Math.floor(idx / cols) + 0.5) * cell
    });
    return { cols, cell, isFree, centerOf };
}

interface HeapNode {
    idx: number;
    f: number;
}

function heapPushLocal(heap: HeapNode[], node: HeapNode): void {
    heap.push(node);
    let i = heap.length - 1;
    while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p].f <= node.f) break;
        heap[i] = heap[p];
        i = p;
    }
    heap[i] = node;
}

function heapPopLocal(heap: HeapNode[]): HeapNode | undefined {
    const top = heap[0];
    if (top === undefined) return undefined;
    const last = heap.pop()!;
    if (heap.length > 0) {
        let i = 0;
        const n = heap.length;
        for (;;) {
            const l = 2 * i + 1;
            if (l >= n) break;
            const r = l + 1;
            const s = r < n && heap[r].f < heap[l].f ? r : l;
            if (heap[s].f >= last.f) break;
            heap[i] = heap[s];
            i = s;
        }
        heap[i] = last;
    }
    return top;
}

interface ReachField {
    startIdx: number;
    g: Float64Array;
    came: Int32Array;
    visited: number[];
    /** First STANDOFF_CONNECTORS_LIMIT closed standoff connector cells (early A* exit). */
    foundConnectors: number[];
}

// One multi-target A* (f = g + distance to target) to a precomputed set of standoff connector cells:
// stops after the first few closed connectors (usually hundreds of expansions rather than the whole map);
// if all candidates are unreachable, returns visited cells for a staging detour.
function computeReachField(
    startX: number,
    startY: number,
    targetX: number,
    targetY: number,
    grid: FineGrid,
    connectorSet: ReadonlySet<number>,
    maxExpansions: number
): ReachField {
    const { cols, cell, isFree } = grid;
    const total = cols * cols;
    const clampCell = (v: number): number => Math.max(0, Math.min(cols - 1, Math.floor(v / cell)));
    const startIdx = clampCell(startY) * cols + clampCell(startX);
    const g = new Float64Array(total).fill(Infinity);
    const came = new Int32Array(total).fill(-1);
    const closed = new Uint8Array(total);
    const heap: HeapNode[] = [];
    const visited: number[] = [];
    const foundConnectors: number[] = [];
    const hAt = (idx: number): number => {
        const cx = ((idx % cols) + 0.5) * cell;
        const cy = (Math.floor(idx / cols) + 0.5) * cell;
        return Math.hypot(cx - targetX, cy - targetY);
    };
    g[startIdx] = 0;
    visited.push(startIdx);
    heapPushLocal(heap, { idx: startIdx, f: hAt(startIdx) });
    if (connectorSet.has(startIdx)) foundConnectors.push(startIdx);

    const dirs: ReadonlyArray<readonly [number, number, number]> = [
        [-1, 0, cell],
        [1, 0, cell],
        [0, -1, cell],
        [0, 1, cell],
        [-1, -1, cell * Math.SQRT2],
        [1, -1, cell * Math.SQRT2],
        [-1, 1, cell * Math.SQRT2],
        [1, 1, cell * Math.SQRT2]
    ];

    let expansions = 0;
    while (heap.length > 0 && expansions < maxExpansions) {
        const item = heapPopLocal(heap);
        if (!item) break;
        const cur = item.idx;
        if (closed[cur]) continue;
        closed[cur] = 1;
        expansions += 1;
        if (connectorSet.has(cur) && !foundConnectors.includes(cur)) {
            foundConnectors.push(cur);
            if (foundConnectors.length >= STANDOFF_CONNECTORS_LIMIT) break;
        }
        const cx = cur % cols;
        const cy = Math.floor(cur / cols);
        for (const [dx, dy, cost] of dirs) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (!isFree(nx, ny)) continue;
            if (dx !== 0 && dy !== 0 && (!isFree(cx + dx, cy) || !isFree(cx, cy + dy))) continue;
            const nIdx = ny * cols + nx;
            if (closed[nIdx]) continue;
            const ng = g[cur] + cost;
            if (ng < g[nIdx] - 1e-9) {
                if (!Number.isFinite(g[nIdx])) visited.push(nIdx);
                g[nIdx] = ng;
                came[nIdx] = cur;
                heapPushLocal(heap, { idx: nIdx, f: ng + hAt(nIdx) });
            }
        }
    }
    return { startIdx, g, came, visited, foundConnectors };
}

// Reconstruct and string-pull the route from (startX, startY) to the center of targetIdx (all segments clear at clearR).
function reconstructFieldPath(
    targetIdx: number,
    field: ReachField,
    grid: FineGrid,
    startX: number,
    startY: number,
    obstacles: readonly ColliderShape[],
    clearR: number
): Point[] {
    const raw: Point[] = [];
    let cur = targetIdx;
    while (cur >= 0 && cur !== field.startIdx) {
        raw.push(grid.centerOf(cur));
        cur = field.came[cur];
    }
    raw.reverse();
    const out: Point[] = [];
    let ax = startX;
    let ay = startY;
    let i = 0;
    while (i < raw.length) {
        let far = i;
        for (let j = raw.length - 1; j > i; j--) {
            if (!isSegmentBlocked(ax, ay, raw[j].x, raw[j].y, obstacles, clearR)) {
                far = j;
                break;
            }
        }
        out.push(raw[far]);
        ax = raw[far].x;
        ay = raw[far].y;
        i = far + 1;
    }
    return out;
}

function pointBodyClearR(
    x: number,
    y: number,
    minB: number,
    maxB: number,
    navClearR: number,
    obstacles: readonly ColliderShape[]
): number {
    if (x < minB || x > maxB || y < minB || y > maxB) return 0;
    if (!isSegmentBlocked(x, y, x, y, obstacles, navClearR)) return navClearR;
    if (!isSegmentBlocked(x, y, x, y, obstacles, BOSS_RADIUS)) return BOSS_RADIUS;
    return 0;
}

// Plan a path to the EXACT off-grid standoff near the target: adaptive rays with body clear of cover and melee LOS,
// ranked by actual path distance from one Dijkstra field (one search per replan, throttled by BOSS_REPATH_MS).
// The final path node is exactly (cx, cy), not a cell center: the last segment is checked at the candidate's clearR.
function planMeleePath(ai: ZombieBossAiState, input: ZombieBossAiInput, tx: number, ty: number): void {
    const { x, y, obstacles, worldSize, nowMs } = input;
    const navClearR = BOSS_RADIUS + ZB_NAV_CLEARANCE;
    const minB = WALL_THICKNESS + BOSS_RADIUS;
    const maxB = worldSize - WALL_THICKNESS - BOSS_RADIUS;
    const rMin = BOSS_RADIUS + 6;
    const rMax = ZB_MELEE_RANGE - 5;

    const rawCandidates: Array<{ x: number; y: number; clearR: number }> = [];
    const pushRaw = (cx: number, cy: number): boolean => {
        const clearR = pointBodyClearR(cx, cy, minB, maxB, navClearR, obstacles);
        if (clearR === 0) return false;
        if (isSegmentBlocked(cx, cy, tx, ty, obstacles, LOS_PAD)) return false;
        rawCandidates.push({ x: cx, y: cy, clearR });
        return true;
    };

    for (const dir of STANDOFF_RAY_VECTORS) {
        let rLos = 0;
        if (!isSegmentBlocked(tx, ty, tx, ty, obstacles, LOS_PAD)) {
            if (!isSegmentBlocked(tx + dir.x * rMax, ty + dir.y * rMax, tx, ty, obstacles, LOS_PAD)) {
                rLos = rMax;
            } else {
                let lo = 0;
                let hi = rMax;
                for (let it = 0; it < 8; it++) {
                    const mid = (lo + hi) * 0.5;
                    if (!isSegmentBlocked(tx + dir.x * mid, ty + dir.y * mid, tx, ty, obstacles, LOS_PAD)) lo = mid;
                    else hi = mid;
                }
                rLos = lo;
            }
        }
        if (rLos < rMin) continue;
        const rOuter = Math.max(rMin, rLos - 2);
        const rBeforeOuter = rawCandidates.length;
        for (let r = rOuter; r >= rMin - 1e-6; r -= 4) {
            if (pushRaw(tx + dir.x * r, ty + dir.y * r)) break;
        }
        const outerAdded = rawCandidates.length > rBeforeOuter;
        const rInTarget = Math.min(rOuter, ZB_CHASE_STOP_DIST - 10);
        for (let r = rInTarget; r >= rMin - 1e-6; r -= 4) {
            if (
                outerAdded &&
                r < rOuter &&
                Math.hypot(
                    rawCandidates[rBeforeOuter].x - (tx + dir.x * r),
                    rawCandidates[rBeforeOuter].y - (ty + dir.y * r)
                ) < 12
            ) {
                continue;
            }
            if (pushRaw(tx + dir.x * r, ty + dir.y * r)) break;
        }
    }

    const grid = makeFineGrid(obstacles, worldSize, navClearR);
    const clampCell = (v: number): number => Math.max(0, Math.min(grid.cols - 1, Math.floor(v / grid.cell)));

    // Precompute connector cell -> best standoff candidate mapping with verified cc -> c segment.
    // All free cells within r<=2 of a candidate qualify if the segment from cell center to (cx, cy) is clear at c.clearR.
    const connectorCandidate = new Map<number, { cand: StandoffCandidate; legLen: number }>();
    const connectorSet = new Set<number>();
    for (let i = 0; i < rawCandidates.length; i++) {
        const rc = rawCandidates[i];
        const ix0 = clampCell(rc.x);
        const iy0 = clampCell(rc.y);
        const dTarget = Math.hypot(rc.x - tx, rc.y - ty);
        for (let r = 0; r <= 2; r++) {
            for (let dy = -r; dy <= r; dy++) {
                for (let dx = -r; dx <= r; dx++) {
                    if (r > 0 && Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
                    const nx = ix0 + dx;
                    const ny = iy0 + dy;
                    if (nx < 0 || ny < 0 || nx >= grid.cols || ny >= grid.cols) continue;
                    if (!grid.isFree(nx, ny)) continue;
                    const cellIdx = ny * grid.cols + nx;
                    const cc = grid.centerOf(cellIdx);
                    const legLen = Math.hypot(cc.x - rc.x, cc.y - rc.y);
                    if (isSegmentBlocked(cc.x, cc.y, rc.x, rc.y, obstacles, rc.clearR)) continue;
                    connectorSet.add(cellIdx);
                    // Candidate priority for the same cell: closer to the strike point in a straight line and with better body clearance.
                    const candRank =
                        legLen + (dTarget > ZB_CHASE_STOP_DIST ? 20 : 0) + (rc.clearR < navClearR ? 10 : 0);
                    const prev = connectorCandidate.get(cellIdx);
                    const prevDTarget = prev ? Math.hypot(prev.cand.x - tx, prev.cand.y - ty) : 0;
                    const prevRank = prev
                        ? prev.legLen +
                          (prevDTarget > ZB_CHASE_STOP_DIST ? 20 : 0) +
                          (prev.cand.clearR < navClearR ? 10 : 0)
                        : Infinity;
                    if (candRank < prevRank - 1e-6) {
                        connectorCandidate.set(cellIdx, {
                            cand: { x: rc.x, y: rc.y, clearR: rc.clearR, cellIdx, score: 0 },
                            legLen
                        });
                    }
                }
            }
        }
    }

    const field = computeReachField(x, y, tx, ty, grid, connectorSet, MAX_STANDOFF_EXPANSIONS);
    const candidates: StandoffCandidate[] = [];
    for (let i = 0; i < field.foundConnectors.length; i++) {
        const cellIdx = field.foundConnectors[i];
        const entry = connectorCandidate.get(cellIdx);
        if (!entry) continue;
        const dTarget = Math.hypot(entry.cand.x - tx, entry.cand.y - ty);
        const score =
            field.g[cellIdx] +
            entry.legLen +
            (dTarget > ZB_CHASE_STOP_DIST ? ZB_CHASE_STOP_DIST * 0.5 : 0) +
            (entry.cand.clearR < navClearR ? BOSS_RADIUS : 0) +
            i * 1e-3;
        candidates.push({ ...entry.cand, score });
    }
    candidates.sort((a, b) => a.score - b.score);

    for (const best of candidates) {
        const path = buildStandoffPolyline(x, y, best, field, grid, obstacles, navClearR);
        if (!path) continue;
        ai.path = path;
        ai.pathGoalX = best.x;
        ai.pathGoalY = best.y;
        ai.standoffActive = true;
        ai.repathAtMs = nowMs + BOSS_REPATH_MS;
        return;
    }

    ai.repathAtMs = nowMs + BOSS_REPATH_MS;
    // Do not erase an active working route with an empty selection; the boss continues it until the next replan window.
    if (ai.path.length > 0) return;

    // Fallback without a standoff: nearest reached cell by straight-line distance to the target as a staging point.
    let stageIdx = -1;
    let bestStageD = Infinity;
    for (const idx of field.visited) {
        const cc = grid.centerOf(idx);
        const d = Math.hypot(cc.x - tx, cc.y - ty);
        if (d < bestStageD - 1e-6) {
            bestStageD = d;
            stageIdx = idx;
        }
    }
    ai.standoffActive = false;
    ai.pathGoalX = tx;
    ai.pathGoalY = ty;
    ai.path = stageIdx >= 0 ? reconstructFieldPath(stageIdx, field, grid, x, y, obstacles, navClearR) : [];
}

// Build an ai.path polyline ending EXACTLY at (best.x, best.y), without snapping the endpoint to a cell center:
// route to free cell S (string-pulled at navClearR) + verified segment S -> c at c.clearR (or directly if visible).
function buildStandoffPolyline(
    x: number,
    y: number,
    best: StandoffCandidate,
    field: ReachField,
    grid: FineGrid,
    obstacles: readonly ColliderShape[],
    navClearR: number
): Point[] | null {
    const path = reconstructFieldPath(best.cellIdx, field, grid, x, y, obstacles, navClearR);
    const lastConn = path.length > 0 ? path[path.length - 1] : { x, y };
    if (isSegmentBlocked(lastConn.x, lastConn.y, best.x, best.y, obstacles, best.clearR)) return null;
    const beforeLast = path.length > 1 ? path[path.length - 2] : { x, y };
    if (path.length > 0 && !isSegmentBlocked(beforeLast.x, beforeLast.y, best.x, best.y, obstacles, best.clearR)) {
        path.pop();
    }
    const tail = path[path.length - 1];
    if (!tail || Math.hypot(tail.x - best.x, tail.y - best.y) > 1e-6) {
        path.push({ x: best.x, y: best.y });
    } else {
        tail.x = best.x;
        tail.y = best.y;
    }
    while (path.length > 1) {
        const nxt = path[1];
        const pad = path.length === 2 ? best.clearR : navClearR;
        if (isSegmentBlocked(x, y, nxt.x, nxt.y, obstacles, pad)) break;
        path.shift();
    }
    const endPt = path[path.length - 1];
    if (!endPt || Math.hypot(endPt.x - best.x, endPt.y - best.y) > 1e-6) {
        path.push({ x: best.x, y: best.y });
    } else {
        endPt.x = best.x;
        endPt.y = best.y;
    }
    return path.length > 0 ? path : null;
}

// Melee chase velocity (px/s) when the direct corridor is blocked: follow ai.path to the exact standoff,
// without moving the goal to a cell center; replan strictly by repathAtMs (at most once per BOSS_REPATH_MS).
function meleeNavVelocity(
    ai: ZombieBossAiState,
    input: ZombieBossAiInput,
    tx: number,
    ty: number,
    speed: number,
    lookahead: number
): Point {
    const { x, y, nowMs, dtSeconds, obstacles } = input;
    const clearR = BOSS_RADIUS + ZB_NAV_CLEARANCE;
    if (isCirclePathClear(x, y, tx, ty, clearR, obstacles)) {
        ai.path.length = 0;
        ai.standoffActive = false;
        ai.repathAtMs = Math.min(ai.repathAtMs, nowMs);
        return steerVelocity(x, y, tx - x, ty - y, speed, obstacles, lookahead);
    }

    if (nowMs + EPS_MS >= ai.repathAtMs) {
        planMeleePath(ai, input, tx, ty);
    }

    // Skip a waypoint only if the next node is directly visible from the body (never cut a blocked corner early).
    while (
        ai.path.length > 1 &&
        (Math.hypot(ai.path[0].x - x, ai.path[0].y - y) <= 8 ||
            !isSegmentBlocked(x, y, ai.path[1].x, ai.path[1].y, obstacles, BOSS_RADIUS))
    ) {
        ai.path.shift();
    }

    const dt = Math.max(dtSeconds, 1e-6);
    const maxStepPx = speed * dt;
    if (ai.path.length > 0) {
        const wp = ai.path[0];
        const wLen = Math.hypot(wp.x - x, wp.y - y);
        if (ai.path.length === 1 && ai.standoffActive && wLen <= BOSS_FINAL_WAYPOINT_RADIUS) {
            return { x: 0, y: 0 };
        }
        // The direct segment to the current waypoint is clear for the body: follow it exactly without steering sideways.
        if (wLen > 1e-6 && !isSegmentBlocked(x, y, wp.x, wp.y, obstacles, BOSS_RADIUS)) {
            const vSpeed = wLen < maxStepPx ? wLen / dt : speed;
            return { x: ((wp.x - x) / wLen) * vSpeed, y: ((wp.y - y) / wLen) * vSpeed };
        }
        const v = denseSteerVelocity(x, y, wp.x - x, wp.y - y, speed, obstacles, lookahead);
        if (Math.hypot(v.x, v.y) > 1e-6) return v;
    }

    // Path exhausted or local steering to the node blocked: steer locally toward the standoff/target until the next repath window.
    const gx = ai.standoffActive ? ai.pathGoalX : tx;
    const gy = ai.standoffActive ? ai.pathGoalY : ty;
    const gDist = Math.hypot(gx - x, gy - y);
    if (ai.standoffActive && gDist <= BOSS_FINAL_WAYPOINT_RADIUS) return { x: 0, y: 0 };
    const fb = denseSteerVelocity(x, y, gx - x, gy - y, speed, obstacles, lookahead);
    if (Math.hypot(fb.x, fb.y) > 1e-6) return fb;
    return denseSteerVelocity(x, y, tx - x, ty - y, speed, obstacles, BOSS_RADIUS * ZB_STEER_LOOKAHEAD_SHORT_MULT);
}

// Return a unit direction toward the target: direct when the corridor is clear, otherwise along the cached A* path.
function navDirection(
    ai: ZombieBossAiState,
    input: ZombieBossAiInput,
    tx: number,
    ty: number,
    lookahead: number
): Point {
    const { x, y, nowMs, obstacles, worldSize } = input;
    const clearR = BOSS_RADIUS + ZB_NAV_CLEARANCE;
    if (isCirclePathClear(x, y, tx, ty, clearR, obstacles)) {
        ai.path.length = 0;
        return steerVelocityUnit(x, y, tx - x, ty - y, obstacles, lookahead);
    }

    while (ai.path.length > 1 && Math.hypot(ai.path[0].x - x, ai.path[0].y - y) <= BOSS_WAYPOINT_RADIUS) {
        ai.path.shift();
    }

    const goalShift = Math.hypot(tx - ai.pathGoalX, ty - ai.pathGoalY) > BOSS_PATH_GOAL_SHIFT;
    const pathDue = nowMs + EPS_MS >= ai.repathAtMs;

    if (goalShift || pathDue) {
        ai.path = findBossPath(x, y, tx, ty, obstacles, worldSize, false, clearR);
        ai.repathAtMs = nowMs + BOSS_REPATH_MS;
        ai.pathGoalX = tx;
        ai.pathGoalY = ty;
        while (ai.path.length > 1 && Math.hypot(ai.path[0].x - x, ai.path[0].y - y) <= BOSS_WAYPOINT_RADIUS) {
            ai.path.shift();
        }
    }

    const goal: Point = ai.path.length > 0 ? ai.path[0] : { x: tx, y: ty };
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

// Foot push-off surge: period 0.5 in phaseCycles -> 2 surges per full gait cycle = exactly 1 surge per foot.
// At liftoff (phaseCycles ≡ 0 and 0.5) the multiplier = 1 with positive derivative (acceleration immediately on push-off),
// peak 1+amp at 0.125 (mod 0.5), trough 1-amp at 0.375 (mod 0.5); mean over any whole number of half-cycles = exactly 1,
// while average speed over ground traveled in a full cycle (Δphase=1) = V_base * sqrt(1 - amp²) (harmonic over phase).
export function strideSurgeMultiplier(phaseCycles: number, amp: number): number {
    return 1 + amp * Math.sin(4 * Math.PI * phaseCycles);
}

// Stride period for the mode that set this tick's velocity; returns null in non-surge modes (phase frozen).
function surgeStridePeriodPx(mode: ZombieBossMode): number | null {
    if (mode === 'chase') return ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX;
    if (mode === 'burst' || mode === 'bullCharge') return ZOMBIE_BOSS_RUN_STRIDE_PERIOD_PX;
    return null;
}

// Advance phase ONLY by actual body displacement during Engine.update (dGroundPx), never by a clock.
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
    const { x, y, nowMs, dtSeconds, obstacles } = input;
    const dx = target.x - x;
    const dy = target.y - y;
    const dist = Math.hypot(dx, dy);
    const rotation = turnTowards(input.rotation, Math.atan2(dy, dx), ZB_TURN_RAD_PER_SEC * dtSeconds);
    // Stop near the target only with melee LOS: if cover blocks it (even within ZB_CHASE_STOP_DIST), navigate around it.
    const meleeLosClear = !isSegmentBlocked(x, y, target.x, target.y, obstacles, LOS_PAD);
    if (dist <= ZB_CHASE_STOP_DIST && meleeLosClear) {
        ai.chaseEscapeUntilMs = 0;
        ai.chaseProgressX = x;
        ai.chaseProgressY = y;
        ai.chaseProgressAtMs = nowMs;
        return makeDecision(ai, 0, 0, rotation);
    }
    if (
        dist <= ZB_MELEE_RANGE &&
        meleeLosClear &&
        !isCirclePathClear(x, y, target.x, target.y, BOSS_RADIUS + ZB_NAV_CLEARANCE, obstacles)
    ) {
        // Already within melee windup range with clear LOS (even though the body corridor to the target center is blocked):
        // hold position until windup starts after cooldown rather than doing a long path replan.
        ai.chaseEscapeUntilMs = 0;
        ai.path.length = 0;
        ai.standoffActive = false;
        ai.chaseProgressX = x;
        ai.chaseProgressY = y;
        ai.chaseProgressAtMs = nowMs;
        return makeDecision(ai, 0, 0, rotation);
    }
    const speed = baseSpeed * strideSurgeMultiplier(ai.stridePhaseCycles, ZOMBIE_BOSS_WALK_SURGE_AMP);

    // Committed local escape from a corner pocket when there is no actual progress for BOSS_STUCK_CHECK_MS.
    if (ai.chaseEscapeUntilMs > nowMs + EPS_MS) {
        const esc = denseSteerVelocity(
            x,
            y,
            ai.chaseEscapeDirX,
            ai.chaseEscapeDirY,
            speed,
            obstacles,
            BOSS_RADIUS * ZB_STEER_LOOKAHEAD_SHORT_MULT
        );
        return makeDecision(ai, esc.x, esc.y, rotation);
    }
    if (ai.chaseEscapeUntilMs !== 0) {
        ai.chaseEscapeUntilMs = 0;
        ai.repathAtMs = nowMs;
        ai.path.length = 0;
    }

    const v = meleeNavVelocity(ai, input, target.x, target.y, speed, BOSS_RADIUS * ZB_STEER_LOOKAHEAD_CHASE_MULT);
    const meleeReadyPos = dist <= ZB_MELEE_RANGE && !isSegmentBlocked(x, y, target.x, target.y, obstacles, LOS_PAD);
    if (meleeReadyPos) {
        // The boss is already at a firing position with LOS; waiting for melee cooldown is not being stuck.
        ai.chaseProgressX = x;
        ai.chaseProgressY = y;
        ai.chaseProgressAtMs = nowMs;
        return makeDecision(ai, v.x, v.y, rotation);
    }

    if (nowMs - ai.chaseProgressAtMs >= BOSS_STUCK_CHECK_MS) {
        const progress = Math.hypot(x - ai.chaseProgressX, y - ai.chaseProgressY);
        ai.chaseProgressX = x;
        ai.chaseProgressY = y;
        ai.chaseProgressAtMs = nowMs;
        if (progress < BOSS_STUCK_MIN_PROGRESS) {
            const baseAngle = Math.atan2(dy, dx);
            const sign = ai.chaseEscapeSign;
            ai.chaseEscapeSign = -sign;
            const offsets = [1.65 * sign, -1.65 * sign, 2.5 * sign, -2.5 * sign, 0.95 * sign, -0.95 * sign, Math.PI];
            for (const probe of [160, BOSS_RADIUS * ZB_STEER_LOOKAHEAD_SHORT_MULT]) {
                let found = false;
                for (const off of offsets) {
                    const a = baseAngle + off;
                    const ux = Math.cos(a);
                    const uy = Math.sin(a);
                    if (
                        isSegmentBlocked(
                            x + ux * 16,
                            y + uy * 16,
                            x + ux * probe,
                            y + uy * probe,
                            obstacles,
                            BOSS_RADIUS
                        )
                    ) {
                        continue;
                    }
                    ai.chaseEscapeDirX = ux;
                    ai.chaseEscapeDirY = uy;
                    found = true;
                    break;
                }
                if (found) break;
            }
            ai.chaseEscapeUntilMs = nowMs + BOSS_ESCAPE_COMMIT_MS;
            ai.path.length = 0;
            const esc = denseSteerVelocity(
                x,
                y,
                ai.chaseEscapeDirX,
                ai.chaseEscapeDirY,
                speed,
                obstacles,
                BOSS_RADIUS * ZB_STEER_LOOKAHEAD_SHORT_MULT
            );
            return makeDecision(ai, esc.x, esc.y, rotation);
        }
    }

    return makeDecision(ai, v.x, v.y, rotation);
}

// Stage 2–3 burst: base ZOMBIE_BOSS_RUN_SPEED with running push-off surge, without stopping early near the target.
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

// Bull charge strictly along locked bullDir with scalar speed surge; heading/rotation do not change.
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
            // Sideways dodge across the bullet's flight line (perpendicular (-dy, dx)).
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
        // Losing the last living target must not reset an existing burst/bull cooldown or post-run lockout.
        if (ai.mode === 'bullWindup' || ai.mode === 'bullCharge') {
            ai.bullReadyAtMs = Math.max(ai.bullReadyAtMs, nowMs + ZB_BULL_COOLDOWN_MS);
        } else if (ai.mode === 'burst') {
            ai.burstReadyAtMs = Math.max(ai.burstReadyAtMs, nowMs + ZB_BURST_COOLDOWN_MS);
            setRunLock(ai, nowMs);
        }
        ai.mode = 'chase';
        ai.path.length = 0;
        ai.meleeStepUntilMs = 0;
        ai.meleeSwingUntilMs = 0;
        ai.meleeSwingHitIds.clear();
        return makeDecision(ai, 0, 0, input.rotation);
    }
    const distToTarget = Math.hypot(target.x - x, target.y - y);
    const aimAngle = Math.atan2(target.y - y, target.x - x);

    // --- Unfinished phases of the current mode (some modes transition to chase below when finished). ---
    if (ai.mode === 'meleeWindup') {
        const mt = input.targets.find((t) => t.id === ai.meleeTargetId);
        const aimTarget = mt ?? target;
        const rot = turnTowards(
            input.rotation,
            Math.atan2(aimTarget.y - y, aimTarget.x - x),
            ZB_MELEE_TURN_RAD_PER_SEC * dtSeconds
        );
        if (nowMs + EPS_MS >= ai.modeUntilMs) {
            ai.mode = 'chase';
            const strikeId = aimTarget.id;
            ai.meleeTargetId = null;
            ai.meleeSwingUntilMs = nowMs + ZB_MELEE_SWING_MS;
            ai.meleeSwingHitIds.clear();
            const dx = Math.cos(rot);
            const dy = Math.sin(rot);
            const stepDist = (ZB_MELEE_STEP_SPEED * ZB_MELEE_STEP_MS) / 1000;
            const clearR = BOSS_RADIUS + ZB_NAV_CLEARANCE;
            if (isCirclePathClear(x, y, x + dx * stepDist, y + dy * stepDist, clearR, obstacles)) {
                ai.meleeStepUntilMs = nowMs + ZB_MELEE_STEP_MS;
                ai.meleeStepDirX = dx;
                ai.meleeStepDirY = dy;
                return makeDecision(ai, dx * ZB_MELEE_STEP_SPEED, dy * ZB_MELEE_STEP_SPEED, rot, null, strikeId);
            }
            ai.meleeStepUntilMs = 0;
            return makeDecision(ai, 0, 0, rot, null, strikeId);
        }
        const dx = aimTarget.x - x;
        const dy = aimTarget.y - y;
        const d = Math.hypot(dx, dy);
        const stepPx = ZB_MELEE_WINDUP_SPEED * dtSeconds;
        const clearR = BOSS_RADIUS + ZB_NAV_CLEARANCE;
        if (d > 1e-6) {
            const ux = dx / d;
            const uy = dy / d;
            if (isCirclePathClear(x, y, x + ux * stepPx, y + uy * stepPx, clearR, obstacles)) {
                return makeDecision(ai, ux * ZB_MELEE_WINDUP_SPEED, uy * ZB_MELEE_WINDUP_SPEED, rot);
            }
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
        // Compare expected travel with the PREVIOUS tick's surged speed that set this displacement's velocity: at a surge trough ratio ≈ 1.
        const expectedPx = ai.bullLastSpeedPxPerSec * dtSeconds;
        if (input.movedSinceLastStepPx < expectedPx * ZB_BULL_WALL_STOP_RATIO) ai.bullStuckTicks += 1;
        else ai.bullStuckTicks = 0;

        if (ai.bullStuckTicks >= ZB_BULL_WALL_STOP_TICKS) {
            ai.mode = 'stagger';
            ai.modeUntilMs = nowMs + ZB_BULL_STAGGER_MS;
            ai.bullStuckTicks = 0;
            ai.bullLastSpeedPxPerSec = 0;
            setRunLock(ai, nowMs);
            ai.bullReadyAtMs = nowMs + ZB_BULL_COOLDOWN_MS; // Bull cooldown starts at the end of the charge.
            return makeDecision(ai, 0, 0, input.rotation);
        }
        if (nowMs + EPS_MS >= ai.modeUntilMs) {
            ai.mode = 'bullRecover';
            ai.modeUntilMs = nowMs + ZB_BULL_RECOVER_MS;
            ai.bullLastSpeedPxPerSec = 0;
            setRunLock(ai, nowMs);
            ai.bullReadyAtMs = nowMs + ZB_BULL_COOLDOWN_MS; // Bull cooldown starts at the end of the charge.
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

    // --- Ground (chase): melee, dodge, bull (stage 4), lunge (stage 3), burst (stages 2–3), walk/chase. ---
    ai.mode = 'chase';
    if (ai.meleeStepUntilMs > 0) {
        if (nowMs + EPS_MS < ai.meleeStepUntilMs) {
            const rot = turnTowards(input.rotation, aimAngle, ZB_MELEE_TURN_RAD_PER_SEC * dtSeconds);
            const lookPx = Math.max(30, ZB_MELEE_STEP_SPEED * dtSeconds);
            const clearR = BOSS_RADIUS + ZB_NAV_CLEARANCE;
            if (
                isCirclePathClear(x, y, x + ai.meleeStepDirX * lookPx, y + ai.meleeStepDirY * lookPx, clearR, obstacles)
            ) {
                return makeDecision(
                    ai,
                    ai.meleeStepDirX * ZB_MELEE_STEP_SPEED,
                    ai.meleeStepDirY * ZB_MELEE_STEP_SPEED,
                    rot
                );
            }
        }
        ai.meleeStepUntilMs = 0;
    }
    const canDodgeNow = nowMs + EPS_MS >= ai.runLockUntilMs;
    const canLungeNow = nowMs + EPS_MS >= ai.runLockUntilMs && nowMs + EPS_MS >= ai.lungeReadyAtMs;
    // Do not start new lunge/bull/burst attacks until the melee swing window ends (higher-priority dodge is not delayed).
    const meleeSwingActive = nowMs + EPS_MS < ai.meleeSwingUntilMs;

    if (
        distToTarget <= ZB_MELEE_RANGE &&
        nowMs + EPS_MS >= ai.nextMeleeAtMs &&
        !isSegmentBlocked(x, y, target.x, target.y, obstacles, LOS_PAD)
    ) {
        const kind = ZB_MELEE_ATTACK_SEQUENCE[ai.meleeAttackIndex % ZB_MELEE_ATTACK_SEQUENCE.length];
        ai.meleeAttackIndex += 1;
        ai.mode = 'meleeWindup';
        ai.modeUntilMs = nowMs + ZB_MELEE_WINDUP_MS;
        ai.nextMeleeAtMs = nowMs + ZB_MELEE_INTERVAL_MS; // Interval from windup start (like ZOMBIE_ATTACK_INTERVAL_MS for zombies).
        ai.meleeTargetId = target.id;
        ai.meleeStepUntilMs = 0;
        ai.meleeSwingUntilMs = 0;
        ai.meleeSwingHitIds.clear();
        ai.path.length = 0;
        ai.chaseEscapeUntilMs = 0;
        return makeDecision(ai, 0, 0, canonicalAngle(aimAngle), canonicalAngle(aimAngle), null, kind);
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
        !meleeSwingActive &&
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
        return makeDecision(ai, 0, 0, canonicalAngle(aimAngle), canonicalAngle(aimAngle), null, 'bull');
    }

    if (
        !meleeSwingActive &&
        stage === 3 &&
        canLungeNow &&
        distToTarget >= ZB_LUNGE_MIN_DIST &&
        distToTarget <= ZB_LUNGE_MAX_DIST
    ) {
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
            return makeDecision(ai, 0, 0, canonicalAngle(aimAngle), canonicalAngle(aimAngle), null, 'lunge');
        }
    }

    if (
        !meleeSwingActive &&
        (stage === 2 || stage === 3) &&
        nowMs + EPS_MS >= ai.burstReadyAtMs &&
        distToTarget > ZB_BURST_MIN_DIST
    ) {
        ai.mode = 'burst';
        ai.modeUntilMs = nowMs + ZB_BURST_MS;
        ai.path.length = 0;
        return burstDecision(ai, input, target);
    }

    const baseSpeed = stage === 1 ? ZOMBIE_BOSS_WALK_SPEED : ZOMBIE_BOSS_CHASE_SPEED;
    return chaseDecision(ai, input, target, baseSpeed);
}
