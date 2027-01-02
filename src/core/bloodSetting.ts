import { defaultLocalStorage, type TokenStorage } from '../../shared/sessionEnv.ts';

export const BLOOD_STORAGE_KEY = 'gungame.blood';

// The ?blood=0|1 URL parameter (or off/on) overrides localStorage for the current load without overwriting it.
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
    if (storage !== undefined) {
        try {
            return storage.getItem(BLOOD_STORAGE_KEY) !== '0';
        } catch {
            return true;
        }
    }
    // Read localStorage directly without the defaultLocalStorage setItem probe: when the quota is full,
    // the probe throws, but an existing '0' is valid and must still be read.
    try {
        const ls = (globalThis as { localStorage?: { getItem(key: string): string | null } }).localStorage;
        return ls ? ls.getItem(BLOOD_STORAGE_KEY) !== '0' : true;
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
            // Storage failure must not prevent toggling blood during the current session.
        }
    }
}
