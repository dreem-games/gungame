import assert from 'node:assert/strict';
import test from 'node:test';

import { BARREL_LOCAL_X, BARREL_LOCAL_Y, BOSS_ID } from '../../../shared/constants.ts';
import type { GameEvent } from '../../../shared/protocol.ts';
import type { WeaponId } from '../../../shared/weapons.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

type EffectsManagerModule = typeof import('../../../src/view/effectsManager.ts');
type DepthsModule = typeof import('../../../src/view/depths.ts');
const { EffectsManager } = await loadSrcModule<EffectsManagerModule>('src/view/effectsManager.ts');
const { DEPTHS } = await loadSrcModule<DepthsModule>('src/view/depths.ts');

const POOL_SIZE = 700;
const SHELL_POOL_SIZE = 256;
const SCALE_RIFLE = 1 / 1.5;
const SCALE_SMG = 0.5;
const STEP_MS = 1000 / 60;

interface MockImage {
    texture: string;
    frame: { name: string; realWidth: number; realHeight: number };
    x: number;
    y: number;
    alpha: number;
    rotation: number;
    depth: number;
    originX: number;
    originY: number;
    visible: boolean;
    active: boolean;
    scaleX: number;
    scaleY: number;
    setScaleCalls: number;
    setFrameCalls: number;
    tint: number | null;
    blendMode: string | number;
    flipX: boolean;
    flipY: boolean;
    destroyed: boolean;
    setFrame(name: string): MockImage;
    setScale(x: number, y?: number): MockImage;
    setDisplaySize(w: number, h: number): MockImage;
    setAlpha(a: number): MockImage;
    setRotation(r: number): MockImage;
    setPosition(x: number, y: number): MockImage;
    setDepth(d: number): MockImage;
    setTint(t: number): MockImage;
    clearTint(): MockImage;
    setBlendMode(b: string | number): MockImage;
    setFlip(x: boolean, y: boolean): MockImage;
    setVisible(v: boolean): MockImage;
    setActive(a: boolean): MockImage;
    destroy(): void;
}

function makeMockImage(texture: string, frameName: string): MockImage {
    const img: MockImage = {
        texture,
        frame: { name: frameName, realWidth: 32, realHeight: 32 },
        x: 0,
        y: 0,
        alpha: 1,
        rotation: 0,
        depth: 0,
        originX: 0.5,
        originY: 0.5,
        visible: true,
        active: true,
        scaleX: 1,
        scaleY: 1,
        setScaleCalls: 0,
        setFrameCalls: 0,
        tint: null,
        blendMode: 'NORMAL',
        flipX: false,
        flipY: false,
        destroyed: false,
        setFrame(name) {
            img.setFrameCalls++;
            img.frame = { name, realWidth: name === 'ring' ? 256 : 32, realHeight: name === 'ring' ? 256 : 32 };
            return img;
        },
        setScale(x, y = x) {
            img.setScaleCalls++;
            img.scaleX = x;
            img.scaleY = y;
            return img;
        },
        setDisplaySize(w, h) {
            img.scaleX = w / img.frame.realWidth;
            img.scaleY = h / img.frame.realHeight;
            return img;
        },
        setAlpha(a) {
            img.alpha = a;
            return img;
        },
        setRotation(r) {
            img.rotation = r;
            return img;
        },
        setPosition(x, y) {
            img.x = x;
            img.y = y;
            return img;
        },
        setDepth(d) {
            img.depth = d;
            return img;
        },
        setTint(t) {
            img.tint = t;
            return img;
        },
        clearTint() {
            img.tint = null;
            return img;
        },
        setBlendMode(b) {
            img.blendMode = b;
            return img;
        },
        setFlip(x, y) {
            img.flipX = x;
            img.flipY = y;
            return img;
        },
        setVisible(v) {
            img.visible = v;
            return img;
        },
        setActive(a) {
            img.active = a;
            return img;
        },
        destroy() {
            img.destroyed = true;
        }
    };
    return img;
}

function makeHarness() {
    const images: MockImage[] = [];
    const scene = {
        add: {
            image(x: number, y: number, texture: string, frame: string) {
                const img = makeMockImage(texture, frame);
                img.x = x;
                img.y = y;
                images.push(img);
                return img;
            }
        }
    };
    const mgr = new EffectsManager(scene as unknown as ConstructorParameters<typeof EffectsManager>[0]);
    const visibleShells = (): MockImage[] => images.filter((i) => i.frame.name === 'shell' && i.visible && i.active);
    const advance = (seconds: number): void => {
        const steps = Math.round(seconds * 60);
        for (let i = 0; i < steps; i++) mgr.update(STEP_MS);
    };
    return { images, mgr, visibleShells, advance };
}

function shot(playerId: string, x: number, y: number, angle = 0, weaponId: WeaponId = 'assaultRifle'): GameEvent {
    return { type: 'playerShot', playerId, weaponId, x, y, angle };
}

test('EffectsManager гильзы: масштаб по оружию (ПП 0.5, винтовка 1/1.5, дробовик 1) ставится только при спавне', () => {
    // Brass size reduced at the owner’s request: SMG 24×8 world units × 0.5 = 12×4 world units (~5.5×2 screen px at zoom 0.5).
    const cases: Array<[WeaponId, number]> = [
        ['assaultRifle', SCALE_SMG],
        ['rifle', SCALE_RIFLE],
        ['shotgun', 1]
    ];
    for (const [weaponId, expectedScale] of cases) {
        const h = makeHarness();
        assert.equal(h.visibleShells().length, 0, 'до выстрелов видимых гильз нет');
        h.mgr.handleEvents([shot('p1', 1000, 1000, 0.3, weaponId)], { x: 1000, y: 1000 }, 'p1');
        const shells = h.visibleShells();
        assert.equal(shells.length, 1, `${weaponId}: один свой выстрел даёт ровно 1 видимую активную гильзу`);
        const s = shells[0];
        assert.equal(s.frame.name, 'shell');
        assert.equal(s.texture, 'level1');
        assert.equal(s.visible, true);
        assert.equal(s.active, true);
        assert.equal(s.alpha, 1);
        assert.equal(s.depth, DEPTHS.shell);
        assert.ok(s.depth < 2, `глубина гильзы ${s.depth} < 2`);
        assert.equal(s.scaleX, expectedScale, `${weaponId}: scaleX на спавне равен ${expectedScale}`);
        assert.equal(s.scaleY, expectedScale, `${weaponId}: scaleY на спавне равен ${expectedScale}`);
        assert.equal(s.originX, 0.5, 'origin не смещён — вращение идёт вокруг центра гильзы');
        assert.equal(s.originY, 0.5);
        assert.equal(s.tint, null, 'гильза без тинта одинаково видна в WebGL и Canvas2D');

        const scaleCallsAfterSpawn = s.setScaleCalls;
        const frameCallsAfterSpawn = s.setFrameCalls;
        h.advance(11.5); // entire flight and plateau plus start of fade: update does not touch scale or frame
        assert.equal(s.setScaleCalls, scaleCallsAfterSpawn, `${weaponId}: в update 0 вызовов setScale`);
        assert.equal(s.setFrameCalls, frameCallsAfterSpawn, `${weaponId}: в update 0 вызовов setFrame`);
        assert.equal(s.scaleX, expectedScale, `${weaponId}: scale не меняется со временем`);
        assert.equal(s.scaleY, expectedScale);
    }

    // Reusing a ring slot for another weapon must reset scale on spawn.
    const r = makeHarness();
    const hero = { x: 1000, y: 1000 };
    for (let i = 0; i < SHELL_POOL_SIZE; i++) {
        r.mgr.handleEvents([shot('p1', hero.x, hero.y, 0, 'shotgun')], hero, 'p1');
    }
    const shells = r.images.filter((i) => i.frame.name === 'shell');
    const slot0 = shells[0];
    const slot1 = shells[1];
    assert.ok(slot0 && slot1);
    assert.equal(slot0.scaleX, 1, 'первый круг заполнен дробовиком со scale 1');
    r.mgr.handleEvents([shot('p1', hero.x, hero.y, 0, 'assaultRifle')], hero, 'p1');
    assert.equal(slot0.scaleX, SCALE_SMG, 'после переполнения кольца тот же слот получил scale ПП 0.5');
    r.mgr.handleEvents([shot('p1', hero.x, hero.y, 0, 'rifle')], hero, 'p1');
    assert.equal(slot1.scaleX, SCALE_RIFLE, 'следующий слот получил scale винтовки 1/1.5');
});

test('EffectsManager гильзы: 6 гильз переживают >1000 эмиссий дыма/искр/взрывов в зону 0 и 5 с симуляции', () => {
    const h = makeHarness();
    const hero = { x: 3000, y: 3000 };
    const weapons = ['assaultRifle', 'rifle', 'shotgun'] as const;
    const expectedScales = [SCALE_SMG, SCALE_RIFLE, 1];
    const fired: MockImage[] = [];
    for (let i = 0; i < 6; i++) {
        h.mgr.handleEvents([shot('p1', hero.x, hero.y, i * 0.4, weapons[i % 3])], hero, 'p1');
        const cur = h.visibleShells();
        for (const s of cur) if (!fired.includes(s)) fired.push(s);
    }
    assert.equal(fired.length, 6, '6 разных гильз выпущено до шторма эффектов');
    const scaleCallsBefore = fired.map((s) => s.setScaleCalls);
    const frameCallsBefore = fired.map((s) => s.setFrameCalls);

    // 60 frames of storm: tank/barrel explosions, damage sparks and remote shots produce thousands of emissions into zone 0.
    const storm: GameEvent[] = [];
    for (let f = 0; f < 60; f++) {
        storm.length = 0;
        storm.push(
            { type: 'explosion', id: `tank-${f}`, kind: 'oilTank', x: hero.x + 100, y: hero.y, radius: 300 },
            { type: 'explosion', id: `bar-${f}`, kind: 'barrel', x: hero.x - 100, y: hero.y, radius: 220 },
            { type: 'playerDamaged', id: 'p1', damage: 12, x: hero.x, y: hero.y },
            { type: 'playerDamaged', id: 'p2', damage: 12, x: hero.x + 20, y: hero.y + 20 },
            shot('p2', hero.x + 50, hero.y, f * 0.1),
            shot('p3', hero.x - 50, hero.y, -f * 0.1)
        );
        h.mgr.handleEvents(storm, hero, 'p1');
        h.mgr.update(STEP_MS);
    }
    h.advance(5 - 1); // 5 s total virtual time after shell ejection

    for (let i = 0; i < fired.length; i++) {
        const s = fired[i];
        assert.equal(s.active, true, `гильза #${i} осталась active после шторма и 5 с`);
        assert.equal(s.visible, true, `гильза #${i} осталась visible после шторма и 5 с`);
        assert.equal(s.frame.name, 'shell', `гильза #${i} не перезаписана другим кадром`);
        assert.equal(s.alpha, 1, `гильза #${i} на плато alpha === 1 через 5 с`);
        assert.equal(s.depth, DEPTHS.shell, `гильза #${i} сохранила глубину DEPTHS.shell`);
        assert.equal(s.scaleX, expectedScales[i % 3], `гильза #${i} сохранила свой оружейный scale`);
        assert.equal(s.scaleY, expectedScales[i % 3]);
        assert.equal(s.setScaleCalls, scaleCallsBefore[i], `гильза #${i}: 0 вызовов setScale после спавна`);
        assert.equal(s.setFrameCalls, frameCallsBefore[i], `гильза #${i}: 0 вызовов setFrame после спавна`);
    }
});

test('EffectsManager гильзы: у BOSS_ID гильз нет, но дым и свечение выстрела босса сохраняются', () => {
    const h = makeHarness();
    const hero = { x: 4000, y: 4000 };
    h.mgr.handleEvents([shot('p1', hero.x, hero.y, 0)], hero, 'p1');
    const beforeBoss = h.visibleShells().length;
    const smokeBefore = h.images.filter((i) => i.frame.name === 'smoke' && i.visible && i.active).length;

    const bossShots: GameEvent[] = [];
    for (let i = 0; i < 12; i++) bossShots.push(shot(BOSS_ID, hero.x + 200, hero.y + 50, 0.2, 'rifle'));
    h.mgr.handleEvents(bossShots, hero, 'p1');

    assert.equal(h.visibleShells().length, beforeBoss, 'playerShot босса не добавляет гильз');
    const smokeAfter = h.images.filter((i) => i.frame.name === 'smoke' && i.visible && i.active).length;
    assert.ok(smokeAfter > smokeBefore, 'дым выстрела босса продолжает спавниться');
});

test('EffectsManager гильзы: куллинг чужих выстрелов дальше 2200 px сохранён, свой выстрел — всегда', () => {
    const h = makeHarness();
    const hero = { x: 3000, y: 3000 };

    h.mgr.handleEvents([shot('p2', hero.x + 2300, hero.y, 0)], hero, 'p1');
    assert.equal(h.visibleShells().length, 0, 'чужой выстрел дальше 2200 px отфильтрован');

    h.mgr.handleEvents([shot('p2', hero.x + 2100, hero.y, 0)], hero, 'p1');
    assert.equal(h.visibleShells().length, 1, 'чужой выстрел ближе 2200 px даёт ровно 1 гильзу');

    h.mgr.handleEvents([shot('p1', hero.x + 5000, hero.y, 0)], hero, 'p1');
    assert.equal(h.visibleShells().length, 2, 'свой выстрел на любой дистанции даёт гильзу');
});

test('EffectsManager гильзы: вылет за пределы силуэта (локальный y > 75), покой, плато 10,8 с, исход к 12 с', () => {
    const angles = [0, Math.PI / 2, Math.PI, -Math.PI / 2, 0.7];
    for (const a of angles) {
        const h = makeHarness();
        const px = 2000;
        const py = 2500;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        const mx = px + ca * BARREL_LOCAL_X - sa * BARREL_LOCAL_Y;
        const my = py + sa * BARREL_LOCAL_X + ca * BARREL_LOCAL_Y;

        h.mgr.handleEvents([shot('p1', mx, my, a, 'assaultRifle')], { x: px, y: py }, 'p1');
        assert.equal(h.visibleShells().length, 1);
        const s = h.visibleShells()[0];
        const scaleCallsAfterSpawn = s.setScaleCalls;

        h.advance(2);
        const rotAt2 = s.rotation;
        const xAt2 = s.x;
        const yAt2 = s.y;
        h.advance(1); // t = 3 s
        assert.equal(s.alpha, 1, `a=${a}: на t=3 с alpha === 1`);
        assert.ok(Math.abs(s.rotation - rotAt2) < 0.001, `a=${a}: между 2 и 3 с гильза не вращается`);
        assert.ok(Math.hypot(s.x - xAt2, s.y - yAt2) < 0.1, `a=${a}: между 2 и 3 с гильза лежит неподвижно`);

        // Transform into the hero’s rotated local frame relative to the recovered body center.
        const dx = s.x - px;
        const dy = s.y - py;
        const localY = -dx * sa + dy * ca;
        assert.ok(localY > 75, `a=${a}: локальный y=${localY.toFixed(2)} > 75 (вне торса и перчаток)`);
        assert.equal(s.alpha, 1);
        assert.equal(s.scaleX, SCALE_SMG, `a=${a}: масштаб ПП 0.5 не влияет на баллистику точки и не меняется`);
        assert.equal(s.originX, 0.5);
        assert.equal(s.originY, 0.5);

        h.advance(7.5); // t = 10.5 s, still within the 10.8 s plateau
        assert.equal(s.alpha, 1, `a=${a}: на t=10.5 с полное плато alpha === 1`);
        assert.equal(s.visible && s.active, true);

        h.advance(1); // t = 11.5 s, last 1.2 s of fade
        assert.ok(s.alpha < 1 && s.alpha > 0, `a=${a}: на t=11.5 с alpha=${s.alpha} идёт плавный исход`);
        assert.equal(s.visible && s.active, true, `a=${a}: на t=11.5 с ещё видима`);

        h.advance(0.75); // t = 12.25 s, after the 12 s TTL
        assert.equal(s.visible, false, `a=${a}: после 12 с гильза скрыта`);
        assert.equal(s.active, false, `a=${a}: после 12 с гильза неактивна`);
        assert.equal(s.setScaleCalls, scaleCallsAfterSpawn, `a=${a}: за всю жизнь 0 вызовов setScale в update`);
    }
});

test('EffectsManager гильзы: пул предвыделен (256 Image) и не растёт при 300 выстрелах', () => {
    const h = makeHarness();
    const totalImagesAtStart = h.images.length;
    const preallocatedShells = h.images.filter((i) => i.frame.name === 'shell').length;
    assert.equal(preallocatedShells, SHELL_POOL_SIZE, 'в конструкторе создано ровно 256 предвыделенных Image гильз');

    const hero = { x: 1000, y: 1000 };
    for (let i = 0; i < 300; i++) {
        h.mgr.handleEvents([shot('p1', hero.x, hero.y, i * 0.05)], hero, 'p1');
        assert.ok(h.visibleShells().length <= SHELL_POOL_SIZE, `активных гильз ≤ 256 на выстреле ${i + 1}`);
    }
    const shellImagesEver = h.images.filter((i) => i.texture === 'level1' && i.frame.name === 'shell');
    assert.equal(shellImagesEver.length, SHELL_POOL_SIZE, 'после 300 выстрелов создано ровно 256 shell Image');
    assert.equal(h.images.length, totalImagesAtStart, 'ни одного нового Image сверх предвыделенного пула');
    assert.equal(h.visibleShells().length, SHELL_POOL_SIZE, 'после 300 выстрелов все 256 слотов активны');
});

test('EffectsManager гильзы: destroy() уничтожает все 256 гильз и основной пул и идемпотентен', () => {
    const h = makeHarness();
    const hero = { x: 1000, y: 1000 };
    for (let i = 0; i < 5; i++) h.mgr.handleEvents([shot('p1', hero.x, hero.y, i)], hero, 'p1');
    h.mgr.update(STEP_MS);

    h.mgr.destroy();
    assert.doesNotThrow(() => h.mgr.destroy(), 'повторный destroy() не бросает исключение');
    const shellImages = h.images.filter((i) => i.frame.name === 'shell');
    assert.equal(shellImages.length, SHELL_POOL_SIZE);
    assert.ok(
        shellImages.every((i) => i.destroyed),
        'все 256 Image гильз уничтожены'
    );
    const poolImages = h.images.slice(0, POOL_SIZE);
    assert.ok(
        poolImages.every((i) => i.destroyed),
        'все 700 Image основного пула уничтожены'
    );
    assert.doesNotThrow(() => {
        h.mgr.handleEvents([shot('p1', hero.x, hero.y, 0)], hero, 'p1');
        h.mgr.update(STEP_MS);
    }, 'update/handleEvents после destroy безопасны');
});
