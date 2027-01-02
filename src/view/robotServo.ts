// Pure controlled scheduler for the robot turn servo loop (`robot_turn`).
// No Phaser import: uses a narrow sound manager adapter and is deterministic from accumulated dtSec.

import { MIN_PLAY_VOLUME, computeAdaptiveVolume } from './effects.ts';

export interface ServoLoopSoundLike {
    play(): unknown;
    stop(): unknown;
    setVolume(v: number): unknown;
    destroy(): void;
}

export interface ServoSoundManagerLike {
    add(key: string, config: { loop: boolean; volume: number }): ServoLoopSoundLike | null;
}

export interface RobotTurnServoState {
    voice: ServoLoopSoundLike | null;
    elapsedMs: number;
    nextStartMs: number;
    gain: number;
    turning: boolean;
    lastVolume: number;
}

export interface RobotTurnServoInput {
    dtSec: number;
    torsoOmegaRadPerSec: number;
    distPx: number;
    sfxVolumeScale: number;
    audioUnlocked: boolean;
    keyReady: boolean;
    aimJump: boolean;
    teleported: boolean;
    isDead: boolean;
    destroyed?: boolean;
}

export const ROBOT_TURN_AUDIO_KEY = 'robot_turn';
export const ROBOT_TURN_ENTER_OMEGA = 0.35;
export const ROBOT_TURN_EXIT_OMEGA = 0.2;
export const ROBOT_TURN_GAIN_REF_OMEGA = 3.6;
export const ROBOT_TURN_BASE_GAIN = 0.8;
export const ROBOT_TURN_SOUND_MAX_DIST = 2400;
export const ROBOT_TURN_SOUND_FAR_RATIO = 0.2;
export const ROBOT_TURN_ATTACK_TAU_SEC = 0.035;
export const ROBOT_TURN_RELEASE_TAU_SEC = 0.05;
export const ROBOT_TURN_RELEASE_RESTART_DELAY_MS = 150;
export const ROBOT_TURN_FAILURE_RETRY_DELAY_MS = 500;

const MAX_DT_SEC = 0.1;
const VOLUME_EPS = 1e-4;
const TIME_EPS_MS = 1e-6;
const MIN_RAW_TARGET_TO_STOP = 0.01;

export function createRobotTurnServoState(): RobotTurnServoState {
    return {
        voice: null,
        elapsedMs: 0,
        nextStartMs: 0,
        gain: 0,
        turning: false,
        lastVolume: 0
    };
}

// Stop and destroy the handle exactly once; clear the state reference BEFORE external calls.
function killHandle(handle: ServoLoopSoundLike): void {
    try {
        handle.stop();
    } catch {
        // Ignore errors stopping an external handle; destroy still runs.
    }
    try {
        handle.destroy();
    } catch {
        // Clearing the reference above prevents a second call.
    }
}

// Idempotently stop the servo voice (the owner of RobotTurnServoState is its sole owner).
export function stopRobotTurnServo(state: RobotTurnServoState): void {
    const handle = state.voice;
    state.voice = null;
    state.lastVolume = 0;
    if (handle) killHandle(handle);
}

function isHandleExternallyGone(handle: ServoLoopSoundLike): boolean {
    const raw = handle as unknown as { pendingRemove?: boolean };
    return raw.pendingRemove === true;
}

export function stepRobotTurnServo(
    manager: ServoSoundManagerLike,
    state: RobotTurnServoState,
    input: RobotTurnServoInput
): void {
    const dt = Number.isFinite(input.dtSec) ? Math.min(MAX_DT_SEC, Math.max(0, input.dtSec)) : 0;
    state.elapsedMs += dt * 1000;

    const omega = Math.abs(Number.isFinite(input.torsoOmegaRadPerSec) ? input.torsoOmegaRadPerSec : 0);
    const sfxScale = Number.isFinite(input.sfxVolumeScale) ? Math.min(1, Math.max(0, input.sfxVolumeScale)) : 0;

    // Hard stop before smoothing: silence immediately without a tail; preserve nextStartMs during a brief lock.
    const hardStop =
        input.aimJump ||
        input.teleported ||
        input.isDead ||
        !input.audioUnlocked ||
        !input.keyReady ||
        sfxScale <= 0 ||
        input.destroyed === true;
    if (hardStop) {
        state.gain = 0;
        state.turning = false;
        stopRobotTurnServo(state);
        return;
    }

    // Sound removed externally: do not touch the destroyed handle again; throttle retry as on failure.
    if (state.voice && isHandleExternallyGone(state.voice)) {
        state.voice = null;
        state.gain = 0;
        state.lastVolume = 0;
        state.nextStartMs = state.elapsedMs + ROBOT_TURN_FAILURE_RETRY_DELAY_MS;
    }

    // Rotation hysteresis ROBOT_TURN_EXIT_OMEGA..ROBOT_TURN_ENTER_OMEGA rad/s (volume normalization uses the existing REF).
    if (omega >= ROBOT_TURN_ENTER_OMEGA) state.turning = true;
    else if (omega < ROBOT_TURN_EXIT_OMEGA) state.turning = false;

    const rawTarget = state.turning
        ? Math.min(
              1,
              ROBOT_TURN_BASE_GAIN *
                  computeAdaptiveVolume(input.distPx, ROBOT_TURN_SOUND_MAX_DIST, ROBOT_TURN_SOUND_FAR_RATIO) *
                  Math.min(1, omega / ROBOT_TURN_GAIN_REF_OMEGA)
          )
        : 0;

    const tau = rawTarget > state.gain ? ROBOT_TURN_ATTACK_TAU_SEC : ROBOT_TURN_RELEASE_TAU_SEC;
    state.gain += (rawTarget - state.gain) * (1 - Math.exp(-dt / tau));
    if (state.gain < 0) state.gain = 0;

    const targetFinal = Math.min(1, Math.max(0, state.gain * sfxScale));

    if (state.voice) {
        if (rawTarget === 0 && state.gain < MIN_RAW_TARGET_TO_STOP) {
            stopRobotTurnServo(state);
            state.nextStartMs = state.elapsedMs + ROBOT_TURN_RELEASE_RESTART_DELAY_MS;
            return;
        }
        if (Math.abs(targetFinal - state.lastVolume) > VOLUME_EPS) {
            try {
                state.voice.setVolume(targetFinal);
                state.lastVolume = targetFinal;
            } catch {
                stopRobotTurnServo(state);
                state.gain = 0;
                state.nextStartMs = state.elapsedMs + ROBOT_TURN_FAILURE_RETRY_DELAY_MS;
            }
        }
        return;
    }

    // Without a voice, dt = 0 cannot start one; require rawTarget > 0, sufficient final volume and an expired retry delay.
    if (dt <= 0) return;
    if (!(rawTarget > 0) || targetFinal < MIN_PLAY_VOLUME || state.elapsedMs + TIME_EPS_MS < state.nextStartMs) return;

    let handle: ServoLoopSoundLike | null = null;
    let started = false;
    try {
        handle = manager.add(ROBOT_TURN_AUDIO_KEY, { loop: true, volume: 0 });
        if (handle) {
            const played = handle.play();
            if (played !== false) started = true;
        }
    } catch {
        started = false;
    }

    if (started && handle) {
        try {
            handle.setVolume(targetFinal);
            state.voice = handle;
            state.lastVolume = targetFinal;
        } catch {
            // setVolume threw on start: stop and destroy the handle, then delay retry by 500 ms.
            state.voice = handle;
            stopRobotTurnServo(state);
            state.gain = 0;
            state.nextStartMs = state.elapsedMs + ROBOT_TURN_FAILURE_RETRY_DELAY_MS;
        }
        return;
    }

    // Start failed: clear the reference before stop/destroy, destroy the handle once, and delay retry by 500 ms.
    state.voice = null;
    if (handle) killHandle(handle);
    state.gain = 0;
    state.lastVolume = 0;
    state.nextStartMs = state.elapsedMs + ROBOT_TURN_FAILURE_RETRY_DELAY_MS;
}
