// Pure robot boss layer layout constants (1 world px = 1 WebP px at scale = 1, sourceScale = 0.18).
// All origin/pivot/size/sourceCrop values match tools/robot-boss-src/manifest.json as IEEE-754 doubles (no rounding);
// robotBossAnim.test.ts checks strict `===` parity with the manifest.

import type { BipedGaitParams, BipedGaitTune } from './bipedGait.ts';

export const RB_TORSO_LAYER = {
    textureKey: 'robot-boss-torso-ok',
    damagedTextureKey: 'robot-boss-torso-dmg',
    width: 159,
    height: 170,
    scale: 1,
    originX: 541.5 / 882,
    originY: 468.5 / 944,
    displayWidth: 159,
    displayHeight: 170,
    sourceCrop: [72, 552, 882, 944],
    pivotLocal: { x: 0, y: 0 }
} as const;

export const RB_HEAD_LAYER = {
    textureKey: 'robot-boss-head',
    width: 102,
    height: 102,
    scale: 1,
    originX: 284 / 568,
    originY: 284.5 / 568,
    displayWidth: 102,
    displayHeight: 102,
    sourceCrop: [285, 740, 568, 568],
    pivotLocal: { x: -8.01, y: 0.72 }
} as const;

export const RB_ARM_L_LAYER = {
    textureKey: 'robot-boss-arm-l-ok',
    damagedTextureKey: 'robot-boss-arm-l-dmg',
    width: 278,
    height: 70,
    scale: 1,
    originX: 170 / 1544,
    originY: 208.5 / 390,
    displayWidth: 278,
    displayHeight: 70,
    sourceCrop: [366, 354, 1544, 390],
    pivotLocal: { x: -13.95, y: -82.44 },
    shoulderLocalX: -13.95,
    shoulderLocalY: -82.44,
    side: -1
} as const;

export const RB_ARM_R_LAYER = {
    textureKey: 'robot-boss-arm-r-ok',
    damagedTextureKey: 'robot-boss-arm-r-dmg',
    width: 278,
    height: 76,
    scale: 1,
    originX: 169 / 1544,
    originY: 204.5 / 421,
    displayWidth: 278,
    displayHeight: 76,
    sourceCrop: [367, 1274, 1544, 421],
    pivotLocal: { x: -13.95, y: 82.44 },
    shoulderLocalX: -13.95,
    shoulderLocalY: 82.44,
    side: 1
} as const;

export const RB_LEG_LAYER = {
    textureKey: 'robot-boss-leg',
    width: 128,
    height: 72,
    scale: 1,
    originX: 16 / 128,
    originY: 36 / 72,
    displayWidth: 128,
    displayHeight: 72,
    hipPx: 16,
    hipPy: 36,
    footLength: 88,
    footPxX: 104,
    footPxY: 36
} as const;

// Match the top-level pivotLocal field in manifest.json (head pivot relative to the torso center).
export const RB_PIVOT_LOCAL = { x: -8.01, y: 0.72 } as const;
export const RB_HEAD_PIVOT_LOCAL = RB_PIVOT_LOCAL;
export const RB_EYE_LOCAL = { x: 30.34, y: 0.89 } as const;

export const RB_BACKPACK = {
    fireGlowLocal: { x: -80, y: 0 },
    arcLocal: { x: -76, y: 0 },
    flameLocals: [
        { x: -88, y: -17 },
        { x: -88, y: 17 },
        { x: -85, y: 0 }
    ],
    smokeNozzlesLocal: [
        { x: -92, y: -17 },
        { x: -89, y: 17 }
    ]
} as const;

export const RB_GAIT: BipedGaitParams = {
    strideHalf: 24,
    fxOffset: 78,
    fyStance: 24,
    footLength: RB_LEG_LAYER.footLength,
    splayBoost: 4,
    liftScaleAmp: 0.05
};

export const RB_GAIT_TUNE: BipedGaitTune = {
    hipX: -12,
    hipAbsY: 38,
    minScale: 0.6,
    maxScale: 1.5,
    headingTurnRate: 8,
    swingMaxStepSpeed: 1100,
    maxAnchorSpeed: Infinity
};

// Names of the robot's 7 CanvasTexture FX (baked once with pixel colors, without setTint on FX Image).
export const RB_FX_TEXTURES = {
    eyeGlow: 'robot-boss-eye-glow',
    flame: 'robot-boss-flame',
    packGlow: 'robot-boss-pack-glow',
    arcA: 'robot-boss-arc-a',
    arcB: 'robot-boss-arc-b',
    arcGlow: 'robot-boss-arc-glow',
    smoke: 'robot-boss-smoke'
} as const;

export const RB_FX_TEXTURE_KEYS = [
    RB_FX_TEXTURES.eyeGlow,
    RB_FX_TEXTURES.flame,
    RB_FX_TEXTURES.packGlow,
    RB_FX_TEXTURES.arcA,
    RB_FX_TEXTURES.arcB,
    RB_FX_TEXTURES.arcGlow,
    RB_FX_TEXTURES.smoke
] as const;
