import { RENDER_MAX_DPR } from '../../shared/constants.ts';
import { defaultLocalStorage, type TokenStorage } from '../../shared/sessionEnv.ts';

export type GraphicsQuality = 'normal' | 'low';
export const GRAPHICS_QUALITY_STORAGE_KEY = 'gungame.graphicsQuality';
export const LOW_QUALITY_MAX_DPR = 1;

export function normalizeGraphicsQuality(value: unknown): GraphicsQuality {
    return value === 'low' ? 'low' : 'normal';
}

export function maxDprForQuality(mode: GraphicsQuality): number {
    return mode === 'low' ? LOW_QUALITY_MAX_DPR : RENDER_MAX_DPR;
}

export function loadGraphicsQuality(storage?: TokenStorage): GraphicsQuality {
    try {
        return normalizeGraphicsQuality((storage ?? defaultLocalStorage()).getItem(GRAPHICS_QUALITY_STORAGE_KEY));
    } catch {
        return 'normal';
    }
}

export function saveGraphicsQuality(mode: GraphicsQuality, storage?: TokenStorage): void {
    try {
        (storage ?? defaultLocalStorage()).setItem(GRAPHICS_QUALITY_STORAGE_KEY, normalizeGraphicsQuality(mode));
    } catch {
        // Storage failure must not prevent switching modes during the current session.
    }
}

let activeQuality: GraphicsQuality | null = null;

export function getActiveGraphicsQuality(): GraphicsQuality {
    if (activeQuality === null) activeQuality = loadGraphicsQuality();
    return activeQuality;
}

export function setActiveGraphicsQuality(mode: GraphicsQuality): void {
    activeQuality = normalizeGraphicsQuality(mode);
}
