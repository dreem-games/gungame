import type Phaser from 'phaser';

import { BOSS_ID, isZombieId } from '../../shared/constants.ts';
import { castRay } from '../../shared/geometry.ts';
import type { ColliderShape } from '../../shared/geometry.ts';
import type { GameEvent } from '../../shared/protocol.ts';
import { mulberry32 } from '../../shared/rng.ts';

import { DEPTHS } from './depths.ts';
import { hashId } from './fxMath.ts';
import { ensureObjectsMipTexture } from './objectView.ts';

export const BLOOD_POOL_FRAMES = ['blood_pool_1', 'blood_pool_2'] as const;
export const BLOOD_DROP_FRAMES = ['blood_drop_1', 'blood_drop_2'] as const;
export const BLOOD_PIERCE_PLAYER_FRAME = 'blood_pierce_player';
export const BLOOD_PIERCE_ZOMBIE_FRAME = 'blood_pierce_zombie';

// Порог здоровья «капает кровь»: строго менее 10% (hp у героев в снимках 0..100 = проценты).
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
// Узкий кончик струи в левой части кадра (≈8% ширины): с таким origin точка пробития совпадает с раной, а веер идёт по ходу пули.
export const BLOOD_PIERCE_ORIGIN_X = 0.08;

// Стойкий след с вылета пули: живёт на земле после исчезновения короткой струи (650 мс).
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

// Кровавый взрыв смерти зомби-босса (explosion kind:'blood'): три независимых кольца на существующих кадрах level1.
export const BOSS_BLOOD_POOL_COUNT = 18;
export const BOSS_BLOOD_SPRAY_COUNT = 14;
export const BOSS_BLOOD_DROPLET_COUNT = 48;
export const BOSS_BLOOD_SCATTER_RADIUS = 210;
export const BOSS_BLOOD_POOL_WIDTH_MIN = 120;
export const BOSS_BLOOD_POOL_WIDTH_MAX = 165;
export const BOSS_BLOOD_POOL_TTL_MS = 18_000;
export const BOSS_BLOOD_POOL_FADE_MS = 3_000;
export const BOSS_BLOOD_POOL_ALPHA = 0.95;
export const BOSS_BLOOD_SPRAY_WIDTH_MIN = 220;
export const BOSS_BLOOD_SPRAY_WIDTH_MAX = 360;
export const BOSS_BLOOD_SPRAY_TTL_MS = 750;
export const BOSS_BLOOD_SPRAY_ALPHA = 0.96;
export const BOSS_BLOOD_DROP_WIDTH_MIN = 16;
export const BOSS_BLOOD_DROP_WIDTH_MAX = 30;
export const BOSS_BLOOD_DROP_SPEED_MIN = 260;
export const BOSS_BLOOD_DROP_SPEED_MAX = 980;
export const BOSS_BLOOD_DROP_DRAG = 5.5;
export const BOSS_BLOOD_DROP_TTL_MS = 9_000;
export const BOSS_BLOOD_DROP_FADE_RATIO = 0.3;
export const BOSS_BLOOD_DROP_MIN_WIDTH_FACTOR = 0.75;

const BOSS_BLOOD_POOL_RING_SIZE = 36;
const BOSS_BLOOD_SPRAY_RING_SIZE = 32;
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

interface BossSpraySlot {
    img: Phaser.GameObjects.Image;
    bornAtMs: number;
    baseWidth: number;
    active: boolean;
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

// Чистая детерминированная спецификация кровавого взрыва: одинаковые (x, y) дают бит-в-бит одинаковый результат.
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
            angle: (i / BOSS_BLOOD_SPRAY_COUNT) * Math.PI * 2 + (rng() - 0.5) * 0.2,
            width: BOSS_BLOOD_SPRAY_WIDTH_MIN + rng() * (BOSS_BLOOD_SPRAY_WIDTH_MAX - BOSS_BLOOD_SPRAY_WIDTH_MIN)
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

// Торможение капли с сопротивлением k: r(t) = (v0/k)*(1 - e^(-k*t)) — замкнутая форма от времени жизни без накопления ошибки.
export function bossBloodDropletTravel(v0: number, ageMs: number, drag = BOSS_BLOOD_DROP_DRAG): number {
    const tSec = Math.max(0, Number.isFinite(ageMs) ? ageMs : 0) / 1000;
    return (v0 / drag) * (1 - Math.exp(-drag * tSec));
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
    // null — пятно лежит на земле в мировых координатах; иначе id объекта, чей рендер-view носит пятно.
    objectId: string | null;
    // Локальные координаты пятна в системе объекта (для objectId !== null): сдвиг и поворот вместе с ящиком.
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

// Длина луча (px, py) + t * (dx, dy) внутри локального бокса [-hw, hw] × [-hh, hh] от точки внутри бокса до выхода.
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
 * Раскладка стойкого следа от пробития на вылете (чистая функция без Phaser):
 * 1) на земле вдоль траектории пули — веер брызг, лужа и конус капель; при укрытии впереди след обрезается перед ним
 *    и у подножия ящика остаётся лужа;
 * 2) на корпусе прочного укрытия kind === 'box' (ящик/бункер/станок, не периметр; в планировщик передаются уже без thinWall,
 *    а бочки/танки взрываются от пули винтовки+) в пределах дальности разлёта — веер вдоль хода пули внутри OBB и капли
 *    в локальных координатах корпуса, чтобы пятна ехали и исчезали вместе с ящиком и не висели в воздухе.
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

    // Ширина спрайта = fanW; при originX = 0.08 позиция сдвинута на 0.08*fanW от узкого кончика,
    // поэтому веер ложится ровно на [GROUND_START, GROUND_START + fanW] и не выходит за groundLimit.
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
        // Лужа у подножия: дальний край лишь на 3 px заходит под спрайт ящика (глубина земли ниже ящика).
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

// Чистые хелперы: порог капания, детерминированный вариант лужи (по id и волне/жизни) и кадр струи (левый игрок / правый зомби).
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
 * Кровь из набора кадров level1 (без тинта, работает и в WebGL через level1-objects, и в Phaser.CANVAS через level1):
 * 1) лужи под телами погибших игроков и трупами зомби (пока тело лежит, плавно тают после респавна/исчезновения);
 * 2) маленькие капли на земле под живыми персонажами с HP < 10% (оставляют след при движении);
 * 3) короткая струя на 650 мс поверх тела в момент пробития винтовкой+ (по персонажу — левый кадр, по зомби — правый);
 * 4) стойкий след на земле по направлению пули на вылете (веер, лужа и конус капель) и пятна на корпусе ящика/укрытия
 *    за жертвой (луч по коллайдерам обрезает землю перед укрытием), которые живут дольше струи на TTL и ограничены кольцом.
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
    private readonly bossSprayRing: Array<BossSpraySlot | undefined> = [];
    private bossSprayCursor = 0;
    private readonly bossDropRing: Array<BossDropSlot | undefined> = [];
    private bossDropCursor = 0;
    private readonly stainRing: StainSlot[] = [];
    private stainCursor = 0;
    private destroyed = false;

    constructor(scene: Phaser.Scene) {
        this.scene = scene;
        this.textureKey = ensureObjectsMipTexture(scene);
    }

    get poolCount(): number {
        return this.pools.size;
    }

    handleEvents(events: readonly GameEvent[], nowMs: number, colliders: readonly ColliderShape[] = []): void {
        if (this.destroyed) return;
        let spawned = 0;
        let stainsSpawned = 0;
        let stainColliders: ColliderShape[] | null = null;
        for (const e of events) {
            if (spawned >= MAX_PIERCE_SPAWNS_PER_CALL && stainsSpawned >= MAX_STAIN_EVENTS_PER_CALL) break;
            if (e.type !== 'impact' || e.surface !== 'flesh' || e.pierce !== true) continue;
            if (typeof e.angle !== 'number' || !Number.isFinite(e.angle)) continue;

            if (stainsSpawned < MAX_STAIN_EVENTS_PER_CALL) {
                // Сегменты thinWall винтовка+ пробивает и разрушает — луч крови идёт сквозь них, пятен на них нет.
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

    // Смерть зомби-босса: лужи вокруг места взрыва, 14 радиальных струй и 48 тормозящих капель. Работает и при low графике.
    spawnBossBurst(x: number, y: number, nowMs: number): void {
        if (this.destroyed || !Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(nowMs)) return;
        const spec = computeBossBloodBurst(x, y);

        for (const p of spec.pools) {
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
            slot.img.setTexture(this.textureKey, p.frame);
            slot.img.setOrigin(0.5, 0.5).setDepth(DEPTHS.bloodPool);
            setUniformWidth(slot.img, p.width);
            slot.img
                .setPosition(x + p.dx, y + p.dy)
                .setRotation(p.rotation)
                .setAlpha(BOSS_BLOOD_POOL_ALPHA)
                .setVisible(true)
                .setActive(true);
        }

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
                    active: false
                };
                this.bossSprayRing[index] = slot;
            }
            slot.bornAtMs = nowMs;
            slot.baseWidth = s.width;
            slot.active = true;
            slot.img.setTexture(this.textureKey, BLOOD_PIERCE_ZOMBIE_FRAME);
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
    }

    update(
        nowMs: number,
        entities: readonly BloodEntityState[],
        objectViews?: ReadonlyMap<string, { x: number; y: number; rotation: number }>
    ): void {
        if (this.destroyed) return;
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
        this.updateStains(nowMs, objectViews);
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
            setUniformWidth(slot.img, slot.baseWidth * (1 + MAX_POOL_GROW * p));
            slot.img.setAlpha(BOSS_BLOOD_SPRAY_ALPHA * fade);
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
        for (const slot of this.stainRing) if (slot) slot.img.destroy();
        this.stainRing.length = 0;
    }
}
