import type Phaser from 'phaser';

import { DEPTHS } from '../view/depths.ts';

// Базовая векторная текстура ноги (бедро/наколенник/берец), одна на игру: переиспользуется между рестартами сцены.
export const LEG_TEXTURE_KEY = 'hero-leg';
export const LEG_W = 68;
export const LEG_H = 28;
// Origin спрайта ноги — точка бедренного сустава в текстуре (пиксель 9, 14).
export const LEG_ORIGIN_X = 9 / LEG_W;
export const LEG_ORIGIN_Y = 0.5;

// Посадка бёдер относительно центра головы (origin живого кадра (95, 76)) в локальных осях корпуса:
// ноги под торсом на DEPTHS.heroLegs и направлены вместе с корпусом (bodyAngle), поэтому торс не крутится относительно ног.
export const LEG_HIP_LOCAL_X = -44;
export const LEG_HIP_LOCAL_Y = 4;
export const LEG_HIP_HALF = 40;
export const LEG_SPLAY = 0.25;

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
    box(2, 5, 44, 18, 7, '#47533b', '#1b2117');
    ctx.beginPath();
    ctx.moveTo(8, 10);
    ctx.lineTo(43, 10);
    ctx.strokeStyle = '#5f6e4f';
    ctx.lineWidth = 2;
    ctx.stroke();

    // Наколенник.
    box(30, 6, 10, 16, 3, '#373e46', '#181c22');

    // Берец с носом вперёд (+X в локальных осях корпуса).
    ctx.beginPath();
    ctx.moveTo(44, 6);
    ctx.lineTo(57, 6);
    ctx.lineTo(63, 10);
    ctx.lineTo(64, 14);
    ctx.lineTo(63, 18);
    ctx.lineTo(57, 22);
    ctx.lineTo(44, 22);
    ctx.closePath();
    ctx.fillStyle = '#272c35';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#101318';
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(55, 9);
    ctx.lineTo(61, 11);
    ctx.lineTo(61, 17);
    ctx.lineTo(55, 19);
    ctx.strokeStyle = '#646f80';
    ctx.lineWidth = 2;
    ctx.stroke();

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
