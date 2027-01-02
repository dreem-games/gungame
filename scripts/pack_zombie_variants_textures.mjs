#!/usr/bin/env node
// Pack 16 WebPs for zombie variants (b, c), 4 corpse poses, the shared zombie leg and flying helmet from tools/zombie-variants-src/.
// All 16 PNGs are already cropped/resized to exact WebP dimensions. The old 6 zombie and 5 zombie-boss textures are untouched.
// cwebp profile: -q 90 -m 6 -sharp_yuv -alpha_q 100 -exact.
// The manual prepare_zombie_variants_sources.mjs is NOT imported here. --check is pure JS (no convert/cwebp or writes).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { readPngSize, webpSize } from './pack_textures.mjs';
import { webpHasAlpha } from './pack_zombie_boss_textures.mjs';

const defaultRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR_REL = 'tools/zombie-variants-src';
const MANIFEST_REL = `${SRC_DIR_REL}/manifest.json`;
const LIVING_PAGE = 2048;
const CORPSE_PAGE_W = 2688;
const CORPSE_PAGE_H = 1512;

export const ZOMBIE_VARIANT_CORPSE_TARGET_LENGTH_PX = 202.5;

// Canonical pivots on the 2048 canvas and local world coordinates as in variant a (ZOMBIE_PART_LAYOUT in src/view/zombieAnim.ts).
export const ZOMBIE_CANONICAL_PIVOTS = {
    torso: [479.5, 1023],
    head: [525, 1021],
    armU: [545, 665],
    armL: [545, 1425]
};
const ZOMBIE_CANONICAL_LOCAL = {
    torso: [-11.447, 0.095],
    head: [-7.125, -0.095],
    armU: [-5.225, -33.915],
    armL: [-5.225, 38.285]
};

function livingSpec(key, variant, part, source, crop, bytes, extra = {}) {
    const [x, y, w, h] = crop;
    const pivot = ZOMBIE_CANONICAL_PIVOTS[part];
    const local = ZOMBIE_CANONICAL_LOCAL[part];
    return {
        key,
        variant,
        part,
        png: `${key}.png`,
        source,
        sourceCrop: [...crop],
        pivot: [...pivot],
        localX: local[0],
        localY: local[1],
        width: Math.round(w * 0.19),
        height: Math.round(h * 0.19),
        bytes,
        originX: (pivot[0] - x) / w,
        originY: (pivot[1] - y) / h,
        displayWidth: w * 0.095,
        displayHeight: h * 0.095,
        srcFile: `${SRC_DIR_REL}/${key}.png`,
        outFile: `public/assets/texture/${key}.webp`,
        ...extra
    };
}

function corpseSpec(key, variant, poseIndex, source, crop, bodyWidthPx, bytes) {
    const w = 512;
    const h = 288;
    return {
        key,
        variant,
        poseIndex,
        corpse: true,
        png: `${key}.png`,
        source,
        sourceCrop: [...crop],
        width: w,
        height: h,
        bytes,
        originX: 0.5,
        originY: 0.5,
        bodyWidthPx,
        corpseScale: ZOMBIE_VARIANT_CORPSE_TARGET_LENGTH_PX / bodyWidthPx,
        displayWidth: w * (ZOMBIE_VARIANT_CORPSE_TARGET_LENGTH_PX / bodyWidthPx),
        displayHeight: h * (ZOMBIE_VARIANT_CORPSE_TARGET_LENGTH_PX / bodyWidthPx),
        srcFile: `${SRC_DIR_REL}/${key}.png`,
        outFile: `public/assets/texture/${key}.webp`
    };
}

const B_SHEET = 'tmp/zombie/zombie_b/Gemini_Generated_Image_bd273f2a14a8fdb3.png';
const C_SHEET = 'tmp/zombie/zombie_c/dead.png';

export const ZOMBIE_VARIANT_TEXTURE_SPECS = [
    livingSpec('zombie-b-torso', 'b', 'torso', 'tmp/zombie/zombie_b/body.png', [204, 412, 643, 1245], 13524),
    livingSpec('zombie-b-head', 'b', 'head', 'tmp/zombie/zombie_b/head.png', [332, 768, 633, 512], 6230),
    livingSpec('zombie-b-arm-u', 'b', 'armU', 'tmp/zombie/zombie_b/left_arm.png', [366, 378, 1504, 406], 9858),
    livingSpec('zombie-b-arm-l', 'b', 'armL', 'tmp/zombie/zombie_b/right_arm.png', [326, 1256, 1555, 413], 10042),
    corpseSpec('zombie-b-corpse-1', 'b', 0, B_SHEET, [72, 402, 1265, 727], 471, 30748),
    corpseSpec('zombie-b-corpse-2', 'b', 1, B_SHEET, [1426, 468, 1169, 637], 494, 39266),
    livingSpec('zombie-c-torso', 'c', 'torso', 'tmp/zombie/zombie_c/body.png', [204, 418, 611, 1245], 13518),
    livingSpec('zombie-c-head-a', 'c', 'head', 'tmp/zombie/zombie_c/head_a.png', [330, 770, 664, 496], 6074, {
        headKind: 'a'
    }),
    livingSpec('zombie-c-head-b', 'c', 'head', 'tmp/zombie/zombie_c/head_b.png', [330, 770, 664, 496], 6796, {
        headKind: 'b'
    }),
    livingSpec('zombie-c-head-h', 'c', 'head', 'tmp/zombie/zombie_c/head_helmet.png', [330, 770, 664, 496], 5594, {
        headKind: 'h',
        align: { crop: [271, 464, 1517, 1137], resize: [576, 432], offset: [344, 806] }
    }),
    livingSpec(
        'zombie-c-arm-u',
        'c',
        'armU',
        'tmp/zombie/zombie_c/Gemini_Generated_Image_9aa54284b4affc5d (2).png',
        [215, 378, 1655, 479],
        11984
    ),
    livingSpec('zombie-c-arm-l', 'c', 'armL', 'tmp/zombie/zombie_c/arm_r.png', [225, 1214, 1656, 468], 11120),
    corpseSpec('zombie-c-corpse-1', 'c', 0, C_SHEET, [88, 498, 1163, 625], 494, 37982),
    corpseSpec('zombie-c-corpse-2', 'c', 1, C_SHEET, [1356, 380, 1255, 819], 415, 27420),
    {
        key: 'zombie-leg',
        png: 'zombie-leg.png',
        procedural: true,
        pivot: [16, 20],
        footPoint: [82, 20],
        footLength: 66,
        width: 128,
        height: 40,
        bytes: 458,
        originX: 16 / 128,
        originY: 20 / 40,
        displayWidth: 128,
        displayHeight: 40,
        srcFile: `${SRC_DIR_REL}/zombie-leg.png`,
        outFile: 'public/assets/texture/zombie-leg.webp'
    },
    {
        key: 'zombie-helmet',
        png: 'zombie-helmet.png',
        procedural: true,
        groundScale: 0.5,
        width: 77,
        height: 70,
        bytes: 2040,
        originX: 0.5,
        originY: 0.5,
        displayWidth: 38.5,
        displayHeight: 35,
        srcFile: `${SRC_DIR_REL}/zombie-helmet.png`,
        outFile: 'public/assets/texture/zombie-helmet.webp'
    }
];

const EXPECTED_LOADER_KEYS = [
    'zombie-b-torso',
    'zombie-b-head',
    'zombie-b-arm-u',
    'zombie-b-arm-l',
    'zombie-b-corpse-1',
    'zombie-b-corpse-2',
    'zombie-c-torso',
    'zombie-c-head-a',
    'zombie-c-head-b',
    'zombie-c-head-h',
    'zombie-c-arm-u',
    'zombie-c-arm-l',
    'zombie-c-corpse-1',
    'zombie-c-corpse-2',
    'zombie-leg',
    'zombie-helmet'
];

const LEGACY_ZOMBIE_WEBP = [
    'zombie-torso.webp',
    'zombie-arm-u.webp',
    'zombie-arm-l.webp',
    'zombie-head.webp',
    'zombie-corpse-1.webp',
    'zombie-corpse-2.webp'
];
const LEGACY_ZOMBIE_BOSS_WEBP = [
    'zombie-boss-torso.webp',
    'zombie-boss-head.webp',
    'zombie-boss-arm-u.webp',
    'zombie-boss-arm-l.webp',
    'zombie-boss-leg.webp'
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
    if (spec.variant !== undefined) out.variant = spec.variant;
    if (spec.part !== undefined) out.part = spec.part;
    if (spec.headKind !== undefined) out.headKind = spec.headKind;
    if (spec.corpse) out.corpse = true;
    if (spec.poseIndex !== undefined) out.poseIndex = spec.poseIndex;
    if (spec.procedural) out.procedural = true;
    if (spec.source !== undefined) out.source = spec.source;
    if (spec.sourceCrop !== undefined) out.sourceCrop = [...spec.sourceCrop];
    if (spec.align !== undefined) out.align = JSON.parse(JSON.stringify(spec.align));
    if (spec.pivot !== undefined) out.pivot = [...spec.pivot];
    if (spec.localX !== undefined) out.localX = spec.localX;
    if (spec.localY !== undefined) out.localY = spec.localY;
    if (spec.footPoint !== undefined) out.footPoint = [...spec.footPoint];
    if (spec.footLength !== undefined) out.footLength = spec.footLength;
    if (spec.groundScale !== undefined) out.groundScale = spec.groundScale;
    if (spec.bodyWidthPx !== undefined) out.bodyWidthPx = spec.bodyWidthPx;
    if (spec.corpseScale !== undefined) out.corpseScale = spec.corpseScale;
    return out;
}

function buildManifest() {
    return {
        version: 1,
        livingTexPerCropPx: 0.19,
        livingWorldPerCropPx: 0.095,
        corpseTargetLengthPx: ZOMBIE_VARIANT_CORPSE_TARGET_LENGTH_PX,
        canonicalPivots: JSON.parse(JSON.stringify(ZOMBIE_CANONICAL_PIVOTS)),
        specs: ZOMBIE_VARIANT_TEXTURE_SPECS.map(manifestSpecOf)
    };
}

function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
}

function inBoundsCrop(c, w, h) {
    return (
        Array.isArray(c) &&
        c.length === 4 &&
        c.every(isFiniteNum) &&
        c[0] >= 0 &&
        c[1] >= 0 &&
        c[2] > 0 &&
        c[3] > 0 &&
        c[0] + c[2] <= w &&
        c[1] + c[3] <= h
    );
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

function alphaStats(buf, w, h) {
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (buf[(y * w + x) * 4 + 3] > 128) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
        }
    }
    if (maxX < 0) return null;
    let sx = 0;
    let sy = 0;
    let n = 0;
    let sxx = 0;
    let syy = 0;
    let sxy = 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (buf[(y * w + x) * 4 + 3] >= 128) {
                sx += x;
                sy += y;
                n++;
            }
        }
    }
    const cx = sx / n;
    const cy = sy / n;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (buf[(y * w + x) * 4 + 3] >= 128) {
                const dx = x - cx;
                const dy = y - cy;
                sxx += dx * dx;
                syy += dy * dy;
                sxy += dx * dy;
            }
        }
    }
    return {
        margins: [minX, minY, w - 1 - maxX, h - 1 - maxY],
        bodyWidthPx: maxX - minX + 1,
        minX,
        maxX,
        angleDeg: (0.5 * Math.atan2(2 * sxy, sxx - syy) * 180) / Math.PI
    };
}

function meanRgbInBox(buf, w, x0, x1, y0, y1) {
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    let red = 0;
    for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
            const o = (y * w + x) * 4;
            if (buf[o + 3] > 128) {
                r += buf[o];
                g += buf[o + 1];
                b += buf[o + 2];
                n++;
                if (buf[o] > buf[o + 1] + 30) red++;
            }
        }
    }
    if (n === 0) return null;
    return { r: r / n, g: g / n, b: b / n, count: n, redPx: red };
}

export function checkZombieVariantTextures(rootDir = defaultRootDir) {
    const errors = [];
    const specs = ZOMBIE_VARIANT_TEXTURE_SPECS;
    if (specs.length !== 16 || specs.map((s) => s.key).join(',') !== EXPECTED_LOADER_KEYS.join(',')) {
        errors.push('порядок ZOMBIE_VARIANT_TEXTURE_SPECS не совпадает с 16 ключами PreloadScene');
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

        if (!isFiniteNum(spec.originX) || !isFiniteNum(spec.originY)) {
            errors.push(`${spec.key}: origin не число`);
        }
        if (spec.part !== undefined) {
            const c = spec.sourceCrop;
            if (!inBoundsCrop(c, LIVING_PAGE, LIVING_PAGE)) errors.push(`${spec.key}: sourceCrop вне 2048x2048`);
            else if (spec.originX !== (spec.pivot[0] - c[0]) / c[2] || spec.originY !== (spec.pivot[1] - c[1]) / c[3]) {
                errors.push(`${spec.key}: origin != (pivot - cropStart)/cropSize`);
            }
            if (!(spec.originX > 0 && spec.originX < 1 && spec.originY > 0 && spec.originY < 1)) {
                errors.push(`${spec.key}: origin живого слоя вне (0,1)`);
            }
            if (
                spec.displayWidth !== c?.[2] * 0.095 ||
                spec.displayHeight !== c?.[3] * 0.095 ||
                !isFiniteNum(spec.localX) ||
                !isFiniteNum(spec.localY)
            ) {
                errors.push(`${spec.key}: displayWidth/Height или localX/Y живого слоя неверны`);
            }
        } else if (spec.corpse) {
            if (!inBoundsCrop(spec.sourceCrop, CORPSE_PAGE_W, CORPSE_PAGE_H)) {
                errors.push(`${spec.key}: sourceCrop трупа вне страницы 2688x1512`);
            }
            if (spec.originX !== 0.5 || spec.originY !== 0.5)
                errors.push(`${spec.key}: у трупа origin должен быть 0.5,0.5`);
            if (!Number.isInteger(spec.bodyWidthPx) || spec.bodyWidthPx <= 0) {
                errors.push(`${spec.key}: некорректный bodyWidthPx`);
            }
            if (!Number.isFinite(spec.corpseScale) || spec.corpseScale <= 0) {
                errors.push(`${spec.key}: некорректный corpseScale`);
            }
            if (spec.corpseScale !== ZOMBIE_VARIANT_CORPSE_TARGET_LENGTH_PX / spec.bodyWidthPx) {
                errors.push(`${spec.key}: corpseScale не равен 202.5 / bodyWidthPx`);
            }
        } else if (spec.procedural) {
            if ('sourceCrop' in spec || 'source' in spec)
                errors.push(`${spec.key}: процедурный слой без sourceCrop/source`);
        } else {
            errors.push(`${spec.key}: неизвестный тип спека`);
        }

        if (spec.key === 'zombie-leg') {
            if (spec.originX !== 0.125 || spec.originY !== 0.5 || spec.footLength !== 66) {
                errors.push('zombie-leg: неверные origin/footLength');
            }
        }
        if (spec.key === 'zombie-helmet') {
            if (
                spec.originX !== 0.5 ||
                spec.originY !== 0.5 ||
                !Number.isFinite(spec.groundScale) ||
                spec.groundScale <= 0
            ) {
                errors.push('zombie-helmet: неверные origin/groundScale');
            }
        }
    }

    const byKey = new Map(specs.map((s) => [s.key, s]));
    const ha = byKey.get('zombie-c-head-a');
    for (const hk of ['zombie-c-head-b', 'zombie-c-head-h']) {
        const h = byKey.get(hk);
        if (
            h &&
            ha &&
            (h.originX !== ha.originX || h.originY !== ha.originY || h.width !== ha.width || h.height !== ha.height)
        ) {
            errors.push(`${hk}: origin/размер обязаны совпадать с zombie-c-head-a`);
        }
    }

    const texDir = path.join(rootDir, 'public/assets/texture');
    if (!fs.existsSync(texDir)) {
        errors.push('нет public/assets/texture');
    } else {
        const allFiles = fs.readdirSync(texDir);
        for (const prefix of ['zombie-b-', 'zombie-c-']) {
            const found = allFiles.filter((f) => f.startsWith(prefix) && f.endsWith('.webp')).toSorted();
            const expected = specs
                .filter((s) => s.key.startsWith(prefix))
                .map((s) => `${s.key}.webp`)
                .toSorted();
            if (found.join(',') !== expected.join(',')) {
                errors.push(
                    `набор ${prefix}*.webp не совпадает: ожидалось [${expected.join(', ')}], найдено [${found.join(', ')}]`
                );
            }
        }
        for (const name of [...LEGACY_ZOMBIE_WEBP, ...LEGACY_ZOMBIE_BOSS_WEBP]) {
            if (!allFiles.includes(name)) errors.push(`отсутствует прежняя текстура ${name}`);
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
            if (JSON.stringify(manifest.specs) !== JSON.stringify(specs.map(manifestSpecOf))) {
                errors.push(`${MANIFEST_REL}: specs не совпадают с ZOMBIE_VARIANT_TEXTURE_SPECS`);
            }
            if (manifest.corpseTargetLengthPx !== ZOMBIE_VARIANT_CORPSE_TARGET_LENGTH_PX) {
                errors.push(`${MANIFEST_REL}: неверный corpseTargetLengthPx`);
            }
            for (const p of Object.values(manifest.canonicalPivots ?? {})) {
                if (!Array.isArray(p) || p.length !== 2 || !p.every(isFiniteNum)) {
                    errors.push(`${MANIFEST_REL}: невалидный canonicalPivots`);
                }
            }
        } catch (err) {
            errors.push(`ошибка чтения ${MANIFEST_REL}: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    return { ok: errors.length === 0, errors };
}

export function packZombieVariantTextures(rootDir = defaultRootDir) {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-zvariants-'));
    try {
        const built = [];
        for (const spec of ZOMBIE_VARIANT_TEXTURE_SPECS) {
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
            const buf = fs.readFileSync(tmpWebp);
            if (buf.length !== spec.bytes) {
                throw new Error(
                    `${spec.key}: вес WebP ${buf.length} != ожидаемого ${spec.bytes} (версия cwebp? зафиксируйте веса в спеках/README)`
                );
            }
            const rgba = decodeRgba(tmpWebp, spec.width, spec.height);
            const st = alphaStats(rgba, spec.width, spec.height);
            if (!st || st.margins.some((m) => m < 2)) {
                throw new Error(`${spec.key}: слишком узкие alpha-поля ${JSON.stringify(st?.margins)}`);
            }
            if (st.margins[2] < 1 || st.margins[3] < 1) throw new Error(`${spec.key}: тонкие правые/нижние поля`);

            if (spec.corpse) {
                if (st.margins.some((m) => m < 8)) {
                    throw new Error(`${spec.key}: поле трупа < 8 px (${JSON.stringify(st.margins)})`);
                }
                if (st.bodyWidthPx !== spec.bodyWidthPx) {
                    throw new Error(
                        `${spec.key}: фактический bodyWidthPx ${st.bodyWidthPx} != spec ${spec.bodyWidthPx}`
                    );
                }
                if (Math.abs(st.angleDeg) >= 0.1) {
                    throw new Error(`${spec.key}: остаточный PCA угол ${st.angleDeg}° >= 0.1°`);
                }
                const wSpan = st.maxX - st.minX;
                const yMid0 = Math.round(spec.height * 0.28);
                const yMid1 = Math.round(spec.height * 0.72);
                const leftMean = meanRgbInBox(
                    rgba,
                    spec.width,
                    st.minX,
                    Math.round(st.minX + 0.15 * wSpan),
                    yMid0,
                    yMid1
                );
                const rightMean = meanRgbInBox(
                    rgba,
                    spec.width,
                    Math.round(st.minX + 0.78 * wSpan),
                    st.maxX,
                    yMid0,
                    yMid1
                );
                if (!leftMean || !rightMean || !(rightMean.r > leftMean.r && rightMean.g > leftMean.g)) {
                    throw new Error(`${spec.key}: голова не справа (+X) — сравнение цвета концов не прошло`);
                }
                if (spec.variant === 'c') {
                    // On c corpses the head is bare and bloody (G is noticeably below the brass helmet's ~101); there is no helmet on the corpse.
                    if (!(rightMean.g < 80 && rightMean.redPx > 100)) {
                        throw new Error(
                            `${spec.key}: голова c не выглядит бесшлемной/окровавленной (${JSON.stringify(rightMean)})`
                        );
                    }
                }
            }

            if (spec.key === 'zombie-leg') {
                const aHip = rgba[(20 * 128 + 16) * 4 + 3];
                const aFoot = rgba[(20 * 128 + 82) * 4 + 3];
                if (aHip < 250 || aFoot < 250)
                    throw new Error(`zombie-leg: альфа в бедре/центре стопы ${aHip}/${aFoot}`);
                const m = meanRgbInBox(rgba, 128, 0, 127, 0, 39);
                if (!m || Math.abs(m.r - 47) > 4 || Math.abs(m.g - 43) > 4 || Math.abs(m.b - 40) > 4) {
                    throw new Error(`zombie-leg: неожиданный средний цвет ${JSON.stringify(m)}`);
                }
            }

            if (spec.key === 'zombie-helmet') {
                // The silhouette uses a pure brass palette without copied face pixels (prepare checks all alpha > 0 in source RGBA;
                // lossy WebP 4:2:0 chroma may shift by 1 at translucent alpha<128 edges, so here we check opaque alpha >= 128).
                for (let i = 0; i < rgba.length; i += 4) {
                    if (rgba[i + 3] >= 128 && !(rgba[i] > rgba[i + 1] && rgba[i + 1] > rgba[i + 2])) {
                        throw new Error('zombie-helmet: непрозрачный пиксель вне латунной палитры');
                    }
                }
                const m = meanRgbInBox(rgba, 77, 0, 76, 0, 69);
                if (!m || Math.abs(m.r - 145) > 5 || Math.abs(m.g - 101) > 5 || Math.abs(m.b - 47) > 5) {
                    throw new Error(`zombie-helmet: неожиданный средний цвет купола ${JSON.stringify(m)}`);
                }
            }

            built.push({ spec, webpPath: path.join(rootDir, spec.outFile), buf });
        }

        for (const item of built) fs.writeFileSync(item.webpPath, item.buf);
        fs.writeFileSync(path.join(rootDir, MANIFEST_REL), `${JSON.stringify(buildManifest(), null, 2)}\n`);
        const check = checkZombieVariantTextures(rootDir);
        if (!check.ok) throw new Error(`Проверка после упаковки не прошла: ${check.errors.join('; ')}`);
        return check;
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

// Plural alias for convenient imports matching the script filename.
export const packZombieVariantsTextures = packZombieVariantTextures;

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    const args = process.argv.slice(2);
    try {
        if (args.length === 1 && args[0] === '--check') {
            const check = checkZombieVariantTextures();
            if (!check.ok) throw new Error(check.errors.join('; '));
            console.log('Zombie variant textures OK.');
        } else if (args.length === 0) {
            packZombieVariantTextures();
            console.log('Zombie variant textures packed.');
        } else {
            throw new Error('Использование: node scripts/pack_zombie_variants_textures.mjs [--check]');
        }
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    }
}
