export type FrameSize = { w: number; h: number };
export type HeroFrameSizes = { hero: FrameSize; dead: FrameSize };

const DEFAULT_SIZES: HeroFrameSizes = { hero: { w: 212, h: 152 }, dead: { w: 256, h: 187 } };
const HERO_ANCHOR_PX = { x: 42.4, y: 76 };
const HERO_DEAD_ANCHOR_PX = { x: 46, y: 89 };

export const HERO_ORIGIN = { x: HERO_ANCHOR_PX.x / DEFAULT_SIZES.hero.w, y: HERO_ANCHOR_PX.y / DEFAULT_SIZES.hero.h };
export const HERO_DEAD_ORIGIN = {
    x: HERO_DEAD_ANCHOR_PX.x / DEFAULT_SIZES.dead.w,
    y: HERO_DEAD_ANCHOR_PX.y / DEFAULT_SIZES.dead.h
};

export function computeHeroOrigin(isDead: boolean, sizes: HeroFrameSizes = DEFAULT_SIZES): { x: number; y: number } {
    return isDead
        ? { x: HERO_DEAD_ANCHOR_PX.x / sizes.dead.w, y: HERO_DEAD_ANCHOR_PX.y / sizes.dead.h }
        : { x: HERO_ANCHOR_PX.x / sizes.hero.w, y: HERO_ANCHOR_PX.y / sizes.hero.h };
}

export type HeroFrameSprite = {
    frame: { name: string };
    originX: number;
    originY: number;
    setFrame(key: string): unknown;
    setOrigin(x: number, y: number): unknown;
};

export function setHeroFrame(sprite: HeroFrameSprite, isDead: boolean): void {
    const key = isDead ? 'hero_dead' : 'hero';
    const origin = computeHeroOrigin(isDead);
    if (sprite.frame.name !== key) sprite.setFrame(key);
    if (sprite.originX !== origin.x || sprite.originY !== origin.y) sprite.setOrigin(origin.x, origin.y);
}
