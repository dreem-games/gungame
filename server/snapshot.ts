import { BOSS_ID, STEP_MS, TICK_HZ } from '../shared/constants.ts';
import { canonicalAngle } from '../shared/movement.ts';
import type { ObjectState, ObjectType, PlayerState, SelfState } from '../shared/protocol.ts';
import { WEAPON_IDS } from '../shared/weapons.ts';

import type {
    ServerBoss,
    ServerGrenade,
    ServerPlayer,
    ServerProjectile,
    ServerZombie,
    TimedCircleEffect,
    WorldObject
} from './World.ts';

const EPS_MS = 1e-4;

export function r1(value: number): number {
    return Math.round(value * 10) / 10;
}

export function r3Angle(a: number): number {
    return Math.round(canonicalAngle(a) * 1000) / 1000 || 0;
}

export function buildPlayerState(player: ServerPlayer): PlayerState {
    return {
        id: player.id,
        x: r1(player.body.position.x),
        y: r1(player.body.position.y),
        vx: player.connected && !player.isDead ? Math.round(player.body.velocity.x * TICK_HZ) : 0,
        vy: player.connected && !player.isDead ? Math.round(player.body.velocity.y * TICK_HZ) : 0,
        rotation: Math.round((player.isDead ? player.corpseRotation : player.body.angle) * 1000) / 1000,
        hp: player.hp,
        isDead: player.isDead,
        teleportSeq: player.teleportSeq
    };
}

export function buildBossState(boss: ServerBoss, bossMaxHp: number): PlayerState {
    const dying = boss.zbDeathExplodeAtMs > 0;
    return {
        id: BOSS_ID,
        x: r1(boss.body.position.x),
        y: r1(boss.body.position.y),
        vx: dying ? 0 : Math.round(boss.body.velocity.x * TICK_HZ),
        vy: dying ? 0 : Math.round(boss.body.velocity.y * TICK_HZ),
        rotation: Math.round(boss.body.angle * 1000) / 1000,
        hp: dying ? 0 : Math.min(100, Math.max(1, Math.ceil((boss.hp * 100) / bossMaxHp))),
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

export function buildZombieState(zombie: ServerZombie, zombieMaxHp: number): PlayerState {
    const alive = zombie.inWorld && zombie.hp > 0;
    return {
        id: zombie.id,
        x: r1(zombie.body.position.x),
        y: r1(zombie.body.position.y),
        vx: alive ? Math.round(zombie.body.velocity.x * TICK_HZ) : 0,
        vy: alive ? Math.round(zombie.body.velocity.y * TICK_HZ) : 0,
        rotation: Math.round(zombie.body.angle * 1000) / 1000,
        hp: alive ? Math.min(100, Math.max(1, Math.ceil((zombie.hp * 100) / zombieMaxHp))) : 0,
        isDead: !alive,
        teleportSeq: zombie.teleportSeq
    };
}

export function buildSelfState(player: ServerPlayer, nowMs: number, hordeEndMs: number): SelfState {
    const upgradedIds = WEAPON_IDS.filter((w) => player.upgradedByWeapon[w]);
    const benchedIds = WEAPON_IDS.filter((w) => player.benchedWeapons.has(w));
    return {
        ...buildPlayerState(player),
        stamina: Math.round(player.stamina * 100) / 100,
        weaponId: player.selectedWeapon,
        ammo: player.ammoByWeapon[player.selectedWeapon],
        reloadRemainingMs: player.reloadUntilMs > nowMs ? Math.round(player.reloadUntilMs - nowMs) : 0,
        switchRemainingMs: player.switchUntilMs > nowMs ? Math.round(player.switchUntilMs - nowMs) : 0,
        respawnRemainingMs: player.isDead && player.respawnAtMs > nowMs ? Math.round(player.respawnAtMs - nowMs) : 0,
        grenadeAmmo: player.grenadeAmmo,
        ...(upgradedIds.length > 0 ? { upgradedWeaponIds: upgradedIds } : {}),
        ...(benchedIds.length > 0 ? { benchedWeaponIds: benchedIds } : {}),
        ...(hordeEndMs > nowMs ? { hordeRemainingMs: Math.max(0, Math.ceil(hordeEndMs - nowMs)) } : {}),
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

export function buildPlayerStates(
    players: ReadonlyMap<string, ServerPlayer>,
    boss: ServerBoss | null,
    zombies: readonly ServerZombie[],
    lastNowMs: number,
    bossMaxHp: number,
    zombieMaxHp: number
): PlayerState[] {
    const out: PlayerState[] = [];
    for (const player of players.values()) {
        if (player.connected) out.push(buildPlayerState(player));
    }
    if (boss && ((boss.inWorld && boss.hp > 0) || boss.zbDeathExplodeAtMs > 0)) {
        out.push(buildBossState(boss, bossMaxHp));
    }
    // Humans and boss (alive or burning before explosion, one entry per BOSS_ID), then living zombies, then zombie corpses
    // (alive/corpse conditions are mutually exclusive: exactly one entry per zombie slot; the budget does not displace a corpse instead of a living zombie).
    for (const z of zombies) {
        if (z.inWorld && z.hp > 0) out.push(buildZombieState(z, zombieMaxHp));
    }
    for (const z of zombies) {
        if (!z.inWorld && z.corpseUntilMs > lastNowMs) out.push(buildZombieState(z, zombieMaxHp));
    }
    return out;
}

export function buildObjectStates(
    worldObjects: ReadonlyMap<string, WorldObject>,
    projectiles: ReadonlyMap<string, ServerProjectile>,
    grenades: ReadonlyMap<string, ServerGrenade>,
    puddles: ReadonlyMap<string, TimedCircleEffect>,
    scorches: ReadonlyMap<string, TimedCircleEffect>,
    fires: ReadonlyMap<string, TimedCircleEffect>,
    lastNowMs: number
): ObjectState[] {
    const out: ObjectState[] = [];
    for (const obj of worldObjects.values()) {
        out.push({
            id: obj.id,
            type: obj.type as ObjectType,
            x: r1(obj.body.position.x),
            y: r1(obj.body.position.y),
            vx: obj.body.isStatic ? 0 : Math.round(obj.body.velocity.x * TICK_HZ),
            vy: obj.body.isStatic ? 0 : Math.round(obj.body.velocity.y * TICK_HZ),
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
            ...(obj.type === 'grenadeBox' && obj.grenadeBoxReadyAtMs > lastNowMs + EPS_MS
                ? { supply: { readyAtMs: obj.grenadeBoxReadyAtMs } }
                : {})
        });
    }
    for (const bullet of projectiles.values()) {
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
    for (const g of grenades.values()) {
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
    for (const puddle of puddles.values()) {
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
    for (const scorch of scorches.values()) {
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
    for (const f of fires.values()) {
        out.push({
            id: f.id,
            type: 'fire',
            x: r1(f.x),
            y: r1(f.y),
            vx: 0,
            vy: 0,
            // Stable angle by id (no RNG or changes over time): fire JSON is unchanged throughout the patch's lifetime.
            rotation: (hashStringId(f.id) % 6283) / 1000,
            radius: r1(f.radius)
        });
    }
    return out;
}

// FNV-1a 32-bit unsigned id hash for stable barrel jitter/fire angle without RNG calls.
export function hashStringId(id: string): number {
    let h = 2166136261;
    for (let i = 0; i < id.length; i++) {
        h ^= id.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}
