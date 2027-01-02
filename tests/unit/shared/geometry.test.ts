import assert from 'node:assert/strict';
import test from 'node:test';

import {
    BARREL_LOCAL_X,
    BARREL_LOCAL_Y,
    BARREL_RADIUS,
    BULLET_RADIUS,
    MUZZLE_IGNORE_RADIUS,
    OIL_TANK_RADIUS,
    PLAYER_RADIUS,
    WALL_THICKNESS,
    WORLD_SIZE
} from '../../../shared/constants.ts';
import {
    borderWallShapes,
    bulletSpawnPoint,
    castRay,
    colliderFromState,
    collidersOverlap,
    laserEndpoint,
    makeBoxShape,
    makeCircleShape,
    muzzleIgnoreIds,
    muzzlePosition,
    playerCollider,
    resolveCircle,
    segmentBoxT,
    segmentCircleT
} from '../../../shared/geometry.ts';
import type { ColliderShape } from '../../../shared/geometry.ts';
import { mulberry32 } from '../../../shared/rng.ts';

test('segmentBoxT: попадание в торец и в грань с точной долей пути t', () => {
    assert.equal(segmentBoxT(-100, 0, 100, 0, 0, 0, 50, 20, 0), 0.25);
    assert.equal(segmentBoxT(0, 100, 0, -100, 0, 0, 50, 20, 0), 0.4);
    // The segment ends before the wall: miss.
    assert.equal(segmentBoxT(-100, 0, -60, 0, 0, 0, 50, 20, 0), null);
});

test('segmentBoxT: OBB повёрнут на angle ≠ 0 — угол и грань считаются в локальной системе', () => {
    const angle = Math.PI / 4;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const toWorld = (lx: number, ly: number) => ({ x: lx * c - ly * s, y: lx * s + ly * c });
    // Ray through local corner (40, 10): from (120, 30) to (-40, -30), entering exactly halfway.
    const from = toWorld(120, 30);
    const to = toWorld(-40, -30);
    const tCorner = segmentBoxT(from.x, from.y, to.x, to.y, 0, 0, 40, 10, 0, angle);
    assert.ok(tCorner !== null);
    assert.ok(Math.abs(tCorner - 0.5) < 1e-9, `corner t=${tCorner}`);
    // The same ray against an AABB (angle=0) would enter elsewhere; verify rotation is accounted for.
    const tAabb = segmentBoxT(from.x, from.y, to.x, to.y, 0, 0, 40, 10, 0, 0);
    assert.ok(tAabb !== null && Math.abs(tAabb - tCorner) > 0.05);
});

test('segmentBoxT: старт внутри даёт t=0, промах на 0.5px учитывает pad, pad=0 касается грани точно', () => {
    assert.equal(segmentBoxT(0, 0, 10, 0, 0, 0, 50, 20, 0), 0);
    assert.equal(segmentBoxT(52, 0, 80, 0, 0, 0, 50, 20, 4), 0);
    // Face y=20, pad=4 -> effective boundary y=24. At y=24.5 it misses by 0.5px; at y=24 it touches.
    assert.equal(segmentBoxT(-100, 24.5, 100, 24.5, 0, 0, 50, 20, BULLET_RADIUS), null);
    assert.ok(segmentBoxT(-100, 24, 100, 24, 0, 0, 50, 20, BULLET_RADIUS) !== null);
    assert.equal(segmentBoxT(-100, 20.5, 100, 20.5, 0, 0, 50, 20, 0), null);
    assert.ok(segmentBoxT(-100, 20, 100, 20, 0, 0, 50, 20, 0) !== null);
});

test('segmentCircleT: попадание, pad через radiusPlusPad, старт внутри и промах на 0.5px', () => {
    assert.ok(Math.abs((segmentCircleT(-100, 0, 100, 0, 0, 0, 20) ?? -1) - 0.4) < 1e-12);
    assert.ok(Math.abs((segmentCircleT(-100, 0, 100, 0, 0, 0, 24) ?? -1) - 0.38) < 1e-12);
    assert.equal(segmentCircleT(0, 0, 50, 0, 0, 0, 20), 0);
    assert.equal(segmentCircleT(10, 0, 50, 0, 0, 0, 20), 0);
    assert.equal(segmentCircleT(-100, 24.5, 100, 24.5, 0, 0, 20 + BULLET_RADIUS), null);
    // Tangency with discriminant 0.
    const tangent = segmentCircleT(-100, 20, 100, 20, 0, 0, 20);
    assert.ok(tangent !== null && Math.abs(tangent - 0.5) < 1e-9);
});

test('castRay: ближайшее препятствие и независимость от порядка элементов массива', () => {
    const farBox = makeBoxShape('far', 1600, 1000, 64, 64);
    const nearBox = makeBoxShape('near', 1200, 1000, 32, 32);
    const midCircle = makeCircleShape('mid', 1400, 1000, 30);
    const base = castRay(1000, 1000, 1, 0, 3000, [farBox, midCircle, nearBox]);
    assert.equal(base.hit?.id, 'near');
    assert.ok(Math.abs(base.dist - 168) < 1e-9); // 1200 - 32 - 1000

    const rng = mulberry32(99);
    const shapes = [farBox, midCircle, nearBox];
    for (let iter = 0; iter < 20; iter++) {
        for (let i = shapes.length - 1; i > 0; i--) {
            const j = Math.floor(rng() * (i + 1));
            const tmp = shapes[i];
            shapes[i] = shapes[j];
            shapes[j] = tmp;
        }
        const r = castRay(1000, 1000, 5, 0, 3000, shapes);
        assert.equal(r.hit?.id, base.hit?.id);
        assert.ok(Math.abs(r.dist - base.dist) < 1e-9);
        assert.ok(Math.abs(r.x - base.x) < 1e-9 && Math.abs(r.y - base.y) < 1e-9);
    }
});

test('castRay: при одинаковом t выбор детерминирован по id, свободный путь даёт dist == maxDist и hit=null', () => {
    const a = makeBoxShape('a-shape', 1200, 1000, 50, 50);
    const b = makeBoxShape('b-shape', 1200, 1000, 50, 50);
    const r1 = castRay(1000, 1000, 1, 0, 500, [a, b]);
    const r2 = castRay(1000, 1000, 1, 0, 500, [b, a]);
    assert.equal(r1.hit?.id, 'a-shape');
    assert.equal(r2.hit?.id, 'a-shape');

    const free = castRay(3000, 3000, 6, 8, 500, [], 0);
    assert.equal(free.dist, 500);
    assert.equal(free.hit, null);
    assert.ok(Math.abs(free.x - 3300) < 1e-9 && Math.abs(free.y - 3400) < 1e-9);
});

test('castRay: внутренние грани полос [0..128] и [worldSize-128..worldSize] бьются при пустом shapes', () => {
    const mid = WORLD_SIZE / 2;
    const cases: Array<{ dx: number; dy: number; id: string; x: number; y: number }> = [
        { dx: -1, dy: 0, id: 'border-left', x: WALL_THICKNESS, y: mid },
        { dx: 1, dy: 0, id: 'border-right', x: WORLD_SIZE - WALL_THICKNESS, y: mid },
        { dx: 0, dy: -1, id: 'border-top', x: mid, y: WALL_THICKNESS },
        { dx: 0, dy: 1, id: 'border-bottom', x: mid, y: WORLD_SIZE - WALL_THICKNESS }
    ];
    for (const c of cases) {
        const hit = castRay(mid, mid, c.dx, c.dy, 10000, [], 0);
        assert.equal(hit.hit?.id, c.id);
        assert.ok(Math.abs(hit.x - c.x) < 1e-9 && Math.abs(hit.y - c.y) < 1e-9);
        assert.ok(Math.abs(hit.dist - Math.hypot(c.x - mid, c.y - mid)) < 1e-9);
    }
});

test('Лазер (pad=0) заканчивается на ближней грани препятствий, лужи и копоть луч не держат', () => {
    // pad=0 hits exactly at face x=-50; pad=4 stops 4px earlier.
    const withLaserPad = castRay(-100, 0, 1, 0, 500, [makeBoxShape('w', 0, 0, 50, 50, 0)], 0);
    const withBulletPad = castRay(-100, 0, 1, 0, 500, [makeBoxShape('w', 0, 0, 50, 50, 0)], BULLET_RADIUS);
    assert.ok(Math.abs(withLaserPad.dist - 50) < 1e-9);
    assert.ok(Math.abs(withBulletPad.dist - 46) < 1e-9);

    const obstacleSpecs = [
        { type: 'box', expectedHalf: 64 },
        { type: 'barrel', expectedHalf: BARREL_RADIUS },
        { type: 'oilTank', expectedHalf: OIL_TANK_RADIUS },
        { type: 'thinWall', expectedHalf: 16 }
    ];
    for (const item of obstacleSpecs) {
        const shape = colliderFromState({ id: 'o', type: item.type, x: 1500, y: 1000, rotation: 0 });
        assert.ok(shape !== null);
        const end = laserEndpoint(1000, 1000, 0, 2000, [shape]);
        assert.ok(Math.abs(end.x - (1500 - item.expectedHalf)) < 1e-9, `${item.type} laser end x=${end.x}`);
    }

    const nonObstacles = ['oilPuddle', 'scorch', 'projectile'].map((type) =>
        colliderFromState({ id: type, type, x: 1200, y: 1000, rotation: 0, radius: 420 })
    );
    assert.equal(nonObstacles.length, 3);
    for (const item of nonObstacles) assert.equal(item, null);
    const shapes = nonObstacles.filter((s): s is ColliderShape => s !== null);
    const clearLaser = laserEndpoint(1000, 1000, 0, 2000, shapes);
    assert.ok(Math.abs(clearLaser.x - 3000) < 1e-9 && Math.abs(clearLaser.y - 1000) < 1e-9);
});

test('laserEndpoint с muzzleIgnoreIds: лазер из дула проходит над укрытием под ним и совпадает с ignoreIds пули', () => {
    const box = makeBoxShape('box-under', 2000, 1000, 64, 64, 0);
    const farBox = makeBoxShape('box-far', 2600, 1000, 64, 64, 0);
    const shapes = [box, farBox];

    // angle = 0: the muzzle offset comes from muzzlePosition(0, 0, angle). Place the muzzle 4 px inside the near face (x = 1936 + 4).
    const angle = 0;
    const mRef = muzzlePosition(0, 0, angle);
    const m = { x: 1940, y: 1000 };
    const px = m.x - mRef.x;
    const py = m.y - mRef.y;

    // Without ignoreIds the ray starts inside the box and collapses to a point (t = 0).
    assert.ok(Math.abs(laserEndpoint(m.x, m.y, angle, 2000, shapes).x - m.x) < 1e-9);

    const ignoreIds = muzzleIgnoreIds(m, shapes);
    const spawn = bulletSpawnPoint(px, py, angle, shapes);
    assert.deepEqual([...ignoreIds].toSorted(), [...spawn.ignoreIds].toSorted());
    assert.deepEqual([...ignoreIds], ['box-under']);

    // The laser passes through the box under the muzzle and stops at the near face of the next box.
    const end = laserEndpoint(m.x, m.y, angle, 2000, shapes, ignoreIds);
    assert.ok(Math.abs(end.x - (2600 - 64)) < 1e-9, `end.x=${end.x}`);
    assert.ok(Math.abs(end.y - m.y) < 1e-9);

    // Without the far box the laser remains visible and reaches maxDist.
    const endOpen = laserEndpoint(m.x, m.y, angle, 2000, [box], ignoreIds);
    assert.ok(Math.abs(endOpen.x - (m.x + 2000)) < 1e-9);

    // The muzzle is before the box (outside the muzzle zone): neither bullet nor laser ignores the box.
    const mOut = { x: 2000 - 64 - 30, y: 1000 };
    const idsOut = muzzleIgnoreIds(mOut, shapes);
    assert.equal(idsOut.size, 0);
    assert.equal(bulletSpawnPoint(mOut.x - mRef.x, mOut.y - mRef.y, angle, shapes).ignoreIds.size, 0);
    assert.ok(Math.abs(laserEndpoint(mOut.x, mOut.y, angle, 2000, shapes, idsOut).x - (2000 - 64)) < 1e-9);
});

test('collidersOverlap: box/box, circle/box, circle/circle и повёрнутые OBB (не AABB)', () => {
    const a = makeBoxShape('a', 0, 0, 50, 50, 0);
    assert.equal(collidersOverlap(a, makeBoxShape('b', 90, 0, 50, 50, 0), 0), true);
    assert.equal(collidersOverlap(a, makeBoxShape('b', 110, 0, 50, 50, 0), 0), false);
    assert.equal(collidersOverlap(a, makeBoxShape('b', 110, 0, 50, 50, 0), 15), true);
    assert.equal(collidersOverlap(a, makeCircleShape('c', 70, 0, 25), 0), true);
    assert.equal(collidersOverlap(a, makeCircleShape('c', 80, 0, 25), 0), false);
    assert.equal(collidersOverlap(makeCircleShape('c1', 0, 0, 30), makeCircleShape('c2', 55, 0, 30), 0), true);

    // Two boxes rotated 45 degrees: their AABBs overlap, but their OBBs do not.
    const angle = Math.PI / 4;
    const barA = makeBoxShape('barA', 0, 0, 100, 10, angle);
    const barB = makeBoxShape('barB', -35.35533905932738, 35.35533905932738, 100, 10, angle);
    assert.equal(collidersOverlap(barA, barB, 0), false);
    assert.equal(collidersOverlap(barA, barB, 35), true);
    // Sanity: their world AABBs do overlap.
    const aabbHalf = 100 * Math.cos(angle) + 10 * Math.sin(angle);
    assert.ok(Math.abs(barA.x - barB.x) < aabbHalf * 2 && Math.abs(barA.y - barB.y) < aabbHalf * 2);
});

test('resolveCircle: выталкивание из box, круга, углов мира с остаточным перекрытием < 0.5px и без NaN при d=0', () => {
    const radius = PLAYER_RADIUS;
    const box = makeBoxShape('box', 500, 500, 64, 64, 0.37);
    const circle = makeCircleShape('circle', 900, 900, 64);

    for (const start of [
        { x: 500, y: 500 },
        { x: 470, y: 480 },
        { x: 450, y: 540 }
    ]) {
        const r = resolveCircle(start.x, start.y, radius, [box]);
        assert.equal(collidersOverlap(makeCircleShape('p', r.x, r.y, radius - 0.5), box, 0), false);
    }

    // Circle and center coincide exactly (d = 0): deterministic and without NaN.
    const c0 = resolveCircle(900, 900, radius, [circle]);
    const c0Again = resolveCircle(900, 900, radius, [circle]);
    assert.deepEqual(c0, c0Again);
    assert.ok(Number.isFinite(c0.x) && Number.isFinite(c0.y));
    assert.equal(collidersOverlap(makeCircleShape('p', c0.x, c0.y, radius - 0.5), circle, 0), false);

    // Arena corners: the center falls in [128+r, worldSize-128-r], with no overlap of wall strips.
    const minB = WALL_THICKNESS + radius;
    const maxB = WORLD_SIZE - WALL_THICKNESS - radius;
    const walls = borderWallShapes();
    for (const corner of [
        { x: 0, y: 0 },
        { x: WORLD_SIZE, y: 0 },
        { x: 0, y: WORLD_SIZE },
        { x: WORLD_SIZE, y: WORLD_SIZE }
    ]) {
        const r = resolveCircle(corner.x, corner.y, radius, [], WORLD_SIZE);
        assert.ok(r.x >= minB - 1e-9 && r.x <= maxB + 1e-9 && r.y >= minB - 1e-9 && r.y <= maxB + 1e-9);
        for (const w of walls) {
            assert.equal(collidersOverlap(makeCircleShape('p', r.x, r.y, radius), w, 0), false);
        }
    }

    // At least 200 random positions around OBB faces and corners.
    const rng = mulberry32(1234);
    for (let i = 0; i < 240; i++) {
        const x = 500 + (rng() - 0.5) * 200;
        const y = 500 + (rng() - 0.5) * 200;
        const r = resolveCircle(x, y, radius, [box, circle], WORLD_SIZE);
        assert.ok(Number.isFinite(r.x) && Number.isFinite(r.y));
        assert.equal(collidersOverlap(makeCircleShape('p', r.x, r.y, radius - 0.5), box, 0), false);
        assert.equal(collidersOverlap(makeCircleShape('p', r.x, r.y, radius - 0.5), circle, 0), false);
    }
});

test('muzzlePosition: локальная точка (BARREL_LOCAL_X, BARREL_LOCAL_Y) = (116, 36), инвариант радиуса и поворота на +π/2', () => {
    assert.equal(BARREL_LOCAL_X, 116);
    assert.equal(BARREL_LOCAL_Y, 36);
    const p0 = muzzlePosition(100, 200, 0);
    assert.deepEqual(p0, { x: 100 + BARREL_LOCAL_X, y: 200 + BARREL_LOCAL_Y });
    const radius = Math.hypot(BARREL_LOCAL_X, BARREL_LOCAL_Y);
    for (let k = 0; k < 64; k++) {
        const angle = -Math.PI + (k * 2 * Math.PI) / 64;
        const m = muzzlePosition(100, 200, angle);
        assert.ok(Math.abs(Math.hypot(m.x - 100, m.y - 200) - radius) < 1e-9);
        const m90 = muzzlePosition(100, 200, angle + Math.PI / 2);
        // The displacement vector rotates exactly +π/2 for a +π/2 rotation.
        const rx = -(m.y - 200);
        const ry = m.x - 100;
        assert.ok(Math.abs(m90.x - 100 - rx) < 1e-9 && Math.abs(m90.y - 200 - ry) < 1e-9);
    }
});

test('bulletSpawnPoint: S всегда совпадает с дулом, ignoreIds содержит только преграды под дулом', () => {
    let checked = 0;
    let overlapsFound = 0;
    for (let d = 10; d <= 1000; d += 5) {
        for (let k = 0; k < 16; k++) {
            const angle = (k * 2 * Math.PI) / 16;
            const m = muzzlePosition(0, 0, angle);
            const pmLen = Math.hypot(m.x, m.y);
            const ux = m.x / pmLen;
            const uy = m.y / pmLen;
            const wallAngle = k % 2 === 0 ? 0 : Math.PI / 2;
            const wall = makeBoxShape('seg', ux * d, uy * d, 16, 16, wallAngle);

            const s = bulletSpawnPoint(0, 0, angle, [wall]);
            assert.equal(s.x, m.x);
            assert.equal(s.y, m.y);
            const expectedOverlap = collidersOverlap(makeCircleShape('m', m.x, m.y, MUZZLE_IGNORE_RADIUS), wall);
            assert.equal(s.ignoreIds.has(wall.id), expectedOverlap);
            if (expectedOverlap) overlapsFound++;
            checked++;
        }
    }
    assert.equal(checked, 199 * 16);
    assert.ok(overlapsFound > 100);
});
test('playerCollider использует PLAYER_RADIUS для сетевой геометрии', () => {
    const c = playerCollider('p1', 10, 20);
    assert.equal(c.kind, 'circle');
    assert.equal(c.r, PLAYER_RADIUS);
    assert.equal(c.x, 10);
    assert.equal(c.y, 20);
});
