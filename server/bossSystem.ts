import Matter from 'matter-js';

import {
    BARREL_RADIUS,
    BOSS_BULLET_DAMAGE,
    BOSS_BULLET_RANGE,
    BOSS_BULLET_SPEED,
    BOSS_ID,
    BOSS_MASS,
    BOSS_MAX_HP,
    BOSS_RADIUS,
    BOSS_RESPAWN_MS,
    BOSS_RESPAWN_MIN_DIST,
    BULLET_TTL_SEC,
    BOX_SIZE,
    EXPLOSION_VISUAL_RADIUS,
    KNOCKBACK_DECAY_PER_SEC,
    KNOCKBACK_MIN_SPEED,
    MAX_EVENTS_PER_SNAPSHOT,
    PLAYER_RADIUS,
    SCORCH_RADIUS,
    SCORCH_TTL_MS,
    THIN_WALL_SEGMENT_SIZE,
    TICK_HZ,
    ZB_BARREL_PUSH_RADIUS,
    ZB_BARREL_PUSH_SPEED,
    ZB_BULL_BOX_SCATTER_MULT,
    ZB_BULL_HIT_DAMAGE,
    ZB_BULL_HIT_RANGE,
    ZB_BULL_KNOCKBACK_SPEED,
    ZB_BULL_SMASH_FRONT_DOT,
    ZB_DEATH_BURN_MS,
    ZB_BOX_DEEP_PUSH_MULT,
    ZB_BOX_SCATTER_MOVE_WEIGHT,
    ZB_BOX_SCATTER_RADIAL_WEIGHT,
    ZB_BOX_SCATTER_RADIUS,
    ZB_BOX_SCATTER_SPEED,
    ZB_BOX_SCATTER_SPIN,
    ZB_FIRE_SPAWN_STEP_PX,
    ZB_GRENADE_DODGE_MIN_AGE_MS,
    ZB_LUNGE_BODY_PAD,
    ZB_LUNGE_DAMAGE,
    ZB_LUNGE_FRONT_DOT,
    ZB_LUNGE_HIT_RANGE,
    ZB_LUNGE_KNOCKBACK_SPEED,
    ZB_MELEE_ARC_COS,
    ZB_MELEE_BODY_PAD,
    ZB_MELEE_DAMAGE,
    ZB_MELEE_HIT_RANGE,
    ZB_MELEE_KNOCKBACK_SPEED,
    ZOMBIE_BOSS_MAX_HP
} from '../shared/constants.ts';
import { colliderFromRecord, resolveCircle, segmentShapeT } from '../shared/geometry.ts';
import type { ColliderShape } from '../shared/geometry.ts';
import type { Point2D } from '../shared/mapData.ts';

import { createBossAiState, isSegmentBlocked, stepBossAi } from './bossAi.ts';
import type { BossShotIntent, BossTargetState } from './bossAi.ts';
import { chooseBossSpawn } from './mapGen.ts';
import { r1 } from './snapshot.ts';
import type { SimulationContext } from './worldContext.ts';
import type { ServerBoss } from './worldTypes.ts';
import {
    advanceZombieBossStridePhase,
    createZombieBossAiState,
    recordZombieBossBigHit,
    stepZombieBossAi,
    zombieBossStage
} from './zombieBossAi.ts';

const EPS_MS = 1e-4;

export class BossSystem {
    private readonly ctx: SimulationContext;
    boss: ServerBoss | null = null;

    constructor(ctx: SimulationContext, bossCount: number) {
        this.ctx = ctx;
        if (bossCount > 0) this.boss = this.createBossRecord();
    }

    damageBoss(
        damage: number,
        nowMs: number = this.ctx.lastNowMs,
        hitDir?: Point2D,
        hitKind: 'projectile' | 'blast' = 'projectile'
    ): void {
        const boss = this.boss;
        if (!boss || !boss.inWorld || boss.hp <= 0 || damage <= 0) return;
        boss.hp = Math.max(0, boss.hp - damage);
        if (boss.kind === 'zombie') recordZombieBossBigHit(boss.zbAi, damage, nowMs, hitDir, hitKind);
        if (boss.hp <= 0) this.killBoss(nowMs);
    }

    currentBossMaxHp(): number {
        const base = this.boss?.kind === 'zombie' ? ZOMBIE_BOSS_MAX_HP : BOSS_MAX_HP;
        return base * this.ctx.enemyHpScale;
    }

    private createBossRecord(): ServerBoss {
        const body = Matter.Bodies.circle(0, 0, BOSS_RADIUS, {
            mass: BOSS_MASS,
            frictionAir: 0,
            friction: 0,
            frictionStatic: 0,
            restitution: 0,
            inertia: Number.POSITIVE_INFINITY,
            label: BOSS_ID
        });
        return {
            id: BOSS_ID,
            body,
            hp: this.currentBossMaxHp(),
            inWorld: false,
            everSpawned: false,
            lifeSeq: 0,
            teleportSeq: 0,
            respawnAtMs: 0,
            zbDeathExplodeAtMs: 0,
            knockback: { x: 0, y: 0 },
            kind: 'robot',
            ai: createBossAiState(0),
            zbAi: createZombieBossAiState(0)
        };
    }

    collectBossTargets(): BossTargetState[] {
        const targets: BossTargetState[] = [];
        for (const p of this.ctx.playerLife.players.values()) {
            if (p.connected && !p.isDead && p.inWorld) {
                targets.push({
                    id: p.id,
                    x: p.body.position.x,
                    y: p.body.position.y,
                    vx: p.body.velocity.x * TICK_HZ,
                    vy: p.body.velocity.y * TICK_HZ
                });
            }
        }
        return targets;
    }

    private collectBossZombieTargets(): BossTargetState[] {
        const targets: BossTargetState[] = [];
        for (const z of this.ctx.hordes.zombies) {
            if (z.inWorld && z.hp > 0) {
                targets.push({
                    id: z.id,
                    x: z.body.position.x,
                    y: z.body.position.y,
                    vx: z.body.velocity.x * TICK_HZ,
                    vy: z.body.velocity.y * TICK_HZ
                });
            }
        }
        return targets;
    }

    private spawnBossBody(nowMs: number): void {
        const boss = this.boss;
        if (!boss || boss.inWorld) return;
        const obstacles = this.ctx.mapObjects.physicalColliderShapes();
        const players = this.collectBossTargets().map((t) => ({ x: t.x, y: t.y }));
        const point = chooseBossSpawn(
            this.ctx.playerLife.spawnSpots(),
            players,
            obstacles,
            this.ctx.worldSize,
            this.ctx.rng,
            BOSS_RESPAWN_MIN_DIST,
            this.ctx.playerLife.collectSpawnViewers()
        );
        const safe = resolveCircle(point.x, point.y, BOSS_RADIUS, [], this.ctx.worldSize);
        Matter.Body.setPosition(boss.body, { x: safe.x, y: safe.y });
        Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });
        boss.body.force.x = 0;
        boss.body.force.y = 0;
        Matter.Body.setAngle(boss.body, 0);
        Matter.Composite.add(this.ctx.engine.world, boss.body);
        boss.inWorld = true;
        boss.everSpawned = true;
        this.ctx.syncEnemyHpScale();
        boss.hp = this.currentBossMaxHp();
        boss.knockback = { x: 0, y: 0 };
        boss.teleportSeq += 1;
        boss.respawnAtMs = 0;
        boss.zbDeathExplodeAtMs = 0;
        boss.ai = createBossAiState(nowMs);
        boss.zbAi = createZombieBossAiState(nowMs, safe.x, safe.y);
    }

    stepBoss(dtSeconds: number, nowMs: number): void {
        const boss = this.boss;
        if (!boss) return;
        if (boss.zbDeathExplodeAtMs > 0 && nowMs + EPS_MS >= boss.zbDeathExplodeAtMs) {
            this.explodeZombieBossCorpse();
        }
        if (!boss.inWorld) {
            // Hard guard: the boss cannot respawn before the horde soundtrack ends, regardless of boss.respawnAtMs.
            if (this.ctx.hordes.hordeEndMs > 0 && nowMs < this.ctx.hordes.hordeEndMs) return;
            if (!boss.everSpawned || nowMs + EPS_MS >= boss.respawnAtMs) this.spawnBossBody(nowMs);
            return;
        }
        if (boss.kind === 'zombie') {
            this.stepZombieBoss(dtSeconds, nowMs);
            return;
        }
        const decision = stepBossAi(boss.ai, {
            x: boss.body.position.x,
            y: boss.body.position.y,
            rotation: boss.body.angle,
            nowMs,
            dtSeconds,
            worldSize: this.ctx.worldSize,
            obstacles: this.ctx.mapObjects.physicalColliderShapes(),
            targets: this.collectBossTargets(),
            zombies: this.collectBossZombieTargets(),
            rng: this.ctx.rng
        });
        Matter.Body.setVelocity(boss.body, {
            x: (decision.vx + boss.knockback.x) / TICK_HZ,
            y: (decision.vy + boss.knockback.y) / TICK_HZ
        });
        Matter.Body.setAngle(boss.body, decision.rotation);
        if (decision.shot) this.fireBossProjectile(decision.shot);
    }

    private fireBossProjectile(shot: BossShotIntent): void {
        this.ctx.ballistics.nextProjectileSeq += 1;
        const id = `s${this.ctx.ballistics.nextProjectileSeq}`;
        this.ctx.ballistics.projectiles.set(id, {
            id,
            ownerId: BOSS_ID,
            weaponId: 'assaultRifle',
            x: shot.x,
            y: shot.y,
            dirX: shot.dirX,
            dirY: shot.dirY,
            speedPxPerSec: BOSS_BULLET_SPEED,
            damage: BOSS_BULLET_DAMAGE,
            piercing: false,
            ttlSec: Math.min(BULLET_TTL_SEC, BOSS_BULLET_RANGE / BOSS_BULLET_SPEED),
            hitIds: new Set<string>()
        });
        this.ctx.shotsFired += 1;
        this.ctx.tickEvents.events.push({
            type: 'playerShot',
            playerId: BOSS_ID,
            weaponId: 'assaultRifle',
            x: r1(shot.x),
            y: r1(shot.y),
            angle: shot.angle
        });
    }

    private killBoss(nowMs: number): void {
        const boss = this.boss;
        if (!boss || !boss.inWorld) return;
        const center = { x: boss.body.position.x, y: boss.body.position.y };
        boss.hp = 0;
        boss.inWorld = false;
        boss.lifeSeq += 1;
        boss.respawnAtMs = nowMs + BOSS_RESPAWN_MS;
        boss.knockback = { x: 0, y: 0 };
        Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });
        Matter.Composite.remove(this.ctx.engine.world, boss.body);

        if (boss.kind === 'zombie') {
            // Zombie boss death: the body burns for ZB_DEATH_BURN_MS (isDead: true in snapshots), then one blood explosion without AoE/scorch/horde;
            // the robot respawns BOSS_RESPAWN_MS after that explosion.
            boss.zbDeathExplodeAtMs = nowMs + ZB_DEATH_BURN_MS;
            boss.respawnAtMs = boss.zbDeathExplodeAtMs + BOSS_RESPAWN_MS;
            boss.zbAi = createZombieBossAiState(nowMs, center.x, center.y);
            return;
        }

        const scorchId = `scorch-boss-${boss.lifeSeq}`;
        this.ctx.explosions.scorches.set(scorchId, {
            id: scorchId,
            x: center.x,
            y: center.y,
            radius: SCORCH_RADIUS,
            expiresAtMs: nowMs + SCORCH_TTL_MS
        });
        this.ctx.tickEvents.events.push({
            type: 'explosion',
            id: BOSS_ID,
            kind: 'barrel',
            x: r1(center.x),
            y: r1(center.y),
            radius: EXPLOSION_VISUAL_RADIUS
        });
        this.ctx.explosions.applyBlast(center, BOSS_ID, nowMs);

        // After the boss explosion the horde phase starts: spawns for the first 156 s (2.6 min), soundtrack/boss respawn lock for 181.2 s.
        this.ctx.hordes.beginHorde(nowMs);
        boss.respawnAtMs = this.ctx.hordes.hordeEndMs;
        boss.kind = 'zombie'; // The next boss after the horde is the zombie boss.
        boss.zbAi = createZombieBossAiState(nowMs, center.x, center.y);
    }

    // End of the dead zombie boss's burn: exactly one blood explosion with body angle, without AoE or changing respawnAtMs.
    // Do not truncate this.events (as with the robot): RecipientDelta enforces the wire limit of 256 (slice(-256) keeps the newest).
    private explodeZombieBossCorpse(): void {
        const boss = this.boss;
        if (!boss || boss.zbDeathExplodeAtMs <= 0) return;
        boss.zbDeathExplodeAtMs = 0;
        boss.kind = 'robot';
        const pos = boss.body.position;
        const a = Math.atan2(Math.sin(boss.body.angle), Math.cos(boss.body.angle));
        this.ctx.tickEvents.events.push({
            type: 'explosion',
            id: BOSS_ID,
            kind: 'blood',
            x: r1(pos.x),
            y: r1(pos.y),
            radius: EXPLOSION_VISUAL_RADIUS,
            angle: Math.round(a * 1000) / 1000
        });
    }

    private stepZombieBoss(dtSeconds: number, nowMs: number): void {
        const boss = this.boss;
        if (!boss || !boss.inWorld || boss.kind !== 'zombie') return;
        const ai = boss.zbAi;
        const pos = boss.body.position;
        const movedSinceLastStepPx = Math.hypot(pos.x - ai.zbLastX, pos.y - ai.zbLastY);
        ai.zbLastX = pos.x;
        ai.zbLastY = pos.y;

        const stage = zombieBossStage(boss.hp / this.currentBossMaxHp());
        const allShapes = this.ctx.mapObjects.physicalColliderShapes();
        // Barrels are excluded from navigation/LOS obstacles in all stages (the zombie boss walks through and pushes them);
        // boxes are excluded at stages >= 2. bunker, thinWall, weaponBench, oilTank and others remain obstacles.
        const excludedIds = new Set<string>();
        for (const obj of this.ctx.mapObjects.worldObjects.values()) {
            if (obj.type === 'barrel' || (stage >= 2 && obj.type === 'box')) excludedIds.add(obj.id);
        }
        const obstacles = excludedIds.size === 0 ? allShapes : allShapes.filter((s) => !excludedIds.has(s.id));
        const grenades: Point2D[] = [];
        if (stage >= 3) {
            for (const g of this.ctx.explosions.grenades.values()) {
                if (nowMs - g.bornAtMs < ZB_GRENADE_DODGE_MIN_AGE_MS || g.explodeAtMs <= nowMs) continue;
                grenades.push({ x: g.x, y: g.y });
            }
        }

        const decision = stepZombieBossAi(ai, {
            x: pos.x,
            y: pos.y,
            rotation: boss.body.angle,
            nowMs,
            dtSeconds,
            stage,
            worldSize: this.ctx.worldSize,
            obstacles,
            targets: this.collectBossTargets(),
            grenades,
            movedSinceLastStepPx,
            rng: this.ctx.rng
        });

        if (decision.windupAngle !== null && this.ctx.tickEvents.events.length < MAX_EVENTS_PER_SNAPSHOT) {
            this.ctx.tickEvents.events.push({
                type: 'zombieAttack',
                id: BOSS_ID,
                x: r1(pos.x),
                y: r1(pos.y),
                angle: Math.round(decision.windupAngle * 1000) / 1000,
                ...(decision.windupAttackKind !== null ? { attackKind: decision.windupAttackKind } : {})
            });
        }

        // The bull destroys thinWall and explodes barrels in the tick's movement capsule BEFORE Engine.update (otherwise their bodies slow it).
        if (ai.mode === 'bullCharge') {
            const endX = pos.x + decision.vx * dtSeconds;
            const endY = pos.y + decision.vy * dtSeconds;
            const moveDx = endX - pos.x;
            const moveDy = endY - pos.y;
            for (const obj of Array.from(this.ctx.mapObjects.worldObjects.values())) {
                if (!obj.inWorld || (obj.type !== 'thinWall' && obj.type !== 'barrel')) continue;
                const ox = obj.body.position.x;
                const oy = obj.body.position.y;
                const halfExtent = obj.type === 'barrel' ? BARREL_RADIUS : THIN_WALL_SEGMENT_SIZE;
                if (Math.abs(ox - pos.x) > halfExtent + BOSS_RADIUS + Math.abs(moveDx)) continue;
                if (Math.abs(oy - pos.y) > halfExtent + BOSS_RADIUS + Math.abs(moveDy)) continue;
                const shape = colliderFromRecord({
                    id: obj.id,
                    type: obj.type,
                    x: ox,
                    y: oy,
                    angle: obj.body.angle
                });
                if (!shape) continue;
                if (segmentShapeT(shape, pos.x, pos.y, endX, endY, BOSS_RADIUS) === null) continue;

                if (obj.type === 'thinWall') {
                    const fx = ox - pos.x;
                    const fy = oy - pos.y;
                    const fLen = Math.hypot(fx, fy);
                    const fwdDot = fLen > 1e-6 ? (fx * ai.bullDirX + fy * ai.bullDirY) / fLen : 1;
                    if (fwdDot < ZB_BULL_SMASH_FRONT_DOT) continue;
                    this.ctx.mapObjects.destroyObjectWithRespawn(obj, nowMs);
                    this.ctx.tickEvents.pushImpact(obj.id, ox, oy, 'wood');
                } else {
                    this.ctx.explosions.scheduledExplosionIds.delete(obj.id);
                    this.ctx.explosions.explodeBarrel(obj, nowMs);
                    if (!boss.inWorld || boss.hp <= 0) return;
                }
            }
            if (!boss.inWorld || boss.hp <= 0) return;
        }

        Matter.Body.setVelocity(boss.body, {
            x: (decision.vx + boss.knockback.x) / TICK_HZ,
            y: (decision.vy + boss.knockback.y) / TICK_HZ
        });
        Matter.Body.setAngle(boss.body, decision.rotation);
    }

    // Lunge/bull hits at actual positions after Engine.update, box scattering and the bull charge's fire trail.
    stepZombieBossPostStep(nowMs: number): void {
        const boss = this.boss;
        if (!boss || !boss.inWorld || boss.kind !== 'zombie') return;
        const ai = boss.zbAi;
        const pos = boss.body.position;
        // Actual body displacement during this tick's Engine.update (ai.zbLastX/Y were set before Engine.update).
        const dGroundPx = Math.hypot(pos.x - ai.zbLastX, pos.y - ai.zbLastY);
        // Gait/surge phase uses only actual travel in surge modes, with the period of the mode that set THIS tick's velocity.
        advanceZombieBossStridePhase(ai, ai.mode, dGroundPx);

        const stage = zombieBossStage(boss.hp / this.currentBossMaxHp());
        if (stage >= 2) this.scatterZombieBossBoxes(pos.x, pos.y);
        this.pushZombieBossBarrels(pos.x, pos.y);

        // Cover for hit checks is the same as zombie boss melee: scattered boxes do not block at stages >= 2.
        let hitObstacles: ColliderShape[] | null = null;
        const coverBlocks = (tx: number, ty: number): boolean => {
            if (!hitObstacles) {
                const allShapes = this.ctx.mapObjects.physicalColliderShapes();
                if (stage < 2) {
                    hitObstacles = allShapes;
                } else {
                    const boxIds = new Set<string>();
                    for (const obj of this.ctx.mapObjects.worldObjects.values()) {
                        if (obj.type === 'box') boxIds.add(obj.id);
                    }
                    hitObstacles = allShapes.filter((s) => !boxIds.has(s.id));
                }
            }
            return isSegmentBlocked(pos.x, pos.y, tx, ty, hitObstacles, 2);
        };

        // Wide melee cleave during the active window at the actual position after Engine.update: ±85° cone + close body circle.
        // The window applies only in chase mode: switching to dodge/another attack windup stops damage for the remainder.
        // Boxes and barrels do not block nearby strikes (a barrel can be struck through/near without consuming the swing); walls/bunkers/perimeter do.
        if (ai.mode === 'chase' && nowMs + EPS_MS < ai.meleeSwingUntilMs) {
            const meleeIgnoreIds = new Set<string>();
            for (const obj of this.ctx.mapObjects.worldObjects.values()) {
                if (obj.type === 'box' || obj.type === 'barrel') meleeIgnoreIds.add(obj.id);
            }
            const meleeShapes = this.ctx.mapObjects.physicalColliderShapes().filter((s) => !meleeIgnoreIds.has(s.id));
            const cosR = Math.cos(boss.body.angle);
            const sinR = Math.sin(boss.body.angle);
            for (const p of this.ctx.playerLife.players.values()) {
                if (!p.connected || p.isDead || !p.inWorld || ai.meleeSwingHitIds.has(p.id)) continue;
                const px = p.body.position.x;
                const py = p.body.position.y;
                const dx = px - pos.x;
                const dy = py - pos.y;
                const dist = Math.hypot(dx, dy);
                if (dist > ZB_MELEE_HIT_RANGE) continue;
                const dot = dist > 1e-6 ? (dx * cosR + dy * sinR) / dist : 1;
                if (dot < ZB_MELEE_ARC_COS && dist > BOSS_RADIUS + PLAYER_RADIUS + ZB_MELEE_BODY_PAD) continue;
                if (isSegmentBlocked(pos.x, pos.y, px, py, meleeShapes, 2)) continue;

                this.ctx.playerLife.damagePlayer(p, ZB_MELEE_DAMAGE, nowMs);
                if (!p.isDead) {
                    const ux = dist > 1e-6 ? dx / dist : cosR;
                    const uy = dist > 1e-6 ? dy / dist : sinR;
                    p.knockback.x += ux * ZB_MELEE_KNOCKBACK_SPEED;
                    p.knockback.y += uy * ZB_MELEE_KNOCKBACK_SPEED;
                }
                this.ctx.tickEvents.pushBossStrike(px, py);
                ai.meleeSwingHitIds.add(p.id);
            }
        }

        if (ai.mode === 'lunge') {
            for (const p of this.ctx.playerLife.players.values()) {
                if (!p.connected || p.isDead || !p.inWorld || ai.lungeHitIds.has(p.id)) continue;
                const px = p.body.position.x;
                const py = p.body.position.y;
                const dx = px - pos.x;
                const dy = py - pos.y;
                const dist = Math.hypot(dx, dy);
                if (dist > ZB_LUNGE_HIT_RANGE) continue;
                if (coverBlocks(px, py)) continue;
                const ux = dist > 1e-6 ? dx / dist : ai.lungeDirX;
                const uy = dist > 1e-6 ? dy / dist : ai.lungeDirY;
                const dot = ux * ai.lungeDirX + uy * ai.lungeDirY;
                if (dot > ZB_LUNGE_FRONT_DOT || dist < BOSS_RADIUS + PLAYER_RADIUS + ZB_LUNGE_BODY_PAD) {
                    this.ctx.playerLife.damagePlayer(p, ZB_LUNGE_DAMAGE, nowMs);
                    p.knockback.x += ai.lungeDirX * ZB_LUNGE_KNOCKBACK_SPEED;
                    p.knockback.y += ai.lungeDirY * ZB_LUNGE_KNOCKBACK_SPEED;
                    this.ctx.tickEvents.pushBossStrike(px, py);
                    ai.lungeHitIds.add(p.id);
                }
            }
        }

        if (ai.mode !== 'bullCharge') return;
        for (const p of this.ctx.playerLife.players.values()) {
            if (!p.connected || p.isDead || !p.inWorld || ai.bullHitIds.has(p.id)) continue;
            const px = p.body.position.x;
            const py = p.body.position.y;
            const dist = Math.hypot(px - pos.x, py - pos.y);
            if (dist > ZB_BULL_HIT_RANGE) continue;
            if (coverBlocks(px, py)) continue;
            this.ctx.playerLife.damagePlayer(p, ZB_BULL_HIT_DAMAGE, nowMs);
            p.knockback.x += ai.bullDirX * ZB_BULL_KNOCKBACK_SPEED;
            p.knockback.y += ai.bullDirY * ZB_BULL_KNOCKBACK_SPEED;
            this.ctx.tickEvents.pushBossStrike(px, py);
            ai.bullHitIds.add(p.id);
        }

        ai.zbFireAccumPx += dGroundPx;
        while (ai.zbFireAccumPx >= ZB_FIRE_SPAWN_STEP_PX) {
            ai.zbFireAccumPx -= ZB_FIRE_SPAWN_STEP_PX;
            this.ctx.explosions.placeZombieBossFire(pos.x, pos.y, nowMs);
        }
    }

    scatterZombieBossBoxes(bx: number, by: number): void {
        const boss = this.boss;
        if (!boss) return;
        const vx = boss.body.velocity.x * TICK_HZ;
        const vy = boss.body.velocity.y * TICK_HZ;
        const vLen = Math.hypot(vx, vy);
        const mvX = vLen > 1 ? vx / vLen : 0;
        const mvY = vLen > 1 ? vy / vLen : 0;
        const modeMult = boss.zbAi.mode === 'bullCharge' ? ZB_BULL_BOX_SCATTER_MULT : 1;

        for (const obj of this.ctx.mapObjects.worldObjects.values()) {
            if (obj.type !== 'box' || !obj.inWorld) continue;
            const dx = obj.body.position.x - bx;
            const dy = obj.body.position.y - by;
            const dist = Math.hypot(dx, dy);
            if (dist > ZB_BOX_SCATTER_RADIUS) continue;
            const radX = dist > 1e-6 ? dx / dist : 1;
            const radY = dist > 1e-6 ? dy / dist : 0;
            let dirX = radX * ZB_BOX_SCATTER_RADIAL_WEIGHT + mvX * ZB_BOX_SCATTER_MOVE_WEIGHT;
            let dirY = radY * ZB_BOX_SCATTER_RADIAL_WEIGHT + mvY * ZB_BOX_SCATTER_MOVE_WEIGHT;
            const dLen = Math.hypot(dirX, dirY);
            if (dLen > 1e-6) {
                dirX /= dLen;
                dirY /= dLen;
            } else {
                dirX = radX;
                dirY = radY;
            }
            let speed = ZB_BOX_SCATTER_SPEED * modeMult;
            if (dist < BOSS_RADIUS + BOX_SIZE * 0.5) speed *= ZB_BOX_DEEP_PUSH_MULT;
            Matter.Body.setVelocity(obj.body, { x: (dirX * speed) / TICK_HZ, y: (dirY * speed) / TICK_HZ });
            const cross = radX * mvY - radY * mvX;
            Matter.Body.setAngularVelocity(obj.body, (cross >= 0 ? 1 : -1) * ZB_BOX_SCATTER_SPIN);
        }
    }

    // Push barrels strictly radially from the body center before physical contact with legs/body (in all stages and modes).
    private pushZombieBossBarrels(bx: number, by: number): void {
        for (const obj of this.ctx.mapObjects.worldObjects.values()) {
            if (obj.type !== 'barrel' || !obj.inWorld) continue;
            const dx = obj.body.position.x - bx;
            const dy = obj.body.position.y - by;
            const dist = Math.hypot(dx, dy);
            if (dist > ZB_BARREL_PUSH_RADIUS) continue;
            const ux = dist > 1e-6 ? dx / dist : 1;
            const uy = dist > 1e-6 ? dy / dist : 0;
            Matter.Body.setVelocity(obj.body, {
                x: (ux * ZB_BARREL_PUSH_SPEED) / TICK_HZ,
                y: (uy * ZB_BARREL_PUSH_SPEED) / TICK_HZ
            });
        }
    }

    constrainAfterPhysics(): void {
        if (this.boss && this.boss.inWorld) {
            const bossPos = this.boss.body.position;
            const resolved = resolveCircle(bossPos.x, bossPos.y, BOSS_RADIUS, [], this.ctx.worldSize);
            if (resolved.x !== bossPos.x || resolved.y !== bossPos.y) {
                Matter.Body.setPosition(this.boss.body, resolved);
            }
        }
    }

    stepEndOfTick(dtSeconds: number): void {
        const decay = Math.exp(-KNOCKBACK_DECAY_PER_SEC * dtSeconds);
        if (this.boss && this.boss.inWorld) {
            this.boss.knockback.x *= decay;
            this.boss.knockback.y *= decay;
            if (Math.hypot(this.boss.knockback.x, this.boss.knockback.y) < KNOCKBACK_MIN_SPEED) {
                this.boss.knockback.x = 0;
                this.boss.knockback.y = 0;
            }
        }
    }
}
