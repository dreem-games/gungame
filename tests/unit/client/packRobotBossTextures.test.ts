import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    RB_BACKPACK,
    ROBOT_BOSS_TEXTURE_SPECS as RAW_SPECS,
    checkRobotBossTextures,
    packRobotBossTextures
} from '../../../scripts/pack_robot_boss_textures.mjs';

interface RobotTextureSpec {
    key: string;
    png: string;
    srcFile: string;
    outFile: string;
    width: number;
    height: number;
    bytes: number;
    originX: number;
    originY: number;
    displayWidth: number;
    displayHeight: number;
    source?: string;
    sourceCrop?: number[];
    pivot: number[];
    pivotLocal?: { x: number; y: number };
    footLength?: number;
    procedural?: boolean;
}

const SPECS: readonly RobotTextureSpec[] = RAW_SPECS;
const rootDir = fileURLToPath(new URL('../../../', import.meta.url));

const EXPECTED_KEYS = [
    'robot-boss-torso-ok',
    'robot-boss-torso-dmg',
    'robot-boss-head',
    'robot-boss-arm-l-ok',
    'robot-boss-arm-l-dmg',
    'robot-boss-arm-r-ok',
    'robot-boss-arm-r-dmg',
    'robot-boss-leg'
];
const EXPECTED_DIMS: Array<[number, number]> = [
    [159, 170],
    [159, 170],
    [102, 102],
    [278, 70],
    [278, 70],
    [278, 76],
    [278, 76],
    [128, 72]
];
const EXPECTED_BYTES = [9904, 10326, 4832, 6312, 6906, 6726, 6714, 1536];

test('ROBOT_BOSS_TEXTURE_SPECS: 8 ключей, точные размеры/веса, sourceCrop и origin по формуле, check на диске ok', () => {
    assert.equal(SPECS.length, 8);
    assert.deepEqual(
        SPECS.map((s) => s.key),
        EXPECTED_KEYS
    );
    assert.deepEqual(
        SPECS.map((s) => [s.width, s.height]),
        EXPECTED_DIMS
    );
    assert.deepEqual(
        SPECS.map((s) => s.bytes),
        EXPECTED_BYTES
    );
    assert.equal(
        EXPECTED_BYTES.reduce((a, b) => a + b, 0),
        53_256
    );

    assert.deepEqual(checkRobotBossTextures(rootDir), { ok: true, errors: [] });
    assert.equal(typeof packRobotBossTextures, 'function');

    for (const spec of SPECS) {
        assert.ok(fs.existsSync(path.join(rootDir, spec.outFile)), `есть ${spec.outFile}`);
        assert.ok(fs.existsSync(path.join(rootDir, spec.srcFile)), `есть ${spec.srcFile}`);
        assert.ok(spec.originX > 0 && spec.originX < 1 && spec.originY > 0 && spec.originY < 1);
        if (spec.sourceCrop !== undefined) {
            const c = spec.sourceCrop;
            assert.equal(c.length, 4);
            assert.ok(
                c[0] >= 0 && c[1] >= 0 && c[0] + c[2] <= 2048 && c[1] + c[3] <= 2048,
                'sourceCrop внутри холста 2048²'
            );
            assert.equal(spec.originX, (spec.pivot[0] - c[0]) / c[2], 'originX без округления по формуле');
            assert.equal(spec.originY, (spec.pivot[1] - c[1]) / c[3], 'originY без округления по формуле');
            assert.equal(spec.width, Math.round(c[2] * 0.18));
            assert.equal(spec.height, Math.round(c[3] * 0.18));
            assert.equal(spec.displayWidth, spec.width);
            assert.equal(spec.displayHeight, spec.height);
        } else {
            assert.equal(spec.procedural, true, 'без sourceCrop — только процедурный слой');
            assert.equal(spec.footLength, 88);
            assert.equal(spec.originX, 0.125);
            assert.equal(spec.originY, 0.5);
            assert.equal(spec.originX * spec.width, 16, 'hip px X = 16');
            assert.equal(spec.originY * spec.height, 36, 'hip px Y = 36');
            assert.equal(16 + (spec.footLength ?? 0), 104, 'центр стопы пиксель (104, 36)');
        }
    }

    for (const [a, b] of [
        ['torso-ok', 'torso-dmg'],
        ['arm-l-ok', 'arm-l-dmg'],
        ['arm-r-ok', 'arm-r-dmg']
    ]) {
        const sa = SPECS.find((s) => s.key === `robot-boss-${a}`);
        const sb = SPECS.find((s) => s.key === `robot-boss-${b}`);
        assert.ok(sa && sb);
        assert.equal(sa.originX, sb.originX);
        assert.equal(sa.originY, sb.originY);
        assert.deepEqual(sa.sourceCrop, sb.sourceCrop);
    }

    const texDir = path.join(rootDir, 'public/assets/texture');
    const foundRb = fs
        .readdirSync(texDir)
        .filter((f) => f.startsWith('robot-boss-') && f.endsWith('.webp'))
        .toSorted();
    assert.deepEqual(foundRb, EXPECTED_KEYS.map((k) => `${k}.webp`).toSorted());
});

test('manifest робота совпадает со спеками и содержит pivotLocal, RB_EYE_LOCAL и RB_BACKPACK для этапа B', () => {
    const manifestPath = path.join(rootDir, 'tools/robot-boss-src/manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.ok(Array.isArray(manifest.specs) && manifest.specs.length === 8);
    assert.deepEqual(
        manifest.specs.map((s: { key: string }) => s.key),
        EXPECTED_KEYS
    );
    for (const [i, m] of manifest.specs.entries()) {
        const spec = SPECS[i];
        assert.equal(m.width, spec.width);
        assert.equal(m.height, spec.height);
        assert.equal(m.bytes, spec.bytes);
        assert.equal(m.originX, spec.originX, 'JSON double round-trip даёт строгое === с originX');
        assert.equal(m.originY, spec.originY);
        assert.equal(m.displayWidth, spec.displayWidth);
        assert.equal(m.displayHeight, spec.displayHeight);
    }
    assert.deepEqual(manifest.pivotLocal, { x: -8.01, y: 0.72 });
    assert.deepEqual(manifest.RB_EYE_LOCAL, { x: 30.34, y: 0.89 });
    assert.equal(RB_BACKPACK.flameLocals.length, 3);
    assert.equal(RB_BACKPACK.smokeNozzlesLocal.length, 2);
    assert.deepEqual(manifest.RB_BACKPACK, JSON.parse(JSON.stringify(RB_BACKPACK)));
    const distinctFlames = new Set(
        manifest.RB_BACKPACK.flameLocals.map((p: { x: number; y: number }) => `${p.x},${p.y}`)
    );
    assert.equal(distinctFlames.size, 3, '3 точки пламени рюкзака попарно различны');
});

test('pack_robot_boss_textures --check: код 0 при пустом PATH и никаких изменений mtime/size файлов', () => {
    const files = [
        ...SPECS.map((s) => path.join(rootDir, s.srcFile)),
        ...SPECS.map((s) => path.join(rootDir, s.outFile)),
        path.join(rootDir, 'tools/robot-boss-src/manifest.json'),
        path.join(rootDir, 'tools/robot-boss-src/README.md')
    ];
    const before = new Map(files.map((f) => [f, fs.statSync(f)]));
    const res = spawnSync(process.execPath, [path.join(rootDir, 'scripts/pack_robot_boss_textures.mjs'), '--check'], {
        env: { ...process.env, PATH: '' },
        encoding: 'utf8'
    });
    assert.equal(res.error, undefined, `process.execPath запущен: ${res.error?.message ?? ''}`);
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /Robot boss textures OK/);
    for (const f of files) {
        const after = fs.statSync(f);
        const prev = before.get(f);
        assert.ok(prev);
        assert.equal(after.size, prev.size, `${f}: размер не изменился`);
        assert.equal(after.mtimeMs, prev.mtimeMs, `${f}: mtimeMs не изменился`);
    }
});
