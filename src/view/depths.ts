export const DEPTHS = {
    ground: -2,
    groundDetail: -1.5,
    groundNoise: -1,
    objectShadow: 0.2,
    scorch: 0.3,
    decorGoo: 0.5, // decorative barrel goo/splashes strictly below gameplay slowing puddles
    oilPuddle: 0.7, // gameplay slowing puddle above decorative goo, below perimeter walls and objects
    bloodDrip: 0.71, // critical-HP blood drops lie under the character, below death pools and bodies
    bloodPool: 0.72, // blood pool strictly under a dead player/zombie corpse, above drops and oil, below corpse (0.75)
    bloodSplatter: 0.725, // exit blood on the ground above death pools and oil, strictly below corpses (0.75), boxes (1) and bodies (2)
    fireGlow: 0.74, // warm ground-fire glow above blood pools and below bodies/corpses
    zombieCorpse: 0.75, // zombie corpse on the ground: above pools/scorch, strictly below boxes (1), shells (1.5) and living legs/torsos
    zombieHelmet: 0.76, // detached helmet on the ground above corpse (0.75), below boss parts (0.78), walls (0.8) and cover (1)
    bossGorePart: 0.78, // detached zombie boss parts above their pools (0.72) and zombie corpses (0.75), below walls (0.8)/boxes (1) and bodies (2)
    perimeterWall: 0.8,
    worldObject: 1,
    // barrel sprite is above character and zombie boss legs (heroLegs 1.8), but below torsos/bodies (2): legs go behind the barrel
    barrel: 1.9,
    objectShadowTop: 1.1,
    benchGlow: 1.12, // blue bench element glow above the body, below the weapon on the tray
    bloodObject: 1.03, // blood on box/cover above its sprite (1), but below shells (1.5), legs and player bodies
    crateItem: 1.15, // weapon on bench tray above body and glow, below shells 1.5
    shell: 1.5, // shells lie on the ground strictly below the hero body (2), not on top of it
    fxDust: 1.6,
    fxTrail: 1.7,
    heroLegs: 1.8, // base vector legs strictly below the hero body (above shells on the ground)
    zombieArms: 1.99, // outstretched zombie arms below hero bodies so they do not obscure players in combat
    heroAndProjectile: 2,
    zombieHead: 2.01, // zombie head above its torso (2), below hero weapon (2.02)
    heroWeapon: 2.02, // weapon above vest but below sleeves and gloves
    heroArm: 2.03, // sleeves/shoulders move slightly under gloves
    heroGlove: 2.04, // gloves share the weapon transform and sit above it and the cuffs
    robotBossBackGlow: 2.05, // robot boss backpack glow above arms (2.03)/gloves (2.04), below zombie boss heart (2.055) and eyes (2.06)
    zombieBossEngineGlow: 2.055, // zombie boss engine ADD glow above torso (2), below eye glow (2.06)
    bossEyeGlow: 2.06, // boss red eye glow above body (including the damaged frame)
    bloodPierce: 2.08, // short rifle+ body-piercing blood spray above body/arms, below aura 2.6 and laser 3
    weaponElectric: 2.6, // upgraded weapon electric aura above weapon/gloves, strictly below laser 3
    fxDebris: 2.6,
    fireFlame: 2.65, // flames above fire patches and boss engine, below laser (3)
    robotBossArc: 2.66, // robot boss backpack arcs just above flames (2.65), below laser (3)
    laser: 3,
    fxHitSpark: 4.2,
    fxGlow: 4.4,
    explosion: 5,
    fxSmokeHigh: 5.5,
    crateProgress: 5.8,
    muzzleFlash: 10
} as const;
