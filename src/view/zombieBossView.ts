import type Phaser from 'phaser';

import { BOSS_ID } from '../../shared/constants.ts';
import type { GameEvent } from '../../shared/protocol.ts';

import { DEPTHS } from './depths.ts';
import { MIN_PLAY_VOLUME, computeAdaptiveVolume } from './effects.ts';
import type { EffectsManager } from './effectsManager.ts';
import {
    ZB_GROWL_BASE_VOLUME,
    ZB_GROWL_FAR_RATIO,
    ZB_GROWL_MAX_DIST,
    createZombieBossAnimState,
    placeLocalOnBody,
    queueZombieBossWindup,
    stepZombieBossAnim,
    stepZombieBossRoar,
    stepZombieBossSounds,
    type ZombieBossAnimState,
    type ZombieBossPose,
    type ZombieBossRenderState,
    type ZbPartPose
} from './zombieBossAnim.ts';
import {
    ZB_ARM_LOWER_LAYER,
    ZB_ARM_UPPER_LAYER,
    ZB_EXHAUST_LEFT_LOCAL,
    ZB_EXHAUST_RIGHT_LOCAL,
    ZB_HEAD_LAYER,
    ZB_LEG_LAYER,
    ZB_TORSO_LAYER
} from './zombieBossArt.ts';
import {
    FLAME_ORIGIN_X,
    FLAME_ORIGIN_Y,
    ZB_EYE_GLOW_TEXTURE,
    ZB_FLAME_TEXTURE,
    ZB_GLOW_TEXTURE,
    ZB_SMOKE_TEXTURE,
    ZB_SMOKE_TEXTURE_SIZE,
    ensureZombieBossFxTextures
} from './zombieBossFxTextures.ts';
import {
    createZombieBossHeartState,
    stepZombieBossHeart,
    stopZombieBossHeart,
    type HeartSoundManagerLike,
    type ZombieBossHeartState
} from './zombieBossHeart.ts';

export interface ZombieBossDeps {
    playSound: (key: string, volume: number, rate?: number) => void;
    getHeroPos: () => { x: number; y: number };
    getSelfId?: () => string | null;
    effects?: EffectsManager;
    getEffects?: () => EffectsManager | undefined;
    getSfxVolumeScale?: () => number;
    isAudioUnlocked?: () => boolean;
}

interface SmokeSlot {
    img: Phaser.GameObjects.Image;
    active: boolean;
    bornMs: number;
    lifeMs: number;
    x: number;
    y: number;
    vx: number;
    vy: number;
    startSize: number;
    endSize: number;
    peakAlpha: number;
    rot: number;
    spin: number;
}

const SMOKE_POOL_SIZE = 48;
const ZB_MAX_SMOKE_SPAWNS_PER_FRAME = 4;
const ZB_SMOKE_MAX_DT_SEC = 0.12;
const ZB_SMOKE_BOSS_VEL_INHERIT = 0.3;
const ZB_SMOKE_BACK_SPEED_BASE = 55;
const ZB_SMOKE_SIDE_SPREAD_PX = 10;
const ZB_SMOKE_SPIN_RAD_PER_SEC = 0.55;

const SMOKE_STYLE_BY_STAGE: Record<
    2 | 3 | 4,
    { lifeMs: number; startSize: number; endSize: number; peakAlpha: number }
> = {
    2: { lifeMs: 1050, startSize: 26, endSize: 66, peakAlpha: 0.34 },
    3: { lifeMs: 1250, startSize: 34, endSize: 96, peakAlpha: 0.5 },
    4: { lifeMs: 1350, startSize: 40, endSize: 115, peakAlpha: 0.58 }
};

const ENGINE_FLAME_OFFSETS: ReadonlyArray<{ dx: number; dy: number }> = [
    { dx: -10, dy: -6 },
    { dx: 9, dy: 3 },
    { dx: -1, dy: 9 }
];

const ZB_GROWL_RATES = [0.8, 0.85, 0.9] as const;

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

// Кибер-зомби босс: 6 плоских Image-слоёв + ADD-свечения пламени/глаз + пул дыма на запечённых CanvasTexture.
// Без setTint и без Container: работает и в WebGL, и в Phaser.CANVAS, и при низкой графике (effects === null).
export class ZombieBossView {
    readonly legL: Phaser.GameObjects.Image;
    readonly legR: Phaser.GameObjects.Image;
    readonly torso: Phaser.GameObjects.Image;
    readonly head: Phaser.GameObjects.Image;
    readonly armL: Phaser.GameObjects.Image;
    readonly armR: Phaser.GameObjects.Image;
    readonly eyeGlow: Phaser.GameObjects.Image;
    readonly engineGlow: Phaser.GameObjects.Image;
    readonly engineFlames: readonly Phaser.GameObjects.Image[];

    private readonly deps: ZombieBossDeps;
    private readonly animState: ZombieBossAnimState = createZombieBossAnimState();
    private readonly heartState: ZombieBossHeartState = createZombieBossHeartState();
    private readonly heartManager: HeartSoundManagerLike;
    private readonly smokePool: SmokeSlot[] = [];
    private smokeCursor = 0;
    private smokeSpreadSign = 1;
    private smokeSpawnSerial = 0;
    private lastHp: number | null = null;
    private lastTeleportSeq: number | null = null;
    private destroyed = false;

    constructor(scene: Phaser.Scene, deps: ZombieBossDeps) {
        this.deps = deps;
        this.heartManager = { add: (key, config) => scene.sound.add(key, config) };
        ensureZombieBossFxTextures(scene.textures);

        this.legL = scene.add
            .image(0, 0, ZB_LEG_LAYER.textureKey)
            .setOrigin(ZB_LEG_LAYER.originX, ZB_LEG_LAYER.originY)
            .setDepth(DEPTHS.heroLegs)
            .setScale(ZB_LEG_LAYER.scale)
            .setName('zombieBossLegL');
        this.legR = scene.add
            .image(0, 0, ZB_LEG_LAYER.textureKey)
            .setOrigin(ZB_LEG_LAYER.originX, ZB_LEG_LAYER.originY)
            .setDepth(DEPTHS.heroLegs)
            .setScale(ZB_LEG_LAYER.scale)
            .setName('zombieBossLegR');
        this.torso = scene.add
            .image(0, 0, ZB_TORSO_LAYER.textureKey)
            .setOrigin(ZB_TORSO_LAYER.originX, ZB_TORSO_LAYER.originY)
            .setDepth(DEPTHS.heroAndProjectile)
            .setScale(ZB_TORSO_LAYER.scale)
            .setName('zombieBossTorso');
        this.head = scene.add
            .image(0, 0, ZB_HEAD_LAYER.textureKey)
            .setOrigin(ZB_HEAD_LAYER.originX, ZB_HEAD_LAYER.originY)
            .setDepth(DEPTHS.zombieHead)
            .setScale(ZB_HEAD_LAYER.scale)
            .setName('zombieBossHead');
        this.armL = scene.add
            .image(0, 0, ZB_ARM_UPPER_LAYER.textureKey)
            .setOrigin(ZB_ARM_UPPER_LAYER.originX, ZB_ARM_UPPER_LAYER.originY)
            .setDepth(DEPTHS.heroArm)
            .setScale(ZB_ARM_UPPER_LAYER.scale)
            .setName('zombieBossArmL');
        this.armR = scene.add
            .image(0, 0, ZB_ARM_LOWER_LAYER.textureKey)
            .setOrigin(ZB_ARM_LOWER_LAYER.originX, ZB_ARM_LOWER_LAYER.originY)
            .setDepth(DEPTHS.heroArm)
            .setScale(ZB_ARM_LOWER_LAYER.scale)
            .setName('zombieBossArmR');

        this.engineGlow = scene.add
            .image(0, 0, ZB_GLOW_TEXTURE)
            .setOrigin(0.5, 0.5)
            .setBlendMode('ADD')
            .setDepth(DEPTHS.zombieBossEngineGlow)
            .setVisible(false)
            .setActive(false)
            .setName('zombieBossEngineGlow');

        const flames: Phaser.GameObjects.Image[] = [];
        for (let i = 0; i < ENGINE_FLAME_OFFSETS.length; i++) {
            flames.push(
                scene.add
                    .image(0, 0, ZB_FLAME_TEXTURE)
                    .setOrigin(FLAME_ORIGIN_X, FLAME_ORIGIN_Y)
                    .setBlendMode('ADD')
                    .setDepth(DEPTHS.fxDebris)
                    .setVisible(false)
                    .setActive(false)
                    .setName(`zombieBossEngineFlame${i}`)
            );
        }
        this.engineFlames = flames;

        this.eyeGlow = scene.add
            .image(0, 0, ZB_EYE_GLOW_TEXTURE)
            .setOrigin(0.5, 0.5)
            .setBlendMode('ADD')
            .setDepth(DEPTHS.bossEyeGlow)
            .setName('zombieBossEyeGlow');

        for (let i = 0; i < SMOKE_POOL_SIZE; i++) {
            const img = scene.add
                .image(0, 0, ZB_SMOKE_TEXTURE)
                .setOrigin(0.5, 0.5)
                .setDepth(DEPTHS.fxSmokeHigh)
                .setVisible(false)
                .setActive(false)
                .setName(`zombieBossSmoke${i}`);
            this.smokePool.push({
                img,
                active: false,
                bornMs: 0,
                lifeMs: 1,
                x: 0,
                y: 0,
                vx: 0,
                vy: 0,
                startSize: 26,
                endSize: 66,
                peakAlpha: 0.34,
                rot: 0,
                spin: 0
            });
        }
    }

    get activeSmokeCount(): number {
        let n = 0;
        for (const slot of this.smokePool) if (slot.active) n++;
        return n;
    }

    queueWindup(angle: number, nowMs: number): void {
        if (this.destroyed) return;
        queueZombieBossWindup(this.animState, angle, nowMs);
    }

    update(r: ZombieBossRenderState, dtSec: number, nowMs: number): void {
        if (this.destroyed) return;

        const pose = stepZombieBossAnim(this.animState, {
            x: r.x,
            y: r.y,
            rotation: r.rotation,
            hp: r.hp,
            teleportSeq: r.teleportSeq,
            dtSec,
            nowMs
        });
        const hero = this.deps.getHeroPos();

        const cues = stepZombieBossSounds(this.animState, {
            x: r.x,
            y: r.y,
            rotation: r.rotation,
            hp: r.hp,
            speed: pose.speed,
            forward: pose.forward,
            lateral: pose.lateral,
            phaseCycles: pose.phaseCycles,
            runModeActive: pose.runModeActive,
            dtSec,
            nowMs,
            heroX: hero.x,
            heroY: hero.y,
            teleportedThisFrame: pose.teleportedThisFrame
        });
        for (const cue of cues) this.deps.playSound(cue.key, cue.volume, cue.rate);

        const isDead = Boolean(r.isDead);
        const roarCues = stepZombieBossRoar(this.animState, {
            hp: r.hp,
            teleportSeq: r.teleportSeq,
            isDead,
            x: r.x,
            y: r.y,
            heroX: hero.x,
            heroY: hero.y,
            dtSec
        });
        // boss_roar идёт через playSfx в GameScene — SFX-громкость умножается там ровно один раз (здесь не масштабируем).
        for (const cue of roarCues) this.deps.playSound(cue.key, cue.volume, cue.rate);

        // Циклы сердцебиения идут через scene.sound.add напрямую (не playSfx), поэтому getSfxVolumeScale умножаем здесь один раз.
        stepZombieBossHeart(this.heartManager, this.heartState, {
            active: !isDead,
            stage: pose.stage,
            distPx: Math.hypot(r.x - hero.x, r.y - hero.y),
            dtSec,
            sfxVolumeScale: this.deps.getSfxVolumeScale ? this.deps.getSfxVolumeScale() : 1,
            audioUnlocked: this.deps.isAudioUnlocked ? this.deps.isAudioUnlocked() : true
        });

        if (pose.windupStarted) {
            const dist = Math.hypot(r.x - hero.x, r.y - hero.y);
            const vol = computeAdaptiveVolume(dist, ZB_GROWL_MAX_DIST, ZB_GROWL_FAR_RATIO) * ZB_GROWL_BASE_VOLUME;
            if (vol >= MIN_PLAY_VOLUME && vol > 0) {
                const idx = (this.animState.windupSerial - 1) % ZB_GROWL_RATES.length;
                this.deps.playSound('zombie_growl', vol, ZB_GROWL_RATES[Math.max(0, idx)]);
            }
        }

        this.applyPart(this.legL, r, pose.legL, ZB_LEG_LAYER.scale);
        this.applyPart(this.legR, r, pose.legR, ZB_LEG_LAYER.scale);
        this.applyPart(this.torso, r, pose.torso, ZB_TORSO_LAYER.scale);
        this.applyPart(this.head, r, pose.head, ZB_HEAD_LAYER.scale);
        this.applyPart(this.armL, r, pose.armL, ZB_ARM_UPPER_LAYER.scale);
        this.applyPart(this.armR, r, pose.armR, ZB_ARM_LOWER_LAYER.scale);

        const windupBoost = pose.windupActive ? 0.25 : 0;
        const eyePos = placeLocalOnBody(r.x, r.y, r.rotation, pose.eyeLocal.x, pose.eyeLocal.y);
        this.eyeGlow
            .setPosition(eyePos.x, eyePos.y)
            .setRotation(r.rotation)
            .setScale(0.85 + 0.12 * Math.sin(nowMs * 0.005) + windupBoost * 0.4)
            .setAlpha(clamp01(0.62 + 0.22 * Math.sin(nowMs * 0.007) + windupBoost))
            .setVisible(true)
            .setActive(true);

        this.updateEngineFire(r, pose, nowMs);
        this.updateSmoke(r, pose, nowMs, dtSec);

        if (this.lastHp !== null && r.hp < this.lastHp && r.teleportSeq === this.lastTeleportSeq) {
            this.emitBlood([{ type: 'playerDamaged', id: BOSS_ID, damage: this.lastHp - r.hp, x: r.x, y: r.y }]);
        }
        this.lastHp = r.hp;
        this.lastTeleportSeq = r.teleportSeq;
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        stopZombieBossHeart(this.heartState);
        this.legL.destroy();
        this.legR.destroy();
        this.torso.destroy();
        this.head.destroy();
        this.armL.destroy();
        this.armR.destroy();
        this.eyeGlow.destroy();
        this.engineGlow.destroy();
        for (const flame of this.engineFlames) flame.destroy();
        for (const slot of this.smokePool) slot.img.destroy();
        this.smokePool.length = 0;
        this.animState.windupQueue.length = 0;
        this.animState.activeWindup = null;
    }

    private applyPart(
        img: Phaser.GameObjects.Image,
        r: ZombieBossRenderState,
        part: ZbPartPose,
        baseScale: number
    ): void {
        const pos = placeLocalOnBody(r.x, r.y, r.rotation, part.lx, part.ly);
        img.setPosition(pos.x, pos.y)
            .setRotation(r.rotation + part.angle)
            .setScale(part.scale * baseScale)
            .setAlpha(part.alpha)
            .setVisible(true)
            .setActive(true);
    }

    private updateEngineFire(r: ZombieBossRenderState, pose: ZombieBossPose, nowMs: number): void {
        if (pose.engineFire <= 0) {
            this.engineGlow.setVisible(false).setActive(false).setAlpha(0);
            for (const flame of this.engineFlames) flame.setVisible(false).setActive(false).setAlpha(0);
            return;
        }
        const center = placeLocalOnBody(r.x, r.y, r.rotation, pose.engineLocal.x, pose.engineLocal.y);
        this.engineGlow
            .setPosition(center.x, center.y)
            .setRotation(r.rotation)
            .setScale(pose.engineFire * (1.7 + 0.25 * Math.sin(nowMs * 0.019)))
            .setAlpha(clamp01(0.55 + 0.2 * Math.sin(nowMs * 0.017)))
            .setVisible(true)
            .setActive(true);

        for (let i = 0; i < this.engineFlames.length; i++) {
            const off = ENGINE_FLAME_OFFSETS[i];
            const jx = 2.5 * Math.sin(nowMs * 0.031 + i * 2.1);
            const jy = 2.5 * Math.cos(nowMs * 0.027 + i * 1.7);
            const p = placeLocalOnBody(
                r.x,
                r.y,
                r.rotation,
                pose.engineLocal.x + off.dx + jx,
                pose.engineLocal.y + off.dy + jy
            );
            const baseScale = 0.5 * pose.engineFire;
            const flickerY = 0.85 + 0.22 * Math.sin(nowMs * 0.037 + i * 2.4);
            const flickerX = 0.9 + 0.14 * Math.sin(nowMs * 0.023 + i * 1.3);
            this.engineFlames[i]
                .setPosition(p.x, p.y)
                .setRotation(0.24 * Math.sin(nowMs * 0.025 + i * 2.4))
                .setScale(baseScale * flickerX, baseScale * flickerY)
                .setAlpha(0.88 + 0.12 * Math.sin(nowMs * 0.043 + i))
                .setVisible(true)
                .setActive(true);
        }
    }

    private updateSmoke(r: ZombieBossRenderState, pose: ZombieBossPose, nowMs: number, dtSec: number): void {
        const dtClamped = Number.isFinite(dtSec) && dtSec > 0 ? Math.min(dtSec, ZB_SMOKE_MAX_DT_SEC) : 0;

        for (const slot of this.smokePool) {
            if (!slot.active) continue;
            const ageMs = nowMs - slot.bornMs;
            if (ageMs >= slot.lifeMs || ageMs < 0) {
                slot.active = false;
                slot.img.setVisible(false).setActive(false).setAlpha(0);
                continue;
            }
            slot.x += slot.vx * dtClamped;
            slot.y += slot.vy * dtClamped;
            const t = Math.min(1, Math.max(0, ageMs / slot.lifeMs));
            const sizePx = slot.startSize + (slot.endSize - slot.startSize) * (1 - (1 - t) * (1 - t));
            const alpha = slot.peakAlpha * Math.min(1, t / 0.12) * (1 - t);
            slot.img
                .setPosition(slot.x, slot.y)
                .setScale(sizePx / ZB_SMOKE_TEXTURE_SIZE)
                .setAlpha(alpha)
                .setRotation(slot.rot + slot.spin * (ageMs / 1000));
        }

        if (pose.smokeIntervalSec <= 0) {
            this.animState.smokeAccumSec = 0;
            return;
        }

        this.animState.smokeAccumSec += dtClamped;
        let spawned = 0;
        while (this.animState.smokeAccumSec >= pose.smokeIntervalSec && spawned < ZB_MAX_SMOKE_SPAWNS_PER_FRAME) {
            this.animState.smokeAccumSec -= pose.smokeIntervalSec;
            this.spawnSmoke(r, pose, nowMs);
            spawned += 1;
        }
        if (this.animState.smokeAccumSec >= pose.smokeIntervalSec) {
            this.animState.smokeAccumSec = pose.smokeIntervalSec * 0.5;
        }
    }

    private spawnSmoke(r: ZombieBossRenderState, pose: ZombieBossPose, nowMs: number): void {
        const stageKey = pose.stage === 4 ? 4 : pose.stage === 3 ? 3 : 2;
        const style = SMOKE_STYLE_BY_STAGE[stageKey];
        const pipe = this.animState.smokeSideToggle ? ZB_EXHAUST_LEFT_LOCAL : ZB_EXHAUST_RIGHT_LOCAL;
        this.animState.smokeSideToggle = !this.animState.smokeSideToggle;
        this.smokeSpreadSign = -this.smokeSpreadSign;
        const spread = this.smokeSpreadSign * ZB_SMOKE_SIDE_SPREAD_PX;

        const tip = placeLocalOnBody(r.x, r.y, r.rotation, pipe.x, pipe.y);
        const cosR = Math.cos(r.rotation);
        const sinR = Math.sin(r.rotation);
        const backSpeed = ZB_SMOKE_BACK_SPEED_BASE + (stageKey - 2) * 15;

        const slot = this.smokePool[this.smokeCursor];
        this.smokeCursor = (this.smokeCursor + 1) % this.smokePool.length;

        slot.active = true;
        slot.bornMs = nowMs;
        slot.lifeMs = style.lifeMs;
        slot.x = tip.x;
        slot.y = tip.y;
        slot.vx = -cosR * backSpeed + pose.vx * ZB_SMOKE_BOSS_VEL_INHERIT + -sinR * spread;
        slot.vy = -sinR * backSpeed + pose.vy * ZB_SMOKE_BOSS_VEL_INHERIT + cosR * spread;
        slot.startSize = style.startSize;
        slot.endSize = style.endSize;
        slot.peakAlpha = style.peakAlpha;
        slot.rot = ((this.smokeSpawnSerial++ % 8) * Math.PI) / 4;
        slot.spin = this.smokeSpreadSign * ZB_SMOKE_SPIN_RAD_PER_SEC;

        slot.img
            .setPosition(tip.x, tip.y)
            .setScale(style.startSize / ZB_SMOKE_TEXTURE_SIZE)
            .setAlpha(0)
            .setRotation(slot.rot)
            .setVisible(true)
            .setActive(true);
    }

    private emitBlood(events: GameEvent[]): void {
        (this.deps.getEffects?.() ?? this.deps.effects)?.handleEvents(
            events,
            this.deps.getHeroPos(),
            this.deps.getSelfId?.() ?? null
        );
    }
}
