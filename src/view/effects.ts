import type Phaser from 'phaser';

import {
    ADAPTIVE_VOLUME_KNEE_RATIO,
    BOSS_ID,
    DEFAULT_VIEW_RADIUS,
    IMPACT_BOSS_STRIKE_INTERVAL_MS,
    IMPACT_CONCRETE_INTERVAL_MS,
    IMPACT_CONCRETE_VOLUME,
    IMPACT_FLESH_INTERVAL_MS,
    IMPACT_FLESH_VOLUME,
    IMPACT_METAL_INTERVAL_MS,
    IMPACT_METAL_VOLUME,
    IMPACT_SOUND_FAR_RATIO,
    IMPACT_SOUND_MAX_DIST,
    IMPACT_WOOD_INTERVAL_MS,
    HORDE_ROAR_DELAY_MS,
    IMPACT_WOOD_VOLUME,
    ZOMBIE_AGGRO_SCREAM_INTERVAL_MS,
    ZOMBIE_SCREAM_FAR_RATIO,
    ZOMBIE_SCREAM_MAX_HEAR_DIST,
    ZOMBIE_SCREAM_VOLUME,
    isZombieId
} from '../../shared/constants.ts';
import type { GameEvent, ImpactSurface, PlayerState, SelfState } from '../../shared/protocol.ts';
import { WEAPONS, type WeaponId } from '../../shared/weapons.ts';
import type { FlashManager } from '../core/FlashManager.ts';

import type { EffectsManager } from './effectsManager.ts';

export const SHOT_AUDIBLE_RADIUS = 2200;
export const EXPLOSION_AUDIBLE_RADIUS = 2500;
export const EXPLOSION_SHAKE_RADIUS = 1800;
export const MIN_PLAY_VOLUME = 0.05;
export const DAMAGE_SOUND_INTERVAL_MS = 200;

export type ExplosionFeedback = { play: boolean; volume: number; shakeIntensity: number; shakeMs: number };

export function computeShotVolume(distance: number, interestRadius: number): number {
    if (!Number.isFinite(distance) || distance < 0) return 0;
    if (distance >= Math.min(SHOT_AUDIBLE_RADIUS, interestRadius)) return 0;
    const volume = Math.max(0, Math.min(1, 1 - distance / SHOT_AUDIBLE_RADIUS));
    return volume >= MIN_PLAY_VOLUME ? volume : 0;
}

// Smooth adaptive volume without a 2200 px cap: 1 at d ≤ 0, linear to farRatio at 0.85*maxDist, then to 0 at maxDist.
export function computeAdaptiveVolume(distPx: number, maxDistPx: number, farRatio: number): number {
    if (!Number.isFinite(distPx) || !Number.isFinite(maxDistPx) || maxDistPx <= 0) return 0;
    if (distPx >= maxDistPx) return 0;
    if (distPx <= 0) return 1;
    const knee = ADAPTIVE_VOLUME_KNEE_RATIO * maxDistPx;
    const far = Math.max(0, Math.min(1, farRatio));
    if (distPx <= knee) {
        return 1 - (1 - far) * (distPx / knee);
    }
    return far * (1 - (distPx - knee) / (maxDistPx - knee));
}

export function computeExplosionFeedback(
    distance: number,
    onScreen: boolean,
    interestRadius = EXPLOSION_AUDIBLE_RADIUS
): ExplosionFeedback {
    const d = Number.isFinite(distance) ? Math.max(0, distance) : Number.MAX_SAFE_INTEGER;
    const volume = Math.max(0, Math.min(1, 1 - d / EXPLOSION_AUDIBLE_RADIUS));
    const play = d < Math.min(EXPLOSION_AUDIBLE_RADIUS, interestRadius) && volume >= MIN_PLAY_VOLUME;
    const shakeIntensity = onScreen && d < EXPLOSION_SHAKE_RADIUS ? 0.008 * (1 - d / EXPLOSION_SHAKE_RADIUS) : 0;
    return { play, volume: play ? volume : 0, shakeIntensity, shakeMs: 400 };
}

// Do not cull mocks without a valid worldView (or numeric x/y/width/height), preserving existing behavior.
export function isInPaddedWorldView(scene: Phaser.Scene, x: number, y: number, pad: number): boolean {
    const wv = scene.cameras?.main?.worldView;
    if (
        !wv ||
        !Number.isFinite(wv.x) ||
        !Number.isFinite(wv.y) ||
        !Number.isFinite(wv.width) ||
        !Number.isFinite(wv.height)
    ) {
        return true;
    }
    return x >= wv.x - pad && x <= wv.x + wv.width + pad && y >= wv.y - pad && y <= wv.y + wv.height + pad;
}

export function isBloodExplosionEvent(event: GameEvent): boolean {
    return event.type === 'explosion' && event.kind === 'blood';
}

// Check that sound is present in game.cache.audio and playable via play/add on the active backend.
// Old test mocks without a cache property count as loaded (adapter backward compatibility).
// WebAudio cache values are AudioBuffers; HTML5 Audio values are tag arrays (a touch-locked tag has dataset.locked === 'true').
export function isSfxCached(
    scene: {
        cache?: { audio?: { exists(k: string): boolean; get?(k: string): unknown } | null } | null;
    },
    key: string
): boolean {
    if (!('cache' in scene)) return true;
    const audio = scene.cache?.audio;
    if (!audio || typeof audio.exists !== 'function' || !audio.exists(key)) return false;
    if (!audio.get) return true;
    const item: unknown = audio.get(key);
    if (!Array.isArray(item)) return item !== null && item !== undefined;
    return item.length > 0 && item.every((tag: HTMLAudioElement) => tag.dataset?.locked !== 'true' && !tag.error);
}

export function playServerEventsFeedback(
    scene: Phaser.Scene,
    events: readonly GameEvent[],
    heroPos: { x: number; y: number },
    selfId: string | null,
    flashManager: FlashManager,
    onSelfDamaged: () => void,
    effects?: EffectsManager,
    sfxVolumeScale = 1
): void {
    const soundScale = Number.isFinite(sfxVolumeScale) ? Math.max(0, Math.min(1, sfxVolumeScale)) : 1;
    for (const event of events) {
        if (event.type === 'playerShot') {
            const spec = WEAPONS[event.weaponId];
            const volume =
                computeShotVolume(Math.hypot(event.x - heroPos.x, event.y - heroPos.y), DEFAULT_VIEW_RADIUS) *
                soundScale;
            if (volume > 0 && isSfxCached(scene, spec.sound)) scene.sound.play(spec.sound, { volume });
            if (isInPaddedWorldView(scene, event.x, event.y, spec.flashRadius)) {
                flashManager.createShotFlash(event.x, event.y, event.angle, spec.flashRadius);
            }
            if (event.playerId === selfId) scene.cameras.main.shake(spec.shakeMs, spec.shakeIntensity);
        } else if (event.type === 'explosion') {
            // The zombie boss blood death explosion is rendered and sounded separately (without fireball or barrel_explosion).
            if (event.kind === 'blood') continue;
            if (isInPaddedWorldView(scene, event.x, event.y, event.radius)) {
                const sprite = scene.add
                    .sprite(event.x, event.y, 'explosion', 'explosion_1')
                    .setScale((event.radius * 2) / 64)
                    .setDepth(5);
                sprite.once('animationcomplete', () => sprite.destroy());
                sprite.play('explosion');
            }
            const fb = computeExplosionFeedback(
                Math.hypot(event.x - heroPos.x, event.y - heroPos.y),
                scene.cameras.main.worldView.contains(event.x, event.y),
                DEFAULT_VIEW_RADIUS
            );
            if (fb.play && soundScale > 0 && isSfxCached(scene, 'barrel_explosion')) {
                scene.sound.play('barrel_explosion', { volume: fb.volume * soundScale });
            }
            if (fb.shakeIntensity > 0) scene.cameras.main.shake(fb.shakeMs, fb.shakeIntensity);
        } else if (event.type === 'playerDamaged' && event.id === selfId) {
            onSelfDamaged();
        }
    }
    const fxEvents = events.some(isBloodExplosionEvent) ? events.filter((e) => !isBloodExplosionEvent(e)) : events;
    effects?.handleEvents(fxEvents, heroPos, selfId);
}

export function computeDamageSoundVolume(
    events: readonly GameEvent[],
    heroPos: { x: number; y: number },
    selfId: string | null,
    interestRadius = DEFAULT_VIEW_RADIUS
): number {
    let best = 0;
    for (const event of events) {
        if (event.type !== 'playerDamaged') continue;
        const volume =
            event.id === selfId
                ? 1
                : computeShotVolume(Math.hypot(event.x - heroPos.x, event.y - heroPos.y), interestRadius);
        if (volume > best) best = volume;
    }
    return best;
}

// Shotgun/AR produce a batch of playerDamaged events per snapshot: play at most one damage clip, no more often than the interval.
export function stepDamageSound(
    lastPlayedAtMs: number,
    nowMs: number,
    events: readonly GameEvent[],
    heroPos: { x: number; y: number },
    selfId: string | null,
    selfDead: boolean
): { play: boolean; volume: number; lastPlayedAtMs: number } {
    if (selfDead) return { play: false, volume: 0, lastPlayedAtMs };
    const volume = computeDamageSoundVolume(events, heroPos, selfId);
    if (volume <= 0 || nowMs - lastPlayedAtMs < DAMAGE_SOUND_INTERVAL_MS) {
        return { play: false, volume: 0, lastPlayedAtMs };
    }
    return { play: true, volume, lastPlayedAtMs: nowMs };
}

export interface ImpactSoundFields {
    flesh: number;
    metal: number;
    wood: number;
    concrete: number;
}

export interface ImpactSoundState {
    lastAtMs: ImpactSoundFields;
    playCount: ImpactSoundFields;
    bossStrikeAtMs: number;
    bossStrikeCount: number;
    selfBulletAtMs: number;
    selfBulletCount: number;
}

export function initialImpactSoundState(): ImpactSoundState {
    return {
        lastAtMs: {
            flesh: Number.NEGATIVE_INFINITY,
            metal: Number.NEGATIVE_INFINITY,
            wood: Number.NEGATIVE_INFINITY,
            concrete: Number.NEGATIVE_INFINITY
        },
        playCount: { flesh: 0, metal: 0, wood: 0, concrete: 0 },
        bossStrikeAtMs: Number.NEGATIVE_INFINITY,
        bossStrikeCount: 0,
        selfBulletAtMs: Number.NEGATIVE_INFINITY,
        selfBulletCount: 0
    };
}

const IMPACT_SURFACE_ORDER = ['flesh', 'metal', 'wood', 'concrete'] as const satisfies readonly ImpactSurface[];
const IMPACT_INTERVAL_MS: ImpactSoundFields = {
    flesh: IMPACT_FLESH_INTERVAL_MS,
    metal: IMPACT_METAL_INTERVAL_MS,
    wood: IMPACT_WOOD_INTERVAL_MS,
    concrete: IMPACT_CONCRETE_INTERVAL_MS
};
const IMPACT_VOLUME: ImpactSoundFields = {
    flesh: IMPACT_FLESH_VOLUME,
    metal: IMPACT_METAL_VOLUME,
    wood: IMPACT_WOOD_VOLUME,
    concrete: IMPACT_CONCRETE_VOLUME
};
const IMPACT_SOUND_KEY: Record<ImpactSurface, string> = {
    flesh: 'impact_flesh',
    metal: 'impact_metal',
    wood: 'impact_wood',
    concrete: 'impact_concrete'
};
const IMPACT_RATES = [0.96, 1.04, 1, 0.92, 1.08] as const;

// A boss strike on a player (id BOSS_ID, flesh without damage and not bullet piercing) uses a separate channel from bullet flesh.
function isBossStrikeImpact(ev: GameEvent): boolean {
    return (
        ev.type === 'impact' &&
        ev.id === BOSS_ID &&
        ev.surface === 'flesh' &&
        ev.damage === undefined &&
        ev.pierce !== true
    );
}

// Up to one sound per surface per snapshot (nearest to the listener), with independent throttling and deterministic rate.
// Other flesh impacts (id ≠ selfId, except boss strikes) use the shared lastAtMs.flesh pool; own flesh (id === selfId)
// is excluded so it does not mix with other hits or play twice per snapshot, and uses the selfBullet channel below.
// A bullet hitting our hero (id === selfId, surface === 'flesh', including pierce) plays impact_flesh (as for zombies)
// in addition to the stepDamageSound voice through its own selfBulletAtMs timer (IMPACT_FLESH_INTERVAL_MS, ≤ 1 per snapshot):
// neither other flesh bullets nor the shared flesh pool consume or interrupt the sound of a hit on us.
// A boss strike has its own bossStrikeAtMs timer (≤ 1 per snapshot, nearest listener): bullets hitting the boss do not consume it,
// and each client has its own listener, so the victim always hears the strike on themselves.
export function stepImpactSounds(
    events: readonly GameEvent[],
    selfId: string | null,
    listenerX: number,
    listenerY: number,
    nowMs: number,
    state: ImpactSoundState,
    playSound: (key: string, volume: number, rate: number) => void
): void {
    for (const surface of IMPACT_SURFACE_ORDER) {
        if (nowMs - state.lastAtMs[surface] < IMPACT_INTERVAL_MS[surface]) continue;
        let bestId: string | null = null;
        let bestD2 = Number.POSITIVE_INFINITY;
        for (const ev of events) {
            if (ev.type !== 'impact' || ev.surface !== surface) continue;
            if (surface === 'flesh' && (isBossStrikeImpact(ev) || (selfId !== null && ev.id === selfId))) continue;
            const dx = ev.x - listenerX;
            const dy = ev.y - listenerY;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestD2 - 1e-6 || (Math.abs(d2 - bestD2) <= 1e-6 && (bestId === null || ev.id < bestId))) {
                bestD2 = d2;
                bestId = ev.id;
            }
        }
        if (bestId === null) continue;
        const dist = Math.sqrt(bestD2);
        const volume =
            computeAdaptiveVolume(dist, IMPACT_SOUND_MAX_DIST, IMPACT_SOUND_FAR_RATIO) * IMPACT_VOLUME[surface];
        if (!Number.isFinite(volume) || volume < MIN_PLAY_VOLUME || volume <= 0) continue;
        playSound(IMPACT_SOUND_KEY[surface], volume, IMPACT_RATES[state.playCount[surface] % IMPACT_RATES.length]);
        state.lastAtMs[surface] = nowMs;
        state.playCount[surface] += 1;
    }

    // No early return: do not skip the independent bossStrike channel below.
    if (selfId !== null && nowMs - state.selfBulletAtMs >= IMPACT_FLESH_INTERVAL_MS) {
        let bestSelfD2 = Number.POSITIVE_INFINITY;
        for (const ev of events) {
            if (ev.type !== 'impact' || ev.surface !== 'flesh' || ev.id !== selfId) continue;
            const dx = ev.x - listenerX;
            const dy = ev.y - listenerY;
            const d2 = dx * dx + dy * dy;
            if (d2 < bestSelfD2 - 1e-6) bestSelfD2 = d2;
        }
        if (Number.isFinite(bestSelfD2)) {
            const volume =
                computeAdaptiveVolume(Math.sqrt(bestSelfD2), IMPACT_SOUND_MAX_DIST, IMPACT_SOUND_FAR_RATIO) *
                IMPACT_FLESH_VOLUME;
            if (Number.isFinite(volume) && volume >= MIN_PLAY_VOLUME && volume > 0) {
                playSound(IMPACT_SOUND_KEY.flesh, volume, IMPACT_RATES[state.selfBulletCount % IMPACT_RATES.length]);
                state.selfBulletAtMs = nowMs;
                state.selfBulletCount += 1;
            }
        }
    }

    if (nowMs - state.bossStrikeAtMs < IMPACT_BOSS_STRIKE_INTERVAL_MS) return;
    let bestStrikeD2 = Number.POSITIVE_INFINITY;
    for (const ev of events) {
        if (ev.type !== 'impact' || !isBossStrikeImpact(ev)) continue;
        const dx = ev.x - listenerX;
        const dy = ev.y - listenerY;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestStrikeD2 - 1e-6) bestStrikeD2 = d2;
    }
    if (!Number.isFinite(bestStrikeD2)) return;
    const volume =
        computeAdaptiveVolume(Math.sqrt(bestStrikeD2), IMPACT_SOUND_MAX_DIST, IMPACT_SOUND_FAR_RATIO) *
        IMPACT_FLESH_VOLUME;
    if (!Number.isFinite(volume) || volume < MIN_PLAY_VOLUME || volume <= 0) return;
    playSound(IMPACT_SOUND_KEY.flesh, volume, IMPACT_RATES[state.bossStrikeCount % IMPACT_RATES.length]);
    state.bossStrikeAtMs = nowMs;
    state.bossStrikeCount += 1;
}

export interface ZombieAggroSoundState {
    lastAtMs: number;
    count: number;
}

export function initialZombieAggroSoundState(): ZombieAggroSoundState {
    return { lastAtMs: Number.NEGATIVE_INFINITY, count: 0 };
}

const AGGRO_SCREAM_RATES = [0.95, 1.02, 1.06] as const;

// Zombie aggro scream (zombieAggro): plays even off-screen, at most once per ZOMBIE_AGGRO_SCREAM_INTERVAL_MS and per snapshot.
export function stepZombieAggroSounds(
    events: readonly GameEvent[],
    listenerX: number,
    listenerY: number,
    nowMs: number,
    state: ZombieAggroSoundState,
    playSound: (key: string, volume: number, rate: number) => void
): void {
    if (nowMs - state.lastAtMs < ZOMBIE_AGGRO_SCREAM_INTERVAL_MS) return;
    const limitD2 = ZOMBIE_SCREAM_MAX_HEAR_DIST * ZOMBIE_SCREAM_MAX_HEAR_DIST;
    let best: { id: string; x: number; y: number } | null = null;
    let bestD2 = Number.POSITIVE_INFINITY;
    for (const ev of events) {
        if (ev.type !== 'zombieAggro') continue;
        const dx = ev.x - listenerX;
        const dy = ev.y - listenerY;
        const d2 = dx * dx + dy * dy;
        if (d2 >= limitD2) continue;
        if (!best || d2 < bestD2 - 1e-6 || (Math.abs(d2 - bestD2) <= 1e-6 && ev.id < best.id)) {
            best = ev;
            bestD2 = d2;
        }
    }
    if (!best) return;
    const dist = Math.hypot(best.x - listenerX, best.y - listenerY);
    const volume =
        computeAdaptiveVolume(dist, ZOMBIE_SCREAM_MAX_HEAR_DIST, ZOMBIE_SCREAM_FAR_RATIO) * ZOMBIE_SCREAM_VOLUME;
    if (!Number.isFinite(volume) || volume < MIN_PLAY_VOLUME || volume <= 0) return;
    playSound('zombie_scream', volume, AGGRO_SCREAM_RATES[state.count % AGGRO_SCREAM_RATES.length]);
    state.lastAtMs = nowMs;
    state.count += 1;
}

export interface DeathSoundState {
    selfDead: boolean | null;
    remoteDead: Map<string, boolean>;
}

// Death sounds once on isDead false→true (not on every death snapshot or retroactively on baseline).
export function stepDeathSounds(
    prev: DeathSoundState,
    selfId: string,
    selfDead: boolean,
    players: readonly PlayerState[],
    removedIds: readonly string[],
    baseline: boolean,
    heroPos: { x: number; y: number }
): { state: DeathSoundState; volume: number } {
    if (baseline || prev.selfDead === null) {
        const remoteDead = new Map<string, boolean>();
        for (const p of players) if (p.id !== selfId && p.id !== BOSS_ID) remoteDead.set(p.id, p.isDead);
        return { state: { selfDead, remoteDead }, volume: 0 };
    }
    let volume = !prev.selfDead && selfDead ? 1 : 0;
    const remoteDead = new Map(prev.remoteDead);
    for (const id of removedIds) remoteDead.delete(id);
    for (const p of players) {
        if (p.id === selfId || p.id === BOSS_ID || isZombieId(p.id)) continue;
        const wasDead = remoteDead.get(p.id);
        remoteDead.set(p.id, p.isDead);
        if (wasDead === false && p.isDead) {
            const v = computeShotVolume(Math.hypot(p.x - heroPos.x, p.y - heroPos.y), DEFAULT_VIEW_RADIUS);
            if (v > volume) volume = v;
        }
    }
    return { state: { selfDead, remoteDead }, volume };
}

export interface ReloadSoundState {
    playerId: string;
    weaponId: WeaponId;
    teleportSeq: number;
    reloadRemainingMs: number;
    playing: boolean;
}

// Sound starts only for server-confirmed reload; reload.ogg (2.76 s) plays out its ending on its own.
export function stepReloadSound(
    prev: ReloadSoundState | null,
    self: SelfState,
    ready: boolean,
    baseline: boolean
): { state: ReloadSoundState; play: boolean; stop: boolean } {
    const state: ReloadSoundState = {
        playerId: self.id,
        weaponId: self.weaponId,
        teleportSeq: self.teleportSeq,
        reloadRemainingMs: self.reloadRemainingMs,
        playing: false
    };
    if (!prev || prev.playerId !== self.id || baseline || !ready) {
        return { state, play: false, stop: prev?.playing ?? false };
    }
    const sameCycle =
        !self.isDead &&
        self.teleportSeq === prev.teleportSeq &&
        self.weaponId === prev.weaponId &&
        self.reloadRemainingMs > 0 &&
        prev.reloadRemainingMs > 0 &&
        self.reloadRemainingMs <= prev.reloadRemainingMs;
    if (sameCycle) {
        state.playing = prev.playing;
        return { state, play: false, stop: false };
    }
    const start =
        !self.isDead &&
        self.reloadRemainingMs > 0 &&
        (prev.reloadRemainingMs === 0 ||
            self.reloadRemainingMs > prev.reloadRemainingMs ||
            self.weaponId !== prev.weaponId);
    if (start) {
        state.playing = true;
        return { state, play: true, stop: prev.playing };
    }
    const cancelled =
        prev.playing && (self.isDead || self.teleportSeq !== prev.teleportSeq || self.weaponId !== prev.weaponId);
    return { state, play: false, stop: cancelled };
}

export interface HordeMusicState {
    active: boolean;
    startedAtMs: number;
    roarPlayed: boolean;
}

export function initialHordeMusicState(): HordeMusicState {
    return { active: false, startedAtMs: 0, roarPlayed: false };
}

export interface HordeMusicCallbacks {
    startMusic: () => void;
    stopMusic: () => void;
    playRoar: () => void;
}

// Pure horde music scheduler: starts the track only during an active server phase AND when both audio files are cached;
// roar plays exactly once after HORDE_ROAR_DELAY_MS from local track start; stop when the server phase ends.
export function stepHordeMusic(
    hordeRemainingMs: number | undefined,
    nowMs: number,
    audioReady: boolean,
    state: HordeMusicState,
    callbacks: HordeMusicCallbacks
): void {
    const activeNow = typeof hordeRemainingMs === 'number' && hordeRemainingMs > 0;
    if (!activeNow) {
        if (state.active) {
            state.active = false;
            state.roarPlayed = false;
            callbacks.stopMusic();
        }
        return;
    }
    if (!state.active) {
        if (!audioReady) return;
        state.active = true;
        state.startedAtMs = nowMs;
        state.roarPlayed = false;
        callbacks.startMusic();
        return;
    }
    if (!state.roarPlayed && nowMs - state.startedAtMs >= HORDE_ROAR_DELAY_MS) {
        state.roarPlayed = true;
        callbacks.playRoar();
    }
}
