import {
    DASH_COOLDOWN_MS,
    DASH_DURATION_MS,
    DASH_SPEED,
    DASH_STAMINA_COST,
    MAX_FRAME_MS,
    MAX_TURN_RAD_PER_SEC,
    PLAYER_RADIUS,
    RECONCILE_DASH_HARD_SNAP_PX,
    RECONCILE_STUCK_ERR_PX,
    SNAPSHOT_EXTRAPOLATION_MAX_MS,
    STAMINA_MAX
} from './constants.ts';
import { resolveCircle } from './geometry.ts';
import type { ColliderShape } from './geometry.ts';
import {
    canonicalAngle,
    computeDashDirection,
    computeMoveSpeedPxPerSec,
    normalizeMove,
    stepStamina,
    turnTowards
} from './movement.ts';
import type { SelfDashState } from './protocol.ts';

export type Vec2 = { x: number; y: number };
export type ReconcileState = Vec2 & {
    vx: number;
    vy: number;
    isDead: boolean;
    teleportSeq: number;
    rotation?: number;
    stamina?: number;
    dash?: SelfDashState;
};

export class LocalHeroPredictor {
    simPos: Vec2;
    renderOffset: Vec2 = { x: 0, y: 0 };
    renderAngle: number;
    localStamina = STAMINA_MAX;
    // seq of a sent input with dash:true whose outcome is not yet confirmed by the server's tick ackInputSeq (null means none pending).
    pendingDashSeq: number | null = null;

    private simTimeMs = 0;
    private dashUntilMs = 0;
    private dashReadyAtMs = 0;
    private dashDir: Vec2 = { x: 1, y: 0 };
    private lastTeleportSeq: number | null = null;
    private initialized = false;
    // simPos before the frame that started the local dash (for exact rollback when sendInput === false).
    private posBeforeDashStart: Vec2 | null = null;
    // Watchdog for persistent error (> RECONCILE_STUCK_ERR_PX = 60 px, less than the 92 px thinWall crossing) without simPos movement between reconciles.
    private stuckErrCount = 0;
    private prevReconcileSimX = 0;
    private prevReconcileSimY = 0;

    constructor(initialPos: Vec2 = { x: 0, y: 0 }, initialAngle = 0) {
        this.simPos = { x: initialPos.x, y: initialPos.y };
        this.renderAngle = canonicalAngle(initialAngle);
    }

    snapTo(x: number, y: number): void {
        this.simPos = { x, y };
        this.renderOffset = { x: 0, y: 0 };
        this.initialized = true;
        this.dashUntilMs = this.simTimeMs;
        this.pendingDashSeq = null;
        this.posBeforeDashStart = null;
        this.stuckErrCount = 0;
        this.prevReconcileSimX = x;
        this.prevReconcileSimY = y;
    }

    resetForSession(): void {
        this.pendingDashSeq = null;
        this.dashUntilMs = 0;
        this.dashReadyAtMs = this.simTimeMs;
        this.dashDir = { x: 1, y: 0 };
        this.localStamina = STAMINA_MAX;
        this.renderOffset = { x: 0, y: 0 };
        this.initialized = false;
        this.lastTeleportSeq = null;
        this.posBeforeDashStart = null;
        this.stuckErrCount = 0;
        this.prevReconcileSimX = this.simPos.x;
        this.prevReconcileSimY = this.simPos.y;
    }

    noteDashSent(seq: number): void {
        this.pendingDashSeq = seq;
        this.posBeforeDashStart = null;
    }

    rollbackLocalDashStart(): void {
        this.localStamina = Math.min(STAMINA_MAX, this.localStamina + DASH_STAMINA_COST);
        this.dashUntilMs = this.simTimeMs;
        this.dashReadyAtMs = this.simTimeMs;
        if (this.posBeforeDashStart !== null) {
            this.simPos = { x: this.posBeforeDashStart.x, y: this.posBeforeDashStart.y };
            this.posBeforeDashStart = null;
        }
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
        slowMultiplier = 1,
        serverGateOk: boolean | null = null
    ): boolean {
        const dt = Math.min(Math.max(dtRaw, 0), 0.05);
        const frameStartMs = this.simTimeMs;
        const frameEndMs = frameStartMs + dt * 1000;
        // Server dash/cooldown timers advance even when input is disabled (menu, death, offline).
        this.simTimeMs = frameEndMs;
        this.renderAngle = turnTowards(this.renderAngle, aimTargetAngle, MAX_TURN_RAD_PER_SEC * dt);
        if (!enabled) return false;

        const move = normalizeMove(moveInput.x, moveInput.y);
        const moving = Math.hypot(move.x, move.y) > 1e-6;
        const gateOpen = serverGateOk === null || serverGateOk;
        let dashStarted = false;
        if (
            dashHint &&
            gateOpen &&
            frameStartMs >= this.dashReadyAtMs &&
            frameStartMs >= this.dashUntilMs &&
            this.localStamina >= DASH_STAMINA_COST
        ) {
            this.posBeforeDashStart = { x: this.simPos.x, y: this.simPos.y };
            this.dashUntilMs = frameStartMs + DASH_DURATION_MS;
            this.dashReadyAtMs = frameStartMs + DASH_COOLDOWN_MS;
            this.localStamina = Math.max(0, this.localStamina - DASH_STAMINA_COST);
            this.dashDir = computeDashDirection(moveInput.x, moveInput.y, this.renderAngle);
            dashStarted = true;
        }

        // Exact intersection of the frame with the dash interval: dash length is always 250 ms × DASH_SPEED (~750 px), regardless of FPS.
        const dashMs =
            frameStartMs < this.dashUntilMs ? Math.max(0, Math.min(frameEndMs, this.dashUntilMs) - frameStartMs) : 0;
        const dashSec = Math.min(dt, dashMs / 1000);
        const walkSec = Math.max(0, dt - dashSec);

        if (dashSec > 0) {
            this.localStamina = stepStamina(this.localStamina, {
                dtSeconds: dashSec,
                running,
                moving,
                isDashing: true
            });
            // Oil does not slow the dash itself on the server (computeMoveSpeedPxPerSec returns DASH_SPEED when isDashing).
            const dashSpeed = computeMoveSpeedPxPerSec({
                running,
                moving,
                stamina: this.localStamina,
                isDashing: true,
                slowed: false
            });
            // Movement substep ≤ PLAYER_RADIUS (30 px < thinWall collision band half-width 46 px): from wall contact, the hero center
            // cannot cross the resolveCircle band midpoint in one substep and be pushed to the other side, even at 20 FPS.
            const subSteps = Math.max(1, Math.ceil(dashSec / (PLAYER_RADIUS / DASH_SPEED)));
            const subSec = dashSec / subSteps;
            for (let s = 0; s < subSteps; s++) {
                const next = resolveCircle(
                    this.simPos.x + this.dashDir.x * dashSpeed * subSec,
                    this.simPos.y + this.dashDir.y * dashSpeed * subSec,
                    PLAYER_RADIUS,
                    colliders,
                    worldSize
                );
                this.simPos.x = next.x;
                this.simPos.y = next.y;
            }
        }
        if (walkSec > 0) {
            this.localStamina = stepStamina(this.localStamina, {
                dtSeconds: walkSec,
                running,
                moving,
                isDashing: false
            });
            const walkSpeed =
                computeMoveSpeedPxPerSec({
                    running,
                    moving,
                    stamina: this.localStamina,
                    isDashing: false,
                    slowed: false
                }) * slowMultiplier;
            const next = resolveCircle(
                this.simPos.x + move.x * walkSpeed * walkSec,
                this.simPos.y + move.y * walkSpeed * walkSec,
                PLAYER_RADIUS,
                colliders,
                worldSize
            );
            this.simPos.x = next.x;
            this.simPos.y = next.y;
        }

        const decay = Math.exp(-dt / 0.08);
        this.renderOffset.x *= decay;
        this.renderOffset.y *= decay;
        if (Math.abs(this.renderOffset.x) < 1e-4) this.renderOffset.x = 0;
        if (Math.abs(this.renderOffset.y) < 1e-4) this.renderOffset.y = 0;
        return dashStarted;
    }

    reconcile(serverSelf: ReconcileState, ageMs: number, ackInputSeq?: number): void {
        // Compatibility with direct calls without ackInputSeq (pure predictor tests, direct browser checks):
        if (ackInputSeq === undefined) {
            const age = Math.min(Math.max(ageMs, 0), SNAPSHOT_EXTRAPOLATION_MAX_MS);
            const tx = serverSelf.isDead ? serverSelf.x : serverSelf.x + (serverSelf.vx * age) / 1000;
            const ty = serverSelf.isDead ? serverSelf.y : serverSelf.y + (serverSelf.vy * age) / 1000;
            const teleportChanged = this.lastTeleportSeq !== null && serverSelf.teleportSeq !== this.lastTeleportSeq;
            this.lastTeleportSeq = serverSelf.teleportSeq;

            if (!this.initialized || teleportChanged || Math.hypot(tx - this.simPos.x, ty - this.simPos.y) > 150) {
                this.snapTo(serverSelf.x, serverSelf.y);
                if (teleportChanged && serverSelf.rotation !== undefined)
                    this.renderAngle = canonicalAngle(serverSelf.rotation);
                return;
            }
            const before = this.visual();
            this.simPos.x += (tx - this.simPos.x) * 0.35;
            this.simPos.y += (ty - this.simPos.y) * 0.35;
            this.renderOffset = { x: before.x - this.simPos.x, y: before.y - this.simPos.y };
            return;
        }

        // Network mode: ackInputSeq is the input seq already processed by a COMPLETED server tick (tickAckInputSeq).
        const ageTimerMs = Math.min(Math.max(ageMs, 0), MAX_FRAME_MS);
        const outcomeKnown = this.pendingDashSeq === null || ackInputSeq >= this.pendingDashSeq;
        const serverDash = serverSelf.dash;

        if (this.pendingDashSeq !== null && outcomeKnown) {
            // The server completed a tick with our input but rejected this dash (self.dash has another seq or is absent); cancel locally.
            if (!serverDash || serverDash.seq !== this.pendingDashSeq) {
                this.dashUntilMs = this.simTimeMs;
            }
            this.pendingDashSeq = null;
        }

        if (outcomeKnown) {
            if (serverSelf.stamina !== undefined) this.localStamina = serverSelf.stamina;
            if (serverDash) {
                const cdRemMs = Math.max(0, serverDash.cooldownMs - ageTimerMs);
                this.dashReadyAtMs = this.simTimeMs + cdRemMs;
            } else {
                this.dashReadyAtMs = this.simTimeMs;
            }
        }

        const teleportChanged = this.lastTeleportSeq !== null && serverSelf.teleportSeq !== this.lastTeleportSeq;
        this.lastTeleportSeq = serverSelf.teleportSeq;
        if (!this.initialized || teleportChanged || serverSelf.isDead) {
            this.snapTo(serverSelf.x, serverSelf.y);
            if (teleportChanged && serverSelf.rotation !== undefined)
                this.renderAngle = canonicalAngle(serverSelf.rotation);
            if (serverSelf.stamina !== undefined) this.localStamina = serverSelf.stamina;
            return;
        }

        // Snapshot predates the tick processing our dash: do not pull the position back to the server's pre-dash point.
        if (!outcomeKnown) return;

        const posAgeMs = Math.min(ageTimerMs, SNAPSHOT_EXTRAPOLATION_MAX_MS);
        // Extrapolation is limited by remaining server dash movement: on the last dash tick remainingMs=0 (leadMs=0),
        // preventing overshoot past the dash endpoint at 3000 px/s.
        const motionLeftMs = serverDash ? Math.max(0, serverDash.remainingMs) : 0;
        const leadMs = serverDash ? Math.min(posAgeMs, motionLeftMs) : posAgeMs;
        const tx = serverSelf.x + (serverSelf.vx * leadMs) / 1000;
        const ty = serverSelf.y + (serverSelf.vy * leadMs) / 1000;
        const localDashing = this.simTimeMs < this.dashUntilMs;
        const dashActive = localDashing || motionLeftMs > 0;

        const errDist = Math.hypot(tx - this.simPos.x, ty - this.simPos.y);
        if (!dashActive) {
            if (errDist > RECONCILE_DASH_HARD_SNAP_PX) {
                this.snapTo(serverSelf.x, serverSelf.y);
                return;
            }
            if (errDist > RECONCILE_STUCK_ERR_PX) {
                // Error >60 px persists without simPos movement between reconcile starts (correction pushes into the OBB, while resolveCircle
                // returns it to the same side): 3 snapshots without progress yield position control to the server, breaking the loop.
                const movedSinceLastRec = Math.hypot(
                    this.simPos.x - this.prevReconcileSimX,
                    this.simPos.y - this.prevReconcileSimY
                );
                this.stuckErrCount = movedSinceLastRec < 4 ? this.stuckErrCount + 1 : 0;
                this.prevReconcileSimX = this.simPos.x;
                this.prevReconcileSimY = this.simPos.y;
                if (this.stuckErrCount >= 3) {
                    this.snapTo(serverSelf.x, serverSelf.y);
                    return;
                }
            } else {
                this.stuckErrCount = 0;
            }
        } else {
            this.stuckErrCount = 0;
        }

        const before = this.visual();
        let ex = tx - this.simPos.x;
        let ey = ty - this.simPos.y;
        if (dashActive) {
            // While the client or server dash is active, do not pull the hero back along dashDir toward the lagging server:
            // correct only the transverse component using a unit direction (dashDir may have length <1 due to stick input).
            const dirLen = Math.hypot(this.dashDir.x, this.dashDir.y);
            if (dirLen > 1e-6) {
                const ux = this.dashDir.x / dirLen;
                const uy = this.dashDir.y / dirLen;
                const along = ex * ux + ey * uy;
                if (along < 0) {
                    ex -= along * ux;
                    ey -= along * uy;
                }
            }
        }
        this.simPos.x += ex * 0.35;
        this.simPos.y += ey * 0.35;
        this.renderOffset = { x: before.x - this.simPos.x, y: before.y - this.simPos.y };
    }
}
