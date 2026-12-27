import type Phaser from 'phaser';

import { DEPTHS } from '../view/depths.ts';

// Базовая векторная текстура ноги (бедро/наколенник/берец), одна на игру: переиспользуется между рестартами сцены.
export const LEG_TEXTURE_KEY = 'hero-leg';
export const LEG_W = 68;
export const LEG_H = 28;
// Шаг задаётся от пятки (9, 14); брючина уходит под корпус.
export const LEG_ORIGIN_X = 9 / LEG_W;
export const LEG_ORIGIN_Y = 0.5;

// Стойка относительно центра головы в локальных осях корпуса.
export const LEG_HIP_LOCAL_X = -45;
export const LEG_HIP_LOCAL_Y = -1;
export const LEG_HIP_HALF = 29;
export const LEG_SPLAY = 0.24;

export function ensureHeroLegTexture(scene: Phaser.Scene): void {
    if (scene.textures.exists(LEG_TEXTURE_KEY)) return;
    const texture = scene.textures.createCanvas(LEG_TEXTURE_KEY, LEG_W, LEG_H);
    if (!texture) throw new Error(`Failed to create canvas texture ${LEG_TEXTURE_KEY}`);
    const ctx = texture.context;

    const box = (x: number, y: number, w: number, h: number, r: number, fill: string, stroke: string): void => {
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, r);
        ctx.fillStyle = fill;
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = stroke;
        ctx.stroke();
    };

    // Брючина от бедра к голеностопу с мягким бликом ткани.
    box(18, 2, 48, 24, 11, '#514f42', '#1b1b18');
    ctx.beginPath();
    ctx.moveTo(32, 10);
    ctx.lineTo(57, 10);
    ctx.strokeStyle = '#716e5d';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Наколенник.
    box(39, 4, 14, 20, 6, '#373731', '#181816');

    // Берец с носом вперёд (+X в локальных осях корпуса).
    box(1, 4, 31, 20, 9, '#202126', '#101114');
    box(17, 6, 13, 16, 6, '#393a3d', '#16171b');
    ctx.fillStyle = '#535458';
    for (const x of [7, 11, 15]) ctx.fillRect(x, 9, 2, 10);

    texture.refresh();
}

export function createHeroLegSprites(
    scene: Phaser.Scene,
    x: number,
    y: number,
    name: string
): [Phaser.GameObjects.Sprite, Phaser.GameObjects.Sprite] {
    ensureHeroLegTexture(scene);
    const make = (): Phaser.GameObjects.Sprite =>
        scene.add
            .sprite(x, y, LEG_TEXTURE_KEY)
            .setOrigin(LEG_ORIGIN_X, LEG_ORIGIN_Y)
            .setDepth(DEPTHS.heroLegs)
            .setName(name)
            .setVisible(false);
    return [make(), make()];
}
