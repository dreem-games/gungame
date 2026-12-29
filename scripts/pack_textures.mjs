#!/usr/bin/env node
// Локальная упаковка атласа level1 из PNG-исходников tools/art-src/ в WebP + libGDX .atlas + Phaser .json.
// Режим --check и экспортируемые функции — чистый Node без внешних процессов и записи.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const defaultRootDir = fileURLToPath(new URL('..', import.meta.url));

export const ATLAS_WIDTH = 2048;
export const ATLAS_HEIGHT = 2048;
export const ATLAS_GAP = 6;
export const ATLAS_PAD = 4;
const EXTRUDE_PX = 3;

/**
 * @typedef {object} FrameSpec
 * @property {string} name
 * @property {number} width
 * @property {number} height
 * @property {string} srcFile
 */

/**
 * @typedef {object} PlacedFrame
 * @property {string} name
 * @property {number} x
 * @property {number} y
 * @property {number} width
 * @property {number} height
 */

// Append-only: новые кадры только дописываются в конец массива, порядок и размеры прежних не меняются.
/** @type {FrameSpec[]} */
export const FRAMES = [
    { name: 'barrel', width: 256, height: 256, srcFile: 'tools/art-src/barrel.png' },
    { name: 'box', width: 256, height: 256, srcFile: 'tools/art-src/box.png' },
    { name: 'grass', width: 256, height: 256, srcFile: 'tools/art-src/grass.png' },
    { name: 'wall', width: 256, height: 256, srcFile: 'tools/art-src/wall.png' },
    { name: 'oilTank', width: 256, height: 256, srcFile: 'tools/art-src/oilTank.png' },
    { name: 'bunker', width: 256, height: 256, srcFile: 'tools/art-src/bunker.png' },
    { name: 'thinWall', width: 128, height: 128, srcFile: 'tools/art-src/thinWall.png' },
    { name: 'scorch', width: 512, height: 512, srcFile: 'tools/art-src/scorch.png' },
    { name: 'ground_dirt', width: 512, height: 512, srcFile: 'tools/art-src/ground_dirt.png' },
    { name: 'ground_concrete', width: 512, height: 512, srcFile: 'tools/art-src/ground_concrete.png' },
    { name: 'ground_grass_dark', width: 512, height: 512, srcFile: 'tools/art-src/ground_grass_dark.png' },
    { name: 'ground_asphalt', width: 512, height: 512, srcFile: 'tools/art-src/ground_asphalt.png' },
    { name: 'decal_crack', width: 256, height: 256, srcFile: 'tools/art-src/decal_crack.png' },
    { name: 'decal_rubble', width: 256, height: 256, srcFile: 'tools/art-src/decal_rubble.png' },
    { name: 'decal_tracks', width: 256, height: 256, srcFile: 'tools/art-src/decal_tracks.png' },
    { name: 'wall_hazard', width: 256, height: 256, srcFile: 'tools/art-src/wall_hazard.png' },
    { name: 'glow', width: 256, height: 256, srcFile: 'tools/art-src/glow.png' },
    { name: 'ring', width: 256, height: 256, srcFile: 'tools/art-src/ring.png' },
    { name: 'smoke', width: 128, height: 128, srcFile: 'tools/art-src/smoke.png' },
    { name: 'spark', width: 64, height: 64, srcFile: 'tools/art-src/spark.png' },
    { name: 'shard', width: 32, height: 32, srcFile: 'tools/art-src/shard.png' },
    { name: 'shell', width: 32, height: 32, srcFile: 'tools/art-src/shell.png' },
    { name: 'drop', width: 32, height: 32, srcFile: 'tools/art-src/drop.png' },
    { name: 'splat1', width: 256, height: 256, srcFile: 'tools/art-src/splat1.png' },
    { name: 'splat2', width: 256, height: 256, srcFile: 'tools/art-src/splat2.png' },
    { name: 'splat3', width: 256, height: 256, srcFile: 'tools/art-src/splat3.png' },
    { name: 'puddle1', width: 512, height: 512, srcFile: 'tools/art-src/puddle1.png' },
    { name: 'puddle2', width: 512, height: 512, srcFile: 'tools/art-src/puddle2.png' },
    { name: 'puddle3', width: 512, height: 512, srcFile: 'tools/art-src/puddle3.png' },
    { name: 'ground_wear', width: 256, height: 256, srcFile: 'tools/art-src/ground_wear.png' },
    { name: 'ground_verge', width: 256, height: 256, srcFile: 'tools/art-src/ground_verge.png' },
    { name: 'barrel_b', width: 224, height: 224, srcFile: 'tools/art-src/barrel_b.png' },
    { name: 'barrel_c', width: 224, height: 224, srcFile: 'tools/art-src/barrel_c.png' },
    { name: 'box_b', width: 224, height: 224, srcFile: 'tools/art-src/box_b.png' },
    { name: 'box_c', width: 224, height: 224, srcFile: 'tools/art-src/box_c.png' },
    { name: 'boss', width: 310, height: 224, srcFile: 'tools/art-src/boss.png' },
    { name: 'upgrade_station', width: 352, height: 220, srcFile: 'tools/art-src/upgrade_station.png' },
    { name: 'boss_damaged', width: 310, height: 224, srcFile: 'tools/art-src/boss_damaged.png' },
    { name: 'blood_pierce_player', width: 288, height: 195, srcFile: 'tools/art-src/blood_pierce_player.png' },
    { name: 'blood_pierce_zombie', width: 288, height: 179, srcFile: 'tools/art-src/blood_pierce_zombie.png' },
    { name: 'blood_pool_1', width: 208, height: 157, srcFile: 'tools/art-src/blood_pool_1.png' },
    { name: 'blood_pool_2', width: 208, height: 161, srcFile: 'tools/art-src/blood_pool_2.png' },
    { name: 'blood_drop_1', width: 96, height: 90, srcFile: 'tools/art-src/blood_drop_1.png' },
    { name: 'blood_drop_2', width: 96, height: 87, srcFile: 'tools/art-src/blood_drop_2.png' }
];

/**
 * Детерминированная bottom-left раскладка строго в порядке массива frames (без сортировки по размеру):
 * позиция кадра зависит только от предшествующих кадров, поэтому дописывание в конец не сдвигает прежние xy.
 * @param {FrameSpec[]} frames
 * @returns {PlacedFrame[]}
 */
export function computeAtlasLayout(frames) {
    if (!Array.isArray(frames)) throw new Error('frames должен быть массивом');
    const seenNames = new Set();
    for (const f of frames) {
        if (!f || typeof f.name !== 'string' || !f.name || f.name.includes(':') || /\s/.test(f.name)) {
            throw new Error(`Некорректное имя кадра: ${String(f?.name)}`);
        }
        if (seenNames.has(f.name)) throw new Error(`Повторное имя кадра: ${f.name}`);
        seenNames.add(f.name);
        if (!Number.isInteger(f.width) || !Number.isInteger(f.height) || f.width < 1 || f.height < 1) {
            throw new Error(`Некорректный размер кадра ${f.name}: ${f.width}x${f.height}`);
        }
        if (f.width + 2 * ATLAS_PAD > ATLAS_WIDTH || f.height + 2 * ATLAS_PAD > ATLAS_HEIGHT) {
            throw new Error(`Кадр ${f.name} больше страницы ${ATLAS_WIDTH}x${ATLAS_HEIGHT}`);
        }
    }

    /** @type {PlacedFrame[]} */
    const placed = [];
    for (const f of frames) {
        const xs = new Set([ATLAS_PAD]);
        const ys = new Set([ATLAS_PAD]);
        for (const p of placed) {
            xs.add(p.x + p.width + ATLAS_GAP);
            ys.add(p.y + p.height + ATLAS_GAP);
        }
        const xList = [...xs].toSorted((a, b) => a - b);
        const yList = [...ys].toSorted((a, b) => a - b);
        let found = null;
        for (const y of yList) {
            if (y + f.height > ATLAS_HEIGHT - ATLAS_PAD) continue;
            for (const x of xList) {
                if (x + f.width > ATLAS_WIDTH - ATLAS_PAD) continue;
                const overlaps = placed.some(
                    (p) =>
                        x < p.x + p.width + ATLAS_GAP &&
                        x + f.width + ATLAS_GAP > p.x &&
                        y < p.y + p.height + ATLAS_GAP &&
                        y + f.height + ATLAS_GAP > p.y
                );
                if (!overlaps) {
                    found = { name: f.name, x, y, width: f.width, height: f.height };
                    break;
                }
            }
            if (found) break;
        }
        if (!found) throw new Error(`Кадр ${f.name} (${f.width}x${f.height}) не помещается на страницу атласа`);
        placed.push(found);
    }
    return placed;
}

/**
 * Текст libGDX .atlas для страницы level1.webp (LF, финальный LF, без начальной пустой строки).
 * @param {PlacedFrame[]} layout
 * @param {number} [pageWidth]
 * @param {number} [pageHeight]
 * @returns {string}
 */
export function buildLevel1AtlasText(layout, pageWidth = ATLAS_WIDTH, pageHeight = ATLAS_HEIGHT) {
    const lines = [
        'level1.webp',
        `size: ${pageWidth}, ${pageHeight}`,
        'format: RGBA8888',
        'filter: Nearest, Nearest',
        'repeat: none'
    ];
    for (const f of layout) {
        lines.push(
            f.name,
            '  rotate: false',
            `  xy: ${f.x}, ${f.y}`,
            `  size: ${f.width}, ${f.height}`,
            `  orig: ${f.width}, ${f.height}`,
            '  offset: 0, 0',
            '  index: -1'
        );
    }
    return `${lines.join('\n')}\n`;
}

const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/**
 * Размеры PNG из заголовка IHDR без декодирования пикселей.
 * @param {Buffer} buf
 * @returns {{ width: number, height: number }}
 */
export function readPngSize(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 24) throw new Error('PNG буфер слишком короткий');
    if (!buf.subarray(0, 8).equals(PNG_SIGNATURE)) throw new Error('Неверная сигнатура PNG');
    if (buf.readUInt32BE(8) !== 13 || buf.toString('ascii', 12, 16) !== 'IHDR') {
        throw new Error('Первый chunk PNG не является IHDR длины 13');
    }
    const width = buf.readUInt32BE(16);
    const height = buf.readUInt32BE(20);
    if (width < 1 || height < 1) throw new Error(`Некорректные размеры PNG: ${width}x${height}`);
    return { width, height };
}

/**
 * Размеры WebP из заголовка RIFF и первого chunk (VP8X / VP8 / VP8L) без декодирования пикселей.
 * @param {Buffer} buf
 * @returns {{ width: number, height: number }}
 */
export function webpSize(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 20) throw new Error('WebP буфер слишком короткий');
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') {
        throw new Error('Неверная сигнатура RIFF/WEBP');
    }
    const riffEnd = buf.readUInt32LE(4) + 8;
    if (riffEnd > buf.length) throw new Error('Усечённый RIFF-контейнер WebP');

    const fourcc = buf.toString('ascii', 12, 16);
    const chunkSize = buf.readUInt32LE(16);
    if (20 + chunkSize > buf.length) throw new Error(`Усечённый chunk ${fourcc} в WebP`);

    if (fourcc === 'VP8X') {
        if (chunkSize < 10 || buf.length < 30) throw new Error('Усечённый заголовок VP8X');
        return { width: 1 + buf.readUIntLE(24, 3), height: 1 + buf.readUIntLE(27, 3) };
    }
    if (fourcc === 'VP8 ') {
        if (chunkSize < 10 || buf.length < 30) throw new Error('Усечённый заголовок VP8');
        if (buf[23] !== 0x9d || buf[24] !== 0x01 || buf[25] !== 0x2a) {
            throw new Error('Неверная сигнатура VP8 key frame');
        }
        return { width: buf.readUInt16LE(26) & 0x3fff, height: buf.readUInt16LE(28) & 0x3fff };
    }
    if (fourcc === 'VP8L') {
        if (chunkSize < 5 || buf.length < 25) throw new Error('Усечённый заголовок VP8L');
        if (buf[20] !== 0x2f) throw new Error('Неверная сигнатура VP8L');
        const bits = buf.readUInt32LE(21);
        return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    throw new Error(`Неизвестный chunk WebP: ${fourcc}`);
}

/**
 * Чистый расчёт ожидаемого текста level1.atlas по IHDR заголовкам PNG исходников (без внешних процессов).
 * @param {string} [rootDir]
 * @param {FrameSpec[]} [frames]
 * @returns {string}
 */
export function expectedLevel1AtlasText(rootDir = defaultRootDir, frames = FRAMES) {
    for (const spec of frames) {
        const size = readPngSize(fs.readFileSync(path.join(rootDir, spec.srcFile)));
        if (size.width !== spec.width || size.height !== spec.height) {
            throw new Error(
                `Размер PNG ${spec.srcFile} (${size.width}x${size.height}) не совпадает со спекой ${spec.width}x${spec.height}`
            );
        }
    }
    return buildLevel1AtlasText(computeAtlasLayout(frames));
}

/**
 * Чистая проверка --check: committed .atlas равен расчёту из IHDR, а size в .atlas равен размерам WebP. Ничего не пишет.
 * @param {string} [rootDir]
 * @returns {{ ok: boolean, errors: string[] }}
 */
export function checkPackedLevel1(rootDir = defaultRootDir) {
    const errors = [];
    let expectedText = '';
    try {
        expectedText = expectedLevel1AtlasText(rootDir);
    } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
    }

    const atlasPath = path.join(rootDir, 'tools/atlases/texture/level1.atlas');
    const webpPath = path.join(rootDir, 'public/assets/texture/level1.webp');
    const committed = fs.existsSync(atlasPath) ? fs.readFileSync(atlasPath, 'utf8') : null;
    if (committed === null) errors.push('Не найден tools/atlases/texture/level1.atlas');
    else if (expectedText && committed !== expectedText) {
        errors.push('tools/atlases/texture/level1.atlas не совпадает с раскладкой по tools/art-src/*.png');
    }

    const sizeLine = committed ? committed.split('\n').find((line) => line.trimStart().startsWith('size:')) : undefined;
    const sizeMatch = sizeLine ? /^\s*size:\s*(\d+),\s*(\d+)\s*$/.exec(sizeLine) : null;
    if (!sizeMatch) {
        errors.push('В level1.atlas нет корректной строки size: W, H');
    } else if (fs.existsSync(webpPath)) {
        try {
            const webp = webpSize(fs.readFileSync(webpPath));
            if (webp.width !== Number(sizeMatch[1]) || webp.height !== Number(sizeMatch[2])) {
                errors.push(
                    `size в level1.atlas (${sizeMatch[1]}, ${sizeMatch[2]}) != размеру WebP (${webp.width}, ${webp.height})`
                );
            }
        } catch (err) {
            errors.push(err instanceof Error ? err.message : String(err));
        }
    } else {
        errors.push('Не найден public/assets/texture/level1.webp');
    }

    return { ok: errors.length === 0, errors };
}

/**
 * Копирует RGBA кадра на страницу с 3 px протяжкой краёв в зазор GAP=6 (периодически для ground и по X для wall_hazard).
 * Зазор 6 = 3 + 3, поэтому протянутые прямоугольники соседей соприкасаются границей и никогда не перекрываются.
 */
function blitWithExtrude(page, src, placed) {
    const { x, y, width: w, height: h, name } = placed;
    const wrapX = name.startsWith('ground_') || name === 'wall_hazard';
    const wrapY = name.startsWith('ground_');
    for (let dy = -EXTRUDE_PX; dy < h + EXTRUDE_PX; dy++) {
        const sy = wrapY ? ((dy % h) + h) % h : Math.min(h - 1, Math.max(0, dy));
        const py = y + dy;
        for (let dx = -EXTRUDE_PX; dx < w + EXTRUDE_PX; dx++) {
            const sx = wrapX ? ((dx % w) + w) % w : Math.min(w - 1, Math.max(0, dx));
            const sOff = (sy * w + sx) * 4;
            const dOff = (py * ATLAS_WIDTH + (x + dx)) * 4;
            page[dOff] = src[sOff];
            page[dOff + 1] = src[sOff + 1];
            page[dOff + 2] = src[sOff + 2];
            page[dOff + 3] = src[sOff + 3];
        }
    }
}

/**
 * Локальный режим записи: монтаж RGBA 2048x2048 → PNG (convert) → lossy WebP (cwebp) → .atlas → level1.json.
 * @param {string} [rootDir]
 * @param {{ quality?: number }} [options]
 */
export async function packLevel1(rootDir = defaultRootDir, options = {}) {
    // q=95 -sharp_yuv — высокое качество по явному выбору владельца (lossy при lossless-альфе -alpha_q 100).
    const quality = options.quality ?? 95;
    const layout = computeAtlasLayout(FRAMES);
    const page = Buffer.alloc(ATLAS_WIDTH * ATLAS_HEIGHT * 4, 0);
    const decoded = [];

    for (let i = 0; i < FRAMES.length; i++) {
        const spec = FRAMES[i];
        const pngPath = path.join(rootDir, spec.srcFile);
        const ihdr = readPngSize(fs.readFileSync(pngPath));
        if (ihdr.width !== spec.width || ihdr.height !== spec.height) {
            throw new Error(
                `Размер ${spec.srcFile} (${ihdr.width}x${ihdr.height}) != спеке (${spec.width}x${spec.height})`
            );
        }
        const res = spawnSync('convert', [pngPath, '-alpha', 'on', '-depth', '8', 'rgba:-'], {
            maxBuffer: 64 * 1024 * 1024
        });
        if (res.error || res.status !== 0) {
            throw new Error(
                `convert не смог декодировать ${spec.srcFile}: ${res.error?.message ?? res.stderr?.toString()}`
            );
        }
        const rgba = res.stdout;
        if (!Buffer.isBuffer(rgba) || rgba.length !== spec.width * spec.height * 4) {
            throw new Error(`Неожиданный размер RGBA для ${spec.srcFile}: ${rgba?.length}`);
        }
        decoded.push(rgba);
    }

    for (let i = 0; i < layout.length; i++) blitWithExtrude(page, decoded[i], layout[i]);
    const atlasText = buildLevel1AtlasText(layout);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-level1-'));
    try {
        const rgbaPath = path.join(tmpDir, 'page.rgba');
        const pngPath = path.join(tmpDir, 'page.png');
        const webpPath = path.join(tmpDir, 'level1.webp');
        fs.writeFileSync(rgbaPath, page);

        const toPng = spawnSync(
            'convert',
            ['-size', `${ATLAS_WIDTH}x${ATLAS_HEIGHT}`, '-depth', '8', `rgba:${rgbaPath}`, `PNG32:${pngPath}`],
            {
                encoding: 'utf8'
            }
        );
        if (toPng.error || toPng.status !== 0) {
            throw new Error(`convert страницы в PNG завершился с ошибкой: ${toPng.error?.message ?? toPng.stderr}`);
        }
        const pagePngSize = readPngSize(fs.readFileSync(pngPath));
        if (pagePngSize.width !== ATLAS_WIDTH || pagePngSize.height !== ATLAS_HEIGHT) {
            throw new Error(`PNG страницы имеет размер ${pagePngSize.width}x${pagePngSize.height}`);
        }

        const toWebp = spawnSync(
            'cwebp',
            ['-q', String(quality), '-m', '6', '-sharp_yuv', '-alpha_q', '100', '-exact', pngPath, '-o', webpPath],
            { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
        );
        if (toWebp.error || toWebp.status !== 0) {
            throw new Error(`cwebp завершился с ошибкой (status=${String(toWebp.status)}): ${toWebp.stderr}`);
        }
        const webpBuf = fs.readFileSync(webpPath);
        const webpDims = webpSize(webpBuf);
        if (webpDims.width !== ATLAS_WIDTH || webpDims.height !== ATLAS_HEIGHT) {
            throw new Error(`WebP страницы имеет размер ${webpDims.width}x${webpDims.height}`);
        }

        fs.writeFileSync(path.join(rootDir, 'public/assets/texture/level1.webp'), webpBuf);
        fs.writeFileSync(path.join(rootDir, 'tools/atlases/texture/level1.atlas'), atlasText, 'utf8');

        const convertMod = await import('./convert_atlas.js');
        const generateAtlases = convertMod.generateAtlases ?? convertMod.default?.generateAtlases;
        if (typeof generateAtlases !== 'function') throw new Error('convert_atlas.js не экспортирует generateAtlases');
        generateAtlases({ rootDir, only: ['level1'] });

        const check = checkPackedLevel1(rootDir);
        if (!check.ok) throw new Error(`Проверка после упаковки не прошла: ${check.errors.join('; ')}`);
        return { webpBytes: webpBuf.length, frameCount: FRAMES.length, quality };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    const args = process.argv.slice(2);
    try {
        if (args.length === 0) {
            const result = await packLevel1();
            console.log(
                `Packed level1: ${result.frameCount} frames, WebP ${result.webpBytes} B (cwebp -q ${result.quality}), level1.atlas и level1.json обновлены.`
            );
        } else if (args.length === 1 && args[0] === '--check') {
            const result = checkPackedLevel1();
            if (!result.ok) {
                console.error(`pack:textures --check не прошёл:\n${result.errors.join('\n')}`);
                process.exitCode = 1;
            } else {
                console.log('level1.atlas и размер level1.webp совпадают с исходниками tools/art-src.');
            }
        } else {
            console.error('Использование: node scripts/pack_textures.mjs [--check]');
            process.exitCode = 1;
        }
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    }
}
