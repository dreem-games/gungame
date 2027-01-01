import type Phaser from 'phaser';

import { borderWallShapes } from '../../shared/geometry.ts';
import { mulberry32 } from '../../shared/rng.ts';

import { DEPTHS } from './depths.ts';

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
