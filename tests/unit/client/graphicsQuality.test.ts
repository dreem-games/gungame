import assert from 'node:assert/strict';
import test from 'node:test';

import type Phaser from 'phaser';

import { RENDER_MAX_DPR } from '../../../shared/constants.ts';
import { createMemoryStorage } from '../../../shared/sessionEnv.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const qualityMod =
    await loadSrcModule<typeof import('../../../src/core/graphicsQuality.ts')>('src/core/graphicsQuality.ts');
const resMod =
    await loadSrcModule<typeof import('../../../src/core/renderResolution.ts')>('src/core/renderResolution.ts');
const { FlashManager } =
    await loadSrcModule<typeof import('../../../src/core/FlashManager.ts')>('src/core/FlashManager.ts');
const { GameScene } = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');

const {
    GRAPHICS_QUALITY_STORAGE_KEY,
    LOW_QUALITY_MAX_DPR,
    normalizeGraphicsQuality,
    maxDprForQuality,
    loadGraphicsQuality,
    saveGraphicsQuality,
    getActiveGraphicsQuality,
    setActiveGraphicsQuality
} = qualityMod;
const { computeRenderResolution, getBrowserDevicePixelRatio, computeGameCameraZoom } = resMod;

test('graphicsQuality: дефолт normal, только точное low включает низкий режим, сохранение и чтение', () => {
    assert.equal(normalizeGraphicsQuality('low'), 'low');
    assert.equal(normalizeGraphicsQuality('normal'), 'normal');
    for (const bad of [undefined, null, '', 'LOW', 1, true, {}]) {
        assert.equal(normalizeGraphicsQuality(bad), 'normal');
    }
    assert.equal(LOW_QUALITY_MAX_DPR, 1);
    assert.equal(maxDprForQuality('low'), 1);
    assert.equal(maxDprForQuality('normal'), RENDER_MAX_DPR);

    const store = createMemoryStorage();
    assert.equal(loadGraphicsQuality(store), 'normal');
    saveGraphicsQuality('low', store);
    assert.equal(store.getItem(GRAPHICS_QUALITY_STORAGE_KEY), 'low');
    assert.equal(loadGraphicsQuality(store), 'low');
    saveGraphicsQuality('normal', store);
    assert.equal(loadGraphicsQuality(store), 'normal');

    const throwing = {
        getItem() {
            throw new Error('denied');
        },
        setItem() {
            throw new Error('denied');
        },
        removeItem() {}
    };
    assert.equal(loadGraphicsQuality(throwing), 'normal');
    saveGraphicsQuality('low', throwing);
});

test('renderResolution: maxDpr = 1 ограничивает DPR до 1 без смены worldView и getBrowserDevicePixelRatio учитывает active quality', () => {
    assert.equal(computeRenderResolution(2, 1), 1);
    assert.equal(computeRenderResolution(1.5, 1), 1);
    assert.equal(computeRenderResolution(0.75, 1), 1);
    assert.equal(computeRenderResolution(2, 2), 2);
    assert.equal(computeRenderResolution(Number.NaN, 1), 1);

    const prevWindow = (globalThis as Record<string, unknown>).window;
    try {
        (globalThis as Record<string, unknown>).window = { devicePixelRatio: 2 };
        setActiveGraphicsQuality('normal');
        const normalDpr = getBrowserDevicePixelRatio();
        const normalZoom = computeGameCameraZoom(normalDpr);
        assert.equal(normalDpr, 2);

        setActiveGraphicsQuality('low');
        const lowDpr = getBrowserDevicePixelRatio();
        const lowZoom = computeGameCameraZoom(lowDpr);
        assert.equal(lowDpr, 1);
        // Мировой обзор = физический буфер / zoom: (1280*2)/1 === (1280*1)/0.5? Считаем относительно общего zoom/буфер отношения.
        // В Phaser cam.width = baseSize.width: normal -> (CSS*2)/(0.5*2) = 2*CSS, low -> (CSS*1)/(0.5*1) = 2*CSS.
        const cssW = 1280;
        assert.equal((cssW * normalDpr) / normalZoom, (cssW * lowDpr) / lowZoom);
    } finally {
        setActiveGraphicsQuality('normal');
        if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window;
        else (globalThis as Record<string, unknown>).window = prevWindow;
    }
});

test('FlashManager: в обычном режиме 512²/25 лучей, в низком 256²/13 лучей с тем же мировым размером вспышки', () => {
    const textures = new Map<string, Record<string, unknown>>();
    let lineToCount = 0;
    let lastScale = 0;

    const makeTexture = (key: string, w: number) => {
        const ctx = {
            save() {},
            restore() {},
            clearRect() {},
            beginPath() {},
            moveTo() {},
            lineTo() {
                lineToCount++;
            },
            closePath() {},
            clip() {},
            createRadialGradient: () => ({ addColorStop() {} }),
            createConicGradient: () => ({ addColorStop() {} }),
            fillRect() {},
            globalCompositeOperation: 'source-over',
            fillStyle: null as unknown
        };
        const tex: Record<string, unknown> = {
            key,
            width: w,
            height: w,
            context: ctx,
            setSize(nw: number, nh: number) {
                tex.width = nw;
                tex.height = nh;
                lineToCount = 0;
            },
            refresh() {}
        };
        return tex;
    };

    const sprite = {
        setOrigin() {
            return sprite;
        },
        setName() {
            return sprite;
        },
        setDepth() {
            return sprite;
        },
        setBlendMode() {
            return sprite;
        },
        setVisible() {
            return sprite;
        },
        setActive() {
            return sprite;
        },
        setPosition() {
            return sprite;
        },
        setRotation() {
            return sprite;
        },
        setScale(sx: number) {
            lastScale = sx;
            return sprite;
        },
        setAlpha() {
            return sprite;
        },
        destroy() {}
    };

    const scene = {
        textures: {
            exists: (k: string) => textures.has(k),
            remove: (k: string) => void textures.delete(k),
            createCanvas: (k: string, w: number) => {
                const t = makeTexture(k, w);
                textures.set(k, t);
                return t;
            }
        },
        add: { sprite: () => sprite },
        tweens: {
            killTweensOf() {},
            add: (cfg: { scaleX?: number }) => void (lastScale = cfg.scaleX ?? lastScale)
        },
        events: { on() {}, off() {} }
    } as unknown as Phaser.Scene;

    const flash = new FlashManager(scene, () => []);
    flash.createShotFlash(100, 100, 0, 200);
    assert.equal(textures.get('flash_0')?.width, 512);
    assert.equal(lineToCount, 25);
    assert.ok(Math.abs(lastScale - (200 * 2 * 1.06) / 512) < 1e-9, `нормальный scale ${lastScale}`);

    flash.setLowQuality(true);
    lineToCount = 0;
    flash.createShotFlash(100, 100, 0, 200);
    assert.equal(textures.get('flash_0')?.width, 256, 'текстура уменьшена до 256 без пересоздания менеджера');
    assert.equal(lineToCount, 13, '13 лучей вместо 25');
    assert.ok(Math.abs(lastScale - (200 * 2 * 1.06) / 256) < 1e-9, `низкий scale учитывает меньший SIZE: ${lastScale}`);

    flash.setLowQuality(false);
    lineToCount = 0;
    flash.createShotFlash(100, 100, 0, 200);
    assert.equal(textures.get('flash_0')?.width, 512);
    assert.equal(lineToCount, 25);
    flash.destroy();
});

test('GameScene.setGraphicsQuality: живое переключение создаёт/уничтожает пул эффектов, режим FlashManager и сохраняется', () => {
    assert.equal(getActiveGraphicsQuality(), 'normal');
    const savedStored = loadGraphicsQuality();
    let createdImages = 0;
    let destroyedImages = 0;
    const lowFlags: boolean[] = [];

    const chainImg = (): unknown => {
        const fn: unknown = new Proxy(function () {}, {
            get(_t, prop) {
                if (prop === 'destroy') {
                    return () => {
                        destroyedImages++;
                    };
                }
                return fn;
            },
            apply() {
                return fn;
            }
        });
        return fn;
    };

    const scene = new GameScene();
    Object.assign(scene as unknown as Record<string, unknown>, {
        add: {
            image: () => {
                createdImages++;
                return chainImg();
            }
        },
        flashManager: { setLowQuality: (low: boolean) => void lowFlags.push(low) },
        cameras: { main: null },
        scale: undefined
    });

    try {
        assert.equal(scene.effects, null);
        scene.setGraphicsQuality('normal');
        assert.ok(scene.effects !== null, 'обычный режим создал пул эффектов');
        assert.equal(createdImages, 956, 'пул эффектов создал 700 + 256 Image');
        assert.deepEqual(lowFlags, [false]);

        scene.setGraphicsQuality('low');
        assert.equal(scene.effects, null, 'низкий режим убрал пул эффектов');
        assert.equal(destroyedImages, 956, 'все Image пула уничтожены');
        assert.deepEqual(lowFlags, [false, true]);
        assert.equal(loadGraphicsQuality(), 'low', 'режим сохранён в хранилище');

        scene.setGraphicsQuality('normal');
        assert.ok(scene.effects !== null, 'возврат к обычному режиму пересоздал пул');
        assert.equal(createdImages, 2 * 956);
        assert.deepEqual(lowFlags, [false, true, false]);
    } finally {
        scene.effects?.destroy();
        scene.effects = null;
        saveGraphicsQuality(savedStored);
        setActiveGraphicsQuality('normal');
    }
});
