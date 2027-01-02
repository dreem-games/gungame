import {
    UPGRADED_RIFLE_PIERCE_BODIES,
    CHEAT_INFINITE_AMMO_MIN_FIRE_INTERVAL_MS,
    CHEAT_ONE_SHOT_DAMAGE_MULT,
    BULLET_TTL_SEC
} from '../shared/constants.ts';
import { bulletSpawnPoint, muzzlePosition } from '../shared/geometry.ts';
import { sampleSpreadRad, weaponSpecFor } from '../shared/weapons.ts';
import type { WeaponId } from '../shared/weapons.ts';

import {
    applyWeaponSwitch as applyWeaponSwitchAction,
    completeReloadIfDue as completeReloadIfDueAction,
    handleBenchInteract as handleBenchInteractAction,
    startReloadIfNeeded as startReloadIfNeededAction
} from './playerActions.ts';
import { r1 } from './snapshot.ts';
import type { SimulationContext } from './worldContext.ts';
import type { ServerPlayer } from './worldTypes.ts';

const EPS_MS = 1e-4;

export class WeaponSystem {
    private readonly ctx: SimulationContext;

    constructor(ctx: SimulationContext) {
        this.ctx = ctx;
    }

    updatePlayerWeapons(player: ServerPlayer, nowMs: number): void {
        const spec = weaponSpecFor(player.selectedWeapon, player.upgradedByWeapon[player.selectedWeapon]);
        const isUpgraded = player.upgradedByWeapon[player.selectedWeapon] === true;
        // Consume semi-auto trigger edges every tick before early exits (reload/switch/cooldown/ammo).
        const semiAutoPress = player.triggerPressSeq !== player.consumedTriggerPressSeq;
        if (spec.semiAuto) {
            player.consumedTriggerPressSeq = player.triggerPressSeq;
        }
        const triggerActive = spec.semiAuto ? semiAutoPress : player.input.trigger;
        const cheatIntervalMs =
            spec.fireIntervalMs <= 0 ? CHEAT_INFINITE_AMMO_MIN_FIRE_INTERVAL_MS : spec.fireIntervalMs;
        if (player.cheats.infiniteAmmo) {
            player.reloadUntilMs = 0;
            player.reloadForWeapon = null;
            player.ammoByWeapon[player.selectedWeapon] = spec.maxAmmo;
            // While the cheat is enabled, reload cancellation and magazine refill use a cooldown from the last shot
            // (250 ms for the base shotgun, spec.fireIntervalMs for others). The value remains in force immediately after
            // disabling the cheat, so a refilled round cannot produce a normal volley one tick after the previous one.
            player.cheatFireLockUntilMs = player.lastShotAtMs + cheatIntervalMs;
        } else {
            this.completeReloadIfDue(player, nowMs);
            if (player.reloadUntilMs === 0 && player.ammoByWeapon[player.selectedWeapon] === 0) {
                this.startReloadIfNeeded(player, nowMs, false);
            }
        }
        if (!triggerActive || player.isDead) return;
        const fireIntervalMs = player.cheats.infiniteAmmo ? cheatIntervalMs : spec.fireIntervalMs;
        if (
            player.reloadUntilMs > 0 ||
            nowMs + EPS_MS < player.switchUntilMs ||
            nowMs + EPS_MS < player.nextFireAtMs ||
            nowMs + EPS_MS < player.cheatFireLockUntilMs ||
            player.ammoByWeapon[player.selectedWeapon] <= 0
        ) {
            return;
        }

        const px = player.body.position.x;
        const py = player.body.position.y;
        const aimAngle = player.input.aimAngle;
        const start = bulletSpawnPoint(px, py, aimAngle, this.ctx.mapObjects.nonPlayerShapesAround(px, py, 300));
        const muzzle = muzzlePosition(px, py, aimAngle);

        for (let i = 0; i < spec.pellets; i++) {
            const offset = sampleSpreadRad(spec, this.ctx.rng);
            const angle = aimAngle + offset;
            const factor = spec.speedVariance
                ? spec.speedVariance[0] + this.ctx.rng() * (spec.speedVariance[1] - spec.speedVariance[0])
                : 1;
            const speed = spec.speedPxPerSec * factor;
            this.ctx.ballistics.nextProjectileSeq += 1;
            this.ctx.ballistics.projectiles.set(`s${this.ctx.ballistics.nextProjectileSeq}`, {
                id: `s${this.ctx.ballistics.nextProjectileSeq}`,
                ownerId: player.id,
                weaponId: player.selectedWeapon,
                x: start.x,
                y: start.y,
                dirX: Math.cos(angle),
                dirY: Math.sin(angle),
                speedPxPerSec: speed,
                damage: player.cheats.oneShot ? spec.damage * CHEAT_ONE_SHOT_DAMAGE_MULT : spec.damage,
                piercing: spec.piercing,
                ttlSec: BULLET_TTL_SEC,
                hitIds: new Set<string>(),
                ignoreIds: start.ignoreIds,
                ...(isUpgraded ? { upgraded: true } : {}),
                ...(isUpgraded && spec.ricochet
                    ? { ricochetsLeft: 1, pierceBodiesLeft: UPGRADED_RIFLE_PIERCE_BODIES }
                    : {})
            });
        }

        if (!player.cheats.infiniteAmmo) {
            player.ammoByWeapon[player.selectedWeapon] -= 1;
            if (player.ammoByWeapon[player.selectedWeapon] === 0) {
                this.startReloadIfNeeded(player, nowMs, false);
            }
        }
        player.lastShotAtMs = nowMs;
        player.nextFireAtMs = nowMs + fireIntervalMs;
        this.ctx.shotsFired += 1;
        if (player.inWorld) {
            this.ctx.tickEvents.playerGunshots.push({ playerId: player.id, x: muzzle.x, y: muzzle.y });
        }
        this.ctx.tickEvents.events.push({
            type: 'playerShot',
            playerId: player.id,
            weaponId: player.selectedWeapon,
            x: r1(muzzle.x),
            y: r1(muzzle.y),
            angle: aimAngle,
            ...(isUpgraded ? { upgraded: true } : {})
        });
    }

    applyWeaponSwitch(player: ServerPlayer, nextWeapon: WeaponId, nowMs: number): void {
        applyWeaponSwitchAction(player, nextWeapon, nowMs);
    }

    // Server bench cycle: deposit only the current base weapon with automatic switching; any living player may collect it when ready.
    handleBenchInteract(player: ServerPlayer, nowMs: number): void {
        handleBenchInteractAction(
            this.ctx.mapObjects.worldObjects,
            this.ctx.playerLife.players,
            this.ctx.tick,
            player,
            nowMs
        );
    }

    startReloadIfNeeded(player: ServerPlayer, nowMs: number, manual: boolean): void {
        startReloadIfNeededAction(player, nowMs, manual);
    }

    private completeReloadIfDue(player: ServerPlayer, nowMs: number): void {
        completeReloadIfDueAction(player, nowMs);
    }

    stepBenchUpgrades(time: number): void {
        for (const obj of this.ctx.mapObjects.worldObjects.values()) {
            if (
                obj.type === 'weaponBench' &&
                obj.bench &&
                !obj.bench.upgraded &&
                time + EPS_MS >= obj.bench.readyAtMs
            ) {
                obj.bench.upgraded = true;
            }
        }
    }
}
