import type Phaser from 'phaser';

import { castRay } from '../../shared/geometry.ts';
import type { ColliderShape } from '../../shared/geometry.ts';

const FLASH_KEYS = ['flash_0', 'flash_1', 'flash_2', 'flash_3'] as const;
const SIZE = 512;
const HALF = SIZE / 2;
const RAY_SPREAD = 0.78;
const CONE_SPREAD = 0.62;
const RAYS = 25;
const LOW_SIZE = 256;
const LOW_RAYS = 13;
const FADE_MS = 135;
const CONE_STOPS: ReadonlyArray<readonly [number, number]> = [
    [0, 0],
    [0.2, 0.16],
    [0.35, 0.58],
    [0.5, 1],
    [0.65, 0.58],
    [0.8, 0.16],
    [1, 0]
];

type FlashSlot = {
    texture: Phaser.Textures.CanvasTexture;
    ctx: CanvasRenderingContext2D;
    sprite: Phaser.GameObjects.Sprite;
    dirty: boolean;
};
export type OccluderProvider = (cx: number, cy: number, radius: number) => readonly ColliderShape[];

/** Pool of 4 reusable muzzle flashes: fixed textures and pure ray geometry without physics. */
export class FlashManager {
    private readonly scene: Phaser.Scene;
    private readonly getOccluders: OccluderProvider;
    private readonly slots: FlashSlot[] = [];
    private counter = 0;
    private destroyed = false;
    private refreshScheduled = false;
    private size = SIZE;
    private half = HALF;
    private rays = RAYS;
    private readonly dirtySlots: FlashSlot[] = [];

    constructor(scene: Phaser.Scene, getOccluders: OccluderProvider, lowQuality = false) {
        this.scene = scene;
        this.getOccluders = getOccluders;
        if (lowQuality) {
            this.size = LOW_SIZE;
            this.half = LOW_SIZE / 2;
            this.rays = LOW_RAYS;
        }
        for (const key of FLASH_KEYS) {
            if (scene.textures.exists(key)) scene.textures.remove(key);
            const texture = scene.textures.createCanvas(key, this.size, this.size);
            if (!texture) throw new Error(`Failed to create canvas texture ${key}`);
            const sprite = scene.add
                .sprite(0, 0, key)
                .setOrigin(0.5, 0.5)
                .setName('muzzleFlash')
                .setDepth(10)
                .setBlendMode('ADD')
                .setVisible(false);
            this.slots.push({ texture, ctx: texture.context, sprite, dirty: false });
        }
        scene.events.on('shutdown', this.destroy, this);
    }

    setLowQuality(low: boolean): void {
        if (this.destroyed) return;
        const nextSize = low ? LOW_SIZE : SIZE;
        const nextRays = low ? LOW_RAYS : RAYS;
        if (nextSize === this.size && nextRays === this.rays) return;
        this.size = nextSize;
        this.half = nextSize / 2;
        this.rays = nextRays;
        for (const slot of this.slots) {
            this.scene.tweens.killTweensOf(slot.sprite);
            slot.sprite.setVisible(false).setActive(false);
            slot.texture.setSize(nextSize, nextSize);
            // setSize does not update the sprite's width and cached displayOrigin; without setFrame, the flash shifts away from the muzzle.
            slot.sprite.setFrame('__BASE');
            slot.ctx = slot.texture.context;
            slot.dirty = false;
        }
    }

    createShotFlash(x: number, y: number, angle: number, radius: number): void {
        if (this.destroyed || radius <= 0) return;
        const { size, half, rays } = this;
        const slot = this.slots[this.counter++ % this.slots.length];
        const { ctx } = slot;
        const reach = radius + 200;
        const occluders = this.getOccluders(x, y, radius).filter((o) => {
            const dx = o.x - x;
            const dy = o.y - y;
            const r = reach + (o.kind === 'box' ? Math.hypot(o.halfW, o.halfH) : o.r);
            return dx * dx + dy * dy <= r * r;
        });
        const scale = half / radius;

        ctx.save();
        ctx.clearRect(0, 0, size, size);
        ctx.beginPath();
        ctx.moveTo(half, half);
        for (let i = 0; i < rays; i++) {
            const rayAngle = angle - RAY_SPREAD + (2 * RAY_SPREAD * i) / (rays - 1);
            const hit = castRay(x, y, Math.cos(rayAngle), Math.sin(rayAngle), radius, occluders, 0);
            ctx.lineTo(half + (hit.x - x) * scale, half + (hit.y - y) * scale);
        }
        ctx.closePath();
        ctx.clip();

        const glow = ctx.createRadialGradient(half, half, 0, half, half, half);
        glow.addColorStop(0, 'rgba(255, 246, 214, 0.95)');
        glow.addColorStop(0.2, 'rgba(255, 208, 120, 0.72)');
        glow.addColorStop(0.42, 'rgba(255, 156, 58, 0.3)');
        glow.addColorStop(0.62, 'rgba(255, 112, 32, 0)');
        glow.addColorStop(1, 'rgba(255, 112, 32, 0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, size, size);
        ctx.restore();

        // Soft conical envelope: fades light to 0 well before the ray polygon boundaries (RAY_SPREAD), preserving wall shadows.
        ctx.save();
        ctx.globalCompositeOperation = 'destination-in';
        const cone = ctx.createConicGradient(angle - CONE_SPREAD, half, half);
        const coneEnd = CONE_SPREAD / Math.PI;
        for (const [t, a] of CONE_STOPS) cone.addColorStop(t * coneEnd, `rgba(0, 0, 0, ${a})`);
        cone.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = cone;
        ctx.fillRect(0, 0, size, size);
        ctx.restore();

        this.scheduleRefresh(slot);
        this.scene.tweens.killTweensOf(slot.sprite);
        const baseScale = (radius * 2) / size;
        slot.sprite
            .setPosition(x, y)
            .setRotation(0)
            .setScale(baseScale * 0.88)
            .setAlpha(0.9)
            .setVisible(true)
            .setActive(true);
        this.scene.tweens.add({
            targets: slot.sprite,
            alpha: 0,
            scaleX: baseScale * 1.06,
            scaleY: baseScale * 1.06,
            duration: FADE_MS,
            ease: 'Cubic.easeOut',
            onComplete: () => {
                if (!this.destroyed) slot.sprite.setVisible(false).setActive(false);
            }
        });
    }

    private scheduleRefresh(slot: FlashSlot): void {
        if (!slot.dirty) {
            slot.dirty = true;
            this.dirtySlots.push(slot);
        }
        if (!this.refreshScheduled) {
            this.refreshScheduled = true;
            queueMicrotask(() => {
                this.refreshScheduled = false;
                const dirty = this.dirtySlots.splice(0);
                if (this.destroyed) return;
                for (const item of dirty) {
                    item.dirty = false;
                    if (this.scene.textures.exists(item.texture.key)) item.texture.refresh();
                }
            });
        }
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.scene.events.off('shutdown', this.destroy, this);
        for (let i = 0; i < this.slots.length; i++) {
            this.scene.tweens.killTweensOf(this.slots[i].sprite);
            this.slots[i].sprite.destroy();
            if (this.scene.textures.exists(FLASH_KEYS[i])) this.scene.textures.remove(FLASH_KEYS[i]);
        }
        this.slots.length = 0;
    }
}
