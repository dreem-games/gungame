import Phaser from 'phaser';

import {
    BARREL_LOCAL_X,
    BARREL_LOCAL_Y,
    BLAST_KNOCKBACK_SPEED,
    DASH_SPEED,
    DEFAULT_VIEW_RADIUS,
    OIL_SLOW_MULTIPLIER,
    RUN_SPEED,
    SWITCH_DELAY_MS,
    WALK_SPEED,
    WORLD_SIZE
} from '../../shared/constants.ts';
import { colliderFromState } from '../../shared/geometry.ts';
import type { ColliderShape } from '../../shared/geometry.ts';
import type { SnapshotMessage } from '../../shared/protocol.ts';
import { WEAPON_IDS, WEAPONS } from '../../shared/weapons.ts';
import {
    emitHudHealth,
    emitHudProgress,
    emitHudStamina,
    emitHudWeapon,
    emitUiOverlay,
    onUiReady
} from '../core/events.ts';
import { FlashManager } from '../core/FlashManager.ts';
import { InputManager } from '../core/InputManager.ts';
import { NetworkManager } from '../core/NetworkManager.ts';
import { computeOverlayState } from '../core/overlay.ts';
import { setHeroFrame } from '../player/heroFrame.ts';
import { createHeroLegs, type HeroLegs, legMoveVelocity } from '../player/heroLegs.ts';
import { IdleBreath } from '../player/idleBreath.ts';
import { LocalHeroController } from '../player/LocalHeroController.ts';
import { playServerEventsFeedback } from '../view/effects.ts';
import { EffectsManager } from '../view/effectsManager.ts';
import { drawArenaBackdrop, ObjectViewSync, type ObjectViewObject } from '../view/objectView.ts';

const MAX_VFX_SPEED = DASH_SPEED + BLAST_KNOCKBACK_SPEED;

export class GameScene extends Phaser.Scene {
    network!: NetworkManager;
    localHero!: LocalHeroController;
    flashManager!: FlashManager;
    objectViewSync!: ObjectViewSync;
    inputManager!: InputManager;
    effects!: EffectsManager;

    readonly remoteSprites = new Map<string, Phaser.GameObjects.Sprite>();
    private localLegs: HeroLegs | null = null;
    private localBreath = new IdleBreath();
    private readonly remoteLegs = new Map<string, HeroLegs>();
    private readonly prevMap = new Map<
        string,
        { x: number; y: number; teleportSeq: number; amp: number; phase: number; breath: IdleBreath }
    >();
    private readonly localPrev = { x: 0, y: 0, teleportSeq: -1, amp: 0, phase: 0 };
    private unsubscribeUiReady: (() => void) | null = null;
    private colliders: ColliderShape[] = [];
    private inputAccumMs = 0;
    private lastPlayerId: string | null = null;
    private lastOverlay = { text: '', visible: false };
    private lastAmmoKey = '';

    get objectViews(): Map<string, ObjectViewObject> {
        return this.objectViewSync.views;
    }

    constructor() {
        super('GameScene');
    }

    create(): void {
        this.lastPlayerId = null;
        this.lastAmmoKey = '';
        this.lastOverlay = { text: '', visible: false };
        this.remoteSprites.clear();
        this.prevMap.clear();
        this.localBreath = new IdleBreath();
        this.localPrev.teleportSeq = -1;
        this.localPrev.amp = 0;
        this.inputAccumMs = 0;
        drawArenaBackdrop(this, WORLD_SIZE);

        this.objectViewSync = new ObjectViewSync(this);
        this.effects = new EffectsManager(this);
        this.inputManager = new InputManager(this);
        this.flashManager = new FlashManager(this, () => this.colliders);
        if (!this.network) this.network = new NetworkManager({ viewRadius: DEFAULT_VIEW_RADIUS });

        this.localHero = new LocalHeroController(this, WORLD_SIZE / 2, WORLD_SIZE / 2);
        this.clearHeroLegs();
        this.localLegs = createHeroLegs(this, 'localHeroLeg');
        this.cameras.main
            .setBounds(0, 0, WORLD_SIZE, WORLD_SIZE)
            .setZoom(0.5)
            .startFollow(this.localHero.sprite, true, 1, 1);

        this.network.onSnapshot = (msg) => this.handleSnapshot(msg);
        this.network.onStateChange = () => this.pushOverlay();
        this.unsubscribeUiReady = onUiReady(this.game, () => this.pushHud());
        if (!this.scene.isActive('UIScene')) this.scene.launch('UIScene');

        if (this.network.self) {
            this.localHero.snapTo(this.network.self.x, this.network.self.y);
            this.localHero.predictor.reconcile(this.network.self, 0);
        }
        this.pushHud();
        this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.cleanupScene, this);
    }

    update(_time: number, delta: number): void {
        this.inputManager.update();
        this.inputManager.updateTrigger(this.input.activePointer.leftButtonDown());

        const self = this.network.self;
        const ready = this.network.isReady();
        const enabled = ready && self !== null && !self.isDead;
        const dashEdge = this.inputManager.consumeDash();
        const reloadEdge = this.inputManager.consumeReload();
        const weaponDelta = this.inputManager.consumeWeaponDelta(this.inputManager.getSelectedSlot());

        if (this.inputManager.consumeConfirm()) {
            if (!ready) this.network.retryNow();
            else if (self?.isDead) this.network.sendRespawn();
        }
        if (enabled && reloadEdge) this.network.sendReload();
        if (enabled && weaponDelta !== null && self) {
            const cur = WEAPON_IDS.indexOf(self.weaponId);
            const next =
                WEAPON_IDS[(((cur + weaponDelta) % WEAPON_IDS.length) + WEAPON_IDS.length) % WEAPON_IDS.length];
            this.network.sendSwitchWeapon(next);
        }

        const visual = this.localHero.predictor.visual();
        const aimTarget = this.computeAimTarget(visual.x, visual.y, this.localHero.predictor.renderAngle);
        let slowed = false;
        for (const o of this.network.objects.values())
            if (o.type === 'oilPuddle' && Math.hypot(o.x - visual.x, o.y - visual.y) <= (o.radius ?? 0)) slowed = true;
        this.localHero.applyPendingReconcile();
        this.localHero.predictor.advance(
            delta / 1000,
            { x: enabled ? this.inputManager.moveX : 0, y: enabled ? this.inputManager.moveY : 0 },
            enabled && this.inputManager.running,
            aimTarget,
            this.colliders,
            WORLD_SIZE,
            enabled,
            enabled && dashEdge,
            slowed ? OIL_SLOW_MULTIPLIER : 1
        );

        this.inputAccumMs += delta;
        if (this.inputAccumMs >= 33 || (enabled && dashEdge)) {
            this.inputAccumMs = 0;
            this.network.sendInput({
                moveX: enabled ? this.inputManager.moveX : 0,
                moveY: enabled ? this.inputManager.moveY : 0,
                aimAngle: this.localHero.predictor.renderAngle,
                running: enabled && this.inputManager.running,
                trigger: enabled && this.inputManager.trigger,
                dash: enabled && dashEdge
            });
        }

        const heroAngle = this.localHero.updateVisual(
            enabled,
            Boolean(self?.isDead),
            this.colliders,
            true,
            self?.rotation
        );
        const lp = this.localPrev;
        const sp = this.localHero.sprite;
        const dtSec = delta > 0 && delta <= 250 ? delta / 1000 : 0;
        const seq = self?.teleportSeq ?? -1;
        let speed = 0;
        if (enabled && self && dtSec > 0 && lp.teleportSeq === seq) {
            const v = Math.hypot(self.vx, self.vy);
            if (v <= MAX_VFX_SPEED) speed = v;
        }
        if (speed > RUN_SPEED + 100) {
            for (let k = 2; k >= 0; k--) {
                const t = k * 0.5;
                this.effects?.spawnHeroTrail(lp.x + (sp.x - lp.x) * t, lp.y + (sp.y - lp.y) * t, speed);
            }
        } else {
            this.effects?.spawnHeroTrail(lp.x, lp.y, speed);
        }
        const simPos = this.localHero.predictor.simPos;
        const legVel =
            enabled && self && lp.teleportSeq === seq
                ? legMoveVelocity(simPos.x, simPos.y, self.vx, self.vy, dtSec, this.colliders)
                : { vx: 0, vy: 0 };
        this.localLegs?.update(
            sp.x,
            sp.y,
            this.localHero.predictor.renderAngle,
            legVel.vx,
            legVel.vy,
            dtSec,
            Boolean(self?.isDead),
            seq
        );
        lp.x = sp.x;
        lp.y = sp.y;
        lp.teleportSeq = seq;
        lp.phase += speed * dtSec * 0.05;
        lp.amp += ((enabled && speed > WALK_SPEED * 0.5 ? 0.025 : 0) - lp.amp) * Math.min(1, dtSec * 12);
        if (!enabled || dtSec <= 0 || lp.amp < 0.001) lp.amp = 0;
        if (lp.amp > 0) sp.setRotation(heroAngle + lp.amp * Math.sin(lp.phase));
        const breathState = self?.isDead
            ? 'dead'
            : !enabled || Math.hypot(legVel.vx, legVel.vy) > WALK_SPEED * 0.1
              ? 'move'
              : 'idle';
        sp.setScale(this.localBreath.update(dtSec, breathState));
        this.objectViewSync.sync(this.network.getVisibleObjects(), this.network.getSnapshotAgeMs());
        this.effects?.update(delta);
        this.syncRemotePlayers(delta);
        this.pushOverlay();
    }

    private handleSnapshot(msg: SnapshotMessage): void {
        const self = msg.self;
        if (this.lastPlayerId !== self.id) {
            this.lastPlayerId = self.id;
            this.localHero.snapTo(self.x, self.y);
        }
        this.localHero.applyServerState(self, this.network.getSnapshotServerAgeMs());
        this.inputManager.syncWeaponId(self.weaponId);
        const nextColliders: ColliderShape[] = [];
        for (const o of this.network.objects.values()) {
            const c = colliderFromState(o);
            if (c) nextColliders.push(c);
        }
        this.colliders = nextColliders;

        emitHudHealth(this.game, { hp: self.hp });
        emitHudStamina(this.game, { stamina: self.stamina });
        emitHudProgress(this.game, {
            reloadRemainingMs: self.reloadRemainingMs,
            reloadTotalMs: WEAPONS[self.weaponId].reloadMs,
            switchRemainingMs: self.switchRemainingMs,
            switchTotalMs: SWITCH_DELAY_MS
        });
        const ammoKey = `${self.weaponId}:${self.ammo}`;
        if (ammoKey !== this.lastAmmoKey) {
            this.lastAmmoKey = ammoKey;
            this.pushHud();
        }
        playServerEventsFeedback(
            this,
            msg.events,
            this.localHero.predictor.visual(),
            this.network.playerId,
            this.flashManager,
            () => this.localHero.flashDamage(),
            this.effects
        );
        this.pushOverlay();
    }

    private computeAimTarget(px: number, py: number, currentAngle: number): number {
        const rs = this.inputManager.rightStick;
        if (rs.active) return Math.atan2(rs.y, rs.x);
        const pointer = this.input.activePointer;
        const worldPoint = this.cameras.main.getWorldPoint(pointer.x, pointer.y);
        const dx = worldPoint.x - px;
        const dy = worldPoint.y - py;
        if (dx * dx + dy * dy <= BARREL_LOCAL_X ** 2 + BARREL_LOCAL_Y ** 2) return currentAngle;
        // Точное решение (T - m(a))×dir(a) = 0: итерация от m(currentAngle) даёт колебания периода 2.
        return Math.atan2(dy, dx) - Math.asin(BARREL_LOCAL_Y / Math.hypot(dx, dy));
    }

    private syncRemotePlayers(delta = 0): void {
        const remotes = this.network.getRemotePlayers(this.network.getNowMs());
        const seen = new Set<string>();
        const dtSec = delta > 0 && delta <= 250 ? delta / 1000 : 0;
        for (const r of remotes) {
            seen.add(r.id);
            let sprite = this.remoteSprites.get(r.id);
            if (!sprite) {
                sprite = this.add.sprite(r.x, r.y, 'hero', 'hero').setDepth(2).setAlpha(1);
                this.remoteSprites.set(r.id, sprite);
            }
            let speed = 0;
            let legVx = 0;
            let legVy = 0;
            let sx = r.x;
            let sy = r.y;
            let prev = this.prevMap.get(r.id);
            if (!prev) {
                prev = { x: r.x, y: r.y, teleportSeq: r.teleportSeq, amp: 0, phase: 0, breath: new IdleBreath() };
                this.prevMap.set(r.id, prev);
            } else {
                if (dtSec > 0 && !r.isDead && prev.teleportSeq === r.teleportSeq) {
                    const dx = r.x - prev.x;
                    const dy = r.y - prev.y;
                    const v = Math.hypot(dx, dy) / dtSec;
                    if (v <= MAX_VFX_SPEED) {
                        speed = v;
                        legVx = dx / dtSec;
                        legVy = dy / dtSec;
                        sx = prev.x;
                        sy = prev.y;
                    }
                }
            }
            let legs = this.remoteLegs.get(r.id);
            if (!legs) {
                legs = createHeroLegs(this);
                this.remoteLegs.set(r.id, legs);
            }
            legs.update(r.x, r.y, r.rotation, legVx, legVy, dtSec, r.isDead, r.teleportSeq);
            if (r.isDead || dtSec <= 0) prev.amp = 0;
            else prev.amp += ((speed > WALK_SPEED * 0.5 ? 0.03 : 0) - prev.amp) * Math.min(1, dtSec * 12);
            if (prev.amp < 0.001 || r.isDead) prev.amp = 0;
            prev.phase += speed * dtSec * 0.05;
            const wobble = r.isDead ? 0 : prev.amp * Math.sin(prev.phase);
            prev.x = r.x;
            prev.y = r.y;
            prev.teleportSeq = r.teleportSeq;
            sprite
                .setPosition(r.x, r.y)
                .setRotation(r.rotation + wobble)
                .setAlpha(1);
            setHeroFrame(sprite, r.isDead);
            sprite.setScale(prev.breath.update(dtSec, r.isDead ? 'dead' : speed > WALK_SPEED * 0.1 ? 'move' : 'idle'));
            if (speed > RUN_SPEED + 100) {
                for (let k = 2; k >= 0; k--) {
                    const t = k * 0.5;
                    this.effects?.spawnHeroTrail(sx + (r.x - sx) * t, sy + (r.y - sy) * t, speed);
                }
            } else {
                this.effects?.spawnHeroTrail(sx, sy, speed);
            }
        }
        for (const [id, sprite] of this.remoteSprites)
            if (!seen.has(id)) {
                sprite.destroy();
                this.remoteSprites.delete(id);
                this.prevMap.delete(id);
                this.remoteLegs.get(id)?.destroy();
                this.remoteLegs.delete(id);
            }
    }

    private clearHeroLegs(): void {
        this.localLegs?.destroy();
        this.localLegs = null;
        for (const legs of this.remoteLegs.values()) legs.destroy();
        this.remoteLegs.clear();
    }

    private pushHud(): void {
        const self = this.network.self;
        if (!self) return;
        emitHudWeapon(this.game, {
            weaponId: self.weaponId,
            iconFrame: WEAPONS[self.weaponId].iconFrame,
            ammo: self.ammo
        });
        emitHudHealth(this.game, { hp: self.hp });
        emitHudStamina(this.game, { stamina: self.stamina });
    }

    private pushOverlay(): void {
        const self = this.network.self;
        const next = computeOverlayState({
            state: this.network.connectionState,
            isReady: this.network.isReady(),
            isDead: Boolean(self?.isDead),
            respawnRemainingMs: self ? Math.max(0, self.respawnRemainingMs - this.network.getSnapshotAgeMs()) : 0
        });
        if (next.text !== this.lastOverlay.text || next.visible !== this.lastOverlay.visible) {
            this.lastOverlay = next;
            emitUiOverlay(this.game, next);
        }
    }

    private cleanupScene(): void {
        this.unsubscribeUiReady?.();
        this.unsubscribeUiReady = null;
        this.network.onSnapshot = undefined;
        this.network.onStateChange = undefined;
        this.objectViewSync.destroyAll();
        this.inputManager.destroy();
        this.localHero.destroy();
        this.clearHeroLegs();
        this.remoteSprites.clear();
        this.prevMap.clear();
        this.effects?.destroy();
    }
}
