import { CAMERA_BASE_ZOOM, RENDER_MAX_DPR } from '../../shared/constants.ts';

import { getActiveGraphicsQuality, maxDprForQuality } from './graphicsQuality.ts';

const SCALE_MODE_NONE = 0; // Phaser.Scale.ScaleModes.NONE (no Phaser value import, so the module also works in Node tests)

// Pure renderer buffer density policy: [1, maxDpr] (default RENDER_MAX_DPR); invalid dpr becomes 1.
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

// The world camera has effective zoom = base 0.5 × effDpr: with a physical-pixel baseSize buffer,
// this keeps worldView (width = camWidth / zoom = CSS / 0.5) and getWorldPoint pointer projection unchanged.
export function computeGameCameraZoom(dpr: unknown): number {
    return CAMERA_BASE_ZOOM * computeRenderResolution(dpr);
}

// Logical viewport size in HUD layout coordinates (scale.width equals physW with a physical gameSize).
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

// In Phaser 4.2.1 baseSize is the native render, camera and pointer space (canvas.width comes from baseSize).
// Set scale to NONE with gameSize=baseSize=physical buffer, while keeping the canvas CSS style and canvasBounds
// equal to the CSS viewport (effDpr = displayScale = baseSize/canvasBounds): canvas.width = CSS × effDpr, and camera zoom
// CAMERA_BASE_ZOOM×effDpr (world) and effDpr with origin 0 (UIScene) preserve worldView, mouse aim and HUD in CSS px.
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
