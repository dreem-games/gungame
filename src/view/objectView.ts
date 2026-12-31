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
import { mulberry32 } from '../../shared/rng.ts';

import { ensureUpgradedBulletTextures, upgradedBulletTextureKey } from './bulletUpTexture.ts';
import { DEPTHS } from './depths.ts';
import { hashId } from './fxMath.ts';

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

// Отдельная текстура из того же HTMLImageElement с мипмапами для объектов; исходный level1 остаётся LINEAR.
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
    // Огненные лужи рисует FireFxManager отдельно (анимация языков), здесь только невидимый заполнитель схемы.
    fire: { texture: 'level1', frame: 'puddle1', alpha: 0, depth: DEPTHS.fireGlow }
};

// Статический бэкдроп выпекается один раз на две CanvasTexture (разрешение 0.5 под зум камеры 0.5), а в DisplayList
// лежат только 2 Image: иначе ~80 перекрывающихся TileSprite и ~290 Image душат программный рендер (SwiftShader в CI).
const GROUND_BAKE_KEY = 'arena-ground-baked';
const PERIMETER_BAKE_KEY = 'arena-perimeter-baked';
const BACKDROP_BAKE_SCALE = 0.5;

function bakeBackdropTexture(
    scene: Phaser.Scene,
    key: string,
    sizePx: number,
    paint: (ctx: CanvasRenderingContext2D) => void
): string {
    if (scene.textures.exists(key)) return key;
    const tex = scene.textures.createCanvas(key, sizePx, sizePx);
    if (!tex) throw new Error(`Failed to create canvas texture ${key}`);
    tex.context.imageSmoothingEnabled = true;
    tex.context.imageSmoothingQuality = 'high';
    paint(tex.context);
    tex.refresh();
    return key;
}

export function drawArenaBackdrop(scene: Phaser.Scene, worldSize: number): void {
    const half = worldSize / 2;
    const dG = DEPTHS.ground;
    if (scene.textures.exists(GROUND_BAKE_KEY) && scene.textures.exists(PERIMETER_BAKE_KEY)) {
        scene.add.image(half, half, GROUND_BAKE_KEY).setDisplaySize(worldSize, worldSize).setDepth(dG);
        scene.add
            .image(half, half, PERIMETER_BAKE_KEY)
            .setDisplaySize(worldSize, worldSize)
            .setDepth(DEPTHS.perimeterWall);
        return;
    }
    const k = worldSize / 6144;
    const rng = mulberry32(0x2e2026);
    const R = (lo: number, hi: number) => lo + rng() * (hi - lo);
    const P2 = Math.PI / 2;
    const P4 = Math.PI / 4;
    const dD = DEPTHS.groundDetail;
    const walls = borderWallShapes(worldSize);
    const sizePx = Math.max(1, Math.round(worldSize * BACKDROP_BAKE_SCALE));
    const atlas = scene.textures.get('level1');
    const atlasImg = atlas.getSourceImage();
    if (!(atlasImg instanceof HTMLImageElement)) throw new Error('level1 image required for arena backdrop');

    // Кадры земли нетримованные и неповёрнутые (проверено по level1.json): тинт = multiply + восстановление альфы.
    const tileCache = new Map<string, HTMLCanvasElement>();
    const frameCanvas = (f: string, tint?: number): HTMLCanvasElement => {
        const cacheKey = tint === undefined ? f : `${f}:${tint}`;
        const cached = tileCache.get(cacheKey);
        if (cached) return cached;
        const frame = atlas.get(f);
        const c = document.createElement('canvas');
        c.width = frame.cutWidth;
        c.height = frame.cutHeight;
        const cctx = c.getContext('2d');
        if (!cctx) throw new Error('2D canvas context unavailable');
        cctx.drawImage(atlasImg, frame.cutX, frame.cutY, frame.cutWidth, frame.cutHeight, 0, 0, c.width, c.height);
        if (tint !== undefined) {
            cctx.globalCompositeOperation = 'multiply';
            cctx.fillStyle = `#${tint.toString(16).padStart(6, '0')}`;
            cctx.fillRect(0, 0, c.width, c.height);
            cctx.globalCompositeOperation = 'destination-in';
            cctx.drawImage(atlasImg, frame.cutX, frame.cutY, frame.cutWidth, frame.cutHeight, 0, 0, c.width, c.height);
            cctx.globalCompositeOperation = 'source-over';
        }
        tileCache.set(cacheKey, c);
        return c;
    };

    type PaintCmd = { depth: number; draw: (ctx: CanvasRenderingContext2D) => void };
    const cmds: PaintCmd[] = [];

    // Тайловый слой в локальных осях прямоугольника (как TileSprite: UV (0,0) в левом верхнем углу, tileScale, поворот).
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
    ): { setTint(color: number): void } => {
        let tint: number | undefined;
        cmds.push({
            depth,
            draw: (ctx) => {
                ctx.save();
                ctx.translate(x, y);
                ctx.rotate(rot);
                ctx.beginPath();
                ctx.rect(-w / 2, -h / 2, w, h);
                ctx.clip();
                const pat = ctx.createPattern(frameCanvas(f, tint), 'repeat');
                if (pat) {
                    pat.setTransform(new DOMMatrix([sx, 0, 0, sy, -w / 2, -h / 2]));
                    ctx.fillStyle = pat;
                    ctx.fillRect(-w / 2, -h / 2, w, h);
                }
                ctx.restore();
            }
        });
        return {
            setTint(color: number): void {
                tint = color;
            }
        };
    };

    const pushSprite = (
        f: string,
        x: number,
        y: number,
        w: number,
        h: number,
        rot: number,
        alpha: number,
        flipX: boolean,
        depth: number,
        tint?: number
    ): void => {
        cmds.push({
            depth,
            draw: (ctx) => {
                ctx.save();
                ctx.translate(x, y);
                ctx.rotate(rot);
                if (flipX) ctx.scale(-1, 1);
                ctx.globalAlpha = alpha;
                ctx.drawImage(frameCanvas(f, tint), -w / 2, -h / 2, w, h);
                ctx.restore();
            }
        });
    };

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
        const flipX = rng() < 0.5;
        const fw = atlas.get(f).cutWidth;
        pushSprite(f, x, y, fw * s, fw * sy, rot, tr ? 0.86 : 0.94, flipX, dD, tr ? 0x9e9e9e : undefined);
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

    // Мягкие макро-пятна тона ground_wear на groundNoise (выше земли и декалей; Y земли остаётся 57–84 — не масло).
    const tints = [0x645d4e, 0x423d2f, 0x5c5942, 0x3e3b2d];
    for (let i = 0; i < 20; i++) {
        const wx = R(220 * k, worldSize - 220 * k),
            wy = R(220 * k, worldSize - 220 * k);
        const ws = R(3.4, 5.4),
            wrot = rng() * 6.28;
        pushSprite('ground_wear', wx, wy, 256 * ws, 256 * ws, wrot, 0.45, false, DEPTHS.groundNoise, tints[i % 4]);
    }

    // Внешние модульные блоки в угловых клиньях внешнего пояса: на groundDetail, ниже копоти, луж и стен периметра.
    for (const sx of [-1, 1])
        for (const sy of [-1, 1]) {
            for (const o of [-34, 0, 34])
                pushSprite(
                    'bunker',
                    half + sx * (2866 + o) * k,
                    half + sy * (2866 - o) * k,
                    46 * k,
                    46 * k,
                    P4,
                    1,
                    false,
                    dD
                );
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

    // Стабильная сортировка по depth сохраняет порядок наложения слоёв внутри одной текстуры.
    cmds.sort((a, b) => a.depth - b.depth);
    const runRange = (ctx: CanvasRenderingContext2D, lo: number, hi: number): void => {
        ctx.save();
        ctx.scale(BACKDROP_BAKE_SCALE, BACKDROP_BAKE_SCALE);
        for (const c of cmds) if (c.depth >= lo && c.depth <= hi) c.draw(ctx);
        ctx.restore();
    };
    const groundKey = bakeBackdropTexture(scene, GROUND_BAKE_KEY, sizePx, (ctx) =>
        runRange(ctx, -Infinity, DEPTHS.groundNoise)
    );
    const perimeterKey = bakeBackdropTexture(scene, PERIMETER_BAKE_KEY, sizePx, (ctx) =>
        runRange(ctx, DEPTHS.perimeterWall, Infinity)
    );
    scene.add.image(half, half, groundKey).setDisplaySize(worldSize, worldSize).setDepth(dG);
    scene.add.image(half, half, perimeterKey).setDisplaySize(worldSize, worldSize).setDepth(DEPTHS.perimeterWall);
}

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
        // t <= 1e-4 — укрытие уже под точкой старта (например ящик под дулом): не замираем, идём к следующему.
        if (t !== null && t > 1e-4 && t < bestT) bestT = t;
    }
    return bestT;
}

// Между 30 Гц снимками пуля не залетает в ящик/стену и не исчезает за ним: ждёт removedObjects у грани, синхронно со звуком impact.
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
            // type: 'fire' рисуется FireFxManager и никогда не попадает в views/DisplayList как объект.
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
