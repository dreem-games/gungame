import type { WeaponId } from '../../shared/weapons.ts';

export type FrameSize = { w: number; h: number };
export type HeroFrameSizes = { hero: FrameSize; dead: FrameSize };

const DEFAULT_SIZES: HeroFrameSizes = { hero: { w: 212, h: 152 }, dead: { w: 256, h: 187 } };
// Центр купола шлема/балаклавы в кадре 212x152: origin живого спрайта = центр головы, он же ставится в серверную позицию pos,
// поэтому герой вращается вокруг головы без орбиты рюкзака, а дуло (211, 112) лежит на (BARREL_LOCAL_X, BARREL_LOCAL_Y) от origin.
export const HERO_ANCHOR_PX = { x: 95, y: 76 };
const HERO_DEAD_ANCHOR_PX = { x: 46, y: 89 };

export const DEAD_FRAME_COUNT = 8;
// Базовый слой живого туловища (жилет/рюкзак/голова): 'hero' (шлем) или 'hero_m' (балаклава). Плечи и ствол — отдельные слои рига.
export const HERO_MASKED_IDLE_FRAME = 'hero_m';
export const DEAD_FRAMES = [
    'hero_dead',
    'hero_dead_1',
    'hero_dead_2',
    'hero_dead_3',
    'hero_dead_4',
    'hero_dead_5',
    'hero_dead_6',
    'hero_dead_7'
] as const;

// Персонаж 1 (в балаклаве): 8 кадров смерти без шлема рядом.
export const DEAD_FRAMES_MASKED = [
    'hero_md0',
    'hero_md1',
    'hero_md2',
    'hero_md3',
    'hero_md4',
    'hero_md5',
    'hero_md6',
    'hero_md7'
] as const;

const WEAPON_FRAMES: Record<WeaponId, string> = {
    rifle: 'weapon_rifle',
    assaultRifle: 'weapon_assaultRifle',
    shotgun: 'weapon_shotgun'
};

const WEAPON_FRAMES_UP: Record<WeaponId, string> = {
    rifle: 'weapon_rifle_up',
    assaultRifle: 'weapon_assaultRifle_up',
    shotgun: 'weapon_shotgun_up'
};

export function weaponFrameKey(weaponId: WeaponId, upgraded = false): string {
    return (upgraded ? WEAPON_FRAMES_UP[weaponId] : WEAPON_FRAMES[weaponId]) ?? WEAPON_FRAMES.rifle;
}

export function heroArmFrames(skinVariant: number): { armU: string; armB: string } {
    return skinVariant === 1
        ? { armU: 'hero_arm_u_m', armB: 'hero_arm_b_m' }
        : { armU: 'hero_arm_u', armB: 'hero_arm_b' };
}

export function heroGloveFrameKey(skinVariant: number): string {
    return skinVariant === 1 ? 'hero_gloves_m' : 'hero_gloves';
}

export const HERO_ORIGIN = { x: HERO_ANCHOR_PX.x / DEFAULT_SIZES.hero.w, y: HERO_ANCHOR_PX.y / DEFAULT_SIZES.hero.h };
export const HERO_DEAD_ORIGIN = {
    x: HERO_DEAD_ANCHOR_PX.x / DEFAULT_SIZES.dead.w,
    y: HERO_DEAD_ANCHOR_PX.y / DEFAULT_SIZES.dead.h
};

// Детерминированный выбор одного из двух персонажей по id: всем клиентам один игрок выглядит одинаково, протокол не меняется.
export function pickSkinVariant(playerId: string): number {
    const s = String(playerId);
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
    return ((h >>> 8) ^ h) & 1;
}

export function computeHeroOrigin(isDead: boolean, sizes: HeroFrameSizes = DEFAULT_SIZES): { x: number; y: number } {
    return isDead
        ? { x: HERO_DEAD_ANCHOR_PX.x / sizes.dead.w, y: HERO_DEAD_ANCHOR_PX.y / sizes.dead.h }
        : { x: HERO_ANCHOR_PX.x / sizes.hero.w, y: HERO_ANCHOR_PX.y / sizes.hero.h };
}

// Детерминированный индекс трупа (0..DEAD_FRAME_COUNT-1): стабилен на всю смерть одного игрока,
// но различается между последовательными смертями и между разными игроками.
export function pickDeadVariant(playerId: string, deathSeq: number): number {
    let h = 0x811c9dc5 ^ Math.imul(Math.trunc(deathSeq) + 1, 0x9e3779b1);
    const s = String(playerId);
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193);
    return ((h ^ (h >>> 16)) >>> 0) % DEAD_FRAME_COUNT;
}

function cycleIndex(raw: number, count: number): number {
    if (!Number.isFinite(raw)) return 0;
    return ((Math.trunc(raw) % count) + count) % count;
}

export type HeroFrameOptions = {
    isDead: boolean;
    deadVariant?: number;
    skinVariant?: number;
};

export function heroFrameKey(opts: HeroFrameOptions): string {
    if (opts.isDead) {
        const set = opts.skinVariant === 1 ? DEAD_FRAMES_MASKED : DEAD_FRAMES;
        return set[cycleIndex(opts.deadVariant ?? 0, DEAD_FRAME_COUNT)];
    }
    return opts.skinVariant === 1 ? HERO_MASKED_IDLE_FRAME : 'hero';
}

export type HeroFrameSprite = {
    frame: { name: string };
    originX: number;
    originY: number;
    setFrame(key: string): unknown;
    setOrigin(x: number, y: number): unknown;
};

export function setHeroFrame(sprite: HeroFrameSprite, opts: HeroFrameOptions): void {
    const key = heroFrameKey(opts);
    const origin = computeHeroOrigin(opts.isDead);
    if (sprite.frame.name !== key) sprite.setFrame(key);
    if (sprite.originX !== origin.x || sprite.originY !== origin.y) sprite.setOrigin(origin.x, origin.y);
}
