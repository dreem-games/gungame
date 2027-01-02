import {
    BOSS_AGGRO_RANGE,
    BOSS_ARM_MAX_FIRE_OMEGA,
    BOSS_ARM_MAX_OMEGA,
    BOSS_ARM_SPRING_C,
    BOSS_ARM_SPRING_K,
    BOSS_ARM_SWEEP_AMP_TAU_SEC,
    BOSS_ARM_SWEEP_ERR_GAIN,
    BOSS_ARM_SWEEP_IDLE_AMP,
    BOSS_ARM_SWEEP_MAX_AMP,
    BOSS_ARM_SWEEP_PHASE_OFFSET,
    BOSS_ARM_SWEEP_RATE,
    BOSS_ARM_YAW_MAX_RAD,
    BOSS_BARREL_BLOCK_FALLBACK_MS,
    BOSS_BARREL_BLOCK_REPOSITION_MS,
    BOSS_BARREL_DEBT_DECAY_RATIO,
    BOSS_BARREL_ESCAPE_GOAL_COMMIT_MS,
    BOSS_BARREL_ESCAPE_INDIRECT_SCORE_MULT,
    BOSS_BARREL_ESCAPE_RETRY_MS,
    BOSS_BARREL_REPOSITION_DIRECTIONS,
    BOSS_BARREL_REPOSITION_STILL_SPEED,
    BOSS_BARREL_REPOSITION_RADII_PX,
    BOSS_BODY_AIM_TAU_SEC,
    BOSS_BODY_COURSE_MIN_SPEED,
    BOSS_BODY_TURN_ENTER_RAD,
    BOSS_BODY_TURN_EXIT_RAD,
    BOSS_BULLET_SPEED,
    BOSS_ZOMBIE_AGGRO_RANGE,
    BOSS_BURST_PAUSE_MS,
    BOSS_BURST_SHOTS,
    BOSS_ESCAPE_COMMIT_MS,
    BOSS_FINAL_WAYPOINT_RADIUS,
    BOSS_FIRE_ANGLE_TOLERANCE,
    BOSS_FIRE_INTERVAL_MS,
    BOSS_FIRE_RANGE,
    BOSS_FLUSH_AFTER_MS,
    BOSS_MAX_LEAD_SEC,
    BOSS_FLUSH_DISTANCE,
    BOSS_MAX_DISTANCE,
    BOSS_MIN_DISTANCE,
    BOSS_MOVE_SPEED,
    BOSS_NAV_CELL,
    BOSS_NAV_CLEARANCE,
    BOSS_PATH_GOAL_SHIFT,
    BOSS_PATH_MAX_EXPANSIONS,
    BOSS_PREFERRED_DISTANCE,
    BOSS_RADIUS,
    BOSS_REPATH_MS,
    BOSS_REPOSITION_COMMIT_MS,
    BOSS_RETARGET_CONE_COS,
    BOSS_RETARGET_COOLDOWN_MS,
    BOSS_REACTION_MS,
    BOSS_SPREAD_RAD,
    BOSS_STEER_LOOKAHEAD,
    BOSS_STEER_SAMPLE_STEP,
    BOSS_STUCK_CHECK_MS,
    BOSS_STUCK_MIN_PROGRESS,
    BOSS_STRAFE_SPEED,
    BOSS_STRAFE_SWITCH_MS,
    BOSS_THINK_INTERVAL_MS,
    BOSS_TURN_RAD_PER_SEC,
    BOSS_WAYPOINT_RADIUS,
    BULLET_RADIUS,
    RUN_SPEED,
    TICK_HZ,
    WALL_THICKNESS,
    isZombieId
} from '../shared/constants.ts';
import {
    bossArmMuzzlePosition,
    bossMuzzlePosition,
    bossShoulderPosition,
    segmentShapeT,
    type ColliderShape,
    type Point
} from '../shared/geometry.ts';

export { bossMuzzlePosition };
import { canonicalAngle, turnTowards } from '../shared/movement.ts';

const EPS_MS = 1e-4;

export interface BossTargetState {
    id: string;
    x: number;
    y: number;
    vx: number; // px/s
    vy: number; // px/s
}

export type BossMode = 'idle' | 'engage' | 'hunt' | 'flush' | 'reposition';

export interface BossAiState {
    targetId: string | null;
    nextThinkAtMs: number;
    blockedSinceMs: number | null;
    retargetReadyAtMs: number;
    strafeSign: -1 | 1;
    strafeSwitchAtMs: number;
    nextShotAtMs: number;
    nextBarrelSign: -1 | 1;
    burstLeft: number;
    burstResumeAtMs: number;
    path: Point[];
    hasPathGoal: boolean;
    pathGoalX: number;
    pathGoalY: number;
    repathAtMs: number;
    progressX: number;
    progressY: number;
    progressAtMs: number;
    flankSign: -1 | 1;
    moveLos: boolean;
    commitKind: 'none' | 'reposition' | 'escape';
    commitVx: number;
    commitVy: number;
    commitUntilMs: number;
    headAngle: number;
    bodyAimAngle: number;
    hasAngles: boolean;
    /** World barrel angles: [0] is sign=-1 (armL), [1] is sign=+1 (armR). */
    armAngles: [number, number];
    /** Signed world angular velocities of the barrels (rad/s). */
    armOmegas: [number, number];
    bodyTurning: boolean;
    sweepPhase: number;
    sweepAmp: number;
    /** Accumulated (leaky) geometric LOS block debt in ms for the preferred barrel: grows on !losOk, slowly decays on clear LOS, resets when it fires. */
    barrelBlockDebtMs: number;
    /** Forced movement to another firing position for the preferred barrel is active (internal server state). */
    barrelRepositioning: boolean;
    /** Forced repositioning goal for the preferred barrel (server-only AI state). */
    barrelEscapeGoalX: number;
    barrelEscapeGoalY: number;
    /** nowMs until which the chosen escape goal is held (no switching candidates every 500 ms). */
    barrelEscapeGoalUntilMs: number;
    /** Earliest nowMs to retry the escape firing position search after failure (goal === null). */
    barrelEscapeRetryAtMs: number;
}

export interface BossAiInput {
    x: number;
    y: number;
    rotation: number;
    nowMs: number;
    dtSeconds: number;
    worldSize: number;
    obstacles: readonly ColliderShape[]; // Includes border and cut OBBs (as in physicalColliderShapes).
    targets: readonly BossTargetState[]; // Living connected players only.
    zombies?: readonly BossTargetState[]; // Living zombies are optional close-range firing targets (never for hunting).
    rng: () => number;
}

export interface BossShotIntent {
    x: number;
    y: number;
    angle: number;
    dirX: number;
    dirY: number;
    /** Internal server field identifying the firing barrel; not serialized in playerShot. */
    barrelSign?: -1 | 1;
}

export interface BossAiDecision {
    vx: number; // Desired body velocity in px/s without knockback.
    vy: number; // px/s
    rotation: number; // New body angle.
    headAngle: number; // Instant head azimuth toward the current target.
    armAngles: [number, number]; // World barrel angles [armL(-1), armR(+1)].
    mode: BossMode;
    shot: BossShotIntent | null;
}

export function createBossAiState(nowMs = 0): BossAiState {
    return {
        targetId: null,
        nextThinkAtMs: nowMs,
        blockedSinceMs: null,
        retargetReadyAtMs: 0,
        strafeSign: 1,
        strafeSwitchAtMs: nowMs + BOSS_STRAFE_SWITCH_MS,
        nextShotAtMs: nowMs,
        nextBarrelSign: -1,
        burstLeft: BOSS_BURST_SHOTS,
        burstResumeAtMs: 0,
        path: [],
        hasPathGoal: false,
        pathGoalX: 0,
        pathGoalY: 0,
        repathAtMs: 0,
        progressX: 0,
        progressY: 0,
        progressAtMs: nowMs,
        flankSign: 1,
        moveLos: false,
        commitKind: 'none',
        commitVx: 0,
        commitVy: 0,
        commitUntilMs: 0,
        headAngle: 0,
        bodyAimAngle: 0,
        hasAngles: false,
        armAngles: [0, 0],
        armOmegas: [0, 0],
        bodyTurning: false,
        sweepPhase: 0,
        sweepAmp: BOSS_ARM_SWEEP_IDLE_AMP,
        barrelBlockDebtMs: 0,
        barrelRepositioning: false,
        barrelEscapeGoalX: 0,
        barrelEscapeGoalY: 0,
        barrelEscapeGoalUntilMs: 0,
        barrelEscapeRetryAtMs: 0
    };
}

// Reusable scratch only for synchronous AABB calculation within one iteration (no allocations or retention between calls).
const shapeAabbScratch = new Float64Array(4);

// Write the exact world AABB of the shape expanded by pad to out [minX, minY, maxX, maxY].
function computeShapeAabb(s: ColliderShape, pad: number, out: Float64Array): void {
    if (s.kind !== 'box') {
        const r = s.r + pad;
        out[0] = s.x - r;
        out[1] = s.y - r;
        out[2] = s.x + r;
        out[3] = s.y + r;
        return;
    }
    const c = s.angle === 0 ? 1 : Math.cos(s.angle);
    const sn = s.angle === 0 ? 0 : Math.sin(s.angle);
    const hw = s.halfW + pad;
    const hh = s.halfH + pad;
    // AABB of the box expanded by pad in local axes (halfW+pad, halfH+pad), not the world AABB plus pad.
    const ex = hw * Math.abs(c) + hh * Math.abs(sn);
    const ey = hw * Math.abs(sn) + hh * Math.abs(c);
    out[0] = s.x - ex;
    out[1] = s.y - ey;
    out[2] = s.x + ex;
    out[3] = s.y + ey;
}

export function isSegmentBlocked(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    shapes: readonly ColliderShape[],
    pad = 0
): boolean {
    const segMinX = x0 < x1 ? x0 : x1;
    const segMaxX = x0 > x1 ? x0 : x1;
    const segMinY = y0 < y1 ? y0 : y1;
    const segMaxY = y0 > y1 ? y0 : y1;
    for (const s of shapes) {
        // AABB broadphase: shapes with disjoint AABBs cannot intersect; use the exact test only for candidates.
        computeShapeAabb(s, pad, shapeAabbScratch);
        if (
            shapeAabbScratch[0] > segMaxX ||
            shapeAabbScratch[2] < segMinX ||
            shapeAabbScratch[1] > segMaxY ||
            shapeAabbScratch[3] < segMinY
        ) {
            continue;
        }
        if (segmentShapeT(s, x0, y0, x1, y1, pad) !== null) return true;
    }
    return false;
}

// Check the path of a circle of radius radius at BOSS_STEER_SAMPLE_STEP px intervals: point tests do not suffer
// from t=0 when the start touches an expanded box (unlike a padded segment test from the touching boss's center).
// Firing position for a boss with long barrels: center LOS and at least one barrel clear of cover
// with the body aimed at a target in firing range (a center with LOS can have arms inside a nearby bunker).
export function isBossFiringSpot(
    x: number,
    y: number,
    targetX: number,
    targetY: number,
    obstacles: readonly ColliderShape[]
): boolean {
    if (isSegmentBlocked(x, y, targetX, targetY, obstacles, BULLET_RADIUS)) return false;
    const aimAngle = Math.atan2(targetY - y, targetX - x);
    for (const sign of [-1, 1] as const) {
        const m = bossMuzzlePosition(x, y, aimAngle, sign);
        if (Math.hypot(targetX - m.x, targetY - m.y) > BOSS_FIRE_RANGE) continue;
        if ((targetX - m.x) * Math.cos(aimAngle) + (targetY - m.y) * Math.sin(aimAngle) <= 0) continue;
        if (isSegmentBlocked(x, y, m.x, m.y, obstacles, BULLET_RADIUS)) continue;
        if (isSegmentBlocked(m.x, m.y, targetX, targetY, obstacles, BULLET_RADIUS)) continue;
        return true;
    }
    return false;
}

// The same sample points i/steps (i = 1..steps) and segmentShapeT, but instead of iterating points × all cover,
// calculate the t window inside each cover's expanded AABB once and check only i indices in that window.
// Any point inside the shape is also inside its AABB → no intersections missed and no false ones added.
export function isCirclePathClear(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    radius: number,
    obstacles: readonly ColliderShape[]
): boolean {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const dist = Math.hypot(dx, dy);
    const steps = Math.max(1, Math.ceil(dist / BOSS_STEER_SAMPLE_STEP));
    const segMinX = x0 < x1 ? x0 : x1;
    const segMaxX = x0 > x1 ? x0 : x1;
    const segMinY = y0 < y1 ? y0 : y1;
    const segMaxY = y0 > y1 ? y0 : y1;

    for (const s of obstacles) {
        computeShapeAabb(s, radius, shapeAabbScratch);
        const minX = shapeAabbScratch[0];
        const minY = shapeAabbScratch[1];
        const maxX = shapeAabbScratch[2];
        const maxY = shapeAabbScratch[3];
        if (minX > segMaxX || maxX < segMinX || minY > segMaxY || maxY < segMinY) continue;

        // Clip the segment t ∈ [0, 1] against slabs [minX, maxX] and [minY, maxY] (no rotations or geometry calls).
        let t0 = 0;
        let t1 = 1;
        if (dx === 0) {
            if (x0 < minX || x0 > maxX) continue;
        } else {
            let ta = (minX - x0) / dx;
            let tb = (maxX - x0) / dx;
            if (ta > tb) {
                const tmp = ta;
                ta = tb;
                tb = tmp;
            }
            if (ta > t0) t0 = ta;
            if (tb < t1) t1 = tb;
            if (t0 > t1) continue;
        }
        if (dy === 0) {
            if (y0 < minY || y0 > maxY) continue;
        } else {
            let ta = (minY - y0) / dy;
            let tb = (maxY - y0) / dy;
            if (ta > tb) {
                const tmp = ta;
                ta = tb;
                tb = tmp;
            }
            if (ta > t0) t0 = ta;
            if (tb < t1) t1 = tb;
            if (t0 > t1) continue;
        }

        // A small 1e-9 index margin covers rounding error in t = i / steps: extra i values are still
        // checked by exact segmentShapeT and rejected, while no index from the original set is lost.
        const iStart = Math.max(1, Math.ceil(t0 * steps - 1e-9));
        const iEnd = Math.min(steps, Math.floor(t1 * steps + 1e-9));
        for (let i = iStart; i <= iEnd; i++) {
            const t = i / steps;
            const px = x0 + dx * t;
            const py = y0 + dy * t;
            if (segmentShapeT(s, px, py, px, py, radius) !== null) return false;
        }
    }
    return true;
}

export function hasBossLineOfSight(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    obstacles: readonly ColliderShape[]
): boolean {
    return !isSegmentBlocked(x0, y0, x1, y1, obstacles, BULLET_RADIUS);
}

function angleDiff(from: number, to: number): number {
    return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

function minDistItem(items: readonly { t: BossTargetState; d: number }[], preferId?: string): BossTargetState | null {
    let best: { t: BossTargetState; d: number } | null = null;
    for (const item of items) {
        if (!best) {
            best = item;
            continue;
        }
        if (item.d < best.d - 1e-6) best = item;
        else if (Math.abs(item.d - best.d) <= 1e-6) {
            if (preferId && item.t.id === preferId && best.t.id !== preferId) best = item;
            else if (item.t.id < best.t.id && (!preferId || best.t.id !== preferId)) best = item;
        }
    }
    return best ? best.t : null;
}

function applyTargetSwitch(ai: BossAiState, nextId: string | null, nowMs: number): void {
    if (ai.targetId === nextId) return;
    ai.targetId = nextId;
    ai.blockedSinceMs = null;
    ai.commitKind = 'none';
    ai.commitUntilMs = 0;
    ai.path.length = 0;
    ai.hasPathGoal = false;
    ai.repathAtMs = 0;
    ai.barrelBlockDebtMs = 0;
    ai.barrelRepositioning = false;
    ai.barrelEscapeGoalUntilMs = 0;
    ai.barrelEscapeRetryAtMs = 0;
    ai.nextShotAtMs = Math.max(ai.nextShotAtMs, nowMs + BOSS_REACTION_MS);
}

export function selectBossTarget(
    ai: BossAiState,
    x: number,
    y: number,
    obstacles: readonly ColliderShape[],
    targets: readonly BossTargetState[],
    nowMs: number,
    zombies: readonly BossTargetState[] = []
): BossTargetState | null {
    const current = ai.targetId !== null ? targets.find((t) => t.id === ai.targetId && !isZombieId(t.id)) : undefined;
    if (current) return current;
    if (ai.targetId !== null && isZombieId(ai.targetId)) {
        const curZ = zombies.find((t) => t.id === ai.targetId);
        if (
            curZ &&
            Math.hypot(curZ.x - x, curZ.y - y) <= BOSS_ZOMBIE_AGGRO_RANGE &&
            hasBossLineOfSight(x, y, curZ.x, curZ.y, obstacles)
        ) {
            return curZ;
        }
    }

    const visibleNear: { t: BossTargetState; d: number }[] = [];
    const near: { t: BossTargetState; d: number }[] = [];
    const all: { t: BossTargetState; d: number }[] = [];
    for (const t of targets) {
        if (isZombieId(t.id)) continue;
        const d = Math.hypot(t.x - x, t.y - y);
        all.push({ t, d });
        if (d <= BOSS_AGGRO_RANGE) {
            near.push({ t, d });
            if (hasBossLineOfSight(x, y, t.x, t.y, obstacles)) visibleNear.push({ t, d });
        }
    }
    const visibleZombies: { t: BossTargetState; d: number }[] = [];
    for (const z of zombies) {
        const d = Math.hypot(z.x - x, z.y - y);
        if (d <= BOSS_ZOMBIE_AGGRO_RANGE && hasBossLineOfSight(x, y, z.x, z.y, obstacles)) {
            visibleZombies.push({ t: z, d });
        }
    }
    // Initial target priority: nearest visible human in BOSS_AGGRO_RANGE or zombie in BOSS_ZOMBIE_AGGRO_RANGE
    // (on a tie minDistItem chooses the smaller id, the human). Hunting fallback is humans only, never zombies.
    const chosen = minDistItem([...visibleNear, ...visibleZombies]) ?? minDistItem(near) ?? minDistItem(all);
    applyTargetSwitch(ai, chosen ? chosen.id : null, nowMs);
    return chosen;
}

// When another player's bullet hits the boss: choose the nearest living player in the ±45° sector it came from
// (excluding the current target); if empty, choose the shooter. Cooldown prevents target jitter from bursts.
export function retargetBossOnHit(
    ai: BossAiState,
    nowMs: number,
    bossX: number,
    bossY: number,
    bulletDirX: number,
    bulletDirY: number,
    attackerId: string,
    targets: readonly BossTargetState[]
): boolean {
    if (isZombieId(attackerId) || ai.targetId === attackerId || nowMs + EPS_MS < ai.retargetReadyAtMs) return false;
    const attacker = targets.find((t) => t.id === attackerId && !isZombieId(t.id));

    let incX = -bulletDirX;
    let incY = -bulletDirY;
    let incLen = Math.hypot(incX, incY);
    if (incLen < 1e-6 && attacker) {
        incX = attacker.x - bossX;
        incY = attacker.y - bossY;
        incLen = Math.hypot(incX, incY);
    }

    const inCone: { t: BossTargetState; d: number }[] = [];
    if (incLen > 1e-6) {
        for (const t of targets) {
            if (t.id === ai.targetId || isZombieId(t.id)) continue;
            const dx = t.x - bossX;
            const dy = t.y - bossY;
            const d = Math.hypot(dx, dy);
            if (d < 1e-6) continue;
            if ((dx * incX + dy * incY) / (d * incLen) >= BOSS_RETARGET_CONE_COS) inCone.push({ t, d });
        }
    }

    const chosen = minDistItem(inCone, attackerId) ?? attacker ?? null;
    if (!chosen || chosen.id === ai.targetId) return false;
    applyTargetSwitch(ai, chosen.id, nowMs);
    ai.retargetReadyAtMs = nowMs + BOSS_RETARGET_COOLDOWN_MS;
    return true;
}

interface HeapItem {
    idx: number;
    f: number;
}

function heapPush(heap: HeapItem[], item: HeapItem): void {
    heap.push(item);
    let i = heap.length - 1;
    while (i > 0) {
        const parent = (i - 1) >> 1;
        const a = heap[i];
        const b = heap[parent];
        if (a.f < b.f - 1e-9 || (Math.abs(a.f - b.f) <= 1e-9 && a.idx < b.idx)) {
            heap[i] = b;
            heap[parent] = a;
            i = parent;
        } else break;
    }
}

function heapPop(heap: HeapItem[]): HeapItem | undefined {
    const top = heap[0];
    const last = heap.pop();
    if (!top || !last || heap.length === 0) return top;
    heap[0] = last;
    let i = 0;
    for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let best = i;
        for (const j of [l, r]) {
            if (j >= heap.length) continue;
            const a = heap[j];
            const b = heap[best];
            if (a.f < b.f - 1e-9 || (Math.abs(a.f - b.f) <= 1e-9 && a.idx < b.idx)) best = j;
        }
        if (best === i) break;
        const tmp = heap[i];
        heap[i] = heap[best];
        heap[best] = tmp;
        i = best;
    }
    return top;
}

// A* on BOSS_NAV_CELL cells without diagonal corner cutting, smoothing clear straight segments.
// firingOnly=true: goal is the nearest reachable cell with LOS to (targetX, targetY) outside the BOSS_FLUSH_DISTANCE circle.
export function findBossPath(
    startX: number,
    startY: number,
    targetX: number,
    targetY: number,
    obstacles: readonly ColliderShape[],
    worldSize: number,
    firingOnly = true,
    clearRadius: number = BOSS_RADIUS + BOSS_NAV_CLEARANCE
): Point[] {
    const cols = Math.max(1, Math.ceil(worldSize / BOSS_NAV_CELL));
    const total = cols * cols;
    const cell = BOSS_NAV_CELL;
    const clearR = clearRadius;
    const minB = WALL_THICKNESS + clearR;
    const maxB = worldSize - WALL_THICKNESS - clearR;

    const freeMemo = new Uint8Array(total); // 0 = unknown, 1 = free, 2 = occupied.
    const centerOf = (idx: number): Point => ({
        x: ((idx % cols) + 0.5) * cell,
        y: (Math.floor(idx / cols) + 0.5) * cell
    });
    const isFree = (ix: number, iy: number): boolean => {
        if (ix < 0 || iy < 0 || ix >= cols || iy >= cols) return false;
        const idx = iy * cols + ix;
        if (freeMemo[idx] !== 0) return freeMemo[idx] === 1;
        const cx = (ix + 0.5) * cell;
        const cy = (iy + 0.5) * cell;
        const free =
            cx >= minB && cx <= maxB && cy >= minB && cy <= maxB
                ? !isSegmentBlocked(cx, cy, cx, cy, obstacles, clearR)
                : false;
        freeMemo[idx] = free ? 1 : 2;
        return free;
    };

    const clampCell = (v: number): number => Math.max(0, Math.min(cols - 1, Math.floor(v / cell)));
    const startIx = clampCell(startX);
    const startIy = clampCell(startY);

    const nearestFreeIndex = (ix0: number, iy0: number): number => {
        if (isFree(ix0, iy0)) return iy0 * cols + ix0;
        for (let r = 1; r < cols; r++) {
            let bestIdx = -1;
            let bestD = Infinity;
            for (let dy = -r; dy <= r; dy++) {
                for (let dx = -r; dx <= r; dx++) {
                    if (Math.abs(dx) !== r && Math.abs(dy) !== r) continue;
                    const nx = ix0 + dx;
                    const ny = iy0 + dy;
                    if (!isFree(nx, ny)) continue;
                    const d = dx * dx + dy * dy;
                    if (d < bestD) {
                        bestD = d;
                        bestIdx = ny * cols + nx;
                    }
                }
            }
            if (bestIdx >= 0) return bestIdx;
        }
        return -1;
    };

    const targetIdx = nearestFreeIndex(clampCell(targetX), clampCell(targetY));
    if (targetIdx < 0) return [];
    const targetIx = targetIdx % cols;
    const targetIy = Math.floor(targetIdx / cols);

    const octile = (ix: number, iy: number, tx: number, ty: number): number => {
        const dx = Math.abs(ix - tx);
        const dy = Math.abs(iy - ty);
        return cell * (Math.max(dx, dy) + (Math.SQRT2 - 1) * Math.min(dx, dy));
    };
    const hFor = (ix: number, iy: number): number =>
        firingOnly
            ? Math.max(0, octile(ix, iy, targetIx, targetIy) - BOSS_FLUSH_DISTANCE)
            : octile(ix, iy, targetIx, targetIy);

    const startIdx = startIy * cols + startIx;
    const g = new Float64Array(total).fill(Infinity);
    const came = new Int32Array(total).fill(-1);
    const closed = new Uint8Array(total);
    const heap: HeapItem[] = [];
    g[startIdx] = 0;
    heapPush(heap, { idx: startIdx, f: hFor(startIx, startIy) });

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

    let foundIdx = -1;
    let expansions = 0;
    while (heap.length > 0 && expansions < BOSS_PATH_MAX_EXPANSIONS) {
        const item = heapPop(heap);
        if (!item) break;
        const cur = item.idx;
        if (closed[cur]) continue;
        closed[cur] = 1;
        expansions += 1;

        const cx = cur % cols;
        const cy = Math.floor(cur / cols);
        const cc = centerOf(cur);
        if (firingOnly) {
            const dTarget = Math.hypot(cc.x - targetX, cc.y - targetY);
            if (dTarget >= BOSS_FLUSH_DISTANCE && isBossFiringSpot(cc.x, cc.y, targetX, targetY, obstacles)) {
                foundIdx = cur;
                break;
            }
        } else if (cur === targetIdx) {
            foundIdx = cur;
            break;
        }

        for (const [dx, dy, cost] of dirs) {
            const nx = cx + dx;
            const ny = cy + dy;
            if (!isFree(nx, ny)) continue;
            if (dx !== 0 && dy !== 0 && (!isFree(cx + dx, cy) || !isFree(cx, cy + dy))) continue;
            const nIdx = ny * cols + nx;
            if (closed[nIdx]) continue;
            const ng = g[cur] + cost;
            if (ng < g[nIdx] - 1e-9) {
                g[nIdx] = ng;
                came[nIdx] = cur;
                heapPush(heap, { idx: nIdx, f: ng + hFor(nx, ny) });
            }
        }
    }

    if (foundIdx < 0) {
        if (firingOnly) {
            return findBossPath(startX, startY, targetX, targetY, obstacles, worldSize, false, clearRadius);
        }
        return [];
    }

    const raw: Point[] = [];
    if (foundIdx === startIdx) {
        raw.push(centerOf(foundIdx));
    } else {
        let cur = foundIdx;
        while (cur >= 0 && cur !== startIdx) {
            raw.push(centerOf(cur));
            cur = came[cur];
        }
    }
    raw.reverse();

    // String-pulling: skip intermediate nodes if the segment is clear for the body circle plus margin.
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

function computeLeadPoint(fromX: number, fromY: number, target: BossTargetState): Point {
    const flight = Math.min(BOSS_MAX_LEAD_SEC, Math.hypot(target.x - fromX, target.y - fromY) / BOSS_BULLET_SPEED);
    const speed = Math.hypot(target.vx, target.vy);
    const scale = speed > RUN_SPEED ? RUN_SPEED / speed : 1;
    return {
        x: target.x + target.vx * scale * flight,
        y: target.y + target.vy * scale * flight
    };
}

function barrelClearForTarget(
    x: number,
    y: number,
    rotation: number,
    sign: -1 | 1,
    target: BossTargetState,
    obstacles: readonly ColliderShape[],
    enforceRange = true
): Point | null {
    const m = bossMuzzlePosition(x, y, rotation, sign);
    if (isSegmentBlocked(x, y, m.x, m.y, obstacles, BULLET_RADIUS)) return null;
    const aim = computeLeadPoint(m.x, m.y, target);
    const dist = Math.hypot(aim.x - m.x, aim.y - m.y);
    if (enforceRange && dist > BOSS_FIRE_RANGE) return null;
    const fx = Math.cos(rotation);
    const fy = Math.sin(rotation);
    if ((aim.x - m.x) * fx + (aim.y - m.y) * fy <= 0) return null;
    if (isSegmentBlocked(m.x, m.y, aim.x, aim.y, obstacles, BULLET_RADIUS)) return null;
    return m;
}

interface BarrelShotEval {
    sign: -1 | 1;
    armAngle: number;
    m: Point;
    angleOk: boolean;
    omegaOk: boolean;
    fwdPos: boolean;
    rangeOk: boolean;
    losOk: boolean;
}

function evalBarrelShotReady(check: BarrelShotEval): boolean {
    return check.angleOk && check.omegaOk && check.fwdPos && check.rangeOk && check.losOk;
}

function evaluateBarrelShot(
    x: number,
    y: number,
    rotation: number,
    sign: -1 | 1,
    armAngle: number,
    armOmega: number,
    wantAngle: number,
    leadSh: Point,
    obstacles: readonly ColliderShape[]
): BarrelShotEval {
    const m = bossArmMuzzlePosition(x, y, rotation, armAngle, sign);
    const dxA = leadSh.x - m.x;
    const dyA = leadSh.y - m.y;
    const fwd = dxA * Math.cos(armAngle) + dyA * Math.sin(armAngle);
    const segLen = Math.max(0, fwd);
    const losOk =
        !isSegmentBlocked(x, y, m.x, m.y, obstacles, BULLET_RADIUS) &&
        !isSegmentBlocked(m.x, m.y, leadSh.x, leadSh.y, obstacles, BULLET_RADIUS) &&
        !isSegmentBlocked(
            m.x,
            m.y,
            m.x + Math.cos(armAngle) * segLen,
            m.y + Math.sin(armAngle) * segLen,
            obstacles,
            BULLET_RADIUS
        );
    return {
        sign,
        armAngle,
        m,
        angleOk: Math.abs(angleDiff(wantAngle, armAngle)) <= BOSS_FIRE_ANGLE_TOLERANCE,
        omegaOk: Math.abs(armOmega) <= BOSS_ARM_MAX_FIRE_OMEGA,
        fwdPos: fwd > 0,
        rangeOk: Math.hypot(dxA, dyA) <= BOSS_FIRE_RANGE,
        losOk
    };
}

// Whether (cx, cy) is a firing position for barrel sign, accounting for shoulder, lead, arm cone and three barrel LOS checks.
function isBarrelFiringSpotForSign(
    cx: number,
    cy: number,
    target: BossTargetState,
    sign: -1 | 1,
    obstacles: readonly ColliderShape[],
    worldSize: number
): boolean {
    if (cx < BOSS_RADIUS || cy < BOSS_RADIUS || cx > worldSize - BOSS_RADIUS || cy > worldSize - BOSS_RADIUS)
        return false;
    if (isSegmentBlocked(cx, cy, cx, cy, obstacles, BOSS_RADIUS + BOSS_NAV_CLEARANCE)) return false;
    if (isSegmentBlocked(cx, cy, target.x, target.y, obstacles, BULLET_RADIUS)) return false;
    const bodyAngle = Math.atan2(target.y - cy, target.x - cx);
    const sh = bossShoulderPosition(cx, cy, bodyAngle, sign);
    const lead = computeLeadPoint(sh.x, sh.y, target);
    const wantAngle = Math.atan2(lead.y - sh.y, lead.x - sh.x);
    if (Math.abs(angleDiff(bodyAngle, wantAngle)) > BOSS_ARM_YAW_MAX_RAD - BOSS_FIRE_ANGLE_TOLERANCE) return false;
    const armAngle = wantAngle;
    const m = bossArmMuzzlePosition(cx, cy, bodyAngle, armAngle, sign);
    const dxA = lead.x - m.x;
    const dyA = lead.y - m.y;
    const fwd = dxA * Math.cos(armAngle) + dyA * Math.sin(armAngle);
    if (fwd <= 0 || Math.hypot(dxA, dyA) > BOSS_FIRE_RANGE) return false;
    if (isSegmentBlocked(cx, cy, m.x, m.y, obstacles, BULLET_RADIUS)) return false;
    if (isSegmentBlocked(m.x, m.y, lead.x, lead.y, obstacles, BULLET_RADIUS)) return false;
    if (
        isSegmentBlocked(
            m.x,
            m.y,
            m.x + Math.cos(armAngle) * fwd,
            m.y + Math.sin(armAngle) * fwd,
            obstacles,
            BULLET_RADIUS
        )
    ) {
        return false;
    }
    return true;
}

function steerVelocity(
    x: number,
    y: number,
    wantX: number,
    wantY: number,
    speed: number,
    strafeSign: -1 | 1,
    obstacles: readonly ColliderShape[],
    keepLosTo?: Point
): Point {
    const len = Math.hypot(wantX, wantY);
    if (len < 1e-6 || speed <= 0) return { x: 0, y: 0 };
    const base = Math.atan2(wantY, wantX);
    const offsets = [0, 0.55, -0.55, 1.1, -1.1, 1.75, -1.75];
    const passes = keepLosTo ? 2 : 1;
    for (let pass = 0; pass < passes; pass++) {
        const requireLos = pass === 0;
        for (const rawOff of offsets) {
            const a = base + rawOff * strafeSign;
            const ux = Math.cos(a);
            const uy = Math.sin(a);
            const lx = x + ux * BOSS_STEER_LOOKAHEAD;
            const ly = y + uy * BOSS_STEER_LOOKAHEAD;
            if (!isCirclePathClear(x, y, lx, ly, BOSS_RADIUS + BOSS_NAV_CLEARANCE, obstacles)) continue;
            if (
                requireLos &&
                keepLosTo &&
                isSegmentBlocked(lx, ly, keepLosTo.x, keepLosTo.y, obstacles, BULLET_RADIUS)
            ) {
                continue;
            }
            return { x: ux * speed, y: uy * speed };
        }
    }
    return { x: 0, y: 0 };
}

// Local fan of BOSS_BARREL_REPOSITION_DIRECTIONS (16) directions sorted by proximity to the escape goal:
// ordinary steerVelocity with 0.55 rad steps skips narrow sideways corridors and returns (0,0); the finer fan finds a passage.
function escapeMoveVelocity(
    x: number,
    y: number,
    goalX: number,
    goalY: number,
    speed: number,
    obstacles: readonly ColliderShape[]
): Point {
    const base = Math.atan2(goalY - y, goalX - x);
    const dirs: Array<{ angle: number; err: number }> = [];
    for (let k = 0; k < BOSS_BARREL_REPOSITION_DIRECTIONS; k++) {
        const angle = (k * Math.PI * 2) / BOSS_BARREL_REPOSITION_DIRECTIONS;
        dirs.push({ angle, err: Math.abs(angleDiff(base, angle)) });
    }
    const ordered = dirs.toSorted((a, b) => a.err - b.err || a.angle - b.angle);
    for (const d of ordered) {
        const ux = Math.cos(d.angle);
        const uy = Math.sin(d.angle);
        const lx = x + ux * BOSS_STEER_LOOKAHEAD;
        const ly = y + uy * BOSS_STEER_LOOKAHEAD;
        if (isCirclePathClear(x, y, lx, ly, BOSS_RADIUS + BOSS_NAV_CLEARANCE, obstacles)) {
            return { x: ux * speed, y: uy * speed };
        }
    }
    return { x: 0, y: 0 };
}

// Nearest verified point where the PREFERRED barrel sign (shoulder/muzzle/cone/3 LOS geometry) can fire.
// No rng: deterministic from input; prefers nearby points with a clear direct approach, otherwise closest by radius.
function findBarrelEscapeGoal(
    x: number,
    y: number,
    target: BossTargetState,
    sign: -1 | 1,
    obstacles: readonly ColliderShape[],
    worldSize: number
): Point | null {
    let best: Point | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const radius of BOSS_BARREL_REPOSITION_RADII_PX) {
        for (let k = 0; k < BOSS_BARREL_REPOSITION_DIRECTIONS; k++) {
            const angle = (k * Math.PI * 2) / BOSS_BARREL_REPOSITION_DIRECTIONS;
            const cx = x + radius * Math.cos(angle);
            const cy = y + radius * Math.sin(angle);
            if (!isBarrelFiringSpotForSign(cx, cy, target, sign, obstacles, worldSize)) continue;
            const direct = isCirclePathClear(x, y, cx, cy, BOSS_RADIUS, obstacles);
            const score = radius * (direct ? 1 : BOSS_BARREL_ESCAPE_INDIRECT_SCORE_MULT);
            if (score < bestScore) {
                bestScore = score;
                best = { x: cx, y: cy };
            }
        }
    }
    return best;
}

export function stepBossAi(ai: BossAiState, input: BossAiInput): BossAiDecision {
    const { x, y, nowMs, dtSeconds, obstacles, targets } = input;
    const dtSec = Number.isFinite(dtSeconds) && dtSeconds > 0 ? dtSeconds : 0;
    if (!ai.hasAngles) {
        ai.headAngle = input.rotation;
        ai.bodyAimAngle = input.rotation;
        ai.armAngles = [input.rotation, input.rotation];
        ai.armOmegas = [0, 0];
        ai.hasAngles = true;
    }
    if (nowMs + EPS_MS >= ai.strafeSwitchAtMs) {
        ai.strafeSign = ai.strafeSign === 1 ? -1 : 1;
        ai.strafeSwitchAtMs = nowMs + BOSS_STRAFE_SWITCH_MS;
    }

    const zombieList = input.zombies ?? [];
    const isValidZombieTarget = (z: BossTargetState | undefined): z is BossTargetState =>
        z !== undefined &&
        Math.hypot(z.x - x, z.y - y) <= BOSS_ZOMBIE_AGGRO_RANGE &&
        hasBossLineOfSight(x, y, z.x, z.y, obstacles);

    let target = ai.targetId !== null ? (targets.find((t) => t.id === ai.targetId && !isZombieId(t.id)) ?? null) : null;
    if (ai.targetId !== null && isZombieId(ai.targetId)) {
        const z = zombieList.find((t) => t.id === ai.targetId);
        if (isValidZombieTarget(z)) {
            target = z;
        } else {
            // Drop a zombie target immediately on death, leaving BOSS_ZOMBIE_AGGRO_RANGE or losing LOS, without A* pursuit.
            applyTargetSwitch(ai, null, nowMs);
            ai.nextThinkAtMs = 0; // Reconsider human targets immediately this tick.
            target = null;
        }
    }
    if (!target) {
        // No target (initial selection, human death/disconnect, dropped zombie): reconsider this tick without waiting for a think tick.
        ai.nextThinkAtMs = nowMs + BOSS_THINK_INTERVAL_MS;
        target = selectBossTarget(ai, x, y, obstacles, targets, nowMs, zombieList);
    } else if (nowMs + EPS_MS >= ai.nextThinkAtMs) {
        ai.nextThinkAtMs = nowMs + BOSS_THINK_INTERVAL_MS;
        if (target && isZombieId(target.id)) {
            // Keep the nearby zombie target until it dies or leaves range, rather than switching every tick.
        } else {
            // Priority policy: retain a human while visible and closer than the nearest visible zombie in BOSS_ZOMBIE_AGGRO_RANGE.
            // A nearby visible zombie takes fire if closer than the current human target or the human is not in LOS.
            const humanVisible = hasBossLineOfSight(x, y, target.x, target.y, obstacles);
            const humanDist = Math.hypot(target.x - x, target.y - y);
            const nearZ = minDistItem(
                zombieList.filter((z) => isValidZombieTarget(z)).map((z) => ({ t: z, d: Math.hypot(z.x - x, z.y - y) }))
            );
            if (nearZ && (!humanVisible || Math.hypot(nearZ.x - x, nearZ.y - y) < humanDist)) {
                applyTargetSwitch(ai, nearZ.id, nowMs);
                target = nearZ;
            }
        }
    }

    if (!target) {
        ai.blockedSinceMs = null;
        ai.commitKind = 'none';
        ai.commitUntilMs = 0;
        ai.progressX = x;
        ai.progressY = y;
        ai.progressAtMs = nowMs;
        ai.bodyTurning = false;
        ai.armOmegas = [0, 0];
        ai.barrelBlockDebtMs = 0;
        ai.barrelRepositioning = false;
        ai.barrelEscapeGoalUntilMs = 0;
        ai.barrelEscapeRetryAtMs = 0;
        if (dtSec > 0) {
            ai.sweepAmp += (0 - ai.sweepAmp) * (1 - Math.exp(-dtSec / BOSS_ARM_SWEEP_AMP_TAU_SEC));
        }
        return {
            vx: 0,
            vy: 0,
            rotation: input.rotation,
            headAngle: ai.headAngle,
            armAngles: [ai.armAngles[0], ai.armAngles[1]],
            mode: 'idle',
            shot: null
        };
    }

    const dx = target.x - x;
    const dy = target.y - y;
    const dist = Math.max(1e-6, Math.hypot(dx, dy));
    const ux = dx / dist;
    const uy = dy / dist;
    const canSee = hasBossLineOfSight(x, y, target.x, target.y, obstacles);
    if (canSee) ai.blockedSinceMs = null;
    else if (ai.blockedSinceMs === null) ai.blockedSinceMs = nowMs;

    const barrelTopClear = canSee ? barrelClearForTarget(x, y, input.rotation, -1, target, obstacles, false) : null;
    const barrelBotClear = canSee ? barrelClearForTarget(x, y, input.rotation, 1, target, obstacles, false) : null;
    const anyBarrelClear = barrelTopClear !== null || barrelBotClear !== null;

    let mode: BossMode = 'idle';
    let vx = 0;
    let vy = 0;
    const perpX = -uy * ai.strafeSign;
    const perpY = ux * ai.strafeSign;

    const followPath = (): Point => {
        const goalShifted = Math.hypot(target.x - ai.pathGoalX, target.y - ai.pathGoalY) > BOSS_PATH_GOAL_SHIFT;
        const first = ai.path[0];
        const waypointBlocked = first ? !isCirclePathClear(x, y, first.x, first.y, BOSS_RADIUS, obstacles) : false;
        const hasPath = ai.path.length > 0 && ai.hasPathGoal;
        if (nowMs + EPS_MS >= ai.repathAtMs && (!hasPath || goalShifted || waypointBlocked)) {
            ai.path = findBossPath(x, y, target.x, target.y, obstacles, input.worldSize, true);
            ai.hasPathGoal = true;
            ai.pathGoalX = target.x;
            ai.pathGoalY = target.y;
            ai.repathAtMs = nowMs + BOSS_REPATH_MS;
        }
        while (ai.path.length > 0) {
            const wp = ai.path[0];
            const reach = ai.path.length > 1 ? BOSS_WAYPOINT_RADIUS : BOSS_FINAL_WAYPOINT_RADIUS;
            if (Math.hypot(wp.x - x, wp.y - y) > reach) break;
            ai.path.shift();
        }
        const wp = ai.path[0];
        // Path exhausted: stand until the next replan rather than walking blindly toward a target behind cover.
        if (!wp) return { x: 0, y: 0 };
        const wdx = wp.x - x;
        const wdy = wp.y - y;
        const wLen = Math.hypot(wdx, wdy);
        if (wLen < 1e-6) return { x: 0, y: 0 };
        // Exact step without overshooting the waypoint: shorten the last step to the remaining distance.
        const dt = input.dtSeconds > 1e-6 ? input.dtSeconds : 1 / 60;
        const stepPx = Math.min(BOSS_MOVE_SPEED * dt, wLen);
        return { x: ((wdx / wLen) * stepPx) / dt, y: ((wdy / wLen) * stepPx) / dt };
    };

    if (canSee && anyBarrelClear) {
        mode = 'engage';
        const approaching = dist > BOSS_MAX_DISTANCE;
        let wantX: number;
        let wantY: number;
        let speed: number;
        if (approaching) {
            wantX = ux + perpX * 0.35;
            wantY = uy + perpY * 0.35;
            speed = BOSS_MOVE_SPEED;
        } else if (dist < BOSS_MIN_DISTANCE) {
            wantX = -ux + perpX * 0.75;
            wantY = -uy + perpY * 0.75;
            speed = BOSS_MOVE_SPEED;
        } else {
            const bandErr = Math.max(
                -1,
                Math.min(1, (BOSS_PREFERRED_DISTANCE - dist) / (BOSS_PREFERRED_DISTANCE - BOSS_MIN_DISTANCE))
            );
            wantX = perpX + ux * bandErr;
            wantY = perpY + uy * bandErr;
            speed = BOSS_STRAFE_SPEED;
        }
        const steered = steerVelocity(x, y, wantX, wantY, speed, ai.strafeSign, obstacles, {
            x: target.x,
            y: target.y
        });
        // While closing in, follow an existing A* path or a body-blocked direct route through followPath to its end:
        // otherwise the local 96 px lookahead would interrupt the route every 1–2 steps and oscillate at a pocket.
        const straightBlocked = !isCirclePathClear(
            x,
            y,
            x + ux * BOSS_STEER_LOOKAHEAD,
            y + uy * BOSS_STEER_LOOKAHEAD,
            BOSS_RADIUS,
            obstacles
        );
        const usePath =
            approaching &&
            (ai.path.length > 0 || (steered.x === 0 && steered.y === 0) || straightBlocked) &&
            dist > BOSS_FLUSH_DISTANCE;
        if (usePath) {
            const fp = followPath();
            vx = fp.x;
            vy = fp.y;
        } else {
            vx = steered.x;
            vy = steered.y;
            ai.path.length = 0;
            ai.hasPathGoal = false;
            if (vx === 0 && vy === 0 && dist > BOSS_FLUSH_DISTANCE) {
                const fp = followPath();
                vx = fp.x;
                vy = fp.y;
            }
        }
    } else if (canSee) {
        // The body sees the target but long barrels hit cover: use A* to the nearest genuinely viable firing position.
        mode = 'reposition';
        const fp = followPath();
        vx = fp.x;
        vy = fp.y;
        if (vx === 0 && vy === 0) {
            if (ai.commitKind !== 'reposition') {
                const side = steerVelocity(x, y, perpX, perpY, BOSS_MOVE_SPEED, ai.strafeSign, obstacles);
                ai.commitKind = 'reposition';
                ai.commitVx = side.x;
                ai.commitVy = side.y;
                ai.commitUntilMs = nowMs + BOSS_REPOSITION_COMMIT_MS;
            }
            vx = ai.commitVx;
            vy = ai.commitVy;
        }
    } else {
        mode = ai.blockedSinceMs !== null && nowMs - ai.blockedSinceMs >= BOSS_FLUSH_AFTER_MS ? 'flush' : 'hunt';
        if (ai.moveLos) {
            ai.path.length = 0;
            ai.hasPathGoal = false;
            ai.repathAtMs = 0;
        }
        const fp = followPath();
        vx = fp.x;
        vy = fp.y;
    }
    ai.moveLos = canSee;

    // Committed lateral move (reposition) or stuck escape: direction does not jitter every tick.
    if (ai.commitKind === 'reposition' && !(canSee && !anyBarrelClear && nowMs + EPS_MS < ai.commitUntilMs)) {
        ai.commitKind = 'none';
        ai.commitUntilMs = 0;
    } else if (ai.commitKind === 'escape' && nowMs + EPS_MS >= ai.commitUntilMs) {
        ai.commitKind = 'none';
        ai.commitUntilMs = 0;
    }
    if (ai.commitKind !== 'none') {
        vx = ai.commitVx;
        vy = ai.commitVy;
    }

    // Stuck: the body intended to move but barely moved during BOSS_STUCK_CHECK_MS → escape for the commit window.
    if (nowMs + EPS_MS >= ai.progressAtMs + BOSS_STUCK_CHECK_MS) {
        const moved = Math.hypot(x - ai.progressX, y - ai.progressY);
        const wantsMove = Math.hypot(vx, vy) > 1;
        if (wantsMove && moved < BOSS_STUCK_MIN_PROGRESS) {
            ai.strafeSign = ai.strafeSign === 1 ? -1 : 1;
            ai.flankSign = ai.flankSign === 1 ? -1 : 1;
            ai.path.length = 0;
            ai.hasPathGoal = false;
            ai.repathAtMs = 0;
            const base = Math.atan2(vy, vx) + ai.flankSign * 1.35;
            const escape = steerVelocity(
                x,
                y,
                Math.cos(base),
                Math.sin(base),
                BOSS_MOVE_SPEED,
                ai.strafeSign,
                obstacles
            );
            ai.commitKind = 'escape';
            ai.commitVx = escape.x;
            ai.commitVy = escape.y;
            ai.commitUntilMs = nowMs + BOSS_ESCAPE_COMMIT_MS;
            vx = ai.commitVx;
            vy = ai.commitVy;
        }
        ai.progressX = x;
        ai.progressY = y;
        ai.progressAtMs = nowMs;
    }

    // The head instantly faces the current target without lead or speed limit.
    const angleToTarget = Math.atan2(dy, dx);
    ai.headAngle = canonicalAngle(angleToTarget);

    // Body: heading inertia (tau) + dead-zone hysteresis, limited by BOSS_TURN_RAD_PER_SEC.
    const courseTarget =
        !canSee && Math.hypot(vx, vy) > BOSS_BODY_COURSE_MIN_SPEED ? Math.atan2(vy, vx) : angleToTarget;
    if (dtSec > 0) {
        ai.bodyAimAngle = canonicalAngle(
            ai.bodyAimAngle + angleDiff(ai.bodyAimAngle, courseTarget) * (1 - Math.exp(-dtSec / BOSS_BODY_AIM_TAU_SEC))
        );
    }
    const bodyErr = angleDiff(input.rotation, ai.bodyAimAngle);
    if (Math.abs(bodyErr) > BOSS_BODY_TURN_ENTER_RAD) ai.bodyTurning = true;
    else if (Math.abs(bodyErr) < BOSS_BODY_TURN_EXIT_RAD) ai.bodyTurning = false;
    const rotation =
        ai.bodyTurning && dtSec > 0
            ? turnTowards(input.rotation, ai.bodyAimAngle, BOSS_TURN_RAD_PER_SEC * dtSec)
            : input.rotation;

    // Arms: independent angular springs with overshoot, sweep and a ±BOSS_ARM_YAW_MAX_RAD cone around the body.
    if (dtSec > 0) ai.sweepPhase = (ai.sweepPhase + BOSS_ARM_SWEEP_RATE * dtSec) % (Math.PI * 2);
    const wantWorld: [number, number] = [0, 0];
    const leadPts: [Point, Point] = [
        { x: 0, y: 0 },
        { x: 0, y: 0 }
    ];
    for (let idx = 0; idx < 2; idx++) {
        const sign: -1 | 1 = idx === 0 ? -1 : 1;
        const sh = bossShoulderPosition(x, y, rotation, sign);
        const leadSh = computeLeadPoint(sh.x, sh.y, target);
        leadPts[idx] = leadSh;
        wantWorld[idx] = Math.atan2(leadSh.y - sh.y, leadSh.x - sh.x);
    }
    const maxErr = Math.max(
        Math.abs(angleDiff(ai.armAngles[0], wantWorld[0])),
        Math.abs(angleDiff(ai.armAngles[1], wantWorld[1]))
    );
    const ampTarget = Math.min(BOSS_ARM_SWEEP_MAX_AMP, BOSS_ARM_SWEEP_IDLE_AMP + BOSS_ARM_SWEEP_ERR_GAIN * maxErr);
    if (dtSec > 0) {
        ai.sweepAmp += (ampTarget - ai.sweepAmp) * (1 - Math.exp(-dtSec / BOSS_ARM_SWEEP_AMP_TAU_SEC));
    }

    const steps = Math.max(1, Math.ceil(dtSec * TICK_HZ));
    const subDt = dtSec / steps;
    for (let idx = 0; idx < 2; idx++) {
        const phaseShift = idx === 0 ? 0 : BOSS_ARM_SWEEP_PHASE_OFFSET;
        const sweepOffset = ai.sweepAmp * Math.sin(ai.sweepPhase + phaseShift);
        const relTarget = Math.max(
            -BOSS_ARM_YAW_MAX_RAD,
            Math.min(BOSS_ARM_YAW_MAX_RAD, angleDiff(rotation, wantWorld[idx]) + sweepOffset)
        );
        const servoTarget = rotation + relTarget;
        for (let s = 0; s < steps; s++) {
            const e = angleDiff(ai.armAngles[idx], servoTarget);
            let w = ai.armOmegas[idx] + (BOSS_ARM_SPRING_K * e - BOSS_ARM_SPRING_C * ai.armOmegas[idx]) * subDt;
            w = Math.max(-BOSS_ARM_MAX_OMEGA, Math.min(BOSS_ARM_MAX_OMEGA, w));
            let nextAngle = ai.armAngles[idx] + w * subDt;
            const rel = angleDiff(rotation, nextAngle);
            // Joint cone ±BOSS_ARM_YAW_MAX_RAD from the body (limit the angle while spring torque keeps swinging the arm).
            if (rel > BOSS_ARM_YAW_MAX_RAD) nextAngle = rotation + BOSS_ARM_YAW_MAX_RAD;
            else if (rel < -BOSS_ARM_YAW_MAX_RAD) nextAngle = rotation - BOSS_ARM_YAW_MAX_RAD;
            ai.armAngles[idx] = canonicalAngle(nextAngle);
            ai.armOmegas[idx] = w;
        }
    }

    // Geometric (LOS) block of the preferred barrel when canSee is separate from spring overshoot angleOk/omegaOk:
    // while the preferred barrel's ray is clear, the timer is reset even if the spring is still swinging.
    const preferred = ai.nextBarrelSign;
    const prefIdx = preferred === -1 ? 0 : 1;
    const prefCheck = evaluateBarrelShot(
        x,
        y,
        rotation,
        preferred,
        ai.armAngles[prefIdx],
        ai.armOmegas[prefIdx],
        wantWorld[prefIdx],
        leadPts[prefIdx],
        obstacles
    );
    // Pure geometric block of the preferred barrel: check rays/muzzle at the GEOMETRIC ideal arm aim
    // (want within ±BOSS_ARM_YAW_MAX_RAD of the current body), not the swinging spring angle, so neither spring motion
    // angleOk/omegaOk nor target distance enters this check: debt grows only from blocked LOS.
    const prefRelWant = angleDiff(rotation, wantWorld[prefIdx]);
    const prefGeomArmAngle = rotation + Math.max(-BOSS_ARM_YAW_MAX_RAD, Math.min(BOSS_ARM_YAW_MAX_RAD, prefRelWant));
    const prefGeom = evaluateBarrelShot(
        x,
        y,
        rotation,
        preferred,
        prefGeomArmAngle,
        0,
        wantWorld[prefIdx],
        leadPts[prefIdx],
        obstacles
    );
    const geomBlocked = canSee && !prefGeom.losOk;

    // Accumulated LOS block debt (tolerant of brief flicker while navigating): grows by dt on geomBlocked,
    // decays by BOSS_BARREL_DEBT_DECAY_RATIO on clear LOS, holds when canSee is lost, and resets when the preferred barrel fires.
    const dtMs = dtSec * 1000;
    if (canSee) {
        if (geomBlocked) ai.barrelBlockDebtMs += dtMs;
        else ai.barrelBlockDebtMs = Math.max(0, ai.barrelBlockDebtMs - dtMs * BOSS_BARREL_DEBT_DECAY_RATIO);
    }
    const losBlockedMs = ai.barrelBlockDebtMs;

    // Force repositioning for the preferred barrel only when normal modes leave the body stationary
    // (vx=vy=0 in the P1 trap, so normal followPath/strafe out of cover is not interrupted): hold the goal for the commit window.
    if (
        canSee &&
        losBlockedMs >= BOSS_BARREL_BLOCK_REPOSITION_MS &&
        Math.hypot(vx, vy) < BOSS_BARREL_REPOSITION_STILL_SPEED
    ) {
        // The committed goal (barrelRepositioning) lasts until the commit window ends or it is reached; early reset of barrelRepositioning
        // immediately allows a new search. After goal === null retain normal vx/vy and defer another search by
        // BOSS_BARREL_ESCAPE_RETRY_MS using separate barrelEscapeRetryAtMs (without blocking a later successful commit).
        let hasEscapeGoal = ai.barrelRepositioning;
        if (
            !hasEscapeGoal ||
            nowMs + EPS_MS >= ai.barrelEscapeGoalUntilMs ||
            Math.hypot(ai.barrelEscapeGoalX - x, ai.barrelEscapeGoalY - y) < BOSS_RADIUS
        ) {
            if (nowMs + EPS_MS >= ai.barrelEscapeRetryAtMs) {
                const goal = findBarrelEscapeGoal(x, y, target, preferred, obstacles, input.worldSize);
                if (goal) {
                    ai.barrelEscapeGoalX = goal.x;
                    ai.barrelEscapeGoalY = goal.y;
                    ai.barrelEscapeGoalUntilMs = nowMs + BOSS_BARREL_ESCAPE_GOAL_COMMIT_MS;
                    hasEscapeGoal = true;
                } else {
                    ai.barrelEscapeRetryAtMs = nowMs + BOSS_BARREL_ESCAPE_RETRY_MS;
                    ai.barrelEscapeGoalUntilMs = 0;
                    hasEscapeGoal = false;
                }
            }
        }
        ai.barrelRepositioning = false;
        if (hasEscapeGoal) {
            const escapeV = escapeMoveVelocity(
                x,
                y,
                ai.barrelEscapeGoalX,
                ai.barrelEscapeGoalY,
                BOSS_MOVE_SPEED,
                obstacles
            );
            if (escapeV.x !== 0 || escapeV.y !== 0) {
                ai.barrelRepositioning = true;
                ai.commitKind = 'none';
                ai.commitUntilMs = 0;
                mode = 'reposition';
                vx = escapeV.x;
                vy = escapeV.y;
            }
        }
    } else if (ai.barrelRepositioning) {
        ai.barrelRepositioning = false;
        ai.barrelEscapeGoalUntilMs = 0;
    }

    let shot: BossShotIntent | null = null;
    if (ai.burstLeft <= 0 && nowMs + EPS_MS >= ai.burstResumeAtMs) {
        ai.burstLeft = BOSS_BURST_SHOTS;
    }

    if (nowMs + EPS_MS >= ai.nextShotAtMs && ai.burstLeft > 0 && canSee) {
        // Normally only the preferred nextBarrelSign fires: strict alternation in open terrain.
        let chosen: BarrelShotEval | null = evalBarrelShotReady(prefCheck) ? prefCheck : null;
        if (!chosen && losBlockedMs >= BOSS_BARREL_BLOCK_FALLBACK_MS) {
            // Fallback against a complete trap: preferred barrel LOS has been blocked for a long time and the other is fully ready.
            const other: -1 | 1 = preferred === -1 ? 1 : -1;
            const otherIdx = other === -1 ? 0 : 1;
            const otherCheck = evaluateBarrelShot(
                x,
                y,
                rotation,
                other,
                ai.armAngles[otherIdx],
                ai.armOmegas[otherIdx],
                wantWorld[otherIdx],
                leadPts[otherIdx],
                obstacles
            );
            if (evalBarrelShotReady(otherCheck)) chosen = otherCheck;
        }
        if (chosen) {
            const firedSign = chosen.sign;
            const armAngle = chosen.armAngle;
            const m = chosen.m;
            const spread = (input.rng() + input.rng() - 1) * BOSS_SPREAD_RAD;
            const angle = canonicalAngle(armAngle + spread);
            shot = { x: m.x, y: m.y, angle, dirX: Math.cos(angle), dirY: Math.sin(angle), barrelSign: firedSign };
            // After a fallback shot by other, preferred remains next (its index/order is preserved).
            ai.nextBarrelSign = firedSign === 1 ? -1 : 1;
            ai.burstLeft -= 1;
            if (ai.burstLeft <= 0) ai.burstResumeAtMs = nowMs + BOSS_BURST_PAUSE_MS;
            ai.nextShotAtMs = nowMs + BOSS_FIRE_INTERVAL_MS;
            if (firedSign === preferred) {
                ai.barrelBlockDebtMs = 0;
                if (ai.barrelRepositioning) {
                    ai.barrelRepositioning = false;
                    ai.repathAtMs = 0;
                }
            }
        }
    }

    return {
        vx,
        vy,
        rotation,
        headAngle: ai.headAngle,
        armAngles: [ai.armAngles[0], ai.armAngles[1]],
        mode,
        shot
    };
}
