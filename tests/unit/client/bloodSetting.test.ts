import assert from 'node:assert/strict';
import test from 'node:test';

import { BOSS_ID } from '../../../shared/constants.ts';
import type { GameEvent } from '../../../shared/protocol.ts';
import { createMemoryStorage } from '../../../shared/sessionEnv.ts';
import type { TokenStorage } from '../../../shared/sessionEnv.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const bloodSettingMod =
    await loadSrcModule<typeof import('../../../src/core/bloodSetting.ts')>('src/core/bloodSetting.ts');
const bloodFxMod = await loadSrcModule<typeof import('../../../src/view/bloodFx.ts')>('src/view/bloodFx.ts');
const effectsMod =
    await loadSrcModule<typeof import('../../../src/view/effectsManager.ts')>('src/view/effectsManager.ts');

const BLOOD_KEY = 'gungame.blood';
const { BLOOD_STORAGE_KEY, loadBloodEnabled, isBloodEnabled, setBloodEnabled } = bloodSettingMod;

interface MockImage {
    texture: string;
    frame: { name: string; realWidth: number; realHeight: number };
    name: string;
    x: number;
    y: number;
    rotation: number;
    originX: number;
    originY: number;
    scaleX: number;
    scaleY: number;
    alpha: number;
    depth: number;
    visible: boolean;
    active: boolean;
    tint: number | null;
    blendMode: string | number;
    flipX: boolean;
    flipY: boolean;
    destroyed: boolean;
    setTexture(key: string, frame?: string): MockImage;
    setFrame(frame: string): MockImage;
    setOrigin(x: number, y?: number): MockImage;
    setPosition(x: number, y: number): MockImage;
    setRotation(r: number): MockImage;
    setScale(x: number, y?: number): MockImage;
    setDisplaySize(w: number, h: number): MockImage;
    setAlpha(a: number): MockImage;
    setVisible(v: boolean): MockImage;
    setActive(v: boolean): MockImage;
    setDepth(d: number): MockImage;
    setName(n: string): MockImage;
    setTint(t: number): MockImage;
    clearTint(): MockImage;
    setBlendMode(b: string | number): MockImage;
    setFlip(x: boolean, y: boolean): MockImage;
    destroy(): void;
}

function makeMockImage(texture: string, frameName: string): MockImage {
    const img: MockImage = {
        texture,
        frame: { name: frameName, realWidth: frameName === 'ring' ? 256 : 64, realHeight: 32 },
        name: '',
        x: 0,
        y: 0,
        rotation: 0,
        originX: 0.5,
        originY: 0.5,
        scaleX: 1,
        scaleY: 1,
        alpha: 1,
        depth: 0,
        visible: true,
        active: true,
        tint: null,
        blendMode: 'NORMAL',
        flipX: false,
        flipY: false,
        destroyed: false,
        setTexture(key, f) {
            img.texture = key;
            const n = f ?? '__BASE';
            img.frame = { name: n, realWidth: 64, realHeight: 32 };
            return img;
        },
        setFrame(n) {
            img.frame = { name: n, realWidth: n === 'ring' ? 256 : 32, realHeight: 32 };
            return img;
        },
        setOrigin(px, py = px) {
            img.originX = px;
            img.originY = py;
            return img;
        },
        setPosition(px, py) {
            img.x = px;
            img.y = py;
            return img;
        },
        setRotation(r) {
            img.rotation = r;
            return img;
        },
        setScale(sx, sy = sx) {
            img.scaleX = sx;
            img.scaleY = sy;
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
        setVisible(v) {
            img.visible = v;
            return img;
        },
        setActive(v) {
            img.active = v;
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
        destroy() {
            img.destroyed = true;
            img.visible = false;
            img.active = false;
        }
    };
    return img;
}

function makeBloodMockScene() {
    const images: MockImage[] = [];
    const scene = {
        textures: {
            exists: (key: string) => key === 'level1-objects'
        },
        add: {
            image(x: number, y: number, texture: string, frame?: string) {
                const img = makeMockImage(texture, frame ?? '__BASE');
                img.x = x;
                img.y = y;
                images.push(img);
                return img;
            }
        }
    };
    return { scene: scene as never, images };
}

function makeEffectsMockScene() {
    const images: MockImage[] = [];
    const scene = {
        add: {
            image(x: number, y: number, texture: string, frame?: string) {
                const img = makeMockImage(texture, frame ?? '__BASE');
                img.x = x;
                img.y = y;
                img.visible = false;
                img.active = false;
                images.push(img);
                return img;
            }
        }
    };
    return { scene: scene as never, images };
}

const PIERCE_EVENT: GameEvent = {
    type: 'impact',
    id: 'p-target',
    x: 1000,
    y: 1000,
    surface: 'flesh',
    pierce: true,
    angle: 0
};
const BOSS_HIT_EVENT: GameEvent = {
    type: 'impact',
    id: BOSS_ID,
    x: 1100,
    y: 1000,
    surface: 'flesh',
    damage: 55
};

test('bloodSetting: BLOOD_STORAGE_KEY и loadBloodEnabled по localStorage (дефолт включено, только "0" выключает)', () => {
    assert.equal(BLOOD_KEY, 'gungame.blood');
    assert.equal(BLOOD_STORAGE_KEY, BLOOD_KEY);

    const store = createMemoryStorage();
    assert.equal(loadBloodEnabled(store, ''), true, 'пустое storage — кровь включена');

    store.setItem(BLOOD_KEY, '1');
    assert.equal(loadBloodEnabled(store, ''), true);
    store.setItem(BLOOD_KEY, '0');
    assert.equal(loadBloodEnabled(store, ''), false);
    for (const junk of ['junk', '', 'false', 'off', 'TRUE', '2']) {
        store.setItem(BLOOD_KEY, junk);
        assert.equal(
            loadBloodEnabled(store, ''),
            true,
            `мусорное значение ${JSON.stringify(junk)} → безопасный дефолт true`
        );
    }

    const throwing: TokenStorage = {
        getItem() {
            throw new Error('denied');
        },
        setItem() {
            throw new Error('denied');
        },
        removeItem() {}
    };
    assert.equal(loadBloodEnabled(throwing, ''), true, 'исключение getItem не выходит наружу');
});

test('bloodSetting: URL blood=0/1/off/on приоритетнее localStorage без записи в storage, в Node без window не падает', () => {
    const store = createMemoryStorage();

    store.setItem(BLOOD_KEY, '1');
    assert.equal(loadBloodEnabled(store, '?blood=0'), false, '?blood=0 перекрывает storage=1');
    assert.equal(loadBloodEnabled(store, '?foo=1&blood=0&bar=2'), false);
    assert.equal(loadBloodEnabled(store, '?blood=off'), false);
    assert.equal(store.getItem(BLOOD_KEY), '1', 'URL-параметр не перезаписывает localStorage');

    store.setItem(BLOOD_KEY, '0');
    assert.equal(loadBloodEnabled(store, '?blood=1'), true, '?blood=1 перекрывает storage=0');
    assert.equal(loadBloodEnabled(store, '?blood=on'), true);
    assert.equal(store.getItem(BLOOD_KEY), '0', 'URL blood=1 не перезаписывает localStorage');
    assert.equal(loadBloodEnabled(store, '?foo=1'), false, 'без blood в URL берётся storage');
    assert.equal(loadBloodEnabled(store, undefined), false, 'без search в Node читается storage');

    assert.equal(loadBloodEnabled(createMemoryStorage(), undefined), true, 'в Node без window и storage — true');

    const prevWindow = (globalThis as Record<string, unknown>).window;
    try {
        (globalThis as Record<string, unknown>).window = { location: { search: '?blood=0' } };
        store.setItem(BLOOD_KEY, '1');
        assert.equal(loadBloodEnabled(store), false, 'при отсутствии аргумента search берётся window.location.search');
        assert.equal(store.getItem(BLOOD_KEY), '1');
        (globalThis as Record<string, unknown>).window = { location: { search: '?blood=1' } };
        store.setItem(BLOOD_KEY, '0');
        assert.equal(loadBloodEnabled(store), true);
    } finally {
        if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
        else (globalThis as Record<string, unknown>).window = prevWindow;
    }
});

test('bloodSetting: isBloodEnabled кэшируется, setBloodEnabled меняет кэш и по persist=true пишет в storage', () => {
    const store = createMemoryStorage();
    try {
        assert.equal(isBloodEnabled(), true, 'в Node без storage/URL кэш стартует с true');
        setBloodEnabled(false, store, true);
        assert.equal(isBloodEnabled(), false, 'после setBloodEnabled(false, ..., true) кэш false');
        assert.equal(store.getItem(BLOOD_STORAGE_KEY), '0', 'persist=true записал "0"');

        setBloodEnabled(true, store, true);
        assert.equal(isBloodEnabled(), true);
        assert.equal(store.getItem(BLOOD_STORAGE_KEY), '1', 'persist=true записал "1"');

        setBloodEnabled(false, store, false);
        assert.equal(isBloodEnabled(), false, 'живое переключение persist=false меняет кэш');
        assert.equal(store.getItem(BLOOD_STORAGE_KEY), '1', 'persist=false не трогает storage');

        const throwing: TokenStorage = {
            getItem() {
                throw new Error('denied');
            },
            setItem() {
                throw new Error('denied');
            },
            removeItem() {}
        };
        setBloodEnabled(true, throwing, true);
        assert.equal(isBloodEnabled(), true, 'исключение setItem в storage не ломает живое переключение');

        // The cache does not reread storage on each call: an external '0' write to defaultLocalStorage without setBloodEnabled has no effect.
        const prevLocalStorage = (globalThis as Record<string, unknown>).localStorage;
        try {
            const ext = createMemoryStorage();
            (globalThis as Record<string, unknown>).localStorage = ext;
            setBloodEnabled(true, undefined, false);
            assert.equal(isBloodEnabled(), true);
            ext.setItem(BLOOD_KEY, '0');
            assert.equal(isBloodEnabled(), true, 'isBloodEnabled использует кэш, а не localStorage каждый тик');
        } finally {
            if (prevLocalStorage === undefined) delete (globalThis as Record<string, unknown>).localStorage;
            else (globalThis as Record<string, unknown>).localStorage = prevLocalStorage;
        }
    } finally {
        setBloodEnabled(true, undefined, false);
    }
});

test('BloodFxManager: при выключенной крови с первого кадра не создаёт ни одного Image ни в одном методе', () => {
    const { scene, images } = makeBloodMockScene();
    const fx = new bloodFxMod.BloodFxManager(scene);
    const t0 = 10_000;
    try {
        setBloodEnabled(false, undefined, false);
        assert.equal(isBloodEnabled(), false);

        fx.handleEvents([PIERCE_EVENT, BOSS_HIT_EVENT], t0, []);
        fx.spawnBossBurst(2000, 2000, t0, 0.3, []);
        fx.update(t0, [
            { id: 'p-dead', x: 500, y: 500, isDead: true, hp: 0, teleportSeq: 1 },
            { id: 'p-hurt', x: 600, y: 600, isDead: false, hp: 5, teleportSeq: 1 }
        ]);

        assert.equal(images.length, 0, 'ленивые кольца Image не создаются при выключенной крови');
        assert.equal(fx.poolCount, 0, 'лужи под телами не создаются');

        // Control: immediately after enabling, the same calls create visible blood.
        setBloodEnabled(true, undefined, false);
        fx.spawnBossBurst(2000, 2000, t0 + 20, 0.3, []);
        fx.handleEvents([PIERCE_EVENT, BOSS_HIT_EVENT], t0 + 20, []);
        fx.update(t0 + 20, [{ id: 'p-dead', x: 500, y: 500, isDead: true, hp: 0, teleportSeq: 1 }]);
        assert.ok(images.length > 0, 'при включённой крови те же вызовы рисуют кровь');
        assert.ok(
            images.some((i) => i.visible),
            'есть видимые спрайты крови'
        );
    } finally {
        setBloodEnabled(true, undefined, false);
        fx.destroy();
    }
});

test('BloodFxManager: живое отключение прячет ВСЕ ранее созданные Image всех колец/луж/частей через update, повторное включение продолжает', () => {
    const { scene, images } = makeBloodMockScene();
    const fx = new bloodFxMod.BloodFxManager(scene);
    const t0 = 20_000;
    const entities = [
        { id: 'p-dead', x: 500, y: 500, isDead: true, hp: 0, teleportSeq: 1 },
        { id: 'p-hurt', x: 600, y: 600, isDead: false, hp: 5, teleportSeq: 1 }
    ];
    try {
        setBloodEnabled(true, undefined, false);
        fx.update(t0, entities);
        fx.handleEvents([PIERCE_EVENT, BOSS_HIT_EVENT], t0, []);
        fx.spawnBossBurst(1500, 1500, t0, 0.2, []);

        const expectedNames = [
            'bloodPool',
            'bloodDrip',
            'bloodPierce',
            'bloodStain',
            'bossHitDrop',
            'bossHitPool',
            'bossBloodPool',
            'bossBloodSpray',
            'bossBloodDrop',
            'bossGoreLimb',
            'bossGoreLimbPool'
        ];
        for (const name of expectedNames) {
            assert.ok(
                images.some((i) => i.name === name && i.visible),
                `до выключения в хранилище ${name} есть видимые Image`
            );
        }
        const countBefore = images.length;

        setBloodEnabled(false, undefined, false);
        // Spawn methods are disabled immediately (no new Images); existing visuals are hidden on the next update.
        fx.handleEvents([PIERCE_EVENT, BOSS_HIT_EVENT], t0 + 10, []);
        fx.spawnBossBurst(1700, 1700, t0 + 10, 0, []);
        assert.equal(images.length, countBefore, 'handleEvents/spawnBossBurst при выключенной крови не создают Image');

        fx.update(t0 + 16, entities);
        assert.equal(images.length, countBefore, 'update при выключенной крови не создаёт новые Image');
        for (const img of images) {
            assert.equal(img.visible, false, `Image ${img.name} должен быть скрыт при выключенной крови`);
        }

        // Repeated updates and idle slots do not bring blood back.
        fx.update(t0 + 40, entities);
        assert.ok(
            images.every((i) => !i.visible),
            'кровь остаётся скрытой на следующих кадрах'
        );

        setBloodEnabled(true, undefined, false);
        fx.update(t0 + 60, entities);
        assert.ok(
            images.some((i) => i.name === 'bloodPool' && i.visible),
            'после повторного включения лужа тела снова обновляется и видна'
        );
        fx.handleEvents([PIERCE_EVENT], t0 + 65, []);
        assert.ok(
            images.some((i) => i.name === 'bloodPierce' && i.visible),
            'после повторного включения новые события пробития снова рисуют струи'
        );
    } finally {
        setBloodEnabled(true, undefined, false);
        fx.destroy();
    }
});

test('EffectsManager: playerDamaged красные искры 0xff3350 глушатся при выключенной крови, взрывы работают, при включённой бит-в-бит прежний путь', () => {
    const damaged: GameEvent = { type: 'playerDamaged', id: 'p2', damage: 15, x: 1000, y: 1000 };
    const barrel: GameEvent = { type: 'explosion', id: 'barrel-1', kind: 'barrel', x: 1000, y: 1000, radius: 180 };

    try {
        // Blood enabled: exactly 4 red 0xff3350 sparks, with matching deterministic results across two runs.
        setBloodEnabled(true, undefined, false);
        const a = makeEffectsMockScene();
        const fxA = new effectsMod.EffectsManager(a.scene);
        fxA.handleEvents([damaged, barrel], { x: 1000, y: 1000 }, 'p1');
        const redA = a.images.filter((i) => i.tint === 0xff3350 && i.visible && i.active);
        assert.equal(redA.length, 4, 'при включённой крови playerDamaged испускает 4 красные искры 0xff3350');

        const b = makeEffectsMockScene();
        const fxB = new effectsMod.EffectsManager(b.scene);
        fxB.handleEvents([damaged, barrel], { x: 1000, y: 1000 }, 'p1');
        assert.deepEqual(
            b.images.map((i) => [i.frame.name, i.x, i.y, i.tint, i.visible, i.active, i.alpha]),
            a.images.map((i) => [i.frame.name, i.x, i.y, i.tint, i.visible, i.active, i.alpha]),
            'при включённой крови RNG-порядок и частицы бит-в-бит прежние'
        );
        fxA.destroy();
        fxB.destroy();

        // Blood disabled: no red sparks or playerDamaged particles, but barrel explosions still work.
        setBloodEnabled(false, undefined, false);
        const c = makeEffectsMockScene();
        const fxC = new effectsMod.EffectsManager(c.scene);
        fxC.handleEvents([damaged], { x: 1000, y: 1000 }, 'p1');
        assert.equal(
            c.images.filter((i) => i.visible && i.active).length,
            0,
            'при выключенной крови playerDamaged не испускает частицы'
        );
        assert.equal(c.images.filter((i) => i.tint === 0xff3350 && i.visible).length, 0);

        fxC.handleEvents([barrel], { x: 1000, y: 1000 }, 'p1');
        assert.ok(
            c.images.filter((i) => i.visible && i.active).length > 0,
            'взрыв бочки при выключенной крови продолжает испускать частицы'
        );
        fxC.destroy();
    } finally {
        setBloodEnabled(true, undefined, false);
    }
});

test('bloodSetting: чтение gungame.blood при переполненной квоте localStorage (setItem бросает) видит сохранённое "0" без пробной записи', () => {
    const prevDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    let setItemCalls = 0;
    const quotaFullStorage = {
        getItem(key: string): string | null {
            return key === BLOOD_STORAGE_KEY ? '0' : null;
        },
        setItem(): void {
            setItemCalls += 1;
            throw new Error('QuotaExceededError');
        },
        removeItem(): void {}
    };
    try {
        Object.defineProperty(globalThis, 'localStorage', {
            configurable: true,
            enumerable: prevDesc?.enumerable ?? false,
            value: quotaFullStorage
        });
        assert.equal(
            loadBloodEnabled(undefined, ''),
            false,
            'при полной квоте localStorage значение "0" всё равно читается напрямую без пробы setItem'
        );
        assert.equal(setItemCalls, 0, 'чтение не вызывает setItem (ни пробного ключа, ни записи)');
    } finally {
        if (prevDesc) Object.defineProperty(globalThis, 'localStorage', prevDesc);
        else Reflect.deleteProperty(globalThis, 'localStorage');
        setBloodEnabled(true, undefined, false);
    }
});
