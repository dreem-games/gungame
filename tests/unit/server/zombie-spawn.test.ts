import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { chooseZombieSpawns, isSpawnAreaFree, type ZombieSpawnPlayer } from '../../../server/mapGen.ts';
import { World } from '../../../server/World.ts';
import {
    DEFAULT_VIEW_RADIUS,
    MAX_VIEW_RADIUS,
    MIN_VIEW_RADIUS,
    PLAYER_RADIUS,
    STEP_MS,
    STEP_SECONDS,
    WALL_THICKNESS,
    ZOMBIE_CORPSE_SNAPSHOT_MS,
    ZOMBIE_MAX_GROUP_SIZE,
    ZOMBIE_MAX_HP,
    ZOMBIE_RADIUS,
    ZOMBIE_RESPAWN_IDEAL_DIST,
    ZOMBIE_RESPAWN_MIN_DIST,
    ZOMBIE_SPAWN_CLEARANCE,
    ZOMBIE_SPAWN_GRID_STEP,
    ZOMBIE_SPAWN_MIN_SEPARATION,
    ZOMBIE_SPAWN_RANDOM_CANDIDATES,
    ZOMBIE_SPAWN_VIEW_MARGIN,
    ZOMBIE_WAVE_DELAY_MS,
    isZombieId
} from '../../../shared/constants.ts';
import { resolveCircle, type ColliderShape } from '../../../shared/geometry.ts';
import { mulberry32 } from '../../../shared/rng.ts';

import { countBodyInEngine, placePlayerWithViewRadius as placePlayer } from './worldTestUtils.ts';

const PLAYER_SPOTS = [
    { x: 3072, y: 3072 },
    { x: 650, y: 650 },
    { x: 5050, y: 5250 },
    { x: 1500, y: 4700 }
];

test('chooseZombieSpawns: группа из 3 зомби на разных seed и позициях игрока разнесена ≥ MIN_SEPARATION, далеко и вне viewRadius', () => {
    const world = new World({ mapSeed: 42, zombieCount: 3 });
    const obstacles = world.physicalColliderShapes();

    for (const viewRadius of [MIN_VIEW_RADIUS, DEFAULT_VIEW_RADIUS, 3300]) {
        for (const p of PLAYER_SPOTS) {
            for (let seed = 1; seed <= 15; seed++) {
                const pts = chooseZombieSpawns(3, [{ ...p, viewRadius }], obstacles, mulberry32(seed), world.worldSize);
                assert.equal(pts.length, 3);
                for (const pt of pts) {
                    assert.ok(
                        isSpawnAreaFree(pt.x, pt.y, ZOMBIE_RADIUS + ZOMBIE_SPAWN_CLEARANCE, obstacles, world.worldSize),
                        'точка спавна свободна от укрытий и стен с запасом корпуса'
                    );
                    const resolved = resolveCircle(pt.x, pt.y, ZOMBIE_RADIUS, obstacles, world.worldSize);
                    assert.ok(
                        Math.hypot(resolved.x - pt.x, resolved.y - pt.y) < 1e-6,
                        'resolveCircle не сдвигает уже свободную точку'
                    );
                    const dp = Math.hypot(pt.x - p.x, pt.y - p.y);
                    assert.ok(
                        dp >= ZOMBIE_RESPAWN_MIN_DIST,
                        `зомби не ближе ZOMBIE_RESPAWN_MIN_DIST к игроку: ${dp.toFixed(1)}`
                    );
                    assert.ok(
                        dp >= viewRadius + ZOMBIE_SPAWN_VIEW_MARGIN - 1,
                        `зомби появляется вне viewRadius=${viewRadius} игрока, а не на экране: dist=${dp.toFixed(1)}`
                    );
                }
                for (let i = 0; i < pts.length; i++) {
                    for (let j = i + 1; j < pts.length; j++) {
                        const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
                        assert.ok(
                            d >= ZOMBIE_SPAWN_MIN_SEPARATION,
                            `попарная дистанция между зомби группы ≥ ${ZOMBIE_SPAWN_MIN_SEPARATION}: ${d.toFixed(1)} (seed ${seed})`
                        );
                    }
                }
            }
        }
    }
});

test('chooseZombieSpawns: большая группа из ZOMBIE_MAX_GROUP_SIZE (32) тоже разнесена, без наложений, вне viewRadius и не ближе MIN_DIST', () => {
    const world = new World({ mapSeed: 42, zombieCount: ZOMBIE_MAX_GROUP_SIZE });
    const obstacles = world.physicalColliderShapes();
    const p = { x: 3072, y: 3072, viewRadius: DEFAULT_VIEW_RADIUS };

    for (const seed of [1, 7, 42, 12345]) {
        const pts = chooseZombieSpawns(ZOMBIE_MAX_GROUP_SIZE, [p], obstacles, mulberry32(seed), world.worldSize);
        assert.equal(pts.length, ZOMBIE_MAX_GROUP_SIZE);
        let minPair = Infinity;
        for (const pt of pts) {
            assert.ok(
                isSpawnAreaFree(pt.x, pt.y, ZOMBIE_RADIUS + ZOMBIE_SPAWN_CLEARANCE, obstacles, world.worldSize),
                'каждый из 32 зомби стоит в свободной от укрытий точке'
            );
            const dp = Math.hypot(pt.x - p.x, pt.y - p.y);
            assert.ok(
                dp >= ZOMBIE_RESPAWN_MIN_DIST,
                `все 32 зомби далеко от игрока: ${dp.toFixed(1)} >= ${ZOMBIE_RESPAWN_MIN_DIST}`
            );
            assert.ok(dp >= p.viewRadius, `все 32 зомби вне viewRadius игрока: ${dp.toFixed(1)} >= ${p.viewRadius}`);
        }
        for (let i = 0; i < pts.length; i++) {
            for (let j = i + 1; j < pts.length; j++) {
                const d = Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y);
                if (d < minPair) minPair = d;
            }
        }
        // Для 32 точек вне круга viewRadius потолок 1400 недостижим, но maximin держит большой зазор (замер > 350 px).
        assert.ok(minPair >= 350, `32 зомби разнесены по карте, а не кучкой: minPair=${minPair.toFixed(1)} >= 350`);
        assert.ok(minPair > ZOMBIE_RADIUS * 4, 'тела зомби гарантированно не перекрываются друг другом');
    }
});

test('chooseZombieSpawns: детерминизм, фиксированное число обращений к rng и конечное время при нескольких игроках', () => {
    const world = new World({ mapSeed: 7, zombieCount: ZOMBIE_MAX_GROUP_SIZE });
    const obstacles = world.physicalColliderShapes();
    const players = [
        { x: 1200, y: 1200, viewRadius: DEFAULT_VIEW_RADIUS },
        { x: 4900, y: 4900, viewRadius: DEFAULT_VIEW_RADIUS },
        { x: 4900, y: 1200, viewRadius: MIN_VIEW_RADIUS },
        { x: 1200, y: 4900, viewRadius: 4000 }
    ];

    let calls32 = 0;
    const rng32 = mulberry32(99);
    const counted32 = (): number => {
        calls32++;
        return rng32();
    };
    const t0 = performance.now();
    const a = chooseZombieSpawns(ZOMBIE_MAX_GROUP_SIZE, players, obstacles, counted32, world.worldSize);
    const elapsedMs = performance.now() - t0;
    assert.equal(
        calls32,
        2 * ZOMBIE_SPAWN_RANDOM_CANDIDATES,
        'число обращений к rng фиксировано и не зависит от числа зомби'
    );
    assert.ok(elapsedMs < 1000, `выбор 32 точек ограничен по времени (${elapsedMs.toFixed(1)} мс)`);

    const b = chooseZombieSpawns(ZOMBIE_MAX_GROUP_SIZE, players, obstacles, mulberry32(99), world.worldSize);
    assert.deepEqual(a, b, 'одинаковый seed и входы дают бит-в-бит те же точки');

    for (const n of [0, 1, 3, ZOMBIE_MAX_GROUP_SIZE]) {
        let callsN = 0;
        chooseZombieSpawns(
            n,
            players,
            obstacles,
            () => {
                callsN++;
                return 0.5; // вырожденный rng — число вызовов всё равно фиксировано, без циклов отклонения
            },
            world.worldSize
        );
        assert.equal(
            callsN,
            2 * ZOMBIE_SPAWN_RANDOM_CANDIDATES,
            `для count=${n} и вырожденного rng вызывается ровно 2*RANDOM_CANDIDATES раз`
        );
    }

    // 4 перекрывающихся viewRadius делают основное множество пустым: fallback максимизирует minPlayerDist.
    const minDistsA = a.map((pt) => Math.min(...players.map((pl) => Math.hypot(pt.x - pl.x, pt.y - pl.y))));
    const distinctA = new Set(a.map((pt) => `${pt.x}:${pt.y}`));
    assert.equal(distinctA.size, ZOMBIE_MAX_GROUP_SIZE, 'fallback выбирает разные кандидаты, а не одну точку 32 раза');
    assert.ok(
        Math.min(...minDistsA) >= 1800,
        `fallback держит зомби максимально далеко от ближайшего игрока (факт минимум ${Math.min(...minDistsA).toFixed(1)})`
    );

    const three = chooseZombieSpawns(3, players, obstacles, mulberry32(99), world.worldSize);
    for (const pt of three) {
        for (const pl of players) {
            assert.ok(
                Math.hypot(pt.x - pl.x, pt.y - pl.y) >= ZOMBIE_RESPAWN_MIN_DIST,
                'для реальной тройки в этом fallback каждая точка достигает MIN_DIST до каждого игрока'
            );
        }
    }
});

const TARGET_MARGIN = 96; // литерал целевого запаса 96 px — предпосылки тестов не зависят от значения константы

// Точный базовый свободный пул chooseZombieSpawns при данном seed (та же сетка и те же 2*RANDOM_CANDIDATES вытяжек rng).
function freeCandidatePool(
    obstacles: readonly ColliderShape[],
    worldSize: number,
    seed: number
): { x: number; y: number }[] {
    const clearRadius = ZOMBIE_RADIUS + ZOMBIE_SPAWN_CLEARANCE;
    const minB = WALL_THICKNESS + clearRadius;
    const maxB = worldSize - WALL_THICKNESS - clearRadius;
    const candidates: { x: number; y: number }[] = [];
    for (let x = minB; x <= maxB; x += ZOMBIE_SPAWN_GRID_STEP) {
        for (let y = minB; y <= maxB; y += ZOMBIE_SPAWN_GRID_STEP) candidates.push({ x, y });
    }
    const rng = mulberry32(seed);
    for (let i = 0; i < ZOMBIE_SPAWN_RANDOM_CANDIDATES; i++) {
        candidates.push({ x: minB + rng() * (maxB - minB), y: minB + rng() * (maxB - minB) });
    }
    return candidates.filter((c) => isSpawnAreaFree(c.x, c.y, clearRadius, obstacles, worldSize));
}

function inMainSet(c: { x: number; y: number }, players: readonly ZombieSpawnPlayer[]): boolean {
    return players.every((p) => {
        const d = Math.hypot(c.x - p.x, c.y - p.y);
        return d >= ZOMBIE_RESPAWN_MIN_DIST && d >= (p.viewRadius ?? DEFAULT_VIEW_RADIUS) + TARGET_MARGIN;
    });
}

function inSafetyContour(c: { x: number; y: number }, players: readonly ZombieSpawnPlayer[]): boolean {
    return players.every((p) => {
        const d = Math.hypot(c.x - p.x, c.y - p.y);
        return d >= ZOMBIE_RESPAWN_MIN_DIST && d >= (p.viewRadius ?? DEFAULT_VIEW_RADIUS);
    });
}

// Минимальный попарный зазор uncapped-maximin префикса длины count (верхняя граница достижимого минимального зазора в множестве).
function maximinMinPair(pool: readonly { x: number; y: number }[], count: number): number {
    const chosen: { x: number; y: number }[] = [];
    const used = new Uint8Array(pool.length);
    for (let s = 0; s < Math.min(count, pool.length); s++) {
        let bestIdx = -1;
        let bestSep = Number.NEGATIVE_INFINITY;
        for (let i = 0; i < pool.length; i++) {
            if (used[i]) continue;
            let minZ = Number.POSITIVE_INFINITY;
            for (const prev of chosen) minZ = Math.min(minZ, Math.hypot(pool[i].x - prev.x, pool[i].y - prev.y));
            if (minZ > bestSep) {
                bestSep = minZ;
                bestIdx = i;
            }
        }
        used[bestIdx] = 1;
        chosen.push(pool[bestIdx]);
    }
    if (chosen.length < 2) return chosen.length === 1 ? Number.POSITIVE_INFINITY : 0;
    let minPair = Number.POSITIVE_INFINITY;
    for (let i = 0; i < chosen.length; i++) {
        for (let j = i + 1; j < chosen.length; j++) {
            minPair = Math.min(minPair, Math.hypot(chosen[i].x - chosen[j].x, chosen[i].y - chosen[j].y));
        }
    }
    return minPair;
}

interface SpawnStats {
    pairChecks: number;
    minClearView: number;
    minClearMinDist: number;
    minPairBody: number;
}

function newSpawnStats(): SpawnStats {
    return {
        pairChecks: 0,
        minClearView: Number.POSITIVE_INFINITY,
        minClearMinDist: Number.POSITIVE_INFINITY,
        minPairBody: Number.POSITIVE_INFINITY
    };
}

// Единая проверка финальных Matter-позиций после world.step (включая Engine.update тика спавна).
function assertSpawnBodies(
    world: World,
    players: readonly { x: number; y: number; viewRadius: number }[],
    protectView: boolean,
    label: string,
    stats: SpawnStats
): void {
    for (const z of world.zombies) {
        assert.equal(z.inWorld, true, `${label}: слот ${z.id} в мире`);
        assert.equal(countBodyInEngine(world, z.body), 1, `${label}: Matter-тело добавлено ровно один раз`);
        for (const p of players) {
            const d = Math.hypot(z.body.position.x - p.x, z.body.position.y - p.y);
            stats.minClearView = Math.min(stats.minClearView, d - p.viewRadius);
            stats.minClearMinDist = Math.min(stats.minClearMinDist, d - ZOMBIE_RESPAWN_MIN_DIST);
            stats.pairChecks++;
            if (protectView) {
                assert.ok(
                    d >= p.viewRadius,
                    `${label}: пост-resolveCircle Matter-тело вне viewRadius игрока: dist=${d.toFixed(2)} >= ${p.viewRadius}`
                );
                assert.ok(
                    d >= ZOMBIE_RESPAWN_MIN_DIST,
                    `${label}: пост-resolveCircle Matter-тело не ближе MIN_DIST: ${d.toFixed(2)}`
                );
            }
        }
    }
    for (let i = 0; i < world.zombies.length; i++) {
        for (let j = i + 1; j < world.zombies.length; j++) {
            const a = world.zombies[i].body.position;
            const b = world.zombies[j].body.position;
            const d = Math.hypot(a.x - b.x, a.y - b.y);
            stats.minPairBody = Math.min(stats.minPairBody, d);
            assert.ok(
                d >= 2 * ZOMBIE_RADIUS - 1e-3,
                `${label}: попарного пересечения корпусов нет (dist=${d.toFixed(2)} >= ${2 * ZOMBIE_RADIUS})`
            );
        }
    }
}

test('chooseZombieSpawns: вне viewRadius — ЖЁСТКИЙ фильтр до попарного разноса (ни один не на экране, даже если снаружи зазор < 1400)', () => {
    const world = new World({ mapSeed: 42, zombieCount: 3 });
    const obstacles = world.physicalColliderShapes();

    const singleCases: { count: number; p: ZombieSpawnPlayer }[] = [
        { count: 8, p: { x: 1500, y: 3072, viewRadius: 3300 } },
        { count: 8, p: { x: 2000, y: 2000, viewRadius: 3400 } },
        { count: 8, p: { x: 1500, y: 3072, viewRadius: 3800 } }
    ];

    for (const { count, p } of singleCases) {
        for (let seed = 1; seed <= 10; seed++) {
            const free = freeCandidatePool(obstacles, world.worldSize, seed);
            const outside = free.filter((c) => inMainSet(c, [p]));
            const insideVr = free.filter(
                (c) => Math.hypot(c.x - p.x, c.y - p.y) < (p.viewRadius ?? DEFAULT_VIEW_RADIUS)
            );
            assert.ok(outside.length > 0, `основное множество непусто (vr=${p.viewRadius}, seed ${seed})`);
            const outsidePair = maximinMinPair(outside, count);
            const insidePair = maximinMinPair(insideVr, count);
            assert.ok(
                outsidePair < ZOMBIE_SPAWN_MIN_SEPARATION,
                `снаружи viewRadius доступен только попарный зазор < 1400 (maximin ${outsidePair.toFixed(1)})`
            );
            assert.ok(
                insidePair >= ZOMBIE_SPAWN_MIN_SEPARATION,
                `внутри viewRadius при этом есть кандидаты с попарным зазором ≥ 1400 (maximin ${insidePair.toFixed(1)})`
            );

            const pts = chooseZombieSpawns(count, [p], obstacles, mulberry32(seed), world.worldSize);
            assert.equal(pts.length, count);
            for (const pt of pts) {
                const d = Math.hypot(pt.x - p.x, pt.y - p.y);
                assert.ok(
                    d >= (p.viewRadius ?? DEFAULT_VIEW_RADIUS) + TARGET_MARGIN - 1e-6,
                    `ни один не взят вне основного множества: dist=${d.toFixed(2)} >= vr=${p.viewRadius} + 96`
                );
                assert.ok(d >= ZOMBIE_RESPAWN_MIN_DIST);
            }
        }
    }

    // Несколько игроков: проверяется СОБСТВЕННЫЙ viewRadius каждого игрока, никто не попадает внутрь viewRadius ни одного из них.
    const multiCases: ZombieSpawnPlayer[][] = [
        [
            { x: 2000, y: 3072, viewRadius: DEFAULT_VIEW_RADIUS },
            { x: 4144, y: 3072, viewRadius: 3300 }
        ],
        [
            { x: 2000, y: 3072, viewRadius: DEFAULT_VIEW_RADIUS },
            { x: 4144, y: 3072, viewRadius: DEFAULT_VIEW_RADIUS }
        ]
    ];
    for (const players of multiCases) {
        for (let seed = 1; seed <= 20; seed++) {
            const free = freeCandidatePool(obstacles, world.worldSize, seed);
            assert.ok(
                free.some((c) => inMainSet(c, players)),
                `основное множество непусто (seed ${seed})`
            );
            const pts = chooseZombieSpawns(8, players, obstacles, mulberry32(seed), world.worldSize);
            assert.equal(pts.length, 8);
            for (const pt of pts) {
                for (const p of players) {
                    const d = Math.hypot(pt.x - p.x, pt.y - p.y);
                    const vr = p.viewRadius ?? DEFAULT_VIEW_RADIUS;
                    assert.ok(
                        d >= vr,
                        `мультиплеер: ни один зомби не внутри viewRadius игрока (dist=${d.toFixed(2)}, vr=${vr}, seed=${seed})`
                    );
                    assert.ok(d >= ZOMBIE_RESPAWN_MIN_DIST);
                }
            }
            for (let i = 0; i < pts.length; i++) {
                for (let j = i + 1; j < pts.length; j++) {
                    assert.ok(Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) >= 2 * ZOMBIE_RADIUS - 1e-3);
                }
            }
        }
    }
    assert.equal(ZOMBIE_SPAWN_VIEW_MARGIN, TARGET_MARGIN, 'ZOMBIE_SPAWN_VIEW_MARGIN поднят с 32 до 96 px');
});

test('chooseZombieSpawns и World: стенды с крошечным основным множеством (main=1..несколько, 4–5 игроков) не дают ни внутрь viewRadius, ни наложений тел', () => {
    const stands: ZombieSpawnPlayer[][] = [
        [
            { x: 5563, y: 5046, viewRadius: 2715 },
            { x: 3565, y: 1702, viewRadius: 3300 },
            { x: 2081, y: 3880, viewRadius: 2715 },
            { x: 3896, y: 5580, viewRadius: 2715 },
            { x: 4690, y: 1383, viewRadius: 3300 }
        ],
        [
            { x: 1639, y: 1856, viewRadius: 3300 },
            { x: 3303, y: 311, viewRadius: 2715 },
            { x: 3411, y: 3660, viewRadius: 3300 },
            { x: 3159, y: 4828, viewRadius: 3300 }
        ],
        // Ветка пустого main при непустом safety: никакого возврата к кольцу 2650 и всегда вне viewRadius.
        [
            { x: 5796, y: 3059, viewRadius: 3300 },
            { x: 1275, y: 4470, viewRadius: 2715 },
            { x: 2013, y: 1164, viewRadius: 3300 }
        ]
    ];

    for (let s = 0; s < stands.length; s++) {
        const players = stands[s];
        const stats = newSpawnStats();
        for (let seed = 1; seed <= 10; seed++) {
            const world = new World({ seed, mapSeed: 42, bossCount: 0, zombieCount: 3 });
            const obstacles = world.physicalColliderShapes();
            for (const pl of players) {
                assert.ok(
                    isSpawnAreaFree(pl.x, pl.y, PLAYER_RADIUS + 6, obstacles, world.worldSize),
                    `позиция игрока стенда свободна от укрытий (стенд ${s}: ${pl.x},${pl.y})`
                );
            }

            const pts = chooseZombieSpawns(3, players, obstacles, mulberry32(seed), world.worldSize);
            assert.equal(pts.length, 3);
            for (const pt of pts) {
                for (const pl of players) {
                    assert.ok(
                        Math.hypot(pt.x - pl.x, pt.y - pl.y) >= (pl.viewRadius ?? DEFAULT_VIEW_RADIUS),
                        `стенд ${s} seed ${seed}: chooseZombieSpawns не возвращает точку внутри viewRadius`
                    );
                    assert.ok(Math.hypot(pt.x - pl.x, pt.y - pl.y) >= ZOMBIE_RESPAWN_MIN_DIST);
                }
            }
            for (let i = 0; i < pts.length; i++) {
                for (let j = i + 1; j < pts.length; j++) {
                    assert.ok(
                        Math.hypot(pts[i].x - pts[j].x, pts[i].y - pts[j].y) >= 2 * ZOMBIE_RADIUS - 1e-3,
                        `стенд ${s} seed ${seed}: двух выбранных точек в одном месте или ближе 2R нет`
                    );
                }
            }

            for (let i = 0; i < players.length; i++) {
                const p = world.addPlayer(`p${i + 1}`, { x: players[i].x, y: players[i].y });
                Matter.Body.setPosition(p.body, { x: players[i].x, y: players[i].y });
                Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
                p.viewRadius = players[i].viewRadius ?? DEFAULT_VIEW_RADIUS;
                world.applyInput(p, {
                    seq: p.lastInputSeq + 1,
                    moveX: 0,
                    moveY: 0,
                    aimAngle: 0,
                    running: false,
                    trigger: false,
                    dash: false,
                    viewRadius: p.viewRadius
                });
            }
            world.rng = mulberry32(seed);
            world.step(STEP_SECONDS, STEP_MS);
            const actualPlayers = [...world.players.values()].map((p) => ({
                x: p.body.position.x,
                y: p.body.position.y,
                viewRadius: p.viewRadius
            }));
            assertSpawnBodies(world, actualPlayers, true, `стенд ${s} seed ${seed} World`, stats);
        }
        if (s === 2) {
            // При пустом main и непустом safety точки остаются вне viewRadius и не притягиваются к кольцу 2650 вплотную.
            assert.ok(
                stats.minClearView >= 0,
                `ветка safety держит все Matter-тела вне viewRadius (мин. +${stats.minClearView.toFixed(2)} px)`
            );
        }
    }
});

function placePlayerAt(world: World, id: string, raw: { x: number; y: number }, vr: number): void {
    const safe = resolveCircle(raw.x, raw.y, PLAYER_RADIUS, world.physicalColliderShapes(), world.worldSize);
    const p = placePlayer(world, id, safe.x, safe.y);
    p.viewRadius = vr;
}

test('World: финальные Matter-тела и волновой респавн при ещё лежащих трупах ВСЕГДА вне viewRadius и MIN_DIST (100 mapSeed, один и несколько игроков, 2715/3300 + стресс 3600/3800)', () => {
    assert.ok(ZOMBIE_WAVE_DELAY_MS < ZOMBIE_CORPSE_SNAPSHOT_MS, 'волна 8 с приходит при 30-секундном TTL трупов');
    const stats = newSpawnStats();
    const canonicalStats = newSpawnStats(); // строго vr = DEFAULT_VIEW_RADIUS (2715) и 3300, где safety непуст всегда
    const specialKinds = ['center', 'cut0', 'cut1', 'cut2', 'cut3', 'bunker'] as const;
    let protectedConfigs = 0;
    let canonicalConfigs = 0;

    const runOneConfig = (mapSeed: number, raws: { x: number; y: number }[], vrs: number[], label: string): void => {
        const world = new World({ seed: mapSeed, mapSeed, bossCount: 0, zombieCount: 3 });
        for (let i = 0; i < raws.length; i++) placePlayerAt(world, `p${i + 1}`, raws[i], vrs[i]);

        const obstacles = world.physicalColliderShapes();
        const currentPlayers = () =>
            [...world.players.values()]
                .filter((p) => p.connected && !p.isDead && p.inWorld)
                .map((p) => ({ x: p.body.position.x, y: p.body.position.y, viewRadius: p.viewRadius }));

        const testRngSeed =
            mapSeed * 1009 + Math.round(raws[0].x) * 7 + Math.round(raws[0].y) * 13 + vrs[0] * 3 + vrs[vrs.length - 1];
        world.rng = mulberry32(testRngSeed);
        const protect0 = freeCandidatePool(obstacles, world.worldSize, testRngSeed).some((c) =>
            inSafetyContour(c, currentPlayers())
        );
        if (protect0) protectedConfigs++;

        world.step(STEP_SECONDS, STEP_MS);
        const canonical = vrs.every((v) => v === DEFAULT_VIEW_RADIUS || v === 3300);
        if (canonical) {
            canonicalConfigs++;
            assert.ok(protect0, `${label}: при vr 2715/3300 внеэкранный контур гарантированно непуст`);
            assertSpawnBodies(world, currentPlayers(), true, `${label} старт`, canonicalStats);
        } else {
            assertSpawnBodies(world, currentPlayers(), protect0, `${label} старт`, stats);
        }

        // Убиваем всю пачку: 30-секундные трупы ещё лежат, волна приходит по своему таймеру 8 с.
        const tKill = world.lastNowMs + 1000;
        for (const z of world.zombies) world.damageZombie(z, ZOMBIE_MAX_HP * 2, tKill);
        const waveNow = tKill + ZOMBIE_WAVE_DELAY_MS;
        assert.ok(
            world.zombies.every((z) => !z.inWorld && z.corpseUntilMs > waveNow),
            'трупы живут дольше таймера волны'
        );

        world.step(STEP_SECONDS, waveNow - 100); // 7.9 с — ещё до волны (rng зомби не тратится: все мертвы)
        assert.equal(
            world.buildPlayerStates().filter((s) => isZombieId(s.id) && s.isDead).length,
            3,
            `${label}: за 100 мс до волны в players лежат 3 трупа`
        );
        assert.ok(
            world.zombies.every((z) => !z.inWorld),
            `${label}: волна не раньше ZOMBIE_WAVE_DELAY_MS`
        );

        // Фиксируем RNG непосредственно перед волновым шагом: первый потребитель rng в нём — chooseZombieSpawns.
        const waveRngSeed = testRngSeed + 777_777;
        world.rng = mulberry32(waveRngSeed);
        const protectWave = freeCandidatePool(obstacles, world.worldSize, waveRngSeed).some((c) =>
            inSafetyContour(c, currentPlayers())
        );
        world.step(STEP_SECONDS, waveNow);

        const zStates = world.buildPlayerStates().filter((s) => isZombieId(s.id));
        assert.equal(zStates.length, 3, `${label}: после волны ровно 3 записи зомби в players`);
        assert.equal(new Set(zStates.map((s) => s.id)).size, 3, `${label}: дублей id нет`);
        assert.ok(
            zStates.every((s) => !s.isDead && s.hp === 100),
            `${label}: все 3 живые с полным HP`
        );
        assert.ok(
            world.zombies.every((z) => z.teleportSeq === 2 && z.corpseUntilMs === 0),
            `${label}: слоты переиспользованы`
        );
        if (canonical) {
            assert.ok(protectWave, `${label}: канон vr 2715/3300 — и на волне внеэкранный контур непуст`);
            assertSpawnBodies(world, currentPlayers(), true, `${label} волна`, canonicalStats);
        } else {
            assertSpawnBodies(world, currentPlayers(), protectWave, `${label} волна`, stats);
        }
    };

    const bunkerWorld = new World({ seed: 1, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    const fallbackBunker = [...bunkerWorld.worldObjects.values()].find((o) => o.type === 'bunker');
    assert.ok(fallbackBunker);

    for (let mapSeed = 1; mapSeed <= 100; mapSeed++) {
        const rng = mulberry32(mapSeed * 101 + 7);
        const kind = specialKinds[(mapSeed - 1) % specialKinds.length];
        let raw: { x: number; y: number };
        if (kind === 'center') raw = { x: 3072, y: 3072 };
        else if (kind === 'cut0') raw = { x: 700, y: 700 };
        else if (kind === 'cut1') raw = { x: 5444, y: 700 };
        else if (kind === 'cut2') raw = { x: 700, y: 5444 };
        else if (kind === 'cut3') raw = { x: 5444, y: 5444 };
        else {
            // Используем бункеры ТОЙ ЖЕ карты (mapSeed), а не чужого seed — иначе точка может попасть в ящик.
            const ownWorld = new World({ seed: mapSeed, mapSeed, bossCount: 0, zombieCount: 0 });
            const ownBunkers = [...ownWorld.worldObjects.values()].filter((o) => o.type === 'bunker');
            const b = ownBunkers.length > 0 ? ownBunkers[mapSeed % ownBunkers.length] : fallbackBunker;
            raw = { x: b.body.position.x + 140, y: b.body.position.y + 30 };
        }
        const randRaw = { x: 450 + rng() * 5244, y: 450 + rng() * 5244 };
        runOneConfig(mapSeed, [raw], [DEFAULT_VIEW_RADIUS], `single-${kind}`);
        runOneConfig(mapSeed, [randRaw], [3300], 'single-random-3300');
        const pA = PLAYER_SPOTS[mapSeed % PLAYER_SPOTS.length];
        const pB = PLAYER_SPOTS[(mapSeed + 1) % PLAYER_SPOTS.length];
        const raws = mapSeed % 3 === 0 ? [pA, pB, { x: 450 + rng() * 5244, y: 450 + rng() * 5244 }] : [pA, pB];
        const vrs =
            mapSeed % 2 === 0 ? [DEFAULT_VIEW_RADIUS, 3300, DEFAULT_VIEW_RADIUS] : [3300, DEFAULT_VIEW_RADIUS, 3300];
        runOneConfig(mapSeed, raws, vrs.slice(0, raws.length), `multi-${raws.length}`);
        runOneConfig(
            mapSeed,
            [randRaw],
            [mapSeed % 2 === 0 ? 3600 : 3800],
            `stress-${mapSeed % 2 === 0 ? 3600 : 3800}`
        );
    }

    assert.ok(canonicalConfigs >= 200, `канонических стендов vr 2715/3300: ${canonicalConfigs}`);
    assert.ok(protectedConfigs >= canonicalConfigs);
    assert.ok(
        canonicalStats.minClearView >= 0,
        `канон vr 2715/3300: все тела строго вне viewRadius (мин. +${canonicalStats.minClearView.toFixed(3)} px)`
    );
    assert.ok(canonicalStats.minClearMinDist > 0);
    assert.ok(
        stats.minClearView >= 0,
        `даже стресс vr 3600/3800 держит тела вне viewRadius (мин. +${stats.minClearView.toFixed(3)} px)`
    );
    assert.ok(stats.minPairBody >= 2 * ZOMBIE_RADIUS - 1e-3);
});

test('chooseZombieSpawns / World при viewRadius = MAX_VIEW_RADIUS (8896, накрывает всю арену): fallback без зависаний, максимально далеко от игрока', () => {
    for (const mapSeed of [1, 7, 42, 123]) {
        for (const raw of [
            { x: 3072, y: 3072 },
            { x: 700, y: 700 },
            { x: 5400, y: 900 }
        ]) {
            const world = new World({ seed: mapSeed, mapSeed, bossCount: 0, zombieCount: 3 });
            const safeP = resolveCircle(raw.x, raw.y, PLAYER_RADIUS, world.physicalColliderShapes(), world.worldSize);
            const p = placePlayer(world, 'p1', safeP.x, safeP.y);
            p.viewRadius = MAX_VIEW_RADIUS;
            const rngSeed = mapSeed * 31 + 7;
            const obstacles = world.physicalColliderShapes();
            world.rng = mulberry32(rngSeed);

            const t0 = performance.now();
            world.step(STEP_SECONDS, STEP_MS);
            const elapsedMs = performance.now() - t0;
            assert.ok(elapsedMs < 1000, `fallback конечен по времени (${elapsedMs.toFixed(1)} мс)`);

            // Слот 1 выбирает точку с максимальным minPlayerDist после resolveCircle во всём свободном пуле.
            const freePool = freeCandidatePool(obstacles, world.worldSize, rngSeed);
            const maxPossibleMinDist = Math.max(
                ...freePool.map((c) => {
                    const s = resolveCircle(c.x, c.y, ZOMBIE_RADIUS, obstacles, world.worldSize);
                    return Math.hypot(s.x - p.body.position.x, s.y - p.body.position.y);
                })
            );
            const chosenMinDists = world.zombies.map((z) =>
                Math.hypot(z.body.position.x - p.body.position.x, z.body.position.y - p.body.position.y)
            );
            assert.ok(
                Math.max(...chosenMinDists) >= maxPossibleMinDist - 120,
                `первый слот взят с максимальной достижимой дистанцией до ближайшего игрока (${Math.max(...chosenMinDists).toFixed(1)} vs max ${maxPossibleMinDist.toFixed(1)})`
            );

            for (const z of world.zombies) {
                assert.equal(z.inWorld, true);
                assert.equal(countBodyInEngine(world, z.body), 1);
                const d = Math.hypot(z.body.position.x - p.body.position.x, z.body.position.y - p.body.position.y);
                assert.ok(d >= ZOMBIE_RESPAWN_MIN_DIST, `MIN_DIST соблюдён: ${d.toFixed(1)}`);
                assert.ok(d > ZOMBIE_RESPAWN_IDEAL_DIST + 500, `не притягивает к кольцу 2650: ${d.toFixed(1)}`);
            }
            for (let i = 0; i < world.zombies.length; i++) {
                for (let j = i + 1; j < world.zombies.length; j++) {
                    const a = world.zombies[i].body.position;
                    const b = world.zombies[j].body.position;
                    assert.ok(Math.hypot(a.x - b.x, a.y - b.y) >= 2 * ZOMBIE_RADIUS - 1e-3, 'тела не перекрываются');
                }
            }
        }
    }
});
