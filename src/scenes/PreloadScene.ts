import Phaser from 'phaser';

import { generateScorchTexture, generateSeamlessNoiseTexture } from '../utils/NoiseGenerator';
import { ensureThinWallTexture } from '../view/objectView.ts';

const AUDIO_KEYS = [
    'rifle_shot_sound',
    'smg_shot_sound',
    'shotgun_shot_sound',
    'reload',
    'empty_gun_shot',
    'barrel_explosion',
    'death'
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
        for (const key of ['hero', 'level1', 'explosion', 'projectiles']) {
            this.load.atlas(key, `${base}assets/texture/${key}.webp`, `${base}assets/texture/${key}.json`);
        }
        this.load.atlas('guns', `${base}assets/ui/guns.webp`, `${base}assets/ui/guns.json`);
        for (const key of AUDIO_KEYS) this.load.audio(key, `${base}assets/sound/${key}.ogg`);
    }

    create(): void {
        if (this.loadFailed) {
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
                        wordWrap: { width: this.scale.width - 80 }
                    }
                )
                .setOrigin(0.5)
                .setName('loadErrorText');
            return;
        }

        if (!this.textures.exists('grass_noise')) generateSeamlessNoiseTexture(this, 'grass_noise', 512);
        if (!this.textures.exists('scorch')) generateScorchTexture(this, 'scorch', 256);
        ensureThinWallTexture(this);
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
