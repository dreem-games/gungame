import assert from 'node:assert/strict';
import { test } from 'node:test';

import type Phaser from 'phaser';

import { ZB_DEATH_BURN_MS } from '../../../shared/constants.ts';
import type { EffectsManager } from '../../../src/view/effectsManager.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

type ViewModule = typeof import('../../../src/view/zombieBossView.ts');
type ArtModule = typeof import('../../../src/view/zombieBossArt.ts');

const viewMod = await loadSrcModule<ViewModule>('src/view/zombieBossView.ts');
const art = await loadSrcModule<ArtModule>('src/view/zombieBossArt.ts');
const depthsMod = await loadSrcModule<typeof import('../../../src/view/depths.ts')>('src/view/depths.ts');
const animMod = await loadSrcModule<typeof import('../../../src/view/zombieBossAnim.ts')>('src/view/zombieBossAnim.ts');

const fxTexturesMod = await loadSrcModule<typeof import('../../../src/view/zombieBossFxTextures.ts')>(
    'src/view/zombieBossFxTextures.ts'
);
const effectsMod = await loadSrcModule<typeof import('../../../src/view/effects.ts')>('src/view/effects.ts');

const { DEPTHS } = depthsMod;
const { ZombieBossView } = viewMod;
const { FLAME_ORIGIN_X, FLAME_ORIGIN_Y } = fxTexturesMod;

interface MockImage {
    texture: string;
    frame: { name: string };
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
    setTexture(key: string, frame?: string): MockImage;
    setOrigin(x: number, y?: number): MockImage;
    setPosition(x: number, y: number): MockImage;
    setRotation(r: number): MockImage;
    setScale(x: number, y?: number): MockImage;
    setAlpha(a: number): MockImage;
    setVisible(v: boolean): MockImage;
    setActive(v: boolean): MockImage;
    setDepth(d: number): MockImage;
    setBlendMode(m: string | number): MockImage;
    setName(n: string): MockImage;
    setTint(): MockImage;
    destroy(): void;
}

function makeCtxStub(): CanvasRenderingContext2D {
    const gradient = { addColorStop() {} };
    return {
        createRadialGradient: () => gradient,
        createLinearGradient: () => gradient,
        fillRect: () => {},
        beginPath: () => {},
        moveTo: () => {},
        lineTo: () => {},
        bezierCurveTo: () => {},
        quadraticCurveTo: () => {},
        arc: () => {},
        ellipse: () => {},
        closePath: () => {},
        fill: () => {},
        stroke: () => {},
        save: () => {},
        restore: () => {},
        translate: () => {},
        rotate: () => {},
        scale: () => {},
        clearRect: () => {}
    } as unknown as CanvasRenderingContext2D;
}

function makeMockScene() {
    const images: MockImage[] = [];
    const canvasKeys = new Set<string>();
    const canvases: Array<{ key: string; width: number; height: number; refreshCount: number }> = [];
    const scene = {
        textures: {
            exists(key: string) {
                return canvasKeys.has(key);
            },
            createCanvas(key: string, width: number, height: number) {
                canvasKeys.add(key);
                const entry = { key, width, height, refreshCount: 0 };
                canvases.push(entry);
                return {
                    context: makeCtxStub(),
                    refresh() {
                        entry.refreshCount += 1;
                    }
                };
            }
        },
        add: {
            image(x: number, y: number, texture: string, frame?: string): MockImage {
                const img: MockImage = {
                    texture,
                    frame: { name: frame ?? '__BASE' },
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
                    setTexture(key, f) {
                        this.texture = key;
                        this.frame = { name: f ?? '__BASE' };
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
                    setBlendMode(m) {
                        this.blendMode = m;
                        return this;
                    },
                    setName(n) {
                        this.name = n;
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
        },
        sound: makeMockSound()
    };
    return {
        scene: scene as unknown as Phaser.Scene,
        images,
        canvasKeys,
        canvases,
        loops: scene.sound.loops,
        removedKeys: scene.sound.removedKeys
    };
}

function makeMockSound() {
    const loops: Array<{
        key: string;
        volume: number;
        playCalls: number;
        stopCalls: number;
        destroyCalls: number;
        setVolume(v: number): unknown;
        play(): boolean;
        stop(): boolean;
        destroy(): void;
    }> = [];
    const removedKeys: string[] = [];
    return {
        locked: false,
        loops,
        removedKeys,
        add(key: string, config: { loop: boolean; volume: number }) {
            const loop = {
                key,
                volume: config.volume,
                playCalls: 0,
                stopCalls: 0,
                destroyCalls: 0,
                setVolume(v: number) {
                    this.volume = v;
                    return this;
                },
                play() {
                    this.playCalls += 1;
                    return true;
                },
                stop() {
                    this.stopCalls += 1;
                    return true;
                },
                destroy() {
                    this.destroyCalls += 1;
                }
            };
            loops.push(loop);
            return loop;
        },
        removeByKey(key: string) {
            removedKeys.push(key);
            return 0;
        },
        play() {},
        pause() {}
    };
}

test('ZombieBossView: 6 слоёв тела с origin/depth из manifest, ноги под торсом по hip, без setTint, uniform scale = leg.scale*scaleFactor', () => {
    const { scene, images } = makeMockScene();
    const view = new ZombieBossView(scene, {
        playSound: () => {},
        getHeroPos: () => ({ x: 99999, y: 99999 }),
        getEffects: () => undefined
    });

    const legs = images.filter((i) => i.texture === 'zombie-boss-leg');
    assert.equal(legs.length, 2);
    const torso = images.find((i) => i.texture === 'zombie-boss-torso');
    const head = images.find((i) => i.texture === 'zombie-boss-head');
    const armU = images.find((i) => i.texture === 'zombie-boss-arm-u');
    const armL = images.find((i) => i.texture === 'zombie-boss-arm-l');
    assert.ok(torso && head && armU && armL);
    const bodyImages = [...legs, torso, head, armU, armL];
    assert.equal(bodyImages.length, 6);

    for (const leg of legs) {
        assert.ok(Math.abs(leg.originX - art.ZB_LEG_LAYER.originX) < 1e-9);
        assert.equal(leg.originY, art.ZB_LEG_LAYER.originY);
        assert.equal(leg.depth, DEPTHS.heroLegs);
        assert.ok(leg.depth < torso.depth, 'ноги ниже торса');
    }
    assert.ok(Math.abs(torso.originX - art.ZB_TORSO_LAYER.originX) < 1e-9);
    assert.ok(Math.abs(torso.originY - art.ZB_TORSO_LAYER.originY) < 1e-9);
    assert.equal(torso.depth, DEPTHS.heroAndProjectile);
    assert.ok(Math.abs(head.originX - art.ZB_HEAD_LAYER.originX) < 1e-9);
    assert.equal(head.depth, DEPTHS.zombieHead);
    assert.ok(Math.abs(armU.originX - art.ZB_ARM_UPPER_LAYER.originX) < 1e-9);
    assert.ok(Math.abs(armU.originY - art.ZB_ARM_UPPER_LAYER.originY) < 1e-9);
    assert.ok(Math.abs(armL.originX - art.ZB_ARM_LOWER_LAYER.originX) < 1e-9);
    assert.ok(Math.abs(armL.originY - art.ZB_ARM_LOWER_LAYER.originY) < 1e-9);
    assert.equal(armU.depth, DEPTHS.heroArm);
    assert.equal(armL.depth, DEPTHS.heroArm);

    const rInit = { x: 500, y: 600, rotation: 0.4, hp: 90, teleportSeq: 1 };
    view.update(rInit, 1 / 60, 1000);
    // Торс, голова и руки всегда scale 1; ноги — ровный scale = leg.scale * scaleFactor на повёрнутом бедре.
    for (const img of [torso, head, armU, armL]) {
        assert.equal(img.scaleX, 1);
        assert.equal(img.scaleY, 1);
    }
    for (const img of bodyImages) {
        assert.equal(img.alpha, 1);
        assert.equal(img.visible, true);
    }
    const expectedLegL = animMod.computeZombieBossLegPose(art.ZB_GAIT_BASE.restPhaseU, -1, art.ZB_WALK_GAIT);
    const expectedLegR = animMod.computeZombieBossLegPose((art.ZB_GAIT_BASE.restPhaseU + 0.5) % 1, 1, art.ZB_WALK_GAIT);
    assert.ok(Math.abs(legs[0].scaleX - art.ZB_LEG_LAYER.scale * expectedLegL.scaleFactor) < 1e-12);
    assert.ok(Math.abs(legs[1].scaleX - art.ZB_LEG_LAYER.scale * expectedLegR.scaleFactor) < 1e-12);
    assert.ok(
        legs.every((l) => Math.abs(l.scaleX - l.scaleY) < 1e-15),
        'равномерный setScale ног без искажения пропорций'
    );
    const hipL = animMod.placeLocalOnBody(
        rInit.x,
        rInit.y,
        rInit.rotation,
        art.ZB_GAIT_BASE.hipX,
        -art.ZB_GAIT_BASE.hipAbsY
    );
    assert.ok(Math.hypot(legs[0].x - hipL.x, legs[0].y - hipL.y) < 1e-9, 'legL стоит на повёрнутом бедре (-35, -26)');
    assert.ok(
        Math.abs(legs[0].rotation - (rInit.rotation + expectedLegL.angleRad)) < 1e-12,
        'угол спрайта = bodyRot + angleRad'
    );
    assert.ok(Math.abs(torso.x - 500) < 1e-9 && Math.abs(torso.y - 600) < 1e-9, 'торс ровно на серверной позиции');
    assert.ok(Math.abs(torso.rotation - 0.4) < 1e-12, 'торс ровно на серверном угле');
    const expectedHeadPos = animMod.placeLocalOnBody(
        rInit.x,
        rInit.y,
        rInit.rotation,
        art.ZB_HEAD_PIVOT_LOCAL.x,
        art.ZB_HEAD_PIVOT_LOCAL.y
    );
    assert.ok(
        Math.hypot(head.x - expectedHeadPos.x, head.y - expectedHeadPos.y) < 1e-9,
        'голова стоит на шейном pivot (2, -0.4)'
    );
    assert.ok(art.ZB_HEAD_PIVOT_LOCAL.x < 10, 'шейный pivot в зоне гнезда (< 10), не 60');
    assert.ok(images.every((i) => i.setTintCalls === 0));
    view.destroy();
});

test('ZombieBossView: стадии 1–4, замахи и destroy без единого setTint; heart-циклы остановлены, кэш CanvasTexture переживает destroy', () => {
    const { scene, images, canvases, canvasKeys, loops } = makeMockScene();
    const view = new ZombieBossView(scene, {
        playSound: () => {},
        getHeroPos: () => ({ x: 0, y: 0 }),
        getEffects: () => undefined
    });
    assert.equal(canvases.length, 4, 'запекаются ровно 4 текстуры (flame, glow, eye-glow, smoke)');
    assert.ok(canvases.every((c) => c.refreshCount === 1));

    let nowMs = 1000;
    let x = 0;
    for (const hp of [90, 60, 40, 20]) {
        for (let f = 0; f < 20; f++) {
            nowMs += 16;
            x += 12;
            if (f === 2) view.queueWindup(0.3, nowMs);
            view.update({ x, y: 0, rotation: 0.2, hp, teleportSeq: 3 }, 16 / 1000, nowMs);
        }
    }
    view.destroy();
    view.destroy();
    assert.ok(
        images.every((i) => i.setTintCalls === 0),
        'ни один Image ни разу не тинтовался'
    );
    assert.ok(
        images.every((i) => i.destroyCount === 1),
        'каждый Image уничтожен ровно один раз'
    );
    assert.equal(canvasKeys.size, 4, 'кэшированные CanvasTexture НЕ удаляются в destroy');
    assert.ok(loops.length >= 1, 'на близком боссе heart-циклы запускались');
    assert.ok(
        loops.every((l) => l.destroyCalls === 1 && l.stopCalls === 1),
        'все heart-циклы остановлены и уничтожены ровно 1 раз'
    );
    const loopCount = loops.length;
    view.update({ x: 0, y: 0, rotation: 0, hp: 10, teleportSeq: 3 }, 0.016, nowMs + 50);
    view.queueWindup(0, nowMs + 50);
    assert.equal(loops.length, loopCount, 'после destroy новые heart-циклы не создаются');
    assert.ok(images.every((i) => i.destroyCount === 1 && i.setTintCalls === 0));
});

function smokeSpawnDistances(hp: number, rotation: number, durationSec: number) {
    const { scene, images } = makeMockScene();
    const view = new ZombieBossView(scene, {
        playSound: () => {},
        getHeroPos: () => ({ x: 100_000, y: 100_000 }),
        getEffects: () => undefined
    });
    const smokeImgs = images.filter((i) => i.texture === 'zb-smoke');
    const pipeL = art.ZB_EXHAUST_LEFT_LOCAL;
    const pipeR = art.ZB_EXHAUST_RIGHT_LOCAL;
    const minDists: number[] = [];
    const spawnRecords: Array<{ img: MockImage; x: number; y: number; frame: number }> = [];
    const visibleCounts: number[] = [];

    const dtSec = 1 / 60;
    let x = 1000;
    let y = 2000;
    let nowMs = 50_000;
    const totalFrames = Math.round(durationSec / dtSec);
    for (let f = 0; f < totalFrames; f++) {
        nowMs += dtSec * 1000;
        // Медленное движение корпуса (40 px/s) — трубы едут вместе с корпусом.
        x += Math.cos(rotation) * 40 * dtSec;
        y += Math.sin(rotation) * 40 * dtSec;
        const before = new Map(smokeImgs.map((i) => [i, i.visible]));
        view.update({ x, y, rotation, hp, teleportSeq: 7 }, dtSec, nowMs);
        for (const img of smokeImgs) {
            if (before.get(img) === false && img.visible) {
                const t1 = animMod.placeLocalOnBody(x, y, rotation, pipeL.x, pipeL.y);
                const t2 = animMod.placeLocalOnBody(x, y, rotation, pipeR.x, pipeR.y);
                const d = Math.min(Math.hypot(img.x - t1.x, img.y - t1.y), Math.hypot(img.x - t2.x, img.y - t2.y));
                minDists.push(d);
                spawnRecords.push({ img, x: img.x, y: img.y, frame: f });
            }
        }
        if (f >= totalFrames - 30) {
            visibleCounts.push(smokeImgs.filter((i) => i.visible).length);
        }
    }
    const meanVisible = visibleCounts.reduce((a, b) => a + b, 0) / Math.max(1, visibleCounts.length);

    // Дрейф назад: смотрим, куда сместились ещё живые клубы, заспавненные ≥ 0.35 с назад, вперёд или назад корпуса.
    const backDotSamples: number[] = [];
    for (const rec of spawnRecords) {
        const ageFrames = totalFrames - 1 - rec.frame;
        if (ageFrames >= 21 && rec.img.visible) {
            const dx = rec.img.x - rec.x;
            const dy = rec.img.y - rec.y;
            const bodyTravel = 40 * (ageFrames * dtSec);
            const relAlongForward = dx * Math.cos(rotation) + dy * Math.sin(rotation) - bodyTravel;
            backDotSamples.push(relAlongForward);
        }
    }
    const result = { minDists, meanVisible, spawnCount: spawnRecords.length, backDotSamples };
    view.destroy();
    return result;
}

test('ZombieBossView: дым только со стадии 2, точно из повёрнутых труб при разных rotation, густеет к стадии 3 и тянется назад (low графика)', () => {
    const s1 = smokeSpawnDistances(90, 1.2, 1.0);
    assert.equal(s1.spawnCount, 0, 'стадия 1 не выпускает дым');
    assert.equal(s1.meanVisible, 0);

    for (const rot of [1.2, -2.1]) {
        const s2 = smokeSpawnDistances(60, rot, 1.5);
        assert.ok(s2.spawnCount >= 6, `rotation=${rot}: дым стадии 2 выпускается (${s2.spawnCount})`);
        assert.ok(
            s2.minDists.every((d) => d < 0.5),
            `rotation=${rot}: спавн точно в срезе труб (max ${Math.max(...s2.minDists)})`
        );
        assert.ok(
            s2.backDotSamples.length > 0 && s2.backDotSamples.every((d) => d < 0),
            'дым отстаёт назад за корпусом'
        );
    }

    const s3 = smokeSpawnDistances(40, 1.2, 1.5);
    const s2b = smokeSpawnDistances(60, 1.2, 1.5);
    assert.ok(
        s3.meanVisible > s2b.meanVisible * 1.5,
        `стадия 3 плотнее стадии 2 (${s3.meanVisible} > ${s2b.meanVisible})`
    );
});

test('ZombieBossView: огонь двигателя только в стадии 4 и строго СЗАДИ (на спине/выхлопах, смотрит назад по корпусу), свечение глаз на красном глазе, без EffectsManager', () => {
    const { scene } = makeMockScene();
    const view = new ZombieBossView(scene, {
        playSound: () => {},
        getHeroPos: () => ({ x: 99999, y: 99999 }),
        getEffects: () => undefined
    });
    const rot = -0.8;
    const r = { x: 400, y: -250, rotation: rot, hp: 30, teleportSeq: 2 };

    for (let f = 0; f < 10; f++) view.update(r, 1 / 60, 2000 + f * 16.7);
    const flames = (view.engineFlames as readonly Phaser.GameObjects.Image[]).map((f) => f as unknown as MockImage);
    assert.equal(flames.length, 3);
    assert.ok(
        flames.every((f) => !f.visible && !f.active),
        'в стадии 3 пламя двигателя выключено'
    );
    assert.ok(
        view.bodyFlames.every((b) => !(b as unknown as MockImage).visible),
        'у живого босса bodyFlames скрыты'
    );

    const r4 = { ...r, hp: 15 };
    for (let f = 0; f < 10; f++) view.update(r4, 1 / 60, 2200 + f * 16.7);
    assert.ok(
        flames.every((f) => f.visible && f.active),
        'в стадии 4 горят все 3 языка'
    );
    const engineCenter = animMod.placeLocalOnBody(r4.x, r4.y, rot, art.ZB_ENGINE_LOCAL.x, art.ZB_ENGINE_LOCAL.y);
    const pipeL = animMod.placeLocalOnBody(r4.x, r4.y, rot, art.ZB_EXHAUST_LEFT_LOCAL.x, art.ZB_EXHAUST_LEFT_LOCAL.y);
    const pipeR = animMod.placeLocalOnBody(r4.x, r4.y, rot, art.ZB_EXHAUST_RIGHT_LOCAL.x, art.ZB_EXHAUST_RIGHT_LOCAL.y);
    // Основания языков (origin у основания) стоят точно по правилу патрубков: выхлопы pipe.x + 12, центр engineLocal.x + 14 (± джиттер 2.5 px).
    assert.ok(
        Math.hypot(flames[0].x - pipeL.x, flames[0].y - pipeL.y) < 15,
        'язык 0 у левого выхлопа (без отрыва от среза)'
    );
    assert.ok(
        Math.hypot(flames[1].x - pipeR.x, flames[1].y - pipeR.y) < 15,
        'язык 1 у правого выхлопа (без отрыва от среза)'
    );
    assert.ok(Math.hypot(flames[2].x - engineCenter.x, flames[2].y - engineCenter.y) < 18, 'язык 2 у центра спины');

    const dirX = Math.cos(rot);
    const dirY = Math.sin(rot);
    const expectedBaseLocal = [
        { x: art.ZB_EXHAUST_LEFT_LOCAL.x + 12, y: art.ZB_EXHAUST_LEFT_LOCAL.y },
        { x: art.ZB_EXHAUST_RIGHT_LOCAL.x + 12, y: art.ZB_EXHAUST_RIGHT_LOCAL.y },
        { x: art.ZB_ENGINE_LOCAL.x + 14, y: art.ZB_ENGINE_LOCAL.y }
    ];
    for (let i = 0; i < flames.length; i++) {
        const f = flames[i];
        const dx = f.x - r4.x;
        const dy = f.y - r4.y;
        const localX = dx * dirX + dy * dirY;
        const localY = -dx * dirY + dy * dirX;
        assert.ok(localX < -70, `язык ${i} строго на спине сзади (dot=${localX} < -70, а не у головы)`);
        assert.ok(
            Math.abs(localX - expectedBaseLocal[i].x) <= 2.6 && Math.abs(localY - expectedBaseLocal[i].y) <= 2.6,
            `язык ${i} основание в точке ${JSON.stringify(expectedBaseLocal[i])} (±2.5 джиттер), факт local=(${localX.toFixed(2)}, ${localY.toFixed(2)})`
        );
        assert.ok(f.visible && f.active);
        assert.ok(f.scaleY > 0.2 && f.scaleY < 1.5);
        assert.equal(f.originX, FLAME_ORIGIN_X);
        assert.equal(f.originY, FLAME_ORIGIN_Y);
        // Направление острия языка = R(flame.rotation)*(0, -1) = (sin(rot), -cos(rot)) смотрит назад (-dirX, -dirY).
        const tipX = Math.sin(f.rotation);
        const tipY = -Math.cos(f.rotation);
        const backDot = tipX * -dirX + tipY * -dirY;
        assert.ok(backDot > 0.9, `остриё языка направлено назад корпуса (dot=${backDot} > 0.9)`);
    }
    const engineGlowImg = view.engineGlow as unknown as MockImage;
    assert.ok(engineGlowImg.visible && engineGlowImg.active, 'в стадии 4 видно свечение двигателя');
    assert.ok(
        Math.hypot(engineGlowImg.x - engineCenter.x, engineGlowImg.y - engineCenter.y) < 6,
        'свечение двигателя ровно над спиной engineLocal'
    );
    assert.ok(
        (engineGlowImg.x - r4.x) * dirX + (engineGlowImg.y - r4.y) * dirY < -70,
        'свечение двигателя тоже на спине сзади'
    );

    const glowImg = view.eyeGlow as unknown as MockImage;
    assert.equal(glowImg.blendMode, 'ADD');
    const headImg = view.head as unknown as MockImage;
    // Позиция красного глаза прямо от трансформа спрайта головы (origin + rotate(headEyeLocal, headWorldAngle)):
    const expectedEyeX =
        headImg.x +
        Math.cos(headImg.rotation) * art.ZB_HEAD_EYE_LOCAL.x -
        Math.sin(headImg.rotation) * art.ZB_HEAD_EYE_LOCAL.y;
    const expectedEyeY =
        headImg.y +
        Math.sin(headImg.rotation) * art.ZB_HEAD_EYE_LOCAL.x +
        Math.cos(headImg.rotation) * art.ZB_HEAD_EYE_LOCAL.y;
    assert.ok(Math.hypot(glowImg.x - expectedEyeX, glowImg.y - expectedEyeY) < 0.5, 'свечение глаз точно на глазу');
    assert.ok(Math.abs(glowImg.rotation - rot) < 1e-9);
    assert.ok(glowImg.alpha > 0.3 && glowImg.alpha <= 1);

    view.destroy();
});

test('ZombieBossView: огонь спины повёрнут на произвольный r.rotation (π/2, π и т.д.) — позиции и углы языков вращаются с корпусом', () => {
    for (const rot of [Math.PI / 2, Math.PI, 2.35, -1.4]) {
        const { scene, images } = makeMockScene();
        const view = new ZombieBossView(scene, {
            playSound: () => {},
            getHeroPos: () => ({ x: 99999, y: 99999 })
        });
        const r = { x: 1000, y: -700, rotation: rot, hp: 15, teleportSeq: 4 };
        view.update(r, 1 / 60, 3000);
        const dirX = Math.cos(rot);
        const dirY = Math.sin(rot);
        for (const fRaw of view.engineFlames) {
            const f = fRaw as unknown as MockImage;
            assert.ok(f.visible && f.active);
            const dot = (f.x - r.x) * dirX + (f.y - r.y) * dirY;
            assert.ok(dot < -70, `rotation=${rot}: язык на спине сзади (dot=${dot})`);
            const backDot = Math.sin(f.rotation) * -dirX + -Math.cos(f.rotation) * -dirY;
            assert.ok(backDot > 0.9, `rotation=${rot}: остриё языка смотрит назад по корпусу (dot=${backDot})`);
        }
        assert.ok(
            images.every((i) => i.setTintCalls === 0),
            'без setTint на огне спины'
        );
        view.destroy();
    }
});

test('ZombieBossView: queueWindup играет zombie_growl 1 раз и даёт широкий взмах→свод когтей (>0.5 рад)', () => {
    const { scene } = makeMockScene();
    const sounds: Array<{ key: string; volume: number; rate?: number }> = [];
    const view = new ZombieBossView(scene, {
        playSound: (key, volume, rate) => sounds.push({ key, volume, rate }),
        getHeroPos: () => ({ x: 100, y: 100 }),
        getEffects: () => undefined
    });
    const r = { x: 100, y: 100, rotation: 0, hp: 40, teleportSeq: 1 };
    view.update(r, 1 / 60, 1000);
    view.queueWindup(0.3, 1016);

    const armAngles: number[] = [];
    let nowMs = 1000;
    for (let f = 0; f < 42; f++) {
        nowMs += 1000 / 60;
        view.update(r, 1 / 60, nowMs);
        armAngles.push((view.armL as unknown as MockImage).rotation);
    }
    assert.equal(sounds.filter((s) => s.key === 'zombie_growl').length, 1, 'ровно один рык на один принятый замах');
    const span = Math.max(...armAngles) - Math.min(...armAngles);
    assert.ok(span > 0.5, `амплитуда взмаха руки ${span} рад > 0.5`);

    // Повторные queueWindup в переполненной очереди не копят больше 4 (протухшие старые отбрасываются).
    for (let i = 0; i < 10; i++) view.queueWindup(0.1 * i, nowMs + i);
    view.update(r, 1 / 60, nowMs + 20);
    view.destroy();
});

test('ZombieBossView: бег стадии 2 даёт boss_step, не больше 4 звуков за кадр; HP-drop больше НЕ спавнит фальшивый playerDamaged в EffectsManager', () => {
    const { scene } = makeMockScene();
    const calls: Array<{ key: string; frame: number }> = [];
    const bloodEvents: unknown[] = [];
    let frame = 0;
    const r = { x: 0, y: 0, rotation: 0, hp: 60, teleportSeq: 1 };
    const view = new ZombieBossView(scene, {
        playSound: (key) => calls.push({ key, frame }),
        getHeroPos: () => ({ x: r.x, y: r.y }),
        getEffects: () => ({ handleEvents: (evs: unknown[]) => bloodEvents.push(...evs) }) as unknown as EffectsManager
    });

    for (let f = 0; f < 180; f++) {
        frame = f;
        r.x += 820 / 60;
        view.update(r, 1 / 60, 1000 + f * (1000 / 60));
    }
    const steps = calls.filter((c) => c.key === 'boss_step');
    assert.ok(steps.length >= 5, `на бегу прозвучало boss_step: ${steps.length}`);
    const perFrame = new Map<number, number>();
    for (const c of calls) perFrame.set(c.frame, (perFrame.get(c.frame) ?? 0) + 1);
    assert.ok(
        [...perFrame.values()].every((n) => n <= 4),
        'не больше 4 звуков за кадр'
    );

    // HP-drop: кровь по урону теперь делает BloodFxManager по серверному impact.damage — view не вызывает getEffects.
    assert.equal(bloodEvents.length, 0);
    r.hp = 55;
    view.update(r, 1 / 60, 4200);
    assert.equal(
        bloodEvents.length,
        0,
        'падение HP в ZombieBossView не вызывает фальшивый playerDamaged через getEffects'
    );

    // В low графике (getEffects → undefined) тот же сценарий не падает.
    const low = makeMockScene();
    const lowView = new ZombieBossView(low.scene, {
        playSound: () => {},
        getHeroPos: () => ({ x: r.x, y: r.y }),
        getEffects: () => undefined
    });
    lowView.update({ ...r, hp: 50 }, 1 / 60, 4300);
    lowView.update({ ...r, hp: 40 }, 1 / 60, 4316);
    lowView.destroy();
    view.destroy();
});

test('ZombieBossView: roar через deps.playSound 1 раз на спавн hp=100, без повторов и без рыка на дальнем подходе; isDead без стадийного рыка, с 1 звуком агонии (rate 0.8) и остановкой сердца', () => {
    // Близкий свежий спавн hp=100 → ровно 1 boss_roar, ни одного вызова removeByKey со стороны view.
    const a = makeMockScene();
    const sounds: Array<{ key: string; volume: number; rate?: number }> = [];
    const viewA = new ZombieBossView(a.scene, {
        playSound: (key, volume, rate) => sounds.push({ key, volume, rate }),
        getHeroPos: () => ({ x: 0, y: 0 }),
        getEffects: () => undefined
    });
    viewA.update({ x: 0, y: 0, rotation: 0, hp: 100, teleportSeq: 1, isDead: false }, 1 / 60, 1000);
    for (let f = 1; f <= 300; f++) {
        viewA.update({ x: 0, y: 0, rotation: 0, hp: 100, teleportSeq: 1, isDead: false }, 1 / 60, 1000 + f * 16.7);
    }
    const roars = sounds.filter((s) => s.key === 'boss_roar');
    assert.equal(roars.length, 1, 'один спавн-рык за 5 с жизни');
    assert.equal(roars[0].rate, 1);
    assert.ok(roars[0].volume > 0 && roars[0].volume <= 1);
    assert.ok(!a.removedKeys.includes('boss_roar'), 'view во время жизни сам не вызывает removeByKey(boss_roar)');

    // Защитный isDead: стадийных рыков (rate 1) и эскалаций нет, звук агонии (rate 0.8) ровно 1 раз, сердце остановлено.
    for (let f = 0; f < 40; f++) {
        viewA.update({ x: 0, y: 0, rotation: 0, hp: 0, teleportSeq: 1, isDead: true }, 1 / 60, 6000 + f * 16.7);
    }
    assert.equal(
        sounds.filter((s) => s.key === 'boss_roar' && s.rate === 1).length,
        1,
        'на isDead новых стадийных/спавн boss_roar (rate 1) нет'
    );
    assert.equal(
        sounds.filter((s) => s.key === 'boss_roar' && s.rate === 0.8).length,
        1,
        'звук агонии boss_roar rate 0.8 сыгран ровно 1 раз на переход в isDead'
    );
    assert.ok(a.loops.length >= 1 && a.loops.every((l) => l.destroyCalls === 1), 'на isDead сердце остановлено');
    viewA.destroy();
    viewA.destroy();

    // Дальний спавн (> 3800 px от героя): спавн-рыка нет, при подходе ближе без смены HP рык не играет.
    const b = makeMockScene();
    const soundsB: string[] = [];
    const viewB = new ZombieBossView(b.scene, {
        playSound: (key) => soundsB.push(key),
        getHeroPos: () => ({ x: 0, y: 0 }),
        getEffects: () => undefined
    });
    viewB.update({ x: 5000, y: 0, rotation: 0, hp: 100, teleportSeq: 2 }, 1 / 60, 1000);
    for (let f = 1; f <= 120; f++) {
        viewB.update({ x: 5000 - f * 30, y: 0, rotation: 0, hp: 100, teleportSeq: 2 }, 1 / 60, 1000 + f * 16.7);
    }
    assert.ok(!soundsB.includes('boss_roar'), 'дальний спавн и последующий подход не порождают спавн-рык');
    viewB.destroy();
});

test('ZombieBossView: heart-циклы через deps.getSfxVolumeScale и deps.isAudioUnlocked', () => {
    const { scene, loops } = makeMockScene();
    let scale = 1;
    let unlocked = true;
    const view = new ZombieBossView(scene, {
        playSound: () => {},
        getHeroPos: () => ({ x: 0, y: 0 }),
        getEffects: () => undefined,
        getSfxVolumeScale: () => scale,
        isAudioUnlocked: () => unlocked
    });
    view.update({ x: 0, y: 0, rotation: 0, hp: 100, teleportSeq: 1 }, 1 / 60, 1000);
    for (let f = 1; f < 40; f++)
        view.update({ x: 0, y: 0, rotation: 0, hp: 100, teleportSeq: 1 }, 1 / 60, 1000 + f * 16.7);
    const fullVol = loops[0].volume;
    assert.ok(fullVol > 0.5);

    scale = 0.5;
    view.update({ x: 0, y: 0, rotation: 0, hp: 100, teleportSeq: 1 }, 1 / 60, 2000);
    assert.ok(
        Math.abs(loops[0].volume - fullVol * 0.5) < 1e-6,
        'getSfxVolumeScale умножается ровно один раз для циклов сердца'
    );

    unlocked = false;
    for (let f = 0; f < 40; f++)
        view.update({ x: 0, y: 0, rotation: 0, hp: 100, teleportSeq: 1 }, 1 / 60, 2100 + f * 16.7);
    assert.ok(
        loops.every((l) => l.destroyCalls === 1),
        'при isAudioUnlocked=false циклы сердца остановлены и уничтожены'
    );
    view.destroy();
});

test('ZombieBossView: сердцебиение стадии 2/3 ждёт кэш boss_heart_high (keyReady через isSfxCached), стартует с fade-in после загрузки', () => {
    const { scene, loops } = makeMockScene();
    let highReady = false;
    (scene as unknown as Record<string, unknown>).cache = {
        audio: {
            exists: (key: string) => (key === 'boss_heart_high' ? highReady : true),
            get: (key: string) =>
                key === 'boss_heart_high' ? (highReady ? { duration: 3.9 } : undefined) : { duration: 4 }
        }
    };
    const view = new ZombieBossView(scene, {
        playSound: () => {},
        getHeroPos: () => ({ x: 0, y: 0 }),
        getEffects: () => undefined,
        getSfxVolumeScale: () => 1,
        isAudioUnlocked: () => true
    });
    const r = { x: 0, y: 0, rotation: 0, hp: 60, teleportSeq: 1 };
    view.update(r, 1 / 60, 1000);
    for (let f = 1; f < 40; f++) view.update(r, 1 / 60, 1000 + f * (1000 / 60));
    assert.equal(loops.length, 0, 'пока boss_heart_high нет в кэше, scene.sound.add для сердца НЕ вызывается');

    highReady = true;
    let now = 2000;
    view.update(r, 1 / 60, now);
    assert.equal(loops.length, 1, 'после появления boss_heart_high в кэше голос создаётся один раз');
    assert.equal(loops[0].key, 'boss_heart_high');
    assert.equal(loops[0].playCalls, 1);
    const earlyVol = loops[0].volume;
    for (let f = 1; f < 30; f++) {
        now += 1000 / 60;
        view.update(r, 1 / 60, now);
    }
    assert.ok(
        loops.length === 1 && loops[0].volume > earlyVol && loops[0].volume > 0.5,
        'плавный fade-in до рабочей громкости'
    );
    view.destroy();
    assert.equal(loops[0].destroyCalls, 1);
});

test('ZombieBossView.queueWindup с attackKind проигрывает разные одноручные клипы и 1 zombie_growl, легаси без kind тоже работает', () => {
    const { scene } = makeMockScene();
    const sounds: Array<{ key: string; volume: number; rate?: number }> = [];
    const view = new ZombieBossView(scene, {
        playSound: (key, volume, rate) => sounds.push({ key, volume, rate }),
        getHeroPos: () => ({ x: 0, y: 0 })
    });
    const r = { x: 0, y: 0, rotation: 0, hp: 80, teleportSeq: 1 };
    view.update(r, 1 / 60, 1000);

    view.queueWindup(0, 1016, 'jabR');
    let nowMs = 1000;
    const rAngles: number[] = [];
    const lAngles: number[] = [];
    for (let f = 0; f < 60; f++) {
        nowMs += 16;
        view.update(r, 16 / 1000, nowMs);
        rAngles.push((view.armR as unknown as MockImage).rotation);
        lAngles.push((view.armL as unknown as MockImage).rotation);
    }
    assert.equal(
        sounds.filter((s) => s.key === 'zombie_growl').length,
        1,
        'один zombie_growl на старт типизированного клипа'
    );
    assert.ok(Math.max(...rAngles) - Math.min(...rAngles) > 0.4, 'правая рука делает выразительный взмах jabR');

    // Легаси вызов без attackKind продолжает работать и добавляет ещё один рык.
    view.queueWindup(0.2, nowMs + 10);
    const baseNow = nowMs;
    for (let f = 1; f <= 50; f++) view.update(r, 1 / 60, baseNow + f * 16.7);
    assert.equal(
        sounds.filter((s) => s.key === 'zombie_growl').length,
        2,
        'легаси queueWindup без kind тоже работает и рычит'
    );
    view.destroy();
});

test('ZombieBossView: горение при isDead — 1 агония (без SFX-множителя), дрожание частей, 5 bodyFlames растут, ноги замерты, глаза мерцают, возврат в живой и destroy', () => {
    assert.equal(viewMod.ZB_BURN_RAMP_MS, ZB_DEATH_BURN_MS);
    assert.equal(viewMod.ZB_BURN_RAMP_MS, 1600);
    const { scene, images, loops } = makeMockScene();
    const sounds: Array<{ key: string; volume: number; rate?: number }> = [];
    const sfxScale = 0.25; // не должен влиять на volume агонии (SFX-множитель применяется в playSfx снаружи)
    const view = new ZombieBossView(scene, {
        playSound: (key, volume, rate) => sounds.push({ key, volume, rate }),
        getHeroPos: () => ({ x: 50, y: 0 }),
        getSfxVolumeScale: () => sfxScale,
        isAudioUnlocked: () => true
    });
    const bodyFlames = view.bodyFlames.map((f) => f as unknown as MockImage);
    assert.equal(bodyFlames.length, 5, 'пул из 5 bodyFlames создан');
    for (const bf of bodyFlames) {
        assert.equal(bf.texture, 'zb-flame');
        assert.equal(bf.blendMode, 'ADD');
        assert.equal(bf.depth, DEPTHS.fireFlame);
        assert.ok(Math.abs(bf.originX - FLAME_ORIGIN_X) < 1e-12 && Math.abs(bf.originY - FLAME_ORIGIN_Y) < 1e-12);
        assert.equal(bf.visible, false);
    }

    const rot = 0.35;
    const aliveBase = { x: 100, y: 200, rotation: rot, hp: 20, teleportSeq: 7 };
    // Разогреваем сердце и запускаем длинный bull-замах, чтобы на смерти он прервался.
    view.update({ ...aliveBase, isDead: false }, 1 / 60, 1000);
    view.queueWindup(0, 1016, 'bull');
    for (let f = 0; f < 20; f++) view.update({ ...aliveBase, isDead: false }, 1 / 60, 1020 + f * 16.7);
    const soundsBeforeDeath = sounds.length;
    const stepsBeforeDeath = sounds.filter((s) => s.key === 'boss_step').length;
    const growlsBeforeDeath = sounds.filter((s) => s.key === 'zombie_growl').length;
    const hero = { x: 50, y: 0 };
    const expectedAgonyVol = effectsMod.computeAdaptiveVolume(
        Math.hypot(aliveBase.x - hero.x, aliveBase.y - hero.y),
        animMod.ZB_GROWL_MAX_DIST,
        animMod.ZB_GROWL_FAR_RATIO
    );

    // Переход в смерть при nowMs = 2000 (у босса ещё идёт замах — должен обнулиться).
    view.update({ ...aliveBase, hp: 0, isDead: true }, 1 / 60, 2000);
    const deathNewSounds = sounds.slice(soundsBeforeDeath);
    const agonies = deathNewSounds.filter((s) => s.key === 'boss_roar' && s.rate === 0.8);
    assert.equal(agonies.length, 1, 'ровно 1 звук агонии на переход в смерть');
    assert.ok(
        Math.abs(agonies[0].volume - expectedAgonyVol) < 1e-12,
        'громкость агонии без умножения на getSfxVolumeScale'
    );
    assert.equal(deathNewSounds.filter((s) => s.key === 'zombie_growl').length, 0, 'замах на трупе не стартует');
    assert.equal(deathNewSounds.filter((s) => s.key === 'boss_step').length, 0, 'шагов на трупе нет');
    assert.ok(
        bodyFlames.every((b) => b.visible && b.active),
        'все 5 bodyFlames видны на горящем теле'
    );

    const legRelRot0L = (view.legL as unknown as MockImage).rotation - rot;
    const legRelRot0R = (view.legR as unknown as MockImage).rotation - rot;
    const earlyMeanScale = bodyFlames.reduce((a, b) => a + b.scaleX, 0) / bodyFlames.length;
    const earlyTorso = { x: (view.torso as unknown as MockImage).x, y: (view.torso as unknown as MockImage).y };
    const earlyHeartPlayCalls = loops.reduce((a, l) => a + l.playCalls, 0);

    // Прогон горения 1.6 с (ramp burnProgress до 1): ноги не переступают, части дрожат, сердце молчит, повторной агонии нет.
    const torsoPositions: Array<{ x: number; y: number }> = [];
    let nowMs = 2000;
    let minEyeAlpha = Infinity;
    let maxEyeAlpha = -Infinity;
    for (let f = 1; f <= 96; f++) {
        nowMs = 2000 + f * (1600 / 96);
        view.update({ ...aliveBase, hp: 0, isDead: true }, 1 / 60, nowMs);
        torsoPositions.push({ x: (view.torso as unknown as MockImage).x, y: (view.torso as unknown as MockImage).y });
        const eyeAlpha = (view.eyeGlow as unknown as MockImage).alpha;
        minEyeAlpha = Math.min(minEyeAlpha, eyeAlpha);
        maxEyeAlpha = Math.max(maxEyeAlpha, eyeAlpha);
        assert.ok(
            eyeAlpha >= 0.15 - 1e-9 && eyeAlpha <= 0.45 + 1e-9,
            `alpha глаз при горении в [0.15, 0.45] (${eyeAlpha})`
        );
    }
    assert.ok(
        Math.abs((view.legL as unknown as MockImage).rotation - rot - legRelRot0L) < 1e-12,
        'legL не переступает при горении'
    );
    assert.ok(
        Math.abs((view.legR as unknown as MockImage).rotation - rot - legRelRot0R) < 1e-12,
        'legR не переступает при горении'
    );
    assert.ok(
        Math.abs((view.legL as unknown as MockImage).rotation - rot - legRelRot0L) < 1e-12,
        'углы ног заморожены'
    );

    // Дрожание: соседние кадры сдвигают торс, но в малом диапазоне около серверной позиции.
    let movedFrames = 0;
    for (let i = 1; i < torsoPositions.length; i++) {
        const d = Math.hypot(
            torsoPositions[i].x - torsoPositions[i - 1].x,
            torsoPositions[i].y - torsoPositions[i - 1].y
        );
        if (d > 0.2) movedFrames += 1;
        const restT = animMod.placeLocalOnBody(aliveBase.x, aliveBase.y, rot, 0, 0);
        assert.ok(
            Math.hypot(torsoPositions[i].x - restT.x, torsoPositions[i].y - restT.y) < 12,
            'дрожание корпуса в пределах ~6-12 px'
        );
    }
    assert.ok(
        movedFrames > torsoPositions.length * 0.9,
        `торс дрожит на кадрах горения (${movedFrames}/${torsoPositions.length})`
    );
    assert.ok(Math.hypot(earlyTorso.x - aliveBase.x, earlyTorso.y - aliveBase.y) < 15, 'позиция торса около корпуса');

    const lateMeanScale = bodyFlames.reduce((a, b) => a + b.scaleX, 0) / bodyFlames.length;
    assert.ok(
        lateMeanScale > earlyMeanScale * 1.35,
        `пламя разгорается: mean scale ${earlyMeanScale.toFixed(3)} → ${lateMeanScale.toFixed(3)}`
    );
    assert.ok(maxEyeAlpha - minEyeAlpha > 0.1, 'глаза мерцают при горении');

    const engGlow = view.engineGlow as unknown as MockImage;
    assert.ok(
        engGlow.visible && Math.hypot(engGlow.x - aliveBase.x, engGlow.y - aliveBase.y) < 15 && engGlow.scaleX > 2,
        'общее свечение огня в центре корпуса'
    );
    assert.ok(
        engGlow.alpha >= 0.5 - 1e-9 && engGlow.alpha <= 0.8 + 1e-9,
        `engineGlow alpha в [0.5, 0.8] (${engGlow.alpha})`
    );
    for (const bf of bodyFlames) {
        assert.ok(
            Math.abs(bf.rotation) <= 0.2 + 1e-12,
            `язык bodyFlames смотрит вверх мира с покачиванием ±0.2 (${bf.rotation})`
        );
    }
    // eyeGlow дрожит ровно вместе с головой (тот же сдвиг jitter, что у спрайта головы).
    const refPose = animMod.stepZombieBossAnim(animMod.createZombieBossAnimState(), {
        x: aliveBase.x,
        y: aliveBase.y,
        rotation: rot,
        hp: 0,
        teleportSeq: aliveBase.teleportSeq,
        dtSec: 1 / 60,
        nowMs
    });
    const headRest = animMod.placeLocalOnBody(aliveBase.x, aliveBase.y, rot, refPose.head.lx, refPose.head.ly);
    const headImgNow = view.head as unknown as MockImage;
    const headJx = headImgNow.x - headRest.x;
    const headJy = headImgNow.y - headRest.y;
    const eyeRestPos = animMod.placeLocalOnBody(aliveBase.x, aliveBase.y, rot, refPose.eyeLocal.x, refPose.eyeLocal.y);
    const eyeGlowNow = view.eyeGlow as unknown as MockImage;
    assert.ok(
        Math.abs(eyeGlowNow.x - (eyeRestPos.x + headJx)) < 1e-9 &&
            Math.abs(eyeGlowNow.y - (eyeRestPos.y + headJy)) < 1e-9,
        'eyeGlow дрожит синхронно с головой'
    );
    assert.ok(view.activeSmokeCount > 0, 'при горении активно идёт дым');
    assert.equal(
        loops.reduce((a, l) => a + l.playCalls, 0),
        earlyHeartPlayCalls,
        'сердцебиение не активно при горении'
    );
    assert.equal(
        sounds.filter((s) => s.key === 'boss_roar' && s.rate === 0.8).length,
        1,
        'агония не повторяется на повторных update isDead'
    );
    assert.equal(
        sounds.filter((s) => s.key === 'boss_step').length,
        stepsBeforeDeath,
        'шагов во время горения не звучит'
    );
    assert.equal(
        sounds.filter((s) => s.key === 'zombie_growl').length,
        growlsBeforeDeath,
        'рыков замаха во время горения не звучит'
    );

    // Возврат в живой режим: bodyFlames прячутся, дрожание выключается, нормальная поза восстанавливается.
    view.update({ ...aliveBase, isDead: false }, 1 / 60, nowMs + 16);
    assert.ok(
        bodyFlames.every((b) => !b.visible && !b.active),
        'после возврата к жизни bodyFlames скрыты'
    );
    const torsoAlive = view.torso as unknown as MockImage;
    const expectedAliveTorso = animMod.placeLocalOnBody(aliveBase.x, aliveBase.y, rot, 0, 0);
    assert.ok(
        Math.hypot(torsoAlive.x - expectedAliveTorso.x, torsoAlive.y - expectedAliveTorso.y) < 1e-9,
        'поза торса вернулась без дрожания'
    );

    // Повторная смерть в той же жизни — снова ровно 1 новая агония.
    view.update({ ...aliveBase, hp: 0, isDead: true }, 1 / 60, nowMs + 100);
    view.update({ ...aliveBase, hp: 0, isDead: true }, 1 / 60, nowMs + 116);
    assert.equal(
        sounds.filter((s) => s.key === 'boss_roar' && s.rate === 0.8).length,
        2,
        'новый переход в смерть даёт ровно ещё 1 агонию'
    );

    view.destroy();
    view.destroy();
    assert.ok(
        images.every((i) => i.destroyCount === 1),
        'destroy уничтожает все Image (включая 5 bodyFlames) ровно 1 раз'
    );
    assert.ok(
        images.every((i) => i.setTintCalls === 0),
        'ни один Image не тинтовался при горении'
    );
});

test('ZombieBossView: старт сразу с isDead=true тоже горит без повторов агонии, очередь windup очищается', () => {
    const { scene, images } = makeMockScene();
    const sounds: Array<{ key: string; volume: number; rate?: number }> = [];
    const view = new ZombieBossView(scene, {
        playSound: (key, volume, rate) => sounds.push({ key, volume, rate }),
        getHeroPos: () => ({ x: 0, y: 0 })
    });
    view.queueWindup(0.5, 990, 'bull'); // в очереди до первого кадра смерти — не должен сыграть
    const deadR = { x: 10, y: 20, rotation: 1.1, hp: 0, teleportSeq: 2, isDead: true };
    view.update(deadR, 1 / 60, 1000);
    for (let f = 1; f < 30; f++) view.update(deadR, 1 / 60, 1000 + f * 16.7);
    assert.equal(
        sounds.filter((s) => s.key === 'boss_roar' && s.rate === 0.8).length,
        1,
        'одна агония и для начального isDead'
    );
    assert.equal(
        sounds.filter((s) => s.key === 'zombie_growl').length,
        0,
        'очередь windup очищена на смерти — рыка замаха нет'
    );
    assert.ok(
        view.bodyFlames.every((b) => (b as unknown as MockImage).visible),
        'bodyFlames горят с первого кадра'
    );
    view.destroy();
    assert.ok(images.every((i) => i.destroyCount === 1));
});
