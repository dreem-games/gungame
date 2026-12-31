import { defaultLocalStorage, type TokenStorage } from '../../shared/sessionEnv.ts';

export const BLOOD_STORAGE_KEY = 'gungame.blood';

// URL-параметр ?blood=0|1 (или off/on) действует на текущую загрузку поверх localStorage и не перезаписывает его.
export function loadBloodEnabled(storage?: TokenStorage, search?: string): boolean {
    const query =
        search !== undefined
            ? search
            : typeof window !== 'undefined' && typeof window.location !== 'undefined'
              ? window.location.search
              : undefined;
    const param = query ? new URLSearchParams(query).get('blood') : null;
    if (param === '0' || param === 'off') return false;
    if (param === '1' || param === 'on') return true;
    try {
        return (storage ?? defaultLocalStorage()).getItem(BLOOD_STORAGE_KEY) !== '0';
    } catch {
        return true;
    }
}

let activeBlood: boolean | null = null;

export function isBloodEnabled(): boolean {
    if (activeBlood === null) activeBlood = loadBloodEnabled();
    return activeBlood;
}

export function setBloodEnabled(enabled: boolean, storage?: TokenStorage, persist = false): void {
    activeBlood = enabled;
    if (persist) {
        try {
            (storage ?? defaultLocalStorage()).setItem(BLOOD_STORAGE_KEY, enabled ? '1' : '0');
        } catch {
            // Отказ storage не должен мешать живому переключению крови в текущей сессии.
        }
    }
}
