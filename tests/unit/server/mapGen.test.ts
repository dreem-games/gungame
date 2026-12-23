import assert from 'node:assert/strict';
import test from 'node:test';

import {
    chooseSpawn,
    defaultRespawnMs,
    generateMap,
    isSpawnAreaFree,
    wallSegmentPositions
} from '../../../server/mapGen.ts';
import type { SpawnTemplate } from '../../../server/mapGen.ts';
import { World } from '../../../server/World.ts';
import {
    BARREL_RADIUS,
    BOX_SIZE,
    OIL_TANK_RADIUS,
    PLAYER_RADIUS,
    THIN_WALL_SEGMENTS,
    THIN_WALL_SEGMENT_SIZE,
    WALL_THICKNESS,
    WORLD_SIZE
} from '../../../shared/constants.ts';
import { borderWallShapes, collidersOverlap, makeBoxShape, makeCircleShape } from '../../../shared/geometry.ts';
import type { ColliderShape } from '../../../shared/geometry.ts';
import { MAP_DATA, MIN_SPAWN_SEPARATION_PX } from '../../../shared/mapData.ts';

function templateShapes(t: SpawnTemplate): ColliderShape[] {
    if (t.type === 'box') return [makeBoxShape(t.id, t.x, t.y, BOX_SIZE / 2, BOX_SIZE / 2, t.angle)];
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
    // Крайние внешние грани симметричны на ±128 от центра стены.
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
        assert.equal(generated.nextObjectSeq, 100);
        assert.equal(templates.length, 100); // 1 oilTank + 16 barrel + 75 box + 8 thinWall

        const counts: Record<string, number> = { oilTank: 0, barrel: 0, box: 0, thinWall: 0 };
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
        assert.deepEqual(counts, { oilTank: 1, barrel: 16, box: 75, thinWall: 8 });
        assert.equal(shapes.length, 100);

        for (let i = 0; i < shapes.length; i++) {
            const shape = shapes[i];
            // 0 пересечений с полосами стен [0..128] и [worldSize-128..worldSize].
            for (const band of wallBands) {
                assert.equal(collidersOverlap(shape, band, 0), false, `seed=${seed} overlap wall band`);
            }
            // 0 пересечений с кругами спавна (с консервативной маржой +100px).
            for (const spawn of spawnColliders) {
                assert.equal(collidersOverlap(shape, spawn, 0), false, `seed=${seed} overlap spawn`);
            }
            // Попарно 0 пересечений внутренностей футпринтов (gap -0.05 исключает касание граней соседних сегментов).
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
    // Без препятствий: minDist к врагам A=0, B=1000, C=100 -> побеждает B (максимин, не spawns[0]).
    const best = chooseSpawn(candidates, enemies, [], 6144);
    assert.deepEqual(best, { x: 2000, y: 1000 });

    // Занимаем лучшую точку B препятствием -> выбирается лучшая из свободных (C).
    const blockB = [makeCircleShape('blkB', 2000, 1000, BARREL_RADIUS)];
    assert.equal(isSpawnAreaFree(2000, 1000, PLAYER_RADIUS + 6, blockB), false);
    const nextBest = chooseSpawn(candidates, enemies, blockB, 6144);
    assert.deepEqual(nextBest, { x: 1000, y: 3000 });

    // Все точки перекрыты — возвращает хотя бы максиминную точку из кандидатов без падения.
    const allBlocked = candidates.map((p) => makeCircleShape('blk', p.x, p.y, 100));
    const fallback = chooseSpawn(candidates, enemies, allBlocked, 6144);
    assert.ok(candidates.some((c) => c.x === fallback.x && c.y === fallback.y));

    // Пустой список кандидатов — безопасный центр мира.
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
