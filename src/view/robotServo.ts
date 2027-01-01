// Чистый управляемый планировщик петли сервопривода поворота робота (`robot_turn`).
// Без импорта Phaser: работает через узкий адаптер менеджера звука, детерминирован на накопленном dtSec.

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

// Останавливает и уничтожает ровно один раз handle; ссылка в state обнуляется ДО вызовов наружу.
function killHandle(handle: ServoLoopSoundLike): void {
    try {
        handle.stop();
    } catch {
        // Игнорируем ошибки чужого handle при остановке — destroy всё равно выполняется.
    }
    try {
        handle.destroy();
    } catch {
        // Повторный вызов не допускается обнулением ссылки выше.
    }
}

// Идемпотентная остановка голоса сервопривода (единственный владелец голоса — владелец RobotTurnServoState).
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

    // Hard stop до сглаживания: мгновенное гашение без хвоста; nextStartMs сохраняется при краткой блокировке.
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

    // Исчезновение звука извне: не трогаем уже уничтоженный handle повторно, ограничиваем повтор как при отказе.
    if (state.voice && isHandleExternallyGone(state.voice)) {
        state.voice = null;
        state.gain = 0;
        state.lastVolume = 0;
        state.nextStartMs = state.elapsedMs + ROBOT_TURN_FAILURE_RETRY_DELAY_MS;
    }

    // Гистерезис вращения ROBOT_TURN_EXIT_OMEGA..ROBOT_TURN_ENTER_OMEGA рад/с (нормировка громкости — прежняя REF).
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

    // Без голоса: dt = 0 не запускает; нужны rawTarget > 0, достаточная итоговая громкость и истечение запрета повтора.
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
            // Исключение setVolume на старте: останавливаем и уничтожаем handle, ограничиваем повтор 500 мс.
            state.voice = handle;
            stopRobotTurnServo(state);
            state.gain = 0;
            state.nextStartMs = state.elapsedMs + ROBOT_TURN_FAILURE_RETRY_DELAY_MS;
        }
        return;
    }

    // Отказ старта: обнуляем ссылку до stop/destroy, уничтожаем полученный handle один раз, запрет повтора 500 мс.
    state.voice = null;
    if (handle) killHandle(handle);
    state.gain = 0;
    state.lastVolume = 0;
    state.nextStartMs = state.elapsedMs + ROBOT_TURN_FAILURE_RETRY_DELAY_MS;
}
