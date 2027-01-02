import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    CRITICAL_PRELOAD_MAX_BYTES,
    evaluateAssetBudgets,
    measureCriticalPreloadBytes
} from '../../../scripts/check_budgets.mjs';
import { HORDE_AUDIO_RETRY_MS } from '../../../shared/constants.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

type PrefetchMod = typeof import('../../../src/core/hordeAudioPrefetch.ts');
type PreloadMod = typeof import('../../../src/scenes/PreloadScene.ts');
type EffectsMod = typeof import('../../../src/view/effects.ts');
type GameSceneMod = typeof import('../../../src/scenes/GameScene.ts');
type Deps = Parameters<PrefetchMod['createSfxAudioPrefetch']>[0];

const prefMod = await loadSrcModule<PrefetchMod>('src/core/hordeAudioPrefetch.ts');
const preloadMod = await loadSrcModule<PreloadMod>('src/scenes/PreloadScene.ts');
const effectsMod = await loadSrcModule<EffectsMod>('src/view/effects.ts');
const { GameScene } = await loadSrcModule<GameSceneMod>('src/scenes/GameScene.ts');

const rootDir = fileURLToPath(new URL('../../../', import.meta.url));
const { AUDIO_KEYS, CRITICAL_AUDIO_KEYS, DEFERRED_SFX_AUDIO_KEYS } = prefMod;
const { buildSfxPrefetchAudio, createSfxAudioPrefetch, createHtml5AudioPrefetch, resolveAudioBackend } = prefMod;
const { isSfxCached, playServerEventsFeedback } = effectsMod;

function makeTag(locked: string, error: unknown = null): HTMLAudioElement {
    return { dataset: { locked }, error } as unknown as HTMLAudioElement;
}

async function flushTasks(ms = 10): Promise<void> {
    await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

test('buildSfxPrefetchAudio и ключи PreloadScene: 22 фоновых ключа sfx/, 3 критических в sound/, строгое разделение и порядок', () => {
    assert.equal(preloadMod.AUDIO_KEYS, AUDIO_KEYS, 'PreloadScene реэкспортирует тот же AUDIO_KEYS');
    assert.equal(preloadMod.CRITICAL_AUDIO_KEYS, CRITICAL_AUDIO_KEYS);
    assert.equal(AUDIO_KEYS.length, 25);
    assert.equal(CRITICAL_AUDIO_KEYS.length, 3);
    assert.equal(DEFERRED_SFX_AUDIO_KEYS.length, 22);
    assert.deepEqual([...DEFERRED_SFX_AUDIO_KEYS], AUDIO_KEYS.slice(3));

    const items = buildSfxPrefetchAudio('/', 'v1');
    assert.deepEqual(
        items.map((x) => x.key),
        AUDIO_KEYS.slice(3)
    );
    const critSet = new Set<string>(CRITICAL_AUDIO_KEYS);
    assert.equal(items.filter((x) => critSet.has(x.key)).length, 0, 'пересечение с CRITICAL_AUDIO_KEYS пусто');
    for (const item of items) {
        assert.equal(item.url, `/assets/sfx/${item.key}.ogg?v=v1`);
    }
    const sub = buildSfxPrefetchAudio('/gungame', '42');
    assert.equal(sub.length, 22);
    assert.equal(sub[0].url, `/gungame/assets/sfx/${sub[0].key}.ogg?v=42`);
    assert.equal(prefMod.SFX_PREFETCH_AUDIO.length, 22);
    assert.ok(prefMod.SFX_PREFETCH_AUDIO.every((x) => x.url.startsWith('/assets/sfx/')));
});

test('createSfxAudioPrefetch (WebAudio): дедуп параллельных start на общем registry, кэшированные не качаются, isReady только по всем 22', async () => {
    const cache = new Set<string>(['reload']);
    const fetched: string[] = [];
    let decodeCalls = 0;
    const nowMs = 1000;
    const registry: Deps['registry'] = new Map();
    const deps: Deps = {
        fetchBuffer: async (url) => {
            fetched.push(url);
            await new Promise<void>((r) => setTimeout(r, 5));
            return new ArrayBuffer(16);
        },
        decode: async () => {
            decodeCalls++;
            return { buf: true };
        },
        has: (key) => cache.has(key),
        put: (key, decoded) => {
            assert.ok(decoded !== undefined);
            cache.add(key);
        },
        now: () => nowMs,
        registry
    };
    const a = createSfxAudioPrefetch(deps);
    const b = createSfxAudioPrefetch(deps);
    assert.equal(a.isReady(), false);
    a.start();
    b.start();
    a.start();
    assert.equal(fetched.length, 0, 'fetch стартует в микрозадаче, а не синхронно в start()');
    await Promise.resolve();
    assert.equal(fetched.length, 21, 'после микрозадачи все 21 недостающих ключа запущены ровно по разу');
    a.start();
    b.start();
    assert.equal(fetched.length, 21, 'inFlight зарезервирован синхронно: повторные start в полёте дают 0 новых fetch');
    await flushTasks(20);
    assert.equal(fetched.length, 21);
    assert.equal(decodeCalls, 21);
    assert.equal(cache.size, 22, 'reload уже был в кэше, остальные 21 дописаны через put');
    assert.ok(fetched.every((u) => u.includes('/assets/sfx/') && !u.includes('/sound/')));
    assert.equal(a.isReady(), true);
    assert.equal(b.isReady(), true);
    a.start();
    b.start();
    await flushTasks(10);
    assert.equal(fetched.length, 21, 'после заполнения кэша fetch больше не идут');
});

test('createSfxAudioPrefetch: retry упавшего ключа через HORDE_AUDIO_RETRY_MS, изоляция бросающего onError без unhandledRejection', async () => {
    const cache = new Set<string>();
    const fetched: string[] = [];
    const failedKey = 'robot_turn';
    let nowMs = 10_000;
    let failNow = true;
    const errors: unknown[] = [];
    let unhandled = 0;
    const onUnhandled = (): void => {
        unhandled++;
    };
    process.on('unhandledRejection', onUnhandled);
    const registry: Deps['registry'] = new Map();
    const deps: Deps = {
        fetchBuffer: async (url) => {
            const key = /\/assets\/sfx\/(.+)\.ogg/.exec(url)?.[1] ?? '';
            fetched.push(key);
            if (key === failedKey && failNow) throw new Error('network down');
            return new ArrayBuffer(8);
        },
        decode: async () => ({}),
        has: (key) => cache.has(key),
        put: (key) => {
            cache.add(key);
        },
        onError: (err) => {
            errors.push(err);
            throw new Error('onError itself exploded');
        },
        now: () => nowMs,
        registry
    };
    try {
        const p = createSfxAudioPrefetch(deps);
        p.start();
        await flushTasks(15);
        assert.equal(cache.size, 21, '21 соседний ключ закэширован, 1 упал');
        assert.equal(p.isReady(), false);
        assert.equal(errors.length, 1);

        fetched.length = 0;
        p.start();
        await flushTasks(10);
        assert.equal(fetched.length, 0, 'до HORDE_AUDIO_RETRY_MS упавший ключ не перекачивается');

        failNow = false;
        nowMs += HORDE_AUDIO_RETRY_MS;
        p.start();
        await flushTasks(10);
        assert.deepEqual(fetched, [failedKey], 'после HORDE_AUDIO_RETRY_MS перекачан только 1 упавший ключ');
        assert.equal(cache.size, 22);
        assert.equal(p.isReady(), true);
        assert.equal(unhandled, 0, '0 unhandledRejection даже при бросающем onError');
    } finally {
        process.off('unhandledRejection', onUnhandled);
    }
});

test('createSfxAudioPrefetch: stop() одного экземпляра и isCacheAlive=false; общая задача дописывает в живой кэш и видна второму экземпляру', async () => {
    const cache = new Set<string>();
    const nowMs = 5000;
    const registry: Deps['registry'] = new Map();
    const gateControl: { release: () => void } = { release: () => undefined };
    const gate = new Promise<void>((r) => {
        gateControl.release = r;
    });
    const deps: Deps = {
        fetchBuffer: async () => {
            await gate;
            return new ArrayBuffer(4);
        },
        decode: async () => 'audio',
        has: (key) => cache.has(key),
        put: (key) => {
            cache.add(key);
        },
        now: () => nowMs,
        isCacheAlive: () => true,
        registry
    };
    const first = createSfxAudioPrefetch(deps);
    first.start();
    first.stop();
    first.start(); // after stop: strict no-op
    gateControl.release();
    await flushTasks(15);
    assert.equal(
        cache.size,
        22,
        'уже летящая общая задача дописала буферы в живой game cache после stop() первого экземпляра'
    );

    const second = createSfxAudioPrefetch({ ...deps, registry });
    assert.equal(second.isReady(), true);

    // Separate registry with isCacheAlive -> false in flight: writing to the destroyed cache is cancelled.
    const cache2 = new Set<string>();
    let alive2 = true;
    const deps2: Deps = {
        ...deps,
        has: (k) => cache2.has(k),
        put: (k) => {
            cache2.add(k);
        },
        isCacheAlive: () => alive2,
        registry: new Map()
    };
    const third = createSfxAudioPrefetch(deps2);
    third.start();
    alive2 = false;
    await flushTasks(15);
    assert.equal(cache2.size, 0, 'при isCacheAlive() === false put не выполняется');
    third.stop();
});

test('isSfxCached: ветки моков без cache, WebAudio AudioBuffer и HTML5 массивов тегов (locked/error)', () => {
    assert.equal(isSfxCached({}, 'a'), true, 'старый тестовый адаптер без свойства cache → true');
    assert.equal(isSfxCached({ cache: null }, 'a'), false);
    assert.equal(isSfxCached({ cache: {} }, 'a'), false);
    assert.equal(isSfxCached({ cache: { audio: { exists: () => false } } }, 'a'), false);
    assert.equal(
        isSfxCached({ cache: { audio: { exists: () => true } } }, 'a'),
        true,
        'cache без get → true по exists'
    );
    assert.equal(isSfxCached({ cache: { audio: { exists: () => true, get: () => ({ byteLength: 1 }) } } }, 'a'), true);
    assert.equal(isSfxCached({ cache: { audio: { exists: () => true, get: () => null } } }, 'a'), false);
    assert.equal(isSfxCached({ cache: { audio: { exists: () => true, get: () => [] } } }, 'a'), false);
    assert.equal(
        isSfxCached({ cache: { audio: { exists: () => true, get: () => [makeTag('true')] } } }, 'a'),
        false,
        'HTML5 тег ещё locked → false'
    );
    assert.equal(
        isSfxCached({ cache: { audio: { exists: () => true, get: () => [makeTag('false')] } } }, 'a'),
        true,
        'HTML5 тег разблокирован → true'
    );
    assert.equal(
        isSfxCached({ cache: { audio: { exists: () => true, get: () => [makeTag('false', new Error('bad'))] } } }, 'a'),
        false,
        'HTML5 тег с ошибкой → false'
    );
});

test('playServerEventsFeedback и GameScene.playSfx при отсутствии SFX в кэше молчат без исключений, но FX/вспышка/тряска работают', () => {
    const played: string[] = [];
    const flashes: string[] = [];
    let shakes = 0;
    let sprites = 0;
    const fakeScene = {
        cache: {
            audio: {
                exists: () => false,
                get: () => undefined
            }
        },
        sound: {
            play(key: string) {
                played.push(key);
            }
        },
        add: {
            sprite() {
                sprites++;
                const obj = {
                    setScale: () => obj,
                    setDepth: () => obj,
                    once: () => obj,
                    play: () => obj,
                    destroy: () => {}
                };
                return obj;
            }
        },
        cameras: {
            main: { worldView: { x: 0, y: 0, width: 5000, height: 5000, contains: () => true }, shake: () => shakes++ }
        }
    } as unknown as Parameters<typeof playServerEventsFeedback>[0];
    const flash = {
        createShotFlash: (x: number) => flashes.push(String(x))
    } as unknown as Parameters<typeof playServerEventsFeedback>[4];

    playServerEventsFeedback(
        fakeScene,
        [
            { type: 'playerShot', playerId: 'other', x: 100, y: 100, angle: 0, weaponId: 'rifle' },
            { type: 'explosion', id: 'barrel-1', kind: 'barrel', x: 100, y: 100, radius: 200 }
        ],
        { x: 110, y: 110 },
        'me',
        flash,
        () => {}
    );
    assert.equal(played.length, 0, '0 вызовов scene.sound.play при отсутствии ключей в кэше');
    assert.ok(flashes.length > 0, 'вспышка createShotFlash всё равно сработала');
    assert.equal(sprites, 1, 'спрайт взрыва создан');
    assert.ok(shakes > 0, 'тряска камеры сработала');

    // GameScene.playSfx (including reload): silent until the key is cached, then plays after adding the AudioBuffer.
    const gsPlayed: Array<{ key: string; volume?: number }> = [];
    const buffers = new Map<string, unknown>();
    const gsMock = Object.assign(Object.create(GameScene.prototype) as object, {
        volumes: { sfx: 100, music: 100 },
        cache: {
            audio: {
                exists: (k: string) => buffers.has(k),
                get: (k: string) => buffers.get(k)
            }
        },
        sound: {
            play: (key: string, opts?: { volume?: number }) => {
                gsPlayed.push({ key, volume: opts?.volume });
            }
        }
    });
    const playSfxFn = (GameScene.prototype as unknown as { playSfx(k: string, o?: { volume?: number }): void }).playSfx;
    playSfxFn.call(gsMock, 'reload');
    playSfxFn.call(gsMock, 'robot_step');
    assert.equal(gsPlayed.length, 0, 'playSfx молчит до загрузки reload/robot_step');
    buffers.set('reload', { duration: 1 });
    playSfxFn.call(gsMock, 'reload');
    assert.equal(gsPlayed.length, 1);
    assert.equal(gsPlayed[0].key, 'reload');
});

type MockTag = { dataset: { locked: string }; error: unknown };

function makeHtml5Cache(initial: string[] = [], lockedInitially = false) {
    const store = new Map<string, MockTag[]>();
    for (const k of initial) store.set(k, [{ dataset: { locked: lockedInitially ? 'true' : 'false' }, error: null }]);
    return {
        store,
        api: {
            exists: (k: string) => store.has(k),
            get: (k: string) => store.get(k)
        }
    };
}

function makeMockLoader() {
    const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
    const audioCalls: Array<{ key: string; url: string }> = [];
    let startCalls = 0;
    let externalLoading = false;
    const loader = {
        audio(key: string, url: string) {
            audioCalls.push({ key, url });
            return loader;
        },
        start() {
            startCalls++;
            return loader;
        },
        isLoading: () => externalLoading,
        on(event: string, fn: (...args: unknown[]) => void) {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event)?.add(fn);
            return loader;
        },
        off(event: string, fn: (...args: unknown[]) => void) {
            listeners.get(event)?.delete(fn);
            return loader;
        },
        emit(event: string, ...args: unknown[]) {
            for (const fn of listeners.get(event) ?? []) fn(...args);
        },
        count(event: string) {
            return listeners.get(event)?.size ?? 0;
        }
    };
    return {
        loader,
        audioCalls,
        get startCalls() {
            return startCalls;
        },
        setExternalLoading(v: boolean) {
            externalLoading = v;
        }
    };
}

test('createHtml5AudioPrefetch: пакетная очередь loader без fetch, busy, чужой loader, locked-теги до/после unlock, loaderror retry по 1 ключу, stop снимает слушателей', () => {
    const items = buildSfxPrefetchAudio('/', 'v1');
    const cache = makeHtml5Cache(['reload'], true);
    const { loader, audioCalls } = makeMockLoader();
    let nowMs = 1000;
    const shared = { busy: false };
    const prefetch = createHtml5AudioPrefetch(items, {
        loader,
        has: cache.api.exists,
        isPlayable: (k) =>
            isSfxCached({ cache: { audio: cache.api } } as unknown as Parameters<typeof isSfxCached>[0], k),
        shared,
        now: () => nowMs
    });

    // reload is cached but locked: do NOT enqueue it again; isReady stays false until unlock.
    prefetch.start();
    assert.equal(
        audioCalls.length,
        21,
        '21 отсутствующий ключ поставлен в очередь, уже кэшированный reload не поставлен'
    );
    assert.equal(shared.busy, true);
    assert.equal(loader.count('loaderror'), 1);
    assert.equal(loader.count('complete'), 1);
    assert.equal(prefetch.isReady(), false);
    assert.equal(isSfxCached({ cache: { audio: cache.api } } as never, 'reload'), false);

    // Repeated start while busy does not duplicate the batch.
    prefetch.start();
    assert.equal(audioCalls.length, 21);

    // Simulate batch completion: 21 new keys are cached, but all touch tags remain locked.
    for (const a of audioCalls) {
        cache.store.set(a.key, [{ dataset: { locked: 'true' }, error: null }]);
    }
    loader.emit('complete');
    assert.equal(shared.busy, false, 'busy снят на complete');
    assert.equal(loader.count('loaderror'), 0, 'слушатели сняты на complete');
    assert.equal(loader.count('complete'), 0);
    assert.equal(
        prefetch.isReady(),
        false,
        'готовность для play требует разблокированных тегов, не просто cache.exists'
    );

    // After a user gesture Phaser unlocks the tags; readiness follows without re-enqueueing.
    for (const tags of cache.store.values()) tags[0].dataset.locked = 'false';
    assert.equal(prefetch.isReady(), true);
    assert.equal(isSfxCached({ cache: { audio: cache.api } } as never, 'reload'), true);
    prefetch.start();
    assert.equal(audioCalls.length, 21, 'locked-теги в кэше повторно не ставятся в очередь');

    // A loader already running elsewhere is not restarted.
    cache.store.delete('impact_metal');
    const m = makeMockLoader();
    m.setExternalLoading(true);
    const other = createHtml5AudioPrefetch(items.slice(0, 2), {
        loader: m.loader,
        has: cache.api.exists,
        isPlayable: (k) => cache.api.exists(k)
    });
    other.start();
    assert.equal(m.audioCalls.length, 0);
    assert.equal(m.startCalls, 0);
    other.stop();

    // loaderror and retry affect exactly one key after HORDE_AUDIO_RETRY_MS.
    const c2 = makeHtml5Cache(items.slice(0, 21).map((i) => i.key));
    const m2 = makeMockLoader();
    const p2 = createHtml5AudioPrefetch(items, {
        loader: m2.loader,
        has: c2.api.exists,
        isPlayable: (k) => c2.api.exists(k),
        now: () => nowMs
    });
    const lastKey = items[21].key; // robot_turn
    p2.start();
    assert.deepEqual(m2AudioKeys(m2), [lastKey], 'ставится в очередь только 1 отсутствующий ключ');
    m2.loader.emit('loaderror', { key: 'someone-else' }); // unrelated loaderror is ignored
    m2.loader.emit('loaderror', { key: lastKey });
    m2.loader.emit('complete');
    assert.equal(p2.isReady(), false);
    m2AudioReset(m2);
    nowMs += HORDE_AUDIO_RETRY_MS - 1;
    p2.start();
    assert.equal(m2AudioKeys(m2).length, 0, 'до истечения HORDE_AUDIO_RETRY_MS повтора нет');
    nowMs += 1;
    p2.start();
    assert.deepEqual(m2AudioKeys(m2), [lastKey], 'после кулдауна перезапрошен ровно 1 упавший ключ');
    // Unsupported format: complete without a cached key is also an error with cooldown.
    m2.loader.emit('complete');
    p2.stop();
    assert.equal(m2.loader.count('loaderror'), 0);
    assert.equal(m2.loader.count('complete'), 0);
    m2AudioReset(m2);
    nowMs += HORDE_AUDIO_RETRY_MS;
    p2.start();
    assert.equal(m2AudioKeys(m2).length, 0, 'после stop() start() — строгий no-op');
});

function m2AudioKeys(m: ReturnType<typeof makeMockLoader>): string[] {
    return m.audioCalls.map((a) => a.key);
}
function m2AudioReset(m: ReturnType<typeof makeMockLoader>): void {
    m.audioCalls.length = 0;
}

test('GameScene: бэкенд resolveAudioBackend, NoAudio без fetch/loader, WebAudio fetch+decode+put в cache.audio, HTML5 очередь через load и lobby update tick', async () => {
    assert.equal(resolveAudioBackend({ noAudio: true }, { webAudio: true, audioData: true }), 'noaudio');
    assert.equal(resolveAudioBackend({}, { webAudio: false, audioData: false }), 'noaudio');
    assert.equal(resolveAudioBackend({}, { webAudio: true, audioData: true }), 'webaudio');
    assert.equal(resolveAudioBackend({ disableWebAudio: true }, { webAudio: true, audioData: true }), 'html5');
    assert.equal(resolveAudioBackend({}, { webAudio: false, audioData: true }), 'html5');

    // 1. NoAudio: no fetch or this.load.audio/start, both fields null, lobby update downloads nothing.
    let fetchCalls = 0;
    const origFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
        fetchCalls++;
        return { ok: true, arrayBuffer: async () => new ArrayBuffer(4) } as unknown as Response;
    }) as typeof fetch;
    try {
        const loadMock = makeMockLoader();
        const noAudioMock = Object.assign(Object.create(GameScene.prototype) as object, {
            game: { config: { audio: { noAudio: true } }, device: { audio: { webAudio: true, audioData: true } } },
            sound: { context: {} },
            cache: { audio: makeHtml5Cache().api },
            load: loadMock.loader,
            volumes: { sfx: 100, music: 100 },
            hordeAudioPrefetchLastKickMs: 0,
            html5PrefetchShared: { busy: false }
        }) as Record<string, unknown>;
        const setupFn = (GameScene.prototype as unknown as { setupBackgroundAudioPrefetch(): void })
            .setupBackgroundAudioPrefetch;
        setupFn.call(noAudioMock);
        assert.equal(noAudioMock.hordeAudioPrefetch, null);
        assert.equal(noAudioMock.sfxAudioPrefetch, null);
        assert.equal(fetchCalls, 0);
        assert.equal(loadMock.audioCalls.length, 0);
        assert.equal(loadMock.startCalls, 0);

        // 2. WebAudio: real GameScene dependencies fetch 2 horde tracks + 22 SFX (the 3 critical sounds are already cached).
        const cacheStore = new Map<string, unknown>();
        for (const k of CRITICAL_AUDIO_KEYS) cacheStore.set(k, { critical: true });
        const audioCache = {
            exists: (k: string) => cacheStore.has(k),
            get: (k: string) => cacheStore.get(k),
            add: (k: string, v: unknown) => {
                cacheStore.set(k, v);
            }
        };
        const decodedUrls: string[] = [];
        globalThis.fetch = (async (url: string) => {
            fetchCalls++;
            decodedUrls.push(String(url));
            return { ok: true, arrayBuffer: async () => new ArrayBuffer(8) } as unknown as Response;
        }) as typeof fetch;
        const waMock = Object.assign(Object.create(GameScene.prototype) as object, {
            game: { config: { audio: {} }, device: { audio: { webAudio: true, audioData: true } } },
            sound: {
                context: {
                    state: 'running',
                    decodeAudioData: async (b: ArrayBuffer) => ({ bytes: b.byteLength })
                }
            },
            cache: { audio: audioCache },
            volumes: { sfx: 100, music: 100 },
            hordeAudioPrefetchLastKickMs: 0,
            html5PrefetchShared: { busy: false }
        }) as Record<string, unknown>;
        setupFn.call(waMock);
        await flushTasks(15);
        assert.equal(fetchCalls, 24, 'скачаны ровно 2 музыки хорды + 22 фоновых SFX');
        assert.equal(decodedUrls.filter((u) => u.includes('/assets/sfx/')).length, 22);
        assert.equal(
            decodedUrls.filter((u) => u.includes('/assets/sound/')).length,
            0,
            'ни один файл из sound/ фоном не запрашивается'
        );
        assert.equal(
            cacheStore.size,
            27,
            '3 критических + 22 фоновых SFX + 2 ключа музыки хорды = 27 записей в cache.audio'
        );
        assert.ok(
            AUDIO_KEYS.every((k) => cacheStore.has(k)),
            'все 25 AUDIO_KEYS в cache.audio'
        );
        assert.equal((waMock.hordeAudioPrefetch as { isReady(): boolean }).isReady(), true);
        assert.equal((waMock.sfxAudioPrefetch as { isReady(): boolean }).isReady(), true);
        (waMock.hordeAudioPrefetch as { stop(): void }).stop();
        (waMock.sfxAudioPrefetch as { stop(): void }).stop();

        // 3. HTML5 through GameScene: both lists use local this.load.audio + load.start without fetch.
        fetchCalls = 0;
        const hCache = makeHtml5Cache([...CRITICAL_AUDIO_KEYS]);
        const hLoad = makeMockLoader();
        const hMock = Object.assign(Object.create(GameScene.prototype) as object, {
            game: { config: { audio: {} }, device: { audio: { webAudio: false, audioData: true } } },
            sound: { locked: false },
            cache: { audio: hCache.api },
            load: hLoad.loader,
            volumes: { sfx: 100, music: 100 },
            hordeAudioPrefetchLastKickMs: 0,
            html5PrefetchShared: { busy: false }
        }) as Record<string, unknown>;
        setupFn.call(hMock);
        assert.equal(fetchCalls, 0, 'HTML5 путь не использует fetch/decode');
        assert.equal(
            hLoad.audioCalls.length,
            24,
            'единый пакет 22 SFX + 2 хорды поставлен сразу целиком при первом start()'
        );
        assert.equal(hLoad.startCalls, 1, 'на пакет вызван ровно один load.start()');
        const queuedKeysNow = hLoad.audioCalls.map((a) => a.key);
        assert.ok(
            !queuedKeysNow.some((k) => CRITICAL_AUDIO_KEYS.includes(k as never)),
            'критические 3 не перекачиваются'
        );
        for (const a of hLoad.audioCalls) hCache.store.set(a.key, [{ dataset: { locked: 'false' }, error: null }]);
        hLoad.loader.emit('complete');
        assert.equal(
            (hMock.sfxAudioPrefetch as { isReady(): boolean }).isReady(),
            true,
            'все 22 SFX готовы после пакета'
        );
        assert.equal(
            (hMock.hordeAudioPrefetch as { isReady(): boolean }).isReady(),
            true,
            '2 ключа хорды готовы после пакета'
        );

        // Lobby update calls kickBackgroundAudioPrefetch before the early return (after HORDE_AUDIO_RETRY_MS).
        let sfxStarts = 0;
        let hordeStarts = 0;
        hMock.hordeAudioPrefetch = {
            isReady: () => true,
            start: () => {
                hordeStarts++;
            },
            stop() {}
        };
        hMock.sfxAudioPrefetch = {
            isReady: () => false,
            start: () => {
                sfxStarts++;
            },
            stop() {}
        };
        hMock.hordeAudioPrefetchLastKickMs = performance.now() - HORDE_AUDIO_RETRY_MS - 50;
        let lobbyUpdates = 0;
        const lobbyInput = {
            update() {},
            readLobbyRaw: () => ({ backspace: false })
        };
        Object.assign(hMock, {
            inputManager: lobbyInput,
            lobbyMenu: {},
            updateLobby: () => {
                lobbyUpdates++;
            }
        });
        (GameScene.prototype.update as (t: number, d: number) => void).call(hMock, 0, 16);
        assert.equal(lobbyUpdates, 1);
        assert.equal(hordeStarts, 0, 'готовый список хорды не стартует повторно');
        assert.equal(sfxStarts, 1, 'незавершённый список SFX получил start прямо из лобби');
        hMock.hordeAudioPrefetch = null;
        hMock.sfxAudioPrefetch = null;
    } finally {
        globalThis.fetch = origFetch;
    }
});

test('Бюджет: огромная папка sfx/ (50 МиБ sparse) не входит в criticalPreloadBytes и не валит evaluateAssetBudgets', () => {
    assert.ok(rootDir.endsWith('/'));
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sfx-budget-test-'));
    try {
        for (const sub of ['sound', 'sfx', 'ui', 'font', 'texture']) {
            fs.mkdirSync(path.join(tmpRoot, 'public/assets', sub), { recursive: true });
        }
        fs.writeFileSync(path.join(tmpRoot, 'public/assets/sound/shot.ogg'), Buffer.alloc(100));
        const bigPath = path.join(tmpRoot, 'public/assets/sfx/big.ogg');
        const fd = fs.openSync(bigPath, 'w');
        try {
            fs.ftruncateSync(fd, 50 * 1024 * 1024);
        } finally {
            fs.closeSync(fd);
        }
        assert.equal(measureCriticalPreloadBytes(tmpRoot), 100, 'sfx/ 50 МиБ не входит в критический предагруз');
        const res = evaluateAssetBudgets({
            criticalPreloadBytes: measureCriticalPreloadBytes(tmpRoot),
            sfxDirBytes: 50 * 1024 * 1024,
            soundDirBytes: 100,
            gunsImageBytes: 1000,
            initialJsGzipBytes: 1024,
            jsFileCount: 1,
            wavInDistCount: 0,
            atlasInDistCount: 0
        });
        assert.deepEqual(res, { ok: true, failures: [] });
        assert.equal(CRITICAL_PRELOAD_MAX_BYTES, 4_194_304);
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});
