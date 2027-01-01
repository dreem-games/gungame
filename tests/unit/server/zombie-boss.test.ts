import assert from 'node:assert/strict';
import test from 'node:test';

import Matter from 'matter-js';

import { RecipientDelta } from '../../../server/delta.ts';
import type { DeltaBuildInput } from '../../../server/delta.ts';
import { World } from '../../../server/World.ts';
import type { ServerBoss, ServerPlayer } from '../../../server/World.ts';
import { createZombieBossAiState, strideSurgeMultiplier, zombieBossStage } from '../../../server/zombieBossAi.ts';
import {
    BARREL_FIRE_BURN_JITTER_MS,
    BARREL_FIRE_BURN_MS,
    BOSS_ID,
    BOSS_MAX_HP,
    BOSS_RADIUS,
    BOSS_RESPAWN_MS,
    EXPLOSION_VISUAL_RADIUS,
    FIRE_DAMAGE_INTERVAL_MS,
    HEALTH_REGEN_DELAY_MS,
    HORDE_DURATION_MS,
    MAX_VIEW_RADIUS,
    RUN_SPEED,
    STEP_MS,
    STEP_SECONDS,
    WALK_SPEED,
    ZB_BIG_HIT_DAMAGE,
    ZB_BULL_HIT_DAMAGE,
    ZB_BULL_LOCK_MS,
    ZB_BULL_SPEED,
    ZB_BULL_STAGGER_MS,
    ZB_BULL_WINDUP_MS,
    ZB_DODGE_SPEED,
    ZB_LUNGE_DAMAGE,
    ZB_LUNGE_SPEED,
    ZB_DEATH_BURN_MS,
    ZB_MAX_FIRE_PATCHES,
    ZB_MELEE_DAMAGE,
    ZOMBIE_BOSS_BULL_SURGE_AMP,
    ZOMBIE_BOSS_CHASE_SPEED,
    ZOMBIE_BOSS_FIRE_DAMAGE,
    ZOMBIE_BOSS_FIRE_RADIUS,
    ZOMBIE_BOSS_FIRE_TTL_MS,
    ZOMBIE_BOSS_MAX_HP,
    ZOMBIE_BOSS_REST_PHASE_U,
    ZOMBIE_BOSS_RUN_SPEED,
    ZOMBIE_BOSS_RUN_STRIDE_PERIOD_PX,
    ZOMBIE_BOSS_RUN_SURGE_AMP,
    ZOMBIE_BOSS_STAGE2_RATIO,
    ZOMBIE_BOSS_STAGE3_RATIO,
    ZOMBIE_BOSS_STAGE4_RATIO,
    ZOMBIE_BOSS_WALK_SPEED,
    ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX,
    ZOMBIE_BOSS_WALK_SURGE_AMP,
    ZOMBIE_MAX_HP,
    ZOMBIE_WAVE_DELAY_MS,
    enemyHpMultiplierForPlayers
} from '../../../shared/constants.ts';
import { colliderFromState } from '../../../shared/geometry.ts';
import type { GameEvent, SnapshotMessage } from '../../../shared/protocol.ts';
import { parseGameEvent, parseObjectState, parsePlayerState, parseServerMessage } from '../../../shared/validators.ts';

import {
    baseInput,
    connectedPlayerCount,
    expectedEnemyMaxHp,
    injectBullet,
    placePlayer,
    placePlayerWithViewRadius
} from './worldTestUtils.ts';

function makeBossWorld(zombieCount = 0, seed = 7, bossCount: 0 | 1 = 1): World {
    const world = new World({ seed, mapSeed: 42, bossCount, zombieCount });
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
    world.drainEvents();
    return world;
}

function keepPlayerAlive(world: World, p: ServerPlayer): void {
    p.isDead = false;
    p.hp = 100;
    p.respawnAtMs = 0;
    p.nextRegenAtMs = Number.POSITIVE_INFINITY;
    if (!p.inWorld) {
        Matter.Composite.add(world.engine.world, p.body);
        p.inWorld = true;
    }
}

function spawnZombieBossAt(world: World, x: number, y: number, hpRatio = 1): ServerBoss {
    const boss = world.boss;
    assert.ok(boss, 'мир создан с bossCount: 1');
    boss.kind = 'zombie';
    if (!boss.inWorld) {
        Matter.Composite.add(world.engine.world, boss.body);
        boss.inWorld = true;
    }
    boss.everSpawned = true;
    Matter.Body.setPosition(boss.body, { x, y });
    Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });
    boss.body.force.x = 0;
    boss.body.force.y = 0;
    Matter.Body.setAngle(boss.body, 0);
    boss.knockback = { x: 0, y: 0 };
    boss.hp = ZOMBIE_BOSS_MAX_HP * enemyHpMultiplierForPlayers(connectedPlayerCount(world)) * hpRatio;
    boss.ai.targetId = null;
    boss.zbAi = createZombieBossAiState(world.lastNowMs, x, y);
    boss.teleportSeq += 1;
    world.drainEvents();
    return boss;
}

function buildDeltaSnapshot(
    world: World,
    p: ServerPlayer,
    delta: RecipientDelta,
    nowMs: number,
    centerX = 3072,
    centerY = 3072,
    radius = MAX_VIEW_RADIUS
): SnapshotMessage {
    const input: DeltaBuildInput = {
        self: world.buildSelfState(p, nowMs),
        centerX,
        centerY,
        radius,
        players: world.buildPlayerStates().map((st) => ({
            id: st.id,
            state: st,
            json: JSON.stringify(st),
            x: st.x,
            y: st.y
        })),
        objects: world.buildObjectStates().map((o) => ({
            id: o.id,
            json: JSON.stringify(o),
            x: o.x,
            y: o.y
        })),
        events: world.drainEvents().map((e) => ({ event: e, json: JSON.stringify(e) })),
        tick: world.tick,
        serverTimeMs: nowMs
    };
    const built = delta.buildJson(input);
    assert.ok(built !== null, 'RecipientDelta построил JSON снимка');
    delta.commitAfterSend(input);
    const parsed = parseServerMessage(JSON.parse(built.json));
    assert.ok(parsed !== null && parsed.type === 'snapshot', 'снимок RecipientDelta проходит parseServerMessage');
    return parsed;
}

function bossEntry(world: World) {
    const st = world.buildPlayerStates().find((s) => s.id === BOSS_ID);
    assert.ok(st, 'запись босса есть в buildPlayerStates');
    return st;
}

test('Полный цикл робот -> орда -> зомби-босс -> разгорание и blood-взрыв -> робот через 12 с -> новая орда', () => {
    const world = makeBossWorld(3, 7, 1);
    const p = placePlayerWithViewRadius(world, 'p1', 3072, 3072);
    assert.equal(p.hasViewRadiusInput, true, 'клиентский viewRadius уже прислан (гейт первого ввода пройден)');

    world.step(STEP_SECONDS, STEP_MS);
    const boss = world.boss;
    assert.ok(boss && boss.inWorld && boss.kind === 'robot', 'первым спавнится робот-босс');
    assert.equal(boss.hp, expectedEnemyMaxHp(BOSS_MAX_HP, world));
    assert.equal(world.hordeEndMs, 0);
    assert.equal(world.isHordeActive(world.lastNowMs), false);
    assert.equal('bossKind' in bossEntry(world), false);
    assert.equal(Object.keys(bossEntry(world)).length, 11);

    const delta = new RecipientDelta();
    const initialSnap = buildDeltaSnapshot(world, p, delta, world.lastNowMs);
    assert.equal(Object.keys(initialSnap.self).length, 16);
    assert.equal('bossKind' in initialSnap.self, false);
    const initBossP = initialSnap.players.find((s) => s.id === BOSS_ID);
    assert.ok(initBossP && !('bossKind' in initBossP));

    // 1. Смерть робота -> прежний взрыв/копоть/орда и переключение следующего вида на zombie.
    const tKill = world.lastNowMs;
    world.drainEvents();
    world.damageBoss(BOSS_MAX_HP * 2, tKill);
    assert.equal(boss.inWorld, false, 'робот погиб синхронно');
    const killEv = world.drainEvents();
    assert.ok(killEv.some((e) => e.type === 'explosion' && e.id === BOSS_ID && e.kind === 'barrel'));
    assert.ok(world.scorches.has(`scorch-boss-${boss.lifeSeq}`), 'пятно копоти робота создано');
    assert.equal(world.isHordeActive(tKill), true, 'после робота стартует орда');
    assert.equal(boss.kind, 'zombie', 'следующий босс после орды — зомби');
    assert.ok((world.buildSelfState(p, tKill).hordeRemainingMs ?? 0) > 0, 'в орде self.hordeRemainingMs присутствует');

    // Честно доводим виртуальное время до конца орды (скачками по 1 с, удерживая игрока живым и чистя зомби для изоляции цикла).
    let now = tKill;
    while (now < world.hordeEndMs) {
        now = Math.min(world.hordeEndMs, now + 1000);
        keepPlayerAlive(world, p);
        for (const z of world.zombies) if (z.inWorld) world.damageZombie(z, ZOMBIE_MAX_HP * 20, now);
        world.step(STEP_SECONDS, now);
        keepPlayerAlive(world, p);
        world.drainEvents();
    }
    assert.equal(now, world.hordeEndMs);
    assert.equal(world.isHordeActive(now), false);
    assert.equal(boss.inWorld, true, 'после hordeEndMs босс возродился');
    assert.equal(boss.kind, 'zombie', 'возродился зомби-босс');
    assert.equal(boss.hp, expectedEnemyMaxHp(ZOMBIE_BOSS_MAX_HP, world), 'HP зомби-босса масштабировано по игрокам');
    const zbSt = bossEntry(world);
    assert.equal(zbSt.bossKind, 'zombie');
    assert.equal(Object.keys(zbSt).length, 10);
    const zbSnap = buildDeltaSnapshot(world, p, delta, now);
    assert.equal(zbSnap.self.bossKind, undefined);
    assert.equal(Object.keys(zbSnap.self).length, 16, 'self вне орды снова ровно 16 ключей');
    assert.equal('hordeRemainingMs' in zbSnap.self, false);
    assert.equal(zbSnap.players.find((s) => s.id === BOSS_ID)?.bossKind, 'zombie');

    // 2. Пока жив зомби-босс: ни одной новой обычной волны зомби (> 8 с задержки волны + 3 с), ни выстрелов и playerShot.
    for (const z of world.zombies) if (z.inWorld) world.damageZombie(z, ZOMBIE_MAX_HP * 20, now);
    const px = boss.body.position.x < 3072 ? 5200 : 800;
    const py = boss.body.position.y < 3072 ? 5200 : 800;
    const waveTestEnd = now + ZOMBIE_WAVE_DELAY_MS + 3000;
    let bossShots = 0;
    while (now < waveTestEnd) {
        keepPlayerAlive(world, p);
        Matter.Body.setPosition(p.body, { x: px, y: py });
        Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        assert.equal(
            world.zombies.some((z) => z.inWorld),
            false,
            'обычные зомби не спавнятся, пока жив зомби-босс'
        );
        for (const e of world.drainEvents()) {
            if (e.type === 'playerShot' && e.playerId === BOSS_ID) bossShots += 1;
        }
    }
    assert.equal(bossShots, 0, 'зомби-босс никогда не порождает playerShot');
    assert.equal(world.projectiles.size, 0, 'зомби-босс не создаёт снарядов');
    assert.equal(bossEntry(world).bossKind, 'zombie');
    assert.equal('bossKind' in world.buildSelfState(p, now), false);

    // 3. Смерть зомби-босса: ZB_DEATH_BURN_MS разгорания (isDead: true в players), затем 1 blood-взрыв с angle,
    // без копоти/AoE/орды; робот возвращается через BOSS_RESPAWN_MS ПОСЛЕ взрыва.
    const bx = boss.body.position.x;
    const by = boss.body.position.y;
    const pNear = placePlayer(world, 'pNear', bx + 60, by);
    const hpNearBefore = pNear.hp;
    const scorchesBefore = world.scorches.size;
    const hordeEndBefore = world.hordeEndMs;
    assert.ok(hordeEndBefore <= now && !world.isHordeActive(now));
    world.drainEvents();
    world.damageBoss(ZOMBIE_BOSS_MAX_HP * 20, now);

    assert.equal(boss.inWorld, false, 'зомби-босс удалён из физического мира синхронно');
    assert.equal(boss.hp, 0);
    assert.equal(boss.kind, 'zombie', 'пока тело горит, kind остаётся zombie');
    assert.equal(boss.zbDeathExplodeAtMs, now + ZB_DEATH_BURN_MS);
    assert.equal(world.scorches.size, scorchesBefore, 'копоть при смерти зомби-босса не создаётся');
    assert.equal(world.hordeEndMs, hordeEndBefore, 'hordeEndMs не изменился');
    assert.equal(world.isHordeActive(now), false);
    assert.equal(world.buildSelfState(p, now).hordeRemainingMs, undefined, 'hordeRemainingMs не появляется');
    assert.equal(pNear.hp, hpNearBefore, 'игрок в 60 px от смерти зомби-босса не получил взрывного урона');
    assert.ok(Math.hypot(pNear.knockback.x, pNear.knockback.y) < 1e-6, 'отброса взрыва тоже нет');

    const deathEv = world.drainEvents();
    assert.deepEqual(deathEv, [], 'в момент гибели blood-взрыва ещё нет');
    const burningBoss = bossEntry(world);
    assert.equal(burningBoss.isDead, true);
    assert.equal(burningBoss.hp, 0);
    assert.equal(burningBoss.bossKind, 'zombie');
    assert.equal(Object.keys(burningBoss).length, 10);
    assert.notEqual(parsePlayerState(burningBoss), null);

    const killZNow = now;
    let bloodExploded = false;
    for (let guard = 0; guard < 200 && !bloodExploded; guard++) {
        keepPlayerAlive(world, p);
        keepPlayerAlive(world, pNear);
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        const stepEvents = world.drainEvents();
        const bloods = stepEvents.filter((e) => e.type === 'explosion' && e.kind === 'blood');
        if (now + 1e-4 < killZNow + ZB_DEATH_BURN_MS) {
            assert.equal(bloods.length, 0, 'до конца разгорания blood-взрыва нет');
            const st = bossEntry(world);
            assert.equal(st.isDead && st.hp === 0 && st.bossKind === 'zombie', true);
        }
        if (bloods.length > 0) {
            assert.equal(bloods.length, 1, 'ровно одно событие explosion kind blood');
            const bloodEv = bloods[0];
            assert.ok(bloodEv && bloodEv.type === 'explosion');
            assert.equal(parseGameEvent(bloodEv) !== null, true);
            assert.equal(typeof bloodEv.angle, 'number');
            assert.equal(bloodEv.x, Math.round(bx * 10) / 10);
            assert.equal(bloodEv.y, Math.round(by * 10) / 10);
            assert.equal(bloodEv.radius, EXPLOSION_VISUAL_RADIUS);
            assert.equal(boss.kind, 'robot', 'в момент взрыва kind переключается на robot');
            assert.equal(boss.zbDeathExplodeAtMs, 0);
            assert.equal(
                world.buildPlayerStates().some((s) => s.id === BOSS_ID),
                false,
                'после взрыва горящего тела в players нет'
            );
            bloodExploded = true;
        }
    }
    assert.ok(bloodExploded, 'blood-взрыв произошёл по таймеру разгорания');

    // 4. Робот возрождается через BOSS_RESPAWN_MS ПОСЛЕ взрыва, а его новая смерть снова запускает орду.
    while (now < killZNow + ZB_DEATH_BURN_MS + BOSS_RESPAWN_MS + STEP_MS && !boss.inWorld) {
        keepPlayerAlive(world, p);
        keepPlayerAlive(world, pNear);
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        assert.equal(
            world.drainEvents().filter((e) => e.type === 'explosion' && e.kind === 'blood').length,
            0,
            'повторного blood-взрыва нет'
        );
    }
    assert.equal(boss.inWorld, true, 'робот возродился после взрыва + 12 с');
    assert.ok(now >= killZNow + ZB_DEATH_BURN_MS + BOSS_RESPAWN_MS - STEP_MS - 1, 'не раньше взрыва + BOSS_RESPAWN_MS');
    assert.ok(
        now <= killZNow + ZB_DEATH_BURN_MS + BOSS_RESPAWN_MS + STEP_MS + 1,
        'не позднее взрыва + BOSS_RESPAWN_MS + тик'
    );
    assert.equal(boss.kind, 'robot');
    assert.equal(boss.hp, expectedEnemyMaxHp(BOSS_MAX_HP, world));
    assert.equal('bossKind' in bossEntry(world), false);
    assert.equal(Object.keys(bossEntry(world)).length, 11);

    now += 10;
    keepPlayerAlive(world, p);
    world.drainEvents();
    world.damageBoss(BOSS_MAX_HP * 20, now);
    assert.equal(boss.inWorld, false, 'робот снова убит');
    assert.equal(world.isHordeActive(now), true, 'новая орда стартовала');
    assert.equal(world.hordeEndMs, now + HORDE_DURATION_MS);
    assert.equal(boss.kind, 'zombie');
    assert.ok(world.scorches.has(`scorch-boss-${boss.lifeSeq}`), 'у робота снова есть копоть по lifeSeq');
});

test('Стадии зомби-босса: точная классификация ratio и полная паритетность с клиентским r.hp на границах 0.75/0.5/0.25', () => {
    const world = makeBossWorld(0, 7, 1);
    placePlayer(world, 'p1', 1000, 1000);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 3000, 3072, 1);
    const maxHp = ZOMBIE_BOSS_MAX_HP * enemyHpMultiplierForPlayers(connectedPlayerCount(world));

    const cases = [
        { ratio: 0.8, stage: 1, snapHp: 80 },
        { ratio: 0.6, stage: 2, snapHp: 60 },
        { ratio: 0.4, stage: 3, snapHp: 40 },
        { ratio: 0.15, stage: 4, snapHp: 15 },
        { ratio: ZOMBIE_BOSS_STAGE2_RATIO, stage: 2, snapHp: 75 },
        { ratio: ZOMBIE_BOSS_STAGE3_RATIO, stage: 3, snapHp: 50 },
        { ratio: ZOMBIE_BOSS_STAGE4_RATIO, stage: 4, snapHp: 25 },
        { ratio: ZOMBIE_BOSS_STAGE2_RATIO + 1e-3, stage: 1, snapHp: 76 },
        { ratio: ZOMBIE_BOSS_STAGE3_RATIO + 1e-3, stage: 2, snapHp: 51 },
        { ratio: ZOMBIE_BOSS_STAGE4_RATIO + 1e-3, stage: 3, snapHp: 26 }
    ];
    for (const c of cases) {
        boss.hp = maxHp * c.ratio;
        const serverStage = zombieBossStage(boss.hp / maxHp);
        assert.equal(serverStage, c.stage, `ratio=${c.ratio} -> стадия ${c.stage}`);
        const st = bossEntry(world);
        assert.equal(st.hp, c.snapHp, `ratio=${c.ratio} -> снимок hp=${c.snapHp}`);
        const clientStage = st.hp > 75 ? 1 : st.hp > 50 ? 2 : st.hp > 25 ? 3 : 4;
        assert.equal(clientStage, serverStage, `клиентское правило по r.hp=${st.hp} совпадает с серверной стадией`);
    }
});

test('Стадия 1 в World: средняя скорость ходьбы между 300 и 540, без zombieAttack на шаге и без выстрелов', () => {
    const world = makeBossWorld(0, 7, 1);
    const p = placePlayer(world, 'p1', 5800, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 1500, 3072, 1);
    const x0 = boss.body.position.x;
    let now = world.lastNowMs;
    let walkAttacks = 0;
    let bossShots = 0;
    for (let i = 0; i < 120; i++) {
        Matter.Body.setPosition(p.body, { x: 5800, y: 3072 });
        Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        for (const e of world.drainEvents()) {
            if (e.type === 'zombieAttack' && e.id === BOSS_ID) walkAttacks += 1;
            if (e.type === 'playerShot' && e.playerId === BOSS_ID) bossShots += 1;
        }
    }
    const meanSpeed = (boss.body.position.x - x0) / 2;
    assert.ok(meanSpeed > WALK_SPEED && meanSpeed < RUN_SPEED, `средняя скорость ${meanSpeed.toFixed(1)} в (300, 540)`);
    assert.equal(walkAttacks, 0, 'на обычных ходовых тиках zombieAttack не эмитится');
    assert.equal(bossShots, 0, 'зомби-босс не стреляет');
});

test('Melee зомби-босса: zombieAttack проходит валидатор, урон один раз, отброс и сброс таймера регенерации', () => {
    const world = makeBossWorld(0, 7, 1);
    const p = placePlayer(world, 'p1', 2120, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 2000, 3072, 1);
    p.nextRegenAtMs = world.lastNowMs + 100; // реген должен был случиться через 100 мс — удар обязан его сбросить

    let now = world.lastNowMs;
    let attacks = 0;
    let damageEvents = 0;
    const evs: GameEvent[] = [];
    // Один замах (240 мс) + удар с сильным отбросом игрока из зоны ZB_MELEE_RANGE (215 px) до конца окна 54 тиков (900 мс).
    // Каденс следующего замаха (ZB_MELEE_INTERVAL_MS = 680 мс) проверен отдельно в zombieBossAi.test.ts.
    for (let i = 0; i < 54; i++) {
        Matter.Body.setPosition(boss.body, { x: 2000, y: 3072 });
        Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        for (const e of world.drainEvents()) {
            evs.push(e);
            if (e.type === 'zombieAttack' && e.id === BOSS_ID) attacks += 1;
            if (e.type === 'playerDamaged' && e.id === p.id && e.damage === ZB_MELEE_DAMAGE) damageEvents += 1;
        }
    }
    assert.equal(attacks, 1, 'ровно одно zombieAttack на один замах');
    assert.equal(damageEvents, 1, 'урон melee нанесён ровно один раз на замах, а не каждый тик');
    assert.equal(p.hp, 100 - ZB_MELEE_DAMAGE, 'HP снизилось ровно на ZB_MELEE_DAMAGE (без регена)');
    assert.ok(
        p.nextRegenAtMs >= p.lastDamageAtMs + HEALTH_REGEN_DELAY_MS - 1e-3,
        'регенерация сброшена на HEALTH_REGEN_DELAY_MS'
    );
    const atkEv = evs.find((e) => e.type === 'zombieAttack');
    assert.ok(atkEv !== undefined && atkEv.type === 'zombieAttack');
    assert.equal(atkEv.attackKind, 'jabR');
    assert.deepEqual(Object.keys(atkEv), ['type', 'id', 'x', 'y', 'angle', 'attackKind']);
    assert.deepEqual(parseGameEvent(atkEv), atkEv);
});

test('Пули по зомби-боссу: impact surface flesh, пуля останавливается на боссе, retargetBossOnHit робота не вызывается', () => {
    const world = makeBossWorld(0, 7, 1);
    const shooter = placePlayer(world, 'shooter', 1700, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 2000, 3072, 1);
    boss.ai.targetId = null;
    const hpBefore = boss.hp;
    const b = injectBullet(world, {
        x: 1920,
        y: 3072,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 3600,
        damage: 30,
        ownerId: shooter.id,
        piercing: true // даже piercing-винтовка обязана остановиться на боссе
    });

    let now = world.lastNowMs;
    const surfaces: string[] = [];
    const damages: (number | undefined)[] = [];
    for (let i = 0; i < 15 && world.projectiles.has(b.id); i++) {
        Matter.Body.setPosition(boss.body, { x: 2000, y: 3072 });
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        for (const e of world.drainEvents()) {
            if (e.type === 'impact' && e.id === BOSS_ID) {
                surfaces.push(e.surface);
                damages.push(e.damage);
            }
        }
    }
    assert.equal(world.projectiles.has(b.id), false, 'пуля остановилась об зомби-босса');
    assert.equal(hpBefore - boss.hp, 30, 'пуля нанесла свой урон боссу');
    assert.deepEqual(surfaces, ['flesh'], 'попадание пули по зомби-боссу — flesh');
    assert.deepEqual(damages, [30], 'impact пули по зомби-боссу несёт реальный урон пули 30');
    assert.equal(boss.ai.targetId, null, 'retargetBossOnHit роботного ИИ для зомби-босса не вызывался');
});

function runBoxScatterProbe(hpRatio: number): { meanDisp: number; endX: number; endY: number } {
    const world = makeBossWorld(0, 7, 1);
    const p = placePlayer(world, 'p1', 3000, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 2000, 3072, hpRatio);
    const boxes = [];
    for (let i = 0; i < 5; i++) {
        boxes.push(world.spawnObject('box', 2200 + i * 150, 3072 + (i % 2) * 10 - 5));
    }
    const startPos = boxes.map((o) => ({ x: o.body.position.x, y: o.body.position.y }));
    let now = world.lastNowMs;
    for (let i = 0; i < 120; i++) {
        Matter.Body.setPosition(p.body, { x: 3000, y: 3072 });
        Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        world.drainEvents();
    }
    const disps = boxes.map((o, i) => Math.hypot(o.body.position.x - startPos[i].x, o.body.position.y - startPos[i].y));
    const meanDisp = disps.reduce((a, b) => a + b, 0) / disps.length;
    for (const o of boxes) assert.equal(world.worldObjects.has(o.id), true, 'ящики неразрушимы и остаются в мире');
    return { meanDisp, endX: boss.body.position.x, endY: boss.body.position.y };
}

test('Разброс ящиков: в стадии 1 босс обходит и не разбрасывает box, в стадии 2 проходит сквозь линию и разбрасывает их', () => {
    const s1 = runBoxScatterProbe(1);
    const s2 = runBoxScatterProbe(0.6);
    assert.ok(s1.meanDisp < 30, `стадия 1 не разбрасывает ящики (средний сдвиг ${s1.meanDisp.toFixed(1)} px)`);
    assert.ok(s1.endX > 2300, `стадия 1 обошла ящики и продолжила движение к игроку (x=${s1.endX.toFixed(0)})`);
    assert.ok(s2.meanDisp > 250, `стадия 2 сильно разбрасывает ящики (средний сдвиг ${s2.meanDisp.toFixed(1)} px)`);
    assert.ok(s2.endX > 2700, `стадия 2 прошла сквозь линию ящиков (x=${s2.endX.toFixed(0)} > линии 2200..2800)`);
});

test('World пост-беговой локаут: ни lunge, ни dodge ни zombieAttack, пока now < runLockUntilMs; после — срабатывают', () => {
    const world = makeBossWorld(0, 7, 1);
    const p = placePlayer(world, 'p1', 2500, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 2000, 3072, 0.4);
    const maxHp = boss.hp / 0.4;
    const placeTargetAt = (x: number, y: number) => {
        Matter.Body.setPosition(p.body, { x, y });
        Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
        p.hp = 100;
        p.nextRegenAtMs = Number.POSITIVE_INFINITY;
    };

    let now = world.lastNowMs + STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(boss.zbAi.mode, 'burst', 'на dist 500 начался беговой burst');

    // Держим цель на 600 px впереди босса до естественного конца burst.
    for (let guard = 0; guard < 120 && boss.zbAi.mode === 'burst'; guard++) {
        placeTargetAt(boss.body.position.x + 600, boss.body.position.y);
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        world.drainEvents();
    }
    assert.equal(boss.zbAi.mode, 'chase');
    const lockUntil = boss.zbAi.runLockUntilMs;
    assert.ok(lockUntil > now, `локаут активен: runLockUntilMs=${lockUntil.toFixed(1)} > now=${now.toFixed(1)}`);

    // Ставим близкую гранату один раз и далее двигаем её вместе с боссом, чтобы стимул гранаты не отставал.
    world.grenades.set('lock-g', {
        id: 'lock-g',
        ownerId: p.id,
        x: boss.body.position.x + 150,
        y: boss.body.position.y,
        prevX: boss.body.position.x + 150,
        prevY: boss.body.position.y,
        vx: 0,
        vy: 0,
        rotation: 0,
        decel: 0,
        bornAtMs: now - 200,
        stopAtMs: now,
        explodeAtMs: now + 60_000
    });

    const feedStimuli = () => {
        placeTargetAt(boss.body.position.x + 280, boss.body.position.y); // 280: зона lunge, вне melee 175 и вне burst 300
        const g = world.grenades.get('lock-g');
        assert.ok(g, 'тестовая граната ещё не взорвалась');
        g.x = boss.body.position.x + 150;
        g.y = boss.body.position.y;
        g.prevX = g.x;
        g.prevY = g.y;
        boss.hp = maxHp * 0.4; // удерживаем стадию 3 при повторных крупных хитах
        world.damageBoss(ZB_BIG_HIT_DAMAGE, now, { x: 1, y: 0 });
    };

    while (now < lockUntil) {
        feedStimuli();
        world.step(STEP_SECONDS, now);
        assert.notEqual(boss.zbAi.mode, 'dodge', `dodge запрещён при now=${now.toFixed(1)} < runLockUntilMs`);
        assert.notEqual(
            boss.zbAi.mode,
            'lungeWindup',
            `lungeWindup запрещён при now=${now.toFixed(1)} < runLockUntilMs`
        );
        assert.notEqual(boss.zbAi.mode, 'lunge');
        const evs = world.drainEvents();
        assert.equal(
            evs.some((e) => e.type === 'zombieAttack' && e.id === BOSS_ID),
            false,
            'ни одного замаха атаки босса во время пост-бегового локаута'
        );
        now += STEP_MS;
    }

    // После истечения локаута (оба стимула всё ещё подаются) уворот или выпад обязан стартовать без дополнительных ожиданий.
    let startedAfterLock = false;
    for (let i = 0; i < 5 && !startedAfterLock; i++) {
        feedStimuli();
        world.step(STEP_SECONDS, now);
        world.drainEvents();
        if (boss.zbAi.mode === 'dodge' || boss.zbAi.mode === 'lungeWindup') startedAfterLock = true;
        now += STEP_MS;
    }
    assert.equal(startedAfterLock, true, 'после runLockUntilMs уворот или выпад срабатывают');
});

test('World уворот от крупного выстрела: поперёк траектории, после мелкого урона — нет, кулдаун соблюдается', () => {
    const world = makeBossWorld(0, 7, 1);
    placePlayer(world, 'p1', 3200, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 2000, 3072, 0.4);
    // Изолируем уворот из земли (chase) от бегового burst (стадия 3 сама уходит в burst на dist 1200).
    boss.zbAi.burstReadyAtMs = 1e12;
    boss.zbAi.lungeReadyAtMs = 1e12;
    const maxHp = boss.hp / 0.4;
    let now = world.lastNowMs;

    // Мелкий чип-урон (10 < 45) не вызывает уворот.
    boss.zbAi.dodgeReadyAtMs = 0;
    world.damageBoss(10, now, { x: 1, y: 0 });
    for (let i = 0; i < 5; i++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        assert.notEqual(boss.zbAi.mode, 'dodge', 'мелкий урон не вызывает уворот');
    }
    assert.ok(boss.zbAi.zbLastDodgeAtMs < 0);

    // Крупный урон >= 45: уворот стартует сразу на следующем шаге ИИ и даёт боковой рывок перпендикулярно пуле (+X).
    boss.hp = maxHp * 0.4;
    const startX = boss.body.position.x;
    const startY = boss.body.position.y;
    world.damageBoss(60, now, { x: 1, y: 0 });
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(boss.zbAi.mode, 'dodge', 'крупный урон немедленно запускает уворот');
    assert.ok(boss.zbAi.dodgeReadyAtMs > now);
    for (let guard = 0; guard < 30 && boss.zbAi.mode === 'dodge'; guard++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        world.drainEvents();
    }
    const dx = boss.body.position.x - startX;
    const dy = boss.body.position.y - startY;
    assert.ok(Math.abs(dy) >= 250, `боковое смещение за уворот >= 250 px: |dy|=${Math.abs(dy).toFixed(1)}`);
    assert.ok(
        Math.abs(dx) < Math.abs(dy) * 0.3,
        `смещение преимущественно поперёк пули: dx=${dx.toFixed(1)}, dy=${dy.toFixed(1)}`
    );
    const lastDodge = boss.zbAi.zbLastDodgeAtMs;
    assert.ok(lastDodge > 0 && lastDodge >= now - 1000, `zbLastDodgeAtMs свежий: ${lastDodge} (now=${now})`);

    // Сразу после окончания уворота кулдаун dodge блокирует повторный уворот от нового крупного хита.
    boss.hp = maxHp * 0.4;
    world.damageBoss(60, now, { x: 1, y: 0 });
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(boss.zbAi.zbLastDodgeAtMs, lastDodge, 'zbLastDodgeAtMs не обновился в кулдауне уворота');
});

test('World уворот от близкой упавшей гранаты увеличивает дистанцию; дальняя граната уворот не вызывает', () => {
    const world = makeBossWorld(0, 7, 1);
    placePlayer(world, 'p1', 3200, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 2000, 3072, 0.4);
    const g = {
        id: 'g-dodge',
        ownerId: 'p1',
        x: 2150,
        y: 3072,
        prevX: 2150,
        prevY: 3072,
        vx: 0,
        vy: 0,
        rotation: 0,
        decel: 0,
        bornAtMs: world.lastNowMs - 200,
        stopAtMs: world.lastNowMs,
        explodeAtMs: world.lastNowMs + 5000
    };
    world.grenades.set(g.id, g);
    const startDist = Math.hypot(g.x - boss.body.position.x, g.y - boss.body.position.y);
    let maxDist = startDist;
    let now = world.lastNowMs;
    for (let i = 0; i < 25; i++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        world.drainEvents();
        if (world.grenades.has(g.id)) {
            maxDist = Math.max(maxDist, Math.hypot(g.x - boss.body.position.x, g.y - boss.body.position.y));
        }
    }
    assert.equal(world.grenades.has(g.id), true, 'граната не успела взорваться — рост дистанции именно от уворота');
    assert.ok(boss.zbAi.zbLastDodgeAtMs > 0, 'уворот зафиксирован на zbAi');
    assert.ok(
        maxDist >= startDist + 200,
        `дистанция до гранаты выросла на >= 200 px: ${startDist.toFixed(1)} -> ${maxDist.toFixed(1)}`
    );

    // Контроль: дальняя граната справа (dist 430), цель слева — босс идёт ВЛЕВО ОТ гранаты, не заходя в её радиус 330.
    const farWorld = makeBossWorld(0, 7, 1);
    placePlayer(farWorld, 'p1', 1200, 3072);
    farWorld.step(STEP_SECONDS, STEP_MS);
    const fb = spawnZombieBossAt(farWorld, 2000, 3072, 0.4);
    fb.zbAi.burstReadyAtMs = 1e12;
    fb.zbAi.lungeReadyAtMs = 1e12;
    farWorld.grenades.set('g-far', {
        id: 'g-far',
        ownerId: 'p1',
        x: 2000 + 330 + 100,
        y: 3072,
        prevX: 2430,
        prevY: 3072,
        vx: 0,
        vy: 0,
        rotation: 0,
        decel: 0,
        bornAtMs: farWorld.lastNowMs - 200,
        stopAtMs: farWorld.lastNowMs,
        explodeAtMs: farWorld.lastNowMs + 5000
    });
    let fNow = farWorld.lastNowMs;
    for (let i = 0; i < 20; i++) {
        fNow += STEP_MS;
        farWorld.step(STEP_SECONDS, fNow);
        assert.notEqual(fb.zbAi.mode, 'dodge');
    }
    assert.ok(fb.zbAi.zbLastDodgeAtMs < 0, 'от дальней гранаты уворота не было');
});

test('Выпад в World: замах с zombieAttack, ход ~350–450 px, цель в пути получает ZB_LUNGE_DAMAGE и отброс не больше 1 раза', () => {
    const world = makeBossWorld(0, 7, 1);
    const p = placePlayer(world, 'p1', 2300, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 2000, 3072, 0.4);

    let now = world.lastNowMs;
    let windupEvents = 0;
    let sawLunge = false;
    let lungeDistPx = 0;
    let maxKnockback = 0;
    let dmgCount = 0;
    let prevPos = { x: boss.body.position.x, y: boss.body.position.y };

    for (let i = 0; i < 60; i++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        const cur = boss.body.position;
        if (boss.zbAi.mode === 'lunge') {
            lungeDistPx += Math.hypot(cur.x - prevPos.x, cur.y - prevPos.y);
        }
        prevPos = { x: cur.x, y: cur.y };
        if (boss.zbAi.mode === 'lunge') sawLunge = true;
        maxKnockback = Math.max(maxKnockback, Math.hypot(p.knockback.x, p.knockback.y));
        for (const e of world.drainEvents()) {
            if (e.type === 'zombieAttack' && e.id === BOSS_ID) {
                windupEvents += 1;
                assert.equal(e.attackKind, 'lunge', 'замах выпада передаёт attackKind lunge');
                assert.ok(parseGameEvent(e) !== null, 'zombieAttack босса проходит parseGameEvent');
            }
            if (e.type === 'playerDamaged' && e.id === p.id && e.damage === ZB_LUNGE_DAMAGE) dmgCount += 1;
        }
        // Останавливаем наблюдение на конце первого выпада (до последующего melee), чтобы изолировать только урон выпада.
        if (sawLunge && boss.zbAi.mode !== 'lunge') break;
    }

    assert.ok(sawLunge, 'выпад состоялся в World');
    assert.equal(windupEvents, 1, 'zombieAttack выпада эмитировано один раз');
    assert.ok(lungeDistPx >= 350 && lungeDistPx <= 450, `путь босса в фазе lunge: ${lungeDistPx.toFixed(1)} px`);
    assert.equal(dmgCount, 1, 'ZB_LUNGE_DAMAGE применён к игроку ровно один раз за выпад (lungeHitIds)');
    assert.equal(p.hp, 100 - ZB_LUNGE_DAMAGE, 'HP игрока снизилось ровно на ZB_LUNGE_DAMAGE');
    assert.ok(
        maxKnockback > 300,
        `игрок получил отброс вдоль выпада (пик |knockback|=${maxKnockback.toFixed(0)} px/s)`
    );
});

test('Бык в World: лок bullDir в окне 350 мс позволяет игроку уйти вбок без урона, оставляя >5 огней по пути', () => {
    const world = makeBossWorld(0, 7, 1);
    const p = placePlayer(world, 'p1', 2800, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 2000, 3072, 0.2);
    const lineY = boss.body.position.y;

    let now = world.lastNowMs + STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(String(boss.zbAi.mode), 'bullWindup', 'на dist 800 и стадии 4 начинается замах быка');
    const windupEvs = world.drainEvents();
    assert.equal(
        windupEvs.filter((e) => e.type === 'zombieAttack' && e.id === BOSS_ID).length,
        1,
        'на старте bullWindup ровно одно zombieAttack с id босса'
    );

    let lockDir: { x: number; y: number } | null = null;
    let sawCharge = false;
    let lockTicks = 0;
    for (let guard = 0; guard < 200 && boss.zbAi.mode !== 'bullRecover'; guard++) {
        const inLock =
            boss.zbAi.mode === 'bullWindup' &&
            now - boss.zbAi.windupStartMs >= ZB_BULL_WINDUP_MS - ZB_BULL_LOCK_MS - 1e-4;
        if (inLock || boss.zbAi.mode === 'bullCharge') {
            // Игрок ушёл вбок на 400 px от исходной линии и держится там — вне ZB_BULL_HIT_RANGE (130) и огня (115).
            Matter.Body.setPosition(p.body, { x: 2800, y: lineY + 400 });
            Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
        }
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        world.drainEvents();

        if (inLock) {
            lockTicks += 1;
            lockDir ??= { x: boss.zbAi.bullDirX, y: boss.zbAi.bullDirY };
            assert.ok(Math.abs(boss.zbAi.bullDirX - lockDir.x) < 1e-12, 'bullDir не меняется в lock-окне');
            assert.ok(Math.abs(boss.zbAi.bullDirY - lockDir.y) < 1e-12);
        }
        if (boss.zbAi.mode === 'bullCharge') {
            sawCharge = true;
            assert.ok(
                Math.abs(boss.body.position.y - lineY) < 2,
                `босс идёт строго по локнутой линии: y=${boss.body.position.y}`
            );
        }
    }
    assert.ok(lockTicks > 5 && sawCharge, `lock-окно длилось ${lockTicks} тиков, рывок прошёл`);
    assert.equal(p.hp, 100, 'увернувшийся вбок игрок получил 0 урона от быка и от его огненного следа');

    assert.ok(
        world.fires.size > 5 && world.fires.size <= ZB_MAX_FIRE_PATCHES,
        `огни по пути быка: ${world.fires.size}`
    );
    for (const [id, f] of world.fires) {
        assert.match(id, /^fire-\d+$/, 'id огня формата fire-<n>');
        assert.equal(f.radius, ZOMBIE_BOSS_FIRE_RADIUS);
        assert.ok(f.expiresAtMs > now, 'огни ещё активны');
        assert.ok(Math.abs(f.y - lineY) < 40, 'огни лежат вдоль траектории рывка быка');
    }
});

test('Бык в World: игрок стоящий в траектории получает ZB_BULL_HIT_DAMAGE не больше 1 раза за рывок даже при постоянном перекрытии', () => {
    const world = makeBossWorld(0, 7, 1);
    const p = placePlayer(world, 'p1', 2800, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 2000, 3072, 0.2);

    let now = world.lastNowMs;
    let bullHits = 0;
    for (let i = 0; i < 200 && boss.zbAi.mode !== 'bullRecover'; i++) {
        if (boss.zbAi.mode === 'bullWindup' || boss.zbAi.mode === 'bullCharge') {
            // Удерживаем игрока внутри корпуса босса всю дорогу — Set bullHitIds обязан не пустить повторный урон.
            Matter.Body.setPosition(p.body, { x: boss.body.position.x + 30, y: boss.body.position.y });
            Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
        }
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        for (const e of world.drainEvents()) {
            if (e.type === 'playerDamaged' && e.id === p.id && e.damage === ZB_BULL_HIT_DAMAGE) bullHits += 1;
        }
    }
    assert.equal(boss.zbAi.mode, 'bullRecover', 'рывок дошёл до штатного конца без застревания');
    assert.equal(bullHits, 1, 'ровно один удар быка на игрока за весь рывок');
    assert.equal(boss.zbAi.bullHitIds.has(p.id), true);
});

test('Огненные лужи: стабильный JSON, валидатор/collider, RecipientDelta без лишних дельт и removedObjects при истечении, потолок 64', () => {
    const world = makeBossWorld(0, 7, 1);
    const p = placePlayer(world, 'p1', 2800, 3472);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 2000, 3072, 0.2);

    // Получаем настоящий огненный след быка: до конца track-фазы цель на линии, с lock-окна — игрок уходит на 400 px вбок.
    const lineY = boss.body.position.y;
    let now = world.lastNowMs + STEP_MS;
    world.step(STEP_SECONDS, now);
    for (let guard = 0; guard < 200 && boss.zbAi.mode !== 'bullRecover'; guard++) {
        const inLockOrCharge =
            boss.zbAi.mode === 'bullCharge' ||
            (boss.zbAi.mode === 'bullWindup' &&
                now - boss.zbAi.windupStartMs >= ZB_BULL_WINDUP_MS - ZB_BULL_LOCK_MS - 1e-4);
        Matter.Body.setPosition(p.body, { x: 2800, y: inLockOrCharge ? lineY + 400 : lineY });
        Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        world.drainEvents();
    }
    assert.equal(boss.zbAi.mode, 'bullRecover', 'рывок быка дошёл до штатного конца');
    assert.ok(world.fires.size > 5, `след быка дал > 5 луж: ${world.fires.size}`);
    const firstFireId = world.fires.keys().next().value;
    assert.ok(firstFireId !== undefined);

    const fireStates = world.buildObjectStates().filter((o) => o.type === 'fire');
    assert.ok(fireStates.length >= 6);
    for (const o of fireStates) {
        assert.equal(o.radius, ZOMBIE_BOSS_FIRE_RADIUS);
        assert.equal(o.vx, 0);
        assert.equal(o.vy, 0);
        assert.deepEqual(parseObjectState(o), o, 'ObjectState огня проходит валидатор без изменений и лишних ключей');
        assert.equal(colliderFromState(o), null, 'огонь не коллайдер');
        assert.equal(world.worldObjects.has(o.id), false, 'огонь не лежит в worldObjects (пули его не перехватывают)');
        assert.equal(
            world.physicalColliderShapes().some((s) => s.id === o.id),
            false,
            'огонь не входит в physicalColliderShapes'
        );
    }

    const jsonBefore = JSON.stringify(world.buildObjectStates().find((o) => o.id === firstFireId));
    const delta = new RecipientDelta();
    const frame1 = buildDeltaSnapshot(world, p, delta, now, 3000, 3072, 5000);
    assert.ok(frame1.objects.some((o) => o.id === firstFireId && o.type === 'fire'));
    assert.equal(frame1.removedObjects.length, 0);

    // 30 честных тиков (500 мс — фаза bullRecover без нового огня): JSON каждой лужи неизменен, дельта пустая.
    for (let i = 0; i < 30; i++) {
        Matter.Body.setPosition(p.body, { x: 2800, y: 3472 });
        Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        world.drainEvents();
    }
    assert.equal(JSON.stringify(world.buildObjectStates().find((o) => o.id === firstFireId)), jsonBefore);
    const frame2 = buildDeltaSnapshot(world, p, delta, now, 3000, 3072, 5000);
    assert.deepEqual(frame2.objects, [], 'при неизменном JSON огни не уходят повторно в objects дельты');
    assert.deepEqual(frame2.removedObjects, []);

    // Потолок ZB_MAX_FIRE_PATCHES = 64: вставляем сверх потолка -> старейшие вытесняются FIFO.
    for (let i = 0; i < ZB_MAX_FIRE_PATCHES + 6; i++) {
        const id = `fire-overflow-${i}`;
        world.fires.set(id, {
            id,
            x: 1000 + i,
            y: 1000,
            radius: ZOMBIE_BOSS_FIRE_RADIUS,
            expiresAtMs: now + 60_000
        });
    }
    assert.ok(world.fires.size > ZB_MAX_FIRE_PATCHES, 'тестовые данные превысили потолок до шага');
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(world.fires.size, ZB_MAX_FIRE_PATCHES, 'после шага активных огней не больше ZB_MAX_FIRE_PATCHES');
    assert.equal(world.fires.has(firstFireId), false, 'старейший огонь вытеснен FIFO');
    assert.equal(world.fires.has('fire-overflow-0'), false, 'следом вытеснены старейшие из новых огней');
    assert.equal(
        world.fires.has(`fire-overflow-${ZB_MAX_FIRE_PATCHES + 5}`),
        true,
        'самые свежие огни (последние вставленные) сохранились'
    );
    assert.ok(world.buildObjectStates().filter((o) => o.type === 'fire').length <= ZB_MAX_FIRE_PATCHES);

    // Истечение по TTL через RecipientDelta: огонь уходит в removedObjects и валидируется снимком.
    const expWorld = makeBossWorld(0, 7, 1);
    const ep = placePlayer(expWorld, 'p1', 3000, 3000);
    const expDelta = new RecipientDelta();
    expWorld.fires.set('fire-ttl-test', {
        id: 'fire-ttl-test',
        x: 3000,
        y: 3000,
        radius: ZOMBIE_BOSS_FIRE_RADIUS,
        expiresAtMs: 1000
    });
    const f1 = buildDeltaSnapshot(expWorld, ep, expDelta, 0, 3000, 3000, 1000);
    assert.ok(f1.objects.some((o) => o.id === 'fire-ttl-test'));
    let t = 0;
    while (t < 1100) {
        t += STEP_MS;
        expWorld.step(STEP_SECONDS, t);
        expWorld.drainEvents();
    }
    assert.equal(expWorld.fires.has('fire-ttl-test'), false, 'огонь истёк и удалён из world.fires');
    assert.equal(
        expWorld.buildObjectStates().some((o) => o.id === 'fire-ttl-test'),
        false
    );
    const f2 = buildDeltaSnapshot(expWorld, ep, expDelta, t, 3000, 3000, 1000);
    assert.equal(
        f2.objects.some((o) => o.id === 'fire-ttl-test'),
        false
    );
    assert.ok(f2.removedObjects.includes('fire-ttl-test'), 'RecipientDelta прислал id погасшего огня в removedObjects');
});

test('Огонь по игрокам: урон раз в интервал без мультипликатора от перекрывающихся луж, сброс регенерации, 0 вне огня и лимит событий', () => {
    const world = makeBossWorld(0, 7, 0);
    const p = placePlayer(world, 'p1', 3000, 3000);
    const far = placePlayer(world, 'pFar', 6000, 6000);
    // 3 перекрывающихся лужи под ногами: тик урона обязан быть один за интервал, а не тройной.
    const spots = [
        [3000, 3000],
        [3020, 3000],
        [3000, 3020]
    ];
    spots.forEach(([x, y], i) => {
        world.fires.set(`fire-burn-${i}`, {
            id: `fire-burn-${i}`,
            x,
            y,
            radius: ZOMBIE_BOSS_FIRE_RADIUS,
            expiresAtMs: 60_000
        });
    });

    let now = 0;
    let eventsP = 0;
    let eventsFar = 0;
    for (let k = 1; k <= 60; k++) {
        now = k * STEP_MS;
        world.step(STEP_SECONDS, now);
        for (const e of world.drainEvents()) {
            if (e.type === 'playerDamaged' && e.id === p.id) eventsP += 1;
            if (e.type === 'playerDamaged' && e.id === far.id) eventsFar += 1;
        }
    }
    assert.ok(eventsP >= 2 && eventsP <= 3, `за 60 тиков (1 с) не больше 3 событий playerDamaged от огня: ${eventsP}`);
    assert.equal(
        p.hp,
        100 - eventsP * ZOMBIE_BOSS_FIRE_DAMAGE,
        'урон строго кратен одному тику на интервал (не ×3 луж)'
    );
    assert.equal(far.hp, 100, 'игрок вне огня не получил урона');
    assert.equal(eventsFar, 0);

    // Сброс регенерации: на протяжении > HEALTH_REGEN_DELAY_MS игрок в огне не получает ни одного тика регена внутри step.
    world.fires.clear();
    world.fires.set('fire-long', {
        id: 'fire-long',
        x: 3000,
        y: 3000,
        radius: ZOMBIE_BOSS_FIRE_RADIUS,
        expiresAtMs: 120_000
    });
    p.hp = 80;
    p.isDead = false;
    // Через 50 мс реген сработал бы только без следующего огня: ставим 500 мс (> интервала огня 400 мс), но << 7500 мс —
    // следующий же тик огня обязан перенести nextRegenAtMs ещё на +7500 мс раньше, чем он наступит.
    p.nextRegenAtMs = now + FIRE_DAMAGE_INTERVAL_MS + 100;
    const burnEnd = now + HEALTH_REGEN_DELAY_MS + 1500;
    let fireHitsTotal = 0;
    while (now < burnEnd) {
        if (p.hp < 35) p.hp = 60; // тестовая подпитка вне step (не трогает таймеры), чтобы герой не погиб за 9 с
        const hpBeforeStep = p.hp;
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        assert.ok(p.hp <= hpBeforeStep + 1e-9, `на тике ${now.toFixed(0)} регенерация HP не сработала (стоя в огне)`);
        for (const e of world.drainEvents()) {
            if (e.type === 'playerDamaged' && e.id === p.id) fireHitsTotal += 1;
        }
    }
    assert.ok(
        fireHitsTotal >= 15,
        `огонь горел всё время (${fireHitsTotal} тиков урона за 9 с), а реген не прошёл ни разу`
    );
});

test('Бочки в огне: взрыв только после задержки горения, ровно один и пока лужа жива, сброс вне огня и у новой бочки', () => {
    assert.ok(
        ZOMBIE_BOSS_FIRE_TTL_MS > BARREL_FIRE_BURN_MS + BARREL_FIRE_BURN_JITTER_MS + 1000,
        'TTL огня с большим запасом больше максимального порога горения бочки'
    );

    const world = makeBossWorld(0, 7, 0);
    const barrel = world.spawnObject('barrel', 3000, 3000);
    assert.equal(barrel.fireBurnMs, 0);
    world.drainEvents();
    const fireId = 'fire-barrel-test';
    world.fires.set(fireId, {
        id: fireId,
        x: 3000,
        y: 3000,
        radius: ZOMBIE_BOSS_FIRE_RADIUS,
        expiresAtMs: ZOMBIE_BOSS_FIRE_TTL_MS
    });

    const evs: GameEvent[] = [];
    let explodedAtMs: number | null = null;
    for (let k = 1; k <= 240; k++) {
        const nowMs = k * STEP_MS;
        world.step(STEP_SECONDS, nowMs);
        for (const e of world.drainEvents()) {
            evs.push(e);
            if (e.type === 'explosion' && e.id === barrel.id && explodedAtMs === null) explodedAtMs = nowMs;
        }
        if (k === 36) {
            // +600 мс: бочка обязана быть ещё жива, огонь накапливается.
            assert.equal(barrel.inWorld, true);
            assert.equal(world.worldObjects.has(barrel.id), true);
            assert.ok(barrel.fireBurnMs > 500, `fireBurnMs копится: ${barrel.fireBurnMs.toFixed(1)}`);
            assert.equal(explodedAtMs, null, 'на +600 мс взрыва ещё нет (не мгновенно!)');
        }
        if (k === 90) {
            // +1500 мс: всё ещё жива.
            assert.equal(barrel.inWorld, true);
            assert.equal(explodedAtMs, null, 'на +1500 мс взрыва ещё нет');
        }
    }

    assert.notEqual(explodedAtMs, null, 'к +4000 мс бочка взорвалась в огне');
    assert.ok(explodedAtMs !== null && explodedAtMs <= 4000 && explodedAtMs < ZOMBIE_BOSS_FIRE_TTL_MS);
    assert.equal(barrel.inWorld, false, 'бочка удалена из мира');
    assert.equal(world.worldObjects.has(barrel.id), false, 'запись бочки убрана из worldObjects');
    const barrelBooms = evs.filter((e) => e.type === 'explosion' && e.id === barrel.id);
    assert.equal(barrelBooms.length, 1, 'ровно один взрыв именно этой бочки за всё время');
    assert.equal(barrelBooms[0].type === 'explosion' ? barrelBooms[0].kind : '', 'barrel');
    assert.equal(
        world.scorches.has(`scorch-${barrel.id}`),
        true,
        'взрыв прошёл через штатный explodeBarrel со скорчем'
    );

    // Новый объект бочки после респавна стартует с fireBurnMs = 0.
    const template = world.spawnTemplates.find((t) => t.id === barrel.id);
    assert.ok(template);
    const reborn = world.spawnObjectFromTemplate(template);
    assert.equal(reborn.fireBurnMs, 0, 'после респавна fireBurnMs равен 0');
    assert.equal(reborn.inWorld, true);

    // Короткая лужа (< порога) и вынос бочки из огня: fireBurnMs сбрасывается в 0 и бочка НЕ взрывается позже.
    const w2 = makeBossWorld(0, 7, 0);
    const shortB = w2.spawnObject('barrel', 3200, 3000);
    const moveB = w2.spawnObject('barrel', 3600, 3000);
    w2.fires.set('short-fire', {
        id: 'short-fire',
        x: 3200,
        y: 3000,
        radius: ZOMBIE_BOSS_FIRE_RADIUS,
        expiresAtMs: 800
    });
    w2.fires.set('long-fire-move', {
        id: 'long-fire-move',
        x: 3600,
        y: 3000,
        radius: ZOMBIE_BOSS_FIRE_RADIUS,
        expiresAtMs: 30_000
    });
    w2.drainEvents();
    const w2BoomIds = new Set<string>();
    let sawBurning = false;
    let sawResetShort = false;
    for (let k = 1; k <= 300; k++) {
        const nowMs = k * STEP_MS;
        if (k === 90) {
            // На 1500 мс выносим вторую бочку из огня далеко в сторону (до порога 2400 мс).
            Matter.Body.setPosition(moveB.body, { x: 5400, y: 5400 });
            Matter.Body.setVelocity(moveB.body, { x: 0, y: 0 });
        }
        w2.step(STEP_SECONDS, nowMs);
        if (shortB.fireBurnMs > 300) sawBurning = true;
        if (nowMs > 900 && shortB.fireBurnMs === 0) sawResetShort = true;
        if (nowMs > 1700 && k % 20 === 0) {
            assert.equal(moveB.fireBurnMs, 0, 'вынесенная из огня бочка сбросила накопленное горение в 0');
        }
        for (const e of w2.drainEvents()) {
            if (e.type === 'explosion') w2BoomIds.add(e.id);
        }
    }
    assert.ok(sawBurning && sawResetShort, 'короткий огонь успел погреть бочку и погаснуть до порога');
    assert.equal(shortB.inWorld, true, 'бочка под коротким огнём не взорвалась');
    assert.equal(w2.worldObjects.has(shortB.id), true);
    assert.equal(moveB.inWorld, true, 'вынесенная вовремя бочка не взорвалась позже');
    assert.equal(w2.worldObjects.has(moveB.id), true);
    assert.equal(w2BoomIds.has(shortB.id), false, 'события взрыва короткой бочки не было');
    assert.equal(w2BoomIds.has(moveB.id), false, 'события взрыва вынесенной бочки не было');
});

function pinBodyAt(body: Matter.Body, x: number, y: number): void {
    Matter.Body.setPosition(body, { x, y });
    Matter.Body.setVelocity(body, { x: 0, y: 0 });
    body.force.x = 0;
    body.force.y = 0;
}

function crossingTimeInWindow(
    ticks: readonly { phaseBefore: number; phaseAfter: number; tBeforeSec: number }[],
    targetPhase: number
): number {
    for (const tk of ticks) {
        if (tk.phaseBefore <= targetPhase && targetPhase <= tk.phaseAfter && tk.phaseAfter > tk.phaseBefore) {
            const frac = (targetPhase - tk.phaseBefore) / (tk.phaseAfter - tk.phaseBefore);
            return tk.tBeforeSec + frac * STEP_SECONDS;
        }
    }
    throw new Error(`Пересечение фазы ${targetPhase} не найдено в окне`);
}

test('stridePhaseCycles не сериализуется в PlayerState (робот 11 / зомби 10 ключей) и сбрасывается на init/смерть/спавн', () => {
    const world = makeBossWorld(0, 7, 1);
    const p = placePlayerWithViewRadius(world, 'p1', 3072, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const robotKeys = ['id', 'x', 'y', 'vx', 'vy', 'rotation', 'hp', 'isDead', 'teleportSeq'];
    assert.deepEqual(Object.keys(bossEntry(world)), [...robotKeys, 'bossAimAngle', 'bossArmAngles']);
    assert.equal('stridePhaseCycles' in bossEntry(world), false);

    // Штатная смерть робота -> орда -> реальный спавн зомби-босса через spawnBossBody: чистая фаза REST_PHASE_U.
    const tKill = world.lastNowMs;
    world.damageBoss(BOSS_MAX_HP * 2, tKill);
    let now = tKill;
    while (now + 1000 < world.hordeEndMs) {
        now += 1000;
        keepPlayerAlive(world, p);
        for (const z of world.zombies) if (z.inWorld) world.damageZombie(z, ZOMBIE_MAX_HP * 20, now);
        world.step(STEP_SECONDS, now);
        keepPlayerAlive(world, p);
        world.drainEvents();
    }
    // Перед единственным тиком спавна убираем всех живых зомби, чтобы тело босса на спавн-тике никто не толкал.
    for (const z of world.zombies) if (z.inWorld) world.damageZombie(z, ZOMBIE_MAX_HP * 20, now);
    now = world.hordeEndMs;
    keepPlayerAlive(world, p);
    world.step(STEP_SECONDS, now);
    const boss = world.boss;
    assert.ok(boss && boss.inWorld && boss.kind === 'zombie');
    assert.equal(boss.zbAi.stridePhaseCycles, ZOMBIE_BOSS_REST_PHASE_U, 'фаза на спавне = 0.25');
    assert.deepEqual(Object.keys(bossEntry(world)), [...robotKeys, 'bossKind']);
    assert.equal('stridePhaseCycles' in bossEntry(world), false);
    assert.equal('bossKind' in world.buildSelfState(p, now), false);

    // Побежали — фаза сдвинулась с 0.25; смерть зомби-босса сбрасывает zbAi в чистую фазу.
    Matter.Body.setPosition(p.body, { x: boss.body.position.x + 1000, y: boss.body.position.y });
    for (let i = 0; i < 30; i++) {
        keepPlayerAlive(world, p);
        pinBodyAt(p.body, boss.body.position.x + 1000, boss.body.position.y);
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        world.drainEvents();
    }
    assert.ok(boss.zbAi.stridePhaseCycles !== ZOMBIE_BOSS_REST_PHASE_U, 'после ходьбы фаза продвинулась');
    world.damageBoss(ZOMBIE_BOSS_MAX_HP * 20, now);
    assert.equal(boss.inWorld, false);
    assert.equal(boss.zbAi.stridePhaseCycles, ZOMBIE_BOSS_REST_PHASE_U, 'после killBoss zbAi со свежей фазой 0.25');
});

test('Стадия 1 walk в World (600 тиков / 10 с): скорости в [278, 422], фаза от земли, средние и liftoff, сериализация неизменна', () => {
    const world = makeBossWorld(0, 7, 1);
    placePlayer(world, 'p1', 5900, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 1200, 3072, 1);
    const ai = boss.zbAi;
    assert.equal(ai.stridePhaseCycles, ZOMBIE_BOSS_REST_PHASE_U);

    const phaseStart = ai.stridePhaseCycles;
    let phasePrev = phaseStart;
    let sumGroundPx = 0;
    let minV = Infinity;
    let maxV = -Infinity;
    const phaseTicks: { phaseBefore: number; phaseAfter: number; tBeforeSec: number }[] = [];

    for (let i = 0; i < 600; i++) {
        const prevX = boss.body.position.x;
        const prevY = boss.body.position.y;
        const tBeforeSec = i * STEP_SECONDS;
        const pBefore = ai.stridePhaseCycles;
        const nowMs = world.lastNowMs + STEP_MS;
        world.step(STEP_SECONDS, nowMs);
        const dGround = Math.hypot(boss.body.position.x - prevX, boss.body.position.y - prevY);
        const pAfter: number = ai.stridePhaseCycles;
        phaseTicks.push({ phaseBefore: pBefore, phaseAfter: pAfter, tBeforeSec });

        assert.equal(String(ai.mode), 'chase', 'на протяжении 10 с чистый режим chase (без burst/melee/windup)');
        assert.ok(dGround > 0 && pAfter > phasePrev, 'движение и фаза строго монотонны на каждом тике');
        phasePrev = pAfter;
        sumGroundPx += dGround;
        const v = dGround / STEP_SECONDS;
        minV = Math.min(minV, v);
        maxV = Math.max(maxV, v);
    }
    const phaseEnd = ai.stridePhaseCycles;

    const wLo = ZOMBIE_BOSS_WALK_SPEED * (1 - ZOMBIE_BOSS_WALK_SURGE_AMP);
    const wHi = ZOMBIE_BOSS_WALK_SPEED * (1 + ZOMBIE_BOSS_WALK_SURGE_AMP);
    assert.ok(minV >= wLo - 2 && minV < wLo + 5, `walk min скорость около ${wLo}: ${minV.toFixed(3)}`);
    assert.ok(maxV <= wHi + 2 && maxV > wHi - 5, `walk max скорость около ${wHi}: ${maxV.toFixed(3)}`);
    assert.ok(maxV < RUN_SPEED, `даже максимум суржа ${maxV.toFixed(1)} ниже бега игрока ${RUN_SPEED}`);

    // Фаза накапливается строго от фактической земли: sum(dGroundPx) / 152 == ΔstridePhaseCycles.
    assert.ok(
        Math.abs(sumGroundPx / ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX - (phaseEnd - phaseStart)) < 1e-6,
        `расхождение пути/фазы: ${sumGroundPx / ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX} vs ${phaseEnd - phaseStart}`
    );

    const meanRateAll = sumGroundPx / (600 * STEP_SECONDS);
    assert.ok(
        meanRateAll > 330 && meanRateAll < 355,
        `средняя скорость за 10 с в (330, 355): ${meanRateAll.toFixed(3)}`
    );

    // Средняя скорость по земле на целом числе полных циклов (между целочисленными liftoff-фазами) = V*sqrt(1-amp²).
    const k0 = Math.floor(phaseStart) + 1; // первая целая фаза строго внутри окна (1.0)
    const k1 = Math.floor(phaseEnd); // последняя целая фаза внутри окна
    const nCycles = k1 - k0;
    assert.ok(nCycles >= 10, `в окне >= 10 полных циклов для точного замера: ${nCycles}`);
    const tCross0 = crossingTimeInWindow(phaseTicks, k0);
    const tCross1 = crossingTimeInWindow(phaseTicks, k1);
    const distanceMeanSpeed = (nCycles * ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX) / (tCross1 - tCross0);
    const analyticMean = ZOMBIE_BOSS_WALK_SPEED * Math.sqrt(1 - ZOMBIE_BOSS_WALK_SURGE_AMP ** 2);
    assert.ok(
        Math.abs(distanceMeanSpeed - analyticMean) < 1.0,
        `средняя по земле ${distanceMeanSpeed.toFixed(3)} ≈ V*sqrt(1-a²) = ${analyticMean.toFixed(3)}`
    );
    assert.ok(distanceMeanSpeed > WALK_SPEED, 'средняя по земле выше шага героя 300 px/s');

    // Liftoff-переходы фазы ровно в m * 0.5 (0 и 0.5 mod 1): интервалы шагов соответствуют 76 px земли при 280..420 px/s
    // (теоретический диапазон 181.0..271.4 мс, средний ~225 мс).
    const m0 = Math.floor(phaseStart * 2) + 1;
    const m1 = Math.floor(phaseEnd * 2);
    const liftoffTimes: number[] = [];
    for (let m = m0; m <= m1; m++) liftoffTimes.push(crossingTimeInWindow(phaseTicks, m * 0.5));
    assert.ok(liftoffTimes.length >= 20, `за 10 с много отталкиваний: ${liftoffTimes.length}`);
    const intervalsMs: number[] = [];
    for (let i = 1; i < liftoffTimes.length; i++) intervalsMs.push((liftoffTimes[i] - liftoffTimes[i - 1]) * 1000);
    for (const iv of intervalsMs) {
        assert.ok(iv > 176 && iv < 276, `интервал одного шага при 280..420 px/s на 76 px земли: ${iv.toFixed(1)} мс`);
    }
    const meanLiftoffMs = intervalsMs.reduce((a, b) => a + b, 0) / intervalsMs.length;
    assert.ok(meanLiftoffMs > 205 && meanLiftoffMs < 245, `средний интервал liftoff: ${meanLiftoffMs.toFixed(2)} мс`);
});

test('Стадия 1 в World: герой бегом 540 убегает каждый тик, уход шагом 300 даёт чистое сокращение дистанции в среднем', () => {
    // Бег 540 (реальный applyInput running: true) — стамины хватает на все 4 с (расход 20/с -> 80 из 100).
    const wRun = makeBossWorld(0, 7, 1);
    const pRun = placePlayer(wRun, 'pRun', 2500, 3072);
    wRun.applyInput(pRun, baseInput({ seq: 1, moveX: 1, running: true }));
    wRun.step(STEP_SECONDS, STEP_MS);
    const bRun = spawnZombieBossAt(wRun, 1500, 3072, 1);
    let gapPrev = pRun.body.position.x - bRun.body.position.x;
    const gap0 = gapPrev;
    let minGapDelta = Infinity;
    let pGroundRun = 0;
    for (let i = 0; i < 240; i++) {
        const pxBefore = pRun.body.position.x;
        const nowMs = wRun.lastNowMs + STEP_MS;
        wRun.step(STEP_SECONDS, nowMs);
        wRun.drainEvents();
        pGroundRun += Math.hypot(pRun.body.position.x - pxBefore, 0);
        const gap = pRun.body.position.x - bRun.body.position.x;
        minGapDelta = Math.min(minGapDelta, gap - gapPrev);
        gapPrev = gap;
        assert.ok(pRun.stamina > 0, 'бег идёт на полной скорости без истощения стамины в окне 4 с');
    }
    const runMeanSpeed = pGroundRun / (240 * STEP_SECONDS);
    assert.ok(
        Math.abs(runMeanSpeed - RUN_SPEED) < 2,
        `герой реально бежал со скоростью ~540: ${runMeanSpeed.toFixed(2)}`
    );
    assert.ok(
        minGapDelta >= -1e-6,
        `бег 540 быстрее максимума walk-суржа 420 — дистанция не сокращается ни на тике (min Δ=${minGapDelta.toFixed(3)})`
    );
    assert.ok(gapPrev - gap0 > 400, `чистый отрыв бегом за 4 с: +${(gapPrev - gap0).toFixed(1)} px`);

    // Уход шагом 300 (running: false) — шаг не тратит стамину, босс со средней ~343 сокращает дистанцию в среднем.
    const wWalk = makeBossWorld(0, 7, 1);
    const pWalk = placePlayer(wWalk, 'pWalk', 2700, 3072);
    wWalk.applyInput(pWalk, baseInput({ seq: 1, moveX: 1, running: false }));
    wWalk.step(STEP_SECONDS, STEP_MS);
    const bWalk = spawnZombieBossAt(wWalk, 1200, 3072, 1);
    const gapWalk0 = pWalk.body.position.x - bWalk.body.position.x;
    let pGroundWalk = 0;
    for (let i = 0; i < 480; i++) {
        const pxBefore = pWalk.body.position.x;
        const nowMs = wWalk.lastNowMs + STEP_MS;
        wWalk.step(STEP_SECONDS, nowMs);
        wWalk.drainEvents();
        pGroundWalk += Math.hypot(pWalk.body.position.x - pxBefore, 0);
    }
    const walkHeroMean = pGroundWalk / (480 * STEP_SECONDS);
    const bossMean = (bWalk.body.position.x - 1200) / (480 * STEP_SECONDS);
    const gapWalkEnd = pWalk.body.position.x - bWalk.body.position.x;
    assert.ok(Math.abs(walkHeroMean - WALK_SPEED) < 2, `герой реально шёл ~300: ${walkHeroMean.toFixed(2)}`);
    assert.ok(
        bossMean > WALK_SPEED && bossMean < RUN_SPEED,
        `средняя погоня босса ${bossMean.toFixed(2)} в (300, 540)`
    );
    assert.ok(
        gapWalkEnd < gapWalk0 - 150,
        `дистанция в среднем сокращается при уходе шагом 300: ${gapWalk0.toFixed(0)} -> ${gapWalkEnd.toFixed(0)}`
    );
    assert.ok(gapWalkEnd > 400, 'за 8 с босс сократил дистанцию в среднем, не войдя в melee');
});

test('Chase стадии 2 в World: скорости в [367, 553] с max < 560 (порог 580 не пересекается), фаза по периоду 152', () => {
    const world = makeBossWorld(0, 7, 1);
    placePlayer(world, 'p1', 1440, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 1200, 3072, 0.6); // stage 2
    const ai = boss.zbAi;
    const phaseStart = ai.stridePhaseCycles;
    let sumGround = 0;
    let minV = Infinity;
    let maxV = -Infinity;
    let nonChase = 0;
    for (let i = 0; i < 300; i++) {
        // Держим цель на 240 px впереди: вне melee (<=175), ниже порога burst (>300), дальше стоп-дистанции (122).
        pinBodyAt(world.players.get('p1')!.body, boss.body.position.x + 240, boss.body.position.y);
        const prevX = boss.body.position.x;
        const prevY = boss.body.position.y;
        const nowMs = world.lastNowMs + STEP_MS;
        world.step(STEP_SECONDS, nowMs);
        world.drainEvents();
        if (ai.mode !== 'chase') nonChase += 1;
        const dGround = Math.hypot(boss.body.position.x - prevX, boss.body.position.y - prevY);
        sumGround += dGround;
        const v = dGround / STEP_SECONDS;
        minV = Math.min(minV, v);
        maxV = Math.max(maxV, v);
    }
    assert.equal(nonChase, 0, 'все 300 тиков чистый chase');
    const cLo = ZOMBIE_BOSS_CHASE_SPEED * (1 - ZOMBIE_BOSS_WALK_SURGE_AMP);
    const cHi = ZOMBIE_BOSS_CHASE_SPEED * (1 + ZOMBIE_BOSS_WALK_SURGE_AMP);
    assert.ok(minV >= cLo - 1 && minV < cLo + 2, `chase min ~${cLo}: ${minV.toFixed(3)}`);
    assert.ok(maxV <= cHi + 1 && maxV > cHi - 2, `chase max ~${cHi}: ${maxV.toFixed(3)}`);
    assert.ok(maxV < 560, `chase max < 560 (порог клиента 580 не достигается): ${maxV.toFixed(3)}`);
    assert.ok(
        Math.abs(sumGround / ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX - (ai.stridePhaseCycles - phaseStart)) < 1e-6,
        'фаза chase использует walk-период 152'
    );
});

test('Burst в World: мгновенные скорости в [655, 985] (>580 и <1150 каждый тик), фаза по run-периоду 176', () => {
    const world = makeBossWorld(0, 7, 1);
    const p = placePlayer(world, 'p1', 1800, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 1200, 3072, 0.6); // stage 2 без dodge
    const ai = boss.zbAi;

    const phaseStart = ai.stridePhaseCycles;
    let phaseEnd = phaseStart;
    let sumGround = 0;
    let nBurst = 0;
    let minV = Infinity;
    let maxV = -Infinity;
    let nowMs = world.lastNowMs;
    for (let i = 0; i < 120; i++) {
        pinBodyAt(p.body, boss.body.position.x + 600, boss.body.position.y);
        const prevX = boss.body.position.x;
        const prevY = boss.body.position.y;
        nowMs += STEP_MS;
        world.step(STEP_SECONDS, nowMs);
        world.drainEvents();
        if (ai.mode !== 'burst') break; // переходный тик chase после burst не входит в чистый блок burst-velocity
        const dGround = Math.hypot(boss.body.position.x - prevX, boss.body.position.y - prevY);
        sumGround += dGround;
        phaseEnd = ai.stridePhaseCycles;
        nBurst += 1;
        const v = dGround / STEP_SECONDS;
        minV = Math.min(minV, v);
        maxV = Math.max(maxV, v);
    }

    assert.ok(nBurst >= 40, `последовательных burst-тиков достаточно: ${nBurst} (${(nBurst * STEP_MS).toFixed(0)} мс)`);
    const bLo = ZOMBIE_BOSS_RUN_SPEED * (1 - ZOMBIE_BOSS_RUN_SURGE_AMP);
    const bHi = ZOMBIE_BOSS_RUN_SPEED * (1 + ZOMBIE_BOSS_RUN_SURGE_AMP);
    assert.ok(minV >= bLo - 1 && minV < bLo + 3, `burst min ~${bLo}: ${minV.toFixed(3)}`);
    assert.ok(maxV <= bHi + 1 && maxV > bHi - 3, `burst max ~${bHi}: ${maxV.toFixed(3)}`);
    assert.ok(minV > 580, `каждый burst-тик выше 580: ${minV.toFixed(3)}`);
    assert.ok(maxV < 1150, `каждый burst-тик ниже 1150: ${maxV.toFixed(3)}`);
    assert.ok(
        Math.abs(sumGround / ZOMBIE_BOSS_RUN_STRIDE_PERIOD_PX - (phaseEnd - phaseStart)) < 1e-6,
        'фаза burst продвигается по run-периоду 176 (не walk 152)'
    );
    const meanBurstRate = sumGround / (nBurst * STEP_SECONDS);
    assert.ok(
        meanBurstRate > 760 && meanBurstRate < 845,
        `средняя скорость burst в (760, 845): ${meanBurstRate.toFixed(2)}`
    );
});

test('BullCharge в World на ровной линии: скорости [1289, 1711] (>1200, <1750), сурж вдоль bullDir, стенной стоп expectedPx и stagger в World', () => {
    // 1. Открытая линия без стен: сурж скорости вдоль залоченного bullDir, без ложного стенного стопа и с чистым концом.
    const world = makeBossWorld(0, 7, 1);
    const p = placePlayer(world, 'p1', 2000, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 1200, 3072, 0.2);
    const ai = boss.zbAi;
    const lineY = boss.body.position.y;

    let nowMs = world.lastNowMs + STEP_MS;
    world.step(STEP_SECONDS, nowMs); // вход в bullWindup
    world.drainEvents();
    assert.equal(String(ai.mode), 'bullWindup');

    let phaseBeforeFirstCharge = 0;
    let phaseEnd = 0;
    let sumGround = 0;
    let nCharge = 0;
    let minV = Infinity;
    let maxV = -Infinity;
    let sawCharge = false;
    for (let guard = 0; guard < 200; guard++) {
        const inLock =
            ai.mode === 'bullWindup' && nowMs - ai.windupStartMs >= ZB_BULL_WINDUP_MS - ZB_BULL_LOCK_MS - 1e-4;
        pinBodyAt(p.body, 2000, inLock || ai.mode === 'bullCharge' ? lineY + 400 : lineY);
        const prevX = boss.body.position.x;
        const prevY = boss.body.position.y;
        const phaseBefore = ai.stridePhaseCycles;
        nowMs += STEP_MS;
        world.step(STEP_SECONDS, nowMs);
        world.drainEvents();

        if (ai.mode === 'bullCharge') {
            if (!sawCharge) {
                sawCharge = true;
                phaseBeforeFirstCharge = phaseBefore; // фаза до продвижения первого charge-тика
            }
            const dGround = Math.hypot(boss.body.position.x - prevX, boss.body.position.y - prevY);
            const v = dGround / STEP_SECONDS;
            sumGround += dGround;
            phaseEnd = ai.stridePhaseCycles;
            nCharge += 1;
            minV = Math.min(minV, v);
            maxV = Math.max(maxV, v);

            const expectedSurged = ZB_BULL_SPEED * strideSurgeMultiplier(phaseBefore, ZOMBIE_BOSS_BULL_SURGE_AMP);
            assert.ok(
                Math.abs(ai.bullLastSpeedPxPerSec - expectedSurged) < 1e-6,
                'bullLastSpeedPxPerSec = сурженый скаляр тика'
            );
            assert.ok(
                Math.abs(v - expectedSurged) < 0.5,
                `скорость по земле совпадает с сурженой скоростью команды: ${v.toFixed(2)}`
            );
            assert.equal(
                ai.bullStuckTicks,
                0,
                'на открытом грунте ни на пике, ни на впадине стенной стоп не срабатывает'
            );
            assert.ok(Math.abs(boss.body.position.y - lineY) < 1.5, 'сурж не меняет направление bullDir');
        } else if (sawCharge) {
            break; // вышли из непрерывного блока bullCharge
        }
    }

    assert.equal(String(ai.mode), 'bullRecover', 'рывок быка завершился штатным bullRecover, а не стенным стопом');
    assert.ok(nCharge >= 70 && sawCharge, `чистых тиков bullCharge: ${nCharge}`);
    const bullLo = ZB_BULL_SPEED * (1 - ZOMBIE_BOSS_BULL_SURGE_AMP);
    const bullHi = ZB_BULL_SPEED * (1 + ZOMBIE_BOSS_BULL_SURGE_AMP);
    assert.ok(minV >= bullLo - 1 && minV < bullLo + 3, `bull min ~${bullLo}: ${minV.toFixed(3)}`);
    assert.ok(maxV <= bullHi + 1 && maxV > bullHi - 3, `bull max ~${bullHi}: ${maxV.toFixed(3)}`);
    assert.ok(minV > 1200, `bull min > 1200: ${minV.toFixed(3)}`);
    assert.ok(maxV < 1750, `bull max < 1750: ${maxV.toFixed(3)}`);
    assert.ok(
        Math.abs(sumGround / ZOMBIE_BOSS_RUN_STRIDE_PERIOD_PX - (phaseEnd - phaseBeforeFirstCharge)) < 1e-6,
        'фаза bullCharge идёт по run-периоду 176'
    );

    // 2. Стенной стоп в реальном World: статичная стена bunker поперёк залоченной линии -> ранний stagger.
    const wWall = makeBossWorld(0, 7, 1);
    const pWall = placePlayer(wWall, 'p1', 2100, 3072);
    wWall.step(STEP_SECONDS, STEP_MS);
    const bWall = spawnZombieBossAt(wWall, 1500, 3072, 0.2);
    const wallX = 2600;
    const wallFaceX = wallX - 64;
    for (let k = -3; k <= 3; k++) wWall.spawnObject('bunker', wallX, 3072 + k * 120);
    wWall.drainEvents();

    let wNow = wWall.lastNowMs + STEP_MS;
    wWall.step(STEP_SECONDS, wNow);
    wWall.drainEvents();
    assert.equal(String(bWall.zbAi.mode), 'bullWindup');

    let chargeTicksBeforeStagger = 0;
    for (let guard = 0; guard < 250 && bWall.zbAi.mode !== 'stagger' && bWall.zbAi.mode !== 'bullRecover'; guard++) {
        const inLock =
            bWall.zbAi.mode === 'bullWindup' &&
            wNow - bWall.zbAi.windupStartMs >= ZB_BULL_WINDUP_MS - ZB_BULL_LOCK_MS - 1e-4;
        // В lock/charge уводим игрока в сторону с линии огня, чтобы путь к стене был чистым.
        pinBodyAt(pWall.body, 2100, inLock || bWall.zbAi.mode === 'bullCharge' ? 3572 : 3072);
        wNow += STEP_MS;
        wWall.step(STEP_SECONDS, wNow);
        wWall.drainEvents();
        if (bWall.zbAi.mode === 'bullCharge') {
            chargeTicksBeforeStagger += 1;
            if (bWall.body.position.x < 2350) {
                assert.equal(bWall.zbAi.bullStuckTicks, 0, 'до стены на открытом грунте ложного застревания нет');
            }
        }
    }

    assert.equal(String(bWall.zbAi.mode), 'stagger', 'удар быка в стену bunker включает stagger, а не обычный recover');
    assert.ok(
        Math.abs(bWall.zbAi.modeUntilMs - wNow - ZB_BULL_STAGGER_MS) <= STEP_MS + 1e-3,
        `длительность stagger ровно ZB_BULL_STAGGER_MS (${ZB_BULL_STAGGER_MS} мс)`
    );
    assert.ok(
        chargeTicksBeforeStagger < 75,
        `charge прерван стеной раньше 1250 мс (75 тиков): ${chargeTicksBeforeStagger} тиков`
    );
    assert.ok(bWall.zbAi.runLockUntilMs > wNow, 'после стенного стопа действует runLock');
    const xAtStagger = bWall.body.position.x;
    assert.ok(
        xAtStagger <= wallFaceX - BOSS_RADIUS + 2,
        `босс остановлен стеной и не прошёл сквозь неё: x=${xAtStagger}`
    );

    // В stagger скорость нулевая (корпус стоит и не продолжает суржиться в стену).
    for (let i = 0; i < 10; i++) {
        pinBodyAt(pWall.body, 2100, 3572);
        const prevX = bWall.body.position.x;
        wNow += STEP_MS;
        wWall.step(STEP_SECONDS, wNow);
        wWall.drainEvents();
        const movedSpeed = Math.abs(bWall.body.position.x - prevX) / STEP_SECONDS;
        assert.ok(movedSpeed < 1, `в stagger скорость корпуса ~0: ${movedSpeed.toFixed(3)} px/s`);
    }
});

test('Lunge и dodge в World остаются плоскими (без суржа), фаза шага в этих режимах заморожена', () => {
    // Lunge: скорость команды ровная 1750 (не зависит от фазы суржа), фаза шага не двигается на lunge-тиках.
    const wL = makeBossWorld(0, 7, 1);
    placePlayer(wL, 'p1', 2450, 3072); // dist 450 <= ZB_LUNGE_MAX_DIST (460): даёт >=10 свободных от контакта lunge-тиков
    wL.step(STEP_SECONDS, STEP_MS);
    const bL = spawnZombieBossAt(wL, 2000, 3072, 0.4);
    bL.zbAi.stridePhaseCycles = 0.125; // поставим фазу в пик суржа — если бы lunge суржился, скорость была бы иной
    bL.zbAi.burstReadyAtMs = 1e12;
    let lNow = wL.lastNowMs;
    let lungeTicks = 0;
    let freeLungeGround = 0;
    let freeLungeTicks = 0;
    const pL = wL.players.get('p1')!;
    let sawLunge = false;
    for (let i = 0; i < 80; i++) {
        const phaseBefore = bL.zbAi.stridePhaseCycles;
        const prevX = bL.body.position.x;
        const prevY = bL.body.position.y;
        const preDistPlayer = Math.hypot(pL.body.position.x - prevX, pL.body.position.y - prevY);
        lNow += STEP_MS;
        wL.step(STEP_SECONDS, lNow);
        wL.drainEvents();
        if (bL.zbAi.mode === 'lunge') {
            sawLunge = true;
            lungeTicks += 1;
            assert.equal(bL.zbAi.stridePhaseCycles, phaseBefore, 'фаза шага не продвигается в режиме lunge');
            // На тиках без физического контакта с игроком (контакт возможен только ближе 84 px за тик) сдвиг чисто 1750.
            if (preDistPlayer > 130) {
                freeLungeGround += Math.hypot(bL.body.position.x - prevX, bL.body.position.y - prevY);
                freeLungeTicks += 1;
            }
        } else if (sawLunge) {
            break;
        }
    }
    assert.ok(
        sawLunge && lungeTicks >= 12 && freeLungeTicks >= 10,
        `lunge состоялся (${lungeTicks} тиков, свободных ${freeLungeTicks})`
    );
    const lungeFreeMeanSpeed = freeLungeGround / (freeLungeTicks * STEP_SECONDS);
    assert.ok(
        Math.abs(lungeFreeMeanSpeed - ZB_LUNGE_SPEED) < 2,
        `свободный lunge идёт плоско на ${ZB_LUNGE_SPEED}: ${lungeFreeMeanSpeed.toFixed(2)}`
    );

    // Dodge: скорость рывка уворота плоская ZB_DODGE_SPEED и фаза не меняется.
    const wD = makeBossWorld(0, 7, 1);
    placePlayer(wD, 'p1', 3200, 3072);
    wD.step(STEP_SECONDS, STEP_MS);
    const bD = spawnZombieBossAt(wD, 2000, 3072, 0.4);
    bD.zbAi.burstReadyAtMs = 1e12;
    bD.zbAi.lungeReadyAtMs = 1e12;
    bD.zbAi.stridePhaseCycles = 0.625; // пик суржа (модуль 1)
    let dNow = wD.lastNowMs;
    wD.damageBoss(60, dNow, { x: 1, y: 0 });
    dNow += STEP_MS;
    wD.step(STEP_SECONDS, dNow);
    wD.drainEvents();
    assert.equal(String(bD.zbAi.mode), 'dodge');
    let dodgeTicks = 0;
    let dodgeGround = 0;
    for (let i = 0; i < 30 && bD.zbAi.mode === 'dodge'; i++) {
        const phaseBefore = bD.zbAi.stridePhaseCycles;
        const prevX = bD.body.position.x;
        const prevY = bD.body.position.y;
        dNow += STEP_MS;
        wD.step(STEP_SECONDS, dNow);
        wD.drainEvents();
        if (bD.zbAi.mode !== 'dodge') break; // тик завершения dodge уже задаёт chase-velocity, не dodge-velocity
        dodgeTicks += 1;
        dodgeGround += Math.hypot(bD.body.position.x - prevX, bD.body.position.y - prevY);
        assert.equal(bD.zbAi.stridePhaseCycles, phaseBefore, 'фаза шага заморожена во время dodge');
    }
    const dodgeMeanSpeed = dodgeGround / (dodgeTicks * STEP_SECONDS);
    assert.ok(
        Math.abs(dodgeMeanSpeed - ZB_DODGE_SPEED) < 5,
        `dodge плоский ${ZB_DODGE_SPEED}: ${dodgeMeanSpeed.toFixed(2)}`
    );
});
