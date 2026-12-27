import Phaser from 'phaser';

import { defaultTokenStorage } from '../shared/sessionEnv.ts';

import { AutoReloader, createCacheRefreshingReload } from './core/autoReload';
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

const fetchBuildVersion = async (): Promise<string | null> => {
    try {
        const res = await fetch(new URL('version.json', document.baseURI).href, {
            cache: 'no-store',
            headers: { accept: 'application/json' }
        });
        if (!res.ok) return null;
        const data: unknown = await res.json();
        if (typeof data === 'object' && data !== null && 'build' in data) {
            if (typeof data.build === 'string' && data.build.length > 0) return data.build;
        }
        return null;
    } catch {
        return null;
    }
};

const reloader = new AutoReloader({
    currentBuild: import.meta.env.VITE_ASSET_VERSION,
    fetchBuild: fetchBuildVersion,
    reload: createCacheRefreshingReload({
        pageUrl: () => window.location.href,
        fetchHtml: (url) => fetch(url, { cache: 'reload', headers: { accept: 'text/html' } }),
        reload: () => window.location.reload()
    }),
    isProtocolMismatch: () => {
        const gs = game.scene.getScene('GameScene') as GameScene | null;
        return gs?.network?.connectionState === 'version-mismatch';
    },
    storage: defaultTokenStorage()
});
reloader.start();

const onVisibilityChange = (): void => {
    if (document.visibilityState === 'visible') void reloader.checkVersionNow();
};
document.addEventListener('visibilitychange', onVisibilityChange);

if (import.meta.hot) {
    import.meta.hot.dispose(() => {
        document.removeEventListener('visibilitychange', onVisibilityChange);
        reloader.stop();
    });
}

window.addEventListener('resize', () => {
    game.scale.resize(window.innerWidth, window.innerHeight);
});

if (import.meta.env.DEV) {
    window.__GAME__ = game;
}
