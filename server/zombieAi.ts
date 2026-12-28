import {
    BOSS_ID,
    ZOMBIE_ATTACK_RANGE,
    ZOMBIE_ESCAPE_COMMIT_MS,
    ZOMBIE_GUNSHOT_HEARING_RANGE,
    ZOMBIE_MEMORY_ARRIVE_RADIUS,
    ZOMBIE_MOVE_SPEED,
    ZOMBIE_NAV_CLEARANCE,
    ZOMBIE_PATH_GOAL_SHIFT,
    ZOMBIE_RADIUS,
    ZOMBIE_REPATH_MS,
    ZOMBIE_STEER_LOOKAHEAD,
    ZOMBIE_STUCK_CHECK_MS,
    ZOMBIE_STUCK_MIN_PROGRESS,
    ZOMBIE_TARGET_MEMORY_MS,
    ZOMBIE_TURN_RAD_PER_SEC,
    ZOMBIE_VISION_RANGE,
    ZOMBIE_WAYPOINT_RADIUS,
    isZombieId
} from '../shared/constants.ts';
import type { ColliderShape, Point } from '../shared/geometry.ts';
import { canonicalAngle, turnTowards } from '../shared/movement.ts';

import { findBossPath, isCirclePathClear, isSegmentBlocked } from './bossAi.ts';

const EPS_MS = 1e-4;
const TARGET_SWITCH_HYSTERESIS = 1.35;
const MELEE_STOP_RATIO = 0.9;
const LOS_PAD = 2; // тот же pad, что у melee-урона и останова в stepZombieMelee (World.ts)
const STEER_OFFSETS_RAD = [0, 0.45, -0.45, 0.95, -0.95, 1.5, -1.5] as const;
const ESCAPE_ANGLE_OFFSET = 1.35;

export interface ZombieTargetState {
    id: string;
    x: number;
    y: number;
}

export interface ZombieGunshotSound {
    playerId: string;
    x: number;
    y: number;
}

export interface ZombieAiState {
    targetId: string | null;
    lastKnownX: number | null;
    lastKnownY: number | null;
    memoryUntilMs: number;
    path: Point[];
    repathAtMs: number;
    goalX: number;
    goalY: number;
    lastCheckX: number | null;
    lastCheckY: number | null;
    stuckCheckAtMs: number;
    wantsMove: boolean;
    escapeUntilMs: number;
    escapeX: number;
    escapeY: number;
    escapeSign: number;
}

export interface ZombieAiInput {
    x: number;
    y: number;
    rotation: number;
    nowMs: number;
    dtSeconds: number;
    worldSize: number;
    obstacles: readonly ColliderShape[];
    targets: readonly ZombieTargetState[]; // живые подключённые игроки; босс/зомби игнорируются внутри
    gunshots?: readonly ZombieGunshotSound[]; // только выстрелы людей, созданные за этот тик
    moveSpeed?: number; // скорость бега px/s (по умолчанию ZOMBIE_MOVE_SPEED = 315)
    hordeAggro?: boolean; // фаза орды: преследует живого человека без условия зрения 1000/LOS, сброс цели при потере (по умолчанию false)
}

export interface ZombieAiDecision {
    vx: number;
    vy: number;
    rotation: number;
}

function isHumanId(id: string): boolean {
    return id !== BOSS_ID && !isZombieId(id);
}

export function createZombieAiState(nowMs = 0, staggerMs = 0): ZombieAiState {
    return {
        targetId: null,
        lastKnownX: null,
        lastKnownY: null,
        memoryUntilMs: 0,
        path: [],
        repathAtMs: nowMs + staggerMs,
        goalX: 0,
        goalY: 0,
        lastCheckX: null,
        lastCheckY: null,
        stuckCheckAtMs: nowMs + ZOMBIE_STUCK_CHECK_MS + staggerMs,
        wantsMove: false,
        escapeUntilMs: 0,
        escapeX: 0,
        escapeY: 0,
        escapeSign: 1
    };
}

function clearZombieTarget(ai: ZombieAiState, x: number, y: number): void {
    ai.targetId = null;
    ai.lastKnownX = null;
    ai.lastKnownY = null;
    ai.memoryUntilMs = 0;
    ai.path.length = 0;
    ai.wantsMove = false;
    ai.lastCheckX = x;
    ai.lastCheckY = y;
}

function localSteer(
    x: number,
    y: number,
    dirX: number,
    dirY: number,
    goalDist: number,
    clearRadius: number,
    obstacles: readonly ColliderShape[],
    speed: number
): Point {
    const len = Math.hypot(dirX, dirY);
    if (len < 1e-6) return { x: 0, y: 0 };
    const base = Math.atan2(dirY, dirX);
    const lookahead = Math.min(ZOMBIE_STEER_LOOKAHEAD, Math.max(24, goalDist));
    for (const offset of STEER_OFFSETS_RAD) {
        const a = base + offset;
        const ux = Math.cos(a);
        const uy = Math.sin(a);
        if (!isCirclePathClear(x, y, x + ux * lookahead, y + uy * lookahead, clearRadius, obstacles)) continue;
        return { x: ux * speed, y: uy * speed };
    }
    return { x: 0, y: 0 };
}

export function stepZombieAi(ai: ZombieAiState, input: ZombieAiInput): ZombieAiDecision {
    const { x, y, rotation, nowMs, obstacles } = input;
    const dt = Number.isFinite(input.dtSeconds) && input.dtSeconds > 0 ? input.dtSeconds : 0;
    const clearR = ZOMBIE_RADIUS + ZOMBIE_NAV_CLEARANCE;
    const moveSpeed =
        input.moveSpeed !== undefined && Number.isFinite(input.moveSpeed) && input.moveSpeed > 0
            ? input.moveSpeed
            : ZOMBIE_MOVE_SPEED;

    let gx = 0;
    let gy = 0;
    let liveGoal = false;

    if (input.hordeAggro === true) {
        // Фаза орды: наступаем на ближайшего живого человека без требования зрения 1000/LOS, без накопления скрытой памяти.
        ai.lastKnownX = null;
        ai.lastKnownY = null;
        ai.memoryUntilMs = 0;
        let nearest: { t: ZombieTargetState; d: number } | null = null;
        let current: { t: ZombieTargetState; d: number } | null = null;
        for (const t of input.targets) {
            if (!isHumanId(t.id)) continue;
            const d = Math.hypot(t.x - x, t.y - y);
            if (t.id === ai.targetId) current = { t, d };
            if (!nearest || d < nearest.d - 1e-6 || (Math.abs(d - nearest.d) <= 1e-6 && t.id < nearest.t.id)) {
                nearest = { t, d };
            }
        }
        const chosen = current && (!nearest || current.d <= nearest.d * TARGET_SWITCH_HYSTERESIS) ? current : nearest;
        if (!chosen) {
            clearZombieTarget(ai, x, y);
            return { vx: 0, vy: 0, rotation: canonicalAngle(rotation) };
        }
        if (ai.targetId !== chosen.t.id) {
            ai.targetId = chosen.t.id;
            ai.path.length = 0;
        }
        gx = chosen.t.x;
        gy = chosen.t.y;
        liveGoal = true;
    } else {
        const visionSq = ZOMBIE_VISION_RANGE * ZOMBIE_VISION_RANGE;

        // Дешёвая проверка квадрата дистанции раньше LOS: isSegmentBlocked вызывается только для целей в радиусе зрения.
        let nearestVis: { t: ZombieTargetState; d: number } | null = null;
        let currentVis: { t: ZombieTargetState; d: number } | null = null;
        for (const t of input.targets) {
            if (!isHumanId(t.id)) continue;
            const dx = t.x - x;
            const dy = t.y - y;
            const d2 = dx * dx + dy * dy;
            if (d2 > visionSq) continue;
            if (isSegmentBlocked(x, y, t.x, t.y, obstacles, LOS_PAD)) continue;
            const entry = { t, d: Math.sqrt(d2) };
            if (t.id === ai.targetId) currentVis = entry;
            if (
                !nearestVis ||
                entry.d < nearestVis.d - 1e-6 ||
                (Math.abs(entry.d - nearestVis.d) <= 1e-6 && t.id < nearestVis.t.id)
            ) {
                nearestVis = entry;
            }
        }

        // Слух: только реальные выстрелы живых людей в радиусе слуха. Запоминает позицию выстрела, но не текущую позицию скрывшегося игрока.
        let bestShot: { id: string; x: number; y: number; d: number } | null = null;
        for (const g of input.gunshots ?? []) {
            if (!isHumanId(g.playerId)) continue;
            const d = Math.hypot(g.x - x, g.y - y);
            if (d > ZOMBIE_GUNSHOT_HEARING_RANGE) continue;
            if (!bestShot || d < bestShot.d - 1e-6 || (Math.abs(d - bestShot.d) <= 1e-6 && g.playerId < bestShot.id)) {
                bestShot = { id: g.playerId, x: g.x, y: g.y, d };
            }
        }
        if (bestShot && input.targets.some((t) => t.id === bestShot.id && isHumanId(t.id))) {
            if (ai.targetId === bestShot.id) {
                ai.lastKnownX = bestShot.x;
                ai.lastKnownY = bestShot.y;
                ai.memoryUntilMs = nowMs + ZOMBIE_TARGET_MEMORY_MS;
            } else {
                const curDist =
                    ai.lastKnownX !== null && ai.lastKnownY !== null && nowMs + EPS_MS < ai.memoryUntilMs
                        ? Math.hypot(ai.lastKnownX - x, ai.lastKnownY - y)
                        : Infinity;
                if (currentVis === null && bestShot.d * TARGET_SWITCH_HYSTERESIS < curDist) {
                    ai.targetId = bestShot.id;
                    ai.lastKnownX = bestShot.x;
                    ai.lastKnownY = bestShot.y;
                    ai.memoryUntilMs = nowMs + ZOMBIE_TARGET_MEMORY_MS;
                    ai.path.length = 0;
                }
            }
        }

        if (nearestVis) {
            const chosenVis =
                currentVis && currentVis.d <= nearestVis.d * TARGET_SWITCH_HYSTERESIS ? currentVis : nearestVis;
            if (ai.targetId !== chosenVis.t.id) {
                ai.targetId = chosenVis.t.id;
                ai.path.length = 0;
            }
            ai.lastKnownX = chosenVis.t.x;
            ai.lastKnownY = chosenVis.t.y;
            ai.memoryUntilMs = nowMs + ZOMBIE_TARGET_MEMORY_MS;
            gx = chosenVis.t.x;
            gy = chosenVis.t.y;
            liveGoal = true;
        } else {
            const lkx = ai.lastKnownX;
            const lky = ai.lastKnownY;
            const targetId = ai.targetId;
            const memoryValid =
                targetId !== null &&
                isHumanId(targetId) &&
                lkx !== null &&
                lky !== null &&
                nowMs + EPS_MS < ai.memoryUntilMs &&
                input.targets.some((t) => t.id === targetId && isHumanId(t.id));
            if (!memoryValid || lkx === null || lky === null) {
                clearZombieTarget(ai, x, y);
                return { vx: 0, vy: 0, rotation: canonicalAngle(rotation) };
            }
            gx = lkx;
            gy = lky;
            // Дошёл до последней известной точки и никого не увидел — цель сбрасывается, зомби стоит на месте.
            if (Math.hypot(gx - x, gy - y) <= ZOMBIE_MEMORY_ARRIVE_RADIUS) {
                clearZombieTarget(ai, x, y);
                return { vx: 0, vy: 0, rotation: canonicalAngle(rotation) };
            }
        }
    }

    const dx = gx - x;
    const dy = gy - y;
    const dist = Math.hypot(dx, dy);
    const targetAngle = Math.atan2(dy, dx);
    const nextRotation = turnTowards(rotation, targetAngle, ZOMBIE_TURN_RAD_PER_SEC * dt);

    // Останавливаемся для удара только по реальной видимой цели (не по точке памяти) и при чистом простреле.
    if (
        liveGoal &&
        dist <= ZOMBIE_ATTACK_RANGE * MELEE_STOP_RATIO &&
        !isSegmentBlocked(x, y, gx, gy, obstacles, LOS_PAD)
    ) {
        ai.wantsMove = false;
        ai.lastCheckX = x;
        ai.lastCheckY = y;
        return { vx: 0, vy: 0, rotation: nextRotation };
    }

    if (ai.lastCheckX === null || ai.lastCheckY === null || nowMs + EPS_MS >= ai.stuckCheckAtMs) {
        if (
            ai.lastCheckX !== null &&
            ai.lastCheckY !== null &&
            ai.wantsMove &&
            nowMs + EPS_MS >= ai.escapeUntilMs &&
            Math.hypot(x - ai.lastCheckX, y - ai.lastCheckY) < ZOMBIE_STUCK_MIN_PROGRESS
        ) {
            ai.escapeSign = -ai.escapeSign;
            const escapeAngle = targetAngle + ai.escapeSign * ESCAPE_ANGLE_OFFSET;
            ai.escapeX = Math.cos(escapeAngle);
            ai.escapeY = Math.sin(escapeAngle);
            ai.escapeUntilMs = nowMs + ZOMBIE_ESCAPE_COMMIT_MS;
            ai.repathAtMs = 0;
            ai.path.length = 0;
        }
        ai.lastCheckX = x;
        ai.lastCheckY = y;
        ai.stuckCheckAtMs = nowMs + ZOMBIE_STUCK_CHECK_MS;
    }

    ai.wantsMove = true;
    if (nowMs + EPS_MS < ai.escapeUntilMs) {
        const v = localSteer(x, y, ai.escapeX, ai.escapeY, ZOMBIE_STEER_LOOKAHEAD, clearR, obstacles, moveSpeed);
        return { vx: v.x, vy: v.y, rotation: nextRotation };
    }

    let dirX = dx;
    let dirY = dy;
    let goalDist = dist;
    if (isCirclePathClear(x, y, gx, gy, clearR, obstacles)) {
        ai.path.length = 0;
    } else {
        const goalShift = Math.hypot(gx - ai.goalX, gy - ai.goalY);
        if (nowMs + EPS_MS >= ai.repathAtMs && (ai.path.length === 0 || goalShift > ZOMBIE_PATH_GOAL_SHIFT)) {
            ai.path = findBossPath(x, y, gx, gy, obstacles, input.worldSize, false, clearR);
            ai.repathAtMs = nowMs + ZOMBIE_REPATH_MS;
            ai.goalX = gx;
            ai.goalY = gy;
        }
        while (ai.path.length > 1 && Math.hypot(ai.path[0].x - x, ai.path[0].y - y) <= ZOMBIE_WAYPOINT_RADIUS) {
            ai.path.shift();
        }
        if (ai.path.length > 1) {
            dirX = ai.path[0].x - x;
            dirY = ai.path[0].y - y;
            goalDist = Math.hypot(dirX, dirY);
        }
    }

    const v = localSteer(x, y, dirX, dirY, goalDist, clearR, obstacles, moveSpeed);
    return { vx: v.x, vy: v.y, rotation: nextRotation };
}
