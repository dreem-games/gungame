import Phaser from 'phaser';

import { laserEndpoint, muzzleIgnoreIds, muzzlePosition } from '../../shared/geometry.ts';
import type { ColliderShape } from '../../shared/geometry.ts';
import type { SelfState } from '../../shared/protocol.ts';
import { START_WEAPON } from '../../shared/weapons.ts';
import type { WeaponId } from '../../shared/weapons.ts';
import { DEPTHS } from '../view/depths.ts';

import { HERO_ORIGIN } from './heroFrame.ts';
import { applyHeroLegsPose, createHeroLegGaitState, stepHeroLegGait } from './heroLegGait.ts';
import type { HeroLegGaitState } from './heroLegGait.ts';
import { createHeroLegSprites } from './heroLegs.ts';
import { LocalHeroPredictor } from './predictor.ts';
import { applyRigPose, IDLE_RIG_POSE } from './rigAnim.ts';
import type { RigPose } from './rigAnim.ts';
import type { HeroGait } from './walkAnim.ts';

export type LocalRigFrameOptions = {
    deadVariant?: number;
    skinVariant?: number;
    weaponId?: WeaponId;
    weaponUpgraded?: boolean;
    rigPose?: Readonly<RigPose>;
    gait?: HeroGait;
    teleportSeq?: number;
    dtSec?: number;
};

export class LocalHeroController {
    readonly sprite: Phaser.GameObjects.Sprite;
    readonly weaponSprite: Phaser.GameObjects.Sprite;
    readonly armU: Phaser.GameObjects.Sprite;
    readonly armB: Phaser.GameObjects.Sprite;
    readonly gloves: Phaser.GameObjects.Sprite;
    readonly legL: Phaser.GameObjects.Sprite;
    readonly legR: Phaser.GameObjects.Sprite;
    readonly laser: Phaser.GameObjects.Graphics;
    readonly predictor = new LocalHeroPredictor();
    damageFlashCount = 0;

    private readonly scene: Phaser.Scene;
    private damageTimer: Phaser.Time.TimerEvent | null = null;
    private destroyed = false;
    private legGait: HeroLegGaitState = createHeroLegGaitState();

    constructor(scene: Phaser.Scene, x: number, y: number) {
        this.scene = scene;
        this.sprite = scene.add
            .sprite(x, y, 'hero', 'hero')
            .setDepth(DEPTHS.heroAndProjectile)
            .setName('localHero')
            .setOrigin(HERO_ORIGIN.x, HERO_ORIGIN.y);
        this.weaponSprite = scene.add
            .sprite(x, y, 'hero', 'weapon_rifle')
            .setDepth(DEPTHS.heroWeapon)
            .setName('heroWeapon')
            .setOrigin(HERO_ORIGIN.x, HERO_ORIGIN.y);
        this.armU = scene.add.sprite(x, y, 'hero', 'hero_arm_u').setDepth(DEPTHS.heroArm).setName('heroArm');
        this.armB = scene.add.sprite(x, y, 'hero', 'hero_arm_b').setDepth(DEPTHS.heroArm).setName('heroArm');
        this.gloves = scene.add
            .sprite(x, y, 'hero', 'hero_gloves')
            .setDepth(DEPTHS.heroGlove)
            .setName('heroGloves')
            .setOrigin(HERO_ORIGIN.x, HERO_ORIGIN.y);
        const [legL, legR] = createHeroLegSprites(scene, x, y, 'localHeroLeg');
        this.legL = legL;
        this.legR = legR;
        this.predictor.snapTo(x, y);
        this.laser = scene.add.graphics().setDepth(DEPTHS.laser);
        scene.events.once(Phaser.Scenes.Events.SHUTDOWN, this.destroy, this);
    }

    private pendingServer: { self: SelfState; ageMs: number; ackInputSeq?: number } | null = null;

    applyServerState(self: SelfState, ageMs: number, ackInputSeq?: number): void {
        this.pendingServer = {
            self,
            ageMs,
            ...(ackInputSeq !== undefined ? { ackInputSeq } : {})
        };
    }

    applyPendingReconcile(ageMs?: number): void {
        if (!this.pendingServer) return;
        const p = this.pendingServer;
        this.pendingServer = null;
        if (p.self.isDead) {
            this.predictor.snapTo(p.self.x, p.self.y);
            this.predictor.localStamina = p.self.stamina;
            this.legGait = createHeroLegGaitState();
            return;
        }
        // Single smooth correction in predictor.reconcile: visual() does not jump on snapshot receipt (ADR 001).
        this.predictor.reconcile(p.self, ageMs ?? p.ageMs, p.ackInputSeq);
    }

    resetPrediction(): void {
        this.pendingServer = null;
        this.predictor.resetForSession();
        this.legGait = createHeroLegGaitState();
    }

    snapTo(x: number, y: number): void {
        this.predictor.snapTo(x, y);
        this.legGait = createHeroLegGaitState();
    }

    setVisible(visible: boolean): void {
        for (const part of [this.sprite, this.weaponSprite, this.armU, this.armB, this.gloves, this.legL, this.legR]) {
            part.setVisible(visible);
        }
        if (!visible) this.laser.setVisible(false);
    }

    flashDamage(): void {
        if (this.destroyed) return;
        this.damageFlashCount += 1;
        for (const part of [this.sprite, this.armU, this.armB, this.gloves]) if (part.visible) part.setTint(0xff3333);
        this.damageTimer?.remove(false);
        this.damageTimer = this.scene.time.delayedCall(90, () => {
            if (this.destroyed) return;
            for (const part of [this.sprite, this.armU, this.armB, this.gloves]) if (part.active) part.clearTint();
        });
    }

    updateVisual(
        enabled: boolean,
        isDead: boolean,
        colliders: readonly ColliderShape[],
        showLaser: boolean,
        deadRotation?: number,
        frameOpts: LocalRigFrameOptions = {}
    ): number {
        const pos = this.predictor.visual();
        const angle =
            isDead && deadRotation !== undefined && Number.isFinite(deadRotation)
                ? deadRotation
                : this.predictor.renderAngle;
        const pose = frameOpts.rigPose ?? IDLE_RIG_POSE;
        // updateVisual is only called in game (not in the lobby), so the body always becomes visible again.
        this.sprite.setVisible(true);
        applyRigPose(
            {
                base: this.sprite,
                weapon: this.weaponSprite,
                armU: this.armU,
                armB: this.armB,
                gloves: this.gloves,
                legL: this.legL,
                legR: this.legR
            },
            {
                x: pos.x,
                y: pos.y,
                angle,
                isDead,
                deadVariant: frameOpts.deadVariant,
                skinVariant: frameOpts.skinVariant ?? 0,
                weaponId: frameOpts.weaponId ?? START_WEAPON,
                weaponUpgraded: frameOpts.weaponUpgraded,
                pose
            }
        );

        // Visual transforms for the living hero's legs only; legacy rig poses without dtSec and death follow the old path.
        this.legGait ??= createHeroLegGaitState();
        if (!isDead && frameOpts.dtSec !== undefined) {
            const legPose = stepHeroLegGait(this.legGait, {
                x: pos.x,
                y: pos.y,
                rotation: angle,
                dtSec: frameOpts.dtSec,
                teleportSeq: frameOpts.teleportSeq ?? 0,
                gait: frameOpts.gait ?? 'idle'
            });
            applyHeroLegsPose(this.legL, this.legR, legPose.legs);
        } else {
            if (isDead) this.legGait = createHeroLegGaitState();
            this.legL.scaleX = 1;
            this.legR.scaleX = 1;
        }

        this.laser.clear();
        if (!enabled || isDead || !showLaser || !pose.laserVisible) {
            this.laser.setVisible(false);
            return angle;
        }
        const m = muzzlePosition(pos.x, pos.y, this.predictor.renderAngle);
        const end = laserEndpoint(m.x, m.y, this.predictor.renderAngle, 2400, colliders, muzzleIgnoreIds(m, colliders));
        this.laser.lineStyle(2, 0xff4444, 0.45).beginPath().moveTo(m.x, m.y).lineTo(end.x, end.y).strokePath();
        this.laser.setVisible(true);
        return angle;
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.damageTimer?.remove(false);
        this.damageTimer = null;
        if (this.laser.active) this.laser.destroy();
        if (this.sprite.active) this.sprite.destroy();
        if (this.weaponSprite.active) this.weaponSprite.destroy();
        if (this.armU.active) this.armU.destroy();
        if (this.armB.active) this.armB.destroy();
        if (this.gloves.active) this.gloves.destroy();
        if (this.legL.active) this.legL.destroy();
        if (this.legR.active) this.legR.destroy();
    }
}
