import Phaser from 'phaser';

import { laserEndpoint, muzzleIgnoreIds, muzzlePosition } from '../../shared/geometry.ts';
import type { ColliderShape } from '../../shared/geometry.ts';
import type { SelfState } from '../../shared/protocol.ts';

import { setHeroFrame } from './heroFrame.ts';
import { LocalHeroPredictor } from './predictor.ts';

export class LocalHeroController {
    readonly sprite: Phaser.GameObjects.Sprite;
    readonly laser: Phaser.GameObjects.Graphics;
    readonly predictor = new LocalHeroPredictor();
    damageFlashCount = 0;

    private readonly scene: Phaser.Scene;
    private damageTimer: Phaser.Time.TimerEvent | null = null;
    private destroyed = false;

    constructor(scene: Phaser.Scene, x: number, y: number) {
        this.scene = scene;
        this.sprite = scene.add.sprite(x, y, 'hero', 'hero').setDepth(2).setName('localHero').setOrigin(0.2, 0.5);
        this.predictor.snapTo(x, y);
        this.laser = scene.add.graphics().setDepth(3);
        scene.events.once(Phaser.Scenes.Events.SHUTDOWN, this.destroy, this);
    }

    private pendingServer: { self: SelfState; ageMs: number } | null = null;

    applyServerState(self: SelfState, ageMs: number): void {
        this.pendingServer = { self, ageMs };
    }
    applyPendingReconcile(): void {
        if (!this.pendingServer) return;
        const p = this.pendingServer;
        this.pendingServer = null;
        if (p.self.isDead) {
            this.predictor.snapTo(p.self.x, p.self.y);
            return;
        }
        this.predictor.reconcile(p.self, p.ageMs);
        if (this.predictor.renderOffset.x === 0 && this.predictor.renderOffset.y === 0) return;
        const lead = Math.min(100, p.ageMs + 20) / 1000;
        this.predictor.simPos.x += (p.self.x + p.self.vx * lead - this.predictor.simPos.x) * 0.4;
        this.predictor.simPos.y += (p.self.y + p.self.vy * lead - this.predictor.simPos.y) * 0.4;
    }

    snapTo(x: number, y: number): void {
        this.predictor.snapTo(x, y);
    }

    flashDamage(): void {
        if (this.destroyed) return;
        this.damageFlashCount += 1;
        this.sprite.setTint(0xff3333);
        this.damageTimer?.remove(false);
        this.damageTimer = this.scene.time.delayedCall(90, () => {
            if (!this.destroyed) this.sprite.clearTint();
        });
    }

    updateVisual(
        enabled: boolean,
        isDead: boolean,
        colliders: readonly ColliderShape[],
        showLaser: boolean,
        deadRotation?: number
    ): number {
        const pos = this.predictor.visual();
        const angle =
            isDead && deadRotation !== undefined && Number.isFinite(deadRotation)
                ? deadRotation
                : this.predictor.renderAngle;
        this.sprite.setPosition(pos.x, pos.y).setRotation(angle);
        setHeroFrame(this.sprite, isDead);

        this.laser.clear();
        if (!enabled || isDead || !showLaser) {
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
    }
}
