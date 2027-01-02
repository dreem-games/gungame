import Phaser from 'phaser';

import { AUDIO_KEYS, CRITICAL_AUDIO_KEYS } from '../core/hordeAudioPrefetch.ts';
import { computeRenderResolution, getBrowserDevicePixelRatio } from '../core/renderResolution.ts';

export { AUDIO_KEYS, CRITICAL_AUDIO_KEYS };

export class PreloadScene extends Phaser.Scene {
    private loadFailed = false;

    constructor() {
        super('PreloadScene');
    }

    preload(): void {
        this.loadFailed = false;
        this.load.on('loaderror', () => (this.loadFailed = true));
        const base = import.meta.env.BASE_URL.endsWith('/') ? import.meta.env.BASE_URL : `${import.meta.env.BASE_URL}/`;
        // Bust the HTTP cache for public/ assets on a new build: their filenames have no hash.
        const v = `?v=${import.meta.env.VITE_ASSET_VERSION}`;
        for (const key of ['hero', 'level1', 'explosion', 'projectiles']) {
            this.load.atlas(key, `${base}assets/texture/${key}.webp${v}`, `${base}assets/texture/${key}.json${v}`);
        }
        this.load.atlas('guns', `${base}assets/ui/guns.webp${v}`, `${base}assets/ui/guns.json${v}`);
        for (const part of ['torso', 'arm-u', 'arm-l', 'head', 'corpse-1', 'corpse-2']) {
            this.load.image(`zombie-${part}`, `${base}assets/texture/zombie-${part}.webp${v}`);
        }
        for (const part of ['torso', 'head', 'arm-u', 'arm-l', 'leg'] as const) {
            this.load.image(`zombie-boss-${part}`, `${base}assets/texture/zombie-boss-${part}.webp${v}`);
        }
        for (const part of [
            'torso-ok',
            'torso-dmg',
            'head',
            'arm-l-ok',
            'arm-l-dmg',
            'arm-r-ok',
            'arm-r-dmg',
            'leg'
        ] as const) {
            this.load.image(`robot-boss-${part}`, `${base}assets/texture/robot-boss-${part}.webp${v}`);
        }
        for (const key of [
            'zombie-b-torso',
            'zombie-b-head',
            'zombie-b-arm-u',
            'zombie-b-arm-l',
            'zombie-b-corpse-1',
            'zombie-b-corpse-2',
            'zombie-c-torso',
            'zombie-c-head-a',
            'zombie-c-head-b',
            'zombie-c-head-h',
            'zombie-c-arm-u',
            'zombie-c-arm-l',
            'zombie-c-corpse-1',
            'zombie-c-corpse-2',
            'zombie-leg',
            'zombie-helmet'
        ] as const) {
            this.load.image(key, `${base}assets/texture/${key}.webp${v}`);
        }
        this.load.image('grenade-box', `${base}assets/texture/grenade-box.webp${v}`);
        for (const key of CRITICAL_AUDIO_KEYS) {
            this.load.audio(key, `${base}assets/sound/${key}.ogg${v}`);
        }
    }

    create(): void {
        if (this.loadFailed) {
            const effDpr = computeRenderResolution(getBrowserDevicePixelRatio());
            this.add
                .text(
                    this.scale.width / 2,
                    this.scale.height / 2,
                    'Ошибка загрузки ресурсов. Обновите страницу (F5).',
                    {
                        fontFamily: 'Orbitron, Arial, sans-serif',
                        fontSize: '24px',
                        color: '#ffcc99',
                        align: 'center',
                        wordWrap: { width: (this.scale.width - 80) / effDpr }
                    }
                )
                .setOrigin(0.5)
                .setScale(effDpr)
                .setName('loadErrorText');
            return;
        }

        if (!this.anims.exists('explosion')) {
            this.anims.create({
                key: 'explosion',
                frames: Array.from({ length: 25 }, (_, i) => ({ key: 'explosion', frame: `explosion_${i + 1}` })),
                frameRate: 55
            });
        }
        void this.finishLoading();
    }

    private async finishLoading(): Promise<void> {
        try {
            await Promise.race([
                document.fonts.load('28px Orbitron'),
                new Promise((resolve) => setTimeout(resolve, 1500))
            ]);
        } catch {
            // Fall back to the system font if Orbitron has not loaded in time.
        }
        if (this.scene.isActive('PreloadScene')) this.scene.start('GameScene');
    }
}
