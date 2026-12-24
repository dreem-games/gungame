import type Phaser from 'phaser';

import type { GameEvent } from '../../shared/protocol.ts';
import { mulberry32 } from '../../shared/rng.ts';
import { WEAPONS } from '../../shared/weapons.ts';
import type { WeaponId } from '../../shared/weapons.ts';

import { DEPTHS } from './depths.ts';
import { alphaEnvelope, clampDtSec, dropSpec, ringIndex, sizeAt, splatParams, stepDrag } from './fxMath.ts';

// Единый пул 700 Image: зона 0 = индексы 0..479 (480 быстрых), зона 1 = индексы 480..699 (220 долгих под капли→splat).
const POOL_SIZE = 700;
const FAST_SLOTS = 480;
const ZONE_START = [0, FAST_SLOTS];
const ZONE_SIZE = [FAST_SLOTS, POOL_SIZE - FAST_SLOTS];
const CULL_SQ = 2200 * 2200;
const TAU = Math.PI * 2;
// Кадр ring 256² имеет пик альфы ободка на r=97 px → радиус светящегося ободка на экране = (size / 256) * 97.
const RING_SIZE_K = 256 / 97;

type FxPreset = {
    frame: string;
    blend: 'NORMAL' | 'ADD';
    depth: number;
    tint?: number;
    alpha: number;
    fadeIn: number;
    fadeOut: number;
    grow: number;
    k: number;
    spin: number;
    stretch: number;
    aim: boolean;
    zone: number;
};

type FxSlot = {
    img: Phaser.GameObjects.Image;
    p: FxPreset;
    age: number;
    ttl: number;
    size: number;
    size2: number;
    land: number; // > 0: капля бочки при age >= ttl превращается в splat с жизнью land; 0: обычное исчезновение
    variant: number;
    vx: number;
    vy: number;
    spin: number;
    k: number;
};

const basePreset = {
    blend: 'NORMAL' as const,
    tint: undefined,
    grow: 1,
    k: 0,
    spin: 0,
    stretch: 1,
    aim: false,
    zone: 0
};

const P_RING: FxPreset = {
    ...basePreset,
    frame: 'ring',
    blend: 'ADD',
    depth: DEPTHS.fxGlow,
    tint: 0xffbe78,
    alpha: 0.48,
    fadeIn: 0.02,
    fadeOut: 0.26,
    grow: 4
};
const P_GLOW: FxPreset = {
    ...basePreset,
    frame: 'glow',
    blend: 'ADD',
    depth: DEPTHS.fxGlow,
    tint: 0xff9438,
    alpha: 0.5,
    fadeIn: 0.015,
    fadeOut: 0.11,
    grow: 1.35
};
const P_SPARK: FxPreset = {
    ...basePreset,
    frame: 'spark',
    blend: 'ADD',
    depth: DEPTHS.fxHitSpark,
    tint: 0xffb340,
    alpha: 0.95,
    fadeIn: 0.01,
    fadeOut: 0.28,
    grow: 0.45,
    k: 5.5,
    stretch: 2.2,
    aim: true
};
const P_SHARD: FxPreset = {
    ...basePreset,
    frame: 'shard',
    depth: DEPTHS.fxDebris,
    alpha: 1,
    fadeIn: 0.01,
    fadeOut: 0.3,
    k: 4.5,
    spin: 10
};
const P_SOOT: FxPreset = {
    ...basePreset,
    frame: 'smoke',
    depth: DEPTHS.fxDust,
    tint: 0x4f4740,
    alpha: 0.5,
    fadeIn: 0.1,
    fadeOut: 1.6,
    grow: 2.2,
    k: 2.3,
    spin: 0.5
};
const P_DUST: FxPreset = {
    ...basePreset,
    frame: 'smoke',
    depth: DEPTHS.fxDust,
    tint: 0xb8a892,
    alpha: 0.42,
    fadeIn: 0.12,
    fadeOut: 1.6,
    grow: 2.3,
    k: 3,
    spin: 0.4
};
const P_DROP_BARREL: FxPreset = {
    ...basePreset,
    frame: 'drop',
    depth: DEPTHS.fxSmokeHigh,
    alpha: 0.98,
    fadeIn: 0,
    fadeOut: 0.05,
    zone: 1
};
const P_DROP_TANK: FxPreset = {
    ...basePreset,
    frame: 'drop',
    depth: DEPTHS.fxSmokeHigh,
    tint: 0x8a929e,
    alpha: 0.96,
    fadeIn: 0,
    fadeOut: 0.22
};
const P_SPLAT: FxPreset = {
    ...basePreset,
    frame: 'splat1',
    depth: DEPTHS.decorGoo,
    alpha: 0.88,
    fadeIn: 0,
    fadeOut: 1.8,
    zone: 1
};
const P_SHOT_SMOKE: FxPreset = {
    ...basePreset,
    frame: 'smoke',
    depth: DEPTHS.fxDust,
    tint: 0xf2eee8,
    alpha: 0.5,
    fadeIn: 0.04,
    fadeOut: 0.35,
    grow: 1.8,
    k: 3
};

export class EffectsManager {
    private readonly slots: FxSlot[] = [];
    private readonly cursors = [0, 0];
    private readonly rng: () => number;
    private readonly vel = { x: 0, y: 0 };
    private destroyed = false;

    constructor(scene: Phaser.Scene) {
        this.rng = mulberry32(0x4f1bbcdc);
        for (let i = 0; i < POOL_SIZE; i++) {
            const img = scene.add.image(0, 0, 'level1', 'ring').setVisible(false).setActive(false);
            this.slots.push({
                img,
                p: P_RING,
                age: 0,
                ttl: 1,
                size: 1,
                size2: 0,
                land: 0,
                variant: 0,
                vx: 0,
                vy: 0,
                spin: 0,
                k: 0
            });
        }
    }

    update(deltaMs: number): void {
        const dt = clampDtSec(deltaMs);
        if (this.destroyed || dt <= 0) return;
        const vel = this.vel;
        for (const s of this.slots) {
            const img = s.img;
            if (!img.active) continue;
            s.age += dt;
            if (s.age >= s.ttl) {
                if (s.land <= 0) {
                    img.setVisible(false).setActive(false);
                    continue;
                }
                // Переход капли бочки в пятно на том же слоте и том же Image (зона 1 не меняется).
                s.ttl = s.land;
                s.land = 0;
                s.age = 0;
                s.size = s.size2;
                s.size2 = 0;
                s.vx = 0;
                s.vy = 0;
                s.spin = 0;
                s.k = 0;
                s.p = P_SPLAT;
                img.setFrame('splat' + (1 + (s.variant % 3)))
                    .setBlendMode('NORMAL')
                    .setDepth(DEPTHS.decorGoo)
                    .setFlip((s.variant & 1) !== 0, s.variant > 1)
                    .setPosition(img.x, img.y)
                    .clearTint();
            }
            const p = s.p;
            if (s.vx !== 0 || s.vy !== 0) {
                vel.x = s.vx;
                vel.y = s.vy;
                stepDrag(img, vel, s.k, deltaMs);
                s.vx = vel.x;
                s.vy = vel.y;
            }
            const base = sizeAt(s.age, s.ttl, s.size, s.size * p.grow) / img.frame.realWidth;
            img.setScale(base * p.stretch, base).setAlpha(alphaEnvelope(s.age, s.ttl, p.fadeIn, p.fadeOut, p.alpha));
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
        this.emit(P_RING, x, y, (radius * RING_SIZE_K) / P_RING.grow, 0, 0, 0.32);
        this.emit(P_GLOW, x, y, radius * 2.4, 0, 0, 0.12, oil ? 0xff7428 : undefined);
        for (let i = 0; i < 2; i++) {
            const a = rng() * TAU;
            const d = radius * 0.22;
            this.emit(P_GLOW, x + Math.cos(a) * d, y + Math.sin(a) * d, radius * 0.85, 0, 0, 0.2, 0xffb350);
        }
        const sparks = oil ? 24 : 20;
        for (let i = 0; i < sparks; i++) {
            const a = (i / sparks) * TAU + rng() * 0.3;
            const tint = i % 2 ? 0xffd27a : 0xff8426;
            this.emit(
                P_SPARK,
                x,
                y,
                radius * (0.1 + rng() * 0.06),
                a,
                radius * (0.5 + rng() * 0.9),
                0.3 + rng() * 0.4,
                tint
            );
        }
        for (let i = 0; i < 10; i++) {
            const a = (i / 10) * TAU + rng() * 0.5;
            this.emit(
                P_SHARD,
                x,
                y,
                radius * (0.045 + rng() * 0.025),
                a,
                radius * (0.7 + rng() * 0.8),
                0.45 + rng() * 0.4
            );
        }
        for (let i = 0; i < 13; i++) {
            const a = (i / 13) * TAU + rng() * 0.5;
            const r0 = radius * (0.06 + rng() * 0.24);
            this.emit(
                P_SOOT,
                x + Math.cos(a) * r0,
                y + Math.sin(a) * r0,
                radius * (0.34 + rng() * 0.14),
                a,
                radius * (0.25 + rng() * 0.25),
                2.3 + rng() * 1.1
            );
        }
        for (let i = 0; i < 15; i++) {
            const a = (i / 15) * TAU + rng() * 0.4;
            const r0 = radius * (0.28 + rng() * 0.32);
            this.emit(
                P_DUST,
                x + Math.cos(a) * r0,
                y + Math.sin(a) * r0,
                radius * (0.3 + rng() * 0.14),
                a,
                radius * (0.85 + rng() * 0.5),
                1.9 + rng() * 0.8
            );
        }
        if (oil) {
            // Нефтяной разрыв танка: 48 тёмных капель в быстрой зоне 0, исчезают без пятен (сервер сам ставит 9 луж).
            for (let i = 0; i < 48; i++) {
                const a = (i / 48) * TAU + rng() * 0.13;
                const d = dropSpec(rng, 0.5, 1.15, [280, 340, 360, 420], 0.65, 1.05);
                const s = this.emit(P_DROP_TANK, x, y, 32 * d.scale, a, d.speed, d.landSec);
                s.k = d.k;
            }
        } else {
            // Жижа бочки: 3 стартовых крупных splat + 32 капли (долгая зона 1 сразу при выбросе), капля→splat на том же слоте.
            for (let i = 0; i < 3; i++) {
                const a = (i / 3) * TAU + rng() * 1.2;
                const r0 = radius * (0.06 + rng() * 0.12);
                const sp = splatParams(rng, 210, 360);
                const s = this.emit(P_SPLAT, x + Math.cos(a) * r0, y + Math.sin(a) * r0, sp.size, a, 0, sp.ttl);
                s.img.setFrame('splat' + (1 + (i % 3)));
            }
            for (let i = 0; i < 32; i++) {
                const a = (i / 32) * TAU + rng() * 0.2;
                const d = dropSpec(rng, 0.35, 1.1, [60, 160, 180, 320], 0.25, 0.65);
                const sp = splatParams(rng, 85, 175);
                const s = this.emit(P_DROP_BARREL, x, y, 32 * d.scale, a, d.speed, d.landSec);
                s.k = d.k;
                s.land = sp.ttl;
                s.size2 = sp.size;
                s.variant = (i + Math.floor(rng() * 3)) % 3;
            }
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
        tint?: number
    ): FxSlot {
        const zone = p.zone;
        const idx = ringIndex(this.cursors[zone]++, ZONE_START[zone], ZONE_SIZE[zone]);
        const s = this.slots[idx];
        s.p = p;
        s.age = 0;
        s.ttl = ttlSec;
        s.size = size;
        s.size2 = 0;
        s.land = 0;
        s.variant = 0;
        s.vx = Math.cos(angle) * speed;
        s.vy = Math.sin(angle) * speed;
        s.spin = (this.rng() * 2 - 1) * p.spin;
        s.k = p.k;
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
        return s;
    }
}
