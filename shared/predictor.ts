import {
    DASH_COOLDOWN_MS,
    DASH_DURATION_MS,
    DASH_STAMINA_COST,
    MAX_TURN_RAD_PER_SEC,
    PLAYER_RADIUS,
    SNAPSHOT_EXTRAPOLATION_MAX_MS,
    STAMINA_MAX
} from './constants.ts';
import { resolveCircle } from './geometry.ts';
import type { ColliderShape } from './geometry.ts';
import { canonicalAngle, computeMoveSpeedPxPerSec, normalizeMove, stepStamina, turnTowards } from './movement.ts';

export type Vec2 = { x: number; y: number };
export type ReconcileState = Vec2 & { vx: number; vy: number; isDead: boolean; teleportSeq: number; rotation?: number };

export class LocalHeroPredictor {
    simPos: Vec2;
    renderOffset: Vec2 = { x: 0, y: 0 };
    renderAngle: number;
    localStamina = STAMINA_MAX;

    private simTimeMs = 0;
    private dashUntilMs = 0;
    private dashReadyAtMs = 0;
    private dashDir: Vec2 = { x: 1, y: 0 };
    private lastTeleportSeq: number | null = null;
    private initialized = false;

    constructor(initialPos: Vec2 = { x: 0, y: 0 }, initialAngle = 0) {
        this.simPos = { x: initialPos.x, y: initialPos.y };
        this.renderAngle = canonicalAngle(initialAngle);
    }

    snapTo(x: number, y: number): void {
        this.simPos = { x, y };
        this.renderOffset = { x: 0, y: 0 };
        this.initialized = true;
    }

    visual = (): Vec2 => ({ x: this.simPos.x + this.renderOffset.x, y: this.simPos.y + this.renderOffset.y });

    advance(
        dtRaw: number,
        moveInput: Vec2,
        running: boolean,
        aimTargetAngle: number,
        colliders: readonly ColliderShape[],
        worldSize: number,
        enabled: boolean,
        dashHint = false,
        slowMultiplier = 1
    ): boolean {
        const dt = Math.min(Math.max(dtRaw, 0), 0.05);
        // Серверные таймеры дэша/кулдауна идут в реальном времени и при отключённом вводе (меню, смерть, офлайн).
        this.simTimeMs += dt * 1000;
        this.renderAngle = turnTowards(this.renderAngle, aimTargetAngle, MAX_TURN_RAD_PER_SEC * dt);
        if (!enabled) return false;

        const move = normalizeMove(moveInput.x, moveInput.y);
        const moving = Math.hypot(move.x, move.y) > 1e-6;
        let dashStarted = false;
        if (dashHint && this.simTimeMs >= this.dashReadyAtMs && this.localStamina >= DASH_STAMINA_COST) {
            this.dashUntilMs = this.simTimeMs + DASH_DURATION_MS;
            this.dashReadyAtMs = this.simTimeMs + DASH_COOLDOWN_MS;
            this.localStamina = Math.max(0, this.localStamina - DASH_STAMINA_COST);
            this.dashDir = moving
                ? { x: move.x, y: move.y }
                : { x: Math.cos(this.renderAngle), y: Math.sin(this.renderAngle) };
            dashStarted = true;
        }

        const isDashing = this.simTimeMs < this.dashUntilMs;
        this.localStamina = stepStamina(this.localStamina, { dtSeconds: dt, running, moving, isDashing });
        const baseSpeed = computeMoveSpeedPxPerSec({
            running,
            moving,
            stamina: this.localStamina,
            isDashing,
            slowed: false
        });
        const dir = isDashing ? this.dashDir : move;
        const next = resolveCircle(
            this.simPos.x + dir.x * baseSpeed * slowMultiplier * dt,
            this.simPos.y + dir.y * baseSpeed * slowMultiplier * dt,
            PLAYER_RADIUS,
            colliders,
            worldSize
        );
        this.simPos.x = next.x;
        this.simPos.y = next.y;

        const decay = Math.exp(-dt / 0.08);
        this.renderOffset.x *= decay;
        this.renderOffset.y *= decay;
        if (Math.abs(this.renderOffset.x) < 1e-4) this.renderOffset.x = 0;
        if (Math.abs(this.renderOffset.y) < 1e-4) this.renderOffset.y = 0;
        return dashStarted;
    }

    reconcile(serverSelf: ReconcileState, ageMs: number): void {
        const age = Math.min(Math.max(ageMs, 0), SNAPSHOT_EXTRAPOLATION_MAX_MS);
        const tx = serverSelf.isDead ? serverSelf.x : serverSelf.x + (serverSelf.vx * age) / 1000;
        const ty = serverSelf.isDead ? serverSelf.y : serverSelf.y + (serverSelf.vy * age) / 1000;
        const teleportChanged = this.lastTeleportSeq !== null && serverSelf.teleportSeq !== this.lastTeleportSeq;
        this.lastTeleportSeq = serverSelf.teleportSeq;

        if (!this.initialized || teleportChanged || Math.hypot(tx - this.simPos.x, ty - this.simPos.y) > 150) {
            this.simPos = { x: serverSelf.x, y: serverSelf.y };
            this.renderOffset = { x: 0, y: 0 };
            this.initialized = true;
            if (teleportChanged && serverSelf.rotation !== undefined)
                this.renderAngle = canonicalAngle(serverSelf.rotation);
            return;
        }
        const before = this.visual();
        this.simPos.x += (tx - this.simPos.x) * 0.35;
        this.simPos.y += (ty - this.simPos.y) * 0.35;
        this.renderOffset = { x: before.x - this.simPos.x, y: before.y - this.simPos.y };
    }
}
