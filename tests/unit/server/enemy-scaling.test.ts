import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { World } from '../../../server/World.ts';
import type { ServerPlayer } from '../../../server/World.ts';
import {
    BOSS_MAX_HP,
    BOSS_ID,
    ENEMY_HP_MULT_1P,
    ENEMY_HP_MULT_2P,
    HORDE_DURATION_MS,
    HORDE_SIZE_MULT_3P,
    HORDE_SIZE_MULT_4P,
    HORDE_SOLO_SIZE_MULT,
    STEP_MS,
    STEP_SECONDS,
    ZOMBIE_MAX_GROUP_SIZE,
    ZOMBIE_MAX_HP,
    ZOMBIE_BOSS_MAX_HP,
    ZOMBIE_WAVE_DELAY_MS,
    enemyHpMultiplierForPlayers,
    hordeSizeMultiplierForPlayers,
    normalWaveDelayMsForPlayers,
    normalWaveSizeForPlayers
} from '../../../shared/constants.ts';

import { countBodyInEngine, placePlayer, placePlayerWithViewRadius, runTicks } from './worldTestUtils.ts';

function clearObjects(world: World): void {
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
    world.drainEvents();
}

function keepAlive(world: World, p: ServerPlayer): void {
    p.isDead = false;
    p.hp = 100;
    p.respawnAtMs = 0;
    p.nextRegenAtMs = Number.POSITIVE_INFINITY;
    if (countBodyInEngine(world, p.body) === 0) {
        Matter.Composite.add(world.engine.world, p.body);
        p.inWorld = true;
    }
}

function zombieSnapshotHp(world: World, id: string): number {
    const st = world.buildPlayerStates().find((s) => s.id === id);
    assert.ok(st, `зомби ${id} есть в buildPlayerStates`);
    return st.hp;
}

function bossSnapshotHp(world: World): number {
    const st = world.buildPlayerStates().find((s) => s.id === BOSS_ID);
    assert.ok(st, 'босс есть в buildPlayerStates');
    return st.hp;
}

test('Множители сложности по числу игроков: HP 0.8/0.9/1, орда 0.9/1/1.2/1.4, обычные волны ×1/×2/×3/×4 и паузы 8/7/6/5 с', () => {
    assert.equal(ENEMY_HP_MULT_1P, 0.8);
    assert.equal(ENEMY_HP_MULT_2P, 0.9);
    assert.equal(HORDE_SOLO_SIZE_MULT, 0.9);
    assert.equal(HORDE_SIZE_MULT_3P, 1.2);
    assert.equal(HORDE_SIZE_MULT_4P, 1.4);
    for (const n of [0, 1]) {
        assert.equal(enemyHpMultiplierForPlayers(n), 0.8, `${n} игроков → HP врагов 80%`);
        assert.equal(hordeSizeMultiplierForPlayers(n), 0.9, `${n} игроков → орда 90%`);
    }
    assert.equal(enemyHpMultiplierForPlayers(2), 0.9);
    assert.equal(hordeSizeMultiplierForPlayers(2), 1);
    assert.equal(hordeSizeMultiplierForPlayers(3), 1.2);
    for (const n of [4, 10, 100]) {
        assert.equal(enemyHpMultiplierForPlayers(n), 1);
        assert.equal(hordeSizeMultiplierForPlayers(n), 1.4);
    }

    // Base group of 3: 1/2/3/4 players spawn 3/6/9/12 zombies with 8000/7000/6000/5000 ms delays.
    assert.deepEqual(
        [1, 2, 3, 4, 8].map((n) => normalWaveSizeForPlayers(n, 3)),
        [3, 6, 9, 12, 12]
    );
    assert.deepEqual(
        [1, 2, 3, 4, 8].map((n) => normalWaveDelayMsForPlayers(n)),
        [8000, 7000, 6000, 5000, 5000]
    );
    assert.equal(normalWaveSizeForPlayers(4, 0), 0, 'zombieCount=0 отключает обычные пачки независимо от онлайна');
    assert.equal(
        normalWaveSizeForPlayers(4, 20),
        ZOMBIE_MAX_GROUP_SIZE,
        'размер пачки ограничен ZOMBIE_MAX_GROUP_SIZE'
    );
    assert.equal(normalWaveSizeForPlayers(4, Number.NaN), 0);
});

test('HP зомби: −20% в соло, −10% в дуо, базовое при 3+; живые масштабируются пропорционально; HP героев не трогается', () => {
    assert.equal(ZOMBIE_MAX_HP, 100);
    const world = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 3 });
    clearObjects(world);
    const p1 = placePlayerWithViewRadius(world, 'p1', 3072, 3072);
    runTicks(world, 3, 0);
    assert.equal(world.zombies.filter((z) => z.inWorld).length, 3);

    // Solo: maximum 80, full snapshot health bar 100, player HP exactly 100.
    for (const z of world.zombies) {
        assert.equal(z.hp, 80);
        assert.equal(zombieSnapshotHp(world, z.id), 100);
    }
    world.damagePlayer(p1, 27);
    p1.nextRegenAtMs = Number.POSITIVE_INFINITY; // disable regeneration during checks to detect any change to player HP
    assert.equal(p1.hp, 73);

    const [z0, z1] = world.zombies;
    world.damageZombie(z0, 16, world.lastNowMs); // 80 → 64 (80% of health bar)
    assert.equal(z0.hp, 64);
    assert.equal(zombieSnapshotHp(world, z0.id), 80);

    // Second player: living zombie maximum 90, current HP scaled proportionally (64/80*90 = 72), same health-bar percentage.
    const p2 = placePlayerWithViewRadius(world, 'p2', 1000, 1000);
    assert.equal(z0.hp, 72);
    assert.equal(zombieSnapshotHp(world, z0.id), 80);
    assert.equal(z1.hp, 90);
    assert.equal(zombieSnapshotHp(world, z1.id), 100);
    assert.equal(p1.hp, 73);
    assert.equal(p2.hp, 100);

    // Third and fourth players: maximum 100 (64/80*100 = 80 for the injured zombie); HP does not change further.
    const p3 = placePlayerWithViewRadius(world, 'p3', 500, 500);
    assert.equal(z0.hp, 80);
    assert.equal(z1.hp, 100);
    assert.equal(zombieSnapshotHp(world, z0.id), 80);
    const p4 = placePlayerWithViewRadius(world, 'p4', 5800, 5800);
    assert.equal(z0.hp, 80);
    assert.equal(z1.hp, 100);

    // Offline players do not count: remove p4 → 3 players (100), disconnect p3 → 2 players (90).
    world.removePlayer(p4);
    assert.equal(z1.hp, 100);
    world.setConnected(p3, false);
    assert.equal(z1.hp, 90);

    // A dead but connected player still counts online (p1 and dead p2 → duo 90, no jumps during the 2-second death).
    world.killPlayer(p2, world.lastNowMs);
    assert.equal(p2.isDead && p2.connected, true);
    assert.equal(z1.hp, 90);
    // removePlayer changes the multiplier immediately (2→1 connected): z1 goes from 90 to 80 before step.
    world.removePlayer(p2);
    assert.equal(world.players.has(p2.id), false);
    assert.equal(z1.hp, 80);

    // addPlayer with connected: false does not increase the multiplier until explicit setConnected(true).
    const pOffline = world.addPlayer('p-offline', { x: 500, y: 500, connected: false });
    assert.equal(pOffline.connected, false);
    assert.equal(z1.hp, 80);
    world.setConnected(pOffline, true);
    assert.equal(z1.hp, 90);
    world.setConnected(pOffline, false); // only p1 connected again → solo 80
    assert.equal(z1.hp, 80);
    assert.equal(z0.hp, 64, 'z0 вернулся к 64 из 80 HP после всех переходов числа игроков');
    assert.equal(p1.hp, 73);

    // A new solo wave spawns with 80 HP and a full normalized health bar of 100.
    for (const z of world.zombies) world.damageZombie(z, ZOMBIE_MAX_HP * 2, world.lastNowMs);
    assert.ok(world.zombies.every((z) => !z.inWorld));
    runTicks(world, Math.ceil(ZOMBIE_WAVE_DELAY_MS / STEP_MS) + 10, world.lastNowMs);
    for (const z of world.zombies) {
        assert.equal(z.inWorld, true);
        assert.equal(z.hp, 80);
        assert.equal(zombieSnapshotHp(world, z.id), 100);
    }
    assert.equal(p1.hp, 73, 'HP героя не менялось ни от числа игроков, ни от респавна волн врагов');
});

test('HP босса: 960 в соло, 1080 в дуо, 1200 при 3+, пропорциональный пересчёт без скачка полоски и респавн с учётом соло', () => {
    const world = new World({ seed: 7, mapSeed: 42, bossCount: 1, zombieCount: 0 });
    clearObjects(world);
    const p1 = placePlayerWithViewRadius(world, 'p1', 3072, 3072);
    p1.nextRegenAtMs = Number.POSITIVE_INFINITY;
    runTicks(world, 2, 0);
    const boss = world.boss;
    assert.ok(boss && boss.inWorld);
    assert.equal(boss.hp, 960);
    assert.equal(bossSnapshotHp(world), 100);

    world.damageBoss(120, world.lastNowMs);
    assert.equal(boss.hp, 840);
    assert.equal(bossSnapshotHp(world), Math.ceil((840 * 100) / 960)); // 88

    const p2 = placePlayerWithViewRadius(world, 'p2', 1000, 1000);
    assert.equal(boss.hp, 945);
    assert.equal(bossSnapshotHp(world), 88);

    const p3 = placePlayerWithViewRadius(world, 'p3', 500, 500);
    assert.equal(boss.hp, 1050);
    assert.equal(bossSnapshotHp(world), 88);
    assert.equal(p1.hp, 100);
    assert.equal(p2.hp, 100);
    assert.equal(p3.hp, 100);

    world.setConnected(p2, false);
    world.setConnected(p3, false);
    assert.equal(boss.hp, 840);
    assert.equal(bossSnapshotHp(world), 88);

    const tKill = world.lastNowMs;
    world.damageBoss(BOSS_MAX_HP * 2, tKill);
    assert.equal(boss.inWorld, false);
    keepAlive(world, p1);
    world.step(STEP_SECONDS, tKill + HORDE_DURATION_MS);
    assert.equal(boss.inWorld, true, 'босс возродился после конца орды при живом игроке');
    assert.equal(boss.kind, 'zombie', 'после орды возродился зомби-босс');
    assert.equal(boss.hp, ZOMBIE_BOSS_MAX_HP * 0.8, 'при 1 игроке респавн зомби-босса даёт 2400 * 0.8 = 1920 HP');
    assert.equal(bossSnapshotHp(world), 100);

    // HP scaling also works for the zombie boss (0.8 -> 0.9 -> 0.8 proportionally, without health-bar jumps).
    const p2zb = placePlayerWithViewRadius(world, 'p2zb', 900, 900);
    assert.equal(boss.hp, ZOMBIE_BOSS_MAX_HP * 0.9);
    assert.equal(bossSnapshotHp(world), 100);
    world.setConnected(p2zb, false);
    assert.equal(boss.hp, ZOMBIE_BOSS_MAX_HP * 0.8);
    assert.equal(bossSnapshotHp(world), 100);
});

test('Орда: при 1 игроке пачка 9 и потолок 36 живых; при 2 игроках пачка 10 и потолок 40 живых', () => {
    const solo = new World({ seed: 7, mapSeed: 42, bossCount: 1, zombieCount: 0 });
    clearObjects(solo);
    const p1 = placePlayer(solo, 'p1', 3072, 3072);
    p1.nextRegenAtMs = Number.POSITIVE_INFINITY;
    solo.step(STEP_SECONDS, STEP_MS);
    solo.damageBoss(BOSS_MAX_HP * 2, STEP_MS);
    const soloKillMs = STEP_MS;

    let now = soloKillMs + STEP_MS;
    keepAlive(solo, p1);
    solo.step(STEP_SECONDS, now);
    const firstSolo = solo.zombies.filter((z) => z.inWorld && z.hp > 0).length;
    assert.equal(firstSolo, 9, 'первый выброс орды в соло = 9 зомби');

    let soloMax = firstSolo;
    while (now < soloKillMs + 30_000) {
        now += 100;
        keepAlive(solo, p1);
        solo.step(STEP_SECONDS, now);
        const alive = solo.zombies.filter((z) => z.inWorld && z.hp > 0).length;
        assert.ok(alive <= 36, `в соло живых не больше 36 (сейчас ${alive}, t=${(now - soloKillMs).toFixed(0)})`);
        soloMax = Math.max(soloMax, alive);
    }
    assert.equal(soloMax, 36, 'в соло орда реально доходит до потолка 36 живых');

    const duo = new World({ seed: 7, mapSeed: 42, bossCount: 1, zombieCount: 0 });
    clearObjects(duo);
    const d1 = placePlayer(duo, 'd1', 3072, 3072);
    const d2 = placePlayer(duo, 'd2', 1000, 1000);
    d1.nextRegenAtMs = Number.POSITIVE_INFINITY;
    d2.nextRegenAtMs = Number.POSITIVE_INFINITY;
    duo.step(STEP_SECONDS, STEP_MS);
    duo.damageBoss(BOSS_MAX_HP * 2, STEP_MS);

    let duoNow = STEP_MS + STEP_MS;
    keepAlive(duo, d1);
    keepAlive(duo, d2);
    duo.step(STEP_SECONDS, duoNow);
    const firstDuo = duo.zombies.filter((z) => z.inWorld && z.hp > 0).length;
    assert.equal(firstDuo, 10, 'при 2 игроках первый выброс орды остаётся 10');

    let duoMax = firstDuo;
    while (duoNow < STEP_MS + 30_000) {
        duoNow += 100;
        keepAlive(duo, d1);
        keepAlive(duo, d2);
        duo.step(STEP_SECONDS, duoNow);
        const alive = duo.zombies.filter((z) => z.inWorld && z.hp > 0).length;
        assert.ok(alive <= 40, `в дуо живых не больше 40 (сейчас ${alive})`);
        duoMax = Math.max(duoMax, alive);
    }
    assert.ok(duoMax > 36, `при 2 игроках орда превышает соло-потолок 36 (достигнуто ${duoMax})`);
});
