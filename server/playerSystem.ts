import Matter from 'matter-js';

import {
    COOP_GROUP_MAX_MEMBERS,
    DASH_COOLDOWN_MS,
    DASH_DURATION_MS,
    DASH_STAMINA_COST,
    DEFAULT_VIEW_RADIUS,
    GRENADE_AMMO_COUNT,
    HEALTH_MAX,
    HEALTH_REGEN_AMOUNT,
    HEALTH_REGEN_DELAY_MS,
    HEALTH_REGEN_INTERVAL_MS,
    KNOCKBACK_DECAY_PER_SEC,
    KNOCKBACK_MIN_SPEED,
    PLAYER_MASS,
    PLAYER_RADIUS,
    RESPAWN_DELAY_MS,
    STAMINA_MAX,
    THIN_WALL_KNOCKBACK_GUARD_MS,
    THIN_WALL_SEGMENT_SIZE,
    TICK_HZ,
    createDefaultCheatFlags,
    isCheatId
} from '../shared/constants.ts';
import type { CheatId } from '../shared/constants.ts';
import { colliderFromRecord, resolveCircle, segmentShapeT } from '../shared/geometry.ts';
import { MAP_DATA } from '../shared/mapData.ts';
import type { Point2D } from '../shared/mapData.ts';
import {
    computeDashDirection,
    computeMoveSpeedPxPerSec,
    isSlowedAt,
    normalizeMove,
    stepStamina
} from '../shared/movement.ts';
import { START_WEAPON, WEAPON_IDS, WEAPONS, weaponSpecFor } from '../shared/weapons.ts';
import type { WeaponId } from '../shared/weapons.ts';

import { chooseCoopRespawnSafeNear, chooseSpawn } from './mapGen.ts';
import type { ZombieSpawnPlayer } from './mapGen.ts';
import { applyPlayerInput } from './playerActions.ts';
import { r1 } from './snapshot.ts';
import type { SimulationContext } from './worldContext.ts';
import type { ServerInput, ServerPlayer } from './worldTypes.ts';

const EPS_MS = 1e-4;

export class PlayerSystem {
    private readonly ctx: SimulationContext;
    players = new Map<string, ServerPlayer>();

    constructor(ctx: SimulationContext) {
        this.ctx = ctx;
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
        Matter.Composite.add(this.ctx.engine.world, body);
        const player: ServerPlayer = {
            id,
            body,
            hp: HEALTH_MAX,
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
        this.ctx.syncEnemyHpScale();
        return player;
    }

    private pickSpawnPoint(self: ServerPlayer | null): Point2D {
        const enemyPositions: Point2D[] = [];
        for (const other of this.players.values()) {
            if (other !== self && other.connected && !other.isDead && other.inWorld) {
                enemyPositions.push({ x: other.body.position.x, y: other.body.position.y });
            }
        }
        if (this.ctx.bosses.boss && this.ctx.bosses.boss.inWorld) {
            enemyPositions.push({ x: this.ctx.bosses.boss.body.position.x, y: this.ctx.bosses.boss.body.position.y });
        }
        for (const z of this.ctx.hordes.zombies) {
            if (z.inWorld) enemyPositions.push({ x: z.body.position.x, y: z.body.position.y });
        }
        return chooseSpawn(
            this.spawnSpots(),
            enemyPositions,
            this.ctx.mapObjects.physicalColliderShapes(),
            this.ctx.worldSize,
            this.ctx.rng,
            this.collectSpawnViewers(self ?? undefined)
        );
    }

    // For a co-op group member (<= COOP_GROUP_MAX_MEMBERS sessions, with a living teammate), find a safe place near teammates
    // (not in a zombie crowd or line of fire). If no living teammates, the group is full or no nearby safe place exists, return null (normal spawn).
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
        for (const z of this.ctx.hordes.zombies) {
            if (z.inWorld) zombies.push({ x: z.body.position.x, y: z.body.position.y });
        }
        const boss =
            this.ctx.bosses.boss && this.ctx.bosses.boss.inWorld
                ? { x: this.ctx.bosses.boss.body.position.x, y: this.ctx.bosses.boss.body.position.y }
                : null;
        return chooseCoopRespawnSafeNear(
            centers,
            avoidPoints,
            this.ctx.mapObjects.physicalColliderShapes(),
            { zombies, boss, shooters },
            this.ctx.worldSize,
            this.ctx.rng
        );
    }

    // Connected clients whose screens may see the spawn point (offline clients cannot). For characters, only living inWorld players;
    // for world objects (includeDead=true), dead players too: their camera remains over the death location for ~2 s until respawn.
    collectSpawnViewers(exclude?: ServerPlayer, includeDead = false): ZombieSpawnPlayer[] {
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
        // A socket/session change resets cheats and pending cheat commands (the client also resets them on welcome).
        player.cheats = createDefaultCheatFlags();
        player.pendingCheats.length = 0;
        player.dashQueued = null;
        player.tickAckInputSeq = -1;
        player.lastShotAtMs = -Infinity;
        player.cheatFireLockUntilMs = -Infinity;
        // On disconnect and reconnect (possibly with a different window), wait for a fresh client viewRadius again.
        if (!connected || !wasConnected) {
            player.hasViewRadiusInput = false;
            player.viewRadiusWaitStartMs = null;
        }
        if (connected) {
            // After disconnect, do not catch up missed intervals: wait the full delay from the last simulation tick.
            if (!player.connected && Number.isFinite(player.nextRegenAtMs)) {
                player.nextRegenAtMs = Math.max(player.nextRegenAtMs, this.ctx.lastNowMs + HEALTH_REGEN_DELAY_MS);
            }
            player.connected = true;
            player.lastInputSeq = -1;
            if (!player.isDead && !player.inWorld) {
                Matter.Composite.add(this.ctx.engine.world, player.body);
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
                Matter.Composite.remove(this.ctx.engine.world, player.body);
                player.inWorld = false;
            }
        }
        this.ctx.syncEnemyHpScale();
    }

    removePlayer(playerOrId: ServerPlayer | string): void {
        const player = typeof playerOrId === 'string' ? this.players.get(playerOrId) : playerOrId;
        if (!player) return;
        if (player.inWorld) {
            Matter.Composite.remove(this.ctx.engine.world, player.body);
            player.inWorld = false;
        }
        this.players.delete(player.id);
        this.ctx.syncEnemyHpScale();
    }

    applyInput(player: ServerPlayer, input: ServerInput & { viewRadius?: number }): void {
        applyPlayerInput(player, input);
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

    // Cheats are available to dead but connected players too (to enable before respawn). The array preserves a batch of commands within one tick.
    queueCheat(player: ServerPlayer, cheat: CheatId, enabled: boolean): void {
        if (player.connected && isCheatId(cheat) && typeof enabled === 'boolean') {
            player.pendingCheats.push({ cheat, enabled });
        }
    }

    damagePlayer(player: ServerPlayer, damage: number, nowMs: number = this.ctx.lastNowMs): void {
        if (!player.connected || player.isDead || !player.inWorld || damage <= 0 || player.cheats.invincible) return;
        player.hp = Math.max(0, player.hp - damage);
        player.lastDamageAtMs = nowMs;
        player.nextRegenAtMs = nowMs + HEALTH_REGEN_DELAY_MS;
        this.ctx.tickEvents.events.push({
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

    killPlayer(player: ServerPlayer, nowMs: number = this.ctx.lastNowMs): void {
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
            Matter.Composite.remove(this.ctx.engine.world, player.body);
            player.inWorld = false;
        }
    }

    connectedHumanCount(): number {
        let count = 0;
        for (const p of this.players.values()) {
            if (p.connected) count += 1;
        }
        return count;
    }

    consumeCommands(player: ServerPlayer, nowMs: number): void {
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
                this.ctx.weapons.applyWeaponSwitch(player, nextWeapon, nowMs);
            }
        }
        if (player.wantReload) {
            player.wantReload = false;
            this.ctx.weapons.startReloadIfNeeded(player, nowMs, true);
        }
        if (player.wantInteract) {
            player.wantInteract = false;
            if (player.connected && !player.isDead && player.inWorld) {
                this.ctx.weapons.handleBenchInteract(player, nowMs);
                this.ctx.explosions.handleGrenadeBoxInteract(player, nowMs);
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
                    this.ctx.explosions.throwGrenade(player, nowMs);
                }
            }
        }
    }

    respawnPlayer(player: ServerPlayer, nowMs: number): void {
        const point = this.pickCoopRespawnPoint(player) ?? this.pickSpawnPoint(player);
        Matter.Body.setPosition(player.body, { x: point.x, y: point.y });
        Matter.Body.setAngle(player.body, player.input.aimAngle);
        Body_setZeroVelocity(player.body);
        player.body.force.x = 0;
        player.body.force.y = 0;
        if (!player.inWorld) {
            Matter.Composite.add(this.ctx.engine.world, player.body);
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

    updatePlayerMotion(player: ServerPlayer, dtSeconds: number, nowMs: number): void {
        const move = normalizeMove(player.input.moveX, player.input.moveY);
        const moving = Math.hypot(move.x, move.y) > 1e-6;
        const isDashing = nowMs + EPS_MS < player.dashUntilMs;

        // Check/deduct dash stamina and start the dash before stepStamina (as in the predictor: no running drain on the starting tick).
        // infiniteStamina keeps stamina full (dashReadyAtMs, the dash cooldown, is unchanged).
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
                player.dashFireImmuneUntilMs = this.ctx.explosions.isInsideFireDamageZone(px, py, nowMs)
                    ? 0
                    : player.dashUntilMs;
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
        const slowed = isSlowedAt(player.body.position.x, player.body.position.y, this.ctx.explosions.puddles.values());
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
        Matter.Body.setVelocity(player.body, { x: velX / TICK_HZ, y: velY / TICK_HZ });
        Matter.Body.setAngle(player.body, player.input.aimAngle);
    }

    constrainAfterPhysics(prevPositions: Map<number, { x: number; y: number }>, time: number): void {
        for (const player of this.players.values()) {
            if (!player.connected || player.isDead || !player.inWorld) continue;
            // Strong knockback outside a dash against thinWall: outside the expanded box, sweep prev→pos (t >= 0 + edge filter below);
            // when pressed inside the expanded box, clamp the normal to the nearest face while preserving tangential pos
            // (no crossing the wall, but sliding along or away from it remains free). Dash and zero knockback are unaffected.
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
                    for (const obj of this.ctx.mapObjects.worldObjects.values()) {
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
                            // Exclude edge contact with the expanded box when running parallel to the wall (preserve sliding).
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
            // Keep the player body within bounds in case of collision tunneling.
            const resolved = resolveCircle(
                player.body.position.x,
                player.body.position.y,
                PLAYER_RADIUS,
                [],
                this.ctx.worldSize
            );
            if (resolved.x !== player.body.position.x || resolved.y !== player.body.position.y) {
                Matter.Body.setPosition(player.body, resolved);
            }
        }
    }

    stepEndOfTickPlayers(dtSeconds: number, time: number): void {
        const decay = Math.exp(-KNOCKBACK_DECAY_PER_SEC * dtSeconds);
        for (const player of this.players.values()) {
            if (!player.connected) continue;
            player.tickAckInputSeq = player.lastInputSeq;
            if (player.isDead) continue;
            player.knockback.x *= decay;
            player.knockback.y *= decay;
            if (Math.hypot(player.knockback.x, player.knockback.y) < KNOCKBACK_MIN_SPEED) {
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
    }
}

// Conservative broadphase radius from the thinWall center plus PLAYER_RADIUS (covers the rotated square and circle arc).
const THIN_WALL_KNOCKBACK_REACH = PLAYER_RADIUS + Math.hypot(THIN_WALL_SEGMENT_SIZE / 2, THIN_WALL_SEGMENT_SIZE / 2);

function Body_setZeroVelocity(body: Matter.Body): void {
    Matter.Body.setVelocity(body, { x: 0, y: 0 });
    body.force.x = 0;
    body.force.y = 0;
}
