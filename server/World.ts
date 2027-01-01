import Matter from 'matter-js';

import {
    normalWaveDelayMsForPlayers,
    normalWaveSizeForPlayers,
    HORDE_DURATION_MS,
    HORDE_MAX_ALIVE,
    HORDE_SPAWN_BATCH_SIZE,
    HORDE_SPAWN_DURATION_MS,
    HORDE_SPAWN_INTERVAL_MS,
    UPGRADED_RIFLE_PIERCE_BODIES,
    ZOMBIE_HORDE_SPEED_MAX_MULT,
    ZOMBIE_HORDE_SPEED_MIN_MULT,
    BARREL_CHAIN_DELAY_MS,
    BARREL_HP,
    BARREL_MASS,
    BARREL_RADIUS,
    BARREL_RESPAWN_MIN_PLAYER_DIST,
    CHEAT_INFINITE_AMMO_MIN_FIRE_INTERVAL_MS,
    CHEAT_ONE_SHOT_DAMAGE_MULT,
    BLAST_DAMAGE_RADIUS,
    BLAST_KNOCKBACK_SPEED,
    BLAST_PUSH_RADIUS,
    BOSS_BULLET_DAMAGE,
    BOSS_BULLET_RANGE,
    BOSS_BULLET_SPEED,
    BOSS_ID,
    BOSS_KNOCKBACK_FACTOR,
    BOSS_MASS,
    BOSS_MAX_HP,
    BOSS_RADIUS,
    BOSS_RESPAWN_MS,
    BOSS_RESPAWN_MIN_DIST,
    BULLET_RADIUS,
    BULLET_TTL_SEC,
    BUNKER_SIZE,
    BOX_HP,
    BOX_MASS,
    BOX_SIZE,
    COOP_GROUP_MAX_MEMBERS,
    DASH_COOLDOWN_MS,
    DASH_DURATION_MS,
    DASH_STAMINA_COST,
    DEFAULT_VIEW_RADIUS,
    EXPLOSION_VISUAL_RADIUS,
    GRENADE_AMMO_COUNT,
    GRENADE_ARM_MS,
    GRENADE_BLAST_RADIUS,
    GRENADE_CHAIN_DELAY_MS,
    GRENADE_BOX_COOLDOWN_MS,
    GRENADE_BOX_HEIGHT,
    GRENADE_BOX_INTERACT_RANGE,
    GRENADE_BOX_WIDTH,
    GRENADE_CHARGE_FULL_MS,
    GRENADE_COOLDOWN_MS,
    GRENADE_FUSE_MS,
    GRENADE_PUSH_RADIUS,
    GRENADE_RADIUS,
    GRENADE_RESTITUTION,
    GRENADE_SPIN_RAD_PER_SEC,
    GRENADE_STOP_MS,
    HEALTH_MAX,
    HEALTH_REGEN_AMOUNT,
    HEALTH_REGEN_DELAY_MS,
    HEALTH_REGEN_INTERVAL_MS,
    IMPACT_EVENTS_MAX_PER_TICK,
    IMPACT_EVENT_IMPORTANT_RESERVE,
    KNOCKBACK_DECAY_PER_SEC,
    MAX_EVENTS_PER_SNAPSHOT,
    OIL_PUDDLE_RING_COUNT,
    OIL_PUDDLE_RING_DIST,
    OIL_PUDDLE_RING_RADIUS,
    OIL_PUDDLE_TTL_MS,
    OIL_TANK_HP,
    OIL_TANK_MASS,
    OIL_TANK_RADIUS,
    OIL_PUDDLE_CENTER_RADIUS,
    PLAYER_MASS,
    PLAYER_RADIUS,
    RICOCHET_EPSILON_PX,
    RICOCHET_MAX_PLANE_SIN,
    RICOCHET_SIN_EPSILON,
    RESPAWN_DELAY_MS,
    SCORCH_RADIUS,
    SCORCH_TTL_MS,
    STEP_MS,
    STEP_SECONDS,
    STAMINA_MAX,
    SWITCH_DELAY_MS,
    THIN_WALL_HP,
    THIN_WALL_KNOCKBACK_GUARD_MS,
    THIN_WALL_SEGMENT_SIZE,
    TICK_HZ,
    WEAPON_BENCH_HEIGHT,
    WEAPON_BENCH_INTERACT_RANGE,
    WEAPON_BENCH_UPGRADE_MS,
    WEAPON_BENCH_WIDTH,
    WORLD_SIZE,
    ZOMBIE_AI_STAGGER_MS,
    ZOMBIE_AGGRO_EVENT_COOLDOWN_MS,
    ZOMBIE_ATTACK_INTERVAL_MS,
    ZOMBIE_ATTACK_RANGE,
    ZOMBIE_CORPSE_SNAPSHOT_MS,
    ZOMBIE_DAMAGE,
    ZOMBIE_ID_PREFIX,
    ZOMBIE_KNOCKBACK_FACTOR,
    ZOMBIE_MASS,
    ZOMBIE_MAX_GROUP_SIZE,
    ZOMBIE_MAX_HP,
    ZOMBIE_MOVE_SPEED,
    ZOMBIE_RADIUS,
    ZOMBIE_TURN_RAD_PER_SEC,
    ZOMBIE_VIEW_INPUT_WAIT_MAX_MS,
    ZOMBIE_WAVE_DELAY_MS,
    ZOMBIE_WINDUP_MS,
    BARREL_FIRE_BURN_JITTER_MS,
    BARREL_FIRE_BURN_MS,
    BARREL_FIRE_RADIUS_FACTOR,
    FIRE_DAMAGE_INTERVAL_MS,
    FIRE_PLAYER_RADIUS_FACTOR,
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
    ZB_FIRE_MERGE_DIST_PX,
    ZB_FIRE_SPAWN_STEP_PX,
    ZB_GRENADE_DODGE_MIN_AGE_MS,
    ZB_LUNGE_BODY_PAD,
    ZB_LUNGE_DAMAGE,
    ZB_LUNGE_FRONT_DOT,
    ZB_LUNGE_HIT_RANGE,
    ZB_LUNGE_KNOCKBACK_SPEED,
    ZB_MAX_FIRE_PATCHES,
    ZB_MELEE_ARC_COS,
    ZB_MELEE_BODY_PAD,
    ZB_MELEE_DAMAGE,
    ZB_MELEE_HIT_RANGE,
    ZB_MELEE_KNOCKBACK_SPEED,
    ZOMBIE_BOSS_FIRE_DAMAGE,
    ZOMBIE_BOSS_FIRE_RADIUS,
    ZOMBIE_BOSS_FIRE_TTL_MS,
    ZOMBIE_BOSS_MAX_HP,
    clampViewRadius,
    createDefaultCheatFlags,
    enemyHpMultiplierForPlayers,
    explosionDamageAt,
    grenadeThrowSpeedPxPerSec,
    hordeSizeMultiplierForPlayers,
    isCheatId,
    isZombieId,
    type CheatFlags,
    type CheatId
} from '../shared/constants.ts';
import {
    borderWallShapes,
    bulletSpawnPoint,
    colliderFromRecord,
    collidersOverlap,
    makeBoxShape,
    makeCircleShape,
    muzzleIgnoreIds,
    muzzlePosition,
    playerCollider,
    resolveCircle,
    segmentBoxHitWithNormal,
    segmentBoxT,
    segmentCircleT,
    segmentShapeT,
    type ColliderShape
} from '../shared/geometry.ts';
import { MAP_DATA, type Point2D } from '../shared/mapData.ts';
import {
    canonicalAngle,
    computeDashDirection,
    computeMoveSpeedPxPerSec,
    isSlowedAt,
    normalizeMove,
    stepStamina,
    turnTowards
} from '../shared/movement.ts';
import type { GameEvent, ImpactSurface, ObjectState, ObjectType, PlayerState, SelfState } from '../shared/protocol.ts';
import { mulberry32 } from '../shared/rng.ts';
import { START_WEAPON, WEAPON_IDS, WEAPONS, sampleSpreadRad, weaponSpecFor, type WeaponId } from '../shared/weapons.ts';

import {
    createBossAiState,
    isSegmentBlocked,
    retargetBossOnHit,
    stepBossAi,
    type BossAiState,
    type BossShotIntent,
    type BossTargetState
} from './bossAi.ts';
import {
    chooseBossSpawn,
    chooseCoopRespawnSafeNear,
    chooseSpawn,
    chooseHordeClusterPoints,
    chooseZombieSpawns,
    defaultRespawnMs,
    generateMap,
    isSpawnUnseenByPlayers,
    type PhysicalObjectType,
    type SpawnTemplate,
    type ZombieSpawnPlayer
} from './mapGen.ts';
import { createZombieAiState, stepZombieAi, type ZombieAiState, type ZombieGunshotSound } from './zombieAi.ts';
import {
    advanceZombieBossStridePhase,
    createZombieBossAiState,
    recordZombieBossBigHit,
    stepZombieBossAi,
    zombieBossStage,
    type ZombieBossAiState
} from './zombieBossAi.ts';

const EPS_MS = 1e-4;

export interface ServerInput {
    seq: number;
    moveX: number;
    moveY: number;
    aimAngle: number;
    running: boolean;
    trigger: boolean;
    dash: boolean;
    viewRadius?: number;
    viewHalfWidth?: number;
    viewHalfHeight?: number;
}

export interface ServerPlayer {
    id: string;
    body: Matter.Body;
    hp: number;
    stamina: number;
    isDead: boolean;
    connected: boolean;
    inWorld: boolean;
    input: ServerInput;
    viewRadius: number;
    viewHalfWidth: number | null;
    viewHalfHeight: number | null;
    // Только серверная память (не сериализуется): клиент уже прислал конечный input.viewRadius и начало ожидания по nowMs шага.
    hasViewRadiusInput: boolean;
    viewRadiusWaitStartMs: number | null;
    lastInputSeq: number;
    // Пакет ввода с dash:true, ожидающий потребления тиком (фиксирует направление/seq рывка, а не позднейший input).
    dashQueued: ServerInput | null;
    // seq последнего ввода, обработанного завершённым тиком симуляции (эхо ackInputSeq в снимках, без опережения тика).
    tickAckInputSeq: number;
    // seq input последнего принятого сервером рывка (для self.dash во время кулдауна).
    lastDashSeq: number;
    dashUntilMs: number;
    // Рывок начат вне огня: до dashUntilMs герой не получает урон от огня (только сервер, не сериализуется).
    dashFireImmuneUntilMs: number;
    dashReadyAtMs: number;
    dashDir: { x: number; y: number };
    knockback: { x: number; y: number };
    // Серверное окно (nowMs) после отброса/клампа у thinWall: корпус босса не должен продавить игрока в паузе между импульсами.
    thinWallGuardUntilMs: number;
    selectedWeapon: WeaponId;
    ammoByWeapon: Record<WeaponId, number>;
    reloadUntilMs: number;
    reloadForWeapon: WeaponId | null;
    nextFireAtMs: number;
    // Время последнего выстрела любого режима (серверное, не сериализуется): защищает infiniteAmmo от переключения тик-в-тик.
    lastShotAtMs: number;
    // До какого момента действует чит-кулдаун после отмены релоада/долива магазина infiniteAmmo (вне чита -Infinity, не сериализуется).
    cheatFireLockUntilMs: number;
    switchUntilMs: number;
    respawnAtMs: number;
    lastDamageAtMs: number;
    nextRegenAtMs: number;
    // Последний тик урона от огненной лужи (по nowMs шага): не чаще FIRE_DAMAGE_INTERVAL_MS и только на сервере.
    fireDamageAtMs: number;
    teleportSeq: number;
    corpseRotation: number;
    wantReload: boolean;
    wantRespawn: boolean;
    wantWeapon: WeaponId | null;
    grenadeAmmo: number;
    grenadeCharging: boolean;
    grenadeChargeStartMs: number;
    grenadeReadyAtMs: number;
    wantGrenadeStart: boolean;
    wantGrenadeEnd: boolean;
    upgradedByWeapon: Record<WeaponId, boolean>;
    triggerPressSeq: number;
    consumedTriggerPressSeq: number;
    benchedWeapons: Set<WeaponId>;
    wantInteract: boolean;
    // Только сервер (не сериализуется в self/PlayerState): читы этой сессии и очередь команд cheat до ближайшего тика.
    cheats: CheatFlags;
    pendingCheats: Array<{ cheat: CheatId; enabled: boolean }>;
    // Только сервер (не сериализуется): группа локального коопа из валидного hello — для безопасного респавна рядом с напарниками.
    coopGroup?: string;
}

export interface ServerGrenade {
    id: string;
    ownerId: string;
    x: number;
    y: number;
    prevX: number;
    prevY: number;
    vx: number;
    vy: number;
    rotation: number;
    decel: number;
    bornAtMs: number;
    stopAtMs: number;
    explodeAtMs: number;
    ignoreIds?: Set<string>;
}

export interface WorldObject {
    id: string;
    type: PhysicalObjectType;
    body: Matter.Body;
    health: number;
    template: SpawnTemplate;
    inWorld: boolean;
    bench?: { weaponId: WeaponId; readyAtMs: number; upgraded: boolean; depositorId: string | null };
    lastInteractTick?: number;
    // Накопленное время непрерывного пребывания бочки в огне (мс); вне огня сбрасывается в 0, не сериализуется.
    fireBurnMs: number;
    // Момент готовности ящика гранат (общий кулдаун на мир); 0 — готов, сериализуется только как supply на кулдауне.
    grenadeBoxReadyAtMs: number;
}

export interface ServerProjectile {
    id: string;
    ownerId: string;
    weaponId: WeaponId;
    x: number;
    y: number;
    dirX: number;
    dirY: number;
    speedPxPerSec: number;
    damage: number;
    piercing: boolean;
    ttlSec: number;
    hitIds: Set<string>;
    ignoreIds?: Set<string>;
    upgraded?: boolean;
    ricochetsLeft?: number;
    pierceBodiesLeft?: number;
}

export interface TimedCircleEffect {
    id: string;
    x: number;
    y: number;
    radius: number;
    expiresAtMs: number;
}

export interface ServerBoss {
    id: string;
    body: Matter.Body;
    hp: number;
    inWorld: boolean;
    everSpawned: boolean;
    lifeSeq: number;
    teleportSeq: number;
    respawnAtMs: number;
    /** > 0 только пока горит мёртвое тело зомби-босса до взрыва; иначе 0. */
    zbDeathExplodeAtMs: number;
    knockback: Point2D;
    kind: 'robot' | 'zombie'; // активный вид при inWorld и у горящего зомби-босса ('zombie' до взрыва); после взрыва — вид следующего спавна
    ai: BossAiState;
    zbAi: ZombieBossAiState;
}

export interface ServerZombie {
    id: string;
    slot: number;
    body: Matter.Body;
    hp: number;
    inWorld: boolean;
    lifeSeq: number;
    teleportSeq: number;
    corpseUntilMs: number;
    nextAttackAtMs: number;
    biteAtMs: number;
    biteTargetId: string | null;
    knockback: Point2D;
    lastAggroEventAtMs: number;
    speedMult: number;
    ai: ZombieAiState;
}

interface HitCandidate {
    targetId: string;
    t: number;
    kind:
        | 'box'
        | 'bunker'
        | 'barrel'
        | 'oilTank'
        | 'thinWall'
        | 'player'
        | 'border'
        | 'grenade'
        | 'boss'
        | 'weaponBench'
        | 'zombie'
        | 'grenadeBox';
    object?: WorldObject;
    player?: ServerPlayer;
    boss?: ServerBoss;
    zombie?: ServerZombie;
    shape?: ColliderShape;
}

function r1(value: number): number {
    return Math.round(value * 10) / 10;
}

function r3Angle(a: number): number {
    return Math.round(canonicalAngle(a) * 1000) / 1000 || 0;
}

export interface WorldOptions {
    seed?: number;
    mapSeed?: number;
    worldSize?: number;
    bossCount?: 0 | 1;
    zombieCount?: number;
    autoScaleZombies?: boolean;
    zombieCorpseMs?: number;
}

export class World {
    readonly engine: Matter.Engine;
    readonly worldSize: number;
    private readonly zombieCorpseMs: number;
    rng: () => number;
    tick = 0;
    lastNowMs = 0;
    players = new Map<string, ServerPlayer>();
    boss: ServerBoss | null = null;
    readonly zombies: ServerZombie[] = [];
    readonly worldObjects = new Map<string, WorldObject>();
    readonly spawnTemplates: SpawnTemplate[] = [];
    readonly respawning = new Map<string, { template: SpawnTemplate; respawnAtMs: number }>();
    readonly puddles = new Map<string, TimedCircleEffect>();
    readonly scorches = new Map<string, TimedCircleEffect>();
    readonly fires = new Map<string, TimedCircleEffect>();
    readonly projectiles = new Map<string, ServerProjectile>();
    readonly grenades = new Map<string, ServerGrenade>();
    nextObjectSeq = 0;
    nextProjectileSeq = 0;
    nextGrenadeSeq = 0;
    private fireSeq = 0;
    shotsFired = 0;
    private events: GameEvent[] = [];
    private readonly playerGunshots: ZombieGunshotSound[] = [];
    private impactEventsThisTick = 0;
    private readonly explosionQueue: { barrelId: string; explodeAtMs: number }[] = [];
    private readonly scheduledExplosionIds = new Set<string>();
    private readonly grenadeExplosionQueue: { id: string; explodeAtMs: number }[] = [];
    private readonly scheduledGrenadeIds = new Set<string>();
    private readonly ruptureQueue = new Set<string>();
    private readonly staticBorderShapes: ColliderShape[];
    private zombiesRespawnAtMs = 0;
    private zombiesEverSpawned = false;
    private readonly baseZombieCount: number;
    private readonly autoScaleZombies: boolean;
    private nextZombieSlot = 0;
    hordeStartMs = 0;
    hordeSpawnEndMs = 0;
    hordeEndMs = 0;
    private hordeNextSpawnAtMs = 0;
    private hordeActive = false;
    private enemyHpScale = enemyHpMultiplierForPlayers(0);

    constructor(options: WorldOptions = {}) {
        this.engine = Matter.Engine.create({
            gravity: { x: 0, y: 0, scale: 0 },
            positionIterations: 8,
            velocityIterations: 6
        });
        this.worldSize = options.worldSize ?? WORLD_SIZE;
        const rawCorpseMs = options.zombieCorpseMs ?? ZOMBIE_CORPSE_SNAPSHOT_MS;
        this.zombieCorpseMs =
            Number.isFinite(rawCorpseMs) && rawCorpseMs >= 0 ? rawCorpseMs : ZOMBIE_CORPSE_SNAPSHOT_MS;
        this.rng = mulberry32(options.seed ?? 12345);
        this.staticBorderShapes = borderWallShapes(this.worldSize);
        this.loadInitialMap(options.mapSeed ?? 42);
        if ((options.bossCount ?? 0) > 0) this.boss = this.createBossRecord();
        const requestedZombies = options.zombieCount ?? 0;
        const zombieCount = Number.isFinite(requestedZombies)
            ? Math.max(0, Math.min(ZOMBIE_MAX_GROUP_SIZE, Math.floor(requestedZombies)))
            : 0;
        this.baseZombieCount = zombieCount;
        this.autoScaleZombies = options.autoScaleZombies === true;
        this.nextZombieSlot = zombieCount;
        for (let slot = 0; slot < zombieCount; slot++) this.zombies.push(this.createZombieRecord(slot));
    }

    isHordeActive(nowMs: number = this.lastNowMs): boolean {
        return this.hordeEndMs > 0 && nowMs < this.hordeEndMs;
    }

    get activeObjects(): Map<string, WorldObject> {
        return this.worldObjects;
    }

    get objects(): Map<string, WorldObject> {
        return this.worldObjects;
    }

    private loadInitialMap(mapSeed: number): void {
        const generated = generateMap(mapSeed, this.worldSize);
        this.nextObjectSeq = generated.nextObjectSeq;
        for (const template of generated.templates) {
            this.spawnTemplates.push(template);
            this.createObjectBody(template);
        }
    }

    drainEvents(): GameEvent[] {
        const out = this.events;
        this.events = [];
        return out;
    }

    private createObjectBody(template: SpawnTemplate): WorldObject {
        const common: Matter.IChamferableBodyDefinition = { angle: template.angle };
        let body: Matter.Body;
        let health: number;
        if (template.type === 'box') {
            body = Matter.Bodies.rectangle(template.x, template.y, BOX_SIZE, BOX_SIZE, {
                ...common,
                mass: BOX_MASS,
                frictionAir: 0.1,
                friction: 0.05,
                restitution: 0.1,
                label: template.id
            });
            health = BOX_HP;
        } else if (template.type === 'barrel') {
            body = Matter.Bodies.circle(template.x, template.y, BARREL_RADIUS, {
                ...common,
                mass: BARREL_MASS,
                frictionAir: 0.1,
                friction: 0.05,
                restitution: 0.2,
                label: template.id
            });
            health = BARREL_HP;
        } else if (template.type === 'oilTank') {
            body = Matter.Bodies.circle(template.x, template.y, OIL_TANK_RADIUS, {
                ...common,
                mass: OIL_TANK_MASS,
                frictionAir: 0.1,
                friction: 0.05,
                label: template.id
            });
            health = OIL_TANK_HP;
        } else if (template.type === 'bunker') {
            body = Matter.Bodies.rectangle(template.x, template.y, BUNKER_SIZE, BUNKER_SIZE, {
                ...common,
                isStatic: true,
                friction: 0.5,
                label: template.id
            });
            health = Infinity;
        } else if (template.type === 'weaponBench') {
            body = Matter.Bodies.rectangle(template.x, template.y, WEAPON_BENCH_WIDTH, WEAPON_BENCH_HEIGHT, {
                ...common,
                isStatic: true,
                friction: 0.5,
                label: template.id
            });
            health = Infinity;
        } else if (template.type === 'grenadeBox') {
            body = Matter.Bodies.rectangle(template.x, template.y, GRENADE_BOX_WIDTH, GRENADE_BOX_HEIGHT, {
                ...common,
                isStatic: true,
                friction: 0.5,
                label: template.id
            });
            health = Infinity;
        } else {
            body = Matter.Bodies.rectangle(template.x, template.y, THIN_WALL_SEGMENT_SIZE, THIN_WALL_SEGMENT_SIZE, {
                ...common,
                isStatic: true,
                friction: 0.5,
                label: template.id
            });
            health = THIN_WALL_HP;
        }
        Matter.Composite.add(this.engine.world, body);
        const record: WorldObject = {
            id: template.id,
            type: template.type,
            body,
            health,
            template: { ...template },
            inWorld: true,
            fireBurnMs: 0,
            grenadeBoxReadyAtMs: 0
        };
        this.worldObjects.set(record.id, record);
        return record;
    }

    spawnObject(
        type: PhysicalObjectType,
        x: number,
        y: number,
        angle = 0,
        segmentIndex: number | null = null,
        respawnMs = defaultRespawnMs(type)
    ): WorldObject {
        this.nextObjectSeq += 1;
        const template: SpawnTemplate = {
            id: `${type}-${this.nextObjectSeq}`,
            type,
            x,
            y,
            angle,
            segmentIndex,
            respawnMs
        };
        this.spawnTemplates.push(template);
        return this.createObjectBody(template);
    }

    spawnObjectFromTemplate(template: SpawnTemplate): WorldObject {
        if (!this.spawnTemplates.some((t) => t.id === template.id)) {
            this.spawnTemplates.push({ ...template });
        }
        this.respawning.delete(template.id);
        return this.createObjectBody(template);
    }

    removeWorldObjectNow(objOrId: WorldObject | string): void {
        const obj = typeof objOrId === 'string' ? this.worldObjects.get(objOrId) : objOrId;
        if (!obj) return;
        if (obj.inWorld) {
            Matter.Composite.remove(this.engine.world, obj.body);
            obj.inWorld = false;
        }
        this.worldObjects.delete(obj.id);
    }

    private destroyObjectWithRespawn(obj: WorldObject, nowMs: number): void {
        this.removeWorldObjectNow(obj);
        if (obj.template.respawnMs > 0) {
            this.respawning.set(obj.template.id, {
                template: obj.template,
                respawnAtMs: nowMs + obj.template.respawnMs
            });
        }
    }

    addPlayer(id: string, options: { x?: number; y?: number; connected?: boolean } = {}): ServerPlayer {
        const existing = this.players.get(id);
        if (existing) return existing;
        const spawn = this.pickSpawnPoint(null);
        const x = options.x ?? spawn.x;
        const y = options.y ?? spawn.y;
        const body = Matter.Bodies.circle(x, y, PLAYER_RADIUS, {
            mass: PLAYER_MASS,
            frictionAir: 0,
            friction: 0,
            frictionStatic: 0,
            restitution: 0,
            inertia: Number.POSITIVE_INFINITY,
            label: `player:${id}`
        });
        Matter.Composite.add(this.engine.world, body);
        const player: ServerPlayer = {
            id,
            body,
            hp: 100,
            stamina: STAMINA_MAX,
            isDead: false,
            connected: options.connected ?? true,
            inWorld: true,
            input: { seq: 0, moveX: 0, moveY: 0, aimAngle: 0, running: false, trigger: false, dash: false },
            viewRadius: DEFAULT_VIEW_RADIUS,
            viewHalfWidth: null,
            viewHalfHeight: null,
            hasViewRadiusInput: false,
            viewRadiusWaitStartMs: null,
            lastInputSeq: -1,
            dashQueued: null,
            tickAckInputSeq: -1,
            lastDashSeq: 0,
            dashUntilMs: 0,
            dashFireImmuneUntilMs: 0,
            dashReadyAtMs: 0,
            dashDir: { x: 1, y: 0 },
            knockback: { x: 0, y: 0 },
            thinWallGuardUntilMs: 0,
            selectedWeapon: START_WEAPON,
            ammoByWeapon: {
                rifle: WEAPONS.rifle.maxAmmo,
                assaultRifle: WEAPONS.assaultRifle.maxAmmo,
                shotgun: WEAPONS.shotgun.maxAmmo
            },
            reloadUntilMs: 0,
            reloadForWeapon: null,
            nextFireAtMs: 0,
            lastShotAtMs: -Infinity,
            cheatFireLockUntilMs: -Infinity,
            switchUntilMs: 0,
            respawnAtMs: 0,
            lastDamageAtMs: -Infinity,
            nextRegenAtMs: Number.POSITIVE_INFINITY,
            fireDamageAtMs: -1e9,
            teleportSeq: 0,
            corpseRotation: 0,
            wantReload: false,
            wantRespawn: false,
            wantWeapon: null,
            grenadeAmmo: GRENADE_AMMO_COUNT,
            grenadeCharging: false,
            grenadeChargeStartMs: 0,
            grenadeReadyAtMs: 0,
            wantGrenadeStart: false,
            wantGrenadeEnd: false,
            upgradedByWeapon: { rifle: false, assaultRifle: false, shotgun: false },
            triggerPressSeq: 0,
            consumedTriggerPressSeq: 0,
            benchedWeapons: new Set(),
            wantInteract: false,
            cheats: createDefaultCheatFlags(),
            pendingCheats: []
        };
        this.players.set(id, player);
        if (options.connected === false) this.setConnected(player, false);
        this.syncEnemyHpScale();
        return player;
    }

    private pickSpawnPoint(self: ServerPlayer | null): Point2D {
        const enemyPositions: Point2D[] = [];
        for (const other of this.players.values()) {
            if (other !== self && other.connected && !other.isDead && other.inWorld) {
                enemyPositions.push({ x: other.body.position.x, y: other.body.position.y });
            }
        }
        if (this.boss && this.boss.inWorld) {
            enemyPositions.push({ x: this.boss.body.position.x, y: this.boss.body.position.y });
        }
        for (const z of this.zombies) {
            if (z.inWorld) enemyPositions.push({ x: z.body.position.x, y: z.body.position.y });
        }
        return chooseSpawn(
            this.spawnSpots(),
            enemyPositions,
            this.physicalColliderShapes(),
            this.worldSize,
            this.rng,
            this.collectSpawnViewers(self ?? undefined)
        );
    }

    // Для члена кооп-группы (<= COOP_GROUP_MAX_MEMBERS сессий, есть живой напарник группы) — безопасное место рядом с напарниками
    // (не в толпе зомби и не на линии огня). Если живых напарников нет, группа переполнена или безопасного места рядом нет — null (обычный спавн).
    private pickCoopRespawnPoint(player: ServerPlayer): Point2D | null {
        const group = player.coopGroup;
        if (!group) return null;
        const centers: Point2D[] = [];
        const avoidPoints: Point2D[] = [];
        const shooters: { x: number; y: number; angle: number }[] = [];
        let groupMembers = 0;
        for (const p of this.players.values()) {
            if (p.coopGroup === group) groupMembers += 1;
            if (!p.connected || p.isDead || !p.inWorld) continue;
            const pos = { x: p.body.position.x, y: p.body.position.y };
            avoidPoints.push(pos);
            if (p === player) continue;
            if (p.coopGroup === group) centers.push(pos);
            else shooters.push({ x: pos.x, y: pos.y, angle: p.input.aimAngle });
        }
        if (centers.length === 0 || groupMembers > COOP_GROUP_MAX_MEMBERS) return null;
        const zombies: Point2D[] = [];
        for (const z of this.zombies) {
            if (z.inWorld) zombies.push({ x: z.body.position.x, y: z.body.position.y });
        }
        const boss =
            this.boss && this.boss.inWorld ? { x: this.boss.body.position.x, y: this.boss.body.position.y } : null;
        return chooseCoopRespawnSafeNear(
            centers,
            avoidPoints,
            this.physicalColliderShapes(),
            { zombies, boss, shooters },
            this.worldSize,
            this.rng
        );
    }

    // Подключённые клиенты, чьи экраны могут видеть точку появления (офлайн не смотрят). Для персонажей — только живые inWorld,
    // для объектов мира (includeDead=true) и мёртвые: их камера ещё ~2 с до респавна стоит над местом гибели.
    private collectSpawnViewers(exclude?: ServerPlayer, includeDead = false): ZombieSpawnPlayer[] {
        const viewers: ZombieSpawnPlayer[] = [];
        for (const p of this.players.values()) {
            if (p === exclude || !p.connected) continue;
            if (!includeDead && (p.isDead || !p.inWorld)) continue;
            viewers.push({
                x: p.body.position.x,
                y: p.body.position.y,
                viewRadius: p.viewRadius,
                viewHalfWidth: p.viewHalfWidth,
                viewHalfHeight: p.viewHalfHeight
            });
        }
        return viewers;
    }

    spawnSpots(): readonly Point2D[] {
        return MAP_DATA.spawns;
    }

    setConnected(player: ServerPlayer, connected: boolean): void {
        const wasConnected = player.connected;
        // Смена сокета/сессии сбрасывает читы и неисполненную очередь читов (клиент тоже сбрасывает их по welcome).
        player.cheats = createDefaultCheatFlags();
        player.pendingCheats.length = 0;
        player.dashQueued = null;
        player.tickAckInputSeq = -1;
        player.lastShotAtMs = -Infinity;
        player.cheatFireLockUntilMs = -Infinity;
        // При офлайне и новом подключении (reconnect с возможно другим окном) ждём свежий viewRadius клиента заново.
        if (!connected || !wasConnected) {
            player.hasViewRadiusInput = false;
            player.viewRadiusWaitStartMs = null;
        }
        if (connected) {
            // После офлайна не догоняем пропущенные интервалы: ждём полную задержку от последнего тика симуляции.
            if (!player.connected && Number.isFinite(player.nextRegenAtMs)) {
                player.nextRegenAtMs = Math.max(player.nextRegenAtMs, this.lastNowMs + HEALTH_REGEN_DELAY_MS);
            }
            player.connected = true;
            player.lastInputSeq = -1;
            if (!player.isDead && !player.inWorld) {
                Matter.Composite.add(this.engine.world, player.body);
                player.inWorld = true;
                Body_setZeroVelocity(player.body);
            }
        } else {
            player.connected = false;
            player.wantReload = false;
            player.wantRespawn = false;
            player.wantWeapon = null;
            player.wantInteract = false;
            player.grenadeCharging = false;
            player.wantGrenadeStart = false;
            player.wantGrenadeEnd = false;
            player.input.moveX = 0;
            player.input.moveY = 0;
            player.input.running = false;
            player.input.trigger = false;
            player.consumedTriggerPressSeq = player.triggerPressSeq;
            player.knockback = { x: 0, y: 0 };
            player.thinWallGuardUntilMs = 0;
            player.dashUntilMs = 0;
            player.dashFireImmuneUntilMs = 0;
            Body_setZeroVelocity(player.body);
            if (player.inWorld) {
                Matter.Composite.remove(this.engine.world, player.body);
                player.inWorld = false;
            }
        }
        this.syncEnemyHpScale();
    }

    removePlayer(playerOrId: ServerPlayer | string): void {
        const player = typeof playerOrId === 'string' ? this.players.get(playerOrId) : playerOrId;
        if (!player) return;
        if (player.inWorld) {
            Matter.Composite.remove(this.engine.world, player.body);
            player.inWorld = false;
        }
        this.players.delete(player.id);
        this.syncEnemyHpScale();
    }

    applyInput(player: ServerPlayer, input: ServerInput & { viewRadius?: number }): void {
        if (!player.connected) return;
        if (!Number.isFinite(input.seq) || input.seq <= player.lastInputSeq) return;
        player.lastInputSeq = input.seq;
        if (input.trigger && !player.input.trigger) {
            player.triggerPressSeq += 1;
        }
        const move = normalizeMove(input.moveX, input.moveY);
        player.input = {
            seq: input.seq,
            moveX: move.x,
            moveY: move.y,
            aimAngle: canonicalAngle(input.aimAngle),
            running: Boolean(input.running),
            trigger: Boolean(input.trigger),
            dash: Boolean(input.dash)
        };
        if (input.dash && player.dashQueued === null) player.dashQueued = { ...player.input };
        if (input.viewRadius !== undefined && Number.isFinite(input.viewRadius)) {
            player.viewRadius = clampViewRadius(input.viewRadius);
        }
        if (typeof input.viewRadius === 'number' && Number.isFinite(input.viewRadius)) {
            player.hasViewRadiusInput = true;
        }
        // Полуразмеры worldView клиента — только в паре и валидные; вписываем прямоугольник в круг viewRadius,
        // иначе null = консервативный режим (экраном считается весь круг viewRadius). В снимки не сериализуются.
        const hwIn = input.viewHalfWidth;
        const hhIn = input.viewHalfHeight;
        if (
            typeof hwIn === 'number' &&
            typeof hhIn === 'number' &&
            Number.isFinite(hwIn) &&
            Number.isFinite(hhIn) &&
            hwIn > 0 &&
            hhIn > 0
        ) {
            let hw = Math.min(hwIn, player.viewRadius);
            let hh = Math.min(hhIn, player.viewRadius);
            const diag = Math.hypot(hw, hh);
            if (diag > player.viewRadius) {
                const k = player.viewRadius / diag;
                hw *= k;
                hh *= k;
            }
            player.viewHalfWidth = hw;
            player.viewHalfHeight = hh;
        } else {
            player.viewHalfWidth = null;
            player.viewHalfHeight = null;
        }
    }

    queueReload(player: ServerPlayer): void {
        if (player.connected && !player.isDead) player.wantReload = true;
    }

    queueInteract(player: ServerPlayer): void {
        if (player.connected && !player.isDead) player.wantInteract = true;
    }

    queueSwitchWeapon(player: ServerPlayer, weaponId: WeaponId): void {
        if (player.connected && !player.isDead) player.wantWeapon = weaponId;
    }

    queueRespawn(player: ServerPlayer): void {
        if (player.connected) player.wantRespawn = true;
    }

    queueGrenadeStart(player: ServerPlayer): void {
        if (player.connected && !player.isDead) player.wantGrenadeStart = true;
    }

    queueGrenadeEnd(player: ServerPlayer): void {
        if (player.connected) player.wantGrenadeEnd = true;
    }

    // Читы доступны и мёртвому, но подключённому игроку (включить заранее до респавна). Массив не теряет пачку команд за 1 тик.
    queueCheat(player: ServerPlayer, cheat: CheatId, enabled: boolean): void {
        if (player.connected && isCheatId(cheat) && typeof enabled === 'boolean') {
            player.pendingCheats.push({ cheat, enabled });
        }
    }

    damagePlayer(player: ServerPlayer, damage: number, nowMs: number = this.lastNowMs): void {
        if (!player.connected || player.isDead || !player.inWorld || damage <= 0 || player.cheats.invincible) return;
        player.hp = Math.max(0, player.hp - damage);
        player.lastDamageAtMs = nowMs;
        player.nextRegenAtMs = nowMs + HEALTH_REGEN_DELAY_MS;
        this.events.push({
            type: 'playerDamaged',
            id: player.id,
            damage,
            x: r1(player.body.position.x),
            y: r1(player.body.position.y)
        });
        if (player.hp <= 0) {
            this.killPlayer(player, nowMs);
        }
    }

    killPlayer(player: ServerPlayer, nowMs: number = this.lastNowMs): void {
        if (player.isDead) return;
        player.hp = 0;
        player.isDead = true;
        player.respawnAtMs = nowMs + RESPAWN_DELAY_MS;
        player.nextRegenAtMs = Number.POSITIVE_INFINITY;
        player.corpseRotation = player.body.angle;
        player.knockback = { x: 0, y: 0 };
        player.thinWallGuardUntilMs = 0;
        player.dashUntilMs = 0;
        player.dashFireImmuneUntilMs = 0;
        player.dashQueued = null;
        player.reloadUntilMs = 0;
        player.reloadForWeapon = null;
        player.wantReload = false;
        player.wantWeapon = null;
        player.wantInteract = false;
        player.grenadeCharging = false;
        player.wantGrenadeStart = false;
        player.wantGrenadeEnd = false;
        player.input.moveX = 0;
        player.input.moveY = 0;
        player.input.running = false;
        player.input.trigger = false;
        player.consumedTriggerPressSeq = player.triggerPressSeq;
        Body_setZeroVelocity(player.body);
        if (player.inWorld) {
            Matter.Composite.remove(this.engine.world, player.body);
            player.inWorld = false;
        }
    }

    damageBoss(
        damage: number,
        nowMs: number = this.lastNowMs,
        hitDir?: Point2D,
        hitKind: 'projectile' | 'blast' = 'projectile'
    ): void {
        const boss = this.boss;
        if (!boss || !boss.inWorld || boss.hp <= 0 || damage <= 0) return;
        boss.hp = Math.max(0, boss.hp - damage);
        if (boss.kind === 'zombie') recordZombieBossBigHit(boss.zbAi, damage, nowMs, hitDir, hitKind);
        if (boss.hp <= 0) this.killBoss(nowMs);
    }

    private connectedHumanCount(): number {
        let count = 0;
        for (const p of this.players.values()) {
            if (p.connected) count += 1;
        }
        return count;
    }

    private currentBossMaxHp(): number {
        const base = this.boss?.kind === 'zombie' ? ZOMBIE_BOSS_MAX_HP : BOSS_MAX_HP;
        return base * this.enemyHpScale;
    }

    private currentZombieMaxHp(): number {
        return ZOMBIE_MAX_HP * this.enemyHpScale;
    }

    // Меняет только шкалу HP врагов (босса и зомби) пропорционально текущему HP: нормализованный hp в снимке не прыгает.
    private syncEnemyHpScale(): void {
        const next = enemyHpMultiplierForPlayers(this.connectedHumanCount());
        if (next === this.enemyHpScale) return;
        const prev = this.enemyHpScale;
        this.enemyHpScale = next;
        const rescale = (hp: number, nextMax: number): number =>
            Math.min(nextMax, Math.max(0, Math.round((hp / prev) * next * 1e6) / 1e6));
        if (this.boss && this.boss.inWorld) this.boss.hp = rescale(this.boss.hp, this.currentBossMaxHp());
        for (const z of this.zombies) {
            if (z.inWorld && z.hp > 0) z.hp = rescale(z.hp, this.currentZombieMaxHp());
        }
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

    private collectBossTargets(): BossTargetState[] {
        const targets: BossTargetState[] = [];
        for (const p of this.players.values()) {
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
        for (const z of this.zombies) {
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
        const obstacles = this.physicalColliderShapes();
        const players = this.collectBossTargets().map((t) => ({ x: t.x, y: t.y }));
        const point = chooseBossSpawn(
            this.spawnSpots(),
            players,
            obstacles,
            this.worldSize,
            this.rng,
            BOSS_RESPAWN_MIN_DIST,
            this.collectSpawnViewers()
        );
        const safe = resolveCircle(point.x, point.y, BOSS_RADIUS, [], this.worldSize);
        Matter.Body.setPosition(boss.body, { x: safe.x, y: safe.y });
        Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });
        boss.body.force.x = 0;
        boss.body.force.y = 0;
        Matter.Body.setAngle(boss.body, 0);
        Matter.Composite.add(this.engine.world, boss.body);
        boss.inWorld = true;
        boss.everSpawned = true;
        this.syncEnemyHpScale();
        boss.hp = this.currentBossMaxHp();
        boss.knockback = { x: 0, y: 0 };
        boss.teleportSeq += 1;
        boss.respawnAtMs = 0;
        boss.zbDeathExplodeAtMs = 0;
        boss.ai = createBossAiState(nowMs);
        boss.zbAi = createZombieBossAiState(nowMs, safe.x, safe.y);
    }

    private stepBoss(dtSeconds: number, nowMs: number): void {
        const boss = this.boss;
        if (!boss) return;
        if (boss.zbDeathExplodeAtMs > 0 && nowMs + EPS_MS >= boss.zbDeathExplodeAtMs) {
            this.explodeZombieBossCorpse();
        }
        if (!boss.inWorld) {
            // Жёсткий предохранитель: до окончания саундтрека орды босс не возрождается ни при каких boss.respawnAtMs.
            if (this.hordeEndMs > 0 && nowMs < this.hordeEndMs) return;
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
            worldSize: this.worldSize,
            obstacles: this.physicalColliderShapes(),
            targets: this.collectBossTargets(),
            zombies: this.collectBossZombieTargets(),
            rng: this.rng
        });
        Matter.Body.setVelocity(boss.body, {
            x: (decision.vx + boss.knockback.x) / TICK_HZ,
            y: (decision.vy + boss.knockback.y) / TICK_HZ
        });
        Matter.Body.setAngle(boss.body, decision.rotation);
        if (decision.shot) this.fireBossProjectile(decision.shot);
    }

    private fireBossProjectile(shot: BossShotIntent): void {
        this.nextProjectileSeq += 1;
        const id = `s${this.nextProjectileSeq}`;
        this.projectiles.set(id, {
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
        this.shotsFired += 1;
        this.events.push({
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
        Matter.Composite.remove(this.engine.world, boss.body);

        if (boss.kind === 'zombie') {
            // Смерть зомби-босса: тело горит ZB_DEATH_BURN_MS (isDead: true в снимках), затем 1 кровавый взрыв без AoE/копоти/орды;
            // робот возрождается через BOSS_RESPAWN_MS после этого взрыва.
            boss.zbDeathExplodeAtMs = nowMs + ZB_DEATH_BURN_MS;
            boss.respawnAtMs = boss.zbDeathExplodeAtMs + BOSS_RESPAWN_MS;
            boss.zbAi = createZombieBossAiState(nowMs, center.x, center.y);
            return;
        }

        const scorchId = `scorch-boss-${boss.lifeSeq}`;
        this.scorches.set(scorchId, {
            id: scorchId,
            x: center.x,
            y: center.y,
            radius: SCORCH_RADIUS,
            expiresAtMs: nowMs + SCORCH_TTL_MS
        });
        this.events.push({
            type: 'explosion',
            id: BOSS_ID,
            kind: 'barrel',
            x: r1(center.x),
            y: r1(center.y),
            radius: EXPLOSION_VISUAL_RADIUS
        });
        this.applyBlast(center, BOSS_ID, nowMs);

        // После взрыва босса начинается фаза орды: спавн первые 156 с (2.6 мин), саундтрек/блок респавна босса 181.2 с.
        this.hordeStartMs = nowMs;
        this.hordeSpawnEndMs = nowMs + HORDE_SPAWN_DURATION_MS;
        this.hordeEndMs = nowMs + HORDE_DURATION_MS;
        this.hordeNextSpawnAtMs = nowMs; // первый кластер — сразу на первом шаге фазы
        this.hordeActive = true;
        boss.respawnAtMs = this.hordeEndMs;
        boss.kind = 'zombie'; // следующий босс после орды — зомби-босс
        boss.zbAi = createZombieBossAiState(nowMs, center.x, center.y);
    }

    // Завершение разгорания мёртвого зомби-босса: ровно 1 кровавый взрыв с углом корпуса, без AoE и смены respawnAtMs.
    // Не усекаем this.events (как и у робота): проводной потолок 256 держит RecipientDelta (slice(-256) оставляет свежие в конце).
    private explodeZombieBossCorpse(): void {
        const boss = this.boss;
        if (!boss || boss.zbDeathExplodeAtMs <= 0) return;
        boss.zbDeathExplodeAtMs = 0;
        boss.kind = 'robot';
        const pos = boss.body.position;
        const a = Math.atan2(Math.sin(boss.body.angle), Math.cos(boss.body.angle));
        this.events.push({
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
        const allShapes = this.physicalColliderShapes();
        // Бочки barrel исключены из препятствий навигации/LOS во всех стадиях (зомби-босс идёт сквозь них и расталкивает);
        // ящики box исключаются в стадиях >= 2. bunker, thinWall, weaponBench, oilTank и прочие остаются препятствиями.
        const excludedIds = new Set<string>();
        for (const obj of this.worldObjects.values()) {
            if (obj.type === 'barrel' || (stage >= 2 && obj.type === 'box')) excludedIds.add(obj.id);
        }
        const obstacles = excludedIds.size === 0 ? allShapes : allShapes.filter((s) => !excludedIds.has(s.id));
        const grenades: Point2D[] = [];
        if (stage >= 3) {
            for (const g of this.grenades.values()) {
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
            worldSize: this.worldSize,
            obstacles,
            targets: this.collectBossTargets(),
            grenades,
            movedSinceLastStepPx,
            rng: this.rng
        });

        if (decision.windupAngle !== null && this.events.length < MAX_EVENTS_PER_SNAPSHOT) {
            this.events.push({
                type: 'zombieAttack',
                id: BOSS_ID,
                x: r1(pos.x),
                y: r1(pos.y),
                angle: Math.round(decision.windupAngle * 1000) / 1000,
                ...(decision.windupAttackKind !== null ? { attackKind: decision.windupAttackKind } : {})
            });
        }

        // Бык сносит thinWall и взрывает barrel в капсуле движения тика ДО Engine.update (иначе их тела тормозят рывок).
        if (ai.mode === 'bullCharge') {
            const endX = pos.x + decision.vx * dtSeconds;
            const endY = pos.y + decision.vy * dtSeconds;
            const moveDx = endX - pos.x;
            const moveDy = endY - pos.y;
            for (const obj of Array.from(this.worldObjects.values())) {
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
                    this.destroyObjectWithRespawn(obj, nowMs);
                    this.pushImpactEvent(obj.id, ox, oy, 'wood');
                } else {
                    this.scheduledExplosionIds.delete(obj.id);
                    this.explodeBarrel(obj, nowMs);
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

    // Попадания выпада/быка по фактическим позициям после Engine.update, разброс ящиков и огненный след рывка быка.
    private stepZombieBossPostStep(nowMs: number): void {
        const boss = this.boss;
        if (!boss || !boss.inWorld || boss.kind !== 'zombie') return;
        const ai = boss.zbAi;
        const pos = boss.body.position;
        // Фактический сдвиг корпуса за Engine.update этого тика (ai.zbLastX/Y поставлены до Engine.update).
        const dGroundPx = Math.hypot(pos.x - ai.zbLastX, pos.y - ai.zbLastY);
        // Фаза походки/суржа — только от реального пути в сурженых режимах, период режима, задавшего velocity ЭТОГО тика.
        advanceZombieBossStridePhase(ai, ai.mode, dGroundPx);

        const stage = zombieBossStage(boss.hp / this.currentBossMaxHp());
        if (stage >= 2) this.scatterZombieBossBoxes(pos.x, pos.y);
        this.pushZombieBossBarrels(pos.x, pos.y);

        // Укрытия для проверки попаданий — те же, что у melee зомби-босса: в стадиях >= 2 разбрасываемые box не блокируют.
        let hitObstacles: ColliderShape[] | null = null;
        const coverBlocks = (tx: number, ty: number): boolean => {
            if (!hitObstacles) {
                const allShapes = this.physicalColliderShapes();
                if (stage < 2) {
                    hitObstacles = allShapes;
                } else {
                    const boxIds = new Set<string>();
                    for (const obj of this.worldObjects.values()) {
                        if (obj.type === 'box') boxIds.add(obj.id);
                    }
                    hitObstacles = allShapes.filter((s) => !boxIds.has(s.id));
                }
            }
            return isSegmentBlocked(pos.x, pos.y, tx, ty, hitObstacles, 2);
        };

        // Широкий cleave melee в активном окне по фактической позиции после Engine.update: конус ±85° + ближний круг у корпуса.
        // Окно действует только в режиме chase: при уходе в dodge/замах другой атаки остаток окна урона не наносит.
        // Ящики box и бочки barrel не блокируют удар вблизи (бочку можно ударить сквозь/рядом, не «съедая» замах); стены/бункеры/периметр блокируют.
        if (ai.mode === 'chase' && nowMs + EPS_MS < ai.meleeSwingUntilMs) {
            const meleeIgnoreIds = new Set<string>();
            for (const obj of this.worldObjects.values()) {
                if (obj.type === 'box' || obj.type === 'barrel') meleeIgnoreIds.add(obj.id);
            }
            const meleeShapes = this.physicalColliderShapes().filter((s) => !meleeIgnoreIds.has(s.id));
            const cosR = Math.cos(boss.body.angle);
            const sinR = Math.sin(boss.body.angle);
            for (const p of this.players.values()) {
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

                this.damagePlayer(p, ZB_MELEE_DAMAGE, nowMs);
                if (!p.isDead) {
                    const ux = dist > 1e-6 ? dx / dist : cosR;
                    const uy = dist > 1e-6 ? dy / dist : sinR;
                    p.knockback.x += ux * ZB_MELEE_KNOCKBACK_SPEED;
                    p.knockback.y += uy * ZB_MELEE_KNOCKBACK_SPEED;
                }
                this.pushBossStrikeImpact(px, py);
                ai.meleeSwingHitIds.add(p.id);
            }
        }

        if (ai.mode === 'lunge') {
            for (const p of this.players.values()) {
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
                    this.damagePlayer(p, ZB_LUNGE_DAMAGE, nowMs);
                    p.knockback.x += ai.lungeDirX * ZB_LUNGE_KNOCKBACK_SPEED;
                    p.knockback.y += ai.lungeDirY * ZB_LUNGE_KNOCKBACK_SPEED;
                    this.pushBossStrikeImpact(px, py);
                    ai.lungeHitIds.add(p.id);
                }
            }
        }

        if (ai.mode !== 'bullCharge') return;
        for (const p of this.players.values()) {
            if (!p.connected || p.isDead || !p.inWorld || ai.bullHitIds.has(p.id)) continue;
            const px = p.body.position.x;
            const py = p.body.position.y;
            const dist = Math.hypot(px - pos.x, py - pos.y);
            if (dist > ZB_BULL_HIT_RANGE) continue;
            if (coverBlocks(px, py)) continue;
            this.damagePlayer(p, ZB_BULL_HIT_DAMAGE, nowMs);
            p.knockback.x += ai.bullDirX * ZB_BULL_KNOCKBACK_SPEED;
            p.knockback.y += ai.bullDirY * ZB_BULL_KNOCKBACK_SPEED;
            this.pushBossStrikeImpact(px, py);
            ai.bullHitIds.add(p.id);
        }

        ai.zbFireAccumPx += dGroundPx;
        while (ai.zbFireAccumPx >= ZB_FIRE_SPAWN_STEP_PX) {
            ai.zbFireAccumPx -= ZB_FIRE_SPAWN_STEP_PX;
            this.placeZombieBossFire(pos.x, pos.y, nowMs);
        }
    }

    private scatterZombieBossBoxes(bx: number, by: number): void {
        const boss = this.boss;
        if (!boss) return;
        const vx = boss.body.velocity.x * TICK_HZ;
        const vy = boss.body.velocity.y * TICK_HZ;
        const vLen = Math.hypot(vx, vy);
        const mvX = vLen > 1 ? vx / vLen : 0;
        const mvY = vLen > 1 ? vy / vLen : 0;
        const modeMult = boss.zbAi.mode === 'bullCharge' ? ZB_BULL_BOX_SCATTER_MULT : 1;

        for (const obj of this.worldObjects.values()) {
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

    // Расталкивает бочки строго радиально от центра корпуса до физического контакта с ногами/корпусом (во всех стадиях и режимах).
    private pushZombieBossBarrels(bx: number, by: number): void {
        for (const obj of this.worldObjects.values()) {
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

    private placeZombieBossFire(x: number, y: number, nowMs: number): void {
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

    private isInsideFireDamageZone(x: number, y: number, nowMs: number): boolean {
        for (const f of this.fires.values()) {
            if (nowMs + EPS_MS >= f.expiresAtMs) continue;
            if (Math.hypot(x - f.x, y - f.y) <= f.radius + PLAYER_RADIUS * FIRE_PLAYER_RADIUS_FACTOR) return true;
        }
        return false;
    }

    private stepFires(dtSeconds: number, nowMs: number): void {
        for (const [id, f] of this.fires) {
            if (nowMs + EPS_MS >= f.expiresAtMs) this.fires.delete(id);
        }
        // Инвариант потолка активных огней (FIFO по вставке Map): при переполнении старейшие уходят в removedObjects.
        while (this.fires.size > ZB_MAX_FIRE_PATCHES) {
            const oldestId = this.fires.keys().next().value;
            if (oldestId === undefined) break;
            this.fires.delete(oldestId);
        }

        const fires = [...this.fires.values()];
        if (fires.length > 0) {
            // Огонь бьёт только игроков (зомби и сам босс огнём не тратятся) и не чаще FIRE_DAMAGE_INTERVAL_MS на игрока:
            // стоя в нескольких пятнах сразу, герой получает не больше одного тика урона за интервал.
            for (const player of this.players.values()) {
                if (!player.connected || player.isDead || !player.inWorld) continue;
                // Рывок, начатый вне огня: на всём протяжении рывка урона от огня нет (таймер урона от огня не трогаем).
                if (nowMs + EPS_MS < player.dashFireImmuneUntilMs) continue;
                const px = player.body.position.x;
                const py = player.body.position.y;
                for (const f of fires) {
                    if (Math.hypot(px - f.x, py - f.y) > f.radius + PLAYER_RADIUS * FIRE_PLAYER_RADIUS_FACTOR) continue;
                    if (nowMs + EPS_MS - player.fireDamageAtMs >= FIRE_DAMAGE_INTERVAL_MS) {
                        this.damagePlayer(player, ZOMBIE_BOSS_FIRE_DAMAGE, nowMs);
                        player.fireDamageAtMs = nowMs;
                    }
                    break;
                }
            }
        }

        // Бочки поджигаются с задержкой горения (не мгновенно!): время вне огня сбрасывается, порог слегка разнесён по id.
        for (const obj of this.worldObjects.values()) {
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
        const boss = this.boss;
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
            if (dmg > 0) this.damageBoss(dmg, nowMs, { x: ux, y: uy }, 'blast');
        }
    }

    private buildBossState(boss: ServerBoss): PlayerState {
        const dying = boss.zbDeathExplodeAtMs > 0;
        return {
            id: BOSS_ID,
            x: r1(boss.body.position.x),
            y: r1(boss.body.position.y),
            vx: dying ? 0 : Math.round(boss.body.velocity.x * TICK_HZ),
            vy: dying ? 0 : Math.round(boss.body.velocity.y * TICK_HZ),
            rotation: Math.round(boss.body.angle * 1000) / 1000,
            hp: dying ? 0 : Math.min(100, Math.max(1, Math.ceil((boss.hp * 100) / this.currentBossMaxHp()))),
            isDead: dying,
            teleportSeq: boss.teleportSeq,
            ...(boss.kind === 'zombie'
                ? { bossKind: 'zombie' as const }
                : {
                      bossAimAngle: r3Angle(boss.ai.headAngle),
                      bossArmAngles: [r3Angle(boss.ai.armAngles[0]), r3Angle(boss.ai.armAngles[1])] as [number, number]
                  })
        };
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

    // Косметический impact пуль не вытесняет важные события: ограничен за тик и не пишется в резерв слотов под урон/выстрелы.
    // pierceAngle задаётся только при пробитии тела насквозь винтовкой+; без него и damage JSON события бит-в-бит прежний.
    // damage передаётся только при попадании пули игрока в живого зомби-босса (id BOSS_ID, surface 'flesh').
    private pushImpactEvent(
        id: string,
        x: number,
        y: number,
        surface: ImpactSurface,
        pierceAngle?: number,
        damage?: number
    ): void {
        if (this.impactEventsThisTick >= IMPACT_EVENTS_MAX_PER_TICK) return;
        if (this.events.length >= MAX_EVENTS_PER_SNAPSHOT - IMPACT_EVENT_IMPORTANT_RESERVE) return;
        this.impactEventsThisTick += 1;
        if (pierceAngle !== undefined) {
            this.events.push({
                type: 'impact',
                id,
                x: r1(x),
                y: r1(y),
                surface,
                pierce: true,
                angle: Math.round(pierceAngle * 1000) / 1000
            });
        } else if (
            typeof damage === 'number' &&
            Number.isFinite(damage) &&
            damage > 0 &&
            surface === 'flesh' &&
            id === BOSS_ID
        ) {
            this.events.push({ type: 'impact', id, x: r1(x), y: r1(y), surface, damage: r1(damage) });
        } else {
            this.events.push({ type: 'impact', id, x: r1(x), y: r1(y), surface });
        }
    }

    // Мясной звук попадания удара босса по игроку: id BOSS_ID и без damage (отличается от пули в босса),
    // вне счётчика косметических impact пуль (не тонет в шквале пуль), но в жёстком потолке событий снимка.
    private pushBossStrikeImpact(x: number, y: number): void {
        if (this.events.length >= MAX_EVENTS_PER_SNAPSHOT) return;
        this.events.push({ type: 'impact', id: BOSS_ID, x: r1(x), y: r1(y), surface: 'flesh' });
    }

    damageZombie(zombie: ServerZombie, damage: number, nowMs: number = this.lastNowMs): void {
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
        Matter.Composite.remove(this.engine.world, zombie.body);
        if (this.zombies.every((z) => !z.inWorld)) {
            this.zombiesRespawnAtMs = nowMs + this.normalWaveDelayMs();
        }
    }

    private zombieSpawnObstacles(): ColliderShape[] {
        const obstacles = this.physicalColliderShapes();
        if (this.boss && this.boss.inWorld) {
            // Босс — не worldObject: учитываем его круг, чтобы тела зомби не ставились на босса и не сдвигались Engine.update.
            obstacles.push(makeCircleShape(BOSS_ID, this.boss.body.position.x, this.boss.body.position.y, BOSS_RADIUS));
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
        for (const p of this.players.values()) {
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
        if (!z.inWorld) Matter.Composite.add(this.engine.world, z.body);
        z.inWorld = true;
        this.syncEnemyHpScale();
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
        return this.autoScaleZombies ? normalWaveDelayMsForPlayers(this.connectedHumanCount()) : ZOMBIE_WAVE_DELAY_MS;
    }

    private spawnZombieGroup(nowMs: number): void {
        const waveSize = this.autoScaleZombies
            ? normalWaveSizeForPlayers(this.connectedHumanCount(), this.baseZombieCount)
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
        const spots = chooseZombieSpawns(slots.length, players, obstacles, this.rng, this.worldSize);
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
        const hordeMult = hordeSizeMultiplierForPlayers(this.connectedHumanCount());
        const maxAlive = Math.round(HORDE_MAX_ALIVE * hordeMult);
        const batchSize = Math.round(HORDE_SPAWN_BATCH_SIZE * hordeMult);
        const aliveCount = this.zombies.reduce((n, z) => n + (z.inWorld && z.hp > 0 ? 1 : 0), 0);
        const batch = Math.min(batchSize, maxAlive - aliveCount);
        if (batch <= 0) return false;

        const obstacles = this.zombieSpawnObstacles();
        const existingBodies = this.zombies
            .filter((z) => z.inWorld)
            .map((z) => makeCircleShape(z.id, z.body.position.x, z.body.position.y, ZOMBIE_RADIUS));
        const points = chooseHordeClusterPoints(batch, players, obstacles, existingBodies, this.rng, this.worldSize);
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
                ZOMBIE_HORDE_SPEED_MIN_MULT + this.rng() * (ZOMBIE_HORDE_SPEED_MAX_MULT - ZOMBIE_HORDE_SPEED_MIN_MULT);
            spawnedCount++;
        }
        this.zombiesEverSpawned = true;
        return spawnedCount > 0;
    }

    private stepZombies(dtSeconds: number, nowMs: number): void {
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
        const targets = this.collectBossTargets();

        // Штатный волновой таймер приостановлен на всё время фазы орды (включая хвост саундтрека 156–181.2 с).
        if (!hordeInWindow && !this.zombies.some((z) => z.inWorld)) {
            // Пока зомби-босс на арене (включая горящее тело до взрыва), новые обычные волны не спавнятся.
            const zombieBossAlive =
                this.boss !== null &&
                this.boss.kind === 'zombie' &&
                (this.boss.inWorld || this.boss.zbDeathExplodeAtMs > 0);
            if (this.baseZombieCount === 0 || targets.length === 0 || zombieBossAlive) return;
            if (!this.zombiesEverSpawned || nowMs + EPS_MS >= this.zombiesRespawnAtMs) {
                // Гейт первого конечного viewRadius от каждого живого inWorld игрока (до ZOMBIE_VIEW_INPUT_WAIT_MAX_MS):
                // без него стартовая группа вставала по дефолтному 2715 на большом окне игрока. При гейте намерение
                // спавна НЕ сгорает: zombiesEverSpawned и zombiesRespawnAtMs не меняются — группа встаёт на ближайшем
                // тике после получения viewRadius (или сразу после дедлайна для молчащего клиента).
                let waitingForViewRadius = false;
                for (const p of this.players.values()) {
                    if (!p.connected || p.isDead || !p.inWorld || p.hasViewRadiusInput) continue;
                    if (p.viewRadiusWaitStartMs === null) p.viewRadiusWaitStartMs = nowMs;
                    if (nowMs - p.viewRadiusWaitStartMs < ZOMBIE_VIEW_INPUT_WAIT_MAX_MS) waitingForViewRadius = true;
                }
                if (waitingForViewRadius) return;
                this.spawnZombieGroup(nowMs);
            }
            return;
        }

        const obstacles = this.physicalColliderShapes();
        for (const z of this.zombies) {
            if (!z.inWorld) continue;
            if (z.biteAtMs > 0) {
                // Во время телеграфа замаха корпус закрепляется и доворачивается к цели укуса, чтобы щелчок читался честно.
                let rotation = z.body.angle;
                const target = z.biteTargetId !== null ? this.players.get(z.biteTargetId) : undefined;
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
                worldSize: this.worldSize,
                obstacles,
                targets,
                gunshots: this.playerGunshots,
                moveSpeed: ZOMBIE_MOVE_SPEED * z.speedMult,
                hordeAggro: hordeInWindow
            });
            // Переход покоя/нет цели (targetId был null) в погоню (увидел игрока или услышал его выстрел) → аггро-крик.
            if (
                prevTargetId === null &&
                z.ai.targetId !== null &&
                nowMs - z.lastAggroEventAtMs >= ZOMBIE_AGGRO_EVENT_COOLDOWN_MS &&
                this.events.length < MAX_EVENTS_PER_SNAPSHOT
            ) {
                z.lastAggroEventAtMs = nowMs;
                this.events.push({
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

    private stepZombieMelee(nowMs: number): void {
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
                const target = targetId !== null ? this.players.get(targetId) : undefined;
                if (target && target.connected && !target.isDead && target.inWorld) {
                    const tx = target.body.position.x;
                    const ty = target.body.position.y;
                    if (Math.hypot(tx - zx, ty - zy) <= ZOMBIE_ATTACK_RANGE) {
                        obstacles ??= this.physicalColliderShapes();
                        if (!isSegmentBlocked(zx, zy, tx, ty, obstacles, 2)) {
                            this.damagePlayer(target, ZOMBIE_DAMAGE, nowMs);
                        }
                    }
                }
                continue;
            }

            if (nowMs + EPS_MS < z.nextAttackAtMs) continue;
            for (const p of this.players.values()) {
                if (!p.connected || p.isDead || !p.inWorld) continue;
                const px = p.body.position.x;
                const py = p.body.position.y;
                if (Math.hypot(px - zx, py - zy) > ZOMBIE_ATTACK_RANGE) continue;
                obstacles ??= this.physicalColliderShapes();
                if (isSegmentBlocked(zx, zy, px, py, obstacles, 2)) continue;
                z.nextAttackAtMs = nowMs + ZOMBIE_ATTACK_INTERVAL_MS;
                z.biteAtMs = nowMs + ZOMBIE_WINDUP_MS;
                z.biteTargetId = p.id;
                this.events.push({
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

    private applyBlastToZombies(center: Point2D, blastRadius: number, pushRadius: number, nowMs: number): void {
        for (const z of this.zombies) {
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
                if (dmg > 0) this.damageZombie(z, dmg, nowMs);
            }
        }
    }

    private buildZombieState(zombie: ServerZombie): PlayerState {
        const alive = zombie.inWorld && zombie.hp > 0;
        return {
            id: zombie.id,
            x: r1(zombie.body.position.x),
            y: r1(zombie.body.position.y),
            vx: alive ? Math.round(zombie.body.velocity.x * TICK_HZ) : 0,
            vy: alive ? Math.round(zombie.body.velocity.y * TICK_HZ) : 0,
            rotation: Math.round(zombie.body.angle * 1000) / 1000,
            hp: alive ? Math.min(100, Math.max(1, Math.ceil((zombie.hp * 100) / this.currentZombieMaxHp()))) : 0,
            isDead: !alive,
            teleportSeq: zombie.teleportSeq
        };
    }

    physicalColliderShapes(): ColliderShape[] {
        const shapes: ColliderShape[] = [...this.staticBorderShapes];
        for (const obj of this.worldObjects.values()) {
            const shape = colliderFromRecord({
                id: obj.id,
                type: obj.type,
                x: obj.body.position.x,
                y: obj.body.position.y,
                angle: obj.body.angle
            });
            if (shape) shapes.push(shape);
        }
        return shapes;
    }

    nonPlayerObstacleShapes(): ColliderShape[] {
        return this.physicalColliderShapes();
    }

    private nonPlayerShapesAround(cx: number, cy: number, radius: number): ColliderShape[] {
        const out: ColliderShape[] = [];
        for (const shape of this.physicalColliderShapes()) {
            const reach = shape.kind === 'box' ? Math.hypot(shape.halfW, shape.halfH) : shape.r;
            if (Math.hypot(shape.x - cx, shape.y - cy) <= radius + reach) out.push(shape);
        }
        return out;
    }

    private consumeCommands(player: ServerPlayer, nowMs: number): void {
        if (player.pendingCheats.length > 0) {
            for (const cmd of player.pendingCheats) {
                if (!player.connected) break;
                player.cheats[cmd.cheat] = cmd.enabled;
                if (!cmd.enabled) continue;
                if (cmd.cheat === 'invincible' && !player.isDead) {
                    player.hp = HEALTH_MAX;
                } else if (cmd.cheat === 'infiniteStamina') {
                    player.stamina = STAMINA_MAX;
                } else if (cmd.cheat === 'infiniteAmmo') {
                    player.reloadUntilMs = 0;
                    player.reloadForWeapon = null;
                    player.ammoByWeapon[player.selectedWeapon] = weaponSpecFor(
                        player.selectedWeapon,
                        player.upgradedByWeapon[player.selectedWeapon]
                    ).maxAmmo;
                }
            }
            player.pendingCheats.length = 0;
        }
        if (player.wantWeapon !== null) {
            const nextWeapon = player.wantWeapon;
            player.wantWeapon = null;
            if (
                !player.isDead &&
                nextWeapon !== player.selectedWeapon &&
                WEAPONS[nextWeapon] &&
                !player.benchedWeapons.has(nextWeapon)
            ) {
                this.applyWeaponSwitch(player, nextWeapon, nowMs);
            }
        }
        if (player.wantReload) {
            player.wantReload = false;
            this.startReloadIfNeeded(player, nowMs, true);
        }
        if (player.wantInteract) {
            player.wantInteract = false;
            if (player.connected && !player.isDead && player.inWorld) {
                this.handleBenchInteract(player, nowMs);
                this.handleGrenadeBoxInteract(player, nowMs);
            }
        }
        if (player.wantRespawn) {
            player.wantRespawn = false;
            if (player.isDead && player.connected && nowMs + EPS_MS >= player.respawnAtMs) {
                this.respawnPlayer(player, nowMs);
            }
        }
        if (player.wantGrenadeStart) {
            player.wantGrenadeStart = false;
            if (
                !player.isDead &&
                player.grenadeAmmo > 0 &&
                !player.grenadeCharging &&
                nowMs + EPS_MS >= player.grenadeReadyAtMs
            ) {
                player.grenadeCharging = true;
                player.grenadeChargeStartMs = nowMs;
            }
        }
        if (player.wantGrenadeEnd) {
            player.wantGrenadeEnd = false;
            if (player.grenadeCharging) {
                player.grenadeCharging = false;
                if (!player.isDead && player.connected && player.grenadeAmmo > 0) {
                    this.throwGrenade(player, nowMs);
                }
            }
        }
    }

    private applyWeaponSwitch(player: ServerPlayer, nextWeapon: WeaponId, nowMs: number): void {
        player.selectedWeapon = nextWeapon;
        player.reloadUntilMs = 0;
        player.reloadForWeapon = null;
        player.switchUntilMs = nowMs + SWITCH_DELAY_MS;
        player.nextFireAtMs = Math.max(player.nextFireAtMs, nowMs + SWITCH_DELAY_MS);
        player.consumedTriggerPressSeq = player.triggerPressSeq;
    }

    // Серверный цикл станка: кладка только текущего базового оружия с автопереключением, забор готового любым живым.
    private handleBenchInteract(player: ServerPlayer, nowMs: number): void {
        const px = player.body.position.x;
        const py = player.body.position.y;
        let benchObj: WorldObject | undefined;
        let bestDist = Number.POSITIVE_INFINITY;
        for (const obj of this.worldObjects.values()) {
            if (obj.type !== 'weaponBench' || !obj.inWorld) continue;
            const dist = Math.hypot(px - obj.body.position.x, py - obj.body.position.y);
            if (dist > WEAPON_BENCH_INTERACT_RANGE) continue;
            if (benchObj === undefined || dist < bestDist || (dist === bestDist && obj.id < benchObj.id)) {
                bestDist = dist;
                benchObj = obj;
            }
        }
        if (!benchObj || benchObj.lastInteractTick === this.tick) return;
        benchObj.lastInteractTick = this.tick;

        if (!benchObj.bench) {
            const weapon = player.selectedWeapon;
            if (player.upgradedByWeapon[weapon]) return;
            if (!WEAPON_IDS.some((id) => id !== weapon && !player.benchedWeapons.has(id))) return;
            benchObj.bench = {
                weaponId: weapon,
                readyAtMs: nowMs + WEAPON_BENCH_UPGRADE_MS,
                upgraded: false,
                depositorId: player.id
            };
            player.benchedWeapons.add(weapon);
            const startIdx = WEAPON_IDS.indexOf(weapon);
            for (let step = 1; step <= WEAPON_IDS.length; step++) {
                const candidate = WEAPON_IDS[(startIdx + step) % WEAPON_IDS.length];
                if (!player.benchedWeapons.has(candidate)) {
                    this.applyWeaponSwitch(player, candidate, nowMs);
                    break;
                }
            }
            return;
        }
        if (!benchObj.bench.upgraded) return;

        const weapon = benchObj.bench.weaponId;
        const depositorId = benchObj.bench.depositorId;
        delete benchObj.bench;
        player.upgradedByWeapon[weapon] = true;
        player.benchedWeapons.delete(weapon);
        if (depositorId !== null) this.players.get(depositorId)?.benchedWeapons.delete(weapon);
        this.applyWeaponSwitch(player, weapon, nowMs);
        player.ammoByWeapon[weapon] = weaponSpecFor(weapon, true).maxAmmo;
    }

    // Пополнение гранат до GRENADE_AMMO_COUNT с общим кулдауном ящика; станок в своём радиусе имеет безусловный приоритет.
    private handleGrenadeBoxInteract(player: ServerPlayer, nowMs: number): void {
        const px = player.body.position.x;
        const py = player.body.position.y;
        for (const obj of this.worldObjects.values()) {
            if (obj.type !== 'weaponBench' || !obj.inWorld) continue;
            if (Math.hypot(px - obj.body.position.x, py - obj.body.position.y) <= WEAPON_BENCH_INTERACT_RANGE) return;
        }
        let boxObj: WorldObject | undefined;
        let bestDist = Number.POSITIVE_INFINITY;
        for (const obj of this.worldObjects.values()) {
            if (obj.type !== 'grenadeBox' || !obj.inWorld) continue;
            const dist = Math.hypot(px - obj.body.position.x, py - obj.body.position.y);
            if (dist > GRENADE_BOX_INTERACT_RANGE) continue;
            if (boxObj === undefined || dist < bestDist || (dist === bestDist && obj.id < boxObj.id)) {
                bestDist = dist;
                boxObj = obj;
            }
        }
        if (!boxObj || boxObj.lastInteractTick === this.tick) return;
        boxObj.lastInteractTick = this.tick;

        if (player.grenadeAmmo < GRENADE_AMMO_COUNT && boxObj.grenadeBoxReadyAtMs <= nowMs + EPS_MS) {
            player.grenadeAmmo = GRENADE_AMMO_COUNT;
            boxObj.grenadeBoxReadyAtMs = nowMs + GRENADE_BOX_COOLDOWN_MS;
        }
    }

    private startReloadIfNeeded(player: ServerPlayer, nowMs: number, manual: boolean): void {
        if (player.isDead || player.reloadUntilMs > 0 || player.cheats.infiniteAmmo) return;
        const spec = weaponSpecFor(player.selectedWeapon, player.upgradedByWeapon[player.selectedWeapon]);
        const ammo = player.ammoByWeapon[player.selectedWeapon];
        if (ammo >= spec.maxAmmo) return;
        if (!manual && ammo !== 0) return;
        player.reloadUntilMs = nowMs + spec.reloadMs;
        player.reloadForWeapon = player.selectedWeapon;
    }

    private completeReloadIfDue(player: ServerPlayer, nowMs: number): void {
        if (player.reloadUntilMs > 0 && nowMs + EPS_MS >= player.reloadUntilMs) {
            const weapon = player.reloadForWeapon;
            if (weapon !== null) {
                player.ammoByWeapon[weapon] = weaponSpecFor(weapon, player.upgradedByWeapon[weapon]).maxAmmo;
            }
            player.reloadUntilMs = 0;
            player.reloadForWeapon = null;
        }
    }

    private respawnPlayer(player: ServerPlayer, nowMs: number): void {
        const point = this.pickCoopRespawnPoint(player) ?? this.pickSpawnPoint(player);
        Matter.Body.setPosition(player.body, { x: point.x, y: point.y });
        Matter.Body.setAngle(player.body, player.input.aimAngle);
        Body_setZeroVelocity(player.body);
        player.body.force.x = 0;
        player.body.force.y = 0;
        if (!player.inWorld) {
            Matter.Composite.add(this.engine.world, player.body);
            player.inWorld = true;
        }
        player.hp = HEALTH_MAX;
        player.stamina = STAMINA_MAX;
        player.isDead = false;
        player.knockback = { x: 0, y: 0 };
        player.thinWallGuardUntilMs = 0;
        player.teleportSeq += 1;
        for (const key of Object.keys(WEAPONS) as WeaponId[]) {
            player.ammoByWeapon[key] = WEAPONS[key].maxAmmo;
        }
        for (const key of WEAPON_IDS) {
            player.upgradedByWeapon[key] = false;
        }
        player.benchedWeapons.clear();
        player.wantInteract = false;
        player.reloadUntilMs = 0;
        player.reloadForWeapon = null;
        player.nextFireAtMs = nowMs;
        player.lastShotAtMs = -Infinity;
        player.cheatFireLockUntilMs = -Infinity;
        player.switchUntilMs = 0;
        player.dashUntilMs = 0;
        player.dashFireImmuneUntilMs = 0;
        player.dashReadyAtMs = nowMs;
        player.dashQueued = null;
        player.lastDashSeq = 0;
        player.input.trigger = false;
        player.consumedTriggerPressSeq = player.triggerPressSeq;
        player.lastDamageAtMs = -Infinity;
        player.nextRegenAtMs = Number.POSITIVE_INFINITY;
        player.fireDamageAtMs = -1e9;
        player.grenadeAmmo = GRENADE_AMMO_COUNT;
        player.grenadeCharging = false;
        player.grenadeReadyAtMs = nowMs;
        player.wantGrenadeStart = false;
        player.wantGrenadeEnd = false;
    }

    private updatePlayerWeapons(player: ServerPlayer, nowMs: number): void {
        const spec = weaponSpecFor(player.selectedWeapon, player.upgradedByWeapon[player.selectedWeapon]);
        const isUpgraded = player.upgradedByWeapon[player.selectedWeapon] === true;
        // Фронты полуавтомата сгорают каждый тик до ранних выходов (перезарядка/смена/кулдаун/патроны).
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
            // Пока чит включён, отмена релоада и долив магазина действуют с кулдауном от последнего выстрела
            // (250 мс у базового дробовика, spec.fireIntervalMs у остальных). Значение остаётся в силе и сразу после
            // выключения чита, чтобы долитый патрон не дал обычный залп через 1 тик после предыдущего залпа.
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
        const start = bulletSpawnPoint(px, py, aimAngle, this.nonPlayerShapesAround(px, py, 300));
        const muzzle = muzzlePosition(px, py, aimAngle);

        for (let i = 0; i < spec.pellets; i++) {
            const offset = sampleSpreadRad(spec, this.rng);
            const angle = aimAngle + offset;
            const factor = spec.speedVariance
                ? spec.speedVariance[0] + this.rng() * (spec.speedVariance[1] - spec.speedVariance[0])
                : 1;
            const speed = spec.speedPxPerSec * factor;
            this.nextProjectileSeq += 1;
            this.projectiles.set(`s${this.nextProjectileSeq}`, {
                id: `s${this.nextProjectileSeq}`,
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
        this.shotsFired += 1;
        if (player.inWorld) {
            this.playerGunshots.push({ playerId: player.id, x: muzzle.x, y: muzzle.y });
        }
        this.events.push({
            type: 'playerShot',
            playerId: player.id,
            weaponId: player.selectedWeapon,
            x: r1(muzzle.x),
            y: r1(muzzle.y),
            angle: aimAngle,
            ...(isUpgraded ? { upgraded: true } : {})
        });
    }

    private updatePlayerMotion(player: ServerPlayer, dtSeconds: number, nowMs: number): void {
        const move = normalizeMove(player.input.moveX, player.input.moveY);
        const moving = Math.hypot(move.x, move.y) > 1e-6;
        const isDashing = nowMs + EPS_MS < player.dashUntilMs;

        // Сначала проверка/списание стамины рывка и старт дэша, затем stepStamina (как в предикторе: без траты бега в стартовый тик).
        // infiniteStamina держит стамину полной (dashReadyAtMs — кулдаун рывка — не меняется).
        if (player.cheats.infiniteStamina) player.stamina = STAMINA_MAX;
        if (player.dashQueued !== null) {
            const dashInput = player.dashQueued;
            player.dashQueued = null;
            if (!isDashing && player.stamina >= DASH_STAMINA_COST && nowMs + EPS_MS >= player.dashReadyAtMs) {
                if (!player.cheats.infiniteStamina) {
                    player.stamina = Math.max(0, player.stamina - DASH_STAMINA_COST);
                }
                player.dashUntilMs = nowMs + DASH_DURATION_MS;
                const px = player.body.position.x;
                const py = player.body.position.y;
                player.dashFireImmuneUntilMs = this.isInsideFireDamageZone(px, py, nowMs) ? 0 : player.dashUntilMs;
                player.thinWallGuardUntilMs = 0;
                player.dashReadyAtMs = nowMs + DASH_COOLDOWN_MS;
                player.dashDir = computeDashDirection(dashInput.moveX, dashInput.moveY, dashInput.aimAngle);
                player.lastDashSeq = dashInput.seq;
            }
        }

        const dashingNow = nowMs + EPS_MS < player.dashUntilMs;
        if (!player.cheats.infiniteStamina) {
            player.stamina = stepStamina(player.stamina, {
                dtSeconds,
                running: player.input.running,
                moving,
                isDashing: dashingNow
            });
        }
        const slowed = isSlowedAt(player.body.position.x, player.body.position.y, this.puddles.values());
        const speed = computeMoveSpeedPxPerSec({
            running: player.input.running,
            moving,
            stamina: player.stamina,
            isDashing: dashingNow,
            slowed
        });
        const dir = dashingNow ? player.dashDir : move;
        const velX = dir.x * speed + player.knockback.x;
        const velY = dir.y * speed + player.knockback.y;
        Matter.Body.setVelocity(player.body, { x: velX / 60, y: velY / 60 });
        Matter.Body.setAngle(player.body, player.input.aimAngle);
    }

    step(dtSeconds: number = STEP_SECONDS, nowMs?: number): void {
        this.tick += 1;
        this.lastNowMs = nowMs ?? (this.tick * 1000) / 60;
        this.syncEnemyHpScale();
        const time = this.lastNowMs;
        this.playerGunshots.length = 0;
        this.impactEventsThisTick = 0;

        for (const player of this.players.values()) {
            if (!player.connected) continue;
            this.consumeCommands(player, time);
        }
        for (const player of this.players.values()) {
            if (!player.connected || player.isDead) continue;
            this.updatePlayerWeapons(player, time);
        }

        const prevPositions = new Map<number, { x: number; y: number }>();
        for (const player of this.players.values()) {
            if (!player.connected || player.isDead || !player.inWorld) continue;
            this.updatePlayerMotion(player, dtSeconds, time);
            prevPositions.set(player.body.id, { x: player.body.position.x, y: player.body.position.y });
        }
        this.stepBoss(dtSeconds, time);
        if (this.boss && this.boss.inWorld) {
            prevPositions.set(this.boss.body.id, { x: this.boss.body.position.x, y: this.boss.body.position.y });
        }
        this.stepZombies(dtSeconds, time);
        for (const z of this.zombies) {
            if (z.inWorld) prevPositions.set(z.body.id, { x: z.body.position.x, y: z.body.position.y });
        }
        for (const obj of this.worldObjects.values()) {
            if (obj.inWorld) {
                prevPositions.set(obj.body.id, { x: obj.body.position.x, y: obj.body.position.y });
            }
        }

        Matter.Engine.update(this.engine, STEP_MS);

        for (const player of this.players.values()) {
            if (!player.connected || player.isDead || !player.inWorld) continue;
            // Сильный отброс вне дэша против thinWall: вне раздутого бокса — swept prev→pos (t >= 0 + фильтр кромки ниже),
            // из прижатия внутри раздутого бокса — кламп нормали на ближнюю грань с сохранением касательного pos
            // (стена не перелетает, а вдоль стены и от стены скольжение свободно). Дэш и нулевой knockback не трогаются.
            const kbSpeed = Math.hypot(player.knockback.x, player.knockback.y);
            if (time + EPS_MS >= player.dashUntilMs && (kbSpeed > 0 || time < player.thinWallGuardUntilMs)) {
                if (kbSpeed > 0) player.thinWallGuardUntilMs = time + THIN_WALL_KNOCKBACK_GUARD_MS;
                const pos = player.body.position;
                const posX = pos.x;
                const posY = pos.y;
                const prev = prevPositions.get(player.body.id);
                if (prev && (prev.x !== posX || prev.y !== posY)) {
                    const minX = Math.min(prev.x, posX) - THIN_WALL_KNOCKBACK_REACH;
                    const maxX = Math.max(prev.x, posX) + THIN_WALL_KNOCKBACK_REACH;
                    const minY = Math.min(prev.y, posY) - THIN_WALL_KNOCKBACK_REACH;
                    const maxY = Math.max(prev.y, posY) + THIN_WALL_KNOCKBACK_REACH;
                    let hitT = Number.POSITIVE_INFINITY;
                    let handledInside = false;
                    for (const obj of this.worldObjects.values()) {
                        if (obj.type !== 'thinWall' || !obj.inWorld) continue;
                        const ox = obj.body.position.x;
                        const oy = obj.body.position.y;
                        if (ox < minX || ox > maxX || oy < minY || oy > maxY) continue;
                        const shape = colliderFromRecord({
                            id: obj.id,
                            type: obj.type,
                            x: ox,
                            y: oy,
                            angle: obj.body.angle
                        });
                        if (!shape) continue;
                        const cosA = Math.cos(shape.angle);
                        const sinA = Math.sin(shape.angle);
                        const dx0 = prev.x - ox;
                        const dy0 = prev.y - oy;
                        const lx0 = dx0 * cosA + dy0 * sinA;
                        const ly0 = -dx0 * sinA + dy0 * cosA;
                        const hw = shape.halfW + PLAYER_RADIUS;
                        const hh = shape.halfH + PLAYER_RADIUS;
                        if (Math.abs(lx0) <= hw && Math.abs(ly0) <= hh) {
                            const useX = hw - Math.abs(lx0) <= hh - Math.abs(ly0);
                            const dx1 = posX - ox;
                            const dy1 = posY - oy;
                            const lx1 = dx1 * cosA + dy1 * sinA;
                            const ly1 = -dx1 * sinA + dy1 * cosA;
                            const n0 = useX ? lx0 : ly0;
                            const n1 = useX ? lx1 : ly1;
                            const sgn = n0 === 0 ? (n1 < n0 ? 1 : -1) : n0 >= 0 ? 1 : -1;
                            const p0 = n0 * sgn;
                            const p1 = n1 * sgn;
                            if (p1 < p0 - 1e-3 || p1 < 0) {
                                const lim = useX ? hw : hh;
                                const clampedN = Math.max(p0, lim) * sgn;
                                const localX = useX ? clampedN : lx1;
                                const localY = useX ? ly1 : clampedN;
                                Matter.Body.setPosition(player.body, {
                                    x: ox + localX * cosA - localY * sinA,
                                    y: oy + localX * sinA + localY * cosA
                                });
                                Body_setZeroVelocity(player.body);
                                player.knockback.x = 0;
                                player.knockback.y = 0;
                                player.thinWallGuardUntilMs = time + THIN_WALL_KNOCKBACK_GUARD_MS;
                                handledInside = true;
                                break;
                            }
                            continue;
                        }
                        const t = segmentShapeT(shape, prev.x, prev.y, posX, posY, PLAYER_RADIUS);
                        if (t !== null && t >= 0 && t < hitT) {
                            // Отсекаем касание кромки раздутого бокса при беге параллельно стене (скольжение не гасится).
                            const probeT = t + (1 - t) * 0.02;
                            const ppx = prev.x + (posX - prev.x) * probeT - ox;
                            const ppy = prev.y + (posY - prev.y) * probeT - oy;
                            const hlx = ppx * cosA + ppy * sinA;
                            const hly = -ppx * sinA + ppy * cosA;
                            if (Math.abs(hlx) < hw - 1e-3 && Math.abs(hly) < hh - 1e-3) hitT = t;
                        }
                    }
                    if (!handledInside && hitT < Number.POSITIVE_INFINITY) {
                        const clampedT = Math.max(0, hitT - 1e-3);
                        Matter.Body.setPosition(player.body, {
                            x: prev.x + (posX - prev.x) * clampedT,
                            y: prev.y + (posY - prev.y) * clampedT
                        });
                        Body_setZeroVelocity(player.body);
                        player.knockback.x = 0;
                        player.knockback.y = 0;
                        player.thinWallGuardUntilMs = time + THIN_WALL_KNOCKBACK_GUARD_MS;
                    }
                }
            }
            // Удерживаем тело игрока в допустимых границах на случай туннеля при столкновениях.
            const resolved = resolveCircle(
                player.body.position.x,
                player.body.position.y,
                PLAYER_RADIUS,
                [],
                this.worldSize
            );
            if (resolved.x !== player.body.position.x || resolved.y !== player.body.position.y) {
                Matter.Body.setPosition(player.body, resolved);
            }
        }
        if (this.boss && this.boss.inWorld) {
            const bossPos = this.boss.body.position;
            const resolved = resolveCircle(bossPos.x, bossPos.y, BOSS_RADIUS, [], this.worldSize);
            if (resolved.x !== bossPos.x || resolved.y !== bossPos.y) {
                Matter.Body.setPosition(this.boss.body, resolved);
            }
        }
        for (const z of this.zombies) {
            if (!z.inWorld) continue;
            const pos = z.body.position;
            const resolved = resolveCircle(pos.x, pos.y, ZOMBIE_RADIUS, [], this.worldSize);
            if (resolved.x !== pos.x || resolved.y !== pos.y) Matter.Body.setPosition(z.body, resolved);
        }
        this.constrainObjectsToArena();
        this.stepZombieBossPostStep(time);

        this.stepGrenades(dtSeconds, time);
        this.stepBullets(dtSeconds, time, prevPositions);
        // До processExplosions: бочки, чей порог горения наступил на этом тике, взрываются в этом же processExplosions.
        this.stepFires(dtSeconds, time);
        this.processExplosions(time);
        this.processGrenadeExplosions(time);
        this.stepZombieMelee(time);

        for (const obj of Array.from(this.worldObjects.values())) {
            if (obj.type === 'oilTank' && obj.health <= 0) this.ruptureQueue.add(obj.id);
            if (
                obj.type === 'weaponBench' &&
                obj.bench &&
                !obj.bench.upgraded &&
                time + EPS_MS >= obj.bench.readyAtMs
            ) {
                obj.bench.upgraded = true;
            }
        }
        if (this.ruptureQueue.size > 0) {
            const pending = [...this.ruptureQueue];
            this.ruptureQueue.clear();
            for (const id of pending) {
                const tank = this.worldObjects.get(id);
                if (tank && tank.type === 'oilTank') this.ruptureOilTank(tank, time);
            }
        }

        const decay = Math.exp(-KNOCKBACK_DECAY_PER_SEC * dtSeconds);
        for (const player of this.players.values()) {
            if (!player.connected) continue;
            player.tickAckInputSeq = player.lastInputSeq;
            if (player.isDead) continue;
            player.knockback.x *= decay;
            player.knockback.y *= decay;
            if (Math.hypot(player.knockback.x, player.knockback.y) < 5) {
                player.knockback.x = 0;
                player.knockback.y = 0;
            }
            if (player.cheats.invincible) player.hp = HEALTH_MAX;
            else if (player.hp < HEALTH_MAX) {
                while (time + EPS_MS >= player.nextRegenAtMs && player.hp < HEALTH_MAX) {
                    player.hp = Math.min(HEALTH_MAX, player.hp + HEALTH_REGEN_AMOUNT);
                    player.nextRegenAtMs += HEALTH_REGEN_INTERVAL_MS;
                }
            }
        }
        if (this.boss && this.boss.inWorld) {
            this.boss.knockback.x *= decay;
            this.boss.knockback.y *= decay;
            if (Math.hypot(this.boss.knockback.x, this.boss.knockback.y) < 5) {
                this.boss.knockback.x = 0;
                this.boss.knockback.y = 0;
            }
        }
        for (const z of this.zombies) {
            if (!z.inWorld) continue;
            z.knockback.x *= decay;
            z.knockback.y *= decay;
            if (Math.hypot(z.knockback.x, z.knockback.y) < 5) {
                z.knockback.x = 0;
                z.knockback.y = 0;
            }
        }

        for (const [id, puddle] of this.puddles) {
            if (time + EPS_MS >= puddle.expiresAtMs) this.puddles.delete(id);
        }
        for (const [id, scorch] of this.scorches) {
            if (time + EPS_MS >= scorch.expiresAtMs) this.scorches.delete(id);
        }

        this.processRespawns(time);
    }

    // Тела периметра не входят в Matter: возвращаем динамические объекты внутрь borderWallShapes и гасим скорость в стену.
    private constrainObjectsToArena(): void {
        for (const obj of this.worldObjects.values()) {
            if (obj.body.isStatic) continue;
            const px0 = obj.body.position.x;
            const py0 = obj.body.position.y;
            let px = px0;
            let py = py0;
            let vx = obj.body.velocity.x;
            let vy = obj.body.velocity.y;
            if (obj.type === 'box') {
                const boxShape = makeBoxShape(obj.id, px, py, BOX_SIZE / 2, BOX_SIZE / 2, obj.body.angle);
                for (let pass = 0; pass < 4; pass++) {
                    for (const wall of this.staticBorderShapes) {
                        boxShape.x = px;
                        boxShape.y = py;
                        const push = pushBoxOutOfWall(boxShape, wall);
                        if (!push) continue;
                        const len = Math.hypot(push.x, push.y);
                        if (len <= 0) continue;
                        const nx = push.x / len;
                        const ny = push.y / len;
                        px += push.x;
                        py += push.y;
                        const vn = vx * nx + vy * ny;
                        if (vn < 0) {
                            vx -= vn * nx;
                            vy -= vn * ny;
                        }
                    }
                }
            } else if (obj.type === 'barrel' || obj.type === 'oilTank') {
                const radius = obj.type === 'barrel' ? BARREL_RADIUS : OIL_TANK_RADIUS;
                const res = resolveCircle(px, py, radius, [], this.worldSize);
                px = res.x;
                py = res.y;
                const dx = px - px0;
                const dy = py - py0;
                const d = Math.hypot(dx, dy);
                if (d > 1e-7) {
                    const nx = dx / d;
                    const ny = dy / d;
                    const vn = vx * nx + vy * ny;
                    if (vn < 0) {
                        vx -= vn * nx;
                        vy -= vn * ny;
                    }
                }
            }
            if (px !== px0 || py !== py0) {
                Matter.Body.setPosition(obj.body, { x: px, y: py });
                Matter.Body.setVelocity(obj.body, { x: vx, y: vy });
            }
        }
    }

    private processRespawns(nowMs: number): void {
        if (this.respawning.size === 0) return;
        const activeShapes = this.physicalColliderShapes();
        const playerShapes = [...this.players.values()]
            .filter((p) => p.connected && !p.isDead && p.inWorld)
            .map((p) => makeCircleShape(`player:${p.id}`, p.body.position.x, p.body.position.y, PLAYER_RADIUS));
        const allShapes = [...activeShapes, ...playerShapes];
        if (this.boss && this.boss.inWorld) {
            allShapes.push(makeCircleShape(BOSS_ID, this.boss.body.position.x, this.boss.body.position.y, BOSS_RADIUS));
        }
        for (const z of this.zombies) {
            if (z.inWorld) {
                allShapes.push(makeCircleShape(z.id, z.body.position.x, z.body.position.y, ZOMBIE_RADIUS));
            }
        }

        const viewers = this.collectSpawnViewers(undefined, true);
        for (const [templateId, entry] of Array.from(this.respawning.entries())) {
            if (nowMs + EPS_MS < entry.respawnAtMs) continue;
            const tooCloseToPlayer =
                entry.template.type === 'barrel' &&
                playerShapes.some(
                    (p) => Math.hypot(p.x - entry.template.x, p.y - entry.template.y) < BARREL_RESPAWN_MIN_PLAYER_DIST
                );
            // Разрушаемые объекты (бочки, баки, стены и будущие с respawnMs > 0) обязаны дождаться невидимости:
            // ни один подключённый зритель (включая мёртвых у экрана трупа) не видит центр и габарит объекта с запасом.
            const preview = colliderFromRecord(entry.template);
            const footprintR = preview
                ? preview.kind === 'circle'
                    ? preview.r
                    : Math.hypot(preview.halfW, preview.halfH)
                : 0;
            const unseen = isSpawnUnseenByPlayers(
                viewers,
                entry.template.x,
                entry.template.y,
                footprintR,
                this.worldSize
            );
            const occupied = tooCloseToPlayer || !unseen || this.spotOccupied(entry.template, allShapes);
            if (!occupied) {
                this.respawning.delete(templateId);
                if (!this.worldObjects.has(entry.template.id)) {
                    this.createObjectBody(entry.template);
                }
            } else {
                entry.respawnAtMs = nowMs + 1000;
            }
        }
    }

    private spotOccupied(template: SpawnTemplate, shapes: readonly ColliderShape[]): boolean {
        const preview = colliderFromRecord(template);
        if (!preview) return false;
        for (const shape of shapes) {
            if (shape.id.startsWith('border')) continue;
            // gap = 0 (без зазора): соседние сегменты thinWall стоят вплотную с шагом 32 px — касание не препятствие,
            // иначе отложенный невидимостью сегмент навсегда блокировался бы уже вставшим соседом.
            if (collidersOverlap(preview, shape, 0)) return true;
        }
        return false;
    }

    private throwGrenade(player: ServerPlayer, nowMs: number): void {
        const px = player.body.position.x;
        const py = player.body.position.y;
        const angle = player.input.aimAngle;
        const power = Math.min(1, Math.max(0, (nowMs - player.grenadeChargeStartMs) / GRENADE_CHARGE_FULL_MS));
        const speed = grenadeThrowSpeedPxPerSec(power);
        const muzzle = muzzlePosition(px, py, angle);
        const shapes = this.physicalColliderShapes();
        // Как у пули: рождение в дуле, укрытия под дулом игнорируются; контур (border) resolveCircle не отключает.
        const ignoreIds = muzzleIgnoreIds(muzzle, shapes);
        const pos = resolveCircle(
            muzzle.x,
            muzzle.y,
            GRENADE_RADIUS,
            shapes.filter((s) => !ignoreIds.has(s.id)),
            this.worldSize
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

    private stepGrenades(dtSeconds: number, nowMs: number): void {
        if (this.grenades.size === 0) return;
        const shapes = this.physicalColliderShapes();
        for (const player of this.players.values()) {
            if (player.connected && !player.isDead && player.inWorld) {
                shapes.push(playerCollider(player.id, player.body.position.x, player.body.position.y));
            }
        }
        if (this.boss && this.boss.inWorld) {
            shapes.push(makeCircleShape(BOSS_ID, this.boss.body.position.x, this.boss.body.position.y, BOSS_RADIUS));
        }
        for (const z of this.zombies) {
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
            const res = resolveCircle(nx, ny, GRENADE_RADIUS, solidShapes, this.worldSize);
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

    private stepBullets(dtSeconds: number, nowMs: number, prevPositions: Map<number, { x: number; y: number }>): void {
        for (const bullet of Array.from(this.projectiles.values())) {
            if (!this.projectiles.has(bullet.id)) continue;
            const stepDist = bullet.speedPxPerSec * dtSeconds;
            let ex = bullet.x + bullet.dirX * bullet.speedPxPerSec * dtSeconds;
            let ey = bullet.y + bullet.dirY * bullet.speedPxPerSec * dtSeconds;
            let tStartFrac = 0;
            let stopped = false;

            // Пули без запаса рикошета выполняют ровно один проход (passIndex = 0), идентичный прежнему циклу.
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
                    // Точка удара на текущем swept-отрезке прохода (bullet.x,y → ex,ey уже обновлены после рикошета).
                    const hitX = bullet.x + (ex - bullet.x) * hit.t;
                    const hitY = bullet.y + (ey - bullet.y) * hit.t;
                    if (hit.kind === 'grenade') {
                        this.explodeGrenade(hit.targetId, nowMs);
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'box' && hit.object) {
                        this.pushImpactEvent(hit.object.id, hitX, hitY, 'wood');
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'border') {
                        this.pushImpactEvent(hit.targetId, hitX, hitY, 'concrete');
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'bunker') {
                        // Укреплённый неподвижный ящик bunker — металлический звон при остановке пули (не рикошете); урон/рикошет прежние.
                        this.pushImpactEvent(hit.targetId, hitX, hitY, 'metal');
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'weaponBench' && hit.object) {
                        // Неуязвимость, остановка пули и отсутствие рикошета у станка не меняются — только металлический звук удара.
                        this.pushImpactEvent(hit.object.id, hitX, hitY, 'metal');
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'grenadeBox') {
                        this.pushImpactEvent(hit.targetId, hitX, hitY, 'metal');
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'barrel' && hit.object) {
                        this.pushImpactEvent(hit.object.id, hitX, hitY, 'metal');
                        if (this.worldObjects.has(hit.object.id)) {
                            this.queueExplosion(hit.object.id, nowMs);
                        }
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'oilTank' && hit.object) {
                        this.pushImpactEvent(hit.object.id, hitX, hitY, 'metal');
                        if (this.worldObjects.has(hit.object.id)) {
                            hit.object.health -= bullet.damage;
                            if (hit.object.health <= 0) this.ruptureQueue.add(hit.object.id);
                        }
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'player' && hit.player) {
                        const target = hit.player;
                        if (target.isDead || !target.connected || target.id === bullet.ownerId) continue;
                        if (bullet.hitIds.has(target.id)) continue;
                        this.damagePlayer(target, bullet.damage, nowMs);
                        const pierceAngle =
                            (bullet.pierceBodiesLeft ?? 0) > 0 ? Math.atan2(bullet.dirY, bullet.dirX) : undefined;
                        this.pushImpactEvent(target.id, hitX, hitY, 'flesh', pierceAngle);
                        if (pierceAngle !== undefined) {
                            bullet.hitIds.add(target.id);
                            bullet.pierceBodiesLeft = (bullet.pierceBodiesLeft ?? 0) - 1;
                            continue; // пробитие одного героя/зомби: пуля летит дальше вдоль того же отрезка
                        }
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'boss' && hit.boss) {
                        const target = hit.boss;
                        if (!target.inWorld || target.hp <= 0 || bullet.ownerId === BOSS_ID) continue;
                        const isZombieBoss = target.kind === 'zombie';
                        this.damageBoss(bullet.damage, nowMs, { x: bullet.dirX, y: bullet.dirY });
                        this.pushImpactEvent(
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
                                this.collectBossTargets()
                            );
                        }
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'zombie' && hit.zombie) {
                        if (!hit.zombie.inWorld || hit.zombie.hp <= 0 || bullet.hitIds.has(hit.zombie.id)) continue;
                        this.damageZombie(hit.zombie, bullet.damage, nowMs);
                        const zPierceAngle =
                            (bullet.pierceBodiesLeft ?? 0) > 0 ? Math.atan2(bullet.dirY, bullet.dirX) : undefined;
                        this.pushImpactEvent(hit.zombie.id, hitX, hitY, 'flesh', zPierceAngle);
                        if (zPierceAngle !== undefined) {
                            bullet.hitIds.add(hit.zombie.id);
                            bullet.pierceBodiesLeft = (bullet.pierceBodiesLeft ?? 0) - 1;
                            continue;
                        }
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'thinWall' && hit.object) {
                        if (bullet.hitIds.has(hit.object.id) || !this.worldObjects.has(hit.object.id)) continue;
                        bullet.hitIds.add(hit.object.id);
                        this.pushImpactEvent(hit.object.id, hitX, hitY, 'wood');
                        hit.object.health -= bullet.damage;
                        if (hit.object.health <= 0) {
                            this.destroyObjectWithRespawn(hit.object, nowMs);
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

    private collectBulletHits(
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

        for (const wall of this.staticBorderShapes) {
            const t = segmentShapeT(wall, bullet.x, bullet.y, nx, ny, BULLET_RADIUS);
            if (t !== null) hits.push({ targetId: wall.id, t, kind: 'border', shape: wall });
        }

        // Broadphase по консервативному мировому AABB (охватывает prev на отрезке basePrev→next и circumradius фигуры):
        // отсекает далёкие укрытия/цели без аллокаций prev и без вызова точной геометрии пересечения.
        for (const obj of this.worldObjects.values()) {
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

        // Блок сохраняет отступы иглы M-tunnel из tests/load/mutants.test.ts без её правки (16 пробелов у вызова segmentCircleT(, 20 у аргументов).
        {
            for (const player of this.players.values()) {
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

        if (this.boss && this.boss.inWorld && bullet.ownerId !== BOSS_ID) {
            const boss = this.boss;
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

        // Пули игроков и босса (любой владелец не из зомби) ранят живых зомби; пули самих зомби зомби не бьют.
        if (!isZombieId(bullet.ownerId)) {
            const zReach = ZOMBIE_RADIUS + BULLET_RADIUS;
            for (const z of this.zombies) {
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

        for (const g of this.grenades.values()) {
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

    // Проверяет скользящий удар в bunker/border и считает остаток прохода после отскока без мутации пули.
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

    queueExplosion(barrelId: string, explodeAtMs: number): void {
        if (this.scheduledExplosionIds.has(barrelId)) return;
        if (!this.worldObjects.has(barrelId)) return;
        this.scheduledExplosionIds.add(barrelId);
        this.explosionQueue.push({ barrelId, explodeAtMs });
    }

    private processExplosions(nowMs: number): void {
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
            const barrel = this.worldObjects.get(entry.barrelId);
            if (barrel && barrel.type === 'barrel') {
                this.explodeBarrel(barrel, nowMs);
            }
        }
    }

    private queueGrenadeDetonation(id: string, explodeAtMs: number): void {
        if (this.scheduledGrenadeIds.has(id) || !this.grenades.has(id)) return;
        this.scheduledGrenadeIds.add(id);
        this.grenadeExplosionQueue.push({ id, explodeAtMs });
    }

    private processGrenadeExplosions(nowMs: number): void {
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

    private explodeGrenade(id: string, nowMs: number): void {
        const grenade = this.grenades.get(id);
        if (!grenade) return;
        // Удаляем до любых цепочек и урона: одна граната взрывается ровно один раз даже от залпа дроби.
        this.grenades.delete(id);
        this.scheduledGrenadeIds.delete(id);
        const center = { x: grenade.x, y: grenade.y };
        this.events.push({
            type: 'explosion',
            id,
            kind: 'grenade',
            x: r1(center.x),
            y: r1(center.y),
            radius: GRENADE_BLAST_RADIUS
        });

        for (const obj of Array.from(this.worldObjects.values())) {
            if (!obj.inWorld || obj.type === 'bunker' || obj.type === 'weaponBench' || obj.type === 'grenadeBox')
                continue;
            const dx = obj.body.position.x - center.x;
            const dy = obj.body.position.y - center.y;
            const dist = Math.hypot(dx, dy);
            if (obj.type !== 'thinWall' && dist < GRENADE_PUSH_RADIUS) {
                const ux = dist > 1e-6 ? dx / dist : 1;
                const uy = dist > 1e-6 ? dy / dist : 0;
                const pushSpeed = (BLAST_KNOCKBACK_SPEED * (1 - dist / GRENADE_PUSH_RADIUS)) / 60;
                const vx = Math.max(-40, Math.min(40, obj.body.velocity.x + ux * pushSpeed));
                const vy = Math.max(-40, Math.min(40, obj.body.velocity.y + uy * pushSpeed));
                Matter.Body.setVelocity(obj.body, { x: vx, y: vy });
            }
            if (dist < GRENADE_BLAST_RADIUS) {
                const dmg = explosionDamageAt(dist, GRENADE_BLAST_RADIUS);
                if (dmg > 0) {
                    obj.health -= dmg;
                    if (obj.health <= 0) {
                        if (obj.type === 'thinWall') {
                            this.destroyObjectWithRespawn(obj, nowMs);
                        } else if (obj.type === 'oilTank') {
                            this.ruptureQueue.add(obj.id);
                        }
                    }
                }
                if (obj.type === 'barrel') {
                    this.queueExplosion(obj.id, nowMs + BARREL_CHAIN_DELAY_MS);
                }
            }
        }

        for (const player of Array.from(this.players.values())) {
            if (!player.connected || player.isDead || !player.inWorld) continue;
            const dx = player.body.position.x - center.x;
            const dy = player.body.position.y - center.y;
            const dist = Math.hypot(dx, dy);
            if (dist < GRENADE_PUSH_RADIUS) {
                const ux = dist > 1e-6 ? dx / dist : 1;
                const uy = dist > 1e-6 ? dy / dist : 0;
                const knock = BLAST_KNOCKBACK_SPEED * (1 - dist / GRENADE_PUSH_RADIUS);
                player.knockback.x += ux * knock;
                player.knockback.y += uy * knock;
            }
            if (dist < GRENADE_BLAST_RADIUS) {
                const dmg = explosionDamageAt(dist, GRENADE_BLAST_RADIUS);
                if (dmg > 0) this.damagePlayer(player, dmg, nowMs);
            }
        }

        for (const other of this.grenades.values()) {
            if (Math.hypot(other.x - center.x, other.y - center.y) < GRENADE_BLAST_RADIUS) {
                this.queueGrenadeDetonation(other.id, nowMs + GRENADE_CHAIN_DELAY_MS);
            }
        }
        this.applyBlastToBoss(center, GRENADE_BLAST_RADIUS, GRENADE_PUSH_RADIUS, nowMs);
        this.applyBlastToZombies(center, GRENADE_BLAST_RADIUS, GRENADE_PUSH_RADIUS, nowMs);
    }

    private explodeBarrel(barrel: WorldObject, nowMs: number): void {
        const center = { x: barrel.body.position.x, y: barrel.body.position.y };
        const id = barrel.id;
        this.destroyObjectWithRespawn(barrel, nowMs);
        this.scorches.set(`scorch-${id}`, {
            id: `scorch-${id}`,
            x: center.x,
            y: center.y,
            radius: SCORCH_RADIUS,
            expiresAtMs: nowMs + SCORCH_TTL_MS
        });
        this.events.push({
            type: 'explosion',
            id,
            kind: 'barrel',
            x: r1(center.x),
            y: r1(center.y),
            radius: EXPLOSION_VISUAL_RADIUS
        });

        this.applyBlast(center, id, nowMs);
    }

    // Общая поражающая волна бочки и смерти босса: отброс и урон объектам/игрокам, цепи бочек и гранат, урон живому боссу.
    private applyBlast(center: Point2D, sourceId: string, nowMs: number): void {
        for (const obj of Array.from(this.worldObjects.values())) {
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
            if (obj.type !== 'thinWall' && dist < BLAST_PUSH_RADIUS) {
                const ux = dist > 1e-6 ? dx / dist : 1;
                const uy = dist > 1e-6 ? dy / dist : 0;
                const pushSpeed = (BLAST_KNOCKBACK_SPEED * (1 - dist / BLAST_PUSH_RADIUS)) / 60;
                const vx = Math.max(-40, Math.min(40, obj.body.velocity.x + ux * pushSpeed));
                const vy = Math.max(-40, Math.min(40, obj.body.velocity.y + uy * pushSpeed));
                Matter.Body.setVelocity(obj.body, { x: vx, y: vy });
            }
            if (dist < BLAST_DAMAGE_RADIUS) {
                const dmg = explosionDamageAt(dist);
                if (dmg > 0) {
                    obj.health -= dmg;
                    if (obj.health <= 0) {
                        if (obj.type === 'thinWall') {
                            this.destroyObjectWithRespawn(obj, nowMs);
                        } else if (obj.type === 'oilTank') {
                            this.ruptureQueue.add(obj.id);
                        }
                    }
                }
            }
            if (obj.type === 'barrel' && dist < BLAST_DAMAGE_RADIUS) {
                this.queueExplosion(obj.id, nowMs + BARREL_CHAIN_DELAY_MS);
            }
        }

        for (const player of Array.from(this.players.values())) {
            if (!player.connected || player.isDead || !player.inWorld) continue;
            const dx = player.body.position.x - center.x;
            const dy = player.body.position.y - center.y;
            const dist = Math.hypot(dx, dy);
            if (dist < BLAST_PUSH_RADIUS) {
                const ux = dist > 1e-6 ? dx / dist : 1;
                const uy = dist > 1e-6 ? dy / dist : 0;
                const knock = BLAST_KNOCKBACK_SPEED * (1 - dist / BLAST_PUSH_RADIUS);
                player.knockback.x += ux * knock;
                player.knockback.y += uy * knock;
            }
            if (dist < BLAST_DAMAGE_RADIUS) {
                const dmg = explosionDamageAt(dist);
                if (dmg > 0) this.damagePlayer(player, dmg, nowMs);
            }
        }
        for (const g of this.grenades.values()) {
            if (Math.hypot(g.x - center.x, g.y - center.y) < BLAST_DAMAGE_RADIUS) {
                this.queueGrenadeDetonation(g.id, nowMs + GRENADE_CHAIN_DELAY_MS);
            }
        }
        this.applyBlastToBoss(center, BLAST_DAMAGE_RADIUS, BLAST_PUSH_RADIUS, nowMs);
        this.applyBlastToZombies(center, BLAST_DAMAGE_RADIUS, BLAST_PUSH_RADIUS, nowMs);
    }

    private ruptureOilTank(tank: WorldObject, nowMs: number): void {
        const center = { x: tank.body.position.x, y: tank.body.position.y };
        const id = tank.id;
        this.destroyObjectWithRespawn(tank, nowMs);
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
        this.events.push({
            type: 'explosion',
            id,
            kind: 'oilTank',
            x: r1(center.x),
            y: r1(center.y),
            radius: EXPLOSION_VISUAL_RADIUS
        });
    }

    buildPlayerState(player: ServerPlayer): PlayerState {
        return {
            id: player.id,
            x: r1(player.body.position.x),
            y: r1(player.body.position.y),
            vx: player.connected && !player.isDead ? Math.round(player.body.velocity.x * 60) : 0,
            vy: player.connected && !player.isDead ? Math.round(player.body.velocity.y * 60) : 0,
            rotation: Math.round((player.isDead ? player.corpseRotation : player.body.angle) * 1000) / 1000,
            hp: player.hp,
            isDead: player.isDead,
            teleportSeq: player.teleportSeq
        };
    }

    buildSelfState(player: ServerPlayer, nowMs: number = this.lastNowMs): SelfState {
        const upgradedIds = WEAPON_IDS.filter((w) => player.upgradedByWeapon[w]);
        const benchedIds = WEAPON_IDS.filter((w) => player.benchedWeapons.has(w));
        return {
            ...this.buildPlayerState(player),
            stamina: Math.round(player.stamina * 100) / 100,
            weaponId: player.selectedWeapon,
            ammo: player.ammoByWeapon[player.selectedWeapon],
            reloadRemainingMs: player.reloadUntilMs > nowMs ? Math.round(player.reloadUntilMs - nowMs) : 0,
            switchRemainingMs: player.switchUntilMs > nowMs ? Math.round(player.switchUntilMs - nowMs) : 0,
            respawnRemainingMs:
                player.isDead && player.respawnAtMs > nowMs ? Math.round(player.respawnAtMs - nowMs) : 0,
            grenadeAmmo: player.grenadeAmmo,
            ...(upgradedIds.length > 0 ? { upgradedWeaponIds: upgradedIds } : {}),
            ...(benchedIds.length > 0 ? { benchedWeaponIds: benchedIds } : {}),
            ...(this.hordeEndMs > nowMs ? { hordeRemainingMs: Math.max(0, Math.ceil(this.hordeEndMs - nowMs)) } : {}),
            ...(player.dashReadyAtMs > nowMs
                ? {
                      dash: {
                          seq: player.lastDashSeq,
                          remainingMs: Math.max(0, Math.round(player.dashUntilMs - nowMs - STEP_MS)),
                          cooldownMs: Math.max(1, Math.ceil(player.dashReadyAtMs - nowMs))
                      }
                  }
                : {})
        };
    }

    buildPlayerStates(): PlayerState[] {
        const out: PlayerState[] = [];
        for (const player of this.players.values()) {
            if (player.connected) out.push(this.buildPlayerState(player));
        }
        if (this.boss && ((this.boss.inWorld && this.boss.hp > 0) || this.boss.zbDeathExplodeAtMs > 0)) {
            out.push(this.buildBossState(this.boss));
        }
        // Люди и босс (живой или горящий до взрыва — одна запись на BOSS_ID), затем живые зомби, а трупы зомби — в конце
        // (условия alive/corpse взаимоисключающи: ровно 1 запись на слот зомби, бюджет не вытесняет труп вместо живого).
        for (const z of this.zombies) {
            if (z.inWorld && z.hp > 0) out.push(this.buildZombieState(z));
        }
        for (const z of this.zombies) {
            if (!z.inWorld && z.corpseUntilMs > this.lastNowMs) out.push(this.buildZombieState(z));
        }
        return out;
    }

    buildObjectStates(): ObjectState[] {
        const out: ObjectState[] = [];
        for (const obj of this.worldObjects.values()) {
            out.push({
                id: obj.id,
                type: obj.type as ObjectType,
                x: r1(obj.body.position.x),
                y: r1(obj.body.position.y),
                vx: obj.body.isStatic ? 0 : Math.round(obj.body.velocity.x * 60),
                vy: obj.body.isStatic ? 0 : Math.round(obj.body.velocity.y * 60),
                rotation: Math.round(obj.body.angle * 1000) / 1000,
                ...(obj.type === 'weaponBench' && obj.bench
                    ? {
                          upgrade: {
                              weaponId: obj.bench.weaponId,
                              upgraded: obj.bench.upgraded,
                              ...(obj.bench.upgraded ? {} : { readyAtMs: obj.bench.readyAtMs })
                          }
                      }
                    : {}),
                ...(obj.type === 'grenadeBox' && obj.grenadeBoxReadyAtMs > this.lastNowMs + EPS_MS
                    ? { supply: { readyAtMs: obj.grenadeBoxReadyAtMs } }
                    : {})
            });
        }
        for (const bullet of this.projectiles.values()) {
            out.push({
                id: bullet.id,
                type: 'projectile',
                x: r1(bullet.x),
                y: r1(bullet.y),
                vx: Math.round(bullet.dirX * bullet.speedPxPerSec),
                vy: Math.round(bullet.dirY * bullet.speedPxPerSec),
                rotation: r1(Math.atan2(bullet.dirY, bullet.dirX)),
                ...(bullet.upgraded ? { upgraded: true, weaponId: bullet.weaponId } : {})
            });
        }
        for (const g of this.grenades.values()) {
            out.push({
                id: g.id,
                type: 'grenade',
                x: r1(g.x),
                y: r1(g.y),
                vx: Math.round(g.vx),
                vy: Math.round(g.vy),
                rotation: Math.round(g.rotation * 1000) / 1000
            });
        }
        for (const puddle of this.puddles.values()) {
            out.push({
                id: puddle.id,
                type: 'oilPuddle',
                x: r1(puddle.x),
                y: r1(puddle.y),
                vx: 0,
                vy: 0,
                rotation: 0,
                radius: puddle.radius
            });
        }
        for (const scorch of this.scorches.values()) {
            out.push({
                id: scorch.id,
                type: 'scorch',
                x: r1(scorch.x),
                y: r1(scorch.y),
                vx: 0,
                vy: 0,
                rotation: 0,
                radius: scorch.radius
            });
        }
        for (const f of this.fires.values()) {
            out.push({
                id: f.id,
                type: 'fire',
                x: r1(f.x),
                y: r1(f.y),
                vx: 0,
                vy: 0,
                // Стабильный угол по id (без RNG и без изменений во времени): JSON огня неизменен всю жизнь пятна.
                rotation: (hashStringId(f.id) % 6283) / 1000,
                radius: r1(f.radius)
            });
        }
        return out;
    }
}

// FNV-1a 32-bit беззнаковый хэш id для стабильного джиттера бочек/угла огня без вызовов RNG.
function hashStringId(id: string): number {
    let h = 2166136261;
    for (let i = 0; i < id.length; i++) {
        h ^= id.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function pushBoxOutOfWall(box: ColliderShape, wall: ColliderShape): { x: number; y: number } | null {
    if (wall.kind !== 'box') return null;
    const dx = box.x - wall.x;
    const dy = box.y - wall.y;
    // Консервативный AABB без тригонометрии (halfW+halfH ≥ любой проекции повёрнутого бокса): отсекает стены далеко от ящика.
    const reach = box.halfW + box.halfH + wall.halfW + wall.halfH;
    if (Math.abs(dx) > reach || Math.abs(dy) > reach) return null;

    const bc = Math.cos(box.angle);
    const bs = Math.sin(box.angle);
    const wc = Math.cos(wall.angle);
    const ws = Math.sin(wall.angle);
    let minOverlap = Infinity;
    let nx = 0;
    let ny = 0;
    // 4 оси SAT без массивов-кортежей на каждую проверку (те же значения ux/uy и та же формула overlap).
    for (let axis = 0; axis < 4; axis++) {
        let ux: number;
        let uy: number;
        if (axis === 0) {
            ux = bc;
            uy = bs;
        } else if (axis === 1) {
            ux = -bs;
            uy = bc;
        } else if (axis === 2) {
            ux = wc;
            uy = ws;
        } else {
            ux = -ws;
            uy = wc;
        }
        const rb = box.halfW * Math.abs(bc * ux + bs * uy) + box.halfH * Math.abs(-bs * ux + bc * uy);
        const rw = wall.halfW * Math.abs(wc * ux + ws * uy) + wall.halfH * Math.abs(-ws * ux + wc * uy);
        const dist = dx * ux + dy * uy;
        const overlap = rb + rw - Math.abs(dist);
        if (overlap <= 0) return null;
        if (overlap < minOverlap) {
            minOverlap = overlap;
            const sgn = dist >= 0 ? 1 : -1;
            nx = ux * sgn;
            ny = uy * sgn;
        }
    }
    const len = minOverlap + 0.05;
    return { x: nx * len, y: ny * len };
}

// Для боксов — описанный радиус РАЗДУТОГО на BULLET_RADIUS локального бокса (segmentBoxT проверяет halfW+pad, halfH+pad):
// квадратный AABB ±reach вокруг центра содержит эту окружность при любом повороте, включая вершины под 45°.
const OBJECT_BULLET_BROADPHASE_R: Record<PhysicalObjectType, number> = {
    box: Math.hypot(BOX_SIZE / 2 + BULLET_RADIUS, BOX_SIZE / 2 + BULLET_RADIUS),
    bunker: Math.hypot(BUNKER_SIZE / 2 + BULLET_RADIUS, BUNKER_SIZE / 2 + BULLET_RADIUS),
    weaponBench: Math.hypot(WEAPON_BENCH_WIDTH / 2 + BULLET_RADIUS, WEAPON_BENCH_HEIGHT / 2 + BULLET_RADIUS),
    grenadeBox: Math.hypot(GRENADE_BOX_WIDTH / 2 + BULLET_RADIUS, GRENADE_BOX_HEIGHT / 2 + BULLET_RADIUS),
    thinWall: Math.hypot(THIN_WALL_SEGMENT_SIZE / 2 + BULLET_RADIUS, THIN_WALL_SEGMENT_SIZE / 2 + BULLET_RADIUS),
    barrel: BARREL_RADIUS + BULLET_RADIUS,
    oilTank: OIL_TANK_RADIUS + BULLET_RADIUS
};

// Консервативный радиус широкой фазы от центра thinWall с запасом PLAYER_RADIUS (охватывает повёрнутый квадрат и дугу круга).
const THIN_WALL_KNOCKBACK_REACH = PLAYER_RADIUS + Math.hypot(THIN_WALL_SEGMENT_SIZE / 2, THIN_WALL_SEGMENT_SIZE / 2);

function Body_setZeroVelocity(body: Matter.Body): void {
    Matter.Body.setVelocity(body, { x: 0, y: 0 });
    body.force.x = 0;
    body.force.y = 0;
}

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
