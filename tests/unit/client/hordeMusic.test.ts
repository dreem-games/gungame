// oxlint-disable no-await-in-loop
// Rapid scene restart sequences sharing one registry run strictly sequentially.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
    CRITICAL_PRELOAD_MAX_BYTES,
    INITIAL_JS_GZIP_MAX_BYTES,
    evaluateAssetBudgets,
    measureBudgets,
    measureCriticalPreloadBytes
} from '../../../scripts/check_budgets.mjs';
import { MUSIC_SPECS, checkPackedMusic } from '../../../scripts/pack_music.mjs';
import { readVorbisStreamInfo } from '../../../scripts/pack_sfx.mjs';
import { HORDE_AUDIO_RETRY_MS, HORDE_MUSIC_DURATION_MS, HORDE_ROAR_DELAY_MS } from '../../../shared/constants.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

type PreloadModule = typeof import('../../../src/scenes/PreloadScene.ts');
const preloadModule = await loadSrcModule<PreloadModule>('src/scenes/PreloadScene.ts');
type HordeAudioPrefetchRegistry = Map<string, { inFlight: Promise<void> | null; lastErrorAtMs: number | null }>;
type PrefetchDeps = Parameters<typeof import('../../../src/core/hordeAudioPrefetch.ts').createHordeAudioPrefetch>[0];
const { HORDE_PREFETCH_AUDIO, buildHordePrefetchAudio, createHordeAudioPrefetch } = await loadSrcModule<
    typeof import('../../../src/core/hordeAudioPrefetch.ts')
>('src/core/hordeAudioPrefetch.ts');
const { initialHordeMusicState, stepHordeMusic } =
    await loadSrcModule<typeof import('../../../src/view/effects.ts')>('src/view/effects.ts');

const rootDir = fileURLToPath(new URL('../../../', import.meta.url));
const MUSIC_KEY = 'horde_music';
const ROAR_KEY = 'horde_roar';

test('PreloadScene.preload: грузит только 3 критических выстрела и 36 текстур; остальные 22 SFX — фоном', () => {
    const { PreloadScene, AUDIO_KEYS, CRITICAL_AUDIO_KEYS } = preloadModule;
    assert.equal(AUDIO_KEYS.length, 25, 'AUDIO_KEYS содержит 25 ключей SFX (23 прежних + 2 робота)');
    assert.equal(CRITICAL_AUDIO_KEYS.length, 3);
    assert.deepEqual([...CRITICAL_AUDIO_KEYS], ['rifle_shot_sound', 'smg_shot_sound', 'shotgun_shot_sound']);
    assert.deepEqual(AUDIO_KEYS.slice(0, 23), [
        'rifle_shot_sound',
        'smg_shot_sound',
        'shotgun_shot_sound',
        'reload',
        'empty_gun_shot',
        'barrel_explosion',
        'death',
        'damage_1',
        'damage_2',
        'dash_1',
        'dash_2',
        'zombie_growl',
        'zombie_scream',
        'impact_flesh',
        'impact_metal',
        'impact_wood',
        'impact_concrete',
        'boss_step',
        'boss_dodge',
        'boss_roar',
        'boss_heart_ok',
        'boss_heart_high',
        'boss_heart_fire'
    ]);
    assert.deepEqual(AUDIO_KEYS.slice(23), ['robot_step', 'robot_turn']);

    const audioCalls: { key: string; url: string }[] = [];
    const atlasCalls: string[] = [];
    const imageCalls: string[] = [];
    let loadErrorSubscribed = false;
    const mockLoad = {
        on(event: string) {
            if (event === 'loaderror') loadErrorSubscribed = true;
            return mockLoad;
        },
        atlas(key: string) {
            atlasCalls.push(key);
            return mockLoad;
        },
        image(key: string) {
            imageCalls.push(key);
            return mockLoad;
        },
        audio(key: string, url: string) {
            audioCalls.push({ key, url });
            return mockLoad;
        }
    };
    const fakeThis = { load: mockLoad, loadFailed: true };
    PreloadScene.prototype.preload.call(fakeThis as unknown as InstanceType<typeof PreloadScene>);

    assert.equal(loadErrorSubscribed, true);
    assert.deepEqual(
        audioCalls.map((c) => c.key),
        [...CRITICAL_AUDIO_KEYS],
        'через load.audio проходят ровно 3 критических ключа CRITICAL_AUDIO_KEYS'
    );
    assert.equal(audioCalls.length, 3);
    for (const call of audioCalls) {
        assert.match(
            call.url,
            new RegExp(`^/assets/sound/${call.key}\\.ogg\\?v=`),
            `${call.key} грузится из /assets/sound/`
        );
    }
    const deferredKeys = AUDIO_KEYS.slice(3);
    assert.ok(
        !audioCalls.some((c) => (deferredKeys as readonly string[]).includes(c.key)),
        'ни один из 22 фоновых SFX не блокирует PreloadScene'
    );
    assert.ok(!audioCalls.some((c) => c.key === MUSIC_KEY || c.key === ROAR_KEY));
    assert.ok(
        !audioCalls.some(
            (c) => c.url.includes('/music/') || c.url.includes('horde_battle') || c.url.includes('horde_roar')
        )
    );
    assert.deepEqual(atlasCalls, ['hero', 'level1', 'explosion', 'projectiles', 'guns']);
    assert.equal(imageCalls.length, 36);
    assert.deepEqual(imageCalls, [
        'zombie-torso',
        'zombie-arm-u',
        'zombie-arm-l',
        'zombie-head',
        'zombie-corpse-1',
        'zombie-corpse-2',
        'zombie-boss-torso',
        'zombie-boss-head',
        'zombie-boss-arm-u',
        'zombie-boss-arm-l',
        'zombie-boss-leg',
        'robot-boss-torso-ok',
        'robot-boss-torso-dmg',
        'robot-boss-head',
        'robot-boss-arm-l-ok',
        'robot-boss-arm-l-dmg',
        'robot-boss-arm-r-ok',
        'robot-boss-arm-r-dmg',
        'robot-boss-leg',
        'zombie-b-torso',
        'zombie-b-head',
        'zombie-b-arm-u',
        'zombie-b-arm-l',
        'zombie-b-corpse-1',
        'zombie-b-corpse-2',
        'zombie-c-torso',
        'zombie-c-head-a',
        'zombie-c-head-b',
        'zombie-c-head-h',
        'zombie-c-arm-u',
        'zombie-c-arm-l',
        'zombie-c-corpse-1',
        'zombie-c-corpse-2',
        'zombie-leg',
        'zombie-helmet',
        'grenade-box'
    ]);
});

interface Deferred<T> {
    promise: Promise<T>;
    resolve: (value: T) => void;
    reject: (err: unknown) => void;
}

function deferred<T>(): Deferred<T> {
    let resolve!: (value: T) => void;
    let reject!: (err: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
}

async function flushMicrotasks(times = 8): Promise<void> {
    let chain = Promise.resolve();
    for (let i = 0; i < times; i++) chain = chain.then(() => undefined);
    await chain;
}

test('hordeAudioPrefetch: start() запускает фоновую загрузку сразу без блокировки, идемпотентен, isReady по обоим ключам, кэшированное не качает', async () => {
    const fetchedUrls: string[] = [];
    const puts: { key: string; decoded: unknown }[] = [];
    const cache = new Set<string>();
    const fetches = new Map<string, Deferred<ArrayBuffer>>();
    const decodes = new Map<string, Deferred<unknown>>();

    const prefetch = createHordeAudioPrefetch({
        fetchBuffer: (url) => {
            fetchedUrls.push(url);
            const d = deferred<ArrayBuffer>();
            fetches.set(url, d);
            return d.promise;
        },
        decode: (buf) => {
            const d = deferred<unknown>();
            decodes.set(new TextDecoder().decode(buf), d);
            return d.promise;
        },
        has: (key) => cache.has(key),
        put: (key, decoded) => {
            cache.add(key);
            puts.push({ key, decoded });
        },
        registry: new Map()
    });

    const t0 = performance.now();
    prefetch.start();
    const startCallMs = performance.now() - t0;
    assert.ok(startCallMs < 50, 'start() не блокирует вызывающий код ожиданием сети');
    await flushMicrotasks(3);
    assert.deepEqual(
        fetchedUrls,
        HORDE_PREFETCH_AUDIO.map((x) => x.url),
        'оба fetch запущены сразу фоном при start()'
    );
    assert.equal(HORDE_PREFETCH_AUDIO[0].url, '/assets/music/horde_battle.ogg?v=test');
    assert.equal(HORDE_PREFETCH_AUDIO[1].url, '/assets/music/horde_roar.ogg?v=test');
    assert.deepEqual(buildHordePrefetchAudio('/gungame', 'b42'), [
        { key: MUSIC_KEY, url: '/gungame/assets/music/horde_battle.ogg?v=b42' },
        { key: ROAR_KEY, url: '/gungame/assets/music/horde_roar.ogg?v=b42' }
    ]);

    prefetch.start();
    await flushMicrotasks(3);
    assert.equal(fetchedUrls.length, 2, 'повторный start() в полёте не дублирует сетевые запросы');
    assert.equal(prefetch.isReady(), false);
    assert.equal(puts.length, 0);

    fetches.get(HORDE_PREFETCH_AUDIO[0].url)!.resolve(new TextEncoder().encode('music-bin').buffer);
    await flushMicrotasks(4);
    assert.equal(puts.length, 0, 'до завершения decode в кэш ничего не пишется');
    decodes.get('music-bin')!.resolve({ tag: 'music-audio-buffer' });
    await flushMicrotasks(4);
    assert.equal(puts.length, 1);
    assert.equal(puts[0].key, MUSIC_KEY);
    assert.equal(prefetch.isReady(), false, 'один ключ в кэше ещё не даёт готовность');

    fetches.get(HORDE_PREFETCH_AUDIO[1].url)!.resolve(new TextEncoder().encode('roar-bin').buffer);
    await flushMicrotasks(4);
    decodes.get('roar-bin')!.resolve({ tag: 'roar-audio-buffer' });
    await flushMicrotasks(4);
    assert.equal(puts.length, 2);
    assert.equal(prefetch.isReady(), true, 'isReady true только при обоих ключах в кэше');

    const secondFetches: string[] = [];
    const p2 = createHordeAudioPrefetch({
        fetchBuffer: async (url) => {
            secondFetches.push(url);
            return new ArrayBuffer(4);
        },
        decode: async () => ({}),
        has: (key) => cache.has(key),
        put: () => {},
        registry: new Map()
    });
    p2.start();
    await flushMicrotasks(4);
    assert.equal(secondFetches.length, 0, 'оба ключа уже в кэше — сетевых fetch нет');
});

test('hordeAudioPrefetch: ошибки fetch/decode гасятся через onError без unhandledRejection; общая задача переживает stop(), мёртвый кэш защищён', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
        const errors: unknown[] = [];
        const puts: string[] = [];
        const dMusicFetch = deferred<ArrayBuffer>();
        const dRoarFetch = deferred<ArrayBuffer>();
        let roarDecodeReject!: (err: unknown) => void;
        const roarDecodePromise = new Promise<unknown>((_, rej) => {
            roarDecodeReject = rej;
        });

        const prefetch = createHordeAudioPrefetch({
            fetchBuffer: (url) => (url.includes('battle') ? dMusicFetch.promise : dRoarFetch.promise),
            decode: async (buf) => {
                const tag = new TextDecoder().decode(buf);
                if (tag === 'roar-bad') return roarDecodePromise;
                return { decoded: tag };
            },
            has: () => false,
            put: (key) => {
                puts.push(key);
            },
            onError: (err) => {
                errors.push(err);
            },
            registry: new Map()
        });
        prefetch.start();

        dMusicFetch.reject(new Error('network offline battle'));
        await flushMicrotasks(6);
        assert.equal(errors.length, 1, 'ошибка fetch ушла в onError');

        dRoarFetch.resolve(new TextEncoder().encode('roar-bad').buffer);
        await flushMicrotasks(4);
        roarDecodeReject(new Error('decode failed'));
        await flushMicrotasks(8);
        assert.equal(errors.length, 2, 'ошибка decode ушла в onError');
        assert.equal(puts.length, 0, 'при ошибках put не вызывался');

        // New stop() semantics: stop() only prevents THIS instance from starting new tasks, but an in-flight
        // shared task survives a scene restart and writes its result to shared game.cache.audio exactly once.
        const lateD = deferred<ArrayBuffer>();
        const latePuts: string[] = [];
        const lateFetches: string[] = [];
        let lateDecodes = 0;
        const lateCache = new Set<string>();
        const sharedReg: HordeAudioPrefetchRegistry = new Map();
        const makeLateDeps = (): PrefetchDeps => ({
            fetchBuffer: (url) => {
                lateFetches.push(url);
                return lateD.promise;
            },
            decode: async () => {
                lateDecodes++;
                return { tag: 'decoded-late' };
            },
            has: (key) => lateCache.has(key),
            put: (key) => {
                lateCache.add(key);
                latePuts.push(key);
            },
            registry: sharedReg
        });
        const pStop = createHordeAudioPrefetch(makeLateDeps());
        pStop.start();
        await flushMicrotasks(3); // fetch already started before stop()
        assert.equal(lateFetches.length, 2, 'обе фоновые загрузки стартовали до stop()');
        pStop.stop();
        pStop.start(); // after stop(), another start() on the same instance is a strict no-op

        // Replace fetch so both URLs return their own promise; here lateD is shared, so the 2 keys decode separately:
        lateD.resolve(new ArrayBuffer(8));
        await flushMicrotasks(10);
        assert.equal(
            latePuts.length,
            2,
            'общая задача после stop() сцены дописала оба ключа в общий cache.audio ровно по 1 разу'
        );
        assert.equal(lateDecodes, 2);

        pStop.start();
        await flushMicrotasks(4);
        assert.equal(
            lateFetches.length,
            2,
            'экземпляр после stop() не запускает новых fetch даже при повторном start()'
        );

        // New scene with the same shared registry/cache: keys are already cached, so no fetch or decode, and isReady is immediately true.
        let nextFetches = 0;
        let nextDecodes = 0;
        const pNext = createHordeAudioPrefetch({
            fetchBuffer: async () => {
                nextFetches++;
                return new ArrayBuffer(4);
            },
            decode: async () => {
                nextDecodes++;
                return {};
            },
            has: (key) => lateCache.has(key),
            put: () => {
                throw new Error('put не должен вызываться для закэшированных ключей');
            },
            registry: sharedReg
        });
        pNext.start();
        assert.equal(pNext.isReady(), true, 'новый экземпляр видит оба ключа в общем кэше сразу');
        await flushMicrotasks(4);
        assert.equal(nextFetches, 0, 'новая сцена не качает уже закэшированное');
        assert.equal(nextDecodes, 0, 'новая сцена не декодирует уже закэшированное');

        // Destroyed Phaser.Game (isCacheAlive: false): no fetch or put; if the game dies during fetch, put is also zero.
        let deadPuts = 0;
        let deadFetches = 0;
        const pDeadNow = createHordeAudioPrefetch({
            fetchBuffer: async () => {
                deadFetches++;
                return new ArrayBuffer(4);
            },
            decode: async () => ({}),
            has: () => false,
            put: () => {
                deadPuts++;
            },
            isCacheAlive: () => false,
            registry: new Map()
        });
        pDeadNow.start();
        await flushMicrotasks(6);
        assert.equal(deadFetches, 0);
        assert.equal(deadPuts, 0);

        let aliveNow = true;
        const lateFlightPuts: string[] = [];
        const flightD = deferred<ArrayBuffer>();
        const pDiesInFlight = createHordeAudioPrefetch({
            fetchBuffer: () => flightD.promise,
            decode: async () => {
                throw new Error('decode не должен вызываться после смерти игры');
            },
            has: () => false,
            put: (key) => lateFlightPuts.push(key),
            isCacheAlive: () => aliveNow,
            registry: new Map()
        });
        pDiesInFlight.start();
        await flushMicrotasks(3);
        aliveNow = false; // game.destroy() occurred while fetch was in flight
        flightD.resolve(new ArrayBuffer(8));
        await flushMicrotasks(6);
        assert.equal(lateFlightPuts.length, 0, 'после уничтожения игры в полёте fetch поздний put не вызывается');

        assert.deepEqual(unhandled, [], 'ни одного unhandledRejection за весь сценарий');
    } finally {
        process.off('unhandledRejection', onUnhandled);
    }
});

test('P1 prefetch ретрай после временного сбоя fetch: per-key кулдаун HORDE_AUDIO_RETRY_MS, кэшированный соседний ключ не качается, без unhandledRejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
        let clock = 10_000;
        let battleFetches = 0;
        let roarFetches = 0;
        const decodes: string[] = [];
        const puts: string[] = [];
        const errors: unknown[] = [];
        const cache = new Set<string>();

        const prefetch = createHordeAudioPrefetch({
            fetchBuffer: async (url) => {
                if (url.includes('horde_battle')) {
                    battleFetches++;
                    if (battleFetches === 1) throw new Error('HTTP 503 временно (аналог !res.ok)');
                    return new TextEncoder().encode('battle-ok').buffer;
                }
                roarFetches++;
                return new TextEncoder().encode('roar-ok').buffer;
            },
            decode: async (buf) => {
                const tag = new TextDecoder().decode(buf);
                decodes.push(tag);
                return { tag };
            },
            has: (key) => cache.has(key),
            put: (key) => {
                cache.add(key);
                puts.push(key);
            },
            onError: (err) => errors.push(err),
            now: () => clock,
            registry: new Map()
        });

        prefetch.start();
        await flushMicrotasks(10);
        assert.equal(battleFetches, 1, 'первый fetch battle выполнен');
        assert.equal(roarFetches, 1, 'roar скачан с первой попытки');
        assert.equal(errors.length, 1, 'ошибка fetch вызвала onError один раз');
        assert.equal(cache.has(ROAR_KEY), true, 'roar уже в кэше');
        assert.equal(cache.has(MUSIC_KEY), false, 'battle после ошибки в кэше отсутствует');
        assert.equal(prefetch.isReady(), false);

        // Retry immediately: cooldown is still active, so no new fetch should occur.
        prefetch.start();
        await flushMicrotasks(6);
        assert.equal(battleFetches, 1, 'до истечения HORDE_AUDIO_RETRY_MS повторный fetch не делается');
        assert.equal(roarFetches, 1, 'успешно закэшированный roar не перекачивается');

        clock += HORDE_AUDIO_RETRY_MS - 1;
        prefetch.start();
        await flushMicrotasks(6);
        assert.equal(battleFetches, 1, 'на HORDE_AUDIO_RETRY_MS - 1 повтор ещё запрещён');

        clock += 1; // exactly HORDE_AUDIO_RETRY_MS
        prefetch.start();
        await flushMicrotasks(10);
        assert.equal(battleFetches, 2, 'после HORDE_AUDIO_RETRY_MS выполнен повторный fetch battle');
        assert.equal(roarFetches, 1, 'roar так и остался скачанным один раз');
        assert.deepEqual(puts.toSorted(), [MUSIC_KEY, ROAR_KEY].toSorted(), 'put ровно по одному разу на каждый ключ');
        assert.equal(prefetch.isReady(), true, 'после ретрая оба ключа в кэше, isReady = true');
        assert.equal(errors.length, 1, 'при успешном ретрае новых ошибок нет');
        assert.deepEqual(unhandled, [], 'ни одного unhandledRejection');
    } finally {
        process.off('unhandledRejection', onUnhandled);
    }
});

test('P1 prefetch ретрай после сбоя decode: per-key кулдаун, падающий onError гасится без unhandledRejection, соседний ключ не качается', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
        unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
        let clock = 0;
        const fetchByKey = new Map<string, number>();
        let decodeFailsLeft = 1;
        const cache = new Set<string>();
        const onErrors: unknown[] = [];

        const p = createHordeAudioPrefetch({
            fetchBuffer: async (url) => {
                const tag = url.includes('battle') ? MUSIC_KEY : ROAR_KEY;
                fetchByKey.set(tag, (fetchByKey.get(tag) ?? 0) + 1);
                return new TextEncoder().encode(tag).buffer;
            },
            decode: async (buf) => {
                const tag = new TextDecoder().decode(buf);
                if (tag === MUSIC_KEY && decodeFailsLeft > 0) {
                    decodeFailsLeft--;
                    throw new Error('decode failed once');
                }
                return { tag };
            },
            has: (key) => cache.has(key),
            put: (key) => cache.add(key),
            onError: (err) => {
                onErrors.push(err);
                throw new Error('onError itself throws — must be swallowed');
            },
            now: () => clock,
            registry: new Map()
        });

        p.start();
        await flushMicrotasks(10);
        assert.deepEqual(Object.fromEntries(fetchByKey), { [MUSIC_KEY]: 1, [ROAR_KEY]: 1 });
        assert.equal(onErrors.length, 1, 'ошибка decode дошла до onError');
        assert.equal(cache.has(ROAR_KEY), true, 'соседний ключ roar закэширован');
        assert.equal(cache.has(MUSIC_KEY), false, 'ключ с упавшим decode в кэше отсутствует');
        assert.equal(p.isReady(), false);

        p.start();
        await flushMicrotasks(6);
        assert.equal(fetchByKey.get(MUSIC_KEY), 1, 'в кулдауне повторного fetch нет');

        clock += HORDE_AUDIO_RETRY_MS;
        p.start();
        await flushMicrotasks(10);
        assert.deepEqual(
            Object.fromEntries(fetchByKey),
            { [MUSIC_KEY]: 2, [ROAR_KEY]: 1 },
            'после кулдауна повторился fetch только упавшего ключа'
        );
        assert.equal(p.isReady(), true, 'после ретрая оба ключа в кэше');
        assert.equal(onErrors.length, 1, 'новых ошибок при успешном ретрае нет');
        assert.deepEqual(unhandled, [], 'unhandledRejection нет даже при падающем onError');
    } finally {
        process.off('unhandledRejection', onUnhandled);
    }
});

test('P1 prefetch ретрай после исключения в put: ошибка put гасится и ключ повторяется после HORDE_AUDIO_RETRY_MS', async () => {
    let clock = 5000;
    const fetchByKey = new Map<string, number>();
    let putFailsLeft = 1;
    const cache = new Set<string>();
    const onErrors: unknown[] = [];

    const p = createHordeAudioPrefetch({
        fetchBuffer: async (url) => {
            const tag = url.includes('battle') ? MUSIC_KEY : ROAR_KEY;
            fetchByKey.set(tag, (fetchByKey.get(tag) ?? 0) + 1);
            return new TextEncoder().encode(tag).buffer;
        },
        decode: async (buf) => new TextDecoder().decode(buf),
        has: (key) => cache.has(key),
        put: (key) => {
            if (key === MUSIC_KEY && putFailsLeft > 0) {
                putFailsLeft--;
                throw new Error('cache.audio.add threw once');
            }
            cache.add(key);
        },
        onError: (err) => onErrors.push(err),
        now: () => clock,
        registry: new Map()
    });

    p.start();
    await flushMicrotasks(10);
    assert.equal(onErrors.length, 1, 'исключение в put поймано и передано в onError');
    assert.equal(p.isReady(), false);
    p.start();
    await flushMicrotasks(6);
    assert.equal(fetchByKey.get(MUSIC_KEY), 1, 'повтор в кулдауне заблокирован');

    clock += HORDE_AUDIO_RETRY_MS;
    p.start();
    await flushMicrotasks(10);
    assert.deepEqual(Object.fromEntries(fetchByKey), { [MUSIC_KEY]: 2, [ROAR_KEY]: 1 });
    assert.equal(p.isReady(), true, 'после повтора put прошёл и оба ключа в кэше');
    assert.equal(onErrors.length, 1);
});

test('P1 prefetch 50 быстрых рестартов сцены (модель E2E 18в): общий реестр даёт ровно 1 fetch и 1 decode на ключ, буфер доходит до кэша', async () => {
    for (const resolveDuringLoop of [true, false]) {
        const registry: HordeAudioPrefetchRegistry = new Map();
        const cache = new Set<string>();
        const fetchDeferreds = new Map<string, Deferred<ArrayBuffer>>();
        const decodeDeferreds = new Map<string, Deferred<unknown>>();
        const fetchCalls = new Map<string, number>();
        const decodeCalls = new Map<string, number>();
        const putCalls = new Map<string, number>();

        const deps: PrefetchDeps = {
            fetchBuffer: (url) => {
                fetchCalls.set(url, (fetchCalls.get(url) ?? 0) + 1);
                const d = deferred<ArrayBuffer>();
                fetchDeferreds.set(url, d);
                return d.promise;
            },
            decode: (buf) => {
                const tag = new TextDecoder().decode(buf);
                decodeCalls.set(tag, (decodeCalls.get(tag) ?? 0) + 1);
                const d = deferred<unknown>();
                decodeDeferreds.set(tag, d);
                return d.promise;
            },
            has: (key) => cache.has(key),
            put: (key) => {
                putCalls.set(key, (putCalls.get(key) ?? 0) + 1);
                cache.add(key);
            },
            registry
        };

        for (let i = 0; i < 50; i++) {
            const inst = createHordeAudioPrefetch(deps);
            inst.start();
            if (resolveDuringLoop && i === 5) {
                // Some fetches finish during the restart sequence, but decode remains pending (as in E2E 18b):
                fetchDeferreds.get(HORDE_PREFETCH_AUDIO[0].url)!.resolve(new TextEncoder().encode('music-50').buffer);
                fetchDeferreds.get(HORDE_PREFETCH_AUDIO[1].url)!.resolve(new TextEncoder().encode('roar-50').buffer);
                await flushMicrotasks(4);
            }
            inst.stop();
            if (resolveDuringLoop && i % 3 === 0) await flushMicrotasks(2);
        }

        const instFinal = createHordeAudioPrefetch(deps);
        instFinal.start();
        await flushMicrotasks(4); // let microtasks start fetchBuffer and populate fetchDeferreds

        for (const [url, d] of fetchDeferreds) {
            const tag = url.includes('battle') ? 'music-50' : 'roar-50';
            d.resolve(new TextEncoder().encode(tag).buffer);
        }
        await flushMicrotasks(6);
        for (const [tag, d] of decodeDeferreds) {
            d.resolve({ tag });
        }
        await new Promise((resolve) => setTimeout(resolve, 0));
        await flushMicrotasks(8);

        const fetchSummary = Object.fromEntries(fetchCalls);
        assert.deepEqual(
            fetchSummary,
            {
                [HORDE_PREFETCH_AUDIO[0].url]: 1,
                [HORDE_PREFETCH_AUDIO[1].url]: 1
            },
            `50 рестартов (resolveDuringLoop=${resolveDuringLoop}): сетевой fetch ровно 1 на каждый файл, а не 50`
        );
        assert.deepEqual(
            Object.fromEntries(decodeCalls),
            { 'music-50': 1, 'roar-50': 1 },
            'decodeAudioData вызван ровно по 1 разу на ключ — десятки параллельных декодов 181-с трека исключены'
        );
        assert.deepEqual(
            Object.fromEntries(putCalls),
            { [MUSIC_KEY]: 1, [ROAR_KEY]: 1 },
            'put в общий cache.audio вызван ровно по 1 разу на ключ'
        );
        assert.equal(instFinal.isReady(), true, '51-й экземпляр после завершения задач видит оба ключа в кэше');
    }

    // Also: if the cache is filled WHILE our fetch is in flight, the repeated has check skips decode.
    const reg2: HordeAudioPrefetchRegistry = new Map();
    const cache2 = new Set<string>();
    const dFetch = deferred<ArrayBuffer>();
    let decodesAfterExternalCache = 0;
    let putsAfterExternalCache = 0;
    const p2 = createHordeAudioPrefetch({
        fetchBuffer: () => dFetch.promise,
        decode: async () => {
            decodesAfterExternalCache++;
            return {};
        },
        has: (key) => cache2.has(key),
        put: (key) => {
            putsAfterExternalCache++;
            cache2.add(key);
        },
        registry: reg2
    });
    p2.start();
    await flushMicrotasks(3);
    // While our fetch was in flight, an external loader already put both buffers into the shared cache:
    cache2.add(MUSIC_KEY);
    cache2.add(ROAR_KEY);
    dFetch.resolve(new ArrayBuffer(4));
    await flushMicrotasks(6);
    assert.equal(
        decodesAfterExternalCache,
        0,
        'после await fetch повторно проверяется has — лишний decode не запускается'
    );
    assert.equal(putsAfterExternalCache, 0, 'повторный put в уже заполненный кэш не делается');
});

test('stepHordeMusic: ждёт audioReady, рык ровно через 1000 мс от старта трека один раз, стоп по концу фазы, без перезапусков', () => {
    assert.equal(HORDE_ROAR_DELAY_MS, 1000);
    const state = initialHordeMusicState();
    let starts = 0;
    let stops = 0;
    let roars = 0;
    const cb = {
        startMusic: () => starts++,
        stopMusic: () => stops++,
        playRoar: () => roars++
    };

    // The phase is active, but background music is not cached yet: 10 s of waiting starts nothing and does not consume the countdown.
    for (let t = 0; t <= 10_000; t += 50) {
        stepHordeMusic(180_000 - t, 1000 + t, false, state, cb);
    }
    assert.equal(starts, 0);
    assert.equal(roars, 0);
    assert.equal(stops, 0);
    assert.equal(state.active, false);

    // Once loaded, music starts once at readiness, not in the past.
    const tReady = 12_000;
    stepHordeMusic(170_000, tReady, true, state, cb);
    assert.equal(starts, 1);
    assert.equal(state.active, true);
    assert.equal(state.startedAtMs, tReady);

    for (let t = 0; t <= 999; t += 33) {
        stepHordeMusic(170_000 - t, tReady + t, true, state, cb);
    }
    assert.equal(roars, 0, 'на 999 мс рык ещё не играл');

    stepHordeMusic(170_000 - 1000, tReady + 1000, true, state, cb);
    assert.equal(roars, 1, 'ровно на 1000 мс рык сыграл ровно один раз');

    for (let t = 1100; t <= 180_000; t += 250) {
        stepHordeMusic(Math.max(1, 170_000 - t), tReady + t, true, state, cb);
    }
    assert.equal(starts, 1, 'при меняющемся hordeRemainingMs музыка никогда не перезапускается');
    assert.equal(roars, 1, 'рых не повторяется');

    // The end of the server phase (key absent / 0) stops music once; inactive frames are strict no-ops.
    stepHordeMusic(undefined, tReady + 181_000, true, state, cb);
    assert.equal(stops, 1);
    assert.equal(state.active, false);
    stepHordeMusic(0, tReady + 181_500, true, state, cb);
    stepHordeMusic(undefined, tReady + 182_000, false, state, cb);
    assert.equal(stops, 1, 'повторные кадры вне фазы не вызывают лишний stopMusic');

    // A new horde after the next boss kill starts a complete new cycle, even if the cache was already ready from last time.
    stepHordeMusic(181_200, 500_000, true, state, cb);
    stepHordeMusic(181_000, 501_000, true, state, cb);
    assert.equal(starts, 2);
    assert.equal(roars, 2);
});

test('pack_music и файлы music/: HQ 44 100 Гц stereo, OggS, пики собраны скриптом, исходники MP3, --check без ffmpeg/записи при пустом PATH', () => {
    assert.deepEqual(checkPackedMusic(rootDir), { ok: true, errors: [] });
    assert.equal(MUSIC_SPECS.length, 2);

    const musicDir = path.join(rootDir, 'public/assets/music');
    const files = fs.readdirSync(musicDir).toSorted();
    assert.deepEqual(files, ['horde_battle.ogg', 'horde_roar.ogg']);
    for (const spec of MUSIC_SPECS) {
        const p = path.join(musicDir, `${spec.key}.ogg`);
        const buf = fs.readFileSync(p);
        assert.equal(buf.subarray(0, 4).toString('ascii'), 'OggS');
        assert.deepEqual(
            readVorbisStreamInfo(buf),
            { sampleRate: 44_100, channels: 2 },
            `${spec.key}.ogg 44.1 кГц stereo`
        );
        assert.ok(buf.length >= spec.minBytes && buf.length <= spec.maxBytes);
    }

    // MP3 sources in tools/music-src: nonempty, MP3 signature (ID3 or frame sync 0xFF), README.
    const srcDir = path.join(rootDir, 'tools/music-src');
    assert.ok(fs.existsSync(path.join(srcDir, 'README.md')));
    for (const name of ['horde_battle.mp3', 'horde_roar.mp3']) {
        const b = fs.readFileSync(path.join(srcDir, name));
        assert.ok(b.length > 50_000);
        const id3 = b.subarray(0, 3).toString('ascii') === 'ID3';
        const sync = b[0] === 0xff && (b[1] & 0xe0) === 0xe0;
        assert.ok(id3 || sync, `${name} — валидный MP3 заголовок`);
    }

    // --check does not call ffmpeg/ffprobe (empty PATH) and does not change any file bytes.
    const before = new Map<string, { size: number; mtimeMs: number }>();
    for (const f of files) {
        const st = fs.statSync(path.join(musicDir, f));
        before.set(f, { size: st.size, mtimeMs: st.mtimeMs });
    }
    const res = spawnSync(process.execPath, [path.join(rootDir, 'scripts/pack_music.mjs'), '--check'], {
        env: { ...process.env, PATH: '' },
        encoding: 'utf8'
    });
    assert.equal(res.status, 0, `--check прошёл при пустом PATH (stderr: ${res.stderr})`);
    for (const [f, prev] of before) {
        const st = fs.statSync(path.join(musicDir, f));
        assert.equal(st.size, prev.size);
        assert.equal(st.mtimeMs, prev.mtimeMs);
    }

    // Packed track duration matches the phase constant (also checked by the build script within ±0.2 s).
    assert.ok(Math.abs(HORDE_MUSIC_DURATION_MS / 1000 - 181.2) < 1e-9);
});

test('Политика «бюджет только на критический путь»: criticalPreloadBytes = texture+ui+font+sound и НЕ включает 50 МБ music/', () => {
    assert.equal(CRITICAL_PRELOAD_MAX_BYTES, 4_194_304);
    assert.equal(INITIAL_JS_GZIP_MAX_BYTES, 1_048_576);

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'critical-budget-test-'));
    try {
        const assets = path.join(tmpRoot, 'public/assets');
        for (const sub of ['texture', 'ui', 'font', 'sound', 'music']) {
            fs.mkdirSync(path.join(assets, sub), { recursive: true });
            fs.writeFileSync(path.join(assets, sub, 'sample.bin'), Buffer.alloc(100)); // 100 bytes in each directory
        }
        fs.mkdirSync(path.join(tmpRoot, 'dist'), { recursive: true });
        fs.writeFileSync(path.join(tmpRoot, 'dist/index.html'), '<html></html>');
        fs.writeFileSync(path.join(tmpRoot, 'dist/app.js'), 'console.log(1);\n');

        assert.equal(measureCriticalPreloadBytes(tmpRoot), 400, '4 критические папки × 100 Б = 400 Б, music/ исключён');

        // Put a huge 50 MB file in music/ (sparse, without writing 50 MB to RAM): criticalPreloadBytes and budget do NOT change!
        const musicBig = path.join(assets, 'music', 'extra-music.ogg');
        fs.writeFileSync(musicBig, '');
        fs.truncateSync(musicBig, 50 * 1024 * 1024);
        assert.equal(measureCriticalPreloadBytes(tmpRoot), 400, '50 МБ в music/ не влияют на criticalPreloadBytes');
        const m1 = measureBudgets(tmpRoot);
        assert.equal(m1.criticalPreloadBytes, 400);
        assert.ok(m1.musicDirBytes >= 50 * 1024 * 1024, 'musicDirBytes виден как информационная метрика');
        assert.equal(evaluateAssetBudgets(m1).ok, true, 'бюджет критического пути проходит несмотря на 50 МБ музыки');

        // A large file in critical texture/ increases criticalPreloadBytes and fails the budget above 4 MiB.
        const texBig = path.join(assets, 'texture', 'huge.webp');
        fs.writeFileSync(texBig, '');
        fs.truncateSync(texBig, CRITICAL_PRELOAD_MAX_BYTES);
        assert.ok(measureCriticalPreloadBytes(tmpRoot) > CRITICAL_PRELOAD_MAX_BYTES);
        assert.equal(
            evaluateAssetBudgets(measureBudgets(tmpRoot)).ok,
            false,
            'переполнение texture/ валит criticalPreloadBytes'
        );
    } finally {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
});

test('128 A: только три выстрела блокируют старт', () => {
    const keys: string[] = [];
    const load = {
        on() {},
        atlas() {},
        image() {},
        audio(key: string) {
            keys.push(key);
        }
    };
    const { PreloadScene } = preloadModule;
    PreloadScene.prototype.preload.call({ load } as unknown as InstanceType<typeof PreloadScene>);
    assert.deepEqual(keys, ['rifle_shot_sound', 'smg_shot_sound', 'shotgun_shot_sound']);
    assert.equal(preloadModule.AUDIO_KEYS.length, 25);
});
