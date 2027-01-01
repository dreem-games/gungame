import {
    DEFAULT_VIEW_RADIUS,
    INTERP_DELAY_MS,
    MAX_FRAME_MS,
    MENU_DIAGNOSTICS_STALE_MS,
    clampViewRadius,
    isCheatId,
    type CheatId
} from '../../shared/constants.ts';
import { PROTOCOL_VERSION } from '../../shared/protocol.ts';
import type { InputPayload, ObjectState, SelfState, ServerTickStats, SnapshotMessage } from '../../shared/protocol.ts';
import {
    createMemoryStorage,
    defaultTokenStorage,
    defaultWebSocketUrl,
    extractMessageText,
    TOKEN_STORAGE_KEY
} from '../../shared/sessionEnv.ts';
import type { TokenStorage } from '../../shared/sessionEnv.ts';
import { parseServerMessage } from '../../shared/validators.ts';
import { isWeaponId, type WeaponId } from '../../shared/weapons.ts';

import { RemoteInterpolator } from './interpolator.ts';
import type { MenuDiagnostics } from './pauseMenu.ts';

export { TOKEN_STORAGE_KEY, type TokenStorage };

const WS_OPEN = 1;
const BACKOFF_MS = [500, 1000, 2000, 3000] as const;
export const SERVER_FULL_RETRY_MS = 5000;
export const MANUAL_RETRY_MIN_INTERVAL_MS = 2000;

export type WebSocketLike = {
    readyState: number;
    send(data: string): void;
    close(code?: number, reason?: string): void;
    onopen: ((ev?: unknown) => void) | null;
    onmessage: ((ev: { data: unknown }) => void) | null;
    onclose: ((ev: { code: number; reason?: string }) => void) | null;
    onerror: ((ev?: unknown) => void) | null;
};
export type ConnectionState = 'connecting' | 'ready' | 'reconnecting' | 'replaced' | 'version-mismatch' | 'server-full';
export type NetworkManagerOptions = {
    url?: string;
    wsFactory?: (url: string) => WebSocketLike;
    storage?: TokenStorage | null;
    now?: () => number;
    setTimer?: (cb: () => void, ms: number) => unknown;
    clearTimer?: (handle: unknown) => void;
    viewRadius?: number;
    autoConnect?: boolean;
    /** Необязательная группа совместного входа из локального лобби: сервер ставит напарников рядом при первом hello. */
    coopGroup?: string;
};
export type RemotePlayerViewState = { id: string; x: number; y: number; rotation: number } & {
    hp: number;
    isDead: boolean;
    teleportSeq: number;
    bossKind?: 'zombie';
    bossAimAngle?: number;
    bossArmAngles?: [number, number];
};

export class NetworkManager {
    connectionState: ConnectionState = 'connecting';
    playerId: string | null = null;
    sessionToken: string | null = null;
    self: SelfState | null = null;
    lastCloseCode: number | null = null;
    welcomeCount = 0;
    droppedMessages = 0;

    readonly objects = new Map<string, ObjectState>();
    readonly interpolator = new RemoteInterpolator();
    onWelcome?: (id: string) => void;
    onSnapshot?: (msg: SnapshotMessage) => void;
    onStateChange?: (state: ConnectionState) => void;

    private ws: WebSocketLike | null = null;
    private welcomedSocket: WebSocketLike | null = null;
    private readonly storage: TokenStorage;
    private readonly url: string;
    private readonly wsFactory: (url: string) => WebSocketLike;
    private readonly now: () => number;
    private readonly setTimer: (cb: () => void, ms: number) => unknown;
    private readonly clearTimer: (handle: unknown) => void;
    private readonly viewRadius: number | undefined;
    coopGroup: string | undefined;
    private reconnectTimer: unknown = null;
    private backoffIndex = 0;
    private serverFullThrottleUntilMs = 0;
    private clockOffsetMs: number | null = null;
    private lastServerTimeMs = 0;
    private lastSnapshotLocalMs = 0;
    private seq = 0;
    private pingMs: number | null = null;
    private pingMeasuredAtMs = -1;
    private serverStats: ServerTickStats | null = null;
    private readonly sentInputAtMs = new Float64Array(256).fill(-1);
    // По одному байту на seq ввода: 1, если input мог тратить стамину на сервере (running && moving).
    private readonly sentInputDrains = new Uint8Array(256);
    private lastAckedInputSeq = -1;
    private destroyed = false;

    constructor(options: NetworkManagerOptions = {}) {
        const metaEnv = (import.meta as ImportMeta & { env?: Record<string, string | undefined> }).env;
        this.url = options.url ?? defaultWebSocketUrl(metaEnv?.VITE_WS_URL);
        this.storage =
            options.storage === undefined ? defaultTokenStorage() : (options.storage ?? createMemoryStorage());
        this.wsFactory = options.wsFactory ?? ((url) => new WebSocket(url) as unknown as WebSocketLike);
        this.now = options.now ?? (() => performance.now());
        this.setTimer = options.setTimer ?? ((cb, ms) => setTimeout(cb, ms));
        this.clearTimer = options.clearTimer ?? ((h) => clearTimeout(h as Parameters<typeof clearTimeout>[0]));
        this.viewRadius = options.viewRadius;
        this.coopGroup = options.coopGroup;
        try {
            const stored = this.storage.getItem(TOKEN_STORAGE_KEY);
            this.sessionToken = stored && stored.length > 0 ? stored : null;
        } catch {
            this.sessionToken = null;
        }
        if (options.autoConnect !== false) this.openSocket();
    }

    isReady = (): boolean => this.ws !== null && this.ws.readyState === WS_OPEN && this.welcomedSocket === this.ws;
    getNowMs = (): number => this.now();
    getLastInputSeq = (): number => this.seq;
    getPingMs = (): number | null => this.pingMs;
    // Возраст серверного состояния снимка к текущему моменту: время с локального получения + оценка one-way транзита (pingMs/2).
    getSnapshotServerAgeMs = (): number =>
        this.clockOffsetMs === null
            ? 0
            : Math.min(
                  MAX_FRAME_MS,
                  Math.max(0, this.now() + this.clockOffsetMs - this.lastServerTimeMs + (this.pingMs ?? 0) / 2)
              );
    getVisibleObjects = (): ObjectState[] => [...this.objects.values()];
    getSnapshotAgeMs = (): number =>
        this.lastSnapshotLocalMs > 0 ? Math.max(0, this.now() - this.lastSnapshotLocalMs) : 0;

    private setState(state: ConnectionState): void {
        if (this.connectionState === state) return;
        this.connectionState = state;
        this.onStateChange?.(state);
    }

    private openSocket(): void {
        if (this.destroyed) return;
        this.clearReconnectTimer();
        if (this.ws) this.detachSocket(this.ws);
        const socket = this.wsFactory(this.url);
        this.ws = socket;
        this.welcomedSocket = null;
        this.seq = 0;
        this.pingMs = null;
        this.pingMeasuredAtMs = -1;
        this.serverStats = null;
        this.lastAckedInputSeq = -1;
        this.sentInputAtMs.fill(-1);
        this.sentInputDrains.fill(0);

        socket.onopen = () => {
            if (this.destroyed || socket !== this.ws) return;
            const hello: Record<string, unknown> = { v: PROTOCOL_VERSION, type: 'hello' };
            if (this.sessionToken) hello.sessionToken = this.sessionToken;
            if (this.coopGroup) hello.coopGroup = this.coopGroup;
            this.sendRaw(socket, JSON.stringify(hello));
        };
        socket.onmessage = (ev) => {
            if (this.destroyed || socket !== this.ws) return;
            try {
                const text = extractMessageText(ev.data);
                const parsed = text === null ? null : parseServerMessage(JSON.parse(text));
                if (!parsed) {
                    this.droppedMessages += 1;
                    return;
                }
                if (parsed.type === 'welcome') this.handleWelcome(socket, parsed.id, parsed.sessionToken);
                else this.handleSnapshot(socket, parsed);
            } catch {
                this.droppedMessages += 1;
            }
        };
        socket.onerror = () => {};
        socket.onclose = (ev) => {
            if (this.destroyed || socket !== this.ws) return;
            this.lastCloseCode = ev.code;
            this.welcomedSocket = null;
            this.detachSocket(socket);
            this.ws = null;
            if (ev.code === 4001 || ev.code === 4002) {
                this.clearStoredToken();
                this.setState(ev.code === 4001 ? 'replaced' : 'version-mismatch');
            } else if (ev.code === 1013) {
                this.serverFullThrottleUntilMs = this.now() + MANUAL_RETRY_MIN_INTERVAL_MS;
                this.setState('server-full');
                this.scheduleReconnect(Math.max(SERVER_FULL_RETRY_MS, BACKOFF_MS[this.backoffIndex]));
            } else {
                this.setState('reconnecting');
                this.scheduleReconnect(BACKOFF_MS[this.backoffIndex]);
                this.backoffIndex = Math.min(BACKOFF_MS.length - 1, this.backoffIndex + 1);
            }
        };
    }

    private handleWelcome(socket: WebSocketLike, id: string, token: string): void {
        if (socket !== this.ws || this.welcomedSocket === socket) return;
        this.welcomedSocket = socket;
        this.serverFullThrottleUntilMs = 0;
        this.playerId = id;
        this.sessionToken = token;
        this.welcomeCount += 1;
        this.backoffIndex = 0;
        this.clearReconnectTimer();
        try {
            this.storage.setItem(TOKEN_STORAGE_KEY, token);
        } catch {
            // Игнорируем недоступное хранилище.
        }
        this.self = null;
        this.clockOffsetMs = null;
        this.setState('ready');
        this.onWelcome?.(id);
    }

    private handleSnapshot(socket: WebSocketLike, msg: SnapshotMessage): void {
        if (socket !== this.ws || this.welcomedSocket !== socket || msg.self.id !== this.playerId) {
            this.droppedMessages += 1;
            return;
        }
        const nowMs = this.now();
        const offset = msg.serverTimeMs - nowMs;
        this.clockOffsetMs =
            this.clockOffsetMs === null ? offset : this.clockOffsetMs + (offset - this.clockOffsetMs) * 0.1;
        this.lastSnapshotLocalMs = nowMs;
        this.self = msg.self;
        this.lastServerTimeMs = msg.serverTimeMs;

        // RTT считаем только по новому эхо input.seq (повторные снимки с тем же ack не дублируют замер).
        if (msg.ackInputSeq !== undefined && msg.ackInputSeq > this.lastAckedInputSeq) {
            this.lastAckedInputSeq = msg.ackInputSeq;
            const ack = msg.ackInputSeq;
            if (ack >= 1 && ack <= this.seq && this.seq - ack < this.sentInputAtMs.length) {
                const sentAtMs = this.sentInputAtMs[ack & (this.sentInputAtMs.length - 1)];
                if (sentAtMs >= 0) {
                    const rttMs = Math.max(0, nowMs - sentAtMs);
                    this.pingMs = this.pingMs === null ? rttMs : this.pingMs * 0.8 + rttMs * 0.2;
                    this.pingMeasuredAtMs = nowMs;
                }
            }
        }
        if (msg.serverStats) this.serverStats = msg.serverStats;

        if (msg.baseline) {
            const ids = new Set(msg.objects.map((o) => o.id));
            for (const id of Array.from(this.objects.keys())) if (!ids.has(id)) this.objects.delete(id);
        }
        for (const id of msg.removedObjects) this.objects.delete(id);
        for (const obj of msg.objects) this.objects.set(obj.id, obj);
        for (const id of msg.removedPlayers) this.interpolator.remove(id);

        const visiblePlayers = msg.baseline ? new Set<string>() : null;
        for (const p of msg.players) {
            if (p.id === this.playerId) continue;
            visiblePlayers?.add(p.id);
            this.interpolator.push(p.id, msg.serverTimeMs, {
                x: p.x,
                y: p.y,
                vx: p.vx,
                vy: p.vy,
                rotation: p.rotation,
                hp: p.hp,
                isDead: p.isDead,
                teleportSeq: p.teleportSeq,
                ...(p.bossKind === 'zombie' ? { bossKind: 'zombie' as const } : {}),
                ...(p.bossAimAngle !== undefined ? { bossAimAngle: p.bossAimAngle } : {}),
                ...(p.bossArmAngles !== undefined
                    ? { bossArmAngles: [p.bossArmAngles[0], p.bossArmAngles[1]] as [number, number] }
                    : {})
            });
        }
        if (visiblePlayers) this.interpolator.prune(visiblePlayers);
        this.onSnapshot?.(msg);
    }

    getRemotePlayers(localNowMs: number = this.now()): RemotePlayerViewState[] {
        const renderTimeMs = localNowMs + (this.clockOffsetMs ?? 0) - INTERP_DELAY_MS;
        const result: RemotePlayerViewState[] = [];
        for (const id of this.interpolator.trackedIds()) {
            const s = this.interpolator.sample(id, renderTimeMs);
            if (s)
                result.push({
                    id,
                    x: s.x,
                    y: s.y,
                    rotation: s.rotation,
                    hp: s.hp,
                    isDead: s.isDead,
                    teleportSeq: s.teleportSeq,
                    ...(s.bossKind === 'zombie' ? { bossKind: 'zombie' as const } : {}),
                    ...(s.bossAimAngle !== undefined ? { bossAimAngle: s.bossAimAngle } : {}),
                    ...(s.bossArmAngles !== undefined
                        ? { bossArmAngles: [s.bossArmAngles[0], s.bossArmAngles[1]] as [number, number] }
                        : {})
                });
        }
        return result;
    }

    sendInput(payload: InputPayload): boolean {
        if (!this.isReady()) return false;
        const viewRadius = clampViewRadius(payload.viewRadius ?? this.viewRadius ?? DEFAULT_VIEW_RADIUS);
        const seq = ++this.seq;
        const ok = this.sendJson({ v: PROTOCOL_VERSION, type: 'input', seq, ...payload, viewRadius });
        if (ok) {
            this.sentInputAtMs[seq & (this.sentInputAtMs.length - 1)] = this.now();
            this.sentInputDrains[seq & (this.sentInputDrains.length - 1)] =
                payload.running && Math.hypot(payload.moveX, payload.moveY) > 1e-6 ? 1 : 0;
        }
        return ok;
    }

    // Может ли сервер на тиках между последним tick-ack вводом и тиком нашего дэша исполнять расход стамины на бег:
    // если в окне seq ∈ [lastAckedInputSeq .. последний отправленный seq] есть пакет с running&&moving (или ack ещё не было/окно старое) — true.
    canServerDrainStamina = (): boolean => {
        const ack = this.lastAckedInputSeq;
        if (ack < 0 || this.seq - ack >= this.sentInputDrains.length) return true;
        const mask = this.sentInputDrains.length - 1;
        for (let seq = ack; seq <= this.seq; seq++) {
            if (this.sentInputDrains[seq & mask] === 1) return true;
        }
        return false;
    };

    getMenuDiagnostics = (): MenuDiagnostics => {
        if (!this.isReady()) return { pingMs: null, serverP95Ms: null, serverP99Ms: null };
        const nowMs = this.now();
        // При зависшем сокете (OPEN, но данных нет дольше MENU_DIAGNOSTICS_STALE_MS) показываем прочерк, а не старые цифры.
        const pingFresh = this.pingMeasuredAtMs >= 0 && nowMs - this.pingMeasuredAtMs <= MENU_DIAGNOSTICS_STALE_MS;
        const statsFresh = this.serverStats !== null && nowMs - this.lastSnapshotLocalMs <= MENU_DIAGNOSTICS_STALE_MS;
        return {
            pingMs: pingFresh ? this.pingMs : null,
            serverP95Ms: statsFresh ? (this.serverStats?.p95Ms ?? null) : null,
            serverP99Ms: statsFresh ? (this.serverStats?.p99Ms ?? null) : null
        };
    };

    sendReload = (): boolean => this.isReady() && this.sendJson({ v: PROTOCOL_VERSION, type: 'reload' });
    sendInteract = (): boolean => this.isReady() && this.sendJson({ v: PROTOCOL_VERSION, type: 'interact' });
    sendCheat = (cheat: CheatId, enabled: boolean): boolean =>
        this.isReady() &&
        isCheatId(cheat) &&
        typeof enabled === 'boolean' &&
        this.sendJson({ v: PROTOCOL_VERSION, type: 'cheat', cheat, enabled });
    getEstimatedServerNowMs = (): number => this.lastServerTimeMs + this.getSnapshotAgeMs();
    sendGrenadeStart = (): boolean => this.isReady() && this.sendJson({ v: PROTOCOL_VERSION, type: 'grenadeStart' });
    sendGrenadeEnd = (): boolean => this.isReady() && this.sendJson({ v: PROTOCOL_VERSION, type: 'grenadeEnd' });
    sendRespawn = (): boolean => this.isReady() && this.sendJson({ v: PROTOCOL_VERSION, type: 'respawn' });
    sendSwitchWeapon = (weaponId: WeaponId): boolean =>
        this.isReady() &&
        isWeaponId(weaponId) &&
        this.sendJson({ v: PROTOCOL_VERSION, type: 'switchWeapon', weaponId });

    retryNow(): boolean {
        if (this.destroyed || this.connectionState === 'replaced' || this.connectionState === 'version-mismatch')
            return false;
        const nowMs = this.now();
        if (nowMs < this.serverFullThrottleUntilMs) return false;
        if (this.connectionState === 'server-full') {
            this.serverFullThrottleUntilMs = nowMs + MANUAL_RETRY_MIN_INTERVAL_MS;
        }
        this.backoffIndex = 0;
        this.setState(this.welcomeCount > 0 ? 'reconnecting' : 'connecting');
        this.openSocket();
        return true;
    }

    /** Закрывает сокет без очистки токена — эквивалент F5, но не destroy(). */
    closeSocketForReload(): void {
        this.clearReconnectTimer();
        if (this.ws) this.detachSocket(this.ws);
        this.ws = null;
        this.welcomedSocket = null;
        this.setState('reconnecting');
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.clearReconnectTimer();
        if (this.ws) this.detachSocket(this.ws);
        this.ws = null;
        this.welcomedSocket = null;
        this.clearStoredToken();
        this.objects.clear();
        this.interpolator.clear();
    }

    private clearStoredToken(): void {
        this.sessionToken = null;
        try {
            this.storage.removeItem(TOKEN_STORAGE_KEY);
        } catch {
            // Хранилище недоступно.
        }
    }

    private sendJson(body: Record<string, unknown>): boolean {
        return this.sendRaw(this.ws, JSON.stringify(body));
    }

    private sendRaw(socket: WebSocketLike | null, data: string): boolean {
        if (!socket || socket.readyState !== WS_OPEN) return false;
        socket.send(data);
        return true;
    }

    private scheduleReconnect(delayMs: number): void {
        this.clearReconnectTimer();
        if (this.destroyed) return;
        this.reconnectTimer = this.setTimer(() => {
            this.reconnectTimer = null;
            if (!this.destroyed) this.openSocket();
        }, delayMs);
    }

    private clearReconnectTimer(): void {
        if (this.reconnectTimer !== null) {
            this.clearTimer(this.reconnectTimer);
            this.reconnectTimer = null;
        }
    }

    private detachSocket(socket: WebSocketLike): void {
        socket.onopen = null;
        socket.onmessage = null;
        socket.onclose = null;
        socket.onerror = null;
        try {
            socket.close(1000);
        } catch {
            // Сокет мог быть уже закрыт.
        }
    }
}
