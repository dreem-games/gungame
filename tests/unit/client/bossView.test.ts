import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    BOSS_CRITICAL_HP_RATIO,
    BOSS_CRACK_HP_RATIO,
    BOSS_DISPLAY_HEIGHT,
    BOSS_DISPLAY_WIDTH,
    BOSS_ID,
    BOSS_ORIGIN_X,
    BOSS_ORIGIN_Y,
    BOSS_SPARK_DURATION_MS,
    BOSS_SPARK_HP_RATIO,
    BOSS_SPARK_INTERVAL_MS,
    INTERP_DELAY_MS
} from '../../../shared/constants.ts';
import type { GameEvent, PlayerShotEvent, SnapshotMessage } from '../../../shared/protocol.ts';
import { WEAPONS } from '../../../shared/weapons.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

type BossViewModule = typeof import('../../../src/view/bossView.ts');
const bossMod = await loadSrcModule<BossViewModule>('src/view/bossView.ts');

interface MockImage {
    texture: string;
    frame: { name: string };
    name: string;
    x: number;
    y: number;
    rotation: number;
    originX: number;
    originY: number;
    visible: boolean;
    active: boolean;
    alpha: number;
    scaleX: number;
    scaleY: number;
    displayWidth: number;
    displayHeight: number;
    tint: number | null;
    depth: number;
    destroyed: boolean;
    setOrigin(x: number, y: number): MockImage;
    setDisplaySize(w: number, h: number): MockImage;
    setScale(x: number, y?: number): MockImage;
    setPosition(x: number, y: number): MockImage;
    setRotation(r: number): MockImage;
    setAlpha(a: number): MockImage;
    setVisible(v: boolean): MockImage;
    setActive(v: boolean): MockImage;
    setBlendMode(b: string): MockImage;
    setTexture(texture: string): MockImage;
    setFrame(frame: string): MockImage;
    setTint(t: number): MockImage;
    clearTint(): MockImage;
    setDepth(d: number): MockImage;
    setName(n: string): MockImage;
    destroy(): void;
}

function makeImage(texture: string, frame?: string): MockImage {
    const img: MockImage = {
        texture,
        frame: { name: frame ?? '__BASE' },
        name: '',
        x: 0,
        y: 0,
        rotation: 0,
        originX: 0.5,
        originY: 0.5,
        visible: true,
        active: true,
        alpha: 1,
        scaleX: 1,
        scaleY: 1,
        displayWidth: 64,
        displayHeight: 64,
        tint: null,
        depth: 0,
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
        setScale(x, y = x) {
            img.scaleX = x;
            img.scaleY = y;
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
        setActive(v) {
            img.active = v;
            return img;
        },
        setBlendMode() {
            return img;
        },
        setTexture(nextTexture) {
            img.texture = nextTexture;
            return img;
        },
        setFrame(nextFrame) {
            img.frame = { name: nextFrame };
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

function makeMockScene() {
    const images: MockImage[] = [];
    const rects: { x: number; y: number; w: number; h: number }[] = [];
    const canvasKeys = new Set<string>(['level1-objects']);
    const createCanvasCalls: string[] = [];
    let graphicsCreated = 0;
    const graphics = {
        clearCount: 0,
        fillCalls: [] as number[],
        destroyed: false,
        clear() {
            graphics.clearCount += 1;
            rects.length = 0;
            return graphics;
        },
        fillStyle(color: number, _alpha?: number) {
            graphics.fillCalls.push(color);
            return graphics;
        },
        fillRect(x: number, y: number, w: number, h: number) {
            rects.push({ x, y, w, h });
            return graphics;
        },
        setDepth() {
            return graphics;
        },
        setName() {
            return graphics;
        },
        destroy() {
            graphics.destroyed = true;
        }
    };
    const playedSounds: string[] = [];
    const fakeCtx = {
        lineCap: '',
        lineJoin: '',
        strokeStyle: '',
        fillStyle: '',
        lineWidth: 1,
        beginPath() {},
        moveTo() {},
        lineTo() {},
        bezierCurveTo() {},
        closePath() {},
        fill() {},
        fillRect() {},
        stroke() {},
        createRadialGradient: () => ({ addColorStop() {} })
    };
    const scene = {
        textures: {
            exists: (key: string) => canvasKeys.has(key),
            createCanvas: (key: string) => {
                createCanvasCalls.push(key);
                canvasKeys.add(key);
                return { context: fakeCtx, refresh() {} };
            }
        },
        add: {
            image: (x: number, y: number, texture: string, frame?: string) => {
                const img = makeImage(texture, frame);
                img.x = x;
                img.y = y;
                images.push(img);
                return img;
            },
            graphics: () => {
                graphicsCreated += 1;
                return graphics;
            },
            sprite: () => ({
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
                },
                destroy() {}
            })
        },
        sound: {
            play: (key: string) => {
                playedSounds.push(key);
                return true;
            }
        },
        cameras: { main: { shake() {}, worldView: { contains: () => true } } }
    };
    return {
        scene,
        images,
        graphics,
        rects,
        playedSounds,
        createCanvasCalls,
        canvasKeys,
        getGraphicsCreated: () => graphicsCreated
    };
}

function depsWithFlash(flashes: number[][]): ConstructorParameters<typeof bossMod.BossView>[1] {
    return {
        flashManager: {
            createShotFlash: (x: number, y: number, angle: number) => {
                flashes.push([x, y, angle]);
            }
        } as unknown as ConstructorParameters<typeof bossMod.BossView>[1]['flashManager'],
        getHeroPos: () => ({ x: 3000, y: 3000 }),
        getSelfId: () => 'p1'
    };
}

test('атлас level1: кадры boss и boss_damaged оба 310×224 и лежат в разных непересекающихся областях', () => {
    const level1Path = fileURLToPath(new URL('../../../public/assets/texture/level1.json', import.meta.url));
    const level1 = JSON.parse(fs.readFileSync(level1Path, 'utf8')) as {
        frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }>;
    };
    const boss = level1.frames.boss?.frame;
    const damaged = level1.frames.boss_damaged?.frame;
    assert.ok(boss && damaged, 'оба кадра boss и boss_damaged есть в level1.json');
    assert.deepEqual({ w: boss.w, h: boss.h }, { w: 310, h: 224 });
    assert.deepEqual({ w: damaged.w, h: damaged.h }, { w: 310, h: 224 });
    const overlapX = Math.min(boss.x + boss.w, damaged.x + damaged.w) - Math.max(boss.x, damaged.x);
    const overlapY = Math.min(boss.y + boss.h, damaged.y + damaged.h) - Math.max(boss.y, damaged.y);
    assert.ok(overlapX <= 0 || overlapY <= 0, 'кадры boss и boss_damaged не пересекаются на странице');
});

test('bossDamageStage: точные пороги 60%, 40%, 20% нормализованного HP', () => {
    assert.deepEqual(bossMod.bossDamageStage(100), { cracks: false, sparks: false, critical: false });
    assert.equal(bossMod.bossDamageStage(BOSS_CRACK_HP_RATIO * 100 + 1).cracks, false);
    assert.deepEqual(bossMod.bossDamageStage(BOSS_CRACK_HP_RATIO * 100), {
        cracks: true,
        sparks: false,
        critical: false
    });
    assert.deepEqual(bossMod.bossDamageStage(BOSS_SPARK_HP_RATIO * 100), {
        cracks: true,
        sparks: true,
        critical: false
    });
    assert.deepEqual(bossMod.bossDamageStage(BOSS_CRITICAL_HP_RATIO * 100), {
        cracks: true,
        sparks: true,
        critical: true
    });
});

test('bossEyeGlowAlpha: плавное пульсирующее мерцание в 0.55..1.0 без стробоскопа и скачков', () => {
    const eyeAlphaFn = (bossMod as unknown as { bossEyeGlowAlpha?: (nowMs: number) => number }).bossEyeGlowAlpha;
    assert.equal(typeof eyeAlphaFn, 'function', 'экспортирована чистая функция bossEyeGlowAlpha');
    const alphas: number[] = [];
    for (let t = 0; t <= 12_000; t += 16) {
        const a = eyeAlphaFn!(t);
        assert.ok(a >= 0.55 - 1e-9 && a <= 1 + 1e-9, `alpha ${a} в пределах 0.55..1.0 при t=${t}`);
        alphas.push(a);
        if (t > 0)
            assert.ok(Math.abs(a - eyeAlphaFn!(t - 16)) < 0.03, `плавное изменение alpha без скачков при t=${t}`);
    }
    assert.ok(Math.max(...alphas) - Math.min(...alphas) > 0.2, 'есть заметное «то ярче, то темнее» мерцание');
});

test('BossView: корпус и кадр boss_damaged без оверлея трещин, свечение глаз без HP-полоски, электричество, огонь/дым, вспышка урона и очистка', () => {
    const { scene, images, playedSounds, createCanvasCalls, canvasKeys, getGraphicsCreated } = makeMockScene();
    const flashes: number[][] = [];
    const view = new bossMod.BossView(
        scene as unknown as ConstructorParameters<typeof bossMod.BossView>[0],
        depsWithFlash(flashes)
    );

    assert.equal(images.length, 13, '13 переиспользуемых Image создано один раз в конструкторе (без слоя трещин)');
    assert.equal(getGraphicsCreated(), 0, 'Graphics HP-полоска больше не создаётся');
    assert.equal('cracks' in view, false, 'поле оверлея трещин cracks удалено из BossView');
    assert.ok(!images.some((i) => i.name === 'bossCracks'), 'Image оверлея bossCracks не создаётся');
    assert.ok(
        !canvasKeys.has('boss-cracks') && !canvasKeys.has('boss-cracks-hot'),
        'CanvasTexture трещин boss-cracks/boss-cracks-hot больше не запекаются'
    );
    assert.ok(!createCanvasCalls.includes('boss-cracks') && !createCanvasCalls.includes('boss-cracks-hot'));
    assert.equal(view.body.frame.name, 'boss');
    assert.equal(view.body.texture, 'level1-objects');
    assert.equal(view.body.originX, BOSS_ORIGIN_X);
    assert.equal(view.body.originY, BOSS_ORIGIN_Y);
    assert.equal(view.body.displayWidth, BOSS_DISPLAY_WIDTH);
    assert.equal(view.body.displayHeight, BOSS_DISPLAY_HEIGHT);
    assert.equal(view.body.name, 'bossBody');

    const eyeGlow = (view as unknown as { eyeGlow?: MockImage }).eyeGlow;
    assert.ok(eyeGlow !== undefined, 'создан оверлей свечения красных глаз eyeGlow');
    assert.equal(eyeGlow.texture, 'boss-eye-glow');
    assert.equal(eyeGlow.tint, null, 'свечение глаз без setTint (цвет запечён в CanvasTexture)');
    assert.equal(eyeGlow.originX, BOSS_ORIGIN_X);
    assert.equal(eyeGlow.originY, BOSS_ORIGIN_Y);
    assert.equal(eyeGlow.displayWidth, BOSS_DISPLAY_WIDTH);
    assert.equal(eyeGlow.displayHeight, BOSS_DISPLAY_HEIGHT);
    assert.ok(eyeGlow.depth > view.body.depth, 'свечение глаз выше слоя корпуса босса');
    assert.ok(eyeGlow.visible && eyeGlow.active);

    // Полное здоровье: только корпус 'boss', свечение глаз (не повреждение) и никаких эффектов повреждения.
    view.update({ x: 3100, y: 3000, rotation: 0, hp: 100 }, 1000);
    assert.equal(view.body.frame.name, 'boss');
    assert.equal(eyeGlow.x, view.body.x);
    assert.equal(eyeGlow.y, view.body.y);
    assert.equal(eyeGlow.rotation, view.body.rotation);
    assert.ok(
        images.filter((i) => i !== (view.body as unknown) && i !== eyeGlow).every((i) => !i.visible),
        'эффектов повреждения нет при полном HP (свечение глаз не считается повреждением)'
    );

    // HP 55: отдельный кадр повреждённого корпуса 'boss_damaged' на том же Image с той же геометрией, без искр и огня.
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 55 }, 1020);
    assert.equal(view.body.frame.name, 'boss_damaged');
    assert.equal(view.body.originX, BOSS_ORIGIN_X);
    assert.equal(view.body.originY, BOSS_ORIGIN_Y);
    assert.equal(view.body.displayWidth, BOSS_DISPLAY_WIDTH);
    assert.equal(view.body.displayHeight, BOSS_DISPLAY_HEIGHT);
    assert.equal(view.body.x, eyeGlow.x);
    assert.equal(view.body.y, eyeGlow.y);
    assert.equal(view.body.rotation, eyeGlow.rotation);
    assert.ok(images.filter((i) => i.name === 'bossSpark').every((s) => !s.visible));

    // HP 35: повреждённый корпус + электрические разряды вспыхивают и гаснут по таймеру.
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 35 }, 1100);
    assert.equal(view.body.frame.name, 'boss_damaged');
    let sparkOnTransitions = 0;
    let wasAnySparkOn = false;
    for (let t = 0; t < 1000; t += 20) {
        view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 35 }, 2000 + t);
        const anyOn = images.filter((i) => i.name === 'bossSpark').some((s) => s.visible);
        if (anyOn && !wasAnySparkOn) sparkOnTransitions += 1;
        wasAnySparkOn = anyOn;
    }
    assert.ok(
        sparkOnTransitions > 0 && sparkOnTransitions <= (1000 / BOSS_SPARK_INTERVAL_MS) * 2 + 2,
        `число вспышек ${sparkOnTransitions} соответствует лимиту частоты`
    );
    const nextEmit = 2000 + 1200;
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 35 }, nextEmit);
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 35 }, nextEmit + BOSS_SPARK_DURATION_MS + 1);
    assert.ok(
        images.filter((i) => i.name === 'bossSpark').every((s) => !s.visible),
        'вспышка искр короткая и гаснет'
    );

    // HP 15: тот же кадр 'boss_damaged', огонь и дым видны поверх него.
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 15 }, nextEmit + 200);
    assert.equal(view.body.frame.name, 'boss_damaged');
    assert.ok(images.filter((i) => i.name === 'bossFlame').every((f) => f.visible));
    const smokes = images.filter((i) => i.name === 'bossSmoke');
    assert.ok(smokes.every((s) => s.visible && s.y < 3000));
    assert.equal(getGraphicsCreated(), 0, 'ни на одной стадии HP не создаётся Graphics HP-бара');

    // Возврат HP выше 60 (подмена снимка/респавн) возвращает здоровый кадр 'boss', свечение глаз следует за корпусом 1:1.
    view.update({ x: 3250, y: 2950, rotation: 1.3, hp: 90 }, 40_000);
    assert.equal(view.body.frame.name, 'boss');
    assert.equal(eyeGlow.x, view.body.x);
    assert.equal(eyeGlow.y, view.body.y);
    assert.ok(Math.abs(eyeGlow.rotation - view.body.rotation) < 1e-9);
    assert.equal(eyeGlow.rotation, 1.3);
    const eyeSamples: number[] = [];
    for (let t = 0; t <= 6000; t += 50) {
        view.update({ x: 3250, y: 2950, rotation: 1.3, hp: 15 }, 50_000 + t);
        assert.equal(view.body.frame.name, 'boss_damaged');
        assert.equal(eyeGlow.visible, true, 'глаза светятся и при критическом HP поверх повреждённого корпуса/огня');
        eyeSamples.push(eyeGlow.alpha);
    }
    assert.ok(
        eyeSamples.every((a) => a >= 0.4 && a <= 1.0),
        'alpha глаз остаётся в разумных пределах'
    );
    assert.ok(Math.max(...eyeSamples) - Math.min(...eyeSamples) > 0.2, 'alpha глаз реально меняется со временем');

    // Попадание по боссу (падение HP между снимками) даёт краткую подсветку корпуса, которая сбрасывается.
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 14 }, nextEmit + 300);
    assert.equal(view.body.tint, 0xffc0a0);
    assert.equal(eyeGlow.tint, null, 'подсветка попадания корпуса не тинтит запечённое свечение глаз');
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 14 }, nextEmit + 500);
    assert.equal(view.body.tint, null, 'подсветка попадания погасла через 70 мс');

    // Отложенный выстрел: не раньше INTERP_DELAY_MS, затем вспышка и звук автомата из точки события.
    const shot: PlayerShotEvent = {
        type: 'playerShot',
        playerId: BOSS_ID,
        weaponId: 'assaultRifle',
        x: 3320,
        y: 2950,
        angle: 0.2
    };
    const baseMs = nextEmit + 600;
    view.queueShots([shot], baseMs);
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 90 }, baseMs + INTERP_DELAY_MS - 10);
    assert.equal(flashes.length, 0, 'до истечения INTERP_DELAY_MS вспышка не показана');
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 90 }, baseMs + INTERP_DELAY_MS + 1);
    assert.equal(flashes.length, 1);
    assert.equal(flashes[0][0], shot.x);
    assert.equal(flashes[0][1], shot.y);
    assert.ok(playedSounds.includes(WEAPONS.assaultRifle.sound));

    // Смерть/выход из видимости/SHUTDOWN: destroy идемпотентен, удаляет все объекты и сбрасывает очередь выстрелов.
    view.queueShots([shot], baseMs + INTERP_DELAY_MS);
    view.destroy();
    view.destroy();
    assert.ok(
        images.every((i) => i.destroyed),
        'все 13 Image (включая свечение глаз) уничтожены'
    );
    assert.equal(getGraphicsCreated(), 0);
    const flashCountAtDestroy = flashes.length;
    view.update({ x: 3100, y: 3000, rotation: 0, hp: 100 }, baseMs + 10_000);
    assert.equal(flashes.length, flashCountAtDestroy, 'после destroy очередные выстрелы не всплывают');
});

test('BossView: свечение глаз кэширует текстуру через tm.exists между инстансами, синхронизирует visible и не утекает', () => {
    const { scene, images, createCanvasCalls, canvasKeys } = makeMockScene();
    const flashes: number[][] = [];
    const view1 = new bossMod.BossView(
        scene as unknown as ConstructorParameters<typeof bossMod.BossView>[0],
        depsWithFlash(flashes)
    );
    const view2 = new bossMod.BossView(
        scene as unknown as ConstructorParameters<typeof bossMod.BossView>[0],
        depsWithFlash(flashes)
    );
    assert.equal(
        createCanvasCalls.filter((k) => k === 'boss-eye-glow').length,
        1,
        "CanvasTexture 'boss-eye-glow' запечена один раз и переиспользуется вторым BossView"
    );
    assert.equal(images.length, 26, 'по 13 Image на каждый BossView, ни одного Graphics HP-бара');

    const eye1 = (view1 as unknown as { eyeGlow: MockImage }).eyeGlow;
    view1.body.setVisible(false).setActive(false);
    view1.update({ x: 3100, y: 3000, rotation: 0, hp: 80 }, 5000);
    assert.equal(eye1.visible, false, 'при скрытом корпусе свечение глаз скрыто');
    assert.equal(eye1.active, false, 'при неактивном корпусе свечение глаз неактивно');
    view1.body.setVisible(true).setActive(true);
    view1.update({ x: 3100, y: 3000, rotation: 0, hp: 80 }, 5050);
    assert.equal(eye1.visible, true);

    view1.destroy();
    assert.equal(eye1.destroyed, true);
    assert.equal(
        canvasKeys.has('boss-eye-glow'),
        true,
        "текстура 'boss-eye-glow' остаётся в TextureManager после destroy()"
    );
    view2.destroy();
    assert.ok(
        images.every((i) => i.destroyed),
        'все Image обоих инстансов уничтожены'
    );
});

const mkBossShot = (x: number): PlayerShotEvent => ({
    type: 'playerShot',
    playerId: BOSS_ID,
    weaponId: 'assaultRifle',
    x,
    y: 3000,
    angle: 0
});

test('BossView: очередь выстрелов ограничена, протухшие после фона не залпом, не больше лимита FX за кадр', () => {
    const { scene, playedSounds } = makeMockScene();
    const flashes: number[][] = [];
    const view = new bossMod.BossView(
        scene as unknown as ConstructorParameters<typeof bossMod.BossView>[0],
        depsWithFlash(flashes)
    );
    const state = { x: 3100, y: 3000, rotation: 0, hp: 100 };

    // Замороженное время фона (5 с без update): выстрел протух и при возврате НЕ звучит.
    view.queueShots([mkBossShot(3320)], 10_000);
    view.update(state, 10_000 + INTERP_DELAY_MS + 500);
    assert.equal(flashes.length, 0, 'протухший выстрел из фоновой вкладки не проигрывается');
    assert.equal(playedSounds.length, 0);

    // Свежий выстрел в пределах окна задержки доигрывается.
    view.queueShots([mkBossShot(3330)], 11_000);
    view.update(state, 11_000 + INTERP_DELAY_MS + 50);
    assert.equal(flashes.length, 1, 'свежий выстрел проигрывается');

    // Залп из 40 выстрелов в очереди сжимается до лимита и не выдаёт больше 4 FX в один кадр.
    const many = Array.from({ length: 40 }, (_, i) => mkBossShot(3400 + i));
    view.queueShots(many, 12_000);
    view.update(state, 12_000 + INTERP_DELAY_MS + 5);
    assert.equal(flashes.length - 1, 4, 'за один кадр проигрывается не больше 4 выстрелов');
    view.update(state, 12_000 + INTERP_DELAY_MS + 15);
    assert.equal(flashes.length - 1, 4, 'остаток переполненного залпа отброшен и не звучит следующим кадром');

    // В фоновой вкладке очередь не растёт бесконечно: серия из 500 выстрелов без update не приводит к 500 FX при возврате.
    for (let k = 0; k < 10; k++) view.queueShots(many, 13_000);
    view.update(state, 13_000 + INTERP_DELAY_MS + 10);
    assert.ok(flashes.length - 5 <= 4, `максимум 4 FX после фоновой серии, получено ${flashes.length - 5}`);

    view.destroy();
});

test('GameScene.handleSnapshot: выстрелы босса идут в BossView отложенно, взрыв сразу, human-карты не пачкаются', async () => {
    const mod = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');
    const queued: { events: PlayerShotEvent[]; nowMs: number }[] = [];
    const humanFlashes: number[][] = [];
    const bossViewStub = {
        queueShots(events: readonly PlayerShotEvent[], nowMs: number) {
            queued.push({ events: [...events], nowMs });
        }
    };
    const self = {
        id: 'p1',
        x: 3000,
        y: 3000,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead: false,
        teleportSeq: 0,
        stamina: 100,
        weaponId: 'rifle' as const,
        ammo: 5,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2
    };
    const events: GameEvent[] = [
        { type: 'playerShot', playerId: BOSS_ID, weaponId: 'assaultRifle', x: 3200, y: 3000, angle: 0.1 },
        { type: 'playerShot', playerId: 'p2', weaponId: 'rifle', x: 2900, y: 3000, angle: Math.PI },
        { type: 'explosion', id: BOSS_ID, kind: 'barrel', x: 3300, y: 3000, radius: 500 }
    ];
    const msg: SnapshotMessage = {
        v: 3,
        type: 'snapshot',
        baseline: false,
        tick: 5,
        serverTimeMs: 5000,
        self,
        players: [],
        objects: [],
        removedPlayers: [BOSS_ID],
        removedObjects: [],
        events
    };

    const handledImmediate: GameEvent[][] = [];
    const scene = Object.assign(Object.create(mod.GameScene.prototype), {
        network: {
            objects: new Map(),
            self,
            playerId: 'p1',
            connectionState: 'connected',
            getSnapshotServerAgeMs: () => 10,
            getSnapshotAgeMs: () => 10,
            isReady: () => true
        },
        localHero: {
            snapTo() {},
            applyServerState() {},
            flashDamage() {},
            predictor: { visual: () => ({ x: 3000, y: 3000 }) }
        },
        inputManager: { syncWeaponId() {} },
        game: { events: { emit() {} } },
        flashManager: {
            createShotFlash: (x: number, y: number) => humanFlashes.push([x, y])
        },
        add: {
            sprite: () => ({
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
                },
                destroy() {}
            })
        },
        cameras: { main: { shake() {}, worldView: { contains: () => true } } },
        effects: {
            handleEvents: (evs: readonly GameEvent[]) => handledImmediate.push([...evs])
        },
        sound: { play() {}, removeByKey() {} },
        time: { now: 777 },
        lastDamageSoundAtMs: Number.NEGATIVE_INFINITY,
        lastPlayerId: 'p1',
        lastAmmoKey: '',
        lastOverlay: { text: '', visible: false },
        recoilByPlayer: new Map(),
        remoteWeaponIds: new Map(),
        deathSoundState: null,
        bossView: bossViewStub
    });

    (scene as unknown as { handleSnapshot(msg: SnapshotMessage): void }).handleSnapshot(msg);

    assert.equal(queued.length, 1);
    assert.equal(queued[0].events.length, 1);
    assert.equal(queued[0].events[0].playerId, BOSS_ID);
    assert.ok(Number.isFinite(queued[0].nowMs) && Math.abs(queued[0].nowMs - performance.now()) < 2000);
    assert.deepEqual(scene.recoilByPlayer.get('p2'), 1);
    assert.equal(scene.recoilByPlayer.has(BOSS_ID), false);
    assert.equal(scene.remoteWeaponIds.has(BOSS_ID), false);
    // Немедленно проигрались человеческий выстрел и взрыв (2 вспышки/спрайта), без мгновенной вспышки босса.
    assert.equal(humanFlashes.length, 1);
    assert.equal(humanFlashes[0][0], 2900);
    assert.equal(handledImmediate.length, 1);
    assert.equal(handledImmediate[0].length, 2);
    assert.ok(handledImmediate[0].some((e) => e.type === 'explosion' && e.id === BOSS_ID));
});
