import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as budgetsModule from '../../../scripts/check_budgets.mjs';

interface AtlasFrameEntry {
    frame: { x: number; y: number; w: number; h: number };
    rotated: boolean;
    trimmed: boolean;
    spriteSourceSize: { x: number; y: number; w: number; h: number };
    sourceSize: { w: number; h: number };
}

interface ConvertAtlasExports {
    ATLASES: Array<{ key: string; atlas: string; out: string }>;
    convertAtlasContent: (text: string) => { frames: Record<string, AtlasFrameEntry> };
    parseLibGdxAtlas: (text: string) => { frames: Record<string, AtlasFrameEntry> };
    generateAtlases: (options?: { rootDir?: string; only?: string[] | null; checkOnly?: boolean }) => {
        mismatches: string[];
        written: string[];
    };
}

const require = createRequire(import.meta.url);
const convert = require('../../../scripts/convert_atlas.js') as unknown as ConvertAtlasExports;
const {
    evaluateAssetBudgets,
    INITIAL_JS_GZIP_MAX_BYTES,
    PUBLIC_ASSETS_MAX_BYTES,
    DIST_MAX_BYTES,
    GUNS_IMAGE_MAX_BYTES
} = budgetsModule;

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

test('convert_atlas.js: формула y сверху origH - offsetY - h, sourceSize/spriteSourceSize, индекс и поворот', () => {
    const mini = [
        'page.png',
        'size: 64, 64',
        'format: RGBA8888',
        'filter: Nearest, Nearest',
        'repeat: none',
        '',
        'explosion',
        '  rotate: false',
        '  xy: 2, 3',
        '  size: 20, 30',
        '  orig: 100, 80',
        '  offset: 5, 10',
        '  index: 1',
        '',
        'simple',
        '  xy: 40, 1',
        '  size: 10, 12',
        '  rotate: 90',
        ''
    ].join('\n');

    const result = convert.convertAtlasContent(mini);
    const f = result.frames['explosion_1'];
    assert.ok(f !== undefined);
    assert.deepEqual(f.frame, { x: 2, y: 3, w: 20, h: 30 });
    assert.equal(f.rotated, false);
    assert.equal(f.trimmed, true);
    assert.deepEqual(f.spriteSourceSize, { x: 5, y: 80 - 10 - 30, w: 20, h: 30 });
    assert.deepEqual(f.sourceSize, { w: 100, h: 80 });
    // Обратное восстановление libGDX offsetY снизу вверх из Phaser spriteSourceSize.y.
    assert.equal(f.sourceSize.h - f.spriteSourceSize.y - f.spriteSourceSize.h, 10);

    const simple = result.frames.simple;
    assert.ok(simple !== undefined);
    assert.equal(simple.rotated, true);
    assert.deepEqual(simple.sourceSize, { w: 10, h: 12 });
    assert.deepEqual(simple.spriteSourceSize, { x: 0, y: 0, w: 10, h: 12 });
    assert.deepEqual(convert.parseLibGdxAtlas(mini), result);
});

test('convert_atlas.js: 5 атласов включая ui/guns, реальные JSON в репозитории сходятся в --check', () => {
    assert.deepEqual(
        convert.ATLASES.map((a) => a.key),
        ['hero', 'level1', 'explosion', 'projectiles', 'guns']
    );
    const guns = convert.ATLASES.find((a) => a.key === 'guns');
    assert.ok(guns !== undefined);
    assert.ok(guns.atlas.includes('ui') && guns.out.includes('ui'));

    const check = convert.generateAtlases({ rootDir: repoRoot, checkOnly: true });
    assert.deepEqual(check, { mismatches: [], written: [] });
});

test('convert_atlas.js: --check на временной копии не пишет файлы и возвращает код 1 при расхождении', (t) => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gungame-atlas-unit-'));
    t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

    fs.cpSync(path.join(repoRoot, 'tools/atlases'), path.join(tmpDir, 'tools/atlases'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'scripts'), { recursive: true });
    const scriptSrc = path.join(repoRoot, 'scripts/convert_atlas.js');
    const tmpScript = path.join(tmpDir, 'scripts/convert_atlas.js');
    fs.copyFileSync(scriptSrc, tmpScript);

    // Первая генерация пишет все 5 файлов во временное дерево.
    const first = convert.generateAtlases({ rootDir: tmpDir });
    assert.equal(first.written.length, 5);
    assert.deepEqual(convert.generateAtlases({ rootDir: tmpDir, checkOnly: true }), {
        mismatches: [],
        written: []
    });

    // Портим guns.json и проверяем, что --check возвращает 1 и НЕ перезаписывает файл.
    const gunsOut = path.join(tmpDir, 'public/assets/ui/guns.json');
    const corrupted = '{"corrupted":true}\n';
    fs.writeFileSync(gunsOut, corrupted, 'utf8');
    const beforeStat = fs.statSync(gunsOut);
    const beforeContent = fs.readFileSync(gunsOut, 'utf8');

    const checkRun = convert.generateAtlases({ rootDir: tmpDir, checkOnly: true });
    assert.deepEqual(checkRun.mismatches, ['public/assets/ui/guns.json']);
    assert.deepEqual(checkRun.written, []);

    const cliCheck = spawnSync(process.execPath, [tmpScript, '--check'], { encoding: 'utf8' });
    assert.equal(cliCheck.status, 1, `stderr: ${cliCheck.stderr}`);
    assert.ok(cliCheck.stderr.includes('guns.json'));
    assert.equal(fs.readFileSync(gunsOut, 'utf8'), beforeContent);
    assert.equal(fs.statSync(gunsOut).mtimeMs, beforeStat.mtimeMs);

    // Обычный запуск без --check чинит файл, после чего --check снова даёт код 0.
    const cliFix = spawnSync(process.execPath, [tmpScript], { encoding: 'utf8' });
    assert.equal(cliFix.status, 0, `stderr: ${cliFix.stderr}`);
    assert.notEqual(fs.readFileSync(gunsOut, 'utf8'), corrupted);
    const cliRecheck = spawnSync(process.execPath, [tmpScript, '--check'], { encoding: 'utf8' });
    assert.equal(cliRecheck.status, 0, `stderr: ${cliRecheck.stderr}`);
});

function validMetrics() {
    return {
        publicAssetsBytes: 1000,
        distBytes: 1000,
        soundDirBytes: 1000,
        gunsImageBytes: 1000,
        initialJsGzipBytes: INITIAL_JS_GZIP_MAX_BYTES,
        wavInDistCount: 0,
        atlasInDistCount: 0,
        jsFileCount: 1
    };
}

test('check_budgets.mjs: evaluateAssetBudgets ловит превышения лимитов и пустой список JS', () => {
    assert.equal(evaluateAssetBudgets(validMetrics()).ok, true);

    // Граница gzip 1024*1024 проходит ровно, +1 байт падает.
    assert.equal(INITIAL_JS_GZIP_MAX_BYTES, 1024 * 1024);
    assert.equal(evaluateAssetBudgets({ ...validMetrics(), initialJsGzipBytes: 1024 * 1024 }).ok, true);
    const overJs = evaluateAssetBudgets({ ...validMetrics(), initialJsGzipBytes: 1024 * 1024 + 1 });
    assert.equal(overJs.ok, false);
    assert.ok(overJs.failures.some((f: string) => f.includes('initial JS gzip')));

    // 0 JS-файлов при 0 байт — провал.
    const noJs = evaluateAssetBudgets({ ...validMetrics(), initialJsGzipBytes: 0, jsFileCount: 0 });
    assert.equal(noJs.ok, false);
    assert.ok(noJs.failures.some((f: string) => f.includes('no JS bundles')));

    assert.equal(PUBLIC_ASSETS_MAX_BYTES, 3 * 1024 * 1024);
    assert.equal(DIST_MAX_BYTES, 5 * 1024 * 1024);
    assert.equal(evaluateAssetBudgets({ ...validMetrics(), publicAssetsBytes: PUBLIC_ASSETS_MAX_BYTES }).ok, true);
    assert.equal(evaluateAssetBudgets({ ...validMetrics(), distBytes: DIST_MAX_BYTES }).ok, true);
    assert.equal(GUNS_IMAGE_MAX_BYTES, 128 * 1024);
    assert.equal(evaluateAssetBudgets({ ...validMetrics(), gunsImageBytes: GUNS_IMAGE_MAX_BYTES }).ok, true);

    const cases: Array<Partial<ReturnType<typeof validMetrics>>> = [
        { publicAssetsBytes: PUBLIC_ASSETS_MAX_BYTES + 1 },
        { distBytes: DIST_MAX_BYTES + 1 },
        { soundDirBytes: 260 * 1024 + 1 },
        { gunsImageBytes: GUNS_IMAGE_MAX_BYTES + 1 },
        { wavInDistCount: 1 },
        { atlasInDistCount: 2 }
    ];
    for (const patch of cases) {
        assert.equal(evaluateAssetBudgets({ ...validMetrics(), ...patch }).ok, false, JSON.stringify(patch));
    }
});
