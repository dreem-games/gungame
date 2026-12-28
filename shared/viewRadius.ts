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
 * Ожидаемый клампнутый в границы мира прямоугольник worldView для камеры с origin 0.5, bounds (0,0,worldSize,worldSize),
 * lerp=1 и целью (originX, originY). Точная алгебра BaseCamera.clampX/Y + Camera.preRender:
 * viewLeft = min(max(0, worldSize - 2*hw), max(0, originX - hw)) — корректно и при 2*hw > worldSize (тогда viewLeft = 0).
 * Чистая функция без DOM/Phaser: используется и сервером (экран для спавна), и клиентом (viewRadius текущего кадра).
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
