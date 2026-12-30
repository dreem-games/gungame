import { HORDE_AUDIO_RETRY_MS } from '../../shared/constants.ts';

export const HORDE_MUSIC_AUDIO_KEY = 'horde_music';
export const HORDE_ROAR_AUDIO_KEY = 'horde_roar';

// Полный список SFX игры (25 ключей): 3 критических выстрела (блокирующий PreloadScene из sound/) + 22 фоновых SFX (sfx/).
export const CRITICAL_AUDIO_KEYS = ['rifle_shot_sound', 'smg_shot_sound', 'shotgun_shot_sound'] as const;

export const AUDIO_KEYS = [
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
    'boss_heart_fire',
    'robot_step',
    'robot_turn'
] as const;

export const DEFERRED_SFX_AUDIO_KEYS: readonly string[] = AUDIO_KEYS.slice(CRITICAL_AUDIO_KEYS.length);

export type AudioBackendKind = 'webaudio' | 'html5' | 'noaudio';

// Та же ветка, что Phaser SoundManagerCreator.create (по config.audio и device.audio, без instanceof для Node-моков).
export function resolveAudioBackend(
    audioConfig: { noAudio?: boolean; disableWebAudio?: boolean } | null | undefined,
    deviceAudio: { webAudio?: boolean; audioData?: boolean } | null | undefined
): AudioBackendKind {
    if (audioConfig?.noAudio || (!deviceAudio?.webAudio && !deviceAudio?.audioData)) return 'noaudio';
    if (deviceAudio.webAudio && !audioConfig?.disableWebAudio) return 'webaudio';
    return 'html5';
}

// Фоновая предзагрузка после старта GameScene: НЕ входит в блокирующий PreloadScene.
// Тот же паттерн BASE_URL + ?v=, что в PreloadScene (имена файлов без хеша — сброс HTTP-кэша при новом билде).
export function buildHordePrefetchAudio(baseUrl: string, version: string): Array<{ key: string; url: string }> {
    const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    const v = `?v=${version}`;
    return [
        { key: HORDE_MUSIC_AUDIO_KEY, url: `${base}assets/music/horde_battle.ogg${v}` },
        { key: HORDE_ROAR_AUDIO_KEY, url: `${base}assets/music/horde_roar.ogg${v}` }
    ];
}

export function buildSfxPrefetchAudio(baseUrl: string, version: string): Array<{ key: string; url: string }> {
    const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
    const v = `?v=${version}`;
    return DEFERRED_SFX_AUDIO_KEYS.map((key) => ({
        key,
        url: `${base}assets/sfx/${key}.ogg${v}`
    }));
}

export const HORDE_PREFETCH_AUDIO = buildHordePrefetchAudio(
    import.meta.env.BASE_URL,
    import.meta.env.VITE_ASSET_VERSION
);

export const SFX_PREFETCH_AUDIO = buildSfxPrefetchAudio(import.meta.env.BASE_URL, import.meta.env.VITE_ASSET_VERSION);

export interface HordePrefetchInFlight {
    inFlight: Promise<void> | null;
    lastErrorAtMs: number | null;
}
export type HordeAudioPrefetchRegistry = Map<string, HordePrefetchInFlight>;

// Раздельные общие на страницу реестры WebAudio-загрузок: переживают рестарты GameScene (как и game.cache.audio).
// В unit-тестах передаётся явный свежий `registry` (new Map()), чтобы тесты не делили задачи между собой.
const sharedHordeRegistry: HordeAudioPrefetchRegistry = new Map();
const sharedSfxRegistry: HordeAudioPrefetchRegistry = new Map();

export interface HordeAudioPrefetchDeps {
    fetchBuffer: (url: string) => Promise<ArrayBuffer>;
    decode: (buf: ArrayBuffer) => Promise<unknown>;
    has: (key: string) => boolean;
    put: (key: string, decoded: unknown) => void;
    onError?: (err: unknown) => void;
    now?: () => number;
    // Проверка, что сам game.cache.audio ещё жив (не уничтожен весь Phaser.Game). Рестарт сцены кэш не уничтожает.
    isCacheAlive?: () => boolean;
    registry?: HordeAudioPrefetchRegistry;
}

export interface HordeAudioPrefetch {
    start: () => void;
    stop: () => void;
    isReady: () => boolean;
}

function getEntry(registry: HordeAudioPrefetchRegistry, key: string): HordePrefetchInFlight {
    let entry = registry.get(key);
    if (!entry) {
        entry = { inFlight: null, lastErrorAtMs: null };
        registry.set(key, entry);
    }
    return entry;
}

// Загрузка одного ключа через общий реестр: fetch+decode+put — единая задача на ключ, ровно 1 fetch/decode/put на ключ,
// пока результат не попал в кэш. Промис задачи никогда не отклоняется (catch гасит всё, onError изолирован try/catch).
function launchKeyTask(
    key: string,
    url: string,
    entry: HordePrefetchInFlight,
    deps: HordeAudioPrefetchDeps,
    now: () => number,
    isCacheAlive: () => boolean
): Promise<void> {
    // Старт через микрозадачу — запись в registry происходит ДО любых вызовов deps, реентерабельный start() увидит inFlight.
    return Promise.resolve().then(async () => {
        try {
            if (!isCacheAlive() || deps.has(key)) return;
            const buf = await deps.fetchBuffer(url);
            if (!isCacheAlive() || deps.has(key)) return;
            const decoded = await deps.decode(buf);
            if (!isCacheAlive() || deps.has(key)) return;
            deps.put(key, decoded);
            entry.lastErrorAtMs = null;
        } catch (err) {
            entry.lastErrorAtMs = now();
            try {
                deps.onError?.(err);
            } catch {
                // Обработчик ошибок сам не должен ронять фоновую загрузку или давать unhandledRejection.
            }
        } finally {
            entry.inFlight = null;
        }
    });
}

function createPrefetchForItems(
    items: readonly { key: string; url: string }[],
    deps: HordeAudioPrefetchDeps,
    defaultRegistry: HordeAudioPrefetchRegistry
): HordeAudioPrefetch {
    const registry = deps.registry ?? defaultRegistry;
    const now = deps.now ?? ((): number => performance.now());
    const isCacheAlive = deps.isCacheAlive ?? ((): boolean => true);
    let stopped = false;

    return {
        start(): void {
            if (stopped) return;
            for (const item of items) {
                if (stopped) return;
                if (!isCacheAlive()) return;
                if (deps.has(item.key)) continue;
                const entry = getEntry(registry, item.key);
                if (entry.inFlight !== null) continue;
                const nowMs = now();
                if (entry.lastErrorAtMs !== null && nowMs - entry.lastErrorAtMs < HORDE_AUDIO_RETRY_MS) {
                    continue;
                }
                entry.inFlight = launchKeyTask(item.key, item.url, entry, deps, now, isCacheAlive);
            }
        },
        stop(): void {
            stopped = true;
        },
        isReady(): boolean {
            return items.every((item) => deps.has(item.key));
        }
    };
}

// Фоновая предзагрузка музыки орды и рыка (WebAudio, 2 ключа из music/).
export function createHordeAudioPrefetch(deps: HordeAudioPrefetchDeps): HordeAudioPrefetch {
    return createPrefetchForItems(HORDE_PREFETCH_AUDIO, deps, sharedHordeRegistry);
}

// Фоновая предзагрузка 22 некритических SFX (WebAudio, public/assets/sfx/, свой общий реестр и свой кулдаун ошибок).
export function createSfxAudioPrefetch(deps: HordeAudioPrefetchDeps): HordeAudioPrefetch {
    return createPrefetchForItems(SFX_PREFETCH_AUDIO, deps, sharedSfxRegistry);
}

export interface Html5AudioLoaderLike {
    audio(key: string, url: string): unknown;
    start(): unknown;
    on(event: string, listener: (...args: unknown[]) => void): unknown;
    off(event: string, listener: (...args: unknown[]) => void): unknown;
    isLoading?(): boolean;
}

export interface Html5AudioSharedState {
    busy: boolean;
}

export interface Html5AudioPrefetchDeps {
    loader: Html5AudioLoaderLike;
    // cache.audio.exists(key) — только для решения, какие ключи ставить в очередь.
    has: (key: string) => boolean;
    // Готовность к воспроизведению (isSfxCached: для HTML5 проверяет разблокированность и отсутствие error у тегов).
    isPlayable: (key: string) => boolean;
    // Объединённый список пакета (22 SFX + 2 хорды): первый же start() ставит весь пакет одним load.start(), а isReady смотрит на items своего списка.
    batchItems?: readonly { key: string; url: string }[];
    shared?: Html5AudioSharedState;
    now?: () => number;
    onError?: (err: unknown) => void;
}

// HTML5 Audio путь фоновой загрузки: без fetch/decode — очередь штатного this.load.audio(key, url) + один load.start() на пакет.
// Локальные key ставятся только при отсутствии в cache.audio (не кладём повторно locked-теги — разблокировкой управляет Phaser по жесту).
export function createHtml5AudioPrefetch(
    items: readonly { key: string; url: string }[],
    deps: Html5AudioPrefetchDeps
): HordeAudioPrefetch {
    const now = deps.now ?? ((): number => performance.now());
    const shared: Html5AudioSharedState = deps.shared ?? { busy: false };
    const lastErrorByKey = new Map<string, number>();
    let stopped = false;
    let busy = false;
    let batchKeys = new Set<string>();

    const removeListeners = (): void => {
        deps.loader.off('loaderror', onLoadError);
        deps.loader.off('complete', onComplete);
    };
    const finishBatch = (): void => {
        removeListeners();
        busy = false;
        if (shared.busy) shared.busy = false;
        const nowMs = now();
        for (const key of batchKeys) {
            // Отсутствие в кэше после complete (loaderror, неподдерживаемый формат — AudioFile.create вернул null) = ошибка для retry.
            if (!deps.has(key)) lastErrorByKey.set(key, nowMs);
        }
        batchKeys = new Set();
    };
    const onLoadError = (file: unknown): void => {
        const key =
            typeof file === 'object' && file !== null && 'key' in file && typeof file.key === 'string'
                ? file.key
                : typeof file === 'string'
                  ? file
                  : null;
        if (key !== null && batchKeys.has(key)) lastErrorByKey.set(key, now());
    };
    const onComplete = (): void => {
        finishBatch();
    };

    return {
        start(): void {
            if (stopped || busy || shared.busy) return;
            if (deps.loader.isLoading && deps.loader.isLoading()) return;
            const nowMs = now();
            const source = deps.batchItems ?? items;
            const toLoad = source.filter((item) => {
                if (deps.has(item.key)) return false;
                const errAt = lastErrorByKey.get(item.key);
                return errAt === undefined || nowMs - errAt >= HORDE_AUDIO_RETRY_MS;
            });
            if (toLoad.length === 0) return;

            batchKeys = new Set(toLoad.map((item) => item.key));
            busy = true;
            shared.busy = true;
            deps.loader.on('loaderror', onLoadError);
            deps.loader.on('complete', onComplete);
            try {
                for (const item of toLoad) deps.loader.audio(item.key, item.url);
                deps.loader.start();
            } catch (err) {
                finishBatch();
                for (const item of toLoad) lastErrorByKey.set(item.key, now());
                try {
                    deps.onError?.(err);
                } catch {
                    // Изолируем ошибки onError.
                }
            }
        },
        stop(): void {
            stopped = true;
            if (busy) {
                removeListeners();
                busy = false;
                shared.busy = false;
                batchKeys = new Set();
            }
        },
        isReady(): boolean {
            return items.every((item) => deps.isPlayable(item.key));
        }
    };
}
