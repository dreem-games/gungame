import type Phaser from 'phaser';

import { BLAST_KNOCKBACK_SPEED, DASH_SPEED, PLAYER_RADIUS, WALK_SPEED, WORLD_SIZE } from '../../shared/constants.ts';
import { resolveCircle } from '../../shared/geometry.ts';
import type { ColliderShape } from '../../shared/geometry.ts';
import { turnTowards } from '../../shared/movement.ts';
import { DEPTHS } from '../view/depths.ts';

const LEG_KEY = 'hero-leg';
const LEG_W = 108;
const LEG_H = 36;
const LEG_ORIGIN_X = 12 / LEG_W;

// Центр масс тела кадра hero без тонкого ствола — (82.45, 81.91) при якоре origin (42.4, 76): смещение бёдер от позиции тела.
const HIP_LOCAL_X = 40.05;
const HIP_LOCAL_Y = 5.91;
const LEG_HIP_HALF = 15;
const LEG_STRIDE = 11;
const LEG_CYCLE_PX = 110;
const LEG_MIN_SPEED = 20;
const LEG_TURN_RATE = 12;
const LEG_AMP_RATE = 12;
const MAX_LEG_SPEED = DASH_SPEED + BLAST_KNOCKBACK_SPEED;

export type LegSprite = {
    setPosition(x: number, y: number): unknown;
    setRotation(angle: number): unknown;
    setVisible(visible: boolean): unknown;
    destroy(): unknown;
};

export class HeroLegs {
    private readonly left: LegSprite;
    private readonly right: LegSprite;
    private angle = 0;
    private phase = 0;
    private amp = 0;
    private lastSeq = -1;
    private started = false;
    private destroyed = false;

    constructor(left: LegSprite, right: LegSprite) {
        this.left = left;
        this.right = right;
    }

    update(
        bodyX: number,
        bodyY: number,
        aimAngle: number,
        vx: number,
        vy: number,
        dtSec: number,
        isDead: boolean,
        teleportSeq: number
    ): void {
        if (this.destroyed) return;
        if (isDead) {
            this.left.setVisible(false);
            this.right.setVisible(false);
            this.amp = 0;
            this.phase = 0;
            this.started = false;
            this.lastSeq = teleportSeq;
            return;
        }

        const rawSpeed = Math.hypot(vx, vy);
        const speed = Number.isFinite(rawSpeed) && rawSpeed <= MAX_LEG_SPEED ? rawSpeed : 0;
        if (!this.started || teleportSeq !== this.lastSeq) {
            this.amp = 0;
            this.phase = 0;
            this.started = true;
            if (speed > LEG_MIN_SPEED) this.angle = Math.atan2(vy, vx);
        }
        this.lastSeq = teleportSeq;

        if (dtSec > 0) {
            if (speed > LEG_MIN_SPEED) {
                this.angle = turnTowards(this.angle, Math.atan2(vy, vx), dtSec * LEG_TURN_RATE);
            }
            const targetAmp = speed > LEG_MIN_SPEED ? Math.min(1, speed / WALK_SPEED) : 0;
            this.amp += (targetAmp - this.amp) * Math.min(1, dtSec * LEG_AMP_RATE);
            if (this.amp < 0.02) this.amp = 0;
            if (this.amp > 0) {
                this.phase = (this.phase + ((speed * dtSec) / LEG_CYCLE_PX) * Math.PI * 2) % (Math.PI * 2);
            } else {
                this.phase = 0;
            }
        }

        const ca = Math.cos(aimAngle);
        const sa = Math.sin(aimAngle);
        const hipX = bodyX + ca * HIP_LOCAL_X - sa * HIP_LOCAL_Y;
        const hipY = bodyY + sa * HIP_LOCAL_X + ca * HIP_LOCAL_Y;
        const cm = Math.cos(this.angle);
        const sm = Math.sin(this.angle);
        for (let i = 0; i < 2; i++) {
            const sign = i === 0 ? -1 : 1;
            const fwd = Math.sin(this.phase + i * Math.PI) * LEG_STRIDE * this.amp;
            const lat = sign * LEG_HIP_HALF * (0.5 + 0.5 * this.amp);
            const wx = cm * fwd - sm * lat;
            const wy = sm * fwd + cm * lat;
            const img = i === 0 ? this.left : this.right;
            img.setPosition(hipX + wx, hipY + wy);
            img.setRotation(this.angle);
            img.setVisible(true);
        }
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.left.destroy();
        this.right.destroy();
    }
}

function drawLegTexture(ctx: CanvasRenderingContext2D): void {
    const my = LEG_H / 2;
    const hipX = 12;
    const tipX = 96;
    const halfH = 9.6;
    const kneeX = 59;
    const ankleX = 71.6;
    const bx0 = 70.8;
    const bootH = 8.1;

    const box = (x: number, y: number, w: number, h: number, r: number, fill: string, stroke?: string) => {
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, r);
        ctx.fillStyle = fill;
        ctx.fill();
        if (stroke) {
            ctx.lineWidth = 1;
            ctx.strokeStyle = stroke;
            ctx.stroke();
        }
    };
    const line = (pts: ReadonlyArray<readonly [number, number]>, color: string, width: number) => {
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.stroke();
    };

    box(hipX - 9, my - halfH, ankleX + 4 - (hipX - 9), halfH * 2, halfH * 0.65, '#404a34', '#191e14');
    line(
        [
            [hipX - 4, my - halfH + 3],
            [ankleX - 2, my - halfH + 4]
        ],
        '#626e4e',
        2
    );
    box(hipX + 3, my - halfH + 1, 11, halfH - 2, 2, '#4a553a', '#20261a');
    box(kneeX - 5, my - halfH + 2, 10, halfH * 2 - 4, 3.5, '#363c44', '#16191e');

    ctx.beginPath();
    ctx.moveTo(bx0, my - bootH);
    ctx.lineTo(tipX - 9, my - bootH);
    ctx.lineTo(tipX - 3, my - bootH + 2.5);
    ctx.lineTo(tipX, my);
    ctx.lineTo(tipX - 3, my + bootH - 2.5);
    ctx.lineTo(tipX - 9, my + bootH);
    ctx.lineTo(bx0, my + bootH);
    ctx.closePath();
    ctx.fillStyle = '#282d34';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#101318';
    ctx.stroke();

    line(
        [
            [tipX - 9, my - bootH + 2.5],
            [tipX - 5, my - bootH + 3.5],
            [tipX - 3.5, my],
            [tipX - 5, my + bootH - 3.5],
            [tipX - 9, my + bootH - 2.5]
        ],
        '#646e7e',
        2
    );
}

export function ensureHeroLegTexture(scene: Phaser.Scene): void {
    if (scene.textures.exists(LEG_KEY)) return;
    const texture = scene.textures.createCanvas(LEG_KEY, LEG_W, LEG_H);
    if (!texture) throw new Error(`Failed to create canvas texture ${LEG_KEY}`);
    drawLegTexture(texture.context);
    texture.refresh();
}

// self.vx/vy сервера на не-Matter периметре хранит желаемую скорость: смещение через resolveCircle даёт фактический ход.
export function legMoveVelocity(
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

export function createHeroLegs(scene: Phaser.Scene, name = 'heroLeg'): HeroLegs {
    ensureHeroLegTexture(scene);
    const make = () =>
        scene.add
            .image(0, 0, LEG_KEY)
            .setOrigin(LEG_ORIGIN_X, 0.5)
            .setDepth(DEPTHS.heroLegs)
            .setName(name)
            .setVisible(false);
    return new HeroLegs(make(), make());
}
