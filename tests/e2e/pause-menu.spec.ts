import type { Page } from '@playwright/test';

import type { GameScene } from '../../src/scenes/GameScene.ts';
import type { UIScene } from '../../src/scenes/UIScene.ts';

import {
    expect,
    expectNoErrors,
    openAndWaitReady,
    readOverlay,
    readSelf,
    readTokenStorage,
    readWsTrace,
    requireSelf,
    tapKey,
    test,
    waitBrowserMs
} from './fixtures.ts';

const DISCONNECTED_TEXT = 'Вы отключились — нажмите ENTER или A на геймпаде, чтобы вернуться';
const MENU_TITLE = 'Меню (сервер не на паузе)';
const CONTROLS_LINES = [
    'WASD — движение, Shift — бег',
    'Space — дэш, R — перезарядка',
    'G (удерж.) — граната, 1/2/3/колесо — оружие',
    'E — станок модификации, Enter — возрождение/повтор',
    'Геймпад: стики — движение/прицел, R2 — огонь',
    'A — бег (удерж.) / подтверждение, B — дэш, Y — перезарядка',
    'LB — граната, X — станок, D-pad ←/→ — оружие',
    'Esc / Start (9) — меню'
];

interface MenuUiState {
    bgVisible: boolean;
    titleVisible: boolean;
    title: string;
    body: string;
    footerVisible: boolean;
}

async function readMenuUi(page: Page): Promise<MenuUiState | null> {
    return page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return null;
        const ui = game.scene.getScene('UIScene') as UIScene | null;
        if (!ui) return null;
        const get = (name: string): { visible: boolean; text?: unknown } | null =>
            ui.children.getByName(name) as unknown as { visible: boolean; text?: unknown } | null;
        const bg = get('pauseMenuBg');
        const title = get('pauseMenuTitle');
        const body = get('pauseMenuBody');
        const footer = get('pauseMenuFooter');
        if (!bg || !title || !body || !footer) return null;
        return {
            bgVisible: bg.visible,
            titleVisible: title.visible,
            title: typeof title.text === 'string' ? title.text : '',
            body: typeof body.text === 'string' ? body.text : '',
            footerVisible: footer.visible
        };
    });
}

async function expectMenuOpen(page: Page): Promise<void> {
    await expect
        .poll(async () => (await readMenuUi(page))?.bgVisible ?? false, {
            timeout: 5000,
            message: 'pauseMenuBg.visible стал true (меню открыто)'
        })
        .toBe(true);
}

async function isNetworkReady(page: Page): Promise<boolean> {
    return page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return false;
        const gs = game.scene.getScene('GameScene') as GameScene | null;
        return Boolean(gs?.network.isReady());
    });
}

async function tapPadButton(page: Page, index: number): Promise<void> {
    const setButton = (down: boolean): Promise<void> =>
        page.evaluate(
            ({ buttonIndex, isDown }) => {
                const w = window as unknown as {
                    menuPadMock?: { buttons: Array<{ pressed: boolean; value: number }> };
                };
                const pad = w.menuPadMock;
                if (!pad) throw new Error('menuPadMock не установлен');
                const btn = pad.buttons[buttonIndex];
                if (!btn) throw new Error(`Нет кнопки геймпада ${buttonIndex}`);
                btn.pressed = isDown;
                btn.value = isDown ? 1 : 0;
            },
            { buttonIndex: index, isDown: down }
        );
    await setButton(true);
    try {
        await waitBrowserMs(page, 80);
    } finally {
        await setButton(false);
    }
    await waitBrowserMs(page, 80);
}

test('1. Esc открывает/закрывает меню, стрелки и Enter ведут на страницу «Управление» и обратно', async ({
    page,
    errors
}) => {
    test.setTimeout(60_000);
    await openAndWaitReady(page);
    await page.mouse.move(640, 360);

    const initial = await readMenuUi(page);
    expect(initial, 'В UIScene созданы все 4 объекта pauseMenu*').not.toBeNull();
    expect(initial?.bgVisible).toBe(false);
    expect(initial?.titleVisible).toBe(false);

    await tapKey(page, 'Escape');
    await expectMenuOpen(page);
    await expect.poll(async () => (await readMenuUi(page))?.title ?? '').toBe(MENU_TITLE);
    await expect
        .poll(async () => (await readMenuUi(page))?.body ?? '')
        .toBe('▸ Продолжить\n  Управление\n  Отключиться');

    await tapKey(page, 'ArrowDown');
    await expect
        .poll(async () => (await readMenuUi(page))?.body ?? '')
        .toBe('  Продолжить\n▸ Управление\n  Отключиться');

    // Проверяем цикличность перехода через нижний пункт и обратно вверх.
    await tapKey(page, 'ArrowDown');
    await expect
        .poll(async () => (await readMenuUi(page))?.body ?? '')
        .toBe('  Продолжить\n  Управление\n▸ Отключиться');
    await tapKey(page, 'ArrowUp');
    await expect
        .poll(async () => (await readMenuUi(page))?.body ?? '')
        .toBe('  Продолжить\n▸ Управление\n  Отключиться');

    await tapKey(page, 'Enter');
    await expect.poll(async () => (await readMenuUi(page))?.title ?? '').toBe('Управление');
    await expect
        .poll(async () => {
            const body = (await readMenuUi(page))?.body ?? '';
            return {
                lineCount: body.length > 0 ? body.split('\n').length : 0,
                missing: CONTROLS_LINES.filter((line) => !body.includes(line))
            };
        })
        .toEqual({ lineCount: 8, missing: [] });

    // Esc на справке возвращает в корень меню с выделением «Управление», меню не закрывается.
    await tapKey(page, 'Escape');
    await expect
        .poll(async () => {
            const m = await readMenuUi(page);
            return { bgVisible: m?.bgVisible ?? false, title: m?.title ?? '', body: m?.body ?? '' };
        })
        .toEqual({
            bgVisible: true,
            title: MENU_TITLE,
            body: '  Продолжить\n▸ Управление\n  Отключиться'
        });

    // Повторный Esc из корня закрывает меню.
    await tapKey(page, 'Escape');
    await expect
        .poll(async () => {
            const m = await readMenuUi(page);
            return { bgVisible: m?.bgVisible ?? true, titleVisible: m?.titleVisible ?? true };
        })
        .toEqual({ bgVisible: false, titleVisible: false });

    expectNoErrors(errors);
});

test('2. Открытое меню глушит движение, огонь, дэш и смену оружия и шлёт нулевой input', async ({ page, errors }) => {
    test.setTimeout(60_000);
    const startSelf = await openAndWaitReady(page);
    expect(startSelf.ammo).toBeGreaterThan(0);
    expect(startSelf.isDead).toBe(false);
    await expect
        .poll(async () => {
            const s = await readSelf(page);
            return s ? s.switchRemainingMs + s.reloadRemainingMs : -1;
        })
        .toBe(0);

    await page.mouse.move(900, 360);
    await tapKey(page, 'Escape');
    await expectMenuOpen(page);

    // Даём герою остановиться после возможного предсказанного сдвига, затем замеряем базовую точку.
    await waitBrowserMs(page, 250);
    const base = await requireSelf(page);
    const sentOffset = (await readWsTrace(page)).sent.length;

    await page.keyboard.down('KeyW');
    await page.mouse.down();
    try {
        await tapKey(page, 'Space');
        await tapKey(page, 'Digit2');
        await tapKey(page, 'KeyR');
        await waitBrowserMs(page, 500);
    } finally {
        await page.keyboard.up('KeyW');
        await page.mouse.up();
    }

    const during = await requireSelf(page);
    expect(
        Math.hypot(during.x - base.x, during.y - base.y),
        'За 500 мс зажатого W под меню серверная позиция не ушла (ни шаг, ни дэш)'
    ).toBeLessThan(10);
    expect(during.ammo, 'Патроны не тратятся при зажатой ЛКМ под меню').toBe(base.ammo);
    expect(during.weaponId, 'Digit2 не переключает оружие под меню').toBe(startSelf.weaponId);
    expect(during.reloadRemainingMs, 'R не запускает перезарядку под меню').toBe(0);

    const inputs = (await readWsTrace(page)).sent.slice(sentOffset).filter((m) => m.type === 'input');
    expect(inputs.length, 'Периодический sendInput продолжает идти под меню').toBeGreaterThanOrEqual(5);
    for (const msg of inputs) {
        expect({
            moveX: msg.moveX,
            moveY: msg.moveY,
            running: msg.running,
            trigger: msg.trigger,
            dash: msg.dash
        }).toEqual({ moveX: 0, moveY: 0, running: false, trigger: false, dash: false });
    }

    await tapKey(page, 'Escape');
    await expect.poll(async () => (await readMenuUi(page))?.bgVisible ?? true).toBe(false);

    // После закрытия управление возвращается: идём влево по чистому коридору спавна.
    const closedPos = await requireSelf(page);
    await page.keyboard.down('KeyA');
    try {
        await expect
            .poll(
                async () => {
                    const s = await readSelf(page);
                    return s ? Math.hypot(s.x - closedPos.x, s.y - closedPos.y) : 0;
                },
                { timeout: 5000, message: 'После закрытия меню герой снова двигается' }
            )
            .toBeGreaterThan(25);
    } finally {
        await page.keyboard.up('KeyA');
    }

    expectNoErrors(errors);
});

test('3. «Отключиться» закрывает сокет 1000 без авто-реконнекта, Enter возвращает в ту же сессию', async ({
    page,
    errors
}) => {
    test.setTimeout(60_000);
    const before = await openAndWaitReady(page);
    const tokenBefore = await readTokenStorage(page);
    expect(tokenBefore).not.toBeNull();

    await tapKey(page, 'Escape');
    await expectMenuOpen(page);
    await tapKey(page, 'ArrowDown');
    await tapKey(page, 'ArrowDown');
    await expect
        .poll(async () => (await readMenuUi(page))?.body ?? '')
        .toBe('  Продолжить\n  Управление\n▸ Отключиться');

    await tapKey(page, 'Enter');
    await expect
        .poll(async () => ({ ready: await isNetworkReady(page), bgVisible: (await readMenuUi(page))?.bgVisible }))
        .toEqual({ ready: false, bgVisible: false });

    await expect
        .poll(async () => {
            const ov = await readOverlay(page);
            return { visible: ov?.visible ?? false, text: ov?.text ?? '' };
        })
        .toEqual({ visible: true, text: DISCONNECTED_TEXT });

    await expect.poll(async () => (await readWsTrace(page)).closes).toContain(1000);
    expect(await readTokenStorage(page)).toBe(tokenBefore);

    // Окно длиннее первого авто-backoff (500 мс) и второго (1 с): сокет не должен пересоздаться сам.
    const wsCountAtClose = (await readWsTrace(page)).count;
    await waitBrowserMs(page, 1300);
    expect(await isNetworkReady(page)).toBe(false);
    expect((await readWsTrace(page)).count).toBe(wsCountAtClose);
    expect((await readOverlay(page))?.text).toBe(DISCONNECTED_TEXT);

    await tapKey(page, 'Enter');
    await expect
        .poll(
            async () => {
                const s = await readSelf(page);
                return (await isNetworkReady(page)) && s?.id === before.id;
            },
            { timeout: 15_000, message: 'Enter вызвал retryNow, welcome и снапшот self той же сессии' }
        )
        .toBe(true);
    await expect.poll(async () => (await readOverlay(page))?.visible).toBe(false);

    const after = await requireSelf(page);
    expect(after.id).toBe(before.id);
    expect(after.hp).toBe(before.hp);
    expect((await readWsTrace(page)).welcomeTimes.length).toBeGreaterThanOrEqual(2);

    expectNoErrors(errors);
});

test('4. Геймпад: Start (9) открывает/закрывает меню, D-pad ↓, A и B работают только для меню', async ({
    page,
    context,
    errors
}) => {
    test.setTimeout(60_000);
    await context.addInitScript(() => {
        interface PadButtonMock {
            pressed: boolean;
            value: number;
            touched: boolean;
        }
        interface PadMock {
            id: string;
            index: number;
            connected: boolean;
            mapping: string;
            timestamp: number;
            axes: number[];
            buttons: PadButtonMock[];
            vibrationActuator: null;
        }
        const buttons: PadButtonMock[] = [];
        for (let i = 0; i < 16; i++) buttons.push({ pressed: false, value: 0, touched: false });
        const pad: PadMock = {
            id: 'E2E Pause Menu Standard Gamepad',
            index: 0,
            connected: true,
            mapping: 'standard',
            timestamp: performance.now(),
            axes: [0, 0, 0, 0],
            buttons,
            vibrationActuator: null
        };
        (window as unknown as { menuPadMock?: PadMock }).menuPadMock = pad;
        Object.defineProperty(navigator, 'getGamepads', {
            configurable: true,
            writable: true,
            value: (): PadMock[] => {
                pad.timestamp = performance.now();
                return [pad];
            }
        });
    });

    try {
        await openAndWaitReady(page);

        await tapPadButton(page, 9);
        await expectMenuOpen(page);
        await expect
            .poll(async () => (await readMenuUi(page))?.body ?? '')
            .toBe('▸ Продолжить\n  Управление\n  Отключиться');

        await tapPadButton(page, 13);
        await expect
            .poll(async () => (await readMenuUi(page))?.body ?? '')
            .toBe('  Продолжить\n▸ Управление\n  Отключиться');

        const welcomeCountBeforeA = (await readWsTrace(page)).welcomeTimes.length;
        await tapPadButton(page, 0);
        await expect.poll(async () => (await readMenuUi(page))?.title ?? '').toBe('Управление');
        expect((await readMenuUi(page))?.bgVisible).toBe(true);
        // A не вызвал игровой retryNow/confirm: сокет остался прежним и подключённым.
        expect(await isNetworkReady(page)).toBe(true);
        expect((await readWsTrace(page)).welcomeTimes.length).toBe(welcomeCountBeforeA);

        // B на странице справки возвращает в корень меню, а не закрывает его и не запускает дэш.
        await tapPadButton(page, 1);
        await expect
            .poll(async () => {
                const m = await readMenuUi(page);
                return { bgVisible: m?.bgVisible ?? false, title: m?.title ?? '', body: m?.body ?? '' };
            })
            .toEqual({
                bgVisible: true,
                title: MENU_TITLE,
                body: '  Продолжить\n▸ Управление\n  Отключиться'
            });

        await tapPadButton(page, 9);
        await expect.poll(async () => (await readMenuUi(page))?.bgVisible ?? true).toBe(false);
    } finally {
        await page.evaluate(() => {
            const w = window as unknown as {
                menuPadMock?: { axes: number[]; buttons: Array<{ pressed: boolean; value: number }> };
            };
            if (w.menuPadMock) {
                w.menuPadMock.axes.fill(0);
                for (const b of w.menuPadMock.buttons) {
                    b.pressed = false;
                    b.value = 0;
                }
            }
            delete (navigator as unknown as Record<string, unknown>).getGamepads;
        });
    }

    expectNoErrors(errors);
});

test('5. Под открытым меню отпускание уже заряжаемой гранаты шлёт grenadeEnd, новый старт запрещён', async ({
    page,
    errors
}) => {
    test.setTimeout(60_000);
    await openAndWaitReady(page);
    const countSent = (type: string): Promise<number> =>
        readWsTrace(page).then((t) => t.sent.filter((m) => m.type === type).length);

    const startsBefore = await countSent('grenadeStart');
    const endsBefore = await countSent('grenadeEnd');

    await page.keyboard.down('KeyG');
    try {
        await expect.poll(() => countSent('grenadeStart')).toBe(startsBefore + 1);

        // Меню открывается прямо во время удержания G.
        await tapKey(page, 'Escape');
        await expectMenuOpen(page);
        await page.keyboard.up('KeyG');

        await expect.poll(() => countSent('grenadeEnd')).toBe(endsBefore + 1);
        await expect.poll(async () => (await readSelf(page))?.grenadeAmmo ?? -1).toBe(1);
    } finally {
        await page.keyboard.up('KeyG');
    }

    // Повторное нажатие G уже под открытым меню не начинает новую зарядку.
    await tapKey(page, 'KeyG');
    await waitBrowserMs(page, 200);
    expect(await countSent('grenadeStart')).toBe(startsBefore + 1);

    expectNoErrors(errors);
});

interface MenuObjectBounds {
    visible: boolean;
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
}

type MenuBoundsSet = {
    bg: MenuObjectBounds;
    title: MenuObjectBounds;
    body: MenuObjectBounds;
    footer: MenuObjectBounds;
};

async function readMenuBounds(page: Page): Promise<MenuBoundsSet | null> {
    return page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return null;
        const ui = game.scene.getScene('UIScene') as UIScene | null;
        if (!ui) return null;
        const read = (name: string): MenuObjectBounds | null => {
            const obj = ui.children.getByName(name) as unknown as {
                visible: boolean;
                getBounds(): MenuObjectBounds;
            } | null;
            if (!obj) return null;
            const b = obj.getBounds();
            return {
                visible: obj.visible,
                left: b.left,
                top: b.top,
                right: b.right,
                bottom: b.bottom,
                width: b.width,
                height: b.height
            };
        };
        const bg = read('pauseMenuBg');
        const title = read('pauseMenuTitle');
        const body = read('pauseMenuBody');
        const footer = read('pauseMenuFooter');
        if (!bg || !title || !body || !footer) return null;
        return { bg, title, body, footer };
    });
}

function expectPauseMenuGeometry(m: MenuBoundsSet, vw: number, vh: number): void {
    for (const [name, b] of Object.entries(m)) {
        expect(b.visible, `${name}.visible === true`).toBe(true);
        expect(b.width, `${name} width > 0`).toBeGreaterThan(0);
        expect(b.height, `${name} height > 0`).toBeGreaterThan(0);
    }
    expect(m.footer.top - m.body.bottom, 'низ body выше верха footer с зазором ≥ 4 px').toBeGreaterThanOrEqual(4);
    expect(m.title.top, 'верх title внутри bg').toBeGreaterThanOrEqual(m.bg.top - 1);
    expect(m.footer.bottom, 'низ footer внутри bg (допуск 2 px)').toBeLessThanOrEqual(m.bg.bottom + 2);
    expect(m.body.left, 'левый край body внутри bg').toBeGreaterThanOrEqual(m.bg.left - 1);
    expect(m.body.right, 'правый край body внутри bg').toBeLessThanOrEqual(m.bg.right + 1);
    expect(m.bg.left, 'bg.left >= 0').toBeGreaterThanOrEqual(0);
    expect(m.bg.right, `bg.right <= ${vw}`).toBeLessThanOrEqual(vw);
    expect(m.bg.top, 'bg.top >= 0').toBeGreaterThanOrEqual(0);
    expect(m.bg.bottom, `bg.bottom <= ${vh}`).toBeLessThanOrEqual(vh);
}

test('6. Справка «Управление» на 480×640 не перекрывает footer и не вылезает за фон/окно, а resize перестраивает меню', async ({
    page,
    errors
}) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 480, height: 640 });
    await openAndWaitReady(page);

    await tapKey(page, 'Escape');
    await expectMenuOpen(page);
    await tapKey(page, 'ArrowDown');
    await tapKey(page, 'Enter');
    await expect.poll(async () => (await readMenuUi(page))?.title ?? '').toBe('Управление');

    await expect
        .poll(
            async () => {
                const m = await readMenuBounds(page);
                if (!m) return false;
                return (
                    m.footer.top - m.body.bottom >= 4 &&
                    m.footer.bottom <= m.bg.bottom + 2 &&
                    m.title.top >= m.bg.top - 1
                );
            },
            { message: 'На 480×640 body, footer и title уложены внутри фона меню без наложения' }
        )
        .toBe(true);

    const narrow = await readMenuBounds(page);
    expect(narrow).not.toBeNull();
    if (!narrow) throw new Error('pauseMenu объекты не найдены на 480×640');
    expectPauseMenuGeometry(narrow, 480, 640);

    // Меню остаётся открытым: перерисовка на resize должна перецентрировать фон в (512, 384) и переложить текст.
    await page.setViewportSize({ width: 1024, height: 768 });
    await expect
        .poll(
            async () => {
                const m = await readMenuBounds(page);
                if (!m) return false;
                return (
                    Math.abs((m.bg.left + m.bg.right) / 2 - 512) < 2 &&
                    Math.abs((m.bg.top + m.bg.bottom) / 2 - 384) < 2 &&
                    m.footer.top - m.body.bottom >= 4 &&
                    m.footer.bottom <= m.bg.bottom + 2 &&
                    m.title.top >= m.bg.top - 1
                );
            },
            { timeout: 5000, message: 'После resize фон меню центрируется в (512, 384), а тексты не накладываются' }
        )
        .toBe(true);

    const wide = await readMenuBounds(page);
    expect(wide).not.toBeNull();
    if (!wide) throw new Error('pauseMenu объекты не найдены на 1024×768');
    expect(Math.abs((wide.bg.left + wide.bg.right) / 2 - 512)).toBeLessThan(2);
    expect(Math.abs((wide.bg.top + wide.bg.bottom) / 2 - 384)).toBeLessThan(2);
    expectPauseMenuGeometry(wide, 1024, 768);

    // Esc на странице справки возвращает в корень (меню открыто), повторный Esc закрывает меню.
    await tapKey(page, 'Escape');
    await expect.poll(async () => (await readMenuUi(page))?.title ?? '').toBe(MENU_TITLE);
    expect((await readMenuUi(page))?.bgVisible).toBe(true);
    await tapKey(page, 'Escape');
    await expect.poll(async () => (await readMenuUi(page))?.bgVisible ?? true).toBe(false);

    expectNoErrors(errors);
});
