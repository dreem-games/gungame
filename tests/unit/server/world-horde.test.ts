import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { isCirclePathClear } from '../../../server/bossAi.ts';
import { RecipientDelta } from '../../../server/delta.ts';
import { World } from '../../../server/World.ts';
import type { ServerPlayer } from '../../../server/World.ts';
import { createZombieAiState, stepZombieAi } from '../../../server/zombieAi.ts';
import {
    BOSS_ID,
    BOSS_MAX_HP,
    BOSS_RESPAWN_MS,
    DEFAULT_VIEW_RADIUS,
    HORDE_DURATION_MS,
    HORDE_MAX_ALIVE,
    HORDE_SPAWN_BATCH_SIZE,
    HORDE_SPAWN_CLUSTER_RADIUS,
    HORDE_SPAWN_DURATION_MS,
    HORDE_SPAWN_INTERVAL_MS,
    MAX_VIEW_RADIUS,
    STEP_MS,
    STEP_SECONDS,
    ZOMBIE_CORPSE_SNAPSHOT_MS,
    ZOMBIE_HORDE_SPEED_MAX_MULT,
    ZOMBIE_HORDE_SPEED_MIN_MULT,
    ZOMBIE_MAX_HP,
    ZOMBIE_MOVE_SPEED,
    ZOMBIE_BOSS_MAX_HP,
    ZOMBIE_RADIUS,
    ZOMBIE_RESPAWN_MIN_DIST,
    ZOMBIE_SPAWN_VIEW_MARGIN,
    ZOMBIE_VISION_RANGE,
    hordeSizeMultiplierForPlayers,
    isZombieId
} from '../../../shared/constants.ts';
import { borderWallShapes, makeBoxShape, resolveCircle } from '../../../shared/geometry.ts';
import { PROTOCOL_VERSION } from '../../../shared/protocol.ts';
import type { SnapshotMessage } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';

import { countBodyInEngine, expectedEnemyMaxHp, placePlayer } from './worldTestUtils.ts';

function probeZombieAiDistancePx(moveSpeed?: number): number {
    const ai = createZombieAiState(0);
    let x = 1500;
    const y = 3072;
    const tx = x + 800;
    const dt = 1 / 60;
    for (let i = 0; i < 60; i++) {
        const d = stepZombieAi(ai, {
            x,
            y,
            rotation: 0,
            nowMs: i * (1000 / 60),
            dtSeconds: dt,
            worldSize: 6144,
            obstacles: [],
            targets: [{ id: 'p1', x: tx, y }],
            ...(moveSpeed !== undefined ? { moveSpeed } : {})
        });
        x += d.vx * dt;
    }
    return Math.abs(x - 1500);
}

function clearObjects(world: World): void {
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
    world.drainEvents();
}

function keepAlive(world: World, p: ServerPlayer): void {
    if (p.isDead) {
        p.isDead = false;
        p.hp = 100;
        p.respawnAtMs = 0;
        p.input.trigger = false;
    }
    p.hp = 100;
    if (countBodyInEngine(world, p.body) === 0) {
        Matter.Composite.add(world.engine.world, p.body);
        p.inWorld = true;
    }
}

function makeHordeWorld(mapSeed = 42, zombieCount = 3): World {
    return new World({ seed: 7, mapSeed, bossCount: 1, zombieCount });
}

function killBossNow(world: World, p: ServerPlayer): number {
    let now = Math.max(STEP_MS, world.lastNowMs);
    world.step(STEP_SECONDS, now);
    keepAlive(world, p);
    const boss = world.boss;
    assert.ok(boss, 'мир создан с боссом');
    if (!boss.inWorld) {
        // На старте босс спавнится сразу в stepBoss; если ещё не успел — один шаг уже прошёл выше.
        world.step(STEP_SECONDS, (now += STEP_MS));
        keepAlive(world, p);
    }
    assert.equal(boss.inWorld, true, 'босс жив перед убийством');
    const bossSeq = boss.teleportSeq;
    world.drainEvents();
    world.damageBoss(BOSS_MAX_HP + 500, now);
    assert.equal(boss.inWorld, false, 'босс убит');
    assert.ok(boss.teleportSeq === bossSeq);
    return now;
}

function makeSnap(world: World, p: ServerPlayer, nowMs: number): SnapshotMessage {
    return {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: world.tick,
        serverTimeMs: nowMs,
        self: world.buildSelfState(p, nowMs),
        players: world.buildPlayerStates().filter((st) => st.id !== p.id),
        objects: world.buildObjectStates(),
        removedPlayers: [],
        removedObjects: [],
        events: []
    };
}

test('Константы орды, запуск фазы в killBoss (даже при zombieCount = 0), self.hordeRemainingMs и строгий валидатор', () => {
    assert.equal(HORDE_SPAWN_DURATION_MS, 156_000, '2.6 минуты = 156 000 мс окно спавна орды');
    assert.equal(HORDE_DURATION_MS, 181_200, 'саундтрек и блок босса = 181 200 мс');
    assert.equal(HORDE_SPAWN_INTERVAL_MS, 5000);
    assert.equal(HORDE_SPAWN_BATCH_SIZE, 10);
    assert.equal(HORDE_MAX_ALIVE, 40);
    assert.equal(HORDE_SPAWN_CLUSTER_RADIUS, 180);
    assert.equal(ZOMBIE_HORDE_SPEED_MIN_MULT, 1.2);
    assert.equal(ZOMBIE_HORDE_SPEED_MAX_MULT, 2);
    assert.equal(ZOMBIE_MAX_HP, 100);
    assert.equal(ZOMBIE_SPAWN_VIEW_MARGIN, 96);

    const world = makeHordeWorld(42, 0); // zombieCount = 0 — обычная пачка отключена!
    const p = placePlayer(world, 'p1', 3072, 3072);
    assert.equal(world.zombies.length, 0);

    const outsideSelf = world.buildSelfState(p, world.lastNowMs);
    assert.equal(Object.keys(outsideSelf).length, 16, 'вне орды self остаётся с прежними 16 ключами');
    assert.equal('hordeRemainingMs' in outsideSelf, false, 'вне орды ключа hordeRemainingMs нет');
    assert.ok(parseServerMessage(JSON.parse(JSON.stringify(makeSnap(world, p, world.lastNowMs)))) !== null);

    const tKill = killBossNow(world, p);
    assert.equal(world.hordeStartMs, tKill);
    assert.equal(world.hordeSpawnEndMs, tKill + HORDE_SPAWN_DURATION_MS);
    assert.equal(world.hordeEndMs, tKill + HORDE_DURATION_MS);
    assert.ok(world.isHordeActive(tKill));
    assert.equal(world.boss!.respawnAtMs >= world.hordeEndMs, true, 'boss.respawnAtMs не раньше hordeEndMs');

    const inHordeSelf = world.buildSelfState(p, tKill);
    assert.ok(inHordeSelf.hordeRemainingMs !== undefined && inHordeSelf.hordeRemainingMs > 0);
    const parsed = parseServerMessage(JSON.parse(JSON.stringify(makeSnap(world, p, tKill))));
    assert.ok(parsed !== null && parsed.type === 'snapshot');
    assert.ok(
        parsed.self.hordeRemainingMs !== undefined && parsed.self.hordeRemainingMs > 0,
        'hordeRemainingMs доходит в валидном снимке'
    );

    // Валидатор принимает валидный hordeRemainingMs и отклоняет некорректные значения (строгий null на весь снимок).
    for (const good of [0, 1, HORDE_DURATION_MS, HORDE_DURATION_MS + 60_000]) {
        const raw = JSON.parse(JSON.stringify(makeSnap(world, p, tKill))) as SnapshotMessage;
        raw.self = { ...raw.self, hordeRemainingMs: good };
        const r = parseServerMessage(JSON.parse(JSON.stringify(raw)));
        assert.ok(r !== null && r.type === 'snapshot', `валидное hordeRemainingMs=${good} принято`);
        assert.equal(r.self.hordeRemainingMs, good, 'ключ не срезается валидатором');
    }
    for (const bad of [-5, Number.NaN, Number.POSITIVE_INFINITY, HORDE_DURATION_MS + 60_001, '100', null]) {
        const raw = JSON.parse(JSON.stringify(makeSnap(world, p, tKill))) as { self: Record<string, unknown> };
        raw.self.hordeRemainingMs = bad;
        assert.equal(
            parseServerMessage(JSON.parse(JSON.stringify(raw))),
            null,
            `невалидное hordeRemainingMs=${String(bad)} отклонено`
        );
    }
});

test('Босс НЕ респавнится до конца саундтрека (жёсткий гейт по hordeEndMs даже при раннем boss.respawnAtMs), а после hordeEndMs респавнится', () => {
    const world = makeHordeWorld(42, 3);
    const p = placePlayer(world, 'p1', 3072, 3072);
    const tKill = killBossNow(world, p);
    const boss = world.boss!;
    const seqAtKill = boss.teleportSeq;

    // Злонамеренно ставим старый таймер респавна 12 с — жёсткий предохранитель обязан заблокировать спавн.
    boss.respawnAtMs = tKill + BOSS_RESPAWN_MS;

    world.step(STEP_SECONDS, tKill + BOSS_RESPAWN_MS + 500); // ~12.5 с — старый респавн 12 с уже позади
    assert.equal(boss.inWorld, false, 'через 12.5 с босс НЕ возродился');
    assert.ok(!world.buildPlayerStates().some((s) => s.id === BOSS_ID), 'босса нет в players');
    assert.equal(boss.hp, 0, 'HP босса не восстановлен');

    world.step(STEP_SECONDS, tKill + HORDE_DURATION_MS - 50); // за 50 мс до конца саундтрека
    keepAlive(world, p);
    world.step(STEP_SECONDS, tKill + HORDE_DURATION_MS - 10);
    assert.equal(boss.inWorld, false, 'за 10 мс до hordeEndMs босс всё ещё не возрождён');
    assert.equal(world.isHordeActive(tKill + HORDE_DURATION_MS - 10), true);

    keepAlive(world, p);
    world.step(STEP_SECONDS, tKill + HORDE_DURATION_MS); // ровно hordeEndMs
    assert.equal(world.isHordeActive(tKill + HORDE_DURATION_MS), false, 'после hordeEndMs фаза завершена');
    assert.equal(boss.inWorld, true, 'после окончания саундтрека при живом игроке босс возродился');
    assert.equal(boss.kind, 'zombie', 'после орды возрождается зомби-босс');
    assert.equal(
        boss.hp,
        expectedEnemyMaxHp(ZOMBIE_BOSS_MAX_HP, world),
        'полный HP зомби-босса после орды с учётом шкалы игроков'
    );
    assert.equal(
        world.buildPlayerStates().find((s) => s.id === BOSS_ID)?.bossKind,
        'zombie',
        'запись босса в снимке помечена bossKind: zombie'
    );
    assert.ok(boss.teleportSeq > seqAtKill, 'teleportSeq босса вырос');
    assert.equal(countBodyInEngine(world, boss.body), 1);
    assert.ok(world.buildSelfState(p, world.lastNowMs).hordeRemainingMs === undefined);
});

test('Спавн орды идёт первые 156 с и останавливается при ещё идущем саундтреке; живых одновременно не больше потолка по числу игроков', () => {
    const soloMaxAlive = Math.round(HORDE_MAX_ALIVE * hordeSizeMultiplierForPlayers(1));
    const soloBatch = Math.round(HORDE_SPAWN_BATCH_SIZE * hordeSizeMultiplierForPlayers(1));
    assert.equal(soloMaxAlive, 36);
    assert.equal(soloBatch, 9);

    // A. Без зачистки живых: соло-потолок 36 не превышается ни в одном тике за все 183 с (учитываются и базовые 3 зомби!).
    {
        const world = makeHordeWorld(42, 3);
        const p = placePlayer(world, 'p1', 3072, 3072);
        const tKill = killBossNow(world, p);
        let now = tKill;
        let sawAliveMax = 0;
        const end = tKill + HORDE_DURATION_MS + 2000;
        while (now < end) {
            now += 200; // шаг виртуальных часов 200 мс
            keepAlive(world, p);
            world.step(STEP_SECONDS, now);
            const alive = world.zombies.filter((z) => z.inWorld && z.hp > 0).length;
            sawAliveMax = Math.max(sawAliveMax, alive);
            assert.ok(
                alive <= soloMaxAlive,
                `живых одновременно не больше соло-потолка ${soloMaxAlive}: ${alive} на t=${(now - tKill).toFixed(0)}`
            );
        }
        assert.ok(sawAliveMax >= soloBatch, 'орда реально заспавнилась до потолка/плотной группы');
    }

    // B. С зачисткой части зомби (поддерживаем счётчик ниже потолка): спавнер продолжает выбросы на 30, 90, 155 с и стопится после 156 с,
    // хотя саундтрек/блок босса идут ещё до 181.2 с.
    {
        const world = makeHordeWorld(7, 0); // и при zombieCount = 0 орда идёт полные 156 с
        const p = placePlayer(world, 'p1', 3072, 3072);
        const tKill = killBossNow(world, p);
        let now = tKill;
        const lastSpawnTime = new Map<string, number>();
        const spawnedAtMs: number[] = [];
        const markSpawns = (): void => {
            for (const z of world.zombies) {
                const prev = lastSpawnTime.get(z.id);
                if (z.inWorld && (prev === undefined || z.teleportSeq !== prev)) {
                    spawnedAtMs.push(now);
                }
                lastSpawnTime.set(z.id, z.teleportSeq);
            }
        };
        // Первый кластер при первом тике фазы:
        keepAlive(world, p);
        world.step(STEP_SECONDS, (now += STEP_MS));
        markSpawns();
        assert.ok(spawnedAtMs.length >= soloBatch, 'первый кластер орды вышел сразу в начале фазы');

        const spawnsInWindow = (fromMs: number, toMs: number): number =>
            spawnedAtMs.filter((t) => t >= tKill + fromMs && t <= tKill + toMs).length;

        while (now < tKill + HORDE_DURATION_MS - 1000) {
            now += 250;
            keepAlive(world, p);
            // Раз в ~2 с убиваем половину живых, чтобы освобождать слоты и потолок 40 не блокировал выбросы.
            const alive = world.zombies.filter((z) => z.inWorld);
            if (alive.length >= 20 && now % 2000 < 300) {
                for (const z of alive.slice(0, Math.ceil(alive.length / 2)))
                    world.damageZombie(z, ZOMBIE_MAX_HP * 2, now);
            }
            world.step(STEP_SECONDS, now);
            markSpawns();
            assert.ok(world.zombies.filter((z) => z.inWorld).length <= soloMaxAlive);
        }

        assert.ok(spawnsInWindow(20_000, 32_000) > 0, 'новые кластеры идут около 30 с');
        assert.ok(spawnsInWindow(85_000, 92_000) > 0, 'новые кластеры идут около 90 с');
        assert.ok(spawnsInWindow(150_000, 156_000) > 0, 'новые кластеры идут почти до конца окна (150–156 с)');
        assert.equal(
            spawnsInWindow(HORDE_SPAWN_DURATION_MS + 1_000, HORDE_DURATION_MS - 500),
            0,
            'после 156 с новые зомби орды больше не спавнятся'
        );
        assert.equal(world.boss!.inWorld, false, 'босс всё ещё не возрождён в конце саундтрека');
        assert.ok(world.isHordeActive(now), 'фаза саундтрека ещё активна после 156 с');
    }
});

test('Кластеры орды: компактные («рядом друг с другом»), вне viewRadius и MIN_DIST игроков, без наложений, центры разнообразны', () => {
    const soloBatch = Math.round(HORDE_SPAWN_BATCH_SIZE * hordeSizeMultiplierForPlayers(1));
    for (const mapSeed of [1, 7, 42, 123, 999]) {
        for (const rawPos of [
            { x: 3072, y: 3072 },
            { x: 1300, y: 1300 }
        ]) {
            for (const vr of [DEFAULT_VIEW_RADIUS, 3300]) {
                const world = new World({ seed: mapSeed, mapSeed, bossCount: 1, zombieCount: 0 });
                const safeP = resolveCircle(rawPos.x, rawPos.y, 34, world.physicalColliderShapes(), world.worldSize);
                const p = placePlayer(world, 'p1', safeP.x, safeP.y);
                p.viewRadius = vr;
                const tKill = killBossNow(world, p);
                world.step(STEP_SECONDS, tKill + STEP_MS); // выброс первого кластера
                keepAlive(world, p);

                const alive = world.zombies.filter((z) => z.inWorld && z.hp > 0);
                assert.equal(
                    alive.length,
                    soloBatch,
                    `первый выброс при 1 игроке = ${soloBatch} зомби (zombieCount=0, потолок пуст)`
                );

                let pairSum = 0;
                let pairs = 0;
                for (let i = 0; i < alive.length; i++) {
                    for (const pl of world.players.values()) {
                        const d = Math.hypot(
                            alive[i].body.position.x - pl.body.position.x,
                            alive[i].body.position.y - pl.body.position.y
                        );
                        assert.ok(d >= ZOMBIE_RESPAWN_MIN_DIST, `кластер дальше MIN_DIST (${d.toFixed(0)}) от игрока`);
                        assert.ok(
                            d >= pl.viewRadius,
                            `кластер вне viewRadius игрока (${d.toFixed(0)} >= ${pl.viewRadius})`
                        );
                    }
                    for (let j = i + 1; j < alive.length; j++) {
                        const d = Math.hypot(
                            alive[i].body.position.x - alive[j].body.position.x,
                            alive[i].body.position.y - alive[j].body.position.y
                        );
                        assert.ok(
                            d >= 2 * ZOMBIE_RADIUS - 1,
                            `тела кластера не перекрываются (d=${d.toFixed(1)} >= 55)`
                        );
                        pairSum += d;
                        pairs++;
                    }
                    // У каждого есть сосед по выбросу в пределах 2*HORDE_SPAWN_CLUSTER_RADIUS (360 px).
                    const nearestMate = Math.min(
                        ...alive
                            .filter((o) => o.id !== alive[i].id)
                            .map((o) =>
                                Math.hypot(
                                    o.body.position.x - alive[i].body.position.x,
                                    o.body.position.y - alive[i].body.position.y
                                )
                            )
                    );
                    assert.ok(
                        nearestMate <= 2 * HORDE_SPAWN_CLUSTER_RADIUS,
                        `ближайший сосед по кластеру ${nearestMate.toFixed(1)} ≤ ${2 * HORDE_SPAWN_CLUSTER_RADIUS}`
                    );
                }
                const meanPair = pairSum / pairs;
                assert.ok(
                    meanPair < 400,
                    `средняя попарная дистанция кластера компактная (${meanPair.toFixed(1)} px ≪ 1400)`
                );

                // Каждый заспавненный ордой зомби получил speedMult в [1.2, 2] и полный HP 100.
                const mults = alive.map((z) => z.speedMult);
                for (const m of mults) {
                    assert.ok(
                        m >= ZOMBIE_HORDE_SPEED_MIN_MULT - 1e-9 && m <= ZOMBIE_HORDE_SPEED_MAX_MULT + 1e-9,
                        `speedMult в [1.2, 2]: ${m}`
                    );
                }
                assert.ok(
                    new Set(mults.map((m) => m.toFixed(3))).size >= 3,
                    'множители скорости реально различаются от rng, а не все одинаковые'
                );
            }
        }
    }

    // Центры последовательных выбросов разные (не всегда одна и та же точка).
    const world = makeHordeWorld(77, 0);
    const p = placePlayer(world, 'p1', 3072, 3072);
    const tKill = killBossNow(world, p);
    const clusterCenters: string[] = [];
    let now = tKill;
    for (let c = 0; c < 6; c++) {
        const beforeIds = new Set(world.zombies.filter((z) => z.inWorld).map((z) => z.id));
        const targetMs = now + HORDE_SPAWN_INTERVAL_MS + STEP_MS;
        while (now < targetMs) {
            now += 100;
            keepAlive(world, p);
            // Зачищаем половину, чтобы выбросы продолжали идти.
            const alive = world.zombies.filter((z) => z.inWorld);
            if (alive.length >= 25) for (const z of alive.slice(0, 15)) world.damageZombie(z, ZOMBIE_MAX_HP * 2, now);
            world.step(STEP_SECONDS, now);
        }
        const fresh = world.zombies.filter((z) => z.inWorld && !beforeIds.has(z.id));
        // Переиспользованные слоты тоже вступили в новую жизнь — берём телепорты последнего тика спавна.
        if (fresh.length === 0) {
            const recent = world.zombies.filter((z) => z.inWorld);
            assert.ok(recent.length > 0);
        }
        const allAliveNow = world.zombies.filter((z) => z.inWorld);
        assert.ok(allAliveNow.length > 0);
        // Средняя точка свежего выброса: отслеживаем по максимальному teleportSeq (новые жизни получают +1 за выброс).
        const maxSeq = Math.max(...world.zombies.map((z) => z.teleportSeq));
        const justSpawned = world.zombies.filter((z) => z.inWorld && z.teleportSeq === maxSeq);
        const cx = justSpawned.reduce((s, z) => s + z.body.position.x, 0) / justSpawned.length;
        const cy = justSpawned.reduce((s, z) => s + z.body.position.y, 0) / justSpawned.length;
        clusterCenters.push(`${cx.toFixed(0)},${cy.toFixed(0)}`);
    }
    assert.ok(
        new Set(clusterCenters).size >= 3,
        `разные кластеры выходят из разных мест карты: ${JSON.stringify(clusterCenters)}`
    );
});

test('Скорость и агрессия ИИ: moveSpeed реально задаёт скорость; hordeAggro преследует за пределами 1000 без выстрелов, но огибает стены; после hordeEndMs сброс', () => {
    const dDefault = probeZombieAiDistancePx();
    const dFast = probeZombieAiDistancePx(ZOMBIE_MOVE_SPEED * 2);
    assert.ok(
        Math.abs(dDefault - ZOMBIE_MOVE_SPEED) < 25,
        `дефолтная скорость ИИ = ZOMBIE_MOVE_SPEED (${dDefault.toFixed(1)} ≈ 315)`
    );
    assert.ok(
        dFast > dDefault * 1.85 && dFast < dDefault * 2.15,
        `moveSpeed=630 проходит вдвое больше за 1 с (${dFast.toFixed(1)} px)`
    );

    // 2. hordeAggro: цель на 2600 px (> ZOMBIE_VISION_RANGE = 1000), без единого выстрела — зомби идёт к игроку; без флага — стоит.
    const aiHorde = createZombieAiState(0);
    const aiNormal = createZombieAiState(0);
    let hx = 1000;
    const hy = 3072;
    const tx = 3600;
    const ty = 3072;
    const dt = 1 / 60;
    for (let i = 0; i < 240; i++) {
        const nowMs = i * (1000 / 60);
        const d = stepZombieAi(aiHorde, {
            x: hx,
            y: hy,
            rotation: 0,
            nowMs,
            dtSeconds: dt,
            worldSize: 6144,
            obstacles: borderWallShapes(6144),
            targets: [{ id: 'p1', x: tx, y: ty }],
            hordeAggro: true
        });
        hx += d.vx * dt;
        const dn = stepZombieAi(aiNormal, {
            x: 1000,
            y: hy,
            rotation: 0,
            nowMs,
            dtSeconds: dt,
            worldSize: 6144,
            obstacles: borderWallShapes(6144),
            targets: [{ id: 'p1', x: tx, y: ty }]
        });
        assert.equal(dn.vx, 0, 'обычный ИИ без hordeAggro не двигается к цели за пределами зрения без звука');
    }
    assert.ok(hx - 1000 > 800, `hordeAggro прошёл издалека к игроку за 4 с (${(hx - 1000).toFixed(1)} px)`);
    assert.equal(aiHorde.targetId, 'p1');
    assert.equal(aiHorde.memoryUntilMs, 0, 'в hordeAggro скрытая память lastKnown/memoryUntil не накапливается');

    // Смерть/исчезновение всех людей из targets — цель сбрасывается, зомби стоит без ошибок.
    const dEmpty = stepZombieAi(aiHorde, {
        x: hx,
        y: hy,
        rotation: 0,
        nowMs: 5000,
        dtSeconds: dt,
        worldSize: 6144,
        obstacles: [],
        targets: [],
        hordeAggro: true
    });
    assert.equal(aiHorde.targetId, null);
    assert.equal(dEmpty.vx, 0);

    // 3. Укрытие: при hordeAggro зомби не входит внутрь корпуса стены (обход честный по A*/steer).
    const wall = makeBoxShape('wall', 1250, 3072, 50, 300);
    const aiWall = createZombieAiState(0);
    let wx = 950;
    let wy = 3072;
    let everOverlappedWall = false;
    for (let i = 0; i < 360; i++) {
        const d = stepZombieAi(aiWall, {
            x: wx,
            y: wy,
            rotation: 0,
            nowMs: i * (1000 / 60),
            dtSeconds: dt,
            worldSize: 6144,
            obstacles: [wall],
            targets: [{ id: 'p1', x: 1500, y: 3072 }],
            hordeAggro: true
        });
        wx += d.vx * dt;
        wy += d.vy * dt;
        if (!isCirclePathClear(wx, wy, wx, wy, ZOMBIE_RADIUS, [wall])) everOverlappedWall = true;
    }
    assert.equal(everOverlappedWall, false, 'зомби орды ни разу не вошёл внутрь тела стены на пути к цели');
});

test('В World в фазе орды зомби сближаются с игроком издалека без выстрелов, а после hordeEndMs сбрасывают цели/память и speedMult', () => {
    const world = makeHordeWorld(19, 0);
    clearObjects(world);
    const p = placePlayer(world, 'p1', 3072, 3072);
    p.viewRadius = DEFAULT_VIEW_RADIUS;
    const tKill = killBossNow(world, p);
    world.step(STEP_SECONDS, tKill + STEP_MS); // первый кластер
    keepAlive(world, p);

    const aliveNow = () => world.zombies.filter((z) => z.inWorld);
    const minDistToPlayer = () =>
        Math.min(
            ...aliveNow().map((z) =>
                Math.hypot(z.body.position.x - p.body.position.x, z.body.position.y - p.body.position.y)
            )
        );

    const d0 = minDistToPlayer();
    assert.ok(d0 > ZOMBIE_VISION_RANGE, `стартовый кластер далеко за пределами зрения 1000: ${d0.toFixed(0)} px`);
    let now = world.lastNowMs;
    for (let i = 0; i < 240; i++) {
        now += STEP_MS; // 4 с честных тиков
        keepAlive(world, p);
        world.step(STEP_SECONDS, now);
        for (const z of world.zombies) z.hp = Math.max(z.hp, 1); // удерживаем кластер живым для замера сближения
    }
    const d1 = minDistToPlayer();
    assert.ok(d1 < d0 - 300, `орда сблизилась с игроком на ${(d0 - d1).toFixed(0)} px за 4 с без единого выстрела`);
    for (const z of aliveNow()) assert.equal(z.speedMult >= 1.2 && z.speedMult <= 2, true);

    // Переход через hordeEndMs — единый сброс аггро и скоростных множителей. Разносим игрока и зомби
    // так, чтобы после сброса ни один зомби не видел игрока по обычному зрению 1000 (иначе вернёт цель легально).
    keepAlive(world, p);
    Matter.Body.setPosition(p.body, { x: 500, y: 500 });
    Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
    for (const z of world.zombies) {
        if (z.inWorld) {
            Matter.Body.setPosition(z.body, { x: 4000, y: 4500 });
            Matter.Body.setVelocity(z.body, { x: 0, y: 0 });
        }
    }
    world.step(STEP_SECONDS, world.hordeEndMs + 1);
    assert.equal(world.isHordeActive(world.lastNowMs), false);
    for (const z of world.zombies) {
        if (!z.inWorld) continue;
        assert.equal(z.ai.targetId, null, 'после hordeEndMs цели сброшены');
        assert.equal(z.ai.memoryUntilMs, 0, 'после hordeEndMs память сброшена');
        assert.equal(z.speedMult, 1, 'после hordeEndMs множитель скорости вернулся к 1');
    }
    let nowPost = world.lastNowMs;
    for (let k = 0; k < 20; k++) {
        nowPost += STEP_MS;
        keepAlive(world, p);
        world.step(STEP_SECONDS, nowPost);
    }
    for (const z of world.zombies) {
        if (!z.inWorld) continue;
        assert.equal(z.ai.targetId, null, 'после сброса орды скрытый дальний игрок без выстрелов не преследуется');
    }
});

test('Модель слотов орды: 3 полных цикла «убийство босса → орда → конец» с зачисткой не раздувают массив/тела Matter и не оставляют фантомов в RecipientDelta', () => {
    for (const baseCount of [3, 0]) {
        const world = new World({ seed: 23, mapSeed: 42, bossCount: 1, zombieCount: baseCount });
        const p = placePlayer(world, 'p1', 3072, 3072);
        const delta = new RecipientDelta();
        const model = new Map<string, unknown>();
        let now = 0;
        const sawRemovedExtras: string[] = [];

        const sendDeltaFrame = (): void => {
            const states = world.buildPlayerStates();
            const input = {
                self: world.buildSelfState(p, now),
                centerX: p.body.position.x,
                centerY: p.body.position.y,
                radius: MAX_VIEW_RADIUS,
                players: states.map((st) => ({ id: st.id, state: st, json: JSON.stringify(st), x: st.x, y: st.y })),
                objects: [],
                events: [],
                tick: world.tick,
                serverTimeMs: now
            };
            const built = delta.buildJson(input);
            if (!built) return;
            delta.commitAfterSend(input);
            const msg = parseServerMessage(JSON.parse(built.json));
            assert.ok(msg !== null && msg.type === 'snapshot', 'кадр дельты орды валиден parseServerMessage');
            assert.equal(
                new Set(msg.players.map((pl) => pl.id)).size,
                msg.players.length,
                'в кадре нет дублей id в players'
            );
            if (msg.baseline) model.clear();
            for (const pl of msg.players) model.set(pl.id, pl);
            for (const id of msg.removedPlayers) {
                model.delete(id);
                sawRemovedExtras.push(id);
            }
        };

        for (let cycle = 1; cycle <= 3; cycle++) {
            // Каждый цикл проверяет полную орду от смерти РОБОТА: после прошлой орды возрождается зомби-босс,
            // поэтому добиваем зомби-босса и ждём штатного респавна робота через BOSS_RESPAWN_MS.
            for (let guard = 0; guard < 3000; guard++) {
                if (world.boss && world.boss.inWorld && world.boss.kind === 'robot') break;
                now += STEP_MS;
                keepAlive(world, p);
                if (world.boss && world.boss.inWorld && world.boss.kind === 'zombie') {
                    world.damageBoss(BOSS_MAX_HP * 2, now);
                }
                world.step(STEP_SECONDS, now);
                sendDeltaFrame();
            }
            assert.ok(
                world.boss && world.boss.inWorld && world.boss.kind === 'robot',
                `цикл ${cycle}: живой робот-босс перед убийством и ордой`
            );
            now += 10;
            keepAlive(world, p);
            world.damageBoss(BOSS_MAX_HP * 2, now);
            assert.equal(world.boss!.inWorld, false);

            // Гоняем фазу с кадрами дельты и частичной зачисткой (пул доп. слотов заполняется).
            for (let k = 0; k < 12; k++) {
                now += 4000; // прыжки по 4 с — выбросы идут, кадры дельты идут
                keepAlive(world, p);
                for (const z of world.zombies)
                    if (z.inWorld && z.slot < 2) world.damageZombie(z, ZOMBIE_MAX_HP * 2, now);
                world.step(STEP_SECONDS, now);
                sendDeltaFrame();
            }
            assert.ok(world.zombies.length > baseCount || baseCount === 0, `цикл ${cycle}: доп. слоты использовались`);

            // Доводим время до конца саундтрека + 30 с TTL трупов одним виртуальным скачком на несколько шагов (босс возрождается на hordeEndMs).
            const hEnd = world.hordeEndMs;
            for (let k = 0; k < 6; k++) {
                now = Math.max(now + 100, hEnd + 50);
                keepAlive(world, p);
                world.step(STEP_SECONDS, now);
                sendDeltaFrame();
            }
            // Убиваем всех оставшихся живых зомби и продвигаем nowMs за истечение TTL трупов.
            for (const z of world.zombies) if (z.inWorld) world.damageZombie(z, ZOMBIE_MAX_HP * 2, now);
            now += ZOMBIE_CORPSE_SNAPSHOT_MS + 200;
            keepAlive(world, p);
            // Мелкие шаги после скачка, чтобы дельта отдала removedPlayers вычищенных слотов и клиентская модель синхронизировалась.
            for (let k = 0; k < 10; k++) {
                now += STEP_MS;
                keepAlive(world, p);
                world.step(STEP_SECONDS, now);
                sendDeltaFrame();
            }

            assert.equal(
                world.zombies.length,
                baseCount,
                `цикл ${cycle}: после зачистки массив зомби вернулся к базовому размеру ${baseCount}`
            );
            assert.equal(new Set(world.zombies.map((z) => z.id)).size, world.zombies.length, 'id слотов уникальны');
            const zBodies = Matter.Composite.allBodies(world.engine.world).filter((b) => isZombieId(b.label)).length;
            const aliveZombies = world.zombies.filter((z) => z.inWorld).length;
            assert.equal(
                zBodies,
                aliveZombies,
                `Matter-тела зомби ровно по числу живых (${zBodies} == ${aliveZombies}), без накопления тел`
            );
            const serverVisible = world.buildPlayerStates().filter((st) => st.id !== p.id);
            assert.equal(model.size, serverVisible.length, 'клиентская модель без фантомных id после removedPlayers');
            assert.deepEqual(
                [...model.keys()].toSorted(),
                serverVisible.map((s) => s.id).toSorted(),
                'состав id клиентской модели в точности совпадает с серверными players'
            );
        }
        assert.ok(
            sawRemovedExtras.some((id) => isZombieId(id)),
            'removedPlayers реально присылались получателю'
        );
    }
});
