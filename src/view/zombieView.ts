import type Phaser from 'phaser';

import {
    ZOMBIE_BITE_ANIM_MS,
    ZOMBIE_BITE_STRIKE_MS,
    ZOMBIE_CORPSE_SCALE,
    ZOMBIE_MELEE_SOUND_FAR_RATIO,
    ZOMBIE_MELEE_SOUND_MAX_DIST,
    ZOMBIE_SCREAM_FAR_RATIO,
    ZOMBIE_SCREAM_MAX_HEAR_DIST,
    ZOMBIE_SCREAM_VOLUME,
    ZOMBIE_WINDUP_MS
} from '../../shared/constants.ts';
import type { ColliderShape, Point } from '../../shared/geometry.ts';
import type { GameEvent, ImpactEvent, PlayerState } from '../../shared/protocol.ts';

import { createBipedState, stepBipedGait, type BipedGaitState } from './bipedGait.ts';
import { DEPTHS } from './depths.ts';
import { MIN_PLAY_VOLUME, computeAdaptiveVolume } from './effects.ts';
import type { EffectsManager } from './effectsManager.ts';
import {
    ZombieAnimator,
    ZOMBIE_PART_LAYOUT,
    computeZombieLayers,
    type ZombieLayersPose,
    type ZombiePartSpec
} from './zombieAnim.ts';
import {
    ZOMBIE_HELMET_FLIGHT_DEADLINE_MS,
    ZOMBIE_HELMET_IMPACT_FRESH_MS,
    ZOMBIE_HELMET_SPEC,
    ZOMBIE_HELMET_TOTAL_MS,
    ZOMBIE_LEG_SPEC,
    ZOMBIE_LEG_DRAW_SCALE,
    ZOMBIE_LEG_GAIT,
    ZOMBIE_LEG_TUNE,
    computeZombieHelmetPose,
    computeZombieHelmetSpec,
    computeZombieHelmetStart,
    computeZombieImpactDirection,
    computeZombieVariantCorpse,
    computeZombieVariantLivingParts,
    isZombieHelmetLandingClear,
    isZombieHelmetRouteClear,
    pickZombieVariantId,
    zombieHelmetFallbackAngle,
    type ZombieHelmetImpact,
    type ZombieHelmetPose,
    type ZombieHelmetSpec,
    type ZombieHelmetSpecInput,
    type ZombieVariantCorpse,
    type ZombieVariantId
} from './zombieVariants.ts';

export interface ZombieRenderState {
    id: string;
    x: number;
    y: number;
    rotation: number;
    hp: number; // нормализованный HP 1..100 из PlayerState (у мёртвого 0)
    isDead: boolean;
    teleportSeq: number;
}

export interface ZombieViewDeps {
    effects?: EffectsManager;
    getEffects?: () => EffectsManager | undefined;
    playSound: (key: string, volume: number, rate?: number) => void;
    getHeroPos: () => { x: number; y: number };
    getSelfId: () => string | null;
    getColliders?: () => readonly ColliderShape[];
}

const MAX_PENDING_BITES = 4;
const STRIKE_WINDOW_END_MS = ZOMBIE_WINDUP_MS + ZOMBIE_BITE_STRIKE_MS;
const GROWL_BASE_VOLUME = 0.85;
const GROWL_RATES = [0.92, 1, 1.06] as const;
const BITE_IMPACT_BASE_VOLUME = 0.95;
const BITE_IMPACT_RATE = 0.88;
const DEATH_SCREAM_RATES = [0.92, 0.96, 1.0] as const;

interface BiteClip {
    startAtMs: number;
    variant: number;
    windupPlayed: boolean;
    strikePlayed: boolean;
}

// 8 плоских Image: 4 живых слоя + труп + 2 ноги + отлетевшая каска. Видимость только через setVisible, без Container.
export class ZombieView {
    readonly id: string;
    readonly armU: Phaser.GameObjects.Image;
    readonly armL: Phaser.GameObjects.Image;
    readonly torso: Phaser.GameObjects.Image;
    readonly head: Phaser.GameObjects.Image;
    readonly corpse: Phaser.GameObjects.Image;
    readonly legL: Phaser.GameObjects.Image;
    readonly legR: Phaser.GameObjects.Image;
    readonly helmet: Phaser.GameObjects.Image;

    private readonly deps: ZombieViewDeps;
    private animator: ZombieAnimator;
    private readonly biteQueue: BiteClip[] = [];
    private lifeState: 'alive' | 'dead' = 'alive';
    private everUpdated = false;
    private lastLifeId: string | null = null;
    private lastLifeSeq: number | null = null;
    private variantId: ZombieVariantId = 'a';
    private corpsePose: ZombieVariantCorpse | null = null;
    private corpseAngle = 0;
    private lastHp: number | null = null;
    private nextBiteVariant = 0;
    private lastPoseInput: {
        x: number;
        y: number;
        angle: number;
        phase: number;
        idleSec: number;
        speedNorm: number;
    } | null = null;
    private lastHeadPose: { x: number; y: number; rotation: number } | null = null;
    private lastBodyPose: { x: number; y: number; rotation: number } | null = null;
    private gaitState: BipedGaitState = createBipedState();
    private lastImpact: ZombieHelmetImpact | null = null;
    private helmetSpec: ZombieHelmetSpec | null = null;
    private helmetSearchBase: Omit<ZombieHelmetSpecInput, 'colliders' | 'worldSize'> | null = null;
    private helmetLandedDone = false;
    private helmetFlightEnabled = false;
    private helmetStartAtMs = 0;
    private helmetFlightDeadlineMs = 0;
    private helmetShownPos: Point | null = null;
    private destroyed = false;

    constructor(scene: Phaser.Scene, id: string, deps: ZombieViewDeps) {
        this.id = id;
        this.deps = deps;
        this.animator = new ZombieAnimator(id);
        const makePart = (spec: ZombiePartSpec, depth: number, name: string): Phaser.GameObjects.Image =>
            scene.add
                .image(0, 0, spec.textureKey)
                .setOrigin(spec.originX, spec.originY)
                .setDisplaySize(spec.displayWidth, spec.displayHeight)
                .setDepth(depth)
                .setName(name);

        this.armU = makePart(ZOMBIE_PART_LAYOUT.armU, DEPTHS.zombieArms, 'zombieArmU');
        this.armL = makePart(ZOMBIE_PART_LAYOUT.armL, DEPTHS.zombieArms, 'zombieArmL');
        this.torso = makePart(ZOMBIE_PART_LAYOUT.torso, DEPTHS.heroAndProjectile, 'zombieTorso');
        this.head = makePart(ZOMBIE_PART_LAYOUT.head, DEPTHS.zombieHead, 'zombieHead');
        this.corpse = scene.add
            .image(0, 0, 'zombie-corpse-1')
            .setOrigin(0.5, 0.5)
            .setScale(ZOMBIE_CORPSE_SCALE)
            .setVisible(false)
            .setDepth(DEPTHS.zombieCorpse)
            .setName('zombieCorpse');
        this.legL = scene.add
            .image(0, 0, ZOMBIE_LEG_SPEC.textureKey)
            .setOrigin(ZOMBIE_LEG_SPEC.originX, ZOMBIE_LEG_SPEC.originY)
            .setVisible(false)
            .setDepth(DEPTHS.heroLegs)
            .setName('zombieLegL');
        this.legR = scene.add
            .image(0, 0, ZOMBIE_LEG_SPEC.textureKey)
            .setOrigin(ZOMBIE_LEG_SPEC.originX, ZOMBIE_LEG_SPEC.originY)
            .setVisible(false)
            .setDepth(DEPTHS.heroLegs)
            .setName('zombieLegR');
        this.helmet = scene.add
            .image(0, 0, ZOMBIE_HELMET_SPEC.textureKey)
            .setOrigin(ZOMBIE_HELMET_SPEC.originX, ZOMBIE_HELMET_SPEC.originY)
            .setScale(ZOMBIE_HELMET_SPEC.groundScale)
            .setDepth(DEPTHS.zombieHelmet)
            .setVisible(false)
            .setName('zombieHelmet');
    }

    // Замах стартует сразу по событию (без INTERP_DELAY_MS), только у живого зомби.
    queueBite(nowMs: number): void {
        if (this.destroyed || this.lifeState === 'dead' || !Number.isFinite(nowMs)) return;
        while (this.biteQueue.length >= MAX_PENDING_BITES) this.biteQueue.shift();
        this.biteQueue.push({
            startAtMs: nowMs,
            variant: this.nextBiteVariant++ % GROWL_RATES.length,
            windupPlayed: false,
            strikePlayed: false
        });
    }

    // Попадание пули по зомби для направления отлёта каски: только impact flesh этого зомби.
    noteImpact(ev: ImpactEvent, players: readonly PlayerState[], nowMs: number = performance.now()): void {
        if (this.destroyed || ev.type !== 'impact' || ev.surface !== 'flesh' || ev.id !== this.id) return;
        const fromSnapshot = players.find(
            (p) => p.id === this.id && Number.isFinite(p.teleportSeq) && Number.isFinite(p.x) && Number.isFinite(p.y)
        );
        let seq: number;
        let center: { x: number; y: number };
        if (fromSnapshot) {
            seq = fromSnapshot.teleportSeq;
            center = { x: fromSnapshot.x, y: fromSnapshot.y };
        } else if (this.everUpdated && this.lastLifeSeq !== null && this.lastBodyPose !== null) {
            seq = this.lastLifeSeq;
            center = { x: this.lastBodyPose.x, y: this.lastBodyPose.y };
        } else {
            return; // нельзя связать с жизнью — пропускаем
        }
        const dir = computeZombieImpactDirection(ev, center);
        this.lastImpact = { seq, atMs: Number.isFinite(nowMs) ? nowMs : performance.now(), dir };
    }

    update(r: ZombieRenderState, dtSec: number, nowMs: number): void {
        if (this.destroyed) return;

        // Любое неравенство (id, teleportSeq), включая пропущенные жизни и уменьшение seq — полный сброс жизни.
        if (this.lastLifeId !== r.id || this.lastLifeSeq !== r.teleportSeq) {
            this.resetForLife(r, this.lastLifeId === null);
        }

        if (r.isDead) {
            if (this.lifeState !== 'dead') {
                // Переход живой → мёртвый того же seq (звук/кровь/полёт один раз) против «появился уже мёртвым».
                this.enterCorpse(r, this.everUpdated, nowMs);
            } else {
                this.corpse.setPosition(r.x, r.y).setRotation(this.corpseAngle).setAlpha(1).setVisible(true);
                this.updateHelmet(nowMs);
            }
            this.lastBodyPose = { x: r.x, y: r.y, rotation: r.rotation };
            this.lastHp = r.hp;
            this.everUpdated = true;
            return;
        }

        if (this.lifeState === 'dead') {
            this.exitCorpseToAlive(r);
        }

        for (const part of this.livingParts()) part.setVisible(true);
        this.helmet.setVisible(false);

        // Падение HP даёт только брызги (после респавна/смены жизни lastHp уже равен r.hp — фантомных брызг нет).
        if (this.lastHp !== null && r.hp < this.lastHp) {
            this.emitBlood([{ type: 'playerDamaged', id: this.id, damage: this.lastHp - r.hp, x: r.x, y: r.y }]);
        }
        this.lastHp = r.hp;

        const biteElapsedMs = this.flushBites(nowMs, r.x, r.y);
        const step = this.animator.update({ x: r.x, y: r.y, dtSec, teleportSeq: r.teleportSeq });
        this.lastPoseInput = {
            x: r.x,
            y: r.y,
            angle: r.rotation,
            phase: step.phase,
            idleSec: step.idleSec,
            speedNorm: step.speedNorm
        };
        this.applyPose(computeZombieLayers({ ...this.lastPoseInput, biteElapsedMs }));
        this.lastBodyPose = { x: r.x, y: r.y, rotation: r.rotation };
        this.applyLegs(r, dtSec);
        this.everUpdated = true;
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.biteQueue.length = 0;
        this.lastPoseInput = null;
        this.corpsePose = null;
        this.lastImpact = null;
        this.helmetSpec = null;
        this.helmetSearchBase = null;
        this.helmetShownPos = null;
        this.armU.destroy();
        this.armL.destroy();
        this.torso.destroy();
        this.head.destroy();
        this.corpse.destroy();
        this.legL.destroy();
        this.legR.destroy();
        this.helmet.destroy();
    }

    private resetForLife(r: ZombieRenderState, isFirstUpdate: boolean): void {
        this.lastLifeId = r.id;
        this.lastLifeSeq = r.teleportSeq;
        this.variantId = pickZombieVariantId(r.id, r.teleportSeq);

        // Текстуры/размеры живых слоёв назначаются один раз на жизнь (не на каждом кадре).
        const parts = computeZombieVariantLivingParts(r.id, r.teleportSeq);
        for (const [key, img] of this.livingPartImages()) {
            const spec = parts[key];
            img.setTexture(spec.textureKey)
                .setOrigin(spec.originX, spec.originY)
                .setDisplaySize(spec.displayWidth, spec.displayHeight)
                .setFlipY(false);
        }

        this.lifeState = 'alive';
        this.everUpdated = false;
        this.lastHp = r.hp;
        this.corpsePose = null;
        this.corpseAngle = 0;
        this.corpse.setFlipY(false).setScale(ZOMBIE_CORPSE_SCALE).setVisible(false);
        for (const part of this.livingParts()) part.setVisible(false);
        // На самом первом update сохраняем укусы, пришедшие по WS до первого кадра syncRemotePlayers; на смене жизни чистим.
        if (!isFirstUpdate) {
            this.biteQueue.length = 0;
            this.nextBiteVariant = 0;
        }
        this.lastPoseInput = null;
        this.lastHeadPose = null;
        this.lastBodyPose = null;
        this.animator = new ZombieAnimator(this.id);
        this.gaitState = createBipedState();
        this.resetHelmetState();
    }

    private resetHelmetState(): void {
        this.lastImpact = null;
        this.helmetSpec = null;
        this.helmetSearchBase = null;
        this.helmetLandedDone = false;
        this.helmetFlightEnabled = false;
        this.helmetStartAtMs = 0;
        this.helmetFlightDeadlineMs = 0;
        this.helmetShownPos = null;
        this.helmet
            .setVisible(false)
            .setDepth(DEPTHS.zombieHelmet)
            .setScale(ZOMBIE_HELMET_SPEC.groundScale)
            .setAlpha(1);
    }

    private enterCorpse(r: ZombieRenderState, transitionFromAlive: boolean, nowMs: number): void {
        this.lifeState = 'dead';
        this.biteQueue.length = 0;
        this.corpsePose = computeZombieVariantCorpse(r.id, r.teleportSeq);
        this.corpseAngle = r.rotation + this.corpsePose.angleOffsetRad;

        for (const part of this.livingParts()) part.setVisible(false);

        this.corpse
            .setTexture(this.corpsePose.textureKey)
            .setOrigin(this.corpsePose.originX, this.corpsePose.originY)
            .setFlipY(this.corpsePose.flipY)
            .setScale(this.corpsePose.scale)
            .setPosition(r.x, r.y)
            .setRotation(this.corpseAngle)
            .setAlpha(1)
            .setVisible(true);

        this.helmetSpec = null;
        this.helmetLandedDone = !transitionFromAlive;
        this.helmetFlightEnabled = transitionFromAlive;
        this.helmetStartAtMs = Number.isFinite(nowMs) ? nowMs : 0;
        this.helmetFlightDeadlineMs = this.helmetStartAtMs + ZOMBIE_HELMET_FLIGHT_DEADLINE_MS;
        this.helmetShownPos = null;
        this.helmet.setVisible(false);

        if (this.variantId === 'cHelmet') {
            const start = computeZombieHelmetStart(this.lastHeadPose, { x: r.x, y: r.y });
            const startRot = this.lastHeadPose ? this.lastHeadPose.rotation : r.rotation;
            this.helmetSearchBase = {
                start,
                center: { x: r.x, y: r.y },
                dirAngle: this.resolveHelmetDirAngle(r, nowMs),
                startRot
            };
        } else {
            this.helmetSearchBase = null;
        }

        this.updateHelmet(nowMs);

        if (transitionFromAlive) {
            this.emitBlood([
                { type: 'playerDamaged', id: this.id, damage: 0, x: r.x, y: r.y },
                { type: 'playerDamaged', id: this.id, damage: 0, x: r.x + 8, y: r.y - 6 },
                { type: 'playerDamaged', id: this.id, damage: 0, x: r.x - 7, y: r.y + 8 }
            ]);
            const rate = DEATH_SCREAM_RATES[(r.id.charCodeAt(r.id.length - 1) || 0) % DEATH_SCREAM_RATES.length];
            this.playSpatial(
                'zombie_scream',
                ZOMBIE_SCREAM_VOLUME,
                rate,
                r.x,
                r.y,
                ZOMBIE_SCREAM_MAX_HEAR_DIST,
                ZOMBIE_SCREAM_FAR_RATIO
            );
        }
    }

    private resolveHelmetDirAngle(r: ZombieRenderState, nowMs: number): number {
        const impact = this.lastImpact;
        if (
            impact !== null &&
            impact.seq === r.teleportSeq &&
            Math.abs(nowMs - impact.atMs) <= ZOMBIE_HELMET_IMPACT_FRESH_MS
        ) {
            if (impact.dir !== null) return Math.atan2(impact.dir.y, impact.dir.x);
        }
        return zombieHelmetFallbackAngle(r.id, r.teleportSeq, r.rotation);
    }

    private updateHelmet(nowMs: number): void {
        if (this.variantId !== 'cHelmet') {
            this.helmet.setVisible(false);
            return;
        }

        const safeNowMs = Number.isFinite(nowMs) ? nowMs : this.helmetStartAtMs;
        const colliders = this.deps.getColliders?.() ?? [];

        // Абсолютный дедлайн полёта не сдвигается при перенацеливаниях: после него — только земля или скрытие до чистого места.
        if (this.helmetLandedDone || !this.helmetFlightEnabled || safeNowMs + 1e-6 >= this.helmetFlightDeadlineMs) {
            // Устоявшаяся земля: прежняя проверка только land, без перезапуска полёта (стабильный land без доскальзывания).
            this.helmetLandedDone = true;
            if (this.helmetSpec !== null && !isZombieHelmetLandingClear(this.helmetSpec.land, colliders)) {
                this.helmetSpec = null;
            }
            if (this.helmetSpec === null && this.helmetSearchBase !== null) {
                this.helmetSpec = computeZombieHelmetSpec({ ...this.helmetSearchBase, colliders });
            }
            if (this.helmetSpec === null) {
                this.helmet.setVisible(false);
                return;
            }
            this.applyHelmetPose(computeZombieHelmetPose(this.helmetSpec, ZOMBIE_HELMET_TOTAL_MS));
            return;
        }

        // Полёт/скольжение: проверяем весь маршрут посадки (land, touch и отрезок touch→land).
        if (this.helmetSpec !== null && !isZombieHelmetRouteClear(this.helmetSpec, colliders)) {
            this.helmetSpec = null;
        }
        if (this.helmetSpec === null && this.helmetSearchBase !== null) {
            const candidate = computeZombieHelmetSpec({ ...this.helmetSearchBase, colliders });
            if (candidate !== null && this.helmetShownPos !== null) {
                // Дугу перезапускаем от текущей показанной точки и с нулевого возраста фазы — без скачка на старом ageMs.
                this.helmetSpec = { ...candidate, start: { x: this.helmetShownPos.x, y: this.helmetShownPos.y } };
                this.helmetStartAtMs = safeNowMs;
            } else {
                this.helmetSpec = candidate;
            }
        }
        if (this.helmetSpec === null) {
            this.helmet.setVisible(false);
            return;
        }

        const rawAge = safeNowMs - this.helmetStartAtMs;
        const ageMs = Number.isFinite(rawAge) ? Math.max(0, rawAge) : 0;
        if (ageMs >= ZOMBIE_HELMET_TOTAL_MS) {
            this.helmetLandedDone = true;
        }
        this.applyHelmetPose(computeZombieHelmetPose(this.helmetSpec, ageMs));
    }

    private applyHelmetPose(pose: ZombieHelmetPose): void {
        this.helmet
            .setPosition(pose.x, pose.y)
            .setRotation(pose.rotation)
            .setScale(pose.scale)
            .setDepth(pose.depth)
            .setAlpha(1)
            .setVisible(true);
        this.helmetShownPos = { x: pose.x, y: pose.y };
    }

    private exitCorpseToAlive(r: ZombieRenderState): void {
        this.lifeState = 'alive';
        this.corpse.setVisible(false);
        for (const part of this.livingParts()) part.setVisible(true);
        this.biteQueue.length = 0;
        this.corpsePose = null;
        this.lastHp = r.hp; // синхронизирован с HP новой жизни — переход 0 → 100 не даёт фантомных брызг
        this.lastHeadPose = null;
        this.helmetSpec = null;
        this.helmetSearchBase = null;
        this.helmetLandedDone = false;
        this.helmetFlightEnabled = false;
        this.helmetFlightDeadlineMs = 0;
        this.helmetShownPos = null;
        this.lastImpact = null;
        this.helmet.setVisible(false);
        // Свежий аниматор и история ног: походка/ноги не тянут фазу и позицию из старой точки смерти.
        this.animator = new ZombieAnimator(this.id);
        this.gaitState = createBipedState();
    }

    private livingPartImages(): Array<['armU' | 'armL' | 'torso' | 'head', Phaser.GameObjects.Image]> {
        return [
            ['armU', this.armU],
            ['armL', this.armL],
            ['torso', this.torso],
            ['head', this.head]
        ];
    }

    private livingParts(): readonly Phaser.GameObjects.Image[] {
        return [this.armU, this.armL, this.torso, this.head, this.legL, this.legR];
    }

    // Возвращает elapsedMs активного клипа укуса (или null) и проигрывает рык замаха / удар щелчка ровно один раз.
    private flushBites(nowMs: number, x: number, y: number): number | null {
        let write = 0;
        let activeStartMs: number | null = null;
        for (let i = 0; i < this.biteQueue.length; i++) {
            const b = this.biteQueue[i];
            if (nowMs < b.startAtMs) {
                this.biteQueue[write++] = b;
                continue;
            }
            const ageMs = nowMs - b.startAtMs;
            if (ageMs >= ZOMBIE_BITE_ANIM_MS) continue;
            if (!b.windupPlayed) {
                // После фоновой вкладки целиком пропущенные замах+щелчок не доигрываются звуком в спину.
                if (ageMs >= STRIKE_WINDOW_END_MS) continue;
                b.windupPlayed = true;
                if (ageMs < ZOMBIE_WINDUP_MS) {
                    this.playSpatial(
                        'zombie_growl',
                        GROWL_BASE_VOLUME,
                        GROWL_RATES[b.variant],
                        x,
                        y,
                        ZOMBIE_MELEE_SOUND_MAX_DIST,
                        ZOMBIE_MELEE_SOUND_FAR_RATIO
                    );
                }
            }
            if (!b.strikePlayed && ageMs >= ZOMBIE_WINDUP_MS) {
                b.strikePlayed = true;
                this.playSpatial(
                    'impact_flesh',
                    BITE_IMPACT_BASE_VOLUME,
                    BITE_IMPACT_RATE,
                    x,
                    y,
                    ZOMBIE_MELEE_SOUND_MAX_DIST,
                    ZOMBIE_MELEE_SOUND_FAR_RATIO
                );
            }
            this.biteQueue[write++] = b;
            activeStartMs = b.startAtMs;
        }
        this.biteQueue.length = write;
        return activeStartMs !== null ? nowMs - activeStartMs : null;
    }

    private playSpatial(
        key: string,
        baseVolume: number,
        rate: number,
        x: number,
        y: number,
        maxDist: number,
        farRatio: number
    ): void {
        const hero = this.deps.getHeroPos();
        const dist = Math.hypot(x - hero.x, y - hero.y);
        const volume = computeAdaptiveVolume(dist, maxDist, farRatio) * baseVolume;
        if (volume >= MIN_PLAY_VOLUME && volume > 0) this.deps.playSound(key, volume, rate);
    }

    private applyPose(pose: ZombieLayersPose): void {
        for (const [key, part] of [
            ['armU', this.armU],
            ['armL', this.armL],
            ['torso', this.torso],
            ['head', this.head]
        ] as const) {
            const t = pose[key];
            part.setPosition(t.x, t.y).setRotation(t.rotation).setAlpha(t.alpha);
        }
        this.lastHeadPose = { x: pose.head.x, y: pose.head.y, rotation: pose.head.rotation };
    }

    private applyLegs(r: ZombieRenderState, dtSec: number): void {
        const pose = stepBipedGait(
            this.gaitState,
            { x: r.x, y: r.y, rotation: r.rotation, teleportSeq: r.teleportSeq, dtSec },
            ZOMBIE_LEG_GAIT,
            ZOMBIE_LEG_TUNE
        );
        const images = [this.legL, this.legR];
        const off = ZOMBIE_LEG_SPEC.footLength * ZOMBIE_LEG_DRAW_SCALE;
        for (let i = 0; i < 2; i++) {
            const leg = pose.legs[i];
            const ang = Math.atan2(leg.footWorld.y - leg.hipWorld.y, leg.footWorld.x - leg.hipWorld.x);
            images[i]
                .setPosition(leg.footWorld.x - off * Math.cos(ang), leg.footWorld.y - off * Math.sin(ang))
                .setRotation(ang)
                .setScale(ZOMBIE_LEG_DRAW_SCALE)
                .setAlpha(1)
                .setVisible(true);
        }
    }

    private emitBlood(events: GameEvent[]): void {
        (this.deps.getEffects?.() ?? this.deps.effects)?.handleEvents(
            events,
            this.deps.getHeroPos(),
            this.deps.getSelfId()
        );
    }
}
