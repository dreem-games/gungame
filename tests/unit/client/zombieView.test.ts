import assert from 'node:assert/strict';
import { test } from 'node:test';

import type Phaser from 'phaser';

import {
    ZOMBIE_BITE_ANIM_MS,
    ZOMBIE_CORPSE_ANGLE_JITTER_RAD,
    ZOMBIE_CORPSE_SCALE,
    ZOMBIE_CORPSE_WEBP_HEIGHT,
    ZOMBIE_CORPSE_WEBP_WIDTH,
    ZOMBIE_WINDUP_MS
} from '../../../shared/constants.ts';
import type { ColliderShape } from '../../../shared/geometry.ts';
import type { GameEvent, PlayerState } from '../../../shared/protocol.ts';
import { DEPTHS } from '../../../src/view/depths.ts';
import type { EffectsManager } from '../../../src/view/effectsManager.ts';
import { computeZombieCorpsePose } from '../../../src/view/zombieAnim.ts';
import type * as ZombieVariantsModule from '../../../src/view/zombieVariants.ts';
import type { ZombieView, ZombieViewDeps } from '../../../src/view/zombieView.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

type ZombieViewModule = typeof import('../../../src/view/zombieView.ts');
const { ZombieView: ZombieViewClass } = await loadSrcModule<ZombieViewModule>('src/view/zombieView.ts');
const variantsMod = await loadSrcModule<typeof ZombieVariantsModule>('src/view/zombieVariants.ts');

interface MockImage {
    texture: string;
    x: number;
    y: number;
    rotation: number;
    originX: number;
    originY: number;
    displayWidth: number;
    displayHeight: number;
    scaleX: number;
    scaleY: number;
    alpha: number;
    visible: boolean;
    flipY: boolean;
    flipX: boolean; // метод setFlipX намеренно НЕ реализован — любая попытка flipX трупа упадёт в тесте
    depth: number;
    name: string;
    destroyed: boolean;
    setOrigin(x: number, y: number): MockImage;
    setDisplaySize(w: number, h: number): MockImage;
    setScale(s: number): MockImage;
    setTexture(key: string): MockImage;
    setPosition(x: number, y: number): MockImage;
    setRotation(r: number): MockImage;
    setAlpha(a: number): MockImage;
    setVisible(v: boolean): MockImage;
    setFlipY(v: boolean): MockImage;
    setDepth(d: number): MockImage;
    setName(n: string): MockImage;
    destroy(): void;
}

interface SoundCall {
    key: string;
    volume: number;
    rate?: number;
}

function makeImage(texture: string): MockImage {
    const img: MockImage = {
        texture,
        x: 0,
        y: 0,
        rotation: 0,
        originX: 0.5,
        originY: 0.5,
        displayWidth: 0,
        displayHeight: 0,
        scaleX: 1,
        scaleY: 1,
        alpha: 1,
        visible: true,
        flipY: false,
        flipX: false,
        depth: 0,
        name: '',
        destroyed: false,
        setOrigin(x, y) {
            img.originX = x;
            img.originY = y;
            return img;
        },
        setDisplaySize(w, h) {
            img.displayWidth = w;
            img.displayHeight = h;
            return img;
        },
        setScale(s) {
            img.scaleX = s;
            img.scaleY = s;
            return img;
        },
        setTexture(key) {
            img.texture = key;
            return img;
        },
        setPosition(x, y) {
            img.x = x;
            img.y = y;
            return img;
        },
        setRotation(r) {
            img.rotation = r;
            return img;
        },
        setAlpha(a) {
            img.alpha = a;
            return img;
        },
        setVisible(v) {
            img.visible = v;
            return img;
        },
        setFlipY(v) {
            img.flipY = v;
            return img;
        },
        setDepth(d) {
            img.depth = d;
            return img;
        },
        setName(n) {
            img.name = n;
            return img;
        },
        destroy() {
            img.destroyed = true;
        }
    };
    return img;
}

function setup(heroPos = { x: 1000, y: 2000 }, colliders: readonly ColliderShape[] = []) {
    const images: MockImage[] = [];
    const graphics: object[] = [];
    const scene = {
        textures: { exists: () => true },
        add: {
            image(_x: number, _y: number, texture: string) {
                const img = makeImage(texture);
                images.push(img);
                return img;
            },
            graphics() {
                const g = {};
                graphics.push(g);
                return g;
            }
        }
    };
    const bloodBatches: GameEvent[][] = [];
    const sounds: SoundCall[] = [];
    const effects = {
        handleEvents(events: readonly GameEvent[]) {
            bloodBatches.push(events.map((e) => ({ ...e })));
        }
    } as unknown as EffectsManager;
    const deps: ZombieViewDeps = {
        effects,
        playSound: (key, volume, rate) => {
            sounds.push({ key, volume, ...(rate !== undefined ? { rate } : {}) });
        },
        getHeroPos: () => heroPos,
        getSelfId: () => 'p1',
        getColliders: () => colliders
    };
    const view: ZombieView = new ZombieViewClass(scene as unknown as Phaser.Scene, 'zombie-1', deps);
    return { view, images, graphics, bloodBatches, sounds };
}

const baseState = { id: 'zombie-1', x: 1000, y: 2000, rotation: 0.4, hp: 100, isDead: false, teleportSeq: 1 };

function livingSix(view: ZombieView): Phaser.GameObjects.Image[] {
    return [view.armU, view.armL, view.torso, view.head, view.legL, view.legR];
}

test('ZombieView живой: до update слои a, после update baseState (вариант b) 6 живых частей видны, труп и каска скрыты, 8 Image', () => {
    const { view, images, graphics } = setup();
    assert.equal(images.length, 8, '4 живых слоя + труп + 2 ноги + 1 каска (скрыта) = 8 Image на ZombieView');
    assert.deepEqual(
        images.slice(0, 4).map((i) => i.texture),
        ['zombie-arm-u', 'zombie-arm-l', 'zombie-torso', 'zombie-head'],
        'до первого update первые четыре текстуры варианта a'
    );
    assert.equal(view.corpse.visible, false, 'у живого зомби Image трупа скрыт');
    assert.equal(view.corpse.originX, 0.5);
    assert.equal(view.corpse.originY, 0.5);
    assert.equal(view.helmet.visible, false, 'до смерти каска скрыта');
    assert.equal(DEPTHS.zombieCorpse, 0.75, 'глубина трупа закреплена литералом 0.75');
    assert.equal(view.corpse.depth, 0.75);
    assert.ok(
        DEPTHS.oilPuddle < view.corpse.depth &&
            DEPTHS.scorch < view.corpse.depth &&
            view.corpse.depth < DEPTHS.worldObject &&
            view.corpse.depth < DEPTHS.shell &&
            view.corpse.depth < DEPTHS.zombieArms,
        'труп выше луж/копоти и строго ниже ящиков (1), гильз (1.5) и живых слоёв'
    );
    assert.deepEqual(
        images.map((i) => i.depth),
        [
            DEPTHS.zombieArms,
            DEPTHS.zombieArms,
            DEPTHS.heroAndProjectile,
            DEPTHS.zombieHead,
            DEPTHS.zombieCorpse,
            DEPTHS.heroLegs,
            DEPTHS.heroLegs,
            DEPTHS.zombieHelmet
        ]
    );

    view.update(baseState, 1 / 60, 1000);
    assert.equal(variantsMod.pickZombieVariantId('zombie-1', 1), 'b');
    assert.deepEqual(
        images.slice(0, 4).map((i) => i.texture),
        ['zombie-b-arm-u', 'zombie-b-arm-l', 'zombie-b-torso', 'zombie-b-head'],
        'после update вариант b ставит свои текстуры'
    );
    const expectedParts = variantsMod.computeZombieVariantLivingParts('zombie-1', 1);
    const livingImgs = [view.armU, view.armL, view.torso, view.head] as unknown as MockImage[];
    (['armU', 'armL', 'torso', 'head'] as const).forEach((key, idx) => {
        const spec = expectedParts[key];
        const img = livingImgs[idx];
        assert.equal(img.originX, spec.originX);
        assert.equal(img.originY, spec.originY);
        assert.equal(img.displayWidth, spec.displayWidth);
        assert.equal(img.displayHeight, spec.displayHeight);
        assert.equal(img.visible, true);
        assert.equal(img.alpha, 1);
        assert.ok(Math.hypot(img.x - 1000, img.y - 2000) < 60);
    });
    for (const leg of [view.legL, view.legR] as unknown as MockImage[]) {
        assert.equal(leg.visible, true, 'ноги видны у живого зомби');
        assert.equal(leg.originX, 0.125);
        assert.equal(leg.originY, 0.5);
        assert.equal(leg.texture, 'zombie-leg');
        assert.equal(leg.depth, DEPTHS.heroLegs);
        assert.equal(leg.scaleX, leg.scaleY);
        assert.ok(leg.scaleX >= 0.6 && leg.scaleX <= 1.6);
    }
    assert.equal(view.corpse.visible, false);
    assert.equal(view.helmet.visible, false, 'у живого b отдельной каски нет');
    assert.equal(graphics.length, 0, 'ZombieView не создаёт ни одного Graphics');
});

test('ZombieView: попадание по HP у живого даёт только кровь без звука, красного кольца и HP-бара', () => {
    const { view, graphics, bloodBatches, sounds } = setup();
    view.update(baseState, 1 / 60, 1000);
    view.update({ ...baseState, hp: 65 }, 1 / 60, 1033);
    assert.equal(bloodBatches.length, 1);
    assert.equal(graphics.length, 0);
    assert.equal(sounds.length, 0);
    assert.equal(view.corpse.visible, false);
    view.update({ ...baseState, hp: 40 }, 1 / 60, 1100);
    view.update({ ...baseState, hp: 40 }, 1 / 60, 1200);
    assert.equal(bloodBatches.length, 2, 'брызги только при снижении HP, без повторов на том же HP');
    assert.equal(graphics.length, 0, 'после окна попадания Graphics по-прежнему не создаются');
});

test('ZombieView вход в труп варианта a (zombie-1, seq=0): труп a 0.363 не гаснет часами, 6 слоёв скрыты, крик и кровь ровно 1 раз', () => {
    const { view, bloodBatches, sounds } = setup({ x: 1020, y: 2010 });
    const r0 = { ...baseState, teleportSeq: 0 };
    assert.equal(variantsMod.pickZombieVariantId('zombie-1', 0), 'a');
    view.update(r0, 1 / 60, 1000);
    view.queueBite(1010); // незавершённый замах в очереди должен быть очищен при смерти

    const dead = { ...r0, x: 1020, y: 2010, hp: 0, isDead: true };
    const bloodBeforeDeath = bloodBatches.length;
    view.update(dead, 1 / 60, 1020);
    assert.equal(view.corpse.visible, true, 'труп сразу показан');
    assert.equal(view.corpse.alpha, 1, 'alpha трупа = 1 без затухания');
    assert.equal(view.corpse.x, 1020);
    assert.equal(view.corpse.y, 2010);
    assert.equal(view.corpse.flipX, false, 'голова трупа не зеркалится по X');
    assert.equal(ZOMBIE_CORPSE_SCALE, 0.363);
    assert.equal(ZOMBIE_CORPSE_WEBP_WIDTH, 576);
    assert.equal(ZOMBIE_CORPSE_WEBP_HEIGHT, 330);
    assert.equal(view.corpse.scaleX, 0.363);
    assert.equal(view.corpse.scaleY, 0.363, 'равномерный масштаб X == Y');
    assert.ok(
        Math.abs(ZOMBIE_CORPSE_WEBP_WIDTH * view.corpse.scaleX - 209.088) < 1e-9,
        'мировая ширина кадра 209.088 px'
    );
    assert.ok(
        Math.abs(ZOMBIE_CORPSE_WEBP_HEIGHT * view.corpse.scaleY - 119.79) < 1e-9,
        'мировая высота кадра 119.79 px'
    );
    const cImg = view.corpse as unknown as MockImage;
    assert.equal(cImg.texture, 'zombie-corpse-1', 'zombie-1, seq=0 явно даёт позу idx=0 → zombie-corpse-1');
    assert.equal(ZOMBIE_CORPSE_ANGLE_JITTER_RAD, 0.18);
    assert.ok(Math.abs(view.corpse.rotation - 0.4) <= 0.18 + 1e-9);
    const expectedPose = computeZombieCorpsePose('zombie-1', 0);
    assert.equal(variantsMod.computeZombieVariantCorpse('zombie-1', 0).textureKey, 'zombie-corpse-1');
    assert.equal(variantsMod.computeZombieVariantCorpse('zombie-1', 4).textureKey, 'zombie-corpse-2');
    assert.equal(view.corpse.flipY, expectedPose.flipY);
    assert.ok(Math.abs(view.corpse.rotation - (0.4 + expectedPose.angleOffsetRad)) < 1e-9);
    for (const part of livingSix(view)) {
        assert.equal(part.visible, false, 'все 6 живых слоёв (4 + 2 ноги) скрыты в режиме трупа');
    }
    assert.equal(view.helmet.visible, false, 'у варианта a нет отдельной летящей каски');
    assert.equal(sounds.filter((s) => s.key === 'zombie_scream').length, 1);
    assert.ok(!sounds.some((s) => s.key === 'zombie_growl' || s.key === 'impact_flesh'));
    assert.ok(bloodBatches.length > bloodBeforeDeath);
    assert.equal(bloodBatches.length, bloodBeforeDeath + 1);
    const deathBloodEvents = bloodBatches.at(-1) ?? [];
    assert.ok(deathBloodEvents.length > 0);
    assert.ok(deathBloodEvents.every((e) => e.type === 'playerDamaged' && e.id === 'zombie-1'));
    const bloodAfterDeath = bloodBatches.length;
    const corpseRot = view.corpse.rotation;

    for (const laterMs of [1020 + 10_000, 1020 + 29_000, 1020 + 60_000]) {
        view.update({ ...dead, x: 1020, y: 2010 }, 10, laterMs);
        assert.equal(view.corpse.visible, true);
        assert.equal(view.corpse.alpha, 1, `alpha=1 спустя ${laterMs - 1020} мс`);
        assert.equal(view.corpse.rotation, corpseRot, 'угол трупа неподвижен');
        assert.equal(view.corpse.x, 1020);
        assert.equal(view.corpse.y, 2010);
        assert.equal(view.helmet.visible, false);
    }
    assert.equal(sounds.filter((s) => s.key === 'zombie_scream').length, 1);
    assert.equal(bloodBatches.length, bloodAfterDeath);

    view.queueBite(62_000);
    view.update(dead, 1 / 60, 62_010);
    assert.ok(!sounds.some((s) => s.key === 'zombie_growl' || s.key === 'impact_flesh'));
});

test('ZombieView труп варианта b (zombie-1, seq=1): своя поза b с масштабом 202.5/bodyWidthPx, без каски, крик и кровь один раз', () => {
    const { view, bloodBatches, sounds } = setup({ x: 1000, y: 2000 });
    view.update(baseState, 1 / 60, 1000);
    view.update({ ...baseState, hp: 0, isDead: true }, 1 / 60, 1100);
    const expected = variantsMod.computeZombieVariantCorpse('zombie-1', 1);
    assert.equal(variantsMod.pickZombieVariantId('zombie-1', 1), 'b');
    assert.ok(expected.textureKey === 'zombie-b-corpse-1' || expected.textureKey === 'zombie-b-corpse-2');
    const cImg = view.corpse as unknown as MockImage;
    assert.equal(view.corpse.visible, true);
    assert.equal(cImg.texture, expected.textureKey);
    assert.equal(view.corpse.scaleX, expected.scale);
    assert.equal(view.corpse.scaleY, expected.scale);
    assert.equal(view.corpse.flipY, expected.flipY);
    assert.ok(Math.abs(view.corpse.rotation - (0.4 + expected.angleOffsetRad)) < 1e-9);
    assert.ok(Math.abs(view.corpse.scaleX - 202.5 / (expected.poseIndex === 0 ? 471 : 494)) < 1e-12);
    assert.equal(view.helmet.visible, false, 'вариант b не роняет отдельную каску');
    assert.equal(sounds.filter((s) => s.key === 'zombie_scream').length, 1);
    assert.equal(bloodBatches.length, 1);
    for (const part of livingSix(view)) assert.equal(part.visible, false);
});

test('ZombieView cHelmet (zombie-1, seq=3): живой с zombie-c-head-h, на виденной смерти каска летит и ложится, без второго крика', () => {
    const { view, bloodBatches, sounds } = setup();
    const r = { ...baseState, teleportSeq: 3, rotation: 0 };
    assert.equal(variantsMod.pickZombieVariantId('zombie-1', 3), 'cHelmet');
    view.update(r, 1 / 60, 1000);
    assert.equal((view.head as unknown as MockImage).texture, 'zombie-c-head-h', 'живой cHelmet носит голову с каской');
    assert.equal(view.helmet.visible, false, 'у живого отдельный спрайт каски скрыт — каска уже на голове');

    view.update({ ...r, hp: 0, isDead: true }, 1 / 60, 1100);
    assert.equal(view.corpse.visible, true);
    assert.ok((view.corpse as unknown as MockImage).texture.startsWith('zombie-c-corpse-'), 'труп c бесшлемный');
    assert.equal(view.helmet.visible, true, 'одна отлетевшая каска видна');
    assert.equal(imagesVisibleHelmets(view), 1, 'ровно одна видимая каска');
    assert.equal(view.helmet.depth, DEPTHS.fxDebris, 'во время полёта каска на глубине fxDebris');
    const hx0 = view.helmet.x;
    const hy0 = view.helmet.y;
    view.update({ ...r, hp: 0, isDead: true }, 1 / 60, 1100 + 760);
    assert.equal(view.helmet.depth, DEPTHS.zombieHelmet, 'после посадки глубина DEPTHS.zombieHelmet');
    assert.equal(view.helmet.scaleX, 0.5);
    assert.ok(Math.hypot(view.helmet.x - hx0, view.helmet.y - hy0) > 10, 'каска отлетела от головы');
    const landedX = view.helmet.x;
    const landedY = view.helmet.y;
    const landedRot = view.helmet.rotation;
    view.update({ ...r, hp: 0, isDead: true }, 1 / 60, 1100 + 60_000);
    assert.equal(view.helmet.visible, true, 'без TTL каска лежит, пока лежит труп');
    assert.equal(view.helmet.x, landedX);
    assert.equal(view.helmet.y, landedY);
    assert.equal(view.helmet.rotation, landedRot);
    assert.equal(sounds.filter((s) => s.key === 'zombie_scream').length, 1);
    assert.equal(bloodBatches.length, 1);
});

function imagesVisibleHelmets(view: ZombieView): number {
    return [view.helmet].filter((h) => h.visible && (h as unknown as MockImage).texture === 'zombie-helmet').length;
}

test('ZombieView появление сразу мёртвым: (1,3) cHelmet сразу с лежащей каской без полёта/крика/крови; поздний dead→dead нового seq без звука', () => {
    const { view, graphics, bloodBatches, sounds } = setup();
    const dead = { ...baseState, hp: 0, isDead: true, teleportSeq: 3, rotation: 0 };
    view.update(dead, 1 / 60, 5000);
    assert.equal(view.corpse.visible, true);
    assert.equal(view.corpse.alpha, 1);
    assert.equal(view.helmet.visible, true, 'первый dead (1,3) сразу с лежащей каской');
    assert.equal(view.helmet.depth, DEPTHS.zombieHelmet, 'поздний наблюдатель получает каску сразу в финальной точке');
    assert.equal(view.helmet.scaleX, 0.5);
    assert.equal(sounds.length, 0, 'крик смерти не играет, если зомби уже был мёртв при появлении');
    assert.equal(bloodBatches.length, 0, 'смертельная порция крови не повторяется для вошедшего позже игрока');
    const expected = variantsMod.computeZombieVariantCorpse('zombie-1', 3);
    assert.equal((view.corpse as unknown as MockImage).texture, expected.textureKey);
    assert.equal(view.corpse.scaleX, expected.scale);
    for (const part of livingSix(view)) assert.equal(part.visible, false);
    const hx = view.helmet.x;
    const hy = view.helmet.y;

    view.update({ ...dead, hp: 0, isDead: true }, 1 / 60, 5200);
    assert.equal(sounds.length, 0);
    assert.equal(bloodBatches.length, 0);
    assert.equal(graphics.length, 0);
    assert.equal(view.helmet.x, hx, 'у поздней каски нет анимации полёта — позиция не меняется');
    assert.equal(view.helmet.y, hy);

    // dead→dead с другим (даже уменьшенным) teleportSeq — сброс жизни, новая поза трупа, без крика/крови/полёта.
    view.update({ ...dead, teleportSeq: 1 }, 1 / 60, 5300); // seq 1 → вариант b (без каски)
    assert.equal(sounds.length, 0, 'dead→dead нового seq без крика');
    assert.equal(bloodBatches.length, 0, 'dead→dead нового seq без крови');
    assert.equal(view.helmet.visible, false, 'у трупа b каска скрыта');
    assert.equal(
        (view.corpse as unknown as MockImage).texture,
        variantsMod.computeZombieVariantCorpse('zombie-1', 1).textureKey
    );

    view.update({ ...dead, teleportSeq: 7 }, 1 / 60, 5400); // 1-1+7=7 → mod 4 = 3 → cHelmet
    assert.equal(variantsMod.pickZombieVariantId('zombie-1', 7), 'cHelmet');
    assert.equal(sounds.length, 0);
    assert.equal(bloodBatches.length, 0);
    assert.equal(view.helmet.visible, true, 'поздний cHelmet труп сразу с каской');
    assert.equal(view.helmet.depth, DEPTHS.zombieHelmet);
});

test('ZombieView респавн слота новой волной и same-seq dead→alive: труп и каска скрыты, без фантомной крови, новая виденная смерть снова кричит', () => {
    const { view, graphics, bloodBatches, sounds } = setup({ x: 1000, y: 2000 });
    // Начнём с cHelmet (seq=3), чтобы проверить скрытие и трупа, и каски.
    const r3 = { ...baseState, teleportSeq: 3 };
    view.update(r3, 1 / 60, 1000);
    view.update({ ...r3, hp: 0, isDead: true }, 1 / 60, 1100);
    assert.equal(sounds.filter((s) => s.key === 'zombie_scream').length, 1);
    assert.equal(view.helmet.visible, true);
    const bloodAtDeath = bloodBatches.length;
    assert.ok(bloodAtDeath > 0);

    const revived = { ...r3, x: 1500, y: 2300, rotation: 1.1, hp: 100, isDead: false, teleportSeq: 4 }; // seq 4 → a
    assert.equal(variantsMod.pickZombieVariantId('zombie-1', 4), 'a');
    view.update(revived, 1 / 60, 2000);
    assert.equal(view.corpse.visible, false, 'при новой жизни труп скрыт');
    assert.equal(view.helmet.visible, false, 'при новой жизни каска скрыта');
    for (const part of livingSix(view)) {
        assert.equal(part.visible, true);
        assert.equal(part.alpha, 1);
    }
    for (const part of [view.armU, view.armL, view.torso, view.head]) {
        assert.ok(Math.hypot(part.x - 1500, part.y - 2300) < 90, 'живые слои сразу около новой серверной позиции');
    }
    assert.deepEqual(
        [view.armU, view.armL, view.torso, view.head].map((p) => (p as unknown as MockImage).texture),
        ['zombie-arm-u', 'zombie-arm-l', 'zombie-torso', 'zombie-head'],
        'вариант a на seq=4 ставит текстуры a'
    );
    assert.equal(bloodBatches.length, bloodAtDeath, 'скачок HP 0→100 на респавне не даёт фантомную кровь');
    assert.equal(graphics.length, 0);
    assert.equal(sounds.length, 1, 'респавн не играет крик смерти и звуки замаха');

    // Повторная виденная смерть в новой жизни — снова 1 крик и поза трупа нового teleportSeq.
    view.update({ ...revived, hp: 0, isDead: true }, 1 / 60, 3000);
    assert.equal(sounds.filter((s) => s.key === 'zombie_scream').length, 2);
    assert.equal(view.corpse.visible, true);
    assert.equal(
        (view.corpse as unknown as MockImage).texture,
        variantsMod.computeZombieVariantCorpse('zombie-1', 4).textureKey
    );
    assert.ok(bloodBatches.length > bloodAtDeath);

    // Same-seq dead→alive тоже даёт свежий живой показ без фантомной крови, и последующая виденная смерть снова кричит.
    const bloodBeforeSameSeqRevive = bloodBatches.length;
    view.update({ ...revived, hp: 100, isDead: false }, 1 / 60, 4100); // тот же teleportSeq=4
    assert.equal(view.corpse.visible, false);
    assert.equal(view.helmet.visible, false);
    for (const part of livingSix(view)) assert.equal(part.visible, true);
    assert.equal(bloodBatches.length, bloodBeforeSameSeqRevive, 'same-seq dead→alive не даёт фантомную кровь');
    view.update({ ...revived, hp: 0, isDead: true }, 1 / 60, 4200);
    assert.equal(sounds.filter((s) => s.key === 'zombie_scream').length, 3, 'виденная alive→dead снова озвучена');
    assert.equal(
        bloodBatches.length,
        bloodBeforeSameSeqRevive + 1,
        'виденная смерть после same-seq респавна даёт кровь'
    );
});

test('ZombieView: серверный zombieAttack стартует без INTERP_DELAY_MS — рык на замахе, impact_flesh (rate 0.88) на ZOMBIE_WINDUP_MS', () => {
    const { view, sounds } = setup({ x: 1000, y: 2000 });
    view.queueBite(1000);
    view.update(baseState, 1 / 60, 1016);
    assert.deepEqual(
        sounds.map((s) => s.key),
        ['zombie_growl']
    );
    view.update(baseState, 1 / 60, 1000 + ZOMBIE_WINDUP_MS - 5);
    assert.equal(sounds.filter((s) => s.key === 'impact_flesh').length, 0);
    view.update(baseState, 1 / 60, 1000 + ZOMBIE_WINDUP_MS + 5);
    assert.deepEqual(
        sounds.map((s) => s.key),
        ['zombie_growl', 'impact_flesh']
    );
    assert.equal(sounds[1].rate, 0.88);
    view.update(baseState, 1 / 60, 1000 + ZOMBIE_BITE_ANIM_MS + 50);
    assert.equal(sounds.length, 2);
});

test('ZombieView: очередь укусов ограничена 4, протухший после фона замах молчит, смена seq очищает очередь', () => {
    const overflow = setup({ x: 1000, y: 2000 });
    for (let i = 0; i < 10; i++) overflow.view.queueBite(1000);
    overflow.view.update(baseState, 1 / 60, 1005);
    assert.equal(overflow.sounds.filter((s) => s.key === 'zombie_growl').length, 4);
    overflow.view.update(baseState, 1 / 60, 1000 + ZOMBIE_WINDUP_MS + 10);
    assert.equal(overflow.sounds.filter((s) => s.key === 'impact_flesh').length, 4);

    const stale = setup();
    stale.view.queueBite(1000);
    stale.view.update(baseState, 1 / 60, 1500);
    assert.equal(stale.sounds.length, 0, 'протухший после фоновой вкладки замах молчит');

    // Активный замах старой жизни не доигрывает после смены teleportSeq.
    const switched = setup({ x: 1000, y: 2000 });
    switched.view.update(baseState, 1 / 60, 1000);
    switched.view.queueBite(1010);
    switched.view.update({ ...baseState, teleportSeq: 2, x: 5000, y: 5000 }, 1 / 60, 1015);
    assert.equal(switched.sounds.length, 0, 'очередь и активный укус сброшены сменой жизни — старый укус не звучит');
});

test('ZombieView destroy() уничтожает все 8 Image и идемпотентен; после destroy update isDead и queueBite не воскрешают каску и не играют звук', () => {
    const { view, images, graphics, sounds } = setup();
    view.destroy(); // destroy до первого dead — ни одна из 8 картинок не должна потом появиться
    assert.equal(images.length, 8);
    assert.ok(
        images.every((i) => i.destroyed),
        'все 8 Image (4 слоя + труп + 2 ноги + каска) уничтожены'
    );
    assert.equal(graphics.length, 0);
    view.destroy(); // повторный вызов безопасен
    assert.ok(images.every((i) => i.destroyed));
    view.update({ ...baseState, teleportSeq: 3, isDead: true, hp: 0 }, 1 / 60, 2000);
    view.queueBite(2001);
    assert.equal(images[7].visible, false, 'каска не воскресла после destroy()');
    assert.equal(images.filter((i) => !i.destroyed).length, 0, 'все 8 Image остаются уничтоженными');
    assert.equal(sounds.length, 0, 'после destroy() ни звук укуса, ни крик смерти не играют');

    // destroy() после показанной каски тоже уничтожает все 8 ровно по одному разу и гасит последующие update.
    const deadView = setup();
    deadView.view.update({ ...baseState, teleportSeq: 3 }, 1 / 60, 1000);
    deadView.view.update({ ...baseState, teleportSeq: 3, isDead: true, hp: 0 }, 1 / 60, 1100);
    assert.equal(deadView.images[7].visible, true);
    deadView.view.destroy();
    assert.ok(deadView.images.every((i) => i.destroyed));
    const helmetVisibleAfterDestroy = deadView.images[7].visible;
    deadView.view.update({ ...baseState, teleportSeq: 3, isDead: true, hp: 0 }, 1 / 60, 2000);
    deadView.view.queueBite(2001);
    assert.equal(deadView.images[7].visible, helmetVisibleAfterDestroy);
    assert.equal(deadView.sounds.filter((s) => s.key === 'zombie_scream').length, 1, 'новых звуков после destroy нет');
});

function makeCircleBarrel(id: string, x: number, y: number): ColliderShape {
    return { id, kind: 'circle', x, y, halfW: 0, halfH: 0, angle: 0, r: 64 };
}

function makeZombiePlayer(x: number, y: number, seq: number, isDead: boolean): PlayerState {
    return { id: 'zombie-1', x, y, vx: 0, vy: 0, rotation: 0, hp: isDead ? 0 : 50, isDead, teleportSeq: seq };
}

test('ZombieView каска: бочка перекрывает touch/сегмент маршрута в полёте (но не land) — перепроверка маршрута без скачка позиции', () => {
    const startSpec = variantsMod.computeZombieHelmetSpec({
        start: { x: 3000, y: 3000 },
        center: { x: 3000, y: 3000 },
        dirAngle: 0,
        startRot: 0,
        colliders: []
    });
    assert.ok(startSpec);
    assert.ok(Math.hypot(startSpec.land.x - 3165, startSpec.land.y - 3000) < 1e-5);
    assert.ok(Math.hypot(startSpec.touch.x - 3132, startSpec.touch.y - 3000) < 1e-5);

    // Бочка близ touch: перекрывает touch (и отрезок touch→land), но НЕ перекрывает land.
    const touchBarrel = makeCircleBarrel('barrel-touch', 3120, 2912);
    assert.equal(variantsMod.isZombieHelmetLandingClear(startSpec.land, [touchBarrel]), true, 'land свободна');
    assert.equal(
        variantsMod.isZombieHelmetRouteClear(startSpec, [touchBarrel]),
        false,
        'маршрут (touch/сегмент) перекрыт — старая проверка только по land его пропускала бы'
    );

    // Случай перекрытия именно отрезка touch→land при свободных land и touch (предикат общего маршрута).
    const longRoute = { touch: { x: 3000, y: 3000 }, land: { x: 3165, y: 3000 } };
    const segBarrel = makeCircleBarrel('barrel-seg', 3075, 2920);
    assert.equal(variantsMod.isZombieHelmetLandingClear(longRoute.land, [segBarrel]), true);
    assert.equal(variantsMod.isZombieHelmetLandingClear(longRoute.touch, [segBarrel]), true);
    assert.equal(
        variantsMod.isZombieHelmetRouteClear(longRoute, [segBarrel]),
        false,
        'отрезок touch→land перекрыт при свободных концах → маршрут нечист'
    );

    // Живая перепроверка в полёте: бочка ставится на 9-м кадре после смерти (полёт ещё идёт).
    const colliders: ColliderShape[] = [];
    const { view, bloodBatches, sounds } = setup({ x: 3000, y: 3000 }, colliders);
    try {
        const r = { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 100, isDead: false, teleportSeq: 3 }; // cHelmet
        view.update(r, 1 / 60, 990);
        view.noteImpact(
            { type: 'impact', id: 'zombie-1', x: 2970, y: 3000, surface: 'flesh' },
            [makeZombiePlayer(3000, 3000, 3, false)],
            1000
        );
        const dead = { ...r, hp: 0, isDead: true };
        view.update(dead, 1 / 60, 1000);
        assert.equal(view.helmet.depth, DEPTHS.fxDebris, 'полёт начался');

        let prevX = view.helmet.x;
        let prevY = view.helmet.y;
        let maxFrameStep = 0;
        let retargetStep = Number.NaN;
        for (let k = 1; k <= 70; k++) {
            if (k === 9) colliders.push(touchBarrel); // t = 1000 + 150 мс — середина полёта
            const t = 1000 + (k * 1000) / 60;
            view.update(dead, 1 / 60, t);
            assert.ok(
                Number.isFinite(view.helmet.x) &&
                    Number.isFinite(view.helmet.y) &&
                    Number.isFinite(view.helmet.rotation),
                `конечные координаты на кадре ${k}`
            );
            const step = Math.hypot(view.helmet.x - prevX, view.helmet.y - prevY);
            if (k === 9) retargetStep = step;
            maxFrameStep = Math.max(maxFrameStep, step);
            prevX = view.helmet.x;
            prevY = view.helmet.y;
        }
        assert.ok(Number.isFinite(retargetStep));
        assert.ok(retargetStep < 1e-6, `на кадре пересчёта дуги нет скачка позиции (шаг ${retargetStep})`);
        assert.ok(
            maxFrameStep < 60,
            `максимальный шаг позиции за кадр полёта умеренный без телепортов: ${maxFrameStep}`
        );
        assert.equal(view.helmet.visible, true);
        assert.equal(view.helmet.depth, DEPTHS.zombieHelmet, 'после пересчёта каска долетела и легла на землю');
        assert.equal(view.helmet.scaleX, 0.5);
        assert.equal(variantsMod.isZombieHelmetLandingClear({ x: view.helmet.x, y: view.helmet.y }, colliders), true);
        assert.ok(
            Math.hypot(view.helmet.x - 3165, view.helmet.y - 3000) > 1,
            'посадка пересчитана на новый маршрут, а не старый land'
        );
        assert.equal(sounds.filter((s) => s.key === 'zombie_scream').length, 1, 'повторного крика при пересчёте нет');
        assert.equal(bloodBatches.length, 1, 'повторной крови при пересчёте нет');

        // Защита от NaN/Infinity в таймерах/часах каски.
        view.update(dead, 1 / 60, Number.NaN);
        view.update(dead, 1 / 60, Number.POSITIVE_INFINITY);
        assert.ok(Number.isFinite(view.helmet.x) && Number.isFinite(view.helmet.y));
    } finally {
        view.destroy();
    }
});

test('ZombieView каска на земле после helmetLandedDone: стабильный land, переезд только при наезде на land и без повторного полёта', () => {
    const colliders: ColliderShape[] = [];
    const { view, bloodBatches, sounds } = setup({ x: 3000, y: 3000 }, colliders);
    try {
        const r = { id: 'zombie-1', x: 3000, y: 3000, rotation: 0, hp: 100, isDead: false, teleportSeq: 3 };
        view.update(r, 1 / 60, 990);
        view.noteImpact(
            { type: 'impact', id: 'zombie-1', x: 2970, y: 3000, surface: 'flesh' },
            [makeZombiePlayer(3000, 3000, 3, false)],
            1000
        );
        const dead = { ...r, hp: 0, isDead: true };
        view.update(dead, 1 / 60, 1000);
        view.update(dead, 1 / 60, 1000 + 800); // полёт завершён, helmetLandedDone = true
        assert.equal(view.helmet.depth, DEPTHS.zombieHelmet);
        const land0 = { x: view.helmet.x, y: view.helmet.y };
        assert.ok(Math.hypot(land0.x - 3165, land0.y - 3000) < 1e-5);

        // Бочка накрывает только touch (маршрут уже пройден) — на устоявшейся земле каска стоит на прежнем land.
        colliders.push(makeCircleBarrel('barrel-touch-only', 3120, 2912));
        view.update(dead, 1 / 60, 1850);
        assert.equal(view.helmet.x, land0.x, 'land не перекрыт — лежащая каска не сдвигается по пересчёту touch');
        assert.equal(view.helmet.y, land0.y);
        assert.equal(view.helmet.depth, DEPTHS.zombieHelmet);

        // Бочка наезжает прямо на land — каска сразу занимает новый свободный land без перезапуска полёта.
        colliders.push(makeCircleBarrel('barrel-on-land', land0.x, land0.y));
        view.update(dead, 1 / 60, 1900);
        assert.equal(view.helmet.visible, true);
        assert.equal(view.helmet.depth, DEPTHS.zombieHelmet, 'глубина остаётся наземной, без возврата в fxDebris');
        assert.equal(view.helmet.scaleX, 0.5);
        const land1 = { x: view.helmet.x, y: view.helmet.y };
        assert.equal(variantsMod.isZombieHelmetLandingClear(land1, colliders), true, 'новый land свободен от бочек');

        // Следующие кадры (в т.ч. внутри бывшего окна полёта 480 мс) каска уже лежит неподвижно на land1.
        for (const t of [1900 + 16, 1900 + 100, 1900 + 300, 1900 + 1000, 1900 + 60_000]) {
            view.update(dead, 1 / 60, t);
            assert.equal(view.helmet.x, land1.x);
            assert.equal(view.helmet.y, land1.y);
            assert.equal(view.helmet.depth, DEPTHS.zombieHelmet);
            assert.equal(view.helmet.scaleX, 0.5);
        }
        assert.equal(sounds.filter((s) => s.key === 'zombie_scream').length, 1);
        assert.equal(bloodBatches.length, 1);
    } finally {
        view.destroy();
    }
});

test('128 C: зомби шагает и оставляет каску у трупа', () => {
    const { view, images } = setup();
    const r = { ...baseState, teleportSeq: 3 };
    try {
        view.update(r, 1 / 60, 1000);
        assert.equal(images.filter((i) => i.visible && i.texture === 'zombie-leg').length, 2);
        view.update({ ...r, hp: 0, isDead: true }, 1 / 60, 1020);
        assert.ok(images.some((i) => i.visible && i.texture === 'zombie-helmet'));
    } finally {
        view.destroy();
    }
});
