import Matter from 'matter-js';

import {
    BARREL_CHAIN_DELAY_MS,
    BARREL_RADIUS,
    BLAST_DAMAGE_RADIUS,
    BLAST_KNOCKBACK_SPEED,
    BLAST_PUSH_RADIUS,
    BOSS_ID,
    BOSS_KNOCKBACK_FACTOR,
    BOSS_RADIUS,
    EXPLOSION_VISUAL_RADIUS,
    GRENADE_BLAST_RADIUS,
    GRENADE_CHAIN_DELAY_MS,
    GRENADE_CHARGE_FULL_MS,
    GRENADE_COOLDOWN_MS,
    GRENADE_FUSE_MS,
    GRENADE_PUSH_RADIUS,
    GRENADE_RADIUS,
    GRENADE_RESTITUTION,
    GRENADE_SPIN_RAD_PER_SEC,
    GRENADE_STOP_MS,
    OIL_PUDDLE_RING_COUNT,
    OIL_PUDDLE_RING_DIST,
    OIL_PUDDLE_RING_RADIUS,
    OIL_PUDDLE_TTL_MS,
    OIL_PUDDLE_CENTER_RADIUS,
    PLAYER_RADIUS,
    SCORCH_RADIUS,
    SCORCH_TTL_MS,
    TICK_HZ,
    ZOMBIE_KNOCKBACK_FACTOR,
    ZOMBIE_RADIUS,
    BARREL_FIRE_BURN_JITTER_MS,
    BARREL_FIRE_BURN_MS,
    BARREL_FIRE_RADIUS_FACTOR,
    FIRE_DAMAGE_INTERVAL_MS,
    FIRE_PLAYER_RADIUS_FACTOR,
    ZB_FIRE_MERGE_DIST_PX,
    ZB_MAX_FIRE_PATCHES,
    ZOMBIE_BOSS_FIRE_DAMAGE,
    ZOMBIE_BOSS_FIRE_RADIUS,
    ZOMBIE_BOSS_FIRE_TTL_MS,
    explosionDamageAt,
    grenadeThrowSpeedPxPerSec
} from '../shared/constants.ts';
import { makeCircleShape, muzzleIgnoreIds, muzzlePosition, playerCollider, resolveCircle } from '../shared/geometry.ts';
import type { Point2D } from '../shared/mapData.ts';

import { handleGrenadeBoxInteract as handleGrenadeBoxInteractAction } from './playerActions.ts';
import { hashStringId, r1 } from './snapshot.ts';
import type { SimulationContext } from './worldContext.ts';
import type { ServerPlayer, ServerGrenade, WorldObject, TimedCircleEffect } from './worldTypes.ts';

const EPS_MS = 1e-4;

export class ExplosionSystem {
    private readonly ctx: SimulationContext;
    readonly puddles = new Map<string, TimedCircleEffect>();
    readonly scorches = new Map<string, TimedCircleEffect>();
    readonly fires = new Map<string, TimedCircleEffect>();
    readonly grenades = new Map<string, ServerGrenade>();
    nextGrenadeSeq = 0;
    private fireSeq = 0;
    readonly explosionQueue: { barrelId: string; explodeAtMs: number }[] = [];
    readonly scheduledExplosionIds = new Set<string>();
    private readonly grenadeExplosionQueue: { id: string; explodeAtMs: number }[] = [];
    private readonly scheduledGrenadeIds = new Set<string>();
    readonly ruptureQueue = new Set<string>();

    constructor(ctx: SimulationContext) {
        this.ctx = ctx;
    }

    placeZombieBossFire(x: number, y: number, nowMs: number): void {
        for (const f of this.fires.values()) {
            if (Math.hypot(f.x - x, f.y - y) < ZB_FIRE_MERGE_DIST_PX) return;
        }
        while (this.fires.size >= ZB_MAX_FIRE_PATCHES) {
            const oldestId = this.fires.keys().next().value;
            if (oldestId === undefined) break;
            this.fires.delete(oldestId);
        }
        this.fireSeq += 1;
        const id = `fire-${this.fireSeq}`;
        this.fires.set(id, {
            id,
            x,
            y,
            radius: ZOMBIE_BOSS_FIRE_RADIUS,
            expiresAtMs: nowMs + ZOMBIE_BOSS_FIRE_TTL_MS
        });
    }

    isInsideFireDamageZone(x: number, y: number, nowMs: number): boolean {
        for (const f of this.fires.values()) {
            if (nowMs + EPS_MS >= f.expiresAtMs) continue;
            if (Math.hypot(x - f.x, y - f.y) <= f.radius + PLAYER_RADIUS * FIRE_PLAYER_RADIUS_FACTOR) return true;
        }
        return false;
    }

    stepFires(dtSeconds: number, nowMs: number): void {
        for (const [id, f] of this.fires) {
            if (nowMs + EPS_MS >= f.expiresAtMs) this.fires.delete(id);
        }
        // Enforce the active fire cap (Map insertion-order FIFO): overflow removes the oldest entries via removedObjects.
        while (this.fires.size > ZB_MAX_FIRE_PATCHES) {
            const oldestId = this.fires.keys().next().value;
            if (oldestId === undefined) break;
            this.fires.delete(oldestId);
        }

        const fires = [...this.fires.values()];
        if (fires.length > 0) {
            // Fire damages only players (not zombies or the boss), at most once per FIRE_DAMAGE_INTERVAL_MS per player:
            // a player standing in multiple patches receives at most one damage tick per interval.
            for (const player of this.ctx.playerLife.players.values()) {
                if (!player.connected || player.isDead || !player.inWorld) continue;
                // A dash started outside fire is immune throughout; leave the fire damage timer untouched.
                if (nowMs + EPS_MS < player.dashFireImmuneUntilMs) continue;
                const px = player.body.position.x;
                const py = player.body.position.y;
                for (const f of fires) {
                    if (Math.hypot(px - f.x, py - f.y) > f.radius + PLAYER_RADIUS * FIRE_PLAYER_RADIUS_FACTOR) continue;
                    if (nowMs + EPS_MS - player.fireDamageAtMs >= FIRE_DAMAGE_INTERVAL_MS) {
                        this.ctx.playerLife.damagePlayer(player, ZOMBIE_BOSS_FIRE_DAMAGE, nowMs);
                        player.fireDamageAtMs = nowMs;
                    }
                    break;
                }
            }
        }

        // Barrels ignite after a burn delay, not immediately: time outside fire resets it, and the threshold varies slightly by id.
        for (const obj of this.ctx.mapObjects.worldObjects.values()) {
            if (obj.type !== 'barrel' || !obj.inWorld) continue;
            let inFire = false;
            for (const f of fires) {
                if (
                    Math.hypot(obj.body.position.x - f.x, obj.body.position.y - f.y) <=
                    f.radius + BARREL_RADIUS * BARREL_FIRE_RADIUS_FACTOR
                ) {
                    inFire = true;
                    break;
                }
            }
            if (!inFire) {
                obj.fireBurnMs = 0;
                continue;
            }
            obj.fireBurnMs += dtSeconds * 1000;
            const threshold = BARREL_FIRE_BURN_MS + (hashStringId(obj.id) % BARREL_FIRE_BURN_JITTER_MS);
            if (obj.fireBurnMs >= threshold && !this.scheduledExplosionIds.has(obj.id)) {
                this.queueExplosion(obj.id, nowMs);
            }
        }
    }

    private applyBlastToBoss(center: Point2D, blastRadius: number, pushRadius: number, nowMs: number): void {
        const boss = this.ctx.bosses.boss;
        if (!boss || !boss.inWorld || boss.hp <= 0) return;
        const dx = boss.body.position.x - center.x;
        const dy = boss.body.position.y - center.y;
        const dist = Math.hypot(dx, dy);
        const ux = dist > 1e-6 ? dx / dist : 1;
        const uy = dist > 1e-6 ? dy / dist : 0;
        if (dist < pushRadius) {
            const knock = BLAST_KNOCKBACK_SPEED * (1 - dist / pushRadius) * BOSS_KNOCKBACK_FACTOR;
            boss.knockback.x += ux * knock;
            boss.knockback.y += uy * knock;
        }
        if (dist < blastRadius) {
            const dmg = explosionDamageAt(dist, blastRadius);
            if (dmg > 0) this.ctx.bosses.damageBoss(dmg, nowMs, { x: ux, y: uy }, 'blast');
        }
    }

    private applyBlastToZombies(center: Point2D, blastRadius: number, pushRadius: number, nowMs: number): void {
        for (const z of this.ctx.hordes.zombies) {
            if (!z.inWorld || z.hp <= 0) continue;
            const dx = z.body.position.x - center.x;
            const dy = z.body.position.y - center.y;
            const dist = Math.hypot(dx, dy);
            if (dist < pushRadius) {
                const ux = dist > 1e-6 ? dx / dist : 1;
                const uy = dist > 1e-6 ? dy / dist : 0;
                const knock = BLAST_KNOCKBACK_SPEED * (1 - dist / pushRadius) * ZOMBIE_KNOCKBACK_FACTOR;
                z.knockback.x += ux * knock;
                z.knockback.y += uy * knock;
            }
            if (dist < blastRadius) {
                const dmg = explosionDamageAt(dist, blastRadius);
                if (dmg > 0) this.ctx.hordes.damageZombie(z, dmg, nowMs);
            }
        }
    }

    throwGrenade(player: ServerPlayer, nowMs: number): void {
        const px = player.body.position.x;
        const py = player.body.position.y;
        const angle = player.input.aimAngle;
        const power = Math.min(1, Math.max(0, (nowMs - player.grenadeChargeStartMs) / GRENADE_CHARGE_FULL_MS));
        const speed = grenadeThrowSpeedPxPerSec(power);
        const muzzle = muzzlePosition(px, py, angle);
        const shapes = this.ctx.mapObjects.physicalColliderShapes();
        // As with bullets: spawn at the muzzle and ignore cover under it; resolveCircle never disables the border.
        const ignoreIds = muzzleIgnoreIds(muzzle, shapes);
        const pos = resolveCircle(
            muzzle.x,
            muzzle.y,
            GRENADE_RADIUS,
            shapes.filter((s) => !ignoreIds.has(s.id)),
            this.ctx.worldSize
        );
        this.nextGrenadeSeq += 1;
        const id = `g${this.nextGrenadeSeq}`;
        this.grenades.set(id, {
            id,
            ownerId: player.id,
            x: pos.x,
            y: pos.y,
            prevX: pos.x,
            prevY: pos.y,
            vx: Math.cos(angle) * speed,
            vy: Math.sin(angle) * speed,
            rotation: angle,
            decel: speed / (GRENADE_STOP_MS / 1000),
            bornAtMs: nowMs,
            stopAtMs: nowMs + GRENADE_STOP_MS,
            explodeAtMs: nowMs + GRENADE_FUSE_MS,
            ignoreIds
        });
        player.grenadeAmmo -= 1;
        player.grenadeReadyAtMs = nowMs + GRENADE_COOLDOWN_MS;
    }

    stepGrenades(dtSeconds: number, nowMs: number): void {
        if (this.grenades.size === 0) return;
        const shapes = this.ctx.mapObjects.physicalColliderShapes();
        for (const player of this.ctx.playerLife.players.values()) {
            if (player.connected && !player.isDead && player.inWorld) {
                shapes.push(playerCollider(player.id, player.body.position.x, player.body.position.y));
            }
        }
        if (this.ctx.bosses.boss && this.ctx.bosses.boss.inWorld) {
            shapes.push(
                makeCircleShape(
                    BOSS_ID,
                    this.ctx.bosses.boss.body.position.x,
                    this.ctx.bosses.boss.body.position.y,
                    BOSS_RADIUS
                )
            );
        }
        for (const z of this.ctx.hordes.zombies) {
            if (z.inWorld) {
                shapes.push(makeCircleShape(z.id, z.body.position.x, z.body.position.y, ZOMBIE_RADIUS));
            }
        }
        for (const g of Array.from(this.grenades.values())) {
            if (!this.grenades.has(g.id)) continue;
            if (nowMs + EPS_MS >= g.explodeAtMs) {
                this.explodeGrenade(g.id, nowMs);
                continue;
            }
            g.prevX = g.x;
            g.prevY = g.y;
            const speed = Math.hypot(g.vx, g.vy);
            const nextSpeed = nowMs + EPS_MS >= g.stopAtMs ? 0 : Math.max(0, speed - g.decel * dtSeconds);
            if (speed > 1e-6 && nextSpeed > 0) {
                const k = nextSpeed / speed;
                g.vx *= k;
                g.vy *= k;
            } else {
                g.vx = 0;
                g.vy = 0;
            }
            const nx = g.x + g.vx * dtSeconds;
            const ny = g.y + g.vy * dtSeconds;
            const solidShapes = g.ignoreIds?.size ? shapes.filter((s) => !g.ignoreIds?.has(s.id)) : shapes;
            const res = resolveCircle(nx, ny, GRENADE_RADIUS, solidShapes, this.ctx.worldSize);
            const dx = res.x - nx;
            const dy = res.y - ny;
            const pushLen = Math.hypot(dx, dy);
            if (pushLen > 1e-7) {
                const ux = dx / pushLen;
                const uy = dy / pushLen;
                const vn = g.vx * ux + g.vy * uy;
                if (vn < 0) {
                    g.vx -= (1 + GRENADE_RESTITUTION) * vn * ux;
                    g.vy -= (1 + GRENADE_RESTITUTION) * vn * uy;
                }
            }
            g.x = res.x;
            g.y = res.y;
            if (g.vx !== 0 || g.vy !== 0) g.rotation += GRENADE_SPIN_RAD_PER_SEC * dtSeconds;
        }
    }

    queueExplosion(barrelId: string, explodeAtMs: number): void {
        if (this.scheduledExplosionIds.has(barrelId)) return;
        if (!this.ctx.mapObjects.worldObjects.has(barrelId)) return;
        this.scheduledExplosionIds.add(barrelId);
        this.explosionQueue.push({ barrelId, explodeAtMs });
    }

    processExplosions(nowMs: number): void {
        if (this.explosionQueue.length === 0) return;
        const due = this.explosionQueue.filter((entry) => entry.explodeAtMs <= nowMs + EPS_MS);
        if (due.length === 0) return;
        const dueIds = new Set(due.map((entry) => entry.barrelId));
        for (let i = this.explosionQueue.length - 1; i >= 0; i--) {
            if (dueIds.has(this.explosionQueue[i].barrelId) && this.explosionQueue[i].explodeAtMs <= nowMs + EPS_MS) {
                this.explosionQueue.splice(i, 1);
            }
        }
        for (const entry of due) {
            this.scheduledExplosionIds.delete(entry.barrelId);
            const barrel = this.ctx.mapObjects.worldObjects.get(entry.barrelId);
            if (barrel && barrel.type === 'barrel') {
                this.explodeBarrel(barrel, nowMs);
            }
        }
    }

    queueGrenadeDetonation(id: string, explodeAtMs: number): void {
        if (this.scheduledGrenadeIds.has(id) || !this.grenades.has(id)) return;
        this.scheduledGrenadeIds.add(id);
        this.grenadeExplosionQueue.push({ id, explodeAtMs });
    }

    processGrenadeExplosions(nowMs: number): void {
        if (this.grenadeExplosionQueue.length === 0) return;
        const due: string[] = [];
        for (let i = this.grenadeExplosionQueue.length - 1; i >= 0; i--) {
            const entry = this.grenadeExplosionQueue[i];
            if (entry.explodeAtMs <= nowMs + EPS_MS) {
                this.grenadeExplosionQueue.splice(i, 1);
                if (!this.scheduledGrenadeIds.has(entry.id)) continue;
                this.scheduledGrenadeIds.delete(entry.id);
                if (this.grenades.has(entry.id)) due.push(entry.id);
            }
        }
        due.sort();
        for (const id of due) this.explodeGrenade(id, nowMs);
    }

    explodeGrenade(id: string, nowMs: number): void {
        const grenade = this.grenades.get(id);
        if (!grenade) return;
        // Remove before any chains or damage: a grenade explodes exactly once, even under a shotgun volley.
        this.grenades.delete(id);
        this.scheduledGrenadeIds.delete(id);
        const center = { x: grenade.x, y: grenade.y };
        this.ctx.tickEvents.events.push({
            type: 'explosion',
            id,
            kind: 'grenade',
            x: r1(center.x),
            y: r1(center.y),
            radius: GRENADE_BLAST_RADIUS
        });

        this.applyBlast(center, null, nowMs, GRENADE_BLAST_RADIUS, GRENADE_PUSH_RADIUS);
    }

    explodeBarrel(barrel: WorldObject, nowMs: number): void {
        const center = { x: barrel.body.position.x, y: barrel.body.position.y };
        const id = barrel.id;
        this.ctx.mapObjects.destroyObjectWithRespawn(barrel, nowMs);
        this.scorches.set(`scorch-${id}`, {
            id: `scorch-${id}`,
            x: center.x,
            y: center.y,
            radius: SCORCH_RADIUS,
            expiresAtMs: nowMs + SCORCH_TTL_MS
        });
        this.ctx.tickEvents.events.push({
            type: 'explosion',
            id,
            kind: 'barrel',
            x: r1(center.x),
            y: r1(center.y),
            radius: EXPLOSION_VISUAL_RADIUS
        });

        this.applyBlast(center, id, nowMs);
    }

    // Shared blast for barrels, grenades and boss death: knockback and damage to objects/players, barrel/grenade chains and damage to a living boss.
    applyBlast(
        center: Point2D,
        sourceId: string | null,
        nowMs: number,
        blastRadius: number = BLAST_DAMAGE_RADIUS,
        pushRadius: number = BLAST_PUSH_RADIUS
    ): void {
        for (const obj of Array.from(this.ctx.mapObjects.worldObjects.values())) {
            if (
                !obj.inWorld ||
                obj.id === sourceId ||
                obj.type === 'bunker' ||
                obj.type === 'weaponBench' ||
                obj.type === 'grenadeBox'
            )
                continue;
            const dx = obj.body.position.x - center.x;
            const dy = obj.body.position.y - center.y;
            const dist = Math.hypot(dx, dy);
            if (obj.type !== 'thinWall' && dist < pushRadius) {
                const ux = dist > 1e-6 ? dx / dist : 1;
                const uy = dist > 1e-6 ? dy / dist : 0;
                const pushSpeed = (BLAST_KNOCKBACK_SPEED * (1 - dist / pushRadius)) / TICK_HZ;
                const vx = Math.max(-40, Math.min(40, obj.body.velocity.x + ux * pushSpeed));
                const vy = Math.max(-40, Math.min(40, obj.body.velocity.y + uy * pushSpeed));
                Matter.Body.setVelocity(obj.body, { x: vx, y: vy });
            }
            if (dist < blastRadius) {
                const dmg = explosionDamageAt(dist, blastRadius);
                if (dmg > 0) {
                    obj.health -= dmg;
                    if (obj.health <= 0) {
                        if (obj.type === 'thinWall') {
                            this.ctx.mapObjects.destroyObjectWithRespawn(obj, nowMs);
                        } else if (obj.type === 'oilTank') {
                            this.ruptureQueue.add(obj.id);
                        }
                    }
                }
            }
            if (obj.type === 'barrel' && dist < blastRadius) {
                this.queueExplosion(obj.id, nowMs + BARREL_CHAIN_DELAY_MS);
            }
        }

        for (const player of Array.from(this.ctx.playerLife.players.values())) {
            if (!player.connected || player.isDead || !player.inWorld) continue;
            const dx = player.body.position.x - center.x;
            const dy = player.body.position.y - center.y;
            const dist = Math.hypot(dx, dy);
            if (dist < pushRadius) {
                const ux = dist > 1e-6 ? dx / dist : 1;
                const uy = dist > 1e-6 ? dy / dist : 0;
                const knock = BLAST_KNOCKBACK_SPEED * (1 - dist / pushRadius);
                player.knockback.x += ux * knock;
                player.knockback.y += uy * knock;
            }
            if (dist < blastRadius) {
                const dmg = explosionDamageAt(dist, blastRadius);
                if (dmg > 0) this.ctx.playerLife.damagePlayer(player, dmg, nowMs);
            }
        }
        for (const g of this.grenades.values()) {
            if (Math.hypot(g.x - center.x, g.y - center.y) < blastRadius) {
                this.queueGrenadeDetonation(g.id, nowMs + GRENADE_CHAIN_DELAY_MS);
            }
        }
        this.applyBlastToBoss(center, blastRadius, pushRadius, nowMs);
        this.applyBlastToZombies(center, blastRadius, pushRadius, nowMs);
    }

    ruptureOilTank(tank: WorldObject, nowMs: number): void {
        const center = { x: tank.body.position.x, y: tank.body.position.y };
        const id = tank.id;
        this.ctx.mapObjects.destroyObjectWithRespawn(tank, nowMs);
        const prefix = `${id}-puddle-`;
        for (const key of Array.from(this.puddles.keys())) {
            if (key.startsWith(prefix)) this.puddles.delete(key);
        }
        for (let i = 0; i <= OIL_PUDDLE_RING_COUNT; i++) {
            const angle = ((i - 1) * 2 * Math.PI) / OIL_PUDDLE_RING_COUNT;
            const distance = i === 0 ? 0 : OIL_PUDDLE_RING_DIST;
            const radius = i === 0 ? OIL_PUDDLE_CENTER_RADIUS : OIL_PUDDLE_RING_RADIUS;
            const puddleId = `${prefix}${i}`;
            this.puddles.set(puddleId, {
                id: puddleId,
                x: center.x + Math.cos(angle) * distance,
                y: center.y + Math.sin(angle) * distance,
                radius,
                expiresAtMs: nowMs + OIL_PUDDLE_TTL_MS
            });
        }
        this.ctx.tickEvents.events.push({
            type: 'explosion',
            id,
            kind: 'oilTank',
            x: r1(center.x),
            y: r1(center.y),
            radius: EXPLOSION_VISUAL_RADIUS
        });
    }

    // Refill grenades to GRENADE_AMMO_COUNT with a shared box cooldown; a bench within range always takes priority.
    handleGrenadeBoxInteract(player: ServerPlayer, nowMs: number): void {
        handleGrenadeBoxInteractAction(this.ctx.mapObjects.worldObjects, this.ctx.tick, player, nowMs);
    }

    collectBrokenOilTanks(): void {
        for (const obj of this.ctx.mapObjects.worldObjects.values()) {
            if (obj.type === 'oilTank' && obj.health <= 0) this.ruptureQueue.add(obj.id);
        }
    }

    processRuptures(time: number): void {
        if (this.ruptureQueue.size > 0) {
            const pending = [...this.ruptureQueue];
            this.ruptureQueue.clear();
            for (const id of pending) {
                const tank = this.ctx.mapObjects.worldObjects.get(id);
                if (tank && tank.type === 'oilTank') this.ruptureOilTank(tank, time);
            }
        }
    }

    expireZones(time: number): void {
        for (const [id, puddle] of this.puddles) {
            if (time + EPS_MS >= puddle.expiresAtMs) this.puddles.delete(id);
        }
        for (const [id, scorch] of this.scorches) {
            if (time + EPS_MS >= scorch.expiresAtMs) this.scorches.delete(id);
        }
    }
}
