// Чистая анимация робот-босса: общий biped-шаг ног, повороты головы/торса, подвеска корпуса и планировщик robot_step.
// Без импорта Phaser — работает в Node на чистых данных PlayerState.

import { BOSS_MUZZLE_LOCAL_X, BOSS_MUZZLE_LOCAL_Y, BOSS_TURN_RAD_PER_SEC } from '../../shared/constants.ts';

import {
    angleDiffRad,
    canonicalAngle,
    createBipedState,
    placeLocalOnBody,
    stepBipedGait,
    type BipedGaitPose,
    type BipedGaitState,
    type BipedLegPose
} from './bipedGait.ts';
import { MIN_PLAY_VOLUME, computeAdaptiveVolume } from './effects.ts';
import { RB_GAIT, RB_GAIT_TUNE } from './robotBossArt.ts';

export {
    RB_ARM_L_LAYER,
    RB_ARM_R_LAYER,
    RB_BACKPACK,
    RB_EYE_LOCAL,
    RB_FX_TEXTURES,
    RB_FX_TEXTURE_KEYS,
    RB_GAIT,
    RB_GAIT_TUNE,
    RB_HEAD_LAYER,
    RB_HEAD_PIVOT_LOCAL,
    RB_LEG_LAYER,
    RB_PIVOT_LOCAL,
    RB_TORSO_LAYER
} from './robotBossArt.ts';

export { angleDiffRad, canonicalAngle, placeLocalOnBody };

export interface RobotBossAnimInput {
    x: number;
    y: number;
    rotation: number;
    teleportSeq: number;
    dtSec: number;
    back?: boolean;
}

export interface RobotBossAnimState {
    biped: BipedGaitState;
    torsoAngle: number;
    headAngle: number;
    prevAim: number;
    hasPrevAim: boolean;
    suspensionAgeMs: number;
    lastTeleportSeq: number;
    hasSeq: boolean;
}

export interface RobotBossAnimPose {
    legs: BipedLegPose[];
    legHeading: number;
    phaseCycles: number;
    torsoAngle: number;
    headAngle: number;
    torsoOmegaRadPerSec: number;
    aimJump: boolean;
    baseX: number;
    baseY: number;
    suspOffset: number;
    suspensionOffsetPx: number;
    suspensionAgeMs: number;
    teleportedThisFrame: boolean;
    lifeReset: boolean;
    vx: number;
    vy: number;
    speed: number;
    stanceEntered: [boolean, boolean];
    landed: boolean;
    forcedRelease: boolean;
}

export const ROBOT_HEAD_TAU_SEC = 0.025;
export const ROBOT_HEAD_MAX_RATE = 14;
export const ROBOT_TORSO_TAU_SEC = 0.12;
export const ROBOT_TORSO_MAX_RATE = 4.5;
export const ROBOT_TORSO_MAX_LAG_RAD = 0.2;

const SUSPENSION_DURATION_MS = 110;
const SUSPENSION_AMPLITUDE_PX = -1.5;
const REST_SUSPENSION_AGE_MS = 1e9;

export const ROBOT_STEP_MIN_MOVE_SPEED = 20;
export const ROBOT_STEP_MIN_INTERVAL_MS = 200;
export const ROBOT_STEP_SOUND_MAX_DIST = 2600;
export const ROBOT_STEP_SOUND_FAR_RATIO = 0.22;
export const ROBOT_STEP_BASE_VOLUME = 0.85;
export const ROBOT_STEP_RATES = [0.94, 1.0, 1.06] as const;

export const ROBOT_SMOKE_INTERVAL_SEC = 0.12;
export const ROBOT_SMOKE_BACK_SPEED = 75;
export const ROBOT_SMOKE_VEL_INHERIT = 0.3;
export const ROBOT_SMOKE_MAX_PER_FRAME = 4;
export const ROBOT_SMOKE_POOL_SIZE = 16;

const MAX_SOUND_DT_SEC = 0.1;

export interface RobotStepCue {
    key: 'robot_step';
    volume: number;
    rate: number;
}

export interface RobotStepSoundState {
    soundElapsedMs: number;
    lastStepSoundAtMs: number;
    stepSoundCount: number;
    hasPrevFrame: boolean;
    lastTeleportSeq: number | null;
}

export interface RobotStepSoundInput {
    dtSec: number;
    landed: boolean;
    teleportedThisFrame: boolean;
    isDead: boolean;
    speed: number;
    distToHero: number;
    stepReady: boolean;
    teleportSeq: number;
}

export function createRobotStepSoundState(): RobotStepSoundState {
    return {
        soundElapsedMs: 0,
        lastStepSoundAtMs: Number.NEGATIVE_INFINITY,
        stepSoundCount: 0,
        hasPrevFrame: false,
        lastTeleportSeq: null
    };
}

export function createRobotBossAnimState(): RobotBossAnimState {
    return {
        biped: createBipedState(),
        torsoAngle: 0,
        headAngle: 0,
        prevAim: 0,
        hasPrevAim: false,
        suspensionAgeMs: REST_SUSPENSION_AGE_MS,
        lastTeleportSeq: 0,
        hasSeq: false
    };
}

export function approachAngle(current: number, target: number, dt: number, tau: number, maxRate: number): number {
    const diff = angleDiffRad(current, target);
    if (dt <= 0 || diff === 0) return current;
    const step = diff * (1 - Math.exp(-dt / tau));
    const maxStep = maxRate * dt;
    const clamped = Math.min(maxStep, Math.max(-maxStep, step));
    return canonicalAngle(current + clamped);
}

// Отрицательное смещение по локальному +X торса после касания стопы: короткий весовой откат корпуса на 1.5 px за 110 мс.
export function computeRobotSuspensionOffsetPx(ageMs: number): number {
    if (ageMs < 0 || ageMs >= SUSPENSION_DURATION_MS) return 0;
    const v = SUSPENSION_AMPLITUDE_PX * Math.sin((Math.PI * ageMs) / SUSPENSION_DURATION_MS);
    return v === 0 ? 0 : v;
}

// Мировая позиция дула серверной оси sign (-1 = верхний/-Y = левая armL, +1 = нижний/+Y = правая armR).
export function bossMuzzlePosition(x: number, y: number, angle: number, sign: -1 | 1): { x: number; y: number } {
    const ly = sign * BOSS_MUZZLE_LOCAL_Y;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    return { x: x + c * BOSS_MUZZLE_LOCAL_X - ly * s, y: y + s * BOSS_MUZZLE_LOCAL_X + ly * c };
}

export function stepRobotBossAnim(state: RobotBossAnimState, input: RobotBossAnimInput): RobotBossAnimPose {
    const lifeReset = !state.hasSeq || input.teleportSeq !== state.lastTeleportSeq;
    state.hasSeq = true;
    state.lastTeleportSeq = input.teleportSeq;

    const gait: BipedGaitPose = stepBipedGait(
        state.biped,
        {
            x: input.x,
            y: input.y,
            rotation: input.rotation,
            teleportSeq: input.teleportSeq,
            dtSec: input.dtSec,
            back: input.back
        },
        RB_GAIT,
        RB_GAIT_TUNE
    );

    const dt = Number.isFinite(input.dtSec) && input.dtSec > 0 ? input.dtSec : 0;
    const aim = input.rotation;
    const aimDelta = state.hasPrevAim ? Math.abs(angleDiffRad(state.prevAim, aim)) : 0;
    const aimJump =
        gait.teleportedThisFrame ||
        !state.hasPrevAim ||
        lifeReset ||
        aimDelta > BOSS_TURN_RAD_PER_SEC * dt + 0.15 ||
        (dt <= 1e-4 && aimDelta > 0);

    const prevTorsoAngleBefore = state.torsoAngle;
    let torsoAngle: number;
    let headAngle: number;
    let torsoOmegaRadPerSec: number;

    if (aimJump) {
        // Телепорт/ретаргет-скачок/первый кадр: синхронно без кручения и без звука сервопривода.
        torsoAngle = aim;
        headAngle = aim;
        torsoOmegaRadPerSec = 0;
    } else {
        headAngle = approachAngle(state.headAngle, aim, dt, ROBOT_HEAD_TAU_SEC, ROBOT_HEAD_MAX_RATE);
        const nt = approachAngle(state.torsoAngle, aim, dt, ROBOT_TORSO_TAU_SEC, ROBOT_TORSO_MAX_RATE);
        const lag = Math.min(ROBOT_TORSO_MAX_LAG_RAD, Math.max(-ROBOT_TORSO_MAX_LAG_RAD, angleDiffRad(nt, aim)));
        torsoAngle = canonicalAngle(aim - lag);
        torsoOmegaRadPerSec = dt > 1e-4 ? Math.abs(angleDiffRad(prevTorsoAngleBefore, torsoAngle)) / dt : 0;
    }

    state.torsoAngle = torsoAngle;
    state.headAngle = headAngle;
    state.prevAim = aim;
    state.hasPrevAim = true;

    if (gait.teleportedThisFrame) {
        state.suspensionAgeMs = REST_SUSPENSION_AGE_MS;
    } else {
        state.suspensionAgeMs += Math.min(MAX_SOUND_DT_SEC, dt) * 1000;
        if (gait.landed) state.suspensionAgeMs = 0;
    }
    const suspOffset = computeRobotSuspensionOffsetPx(state.suspensionAgeMs);
    const baseX = input.x + Math.cos(torsoAngle) * suspOffset;
    const baseY = input.y + Math.sin(torsoAngle) * suspOffset;

    return {
        legs: gait.legs,
        legHeading: gait.legHeading,
        phaseCycles: gait.phaseCycles,
        torsoAngle,
        headAngle,
        torsoOmegaRadPerSec,
        aimJump,
        baseX,
        baseY,
        suspOffset,
        suspensionOffsetPx: suspOffset,
        suspensionAgeMs: state.suspensionAgeMs,
        teleportedThisFrame: gait.teleportedThisFrame,
        lifeReset,
        vx: gait.vx,
        vy: gait.vy,
        speed: gait.speed,
        stanceEntered: gait.stanceEntered,
        landed: gait.landed,
        forcedRelease: gait.forcedRelease
    };
}

// Звук шага ровно на фронт постановки стопы (pose.landed), без звука на отрыве, первом кадре и телепорте.
// Планировщик НЕ умножает sfxVolumeScale — множитель SFX-слайдера применит GameScene.playSfx ровно один раз.
export function stepRobotBossSounds(state: RobotStepSoundState, input: RobotStepSoundInput): RobotStepCue[] {
    const dt = Number.isFinite(input.dtSec) ? Math.min(MAX_SOUND_DT_SEC, Math.max(0, input.dtSec)) : 0;
    state.soundElapsedMs += dt * 1000;

    const seqReset = state.lastTeleportSeq !== input.teleportSeq;
    if (seqReset) {
        state.stepSoundCount = 0;
        state.lastStepSoundAtMs = Number.NEGATIVE_INFINITY;
        state.lastTeleportSeq = input.teleportSeq;
        state.hasPrevFrame = false;
    }

    const nowMs = state.soundElapsedMs;
    const cues: RobotStepCue[] = [];
    if (
        input.landed &&
        !input.teleportedThisFrame &&
        !input.isDead &&
        state.hasPrevFrame &&
        !seqReset &&
        input.stepReady &&
        input.speed >= ROBOT_STEP_MIN_MOVE_SPEED &&
        nowMs - state.lastStepSoundAtMs >= ROBOT_STEP_MIN_INTERVAL_MS - 1e-6
    ) {
        const spatial = computeAdaptiveVolume(input.distToHero, ROBOT_STEP_SOUND_MAX_DIST, ROBOT_STEP_SOUND_FAR_RATIO);
        const volume = Math.min(1, Math.max(0, spatial * ROBOT_STEP_BASE_VOLUME * (input.speed >= 170 ? 1 : 0.88)));
        if (volume >= MIN_PLAY_VOLUME) {
            cues.push({
                key: 'robot_step',
                volume,
                rate: ROBOT_STEP_RATES[state.stepSoundCount % ROBOT_STEP_RATES.length]
            });
        }
    }

    // Таймер и счётчик взводятся только при реально добавленном cue (≤ 4 за кадр соблюдено: фронт один — ≤ 1 cue).
    if (cues.length > 0) {
        state.lastStepSoundAtMs = nowMs;
        state.stepSoundCount += 1;
    }
    state.hasPrevFrame = true;
    return cues;
}
