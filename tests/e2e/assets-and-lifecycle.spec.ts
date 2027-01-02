// oxlint-disable no-await-in-loop
// The 50 restarts in stress test 18c run strictly sequentially, each on its own rAF frames.
import type { Route } from '@playwright/test';

import type { GameScene } from '../../src/scenes/GameScene.ts';

import {
    expect,
    expectNoErrors,
    leaveLobbySolo,
    openAndWaitReady,
    readWsTrace,
    test,
    waitBrowserMs,
    waitForAllSfxDecoded,
    watchPageErrors
} from './fixtures.ts';
import { scenario17AssetsAndViews } from './sharedScenarios.ts';

test('17. Полный цикл ассетов: 27 ogg (3 Preload + 22 фон sfx + 2 music), 0 wav/atlas, кэш звуков/атласов и центры спрайтов объектов', async ({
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

        // The negative test does not call expectNoErrors; it checks that the network/resource error was detected.
        const failedAssetRequests = traffic.failed.filter((u) => u.includes('/assets/texture/level1'));
        expect(
            failedAssetRequests.length > 0 ||
                traffic.responses.some((r) => r.url.includes('level1') && r.status >= 400),
            'Перехвачена реальная ошибка сетевой загрузки level1'
        ).toBe(true);
        // GameScene was not created, so NetworkManager did not create any game sockets.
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

    // The 1.5-second observation window from table 18 allows delayed leaks to surface.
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
        // Warm up the JIT/cache before measuring the average time of the public createShotFlash call.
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

test('SFX задержаны сетью /assets/sfx/**: вход в игру не блокируется, 3 выстрела в кэше, взрыв с FX без ошибок, после отпускания 25 SFX и звук', async ({
    page,
    errors
}) => {
    test.setTimeout(90_000);
    const held: Route[] = [];
    const sfxRoute = '**/assets/sfx/**';
    await page.route(sfxRoute, (route) => {
        held.push(route);
    });

    try {
        await page.goto('/');
        await expect
            .poll(
                async () =>
                    page.evaluate(() => {
                        const g = window.__GAME__;
                        return !!g && g.scene.isActive('GameScene');
                    }),
                { timeout: 20_000, message: 'GameScene активна при задержанных /assets/sfx/**' }
            )
            .toBe(true);
        await expect
            .poll(() => held.length, {
                timeout: 10_000,
                message: 'Все 22 фоновых SFX запрошены фоном и задержаны роутом'
            })
            .toBe(22);

        // In the lobby before joining, PreloadScene has loaded 3 shots, but the 22 background sounds are not cached yet.
        const earlyCache = await page.evaluate(() => {
            const g = window.__GAME__;
            if (!g) throw new Error('no __GAME__');
            const crit = ['rifle_shot_sound', 'smg_shot_sound', 'shotgun_shot_sound'].map((k) =>
                g.cache.audio.exists(k)
            );
            return {
                crit,
                sfxMissing: !g.cache.audio.exists('barrel_explosion') && !g.cache.audio.exists('robot_step')
            };
        });
        expect(earlyCache.crit, '3 критических выстрела доступны сразу из sound/').toEqual([true, true, true]);
        expect(earlyCache.sfxMissing, 'фоновые SFX из sfx/ ещё не загружены (задержаны)').toBe(true);

        // Spy on sound.play and shake, then enter the game without releasing /assets/sfx/**.
        await page.evaluate(() => {
            const g = window.__GAME__;
            if (!g) throw new Error('no __GAME__');
            const gs = g.scene.getScene('GameScene') as GameScene;
            const w = window as unknown as { __delayedPlays?: string[]; __delayedShakes?: number };
            w['__delayedPlays'] = [];
            w['__delayedShakes'] = 0;
            const origPlay = g.sound.play.bind(g.sound);
            g.sound.play = (key, extra) => {
                w['__delayedPlays']?.push(key);
                return origPlay(key, extra);
            };
            const origShake = gs.cameras.main.shake.bind(gs.cameras.main);
            gs.cameras.main.shake = (duration, intensity, ...rest) => {
                w['__delayedShakes'] = (w['__delayedShakes'] ?? 0) + 1;
                return origShake(duration, intensity, ...rest);
            };
        });

        await leaveLobbySolo(page);
        await expect
            .poll(
                async () =>
                    page.evaluate(() => {
                        const g = window.__GAME__;
                        if (!g) return false;
                        const gs = g.scene.getScene('GameScene') as GameScene;
                        return gs.network.isReady() && gs.network.self !== null;
                    }),
                { timeout: 15_000, message: 'Игрок вошёл в мир при ещё задержанных /assets/sfx/**' }
            )
            .toBe(true);

        // A real player shot plays the critical weapon sound from the cache.
        await page.evaluate(() => {
            const g = window.__GAME__;
            if (!g) throw new Error('no __GAME__');
            const gs = g.scene.getScene('GameScene') as GameScene;
            (gs as unknown as { playSfx(k: string): void }).playSfx('rifle_shot_sound');
        });

        // An explosion with FX and missing sfx/ sounds (barrel_explosion, reload, impact_flesh) throws nothing;
        // no sound reaches Phaser sound.play (which would throw Audio key not found), but visuals and shake work.
        const runExplosion = async (): Promise<void> => {
            await page.evaluate(() => {
                const g = window.__GAME__;
                if (!g) throw new Error('no __GAME__');
                const gs = g.scene.getScene('GameScene') as GameScene;
                const self = gs.network.self;
                if (!self) throw new Error('no self');
                const msg = {
                    type: 'snapshot',
                    baseline: false,
                    self,
                    players: [],
                    removedPlayers: [],
                    objects: [],
                    removedObjects: [],
                    events: [
                        {
                            type: 'explosion',
                            id: 'delayed-test-barrel',
                            kind: 'barrel',
                            x: self.x + 40,
                            y: self.y,
                            radius: 200
                        }
                    ]
                };
                (gs as unknown as { handleWorldEvents(m: unknown, n: unknown): void }).handleWorldEvents(
                    msg,
                    gs.network
                );
                const playPrivate = gs as unknown as { playSfx(k: string): void };
                playPrivate.playSfx('reload');
                playPrivate.playSfx('impact_flesh');
                playPrivate.playSfx('robot_step');
            });
        };
        await runExplosion();
        await waitBrowserMs(page, 200);
        const duringDelay = await page.evaluate(() => {
            const w = window as unknown as { __delayedPlays: string[]; __delayedShakes: number };
            return { plays: [...w['__delayedPlays']], shakes: w['__delayedShakes'] };
        });
        expect(duringDelay.plays, 'критический выстрел прозвучал').toContain('rifle_shot_sound');
        expect(duringDelay.plays, 'ни один недогруженный SFX не передан в Phaser sound.play').toEqual([
            'rifle_shot_sound'
        ]);
        expect(duringDelay.shakes, 'тряска камеры от взрыва работает и без готового звука').toBeGreaterThanOrEqual(1);
        expect(errors, 'Никаких ошибок консоли/pageerror пока sfx/ ещё задержаны').toEqual([]);

        // Release the requests and wait for all 25 SFX to be cached.
        await page.unroute(sfxRoute);
        const toRelease = held.splice(0);
        await Promise.all(toRelease.map((r) => r.continue().catch(() => undefined)));
        await waitForAllSfxDecoded(page);

        // A subsequent explosion event now plays barrel_explosion.
        await page.evaluate(() => {
            const w = window as unknown as { __delayedPlays: string[] };
            w['__delayedPlays'].length = 0;
        });
        await runExplosion();
        await expect
            .poll(
                async () =>
                    page.evaluate(() => {
                        const w = window as unknown as { __delayedPlays: string[] };
                        return w['__delayedPlays'].filter((k) => k === 'barrel_explosion').length;
                    }),
                { timeout: 5000, message: 'После загрузки sfx/ взрыв озвучивается barrel_explosion' }
            )
            .toBeGreaterThanOrEqual(1);

        expectNoErrors(errors);
    } finally {
        await page.unroute(sfxRoute).catch(() => undefined);
        const leftover = held.splice(0);
        await Promise.all(leftover.map((r) => r.continue().catch(() => undefined)));
    }
});

test('HTML5 Audio бэкенд (без window.AudioContext до загрузки): массивы тегов в кэше, все 25 SFX и фон 22+2, play без ошибки, рестарт без повторных запросов', async ({
    page,
    errors,
    traffic
}) => {
    test.setTimeout(90_000);
    await page.addInitScript(() => {
        const w = window as unknown as Record<string, unknown>;
        Object.defineProperty(w, 'AudioContext', { value: undefined, configurable: true, writable: true });
        Object.defineProperty(w, 'webkitAudioContext', { value: undefined, configurable: true, writable: true });
    });

    await openAndWaitReady(page);

    const backendInfo = await page.evaluate(() => {
        const g = window.__GAME__;
        if (!g) throw new Error('no __GAME__');
        return {
            webAudio: g.device.audio.webAudio,
            hasContext: Boolean((g.sound as unknown as { context?: unknown }).context),
            criticalIsTags: Array.isArray(g.cache.audio.get('rifle_shot_sound'))
        };
    });
    expect(backendInfo.webAudio, 'deviceAudio.webAudio выключен тестовым init script').toBe(false);
    expect(backendInfo.hasContext, 'выбран HTML5AudioSoundManager (нет AudioContext у менеджера)').toBe(false);
    expect(backendInfo.criticalIsTags, 'даже критические 3 грузятся как массивы HTMLAudioElement').toBe(true);

    // Wait for the 20 previous background SFX, 2 new ones (robot_step/robot_turn), and 2 horde sounds as tag arrays in cache.audio.
    const allKeys = [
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
        'boss_heart_fire',
        'robot_step',
        'robot_turn',
        'horde_music',
        'horde_roar'
    ];
    await expect
        .poll(
            async () =>
                page.evaluate((keys: string[]) => {
                    const g = window.__GAME__;
                    if (!g) return 0;
                    let count = 0;
                    for (const k of keys) {
                        const item: unknown = g.cache.audio.get(k);
                        if (Array.isArray(item) && item.length > 0) count++;
                    }
                    return count;
                }, allKeys),
            { timeout: 25_000, message: 'Все 25 SFX и 2 трека музыки в HTML5 cache.audio как массивы тегов' }
        )
        .toBe(27);

    // Unlock HTML5 if touch-locked and check that actual sound.play / playSfx calls play without errors.
    await page.evaluate(() => {
        const g = window.__GAME__;
        if (!g) throw new Error('no __GAME__');
        const sm = g.sound as unknown as { unlockAudio?: () => void };
        sm.unlockAudio?.();
    });
    await expect
        .poll(
            async () =>
                page.evaluate((keys: string[]) => {
                    const g = window.__GAME__;
                    if (!g) return false;
                    for (const k of keys.slice(0, 25)) {
                        const tags = g.cache.audio.get(k) as Array<{ dataset: { locked?: string }; error: unknown }>;
                        if (!tags.every((t) => t.dataset.locked !== 'true' && !t.error)) return false;
                    }
                    return true;
                }, allKeys),
            { timeout: 10_000, message: 'HTML5 теги разблокированы (или изначально unlocked на десктопе)' }
        )
        .toBe(true);

    const playResult = await page.evaluate((keys: string[]) => {
        const g = window.__GAME__;
        if (!g) throw new Error('no __GAME__');
        const gs = g.scene.getScene('GameScene') as GameScene;
        const playPrivate = gs as unknown as { playSfx(k: string): void };
        let playedSounds = 0;
        const origPlay = g.sound.play.bind(g.sound);
        g.sound.play = (key, extra) => {
            playedSounds++;
            return origPlay(key, extra);
        };
        for (const k of keys.slice(3, 25)) playPrivate.playSfx(k);
        playPrivate.playSfx('rifle_shot_sound');
        return { playedSounds };
    }, allKeys);
    expect(
        playResult.playedSounds,
        'все 22 фоновых SFX (включая robot_step/robot_turn) и критический выстрел проигрались на HTML5'
    ).toBe(23);
    await waitBrowserMs(page, 300);
    expectNoErrors(errors);

    // Restart GameScene (cleanupScene stops background prefetchers/listeners): the new scene sees the ready game.cache.audio,
    // makes no repeat HTTP requests to /assets/sfx/ or /assets/music/, and sounds continue playing.
    // <audio> can make extra range requests for the same file, so count UNIQUE file paths.
    const uniqueBgAudioPaths = (): Set<string> =>
        new Set(
            traffic.urls
                .map((u) => new URL(u).pathname)
                .filter((p) => p.startsWith('/assets/sfx/') || p.startsWith('/assets/music/'))
        );
    await expect
        .poll(() => uniqueBgAudioPaths().size, {
            timeout: 10_000,
            message: 'Все 22 SFX из sfx/ и 2 трека из music/ загружены по сети ровно по одному уникальному пути'
        })
        .toBe(24);
    const bgPathsBeforeRestart = uniqueBgAudioPaths();
    expect(
        [...bgPathsBeforeRestart].filter((p) => p.startsWith('/assets/sfx/')),
        '22 уникальных пути sfx/ загружены по сети, 20 прежних и 2 новых'
    ).toHaveLength(22);
    expect([...bgPathsBeforeRestart].some((p) => p.startsWith('/assets/sound/'))).toBe(false);
    // Allow any extra media tag range requests to finish before recording the raw HTTP request count.
    await waitBrowserMs(page, 800);
    const countBgAudioRequests = (): number =>
        traffic.urls.filter((u) => {
            const p = new URL(u).pathname;
            return p.startsWith('/assets/sfx/') || p.startsWith('/assets/music/');
        }).length;
    const trafficBeforeRestart = countBgAudioRequests();

    await page.evaluate(() => {
        const g = window.__GAME__;
        if (!g) throw new Error('no __GAME__');
        g.scene.getScene('GameScene')?.scene.restart();
    });
    await expect
        .poll(
            async () =>
                page.evaluate(() => {
                    const g = window.__GAME__;
                    if (!g || !g.scene.isActive('GameScene')) return false;
                    const gs = g.scene.getScene('GameScene') as GameScene;
                    return gs.network.isReady() && gs.network.self !== null;
                }),
            { timeout: 15_000, message: 'GameScene перезапущена и подключена на HTML5 бэкенде' }
        )
        .toBe(true);
    await waitBrowserMs(page, 1200);

    const afterRestart = await page.evaluate(() => {
        const g = window.__GAME__;
        if (!g) throw new Error('no __GAME__');
        const gs = g.scene.getScene('GameScene') as GameScene;
        (gs as unknown as { playSfx(k: string): void }).playSfx('robot_step');
        let tagKeys = 0;
        for (const k of ['reload', 'barrel_explosion', 'robot_step', 'robot_turn', 'horde_music', 'horde_roar']) {
            if (Array.isArray(g.cache.audio.get(k))) tagKeys++;
        }
        return { tagKeys };
    });
    expect(afterRestart.tagKeys).toBe(6);
    expect(
        countBgAudioRequests(),
        'после рестарта новых HTTP-запросов фоновых .ogg нет — новая сцена использует game cache'
    ).toBe(trafficBeforeRestart);
    expect([...uniqueBgAudioPaths()].toSorted()).toEqual([...bgPathsBeforeRestart].toSorted());
    expectNoErrors(errors);
});
