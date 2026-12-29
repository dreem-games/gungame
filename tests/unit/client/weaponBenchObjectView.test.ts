import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { WEAPON_BENCH_HEIGHT } from '../../../shared/constants.ts';
import type { WeaponId } from '../../../shared/weapons.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { OBJECT_VIEW } = await loadSrcModule<typeof import('../../../src/view/objectView.ts')>('src/view/objectView.ts');
const { DEPTHS } = await loadSrcModule<typeof import('../../../src/view/depths.ts')>('src/view/depths.ts');
const { benchTrayItemFrame } =
    await loadSrcModule<typeof import('../../../src/view/benchOverlay.ts')>('src/view/benchOverlay.ts');

const level1Path = fileURLToPath(new URL('../../../public/assets/texture/level1.json', import.meta.url));
const level1Json = JSON.parse(fs.readFileSync(level1Path, 'utf8')) as {
    frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }>;
};
const gunsPath = fileURLToPath(new URL('../../../public/assets/ui/guns.json', import.meta.url));
const gunsJson = JSON.parse(fs.readFileSync(gunsPath, 'utf8')) as {
    frames: Record<string, { frame: { w: number; h: number } }>;
};

test('benchTrayItemFrame: боковые кадры guns и текстуры gun-up-* для трёх weaponId × upgraded; crate_gun_* удалены', () => {
    const expected: Array<[WeaponId, boolean, { texture: string; frame?: string }]> = [
        ['rifle', false, { texture: 'guns', frame: 'rifle' }],
        ['rifle', true, { texture: 'gun-up-rifle' }],
        ['assaultRifle', false, { texture: 'guns', frame: 'smg' }],
        ['assaultRifle', true, { texture: 'gun-up-smg' }],
        ['shotgun', false, { texture: 'guns', frame: 'shotgun' }],
        ['shotgun', true, { texture: 'gun-up-shotgun' }]
    ];
    for (const [weaponId, upgraded, visual] of expected) {
        assert.deepEqual(benchTrayItemFrame(weaponId, upgraded), visual, `${weaponId} upgraded=${upgraded}`);
        if (visual.frame !== undefined) {
            const entry = gunsJson.frames[visual.frame];
            assert.ok(entry !== undefined, `боковой кадр ${visual.frame} присутствует в guns.json`);
            assert.equal(entry.frame.w, 512, `${visual.frame}: ширина бокового рендера 512`);
            assert.ok(
                entry.frame.h / entry.frame.w > 0.4,
                `${visual.frame}: высота/ширина ${entry.frame.h}/${entry.frame.w} соответствует виду сбоку, а не плоскому виду сверху 40/144`
            );
        }
    }
    assert.ok(
        Object.keys(level1Json.frames).every((name) => !name.startsWith('crate_gun')),
        'верхние кадры crate_gun_* удалены из level1.json'
    );
});

test('OBJECT_VIEW.weaponBench и кадр upgrade_station: level1/upgrade_station с height=WEAPON_BENCH_HEIGHT без displaySize', () => {
    const station = level1Json.frames.upgrade_station;
    assert.ok(station !== undefined, 'кадр upgrade_station есть в level1.json');
    assert.equal(station.frame.w, 352);
    assert.equal(station.frame.h, 220);

    const spec = OBJECT_VIEW.weaponBench;
    assert.ok(spec !== undefined, 'OBJECT_VIEW содержит запись weaponBench');
    assert.equal(spec.texture, 'level1');
    assert.equal(spec.frame, 'upgrade_station');
    assert.equal(spec.height, WEAPON_BENCH_HEIGHT);
    assert.equal(spec.height, 120);
    assert.equal(spec.displaySize, undefined, 'используется height (uniform scale), а не квадратный displaySize');
    assert.equal(spec.depth, DEPTHS.worldObject);
    assert.equal(spec.tint, undefined);
});
