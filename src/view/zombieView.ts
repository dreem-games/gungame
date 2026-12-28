import type Phaser from 'phaser';

import {
    ZOMBIE_BITE_ANIM_MS,
    ZOMBIE_BITE_STRIKE_MS,
    ZOMBIE_CORPSE_SCALE,
    ZOMBIE_CORPSE_TEXTURE_KEYS,
    ZOMBIE_MELEE_SOUND_FAR_RATIO,
    ZOMBIE_MELEE_SOUND_MAX_DIST,
    ZOMBIE_RADIUS,
    ZOMBIE_SCREAM_FAR_RATIO,
    ZOMBIE_SCREAM_MAX_HEAR_DIST,
    ZOMBIE_SCREAM_VOLUME,
    ZOMBIE_WINDUP_MS
} from '../../shared/constants.ts';
import type { GameEvent } from '../../shared/protocol.ts';

import { DEPTHS } from './depths.ts';
import { MIN_PLAY_VOLUME, computeAdaptiveVolume } from './effects.ts';
import type { EffectsManager } from './effectsManager.ts';
import {
    ZombieAnimator,
    ZOMBIE_PART_LAYOUT,
    computeZombieCorpsePose,
    computeZombieLayers,
    type ZombieCorpsePose,
    type ZombieLayersPose,
    type ZombiePartSpec
} from './zombieAnim.ts';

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
    playSound: (key: string, volume: number, rate?: number) => void;
    getHeroPos: () => { x: number; y: number };
    getSelfId: () => string | null;
}

const HIT_FLASH_MS = 90;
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

// Явный режим отображения: 'alive' — 4 живых слоя, 'dead' — один статичный лежащий труп (alpha=1, без таймера исчезновения).
export class ZombieView {
    readonly id: string;
    readonly armU: Phaser.GameObjects.Image;
    readonly armL: Phaser.GameObjects.Image;
    readonly torso: Phaser.GameObjects.Image;
    readonly head: Phaser.GameObjects.Image;
    readonly corpse: Phaser.GameObjects.Image;
    readonly hitRing: Phaser.GameObjects.Graphics;

    private readonly deps: ZombieViewDeps;
    private animator: ZombieAnimator;
    private readonly biteQueue: BiteClip[] = [];
    private lifeState: 'alive' | 'dead' = 'alive';
    private everUpdated = false;
    private corpsePose: ZombieCorpsePose | null = null;
    private corpseAngle = 0;
    private lastHp: number | null = null;
    private nextBiteVariant = 0;
    private hitFlashUntilMs = 0;
    private hitRingDrawn = false;
    private lastPoseInput: {
        x: number;
        y: number;
        angle: number;
        phase: number;
        idleSec: number;
        speedNorm: number;
    } | null = null;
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
        // 5-й Image — труп на отдельной WebP-текстуре, origin 0.5, скрыт пока зомби жив (общий scale по X/Y).
        this.corpse = scene.add
            .image(0, 0, ZOMBIE_CORPSE_TEXTURE_KEYS[0])
            .setOrigin(0.5, 0.5)
            .setScale(ZOMBIE_CORPSE_SCALE)
            .setVisible(false)
            .setDepth(DEPTHS.zombieCorpse)
            .setName('zombieCorpse');
        this.hitRing = scene.add.graphics().setDepth(DEPTHS.heroGlove).setName('zombieHitRing');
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

    update(r: ZombieRenderState, dtSec: number, nowMs: number): void {
        if (this.destroyed) return;

        if (r.isDead) {
            if (this.lifeState !== 'dead') {
                // Переход живой → мёртвый (звук смерти + кровь один раз) против «появился уже мёртвым» (без звука и повторных эффектов).
                this.enterCorpse(r, this.everUpdated);
            } else {
                // Труп стоит на серверных координатах, неподвижный угол и alpha = 1 сколь угодно долго.
                this.corpse.setPosition(r.x, r.y).setRotation(this.corpseAngle).setAlpha(1).setVisible(true);
            }
            this.lastHp = r.hp;
            this.everUpdated = true;
            return;
        }

        if (this.lifeState === 'dead') {
            this.exitCorpseToAlive(r);
        }

        // Падение HP даёт только визуальную обратную связь (после респавна lastHp уже равен r.hp — фантомной крови нет).
        if (this.lastHp !== null && r.hp < this.lastHp) {
            this.hitFlashUntilMs = nowMs + HIT_FLASH_MS;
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

        const flashMsLeft = this.hitFlashUntilMs - nowMs;
        if (flashMsLeft > 0) {
            this.hitRing.clear();
            this.hitRing.fillStyle(0xff4b38, 0.28 * (flashMsLeft / HIT_FLASH_MS));
            this.hitRing.fillCircle(r.x, r.y, ZOMBIE_RADIUS * 1.7);
            this.hitRingDrawn = true;
        } else if (this.hitRingDrawn) {
            this.hitRing.clear();
            this.hitRingDrawn = false;
        }
        this.everUpdated = true;
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.biteQueue.length = 0;
        this.lastPoseInput = null;
        this.corpsePose = null;
        this.armU.destroy();
        this.armL.destroy();
        this.torso.destroy();
        this.head.destroy();
        this.corpse.destroy();
        this.hitRing.destroy();
    }

    private enterCorpse(r: ZombieRenderState, transitionFromAlive: boolean): void {
        this.lifeState = 'dead';
        this.biteQueue.length = 0;
        this.corpsePose = computeZombieCorpsePose(r.id, r.teleportSeq);
        this.corpseAngle = r.rotation + this.corpsePose.angleOffsetRad;

        for (const part of this.livingParts()) part.setVisible(false);
        this.hitRing.clear();
        this.hitRingDrawn = false;
        this.hitFlashUntilMs = 0;

        this.corpse
            .setTexture(this.corpsePose.textureKey)
            .setOrigin(0.5, 0.5)
            .setFlipY(this.corpsePose.flipY)
            .setScale(ZOMBIE_CORPSE_SCALE)
            .setPosition(r.x, r.y)
            .setRotation(this.corpseAngle)
            .setAlpha(1)
            .setVisible(true);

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

    private exitCorpseToAlive(r: ZombieRenderState): void {
        this.lifeState = 'alive';
        this.corpse.setVisible(false);
        for (const part of this.livingParts()) part.setVisible(true);
        this.biteQueue.length = 0;
        this.corpsePose = null;
        this.lastHp = r.hp; // синхронизирован с HP новой жизни — переход 0 → 100 не даёт крови/hitRing
        this.hitFlashUntilMs = 0;
        this.hitRing.clear();
        this.hitRingDrawn = false;
        // Свежий аниматор + teleportSeq: походка/дыхание не тянут фазу и позицию из старой точки смерти.
        this.animator = new ZombieAnimator(this.id);
    }

    private livingParts(): readonly Phaser.GameObjects.Image[] {
        return [this.armU, this.armL, this.torso, this.head];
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
    }

    private emitBlood(events: GameEvent[]): void {
        this.deps.effects?.handleEvents(events, this.deps.getHeroPos(), this.deps.getSelfId());
    }
}
