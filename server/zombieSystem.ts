import Matter from 'matter-js';

import {
    normalWaveDelayMsForPlayers,
    normalWaveSizeForPlayers,
    HORDE_DURATION_MS,
    HORDE_MAX_ALIVE,
    HORDE_SPAWN_BATCH_SIZE,
    HORDE_SPAWN_DURATION_MS,
    HORDE_SPAWN_INTERVAL_MS,
    ZOMBIE_HORDE_SPEED_MAX_MULT,
    ZOMBIE_HORDE_SPEED_MIN_MULT,
    BOSS_ID,
    BOSS_RADIUS,
    KNOCKBACK_DECAY_PER_SEC,
    KNOCKBACK_MIN_SPEED,
    MAX_EVENTS_PER_SNAPSHOT,
    TICK_HZ,
    ZOMBIE_AI_STAGGER_MS,
    ZOMBIE_AGGRO_EVENT_COOLDOWN_MS,
    ZOMBIE_ATTACK_INTERVAL_MS,
    ZOMBIE_ATTACK_RANGE,
    ZOMBIE_CORPSE_SNAPSHOT_MS,
    ZOMBIE_DAMAGE,
    ZOMBIE_ID_PREFIX,
    ZOMBIE_MASS,
    ZOMBIE_MAX_GROUP_SIZE,
    ZOMBIE_MAX_HP,
    ZOMBIE_MOVE_SPEED,
    ZOMBIE_RADIUS,
    ZOMBIE_TURN_RAD_PER_SEC,
    ZOMBIE_VIEW_INPUT_WAIT_MAX_MS,
    ZOMBIE_WAVE_DELAY_MS,
    ZOMBIE_WINDUP_MS,
    hordeSizeMultiplierForPlayers
} from '../shared/constants.ts';
import { makeCircleShape, resolveCircle } from '../shared/geometry.ts';
import type { ColliderShape } from '../shared/geometry.ts';
import type { Point2D } from '../shared/mapData.ts';
import { turnTowards } from '../shared/movement.ts';

import { isSegmentBlocked } from './bossAi.ts';
import { chooseHordeClusterPoints, chooseZombieSpawns } from './mapGen.ts';
import type { ZombieSpawnPlayer } from './mapGen.ts';
import { r1 } from './snapshot.ts';
import type { SimulationContext } from './worldContext.ts';
import type { ServerZombie } from './worldTypes.ts';
import { createZombieAiState, stepZombieAi } from './zombieAi.ts';

const EPS_MS = 1e-4;

export class ZombieSystem {
    private readonly ctx: SimulationContext;
    readonly zombieCorpseMs: number;
    readonly zombies: ServerZombie[] = [];
    private zombiesRespawnAtMs = 0;
    private zombiesEverSpawned = false;
    readonly baseZombieCount: number;
    readonly autoScaleZombies: boolean;
    nextZombieSlot = 0;
    hordeStartMs = 0;
    hordeSpawnEndMs = 0;
    hordeEndMs = 0;
    hordeNextSpawnAtMs = 0;
    hordeActive = false;

    constructor(
        ctx: SimulationContext,
        opts: { zombieCount: number; autoScaleZombies: boolean; zombieCorpseMs: number }
    ) {
        this.ctx = ctx;
        const rawCorpseMs = opts.zombieCorpseMs;
        this.zombieCorpseMs =
            Number.isFinite(rawCorpseMs) && rawCorpseMs >= 0 ? rawCorpseMs : ZOMBIE_CORPSE_SNAPSHOT_MS;
        const zombieCount = Number.isFinite(opts.zombieCount)
            ? Math.max(0, Math.min(ZOMBIE_MAX_GROUP_SIZE, Math.floor(opts.zombieCount)))
            : 0;
        this.baseZombieCount = zombieCount;
        this.autoScaleZombies = opts.autoScaleZombies;
        this.nextZombieSlot = zombieCount;
        for (let slot = 0; slot < zombieCount; slot++) this.zombies.push(this.createZombieRecord(slot));
    }

    isHordeActive(nowMs: number = this.ctx.lastNowMs): boolean {
        return this.hordeEndMs > 0 && nowMs < this.hordeEndMs;
    }

    currentZombieMaxHp(): number {
        return ZOMBIE_MAX_HP * this.ctx.enemyHpScale;
    }

    private createZombieRecord(slot: number): ServerZombie {
        const body = Matter.Bodies.circle(0, 0, ZOMBIE_RADIUS, {
            mass: ZOMBIE_MASS,
            frictionAir: 0,
            friction: 0,
            frictionStatic: 0,
            restitution: 0,
            inertia: Number.POSITIVE_INFINITY,
            label: `${ZOMBIE_ID_PREFIX}${slot + 1}`
        });
        return {
            id: body.label,
            slot,
            body,
            hp: this.currentZombieMaxHp(),
            inWorld: false,
            lifeSeq: 0,
            teleportSeq: 0,
            corpseUntilMs: 0,
            nextAttackAtMs: 0,
            biteAtMs: 0,
            biteTargetId: null,
            knockback: { x: 0, y: 0 },
            lastAggroEventAtMs: Number.NEGATIVE_INFINITY,
            speedMult: 1,
            ai: createZombieAiState(0, slot * ZOMBIE_AI_STAGGER_MS)
        };
    }

    damageZombie(zombie: ServerZombie, damage: number, nowMs: number = this.ctx.lastNowMs): void {
        if (!zombie.inWorld || zombie.hp <= 0 || damage <= 0) return;
        zombie.hp = Math.max(0, zombie.hp - damage);
        if (zombie.hp <= 0) this.killZombie(zombie, nowMs);
    }

    private killZombie(zombie: ServerZombie, nowMs: number): void {
        if (!zombie.inWorld) return;
        zombie.hp = 0;
        zombie.inWorld = false;
        zombie.lifeSeq += 1;
        zombie.corpseUntilMs = nowMs + this.zombieCorpseMs;
        zombie.biteAtMs = 0;
        zombie.biteTargetId = null;
        zombie.knockback = { x: 0, y: 0 };
        Matter.Body.setVelocity(zombie.body, { x: 0, y: 0 });
        Matter.Composite.remove(this.ctx.engine.world, zombie.body);
        if (this.zombies.every((z) => !z.inWorld)) {
            this.zombiesRespawnAtMs = nowMs + this.normalWaveDelayMs();
        }
    }

    private zombieSpawnObstacles(): ColliderShape[] {
        const obstacles = this.ctx.mapObjects.physicalColliderShapes();
        if (this.ctx.bosses.boss && this.ctx.bosses.boss.inWorld) {
            // Босс — не worldObject: учитываем его круг, чтобы тела зомби не ставились на босса и не сдвигались Engine.update.
            obstacles.push(
                makeCircleShape(
                    BOSS_ID,
                    this.ctx.bosses.boss.body.position.x,
                    this.ctx.bosses.boss.body.position.y,
                    BOSS_RADIUS
                )
            );
        }
        return obstacles;
    }

    private collectZombieSpawnPlayers(): {
        x: number;
        y: number;
        viewRadius: number;
        viewHalfWidth: number | null;
        viewHalfHeight: number | null;
    }[] {
        const players: {
            x: number;
            y: number;
            viewRadius: number;
            viewHalfWidth: number | null;
            viewHalfHeight: number | null;
        }[] = [];
        for (const p of this.ctx.playerLife.players.values()) {
            if (p.connected && !p.isDead && p.inWorld) {
                players.push({
                    x: p.body.position.x,
                    y: p.body.position.y,
                    viewRadius: p.viewRadius,
                    viewHalfWidth: p.viewHalfWidth,
                    viewHalfHeight: p.viewHalfHeight
                });
            }
        }
        return players;
    }

    private placeZombieBody(z: ServerZombie, safe: Point2D, players: readonly Point2D[], nowMs: number): void {
        Matter.Body.setPosition(z.body, safe);
        Matter.Body.setVelocity(z.body, { x: 0, y: 0 });
        z.body.force.x = 0;
        z.body.force.y = 0;
        let angle = 0;
        let bestDist = Infinity;
        for (const p of players) {
            const d = Math.hypot(p.x - safe.x, p.y - safe.y);
            if (d < bestDist) {
                bestDist = d;
                angle = Math.atan2(p.y - safe.y, p.x - safe.x);
            }
        }
        Matter.Body.setAngle(z.body, angle);
        if (!z.inWorld) Matter.Composite.add(this.ctx.engine.world, z.body);
        z.inWorld = true;
        this.ctx.syncEnemyHpScale();
        z.hp = this.currentZombieMaxHp();
        z.knockback = { x: 0, y: 0 };
        z.teleportSeq += 1;
        z.corpseUntilMs = 0;
        z.biteAtMs = 0;
        z.biteTargetId = null;
        z.nextAttackAtMs = nowMs + ZOMBIE_ATTACK_INTERVAL_MS;
        z.lastAggroEventAtMs = Number.NEGATIVE_INFINITY;
        z.ai = createZombieAiState(nowMs, z.slot * ZOMBIE_AI_STAGGER_MS);
    }

    private normalWaveDelayMs(): number {
        return this.autoScaleZombies
            ? normalWaveDelayMsForPlayers(this.ctx.playerLife.connectedHumanCount())
            : ZOMBIE_WAVE_DELAY_MS;
    }

    private spawnZombieGroup(nowMs: number): void {
        const waveSize = this.autoScaleZombies
            ? normalWaveSizeForPlayers(this.ctx.playerLife.connectedHumanCount(), this.baseZombieCount)
            : this.baseZombieCount;
        if (waveSize === 0) return;
        const ordered = this.zombies.toSorted((a, b) => a.slot - b.slot);
        const slots: ServerZombie[] = ordered.slice(0, waveSize);
        const maxPool = Math.max(this.baseZombieCount, waveSize);
        for (let k = slots.length; k < waveSize && this.zombies.length < maxPool; k++) {
            const rec = this.createZombieRecord(this.nextZombieSlot++);
            this.zombies.push(rec);
            slots.push(rec);
        }
        if (slots.length === 0) return;
        const obstacles = this.zombieSpawnObstacles();
        const players = this.collectZombieSpawnPlayers();
        const spots = chooseZombieSpawns(slots.length, players, obstacles, this.ctx.rng, this.ctx.worldSize);
        for (let i = 0; i < slots.length; i++) {
            const z = slots[i];
            const spot = spots[i];
            // Точка уже проверена и неподвижна под resolveCircle в chooseZombieSpawns — ставим тело прямо в неё.
            this.placeZombieBody(z, { x: spot.x, y: spot.y }, players, nowMs);
            z.speedMult = 1; // обычная волна — базовая скорость ZOMBIE_MOVE_SPEED
        }
        this.zombiesEverSpawned = true;
        this.zombiesRespawnAtMs = 0;
    }

    // Выброс орды: кольца зомби внутри радиуса HORDE_SPAWN_CLUSTER_RADIUS с поворотом от rng. Позиции целиком
    // готовит и проверяет chooseHordeClusterPoints (ярус 1 вне круга max(viewRadius, MIN_DIST)+1; ярус 2 вне всех
    // прямоугольников worldView через viewHalfWidth/viewHalfHeight; ярус 3 — сначала вне реального worldView, затем по minPlayerDist).
    // Сколько валидных точек нашлось — столько тел и ставим (меньше batch лучше, чем на экране игрока). Таймер
    // следующей попытки в stepZombies сдвигается на HORDE_SPAWN_INTERVAL_MS в любом случае — штурма тиков нет.
    private spawnHordeCluster(nowMs: number, players: readonly ZombieSpawnPlayer[]): boolean {
        const hordeMult = hordeSizeMultiplierForPlayers(this.ctx.playerLife.connectedHumanCount());
        const maxAlive = Math.round(HORDE_MAX_ALIVE * hordeMult);
        const batchSize = Math.round(HORDE_SPAWN_BATCH_SIZE * hordeMult);
        const aliveCount = this.zombies.reduce((n, z) => n + (z.inWorld && z.hp > 0 ? 1 : 0), 0);
        const batch = Math.min(batchSize, maxAlive - aliveCount);
        if (batch <= 0) return false;

        const obstacles = this.zombieSpawnObstacles();
        const existingBodies = this.zombies
            .filter((z) => z.inWorld)
            .map((z) => makeCircleShape(z.id, z.body.position.x, z.body.position.y, ZOMBIE_RADIUS));
        const points = chooseHordeClusterPoints(
            batch,
            players,
            obstacles,
            existingBodies,
            this.ctx.rng,
            this.ctx.worldSize
        );
        if (points.length === 0) return false;

        // Мёртвые доп. слоты переиспользуются первыми (сохраняем трупы базовых слотов, пока есть мёртвые доп. слоты).
        const reusable = this.zombies
            .filter((z) => !z.inWorld)
            .toSorted(
                (a, b) =>
                    (a.slot >= this.baseZombieCount ? 0 : 1) - (b.slot >= this.baseZombieCount ? 0 : 1) ||
                    a.slot - b.slot
            );
        const targetCount = Math.min(points.length, batch);
        const slots: ServerZombie[] = reusable.slice(0, targetCount);
        const maxSlots = Math.max(this.baseZombieCount, maxAlive);
        for (let k = slots.length; k < targetCount && this.zombies.length < maxSlots; k++) {
            const rec = this.createZombieRecord(this.nextZombieSlot++);
            this.zombies.push(rec);
            slots.push(rec);
        }

        let spawnedCount = 0;
        for (const z of slots) {
            const pt = points[spawnedCount];
            this.placeZombieBody(z, pt, players, nowMs);
            z.speedMult =
                ZOMBIE_HORDE_SPEED_MIN_MULT +
                this.ctx.rng() * (ZOMBIE_HORDE_SPEED_MAX_MULT - ZOMBIE_HORDE_SPEED_MIN_MULT);
            spawnedCount++;
        }
        this.zombiesEverSpawned = true;
        return spawnedCount > 0;
    }

    stepZombies(dtSeconds: number, nowMs: number): void {
        const hordeInWindow = this.isHordeActive(nowMs);

        // Однократный переход фазы орды -> мир: сброс скрытого аггро/памяти/ускорения выживших и пауза обычной волны ещё на 8 с.
        if (this.hordeActive && !hordeInWindow) {
            this.hordeActive = false;
            for (const z of this.zombies) {
                if (z.inWorld) {
                    z.ai = createZombieAiState(nowMs, z.slot * ZOMBIE_AI_STAGGER_MS);
                    z.speedMult = 1;
                }
            }
            this.zombiesRespawnAtMs = nowMs + this.normalWaveDelayMs();
            this.zombiesEverSpawned = true;
        }

        if (hordeInWindow && nowMs + EPS_MS >= this.hordeNextSpawnAtMs) {
            // Таймер сдвигается на интервал от текущего шага — без накопления «долгов» пачек при потолке живых.
            this.hordeNextSpawnAtMs = nowMs + HORDE_SPAWN_INTERVAL_MS;
            if (nowMs + EPS_MS <= this.hordeSpawnEndMs) {
                const spawnPlayers = this.collectZombieSpawnPlayers();
                // В тик постановки нового кластера AI не двигает тела (как у обычной волны): чистые позиции спавна без наложений.
                if (spawnPlayers.length > 0 && this.spawnHordeCluster(nowMs, spawnPlayers)) return;
            }
        }

        // Дополнительные слоты (индекс >= базового размера пачки) вычищаются из массива только после окончания орды,
        // смерти слота и истечения срока его трупа — до этого труп корректно живёт в снимках и уходит через removedPlayers.
        if (!hordeInWindow) {
            for (let i = this.zombies.length - 1; i >= 0; i--) {
                const z = this.zombies[i];
                if (z.slot >= this.baseZombieCount && !z.inWorld && z.corpseUntilMs <= nowMs) {
                    this.zombies.splice(i, 1);
                }
            }
        }

        if (this.zombies.length === 0) return;
        const targets = this.ctx.bosses.collectBossTargets();

        // Штатный волновой таймер приостановлен на всё время фазы орды (включая хвост саундтрека 156–181.2 с).
        if (!hordeInWindow && !this.zombies.some((z) => z.inWorld)) {
            // Пока зомби-босс на арене (включая горящее тело до взрыва), новые обычные волны не спавнятся.
            const zombieBossAlive =
                this.ctx.bosses.boss !== null &&
                this.ctx.bosses.boss.kind === 'zombie' &&
                (this.ctx.bosses.boss.inWorld || this.ctx.bosses.boss.zbDeathExplodeAtMs > 0);
            if (this.baseZombieCount === 0 || targets.length === 0 || zombieBossAlive) return;
            if (!this.zombiesEverSpawned || nowMs + EPS_MS >= this.zombiesRespawnAtMs) {
                // Гейт первого конечного viewRadius от каждого живого inWorld игрока (до ZOMBIE_VIEW_INPUT_WAIT_MAX_MS):
                // без него стартовая группа вставала по дефолтному 2715 на большом окне игрока. При гейте намерение
                // спавна НЕ сгорает: zombiesEverSpawned и zombiesRespawnAtMs не меняются — группа встаёт на ближайшем
                // тике после получения viewRadius (или сразу после дедлайна для молчащего клиента).
                let waitingForViewRadius = false;
                for (const p of this.ctx.playerLife.players.values()) {
                    if (!p.connected || p.isDead || !p.inWorld || p.hasViewRadiusInput) continue;
                    if (p.viewRadiusWaitStartMs === null) p.viewRadiusWaitStartMs = nowMs;
                    if (nowMs - p.viewRadiusWaitStartMs < ZOMBIE_VIEW_INPUT_WAIT_MAX_MS) waitingForViewRadius = true;
                }
                if (waitingForViewRadius) return;
                this.spawnZombieGroup(nowMs);
            }
            return;
        }

        const obstacles = this.ctx.mapObjects.physicalColliderShapes();
        for (const z of this.zombies) {
            if (!z.inWorld) continue;
            if (z.biteAtMs > 0) {
                // Во время телеграфа замаха корпус закрепляется и доворачивается к цели укуса, чтобы щелчок читался честно.
                let rotation = z.body.angle;
                const target = z.biteTargetId !== null ? this.ctx.playerLife.players.get(z.biteTargetId) : undefined;
                if (target && target.connected && !target.isDead && target.inWorld) {
                    const aim = Math.atan2(
                        target.body.position.y - z.body.position.y,
                        target.body.position.x - z.body.position.x
                    );
                    rotation = turnTowards(rotation, aim, ZOMBIE_TURN_RAD_PER_SEC * dtSeconds);
                }
                Matter.Body.setVelocity(z.body, {
                    x: z.knockback.x / TICK_HZ,
                    y: z.knockback.y / TICK_HZ
                });
                Matter.Body.setAngle(z.body, rotation);
                continue;
            }
            const prevTargetId = z.ai.targetId;
            const decision = stepZombieAi(z.ai, {
                x: z.body.position.x,
                y: z.body.position.y,
                rotation: z.body.angle,
                nowMs,
                dtSeconds,
                worldSize: this.ctx.worldSize,
                obstacles,
                targets,
                gunshots: this.ctx.tickEvents.playerGunshots,
                moveSpeed: ZOMBIE_MOVE_SPEED * z.speedMult,
                hordeAggro: hordeInWindow
            });
            // Переход покоя/нет цели (targetId был null) в погоню (увидел игрока или услышал его выстрел) → аггро-крик.
            if (
                prevTargetId === null &&
                z.ai.targetId !== null &&
                nowMs - z.lastAggroEventAtMs >= ZOMBIE_AGGRO_EVENT_COOLDOWN_MS &&
                this.ctx.tickEvents.events.length < MAX_EVENTS_PER_SNAPSHOT
            ) {
                z.lastAggroEventAtMs = nowMs;
                this.ctx.tickEvents.events.push({
                    type: 'zombieAggro',
                    id: z.id,
                    x: r1(z.body.position.x),
                    y: r1(z.body.position.y)
                });
            }
            Matter.Body.setVelocity(z.body, {
                x: (decision.vx + z.knockback.x) / TICK_HZ,
                y: (decision.vy + z.knockback.y) / TICK_HZ
            });
            Matter.Body.setAngle(z.body, decision.rotation);
        }
    }

    stepZombieMelee(nowMs: number): void {
        if (this.zombies.length === 0) return;
        let obstacles: ColliderShape[] | null = null;
        for (const z of this.zombies) {
            if (!z.inWorld || z.hp <= 0) continue;
            const zx = z.body.position.x;
            const zy = z.body.position.y;

            if (z.biteAtMs > 0) {
                if (nowMs + EPS_MS < z.biteAtMs) continue;
                const targetId = z.biteTargetId;
                z.biteAtMs = 0;
                z.biteTargetId = null;
                const target = targetId !== null ? this.ctx.playerLife.players.get(targetId) : undefined;
                if (target && target.connected && !target.isDead && target.inWorld) {
                    const tx = target.body.position.x;
                    const ty = target.body.position.y;
                    if (Math.hypot(tx - zx, ty - zy) <= ZOMBIE_ATTACK_RANGE) {
                        obstacles ??= this.ctx.mapObjects.physicalColliderShapes();
                        if (!isSegmentBlocked(zx, zy, tx, ty, obstacles, 2)) {
                            this.ctx.playerLife.damagePlayer(target, ZOMBIE_DAMAGE, nowMs);
                        }
                    }
                }
                continue;
            }

            if (nowMs + EPS_MS < z.nextAttackAtMs) continue;
            for (const p of this.ctx.playerLife.players.values()) {
                if (!p.connected || p.isDead || !p.inWorld) continue;
                const px = p.body.position.x;
                const py = p.body.position.y;
                if (Math.hypot(px - zx, py - zy) > ZOMBIE_ATTACK_RANGE) continue;
                obstacles ??= this.ctx.mapObjects.physicalColliderShapes();
                if (isSegmentBlocked(zx, zy, px, py, obstacles, 2)) continue;
                z.nextAttackAtMs = nowMs + ZOMBIE_ATTACK_INTERVAL_MS;
                z.biteAtMs = nowMs + ZOMBIE_WINDUP_MS;
                z.biteTargetId = p.id;
                this.ctx.tickEvents.events.push({
                    type: 'zombieAttack',
                    id: z.id,
                    x: r1(zx),
                    y: r1(zy),
                    angle: Math.round(Math.atan2(py - zy, px - zx) * 1000) / 1000
                });
                break;
            }
        }
    }

    constrainAfterPhysics(): void {
        for (const z of this.zombies) {
            if (!z.inWorld) continue;
            const pos = z.body.position;
            const resolved = resolveCircle(pos.x, pos.y, ZOMBIE_RADIUS, [], this.ctx.worldSize);
            if (resolved.x !== pos.x || resolved.y !== pos.y) Matter.Body.setPosition(z.body, resolved);
        }
    }

    stepEndOfTick(dtSeconds: number): void {
        const decay = Math.exp(-KNOCKBACK_DECAY_PER_SEC * dtSeconds);
        for (const z of this.zombies) {
            if (!z.inWorld) continue;
            z.knockback.x *= decay;
            z.knockback.y *= decay;
            if (Math.hypot(z.knockback.x, z.knockback.y) < KNOCKBACK_MIN_SPEED) {
                z.knockback.x = 0;
                z.knockback.y = 0;
            }
        }
    }

    beginHorde(nowMs: number): void {
        this.hordeStartMs = nowMs;
        this.hordeSpawnEndMs = nowMs + HORDE_SPAWN_DURATION_MS;
        this.hordeEndMs = nowMs + HORDE_DURATION_MS;
        this.hordeNextSpawnAtMs = nowMs; // первый кластер — сразу на первом шаге фазы
        this.hordeActive = true;
    }
}
