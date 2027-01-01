import Matter from 'matter-js';

import {
    STEP_MS,
    STEP_SECONDS,
    TICK_HZ,
    WORLD_SIZE,
    ZOMBIE_CORPSE_SNAPSHOT_MS,
    enemyHpMultiplierForPlayers
} from '../shared/constants.ts';
import type { CheatId } from '../shared/constants.ts';
import type { ColliderShape } from '../shared/geometry.ts';
import type { Point2D } from '../shared/mapData.ts';
import type { GameEvent, ObjectState, PlayerState, SelfState } from '../shared/protocol.ts';
import { mulberry32 } from '../shared/rng.ts';
import type { WeaponId } from '../shared/weapons.ts';

import { BallisticsSystem } from './ballisticsSystem.ts';
import { BossSystem } from './bossSystem.ts';
import { ExplosionSystem } from './explosionSystem.ts';
import { defaultRespawnMs } from './mapGen.ts';
import type { PhysicalObjectType, SpawnTemplate } from './mapGen.ts';
import { PlayerSystem } from './playerSystem.ts';
import {
    buildObjectStates as buildObjectStatesDto,
    buildPlayerState as buildPlayerStateDto,
    buildPlayerStates as buildPlayerStatesDto,
    buildSelfState as buildSelfStateDto
} from './snapshot.ts';
import { TickEvents } from './tickEvents.ts';
import { WeaponSystem } from './weaponSystem.ts';
import type { SimulationContext } from './worldContext.ts';
import { WorldObjectsSystem } from './worldObjectsSystem.ts';
import type {
    ServerInput,
    ServerPlayer,
    ServerGrenade,
    WorldObject,
    ServerProjectile,
    TimedCircleEffect,
    ServerBoss,
    ServerZombie,
    WorldOptions
} from './worldTypes.ts';
import { ZombieSystem } from './zombieSystem.ts';
export type {
    ServerInput,
    ServerPlayer,
    ServerGrenade,
    WorldObject,
    ServerProjectile,
    TimedCircleEffect,
    ServerBoss,
    ServerZombie,
    WorldOptions
} from './worldTypes.ts';

export class World implements SimulationContext {
    readonly engine: Matter.Engine;
    readonly worldSize: number;
    rng: () => number;
    tick = 0;
    lastNowMs = 0;
    shotsFired = 0;
    enemyHpScale = enemyHpMultiplierForPlayers(0);
    readonly tickEvents = new TickEvents();
    readonly mapObjects: WorldObjectsSystem;
    readonly bosses: BossSystem;
    readonly hordes: ZombieSystem;
    readonly playerLife: PlayerSystem;
    readonly weapons: WeaponSystem;
    readonly ballistics: BallisticsSystem;
    readonly explosions: ExplosionSystem;

    constructor(options: WorldOptions = {}) {
        this.engine = Matter.Engine.create({
            gravity: { x: 0, y: 0, scale: 0 },
            positionIterations: 8,
            velocityIterations: 6
        });
        this.worldSize = options.worldSize ?? WORLD_SIZE;
        this.rng = mulberry32(options.seed ?? 12345);
        this.mapObjects = new WorldObjectsSystem(this, options.mapSeed ?? 42);
        this.bosses = new BossSystem(this, options.bossCount ?? 0);
        this.hordes = new ZombieSystem(this, {
            zombieCount: options.zombieCount ?? 0,
            autoScaleZombies: options.autoScaleZombies === true,
            zombieCorpseMs: options.zombieCorpseMs ?? ZOMBIE_CORPSE_SNAPSHOT_MS
        });
        this.playerLife = new PlayerSystem(this);
        this.weapons = new WeaponSystem(this);
        this.ballistics = new BallisticsSystem(this);
        this.explosions = new ExplosionSystem(this);
    }

    get players(): Map<string, ServerPlayer> {
        return this.playerLife.players;
    }

    get boss(): ServerBoss | null {
        return this.bosses.boss;
    }

    set boss(value: ServerBoss | null) {
        this.bosses.boss = value;
    }

    get zombies(): ServerZombie[] {
        return this.hordes.zombies;
    }

    get worldObjects(): Map<string, WorldObject> {
        return this.mapObjects.worldObjects;
    }

    get spawnTemplates(): SpawnTemplate[] {
        return this.mapObjects.spawnTemplates;
    }

    get respawning(): Map<string, { template: SpawnTemplate; respawnAtMs: number }> {
        return this.mapObjects.respawning;
    }

    get puddles(): Map<string, TimedCircleEffect> {
        return this.explosions.puddles;
    }

    get scorches(): Map<string, TimedCircleEffect> {
        return this.explosions.scorches;
    }

    get fires(): Map<string, TimedCircleEffect> {
        return this.explosions.fires;
    }

    get projectiles(): Map<string, ServerProjectile> {
        return this.ballistics.projectiles;
    }

    get grenades(): Map<string, ServerGrenade> {
        return this.explosions.grenades;
    }

    get nextObjectSeq(): number {
        return this.mapObjects.nextObjectSeq;
    }

    get nextProjectileSeq(): number {
        return this.ballistics.nextProjectileSeq;
    }

    set nextProjectileSeq(value: number) {
        this.ballistics.nextProjectileSeq = value;
    }

    get nextGrenadeSeq(): number {
        return this.explosions.nextGrenadeSeq;
    }

    set nextGrenadeSeq(value: number) {
        this.explosions.nextGrenadeSeq = value;
    }

    get hordeStartMs(): number {
        return this.hordes.hordeStartMs;
    }

    get hordeSpawnEndMs(): number {
        return this.hordes.hordeSpawnEndMs;
    }

    get hordeEndMs(): number {
        return this.hordes.hordeEndMs;
    }

    isHordeActive(nowMs: number = this.lastNowMs): boolean {
        return this.hordes.isHordeActive(nowMs);
    }

    drainEvents(): GameEvent[] {
        return this.tickEvents.drain();
    }

    get activeObjects(): Map<string, WorldObject> {
        return this.mapObjects.worldObjects;
    }

    get objects(): Map<string, WorldObject> {
        return this.mapObjects.worldObjects;
    }

    // Меняет только шкалу HP врагов (босса и зомби) пропорционально текущему HP: нормализованный hp в снимке не прыгает.
    syncEnemyHpScale(): void {
        const next = enemyHpMultiplierForPlayers(this.playerLife.connectedHumanCount());
        if (next === this.enemyHpScale) return;
        const prev = this.enemyHpScale;
        this.enemyHpScale = next;
        const rescale = (hp: number, nextMax: number): number =>
            Math.min(nextMax, Math.max(0, Math.round((hp / prev) * next * 1e6) / 1e6));
        if (this.bosses.boss && this.bosses.boss.inWorld)
            this.bosses.boss.hp = rescale(this.bosses.boss.hp, this.bosses.currentBossMaxHp());
        for (const z of this.hordes.zombies) {
            if (z.inWorld && z.hp > 0) z.hp = rescale(z.hp, this.hordes.currentZombieMaxHp());
        }
    }

    spawnSpots(): readonly Point2D[] {
        return this.playerLife.spawnSpots();
    }

    addPlayer(id: string, options: { x?: number; y?: number; connected?: boolean } = {}): ServerPlayer {
        return this.playerLife.addPlayer(id, options);
    }

    setConnected(player: ServerPlayer, connected: boolean): void {
        this.playerLife.setConnected(player, connected);
    }

    removePlayer(playerOrId: ServerPlayer | string): void {
        this.playerLife.removePlayer(playerOrId);
    }

    applyInput(player: ServerPlayer, input: ServerInput & { viewRadius?: number }): void {
        this.playerLife.applyInput(player, input);
    }

    queueReload(player: ServerPlayer): void {
        this.playerLife.queueReload(player);
    }

    queueInteract(player: ServerPlayer): void {
        this.playerLife.queueInteract(player);
    }

    queueSwitchWeapon(player: ServerPlayer, weaponId: WeaponId): void {
        this.playerLife.queueSwitchWeapon(player, weaponId);
    }

    queueRespawn(player: ServerPlayer): void {
        this.playerLife.queueRespawn(player);
    }

    queueGrenadeStart(player: ServerPlayer): void {
        this.playerLife.queueGrenadeStart(player);
    }

    queueGrenadeEnd(player: ServerPlayer): void {
        this.playerLife.queueGrenadeEnd(player);
    }

    queueCheat(player: ServerPlayer, cheat: CheatId, enabled: boolean): void {
        this.playerLife.queueCheat(player, cheat, enabled);
    }

    damagePlayer(player: ServerPlayer, damage: number, nowMs: number = this.lastNowMs): void {
        this.playerLife.damagePlayer(player, damage, nowMs);
    }

    killPlayer(player: ServerPlayer, nowMs: number = this.lastNowMs): void {
        this.playerLife.killPlayer(player, nowMs);
    }

    damageBoss(
        damage: number,
        nowMs: number = this.lastNowMs,
        hitDir?: Point2D,
        hitKind: 'projectile' | 'blast' = 'projectile'
    ): void {
        this.bosses.damageBoss(damage, nowMs, hitDir, hitKind);
    }

    damageZombie(zombie: ServerZombie, damage: number, nowMs: number = this.lastNowMs): void {
        this.hordes.damageZombie(zombie, damage, nowMs);
    }

    spawnObject(
        type: PhysicalObjectType,
        x: number,
        y: number,
        angle = 0,
        segmentIndex: number | null = null,
        respawnMs = defaultRespawnMs(type)
    ): WorldObject {
        return this.mapObjects.spawnObject(type, x, y, angle, segmentIndex, respawnMs);
    }

    spawnObjectFromTemplate(template: SpawnTemplate): WorldObject {
        return this.mapObjects.spawnObjectFromTemplate(template);
    }

    removeWorldObjectNow(objOrId: WorldObject | string): void {
        this.mapObjects.removeWorldObjectNow(objOrId);
    }

    physicalColliderShapes(): ColliderShape[] {
        return this.mapObjects.physicalColliderShapes();
    }

    nonPlayerObstacleShapes(): ColliderShape[] {
        return this.mapObjects.nonPlayerObstacleShapes();
    }

    queueExplosion(barrelId: string, explodeAtMs: number): void {
        this.explosions.queueExplosion(barrelId, explodeAtMs);
    }

    buildPlayerState(player: ServerPlayer): PlayerState {
        return buildPlayerStateDto(player);
    }

    buildSelfState(player: ServerPlayer, nowMs: number = this.lastNowMs): SelfState {
        return buildSelfStateDto(player, nowMs, this.hordes.hordeEndMs);
    }

    buildPlayerStates(): PlayerState[] {
        return buildPlayerStatesDto(
            this.playerLife.players,
            this.bosses.boss,
            this.hordes.zombies,
            this.lastNowMs,
            this.bosses.currentBossMaxHp(),
            this.hordes.currentZombieMaxHp()
        );
    }

    buildObjectStates(): ObjectState[] {
        return buildObjectStatesDto(
            this.mapObjects.worldObjects,
            this.ballistics.projectiles,
            this.explosions.grenades,
            this.explosions.puddles,
            this.explosions.scorches,
            this.explosions.fires,
            this.lastNowMs
        );
    }

    step(dtSeconds: number = STEP_SECONDS, nowMs?: number): void {
        this.tick += 1;
        this.lastNowMs = nowMs ?? (this.tick * 1000) / TICK_HZ;
        this.syncEnemyHpScale();
        const time = this.lastNowMs;
        this.tickEvents.beginTick();

        for (const player of this.playerLife.players.values()) {
            if (!player.connected) continue;
            this.playerLife.consumeCommands(player, time);
        }
        for (const player of this.playerLife.players.values()) {
            if (!player.connected || player.isDead) continue;
            this.weapons.updatePlayerWeapons(player, time);
        }

        const prevPositions = new Map<number, { x: number; y: number }>();
        for (const player of this.playerLife.players.values()) {
            if (!player.connected || player.isDead || !player.inWorld) continue;
            this.playerLife.updatePlayerMotion(player, dtSeconds, time);
            prevPositions.set(player.body.id, { x: player.body.position.x, y: player.body.position.y });
        }
        this.bosses.stepBoss(dtSeconds, time);
        const boss = this.bosses.boss;
        if (boss && boss.inWorld) {
            prevPositions.set(boss.body.id, { x: boss.body.position.x, y: boss.body.position.y });
        }
        this.hordes.stepZombies(dtSeconds, time);
        for (const z of this.hordes.zombies) {
            if (z.inWorld) prevPositions.set(z.body.id, { x: z.body.position.x, y: z.body.position.y });
        }
        for (const obj of this.mapObjects.worldObjects.values()) {
            if (obj.inWorld) {
                prevPositions.set(obj.body.id, { x: obj.body.position.x, y: obj.body.position.y });
            }
        }

        Matter.Engine.update(this.engine, STEP_MS);

        this.playerLife.constrainAfterPhysics(prevPositions, time);
        this.bosses.constrainAfterPhysics();
        this.hordes.constrainAfterPhysics();
        this.mapObjects.constrainObjectsToArena();
        this.bosses.stepZombieBossPostStep(time);

        this.explosions.stepGrenades(dtSeconds, time);
        this.ballistics.stepBullets(dtSeconds, time, prevPositions);
        // До processExplosions: бочки, чей порог горения наступил на этом тике, взрываются в этом же processExplosions.
        this.explosions.stepFires(dtSeconds, time);
        this.explosions.processExplosions(time);
        this.explosions.processGrenadeExplosions(time);
        this.hordes.stepZombieMelee(time);

        this.explosions.collectBrokenOilTanks();
        this.weapons.stepBenchUpgrades(time);
        this.explosions.processRuptures(time);

        this.playerLife.stepEndOfTickPlayers(dtSeconds, time);
        this.bosses.stepEndOfTick(dtSeconds);
        this.hordes.stepEndOfTick(dtSeconds);

        this.explosions.expireZones(time);

        this.mapObjects.processRespawns(time);
    }
}
