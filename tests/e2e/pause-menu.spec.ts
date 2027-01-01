import { execFileSync } from 'node:child_process';

import type { Page } from '@playwright/test';

import { WEAPONS } from '../../shared/weapons.ts';
import type { GameScene } from '../../src/scenes/GameScene.ts';
import type { UIScene } from '../../src/scenes/UIScene.ts';

import {
    expect,
    expectNoErrors,
    openAndWaitReady,
    readSelf,
    readWsTrace,
    requireSelf,
    installSoundSpy,
    projectBaseURL,
    readSoundCalls,
    setBloodForE2E,
    tapKey,
    test,
    waitBrowserMs,
    watchErrors
} from './fixtures.ts';

const MENU_TITLE = 'Меню (сервер не на паузе)';

function rootBody(selectedIndex: number, sfx = 100, music = 100, graphics = 'Обычная'): string {
    const labels = [
        'Продолжить',
        `Громкость эффектов: ${sfx}%`,
        `Громкость музыки: ${music}%`,
        `Графика: ${graphics}`,
        'Управление'
    ];
    return labels.map((label, i) => (i === selectedIndex ? '▸ ' : '  ') + label).join('\n');
}
const CONTROLS_LINES = [
    'WASD — движение, Shift — бег',
    'Space — дэш, R — перезарядка',
    'G (удерж.) — граната, 1/2/3/колесо — оружие',
    'E — станок модификации, Enter — возрождение/повтор',
    'Геймпад: стики — движение/прицел, R2 — огонь',
    'A — бег (удерж.) / подтверждение, B — дэш, Y — перезарядка',
    'LB — граната, X — станок, D-pad ←/→ — оружие',
    'Esc / Start (9) — меню',
    'O (в меню) — меню читов'
];

interface MenuUiState {
    bgVisible: boolean;
    titleVisible: boolean;
    title: string;
    body: string;
    footer: string;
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
            footer: typeof footer.text === 'string' ? footer.text : '',
            footerVisible: footer.visible
        };
    });
}

async function tapKeys(page: Page, key: string, times: number): Promise<void> {
    await Array.from({ length: times }).reduce<Promise<void>>(
        (chain) => chain.then(() => tapKey(page, key)),
        Promise.resolve()
    );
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
        return Boolean(gs?.network?.isReady());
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
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(0));
    expect((await readMenuUi(page))?.body ?? '').not.toContain('Отключиться');

    await tapKey(page, 'ArrowDown');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(1));
    await tapKey(page, 'ArrowDown');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(2));
    await tapKey(page, 'ArrowDown');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(3));
    await tapKey(page, 'ArrowDown');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(4));

    // Проверяем цикличность перехода по всем 5 пунктам и обратно вверх.
    await tapKey(page, 'ArrowDown');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(0));
    await tapKey(page, 'ArrowUp');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(4));
    expect((await readMenuUi(page))?.body ?? '').not.toContain('Отключиться');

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
        .toEqual({ lineCount: 9, missing: [] });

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
            body: rootBody(4)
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

test('3. В меню 5 пунктов и ни одно действие меню не разрывает соединение', async ({ page, errors }) => {
    test.setTimeout(60_000);
    const before = await openAndWaitReady(page);
    const wsBefore = await readWsTrace(page);

    const expectSameConnection = async (label: string): Promise<void> => {
        expect(await isNetworkReady(page), `${label}: network.isReady() === true`).toBe(true);
        expect((await readWsTrace(page)).count, `${label}: число WebSocket-соединений не выросло`).toBe(wsBefore.count);
        expect((await requireSelf(page)).id, `${label}: self.id тот же`).toBe(before.id);
    };

    await tapKey(page, 'Escape');
    await expectMenuOpen(page);
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(0));
    expect((await readMenuUi(page))?.body ?? '').not.toContain('Отключиться');
    await expectSameConnection('открытие меню');

    await tapKey(page, 'ArrowDown');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(1));
    await tapKey(page, 'ArrowUp');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(0));
    await tapKey(page, 'ArrowUp');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(4));
    await tapKey(page, 'ArrowDown');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(0));
    expect((await readMenuUi(page))?.body ?? '').not.toContain('Отключиться');
    await expectSameConnection('навигация ↑/↓ по 5 пунктам');

    await tapKey(page, 'ArrowUp');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(4));
    await tapKey(page, 'Enter');
    await expect.poll(async () => (await readMenuUi(page))?.title ?? '').toBe('Управление');
    await expectSameConnection('Enter на «Управление»');

    await tapKey(page, 'Escape');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(4));
    await expectSameConnection('Esc из справки в корень');

    // Сначала закрываем по Esc, затем повторно открываем и закрываем Enter на «Продолжить».
    await tapKey(page, 'Escape');
    await expect.poll(async () => (await readMenuUi(page))?.bgVisible ?? true).toBe(false);
    await expectSameConnection('Esc в корне закрыл меню');

    await tapKey(page, 'Escape');
    await expectMenuOpen(page);
    await tapKey(page, 'ArrowUp');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(4));
    await tapKey(page, 'ArrowDown');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(0));
    await tapKey(page, 'Enter');
    await expect.poll(async () => (await readMenuUi(page))?.bgVisible ?? true).toBe(false);
    await expectSameConnection('Enter на «Продолжить» закрыл меню');

    const traceAfter = await readWsTrace(page);
    expect(traceAfter.closes, 'ни один сокет не закрывался кодом 1000 из меню').not.toContain(1000);
    expect(traceAfter.welcomeTimes.length).toBe(wsBefore.welcomeTimes.length);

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
        await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(0));

        await tapPadButton(page, 12);
        await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(4));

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
                body: rootBody(4)
            });

        await tapPadButton(page, 9);
        await expect.poll(async () => (await readMenuUi(page))?.bgVisible ?? true).toBe(false);

        // Повторно открываем по Start и закрываем в корне кнопкой B (она же dash): рывка быть не должно.
        const posBeforeB = await requireSelf(page);
        const sentBeforeB = (await readWsTrace(page)).sent.length;
        await tapPadButton(page, 9);
        await expectMenuOpen(page);
        await tapPadButton(page, 1);
        await expect.poll(async () => (await readMenuUi(page))?.bgVisible ?? true).toBe(false);
        const sentAfterB = (await readWsTrace(page)).sent.slice(sentBeforeB);
        expect(
            sentAfterB.some((m) => m.type === 'input' && m.dash === true),
            'закрытие меню кнопкой B в корне не отправляет input с dash: true'
        ).toBe(false);
        const posAfterB = await requireSelf(page);
        expect(Math.hypot(posAfterB.x - posBeforeB.x, posAfterB.y - posBeforeB.y)).toBeLessThan(20);
        expect(await isNetworkReady(page)).toBe(true);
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

interface MenuSharpnessItem {
    x: number;
    y: number;
    fontSize: string;
    color: string;
}

type MenuSharpnessSet = {
    bg: MenuSharpnessItem;
    title: MenuSharpnessItem;
    body: MenuSharpnessItem;
    footer: MenuSharpnessItem;
};

async function readMenuSharpness(page: Page): Promise<MenuSharpnessSet | null> {
    return page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return null;
        const ui = game.scene.getScene('UIScene') as UIScene | null;
        if (!ui) return null;
        const read = (name: string): MenuSharpnessItem | null => {
            const obj = ui.children.getByName(name) as unknown as {
                x: number;
                y: number;
                style?: { fontSize?: string; color?: string };
            } | null;
            if (!obj) return null;
            return {
                x: obj.x,
                y: obj.y,
                fontSize: obj.style?.fontSize ?? '',
                color: obj.style?.color ?? ''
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

function expectMenuSharpness(s: MenuSharpnessSet | null, label: string): void {
    expect(s, `${label}: объекты меню найдены`).not.toBeNull();
    if (!s) throw new Error(`pauseMenu объекты не найдены (${label})`);
    for (const [name, item] of Object.entries(s)) {
        expect(Number.isInteger(item.x), `${label}: ${name}.x целое число (${item.x})`).toBe(true);
        expect(Number.isInteger(item.y), `${label}: ${name}.y целое число (${item.y})`).toBe(true);
    }
    expect(
        Number.parseFloat(s.body.fontSize),
        `${label}: кегль pauseMenuBody ≥ 18px (фактически ${s.body.fontSize})`
    ).toBeGreaterThanOrEqual(18);
    expect(s.body.color.toLowerCase(), `${label}: цвет pauseMenuBody белый #ffffff`).toBe('#ffffff');
    expect(Number.parseFloat(s.title.fontSize), `${label}: кегль pauseMenuTitle ≥ 26px`).toBeGreaterThanOrEqual(26);
    expect(s.title.color.toLowerCase(), `${label}: цвет pauseMenuTitle #ffffff`).toBe('#ffffff');
    expect(
        Number.parseFloat(s.footer.fontSize),
        `${label}: кегль pauseMenuFooter ≥ 15px (фактически ${s.footer.fontSize})`
    ).toBeGreaterThanOrEqual(15);
    expect(s.footer.color.toLowerCase(), `${label}: цвет footer не серый #b8c4d0, а светлый #e8eef5`).toBe('#e8eef5');
}

test('6. Справка «Управление» чёткая (кегль ≥ 18px, белый цвет, целые координаты) и не перекрывает footer на разных окнах', async ({
    page,
    errors
}) => {
    test.setTimeout(60_000);
    await page.setViewportSize({ width: 480, height: 640 });
    await openAndWaitReady(page);

    await tapKey(page, 'Escape');
    await expectMenuOpen(page);
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(0));

    // Корень меню из 5 пунктов тоже укладывается на узком окне без перекрытий и с чётким кеглем.
    await expect
        .poll(async () => {
            const m = await readMenuBounds(page);
            return Boolean(m && m.footer.top - m.body.bottom >= 4 && m.footer.bottom <= m.bg.bottom + 2);
        })
        .toBe(true);
    const rootNarrow = await readMenuBounds(page);
    expect(rootNarrow).not.toBeNull();
    if (!rootNarrow) throw new Error('pauseMenu объекты корня не найдены на 480×640');
    expectPauseMenuGeometry(rootNarrow, 480, 640);
    expectMenuSharpness(await readMenuSharpness(page), '480×640 корень');

    await tapKey(page, 'ArrowUp');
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
    expectMenuSharpness(await readMenuSharpness(page), '480×640 справка');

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
    expectMenuSharpness(await readMenuSharpness(page), '1024×768 справка');

    // Нечётный размер окна 1367×773: целые координаты всех 4 объектов, непересечение и вписывание в окно.
    await page.setViewportSize({ width: 1367, height: 773 });
    await expect
        .poll(
            async () => {
                const m = await readMenuBounds(page);
                if (!m) return false;
                return (
                    m.footer.top - m.body.bottom >= 4 &&
                    m.footer.bottom <= m.bg.bottom + 2 &&
                    m.title.top >= m.bg.top - 1 &&
                    m.bg.top >= 0 &&
                    m.bg.bottom <= 773
                );
            },
            { timeout: 5000, message: 'После resize 1367×773 тексты не накладываются и меню внутри окна' }
        )
        .toBe(true);
    const odd = await readMenuBounds(page);
    if (!odd) throw new Error('pauseMenu объекты не найдены на 1367×773');
    expectPauseMenuGeometry(odd, 1367, 773);
    expectMenuSharpness(await readMenuSharpness(page), '1367×773 справка');

    // Esc на странице справки возвращает в корень (меню открыто), повторный Esc закрывает меню.
    await tapKey(page, 'Escape');
    await expect.poll(async () => (await readMenuUi(page))?.title ?? '').toBe(MENU_TITLE);
    expect((await readMenuUi(page))?.bgVisible).toBe(true);
    await tapKey(page, 'Escape');
    await expect.poll(async () => (await readMenuUi(page))?.bgVisible ?? true).toBe(false);

    expectNoErrors(errors);
});

test('7. Громкость эффектов и музыки регулируется раздельно, влияет на SFX и переживает F5', async ({
    page,
    errors
}) => {
    test.setTimeout(60_000);
    await openAndWaitReady(page);
    await page.mouse.move(640, 360);
    await installSoundSpy(page);

    await tapKey(page, 'Escape');
    await expectMenuOpen(page);
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(0));
    const footer = (await readMenuUi(page))?.footer ?? '';
    const commitMatch = /Сборка: ([0-9a-f]{7})\b/.exec(footer);
    expect(commitMatch, `футер меню содержит короткий hex-хэш коммита (${footer})`).not.toBeNull();
    const expectedShortSha = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim();
    expect(commitMatch?.[1]).toBe(expectedShortSha);

    await tapKey(page, 'ArrowDown');
    await tapKey(page, 'ArrowLeft');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(1, 90, 100));
    await tapKey(page, 'ArrowLeft');
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(1, 80, 100));

    await tapKey(page, 'ArrowDown');
    await tapKeys(page, 'ArrowLeft', 5);
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(2, 80, 50));
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('gungame.volume') ?? '{}'))).toEqual({
        sfx: 80,
        music: 50
    });

    // Музыка стоит на 50%, но дэш (SFX) звучит с громкостью эффектов 80%.
    await tapKey(page, 'Escape');
    await expect.poll(async () => (await readMenuUi(page))?.bgVisible ?? true).toBe(false);
    const markBeforeDash = (await readSoundCalls(page)).length;
    await tapKey(page, 'Space');
    await expect
        .poll(async () => {
            const dash = (await readSoundCalls(page))
                .slice(markBeforeDash)
                .find((c) => c.key === 'dash_1' || c.key === 'dash_2');
            return dash?.volume ?? 0;
        })
        .toBeCloseTo(0.8, 5);

    // Громкость эффектов в 0%: стрельба реально тратит патроны, но звук выстрела не создаётся.
    await tapKey(page, 'Escape');
    await expectMenuOpen(page);
    await tapKey(page, 'ArrowDown');
    await tapKeys(page, 'ArrowLeft', 8);
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(1, 0, 50));
    await tapKey(page, 'Escape');
    await expect.poll(async () => (await readMenuUi(page))?.bgVisible ?? true).toBe(false);

    const ammoBefore = (await requireSelf(page)).ammo;
    expect(ammoBefore).toBeGreaterThanOrEqual(2);
    const markBeforeShoot = (await readSoundCalls(page)).length;
    await page.mouse.down();
    try {
        await expect
            .poll(async () => (await readSelf(page))?.ammo ?? ammoBefore, { timeout: 4000 })
            .toBeLessThanOrEqual(ammoBefore - 2);
    } finally {
        await page.mouse.up();
    }
    await waitBrowserMs(page, 150);
    const shotCalls = (await readSoundCalls(page)).slice(markBeforeShoot).filter((c) => c.key === WEAPONS.rifle.sound);
    expect(shotCalls, 'при громкости эффектов 0% звуки выстрелов не играют').toHaveLength(0);

    // F5: сохранённые значения подхватываются в новой сцене и показываются в меню.
    await page.reload();
    await expect
        .poll(async () =>
            page.evaluate(() => {
                const game = window.__GAME__;
                if (!game) return false;
                const gs = game.scene.getScene('GameScene') as GameScene | null;
                return Boolean(gs && gs.network && gs.network.isReady() && gs.network.self !== null);
            })
        )
        .toBe(true);
    await tapKey(page, 'Escape');
    await expectMenuOpen(page);
    await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(0, 0, 50));
    expect(await page.evaluate(() => JSON.parse(localStorage.getItem('gungame.volume') ?? '{}'))).toEqual({
        sfx: 0,
        music: 50
    });

    expectNoErrors(errors);
});

interface GraphicsLiveSample {
    canvasWidth: number;
    cssWidth: number;
    worldViewWidth: number;
    hasEffects: boolean;
    flashTexWidth: number;
    flashOriginX: number;
    stored: string | null;
}

async function readGraphicsSample(page: Page): Promise<GraphicsLiveSample | null> {
    return page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return null;
        const gs = game.scene.getScene('GameScene') as GameScene | null;
        if (!gs || !gs.flashManager) return null;
        const fm = gs.flashManager as unknown as { slots: Array<{ sprite: { displayOriginX: number } }> };
        return {
            canvasWidth: game.canvas.width,
            cssWidth: Math.round(game.canvas.getBoundingClientRect().width),
            worldViewWidth: gs.cameras.main.worldView.width,
            hasEffects: gs.effects !== null,
            flashTexWidth: (game.textures.get('flash_0').source[0] as { width?: number } | undefined)?.width ?? 0,
            flashOriginX: fm.slots[0]?.sprite.displayOriginX ?? 0,
            stored: localStorage.getItem('gungame.graphicsQuality')
        };
    });
}

test('8. «Графика: Обычная / Низкая» переключается вживую (DPR ≤ 1, пул эффектов, вспышки) с неизменным обзором и переживает F5', async ({
    browser
}, testInfo) => {
    test.setTimeout(60_000);
    const context = await browser.newContext({
        baseURL: projectBaseURL(testInfo),
        viewport: { width: 1280, height: 720 },
        deviceScaleFactor: 2
    });
    try {
        if (process.env.GUNGAME_E2E_BLOOD !== '1') await setBloodForE2E(context, false);
        const page = await context.newPage();
        const errors = watchErrors(page);
        await openAndWaitReady(page);
        await page.mouse.move(640, 360);

        const initial = await readGraphicsSample(page);
        expect(initial?.canvasWidth, 'на DPR 2 обычный режим рисует физический буфер 2560').toBe(2560);
        expect(initial?.cssWidth).toBe(1280);
        expect(initial?.worldViewWidth ?? 0).toBeCloseTo(2560, 1);
        expect(initial?.hasEffects).toBe(true);
        expect(initial?.flashTexWidth).toBe(512);
        expect(initial?.flashOriginX).toBe(256);
        expect(initial?.stored).toBeNull();

        await tapKey(page, 'Escape');
        await expectMenuOpen(page);
        await tapKey(page, 'ArrowDown');
        await tapKey(page, 'ArrowDown');
        await tapKey(page, 'ArrowDown');
        await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(3));

        // Стрелка → сразу переводит в «Низкая» без перезагрузки страницы.
        await tapKey(page, 'ArrowRight');
        await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(3, 100, 100, 'Низкая'));
        await expect
            .poll(async () => {
                const s = await readGraphicsSample(page);
                return {
                    canvasWidth: s?.canvasWidth,
                    cssWidth: s?.cssWidth,
                    worldViewWidth: Math.round(s?.worldViewWidth ?? 0),
                    hasEffects: s?.hasEffects,
                    flashTexWidth: s?.flashTexWidth,
                    flashOriginX: s?.flashOriginX,
                    stored: s?.stored
                };
            })
            .toEqual({
                canvasWidth: 1280,
                cssWidth: 1280,
                worldViewWidth: 2560,
                hasEffects: false,
                flashTexWidth: 256,
                flashOriginX: 128,
                stored: 'low'
            });

        // Подсветка мира и управление после смены буфера продолжают работать: закрываем меню и идём влево по коридору спавна.
        await tapKey(page, 'Escape');
        await expect.poll(async () => (await readMenuUi(page))?.bgVisible ?? true).toBe(false);
        const xBefore = (await requireSelf(page)).x;
        await page.keyboard.down('KeyA');
        try {
            await expect.poll(async () => (await requireSelf(page)).x - xBefore, { timeout: 5000 }).toBeLessThan(-25);
        } finally {
            await page.keyboard.up('KeyA');
        }

        // Повторно открываем, выбираем «Графика» и переключаем обратно клавишей Enter — живьём восстанавливаются и пул, и DPR.
        await tapKey(page, 'Escape');
        await expectMenuOpen(page);
        await tapKey(page, 'ArrowDown');
        await tapKey(page, 'ArrowDown');
        await tapKey(page, 'ArrowDown');
        await tapKey(page, 'Enter');
        await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(3));
        await expect
            .poll(async () => {
                const s = await readGraphicsSample(page);
                return s ? [s.canvasWidth, s.hasEffects, s.flashTexWidth, s.flashOriginX, s.stored] : null;
            })
            .toEqual([2560, true, 512, 256, 'normal']);

        // Переключаем обратно в «Низкая» и проверяем применение на свежей сцене после F5.
        await tapKey(page, 'ArrowLeft');
        await expect.poll(async () => (await readMenuUi(page))?.body ?? '').toBe(rootBody(3, 100, 100, 'Низкая'));
        await tapKey(page, 'Escape');
        await expect.poll(async () => (await readMenuUi(page))?.bgVisible ?? true).toBe(false);

        await page.reload();
        await expect
            .poll(async () => {
                const ready = await isNetworkReady(page);
                const s = await readGraphicsSample(page);
                return ready && s !== null
                    ? [s.canvasWidth, s.hasEffects, s.flashTexWidth, s.flashOriginX, s.stored]
                    : null;
            })
            .toEqual([1280, false, 256, 128, 'low']);

        expectNoErrors(errors);
    } finally {
        await context.close();
    }
});

test('9. В корне меню видны живой пинг и серверные P95/P99 за 5 минут, без наложений на окнах и без разрыва связи', async ({
    page,
    errors
}) => {
    test.setTimeout(60_000);
    await openAndWaitReady(page);
    await page.mouse.move(640, 360);

    await tapKey(page, 'Escape');
    await expectMenuOpen(page);

    const statsLineRe = /Пинг: \d+ мс · Сервер P95\/P99 \(5 мин\): \d+\.\d \/ \d+\.\d мс/;
    await expect
        .poll(async () => (await readMenuUi(page))?.footer ?? '', {
            timeout: 8000,
            message: 'Футер корня меню показывает числовые пинг и серверные P95/P99 за 5 минут'
        })
        .toMatch(statsLineRe);
    expect((await readMenuUi(page))?.footerVisible, 'футер с диагностикой виден').toBe(true);

    // Живое обновление БЕЗ клавиатурных событий: меняем отдаваемые значения и ждём периодический pushMenu из GameScene.update.
    await page.evaluate(() => {
        const w = window as unknown as {
            savedMenuDiag?: GameScene['network']['getMenuDiagnostics'];
            __GAME__?: { scene: { getScene(name: string): GameScene | null } };
        };
        const gs = w.__GAME__?.scene.getScene('GameScene');
        if (!gs || !w.__GAME__) throw new Error('GameScene не найдена');
        w.savedMenuDiag = gs.network.getMenuDiagnostics;
        gs.network.getMenuDiagnostics = () => ({ pingMs: 333, serverP95Ms: 12.3, serverP99Ms: 45.6 });
    });
    try {
        await expect
            .poll(async () => (await readMenuUi(page))?.footer ?? '', {
                timeout: 5000,
                message: 'Меню само обновляет строку диагностики раз в секунду без клавиш'
            })
            .toContain('Пинг: 333 мс · Сервер P95/P99 (5 мин): 12.3 / 45.6 мс');
    } finally {
        await page.evaluate(() => {
            const w = window as unknown as {
                savedMenuDiag?: GameScene['network']['getMenuDiagnostics'];
                __GAME__?: { scene: { getScene(name: string): GameScene | null } };
            };
            const gs = w.__GAME__?.scene.getScene('GameScene');
            if (gs && w.savedMenuDiag) gs.network.getMenuDiagnostics = w.savedMenuDiag;
            delete w.savedMenuDiag;
        });
    }
    await expect
        .poll(
            async () => {
                const footer = (await readMenuUi(page))?.footer ?? '';
                return statsLineRe.test(footer) && !footer.includes('Пинг: 333 мс');
            },
            { timeout: 5000, message: 'После снятия мока футер вернулся к реальным данным, а не к строке с 333 мс' }
        )
        .toBe(true);

    const isLaidOutCleanly = async (): Promise<boolean> => {
        const m = await readMenuBounds(page);
        return Boolean(m && m.footer.top - m.body.bottom >= 4 && m.footer.bottom <= m.bg.bottom + 2);
    };
    await expect.poll(isLaidOutCleanly).toBe(true);
    expectMenuSharpness(await readMenuSharpness(page), 'корень с диагностикой');

    // На узком окне 480×640 ждём реального пересчёта ширины фона (720 → 456) и проверяем отсутствие наложений.
    await page.setViewportSize({ width: 480, height: 640 });
    await expect
        .poll(
            async () => {
                const m = await readMenuBounds(page);
                return m ? Math.abs(m.bg.right - m.bg.left - 456) < 2 : false;
            },
            { timeout: 5000, message: 'После resize фон меню пересчитан под логическую ширину 480' }
        )
        .toBe(true);
    await expect.poll(isLaidOutCleanly, { timeout: 5000 }).toBe(true);
    expectMenuSharpness(await readMenuSharpness(page), '480×640 корень с диагностикой');

    // Страница «Управление» остаётся с однострочным футером, обратно в корень — строка диагностики на месте.
    await tapKey(page, 'ArrowUp');
    await tapKey(page, 'Enter');
    await expect.poll(async () => (await readMenuUi(page))?.title ?? '').toBe('Управление');
    expect((await readMenuUi(page))?.footer).toBe('Esc / B / Start — назад');
    await tapKey(page, 'Escape');
    await expect.poll(async () => (await readMenuUi(page))?.footer ?? '').toMatch(statsLineRe);

    const stillReady = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return false;
        const gs = game.scene.getScene('GameScene') as GameScene | null;
        return Boolean(gs?.network?.isReady());
    });
    expect(stillReady, 'диагностика в меню не разрывает соединение').toBe(true);
    expectNoErrors(errors);
});
