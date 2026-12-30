export const WEAPON_IDS = ['rifle', 'assaultRifle', 'shotgun'] as const;
export type WeaponId = (typeof WEAPON_IDS)[number];

export type SpreadMode = 'uniform' | 'gaussian';

export interface WeaponSpec {
    id: WeaponId;
    damage: number;
    speedPxPerSec: number;
    speedVariance?: readonly [number, number];
    pellets: number;
    spreadRad: number;
    spreadMode: SpreadMode;
    piercing: boolean;
    maxAmmo: number;
    fireIntervalMs: number;
    reloadMs: number;
    iconFrame: string;
    sound: string;
    flashRadius: number;
    shakeMs: number;
    shakeIntensity: number;
    semiAuto?: boolean;
    ricochet?: boolean;
}

export const START_WEAPON: WeaponId = 'rifle';

export const WEAPONS: Record<WeaponId, WeaponSpec> = {
    rifle: {
        id: 'rifle',
        damage: 55,
        speedPxPerSec: 3600,
        pellets: 1,
        spreadRad: 0.01,
        spreadMode: 'uniform',
        piercing: true,
        maxAmmo: 5,
        fireIntervalMs: 1000,
        reloadMs: 2700,
        iconFrame: 'rifle',
        sound: 'rifle_shot_sound',
        flashRadius: 500,
        shakeMs: 100,
        shakeIntensity: 0.005
    },
    assaultRifle: {
        id: 'assaultRifle',
        damage: 10,
        speedPxPerSec: 1800,
        pellets: 1,
        spreadRad: 0.035,
        spreadMode: 'gaussian',
        piercing: false,
        maxAmmo: 24,
        fireIntervalMs: 100,
        reloadMs: 2700,
        iconFrame: 'smg',
        sound: 'smg_shot_sound',
        flashRadius: 200,
        shakeMs: 50,
        shakeIntensity: 0.002
    },
    shotgun: {
        id: 'shotgun',
        damage: 5,
        speedPxPerSec: 900,
        speedVariance: [0.8, 1.2],
        pellets: 32,
        spreadRad: 0.1,
        spreadMode: 'gaussian',
        piercing: false,
        maxAmmo: 1,
        fireIntervalMs: 0,
        reloadMs: 2700,
        iconFrame: 'shotgun',
        sound: 'shotgun_shot_sound',
        flashRadius: 500,
        shakeMs: 100,
        shakeIntensity: 0.005
    }
};

export const UPGRADED_WEAPONS: Record<WeaponId, WeaponSpec> = {
    rifle: {
        ...WEAPONS.rifle,
        damage: 120,
        maxAmmo: 8,
        speedPxPerSec: 4500,
        fireIntervalMs: 1000,
        pellets: 1,
        piercing: true,
        reloadMs: 2700,
        ricochet: true
    },
    assaultRifle: {
        ...WEAPONS.assaultRifle,
        damage: 15,
        maxAmmo: 42,
        speedPxPerSec: 2250,
        fireIntervalMs: 1000 / 12,
        pellets: 1,
        piercing: false,
        reloadMs: 2700
    },
    shotgun: {
        ...WEAPONS.shotgun,
        damage: 6,
        pellets: 16,
        maxAmmo: 12,
        speedPxPerSec: 1125,
        fireIntervalMs: 250,
        semiAuto: true,
        piercing: false,
        reloadMs: 2700
    }
};

export function weaponSpecFor(weaponId: WeaponId, upgraded: boolean): WeaponSpec {
    return upgraded ? UPGRADED_WEAPONS[weaponId] : WEAPONS[weaponId];
}

export function maxWeaponAmmo(weaponId: WeaponId): number {
    return Math.max(WEAPONS[weaponId].maxAmmo, UPGRADED_WEAPONS[weaponId].maxAmmo);
}

export function isWeaponId(value: unknown): value is WeaponId {
    return value === 'rifle' || value === 'assaultRifle' || value === 'shotgun';
}

export function sampleSpreadRad(spec: WeaponSpec, rng: () => number): number {
    if (spec.spreadRad <= 0) return 0;
    if (spec.spreadMode === 'gaussian') {
        return (rng() + rng() + rng() - 1.5) * 2 * spec.spreadRad;
    }
    return (rng() * 2 - 1) * spec.spreadRad;
}
