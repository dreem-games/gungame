import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { loadSrcModule } from './srcModuleLoader.ts';

const { OBJECT_VIEW } = await loadSrcModule<typeof import('../../../src/view/objectView.ts')>('src/view/objectView.ts');
const { DEPTHS } = await loadSrcModule<typeof import('../../../src/view/depths.ts')>('src/view/depths.ts');

test('глубина бочки: 1.9 — строго выше ног (heroLegs 1.8) и ниже рук зомби (1.99) и тел (2)', () => {
    assert.equal(DEPTHS.barrel, 1.9);
    assert.equal(DEPTHS.heroLegs, 1.8);
    assert.ok(DEPTHS.heroLegs < DEPTHS.barrel);
    assert.ok(DEPTHS.barrel < DEPTHS.zombieArms);
    assert.ok(DEPTHS.barrel < DEPTHS.heroAndProjectile);

    assert.ok(DEPTHS.barrel > DEPTHS.shell, 'бочка выше гильз');
    assert.ok(DEPTHS.barrel > DEPTHS.bloodObject, 'бочка выше крови на ящиках');
    assert.ok(DEPTHS.barrel < DEPTHS.bloodPierce, 'струи крови пробития поверх бочки');
    assert.ok(DEPTHS.barrel < DEPTHS.fxDebris, 'осколки поверх бочки');
    assert.ok(DEPTHS.barrel < DEPTHS.fireFlame, 'пламя поверх бочки');
    assert.ok(DEPTHS.barrel < DEPTHS.explosion, 'взрывы поверх бочки');
});

test('OBJECT_VIEW.barrel.depth использует DEPTHS.barrel, остальные предметы остаются на прежних слоях', () => {
    assert.equal(OBJECT_VIEW.barrel.depth, DEPTHS.barrel);
    assert.ok(OBJECT_VIEW.barrel.depth > DEPTHS.heroLegs);

    assert.equal(OBJECT_VIEW.box.depth, DEPTHS.worldObject);
    assert.equal(OBJECT_VIEW.bunker.depth, DEPTHS.worldObject);
    assert.equal(OBJECT_VIEW.oilTank.depth, DEPTHS.worldObject);
    assert.equal(OBJECT_VIEW.thinWall.depth, DEPTHS.worldObject);
    assert.equal(OBJECT_VIEW.weaponBench.depth, DEPTHS.worldObject);
    assert.equal(OBJECT_VIEW.projectile.depth, DEPTHS.heroAndProjectile);
});

test('zombieBossView ставит ноги legL/legR на DEPTHS.heroLegs (под бочкой)', () => {
    const bossViewPath = fileURLToPath(new URL('../../../src/view/zombieBossView.ts', import.meta.url));
    const source = fs.readFileSync(bossViewPath, 'utf8');
    assert.match(source, /this\.legL[\s\S]*?\.setDepth\(DEPTHS\.heroLegs\)/);
    assert.match(source, /this\.legR[\s\S]*?\.setDepth\(DEPTHS\.heroLegs\)/);
    assert.ok(OBJECT_VIEW.barrel.depth > DEPTHS.heroLegs);
});
