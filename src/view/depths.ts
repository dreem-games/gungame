export const DEPTHS = {
    ground: -2,
    groundDetail: -1.5,
    groundNoise: -1,
    objectShadow: 0.2,
    scorch: 0.3,
    decorGoo: 0.5, // декоративная жижа/брызги бочек строго ниже игровой лужи замедления
    oilPuddle: 0.7, // игровая лужа замедления выше декоративной жижи, ниже стен периметра и объектов
    perimeterWall: 0.8,
    worldObject: 1,
    objectShadowTop: 1.1,
    fxDust: 1.6,
    fxTrail: 1.7,
    heroLegs: 1.95,
    heroAndProjectile: 2,
    fxDebris: 2.6,
    laser: 3,
    fxHitSpark: 4.2,
    fxGlow: 4.4,
    explosion: 5,
    fxSmokeHigh: 5.5,
    muzzleFlash: 10
} as const;
