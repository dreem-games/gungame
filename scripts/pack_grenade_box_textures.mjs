#!/usr/bin/env node
// Упаковка ящика пополнения гранат из tools/grenade-box-src/ в отдельный WebP с альфой для PreloadScene.
// Профиль cwebp как у зомби: -q 90 -m 6 -sharp_yuv -alpha_q 100 -exact.
// --check полностью pure JS (без convert/cwebp и записи на диск).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { readPngSize, webpSize } from './pack_textures.mjs';
import { webpHasAlpha } from './pack_zombie_boss_textures.mjs';

const defaultRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GRENADE_BOX_ASPECT = 28 / 19;

export const GRENADE_BOX_TEXTURE_SPECS = [
    {
        name: 'grenade-box',
        width: 560,
        height: 380,
        bytes: 45_518,
        srcFile: 'tools/grenade-box-src/grenade-box.png',
        outFile: 'public/assets/texture/grenade-box.webp'
    }
];

export function checkGrenadeBoxTextures(rootDir = defaultRootDir) {
    const errors = [];
    for (const spec of GRENADE_BOX_TEXTURE_SPECS) {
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
            const pngBuf = fs.readFileSync(pngPath);
            const png = readPngSize(pngBuf);
            const webpBuf = fs.readFileSync(webpPath);
            const webp = webpSize(webpBuf);
            if (png.width !== spec.width || png.height !== spec.height) {
                errors.push(`${spec.srcFile}: ${png.width}x${png.height} != ${spec.width}x${spec.height}`);
            }
            if (pngBuf[25] !== 6) {
                errors.push(`${spec.srcFile}: IHDR color type ${pngBuf[25]} != 6 (RGBA)`);
            }
            if (webp.width !== spec.width || webp.height !== spec.height) {
                errors.push(`${spec.outFile}: WebP ${webp.width}x${webp.height} != ${spec.width}x${spec.height}`);
            }
            if (!webpHasAlpha(webpBuf)) {
                errors.push(`${spec.outFile}: WebP без альфа-канала`);
            }
            if (webpBuf.byteLength !== spec.bytes) {
                errors.push(`${spec.outFile}: размер ${webpBuf.byteLength} Б != ${spec.bytes} Б`);
            }
            if (webp.width / webp.height !== GRENADE_BOX_ASPECT) {
                errors.push(`${spec.outFile}: пропорция ${webp.width}:${webp.height} нарушена`);
            }
        } catch (err) {
            errors.push(
                `${spec.outFile}: ошибка чтения заголовка (${err instanceof Error ? err.message : String(err)})`
            );
        }
    }
    return { ok: errors.length === 0, errors };
}

export function packGrenadeBoxTextures(rootDir = defaultRootDir, options = {}) {
    const quality = options.quality ?? 90;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-grenade-box-'));
    try {
        const outputs = [];
        for (const spec of GRENADE_BOX_TEXTURE_SPECS) {
            const srcPath = path.join(rootDir, spec.srcFile);
            const ihdr = readPngSize(fs.readFileSync(srcPath));
            if (ihdr.width !== spec.width || ihdr.height !== spec.height) {
                throw new Error(`${spec.srcFile}: размер ${ihdr.width}x${ihdr.height} != ${spec.width}x${spec.height}`);
            }
            const tmpWebp = path.join(tmpDir, `${spec.name}.webp`);
            const res = spawnSync(
                'cwebp',
                ['-q', String(quality), '-m', '6', '-sharp_yuv', '-alpha_q', '100', '-exact', srcPath, '-o', tmpWebp],
                { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
            );
            if (res.error || res.status !== 0) {
                throw new Error(`cwebp ${spec.name} завершился с ошибкой: ${res.error?.message ?? res.stderr}`);
            }
            outputs.push({ outPath: path.join(rootDir, spec.outFile), buf: fs.readFileSync(tmpWebp) });
        }
        for (const item of outputs) fs.writeFileSync(item.outPath, item.buf);
        const check = checkGrenadeBoxTextures(rootDir);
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
            const check = checkGrenadeBoxTextures();
            if (!check.ok) throw new Error(check.errors.join('; '));
            console.log('Grenade box textures OK.');
        } else if (args.length === 0) {
            packGrenadeBoxTextures();
            console.log('Grenade box textures packed.');
        } else {
            throw new Error('Использование: node scripts/pack_grenade_box_textures.mjs [--check]');
        }
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    }
}
