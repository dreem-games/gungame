import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import {
    chooseHordeClusterPoints,
    isOutsidePlayerScreen,
    isPointInPlayerViewRect,
    isSpawnAreaFree
} from '../../../server/mapGen.ts';
import { World } from '../../../server/World.ts';
import type { ServerPlayer } from '../../../server/World.ts';
import {
    BOSS_MAX_HP,
    HORDE_MAX_ALIVE,
    HORDE_SPAWN_BATCH_SIZE,
    HORDE_VIEW_RECT_MARGIN_PX,
    STEP_MS,
    STEP_SECONDS,
    WALL_THICKNESS,
    WORLD_SIZE,
    ZOMBIE_MAX_HP,
    ZOMBIE_RADIUS,
    ZOMBIE_RESPAWN_MIN_DIST,
    ZOMBIE_SPAWN_CLEARANCE,
    ZOMBIE_SPAWN_RANDOM_CANDIDATES,
    hordeSizeMultiplierForPlayers
} from '../../../shared/constants.ts';
import { collidersOverlap, makeCircleShape } from '../../../shared/geometry.ts';
import { MAP_DATA } from '../../../shared/mapData.ts';
import { mulberry32 } from '../../../shared/rng.ts';
import { computeClampedWorldViewRect, computeRequiredViewRadius } from '../../../shared/viewRadius.ts';

import { baseInput, placePlayer } from './worldTestUtils.ts';

// Периодическая частичная зачистка, чтобы живые зомби не упирались в потолок 40 и шли новые выбросы (по STEP_MS, 60 Гц):
const CULL_EVERY_MS = 1500;
const CULL_MIN_ALIVE = 18;
const CULL_COUNT = 12;
const CULL_PERIOD_TICKS = Math.max(1, Math.round(CULL_EVERY_MS / STEP_MS));

// Реалистичные половины мирового экрана (старт 1280×720 для окна 1280×720 при зуме 0.5), которые после клампа камеры
// в границы арены целиком влезают в круг viewRadius игрока (условие computeRequiredViewRadius <= vr, как у клиентского sendInput).
function halfExtentsFittingViewRadius(x: number, y: number, vr: number, worldSize: number): { hw: number; hh: number } {
    let hw = 1280;
    let hh = 720;
    while (computeRequiredViewRadius(computeClampedWorldViewRect(x, y, hw, hh, worldSize), x, y) > vr && hw > 16) {
        hw *= 0.85;
        hh *= 0.85;
    }
    return { hw: Math.floor(hw), hh: Math.floor(hh) };
}

// Свободные точки независимой сетки 96 по isSpawnAreaFree — считаются один раз на mapSeed, без вызова кода планировщика.
const freeGrid96ByMapSeed = new Map<number, Array<{ x: number; y: number }>>();

function freeGrid96Points(mapSeed: number, worldSize: number): Array<{ x: number; y: number }> {
    const cached = freeGrid96ByMapSeed.get(mapSeed);
    if (cached) return cached;
    const probe = new World({ seed: mapSeed, mapSeed, bossCount: 0, zombieCount: 0 });
    const obstacles = probe.physicalColliderShapes();
    const clearR = ZOMBIE_RADIUS + ZOMBIE_SPAWN_CLEARANCE;
    const minB = WALL_THICKNESS + clearR;
    const maxB = worldSize - WALL_THICKNESS - clearR;
    const out: Array<{ x: number; y: number }> = [];
    for (let x = minB; x <= maxB; x += 96) {
        for (let y = minB; y <= maxB; y += 96) {
            if (isSpawnAreaFree(x, y, clearR, obstacles, worldSize)) out.push({ x, y });
        }
    }
    freeGrid96ByMapSeed.set(mapSeed, out);
    return out;
}

interface PoolMetrics {
    outVrPool: number; // точки вне круга viewRadius и MIN_DIST всех игроков
    outRectPoolM320: number; // точки вне всех КЛАМПНУТЫХ worldView с запасом HORDE_VIEW_RECT_MARGIN_PX (гейт яруса 2)
    bestGridMinPlayerDist: number;
}

function gridPoolMetrics(
    players: readonly { x: number; y: number; viewRadius: number; hw: number; hh: number }[],
    freePoints: readonly { x: number; y: number }[],
    worldSize: number
): PoolMetrics {
    let outVrPool = 0;
    let outRectPoolM320 = 0;
    let bestGridMinPlayerDist = 0;
    const rects = players.map((p) => computeClampedWorldViewRect(p.x, p.y, p.hw, p.hh, worldSize));
    for (const pt of freePoints) {
        let allVr = true;
        let allOutsideM320 = true;
        let minD = Number.POSITIVE_INFINITY;
        for (let i = 0; i < players.length; i++) {
            const p = players[i];
            const d = Math.hypot(pt.x - p.x, pt.y - p.y);
            if (d < minD) minD = d;
            if (d < p.viewRadius || d < ZOMBIE_RESPAWN_MIN_DIST) allVr = false;
            const r = rects[i];
            const insideExpanded =
                pt.x >= r.x - HORDE_VIEW_RECT_MARGIN_PX &&
                pt.x <= r.x + r.width + HORDE_VIEW_RECT_MARGIN_PX &&
                pt.y >= r.y - HORDE_VIEW_RECT_MARGIN_PX &&
                pt.y <= r.y + r.height + HORDE_VIEW_RECT_MARGIN_PX;
            if (insideExpanded) allOutsideM320 = false;
        }
        if (allVr) outVrPool++;
        if (allOutsideM320) outRectPoolM320++;
        if (minD > bestGridMinPlayerDist) bestGridMinPlayerDist = minD;
    }
    return { outVrPool, outRectPoolM320, bestGridMinPlayerDist };
}

interface HordeRunResult {
    spawnedLives: number;
    inRealWorldView: number; // стартовые зомби строго внутри клампнутого реального worldView без margin хотя бы одного игрока
    insideVrPairs: number;
    belowMinDPairs: number;
    overlapPairs: number;
    obstacleOverlaps: number;
    overCapTicks: number;
    minMinPlayerDist: number;
    avgMinPlayerDist: number;
    batchSizes: number[];
    batchMaxRadii: number[];
    pools: PoolMetrics;
}

function atIndex(value: number | readonly number[], i: number): number {
    return typeof value === 'number' ? value : value[i];
}

function runHordeScenario(opts: {
    positions: readonly { x: number; y: number }[];
    viewRadius: number | readonly number[];
    viewHalfWidth?: number | readonly number[];
    viewHalfHeight?: number | readonly number[];
    mapSeed?: number;
    seed?: number;
    seconds: number; // честные физические секунды при синхронных тиках 60 Гц (now = now0 + (t + 1) * STEP_MS)
}): HordeRunResult {
    const { positions, mapSeed = 42, seed = 31, seconds } = opts;
    const world = new World({ seed, mapSeed, bossCount: 1, zombieCount: 0 });
    world.step(STEP_SECONDS, STEP_MS);

    const players: ServerPlayer[] = positions.map((pos, i) => {
        const p = placePlayer(world, `p${i + 1}`, pos.x, pos.y);
        const vr = atIndex(opts.viewRadius, i);
        const hasHalves = opts.viewHalfWidth !== undefined && opts.viewHalfHeight !== undefined;
        world.applyInput(p, {
            ...baseInput({ seq: 1 }),
            viewRadius: vr,
            ...(hasHalves
                ? {
                      viewHalfWidth: atIndex(opts.viewHalfWidth as number | readonly number[], i),
                      viewHalfHeight: atIndex(opts.viewHalfHeight as number | readonly number[], i)
                  }
                : {})
        });
        return p;
    });

    const pinPlayers = (): void => {
        for (let i = 0; i < players.length; i++) {
            const p = players[i];
            const home = positions[i];
            Matter.Body.setPosition(p.body, { x: home.x, y: home.y });
            Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
            p.knockback = { x: 0, y: 0 };
            p.hp = 100;
            if (p.isDead) {
                p.isDead = false;
                p.respawnAtMs = 0;
            }
            p.input.trigger = false;
            if (!p.inWorld) {
                Matter.Composite.add(world.engine.world, p.body);
                p.inWorld = true;
            }
        }
    };

    pinPlayers();
    const now0 = Math.max(world.lastNowMs, STEP_MS);
    world.drainEvents();
    world.damageBoss(BOSS_MAX_HP + 500, now0);
    assert.equal(world.boss?.inWorld, false, 'босс убит — орда запущена');

    // Проверочный клампнутый worldView строится строго по половинам, сохранённым сервером в Player (p.viewHalfWidth/Height).
    // Если половины не переданы (null-режим), экран по правилам сервера — весь круг viewRadius (учитывается как d < vr).
    const hasExplicitHalves = players.every((p) => p.viewHalfWidth !== null && p.viewHalfHeight !== null);
    const metaPlayers = players.map((p, idx) => ({
        x: positions[idx].x,
        y: positions[idx].y,
        viewRadius: p.viewRadius,
        hw: p.viewHalfWidth ?? 1,
        hh: p.viewHalfHeight ?? 1
    }));
    const rects = metaPlayers.map((m) => computeClampedWorldViewRect(m.x, m.y, m.hw, m.hh, world.worldSize));
    const freePoints = freeGrid96Points(mapSeed, world.worldSize);
    const pools = gridPoolMetrics(metaPlayers, freePoints, world.worldSize);

    const stats = {
        spawnedLives: 0,
        inRealWorldView: 0,
        insideVrPairs: 0,
        belowMinDPairs: 0,
        overlapPairs: 0,
        obstacleOverlaps: 0,
        overCapTicks: 0,
        minMinPlayerDist: Number.POSITIVE_INFINITY,
        sumMinPlayerDist: 0
    };
    const batchSizes: number[] = [];
    const batchMaxRadii: number[] = [];
    const seenLife = new Set<string>();
    const totalTicks = Math.round((seconds * 1000) / STEP_MS);
    for (let t = 0; t < totalTicks; t++) {
        pinPlayers();
        if (t > 0 && t % CULL_PERIOD_TICKS === 0) {
            const alivePre = world.zombies.filter((z) => z.inWorld && z.hp > 0);
            if (alivePre.length >= CULL_MIN_ALIVE) {
                for (const z of alivePre.slice(0, CULL_COUNT)) {
                    world.damageZombie(z, ZOMBIE_MAX_HP * 2, now0 + t * STEP_MS);
                }
            }
        }
        const now = now0 + (t + 1) * STEP_MS;
        world.step(STEP_SECONDS, now);

        const alive = world.zombies.filter((z) => z.inWorld && z.hp > 0);
        const aliveCap = Math.round(HORDE_MAX_ALIVE * hordeSizeMultiplierForPlayers(players.length));
        if (alive.length > aliveCap) stats.overCapTicks++;
        const fresh = alive.filter((z) => {
            const key = `${z.id}:${z.teleportSeq}`;
            if (seenLife.has(key)) return false;
            seenLife.add(key);
            return true;
        });
        if (fresh.length === 0) continue;
        batchSizes.push(fresh.length);
        const bx = fresh.reduce((s, z) => s + z.body.position.x, 0) / fresh.length;
        const by = fresh.reduce((s, z) => s + z.body.position.y, 0) / fresh.length;
        batchMaxRadii.push(Math.max(...fresh.map((z) => Math.hypot(z.body.position.x - bx, z.body.position.y - by))));
        const currentObstacles = world.physicalColliderShapes();
        const livingPos = alive.map((z) => ({ id: z.id, x: z.body.position.x, y: z.body.position.y }));

        for (const z of fresh) {
            stats.spawnedLives++;
            const zx = z.body.position.x;
            const zy = z.body.position.y;
            let minD = Number.POSITIVE_INFINITY;
            let inAnyRealRect = false;
            for (let pi = 0; pi < players.length; pi++) {
                const px = positions[pi].x;
                const py = positions[pi].y;
                const d = Math.hypot(zx - px, zy - py);
                if (d < minD) minD = d;
                if (d < players[pi].viewRadius - 1e-6) stats.insideVrPairs++;
                if (d < ZOMBIE_RESPAWN_MIN_DIST - 1e-6) stats.belowMinDPairs++;
                const r = rects[pi];
                // Реальный клампнутый worldView БЕЗ margin (строго внутри прямоугольника); в null-режиме — круг viewRadius:
                if (hasExplicitHalves) {
                    if (zx > r.x && zx < r.x + r.width && zy > r.y && zy < r.y + r.height) inAnyRealRect = true;
                } else if (d < players[pi].viewRadius) {
                    inAnyRealRect = true;
                }
            }
            if (inAnyRealRect) stats.inRealWorldView++;
            if (minD < stats.minMinPlayerDist) stats.minMinPlayerDist = minD;
            stats.sumMinPlayerDist += minD;

            for (const other of livingPos) {
                if (other.id === z.id) continue;
                if (Math.hypot(other.x - zx, other.y - zy) < 2 * ZOMBIE_RADIUS - 1) stats.overlapPairs++;
            }
            const bodyShape = makeCircleShape('spawn-check', zx, zy, ZOMBIE_RADIUS);
            for (const ob of currentObstacles) {
                if (ob.id.startsWith('border')) continue;
                if (collidersOverlap(bodyShape, ob, 0)) stats.obstacleOverlaps++;
            }
            assert.ok(
                zx >= WALL_THICKNESS + ZOMBIE_RADIUS - 1 && zx <= world.worldSize - WALL_THICKNESS - ZOMBIE_RADIUS + 1,
                'зомби внутри контура арены по X'
            );
        }
    }

    return {
        ...stats,
        minMinPlayerDist: stats.spawnedLives > 0 ? stats.minMinPlayerDist : 0,
        avgMinPlayerDist: stats.spawnedLives > 0 ? stats.sumMinPlayerDist / stats.spawnedLives : 0,
        batchSizes,
        batchMaxRadii,
        pools
    };
}

function ringPositions(
    n: number,
    radius: number,
    cx = WORLD_SIZE / 2,
    cy = WORLD_SIZE / 2,
    phase = 0
): Array<{ x: number; y: number }> {
    return Array.from({ length: n }, (_, i) => ({
        x: cx + radius * Math.cos(phase + (i * 2 * Math.PI) / n),
        y: cy + radius * Math.sin(phase + (i * 2 * Math.PI) / n)
    }));
}

test('isOutsidePlayerScreen и isPointInPlayerViewRect: клампнутый worldView у краёв/углов, margin 320, случай 2*hw > worldSize и null-круг', () => {
    assert.equal(HORDE_VIEW_RECT_MARGIN_PX, 320, 'HORDE_VIEW_RECT_MARGIN_PX = 320');
    // Проверочный пример из задачи: игрок (1100, 1100), worldView клампится в [0,0,5120,2880], а не вокруг self:
    const pCorner = { x: 1100, y: 1100, viewRadius: 3200, viewHalfWidth: 2560, viewHalfHeight: 1440 };
    assert.equal(
        isOutsidePlayerScreen(pCorner, 3407, 2717),
        false,
        '(3407, 2717) внутри клампнутого [0..5120]×[0..2880] — не вне экрана'
    );
    assert.equal(isPointInPlayerViewRect(pCorner, 3407, 2717), true);
    assert.equal(
        isOutsidePlayerScreen(pCorner, 3407, 2880 + 321),
        true,
        'ниже реального края 2880 с запасом > 320 — вне экрана с margin'
    );

    // Симметрично по всем 4 сторонам и углам клампнутого прямоугольника: внутренняя точка и зона margin <= 320 → false, дальше margin → true:
    const corners = [
        { x: 1100, y: 1100 },
        { x: WORLD_SIZE - 1100, y: 1100 },
        { x: 1100, y: WORLD_SIZE - 1100 },
        { x: WORLD_SIZE - 1100, y: WORLD_SIZE - 1100 },
        { x: 3072, y: 500 },
        { x: 500, y: 3072 }
    ];
    for (const pos of corners) {
        const p = { ...pos, viewRadius: 3200, viewHalfWidth: 2560, viewHalfHeight: 1440 };
        const r = computeClampedWorldViewRect(pos.x, pos.y, 2560, 1440, WORLD_SIZE);
        const cx = r.x + r.width / 2;
        const cy = r.y + r.height / 2;
        assert.equal(isOutsidePlayerScreen(p, cx, cy), false);
        assert.equal(isPointInPlayerViewRect(p, cx, cy), true);
        // Половина margin с каждой стороны (160 px < 320): точка ещё в зоне запаса — «не вне экрана»:
        const halfM = HORDE_VIEW_RECT_MARGIN_PX / 2;
        for (const [x, y] of [
            [r.x - halfM, cy],
            [r.x + r.width + halfM, cy],
            [cx, r.y - halfM],
            [cx, r.y + r.height + halfM]
        ]) {
            assert.equal(
                isOutsidePlayerScreen(p, x, y),
                false,
                `точка (${x},${y}) внутри margin=320 зоны вокруг клампнутого rect`
            );
        }
        // Строго за пределами margin (margin + 1): вне экрана по этому игроку:
        for (const [x, y] of [
            [r.x - HORDE_VIEW_RECT_MARGIN_PX - 1, cy],
            [r.x + r.width + HORDE_VIEW_RECT_MARGIN_PX + 1, cy],
            [cx, r.y - HORDE_VIEW_RECT_MARGIN_PX - 1],
            [cx, r.y + r.height + HORDE_VIEW_RECT_MARGIN_PX + 1]
        ]) {
            assert.equal(
                isOutsidePlayerScreen(p, x, y),
                true,
                `точка (${x},${y}) дальше margin=320 за пределами клампнутого rect`
            );
            assert.equal(isPointInPlayerViewRect(p, x, y), false);
        }
    }

    // Случай 2*hw > worldSize и 2*hh > worldSize: экран накрывает весь мир — ни одна точка на карте не «вне экрана»:
    const pHuge = { x: 3072, y: 3072, viewRadius: 3200, viewHalfWidth: 4000, viewHalfHeight: 3300 };
    for (const [x, y] of [
        [500, 500],
        [3072, 3072],
        [WORLD_SIZE - 200, WORLD_SIZE - 200]
    ]) {
        assert.equal(isOutsidePlayerScreen(pHuge, x, y), false);
        assert.equal(isPointInPlayerViewRect(pHuge, x, y), true);
    }

    // Нестандартный worldSize параметр пробрасывается в кламп (rect при worldSize=5000 сдвинут иначе, чем при 6144):
    const pWorld = { x: 3000, y: 3000, viewRadius: 3200, viewHalfWidth: 2400, viewHalfHeight: 2400 };
    assert.deepEqual(computeClampedWorldViewRect(3000, 3000, 2400, 2400, 5000), {
        x: 200,
        y: 200,
        width: 4800,
        height: 4800
    });
    assert.deepEqual(computeClampedWorldViewRect(3000, 3000, 2400, 2400, 6144), {
        x: 600,
        y: 600,
        width: 4800,
        height: 4800
    });
    assert.equal(isOutsidePlayerScreen(pWorld, 100, 3000, HORDE_VIEW_RECT_MARGIN_PX, 5000), false);
    assert.equal(isOutsidePlayerScreen(pWorld, 100, 3000, HORDE_VIEW_RECT_MARGIN_PX, 6144), true);

    // null-режим: любая точка внутри круга viewRadius (включая границу d == vr) → false, строго за пределами круга → true:
    const pNull = { x: 3072, y: 3072, viewRadius: 2715, viewHalfWidth: null, viewHalfHeight: null };
    for (const d of [0, 1000, 2714, 2715]) {
        assert.equal(
            isOutsidePlayerScreen(pNull, 3072 + d, 3072),
            false,
            `null-режим: точка на d=${d} <= vr не вне экрана`
        );
        assert.equal(isPointInPlayerViewRect(pNull, 3072 + d, 3072), true);
    }
    assert.equal(isOutsidePlayerScreen(pNull, 3072 + 2716, 3072), true);
});

test('input viewHalfWidth/viewHalfHeight в applyInput: вписывание в круг viewRadius, null fallback и отсутствие в снимках', () => {
    const world = new World({ seed: 1, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    const p = placePlayer(world, 'p1', 3072, 3072);
    assert.equal(p.viewHalfWidth, null);
    assert.equal(p.viewHalfHeight, null);

    world.applyInput(p, mkApplyInput(1, 2715, 1280, 720));
    assert.equal(p.viewHalfWidth, 1280);
    assert.equal(p.viewHalfHeight, 720);

    world.applyInput(p, mkApplyInput(2, 2000, 2000, 2000));
    assert.ok(p.viewHalfWidth !== null && p.viewHalfHeight !== null);
    const hw = p.viewHalfWidth;
    const hh = p.viewHalfHeight;
    assert.ok(hw <= 2000 && hh <= 2000);
    assert.ok(Math.hypot(hw, hh) <= p.viewRadius + 1e-6);

    world.applyInput(p, mkApplyInput(3, 2715, 5000, 100));
    assert.ok(p.viewHalfWidth !== null && p.viewHalfHeight !== null);
    assert.ok(Math.hypot(p.viewHalfWidth, p.viewHalfHeight) <= p.viewRadius + 1e-6);

    for (const bad of [
        baseInput({ seq: 4 }),
        mkApplyInput(5, undefined, 1280, undefined),
        mkApplyInput(6, undefined, undefined, 720),
        mkApplyInput(7, undefined, Number.NaN, 720),
        mkApplyInput(8, undefined, 0, 720),
        mkApplyInput(9, undefined, -5, 720)
    ]) {
        world.applyInput(p, bad);
        assert.equal(p.viewHalfWidth, null);
        assert.equal(p.viewHalfHeight, null);
    }

    const self = world.buildSelfState(p, world.lastNowMs);
    assert.equal(Object.keys(self).length, 16);
    assert.ok(!JSON.stringify(self).includes('viewHalf'));
    assert.equal(Object.keys(p.input).length, 7);
});

function mkApplyInput(seq: number, viewRadius?: number, hw?: number, hh?: number) {
    return {
        ...baseInput({ seq }),
        ...(viewRadius !== undefined ? { viewRadius } : {}),
        ...(hw !== undefined ? { viewHalfWidth: hw } : {}),
        ...(hh !== undefined ? { viewHalfHeight: hh } : {})
    };
}

test('обычная орда 1–5 игроков (ярус 1): выбросы по множителю игроков (9/10/12/14/14), компактные, фиксированный rng', () => {
    {
        const probe = new World({ seed: 42, mapSeed: 42, bossCount: 0, zombieCount: 0 });
        let calls = 0;
        const base = mulberry32(123);
        chooseHordeClusterPoints(
            10,
            [{ x: 3072, y: 3072, viewRadius: 2715 }],
            probe.physicalColliderShapes(),
            [],
            () => {
                calls++;
                return base();
            },
            WORLD_SIZE
        );
        assert.equal(calls, 2 * ZOMBIE_SPAWN_RANDOM_CANDIDATES + 2, 'фиксированные 514 вызовов rng');
    }

    for (let n = 1; n <= 5; n++) {
        const positions = MAP_DATA.spawns.slice(0, n).map((s) => ({ x: s.x, y: s.y }));
        const halves = positions.map((p) => halfExtentsFittingViewRadius(p.x, p.y, 2715, WORLD_SIZE));
        const r = runHordeScenario({
            positions,
            viewRadius: 2715,
            viewHalfWidth: halves.map((h) => h.hw),
            viewHalfHeight: halves.map((h) => h.hh),
            seed: 42 + n,
            mapSeed: 42,
            seconds: 15
        });
        assert.ok(r.batchSizes.length >= 2, `n=${n}: за 15 с прошло ≥2 выброса (${r.batchSizes.length})`);
        const expectedBatch = Math.round(HORDE_SPAWN_BATCH_SIZE * hordeSizeMultiplierForPlayers(n));
        for (const sz of r.batchSizes)
            assert.equal(sz, expectedBatch, `n=${n}: каждый выброс = ${expectedBatch} зомби`);
        for (const rad of r.batchMaxRadii) assert.ok(rad < 220, `n=${n}: компактный радиус ${rad.toFixed(1)} < 220`);
        assert.equal(r.insideVrPairs, 0);
        assert.equal(r.inRealWorldView, 0, `n=${n}: вне клампнутого worldView`);
    }
});

test('P1/P2 орда ярус 1: непустой пул вне viewRadius → 0 попаданий внутрь круга viewRadius, MIN_DIST и клампнутого worldView', () => {
    const scenarios = [
        {
            name: '5 на кольце 1800 (seed 31 фаза 31°)',
            positions: ringPositions(5, 1800, WORLD_SIZE / 2, WORLD_SIZE / 2, (31 * Math.PI) / 180),
            vr: 2500,
            seed: 31
        },
        {
            name: '5 на кольце 1800 (seed 31 фаза 0.4 рад, узкий карман)',
            positions: ringPositions(5, 1800, WORLD_SIZE / 2, WORLD_SIZE / 2, 0.4),
            vr: 2500,
            seed: 31
        }
    ];
    for (const sc of scenarios) {
        const halves = sc.positions.map((p) => halfExtentsFittingViewRadius(p.x, p.y, sc.vr, WORLD_SIZE));
        const r = runHordeScenario({
            positions: sc.positions,
            viewRadius: sc.vr,
            viewHalfWidth: halves.map((h) => h.hw),
            viewHalfHeight: halves.map((h) => h.hh),
            seed: sc.seed,
            seconds: 15
        });
        assert.ok(r.pools.outVrPool > 0, `${sc.name}: непустой независимый пул вне viewRadius`);
        assert.ok(r.spawnedLives > 0);
        assert.deepEqual(
            {
                insideVr: r.insideVrPairs,
                belowMinD: r.belowMinDPairs,
                inRealWorldView: r.inRealWorldView,
                overlaps: r.overlapPairs,
                obstacleOverlaps: r.obstacleOverlaps,
                overCapTicks: r.overCapTicks
            },
            { insideVr: 0, belowMinD: 0, inRealWorldView: 0, overlaps: 0, obstacleOverlaps: 0, overCapTicks: 0 },
            `${sc.name}: ни одной стартовой позиции внутри viewRadius/MIN_DIST/клампнутого worldView и без пересечений`
        );
    }

    const rng = mulberry32(20261228);
    const chosen: Array<{ positions: Array<{ x: number; y: number }>; vrs: number[]; hws: number[]; hhs: number[] }> =
        [];
    const freePoints = freeGrid96Points(42, WORLD_SIZE);
    for (let k = 0; k < 40 && chosen.length < 20; k++) {
        const n = 3 + Math.floor(rng() * 6);
        const ps = Array.from({ length: n }, () => ({
            x: 400 + rng() * (WORLD_SIZE - 800),
            y: 400 + rng() * (WORLD_SIZE - 800),
            viewRadius: 2400 + rng() * 900
        }));
        const freePoolCount = freePoints.filter((pt) =>
            ps.every(
                (p) =>
                    Math.hypot(pt.x - p.x, pt.y - p.y) >= p.viewRadius &&
                    Math.hypot(pt.x - p.x, pt.y - p.y) >= ZOMBIE_RESPAWN_MIN_DIST
            )
        ).length;
        if (freePoolCount < 10) continue;
        chosen.push({
            positions: ps.map((p) => ({ x: p.x, y: p.y })),
            vrs: ps.map((p) => p.viewRadius),
            hws: ps.map((p) => halfExtentsFittingViewRadius(p.x, p.y, p.viewRadius, WORLD_SIZE).hw),
            hhs: ps.map((p) => halfExtentsFittingViewRadius(p.x, p.y, p.viewRadius, WORLD_SIZE).hh)
        });
    }
    assert.ok(chosen.length >= 20, `отобрано ≥20 раскладок: ${chosen.length}`);

    let totalSpawned = 0;
    const totals = { insideVr: 0, belowMinD: 0, inRealWorldView: 0, overlaps: 0, obstacleOverlaps: 0, overCapTicks: 0 };
    for (let i = 0; i < chosen.length; i++) {
        const r = runHordeScenario({
            positions: chosen[i].positions,
            viewRadius: chosen[i].vrs,
            viewHalfWidth: chosen[i].hws,
            viewHalfHeight: chosen[i].hhs,
            seed: 100 + i,
            seconds: 15
        });
        assert.ok(r.pools.outVrPool > 0);
        assert.ok(r.spawnedLives > 0);
        totalSpawned += r.spawnedLives;
        totals.insideVr += r.insideVrPairs;
        totals.belowMinD += r.belowMinDPairs;
        totals.inRealWorldView += r.inRealWorldView;
        totals.overlaps += r.overlapPairs;
        totals.obstacleOverlaps += r.obstacleOverlaps;
        totals.overCapTicks += r.overCapTicks;
    }
    assert.deepEqual(totals, {
        insideVr: 0,
        belowMinD: 0,
        inRealWorldView: 0,
        overlaps: 0,
        obstacleOverlaps: 0,
        overCapTicks: 0
    });
    assert.ok(totalSpawned >= 200, `массовый прогон: заспавнено ${totalSpawned}`);
});

test('P1-1 орда ярус 2 у краёв/углов: круговой пул пуст, пул с margin 320 НЕПУСТ → 0 зомби в клампнутом реальном worldView (inRealWorldView=0)', () => {
    // Независимое предусловие по сетке 96 проверяется внутри: outVrPool === 0 и outRectPoolM320 >= 10 (реально 90 точек).
    const positions = [
        { x: 4530, y: 590 },
        { x: 5217, y: 5089 },
        { x: 1080, y: 2970 }
    ];
    const r = runHordeScenario({
        positions,
        viewRadius: 3328,
        viewHalfWidth: 2560,
        viewHalfHeight: 1440,
        mapSeed: 42,
        seed: 777,
        seconds: 20
    });
    assert.equal(r.pools.outVrPool, 0, `круговой пул яруса 1 пуст (outVrPool=${r.pools.outVrPool})`);
    assert.ok(
        r.pools.outRectPoolM320 >= 10,
        `независимый пул яруса 2 с margin=${HORDE_VIEW_RECT_MARGIN_PX} по клампнутым worldView непуст: ${r.pools.outRectPoolM320}`
    );
    assert.ok(r.spawnedLives >= 20, `ярус 2 реально выбрасывал зомби: ${r.spawnedLives}`);
    assert.equal(
        r.inRealWorldView,
        0,
        `ни одного зомби внутри клампнутого реального worldView (inRealWorldView=${r.inRealWorldView}, spawned=${r.spawnedLives})`
    );
    assert.equal(r.overlapPairs, 0);
    assert.equal(r.obstacleOverlaps, 0);
    assert.equal(r.overCapTicks, 0);
    console.log(
        `[horde-tier2-margin320] outVrPool=${r.pools.outVrPool} outRectPoolM320=${r.pools.outRectPoolM320} spawned=${r.spawnedLives} batches=${JSON.stringify(r.batchSizes)} inRealWorldView=${r.inRealWorldView} overlaps=${r.overlapPairs} obs=${r.obstacleOverlaps}`
    );
});

// На этих трёх раскладках при vr=3200 пул с margin 320 пуст (outRectPoolM320 = 0), поэтому в Green планировщик идёт в ярус 3
// (подтверждено инструментированным прогоном: 4/4 вызова t3-return на каждой раскладке). Тест не пустой: при возврате старого
// неклампнутого предиката (Кейс 9) ошибочный offScreenCands становится НЕПУСТЫМ, включается ярус 2 и ставит зомби внутрь
// реального клампнутого worldView (фактически 12 в Кейсе 9) — тест падает. Сам путь яруса 2 в Green с непустым пулом
// margin=320 (outRectPoolM320 = 90) отдельно покрыт предыдущим тестом (clean62).
test('P1-1 краевые/угловые раскладки ревьюера А (в Green пул margin 320 пуст → ярус 3; страховка от старого предиката): 0 в клампнутом реальном worldView', () => {
    const layouts = [
        [
            { x: 900, y: 900 },
            { x: 5244, y: 900 },
            { x: 900, y: 5244 },
            { x: 5244, y: 5244 }
        ],
        [
            { x: 1100, y: 1100 },
            { x: 5044, y: 1100 },
            { x: 1100, y: 5044 },
            { x: 5044, y: 5044 }
        ],
        [
            { x: 1100, y: 1100 },
            { x: 5044, y: 1100 },
            { x: 1100, y: 5044 },
            { x: 5044, y: 5044 },
            { x: 3072, y: 900 },
            { x: 3072, y: 5244 }
        ]
    ];
    for (const positions of layouts) {
        const r = runHordeScenario({
            positions,
            viewRadius: 3200,
            viewHalfWidth: 2560,
            viewHalfHeight: 1440,
            mapSeed: 42,
            seed: 777,
            seconds: 20
        });
        assert.equal(r.pools.outVrPool, 0, 'круговой пул пуст при vr=3200');
        assert.equal(
            r.pools.outRectPoolM320,
            0,
            'предусловие: пул margin 320 пуст — в Green идёт ярус 3 (а при старом предикате ошибочный пул яруса 2 непуст)'
        );
        assert.ok(r.spawnedLives >= 20, `выбросы идут (${r.spawnedLives})`);
        assert.equal(
            r.inRealWorldView,
            0,
            `inRealWorldView=0 на раскладке ${JSON.stringify(positions)} (фактически ${r.inRealWorldView})`
        );
        assert.equal(r.overlapPairs, 0);
        assert.equal(r.obstacleOverlaps, 0);
        assert.equal(r.overCapTicks, 0);
        console.log(
            `[horde-edge-regression] players=${positions.length} first=${JSON.stringify(positions[0])} outRectPoolM320=${r.pools.outRectPoolM320} spawned=${r.spawnedLives} inRealWorldView=${r.inRealWorldView} minMinD=${Math.round(r.minMinPlayerDist)}`
        );
    }
});

test('P1 орда ярус 3 (minPlayerDist): А фаза 0 и Б при outVrPool=0 И outRectPoolM320=0 — максимум minPlayerDist без наложений', () => {
    const center = WORLD_SIZE / 2;
    const layouts = [
        { name: 'А фаза 0 (6 игроков на кольце 1800)', positions: ringPositions(6, 1800, center, center, 0) },
        { name: 'Б (8 игроков на кольце 2000)', positions: ringPositions(8, 2000, center, center, 0) }
    ];
    for (const l of layouts) {
        const r = runHordeScenario({
            positions: l.positions,
            viewRadius: 3200,
            viewHalfWidth: 2560,
            viewHalfHeight: 1440,
            mapSeed: 42,
            seed: 777,
            seconds: 20
        });
        assert.equal(r.pools.outVrPool, 0, `${l.name}: круговой пул пуст`);
        assert.equal(
            r.pools.outRectPoolM320,
            0,
            `${l.name}: независимый пул с margin=${HORDE_VIEW_RECT_MARGIN_PX} пуст — код гарантированно идёт в ярус 3`
        );
        assert.ok(r.spawnedLives >= 30, `${l.name}: полные выбросы (${r.spawnedLives})`);
        assert.equal(r.overCapTicks, 0);
        assert.equal(r.overlapPairs, 0);
        assert.equal(r.obstacleOverlaps, 0);
        assert.ok(
            r.minMinPlayerDist >= r.pools.bestGridMinPlayerDist - 150,
            `${l.name}: minMinD ${r.minMinPlayerDist.toFixed(0)} у максимума ${r.pools.bestGridMinPlayerDist.toFixed(0)}`
        );
        assert.ok(
            r.avgMinPlayerDist >= r.pools.bestGridMinPlayerDist - 100,
            `${l.name}: avgMinD ${r.avgMinPlayerDist.toFixed(0)} у максимума`
        );
        console.log(
            `[horde-tier3] ${l.name}: spawned=${r.spawnedLives} inRealWorldView=${r.inRealWorldView} minMinD=${r.minMinPlayerDist.toFixed(0)} avgMinD=${r.avgMinPlayerDist.toFixed(0)} gridBest=${r.pools.bestGridMinPlayerDist.toFixed(0)} overlaps=${r.overlapPairs} obs=${r.obstacleOverlaps}`
        );
    }
});
