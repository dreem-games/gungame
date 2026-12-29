import { HORDE_AUDIO_RETRY_MS } from '../../shared/constants.ts';

export const HORDE_MUSIC_AUDIO_KEY = 'horde_music';
export const HORDE_ROAR_AUDIO_KEY = 'horde_roar';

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

export const HORDE_PREFETCH_AUDIO = buildHordePrefetchAudio(
    import.meta.env.BASE_URL,
    import.meta.env.VITE_ASSET_VERSION
);

export interface HordePrefetchInFlight {
    inFlight: Promise<void> | null;
    lastErrorAtMs: number | null;
}
export type HordeAudioPrefetchRegistry = Map<string, HordePrefetchInFlight>;

// Общий на страницу реестр загрузок: переживает рестарты GameScene (как и game.cache.audio, которому принадлежит кэш).
// В unit-тестах всегда передаётся явный свежий `registry` (new Map()), чтобы тесты не делили задачи между собой.
const sharedRegistry: HordeAudioPrefetchRegistry = new Map();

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
            // Повторная проверка после fetch: пока сеть шла, другой путь мог уже положить буфер в кэш.
            if (!isCacheAlive() || deps.has(key)) return;
            const decoded = await deps.decode(buf);
            // Повторная проверка после decode: не перезаписываем готовый кэш и не пишем в уничтоженную игру.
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

// Фоновая предзагрузка с per-key независимостью и ретраями после ошибок:
// - stop() экземпляра запрещает ТОЛЬКО этому экземпляру запускать новые задачи (start() после stop() — no-op);
// - уже идущая общая задача продолжается и пишет в общий game.cache.audio (переживает рестарт сцены), если кэш жив
//   (isCacheAlive); при уничтожении игры (isCacheAlive() === false) запись не выполняется;
// - ошибка ключа ставит общий lastErrorAtMs в реестре — повтор только через HORDE_AUDIO_RETRY_MS (соседний ключ не качается).
export function createHordeAudioPrefetch(deps: HordeAudioPrefetchDeps): HordeAudioPrefetch {
    const registry = deps.registry ?? sharedRegistry;
    const now = deps.now ?? ((): number => performance.now());
    const isCacheAlive = deps.isCacheAlive ?? ((): boolean => true);
    let stopped = false;

    return {
        start(): void {
            if (stopped) return;
            for (const item of HORDE_PREFETCH_AUDIO) {
                if (stopped) return;
                if (!isCacheAlive()) return;
                if (deps.has(item.key)) continue;
                const entry = getEntry(registry, item.key);
                if (entry.inFlight !== null) continue;
                const nowMs = now();
                if (entry.lastErrorAtMs !== null && nowMs - entry.lastErrorAtMs < HORDE_AUDIO_RETRY_MS) {
                    continue;
                }
                // Синхронно регистрируем промис в реестре до выхода из start() — параллельный экземпляр не продублирует.
                entry.inFlight = launchKeyTask(item.key, item.url, entry, deps, now, isCacheAlive);
            }
        },
        stop(): void {
            stopped = true;
        },
        isReady(): boolean {
            return deps.has(HORDE_MUSIC_AUDIO_KEY) && deps.has(HORDE_ROAR_AUDIO_KEY);
        }
    };
}
