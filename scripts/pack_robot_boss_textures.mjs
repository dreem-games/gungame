#!/usr/bin/env node
// Упаковка 8 слоёв робот-босса из tools/robot-boss-src/ (уже обрезанных/уменьшенных PNG и процедурной ноги) в WebP с альфой.
// Профиль cwebp: -q 90 -m 6 -sharp_yuv -alpha_q 100 -exact. 1 WebP px = 1 мировой px (sourceScale = 0.18, scale слоёв в Phaser = 1).
// Ручной prepare_robot_boss_sources.mjs здесь НЕ импортируется: pack и --check работают только с tools/robot-boss-src и public/assets.
// --check полностью pure JS (без convert/cwebp/ffmpeg и записи на диск).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { readPngSize, webpSize } from './pack_textures.mjs';
import { webpHasAlpha } from './pack_zombie_boss_textures.mjs';

const defaultRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR_REL = 'tools/robot-boss-src';
const MANIFEST_REL = `${SRC_DIR_REL}/manifest.json`;
const CANVAS_SIZE = 2048;
const SOURCE_SCALE = 0.18;
const BODY_ORIGIN_CANVAS = [613.5, 1020.5];

const torsoCrop = [72, 552, 882, 944];
const headCrop = [285, 740, 568, 568];
const armLCrop = [366, 354, 1544, 390];
const armRCrop = [367, 1274, 1544, 421];

function croppedSpec(name, sourceName, crop, pivot, bytes, extra = {}) {
    const [x, y, w, h] = crop;
    const key = `robot-boss-${name}`;
    return {
        key,
        png: `${name}.png`,
        source: `tmp/robot_boss/${sourceName}`,
        sourceCrop: [...crop],
        pivot: [...pivot],
        pivotLocal: {
            x: (pivot[0] - BODY_ORIGIN_CANVAS[0]) * SOURCE_SCALE,
            y: (pivot[1] - BODY_ORIGIN_CANVAS[1]) * SOURCE_SCALE
        },
        width: Math.round(w * SOURCE_SCALE),
        height: Math.round(h * SOURCE_SCALE),
        bytes,
        originX: (pivot[0] - x) / w,
        originY: (pivot[1] - y) / h,
        displayWidth: Math.round(w * SOURCE_SCALE),
        displayHeight: Math.round(h * SOURCE_SCALE),
        srcFile: `${SRC_DIR_REL}/${name}.png`,
        outFile: `public/assets/texture/${key}.webp`,
        ...extra
    };
}

export const ROBOT_BOSS_TEXTURE_SPECS = [
    croppedSpec('torso-ok', 'body_ok.png', torsoCrop, [613.5, 1020.5], 9904),
    croppedSpec('torso-dmg', 'body_damaged.png', torsoCrop, [613.5, 1020.5], 10326),
    croppedSpec('head', 'head.png', headCrop, [569, 1024.5], 4832),
    croppedSpec('arm-l-ok', 'l_arm_or.png', armLCrop, [536, 562.5], 6312),
    croppedSpec('arm-l-dmg', 'l_arm_damaged.png', armLCrop, [536, 562.5], 6906),
    croppedSpec('arm-r-ok', 'r_arm_ok.png', armRCrop, [536, 1478.5], 6726),
    croppedSpec('arm-r-dmg', 'r_arm_damaged.png', armRCrop, [536, 1478.5], 6714),
    {
        key: 'robot-boss-leg',
        png: 'leg.png',
        procedural: true,
        pivot: [16, 36],
        footLength: 88,
        width: 128,
        height: 72,
        bytes: 1536,
        originX: 16 / 128,
        originY: 36 / 72,
        displayWidth: 128,
        displayHeight: 72,
        srcFile: `${SRC_DIR_REL}/leg.png`,
        outFile: 'public/assets/texture/robot-boss-leg.webp'
    }
];

export const ROBOT_BOSS_HEAD_PIVOT_LOCAL = {
    x: (569 - BODY_ORIGIN_CANVAS[0]) * SOURCE_SCALE,
    y: (1024.5 - BODY_ORIGIN_CANVAS[1]) * SOURCE_SCALE
};
export const RB_EYE_LOCAL = { x: 30.34, y: 0.89 };
export const RB_BACKPACK = {
    fireGlowLocal: { x: -80, y: 0 },
    arcLocal: { x: -76, y: 0 },
    flameLocals: [
        { x: -88, y: -17 },
        { x: -88, y: 17 },
        { x: -85, y: 0 }
    ],
    smokeNozzlesLocal: [
        { x: -92, y: -17 },
        { x: -89, y: 17 }
    ]
};

const EXPECTED_LOADER_KEYS = [
    'robot-boss-torso-ok',
    'robot-boss-torso-dmg',
    'robot-boss-head',
    'robot-boss-arm-l-ok',
    'robot-boss-arm-l-dmg',
    'robot-boss-arm-r-ok',
    'robot-boss-arm-r-dmg',
    'robot-boss-leg'
];

function manifestSpecOf(spec) {
    const out = {
        key: spec.key,
        png: spec.png,
        width: spec.width,
        height: spec.height,
        bytes: spec.bytes,
        originX: spec.originX,
        originY: spec.originY,
        displayWidth: spec.displayWidth,
        displayHeight: spec.displayHeight
    };
    if (spec.procedural) out.procedural = true;
    if (spec.source !== undefined) out.source = spec.source;
    if (spec.sourceCrop !== undefined) out.sourceCrop = [...spec.sourceCrop];
    if (spec.pivot !== undefined) out.pivot = [...spec.pivot];
    if (spec.pivotLocal !== undefined) out.pivotLocal = { ...spec.pivotLocal };
    if (spec.footLength !== undefined) out.footLength = spec.footLength;
    return out;
}

function buildManifest() {
    return {
        version: 1,
        sourceScale: SOURCE_SCALE,
        bodyOriginCanvas: [...BODY_ORIGIN_CANVAS],
        pivotLocal: { ...ROBOT_BOSS_HEAD_PIVOT_LOCAL },
        RB_EYE_LOCAL: { ...RB_EYE_LOCAL },
        RB_BACKPACK: JSON.parse(JSON.stringify(RB_BACKPACK)),
        specs: ROBOT_BOSS_TEXTURE_SPECS.map(manifestSpecOf)
    };
}

function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
}

function isPoint2(v) {
    return Boolean(v) && typeof v === 'object' && isFiniteNum(v.x) && isFiniteNum(v.y);
}

function runTool(cmd, args, label) {
    const res = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    if (res.error || res.status !== 0) {
        throw new Error(`${label} завершился с ошибкой: ${res.error?.message ?? res.stderr}`);
    }
    return res.stdout;
}

function decodeRgba(filePath, width, height) {
    const res = spawnSync('convert', [filePath, '-alpha', 'on', '-depth', '8', 'rgba:-'], {
        maxBuffer: 32 * 1024 * 1024
    });
    if (res.error || res.status !== 0 || res.stdout.length !== width * height * 4) {
        throw new Error(`Не удалось декодировать RGBA ${filePath}: ${res.stderr ?? res.error?.message}`);
    }
    return res.stdout;
}

function alphaMargins(buf, width, height) {
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (buf[(y * width + x) * 4 + 3] > 128) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
        }
    }
    if (maxX < 0) return null;
    return [minX, minY, width - 1 - maxX, height - 1 - maxY];
}

export function checkRobotBossTextures(rootDir = defaultRootDir) {
    const errors = [];
    const specs = ROBOT_BOSS_TEXTURE_SPECS;
    if (specs.map((s) => s.key).join(',') !== EXPECTED_LOADER_KEYS.join(',')) {
        errors.push('порядок ROBOT_BOSS_TEXTURE_SPECS не совпадает с порядком PreloadScene');
    }

    for (const spec of specs) {
        const pngPath = path.join(rootDir, spec.srcFile);
        const webpPath = path.join(rootDir, spec.outFile);
        if (!fs.existsSync(pngPath)) {
            errors.push(`нет ${spec.srcFile}`);
        } else {
            try {
                const png = readPngSize(fs.readFileSync(pngPath));
                if (png.width !== spec.width || png.height !== spec.height) {
                    errors.push(`${spec.srcFile}: PNG ${png.width}x${png.height} != ${spec.width}x${spec.height}`);
                }
            } catch (err) {
                errors.push(`${spec.srcFile}: ошибка заголовка PNG (${err.message})`);
            }
        }
        if (!fs.existsSync(webpPath)) {
            errors.push(`нет ${spec.outFile}`);
        } else {
            try {
                const buf = fs.readFileSync(webpPath);
                const webp = webpSize(buf);
                if (webp.width !== spec.width || webp.height !== spec.height) {
                    errors.push(`${spec.outFile}: WebP ${webp.width}x${webp.height} != ${spec.width}x${spec.height}`);
                }
                if (!webpHasAlpha(buf)) errors.push(`${spec.outFile}: нет признака альфа-канала в WebP`);
                if (buf.length !== spec.bytes) {
                    errors.push(`${spec.outFile}: размер ${buf.length} Б != spec.bytes ${spec.bytes} Б`);
                }
            } catch (err) {
                errors.push(`${spec.outFile}: ошибка чтения WebP (${err.message})`);
            }
        }

        if (!(spec.originX > 0 && spec.originX < 1 && spec.originY > 0 && spec.originY < 1)) {
            errors.push(`${spec.key}: origin вне (0,1)`);
        }
        if (spec.procedural) {
            if ('sourceCrop' in spec || 'source' in spec)
                errors.push(`${spec.key}: процедурный слой не должен иметь sourceCrop`);
        } else {
            const c = spec.sourceCrop;
            if (
                !Array.isArray(c) ||
                c.length !== 4 ||
                c[0] < 0 ||
                c[1] < 0 ||
                c[2] <= 0 ||
                c[3] <= 0 ||
                c[0] + c[2] > CANVAS_SIZE ||
                c[1] + c[3] > CANVAS_SIZE
            ) {
                errors.push(`${spec.key}: sourceCrop вне страницы 2048x2048`);
            } else {
                if (spec.originX !== (spec.pivot[0] - c[0]) / c[2] || spec.originY !== (spec.pivot[1] - c[1]) / c[3]) {
                    errors.push(`${spec.key}: origin не равен (pivot - cropStart) / cropSize`);
                }
            }
        }
        if (spec.key === 'robot-boss-leg') {
            if (spec.footLength !== 88 || spec.originX * spec.width !== 16 || spec.originY * spec.height !== 36) {
                errors.push('robot-boss-leg: hip/footLength/origin нарушены');
            }
        }
    }

    const texDir = path.join(rootDir, 'public/assets/texture');
    if (fs.existsSync(texDir)) {
        const found = fs
            .readdirSync(texDir)
            .filter((f) => f.startsWith('robot-boss-') && f.endsWith('.webp'))
            .toSorted();
        const expected = specs.map((s) => `${s.key}.webp`).toSorted();
        if (found.join(',') !== expected.join(',')) {
            errors.push(`набор robot-boss-*.webp не совпадает: найдено [${found.join(', ')}]`);
        }
    }

    const srcDir = path.join(rootDir, SRC_DIR_REL);
    if (!fs.existsSync(srcDir)) {
        errors.push(`нет каталога ${SRC_DIR_REL}`);
    } else {
        const pngs = fs
            .readdirSync(srcDir)
            .filter((f) => f.endsWith('.png'))
            .toSorted();
        const expectedPngs = specs.map((s) => s.png).toSorted();
        if (pngs.join(',') !== expectedPngs.join(',')) {
            errors.push(`набор PNG в ${SRC_DIR_REL} не совпадает: найдено [${pngs.join(', ')}]`);
        }
        if (!fs.existsSync(path.join(srcDir, 'README.md'))) errors.push(`нет ${SRC_DIR_REL}/README.md`);
    }

    const manifestPath = path.join(rootDir, MANIFEST_REL);
    if (!fs.existsSync(manifestPath)) {
        errors.push(`нет ${MANIFEST_REL}`);
    } else {
        try {
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            const expectedSpecs = specs.map(manifestSpecOf);
            if (JSON.stringify(manifest.specs) !== JSON.stringify(expectedSpecs)) {
                errors.push(`${MANIFEST_REL}: specs не совпадают с ROBOT_BOSS_TEXTURE_SPECS`);
            }
            if (!isPoint2(manifest.pivotLocal)) errors.push(`${MANIFEST_REL}: pivotLocal невалиден`);
            if (!isPoint2(manifest.RB_EYE_LOCAL)) errors.push(`${MANIFEST_REL}: RB_EYE_LOCAL невалиден`);
            const bp = manifest.RB_BACKPACK;
            if (
                !bp ||
                !isPoint2(bp.fireGlowLocal) ||
                !isPoint2(bp.arcLocal) ||
                !Array.isArray(bp.flameLocals) ||
                bp.flameLocals.length !== 3 ||
                !bp.flameLocals.every(isPoint2) ||
                !Array.isArray(bp.smokeNozzlesLocal) ||
                bp.smokeNozzlesLocal.length !== 2 ||
                !bp.smokeNozzlesLocal.every(isPoint2)
            ) {
                errors.push(`${MANIFEST_REL}: RB_BACKPACK невалиден`);
            }
        } catch (err) {
            errors.push(`ошибка чтения ${MANIFEST_REL}: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    return { ok: errors.length === 0, errors };
}

export function packRobotBossTextures(rootDir = defaultRootDir) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-robot-boss-'));
    try {
        const built = [];
        for (const spec of ROBOT_BOSS_TEXTURE_SPECS) {
            const pngPath = path.join(rootDir, spec.srcFile);
            if (!fs.existsSync(pngPath)) throw new Error(`Нет PNG-исходника: ${pngPath}`);
            const ihdr = readPngSize(fs.readFileSync(pngPath));
            if (ihdr.width !== spec.width || ihdr.height !== spec.height) {
                throw new Error(`${spec.srcFile}: ${ihdr.width}x${ihdr.height} != ${spec.width}x${spec.height}`);
            }
            const tmpWebp = path.join(tmpDir, `${spec.key}.webp`);
            runTool(
                'cwebp',
                ['-quiet', '-q', '90', '-m', '6', '-sharp_yuv', '-alpha_q', '100', '-exact', pngPath, '-o', tmpWebp],
                `cwebp ${spec.key}`
            );
            const bytes = fs.statSync(tmpWebp).size;
            if (bytes !== spec.bytes) {
                throw new Error(
                    `${spec.key}: вес WebP ${bytes} != ожидаемого ${spec.bytes} (версия cwebp? зафиксируйте веса в спеках/README)`
                );
            }
            const rgba = decodeRgba(tmpWebp, spec.width, spec.height);
            const margins = alphaMargins(rgba, spec.width, spec.height);
            if (!margins || margins.some((m) => m < 2)) {
                throw new Error(`${spec.key}: слишком узкие alpha-поля ${JSON.stringify(margins)} (нужны >= 2)`);
            }
            if (
                rgba[3] !== 0 ||
                rgba[(spec.width - 1) * 4 + 3] !== 0 ||
                rgba[(spec.height - 1) * spec.width * 4 + 3] !== 0 ||
                rgba[(spec.width * spec.height - 1) * 4 + 3] !== 0
            ) {
                throw new Error(`${spec.key}: углы WebP должны быть прозрачными`);
            }
            if (spec.key === 'robot-boss-leg') {
                const aHip = rgba[(36 * 128 + 16) * 4 + 3];
                const aFoot = rgba[(36 * 128 + 104) * 4 + 3];
                if (aHip < 250 || aFoot < 250)
                    throw new Error(`robot-boss-leg: альфа в бедре/центре стопы ${aHip}/${aFoot}`);
                for (let i = 0; i < rgba.length; i += 4) {
                    if (rgba[i + 3] < 128) continue;
                    const spread =
                        Math.max(rgba[i], rgba[i + 1], rgba[i + 2]) - Math.min(rgba[i], rgba[i + 1], rgba[i + 2]);
                    if (spread > 60) throw new Error('robot-boss-leg: цветной/неоновый пиксель с разбросом > 60');
                }
            }
            built.push({ spec, webpPath: path.join(rootDir, spec.outFile), buf: fs.readFileSync(tmpWebp) });
        }

        for (const item of built) fs.writeFileSync(item.webpPath, item.buf);

        // Проверка альфы сопел рюкзака и опоры остальных точек RB_BACKPACK на собранных корпусах (251/253/255).
        for (const key of ['robot-boss-torso-ok', 'robot-boss-torso-dmg']) {
            const spec = ROBOT_BOSS_TEXTURE_SPECS.find((s) => s.key === key);
            const rgba = decodeRgba(path.join(rootDir, spec.outFile), spec.width, spec.height);
            const ox = spec.originX * spec.width;
            const oy = spec.originY * spec.height;
            const alphaAtLocal = (lx, ly) => rgba[(Math.round(oy + ly) * spec.width + Math.round(ox + lx)) * 4 + 3];
            for (const p of [RB_BACKPACK.fireGlowLocal, RB_BACKPACK.arcLocal, ...RB_BACKPACK.flameLocals]) {
                if (alphaAtLocal(p.x, p.y) < 200) throw new Error(`${key}: точка рюкзака (${p.x},${p.y}) вне корпуса`);
            }
            for (const p of RB_BACKPACK.smokeNozzlesLocal) {
                if (alphaAtLocal(p.x, p.y) < 200) throw new Error(`${key}: сопло (${p.x},${p.y}) вне корпуса`);
            }
        }

        fs.writeFileSync(path.join(rootDir, MANIFEST_REL), `${JSON.stringify(buildManifest(), null, 2)}\n`);
        const check = checkRobotBossTextures(rootDir);
        if (!check.ok) throw new Error(`Проверка после упаковки не прошла: ${check.errors.join('; ')}`);
        return check;
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    const args = process.argv.slice(2);
    try {
        if (args.length === 1 && args[0] === '--check') {
            const check = checkRobotBossTextures();
            if (!check.ok) throw new Error(check.errors.join('; '));
            console.log('Robot boss textures OK.');
        } else if (args.length === 0) {
            packRobotBossTextures();
            console.log('Robot boss textures packed.');
        } else {
            throw new Error('Использование: node scripts/pack_robot_boss_textures.mjs [--check]');
        }
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    }
}
