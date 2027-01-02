import type Phaser from 'phaser';

import { ZOMBIE_BOSS_FIRE_RADIUS } from '../../shared/constants.ts';
import type { ObjectState } from '../../shared/protocol.ts';

import { DEPTHS } from './depths.ts';
import { hashId } from './fxMath.ts';
import {
    FLAME_ORIGIN_X,
    FLAME_ORIGIN_Y,
    ZB_FLAME_TEXTURE,
    ZB_FLAME_TEXTURE_SIZE,
    ZB_GLOW_TEXTURE,
    ZB_GLOW_TEXTURE_SIZE,
    ensureZombieBossFxTextures
} from './zombieBossFxTextures.ts';

export const ZB_FIRE_FADE_IN_MS = 250;
export const ZB_FIRE_FADE_OUT_MS = 350;
export const ZB_FIRE_CULL_MARGIN = 200;
export const ZB_FIRE_GLOW_SCALE_FACTOR = 2.9;

const ZB_FIRE_FLAME_ANGLE_STEP = 2.09;
const ZB_FIRE_FLAME_RADIUS_FRACTIONS: readonly number[] = [0.18, 0.42, 0.62];
const ZB_FIRE_FLAME_SIZE_FACTOR = 1.15;

export interface FireViewRectLike {
    x: number;
    y: number;
    width: number;
    height: number;
}

interface FireFlameOffset {
    dx: number;
    dy: number;
    baseScale: number;
    phase: number;
}

interface FireEntry {
    glow: Phaser.GameObjects.Image;
    flames: Phaser.GameObjects.Image[];
    x: number;
    y: number;
    radius: number;
    bornMs: number;
    goneAtMs: number | null;
    phase: number;
    offsets: FireFlameOffset[];
}

export function inExpandedView(view: FireViewRectLike, x: number, y: number, margin: number): boolean {
    if (
        !view ||
        !Number.isFinite(view.x) ||
        !Number.isFinite(view.y) ||
        !Number.isFinite(view.width) ||
        !Number.isFinite(view.height)
    ) {
        return true;
    }
    return (
        x >= view.x - margin &&
        x <= view.x + view.width + margin &&
        y >= view.y - margin &&
        y <= view.y + view.height + margin
    );
}

function fireRadiusOf(state: ObjectState): number {
    const r = state.radius;
    return typeof r === 'number' && Number.isFinite(r) && r > 0 ? r : ZOMBIE_BOSS_FIRE_RADIUS;
}

// Ground fire patches (type: 'fire'): ADD glow on the ground + 3 flickering flames above it.
// Independent of EffectsManager (works with low graphics); creates no bodies and does not touch ObjectViewSync.
export class FireFxManager {
    private readonly scene: Phaser.Scene;
    private readonly entries = new Map<string, FireEntry>();
    private readonly seen = new Set<string>();
    private destroyed = false;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
        ensureZombieBossFxTextures(scene.textures);
    }

    get entryCount(): number {
        return this.entries.size;
    }

    update(states: readonly ObjectState[], nowMs: number, worldView: FireViewRectLike): void {
        if (this.destroyed || !Number.isFinite(nowMs)) return;

        const seen = this.seen;
        seen.clear();
        for (const state of states) {
            if (state.type !== 'fire') continue;
            seen.add(state.id);
            let entry = this.entries.get(state.id);
            if (!entry) {
                entry = this.createEntry(state, nowMs);
                this.entries.set(state.id, entry);
            }
            entry.goneAtMs = null;
            entry.x = state.x;
            entry.y = state.y;
            entry.radius = fireRadiusOf(state);
        }

        for (const [id, entry] of this.entries) {
            if (!seen.has(id) && entry.goneAtMs === null) entry.goneAtMs = nowMs;

            let goneFade = 1;
            if (entry.goneAtMs !== null) {
                goneFade = 1 - (nowMs - entry.goneAtMs) / ZB_FIRE_FADE_OUT_MS;
                if (goneFade <= 0) {
                    this.destroyEntry(entry);
                    this.entries.delete(id);
                    continue;
                }
            }

            const r = entry.radius;
            entry.glow.setPosition(entry.x, entry.y).setScale((r * ZB_FIRE_GLOW_SCALE_FACTOR) / ZB_GLOW_TEXTURE_SIZE);

            const visible = inExpandedView(worldView, entry.x, entry.y, r + ZB_FIRE_CULL_MARGIN);
            const fadeIn = Math.min(1, Math.max(0, (nowMs - entry.bornMs) / ZB_FIRE_FADE_IN_MS));
            const alphaMul = fadeIn * goneFade;

            entry.glow
                .setAlpha((0.36 + 0.08 * Math.sin(nowMs * 0.004 + entry.phase)) * alphaMul)
                .setVisible(visible)
                .setActive(visible);

            for (let i = 0; i < entry.flames.length; i++) {
                const off = entry.offsets[i];
                const img = entry.flames[i];
                if (visible) {
                    const flickerY = 0.85 + 0.2 * Math.sin(nowMs * 0.019 + off.phase);
                    const flickerX = 0.88 + 0.12 * Math.sin(nowMs * 0.029 + off.phase * 1.7);
                    img.setPosition(entry.x + off.dx, entry.y + off.dy)
                        .setScale(off.baseScale * flickerX, off.baseScale * flickerY)
                        .setRotation(0.14 * Math.sin(nowMs * 0.013 + off.phase));
                }
                img.setAlpha((0.85 + 0.15 * Math.sin(nowMs * 0.017 + off.phase)) * alphaMul)
                    .setVisible(visible)
                    .setActive(visible);
            }
        }
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        for (const entry of this.entries.values()) this.destroyEntry(entry);
        this.entries.clear();
        this.seen.clear();
    }

    private createEntry(state: ObjectState, nowMs: number): FireEntry {
        const radius = fireRadiusOf(state);
        const h = hashId(state.id);
        const rot0 = Number.isFinite(state.rotation) ? state.rotation % (Math.PI * 2) : 0;
        const offsets: FireFlameOffset[] = [];
        for (let i = 0; i < ZB_FIRE_FLAME_RADIUS_FRACTIONS.length; i++) {
            const frac = ZB_FIRE_FLAME_RADIUS_FRACTIONS[i];
            const a = rot0 + i * ZB_FIRE_FLAME_ANGLE_STEP;
            offsets.push({
                dx: Math.cos(a) * frac * radius,
                dy: Math.sin(a) * frac * radius,
                baseScale:
                    ((radius * ZB_FIRE_FLAME_SIZE_FACTOR) / ZB_FLAME_TEXTURE_SIZE) *
                    (0.88 + (0.24 * ((h >>> (i * 5)) & 63)) / 63),
                phase: (((h >>> (i * 4)) & 1023) / 1024) * Math.PI * 2
            });
        }

        const glow = this.scene.add
            .image(state.x, state.y, ZB_GLOW_TEXTURE)
            .setOrigin(0.5, 0.5)
            .setBlendMode('ADD')
            .setDepth(DEPTHS.fireGlow)
            .setScale((radius * ZB_FIRE_GLOW_SCALE_FACTOR) / ZB_GLOW_TEXTURE_SIZE)
            .setVisible(false)
            .setActive(false)
            .setName(`fireGlow:${state.id}`);

        const flames: Phaser.GameObjects.Image[] = [];
        for (let i = 0; i < offsets.length; i++) {
            flames.push(
                this.scene.add
                    .image(state.x + offsets[i].dx, state.y + offsets[i].dy, ZB_FLAME_TEXTURE)
                    .setOrigin(FLAME_ORIGIN_X, FLAME_ORIGIN_Y)
                    .setBlendMode('ADD')
                    .setDepth(DEPTHS.fireFlame)
                    .setVisible(false)
                    .setActive(false)
                    .setName(`fireFlame:${state.id}:${i}`)
            );
        }

        return {
            glow,
            flames,
            x: state.x,
            y: state.y,
            radius,
            bornMs: nowMs,
            goneAtMs: null,
            phase: ((h & 1023) / 1024) * Math.PI * 2,
            offsets
        };
    }

    private destroyEntry(entry: FireEntry): void {
        entry.glow.destroy();
        for (const flame of entry.flames) flame.destroy();
    }
}
