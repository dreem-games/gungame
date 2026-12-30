import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import type Phaser from 'phaser';

import { loadSrcModule } from './srcModuleLoader.ts';
import { makeUiStubScene, type StubObj } from './uiStubUtils.ts';

const menuMod = await loadSrcModule<typeof import('../../../src/core/pauseMenu.ts')>('src/core/pauseMenu.ts');
const eventsMod = await loadSrcModule<typeof import('../../../src/core/events.ts')>('src/core/events.ts');
const { UIScene } = await loadSrcModule<typeof import('../../../src/scenes/UIScene.ts')>('src/scenes/UIScene.ts');

const {
    PAUSE_MENU_INDEX,
    PAUSE_MENU_ITEM_COUNT,
    initialPauseMenuState,
    stepPauseMenu,
    computePauseMenuView,
    formatMenuDiagnosticsLine
} = menuMod;
const { HUD_EVENTS, emitHudMenu, onHudMenu } = eventsMod;

type MenuState = ReturnType<typeof initialPauseMenuState>;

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

function deepFreeze<T>(value: T): T {
    if (value !== null && typeof value === 'object') {
        for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
        Object.freeze(value);
    }
    return value;
}

const LAST_INDEX = PAUSE_MENU_ITEM_COUNT - 1; // controls = 4

function selectedBodyIndex(body: string): number {
    return body.split('\n').findIndex((line) => line.startsWith('▸ '));
}

test('pauseMenu: единая модель PAUSE_MENU_ITEMS согласована с PAUSE_MENU_INDEX, COUNT и состоянием открытия', () => {
    assert.deepEqual(
        menuMod.PAUSE_MENU_ITEMS.map((item) => item.id),
        ['continue', 'sfx', 'music', 'graphics', 'controls']
    );
    assert.equal(PAUSE_MENU_ITEM_COUNT, menuMod.PAUSE_MENU_ITEMS.length);
    assert.equal(PAUSE_MENU_ITEM_COUNT, 5);
    assert.deepEqual(PAUSE_MENU_INDEX, { continue: 0, sfx: 1, music: 2, graphics: 3, controls: 4 });
    assert.deepEqual(initialPauseMenuState(), { open: false, page: 'menu', selectedIndex: 0 });
    assert.notEqual(initialPauseMenuState(), initialPauseMenuState(), 'каждый вызов возвращает новый объект');

    const closed = deepFreeze<MenuState>({ open: false, page: 'menu', selectedIndex: 0 });
    for (const ev of [
        {},
        { confirm: true },
        { up: true },
        { down: true },
        { left: true },
        { right: true },
        { back: true },
        { confirm: true, up: true, down: true, left: true, right: true, back: true },
        { toggle: false, confirm: true }
    ]) {
        const res = stepPauseMenu(closed, ev);
        assert.equal(res.action, 'none', `закрытое меню игнорирует ${JSON.stringify(ev)}`);
        assert.equal(res.state, closed);
    }

    for (const ev of [{ toggle: true }, { toggle: true, confirm: true, up: true, right: true, back: true }]) {
        const res = stepPauseMenu(closed, ev);
        assert.deepEqual(res, { state: { open: true, page: 'menu', selectedIndex: 0 }, action: 'opened' });
    }
});

test('pauseMenu: циклическая навигация up/down по всем индексам 0..COUNT-1, up+down и кламп диапазона', () => {
    for (let from = 0; from < PAUSE_MENU_ITEM_COUNT; from++) {
        const base: MenuState = { open: true, page: 'menu', selectedIndex: from };
        assert.equal(stepPauseMenu(base, { down: true }).state.selectedIndex, (from + 1) % PAUSE_MENU_ITEM_COUNT);
        assert.equal(
            stepPauseMenu(base, { up: true }).state.selectedIndex,
            (from - 1 + PAUSE_MENU_ITEM_COUNT) % PAUSE_MENU_ITEM_COUNT
        );
    }
    const s: MenuState = { open: true, page: 'menu', selectedIndex: 1 };
    const both = stepPauseMenu(s, { up: true, down: true });
    assert.equal(both.action, 'none');
    assert.equal(both.state, s, 'up+down одновременно — нулевой dir без смены state');

    for (const weird of [-5, 99, PAUSE_MENU_ITEM_COUNT, -1, 42]) {
        for (const ev of [{ down: true }, { up: true }]) {
            const nav = stepPauseMenu({ open: true, page: 'menu', selectedIndex: weird }, ev);
            assert.ok(
                nav.state.selectedIndex >= 0 && nav.state.selectedIndex < PAUSE_MENU_ITEM_COUNT,
                `индекс ${weird} приведён в диапазон 0..${LAST_INDEX}`
            );
        }
    }
});

test('pauseMenu: confirm действует по типу пункта модели (continue/controls/volume), action не disconnect', () => {
    for (let i = 0; i < PAUSE_MENU_ITEM_COUNT; i++) {
        const itemId = menuMod.PAUSE_MENU_ITEMS[i].id;
        const res = stepPauseMenu({ open: true, page: 'menu', selectedIndex: i }, { confirm: true });
        if (itemId === 'continue') {
            assert.deepEqual(res, { state: initialPauseMenuState(), action: 'closed' });
        } else if (itemId === 'controls') {
            assert.deepEqual(res, {
                state: { open: true, page: 'controls', selectedIndex: PAUSE_MENU_INDEX.controls },
                action: 'none'
            });
        } else {
            assert.equal(res.action, 'none');
            assert.equal(res.state.open, true);
            assert.equal(res.state.page, 'menu');
        }
    }
    assert.deepEqual(stepPauseMenu({ open: true, page: 'menu', selectedIndex: 99 }, { confirm: true }), {
        state: { open: true, page: 'controls', selectedIndex: PAUSE_MENU_INDEX.controls },
        action: 'none'
    });

    for (let selectedIndex = -1; selectedIndex <= PAUSE_MENU_ITEM_COUNT; selectedIndex++) {
        for (const ev of [{ toggle: true }, { back: true }, { toggle: true, confirm: true, down: true }]) {
            assert.deepEqual(stepPauseMenu({ open: true, page: 'menu', selectedIndex }, ev), {
                state: { open: false, page: 'menu', selectedIndex: 0 },
                action: 'closed'
            });
        }
    }

    const allowedActions = new Set(['none', 'opened', 'closed']);
    for (const open of [false, true]) {
        for (const page of ['menu', 'controls'] as const) {
            for (const selectedIndex of [-1, 0, 1, 2, 3, 4, 7]) {
                for (const ev of [
                    {},
                    { toggle: true },
                    { up: true },
                    { down: true },
                    { left: true },
                    { right: true },
                    { back: true },
                    { confirm: true },
                    { confirm: true, down: true, right: true },
                    { toggle: true, confirm: true, up: true, down: true, back: true }
                ]) {
                    assert.ok(allowedActions.has(stepPauseMenu({ open, page, selectedIndex }, ev).action));
                }
            }
        }
    }
});

test('pauseMenu: left/right настраивают только слайдеры sfx/music и переключают graphics, на остальных пунктах no-op', () => {
    const sfx = { open: true, page: 'menu' as const, selectedIndex: PAUSE_MENU_INDEX.sfx };
    assert.deepEqual(stepPauseMenu(sfx, { right: true }), {
        state: sfx,
        action: 'none',
        volumeStep: { target: 'sfx', deltaPercent: 10 }
    });
    assert.deepEqual(stepPauseMenu(sfx, { left: true }), {
        state: sfx,
        action: 'none',
        volumeStep: { target: 'sfx', deltaPercent: -10 }
    });

    const music = { open: true, page: 'menu' as const, selectedIndex: PAUSE_MENU_INDEX.music };
    assert.deepEqual(stepPauseMenu(music, { right: true }), {
        state: music,
        action: 'none',
        volumeStep: { target: 'music', deltaPercent: 10 }
    });
    assert.deepEqual(stepPauseMenu(music, { left: true }), {
        state: music,
        action: 'none',
        volumeStep: { target: 'music', deltaPercent: -10 }
    });

    const graphics = { open: true, page: 'menu' as const, selectedIndex: PAUSE_MENU_INDEX.graphics };
    for (const ev of [{ left: true }, { right: true }, { confirm: true }]) {
        const res = stepPauseMenu(graphics, ev);
        assert.equal(res.graphicsToggle, true);
        assert.equal(res.volumeStep, undefined);
    }

    for (const idx of [PAUSE_MENU_INDEX.continue, PAUSE_MENU_INDEX.controls]) {
        const base = { open: true, page: 'menu' as const, selectedIndex: idx };
        for (const ev of [{ left: true }, { right: true }, { left: true, right: true }]) {
            const res = stepPauseMenu(base, ev);
            assert.equal(res.volumeStep, undefined);
            assert.equal(res.graphicsToggle, undefined);
            assert.equal(res.state, base);
        }
    }
    assert.equal(stepPauseMenu(sfx, { left: true, right: true }).volumeStep, undefined);
    const controls = { open: true, page: 'controls' as const, selectedIndex: PAUSE_MENU_INDEX.controls };
    assert.equal(stepPauseMenu(controls, { left: true }).volumeStep, undefined);
    assert.equal(stepPauseMenu(controls, { right: true }).graphicsToggle, undefined);
});

test('pauseMenu: страница controls возвращается в корень по toggle/back/confirm с выделением «Управление»', () => {
    const controls = deepFreeze({
        open: true,
        page: 'controls' as const,
        selectedIndex: PAUSE_MENU_INDEX.controls
    });
    for (const ev of [{ toggle: true }, { back: true }, { confirm: true }, { confirm: true, up: true, down: true }]) {
        const res = stepPauseMenu(controls, ev);
        assert.equal(res.action, 'none');
        assert.deepEqual(res.state, { open: true, page: 'menu', selectedIndex: PAUSE_MENU_INDEX.controls });
    }
    for (const ev of [{}, { up: true }, { down: true }, { left: true }, { right: true }]) {
        assert.equal(stepPauseMenu(controls, ev).state, controls);
    }
});

test('pauseMenu: stepPauseMenu не мутирует замороженный входной state ни в одной ветке', () => {
    const snapshots: Array<{ state: MenuState; snapshot: string }> = [];
    const mk = (s: MenuState): MenuState => {
        const frozen = deepFreeze({ ...s });
        snapshots.push({ state: frozen, snapshot: JSON.stringify(frozen) });
        return frozen;
    };

    mk({ open: false, page: 'menu', selectedIndex: 0 });
    stepPauseMenu(closedState(), { confirm: true, up: true });
    stepPauseMenu(closedState(), { toggle: true });

    for (const selectedIndex of [0, 1, 2, 3, 4, 99, -1]) {
        const openMenu = mk({ open: true, page: 'menu', selectedIndex });
        for (const ev of [
            { toggle: true },
            { back: true },
            { confirm: true },
            { up: true },
            { down: true },
            { left: true },
            { right: true },
            { up: true, down: true },
            { left: true, right: true },
            {}
        ]) {
            const before = JSON.stringify(openMenu);
            stepPauseMenu(openMenu, ev);
            assert.equal(JSON.stringify(openMenu), before, `вход не изменился при ${JSON.stringify(ev)}`);
        }
    }

    const controls = mk({ open: true, page: 'controls', selectedIndex: PAUSE_MENU_INDEX.controls });
    for (const ev of [{ toggle: true }, { back: true }, { confirm: true }, { up: true }, { right: true }, {}]) {
        stepPauseMenu(controls, ev);
        assert.equal(controls.page, 'controls');
    }
    for (const { state, snapshot } of snapshots) assert.equal(JSON.stringify(state), snapshot);
});

function closedState(): MenuState {
    return { open: false, page: 'menu', selectedIndex: 0 };
}

test('computePauseMenuView: точные подписи модели, проценты, подпись графики, хэш сборки и справка (единое место проверки текста)', () => {
    assert.deepEqual(computePauseMenuView(closedState()), {
        visible: false,
        page: 'menu',
        title: '',
        body: '',
        footer: ''
    });

    const volumes = { sfx: 30, music: 70 };
    const labels = ['Продолжить', 'Громкость эффектов: 30%', 'Громкость музыки: 70%', 'Графика: Низкая', 'Управление'];
    for (let i = 0; i < PAUSE_MENU_ITEM_COUNT; i++) {
        const view = computePauseMenuView({ open: true, page: 'menu', selectedIndex: i }, volumes, 'low', '1a2b3c4');
        assert.deepEqual(view, {
            visible: true,
            page: 'menu',
            title: 'Меню (сервер не на паузе)',
            body: labels.map((label, idx) => (idx === i ? '▸ ' : '  ') + label).join('\n'),
            footer: '↑/↓ — выбор · ←/→ — настройка · Enter / A — действие · Esc / Start — закрыть\nСборка: 1a2b3c4'
        });
        assert.equal(selectedBodyIndex(view.body), i);
    }
    assert.deepEqual(menuMod.menuItemLabel('graphics', volumes, 'normal'), 'Графика: Обычная');
    assert.equal(
        computePauseMenuView({ open: true, page: 'menu', selectedIndex: 0 }).body,
        '▸ Продолжить\n  Громкость эффектов: 100%\n  Громкость музыки: 100%\n  Графика: Обычная\n  Управление'
    );
    assert.ok(
        computePauseMenuView({ open: true, page: 'menu', selectedIndex: 0 }, volumes, 'normal', '').footer.endsWith(
            '\nСборка: dev'
        )
    );
    assert.equal(selectedBodyIndex(computePauseMenuView({ open: true, page: 'menu', selectedIndex: -5 }).body), -1);

    const controlsView = computePauseMenuView({
        open: true,
        page: 'controls',
        selectedIndex: PAUSE_MENU_INDEX.controls
    });
    assert.deepEqual(controlsView, {
        visible: true,
        page: 'controls',
        title: 'Управление',
        body: CONTROLS_LINES.join('\n'),
        footer: 'Esc / B / Start — назад'
    });
    assert.equal(controlsView.body.split('\n').length, 9);
});

test('emitHudMenu / onHudMenu: типизированная доставка hudMenu на game.events и отписка', () => {
    assert.equal(HUD_EVENTS.hudMenu, 'hudMenu');
    const emitter = new EventEmitter();
    const game = { events: emitter } as unknown as Phaser.Game;
    const got: Array<ReturnType<typeof computePauseMenuView>> = [];
    const off = onHudMenu(game, (p: ReturnType<typeof computePauseMenuView>) => got.push(p));

    const payload = computePauseMenuView({ open: true, page: 'menu', selectedIndex: 0 });
    emitHudMenu(game, payload);
    assert.deepEqual(got, [payload]);
    assert.equal(emitter.listenerCount('hudMenu'), 1);

    off();
    emitHudMenu(game, computePauseMenuView(initialPauseMenuState()));
    assert.equal(got.length, 1, 'после отписки слушатель hudMenu не вызывается');
});

test('UIScene: событие hudMenu показывает/прячет 4 именованных объекта и снимает подписку в cleanup без утечек', () => {
    const h = makeUiStubScene(UIScene);
    const findObj = (name: string): StubObj => {
        const obj = h.createdObjects.find((o) => o.name === name);
        assert.ok(obj !== undefined, `UIScene создала объект с именем ${name}`);
        return obj;
    };

    h.ui.create();
    for (const name of ['pauseMenuBg', 'pauseMenuTitle', 'pauseMenuBody', 'pauseMenuFooter']) {
        assert.equal(findObj(name).visible, false, `${name} изначально скрыт`);
    }
    assert.equal(h.gameEvents.listenerCount('hudMenu'), 1, 'после create ровно одна подписка на hudMenu');

    const menuView = computePauseMenuView({ open: true, page: 'menu', selectedIndex: 3 });
    emitHudMenu(h.game, menuView);
    for (const name of ['pauseMenuBg', 'pauseMenuTitle', 'pauseMenuBody', 'pauseMenuFooter']) {
        assert.equal(findObj(name).visible, true, `${name} виден при открытом меню`);
    }
    assert.equal(findObj('pauseMenuTitle').text, menuView.title);
    assert.equal(findObj('pauseMenuBody').text, menuView.body);
    assert.equal(findObj('pauseMenuFooter').text, menuView.footer);

    const controlsView = computePauseMenuView({
        open: true,
        page: 'controls',
        selectedIndex: PAUSE_MENU_INDEX.controls
    });
    emitHudMenu(h.game, controlsView);
    assert.equal(findObj('pauseMenuTitle').text, 'Управление');
    assert.equal(findObj('pauseMenuBody').text, CONTROLS_LINES.join('\n'));
    assert.equal(findObj('pauseMenuFooter').text, 'Esc / B / Start — назад');

    emitHudMenu(h.game, computePauseMenuView(initialPauseMenuState()));
    for (const name of ['pauseMenuBg', 'pauseMenuTitle', 'pauseMenuBody', 'pauseMenuFooter']) {
        assert.equal(findObj(name).visible, false, `${name} скрыт после закрытия меню`);
    }

    h.cleanup();
    assert.equal(h.gameEvents.listenerCount('hudMenu'), 0, 'после cleanup подписок hudMenu нет');

    // 5 циклов create/cleanup на одном game.events не накапливают слушателей hudMenu.
    for (let i = 0; i < 5; i++) {
        h.ui.create();
        assert.equal(h.gameEvents.listenerCount('hudMenu'), 1, `цикл ${i}: одна подписка hudMenu`);
        h.cleanup();
        assert.equal(h.gameEvents.listenerCount('hudMenu'), 0, `цикл ${i}: 0 подписок после cleanup`);
    }
});

type StyledStub = StubObj & {
    height?: number;
    setStyle?: (style: {
        fontSize?: string;
        color?: string;
        lineSpacing?: number;
        wordWrap?: { width?: number };
    }) => void;
};

function attachMeasuredText(obj: StubObj, initialFontSize: number): { fontSize: () => string; color: () => string } {
    let fontSize = initialFontSize;
    let lineSpacing = 5;
    let color = '#ffffff';
    let wrapWidth = 424;
    const s = obj as StyledStub;
    const compute = (): void => {
        const charsPerLine = Math.max(8, Math.floor(wrapWidth / (fontSize * 0.62)));
        const lines = (obj.text || ' ').split('\n');
        const visualLines = lines.reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / charsPerLine)), 0);
        s.height = Math.round(visualLines * fontSize * 1.32 + Math.max(0, visualLines - 1) * lineSpacing);
    };
    s.setStyle = (style) => {
        if (style.fontSize) fontSize = Number.parseFloat(style.fontSize);
        if (style.color) color = style.color;
        if (typeof style.lineSpacing === 'number') lineSpacing = style.lineSpacing;
        if (style.wordWrap?.width) wrapWidth = style.wordWrap.width;
        compute();
    };
    s.setText = (t: string) => {
        obj.text = t;
        compute();
        return obj;
    };
    compute();
    return { fontSize: () => `${fontSize}px`, color: () => color };
}

test('UIScene layoutPauseMenu: кегль body ≥ 18px на 480×640, белый текст, светлый footer ≥ 15px и целые координаты', () => {
    const h = makeUiStubScene(UIScene, 480, 640);
    h.ui.create();

    const byName = (name: string): StyledStub => {
        const obj = h.createdObjects.find((o) => o.name === name) as StyledStub | undefined;
        assert.ok(obj !== undefined, `создан ${name}`);
        return obj;
    };
    const bg = byName('pauseMenuBg') as StyledStub & {
        width?: number;
        bgHeight?: number;
        setSize?: (w: number, h: number) => void;
    };
    let bgW = 456;
    let bgH = 300;
    bg.setSize = (w: number, ht: number) => {
        bgW = w;
        bgH = ht;
    };
    const title = byName('pauseMenuTitle');
    const body = byName('pauseMenuBody');
    const footer = byName('pauseMenuFooter');

    const titleStyle = attachMeasuredText(title, 26);
    const bodyStyle = attachMeasuredText(body, 19);
    const footerStyle = attachMeasuredText(footer, 15);

    const checkSharpAndInteger = (label: string): void => {
        for (const [name, o] of [
            ['pauseMenuBg', bg],
            ['pauseMenuTitle', title],
            ['pauseMenuBody', body],
            ['pauseMenuFooter', footer]
        ] as const) {
            assert.ok(
                Number.isInteger(o.x) && Number.isInteger(o.y),
                `${label}: ${name} имеет целые x/y (${o.x}, ${o.y})`
            );
        }
        assert.ok(
            Number.parseFloat(bodyStyle.fontSize()) >= 18,
            `${label}: кегль pauseMenuBody ≥ 18px (фактически ${bodyStyle.fontSize()})`
        );
        assert.equal(bodyStyle.color(), '#ffffff', `${label}: цвет pauseMenuBody белый`);
        assert.ok(Number.parseFloat(titleStyle.fontSize()) >= 26, `${label}: кегль title ≥ 26px`);
        assert.ok(Number.parseFloat(footerStyle.fontSize()) >= 15, `${label}: кегль footer ≥ 15px`);
        assert.equal(footerStyle.color(), '#e8eef5', `${label}: цвет footer светлый #e8eef5`);
        const titleH = title.height ?? 0;
        const bodyH = body.height ?? 0;
        const footerH = footer.height ?? 0;
        assert.ok(title.y + titleH <= body.y, `${label}: title не пересекается с body`);
        assert.ok(footer.y - (body.y + bodyH) >= 4, `${label}: зазор body → footer ≥ 4px`);
        const bgTop = bg.y - bgH / 2;
        const bgBottom = bg.y + bgH / 2;
        assert.ok(title.y >= bgTop - 1, `${label}: title внутри bg сверху`);
        assert.ok(footer.y + footerH <= bgBottom + 2, `${label}: footer внутри bg снизу`);
        assert.ok(
            bgW > 0 && bg.x - bgW / 2 >= 0 && bg.x + bgW / 2 <= h.scaleEmitter.width,
            `${label}: bg внутри окна по X`
        );
        assert.ok(bgTop >= 0 && bgBottom <= h.scaleEmitter.height, `${label}: bg внутри окна по Y`);
    };

    const controlsView = computePauseMenuView({
        open: true,
        page: 'controls',
        selectedIndex: PAUSE_MENU_INDEX.controls
    });
    emitHudMenu(h.game, controlsView);
    checkSharpAndInteger('480×640 справка');

    emitHudMenu(h.game, computePauseMenuView({ open: true, page: 'menu', selectedIndex: 0 }));
    checkSharpAndInteger('480×640 корень');
    emitHudMenu(h.game, computePauseMenuView({ open: true, page: 'menu', selectedIndex: 1 }, { sfx: 50, music: 60 }));
    checkSharpAndInteger('480×640 корень на слайдере эффектов');
    emitHudMenu(
        h.game,
        computePauseMenuView({ open: true, page: 'menu', selectedIndex: 0 }, undefined, 'normal', '1a2b3c4', {
            pingMs: 12,
            serverP95Ms: 0.8,
            serverP99Ms: 1.4
        })
    );
    checkSharpAndInteger('480×640 корень с диагностикой');

    for (const [w, ht] of [
        [1367, 773],
        [1024, 768],
        [481, 639],
        [480, 640]
    ]) {
        h.scaleEmitter.width = w;
        h.scaleEmitter.height = ht;
        h.scaleEmitter.emit('resize', h.scaleEmitter);
        emitHudMenu(h.game, controlsView);
        checkSharpAndInteger(`${w}×${ht} справка`);
    }

    h.cleanup();
});

test('computePauseMenuView с diagnostics: строка пинга и серверных P95/P99 (5 мин) в футере корня, справка без изменений', () => {
    const state = { open: true, page: 'menu' as const, selectedIndex: 0 };
    const view = computePauseMenuView(state, undefined, 'normal', '1a2b3c4', {
        pingMs: 23.6,
        serverP95Ms: 0.84,
        serverP99Ms: 1.46
    });
    assert.equal(
        view.footer,
        '↑/↓ — выбор · ←/→ — настройка · Enter / A — действие · Esc / Start — закрыть\n' +
            'Сборка: 1a2b3c4\n' +
            'Пинг: 24 мс · Сервер P95/P99 (5 мин): 0.8 / 1.5 мс'
    );
    assert.equal(
        formatMenuDiagnosticsLine({ pingMs: null, serverP95Ms: null, serverP99Ms: null }),
        'Пинг: — · Сервер P95/P99 (5 мин): —'
    );
    assert.equal(formatMenuDiagnosticsLine(null), 'Пинг: — · Сервер P95/P99 (5 мин): —');
    assert.equal(
        formatMenuDiagnosticsLine({ pingMs: 12, serverP95Ms: null, serverP99Ms: null }),
        'Пинг: 12 мс · Сервер P95/P99 (5 мин): —'
    );

    const nullView = computePauseMenuView(state, undefined, 'normal', '1a2b3c4', {
        pingMs: null,
        serverP95Ms: null,
        serverP99Ms: null
    });
    assert.ok(nullView.footer.endsWith('\nПинг: — · Сервер P95/P99 (5 мин): —'));

    // Страница «Управление» не зашумляется диагностикой — там одна строка выхода.
    const controls = computePauseMenuView(
        { open: true, page: 'controls', selectedIndex: 4 },
        undefined,
        'normal',
        '1a2b3c4',
        { pingMs: 10, serverP95Ms: 0.5, serverP99Ms: 1 }
    );
    assert.equal(controls.footer, 'Esc / B / Start — назад');
});

const CHEAT_BASE_LABELS = ['Бесконечный магазин', 'Один выстрел - один труп', 'Бесконечная выносливость', 'Бессмертие'];

function allCheatsFlags(value: boolean) {
    return { infiniteAmmo: value, oneShot: value, infiniteStamina: value, invincible: value };
}

test('pauseMenu читы: O открывает cheats из открытого меню (корень/справка), повторная O / Esc / B возвращают в корень; закрытое меню игнорирует O', () => {
    const closed = closedState();
    for (const ev of [{ cheatMenu: true }, { cheatMenu: true, confirm: true, down: true }]) {
        const res = stepPauseMenu(closed, ev);
        assert.equal(res.action, 'none');
        assert.equal(res.state, closed, 'закрытое меню по O не открывается');
        assert.equal(res.cheatToggle, undefined);
    }

    const root = { open: true, page: 'menu' as const, selectedIndex: 2 };
    const opened = stepPauseMenu(root, { cheatMenu: true });
    assert.deepEqual(opened, { state: { open: true, page: 'cheats', selectedIndex: 0 }, action: 'none' });

    for (const ev of [{ cheatMenu: true }, { toggle: true }, { back: true }]) {
        const back = stepPauseMenu(opened.state, ev);
        assert.deepEqual(back, {
            state: { open: true, page: 'menu', selectedIndex: 0 },
            action: 'none'
        });
        assert.equal(back.cheatToggle, undefined);
        assert.equal(back.action, 'none');
        assert.equal(back.state.open, true, 'меню остаётся открытым на корневой странице');
    }

    // Из справки controls O тоже открывает читы — подсказка «O (в меню) — меню читов» верна на всех страницах открытого меню.
    const controls = { open: true, page: 'controls' as const, selectedIndex: 4 };
    assert.deepEqual(stepPauseMenu(controls, { cheatMenu: true }), {
        state: { open: true, page: 'cheats', selectedIndex: 0 },
        action: 'none'
    });
    assert.equal(stepPauseMenu(controls, { toggle: true }).state.page, 'menu');
});

test('pauseMenu читы: навигация ↑/↓ по 4 пунктам с циклом, Enter/confirm и ←/→ возвращают flipped cheatToggle без мутации входа', () => {
    const s0 = { open: true, page: 'cheats' as const, selectedIndex: 0 };
    assert.equal(stepPauseMenu(s0, { down: true }).state.selectedIndex, 1);
    assert.equal(stepPauseMenu(s0, { up: true }).state.selectedIndex, 3, 'up с 0 циклически ведёт на 3');
    assert.equal(stepPauseMenu({ ...s0, selectedIndex: 3 }, { down: true }).state.selectedIndex, 0);
    assert.equal(stepPauseMenu({ ...s0, selectedIndex: 3 }, { up: true }).state.selectedIndex, 2);
    assert.equal(stepPauseMenu(s0, { up: true, down: true }).state.selectedIndex, 0);

    const ids = ['infiniteAmmo', 'oneShot', 'infiniteStamina', 'invincible'];
    for (let i = 0; i < 4; i++) {
        const state = deepFreeze({ open: true, page: 'cheats' as const, selectedIndex: i });
        const offFlags = deepFreeze(allCheatsFlags(false));
        for (const ev of [{ confirm: true }, { left: true }, { right: true }]) {
            const res = stepPauseMenu(state, ev, offFlags);
            assert.equal(res.action, 'none');
            assert.deepEqual(res.cheatToggle, { cheat: ids[i], enabled: true });
            assert.equal(res.volumeStep, undefined);
            assert.equal(res.graphicsToggle, undefined);
            assert.equal(res.state, state, 'переключение чита не меняет selectedIndex/страницу');
        }
        const onFlags = deepFreeze(allCheatsFlags(true));
        assert.deepEqual(stepPauseMenu(state, { confirm: true }, onFlags).cheatToggle, {
            cheat: ids[i],
            enabled: false
        });
        assert.deepEqual(stepPauseMenu(state, { right: true }, onFlags).cheatToggle, {
            cheat: ids[i],
            enabled: false
        });
    }
});

test('computePauseMenuView читы: заголовок Читы, 4 точные русские подписи с ВКЛ/ВЫКЛ, выделение ▸ и футер с назад и сборкой', () => {
    const flags = { infiniteAmmo: true, oneShot: false, infiniteStamina: true, invincible: false };
    for (let i = 0; i < 4; i++) {
        const view = computePauseMenuView(
            { open: true, page: 'cheats', selectedIndex: i },
            undefined,
            'normal',
            'abc1234',
            undefined,
            flags
        );
        const vals = ['ВКЛ', 'ВЫКЛ', 'ВКЛ', 'ВЫКЛ'];
        assert.deepEqual(view, {
            visible: true,
            page: 'cheats',
            title: 'Читы',
            body: CHEAT_BASE_LABELS.map((l, idx) => `${idx === i ? '▸ ' : '  '}${l}: ${vals[idx]}`).join('\n'),
            footer: '↑/↓ — выбор · Enter / ←/→ — вкл/выкл · O / Esc — назад\nСборка: abc1234'
        });
        assert.equal(selectedBodyIndex(view.body), i);
    }
    const offView = computePauseMenuView(
        { open: true, page: 'cheats', selectedIndex: 0 },
        undefined,
        'normal',
        'abc1234',
        { pingMs: 10, serverP95Ms: 1, serverP99Ms: 2 },
        undefined
    );
    assert.ok(offView.body.includes('Бессмертие: ВЫКЛ'), 'без переданных флагов все читы показаны как ВЫКЛ');
    assert.ok(
        offView.footer.endsWith('\n' + formatMenuDiagnosticsLine({ pingMs: 10, serverP95Ms: 1, serverP99Ms: 2 }))
    );

    const helpView = computePauseMenuView({ open: true, page: 'controls', selectedIndex: 4 });
    assert.ok(helpView.body.includes('O (в меню) — меню читов'), 'в справке «Управление» есть подсказка про O');
});

test('UIScene: страница cheats рисуется и укладывается с кеглем body ≥ 18px и целыми координатами на 480×640 и 1280×720', () => {
    for (const [w, hgt] of [
        [480, 640],
        [1280, 720]
    ] as const) {
        const h = makeUiStubScene(UIScene, w, hgt);
        h.ui.create();
        const bg = h.createdObjects.find((o) => o.name === 'pauseMenuBg') as StubObj & {
            bgHeight?: number;
            setSize?: (a: number, b: number) => void;
        };
        let bgH = 300;
        bg.setSize = (_a: number, b: number) => {
            bgH = b;
        };
        const title = h.createdObjects.find((o) => o.name === 'pauseMenuTitle') as StyledStub;
        const body = h.createdObjects.find((o) => o.name === 'pauseMenuBody') as StyledStub;
        const footer = h.createdObjects.find((o) => o.name === 'pauseMenuFooter') as StyledStub;
        attachMeasuredText(title, 26);
        const bodyStyle = attachMeasuredText(body, 19);
        attachMeasuredText(footer, 15);

        emitHudMenu(
            h.game,
            computePauseMenuView(
                { open: true, page: 'cheats', selectedIndex: 1 },
                undefined,
                'normal',
                '1a2b3c4',
                { pingMs: 12, serverP95Ms: 0.8, serverP99Ms: 1.4 },
                { infiniteAmmo: true, oneShot: true, infiniteStamina: false, invincible: false }
            )
        );
        assert.equal(title.text, 'Читы');
        assert.equal(body.visible, true);
        assert.ok(Number.parseFloat(bodyStyle.fontSize()) >= 18, `${w}x${hgt}: body fontSize ≥ 18px`);
        assert.ok((title.y ?? 0) + (title.height ?? 0) <= (body.y ?? 0));
        assert.ok((footer.y ?? 0) - ((body.y ?? 0) + (body.height ?? 0)) >= 4, 'footer ниже body с зазором');
        assert.ok(Math.round(footer.y ?? 0) === footer.y && Math.round(body.y ?? 0) === body.y);
        assert.ok(bgH >= 120 && bgH <= hgt);
        h.cleanup();
    }
});
