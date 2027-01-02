import type { Page } from '@playwright/test';

import { computeOverlayState } from '../../shared/overlayText.ts';
import type { GameScene } from '../../src/scenes/GameScene.ts';

import {
    expect,
    expectNoErrors,
    installSoundSpy,
    installWsTrace,
    leaveLobbySolo,
    openAndWaitReady,
    projectBaseURL,
    readOverlay,
    readSelf,
    readSoundCalls,
    readTokenStorage,
    readUiFields,
    readWsTrace,
    requireSelf,
    setBloodForE2E,
    tapKey,
    test,
    waitBrowserMs,
    watchErrors
} from './fixtures.ts';
import { scenario12ProtocolGarbageResilience } from './sharedScenarios.ts';

function wsPathMatch(url: URL): boolean {
    return url.pathname.endsWith('/ws');
}

async function closeNetworkSocketForDisconnect(page: Page): Promise<void> {
    await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        // The public socket close method preserves the token: state is reconnecting and the automatic timer does not start.
        gs.network.closeSocketForReload();
    });
}

test('8. Офлайн: ни движения предсказания, ни стрельбы; Enter переподключает без потери id и позиции', async ({
    page,
    context,
    errors
}) => {
    test.setTimeout(60_000);
    await openAndWaitReady(page);
    await installSoundSpy(page);
    await waitBrowserMs(page, 400);

    const before = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const self = gs.network.self;
        if (!self) throw new Error('no self');
        return {
            playerId: gs.network.playerId,
            x: self.x,
            y: self.y,
            visualX: gs.localHero.sprite.x,
            visualY: gs.localHero.sprite.y
        };
    });
    const ammoTextBefore = (await readUiFields(page))?.ammoText;

    try {
        await context.setOffline(true);
        await closeNetworkSocketForDisconnect(page);

        await expect
            .poll(async () => (await readOverlay(page))?.visible, {
                timeout: 5000,
                message: 'Overlay потери связи появился'
            })
            .toBe(true);
        const overlayAtStart = await readOverlay(page);
        expect(overlayAtStart?.text).toContain('Соединение потеряно');

        const posAtDisconnect = await page.evaluate(() => {
            const game = window.__GAME__;
            if (!game) throw new Error('no __GAME__');
            const gs = game.scene.getScene('GameScene') as GameScene;
            return { x: gs.localHero.sprite.x, y: gs.localHero.sprite.y };
        });
        const sentOffsetOffline = (await readWsTrace(page)).sent.length;
        const wsCountOfflineStart = (await readWsTrace(page)).count;
        const soundOffsetOffline = (await readSoundCalls(page)).length;

        // Hold LMB and KeyD offline for 500 ms to check that the client neither predicts movement nor sends fire.
        await page.mouse.move(900, 360);
        await page.mouse.down();
        await page.keyboard.down('KeyD');
        try {
            await waitBrowserMs(page, 250);
            const overlayMid = await readOverlay(page);
            expect(overlayMid?.visible).toBe(true);
            await waitBrowserMs(page, 250);
        } finally {
            await page.keyboard.up('KeyD');
            await page.mouse.up();
        }

        const posAfterOfflineHold = await page.evaluate(() => {
            const game = window.__GAME__;
            if (!game) throw new Error('no __GAME__');
            const gs = game.scene.getScene('GameScene') as GameScene;
            const net = gs.network;
            return {
                x: gs.localHero.sprite.x,
                y: gs.localHero.sprite.y,
                isReady: net.isReady(),
                ammoSelf: net.self ? net.self.ammo : -1
            };
        });
        expect(
            Math.hypot(posAfterOfflineHold.x - posAtDisconnect.x, posAfterOfflineHold.y - posAtDisconnect.y)
        ).toBeLessThan(2);
        expect(Math.hypot(posAfterOfflineHold.x - before.visualX, posAfterOfflineHold.y - before.visualY)).toBeLessThan(
            2
        );
        expect((await readOverlay(page))?.visible).toBe(true);

        const traceAfterOffline = await readWsTrace(page);
        const sentDuringOffline = traceAfterOffline.sent.slice(sentOffsetOffline);
        expect(sentDuringOffline.filter((m) => m.type === 'input' && m.trigger === true)).toEqual([]);
        expect(traceAfterOffline.count, 'За время офлайна не создано новых игровых сокетов').toBe(wsCountOfflineStart);

        const shotSounds = (await readSoundCalls(page))
            .slice(soundOffsetOffline)
            .filter((c) => c.key.includes('_shot_sound'));
        expect(shotSounds, 'Звуков выстрелов за офлайн-окно не звучит').toEqual([]);
        expect((await readUiFields(page))?.ammoText).toBe(ammoTextBefore);
    } finally {
        await context.setOffline(false);
    }

    await tapKey(page, 'Enter');
    await expect
        .poll(
            async () =>
                page.evaluate(() => {
                    const game = window.__GAME__;
                    if (!game) return false;
                    const gs = game.scene.getScene('GameScene') as GameScene;
                    return gs.network.isReady() && gs.network.self !== null;
                }),
            { timeout: 15_000, message: 'Enter вызвал retryNow и связь восстановилась' }
        )
        .toBe(true);

    await expect.poll(async () => (await readOverlay(page))?.visible, { timeout: 5000 }).toBe(false);
    const after = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const self = gs.network.self;
        if (!self) throw new Error('no self после реконнекта');
        return { playerId: gs.network.playerId, selfId: self.id, x: self.x, y: self.y, hp: self.hp };
    });
    expect(after.playerId).toBe(before.playerId);
    expect(after.selfId).toBe(before.playerId);
    expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThan(5);
    expect(after.hp).toBe(100);
    expect(await readTokenStorage(page)).not.toBeNull();

    expectNoErrors(errors);
});

test('9. retryNow при задержанном welcome и защита UIScene от дублей при рестартах и реконнектах', async ({
    page,
    errors
}) => {
    test.setTimeout(90_000);
    let connectionIndex = 0;
    await page.routeWebSocket(wsPathMatch, (ws) => {
        const idx = connectionIndex++;
        const server = ws.connectToServer();
        ws.onMessage((message) => {
            server.send(message);
        });
        server.onMessage((message) => {
            // On the first connection deliberately hold welcome (a transport edge case): the socket is OPEN but not welcomed.
            if (idx === 0) return;
            ws.send(message);
        });
    });

    await page.goto('/');
    await leaveLobbySolo(page);
    await expect
        .poll(async () => (await readOverlay(page))?.text, {
            timeout: 15_000,
            message: 'Оверлей первичного подключения при задержанном welcome'
        })
        .toBe('Подключение к серверу…');
    await expect
        .poll(
            async () =>
                page.evaluate(() => {
                    const game = window.__GAME__;
                    if (!game) return -1;
                    const gs = game.scene.getScene('GameScene') as GameScene;
                    const rawWs = (gs.network as unknown as { ws?: { readyState?: number } | null }).ws;
                    return rawWs?.readyState ?? -1;
                }),
            { timeout: 5000, message: 'Сокет остаётся в состоянии OPEN' }
        )
        .toBe(1);

    const beforeRetry = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        return { isReady: gs.network.isReady(), welcomeCount: gs.network.welcomeCount };
    });
    expect(beforeRetry.isReady).toBe(false);
    expect(beforeRetry.welcomeCount).toBe(0);
    expect(connectionIndex).toBe(1);
    const wsCountBeforeRetry = (await readWsTrace(page)).count;

    // A real Enter press → GameScene consumeConfirm → network.retryNow().
    await tapKey(page, 'Enter');

    await expect
        .poll(
            async () =>
                page.evaluate(() => {
                    const game = window.__GAME__;
                    if (!game) return false;
                    const gs = game.scene.getScene('GameScene') as GameScene;
                    return gs.network.isReady();
                }),
            { timeout: 10_000, message: 'Новый сокет после Enter получил welcome и стал ready' }
        )
        .toBe(true);
    await expect.poll(() => connectionIndex, { timeout: 5000 }).toBe(2);
    expect((await readWsTrace(page)).count).toBeGreaterThan(wsCountBeforeRetry);
    expect((await readWsTrace(page)).count).toBe(2);
    expect(
        await page.evaluate(() => {
            const game = window.__GAME__;
            if (!game) return -1;
            return (game.scene.getScene('GameScene') as GameScene).network.welcomeCount;
        })
    ).toBe(1);
    await expect.poll(async () => (await readOverlay(page))?.visible).toBe(false);

    // Prepare a UIScene creation counter using the public uiReady event and references to instances.
    await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const w = window as unknown as {
            __uiReadyEvents?: number;
            __uiSceneRef?: unknown;
            __netRef?: unknown;
        };
        w['__uiReadyEvents'] = 0;
        w['__uiSceneRef'] = game.scene.getScene('UIScene');
        w['__netRef'] = gs.network;
        game.events.on('uiReady', () => {
            const ww = window as unknown as { __uiReadyEvents?: number };
            ww['__uiReadyEvents'] = (ww['__uiReadyEvents'] ?? 0) + 1;
        });
    });

    await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        game.scene.getScene('GameScene').scene.restart();
    });
    await page.evaluate(
        () =>
            new Promise<void>((resolve) => {
                requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
            })
    );

    const afterSceneRestart = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const w = window as unknown as {
            __uiReadyEvents?: number;
            __uiSceneRef?: unknown;
            __netRef?: unknown;
        };
        return {
            activeUiCount: game.scene.getScenes(true).filter((s) => s.scene.key === 'UIScene').length,
            sameUiInstance: game.scene.getScene('UIScene') === w['__uiSceneRef'],
            sameNetworkInstance: gs.network === w['__netRef'],
            uiReadyEvents: w['__uiReadyEvents'] ?? -1,
            welcomeCount: gs.network.welcomeCount,
            isReady: gs.network.isReady()
        };
    });
    expect(afterSceneRestart.activeUiCount).toBe(1);
    expect(afterSceneRestart.sameUiInstance).toBe(true);
    expect(afterSceneRestart.sameNetworkInstance).toBe(true);
    expect(afterSceneRestart.uiReadyEvents).toBe(0);
    expect(afterSceneRestart.welcomeCount).toBe(1);
    expect(afterSceneRestart.isReady).toBe(true);

    // Reconnecting with a new welcome must not recreate UIScene either.
    await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        (game.scene.getScene('GameScene') as GameScene).network.retryNow();
    });
    await expect
        .poll(
            async () =>
                page.evaluate(() => {
                    const game = window.__GAME__;
                    if (!game) return 0;
                    const gs = game.scene.getScene('GameScene') as GameScene;
                    return gs.network.isReady() ? gs.network.welcomeCount : 0;
                }),
            { timeout: 10_000 }
        )
        .toBe(2);
    expect(connectionIndex).toBe(3);

    const afterReconnect = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const w = window as unknown as { __uiReadyEvents?: number };
        return {
            activeUiCount: game.scene.getScenes(true).filter((s) => s.scene.key === 'UIScene').length,
            totalUiScenes: game.scene.getScenes(false).filter((s) => s.scene.key === 'UIScene').length,
            uiReadyEvents: w['__uiReadyEvents'] ?? -1
        };
    });
    expect(afterReconnect.activeUiCount).toBe(1);
    expect(afterReconnect.totalUiScenes).toBe(1);
    expect(afterReconnect.uiReadyEvents).toBe(0);

    expectNoErrors(errors);
});

test('10. Смена сессии (4001): без войны сокетов, токен стёрт, второй игрок продолжает', async ({
    page,
    browser,
    errors
}, testInfo) => {
    test.setTimeout(90_000);
    await openAndWaitReady(page);
    const traceA0 = await readWsTrace(page);
    const welcomeA = traceA0.received.find((m) => m.type === 'welcome');
    expect(welcomeA).toBeDefined();
    const tokenA = typeof welcomeA?.sessionToken === 'string' ? welcomeA.sessionToken : '';
    const idA = typeof welcomeA?.id === 'string' ? welcomeA.id : '';
    expect(tokenA.length).toBeGreaterThan(0);
    expect(await readTokenStorage(page)).toBe(tokenA);

    const ctxB = await browser.newContext({ baseURL: projectBaseURL(testInfo) });
    try {
        await installWsTrace(ctxB);
        if (process.env.GUNGAME_E2E_BLOOD !== '1') await setBloodForE2E(ctxB, false);
        await ctxB.addInitScript((token: string) => {
            sessionStorage.setItem('gungame.sessionToken', token);
        }, tokenA);
        const pageB = await ctxB.newPage();
        const errorsB = watchErrors(pageB);
        let socketsCreatedB = 0;
        pageB.on('websocket', () => {
            socketsCreatedB += 1;
        });

        const selfB = await openAndWaitReady(pageB);
        expect(selfB.id).toBe(idA);
        const tokenB = await readTokenStorage(pageB);
        expect(tokenB).not.toBeNull();
        expect(tokenB).not.toBe(tokenA);
        expect(socketsCreatedB).toBeGreaterThanOrEqual(1);
        expect((await readWsTrace(pageB)).count).toBe(1);

        await expect
            .poll(
                async () =>
                    page.evaluate(() => {
                        const game = window.__GAME__;
                        if (!game) return null;
                        const gs = game.scene.getScene('GameScene') as GameScene;
                        return {
                            state: gs.network.connectionState,
                            code: gs.network.lastCloseCode,
                            ready: gs.network.isReady()
                        };
                    }),
                { timeout: 8000 }
            )
            .toEqual({ state: 'replaced', code: 4001, ready: false });
        expect((await readWsTrace(page)).closes).toContain(4001);
        await expect.poll(() => readTokenStorage(page), { timeout: 5000 }).toBeNull();

        const expectedOverlay = computeOverlayState({
            state: 'replaced',
            isReady: false,
            isDead: false,
            respawnRemainingMs: 0
        });
        const overlayA = await readOverlay(page);
        expect(overlayA?.visible).toBe(true);
        expect(overlayA?.bgVisible).toBe(true);
        expect(overlayA?.text).toBe(expectedOverlay.text);
        expect(overlayA?.text.toUpperCase()).not.toContain('ENTER');

        // Observe for 3 s: the first client opens no new WebSocket.
        const wsCountAAtReplace = (await readWsTrace(page)).count;
        await waitBrowserMs(page, 3000);
        expect((await readWsTrace(page)).count).toBe(wsCountAAtReplace);
        expect((await readOverlay(page))?.visible).toBe(true);

        // Enter must not reclaim the session either.
        await tapKey(page, 'Enter');
        await waitBrowserMs(page, 300);
        expect((await readWsTrace(page)).count).toBe(wsCountAAtReplace);
        expect(
            await page.evaluate(() => {
                const game = window.__GAME__;
                if (!game) return '';
                return (game.scene.getScene('GameScene') as GameScene).network.connectionState;
            })
        ).toBe('replaced');

        // The second client continues playing and moving the same character idA.
        const xB0 = (await requireSelf(pageB)).x;
        await pageB.keyboard.down('KeyD');
        try {
            await expect
                .poll(async () => (await readSelf(pageB))?.x ?? xB0, { timeout: 8000 })
                .toBeGreaterThan(xB0 + 60);
        } finally {
            await pageB.keyboard.up('KeyD');
        }
        expect((await requireSelf(pageB)).id).toBe(idA);
        expect((await readWsTrace(page)).count).toBe(wsCountAAtReplace);
        expect((await readWsTrace(pageB)).count).toBe(1);

        expectNoErrors(errors);
        expectNoErrors(errorsB);
    } finally {
        await ctxB.close();
    }
});

test('11. F5 (page.reload) продолжает того же персонажа с той же позицией и новым токеном', async ({
    page,
    errors
}) => {
    await openAndWaitReady(page);
    await page.keyboard.down('KeyD');
    try {
        await waitBrowserMs(page, 400);
    } finally {
        await page.keyboard.up('KeyD');
    }
    await expect
        .poll(
            async () => {
                const s = await readSelf(page);
                return s ? Math.abs(s.vx) + Math.abs(s.vy) : 999;
            },
            { timeout: 5000 }
        )
        .toBeLessThan(5);
    await waitBrowserMs(page, 200);

    const before = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const net = gs.network;
        const self = net.self;
        if (!self) throw new Error('no self перед reload');
        return {
            id: net.playerId,
            x: self.x,
            y: self.y,
            hp: self.hp,
            token: sessionStorage.getItem('gungame.sessionToken')
        };
    });
    expect(before.token).not.toBeNull();

    await page.reload();

    await expect
        .poll(
            async () =>
                page.evaluate(() => {
                    const game = window.__GAME__;
                    if (!game) return false;
                    const gs = game.scene.getScene('GameScene') as GameScene | null;
                    if (!gs || !gs.network) return false;
                    return gs.network.isReady() && gs.network.self !== null;
                }),
            { timeout: 15_000, message: 'После reload клиент повторно подключился и получил self' }
        )
        .toBe(true);

    const after = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const net = gs.network;
        const self = net.self;
        if (!self) throw new Error('no self после reload');
        return {
            id: net.playerId,
            x: self.x,
            y: self.y,
            hp: self.hp,
            token: sessionStorage.getItem('gungame.sessionToken'),
            tokenProp: net.sessionToken,
            welcomeCount: net.welcomeCount,
            url: location.href,
            search: location.search
        };
    });
    expect(after.id).toBe(before.id);
    expect(after.token).not.toBeNull();
    expect(after.token).not.toBe(before.token);
    expect(after.tokenProp).toBe(after.token);
    expect(after.welcomeCount).toBe(1);
    expect(Math.hypot(after.x - before.x, after.y - before.y)).toBeLessThan(2);
    expect(after.hp).toBe(before.hp);
    expect(after.search).toBe('');
    expect(after.url).not.toContain('?');
    expect(after.url).not.toContain('session');
    await expect.poll(async () => (await readOverlay(page))?.visible).toBe(false);

    expectNoErrors(errors);
});

test('12. Мусор в протоколе и чужой welcome не валят игру; close 4002 → version-mismatch без реконнекта', async ({
    page,
    errors
}) => {
    test.setTimeout(90_000);
    await scenario12ProtocolGarbageResilience(page, errors);
});
