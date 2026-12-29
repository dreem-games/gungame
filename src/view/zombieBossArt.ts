// Чистые константы раскладки слоёв кибер-зомби босса (1 мировой px = 1 px WebP, scale = 1).
// Числа 1:1 соответствуют tools/zombie-boss-src/manifest.json — паритет проверяется unit-тестом.

export const ZB_TORSO_LAYER = {
    textureKey: 'zombie-boss-torso',
    width: 183,
    height: 317,
    scale: 1,
    originX: 0.535519,
    originY: 0.497792,
    pivotX: 0,
    pivotY: 0
} as const;

export const ZB_HEAD_LAYER = {
    textureKey: 'zombie-boss-head',
    width: 145,
    height: 98,
    scale: 1,
    originX: 0.241379,
    originY: 0.5,
    pivotX: 60,
    pivotY: 0
} as const;

export const ZB_ARM_UPPER_LAYER = {
    textureKey: 'zombie-boss-arm-u',
    width: 340,
    height: 121,
    scale: 1,
    originX: 0.202941,
    originY: 0.570248,
    pivotX: -10,
    pivotY: -95.8,
    side: -1 as const,
    tipAngleRad: 0.06325
} as const;

export const ZB_ARM_LOWER_LAYER = {
    textureKey: 'zombie-boss-arm-l',
    width: 341,
    height: 116,
    scale: 1,
    originX: 0.201173,
    originY: 0.437931,
    pivotX: -10.4,
    pivotY: 95,
    side: 1 as const,
    tipAngleRad: -0.05923
} as const;

export const ZB_ARM_LAYOUT = {
    armUpper: ZB_ARM_UPPER_LAYER,
    armLower: ZB_ARM_LOWER_LAYER
} as const;

export const ZB_LEG_LAYER = {
    textureKey: 'zombie-boss-leg',
    width: 192,
    height: 68,
    scale: 1,
    originX: 0.135417,
    originY: 0.5,
    hipPivotX: -44,
    hipPivotY: -28,
    hipPivotForPlusYLeg: { x: -44, y: 28 },
    footLength: 138,
    footLengthTip: 158,
    legLengthWorld: 158,
    footTipLocal: [138, 0],
    bootHalfW: 20,
    bootHalfH: 12
} as const;

export interface ZbGaitParams {
    strideHalf: number;
    fxOffset: number;
    fyStance: number;
    splayBoost: number;
    liftScaleAmp: number;
}

export const ZB_GAIT_BASE = {
    hipX: -44,
    hipAbsY: 28,
    footLength: 138,
    footLengthTip: 158,
    bootHalfW: 20,
    bootHalfH: 12,
    legScale: 1,
    restPhaseU: 0.25,
    legBaseAngleAbsRad: 1.1441688336680205,
    restScaleFactor: 0.875583041564824
} as const;

export const ZB_WALK_GAIT: ZbGaitParams & { stridePeriodPx: number } = {
    strideHalf: 52,
    fxOffset: 50,
    fyStance: 110,
    splayBoost: 12,
    liftScaleAmp: 0.03,
    stridePeriodPx: 208
};

export const ZB_RUN_GAIT: ZbGaitParams & { stridePeriodPx: number } = {
    strideHalf: 95,
    fxOffset: -25,
    fyStance: 112,
    splayBoost: 60,
    liftScaleAmp: 0.09,
    stridePeriodPx: 380
};

export const ZB_HEAD_PIVOT_LOCAL = { x: 60, y: 0 } as const;
export const ZB_HEAD_EYE_LOCAL = { x: 99.1, y: -16.8 } as const;
export const ZB_EYE_REST_LOCAL = { x: 159.1, y: -16.8 } as const;
export const ZB_ENGINE_LOCAL = { x: -1.86, y: -1.94 } as const;
export const ZB_EXHAUST_LEFT_LOCAL = { x: -94.4, y: -49 } as const;
export const ZB_EXHAUST_RIGHT_LOCAL = { x: -95.4, y: 49.6 } as const;
export const ZB_TORSO_RECT = { minX: -98, maxX: 85, minY: -157.8, maxY: 159.2 } as const;
