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
 * Минимальный серверный viewRadius, покрывающий все 4 угла видимого мирового прямоугольника с запасом VIEW_RADIUS_MARGIN_PX.
 * Чистая функция без DOM/Phaser/Node: max дистанция от точки отсчёта (серверной позиции body.position) до 4 углов + запас,
 * округление только вверх до VIEW_RADIUS_STEP_PX и кламп в [MIN_VIEW_RADIUS, MAX_VIEW_RADIUS].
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
    // Для прямоугольника max sqrt(dx²+dy²) по 4 углам = hypot(max|dx|, max|dy|) — работает и при отрицательной ширине/высоте.
    const dx = Math.max(Math.abs(view.x - originX), Math.abs(view.x + view.width - originX));
    const dy = Math.max(Math.abs(view.y - originY), Math.abs(view.y + view.height - originY));
    const maxCornerDist = Math.hypot(dx, dy);
    const quantized = Math.ceil((maxCornerDist + VIEW_RADIUS_MARGIN_PX) / VIEW_RADIUS_STEP_PX) * VIEW_RADIUS_STEP_PX;
    return Math.min(MAX_VIEW_RADIUS, Math.max(MIN_VIEW_RADIUS, quantized));
}
