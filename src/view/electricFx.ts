import type Phaser from 'phaser';

import { BOSS_ID } from '../../shared/constants.ts';
import type { GameEvent } from '../../shared/protocol.ts';
import type { WeaponId } from '../../shared/weapons.ts';

import { DEPTHS } from './depths.ts';

export interface ElectricCanvasLike {
    context: CanvasRenderingContext2D;
    refresh(): unknown;
}

export interface ElectricTextureManagerLike {
    exists(key: string): boolean;
    createCanvas(key: string, width: number, height: number): ElectricCanvasLike | null;
}

export interface WeaponAuraTarget {
    id: string;
    x: number;
    y: number;
    angle: number;
}

export interface ViewRectLike {
    x: number;
    y: number;
    width: number;
    height: number;
}

export const ARC_TEXTURE_A = 'fx-arc-a';
export const ARC_TEXTURE_B = 'fx-arc-b';
export const CYAN_GLOW_TEXTURE = 'fx-cyan-glow';

const ARC_CANVAS_SIZE = 256;
const GLOW_CANVAS_SIZE = 128;

// Локальные полилинии двух разных ветвящихся молний (смещения в px от центра 128; все в пределах ±100 < 0.82*128).
const ARC_PATH_A: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
    [
        [-92, -12],
        [-62, -34],
        [-38, -6],
        [-10, -38],
        [18, -8],
        [46, -30],
        [74, 4],
        [96, -10]
    ],
    [
        [-38, -6],
        [-24, 26],
        [4, 44],
        [12, 78]
    ],
    [
        [18, -8],
        [34, 24],
        [62, 38],
        [70, 68]
    ],
    [
        [-62, -34],
        [-50, -66],
        [-30, -84]
    ]
];

const ARC_PATH_B: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
    [
        [-94, 10],
        [-68, 36],
        [-40, 4],
        [-16, 32],
        [12, -6],
        [38, 26],
        [68, -4],
        [95, 14]
    ],
    [
        [-40, 4],
        [-30, -28],
        [-6, -52],
        [8, -86]
    ],
    [
        [12, -6],
        [22, -38],
        [50, -58]
    ],
    [
        [38, 26],
        [28, 58],
        [4, 86]
    ]
];

// Запечённые CanvasTexture с цветом в пикселях: работают и в WebGL, и в Phaser.CANVAS без тинта спрайта.
export function ensureElectricTextures(textures: ElectricTextureManagerLike): void {
    const ensureArc = (key: string, paths: ReadonlyArray<ReadonlyArray<readonly [number, number]>>): void => {
        if (textures.exists(key)) return;
        const t = textures.createCanvas(key, ARC_CANVAS_SIZE, ARC_CANVAS_SIZE);
        if (!t) return;
        const ctx = t.context;
        const half = ARC_CANVAS_SIZE / 2;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.beginPath();
        for (const poly of paths) {
            for (let i = 0; i < poly.length; i++) {
                const px = half + poly[i][0];
                const py = half + poly[i][1];
                if (i === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
            }
        }
        ctx.strokeStyle = 'rgba(28, 130, 255, 0.42)';
        ctx.lineWidth = 18;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(80, 215, 255, 0.92)';
        ctx.lineWidth = 7;
        ctx.stroke();
        ctx.strokeStyle = 'rgba(245, 253, 255, 1)';
        ctx.lineWidth = 2.6;
        ctx.stroke();
        t.refresh();
    };
    ensureArc(ARC_TEXTURE_A, ARC_PATH_A);
    ensureArc(ARC_TEXTURE_B, ARC_PATH_B);

    if (!textures.exists(CYAN_GLOW_TEXTURE)) {
        const t = textures.createCanvas(CYAN_GLOW_TEXTURE, GLOW_CANVAS_SIZE, GLOW_CANVAS_SIZE);
        if (t) {
            const ctx = t.context;
            const halo = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
            halo.addColorStop(0, 'rgba(110,235,255,0.6)');
            halo.addColorStop(0.5, 'rgba(40,165,255,0.28)');
            halo.addColorStop(1, 'rgba(20,90,255,0)');
            ctx.fillStyle = halo;
            ctx.fillRect(0, 0, GLOW_CANVAS_SIZE, GLOW_CANVAS_SIZE);
            t.refresh();
        }
    }
}

// Ствол: период 850 мс, дуга A в 0..85 мс, дуга B в 420..500 мс — одновременно активна не больше одной дуги.
export function weaponArcWindow(nowMs: number): { a: boolean; b: boolean; windowIndex: number } {
    const period = 850;
    const t = ((nowMs % period) + period) % period;
    return { a: t < 85, b: t >= 420 && t < 500, windowIndex: Math.floor(nowMs / period) };
}

// Ящик в зарядке: период 620 мс, разряды по 85 мс на отметках 0/210/420 мс, одновременно не больше 2 дуг.
export function benchChargingWindow(nowMs: number): { arcA: boolean; arcB: boolean; windowIndex: number } {
    const period = 620;
    const t = ((nowMs % period) + period) % period;
    const periodIdx = Math.floor(nowMs / period);
    const sub = t < 85 ? 0 : t >= 210 && t < 295 ? 1 : t >= 420 && t < 505 ? 2 : -1;
    if (sub < 0) return { arcA: false, arcB: false, windowIndex: periodIdx * 3 };
    const windowIndex = periodIdx * 3 + sub;
    const mode = ((windowIndex % 3) + 3) % 3;
    if (mode === 0) return { arcA: true, arcB: false, windowIndex };
    if (mode === 1) return { arcA: false, arcB: true, windowIndex };
    return { arcA: true, arcB: true, windowIndex };
}

// Ящик готов: период 1300 мс, одна дуга только в первые 110 мс окна (duty ≈ 8,5%).
export function benchReadyWindow(nowMs: number): { arc: boolean; windowIndex: number } {
    const period = 1300;
    const t = ((nowMs % period) + period) % period;
    return { arc: t < 110, windowIndex: Math.floor(nowMs / period) };
}

export function upgradedShotArcSize(weaponId: WeaponId): number {
    if (weaponId === 'rifle') return 76;
    if (weaponId === 'assaultRifle') return 52;
    return 60;
}

export function weaponAuraGlowAlpha(nowMs: number, arcActive: boolean): number {
    const base = 0.16 + 0.04 * Math.sin(nowMs * 0.004);
    return arcActive ? base + 0.08 : base;
}

function inExpandedView(view: ViewRectLike, x: number, y: number, margin: number): boolean {
    return (
        x >= view.x - margin &&
        x <= view.x + view.width + margin &&
        y >= view.y - margin &&
        y <= view.y + view.height + margin
    );
}

const SHOT_RING_SIZE = 16;
const SHOT_ARC_TTL_MS = 100;
const SHOT_ARC_ALPHA = 0.85;
const SHOT_ARC_FORWARD_PX = 18;
const SHOT_MAX_ENEMY_DIST_PX = 2200;
const MAX_SHOT_SPAWNS_PER_CALL = 4;
const AURA_ARC_SIZE = 68;
const AURA_ARC_ALPHA = 0.8;
const AURA_GLOW_SIZE = 100;
const AURA_LOCAL_X = 95;
const AURA_LOCAL_Y = 36;
const AURA_CULL_MARGIN = 150;

interface ShotSlot {
    img: Phaser.GameObjects.Image;
    active: boolean;
    bornAtMs: number;
    ttlMs: number;
    texKey: string;
}

interface AuraLayers {
    glow: Phaser.GameObjects.Image;
    arcA: Phaser.GameObjects.Image;
    arcB: Phaser.GameObjects.Image;
}

export class ElectricFxManager {
    private readonly scene: Phaser.Scene;
    private readonly ring: ShotSlot[] = [];
    private ringCursor = 0;
    private readonly auras = new Map<string, AuraLayers>();
    private destroyed = false;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
        ensureElectricTextures(scene.textures);
        for (let i = 0; i < SHOT_RING_SIZE; i++) {
            const texKey = i % 2 === 0 ? ARC_TEXTURE_A : ARC_TEXTURE_B;
            const img = scene.add
                .image(0, 0, texKey)
                .setOrigin(0.5, 0.5)
                .setBlendMode('ADD')
                .setDepth(DEPTHS.fxHitSpark)
                .setVisible(false)
                .setActive(false)
                .setName('upgradedShotArc');
            this.ring.push({ img, active: false, bornAtMs: 0, ttlMs: SHOT_ARC_TTL_MS, texKey });
        }
    }

    get auraCount(): number {
        return this.auras.size;
    }

    get ringSize(): number {
        return this.ring.length;
    }

    handleShotEvents(
        events: readonly GameEvent[],
        nowMs: number,
        heroPos: { x: number; y: number },
        selfId?: string | null
    ): void {
        if (this.destroyed) return;
        let spawned = 0;
        for (const e of events) {
            if (spawned >= MAX_SHOT_SPAWNS_PER_CALL) break;
            if (e.type !== 'playerShot' || e.upgraded !== true || e.playerId === BOSS_ID) continue;
            if (e.playerId !== selfId && Math.hypot(e.x - heroPos.x, e.y - heroPos.y) > SHOT_MAX_ENEMY_DIST_PX)
                continue;

            const slotIndex = this.ringCursor;
            const slot = this.ring[slotIndex];
            this.ringCursor = (slotIndex + 1) % this.ring.length;
            const texKey = slotIndex % 2 === 0 ? ARC_TEXTURE_A : ARC_TEXTURE_B;
            if (slot.texKey !== texKey) {
                slot.img.setTexture(texKey);
                slot.texKey = texKey;
            }
            const size = upgradedShotArcSize(e.weaponId);
            slot.bornAtMs = nowMs;
            slot.ttlMs = SHOT_ARC_TTL_MS;
            slot.active = true;
            slot.img
                .setPosition(
                    e.x + Math.cos(e.angle) * SHOT_ARC_FORWARD_PX,
                    e.y + Math.sin(e.angle) * SHOT_ARC_FORWARD_PX
                )
                .setRotation(e.angle)
                .setDisplaySize(size, size)
                .setAlpha(SHOT_ARC_ALPHA)
                .setVisible(true)
                .setActive(true);
            spawned += 1;
        }
    }

    private createAura(): AuraLayers {
        const makeArc = (key: string): Phaser.GameObjects.Image =>
            this.scene.add
                .image(0, 0, key)
                .setOrigin(0.5, 0.5)
                .setBlendMode('ADD')
                .setDepth(DEPTHS.weaponElectric)
                .setVisible(false)
                .setActive(false)
                .setName('weaponElectricArc');
        const glow = this.scene.add
            .image(0, 0, CYAN_GLOW_TEXTURE)
            .setOrigin(0.5, 0.5)
            .setBlendMode('ADD')
            .setDepth(DEPTHS.weaponElectric)
            .setVisible(false)
            .setActive(false)
            .setName('weaponElectricGlow');
        return { glow, arcA: makeArc(ARC_TEXTURE_A), arcB: makeArc(ARC_TEXTURE_B) };
    }

    update(nowMs: number, targets: readonly WeaponAuraTarget[], worldView: ViewRectLike): void {
        if (this.destroyed) return;

        for (const slot of this.ring) {
            if (!slot.active) continue;
            const age = nowMs - slot.bornAtMs;
            if (age >= slot.ttlMs) {
                slot.active = false;
                slot.img.setVisible(false).setActive(false);
            } else {
                slot.img.setAlpha(Math.max(0, SHOT_ARC_ALPHA * (1 - Math.max(0, age) / slot.ttlMs)));
            }
        }

        const seen = new Set<string>();
        const w = weaponArcWindow(nowMs);
        const glowAlpha = weaponAuraGlowAlpha(nowMs, w.a || w.b);
        const windowOffset = ((((w.windowIndex % 5) + 5) % 5) - 2) * 0.55;

        for (const t of targets) {
            seen.add(t.id);
            let entry = this.auras.get(t.id);
            if (!entry) {
                entry = this.createAura();
                this.auras.set(t.id, entry);
            }
            const ax = t.x + Math.cos(t.angle) * AURA_LOCAL_X - Math.sin(t.angle) * AURA_LOCAL_Y;
            const ay = t.y + Math.sin(t.angle) * AURA_LOCAL_X + Math.cos(t.angle) * AURA_LOCAL_Y;
            const onScreen = inExpandedView(worldView, ax, ay, AURA_CULL_MARGIN);
            const rot = t.angle + windowOffset;
            const onA = onScreen && w.a;
            const onB = onScreen && w.b;

            entry.arcA
                .setPosition(ax, ay)
                .setRotation(rot)
                .setDisplaySize(AURA_ARC_SIZE, AURA_ARC_SIZE)
                .setAlpha(AURA_ARC_ALPHA)
                .setVisible(onA)
                .setActive(onA);
            entry.arcB
                .setPosition(ax, ay)
                .setRotation(rot)
                .setDisplaySize(AURA_ARC_SIZE, AURA_ARC_SIZE)
                .setAlpha(AURA_ARC_ALPHA)
                .setVisible(onB)
                .setActive(onB);
            entry.glow
                .setPosition(ax, ay)
                .setDisplaySize(AURA_GLOW_SIZE, AURA_GLOW_SIZE)
                .setAlpha(glowAlpha)
                .setVisible(onScreen)
                .setActive(onScreen);
        }

        for (const [id, entry] of this.auras) {
            if (!seen.has(id)) {
                entry.glow.destroy();
                entry.arcA.destroy();
                entry.arcB.destroy();
                this.auras.delete(id);
            }
        }
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        for (const slot of this.ring) {
            slot.active = false;
            slot.img.destroy();
        }
        this.ring.length = 0;
        this.ringCursor = 0;
        for (const entry of this.auras.values()) {
            entry.glow.destroy();
            entry.arcA.destroy();
            entry.arcB.destroy();
        }
        this.auras.clear();
    }
}
