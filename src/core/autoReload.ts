import { createMemoryStorage, defaultTokenStorage } from '../../shared/sessionEnv.ts';
import type { TokenStorage } from '../../shared/sessionEnv.ts';

export const AUTO_RELOAD_POLL_INTERVAL_MS = 30_000;
export const AUTO_RELOAD_INITIAL_CHECK_MS = 10_000;
export const AUTO_RELOAD_MIN_FETCH_GAP_MS = 5_000;
export const AUTO_RELOAD_PROTOCOL_CHECK_INTERVAL_MS = 3_000;
export const AUTO_RELOAD_MIN_RELOAD_INTERVAL_MS = 20_000;
export const AUTO_RELOAD_MAX_ATTEMPTS_PER_TARGET = 3;
export const AUTO_RELOAD_STORAGE_KEY = 'gungame.autoReload';
export const AUTO_RELOAD_HTML_FETCH_TIMEOUT_MS = 3_000;

export type AutoReloadBlockReason = 'cooldown' | 'max-attempts';

type StoredReloadRecord = {
    targetBuild: string;
    attempts: number;
    lastAtMs: number;
};

export type AutoReloadOptions = {
    currentBuild: string;
    fetchBuild: () => Promise<string | null>;
    reload: () => void;
    isProtocolMismatch?: () => boolean;
    storage?: TokenStorage | null;
    now?: () => number;
    setTimeoutFn?: (cb: () => void, ms: number) => unknown;
    clearTimeoutFn?: (handle: unknown) => void;
    setIntervalFn?: (cb: () => void, ms: number) => unknown;
    clearIntervalFn?: (handle: unknown) => void;
};

export class AutoReloader {
    lastBlockReason: AutoReloadBlockReason | null = null;

    private readonly currentBuild: string;
    private readonly fetchBuild: () => Promise<string | null>;
    private readonly reload: () => void;
    private readonly isProtocolMismatch: (() => boolean) | undefined;
    private readonly storage: TokenStorage;
    // Только wall-clock Date.now(): performance.now() после перезагрузки сбрасывается в 0.
    private readonly now: () => number;
    private readonly setTimeoutFn: (cb: () => void, ms: number) => unknown;
    private readonly clearTimeoutFn: (handle: unknown) => void;
    private readonly setIntervalFn: (cb: () => void, ms: number) => unknown;
    private readonly clearIntervalFn: (handle: unknown) => void;

    private running = false;
    // Токен активного fetch (вместо boolean): finally снимает только свой токен, не затирая чужой из нового запуска.
    private inFlightToken: object | null = null;
    private runId = 0;
    private lastFetchAtMs: number | null = null;
    private initialTimer: unknown = null;
    private pollTimer: unknown = null;
    private protocolTimer: unknown = null;

    constructor(options: AutoReloadOptions) {
        this.currentBuild = options.currentBuild;
        this.fetchBuild = options.fetchBuild;
        this.reload = options.reload;
        this.isProtocolMismatch = options.isProtocolMismatch;
        this.storage =
            options.storage === undefined ? defaultTokenStorage() : (options.storage ?? createMemoryStorage());
        this.now = options.now ?? (() => Date.now());
        this.setTimeoutFn = options.setTimeoutFn ?? ((cb, ms) => setTimeout(cb, ms));
        this.clearTimeoutFn = options.clearTimeoutFn ?? ((h) => clearTimeout(h as Parameters<typeof clearTimeout>[0]));
        this.setIntervalFn = options.setIntervalFn ?? ((cb, ms) => setInterval(cb, ms));
        this.clearIntervalFn =
            options.clearIntervalFn ?? ((h) => clearInterval(h as Parameters<typeof clearInterval>[0]));
    }

    start(): void {
        if (this.running) return;
        this.running = true;
        this.runId += 1;
        this.initialTimer = this.setTimeoutFn(() => {
            this.initialTimer = null;
            if (!this.running) return;
            this.runVersionCheck(true);
            if (!this.running) return;
            this.pollTimer = this.setIntervalFn(() => {
                this.runVersionCheck(true);
            }, AUTO_RELOAD_POLL_INTERVAL_MS);
        }, AUTO_RELOAD_INITIAL_CHECK_MS);
        if (this.isProtocolMismatch) {
            this.protocolTimer = this.setIntervalFn(() => {
                void this.checkProtocolMismatch().catch(() => undefined);
            }, AUTO_RELOAD_PROTOCOL_CHECK_INTERVAL_MS);
        }
    }

    stop(): void {
        this.running = false;
        // Инвалидируем летящий fetch (runId) и освобождаем слот для будущего запуска; его finally токен не тронет.
        this.runId += 1;
        this.inFlightToken = null;
        if (this.initialTimer !== null) {
            this.clearTimeoutFn(this.initialTimer);
            this.initialTimer = null;
        }
        if (this.pollTimer !== null) {
            this.clearIntervalFn(this.pollTimer);
            this.pollTimer = null;
        }
        if (this.protocolTimer !== null) {
            this.clearIntervalFn(this.protocolTimer);
            this.protocolTimer = null;
        }
    }

    async checkVersionNow(force = false): Promise<boolean> {
        if (this.inFlightToken !== null) return false;
        if (
            !force &&
            this.lastFetchAtMs !== null &&
            Math.max(0, this.now() - this.lastFetchAtMs) < AUTO_RELOAD_MIN_FETCH_GAP_MS
        ) {
            return false;
        }
        const gen = this.runId;
        const token = {};
        this.inFlightToken = token;
        this.lastFetchAtMs = this.now();
        try {
            const build = await this.fetchBuild();
            if (gen !== this.runId) return false;
            if (typeof build !== 'string' || build.length === 0 || build === this.currentBuild) return false;
            return this.requestReload(build);
        } catch {
            return false;
        } finally {
            if (this.inFlightToken === token) this.inFlightToken = null;
        }
    }

    async checkProtocolMismatch(): Promise<boolean> {
        try {
            if (this.isProtocolMismatch?.() !== true) return false;
        } catch {
            return false;
        }
        // Сам 4002 не перезагружает страницу: перезагружаем только если version.json уже показывает новый build.
        return this.checkVersionNow(false);
    }

    requestReload(targetBuild: string): boolean {
        const rec = this.readRecord();
        const nowMs = this.now();
        if (rec) {
            if (Math.max(0, nowMs - rec.lastAtMs) < AUTO_RELOAD_MIN_RELOAD_INTERVAL_MS) {
                this.lastBlockReason = 'cooldown';
                return false;
            }
            if (rec.targetBuild === targetBuild && rec.attempts >= AUTO_RELOAD_MAX_ATTEMPTS_PER_TARGET) {
                this.lastBlockReason = 'max-attempts';
                return false;
            }
        }

        const next: StoredReloadRecord = {
            targetBuild,
            attempts: rec?.targetBuild === targetBuild ? rec.attempts + 1 : 1,
            lastAtMs: nowMs
        };
        try {
            this.storage.setItem(AUTO_RELOAD_STORAGE_KEY, JSON.stringify(next));
        } catch {
            // Даже недоступный storage не должен мешать перезагрузке.
        }
        this.lastBlockReason = null;
        this.reload();
        return true;
    }

    private runVersionCheck(force: boolean): void {
        void this.checkVersionNow(force).catch(() => undefined);
    }

    private readRecord(): StoredReloadRecord | null {
        try {
            const raw = this.storage.getItem(AUTO_RELOAD_STORAGE_KEY);
            if (!raw) return null;
            const parsed: unknown = JSON.parse(raw);
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
            if (!('targetBuild' in parsed) || typeof parsed.targetBuild !== 'string' || !parsed.targetBuild) {
                return null;
            }
            if (!('attempts' in parsed) || typeof parsed.attempts !== 'number') return null;
            if (!('lastAtMs' in parsed) || typeof parsed.lastAtMs !== 'number') return null;
            if (!Number.isInteger(parsed.attempts) || parsed.attempts < 0) return null;
            if (!Number.isFinite(parsed.lastAtMs) || parsed.lastAtMs < 0) return null;
            return { targetBuild: parsed.targetBuild, attempts: parsed.attempts, lastAtMs: parsed.lastAtMs };
        } catch {
            return null;
        }
    }
}

export type CacheRefreshingReloadOptions = {
    pageUrl: () => string;
    fetchHtml: (url: string) => Promise<unknown>;
    reload: () => void;
    timeoutMs?: number;
    setTimeoutFn?: (cb: () => void, ms: number) => unknown;
    clearTimeoutFn?: (handle: unknown) => void;
};

// fetch с cache:'reload' обновляет HTTP-кэш HTML без If-None-Match: на Nix-store (mtime=1970, ETag=mtime-size)
// обычная ревалидация location.reload() может получить 304 со старым HTML. Перезагрузка однократная, с таймаутом.
export function createCacheRefreshingReload(options: CacheRefreshingReloadOptions): () => void {
    const setTimeoutFn = options.setTimeoutFn ?? ((cb: () => void, ms: number): unknown => setTimeout(cb, ms));
    const clearTimeoutFn =
        options.clearTimeoutFn ??
        ((handle: unknown): void => clearTimeout(handle as Parameters<typeof clearTimeout>[0]));
    const timeoutMs = options.timeoutMs ?? AUTO_RELOAD_HTML_FETCH_TIMEOUT_MS;
    let started = false;

    return () => {
        if (started) return;
        started = true;
        let done = false;
        let timer: unknown = null;
        const finish = (): void => {
            if (done) return;
            done = true;
            if (timer !== null) clearTimeoutFn(timer);
            timer = null;
            options.reload();
        };
        timer = setTimeoutFn(finish, timeoutMs);
        try {
            void options.fetchHtml(options.pageUrl()).then(finish, finish);
        } catch {
            finish();
        }
    };
}
