import Phaser from 'phaser';

import { computeRenderResolution, getBrowserDevicePixelRatio } from '../core/renderResolution.ts';

export const AUDIO_KEYS = [
    'rifle_shot_sound',
    'smg_shot_sound',
    'shotgun_shot_sound',
    'reload',
    'empty_gun_shot',
    'barrel_explosion',
    'death',
    'damage_1',
    'damage_2',
    'dash_1',
    'dash_2',
    'zombie_growl',
    'zombie_scream',
    'impact_flesh',
    'impact_metal',
    'impact_wood',
    'impact_concrete',
    'boss_step',
    'boss_dodge',
    'boss_roar',
    'boss_heart_ok',
    'boss_heart_high',
    'boss_heart_fire'
] as const;

export class PreloadScene extends Phaser.Scene {
    private loadFailed = false;

    constructor() {
        super('PreloadScene');
    }

    preload(): void {
        this.loadFailed = false;
        this.load.on('loaderror', () => (this.loadFailed = true));
        const base = import.meta.env.BASE_URL.endsWith('/') ? import.meta.env.BASE_URL : `${import.meta.env.BASE_URL}/`;
        // Сброс HTTP-кэша статики из public/ при новом билде: имена файлов там без хеша.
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
        for (const key of AUDIO_KEYS) this.load.audio(key, `${base}assets/sound/${key}.ogg${v}`);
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
            // Fallback на системный шрифт, если Orbitron не успел загрузиться.
        }
        if (this.scene.isActive('PreloadScene')) this.scene.start('GameScene');
    }
}
