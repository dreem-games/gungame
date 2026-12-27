import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { WEAPON_IDS } from '../../../shared/weapons.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const heroFrame = await loadSrcModule<typeof import('../../../src/player/heroFrame.ts')>('src/player/heroFrame.ts');

type FakeSprite = {
    frame: { name: string };
    originX: number;
    originY: number;
    frameCalls: string[];
    setFrame(key: string): FakeSprite;
    setOrigin(x: number, y: number): FakeSprite;
};

function makeSprite(name = 'hero'): FakeSprite {
    const s: FakeSprite = {
        frame: { name },
        originX: 0.5,
        originY: 0.5,
        frameCalls: [],
        setFrame(key) {
            s.frameCalls.push(key);
            s.frame = { name: key };
            return s;
        },
        setOrigin(x, y) {
            s.originX = x;
            s.originY = y;
            return s;
        }
    };
    return s;
}

test('атлас hero.json содержит ровно 30 кадров рига: базы, 4 рукава, 2 перчатки, 6 оружия и 16 смертей с точными размерами', () => {
    const { DEAD_FRAMES, DEAD_FRAMES_MASKED, heroArmFrames, heroGloveFrameKey, weaponFrameKey } = heroFrame;
    const json = JSON.parse(
        readFileSync(new URL('../../../public/assets/texture/hero.json', import.meta.url), 'utf8')
    ) as { frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }> };

    const livingFrames = [
        'hero',
        'hero_m',
        heroArmFrames(0).armU,
        heroArmFrames(0).armB,
        heroArmFrames(1).armU,
        heroArmFrames(1).armB,
        heroGloveFrameKey(0),
        heroGloveFrameKey(1),
        ...WEAPON_IDS.map((id) => weaponFrameKey(id))
    ];
    const deadFrames = [...DEAD_FRAMES, ...DEAD_FRAMES_MASKED];
    const upWeaponFrames = [
        weaponFrameKey('rifle', true),
        weaponFrameKey('assaultRifle', true),
        weaponFrameKey('shotgun', true)
    ];
    const allExpected = [...livingFrames, ...upWeaponFrames, ...deadFrames];
    assert.equal(allExpected.length, 30);
    assert.equal(new Set(allExpected).size, 30, 'все 30 имён кадров уникальны');
    assert.deepEqual(
        new Set(Object.keys(json.frames)),
        new Set(allExpected),
        'hero.json совпадает с ключами кода 1-в-1'
    );

    for (const key of livingFrames) {
        const f = json.frames[key].frame;
        assert.deepEqual([f.w, f.h], [212, 152], `живой слой ${key} имеет размер 212x152`);
    }
    for (const key of deadFrames) {
        const f = json.frames[key].frame;
        assert.deepEqual([f.w, f.h], [256, 187], `кадр смерти ${key} имеет размер 256x187`);
    }
    // Оружие различается по кадрам:
    assert.equal(new Set(WEAPON_IDS.map((id) => weaponFrameKey(id))).size, 3);
});

test('heroFrameKey и setHeroFrame: живой слой только hero/hero_m, смерть — 16 вариантов с origin и идемпотентностью', () => {
    const { heroFrameKey, setHeroFrame, HERO_ORIGIN, HERO_DEAD_ORIGIN, DEAD_FRAMES, DEAD_FRAMES_MASKED } = heroFrame;

    assert.equal(heroFrameKey({ isDead: false }), 'hero');
    assert.equal(heroFrameKey({ isDead: false, skinVariant: 0 }), 'hero');
    assert.equal(heroFrameKey({ isDead: false, skinVariant: 1 }), 'hero_m');

    for (let i = 0; i < 8; i++) {
        assert.equal(heroFrameKey({ isDead: true, deadVariant: i, skinVariant: 0 }), DEAD_FRAMES[i]);
        assert.equal(heroFrameKey({ isDead: true, deadVariant: i, skinVariant: 1 }), DEAD_FRAMES_MASKED[i]);
    }
    assert.equal(heroFrameKey({ isDead: true, deadVariant: 8 }), DEAD_FRAMES[0], 'индекс по модулю 8');
    assert.equal(heroFrameKey({ isDead: true, deadVariant: -1 }), DEAD_FRAMES[7], 'отрицательный индекс по модулю');
    assert.equal(heroFrameKey({ isDead: true, deadVariant: Number.NaN }), DEAD_FRAMES[0], 'NaN безопасен');

    const sprite = makeSprite('hero');
    setHeroFrame(sprite, { isDead: false });
    assert.equal(sprite.frameCalls.length, 0, 'совпадающий кадр hero не дёргает setFrame');
    assert.deepEqual([sprite.originX, sprite.originY], [HERO_ORIGIN.x, HERO_ORIGIN.y]);

    setHeroFrame(sprite, { isDead: false });
    assert.equal(sprite.frameCalls.length, 0, 'повтор идемпотентен');

    setHeroFrame(sprite, { isDead: true, deadVariant: 3, skinVariant: 1 });
    assert.deepEqual(sprite.frameCalls, [DEAD_FRAMES_MASKED[3]]);
    assert.deepEqual([sprite.originX, sprite.originY], [HERO_DEAD_ORIGIN.x, HERO_DEAD_ORIGIN.y]);

    setHeroFrame(sprite, { isDead: true, deadVariant: 3, skinVariant: 1 });
    assert.equal(sprite.frameCalls.length, 1, 'повтор смерти без лишнего setFrame');

    setHeroFrame(sprite, { isDead: false, skinVariant: 1 });
    assert.deepEqual(sprite.frameCalls, [DEAD_FRAMES_MASKED[3], 'hero_m']);
    assert.deepEqual([sprite.originX, sprite.originY], [HERO_ORIGIN.x, HERO_ORIGIN.y]);
});

test('pickSkinVariant и pickDeadVariant детерминированы, стабильны на смерть и дают оба скина', () => {
    const { pickSkinVariant, pickDeadVariant } = heroFrame;
    const skins = new Set<number>();
    for (let i = 0; i < 30; i++) {
        const id = `p${i}`;
        const s = pickSkinVariant(id);
        assert.ok(s === 0 || s === 1);
        assert.equal(pickSkinVariant(id), s);
        skins.add(s);
        assert.equal(pickDeadVariant(id, 5), pickDeadVariant(id, 5));
        assert.ok(pickDeadVariant(id, 5) >= 0 && pickDeadVariant(id, 5) < 8);
    }
    assert.deepEqual([...skins].toSorted(), [0, 1], 'среди 30 игроков есть оба скина');
});
