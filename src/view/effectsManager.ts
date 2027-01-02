import type Phaser from 'phaser';

import { BLAST_KNOCKBACK_SPEED, BOSS_ID, DASH_SPEED, RUN_SPEED, WALK_SPEED } from '../../shared/constants.ts';
import type { GameEvent } from '../../shared/protocol.ts';
import { mulberry32 } from '../../shared/rng.ts';
import { WEAPONS } from '../../shared/weapons.ts';
import type { WeaponId } from '../../shared/weapons.ts';
import { isBloodEnabled } from '../core/bloodSetting.ts';

import { DEPTHS } from './depths.ts';
import { alphaEnvelope, clampDtSec, dropSpec, ringIndex, sizeAt, splatParams, stepDrag } from './fxMath.ts';

// Shared pool of 700 Image objects: zone 0 = indices 0..479 (480 fast), zone 1 = indices 480..699 (220 long-lived droplet→splat).
const POOL_SIZE = 700;
const FAST_SLOTS = 480;
const SHELL_POOL_SIZE = 256;
const SHELL_TTL_SEC = 12;
const SHELL_FADE_OUT_SEC = 1.2;
const SHELL_DRAG = 5.5;
const SHELL_SCALE_RIFLE = 1 / 1.5;
const SHELL_SCALE_SMG = 0.5;
const ZONE_START = [0, FAST_SLOTS];
const ZONE_SIZE = [FAST_SLOTS, POOL_SIZE - FAST_SLOTS];
const CULL_SQ = 2200 * 2200;
const TAU = Math.PI * 2;
// The 256² ring frame has peak rim alpha at r=97 px → on-screen glowing rim radius = (size / 256) * 97.
const RING_SIZE_K = 256 / 97;
const MAX_TRAIL_SPEED = DASH_SPEED + BLAST_KNOCKBACK_SPEED; // 4800 px/s: above dash 3000 + knockback 1800, below teleports
const DUST_INTERVAL = 0.1;
const TRAIL_INTERVAL = 0.016;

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
    land: number; // > 0: barrel droplet becomes a splat with lifetime land at age >= ttl; 0: ordinary disappearance
    variant: number;
    vx: number;
    vy: number;
    spin: number;
    k: number;
};

type ShellSlot = {
    img: Phaser.GameObjects.Image;
    active: boolean;
    age: number;
    vx: number;
    vy: number;
    spin: number;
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
    tint: 0xf2efe9,
    alpha: 0.32,
    fadeIn: 0.02,
    fadeOut: 0.3,
    grow: 1.7,
    k: 4.2
};
const P_MUZZLE_GLOW: FxPreset = {
    ...P_GLOW,
    tint: 0xffb866,
    alpha: 0.45,
    fadeIn: 0,
    fadeOut: 0.065,
    grow: 1.2
};
const P_RUN_DUST: FxPreset = {
    ...P_SHOT_SMOKE,
    tint: 0xffffff,
    alpha: 0.22,
    fadeIn: 0.04,
    fadeOut: 0.2,
    grow: 1.3,
    k: 3
};
const P_DASH_TRAIL: FxPreset = {
    ...P_RUN_DUST,
    depth: DEPTHS.fxTrail,
    tint: 0xffe9c8,
    alpha: 0.6,
    fadeIn: 0.02,
    fadeOut: 0.12,
    grow: 1.2,
    k: 4
};

export class EffectsManager {
    private readonly slots: FxSlot[] = [];
    private readonly shells: ShellSlot[] = [];
    private shellCursor = 0;
    private readonly cursors = [0, 0];
    private readonly rng: () => number;
    private readonly vel = { x: 0, y: 0 };
    private dustAccum = DUST_INTERVAL;
    private trailAccum = 4 * TRAIL_INTERVAL;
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
        for (let i = 0; i < SHELL_POOL_SIZE; i++) {
            const img = scene.add
                .image(0, 0, 'level1', 'shell')
                .setScale(1)
                .setDepth(DEPTHS.shell)
                .setAlpha(1)
                .setBlendMode('NORMAL')
                .clearTint()
                .setVisible(false)
                .setActive(false);
            this.shells.push({ img, active: false, age: 0, vx: 0, vy: 0, spin: 0 });
        }
    }

    update(deltaMs: number): void {
        const dt = clampDtSec(deltaMs);
        if (this.destroyed || dt <= 0) return;
        this.dustAccum = Math.min(DUST_INTERVAL, this.dustAccum + dt);
        this.trailAccum = Math.min(4 * TRAIL_INTERVAL, this.trailAccum + dt);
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
                // Turn a barrel droplet into a stain in the same slot and Image (zone 1 remains unchanged).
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
        for (const s of this.shells) {
            if (!s.active) continue;
            s.age += dt;
            if (s.age >= SHELL_TTL_SEC) {
                s.active = false;
                s.img.setVisible(false).setActive(false);
                continue;
            }
            if (s.vx !== 0 || s.vy !== 0) {
                vel.x = s.vx;
                vel.y = s.vy;
                stepDrag(s.img, vel, SHELL_DRAG, deltaMs);
                s.vx = vel.x;
                s.vy = vel.y;
            }
            s.img
                .setRotation(s.img.rotation + s.spin * dt * Math.exp(-s.age * 6))
                .setAlpha(alphaEnvelope(s.age, SHELL_TTL_SEC, 0, SHELL_FADE_OUT_SEC, 1));
        }
    }

    handleEvents(events: readonly GameEvent[], heroPos: { x: number; y: number }, selfId: string | null): void {
        if (this.destroyed) return;
        for (const e of events) {
            const dx = e.x - heroPos.x;
            const dy = e.y - heroPos.y;
            const far = dx * dx + dy * dy > CULL_SQ;
            if (e.type === 'explosion') {
                // BloodFxManager.spawnBossBurst draws the zombie boss kind:'blood' death explosion without fire particles.
                if (e.kind === 'blood') continue;
                // Robot explosion: no barrel oil goo; use the shared ring, glow, sparks, debris and smoke.
                const visualKind = e.id === BOSS_ID ? 'grenade' : e.kind;
                if (!far) this.spawnExplosionVisual(e.x, e.y, visualKind, e.radius);
            } else if (e.type === 'playerShot') {
                if (e.playerId === selfId || !far) {
                    this.spawnShotVisual(e.x, e.y, e.angle, e.weaponId);
                    if (e.playerId !== BOSS_ID) this.spawnShell(e.x, e.y, e.angle, e.weaponId);
                }
            } else if (e.type === 'playerDamaged' && dx * dx + dy * dy <= 1800 * 1800 && isBloodEnabled()) {
                for (let i = 0; i < 4; i++) {
                    const a = (i / 4) * TAU + (this.rng() - 0.5) * 0.6;
                    this.emit(
                        P_SPARK,
                        e.x,
                        e.y,
                        28 + this.rng() * 14,
                        a,
                        140 + this.rng() * 160,
                        0.16 + this.rng() * 0.12,
                        0xff3350
                    );
                }
            }
        }
    }

    spawnExplosionVisual(x: number, y: number, kind: 'barrel' | 'oilTank' | 'grenade', radius: number): void {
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
            // Oil tank rupture: 48 dark droplets in fast zone 0, disappear without stains (server places 9 puddles itself).
            for (let i = 0; i < 48; i++) {
                const a = (i / 48) * TAU + rng() * 0.13;
                const d = dropSpec(rng, 0.5, 1.15, [280, 340, 360, 420], 0.65, 1.05);
                const s = this.emit(P_DROP_TANK, x, y, 32 * d.scale, a, d.speed, d.landSec);
                s.k = d.k;
            }
        } else if (kind === 'barrel') {
            // Barrel goo: 3 initial large splats + 32 droplets (long-lived zone 1 from emission), droplet→splat in the same slot.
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
        if (this.destroyed) return;
        const rng = this.rng;
        const k = WEAPONS[weaponId].flashRadius / 500;
        const ca = Math.cos(angle);
        const sa = Math.sin(angle);
        for (let i = 0; i < 3; i++) {
            const d = 16 + rng() * 12;
            const a = angle + (rng() - 0.5) * 0.5;
            this.emit(
                P_SHOT_SMOKE,
                x + ca * d,
                y + sa * d,
                (30 + rng() * 10) * (0.7 + 0.3 * k),
                a,
                35 + rng() * 55,
                0.35 + rng() * 0.3
            );
        }
        this.emit(P_MUZZLE_GLOW, x, y, 40 + WEAPONS[weaponId].flashRadius * 0.14, angle, 0, 0.09);
    }

    private spawnShell(x: number, y: number, angle: number, weaponId: WeaponId): void {
        const s = this.shells[ringIndex(this.shellCursor++, 0, SHELL_POOL_SIZE)];
        const rng = this.rng;
        const ca = Math.cos(angle);
        const sa = Math.sin(angle);
        const startX = x - ca * 58 - sa * 14;
        const startY = y - sa * 58 + ca * 14;
        // Hero-local +Y in world space = (-sa, ca): eject at angle + π/2 to place the shell beside the body on open ground.
        const dir = angle + Math.PI / 2 + (rng() * 0.36 - 0.18);
        const speed = 210 + rng() * 60;
        const scale = weaponId === 'assaultRifle' ? SHELL_SCALE_SMG : weaponId === 'rifle' ? SHELL_SCALE_RIFLE : 1;
        s.active = true;
        s.age = 0;
        s.vx = Math.cos(dir) * speed;
        s.vy = Math.sin(dir) * speed;
        s.spin = (10 + rng() * 4) * (rng() < 0.5 ? -1 : 1);
        s.img
            .setPosition(startX, startY)
            .setRotation(rng() * TAU)
            .setScale(scale)
            .setAlpha(1)
            .setDepth(DEPTHS.shell)
            .setActive(true)
            .setVisible(true);
    }

    spawnHeroTrail(x: number, y: number, speedPxPerSec: number): void {
        if (this.destroyed || !Number.isFinite(speedPxPerSec) || speedPxPerSec <= 0 || speedPxPerSec > MAX_TRAIL_SPEED)
            return;
        if (speedPxPerSec > RUN_SPEED + 100 && this.trailAccum >= TRAIL_INTERVAL) {
            this.trailAccum -= TRAIL_INTERVAL;
            this.emit(P_DASH_TRAIL, x, y, 116, this.rng() * TAU, 0, 0.28);
        }
        if (speedPxPerSec > WALK_SPEED * 0.5 && this.dustAccum >= DUST_INTERVAL) {
            this.dustAccum = 0;
            this.emit(P_RUN_DUST, x, y, 88, this.rng() * TAU, 15 + this.rng() * 20, 0.5);
        }
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        for (const s of this.slots) s.img.destroy();
        this.slots.length = 0;
        for (const s of this.shells) {
            s.active = false;
            s.img.destroy();
        }
        this.shells.length = 0;
        this.shellCursor = 0;
        this.cursors[0] = 0;
        this.cursors[1] = 0;
        this.dustAccum = 0;
        this.trailAccum = 0;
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
