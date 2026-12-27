import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { WEAPON_BENCH_HEIGHT } from '../../../shared/constants.ts';
import type { WeaponId } from '../../../shared/weapons.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { OBJECT_VIEW, crateGunFrame } =
    await loadSrcModule<typeof import('../../../src/view/objectView.ts')>('src/view/objectView.ts');
const { DEPTHS } = await loadSrcModule<typeof import('../../../src/view/depths.ts')>('src/view/depths.ts');

const level1Path = fileURLToPath(new URL('../../../public/assets/texture/level1.json', import.meta.url));
const level1Json = JSON.parse(fs.readFileSync(level1Path, 'utf8')) as {
    frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }>;
};

test('crateGunFrame: точный маппинг трёх weaponId × upgraded на 6 кадров level1 144×40', () => {
    const expected: Array<[WeaponId, boolean, string]> = [
        ['rifle', false, 'crate_gun_rifle'],
        ['rifle', true, 'crate_gun_rifle_up'],
        ['assaultRifle', false, 'crate_gun_smg'],
        ['assaultRifle', true, 'crate_gun_smg_up'],
        ['shotgun', false, 'crate_gun_shotgun'],
        ['shotgun', true, 'crate_gun_shotgun_up']
    ];
    for (const [weaponId, upgraded, frameName] of expected) {
        assert.equal(crateGunFrame(weaponId, upgraded), frameName, `${weaponId} upgraded=${upgraded}`);
        const entry = level1Json.frames[frameName];
        assert.ok(entry !== undefined, `кадр ${frameName} присутствует в level1.json`);
        assert.equal(entry.frame.w, 144, `${frameName}: ширина кадра 144`);
        assert.equal(entry.frame.h, 40, `${frameName}: высота кадра 40`);
    }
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
