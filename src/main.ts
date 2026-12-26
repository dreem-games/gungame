import Phaser from 'phaser';

import { isSoftwareWebGLRenderer, probeWebGLRendererName } from './core/rendererType';
import { BootScene } from './scenes/BootScene';
import { GameScene } from './scenes/GameScene';
import { PreloadScene } from './scenes/PreloadScene';
import { UIScene } from './scenes/UIScene';
import './style.css';

declare global {
    interface Window {
        __GAME__?: Phaser.Game;
    }
}

// На реальном GPU остаёмся на WebGL; на программном WebGL (SwiftShader в CI, llvmpipe) рисуем через Canvas2D.
const glName = probeWebGLRendererName(() => document.createElement('canvas'));
const rendererType = glName !== null && isSoftwareWebGLRenderer(glName) ? Phaser.CANVAS : Phaser.AUTO;

const config: Phaser.Types.Core.GameConfig = {
    type: rendererType,
    parent: 'game-container',
    width: window.innerWidth,
    height: window.innerHeight,
    backgroundColor: '#141f12',
    scale: { mode: Phaser.Scale.RESIZE, width: window.innerWidth, height: window.innerHeight },
    input: { gamepad: true },
    scene: [BootScene, PreloadScene, GameScene, UIScene]
};

const game = new Phaser.Game(config);

window.addEventListener('resize', () => {
    game.scale.resize(window.innerWidth, window.innerHeight);
});

if (import.meta.env.DEV) {
    window.__GAME__ = game;
}
