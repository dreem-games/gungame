import assert from 'node:assert/strict';
import test from 'node:test';

import {
    BORDER_CUT_LEG,
    BULLET_RADIUS,
    PLAYER_RADIUS,
    STEP_SECONDS,
    WALL_THICKNESS,
    WORLD_SIZE
} from '../../../shared/constants.ts';
import {
    borderWallShapes,
    castRay,
    collidersOverlap,
    laserEndpoint,
    makeCircleShape,
    muzzleIgnoreIds,
    resolveCircle
} from '../../../shared/geometry.ts';
import type { ColliderShape } from '../../../shared/geometry.ts';
import { LocalHeroPredictor } from '../../../shared/predictor.ts';
import { mulberry32 } from '../../../shared/rng.ts';
import { makeCleanWorld } from '../server/worldTestUtils.ts';

function pointObbDistance(px: number, py: number, box: ColliderShape): number {
    const c = Math.cos(box.angle);
    const s = Math.sin(box.angle);
    const dx = px - box.x;
    const dy = py - box.y;
    const lx = dx * c + dy * s;
    const ly = -dx * s + dy * c;
    const qx = Math.max(-box.halfW, Math.min(box.halfW, lx));
    const qy = Math.max(-box.halfH, Math.min(box.halfH, ly));
    return Math.hypot(lx - qx, ly - qy);
}

test('borderWallShapes: 4 исходные осевые полосы неизменны, новые border-* OBB наклонные с ASCII id', () => {
    const shapes = borderWallShapes();
    const byId = new Map(shapes.map((s) => [s.id, s]));
    const baseIds = ['border-left', 'border-right', 'border-top', 'border-bottom'];
    for (const id of baseIds) {
        const s = byId.get(id);
        assert.ok(s, `отсутствует базовая полоса ${id}`);
        assert.equal(s.kind, 'box');
        assert.equal(s.angle, 0);
    }
    assert.deepEqual(byId.get('border-left'), {
        id: 'border-left',
        kind: 'box',
        x: 64,
        y: 3072,
        halfW: 64,
        halfH: 3072,
        angle: 0,
        r: 0
    });
    assert.deepEqual(byId.get('border-top'), {
        id: 'border-top',
        kind: 'box',
        x: 3072,
        y: 64,
        halfW: 3072,
        halfH: 64,
        angle: 0,
        r: 0
    });

    const angled = shapes.filter((s) => s.angle !== 0);
    assert.ok(angled.length >= 4, 'должны быть наклонные внутренние сегменты контура');
    for (const s of shapes) {
        assert.ok(s.id.startsWith('border'), `id ${s.id} начинается с border`);
        assert.match(s.id, /^border[A-Za-z0-9-]+$/);
        assert.equal(s.kind, 'box');
        assert.ok(Number.isFinite(s.x) && Number.isFinite(s.y));
        assert.ok(s.halfW > 0 && s.halfH > 0);
    }
    // Все 4 угла срезаны: по одному наклонному OBB на каждый квадрант угла.
    assert.equal(angled.length, 4);
});

test('resolveCircle: круг вне всех border OBB, в квадратном клампе, идемпотентен и не зависит от передачи border в shapes', () => {
    const r = PLAYER_RADIUS;
    const minB = WALL_THICKNESS + r;
    const maxB = WORLD_SIZE - WALL_THICKNESS - r;
    const borders = borderWallShapes();
    const farObjects = [
        {
            id: 'box-far-1',
            kind: 'box',
            x: 3072,
            y: 3072,
            halfW: 64,
            halfH: 64,
            angle: 0.3,
            r: 0
        } satisfies ColliderShape,
        {
            id: 'barrel-far',
            kind: 'circle',
            x: 1800,
            y: 3072,
            halfW: 0,
            halfH: 0,
            angle: 0,
            r: 64
        } satisfies ColliderShape
    ];
    const withBorders = [...farObjects, ...borders];

    const points: Array<[number, number]> = [
        [0, 0],
        [120, 120],
        [128, 128],
        [300, 200],
        [200, 300],
        [WORLD_SIZE, 0],
        [0, WORLD_SIZE],
        [WORLD_SIZE, WORLD_SIZE]
    ];
    // Сетка вокруг всех четырёх углов (стыки с базовыми стенами, грань среза и обе её стороны).
    for (const [sx, sy] of [
        [1, 1],
        [-1, 1],
        [1, -1],
        [-1, -1]
    ]) {
        const cx = sx > 0 ? 0 : WORLD_SIZE;
        const cy = sy > 0 ? 0 : WORLD_SIZE;
        for (let u = -20; u <= 700; u += 20) {
            for (let v = -20; v <= 700; v += 20) {
                points.push([cx + sx * u, cy + sy * v]);
            }
        }
    }
    // Точки ровно на внутренней грани каждого наклонного среза (x+y = 128 + BORDER_CUT_LEG для угла (0,0)).
    const legSum = WALL_THICKNESS + BORDER_CUT_LEG;
    for (let t = -80; t <= 480; t += 20) {
        points.push([t, legSum - t]);
        points.push([legSum - t, t]);
        points.push([WORLD_SIZE - t, WORLD_SIZE - (legSum - t)]);
        points.push([t, WORLD_SIZE - (legSum - t)]);
    }

    let checked = 0;
    for (const [x, y] of points) {
        const out = resolveCircle(x, y, r, [], WORLD_SIZE);
        assert.ok(Number.isFinite(out.x) && Number.isFinite(out.y));
        assert.ok(out.x >= minB - 1e-9 && out.x <= maxB + 1e-9, `x=${out.x} вне [${minB},${maxB}] из (${x},${y})`);
        assert.ok(out.y >= minB - 1e-9 && out.y <= maxB + 1e-9, `y=${out.y} вне [${minB},${maxB}] из (${x},${y})`);
        for (const b of borders) {
            assert.ok(
                pointObbDistance(out.x, out.y, b) >= r - 1e-6,
                `круг касается/пересекает ${b.id} после resolve из (${x},${y})`
            );
            assert.equal(collidersOverlap(makeCircleShape('p', out.x, out.y, r), b, 0), false, `overlap ${b.id}`);
        }
        const again = resolveCircle(out.x, out.y, r, [], WORLD_SIZE);
        assert.ok(Math.hypot(again.x - out.x, again.y - out.y) < 1e-9, 'повторный resolveCircle идемпотентен (<1e-9)');

        // На точках вне farObjects результат не зависит от того, переданы ли border в shapes и переданы ли объекты.
        if (pointObbDistance(x, y, farObjects[0]) > 200 && pointObbDistance(x, y, farObjects[1]) > 200) {
            const withObj = resolveCircle(x, y, r, farObjects, WORLD_SIZE);
            const withAll = resolveCircle(x, y, r, withBorders, WORLD_SIZE);
            assert.ok(
                Math.hypot(withObj.x - out.x, withObj.y - out.y) < 1e-6,
                'shapes с объектами даёт тот же результат'
            );
            assert.ok(
                Math.hypot(withAll.x - out.x, withAll.y - out.y) < 1e-6,
                'shapes с объектами+border даёт тот же результат'
            );
        }
        checked++;
    }
    assert.ok(checked > 2000);

    // Нестандартный worldSize: кламп и срезы работают без общего изменяемого кэша.
    const small = resolveCircle(0, 0, r, [], 2000);
    assert.ok(small.x >= WALL_THICKNESS + r && small.y >= WALL_THICKNESS + r);
    const smallAgain = resolveCircle(small.x, small.y, r, [], 2000);
    assert.ok(Math.hypot(smallAgain.x - small.x, smallAgain.y - small.y) < 1e-9);
});

test('castRay / laserEndpoint / muzzleIgnoreIds: диагональный луч в угол бьёт в срез раньше базовой полосы, border нельзя игнорировать', () => {
    const mid = WORLD_SIZE / 2;
    const corners: Array<[number, number]> = [
        [0, 0],
        [WORLD_SIZE, 0],
        [WORLD_SIZE, WORLD_SIZE],
        [0, WORLD_SIZE]
    ];
    for (const [cx, cy] of corners) {
        const dx = cx - mid;
        const dy = cy - mid;
        const len = Math.hypot(dx, dy);
        const hit = castRay(mid, mid, dx / len, dy / len, len, [], 0);
        assert.ok(hit.hit !== null, 'луч в угол попадает в границу');
        assert.ok(hit.hit.id.startsWith('border-cut'), `ожидали border-cut-*, получили ${hit.hit.id}`);
        assert.ok(Math.abs(hit.hit.angle) > 1e-6, 'попадание именно в повёрнутый OBB');
        // До базовой полосы x=128 или y=128 луч обязан пройти дальше, чем точка попадания в срез.
        const distToBasePlane = Math.hypot(mid - WALL_THICKNESS, mid - WALL_THICKNESS);
        assert.ok(
            hit.dist < distToBasePlane - 100,
            `срез (${hit.dist}) должен быть раньше базовой полосы (${distToBasePlane})`
        );
        // Внутренняя грань top-left среза лежит на прямой x + y = WALL_THICKNESS + BORDER_CUT_LEG (и зеркально).
        const legSum = WALL_THICKNESS + BORDER_CUT_LEG;
        const innerCoord =
            cx < mid && cy < mid
                ? hit.x + hit.y
                : cx > mid && cy < mid
                  ? WORLD_SIZE - hit.x + hit.y
                  : cx > mid && cy > mid
                    ? WORLD_SIZE - hit.x + (WORLD_SIZE - hit.y)
                    : hit.x + (WORLD_SIZE - hit.y);
        assert.ok(
            Math.abs(innerCoord - legSum) < 1e-6,
            `луч остановился точно на внутренней грани среза: ${innerCoord}`
        );

        // Пуля (pad = BULLET_RADIUS) тоже останавливается срезом раньше базовой полосы.
        const bHit = castRay(mid, mid, dx / len, dy / len, len, [], BULLET_RADIUS);
        assert.ok(bHit.hit !== null && bHit.hit.id === hit.hit.id);
        assert.ok(Math.abs(bHit.dist - (hit.dist - BULLET_RADIUS)) < 1e-6);

        // Даже если id среза передан в ignoreIds, castRay не пропускает внешний контур.
        const ignored = castRay(mid, mid, dx / len, dy / len, len, [], 0, new Set([hit.hit.id]));
        assert.ok(ignored.hit !== null && ignored.hit.id === hit.hit.id, 'border не пропускается по ignoreIds');
        const end = laserEndpoint(mid, mid, Math.atan2(dy, dx), len, [], new Set([hit.hit.id]));
        assert.ok(Math.hypot(end.x - hit.x, end.y - hit.y) < 1e-6, 'laserEndpoint видит наклонный срез');
    }

    // muzzleIgnoreIds с повёрнутым OBB среза: считает пересечение дула по OBB (angle-aware), но лазер/пуля border не игнорируют.
    const borders = borderWallShapes();
    const cut0 = borders.find((s) => s.id === 'border-cut-0');
    assert.ok(cut0);
    const mInsideWall = { x: cut0.x, y: cut0.y };
    const idsNearCut = muzzleIgnoreIds(mInsideWall, borders);
    assert.ok(
        idsNearCut.has('border-cut-0'),
        'muzzleIgnoreIds распознаёт перекрытие дула с повёрнутым OBB через collidersOverlap'
    );
    const endThroughIgnoredBorder = laserEndpoint(
        mInsideWall.x,
        mInsideWall.y,
        (-3 * Math.PI) / 4,
        1000,
        borders,
        idsNearCut
    );
    assert.ok(Number.isFinite(endThroughIgnoredBorder.x) && Number.isFinite(endThroughIgnoredBorder.y));
    // Луч из игрового поля в сторону среза с id среза в ignoreIds всё равно останавливается на его внутренней грани.
    const hitOut = castRay(500, 500, -Math.SQRT1_2, -Math.SQRT1_2, 2000, [], 0, idsNearCut);
    assert.ok(hitOut.hit !== null && hitOut.hit.id === 'border-cut-0' && hitOut.dist > 100);
    assert.ok(Math.abs(hitOut.x + hitOut.y - (WALL_THICKNESS + BORDER_CUT_LEG)) < 1e-6);

    // muzzleIgnoreIds вне среза не включает его, и лазер доходит до точной грани среза.
    const mClean = { x: 500, y: 500 };
    const cleanIds = muzzleIgnoreIds(mClean, borders);
    assert.equal(cleanIds.has('border-cut-0'), false);
    const cleanLaser = laserEndpoint(mClean.x, mClean.y, (-3 * Math.PI) / 4, 2000, borders, cleanIds);
    assert.ok(Math.abs(cleanLaser.x + cleanLaser.y - (WALL_THICKNESS + BORDER_CUT_LEG)) < 1e-6);
});

test('Предиктор LocalHeroPredictor и сервер World не проваливаются в срезы при дэше и дают согласованную позицию у границы', () => {
    const world = makeCleanWorld(5, 42);
    const start = { x: 600, y: 600 };
    const player = world.addPlayer('edge-runner', { x: start.x, y: start.y });
    const pred = new LocalHeroPredictor(start, (-3 * Math.PI) / 4);
    pred.snapTo(start.x, start.y);

    const borders = borderWallShapes();
    const minB = WALL_THICKNESS + PLAYER_RADIUS;
    const maxB = WORLD_SIZE - WALL_THICKNESS - PLAYER_RADIUS;
    let maxDivergence = 0;

    for (let k = 1; k <= 360; k++) {
        let mx = -1;
        let my = -1;
        let aim = (-3 * Math.PI) / 4;
        // Дэши запускаем с запасом от границы кулдауна (1000 мс), чтобы тики старта совпадали на обеих моделях.
        const dash = k === 1 || k === 75 || k === 145;
        if (k > 60 && k <= 120) {
            mx = 1;
            my = -1;
            aim = -Math.PI / 4;
        } else if (k > 120 && k <= 200) {
            mx = -0.8;
            my = -0.6;
            aim = Math.atan2(my, mx);
        } else if (k > 200 && k <= 300) {
            mx = 0.6;
            my = 0.8;
            aim = Math.atan2(my, mx);
        } else if (k > 300) {
            mx = -0.8;
            my = 0.6;
            aim = Math.atan2(my, mx);
        }
        world.applyInput(player, { seq: k, moveX: mx, moveY: my, aimAngle: aim, running: true, trigger: false, dash });
        world.step(STEP_SECONDS, (k * 1000) / 60);
        pred.advance(STEP_SECONDS, { x: mx, y: my }, true, aim, [], WORLD_SIZE, true, dash);

        for (const [px, py, label] of [
            [player.body.position.x, player.body.position.y, 'server'],
            [pred.simPos.x, pred.simPos.y, 'predictor']
        ] as const) {
            assert.ok(
                px >= minB - 1e-6 && px <= maxB + 1e-6 && py >= minB - 1e-6 && py <= maxB + 1e-6,
                `${label} в клампе`
            );
            for (const b of borders) {
                assert.equal(
                    collidersOverlap(makeCircleShape('body', px, py, PLAYER_RADIUS - 0.5), b, 0),
                    false,
                    `${label} внутри ${b.id}`
                );
            }
        }
        const diff = Math.hypot(player.body.position.x - pred.simPos.x, player.body.position.y - pred.simPos.y);
        maxDivergence = Math.max(maxDivergence, diff);
    }
    assert.ok(
        maxDivergence < 15,
        `расхождение предиктора и сервера у среза не накапливается (max=${maxDivergence.toFixed(2)} px)`
    );

    // Предиктор даёт идентичную траекторию, передавай в colliders объекты или объекты+ borderWallShapes.
    const rng = mulberry32(4242);
    const steps: Array<{ mx: number; my: number; aim: number; dash: boolean }> = [];
    for (let i = 0; i < 150; i++) {
        const a = (-3 * Math.PI) / 4 + (rng() - 0.5) * 1.6;
        steps.push({ mx: Math.cos(a), my: Math.sin(a), aim: a, dash: i % 40 === 0 });
    }
    const runPred = (colliders: readonly ColliderShape[]): LocalHeroPredictor => {
        const p = new LocalHeroPredictor({ x: 450, y: 450 }, 0);
        p.snapTo(450, 450);
        for (const s of steps) {
            p.advance(1 / 60, { x: s.mx, y: s.my }, true, s.aim, colliders, WORLD_SIZE, true, s.dash);
        }
        return p;
    };
    const onlyObjects = runPred([]);
    const withBordersInColliders = runPred(borders);
    assert.ok(
        Math.hypot(
            onlyObjects.simPos.x - withBordersInColliders.simPos.x,
            onlyObjects.simPos.y - withBordersInColliders.simPos.y
        ) < 1e-9
    );
});
