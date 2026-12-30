// oxlint-disable unicorn/consistent-function-scoping -- addInitScript сериализуется в браузер без внешних замыканий.
import type { Page } from '@playwright/test';

import type { GameScene } from '../../src/scenes/GameScene.ts';
import type { UIScene } from '../../src/scenes/UIScene.ts';

import { expect, expectNoErrors, readWsTrace, tapKey, test } from './fixtures.ts';

type ExtraSlotDebug = {
    network: { self: { id: string; x: number; y: number } | null; sessionToken: string | null };
};

function installTwoGamepadsInitScript(): void {
    interface PadMock {
        id: string;
        index: number;
        connected: boolean;
        mapping: string;
        timestamp: number;
        axes: number[];
        buttons: Array<{ pressed: boolean; value: number; touched: boolean }>;
        vibrationActuator: null;
    }
    const makePad = (index: number): PadMock => ({
        id: `E2E Coop Gamepad ${index}`,
        index,
        connected: true,
        mapping: 'standard',
        timestamp: performance.now(),
        axes: [0, 0, 0, 0],
        buttons: Array.from({ length: 17 }, () => ({ pressed: false, value: 0, touched: false })),
        vibrationActuator: null
    });
    const pads = [makePad(0), makePad(1)];
    (window as unknown as Record<string, unknown>)['__coopPads'] = pads;
    Object.defineProperty(navigator, 'getGamepads', {
        configurable: true,
        writable: true,
        value: (): PadMock[] => {
            for (const p of pads) p.timestamp = performance.now();
            return pads;
        }
    });
}

async function setPadButton(page: Page, padIndex: number, button: number, down: boolean): Promise<void> {
    await page.evaluate(
        ({ pi, b, d }) => {
            const pads = (
                window as unknown as Record<string, Array<{ buttons: Array<{ pressed: boolean; value: number }> }>>
            )['__coopPads'];
            if (!pads) throw new Error('coop pads не инициализированы');
            pads[pi].buttons[b] = { pressed: d, value: d ? 1 : 0 };
        },
        { pi: padIndex, b: button, d: down }
    );
}

async function pulsePadButton(page: Page, padIndex: number, button: number): Promise<void> {
    await setPadButton(page, padIndex, button, true);
    await page.evaluate(
        () => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    );
    await setPadButton(page, padIndex, button, false);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
}

function readLobbyText(page: Page): Promise<{ title: string; body: string; visible: boolean } | null> {
    return page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return null;
        const ui = game.scene.getScene('UIScene') as UIScene;
        const title = ui.children.getByName('pauseMenuTitle') as unknown as { text?: string } | null;
        const body = ui.children.getByName('pauseMenuBody') as unknown as { text?: string } | null;
        const bg = ui.children.getByName('pauseMenuBg') as unknown as { visible?: boolean } | null;
        return {
            title: String(title?.text ?? ''),
            body: String(body?.text ?? ''),
            visible: Boolean(bg?.visible)
        };
    });
}

async function readCoopPositions(page: Page): Promise<{ x1: number; x2: number; y1: number; y2: number }> {
    return page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const extras = (gs as unknown as { extraLocalSlots: ExtraSlotDebug[] }).extraLocalSlots;
        const a = gs.network.self!;
        const b = extras[0].network.self!;
        return { x1: a.x, x2: b.x, y1: a.y, y2: b.y };
    });
}

async function setPadAxisX(page: Page, padIndex: number, value: number): Promise<void> {
    await page.evaluate(
        ({ pi, v }) => {
            const pads = (window as unknown as Record<string, Array<{ axes: number[] }>>)['__coopPads'];
            if (!pads) throw new Error('coop pads не инициализированы');
            pads[pi].axes[0] = v;
        },
        { pi: padIndex, v: value }
    );
}

test('1. Локальный кооп на одном компе: меню при открытии без спавна, клава (Enter) + геймпад (A) добавляют двоих и заходят вместе', async ({
    page,
    context,
    errors
}) => {
    test.setTimeout(60_000);
    await context.addInitScript(installTwoGamepadsInitScript);
    await page.goto('/');

    // Дожидаемся отрисованного лобби в UIScene.
    await expect
        .poll(async () => (await readLobbyText(page))?.title, {
            timeout: 15_000,
            message: 'При открытии игры открывается меню лобби'
        })
        .toContain('Вход игроков');

    const trace0 = await readWsTrace(page);
    expect(trace0.sent.filter((m) => m.type === 'hello').length, 'до нажатия кнопок ни одного hello не ушло').toBe(0);
    expect(trace0.welcomeTimes.length, 'до нажатия кнопок welcome не приходил').toBe(0);
    await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        if (gs.localHero.sprite.visible) throw new Error('герой виден на карте во время лобби');
    });

    // Enter добавляет клавиатурного игрока — ещё без спавна.
    await tapKey(page, 'Enter');
    const afterEnter = await readLobbyText(page);
    expect(afterEnter?.visible).toBe(true);
    expect(afterEnter?.body).toContain('1. Клавиатура + мышь');
    expect((await readWsTrace(page)).sent.filter((m) => m.type === 'hello').length).toBe(0);

    // A на геймпаде 1 (индекс 1, не первый!) добавляет второго игрока на геймпад 1 — тоже ещё в лобби.
    await pulsePadButton(page, 1, 0);
    const afterPadA = await readLobbyText(page);
    expect(afterPadA?.body).toContain('2. Геймпад 2');
    expect((await readWsTrace(page)).sent.filter((m) => m.type === 'hello').length).toBe(0);

    // Start на подключённом геймпаде 1 — оба заходят вместе.
    await pulsePadButton(page, 1, 9);

    await expect
        .poll(
            async () =>
                page.evaluate(() => {
                    const game = window.__GAME__;
                    if (!game) return false;
                    const gs = game.scene.getScene('GameScene') as GameScene;
                    const extras = (gs as unknown as { extraLocalSlots: ExtraSlotDebug[] }).extraLocalSlots;
                    return Boolean(
                        gs.network?.isReady() &&
                        gs.network.self &&
                        extras.length === 1 &&
                        extras[0].network.self &&
                        !(gs as unknown as { lobbyMenu: unknown }).lobbyMenu
                    );
                }),
            { timeout: 15_000, message: 'Оба локальных игрока подключились и получили self одновременно' }
        )
        .toBe(true);

    const ids = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const extras = (gs as unknown as { extraLocalSlots: ExtraSlotDebug[] }).extraLocalSlots;
        return {
            id1: gs.network.playerId,
            token1: gs.network.sessionToken,
            id2: extras[0].network.self?.id ?? null,
            token2: extras[0].network.sessionToken,
            storedToken: sessionStorage.getItem('gungame.sessionToken')
        };
    });
    expect(ids.id1).toBeTruthy();
    expect(ids.id2).toBeTruthy();
    expect(ids.id2).not.toBe(ids.id1);
    const pairDist = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return Infinity;
        const gs = game.scene.getScene('GameScene') as GameScene;
        const extras = (gs as unknown as { extraLocalSlots: ExtraSlotDebug[] }).extraLocalSlots;
        const a = gs.network.self!;
        const b = extras[0].network.self!;
        return Math.hypot(a.x - b.x, a.y - b.y);
    });
    expect(pairDist, 'напарники локального коопа спавнятся рядом на одном экране').toBeLessThan(650);
    expect(ids.token2).not.toBe(ids.token1);
    expect(ids.storedToken, 'в sessionStorage остался токен первого игрока — F5 продолжит его сессию').toBe(ids.token1);

    // HUD второго игрока появился справа сверху, дубля P2 в remoteSprites нет.
    const hudState = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const ui = game.scene.getScene('UIScene') as UIScene;
        const gs = game.scene.getScene('GameScene') as GameScene;
        const extras = (gs as unknown as { extraLocalSlots: ExtraSlotDebug[] }).extraLocalSlots;
        const icon2 = ui.children.getByName('weaponIcon2');
        return {
            icon2Visible: icon2 ? Boolean((icon2 as unknown as { visible: boolean }).visible) : false,
            ammo2Text: ui.children.getByName('ammoText2')
                ? String((ui.children.getByName('ammoText2') as unknown as { text: string }).text)
                : '',
            p2InRemoteSprites: extras[0].network.self ? gs.remoteSprites.has(extras[0].network.self.id) : true
        };
    });
    expect(hudState.icon2Visible).toBe(true);
    expect(hudState.ammo2Text).toMatch(/^\d+ \/ ∞$/);
    expect(hudState.p2InRemoteSprites).toBe(false);

    // Геймпад 1 (индекс 1) двигает ТОЛЬКО своего персонажа P2, клавиатурный P1 стоит: удерживаем стик до фактического смещения.
    const before = await readCoopPositions(page);
    await page.evaluate(() => {
        const pads = (window as unknown as Record<string, Array<{ axes: number[] }>>)['__coopPads'];
        pads[1].axes[0] = 1;
    });
    try {
        await expect
            .poll(async () => (await readCoopPositions(page)).x2 - before.x2, { timeout: 5000 })
            .toBeGreaterThan(50);
    } finally {
        await page.evaluate(() => {
            const pads = (window as unknown as Record<string, Array<{ axes: number[] }>>)['__coopPads'];
            pads[1].axes[0] = 0;
        });
    }
    const after = await readCoopPositions(page);
    expect(Math.abs(after.x1 - before.x1), 'P1 не сдвинулся от геймпада P2').toBeLessThan(40);

    // Ввод клавиатурного игрока (A — влево) двигает P1 и не сдвигает геймпадного P2.
    const beforeKb = await readCoopPositions(page);
    await page.keyboard.down('KeyA');
    try {
        await expect
            .poll(async () => beforeKb.x1 - (await readCoopPositions(page)).x1, { timeout: 5000 })
            .toBeGreaterThan(40);
    } finally {
        await page.keyboard.up('KeyA');
    }
    const afterKb = await readCoopPositions(page);
    expect(Math.abs(afterKb.x2 - beforeKb.x2), 'P2 не сдвинулся от клавиш клавиатуры P1').toBeLessThan(40);

    expectNoErrors(errors);
});

test('2. Лобби: Backspace убирает добавленного игрока без входа, затем два Enter входят соло', async ({
    page,
    errors
}) => {
    test.setTimeout(45_000);
    await page.goto('/');
    await expect.poll(async () => (await readLobbyText(page))?.visible, { timeout: 15_000 }).toBe(true);

    await tapKey(page, 'Enter'); // добавил клавиатурного
    expect((await readLobbyText(page))?.body).toContain('1. Клавиатура + мышь');
    await tapKey(page, 'Backspace'); // убрал
    expect((await readLobbyText(page))?.body).not.toContain('1. Клавиатура + мышь');
    expect((await readWsTrace(page)).sent.filter((m) => m.type === 'hello').length).toBe(0);

    // Два быстрых Enter: добавить и сразу зайти соло.
    await tapKey(page, 'Enter');
    await tapKey(page, 'Enter');
    await expect
        .poll(async () => (await readWsTrace(page)).sent.filter((m) => m.type === 'hello').length, { timeout: 10_000 })
        .toBe(1);
    await expect.poll(async () => (await readLobbyText(page))?.visible, { timeout: 10_000 }).toBe(false);
    expectNoErrors(errors);
});

test('3. Локальный кооп на двух геймпадах без клавиатуры: A на pad 0 и pad 1, вход по Start, независимые стики, живой мир P2 при обрыве и возврате сокета P1', async ({
    page,
    context,
    errors
}) => {
    test.setTimeout(75_000);
    await context.addInitScript(installTwoGamepadsInitScript);

    type RouteWs = Parameters<Parameters<Page['routeWebSocket']>[1]>[0];
    const routesByPlayerId = new Map<string, RouteWs>();
    let blockNewSockets = false;
    await page.routeWebSocket(
        (url) => url.pathname.endsWith('/ws'),
        (ws) => {
            if (blockNewSockets) return; // новый сокет не проксируется к серверу — остаётся в CONNECTING
            const server = ws.connectToServer();
            ws.onMessage((message) => {
                server.send(message);
            });
            server.onMessage((message) => {
                if (typeof message === 'string') {
                    try {
                        const m = JSON.parse(message) as { type?: string; id?: string };
                        if (m.type === 'welcome' && typeof m.id === 'string') routesByPlayerId.set(m.id, ws);
                    } catch {
                        // Игнорируем не-JSON кадры.
                    }
                }
                ws.send(message);
            });
        }
    );

    await page.goto('/');
    await expect.poll(async () => (await readLobbyText(page))?.visible, { timeout: 15_000 }).toBe(true);

    await pulsePadButton(page, 0, 0);
    expect((await readLobbyText(page))?.body).toContain('1. Геймпад 1');
    await pulsePadButton(page, 1, 0);
    expect((await readLobbyText(page))?.body).toContain('2. Геймпад 2');
    await pulsePadButton(page, 0, 9); // Start на геймпаде 0 (уже добавлен) — входят оба.

    await expect
        .poll(
            async () =>
                page.evaluate(() => {
                    const game = window.__GAME__;
                    if (!game) return false;
                    const gs = game.scene.getScene('GameScene') as GameScene;
                    const extras = (gs as unknown as { extraLocalSlots: ExtraSlotDebug[] }).extraLocalSlots;
                    return Boolean(gs.network?.isReady() && gs.network.self && extras[0]?.network.self);
                }),
            { timeout: 15_000 }
        )
        .toBe(true);

    const ids = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const extras = (
            gs as unknown as {
                extraLocalSlots: Array<{ network: { playerId: string | null; self: { id: string } | null } }>;
            }
        ).extraLocalSlots;
        return { id1: gs.network.self!.id, id2: extras[0].network.self!.id };
    });
    expect(ids.id1).toBeTruthy();
    expect(ids.id2).not.toBe(ids.id1);
    expect(routesByPlayerId.get(ids.id1)).toBeTruthy();

    // Слот 0 привязан ровно к gamepadIndex 0, слот 1 — к gamepadIndex 1.
    const indices = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const extras = (
            gs as unknown as {
                extraLocalSlots: Array<{ input: { gamepadIndex?: number | null; keyboardEnabled: boolean } }>;
            }
        ).extraLocalSlots;
        return {
            pad0: gs.inputManager.gamepadIndex,
            pad1: extras[0].input.gamepadIndex,
            kb0: gs.inputManager.keyboardEnabled,
            kb1: extras[0].input.keyboardEnabled
        };
    });
    expect(indices).toEqual({ pad0: 0, pad1: 1, kb0: false, kb1: false });

    // Стик геймпада 0 двигает ТОЛЬКО P1; стик геймпада 1 — ТОЛЬКО P2.
    const beforeA = await readCoopPositions(page);
    await setPadAxisX(page, 0, 1);
    try {
        await expect
            .poll(async () => (await readCoopPositions(page)).x1 - beforeA.x1, { timeout: 5000 })
            .toBeGreaterThan(40);
    } finally {
        await setPadAxisX(page, 0, 0);
    }
    expect(Math.abs((await readCoopPositions(page)).x2 - beforeA.x2)).toBeLessThan(40);

    const beforeB = await readCoopPositions(page);
    await setPadAxisX(page, 1, -1);
    try {
        await expect
            .poll(async () => beforeB.x2 - (await readCoopPositions(page)).x2, { timeout: 5000 })
            .toBeGreaterThan(40);
    } finally {
        await setPadAxisX(page, 1, 0);
    }
    expect(Math.abs((await readCoopPositions(page)).x1 - beforeB.x1)).toBeLessThan(40);

    // Метки P1 и P2 видны над героями.
    const labelInfo = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return [];
        const gs = game.scene.getScene('GameScene') as unknown as {
            localLabels: Array<{ text: string; visible: boolean }>;
        };
        return gs.localLabels.map((l) => ({ text: l.text, visible: l.visible }));
    });
    expect(labelInfo).toEqual([
        { text: 'P1', visible: true },
        { text: 'P2', visible: true }
    ]);

    // Разрыв ТОЛЬКО сокета P1 и блокировка новых сокетов на окно проверки.
    blockNewSockets = true;
    routesByPlayerId.get(ids.id1)!.close({ code: 1000 });
    await expect
        .poll(async () =>
            page.evaluate(() => {
                const game = window.__GAME__;
                if (!game) return true;
                const gs = game.scene.getScene('GameScene') as GameScene;
                return gs.network.isReady();
            })
        )
        .toBe(false);

    const p2BeforeDrop = await readCoopPositions(page);
    await setPadAxisX(page, 1, 1);
    try {
        await expect
            .poll(
                async () =>
                    page.evaluate((x0) => {
                        const game = window.__GAME__;
                        if (!game) return false;
                        const gs = game.scene.getScene('GameScene') as GameScene;
                        const ui = game.scene.getScene('UIScene') as UIScene;
                        const extras = (
                            gs as unknown as {
                                extraLocalSlots: Array<{ network: { self: { x: number } | null } }>;
                            }
                        ).extraLocalSlots;
                        const worldSource = (gs as unknown as { worldNetwork(): unknown }).worldNetwork();
                        return (
                            extras[0].network.self !== null &&
                            extras[0].network.self.x - x0 > 35 &&
                            !gs.network.isReady() &&
                            !ui.overlayBg.visible &&
                            worldSource === extras[0].network &&
                            !gs.localHero.sprite.visible
                        );
                    }, p2BeforeDrop.x2),
                { timeout: 8000 }
            )
            .toBe(true);
    } finally {
        await setPadAxisX(page, 1, 0);
    }
    const p2AfterDrop = await readCoopPositions(page);
    expect(
        Math.abs(p2AfterDrop.x2 - p2BeforeDrop.x2),
        'P2 реально сдвинулся на геймпаде 1, пока сокет P1 закрыт'
    ).toBeGreaterThan(30);

    // Снимаем блокировку новых сокетов: P1 автоматически переподключается в ту же сессию (тот же id), мир продолжается без дублей.
    blockNewSockets = false;
    await expect
        .poll(
            async () =>
                page.evaluate((expectedId) => {
                    const game = window.__GAME__;
                    if (!game) return false;
                    const gs = game.scene.getScene('GameScene') as GameScene;
                    return gs.network.isReady() && gs.network.self?.id === expectedId && gs.localHero.sprite.visible;
                }, ids.id1),
            { timeout: 10_000, message: 'P1 вернулся в ту же сессию после снятия блокировки' }
        )
        .toBe(true);

    expectNoErrors(errors);
});
