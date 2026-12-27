import Matter from 'matter-js';

import {
    BARREL_CHAIN_DELAY_MS,
    BARREL_HP,
    BARREL_MASS,
    BARREL_RADIUS,
    BARREL_RESPAWN_MIN_PLAYER_DIST,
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
    BULLET_RADIUS,
    BULLET_TTL_SEC,
    BUNKER_SIZE,
    BOX_HP,
    BOX_MASS,
    BOX_SIZE,
    DASH_COOLDOWN_MS,
    DASH_DURATION_MS,
    DASH_STAMINA_COST,
    DEFAULT_VIEW_RADIUS,
    EXPLOSION_VISUAL_RADIUS,
    GRENADE_AMMO_COUNT,
    GRENADE_ARM_MS,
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
    HEALTH_REGEN_AMOUNT,
    HEALTH_REGEN_DELAY_MS,
    HEALTH_REGEN_INTERVAL_MS,
    KNOCKBACK_DECAY_PER_SEC,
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
    THIN_WALL_SEGMENT_SIZE,
    TICK_HZ,
    WEAPON_BENCH_HEIGHT,
    WEAPON_BENCH_INTERACT_RANGE,
    WEAPON_BENCH_UPGRADE_MS,
    WEAPON_BENCH_WIDTH,
    WORLD_SIZE,
    clampViewRadius,
    explosionDamageAt,
    grenadeThrowSpeedPxPerSec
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
    computeMoveSpeedPxPerSec,
    isSlowedAt,
    normalizeMove,
    stepStamina
} from '../shared/movement.ts';
import type { GameEvent, ObjectState, ObjectType, PlayerState, SelfState } from '../shared/protocol.ts';
import { mulberry32 } from '../shared/rng.ts';
import { START_WEAPON, WEAPON_IDS, WEAPONS, sampleSpreadRad, weaponSpecFor, type WeaponId } from '../shared/weapons.ts';

import {
    createBossAiState,
    retargetBossOnHit,
    stepBossAi,
    type BossAiState,
    type BossShotIntent,
    type BossTargetState
} from './bossAi.ts';
import {
    chooseBossSpawn,
    chooseSpawn,
    defaultRespawnMs,
    generateMap,
    type PhysicalObjectType,
    type SpawnTemplate
} from './mapGen.ts';

const EPS_MS = 1e-4;

export interface ServerInput {
    seq: number;
    moveX: number;
    moveY: number;
    aimAngle: number;
    running: boolean;
    trigger: boolean;
    dash: boolean;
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
    lastInputSeq: number;
    dashQueued: boolean;
    dashUntilMs: number;
    dashReadyAtMs: number;
    dashDir: { x: number; y: number };
    knockback: { x: number; y: number };
    selectedWeapon: WeaponId;
    ammoByWeapon: Record<WeaponId, number>;
    reloadUntilMs: number;
    reloadForWeapon: WeaponId | null;
    nextFireAtMs: number;
    switchUntilMs: number;
    respawnAtMs: number;
    lastDamageAtMs: number;
    nextRegenAtMs: number;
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
    knockback: Point2D;
    ai: BossAiState;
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
        | 'weaponBench';
    object?: WorldObject;
    player?: ServerPlayer;
    boss?: ServerBoss;
    shape?: ColliderShape;
}

function r1(value: number): number {
    return Math.round(value * 10) / 10;
}

export interface WorldOptions {
    seed?: number;
    mapSeed?: number;
    worldSize?: number;
    bossCount?: 0 | 1;
}

export class World {
    readonly engine: Matter.Engine;
    readonly worldSize: number;
    rng: () => number;
    tick = 0;
    lastNowMs = 0;
    players = new Map<string, ServerPlayer>();
    boss: ServerBoss | null = null;
    readonly worldObjects = new Map<string, WorldObject>();
    readonly spawnTemplates: SpawnTemplate[] = [];
    readonly respawning = new Map<string, { template: SpawnTemplate; respawnAtMs: number }>();
    readonly puddles = new Map<string, TimedCircleEffect>();
    readonly scorches = new Map<string, TimedCircleEffect>();
    readonly projectiles = new Map<string, ServerProjectile>();
    readonly grenades = new Map<string, ServerGrenade>();
    nextObjectSeq = 0;
    nextProjectileSeq = 0;
    nextGrenadeSeq = 0;
    shotsFired = 0;
    private events: GameEvent[] = [];
    private readonly explosionQueue: { barrelId: string; explodeAtMs: number }[] = [];
    private readonly scheduledExplosionIds = new Set<string>();
    private readonly grenadeExplosionQueue: { id: string; explodeAtMs: number }[] = [];
    private readonly scheduledGrenadeIds = new Set<string>();
    private readonly ruptureQueue = new Set<string>();
    private readonly staticBorderShapes: ColliderShape[];

    constructor(options: WorldOptions = {}) {
        this.engine = Matter.Engine.create({
            gravity: { x: 0, y: 0, scale: 0 },
            positionIterations: 8,
            velocityIterations: 6
        });
        this.worldSize = options.worldSize ?? WORLD_SIZE;
        this.rng = mulberry32(options.seed ?? 12345);
        this.staticBorderShapes = borderWallShapes(this.worldSize);
        this.loadInitialMap(options.mapSeed ?? 42);
        if ((options.bossCount ?? 0) > 0) this.boss = this.createBossRecord();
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
            inWorld: true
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
            lastInputSeq: -1,
            dashQueued: false,
            dashUntilMs: 0,
            dashReadyAtMs: 0,
            dashDir: { x: 1, y: 0 },
            knockback: { x: 0, y: 0 },
            selectedWeapon: START_WEAPON,
            ammoByWeapon: {
                rifle: WEAPONS.rifle.maxAmmo,
                assaultRifle: WEAPONS.assaultRifle.maxAmmo,
                shotgun: WEAPONS.shotgun.maxAmmo
            },
            reloadUntilMs: 0,
            reloadForWeapon: null,
            nextFireAtMs: 0,
            switchUntilMs: 0,
            respawnAtMs: 0,
            lastDamageAtMs: -Infinity,
            nextRegenAtMs: Number.POSITIVE_INFINITY,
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
            wantInteract: false
        };
        this.players.set(id, player);
        if (options.connected === false) this.setConnected(player, false);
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
        return chooseSpawn(this.spawnSpots(), enemyPositions, this.physicalColliderShapes(), this.worldSize, this.rng);
    }

    spawnSpots(): readonly Point2D[] {
        return MAP_DATA.spawns;
    }

    setConnected(player: ServerPlayer, connected: boolean): void {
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
            player.dashQueued = false;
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
            player.dashUntilMs = 0;
            Body_setZeroVelocity(player.body);
            if (player.inWorld) {
                Matter.Composite.remove(this.engine.world, player.body);
                player.inWorld = false;
            }
        }
    }

    removePlayer(playerOrId: ServerPlayer | string): void {
        const player = typeof playerOrId === 'string' ? this.players.get(playerOrId) : playerOrId;
        if (!player) return;
        if (player.inWorld) {
            Matter.Composite.remove(this.engine.world, player.body);
            player.inWorld = false;
        }
        this.players.delete(player.id);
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
        if (input.dash) player.dashQueued = true;
        if (input.viewRadius !== undefined && Number.isFinite(input.viewRadius)) {
            player.viewRadius = clampViewRadius(input.viewRadius);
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

    damagePlayer(player: ServerPlayer, damage: number, nowMs: number = this.lastNowMs): void {
        if (!player.connected || player.isDead || !player.inWorld || damage <= 0) return;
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
        player.dashUntilMs = 0;
        player.dashQueued = false;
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

    damageBoss(damage: number, nowMs: number = this.lastNowMs): void {
        const boss = this.boss;
        if (!boss || !boss.inWorld || boss.hp <= 0 || damage <= 0) return;
        boss.hp = Math.max(0, boss.hp - damage);
        if (boss.hp <= 0) this.killBoss(nowMs);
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
            hp: BOSS_MAX_HP,
            inWorld: false,
            everSpawned: false,
            lifeSeq: 0,
            teleportSeq: 0,
            respawnAtMs: 0,
            knockback: { x: 0, y: 0 },
            ai: createBossAiState(0)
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

    private spawnBossBody(nowMs: number): void {
        const boss = this.boss;
        if (!boss || boss.inWorld) return;
        const obstacles = this.physicalColliderShapes();
        const players = this.collectBossTargets().map((t) => ({ x: t.x, y: t.y }));
        const point = chooseBossSpawn(this.spawnSpots(), players, obstacles, this.worldSize, this.rng);
        const safe = resolveCircle(point.x, point.y, BOSS_RADIUS, [], this.worldSize);
        Matter.Body.setPosition(boss.body, { x: safe.x, y: safe.y });
        Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });
        boss.body.force.x = 0;
        boss.body.force.y = 0;
        Matter.Body.setAngle(boss.body, 0);
        Matter.Composite.add(this.engine.world, boss.body);
        boss.inWorld = true;
        boss.everSpawned = true;
        boss.hp = BOSS_MAX_HP;
        boss.knockback = { x: 0, y: 0 };
        boss.teleportSeq += 1;
        boss.respawnAtMs = 0;
        boss.ai = createBossAiState(nowMs);
    }

    private stepBoss(dtSeconds: number, nowMs: number): void {
        const boss = this.boss;
        if (!boss) return;
        if (!boss.inWorld) {
            if (!boss.everSpawned || nowMs + EPS_MS >= boss.respawnAtMs) this.spawnBossBody(nowMs);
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
    }

    private applyBlastToBoss(center: Point2D, blastRadius: number, pushRadius: number, nowMs: number): void {
        const boss = this.boss;
        if (!boss || !boss.inWorld || boss.hp <= 0) return;
        const dx = boss.body.position.x - center.x;
        const dy = boss.body.position.y - center.y;
        const dist = Math.hypot(dx, dy);
        if (dist < pushRadius) {
            const ux = dist > 1e-6 ? dx / dist : 1;
            const uy = dist > 1e-6 ? dy / dist : 0;
            const knock = BLAST_KNOCKBACK_SPEED * (1 - dist / pushRadius) * BOSS_KNOCKBACK_FACTOR;
            boss.knockback.x += ux * knock;
            boss.knockback.y += uy * knock;
        }
        if (dist < blastRadius) {
            const dmg = explosionDamageAt(dist, blastRadius);
            if (dmg > 0) this.damageBoss(dmg, nowMs);
        }
    }

    private buildBossState(boss: ServerBoss): PlayerState {
        return {
            id: BOSS_ID,
            x: r1(boss.body.position.x),
            y: r1(boss.body.position.y),
            vx: Math.round(boss.body.velocity.x * TICK_HZ),
            vy: Math.round(boss.body.velocity.y * TICK_HZ),
            rotation: Math.round(boss.body.angle * 1000) / 1000,
            hp: Math.max(1, Math.ceil((boss.hp * 100) / BOSS_MAX_HP)),
            isDead: false,
            teleportSeq: boss.teleportSeq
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

    private startReloadIfNeeded(player: ServerPlayer, nowMs: number, manual: boolean): void {
        if (player.isDead || player.reloadUntilMs > 0) return;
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
        const point = this.pickSpawnPoint(player);
        Matter.Body.setPosition(player.body, { x: point.x, y: point.y });
        Matter.Body.setAngle(player.body, player.input.aimAngle);
        Body_setZeroVelocity(player.body);
        player.body.force.x = 0;
        player.body.force.y = 0;
        if (!player.inWorld) {
            Matter.Composite.add(this.engine.world, player.body);
            player.inWorld = true;
        }
        player.hp = 100;
        player.stamina = STAMINA_MAX;
        player.isDead = false;
        player.knockback = { x: 0, y: 0 };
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
        player.switchUntilMs = 0;
        player.dashUntilMs = 0;
        player.dashReadyAtMs = nowMs;
        player.input.trigger = false;
        player.consumedTriggerPressSeq = player.triggerPressSeq;
        player.dashQueued = false;
        player.lastDamageAtMs = -Infinity;
        player.nextRegenAtMs = Number.POSITIVE_INFINITY;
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
        this.completeReloadIfDue(player, nowMs);
        if (player.reloadUntilMs === 0 && player.ammoByWeapon[player.selectedWeapon] === 0) {
            this.startReloadIfNeeded(player, nowMs, false);
        }
        if (!triggerActive || player.isDead) return;
        if (
            player.reloadUntilMs > 0 ||
            nowMs + EPS_MS < player.switchUntilMs ||
            nowMs + EPS_MS < player.nextFireAtMs ||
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
                damage: spec.damage,
                piercing: spec.piercing,
                ttlSec: BULLET_TTL_SEC,
                hitIds: new Set<string>(),
                ignoreIds: start.ignoreIds,
                ...(isUpgraded ? { upgraded: true } : {}),
                ...(isUpgraded && spec.ricochet ? { ricochetsLeft: 1 } : {})
            });
        }

        player.ammoByWeapon[player.selectedWeapon] -= 1;
        player.nextFireAtMs = nowMs + spec.fireIntervalMs;
        this.shotsFired += 1;
        this.events.push({
            type: 'playerShot',
            playerId: player.id,
            weaponId: player.selectedWeapon,
            x: r1(muzzle.x),
            y: r1(muzzle.y),
            angle: aimAngle,
            ...(isUpgraded ? { upgraded: true } : {})
        });
        if (player.ammoByWeapon[player.selectedWeapon] === 0) {
            this.startReloadIfNeeded(player, nowMs, false);
        }
    }

    private updatePlayerMotion(player: ServerPlayer, dtSeconds: number, nowMs: number): void {
        const move = normalizeMove(player.input.moveX, player.input.moveY);
        const moving = Math.hypot(move.x, move.y) > 1e-6;
        const isDashing = nowMs + EPS_MS < player.dashUntilMs;

        player.stamina = stepStamina(player.stamina, {
            dtSeconds,
            running: player.input.running,
            moving,
            isDashing
        });

        if (player.dashQueued) {
            player.dashQueued = false;
            if (!isDashing && player.stamina >= DASH_STAMINA_COST && nowMs + EPS_MS >= player.dashReadyAtMs) {
                player.stamina = Math.max(0, player.stamina - DASH_STAMINA_COST);
                player.dashUntilMs = nowMs + DASH_DURATION_MS;
                player.dashReadyAtMs = nowMs + DASH_COOLDOWN_MS;
                const dashDir = moving
                    ? move
                    : { x: Math.cos(player.input.aimAngle), y: Math.sin(player.input.aimAngle) };
                player.dashDir = dashDir;
            }
        }

        const dashingNow = nowMs + EPS_MS < player.dashUntilMs;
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
        const time = this.lastNowMs;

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
        for (const obj of this.worldObjects.values()) {
            if (obj.inWorld) {
                prevPositions.set(obj.body.id, { x: obj.body.position.x, y: obj.body.position.y });
            }
        }

        Matter.Engine.update(this.engine, STEP_MS);

        for (const player of this.players.values()) {
            if (!player.connected || player.isDead || !player.inWorld) continue;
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
        this.constrainObjectsToArena();

        this.stepGrenades(dtSeconds, time);
        this.stepBullets(dtSeconds, time, prevPositions);
        this.processExplosions(time);
        this.processGrenadeExplosions(time);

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
            if (!player.connected || player.isDead) continue;
            player.knockback.x *= decay;
            player.knockback.y *= decay;
            if (Math.hypot(player.knockback.x, player.knockback.y) < 5) {
                player.knockback.x = 0;
                player.knockback.y = 0;
            }
            if (player.hp < 100) {
                while (time + EPS_MS >= player.nextRegenAtMs && player.hp < 100) {
                    player.hp = Math.min(100, player.hp + HEALTH_REGEN_AMOUNT);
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
                for (let pass = 0; pass < 4; pass++) {
                    for (const wall of this.staticBorderShapes) {
                        const push = pushBoxOutOfWall(
                            makeBoxShape(obj.id, px, py, BOX_SIZE / 2, BOX_SIZE / 2, obj.body.angle),
                            wall
                        );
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

        for (const [templateId, entry] of Array.from(this.respawning.entries())) {
            if (nowMs + EPS_MS < entry.respawnAtMs) continue;
            const tooCloseToPlayer =
                entry.template.type === 'barrel' &&
                playerShapes.some(
                    (p) => Math.hypot(p.x - entry.template.x, p.y - entry.template.y) < BARREL_RESPAWN_MIN_PLAYER_DIST
                );
            const occupied = tooCloseToPlayer || this.spotOccupied(entry.template, allShapes);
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
            if (collidersOverlap(preview, shape, 2)) return true;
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
                    if (hit.kind === 'grenade') {
                        this.explodeGrenade(hit.targetId, nowMs);
                        stopped = true;
                        break;
                    }
                    if (
                        hit.kind === 'border' ||
                        hit.kind === 'box' ||
                        hit.kind === 'bunker' ||
                        hit.kind === 'weaponBench'
                    ) {
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'barrel' && hit.object) {
                        if (this.worldObjects.has(hit.object.id)) {
                            this.queueExplosion(hit.object.id, nowMs);
                        }
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'oilTank' && hit.object) {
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
                        this.damagePlayer(target, bullet.damage, nowMs);
                        stopped = true;
                        break;
                    }
                    if (hit.kind === 'boss' && hit.boss) {
                        const target = hit.boss;
                        if (!target.inWorld || target.hp <= 0 || bullet.ownerId === BOSS_ID) continue;
                        this.damageBoss(bullet.damage, nowMs);
                        if (target.inWorld) {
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
                    if (hit.kind === 'thinWall' && hit.object) {
                        if (bullet.hitIds.has(hit.object.id) || !this.worldObjects.has(hit.object.id)) continue;
                        bullet.hitIds.add(hit.object.id);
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

        for (const wall of this.staticBorderShapes) {
            const t = segmentShapeT(wall, bullet.x, bullet.y, nx, ny, BULLET_RADIUS);
            if (t !== null) hits.push({ targetId: wall.id, t, kind: 'border', shape: wall });
        }

        for (const obj of this.worldObjects.values()) {
            if (!obj.inWorld) continue;
            if (bullet.ignoreIds?.has(obj.id)) continue;
            if (bullet.piercing && obj.type === 'thinWall' && bullet.hitIds.has(obj.id)) continue;
            const basePrev = prevPositions.get(obj.body.id) ?? obj.body.position;
            const next = obj.body.position;
            const prev =
                tStartFrac === 0
                    ? basePrev
                    : {
                          x: basePrev.x + (next.x - basePrev.x) * tStartFrac,
                          y: basePrev.y + (next.y - basePrev.y) * tStartFrac
                      };
            const t = intersectLocalShape(
                bullet.x - prev.x,
                bullet.y - prev.y,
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
            if (!obj.inWorld || obj.type === 'bunker' || obj.type === 'weaponBench') continue;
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
            if (!obj.inWorld || obj.id === sourceId || obj.type === 'bunker' || obj.type === 'weaponBench') continue;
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
            ...(benchedIds.length > 0 ? { benchedWeaponIds: benchedIds } : {})
        };
    }

    buildPlayerStates(): PlayerState[] {
        const out: PlayerState[] = [];
        for (const player of this.players.values()) {
            if (player.connected) out.push(this.buildPlayerState(player));
        }
        if (this.boss && this.boss.inWorld && this.boss.hp > 0) out.push(this.buildBossState(this.boss));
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
        return out;
    }
}

function pushBoxOutOfWall(box: ColliderShape, wall: ColliderShape): { x: number; y: number } | null {
    if (wall.kind !== 'box') return null;
    const bc = Math.cos(box.angle);
    const bs = Math.sin(box.angle);
    const wc = Math.cos(wall.angle);
    const ws = Math.sin(wall.angle);
    const dx = box.x - wall.x;
    const dy = box.y - wall.y;
    const axes: ReadonlyArray<readonly [number, number]> = [
        [bc, bs],
        [-bs, bc],
        [wc, ws],
        [-ws, wc]
    ];
    let minOverlap = Infinity;
    let nx = 0;
    let ny = 0;
    for (const [ux, uy] of axes) {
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
