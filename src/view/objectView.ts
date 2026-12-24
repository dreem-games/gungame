import Phaser from 'phaser';

import type { ObjectState } from '../../shared/protocol.ts';

import { DEPTHS } from './depths.ts';

export const PROJECTILE_EXTRAPOLATION_MAX_MS = 66;
export const THIN_WALL_TEXTURE_KEY = 'thin_wall_tex';

export type ObjectViewSpec = {
    kind: 'image' | 'circle';
    depth: number;
    texture?: string;
    frame?: string;
    displaySize?: number;
    tint?: number;
    alpha?: number;
    color?: number;
};

export const OBJECT_VIEW: Record<ObjectState['type'], ObjectViewSpec> = {
    box: { kind: 'image', texture: 'level1', frame: 'box', displaySize: 128, depth: DEPTHS.worldObject },
    barrel: { kind: 'image', texture: 'level1', frame: 'barrel', displaySize: 128, depth: DEPTHS.worldObject },
    oilTank: {
        kind: 'image',
        texture: 'level1',
        frame: 'barrel',
        displaySize: 204.8,
        depth: DEPTHS.worldObject,
        tint: 0x444444
    },
    thinWall: { kind: 'image', texture: THIN_WALL_TEXTURE_KEY, displaySize: 32, depth: DEPTHS.worldObject },
    projectile: { kind: 'image', texture: 'projectiles', frame: 'bullet', depth: DEPTHS.heroAndProjectile },
    oilPuddle: { kind: 'circle', color: 0x1a2b1a, alpha: 0.8, depth: DEPTHS.oilPuddle },
    scorch: { kind: 'image', texture: 'scorch', displaySize: 700, depth: DEPTHS.scorch }
};

export function ensureThinWallTexture(scene: Phaser.Scene): void {
    if (scene.textures.exists(THIN_WALL_TEXTURE_KEY)) return;
    const g = scene.make.graphics({ x: 0, y: 0 });
    g.fillStyle(0x8b5a2b, 1).fillRect(0, 0, 32, 32);
    g.lineStyle(2, 0x5c3a21, 1).strokeRect(0, 0, 32, 32);
    for (const y of [8, 16, 24]) g.lineBetween(0, y, 32, y);
    g.generateTexture(THIN_WALL_TEXTURE_KEY, 32, 32);
    g.destroy();
}

export function drawArenaBackdrop(scene: Phaser.Scene, worldSize: number): void {
    scene.add
        .tileSprite(worldSize / 2, worldSize / 2, worldSize * 2, worldSize * 2, 'level1', 'grass')
        .setTileScale(0.5)
        .setDepth(DEPTHS.ground);
    scene.add
        .tileSprite(worldSize / 2, worldSize / 2, worldSize * 2, worldSize * 2, 'grass_noise')
        .setTileScale(4)
        .setBlendMode(Phaser.BlendModes.MULTIPLY)
        .setAlpha(0.7)
        .setDepth(DEPTHS.groundNoise);
    const half = worldSize / 2;
    const strips = [
        [64, half, 128, worldSize],
        [worldSize - 64, half, 128, worldSize],
        [half, 64, worldSize, 128],
        [half, worldSize - 64, worldSize, 128]
    ];
    for (const [x, y, w, h] of strips)
        scene.add.tileSprite(x, y, w, h, 'level1', 'wall').setTileScale(0.5).setDepth(DEPTHS.perimeterWall);
}

export type ObjectViewObject = Phaser.GameObjects.Image | Phaser.GameObjects.Arc;

export class ObjectViewSync {
    readonly views = new Map<string, ObjectViewObject>();
    private readonly scene: Phaser.Scene;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
    }

    sync(states: readonly ObjectState[], extrapolationMs = 0): void {
        const seen = new Set<string>();
        const extraSec = Math.min(Math.max(extrapolationMs, 0), PROJECTILE_EXTRAPOLATION_MAX_MS) / 1000;
        for (const state of states) {
            seen.add(state.id);
            let view = this.views.get(state.id);
            if (!view) {
                view = this.createView(state);
                this.views.set(state.id, view);
            }
            const extra = state.type === 'projectile' ? extraSec : 0;
            view.setPosition(state.x + state.vx * extra, state.y + state.vy * extra).setRotation(state.rotation);
            if (state.type === 'scorch')
                (view as Phaser.GameObjects.Image).setDisplaySize((state.radius ?? 350) * 2, (state.radius ?? 350) * 2);
        }
        for (const [id, view] of this.views)
            if (!seen.has(id)) {
                view.destroy();
                this.views.delete(id);
            }
    }

    destroyAll(): void {
        for (const view of this.views.values()) view.destroy();
        this.views.clear();
    }

    private createView(state: ObjectState): ObjectViewObject {
        const spec = OBJECT_VIEW[state.type];
        const view: ObjectViewObject =
            spec.kind === 'circle'
                ? this.scene.add.circle(state.x, state.y, state.radius ?? 100, spec.color ?? 0x1a2b1a, spec.alpha ?? 1)
                : this.scene.add.image(state.x, state.y, spec.texture ?? 'level1', spec.frame);
        if (spec.kind === 'image' && spec.displaySize !== undefined && state.type !== 'scorch')
            view.setDisplaySize(spec.displaySize, spec.displaySize);
        if (spec.tint !== undefined && 'setTint' in view) view.setTint(spec.tint);
        if (spec.alpha !== undefined) view.setAlpha(spec.alpha);
        return view.setDepth(spec.depth).setName(`object:${state.id}`).setData('objType', state.type);
    }
}
