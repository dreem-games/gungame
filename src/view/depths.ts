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
    shell: 1.5, // гильзы лежат на земле строго под корпусом героя (2), а не поверх тела
    fxDust: 1.6,
    fxTrail: 1.7,
    heroAndProjectile: 2,
    heroWeapon: 2.02, // оружие поверх жилета, но под руками/перчатками
    heroArm: 2.03, // плечи с перчатками обхватывают оружие сверху
    fxDebris: 2.6,
    laser: 3,
    fxHitSpark: 4.2,
    fxGlow: 4.4,
    explosion: 5,
    fxSmokeHigh: 5.5,
    muzzleFlash: 10
} as const;
