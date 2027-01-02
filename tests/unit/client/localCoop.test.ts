import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import { RecipientDelta } from '../../../server/delta.ts';
import type { DeltaBuildInput, EventEntry, ObjectEntry, PlayerEntry } from '../../../server/delta.ts';
import { World } from '../../../server/World.ts';
import type { ServerPlayer } from '../../../server/World.ts';
import { STEP_MS, STEP_SECONDS, WORLD_SIZE } from '../../../shared/constants.ts';
import type { ObjectState, PlayerState } from '../../../shared/protocol.ts';
import { createMemoryStorage } from '../../../shared/sessionEnv.ts';
import { parseClientCommand } from '../../../shared/validators.ts';
import type { PadLike } from '../../../src/core/InputManager.ts';
import type { LobbyMenuTracker as LobbyMenuTrackerType } from '../../../src/core/localCoop.ts';
import type { WebSocketLike } from '../../../src/core/NetworkManager.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const {
    MAX_LOCAL_PLAYERS,
    LobbyMenuTracker,
    computeCoopCameraView,
    computeCoopViewBounds,
    computeLobbyMenuView,
    computeSlotStatusText,
    makeCoopGroupId,
    stepCoopCamera
} = await loadSrcModule<typeof import('../../../src/core/localCoop.ts')>('src/core/localCoop.ts');
const { InputManager } =
    await loadSrcModule<typeof import('../../../src/core/InputManager.ts')>('src/core/InputManager.ts');
const { NetworkManager } =
    await loadSrcModule<typeof import('../../../src/core/NetworkManager.ts')>('src/core/NetworkManager.ts');
const { LocalHeroController } = await loadSrcModule<typeof import('../../../src/player/LocalHeroController.ts')>(
    'src/player/LocalHeroController.ts'
);
const { GameScene } = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');

type RawPadInput = { padIndex: number; a: boolean; b: boolean; start: boolean };
const rawLobby = (enter = false, backspace = false, pads: RawPadInput[] = []) => ({ enter, backspace, pads });
const padBtn = (padIndex: number, patch: Partial<Omit<RawPadInput, 'padIndex'>>): RawPadInput => ({
    padIndex,
    a: false,
    b: false,
    start: false,
    ...patch
});

test('LobbyMenuTracker: персонаж добавляется по кнопке клавы/геймпада, входит вместе по повторному Enter/A/Start, ничего не шлёт при удержании', () => {
    const lobby = new LobbyMenuTracker();
    assert.deepEqual(lobby.state, { players: [], started: false });
    assert.equal(lobby.update(rawLobby()), false);

    // Holding Enter for 10 frames adds exactly one keyboard player and does NOT start the game.
    for (let i = 0; i < 10; i++) assert.equal(lobby.update(rawLobby(true)), false);
    assert.deepEqual(lobby.state.players, [{ kind: 'keyboard' }]);
    assert.equal(lobby.state.started, false);

    // A on gamepad index 2 adds a player on gamepad 2; holding does not duplicate it.
    for (let i = 0; i < 5; i++) assert.equal(lobby.update(rawLobby(true, false, [padBtn(2, { a: true })])), false);
    assert.deepEqual(lobby.state.players, [{ kind: 'keyboard' }, { kind: 'gamepad', padIndex: 2 }]);

    // Release A, press B on another gamepad not in the lobby: nobody is removed and the game does not start.
    assert.equal(lobby.update(rawLobby(false, false, [padBtn(0, { b: true })])).valueOf(), false);
    assert.equal(lobby.state.players.length, 2);

    // Pressing Enter again starts everyone together exactly once.
    assert.equal(lobby.update(rawLobby(true, false, [])), true);
    assert.equal(lobby.state.started, true);
    assert.equal(lobby.update(rawLobby(false)), false, 'повторные update после старта не перезапускают игру');
});

test('LobbyMenuTracker: вход только с геймпада (повторный A или Start), удаление B/Backspace, лимит игроков, порядок', () => {
    const gOnly = new LobbyMenuTracker();
    assert.equal(gOnly.update(rawLobby(false, false, [padBtn(0, { a: true })])), false);
    assert.equal(gOnly.state.started, false);
    assert.equal(gOnly.update(rawLobby(false, false, [padBtn(0, { a: false })])), false);
    // A second A on the same gamepad starts the game immediately.
    assert.equal(gOnly.update(rawLobby(false, false, [padBtn(0, { a: true })])), true);
    assert.deepEqual(gOnly.state.players, [{ kind: 'gamepad', padIndex: 0 }]);

    const viaStart = new LobbyMenuTracker();
    viaStart.update(rawLobby(false, false, [padBtn(1, { a: true }), padBtn(0, { a: true })]));
    assert.deepEqual(
        viaStart.state.players,
        [
            { kind: 'gamepad', padIndex: 0 },
            { kind: 'gamepad', padIndex: 1 }
        ],
        'порядок внутри кадра детерминирован по индексу геймпада'
    );
    viaStart.update(rawLobby(false, false, []));
    assert.equal(viaStart.update(rawLobby(false, false, [padBtn(1, { start: true })])), true);
    assert.equal(viaStart.state.players.length, 2);

    const removing = new LobbyMenuTracker();
    removing.update(rawLobby(true)); // keyboard
    removing.update(rawLobby(false));
    removing.update(rawLobby(false, false, [padBtn(3, { a: true })]));
    removing.update(rawLobby(false, false, []));
    removing.update(rawLobby(false, false, [padBtn(3, { b: true })])); // B removes its own gamepad
    assert.deepEqual(removing.state.players, [{ kind: 'keyboard' }]);
    removing.update(rawLobby(false));
    removing.update(rawLobby(false, true)); // Backspace
    assert.deepEqual(removing.state.players, []);
    assert.equal(
        removing.update(rawLobby(true)),
        false,
        'Enter на пустом лобби снова добавляет игрока, а не стартует пустой вход'
    );

    const capped = new LobbyMenuTracker();
    capped.update(rawLobby(true));
    capped.update(rawLobby(false));
    for (let g = 0; g < 8; g++) {
        capped.update(rawLobby(false, false, [padBtn(g, { a: true })]));
        capped.update(rawLobby(false, false, [padBtn(g, { a: false })]));
    }
    assert.equal(capped.state.players.length, MAX_LOCAL_PLAYERS);
    assert.equal(capped.state.started, false);
});

test('computeLobbyMenuView / computeCoopCameraView / computeSlotStatusText: подписи и общая камера', () => {
    const emptyView = computeLobbyMenuView({ players: [], started: false });
    assert.ok(emptyView.body.includes('Enter') && emptyView.body.includes('A'));
    const twoView = computeLobbyMenuView({
        players: [{ kind: 'keyboard' }, { kind: 'gamepad', padIndex: 1 }],
        started: false
    });
    assert.ok(twoView.body.includes('1. Клавиатура + мышь') && twoView.body.includes('2. Геймпад 2'));
    assert.ok(twoView.footer.includes('вместе'));

    const close = computeCoopCameraView(
        [
            { x: 3000, y: 3000 },
            { x: 3200, y: 3000 }
        ],
        1280,
        720,
        0.5,
        WORLD_SIZE
    );
    assert.equal(close.zoom, 0.5);
    assert.equal(close.x, 3100);
    assert.equal(close.y, 3000);

    const farPoints = [
        { x: 200, y: 250 },
        { x: 5900, y: 5900 }
    ];
    const far = computeCoopCameraView(farPoints, 1280, 720, 0.5, WORLD_SIZE);
    assert.ok(far.zoom < 0.5, `камера отзумировалась (${far.zoom} < 0.5)`);
    const worldW = 1280 / far.zoom;
    const worldH = 720 / far.zoom;
    assert.ok(worldW >= 5700 && worldH >= 5650, 'в кадре помещается весь разлёт игроков по обеим осям');
    for (const p of farPoints) {
        assert.ok(p.x >= far.x - worldW / 2 - 1e-6 && p.x <= far.x + worldW / 2 + 1e-6, `точка x=${p.x} в кадре`);
        assert.ok(p.y >= far.y - worldH / 2 - 1e-6 && p.y <= far.y + worldH / 2 + 1e-6, `точка y=${p.y} в кадре`);
    }

    assert.equal(
        computeSlotStatusText({
            slotNumber: 2,
            deviceKind: 'gamepad',
            ready: true,
            connectionState: 'ready',
            isDead: false,
            respawnRemainingMs: 0
        }),
        ''
    );
    assert.equal(
        computeSlotStatusText({
            slotNumber: 2,
            deviceKind: 'gamepad',
            ready: true,
            connectionState: 'ready',
            isDead: true,
            respawnRemainingMs: 0
        }),
        'Игрок 2: A — возрождение'
    );
    assert.equal(
        computeSlotStatusText({
            slotNumber: 1,
            deviceKind: 'keyboard',
            ready: true,
            connectionState: 'ready',
            isDead: true,
            respawnRemainingMs: 1200
        }),
        'Игрок 1: возрождение через 2 с'
    );
});

function makeInputScene() {
    const keys: Record<string, { isDown: boolean }> = {};
    let wheel: ((ev: { deltaY?: number }) => void) | null = null;
    const offCalls: string[] = [];
    const scene = {
        input: {
            keyboard: {
                addKey(code: string) {
                    const k = { isDown: false };
                    keys[code] = k;
                    return k;
                }
            },
            on(ev: string, cb: (e: { deltaY?: number }) => void) {
                if (ev === 'wheel') wheel = cb;
            },
            off(ev: string) {
                offCalls.push(ev);
                if (ev === 'wheel') wheel = null;
            }
        }
    };
    return {
        scene: scene as unknown as ConstructorParameters<typeof InputManager>[0],
        keys,
        offCalls,
        wheel: (dy: number) => wheel?.({ deltaY: dy })
    };
}

test('InputManager.destroy снимает wheel-слушатель со scene.input', () => {
    const h = makeInputScene();
    const im = new InputManager(h.scene);
    im.update();
    h.wheel(120);
    im.update();
    assert.equal(im.consumeWeaponDelta(0), 1, 'до destroy колесо работает');
    im.destroy();
    assert.deepEqual(h.offCalls, ['wheel'], 'destroy вызвал off(wheel)');
    assert.equal(h.wheel(120), undefined, 'слушатель отписан');
});

function makePad(): PadLike & { axes: number[]; buttons: { pressed: boolean; value: number }[] } {
    return {
        axes: [0, 0, 0, 0],
        buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
        connected: true
    };
}

test('InputManager: изоляция устройств слотов — свой геймпад по индексу, клава/мышь не текут в геймпадный слот и наоборот', () => {
    const pad0 = makePad();
    const pad1 = makePad();
    pad0.axes[0] = 1; // pad0 right
    pad1.axes[1] = -1; // pad1 up
    pad1.buttons[7] = { pressed: false, value: 1 }; // R2 on pad1

    const p1Im = new InputManager(makeInputScene().scene, () => [pad0, pad1], {
        gamepadIndex: 1,
        keyboard: false
    });
    p1Im.update();
    p1Im.updateTrigger(true); // P1 mouse click must not fire for the gamepad slot
    assert.ok(Math.abs(p1Im.moveX) < 1e-6 && p1Im.moveY < -0.9, `pad1 двигает вверх: (${p1Im.moveX}, ${p1Im.moveY})`);
    assert.equal(p1Im.trigger, true, 'R2 своего геймпада стреляет');

    pad1.buttons[7] = { pressed: false, value: 0 };
    p1Im.updateTrigger(false);
    assert.equal(p1Im.trigger, false, 'ЛКМ мыши при выключенном mouseAimEnabled не даёт огонь');

    // A keyboard slot with gamepadIndex: null ignores all gamepads.
    const h2 = makeInputScene();
    const kIm = new InputManager(h2.scene, () => [pad0, pad1], { gamepadIndex: null, keyboard: true });
    h2.keys.D.isDown = true;
    pad0.buttons[7] = { pressed: true, value: 1 };
    kIm.update();
    kIm.updateTrigger(false);
    assert.equal(kIm.moveX, 1);
    assert.equal(kIm.trigger, false);
    kIm.consumeWeaponDelta(0);
    h2.wheel(120);
    kIm.update();
    assert.equal(kIm.consumeWeaponDelta(0), 1, 'колесо мыши работает у клавиатурного слота');
});

interface MockSprite {
    x: number;
    y: number;
    active: boolean;
    visible: boolean;
    frame: { name: string; realWidth: number; realHeight: number; texture: { key: string } };
    originX: number;
    originY: number;
    readonly displayHeight: number;
    rotation: number;
    scaleX: number;
    scaleY: number;
    setFrame(n: string): MockSprite;
    setOrigin(x: number, y: number): MockSprite;
    setPosition(x: number, y: number): MockSprite;
    setRotation(r: number): MockSprite;
    setVisible(v: boolean): MockSprite;
    setScale(x: number, y?: number): MockSprite;
    setAlpha(): MockSprite;
    setTint(): MockSprite;
    clearTint(): MockSprite;
    setDepth(): MockSprite;
    setName(): MockSprite;
    setFlip(): MockSprite;
    once(): MockSprite;
    play(): MockSprite;
    destroy(): void;
}

function makeSpriteMock(x: number, y: number, frameName = 'hero'): MockSprite {
    const s: MockSprite = {
        x,
        y,
        active: true,
        visible: true,
        frame: { name: frameName, realWidth: 212, realHeight: 152, texture: { key: 'hero' } },
        originX: 0.5,
        originY: 0.5,
        get displayHeight() {
            return 152 * s.scaleY;
        },
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
        setFrame(n) {
            s.frame.name = n;
            return s;
        },
        setOrigin(ox, oy) {
            s.originX = ox;
            s.originY = oy;
            return s;
        },
        setPosition(nx, ny) {
            s.x = nx;
            s.y = ny;
            return s;
        },
        setRotation(r) {
            s.rotation = r;
            return s;
        },
        setVisible(v) {
            s.visible = v;
            return s;
        },
        setScale(sx, sy) {
            s.scaleX = sx;
            s.scaleY = sy ?? sx;
            return s;
        },
        setAlpha() {
            return s;
        },
        setTint() {
            return s;
        },
        clearTint() {
            return s;
        },
        setDepth() {
            return s;
        },
        setName() {
            return s;
        },
        setFlip() {
            return s;
        },
        once() {
            return s;
        },
        play() {
            return s;
        },
        destroy() {
            s.active = false;
        }
    };
    return s;
}

function makeGraphicsMock() {
    const g: Record<string, unknown> = {
        active: true,
        clear: () => g,
        lineStyle: () => g,
        beginPath: () => g,
        moveTo: () => g,
        lineTo: () => g,
        strokePath: () => g,
        fillStyle: () => g,
        fillCircle: () => g,
        strokeCircle: () => g,
        lineBetween: () => g,
        setDepth: () => g,
        setVisible: () => g,
        destroy() {
            g.active = false;
        }
    };
    return g;
}

function makeTextMock(x: number, y: number, initialText: string) {
    const base = makeSpriteMock(x, y, '');
    const t: MockSprite & { text: string; setText(v: string): MockSprite } = Object.assign(base, {
        text: initialText,
        setText(v: string): MockSprite {
            t.text = v;
            return t;
        }
    });
    return t;
}

class CoopHub {
    readonly world: World;
    readonly sockets: CoopSocket[] = [];
    private readonly unopened: CoopSocket[] = [];
    private readonly sessions = new Map<CoopSocket, { player: ServerPlayer; token: string; delta: RecipientDelta }>();
    private readonly byToken = new Map<string, { player: ServerPlayer; token: string; delta: RecipientDelta }>();
    private tokenSeq = 0;
    private seq = 0;
    readonly shotPlayerIds: string[] = [];
    readonly helloPayloads: Record<string, unknown>[] = [];

    constructor() {
        this.world = new World({ seed: 42, mapSeed: 42, bossCount: 0, zombieCount: 0 });
        for (const id of Array.from(this.world.worldObjects.keys())) this.world.removeWorldObjectNow(id);
        this.world.respawning.clear();
        this.world.drainEvents();
    }

    createSocket(url: string): CoopSocket {
        const s = new CoopSocket(url, this);
        this.sockets.push(s);
        this.unopened.push(s);
        return s;
    }

    openPending(): void {
        for (const s of this.unopened.splice(0)) {
            s.readyState = 1;
            s.onopen?.({ type: 'open' });
        }
    }

    deliver(): void {
        for (const s of this.sockets) {
            while (s.inbox.length > 0) {
                const data = s.inbox.shift();
                s.onmessage?.({ data });
            }
        }
    }

    /** Server disconnect of one socket (without closing others): the body leaves the world, and the session awaits token-based grace. */
    dropSocket(socket: CoopSocket, code = 1006): void {
        const sess = this.sessions.get(socket);
        this.sessions.delete(socket);
        if (sess) this.world.setConnected(sess.player, false);
        if (socket.readyState !== 3) {
            socket.readyState = 3;
            socket.onclose?.({ code, reason: 'test-drop' });
        }
    }

    handleMessage(socket: CoopSocket, raw: string): void {
        const parsed = parseClientCommand(JSON.parse(raw));
        assert.ok(parsed.ok, `команда клиента валидна по протоколу v3: ${raw}`);
        const cmd = parsed.command;
        const existing = this.sessions.get(socket);
        if (!existing) {
            assert.equal(cmd.type, 'hello', 'первым сообщением идёт hello');
            this.helloPayloads.push(JSON.parse(raw) as Record<string, unknown>);
            const resumed = cmd.sessionToken ? this.byToken.get(cmd.sessionToken) : undefined;
            if (resumed) {
                // Resume by sessionToken (like GameServer): same player.id, token rotation, new baseline.
                for (const [k, v] of this.sessions)
                    if (v.player === resumed.player && k !== socket) this.sessions.delete(k);
                this.byToken.delete(resumed.token);
                resumed.token = `tok-${resumed.player.id}-r${++this.tokenSeq}`;
                this.byToken.set(resumed.token, resumed);
                resumed.delta = new RecipientDelta();
                resumed.delta.needsBaseline = true;
                this.sessions.set(socket, resumed);
                this.world.setConnected(resumed.player, true);
                socket.inbox.push(
                    JSON.stringify({ v: 3, type: 'welcome', id: resumed.player.id, sessionToken: resumed.token })
                );
                return;
            }
            const n = ++this.seq;
            const id = `p${n}`;
            const player = this.world.addPlayer(id, { x: 3000 + (n - 1) * 120, y: 3000 });
            if (cmd.coopGroup) player.coopGroup = cmd.coopGroup;
            this.world.setConnected(player, true);
            const token = `tok-${id}`;
            const sess = { player, token, delta: new RecipientDelta() };
            this.sessions.set(socket, sess);
            this.byToken.set(token, sess);
            socket.inbox.push(JSON.stringify({ v: 3, type: 'welcome', id, sessionToken: token }));
            return;
        }
        const player = existing.player;
        switch (cmd.type) {
            case 'hello':
                break;
            case 'input':
                this.world.applyInput(player, {
                    seq: cmd.seq,
                    moveX: cmd.moveX,
                    moveY: cmd.moveY,
                    aimAngle: cmd.aimAngle,
                    running: cmd.running,
                    trigger: cmd.trigger,
                    dash: cmd.dash,
                    ...(cmd.viewRadius !== undefined ? { viewRadius: cmd.viewRadius } : {}),
                    ...(cmd.viewHalfWidth !== undefined && cmd.viewHalfHeight !== undefined
                        ? { viewHalfWidth: cmd.viewHalfWidth, viewHalfHeight: cmd.viewHalfHeight }
                        : {})
                });
                break;
            case 'reload':
                this.world.queueReload(player);
                break;
            case 'switchWeapon':
                this.world.queueSwitchWeapon(player, cmd.weaponId);
                break;
            case 'respawn':
                this.world.queueRespawn(player);
                break;
            case 'grenadeStart':
                this.world.queueGrenadeStart(player);
                break;
            case 'grenadeEnd':
                this.world.queueGrenadeEnd(player);
                break;
            case 'interact':
                this.world.queueInteract(player);
                break;
            case 'cheat':
                this.world.queueCheat(player, cmd.cheat, cmd.enabled);
                break;
        }
    }

    stepAndBroadcast(nowMs: number, frame: number): void {
        this.world.step(STEP_SECONDS, nowMs);
        if (frame % 2 !== 0) return;
        const tick = this.world.tick;
        const players: PlayerEntry[] = this.world.buildPlayerStates().map((p: PlayerState) => ({
            id: p.id,
            state: p,
            json: JSON.stringify(p),
            x: p.x,
            y: p.y
        }));
        const objects: ObjectEntry[] = this.world.buildObjectStates().map((o: ObjectState) => ({
            id: o.id,
            json: JSON.stringify(o),
            x: o.x,
            y: o.y
        }));
        const events: EventEntry[] = this.world.drainEvents().map((ev) => {
            if (ev.type === 'playerShot') this.shotPlayerIds.push(ev.playerId);
            return { event: ev, json: JSON.stringify(ev) };
        });
        for (const [socket, session] of this.sessions) {
            if (socket.readyState !== 1) continue;
            const p = session.player;
            const cx = p.body.position.x;
            const cy = p.body.position.y;
            const input: DeltaBuildInput = {
                self: this.world.buildSelfState(p, nowMs),
                centerX: cx,
                centerY: cy,
                radius: p.viewRadius,
                players,
                objects,
                events,
                tick,
                serverTimeMs: nowMs,
                ackInputSeq: p.tickAckInputSeq
            };
            session.delta.collectEvents(events, cx, cy, p.viewRadius, p.id);
            const built = session.delta.buildJson(input);
            if (!built) continue;
            socket.inbox.push(built.json);
            session.delta.commitAfterSend(input);
        }
    }
}

class CoopSocket implements WebSocketLike {
    readyState = 0;
    onopen: ((ev?: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
    onerror: ((ev?: unknown) => void) | null = null;
    readonly inbox: string[] = [];
    readonly url: string;
    private readonly hub: CoopHub;

    constructor(url: string, hub: CoopHub) {
        this.url = url;
        this.hub = hub;
    }

    send(data: string): void {
        assert.equal(this.readyState, 1, 'send только на открытом сокете');
        this.hub.handleMessage(this, data);
    }

    close(code = 1000, reason = ''): void {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.onclose?.({ code, reason });
    }
}

function makeCoopScene(hub: CoopHub) {
    const pad0 = makePad();
    const origGetGamepads = globalThis.navigator.getGamepads;
    Object.defineProperty(globalThis.navigator, 'getGamepads', {
        configurable: true,
        value: () => [pad0]
    });
    const origWebSocket = globalThis.WebSocket;
    const InMemoryWebSocket = function (this: unknown, url: string) {
        return hub.createSocket(url);
    };
    (globalThis as unknown as Record<string, unknown>).WebSocket = InMemoryWebSocket;

    let nowMs = 0;
    let frame = 0;
    const h = makeInputScene();
    const scene = new GameScene();
    const sceneEvents = new EventEmitter();
    const gameEvents = new EventEmitter();
    const syncState = { lastObjects: [] as ObjectState[], calls: 0 };
    Object.assign(scene as unknown as Record<string, unknown>, {
        game: { events: gameEvents },
        events: sceneEvents,
        input: {
            keyboard: { addKey: (code: string) => (h.keys[code] ??= { isDown: false }) },
            on: () => scene.input,
            off: () => scene.input,
            activePointer: { x: 700, y: 360, leftButtonDown: () => false }
        },
        add: {
            sprite: (x: number, y: number, _key?: string, initialFrame?: string) =>
                makeSpriteMock(x, y, initialFrame ?? 'hero'),
            graphics: () => makeGraphicsMock(),
            text: (x: number, y: number, text: string) => makeTextMock(x, y, text)
        },
        time: { now: 0, delayedCall: () => ({ remove: () => {} }) },
        sound: { play: () => true, removeByKey: () => 0, locked: false },
        flashManager: { createShotFlash: () => {} },
        objectViewSync: {
            sync: (objs: ObjectState[]) => {
                syncState.lastObjects = objs;
                syncState.calls += 1;
            },
            views: new Map(),
            destroyAll: () => {}
        },
        textures: { exists: () => true }
    });

    const cam = {
        width: 1280,
        height: 720,
        zoomX: 0.5,
        zoomY: 0.5,
        useBounds: false,
        scrollX: 0,
        scrollY: 0,
        worldView: { x: 0, y: 0, width: 2560, height: 1440, contains: () => true },
        get displayWidth() {
            return this.width / this.zoomX;
        },
        get displayHeight() {
            return this.height / this.zoomY;
        },
        setSize(w: number, hh: number) {
            this.width = w;
            this.height = hh;
            return this;
        },
        setZoom(z: number) {
            this.zoomX = z;
            this.zoomY = z;
            return this;
        },
        setBounds() {
            this.useBounds = true;
            return this;
        },
        startFollow() {
            return this;
        },
        stopFollow() {
            return this;
        },
        centerOn(x: number, y: number) {
            this.scrollX = x - this.displayWidth / 2;
            this.scrollY = y - this.displayHeight / 2;
            return this;
        },
        getWorldPoint: (sx: number, sy: number) => ({ x: sx, y: sy }),
        shake: () => {}
    };
    Object.assign(scene as unknown as Record<string, unknown>, { cameras: { main: cam } });
    scene.localHero = new LocalHeroController(scene, WORLD_SIZE / 2, WORLD_SIZE / 2);
    scene.inputManager = new InputManager(scene, () => [pad0]);

    const net0 = new NetworkManager({
        url: 'ws://loop/ws',
        storage: createMemoryStorage(),
        wsFactory: (url) => hub.createSocket(url),
        autoConnect: false,
        now: () => nowMs
    });
    scene.network = net0;
    net0.onSnapshot = (msg) => {
        (scene as unknown as { handleSnapshot(m: unknown): void }).handleSnapshot(msg);
    };
    net0.onStateChange = () => (scene as unknown as { pushOverlay(): void }).pushOverlay();
    net0.onWelcome = () => (scene as unknown as { onNetworkWelcome(): void }).onNetworkWelcome();

    const menus: Array<{ visible: boolean; title: string }> = [];
    const overlays: Array<{ visible: boolean }> = [];
    const statuses: Array<{ slot: number; text: string; visible?: boolean }> = [];
    const actions: Array<{ text: string; visible: boolean }> = [];
    gameEvents.on('hudMenu', (p: { visible: boolean; title: string }) => menus.push(p));
    gameEvents.on('uiOverlay', (p: { visible: boolean }) => overlays.push(p));
    gameEvents.on('hudPlayerStatus', (p: { slot: number; text: string; visible?: boolean }) => statuses.push(p));
    gameEvents.on('hudAction', (p: { text: string; visible: boolean }) => actions.push(p));

    const stepFrames = (count: number): void => {
        for (let i = 0; i < count; i++) {
            nowMs += STEP_MS;
            frame += 1;
            (scene.time as unknown as { now: number }).now = nowMs;
            scene.update(nowMs, STEP_MS);
            hub.openPending();
            hub.stepAndBroadcast(nowMs, frame);
            hub.deliver();
        }
    };
    const tapKeyFrame = (code: string): void => {
        h.keys[code].isDown = true;
        stepFrames(2);
        h.keys[code].isDown = false;
        stepFrames(2);
    };
    const tapPadButton = (idx: number): void => {
        pad0.buttons[idx] = { pressed: true, value: 1 };
        stepFrames(2);
        pad0.buttons[idx] = { pressed: false, value: 0 };
        stepFrames(2);
    };
    const extraSlots = () =>
        (
            scene as unknown as {
                extraLocalSlots: Array<{
                    network: InstanceType<typeof NetworkManager>;
                    hero: { predictor: { visual(): { x: number; y: number } } } | null;
                }>;
            }
        ).extraLocalSlots;
    const cleanup = (): void => {
        const nets = new Set<InstanceType<typeof NetworkManager>>();
        if (scene.network) nets.add(scene.network);
        nets.add(net0);
        for (const s of extraSlots()) nets.add(s.network);
        for (const n of nets) n.destroy();
        scene.inputManager?.destroy();
        Object.defineProperty(globalThis.navigator, 'getGamepads', {
            configurable: true,
            value: origGetGamepads
        });
        globalThis.WebSocket = origWebSocket;
    };

    return {
        scene,
        world: hub.world,
        pad0,
        keys: h.keys,
        nowMs: () => nowMs,
        cam,
        stepFrames,
        tapKeyFrame,
        tapPadButton,
        menus,
        overlays,
        statuses,
        actions,
        syncState,
        extraSlots,
        cleanup
    };
}

test('Сквозной цикл локального кооператива: лобби не спавнит → Enter + A добавляют двоих → совместный вход → раздельное управление, HUD и респавн P2', () => {
    const hub = new CoopHub();
    const world = hub.world;
    const e = makeCoopScene(hub);
    const { scene, pad0, stepFrames, tapKeyFrame, tapPadButton } = e;

    try {
        (scene as unknown as { lobbyMenu: LobbyMenuTrackerType | null }).lobbyMenu = new LobbyMenuTracker();
        scene.localHero.setVisible(false);
        stepFrames(10);

        assert.equal(hub.sockets.length, 0, 'пока лобби открыто ни одного WebSocket не создано');
        assert.equal(world.players.size, 0, 'на сервере ни один персонаж не спавнился при открытии игры');
        assert.equal(e.scene.network.isReady(), false);
        assert.ok(
            e.menus.some((m) => m.visible && m.title.includes('Вход игроков')),
            'в UIScene ушло лобби-меню'
        );
        assert.ok(
            e.menus.length > 0 && e.menus.every((m) => m.visible && m.title.length > 0),
            'каждое HUD-меню в лобби видимо и с непустым заголовком (никаких пустых закрывающих плашек)'
        );

        tapKeyFrame('ENTER');
        assert.equal(hub.sockets.length, 0, 'после первого Enter игрок добавлен в лобби, но в мир не зашёл');
        assert.equal(world.players.size, 0);
        tapPadButton(0);
        assert.equal(hub.sockets.length, 0, 'после A на геймпаде оба в лобби, сокетов всё ещё нет');

        // Start with a second A on gamepad 0, and keep holding A for the next 20 frames:
        // the start edge was already consumed; a phantom confirmEdge must not call retryNow() and recreate P2’s socket.
        pad0.buttons[0] = { pressed: true, value: 1 };
        stepFrames(2);
        assert.equal((scene as unknown as { lobbyMenu: unknown }).lobbyMenu, null, 'лобби закрыто после повторного A');
        stepFrames(20);
        pad0.buttons[0] = { pressed: false, value: 0 };
        stepFrames(4);

        assert.equal(
            hub.sockets.length,
            2,
            'создано ровно 2 сокета: зажатая кнопка старта НЕ пересоздала сокет P2 через retryNow'
        );
        assert.equal(hub.helloPayloads.length, 2, 'hello отправлен ровно дважды (по одному на слот)');
        const g0 = hub.helloPayloads[0]?.coopGroup;
        assert.equal(typeof g0, 'string', 'при многопользовательском входе клиент шлёт coopGroup в hello');
        assert.ok(typeof g0 === 'string' && g0.length >= 20, 'coopGroup криптостойкой длины (>= 20)');
        assert.equal(hub.helloPayloads[1]?.coopGroup, g0, 'оба hello несут одну и ту же группу coopGroup');

        assert.equal(world.players.size, 2, 'на сервере ровно 2 персонажа');
        const net0 = e.scene.network;
        const self1 = net0.self;
        const extraSlots = e.extraSlots();
        assert.equal(extraSlots.length, 1);
        const net1 = extraSlots[0].network;
        assert.ok(self1 !== null && net1.self !== null, 'оба слота получили авторитетный self');
        assert.notEqual(self1.id, net1.self.id, 'playerId у двух игроков разные');
        assert.ok(net1.sessionToken !== null && net1.sessionToken !== net0.sessionToken, 'токены сессий разные');
        assert.ok(Math.hypot(self1.x - net1.self.x, self1.y - net1.self.y) < 650, 'слоты спавнятся рядом');

        // The extra P2 socket did not overwrite P1’s sessionStorage token (P2 uses storage: null).
        assert.equal(scene.remoteSprites.has(self1.id), false, 'P1 не дублируется в remoteSprites');
        assert.equal(scene.localHero.sprite.visible, true, 'P1 виден после лобби');
        const labels = (scene as unknown as { localLabels: Array<{ visible: boolean }> }).localLabels;
        assert.ok(
            labels.length >= 2 && labels[0].visible && labels[1].visible,
            'над обоими локальными героями видны метки P1/P2'
        );
        assert.ok(
            e.statuses.some((s) => s.slot === 0 && s.text === 'Игрок 1'),
            'на HUD под панелью P1 подпись «Игрок 1»'
        );

        const remoteSrv = world.addPlayer('remote-viewer-check', { x: self1.x + 220, y: self1.y + 40 });
        world.setConnected(remoteSrv, true);
        stepFrames(20);
        assert.ok(scene.remoteSprites.has('remote-viewer-check'), 'чужой сетевой игрок рисуется как remote');
        assert.equal(scene.remoteSprites.has(self1.id), false, 'P1 не дублируется в remoteSprites');
        assert.equal(scene.remoteSprites.has(net1.self.id), false, 'P2 не дублируется в remoteSprites');
        assert.ok(extraSlots[0].hero !== null, 'для P2 создан локальный герой с предсказанием');
        assert.equal(scene.localHero.sprite.visible, true, 'P1 виден после лобби');

        // Movement isolation: WASD moves only P1, gamepad 0 stick only P2.
        const x1Before = world.players.get(self1.id)!.body.position.x;
        const x2Before = world.players.get(net1.self.id)!.body.position.x;
        e.keys.D.isDown = true;
        stepFrames(30);
        e.keys.D.isDown = false;
        stepFrames(20);
        const p1AfterKb = world.players.get(self1.id)!.body.position.x;
        const p2AfterKb = world.players.get(net1.self.id)!.body.position.x;
        assert.ok(p1AfterKb > x1Before + 80, `P1 сдвинулся от D (${x1Before} → ${p1AfterKb})`);
        assert.ok(Math.abs(p2AfterKb - x2Before) < 15, 'P2 НЕ сдвинулся от клавиши D P1');

        const x1BeforePad = world.players.get(self1.id)!.body.position.x;
        const x2BeforePad = world.players.get(net1.self.id)!.body.position.x;
        pad0.axes[0] = 1;
        stepFrames(30);
        pad0.axes[0] = 0;
        stepFrames(20);
        const p1AfterPad = world.players.get(self1.id)!.body.position.x;
        const p2AfterPad = world.players.get(net1.self.id)!.body.position.x;
        assert.ok(p2AfterPad > x2BeforePad + 80, 'P2 сдвинулся от левого стика геймпада');
        assert.ok(Math.abs(p1AfterPad - x1BeforePad) < 15, 'P1 НЕ сдвинулся от геймпада P2');

        // Gamepad R2 fire: only P2 shoots.
        hub.shotPlayerIds.length = 0;
        pad0.buttons[7] = { pressed: true, value: 1 };
        stepFrames(15);
        pad0.buttons[7] = { pressed: false, value: 0 };
        stepFrames(10);
        assert.ok(hub.shotPlayerIds.includes(net1.self.id), 'выстрелы P2 зарегистрированы на сервере');
        assert.ok(!hub.shotPlayerIds.includes(self1.id), 'P1 не стрелял от чужого триггера R2');

        // P2 death: central overlay hidden (P1 alive), P2 HUD shows an A prompt; after cooldown A respawns P2.
        const srvP2 = world.players.get(net1.self.id)!;
        world.damagePlayer(srvP2, 999, e.nowMs());
        stepFrames(10);
        assert.equal(net1.self?.isDead, true, 'сервер подтвердил смерть P2');
        assert.equal(net0.self?.isDead, false, 'P1 жив');
        assert.equal(e.overlays.at(-1)?.visible ?? true, false, 'пока P1 жив, центральный оверлей смерти скрыт');
        assert.ok(
            e.statuses.some((s) => s.slot === 1 && s.text.includes('возрождение через')),
            'отсчёт под HUD P2'
        );

        stepFrames(130);
        assert.ok(
            e.statuses.some((s) => s.slot === 1 && s.text.includes('A — возрождение')),
            'подсказка A под HUD P2'
        );
        tapPadButton(0);
        stepFrames(20);
        assert.equal(net1.self?.isDead, false, 'P2 возродился по кнопке A своего геймпада');
        assert.equal(net0.self?.isDead, false, 'P1 остался жив');
    } finally {
        e.cleanup();
    }
});

test('Кооп: обрыв сокета P1 → мир/объекты/камера переключаются на сокет P2 без зависания и баннера; reconnect P1 и Backspace в меню → чистое лобби', () => {
    const hub = new CoopHub();
    const world = hub.world;
    const e = makeCoopScene(hub);
    const { scene, pad0, keys, cam, stepFrames, tapKeyFrame, tapPadButton } = e;
    const scenePriv = scene as unknown as {
        handleWorldEvents: (m: unknown, n: unknown) => void;
        handleSnapshot: (m: unknown) => void;
        lobbyMenu: unknown;
        pauseMenu: { open: boolean; page: string };
        localLabels: Array<{ visible: boolean; text: string }>;
        coopCloseHint: boolean;
    };
    const origHWE = scenePriv.handleWorldEvents;
    let worldEventNets: unknown[] = [];
    scenePriv.handleWorldEvents = function (m: unknown, n: unknown): void {
        worldEventNets.push(n);
        origHWE.call(scene, m, n);
    };

    try {
        scenePriv.lobbyMenu = new LobbyMenuTracker();
        scene.localHero.setVisible(false);
        stepFrames(6);
        tapKeyFrame('ENTER');
        tapPadButton(0); // first A adds gamepad 0 to the lobby
        tapPadButton(0); // second A starts both players
        stepFrames(30);

        const net0 = e.scene.network;
        const net1 = e.extraSlots()[0].network;
        assert.ok(net0.self && net1.self && net0.isReady() && net1.isReady(), 'оба игрока в игре');

        const self1Id = net0.self.id;
        const remote = world.addPlayer('remote-mover', { x: net1.self.x + 250, y: net1.self.y });
        world.setConnected(remote, true);
        const box = world.spawnObject('box', net1.self.x - 160, net1.self.y + 120, 0, null, 0);
        stepFrames(20);
        assert.ok(
            e.syncState.lastObjects.some((o) => o.id === box.id),
            'ящик виден в общем рендере при живом P1'
        );

        // Both sockets are live: world events/FX are processed ONLY from P1 and at most once per snapshot (no duplicates).
        worldEventNets = [];
        stepFrames(11);
        assert.ok(
            worldEventNets.length > 0 && worldEventNets.every((n) => n === net0),
            'при живом P1 источник мира = P1'
        );

        // Disconnect ONLY P1’s socket (server removes P1’s body from the world; P2 stays connected).
        const rawWs0 = (net0 as unknown as { ws: CoopSocket }).ws;
        hub.dropSocket(rawWs0, 1006);
        assert.equal(net0.isReady(), false, 'сокет P1 закрыт');

        worldEventNets = [];
        const ryBefore = scene.remoteSprites.get('remote-mover')?.y ?? 0;
        world.applyInput(remote, {
            seq: 1,
            moveX: 0,
            moveY: 1,
            aimAngle: 0,
            running: false,
            trigger: false,
            dash: false
        });
        // P2 runs right on the gamepad: the camera must focus on living P2, not P1’s disconnect position.
        pad0.axes[0] = 1;
        stepFrames(35);
        pad0.axes[0] = 0;
        stepFrames(45);
        const ryAfter = scene.remoteSprites.get('remote-mover')?.y ?? 0;

        assert.ok(
            worldEventNets.length > 0 && worldEventNets.every((n) => n === net1),
            'при обрыве P1 мир/события идут от сокета P2'
        );
        assert.ok(
            Math.abs(ryAfter - ryBefore) > 30,
            `позиция стороннего игрока продолжает обновляться на экране P2 (Δy=${(ryAfter - ryBefore).toFixed(1)})`
        );
        assert.equal(
            e.overlays.at(-1)?.visible ?? true,
            false,
            'центральный баннер «Соединение потеряно» НЕ перекрывает живого P2'
        );
        assert.equal(scene.localHero.sprite.visible, false, 'модель отключённого P1 скрыта (нет призрака на карте)');
        assert.ok(
            e.statuses.some((s) => s.slot === 0 && s.text.includes('подключение')),
            'под панелью P1 виден его статус подключения'
        );

        const p2Vis = e.extraSlots()[0].hero!.predictor.visual();
        const camCx = cam.scrollX + cam.displayWidth / 2;
        const camCy = cam.scrollY + cam.displayHeight / 2;
        assert.ok(
            Math.hypot(camCx - p2Vis.x, camCy - p2Vis.y) < 120,
            `камера следует за живым P2 (Δ=${Math.hypot(camCx - p2Vis.x, camCy - p2Vis.y).toFixed(1)} px)`
        );
        assert.equal(scenePriv.localLabels[0].visible, false, 'метка P1 скрыта вместе с отключённым P1');
        assert.equal(scenePriv.localLabels[1].visible, true, 'метка P2 видна');

        // A server-destroyed crate disappears from P2’s rendering even with P1’s socket dead.
        world.removeWorldObjectNow(box.id);
        stepFrames(10);
        assert.ok(
            !e.syncState.lastObjects.some((o) => o.id === box.id),
            'удаление ящика доходит до рендера через сокет P2'
        );

        // P1 reconnects via sessionToken (same session and player.id) → world source returns to P1 without duplicates.
        net0.retryNow();
        stepFrames(40);
        assert.equal(net0.isReady(), true, 'P1 переподключился');
        assert.equal(net0.self?.id, self1Id, 'P1 вернулся в ТУ ЖЕ серверную сессию (тот же id, resume по токену)');
        assert.equal(scene.localHero.sprite.visible, true, 'модель P1 снова видна');
        assert.equal(scene.remoteSprites.has(self1Id), false, 'P1 не дублируется в remoteSprites после resume');
        assert.equal(scene.remoteSprites.has(net1.self!.id), false, 'P2 не дублируется в remoteSprites');

        // Backspace at the pause menu root → clean return to the lobby: extra sockets closed, tokens forgotten, re-entry clean.
        tapKeyFrame('ESC');
        assert.equal(scenePriv.pauseMenu.open, true, 'меню паузы открылось');
        keys.BACKSPACE.isDown = true;
        stepFrames(3);
        keys.BACKSPACE.isDown = false;
        stepFrames(3);

        assert.ok(scenePriv.lobbyMenu !== null, 'открылось стартовое лобби');
        assert.equal(e.extraSlots().length, 0, 'дополнительные слоты коопа удалены');
        assert.equal(net1.isReady(), false, 'сокет P2 закрыт при возврате в лобби');
        assert.equal(scene.localHero.sprite.visible, false, 'герой скрыт в лобби');
        const hellosBefore = hub.helloPayloads.length;
        stepFrames(10);
        assert.equal(hub.helloPayloads.length, hellosBefore, 'после возврата в лобби клиент сам не шлёт hello');

        tapKeyFrame('ENTER');
        tapKeyFrame('ENTER');
        stepFrames(30);
        assert.equal(e.scene.network.isReady(), true, 'после повторного входа из лобби клиент снова в игре');
        assert.equal(e.extraSlots().length, 0, 'вход одиночный — слотов 1+ нет');
        const lastHello = hub.helloPayloads.at(-1)!;
        assert.equal(
            'coopGroup' in lastHello,
            false,
            'у соло после выхода из кооп-лобби hello без coopGroup (обычный спавн)'
        );
    } finally {
        scenePriv.handleWorldEvents = origHWE;
        e.cleanup();
    }
});

test('UIScene: панель второго локального игрока (slot: 1) создаётся лениво, показывает оружие/статус, скрывается и отписывается', async () => {
    const { makeUiStubScene } = await import('./uiStubUtils.ts');
    const uiMod = await loadSrcModule<typeof import('../../../src/scenes/UIScene.ts')>('src/scenes/UIScene.ts');
    const h = makeUiStubScene(uiMod.UIScene);
    h.ui.create();
    const find = (name: string) => h.createdObjects.find((o) => o.name === name);
    assert.equal(find('weaponIcon2'), undefined, 'при одном игроке вторая панель не создаётся');
    assert.equal(h.gameEvents.listenerCount('hudPlayerStatus'), 1);

    h.gameEvents.emit('hudWeapon', { weaponId: 'rifle', iconFrame: 'rifle', ammo: 7, slot: 1 });
    h.gameEvents.emit('hudHealth', { hp: 42, slot: 1 });
    h.gameEvents.emit('hudGrenades', { grenadeAmmo: 1, slot: 1 });
    const icon2 = find('weaponIcon2');
    const ammo2 = find('ammoText2');
    const hp2 = find('healthBar2');
    assert.ok(icon2 && icon2.visible, 'панель второго игрока видна');
    assert.equal(ammo2?.text, '7 / ∞');
    assert.equal(hp2?.scaleX, 0.42);
    assert.equal(find('grenadeText2')?.text, '1');
    const icon1 = h.createdObjects.find((o) => o.name === 'weaponIcon');
    assert.equal(icon1, h.ui.weaponIcon, 'первая панель остаётся прежним объектом weaponIcon');

    h.gameEvents.emit('hudPlayerStatus', { slot: 1, text: 'Игрок 2: A — возрождение', visible: true });
    assert.equal(find('playerStatus2')?.visible, true);
    assert.equal(find('playerStatus2')?.text, 'Игрок 2: A — возрождение');

    h.gameEvents.emit('hudPlayerStatus', { slot: 1, text: '', visible: false });
    assert.equal(icon2.visible, false, 'панель второго игрока скрылась по visible:false');
    assert.equal(find('playerStatus2')?.visible, false);

    h.cleanup();
    assert.equal(h.gameEvents.listenerCount('hudPlayerStatus'), 0);
    assert.equal(h.gameEvents.listenerCount('hudWeapon'), 0);
});

test('parseClientCommand hello coopGroup: длина >= 20 и token-формат, без coopGroup JSON бит-в-бит прежний', () => {
    const bare = parseClientCommand({ v: 3, type: 'hello' });
    assert.ok(bare.ok);
    assert.equal(JSON.stringify(bare.command), '{"type":"hello"}');
    const withTok = parseClientCommand({ v: 3, type: 'hello', sessionToken: 'tok_1', unknownField: 5 });
    assert.ok(withTok.ok);
    assert.equal(JSON.stringify(withTok.command), '{"type":"hello","sessionToken":"tok_1"}');
    const groupId = 'coop-group-alpha-00000001';
    assert.ok(groupId.length >= 20);
    const withGroup = parseClientCommand({ v: 3, type: 'hello', coopGroup: groupId });
    assert.ok(withGroup.ok);
    assert.equal(JSON.stringify(withGroup.command), `{"type":"hello","coopGroup":"${groupId}"}`);
    const both = parseClientCommand({ v: 3, type: 'hello', sessionToken: 'tok_1', coopGroup: groupId });
    assert.ok(both.ok);
    for (const bad of [
        '',
        'x'.repeat(19),
        'grp-1',
        'a b',
        'a'.repeat(65),
        'группа12345678901234567890',
        42,
        null,
        true
    ]) {
        const r = parseClientCommand({ v: 3, type: 'hello', coopGroup: bad });
        assert.equal(r.ok, false, `coopGroup=${JSON.stringify(bad)} отклонён`);
        if (!r.ok) assert.equal(r.reason, 'invalid');
    }
});

function assertCoopCamInFrame(
    c: { x: number; y: number; zoom: number },
    pts: readonly { x: number; y: number }[]
): void {
    const hw = 1280 / c.zoom / 2;
    const hh = 720 / c.zoom / 2;
    for (const p of pts) {
        assert.ok(
            Math.abs(p.x - c.x) <= hw + 1e-6 && Math.abs(p.y - c.y) <= hh + 1e-6,
            `точка (${p.x},${p.y}) в кадре`
        );
    }
    assert.ok(c.x >= Math.min(hw, WORLD_SIZE / 2) - 1e-6 && c.x <= Math.max(WORLD_SIZE - hw, WORLD_SIZE / 2) + 1e-6);
    assert.ok(c.y >= Math.min(hh, WORLD_SIZE / 2) - 1e-6 && c.y <= Math.max(WORLD_SIZE - hh, WORLD_SIZE / 2) + 1e-6);
}

test('stepCoopCamera: отдаление применяется сразу (никого не теряем за краем), приближение плавное, точки всегда в кадре', () => {
    const closePts = [
        { x: 3000, y: 3000 },
        { x: 3200, y: 3000 }
    ];
    let cam = stepCoopCamera(null, closePts, 1280, 720, 0.5, WORLD_SIZE, 1 / 60);
    assert.equal(cam.zoom, 0.5);

    // Sudden 4200 px separation (like a teammate respawning across the map): zoom drops IMMEDIATELY to the target.
    const farPts = [
        { x: 800, y: 900 },
        { x: 5000, y: 5000 }
    ];
    const targetFar = computeCoopCameraView(farPts, 1280, 720, 0.5, WORLD_SIZE);
    cam = stepCoopCamera(cam, farPts, 1280, 720, 0.5, WORLD_SIZE, 1 / 60);
    assert.equal(cam.zoom, targetFar.zoom, 'отдаление без лага — в тот же кадр');

    assertCoopCamInFrame(cam, farPts);

    // One player moves quickly during smoothing: they never leave the screen on any frame.
    const moving = [{ x: 800, y: 900 }];
    for (let i = 0; i < 90; i++) {
        moving[0].x = 800 + i * 40; // 3600 px dash/sprint
        moving[0].y = 900 + i * 30;
        const pts = [moving[0], { x: 5400, y: 5200 }];
        cam = stepCoopCamera(cam, pts, 1280, 720, 0.5, WORLD_SIZE, 1 / 60);
        assertCoopCamInFrame(cam, pts);
    }

    // Players return close together: zoom-in is smooth, not a one-frame jump to baseZoom.
    const before = cam.zoom;
    cam = stepCoopCamera(cam, closePts, 1280, 720, 0.5, WORLD_SIZE, 1 / 60);
    assert.ok(cam.zoom > before && cam.zoom < 0.5, `приближение плавное (${before} → ${cam.zoom} < 0.5)`);
});

test('computeCoopViewBounds: широкий/портретный экран при сильном отзуме проходит валидатор, сервер хранит половины и не считает углы экрана невидимыми', async () => {
    const { isSpawnUnseenByPlayers } = await import('../../../server/mapGen.ts');
    const { computeClampedWorldViewRect } = await import('../../../shared/viewRadius.ts');
    const { PLAYER_RADIUS, MAX_VIEW_RADIUS } = await import('../../../shared/constants.ts');
    const w = new World({ seed: 42, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    const p = w.addPlayer('vp-player');
    const cases: Array<[string, { x: number; y: number }, number, number, { x: number; y: number }]> = [
        ['ультраширокий глубокий отзум', { x: 3072, y: 3072 }, 90000, 9000, { x: 180, y: 5900 }],
        ['портретный глубокий отзум', { x: 3072, y: 3072 }, 6000, 90000, { x: 5900, y: 180 }],
        ['диагональный разлёт, тело в углу мира', { x: 3072, y: 3072 }, 32000, 20000, { x: 150, y: 150 }],
        ['центр камеры у края арены', { x: 200, y: 6000 }, 16000, 12000, { x: 120, y: 6040 }]
    ];
    for (const [name, center, dispW, dispH, body] of cases) {
        const b = computeCoopViewBounds(center, dispW, dispH, body, WORLD_SIZE);
        assert.ok(
            b.viewHalfWidth <= MAX_VIEW_RADIUS && b.viewHalfHeight <= MAX_VIEW_RADIUS,
            `${name}: половины ≤ MAX_VIEW_RADIUS`
        );
        assert.ok(
            Math.hypot(b.viewHalfWidth, b.viewHalfHeight) <= b.viewRadius + 1e-6,
            `${name}: hypot(половин) ≤ viewRadius`
        );
        const packet = {
            v: 3,
            type: 'input',
            seq: 7,
            moveX: 1,
            moveY: 0,
            aimAngle: 0.3,
            running: true,
            trigger: true,
            dash: false,
            ...b
        };
        const parsed = parseClientCommand(packet);
        assert.ok(parsed.ok, `${name}: пакет input принимается parseClientCommand целиком`);
        assert.equal(parsed.ok && parsed.command.type === 'input', true);
        if (parsed.ok && parsed.command.type === 'input') {
            w.applyInput(p, parsed.command);
            assert.ok(
                p.viewHalfWidth !== null && p.viewHalfHeight !== null,
                `${name}: сервер НЕ сбросил половины в null`
            );
        }
        const rawHalfW = dispW / 2;
        const rawHalfH = dispH / 2;
        const left = Math.max(0, Math.min(WORLD_SIZE, center.x - rawHalfW));
        const right = Math.max(0, Math.min(WORLD_SIZE, center.x + rawHalfW));
        const top = Math.max(0, Math.min(WORLD_SIZE, center.y - rawHalfH));
        const bottom = Math.max(0, Math.min(WORLD_SIZE, center.y + rawHalfH));
        const viewer = {
            x: body.x,
            y: body.y,
            viewRadius: p.viewRadius,
            viewHalfWidth: p.viewHalfWidth,
            viewHalfHeight: p.viewHalfHeight
        };
        for (const cx of [left, right]) {
            for (const cy of [top, bottom]) {
                const unseen = isSpawnUnseenByPlayers([viewer], cx, cy, PLAYER_RADIUS, WORLD_SIZE);
                assert.equal(
                    unseen,
                    false,
                    `${name}: видимый угол (${cx},${cy}) НЕ считается сервером невидимым для спавна`
                );
            }
        }
        void computeClampedWorldViewRect;
    }
});

test('makeCoopGroupId: криптостойкий формат ≥20 символов, уникальность', () => {
    const a = makeCoopGroupId();
    const b = makeCoopGroupId();
    assert.equal(typeof a, 'string');
    assert.notEqual(a, b);
    assert.ok(a !== undefined && a.length >= 20 && /^[A-Za-z0-9_-]+$/.test(a));
});

test('chooseCoopSpawnNear: чистая точка рядом с напарником без пересечений с укрытиями/телами, 1 вызов rng, детерминизм, null при тесноте', async () => {
    const { chooseCoopSpawnNear, isSpawnAreaFree } = await import('../../../server/mapGen.ts');
    const { mulberry32 } = await import('../../../shared/rng.ts');
    const { PLAYER_RADIUS } = await import('../../../shared/constants.ts');
    const world = new World({ seed: 42, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    const obstacles = world.nonPlayerObstacleShapes();

    // Find a valid central point on a map with cover.
    let center = { x: 3072, y: 3072 };
    for (let x = 800; x < 5400; x += 256) {
        for (let y = 800; y < 5400; y += 256) {
            if (isSpawnAreaFree(x, y, 40, obstacles, 6144)) {
                center = { x, y };
                break;
            }
        }
        if (center.x !== 3072) break;
    }
    let calls = 0;
    const rng = mulberry32(99);
    const spot = chooseCoopSpawnNear(center, [center], obstacles, 6144, () => {
        calls += 1;
        return rng();
    });
    assert.ok(spot !== null, 'рядом с напарником найдена свободная точка');
    assert.equal(calls, 1, 'ровно 1 вызов rng');
    assert.ok(isSpawnAreaFree(spot!.x, spot!.y, PLAYER_RADIUS + 6, obstacles, 6144), 'точка не пересекает укрытия');
    assert.ok(Math.hypot(spot!.x - center.x, spot!.y - center.y) < 620, 'точка рядом с напарником (< 620 px)');
    assert.ok(
        Math.hypot(spot!.x - center.x, spot!.y - center.y) >= 2 * PLAYER_RADIUS + 12,
        'тела игроков не перекрываются'
    );

    const spotAgain = chooseCoopSpawnNear(center, [center], obstacles, 6144, mulberry32(99));
    assert.deepEqual(spot, spotAgain, 'одинаковый seed даёт одинаковую точку (детерминизм)');

    // A solid wall of player bodies around every ring returns null (caller falls back to normal chooseSpawn).
    const crowd: { x: number; y: number }[] = [];
    for (let dx = -700; dx <= 700; dx += 60) {
        for (let dy = -700; dy <= 700; dy += 60) crowd.push({ x: center.x + dx, y: center.y + dy });
    }
    assert.equal(chooseCoopSpawnNear(center, crowd, obstacles, 6144, mulberry32(1)), null);
});

test('GameServer.findCoopSpawn: окно 10 с от первой сессии, лимит 4 сессий, NPC-зомби в списке препятствий, offline grace в счётчике', async () => {
    const { GameServer } = await import('../../../server/GameServer.ts');
    const { ZOMBIE_RADIUS, PLAYER_RADIUS, COOP_GROUP_MAX_MEMBERS, COOP_GROUP_JOIN_WINDOW_MS } =
        await import('../../../shared/constants.ts');
    const world = new World({ seed: 42, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    for (const id of Array.from(world.worldObjects.keys())) world.removeWorldObjectNow(id);
    world.respawning.clear();

    const sessionsByToken = new Map<string, FakeCoopSession>();
    const serverStub = { sessionsByToken, simulationTimeMs: 1000, world };
    const findCoopSpawn = (
        GameServer.prototype as unknown as {
            findCoopSpawn(this: unknown, g: string): { x: number; y: number } | null;
        }
    ).findCoopSpawn.bind(serverStub);

    const { default: Matter } = await import('matter-js');
    const buddy = world.addPlayer('buddy');
    Matter.Body.setPosition(buddy.body, { x: 3000, y: 3000 });
    sessionsByToken.set('t1', makeFakeCoopSession(buddy, 1000));

    const spot1 = findCoopSpawn('g-test');
    assert.ok(spot1 !== null && Math.hypot(spot1.x - 3000, spot1.y - 3000) < 650, 'первый напарник спавнится рядом');

    // Set buddy coordinates correctly in Matter via body.position (circle colliders use body.position):
    // Verify that a zombie body near buddy excludes its own position: add a zombie at the center of the best candidate point.
    const zombiePos = { x: spot1.x, y: spot1.y };
    world.zombies.push({
        id: 'z-npc-test',
        inWorld: true,
        body: { position: zombiePos }
    } as unknown as (typeof world.zombies)[number]);
    const spotWithNpc = findCoopSpawn('g-test');
    assert.ok(spotWithNpc !== null, 'рядом есть другие свободные точки кроме позиции зомби');
    assert.ok(
        Math.hypot(spotWithNpc.x - zombiePos.x, spotWithNpc.y - zombiePos.y) >= ZOMBIE_RADIUS + PLAYER_RADIUS + 4,
        `точка спавна не пересекается с телом зомби (d=${Math.hypot(spotWithNpc.x - zombiePos.x, spotWithNpc.y - zombiePos.y).toFixed(1)})`
    );

    // Offline group sessions in grace count toward the group size limit.
    for (let i = 2; i <= COOP_GROUP_MAX_MEMBERS; i++) {
        const p = world.addPlayer(`m${i}`);
        p.connected = i % 2 === 0; // half are offline in grace but still occupy group slots
        sessionsByToken.set(`t${i}`, makeFakeCoopSession(p, 1000 + i, !p.connected));
    }
    assert.equal(
        findCoopSpawn('g-test'),
        null,
        'при лимите 4 сессий в группе (включая grace) близкий спавн не выдаётся'
    );

    // Free a slot (remove t4), but advance simulationTimeMs beyond the 10 s window: nearby spawn remains unavailable.
    sessionsByToken.delete('t4');
    serverStub.simulationTimeMs = 1000 + COOP_GROUP_JOIN_WINDOW_MS + 1;
    assert.equal(findCoopSpawn('g-test'), null, 'после окна 10 с от первой сессии близкий спавн не выдаётся');

    // Within the window with a free group slot, a nearby spawn is available again.
    serverStub.simulationTimeMs = 1000 + COOP_GROUP_JOIN_WINDOW_MS - 100;
    assert.notEqual(findCoopSpawn('g-test'), null, 'внутри окна 10 с при <4 сессиях близкий спавн работает');
});

type FakeCoopSession = {
    player: ServerPlayer;
    socket: unknown;
    expiresAtMs: number;
    coopGroup?: string;
    coopGroupSinceMs?: number;
};

function makeFakeCoopSession(p: ServerPlayer, since: number, offline = false): FakeCoopSession {
    return {
        player: p,
        socket: offline ? null : { readyState: 1 },
        expiresAtMs: offline ? 999_999 : Number.POSITIVE_INFINITY,
        coopGroup: 'g-test',
        coopGroupSinceMs: since
    };
}

test('Кооп P2-полировка: метки строго над головой при отзуме, подсказка станка живому (не мёртвому), звуки не с трупа P1', async () => {
    const { default: Matter } = await import('matter-js');
    const hub = new CoopHub();
    const world = hub.world;
    const e = makeCoopScene(hub);
    const { scene, stepFrames, tapKeyFrame, tapPadButton } = e;
    const heardListeners: Array<{ x: number; y: number }> = [];
    (scene as unknown as { music: unknown }).music = {
        handleSnapshot: (_m: unknown, pos: { x: number; y: number }) => {
            heardListeners.push({ x: pos.x, y: pos.y });
        },
        update: () => {},
        destroy: () => {}
    };
    type LabelMock = { visible: boolean; y: number; scaleX: number };
    const priv = scene as unknown as {
        pushBenchPrompt(forceHidden?: boolean): void;
        lobbyMenu: LobbyMenuTrackerType | null;
        extraLocalSlots: Array<
            | {
                  hero: { sprite: { y: number; displayHeight: number; originY: number } } | null;
              }
            | undefined
        >;
        lastActionKey: string;
        coopCam: { x: number; y: number } | null;
        localLabels: LabelMock[];
        worldNetwork(): { isReady(): boolean };
    };
    const callBenchPrompt = (): { text: string; visible: boolean } => {
        priv.lastActionKey = '__force__';
        priv.pushBenchPrompt(false);
        return e.actions.at(-1) as { text: string; visible: boolean };
    };

    try {
        priv.lobbyMenu = new LobbyMenuTracker();
        scene.localHero.setVisible(false);
        stepFrames(6);
        tapKeyFrame('ENTER');
        tapPadButton(0);
        tapPadButton(0);
        stepFrames(30);
        const net1 = e.extraSlots()[0].network;
        assert.ok(scene.network.self && net1.self, 'оба игрока в мире');

        // Bench in a clear spot, P1 closer on the left (145 px), P2 farther on the right (175 px), both within 200 and outside the collider.
        world.spawnObject('weaponBench', 3000, 3000, 0);
        Matter.Body.setPosition(world.players.get(scene.network.self.id)!.body, { x: 3000 - 145, y: 3000 });
        Matter.Body.setPosition(world.players.get(net1.self.id)!.body, { x: 3000 + 175, y: 3000 });
        stepFrames(30);
        assert.equal(callBenchPrompt().visible, true, 'у живого ближайшего P1 подсказка станка видна');
        assert.equal(callBenchPrompt().text, '[E / X] Улучшить', 'у P1 обычная подсказка без префикса Игрок 2');

        // Labels at base zoom: label bottom is 6 CSS px above the sprite’s top edge.
        const assertLabelsAboveHeads = (stage: string): void => {
            const sprites = [
                scene.localHero.sprite,
                priv.extraLocalSlots[0]?.hero?.sprite as { y: number; displayHeight: number; originY: number }
            ];
            for (let i = 0; i < 2; i++) {
                const l = priv.localLabels[i];
                const sp = sprites[i];
                const topWorld = sp.y - sp.displayHeight * sp.originY;
                const cssGap = (topWorld - l.y) * (1 / (l.scaleX * 1.5));
                assert.ok(
                    Math.abs(cssGap - 6) < 1e-6,
                    `${stage}: метка P${i + 1} ровно на 6 CSS px над головой (факт ${cssGap.toFixed(2)})`
                );
            }
        };
        assertLabelsAboveHeads('базовый зум');

        // With P1 alive, the audio listener is at P1’s position.
        stepFrames(4);
        const v1 = scene.localHero.predictor.visual();
        const hvAlive = heardListeners.at(-1)!;
        assert.ok(Math.hypot(hvAlive.x - v1.x, hvAlive.y - v1.y) < 1, 'при живом P1 звуки слышны от позиции P1');

        // Separate players far apart: camera zooms out (< 0.3), but labels stay above heads rather than 29 px higher.
        Matter.Body.setPosition(world.players.get(scene.network.self!.id)!.body, { x: 800, y: 3000 });
        Matter.Body.setPosition(world.players.get(net1.self!.id)!.body, { x: 5300, y: 3000 });
        stepFrames(15);
        assert.ok(e.cam.zoomX < 0.3, `камера отзумилась при разлёте 4500 px (zoom=${e.cam.zoomX.toFixed(3)})`);
        assertLabelsAboveHeads('сильный отзум');

        // Return both to the bench and kill nearest P1: prompt must go to living P2 and sounds must use the camera center.
        Matter.Body.setPosition(world.players.get(scene.network.self!.id)!.body, { x: 3000 - 145, y: 3000 });
        Matter.Body.setPosition(world.players.get(net1.self!.id)!.body, { x: 3000 + 175, y: 3000 });
        stepFrames(30);
        assert.equal(callBenchPrompt().text, '[E / X] Улучшить', 'оба снова живы у станка, подсказка у ближайшего P1');

        world.damagePlayer(world.players.get(scene.network.self!.id)!, 999, e.nowMs());
        stepFrames(15);
        assert.equal(scene.network.self?.isDead, true, 'P1 мёртв');
        assert.equal(net1.self?.isDead, false, 'P2 жив');
        assert.ok(scene.network.isReady(), 'сокет P1 остаётся подключённым и источником мира');
        const pr = callBenchPrompt();
        assert.equal(pr.visible, true, 'мёртвый ближайший P1 НЕ скрывает подсказку станка живому P2');
        assert.equal(pr.text, 'Игрок 2: [E / X] Улучшить', 'подсказка адресована живому P2');

        assert.ok(priv.coopCam !== null, 'coopCam существует');
        const hvDead = heardListeners.at(-1)!;
        assert.ok(
            Math.hypot(hvDead.x - priv.coopCam!.x, hvDead.y - priv.coopCam!.y) < 1e-6,
            'при мёртвом P1 слушатель общих звуков — центр общей камеры (где живой P2), а не труп P1'
        );
    } finally {
        e.cleanup();
    }
});

test('chooseCoopRespawnSafeNear: рядом с напарником (не другая часть поля), не в толпе зомби, не на линии огня босса/стрелков, null при тотальной толпе', async () => {
    const { chooseCoopRespawnSafeNear } = await import('../../../server/mapGen.ts');
    const { isSegmentBlocked } = await import('../../../server/bossAi.ts');
    const { isSpawnAreaFree } = await import('../../../server/mapGen.ts');
    const {
        BOSS_FIRE_RANGE,
        BULLET_RADIUS,
        COOP_RESPAWN_MIN_ZOMBIE_DIST,
        COOP_RESPAWN_MAX_NEARBY_ZOMBIES,
        COOP_RESPAWN_SHOOTER_RANGE,
        COOP_RESPAWN_ZOMBIE_CROWD_RADIUS,
        PLAYER_RADIUS
    } = await import('../../../shared/constants.ts');
    const { mulberry32 } = await import('../../../shared/rng.ts');
    const { makeBoxShape } = await import('../../../shared/geometry.ts');

    const center = { x: 3000, y: 3000 };

    // 1) Open field: point within 1000 px of teammate, outside cover, 1 rng call, deterministic.
    const wall = makeBoxShape('wall-test', 3000, 3120, 80, 20);
    let rngCalls = 0;
    const rng = mulberry32(42);
    const spotClean = chooseCoopRespawnSafeNear(
        [center],
        [center],
        [wall],
        { zombies: [], boss: null, shooters: [] },
        WORLD_SIZE,
        () => {
            rngCalls += 1;
            return rng();
        }
    );
    assert.ok(spotClean !== null, 'в чистом месте точка рядом с напарником найдена');
    assert.equal(rngCalls, 1, 'chooseCoopRespawnSafeNear делает ровно 1 вызов rng');
    assert.ok(
        Math.hypot(spotClean!.x - center.x, spotClean!.y - center.y) <= 1010,
        'не другая часть карты (<= ~1000 px от напарника)'
    );
    assert.equal(
        isSpawnAreaFree(spotClean!.x, spotClean!.y, PLAYER_RADIUS + 6, [wall], WORLD_SIZE),
        true,
        'не внутри укрытия'
    );

    // 2) Avoid zombie crowd: compact crowd to the east; selected point is outside the crowd and within 1100 px of teammate.
    const zombiesEast = Array.from({ length: 12 }, (_, i) => ({
        x: 4150 + (i % 4) * 40,
        y: 3000 + (Math.floor(i / 4) - 1) * 45
    }));
    const spotAwayFromZombies = chooseCoopRespawnSafeNear(
        [center],
        [center],
        [],
        { zombies: zombiesEast, boss: null, shooters: [] },
        WORLD_SIZE,
        mulberry32(7)
    );
    assert.ok(spotAwayFromZombies !== null, 'безопасная точка подальше от зомби найдена');
    const minZD = Math.min(
        ...zombiesEast.map((z) => Math.hypot(z.x - spotAwayFromZombies!.x, z.y - spotAwayFromZombies!.y))
    );
    const crowd = zombiesEast.filter(
        (z) => Math.hypot(z.x - spotAwayFromZombies!.x, z.y - spotAwayFromZombies!.y) < COOP_RESPAWN_ZOMBIE_CROWD_RADIUS
    ).length;
    assert.ok(
        minZD >= COOP_RESPAWN_MIN_ZOMBIE_DIST,
        `не у зомби (minDist=${minZD.toFixed(1)} >= ${COOP_RESPAWN_MIN_ZOMBIE_DIST})`
    );
    assert.ok(crowd <= COOP_RESPAWN_MAX_NEARBY_ZOMBIES, `не в толпе зомби (crowd=${crowd})`);
    assert.ok(
        Math.hypot(spotAwayFromZombies!.x - center.x, spotAwayFromZombies!.y - center.y) <= 1100,
        'остаётся рядом с напарником'
    );

    // 3) Avoid boss line of fire: boss 600 px east, no cover; point must be outside boss firing range.
    const bossPos = { x: 3600, y: 3000 };
    const spotVsBoss = chooseCoopRespawnSafeNear(
        [center],
        [center],
        [],
        { zombies: [], boss: bossPos, shooters: [] },
        WORLD_SIZE,
        mulberry32(3)
    );
    assert.ok(spotVsBoss !== null, 'точка вне линии огня босса найдена');
    const dBoss = Math.hypot(spotVsBoss!.x - bossPos.x, spotVsBoss!.y - bossPos.y);
    assert.ok(dBoss > BOSS_FIRE_RANGE, `не на линии огня босса (dist=${dBoss.toFixed(1)} > ${BOSS_FIRE_RANGE})`);
    // Non-vacuity check: the eastern ring point nearest the teammate would be in the boss’s line of fire.
    assert.ok(
        Math.hypot(center.x + 180 - bossPos.x, center.y - bossPos.y) < BOSS_FIRE_RANGE,
        'без проверки близкий восток попадал бы под огонь босса'
    );

    // 3b) Boss nearby, but a bunker shields some points: chosen point is either behind cover or outside firing range.
    const cover = makeBoxShape('bunker-cover', 3350, 3000, 120, 1600);
    const spotBehindCover = chooseCoopRespawnSafeNear(
        [center],
        [center],
        [cover],
        { zombies: [], boss: bossPos, shooters: [] },
        WORLD_SIZE,
        mulberry32(5)
    );
    assert.ok(spotBehindCover !== null, 'точка с учётом укрытия от босса найдена');
    const dBoss2 = Math.hypot(spotBehindCover!.x - bossPos.x, spotBehindCover!.y - bossPos.y);
    assert.ok(
        dBoss2 > BOSS_FIRE_RANGE ||
            isSegmentBlocked(bossPos.x, bossPos.y, spotBehindCover!.x, spotBehindCover!.y, [cover], BULLET_RADIUS),
        'точка не простреливается боссом (укрытие или вне дальности)'
    );

    // 4) Avoid another shooter’s line of fire: shooter 900 px west aims directly east at teammate (angle = 0).
    const shooter = { x: 2100, y: 3000, angle: 0 };
    const spotVsShooter = chooseCoopRespawnSafeNear(
        [center],
        [center],
        [],
        { zombies: [], boss: null, shooters: [shooter] },
        WORLD_SIZE,
        mulberry32(9)
    );
    assert.ok(spotVsShooter !== null, 'точка вне линии огня стрелка найдена');
    const angToSpot = Math.atan2(spotVsShooter!.y - shooter.y, spotVsShooter!.x - shooter.x);
    let diff = Math.abs(angToSpot - shooter.angle);
    if (diff > Math.PI) diff = Math.PI * 2 - diff;
    const distToShooter = Math.hypot(spotVsShooter!.x - shooter.x, spotVsShooter!.y - shooter.y);
    assert.ok(
        !(diff <= 0.35 && distToShooter <= COOP_RESPAWN_SHOOTER_RANGE),
        `не на линии огня чужого стрелка (angle diff=${diff.toFixed(3)} рад, точка ${JSON.stringify(spotVsShooter)})`
    );
    assert.ok(
        Math.hypot(center.x - 180 - shooter.x, center.y - shooter.y) < COOP_RESPAWN_SHOOTER_RANGE,
        'без фильтра ближняя точка перед стволом попадала бы в линию огня'
    );

    // 5) Completely surrounded by a dense crowd: returns null instead of spawning in zombies (caller uses normal chooseSpawn).
    const denseZombies: { x: number; y: number }[] = [];
    for (let x = center.x - 1300; x <= center.x + 1300; x += 120) {
        for (let y = center.y - 1300; y <= center.y + 1300; y += 120) denseZombies.push({ x, y });
    }
    const none = chooseCoopRespawnSafeNear(
        [center],
        [center],
        [],
        { zombies: denseZombies, boss: null, shooters: [] },
        WORLD_SIZE,
        mulberry32(11)
    );
    assert.equal(none, null, 'при тотальном окружении зомби возвращает null вместо спавна в толпе');
});

test('World.respawnPlayer в кооп-группе: рядом с живым напарником и вне толпы зомби; без живого напарника/сверх лимита 4 — обычный chooseSpawn', async () => {
    const { COOP_GROUP_MAX_MEMBERS, PLAYER_RADIUS } = await import('../../../shared/constants.ts');
    const { isSpawnAreaFree } = await import('../../../server/mapGen.ts');
    const { default: Matter } = await import('matter-js');
    const group = 'coop-respawn-test-grp-0001';

    const world = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 12 });
    const a = world.addPlayer('buddy-a', { x: 3000, y: 3000 });
    const b = world.addPlayer('dead-b', { x: 3100, y: 3000 });
    a.coopGroup = group;
    b.coopGroup = group;
    // Advance time until the initial zombie group appears (viewRadius wait gate), then position them manually.
    let now = world.lastNowMs;
    for (let i = 0; i < 110; i++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
    }
    const liveZombies = world.zombies.filter((z) => z.inWorld);
    assert.equal(liveZombies.length, 12, '12 живых зомби в мире для проверки безопасного респавна');

    // Teammate a is at (3000, 3000), with a zombie crowd east of them (x ≈ 3600..3750).
    Matter.Body.setPosition(a.body, { x: 3000, y: 3000 });
    liveZombies.forEach((z, i) => {
        Matter.Body.setPosition(z.body, { x: 3650 + (i % 4) * 30, y: 2940 + Math.floor(i / 4) * 45 });
    });
    b.isDead = true;
    const privWorld = world.playerLife;
    privWorld.respawnPlayer(b, now);

    assert.equal(b.isDead, false, 'b возродился');
    assert.equal(b.hp, 100, 'полное HP после возрождения');
    assert.equal(b.inWorld, true, 'тело вернулось в физический мир');
    const dAB = Math.hypot(b.body.position.x - 3000, b.body.position.y - 3000);
    assert.ok(
        dAB >= 100 && dAB <= 1100,
        `b возродился рядом с напарником, а не на другой части поля (dist=${dAB.toFixed(1)})`
    );
    const minZ = Math.min(
        ...liveZombies.map((z) =>
            Math.hypot(z.body.position.x - b.body.position.x, z.body.position.y - b.body.position.y)
        )
    );
    assert.ok(minZ >= 650, `b НЕ возродился в толпе зомби (minZombieDist=${minZ.toFixed(1)} >= 650)`);
    assert.equal(
        isSpawnAreaFree(
            b.body.position.x,
            b.body.position.y,
            PLAYER_RADIUS,
            world.nonPlayerObstacleShapes(),
            world.worldSize
        ),
        true,
        'место респавна свободно от укрытий'
    );

    // Without a living connected teammate (teammate also died), normal spawn succeeds and isDead resets.
    a.isDead = true;
    world.setConnected(a, true);
    const seqBefore = b.teleportSeq;
    privWorld.respawnPlayer(b, now + 100);
    assert.equal(b.isDead, false, 'респавн без живого напарника работает (fallback на штатный chooseSpawn)');
    assert.ok(b.teleportSeq > seqBefore, 'teleportSeq растёт');

    // Group limit: 5 members with one coopGroup; the fifth gets no nearby respawn (protection against group inflation).
    const world2 = new World({ seed: 12, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    const members = Array.from({ length: COOP_GROUP_MAX_MEMBERS + 1 }, (_, i) => {
        const p = world2.addPlayer(`m${i}`, { x: 3000 + i * 40, y: 3000 });
        p.coopGroup = group;
        return p;
    });
    const victim = members[1]!;
    victim.isDead = true;
    world2.playerLife.respawnPlayer(victim, 1000);
    const nearestBuddy = Math.min(
        ...members
            .filter((m) => m !== victim)
            .map((m) =>
                Math.hypot(m.body.position.x - victim.body.position.x, m.body.position.y - victim.body.position.y)
            )
    );
    assert.ok(
        nearestBuddy > 1200,
        `при переполнении группы (> ${COOP_GROUP_MAX_MEMBERS}) близкий респавн не применяется (minBuddyDist=${nearestBuddy.toFixed(0)})`
    );

    // A different coopGroup is not a teammate: a living outsider at the same point does not attract respawn.
    const world3 = new World({ seed: 13, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    const g1 = world3.addPlayer('g1', { x: 3000, y: 3000 });
    g1.coopGroup = 'group-one-000000000001';
    const g2 = world3.addPlayer('g2', { x: 3050, y: 3000 });
    g2.coopGroup = 'group-two-000000000002';
    g2.isDead = true;
    world3.playerLife.respawnPlayer(g2, 1000);
    assert.ok(
        Math.hypot(g2.body.position.x - g1.body.position.x, g2.body.position.y - g1.body.position.y) > 1200,
        'член другой группы не используется как точка возрождения'
    );
});

test('Клиент коопа: на месте гибели P2 не остаётся ни тела, ни метки; после респавна P2 встаёт рядом с живым P1 с видимой меткой', () => {
    const hub = new CoopHub();
    const world = hub.world;
    const e = makeCoopScene(hub);
    const { scene, stepFrames, tapKeyFrame, tapPadButton } = e;
    const labels = () => (scene as unknown as { localLabels: Array<{ visible: boolean }> }).localLabels;

    try {
        (scene as unknown as { lobbyMenu: LobbyMenuTrackerType | null }).lobbyMenu = new LobbyMenuTracker();
        scene.localHero.setVisible(false);
        stepFrames(6);
        tapKeyFrame('ENTER');
        tapPadButton(0);
        tapPadButton(0);
        stepFrames(30);

        const net0 = scene.network;
        const net1 = e.extraSlots()[0].network;
        const hero2 = e.extraSlots()[0].hero as unknown as { sprite: { visible: boolean } };
        assert.ok(
            net0.self && net1.self && labels()[0].visible && labels()[1].visible,
            'до смерти оба живы, тела и метки видны'
        );

        const srvP2 = world.players.get(net1.self.id)!;
        world.damagePlayer(srvP2, 999, e.nowMs());
        stepFrames(12);
        assert.equal(net1.self?.isDead, true, 'P2 подтверждённо мёртв');
        assert.equal(hero2.sprite.visible, false, 'на месте гибели не рисуется тело мёртвого P2');
        assert.equal(labels()[1]?.visible, false, 'над местом гибели не висит метка P2');
        assert.equal(labels()[0]?.visible, true, 'метка живого P1 остаётся видна');

        stepFrames(130);
        tapPadButton(0); // A respawns P2
        stepFrames(25);
        assert.equal(net1.self?.isDead, false, 'P2 возродился по A');
        assert.ok(net0.self && net1.self);
        const respawnDist = Math.hypot(net1.self!.x - net0.self!.x, net1.self!.y - net0.self!.y);
        assert.ok(respawnDist < 1100, `P2 возродился рядом с напарником P1 (dist=${respawnDist.toFixed(1)} < 1100 px)`);
        assert.equal(hero2.sprite.visible, true, 'после возрождения модель P2 снова видна');
        assert.equal(labels()[1]?.visible, true, 'метка живого P2 снова видна');
    } finally {
        e.cleanup();
    }
});
