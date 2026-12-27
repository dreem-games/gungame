import { SWITCH_DELAY_MS } from '../../shared/constants.ts';
import { START_WEAPON, WEAPONS } from '../../shared/weapons.ts';
import type { WeaponId } from '../../shared/weapons.ts';

import {
    HERO_ANCHOR_PX,
    HERO_ORIGIN,
    heroArmFrames,
    heroGloveFrameKey,
    setHeroFrame,
    weaponFrameKey
} from './heroFrame.ts';
import { LEG_HIP_HALF, LEG_HIP_LOCAL_X, LEG_HIP_LOCAL_Y, LEG_ORIGIN_X, LEG_ORIGIN_Y, LEG_SPLAY } from './heroLegs.ts';
import type { HeroGait } from './walkAnim.ts';

const FRAME_W = 212;
const FRAME_H = 152;
const TAU = Math.PI * 2;

// Центры швов манжет на слое перчаток, общие для обоих скинов.
export const ARM_PIVOT_U_PX = { x: 155, y: 99 };
export const ARM_PIVOT_B_PX = { x: 110, y: 113 };
export const ARM_U_ORIGIN = { x: ARM_PIVOT_U_PX.x / FRAME_W, y: ARM_PIVOT_U_PX.y / FRAME_H };
export const ARM_B_ORIGIN = { x: ARM_PIVOT_B_PX.x / FRAME_W, y: ARM_PIVOT_B_PX.y / FRAME_H };

export type RigPose = {
    torsoTwist: number;
    armURot: number;
    armBRot: number;
    legLFwd: number;
    legLLat: number;
    legRFwd: number;
    legRLat: number;
    weaponTilt: number;
    weaponBack: number;
    weaponDown: number;
    laserVisible: boolean;
};

export const IDLE_RIG_POSE: Readonly<RigPose> = Object.freeze({
    torsoTwist: 0,
    armURot: 0,
    armBRot: 0,
    legLFwd: 0,
    legLLat: 0,
    legRFwd: 0,
    legRLat: 0,
    weaponTilt: 0,
    weaponBack: 0,
    weaponDown: 0,
    laserVisible: true
});

export type RigPoseInput = {
    gait: HeroGait;
    phase: number;
    speedNorm: number;
    isDead: boolean;
    weaponId?: WeaponId;
    reloadRemainingMs?: number;
    switchRemainingMs?: number;
    recoil?: number;
};

function clamp01(v: number | undefined, fallback = 0): number {
    if (v === undefined || !Number.isFinite(v)) return fallback;
    return Math.max(0, Math.min(1, v));
}

function fin(v: number): number {
    return Number.isFinite(v) ? v : 0;
}

// Чистая процедурная поза слоёв: scale всегда 1, в покое/упоре в стену/смерти все смещения строго +0 (никакого дыхания).
// Перчатки в позе не смещаются ходьбой — они жёстко едут трансформом оружия, двигаются только рукава/плечи, торс и базовые ноги.
// Инвариант лазера: когда laserVisible=true, weaponTilt===0 и weaponDown===0, а отдача двигает ствол строго вдоль оси лазера.
export function computeRigPose(input: RigPoseInput): RigPose {
    if (input.isDead) {
        return {
            torsoTwist: 0,
            armURot: 0,
            armBRot: 0,
            legLFwd: 0,
            legLLat: 0,
            legRFwd: 0,
            legRLat: 0,
            weaponTilt: 0,
            weaponBack: 0,
            weaponDown: 0,
            laserVisible: false
        };
    }
    const wid = input.weaponId ?? START_WEAPON;
    const recoil = clamp01(input.recoil);
    const reloadLeft = input.reloadRemainingMs ?? 0;
    const switchLeft = input.switchRemainingMs ?? 0;
    const reloadRatio =
        Number.isFinite(reloadLeft) && reloadLeft > 0 ? clamp01(reloadLeft / Math.max(1, WEAPONS[wid].reloadMs)) : 0;
    const switchRatio = Number.isFinite(switchLeft) && switchLeft > 0 ? clamp01(switchLeft / SWITCH_DELAY_MS) : 0;

    let torsoTwist = 0;
    let armURot = 0;
    let armBRot = 0;
    let legLFwd = 0;
    let legLLat = 0;
    let legRFwd = 0;
    let legRLat = 0;
    const ph = Number.isFinite(input.phase) ? input.phase % TAU : 0;
    const s = input.gait === 'idle' ? 0 : clamp01(input.speedNorm);

    if (s > 0) {
        const sn = Math.sin(ph);
        const cs = Math.cos(ph);
        if (input.gait === 'fwd') {
            armURot = 0.018 * s * sn;
            armBRot = -armURot;
            torsoTwist = 0.018 * s * sn;
            legLFwd = 32 * s * sn;
            legRFwd = -legLFwd;
            legLLat = -4 * s * Math.max(0, cs);
            legRLat = 4 * s * Math.max(0, -cs);
        } else if (input.gait === 'back') {
            armURot = (-0.028 + 0.008 * sn) * s;
            armBRot = (-0.022 + 0.008 * cs) * s;
            torsoTwist = -0.018 * s * cs;
            legLFwd = (-17 - 17 * sn) * s;
            legRFwd = (-17 + 17 * sn) * s;
            legLLat = -3 * s * Math.max(0, cs);
            legRLat = 3 * s * Math.max(0, -cs);
        } else {
            const dir = input.gait === 'strafeUp' ? -1 : 1;
            armURot = (dir * 0.021 + 0.012 * sn) * s;
            armBRot = (dir * 0.018 + 0.012 * Math.sin(ph - 0.35)) * s;
            torsoTwist = dir * 0.012 * s;
            // Переносимая стопа описывает дугу, пока опорная уходит под корпус.
            legLFwd = 6 * s * Math.max(0, cs);
            legRFwd = 6 * s * Math.max(0, -cs);
            legLLat = dir * (7 + 13 * sn) * s;
            legRLat = dir * (7 - 13 * sn) * s;
        }
    }

    let weaponTilt = 0;
    let weaponBack = recoil * (wid === 'shotgun' ? 5 : wid === 'rifle' ? 4 : 2.2);
    let weaponDown = 0;
    let laserVisible = true;
    if (switchRatio > 0) {
        const env = Math.sin(Math.PI * (1 - switchRatio));
        weaponTilt = 0.22 * env;
        weaponBack += 2 * env;
        weaponDown = env;
        laserVisible = false;
    } else if (reloadRatio > 0) {
        const progress = 1 - reloadRatio;
        const env = Math.sin(Math.PI * progress);
        weaponTilt = (0.18 + 0.02 * Math.sin(TAU * 2 * progress)) * env;
        weaponBack += 2 * env;
        weaponDown = env;
        laserVisible = false;
    }
    return {
        torsoTwist,
        armURot,
        armBRot,
        legLFwd,
        legLLat,
        legRFwd,
        legRLat,
        weaponTilt,
        weaponBack,
        weaponDown,
        laserVisible
    };
}

export type RigLayerSprite = {
    frame: { name: string };
    originX: number;
    originY: number;
    setFrame(key: string): RigLayerSprite;
    setOrigin(x: number, y: number): RigLayerSprite;
    setPosition(x: number, y: number): RigLayerSprite;
    setRotation(rotation: number): RigLayerSprite;
    setVisible(value: boolean): RigLayerSprite;
};

export type RigLayers = {
    base: RigLayerSprite;
    weapon: RigLayerSprite;
    armU: RigLayerSprite;
    armB: RigLayerSprite;
    gloves: RigLayerSprite;
    legL: RigLayerSprite;
    legR: RigLayerSprite;
};

export type ApplyRigOptions = {
    x: number;
    y: number;
    angle: number;
    isDead: boolean;
    deadVariant?: number;
    skinVariant?: number;
    weaponId?: WeaponId;
    weaponUpgraded?: boolean;
    pose?: Readonly<RigPose>;
};

function setOriginIfNeeded(sprite: RigLayerSprite, ox: number, oy: number): void {
    if (sprite.originX !== ox || sprite.originY !== oy) sprite.setOrigin(ox, oy);
}

function setFrameIfNeeded(sprite: RigLayerSprite, key: string): void {
    if (sprite.frame.name !== key) sprite.setFrame(key);
}

// Единое размещение 7 слоёв героя (ноги под корпусом, торс, ствол, 2 рукава, перчатки поверх ствола) и для своего, и для чужого героя.
// Живой origin базы/ствола/перчаток = центр головы (HERO_ANCHOR_PX), позиция = серверная (x, y): голова крутится на месте вокруг себя.
export function applyRigPose(layers: RigLayers, opts: ApplyRigOptions): void {
    const { base, weapon, armU, armB, gloves, legL, legR } = layers;
    const skin = opts.skinVariant ?? 0;
    setHeroFrame(base, { isDead: opts.isDead, deadVariant: opts.deadVariant, skinVariant: skin });

    if (opts.isDead) {
        base.setPosition(opts.x, opts.y).setRotation(opts.angle);
        weapon.setVisible(false);
        armU.setVisible(false);
        armB.setVisible(false);
        gloves.setVisible(false);
        legL.setVisible(false);
        legR.setVisible(false);
        return;
    }

    const pose = opts.pose ?? IDLE_RIG_POSE;
    const angle = Number.isFinite(opts.angle) ? opts.angle : 0;
    const twist = Number.isFinite(pose.torsoTwist) ? pose.torsoTwist : 0;
    const bodyAngle = angle + twist;
    const tilt = fin(pose.weaponTilt);
    const wRot = angle + tilt;

    base.setVisible(true);
    // Плечи следуют за оружием частично, оставляя кистям небольшой доворот.
    base.setPosition(opts.x, opts.y).setRotation(bodyAngle + tilt * 0.85);

    // Оружие вращается за прицелом (angle), а не за мелкой скруткой торса: лазер и ствол не расходятся.
    const wLocalX = -fin(pose.weaponBack);
    const wLocalY = fin(pose.weaponDown);
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const wx = opts.x + ca * wLocalX - sa * wLocalY;
    const wy = opts.y + sa * wLocalX + ca * wLocalY;

    setFrameIfNeeded(weapon, weaponFrameKey(opts.weaponId ?? START_WEAPON, opts.weaponUpgraded));
    setOriginIfNeeded(weapon, HERO_ORIGIN.x, HERO_ORIGIN.y);
    weapon.setVisible(true);
    weapon.setPosition(wx, wy).setRotation(wRot);

    // Перчатки разделяют трансформ оружия полностью: в ходьбе ладони на месте на ружье, на перезарядке/отдаче едут вместе с ним.
    setFrameIfNeeded(gloves, heroGloveFrameKey(skin));
    setOriginIfNeeded(gloves, HERO_ORIGIN.x, HERO_ORIGIN.y);
    gloves.setVisible(true);
    gloves.setPosition(wx, wy).setRotation(wRot);

    // Манжеты следуют за перчатками даже при отдаче и наклоне оружия.
    const cw = Math.cos(wRot);
    const sw = Math.sin(wRot);
    const uLocalX = ARM_PIVOT_U_PX.x - HERO_ANCHOR_PX.x;
    const uLocalY = ARM_PIVOT_U_PX.y - HERO_ANCHOR_PX.y;
    const bLocalX = ARM_PIVOT_B_PX.x - HERO_ANCHOR_PX.x;
    const bLocalY = ARM_PIVOT_B_PX.y - HERO_ANCHOR_PX.y;

    const armKeys = heroArmFrames(skin);
    setFrameIfNeeded(armU, armKeys.armU);
    setOriginIfNeeded(armU, ARM_U_ORIGIN.x, ARM_U_ORIGIN.y);
    armU.setVisible(true);
    armU.setPosition(wx + cw * uLocalX - sw * uLocalY, wy + sw * uLocalX + cw * uLocalY).setRotation(
        wRot + twist + fin(pose.armURot)
    );

    setFrameIfNeeded(armB, armKeys.armB);
    setOriginIfNeeded(armB, ARM_B_ORIGIN.x, ARM_B_ORIGIN.y);
    armB.setVisible(true);
    armB.setPosition(wx + cw * bLocalX - sw * bLocalY, wy + sw * bLocalX + cw * bLocalY).setRotation(
        wRot + twist + fin(pose.armBRot)
    );

    // Наклон оружия при перезарядке не разворачивает стопы.
    const cb = Math.cos(bodyAngle);
    const sb = Math.sin(bodyAngle);
    const lxL = LEG_HIP_LOCAL_X + fin(pose.legLFwd);
    const lyL = LEG_HIP_LOCAL_Y - LEG_HIP_HALF + fin(pose.legLLat);
    const lxR = LEG_HIP_LOCAL_X + fin(pose.legRFwd);
    const lyR = LEG_HIP_LOCAL_Y + LEG_HIP_HALF + fin(pose.legRLat);

    setOriginIfNeeded(legL, LEG_ORIGIN_X, LEG_ORIGIN_Y);
    legL.setVisible(true);
    legL.setPosition(opts.x + cb * lxL - sb * lyL, opts.y + sb * lxL + cb * lyL).setRotation(bodyAngle + LEG_SPLAY);

    setOriginIfNeeded(legR, LEG_ORIGIN_X, LEG_ORIGIN_Y);
    legR.setVisible(true);
    legR.setPosition(opts.x + cb * lxR - sb * lyR, opts.y + sb * lxR + cb * lyR).setRotation(bodyAngle - LEG_SPLAY);
}
