// oxlint-disable no-await-in-loop
// 50 рестартов в стресс-тесте 18в идут строго последовательно, каждый на своих rAF-кадрах.
import type { GameScene } from '../../src/scenes/GameScene.ts';

import {
    expect,
    expectNoErrors,
    openAndWaitReady,
    readWsTrace,
    test,
    waitBrowserMs,
    watchPageErrors
} from './fixtures.ts';
import { scenario17AssetsAndViews } from './sharedScenarios.ts';

test('17. Полный цикл ассетов: 19 ogg (17 Preload + 2 фон), 0 wav/atlas, кэш звуков/атласов и центры спрайтов объектов', async ({
    page,
    errors,
    traffic
}) => {
    test.setTimeout(60_000);
    await scenario17AssetsAndViews(page, errors, traffic);
});

test('18а. Негативная загрузка (loaderror): текст ошибки на PreloadScene, GameScene не стартует', async ({
    page,
    traffic
}) => {
    test.setTimeout(45_000);
    const pageErrors = watchPageErrors(page);
    const routePattern = '**/assets/texture/level1*';
    await page.route(routePattern, (route) => route.abort());

    try {
        await page.goto('/');

        await expect
            .poll(
                async () =>
                    page.evaluate(() => {
                        const game = window.__GAME__;
                        if (!game) return null;
                        const preload = game.scene.getScene('PreloadScene');
                        const obj = preload.children.getByName('loadErrorText');
                        if (!obj || !('text' in obj)) return null;
                        return String((obj as unknown as { text: unknown }).text);
                    }),
                { timeout: 15_000, message: 'На PreloadScene появился текст ошибки loadErrorText' }
            )
            .toBe('Ошибка загрузки ресурсов. Обновите страницу (F5).');

        const details = await page.evaluate(() => {
            const game = window.__GAME__;
            if (!game) throw new Error('no __GAME__');
            const preload = game.scene.getScene('PreloadScene');
            const obj = preload.children.getByName('loadErrorText');
            const gs = game.scene.getScene('GameScene') as unknown as { children?: { list?: unknown[] } };
            return {
                visible: obj ? Boolean((obj as unknown as { visible: boolean }).visible) : false,
                preloadActive: game.scene.isActive('PreloadScene'),
                gameActive: game.scene.isActive('GameScene'),
                gameInActiveScenes: game.scene.getScenes(true).some((s) => s.scene.key === 'GameScene'),
                gameChildrenCount: gs.children?.list?.length ?? 0
            };
        });
        expect(details.visible).toBe(true);
        expect(details.preloadActive).toBe(true);
        expect(details.gameActive).toBe(false);
        expect(details.gameInActiveScenes).toBe(false);
        expect(details.gameChildrenCount).toBe(0);
        expect(pageErrors, 'Необработанных исключений страницы (pageerror) при loaderror нет').toEqual([]);

        // Негативный тест не вызывает expectNoErrors, а проверяет, что ошибка сети/ресурса действительно была замечена.
        const failedAssetRequests = traffic.failed.filter((u) => u.includes('/assets/texture/level1'));
        expect(
            failedAssetRequests.length > 0 ||
                traffic.responses.some((r) => r.url.includes('level1') && r.status >= 400),
            'Перехвачена реальная ошибка сетевой загрузки level1'
        ).toBe(true);
        // GameScene не создавался → NetworkManager не создавал ни одного игрового сокета.
        expect((await readWsTrace(page)).count).toBe(0);
    } finally {
        await page.unroute(routePattern);
    }
});

test('18б. Ресайз окна меняет размер canvas/камеры Phaser и HUD остаётся в viewport', async ({ page, errors }) => {
    await openAndWaitReady(page);

    const readSizeState = (): Promise<{
        canvasW: number;
        canvasH: number;
        scaleW: number;
        scaleH: number;
        camW: number;
        camH: number;
        hudInside: boolean;
    }> =>
        page.evaluate(() => {
            const game = window.__GAME__;
            if (!game) throw new Error('no __GAME__');
            const gs = game.scene.getScene('GameScene') as GameScene;
            const ui = game.scene.getScene('UIScene');
            const ammo = ui.children.getByName('ammoText');
            const b =
                ammo && 'getBounds' in ammo
                    ? (
                          ammo as unknown as { getBounds(): { x: number; y: number; width: number; height: number } }
                      ).getBounds()
                    : null;
            const w = game.scale.gameSize.width;
            const h = game.scale.gameSize.height;
            return {
                canvasW: game.canvas.width,
                canvasH: game.canvas.height,
                scaleW: w,
                scaleH: h,
                camW: gs.cameras.main.width,
                camH: gs.cameras.main.height,
                hudInside: Boolean(b && b.x >= 0 && b.y >= 0 && b.x + b.width <= w + 1 && b.y + b.height <= h + 1)
            };
        });

    await page.setViewportSize({ width: 1920, height: 1080 });
    await expect
        .poll(
            async () => {
                const s = await readSizeState();
                return (
                    s.scaleW === 1920 && s.scaleH === 1080 && s.canvasW === 1920 && s.canvasH === 1080 && s.hudInside
                );
            },
            { timeout: 8000, message: 'Canvas/ScaleManager перешли в 1920×1080, HUD внутри экрана' }
        )
        .toBe(true);
    expect(await readSizeState()).toMatchObject({ camW: 1920, camH: 1080, hudInside: true });

    await page.setViewportSize({ width: 1280, height: 720 });
    await expect
        .poll(
            async () => {
                const s = await readSizeState();
                return s.scaleW === 1280 && s.scaleH === 720 && s.canvasW === 1280 && s.canvasH === 720 && s.hudInside;
            },
            { timeout: 8000, message: 'Canvas/ScaleManager вернулись в 1280×720, HUD внутри экрана' }
        )
        .toBe(true);
    expect(await readSizeState()).toMatchObject({ camW: 1280, camH: 720, hudInside: true });

    expectNoErrors(errors);
});

test('18в. 50 быстрых рестартов GameScene с muzzle flash: нет утечек текстур, пулей и слушателей', async ({
    page,
    errors
}) => {
    test.setTimeout(90_000);
    await openAndWaitReady(page);

    const eventNames = [
        'weaponChanged',
        'ammoChanged',
        'collisionstart',
        'hudWeapon',
        'hudHealth',
        'hudStamina',
        'hudProgress',
        'hudGrenades',
        'uiOverlay',
        'uiReady'
    ];

    const baseline = await page.evaluate((names) => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        (window as unknown as { __netRef18?: unknown })['__netRef18'] = gs.network;
        (window as unknown as { __netWelcome18?: number })['__netWelcome18'] = gs.network.welcomeCount;
        const counts: Record<string, number> = {};
        for (const n of names) counts[n] = game.events.listenerCount(n);
        return counts;
    }, eventNames);

    await page.evaluate(async () => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        for (let i = 0; i < 50; i++) {
            const gs = game.scene.getScene('GameScene') as GameScene;
            if (gs.flashManager && gs.localHero && gs.localHero.sprite) {
                gs.flashManager.createShotFlash(gs.localHero.sprite.x, gs.localHero.sprite.y, i * 0.17, 400);
            }
            gs.scene.restart();
            await new Promise<void>((resolve) => {
                requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            });
        }
    });

    await expect
        .poll(
            async () =>
                page.evaluate(() => {
                    const game = window.__GAME__;
                    if (!game) return false;
                    const gs = game.scene.getScene('GameScene') as GameScene;
                    return game.scene.isActive('GameScene') && Boolean(gs.flashManager) && gs.network.isReady();
                }),
            { timeout: 10_000 }
        )
        .toBe(true);

    // 1.5 с — окно наблюдения из таблицы №18, чтобы возможные отложенные утечки успели проявиться.
    await waitBrowserMs(page, 1500);

    const after = await page.evaluate((names) => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const flashKeys = Object.keys(game.textures.list)
            .filter((k) => k.startsWith('flash_'))
            .toSorted();
        const poolKeys = ['flash_0', 'flash_1', 'flash_2', 'flash_3'];
        const allPoolExists = poolKeys.every((k) => game.textures.exists(k));

        const fm = gs.flashManager;
        const x = gs.localHero.sprite.x;
        const y = gs.localHero.sprite.y;
        // Прогрев JIT/кэша перед замером среднего времени публичного вызова createShotFlash.
        for (let i = 0; i < 5; i++) fm.createShotFlash(x, y, i * 0.3, 400);
        let totalMs = 0;
        for (let i = 0; i < 30; i++) {
            const t0 = performance.now();
            fm.createShotFlash(x, y, i * 0.21, 400);
            totalMs += performance.now() - t0;
        }
        const counts: Record<string, number> = {};
        for (const n of names) counts[n] = game.events.listenerCount(n);

        const muzzleFlashSpritesInScene = gs.children.list.filter((c) => c.name === 'muzzleFlash').length;
        const activeUiCount = game.scene.getScenes(true).filter((s) => s.scene.key === 'UIScene').length;
        const w = window as unknown as { __netRef18?: unknown; __netWelcome18?: number };

        return {
            flashKeys,
            allPoolExists,
            avgCreateFlashMs: totalMs / 30,
            muzzleFlashSpritesInScene,
            activeUiCount,
            sameNetwork: gs.network === w['__netRef18'],
            sameWelcomeCount: gs.network.welcomeCount === w['__netWelcome18'],
            listenerCounts: counts
        };
    }, eventNames);

    expect(after.flashKeys.length).toBeLessThanOrEqual(4);
    expect(after.flashKeys).toEqual(['flash_0', 'flash_1', 'flash_2', 'flash_3']);
    expect(after.allPoolExists).toBe(true);
    expect(after.muzzleFlashSpritesInScene).toBeLessThanOrEqual(4);
    expect(after.avgCreateFlashMs, 'Среднее время createShotFlash по 30 вызовам < 2.5 мс').toBeLessThan(2.5);
    expect(after.activeUiCount).toBe(1);
    expect(after.sameNetwork, 'network пережил рестарты без пересоздания и переподключения').toBe(true);
    expect(after.sameWelcomeCount).toBe(true);
    expect(after.listenerCounts).toEqual(baseline);
    expect(after.listenerCounts.weaponChanged).toBe(0);
    expect(after.listenerCounts.ammoChanged).toBe(0);

    expectNoErrors(errors);
});
