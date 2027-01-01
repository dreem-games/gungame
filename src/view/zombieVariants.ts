// Чистые правила вариантов обычного зомби (a/b/cBare/cHelmet), параметры ног и модель отлетевшей каски.
// Без Phaser и без .mjs-импортов: все числа литералами/формулами пакера, паритет с manifest.json проверяется юнит-тестом (===).

import { ZOMBIE_CORPSE_SCALE, WORLD_SIZE } from '../../shared/constants.ts';
import {
    borderWallShapes,
    resolveCircle,
    segmentShapeT,
    type ColliderShape,
    type Point
} from '../../shared/geometry.ts';
import type { ImpactEvent } from '../../shared/protocol.ts';

import { placeLocalOnBody, type BipedGaitParams, type BipedGaitTune } from './bipedGait.ts';
import { DEPTHS } from './depths.ts';
import { hashId } from './fxMath.ts';
import { ZOMBIE_PART_LAYOUT, computeZombieCorpsePose, type ZombiePartSpec } from './zombieAnim.ts';

export type ZombieVariantId = 'a' | 'b' | 'cBare' | 'cHelmet';
export const ZOMBIE_VARIANT_IDS = ['a', 'b', 'cBare', 'cHelmet'] as const;

export type ZombieLivingPartKey = 'armU' | 'armL' | 'torso' | 'head';
export type ZombieLivingParts = Record<ZombieLivingPartKey, ZombiePartSpec>;

export const ZOMBIE_VARIANT_CORPSE_TARGET_LENGTH_PX = 202.5;

export const ZOMBIE_LEG_SPEC = {
    textureKey: 'zombie-leg',
    originX: 16 / 128,
    originY: 20 / 40,
    footLength: 66,
    width: 128,
    height: 40
} as const;

export const ZOMBIE_LEG_GAIT: BipedGaitParams = {
    strideHalf: 18,
    fxOffset: 50,
    fyStance: 12,
    footLength: 66,
    splayBoost: 2,
    liftScaleAmp: 0.03
};

export const ZOMBIE_LEG_TUNE: BipedGaitTune = {
    hipX: -40,
    hipAbsY: 14,
    minScale: 0.45,
    maxScale: 1.3,
    headingTurnRate: 10,
    swingMaxStepSpeed: 2100,
    maxAnchorSpeed: Number.POSITIVE_INFINITY
};

// Постоянный единый масштаб спрайта ноги зомби (scaleX = scaleY, без пульсации размера).
export const ZOMBIE_LEG_DRAW_SCALE = 0.62;

export const ZOMBIE_HELMET_SPEC = {
    textureKey: 'zombie-helmet',
    originX: 0.5,
    originY: 0.5,
    groundScale: 0.5,
    width: 77,
    height: 70,
    displayWidth: 38.5,
    displayHeight: 35
} as const;

export const ZOMBIE_HELMET_CLEAR_RADIUS = 27;
export const ZOMBIE_HELMET_IMPACT_FRESH_MS = 250;
export const ZOMBIE_HELMET_FLY_MS = 480;
export const ZOMBIE_HELMET_SLIDE_MS = 280;
export const ZOMBIE_HELMET_TOTAL_MS = ZOMBIE_HELMET_FLY_MS + ZOMBIE_HELMET_SLIDE_MS;
// Абсолютный дедлайн от старта полёта, который не сдвигается при перенацеливаниях (защита от вечного воздуха).
export const ZOMBIE_HELMET_FLIGHT_DEADLINE_MS = 1500;
export const ZOMBIE_HELMET_LAND_MAX_DIST = 210;
// Смещение точки рождения каски от пивота последней видимой головы в её локальных осях.
export const ZOMBIE_HELMET_HEAD_OFFSET = { x: 3.325, y: 0.095 } as const;

const LIVING_WORLD_PER_CROP_PX = 0.095;

function livingSpec(
    textureKey: string,
    part: ZombieLivingPartKey,
    cropX: number,
    cropY: number,
    cropW: number,
    cropH: number,
    pivotX: number,
    pivotY: number
): ZombiePartSpec {
    const base = ZOMBIE_PART_LAYOUT[part];
    return {
        textureKey,
        originX: (pivotX - cropX) / cropW,
        originY: (pivotY - cropY) / cropH,
        displayWidth: cropW * LIVING_WORLD_PER_CROP_PX,
        displayHeight: cropH * LIVING_WORLD_PER_CROP_PX,
        localX: base.localX,
        localY: base.localY
    };
}

const B_ARM_U = livingSpec('zombie-b-arm-u', 'armU', 366, 378, 1504, 406, 545, 665);
const B_ARM_L = livingSpec('zombie-b-arm-l', 'armL', 326, 1256, 1555, 413, 545, 1425);
const B_TORSO = livingSpec('zombie-b-torso', 'torso', 204, 412, 643, 1245, 479.5, 1023);
const B_HEAD = livingSpec('zombie-b-head', 'head', 332, 768, 633, 512, 525, 1021);

const C_ARM_U = livingSpec('zombie-c-arm-u', 'armU', 215, 378, 1655, 479, 545, 665);
const C_ARM_L = livingSpec('zombie-c-arm-l', 'armL', 225, 1214, 1656, 468, 545, 1425);
const C_TORSO = livingSpec('zombie-c-torso', 'torso', 204, 418, 611, 1245, 479.5, 1023);

export const ZOMBIE_C_HEAD_SPECS: Readonly<Record<'a' | 'b' | 'h', ZombiePartSpec>> = {
    a: livingSpec('zombie-c-head-a', 'head', 330, 770, 664, 496, 525, 1021),
    b: livingSpec('zombie-c-head-b', 'head', 330, 770, 664, 496, 525, 1021),
    h: livingSpec('zombie-c-head-h', 'head', 330, 770, 664, 496, 525, 1021)
};

export const ZOMBIE_VARIANT_LIVING_PARTS: Readonly<Record<ZombieVariantId, ZombieLivingParts>> = {
    a: ZOMBIE_PART_LAYOUT,
    b: { armU: B_ARM_U, armL: B_ARM_L, torso: B_TORSO, head: B_HEAD },
    cBare: { armU: C_ARM_U, armL: C_ARM_L, torso: C_TORSO, head: ZOMBIE_C_HEAD_SPECS.a },
    cHelmet: { armU: C_ARM_U, armL: C_ARM_L, torso: C_TORSO, head: ZOMBIE_C_HEAD_SPECS.h }
};

export const ZOMBIE_VARIANT_CORPSE_BODY_WIDTH_PX = {
    'zombie-b-corpse-1': 471,
    'zombie-b-corpse-2': 494,
    'zombie-c-corpse-1': 494,
    'zombie-c-corpse-2': 415
} as const;

export interface ZombieVariantCorpse {
    textureKey: string;
    scale: number;
    originX: number;
    originY: number;
    flipY: boolean;
    angleOffsetRad: number;
    poseIndex: number;
}

function mod(n: number, m: number): number {
    return ((n % m) + m) % m;
}

function slotNumberAndCycle(id: string, teleportSeq: number): { n: number; seqInt: number; cycle: number } {
    const m = /(\d+)$/.exec(id);
    const nParsed = m ? Number(m[1]) : Number.NaN;
    const n = Number.isSafeInteger(nParsed) && nParsed > 0 ? nParsed : (hashId(id) % 1000) + 1;
    const seqInt = Number.isFinite(teleportSeq) ? Math.trunc(teleportSeq) : 0;
    return { n, seqInt, cycle: Math.floor((n - 1 + seqInt) / 4) };
}

export function pickZombieVariantId(id: string, teleportSeq: number): ZombieVariantId {
    const { n, seqInt } = slotNumberAndCycle(id, teleportSeq);
    return ZOMBIE_VARIANT_IDS[mod(n - 1 + seqInt, 4)];
}

export function computeZombieVariantLivingParts(id: string, teleportSeq: number): ZombieLivingParts {
    const variant = pickZombieVariantId(id, teleportSeq);
    const base = ZOMBIE_VARIANT_LIVING_PARTS[variant];
    if (variant !== 'cBare') return base;
    const { cycle } = slotNumberAndCycle(id, teleportSeq);
    const head = ZOMBIE_C_HEAD_SPECS[mod(Math.floor(cycle / 2), 2) === 0 ? 'a' : 'b'];
    return { ...base, head };
}

export function computeZombieVariantCorpse(id: string, teleportSeq: number): ZombieVariantCorpse {
    const variant = pickZombieVariantId(id, teleportSeq);
    const { cycle } = slotNumberAndCycle(id, teleportSeq);
    const idx: 0 | 1 = mod(cycle, 2) === 0 ? 0 : 1;
    const legacy = computeZombieCorpsePose(id, teleportSeq);
    if (variant === 'a') {
        return {
            textureKey: `zombie-corpse-${idx + 1}`,
            scale: ZOMBIE_CORPSE_SCALE,
            originX: 0.5,
            originY: 0.5,
            flipY: legacy.flipY,
            angleOffsetRad: legacy.angleOffsetRad,
            poseIndex: idx
        };
    }
    const textureKey =
        variant === 'b'
            ? (['zombie-b-corpse-1', 'zombie-b-corpse-2'] as const)[idx]
            : (['zombie-c-corpse-1', 'zombie-c-corpse-2'] as const)[idx];
    return {
        textureKey,
        scale: ZOMBIE_VARIANT_CORPSE_TARGET_LENGTH_PX / ZOMBIE_VARIANT_CORPSE_BODY_WIDTH_PX[textureKey],
        originX: 0.5,
        originY: 0.5,
        flipY: legacy.flipY,
        angleOffsetRad: legacy.angleOffsetRad,
        poseIndex: idx
    };
}

// ---------- Каска: попадание, геометрия посадки и поза ----------

export interface ZombieHelmetImpact {
    seq: number;
    atMs: number;
    dir: Point | null;
}

// Направление отлёта: pierce с конечным angle — по углу пули, иначе unit(center − hit) при длине > 1, иначе null.
export function computeZombieImpactDirection(
    ev: Pick<ImpactEvent, 'x' | 'y' | 'pierce' | 'angle'>,
    center: Point
): Point | null {
    if (ev.pierce === true && typeof ev.angle === 'number' && Number.isFinite(ev.angle)) {
        return { x: Math.cos(ev.angle), y: Math.sin(ev.angle) };
    }
    const dx = center.x - ev.x;
    const dy = center.y - ev.y;
    const len = Math.hypot(dx, dy);
    if (len > 1) return { x: dx / len, y: dy / len };
    return null;
}

export function zombieHelmetFallbackAngle(id: string, seq: number, rotation: number): number {
    return rotation + (2 * Math.PI * hashId(`${id}:${seq}:hat`)) / 2 ** 32;
}

export interface ZombieHelmetSpecInput {
    start: Point;
    center: Point;
    dirAngle: number;
    colliders: readonly ColliderShape[];
    startRot?: number;
    worldSize?: number;
}

export interface ZombieHelmetSpec {
    start: Point;
    touch: Point;
    land: Point;
    startRot: number;
    dirAngle: number;
}

export interface ZombieHelmetPose {
    x: number;
    y: number;
    rotation: number;
    scale: number;
    depth: number;
}

const DEFAULT_BORDER_SHAPES = borderWallShapes(WORLD_SIZE);

function borderShapesFor(worldSize: number): readonly ColliderShape[] {
    return worldSize === WORLD_SIZE ? DEFAULT_BORDER_SHAPES : borderWallShapes(worldSize);
}

// Все проверочные фигуры: укрытия + периметр borderWallShapes ровно один раз.
export function zombieHelmetCheckShapes(
    colliders: readonly ColliderShape[],
    worldSize: number = WORLD_SIZE
): ColliderShape[] {
    const nonBorder = colliders.filter((s) => !s.id.startsWith('border'));
    return [...nonBorder, ...borderShapesFor(worldSize)];
}

// Независимый предикат свободной земли под каску (круг r = 27 + отступ от периметра).
export function isZombieHelmetPointClear(p: Point, all: readonly ColliderShape[], size: number = WORLD_SIZE): boolean {
    const r = ZOMBIE_HELMET_CLEAR_RADIUS;
    if (!(p.x >= r && p.y >= r && p.x <= size - r && p.y <= size - r)) return false;
    return all.every((s) => {
        const x = p.x - s.x;
        const y = p.y - s.y;
        if (s.kind === 'circle') return Math.hypot(x, y) >= r + s.r - 1e-6;
        const c = Math.cos(s.angle);
        const b = Math.sin(s.angle);
        const dx = Math.max(0, Math.abs(c * x + b * y) - s.halfW);
        const dy = Math.max(0, Math.abs(-b * x + c * y) - s.halfH);
        return dx * dx + dy * dy >= (r - 1e-6) ** 2;
    });
}

export function isZombieHelmetLandingClear(
    p: Point,
    colliders: readonly ColliderShape[],
    worldSize: number = WORLD_SIZE
): boolean {
    return isZombieHelmetPointClear(p, zombieHelmetCheckShapes(colliders, worldSize), worldSize);
}

const HELMET_FAN_RADII = [165, 145, 185, 125, 105, 85, 65, 45, 30, 0] as const;
const HELMET_FAN_OFFSETS_DEG = [
    0, 15, -15, 30, -30, 45, -45, 60, -60, 75, -75, 90, -90, 105, -105, 120, -120, 135, -135, 150, -150, 165, -165, 180
] as const;

function isHelmetSlideSegmentClear(a: Point, b: Point, all: readonly ColliderShape[]): boolean {
    const pad = ZOMBIE_HELMET_CLEAR_RADIUS - 1e-5;
    return all.every((s) => segmentShapeT(s, a.x, a.y, b.x, b.y, pad) === null);
}

function isRouteClearInShapes(
    route: { land: Point; touch: Point },
    all: readonly ColliderShape[],
    size: number
): boolean {
    return (
        isZombieHelmetPointClear(route.land, all, size) &&
        isZombieHelmetPointClear(route.touch, all, size) &&
        isHelmetSlideSegmentClear(route.touch, route.land, all)
    );
}

// Маршрут посадки в полёте/скольжении: единый критерий для отбора веера и для перепроверки в ZombieView.
export function isZombieHelmetRouteClear(
    route: { land: Point; touch: Point },
    colliders: readonly ColliderShape[],
    worldSize: number = WORLD_SIZE
): boolean {
    return isRouteClearInShapes(route, zombieHelmetCheckShapes(colliders, worldSize), worldSize);
}

export function computeZombieHelmetSpec(input: ZombieHelmetSpecInput): ZombieHelmetSpec | null {
    const worldSize = input.worldSize ?? WORLD_SIZE;
    const r = ZOMBIE_HELMET_CLEAR_RADIUS;
    const center = input.center;
    const startRot = input.startRot ?? 0;
    const all = zombieHelmetCheckShapes(input.colliders, worldSize);
    const fallbacks: Array<{ point: Point; dist: number }> = [];
    const makeVerifiedSpec = (land: Point, touch: Point): ZombieHelmetSpec | null => {
        const spec: ZombieHelmetSpec = {
            start: { x: input.start.x, y: input.start.y },
            touch: { x: touch.x, y: touch.y },
            land: { x: land.x, y: land.y },
            startRot,
            dirAngle: input.dirAngle
        };
        return isRouteClearInShapes(spec, all, worldSize) ? spec : null;
    };

    for (const rad of HELMET_FAN_RADII) {
        for (const offDeg of HELMET_FAN_OFFSETS_DEG) {
            const a = input.dirAngle + (offDeg * Math.PI) / 180;
            const dx = Math.cos(a);
            const dy = Math.sin(a);
            const raw = { x: center.x + rad * dx, y: center.y + rad * dy };
            const candidates: Point[] = [resolveCircle(raw.x, raw.y, r, all, worldSize)];

            // Если сырой луч ушёл за периметр — дополнительно пробуем отражённое от стены направление.
            const perim = resolveCircle(raw.x, raw.y, r, [], worldSize);
            const pnx = perim.x - raw.x;
            const pny = perim.y - raw.y;
            const plen = Math.hypot(pnx, pny);
            if (plen > 1e-6) {
                const nx = pnx / plen;
                const ny = pny / plen;
                const dot = dx * nx + dy * ny;
                const rx = dx - 2 * dot * nx;
                const ry = dy - 2 * dot * ny;
                const reflected = { x: center.x + rad * rx, y: center.y + rad * ry };
                candidates.push(resolveCircle(reflected.x, reflected.y, r, all, worldSize));
            }

            for (const p of candidates) {
                const dist = Math.hypot(p.x - center.x, p.y - center.y);
                if (dist > ZOMBIE_HELMET_LAND_MAX_DIST + 1e-6) continue;
                if (!isZombieHelmetPointClear(p, all, worldSize)) continue;
                // В fallback попадают только точки, проходящие и нулевой сегмент в едином предикате маршрута.
                if (isHelmetSlideSegmentClear(p, p, all)) fallbacks.push({ point: p, dist });
                const touch = { x: center.x + 0.8 * (p.x - center.x), y: center.y + 0.8 * (p.y - center.y) };
                const spec = makeVerifiedSpec(p, touch);
                if (spec !== null) return spec;
            }
        }
    }

    // Резерв без доскальзывания (touch = land): ближайшая точка, которая сама проходит тот же маршрут-предикат.
    if (fallbacks.length > 0) {
        let best = fallbacks[0];
        for (let i = 1; i < fallbacks.length; i++) {
            if (fallbacks[i].dist < best.dist - 1e-9) best = fallbacks[i];
        }
        return makeVerifiedSpec(best.point, best.point);
    }
    return null;
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

const FINAL_HELMET_ROTATION_OFFSET = 2 * Math.PI + 0.8;

export function computeZombieHelmetPose(spec: ZombieHelmetSpec, ageMs: number): ZombieHelmetPose {
    if (!Number.isFinite(ageMs) || ageMs >= ZOMBIE_HELMET_TOTAL_MS) {
        return {
            x: spec.land.x,
            y: spec.land.y,
            rotation: spec.startRot + FINAL_HELMET_ROTATION_OFFSET,
            scale: ZOMBIE_HELMET_SPEC.groundScale,
            depth: DEPTHS.zombieHelmet
        };
    }
    if (ageMs < ZOMBIE_HELMET_FLY_MS) {
        const t = clamp01(ageMs / ZOMBIE_HELMET_FLY_MS);
        const e = 1 - (1 - t) * (1 - t);
        return {
            x: lerp(spec.start.x, spec.touch.x, e),
            y: lerp(spec.start.y, spec.touch.y, e),
            rotation: spec.startRot + 2 * Math.PI * t,
            scale: ZOMBIE_HELMET_SPEC.groundScale * (1 + 0.45 * Math.sin(Math.PI * t)),
            depth: DEPTHS.fxDebris
        };
    }
    const u = clamp01((ageMs - ZOMBIE_HELMET_FLY_MS) / ZOMBIE_HELMET_SLIDE_MS);
    const e = 1 - (1 - u) * (1 - u);
    return {
        x: lerp(spec.touch.x, spec.land.x, e),
        y: lerp(spec.touch.y, spec.land.y, e),
        rotation: spec.startRot + 2 * Math.PI + 0.8 * e,
        scale: ZOMBIE_HELMET_SPEC.groundScale * (1 + 0.14 * (1 - u) * Math.abs(Math.sin(2 * Math.PI * u))),
        depth: DEPTHS.fxDebris
    };
}

// Точка рождения летящей каски: последняя видимая голова + R(head.rotation)(3.325, 0.095), иначе центр тела.
export function computeZombieHelmetStart(
    headPose: { x: number; y: number; rotation: number } | null,
    bodyCenter: Point
): Point {
    if (!headPose) return { x: bodyCenter.x, y: bodyCenter.y };
    return placeLocalOnBody(
        headPose.x,
        headPose.y,
        headPose.rotation,
        ZOMBIE_HELMET_HEAD_OFFSET.x,
        ZOMBIE_HELMET_HEAD_OFFSET.y
    );
}
