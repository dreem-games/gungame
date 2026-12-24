import type Phaser from 'phaser';

import type { GameEvent } from '../../shared/protocol.ts';
import { mulberry32 } from '../../shared/rng.ts';
import { WEAPONS } from '../../shared/weapons.ts';
import type { WeaponId } from '../../shared/weapons.ts';

import { DEPTHS } from './depths.ts';
import { clampDtSec, ringIndex } from './fxMath.ts';

// Единый пул 700 Image: зона 0 = индексы 0..479 (480 быстрых), зона 1 = индексы 480..699 (220 долгих под капли→splat в Э5).
const POOL_SIZE = 700;
const FAST_SLOTS = 480;
const ZONE_START = [0, FAST_SLOTS];
const ZONE_SIZE = [FAST_SLOTS, POOL_SIZE - FAST_SLOTS];
const CULL_SQ = 2200 * 2200;
const TAU = Math.PI * 2;

type FxPreset = {
    frame: string;
    blend: 'NORMAL' | 'ADD';
    depth: number;
    tint?: number;
    alpha: number;
    grow: number;
    drag: number; // доля скорости, остающаяся через 1 с
    spin: number; // амплитуда случайной угловой скорости, рад/с
    stretch: number; // растяжение по локальной оси X
    aim: boolean; // поворачивать по вектору скорости
};

type FxSlot = {
    img: Phaser.GameObjects.Image;
    p: FxPreset;
    age: number;
    ttl: number;
    size: number;
    vx: number;
    vy: number;
    spin: number;
};

const P_RING: FxPreset = {
    frame: 'ring',
    blend: 'ADD',
    depth: DEPTHS.fxGlow,
    tint: 0xffc98a,
    alpha: 0.95,
    grow: 3.4,
    drag: 1,
    spin: 0,
    stretch: 1,
    aim: false
};
const P_GLOW: FxPreset = {
    frame: 'glow',
    blend: 'ADD',
    depth: DEPTHS.fxGlow,
    tint: 0xff9e42,
    alpha: 0.42,
    grow: 1.35,
    drag: 1,
    spin: 0,
    stretch: 1,
    aim: false
};
const P_SPARK: FxPreset = {
    frame: 'spark',
    blend: 'ADD',
    depth: DEPTHS.fxHitSpark,
    tint: 0xffb340,
    alpha: 0.95,
    grow: 0.45,
    drag: 0.08,
    spin: 0,
    stretch: 2,
    aim: true
};
const P_SMOKE: FxPreset = {
    frame: 'smoke',
    blend: 'NORMAL',
    depth: DEPTHS.fxSmokeHigh,
    tint: 0xe8e4de,
    alpha: 0.45,
    grow: 2.2,
    drag: 0.3,
    spin: 0.6,
    stretch: 1,
    aim: false
};
const P_DUST: FxPreset = {
    frame: 'smoke',
    blend: 'NORMAL',
    depth: DEPTHS.fxDust,
    tint: 0xeadbc2,
    alpha: 0.45,
    grow: 2.6,
    drag: 0.2,
    spin: 0.4,
    stretch: 1,
    aim: false
};
const P_SHARD: FxPreset = {
    frame: 'shard',
    blend: 'NORMAL',
    depth: DEPTHS.fxDebris,
    alpha: 1,
    grow: 1,
    drag: 0.15,
    spin: 10,
    stretch: 1,
    aim: false
};
const P_SHOT_SMOKE: FxPreset = {
    frame: 'smoke',
    blend: 'NORMAL',
    depth: DEPTHS.fxDust,
    tint: 0xf2eee8,
    alpha: 0.5,
    grow: 1.8,
    drag: 0.2,
    spin: 0.8,
    stretch: 1,
    aim: false
};

export class EffectsManager {
    private readonly slots: FxSlot[] = [];
    private readonly cursors = [0, 0];
    private readonly rng: () => number;
    private destroyed = false;

    constructor(scene: Phaser.Scene) {
        this.rng = mulberry32(0x4f1bbcdc);
        for (let i = 0; i < POOL_SIZE; i++) {
            const img = scene.add.image(0, 0, 'level1', 'ring').setVisible(false).setActive(false);
            this.slots.push({ img, p: P_RING, age: 0, ttl: 1, size: 1, vx: 0, vy: 0, spin: 0 });
        }
    }

    update(deltaMs: number): void {
        const dt = clampDtSec(deltaMs);
        if (this.destroyed || dt <= 0) return;
        for (const s of this.slots) {
            if (!s.img.active) continue;
            s.age += dt;
            const t = s.age / s.ttl;
            if (t >= 1) {
                s.img.setVisible(false).setActive(false);
                continue;
            }
            const p = s.p;
            const drag = Math.pow(p.drag, dt);
            s.vx *= drag;
            s.vy *= drag;
            const img = s.img;
            img.setPosition(img.x + s.vx * dt, img.y + s.vy * dt);
            const ease = 1 - (1 - t) * (1 - t);
            const base = (s.size * (1 + (p.grow - 1) * ease)) / img.frame.realWidth;
            img.setScale(base * p.stretch, base).setAlpha(p.alpha * (1 - t));
            if (p.aim) img.setRotation(Math.atan2(s.vy, s.vx));
            else if (s.spin !== 0) img.setRotation(img.rotation + s.spin * dt);
        }
    }

    handleEvents(events: readonly GameEvent[], heroPos: { x: number; y: number }, selfId: string | null): void {
        if (this.destroyed) return;
        for (const e of events) {
            const dx = e.x - heroPos.x;
            const dy = e.y - heroPos.y;
            const far = dx * dx + dy * dy > CULL_SQ;
            if (e.type === 'explosion') {
                if (!far) this.spawnExplosionVisual(e.x, e.y, e.kind, e.radius);
            } else if (e.type === 'playerShot') {
                if (e.playerId === selfId || !far) this.spawnShotVisual(e.x, e.y, e.angle, e.weaponId);
            }
        }
    }

    spawnExplosionVisual(x: number, y: number, kind: 'barrel' | 'oilTank', radius: number): void {
        const oil = kind === 'oilTank';
        const rng = this.rng;
        this.emit(P_RING, x, y, radius * 1.3, 0, 0, 0.55, oil ? 0xffa864 : undefined);
        this.emit(P_GLOW, x, y, radius * 1.7, 0, 0, 0.32, oil ? 0xff7428 : undefined);
        const sparks = oil ? 22 : 18;
        for (let i = 0; i < sparks; i++) {
            const a = (i / sparks) * TAU + (rng() - 0.5) * 0.35;
            const tint = i % 2 ? 0xffd27a : 0xff8426;
            this.emit(P_SPARK, x, y, radius * 0.28, a, radius * (4.5 + rng() * 2), 0.5 + rng() * 0.35, tint);
        }
        const smokes = oil ? 10 : 7;
        for (let i = 0; i < smokes; i++) {
            const a = (i / smokes) * TAU + rng() * 0.5;
            const r0 = radius * (0.25 + rng() * 0.3);
            this.emit(
                P_SMOKE,
                x + Math.cos(a) * r0,
                y + Math.sin(a) * r0,
                radius * (0.42 + rng() * 0.14),
                a,
                radius * (0.4 + rng() * 0.3),
                1.1 + rng() * 0.6,
                oil ? 0x9e9892 : undefined
            );
        }
        for (let i = 0; i < 8; i++) {
            const a = (i / 8) * TAU + rng() * 0.6;
            const r0 = radius * (0.55 + rng() * 0.3);
            this.emit(
                P_DUST,
                x + Math.cos(a) * r0,
                y + Math.sin(a) * r0,
                radius * (0.38 + rng() * 0.12),
                a,
                radius * (1 + rng() * 0.4),
                1 + rng() * 0.5
            );
        }
        for (let i = 0; i < 6; i++) {
            const a = (i / 6) * TAU + rng() * 0.8;
            this.emit(P_SHARD, x, y, radius * (0.05 + rng() * 0.025), a, radius * (4 + rng() * 1.5), 0.8 + rng() * 0.5);
        }
    }

    spawnShotVisual(x: number, y: number, angle: number, weaponId: WeaponId): void {
        const k = WEAPONS[weaponId].flashRadius / 500;
        for (let i = 0; i < 2; i++) {
            const a = angle + (this.rng() - 0.5) * 0.5;
            this.emit(P_SHOT_SMOKE, x, y, (64 + i * 20) * k, a, (120 + i * 40) * k, 0.4 + i * 0.12);
        }
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        for (const s of this.slots) s.img.destroy();
        this.slots.length = 0;
        this.cursors[0] = 0;
        this.cursors[1] = 0;
    }

    private emit(
        p: FxPreset,
        x: number,
        y: number,
        size: number,
        angle: number,
        speed: number,
        ttlSec: number,
        tint?: number,
        zone = 0
    ): void {
        if (this.destroyed) return;
        const idx = ringIndex(this.cursors[zone]++, ZONE_START[zone], ZONE_SIZE[zone]);
        const s = this.slots[idx];
        s.p = p;
        s.age = 0;
        s.ttl = ttlSec;
        s.size = size;
        s.vx = Math.cos(angle) * speed;
        s.vy = Math.sin(angle) * speed;
        s.spin = (this.rng() * 2 - 1) * p.spin;
        const img = s.img;
        img.setFrame(p.frame)
            .setBlendMode(p.blend)
            .setFlip(false, false)
            .setAlpha(p.alpha)
            .setPosition(x, y)
            .setRotation(p.aim ? angle : this.rng() * TAU)
            .setDepth(p.depth)
            .setScale((size / img.frame.realWidth) * p.stretch, size / img.frame.realWidth)
            .setActive(true)
            .setVisible(true);
        const useTint = tint ?? p.tint;
        if (useTint !== undefined) img.setTint(useTint);
        else img.clearTint();
    }
}
