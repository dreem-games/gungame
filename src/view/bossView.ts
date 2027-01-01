import type Phaser from 'phaser';

import {
    BOSS_CRITICAL_HP_RATIO,
    BOSS_CRACK_HP_RATIO,
    BOSS_SPARK_DURATION_MS,
    BOSS_SPARK_HP_RATIO,
    BOSS_SPARK_INTERVAL_MS,
    INTERP_DELAY_MS
} from '../../shared/constants.ts';
import type { PlayerShotEvent } from '../../shared/protocol.ts';
import type { FlashManager } from '../core/FlashManager.ts';

import { DEPTHS } from './depths.ts';
import { isSfxCached, playServerEventsFeedback } from './effects.ts';
import type { EffectsManager } from './effectsManager.ts';
import {
    RB_ARM_L_LAYER,
    RB_ARM_R_LAYER,
    RB_BACKPACK,
    RB_EYE_LOCAL,
    RB_FX_TEXTURES,
    RB_HEAD_PIVOT_LOCAL,
    RB_HEAD_LAYER,
    RB_LEG_LAYER,
    RB_TORSO_LAYER,
    ROBOT_SMOKE_BACK_SPEED,
    ROBOT_SMOKE_INTERVAL_SEC,
    ROBOT_SMOKE_MAX_PER_FRAME,
    ROBOT_SMOKE_VEL_INHERIT,
    bossArmMuzzlePosition,
    bossMuzzlePosition,
    createRobotBossAnimState,
    createRobotStepSoundState,
    placeLocalOnBody,
    stepRobotBossAnim,
    stepRobotBossSounds
} from './robotBossAnim.ts';
import type { RobotBossAnimState, RobotStepSoundState } from './robotBossAnim.ts';
import {
    createRobotTurnServoState,
    stepRobotTurnServo,
    stopRobotTurnServo,
    type ServoLoopSoundLike,
    type ServoSoundManagerLike,
    type RobotTurnServoState
} from './robotServo.ts';

export interface BossRenderState {
    x: number;
    y: number;
    rotation: number;
    hp: number; // нормализованный HP 0..100 из PlayerState
    teleportSeq?: number;
    isDead?: boolean;
    bossAimAngle?: number;
    bossArmAngles?: [number, number];
}

export interface BossViewDeps {
    flashManager: FlashManager;
    effects?: EffectsManager;
    getEffects?: () => EffectsManager | undefined;
    getHeroPos: () => { x: number; y: number };
    getSelfId: () => string | null;
    getSfxVolumeScale?: () => number;
    playSound?: (key: string, volume: number, rate?: number) => void;
    removeSound?: (key: string) => void;
    isAudioUnlocked?: () => boolean;
}

export { bossArmMuzzlePosition, bossMuzzlePosition };

export function bossDamageStage(hpPct: number): { cracks: boolean; sparks: boolean; critical: boolean } {
    return {
        cracks: hpPct <= BOSS_CRACK_HP_RATIO * 100,
        sparks: hpPct <= BOSS_SPARK_HP_RATIO * 100,
        critical: hpPct <= BOSS_CRITICAL_HP_RATIO * 100
    };
}

// Плавное свечение с лёгким живым мерцанием красной оптики босса: сумма двух синусоид строго в [0.55, 1.0].
export function bossEyeGlowAlpha(nowMs: number): number {
    return 0.775 + 0.15 * Math.sin(nowMs * 0.0042) + 0.075 * Math.sin(nowMs * 0.0113 + 1.3);
}

const MAX_PENDING_SHOTS = 16;
const STALE_SHOT_WINDOW_MS = INTERP_DELAY_MS * 2;
const MAX_SHOT_FX_PER_FRAME = 4;
const HIT_TINT_DURATION_MS = 70;
const HIT_TINT_COLOR = 0xffc0a0;
const FX_TEX_SIZE = 128;
const FX_MAX_FRAME_DT_SEC = 0.1;

// Разветвлённые узоры молний рюкзака в пикселях холста 128×128 (два разных паттерна для смены кадров).
const ARC_A_PATHS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
    [
        [14, 50],
        [34, 44],
        [48, 62],
        [70, 38],
        [88, 54],
        [114, 66]
    ],
    [
        [48, 62],
        [40, 88],
        [58, 110]
    ],
    [
        [70, 38],
        [84, 20],
        [106, 16]
    ]
];

const ARC_B_PATHS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
    [
        [12, 74],
        [34, 86],
        [56, 62],
        [80, 80],
        [96, 56],
        [116, 42]
    ],
    [
        [56, 62],
        [48, 36],
        [64, 14]
    ],
    [
        [80, 80],
        [90, 108],
        [72, 116]
    ]
];

function strokePaths(
    ctx: CanvasRenderingContext2D,
    paths: ReadonlyArray<ReadonlyArray<readonly [number, number]>>
): void {
    ctx.beginPath();
    for (const path of paths) {
        for (let i = 0; i < path.length; i++) {
            const [x, y] = path[i];
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
    }
    ctx.stroke();
}

function drawArcPattern(
    ctx: CanvasRenderingContext2D,
    paths: ReadonlyArray<ReadonlyArray<readonly [number, number]>>
): void {
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    // 3 прохода: голубой ореол 18 px, средний контур 13 px, белое ядро 9 px — видно и при зуме 0.25, и в Canvas2D.
    ctx.strokeStyle = 'rgba(40, 170, 255, 0.4)';
    ctx.lineWidth = 18;
    strokePaths(ctx, paths);
    ctx.strokeStyle = 'rgba(110, 224, 255, 0.85)';
    ctx.lineWidth = 13;
    strokePaths(ctx, paths);
    ctx.strokeStyle = 'rgba(255, 255, 255, 1)';
    ctx.lineWidth = 9;
    strokePaths(ctx, paths);
}

// 7 запекаемых один раз CanvasTexture с цветом в пикселях: работают в WebGL, Phaser.CANVAS и при low графике без setTint на FX Image.
function ensureRobotBossFxTextures(scene: Phaser.Scene): void {
    const tm = scene.textures;
    if (!tm.exists(RB_FX_TEXTURES.eyeGlow)) {
        const t = tm.createCanvas(RB_FX_TEXTURES.eyeGlow, 64, 80);
        if (t) {
            const ctx = t.context;
            const outer = ctx.createRadialGradient(32, 40, 4, 32, 40, 36);
            outer.addColorStop(0, 'rgba(255, 48, 24, 0.5)');
            outer.addColorStop(0.45, 'rgba(255, 30, 16, 0.24)');
            outer.addColorStop(1, 'rgba(255, 20, 10, 0)');
            ctx.fillStyle = outer;
            ctx.fillRect(0, 0, 64, 80);
            const cores: ReadonlyArray<readonly [number, number]> = [
                [32, 24],
                [35, 40],
                [32, 56]
            ];
            for (const [cx, cy] of cores) {
                const core = ctx.createRadialGradient(cx, cy, 2, cx, cy, 13);
                core.addColorStop(0, 'rgba(255, 200, 160, 0.95)');
                core.addColorStop(0.35, 'rgba(255, 92, 44, 0.9)');
                core.addColorStop(1, 'rgba(255, 40, 16, 0)');
                ctx.fillStyle = core;
                ctx.fillRect(0, 0, 64, 80);
            }
            t.refresh();
        }
    }

    if (!tm.exists(RB_FX_TEXTURES.flame)) {
        const t = tm.createCanvas(RB_FX_TEXTURES.flame, FX_TEX_SIZE, FX_TEX_SIZE);
        if (t) {
            const ctx = t.context;
            // Основание у y≈114 (origin 0.88), остриё строго вверх в координатах текстуры (-Y) в (64, 8).
            const halo = ctx.createRadialGradient(64, 94, 4, 64, 92, 58);
            halo.addColorStop(0, 'rgba(255, 160, 40, 0.5)');
            halo.addColorStop(0.55, 'rgba(245, 90, 12, 0.28)');
            halo.addColorStop(1, 'rgba(200, 40, 0, 0)');
            ctx.fillStyle = halo;
            ctx.fillRect(0, 0, FX_TEX_SIZE, FX_TEX_SIZE);

            ctx.beginPath();
            ctx.moveTo(64, 8);
            ctx.bezierCurveTo(96, 44, 108, 90, 64, 118);
            ctx.bezierCurveTo(20, 90, 32, 44, 64, 8);
            ctx.closePath();
            const grad = ctx.createRadialGradient(64, 98, 6, 64, 80, 64);
            grad.addColorStop(0, 'rgba(255, 246, 170, 1)');
            grad.addColorStop(0.35, 'rgba(255, 196, 48, 0.98)');
            grad.addColorStop(0.7, 'rgba(245, 100, 16, 0.95)');
            grad.addColorStop(1, 'rgba(200, 38, 0, 0.85)');
            ctx.fillStyle = grad;
            ctx.fill();

            ctx.beginPath();
            ctx.moveTo(64, 38);
            ctx.bezierCurveTo(80, 62, 84, 90, 64, 110);
            ctx.bezierCurveTo(44, 90, 48, 62, 64, 38);
            ctx.closePath();
            const coreGrad = ctx.createRadialGradient(64, 98, 2, 64, 92, 30);
            coreGrad.addColorStop(0, 'rgba(255, 255, 235, 0.95)');
            coreGrad.addColorStop(0.5, 'rgba(255, 222, 90, 0.8)');
            coreGrad.addColorStop(1, 'rgba(255, 180, 40, 0)');
            ctx.fillStyle = coreGrad;
            ctx.fill();
            t.refresh();
        }
    }

    if (!tm.exists(RB_FX_TEXTURES.packGlow)) {
        const t = tm.createCanvas(RB_FX_TEXTURES.packGlow, FX_TEX_SIZE, FX_TEX_SIZE);
        if (t) {
            const ctx = t.context;
            const glow = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
            glow.addColorStop(0, 'rgba(255, 124, 28, 0.85)');
            glow.addColorStop(0.45, 'rgba(255, 70, 10, 0.45)');
            glow.addColorStop(1, 'rgba(220, 30, 0, 0)');
            ctx.fillStyle = glow;
            ctx.fillRect(0, 0, FX_TEX_SIZE, FX_TEX_SIZE);
            t.refresh();
        }
    }

    if (!tm.exists(RB_FX_TEXTURES.arcA)) {
        const t = tm.createCanvas(RB_FX_TEXTURES.arcA, FX_TEX_SIZE, FX_TEX_SIZE);
        if (t) {
            drawArcPattern(t.context, ARC_A_PATHS);
            t.refresh();
        }
    }

    if (!tm.exists(RB_FX_TEXTURES.arcB)) {
        const t = tm.createCanvas(RB_FX_TEXTURES.arcB, FX_TEX_SIZE, FX_TEX_SIZE);
        if (t) {
            drawArcPattern(t.context, ARC_B_PATHS);
            t.refresh();
        }
    }

    if (!tm.exists(RB_FX_TEXTURES.arcGlow)) {
        const t = tm.createCanvas(RB_FX_TEXTURES.arcGlow, FX_TEX_SIZE, FX_TEX_SIZE);
        if (t) {
            const ctx = t.context;
            const glow = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
            glow.addColorStop(0, 'rgba(90, 214, 255, 0.78)');
            glow.addColorStop(0.5, 'rgba(40, 160, 255, 0.34)');
            glow.addColorStop(1, 'rgba(20, 120, 255, 0)');
            ctx.fillStyle = glow;
            ctx.fillRect(0, 0, FX_TEX_SIZE, FX_TEX_SIZE);
            t.refresh();
        }
    }

    if (!tm.exists(RB_FX_TEXTURES.smoke)) {
        const t = tm.createCanvas(RB_FX_TEXTURES.smoke, FX_TEX_SIZE, FX_TEX_SIZE);
        if (t) {
            const ctx = t.context;
            const blobs: ReadonlyArray<readonly [number, number, number]> = [
                [64, 64, 52],
                [44, 50, 36],
                [86, 56, 38],
                [56, 88, 36],
                [84, 86, 30]
            ];
            for (const [bx, by, br] of blobs) {
                const g = ctx.createRadialGradient(bx, by, 2, bx, by, br);
                g.addColorStop(0, 'rgba(28, 30, 34, 0.72)');
                g.addColorStop(0.55, 'rgba(38, 41, 46, 0.44)');
                g.addColorStop(1, 'rgba(52, 56, 62, 0)');
                ctx.fillStyle = g;
                ctx.fillRect(0, 0, FX_TEX_SIZE, FX_TEX_SIZE);
            }
            t.refresh();
        }
    }
}

interface SmokeSlot {
    img: Phaser.GameObjects.Image;
    active: boolean;
    x: number;
    y: number;
    vx: number;
    vy: number;
    ageMs: number;
    lifeMs: number;
    startSize: number;
    endSize: number;
    peakAlpha: number;
    rot: number;
    spin: number;
}

/**
 * Многослойный робот-босс: 2 non-slip ноги, торс ok/dmg, голова (быстрее торса) с оптикой, 2 руки-ствола на оси r.rotation,
 * рюкзак FX (свечение/дуги/огонь/дым), hit-tint торса и петля сервопривода. Без setTint на FX Image и без HP-полоски.
 */
export class BossView {
    readonly legL: Phaser.GameObjects.Image;
    readonly legR: Phaser.GameObjects.Image;
    readonly body: Phaser.GameObjects.Image;
    readonly head: Phaser.GameObjects.Image;
    readonly armL: Phaser.GameObjects.Image;
    readonly armR: Phaser.GameObjects.Image;
    readonly eyeGlow: Phaser.GameObjects.Image;

    private readonly scene: Phaser.Scene;
    private readonly deps: BossViewDeps;
    private readonly packArcGlow: Phaser.GameObjects.Image;
    private readonly packArcs: Phaser.GameObjects.Image[] = [];
    private readonly packFireGlow: Phaser.GameObjects.Image;
    private readonly packFlames: Phaser.GameObjects.Image[] = [];
    private readonly smokeSlots: SmokeSlot[] = [];
    private readonly pendingShots: { dueAtMs: number; event: PlayerShotEvent }[] = [];
    private readonly animState: RobotBossAnimState = createRobotBossAnimState();
    private readonly stepSoundState: RobotStepSoundState = createRobotStepSoundState();
    private readonly servoState: RobotTurnServoState = createRobotTurnServoState();
    private readonly servoManager: ServoSoundManagerLike;

    private damagedApplied = false;
    private lastHp: number | null = null;
    private hitFlashUntilMs = 0;
    private tinted = false;
    private lastNowMs: number | null = null;
    private hasRenderedOnce = false;
    private wasCritical = false;
    private smokeTimerSec = 0;
    private smokeSerial = 0;
    private destroyed = false;

    constructor(scene: Phaser.Scene, deps: BossViewDeps) {
        this.scene = scene;
        this.deps = deps;
        ensureRobotBossFxTextures(scene);

        const soundMgr = scene.sound as unknown as {
            add?: (key: string, cfg: { loop: boolean; volume: number }) => unknown;
        } | null;
        this.servoManager = {
            add: (key, cfg): ServoLoopSoundLike | null => {
                if (!soundMgr || typeof soundMgr.add !== 'function') return null;
                return soundMgr.add(key, cfg) as unknown as ServoLoopSoundLike | null;
            }
        };

        this.legL = scene.add
            .image(0, 0, RB_LEG_LAYER.textureKey)
            .setOrigin(RB_LEG_LAYER.originX, RB_LEG_LAYER.originY)
            .setScale(RB_LEG_LAYER.scale)
            .setDepth(DEPTHS.heroLegs)
            .setName('bossLegL');

        this.legR = scene.add
            .image(0, 0, RB_LEG_LAYER.textureKey)
            .setOrigin(RB_LEG_LAYER.originX, RB_LEG_LAYER.originY)
            .setScale(RB_LEG_LAYER.scale)
            .setDepth(DEPTHS.heroLegs)
            .setName('bossLegR');

        this.body = scene.add
            .image(0, 0, RB_TORSO_LAYER.textureKey)
            .setOrigin(RB_TORSO_LAYER.originX, RB_TORSO_LAYER.originY)
            .setScale(RB_TORSO_LAYER.scale)
            .setDepth(DEPTHS.heroAndProjectile)
            .setName('bossBody');

        this.head = scene.add
            .image(0, 0, RB_HEAD_LAYER.textureKey)
            .setOrigin(RB_HEAD_LAYER.originX, RB_HEAD_LAYER.originY)
            .setScale(RB_HEAD_LAYER.scale)
            .setDepth(DEPTHS.zombieHead)
            .setName('bossHead');

        this.armL = scene.add
            .image(0, 0, RB_ARM_L_LAYER.textureKey)
            .setOrigin(RB_ARM_L_LAYER.originX, RB_ARM_L_LAYER.originY)
            .setScale(RB_ARM_L_LAYER.scale)
            .setDepth(DEPTHS.heroArm)
            .setName('bossArmL');

        this.armR = scene.add
            .image(0, 0, RB_ARM_R_LAYER.textureKey)
            .setOrigin(RB_ARM_R_LAYER.originX, RB_ARM_R_LAYER.originY)
            .setScale(RB_ARM_R_LAYER.scale)
            .setDepth(DEPTHS.heroArm)
            .setName('bossArmR');

        this.eyeGlow = scene.add
            .image(0, 0, RB_FX_TEXTURES.eyeGlow)
            .setOrigin(0.5, 0.5)
            .setBlendMode('ADD')
            .setDepth(DEPTHS.bossEyeGlow)
            .setVisible(true)
            .setActive(true)
            .setName('bossEyeGlow');

        this.packArcGlow = scene.add
            .image(0, 0, RB_FX_TEXTURES.arcGlow)
            .setOrigin(0.5, 0.5)
            .setScale(0.55)
            .setBlendMode('ADD')
            .setDepth(DEPTHS.robotBossBackGlow)
            .setAlpha(0)
            .setVisible(false)
            .setName('bossArcGlow');

        for (const key of [RB_FX_TEXTURES.arcA, RB_FX_TEXTURES.arcB]) {
            this.packArcs.push(
                scene.add
                    .image(0, 0, key)
                    .setOrigin(0.5, 0.5)
                    .setScale(0.46, 0.46)
                    .setBlendMode('ADD')
                    .setDepth(DEPTHS.robotBossArc)
                    .setAlpha(0)
                    .setVisible(false)
                    .setName('bossSpark')
            );
        }

        this.packFireGlow = scene.add
            .image(0, 0, RB_FX_TEXTURES.packGlow)
            .setOrigin(0.5, 0.5)
            .setScale(0.6, 0.6)
            .setBlendMode('ADD')
            .setDepth(DEPTHS.robotBossBackGlow)
            .setAlpha(0)
            .setVisible(false)
            .setName('bossFireGlow');

        for (let i = 0; i < 3; i++) {
            this.packFlames.push(
                scene.add
                    .image(0, 0, RB_FX_TEXTURES.flame)
                    .setOrigin(0.5, 0.88)
                    .setBlendMode('ADD')
                    .setDepth(DEPTHS.fireFlame)
                    .setAlpha(0)
                    .setVisible(false)
                    .setName('bossFlame')
            );
        }

        for (let i = 0; i < 16; i++) {
            const img = scene.add
                .image(0, 0, RB_FX_TEXTURES.smoke)
                .setOrigin(0.5, 0.5)
                .setDepth(DEPTHS.fxSmokeHigh)
                .setAlpha(0)
                .setVisible(false)
                .setName('bossSmoke');
            this.smokeSlots.push({
                img,
                active: false,
                x: 0,
                y: 0,
                vx: 0,
                vy: 0,
                ageMs: 0,
                lifeMs: 1500,
                startSize: 24,
                endSize: 78,
                peakAlpha: 0.56,
                rot: 0,
                spin: 0
            });
        }
    }

    queueShots(events: readonly PlayerShotEvent[], nowMs: number): void {
        if (this.destroyed) return;
        for (const event of events) {
            if (event.type !== 'playerShot') continue;
            while (this.pendingShots.length >= MAX_PENDING_SHOTS) this.pendingShots.shift();
            this.pendingShots.push({ dueAtMs: nowMs + INTERP_DELAY_MS, event });
        }
    }

    update(r: BossRenderState, nowMs: number, dtSec?: number): void {
        if (this.destroyed) return;

        const frameDtSec =
            dtSec !== undefined && Number.isFinite(dtSec)
                ? Math.max(0, dtSec)
                : this.lastNowMs !== null && nowMs > this.lastNowMs
                  ? (nowMs - this.lastNowMs) / 1000
                  : 0;
        this.lastNowMs = nowMs;

        const pose = stepRobotBossAnim(this.animState, {
            x: r.x,
            y: r.y,
            rotation: r.rotation,
            teleportSeq: r.teleportSeq ?? 0,
            dtSec: frameDtSec,
            ...(r.bossAimAngle !== undefined ? { headAngle: r.bossAimAngle } : {})
        });

        if (pose.lifeReset && this.hasRenderedOnce) {
            // Смена жизни/seq: сбрасываем чужие эффекты и старые выстрелы далеко от нового центра, новые выстрелы сохраняем.
            let write = 0;
            for (let i = 0; i < this.pendingShots.length; i++) {
                const item = this.pendingShots[i];
                if (Math.hypot(item.event.x - r.x, item.event.y - r.y) <= 900) this.pendingShots[write++] = item;
            }
            this.pendingShots.length = write;
            this.clearAllSmoke();
            this.wasCritical = false;
            this.smokeTimerSec = 0;
            this.hitFlashUntilMs = 0;
            if (this.tinted) {
                this.tinted = false;
                this.body.clearTint();
            }
        }
        this.hasRenderedOnce = true;

        // Ноги: мировой бедренный пивот из gait, единый равномерный scale и rotation = legHeading + angle.
        const legParts = [this.legL, this.legR];
        for (let i = 0; i < 2; i++) {
            const leg = pose.legs[i];
            legParts[i]
                .setPosition(leg.hipWorld.x, leg.hipWorld.y)
                .setRotation(pose.legHeading + leg.angle)
                .setScale(leg.scale);
        }

        // Корпус с подвеской, голова на шейном пивоте торса со своим более быстрым углом, руки строго по r.rotation и (r.x, r.y).
        this.body.setPosition(pose.baseX, pose.baseY).setRotation(pose.torsoAngle);
        const headPos = placeLocalOnBody(
            pose.baseX,
            pose.baseY,
            pose.torsoAngle,
            RB_HEAD_PIVOT_LOCAL.x,
            RB_HEAD_PIVOT_LOCAL.y
        );
        this.head.setPosition(headPos.x, headPos.y).setRotation(pose.headAngle);

        const armLPos = placeLocalOnBody(
            r.x,
            r.y,
            r.rotation,
            RB_ARM_L_LAYER.shoulderLocalX,
            RB_ARM_L_LAYER.shoulderLocalY
        );
        const armRPos = placeLocalOnBody(
            r.x,
            r.y,
            r.rotation,
            RB_ARM_R_LAYER.shoulderLocalX,
            RB_ARM_R_LAYER.shoulderLocalY
        );
        this.armL.setPosition(armLPos.x, armLPos.y).setRotation(r.bossArmAngles ? r.bossArmAngles[0] : r.rotation);
        this.armR.setPosition(armRPos.x, armRPos.y).setRotation(r.bossArmAngles ? r.bossArmAngles[1] : r.rotation);

        const eyePos = placeLocalOnBody(this.head.x, this.head.y, pose.headAngle, RB_EYE_LOCAL.x, RB_EYE_LOCAL.y);
        this.eyeGlow
            .setPosition(eyePos.x, eyePos.y)
            .setRotation(pose.headAngle)
            .setAlpha(bossEyeGlowAlpha(nowMs))
            .setVisible(this.body.visible && this.body.active)
            .setActive(this.body.active);

        if (!pose.lifeReset && this.lastHp !== null && r.hp < this.lastHp) {
            this.hitFlashUntilMs = nowMs + HIT_TINT_DURATION_MS;
        }
        this.lastHp = r.hp;
        const shouldTint = nowMs < this.hitFlashUntilMs;
        if (shouldTint !== this.tinted) {
            this.tinted = shouldTint;
            if (shouldTint) this.body.setTint(HIT_TINT_COLOR);
            else this.body.clearTint();
        }

        const stage = bossDamageStage(r.hp);
        if (stage.cracks !== this.damagedApplied) {
            this.damagedApplied = stage.cracks;
            const bodyKey = stage.cracks ? RB_TORSO_LAYER.damagedTextureKey : RB_TORSO_LAYER.textureKey;
            const armLKey = stage.cracks ? RB_ARM_L_LAYER.damagedTextureKey : RB_ARM_L_LAYER.textureKey;
            const armRKey = stage.cracks ? RB_ARM_R_LAYER.damagedTextureKey : RB_ARM_R_LAYER.textureKey;
            this.setLayerTexture(this.body, bodyKey);
            this.setLayerTexture(this.armL, armLKey);
            this.setLayerTexture(this.armR, armRKey);
        }

        const fxDt = Math.min(FX_MAX_FRAME_DT_SEC, frameDtSec);
        this.updateBackpackSparks(stage.sparks, nowMs, pose.baseX, pose.baseY, pose.torsoAngle);
        this.updateBackpackFire(stage.critical, nowMs, pose.baseX, pose.baseY, pose.torsoAngle);
        this.updateSmoke(stage.critical && !r.isDead, fxDt, pose.baseX, pose.baseY, pose.torsoAngle, pose.vx, pose.vy);

        // Звуки робота: петля сервопривода поворота и one-shot шаг по постановке стопы (оба гейтятся кэшем и разблокировкой).
        const heroPos = this.deps.getHeroPos();
        const distPx = Math.hypot(r.x - heroPos.x, r.y - heroPos.y);
        const audioUnlocked = this.deps.isAudioUnlocked ? this.deps.isAudioUnlocked() : true;
        const sfxVolumeScale = this.deps.getSfxVolumeScale ? this.deps.getSfxVolumeScale() : 1;

        stepRobotTurnServo(this.servoManager, this.servoState, {
            dtSec: frameDtSec,
            torsoOmegaRadPerSec: pose.torsoOmegaRadPerSec,
            distPx,
            sfxVolumeScale,
            audioUnlocked,
            keyReady: isSfxCached(this.scene, 'robot_turn'),
            aimJump: pose.aimJump,
            teleported: pose.teleportedThisFrame,
            isDead: r.isDead === true,
            destroyed: this.destroyed
        });

        const stepCues = stepRobotBossSounds(this.stepSoundState, {
            dtSec: frameDtSec,
            landed: pose.landed,
            teleportedThisFrame: pose.teleportedThisFrame,
            isDead: r.isDead === true,
            speed: pose.speed,
            distToHero: distPx,
            stepReady: isSfxCached(this.scene, 'robot_step'),
            teleportSeq: r.teleportSeq ?? 0
        });
        if (this.deps.playSound) {
            for (const cue of stepCues) this.deps.playSound(cue.key, cue.volume, cue.rate);
        }

        this.flushDueShots(nowMs);
    }

    // В Phaser runtime setTexture принимает (key, frame, updateSize, updateOrigin); тип Image сужает сигнатуру до 2 аргументов.
    // Передаём undefined + false + false, чтобы смена WebP ok/dmg не трогала origin и масштаб слоя.
    private setLayerTexture(img: Phaser.GameObjects.Image, key: string): void {
        const fn = img.setTexture as (
            textureKey: string,
            frame?: string,
            updateSize?: boolean,
            updateOrigin?: boolean
        ) => unknown;
        fn.call(img, key, undefined, false, false);
    }

    private updateBackpackSparks(
        activeSparks: boolean,
        nowMs: number,
        baseX: number,
        baseY: number,
        torsoAngle: number
    ): void {
        let activeIndex = -1;
        if (activeSparks) {
            const interval = BOSS_SPARK_INTERVAL_MS;
            const inWindow = ((nowMs % interval) + interval) % interval;
            activeIndex =
                inWindow < BOSS_SPARK_DURATION_MS ? 0 : inWindow >= interval - BOSS_SPARK_DURATION_MS ? 1 : -1;
        }

        if (activeIndex >= 0) {
            const arcPos = placeLocalOnBody(baseX, baseY, torsoAngle, RB_BACKPACK.arcLocal.x, RB_BACKPACK.arcLocal.y);
            this.packArcGlow
                .setPosition(arcPos.x, arcPos.y)
                .setRotation(torsoAngle)
                .setScale(0.55)
                .setAlpha(0.45)
                .setVisible(true);
        } else {
            this.packArcGlow.setVisible(false).setAlpha(0);
        }

        for (let i = 0; i < this.packArcs.length; i++) {
            const arc = this.packArcs[i];
            if (activeIndex === i) {
                const arcPos = placeLocalOnBody(
                    baseX,
                    baseY,
                    torsoAngle,
                    RB_BACKPACK.arcLocal.x,
                    RB_BACKPACK.arcLocal.y
                );
                arc.setPosition(arcPos.x, arcPos.y)
                    .setRotation(torsoAngle + (i === 0 ? -0.2 : 0.22))
                    .setScale(0.46, 0.46)
                    .setAlpha(0.95)
                    .setVisible(true);
            } else {
                arc.setVisible(false).setAlpha(0);
            }
        }
    }

    private updateBackpackFire(
        critical: boolean,
        nowMs: number,
        baseX: number,
        baseY: number,
        torsoAngle: number
    ): void {
        if (!critical) {
            this.packFireGlow.setVisible(false).setAlpha(0);
            for (const fl of this.packFlames) fl.setVisible(false).setAlpha(0);
            return;
        }

        const glowPos = placeLocalOnBody(
            baseX,
            baseY,
            torsoAngle,
            RB_BACKPACK.fireGlowLocal.x,
            RB_BACKPACK.fireGlowLocal.y
        );
        const glowAlpha = 0.42 + 0.11 * Math.sin(nowMs * 0.017) + 0.08 * Math.sin(nowMs * 0.037 + 0.7);
        this.packFireGlow
            .setPosition(glowPos.x, glowPos.y)
            .setRotation(torsoAngle)
            .setScale(0.6, 0.6)
            .setAlpha(glowAlpha)
            .setVisible(true);

        for (let i = 0; i < this.packFlames.length; i++) {
            const fl = this.packFlames[i];
            const local = RB_BACKPACK.flameLocals[i];
            const pos = placeLocalOnBody(baseX, baseY, torsoAngle, local.x, local.y);
            const flicker = Math.sin(nowMs * 0.023 + i * 1.7) * 0.12;
            // Боковые языки 0.42..0.62, центральный 0.32..0.48; ширина пропорциональна ~0.85 длины.
            const scaleY =
                i === 2 ? 0.4 + 0.08 * Math.sin(nowMs * 0.027 + 1.3) : 0.52 + 0.1 * Math.sin(nowMs * 0.021 + i * 2.1);
            const scaleX = scaleY * 0.85;
            const alpha = 0.85 + 0.1 * Math.sin(nowMs * 0.031 + i * 0.9);
            fl.setPosition(pos.x, pos.y)
                .setRotation(torsoAngle - Math.PI / 2 + flicker)
                .setScale(scaleX, scaleY)
                .setAlpha(alpha)
                .setVisible(true);
        }
    }

    private clearAllSmoke(): void {
        for (const slot of this.smokeSlots) {
            slot.active = false;
            slot.img.setVisible(false).setAlpha(0);
        }
    }

    private drawSmokeSlot(slot: SmokeSlot): void {
        const t = Math.min(1, Math.max(0, slot.ageMs / slot.lifeMs));
        const size = slot.startSize + (slot.endSize - slot.startSize) * t;
        const fadeIn = Math.min(1, t / 0.12);
        const alpha = slot.peakAlpha * fadeIn * (1 - t);
        slot.img
            .setPosition(slot.x, slot.y)
            .setRotation(slot.rot + slot.spin * (slot.ageMs / 1000))
            .setScale(size / FX_TEX_SIZE, size / FX_TEX_SIZE)
            .setAlpha(alpha)
            .setVisible(true);
    }

    private spawnSmoke(baseX: number, baseY: number, torsoAngle: number, vxBody: number, vyBody: number): void {
        let slot: SmokeSlot | null = null;
        for (const s of this.smokeSlots) {
            if (!s.active) {
                slot = s;
                break;
            }
        }
        // Пул рассчитан на ≤14 одновременных клубов; при аномальном переполнении не обрезаем живой клуб раньше срока.
        if (!slot) return;

        const serial = this.smokeSerial++;
        const nozzle = RB_BACKPACK.smokeNozzlesLocal[serial % RB_BACKPACK.smokeNozzlesLocal.length];
        const spread = (serial % 2 === 0 ? 1 : -1) * 10;
        const p = placeLocalOnBody(baseX, baseY, torsoAngle, nozzle.x, nozzle.y);
        const cosA = Math.cos(torsoAngle);
        const sinA = Math.sin(torsoAngle);

        slot.active = true;
        slot.x = p.x;
        slot.y = p.y;
        slot.vx = -cosA * ROBOT_SMOKE_BACK_SPEED + vxBody * ROBOT_SMOKE_VEL_INHERIT - sinA * spread;
        slot.vy = -sinA * ROBOT_SMOKE_BACK_SPEED + vyBody * ROBOT_SMOKE_VEL_INHERIT + cosA * spread;
        slot.ageMs = 0;
        slot.lifeMs = 1500 + (serial % 4) * 60;
        slot.startSize = 24;
        slot.endSize = 78;
        slot.peakAlpha = 0.56;
        slot.rot = (serial * 1.7) % (Math.PI * 2);
        slot.spin = serial % 2 === 0 ? 0.55 : -0.55;
        this.drawSmokeSlot(slot);
    }

    private updateSmoke(
        criticalAlive: boolean,
        dtSec: number,
        baseX: number,
        baseY: number,
        torsoAngle: number,
        vxBody: number,
        vyBody: number
    ): void {
        // Выпущенные клубы движутся по своим мировым vx/vy (инерция мира) и доживают даже после выхода HP из critical.
        const dtMs = dtSec * 1000;
        for (const slot of this.smokeSlots) {
            if (!slot.active) {
                slot.img.setVisible(false).setAlpha(0);
                continue;
            }
            slot.ageMs += dtMs;
            if (slot.ageMs >= slot.lifeMs) {
                slot.active = false;
                slot.img.setVisible(false).setAlpha(0);
                continue;
            }
            slot.x += slot.vx * dtSec;
            slot.y += slot.vy * dtSec;
            this.drawSmokeSlot(slot);
        }

        if (!criticalAlive) {
            this.wasCritical = false;
            this.smokeTimerSec = 0;
            return;
        }

        if (!this.wasCritical) {
            this.wasCritical = true;
            this.smokeTimerSec = 0;
            // На первом кадре входа в critical сразу 1 клуб.
            this.spawnSmoke(baseX, baseY, torsoAngle, vxBody, vyBody);
            return;
        }

        this.smokeTimerSec += dtSec;
        let spawned = 0;
        while (this.smokeTimerSec + 1e-9 >= ROBOT_SMOKE_INTERVAL_SEC && spawned < ROBOT_SMOKE_MAX_PER_FRAME) {
            this.smokeTimerSec -= ROBOT_SMOKE_INTERVAL_SEC;
            this.spawnSmoke(baseX, baseY, torsoAngle, vxBody, vyBody);
            spawned++;
        }
        if (this.smokeTimerSec >= ROBOT_SMOKE_INTERVAL_SEC) this.smokeTimerSec = ROBOT_SMOKE_INTERVAL_SEC;
    }

    private flushDueShots(nowMs: number): void {
        if (this.pendingShots.length === 0) return;
        // Созревшие и свежие играем (не больше лимита за кадр), протухшие после лага/фона отбрасываем без залпа звуков.
        let write = 0;
        const due: PlayerShotEvent[] = [];
        for (let i = 0; i < this.pendingShots.length; i++) {
            const item = this.pendingShots[i];
            if (item.dueAtMs > nowMs) {
                this.pendingShots[write++] = item;
            } else if (item.dueAtMs >= nowMs - STALE_SHOT_WINDOW_MS && due.length < MAX_SHOT_FX_PER_FRAME) {
                due.push(item.event);
            }
        }
        this.pendingShots.length = write;
        if (due.length === 0) return;
        playServerEventsFeedback(
            this.scene,
            due,
            this.deps.getHeroPos(),
            this.deps.getSelfId(),
            this.deps.flashManager,
            () => {},
            this.deps.getEffects?.() ?? this.deps.effects,
            this.deps.getSfxVolumeScale?.() ?? 1
        );
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        // Владелец петли — только этот handle через stopRobotTurnServo (никакого removeByKey('robot_turn')).
        stopRobotTurnServo(this.servoState);
        this.deps.removeSound?.('robot_step');
        this.pendingShots.length = 0;
        this.lastHp = null;
        this.legL.destroy();
        this.legR.destroy();
        this.body.destroy();
        this.head.destroy();
        this.armL.destroy();
        this.armR.destroy();
        this.eyeGlow.destroy();
        this.packArcGlow.destroy();
        for (const arc of this.packArcs) arc.destroy();
        this.packArcs.length = 0;
        this.packFireGlow.destroy();
        for (const fl of this.packFlames) fl.destroy();
        this.packFlames.length = 0;
        for (const slot of this.smokeSlots) slot.img.destroy();
        this.smokeSlots.length = 0;
        // Кэшированные CanvasTexture в TextureManager остаются для следующих инстансов.
    }
}
