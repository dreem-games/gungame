import { CAMERA_BASE_ZOOM, RENDER_MAX_DPR } from '../../shared/constants.ts';

import { getActiveGraphicsQuality, maxDprForQuality } from './graphicsQuality.ts';

const SCALE_MODE_NONE = 0; // Phaser.Scale.ScaleModes.NONE (без value-импорта Phaser, чтобы модуль работал и в Node-тестах)

// Чистая политика плотности буфера рендерера: [1, maxDpr] (по умолчанию RENDER_MAX_DPR), невалидный dpr — 1.
export function computeRenderResolution(dpr: unknown, maxDpr: number = RENDER_MAX_DPR): number {
    if (typeof dpr !== 'number' || !Number.isFinite(dpr) || dpr <= 0) return 1;
    const cap = Number.isFinite(maxDpr) && maxDpr >= 1 ? maxDpr : RENDER_MAX_DPR;
    return Math.min(Math.max(dpr, 1), cap);
}

export function getBrowserDevicePixelRatio(): number {
    return computeRenderResolution(
        typeof window !== 'undefined' ? window.devicePixelRatio : 1,
        maxDprForQuality(getActiveGraphicsQuality())
    );
}

// Мировая камера имеет эффективный zoom = базовый 0.5 × effDpr: при буфере в физических пикселях baseSize
// это сохраняет worldView (width = camWidth / zoom = CSS / 0.5) и проекцию указателя getWorldPoint неизменными.
export function computeGameCameraZoom(dpr: unknown): number {
    return CAMERA_BASE_ZOOM * computeRenderResolution(dpr);
}

// Логический размер окна в координатах раскладки HUD (scale.width при физическом gameSize равен physW).
export function computeLogicalViewport(
    scaleWidth: number,
    scaleHeight: number,
    dpr: unknown
): { width: number; height: number } {
    const effDpr = computeRenderResolution(dpr);
    return { width: scaleWidth / effDpr, height: scaleHeight / effDpr };
}

export function computePhysicalCanvasSize(
    cssWidth: number,
    cssHeight: number,
    dpr: unknown
): { width: number; height: number } {
    const effDpr = computeRenderResolution(dpr);
    return {
        width: Math.max(1, Math.round(cssWidth * effDpr)),
        height: Math.max(1, Math.round(cssHeight * effDpr))
    };
}

interface ScaleBufferTarget {
    scaleMode: number;
    canvas: { style: { width: string; height: string } };
    baseSize: { width: number; height: number };
    displaySize: { setSize(width: number, height: number): unknown };
    canvasBounds: { width: number; height: number };
    displayScale: { set(x: number, y: number): unknown };
    resize(width: number, height: number): unknown;
    updateBounds(): unknown;
}

// В Phaser 4.2.1 baseSize — нативное пространство рендера, камер и указателя (canvas.width берётся из baseSize).
// Переводим scale в режим NONE с gameSize=baseSize=физическому буферу, а CSS-стиль канваса и canvasBounds оставляем
// равными CSS-окну (effDpr = displayScale = baseSize/canvasBounds): тогда canvas.width = CSS × effDpr, а при zoom камеры
// CAMERA_BASE_ZOOM×effDpr (мир) и effDpr с origin 0 (UIScene) worldView, прицел мыши и HUD в CSS px не меняются.
export function applyScaleBufferDpr(scale: ScaleBufferTarget, cssWidth: number, cssHeight: number, dpr: unknown): void {
    const phys = computePhysicalCanvasSize(cssWidth, cssHeight, dpr);
    scale.scaleMode = SCALE_MODE_NONE;
    scale.resize(phys.width, phys.height);
    scale.displaySize.setSize(cssWidth, cssHeight);
    scale.canvas.style.width = `${cssWidth}px`;
    scale.canvas.style.height = `${cssHeight}px`;
    scale.updateBounds();
    scale.displayScale.set(
        scale.baseSize.width / scale.canvasBounds.width,
        scale.baseSize.height / scale.canvasBounds.height
    );
}
