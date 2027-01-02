import assert from 'node:assert/strict';
import test from 'node:test';

import {
    chooseBossSpawn,
    chooseSpawn,
    defaultRespawnMs,
    generateMap,
    isSpawnAreaFree,
    isSpawnUnseenByPlayers,
    wallSegmentPositions
} from '../../../server/mapGen.ts';
import type { SpawnTemplate, ZombieSpawnPlayer } from '../../../server/mapGen.ts';
import { World } from '../../../server/World.ts';
import {
    BARREL_RADIUS,
    BOSS_RADIUS,
    BOSS_RESPAWN_MIN_DIST,
    BOX_SIZE,
    BUNKER_SIZE,
    DEFAULT_VIEW_RADIUS,
    GRENADE_BOX_COUNT,
    GRENADE_BOX_HEIGHT,
    GRENADE_BOX_WIDTH,
    MAX_OBJECTS_PER_SNAPSHOT,
    OIL_TANK_RADIUS,
    PLAYER_RADIUS,
    SPAWN_UNSEEN_MARGIN_PX,
    THIN_WALL_SEGMENTS,
    THIN_WALL_SEGMENT_SIZE,
    WALL_THICKNESS,
    WEAPON_BENCH_COUNT,
    WEAPON_BENCH_HEIGHT,
    WEAPON_BENCH_WIDTH,
    WORLD_SIZE
} from '../../../shared/constants.ts';
import {
    borderWallShapes,
    bulletSpawnPoint,
    castRay,
    colliderFromRecord,
    colliderFromState,
    collidersOverlap,
    makeBoxShape,
    makeCircleShape,
    muzzlePosition,
    resolveCircle
} from '../../../shared/geometry.ts';
import type { ColliderShape } from '../../../shared/geometry.ts';
import { MAP_DATA, MIN_SPAWN_SEPARATION_PX } from '../../../shared/mapData.ts';
import { mulberry32 } from '../../../shared/rng.ts';

function templateShapes(t: SpawnTemplate): ColliderShape[] {
    if (t.type === 'box') return [makeBoxShape(t.id, t.x, t.y, BOX_SIZE / 2, BOX_SIZE / 2, t.angle)];
    if (t.type === 'bunker') return [makeBoxShape(t.id, t.x, t.y, BUNKER_SIZE / 2, BUNKER_SIZE / 2, t.angle)];
    if (t.type === 'weaponBench') {
        return [makeBoxShape(t.id, t.x, t.y, WEAPON_BENCH_WIDTH / 2, WEAPON_BENCH_HEIGHT / 2, t.angle)];
    }
    if (t.type === 'grenadeBox') {
        return [makeBoxShape(t.id, t.x, t.y, GRENADE_BOX_WIDTH / 2, GRENADE_BOX_HEIGHT / 2, t.angle)];
    }
    if (t.type === 'barrel') return [makeCircleShape(t.id, t.x, t.y, BARREL_RADIUS)];
    if (t.type === 'oilTank') return [makeCircleShape(t.id, t.x, t.y, OIL_TANK_RADIUS)];
    return [makeBoxShape(t.id, t.x, t.y, THIN_WALL_SEGMENT_SIZE / 2, THIN_WALL_SEGMENT_SIZE / 2, t.angle)];
}

test('MAP_DATA: worldSize 6144, ровно 8 стартовых точек внутри арены с зазором на радиус и ≥1400 друг от друга', () => {
    assert.equal(MAP_DATA.worldSize, 6144);
    assert.equal(WORLD_SIZE, 6144);
    assert.equal(PLAYER_RADIUS, MAP_DATA.playerRadius);
    assert.equal(MAP_DATA.spawns.length, 8);
    assert.equal(MIN_SPAWN_SEPARATION_PX, 1400);

    const minB = WALL_THICKNESS + PLAYER_RADIUS;
    const maxB = MAP_DATA.worldSize - WALL_THICKNESS - PLAYER_RADIUS;
    for (let i = 0; i < MAP_DATA.spawns.length; i++) {
        const s = MAP_DATA.spawns[i];
        assert.ok(s.x >= minB && s.x <= maxB && s.y >= minB && s.y <= maxB, `spawn ${i} вне границ`);
        for (let j = i + 1; j < MAP_DATA.spawns.length; j++) {
            const other = MAP_DATA.spawns[j];
            const dist = Math.hypot(s.x - other.x, s.y - other.y);
            assert.ok(dist >= MIN_SPAWN_SEPARATION_PX, `пары ${i}/${j} слишком близко: ${dist}`);
        }
    }
});

test('wallSegmentPositions и шаблоны thinWall: 8 сегментов 32×32 со сдвигами -112+i*32 и симметрией < 1e-6', () => {
    assert.equal(THIN_WALL_SEGMENTS, 8);
    assert.equal(THIN_WALL_SEGMENT_SIZE, 32);

    for (const angle of [0, Math.PI / 2]) {
        const positions = wallSegmentPositions(2000, 2500, angle);
        assert.equal(positions.length, 8);
        const meanX = positions.reduce((sum, p) => sum + p.x, 0) / positions.length;
        const meanY = positions.reduce((sum, p) => sum + p.y, 0) / positions.length;
        assert.ok(Math.abs(meanX - 2000) < 1e-9 && Math.abs(meanY - 2500) < 1e-9);

        for (let i = 0; i < 8; i++) {
            const offset = -112 + i * 32;
            const expectedX = 2000 + Math.cos(angle) * offset;
            const expectedY = 2500 + Math.sin(angle) * offset;
            assert.ok(Math.abs(positions[i].x - expectedX) < 1e-9);
            assert.ok(Math.abs(positions[i].y - expectedY) < 1e-9);
        }
    }

    const { templates } = generateMap(42);
    const walls = templates.filter((t) => t.type === 'thinWall');
    assert.equal(walls.length, 8);
    const byIndex = new Map(walls.map((t) => [t.segmentIndex, t]));
    assert.deepEqual(
        [...byIndex.keys()].toSorted((a, b) => Number(a) - Number(b)),
        [0, 1, 2, 3, 4, 5, 6, 7]
    );

    const s0 = byIndex.get(0)!;
    const s7 = byIndex.get(7)!;
    const cx = (s0.x + s7.x) / 2;
    const cy = (s0.y + s7.y) / 2;
    const angle = s0.angle;
    const ux = Math.cos(angle);
    const uy = Math.sin(angle);

    for (let i = 0; i < 8; i++) {
        const seg = byIndex.get(i)!;
        assert.ok(Number.isInteger(seg.segmentIndex));
        assert.equal(seg.angle, angle);
        assert.equal(seg.respawnMs, defaultRespawnMs('thinWall'));
        const proj = (seg.x - cx) * ux + (seg.y - cy) * uy;
        const perp = -(seg.x - cx) * uy + (seg.y - cy) * ux;
        assert.ok(Math.abs(proj - (-112 + i * 32)) < 1e-9, `proj сегмента ${i} = ${proj}`);
        assert.ok(Math.abs(perp) < 1e-9);
    }
    // The outermost faces are symmetric at ±128 from the wall center.
    const minOuter = (s0.x - cx) * ux + (s0.y - cy) * uy - 16;
    const maxOuter = (s7.x - cx) * ux + (s7.y - cy) * uy + 16;
    assert.ok(Math.abs(minOuter - -128) < 1e-6 && Math.abs(maxOuter - 128) < 1e-6);
});

test('generateMap: ≥1000 seed (включая 0, 1, 0xFFFFFFFF) без пересечений футпринтов, стен и спавнов (<5с)', () => {
    const seeds = [0, 1, 0xffffffff];
    for (let i = 0; i < 1000; i++) seeds.push(i);

    const wallBands = borderWallShapes();
    const spawnColliders = MAP_DATA.spawns.map((s) => makeCircleShape(`spawn-${s.x}`, s.x, s.y, PLAYER_RADIUS + 100));

    const t0 = performance.now();
    for (const seed of seeds) {
        const generated = generateMap(seed);
        const templates = generated.templates;
        assert.equal(generated.nextObjectSeq, 128 + WEAPON_BENCH_COUNT + GRENADE_BOX_COUNT);
        assert.equal(templates.length, 128 + WEAPON_BENCH_COUNT + GRENADE_BOX_COUNT); // 128 existing + weaponBench + grenadeBox

        const counts: Record<string, number> = {
            oilTank: 0,
            barrel: 0,
            box: 0,
            thinWall: 0,
            bunker: 0,
            weaponBench: 0,
            grenadeBox: 0
        };
        const ids = new Set<string>();
        const shapes: ColliderShape[] = [];
        for (const t of templates) {
            counts[t.type]++;
            assert.equal(ids.has(t.id), false, `дубликат id ${t.id}`);
            ids.add(t.id);
            assert.equal(t.respawnMs, defaultRespawnMs(t.type));
            if (t.type !== 'thinWall') assert.equal(t.segmentIndex, null);
            for (const shape of templateShapes(t)) shapes.push(shape);
        }
        assert.deepEqual(counts, {
            oilTank: 1,
            barrel: 16,
            box: 75,
            thinWall: 8,
            bunker: 28,
            weaponBench: WEAPON_BENCH_COUNT,
            grenadeBox: GRENADE_BOX_COUNT
        });
        assert.equal(shapes.length, 128 + WEAPON_BENCH_COUNT + GRENADE_BOX_COUNT);

        for (let i = 0; i < shapes.length; i++) {
            const shape = shapes[i];
            // Zero intersections with wall strips [0..128] and [worldSize-128..worldSize].
            for (const band of wallBands) {
                assert.equal(collidersOverlap(shape, band, 0), false, `seed=${seed} overlap wall band`);
            }
            // Zero intersections with spawn circles (with a conservative +100px margin).
            for (const spawn of spawnColliders) {
                assert.equal(collidersOverlap(shape, spawn, 0), false, `seed=${seed} overlap spawn`);
            }
            // Zero pairwise footprint interior intersections (gap -0.05 excludes touching faces of adjacent segments).
            for (let j = i + 1; j < shapes.length; j++) {
                assert.equal(
                    collidersOverlap(shape, shapes[j], -0.05),
                    false,
                    `seed=${seed} overlap ${shape.id} x ${shapes[j].id}`
                );
            }
        }
    }
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 5000, `generateMap на ${seeds.length} seeds занял ${elapsed.toFixed(0)}ms`);
});

test('generateMap: детерминизм по seed, разные seed дают разные карты, отсутствие объектов в центральной зоне 300px', () => {
    const a = generateMap(12345);
    const b = generateMap(12345);
    assert.deepEqual(a, b);

    const c = generateMap(12346);
    assert.notDeepEqual(a.templates, c.templates);

    const centerX = WORLD_SIZE / 2;
    const centerY = WORLD_SIZE / 2;
    for (const shape of a.templates.flatMap(templateShapes)) {
        const ext = shape.kind === 'box' ? Math.hypot(shape.halfW, shape.halfH) : shape.r;
        assert.ok(Math.hypot(shape.x - centerX, shape.y - centerY) >= 300 + ext - 1e-6);
    }
});

test('isSpawnAreaFree и chooseSpawn: максимин до врагов, отказ от занятых препятствиями точек, валидные края арены', () => {
    assert.equal(isSpawnAreaFree(WALL_THICKNESS + PLAYER_RADIUS - 1, 3000, PLAYER_RADIUS, []), false);
    assert.equal(isSpawnAreaFree(WALL_THICKNESS + PLAYER_RADIUS + 1, 3000, PLAYER_RADIUS, []), true);

    const covering = [makeBoxShape('cover', 1000, 1000, 64, 64, 0)];
    assert.equal(isSpawnAreaFree(1000, 1000, PLAYER_RADIUS, covering), false);

    const candidates = [
        { x: 1000, y: 1000 },
        { x: 2000, y: 1000 },
        { x: 1000, y: 3000 }
    ];
    const enemies = [
        { x: 1000, y: 1000 },
        { x: 1000, y: 2900 }
    ];
    // Without obstacles: enemy minDist A=0, B=1000, C=100 -> B wins (maximin, not spawns[0]).
    const best = chooseSpawn(candidates, enemies, [], 6144);
    assert.deepEqual(best, { x: 2000, y: 1000 });

    // Occupy the best point B with an obstacle -> choose the best free point (C).
    const blockB = [makeCircleShape('blkB', 2000, 1000, BARREL_RADIUS)];
    assert.equal(isSpawnAreaFree(2000, 1000, PLAYER_RADIUS + 6, blockB), false);
    const nextBest = chooseSpawn(candidates, enemies, blockB, 6144);
    assert.deepEqual(nextBest, { x: 1000, y: 3000 });

    // All points blocked: return at least a maximin candidate without crashing.
    const allBlocked = candidates.map((p) => makeCircleShape('blk', p.x, p.y, 100));
    const fallback = chooseSpawn(candidates, enemies, allBlocked, 6144);
    assert.ok(candidates.some((c) => c.x === fallback.x && c.y === fallback.y));

    // Empty candidate list: safe world center.
    assert.deepEqual(chooseSpawn([], enemies, []), { x: WORLD_SIZE / 2, y: WORLD_SIZE / 2 });
});

test('World.addPlayer 50 последовательных появлений: ни одного внутри препятствия и максимин выбор', () => {
    const world = new World({ seed: 11, mapSeed: 42 });
    const obstacles = world.physicalColliderShapes();
    const spawnedPoints: Array<{ x: number; y: number }> = [];

    for (let i = 0; i < 50; i++) {
        const enemies = spawnedPoints.map((p) => ({ x: p.x, y: p.y }));
        const maxMinDistOverSpawns = Math.max(
            ...MAP_DATA.spawns.map((s) =>
                enemies.length === 0
                    ? MIN_SPAWN_SEPARATION_PX
                    : Math.min(...enemies.map((e) => Math.hypot(s.x - e.x, s.y - e.y)))
            )
        );

        const p = world.addPlayer(`p${i}`);
        const pos = { x: p.body.position.x, y: p.body.position.y };
        assert.equal(
            isSpawnAreaFree(pos.x, pos.y, PLAYER_RADIUS, obstacles, WORLD_SIZE),
            true,
            `игрок ${i} появился внутри препятствия`
        );
        assert.ok(
            MAP_DATA.spawns.some((s) => Math.hypot(s.x - pos.x, s.y - pos.y) < 1e-6),
            'выбрана одна из 8 точек карты'
        );
        if (enemies.length > 0) {
            const minDistToExisting = Math.min(...enemies.map((e) => Math.hypot(pos.x - e.x, pos.y - e.y)));
            assert.ok(
                minDistToExisting >= maxMinDistOverSpawns - 1,
                `спавн ${i} не максимин: ${minDistToExisting} < ${maxMinDistOverSpawns}`
            );
        }
        spawnedPoints.push(pos);
    }
});

// ---------------- Additional POI, corner-cut and E2E/load guarantee checks (E3) ----------------

function allTemplateShapes(templates: readonly SpawnTemplate[]): ColliderShape[] {
    return templates.flatMap(templateShapes);
}

function allObjectColliders(templates: readonly SpawnTemplate[]): ColliderShape[] {
    const out: ColliderShape[] = [];
    for (const t of templates) {
        const c = colliderFromRecord(t);
        if (c) out.push(c);
    }
    return out;
}

function circleFreeOfShapes(x: number, y: number, radius: number, shapes: readonly ColliderShape[]): boolean {
    const c = makeCircleShape('probe', x, y, radius);
    for (const s of shapes) {
        if (collidersOverlap(c, s, 0)) return false;
    }
    return true;
}

test('POI bunker: ровно 28 на разных seed, зазор между любыми двумя бункерами ≥200px, отступ от спавнов ≥560px', () => {
    for (const seed of [0, 1, 7, 42, 123, 12345, 99999, 0xffffffff]) {
        const { templates } = generateMap(seed);
        const bunkers = templates.filter((t) => t.type === 'bunker');
        assert.equal(bunkers.length, 28, `seed=${seed}: ожидается ровно 28 bunker`);
        assert.equal(templates.length, 128 + WEAPON_BENCH_COUNT + GRENADE_BOX_COUNT);
        assert.equal(bunkers.length, new Set(bunkers.map((b) => b.id)).size);

        for (const b of bunkers) {
            assert.equal(b.segmentIndex, null);
            assert.equal(b.respawnMs, 0);
            assert.equal(b.respawnMs, defaultRespawnMs('bunker'));
            assert.ok(Number.isFinite(b.angle));
            for (const s of MAP_DATA.spawns) {
                assert.ok(Math.hypot(b.x - s.x, b.y - s.y) >= 560, `бункер ближе 560 к спавну на seed=${seed}`);
            }
        }
        const bShapes = bunkers.map((t) => templateShapes(t)[0]);
        for (let i = 0; i < bShapes.length; i++) {
            for (let j = i + 1; j < bShapes.length; j++) {
                assert.equal(
                    collidersOverlap(bShapes[i], bShapes[j], 200),
                    false,
                    `бункеры ближе 200px на seed=${seed}`
                );
            }
        }
    }
});

test('Спавны: чистый коридор влево до x=215 (и полоса ±60) и окно вправо 300px для всех 8 спавнов на наборе seed', () => {
    const borders = borderWallShapes();
    assert.ok(215 > WALL_THICKNESS + PLAYER_RADIUS);

    for (const seed of [42, 0, 1, 7, 77, 1234, 9999]) {
        const { templates } = generateMap(seed);
        const objShapes = allTemplateShapes(templates);
        const allShapes = [...objShapes, ...borders];

        for (const s of MAP_DATA.spawns) {
            for (const yOff of [-60, -30, 0, 30, 60]) {
                const y = s.y + yOff;
                for (let x = 215; x <= s.x; x += 15) {
                    const resolved = resolveCircle(x, y, PLAYER_RADIUS, [], WORLD_SIZE);
                    assert.ok(
                        Math.hypot(resolved.x - x, resolved.y - y) < 1e-6,
                        `срез в коридоре влево seed=${seed} (${x},${y})`
                    );
                    assert.ok(
                        circleFreeOfShapes(x, y, PLAYER_RADIUS, allShapes),
                        `препятствие в коридоре влево seed=${seed} (${x},${y})`
                    );
                }
                for (let x = s.x; x <= s.x + 300; x += 15) {
                    assert.ok(
                        circleFreeOfShapes(x, y, PLAYER_RADIUS, allShapes),
                        `препятствие в окне вправо seed=${seed} (${x},${y})`
                    );
                }
            }
        }
    }
});

interface BfsResult {
    allSpawnsConnected: boolean;
    leftPointsConnected: boolean;
    mainShare: number;
    totalPassable: number;
}

function bfsConnectivity(seed: number, step: number): BfsResult {
    const { templates } = generateMap(seed);
    const shapes = [...allTemplateShapes(templates), ...borderWallShapes()];
    // Precompute each shape's bounding radius for cheap squared-distance rejection.
    const reach = shapes.map((s) => {
        const r = (s.kind === 'box' ? Math.hypot(s.halfW, s.halfH) : s.r) + PLAYER_RADIUS + 2;
        return { s, r2: r * r };
    });
    const passablePoint = (x: number, y: number): boolean => {
        const res = resolveCircle(x, y, PLAYER_RADIUS, [], WORLD_SIZE);
        if (Math.hypot(res.x - x, res.y - y) >= 1) return false;
        for (const item of reach) {
            const dx = x - item.s.x;
            const dy = y - item.s.y;
            if (dx * dx + dy * dy < item.r2 && collidersOverlap(makeCircleShape('c', x, y, PLAYER_RADIUS), item.s, 0)) {
                return false;
            }
        }
        return true;
    };

    const minB = WALL_THICKNESS + PLAYER_RADIUS;
    const maxB = WORLD_SIZE - WALL_THICKNESS - PLAYER_RADIUS;
    const n = Math.floor((maxB - minB) / step) + 1;
    const pass = new Uint8Array(n * n);
    let totalPassable = 0;
    for (let iy = 0; iy < n; iy++) {
        for (let ix = 0; ix < n; ix++) {
            const ok = passablePoint(minB + ix * step, minB + iy * step) ? 1 : 0;
            pass[iy * n + ix] = ok;
            totalPassable += ok;
        }
    }

    const midCache = new Map<number, boolean>();
    const midOk = (mx: number, my: number): boolean => {
        const key = Math.round(mx * 8) * 1000000 + Math.round(my * 8);
        let v = midCache.get(key);
        if (v === undefined) {
            v = passablePoint(mx, my);
            midCache.set(key, v);
        }
        return v;
    };

    // Four-connected component (no diagonal corner cutting); an edge is traversable only if its midpoint is clear.
    const comp = new Int32Array(n * n).fill(-1);
    const queue = new Int32Array(n * n);
    let nComp = 0;
    const sizes: number[] = [];
    for (let start = 0; start < pass.length; start++) {
        if (!pass[start] || comp[start] !== -1) continue;
        const cid = nComp++;
        let head = 0;
        let tail = 0;
        queue[tail++] = start;
        comp[start] = cid;
        while (head < tail) {
            const cur = queue[head++];
            const cx = cur % n;
            const cy = (cur / n) | 0;
            const x = minB + cx * step;
            const y = minB + cy * step;
            for (const [dx, dy] of [
                [1, 0],
                [-1, 0],
                [0, 1],
                [0, -1]
            ]) {
                const nx = cx + dx;
                const ny = cy + dy;
                if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
                const ni = ny * n + nx;
                if (!pass[ni] || comp[ni] !== -1) continue;
                if (!midOk(x + dx * step * 0.5, y + dy * step * 0.5)) continue;
                comp[ni] = cid;
                queue[tail++] = ni;
            }
        }
        sizes.push(tail);
    }

    const nearestComp = (px: number, py: number): number => {
        // Nearest traversable grid node within one step, connected by a short unobstructed segment.
        const baseIx = Math.round((px - minB) / step);
        const baseIy = Math.round((py - minB) / step);
        for (let r = 0; r <= 2; r++) {
            for (let dy = -r; dy <= r; dy++) {
                for (let dx = -r; dx <= r; dx++) {
                    const ix = baseIx + dx;
                    const iy = baseIy + dy;
                    if (ix < 0 || iy < 0 || ix >= n || iy >= n) continue;
                    const i = iy * n + ix;
                    if (!pass[i] || comp[i] === -1) continue;
                    const gx = minB + ix * step;
                    const gy = minB + iy * step;
                    if (!passablePoint((px + gx) / 2, (py + gy) / 2)) continue;
                    if (!passablePoint(px, py)) continue;
                    return comp[i];
                }
            }
        }
        return -1;
    };

    const spawnCids = MAP_DATA.spawns.map((s) => nearestComp(s.x, s.y));
    const allSpawnsConnected = spawnCids.every((c) => c !== -1 && c === spawnCids[0]);
    const leftCids = MAP_DATA.spawns.map((s) => nearestComp(215, s.y));
    const leftPointsConnected =
        leftCids.every((c) => c !== -1 && c === spawnCids[0]) && MAP_DATA.spawns.every((s) => passablePoint(215, s.y));

    return { allSpawnsConnected, leftPointsConnected, mainShare: sizes[spawnCids[0]] / totalPassable, totalPassable };
}

test('BFS связность: seed 42 все 8 спавнов и (215, spawn.y) в одной компоненте ≥90% ячеек (шаг 32), ещё 15 seed связны', () => {
    const b42 = bfsConnectivity(42, 32);
    assert.equal(b42.allSpawnsConnected, true, 'на seed=42 все 8 спавнов связаны');
    assert.equal(b42.leftPointsConnected, true, 'на seed=42 точки (215, spawn.y) проходимы и связаны с каждым спавном');
    assert.ok(
        b42.mainShare >= 0.9,
        `доля проходимых ячеек в главной компоненте ${(b42.mainShare * 100).toFixed(2)}% < 90%`
    );

    const seeds = [0, 1, 2, 3, 7, 11, 17, 23, 99, 123, 777, 1234, 5000, 12345, 99999];
    let connectedCount = 0;
    for (const seed of seeds) {
        const r = bfsConnectivity(seed, 40);
        if (r.allSpawnsConnected) connectedCount++;
    }
    assert.equal(connectedCount, 15, 'на всех 15 дополнительных seed все 8 спавнов в одной компоненте');
});

test('E2E №12/№17/№16/№15: видимость ящиков/объектов у спавнов, простреливаемая бочка и дуэльные кольца 330–410 на mapSeed=42', () => {
    const { templates } = generateMap(42);
    const objShapes = allTemplateShapes(templates);
    const objColliders = allObjectColliders(templates);
    const borders = borderWallShapes();

    for (const s of MAP_DATA.spawns) {
        const boxCount = templates.filter((t) => t.type === 'box' && Math.hypot(t.x - s.x, t.y - s.y) <= 1600).length;
        assert.ok(boxCount >= 4, `у спавна (${s.x},${s.y}) меньше 4 box в 1600: ${boxCount}`);
        const booCount = templates.filter(
            (t) =>
                (t.type === 'box' || t.type === 'barrel' || t.type === 'oilTank') &&
                Math.hypot(t.x - s.x, t.y - s.y) <= 1800
        ).length;
        assert.ok(booCount >= 8, `у спавна меньше 8 box|barrel|oilTank в 1800: ${booCount}`);
        for (const [ox, oy] of [
            [150, 0],
            [-150, 0],
            [0, 150],
            [0, -150]
        ]) {
            const c = templates.filter(
                (t) =>
                    (t.type === 'box' || t.type === 'barrel' || t.type === 'oilTank') &&
                    Math.hypot(t.x - (s.x + ox), t.y - (s.y + oy)) <= 1800
            ).length;
            assert.ok(c >= 5, `после сдвига на 150px меньше 5 объектов для №17: ${c}`);
        }

        // At least one shootable barrel within viewRadius (and 1800): shooter position 350–600 from it with a clear ray.
        let shootableBarrel = false;
        const barrels = templates.filter(
            (t) => t.type === 'barrel' && Math.hypot(t.x - s.x, t.y - s.y) <= Math.min(1800, DEFAULT_VIEW_RADIUS)
        );
        for (const b of barrels) {
            for (let k = 0; k < 72 && !shootableBarrel; k++) {
                const a = (k / 72) * Math.PI * 2;
                for (const d of [350, 420, 500, 580]) {
                    if (d < 350 || d > 600) continue;
                    const sx = b.x + Math.cos(a) * d;
                    const sy = b.y + Math.sin(a) * d;
                    const res = resolveCircle(sx, sy, PLAYER_RADIUS, [], WORLD_SIZE);
                    if (Math.hypot(res.x - sx, res.y - sy) > 1e-4) continue;
                    if (!circleFreeOfShapes(sx, sy, PLAYER_RADIUS + 2, [...objShapes, ...borders])) continue;
                    // Actual bullet trajectory from the muzzle (as in bulletSpawnPoint + castRay E2E checks).
                    const ang = Math.atan2(b.y - sy, b.x - sx);
                    const start = bulletSpawnPoint(sx, sy, ang, objColliders);
                    const dist = Math.max(0, Math.hypot(b.x - start.x, b.y - start.y) - 6);
                    const blocking = objColliders.filter((c) => !start.ignoreIds.has(c.id));
                    const ray = castRay(start.x, start.y, Math.cos(ang), Math.sin(ang), dist, blocking, 0);
                    if (ray.hit !== null && ray.hit.id === b.id) {
                        shootableBarrel = true;
                        break;
                    }
                }
            }
        }
        assert.equal(shootableBarrel, true, `у спавна (${s.x},${s.y}) есть простреливаемая бочка с дистанции 350–600`);

        // bringPlayersToClearLine condition (#15): clearLine, dist, and no barrel/oilTank within 540 of the midpoint.
        const clearLine = (px: number, py: number, tx: number, ty: number): boolean => {
            const angle = Math.atan2(ty - py, tx - px);
            const m = muzzlePosition(px, py, angle);
            const dist = Math.hypot(tx - m.x, ty - m.y);
            if (dist < 90) return false;
            const hit = castRay(m.x, m.y, Math.cos(angle), Math.sin(angle), dist - 25, objColliders, 6);
            return hit.hit === null;
        };
        let ringDirs = 0;
        for (const ringR of [330, 410]) {
            for (let k = 0; k < 36; k++) {
                const angle = (k / 36) * Math.PI * 2;
                const tx = Math.min(WORLD_SIZE - 400, Math.max(400, s.x + Math.cos(angle) * ringR));
                const ty = Math.min(WORLD_SIZE - 400, Math.max(400, s.y + Math.sin(angle) * ringR));
                if (!circleFreeOfShapes(tx, ty, PLAYER_RADIUS, [...objShapes, ...borders])) continue;
                const midX = (s.x + tx) / 2;
                const midY = (s.y + ty) / 2;
                const blastNear = templates.some(
                    (t) => (t.type === 'barrel' || t.type === 'oilTank') && Math.hypot(t.x - midX, t.y - midY) < 540
                );
                const dist = Math.hypot(s.x - tx, s.y - ty);
                if (!blastNear && dist >= 140 && dist <= 430 && clearLine(s.x, s.y, tx, ty)) ringDirs++;
            }
        }
        assert.ok(ringDirs >= 8, `направлений на кольцах 330–410 для №15 у спавна (${s.x},${s.y}): ${ringDirs} (< 8)`);
    }
});

test('Плотность снапшота: не более 400 ObjectState в радиусе 2900 ни в одной точке сетки 256 (лимит MAX_OBJECTS_PER_SNAPSHOT)', () => {
    const { templates } = generateMap(42);
    let maxInRadius = 0;
    for (let x = WALL_THICKNESS; x <= WORLD_SIZE - WALL_THICKNESS; x += 256) {
        for (let y = WALL_THICKNESS; y <= WORLD_SIZE - WALL_THICKNESS; y += 256) {
            const res = resolveCircle(x, y, PLAYER_RADIUS, [], WORLD_SIZE);
            if (Math.hypot(res.x - x, res.y - y) > 1) continue;
            let count = 0;
            for (const t of templates) {
                if (Math.hypot(t.x - x, t.y - y) <= 2900) count++;
            }
            maxInRadius = Math.max(maxInRadius, count);
        }
    }
    assert.ok(maxInRadius < 400, `максимум объектов в радиусе 2900 = ${maxInRadius} (ожидаем < 400)`);
    assert.ok(maxInRadius < MAX_OBJECTS_PER_SNAPSHOT);
    // All templates have valid ObjectState colliders for physical types.
    for (const t of templates) {
        assert.ok(colliderFromState({ id: t.id, type: t.type, x: t.x, y: t.y, rotation: t.angle }) !== null);
    }
});

test('weaponBench: ровно 1 станция в конце templates на >1500 seed, angle 0, футпринт 192×120 без пересечений и у спавнов', () => {
    assert.equal(WEAPON_BENCH_COUNT, 1);
    const seeds = [
        ...new Set([
            0,
            1,
            42,
            0xffffffff,
            -1,
            -42,
            -1000,
            0x7fffffff,
            -0x80000000,
            2 ** 32,
            -(2 ** 32),
            1000003,
            999999937,
            -999999937,
            Number.MAX_SAFE_INTEGER,
            Number.MIN_SAFE_INTEGER,
            ...Array.from({ length: 1200 }, (_, i) => i),
            ...Array.from({ length: 300 }, (_, i) => -(i + 1))
        ])
    ];
    assert.ok(seeds.length >= 1500, `ожидается ≥1500 разных seed, получено ${seeds.length}`);
    const spawnColliders = MAP_DATA.spawns.map((s) => makeCircleShape(`spawn-${s.x}`, s.x, s.y, PLAYER_RADIUS + 100));
    const walls = borderWallShapes();

    for (const seed of seeds) {
        const { templates, nextObjectSeq } = generateMap(seed);
        assert.equal(templates.length, 130, `seed=${seed}: всего должно быть 130 шаблонов`);
        assert.equal(nextObjectSeq, 130, `seed=${seed}: nextObjectSeq должен быть 130`);
        const benches = templates.filter((t) => t.type === 'weaponBench');
        assert.equal(benches.length, 1, `seed=${seed}: ожидается ровно 1 weaponBench`);
        assert.equal(benches.length, WEAPON_BENCH_COUNT);

        // The station remains template #128 (after the previous 128); grenadeBox is appended without shifting indices.
        assert.ok(templates.slice(0, 128).every((t) => t.type !== 'weaponBench'));
        assert.equal(templates[128]?.type, 'weaponBench');
        assert.equal(templates[129]?.type, 'grenadeBox');

        const nonBenchShapes = allTemplateShapes(templates.slice(0, 128));
        for (const b of benches) {
            assert.equal(b.angle, 0, `seed=${seed} бенч ${b.id} angle !== 0`);
            assert.equal(b.segmentIndex, null);
            assert.equal(b.respawnMs, 0);
            assert.equal(defaultRespawnMs('weaponBench'), 0);

            const shapes = templateShapes(b);
            assert.equal(shapes.length, 1, 'футпринт бенча — один box, а не сегменты thinWall');
            const s = shapes[0];
            assert.equal(s.kind, 'box');
            assert.equal(s.halfW * 2, WEAPON_BENCH_WIDTH);
            assert.equal(s.halfH * 2, WEAPON_BENCH_HEIGHT);

            for (const w of walls) assert.equal(collidersOverlap(s, w, 0), false);
            for (const sp of spawnColliders) assert.equal(collidersOverlap(s, sp, 0), false);
            for (const other of nonBenchShapes) {
                assert.equal(collidersOverlap(s, other, 0), false, `seed=${seed} бенч пересекает ${other.id}`);
            }
        }
    }
});

test('isSpawnUnseenByPlayers: клампнутый worldView + габарит и margin, круг viewRadius при null-половинах, любой зритель', () => {
    const v: ZombieSpawnPlayer = { x: 2000, y: 2000, viewRadius: 2715, viewHalfWidth: 1280, viewHalfHeight: 720 };
    assert.equal(isSpawnUnseenByPlayers([], 2000, 2000), true, 'без зрителей никто не видит');
    assert.equal(isSpawnUnseenByPlayers([v], 2000, 2000), false, 'точка под игроком видна');
    assert.equal(isSpawnUnseenByPlayers([v], 3279, 2000), false, 'внутри правого края экрана (3280) видна');

    // Right respawn boundary with margin: rect.right + clearanceRadius + SPAWN_UNSEEN_MARGIN_PX (strictly >).
    const boundary = 2000 + 1280 + 40 + SPAWN_UNSEEN_MARGIN_PX;
    assert.equal(isSpawnUnseenByPlayers([v], boundary, 2000, 40), false, 'ровно на границе запаса ещё не «вне»');
    assert.equal(isSpawnUnseenByPlayers([v], boundary + 1, 2000, 40), true, 'на 1 px дальше запаса — уже вне экрана');
    assert.equal(isSpawnUnseenByPlayers([v], boundary + 1, 2000, 41), false, 'рост габарита объекта расширяет запас');

    // Clamp to world bounds: at the left edge rect.x = 0, not 200 - 1280 = -1080.
    const leftEdgeViewer: ZombieSpawnPlayer = { ...v, x: 200, viewHalfWidth: 1280 };
    assert.equal(
        isSpawnUnseenByPlayers([leftEdgeViewer], 10, 2000, 64),
        false,
        'точка (10,2000) на карте внутри клампнутого экрана'
    );

    // Without window half-sizes, use the viewRadius + clearanceRadius + margin circle (margin is NOT dropped).
    const circleViewer: ZombieSpawnPlayer = {
        x: 1000,
        y: 1000,
        viewRadius: 2000,
        viewHalfWidth: null,
        viewHalfHeight: null
    };
    const r = 2000 + 40 + SPAWN_UNSEEN_MARGIN_PX;
    assert.equal(isSpawnUnseenByPlayers([circleViewer], 1000 + r, 1000, 40), false);
    assert.equal(isSpawnUnseenByPlayers([circleViewer], 1000 + r + 1, 1000, 40), true);

    // A point outside the first player's screen but inside the second's is considered visible.
    const farViewer: ZombieSpawnPlayer = { x: 5000, y: 5000, viewHalfWidth: 1280, viewHalfHeight: 720 };
    assert.equal(isSpawnUnseenByPlayers([v, farViewer], 4900, 4900, 40), false);
});

test('chooseSpawn и chooseBossSpawn с viewers: невидимость в приоритете над расстоянием внутри яруса, но спавн всегда возможен', () => {
    const spawns = [
        { x: 1000, y: 1000 },
        { x: 5000, y: 5000 }
    ];
    const enemies = [{ x: 4900, y: 4900 }]; // without viewers B, closest to the enemy, loses; A would be selected
    const viewerOnA: ZombieSpawnPlayer = {
        x: 1000,
        y: 1000,
        viewRadius: 1500,
        viewHalfWidth: 800,
        viewHalfHeight: 600
    };
    assert.deepEqual(
        chooseSpawn(spawns, enemies, [], WORLD_SIZE, undefined, [viewerOnA]),
        { x: 5000, y: 5000 },
        'точка A видна зрителю — выбирается невидимая B'
    );
    // Without viewers, selection is bit-for-bit unchanged (maximum enemy minDist).
    assert.deepEqual(chooseSpawn(spawns, enemies, [], WORLD_SIZE), { x: 1000, y: 1000 });

    // If every point is visible to someone, the player still spawns (the rule is best-effort for players).
    const coverAll: ZombieSpawnPlayer = {
        x: 3000,
        y: 3000,
        viewRadius: 9000,
        viewHalfWidth: 5000,
        viewHalfHeight: 5000
    };
    const forced = chooseSpawn(spawns, enemies, [], WORLD_SIZE, undefined, [coverAll]);
    assert.ok(
        spawns.some((s) => s.x === forced.x && s.y === forced.y),
        'при полном накрытии карты герой всё равно получает точку спавна'
    );

    // Boss: within the minDist >= BOSS_RESPAWN_MIN_DIST tier, select a point outside the viewer's screen.
    const viewerMid: ZombieSpawnPlayer = {
        x: 3072,
        y: 3072,
        viewRadius: 2715,
        viewHalfWidth: 1280,
        viewHalfHeight: 720
    };
    const bossSpot = chooseBossSpawn(
        MAP_DATA.spawns,
        [viewerMid],
        [],
        WORLD_SIZE,
        mulberry32(5),
        BOSS_RESPAWN_MIN_DIST,
        [viewerMid]
    );
    assert.ok(
        isSpawnUnseenByPlayers([viewerMid], bossSpot.x, bossSpot.y, BOSS_RADIUS, WORLD_SIZE),
        'босс появился вне экрана игрока'
    );
    assert.ok(
        Math.hypot(bossSpot.x - viewerMid.x, bossSpot.y - viewerMid.y) >= BOSS_RESPAWN_MIN_DIST - 1,
        'босс сохранил ярус дальности minDist >= BOSS_RESPAWN_MIN_DIST'
    );

    // The boss rule is also best-effort: if screens cover the map, the boss still spawns without overlapping the player.
    const bossForced = chooseBossSpawn(
        MAP_DATA.spawns,
        [coverAll],
        [],
        WORLD_SIZE,
        mulberry32(5),
        BOSS_RESPAWN_MIN_DIST,
        [coverAll]
    );
    assert.ok(Number.isFinite(bossForced.x) && Number.isFinite(bossForced.y));
    assert.ok(Math.hypot(bossForced.x - coverAll.x, bossForced.y - coverAll.y) >= BOSS_RADIUS * 2);
});
