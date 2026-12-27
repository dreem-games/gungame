// oxlint-disable no-await-in-loop — шаг фейкового планировщика и кейсы с общей изоляцией идут строго последовательно.
import assert from 'node:assert/strict';
import test from 'node:test';

import { createMemoryStorage } from '../../../shared/sessionEnv.ts';
import type { TokenStorage } from '../../../shared/sessionEnv.ts';
import type { AutoReloadOptions } from '../../../src/core/autoReload.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const autoModule = await loadSrcModule<typeof import('../../../src/core/autoReload.ts')>('src/core/autoReload.ts');
const {
    AutoReloader,
    AUTO_RELOAD_POLL_INTERVAL_MS,
    AUTO_RELOAD_INITIAL_CHECK_MS,
    AUTO_RELOAD_MIN_FETCH_GAP_MS,
    AUTO_RELOAD_PROTOCOL_CHECK_INTERVAL_MS,
    AUTO_RELOAD_MIN_RELOAD_INTERVAL_MS,
    AUTO_RELOAD_MAX_ATTEMPTS_PER_TARGET,
    AUTO_RELOAD_STORAGE_KEY,
    createCacheRefreshingReload,
    AUTO_RELOAD_HTML_FETCH_TIMEOUT_MS
} = autoModule;

type TimerEntry = { dueMs: number; intervalMs: number | null; seq: number; cb: () => void };

class FakeScheduler {
    nowMs = 1_700_000_000_000;
    private nextSeq = 1;
    private readonly timers = new Map<number, TimerEntry>();

    get activeCount(): number {
        return this.timers.size;
    }

    countIntervals(ms: number): number {
        let count = 0;
        for (const entry of this.timers.values()) {
            if (entry.intervalMs === ms) count += 1;
        }
        return count;
    }

    readonly setTimeoutFn = (cb: () => void, ms: number): unknown => {
        const id = this.nextSeq++;
        this.timers.set(id, { dueMs: this.nowMs + Math.max(0, ms), intervalMs: null, seq: id, cb });
        return id;
    };

    readonly clearTimeoutFn = (handle: unknown): void => {
        if (typeof handle === 'number') this.timers.delete(handle);
    };

    readonly setIntervalFn = (cb: () => void, ms: number): unknown => {
        const id = this.nextSeq++;
        this.timers.set(id, { dueMs: this.nowMs + Math.max(0, ms), intervalMs: Math.max(1, ms), seq: id, cb });
        return id;
    };

    readonly clearIntervalFn = (handle: unknown): void => {
        if (typeof handle === 'number') this.timers.delete(handle);
    };

    advanceClock(ms: number): void {
        this.nowMs += ms;
    }

    async advance(ms: number): Promise<void> {
        const target = this.nowMs + ms;
        for (;;) {
            let bestId: number | null = null;
            let best: TimerEntry | null = null;
            for (const [id, entry] of this.timers) {
                if (entry.dueMs > target) continue;
                if (!best || entry.dueMs < best.dueMs || (entry.dueMs === best.dueMs && entry.seq < best.seq)) {
                    best = entry;
                    bestId = id;
                }
            }
            if (best === null || bestId === null) break;
            const dueMs = best.dueMs;
            if (best.intervalMs === null) this.timers.delete(bestId);
            else best.dueMs = dueMs + best.intervalMs;
            this.nowMs = Math.max(this.nowMs, dueMs);
            best.cb();
            await Promise.resolve();
            await Promise.resolve();
        }
        if (target > this.nowMs) this.nowMs = target;
    }
}

type HarnessState = {
    nextBuild: string | null;
    fetchError: Error | null;
    fetchCalls: number;
    reloads: number;
    storageRawAtReload: string | null;
};

function createHarness(overrides: Partial<AutoReloadOptions> = {}): {
    reloader: InstanceType<typeof AutoReloader>;
    scheduler: FakeScheduler;
    storage: TokenStorage;
    state: HarnessState;
} {
    const scheduler = new FakeScheduler();
    const storage = createMemoryStorage();
    const state: HarnessState = {
        nextBuild: 'build-a',
        fetchError: null,
        fetchCalls: 0,
        reloads: 0,
        storageRawAtReload: null
    };
    const options: AutoReloadOptions = {
        currentBuild: 'build-a',
        fetchBuild: async () => {
            state.fetchCalls += 1;
            if (state.fetchError !== null) throw state.fetchError;
            return state.nextBuild;
        },
        reload: () => {
            state.reloads += 1;
            const s = options.storage ?? storage;
            try {
                state.storageRawAtReload = s ? s.getItem(AUTO_RELOAD_STORAGE_KEY) : null;
            } catch {
                state.storageRawAtReload = null;
            }
        },
        storage,
        now: () => scheduler.nowMs,
        setTimeoutFn: scheduler.setTimeoutFn,
        clearTimeoutFn: scheduler.clearTimeoutFn,
        setIntervalFn: scheduler.setIntervalFn,
        clearIntervalFn: scheduler.clearIntervalFn,
        ...overrides
    };
    const reloader = new AutoReloader(options);
    const activeStorage = options.storage === undefined || options.storage === null ? storage : options.storage;
    return { reloader, scheduler, storage: activeStorage, state };
}

function readStoredRecord(storage: TokenStorage): { targetBuild: string; attempts: number; lastAtMs: number } {
    const raw = storage.getItem(AUTO_RELOAD_STORAGE_KEY);
    assert.ok(raw !== null, 'запись gungame.autoReload должна существовать в storage');
    return JSON.parse(raw) as { targetBuild: string; attempts: number; lastAtMs: number };
}

test('экспортирует ожидаемые значения констант таймингов и ключа storage', () => {
    assert.equal(AUTO_RELOAD_POLL_INTERVAL_MS, 30_000);
    assert.equal(AUTO_RELOAD_INITIAL_CHECK_MS, 10_000);
    assert.equal(AUTO_RELOAD_MIN_FETCH_GAP_MS, 5_000);
    assert.equal(AUTO_RELOAD_PROTOCOL_CHECK_INTERVAL_MS, 3_000);
    assert.equal(AUTO_RELOAD_MIN_RELOAD_INTERVAL_MS, 20_000);
    assert.equal(AUTO_RELOAD_MAX_ATTEMPTS_PER_TARGET, 3);
    assert.equal(AUTO_RELOAD_STORAGE_KEY, 'gungame.autoReload');
});

test('совпадающий build и null от fetchBuild не перезагружают страницу', async () => {
    const h = createHarness();
    try {
        h.state.nextBuild = 'build-a';
        assert.equal(await h.reloader.checkVersionNow(), false);
        assert.equal(h.state.fetchCalls, 1);
        assert.equal(h.state.reloads, 0);

        h.state.nextBuild = null;
        assert.equal(await h.reloader.checkVersionNow(true), false);
        assert.equal(h.state.fetchCalls, 2);
        assert.equal(h.state.reloads, 0);
        assert.equal(h.storage.getItem(AUTO_RELOAD_STORAGE_KEY), null);
        assert.equal(h.reloader.lastBlockReason, null);
    } finally {
        h.reloader.stop();
    }
});

test('новый build пишет запись в storage ДО вызова reload и вызывает reload ровно один раз', async () => {
    const h = createHarness();
    try {
        h.scheduler.nowMs = 50_000;
        h.state.nextBuild = 'build-b';
        assert.equal(await h.reloader.checkVersionNow(), true);
        assert.equal(h.state.reloads, 1);
        assert.equal(h.reloader.lastBlockReason, null);

        // Порядок проверяется чтением storage прямо внутри мока reload.
        assert.ok(h.state.storageRawAtReload !== null, 'к моменту reload запись уже в storage');
        const atReload = JSON.parse(h.state.storageRawAtReload) as Record<string, unknown>;
        assert.deepEqual(atReload, { targetBuild: 'build-b', attempts: 1, lastAtMs: 50_000 });
    } finally {
        h.reloader.stop();
    }
});

test('null, reject и синхронный throw из fetchBuild не перезагружают, не дают unhandledRejection и не ломают следующие проверки', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    const h = createHarness();
    try {
        h.state.nextBuild = null;
        assert.equal(await h.reloader.checkVersionNow(true), false);
        assert.equal(h.state.reloads, 0);

        h.state.fetchError = new Error('network down');
        assert.equal(await h.reloader.checkVersionNow(true), false);
        assert.equal(h.state.reloads, 0);
        const callsAfterError = h.state.fetchCalls;

        // Нефорсированный вызов внутри MIN_FETCH_GAP даже после ошибки не спамит fetch.
        assert.equal(await h.reloader.checkVersionNow(false), false);
        assert.equal(h.state.fetchCalls, callsAfterError);

        // Синхронный throw (мок без async) тоже перехватывается контроллером.
        const syncThrow = createHarness({
            fetchBuild: (() => {
                throw new Error('sync boom');
            }) as () => Promise<string | null>
        });
        try {
            assert.equal(await syncThrow.reloader.checkVersionNow(true), false);
            assert.equal(syncThrow.state.reloads, 0);
        } finally {
            syncThrow.reloader.stop();
        }

        // После зазора проверка снова работает и перезагружает.
        h.scheduler.advanceClock(AUTO_RELOAD_MIN_FETCH_GAP_MS);
        h.state.fetchError = null;
        h.state.nextBuild = 'build-b';
        assert.equal(await h.reloader.checkVersionNow(false), true);
        assert.equal(h.state.reloads, 1);

        await new Promise((resolve) => setTimeout(resolve, 10));
        assert.deepEqual(unhandled, []);
    } finally {
        h.reloader.stop();
        process.off('unhandledRejection', onUnhandled);
    }
});

test('параллельный checkVersionNow во время in-flight fetch не запускает второй fetch даже с force', async () => {
    const h = createHarness();
    h.reloader.stop();
    const deferred = Promise.withResolvers<string | null>();
    let immediate = false;
    const r = new AutoReloader({
        currentBuild: 'build-a',
        fetchBuild: () => {
            h.state.fetchCalls += 1;
            return immediate ? Promise.resolve('build-a') : deferred.promise;
        },
        reload: () => {
            h.state.reloads += 1;
        },
        storage: h.storage,
        now: () => h.scheduler.nowMs,
        setTimeoutFn: h.scheduler.setTimeoutFn,
        clearTimeoutFn: h.scheduler.clearTimeoutFn,
        setIntervalFn: h.scheduler.setIntervalFn,
        clearIntervalFn: h.scheduler.clearIntervalFn
    });
    try {
        const p1 = r.checkVersionNow();
        assert.equal(await r.checkVersionNow(), false);
        assert.equal(await r.checkVersionNow(true), false);
        assert.equal(h.state.fetchCalls, 1);

        deferred.resolve('build-b');
        assert.equal(await p1, true);
        assert.equal(h.state.reloads, 1);
        assert.equal(h.state.fetchCalls, 1);

        // После завершения in-flight флаг сброшен — следующий вызов снова делает fetch.
        immediate = true;
        h.scheduler.advanceClock(AUTO_RELOAD_MIN_FETCH_GAP_MS);
        assert.equal(await r.checkVersionNow(false), false);
        assert.equal(h.state.fetchCalls, 2);
    } finally {
        r.stop();
    }
});

test('MIN_FETCH_GAP ограничивает нефорсированные вызовы, force пропускает зазор, часы назад не обходят зазор', async () => {
    const h = createHarness();
    try {
        // Первый вызов проходит сразу даже при now = 0 (lastFetchAtMs изначально не задан).
        h.scheduler.nowMs = 0;
        assert.equal(await h.reloader.checkVersionNow(false), false);
        assert.equal(h.state.fetchCalls, 1);

        assert.equal(await h.reloader.checkVersionNow(false), false);
        assert.equal(h.state.fetchCalls, 1);

        h.scheduler.advanceClock(AUTO_RELOAD_MIN_FETCH_GAP_MS - 1);
        assert.equal(await h.reloader.checkVersionNow(false), false);
        assert.equal(h.state.fetchCalls, 1);

        h.scheduler.advanceClock(1);
        assert.equal(await h.reloader.checkVersionNow(false), false);
        assert.equal(h.state.fetchCalls, 2);

        // force = true игнорирует MIN_FETCH_GAP (плановый интервал 30 с сам редкий).
        assert.equal(await h.reloader.checkVersionNow(true), false);
        assert.equal(h.state.fetchCalls, 3);

        // Перевод часов назад не разрешает внеплановый спам.
        h.scheduler.advanceClock(-10_000);
        assert.equal(await h.reloader.checkVersionNow(false), false);
        assert.equal(h.state.fetchCalls, 3);
    } finally {
        h.reloader.stop();
    }
});

test('антицикл при rolling deploy: cooldown 20 с, максимум 3 попытки на targetBuild, новый target сбрасывает счётчик', async () => {
    const storage = createMemoryStorage();
    const scheduler = new FakeScheduler();
    let reloads = 0;
    let servedBuild = 'build-v2';
    const instances: Array<InstanceType<typeof AutoReloader>> = [];

    // Каждый вызов — новый экземпляр, будто страница реально перезагрузилась (тот же currentBuild старого HTML).
    const spawn = (): InstanceType<typeof AutoReloader> => {
        const r = new AutoReloader({
            currentBuild: 'build-v1',
            fetchBuild: async () => servedBuild,
            reload: () => {
                reloads += 1;
            },
            storage,
            now: () => scheduler.nowMs,
            setTimeoutFn: scheduler.setTimeoutFn,
            clearTimeoutFn: scheduler.clearTimeoutFn,
            setIntervalFn: scheduler.setIntervalFn,
            clearIntervalFn: scheduler.clearIntervalFn
        });
        instances.push(r);
        return r;
    };

    try {
        const r1 = spawn();
        assert.equal(await r1.checkVersionNow(true), true);
        assert.equal(reloads, 1);
        assert.equal(readStoredRecord(storage).attempts, 1);

        // Новая страница через 1 с: статика ещё отдаёт build-v2, но cooldown удерживает.
        scheduler.advanceClock(1000);
        const r2 = spawn();
        assert.equal(await r2.checkVersionNow(true), false);
        assert.equal(r2.lastBlockReason, 'cooldown');
        assert.equal(reloads, 1);

        // Ровно на границе MIN_RELOAD_INTERVAL перезагрузка снова разрешена — попытка 2.
        scheduler.advanceClock(AUTO_RELOAD_MIN_RELOAD_INTERVAL_MS - 1000);
        assert.equal(await r2.checkVersionNow(true), true);
        assert.equal(reloads, 2);
        assert.equal(readStoredRecord(storage).attempts, 2);

        // Третья попытка через MIN_RELOAD_INTERVAL.
        scheduler.advanceClock(AUTO_RELOAD_MIN_RELOAD_INTERVAL_MS);
        const r3 = spawn();
        assert.equal(await r3.checkVersionNow(true), true);
        assert.equal(reloads, 3);
        assert.equal(readStoredRecord(storage).attempts, 3);

        // Четвёртая попытка на тот же targetBuild запрещена уже независимо от cooldown.
        scheduler.advanceClock(AUTO_RELOAD_MIN_RELOAD_INTERVAL_MS);
        const r4 = spawn();
        assert.equal(await r4.checkVersionNow(true), false);
        assert.equal(r4.lastBlockReason, 'max-attempts');
        assert.equal(reloads, 3);

        // И плановые таймеры новой вкладки тоже не пробивают лимит попыток.
        r4.start();
        await scheduler.advance(AUTO_RELOAD_INITIAL_CHECK_MS + AUTO_RELOAD_POLL_INTERVAL_MS * 3);
        assert.equal(reloads, 3);
        r4.stop();

        // Даже другой targetBuild внутри глобального cooldown не перезагружает немедленно.
        scheduler.advanceClock(AUTO_RELOAD_MIN_RELOAD_INTERVAL_MS);
        servedBuild = 'build-v3';
        const r5 = spawn();
        assert.equal(await r5.checkVersionNow(true), true);
        assert.equal(reloads, 4);
        assert.deepEqual(readStoredRecord(storage), {
            targetBuild: 'build-v3',
            attempts: 1,
            lastAtMs: scheduler.nowMs
        });
    } finally {
        for (const r of instances) r.stop();
    }
});

test('другой targetBuild не упирается в max-attempts предыдущего релиза (только в общий cooldown)', async () => {
    const h = createHarness();
    try {
        h.state.nextBuild = 'build-b';
        for (let i = 1; i <= AUTO_RELOAD_MAX_ATTEMPTS_PER_TARGET; i++) {
            if (i > 1) h.scheduler.advanceClock(AUTO_RELOAD_MIN_RELOAD_INTERVAL_MS);
            assert.equal(await h.reloader.checkVersionNow(true), true);
        }
        assert.equal(h.state.reloads, AUTO_RELOAD_MAX_ATTEMPTS_PER_TARGET);

        // Сразу (внутри cooldown) новый релиз тоже ждёт общий минимум 20 с.
        h.scheduler.advanceClock(1000);
        h.state.nextBuild = 'build-c';
        assert.equal(await h.reloader.checkVersionNow(true), false);
        assert.equal(h.reloader.lastBlockReason, 'cooldown');

        h.scheduler.advanceClock(AUTO_RELOAD_MIN_RELOAD_INTERVAL_MS);
        assert.equal(await h.reloader.checkVersionNow(true), true);
        assert.equal(h.reloader.lastBlockReason, null);
        assert.equal(readStoredRecord(h.storage).attempts, 1);
    } finally {
        h.reloader.stop();
    }
});

test('checkProtocolMismatch перезагружает только при новом build в version.json и не реагирует перезагрузкой на ложный 4002', async () => {
    let mismatch = false;
    const h = createHarness({ isProtocolMismatch: () => mismatch });
    try {
        assert.equal(await h.reloader.checkProtocolMismatch(), false);
        assert.equal(h.state.fetchCalls, 0);

        // Ложный 4002 (build на статике прежний 'build-a'): version.json запрашивается, но перезагрузки НЕТ.
        mismatch = true;
        assert.equal(await h.reloader.checkProtocolMismatch(), false);
        assert.equal(h.state.fetchCalls, 1);
        assert.equal(h.state.reloads, 0);

        // На статике вышла новая сборка: запрос пропускается зазором MIN_FETCH_GAP, после зазора перезагружает один раз.
        h.state.nextBuild = 'build-b';
        assert.equal(await h.reloader.checkProtocolMismatch(), false);
        assert.equal(h.state.fetchCalls, 1, 'внутри MIN_FETCH_GAP повторный fetch не идёт');
        await h.scheduler.advance(AUTO_RELOAD_MIN_FETCH_GAP_MS);
        assert.equal(await h.reloader.checkProtocolMismatch(), true);
        assert.equal(h.state.reloads, 1);
        const rec = readStoredRecord(h.storage);
        assert.equal(rec.targetBuild, 'build-b');
        assert.equal(rec.attempts, 1);

        // Таймер раз в 3 с в течение cooldown перезагрузок не делает, даже если build всё ещё новый (или стал старым).
        h.state.nextBuild = 'build-c';
        h.reloader.start();
        await h.scheduler.advance(AUTO_RELOAD_MIN_RELOAD_INTERVAL_MS - 100);
        assert.equal(h.state.reloads, 1);
        assert.equal(readStoredRecord(h.storage).attempts, 1);
    } finally {
        h.reloader.stop();
    }

    const throwingMismatch = createHarness({
        isProtocolMismatch: () => {
            throw new Error('scene gone');
        }
    });
    try {
        assert.equal(await throwingMismatch.reloader.checkProtocolMismatch(), false);
        assert.equal(throwingMismatch.state.reloads, 0);
        assert.equal(throwingMismatch.state.fetchCalls, 0);
    } finally {
        throwingMismatch.reloader.stop();
    }
});

test('start идемпотентен, ставит плановые таймеры, а stop снимает все таймеры и прекращает работу', async () => {
    const h = createHarness({ isProtocolMismatch: () => false });
    try {
        h.reloader.start();
        h.reloader.start();
        // До первого тика: начальный timeout + protocol interval.
        assert.equal(h.scheduler.activeCount, 2);
        assert.equal(h.scheduler.countIntervals(AUTO_RELOAD_POLL_INTERVAL_MS), 0);
        assert.equal(h.scheduler.countIntervals(AUTO_RELOAD_PROTOCOL_CHECK_INTERVAL_MS), 1);

        await h.scheduler.advance(AUTO_RELOAD_INITIAL_CHECK_MS);
        assert.equal(h.state.fetchCalls, 1);
        // После начального таймаута: poll interval + protocol interval (без дублирующего раннего тика).
        assert.equal(h.scheduler.activeCount, 2);
        assert.equal(h.scheduler.countIntervals(AUTO_RELOAD_POLL_INTERVAL_MS), 1);
        assert.equal(h.scheduler.countIntervals(AUTO_RELOAD_PROTOCOL_CHECK_INTERVAL_MS), 1);

        h.reloader.start();
        assert.equal(h.scheduler.activeCount, 2);

        await h.scheduler.advance(AUTO_RELOAD_POLL_INTERVAL_MS);
        assert.equal(h.state.fetchCalls, 2);

        h.reloader.stop();
        assert.equal(h.scheduler.activeCount, 0);
        const callsAfterStop = h.state.fetchCalls;
        await h.scheduler.advance(600_000);
        assert.equal(h.state.fetchCalls, callsAfterStop);
        assert.equal(h.state.reloads, 0);

        // Повторный запуск после stop работает заново, без isProtocolMismatch ставится только version-таймер.
        const noProto = createHarness();
        try {
            noProto.reloader.start();
            assert.equal(noProto.scheduler.activeCount, 1);
            noProto.reloader.stop();
            assert.equal(noProto.scheduler.activeCount, 0);
            noProto.reloader.start();
            assert.equal(noProto.scheduler.activeCount, 1);
            await noProto.scheduler.advance(AUTO_RELOAD_INITIAL_CHECK_MS);
            assert.equal(noProto.scheduler.countIntervals(AUTO_RELOAD_POLL_INTERVAL_MS), 1);
            assert.equal(noProto.scheduler.countIntervals(AUTO_RELOAD_PROTOCOL_CHECK_INTERVAL_MS), 0);
        } finally {
            noProto.reloader.stop();
        }

        // stop до срабатывания начального таймаута тоже снимает всё.
        const earlyStop = createHarness();
        try {
            earlyStop.reloader.start();
            earlyStop.reloader.stop();
            assert.equal(earlyStop.scheduler.activeCount, 0);
            await earlyStop.scheduler.advance(600_000);
            assert.equal(earlyStop.state.fetchCalls, 0);
        } finally {
            earlyStop.reloader.stop();
        }
    } finally {
        h.reloader.stop();
    }
});

test('битый JSON и некорректные поля в storage игнорируются без исключений', async () => {
    const badValues: string[] = [
        '{broken',
        'null',
        '123',
        '"str"',
        '[]',
        JSON.stringify({ targetBuild: 42, attempts: 1, lastAtMs: 1 }),
        JSON.stringify({ targetBuild: '', attempts: 1, lastAtMs: 1 }),
        JSON.stringify({ targetBuild: 'build-a', attempts: -1, lastAtMs: 1 }),
        JSON.stringify({ targetBuild: 'build-a', attempts: 1.5, lastAtMs: 1 }),
        JSON.stringify({ targetBuild: 'build-a', attempts: 1, lastAtMs: -100 }),
        JSON.stringify({ targetBuild: 'build-a', attempts: 1, lastAtMs: null }),
        JSON.stringify({ targetBuild: 'build-a', attempts: 1 })
    ];
    for (const raw of badValues) {
        const storage = createMemoryStorage();
        storage.setItem(AUTO_RELOAD_STORAGE_KEY, raw);
        const h = createHarness({ storage });
        try {
            h.state.nextBuild = 'build-b';
            assert.equal(await h.reloader.checkVersionNow(true), true, `значение должно игнорироваться: ${raw}`);
            assert.equal(h.state.reloads, 1);
            assert.equal(readStoredRecord(h.storage).attempts, 1);
        } finally {
            h.reloader.stop();
        }
    }
});

test('wall-clock lastAtMs, защита от перевода часов назад и сбои storage не ломают reload', async () => {
    const wallClockMs = 1_802_000_000_123;
    const h = createHarness({ now: () => wallClockMs });
    try {
        h.state.nextBuild = 'build-b';
        assert.equal(await h.reloader.checkVersionNow(true), true);
        const rec = readStoredRecord(h.storage);
        assert.equal(rec.lastAtMs, wallClockMs);
        assert.ok(rec.lastAtMs >= 0);

        // Перевод часов назад не обнуляет elapsed в отрицательное значение вне cooldown.
        const hBack = createHarness({
            now: () => wallClockMs - 60_000,
            storage: h.storage
        });
        try {
            hBack.state.nextBuild = 'build-b';
            assert.equal(await hBack.reloader.checkVersionNow(true), false);
            assert.equal(hBack.reloader.lastBlockReason, 'cooldown');
        } finally {
            hBack.reloader.stop();
        }
    } finally {
        h.reloader.stop();
    }

    // setItem бросает — reload всё равно выполняется, запись не обязана мешать перезагрузке.
    let reloadsOnBrokenWrite = 0;
    const brokenWrite = createHarness({
        storage: {
            getItem: () => null,
            setItem: () => {
                throw new Error('QuotaExceeded');
            },
            removeItem: () => undefined
        },
        reload: () => {
            reloadsOnBrokenWrite += 1;
        }
    });
    try {
        brokenWrite.state.nextBuild = 'build-b';
        assert.equal(await brokenWrite.reloader.checkVersionNow(true), true);
        assert.equal(reloadsOnBrokenWrite, 1);
    } finally {
        brokenWrite.reloader.stop();
    }

    // getItem бросает — читается как отсутствие записи.
    let reloadsOnBrokenRead = 0;
    const brokenRead = createHarness({
        storage: {
            getItem: () => {
                throw new Error('SecurityError');
            },
            setItem: () => undefined,
            removeItem: () => undefined
        },
        reload: () => {
            reloadsOnBrokenRead += 1;
        }
    });
    try {
        brokenRead.state.nextBuild = 'build-b';
        assert.equal(await brokenRead.reloader.checkVersionNow(true), true);
        assert.equal(reloadsOnBrokenRead, 1);
    } finally {
        brokenRead.reloader.stop();
    }

    // storage: null — используется внутреннее хранилище в памяти: cooldown на текущем экземпляре работает.
    const memFallback = createHarness({ storage: null });
    try {
        memFallback.state.nextBuild = 'build-b';
        assert.equal(await memFallback.reloader.checkVersionNow(true), true);
        assert.equal(await memFallback.reloader.checkVersionNow(true), false);
        assert.equal(memFallback.state.reloads, 1);
        assert.equal(memFallback.reloader.lastBlockReason, 'cooldown');
    } finally {
        memFallback.reloader.stop();
    }
});

test('createCacheRefreshingReload: fetch HTML перед reload, идемпотентность, ошибка fetch и таймаут', async () => {
    // 1. Успешный fetch: reload ровно 1 раз после резолва, таймер очищен, повторный вызов — no-op.
    const s1 = new FakeScheduler();
    const seenUrls: string[] = [];
    let reloads1 = 0;
    let resolveFetch!: () => void;
    const pendingFetch = new Promise<unknown>((resolve) => {
        resolveFetch = () => resolve({ ok: true });
    });
    const reloadFresh = createCacheRefreshingReload({
        pageUrl: () => 'https://game.example/play/',
        fetchHtml: (url) => {
            seenUrls.push(url);
            return pendingFetch;
        },
        reload: () => {
            reloads1 += 1;
        },
        setTimeoutFn: s1.setTimeoutFn,
        clearTimeoutFn: s1.clearTimeoutFn
    });
    reloadFresh();
    reloadFresh();
    assert.deepEqual(seenUrls, ['https://game.example/play/']);
    assert.equal(reloads1, 0, 'до завершения обновления кэша HTML перезагрузки нет');
    resolveFetch();
    await pendingFetch;
    await Promise.resolve();
    assert.equal(reloads1, 1);
    assert.equal(s1.activeCount, 0, 'таймер безопасности снят после reload');

    // 2. fetch отклонён ошибкой: reload всё равно происходит немедленно и ровно 1 раз.
    const s2 = new FakeScheduler();
    let reloads2 = 0;
    const reloadOnError = createCacheRefreshingReload({
        pageUrl: () => 'https://game.example/',
        fetchHtml: () => Promise.reject(new Error('network down')),
        reload: () => {
            reloads2 += 1;
        },
        setTimeoutFn: s2.setTimeoutFn,
        clearTimeoutFn: s2.clearTimeoutFn
    });
    reloadOnError();
    await s2.advance(0);
    assert.equal(reloads2, 1);
    assert.equal(s2.activeCount, 0);

    // 3. fetch завис навсегда: по таймауту reload вызывается 1 раз, поздний ответ не перезагружает второй раз.
    const s3 = new FakeScheduler();
    let reloads3 = 0;
    let resolveLate!: (v: unknown) => void;
    const hanging = new Promise<unknown>((resolve) => {
        resolveLate = resolve;
    });
    const reloadOnTimeout = createCacheRefreshingReload({
        pageUrl: () => 'https://game.example/',
        fetchHtml: () => hanging,
        reload: () => {
            reloads3 += 1;
        },
        setTimeoutFn: s3.setTimeoutFn,
        clearTimeoutFn: s3.clearTimeoutFn
    });
    reloadOnTimeout();
    await s3.advance(AUTO_RELOAD_HTML_FETCH_TIMEOUT_MS - 1);
    assert.equal(reloads3, 0);
    await s3.advance(1);
    assert.equal(reloads3, 1, 'по таймауту страница всё равно перезагружается');
    resolveLate({ ok: true });
    await hanging;
    await s3.advance(10_000);
    assert.equal(reloads3, 1);
});

test('stop() во время in-flight fetch не даёт позднему ответу перезагрузить страницу и не планирует новые fetch', async () => {
    const scheduler = new FakeScheduler();
    const deferred = Promise.withResolvers<string | null>();
    let fetchCalls = 0;
    let reloads = 0;
    const r = new AutoReloader({
        currentBuild: 'build-a',
        fetchBuild: () => {
            fetchCalls += 1;
            return deferred.promise;
        },
        reload: () => {
            reloads += 1;
        },
        storage: createMemoryStorage(),
        now: () => scheduler.nowMs,
        setTimeoutFn: scheduler.setTimeoutFn,
        clearTimeoutFn: scheduler.clearTimeoutFn,
        setIntervalFn: scheduler.setIntervalFn,
        clearIntervalFn: scheduler.clearIntervalFn
    });
    try {
        r.start();
        await scheduler.advance(AUTO_RELOAD_INITIAL_CHECK_MS);
        assert.equal(fetchCalls, 1, 'плановый таймер запустил первый fetch');
        assert.ok(scheduler.activeCount > 0);

        r.stop();
        assert.equal(scheduler.activeCount, 0, 'stop снял все таймеры');

        deferred.resolve('build-b');
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();
        assert.equal(reloads, 0, 'после stop() завершившийся fetch не перезагружает страницу');

        await scheduler.advance(600_000);
        assert.equal(fetchCalls, 1, 'после stop() новые fetch не планируются');
        assert.equal(reloads, 0);
    } finally {
        r.stop();
    }
});

test('stop(); start() во время старого fetch: новый fetch не блокируется, старый не зовёт reload и не сбрасывает чужой inFlight', async () => {
    const scheduler = new FakeScheduler();
    const deferreds = [Promise.withResolvers<string | null>(), Promise.withResolvers<string | null>()];
    let fetchCalls = 0;
    let reloads = 0;
    const r = new AutoReloader({
        currentBuild: 'build-a',
        fetchBuild: () => {
            const idx = fetchCalls++;
            return deferreds[idx]?.promise ?? Promise.resolve('build-a');
        },
        reload: () => {
            reloads += 1;
        },
        storage: createMemoryStorage(),
        now: () => scheduler.nowMs,
        setTimeoutFn: scheduler.setTimeoutFn,
        clearTimeoutFn: scheduler.clearTimeoutFn,
        setIntervalFn: scheduler.setIntervalFn,
        clearIntervalFn: scheduler.clearIntervalFn
    });
    try {
        r.start();
        const p1 = r.checkVersionNow(true);
        assert.equal(fetchCalls, 1);

        r.stop();
        r.start();

        // Новый внешний вызов стартует новый fetch, хотя старый ещё летит.
        const p2 = r.checkVersionNow(true);
        assert.equal(fetchCalls, 2, 'после stop(); start() новый fetch не блокируется старым');

        assert.equal(await r.checkVersionNow(true), false);
        assert.equal(fetchCalls, 2, 'параллельный вызов в новом запуске не пускает третий fetch');

        // Старый fetch завершается новым build — reload НЕ вызывается и токен нового fetch НЕ сбрасывается.
        deferreds[0].resolve('build-b');
        assert.equal(await p1, false);
        assert.equal(reloads, 0, 'старый fetch из прошлого запуска не перезагружает страницу');

        assert.equal(await r.checkVersionNow(true), false);
        assert.equal(
            fetchCalls,
            2,
            'пока летит новый fetch, параллельный вызов после финала старого не пускает третий fetch'
        );
        scheduler.advanceClock(AUTO_RELOAD_MIN_FETCH_GAP_MS);
        assert.equal(await r.checkVersionNow(false), false);
        assert.equal(fetchCalls, 2);

        deferreds[1].resolve('build-b');
        assert.equal(await p2, true);
        assert.equal(reloads, 1, 'новый fetch перезагружает ровно один раз');
    } finally {
        r.stop();
    }
});
