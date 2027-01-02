import { MIN_PLAY_VOLUME, computeAdaptiveVolume } from './effects.ts';
import type { BossStage } from './zombieBossAnim.ts';

// Pure zombie boss stage heartbeat scheduler without a Phaser import (tested in Node with a mock manager).
// The 450 ms crossfade uses accumulated dtSec (elapsedMs), deterministic and independent of system clock jumps.

export type HeartTrackKey = 'boss_heart_ok' | 'boss_heart_high' | 'boss_heart_fire';

export interface HeartLoopSoundLike {
    play(): unknown;
    stop(): unknown;
    setVolume(volume: number): unknown;
    destroy(): void;
}

export interface HeartSoundManagerLike {
    add(key: string, config: { loop: boolean; volume: number }): HeartLoopSoundLike | null;
}

export const ZB_HEART_VOLUME = 0.95;
export const ZB_HEART_CROSSFADE_MS = 450;
export const ZB_HEART_MAX_DIST = 1800;
export const ZB_HEART_FAR_RATIO = 0.25;

export const HEART_TRACK_GAIN: Readonly<Record<HeartTrackKey, number>> = {
    boss_heart_ok: 1.0,
    boss_heart_high: 0.85,
    boss_heart_fire: 0.8
};

const HEART_MAX_DT_SEC = 0.25;
const HEART_SET_VOLUME_EPS = 1e-4;

export interface HeartVoice {
    handle: HeartLoopSoundLike;
    key: HeartTrackKey;
    role: 'main' | 'out';
    startedAtMs: number;
    startVol: number;
    startScale: number;
    lastVol: number;
    lastScale: number;
}

export interface ZombieBossHeartState {
    elapsedMs: number;
    voices: HeartVoice[];
}

export interface ZombieBossHeartParams {
    active: boolean;
    stage: BossStage | number;
    distPx: number;
    dtSec: number;
    sfxVolumeScale: number;
    audioUnlocked: boolean;
}

export function createZombieBossHeartState(): ZombieBossHeartState {
    return { elapsedMs: 0, voices: [] };
}

export function heartTrackForStage(stage: BossStage | number): HeartTrackKey {
    return stage <= 1 ? 'boss_heart_ok' : stage === 4 ? 'boss_heart_fire' : 'boss_heart_high';
}

function applyVolume(voice: HeartVoice, volume: number): void {
    const v = Math.min(1, Math.max(0, Number.isFinite(volume) ? volume : 0));
    if (Math.abs(v - voice.lastVol) > HEART_SET_VOLUME_EPS) {
        voice.handle.setVolume(v);
        voice.lastVol = v;
    }
}

// Stop and destroy a voice exactly once; called only when removing it from state.voices.
function killVoice(voice: HeartVoice): void {
    voice.handle.stop();
    voice.handle.destroy();
}

function removeOutgoingNow(state: ZombieBossHeartState): void {
    let write = 0;
    for (let i = 0; i < state.voices.length; i++) {
        const v = state.voices[i];
        if (v.role === 'out') killVoice(v);
        else state.voices[write++] = v;
    }
    state.voices.length = write;
}

function startMainVoice(
    manager: HeartSoundManagerLike,
    state: ZombieBossHeartState,
    track: HeartTrackKey,
    sfxScale: number
): void {
    const handle = manager.add(track, { loop: true, volume: 0 });
    if (!handle) return;
    handle.play();
    handle.setVolume(0);
    state.voices.push({
        handle,
        key: track,
        role: 'main',
        startedAtMs: state.elapsedMs,
        startVol: 0,
        startScale: sfxScale,
        lastVol: 0,
        lastScale: sfxScale
    });
}

// Idempotently stop and clean up all live instances (called from ZombieBossView.destroy()).
export function stopZombieBossHeart(state: ZombieBossHeartState): void {
    for (let i = 0; i < state.voices.length; i++) killVoice(state.voices[i]);
    state.voices.length = 0;
}

export function stepZombieBossHeart(
    manager: HeartSoundManagerLike,
    state: ZombieBossHeartState,
    params: ZombieBossHeartParams
): void {
    const dtMs =
        Number.isFinite(params.dtSec) && params.dtSec > 0 ? Math.min(params.dtSec, HEART_MAX_DT_SEC) * 1000 : 0;
    state.elapsedMs += dtMs;

    const track = heartTrackForStage(params.stage);
    const sfxScale = Number.isFinite(params.sfxVolumeScale) ? Math.min(1, Math.max(0, params.sfxVolumeScale)) : 0;
    const spatial = computeAdaptiveVolume(params.distPx, ZB_HEART_MAX_DIST, ZB_HEART_FAR_RATIO);
    const targetVol = Math.min(1, Math.max(0, ZB_HEART_VOLUME * HEART_TRACK_GAIN[track] * spatial * sfxScale));

    const silent =
        !params.active ||
        !params.audioUnlocked ||
        sfxScale <= 0 ||
        params.distPx > ZB_HEART_MAX_DIST ||
        spatial <= 0 ||
        targetVol < MIN_PLAY_VOLUME;

    if (silent) {
        // Fade all live voices smoothly to 0 over 450 ms, then stop+destroy; do not start new voices in silence.
        for (const v of state.voices) {
            if (v.role !== 'out') {
                v.role = 'out';
                v.startVol = v.lastVol;
                v.startScale = v.lastScale;
                v.startedAtMs = state.elapsedMs;
            }
        }
    } else {
        let main: HeartVoice | undefined;
        for (const v of state.voices) {
            if (v.role === 'main') {
                main = v;
                break;
            }
        }

        if (main && main.key !== track) {
            // A new transition before the previous crossfade ends immediately stops outgoing tails → at most 2 voices at once.
            removeOutgoingNow(state);
            main.role = 'out';
            main.startVol = main.lastVol;
            main.startScale = main.lastScale;
            main.startedAtMs = state.elapsedMs;
            startMainVoice(manager, state, track, sfxScale);
        } else if (!main) {
            removeOutgoingNow(state);
            startMainVoice(manager, state, track, sfxScale);
        }
    }

    // Single reverse pass over voices: main approaches current targetVol * p, tails approach startVol * (1 - p) and are removed at p >= 1.
    for (let i = state.voices.length - 1; i >= 0; i--) {
        const v = state.voices[i];
        const p = Math.min(1, Math.max(0, (state.elapsedMs - v.startedAtMs) / ZB_HEART_CROSSFADE_MS));
        if (v.role === 'out' && p >= 1) {
            killVoice(v);
            state.voices.splice(i, 1);
        } else if (v.role === 'main') {
            applyVolume(v, targetVol * p);
            v.lastScale = sfxScale;
        } else {
            // Tail follows the current SFX slider; at 0% or with locked audio, volume immediately becomes 0 (no audible tail).
            const scaleRatio = params.audioUnlocked && sfxScale > 0 && v.startScale > 0 ? sfxScale / v.startScale : 0;
            applyVolume(v, v.startVol * (1 - p) * scaleRatio);
        }
    }
}
