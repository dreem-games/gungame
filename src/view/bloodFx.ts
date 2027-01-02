import type Phaser from 'phaser';

import { BOSS_ID, WORLD_SIZE, isZombieId } from '../../shared/constants.ts';
import { castRay, resolveCircle } from '../../shared/geometry.ts';
import type { ColliderShape } from '../../shared/geometry.ts';
import type { GameEvent } from '../../shared/protocol.ts';
import { mulberry32 } from '../../shared/rng.ts';
import { isBloodEnabled } from '../core/bloodSetting.ts';

import { DEPTHS } from './depths.ts';
import { hashId } from './fxMath.ts';
import { ensureObjectsMipTexture } from './objectView.ts';
import { ZB_ARM_LOWER_LAYER, ZB_ARM_UPPER_LAYER, ZB_HEAD_LAYER } from './zombieBossArt.ts';

export const BLOOD_POOL_FRAMES = ['blood_pool_1', 'blood_pool_2'] as const;
export const BLOOD_DROP_FRAMES = ['blood_drop_1', 'blood_drop_2'] as const;
export const BLOOD_PIERCE_PLAYER_FRAME = 'blood_pierce_player';
export const BLOOD_PIERCE_ZOMBIE_FRAME = 'blood_pierce_zombie';

// "Dripping blood" health threshold: strictly below 10% (hero hp in snapshots is 0..100 percent).
export const BLOOD_DRIP_HP_THRESHOLD = 10;
export const BLOOD_DRIP_INTERVAL_MS = 420;
export const BLOOD_DRIP_TTL_MS = 8_000;
export const BLOOD_DRIP_FADE_MS = 2_000;
export const BLOOD_DRIP_WIDTH_MIN = 24;
export const BLOOD_DRIP_WIDTH_MAX = 34;
export const BLOOD_DRIP_JITTER_PX = 8;

export const BLOOD_POOL_WIDTH_MIN = 120;
export const BLOOD_POOL_WIDTH_MAX = 148;
export const BLOOD_POOL_FADE_IN_MS = 150;
export const BLOOD_POOL_FADE_OUT_MS = 1_200;
export const BLOOD_POOL_ALPHA = 0.96;

export const BLOOD_PIERCE_WIDTH = 190;
export const BLOOD_PIERCE_TTL_MS = 650;
export const BLOOD_PIERCE_ALPHA = 0.96;
// Narrow spray tip on the left of the frame (≈8% width): this origin places the piercing point at the wound and the fan along bullet travel.
export const BLOOD_PIERCE_ORIGIN_X = 0.08;

// Persistent bullet-exit stain: remains on the ground after the short spray disappears (650 ms).
export const BLOOD_PIERCE_REACH_PX = 520;
export const BLOOD_STAIN_TTL_MS = 30_000;
export const BLOOD_STAIN_FADE_MS = 4_000;
export const BLOOD_STAIN_DETACH_FADE_MS = 400;
export const BLOOD_STAIN_RING_SIZE = 256;

const BLOOD_DRIP_POOL_SIZE = 96;
const BLOOD_PIERCE_POOL_SIZE = 32;
const MAX_PIERCE_SPAWNS_PER_CALL = 8;
const MAX_STAIN_EVENTS_PER_CALL = 12;
const MAX_POOL_GROW = 0.12;
const BLOOD_STAIN_FADE_IN_MS = 90;
const BLOOD_GROUND_START_PX = 32;
const BLOOD_GROUND_FAN_WIDTH = 230;
const BLOOD_ON_OBJECT_LEN = 116;
const BLOOD_DROP_FRACS = [0.22, 0.38, 0.55, 0.74, 0.93] as const;

// Zombie boss blood death explosion (explosion kind:'blood'): separate rings using level1 blood frames and boss part textures.
export const BOSS_BLOOD_POOL_COUNT = 18;
export const BOSS_BLOOD_SPRAY_COUNT = 24;
export const BOSS_BLOOD_DROPLET_COUNT = 48;
export const BOSS_BLOOD_SCATTER_RADIUS = 210;
export const BOSS_BLOOD_CENTER_POOL_WIDTH = 260;
export const BOSS_BLOOD_POOL_WIDTH_MIN = 120;
export const BOSS_BLOOD_POOL_WIDTH_MAX = 165;
export const BOSS_BLOOD_POOL_TTL_MS = 18_000;
export const BOSS_BLOOD_POOL_FADE_MS = 3_000;
export const BOSS_BLOOD_POOL_ALPHA = 0.95;
export const BOSS_BLOOD_SPRAY_WIDTH_MIN = 220;
export const BOSS_BLOOD_SPRAY_WIDTH_MAX = 360;
export const BOSS_BLOOD_SPRAY_TTL_MS = 750;
export const BOSS_BLOOD_SPRAY_ALPHA = 0.96;
export const BOSS_BLOOD_SPRAY_SPEED = 620;
export const BOSS_BLOOD_SPRAY_DRAG = 4.2;
export const BOSS_BLOOD_DROP_WIDTH_MIN = 16;
export const BOSS_BLOOD_DROP_WIDTH_MAX = 30;
export const BOSS_BLOOD_DROP_SPEED_MIN = 260;
export const BOSS_BLOOD_DROP_SPEED_MAX = 980;
export const BOSS_BLOOD_DROP_DRAG = 5.5;
export const BOSS_BLOOD_DROP_TTL_MS = 9_000;
export const BOSS_BLOOD_DROP_FADE_RATIO = 0.3;
export const BOSS_BLOOD_DROP_MIN_WIDTH_FACTOR = 0.75;

// Drops and pools from bullets hitting the zombie boss (impact with damage on BOSS_ID): separate rings and ground TTL.
export const BOSS_HIT_DROP_RING_SIZE = 192;
export const BOSS_HIT_POOL_RING_SIZE = 64;
export const BOSS_HIT_DROP_TTL_MS = 10_000;
export const BOSS_HIT_DROP_FADE_MS = 2_000;
export const BOSS_HIT_POOL_TTL_MS = 12_000;
export const BOSS_HIT_POOL_FADE_MS = 2_500;
export const BOSS_HIT_DROP_ALPHA = 0.95;
export const BOSS_HIT_POOL_ALPHA = 0.92;
export const MAX_BOSS_HIT_DROPS_PER_CALL = 32;
export const MAX_BOSS_HIT_POOLS_PER_CALL = 8;

// Detached zombie boss parts (head and two arms): fly in 3 directions and lie for 28 s, each in its own pool.
export const BOSS_GORE_LIMB_TTL_MS = 28_000;
export const BOSS_GORE_LIMB_FADE_MS = 3_000;
export const BOSS_GORE_LIMB_RING_SIZE = 12;
// Shared ground scale of detached zombie boss parts: same parts as the boss but smaller (flight peak ×1.4 = 0.98 < 1).
export const BOSS_GORE_LIMB_SCALE = 0.7;
export const LIMB_LAND_RADIUS_PX = 36;
export const LIMB_LAND_MIN_SEP_PX = 180;

export const BOSS_BLOOD_POOL_RING_SIZE = 36;
export const BOSS_BLOOD_SPRAY_RING_SIZE = 64;
const BOSS_BLOOD_DROP_RING_SIZE = 64;
const GOLDEN_ANGLE_RAD = Math.PI * (3 - Math.sqrt(5));

export interface BossBloodPoolSpec {
    dx: number;
    dy: number;
    width: number;
    rotation: number;
    frame: (typeof BLOOD_POOL_FRAMES)[number];
}

export interface BossBloodSpraySpec {
    angle: number;
    width: number;
    frame: typeof BLOOD_PIERCE_ZOMBIE_FRAME | typeof BLOOD_PIERCE_PLAYER_FRAME;
    v0: number;
}

export interface BossBloodDropSpec {
    angle: number;
    v0: number;
    width: number;
    frame: (typeof BLOOD_DROP_FRAMES)[number];
}

export interface BossBloodBurstSpec {
    pools: BossBloodPoolSpec[];
    sprays: BossBloodSpraySpec[];
    droplets: BossBloodDropSpec[];
}

interface BossPoolSlot {
    img: Phaser.GameObjects.Image;
    bornAtMs: number;
    active: boolean;
}

export interface BossHitBloodDropSpec {
    angle: number;
    v0: number;
    width: number;
    frame: (typeof BLOOD_DROP_FRAMES)[number];
}

export interface BossHitBloodSpec {
    drops: BossHitBloodDropSpec[];
    pool: { width: number; rotation: number; frame: (typeof BLOOD_POOL_FRAMES)[number] } | null;
}

export interface BossDeathLimbSpec {
    part: 'head' | 'armL' | 'armR';
    textureKey: string;
    startX: number;
    startY: number;
    landX: number;
    landY: number;
    startRot: number;
    landRot: number;
    spinRad: number;
    flightMs: number;
    groundScale: number;
    poolWidth: number;
    poolRotation: number;
    poolFrame: (typeof BLOOD_POOL_FRAMES)[number];
}

interface BossLimbSlot {
    img: Phaser.GameObjects.Image;
    poolImg: Phaser.GameObjects.Image;
    spec: BossDeathLimbSpec | null;
    bornAtMs: number;
    active: boolean;
    wasLanded: boolean;
}

interface BossDropSlot {
    img: Phaser.GameObjects.Image;
    bornAtMs: number;
    baseWidth: number;
    originX: number;
    originY: number;
    dirX: number;
    dirY: number;
    v0: number;
    active: boolean;
}

// Pure deterministic blood burst specification: identical (x, y) produce bit-for-bit identical results.
export function computeBossBloodBurst(x: number, y: number): BossBloodBurstSpec {
    const rng = mulberry32(hashId(`boss-blood:${Math.round(x)}:${Math.round(y)}`));
    const pools: BossBloodPoolSpec[] = [];
    const sprays: BossBloodSpraySpec[] = [];
    const droplets: BossBloodDropSpec[] = [];

    for (let i = 0; i < BOSS_BLOOD_POOL_COUNT; i++) {
        const a = i * GOLDEN_ANGLE_RAD + (rng() - 0.5) * 0.45;
        const dist = Math.sqrt(rng()) * BOSS_BLOOD_SCATTER_RADIUS;
        pools.push({
            dx: Math.cos(a) * dist,
            dy: Math.sin(a) * dist,
            width: BOSS_BLOOD_POOL_WIDTH_MIN + rng() * (BOSS_BLOOD_POOL_WIDTH_MAX - BOSS_BLOOD_POOL_WIDTH_MIN),
            rotation: rng() * Math.PI * 2,
            frame: BLOOD_POOL_FRAMES[rng() < 0.5 ? 0 : 1]
        });
    }

    for (let i = 0; i < BOSS_BLOOD_SPRAY_COUNT; i++) {
        sprays.push({
            angle: (i / BOSS_BLOOD_SPRAY_COUNT) * Math.PI * 2 + (rng() - 0.5) * 0.24,
            width: BOSS_BLOOD_SPRAY_WIDTH_MIN + rng() * (BOSS_BLOOD_SPRAY_WIDTH_MAX - BOSS_BLOOD_SPRAY_WIDTH_MIN),
            frame: rng() < 0.65 ? BLOOD_PIERCE_ZOMBIE_FRAME : BLOOD_PIERCE_PLAYER_FRAME,
            v0: BOSS_BLOOD_SPRAY_SPEED * (0.85 + rng() * 0.3)
        });
    }

    for (let i = 0; i < BOSS_BLOOD_DROPLET_COUNT; i++) {
        droplets.push({
            angle: rng() * Math.PI * 2,
            v0: BOSS_BLOOD_DROP_SPEED_MIN + rng() * (BOSS_BLOOD_DROP_SPEED_MAX - BOSS_BLOOD_DROP_SPEED_MIN),
            width: BOSS_BLOOD_DROP_WIDTH_MIN + rng() * (BOSS_BLOOD_DROP_WIDTH_MAX - BOSS_BLOOD_DROP_WIDTH_MIN),
            frame: BLOOD_DROP_FRAMES[rng() < 0.5 ? 0 : 1]
        });
    }

    return { pools, sprays, droplets };
}

// Droplet drag with resistance k: r(t) = (v0/k)*(1 - e^(-k*t)), a closed form in age without accumulated error.
export function bossBloodDropletTravel(v0: number, ageMs: number, drag = BOSS_BLOOD_DROP_DRAG): number {
    const tSec = Math.max(0, Number.isFinite(ageMs) ? ageMs : 0) / 1000;
    return (v0 / drag) * (1 - Math.exp(-drag * tSec));
}

// Drops from actual bullet damage to the zombie boss: SMG/shotgun leave one small drop without a pool, rifle leaves more and a pool.
export function planBossHitBlood(damage: number, x: number, y: number, salt = 0): BossHitBloodSpec {
    const safeDamage = Number.isFinite(damage) ? damage : 1;
    const safeX = Number.isFinite(x) ? x : 0;
    const safeY = Number.isFinite(y) ? y : 0;
    const rng = mulberry32(
        hashId(`boss-hit:${Math.round(safeX * 10)}:${Math.round(safeY * 10)}:${Math.round(safeDamage * 10)}:${salt}`)
    );
    const d = Math.max(1, Math.min(200, safeDamage));
    const count = Math.max(1, Math.min(10, Math.round(d / 14)));
    const width = 14 + Math.min(26, d * 0.2);
    const drops: BossHitBloodDropSpec[] = [];
    for (let i = 0; i < count; i++) {
        drops.push({
            angle: (i / count) * Math.PI * 2 + (rng() - 0.5) * 0.8,
            v0: (80 + Math.min(200, d * 1.5)) * (0.8 + rng() * 0.4),
            width,
            frame: BLOOD_DROP_FRAMES[rng() < 0.5 ? 0 : 1]
        });
    }
    const pool =
        d < 30
            ? null
            : {
                  width: Math.min(110, 24 + d * 0.55),
                  rotation: rng() * Math.PI * 2,
                  frame: BLOOD_POOL_FRAMES[rng() < 0.5 ? 0 : 1]
              };
    return { drops, pool };
}

// Three detached zombie boss parts: seed excludes angle → distances/deltas are identical at any rotation (rotation invariant).
export function computeBossDeathLimbs(x: number, y: number, angle = 0): BossDeathLimbSpec[] {
    const safeAngle = Number.isFinite(angle) ? angle : 0;
    const safeX = Number.isFinite(x) ? x : 0;
    const safeY = Number.isFinite(y) ? y : 0;
    const rng = mulberry32(hashId(`boss-gore-limbs:${Math.round(safeX * 10)}:${Math.round(safeY * 10)}`));
    const descriptors = [
        {
            part: 'head',
            textureKey: ZB_HEAD_LAYER.textureKey,
            lx: 20,
            ly: 0,
            dirAngle: safeAngle + (rng() - 0.5) * 0.5,
            poolMin: 155,
            poolSpan: 20
        },
        {
            part: 'armL',
            textureKey: ZB_ARM_UPPER_LAYER.textureKey,
            lx: -10,
            ly: -95,
            dirAngle: safeAngle - (2.1 + (rng() - 0.5) * 0.4),
            poolMin: 285,
            poolSpan: 30
        },
        {
            part: 'armR',
            textureKey: ZB_ARM_LOWER_LAYER.textureKey,
            lx: -10,
            ly: 95,
            dirAngle: safeAngle + (2.1 + (rng() - 0.5) * 0.4),
            poolMin: 285,
            poolSpan: 30
        }
    ] as const;
    const cA = Math.cos(safeAngle);
    const sA = Math.sin(safeAngle);
    return descriptors.map((p) => {
        const landDist = 240 + rng() * 70;
        const landRot = p.dirAngle + (rng() - 0.5) * 1.2;
        const spinRad = (rng() < 0.5 ? -1 : 1) * (14 + rng() * 8);
        const flightMs = 620 + rng() * 180;
        const poolWidth = p.poolMin + rng() * p.poolSpan;
        const poolRotation = rng() * Math.PI * 2;
        const poolFrame = BLOOD_POOL_FRAMES[rng() < 0.5 ? 0 : 1];
        return {
            part: p.part,
            textureKey: p.textureKey,
            startX: safeX + p.lx * cA - p.ly * sA,
            startY: safeY + p.lx * sA + p.ly * cA,
            landX: safeX + Math.cos(p.dirAngle) * landDist,
            landY: safeY + Math.sin(p.dirAngle) * landDist,
            startRot: safeAngle,
            landRot,
            spinRad,
            flightMs,
            groundScale: BOSS_GORE_LIMB_SCALE,
            poolWidth,
            poolRotation,
            poolFrame
        };
    });
}

// Land parts on open ground: resolveCircle moves points out of the arena perimeter and cover OBBs (not under their sprites),
// separating parts clustered against walls; computeBossDeathLimbPose renders flight from original start to new land.
export function clampBossDeathLimbsToGround(
    limbs: readonly BossDeathLimbSpec[],
    colliders: readonly ColliderShape[],
    worldSize: number = WORLD_SIZE
): BossDeathLimbSpec[] {
    const out = limbs.map((limb) => {
        const p = resolveCircle(limb.landX, limb.landY, LIMB_LAND_RADIUS_PX, colliders, worldSize);
        return { ...limb, landX: p.x, landY: p.y };
    });
    for (let pass = 0; pass < 2; pass++) {
        for (let i = 0; i < out.length; i++) {
            for (let j = i + 1; j < out.length; j++) {
                const a = out[i];
                const b = out[j];
                const dx = b.landX - a.landX;
                const dy = b.landY - a.landY;
                const d = Math.hypot(dx, dy);
                if (d >= LIMB_LAND_MIN_SEP_PX) continue;
                const ux = d > 1e-6 ? dx / d : Math.cos(j * GOLDEN_ANGLE_RAD);
                const uy = d > 1e-6 ? dy / d : Math.sin(j * GOLDEN_ANGLE_RAD);
                const push = (LIMB_LAND_MIN_SEP_PX - d) * 0.5 + 1;
                const pa = resolveCircle(
                    a.landX - ux * push,
                    a.landY - uy * push,
                    LIMB_LAND_RADIUS_PX,
                    colliders,
                    worldSize
                );
                const pb = resolveCircle(
                    b.landX + ux * push,
                    b.landY + uy * push,
                    LIMB_LAND_RADIUS_PX,
                    colliders,
                    worldSize
                );
                a.landX = pa.x;
                a.landY = pa.y;
                b.landX = pb.x;
                b.landY = pb.y;
            }
        }
    }
    // Additional refinements from the previous result ensure convergence in tight corners of multiple OBBs.
    for (const limb of out) {
        for (let pass = 0; pass < 2; pass++) {
            const p = resolveCircle(limb.landX, limb.landY, LIMB_LAND_RADIUS_PX, colliders, worldSize);
            limb.landX = p.x;
            limb.landY = p.y;
        }
    }
    return out;
}

// Part pose in flight (parabolic spinRad*t*(1-t) tumble and scale lift) and strictly stationary ground position.
export function computeBossDeathLimbPose(
    spec: BossDeathLimbSpec,
    ageMs: number
): { x: number; y: number; rotation: number; scale: number; landed: boolean } {
    if (Number.isFinite(ageMs) && ageMs >= spec.flightMs) {
        return { x: spec.landX, y: spec.landY, rotation: spec.landRot, scale: spec.groundScale, landed: true };
    }
    const age = Math.max(0, Number.isFinite(ageMs) ? ageMs : 0);
    const t = Math.min(1, Math.max(0, age / spec.flightMs));
    const ease = 1 - (1 - t) * (1 - t);
    return {
        x: spec.startX + (spec.landX - spec.startX) * ease,
        y: spec.startY + (spec.landY - spec.startY) * ease,
        rotation: spec.startRot + (spec.landRot - spec.startRot) * t + spec.spinRad * t * (1 - t),
        scale: spec.groundScale * (1 + 0.4 * Math.sin(Math.PI * t)),
        landed: t >= 1
    };
}

export interface BloodEntityState {
    id: string;
    x: number;
    y: number;
    isDead: boolean;
    hp: number;
    teleportSeq: number;
}

interface PoolEntry {
    img: Phaser.GameObjects.Image;
    bornAtMs: number;
    fadingAtMs: number | null;
}

interface FxSlot {
    img: Phaser.GameObjects.Image;
    bornAtMs: number;
    ttlMs: number;
    active: boolean;
}

export interface BloodStainSpec {
    frame: string;
    x: number;
    y: number;
    rotation: number;
    width: number;
    originX: number;
    depth: number;
    alpha: number;
    // null means a stain on the ground in world coordinates; otherwise the id of the object whose render view carries it.
    objectId: string | null;
    // Stain coordinates local to the object (for objectId !== null): translate and rotate with the box.
    lx: number;
    ly: number;
    lrot: number;
}

interface StainSlot {
    img: Phaser.GameObjects.Image;
    bornAtMs: number;
    ttlMs: number;
    active: boolean;
    baseAlpha: number;
    objectId: string | null;
    lx: number;
    ly: number;
    lrot: number;
    detachedAtMs: number | null;
}

function hashUnit(seed: string): number {
    return ((hashId(seed) % 2001) - 1000) / 1000;
}

function hashFrac(seed: string): number {
    return (hashId(seed) % 1000) / 1000;
}

function clamp(v: number, lo: number, hi: number): number {
    return Math.max(lo, Math.min(hi, v));
}

// Length of ray (px, py) + t * (dx, dy) inside local box [-hw, hw] × [-hh, hh], from a point inside to the exit.
function rayBoxExitDist(px: number, py: number, dx: number, dy: number, hw: number, hh: number): number {
    let t = Infinity;
    if (Math.abs(dx) > 1e-12) t = Math.min(t, dx > 0 ? (hw - px) / dx : (-hw - px) / dx);
    if (Math.abs(dy) > 1e-12) t = Math.min(t, dy > 0 ? (hh - py) / dy : (-hh - py) / dy);
    return Number.isFinite(t) ? Math.max(0, t) : 0;
}

function rayBoxEnterT(px: number, py: number, dx: number, dy: number, hw: number, hh: number): number | null {
    let t0 = 0;
    let t1 = Infinity;
    for (const [p, d, h] of [
        [px, dx, hw],
        [py, dy, hh]
    ] as const) {
        if (Math.abs(d) < 1e-12) {
            if (Math.abs(p) > h) return null;
            continue;
        }
        const ta = (-h - p) / d;
        const tb = (h - p) / d;
        t0 = Math.max(t0, Math.min(ta, tb));
        t1 = Math.min(t1, Math.max(ta, tb));
    }
    return t0 <= t1 ? t0 : null;
}

/**
 * Layout of a persistent piercing exit stain (pure function without Phaser):
 * 1) on ground along the bullet path: spray fan, pool and cone of drops; if cover is ahead, clip the stain before it
 *    and leave a pool at the foot of the box;
 * 2) on durable kind === 'box' cover (box/bunker/bench, not perimeter; thinWall is already excluded from scheduler input,
 *    while barrels/tanks explode from rifle+ bullets) within spray range: fan along bullet travel inside the OBB and drops
 *    in object-local coordinates, so stains move and disappear with the box rather than floating in the air.
 */
export function planPierceBloodStains(
    x: number,
    y: number,
    angle: number,
    targetId: string,
    colliders: readonly ColliderShape[],
    seed = ''
): BloodStainSpec[] {
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(angle)) return [];
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);
    const ray = castRay(x, y, ux, uy, BLOOD_PIERCE_REACH_PX, colliders);
    const obstacle = ray.hit;
    const attachId =
        obstacle !== null && obstacle.kind === 'box' && !obstacle.id.startsWith('border-') ? obstacle.id : null;
    const clearDist = obstacle ? ray.dist : BLOOD_PIERCE_REACH_PX;
    const groundLimit = Math.max(0, clearDist - (obstacle ? 10 : 0));
    const pierceFrame = bloodPierceFrameForTarget(targetId);
    const poolFrame = BLOOD_POOL_FRAMES[hashId(`${seed}:pool`) & 1];
    const specs: BloodStainSpec[] = [];
    const pushGround = (
        frame: string,
        px: number,
        py: number,
        rotation: number,
        width: number,
        originX: number,
        alpha: number
    ): void => {
        specs.push({
            frame,
            x: px,
            y: py,
            rotation,
            width,
            originX,
            depth: DEPTHS.bloodSplatter,
            alpha,
            objectId: null,
            lx: 0,
            ly: 0,
            lrot: 0
        });
    };

    // Sprite width = fanW; at originX = 0.08 the position is offset by 0.08*fanW from the narrow tip,
    // so the fan spans exactly [GROUND_START, GROUND_START + fanW] and does not exceed groundLimit.
    if (groundLimit - BLOOD_GROUND_START_PX >= 80) {
        const fanW = Math.min(BLOOD_GROUND_FAN_WIDTH, groundLimit - BLOOD_GROUND_START_PX);
        const dFan = BLOOD_GROUND_START_PX + BLOOD_PIERCE_ORIGIN_X * fanW;
        pushGround(pierceFrame, x + ux * dFan, y + uy * dFan, angle, fanW, BLOOD_PIERCE_ORIGIN_X, 0.88);
    }

    if (obstacle === null) {
        const poolW = 88;
        const dPool = 136;
        const lat = hashUnit(`${seed}:plat`) * 12;
        pushGround(
            poolFrame,
            x + ux * dPool - uy * lat,
            y + uy * dPool + ux * lat,
            angle + hashUnit(`${seed}:prot`) * 0.35,
            poolW,
            0.5,
            0.94
        );
    } else if (groundLimit >= 56) {
        // Pool at the foot: far edge extends only 3 px under the box sprite (ground depth is below the box).
        const poolW = Math.min(76, clearDist - 24);
        const dPool = clearDist - 0.5 * poolW + 3;
        pushGround(
            poolFrame,
            x + ux * dPool,
            y + uy * dPool,
            angle + hashUnit(`${seed}:bprot`) * 0.3,
            poolW,
            0.5,
            0.94
        );
    }

    if (groundLimit >= 56) {
        for (let k = 0; k < BLOOD_DROP_FRACS.length; k++) {
            const d = BLOOD_GROUND_START_PX + BLOOD_DROP_FRACS[k] * (groundLimit - BLOOD_GROUND_START_PX);
            if (d > groundLimit - 5) continue;
            const lat = hashUnit(`${seed}:dlat${k}`) * d * 0.22;
            const px = x + ux * d - uy * lat;
            const py = y + uy * d + ux * lat;
            const distToDrop = Math.hypot(px - x, py - y);
            const los = castRay(x, y, px - x, py - y, distToDrop, colliders);
            if (los.hit !== null && los.dist < distToDrop - 6) continue;
            const w = 32 + hashFrac(`${seed}:dw${k}`) * 20;
            pushGround(
                BLOOD_DROP_FRAMES[hashId(`${seed}:df${k}`) & 1],
                px,
                py,
                angle + hashUnit(`${seed}:drot${k}`) * 1.4,
                w,
                0.5,
                0.92
            );
        }
    }

    if (obstacle !== null && attachId !== null) {
        const a = obstacle.angle;
        const cA = Math.cos(a);
        const sA = Math.sin(a);
        const hw = obstacle.halfW;
        const hh = obstacle.halfH;
        const dx0 = x - obstacle.x;
        const dy0 = y - obstacle.y;
        const oxL = dx0 * cA + dy0 * sA;
        const oyL = -dx0 * sA + dy0 * cA;
        const dxL = ux * cA + uy * sA;
        const dyL = -ux * sA + uy * cA;
        const tEnter = rayBoxEnterT(oxL, oyL, dxL, dyL, hw, hh);
        if (tEnter !== null) {
            const exL = oxL + dxL * tEnter;
            const eyL = oyL + dyL * tEnter;
            const chord = rayBoxExitDist(exL, eyL, dxL, dyL, hw, hh);
            if (chord >= 24) {
                const padLx = Math.max(1, hw - 4);
                const padLy = Math.min(20, hh * 0.4);
                const tipRawX = oxL + dxL * (tEnter + 3);
                const tipRawY = oyL + dyL * (tEnter + 3);
                const tipX = clamp(tipRawX, -padLx, padLx);
                const tipY = clamp(tipRawY, -padLy, padLy);
                const avail = rayBoxExitDist(tipX, tipY, dxL, dyL, hw, hh) - 5;
                const len = Math.min(BLOOD_ON_OBJECT_LEN, avail);
                const pushOnCrate = (
                    frame: string,
                    lxRaw: number,
                    lyRaw: number,
                    rotation: number,
                    width: number,
                    originX: number,
                    localPad: number
                ): void => {
                    const lx = clamp(lxRaw, -Math.max(1, hw - localPad), Math.max(1, hw - localPad));
                    const ly = clamp(lyRaw, -Math.max(1, hh - localPad), Math.max(1, hh - localPad));
                    specs.push({
                        frame,
                        x: obstacle.x + lx * cA - ly * sA,
                        y: obstacle.y + lx * sA + ly * cA,
                        rotation,
                        width,
                        originX,
                        depth: DEPTHS.bloodObject,
                        alpha: 0.95,
                        objectId: attachId,
                        lx,
                        ly,
                        lrot: rotation - a
                    });
                };
                if (len >= 28) {
                    const w = len;
                    pushOnCrate(
                        pierceFrame,
                        tipX + dxL * BLOOD_PIERCE_ORIGIN_X * w,
                        tipY + dyL * BLOOD_PIERCE_ORIGIN_X * w,
                        angle,
                        w,
                        BLOOD_PIERCE_ORIGIN_X,
                        2
                    );
                }
                for (let j = 0; j < 2; j++) {
                    const tj = tEnter + chord * (j === 0 ? 0.45 : 0.7);
                    const perp = (j === 0 ? 1 : -1) * (10 + hashFrac(`${seed}:odp${j}`) * 12);
                    const rot = angle + hashUnit(`${seed}:odr${j}`) * 1.2;
                    pushOnCrate(
                        BLOOD_DROP_FRAMES[hashId(`${seed}:odf${j}`) & 1],
                        oxL + dxL * tj - dyL * perp,
                        oyL + dyL * tj + dxL * perp,
                        rot,
                        18 + hashFrac(`${seed}:odw${j}`) * 10,
                        0.5,
                        Math.min(8, hw * 0.35, hh * 0.35)
                    );
                }
            }
        }
    }

    return specs;
}

// Pure helpers: drip threshold, deterministic pool variant (by id and wave/life), and spray frame (left player / right zombie).
export function shouldDripBlood(isDead: boolean, hp: number): boolean {
    return !isDead && Number.isFinite(hp) && hp > 0 && hp < BLOOD_DRIP_HP_THRESHOLD;
}

export function bloodPoolFrameFor(id: string, teleportSeq: number): string {
    return BLOOD_POOL_FRAMES[hashId(`${id}:${teleportSeq}:blood-pool`) & 1];
}

export function bloodPierceFrameForTarget(targetId: string): string {
    return isZombieId(targetId) ? BLOOD_PIERCE_ZOMBIE_FRAME : BLOOD_PIERCE_PLAYER_FRAME;
}

function setUniformWidth(img: Phaser.GameObjects.Image, width: number): void {
    const fw = img.frame.realWidth;
    img.setScale(fw > 0 ? width / fw : 1);
}

/**
 * Blood from level1 frames (without tint, works in WebGL via level1-objects and Phaser.CANVAS via level1):
 * 1) pools under dead player bodies and zombie corpses (while the body remains, fading after respawn/disappearance);
 * 2) small ground drops under living characters with HP < 10% (leaving a trail while moving);
 * 3) short 650 ms spray above the body at rifle+ penetration (left frame for a player, right for a zombie);
 * 4) persistent ground exit stain along bullet direction (fan, pool and cone of drops) and stains on box/cover
 *    behind the victim (collider ray clips ground before cover), lasting longer than the spray with a TTL and ring limit.
 */
export class BloodFxManager {
    private readonly scene: Phaser.Scene;
    private readonly textureKey: string;
    private readonly pools = new Map<string, PoolEntry>();
    private readonly dropRing: FxSlot[] = [];
    private dropCursor = 0;
    private readonly nextDripAtMs = new Map<string, number>();
    private readonly burstRing: FxSlot[] = [];
    private burstCursor = 0;
    private readonly bossPoolRing: Array<BossPoolSlot | undefined> = [];
    private bossPoolCursor = 0;
    private readonly bossSprayRing: Array<BossDropSlot | undefined> = [];
    private bossSprayCursor = 0;
    private readonly bossDropRing: Array<BossDropSlot | undefined> = [];
    private bossDropCursor = 0;
    private readonly hitDropRing: Array<BossDropSlot | undefined> = [];
    private hitDropCursor = 0;
    private readonly hitPoolRing: Array<BossPoolSlot | undefined> = [];
    private hitPoolCursor = 0;
    private bossHitSerial = 0;
    private readonly limbRing: Array<BossLimbSlot | undefined> = [];
    private limbCursor = 0;
    private readonly stainRing: StainSlot[] = [];
    private stainCursor = 0;
    private destroyed = false;
    private bloodHidden = false;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
        this.textureKey = ensureObjectsMipTexture(scene);
    }

    get poolCount(): number {
        return this.pools.size;
    }

    handleEvents(events: readonly GameEvent[], nowMs: number, colliders: readonly ColliderShape[] = []): void {
        if (this.destroyed || !isBloodEnabled()) return;
        this.handleBossDamageImpacts(events, nowMs);
        let spawned = 0;
        let stainsSpawned = 0;
        let stainColliders: ColliderShape[] | null = null;
        for (const e of events) {
            if (spawned >= MAX_PIERCE_SPAWNS_PER_CALL && stainsSpawned >= MAX_STAIN_EVENTS_PER_CALL) break;
            if (e.type !== 'impact' || e.surface !== 'flesh' || e.pierce !== true) continue;
            if (typeof e.angle !== 'number' || !Number.isFinite(e.angle)) continue;

            if (stainsSpawned < MAX_STAIN_EVENTS_PER_CALL) {
                // Rifle+ pierces and destroys thinWall segments: the blood ray passes through and leaves no stains on them.
                stainColliders ??= colliders.filter((c) => !c.id.startsWith('thinWall-'));
                this.spawnStains(e.x, e.y, e.angle, e.id, nowMs, stainColliders);
                stainsSpawned += 1;
            }
            if (spawned >= MAX_PIERCE_SPAWNS_PER_CALL) continue;

            const index = this.burstCursor;
            this.burstCursor = (this.burstCursor + 1) % BLOOD_PIERCE_POOL_SIZE;
            let slot = this.burstRing[index];
            if (!slot) {
                slot = this.createSlot('bloodPierce', DEPTHS.bloodPierce);
                this.burstRing[index] = slot;
            }
            slot.img.setTexture(this.textureKey, bloodPierceFrameForTarget(e.id));
            slot.bornAtMs = nowMs;
            slot.ttlMs = BLOOD_PIERCE_TTL_MS;
            slot.active = true;
            setUniformWidth(slot.img, BLOOD_PIERCE_WIDTH);
            slot.img
                .setOrigin(BLOOD_PIERCE_ORIGIN_X, 0.5)
                .setPosition(e.x, e.y)
                .setRotation(e.angle)
                .setAlpha(BLOOD_PIERCE_ALPHA)
                .setVisible(true)
                .setActive(true);
            spawned += 1;
        }
    }

    // Drops/pools from bullets hitting the zombie boss: separate pass with its own limits, unaffected by piercing caps.
    // The boss's own strike impact on a player (id BOSS_ID without damage) is excluded; its strike does not make the boss bleed.
    private handleBossDamageImpacts(events: readonly GameEvent[], nowMs: number): void {
        if (!Number.isFinite(nowMs)) return;
        let dropsSpawned = 0;
        let poolsSpawned = 0;
        for (const e of events) {
            if (dropsSpawned >= MAX_BOSS_HIT_DROPS_PER_CALL && poolsSpawned >= MAX_BOSS_HIT_POOLS_PER_CALL) break;
            if (e.type !== 'impact' || e.id !== BOSS_ID || e.surface !== 'flesh' || e.pierce === true) continue;
            if (typeof e.damage !== 'number' || !Number.isFinite(e.damage) || e.damage <= 0) continue;
            const spec = planBossHitBlood(e.damage, e.x, e.y, this.bossHitSerial++);

            for (const d of spec.drops) {
                if (dropsSpawned >= MAX_BOSS_HIT_DROPS_PER_CALL) break;
                const index = this.hitDropCursor;
                this.hitDropCursor = (this.hitDropCursor + 1) % BOSS_HIT_DROP_RING_SIZE;
                let slot = this.hitDropRing[index];
                if (!slot) {
                    slot = {
                        img: this.scene.add
                            .image(0, 0, this.textureKey, BLOOD_DROP_FRAMES[0])
                            .setOrigin(0.5, 0.5)
                            .setDepth(DEPTHS.bloodSplatter)
                            .setVisible(false)
                            .setActive(false)
                            .setName('bossHitDrop'),
                        bornAtMs: 0,
                        baseWidth: d.width,
                        originX: 0,
                        originY: 0,
                        dirX: 1,
                        dirY: 0,
                        v0: 0,
                        active: false
                    };
                    this.hitDropRing[index] = slot;
                }
                slot.bornAtMs = nowMs;
                slot.baseWidth = d.width;
                slot.originX = e.x;
                slot.originY = e.y;
                slot.dirX = Math.cos(d.angle);
                slot.dirY = Math.sin(d.angle);
                slot.v0 = d.v0;
                slot.active = true;
                slot.img.setTexture(this.textureKey, d.frame);
                slot.img.setOrigin(0.5, 0.5).setDepth(DEPTHS.bloodSplatter).setRotation(d.angle);
                setUniformWidth(slot.img, d.width);
                slot.img.setPosition(e.x, e.y).setAlpha(BOSS_HIT_DROP_ALPHA).setVisible(true).setActive(true);
                dropsSpawned += 1;
            }

            if (spec.pool && poolsSpawned < MAX_BOSS_HIT_POOLS_PER_CALL) {
                const p = spec.pool;
                const index = this.hitPoolCursor;
                this.hitPoolCursor = (this.hitPoolCursor + 1) % BOSS_HIT_POOL_RING_SIZE;
                let slot = this.hitPoolRing[index];
                if (!slot) {
                    slot = {
                        img: this.scene.add
                            .image(0, 0, this.textureKey, BLOOD_POOL_FRAMES[0])
                            .setOrigin(0.5, 0.5)
                            .setDepth(DEPTHS.bloodPool)
                            .setVisible(false)
                            .setActive(false)
                            .setName('bossHitPool'),
                        bornAtMs: 0,
                        active: false
                    };
                    this.hitPoolRing[index] = slot;
                }
                slot.bornAtMs = nowMs;
                slot.active = true;
                slot.img.setTexture(this.textureKey, p.frame);
                slot.img.setOrigin(0.5, 0.5).setDepth(DEPTHS.bloodPool).setRotation(p.rotation);
                setUniformWidth(slot.img, p.width);
                slot.img.setPosition(e.x, e.y).setAlpha(BOSS_HIT_POOL_ALPHA).setVisible(true).setActive(true);
                poolsSpawned += 1;
            }
        }
    }

    private spawnBossPool(
        x: number,
        y: number,
        width: number,
        rotation: number,
        frame: (typeof BLOOD_POOL_FRAMES)[number],
        nowMs: number
    ): void {
        const index = this.bossPoolCursor;
        this.bossPoolCursor = (this.bossPoolCursor + 1) % BOSS_BLOOD_POOL_RING_SIZE;
        let slot = this.bossPoolRing[index];
        if (!slot) {
            slot = {
                img: this.scene.add
                    .image(0, 0, this.textureKey, BLOOD_POOL_FRAMES[0])
                    .setOrigin(0.5, 0.5)
                    .setDepth(DEPTHS.bloodPool)
                    .setVisible(false)
                    .setActive(false)
                    .setName('bossBloodPool'),
                bornAtMs: 0,
                active: false
            };
            this.bossPoolRing[index] = slot;
        }
        slot.bornAtMs = nowMs;
        slot.active = true;
        slot.img.setTexture(this.textureKey, frame);
        slot.img.setOrigin(0.5, 0.5).setDepth(DEPTHS.bloodPool);
        setUniformWidth(slot.img, width);
        slot.img
            .setPosition(x, y)
            .setRotation(rotation)
            .setAlpha(BOSS_BLOOD_POOL_ALPHA)
            .setVisible(true)
            .setActive(true);
    }

    // Zombie boss death: central + 18 scattered pools, 24 outward sprays, 48 drops and 3 detached parts in their own pools.
    spawnBossBurst(x: number, y: number, nowMs: number, angle = 0, colliders: readonly ColliderShape[] = []): void {
        if (
            this.destroyed ||
            !isBloodEnabled() ||
            !Number.isFinite(x) ||
            !Number.isFinite(y) ||
            !Number.isFinite(nowMs)
        ) {
            return;
        }
        const spec = computeBossBloodBurst(x, y);

        for (const p of spec.pools) {
            this.spawnBossPool(x + p.dx, y + p.dy, p.width, p.rotation, p.frame, nowMs);
        }
        const centerHash = hashId(`boss-blood-center:${Math.round(x)}:${Math.round(y)}`);
        this.spawnBossPool(
            x,
            y,
            BOSS_BLOOD_CENTER_POOL_WIDTH,
            ((centerHash >>> 2) % 6283) / 1000,
            BLOOD_POOL_FRAMES[centerHash & 1],
            nowMs
        );

        for (const s of spec.sprays) {
            const index = this.bossSprayCursor;
            this.bossSprayCursor = (this.bossSprayCursor + 1) % BOSS_BLOOD_SPRAY_RING_SIZE;
            let slot = this.bossSprayRing[index];
            if (!slot) {
                slot = {
                    img: this.scene.add
                        .image(0, 0, this.textureKey, BLOOD_PIERCE_ZOMBIE_FRAME)
                        .setOrigin(BLOOD_PIERCE_ORIGIN_X, 0.5)
                        .setDepth(DEPTHS.bloodPierce)
                        .setVisible(false)
                        .setActive(false)
                        .setName('bossBloodSpray'),
                    bornAtMs: 0,
                    baseWidth: BOSS_BLOOD_SPRAY_WIDTH_MIN,
                    originX: 0,
                    originY: 0,
                    dirX: 1,
                    dirY: 0,
                    v0: 0,
                    active: false
                };
                this.bossSprayRing[index] = slot;
            }
            slot.bornAtMs = nowMs;
            slot.baseWidth = s.width;
            slot.originX = x;
            slot.originY = y;
            slot.dirX = Math.cos(s.angle);
            slot.dirY = Math.sin(s.angle);
            slot.v0 = s.v0;
            slot.active = true;
            slot.img.setTexture(this.textureKey, s.frame);
            slot.img.setOrigin(BLOOD_PIERCE_ORIGIN_X, 0.5).setDepth(DEPTHS.bloodPierce);
            setUniformWidth(slot.img, s.width);
            slot.img
                .setPosition(x, y)
                .setRotation(s.angle)
                .setAlpha(BOSS_BLOOD_SPRAY_ALPHA)
                .setVisible(true)
                .setActive(true);
        }

        for (const d of spec.droplets) {
            const index = this.bossDropCursor;
            this.bossDropCursor = (this.bossDropCursor + 1) % BOSS_BLOOD_DROP_RING_SIZE;
            let slot = this.bossDropRing[index];
            if (!slot) {
                slot = {
                    img: this.scene.add
                        .image(0, 0, this.textureKey, BLOOD_DROP_FRAMES[0])
                        .setOrigin(0.5, 0.5)
                        .setDepth(DEPTHS.bloodDrip)
                        .setVisible(false)
                        .setActive(false)
                        .setName('bossBloodDrop'),
                    bornAtMs: 0,
                    baseWidth: BOSS_BLOOD_DROP_WIDTH_MIN,
                    originX: 0,
                    originY: 0,
                    dirX: 1,
                    dirY: 0,
                    v0: 0,
                    active: false
                };
                this.bossDropRing[index] = slot;
            }
            slot.bornAtMs = nowMs;
            slot.baseWidth = d.width;
            slot.originX = x;
            slot.originY = y;
            slot.dirX = Math.cos(d.angle);
            slot.dirY = Math.sin(d.angle);
            slot.v0 = d.v0;
            slot.active = true;
            slot.img.setTexture(this.textureKey, d.frame);
            slot.img.setOrigin(0.5, 0.5).setDepth(DEPTHS.bloodDrip);
            setUniformWidth(slot.img, d.width);
            slot.img
                .setPosition(x, y)
                .setRotation(d.angle)
                .setAlpha(BOSS_BLOOD_POOL_ALPHA)
                .setVisible(true)
                .setActive(true);
        }

        for (const limb of clampBossDeathLimbsToGround(computeBossDeathLimbs(x, y, angle), colliders)) {
            const index = this.limbCursor;
            this.limbCursor = (this.limbCursor + 1) % BOSS_GORE_LIMB_RING_SIZE;
            let slot = this.limbRing[index];
            if (!slot) {
                slot = {
                    img: this.scene.add
                        .image(0, 0, ZB_HEAD_LAYER.textureKey)
                        .setOrigin(0.5, 0.5)
                        .setVisible(false)
                        .setActive(false)
                        .setName('bossGoreLimb'),
                    poolImg: this.scene.add
                        .image(0, 0, this.textureKey, BLOOD_POOL_FRAMES[0])
                        .setOrigin(0.5, 0.5)
                        .setDepth(DEPTHS.bloodPool)
                        .setVisible(false)
                        .setActive(false)
                        .setName('bossGoreLimbPool'),
                    spec: null,
                    bornAtMs: 0,
                    active: false,
                    wasLanded: false
                };
                this.limbRing[index] = slot;
            }
            slot.spec = limb;
            slot.bornAtMs = nowMs;
            slot.active = true;
            slot.wasLanded = false;
            slot.img.setTexture(limb.textureKey);
            slot.img.setOrigin(0.5, 0.5);
            slot.img
                .setPosition(limb.startX, limb.startY)
                .setRotation(limb.startRot)
                .setScale(limb.groundScale)
                .setDepth(DEPTHS.fxDebris)
                .setAlpha(1)
                .setVisible(true)
                .setActive(true);
            slot.poolImg.setTexture(this.textureKey, limb.poolFrame);
            slot.poolImg.setOrigin(0.5, 0.5).setDepth(DEPTHS.bloodPool);
            setUniformWidth(slot.poolImg, limb.poolWidth);
            slot.poolImg
                .setPosition(limb.landX, limb.landY)
                .setRotation(limb.poolRotation)
                .setAlpha(0)
                .setVisible(true)
                .setActive(true);
        }
    }

    update(
        nowMs: number,
        entities: readonly BloodEntityState[],
        objectViews?: ReadonlyMap<string, { x: number; y: number; rotation: number }>
    ): void {
        if (this.destroyed) return;
        if (!isBloodEnabled()) {
            if (!this.bloodHidden) {
                this.bloodHidden = true;
                this.hideAllBlood();
            }
            return;
        }
        this.bloodHidden = false;
        if (!Number.isFinite(nowMs)) return;

        const seenDead = new Set<string>();
        const seenBleeding = new Set<string>();

        for (const e of entities) {
            if (e.id === BOSS_ID) continue;
            if (e.isDead) {
                seenDead.add(e.id);
                let entry = this.pools.get(e.id);
                if (!entry) {
                    const img = this.scene.add
                        .image(e.x, e.y, this.textureKey, bloodPoolFrameFor(e.id, e.teleportSeq))
                        .setOrigin(0.5, 0.5)
                        .setDepth(DEPTHS.bloodPool)
                        .setAlpha(0)
                        .setVisible(true)
                        .setActive(true)
                        .setName('bloodPool');
                    const seed = `${e.id}:${e.teleportSeq}:blood-pool-style`;
                    img.setRotation((hashId(seed) % 6283) / 1000);
                    const w =
                        BLOOD_POOL_WIDTH_MIN +
                        ((hashId(`${seed}:w`) % 1000) / 1000) * (BLOOD_POOL_WIDTH_MAX - BLOOD_POOL_WIDTH_MIN);
                    setUniformWidth(img, w);
                    entry = { img, bornAtMs: nowMs, fadingAtMs: null };
                    this.pools.set(e.id, entry);
                }
                entry.fadingAtMs = null;
                entry.img.setPosition(e.x, e.y).setVisible(true).setActive(true);
            } else if (!isZombieId(e.id) && shouldDripBlood(e.isDead, e.hp)) {
                seenBleeding.add(e.id);
                const nextAt = this.nextDripAtMs.get(e.id) ?? nowMs;
                if (nowMs >= nextAt) {
                    this.spawnDrip(e.x, e.y, e.id, nowMs);
                    this.nextDripAtMs.set(e.id, nowMs + BLOOD_DRIP_INTERVAL_MS);
                }
            }
        }

        for (const [id, entry] of this.pools) {
            if (seenDead.has(id)) {
                const ageIn = Math.max(0, nowMs - entry.bornAtMs);
                const fadeIn = Math.min(1, ageIn / BLOOD_POOL_FADE_IN_MS);
                entry.img.setAlpha(BLOOD_POOL_ALPHA * fadeIn);
            } else {
                if (entry.fadingAtMs === null) entry.fadingAtMs = nowMs;
                const outAge = Math.max(0, nowMs - entry.fadingAtMs);
                if (outAge >= BLOOD_POOL_FADE_OUT_MS) {
                    entry.img.destroy();
                    this.pools.delete(id);
                } else {
                    entry.img.setAlpha(BLOOD_POOL_ALPHA * (1 - outAge / BLOOD_POOL_FADE_OUT_MS));
                }
            }
        }

        for (const id of this.nextDripAtMs.keys()) {
            if (!seenBleeding.has(id)) this.nextDripAtMs.delete(id);
        }

        for (const slot of this.dropRing) {
            if (!slot || !slot.active) continue;
            const age = nowMs - slot.bornAtMs;
            if (age >= slot.ttlMs) {
                slot.active = false;
                slot.img.setVisible(false).setActive(false);
            } else {
                const remaining = slot.ttlMs - age;
                slot.img.setAlpha(0.95 * Math.min(1, remaining / BLOOD_DRIP_FADE_MS));
            }
        }

        for (const slot of this.burstRing) {
            if (!slot || !slot.active) continue;
            const age = nowMs - slot.bornAtMs;
            if (age < 0) {
                slot.img.setAlpha(BLOOD_PIERCE_ALPHA);
                continue;
            }
            if (age >= slot.ttlMs) {
                slot.active = false;
                slot.img.setVisible(false).setActive(false);
                continue;
            }
            const p = age / slot.ttlMs;
            const hold = 0.2;
            const fade = p <= hold ? 1 : 1 - (p - hold) / (1 - hold);
            setUniformWidth(slot.img, BLOOD_PIERCE_WIDTH * (1 + MAX_POOL_GROW * p));
            slot.img.setAlpha(BLOOD_PIERCE_ALPHA * fade);
        }

        this.updateBossRings(nowMs);
        this.updateBossHitRings(nowMs);
        this.updateBossLimbs(nowMs);
        this.updateStains(nowMs, objectViews);
    }

    // Hide all already-created blood Images at once: body pools, drops, sprays, persistent stains,
    // boss explosion and damage rings, and detached parts with their pools.
    private hideAllBlood(): void {
        for (const entry of this.pools.values()) entry.img.setVisible(false);
        for (const slot of this.dropRing) if (slot) slot.img.setVisible(false);
        for (const slot of this.burstRing) if (slot) slot.img.setVisible(false);
        for (const slot of this.bossPoolRing) if (slot) slot.img.setVisible(false);
        for (const slot of this.bossSprayRing) if (slot) slot.img.setVisible(false);
        for (const slot of this.bossDropRing) if (slot) slot.img.setVisible(false);
        for (const slot of this.hitDropRing) if (slot) slot.img.setVisible(false);
        for (const slot of this.hitPoolRing) if (slot) slot.img.setVisible(false);
        for (const slot of this.limbRing) {
            if (!slot) continue;
            slot.img.setVisible(false);
            slot.poolImg.setVisible(false);
        }
        for (const slot of this.stainRing) if (slot) slot.img.setVisible(false);
    }

    private updateBossHitRings(nowMs: number): void {
        for (const slot of this.hitDropRing) {
            if (!slot || !slot.active) continue;
            const age = nowMs - slot.bornAtMs;
            if (age >= BOSS_HIT_DROP_TTL_MS || age < 0) {
                slot.active = false;
                slot.img.setVisible(false).setActive(false);
                continue;
            }
            const travel = bossBloodDropletTravel(slot.v0, age, BOSS_BLOOD_DROP_DRAG);
            const remaining = BOSS_HIT_DROP_TTL_MS - age;
            setUniformWidth(slot.img, slot.baseWidth);
            slot.img
                .setPosition(slot.originX + slot.dirX * travel, slot.originY + slot.dirY * travel)
                .setAlpha(BOSS_HIT_DROP_ALPHA * Math.min(1, remaining / BOSS_HIT_DROP_FADE_MS));
        }

        for (const slot of this.hitPoolRing) {
            if (!slot || !slot.active) continue;
            const age = nowMs - slot.bornAtMs;
            if (age >= BOSS_HIT_POOL_TTL_MS || age < 0) {
                slot.active = false;
                slot.img.setVisible(false).setActive(false);
                continue;
            }
            const remaining = BOSS_HIT_POOL_TTL_MS - age;
            slot.img.setAlpha(BOSS_HIT_POOL_ALPHA * Math.min(1, remaining / BOSS_HIT_POOL_FADE_MS));
        }
    }

    private updateBossLimbs(nowMs: number): void {
        for (const slot of this.limbRing) {
            if (!slot || !slot.active || !slot.spec) continue;
            const age = nowMs - slot.bornAtMs;
            if (age >= BOSS_GORE_LIMB_TTL_MS || age < 0) {
                slot.active = false;
                slot.img.setVisible(false).setActive(false);
                slot.poolImg.setVisible(false).setActive(false);
                continue;
            }
            const pose = computeBossDeathLimbPose(slot.spec, age);
            const fade = Math.min(1, (BOSS_GORE_LIMB_TTL_MS - age) / BOSS_GORE_LIMB_FADE_MS);
            slot.img
                .setPosition(pose.x, pose.y)
                .setRotation(pose.rotation)
                .setScale(pose.scale)
                .setAlpha(fade)
                .setVisible(true)
                .setActive(true);
            if (pose.landed !== slot.wasLanded) {
                slot.img.setDepth(pose.landed ? DEPTHS.bossGorePart : DEPTHS.fxDebris);
                slot.wasLanded = pose.landed;
            }
            const poolAlpha = pose.landed
                ? BOSS_BLOOD_POOL_ALPHA * fade
                : BOSS_BLOOD_POOL_ALPHA * 0.95 * Math.min(1, (age / slot.spec.flightMs) * 1.2) * fade;
            slot.poolImg
                .setPosition(slot.spec.landX, slot.spec.landY)
                .setAlpha(poolAlpha)
                .setVisible(true)
                .setActive(true);
        }
    }

    private updateBossRings(nowMs: number): void {
        for (const slot of this.bossPoolRing) {
            if (!slot || !slot.active) continue;
            const age = nowMs - slot.bornAtMs;
            if (age >= BOSS_BLOOD_POOL_TTL_MS || age < 0) {
                slot.active = false;
                slot.img.setVisible(false).setActive(false);
                continue;
            }
            const remaining = BOSS_BLOOD_POOL_TTL_MS - age;
            slot.img.setAlpha(BOSS_BLOOD_POOL_ALPHA * Math.min(1, remaining / BOSS_BLOOD_POOL_FADE_MS));
        }

        for (const slot of this.bossSprayRing) {
            if (!slot || !slot.active) continue;
            const age = nowMs - slot.bornAtMs;
            if (age >= BOSS_BLOOD_SPRAY_TTL_MS || age < 0) {
                slot.active = false;
                slot.img.setVisible(false).setActive(false);
                continue;
            }
            const p = age / BOSS_BLOOD_SPRAY_TTL_MS;
            const hold = 0.2;
            const fade = p <= hold ? 1 : 1 - (p - hold) / (1 - hold);
            const travel = bossBloodDropletTravel(slot.v0, age, BOSS_BLOOD_SPRAY_DRAG);
            setUniformWidth(slot.img, slot.baseWidth * (1 + MAX_POOL_GROW * p));
            slot.img
                .setPosition(slot.originX + slot.dirX * travel, slot.originY + slot.dirY * travel)
                .setAlpha(BOSS_BLOOD_SPRAY_ALPHA * fade);
        }

        for (const slot of this.bossDropRing) {
            if (!slot || !slot.active) continue;
            const age = nowMs - slot.bornAtMs;
            if (age >= BOSS_BLOOD_DROP_TTL_MS || age < 0) {
                slot.active = false;
                slot.img.setVisible(false).setActive(false);
                continue;
            }
            const t = age / BOSS_BLOOD_DROP_TTL_MS;
            const travel = bossBloodDropletTravel(slot.v0, age);
            setUniformWidth(slot.img, slot.baseWidth * (1 - (1 - BOSS_BLOOD_DROP_MIN_WIDTH_FACTOR) * t));
            const fadeStart = 1 - BOSS_BLOOD_DROP_FADE_RATIO;
            const fade = t <= fadeStart ? 1 : 1 - (t - fadeStart) / BOSS_BLOOD_DROP_FADE_RATIO;
            slot.img
                .setPosition(slot.originX + slot.dirX * travel, slot.originY + slot.dirY * travel)
                .setAlpha(BOSS_BLOOD_POOL_ALPHA * fade);
        }
    }

    private updateStains(
        nowMs: number,
        objectViews?: ReadonlyMap<string, { x: number; y: number; rotation: number }>
    ): void {
        for (const slot of this.stainRing) {
            if (!slot || !slot.active) continue;
            if (slot.objectId !== null && objectViews) {
                const view = objectViews.get(slot.objectId);
                if (view) {
                    slot.detachedAtMs = null;
                    const c = Math.cos(view.rotation);
                    const s = Math.sin(view.rotation);
                    slot.img
                        .setPosition(view.x + slot.lx * c - slot.ly * s, view.y + slot.lx * s + slot.ly * c)
                        .setRotation(view.rotation + slot.lrot);
                } else if (slot.detachedAtMs === null) {
                    slot.detachedAtMs = nowMs;
                }
            }
            const age = nowMs - slot.bornAtMs;
            if (
                age >= slot.ttlMs ||
                (slot.detachedAtMs !== null && nowMs - slot.detachedAtMs >= BLOOD_STAIN_DETACH_FADE_MS)
            ) {
                slot.active = false;
                slot.img.setVisible(false).setActive(false);
                continue;
            }
            const fadeIn = Math.min(1, Math.max(0, age) / BLOOD_STAIN_FADE_IN_MS);
            const fadeOut = Math.min(1, Math.max(0, slot.ttlMs - age) / BLOOD_STAIN_FADE_MS);
            const detachFade =
                slot.detachedAtMs === null
                    ? 1
                    : Math.max(0, 1 - Math.max(0, nowMs - slot.detachedAtMs) / BLOOD_STAIN_DETACH_FADE_MS);
            slot.img.setAlpha(slot.baseAlpha * fadeIn * fadeOut * detachFade);
        }
    }

    private spawnStains(
        x: number,
        y: number,
        angle: number,
        targetId: string,
        nowMs: number,
        colliders: readonly ColliderShape[]
    ): void {
        const specs = planPierceBloodStains(x, y, angle, targetId, colliders, `${targetId}:${Math.round(nowMs)}`);
        for (const spec of specs) {
            const index = this.stainCursor;
            this.stainCursor = (this.stainCursor + 1) % BLOOD_STAIN_RING_SIZE;
            let slot = this.stainRing[index];
            if (!slot) {
                slot = {
                    img: this.createImage('bloodStain'),
                    bornAtMs: 0,
                    ttlMs: 0,
                    active: false,
                    baseAlpha: 1,
                    objectId: null,
                    lx: 0,
                    ly: 0,
                    lrot: 0,
                    detachedAtMs: null
                };
                this.stainRing[index] = slot;
            }
            slot.bornAtMs = nowMs;
            slot.ttlMs = BLOOD_STAIN_TTL_MS;
            slot.active = true;
            slot.baseAlpha = spec.alpha;
            slot.objectId = spec.objectId;
            slot.lx = spec.lx;
            slot.ly = spec.ly;
            slot.lrot = spec.lrot;
            slot.detachedAtMs = null;
            slot.img.setTexture(this.textureKey, spec.frame);
            setUniformWidth(slot.img, spec.width);
            slot.img
                .setOrigin(spec.originX, 0.5)
                .setPosition(spec.x, spec.y)
                .setRotation(spec.rotation)
                .setDepth(spec.depth)
                .setAlpha(spec.alpha)
                .setVisible(true)
                .setActive(true);
        }
    }

    private spawnDrip(x: number, y: number, id: string, nowMs: number): void {
        const index = this.dropCursor;
        this.dropCursor = (this.dropCursor + 1) % BLOOD_DRIP_POOL_SIZE;
        let slot = this.dropRing[index];
        if (!slot) {
            slot = this.createSlot('bloodDrip', DEPTHS.bloodDrip);
            this.dropRing[index] = slot;
        }
        const seed = `${id}:${nowMs}:blood-drip`;
        const frame = BLOOD_DROP_FRAMES[hashId(seed) & 1];
        const w =
            BLOOD_DRIP_WIDTH_MIN +
            ((hashId(`${seed}:w`) % 1000) / 1000) * (BLOOD_DRIP_WIDTH_MAX - BLOOD_DRIP_WIDTH_MIN);
        const jx = (((hashId(`${seed}:jx`) % 2001) - 1000) / 1000) * BLOOD_DRIP_JITTER_PX;
        const jy = (((hashId(`${seed}:jy`) % 2001) - 1000) / 1000) * BLOOD_DRIP_JITTER_PX;
        slot.bornAtMs = nowMs;
        slot.ttlMs = BLOOD_DRIP_TTL_MS;
        slot.active = true;
        slot.img.setTexture(this.textureKey, frame);
        slot.img.setOrigin(0.5, 0.5);
        setUniformWidth(slot.img, w);
        slot.img
            .setPosition(x + jx, y + jy)
            .setRotation((hashId(`${seed}:rot`) % 6283) / 1000)
            .setAlpha(0.95)
            .setVisible(true)
            .setActive(true);
    }

    private createImage(name: string): Phaser.GameObjects.Image {
        return this.scene.add
            .image(0, 0, this.textureKey, BLOOD_DROP_FRAMES[0])
            .setOrigin(0.5, 0.5)
            .setVisible(false)
            .setActive(false)
            .setName(name);
    }

    private createSlot(name: string, depth: number): FxSlot {
        const img = this.createImage(name).setDepth(depth);
        return { img, bornAtMs: 0, ttlMs: 0, active: false };
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        for (const entry of this.pools.values()) entry.img.destroy();
        this.pools.clear();
        this.nextDripAtMs.clear();
        for (const slot of this.dropRing) if (slot) slot.img.destroy();
        this.dropRing.length = 0;
        for (const slot of this.burstRing) if (slot) slot.img.destroy();
        this.burstRing.length = 0;
        for (const slot of this.bossPoolRing) if (slot) slot.img.destroy();
        this.bossPoolRing.length = 0;
        for (const slot of this.bossSprayRing) if (slot) slot.img.destroy();
        this.bossSprayRing.length = 0;
        for (const slot of this.bossDropRing) if (slot) slot.img.destroy();
        this.bossDropRing.length = 0;
        for (const slot of this.hitDropRing) if (slot) slot.img.destroy();
        this.hitDropRing.length = 0;
        for (const slot of this.hitPoolRing) if (slot) slot.img.destroy();
        this.hitPoolRing.length = 0;
        for (const slot of this.limbRing) {
            if (!slot) continue;
            slot.img.destroy();
            slot.poolImg.destroy();
        }
        this.limbRing.length = 0;
        for (const slot of this.stainRing) if (slot) slot.img.destroy();
        this.stainRing.length = 0;
    }
}
