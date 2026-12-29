import assert from 'node:assert/strict';
import { test } from 'node:test';

import { CAMERA_BASE_ZOOM, RENDER_MAX_DPR } from '../../../shared/constants.ts';
import {
    applyScaleBufferDpr,
    computeGameCameraZoom,
    computeLogicalViewport,
    computePhysicalCanvasSize,
    computeRenderResolution
} from '../../../src/core/renderResolution.ts';

test('computeRenderResolution: кламп [1, RENDER_MAX_DPR] и фолбэк 1 на невалидные значения', () => {
    assert.equal(RENDER_MAX_DPR, 2, 'RENDER_MAX_DPR = 2');
    assert.equal(CAMERA_BASE_ZOOM, 0.5);
    const cases: Array<[unknown, number]> = [
        [undefined, 1],
        [null, 1],
        [Number.NaN, 1],
        [Number.POSITIVE_INFINITY, 1],
        [Number.NEGATIVE_INFINITY, 1],
        [0, 1],
        [-2, 1],
        ['2', 1],
        [0.5, 1],
        [0.8, 1],
        [1, 1],
        [1.25, 1.25],
        [1.5, 1.5],
        [2, 2],
        [3, 2],
        [4, 2]
    ];
    for (const [input, expected] of cases) {
        assert.equal(computeRenderResolution(input), expected, `computeRenderResolution(${String(input)})`);
    }
});

test('computeGameCameraZoom, computePhysicalCanvasSize и computeLogicalViewport согласованы при dpr 1/1.5/2', () => {
    for (const [dpr, eff, physW, physH, gameZoom] of [
        [1, 1, 1280, 720, 0.5],
        [1.5, 1.5, 1920, 1080, 0.75],
        [2, 2, 2560, 1440, 1]
    ] as const) {
        assert.equal(computeRenderResolution(dpr), eff);
        assert.equal(computeGameCameraZoom(dpr), gameZoom);
        const phys = computePhysicalCanvasSize(1280, 720, dpr);
        assert.deepEqual(phys, { width: physW, height: physH });
        // Мировой worldView = physicalBufferWidth / gameCameraZoom == CSS / 0.5 на любом DPR:
        const worldViewW = phys.width / gameZoom;
        assert.ok(Math.abs(worldViewW - 1280 / 0.5) < 1e-9, `worldView.width неизменен при dpr=${dpr}: ${worldViewW}`);
        const logical = computeLogicalViewport(phys.width, phys.height, dpr);
        assert.deepEqual(logical, { width: 1280, height: 720 }, 'логический размер HUD неизменен');
    }
    assert.deepEqual(
        computePhysicalCanvasSize(1280, 720, 3),
        { width: 2560, height: 1440 },
        'при dpr=3 буфер ограничен 2×'
    );
    assert.deepEqual(computePhysicalCanvasSize(1280, 720, Number.NaN), { width: 1280, height: 720 });
    assert.deepEqual(computeLogicalViewport(1920, 1080, 1.5), { width: 1280, height: 720 });
});

test('applyScaleBufferDpr: на моке ScaleManager выставляет физический baseSize/canvas и CSS-размер style, displayScale = effDpr', () => {
    const style = { width: '1280px', height: '720px' };
    let resizeCalledWith: [number, number] | null = null;
    const scale = {
        scaleMode: 3,
        width: 1280,
        height: 720,
        canvas: { style, width: 1280, height: 720 },
        baseSize: { width: 1280, height: 720 },
        gameSize: { width: 1280, height: 720 },
        displaySize: {
            setSize(w: number, h: number) {
                void w;
                void h;
            }
        },
        canvasBounds: { width: 1280, height: 720 },
        displayScale: {
            x: 1,
            y: 1,
            set(x: number, y: number) {
                this.x = x;
                this.y = y;
            }
        },
        resize(w: number, h: number) {
            resizeCalledWith = [w, h];
            this.baseSize.width = w;
            this.baseSize.height = h;
            this.gameSize.width = w;
            this.gameSize.height = h;
            this.canvas.width = w;
            this.canvas.height = h;
        },
        updateBounds() {
            // CSS размер канваса по стилю 1280×720
            this.canvasBounds.width = Number.parseFloat(style.width ?? '1280');
            this.canvasBounds.height = Number.parseFloat(style.height ?? '720');
        }
    };
    applyScaleBufferDpr(scale, 1280, 720, 2);
    assert.deepEqual(resizeCalledWith, [2560, 1440]);
    assert.equal(scale.canvas.width, 2560);
    assert.equal(scale.canvas.height, 1440);
    assert.equal(style.width, '1280px');
    assert.equal(style.height, '720px');
    assert.equal(scale.displayScale.x, 2);
    assert.equal(scale.displayScale.y, 2);
});
