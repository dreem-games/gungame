import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    BOSS_CRITICAL_HP_RATIO,
    BOSS_CRACK_HP_RATIO,
    BOSS_ID,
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
const artMod = await loadSrcModule<typeof import('../../../src/view/robotBossArt.ts')>('src/view/robotBossArt.ts');
const depthsMod = await loadSrcModule<typeof import('../../../src/view/depths.ts')>('src/view/depths.ts');
const DEPTHS = depthsMod.DEPTHS;
const { RB_BACKPACK, RB_EYE_LOCAL, RB_FX_TEXTURE_KEYS, RB_TORSO_LAYER } = artMod;

interface FakeLoop {
    key: string;
    loop: boolean;
    volume: number;
    isPlaying: boolean;
    playCalls: number;
    stopCalls: number;
    destroyCalls: number;
    setVolume(v: number): FakeLoop;
    play(): boolean;
    stop(): boolean;
    destroy(): void;
}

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
    blendMode: string | number;
    depth: number;
    destroyed: boolean;
    destroyCalls: number;
    setOrigin(x: number, y: number): MockImage;
    setDisplaySize(w: number, h: number): MockImage;
    setScale(x: number, y?: number): MockImage;
    setPosition(x: number, y: number): MockImage;
    setRotation(r: number): MockImage;
    setAlpha(a: number): MockImage;
    setVisible(v: boolean): MockImage;
    setActive(v: boolean): MockImage;
    setBlendMode(b: string | number): MockImage;
    setTexture(texture: string, frame?: string, updateSize?: boolean, updateOrigin?: boolean): MockImage;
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
        blendMode: 0,
        depth: 0,
        destroyed: false,
        destroyCalls: 0,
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
        setBlendMode(b) {
            img.blendMode = b;
            return img;
        },
        setTexture(nextTexture, nextFrame) {
            img.texture = nextTexture;
            img.frame = { name: nextFrame ?? '__BASE' };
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
            img.destroyCalls += 1;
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
    const removedKeys: string[] = [];
    const loops: FakeLoop[] = [];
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
            },
            add: (key: string, config: { loop: boolean; volume: number }): FakeLoop => {
                const loop: FakeLoop = {
                    key,
                    loop: config.loop,
                    volume: config.volume,
                    isPlaying: false,
                    playCalls: 0,
                    stopCalls: 0,
                    destroyCalls: 0,
                    setVolume(v) {
                        loop.volume = v;
                        return loop;
                    },
                    play() {
                        loop.playCalls += 1;
                        loop.isPlaying = true;
                        return true;
                    },
                    stop() {
                        loop.stopCalls += 1;
                        loop.isPlaying = false;
                        return true;
                    },
                    destroy() {
                        loop.destroyCalls += 1;
                    }
                };
                loops.push(loop);
                return loop;
            },
            removeByKey: (key: string) => {
                removedKeys.push(key);
                return 0;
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
        removedKeys,
        loops,
        createCanvasCalls,
        canvasKeys,
        getGraphicsCreated: () => graphicsCreated
    };
}

function depsWithFlash(
    flashes: number[][],
    extra: Partial<ConstructorParameters<typeof bossMod.BossView>[1]> = {}
): ConstructorParameters<typeof bossMod.BossView>[1] {
    return {
        flashManager: {
            createShotFlash: (x: number, y: number, angle: number) => {
                flashes.push([x, y, angle]);
            }
        } as unknown as ConstructorParameters<typeof bossMod.BossView>[1]['flashManager'],
        getHeroPos: () => ({ x: 3000, y: 3000 }),
        getSelfId: () => 'p1',
        ...extra
    };
}

function worldPointFromImg(img: MockImage, lx: number, ly: number): { x: number; y: number } {
    const c = Math.cos(img.rotation);
    const s = Math.sin(img.rotation);
    return { x: img.x + lx * c - ly * s, y: img.y + lx * s + ly * c };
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

test('BossView: многослойный робот (ноги/торс/голова/руки ok/dmg), eyeGlow за головой, FX рюкзака, hit-tint и очистка 30 Image', () => {
    const { scene, images, playedSounds, removedKeys, loops, createCanvasCalls, canvasKeys, getGraphicsCreated } =
        makeMockScene();
    const flashes: number[][] = [];
    const view = new bossMod.BossView(
        scene as unknown as ConstructorParameters<typeof bossMod.BossView>[0],
        depsWithFlash(flashes, { removeSound: (key) => scene.sound.removeByKey(key) })
    );

    assert.equal(
        images.length,
        30,
        '30 предсозданных Image у BossView (6 частей тела + eyeGlow + arcGlow + 2 дуги + fireGlow + 3 пламени + 16 дыма)'
    );
    assert.equal(getGraphicsCreated(), 0, 'Graphics HP-полоска больше не создаётся');
    assert.equal('cracks' in view, false, 'поле оверлея трещин cracks удалено из BossView');
    assert.ok(!images.some((i) => i.name === 'bossCracks'), 'Image оверлея bossCracks не создаётся');
    assert.ok(
        !canvasKeys.has('boss-cracks') && !canvasKeys.has('boss-cracks-hot'),
        'CanvasTexture трещин boss-cracks/boss-cracks-hot больше не запекаются'
    );
    assert.ok(!createCanvasCalls.includes('boss-cracks') && !createCanvasCalls.includes('boss-cracks-hot'));

    assert.equal(view.body.texture, 'robot-boss-torso-ok');
    assert.equal(view.body.frame.name, '__BASE');
    assert.equal(view.body.originX, RB_TORSO_LAYER.originX);
    assert.equal(view.body.originY, RB_TORSO_LAYER.originY);
    assert.equal(view.body.scaleX, 1);
    assert.equal(view.body.scaleY, 1);
    assert.equal(view.body.name, 'bossBody');
    assert.equal(view.body.depth, DEPTHS.heroAndProjectile);

    const eyeGlow = (view as unknown as { eyeGlow: MockImage }).eyeGlow;
    assert.ok(eyeGlow !== undefined, 'создан оверлей свечения красных глаз eyeGlow');
    assert.equal(eyeGlow.texture, 'robot-boss-eye-glow');
    assert.equal(eyeGlow.tint, null, 'свечение глаз без setTint (цвет запечён в CanvasTexture)');
    assert.equal(eyeGlow.blendMode, 'ADD');
    assert.equal(eyeGlow.originX, 0.5);
    assert.equal(eyeGlow.originY, 0.5);
    assert.equal(eyeGlow.depth, DEPTHS.bossEyeGlow);
    assert.ok(eyeGlow.visible && eyeGlow.active);

    // Full health: exactly 7 layers visible (6 body parts + eyeGlow), all 23 FX Images hidden.
    view.update({ x: 3100, y: 3000, rotation: 0, hp: 100, teleportSeq: 1 }, 1000, 1 / 60);
    assert.deepEqual(
        images
            .filter((i) => i.visible)
            .map((i) => i.name)
            .toSorted(),
        ['bossArmL', 'bossArmR', 'bossBody', 'bossEyeGlow', 'bossHead', 'bossLegL', 'bossLegR'],
        'при HP 100 видимы только body, head, armL, armR, legL, legR, eyeGlow (остальные 23 Image невидимы)'
    );
    assert.equal(images.filter((i) => i.name === 'bossLegL' || i.name === 'bossLegR').length, 2, 'две ноги');
    for (const leg of [view.legL, view.legR] as unknown as MockImage[]) {
        assert.equal(leg.texture, 'robot-boss-leg');
        assert.equal(leg.originX, 16 / 128);
        assert.equal(leg.originY, 0.5);
        assert.equal(leg.depth, DEPTHS.heroLegs);
        assert.equal(leg.tint, null);
        assert.ok(Math.abs(leg.scaleX - leg.scaleY) < 1e-12, 'ноги масштабируются равномерно');
    }
    const expectedEye = worldPointFromImg(view.head as unknown as MockImage, RB_EYE_LOCAL.x, RB_EYE_LOCAL.y);
    assert.ok(Math.hypot(eyeGlow.x - expectedEye.x, eyeGlow.y - expectedEye.y) < 1e-6, 'eyeGlow привязан к голове');
    assert.equal(eyeGlow.rotation, (view.head as unknown as MockImage).rotation);

    // HP 55: one flag switches torso and both arm textures from ok → dmg without changing origin/scale; no sparks.
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 55, teleportSeq: 1 }, 1020, 0.02);
    assert.equal(view.body.texture, 'robot-boss-torso-dmg');
    assert.equal((view.armL as unknown as MockImage).texture, 'robot-boss-arm-l-dmg');
    assert.equal((view.armR as unknown as MockImage).texture, 'robot-boss-arm-r-dmg');
    assert.equal((view.head as unknown as MockImage).texture, 'robot-boss-head');
    assert.equal(view.body.originX, RB_TORSO_LAYER.originX);
    assert.equal(view.body.originY, RB_TORSO_LAYER.originY);
    assert.equal(view.body.scaleX, 1);
    assert.equal(view.body.scaleY, 1);
    assert.equal((view.armL as unknown as MockImage).originX, artMod.RB_ARM_L_LAYER.originX);
    assert.ok(images.filter((i) => i.name === 'bossSpark').every((s) => !s.visible));

    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 90, teleportSeq: 1 }, 1040, 0.02);
    assert.equal(view.body.texture, 'robot-boss-torso-ok');
    assert.equal((view.armL as unknown as MockImage).texture, 'robot-boss-arm-l-ok');
    assert.equal((view.armR as unknown as MockImage).texture, 'robot-boss-arm-r-ok');

    // HP 35: damaged torso and original spark windows; sparks and arcGlow at the backpack, away from the head, without tint, ADD.
    let sparkOnTransitions = 0;
    let wasAnySparkOn = false;
    for (let t = 0; t < 1000; t += 20) {
        view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 35, teleportSeq: 1 }, 2000 + t, 0.02);
        const anyOn = images.filter((i) => i.name === 'bossSpark').some((s) => s.visible);
        if (anyOn && !wasAnySparkOn) sparkOnTransitions += 1;
        wasAnySparkOn = anyOn;
    }
    assert.ok(
        sparkOnTransitions > 0 && sparkOnTransitions <= (1000 / BOSS_SPARK_INTERVAL_MS) * 2 + 2,
        `число вспышек ${sparkOnTransitions} соответствует лимиту частоты`
    );
    const nextEmit = 2000 + 1200;
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 35, teleportSeq: 1 }, nextEmit, 0.05);
    const headImg = view.head as unknown as MockImage;
    const bodyImg = view.body as unknown as MockImage;
    const expectedArc = worldPointFromImg(bodyImg, RB_BACKPACK.arcLocal.x, RB_BACKPACK.arcLocal.y);
    const arcGlowImg = images.find((i) => i.name === 'bossArcGlow') as MockImage;
    assert.ok(arcGlowImg.visible, 'bossArcGlow виден в активном окне искр');
    assert.ok(Math.hypot(arcGlowImg.x - expectedArc.x, arcGlowImg.y - expectedArc.y) < 1, 'arcGlow у точки рюкзака');
    assert.ok(Math.hypot(arcGlowImg.x - headImg.x, arcGlowImg.y - headImg.y) > 40, 'свечение дуг вдали от головы');
    assert.equal(arcGlowImg.tint, null);
    assert.equal(arcGlowImg.blendMode, 'ADD');
    assert.ok(
        images
            .filter((i) => i.name === 'bossSpark' && i.visible)
            .every(
                (s) =>
                    Math.hypot(s.x - expectedArc.x, s.y - expectedArc.y) < 1 &&
                    Math.hypot(s.x - headImg.x, s.y - headImg.y) > 40 &&
                    s.tint === null &&
                    s.blendMode === 'ADD'
            ),
        'видимые bossSpark стоят у точки рюкзака (<1 px), далеко от головы (>40 px), без тинта и в ADD'
    );
    assert.ok(
        images.some((i) => i.name === 'bossSpark' && i.visible),
        'на тике начала окна искры реально видимы'
    );
    view.update(
        { x: 3100, y: 3000, rotation: 0.4, hp: 35, teleportSeq: 1 },
        nextEmit + BOSS_SPARK_DURATION_MS + 1,
        0.071
    );
    assert.ok(
        images.filter((i) => i.name === 'bossSpark').every((s) => !s.visible),
        'вспышка искр короткая и гаснет'
    );

    // HP 15: 3 flames correspond one-to-one to the three flameLocals, with scales, backward -X direction and smoke until fade.
    const startCrit = nextEmit + 200;
    for (let t = 0; t <= 1000; t += 50) {
        view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 15, teleportSeq: 1 }, startCrit + t, 0.05);
        const flames = images.filter((i) => i.name === 'bossFlame');
        assert.equal(flames.length, 3);
        assert.ok(
            flames.every((f) => f.visible),
            'все 3 bossFlame видимы при critical HP'
        );
        const expFlames = RB_BACKPACK.flameLocals.map((p) => worldPointFromImg(bodyImg, p.x, p.y));
        for (const f of flames) {
            const dists = expFlames.map((p) => Math.hypot(f.x - p.x, f.y - p.y));
            const best = dists.indexOf(Math.min(...dists));
            assert.ok(dists[best] < 1e-6, `язык пламени совпадает с точкой рюкзака (<1e-6, факт ${dists[best]})`);
            assert.ok(f.scaleY >= 0.3 - 1e-9 && f.scaleY <= 0.65 + 1e-9, `scaleY языка ${f.scaleY} в 0.3..0.65`);
            if (best === 2)
                assert.ok(f.scaleY >= 0.32 - 1e-9 && f.scaleY <= 0.48 + 1e-9, 'центральный язык 0.32..0.48');
            else assert.ok(f.scaleY >= 0.42 - 1e-9 && f.scaleY <= 0.62 + 1e-9, 'боковой язык 0.42..0.62');
            assert.ok(f.alpha >= 0.75 - 1e-9 && f.alpha <= 0.95 + 1e-9, `alpha языка ${f.alpha} в 0.75..0.95`);
            const tipDx = Math.sin(f.rotation);
            const tipDy = -Math.cos(f.rotation);
            const backX = -Math.cos(bodyImg.rotation);
            const backY = -Math.sin(bodyImg.rotation);
            assert.ok(tipDx * backX + tipDy * backY > 0.98, 'остриё языка смотрит назад по -X торса');
            assert.ok(Math.hypot(f.x - headImg.x, f.y - headImg.y) > 50, 'язык пламени далеко от головы (>50 px)');
            assert.equal(f.tint, null);
            assert.equal(f.blendMode, 'ADD');
            assert.equal(f.originX, 0.5);
            assert.ok(Math.abs(f.originY - 0.88) < 1e-9);
        }
        // Nearest indices match one-to-one (no two flames share a point).
        const nearest = flames.map((f) => {
            const dists = expFlames.map((p) => Math.hypot(f.x - p.x, f.y - p.y));
            return dists.indexOf(Math.min(...dists));
        });
        assert.equal(new Set(nearest).size, 3, 'соответствие языков трём точкам взаимно однозначно');
        const visibleSmoke = images.filter((i) => i.name === 'bossSmoke' && i.visible).length;
        assert.ok(visibleSmoke > 0 && visibleSmoke <= 16, `видимый дым ${visibleSmoke} в диапазоне 1..16`);
    }
    assert.equal(getGraphicsCreated(), 0, 'ни на одной стадии HP не создаётся Graphics HP-бара');

    const visibleBeforeExit = images.filter((i) => i.name === 'bossSmoke' && i.visible).length;
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 90, teleportSeq: 1 }, startCrit + 1100, 0.05);
    let prevVisibleSmoke = images.filter((i) => i.name === 'bossSmoke' && i.visible).length;
    assert.ok(prevVisibleSmoke <= visibleBeforeExit, 'при выходе из critical новые клубы сразу не спавнятся');
    for (let t = 50; t <= 2500; t += 50) {
        view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 90, teleportSeq: 1 }, startCrit + 1100 + t, 0.05);
        const curVisible = images.filter((i) => i.name === 'bossSmoke' && i.visible).length;
        assert.ok(
            curVisible <= prevVisibleSmoke,
            'после выхода из critical видимый дым только убывает (не спавнится новый)'
        );
        prevVisibleSmoke = curVisible;
    }
    assert.ok(
        images.filter((i) => i.name === 'bossSmoke').every((s) => !s.visible && s.alpha === 0),
        'после перехода на HP 90 за 2.5 с весь выпущенный дым погас и скрыт'
    );

    // Stationary body at HP 100: eyeGlow above body at all HP values and visible/active synchronized with body.
    view.update({ x: 3250, y: 2950, rotation: 0, hp: 90, teleportSeq: 1 }, 50_000, 0.05);
    view.update({ x: 3250, y: 2950, rotation: 0, hp: 90, teleportSeq: 1 }, 50_060, 0.06);
    assert.equal(view.body.texture, 'robot-boss-torso-ok');
    assert.equal(eyeGlow.visible, true);

    // Torso follows server rotation exactly, head follows bossAimAngle immediately, arms follow bossArmAngles.
    const dtTurn = 1 / 60;
    const armAnglesTurn: [number, number] = [0.95, 1.05];
    for (let k = 1; k <= 12; k++) {
        const rotT = k * dtTurn;
        const bodyAngle = 0.2 + k * 0.002;
        view.update(
            {
                x: 3250,
                y: 2950,
                rotation: bodyAngle,
                bossAimAngle: 1.1,
                bossArmAngles: armAnglesTurn,
                hp: 90,
                teleportSeq: 1
            },
            50_100 + rotT * 1000,
            dtTurn
        );
        const bodyRot = (view.body as unknown as MockImage).rotation;
        const headRot = (view.head as unknown as MockImage).rotation;
        assert.equal(bodyRot, bodyAngle, `торс равен серверному r.rotation на кадре ${k}`);
        assert.ok(Math.abs(headRot - 1.1) < 1e-9, `голова сразу по bossAimAngle на кадре ${k}`);
        assert.ok(
            Math.abs((view.armL as unknown as MockImage).rotation - armAnglesTurn[0]) < 1e-9 &&
                Math.abs((view.armR as unknown as MockImage).rotation - armAnglesTurn[1]) < 1e-9,
            `руки по bossArmAngles на кадре ${k}`
        );
    }
    const headNow = view.head as unknown as MockImage;
    const eyeFromHead = worldPointFromImg(headNow, RB_EYE_LOCAL.x, RB_EYE_LOCAL.y);
    assert.ok(Math.hypot(eyeGlow.x - eyeFromHead.x, eyeGlow.y - eyeFromHead.y) < 1e-6, 'eyeGlow следует за головой');
    assert.ok(Math.abs(eyeGlow.rotation - headNow.rotation) < 1e-12, 'rotation eyeGlow равен rotation головы');

    // A hit on the boss (HP drop between snapshots) briefly highlights the body; FX and eyeGlow are not tinted.
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 14, teleportSeq: 1 }, nextEmit + 2000, 0.05);
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 14, teleportSeq: 1 }, nextEmit + 2050, 0.05);
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 13, teleportSeq: 1 }, nextEmit + 2100, 0.05);
    assert.equal(view.body.tint, 0xffc0a0);
    assert.equal(eyeGlow.tint, null, 'подсветка попадания корпуса не тинтит запечённое свечение глаз');
    assert.ok(
        images.filter((i) => i !== (view.body as unknown as MockImage)).every((i) => i.tint === null),
        'ни один слой кроме body не получает setTint (ноги/голова/руки/FX без тинта)'
    );
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 13, teleportSeq: 1 }, nextEmit + 2300, 0.2);
    assert.equal(view.body.tint, null, 'подсветка попадания погасла через 70 мс');

    // Delayed shot: no earlier than INTERP_DELAY_MS, followed by flash and SMG sound at the event position.
    const shot: PlayerShotEvent = {
        type: 'playerShot',
        playerId: BOSS_ID,
        weaponId: 'assaultRifle',
        x: 3320,
        y: 2950,
        angle: 0.2
    };
    const baseMs = nextEmit + 3000;
    view.queueShots([shot], baseMs);
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 90, teleportSeq: 1 }, baseMs + INTERP_DELAY_MS - 10);
    assert.equal(flashes.length, 0, 'до истечения INTERP_DELAY_MS вспышка не показана');
    view.update({ x: 3100, y: 3000, rotation: 0.4, hp: 90, teleportSeq: 1 }, baseMs + INTERP_DELAY_MS + 1);
    assert.equal(flashes.length, 1);
    assert.equal(flashes[0][0], shot.x);
    assert.equal(flashes[0][1], shot.y);
    assert.ok(playedSounds.includes(WEAPONS.assaultRifle.sound));

    // Before destroy, explicitly create an active servo loop (steady rotation without aim jumps, listener 100 px away).
    const startRotForServo = (view.body as unknown as MockImage).rotation;
    const servoDt = 1 / 60;
    const nowBeforeDestroyBase = baseMs + INTERP_DELAY_MS + 1000;
    const loopsBeforeServoCheck = loops.length;
    for (let k = 1; k <= 60; k++) {
        const rotation = startRotForServo + 2.4 * k * servoDt;
        view.update(
            { x: 3100, y: 3000, rotation, hp: 100, teleportSeq: 1 },
            nowBeforeDestroyBase + k * servoDt * 1000,
            servoDt
        );
    }
    const servoLoopsBeforeDestroy = loops.slice(loopsBeforeServoCheck).filter((l) => l.key === 'robot_turn');
    assert.equal(
        servoLoopsBeforeDestroy.length,
        1,
        'перед destroy в этом тесте реально создана ровно 1 петля robot_turn'
    );
    assert.equal(servoLoopsBeforeDestroy[0].isPlaying, true, 'созданная петля перед destroy играет');
    assert.equal(servoLoopsBeforeDestroy[0].stopCalls, 0);
    assert.equal(servoLoopsBeforeDestroy[0].destroyCalls, 0);

    // Death / leaving view / SHUTDOWN: destroy is idempotent, destroys all 30 Images exactly once and removes robot_step.
    view.queueShots([shot], baseMs + INTERP_DELAY_MS);
    view.destroy();
    view.destroy();
    assert.ok(
        images.every((i) => i.destroyed && i.destroyCalls === 1),
        'все 30 Image (ноги, торс, голова, руки, свечение глаз и FX) уничтожены ровно по одному разу'
    );
    assert.equal(images.length, 30);
    assert.ok(removedKeys.includes('robot_step'), 'destroy вызвал removeSound для robot_step');
    assert.ok(!removedKeys.includes('robot_turn'), 'removeByKey для петли robot_turn НЕ вызывается');
    assert.equal(servoLoopsBeforeDestroy.length, 1, 'непустой список петель этого теста — проверка не вакуумна');
    assert.ok(
        servoLoopsBeforeDestroy.every((l) => l.stopCalls === 1 && l.destroyCalls === 1),
        'активная петля robot_turn остановлена и уничтожена ровно по одному разу в destroy'
    );
    assert.equal(getGraphicsCreated(), 0);
    const flashCountAtDestroy = flashes.length;
    const loopsCountAtDestroy = loops.length;
    view.update({ x: 3100, y: 3000, rotation: 0, hp: 100 }, baseMs + 10_000);
    assert.equal(flashes.length, flashCountAtDestroy, 'после destroy очередные выстрелы не всплывают');
    assert.equal(loops.length, loopsCountAtDestroy, 'после destroy петля серво не перезапускается');
});

test('BossView: eyeGlow и 6 FX CanvasTexture запекаются по 1 разу между инстансами, синхронизируют visible/active и не текут', () => {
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
        createCanvasCalls.filter((k) => k === 'robot-boss-eye-glow').length,
        1,
        "CanvasTexture 'robot-boss-eye-glow' запечена один раз и переиспользуется вторым BossView"
    );
    for (const key of RB_FX_TEXTURE_KEYS) {
        assert.equal(
            createCanvasCalls.filter((k) => k === key).length,
            1,
            `FX текстура ${key} запекается ровно 1 раз на два BossView`
        );
    }
    assert.equal(images.length, 60, 'по 30 Image на каждый BossView, ни одного Graphics HP-бара');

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
    for (const key of RB_FX_TEXTURE_KEYS) {
        assert.equal(canvasKeys.has(key), true, `текстура ${key} остаётся в TextureManager после destroy()`);
    }
    view2.destroy();
    assert.ok(
        images.every((i) => i.destroyed && i.destroyCalls === 1),
        'все Image обоих инстансов уничтожены ровно один раз'
    );
});

test('BossView: петля robot_turn управляется через scene.sound.add/handle, SFX-слайдером и гейтом кэша; без removeByKey', () => {
    const { scene, loops, removedKeys } = makeMockScene();
    let sfxScale = 1;
    const view = new bossMod.BossView(
        scene as unknown as ConstructorParameters<typeof bossMod.BossView>[0],
        depsWithFlash([], {
            getSfxVolumeScale: () => sfxScale,
            isAudioUnlocked: () => true
        })
    );
    const dt = 1 / 60;
    let totalFrames = 0;
    const runTurn = (seconds: number, startNow: number): number => {
        const frames = Math.max(1, Math.round(seconds / dt));
        for (let k = 1; k <= frames; k++) {
            totalFrames += 1;
            const nowMs = startNow + k * dt * 1000;
            const rotation = (totalFrames * 2.4 * dt) % (Math.PI * 2);
            view.update({ x: 3100, y: 3000, rotation, hp: 100, teleportSeq: 1 }, nowMs, dt);
        }
        return startNow + frames * dt * 1000;
    };

    let now = runTurn(3, 10_000);
    const robotLoops = loops.filter((l) => l.key === 'robot_turn');
    assert.equal(robotLoops.length, 1, 'за 3 с непрерывного вращения создан ровно 1 loop robot_turn');
    const v1 = robotLoops[0];
    assert.ok(v1.isPlaying && v1.playCalls === 1, 'петля запущена один раз через handle.play()');

    now = runTurn(0.5, now);
    const volFull = v1.volume;
    assert.ok(volFull > 0.1, `на вращении петля слышима (volume=${volFull})`);
    sfxScale = 0.5;
    now = runTurn(1 / 60, now);
    assert.ok(
        v1.volume >= volFull * 0.45 - 1e-6 && v1.volume <= volFull * 0.55 + 1e-6,
        `при SFX 50% громкость петли ≈ половине (${v1.volume} от ${volFull})`
    );
    sfxScale = 0;
    runTurn(1 / 60, now);
    assert.equal(v1.stopCalls, 1, 'при SFX 0% голос остановлен в тот же кадр 1 раз');
    assert.equal(v1.destroyCalls, 1, 'при SFX 0% голос уничтожен в тот же кадр 1 раз');
    assert.equal(v1.isPlaying, false);

    // Returning the slider to 1 while rotation continues starts a new voice.
    sfxScale = 1;
    now = runTurn(0.5, now + dt * 1000);
    const allRobotLoops = loops.filter((l) => l.key === 'robot_turn');
    assert.equal(allRobotLoops.length, 2, 'после возврата слайдера создан новый голос');
    const v2 = allRobotLoops[1];
    assert.ok(v2.isPlaying && v2.stopCalls === 0 && v2.destroyCalls === 0, 'второй голос жив и играет');

    view.destroy();
    assert.equal(v2.stopCalls, 1, 'destroy() остановил активный голос ровно 1 раз');
    assert.equal(v2.destroyCalls, 1, 'destroy() уничтожил активный голос ровно 1 раз');
    view.destroy();
    assert.equal(v2.stopCalls, 1);
    assert.equal(v2.destroyCalls, 1);
    assert.ok(!removedKeys.includes('robot_turn'), "scene.sound.removeByKey('robot_turn') не вызывался");
    assert.ok(!removedKeys.includes('boss_roar'), 'робот не трогает boss_roar');

    // keyReady = false (robot_turn not yet in cache.audio): scene.sound.add is never called and no exception is thrown.
    const blocked = makeMockScene();
    const sceneWithCache = Object.assign(blocked.scene, {
        cache: { audio: { exists: (k: string) => k !== 'robot_turn' } }
    });
    const blockedView = new bossMod.BossView(
        sceneWithCache as unknown as ConstructorParameters<typeof bossMod.BossView>[0],
        depsWithFlash([], { isAudioUnlocked: () => true })
    );
    for (let k = 1; k <= 120; k++) {
        blockedView.update(
            { x: 3100, y: 3000, rotation: k * 0.06, hp: 100, teleportSeq: 1 },
            20_000 + k * 16.67,
            1 / 60
        );
    }
    assert.equal(blocked.loops.length, 0, 'при keyReady=false ни один loop не создаётся');
    blockedView.destroy();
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

    // Frozen background time (5 s without update): the shot expires and does NOT play on return.
    view.queueShots([mkBossShot(3320)], 10_000);
    view.update(state, 10_000 + INTERP_DELAY_MS + 500);
    assert.equal(flashes.length, 0, 'протухший выстрел из фоновой вкладки не проигрывается');
    assert.equal(playedSounds.length, 0);

    // A fresh shot within the delay window is played.
    view.queueShots([mkBossShot(3330)], 11_000);
    view.update(state, 11_000 + INTERP_DELAY_MS + 50);
    assert.equal(flashes.length, 1, 'свежий выстрел проигрывается');

    // A burst of 40 queued shots is capped and produces at most 4 FX in one frame.
    const many = Array.from({ length: 40 }, (_, i) => mkBossShot(3400 + i));
    view.queueShots(many, 12_000);
    view.update(state, 12_000 + INTERP_DELAY_MS + 5);
    assert.equal(flashes.length - 1, 4, 'за один кадр проигрывается не больше 4 выстрелов');
    view.update(state, 12_000 + INTERP_DELAY_MS + 15);
    assert.equal(flashes.length - 1, 4, 'остаток переполненного залпа отброшен и не звучит следующим кадром');

    // The queue stays bounded in a background tab: 500 shots without update do not produce 500 FX on return.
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
    // The human shot and explosion played immediately (2 flashes/sprites), without an immediate boss flash.
    assert.equal(humanFlashes.length, 1);
    assert.equal(humanFlashes[0][0], 2900);
    assert.equal(handledImmediate.length, 1);
    assert.equal(handledImmediate[0].length, 2);
    assert.ok(handledImmediate[0].some((e) => e.type === 'explosion' && e.id === BOSS_ID));
});

test('128 B: робот имеет две независимые ноги', () => {
    const { scene, images } = makeMockScene();
    const view = new bossMod.BossView(
        scene as unknown as ConstructorParameters<typeof bossMod.BossView>[0],
        depsWithFlash([])
    );
    try {
        assert.deepEqual(
            images
                .map((i) => i.name)
                .filter((n) => n === 'bossLegL' || n === 'bossLegR')
                .toSorted(),
            ['bossLegL', 'bossLegR']
        );
    } finally {
        view.destroy();
    }
});
