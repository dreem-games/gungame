import { IMPACT_SOUND_FAR_RATIO, ZOMBIE_MELEE_SOUND_FAR_RATIO } from '../../shared/constants.ts';

import { MIN_PLAY_VOLUME, computeAdaptiveVolume } from './effects.ts';
import {
    ZB_ARM_LOWER_LAYER,
    ZB_ARM_UPPER_LAYER,
    ZB_ENGINE_LOCAL,
    ZB_EXHAUST_LEFT_LOCAL,
    ZB_EXHAUST_RIGHT_LOCAL,
    ZB_GAIT_BASE,
    ZB_HEAD_EYE_LOCAL,
    ZB_HEAD_PIVOT_LOCAL,
    ZB_RUN_GAIT,
    ZB_WALK_GAIT,
    type ZbGaitParams
} from './zombieBossArt.ts';

export {
    ZB_ARM_LAYOUT,
    ZB_ENGINE_LOCAL,
    ZB_EXHAUST_LEFT_LOCAL,
    ZB_EXHAUST_RIGHT_LOCAL,
    ZB_GAIT_BASE,
    ZB_HEAD_EYE_LOCAL,
    ZB_HEAD_PIVOT_LOCAL,
    ZB_RUN_GAIT,
    ZB_WALK_GAIT
} from './zombieBossArt.ts';

export type BossStage = 1 | 2 | 3 | 4;

export interface ZombieBossRenderState {
    x: number;
    y: number;
    rotation: number;
    hp: number;
    teleportSeq: number;
    isDead?: boolean;
}

export type ZombieBossSoundKey = 'boss_step' | 'boss_dodge' | 'boss_roar' | 'zombie_growl' | 'impact_flesh';

export interface SoundCue {
    key: ZombieBossSoundKey;
    volume: number;
    rate: number;
}

const TAU = Math.PI * 2;

// Походка Variant B: фаза интегрируется по фактическому сдвигу тела на текущий stridePeriodPx = 4*strideHalf,
// стоп-фриз в покое и анти-скачок сети. Run-ноги только на беговых рывках (гистерезис 580/500 вне chase 368..552).
export const ZB_GAIT_MIN_SPEED = 12;
export const ZB_MAX_DT_SEC = 0.1;
export const ZB_MAX_PLAUSIBLE_SPEED = 2400;
export const ZB_FRAME_JUMP_MARGIN_PX = 40;
export const ZB_RUN_ENTER_SPEED = 580;
export const ZB_RUN_EXIT_SPEED = 500;
export const ZB_RUN_BLEND_TAU_SEC = 0.14;
// Допустимый анатомический размах ноги на мировом якоре: при боковом сносе/развороте вне диапазона стопа отпускает якорь и переступает.
export const ZB_STANCE_ANCHOR_MIN_SCALE = 0.6;
export const ZB_STANCE_ANCHOR_MAX_SCALE = 1.55;

const ZB_DODGE_LEG_MIN_LATERAL = 900;
const ZB_DODGE_LEG_DOMINANCE = 1.3;
const ZB_DODGE_LEG_SPREAD_RAD = 0.25;
const ZB_DODGE_LEG_TAU_SEC = 0.08;

// Замах/удар когтями и поза быка.
export const ZB_WINDUP_RAISE_MS = 160;
export const ZB_WINDUP_MIN_HOLD_MS = 180;
export const ZB_WINDUP_MAX_HOLD_MS = 420;
export const ZB_WINDUP_STRIKE_MS = 180;
export const ZB_WINDUP_HARD_TIMEOUT_MS = 2000;
export const ZB_WINDUP_MAX_AGE_MS = 1200;
export const ZB_MAX_PENDING_WINDUPS = 4;
export const ZB_LUNGE_RELEASE_SPEED = 1000;
export const ZB_BULL_POSE_MIN_SPEED = 1050;
export const ZB_BULL_POSE_FORWARD_RATIO = 0.7;
export const ZB_ENGINE_FIRE_CHARGE_BOOST = 1.35;

const ZB_ARM_RAISE_UPPER_RAD = -0.48;
const ZB_ARM_RAISE_LOWER_RAD = 0.48;
const ZB_ARM_RAISE_SPREAD_PX = 6;
const ZB_ARM_STRIKE_UPPER_RAD = 0.34;
const ZB_ARM_STRIKE_LOWER_RAD = -0.34;
const ZB_ARM_BULL_UPPER_RAD = -0.12;
const ZB_ARM_BULL_LOWER_RAD = 0.12;

export const ZB_SMOKE_INTERVAL_SEC: Readonly<Record<BossStage, number>> = {
    1: 0,
    2: 0.14,
    3: 0.075,
    4: 0.05
};

// Звуки: шаги по liftoff (stance→swing), старт выпада, боковой уворот и рык босса.
export const ZB_SOUND_MAX_DIST = 2400;
export const ZB_SOUND_FAR_RATIO = IMPACT_SOUND_FAR_RATIO;
export const ZB_GROWL_MAX_DIST = 2800;
export const ZB_GROWL_FAR_RATIO = ZOMBIE_MELEE_SOUND_FAR_RATIO;
export const ZB_STEP_MIN_INTERVAL_MS = 112; // > 106 мс клипа boss_step, < ~128 мс интервала liftoff быка
export const ZB_STEP_MIN_MOVE_SPEED = 60;
export const ZB_FORWARD_SURGE_SPEED = 1150; // выше пика burst 984, ниже минимума быка 1290 и выпада 1750
export const ZB_LUNGE_DETECT_SPEED = 1730; // между пиком суржа быка 1710 и плоскими 1750 выпада
export const ZB_LUNGE_MAX_DURATION_MS = 320; // выпад сервера 230 мс — предохранитель от залипания режима
export const ZB_LUNGE_SOUND_MIN_INTERVAL_MS = 600; // кулдаун звука старта выпада против дребезга скорости внутри одного выпада
export const ZB_LUNGE_STEP_VOLUME = 0.95;
export const ZB_BULL_STEP_VOLUME = 0.95;
export const ZB_STEP_RUN_VOLUME = 0.8;
export const ZB_WALK_STEP_VOLUME = 0.5;
export const ZB_DODGE_MIN_LATERAL_SPEED = 900;
export const ZB_DODGE_LATERAL_DOMINANCE = 1.3;
export const ZB_DODGE_SOUND_MIN_INTERVAL_MS = 350;
export const ZB_DODGE_VOLUME_FACTOR = 0.95;
export const ZB_MAX_SOUND_CUES_PER_FRAME = 4;
export const ZB_GROWL_BASE_VOLUME = 0.9;

export const ZB_ROAR_SPAWN_MIN_HP = 98;
export const ZB_ROAR_MIN_INTERVAL_MS = 3000; // клип ~2.925 с — рыки никогда не накладываются
export const ZB_ROAR_MAX_DIST = 3800;
export const ZB_ROAR_FAR_RATIO = 0.25;
export const ZB_ROAR_BASE_VOLUME = 0.95;

const ZB_SOUND_CLOCK_MAX_DT_SEC = 0.25;

export interface ZbWindupItem {
    angle: number;
    atMs: number;
}

export interface ZbActiveWindup {
    angle: number;
    startMs: number;
    phase: 'raise' | 'hold' | 'strike';
    strikeStartMs: number;
}

export interface ZbFootAnchor {
    x: number;
    y: number;
    active: boolean;
}

export interface ZombieBossAnimState {
    phaseCycles: number; // монотонный счётчик циклов (не оборачивается)
    footAnchors: [ZbFootAnchor, ZbFootAnchor]; // мировые якоря стоп в стойке [legL, legR]
    lastX: number;
    lastY: number;
    hasLast: boolean;
    lastTeleportSeq: number;
    lastVx: number;
    lastVy: number;
    smoothVx: number;
    smoothVy: number;
    runBlend: number;
    runModeActive: boolean;
    dodgeLegBlend: number;
    windupQueue: ZbWindupItem[];
    activeWindup: ZbActiveWindup | null;
    windupSerial: number;
    smokeAccumSec: number;
    smokeSideToggle: boolean;
    // Счётчики звуков идут по внутренним монотонным часам из накопленного dtSec (soundElapsedMs / roarElapsedMs).
    soundElapsedMs: number;
    prevStanceL: boolean;
    prevStanceR: boolean;
    stanceInit: boolean;
    lastStepSoundAtMs: number;
    stepSoundCount: number;
    dashMode: 'none' | 'forward' | 'lateral' | 'lunge';
    lungeStartedAtMs: number;
    lastLungeSoundAtMs: number;
    lastDodgeSoundAtMs: number;
    roarElapsedMs: number;
    roarLifeSeq: number | null;
    maxStageSeen: BossStage;
    spawnRoarDone: boolean;
    lastRoarAtMs: number;
}

export interface ZbLegPartPose {
    lx: number;
    ly: number;
    angle: number;
    scale: number; // scaleFactor (uniform scale спрайта = leg.scale * scaleFactor применяется во view)
    alpha: number;
    inStance: boolean;
}

export interface ZbPartPose {
    lx: number;
    ly: number;
    angle: number;
    scale: number;
    alpha: number;
}

export interface ZombieBossPose {
    legL: ZbLegPartPose;
    legR: ZbLegPartPose;
    torso: ZbPartPose;
    head: ZbPartPose;
    armL: ZbPartPose; // верхняя рука (arm-u, сторона -Y)
    armR: ZbPartPose; // нижняя рука (arm-l, сторона +Y)
    eyeLocal: { x: number; y: number };
    engineLocal: { x: number; y: number };
    exhaustLocal: readonly [{ x: number; y: number }, { x: number; y: number }];
    stage: BossStage;
    smokeIntervalSec: number;
    engineFire: number;
    windupActive: boolean;
    windupStarted: boolean;
    vx: number;
    vy: number;
    speed: number;
    forward: number;
    lateral: number;
    phaseCycles: number;
    runBlend: number;
    runModeActive: boolean;
    teleportedThisFrame: boolean;
}

export interface ZombieBossAnimInput {
    x: number;
    y: number;
    rotation: number;
    hp: number;
    teleportSeq: number;
    dtSec: number;
    nowMs: number;
}

export interface ZombieBossAnimTune {
    runBlend?: number;
}

export interface ZombieBossSoundInput {
    x: number;
    y: number;
    rotation: number;
    hp: number;
    speed: number;
    forward: number;
    lateral: number;
    phaseCycles: number;
    runModeActive: boolean;
    dtSec: number;
    nowMs?: number;
    heroX: number;
    heroY: number;
    teleportedThisFrame: boolean;
}

export interface ZombieBossRoarInput {
    hp: number;
    teleportSeq: number;
    isDead?: boolean;
    x: number;
    y: number;
    heroX: number;
    heroY: number;
    dtSec: number;
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function easeOut(t: number): number {
    const c = clamp01(t);
    return 1 - (1 - c) * (1 - c);
}

function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

export function zombieBossStageFromHp(hp: number): BossStage {
    return hp > 75 ? 1 : hp > 50 ? 2 : hp > 25 ? 3 : 4;
}

export function zombieBossStageFromRatio(ratio: number): BossStage {
    return ratio > 0.75 ? 1 : ratio > 0.5 ? 2 : ratio > 0.25 ? 3 : 4;
}

export function placeLocalOnBody(
    bx: number,
    by: number,
    bodyAngle: number,
    lx: number,
    ly: number
): { x: number; y: number } {
    const c = Math.cos(bodyAngle);
    const s = Math.sin(bodyAngle);
    return { x: bx + lx * c - ly * s, y: by + lx * s + ly * c };
}

// Вариант B манифеста: в стойке fy = side*fyStance постоянен, fx линеен с наклоном -4*strideHalf, liftPop = 1;
// в махе sin²(πw) даёт C1 на подъёме и постановке, scaleFactor = (hypot(fx,fy)/footLength)*liftPop.
export function computeZombieBossLegPose(
    phaseU: number,
    side: -1 | 1,
    params: ZbGaitParams,
    footLength: number = ZB_GAIT_BASE.footLength
): { fx: number; fy: number; angleRad: number; scaleFactor: number; liftPop: number; inStance: boolean } {
    const u = ((phaseU % 1) + 1) % 1;
    const sh = params.strideHalf;
    const fxOffset = params.fxOffset;
    let fx: number;
    let fy: number;
    let liftPop: number;
    let inStance: boolean;
    if (u < 0.5) {
        fx = fxOffset + sh - 4 * sh * u;
        fy = side * params.fyStance;
        liftPop = 1;
        inStance = true;
    } else {
        const w = (u - 0.5) / 0.5;
        const smooth = w * w * (3 - 2 * w);
        const s = Math.sin(Math.PI * w);
        const s2 = s * s;
        fx = fxOffset - sh + smooth * (2 * sh);
        fy = side * (params.fyStance + params.splayBoost * s2);
        liftPop = 1 + params.liftScaleAmp * s2;
        inStance = false;
    }
    const reach = Math.hypot(fx, fy);
    return {
        fx,
        fy,
        angleRad: Math.atan2(fy, fx),
        scaleFactor: (reach / footLength) * liftPop,
        liftPop,
        inStance
    };
}

export function createZombieBossAnimState(): ZombieBossAnimState {
    return {
        phaseCycles: ZB_GAIT_BASE.restPhaseU,
        footAnchors: [
            { x: 0, y: 0, active: false },
            { x: 0, y: 0, active: false }
        ],
        lastX: 0,
        lastY: 0,
        hasLast: false,
        lastTeleportSeq: -1,
        lastVx: 0,
        lastVy: 0,
        smoothVx: 0,
        smoothVy: 0,
        runBlend: 0,
        runModeActive: false,
        dodgeLegBlend: 0,
        windupQueue: [],
        activeWindup: null,
        windupSerial: 0,
        smokeAccumSec: 0,
        smokeSideToggle: false,
        soundElapsedMs: 0,
        prevStanceL: true,
        prevStanceR: false,
        stanceInit: false,
        lastStepSoundAtMs: Number.NEGATIVE_INFINITY,
        stepSoundCount: 0,
        dashMode: 'none',
        lungeStartedAtMs: Number.NEGATIVE_INFINITY,
        lastLungeSoundAtMs: Number.NEGATIVE_INFINITY,
        lastDodgeSoundAtMs: Number.NEGATIVE_INFINITY,
        roarElapsedMs: 0,
        roarLifeSeq: null,
        maxStageSeen: 1,
        spawnRoarDone: false,
        lastRoarAtMs: Number.NEGATIVE_INFINITY
    };
}

export function queueZombieBossWindup(state: ZombieBossAnimState, angle: number, nowMs: number): void {
    if (!Number.isFinite(angle) || !Number.isFinite(nowMs)) return;
    while (state.windupQueue.length >= ZB_MAX_PENDING_WINDUPS) state.windupQueue.shift();
    state.windupQueue.push({ angle, atMs: nowMs });
}

function compactWindupQueue(state: ZombieBossAnimState, nowMs: number): void {
    let write = 0;
    for (let i = 0; i < state.windupQueue.length; i++) {
        const item = state.windupQueue[i];
        if (nowMs - item.atMs <= ZB_WINDUP_MAX_AGE_MS) state.windupQueue[write++] = item;
    }
    state.windupQueue.length = write;
}

function advanceWindup(
    state: ZombieBossAnimState,
    nowMs: number,
    speed: number
): { windup: ZbActiveWindup | null; started: boolean } {
    compactWindupQueue(state, nowMs);
    let w = state.activeWindup;
    if (w) {
        if (nowMs - w.startMs > ZB_WINDUP_HARD_TIMEOUT_MS) {
            state.activeWindup = null;
            w = null;
        } else {
            const elapsed = Math.max(0, nowMs - w.startMs);
            if (w.phase === 'raise' && elapsed >= ZB_WINDUP_RAISE_MS) w.phase = 'hold';
            if (
                w.phase === 'hold' &&
                (elapsed >= ZB_WINDUP_MAX_HOLD_MS ||
                    (elapsed >= ZB_WINDUP_MIN_HOLD_MS && speed >= ZB_LUNGE_RELEASE_SPEED))
            ) {
                w.phase = 'strike';
                w.strikeStartMs = nowMs;
            }
            if (w.phase === 'strike' && Math.max(0, nowMs - w.strikeStartMs) >= ZB_WINDUP_STRIKE_MS) {
                state.activeWindup = null;
                w = null;
            }
        }
    }
    let started = false;
    if (!state.activeWindup && state.windupQueue.length > 0) {
        const next = state.windupQueue.shift();
        if (next) {
            const created: ZbActiveWindup = { angle: next.angle, startMs: nowMs, phase: 'raise', strikeStartMs: 0 };
            state.activeWindup = created;
            state.windupSerial += 1;
            w = created;
            started = true;
        }
    }
    return { windup: w, started };
}

export function stepZombieBossAnim(
    state: ZombieBossAnimState,
    input: ZombieBossAnimInput,
    tune?: ZombieBossAnimTune
): ZombieBossPose {
    const dtClamped = Number.isFinite(input.dtSec) && input.dtSec > 0 ? Math.min(input.dtSec, ZB_MAX_DT_SEC) : 0;
    const nowMs = Number.isFinite(input.nowMs) ? input.nowMs : 0;
    const rot = Number.isFinite(input.rotation) ? input.rotation : 0;
    const cosR = Math.cos(rot);
    const sinR = Math.sin(rot);

    let dAlongPx = 0;
    let rawVx = 0;
    let rawVy = 0;
    let teleportedThisFrame = false;
    if (!state.hasLast || state.lastTeleportSeq !== input.teleportSeq) {
        teleportedThisFrame = true;
    } else if (dtClamped > 1e-4) {
        const dx = input.x - state.lastX;
        const dy = input.y - state.lastY;
        const dist = Math.hypot(dx, dy);
        if (dist > ZB_MAX_PLAUSIBLE_SPEED * dtClamped + ZB_FRAME_JUMP_MARGIN_PX) {
            teleportedThisFrame = true;
        } else {
            // Фаза идёт от проекции реального сдвига корпуса вдоль курса: на прямом ходу равна hypot(dx, dy),
            // а в стойке fx (наклон -4*strideHalf на фазу) сокращает движение корпуса до нуля 2D-смещения стопы.
            dAlongPx = dx * cosR + dy * sinR;
            rawVx = dx / dtClamped;
            rawVy = dy / dtClamped;
        }
    } else {
        rawVx = state.lastVx;
        rawVy = state.lastVy;
    }
    state.lastX = input.x;
    state.lastY = input.y;
    state.lastTeleportSeq = input.teleportSeq;
    state.hasLast = true;
    state.lastVx = rawVx;
    state.lastVy = rawVy;

    if (teleportedThisFrame) {
        state.smoothVx = 0;
        state.smoothVy = 0;
        state.footAnchors[0].active = false;
        state.footAnchors[1].active = false;
    } else {
        state.smoothVx += (rawVx - state.smoothVx) * 0.35;
        state.smoothVy += (rawVy - state.smoothVy) * 0.35;
    }

    const speed = Math.hypot(rawVx, rawVy);
    const forward = rawVx * cosR + rawVy * sinR;
    const lateral = -rawVx * sinR + rawVy * cosR;
    const hp = Number.isFinite(input.hp) ? input.hp : 100;
    const stage = zombieBossStageFromHp(hp);

    if (stage < 2 || speed < ZB_RUN_EXIT_SPEED) state.runModeActive = false;
    else if (speed >= ZB_RUN_ENTER_SPEED) state.runModeActive = true;

    const targetRunBlend = state.runModeActive ? 1 : 0;
    if (tune?.runBlend !== undefined && Number.isFinite(tune.runBlend)) {
        state.runBlend = clamp01(tune.runBlend);
    } else if (dtClamped > 0) {
        state.runBlend = clamp01(
            state.runBlend + (targetRunBlend - state.runBlend) * (1 - Math.exp(-dtClamped / ZB_RUN_BLEND_TAU_SEC))
        );
    }

    const rb = state.runBlend;
    const gaitParams: ZbGaitParams = {
        strideHalf: lerp(ZB_WALK_GAIT.strideHalf, ZB_RUN_GAIT.strideHalf, rb),
        fxOffset: lerp(ZB_WALK_GAIT.fxOffset, ZB_RUN_GAIT.fxOffset, rb),
        fyStance: lerp(ZB_WALK_GAIT.fyStance, ZB_RUN_GAIT.fyStance, rb),
        splayBoost: lerp(ZB_WALK_GAIT.splayBoost, ZB_RUN_GAIT.splayBoost, rb),
        liftScaleAmp: lerp(ZB_WALK_GAIT.liftScaleAmp, ZB_RUN_GAIT.liftScaleAmp, rb)
    };
    // Текущий эффективный период шага строго из текущего effective strideHalf — инвариант non-slip.
    const stridePeriodPxEff = 4 * gaitParams.strideHalf;

    if (!teleportedThisFrame && dAlongPx > 1e-6 && dtClamped > 1e-4 && speed >= ZB_GAIT_MIN_SPEED) {
        state.phaseCycles += dAlongPx / stridePeriodPxEff;
    }

    const uA = ((state.phaseCycles % 1) + 1) % 1;
    const uB = (uA + 0.5) % 1;
    const rawLegL = computeZombieBossLegPose(uA, -1, gaitParams);
    const rawLegR = computeZombieBossLegPose(uB, +1, gaitParams);

    const wantDodgeLegs =
        Math.abs(lateral) > ZB_DODGE_LEG_MIN_LATERAL && Math.abs(lateral) > ZB_DODGE_LEG_DOMINANCE * Math.abs(forward);
    const dodgeTarget = wantDodgeLegs ? 1 : 0;
    if (dtClamped > 0) {
        state.dodgeLegBlend = clamp01(
            state.dodgeLegBlend +
                (dodgeTarget - state.dodgeLegBlend) * (1 - Math.exp(-dtClamped / ZB_DODGE_LEG_TAU_SEC))
        );
    }

    // В стойке стопа закреплена в мировой точке (anchor) только в обычном ходе/беге; боковой уворот и выпад идут
    // по чистой Variant B с dodge-разлётом без якоря. Если бедро ушло от якоря так, что scale вышел из анатомического
    // диапазона (боковой снос вдоль укрытия при курсе на цель или поворот на месте), якорь отпускается и стопа переступает.
    const allowStanceAnchor = !(Math.abs(lateral) > ZB_DODGE_LEG_MIN_LATERAL || speed >= ZB_LUNGE_DETECT_SPEED);
    const legPart = (
        raw: ReturnType<typeof computeZombieBossLegPose>,
        side: -1 | 1,
        anchor: ZbFootAnchor
    ): ZbLegPartPose => {
        const lx = ZB_GAIT_BASE.hipX;
        const ly = side * ZB_GAIT_BASE.hipAbsY;
        const basePose = (): ZbLegPartPose => ({
            lx,
            ly,
            angle: raw.angleRad + side * ZB_DODGE_LEG_SPREAD_RAD * state.dodgeLegBlend,
            scale: raw.scaleFactor,
            alpha: 1,
            inStance: raw.inStance
        });
        if (!allowStanceAnchor || !raw.inStance) {
            anchor.active = false;
            return basePose();
        }
        const hipWorld = placeLocalOnBody(input.x, input.y, rot, lx, ly);
        let ax = anchor.x;
        let ay = anchor.y;
        if (!anchor.active) {
            const footLocal = placeLocalOnBody(input.x, input.y, rot, lx + raw.fx, ly + raw.fy);
            ax = footLocal.x;
            ay = footLocal.y;
        }
        const dx = ax - hipWorld.x;
        const dy = ay - hipWorld.y;
        const localX = dx * cosR + dy * sinR;
        const localY = -dx * sinR + dy * cosR;
        const nextScale = Math.hypot(localX, localY) / (ZB_GAIT_BASE.footLength * ZB_GAIT_BASE.legScale);
        if (nextScale < ZB_STANCE_ANCHOR_MIN_SCALE || nextScale > ZB_STANCE_ANCHOR_MAX_SCALE) {
            anchor.active = false;
            return basePose();
        }
        anchor.x = ax;
        anchor.y = ay;
        anchor.active = true;
        return {
            lx,
            ly,
            angle: Math.atan2(localY, localX),
            scale: nextScale,
            alpha: 1,
            inStance: true
        };
    };

    const { windup, started: windupStarted } = advanceWindup(state, nowMs, speed);

    let upperOffset = 0;
    let lowerOffset = 0;
    let armSpreadY = 0;
    let armReachX = 0;
    let headNod = 0;
    if (windup) {
        if (windup.phase === 'raise') {
            const t = easeOut((nowMs - windup.startMs) / ZB_WINDUP_RAISE_MS);
            upperOffset = ZB_ARM_RAISE_UPPER_RAD * t;
            lowerOffset = ZB_ARM_RAISE_LOWER_RAD * t;
            armSpreadY = ZB_ARM_RAISE_SPREAD_PX * t;
            headNod = -0.06 * t;
        } else if (windup.phase === 'hold') {
            upperOffset = ZB_ARM_RAISE_UPPER_RAD;
            lowerOffset = ZB_ARM_RAISE_LOWER_RAD;
            armSpreadY = ZB_ARM_RAISE_SPREAD_PX;
            headNod = -0.06;
        } else {
            const t = easeOut((nowMs - windup.strikeStartMs) / ZB_WINDUP_STRIKE_MS);
            upperOffset = lerp(ZB_ARM_RAISE_UPPER_RAD, ZB_ARM_STRIKE_UPPER_RAD, t);
            lowerOffset = lerp(ZB_ARM_RAISE_LOWER_RAD, ZB_ARM_STRIKE_LOWER_RAD, t);
            armSpreadY = lerp(ZB_ARM_RAISE_SPREAD_PX, -4, t);
            armReachX = 18 * Math.sin(Math.PI * clamp01(t));
            headNod = lerp(-0.06, 0.08, t);
        }
    } else if (stage === 4 && speed > ZB_BULL_POSE_MIN_SPEED && forward > ZB_BULL_POSE_FORWARD_RATIO * speed) {
        upperOffset = ZB_ARM_BULL_UPPER_RAD;
        lowerOffset = ZB_ARM_BULL_LOWER_RAD;
    }

    const armSwing = rb * 0.26 * Math.sin(TAU * state.phaseCycles);
    const walkSway = (1 - rb) * 0.05 * Math.sin(TAU * state.phaseCycles + 0.7);
    const breath = 0.025 * Math.sin(nowMs * 0.003);
    const armUAngle = -ZB_ARM_UPPER_LAYER.tipAngleRad + armSwing + walkSway + breath + upperOffset;
    const armLAngle = -ZB_ARM_LOWER_LAYER.tipAngleRad - armSwing - walkSway + breath + lowerOffset;
    const headAngle = 0.04 * Math.sin(nowMs * 0.0025) + headNod;

    const ex =
        ZB_HEAD_PIVOT_LOCAL.x + Math.cos(headAngle) * ZB_HEAD_EYE_LOCAL.x - Math.sin(headAngle) * ZB_HEAD_EYE_LOCAL.y;
    const ey =
        ZB_HEAD_PIVOT_LOCAL.y + Math.sin(headAngle) * ZB_HEAD_EYE_LOCAL.x + Math.cos(headAngle) * ZB_HEAD_EYE_LOCAL.y;

    const bullCharge = speed > ZB_BULL_POSE_MIN_SPEED && forward > ZB_BULL_POSE_FORWARD_RATIO * speed;

    return {
        legL: legPart(rawLegL, -1, state.footAnchors[0]),
        legR: legPart(rawLegR, +1, state.footAnchors[1]),
        torso: { lx: 0, ly: 0, angle: 0, scale: 1, alpha: 1 },
        head: { lx: ZB_HEAD_PIVOT_LOCAL.x, ly: ZB_HEAD_PIVOT_LOCAL.y, angle: headAngle, scale: 1, alpha: 1 },
        armL: {
            lx: ZB_ARM_UPPER_LAYER.pivotX + armReachX,
            ly: ZB_ARM_UPPER_LAYER.pivotY + ZB_ARM_UPPER_LAYER.side * armSpreadY,
            angle: armUAngle,
            scale: 1,
            alpha: 1
        },
        armR: {
            lx: ZB_ARM_LOWER_LAYER.pivotX + armReachX,
            ly: ZB_ARM_LOWER_LAYER.pivotY + ZB_ARM_LOWER_LAYER.side * armSpreadY,
            angle: armLAngle,
            scale: 1,
            alpha: 1
        },
        eyeLocal: { x: ex, y: ey },
        engineLocal: { x: ZB_ENGINE_LOCAL.x, y: ZB_ENGINE_LOCAL.y },
        exhaustLocal: [ZB_EXHAUST_LEFT_LOCAL, ZB_EXHAUST_RIGHT_LOCAL],
        stage,
        smokeIntervalSec: ZB_SMOKE_INTERVAL_SEC[stage],
        engineFire: stage === 4 ? (bullCharge ? ZB_ENGINE_FIRE_CHARGE_BOOST : 1) : 0,
        windupActive: windup !== null,
        windupStarted,
        vx: state.smoothVx,
        vy: state.smoothVy,
        speed,
        forward,
        lateral,
        phaseCycles: state.phaseCycles,
        runBlend: state.runBlend,
        runModeActive: state.runModeActive,
        teleportedThisFrame
    };
}

// Планировщик boss_step (liftoff стопы) и boss_dodge (фронт бокового рывка). Часы внутренние от накопленного dtSec —
// монотонные и детерминированные в тестах независимо от внешнего nowMs. SFX-слайдер применяется в GameScene.playSfx.
export function stepZombieBossSounds(state: ZombieBossAnimState, input: ZombieBossSoundInput): SoundCue[] {
    const dtMs =
        Number.isFinite(input.dtSec) && input.dtSec > 0 ? Math.min(input.dtSec, ZB_SOUND_CLOCK_MAX_DT_SEC) * 1000 : 0;
    state.soundElapsedMs += dtMs;
    const nowMs = state.soundElapsedMs;

    const uA = ((input.phaseCycles % 1) + 1) % 1;
    const uB = (uA + 0.5) % 1;
    const stanceL = uA < 0.5;
    const stanceR = uB < 0.5;
    // Wrap-proof фронт подъёма стопы (liftoff): переход stance → swing строго у одной из двух ног (u = 0.5).
    const liftoff =
        !input.teleportedThisFrame &&
        state.stanceInit &&
        ((state.prevStanceL && !stanceL) || (state.prevStanceR && !stanceR));
    state.prevStanceL = stanceL;
    state.prevStanceR = stanceR;
    state.stanceInit = true;

    if (input.teleportedThisFrame) {
        state.dashMode = 'none';
        return [];
    }

    const d = Math.hypot(input.x - input.heroX, input.y - input.heroY);
    const spatialVol = computeAdaptiveVolume(d, ZB_SOUND_MAX_DIST, ZB_SOUND_FAR_RATIO);
    const cues: SoundCue[] = [];
    const pushCue = (key: ZombieBossSoundKey, rawVol: number, rate: number): void => {
        const volume = Math.min(1, rawVol);
        if (!Number.isFinite(volume) || volume < MIN_PLAY_VOLUME || volume <= 0) return;
        if (cues.length >= ZB_MAX_SOUND_CUES_PER_FRAME) return;
        cues.push({ key, volume, rate });
    };

    const isLateral =
        Math.abs(input.lateral) > ZB_DODGE_MIN_LATERAL_SPEED &&
        Math.abs(input.lateral) > ZB_DODGE_LATERAL_DOMINANCE * Math.abs(input.forward);
    const isFastForward = !isLateral && input.speed >= ZB_FORWARD_SURGE_SPEED && input.forward >= 0.6 * input.speed;
    const isLungeSpeed = isFastForward && input.speed >= ZB_LUNGE_DETECT_SPEED;

    if (isLateral) {
        if (state.dashMode !== 'lateral' && nowMs - state.lastDodgeSoundAtMs >= ZB_DODGE_SOUND_MIN_INTERVAL_MS) {
            pushCue('boss_dodge', spatialVol * ZB_DODGE_VOLUME_FACTOR, 1.0);
            state.lastDodgeSoundAtMs = nowMs;
        }
        state.dashMode = 'lateral';
    } else if (state.dashMode === 'lunge') {
        if (!isFastForward || nowMs - state.lungeStartedAtMs >= ZB_LUNGE_MAX_DURATION_MS) {
            state.dashMode = isFastForward ? 'forward' : 'none';
        }
    } else if (isLungeSpeed) {
        // Вход в выпад: ровно один чёткий толчок старта, никаких страйд-шагов во время самого выпада.
        state.dashMode = 'lunge';
        state.lungeStartedAtMs = nowMs;
        if (nowMs - state.lastLungeSoundAtMs >= ZB_LUNGE_SOUND_MIN_INTERVAL_MS) {
            pushCue('boss_step', spatialVol * ZB_LUNGE_STEP_VOLUME, 1.0);
            state.lastLungeSoundAtMs = nowMs;
            state.lastStepSoundAtMs = nowMs;
            state.stepSoundCount += 1;
        }
    } else if (isFastForward) {
        // Бычий таран (сурж 1290..1710): толчки идут строго по liftoff ног (без отдельного гула на старте).
        state.dashMode = 'forward';
    } else {
        state.dashMode = 'none';
    }

    if (
        liftoff &&
        state.dashMode !== 'lunge' &&
        state.dashMode !== 'lateral' &&
        !isLateral &&
        input.speed > ZB_STEP_MIN_MOVE_SPEED &&
        nowMs - state.lastStepSoundAtMs >= ZB_STEP_MIN_INTERVAL_MS
    ) {
        const variant = state.stepSoundCount % 3;
        let rawVol = spatialVol * ZB_WALK_STEP_VOLUME;
        let rate = 0.92 + 0.04 * variant;
        if (state.dashMode === 'forward') {
            rawVol = spatialVol * ZB_BULL_STEP_VOLUME;
            rate = 1.02;
        } else if (input.runModeActive) {
            rawVol = spatialVol * ZB_STEP_RUN_VOLUME;
            rate = 0.94 + 0.12 * (variant / 2);
        }
        const before = cues.length;
        pushCue('boss_step', rawVol, rate);
        if (cues.length > before) {
            state.lastStepSoundAtMs = nowMs;
            state.stepSoundCount += 1;
        }
    }

    return cues;
}

// Рык босса (boss_roar): 1 раз на свежий спавн (hp ≥ 98 и слышен), 1 раз на эскалацию стадии в пределах жизни.
// Не слышный в момент события рык НЕ откладывается на будущее (maxStageSeen/spawnRoarDone уже зафиксированы).
export function stepZombieBossRoar(state: ZombieBossAnimState, input: ZombieBossRoarInput): SoundCue[] {
    const dtMs =
        Number.isFinite(input.dtSec) && input.dtSec > 0 ? Math.min(input.dtSec, ZB_SOUND_CLOCK_MAX_DT_SEC) * 1000 : 0;
    state.roarElapsedMs += dtMs;

    const hp = Number.isFinite(input.hp) ? input.hp : 100;
    const stage = zombieBossStageFromHp(hp);
    const d = Math.hypot(input.x - input.heroX, input.y - input.heroY);
    const roarVol = Math.min(1, computeAdaptiveVolume(d, ZB_ROAR_MAX_DIST, ZB_ROAR_FAR_RATIO) * ZB_ROAR_BASE_VOLUME);
    const audible = roarVol >= MIN_PLAY_VOLUME && roarVol > 0;

    if (state.roarLifeSeq !== input.teleportSeq) {
        state.roarLifeSeq = input.teleportSeq;
        state.maxStageSeen = stage;
        state.lastRoarAtMs = Number.NEGATIVE_INFINITY;
        state.spawnRoarDone = true;
        if (!input.isDead && hp >= ZB_ROAR_SPAWN_MIN_HP && audible) {
            state.lastRoarAtMs = state.roarElapsedMs;
            return [{ key: 'boss_roar', volume: roarVol, rate: 1.0 }];
        }
        return [];
    }

    if (input.isDead) return [];

    if (stage > state.maxStageSeen) {
        state.maxStageSeen = stage;
        if (state.roarElapsedMs - state.lastRoarAtMs >= ZB_ROAR_MIN_INTERVAL_MS && audible) {
            state.lastRoarAtMs = state.roarElapsedMs;
            return [{ key: 'boss_roar', volume: roarVol, rate: 1.0 }];
        }
    }
    return [];
}
