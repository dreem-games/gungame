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
    RESPAWN_DELAY_MS,
    SCORCH_RADIUS,
    SCORCH_TTL_MS,
    STEP_MS,
    STEP_SECONDS,
    STAMINA_MAX,
    SWITCH_DELAY_MS,
    THIN_WALL_HP,
    THIN_WALL_SEGMENT_SIZE,
    WORLD_SIZE,
    clampViewRadius,
    explosionDamageAt
} from '../shared/constants.ts';
import {
    borderWallShapes,
    bulletSpawnPoint,
    colliderFromRecord,
    collidersOverlap,
    makeBoxShape,
    makeCircleShape,
    muzzlePosition,
    resolveCircle,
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
import { START_WEAPON, WEAPONS, sampleSpreadRad, type WeaponId } from '../shared/weapons.ts';

import { chooseSpawn, defaultRespawnMs, generateMap, type PhysicalObjectType, type SpawnTemplate } from './mapGen.ts';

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
}

export interface WorldObject {
    id: string;
    type: PhysicalObjectType;
    body: Matter.Body;
    health: number;
    template: SpawnTemplate;
    inWorld: boolean;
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
}

export interface TimedCircleEffect {
    id: string;
    x: number;
    y: number;
    radius: number;
    expiresAtMs: number;
}

interface HitCandidate {
    targetId: string;
    t: number;
    kind: 'box' | 'bunker' | 'barrel' | 'oilTank' | 'thinWall' | 'player' | 'border';
    object?: WorldObject;
    player?: ServerPlayer;
}

function r1(value: number): number {
    return Math.round(value * 10) / 10;
}

export interface WorldOptions {
    seed?: number;
    mapSeed?: number;
    worldSize?: number;
}

export class World {
    readonly engine: Matter.Engine;
    readonly worldSize: number;
    rng: () => number;
    tick = 0;
    lastNowMs = 0;
    players = new Map<string, ServerPlayer>();
    readonly worldObjects = new Map<string, WorldObject>();
    readonly spawnTemplates: SpawnTemplate[] = [];
    readonly respawning = new Map<string, { template: SpawnTemplate; respawnAtMs: number }>();
    readonly puddles = new Map<string, TimedCircleEffect>();
    readonly scorches = new Map<string, TimedCircleEffect>();
    readonly projectiles = new Map<string, ServerProjectile>();
    nextObjectSeq = 0;
    nextProjectileSeq = 0;
    shotsFired = 0;
    private events: GameEvent[] = [];
    private readonly explosionQueue: { barrelId: string; explodeAtMs: number }[] = [];
    private readonly scheduledExplosionIds = new Set<string>();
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
            wantWeapon: null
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
        return chooseSpawn(this.spawnSpots(), enemyPositions, this.physicalColliderShapes(), this.worldSize, this.rng);
    }

    spawnSpots(): readonly Point2D[] {
        return MAP_DATA.spawns;
    }

    setConnected(player: ServerPlayer, connected: boolean): void {
        if (connected) {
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
            player.input.moveX = 0;
            player.input.moveY = 0;
            player.input.running = false;
            player.input.trigger = false;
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

    queueSwitchWeapon(player: ServerPlayer, weaponId: WeaponId): void {
        if (player.connected && !player.isDead) player.wantWeapon = weaponId;
    }

    queueRespawn(player: ServerPlayer): void {
        if (player.connected) player.wantRespawn = true;
    }

    damagePlayer(player: ServerPlayer, damage: number, nowMs: number = this.lastNowMs): void {
        if (!player.connected || player.isDead || !player.inWorld || damage <= 0) return;
        player.hp = Math.max(0, player.hp - damage);
        player.lastDamageAtMs = nowMs;
        player.nextRegenAtMs = nowMs + HEALTH_REGEN_DELAY_MS + HEALTH_REGEN_INTERVAL_MS;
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
        player.corpseRotation = player.body.angle;
        player.knockback = { x: 0, y: 0 };
        player.dashUntilMs = 0;
        player.dashQueued = false;
        player.reloadUntilMs = 0;
        player.reloadForWeapon = null;
        player.wantReload = false;
        player.wantWeapon = null;
        player.input.moveX = 0;
        player.input.moveY = 0;
        player.input.running = false;
        player.input.trigger = false;
        Body_setZeroVelocity(player.body);
        if (player.inWorld) {
            Matter.Composite.remove(this.engine.world, player.body);
            player.inWorld = false;
        }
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
            if (!player.isDead && nextWeapon !== player.selectedWeapon && WEAPONS[nextWeapon]) {
                player.selectedWeapon = nextWeapon;
                player.reloadUntilMs = 0;
                player.reloadForWeapon = null;
                player.switchUntilMs = nowMs + SWITCH_DELAY_MS;
                player.nextFireAtMs = Math.max(player.nextFireAtMs, nowMs + SWITCH_DELAY_MS);
            }
        }
        if (player.wantReload) {
            player.wantReload = false;
            this.startReloadIfNeeded(player, nowMs, true);
        }
        if (player.wantRespawn) {
            player.wantRespawn = false;
            if (player.isDead && player.connected && nowMs + EPS_MS >= player.respawnAtMs) {
                this.respawnPlayer(player, nowMs);
            }
        }
    }

    private startReloadIfNeeded(player: ServerPlayer, nowMs: number, manual: boolean): void {
        if (player.isDead || player.reloadUntilMs > 0) return;
        const spec = WEAPONS[player.selectedWeapon];
        const ammo = player.ammoByWeapon[player.selectedWeapon];
        if (ammo >= spec.maxAmmo) return;
        if (!manual && ammo !== 0) return;
        player.reloadUntilMs = nowMs + spec.reloadMs;
        player.reloadForWeapon = player.selectedWeapon;
    }

    private completeReloadIfDue(player: ServerPlayer, nowMs: number): void {
        if (player.reloadUntilMs > 0 && nowMs + EPS_MS >= player.reloadUntilMs) {
            const weapon = player.reloadForWeapon;
            if (weapon !== null) player.ammoByWeapon[weapon] = WEAPONS[weapon].maxAmmo;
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
        player.reloadUntilMs = 0;
        player.reloadForWeapon = null;
        player.nextFireAtMs = nowMs;
        player.switchUntilMs = 0;
        player.dashUntilMs = 0;
        player.dashReadyAtMs = nowMs;
        player.input.trigger = false;
        player.dashQueued = false;
        player.lastDamageAtMs = -Infinity;
        player.nextRegenAtMs = Number.POSITIVE_INFINITY;
    }

    private updatePlayerWeapons(player: ServerPlayer, nowMs: number): void {
        this.completeReloadIfDue(player, nowMs);
        if (player.reloadUntilMs === 0 && player.ammoByWeapon[player.selectedWeapon] === 0) {
            this.startReloadIfNeeded(player, nowMs, false);
        }
        if (!player.input.trigger || player.isDead) return;
        const spec = WEAPONS[player.selectedWeapon];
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
                ignoreIds: start.ignoreIds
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
            angle: aimAngle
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
        this.constrainObjectsToArena();

        this.stepBullets(dtSeconds, time, prevPositions);
        this.processExplosions(time);

        for (const obj of Array.from(this.worldObjects.values())) {
            if (obj.type === 'oilTank' && obj.health <= 0) this.ruptureQueue.add(obj.id);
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

    private stepBullets(dtSeconds: number, nowMs: number, prevPositions: Map<number, { x: number; y: number }>): void {
        for (const bullet of Array.from(this.projectiles.values())) {
            if (!this.projectiles.has(bullet.id)) continue;
            const nx = bullet.x + bullet.dirX * bullet.speedPxPerSec * dtSeconds;
            const ny = bullet.y + bullet.dirY * bullet.speedPxPerSec * dtSeconds;
            let stopped = false;
            const hits: HitCandidate[] = [];

            for (const wall of this.staticBorderShapes) {
                const t = segmentShapeT(wall, bullet.x, bullet.y, nx, ny, BULLET_RADIUS);
                if (t !== null) hits.push({ targetId: wall.id, t, kind: 'border' });
            }

            for (const obj of this.worldObjects.values()) {
                if (!obj.inWorld) continue;
                if (bullet.ignoreIds?.has(obj.id)) continue;
                if (bullet.piercing && obj.type === 'thinWall' && bullet.hitIds.has(obj.id)) continue;
                const prev = prevPositions.get(obj.body.id) ?? obj.body.position;
                const next = obj.body.position;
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

            for (const player of this.players.values()) {
                if (!player.connected || player.isDead || !player.inWorld || player.id === bullet.ownerId) continue;
                const prev = prevPositions.get(player.body.id) ?? player.body.position;
                const next = player.body.position;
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

            hits.sort((a, b) => a.t - b.t || a.targetId.localeCompare(b.targetId));

            for (const hit of hits) {
                if (hit.kind === 'border' || hit.kind === 'box' || hit.kind === 'bunker') {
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

            if (stopped) {
                this.projectiles.delete(bullet.id);
            } else {
                bullet.x = nx;
                bullet.y = ny;
                bullet.ttlSec -= dtSeconds;
                if (bullet.ttlSec <= 0) this.projectiles.delete(bullet.id);
            }
        }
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

        for (const obj of Array.from(this.worldObjects.values())) {
            if (!obj.inWorld || obj.id === id || obj.type === 'bunker') continue;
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
        return {
            ...this.buildPlayerState(player),
            stamina: Math.round(player.stamina * 100) / 100,
            weaponId: player.selectedWeapon,
            ammo: player.ammoByWeapon[player.selectedWeapon],
            reloadRemainingMs: player.reloadUntilMs > nowMs ? Math.round(player.reloadUntilMs - nowMs) : 0,
            switchRemainingMs: player.switchUntilMs > nowMs ? Math.round(player.switchUntilMs - nowMs) : 0,
            respawnRemainingMs: player.isDead && player.respawnAtMs > nowMs ? Math.round(player.respawnAtMs - nowMs) : 0
        };
    }

    buildPlayerStates(): PlayerState[] {
        const out: PlayerState[] = [];
        for (const player of this.players.values()) {
            if (player.connected) out.push(this.buildPlayerState(player));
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
                rotation: Math.round(obj.body.angle * 1000) / 1000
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
                rotation: r1(Math.atan2(bullet.dirY, bullet.dirX))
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
