import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { GRENADE_BOX_TEXTURE_SPECS, checkGrenadeBoxTextures } from '../../../scripts/pack_grenade_box_textures.mjs';
import { readPngSize, webpSize } from '../../../scripts/pack_textures.mjs';
import { webpHasAlpha } from '../../../scripts/pack_zombie_boss_textures.mjs';
import { GRENADE_BOX_HEIGHT, GRENADE_BOX_WIDTH } from '../../../shared/constants.ts';

const rootDir = fileURLToPath(new URL('../../../', import.meta.url));
const SPEC = GRENADE_BOX_TEXTURE_SPECS[0]!;

test('GRENADE_BOX_TEXTURE_SPECS и checkGrenadeBoxTextures: 1 текстура 560×380 RGBA с альфой, точные байты, пропорция равна мировым размерам ящика', () => {
    assert.equal(GRENADE_BOX_TEXTURE_SPECS.length, 1);
    assert.equal(SPEC.name, 'grenade-box');
    assert.equal(SPEC.width, 560);
    assert.equal(SPEC.height, 380);
    assert.equal(SPEC.bytes, 45_518);
    assert.ok(SPEC.bytes > 1000 && SPEC.bytes < 100_000, 'разумный вес WebP');
    assert.equal(
        SPEC.width / SPEC.height,
        GRENADE_BOX_WIDTH / GRENADE_BOX_HEIGHT,
        'пропорция WebP = пропорции коллайдера 112×76'
    );

    const check = checkGrenadeBoxTextures(rootDir);
    assert.deepEqual(check, { ok: true, errors: [] });

    const pngBuf = fs.readFileSync(path.join(rootDir, SPEC.srcFile));
    assert.equal(readPngSize(pngBuf).width, 560);
    assert.equal(pngBuf[25], 6, 'PNG RGBA');

    const webpPath = path.join(rootDir, SPEC.outFile);
    const webpBuf = fs.readFileSync(webpPath);
    assert.equal(webpBuf.byteLength, SPEC.bytes);
    assert.equal(webpBuf.toString('ascii', 0, 4), 'RIFF');
    assert.equal(webpBuf.toString('ascii', 8, 12), 'WEBP');
    assert.deepEqual(webpSize(webpBuf), { width: 560, height: 380 });
    assert.equal(webpHasAlpha(webpBuf), true, 'WebP с альфа-каналом');

    // Пиксельная проверка альфы без чтения картинки через read: альфа содержит и прозрачный фон (0), и непрозрачный силуэт (255).
    const alphaExtremes = spawnSync(
        'convert',
        [webpPath, '-alpha', 'extract', '-format', '%[fx:minima*255] %[fx:maxima*255]', 'info:'],
        { encoding: 'utf8' }
    );
    assert.equal(alphaExtremes.status, 0, String(alphaExtremes.stderr));
    const [minA, maxA] = alphaExtremes.stdout.trim().split(/\s+/).map(Number);
    assert.ok(minA === 0 && maxA === 255, `диапазон альфы [${minA}, ${maxA}]`);

    // Силуэт (альфа >= 50%) лежит внутри кадра с положительными полями со всех 4 сторон (не подрезан кропом).
    const bboxRes = spawnSync(
        'convert',
        [webpPath, '-alpha', 'extract', '-threshold', '50%', '-format', '%@', 'info:'],
        { encoding: 'utf8' }
    );
    assert.equal(bboxRes.status, 0, String(bboxRes.stderr));
    const m = /^(\d+)x(\d+)\+(\d+)\+(\d+)$/.exec(bboxRes.stdout.trim());
    assert.ok(m, `bbox формат: ${bboxRes.stdout}`);
    const [, w, h, x, y] = m.map(Number);
    assert.ok(
        x > 0 && y > 0 && x + w < SPEC.width && y + h < SPEC.height,
        `bbox ${bboxRes.stdout.trim()} внутри полей`
    );
    assert.ok(w / h > 1.3 && w / h < 1.65, `силуэт один и широкий (w/h=${(w / h).toFixed(3)})`);
});

test('checkGrenadeBoxTextures на неполном/битом каталоге возвращает ok=false с причинами', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'grenade-box-check-'));
    try {
        assert.equal(checkGrenadeBoxTextures(tmpRoot).ok, false, 'пустой каталог не проходит');

        const srcAbs = path.join(tmpRoot, SPEC.srcFile);
        fs.mkdirSync(path.dirname(srcAbs), { recursive: true });
        fs.copyFileSync(path.join(rootDir, SPEC.srcFile), srcAbs);

        const missingWebp = checkGrenadeBoxTextures(tmpRoot);
        assert.equal(missingWebp.ok, false);
        assert.ok(missingWebp.errors.some((e) => e.includes(SPEC.outFile)));

        const webpAbs = path.join(tmpRoot, SPEC.outFile);
        fs.mkdirSync(path.dirname(webpAbs), { recursive: true });
        fs.writeFileSync(webpAbs, Buffer.alloc(64, 7));
        const corruptWebp = checkGrenadeBoxTextures(tmpRoot);
        assert.equal(corruptWebp.ok, false);
        assert.ok(corruptWebp.errors.some((e) => e.includes('заголовка')));

        // Валидный WebP с неверным размером (скопированный от zomби) — отлавливается по размерам/весу.
        fs.copyFileSync(path.join(rootDir, 'public/assets/texture/zombie-torso.webp'), webpAbs);
        const wrongDims = checkGrenadeBoxTextures(tmpRoot);
        assert.equal(wrongDims.ok, false);
        assert.ok(wrongDims.errors.length >= 1);
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('pack_grenade_box_textures --check: код 0 при пустом PATH (без convert/cwebp) и никаких изменений mtime/size файлов', () => {
    const files = [path.join(rootDir, SPEC.srcFile), path.join(rootDir, SPEC.outFile)];
    const before = new Map(files.map((f) => [f, fs.statSync(f)]));
    const res = spawnSync(process.execPath, [path.join(rootDir, 'scripts/pack_grenade_box_textures.mjs'), '--check'], {
        env: { ...process.env, PATH: '' },
        encoding: 'utf8'
    });
    assert.equal(res.error, undefined, `process.execPath запущен: ${res.error?.message ?? ''}`);
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /Grenade box textures OK/);
    for (const f of files) {
        const after = fs.statSync(f);
        const prev = before.get(f)!;
        assert.equal(after.size, prev.size, `${f}: размер не изменился`);
        assert.equal(after.mtimeMs, prev.mtimeMs, `${f}: mtimeMs не изменился`);
    }
});
