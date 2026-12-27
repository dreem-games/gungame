import type Phaser from 'phaser';

import { DEFAULT_VIEW_RADIUS } from '../../shared/constants.ts';
import type { GameEvent, PlayerState, SelfState } from '../../shared/protocol.ts';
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

// Моки без валидного worldView (или без числовых x/y/width/height) не отсекаются — сохраняем прежнее поведение.
function isInPaddedWorldView(scene: Phaser.Scene, x: number, y: number, pad: number): boolean {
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

export function playServerEventsFeedback(
    scene: Phaser.Scene,
    events: readonly GameEvent[],
    heroPos: { x: number; y: number },
    selfId: string | null,
    flashManager: FlashManager,
    onSelfDamaged: () => void,
    effects?: EffectsManager
): void {
    for (const event of events) {
        if (event.type === 'playerShot') {
            const spec = WEAPONS[event.weaponId];
            const volume = computeShotVolume(Math.hypot(event.x - heroPos.x, event.y - heroPos.y), DEFAULT_VIEW_RADIUS);
            if (volume > 0) scene.sound.play(spec.sound, { volume });
            if (isInPaddedWorldView(scene, event.x, event.y, spec.flashRadius)) {
                flashManager.createShotFlash(event.x, event.y, event.angle, spec.flashRadius);
            }
            if (event.playerId === selfId) scene.cameras.main.shake(spec.shakeMs, spec.shakeIntensity);
        } else if (event.type === 'explosion') {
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
            if (fb.play) scene.sound.play('barrel_explosion', { volume: fb.volume });
            if (fb.shakeIntensity > 0) scene.cameras.main.shake(fb.shakeMs, fb.shakeIntensity);
        } else if (event.type === 'playerDamaged' && event.id === selfId) {
            onSelfDamaged();
        }
    }
    effects?.handleEvents(events, heroPos, selfId);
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

// Дробь/AR дают пачку playerDamaged в один снимок: звучит не больше одного клипа урона и не чаще интервала.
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

export interface DeathSoundState {
    selfDead: boolean | null;
    remoteDead: Map<string, boolean>;
}

// Смерть звучит один раз на переход isDead false→true (не на каждом снимке смерти и не догоняюще на baseline).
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
        for (const p of players) if (p.id !== selfId) remoteDead.set(p.id, p.isDead);
        return { state: { selfDead, remoteDead }, volume: 0 };
    }
    let volume = !prev.selfDead && selfDead ? 1 : 0;
    const remoteDead = new Map(prev.remoteDead);
    for (const id of removedIds) remoteDead.delete(id);
    for (const p of players) {
        if (p.id === selfId) continue;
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

// Звук стартует только по подтверждённой сервером перезарядке; reload.ogg (2.76 с) доигрывает финал сам.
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
