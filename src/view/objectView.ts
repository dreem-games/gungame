import Phaser from 'phaser';

import {
    BARREL_RADIUS,
    BOX_SIZE,
    BUNKER_SIZE,
    OIL_TANK_RADIUS,
    SCORCH_RADIUS,
    THIN_WALL_SEGMENT_SIZE
} from '../../shared/constants.ts';
import { borderWallShapes } from '../../shared/geometry.ts';
import type { ObjectState } from '../../shared/protocol.ts';
import { mulberry32 } from '../../shared/rng.ts';

import { DEPTHS } from './depths.ts';
import { hashId } from './fxMath.ts';

export const PROJECTILE_EXTRAPOLATION_MAX_MS = 66;

const SKINS: Partial<Record<ObjectState['type'], readonly string[]>> = {
    box: ['box', 'box_b', 'box_c'],
    barrel: ['barrel', 'barrel_b', 'barrel_c']
};

const PUDDLE_FRAMES = ['puddle1', 'puddle2', 'puddle3'];

const OBJECTS_MIP_TEXTURE_KEY = 'level1-objects';
const MIP_OBJECT_TYPES: ReadonlySet<ObjectState['type']> = new Set(['box', 'barrel', 'bunker', 'thinWall', 'oilTank']);

// Отдельная текстура из того же HTMLImageElement с мипмапами для объектов; исходный level1 остаётся LINEAR без швов у TileSprite.
function ensureObjectsMipTexture(scene: Phaser.Scene): string {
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
    tint?: number;
    alpha?: number;
};

export const OBJECT_VIEW: Record<ObjectState['type'], ObjectViewSpec> = {
    box: { texture: 'level1', frame: 'box', displaySize: BOX_SIZE, depth: DEPTHS.worldObject },
    bunker: { texture: 'level1', frame: 'bunker', displaySize: BUNKER_SIZE, depth: DEPTHS.worldObject },
    barrel: {
        texture: 'level1',
        frame: 'barrel',
        displaySize: BARREL_RADIUS * 2,
        depth: DEPTHS.worldObject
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
    oilPuddle: { texture: 'level1', frame: 'puddle1', alpha: 1, depth: DEPTHS.oilPuddle },
    scorch: { texture: 'level1', frame: 'scorch', displaySize: SCORCH_RADIUS * 2, depth: DEPTHS.scorch }
};

export function drawArenaBackdrop(scene: Phaser.Scene, worldSize: number): void {
    const half = worldSize / 2;
    const k = worldSize / 6144;
    const rng = mulberry32(0x2e2026);
    const R = (lo: number, hi: number) => lo + rng() * (hi - lo);
    const P2 = Math.PI / 2;
    const P4 = Math.PI / 4;
    const dG = DEPTHS.ground;
    const dD = DEPTHS.groundDetail;
    const walls = borderWallShapes(worldSize);

    // Единая фабрика TileSprite для земли, кромок, плит, отмосток и стен (NORMAL blend — дефолт Phaser, body == null).
    const ts = (
        x: number,
        y: number,
        w: number,
        h: number,
        f: string,
        sx: number,
        sy = sx,
        rot = 0,
        depth: number = dG
    ) => scene.add.tileSprite(x, y, w, h, 'level1', f).setTileScale(sx, sy).setRotation(rot).setDepth(depth);

    const pts: number[] = [];
    // Сухие декали на DEPTHS.groundDetail (ниже scorch 0.3 и oilPuddle 0.7): радиус круга + 18 px от внутренних граней стен.
    const dec = (f: string, x: number, y: number, s: number, rot = rng() * 6.28): void => {
        const tr = f === 'decal_tracks';
        const sy = tr ? s * 0.62 : s;
        const rad = 128 * (s + sy) * 0.8 + 18;
        for (const b of walls) {
            if (
                (x - b.x) * (half - b.x) + (y - b.y) * (half - b.y) <
                (rad + 64) * (Math.hypot(half - b.x, half - b.y) || 1)
            )
                return;
        }
        for (let i = 0; i < pts.length; i += 2) if (Math.hypot(pts[i] - x, pts[i + 1] - y) < 108) return;
        const m = scene.add
            .image(x, y, 'level1', f)
            .setScale(s, sy)
            .setRotation(rot)
            .setAlpha(tr ? 0.86 : 0.94)
            .setDepth(dD);
        if (tr) m.setTint(0x9e9e9e);
        if (rng() < 0.5) m.setFlipX(true);
        pts.push(x, y);
    };

    // 1. Базовая бесшовная тёмная олива-трава и грунтовые районы спавнов с мягкими кромками ground_verge.
    ts(half, half, worldSize + 512, worldSize + 512, 'ground_grass_dark', 1.05);
    const vh = 270 * k;
    for (const sx of [-1, 1]) {
        const specs: Array<[number, number, number, number]> = [
            [half + sx * 1922 * k, half - 1892 * k, 1350 * k, 1060 * k],
            [half + sx * 1922 * k, half + 1892 * k, 1350 * k, 1060 * k],
            [half, half + sx * 1652 * k, 1180 * k, 880 * k]
        ];
        for (const [x, y, w, h] of specs) {
            ts(x, y, w, h, 'ground_dirt', 0.85);
            ts(x - w / 2, y, h + vh * 0.36, vh, 'ground_verge', 0.85, vh / 256, P2);
            ts(x + w / 2, y, h + vh * 0.36, vh, 'ground_verge', 0.85, vh / 256, P2);
            ts(x, y - h / 2, w + vh * 0.36, vh, 'ground_verge', 0.85, vh / 256, 0);
            ts(x, y + h / 2, w + vh * 0.36, vh, 'ground_verge', 0.85, vh / 256, 0);
        }
    }

    // 2. Грунтовые плечи и мягкие кромки плеч; подъездной асфальт ложится под плиту oilTank.
    const span = 2 * (half - 490 * k);
    for (const [w, h] of [
        [span, 500 * k],
        [500 * k, span]
    ] as const) {
        ts(half, half, w, h, 'ground_dirt', 0.85);
    }
    ts(1680 * k, 3500 * k, 420 * k, 920 * k, 'ground_dirt', 0.85);
    for (const s of [-1, 1]) {
        ts(half, half + s * 240 * k, span, 260 * k, 'ground_verge', 0.85, (260 * k) / 256, 0);
        ts(half + s * 240 * k, half, span, 260 * k, 'ground_verge', 0.85, (260 * k) / 256, P2);
        ts(1680 * k + s * 205 * k, 3500 * k, 880 * k, 230 * k, 'ground_verge', 0.85, (230 * k) / 256, P2);
    }
    ts(1680 * k, 3500 * k, 300 * k, 920 * k, 'ground_asphalt', 0.9);

    // 3. Бетонные плиточные площадки POI под танком и бункерами (плиты с швами 11 px, не заходят на магистрали).
    const pads: Array<[number, number, number, number, number, number]> = [
        [1680 * k, 3950 * k, 660 * k, 660 * k, 2, 2]
    ];
    for (const sx of [-1, 1])
        for (const sy of [-1, 1]) pads.push([half + sx * 726 * k, half + sy * 1322 * k, 1020 * k, 380 * k, 3, 1]);
    for (const [x, y, w, h, nx, ny] of pads) {
        ts(x, y, w, h, 'ground_concrete', 1.8).setTint(0x8f8f8f);
        const sw = (w - (nx - 1) * 11) / nx;
        const sh = (h - (ny - 1) * 11) / ny;
        for (let i = 0; i < nx; i++) {
            for (let j = 0; j < ny; j++) {
                ts(
                    x - w / 2 + sw / 2 + i * (sw + 11),
                    y - h / 2 + sh / 2 + j * (sh + 11),
                    sw,
                    sh,
                    'ground_concrete',
                    1.8
                ).setTint(0xe2e2e2);
            }
        }
        for (let n = 0; n < 3; n++) dec('decal_crack', x + R(-w * 0.36, w * 0.36), y + R(-h * 0.36, h * 0.36), 1.45);
    }

    // Непрерывные главные асфальтовые магистрали поверх грунтовых плеч: дорога единой ширины 380 px.
    ts(half, half, span, 380 * k, 'ground_asphalt', 0.9);
    ts(half, half, 380 * k, span, 'ground_asphalt', 0.9);

    // 4. Внешний индустриальный пояс: 8 тёмных асфальтовых отмосток до краёв [0..6144] (уходят под непрозрачные стены).
    for (const b of walls) {
        const w = 2 * Math.max(b.halfW, b.halfH),
            h = 2 * Math.min(b.halfW, b.halfH),
            cut = b.angle !== 0;
        const d0 = -h / 2 + 28,
            d1 = cut ? 470 : 360,
            m = (d0 + d1) / 2;
        const rot = Math.atan2(half - b.x, b.y - half);
        ts(
            b.x - m * Math.sin(rot),
            b.y + m * Math.cos(rot),
            cut ? 880 * k : w,
            d1 - d0,
            'ground_asphalt',
            0.9,
            0.9,
            rot
        ).setTint(0xd4d4d4);
    }

    // Мягкие макро-пятна тона ground_wear на groundNoise (выше земли, ниже декалей; Y земли остаётся 57–84 — не масло).
    const tints = [0x645d4e, 0x423d2f, 0x5c5942, 0x3e3b2d];
    for (let i = 0; i < 20; i++) {
        scene.add
            .image(R(220 * k, worldSize - 220 * k), R(220 * k, worldSize - 220 * k), 'level1', 'ground_wear')
            .setScale(R(3.4, 5.4))
            .setRotation(rng() * 6.28)
            .setTint(tints[i % 4])
            .setAlpha(0.45)
            .setDepth(DEPTHS.groundNoise);
    }

    // Внешние модульные блоки в угловых клиньях внешнего пояса: на groundDetail, ниже копоти, луж и стен периметра.
    for (const sx of [-1, 1])
        for (const sy of [-1, 1]) {
            for (const o of [-34, 0, 34])
                scene.add
                    .image(half + sx * (2866 + o) * k, half + sy * (2866 - o) * k, 'level1', 'bunker')
                    .setDisplaySize(46 * k, 46 * k)
                    .setRotation(P4)
                    .setDepth(DEPTHS.groundDetail);
        }

    // Следы шин на магистралях и разреженный детерминированный рассып сухих декалей (≥ 108 px между центрами).
    for (let i = 0; i < 24; i++) {
        const a = R(560 * k, worldSize - 560 * k),
            b = half + R(-105, 105) * k;
        dec('decal_tracks', i % 2 ? b : a, i % 2 ? a : b, 1.9, (i % 2 ? P2 : 0) + R(-0.05, 0.05));
    }
    const sFrames = ['decal_crack', 'decal_rubble', 'decal_crack', 'decal_rubble', 'decal_tracks'];
    for (let i = 0; i < 290; i++) {
        const k5 = i % 5;
        dec(sFrames[k5], R(170, worldSize - 170), R(170, worldSize - 170), [1.5, 0.85, 1.5, 0.85, 1.9][k5]);
    }

    // 5. Периметр строго по borderWallShapes: сначала срезы, затем базовые поверх стыков; hazard вверху кадра к центру.
    for (const pass of [1, 0])
        for (const b of walls) {
            if ((b.angle === 0 ? 0 : 1) !== pass) continue;
            ts(
                b.x,
                b.y,
                2 * Math.max(b.halfW, b.halfH),
                2 * Math.min(b.halfW, b.halfH),
                'wall_hazard',
                0.5,
                0.5,
                Math.atan2(half - b.x, b.y - half),
                DEPTHS.perimeterWall
            );
        }
}

export type ObjectViewObject = Phaser.GameObjects.Image;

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
        const texture = MIP_OBJECT_TYPES.has(state.type) ? ensureObjectsMipTexture(this.scene) : spec.texture;
        const view = this.scene.add.image(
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
        } else if (spec.displaySize !== undefined && state.type !== 'scorch') {
            view.setDisplaySize(spec.displaySize, spec.displaySize);
        }
        if (spec.tint !== undefined) view.setTint(spec.tint);
        if (spec.alpha !== undefined) view.setAlpha(spec.alpha);
        return view.setDepth(spec.depth).setName(`object:${state.id}`).setData('objType', state.type);
    }
}
