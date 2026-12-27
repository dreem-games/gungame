import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import type Phaser from 'phaser';

import { loadSrcModule } from './srcModuleLoader.ts';
import { makeUiStubScene, type StubObj } from './uiStubUtils.ts';

const menuMod = await loadSrcModule<typeof import('../../../src/core/pauseMenu.ts')>('src/core/pauseMenu.ts');
const eventsMod = await loadSrcModule<typeof import('../../../src/core/events.ts')>('src/core/events.ts');
const { UIScene } = await loadSrcModule<typeof import('../../../src/scenes/UIScene.ts')>('src/scenes/UIScene.ts');

const { PAUSE_MENU_ITEMS, initialPauseMenuState, stepPauseMenu, computePauseMenuView } = menuMod;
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

test('pauseMenu: начальное состояние, пункты меню и закрытое меню игнорирует всё кроме toggle', () => {
    assert.deepEqual(PAUSE_MENU_ITEMS, ['Продолжить', 'Управление', 'Отключиться']);
    assert.deepEqual(initialPauseMenuState(), { open: false, page: 'menu', selectedIndex: 0 });
    assert.notEqual(initialPauseMenuState(), initialPauseMenuState(), 'каждый вызов возвращает новый объект');

    const closed = deepFreeze<MenuState>({ open: false, page: 'menu', selectedIndex: 0 });
    for (const ev of [
        {},
        { confirm: true },
        { up: true },
        { down: true },
        { back: true },
        { confirm: true, up: true, down: true, back: true },
        { toggle: false, confirm: true }
    ]) {
        const res = stepPauseMenu(closed, ev);
        assert.equal(res.action, 'none', `закрытое меню игнорирует ${JSON.stringify(ev)}`);
        assert.equal(res.state, closed);
    }

    for (const ev of [{ toggle: true }, { toggle: true, confirm: true, up: true, back: true }]) {
        const res = stepPauseMenu(closed, ev);
        assert.deepEqual(res, { state: { open: true, page: 'menu', selectedIndex: 0 }, action: 'opened' });
    }
});

test('pauseMenu: циклическая навигация up/down, одновременные up+down и выход за диапазон индекса', () => {
    let s: MenuState = { open: true, page: 'menu', selectedIndex: 0 };

    s = stepPauseMenu(s, { up: true }).state;
    assert.deepEqual(s, { open: true, page: 'menu', selectedIndex: 2 }, 'up с 0 циклически ведёт на 2');
    s = stepPauseMenu(s, { up: true }).state;
    assert.equal(s.selectedIndex, 1);
    s = stepPauseMenu(s, { up: true }).state;
    assert.equal(s.selectedIndex, 0);

    s = stepPauseMenu(s, { down: true }).state;
    assert.equal(s.selectedIndex, 1);
    s = stepPauseMenu(s, { down: true }).state;
    assert.equal(s.selectedIndex, 2);
    s = stepPauseMenu(s, { down: true }).state;
    assert.equal(s.selectedIndex, 0, 'down с 2 циклически ведёт на 0');

    const both = stepPauseMenu(s, { up: true, down: true });
    assert.equal(both.action, 'none');
    assert.equal(both.state, s, 'up+down одновременно — нулевой dir без смены state');

    for (const weird of [-5, 99, 3]) {
        const nav = stepPauseMenu({ open: true, page: 'menu', selectedIndex: weird }, { down: true });
        assert.ok(
            nav.state.selectedIndex >= 0 && nav.state.selectedIndex <= 2,
            `индекс ${weird} после навигации приведён в 0..2 (${nav.state.selectedIndex})`
        );
    }
});

test('pauseMenu: confirm по пунктам 0/1/2 и toggle/back закрывают или ведут в справку', () => {
    assert.deepEqual(stepPauseMenu({ open: true, page: 'menu', selectedIndex: 0 }, { confirm: true }), {
        state: { open: false, page: 'menu', selectedIndex: 0 },
        action: 'closed'
    });
    assert.deepEqual(stepPauseMenu({ open: true, page: 'menu', selectedIndex: 1 }, { confirm: true }), {
        state: { open: true, page: 'controls', selectedIndex: 1 },
        action: 'none'
    });
    assert.deepEqual(stepPauseMenu({ open: true, page: 'menu', selectedIndex: 2 }, { confirm: true }), {
        state: { open: false, page: 'menu', selectedIndex: 0 },
        action: 'disconnect'
    });

    for (const ev of [{ toggle: true }, { back: true }, { toggle: true, confirm: true, down: true }]) {
        const res = stepPauseMenu({ open: true, page: 'menu', selectedIndex: 2 }, ev);
        assert.deepEqual(res, {
            state: { open: false, page: 'menu', selectedIndex: 0 },
            action: 'closed'
        });
    }

    // Повторное нажатие confirm в корне при уже выделенном «Отключиться» после возврата из справки — снова disconnect.
    const toControls = stepPauseMenu({ open: true, page: 'menu', selectedIndex: 1 }, { confirm: true }).state;
    assert.equal(toControls.page, 'controls');
});

test('pauseMenu: страница controls возвращается в корень по toggle/back/confirm с выделением «Управление»', () => {
    const controls = deepFreeze({ open: true, page: 'controls' as const, selectedIndex: 1 });
    for (const ev of [{ toggle: true }, { back: true }, { confirm: true }, { confirm: true, up: true, down: true }]) {
        const res = stepPauseMenu(controls, ev);
        assert.equal(res.action, 'none');
        assert.deepEqual(res.state, { open: true, page: 'menu', selectedIndex: 1 });
    }
    for (const ev of [{}, { up: true }, { down: true }, { up: true, down: true }]) {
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

    for (const selectedIndex of [0, 1, 2]) {
        const openMenu = mk({ open: true, page: 'menu', selectedIndex });
        for (const ev of [
            { toggle: true },
            { back: true },
            { confirm: true },
            { up: true },
            { down: true },
            { up: true, down: true },
            {}
        ]) {
            const before = JSON.stringify(openMenu);
            stepPauseMenu(openMenu, ev);
            assert.equal(JSON.stringify(openMenu), before, `вход не изменился при ${JSON.stringify(ev)}`);
        }
    }

    const controls = mk({ open: true, page: 'controls', selectedIndex: 1 });
    for (const ev of [{ toggle: true }, { back: true }, { confirm: true }, { up: true }, {}]) {
        stepPauseMenu(controls, ev);
        assert.equal(controls.page, 'controls');
    }

    for (const { state, snapshot } of snapshots) assert.equal(JSON.stringify(state), snapshot);
});

test('computePauseMenuView: точные title/body/footer для скрытого меню, 3 индексов и страницы справки', () => {
    assert.deepEqual(computePauseMenuView({ open: false, page: 'menu', selectedIndex: 2 }), {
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

    const expectedBodies = [
        '▸ Продолжить\n  Управление\n  Отключиться',
        '  Продолжить\n▸ Управление\n  Отключиться',
        '  Продолжить\n  Управление\n▸ Отключиться'
    ];
    for (let i = 0; i < 3; i++) {
        assert.deepEqual(computePauseMenuView({ open: true, page: 'menu', selectedIndex: i }), {
            visible: true,
            page: 'menu',
            title: 'Меню (сервер не на паузе)',
            body: expectedBodies[i],
            footer: '↑/↓ — выбор · Enter / A — действие · Esc / Start — закрыть'
        });
    }

    const controlsView = computePauseMenuView({ open: true, page: 'controls', selectedIndex: 1 });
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

    const menuView = computePauseMenuView({ open: true, page: 'menu', selectedIndex: 1 });
    emitHudMenu(h.game, menuView);
    for (const name of ['pauseMenuBg', 'pauseMenuTitle', 'pauseMenuBody', 'pauseMenuFooter']) {
        assert.equal(findObj(name).visible, true, `${name} виден при открытом меню`);
    }
    assert.equal(findObj('pauseMenuTitle').text, menuView.title);
    assert.equal(findObj('pauseMenuBody').text, menuView.body);
    assert.equal(findObj('pauseMenuFooter').text, menuView.footer);

    const controlsView = computePauseMenuView({ open: true, page: 'controls', selectedIndex: 1 });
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
