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
    /** У записи зомби-босса в players (живой или горящий мёртвый до взрыва): вид зомби-босса; у робота и у self ключа нет. */
    bossKind?: 'zombie';
    /** Только живой робот-босс (id === BOSS_ID без bossKind): мировой угол головы и мировые углы [armL, armR]. */
    bossAimAngle?: number;
    bossArmAngles?: [number, number];
}

export interface SelfDashState {
    /** seq input, с которого сервер реально начал последний принятый рывок (совпадает с input.seq клиента). */
    seq: number;
    /** Остаток движения рывка от позиции снимка в мс (0 на последнем тике рывка, чтобы не экстраполировать за конец дэша). */
    remainingMs: number;
    /** Остаток серверного кулдауна рывка в мс (> 0 — ключ dash присутствует, вне кулдауна ключ опущен). */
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
    /** Остаток фазы саундтрека орды/блока респавна босса в мс; ключ присутствует только пока фаза активна. */
    hordeRemainingMs?: number;
    /** Принятый сервером рывок и его кулдаун; присутствует только пока серверный кулдаун активен (вне его self = 16 ключей). */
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
    /** Только у grenadeBox на общем кулдауне; когда ящик готов, ключа нет (JSON в покое/кулдауне стабилен). */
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
    /** Только у kind 'blood' взрыва зомби-босса: угол корпуса в момент взрыва (для оторванных частей на клиенте). */
    angle?: number;
}

export interface ZombieAttackEvent {
    type: 'zombieAttack';
    id: string;
    x: number;
    y: number;
    angle: number;
    /** Только у зомби-босса (id BOSS_ID): вид удара; обычный зомби шлёт zombieAttack без этого поля. */
    attackKind?: BossAttackKind;
}

export type ImpactSurface = 'flesh' | 'metal' | 'wood' | 'concrete';

export interface ImpactEvent {
    type: 'impact';
    id: string;
    x: number;
    y: number;
    surface: ImpactSurface;
    // Опционально только для пробития тела насквозь винтовкой+ (surface 'flesh'): угол полёта пули для струи крови.
    pierce?: true;
    angle?: number;
    /** Только у попадания пули в живого зомби-босса (id BOSS_ID, surface 'flesh'): реальный урон пули. */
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
    /** Эхо последнего применённого сервером input.seq получателя для расчёта RTT на клиенте. */
    ackInputSeq?: number;
    /** P95/P99 длительности работы главного потока сервера (шаги симуляции и рассылки) за скользящие 5 минут. */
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
