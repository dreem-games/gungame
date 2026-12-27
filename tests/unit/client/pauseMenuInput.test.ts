import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import type Phaser from 'phaser';

import type { InputPayload, ObjectState, SelfState } from '../../../shared/protocol.ts';
import { createMemoryStorage } from '../../../shared/sessionEnv.ts';
import type { HudActionPayload, HudMenuPayload, UiOverlayPayload } from '../../../src/core/events.ts';
import type { PadButtonLike, PadLike } from '../../../src/core/InputManager.ts';
import type { WebSocketLike } from '../../../src/core/NetworkManager.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { InputManager } =
    await loadSrcModule<typeof import('../../../src/core/InputManager.ts')>('src/core/InputManager.ts');
const { GameScene } = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');
const { NetworkManager } =
    await loadSrcModule<typeof import('../../../src/core/NetworkManager.ts')>('src/core/NetworkManager.ts');
const { onHudMenu, onHudAction, onUiOverlay } =
    await loadSrcModule<typeof import('../../../src/core/events.ts')>('src/core/events.ts');

interface FakeKeys {
    scene: Phaser.Scene;
    keys: Record<string, { isDown: boolean }>;
}

function makeFakeScene(withKeyboard = true): FakeKeys {
    const keys: Record<string, { isDown: boolean }> = {};
    const scene = {
        input: {
            keyboard: withKeyboard
                ? {
                      addKey(code: string) {
                          const key = { isDown: false };
                          keys[code] = key;
                          return key;
                      }
                  }
                : undefined,
            on: () => scene.input
        }
    };
    return { scene: scene as unknown as Phaser.Scene, keys };
}

function makeButton(pressed: boolean, value = pressed ? 1 : 0): PadButtonLike {
    return { pressed, value };
}

type MutablePad = Omit<PadLike, 'axes' | 'buttons'> & { axes: number[]; buttons: PadButtonLike[] };

function makePad(): MutablePad {
    return {
        axes: [0, 0, 0, 0],
        buttons: Array.from({ length: 16 }, () => makeButton(false)),
        connected: true
    };
}

test('InputManager: consumeMenuToggle по ESC и кнопке 9 срабатывает только по фронту и повторяется после отпускания', () => {
    const pad = makePad();
    const h = makeFakeScene();
    const input = new InputManager(h.scene, () => [pad]);

    input.update();
    assert.equal(input.consumeMenuToggle(), false);

    // Клавиша ESC: один фронт за 15 кадров удержания.
    h.keys.ESC.isDown = true;
    let escEdges = 0;
    for (let i = 0; i < 15; i++) {
        input.update();
        if (input.consumeMenuToggle()) escEdges++;
        assert.equal(input.consumeMenuToggle(), false);
    }
    assert.equal(escEdges, 1, `удержание ESC дало ${escEdges} фронтов вместо 1`);
    h.keys.ESC.isDown = false;
    input.update();
    assert.equal(input.consumeMenuToggle(), false);
    h.keys.ESC.isDown = true;
    input.update();
    assert.equal(input.consumeMenuToggle(), true, 'повторное нажатие ESC после отпускания даёт фронт');
    h.keys.ESC.isDown = false;
    input.update();

    // Кнопка Start/Options (9): один фронт за удержание.
    pad.buttons[9] = makeButton(true, 1);
    let padEdges = 0;
    for (let i = 0; i < 12; i++) {
        input.update();
        if (input.consumeMenuToggle()) padEdges++;
    }
    assert.equal(padEdges, 1, `удержание кнопки 9 дало ${padEdges} фронтов вместо 1`);
    pad.buttons[9] = makeButton(false, 0);
    input.update();
    assert.equal(input.consumeMenuToggle(), false);
    pad.buttons[9] = makeButton(true, 0.8);
    input.update();
    assert.equal(input.consumeMenuToggle(), true, 'кнопка 9 по value > 0.5 тоже даёт фронт');

    // Одновременный ESC + кнопка 9 — всё равно один булев фронт.
    h.keys.ESC.isDown = true;
    input.update();
    assert.equal(input.consumeMenuToggle(), true);
    assert.equal(input.consumeMenuToggle(), false);
});

test('InputManager: consumeMenuUp/consumeMenuDown по UP/DOWN и D-pad 12/13, 12/13 не крутят оружие, 14/15 крутят', () => {
    const pad = makePad();
    const h = makeFakeScene();
    const input = new InputManager(h.scene, () => [pad]);

    input.update();
    assert.equal(input.consumeMenuUp(), false);
    assert.equal(input.consumeMenuDown(), false);

    h.keys.UP.isDown = true;
    for (let i = 0; i < 5; i++) {
        input.update();
        assert.equal(input.consumeMenuUp(), i === 0, `UP удержание кадр ${i}`);
        assert.equal(input.consumeMenuDown(), false);
    }
    h.keys.UP.isDown = false;
    input.update();

    h.keys.DOWN.isDown = true;
    input.update();
    assert.equal(input.consumeMenuDown(), true);
    assert.equal(input.consumeMenuDown(), false);
    input.update();
    assert.equal(input.consumeMenuDown(), false);
    h.keys.DOWN.isDown = false;
    input.update();

    // D-pad 12 = вверх, 13 = вниз — фронты меню, но не смена оружия.
    pad.buttons[12] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeMenuUp(), true);
    assert.equal(input.consumeMenuDown(), false);
    assert.equal(input.consumeWeaponDelta(1), null, 'D-pad 12 не меняет оружие');
    input.update();
    assert.equal(input.consumeMenuUp(), false, 'D-pad 12 удержание — без повторного фронта');
    pad.buttons[12] = makeButton(false, 0);
    input.update();

    pad.buttons[13] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeMenuDown(), true);
    assert.equal(input.consumeMenuUp(), false);
    assert.equal(input.consumeWeaponDelta(1), null, 'D-pad 13 не меняет оружие');
    pad.buttons[13] = makeButton(false, 0);
    input.update();

    // D-pad 14/15 остаются сменой оружия.
    pad.buttons[14] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeWeaponDelta(2), -1, 'D-pad 14 по-прежнему prev weapon');
    assert.equal(input.consumeMenuUp(), false);
    pad.buttons[14] = makeButton(false, 0);
    input.update();
    pad.buttons[15] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeWeaponDelta(0), 1, 'D-pad 15 по-прежнему next weapon');
    assert.equal(input.consumeMenuDown(), false);
});

test('InputManager: consumeMenuBack по кнопке 1 (B) по фронту, смысл consumeDash не изменён, destroy() сбрасывает menu-фронты', () => {
    const pad = makePad();
    const h = makeFakeScene();
    const input = new InputManager(h.scene, () => [pad]);

    input.update();
    assert.equal(input.consumeMenuBack(), false);

    pad.buttons[1] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeMenuBack(), true);
    assert.equal(input.consumeMenuBack(), false);
    assert.equal(input.consumeDash(), true, 'кнопка 1 по-прежнему даёт dash на уровне InputManager');
    input.update();
    assert.equal(input.consumeMenuBack(), false, 'удержание B не даёт повторного menuBack');
    pad.buttons[1] = makeButton(false, 0);
    input.update();
    pad.buttons[1] = makeButton(true, 1);
    input.update();
    assert.equal(input.consumeMenuBack(), true, 'повторное нажатие B даёт menuBack');

    // destroy() обнуляет все 4 непотреблённых menu-фронта.
    const h2 = makeFakeScene();
    const pad2 = makePad();
    const fresh = new InputManager(h2.scene, () => [pad2]);
    h2.keys.ESC.isDown = true;
    h2.keys.UP.isDown = true;
    h2.keys.DOWN.isDown = true;
    pad2.buttons[1] = makeButton(true, 1);
    fresh.update();
    fresh.destroy();
    assert.equal(fresh.consumeMenuToggle(), false);
    assert.equal(fresh.consumeMenuUp(), false);
    assert.equal(fresh.consumeMenuDown(), false);
    assert.equal(fresh.consumeMenuBack(), false);

    // Без клавиатуры меню на геймпаде продолжает работать.
    const noKb = makeFakeScene(false);
    const pad3 = makePad();
    const padOnly = new InputManager(noKb.scene, () => [pad3]);
    pad3.buttons[9] = makeButton(true, 1);
    padOnly.update();
    assert.equal(padOnly.consumeMenuToggle(), true);
});

const noop = (): void => {};

function baseSelf(overrides: Partial<SelfState> = {}): SelfState {
    return {
        id: 'p1',
        x: 3000,
        y: 3000,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead: false,
        teleportSeq: 0,
        stamina: 100,
        weaponId: 'rifle',
        ammo: 8,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2,
        ...overrides
    };
}

const BENCH: ObjectState = {
    id: 'bench-1',
    type: 'weaponBench',
    x: 3000,
    y: 3000,
    vx: 0,
    vy: 0,
    rotation: 0
};

function makeGameHarness() {
    const scene = new GameScene();
    const keys: Record<string, { isDown: boolean }> = {};
    const pad = makePad();
    let mouseDown = false;
    let readyFlag = true;

    scene.input = {
        keyboard: {
            addKey(code: string) {
                const key = { isDown: false };
                keys[code] = key;
                return key;
            }
        },
        on: () => scene.input,
        activePointer: { leftButtonDown: () => mouseDown }
    } as unknown as Phaser.Input.InputPlugin;
    scene.inputManager = new InputManager(scene, () => [pad]);

    const gameEvents = new EventEmitter();
    scene.game = { events: gameEvents } as unknown as Phaser.Game;

    const menus: HudMenuPayload[] = [];
    const actions: HudActionPayload[] = [];
    const overlays: UiOverlayPayload[] = [];
    onHudMenu(scene.game, (p: HudMenuPayload) => menus.push(p));
    onHudAction(scene.game, (p: HudActionPayload) => actions.push(p));
    onUiOverlay(scene.game, (p: UiOverlayPayload) => overlays.push(p));

    const inputs: InputPayload[] = [];
    const counts = {
        reload: 0,
        interact: 0,
        grenadeStart: 0,
        grenadeEnd: 0,
        switchWeapon: 0,
        respawn: 0,
        retryNow: 0,
        closeSocket: 0
    };
    const sounds: string[] = [];
    const advances: Array<{ moveX: number; moveY: number; running: boolean; enabled: boolean; dash: boolean }> = [];

    const network = {
        self: baseSelf(),
        playerId: 'p1',
        connectionState: 'ready',
        isReady: () => readyFlag,
        getSnapshotAgeMs: () => 0,
        getEstimatedServerNowMs: () => 0,
        objects: new Map<string, ObjectState>(),
        getVisibleObjects: () => [BENCH],
        getRemotePlayers: () => [],
        getNowMs: () => 0,
        onSnapshot: undefined as unknown,
        onStateChange: undefined as (() => void) | undefined,
        sendInput(payload: InputPayload): boolean {
            if (!readyFlag) return false;
            inputs.push(payload);
            return true;
        },
        sendReload(): boolean {
            counts.reload++;
            return true;
        },
        sendInteract(): boolean {
            counts.interact++;
            return true;
        },
        sendGrenadeStart(): boolean {
            counts.grenadeStart++;
            return true;
        },
        sendGrenadeEnd(): boolean {
            counts.grenadeEnd++;
            return true;
        },
        sendSwitchWeapon(): boolean {
            counts.switchWeapon++;
            return true;
        },
        sendRespawn(): boolean {
            counts.respawn++;
            return true;
        },
        retryNow(): boolean {
            counts.retryNow++;
            network.connectionState = 'connecting';
            network.onStateChange?.();
            return true;
        },
        closeSocketForReload(): void {
            counts.closeSocket++;
            readyFlag = false;
            network.connectionState = 'reconnecting';
            network.onStateChange?.();
        }
    };

    Object.assign(scene as unknown as Record<string, unknown>, {
        network,
        cameras: { main: { worldView: { x: 1800, y: 1800, width: 2400, height: 1800 } } },
        localHero: {
            sprite: { x: 3000, y: 3000 },
            predictor: {
                renderAngle: 0,
                visual: () => ({ x: 3000, y: 3000 }),
                simPos: { x: 3000, y: 3000 },
                advance: (
                    _dt: number,
                    move: { x: number; y: number },
                    running: boolean,
                    _aim: number,
                    _col: unknown,
                    _size: number,
                    enabled: boolean,
                    dash: boolean
                ) => {
                    advances.push({ moveX: move.x, moveY: move.y, running, enabled, dash });
                    return dash;
                }
            },
            applyPendingReconcile: noop,
            updateVisual: noop
        },
        objectViewSync: { sync: noop },
        computeAimTarget: () => 0,
        syncRemotePlayers: () => [],
        sound: {
            play: (key: string) => {
                sounds.push(key);
            },
            removeByKey: noop
        }
    });
    network.onStateChange = () => (scene as unknown as { pushOverlay(): void }).pushOverlay();

    return {
        scene,
        keys,
        pad,
        network,
        counts,
        inputs,
        menus,
        actions,
        overlays,
        advances,
        sounds,
        isMenuOpen: () => (scene as unknown as { pauseMenu: { open: boolean } }).pauseMenu.open,
        setMouseDown(v: boolean) {
            mouseDown = v;
        },
        setReady(v: boolean) {
            readyFlag = v;
            network.connectionState = v ? 'ready' : 'reconnecting';
        },
        frame(delta = 16) {
            scene.update(0, delta);
        },
        tapKey(code: string) {
            keys[code].isDown = true;
            scene.update(0, 16);
            keys[code].isDown = false;
            scene.update(0, 16);
        },
        tapPadButton(index: number) {
            pad.buttons[index] = makeButton(true, 1);
            scene.update(0, 16);
            pad.buttons[index] = makeButton(false, 0);
            scene.update(0, 16);
        }
    };
}

test('GameScene меню: Esc открывает меню, немедленно шлёт input с нулями, глушит ввод/предиктор/HUD-станок и закрывается по Esc', () => {
    const h = makeGameHarness();
    h.keys.D.isDown = true;
    h.keys.SHIFT.isDown = true;
    h.setMouseDown(true);

    for (let i = 0; i < 3; i++) h.frame();
    assert.equal(h.inputs.at(-1)?.moveX, 1, 'до меню герой движется вправо');
    assert.equal(h.inputs.at(-1)?.trigger, true, 'до меню огонь идёт на сервер');
    assert.ok(h.actions.at(-1)?.visible, 'до меню видна подсказка станка в радиусе');

    const inputsBeforeOpen = h.inputs.length;
    // inputAccumMs после прошлой отправки = 0, один кадр 16 мс < 33 мс — отправка должна быть внеочередной по opened.
    h.keys.ESC.isDown = true;
    h.frame(16);
    assert.equal(h.isMenuOpen(), true);
    assert.equal(h.inputs.length, inputsBeforeOpen + 1, 'при открытии меню сразу ушёл ровно 1 пакет input');
    assert.deepEqual(
        h.inputs.at(-1),
        { ...h.inputs.at(-1), moveX: 0, moveY: 0, running: false, trigger: false, dash: false },
        'пакет input в кадре открытия несёт нули движения/бега/огня/дэша'
    );
    assert.equal(h.advances.at(-1)?.moveX, 0);
    assert.equal(h.advances.at(-1)?.enabled, false);
    assert.equal(h.menus.at(-1)?.visible, true);
    assert.equal(h.menus.at(-1)?.title, 'Меню (сервер не на паузе)');
    assert.equal(h.actions.at(-1)?.visible, false, 'подсказка станка скрыта под модальным меню');

    // Пока меню открыто, удержание WASD/огня и фронты R/E/G/цифр не доходят до сети и предиктора.
    h.keys.ESC.isDown = false;
    h.keys.R.isDown = true;
    h.keys.E.isDown = true;
    h.keys.G.isDown = true;
    h.keys.ONE.isDown = true;
    for (let i = 0; i < 4; i++) h.frame(16);
    assert.equal(h.counts.reload, 0);
    assert.equal(h.counts.interact, 0);
    assert.equal(h.counts.grenadeStart, 0);
    assert.equal(h.counts.switchWeapon, 0);
    assert.ok(
        h.inputs.slice(inputsBeforeOpen).every((p) => p.moveX === 0 && p.trigger === false && p.running === false)
    );
    assert.ok(h.advances.slice(-4).every((a) => a.moveX === 0 && a.enabled === false && a.running === false));

    // Повторный Esc закрывает меню и возвращает управление.
    h.keys.ESC.isDown = false;
    h.frame();
    h.keys.ESC.isDown = true;
    h.frame();
    assert.equal(h.isMenuOpen(), false);
    assert.equal(h.menus.at(-1)?.visible, false);
    assert.equal(h.advances.at(-1)?.enabled, true, 'после закрытия меню предиктор снова активен');
});

test('GameScene меню: Enter на «Продолжить» закрывает меню без sendRespawn в том же кадре, Enter вне меню возрождает', () => {
    const h = makeGameHarness();
    h.network.self = baseSelf({ isDead: true, hp: 0, respawnRemainingMs: 0 });

    h.tapKey('ESC');
    assert.equal(h.isMenuOpen(), true);

    h.keys.ENTER.isDown = true;
    h.frame();
    assert.equal(h.isMenuOpen(), false, 'Enter на пункте «Продолжить» закрыл меню');
    assert.equal(h.counts.respawn, 0, 'Enter, закрывший меню, не должен в том же кадре вызвать respawn');
    assert.equal(h.counts.retryNow, 0);

    // Повторное нажатие Enter уже при закрытом меню и мёртвом герое — обычный respawn.
    h.keys.ENTER.isDown = false;
    h.frame();
    h.keys.ENTER.isDown = true;
    h.frame();
    assert.equal(h.counts.respawn, 1, 'следующий Enter при закрытом меню вызывает sendRespawn ровно 1 раз');
});

test('GameScene меню: отпускание гранаты в открытом меню отправляет grenadeEnd (зарядка не зависает на сервере)', () => {
    const h = makeGameHarness();
    h.keys.G.isDown = true;
    h.frame();
    assert.equal(h.counts.grenadeStart, 1, 'G начала зарядку до меню');

    h.keys.ESC.isDown = true;
    h.frame();
    assert.equal(h.isMenuOpen(), true);
    assert.equal(h.counts.grenadeStart, 1);

    h.keys.G.isDown = false;
    h.frame();
    assert.equal(h.isMenuOpen(), true, 'меню остаётся открытым после отпускания G');
    assert.equal(h.counts.grenadeEnd, 1, 'отпускание G в меню шлёт grenadeEnd на сервер');
});

test('GameScene меню: «Отключиться» зовёт closeSocketForReload без авто-реконнекта, честный оверлей и возврат по Enter через retryNow', () => {
    const h = makeGameHarness();
    h.tapKey('ESC');
    assert.equal(h.isMenuOpen(), true);

    h.tapKey('DOWN');
    h.tapKey('DOWN');
    assert.ok(
        h.menus.at(-1)?.body.includes('▸ Отключиться'),
        `ожидали выделение Отключиться, body=${h.menus.at(-1)?.body}`
    );

    h.tapKey('ENTER');
    assert.equal(h.counts.closeSocket, 1, '«Отключиться» вызвало closeSocketForReload ровно 1 раз');
    assert.equal(h.counts.retryNow, 0);
    assert.equal(h.isMenuOpen(), false, 'меню закрылось после Отключиться');
    assert.equal(h.menus.at(-1)?.visible, false);

    const manualText = 'Вы отключились — нажмите ENTER или A на геймпаде, чтобы вернуться';
    assert.equal(h.overlays.at(-1)?.visible, true);
    assert.equal(h.overlays.at(-1)?.text, manualText, 'оверлей сразу показывает текст ручного отключения');

    for (let i = 0; i < 10; i++) h.frame(16);
    assert.equal(h.counts.retryNow, 0, 'при ручном отключении авто-реконнекта и retryNow нет');
    assert.equal(h.overlays.at(-1)?.text, manualText, 'текст ручного отключения держится на всех кадрах ожидания');

    // Enter при закрытом меню запускает retryNow и сбрасывает manualDisconnect.
    h.tapKey('ENTER');
    assert.equal(h.counts.retryNow, 1, 'Enter после ручного отключения вызвал retryNow');
    assert.notEqual(h.overlays.at(-1)?.text, manualText, 'manualDisconnect сброшен при retryNow');

    // Возврат welcome (isReady=true) оставляет manualDisconnect=false и скрывает оверлей.
    h.setReady(true);
    h.frame();
    assert.equal(h.overlays.at(-1)?.visible, false);
});

test('GameScene меню: геймпад Start (9) открывает меню, B (1) из справки назад в корень и закрывает без рывка героя', () => {
    const h = makeGameHarness();
    h.tapPadButton(9);
    assert.equal(h.isMenuOpen(), true, 'Start (кнопка 9) открыл меню');

    // Выделить «Управление» (D-pad ↓ = 13) и войти через A (кнопка 0).
    h.tapPadButton(13);
    assert.ok(h.menus.at(-1)?.body.includes('▸ Управление'));
    h.tapPadButton(0);
    assert.equal(h.menus.at(-1)?.page, 'controls', 'A на «Управление» открыл страницу справки');
    assert.equal(h.isMenuOpen(), true);

    // B на странице справки возвращает в корень, а не закрывает меню целиком.
    h.tapPadButton(1);
    assert.equal(h.isMenuOpen(), true, 'B в справке возвращает в корень меню, не закрывая его');
    assert.equal(h.menus.at(-1)?.page, 'menu');

    // B в корне закрывает меню, но не должен вызывать рывок (кнопка 1 одновременно и dash).
    h.sounds.length = 0;
    h.advances.length = 0;
    h.tapPadButton(1);
    assert.equal(h.isMenuOpen(), false, 'B в корне закрыл меню');
    assert.ok(
        h.advances.every((a) => a.dash === false),
        `закрытие меню по B не должно давать dash: ${JSON.stringify(h.advances)}`
    );
    assert.ok(
        !h.sounds.some((s) => s === 'dash_1' || s === 'dash_2'),
        'звук дэша не играет при закрытии меню кнопкой B'
    );
});

class MenuFakeSocket implements WebSocketLike {
    readyState = 0;
    onopen: ((ev?: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
    onerror: ((ev?: unknown) => void) | null = null;
    readonly sent: string[] = [];

    open(): void {
        this.readyState = 1;
        this.onopen?.({});
    }

    send(data: string): void {
        this.sent.push(data);
    }

    close(code = 1000): void {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.onclose?.({ code });
    }

    serverClose(code: number): void {
        this.readyState = 3;
        this.onclose?.({ code });
    }

    receive(payload: unknown): void {
        this.onmessage?.({ data: JSON.stringify(payload) });
    }
}

function makeRealNetworkMenuHarness() {
    const h = makeGameHarness();
    const sockets: MenuFakeSocket[] = [];
    const timers = new Map<number, { dueMs: number; cb: () => void }>();
    let nextTimerId = 1;
    let nowMs = 10_000;
    let closeCalls = 0;
    const retryResults: boolean[] = [];

    const nm = new NetworkManager({
        url: 'ws://127.0.0.1/ws',
        wsFactory: () => {
            const s = new MenuFakeSocket();
            sockets.push(s);
            return s;
        },
        storage: createMemoryStorage(),
        now: () => nowMs,
        setTimer: (cb, ms) => {
            const id = nextTimerId++;
            timers.set(id, { dueMs: nowMs + ms, cb });
            return id;
        },
        clearTimer: (handle) => {
            if (typeof handle === 'number') timers.delete(handle);
        }
    });
    const origClose = nm.closeSocketForReload.bind(nm);
    const origRetry = nm.retryNow.bind(nm);
    nm.closeSocketForReload = (): void => {
        closeCalls += 1;
        origClose();
    };
    nm.retryNow = (): boolean => {
        const res = origRetry();
        retryResults.push(res);
        return res;
    };

    Object.assign(h.scene as unknown as Record<string, unknown>, { network: nm });
    nm.onStateChange = () => (h.scene as unknown as { pushOverlay(): void }).pushOverlay();

    const handshake = (): void => {
        sockets.at(-1)?.open();
        sockets.at(-1)?.receive({ v: 3, type: 'welcome', id: 'p1', sessionToken: 'tok-1' });
    };
    const chooseDisconnect = (): void => {
        h.tapKey('ESC');
        h.tapKey('DOWN');
        h.tapKey('DOWN');
        h.tapKey('ENTER');
    };

    return {
        h,
        nm,
        sockets,
        timers,
        handshake,
        chooseDisconnect,
        closeCalls: () => closeCalls,
        retryResults,
        advanceTimers(ms: number) {
            nowMs += ms;
            for (const [id, t] of timers) {
                if (t.dueMs <= nowMs) {
                    timers.delete(id);
                    t.cb();
                }
            }
        }
    };
}

for (const terminal of [
    {
        code: 4001,
        state: 'replaced',
        text: 'Сессия открыта в другом подключении — обновите страницу (F5), чтобы вернуться'
    },
    {
        code: 4002,
        state: 'version-mismatch',
        text: 'Версия игры обновилась — обновите страницу (F5)'
    }
] as const) {
    test(`GameScene меню: «Отключиться» из терминального ${terminal.state} (${terminal.code}) не снимает запрет retryNow и сохраняет оверлей F5`, () => {
        const r = makeRealNetworkMenuHarness();
        try {
            r.handshake();
            assert.equal(r.nm.isReady(), true);
            r.sockets[0].serverClose(terminal.code);
            assert.equal(r.nm.connectionState, terminal.state, 'предусловие: сервер закрыл сокет терминальным кодом');
            assert.equal(r.h.overlays.at(-1)?.text, terminal.text);

            r.chooseDisconnect();
            assert.equal(r.h.isMenuOpen(), false, 'меню закрылось после Отключиться');
            assert.equal(r.h.menus.at(-1)?.visible, false);
            assert.equal(r.closeCalls(), 0, 'closeSocketForReload в терминальном состоянии не вызывался');
            assert.equal(
                r.nm.connectionState,
                terminal.state,
                'терминальный connectionState не подменён на reconnecting'
            );
            assert.equal(
                (r.h.scene as unknown as { manualDisconnect: boolean }).manualDisconnect,
                false,
                'manualDisconnect не выставился'
            );

            (r.h.scene as unknown as { pushOverlay(): void }).pushOverlay();
            assert.deepEqual(
                r.h.overlays.at(-1),
                { text: terminal.text, visible: true },
                'оверлей остался терминальным F5'
            );
            assert.ok(!r.h.overlays.at(-1)?.text.includes('Вы отключились'), 'нет текста ручного отключения');
            assert.equal(r.sockets.length, 1, 'новых сокетов после Отключиться не создано');

            // Enter после закрытия меню: retryNow() вызывается, но сам возвращает false из терминального state и не открывает сокет.
            r.h.tapKey('ENTER');
            assert.equal(r.retryResults.at(-1), false, 'retryNow() вернул false из терминального состояния');
            assert.equal(r.sockets.length, 1, 'Enter не создал новый сокет');
            assert.equal(r.nm.connectionState, terminal.state);

            r.advanceTimers(60_000);
            assert.equal(r.sockets.length, 1, 'авто-переподключения тоже нет');
            assert.equal(r.h.overlays.at(-1)?.text, terminal.text);
        } finally {
            r.nm.destroy();
        }
    });
}

test('GameScene меню: «Отключиться» из обычного reconnecting вызывает closeSocketForReload, снимает авто-реконнект и ждёт Enter', () => {
    const r = makeRealNetworkMenuHarness();
    try {
        r.handshake();
        r.sockets[0].serverClose(1006);
        assert.equal(r.nm.connectionState, 'reconnecting');
        assert.equal(r.timers.size, 1, 'при обычном обрыве планировался таймер авто-реконнекта');

        r.chooseDisconnect();
        assert.equal(r.h.isMenuOpen(), false);
        assert.equal(r.closeCalls(), 1, 'closeSocketForReload вызван ровно 1 раз');
        assert.equal(r.nm.connectionState, 'reconnecting');
        assert.equal((r.h.scene as unknown as { manualDisconnect: boolean }).manualDisconnect, true);
        assert.equal(r.h.overlays.at(-1)?.text, 'Вы отключились — нажмите ENTER или A на геймпаде, чтобы вернуться');

        r.advanceTimers(60_000);
        assert.equal(r.sockets.length, 1, 'авто-реконнект отменён: за 60 с новый сокет сам не открылся');
        assert.equal(r.retryResults.length, 0, 'retryNow сам не вызывался');

        r.h.tapKey('ENTER');
        assert.deepEqual(r.retryResults, [true], 'Enter вызвал retryNow и он разрешён');
        assert.equal(r.sockets.length, 2, 'Enter открыл ровно один новый сокет');
    } finally {
        r.nm.destroy();
    }
});
