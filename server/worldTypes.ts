import type Matter from 'matter-js';

import type { CheatFlags, CheatId } from '../shared/constants.ts';
import type { ColliderShape } from '../shared/geometry.ts';
import type { Point2D } from '../shared/mapData.ts';
import type { WeaponId } from '../shared/weapons.ts';

import type { BossAiState } from './bossAi.ts';
import type { PhysicalObjectType, SpawnTemplate } from './mapGen.ts';
import type { ZombieAiState } from './zombieAi.ts';
import type { ZombieBossAiState } from './zombieBossAi.ts';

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
    // Server-only state (not serialized): whether the client sent a finite input.viewRadius and the wait start in step nowMs.
    hasViewRadiusInput: boolean;
    viewRadiusWaitStartMs: number | null;
    lastInputSeq: number;
    // Input packet with dash:true awaiting a tick (captures dash direction/seq rather than a later input).
    dashQueued: ServerInput | null;
    // seq of the last input processed by a completed simulation tick (echoed as ackInputSeq without getting ahead of the tick).
    tickAckInputSeq: number;
    // Input seq of the last dash accepted by the server (for self.dash during cooldown).
    lastDashSeq: number;
    dashUntilMs: number;
    // Dash started outside fire: the player takes no fire damage until dashUntilMs (server only, not serialized).
    dashFireImmuneUntilMs: number;
    dashReadyAtMs: number;
    dashDir: { x: number; y: number };
    knockback: { x: number; y: number };
    // Server window (nowMs) after knockback/clamping at thinWall: the boss body must not push the player through between impulses.
    thinWallGuardUntilMs: number;
    selectedWeapon: WeaponId;
    ammoByWeapon: Record<WeaponId, number>;
    reloadUntilMs: number;
    reloadForWeapon: WeaponId | null;
    nextFireAtMs: number;
    // Last shot time in any mode (server only, not serialized): protects infiniteAmmo against toggling between ticks.
    lastShotAtMs: number;
    // Expiration of the cheat cooldown after infiniteAmmo cancels reload/refills the magazine (-Infinity outside the cheat, not serialized).
    cheatFireLockUntilMs: number;
    switchUntilMs: number;
    respawnAtMs: number;
    lastDamageAtMs: number;
    nextRegenAtMs: number;
    // Last fire patch damage tick (step nowMs): at most once per FIRE_DAMAGE_INTERVAL_MS, server only.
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
    // Server only (not serialized in self/PlayerState): this session's cheats and queued cheat commands until the next tick.
    cheats: CheatFlags;
    pendingCheats: Array<{ cheat: CheatId; enabled: boolean }>;
    // Server only (not serialized): local co-op group from a valid hello, for safe respawn near teammates.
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
    // Accumulated continuous time the barrel has spent in fire (ms); resets to 0 outside fire, not serialized.
    fireBurnMs: number;
    // Grenade box ready time (world-wide cooldown); 0 means ready, serialized only as supply during cooldown.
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
    /** > 0 only while the dead zombie boss burns before exploding; otherwise 0. */
    zbDeathExplodeAtMs: number;
    knockback: Point2D;
    kind: 'robot' | 'zombie'; // Active kind when inWorld or burning as zombie boss ('zombie' until explosion); after explosion, the next spawn's kind.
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

export interface HitCandidate {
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

export interface WorldOptions {
    seed?: number;
    mapSeed?: number;
    worldSize?: number;
    bossCount?: 0 | 1;
    zombieCount?: number;
    autoScaleZombies?: boolean;
    zombieCorpseMs?: number;
}
