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
