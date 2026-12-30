import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    ZOMBIE_VARIANT_CORPSE_TARGET_LENGTH_PX,
    ZOMBIE_VARIANT_TEXTURE_SPECS as RAW_SPECS,
    checkZombieVariantTextures,
    packZombieVariantTextures
} from '../../../scripts/pack_zombie_variants_textures.mjs';

interface ZombieVariantSpec {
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
    variant?: string;
    part?: string;
    headKind?: string;
    corpse?: boolean;
    procedural?: boolean;
    source?: string;
    sourceCrop?: number[];
    pivot?: number[];
    localX?: number;
    localY?: number;
    footPoint?: number[];
    footLength?: number;
    groundScale?: number;
    bodyWidthPx?: number;
    corpseScale?: number;
}

const SPECS: readonly ZombieVariantSpec[] = RAW_SPECS;
const rootDir = fileURLToPath(new URL('../../../', import.meta.url));

const VARIANTS = ['a', 'b', 'cBare', 'cHelmet'] as const;
function mod(x: number, m: number): number {
    return ((x % m) + m) % m;
}
function cycleAt(n: number, seq: number): number {
    return Math.floor((n - 1 + seq) / 4);
}
function variantAt(n: number, seq: number): (typeof VARIANTS)[number] {
    return VARIANTS[mod(n - 1 + seq, 4)];
}
function poseAt(n: number, seq: number): number {
    return mod(cycleAt(n, seq), 2);
}
function cBareHeadAt(n: number, seq: number): number {
    return mod(Math.floor(cycleAt(n, seq) / 2), 2);
}
function corpseKeyFor(v: (typeof VARIANTS)[number], pose: number): string {
    if (v === 'a') return `zombie-corpse-${pose + 1}`;
    if (v === 'b') return `zombie-b-corpse-${pose + 1}`;
    return `zombie-c-corpse-${pose + 1}`;
}

const EXPECTED_KEYS = [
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
const EXPECTED_DIMS: Array<[number, number]> = [
    [122, 237],
    [120, 97],
    [286, 77],
    [295, 78],
    [512, 288],
    [512, 288],
    [116, 237],
    [126, 94],
    [126, 94],
    [126, 94],
    [314, 91],
    [315, 89],
    [512, 288],
    [512, 288],
    [128, 40],
    [77, 70]
];
const EXPECTED_BYTES = [
    13524, 6230, 9858, 10042, 30748, 39266, 13518, 6074, 6796, 5594, 11984, 11120, 37982, 27420, 458, 2040
];

test('ZOMBIE_VARIANT_TEXTURE_SPECS: 16 ключей в порядке loader, размеры/веса, origin/scale и check на диске ok', () => {
    assert.equal(SPECS.length, 16);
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
        232_654
    );
    assert.equal(ZOMBIE_VARIANT_CORPSE_TARGET_LENGTH_PX, 202.5);

    assert.deepEqual(checkZombieVariantTextures(rootDir), { ok: true, errors: [] });
    assert.equal(typeof packZombieVariantTextures, 'function');

    const byKey = new Map(SPECS.map((s) => [s.key, s]));
    for (const spec of SPECS) {
        assert.ok(fs.existsSync(path.join(rootDir, spec.outFile)), `есть ${spec.outFile}`);
        assert.ok(fs.existsSync(path.join(rootDir, spec.srcFile)), `есть ${spec.srcFile}`);
        if (spec.part !== undefined && spec.sourceCrop && spec.pivot) {
            const c = spec.sourceCrop;
            assert.ok(c[0] >= 0 && c[1] >= 0 && c[0] + c[2] <= 2048 && c[1] + c[3] <= 2048, 'sourceCrop живых в 2048²');
            assert.equal(spec.originX, (spec.pivot[0] - c[0]) / c[2]);
            assert.equal(spec.originY, (spec.pivot[1] - c[1]) / c[3]);
            assert.ok(spec.originX > 0 && spec.originX < 1 && spec.originY > 0 && spec.originY < 1);
            assert.equal(spec.displayWidth, c[2] * 0.095);
            assert.equal(spec.displayHeight, c[3] * 0.095);
            assert.equal(spec.bodyWidthPx, undefined);
        } else if (spec.corpse === true) {
            const c = spec.sourceCrop;
            assert.ok(c && c.length === 4, 'у трупа есть sourceCrop');
            if (!c) continue;
            assert.ok(
                c[0] >= 0 && c[1] >= 0 && c[0] + c[2] <= 2688 && c[1] + c[3] <= 1512,
                'sourceCrop трупов на листе 2688×1512'
            );
            assert.equal(spec.originX, 0.5);
            assert.equal(spec.originY, 0.5);
            assert.ok(Number.isInteger(spec.bodyWidthPx));
            assert.equal(spec.corpseScale, ZOMBIE_VARIANT_CORPSE_TARGET_LENGTH_PX / (spec.bodyWidthPx ?? 1));
            assert.ok(Number.isFinite(spec.corpseScale) && (spec.corpseScale ?? 0) > 0);
        } else {
            assert.equal(spec.procedural, true);
            assert.equal('sourceCrop' in spec, false, 'процедурные кадры без sourceCrop');
        }
    }

    assert.deepEqual(
        [
            byKey.get('zombie-b-corpse-1')?.bodyWidthPx,
            byKey.get('zombie-b-corpse-2')?.bodyWidthPx,
            byKey.get('zombie-c-corpse-1')?.bodyWidthPx,
            byKey.get('zombie-c-corpse-2')?.bodyWidthPx
        ],
        [471, 494, 494, 415],
        'фактические bodyWidthPx финальных WebP'
    );

    const ha = byKey.get('zombie-c-head-a');
    assert.ok(ha);
    for (const k of ['zombie-c-head-b', 'zombie-c-head-h']) {
        const h = byKey.get(k);
        assert.ok(h);
        assert.equal(h.originX, ha.originX);
        assert.equal(h.originY, ha.originY);
        assert.equal(h.width, ha.width);
        assert.equal(h.height, ha.height);
        assert.deepEqual(h.sourceCrop, ha.sourceCrop);
    }

    const leg = byKey.get('zombie-leg');
    assert.ok(leg);
    assert.equal(leg.originX, 0.125);
    assert.equal(leg.originY, 0.5);
    assert.equal(leg.footLength, 66);
    assert.deepEqual(leg.footPoint, [82, 20]);
    const helmet = byKey.get('zombie-helmet');
    assert.ok(helmet);
    assert.equal(helmet.originX, 0.5);
    assert.equal(helmet.originY, 0.5);
    assert.equal(helmet.groundScale, 0.5);
    assert.equal(helmet.width * (helmet.groundScale ?? 0), 38.5);
    assert.equal(helmet.height * (helmet.groundScale ?? 0), 35);

    const texDir = path.join(rootDir, 'public/assets/texture');
    const all = fs.readdirSync(texDir);
    assert.deepEqual(
        all.filter((f) => f.startsWith('zombie-b-') && f.endsWith('.webp')).toSorted(),
        EXPECTED_KEYS.filter((k) => k.startsWith('zombie-b-'))
            .map((k) => `${k}.webp`)
            .toSorted()
    );
    assert.deepEqual(
        all.filter((f) => f.startsWith('zombie-c-') && f.endsWith('.webp')).toSorted(),
        EXPECTED_KEYS.filter((k) => k.startsWith('zombie-c-'))
            .map((k) => `${k}.webp`)
            .toSorted()
    );
    for (const oldName of [
        'zombie-torso',
        'zombie-arm-u',
        'zombie-arm-l',
        'zombie-head',
        'zombie-corpse-1',
        'zombie-corpse-2',
        'zombie-boss-torso',
        'zombie-boss-head',
        'zombie-boss-arm-u',
        'zombie-boss-arm-l',
        'zombie-boss-leg'
    ]) {
        assert.ok(all.includes(`${oldName}.webp`), `прежняя текстура ${oldName}.webp сохранена`);
    }
});

test('manifest зомби-вариантов совпадает со спеками и даёт обе позы/головы на всех 56 слотах × жизнях (без импорта модуля этапа C)', () => {
    const manifestPath = path.join(rootDir, 'tools/zombie-variants-src/manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    assert.ok(Array.isArray(manifest.specs) && manifest.specs.length === 16);
    assert.equal(manifest.corpseTargetLengthPx, 202.5);
    assert.deepEqual(
        manifest.specs.map((s: { key: string }) => s.key),
        EXPECTED_KEYS
    );
    for (const [i, m] of manifest.specs.entries()) {
        const spec = SPECS[i];
        assert.equal(m.width, spec.width);
        assert.equal(m.height, spec.height);
        assert.equal(m.bytes, spec.bytes);
        assert.equal(m.originX, spec.originX);
        assert.equal(m.originY, spec.originY);
        assert.equal(m.displayWidth, spec.displayWidth);
        assert.equal(m.displayHeight, spec.displayHeight);
        if (spec.bodyWidthPx !== undefined) {
            assert.equal(m.bodyWidthPx, spec.bodyWidthPx);
            assert.equal(m.corpseScale, spec.corpseScale);
        }
    }

    const texDir = path.join(rootDir, 'public/assets/texture');
    const seenPoses: Record<string, Set<number>> = { a: new Set(), b: new Set(), cBare: new Set(), cHelmet: new Set() };
    const seenCBareHeadsAcrossSlots = new Set<number>();

    for (let n = 1; n <= 56; n++) {
        for (let seq = 0; seq < 8; seq++) {
            const v = variantAt(n, seq);
            assert.equal(variantAt(n, seq), v, 'детерминизм выбора');
            const pose = poseAt(n, seq);
            seenPoses[v].add(pose);
            if (v === 'cBare') seenCBareHeadsAcrossSlots.add(cBareHeadAt(n, seq));

            assert.equal(variantAt(n, seq + 4), v);
            assert.notEqual(poseAt(n, seq + 4), pose);

            const key = corpseKeyFor(v, pose);
            assert.ok(fs.existsSync(path.join(texDir, `${key}.webp`)), `есть труп ${key}.webp`);

            if (v === 'a') {
                for (const s of ['zombie-torso', 'zombie-head', 'zombie-arm-u', 'zombie-arm-l']) {
                    assert.ok(fs.existsSync(path.join(texDir, `${s}.webp`)));
                }
            } else if (v === 'b') {
                for (const s of ['zombie-b-torso', 'zombie-b-head', 'zombie-b-arm-u', 'zombie-b-arm-l']) {
                    assert.ok(fs.existsSync(path.join(texDir, `${s}.webp`)));
                }
            } else if (v === 'cBare') {
                const hk = cBareHeadAt(n, seq) === 0 ? 'zombie-c-head-a' : 'zombie-c-head-b';
                for (const s of ['zombie-c-torso', hk, 'zombie-c-arm-u', 'zombie-c-arm-l']) {
                    assert.ok(fs.existsSync(path.join(texDir, `${s}.webp`)));
                }
            } else {
                for (const s of ['zombie-c-torso', 'zombie-c-head-h', 'zombie-c-arm-u', 'zombie-c-arm-l']) {
                    assert.ok(fs.existsSync(path.join(texDir, `${s}.webp`)));
                }
            }
        }
        const posesN = new Set(Array.from({ length: 16 }, (_, seq) => poseAt(n, seq)));
        const headsN = new Set(Array.from({ length: 16 }, (_, seq) => cBareHeadAt(n, seq)));
        assert.deepEqual([...posesN].toSorted(), [0, 1]);
        assert.deepEqual([...headsN].toSorted(), [0, 1]);
    }
    for (const v of VARIANTS) assert.deepEqual([...seenPoses[v]].toSorted(), [0, 1], `вариант ${v} получает обе позы`);
    assert.deepEqual([...seenCBareHeadsAcrossSlots].toSorted(), [0, 1]);
    for (const k of ['zombie-leg', 'zombie-helmet']) {
        assert.ok(fs.existsSync(path.join(texDir, `${k}.webp`)));
    }
});

test('pack_zombie_variants_textures --check: код 0 при пустом PATH и никаких изменений mtime/size файлов', () => {
    const files = [
        ...SPECS.map((s) => path.join(rootDir, s.srcFile)),
        ...SPECS.map((s) => path.join(rootDir, s.outFile)),
        path.join(rootDir, 'tools/zombie-variants-src/manifest.json'),
        path.join(rootDir, 'tools/zombie-variants-src/README.md')
    ];
    const before = new Map(files.map((f) => [f, fs.statSync(f)]));
    const res = spawnSync(
        process.execPath,
        [path.join(rootDir, 'scripts/pack_zombie_variants_textures.mjs'), '--check'],
        {
            env: { ...process.env, PATH: '' },
            encoding: 'utf8'
        }
    );
    assert.equal(res.error, undefined, `process.execPath запущен: ${res.error?.message ?? ''}`);
    assert.equal(res.status, 0, `stderr: ${res.stderr}`);
    assert.match(res.stdout, /Zombie variant textures OK/);
    for (const f of files) {
        const after = fs.statSync(f);
        const prev = before.get(f);
        assert.ok(prev);
        assert.equal(after.size, prev.size, `${f}: размер не изменился`);
        assert.equal(after.mtimeMs, prev.mtimeMs, `${f}: mtimeMs не изменился`);
    }
});
