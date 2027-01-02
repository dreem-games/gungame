import { BLAST_KNOCKBACK_SPEED, DASH_SPEED, PLAYER_RADIUS, WALK_SPEED, WORLD_SIZE } from '../../shared/constants.ts';
import { resolveCircle } from '../../shared/geometry.ts';
import type { ColliderShape } from '../../shared/geometry.ts';
import { canonicalAngle, turnTowards } from '../../shared/movement.ts';

export type MoveGait = 'fwd' | 'back' | 'strafeUp' | 'strafeDown';
export type HeroGait = MoveGait | 'idle';

export const WALK_MIN_SPEED = 20;
export const WALK_STOP_GRACE_SEC = 0.12;
export const WALK_TURN_RATE = 11;
export const WALK_CYCLE_PX: Record<MoveGait, number> = { fwd: 128, back: 104, strafeUp: 112, strafeDown: 112 };

const MAX_WALK_SPEED = DASH_SPEED + BLAST_KNOCKBACK_SPEED;
const TAU = Math.PI * 2;

export type WalkAnimStep = { gait: HeroGait; phase: number; speedNorm: number };

const IDLE_STEP: WalkAnimStep = { gait: 'idle', phase: 0, speedNorm: 0 };

// rel = aim - travel: facing right (aim=0), moving up (travel=-PI/2) gives rel=+PI/2 -> strafeUp.
export function classifyMoveGait(relAngle: number, prev: HeroGait): MoveGait {
    const a = canonicalAngle(relAngle);
    const abs = Math.abs(a);
    if (prev === 'fwd' && abs < 1.0) return 'fwd';
    if (prev === 'back' && abs > 2.2) return 'back';
    if (prev === 'strafeUp' && a >= 0.7 && a <= 2.5) return 'strafeUp';
    if (prev === 'strafeDown' && a <= -0.7 && a >= -2.5) return 'strafeDown';
    if (abs < 0.85) return 'fwd';
    if (abs > 2.3) return 'back';
    return a > 0 ? 'strafeUp' : 'strafeDown';
}

// Cycle phase depends only on distance traveled (speed*dt), never on mouse aim angle: turning the mouse does not jerk the shoulders.
export class HeroWalkAnimator {
    private angle = 0;
    private phase = 0;
    private mode: HeroGait = 'idle';
    private lastSeq = -1;
    private started = false;
    private belowMinSec = 0;
    private frozen: WalkAnimStep = { ...IDLE_STEP };

    reset(): void {
        this.angle = 0;
        this.phase = 0;
        this.mode = 'idle';
        this.lastSeq = -1;
        this.started = false;
        this.belowMinSec = 0;
        this.frozen = { ...IDLE_STEP };
    }

    update(
        aimAngle: number,
        vx: number,
        vy: number,
        dtSec: number,
        isDead: boolean,
        teleportSeq: number
    ): WalkAnimStep {
        const rawSpeed = Math.hypot(vx, vy);
        const speed = Number.isFinite(rawSpeed) && rawSpeed <= MAX_WALK_SPEED ? rawSpeed : 0;

        if (isDead) {
            this.phase = 0;
            this.mode = 'idle';
            this.started = false;
            this.belowMinSec = 0;
            this.lastSeq = teleportSeq;
            this.frozen = { ...IDLE_STEP };
            return this.frozen;
        }

        if (!this.started || teleportSeq !== this.lastSeq) {
            this.phase = 0;
            this.mode = 'idle';
            this.started = true;
            this.lastSeq = teleportSeq;
            if (speed > WALK_MIN_SPEED) this.angle = Math.atan2(vy, vx);
        }

        if (dtSec <= 0 || !Number.isFinite(dtSec)) return this.frozen;

        const speedInvalid = rawSpeed > MAX_WALK_SPEED || !Number.isFinite(rawSpeed);
        if (speed <= WALK_MIN_SPEED) {
            this.belowMinSec += dtSec;
            if (speedInvalid || this.mode === 'idle' || this.belowMinSec >= WALK_STOP_GRACE_SEC) {
                this.phase = 0;
                this.mode = 'idle';
                this.belowMinSec = 0;
                this.frozen = { ...IDLE_STEP };
                return this.frozen;
            }
            // Short anti-flicker grace for 30 Hz snapshots: the pose does not drop to idle for one or two packets.
            this.phase = (this.phase + ((WALK_MIN_SPEED * 4 * dtSec) / WALK_CYCLE_PX[this.mode]) * TAU) % TAU;
            this.frozen = { gait: this.mode, phase: this.phase, speedNorm: this.frozen.speedNorm };
            return this.frozen;
        }
        this.belowMinSec = 0;

        const moveAngle = Math.atan2(vy, vx);
        this.angle = this.mode === 'idle' ? moveAngle : turnTowards(this.angle, moveAngle, dtSec * WALK_TURN_RATE);
        const rel = canonicalAngle(aimAngle - this.angle);
        const gait = classifyMoveGait(rel, this.mode);
        this.mode = gait;
        this.phase = (this.phase + ((speed * dtSec) / WALK_CYCLE_PX[gait]) * TAU) % TAU;
        this.frozen = { gait, phase: this.phase, speedNorm: Math.min(1, speed / WALK_SPEED) };
        return this.frozen;
    }
}

// Actual movement speed for the step after walls/cuts/objects: the hero does not "walk" in place against the perimeter.
export function slideVelocity(
    x: number,
    y: number,
    vx: number,
    vy: number,
    dtSec: number,
    colliders: readonly ColliderShape[]
): { vx: number; vy: number } {
    if (dtSec <= 0 || !Number.isFinite(vx) || !Number.isFinite(vy)) return { vx: 0, vy: 0 };
    const next = resolveCircle(x + vx * dtSec, y + vy * dtSec, PLAYER_RADIUS, colliders, WORLD_SIZE);
    return { vx: (next.x - x) / dtSec, vy: (next.y - y) / dtSec };
}
