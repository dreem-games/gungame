#!/usr/bin/env node
// Pack 4 prepared zombie layers and 2 corpse poses from tools/zombie-src/ into separate WebPs with alpha for PreloadScene.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { readPngSize, webpSize } from './pack_textures.mjs';

const defaultRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const ZOMBIE_TEXTURE_SPECS = [
    {
        name: 'torso',
        width: 100,
        height: 217,
        srcFile: 'tools/zombie-src/torso.png',
        outFile: 'public/assets/texture/zombie-torso.webp'
    },
    {
        name: 'arm-u',
        width: 295,
        height: 89,
        srcFile: 'tools/zombie-src/arm-u.png',
        outFile: 'public/assets/texture/zombie-arm-u.webp'
    },
    {
        name: 'arm-l',
        width: 292,
        height: 78,
        srcFile: 'tools/zombie-src/arm-l.png',
        outFile: 'public/assets/texture/zombie-arm-l.webp'
    },
    {
        name: 'head',
        width: 116,
        height: 90,
        srcFile: 'tools/zombie-src/head.png',
        outFile: 'public/assets/texture/zombie-head.webp'
    }
];

// Shared crop 1920x1100+65+522 (center (1025, 1072)) for both corpse poses: identical WebP size and origin (0.5, 0.5).
export const ZOMBIE_CORPSE_CROP = '1920x1100+65+522';
const CORPSE_SRC_WIDTH = 2048;
const CORPSE_SRC_HEIGHT = 2048;
const CORPSE_OUT_WIDTH = 576;
const CORPSE_OUT_HEIGHT = 330;

export const ZOMBIE_CORPSE_SPECS = [
    {
        name: 'corpse-1',
        width: CORPSE_OUT_WIDTH,
        height: CORPSE_OUT_HEIGHT,
        crop: ZOMBIE_CORPSE_CROP,
        srcFile: 'tools/zombie-src/corpse-1.png',
        outFile: 'public/assets/texture/zombie-corpse-1.webp'
    },
    {
        name: 'corpse-2',
        width: CORPSE_OUT_WIDTH,
        height: CORPSE_OUT_HEIGHT,
        crop: ZOMBIE_CORPSE_CROP,
        srcFile: 'tools/zombie-src/corpse-2.png',
        outFile: 'public/assets/texture/zombie-corpse-2.webp'
    }
];

export function checkZombieTextures(rootDir = defaultRootDir) {
    const errors = [];
    for (const spec of ZOMBIE_TEXTURE_SPECS) {
        const pngPath = path.join(rootDir, spec.srcFile);
        const webpPath = path.join(rootDir, spec.outFile);
        if (!fs.existsSync(pngPath)) {
            errors.push(`нет ${spec.srcFile}`);
            continue;
        }
        if (!fs.existsSync(webpPath)) {
            errors.push(`нет ${spec.outFile}`);
            continue;
        }
        try {
            const png = readPngSize(fs.readFileSync(pngPath));
            const webp = webpSize(fs.readFileSync(webpPath));
            if (png.width !== spec.width || png.height !== spec.height) {
                errors.push(`${spec.srcFile}: ${png.width}x${png.height} != ${spec.width}x${spec.height}`);
            }
            if (webp.width !== spec.width || webp.height !== spec.height) {
                errors.push(`${spec.outFile}: ${webp.width}x${webp.height} != ${spec.width}x${spec.height}`);
            }
        } catch (err) {
            errors.push(
                `${spec.outFile}: ошибка чтения заголовка (${err instanceof Error ? err.message : String(err)})`
            );
        }
    }

    const corpseDims = [];
    for (const spec of ZOMBIE_CORPSE_SPECS) {
        const pngPath = path.join(rootDir, spec.srcFile);
        const webpPath = path.join(rootDir, spec.outFile);
        if (!fs.existsSync(pngPath)) {
            errors.push(`нет ${spec.srcFile}`);
            continue;
        }
        if (!fs.existsSync(webpPath)) {
            errors.push(`нет ${spec.outFile}`);
            continue;
        }
        try {
            const png = readPngSize(fs.readFileSync(pngPath));
            const webp = webpSize(fs.readFileSync(webpPath));
            if (png.width !== CORPSE_SRC_WIDTH || png.height !== CORPSE_SRC_HEIGHT) {
                errors.push(
                    `${spec.srcFile}: исходник ${png.width}x${png.height} != ${CORPSE_SRC_WIDTH}x${CORPSE_SRC_HEIGHT}`
                );
            }
            if (webp.width !== spec.width || webp.height !== spec.height) {
                errors.push(
                    `${spec.outFile}: WebP ${webp.width}x${webp.height} != ожидаемых ${spec.width}x${spec.height}`
                );
            }
            // WebP frame aspect ratio exactly matches the shared 1920:1100 crop (uniform scale without distortion).
            const cropParts = /(\d+)x(\d+)\+/.exec(spec.crop);
            const cw = cropParts ? Number(cropParts[1]) : 0;
            const ch = cropParts ? Number(cropParts[2]) : 1;
            if (Math.abs(webp.width / webp.height - cw / ch) > 1e-9) {
                errors.push(`${spec.outFile}: пропорция ${webp.width}:${webp.height} отличается от кропа ${cw}:${ch}`);
            }
            corpseDims.push(`${webp.width}x${webp.height}`);
        } catch (err) {
            errors.push(
                `${spec.outFile}: ошибка чтения заголовка (${err instanceof Error ? err.message : String(err)})`
            );
        }
    }
    if (corpseDims.length === 2 && corpseDims[0] !== corpseDims[1]) {
        errors.push(`позы трупа имеют разные размеры кадра: ${corpseDims.join(' vs ')}`);
    }

    return { ok: errors.length === 0, errors };
}

function runTool(cmd, args, label) {
    const res = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    if (res.error || res.status !== 0) {
        throw new Error(`${label} завершился с ошибкой: ${res.error?.message ?? res.stderr}`);
    }
    return res.stdout;
}

function encodeCorpseWebp(srcPath, spec, tmpDir, quality) {
    const tmpPng = path.join(tmpDir, `${spec.name}-cropped.png`);
    runTool(
        'convert',
        ['-strip', srcPath, '-crop', spec.crop, '+repage', '-resize', `${spec.width}x${spec.height}`, tmpPng],
        `convert crop/resize ${spec.name}`
    );
    const resizedSize = readPngSize(fs.readFileSync(tmpPng));
    if (resizedSize.width !== spec.width || resizedSize.height !== spec.height) {
        throw new Error(
            `${spec.name}: после convert размер ${resizedSize.width}x${resizedSize.height} != ${spec.width}x${spec.height}`
        );
    }

    // The alpha >= 50% bbox must lie entirely inside the frame with positive margins on all sides.
    const bboxOut = runTool(
        'convert',
        [tmpPng, '-alpha', 'extract', '-threshold', '50%', '-format', '%@', 'info:'],
        `convert alpha bbox ${spec.name}`
    ).trim();
    const m = /^(\d+)x(\d+)\+(\d+)\+(\d+)$/.exec(bboxOut);
    if (!m) throw new Error(`${spec.name}: не удалось разобрать alpha bbox '${bboxOut}'`);
    const [, w, h, x, y] = m.map(Number);
    if (x <= 0 || y <= 0 || x + w >= spec.width || y + h >= spec.height) {
        throw new Error(`${spec.name}: alpha bbox ${bboxOut} выходит за поля кадра ${spec.width}x${spec.height}`);
    }

    const tmpWebp = path.join(tmpDir, `${spec.name}.webp`);
    runTool(
        'cwebp',
        ['-q', String(quality), '-m', '6', '-sharp_yuv', '-alpha_q', '100', '-exact', tmpPng, '-o', tmpWebp],
        `cwebp ${spec.name}`
    );
    return fs.readFileSync(tmpWebp);
}

export function packZombieTextures(rootDir = defaultRootDir, options = {}) {
    const quality = options.quality ?? 90;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-zombie-'));
    try {
        const outputs = [];
        for (const spec of ZOMBIE_TEXTURE_SPECS) {
            const srcPath = path.join(rootDir, spec.srcFile);
            const ihdr = readPngSize(fs.readFileSync(srcPath));
            if (ihdr.width !== spec.width || ihdr.height !== spec.height) {
                throw new Error(`${spec.srcFile}: размер ${ihdr.width}x${ihdr.height} != ${spec.width}x${spec.height}`);
            }
            const tmpWebp = path.join(tmpDir, `${spec.name}.webp`);
            runTool(
                'cwebp',
                ['-q', String(quality), '-m', '6', '-sharp_yuv', '-alpha_q', '100', '-exact', srcPath, '-o', tmpWebp],
                `cwebp ${spec.name}`
            );
            outputs.push({ outPath: path.join(rootDir, spec.outFile), buf: fs.readFileSync(tmpWebp) });
        }
        for (const spec of ZOMBIE_CORPSE_SPECS) {
            const srcPath = path.join(rootDir, spec.srcFile);
            const buf = encodeCorpseWebp(srcPath, spec, tmpDir, quality);
            outputs.push({ outPath: path.join(rootDir, spec.outFile), buf });
        }
        for (const item of outputs) fs.writeFileSync(item.outPath, item.buf);
        const check = checkZombieTextures(rootDir);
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
            const check = checkZombieTextures();
            if (!check.ok) throw new Error(check.errors.join('; '));
            console.log('Zombie textures OK.');
        } else if (args.length === 0) {
            packZombieTextures();
            console.log('Zombie textures packed.');
        } else {
            throw new Error('Использование: node scripts/pack_zombie_textures.mjs [--check]');
        }
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    }
}
