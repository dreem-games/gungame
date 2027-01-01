import {
    BARREL_LOCAL_X,
    BARREL_LOCAL_Y,
    BARREL_RADIUS,
    BORDER_CUT_EXT,
    BORDER_CUT_LEG,
    BOSS_ARM_MUZZLE_DIST,
    BOSS_MUZZLE_LOCAL_X,
    BOSS_MUZZLE_LOCAL_Y,
    BOSS_SHOULDER_LOCAL_X,
    BOX_HALF,
    BUNKER_SIZE,
    GRENADE_BOX_HEIGHT,
    GRENADE_BOX_WIDTH,
    MUZZLE_IGNORE_RADIUS,
    OIL_TANK_RADIUS,
    PLAYER_RADIUS,
    THIN_WALL_SEGMENT_SIZE,
    WALL_THICKNESS,
    WEAPON_BENCH_HEIGHT,
    WEAPON_BENCH_WIDTH,
    WORLD_SIZE
} from './constants.ts';

export interface ColliderShape {
    id: string;
    kind: 'box' | 'circle';
    x: number;
    y: number;
    halfW: number;
    halfH: number;
    angle: number;
    r: number;
}

export interface Point {
    x: number;
    y: number;
}

export interface RayHit {
    x: number;
    y: number;
    dist: number;
    hit: ColliderShape | null;
}

// sign = -1 — верхний на экране при rotation = 0 ствол (локальный y < 0, armL), sign = +1 — нижний (armR).
export function bossMuzzlePosition(x: number, y: number, angle: number, sign: -1 | 1): Point {
    const ly = sign * BOSS_MUZZLE_LOCAL_Y;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return {
        x: x + c * BOSS_MUZZLE_LOCAL_X - s * ly,
        y: y + s * BOSS_MUZZLE_LOCAL_X + c * ly
    };
}

export function bossShoulderPosition(x: number, y: number, bodyAngle: number, sign: -1 | 1): { x: number; y: number } {
    const lx = BOSS_SHOULDER_LOCAL_X;
    const ly = sign * BOSS_MUZZLE_LOCAL_Y;
    const cos = Math.cos(bodyAngle);
    const sin = Math.sin(bodyAngle);
    return { x: x + lx * cos - ly * sin, y: y + lx * sin + ly * cos };
}

// Мировая позиция дула фактически повёрнутой руки: плечо на корпусе (x, y, bodyAngle), ствол длиной BOSS_ARM_MUZZLE_DIST.
export function bossArmMuzzlePosition(
    x: number,
    y: number,
    bodyAngle: number,
    armAngle: number,
    sign: -1 | 1
): { x: number; y: number } {
    const s = bossShoulderPosition(x, y, bodyAngle, sign);
    return {
        x: s.x + BOSS_ARM_MUZZLE_DIST * Math.cos(armAngle),
        y: s.y + BOSS_ARM_MUZZLE_DIST * Math.sin(armAngle)
    };
}

function boxShape(id: string, x: number, y: number, halfW: number, halfH: number, angle = 0): ColliderShape {
    return { id, kind: 'box', x, y, halfW, halfH, angle, r: 0 };
}

function circleShape(id: string, x: number, y: number, r: number): ColliderShape {
    return { id, kind: 'circle', x, y, halfW: 0, halfH: 0, angle: 0, r };
}

const CUT_ANGLES = [(3 * Math.PI) / 4, (-3 * Math.PI) / 4, -Math.PI / 4, Math.PI / 4];
const CUT_SIGNS: ReadonlyArray<readonly [number, number]> = [
    [-1, -1],
    [1, -1],
    [1, 1],
    [-1, 1]
];

export function borderWallShapes(worldSize: number = WORLD_SIZE): ColliderShape[] {
    const t = WALL_THICKNESS;
    const half = t / 2;
    const h = worldSize / 2;
    const out = [
        boxShape('border-left', half, h, half, h),
        boxShape('border-right', worldSize - half, h, half, h),
        boxShape('border-top', h, half, h, half),
        boxShape('border-bottom', h, worldSize - half, h, half)
    ];
    const leg = Math.min(BORDER_CUT_LEG, (worldSize - 2 * t) * 0.12);
    if (leg <= t) return out;
    const halfW = (leg - t) / Math.SQRT2 + BORDER_CUT_EXT;
    const mOff = (t + leg) / 2;
    for (let i = 0; i < 4; i++) {
        const angle = CUT_ANGLES[i];
        const sx = CUT_SIGNS[i][0];
        const sy = CUT_SIGNS[i][1];
        const midX = sx < 0 ? mOff : worldSize - mOff;
        const midY = sy < 0 ? mOff : worldSize - mOff;
        // Локальная ось (-Y) направлена вдоль (sin angle, -cos angle) — к центру арены.
        out.push(
            boxShape(
                `border-cut-${i}`,
                midX - half * Math.sin(angle),
                midY + half * Math.cos(angle),
                halfW,
                half,
                angle
            )
        );
    }
    return out;
}

interface CutHalfPlane {
    x: number;
    y: number;
    nx: number;
    ny: number;
    halfH: number;
}

function toCutHalfPlanes(shapes: readonly ColliderShape[]): CutHalfPlane[] {
    return shapes
        .filter((s) => s.angle !== 0)
        .map((s) => ({ x: s.x, y: s.y, nx: Math.sin(s.angle), ny: -Math.cos(s.angle), halfH: s.halfH }));
}

const DEFAULT_BORDER_SHAPES = borderWallShapes();
const DEFAULT_CUT_PLANES = toCutHalfPlanes(DEFAULT_BORDER_SHAPES);
const CUT_PUSH_SLACK = 1e-7;

export function makeBoxShape(id: string, x: number, y: number, halfW: number, halfH: number, angle = 0): ColliderShape {
    return boxShape(id, x, y, halfW, halfH, angle);
}

export function makeCircleShape(id: string, x: number, y: number, r: number): ColliderShape {
    return circleShape(id, x, y, r);
}

// Slab-метод для отрезка против OBB с радиусом расширения pad. Возвращает t ∈ [0, 1] или null.
export function segmentBoxT(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    cx: number,
    cy: number,
    halfW: number,
    halfH: number,
    pad: number,
    angle = 0
): number | null {
    const c = angle === 0 ? 1 : Math.cos(angle);
    const s = angle === 0 ? 0 : Math.sin(angle);
    const dx0 = x0 - cx;
    const dy0 = y0 - cy;
    const dx1 = x1 - cx;
    const dy1 = y1 - cy;
    // Поворот в локальную систему координат коробки на -angle.
    const lx0 = dx0 * c + dy0 * s;
    const ly0 = -dx0 * s + dy0 * c;
    const lx1 = dx1 * c + dy1 * s;
    const ly1 = -dx1 * s + dy1 * c;
    const ldx = lx1 - lx0;
    const ldy = ly1 - ly0;
    const hw = halfW + pad;
    const hh = halfH + pad;

    let tmin = 0;
    let tmax = 1;

    if (Math.abs(ldx) < 1e-12) {
        if (lx0 < -hw || lx0 > hw) return null;
    } else {
        let t1 = (-hw - lx0) / ldx;
        let t2 = (hw - lx0) / ldx;
        if (t1 > t2) {
            const tmp = t1;
            t1 = t2;
            t2 = tmp;
        }
        if (t1 > tmin) tmin = t1;
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) return null;
    }

    if (Math.abs(ldy) < 1e-12) {
        if (ly0 < -hh || ly0 > hh) return null;
    } else {
        let t1 = (-hh - ly0) / ldy;
        let t2 = (hh - ly0) / ldy;
        if (t1 > t2) {
            const tmp = t1;
            t1 = t2;
            t2 = tmp;
        }
        if (t1 > tmin) tmin = t1;
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) return null;
    }

    return tmin >= 0 && tmin <= 1 ? tmin : null;
}

// Тот же slab-метод, что segmentBoxT, плюс внешняя нормаль грани входа в мировых осях (t идентичен segmentBoxT).
// Для shape.kind !== 'box' возвращает null (отскок применяется только к box-формам bunker и border).
// При старте внутри раздутого на pad бокса (tmin не поднялся выше 0) возвращает { t: 0, nx: 0, ny: 0 }:
// нулевая нормаль и t <= 1e-6 означают, что сервер рикошет не выполняет, а просто останавливает пулю.
export function segmentBoxHitWithNormal(
    shape: ColliderShape,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    pad = 0
): { t: number; nx: number; ny: number } | null {
    if (shape.kind !== 'box') return null;
    const angle = shape.angle;
    const c = angle === 0 ? 1 : Math.cos(angle);
    const s = angle === 0 ? 0 : Math.sin(angle);
    const dx0 = x0 - shape.x;
    const dy0 = y0 - shape.y;
    const dx1 = x1 - shape.x;
    const dy1 = y1 - shape.y;
    // Поворот в локальную систему координат коробки на -angle (как в segmentBoxT).
    const lx0 = dx0 * c + dy0 * s;
    const ly0 = -dx0 * s + dy0 * c;
    const lx1 = dx1 * c + dy1 * s;
    const ly1 = -dx1 * s + dy1 * c;
    const ldx = lx1 - lx0;
    const ldy = ly1 - ly0;
    const hw = shape.halfW + pad;
    const hh = shape.halfH + pad;

    let tmin = 0;
    let tmax = 1;
    let lnx = 0;
    let lny = 0;

    if (Math.abs(ldx) < 1e-12) {
        if (lx0 < -hw || lx0 > hw) return null;
    } else {
        let t1 = (-hw - lx0) / ldx;
        let t2 = (hw - lx0) / ldx;
        if (t1 > t2) {
            const tmp = t1;
            t1 = t2;
            t2 = tmp;
        }
        if (t1 > tmin) {
            tmin = t1;
            lnx = ldx > 0 ? -1 : 1;
            lny = 0;
        }
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) return null;
    }

    if (Math.abs(ldy) < 1e-12) {
        if (ly0 < -hh || ly0 > hh) return null;
    } else {
        let t1 = (-hh - ly0) / ldy;
        let t2 = (hh - ly0) / ldy;
        if (t1 > t2) {
            const tmp = t1;
            t1 = t2;
            t2 = tmp;
        }
        if (t1 > tmin) {
            tmin = t1;
            lnx = 0;
            lny = ldy > 0 ? -1 : 1;
        }
        if (t2 < tmax) tmax = t2;
        if (tmin > tmax) return null;
    }

    if (tmin < 0 || tmin > 1) return null;
    return { t: tmin, nx: lnx * c - lny * s, ny: lnx * s + lny * c };
}

export function segmentCircleT(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    cx: number,
    cy: number,
    radiusPlusPad: number
): number | null {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const fx = x0 - cx;
    const fy = y0 - cy;
    const c = fx * fx + fy * fy - radiusPlusPad * radiusPlusPad;
    if (c <= 0) return 0;
    const a = dx * dx + dy * dy;
    if (a < 1e-12) return null;
    const b = 2 * (fx * dx + fy * dy);
    const disc = b * b - 4 * a * c;
    if (disc < 0) return null;
    const t = (-b - Math.sqrt(disc)) / (2 * a);
    return t >= 0 && t <= 1 ? t : null;
}

export function segmentShapeT(
    shape: ColliderShape,
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    pad = 0
): number | null {
    if (shape.kind === 'box') {
        return segmentBoxT(x0, y0, x1, y1, shape.x, shape.y, shape.halfW, shape.halfH, pad, shape.angle);
    }
    return segmentCircleT(x0, y0, x1, y1, shape.x, shape.y, shape.r + pad);
}

export function castRay(
    ox: number,
    oy: number,
    dx: number,
    dy: number,
    maxDist: number,
    shapes: readonly ColliderShape[],
    pad = 0,
    ignoreIds?: ReadonlySet<string>
): RayHit {
    const len = Math.hypot(dx, dy);
    if (len < 1e-12 || maxDist <= 0) {
        return { x: ox, y: oy, dist: 0, hit: null };
    }
    const ux = dx / len;
    const uy = dy / len;
    const ex = ox + ux * maxDist;
    const ey = oy + uy * maxDist;
    let bestT = 1;
    let bestHit: ColliderShape | null = null;

    for (const shape of shapes) {
        if (ignoreIds?.has(shape.id)) continue;
        const t = segmentShapeT(shape, ox, oy, ex, ey, pad);
        if (t === null) continue;
        if (t < bestT - 1e-9 || (Math.abs(t - bestT) <= 1e-9 && bestHit !== null && shape.id < bestHit.id)) {
            bestT = t;
            bestHit = shape;
        }
    }
    for (const shape of DEFAULT_BORDER_SHAPES) {
        const t = segmentShapeT(shape, ox, oy, ex, ey, pad);
        if (t !== null && t < bestT - 1e-9) {
            bestT = t;
            bestHit = shape;
        }
    }

    return { x: ox + ux * bestT * maxDist, y: oy + uy * bestT * maxDist, dist: bestT * maxDist, hit: bestHit };
}

// Лазер стартует в дуле и, как и пуля, пропускает преграды под дулом (ignoreIds = muzzleIgnoreIds).
export function laserEndpoint(
    ox: number,
    oy: number,
    angle: number,
    maxDist: number,
    shapes: readonly ColliderShape[],
    ignoreIds?: ReadonlySet<string>
): Point {
    const hit = castRay(ox, oy, Math.cos(angle), Math.sin(angle), maxDist, shapes, 0, ignoreIds);
    return { x: hit.x, y: hit.y };
}

function pushOutOfCollider(px: number, py: number, radius: number, s: ColliderShape): Point {
    if (s.kind === 'circle') {
        const dx = px - s.x;
        const dy = py - s.y;
        const d = Math.hypot(dx, dy);
        const minDist = radius + s.r;
        if (d >= minDist) return { x: px, y: py };
        if (d < 1e-6) return { x: s.x + minDist, y: s.y };
        return { x: s.x + (dx / d) * minDist, y: s.y + (dy / d) * minDist };
    }

    const c = Math.cos(s.angle);
    const sn = Math.sin(s.angle);
    const dx = px - s.x;
    const dy = py - s.y;
    const lx = dx * c + dy * sn;
    const ly = -dx * sn + dy * c;
    const qx = Math.max(-s.halfW, Math.min(s.halfW, lx));
    const qy = Math.max(-s.halfH, Math.min(s.halfH, ly));
    const ex = lx - qx;
    const ey = ly - qy;
    const d2 = ex * ex + ey * ey;

    let pushLx = 0;
    let pushLy = 0;
    if (d2 > 1e-12) {
        const d = Math.sqrt(d2);
        if (d >= radius) return { x: px, y: py };
        const k = (radius - d) / d;
        pushLx = ex * k;
        pushLy = ey * k;
    } else {
        // Центр внутри OBB: выталкиваем по оси минимального проникновения.
        const penLeft = lx + s.halfW;
        const penRight = s.halfW - lx;
        const penTop = ly + s.halfH;
        const penBottom = s.halfH - ly;
        const minPen = Math.min(penLeft, penRight, penTop, penBottom);
        if (minPen === penLeft) pushLx = -(penLeft + radius);
        else if (minPen === penRight) pushLx = penRight + radius;
        else if (minPen === penTop) pushLy = -(penTop + radius);
        else pushLy = penBottom + radius;
    }

    return { x: px + pushLx * c - pushLy * sn, y: py + pushLx * sn + pushLy * c };
}

export function resolveCircle(
    x: number,
    y: number,
    radius: number,
    shapes: readonly ColliderShape[],
    worldSize: number = WORLD_SIZE
): Point {
    let px = x;
    let py = y;
    const minB = WALL_THICKNESS + radius;
    const maxB = worldSize - WALL_THICKNESS - radius;
    const cuts = worldSize === WORLD_SIZE ? DEFAULT_CUT_PLANES : toCutHalfPlanes(borderWallShapes(worldSize));
    for (let pass = 0; pass < 4; pass++) {
        for (const s of shapes) {
            if (s.id.startsWith('border')) continue;
            const next = pushOutOfCollider(px, py, radius, s);
            px = next.x;
            py = next.y;
        }
        px = Math.max(minB, Math.min(maxB, px));
        py = Math.max(minB, Math.min(maxB, py));
        for (let i = 0; i < cuts.length; i++) {
            const cut = cuts[i];
            const pen = cut.halfH + radius + CUT_PUSH_SLACK - ((px - cut.x) * cut.nx + (py - cut.y) * cut.ny);
            if (pen > 0) {
                px += cut.nx * pen;
                py += cut.ny * pen;
            }
        }
    }
    return { x: px, y: py };
}

function circleOverlapsOBB(cx: number, cy: number, r: number, box: ColliderShape): boolean {
    const c = Math.cos(box.angle);
    const s = Math.sin(box.angle);
    const dx = cx - box.x;
    const dy = cy - box.y;
    const lx = dx * c + dy * s;
    const ly = -dx * s + dy * c;
    const qx = Math.max(-box.halfW, Math.min(box.halfW, lx));
    const qy = Math.max(-box.halfH, Math.min(box.halfH, ly));
    const ex = lx - qx;
    const ey = ly - qy;
    return ex * ex + ey * ey < r * r;
}

export function collidersOverlap(a: ColliderShape, b: ColliderShape, gap = 0): boolean {
    if (a.kind === 'circle' && b.kind === 'circle') {
        return Math.hypot(a.x - b.x, a.y - b.y) < a.r + b.r + gap;
    }
    if (a.kind === 'circle' && b.kind === 'box') {
        return circleOverlapsOBB(a.x, a.y, a.r + gap, b);
    }
    if (a.kind === 'box' && b.kind === 'circle') {
        return circleOverlapsOBB(b.x, b.y, b.r + gap, a);
    }

    const axes: Array<[number, number]> = [];
    for (const box of [a, b]) {
        const c = Math.cos(box.angle);
        const s = Math.sin(box.angle);
        axes.push([c, s], [-s, c]);
    }
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    for (const [ux, uy] of axes) {
        const ra =
            a.halfW * Math.abs(ux * Math.cos(a.angle) + uy * Math.sin(a.angle)) +
            a.halfH * Math.abs(-ux * Math.sin(a.angle) + uy * Math.cos(a.angle));
        const rb =
            b.halfW * Math.abs(ux * Math.cos(b.angle) + uy * Math.sin(b.angle)) +
            b.halfH * Math.abs(-ux * Math.sin(b.angle) + uy * Math.cos(b.angle));
        if (Math.abs(dx * ux + dy * uy) >= ra + rb + gap) return false;
    }
    return true;
}

export function colliderFromState(o: {
    id: string;
    type: string;
    x: number;
    y: number;
    rotation: number;
    radius?: number;
}): ColliderShape | null {
    switch (o.type) {
        case 'box':
            return boxShape(o.id, o.x, o.y, BOX_HALF, BOX_HALF, o.rotation);
        case 'bunker':
            return boxShape(o.id, o.x, o.y, BUNKER_SIZE / 2, BUNKER_SIZE / 2, o.rotation);
        case 'weaponBench':
            return boxShape(o.id, o.x, o.y, WEAPON_BENCH_WIDTH / 2, WEAPON_BENCH_HEIGHT / 2, o.rotation);
        case 'grenadeBox':
            return boxShape(o.id, o.x, o.y, GRENADE_BOX_WIDTH / 2, GRENADE_BOX_HEIGHT / 2, o.rotation);
        case 'thinWall':
            return boxShape(o.id, o.x, o.y, THIN_WALL_SEGMENT_SIZE / 2, THIN_WALL_SEGMENT_SIZE / 2, o.rotation);
        case 'barrel':
            return circleShape(o.id, o.x, o.y, BARREL_RADIUS);
        case 'oilTank':
            return circleShape(o.id, o.x, o.y, o.radius !== undefined && o.radius > 0 ? o.radius : OIL_TANK_RADIUS);
        default:
            return null;
    }
}

export function colliderFromRecord(o: {
    id: string;
    type: string;
    x: number;
    y: number;
    angle: number;
}): ColliderShape | null {
    return colliderFromState({ id: o.id, type: o.type, x: o.x, y: o.y, rotation: o.angle });
}

export function playerCollider(id: string, x: number, y: number): ColliderShape {
    return circleShape(id, x, y, PLAYER_RADIUS);
}

export function muzzlePosition(px: number, py: number, angle: number): Point {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return {
        x: px + c * BARREL_LOCAL_X - s * BARREL_LOCAL_Y,
        y: py + s * BARREL_LOCAL_X + c * BARREL_LOCAL_Y
    };
}

export type BulletSpawn = Point & { ignoreIds: Set<string> };

// Укрытия под дулом: общий набор ignoreIds для пули сервера и лазера указателя на клиенте.
export function muzzleIgnoreIds(m: Point, shapes: readonly ColliderShape[]): Set<string> {
    const mCircle = makeCircleShape('bullet-muzzle', m.x, m.y, MUZZLE_IGNORE_RADIUS);
    const ignoreIds = new Set<string>();
    for (const shape of shapes) {
        if (collidersOverlap(mCircle, shape)) ignoreIds.add(shape.id);
    }
    return ignoreIds;
}

// Пуля рождается в дуле без отката за укрытие; преграды под дулом (muzzleIgnoreIds) пуля игнорирует.
export function bulletSpawnPoint(
    px: number,
    py: number,
    aimAngle: number,
    shapes: readonly ColliderShape[]
): BulletSpawn {
    const m = muzzlePosition(px, py, aimAngle);
    return { ...m, ignoreIds: muzzleIgnoreIds(m, shapes) };
}
