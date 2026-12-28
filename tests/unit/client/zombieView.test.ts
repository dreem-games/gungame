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
import type { GameEvent } from '../../../shared/protocol.ts';
import { DEPTHS } from '../../../src/view/depths.ts';
import type { EffectsManager } from '../../../src/view/effectsManager.ts';
import { computeZombieCorpsePose } from '../../../src/view/zombieAnim.ts';
import type { ZombieView, ZombieViewDeps } from '../../../src/view/zombieView.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

type ZombieViewModule = typeof import('../../../src/view/zombieView.ts');
const { ZombieView: ZombieViewClass } = await loadSrcModule<ZombieViewModule>('src/view/zombieView.ts');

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

interface MockGraphics {
    rects: { x: number; y: number; w: number; h: number }[];
    circles: { x: number; y: number; r: number }[];
    depth: number;
    name: string;
    visible: boolean;
    destroyed: boolean;
    clear(): MockGraphics;
    fillStyle(color: number, alpha?: number): MockGraphics;
    fillRect(x: number, y: number, w: number, h: number): MockGraphics;
    fillCircle(x: number, y: number, r: number): MockGraphics;
    setDepth(d: number): MockGraphics;
    setName(n: string): MockGraphics;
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

function makeGraphics(): MockGraphics {
    const g: MockGraphics = {
        rects: [],
        circles: [],
        depth: 0,
        name: '',
        visible: true,
        destroyed: false,
        clear() {
            g.rects.length = 0;
            g.circles.length = 0;
            return g;
        },
        fillStyle() {
            return g;
        },
        fillRect(x, y, w, h) {
            g.rects.push({ x, y, w, h });
            return g;
        },
        fillCircle(x, y, r) {
            g.circles.push({ x, y, r });
            return g;
        },
        setDepth(d) {
            g.depth = d;
            return g;
        },
        setName(n) {
            g.name = n;
            return g;
        },
        destroy() {
            g.destroyed = true;
        }
    };
    return g;
}

function setup(heroPos = { x: 1000, y: 2000 }) {
    const images: MockImage[] = [];
    const graphics: MockGraphics[] = [];
    const scene = {
        textures: { exists: () => true },
        add: {
            image(_x: number, _y: number, texture: string) {
                const img = makeImage(texture);
                images.push(img);
                return img;
            },
            graphics() {
                const g = makeGraphics();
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
        getSelfId: () => 'p1'
    };
    const view: ZombieView = new ZombieViewClass(scene as unknown as Phaser.Scene, 'zombie-1', deps);
    return { view, images, graphics, bloodBatches, sounds };
}

const baseState = { id: 'zombie-1', x: 1000, y: 2000, rotation: 0.4, hp: 100, isDead: false, teleportSeq: 1 };

test('ZombieView живой: 4 слоя живого зомби + 1 скрытый Image трупа на земле, ровно один Graphics без HP-полоски', () => {
    const { view, images, graphics } = setup();
    assert.equal(images.length, 5);
    assert.deepEqual(
        images.slice(0, 4).map((i) => i.texture),
        ['zombie-arm-u', 'zombie-arm-l', 'zombie-torso', 'zombie-head']
    );
    assert.equal(view.corpse.visible, false, 'у живого зомби Image трупа скрыт');
    assert.equal(view.corpse.originX, 0.5);
    assert.equal(view.corpse.originY, 0.5);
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
        [DEPTHS.zombieArms, DEPTHS.zombieArms, DEPTHS.heroAndProjectile, DEPTHS.zombieHead, DEPTHS.zombieCorpse]
    );

    view.update(baseState, 1 / 60, 1000);
    for (const img of images.slice(0, 4)) {
        assert.equal(img.visible, true);
        assert.equal(img.alpha, 1);
        assert.ok(Math.hypot(img.x - 1000, img.y - 2000) < 60);
    }
    assert.equal(view.corpse.visible, false);
    assert.deepEqual(
        graphics.map((g) => g.name),
        ['zombieHitRing']
    );
    assert.ok(
        graphics.every((g) => g.rects.length === 0),
        'никаких прямоугольников HP-полоски'
    );
});

test('ZombieView: попадание по HP у живого даёт только кровь и кольцо без звука и без HP-бара', () => {
    const { view, graphics, bloodBatches, sounds } = setup();
    const hitRing = view.hitRing as unknown as MockGraphics;
    view.update(baseState, 1 / 60, 1000);
    view.update({ ...baseState, hp: 65 }, 1 / 60, 1033);
    assert.equal(bloodBatches.length, 1);
    assert.ok(hitRing.circles.length > 0);
    assert.equal(sounds.length, 0);
    assert.equal(view.corpse.visible, false);
    assert.deepEqual(
        graphics.map((g) => g.name),
        ['zombieHitRing']
    );
    view.update({ ...baseState, hp: 40 }, 1 / 60, 1100);
    view.update({ ...baseState, hp: 40 }, 1 / 60, 1200);
    assert.equal(hitRing.circles.length, 0);
});

test('ZombieView переход живой→мёртвый: труп виден с alpha=1 и не гаснет часами, слои скрыты, крик и кровь ровно 1 раз, очередь укусов пуста', () => {
    const { view, bloodBatches, sounds } = setup({ x: 1020, y: 2010 });
    view.update(baseState, 1 / 60, 1000);
    view.queueBite(1010); // незавершённый замах в очереди должен быть очищен при смерти

    const dead = { ...baseState, x: 1020, y: 2010, hp: 0, isDead: true };
    const bloodBeforeDeath = bloodBatches.length;
    view.update(dead, 1 / 60, 1020);
    assert.equal(view.corpse.visible, true, 'труп сразу показан');
    assert.equal(view.corpse.alpha, 1, 'alpha трупа = 1 без затухания');
    assert.equal(view.corpse.x, 1020);
    assert.equal(view.corpse.y, 2010);
    assert.equal(view.corpse.flipX, false, 'голова трупа не зеркалится по X (остаётся по стороне rotation)');
    assert.equal(ZOMBIE_CORPSE_SCALE, 0.3, 'ZOMBIE_CORPSE_SCALE закреплён литералом 0.3');
    assert.equal(ZOMBIE_CORPSE_WEBP_WIDTH, 576);
    assert.equal(ZOMBIE_CORPSE_WEBP_HEIGHT, 330);
    assert.equal(view.corpse.scaleX, 0.3);
    assert.equal(view.corpse.scaleY, 0.3, 'равномерный масштаб X == Y');
    assert.ok(Math.abs(ZOMBIE_CORPSE_WEBP_WIDTH * view.corpse.scaleX - 172.8) < 1e-9, 'мировая ширина кадра 172.8 px');
    assert.ok(Math.abs(ZOMBIE_CORPSE_WEBP_HEIGHT * view.corpse.scaleY - 99) < 1e-9, 'мировая высота кадра 99 px');
    const cImg = view.corpse as unknown as MockImage;
    assert.ok(cImg.texture === 'zombie-corpse-1' || cImg.texture === 'zombie-corpse-2');
    assert.equal(ZOMBIE_CORPSE_ANGLE_JITTER_RAD, 0.18, 'джиттер угла закреплён литералом 0.18 рад');
    assert.ok(
        Math.abs(view.corpse.rotation - 0.4) <= 0.18 + 1e-9,
        'разброс угла в пределах ±0.18 рад от серверного rotation'
    );
    const expectedPose = computeZombieCorpsePose('zombie-1', 1);
    assert.equal(cImg.texture, expectedPose.textureKey);
    assert.equal(view.corpse.flipY, expectedPose.flipY);
    assert.ok(Math.abs(view.corpse.rotation - (0.4 + expectedPose.angleOffsetRad)) < 1e-9);
    for (const part of [view.armU, view.armL, view.torso, view.head]) {
        assert.equal((part as unknown as MockImage).visible, false, '4 живых слоя скрыты в режиме трупа');
    }
    assert.equal(
        sounds.filter((s) => s.key === 'zombie_scream').length,
        1,
        'при переходе из жизни в смерть звучит ровно один zombie_scream'
    );
    assert.ok(
        !sounds.some((s) => s.key === 'zombie_growl' || s.key === 'impact_flesh'),
        'незавершённый укус не доигрывает звук в спину'
    );
    assert.ok(bloodBatches.length > bloodBeforeDeath, 'при смерти из живого состояния реально испускается кровь');
    assert.equal(bloodBatches.length, bloodBeforeDeath + 1, 'кровь при смерти эмитится ровно одной пачкой');
    const deathBloodEvents = bloodBatches.at(-1) ?? [];
    assert.ok(deathBloodEvents.length > 0, 'пачка крови смерти непустая');
    assert.ok(
        deathBloodEvents.every((e) => e.type === 'playerDamaged' && e.id === 'zombie-1'),
        'кровь смерти привязана к id погибшего зомби'
    );
    const bloodAfterDeath = bloodBatches.length;
    const corpseRot = view.corpse.rotation;

    // +10 с, +29 с и +60 с — труп продолжает лежать с alpha=1, без повторного звука/крови/изменения угла.
    for (const laterMs of [1020 + 10_000, 1020 + 29_000, 1020 + 60_000]) {
        view.update({ ...dead, x: 1020, y: 2010 }, 10, laterMs);
        assert.equal(view.corpse.visible, true);
        assert.equal(view.corpse.alpha, 1, `alpha=1 спустя ${laterMs - 1020} мс`);
        assert.equal(view.corpse.rotation, corpseRot, 'угол трупа неподвижен');
        assert.equal(view.corpse.x, 1020);
        assert.equal(view.corpse.y, 2010);
    }
    assert.equal(sounds.filter((s) => s.key === 'zombie_scream').length, 1, 'повторный крик смерти не играет');
    assert.equal(bloodBatches.length, bloodAfterDeath, 'кровь на трупе каждый кадр не спамится');

    // Уже мёртвый view игнорирует queueBite.
    view.queueBite(62_000);
    view.update(dead, 1 / 60, 62_010);
    assert.ok(!sounds.some((s) => s.key === 'zombie_growl' || s.key === 'impact_flesh'));
});

test('ZombieView появление сразу мёртвым (игрок подошёл к старому трупу): готовый труп сразу, БЕЗ звука смерти и без крови', () => {
    const { view, graphics, bloodBatches, sounds } = setup();
    view.update({ ...baseState, hp: 0, isDead: true, teleportSeq: 3 }, 1 / 60, 5000);
    assert.equal(view.corpse.visible, true);
    assert.equal(view.corpse.alpha, 1);
    assert.equal(sounds.length, 0, 'крик смерти не играет, если зомби уже был мёртв при появлении ZombieView');
    assert.equal(bloodBatches.length, 0, 'смертельная порция крови не повторяется для вошедшего позже игрока');
    assert.equal((view.corpse as unknown as MockImage).texture, computeZombieCorpsePose('zombie-1', 3).textureKey);
    for (const part of [view.armU, view.armL, view.torso, view.head]) {
        assert.equal((part as unknown as MockImage).visible, false);
    }
    view.update({ ...baseState, hp: 0, isDead: true, teleportSeq: 3 }, 1 / 60, 5200);
    assert.equal(sounds.length, 0);
    assert.deepEqual(
        graphics.map((g) => g.name),
        ['zombieHitRing']
    );
});

test('ZombieView респавн слота новой волной (труп → живой с новым teleportSeq): слои видны в новой точке, без фантомной крови, новая смерть снова кричит', () => {
    const { view, bloodBatches, sounds } = setup({ x: 1000, y: 2000 });
    view.update(baseState, 1 / 60, 1000);
    view.update({ ...baseState, hp: 0, isDead: true }, 1 / 60, 1100);
    assert.equal(sounds.filter((s) => s.key === 'zombie_scream').length, 1);
    const bloodAtDeath = bloodBatches.length;
    assert.ok(bloodAtDeath > 0, 'первая смерть действительно дала кровь');

    const revived = { ...baseState, x: 1500, y: 2300, rotation: 1.1, hp: 100, isDead: false, teleportSeq: 2 }; // в 583 px от героя (слышно крик)
    view.update(revived, 1 / 60, 2000);
    assert.equal(view.corpse.visible, false, 'при новой жизни труп скрыт');
    for (const part of [view.armU, view.armL, view.torso, view.head]) {
        const img = part as unknown as MockImage;
        assert.equal(img.visible, true);
        assert.equal(img.alpha, 1);
        assert.ok(
            Math.hypot(img.x - 1500, img.y - 2300) < 90,
            `живые слои сразу около новой серверной позиции (не старой точки смерти): (${img.x.toFixed(1)}, ${img.y.toFixed(1)})`
        );
    }
    assert.equal(bloodBatches.length, bloodAtDeath, 'скачок HP 0→100 на респавне не даёт фантомную кровь');
    const hitRing = view.hitRing as unknown as MockGraphics;
    assert.equal(hitRing.circles.length, 0, 'при респавне нет красного кольца попадания');
    assert.equal(sounds.length, 1, 'респавн не играет крик смерти и звуки замаха');

    // Повторная смерть в новой жизни — снова 1 крик и поза трупа для нового teleportSeq.
    view.update({ ...revived, hp: 0, isDead: true }, 1 / 60, 3000);
    assert.equal(
        sounds.filter((s) => s.key === 'zombie_scream').length,
        2,
        'смерть в новой жизни снова озвучена криком'
    );
    assert.equal(view.corpse.visible, true);
    assert.equal((view.corpse as unknown as MockImage).texture, computeZombieCorpsePose('zombie-1', 2).textureKey);
    assert.ok(bloodBatches.length > bloodAtDeath, 'вторая смерть в новой жизни снова даёт кровь');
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

test('ZombieView: очередь укусов ограничена 4, протухший после фона замах молчит', () => {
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
});

test('ZombieView destroy() уничтожает все 5 Image и Graphics и идемпотентен; снаружи GameScene убирает по уходу id', () => {
    const { view, images, graphics } = setup();
    view.update({ ...baseState, isDead: true, hp: 0 }, 1 / 60, 1000);
    view.destroy();
    assert.equal(images.length, 5);
    assert.ok(
        images.every((i) => i.destroyed),
        'все 5 Image (4 слоя + труп) уничтожены'
    );
    assert.ok(
        graphics.every((g) => g.destroyed),
        'Graphics hitRing уничтожен'
    );
    view.destroy(); // повторный вызов безопасен
    assert.ok(images.every((i) => i.destroyed) && graphics.every((g) => g.destroyed));
    view.update({ ...baseState, isDead: true, hp: 0 }, 1 / 60, 2000);
    view.queueBite(2001);
});
