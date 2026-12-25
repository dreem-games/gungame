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

// Суставы плеч в координатах кадра 212x152 (общие для двух скинов; совпадают с точками суставов нарезчика слоёв).
export const ARM_PIVOT_U_PX = { x: 122.2313, y: 46.5434 };
export const ARM_PIVOT_B_PX = { x: 58.6586, y: 101.6904 };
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
            armURot = 0.075 * s * sn;
            armBRot = -0.075 * s * sn;
            torsoTwist = 0.035 * s * sn;
            legLFwd = 16 * s * sn;
            legRFwd = -16 * s * sn;
        } else if (input.gait === 'back') {
            armURot = -0.11 * s + 0.025 * s * sn;
            armBRot = -0.09 * s + 0.025 * s * cs;
            torsoTwist = -0.03 * s * cs;
            // Пятится: обе стопы поданы назад (отрицательное среднее), с замедленным переступом без прямой противофазы fwd.
            legLFwd = (-10 + 9 * Math.sin(ph + 0.2)) * s;
            legRFwd = (-10 + 9 * Math.sin(ph + 1.9)) * s;
        } else if (input.gait === 'strafeUp') {
            armURot = -0.035 * s + 0.065 * s * sn;
            armBRot = -0.03 * s + 0.06 * s * Math.sin(ph - 0.35);
            torsoTwist = -0.03 * s;
            legLFwd = 4 * s * sn;
            legRFwd = -3.5 * s * sn;
            legLLat = (-8 + 10 * sn) * s;
            legRLat = (-8 + 9.5 * Math.sin(ph + 0.3)) * s;
        } else if (input.gait === 'strafeDown') {
            armURot = 0.035 * s + 0.065 * s * sn;
            armBRot = 0.03 * s + 0.06 * s * Math.sin(ph - 0.35);
            torsoTwist = 0.03 * s;
            legLFwd = -4 * s * sn;
            legRFwd = 3.5 * s * sn;
            legLLat = (8 + 10 * sn) * s;
            legRLat = (8 + 9.5 * Math.sin(ph + 0.3)) * s;
        }
    }
    // Отдача чуть двигает рукава у плеча, но не сдвигает перчатки относительно ствола.
    armURot -= recoil * 0.02;
    armBRot -= recoil * 0.02;

    let weaponTilt = 0;
    let weaponBack = recoil * (wid === 'shotgun' ? 5 : wid === 'rifle' ? 4 : 2.2);
    let weaponDown = 0;
    let laserVisible = true;
    if (switchRatio > 0) {
        const env = Math.sin(Math.PI * (1 - switchRatio));
        weaponTilt = 0.22 * env;
        weaponBack += 6 * env;
        weaponDown = 5 * env;
        laserVisible = false;
    } else if (reloadRatio > 0) {
        const progress = 1 - reloadRatio;
        const env = Math.sin(Math.PI * progress);
        weaponTilt = (0.18 + 0.02 * Math.sin(TAU * 2 * progress)) * env;
        weaponBack += 3 * env;
        weaponDown = 3.5 * env;
        armURot += 0.05 * env;
        armBRot += 0.04 * env;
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

    base.setVisible(true);
    base.setPosition(opts.x, opts.y).setRotation(bodyAngle);

    // Оружие вращается за прицелом (angle), а не за мелкой скруткой торса: лазер и ствол не расходятся.
    const wLocalX = -fin(pose.weaponBack);
    const wLocalY = fin(pose.weaponDown);
    const wRot = angle + fin(pose.weaponTilt);
    const ca = Math.cos(angle);
    const sa = Math.sin(angle);
    const wx = opts.x + ca * wLocalX - sa * wLocalY;
    const wy = opts.y + sa * wLocalX + ca * wLocalY;

    setFrameIfNeeded(weapon, weaponFrameKey(opts.weaponId ?? START_WEAPON));
    setOriginIfNeeded(weapon, HERO_ORIGIN.x, HERO_ORIGIN.y);
    weapon.setVisible(true);
    weapon.setPosition(wx, wy).setRotation(wRot);

    // Перчатки разделяют трансформ оружия полностью: в ходьбе ладони на месте на ружье, на перезарядке/отдаче едут вместе с ним.
    setFrameIfNeeded(gloves, heroGloveFrameKey(skin));
    setOriginIfNeeded(gloves, HERO_ORIGIN.x, HERO_ORIGIN.y);
    gloves.setVisible(true);
    gloves.setPosition(wx, wy).setRotation(wRot);

    // Суставы плеч едут вместе с повёрнутым торсом (поэтому скрутка жилета не открывает шов у плеча), рукава слегка вращаются под перчатками.
    const cb = Math.cos(bodyAngle);
    const sb = Math.sin(bodyAngle);
    const uLocalX = ARM_PIVOT_U_PX.x - HERO_ANCHOR_PX.x;
    const uLocalY = ARM_PIVOT_U_PX.y - HERO_ANCHOR_PX.y;
    const bLocalX = ARM_PIVOT_B_PX.x - HERO_ANCHOR_PX.x;
    const bLocalY = ARM_PIVOT_B_PX.y - HERO_ANCHOR_PX.y;

    const armKeys = heroArmFrames(skin);
    setFrameIfNeeded(armU, armKeys.armU);
    setOriginIfNeeded(armU, ARM_U_ORIGIN.x, ARM_U_ORIGIN.y);
    armU.setVisible(true);
    armU.setPosition(opts.x + cb * uLocalX - sb * uLocalY, opts.y + sb * uLocalX + cb * uLocalY).setRotation(
        bodyAngle + fin(pose.armURot)
    );

    setFrameIfNeeded(armB, armKeys.armB);
    setOriginIfNeeded(armB, ARM_B_ORIGIN.x, ARM_B_ORIGIN.y);
    armB.setVisible(true);
    armB.setPosition(opts.x + cb * bLocalX - sb * bLocalY, opts.y + sb * bLocalX + cb * bLocalY).setRotation(
        bodyAngle + fin(pose.armBRot)
    );

    // Ноги жёстко привязаны к углу корпуса bodyAngle (+ постоянный небольшой разворот стоп ±LEG_SPLAY): никакой карусели 360° относительно тела.
    // Ход задаётся только смещением стоп в локальных координатах корпуса (fwd вдоль взгляда, lat вбок).
    const lxL = LEG_HIP_LOCAL_X + fin(pose.legLFwd);
    const lyL = LEG_HIP_LOCAL_Y - LEG_HIP_HALF + fin(pose.legLLat);
    const lxR = LEG_HIP_LOCAL_X + fin(pose.legRFwd);
    const lyR = LEG_HIP_LOCAL_Y + LEG_HIP_HALF + fin(pose.legRLat);

    setOriginIfNeeded(legL, LEG_ORIGIN_X, LEG_ORIGIN_Y);
    legL.setVisible(true);
    legL.setPosition(opts.x + cb * lxL - sb * lyL, opts.y + sb * lxL + cb * lyL).setRotation(bodyAngle - LEG_SPLAY);

    setOriginIfNeeded(legR, LEG_ORIGIN_X, LEG_ORIGIN_Y);
    legR.setVisible(true);
    legR.setPosition(opts.x + cb * lxR - sb * lyR, opts.y + sb * lxR + cb * lyR).setRotation(bodyAngle + LEG_SPLAY);
}
