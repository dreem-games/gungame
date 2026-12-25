export const BREATH_PERIOD_SEC = 2.8;
export const BREATH_SCALE_AMP = 0.018;
const BREATH_RISE_RATE = 1.8;
const BREATH_FADE_SPEED = 2.5;
const BREATH_OMEGA = (Math.PI * 2) / BREATH_PERIOD_SEC;

export type BreathState = 'idle' | 'move' | 'dead';

// Мягкое дыхание торса в покое: ровно 1 при смерти/паузе/после полного settle, непрерывное при коротком шаге.
export class IdleBreath {
    private amp = 0;
    private phase = 0;
    private wasIdle = false;

    update(dtSec: number, state: BreathState): number {
        if (state === 'dead' || !(dtSec > 0)) {
            this.amp = 0;
            this.phase = 0;
            this.wasIdle = false;
            return 1;
        }
        const dt = Math.min(dtSec, 0.05);
        if (state === 'move') {
            this.wasIdle = false;
            this.amp = Math.max(0, this.amp - dt * BREATH_FADE_SPEED);
            return this.amp === 0 ? 1 : 1 + BREATH_SCALE_AMP * this.amp * Math.sin(this.phase);
        }
        if (!this.wasIdle) {
            if (this.amp < 0.01) this.phase = 0;
            this.wasIdle = true;
        }
        this.amp += (1 - this.amp) * Math.min(1, dt * BREATH_RISE_RATE);
        const scale = 1 + BREATH_SCALE_AMP * this.amp * Math.sin(this.phase);
        this.phase = (this.phase + dt * BREATH_OMEGA) % (Math.PI * 2);
        return scale;
    }
}
