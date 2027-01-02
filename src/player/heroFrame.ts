import type { WeaponId } from '../../shared/weapons.ts';

export type FrameSize = { w: number; h: number };
export type HeroFrameSizes = { hero: FrameSize; dead: FrameSize };

const DEFAULT_SIZES: HeroFrameSizes = { hero: { w: 212, h: 152 }, dead: { w: 256, h: 187 } };
// Helmet/balaclava dome center in the 212x152 frame: living sprite origin = head center, placed at server position pos,
// so the hero rotates around the head without the backpack orbiting, and muzzle (211, 112) is at (BARREL_LOCAL_X, BARREL_LOCAL_Y) from origin.
export const HERO_ANCHOR_PX = { x: 95, y: 76 };
const HERO_DEAD_ANCHOR_PX = { x: 46, y: 89 };

export const DEAD_FRAME_COUNT = 8;
// Living torso base layer (vest/backpack/head): 'hero' (helmet) or 'hero_m' (balaclava). Shoulders and gun are separate rig layers.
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

// Character 1 (balaclava): 8 death frames without a helmet nearby.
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

// Deterministic choice of one of two characters by id: a player looks the same to all clients without changing the protocol.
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

// Deterministic corpse index (0..DEAD_FRAME_COUNT-1): stable throughout one player's death,
// but varies between consecutive deaths and between players.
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
