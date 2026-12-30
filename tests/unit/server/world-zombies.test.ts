import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { RecipientDelta } from '../../../server/delta.ts';
import { zombieAutoScaleFromEnv, zombieCountFromEnv } from '../../../server/GameServer.ts';
import { World } from '../../../server/World.ts';
import type { ServerPlayer } from '../../../server/World.ts';
import {
    BOSS_BULLET_DAMAGE,
    BOSS_ID,
    BOSS_MAX_HP,
    DEFAULT_VIEW_RADIUS,
    HEALTH_REGEN_DELAY_MS,
    MAX_PLAYERS,
    MAX_VIEW_RADIUS,
    PLAYER_RADIUS,
    STEP_MS,
    STEP_SECONDS,
    WALL_THICKNESS,
    ZOMBIE_ATTACK_INTERVAL_MS,
    ZOMBIE_ATTACK_RANGE,
    ZOMBIE_CORPSE_SNAPSHOT_MS,
    ZOMBIE_DAMAGE,
    ZOMBIE_GROUP_SIZE,
    ZOMBIE_MAX_GROUP_SIZE,
    ZOMBIE_MAX_HP,
    ZOMBIE_RADIUS,
    ZOMBIE_RESPAWN_MIN_DIST,
    ZOMBIE_SPAWN_MIN_SEPARATION,
    ZOMBIE_VIEW_INPUT_WAIT_MAX_MS,
    ZOMBIE_VISION_RANGE,
    ZOMBIE_WAVE_DELAY_MS,
    ZOMBIE_WINDUP_MS,
    isZombieId
} from '../../../shared/constants.ts';
import { MAX_PLAYERS_PER_SNAPSHOT, parseServerMessage } from '../../../shared/validators.ts';
import { computeClampedWorldViewRect, computeRequiredViewRadius } from '../../../shared/viewRadius.ts';

import {
    baseInput,
    countBodyInEngine,
    expectedEnemyMaxHp,
    injectBullet,
    placePlayer as placeRawPlayer,
    placePlayerWithViewRadius as placePlayer,
    runTicks
} from './worldTestUtils.ts';

function makeZombieWorld(bossCount: 0 | 1 = 0, zombieCount = ZOMBIE_GROUP_SIZE): World {
    return new World({ seed: 11, mapSeed: 42, bossCount, zombieCount });
}

function clearObjects(world: World): void {
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
}

function assertValidSnapshot(world: World, selfId: string): void {
    const player = world.players.get(selfId);
    assert.ok(player);
    const parsed = parseServerMessage({
        v: 3,
        type: 'snapshot',
        baseline: true,
        tick: world.tick,
        serverTimeMs: world.lastNowMs,
        self: world.buildSelfState(player, world.lastNowMs),
        players: world.buildPlayerStates().filter((p) => p.id !== selfId),
        objects: world.buildObjectStates(),
        removedPlayers: [],
        removedObjects: [],
        events: []
    });
    assert.ok(parsed !== null && parsed.type === 'snapshot', 'снимок с зомби проходит parseServerMessage');
}

test('World зомби: по умолчанию выключены в чистом World, с zombieCount=3 спавнятся в разных точках вдали и вне viewRadius игрока', () => {
    const plain = new World();
    assert.equal(plain.zombies.length, 0);
    runTicks(plain, 3, 0);
    assert.equal(plain.buildPlayerStates().length, 0);

    const waitingWorld = makeZombieWorld(0, 3);
    runTicks(waitingWorld, 10, 0);
    assert.ok(
        waitingWorld.zombies.every((z) => !z.inWorld),
        'без живых игроков стартовая пачка ждёт подключения'
    );
    placePlayer(waitingWorld, 'w1', 3072, 3072);
    runTicks(waitingWorld, 2, 1000);
    assert.equal(waitingWorld.zombies.filter((z) => z.inWorld).length, 3, 'первый живой игрок запускает спавн пачки');

    const world = makeZombieWorld(1, 3);
    const p = placePlayer(world, 'p1', 3072, 3072);
    const nowMs = runTicks(world, 4, 0);

    assert.ok(world.boss?.inWorld, 'робот-босс работает одновременно с зомби');
    assert.equal(world.zombies.length, 3);
    assert.equal(world.players.size, 1, 'зомби не занимают слоты игроков и не лежат в world.players');
    assert.equal(world.players.has('zombie-1'), false);

    const states = world.buildPlayerStates();
    const zombieStates = states.filter((s) => isZombieId(s.id));
    assert.equal(zombieStates.length, 3);
    assert.ok(states.some((s) => s.id === BOSS_ID));

    const minSpawnDist = ZOMBIE_RESPAWN_MIN_DIST;
    for (const z of world.zombies) {
        assert.equal(z.inWorld, true);
        assert.equal(z.hp, expectedEnemyMaxHp(ZOMBIE_MAX_HP, world));
        assert.equal(countBodyInEngine(world, z.body), 1);
        const dist = Math.hypot(z.body.position.x - p.body.position.x, z.body.position.y - p.body.position.y);
        assert.ok(dist >= minSpawnDist, `зомби появился далеко от игрока: ${dist.toFixed(0)} >= ${minSpawnDist}`);
        assert.ok(
            dist > p.viewRadius,
            `зомби появился вне viewRadius игрока (${p.viewRadius}), а не на глазах: ${dist.toFixed(0)}`
        );
        assert.ok(z.body.position.x >= WALL_THICKNESS + ZOMBIE_RADIUS - 1);
        assert.ok(z.body.position.x <= world.worldSize - WALL_THICKNESS - ZOMBIE_RADIUS + 1);
        const st = zombieStates.find((s) => s.id === z.id);
        assert.ok(st);
        assert.equal(st.hp, 100);
        assert.equal(st.isDead, false);
    }
    for (let i = 0; i < world.zombies.length; i++) {
        for (let j = i + 1; j < world.zombies.length; j++) {
            const a = world.zombies[i].body.position;
            const b = world.zombies[j].body.position;
            assert.ok(
                Math.hypot(a.x - b.x, a.y - b.y) >= ZOMBIE_SPAWN_MIN_SEPARATION,
                `зомби одной группы разнесены минимум на ${ZOMBIE_SPAWN_MIN_SEPARATION} px`
            );
        }
    }
    assertValidSnapshot(world, 'p1');
    assert.ok(nowMs > 0);
});

test('World зомби: преследуют игрока и наносят melee-урон с серверным кулдауном, соблюдая cooldown между ударами', () => {
    const world = makeZombieWorld(0, 3);
    clearObjects(world);
    const p = placePlayer(world, 'p1', 3000, 3000);
    let nowMs = runTicks(world, 2, 0);
    const z0 = world.zombies[0];
    const z1 = world.zombies[1];
    const z2 = world.zombies[2];
    Matter.Body.setPosition(z0.body, { x: 3060, y: 3000 });
    Matter.Body.setPosition(z1.body, { x: 800, y: 800 });
    Matter.Body.setPosition(z2.body, { x: 5200, y: 5200 });
    z0.nextAttackAtMs = nowMs;
    world.drainEvents();

    nowMs = runTicks(world, 30, nowMs); // 0.5 с — после первого удара кулдаун ещё не истёк
    assert.equal(p.hp, 100 - ZOMBIE_DAMAGE, 'первый удар попал, второй внутри кулдауна — нет');
    const firstHits = world.drainEvents().filter((e) => e.type === 'playerDamaged' && e.id === p.id);
    assert.equal(firstHits.length, 1);

    nowMs = runTicks(world, 180, nowMs); // суммарно 3.5 с контакта
    assert.ok(p.hp < 100 - ZOMBIE_DAMAGE, `зомби продолжает кусать игрока: hp=${p.hp}`);
    const dist = Math.hypot(z0.body.position.x - p.body.position.x, z0.body.position.y - p.body.position.y);
    assert.ok(
        dist <= ZOMBIE_ATTACK_RANGE && dist >= PLAYER_RADIUS,
        `зомби держит дистанцию удара, не сливаясь с целью: ${dist}`
    );
    assert.ok(nowMs > 0);
});

test('World зомби: укус имеет серверный телеграф — событие zombieAttack на замахе, урон только после ZOMBIE_WINDUP_MS, уворот и смерть зомби отменяют урон', () => {
    const world = makeZombieWorld(0, 3);
    clearObjects(world);
    const p = placePlayer(world, 'p1', 3000, 3000);
    let nowMs = runTicks(world, 2, 0);
    const [z0, z1, z2] = world.zombies;
    Matter.Body.setPosition(z0.body, { x: 3060, y: 3000 });
    Matter.Body.setPosition(z1.body, { x: 700, y: 700 });
    Matter.Body.setPosition(z2.body, { x: 5300, y: 5300 });
    z0.nextAttackAtMs = nowMs;
    world.drainEvents();

    nowMs = runTicks(world, 1, nowMs);
    assert.equal(p.hp, 100, 'в тик старта замаха урона ещё нет');
    const windupEvents = world.drainEvents().filter((e) => e.type === 'zombieAttack');
    assert.equal(windupEvents.length, 1, 'старт замаха породил ровно одно событие zombieAttack');
    const ev = windupEvents[0];
    assert.ok(ev.type === 'zombieAttack' && ev.id === z0.id);
    assert.equal('attackKind' in ev, false, 'обычный зомби шлёт zombieAttack без attackKind (5 ключей)');
    assert.equal(Object.keys(ev).length, 5);
    assert.ok(Math.cos(ev.angle) < -0.99, 'угол события направлен от зомби (3060) влево на игрока (3000)');

    // До истечения замаха урона нет, затем укус попадает в неподвижную цель.
    const preWindupTicks = Math.max(1, Math.floor((ZOMBIE_WINDUP_MS - 30) / STEP_MS) - 1);
    nowMs = runTicks(world, preWindupTicks, nowMs);
    assert.equal(p.hp, 100, 'до конца замаха урон не наносится');
    nowMs = runTicks(world, Math.ceil(ZOMBIE_WINDUP_MS / STEP_MS), nowMs);
    assert.equal(p.hp, 100 - ZOMBIE_DAMAGE, 'после замаха укус нанёс урон');

    // Уворот бегом во время замаха: цель успевает выйти из ZOMBIE_ATTACK_RANGE -> промах.
    const world2 = makeZombieWorld(0, 1);
    clearObjects(world2);
    const p2 = placePlayer(world2, 'p1', 3000, 3000);
    let t2 = runTicks(world2, 2, 0);
    const zb = world2.zombies[0];
    Matter.Body.setPosition(zb.body, { x: 3060, y: 3000 });
    zb.nextAttackAtMs = t2;
    t2 = runTicks(world2, 2, t2);
    assert.ok(zb.biteAtMs > 0, 'замах начался');
    Matter.Body.setPosition(p2.body, { x: 3000 + ZOMBIE_ATTACK_RANGE + 180, y: 3000 });
    runTicks(world2, Math.ceil((ZOMBIE_WINDUP_MS + 120) / STEP_MS), t2);
    assert.equal(p2.hp, 100, 'увернувшийся во время замаха игрок не получил урон');

    // Смерть зомби на замахе отменяет укус.
    const world3 = makeZombieWorld(0, 1);
    clearObjects(world3);
    const p3 = placePlayer(world3, 'p1', 3000, 3000);
    let t3 = runTicks(world3, 2, 0);
    const zd = world3.zombies[0];
    Matter.Body.setPosition(zd.body, { x: 3060, y: 3000 });
    zd.nextAttackAtMs = t3;
    t3 = runTicks(world3, 2, t3);
    assert.ok(zd.biteAtMs > 0);
    world3.damageZombie(zd, ZOMBIE_MAX_HP * 2, t3);
    assert.equal(zd.biteAtMs, 0, 'смерть сбросила запланированный укус');
    runTicks(world3, Math.ceil((ZOMBIE_WINDUP_MS + 300) / STEP_MS), t3);
    assert.equal(p3.hp, 100, 'убитый на замахе зомби не нанёс урона');

    // Укрытие появилось между началом замаха и щелчком при неизменных позициях: промах по LOS на момент удара.
    const world4 = makeZombieWorld(0, 1);
    clearObjects(world4);
    const pp4 = { x: 3125, y: 2934 };
    const zp4 = { x: 3197, y: 2899 };
    const p4 = placePlayer(world4, 'p1', pp4.x, pp4.y);
    let t4 = runTicks(world4, 2, 0);
    const zc = world4.zombies[0];
    const hold4 = (ticks: number): void => {
        for (let i = 0; i < ticks; i++) {
            Matter.Body.setPosition(zc.body, zp4);
            Matter.Body.setVelocity(zc.body, { x: 0, y: 0 });
            Matter.Body.setPosition(p4.body, pp4);
            Matter.Body.setVelocity(p4.body, { x: 0, y: 0 });
            world4.step(1 / 60, (t4 += STEP_MS));
        }
    };
    zc.nextAttackAtMs = t4;
    hold4(1);
    assert.ok(zc.biteAtMs > t4, 'замах начался в открытом месте');
    world4.drainEvents();
    const bunker4 = world4.spawnObject('bunker', 3200, 3000, 0.4);
    hold4(Math.ceil((ZOMBIE_WINDUP_MS + 100) / STEP_MS));
    assert.equal(zc.biteAtMs, 0, 'замах завершился');
    assert.equal(p4.hp, 100, 'укрытие, вставшее между центрами за время замаха, гасит укус');
    assert.equal(world4.drainEvents().filter((e) => e.type === 'playerDamaged').length, 0);
    world4.removeWorldObjectNow(bunker4.id);
    hold4(Math.ceil(ZOMBIE_ATTACK_INTERVAL_MS / STEP_MS) + 20);
    assert.ok(p4.hp < 100, 'после снятия укрытия следующий цикл замаха снова бьёт с тех же позиций');
});

test('World зомби: не атакуют мёртвого или отключённого игрока', () => {
    const world = makeZombieWorld(0, 2);
    clearObjects(world);
    const p = placePlayer(world, 'p1', 3000, 3000);
    let nowMs = runTicks(world, 2, 0);
    const z0 = world.zombies[0];
    Matter.Body.setPosition(z0.body, { x: 3060, y: 3000 });
    world.setConnected(p, false);
    world.drainEvents();
    nowMs = runTicks(world, 90, nowMs);
    assert.equal(world.drainEvents().filter((e) => e.type === 'playerDamaged').length, 0);
});

test('World зомби: пули игроков ранят и останавливаются (даже piercing), пули босса раняют зомби и останавливаются о них, взрывы бочек ранят', () => {
    const world = makeZombieWorld(1, 3);
    clearObjects(world);
    const p = placePlayer(world, 'p1', 1800, 2000);
    runTicks(world, 2, 0);
    const [z0, z1, z2] = world.zombies;
    Matter.Body.setPosition(z0.body, { x: 2200, y: 2000 });
    Matter.Body.setPosition(z1.body, { x: 2320, y: 2000 });
    Matter.Body.setPosition(z2.body, { x: 4500, y: 4500 });
    for (const z of [z0, z1, z2]) z.nextAttackAtMs = Number.POSITIVE_INFINITY;
    if (world.boss) {
        Matter.Body.setPosition(world.boss.body, { x: 500, y: 5000 });
        world.boss.ai.nextShotAtMs = Number.POSITIVE_INFINITY;
    }
    world.drainEvents();

    const zFullHp = expectedEnemyMaxHp(ZOMBIE_MAX_HP, world);
    injectBullet(world, {
        x: 1950,
        y: 2000,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 1800,
        damage: 40,
        piercing: true,
        ownerId: p.id
    });
    runTicks(world, 20, world.lastNowMs);
    assert.equal(z0.hp, zFullHp - 40, 'первый зомби получил урон пули игрока');
    assert.equal(z1.hp, zFullHp, 'второй зомби за ним не задет — piercing остановился о зомби');
    assert.equal(world.projectiles.size, 0, 'пуля исчезла при попадании в зомби');
    assert.equal(
        world.drainEvents().filter((e) => e.type === 'playerDamaged').length,
        0,
        'по зомби не шлётся playerDamaged (звуки человеческой боли молчат)'
    );

    // Пуля с владельцем BOSS_ID летит в z0: раньше она не ранила зомби — теперь снимает ровно BOSS_BULLET_DAMAGE и исчезает.
    const hpBeforeBossBullet = z0.hp;
    injectBullet(world, {
        x: z0.body.position.x - 120,
        y: z0.body.position.y,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 1800,
        damage: BOSS_BULLET_DAMAGE,
        ownerId: BOSS_ID,
        ttlSec: 1
    });
    runTicks(world, 10, world.lastNowMs);
    assert.equal(
        z0.hp,
        hpBeforeBossBullet - BOSS_BULLET_DAMAGE,
        `пуля босса ранила зомби на BOSS_BULLET_DAMAGE=${BOSS_BULLET_DAMAGE} (hp=${z0.hp})`
    );
    assert.equal(world.projectiles.size, 0, 'пуля босса остановилась о зомби, а не пролетела сквозь него');
    assert.equal(world.drainEvents().filter((e) => e.type === 'playerDamaged').length, 0);

    const barrel = world.spawnObject('barrel', z0.body.position.x + 30, z0.body.position.y);
    world.queueExplosion(barrel.id, world.lastNowMs + STEP_MS);
    runTicks(world, 5, world.lastNowMs);
    assert.ok(
        z0.hp < hpBeforeBossBullet - BOSS_BULLET_DAMAGE || !z0.inWorld,
        `взрыв бочки ранил зомби (hp=${z0.hp}, inWorld=${z0.inWorld})`
    );
    assert.ok(world.drainEvents().some((e) => e.type === 'explosion'));
});

test('World зомби: смерть убирает тело из Matter сразу, по опции zombieCorpseMs труп живёт N мс и уходит через removedPlayers, волна идёт своим таймером', () => {
    const world = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 3, zombieCorpseMs: 300 });
    const p = placePlayer(world, 'p1', 3072, 3072);
    let nowMs = runTicks(world, 3, 0);
    for (const z of world.zombies) {
        assert.equal(z.teleportSeq, 1);
        assert.equal(countBodyInEngine(world, z.body), 1);
    }

    for (const z of world.zombies) world.damageZombie(z, ZOMBIE_MAX_HP * 2, nowMs);
    for (const z of world.zombies) assert.equal(countBodyInEngine(world, z.body), 0, 'тело убрано из физики сразу');
    nowMs = runTicks(world, 2, nowMs);
    const corpseStates = world.buildPlayerStates().filter((s) => isZombieId(s.id));
    assert.equal(corpseStates.length, 3);
    assert.ok(corpseStates.every((s) => s.isDead && s.hp === 0 && s.vx === 0 && s.vy === 0));
    assertValidSnapshot(world, p.id);

    // Дельта получателя через RecipientDelta: на TTL трупы присутствуют, после истечения TTL (300 мс) приходят в removedPlayers.
    const delta = new RecipientDelta();
    const selfPlayer = world.players.get(p.id);
    assert.ok(selfPlayer);
    const makeInput = (tickOffset: number) => {
        const states = world.buildPlayerStates();
        return {
            self: world.buildSelfState(selfPlayer, nowMs),
            centerX: selfPlayer.body.position.x,
            centerY: selfPlayer.body.position.y,
            radius: MAX_VIEW_RADIUS,
            players: states.map((st) => ({ id: st.id, state: st, json: JSON.stringify(st), x: st.x, y: st.y })),
            objects: [],
            events: [],
            tick: world.tick + tickOffset,
            serverTimeMs: nowMs
        };
    };
    const inBefore = makeInput(0);
    const bBefore = delta.buildJson(inBefore);
    assert.ok(bBefore);
    const msgBefore = parseServerMessage(JSON.parse(bBefore.json));
    assert.ok(msgBefore !== null && msgBefore.type === 'snapshot');
    assert.equal(
        msgBefore.players.filter((pl) => isZombieId(pl.id) && pl.isDead).length,
        3,
        'в baseline все 3 трупа реально отправлены клиенту'
    );
    delta.commitAfterSend(inBefore);

    nowMs = runTicks(world, Math.ceil(300 / STEP_MS) + 3, nowMs); // ~350 мс > 300 мс, но < 8000 мс волны
    assert.equal(
        world.buildPlayerStates().filter((s) => isZombieId(s.id)).length,
        0,
        'трупы убраны из снимков по zombieCorpseMs'
    );
    assert.ok(
        world.zombies.every((z) => !z.inWorld),
        'до таймера новой волны пачка не возрождается'
    );

    const inAfter = makeInput(10);
    const bAfter = delta.buildJson(inAfter);
    assert.ok(bAfter);
    const msgAfter = parseServerMessage(JSON.parse(bAfter.json));
    assert.ok(msgAfter !== null && msgAfter.type === 'snapshot');
    const removedZombies = msgAfter.removedPlayers.filter((id) => isZombieId(id));
    assert.equal(removedZombies.length, 3, 'после истечения TTL все 3 id трупов пришли получателю в removedPlayers');
    delta.commitAfterSend(inAfter);

    nowMs = runTicks(world, Math.ceil((ZOMBIE_WAVE_DELAY_MS - 400) / STEP_MS) + 5, nowMs);
    for (const z of world.zombies) {
        assert.equal(z.inWorld, true);
        assert.equal(z.hp, expectedEnemyMaxHp(ZOMBIE_MAX_HP, world));
        assert.equal(z.teleportSeq, 2);
        assert.equal(countBodyInEngine(world, z.body), 1);
        const dist = Math.hypot(z.body.position.x - p.body.position.x, z.body.position.y - p.body.position.y);
        assert.ok(dist >= ZOMBIE_RESPAWN_MIN_DIST, `новая пачка тоже далеко от игрока: ${dist.toFixed(0)}`);
        assert.ok(dist > DEFAULT_VIEW_RADIUS, `новая пачка вне дефолтного viewRadius игрока: ${dist.toFixed(0)}`);
    }
    for (let i = 0; i < world.zombies.length; i++) {
        for (let j = i + 1; j < world.zombies.length; j++) {
            const a = world.zombies[i].body.position;
            const b = world.zombies[j].body.position;
            assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= ZOMBIE_SPAWN_MIN_SEPARATION);
        }
    }
    assertValidSnapshot(world, p.id);
});

test('World зомби: дефолтный ZOMBIE_CORPSE_SNAPSHOT_MS = 30 с — труп в players до границы и исчезает на ней, rotation/vx/vy заморожены', () => {
    assert.equal(ZOMBIE_CORPSE_SNAPSHOT_MS, 30_000);
    const world = makeZombieWorld(0, 3);
    const p = placePlayer(world, 'p1', 1200, 1200);
    let nowMs = runTicks(world, 3, 0);
    // Разводим остальных зомби далеко, чтобы не мешали укусами при прыжках часов.
    Matter.Body.setPosition(world.zombies[1].body, { x: 5200, y: 5200 });
    Matter.Body.setPosition(world.zombies[2].body, { x: 500, y: 5000 });
    const z0 = world.zombies[0];
    Matter.Body.setPosition(z0.body, { x: 3000, y: 3000 });
    Matter.Body.setAngle(z0.body, 0.77);
    world.step(1 / 60, (nowMs += STEP_MS));
    world.drainEvents();

    world.damageZombie(z0, ZOMBIE_MAX_HP * 2, nowMs); // точный момент смерти diedAt = nowMs
    assert.equal(z0.corpseUntilMs, nowMs + ZOMBIE_CORPSE_SNAPSHOT_MS);

    // Продвигаем часы тиками по 500 мс виртуального времени (физический dt остаётся 1/60, труп не сдвигается).
    const advanceTo = (targetMs: number): void => {
        while (nowMs + 500 < targetMs) nowMs = runTicks(world, 1, nowMs + 500 - STEP_MS);
        nowMs = targetMs;
        world.step(1 / 60, nowMs);
    };
    advanceTo(nowMs + ZOMBIE_CORPSE_SNAPSHOT_MS - 20);
    const beforeBoundary = world.buildPlayerStates().find((s) => s.id === z0.id);
    assert.ok(beforeBoundary, 'за 20 мс до конца 30 с TTL труп ещё в players');
    assert.equal(beforeBoundary.isDead, true);
    assert.equal(beforeBoundary.hp, 0);
    assert.equal(beforeBoundary.vx, 0);
    assert.equal(beforeBoundary.vy, 0);
    assert.ok(Math.abs(beforeBoundary.rotation - 0.77) < 1e-6, 'rotation трупа зафиксирован на момент смерти');
    assert.equal(beforeBoundary.teleportSeq, 1, 'teleportSeq трупа остаётся от этой жизни');
    assertValidSnapshot(world, p.id);

    advanceTo(z0.corpseUntilMs); // ровно diedAt + 30000 (nowMs >= diedAt + zombieCorpseMs)
    assert.equal(
        world.buildPlayerStates().some((s) => s.id === z0.id),
        false,
        'после достижения TTL запись трупа исчезает из players'
    );
    assert.equal(countBodyInEngine(world, z0.body), 0, 'за весь срок лежания тела в Matter не было');
});

test('World зомби: волна спавнится через 8 с НЕ ДОЖИДАЯСЬ 30-секундного TTL трупов — на тех же слотах, без дублей и с ростом teleportSeq', () => {
    const world = makeZombieWorld(0, 3); // дефолт zombieCorpseMs = 30000 мс
    const p = placePlayer(world, 'p1', 3072, 3072);
    let nowMs = runTicks(world, 3, 0);
    for (const z of world.zombies) {
        world.damageZombie(z, ZOMBIE_MAX_HP * 2, nowMs);
        assert.equal(countBodyInEngine(world, z.body), 0);
    }
    const oldCorpseUntil = world.zombies.map((z) => z.corpseUntilMs);
    assert.ok(
        oldCorpseUntil.every((t) => t > nowMs + ZOMBIE_WAVE_DELAY_MS),
        'TTL трупов 30 с длиннее таймера волны 8 с'
    );

    // До 8 с все три слота мёртвые и лежат в players.
    nowMs = runTicks(world, Math.ceil((ZOMBIE_WAVE_DELAY_MS - 200) / STEP_MS), nowMs);
    assert.ok(
        world.zombies.every((z) => !z.inWorld),
        'за 200 мс до волны пачка ещё мертва'
    );
    assert.equal(world.buildPlayerStates().filter((s) => isZombieId(s.id) && s.isDead).length, 3);

    // Перешагиваем ровно момент волны — старые трупы ещё имели бы TTL, но слоты заняты живыми новой волны.
    nowMs = runTicks(world, 20, nowMs);
    assert.ok(nowMs < oldCorpseUntil[0], 'волна возникла раньше истечения TTL прежних трупов');
    const states = world.buildPlayerStates().filter((s) => isZombieId(s.id));
    assert.equal(states.length, 3, 'ровно по одной записи на слот зомби — никаких дублей трупа и живого рядом');
    assert.equal(new Set(states.map((s) => s.id)).size, 3, 'id зомби уникальны в players');
    assert.ok(
        states.every((s) => !s.isDead && s.hp === 100),
        'все записи слотов снова живые с полным HP'
    );
    for (const z of world.zombies) {
        assert.equal(z.inWorld, true);
        assert.equal(z.teleportSeq, 2, 'teleportSeq вырос на новой волне');
        assert.equal(z.corpseUntilMs, 0, 'признак окна трупа сброшен у живого слота');
        assert.equal(countBodyInEngine(world, z.body), 1, 'Matter-тело слота в мире ровно один раз');
    }
    assertValidSnapshot(world, p.id);
});

test('World зомби: труп не сталкивается с игроками, не ловит пули и не выбирается целью босса', () => {
    const world = makeZombieWorld(1, 2);
    clearObjects(world);
    const p1 = placePlayer(world, 'p1', 1000, 1000);
    runTicks(world, 3, 0);
    const boss = world.boss;
    assert.ok(boss && boss.inWorld);
    const [z0, z1] = world.zombies;
    Matter.Body.setPosition(z0.body, { x: 2200, y: 3000 });
    Matter.Body.setAngle(z0.body, 0.35);
    // z1 и человека держим далеко, чтобы босс не переключался на живую зомби-цель.
    Matter.Body.setPosition(z1.body, { x: 5000, y: 5000 });
    Matter.Body.setPosition(p1.body, { x: 600, y: 600 });
    runTicks(world, 1, world.lastNowMs);
    const corpseX = z0.body.position.x;
    const corpseY = z0.body.position.y;
    const deathRot = z0.body.angle;
    world.damageZombie(z0, ZOMBIE_MAX_HP * 2, world.lastNowMs);
    world.drainEvents();

    // Подводим босса в 300 px к лежащему трупу (близко для атаки живого) и пускаем пулю прямо через точку трупа.
    Matter.Body.setPosition(boss.body, { x: corpseX + 300, y: corpseY });
    boss.ai.nextShotAtMs = Number.POSITIVE_INFINITY;
    const bullet = injectBullet(world, {
        x: corpseX - 200,
        y: corpseY,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 2400,
        damage: 30,
        ownerId: p1.id,
        ttlSec: 3
    });
    let nowMs = world.lastNowMs;
    for (let i = 0; i < 120; i++) {
        // Человека держим вне радиуса босса, z1 далеко — босс не должен выбрать труп z0 целью ни на одном тике.
        Matter.Body.setPosition(p1.body, { x: 600, y: 600 });
        Matter.Body.setVelocity(p1.body, { x: 0, y: 0 });
        Matter.Body.setPosition(z1.body, { x: 5000, y: 5000 });
        Matter.Body.setVelocity(z1.body, { x: 0, y: 0 });
        world.step(1 / 60, (nowMs += STEP_MS));
        assert.notEqual(boss.ai.targetId, z0.id, `босс не целится в мёртвый труп зомби (тик ${i})`);
    }
    // Пуля пролетела насквозь через точку трупа (за 120 тиков ушла далеко, не остановилась о труп и не нанесла impact по нему).
    assert.equal(
        world.projectiles.has(bullet.id),
        false,
        'за 2 с пуля долетела и исчезла по дальности/TTL, а не осталась на точке трупа'
    );
    assert.equal(z0.hp, 0);
    const corpseState = world.buildPlayerStates().find((s) => s.id === z0.id);
    assert.ok(corpseState && corpseState.isDead, 'труп всё ещё лежит в окне 30 с');
    assert.equal(corpseState.x, Math.round(corpseX * 10) / 10, 'позиция трупа не сдвинута пулями/физикой');
    assert.ok(Math.abs(corpseState.rotation - Math.round(deathRot * 1000) / 1000) < 1e-6, 'угол трупа не меняется');
    assert.equal(countBodyInEngine(world, z0.body), 0, 'тела трупа в физическом мире нет');

    // Стреляем свежей пулей сквозь позицию трупа на 6 тиков — пуля пролетает сквозь, не останавливаясь и без impact по зомби.
    world.drainEvents();
    const b2 = injectBullet(world, {
        x: corpseX - 200,
        y: corpseY,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 2400,
        damage: 10,
        ownerId: p1.id
    });
    runTicks(world, 6, world.lastNowMs);
    assert.ok(world.projectiles.has(b2.id), 'новая пуля пролетела сквозь труп насквозь и не остановилась о него');
    assert.ok(!impactsOfZ(world.drainEvents()).some((e) => e.id === z0.id), 'попадания по трупу не эмитят impact');
});

function impactsOfZ(events: readonly import('../../../shared/protocol.ts').GameEvent[]) {
    return events.filter((e) => e.type === 'impact');
}

test('World зомби: порядок players — сначала живые, в конце трупы; бюджет RecipientDelta не вытесняет живых трупами', () => {
    const world = new World({ seed: 11, mapSeed: 42, bossCount: 1, zombieCount: 32, zombieCorpseMs: 30_000 });
    const selfP = placePlayer(world, 'self-p', 3072, 3072);
    for (let i = 1; i < 100; i++) {
        placePlayer(world, `pl-${i}`, 3072 + (i % 10) * 40, 3072 + Math.floor(i / 10) * 40);
    }
    runTicks(world, 4, 0);
    assert.ok(world.boss?.inWorld);

    // Убиваем 20 из 32 зомби (12 живых зомби остаются — волна не стартует, 20 трупов лежат в 30 с окне).
    for (let i = 0; i < 20; i++) world.damageZombie(world.zombies[i], ZOMBIE_MAX_HP * 2, world.lastNowMs);
    runTicks(world, 1, world.lastNowMs);

    const states = world.buildPlayerStates();
    const deadIdx = states.map((s, i) => (s.isDead && isZombieId(s.id) ? i : -1)).filter((i) => i >= 0);
    assert.equal(deadIdx.length, 20, '20 трупов присутствуют в buildPlayerStates');
    const lastAliveIdx = states.map((s, i) => (!s.isDead ? i : -1)).findLast((i) => i >= 0) ?? -1;
    assert.ok(
        deadIdx.length > 0 && (deadIdx[0] ?? 0) > lastAliveIdx,
        'все живые (люди, босс, живые зомби) идут строго раньше любого трупа'
    );

    const delta = new RecipientDelta();
    const nowMs = world.lastNowMs;
    const input = {
        self: world.buildSelfState(selfP, nowMs),
        centerX: selfP.body.position.x,
        centerY: selfP.body.position.y,
        radius: MAX_VIEW_RADIUS,
        players: states.map((st) => ({ id: st.id, state: st, json: JSON.stringify(st), x: st.x, y: st.y })),
        objects: [],
        events: [],
        tick: world.tick,
        serverTimeMs: nowMs
    };
    const built = delta.buildJson(input);
    assert.ok(built !== null);
    const msg = parseServerMessage(JSON.parse(built.json));
    assert.ok(msg !== null && msg.type === 'snapshot', 'снимок проходит валидатор');
    assert.ok(msg.players.length <= MAX_PLAYERS_PER_SNAPSHOT);

    // Живых в сумме 99 чужих людей + босс + 12 живых зомби = 112 < бюджета MAX_PLAYERS_PER_SNAPSHOT — ВСЕ живые обязаны попасть, трупы берут только остаток.
    const gotIds = new Set(msg.players.map((p) => p.id));
    for (const st of states) {
        if (!st.isDead && st.id !== selfP.id) {
            assert.ok(gotIds.has(st.id), `живая сущность ${st.id} НЕ вытеснена трупом`);
        }
    }
    assert.equal(
        msg.players.filter((p) => p.isDead).length,
        20,
        `без переполнения (${112 + 20} < ${MAX_PLAYERS_PER_SNAPSHOT}) все живые и все 20 трупов переданы`
    );

    // Отдельный получатель с переполненным входом (112 живых + 50 трупов = 162 записи > бюджета): живые идут первыми по порядку buildPlayerStates.
    const livingNonSelf = states.filter((s) => !s.isDead && s.id !== selfP.id);
    assert.equal(livingNonSelf.length, 112);
    const extraCorpses = Array.from({ length: 50 }, (_, i) => {
        const st = states[deadIdx[i % deadIdx.length]];
        return { ...st, id: `zombie-extra-corpse-${i}` };
    });
    const overStates = [...livingNonSelf, ...extraCorpses];
    const freshDelta = new RecipientDelta();
    const overInput = {
        ...input,
        players: overStates.map((st) => ({ id: st.id, state: st, json: JSON.stringify(st), x: st.x, y: st.y }))
    };
    const bOver = freshDelta.buildJson(overInput);
    assert.ok(bOver);
    const msgOver = parseServerMessage(JSON.parse(bOver.json));
    assert.ok(msgOver !== null && msgOver.type === 'snapshot');
    const overIds = new Set(msgOver.players.map((p) => p.id));
    assert.equal(
        msgOver.players.length,
        MAX_PLAYERS_PER_SNAPSHOT,
        'бюджет players равен MAX_PLAYERS_PER_SNAPSHOT при переполнении входа'
    );
    for (const st of livingNonSelf) {
        assert.ok(
            overIds.has(st.id),
            `при переполнении бюджета живой ${st.id} всё равно на месте, трупы не вытеснили его`
        );
    }
    assert.equal(
        msgOver.players.filter((p) => p.isDead).length,
        MAX_PLAYERS_PER_SNAPSHOT - 112,
        'трупы заняли ровно остаток бюджета'
    );
});

test('World зомби: кламп zombieCorpseMs (NaN/Infinity/отрицательные → дефолт 30 с, конечный >= 0 принимается)', () => {
    for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, -5]) {
        const w = new World({ seed: 3, mapSeed: 42, zombieCount: 1, zombieCorpseMs: bad });
        placePlayer(w, 'p1', 1000, 1000);
        runTicks(w, 3, 0);
        const z = w.zombies[0];
        const diedAt = w.lastNowMs + STEP_MS;
        w.step(1 / 60, diedAt);
        w.damageZombie(z, ZOMBIE_MAX_HP * 2, diedAt);
        assert.equal(
            z.corpseUntilMs,
            diedAt + ZOMBIE_CORPSE_SNAPSHOT_MS,
            `при zombieCorpseMs=${bad} применён дефолт 30 с, без бесконечного TTL`
        );
        w.step(1 / 60, diedAt + ZOMBIE_CORPSE_SNAPSHOT_MS + 1);
        assert.ok(
            !w.buildPlayerStates().some((s) => s.id === z.id && s.isDead),
            `при zombieCorpseMs=${bad} труп не зависает в players навсегда (слот уже жив после волны 8 с)`
        );
    }

    const zero = new World({ seed: 3, mapSeed: 42, zombieCount: 1, zombieCorpseMs: 0 });
    placePlayer(zero, 'p1', 1000, 1000);
    runTicks(zero, 3, 0);
    const zz = zero.zombies[0];
    zero.damageZombie(zz, ZOMBIE_MAX_HP * 2, zero.lastNowMs);
    assert.equal(zz.inWorld, false, 'при zombieCorpseMs=0 тело сразу убрано из мира');
    assert.equal(
        zz.corpseUntilMs,
        zero.lastNowMs,
        'при zombieCorpseMs=0 corpseUntilMs равен моменту смерти (не подменён дефолтом)'
    );
    assert.ok(
        !zero.buildPlayerStates().some((s) => s.id === zz.id && s.isDead),
        'при zombieCorpseMs=0 трупная запись сразу не попадает в players'
    );

    const exact = new World({ seed: 3, mapSeed: 42, zombieCount: 1, zombieCorpseMs: 250 });
    placePlayer(exact, 'p1', 1000, 1000);
    runTicks(exact, 3, 0);
    const ez = exact.zombies[0];
    exact.damageZombie(ez, ZOMBIE_MAX_HP * 2, exact.lastNowMs);
    assert.equal(ez.corpseUntilMs, exact.lastNowMs + 250, 'конечное неотрицательное zombieCorpseMs принимается');
});

test('World зомби: melee не бьёт сквозь укрытие между центрами, а после уборки укрытия бьёт с той же позиции', () => {
    const world = makeZombieWorld(0, 1);
    clearObjects(world);
    const bunker = world.spawnObject('bunker', 3200, 3000, 0.4);
    const pp = { x: 3125, y: 2934 };
    const zp = { x: 3197, y: 2899 };
    const p = placePlayer(world, 'p1', pp.x, pp.y);
    let nowMs = runTicks(world, 2, 0);
    const z = world.zombies[0];
    z.nextAttackAtMs = nowMs;
    world.drainEvents();

    const stepHeld = (ticks: number): void => {
        for (let i = 0; i < ticks; i++) {
            Matter.Body.setPosition(z.body, zp);
            Matter.Body.setVelocity(z.body, { x: 0, y: 0 });
            Matter.Body.setPosition(p.body, pp);
            Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
            world.step(1 / 60, (nowMs += STEP_MS));
        }
    };

    stepHeld(90);
    assert.equal(p.hp, 100, 'укрытие между центрами блокирует melee-удар');
    assert.equal(world.drainEvents().filter((e) => e.type === 'playerDamaged').length, 0);

    world.removeWorldObjectNow(bunker.id);
    stepHeld(90);
    assert.ok(p.hp < 100, `после снятия укрытия тот же удар попадает: hp=${p.hp}`);
    assert.ok(world.drainEvents().some((e) => e.type === 'playerDamaged' && e.id === p.id));
});

test('World зомби: таймер волны, истёкший без живых игроков, спавнит пачку один раз при возвращении игрока', () => {
    const world = makeZombieWorld(0, 3);
    clearObjects(world);
    const p = placePlayer(world, 'p1', 3072, 3072);
    let nowMs = runTicks(world, 3, 0);
    for (const z of world.zombies) {
        assert.equal(z.inWorld, true);
        assert.equal(z.teleportSeq, 1);
    }

    for (const z of world.zombies) world.damageZombie(z, ZOMBIE_MAX_HP * 2, nowMs);
    world.setConnected(p, false);
    nowMs = runTicks(world, Math.ceil((ZOMBIE_WAVE_DELAY_MS + 500) / STEP_MS), nowMs);
    assert.ok(
        world.zombies.every((z) => !z.inWorld),
        'пока нет живых подключённых игроков новая пачка не спавнится даже после дедлайна'
    );

    world.setConnected(p, true);
    // Штатный клиент после reconnect сразу присылает input с viewRadius (снимает гейт ожидания первого viewRadius).
    world.applyInput(p, baseInput({ seq: p.lastInputSeq + 1, viewRadius: p.viewRadius }));
    Matter.Body.setPosition(p.body, { x: 3072, y: 3072 });
    nowMs = runTicks(world, 1, nowMs);
    for (const z of world.zombies) {
        assert.equal(z.inWorld, true, 'просроченная волна появляется сразу после появления живой цели');
        assert.equal(z.teleportSeq, 2);
        assert.equal(countBodyInEngine(world, z.body), 1);
    }

    nowMs = runTicks(world, 120, nowMs);
    assert.ok(nowMs > 0);
    for (const z of world.zombies) {
        assert.equal(z.inWorld, true);
        assert.equal(z.teleportSeq, 2, 'волна не переспавнивается повторно каждый тик');
        assert.equal(countBodyInEngine(world, z.body), 1);
    }
});

test('zombieCount и zombieCountFromEnv ограничивают размер пачки разумными пределами', () => {
    assert.equal(zombieCountFromEnv({}), ZOMBIE_GROUP_SIZE);
    assert.equal(zombieCountFromEnv({ GUNGAME_BOSSES: '0' }), 0);
    assert.equal(zombieCountFromEnv({ GUNGAME_BOSSES: '0', GUNGAME_ZOMBIES: '3' }), 3);
    assert.equal(zombieCountFromEnv({ GUNGAME_ZOMBIES: '0' }), 0);
    assert.equal(zombieCountFromEnv({ GUNGAME_ZOMBIES: '5' }), 5);
    assert.equal(zombieCountFromEnv({ GUNGAME_ZOMBIES: '-2' }), 0);
    assert.equal(zombieCountFromEnv({ GUNGAME_ZOMBIES: '100' }), ZOMBIE_MAX_GROUP_SIZE);
    assert.equal(zombieCountFromEnv({ GUNGAME_ZOMBIES: '99' }), ZOMBIE_MAX_GROUP_SIZE);
    assert.equal(zombieCountFromEnv({ GUNGAME_ZOMBIES: '-5' }), 0);
    assert.equal(zombieCountFromEnv({ GUNGAME_ZOMBIES: 'мусор' }), ZOMBIE_GROUP_SIZE);
    // Пустая/пробельная/нечисловая строка трактуется как незаданная: дефолт зависит от GUNGAME_BOSSES, явный '0' — выключает.
    for (const raw of ['', '   ', '\t', 'abc', 'NaN', 'Infinity']) {
        for (const bosses of [undefined, '1']) {
            const env = {
                ...(bosses !== undefined ? { GUNGAME_BOSSES: bosses } : {}),
                GUNGAME_ZOMBIES: raw
            };
            assert.equal(
                zombieCountFromEnv(env),
                ZOMBIE_GROUP_SIZE,
                `bosses=${bosses} raw=${JSON.stringify(raw)} → дефолт пачки`
            );
        }
        assert.equal(
            zombieCountFromEnv({ GUNGAME_BOSSES: '0', GUNGAME_ZOMBIES: raw }),
            0,
            `GUNGAME_BOSSES=0 и raw=${JSON.stringify(raw)} → зомби выключены (fallback по боссам)`
        );
    }

    assert.equal(new World({ zombieCount: -4 }).zombies.length, 0);
    assert.equal(new World({ zombieCount: Number.POSITIVE_INFINITY }).zombies.length, 0);
    assert.equal(new World({ zombieCount: Number.NaN }).zombies.length, 0);
    assert.equal(new World({ zombieCount: 100 }).zombies.length, ZOMBIE_MAX_GROUP_SIZE);
});

function killAllAndMeasureNextWave(
    world: World,
    expectedPlayerCount: number,
    expectedSize: number,
    expectedDelayMs: number
): void {
    const killNow = world.lastNowMs;
    for (const z of world.zombies) {
        if (z.inWorld) world.damageZombie(z, 999_999, killNow);
    }
    assert.equal(world.zombies.filter((z) => z.inWorld).length, 0, 'все зомби убиты на старте отсчёта');
    for (let tick = 1; tick < 60 * 20; tick++) {
        world.step(STEP_SECONDS, killNow + tick * STEP_MS);
        const alive = world.zombies.filter((z) => z.inWorld);
        if (alive.length > 0) {
            const dtMs = world.lastNowMs - killNow;
            assert.equal(
                alive.length,
                expectedSize,
                `при ${expectedPlayerCount} игроках пачка = ${expectedSize} (фактически ${alive.length})`
            );
            assert.ok(
                dtMs >= expectedDelayMs - 1e-6 && dtMs <= expectedDelayMs + STEP_MS + 1e-6,
                `пауза волны ≈ ${expectedDelayMs} мс (фактически ${dtMs.toFixed(1)})`
            );
            return;
        }
    }
    assert.fail(`волна размером ${expectedSize} не заспавнилась за 20 с`);
}

test('World autoScaleZombies: пачки 3/6/9/12 и паузы 8/7/6/5 с по числу игроков; без autoScale явная пачка не меняется', () => {
    assert.equal(zombieAutoScaleFromEnv({}), true);
    assert.equal(zombieAutoScaleFromEnv({ GUNGAME_ZOMBIES: '  ' }), true);
    assert.equal(zombieAutoScaleFromEnv({ GUNGAME_ZOMBIES: 'abc' }), true);
    assert.equal(zombieAutoScaleFromEnv({ GUNGAME_ZOMBIES: '0' }), false);
    assert.equal(zombieAutoScaleFromEnv({ GUNGAME_ZOMBIES: '5' }), false);

    const world = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 3, autoScaleZombies: true });
    clearObjects(world);
    const spots = [
        { x: 3072, y: 3072 },
        { x: 3112, y: 3072 },
        { x: 3072, y: 3112 },
        { x: 3112, y: 3112 }
    ];
    const players: ServerPlayer[] = [];
    players.push(placePlayer(world, 'p1', spots[0].x, spots[0].y));
    world.step(STEP_SECONDS, STEP_MS); // первая волна соло — 3 зомби
    assert.equal(world.zombies.filter((z) => z.inWorld).length, 3);

    const cases: Array<[number, number, number]> = [
        [1, 3, ZOMBIE_WAVE_DELAY_MS],
        [2, 6, 7000],
        [3, 9, 6000],
        [4, 12, 5000]
    ];
    for (const [targetPlayers, size, delay] of cases) {
        while (players.length < targetPlayers) {
            const p = spots[players.length];
            players.push(placePlayer(world, `p${players.length + 1}`, p.x, p.y));
        }
        killAllAndMeasureNextWave(world, targetPlayers, size, delay);
    }

    // Снижение числа игроков с 4 до 3: следующая волна снова 9 и 6 с, а лишние слоты вычищаются после TTL трупа вне орды.
    world.setConnected(players[3], false);
    killAllAndMeasureNextWave(world, 3, 9, 6000);
    for (const z of world.zombies) {
        if (z.inWorld) world.damageZombie(z, 999_999, world.lastNowMs);
    }
    for (const p of players) world.setConnected(p, false);
    const cleanupStart = world.lastNowMs;
    for (let k = 1; k <= 60 * 35; k++) world.step(STEP_SECONDS, cleanupStart + k * STEP_MS);
    assert.equal(
        world.zombies.length,
        3,
        'дополнительные слоты (slot >= baseZombieCount) после смерти и TTL трупа вне орды удалены, базовые 3 остаются'
    );

    // Программный API по умолчанию без autoScaleZombies сохраняет явный zombieCount = 3 и паузу 8 с даже при 4 игроках.
    const fixedWorld = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 3 });
    clearObjects(fixedWorld);
    for (let i = 0; i < 4; i++) placePlayer(fixedWorld, `f${i + 1}`, spots[i].x, spots[i].y);
    fixedWorld.step(STEP_SECONDS, STEP_MS);
    assert.equal(fixedWorld.zombies.filter((z) => z.inWorld).length, 3);
    killAllAndMeasureNextWave(fixedWorld, 4, 3, ZOMBIE_WAVE_DELAY_MS);
});

function makeZombieHearingScenario() {
    const world = makeZombieWorld(0, 1);
    clearObjects(world);
    const p = placePlayer(world, 'p1', 3072, 3072);
    let nowMs = runTicks(world, 3, 0);
    const z = world.zombies[0];
    const hold = (ticks: number, seqStart: number, trigger: boolean, py = 3000): void => {
        for (let i = 0; i < ticks; i++) {
            Matter.Body.setPosition(z.body, { x: 3000, y: 3000 });
            Matter.Body.setVelocity(z.body, { x: 0, y: 0 });
            Matter.Body.setPosition(p.body, { x: 3000 + ZOMBIE_VISION_RANGE + 600, y: py }); // вне зрения, внутри слуха
            Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
            world.applyInput(p, baseInput({ seq: seqStart + i, aimAngle: Math.PI, trigger }));
            world.step(1 / 60, (nowMs += STEP_MS));
        }
    };
    return { world, p, z, hold, getNow: () => nowMs };
}

test('World зомби: слух в World срабатывает на реальный выстрел человека, но не на пустой магазин или перезарядку', () => {
    // 1. Без выстрелов на 1600 px зомби не видит и не идёт.
    const quiet = makeZombieHearingScenario();
    quiet.hold(40, 1, false);
    assert.equal(quiet.z.ai.targetId, null);
    assert.ok(Math.abs(quiet.z.body.position.x - 3000) < 1);

    // 2. Пустой магазин + удержание спуска: выстрела нет (shotsFired = 0), перезарядка идёт, зомби не слышит.
    const empty = makeZombieHearingScenario();
    empty.p.ammoByWeapon[empty.p.selectedWeapon] = 0;
    empty.hold(30, 1, true);
    assert.equal(empty.world.shotsFired, 0, 'при пустом магазине пули не создаются');
    assert.equal(empty.z.ai.targetId, null, 'пустой курок и перезарядка не дают звукового стимула зомби');

    // 3. Явная перезарядка с полным магазином — тоже тишина для зомби.
    const reloading = makeZombieHearingScenario();
    reloading.p.reloadUntilMs = reloading.getNow() + 10_000;
    reloading.p.reloadForWeapon = reloading.p.selectedWeapon;
    reloading.hold(30, 1, true);
    assert.equal(reloading.world.shotsFired, 0, 'во время перезарядки выстрела нет');
    assert.equal(reloading.z.ai.targetId, null);

    // 4. Реальный выстрел на тех же координатах — зомби слышит и запоминает позицию выстрела.
    const shot = makeZombieHearingScenario();
    shot.hold(1, 1, true);
    assert.equal(shot.world.shotsFired, 1, 'реальный выстрел создан ровно один');
    assert.equal(shot.z.ai.targetId, shot.p.id, 'зомби услышал выстрел человека вне зрения');
    assert.ok(
        shot.z.ai.lastKnownX !== null && shot.z.ai.lastKnownX > 4200,
        'запомнил x позиции выстрела около стрелка'
    );
    assert.ok(
        shot.z.ai.lastKnownY !== null && Math.abs(shot.z.ai.lastKnownY - 3000) < 50,
        'y в пределах смещения дула'
    );

    // 5. После выстрела игрок бесшумно смещается в тёмную точку — lastKnown не следует за ним сквозь туман войны.
    const lkyAfterShot = shot.z.ai.lastKnownY;
    shot.hold(30, 10, false, 3450);
    assert.equal(shot.z.ai.targetId, shot.p.id, 'память цели ещё жива');
    assert.equal(shot.z.ai.lastKnownY, lkyAfterShot, 'без нового выстрела/зрения Y цели не подсматривается');
    assert.ok(
        lkyAfterShot !== null && Math.abs(lkyAfterShot - 3450) > 300,
        'последняя известная точка не равна скрытому y=3450'
    );
});

test('World зомби: зомби не реагируют на босса — даже когда босс рядом и стреляет в них, они не целятся и не кусают его', () => {
    const world = makeZombieWorld(1, 3);
    clearObjects(world);
    const p = placePlayer(world, 'p1', 500, 500);
    const boss = world.boss;
    assert.ok(boss);
    let nowMs = runTicks(world, 5, 0);
    assert.ok(boss.inWorld, 'босс в мире');

    Matter.Body.setPosition(boss.body, { x: 4500, y: 4500 });
    const offsets = [
        { x: 140, y: 0 },
        { x: -140, y: 60 },
        { x: 0, y: -140 }
    ];
    for (let i = 0; i < world.zombies.length; i++) {
        Matter.Body.setPosition(world.zombies[i].body, {
            x: 4500 + offsets[i].x,
            y: 4500 + offsets[i].y
        });
        Matter.Body.setVelocity(world.zombies[i].body, { x: 0, y: 0 });
    }
    world.drainEvents();

    const zFullHp = expectedEnemyMaxHp(ZOMBIE_MAX_HP, world);
    let bossShots = 0;
    let sawZombieHurt = false;
    let zombieDamagedEvents = 0;
    for (let t = 0; t < 180; t++) {
        // Игрок далеко (~5.6 тыс. px — вне слуха и зрения) и не стреляет; держим его на месте.
        Matter.Body.setPosition(p.body, { x: 500, y: 500 });
        Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
        world.step(1 / 60, (nowMs += STEP_MS));
        const events = world.drainEvents();
        bossShots += events.filter((e) => e.type === 'playerShot' && e.playerId === BOSS_ID).length;
        zombieDamagedEvents += events.filter((e) => e.type === 'playerDamaged' && isZombieId(e.id)).length;
        assert.ok(!events.some((e) => e.type === 'zombieAttack'), 'ни один зомби не начал замах укуса по боссу');
        for (const z of world.zombies) {
            assert.notEqual(z.ai.targetId, BOSS_ID, 'целью ИИ зомби никогда не является босс');
            assert.notEqual(z.biteTargetId, BOSS_ID);
            if (z.inWorld && z.hp < zFullHp) sawZombieHurt = true;
        }
    }
    assert.ok(bossShots > 0, 'босс стрелял по близким зомби (есть playerShot от BOSS_ID)');
    assert.ok(sawZombieHurt, 'пули босса реально ранили зомби в World');
    assert.equal(zombieDamagedEvents, 0, 'по зомби не создаются события playerDamaged');
    assert.equal(boss.hp, expectedEnemyMaxHp(BOSS_MAX_HP, world), 'босс не получил melee-урона от зомби');
});

test('World зомби: босс стреляет по близкому зомби, а за далёким зомби не охотится и не целится', () => {
    // 1. Близкий зомби: босс переключается с далёкого человека на близкого зомби и наносит ему урон именно своими пулями (26).
    const nearWorld = makeZombieWorld(1, 2);
    clearObjects(nearWorld);
    placePlayer(nearWorld, 'p1', 600, 600); // человек далеко от босса (3072, 3072)
    let nowMs = runTicks(nearWorld, 4, 0);
    const boss = nearWorld.boss;
    assert.ok(boss && boss.inWorld);
    Matter.Body.setPosition(boss.body, { x: 3072, y: 3072 });
    Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });
    const [zb] = nearWorld.zombies;
    Matter.Body.setPosition(zb.body, { x: 3072 + 550, y: 3072 });
    Matter.Body.setVelocity(zb.body, { x: 0, y: 0 });
    if (nearWorld.zombies[1]) {
        Matter.Body.setPosition(nearWorld.zombies[1].body, { x: 5000, y: 5000 });
    }
    nearWorld.drainEvents();

    let bossShotCount = 0;
    for (let t = 0; t < 360; t++) {
        nowMs = runTicks(nearWorld, 1, nowMs);
        const evs = nearWorld.drainEvents();
        bossShotCount += evs.filter((e) => e.type === 'playerShot' && e.playerId === BOSS_ID).length;
        if (!zb.inWorld) break;
        // Держим целевого зомби в разумной близости (1500 px > AGGRO не делаем — держим в 700 px впереди босса на LOS).
        if (Math.hypot(zb.body.position.x - boss.body.position.x, zb.body.position.y - boss.body.position.y) > 850) {
            Matter.Body.setPosition(zb.body, { x: boss.body.position.x + 700, y: boss.body.position.y });
            Matter.Body.setVelocity(zb.body, { x: 0, y: 0 });
        }
    }
    const zbFullHp = expectedEnemyMaxHp(ZOMBIE_MAX_HP, nearWorld);
    assert.ok(bossShotCount > 0, 'босс выпустил серверные выстрелы (playerShot с id босса для клиентского BossView)');
    assert.ok(!zb.inWorld || zb.hp < zbFullHp, `зомби получил урон от огня босса (hp=${zb.hp}, inWorld=${zb.inWorld})`);
    if (zb.inWorld) {
        assert.equal(
            (zbFullHp - zb.hp) % BOSS_BULLET_DAMAGE,
            0,
            'урон зомби кратен BOSS_BULLET_DAMAGE — попали именно пули босса, а не что-то постороннее'
        );
    }

    // 2. Далёкий зомби (1800 px > BOSS_ZOMBIE_AGGRO_RANGE = 1200): босс никогда не берёт его целью и не ранит.
    const farWorld = makeZombieWorld(1, 1);
    clearObjects(farWorld);
    placePlayer(farWorld, 'p1', 600, 600);
    runTicks(farWorld, 4, 0);
    const fb = farWorld.boss;
    assert.ok(fb && fb.inWorld);
    const fz = farWorld.zombies[0];
    Matter.Body.setPosition(fb.body, { x: 3072, y: 3072 });
    let farNow = farWorld.lastNowMs;
    let targetedFarZombie = false;
    for (let t = 0; t < 180; t++) {
        // Зомби стоит на фиксированной точке в 1800 px от босса; игрок далеко и молчит.
        Matter.Body.setPosition(fz.body, { x: 3072 + 1800, y: 3072 });
        Matter.Body.setVelocity(fz.body, { x: 0, y: 0 });
        fb.body.position.x = 3072;
        fb.body.position.y = 3072;
        Matter.Body.setVelocity(fb.body, { x: 0, y: 0 });
        farWorld.step(1 / 60, (farNow += STEP_MS));
        if (fb.ai.targetId === fz.id) targetedFarZombie = true;
        farWorld.drainEvents();
    }
    assert.equal(targetedFarZombie, false, 'босс ни разу не выбрал зомби дальше BOSS_ZOMBIE_AGGRO_RANGE');
    assert.equal(fz.hp, expectedEnemyMaxHp(ZOMBIE_MAX_HP, farWorld), 'далёкий зомби не получил урона от босса');
});

test('World зомби: взрыв смерти босса ранит и отбрасывает зомби через applyBlast ровно один раз и без цепного зацикливания', () => {
    const world = makeZombieWorld(1, 3);
    clearObjects(world);
    placePlayer(world, 'p1', 500, 500);
    const nowMs = runTicks(world, 5, 0);
    const boss = world.boss;
    assert.ok(boss && boss.inWorld);
    Matter.Body.setPosition(boss.body, { x: 3072, y: 3072 });
    const offsets = [
        [150, 0],
        [-150, 40],
        [0, -150]
    ];
    world.zombies.forEach((z, i) => {
        Matter.Body.setPosition(z.body, { x: 3072 + offsets[i][0], y: 3072 + offsets[i][1] });
        Matter.Body.setVelocity(z.body, { x: 0, y: 0 });
    });
    const hpBefore = world.zombies.map((z) => z.hp);
    world.drainEvents();

    world.damageBoss(BOSS_MAX_HP * 2, nowMs);
    assert.equal(boss.inWorld, false);
    const deathEvents = world.drainEvents();
    assert.equal(deathEvents.filter((e) => e.type === 'explosion' && e.id === BOSS_ID).length, 1);
    world.zombies.forEach((z, i) => {
        assert.ok(
            !z.inWorld || z.hp < hpBefore[i],
            `взрыв смерти босса ранил зомби #${i} (было ${hpBefore[i]}, стало ${z.hp})`
        );
    });

    const after = runTicks(world, 120, nowMs);
    assert.ok(after > nowMs);
    const later = world.drainEvents();
    assert.equal(
        later.filter((e) => e.type === 'explosion' && e.id === BOSS_ID).length,
        0,
        'за 2 с после смерти босса повторных взрывов босса не возникает'
    );
});

test('World зомби: укус идёт через damagePlayer и сбрасывает таймер регенерации HP (HEALTH_REGEN_DELAY_MS)', () => {
    const world = makeZombieWorld(0, 1);
    clearObjects(world);
    const p = placePlayer(world, 'p1', 3000, 3000);
    let nowMs = runTicks(world, 3, 0);
    const z = world.zombies[0];

    // Заранее раним игрока, чтобы до первой порции регена оставалось всего ~350 мс.
    world.damagePlayer(p, 40, nowMs);
    assert.equal(p.hp, 60);
    p.nextRegenAtMs = nowMs + 350;

    // Держим зомби в 60 px с прострелом, пока не начнётся замах, затем дожидаемся щелчка укуса.
    let biteDone = false;
    for (let t = 0; t < 60 && !biteDone; t++) {
        Matter.Body.setPosition(z.body, { x: 3060, y: 3000 });
        Matter.Body.setVelocity(z.body, { x: 0, y: 0 });
        Matter.Body.setPosition(p.body, { x: 3000, y: 3000 });
        Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
        z.nextAttackAtMs = Math.min(z.nextAttackAtMs, nowMs);
        nowMs = runTicks(world, 1, nowMs);
        if (
            world.drainEvents().some((e) => e.type === 'playerDamaged' && e.id === p.id && e.damage === ZOMBIE_DAMAGE)
        ) {
            biteDone = true;
        }
    }
    assert.ok(biteDone, 'зомби нанёс укус на ZOMBIE_DAMAGE');
    assert.equal(p.hp, 60 - ZOMBIE_DAMAGE, 'укус снизил HP ровно на ZOMBIE_DAMAGE через damagePlayer');
    assert.equal(
        p.nextRegenAtMs,
        p.lastDamageAtMs + HEALTH_REGEN_DELAY_MS,
        'таймер регенерации сброшен укусом на полные HEALTH_REGEN_DELAY_MS'
    );

    // Держим игрока далеко от зомби: старый таймер (nowMs+350) сработал бы уже через ~350 мс — после сброса регенерации нет.
    for (let t = 0; t < Math.ceil((HEALTH_REGEN_DELAY_MS - 300) / STEP_MS); t++) {
        Matter.Body.setPosition(p.body, { x: 800, y: 800 });
        Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
        nowMs = runTicks(world, 1, nowMs);
    }
    assert.equal(p.hp, 60 - ZOMBIE_DAMAGE, 'до истечения нового HEALTH_REGEN_DELAY_MS регенерация не началась');
});

test('World + RecipientDelta: 100 людей + босс + 32 зомби (живые и трупы) в MAX_VIEW_RADIUS дают валидный снимок без превышения players', () => {
    const world = new World({
        seed: 11,
        mapSeed: 42,
        bossCount: 1,
        zombieCount: ZOMBIE_MAX_GROUP_SIZE
    });
    const selfP = placePlayer(world, 'self-p1', 3072, 3072);
    for (let i = 1; i < MAX_PLAYERS; i++) {
        const a = (i / MAX_PLAYERS) * Math.PI * 2;
        const r = 800 + (i % 7) * 200;
        placePlayer(world, `p${i + 1}`, 3072 + Math.cos(a) * r, 3072 + Math.sin(a) * r);
    }
    runTicks(world, 4, 0);
    assert.ok(world.boss?.inWorld, 'босс жив и в мире');
    assert.equal(world.zombies.filter((z) => z.inWorld).length, ZOMBIE_MAX_GROUP_SIZE);

    // Убиваем 12 из 32 зомби: часть слотов в окне трупа (isDead: true), часть живые — оба вида одновременно в players снимка мира.
    for (let i = 0; i < 12; i++) world.damageZombie(world.zombies[i], ZOMBIE_MAX_HP * 2, world.lastNowMs);
    const worldStates = world.buildPlayerStates();
    assert.equal(worldStates.length, MAX_PLAYERS + 1 + ZOMBIE_MAX_GROUP_SIZE);
    assert.equal(worldStates.filter((s) => isZombieId(s.id) && s.isDead).length, 12, '12 трупов зомби в окне снимка');
    assert.equal(worldStates.filter((s) => isZombieId(s.id) && !s.isDead).length, 20, '20 живых зомби в снимке');

    const entries = worldStates.map((p) => ({
        id: p.id,
        state: p,
        json: JSON.stringify(p),
        x: p.x,
        y: p.y
    }));
    const delta = new RecipientDelta();
    const input = {
        self: world.buildSelfState(selfP, world.lastNowMs),
        centerX: 3072,
        centerY: 3072,
        radius: MAX_VIEW_RADIUS, // покрывает всю арену 6144×6144 из центра
        players: entries,
        objects: [],
        events: [],
        tick: world.tick,
        serverTimeMs: world.lastNowMs
    };

    // Два подряд кадра (baseline + delta без изменений) обязаны проходить валидатор (раньше players=132 > 128 давал null).
    for (const step of [1, 2]) {
        const built = delta.buildJson(input);
        assert.ok(built !== null);
        const msg = parseServerMessage(JSON.parse(built.json));
        assert.ok(msg !== null && msg.type === 'snapshot', `кадр ${step} принят parseServerMessage`);
        assert.ok(msg.players.length <= MAX_PLAYERS_PER_SNAPSHOT);
        if (step === 1) {
            assert.equal(
                msg.players.length,
                MAX_PLAYERS + ZOMBIE_MAX_GROUP_SIZE,
                'все 99 чужих людей + босс + 32 зомби доставлены'
            );
            assert.ok(
                msg.players.some((p) => p.id === BOSS_ID),
                'босс присутствует в players'
            );
            assert.equal(msg.players.filter((p) => isZombieId(p.id)).length, ZOMBIE_MAX_GROUP_SIZE);
            assert.equal(msg.players.filter((p) => !isZombieId(p.id) && p.id !== BOSS_ID).length, MAX_PLAYERS - 1);
        }
        delta.commitAfterSend(input);
    }
});

test('P1-2 гейт первого viewRadius: до input.viewRadius стартовая группа НЕ ставится по дефолтному 2715, после viewRadius встаёт сразу и вне клампнутого worldView', () => {
    const world = new World({ seed: 7, mapSeed: 42, bossCount: 0, zombieCount: 3 });
    const p = placeRawPlayer(world, 'p1', 1100, 1100); // позиция у края, worldView = [0, 0, 5120, 2880]
    let now = world.lastNowMs;
    const aliveZombies = (): number => world.buildPlayerStates().filter((s) => isZombieId(s.id) && !s.isDead).length;

    // Первые ~200 мс (< ZOMBIE_VIEW_INPUT_WAIT_MAX_MS) клиент шлёт input БЕЗ viewRadius — гейт держит спавн:
    let seq = 0;
    const steps200ms = Math.round(200 / STEP_MS);
    for (let i = 0; i < steps200ms; i++) {
        now += STEP_MS;
        world.applyInput(p, baseInput({ seq: ++seq })); // viewRadius отсутствует в input
        world.step(STEP_SECONDS, now);
    }
    assert.equal(p.hasViewRadiusInput, false, 'input без viewRadius не выставляет hasViewRadiusInput');
    assert.equal(
        aliveZombies(),
        0,
        `до получения viewRadius живых зомби 0, а не 3 по дефолту 2715 (фактически ${aliveZombies()})`
    );

    // Реальный клиентский расчёт viewRadius от клампнутого worldView текущего кадра:
    const rect = computeClampedWorldViewRect(p.body.position.x, p.body.position.y, 2560, 1440, world.worldSize);
    const vr = Math.max(DEFAULT_VIEW_RADIUS, computeRequiredViewRadius(rect, p.body.position.x, p.body.position.y));
    assert.equal(vr, 4672, `viewRadius для worldView [0,0,5120,2880] от (1100,1100) = 4672, получено ${vr}`);

    world.applyInput(p, baseInput({ seq: ++seq, viewRadius: vr }));
    assert.equal(p.hasViewRadiusInput, true);
    now += STEP_MS;
    world.step(STEP_SECONDS, now); // ровно один следующий тик — спавн сразу, без ожидания 8 с

    const spawnedZombies = world.zombies.filter((z) => z.inWorld && z.hp > 0);
    assert.equal(aliveZombies(), 3, 'после получения viewRadius группа встаёт на ближайшем тике (3 особи)');
    for (const z of world.zombies) assert.equal(z.teleportSeq, 1, 'стартовый телепорт слота teleportSeq = 1');

    // Проверка по КЛАМПНУТОМУ реальному worldView прямоугольнику без margin, а не по старому |dx| < hw вокруг self:
    const rNow = computeClampedWorldViewRect(p.body.position.x, p.body.position.y, 2560, 1440, world.worldSize);
    for (const z of spawnedZombies) {
        const x = z.body.position.x;
        const y = z.body.position.y;
        assert.ok(
            !(x > rNow.x && x < rNow.x + rNow.width && y > rNow.y && y < rNow.y + rNow.height),
            'зомби вне реального клампнутого worldView'
        );
        assert.ok(Math.hypot(x - p.body.position.x, y - p.body.position.y) >= p.viewRadius, 'и вне круга viewRadius');
    }

    // Служебные поля только на сервере: self 16 ключей, player.input 7 ключей:
    const self = world.buildSelfState(p, world.lastNowMs);
    assert.equal(Object.keys(self).length, 16);
    assert.equal('hasViewRadiusInput' in self, false);
    assert.equal('viewRadius' in self, false);
    assert.equal(Object.keys(p.input).length, 7);
});

test('P1-2 гейт viewRadius: дедлайн ZOMBIE_VIEW_INPUT_WAIT_MAX_MS для молчащего клиента и сброс ожидания при reconnect', () => {
    const world = new World({ seed: 9, mapSeed: 42, bossCount: 0, zombieCount: 3 });
    const p = placeRawPlayer(world, 'p1', 3072, 3072);
    let now = world.lastNowMs;
    let spawnedAtMs: number | null = null;
    let firstWaitStart: number | null = null;
    const maxTicks = Math.ceil((ZOMBIE_VIEW_INPUT_WAIT_MAX_MS * 3) / STEP_MS);
    for (let t = 0; t < maxTicks; t++) {
        now += STEP_MS;
        world.applyInput(p, baseInput({ seq: t + 1 })); // молчащий по viewRadius клиент
        world.step(STEP_SECONDS, now);
        if (p.viewRadiusWaitStartMs !== null && firstWaitStart === null) firstWaitStart = p.viewRadiusWaitStartMs;
        const alive = world.zombies.filter((z) => z.inWorld && z.hp > 0).length;
        if (alive > 0 && spawnedAtMs === null) spawnedAtMs = now;
    }
    assert.ok(firstWaitStart !== null && spawnedAtMs !== null, 'молчащий клиент не остаётся без зомби навсегда');
    assert.ok(
        spawnedAtMs >= (firstWaitStart as number) + ZOMBIE_VIEW_INPUT_WAIT_MAX_MS - EPS_TEST,
        'спавн НЕ раньше дедлайна'
    );
    assert.ok(
        spawnedAtMs <= (firstWaitStart as number) + ZOMBIE_VIEW_INPUT_WAIT_MAX_MS + 5 * STEP_MS,
        'спавн сразу после дедлайна (мягкая деградация по текущему viewRadius)'
    );

    // Reconnect: сброс флага и таймера ожидания; до нового viewRadius волна ждёт заново в пределах дедлайна.
    world.applyInput(p, baseInput({ seq: maxTicks + 1, viewRadius: DEFAULT_VIEW_RADIUS }));
    assert.equal(p.hasViewRadiusInput, true);
    for (const z of world.zombies) world.damageZombie(z, ZOMBIE_MAX_HP * 2, now);
    world.setConnected(p, false);
    assert.equal(p.hasViewRadiusInput, false);
    assert.equal(p.viewRadiusWaitStartMs, null);
    now = runTicks(world, Math.ceil((ZOMBIE_WAVE_DELAY_MS + 200) / STEP_MS), now);
    world.setConnected(p, true);
    assert.equal(p.hasViewRadiusInput, false, 'после reconnect ждём свежий viewRadius от клиента');

    // Даже прямой applyInput с NaN/Infinity viewRadius флаг не ставит:
    now += STEP_MS;
    world.applyInput(p, baseInput({ seq: 900_001, viewRadius: Number.NaN }));
    world.step(STEP_SECONDS, now);
    assert.equal(p.hasViewRadiusInput, false, 'NaN viewRadius не выставляет флаг');

    const beforeDeadlineTicks = Math.floor((ZOMBIE_VIEW_INPUT_WAIT_MAX_MS - 150) / STEP_MS);
    for (let i = 0; i < beforeDeadlineTicks; i++) {
        now += STEP_MS;
        world.applyInput(p, baseInput({ seq: 900_100 + i })); // input без viewRadius
        world.step(STEP_SECONDS, now);
    }
    assert.equal(
        world.zombies.filter((z) => z.inWorld && z.hp > 0).length,
        0,
        'после reconnect до нового viewRadius и до дедлайна волна не ставится'
    );

    world.applyInput(p, baseInput({ seq: 999_999, viewRadius: DEFAULT_VIEW_RADIUS }));
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.ok(
        world.zombies.filter((z) => z.inWorld && z.hp > 0).length === 3,
        'после нового viewRadius волна встаёт сразу'
    );
});
const EPS_TEST = 1;
