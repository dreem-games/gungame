import assert from 'node:assert/strict';
import test from 'node:test';

import {
    DEFAULT_VIEW_RADIUS,
    INTERP_DELAY_MS,
    MAX_FRAME_MS,
    MAX_VIEW_RADIUS,
    MIN_VIEW_RADIUS,
    type CheatId
} from '../../../shared/constants.ts';
import type { ObjectState, PlayerState, SelfState, SnapshotMessage } from '../../../shared/protocol.ts';
import { createMemoryStorage, TOKEN_STORAGE_KEY } from '../../../shared/sessionEnv.ts';
import type { TokenStorage } from '../../../shared/sessionEnv.ts';
import type { WeaponId } from '../../../shared/weapons.ts';
import type { WebSocketLike } from '../../../src/core/NetworkManager.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const netModule =
    await loadSrcModule<typeof import('../../../src/core/NetworkManager.ts')>('src/core/NetworkManager.ts');
const { NetworkManager, SERVER_FULL_RETRY_MS, MANUAL_RETRY_MIN_INTERVAL_MS } = netModule;

class FakeWebSocket implements WebSocketLike {
    readyState = 0;
    onopen: ((ev?: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
    onerror: ((ev?: unknown) => void) | null = null;

    readonly url: string;
    readonly sent: string[] = [];
    readonly closeCalls: Array<{ code?: number; reason?: string }> = [];

    constructor(url: string) {
        this.url = url;
    }

    open(): void {
        if (this.readyState !== 0) return;
        this.readyState = 1;
        this.onopen?.({ type: 'open' });
    }

    send(data: string): void {
        if (this.readyState !== 1) throw new Error('FakeWebSocket.send on non-OPEN socket');
        this.sent.push(data);
    }

    close(code?: number, reason?: string): void {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.closeCalls.push({ code, reason });
        this.onclose?.({ code: code ?? 1000, reason });
    }

    serverClose(code: number, reason = ''): void {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.onclose?.({ code, reason });
    }

    receive(payload: unknown): void {
        const data = typeof payload === 'string' ? payload : JSON.stringify(payload);
        this.onmessage?.({ data });
    }

    lastSentJson(): Record<string, unknown> {
        assert.ok(this.sent.length > 0, 'ожидалось хотя бы одно отправленное сообщение');
        return JSON.parse(this.sent[this.sent.length - 1]) as Record<string, unknown>;
    }
}

type TimerTask = { dueMs: number; seq: number; cb: () => void };

class FakeTimers {
    nowMs = 0;
    private nextId = 1;
    private tasks = new Map<number, TimerTask>();

    setTimer = (cb: () => void, ms: number): unknown => {
        const id = this.nextId++;
        this.tasks.set(id, { dueMs: this.nowMs + Math.max(0, ms), seq: id, cb });
        return id;
    };

    clearTimer = (handle: unknown): void => {
        this.tasks.delete(handle as number);
    };

    pendingCount(): number {
        return this.tasks.size;
    }

    advance(ms: number): void {
        const target = this.nowMs + ms;
        for (;;) {
            let bestId: number | null = null;
            let best: TimerTask | null = null;
            for (const [id, task] of this.tasks) {
                if (task.dueMs > target + 1e-9) continue;
                if (
                    !best ||
                    task.dueMs < best.dueMs - 1e-9 ||
                    (Math.abs(task.dueMs - best.dueMs) <= 1e-9 && task.seq < best.seq)
                ) {
                    best = task;
                    bestId = id;
                }
            }
            if (!best || bestId === null) break;
            this.tasks.delete(bestId);
            if (best.dueMs > this.nowMs) this.nowMs = best.dueMs;
            best.cb();
        }
        if (target > this.nowMs) this.nowMs = target;
    }
}

function makeSelf(id = 'p1', patch: Partial<SelfState> = {}): SelfState {
    return {
        id,
        x: 100,
        y: 200,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead: false,
        teleportSeq: 0,
        stamina: 100,
        weaponId: 'rifle',
        ammo: 5,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2,
        ...patch
    };
}

function makeRemote(id: string, x: number, patch: Partial<PlayerState> = {}): PlayerState {
    return {
        id,
        x,
        y: 0,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead: false,
        teleportSeq: 0,
        ...patch
    };
}

function selfHp(m: { self: SelfState | null }): number | undefined {
    return m.self?.hp;
}

function selfId(m: { self: SelfState | null }): string | undefined {
    return m.self?.id;
}

function makeObject(id: string, x = 50): ObjectState {
    return { id, type: 'box', x, y: 10, vx: 0, vy: 0, rotation: 0 };
}

function makeSnapshot(patch: Partial<SnapshotMessage> = {}): SnapshotMessage {
    return {
        v: 3,
        type: 'snapshot',
        baseline: true,
        tick: 1,
        serverTimeMs: 1000,
        self: makeSelf(),
        players: [],
        objects: [],
        removedPlayers: [],
        removedObjects: [],
        events: [],
        ...patch
    };
}

function setupNetwork(options: { storage?: TokenStorage; viewRadius?: number; autoConnect?: boolean } = {}) {
    const timers = new FakeTimers();
    const storage = options.storage ?? createMemoryStorage();
    const sockets: FakeWebSocket[] = [];
    const createdUrls: string[] = [];
    const nm = new NetworkManager({
        url: 'ws://127.0.0.1:8080/ws',
        storage,
        now: () => timers.nowMs,
        setTimer: timers.setTimer,
        clearTimer: timers.clearTimer,
        viewRadius: options.viewRadius,
        autoConnect: options.autoConnect,
        wsFactory: (url: string) => {
            createdUrls.push(url);
            const s = new FakeWebSocket(url);
            sockets.push(s);
            return s;
        }
    });
    return { nm, timers, storage, sockets, createdUrls };
}

function welcomeAndReady(sockets: FakeWebSocket[], index = 0, id = 'p1', token = 'tok1'): FakeWebSocket {
    const s = sockets[index];
    assert.ok(s !== undefined, `нет сокета #${index}`);
    s.open();
    s.receive({ v: 3, type: 'welcome', id, sessionToken: token });
    return s;
}

test('NetworkManager: старт в connecting, isReady=false до welcome, команды не шлются до welcome', () => {
    const { nm, sockets, createdUrls, timers } = setupNetwork();
    assert.equal(nm.connectionState, 'connecting');
    assert.equal(nm.isReady(), false);
    assert.equal(sockets.length, 1);

    const s = sockets[0];
    s.open();
    assert.equal(sentCountOfType(s, 'hello'), 1);
    assert.equal(s.lastSentJson().v, 3);
    assert.equal(s.lastSentJson().type, 'hello');
    assert.equal('sessionToken' in s.lastSentJson(), false);
    assert.equal(nm.isReady(), false);

    const input = { moveX: 1, moveY: 0, aimAngle: 0, running: true, trigger: true, dash: false };
    assert.equal(nm.sendInput(input), false);
    assert.equal(nm.sendReload(), false);
    assert.equal(nm.sendSwitchWeapon('rifle'), false);
    assert.equal(nm.sendRespawn(), false);
    assert.equal(nm.sendGrenadeStart(), false);
    assert.equal(nm.sendGrenadeEnd(), false);
    assert.equal(s.sent.length, 1, 'до welcome отправлен только hello');

    // A snapshot before welcome is also ignored.
    s.receive(makeSnapshot());
    assert.equal(nm.self, null);
    assert.equal(nm.droppedMessages, 1);

    welcomeAndReady(sockets, 0);
    // A second consecutive welcome on this socket is ignored (welcomeAndReady above did not reopen the already-open socket).
    assert.equal(nm.connectionState, 'ready');
    assert.equal(nm.isReady(), true);
    assert.equal(nm.playerId, 'p1');
    assert.equal(nm.sessionToken, 'tok1');
    assert.equal(s.lastSentJson().type, 'hello');

    assert.equal(nm.sendInput(input), true);
    assert.equal(nm.sendReload(), true);
    assert.equal(nm.sendSwitchWeapon('shotgun'), true);
    assert.equal(nm.sendSwitchWeapon('laser' as WeaponId), false);
    assert.equal(nm.sendRespawn(), true);
    assert.equal(nm.sendGrenadeStart(), true);
    assert.equal(nm.sendGrenadeEnd(), true);
    assert.equal(sentCountOfType(s, 'grenadeStart'), 1);
    assert.equal(sentCountOfType(s, 'grenadeEnd'), 1);
    assert.deepEqual(s.lastSentJson(), { v: 3, type: 'grenadeEnd' });
    assert.equal(timers.pendingCount(), 0);

    for (const url of createdUrls) {
        assert.equal(url.includes('?'), false, 'sessionToken/параметры не должны быть в URL');
        assert.equal(url.includes('tok1'), false);
        assert.ok(url.endsWith('/ws'));
    }
    nm.destroy();
});

function sentCountOfType(s: FakeWebSocket, type: string): number {
    return s.sent.filter((text) => (JSON.parse(text) as { type?: string }).type === type).length;
}

test('NetworkManager: sessionToken из хранилища идёт в теле hello, а не в URL; welcome сохраняет токен', () => {
    const storage = createMemoryStorage();
    storage.setItem(TOKEN_STORAGE_KEY, 'saved-tok');
    const { nm, sockets, createdUrls } = setupNetwork({ storage });

    assert.equal(nm.sessionToken, 'saved-tok');
    const s = sockets[0];
    s.open();
    const hello = s.lastSentJson();
    assert.equal(hello.type, 'hello');
    assert.equal(hello.sessionToken, 'saved-tok');
    for (const url of createdUrls) {
        assert.equal(url.includes('saved-tok'), false);
        assert.equal(url.includes('?'), false);
    }

    s.receive({ v: 3, type: 'welcome', id: 'p7', sessionToken: 'rotated-token' });
    assert.equal(nm.playerId, 'p7');
    assert.equal(storage.getItem(TOKEN_STORAGE_KEY), 'rotated-token');

    // A repeated welcome on the same socket is ignored.
    s.receive({ v: 3, type: 'welcome', id: 'other-id', sessionToken: 'other-token' });
    assert.equal(nm.playerId, 'p7');
    assert.equal(nm.sessionToken, 'rotated-token');
    assert.equal(nm.welcomeCount, 1);
    assert.equal(nm.connectionState, 'ready');

    // Binary Uint8Array JSON is also read.
    const bytes = new TextEncoder().encode(JSON.stringify(makeSnapshot({ tick: 42 })));
    s.onmessage?.({ data: bytes });
    assert.equal(selfId(nm), undefined); // self.id 'p1' !== playerId 'p7' -> discarded
    s.receive(makeSnapshot({ self: makeSelf('p7'), tick: 43 }));
    assert.equal(selfId(nm), 'p7');
    nm.destroy();
});

test('NetworkManager: snapshot чужого self.id и players:[null] дропаются, single writer HP только из self', () => {
    const { nm, sockets } = setupNetwork();
    const s = welcomeAndReady(sockets);
    let callbackCount = 0;
    nm.onSnapshot = () => {
        callbackCount++;
    };

    s.receive(makeSnapshot({ self: makeSelf('other'), objects: [makeObject('o-bad')] }));
    assert.equal(nm.self, null);
    assert.equal(nm.objects.size, 0);
    assert.equal(callbackCount, 0);
    assert.equal(nm.droppedMessages, 1);

    const droppedBefore = nm.droppedMessages;
    s.receive(validJsonWithNullPlayer());
    assert.equal(nm.droppedMessages, droppedBefore + 1);
    assert.equal(callbackCount, 0);

    // A Proxy with a throwing data getter and malformed JSON do not crash the handler.
    assert.doesNotThrow(() => {
        const evil = new Proxy(
            { data: '' },
            {
                get() {
                    throw new Error('evil getter');
                }
            }
        );
        s.onmessage?.(evil);
        s.onmessage?.({ data: '{broken json' });
    });
    assert.equal(nm.droppedMessages, droppedBefore + 3);

    // Valid baseline: self is applied and objects appear.
    s.receive(
        makeSnapshot({
            self: makeSelf('p1', { hp: 80 }),
            players: [makeRemote('p1', 999, { hp: 10 }), makeRemote('p2', 500, { hp: 50 })],
            objects: [makeObject('o1', 10), makeObject('o2', 20)]
        })
    );
    assert.equal(selfHp(nm), 80);
    assert.equal(nm.objects.size, 2);
    assert.equal(callbackCount, 1);

    // Delta: remove removedObjects, upsert new objects, and take self.hp ONLY from msg.self (playerDamaged does not change hp).
    s.receive(
        makeSnapshot({
            baseline: false,
            self: makeSelf('p1', { hp: 80 }),
            players: [],
            objects: [makeObject('o2', 25), makeObject('o3', 30)],
            removedObjects: ['o1'],
            events: [{ type: 'playerDamaged', id: 'p1', damage: 50, x: 100, y: 200 }]
        })
    );
    assert.equal(selfHp(nm), 80, 'событие playerDamaged не должно менять self.hp');
    assert.equal(nm.objects.has('o1'), false);
    assert.equal(nm.objects.get('o2')?.x, 25);
    assert.equal(nm.objects.has('o3'), true);

    // A new baseline completely replaces the object Map.
    s.receive(makeSnapshot({ baseline: true, objects: [makeObject('o9')] }));
    assert.deepEqual([...nm.objects.keys()], ['o9']);

    // After welcome, sendInput sends seq 1,2 and clamps viewRadius to [MIN_VIEW_RADIUS, MAX_VIEW_RADIUS].
    assert.equal(
        nm.sendInput({
            moveX: 1,
            moveY: 0,
            aimAngle: 0,
            running: false,
            trigger: false,
            dash: false,
            viewRadius: 9999
        }),
        true
    );
    assert.equal(s.lastSentJson().viewRadius, MAX_VIEW_RADIUS);
    assert.equal(s.lastSentJson().seq, 1);
    nm.sendInput({ moveX: 0, moveY: 0, aimAngle: 0, running: false, trigger: false, dash: false, viewRadius: 10 });
    assert.equal(s.lastSentJson().viewRadius, MIN_VIEW_RADIUS);
    assert.equal(s.lastSentJson().seq, 2);
    // A large intermediate radius (above the old 2900 cap but below the new one) is sent without truncation.
    nm.sendInput({ moveX: 0, moveY: 0, aimAngle: 0, running: false, trigger: false, dash: false, viewRadius: 4500 });
    assert.equal(s.lastSentJson().viewRadius, 4500);
    nm.sendInput({ moveX: 0, moveY: 0, aimAngle: 0, running: false, trigger: false, dash: false, viewRadius: 999_999 });
    assert.equal(s.lastSentJson().viewRadius, MAX_VIEW_RADIUS);
    nm.sendInput({ moveX: 0, moveY: 0, aimAngle: 0, running: false, trigger: false, dash: false, viewRadius: NaN });
    const nanClamped = s.lastSentJson().viewRadius as number;
    assert.ok(Number.isFinite(nanClamped) && nanClamped >= MIN_VIEW_RADIUS && nanClamped <= MAX_VIEW_RADIUS);
    assert.equal(nanClamped, DEFAULT_VIEW_RADIUS);
    nm.sendInput({
        moveX: 0,
        moveY: 0,
        aimAngle: 0,
        running: false,
        trigger: false,
        dash: false,
        viewRadius: 2715,
        viewHalfWidth: 1280,
        viewHalfHeight: 720
    });
    assert.equal(s.lastSentJson().viewHalfWidth, 1280);
    assert.equal(s.lastSentJson().viewHalfHeight, 720);
    nm.destroy();
});

function validJsonWithNullPlayer(): string {
    const raw = JSON.parse(JSON.stringify(makeSnapshot())) as Record<string, unknown>;
    raw.players = [null];
    return JSON.stringify(raw);
}

test('NetworkManager: close 4001 (replaced) и 4002 (version-mismatch) очищают токен и не переподключаются', () => {
    for (const [code, expectedState] of [
        [4001, 'replaced'],
        [4002, 'version-mismatch']
    ] as const) {
        const storage = createMemoryStorage();
        const { nm, timers, sockets } = setupNetwork({ storage });
        const s = welcomeAndReady(sockets);
        assert.equal(storage.getItem(TOKEN_STORAGE_KEY), 'tok1');

        s.serverClose(code, 'bye');
        assert.equal(nm.connectionState, expectedState);
        assert.equal(nm.lastCloseCode, code);
        assert.equal(nm.sessionToken, null);
        assert.equal(storage.getItem(TOKEN_STORAGE_KEY), null);
        assert.equal(nm.isReady(), false);
        assert.equal(timers.pendingCount(), 0);

        assert.equal(nm.retryNow(), false);
        timers.advance(10_000);
        assert.equal(sockets.length, 1, `для кода ${code} не должно быть новых сокетов`);
        assert.equal(timers.pendingCount(), 0);

        // A new NetworkManager using the same storage starts without a token.
        nm.destroy();
        const next = setupNetwork({ storage });
        assert.equal(next.nm.sessionToken, null);
        next.sockets[0].open();
        assert.equal('sessionToken' in next.sockets[0].lastSentJson(), false);
        next.nm.destroy();
    }
});

test('NetworkManager: close 1013 (server-full) авто-ретрай ≥5с и ручной retryNow не чаще раза в 2с', () => {
    const { nm, timers, sockets } = setupNetwork();
    const s = welcomeAndReady(sockets);
    s.serverClose(1013, 'server full');
    assert.equal(nm.connectionState, 'server-full');
    assert.equal(timers.pendingCount(), 1);
    assert.ok(SERVER_FULL_RETRY_MS >= 5000);
    assert.equal(MANUAL_RETRY_MIN_INTERVAL_MS, 2000);

    timers.advance(4000);
    assert.equal(sockets.length, 1, 'до 4с авто-попытки быть не должно');
    timers.advance(1100);
    assert.equal(sockets.length, 2, 'после >5с авто-попытка создаёт ровно 1 новый сокет');

    // A repeated 1013 sets a 2 s throttle: manual retryNow within the first 2 s returns false and creates no sockets.
    const autoSock = sockets[1];
    autoSock.serverClose(1013, 'still full');
    assert.equal(nm.connectionState, 'server-full');
    assert.equal(timers.pendingCount(), 1);

    const beforeManual = sockets.length;
    assert.equal(nm.retryNow(), false, 'ручной retryNow < 2000 мс после закрытия 1013 заблокирован');
    assert.equal(sockets.length, beforeManual);

    timers.advance(2000); // exactly 2000 ms since 1013: throttle expired, auto timer (5000 ms) has not fired
    assert.equal(nm.retryNow(), true);
    assert.equal(sockets.length, beforeManual + 1);
    assert.equal(timers.pendingCount(), 0, 'openSocket очистил авто-таймер переподключения');

    // Repeated manual retryNow < 2000 ms after the last manual attempt is ignored, even after switching to reconnecting.
    assert.equal(
        nm.retryNow(),
        false,
        'повторный ручной retry < 2000 мс от предыдущего ручного retry должен быть проигнорирован'
    );
    assert.equal(sockets.length, beforeManual + 1);

    timers.advance(2100);
    assert.equal(nm.retryNow(), true);
    assert.equal(sockets.length, beforeManual + 2);
    nm.destroy();
});

test('NetworkManager: backoff 0.5→1→2→3с с потолком 3с и сбросом после welcome; один таймер reconnect', () => {
    const { nm, timers, sockets } = setupNetwork();
    const expectedDelays = [500, 1000, 2000, 3000, 3000];
    for (const delay of expectedDelays) {
        const current = sockets[sockets.length - 1];
        current.open();
        current.serverClose(1006, 'lost');
        assert.equal(nm.connectionState, 'reconnecting');
        assert.equal(timers.pendingCount(), 1, 'в очереди таймеров ровно один reconnect-таймер');
        const countBefore = sockets.length;
        timers.advance(delay - 1);
        assert.equal(sockets.length, countBefore, `ещё нет нового сокета до ${delay}мс`);
        timers.advance(1);
        assert.equal(sockets.length, countBefore + 1, `новый сокет ровно на ${delay}мс`);
        assert.equal(timers.pendingCount(), 0);
    }

    // After welcome, backoff resets to 500 ms.
    const sock = sockets[sockets.length - 1];
    welcomeAndReady(sockets, sockets.length - 1, 'p1', 'tok2');
    assert.equal(nm.welcomeCount, 1);
    sock.serverClose(1006, 'again');
    const countBefore = sockets.length;
    timers.advance(499);
    assert.equal(sockets.length, countBefore);
    timers.advance(1);
    assert.equal(sockets.length, countBefore + 1);
    assert.equal(nm.retryNow(), true); // clears the pending timer (already empty) and opens a new socket immediately
    nm.destroy();
});

test('NetworkManager: retryNow во время reconnecting отменяет таймер, не плодит лишних сокетов позже', () => {
    const { nm, timers, sockets } = setupNetwork();
    welcomeAndReady(sockets);
    sockets[0].serverClose(1006);
    assert.equal(timers.pendingCount(), 1);

    // The reconnect timer opens exactly one socket; manual retryNow before it fires clears the timer.
    assert.equal(nm.retryNow(), true);
    assert.equal(sockets.length, 2);
    assert.equal(timers.pendingCount(), 0);
    timers.advance(10_000);
    assert.equal(sockets.length, 2, 'старый таймер не должен открыть дубликат сокета');

    // When the socket is closed (ws === null) with a pending reconnectTimer, retryNow clears it too.
    sockets[1].serverClose(1006);
    assert.equal(timers.pendingCount(), 1);
    nm.retryNow();
    assert.equal(sockets.length, 3);
    assert.equal(timers.pendingCount(), 0);
    timers.advance(10_000);
    assert.equal(sockets.length, 3);
    nm.destroy();
});

test('NetworkManager: retryNow при CONNECTING/OPEN без welcome отсоединяет старый сокет, старые события игнорируются', () => {
    for (const openOld of [false, true]) {
        const { nm, timers, sockets } = setupNetwork();
        const oldSock = sockets[0];
        if (openOld) oldSock.open();
        assert.equal(nm.connectionState, 'connecting');

        // Save references to old callbacks to invoke them after retryNow as stale callbacks.
        const staleOnClose = oldSock.onclose;
        const staleOnOpen = oldSock.onopen;
        const staleOnMessage = oldSock.onmessage;
        const oldSentCount = oldSock.sent.length;

        assert.equal(nm.retryNow(), true);
        assert.equal(sockets.length, 2);
        assert.ok(oldSock.closeCalls.length >= 1, 'старый сокет должен быть закрыт');
        assert.equal(oldSock.onopen, null);
        assert.equal(oldSock.onclose, null);
        assert.equal(oldSock.onmessage, null);

        // Saved old handlers invoked later do not touch the new state (socket !== this.ws check).
        staleOnOpen?.({});
        staleOnClose?.({ code: 1006, reason: 'stale close' });
        staleOnMessage?.({ data: JSON.stringify({ v: 3, type: 'welcome', id: 'ghost', sessionToken: 'ghost-tok' }) });
        assert.equal(oldSock.sent.length, oldSentCount);
        assert.equal(nm.playerId, null);
        assert.equal(timers.pendingCount(), 0, 'старый onclose не планирует reconnect');
        assert.equal(nm.connectionState, 'connecting');

        const fresh = sockets[1];
        fresh.open();
        fresh.receive({ v: 3, type: 'welcome', id: 'p-new', sessionToken: 'new-tok' });
        assert.equal(nm.isReady(), true);
        assert.equal(nm.playerId, 'p-new');
        nm.destroy();
    }
});

test('NetworkManager: closeSocketForReload сохраняет токен в памяти и хранилище, не переподключается сам, новый NM делает resume', () => {
    const storage = createMemoryStorage();
    const { nm, timers, sockets } = setupNetwork({ storage });
    const s = welcomeAndReady(sockets, 0, 'p1', 'reload-tok');
    nm.closeSocketForReload();

    assert.equal(nm.connectionState, 'reconnecting');
    assert.equal(nm.isReady(), false);
    assert.equal(nm.sessionToken, 'reload-tok');
    assert.equal(storage.getItem(TOKEN_STORAGE_KEY), 'reload-tok');
    assert.ok(s.closeCalls.length >= 1);

    timers.advance(20_000);
    assert.equal(sockets.length, 1, 'старый NM после closeSocketForReload сам не переподключается');

    const next = setupNetwork({ storage });
    assert.equal(next.nm.sessionToken, 'reload-tok');
    const s2 = next.sockets[0];
    s2.open();
    assert.equal(s2.lastSentJson().sessionToken, 'reload-tok');
    // closeSocketForReload did not clear the token; the stored token remains intact.
    assert.equal(storage.getItem(TOKEN_STORAGE_KEY), 'reload-tok');
    assert.equal(nm.sessionToken, 'reload-tok');
    next.nm.destroy();
});

test('NetworkManager: destroy очищает токен, таймеры и интерполятор, дальнейшие retryNow запрещены', () => {
    const { nm, timers, sockets } = setupNetwork();
    welcomeAndReady(sockets);
    nm.destroy();
    assert.equal(nm.sessionToken, null);
    assert.equal(nm.isReady(), false);
    assert.equal(nm.objects.size, 0);
    assert.equal(nm.interpolator.size, 0);
    assert.equal(timers.pendingCount(), 0);
    assert.equal(nm.retryNow(), false);
    timers.advance(20_000);
    assert.equal(sockets.length, 1);
});

test('NetworkManager: getRemotePlayers интерполирует по серверным часам с INTERP_DELAY_MS и исключает self', () => {
    const { nm, timers, sockets } = setupNetwork();
    const s = welcomeAndReady(sockets);
    assert.equal(INTERP_DELAY_MS, 100);

    // Server clock is 4000 ms ahead of local: snapshot 1 local=1000 server=5000, snapshot 2 local=1033 server=5033.
    timers.nowMs = 1000;
    s.receive(makeSnapshot({ serverTimeMs: 5000, players: [makeRemote('p2', 0)] }));
    timers.nowMs = 1033;
    s.receive(
        makeSnapshot({
            baseline: false,
            serverTimeMs: 5033,
            players: [makeRemote('p2', 100), makeRemote('p1', 777)]
        })
    );

    // renderTime = localNow + 4000 - 100. To reach the midpoint of [5000, 5033] = 5016.5, localNow = 1116.5.
    timers.nowMs = 1116.5;
    const mid = nm.getRemotePlayers();
    assert.equal(mid.length, 1, 'self (p1) не должен присутствовать среди remote players');
    assert.equal(mid[0].id, 'p2');
    assert.ok(Math.abs(mid[0].x - 50) < 1, `interpolated remote x=${mid[0].x}`);

    // Explicit localNowMs after the window extrapolates within 50 ms instead of jumping.
    const later = nm.getRemotePlayers(2000);
    assert.equal(later.length, 1);
    assert.ok(Number.isFinite(later[0].x));

    // removedPlayers removes the player from the interpolator.
    s.receive(makeSnapshot({ baseline: false, serverTimeMs: 5066, players: [], removedPlayers: ['p2'] }));
    assert.deepEqual(nm.getRemotePlayers(1116.5), []);
    nm.destroy();
});

test('NetworkManager: sendInteract шлёт ровно { v: 3, type: "interact" } при isReady и ничего при неготовом сокете', () => {
    const { nm, sockets, timers } = setupNetwork();
    assert.equal(nm.isReady(), false);
    assert.equal(nm.sendInteract(), false, 'до welcome sendInteract возвращает false');
    assert.equal(sentCountOfType(sockets[0]!, 'interact'), 0);

    const s = welcomeAndReady(sockets, 0);
    assert.equal(nm.isReady(), true);
    assert.equal(nm.sendInteract(), true);
    assert.deepEqual(s.lastSentJson(), { v: 3, type: 'interact' });
    assert.equal(sentCountOfType(s, 'interact'), 1);

    timers.nowMs += 50;
    assert.equal(nm.sendInteract(), true);
    assert.equal(sentCountOfType(s, 'interact'), 2);

    s.serverClose(1006);
    assert.equal(nm.isReady(), false);
    assert.equal(nm.sendInteract(), false, 'при закрытом сокете sendInteract возвращает false');
    assert.equal(sentCountOfType(s, 'interact'), 2, 'при неготовом сокете новых кадров interact не ушло');
    nm.destroy();
});

test('NetworkManager: sendCheat шлёт ровно { v: 3, type: "cheat", cheat, enabled } только при isReady и валидном cheatId', () => {
    const { nm, sockets, timers } = setupNetwork();
    assert.equal(nm.isReady(), false);
    assert.equal(nm.sendCheat('infiniteAmmo', true), false, 'до welcome sendCheat возвращает false');
    assert.equal(sentCountOfType(sockets[0]!, 'cheat'), 0);

    const s = welcomeAndReady(sockets, 0);
    for (const cheat of ['infiniteAmmo', 'oneShot', 'infiniteStamina', 'invincible'] as const) {
        for (const enabled of [true, false]) {
            assert.equal(nm.sendCheat(cheat, enabled), true);
            assert.deepEqual(s.lastSentJson(), { v: 3, type: 'cheat', cheat, enabled });
        }
    }
    assert.equal(sentCountOfType(s, 'cheat'), 8);

    timers.nowMs += 50;
    assert.equal(nm.sendCheat('not-a-cheat' as CheatId, true), false, 'невалидный id отклоняется на клиенте');
    assert.equal(sentCountOfType(s, 'cheat'), 8);

    s.serverClose(1006);
    assert.equal(nm.isReady(), false);
    assert.equal(nm.sendCheat('invincible', true), false, 'при закрытом сокете sendCheat возвращает false');
    assert.equal(sentCountOfType(s, 'cheat'), 8, 'при неготовом сокете новых кадров cheat не ушло');
    nm.destroy();
});

test('NetworkManager: getEstimatedServerNowMs = serverTimeMs последнего снимка + getSnapshotAgeMs (без потолка 100 мс)', () => {
    const { nm, sockets, timers } = setupNetwork();
    welcomeAndReady(sockets, 0);

    timers.nowMs = 10_000;
    sockets[0]!.receive(makeSnapshot({ serverTimeMs: 500_000 }));
    assert.equal(nm.getEstimatedServerNowMs(), 500_000);

    timers.nowMs = 10_250;
    assert.equal(nm.getSnapshotAgeMs(), 250);
    assert.equal(nm.getEstimatedServerNowMs(), 500_250);

    // After 3 s without a new snapshot, the estimate continues linearly (not capped at 100 ms like getSnapshotServerAgeMs).
    timers.nowMs = 13_000;
    assert.equal(nm.getEstimatedServerNowMs(), 503_000);

    timers.nowMs = 13_020;
    sockets[0]!.receive(makeSnapshot({ serverTimeMs: 503_010 }));
    timers.nowMs = 13_100;
    assert.equal(nm.getEstimatedServerNowMs(), 503_010 + 80);
    nm.destroy();
});

test('NetworkManager.getMenuDiagnostics: RTT по новому ackInputSeq с EMA, serverStats, сброс на офлайне и новом сокете', () => {
    const { nm, timers, sockets } = setupNetwork();
    const s = welcomeAndReady(sockets, 0, 'p1', 'tok1');
    assert.deepEqual(
        nm.getMenuDiagnostics(),
        { pingMs: null, serverP95Ms: null, serverP99Ms: null },
        'до первого ack и статистики — null'
    );

    timers.advance(1000);
    nm.sendInput({
        moveX: 0,
        moveY: 0,
        aimAngle: 0,
        running: false,
        trigger: false,
        dash: false,
        viewRadius: DEFAULT_VIEW_RADIUS
    });
    const sent = s.lastSentJson();
    assert.equal(sent.seq, 1);
    assert.deepEqual(
        Object.keys(sent).toSorted(),
        ['aimAngle', 'dash', 'moveX', 'moveY', 'running', 'seq', 'trigger', 'type', 'v', 'viewRadius'],
        'клиентский input бит-в-бит прежние 10 ключей (никаких новых полей вверх не добавлено)'
    );

    timers.advance(40);
    s.receive(makeSnapshot({ ackInputSeq: 1, serverStats: { p95Ms: 0.7, p99Ms: 1.9 } }));
    assert.deepEqual(
        nm.getMenuDiagnostics(),
        { pingMs: 40, serverP95Ms: 0.7, serverP99Ms: 1.9 },
        'первый RTT ровно 40 мс'
    );

    timers.advance(2000);
    s.receive(makeSnapshot({ ackInputSeq: 1, serverStats: { p95Ms: 0.8, p99Ms: 2.1 } }));
    assert.equal(
        nm.getMenuDiagnostics().pingMs,
        40,
        'повторный снимок с тем же ackInputSeq внутри окна свежести не раздувает пинг'
    );

    timers.advance(10);
    nm.sendInput({
        moveX: 0,
        moveY: 0,
        aimAngle: 0,
        running: false,
        trigger: false,
        dash: false,
        viewRadius: DEFAULT_VIEW_RADIUS
    });
    timers.advance(100);
    s.receive(makeSnapshot({ ackInputSeq: 2, serverStats: { p95Ms: 1, p99Ms: 2 } }));
    assert.ok(Math.abs((nm.getMenuDiagnostics().pingMs ?? 0) - 52) < 1e-9, 'EMA 0.8*40 + 0.2*100 = 52 мс');
    assert.deepEqual(nm.getMenuDiagnostics(), {
        pingMs: nm.getMenuDiagnostics().pingMs,
        serverP95Ms: 1,
        serverP99Ms: 2
    });

    // An old ack lower than the last observed ack is ignored.
    s.receive(makeSnapshot({ ackInputSeq: 1 }));
    assert.equal(nm.getMenuDiagnostics().serverP95Ms, 1);

    // Stalled connection: WebSocket remains OPEN (isReady=true), but no ack or snapshots arrive for longer than MENU_DIAGNOSTICS_STALE_MS.
    assert.equal(nm.isReady(), true);
    timers.advance(3001);
    assert.deepEqual(
        nm.getMenuDiagnostics(),
        { pingMs: null, serverP95Ms: null, serverP99Ms: null },
        'при отсутствии свежих данных > 3 с меню показывает прочерки вместо замерзших 52 мс'
    );
    nm.sendInput({ moveX: 0, moveY: 0, aimAngle: 0, running: false, trigger: false, dash: false });
    timers.advance(30);
    s.receive(makeSnapshot({ ackInputSeq: 3, serverStats: { p95Ms: 0.9, p99Ms: 2.5 } }));
    assert.equal(nm.getMenuDiagnostics().serverP95Ms, 0.9);
    assert.ok(nm.getMenuDiagnostics().pingMs !== null, 'новый ack сразу возвращает числовой пинг');

    // Socket disconnect: while not ready, diagnostics show dashes (null).
    s.serverClose(1006, 'lost');
    assert.equal(nm.isReady(), false);
    assert.deepEqual(nm.getMenuDiagnostics(), { pingMs: null, serverP95Ms: null, serverP99Ms: null });

    // Automatic reconnect: the new socket resets old ping and seq.
    timers.advance(600);
    const s2 = welcomeAndReady(sockets, 1, 'p1', 'tok2');
    assert.equal(nm.getMenuDiagnostics().pingMs, null);
    timers.advance(500);
    nm.sendInput({ moveX: 0, moveY: 0, aimAngle: 0, running: false, trigger: false, dash: false });
    assert.equal(s2.lastSentJson().seq, 1, 'на новом сокете seq снова начинается с 1');
    timers.advance(30);
    s2.receive(makeSnapshot({ ackInputSeq: 1 }));
    assert.equal(nm.getMenuDiagnostics().pingMs, 30, 'RTT на новом сокете считается свежо от первого input');
    nm.destroy();
});

test('NetworkManager: getLastInputSeq отслеживает seq отправок, getSnapshotServerAgeMs учитывает one-way транзит (pingMs/2) и кламп MAX_FRAME_MS', () => {
    const { nm, timers, sockets } = setupNetwork();
    type NetExtra = { getLastInputSeq?: () => number; getPingMs?: () => number | null };
    const netExtra = nm as unknown as NetExtra;
    assert.equal(typeof netExtra.getLastInputSeq, 'function', 'NetworkManager имеет getLastInputSeq()');
    assert.equal(typeof netExtra.getPingMs, 'function', 'NetworkManager имеет getPingMs()');
    const getLastInputSeq = netExtra.getLastInputSeq!.bind(nm);
    assert.equal(getLastInputSeq(), 0);

    const s = welcomeAndReady(sockets, 0);
    timers.nowMs = 1000;
    nm.sendInput({ moveX: 0, moveY: 0, aimAngle: 0, running: false, trigger: false, dash: false });
    assert.equal(getLastInputSeq(), 1);
    nm.sendInput({ moveX: 0, moveY: 0, aimAngle: 0, running: false, trigger: false, dash: true });
    assert.equal(getLastInputSeq(), 2);

    timers.advance(60);
    // pingMs becomes 60 ms -> one-way estimate pingMs/2 = 30 ms; serverTimeMs = now - 30 (clock offset 0 in snapshot terms).
    s.receive(makeSnapshot({ serverTimeMs: 1060 - 30, ackInputSeq: 2 }));
    const ageAtReceipt = nm.getSnapshotServerAgeMs();
    assert.ok(
        Math.abs(ageAtReceipt - 30) < 1.5,
        `возраст снимка сразу после получения включает pingMs/2 (~30 мс), фактически ${ageAtReceipt}`
    );

    timers.advance(40);
    const ageLater = nm.getSnapshotServerAgeMs();
    assert.ok(Math.abs(ageLater - (ageAtReceipt + 40)) < 1e-6, 'возраст снимка растёт со временем ожидания применения');

    timers.advance(5000);
    assert.equal(
        nm.getSnapshotServerAgeMs(),
        MAX_FRAME_MS,
        'потолок возраста снимка MAX_FRAME_MS (250 мс), а не 100 мс'
    );

    // The new socket resets the send seq to 0:
    s.serverClose(1006);
    timers.advance(500);
    welcomeAndReady(sockets, 1);
    assert.equal(getLastInputSeq(), 0, 'после переподключения lastInputSeq сброшен в 0');
    nm.destroy();
});

test('NetworkManager.canServerDrainStamina: true, пока сервер может исполнять running&&moving (в т.ч. в полёте), false после tick-ack остановки бега', () => {
    const { nm, timers, sockets } = setupNetwork();
    type NetDrain = { canServerDrainStamina?: () => boolean };
    const netDrain = nm as unknown as NetDrain;
    assert.equal(typeof netDrain.canServerDrainStamina, 'function', 'NetworkManager имеет canServerDrainStamina()');
    const check = netDrain.canServerDrainStamina!.bind(nm);

    const s = welcomeAndReady(sockets, 0);
    timers.nowMs = 1000;
    // 1) Sent running with movement (seq=1): before tick ack, server state is unknown, so conservatively true.
    nm.sendInput({ moveX: 1, moveY: 0, aimAngle: 0, running: true, trigger: false, dash: false });
    assert.equal(check(), true, 'до первого tick-ack бег в пути/на сервере — drain возможен');

    // 2) Server tick processed seq=1 (running): ack=1 → drain true.
    s.receive(makeSnapshot({ ackInputSeq: 1 }));
    assert.equal(check(), true, 'tick-ack ввода с running&&moving → сервер бежит');

    // 3) Sent Shift release (seq=2, running=false, moveX=1; walking does not drain stamina): while ack=1 server may still run (seq=1) → true.
    nm.sendInput({ moveX: 1, moveY: 0, aimAngle: 0, running: false, trigger: false, dash: false });
    assert.equal(check(), true, 'до ack seq=2 серверный тик ещё мог исполнять бег из seq=1');

    // 4) Server tick processed seq=2 (running:false): range [ack=2 .. lastSeq=2] has no running → drain false.
    s.receive(makeSnapshot({ ackInputSeq: 2 }));
    assert.equal(check(), false, 'после tick-ack пакета running=false сервер стамину на бег больше не тратит');

    // 5) Shift held without movement (running=true, move=0) does NOT drain stamina (stepStamina requires running && moving):
    nm.sendInput({ moveX: 0, moveY: 0, aimAngle: 0, running: true, trigger: false, dash: false });
    assert.equal(
        check(),
        false,
        'running=true без moving не создаёт расход стамины (и seq=2 уже не бег, seq=3 не в полёте бега)'
    );
    s.receive(makeSnapshot({ ackInputSeq: 3 }));
    assert.equal(check(), false, 'даже после применения Shift на месте стамина не тратится');
    nm.destroy();
});
