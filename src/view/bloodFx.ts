import type Phaser from 'phaser';

import { BOSS_ID, isZombieId } from '../../shared/constants.ts';
import type { GameEvent } from '../../shared/protocol.ts';

import { DEPTHS } from './depths.ts';
import { hashId } from './fxMath.ts';
import { ensureObjectsMipTexture } from './objectView.ts';

export const BLOOD_POOL_FRAMES = ['blood_pool_1', 'blood_pool_2'] as const;
export const BLOOD_DROP_FRAMES = ['blood_drop_1', 'blood_drop_2'] as const;
export const BLOOD_PIERCE_PLAYER_FRAME = 'blood_pierce_player';
export const BLOOD_PIERCE_ZOMBIE_FRAME = 'blood_pierce_zombie';

// Порог здоровья «капает кровь»: строго менее 10% (hp у героев в снимках 0..100 = проценты).
export const BLOOD_DRIP_HP_THRESHOLD = 10;
export const BLOOD_DRIP_INTERVAL_MS = 420;
export const BLOOD_DRIP_TTL_MS = 8_000;
export const BLOOD_DRIP_FADE_MS = 2_000;
export const BLOOD_DRIP_WIDTH_MIN = 24;
export const BLOOD_DRIP_WIDTH_MAX = 34;
export const BLOOD_DRIP_JITTER_PX = 8;

export const BLOOD_POOL_WIDTH_MIN = 120;
export const BLOOD_POOL_WIDTH_MAX = 148;
export const BLOOD_POOL_FADE_IN_MS = 150;
export const BLOOD_POOL_FADE_OUT_MS = 1_200;
export const BLOOD_POOL_ALPHA = 0.96;

export const BLOOD_PIERCE_WIDTH = 190;
export const BLOOD_PIERCE_TTL_MS = 650;
export const BLOOD_PIERCE_ALPHA = 0.96;
// Узкий кончик струи в левой части кадра (≈8% ширины): с таким origin точка пробития совпадает с раной, а веер идёт по ходу пули.
export const BLOOD_PIERCE_ORIGIN_X = 0.08;

const BLOOD_DRIP_POOL_SIZE = 96;
const BLOOD_PIERCE_POOL_SIZE = 32;
const MAX_PIERCE_SPAWNS_PER_CALL = 8;
const MAX_POOL_GROW = 0.12;

export interface BloodEntityState {
    id: string;
    x: number;
    y: number;
    isDead: boolean;
    hp: number;
    teleportSeq: number;
}

interface PoolEntry {
    img: Phaser.GameObjects.Image;
    bornAtMs: number;
    fadingAtMs: number | null;
}

interface FxSlot {
    img: Phaser.GameObjects.Image;
    bornAtMs: number;
    ttlMs: number;
    active: boolean;
}

// Чистые хелперы: порог капания, детерминированный вариант лужи (по id и волне/жизни) и кадр струи (левый игрок / правый зомби).
export function shouldDripBlood(isDead: boolean, hp: number): boolean {
    return !isDead && Number.isFinite(hp) && hp > 0 && hp < BLOOD_DRIP_HP_THRESHOLD;
}

export function bloodPoolFrameFor(id: string, teleportSeq: number): string {
    return BLOOD_POOL_FRAMES[hashId(`${id}:${teleportSeq}:blood-pool`) & 1];
}

export function bloodPierceFrameForTarget(targetId: string): string {
    return isZombieId(targetId) ? BLOOD_PIERCE_ZOMBIE_FRAME : BLOOD_PIERCE_PLAYER_FRAME;
}

function setUniformWidth(img: Phaser.GameObjects.Image, width: number): void {
    const fw = img.frame.realWidth;
    img.setScale(fw > 0 ? width / fw : 1);
}

/**
 * Кровь из набора кадров level1 (без тинта, работает и в WebGL через level1-objects, и в Phaser.CANVAS через level1):
 * 1) лужи под телами погибших игроков и трупами зомби (пока тело лежит, плавно тают после респавна/исчезновения);
 * 2) маленькие капли на земле под живыми персонажами с HP < 10% (оставляют след при движении);
 * 3) направленные струи вдоль траектории пули при пробитии тела насквозь винтовкой+ (по персонажу — левый кадр, по зомби — правый).
 */
export class BloodFxManager {
    private readonly scene: Phaser.Scene;
    private readonly textureKey: string;
    private readonly pools = new Map<string, PoolEntry>();
    private readonly dropRing: FxSlot[] = [];
    private dropCursor = 0;
    private readonly nextDripAtMs = new Map<string, number>();
    private readonly burstRing: FxSlot[] = [];
    private burstCursor = 0;
    private destroyed = false;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
        this.textureKey = ensureObjectsMipTexture(scene);
    }

    get poolCount(): number {
        return this.pools.size;
    }

    handleEvents(events: readonly GameEvent[], nowMs: number): void {
        if (this.destroyed) return;
        let spawned = 0;
        for (const e of events) {
            if (spawned >= MAX_PIERCE_SPAWNS_PER_CALL) break;
            if (e.type !== 'impact' || e.surface !== 'flesh' || e.pierce !== true) continue;
            if (typeof e.angle !== 'number' || !Number.isFinite(e.angle)) continue;

            const index = this.burstCursor;
            this.burstCursor = (this.burstCursor + 1) % BLOOD_PIERCE_POOL_SIZE;
            let slot = this.burstRing[index];
            if (!slot) {
                slot = this.createSlot('bloodPierce', DEPTHS.bloodPierce);
                this.burstRing[index] = slot;
            }
            slot.img.setTexture(this.textureKey, bloodPierceFrameForTarget(e.id));
            slot.bornAtMs = nowMs;
            slot.ttlMs = BLOOD_PIERCE_TTL_MS;
            slot.active = true;
            setUniformWidth(slot.img, BLOOD_PIERCE_WIDTH);
            slot.img
                .setOrigin(BLOOD_PIERCE_ORIGIN_X, 0.5)
                .setPosition(e.x, e.y)
                .setRotation(e.angle)
                .setAlpha(BLOOD_PIERCE_ALPHA)
                .setVisible(true)
                .setActive(true);
            spawned += 1;
        }
    }

    update(nowMs: number, entities: readonly BloodEntityState[]): void {
        if (this.destroyed) return;
        if (!Number.isFinite(nowMs)) return;

        const seenDead = new Set<string>();
        const seenBleeding = new Set<string>();

        for (const e of entities) {
            if (e.id === BOSS_ID) continue;
            if (e.isDead) {
                seenDead.add(e.id);
                let entry = this.pools.get(e.id);
                if (!entry) {
                    const img = this.scene.add
                        .image(e.x, e.y, this.textureKey, bloodPoolFrameFor(e.id, e.teleportSeq))
                        .setOrigin(0.5, 0.5)
                        .setDepth(DEPTHS.bloodPool)
                        .setAlpha(0)
                        .setVisible(true)
                        .setActive(true)
                        .setName('bloodPool');
                    const seed = `${e.id}:${e.teleportSeq}:blood-pool-style`;
                    img.setRotation((hashId(seed) % 6283) / 1000);
                    const w =
                        BLOOD_POOL_WIDTH_MIN +
                        ((hashId(`${seed}:w`) % 1000) / 1000) * (BLOOD_POOL_WIDTH_MAX - BLOOD_POOL_WIDTH_MIN);
                    setUniformWidth(img, w);
                    entry = { img, bornAtMs: nowMs, fadingAtMs: null };
                    this.pools.set(e.id, entry);
                }
                entry.fadingAtMs = null;
                entry.img.setPosition(e.x, e.y).setVisible(true).setActive(true);
            } else if (!isZombieId(e.id) && shouldDripBlood(e.isDead, e.hp)) {
                seenBleeding.add(e.id);
                const nextAt = this.nextDripAtMs.get(e.id) ?? nowMs;
                if (nowMs >= nextAt) {
                    this.spawnDrip(e.x, e.y, e.id, nowMs);
                    this.nextDripAtMs.set(e.id, nowMs + BLOOD_DRIP_INTERVAL_MS);
                }
            }
        }

        for (const [id, entry] of this.pools) {
            if (seenDead.has(id)) {
                const ageIn = Math.max(0, nowMs - entry.bornAtMs);
                const fadeIn = Math.min(1, ageIn / BLOOD_POOL_FADE_IN_MS);
                entry.img.setAlpha(BLOOD_POOL_ALPHA * fadeIn);
            } else {
                if (entry.fadingAtMs === null) entry.fadingAtMs = nowMs;
                const outAge = Math.max(0, nowMs - entry.fadingAtMs);
                if (outAge >= BLOOD_POOL_FADE_OUT_MS) {
                    entry.img.destroy();
                    this.pools.delete(id);
                } else {
                    entry.img.setAlpha(BLOOD_POOL_ALPHA * (1 - outAge / BLOOD_POOL_FADE_OUT_MS));
                }
            }
        }

        for (const id of this.nextDripAtMs.keys()) {
            if (!seenBleeding.has(id)) this.nextDripAtMs.delete(id);
        }

        for (const slot of this.dropRing) {
            if (!slot || !slot.active) continue;
            const age = nowMs - slot.bornAtMs;
            if (age >= slot.ttlMs) {
                slot.active = false;
                slot.img.setVisible(false).setActive(false);
            } else {
                const remaining = slot.ttlMs - age;
                slot.img.setAlpha(0.95 * Math.min(1, remaining / BLOOD_DRIP_FADE_MS));
            }
        }

        for (const slot of this.burstRing) {
            if (!slot || !slot.active) continue;
            const age = nowMs - slot.bornAtMs;
            if (age < 0) {
                slot.img.setAlpha(BLOOD_PIERCE_ALPHA);
                continue;
            }
            if (age >= slot.ttlMs) {
                slot.active = false;
                slot.img.setVisible(false).setActive(false);
                continue;
            }
            const p = age / slot.ttlMs;
            const hold = 0.2;
            const fade = p <= hold ? 1 : 1 - (p - hold) / (1 - hold);
            setUniformWidth(slot.img, BLOOD_PIERCE_WIDTH * (1 + MAX_POOL_GROW * p));
            slot.img.setAlpha(BLOOD_PIERCE_ALPHA * fade);
        }
    }

    private spawnDrip(x: number, y: number, id: string, nowMs: number): void {
        const index = this.dropCursor;
        this.dropCursor = (this.dropCursor + 1) % BLOOD_DRIP_POOL_SIZE;
        let slot = this.dropRing[index];
        if (!slot) {
            slot = this.createSlot('bloodDrip', DEPTHS.bloodDrip);
            this.dropRing[index] = slot;
        }
        const seed = `${id}:${nowMs}:blood-drip`;
        const frame = BLOOD_DROP_FRAMES[hashId(seed) & 1];
        const w =
            BLOOD_DRIP_WIDTH_MIN +
            ((hashId(`${seed}:w`) % 1000) / 1000) * (BLOOD_DRIP_WIDTH_MAX - BLOOD_DRIP_WIDTH_MIN);
        const jx = (((hashId(`${seed}:jx`) % 2001) - 1000) / 1000) * BLOOD_DRIP_JITTER_PX;
        const jy = (((hashId(`${seed}:jy`) % 2001) - 1000) / 1000) * BLOOD_DRIP_JITTER_PX;
        slot.bornAtMs = nowMs;
        slot.ttlMs = BLOOD_DRIP_TTL_MS;
        slot.active = true;
        slot.img.setTexture(this.textureKey, frame);
        slot.img.setOrigin(0.5, 0.5);
        setUniformWidth(slot.img, w);
        slot.img
            .setPosition(x + jx, y + jy)
            .setRotation((hashId(`${seed}:rot`) % 6283) / 1000)
            .setAlpha(0.95)
            .setVisible(true)
            .setActive(true);
    }

    private createSlot(name: string, depth: number): FxSlot {
        const img = this.scene.add
            .image(0, 0, this.textureKey, BLOOD_DROP_FRAMES[0])
            .setOrigin(0.5, 0.5)
            .setDepth(depth)
            .setVisible(false)
            .setActive(false)
            .setName(name);
        return { img, bornAtMs: 0, ttlMs: 0, active: false };
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        for (const entry of this.pools.values()) entry.img.destroy();
        this.pools.clear();
        this.nextDripAtMs.clear();
        for (const slot of this.dropRing) if (slot) slot.img.destroy();
        this.dropRing.length = 0;
        for (const slot of this.burstRing) if (slot) slot.img.destroy();
        this.burstRing.length = 0;
    }
}
