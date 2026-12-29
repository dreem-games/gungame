import { HORDE_MUSIC_VOLUME, HORDE_MUSIC_VOLUME_BOOST } from '../../shared/constants.ts';
import { createMemoryStorage, type TokenStorage } from '../../shared/sessionEnv.ts';

export const VOLUME_STORAGE_KEY = 'gungame.volume';
export const VOLUME_STEP_PERCENT = 10;
export const DEFAULT_VOLUME_PERCENT = 100;

export type VolumeSettings = { sfx: number; music: number }; // целые проценты 0..100
export type VolumeKind = 'sfx' | 'music';

const memoryStorage = createMemoryStorage();
let cachedDefaultStorage: TokenStorage | null = null;

export function defaultVolumeSettings(): VolumeSettings {
    return { sfx: DEFAULT_VOLUME_PERCENT, music: DEFAULT_VOLUME_PERCENT };
}

export function clampVolumePercent(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_VOLUME_PERCENT;
    return Math.max(0, Math.min(100, Math.round(value)));
}

export function adjustVolumePercent(current: unknown, deltaPercent: number): number {
    return clampVolumePercent(clampVolumePercent(current) + deltaPercent);
}

export function volumeScale(percent: unknown): number {
    return clampVolumePercent(percent) / 100;
}

export function computeHordeMusicVolume(musicPercent: unknown): number {
    return Math.min(1, HORDE_MUSIC_VOLUME * HORDE_MUSIC_VOLUME_BOOST * volumeScale(musicPercent));
}

function defaultStorage(): TokenStorage {
    if (cachedDefaultStorage) return cachedDefaultStorage;
    try {
        if (typeof localStorage !== 'undefined') {
            localStorage.setItem('__volume_probe__', '1');
            localStorage.removeItem('__volume_probe__');
            cachedDefaultStorage = localStorage;
            return cachedDefaultStorage;
        }
    } catch {
        // Приватный режим / песочница / Node без localStorage — используем общую память.
    }
    cachedDefaultStorage = memoryStorage;
    return memoryStorage;
}

export function loadVolumeSettings(storage?: TokenStorage): VolumeSettings {
    try {
        const raw = (storage ?? defaultStorage()).getItem(VOLUME_STORAGE_KEY);
        if (!raw) return defaultVolumeSettings();
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return defaultVolumeSettings();
        const record = parsed as Record<string, unknown>;
        return {
            sfx: clampVolumePercent(record.sfx),
            music: clampVolumePercent(record.music)
        };
    } catch {
        return defaultVolumeSettings();
    }
}

export function saveVolumeSettings(settings: VolumeSettings, storage?: TokenStorage): void {
    try {
        const value = JSON.stringify({
            sfx: clampVolumePercent(settings.sfx),
            music: clampVolumePercent(settings.music)
        });
        (storage ?? defaultStorage()).setItem(VOLUME_STORAGE_KEY, value);
    } catch {
        // Запрет записи / переполнение квоты не должны ломать игру или меню.
    }
}
