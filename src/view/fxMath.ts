// Чистая косметическая математика без Phaser, DOM и глобального ГСЧ (безопасна для loadSrcModule).
export function hashId(id: string): number {
    let h = 0x811c9dc5;
    for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 0x01000193);
    h ^= h >>> 16;
    return h >>> 0;
}

export function clampDtSec(deltaMs: number): number {
    return Number.isFinite(deltaMs) ? Math.min(Math.max(deltaMs, 0), 50) / 1000 : 0;
}

export function ringIndex(cursor: number, start: number, length: number): number {
    return start + (((cursor % length) + length) % length);
}
