import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import type Phaser from 'phaser';

import { loadSrcModule } from './srcModuleLoader.ts';
import { makeUiStubScene, type StubObj } from './uiStubUtils.ts';

const menuMod = await loadSrcModule<typeof import('../../../src/core/pauseMenu.ts')>('src/core/pauseMenu.ts');
const eventsMod = await loadSrcModule<typeof import('../../../src/core/events.ts')>('src/core/events.ts');
const { UIScene } = await loadSrcModule<typeof import('../../../src/scenes/UIScene.ts')>('src/scenes/UIScene.ts');

const { PAUSE_MENU_INDEX, PAUSE_MENU_ITEM_COUNT, initialPauseMenuState, stepPauseMenu, computePauseMenuView } = menuMod;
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
    'Esc / Start (9) — меню'
];

function deepFreeze<T>(value: T): T {
    if (value !== null && typeof value === 'object') {
        for (const key of Object.keys(value)) deepFreeze((value as Record<string, unknown>)[key]);
        Object.freeze(value);
    }
    return value;
}

test('pauseMenu: начальное состояние, 4 пункта меню и закрытое меню игнорирует всё кроме toggle', () => {
    assert.deepEqual(PAUSE_MENU_INDEX, { continue: 0, sfxVolume: 1, musicVolume: 2, controls: 3 });
    assert.equal(PAUSE_MENU_ITEM_COUNT, 4);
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

test('pauseMenu: циклическая навигация up/down по 0..3, одновременные up+down и выход за диапазон индекса', () => {
    let s: MenuState = { open: true, page: 'menu', selectedIndex: 0 };

    s = stepPauseMenu(s, { up: true }).state;
    assert.deepEqual(
        s,
        { open: true, page: 'menu', selectedIndex: 3 },
        'up с 0 циклически ведёт на 3 (последний из 4 пунктов — «Управление»)'
    );
    s = stepPauseMenu(s, { up: true }).state;
    assert.equal(s.selectedIndex, 2);
    s = stepPauseMenu(s, { down: true }).state;
    assert.equal(s.selectedIndex, 3);
    s = stepPauseMenu(s, { down: true }).state;
    assert.equal(s.selectedIndex, 0, 'down с 3 циклически ведёт на 0');

    const both = stepPauseMenu(s, { up: true, down: true });
    assert.equal(both.action, 'none');
    assert.equal(both.state, s, 'up+down одновременно — нулевой dir без смены state');

    for (const weird of [-5, 99, 4, -1, 7]) {
        for (const ev of [{ down: true }, { up: true }]) {
            const nav = stepPauseMenu({ open: true, page: 'menu', selectedIndex: weird }, ev);
            assert.ok(
                nav.state.selectedIndex >= 0 && nav.state.selectedIndex <= 3,
                `индекс ${weird} после ${JSON.stringify(ev)} приведён в 0..3 (${nav.state.selectedIndex})`
            );
        }
    }
});

test('pauseMenu: confirm по 0 («Продолжить») и 3 («Управление»), на слайдерах 1/2 — no-op, action никогда не disconnect', () => {
    assert.deepEqual(stepPauseMenu({ open: true, page: 'menu', selectedIndex: 0 }, { confirm: true }), {
        state: { open: false, page: 'menu', selectedIndex: 0 },
        action: 'closed'
    });
    assert.deepEqual(stepPauseMenu({ open: true, page: 'menu', selectedIndex: 3 }, { confirm: true }), {
        state: { open: true, page: 'controls', selectedIndex: 3 },
        action: 'none'
    });
    for (const selectedIndex of [1, 2]) {
        const res = stepPauseMenu({ open: true, page: 'menu', selectedIndex }, { confirm: true });
        assert.deepEqual(res, { state: { open: true, page: 'menu', selectedIndex }, action: 'none' });
        assert.equal(res.volumeStep, undefined);
    }
    // Выход за диапазон selectedIndex клампится в 0..3: confirm на клампнутом 3 ведёт в справку, а не в отключение.
    assert.deepEqual(stepPauseMenu({ open: true, page: 'menu', selectedIndex: 99 }, { confirm: true }), {
        state: { open: true, page: 'controls', selectedIndex: 3 },
        action: 'none'
    });

    for (const selectedIndex of [0, 1, 2, 3, 7]) {
        for (const ev of [{ toggle: true }, { back: true }, { toggle: true, confirm: true, down: true }]) {
            const res = stepPauseMenu({ open: true, page: 'menu', selectedIndex }, ev);
            assert.deepEqual(res, {
                state: { open: false, page: 'menu', selectedIndex: 0 },
                action: 'closed'
            });
        }
    }

    // Перебор всех комбинаций состояний и событий: action строго из 'none' | 'opened' | 'closed'.
    const allowedActions = new Set(['none', 'opened', 'closed']);
    for (const open of [false, true]) {
        for (const page of ['menu', 'controls'] as const) {
            for (const selectedIndex of [-1, 0, 1, 2, 3, 7]) {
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
                    { confirm: true, back: true },
                    { toggle: true, confirm: true, up: true, down: true, back: true }
                ]) {
                    const res = stepPauseMenu({ open, page, selectedIndex }, ev);
                    assert.ok(
                        allowedActions.has(res.action),
                        `недопустимый action "${res.action}" при state=${JSON.stringify({ open, page, selectedIndex })} ev=${JSON.stringify(ev)}`
                    );
                }
            }
        }
    }

    const toControls = stepPauseMenu({ open: true, page: 'menu', selectedIndex: 3 }, { confirm: true }).state;
    assert.equal(toControls.page, 'controls');
});

test('pauseMenu: left/right дают шаг ±10% только на слайдерах эффектов и музыки', () => {
    const sfx = { open: true, page: 'menu' as const, selectedIndex: PAUSE_MENU_INDEX.sfxVolume };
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

    const music = { open: true, page: 'menu' as const, selectedIndex: PAUSE_MENU_INDEX.musicVolume };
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

    for (const selectedIndex of [0, 3, 1, 2]) {
        const base = { open: true, page: 'menu' as const, selectedIndex };
        if (selectedIndex === 0 || selectedIndex === 3) {
            for (const ev of [{ left: true }, { right: true }, { left: true, right: true }]) {
                const res = stepPauseMenu(base, ev);
                assert.equal(res.volumeStep, undefined);
                assert.equal(res.state, base);
            }
        }
    }
    assert.equal(stepPauseMenu(sfx, { left: true, right: true }).volumeStep, undefined);
    assert.equal(stepPauseMenu(sfx, { confirm: true, right: true }).volumeStep, undefined);
    const controls = { open: true, page: 'controls' as const, selectedIndex: 3 };
    assert.equal(stepPauseMenu(controls, { left: true }).volumeStep, undefined);
    assert.equal(stepPauseMenu(controls, { right: true }).volumeStep, undefined);
});

test('pauseMenu: страница controls возвращается в корень по toggle/back/confirm с выделением «Управление»', () => {
    const controls = deepFreeze({ open: true, page: 'controls' as const, selectedIndex: 3 });
    for (const ev of [{ toggle: true }, { back: true }, { confirm: true }, { confirm: true, up: true, down: true }]) {
        const res = stepPauseMenu(controls, ev);
        assert.equal(res.action, 'none');
        assert.deepEqual(res.state, { open: true, page: 'menu', selectedIndex: 3 });
    }
    for (const ev of [{}, { up: true }, { down: true }, { up: true, down: true }, { left: true }, { right: true }]) {
        const res = stepPauseMenu(controls, ev);
        assert.equal(res.action, 'none');
        assert.equal(res.state, controls);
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
    const closed = mk({ open: false, page: 'menu', selectedIndex: 0 });
    stepPauseMenu(closed, { confirm: true, up: true });
    stepPauseMenu(closed, { toggle: true });

    for (const selectedIndex of [0, 1, 2, 3, 99, -1]) {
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
            const res = stepPauseMenu(openMenu, ev);
            assert.equal(JSON.stringify(openMenu), before, `вход не изменился при ${JSON.stringify(ev)}`);
            if (res.volumeStep) deepFreeze(res.volumeStep);
        }
    }

    const controls = mk({ open: true, page: 'controls', selectedIndex: 3 });
    for (const ev of [{ toggle: true }, { back: true }, { confirm: true }, { up: true }, { right: true }, {}]) {
        stepPauseMenu(controls, ev);
        assert.equal(controls.page, 'controls');
    }

    for (const { state, snapshot } of snapshots) assert.equal(JSON.stringify(state), snapshot);
});

test('computePauseMenuView: точные title/body/footer для скрытого меню, 4 пунктов с процентами и страницы справки', () => {
    assert.deepEqual(computePauseMenuView({ open: false, page: 'menu', selectedIndex: 1 }), {
        visible: false,
        page: 'menu',
        title: '',
        body: '',
        footer: ''
    });
    assert.deepEqual(computePauseMenuView({ open: false, page: 'controls', selectedIndex: 1 }), {
        visible: false,
        page: 'menu',
        title: '',
        body: '',
        footer: ''
    });

    const volumes = { sfx: 30, music: 70 };
    const labels = ['Продолжить', 'Громкость эффектов: 30%', 'Громкость музыки: 70%', 'Управление'];
    for (let i = 0; i < 4; i++) {
        const view = computePauseMenuView({ open: true, page: 'menu', selectedIndex: i }, volumes);
        assert.deepEqual(view, {
            visible: true,
            page: 'menu',
            title: 'Меню (сервер не на паузе)',
            body: labels.map((label, idx) => (idx === i ? '▸ ' : '  ') + label).join('\n'),
            footer: '↑/↓ — выбор · ←/→ — громкость · Enter / A — действие · Esc / Start — закрыть\nСборка: dev'
        });
        assert.equal(view.body.split('\n').length, 4, 'в body корня ровно 4 строки');
        assert.ok(!view.body.includes('Отключиться'), 'в корне меню нет пункта «Отключиться»');
    }
    assert.equal(
        computePauseMenuView({ open: true, page: 'menu', selectedIndex: 0 }).body,
        '▸ Продолжить\n  Громкость эффектов: 100%\n  Громкость музыки: 100%\n  Управление',
        'без аргумента volumes показывает 100% / 100%'
    );
    assert.ok(
        computePauseMenuView({ open: true, page: 'menu', selectedIndex: 0 }, volumes, '1a2b3c4').footer.endsWith(
            '\nСборка: 1a2b3c4'
        )
    );
    assert.ok(
        computePauseMenuView({ open: true, page: 'menu', selectedIndex: 0 }, volumes, '').footer.endsWith(
            '\nСборка: dev'
        )
    );
    for (const selectedIndex of [4, -1, 99]) {
        const view = computePauseMenuView({ open: true, page: 'menu', selectedIndex });
        assert.equal(view.body.split('\n').length, 4);
        assert.ok(!view.body.includes('Отключиться'));
    }

    const controlsView = computePauseMenuView({ open: true, page: 'controls', selectedIndex: 3 });
    assert.deepEqual(controlsView, {
        visible: true,
        page: 'controls',
        title: 'Управление',
        body: CONTROLS_LINES.join('\n'),
        footer: 'Esc / B / Start — назад'
    });
    assert.deepEqual(controlsView.body.split('\n'), CONTROLS_LINES);
    assert.equal(controlsView.body.split('\n').length, 8);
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

    const controlsView = computePauseMenuView({ open: true, page: 'controls', selectedIndex: 3 });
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

    const controlsView = computePauseMenuView({ open: true, page: 'controls', selectedIndex: 3 });
    emitHudMenu(h.game, controlsView);
    checkSharpAndInteger('480×640 справка');

    emitHudMenu(h.game, computePauseMenuView({ open: true, page: 'menu', selectedIndex: 0 }));
    checkSharpAndInteger('480×640 корень');
    emitHudMenu(h.game, computePauseMenuView({ open: true, page: 'menu', selectedIndex: 1 }, { sfx: 50, music: 60 }));
    checkSharpAndInteger('480×640 корень на слайдере эффектов');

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
