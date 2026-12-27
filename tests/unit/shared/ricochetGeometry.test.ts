import assert from 'node:assert/strict';
import test from 'node:test';

import {
    borderWallShapes,
    makeBoxShape,
    makeCircleShape,
    segmentBoxHitWithNormal,
    segmentBoxT,
    segmentShapeT
} from '../../../shared/geometry.ts';
import type { ColliderShape } from '../../../shared/geometry.ts';

function dot(ax: number, ay: number, bx: number, by: number): number {
    return ax * bx + ay * by;
}

test('segmentBoxHitWithNormal: ось-выровненный бокс — 4 грани, внешняя нормаль, t совпадает с segmentBoxT, d·n < 0', () => {
    const shape = makeBoxShape('box-a', 100, 200, 50, 30, 0);
    const rays = [
        { x0: 0, y0: 200, x1: 200, y1: 200, nx: -1, ny: 0 },
        { x0: 200, y0: 200, x1: 0, y1: 200, nx: 1, ny: 0 },
        { x0: 100, y0: 100, x1: 100, y1: 300, nx: 0, ny: -1 },
        { x0: 100, y0: 300, x1: 100, y1: 100, nx: 0, ny: 1 }
    ];
    for (const pad of [0, 4]) {
        for (const r of rays) {
            const hit = segmentBoxHitWithNormal(shape, r.x0, r.y0, r.x1, r.y1, pad);
            assert.ok(hit !== null, `луч (${r.x0},${r.y0})→(${r.x1},${r.y1}) пересекает бокс (pad=${pad})`);
            const expectedT = segmentBoxT(r.x0, r.y0, r.x1, r.y1, shape.x, shape.y, shape.halfW, shape.halfH, pad, 0);
            assert.ok(expectedT !== null);
            assert.ok(Math.abs(hit.t - expectedT) < 1e-9, `t=${hit.t} совпадает с segmentBoxT=${expectedT}`);
            assert.ok(Math.abs(Math.hypot(hit.nx, hit.ny) - 1) < 1e-12, 'нормаль единичная');
            assert.ok(
                Math.abs(hit.nx - r.nx) < 1e-12 && Math.abs(hit.ny - r.ny) < 1e-12,
                'верная внешняя нормаль грани'
            );
            const dx = r.x1 - r.x0;
            const dy = r.y1 - r.y0;
            const len = Math.hypot(dx, dy);
            assert.ok(dot(dx / len, dy / len, hit.nx, hit.ny) < 0, 'для внешнего входа d·n < 0');
        }
    }

    assert.equal(segmentBoxHitWithNormal(shape, 0, 0, 200, 0), null, 'мимо бокса — null');
    assert.equal(
        segmentBoxHitWithNormal(makeCircleShape('c', 0, 0, 10), -50, 0, 50, 0),
        null,
        'для circle-формы возвращается null (рикошет только по OBB)'
    );
});

test('segmentBoxHitWithNormal: повёрнутые OBB (0.3, π/4 и border-cut) — нормаль на +angle и зеркальный луч той же длины', () => {
    const boxes: Array<{ shape: ColliderShape; ln: { x: number; y: number } }> = [];
    for (const angle of [0.3, Math.PI / 4]) {
        const shape = makeBoxShape(`rot-${angle}`, 1000, 1200, 80, 50, angle);
        for (const ln of [
            { x: -1, y: 0 },
            { x: 1, y: 0 },
            { x: 0, y: -1 },
            { x: 0, y: 1 }
        ]) {
            boxes.push({ shape, ln });
        }
    }
    for (const cut of borderWallShapes().filter((s) => s.id.startsWith('border-cut-'))) {
        boxes.push({ shape: cut, ln: { x: 0, y: -1 } });
    }

    for (const { shape, ln } of boxes) {
        const angle = shape.angle;
        const c = Math.cos(angle);
        const s = Math.sin(angle);
        const nxExp = ln.x * c - ln.y * s;
        const nyExp = ln.x * s + ln.y * c;
        const faceHalf = Math.abs(ln.x) > 0 ? shape.halfW : shape.halfH;
        const fx = shape.x + nxExp * faceHalf;
        const fy = shape.y + nyExp * faceHalf;
        const tx = -nyExp;
        const ty = nxExp;
        const x0 = fx + nxExp * 150 + tx * 11;
        const y0 = fy + nyExp * 150 + ty * 11;
        const x1 = fx - nxExp * 80 - tx * 7;
        const y1 = fy - nyExp * 80 - ty * 7;

        const hit = segmentBoxHitWithNormal(shape, x0, y0, x1, y1, 0);
        assert.ok(hit !== null, `пересечение с ${shape.id} найдено`);
        const tShape = segmentShapeT(shape, x0, y0, x1, y1, 0);
        const tBox = segmentBoxT(x0, y0, x1, y1, shape.x, shape.y, shape.halfW, shape.halfH, 0, angle);
        assert.ok(tShape !== null && tBox !== null);
        assert.ok(Math.abs(hit.t - tBox) < 1e-9, `${shape.id}: t совпадает с segmentBoxT (< 1e-9)`);
        assert.ok(Math.abs(hit.t - tShape) < 1e-6, `${shape.id}: t совпадает с segmentShapeT (< 1e-6)`);
        assert.ok(
            Math.abs(hit.nx - nxExp) < 1e-9 && Math.abs(hit.ny - nyExp) < 1e-9,
            'мировая нормаль повёрнута на +angle'
        );
        assert.ok(Math.abs(Math.hypot(hit.nx, hit.ny) - 1) < 1e-12, 'нормаль единичная');

        const segLen = Math.hypot(x1 - x0, y1 - y0);
        const dx = (x1 - x0) / segLen;
        const dy = (y1 - y0) / segLen;
        const dn = dot(dx, dy, hit.nx, hit.ny);
        assert.ok(dn < 0, 'луч входит снаружи: d·n < 0');
        const rx = dx - 2 * dn * hit.nx;
        const ry = dy - 2 * dn * hit.ny;
        const rLen = Math.hypot(rx, ry);
        assert.ok(Math.abs(rLen - 1) < 1e-12, 'длина отражённого луча равна длине исходного');
        assert.ok(Math.abs(dot(rx, ry, tx, ty) - dot(dx, dy, tx, ty)) < 1e-12, 'касательная компонента сохранена');
        assert.ok(Math.abs(dot(rx, ry, hit.nx, hit.ny) + dn) < 1e-12, 'нормальная компонента отражена');
    }
});

test('segmentBoxHitWithNormal: старт внутри раздутого на pad бокса даёт t <= 1e-6 (контракт без отскока)', () => {
    const shape = makeBoxShape('padded', 0, 0, 50, 30, 0);
    const pad = 10;
    const cases = [
        { x0: 52, y0: 0, x1: 120, y1: 0 },
        { x0: 10, y0: 5, x1: 100, y1: 40 }
    ];
    for (const c of cases) {
        const hit = segmentBoxHitWithNormal(shape, c.x0, c.y0, c.x1, c.y1, pad);
        assert.ok(hit !== null);
        const expectedT = segmentBoxT(c.x0, c.y0, c.x1, c.y1, 0, 0, 50, 30, pad, 0);
        assert.ok(expectedT !== null);
        assert.ok(hit.t <= 1e-6, `старт внутри pad-бокса: t=${hit.t} <= 1e-6`);
        assert.ok(Math.abs(hit.t - expectedT) < 1e-9, 't равен segmentBoxT');
    }

    const rot = makeBoxShape('padded-rot', 100, 100, 50, 30, 0.3);
    const rotHit = segmentBoxHitWithNormal(rot, 108, 101, 140, 110, 10);
    assert.ok(rotHit !== null && rotHit.t <= 1e-6, 'повёрнутый бокс: старт в pad-зоне даёт t <= 1e-6');
});
