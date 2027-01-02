import type { CheatId } from './constants.ts';
import type { WeaponId } from './weapons.ts';

export const PROTOCOL_VERSION = 3;

export interface PlayerState {
    id: string;
    x: number;
    y: number;
    vx: number;
    vy: number;
    rotation: number;
    hp: number;
    isDead: boolean;
    teleportSeq: number;
    /** Zombie boss kind on its players entry (alive or burning dead before exploding); absent from the robot and self. */
    bossKind?: 'zombie';
    /** Live robot boss only (id === BOSS_ID without bossKind): world head angle and world [armL, armR] angles. */
    bossAimAngle?: number;
    bossArmAngles?: [number, number];
}

export interface SelfDashState {
    /** Input seq that actually started the last dash accepted by the server (matches the client's input.seq). */
    seq: number;
    /** Dash movement remaining from the snapshot position in ms (0 on the last dash tick to avoid extrapolating past the end). */
    remainingMs: number;
    /** Remaining server dash cooldown in ms (> 0 when dash is present; omitted outside the cooldown). */
    cooldownMs: number;
}

export interface SelfState extends PlayerState {
    stamina: number;
    weaponId: WeaponId;
    ammo: number;
    reloadRemainingMs: number;
    switchRemainingMs: number;
    respawnRemainingMs: number;
    grenadeAmmo: number;
    upgradedWeaponIds?: WeaponId[];
    benchedWeaponIds?: WeaponId[];
    /** Remaining horde soundtrack/boss respawn lock phase in ms; present only while the phase is active. */
    hordeRemainingMs?: number;
    /** Server-accepted dash and its cooldown; present only during server cooldown (otherwise self has 16 keys). */
    dash?: SelfDashState;
}

export type ObjectType =
    | 'box'
    | 'bunker'
    | 'barrel'
    | 'oilTank'
    | 'thinWall'
    | 'projectile'
    | 'oilPuddle'
    | 'scorch'
    | 'grenade'
    | 'weaponBench'
    | 'fire'
    | 'grenadeBox';

export interface BenchUpgradeState {
    weaponId: WeaponId;
    upgraded: boolean;
    readyAtMs?: number;
}

export interface GrenadeBoxSupplyState {
    readyAtMs: number;
}

export interface ObjectState {
    id: string;
    type: ObjectType;
    x: number;
    y: number;
    vx: number;
    vy: number;
    rotation: number;
    radius?: number;
    upgraded?: boolean;
    weaponId?: WeaponId;
    upgrade?: BenchUpgradeState;
    /** Only on grenadeBox during its shared cooldown; absent when ready (JSON remains stable during each phase). */
    supply?: GrenadeBoxSupplyState;
}

export interface PlayerShotEvent {
    type: 'playerShot';
    playerId: string;
    weaponId: WeaponId;
    x: number;
    y: number;
    angle: number;
    upgraded?: boolean;
}

export interface PlayerDamagedEvent {
    type: 'playerDamaged';
    id: string;
    damage: number;
    x: number;
    y: number;
}

export type BossAttackKind = 'jabL' | 'jabR' | 'hookL' | 'hookR' | 'lunge' | 'bull';

export interface ExplosionEvent {
    type: 'explosion';
    id: string;
    kind: 'barrel' | 'oilTank' | 'grenade' | 'blood';
    x: number;
    y: number;
    radius: number;
    /** Only for a zombie boss explosion of kind 'blood': body angle at explosion (for detached limbs on the client). */
    angle?: number;
}

export interface ZombieAttackEvent {
    type: 'zombieAttack';
    id: string;
    x: number;
    y: number;
    angle: number;
    /** Zombie boss only (id BOSS_ID): attack kind; ordinary zombies send zombieAttack without this field. */
    attackKind?: BossAttackKind;
}

export type ImpactSurface = 'flesh' | 'metal' | 'wood' | 'concrete';

export interface ImpactEvent {
    type: 'impact';
    id: string;
    x: number;
    y: number;
    surface: ImpactSurface;
    // Optional only for a rifle+ body penetration (surface 'flesh'): bullet travel angle for the blood spray.
    pierce?: true;
    angle?: number;
    /** Only for a bullet hit on the live zombie boss (id BOSS_ID, surface 'flesh'): actual bullet damage. */
    damage?: number;
}

export interface ZombieAggroEvent {
    type: 'zombieAggro';
    id: string;
    x: number;
    y: number;
}

export type GameEvent =
    | PlayerShotEvent
    | PlayerDamagedEvent
    | ExplosionEvent
    | ZombieAttackEvent
    | ImpactEvent
    | ZombieAggroEvent;

export type ClientCommand =
    | { type: 'hello'; sessionToken?: string; coopGroup?: string }
    | {
          type: 'input';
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
    | { type: 'reload' }
    | { type: 'switchWeapon'; weaponId: WeaponId }
    | { type: 'respawn' }
    | { type: 'grenadeStart' }
    | { type: 'grenadeEnd' }
    | { type: 'interact' }
    | { type: 'cheat'; cheat: CheatId; enabled: boolean };

export interface WelcomeMessage {
    v: typeof PROTOCOL_VERSION;
    type: 'welcome';
    id: string;
    sessionToken: string;
}

export interface ServerTickStats {
    p95Ms: number;
    p99Ms: number;
}

export interface SnapshotMessage {
    v: typeof PROTOCOL_VERSION;
    type: 'snapshot';
    baseline: boolean;
    tick: number;
    serverTimeMs: number;
    self: SelfState;
    players: PlayerState[];
    objects: ObjectState[];
    removedPlayers: string[];
    removedObjects: string[];
    events: GameEvent[];
    /** Echo of the recipient's last input.seq applied by the server, for client RTT calculation. */
    ackInputSeq?: number;
    /** P95/P99 server main-thread duration (simulation steps and broadcasts) over a rolling 5 minutes. */
    serverStats?: ServerTickStats;
}

export type ServerMessage = WelcomeMessage | SnapshotMessage;

export interface InputPayload {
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
