import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type Phaser from 'phaser';

import { BOSS_ID } from '../../../shared/constants.ts';
import type { GameEvent, ObjectState } from '../../../shared/protocol.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

type BloodModule = typeof import('../../../src/view/bloodFx.ts');
type FireModule = typeof import('../../../src/view/fireFx.ts');
type ObjectViewModule = typeof import('../../../src/view/objectView.ts');
type EffectsModule = typeof import('../../../src/view/effects.ts');
type EffectsManagerModule = typeof import('../../../src/view/effectsManager.ts');
type MusicMoodModule = typeof import('../../../src/view/musicMood.ts');

const bloodMod = await loadSrcModule<BloodModule>('src/view/bloodFx.ts');
const fireMod = await loadSrcModule<FireModule>('src/view/fireFx.ts');
const objectViewMod = await loadSrcModule<ObjectViewModule>('src/view/objectView.ts');
const effectsMod = await loadSrcModule<EffectsModule>('src/view/effects.ts');
const effectsManagerMod = await loadSrcModule<EffectsManagerModule>('src/view/effectsManager.ts');
const musicMoodMod = await loadSrcModule<MusicMoodModule>('src/view/musicMood.ts');

const { DEPTHS } = await loadSrcModule<typeof import('../../../src/view/depths.ts')>('src/view/depths.ts');

const level1Json = JSON.parse(
    fs.readFileSync(fileURLToPath(new URL('../../../public/assets/texture/level1.json', import.meta.url)), 'utf8')
) as { frames: Record<string, { frame: { w: number; h: number } }> };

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
    blendMode: string | number;
    destroyCount: number;
    setTintCalls: number;
    readonly displayWidth: number;
    readonly displayHeight: number;
    setTexture(key: string, frame?: string): MockImage;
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
    setBlendMode(m: string | number): MockImage;
    setFlip(x: boolean, y: boolean): MockImage;
    setData(k: string, v: unknown): MockImage;
    setTint(): MockImage;
    destroy(): void;
}

function frameSize(frameName: string): { realWidth: number; realHeight: number } {
    const f = level1Json.frames[frameName]?.frame;
    if (!f) return { realWidth: 128, realHeight: 128 };
    return { realWidth: f.w, realHeight: f.h };
}

function makeMockScene() {
    const images: MockImage[] = [];
    const canvasKeys = new Set<string>();
    const scene = {
        textures: {
            exists: (key: string) => key === 'level1-objects' || canvasKeys.has(key),
            createCanvas(key: string) {
                canvasKeys.add(key);
                const gradient = { addColorStop() {} };
                const ctx = {
                    createRadialGradient: () => gradient,
                    createLinearGradient: () => gradient,
                    fillRect: () => {},
                    beginPath: () => {},
                    moveTo: () => {},
                    bezierCurveTo: () => {},
                    closePath: () => {},
                    fill: () => {}
                };
                return { context: ctx, refresh() {} };
            }
        },
        add: {
            image(x: number, y: number, texture: string, frame?: string): MockImage {
                const name = frame ?? '__BASE';
                const img: MockImage = {
                    texture,
                    frame: { name, ...frameSize(name) },
                    name: '',
                    x,
                    y,
                    rotation: 0,
                    originX: 0.5,
                    originY: 0.5,
                    scaleX: 1,
                    scaleY: 1,
                    alpha: 1,
                    depth: 0,
                    visible: true,
                    active: true,
                    blendMode: 0,
                    destroyCount: 0,
                    setTintCalls: 0,
                    get displayWidth() {
                        return this.scaleX * this.frame.realWidth;
                    },
                    get displayHeight() {
                        return this.scaleY * this.frame.realHeight;
                    },
                    setTexture(key, f) {
                        this.texture = key;
                        const fn = f ?? '__BASE';
                        this.frame = { name: fn, ...frameSize(fn) };
                        return this;
                    },
                    setOrigin(px, py = px) {
                        this.originX = px;
                        this.originY = py;
                        return this;
                    },
                    setPosition(px, py) {
                        this.x = px;
                        this.y = py;
                        return this;
                    },
                    setRotation(r) {
                        this.rotation = r;
                        return this;
                    },
                    setScale(sx, sy = sx) {
                        this.scaleX = sx;
                        this.scaleY = sy;
                        return this;
                    },
                    setDisplaySize(w, h) {
                        this.scaleX = w / this.frame.realWidth;
                        this.scaleY = h / this.frame.realHeight;
                        return this;
                    },
                    setAlpha(a) {
                        this.alpha = a;
                        return this;
                    },
                    setVisible(v) {
                        this.visible = v;
                        return this;
                    },
                    setActive(v) {
                        this.active = v;
                        return this;
                    },
                    setDepth(d) {
                        this.depth = d;
                        return this;
                    },
                    setName(n) {
                        this.name = n;
                        return this;
                    },
                    setBlendMode(m) {
                        this.blendMode = m;
                        return this;
                    },
                    setFlip() {
                        return this;
                    },
                    setData() {
                        return this;
                    },
                    setTint() {
                        this.setTintCalls += 1;
                        return this;
                    },
                    destroy() {
                        this.destroyCount += 1;
                    }
                };
                images.push(img);
                return img;
            }
        }
    };
    return { scene: scene as unknown as Phaser.Scene, images };
}

const ALLOWED_BURST_FRAMES = new Set([
    'blood_pool_1',
    'blood_pool_2',
    'blood_drop_1',
    'blood_drop_2',
    'blood_pierce_zombie',
    'blood_pierce_player'
]);

test('computeBossBloodBurst: детерминизм по (x, y) и различие на разных точках, чистые данные без Phaser', () => {
    const a = bloodMod.computeBossBloodBurst(1234.4, 5678.2);
    const b = bloodMod.computeBossBloodBurst(1234.4, 5678.2);
    const c = bloodMod.computeBossBloodBurst(1235, 5678);
    assert.deepEqual(a, b, 'одинаковые координаты дают одинаковый взрыв');
    assert.notDeepEqual(a.pools, c.pools);
    assert.equal(a.pools.length, bloodMod.BOSS_BLOOD_POOL_COUNT);
    assert.equal(a.sprays.length, bloodMod.BOSS_BLOOD_SPRAY_COUNT);
    assert.equal(a.droplets.length, bloodMod.BOSS_BLOOD_DROPLET_COUNT);

    // Closed-form braking r(t): zero at t=0, monotonically increasing, bounded by v0/k.
    assert.equal(bloodMod.bossBloodDropletTravel(500, 0), 0);
    assert.ok(bloodMod.bossBloodDropletTravel(500, 200) > bloodMod.bossBloodDropletTravel(500, 100));
    assert.ok(bloodMod.bossBloodDropletTravel(500, 100_000) <= 500 / bloodMod.BOSS_BLOOD_DROP_DRAG + 1e-9);
});

test('spawnBossBurst: только кровавые кадры level1 без setTint, струи на 360°, капли разлетаются наружу, TTL и кольца', () => {
    const { scene, images } = makeMockScene();
    const fx = new bloodMod.BloodFxManager(scene);
    const t0 = 100_000;
    const x = 1000;
    const y = 2000;

    fx.spawnBossBurst(x, y, t0);
    fx.update(t0, []);

    const pools = images.filter((i) => i.name === 'bossBloodPool');
    const sprays = images.filter((i) => i.name === 'bossBloodSpray');
    const drops = images.filter((i) => i.name === 'bossBloodDrop');
    assert.equal(pools.length, 19, '18 луж разброса + 1 центральная большая лужа');
    assert.equal(sprays.length, bloodMod.BOSS_BLOOD_SPRAY_COUNT);
    assert.equal(bloodMod.BOSS_BLOOD_SPRAY_COUNT, 24);
    assert.equal(drops.length, 48);

    for (const p of pools) {
        assert.ok(p.frame.name === 'blood_pool_1' || p.frame.name === 'blood_pool_2');
        assert.equal(p.depth, DEPTHS.bloodPool);
        assert.ok(p.depth < DEPTHS.zombieCorpse, 'лужи ниже трупа');
        assert.ok(Math.abs(p.scaleX - p.scaleY) < 1e-12, 'пропорция кадра лужи сохранена');
        assert.ok(p.visible);
    }
    const centerPools = pools.filter((p) => Math.hypot(p.x - x, p.y - y) < 1e-6);
    assert.equal(centerPools.length, 1, 'ровно одна центральная лужа в (x, y)');
    assert.ok(
        Math.abs(centerPools[0].displayWidth - bloodMod.BOSS_BLOOD_CENTER_POOL_WIDTH) < 1e-6,
        'центральная лужа ширины BOSS_BLOOD_CENTER_POOL_WIDTH'
    );
    assert.ok(
        pools
            .filter((p) => p !== centerPools[0])
            .every((p) => Math.hypot(p.x - x, p.y - y) <= bloodMod.BOSS_BLOOD_SCATTER_RADIUS + 1e-6),
        '18 луж разброса остаются в радиусе разброса'
    );

    assert.ok(sprays.some((s) => s.frame.name === 'blood_pierce_zombie'));
    assert.ok(sprays.every((s) => ALLOWED_BURST_FRAMES.has(s.frame.name) && s.frame.name.startsWith('blood_pierce_')));
    assert.ok(
        sprays.every((s) => s.x === x && s.y === y && Math.abs(s.originX - bloodMod.BLOOD_PIERCE_ORIGIN_X) < 1e-12),
        'в момент взрыва струи стартуют из центра узким кончиком'
    );
    const rots = sprays.map((s) => s.rotation);
    assert.ok(Math.max(...rots) - Math.min(...rots) > 5.5, 'струи покрывают полный круг 360°');
    assert.ok(sprays.every((s) => s.depth === DEPTHS.bloodPierce));
    fx.update(t0 + 250, []);
    assert.ok(
        sprays.every((s) => Math.hypot(s.x - x, s.y - y) > 20),
        'струи реально разлетаются наружу из центра, а не сидят на месте'
    );
    fx.update(t0, []);

    assert.ok(drops.every((d) => ALLOWED_BURST_FRAMES.has(d.frame.name) && d.depth === DEPTHS.bloodDrip));
    assert.ok(
        [...pools, ...sprays, ...drops].every((i) => ALLOWED_BURST_FRAMES.has(i.frame.name)),
        'только разрешённые 5 кадров крови (никаких splat1..3/drop/explosion)'
    );
    assert.ok(
        images.every((i) => i.setTintCalls === 0),
        'ни одного setTint'
    );

    // Closed-form droplet positions: at t=0 in the center, then strictly outward for each droplet.
    assert.ok(
        drops.every((d) => Math.hypot(d.x - x, d.y - y) < 1e-9),
        'в момент взрыва все капли в (x, y)'
    );
    const d0 = drops.map((d) => Math.hypot(d.x - x, d.y - y));
    fx.update(t0 + 200, []);
    const d1 = drops.map((d) => Math.hypot(d.x - x, d.y - y));
    fx.update(t0 + 400, []);
    const d2 = drops.map((d) => Math.hypot(d.x - x, d.y - y));
    for (let i = 0; i < drops.length; i++) {
        assert.ok(d1[i] > d0[i] + 20, `капля ${i} разлетелась наружу (${d1[i]})`);
        assert.ok(d2[i] > d1[i] + 1, `капля ${i} продолжает лететь дальше`);
    }

    // Droplet positions are deterministic across two independent managers.
    const second = makeMockScene();
    const fx2 = new bloodMod.BloodFxManager(second.scene);
    fx2.spawnBossBurst(x, y, t0);
    fx2.update(t0 + 400, []);
    const drops2 = second.images.filter((i) => i.name === 'bossBloodDrop');
    assert.deepEqual(
        drops.map((d) => [d.x, d.y]),
        drops2.map((d) => [d.x, d.y]),
        'позиции капель полностью детерминированы'
    );

    // Sprays have short TTL; pools and droplets last longer; after the full TTL everything is hidden and inactive.
    fx.update(t0 + bloodMod.BOSS_BLOOD_SPRAY_TTL_MS + 50, []);
    assert.ok(
        sprays.every((s) => !s.visible && !s.active),
        'струи погасли после своего TTL'
    );
    assert.ok(
        pools.every((p) => p.visible),
        'лужи ещё лежат'
    );
    fx.update(t0 + bloodMod.BOSS_BLOOD_POOL_TTL_MS + 50, []);
    assert.ok(
        [...pools, ...sprays, ...drops].every((i) => !i.visible && !i.active),
        'после максимального TTL все элементы взрыва неактивны и невидимы'
    );

    fx.destroy();
    fx.destroy();
    assert.ok(
        images.every((i) => i.destroyCount === 1),
        'destroy идемпотентен и уничтожает каждый Image один раз'
    );
});

test('spawnBossBurst: 10 быстрых взрывов подряд не создают больше капасити колец Image', () => {
    const { scene, images } = makeMockScene();
    const fx = new bloodMod.BloodFxManager(scene);
    const base = 200_000;
    for (let k = 0; k < 10; k++) {
        fx.spawnBossBurst(1000 + k * 50, 2000 - k * 30, base + k * 30);
        fx.update(base + k * 30 + 5, []);
    }
    assert.ok(images.length > 0);
    const maxRingImages =
        bloodMod.BOSS_BLOOD_POOL_RING_SIZE +
        bloodMod.BOSS_BLOOD_SPRAY_RING_SIZE +
        64 +
        bloodMod.BOSS_GORE_LIMB_RING_SIZE * 2;
    assert.ok(images.length <= maxRingImages, `создано ${images.length} Image ≤ ёмкости колец ${maxRingImages}`);
    fx.destroy();
    assert.ok(images.every((i) => i.destroyCount === 1));
});

test('FireFxManager и ObjectViewSync: огонь рисуется FireFxManager (не в views), куллинг, затухание и destroy', () => {
    const { scene, images } = makeMockScene();
    const sync = new objectViewMod.ObjectViewSync(scene);
    const fireState: ObjectState = {
        id: 'fire-1',
        type: 'fire',
        x: 100,
        y: 200,
        vx: 0,
        vy: 0,
        rotation: 0.3,
        radius: 115
    };

    sync.sync([fireState, { ...fireState, id: 'fire-2', x: 150 }], 0);
    assert.equal(sync.views.size, 0, 'ObjectViewSync не создаёт views для type:fire');
    assert.equal(images.length, 0, 'ObjectViewSync не создаёт Image для type:fire');
    assert.equal(objectViewMod.OBJECT_VIEW.fire.alpha, 0);
    sync.destroyAll();

    const fx = new fireMod.FireFxManager(scene);
    const nearView = { x: -200, y: -100, width: 800, height: 800 };
    const t0 = 5000;
    fx.update([fireState], t0, nearView);
    assert.equal(fx.entryCount, 1);

    const glow = images.find((i) => i.texture === 'zb-glow');
    const flames = images.filter((i) => i.texture === 'zb-flame');
    assert.ok(glow);
    assert.equal(flames.length, 3);
    assert.equal(glow.x, 100);
    assert.equal(glow.y, 200);
    assert.equal(glow.depth, DEPTHS.fireGlow);
    assert.equal(
        flames.every((f) => f.depth === DEPTHS.fireFlame && f.blendMode === 'ADD'),
        true
    );

    fx.update([fireState], t0 + 300, nearView);
    assert.ok(glow.visible && glow.alpha > 0.15, 'свечение огня видно после fade-in');
    assert.ok(
        flames.every((f) => f.visible && f.alpha > 0.3),
        'все 3 языка видны'
    );
    const fireRadius = fireState.radius ?? 0;
    assert.ok(
        flames.every((f) => Math.hypot(f.x - 100, f.y - 200) <= fireRadius + 1e-9),
        'языки внутри радиуса лужи'
    );

    // Pure inExpandedView and culling outside worldView (+margin).
    assert.equal(fireMod.inExpandedView(nearView, 100, 200, 0), true);
    assert.equal(fireMod.inExpandedView(nearView, -1000, 200, 0), false);
    const farView = { x: 5000, y: 5000, width: 100, height: 100 };
    fx.update([fireState], t0 + 400, farView);
    assert.equal(fx.entryCount, 1);
    assert.ok(
        [glow, ...flames].every((i) => !i.visible && !i.active),
        'вне экрана слои скрыты и неактивны'
    );

    // Returning onscreen makes them visible again.
    fx.update([fireState], t0 + 500, nearView);
    assert.ok(glow.visible && flames.every((f) => f.visible));

    // Disappearance from getVisibleObjects: smooth 350 ms fade, then destruction and removal from the Map.
    fx.update([], t0 + 600, nearView);
    assert.equal(fx.entryCount, 1);
    const alphaStart = glow.alpha;
    fx.update([], t0 + 750, nearView);
    assert.ok(glow.alpha < alphaStart && glow.alpha > 0, `alpha падает при затухании (${alphaStart} → ${glow.alpha})`);
    fx.update([], t0 + 600 + 400, nearView);
    assert.equal(fx.entryCount, 0, 'после 350 мс запись удалена');
    assert.ok(
        [glow, ...flames].every((i) => i.destroyCount === 1),
        'все 4 Image огня уничтожены'
    );

    // An id reappearing during fade revives its entry without creating duplicates.
    fx.update([{ ...fireState, id: 'fire-9' }], t0 + 2000, nearView);
    const glow9 = images.findLast((i) => i.texture === 'zb-glow');
    assert.ok(glow9);
    fx.update([], t0 + 2100, nearView);
    fx.update([{ ...fireState, id: 'fire-9' }], t0 + 2200, nearView);
    assert.equal(fx.entryCount, 1);
    assert.equal(glow9.destroyCount, 0, 'оживлённый огонь не уничтожался');
    fx.update([{ ...fireState, id: 'fire-9' }], t0 + 2300, nearView);
    assert.ok(glow9.visible);

    assert.ok(
        images.every((i) => i.setTintCalls === 0),
        'FireFxManager без setTint'
    );
    fx.destroy();
    fx.destroy();
    assert.ok(
        images.every((i) => i.destroyCount === 1),
        'FireFxManager.destroy идемпотентен'
    );
});

test("explosion kind:'blood': нет огненного шара/barrel_explosion/FX-шрапнели, musicMood не растит пик", () => {
    const bloodEv: GameEvent = { type: 'explosion', id: BOSS_ID, kind: 'blood', x: 100, y: 100, radius: 500 };
    const barrelEv: GameEvent = { type: 'explosion', id: 'bar-1', kind: 'barrel', x: 100, y: 100, radius: 500 };

    let sprites = 0;
    const sounds: string[] = [];
    let shakes = 0;
    const fxReceived: GameEvent[] = [];
    const fakeScene = {
        add: {
            sprite: () => {
                sprites += 1;
                return {
                    setScale() {
                        return this;
                    },
                    setDepth() {
                        return this;
                    },
                    once() {
                        return this;
                    },
                    play() {
                        return this;
                    }
                };
            }
        },
        sound: {
            play: (key: string) => {
                sounds.push(key);
            }
        },
        cameras: {
            main: {
                shake: () => (shakes += 1),
                worldView: { x: 0, y: 0, width: 2000, height: 2000, contains: () => true }
            }
        }
    } as unknown as Phaser.Scene;
    const flash = { createShotFlash: () => {} } as never;
    const fxStub = { handleEvents: (evs: readonly GameEvent[]) => fxReceived.push(...evs) } as never;

    effectsMod.playServerEventsFeedback(fakeScene, [bloodEv], { x: 100, y: 100 }, 'p1', flash, () => {}, fxStub);
    assert.equal(sprites, 0, 'никакого огненного спрайта explosion');
    assert.ok(!sounds.includes('barrel_explosion'), 'никакого звука barrel_explosion');
    assert.equal(shakes, 0, 'никакой тряски от взрыва бочки');
    assert.equal(fxReceived.length, 0, 'EffectsManager через playServerEventsFeedback событие blood не получает');

    // A direct EffectsManager.handleEvents call also skips blood (including id === BOSS_ID).
    const visuals: unknown[] = [];
    const directFx = Object.assign(Object.create(effectsManagerMod.EffectsManager.prototype), {
        destroyed: false,
        spawnExplosionVisual: (...args: unknown[]) => visuals.push(args)
    }) as InstanceType<EffectsManagerModule['EffectsManager']>;
    directFx.handleEvents([bloodEv, barrelEv], { x: 100, y: 100 }, 'p1');
    assert.equal(visuals.length, 1, 'EffectsManager рисует только barrel, пропуская blood у BOSS_ID');

    // A normal barrel explosion still works through playServerEventsFeedback.
    effectsMod.playServerEventsFeedback(fakeScene, [barrelEv], { x: 100, y: 100 }, 'p1', flash, () => {}, fxStub);
    assert.equal(sprites, 1);
    assert.ok(sounds.includes('barrel_explosion'));
    assert.equal(fxReceived.length, 1);

    // A blood explosion does not trigger a music peak, but a barrel explosion does.
    const peakBlood = musicMoodMod.computeMusicEventPeak({
        events: [bloodEv],
        heroPos: { x: 100, y: 100 },
        selfId: 'p1',
        ready: true,
        isDead: false
    });
    const peakBarrel = musicMoodMod.computeMusicEventPeak({
        events: [barrelEv],
        heroPos: { x: 100, y: 100 },
        selfId: 'p1',
        ready: true,
        isDead: false
    });
    assert.equal(peakBlood, 0);
    assert.ok(peakBarrel > 0);
});
