import Phaser from 'phaser';

// Мягкий тёмный след (radial gradient: центр — непрозрачный, края — в ноль)
export function generateScorchTexture(scene: Phaser.Scene, key: string, size: number = 256) {
    if (scene.textures.exists(key)) {
        return;
    }

    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d')!;

    const cx = size / 2;
    const gradient = ctx.createRadialGradient(cx, cx, 0, cx, cx, cx);
    gradient.addColorStop(0, 'rgba(0, 0, 0, 0.55)');
    gradient.addColorStop(0.55, 'rgba(0, 0, 0, 0.30)');
    gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);

    scene.textures.addCanvas(key, canvas);
}
