import Matter from 'matter-js';

import { World } from '../../../server/World.ts';
import type { ServerInput, ServerPlayer, ServerProjectile } from '../../../server/World.ts';
import { BULLET_TTL_SEC, STEP_SECONDS, enemyHpMultiplierForPlayers } from '../../../shared/constants.ts';
import { mulberry32 } from '../../../shared/rng.ts';

export function makeCleanWorld(seed = 7, mapSeed = 42): World {
    const world = new World({ seed, mapSeed });
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
    world.drainEvents();
    world.rng = mulberry32(seed);
    return world;
}

export function placePlayer(world: World, id: string, x: number, y: number): ServerPlayer {
    const player = world.addPlayer(id, { x, y });
    Matter.Body.setPosition(player.body, { x, y });
    Matter.Body.setVelocity(player.body, { x: 0, y: 0 });
    player.body.force.x = 0;
    player.body.force.y = 0;
    return player;
}

// Штатный клиент протокола v:3 шлёт конечный viewRadius в каждом input с первого кадра. Этот хелпер для тестов обычных
// волн/боя моделирует такого клиента: один applyInput с текущим p.viewRadius (значение не меняется, seq = lastInputSeq + 1 = 0).
export function placePlayerWithViewRadius(world: World, id: string, x: number, y: number): ServerPlayer {
    const p = placePlayer(world, id, x, y);
    if (!p.hasViewRadiusInput) {
        world.applyInput(p, { ...baseInput({ seq: p.lastInputSeq + 1 }), viewRadius: p.viewRadius });
    }
    return p;
}

export function baseInput(overrides: Partial<ServerInput> = {}): ServerInput {
    return {
        seq: 1,
        moveX: 0,
        moveY: 0,
        aimAngle: 0,
        running: false,
        trigger: false,
        dash: false,
        ...overrides
    };
}

// Прогоняет целое число тиков с виртуальным nowMs = t0 + k * (1000/60). Возвращает время последнего тика.
export function runTicks(world: World, count: number, t0 = 0): number {
    const dtMs = 1000 * STEP_SECONDS;
    for (let i = 1; i <= count; i++) {
        world.step(STEP_SECONDS, t0 + i * dtMs);
    }
    return t0 + count * dtMs;
}

export function bodiesInEngine(world: World): Matter.Body[] {
    return Matter.Composite.allBodies(world.engine.world);
}

export function bodyInEngine(world: World, body: Matter.Body): boolean {
    return bodiesInEngine(world).some((b) => b.id === body.id);
}

export function connectedPlayerCount(world: World): number {
    let n = 0;
    for (const p of world.players.values()) if (p.connected) n += 1;
    return n;
}

export function expectedEnemyMaxHp(baseMax: number, world: World): number {
    return baseMax * enemyHpMultiplierForPlayers(connectedPlayerCount(world));
}

export function countBodyInEngine(world: World, body: Matter.Body): number {
    return bodiesInEngine(world).filter((b) => b.id === body.id).length;
}

export interface BulletSpec {
    x: number;
    y: number;
    dirX?: number;
    dirY?: number;
    speedPxPerSec?: number;
    damage?: number;
    piercing?: boolean;
    ownerId?: string;
    weaponId?: ServerProjectile['weaponId'];
    ttlSec?: number;
    id?: string;
}

export function injectBullet(world: World, spec: BulletSpec): ServerProjectile {
    world.nextProjectileSeq += 1;
    const rawX = spec.dirX ?? 1;
    const rawY = spec.dirY ?? 0;
    const len = Math.hypot(rawX, rawY) || 1;
    const bullet: ServerProjectile = {
        id: spec.id ?? `manual-${world.nextProjectileSeq}`,
        ownerId: spec.ownerId ?? 'manual-owner',
        weaponId: spec.weaponId ?? 'assaultRifle',
        x: spec.x,
        y: spec.y,
        dirX: rawX / len,
        dirY: rawY / len,
        speedPxPerSec: spec.speedPxPerSec ?? 1800,
        damage: spec.damage ?? 10,
        piercing: spec.piercing ?? false,
        ttlSec: spec.ttlSec ?? BULLET_TTL_SEC,
        hitIds: new Set<string>()
    };
    world.projectiles.set(bullet.id, bullet);
    return bullet;
}
