import {
    BARREL_RADIUS,
    BOSS_ID,
    BOSS_RADIUS,
    BULLET_RADIUS,
    BUNKER_SIZE,
    BOX_SIZE,
    GRENADE_ARM_MS,
    GRENADE_BOX_HEIGHT,
    GRENADE_BOX_WIDTH,
    GRENADE_RADIUS,
    OIL_TANK_RADIUS,
    PLAYER_RADIUS,
    RICOCHET_EPSILON_PX,
    RICOCHET_MAX_PLANE_SIN,
    RICOCHET_SIN_EPSILON,
    THIN_WALL_SEGMENT_SIZE,
    WEAPON_BENCH_HEIGHT,
    WEAPON_BENCH_WIDTH,
    ZOMBIE_RADIUS,
    isZombieId
} from '../shared/constants.ts';
import {
    makeBoxShape,
    segmentBoxHitWithNormal,
    segmentBoxT,
    segmentCircleT,
    segmentShapeT
} from '../shared/geometry.ts';
import type { ColliderShape } from '../shared/geometry.ts';

import { retargetBossOnHit } from './bossAi.ts';
import type { PhysicalObjectType } from './mapGen.ts';
import type { SimulationContext } from './worldContext.ts';
import type { ServerProjectile, HitCandidate } from './worldTypes.ts';

export class BallisticsSystem {
    private readonly ctx: SimulationContext;
    readonly projectiles = new Map<string, ServerProjectile>();
    nextProjectileSeq = 0;

    constructor(ctx: SimulationContext) {
        this.ctx = ctx;
    }

    stepBullets(dtSeconds: number, nowMs: number, prevPositions: Map<number, { x: number; y: number }>): void {
        for (const bullet of Array.from(this.projectiles.values())) {
            if (!this.projectiles.has(bullet.id)) continue;
            const stepDist = bullet.speedPxPerSec * dtSeconds;
            let ex = bullet.x + bullet.dirX * bullet.speedPxPerSec * dtSeconds;
            let ey = bullet.y + bullet.dirY * bullet.speedPxPerSec * dtSeconds;
            let tStartFrac = 0;
            let stopped = false;

            // Bullets without ricochets remaining make exactly one pass (passIndex = 0), identical to the old loop.
            for (let passIndex = 0; passIndex < 2; passIndex++) {
                const hits = this.collectBulletHits(bullet, ex, ey, tStartFrac, nowMs, prevPositions);
                hits.sort((a, b) => a.t - b.t || a.targetId.localeCompare(b.targetId));
                let bounced = false;

                for (const hit of hits) {
                    if (passIndex > 0 && hit.t <= 1e-4) continue;
                    if (
                        passIndex === 0 &&
                        (bullet.ricochetsLeft ?? 0) > 0 &&
                        (hit.kind === 'border' || hit.kind === 'bunker')
                    ) {
                        const bounce = this.tryBulletRicochet(bullet, hit, ex, ey, stepDist);
                        if (bounce !== null) {
                            bullet.ricochetsLeft = 0;
                            bullet.dirX = bounce.dirX;
                            bullet.dirY = bounce.dirY;
                            bullet.x = bounce.nsx;
                            bullet.y = bounce.nsy;
                            ex = bounce.nex;
                            ey = bounce.ney;
                            tStartFrac = bounce.t;
                            bounced = true;
                            break;
                        }
                    }
                    // Impact point on this pass's swept segment (bullet.x,y → ex,ey already reflect any ricochet).
                    const hitX = bullet.x + (ex - bullet.x) * hit.t;
                    const hitY = bullet.y + (ey - bullet.y) * hit.t;
                    if (hit.kind === 'grenade') {
                        this.ctx.explosions.explodeGrenade(hit.targetId, nowMs);
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'box' && hit.object) {
                        this.ctx.tickEvents.pushImpact(hit.object.id, hitX, hitY, 'wood');
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'border') {
                        this.ctx.tickEvents.pushImpact(hit.targetId, hitX, hitY, 'concrete');
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'bunker') {
                        // The fixed reinforced bunker produces a metal impact when stopping a bullet (not on ricochet); damage and ricochets are unchanged.
                        this.ctx.tickEvents.pushImpact(hit.targetId, hitX, hitY, 'metal');
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'weaponBench' && hit.object) {
                        // The bench remains invulnerable, stops bullets and does not ricochet them; only the metal impact sound is added.
                        this.ctx.tickEvents.pushImpact(hit.object.id, hitX, hitY, 'metal');
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'grenadeBox') {
                        this.ctx.tickEvents.pushImpact(hit.targetId, hitX, hitY, 'metal');
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'barrel' && hit.object) {
                        this.ctx.tickEvents.pushImpact(hit.object.id, hitX, hitY, 'metal');
                        if (this.ctx.mapObjects.worldObjects.has(hit.object.id)) {
                            this.ctx.explosions.queueExplosion(hit.object.id, nowMs);
                        }
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'oilTank' && hit.object) {
                        this.ctx.tickEvents.pushImpact(hit.object.id, hitX, hitY, 'metal');
                        if (this.ctx.mapObjects.worldObjects.has(hit.object.id)) {
                            hit.object.health -= bullet.damage;
                            if (hit.object.health <= 0) this.ctx.explosions.ruptureQueue.add(hit.object.id);
                        }
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'player' && hit.player) {
                        const target = hit.player;
                        if (target.isDead || !target.connected || target.id === bullet.ownerId) continue;
                        if (bullet.hitIds.has(target.id)) continue;
                        this.ctx.playerLife.damagePlayer(target, bullet.damage, nowMs);
                        const pierceAngle =
                            (bullet.pierceBodiesLeft ?? 0) > 0 ? Math.atan2(bullet.dirY, bullet.dirX) : undefined;
                        this.ctx.tickEvents.pushImpact(target.id, hitX, hitY, 'flesh', pierceAngle);
                        if (pierceAngle !== undefined) {
                            bullet.hitIds.add(target.id);
                            bullet.pierceBodiesLeft = (bullet.pierceBodiesLeft ?? 0) - 1;
                            continue; // Penetrating one player/zombie: the bullet continues along the same segment.
                        }
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'boss' && hit.boss) {
                        const target = hit.boss;
                        if (!target.inWorld || target.hp <= 0 || bullet.ownerId === BOSS_ID) continue;
                        const isZombieBoss = target.kind === 'zombie';
                        this.ctx.bosses.damageBoss(bullet.damage, nowMs, { x: bullet.dirX, y: bullet.dirY });
                        this.ctx.tickEvents.pushImpact(
                            target.id,
                            hitX,
                            hitY,
                            isZombieBoss ? 'flesh' : 'metal',
                            undefined,
                            isZombieBoss ? bullet.damage : undefined
                        );
                        if (target.inWorld && !isZombieBoss) {
                            retargetBossOnHit(
                                target.ai,
                                nowMs,
                                target.body.position.x,
                                target.body.position.y,
                                bullet.dirX,
                                bullet.dirY,
                                bullet.ownerId,
                                this.ctx.bosses.collectBossTargets()
                            );
                        }
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'zombie' && hit.zombie) {
                        if (!hit.zombie.inWorld || hit.zombie.hp <= 0 || bullet.hitIds.has(hit.zombie.id)) continue;
                        this.ctx.hordes.damageZombie(hit.zombie, bullet.damage, nowMs);
                        const zPierceAngle =
                            (bullet.pierceBodiesLeft ?? 0) > 0 ? Math.atan2(bullet.dirY, bullet.dirX) : undefined;
                        this.ctx.tickEvents.pushImpact(hit.zombie.id, hitX, hitY, 'flesh', zPierceAngle);
                        if (zPierceAngle !== undefined) {
                            bullet.hitIds.add(hit.zombie.id);
                            bullet.pierceBodiesLeft = (bullet.pierceBodiesLeft ?? 0) - 1;
                            continue;
                        }
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'thinWall' && hit.object) {
                        if (bullet.hitIds.has(hit.object.id) || !this.ctx.mapObjects.worldObjects.has(hit.object.id))
                            continue;
                        bullet.hitIds.add(hit.object.id);
                        this.ctx.tickEvents.pushImpact(hit.object.id, hitX, hitY, 'wood');
                        hit.object.health -= bullet.damage;
                        if (hit.object.health <= 0) {
                            this.ctx.mapObjects.destroyObjectWithRespawn(hit.object, nowMs);
                        }
                        if (!bullet.piercing) {
                            stopped = true;
                            break;
                        }
                    }
                }

                if (!bounced) break;
            }

            if (stopped) {
                this.projectiles.delete(bullet.id);
            } else {
                bullet.x = ex;
                bullet.y = ey;
                bullet.ttlSec -= dtSeconds;
                if (bullet.ttlSec <= 0) this.projectiles.delete(bullet.id);
            }
        }
    }

    collectBulletHits(
        bullet: ServerProjectile,
        nx: number,
        ny: number,
        tStartFrac: number,
        nowMs: number,
        prevPositions: Map<number, { x: number; y: number }>
    ): HitCandidate[] {
        const hits: HitCandidate[] = [];
        const segMinX = bullet.x < nx ? bullet.x : nx;
        const segMaxX = bullet.x > nx ? bullet.x : nx;
        const segMinY = bullet.y < ny ? bullet.y : ny;
        const segMaxY = bullet.y > ny ? bullet.y : ny;

        for (const wall of this.ctx.mapObjects.staticBorderShapes) {
            const t = segmentShapeT(wall, bullet.x, bullet.y, nx, ny, BULLET_RADIUS);
            if (t !== null) hits.push({ targetId: wall.id, t, kind: 'border', shape: wall });
        }

        // Broadphase using a conservative world AABB (covering prev on basePrev→next and the shape's circumradius):
        // reject distant cover/targets without allocating prev or calling exact intersection geometry.
        for (const obj of this.ctx.mapObjects.worldObjects.values()) {
            if (!obj.inWorld) continue;
            if (bullet.ignoreIds?.has(obj.id)) continue;
            if (bullet.piercing && obj.type === 'thinWall' && bullet.hitIds.has(obj.id)) continue;
            const next = obj.body.position;
            const basePrev = prevPositions.get(obj.body.id) ?? next;
            const reach = OBJECT_BULLET_BROADPHASE_R[obj.type];
            const minOX = Math.min(basePrev.x, next.x) - reach;
            if (minOX > segMaxX) continue;
            const maxOX = Math.max(basePrev.x, next.x) + reach;
            if (maxOX < segMinX) continue;
            const minOY = Math.min(basePrev.y, next.y) - reach;
            if (minOY > segMaxY) continue;
            const maxOY = Math.max(basePrev.y, next.y) + reach;
            if (maxOY < segMinY) continue;
            const prevX = tStartFrac === 0 ? basePrev.x : basePrev.x + (next.x - basePrev.x) * tStartFrac;
            const prevY = tStartFrac === 0 ? basePrev.y : basePrev.y + (next.y - basePrev.y) * tStartFrac;
            const t = intersectLocalShape(
                bullet.x - prevX,
                bullet.y - prevY,
                nx - next.x,
                ny - next.y,
                obj.type,
                obj.body.angle
            );
            if (t !== null) hits.push({ targetId: obj.id, t, kind: obj.type, object: obj });
        }

        // This block preserves the M-tunnel needle indentation in tests/load/mutants.test.ts (16 spaces for segmentCircleT(, 20 for arguments).
        {
            for (const player of this.ctx.playerLife.players.values()) {
                if (!player.connected || player.isDead || !player.inWorld || player.id === bullet.ownerId) continue;
                const basePrev = prevPositions.get(player.body.id) ?? player.body.position;
                const next = player.body.position;
                const pReach = PLAYER_RADIUS + BULLET_RADIUS;
                if (Math.max(basePrev.x, next.x) + pReach < segMinX) continue;
                if (Math.min(basePrev.x, next.x) - pReach > segMaxX) continue;
                if (Math.max(basePrev.y, next.y) + pReach < segMinY) continue;
                if (Math.min(basePrev.y, next.y) - pReach > segMaxY) continue;
                const prev =
                    tStartFrac === 0
                        ? basePrev
                        : {
                              x: basePrev.x + (next.x - basePrev.x) * tStartFrac,
                              y: basePrev.y + (next.y - basePrev.y) * tStartFrac
                          };
                const t = segmentCircleT(
                    bullet.x - prev.x,
                    bullet.y - prev.y,
                    nx - next.x,
                    ny - next.y,
                    0,
                    0,
                    PLAYER_RADIUS + BULLET_RADIUS
                );
                if (t !== null) hits.push({ targetId: player.id, t, kind: 'player', player });
            }
        }

        if (this.ctx.bosses.boss && this.ctx.bosses.boss.inWorld && bullet.ownerId !== BOSS_ID) {
            const boss = this.ctx.bosses.boss;
            const basePrev = prevPositions.get(boss.body.id) ?? boss.body.position;
            const next = boss.body.position;
            const prev =
                tStartFrac === 0
                    ? basePrev
                    : {
                          x: basePrev.x + (next.x - basePrev.x) * tStartFrac,
                          y: basePrev.y + (next.y - basePrev.y) * tStartFrac
                      };
            const t = segmentCircleT(
                bullet.x - prev.x,
                bullet.y - prev.y,
                nx - next.x,
                ny - next.y,
                0,
                0,
                BOSS_RADIUS + BULLET_RADIUS
            );
            if (t !== null) hits.push({ targetId: boss.id, t, kind: 'boss', boss });
        }

        // Player and boss bullets (any non-zombie owner) damage living zombies; zombie bullets do not.
        if (!isZombieId(bullet.ownerId)) {
            const zReach = ZOMBIE_RADIUS + BULLET_RADIUS;
            for (const z of this.ctx.hordes.zombies) {
                if (!z.inWorld || z.hp <= 0 || z.id === bullet.ownerId) continue;
                const next = z.body.position;
                const basePrev = prevPositions.get(z.body.id) ?? next;
                if (Math.max(basePrev.x, next.x) + zReach < segMinX) continue;
                if (Math.min(basePrev.x, next.x) - zReach > segMaxX) continue;
                if (Math.max(basePrev.y, next.y) + zReach < segMinY) continue;
                if (Math.min(basePrev.y, next.y) - zReach > segMaxY) continue;
                const prevX = tStartFrac === 0 ? basePrev.x : basePrev.x + (next.x - basePrev.x) * tStartFrac;
                const prevY = tStartFrac === 0 ? basePrev.y : basePrev.y + (next.y - basePrev.y) * tStartFrac;
                const t = segmentCircleT(bullet.x - prevX, bullet.y - prevY, nx - next.x, ny - next.y, 0, 0, zReach);
                if (t !== null) hits.push({ targetId: z.id, t, kind: 'zombie', zombie: z });
            }
        }

        for (const g of this.ctx.explosions.grenades.values()) {
            if (nowMs - g.bornAtMs < GRENADE_ARM_MS) continue;
            const gpx = tStartFrac === 0 ? g.prevX : g.prevX + (g.x - g.prevX) * tStartFrac;
            const gpy = tStartFrac === 0 ? g.prevY : g.prevY + (g.y - g.prevY) * tStartFrac;
            const t = segmentCircleT(
                bullet.x - gpx,
                bullet.y - gpy,
                nx - g.x,
                ny - g.y,
                0,
                0,
                GRENADE_RADIUS + BULLET_RADIUS
            );
            if (t !== null) hits.push({ targetId: g.id, t, kind: 'grenade' });
        }

        return hits;
    }

    // Checks a glancing hit on bunker/border and computes the remaining pass after ricochet without mutating the bullet.
    private tryBulletRicochet(
        bullet: ServerProjectile,
        hit: HitCandidate,
        ex: number,
        ey: number,
        stepDist: number
    ): { nsx: number; nsy: number; nex: number; ney: number; dirX: number; dirY: number; t: number } | null {
        const pos = hit.object?.body.position;
        const shape: ColliderShape | undefined =
            hit.kind === 'border'
                ? hit.shape
                : hit.kind === 'bunker' && hit.object && pos
                  ? makeBoxShape(hit.object.id, pos.x, pos.y, BUNKER_SIZE / 2, BUNKER_SIZE / 2, hit.object.body.angle)
                  : undefined;
        if (!shape || shape.kind !== 'box') return null;

        const hitNormal = segmentBoxHitWithNormal(shape, bullet.x, bullet.y, ex, ey, BULLET_RADIUS);
        if (!hitNormal || hitNormal.t <= 1e-6) return null;
        const dDotN = bullet.dirX * hitNormal.nx + bullet.dirY * hitNormal.ny;
        if (dDotN >= -1e-4 || -dDotN >= RICOCHET_MAX_PLANE_SIN - RICOCHET_SIN_EPSILON) return null;

        const t = hitNormal.t;
        const ix = bullet.x + (ex - bullet.x) * t;
        const iy = bullet.y + (ey - bullet.y) * t;
        const rx = bullet.dirX - 2 * dDotN * hitNormal.nx;
        const ry = bullet.dirY - 2 * dDotN * hitNormal.ny;
        const len = Math.hypot(rx, ry) || 1;
        const dirX = rx / len;
        const dirY = ry / len;
        const nsx = ix + hitNormal.nx * RICOCHET_EPSILON_PX;
        const nsy = iy + hitNormal.ny * RICOCHET_EPSILON_PX;
        const remDist = Math.max(0, (1 - t) * stepDist - RICOCHET_EPSILON_PX);
        return { nsx, nsy, nex: nsx + dirX * remDist, ney: nsy + dirY * remDist, dirX, dirY, t };
    }
}

const OBJECT_BULLET_BROADPHASE_R: Record<PhysicalObjectType, number> = {
    box: Math.hypot(BOX_SIZE / 2 + BULLET_RADIUS, BOX_SIZE / 2 + BULLET_RADIUS),
    bunker: Math.hypot(BUNKER_SIZE / 2 + BULLET_RADIUS, BUNKER_SIZE / 2 + BULLET_RADIUS),
    weaponBench: Math.hypot(WEAPON_BENCH_WIDTH / 2 + BULLET_RADIUS, WEAPON_BENCH_HEIGHT / 2 + BULLET_RADIUS),
    grenadeBox: Math.hypot(GRENADE_BOX_WIDTH / 2 + BULLET_RADIUS, GRENADE_BOX_HEIGHT / 2 + BULLET_RADIUS),
    thinWall: Math.hypot(THIN_WALL_SEGMENT_SIZE / 2 + BULLET_RADIUS, THIN_WALL_SEGMENT_SIZE / 2 + BULLET_RADIUS),
    barrel: BARREL_RADIUS + BULLET_RADIUS,
    oilTank: OIL_TANK_RADIUS + BULLET_RADIUS
};

function intersectLocalShape(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
    type: PhysicalObjectType,
    bodyAngle: number
): number | null {
    if (type === 'box') {
        return segmentBoxT(x0, y0, x1, y1, 0, 0, BOX_SIZE / 2, BOX_SIZE / 2, BULLET_RADIUS, bodyAngle);
    }
    if (type === 'bunker') {
        return segmentBoxT(x0, y0, x1, y1, 0, 0, BUNKER_SIZE / 2, BUNKER_SIZE / 2, BULLET_RADIUS, bodyAngle);
    }
    if (type === 'weaponBench') {
        return segmentBoxT(
            x0,
            y0,
            x1,
            y1,
            0,
            0,
            WEAPON_BENCH_WIDTH / 2,
            WEAPON_BENCH_HEIGHT / 2,
            BULLET_RADIUS,
            bodyAngle
        );
    }
    if (type === 'grenadeBox') {
        return segmentBoxT(
            x0,
            y0,
            x1,
            y1,
            0,
            0,
            GRENADE_BOX_WIDTH / 2,
            GRENADE_BOX_HEIGHT / 2,
            BULLET_RADIUS,
            bodyAngle
        );
    }
    if (type === 'thinWall') {
        return segmentBoxT(
            x0,
            y0,
            x1,
            y1,
            0,
            0,
            THIN_WALL_SEGMENT_SIZE / 2,
            THIN_WALL_SEGMENT_SIZE / 2,
            BULLET_RADIUS,
            bodyAngle
        );
    }
    const radius = type === 'barrel' ? BARREL_RADIUS : OIL_TANK_RADIUS;
    return segmentCircleT(x0, y0, x1, y1, 0, 0, radius + BULLET_RADIUS);
}
