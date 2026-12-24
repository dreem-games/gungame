import type Phaser from 'phaser';

import { DEFAULT_VIEW_RADIUS } from '../../shared/constants.ts';
import type { GameEvent } from '../../shared/protocol.ts';
import { WEAPONS } from '../../shared/weapons.ts';
import type { FlashManager } from '../core/FlashManager.ts';

import type { EffectsManager } from './effectsManager.ts';

export const SHOT_AUDIBLE_RADIUS = 2200;
export const EXPLOSION_AUDIBLE_RADIUS = 2500;
export const EXPLOSION_SHAKE_RADIUS = 1800;
export const MIN_PLAY_VOLUME = 0.05;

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
            flashManager.createShotFlash(event.x, event.y, event.angle, spec.flashRadius);
            if (event.playerId === selfId) scene.cameras.main.shake(spec.shakeMs, spec.shakeIntensity);
        } else if (event.type === 'explosion') {
            const sprite = scene.add
                .sprite(event.x, event.y, 'explosion', 'explosion_1')
                .setScale((event.radius * 2) / 64)
                .setDepth(5);
            sprite.once('animationcomplete', () => sprite.destroy());
            sprite.play('explosion');
            const fb = computeExplosionFeedback(
                Math.hypot(event.x - heroPos.x, event.y - heroPos.y),
                scene.cameras.main.worldView.contains(event.x, event.y),
                DEFAULT_VIEW_RADIUS
            );
            if (fb.play) scene.sound.play('barrel_explosion', { volume: fb.volume });
            if (fb.shakeIntensity > 0) scene.cameras.main.shake(fb.shakeMs, fb.shakeIntensity);
        } else if (event.id === selfId) {
            onSelfDamaged();
        }
    }
    effects?.handleEvents(events, heroPos, selfId);
}
