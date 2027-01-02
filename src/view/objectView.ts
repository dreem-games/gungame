import Phaser from 'phaser';

import {
    BARREL_RADIUS,
    BOX_SIZE,
    BULLET_RADIUS,
    BUNKER_SIZE,
    GRENADE_BOX_HEIGHT,
    GRENADE_DISPLAY_HEIGHT,
    OIL_TANK_RADIUS,
    SCORCH_RADIUS,
    THIN_WALL_SEGMENT_SIZE,
    WEAPON_BENCH_HEIGHT
} from '../../shared/constants.ts';
import { borderWallShapes, segmentShapeT, type ColliderShape } from '../../shared/geometry.ts';
import type { ObjectState } from '../../shared/protocol.ts';

import { ensureUpgradedBulletTextures, upgradedBulletTextureKey } from './bulletUpTexture.ts';
import { DEPTHS } from './depths.ts';
import { hashId } from './fxMath.ts';

export { drawArenaBackdrop } from './arenaBackdrop.ts';

export const PROJECTILE_EXTRAPOLATION_MAX_MS = 66;

const SKINS: Partial<Record<ObjectState['type'], readonly string[]>> = {
    box: ['box', 'box_b', 'box_c'],
    barrel: ['barrel', 'barrel_b', 'barrel_c']
};

const PUDDLE_FRAMES = ['puddle1', 'puddle2', 'puddle3'];

const OBJECTS_MIP_TEXTURE_KEY = 'level1-objects';
const MIP_OBJECT_TYPES: ReadonlySet<ObjectState['type']> = new Set([
    'box',
    'barrel',
    'bunker',
    'thinWall',
    'oilTank',
    'weaponBench'
]);

// Separate mipmapped object texture from the same HTMLImageElement; the original level1 remains LINEAR.
export function ensureObjectsMipTexture(scene: Phaser.Scene): string {
    const manager = scene.textures;
    if (manager.exists(OBJECTS_MIP_TEXTURE_KEY)) return OBJECTS_MIP_TEXTURE_KEY;
    const srcTex = manager.get('level1');
    const renderer = scene.game.renderer;
    if (!(renderer instanceof Phaser.Renderer.WebGL.WebGLRenderer) || !srcTex || !srcTex.source[0]) return 'level1';
    const img = srcTex.getSourceImage();
    if (!(img instanceof HTMLImageElement)) return 'level1';
    const tex = manager.addImage(OBJECTS_MIP_TEXTURE_KEY, img);
    if (!tex) return 'level1';
    for (const [name, f] of Object.entries(srcTex.frames)) {
        if (name === '__BASE') continue;
        const nf = tex.add(name, 0, f.cutX, f.cutY, f.cutWidth, f.cutHeight);
        if (nf && (f.realWidth !== f.width || f.realHeight !== f.height || f.x !== 0 || f.y !== 0)) {
            nf.setTrim(f.realWidth, f.realHeight, f.x, f.y, f.width, f.height);
        }
    }
    const wrapper = tex.source[0]?.glTexture;
    if (!wrapper) return 'level1';
    const gl = renderer.gl;
    wrapper.update(
        wrapper.pixels ?? undefined,
        wrapper.width,
        wrapper.height,
        wrapper.flipY,
        wrapper.wrapS,
        wrapper.wrapT,
        gl.LINEAR_MIPMAP_LINEAR,
        gl.LINEAR,
        wrapper.format
    );
    return OBJECTS_MIP_TEXTURE_KEY;
}

export type ObjectViewSpec = {
    depth: number;
    texture: string;
    frame: string;
    displaySize?: number;
    height?: number;
    tint?: number;
    alpha?: number;
};

export const OBJECT_VIEW: Record<ObjectState['type'], ObjectViewSpec> = {
    box: { texture: 'level1', frame: 'box', displaySize: BOX_SIZE, depth: DEPTHS.worldObject },
    bunker: { texture: 'level1', frame: 'bunker', displaySize: BUNKER_SIZE, depth: DEPTHS.worldObject },
    weaponBench: {
        texture: 'level1',
        frame: 'upgrade_station',
        height: WEAPON_BENCH_HEIGHT,
        depth: DEPTHS.worldObject
    },
    grenadeBox: {
        texture: 'grenade-box',
        frame: '__BASE',
        height: GRENADE_BOX_HEIGHT,
        depth: DEPTHS.worldObject
    },
    barrel: {
        texture: 'level1',
        frame: 'barrel',
        displaySize: BARREL_RADIUS * 2,
        depth: DEPTHS.barrel
    },
    oilTank: {
        texture: 'level1',
        frame: 'oilTank',
        displaySize: OIL_TANK_RADIUS * 2,
        depth: DEPTHS.worldObject
    },
    thinWall: {
        texture: 'level1',
        frame: 'thinWall',
        displaySize: THIN_WALL_SEGMENT_SIZE,
        alpha: 1,
        depth: DEPTHS.worldObject
    },
    projectile: { texture: 'projectiles', frame: 'bullet', depth: DEPTHS.heroAndProjectile },
    grenade: {
        texture: 'projectiles',
        frame: 'grenade',
        height: GRENADE_DISPLAY_HEIGHT,
        depth: DEPTHS.heroAndProjectile
    },
    oilPuddle: { texture: 'level1', frame: 'puddle1', alpha: 1, depth: DEPTHS.oilPuddle },
    scorch: { texture: 'level1', frame: 'scorch', displaySize: SCORCH_RADIUS * 2, depth: DEPTHS.scorch },
    // FireFxManager draws fire patches separately (animated flames); this is only an invisible schema placeholder.
    fire: { texture: 'level1', frame: 'puddle1', alpha: 0, depth: DEPTHS.fireGlow }
};

const PROJECTILE_BORDER_SHAPES: readonly ColliderShape[] = borderWallShapes();

function minSegmentHitT(
    x: number,
    y: number,
    ex: number,
    ey: number,
    list: readonly ColliderShape[],
    bestT: number
): number {
    const midX = (x + ex) * 0.5;
    const midY = (y + ey) * 0.5;
    const halfSegX = Math.abs(ex - x) * 0.5;
    const halfSegY = Math.abs(ey - y) * 0.5;
    for (const shape of list) {
        const reach = (shape.kind === 'circle' ? shape.r : shape.halfW + shape.halfH) + BULLET_RADIUS;
        if (Math.abs(shape.x - midX) > halfSegX + reach || Math.abs(shape.y - midY) > halfSegY + reach) continue;
        const t = segmentShapeT(shape, x, y, ex, ey, BULLET_RADIUS);
        // t <= 1e-4 means cover already overlaps the start (e.g. a box under the muzzle): keep moving to the next one.
        if (t !== null && t > 1e-4 && t < bestT) bestT = t;
    }
    return bestT;
}

// Between 30 Hz snapshots, a bullet does not enter or disappear behind cover: it waits at the edge for removedObjects, in sync with impact sound.
export function projectileExtrapolationFrac(
    x: number,
    y: number,
    vx: number,
    vy: number,
    extraSec: number,
    shapes: readonly ColliderShape[]
): number {
    if (!(extraSec > 0) || Math.hypot(vx, vy) * extraSec <= 1e-6) return 1;
    const ex = x + vx * extraSec;
    const ey = y + vy * extraSec;
    const bestT = minSegmentHitT(x, y, ex, ey, shapes, 1);
    return minSegmentHitT(x, y, ex, ey, PROJECTILE_BORDER_SHAPES, bestT);
}

export type ObjectViewObject = Phaser.GameObjects.Image;

export class ObjectViewSync {
    readonly views = new Map<string, ObjectViewObject>();
    private readonly scene: Phaser.Scene;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
    }

    sync(states: readonly ObjectState[], extrapolationMs = 0, colliders?: readonly ColliderShape[]): void {
        const seen = new Set<string>();
        const extraSec = Math.min(Math.max(extrapolationMs, 0), PROJECTILE_EXTRAPOLATION_MAX_MS) / 1000;
        for (const state of states) {
            // type: 'fire' is drawn by FireFxManager and never enters views/DisplayList as an object.
            if (state.type === 'fire') continue;
            seen.add(state.id);
            let view = this.views.get(state.id);
            if (!view) {
                view = this.createView(state);
                this.views.set(state.id, view);
            }
            let extra = state.type === 'projectile' ? extraSec : 0;
            if (extra > 0 && colliders !== undefined) {
                extra *= projectileExtrapolationFrac(state.x, state.y, state.vx, state.vy, extra, colliders);
            }
            view.setPosition(state.x + state.vx * extra, state.y + state.vy * extra);
            if (state.type === 'oilPuddle') {
                view.setRotation(state.rotation + (view.getData('rotOff') as number));
                if (state.radius !== undefined) view.setScale((state.radius * 2) / view.frame.realWidth);
            } else {
                view.setRotation(state.rotation);
                if (state.type === 'scorch') view.setDisplaySize((state.radius ?? 350) * 2, (state.radius ?? 350) * 2);
            }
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
        const skins = SKINS[state.type];
        const isPuddle = state.type === 'oilPuddle';
        const h = skins || isPuddle ? hashId(state.id) : 0;
        const upKey = state.type === 'projectile' ? upgradedBulletTextureKey(state) : null;
        if (upKey !== null) ensureUpgradedBulletTextures(this.scene.textures);
        const texture = MIP_OBJECT_TYPES.has(state.type) ? ensureObjectsMipTexture(this.scene) : spec.texture;
        const view =
            upKey !== null
                ? this.scene.add.image(state.x, state.y, upKey)
                : this.scene.add.image(
                      state.x,
                      state.y,
                      texture,
                      isPuddle ? PUDDLE_FRAMES[h % 3] : skins ? skins[h % 3] : spec.frame
                  );
        if (skins) view.setFlip((h & 256) !== 0, (h & 512) !== 0);
        if (isPuddle) {
            const hp = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
            view.setFlip((hp & (1 << 20)) !== 0, (hp & (1 << 21)) !== 0);
            view.setData('rotOff', (hp / 4294967296) * Math.PI * 2);
            if (state.radius !== undefined) view.setScale((state.radius * 2) / view.frame.realWidth);
        } else if (spec.height !== undefined) {
            view.setScale(spec.height / view.frame.realHeight);
        } else if (spec.displaySize !== undefined && state.type !== 'scorch') {
            view.setDisplaySize(spec.displaySize, spec.displaySize);
        }
        if (spec.tint !== undefined) view.setTint(spec.tint);
        if (spec.alpha !== undefined) view.setAlpha(spec.alpha);
        return view.setDepth(spec.depth).setName(`object:${state.id}`).setData('objType', state.type);
    }
}
