import {
    OIL_SLOW_MULTIPLIER,
    RUN_SPEED,
    RUN_STAMINA_PER_SEC,
    STAMINA_MAX,
    STAMINA_REGEN_PER_SEC,
    WALK_SPEED,
    DASH_SPEED
} from './constants.ts';
import type { Point } from './geometry.ts';

export function normalizeMove(moveX: number, moveY: number): Point {
    if (!Number.isFinite(moveX) || !Number.isFinite(moveY)) return { x: 0, y: 0 };
    const m = Math.hypot(moveX, moveY);
    if (m > 1) return { x: moveX / m, y: moveY / m };
    return { x: moveX, y: moveY };
}

export function computeDashDirection(moveX: number, moveY: number, aimAngle: number): Point {
    const move = normalizeMove(moveX, moveY);
    return Math.hypot(move.x, move.y) > 1e-6
        ? { x: move.x, y: move.y }
        : { x: Math.cos(aimAngle), y: Math.sin(aimAngle) };
}

// Консервативная серверная стамина к моменту обработки рывка на сервере: пока сервер может исполнять расход бега
// (running && moving — по неподтверждённым/текущим вводам), вычитаем расход за время жизни серверного снимка и транзита дэш-input.
export function computeDashStaminaGate(opts: {
    serverStamina: number;
    serverMayDrain: boolean;
    stateAgeMs: number;
    transitMs: number;
}): number {
    if (!opts.serverMayDrain) return opts.serverStamina;
    const seconds = (Math.max(0, opts.stateAgeMs) + Math.max(0, opts.transitMs)) / 1000;
    return Math.max(0, opts.serverStamina - RUN_STAMINA_PER_SEC * seconds);
}

export function canonicalAngle(a: number): number {
    let r = Math.atan2(Math.sin(a), Math.cos(a));
    if (r <= -Math.PI) r += Math.PI * 2;
    return r;
}

export function turnTowards(current: number, target: number, maxDelta: number): number {
    const delta = Math.atan2(Math.sin(target - current), Math.cos(target - current));
    if (Math.abs(delta) <= maxDelta) return canonicalAngle(current + delta);
    return canonicalAngle(current + Math.sign(delta) * maxDelta);
}

export function isSlowedAt(x: number, y: number, puddles: Iterable<{ x: number; y: number; radius: number }>): boolean {
    for (const p of puddles) {
        if (Math.hypot(p.x - x, p.y - y) <= p.radius) return true;
    }
    return false;
}

export interface SpeedInput {
    running: boolean;
    moving: boolean;
    stamina: number;
    isDashing: boolean;
    slowed: boolean;
}

export function computeMoveSpeedPxPerSec(opts: SpeedInput): number {
    if (opts.isDashing) return DASH_SPEED;
    const base = opts.running && opts.moving && opts.stamina > 0 ? RUN_SPEED : WALK_SPEED;
    return opts.slowed ? base * OIL_SLOW_MULTIPLIER : base;
}

export function stepStamina(
    prevStamina: number,
    opts: { dtSeconds: number; running: boolean; moving: boolean; isDashing: boolean }
): number {
    if (opts.isDashing) return prevStamina;
    if (opts.running && opts.moving) {
        // На нуле стамины бег не переключается обратно каждый тик (нет мерцания 300↔540).
        return Math.max(0, prevStamina - RUN_STAMINA_PER_SEC * opts.dtSeconds);
    }
    return Math.min(STAMINA_MAX, prevStamina + STAMINA_REGEN_PER_SEC * opts.dtSeconds);
}
