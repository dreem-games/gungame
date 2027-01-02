import {
    DEFAULT_VIEW_RADIUS,
    MAX_VIEW_RADIUS,
    MIN_VIEW_RADIUS,
    VIEW_RADIUS_MARGIN_PX,
    VIEW_RADIUS_STEP_PX
} from './constants.ts';

export interface ViewRadiusRect {
    x: number;
    y: number;
    width: number;
    height: number;
}

/**
 * Expected worldView rectangle clamped to world bounds for a camera with origin 0.5, bounds (0,0,worldSize,worldSize),
 * lerp=1 and target (originX, originY). Exact algebra of BaseCamera.clampX/Y + Camera.preRender:
 * viewLeft = min(max(0, worldSize - 2*hw), max(0, originX - hw)) — also valid when 2*hw > worldSize (then viewLeft = 0).
 * Pure function without DOM/Phaser: used by both server (spawn screen) and client (current frame's viewRadius).
 */
export function computeClampedWorldViewRect(
    originX: number,
    originY: number,
    halfWidth: number,
    halfHeight: number,
    worldSize: number
): ViewRadiusRect {
    const hw = halfWidth;
    const hh = halfHeight;
    const viewLeft = Math.min(Math.max(0, worldSize - 2 * hw), Math.max(0, originX - hw));
    const viewTop = Math.min(Math.max(0, worldSize - 2 * hh), Math.max(0, originY - hh));
    return { x: viewLeft, y: viewTop, width: 2 * hw, height: 2 * hh };
}

/**
 * Minimum server viewRadius covering all 4 corners of the visible world rectangle with VIEW_RADIUS_MARGIN_PX margin.
 * Pure function without DOM/Phaser/Node: maximum distance from the origin (server body.position) to the 4 corners plus margin,
 * rounded up to VIEW_RADIUS_STEP_PX and clamped to [MIN_VIEW_RADIUS, MAX_VIEW_RADIUS].
 */
export function computeRequiredViewRadius(view: ViewRadiusRect, originX: number, originY: number): number {
    if (
        !Number.isFinite(originX) ||
        !Number.isFinite(originY) ||
        !Number.isFinite(view.x) ||
        !Number.isFinite(view.y) ||
        !Number.isFinite(view.width) ||
        !Number.isFinite(view.height)
    ) {
        return DEFAULT_VIEW_RADIUS;
    }
    // For a rectangle, max sqrt(dx²+dy²) over 4 corners = hypot(max|dx|, max|dy|), even with negative width/height.
    const dx = Math.max(Math.abs(view.x - originX), Math.abs(view.x + view.width - originX));
    const dy = Math.max(Math.abs(view.y - originY), Math.abs(view.y + view.height - originY));
    const maxCornerDist = Math.hypot(dx, dy);
    const quantized = Math.ceil((maxCornerDist + VIEW_RADIUS_MARGIN_PX) / VIEW_RADIUS_STEP_PX) * VIEW_RADIUS_STEP_PX;
    return Math.min(MAX_VIEW_RADIUS, Math.max(MIN_VIEW_RADIUS, quantized));
}
