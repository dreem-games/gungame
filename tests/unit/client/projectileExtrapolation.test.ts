import assert from 'node:assert/strict';
import { test } from 'node:test';

import type Phaser from 'phaser';

import { BARREL_RADIUS, BOX_HALF, BULLET_RADIUS, WALL_THICKNESS } from '../../../shared/constants.ts';
import { colliderFromState, makeBoxShape, segmentShapeT } from '../../../shared/geometry.ts';
import type { ColliderShape } from '../../../shared/geometry.ts';
import type { ObjectState } from '../../../shared/protocol.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const objectViewMod = await loadSrcModule<typeof import('../../../src/view/objectView.ts')>('src/view/objectView.ts');
const { projectileExtrapolationFrac, ObjectViewSync } = objectViewMod;

interface MockImage {
    texture: string;
    frame: { name: string; realWidth: number; realHeight: number };
    name: string;
    x: number;
    y: number;
    rotation: number;
    scaleX: number;
    scaleY: number;
    alpha: number;
    depth: number;
    visible: boolean;
    destroyCount: number;
    setPosition(x: number, y: number): MockImage;
    setRotation(r: number): MockImage;
    setScale(x: number, y?: number): MockImage;
    setDisplaySize(w: number, h: number): MockImage;
    setAlpha(a: number): MockImage;
    setDepth(d: number): MockImage;
    setName(n: string): MockImage;
    setFlip(x: boolean, y: boolean): MockImage;
    setData(k: string, v: unknown): MockImage;
    setTint(color: number): MockImage;
    destroy(): void;
}

function makeMockScene() {
    const scene = {
        textures: {
            exists: (key: string) => key === 'level1-objects'
        },
        add: {
            image(x: number, y: number, texture: string, frame?: string): MockImage {
                const img: MockImage = {
                    texture,
                    frame: { name: frame ?? '__BASE', realWidth: 128, realHeight: 128 },
                    name: '',
                    x,
                    y,
                    rotation: 0,
                    scaleX: 1,
                    scaleY: 1,
                    alpha: 1,
                    depth: 0,
                    visible: true,
                    destroyCount: 0,
                    setPosition(px, py) {
                        this.x = px;
                        this.y = py;
                        return this;
                    },
                    setRotation(r) {
                        this.rotation = r;
                        return this;
                    },
                    setScale(sx, sy = sx) {
                        this.scaleX = sx;
                        this.scaleY = sy;
                        return this;
                    },
                    setDisplaySize(w, h) {
                        this.scaleX = w / this.frame.realWidth;
                        this.scaleY = h / this.frame.realHeight;
                        return this;
                    },
                    setAlpha(a) {
                        this.alpha = a;
                        return this;
                    },
                    setDepth(d) {
                        this.depth = d;
                        return this;
                    },
                    setName(n) {
                        this.name = n;
                        return this;
                    },
                    setFlip() {
                        return this;
                    },
                    setData() {
                        return this;
                    },
                    setTint() {
                        return this;
                    },
                    destroy() {
                        this.destroyCount += 1;
                    }
                };
                return img;
            }
        }
    };
    return scene as unknown as Phaser.Scene;
}

function getView(sync: InstanceType<typeof ObjectViewSync>, id: string): MockImage {
    const view = sync.views.get(id);
    assert.ok(view !== undefined, `view ${id} существует`);
    return view as unknown as MockImage;
}

function mustCollider(o: Parameters<typeof colliderFromState>[0]): ColliderShape {
    const c = colliderFromState(o);
    assert.ok(c !== null, `collider ${o.id} построен`);
    return c;
}

function makeObject(id: string, type: ObjectState['type'], x: number, y: number, vx: number, vy: number): ObjectState {
    return { id, type, x, y, vx, vy, rotation: Math.atan2(vy, vx) };
}

// Distance from a point to the OBB surface (0 inside the box, BULLET_RADIUS at the expanded box boundary).
function obbClearance(s: ColliderShape, px: number, py: number): number {
    const c = Math.cos(s.angle);
    const sn = Math.sin(s.angle);
    const dx = px - s.x;
    const dy = py - s.y;
    const lx = dx * c + dy * sn;
    const ly = -dx * sn + dy * c;
    const qx = Math.max(-s.halfW, Math.min(s.halfW, lx));
    const qy = Math.max(-s.halfH, Math.min(s.halfH, ly));
    return Math.hypot(lx - qx, ly - qy);
}

test('projectileExtrapolationFrac: чистый луч и вырожденные входы дают 1', () => {
    const farAside = makeBoxShape('aside', 3072 + 45, 3072 + 32 + BULLET_RADIUS + 12, BOX_HALF, BOX_HALF);
    assert.equal(projectileExtrapolationFrac(3072, 3072, 2250, 0, 0.04, []), 1);
    assert.equal(projectileExtrapolationFrac(3072, 3072, 2250, 0, 0.04, [farAside]), 1);

    const onPath = makeBoxShape('on-path', 3072 + 40, 3072, BOX_HALF, BOX_HALF);
    assert.equal(projectileExtrapolationFrac(3072, 3072, 2250, 0, 0, [onPath]), 1);
    assert.equal(projectileExtrapolationFrac(3072, 3072, 2250, 0, -0.02, [onPath]), 1);
    assert.equal(projectileExtrapolationFrac(3072, 3072, 0, 0, 0.04, [onPath]), 1);
});

test('projectileExtrapolationFrac: ящик в зоне экстраполяции обрезает шаг ровно у грани с паддингом BULLET_RADIUS', () => {
    const crate = mustCollider({ id: 'box-t', type: 'box', x: 3072 + 105, y: 3072, rotation: 0 });
    assert.equal(crate.halfW, BOX_HALF);
    assert.equal(crate.halfH, BOX_HALF);
    const nearFace = crate.x - crate.halfW; // 3113
    const expectedStopX = nearFace - BULLET_RADIUS; // 3109
    const fullDist = 2250 * 0.04; // 90

    const frac = projectileExtrapolationFrac(3072, 3072, 2250, 0, 0.04, [crate]);
    assert.ok(Math.abs(frac - (expectedStopX - 3072) / fullDist) < 1e-6, `frac=${frac}`);

    const stopX = 3072 + 2250 * 0.04 * frac;
    assert.ok(stopX < nearFace, `stopX ${stopX} строго перед гранью ${nearFace}`);
    assert.ok(Math.abs(stopX - expectedStopX) < 0.5, `stopX=${stopX} близко к ${expectedStopX}`);
});

test('регрессия: быстрая пуля винтовки не перелетает ящик насквозь за 66 мс экстраполяции', () => {
    const startX = 3072;
    const crate = mustCollider({ id: 'box-through', type: 'box', x: startX + 110, y: 3072, rotation: 0 });
    const nearFace = crate.x - crate.halfW;
    const farFace = crate.x + crate.halfW;
    const unclampedEndX = startX + 4500 * 0.066; // 3369 is far beyond the far side of the crate
    assert.ok(unclampedEndX > farFace + 100, 'без зажима пуля перелетает ящик насквозь');

    const frac = projectileExtrapolationFrac(startX, 3072, 4500, 0, 0.066, [crate]);
    const expectedTravel = 110 - crate.halfW - BULLET_RADIUS; // 42 px until contact
    assert.ok(Math.abs(frac * (4500 * 0.066) - expectedTravel) < 1e-6);

    const sync = new ObjectViewSync(makeMockScene());
    sync.sync([makeObject('rifle-b', 'projectile', startX, 3072, 4500, 0)], 66, [crate]);
    const view = getView(sync, 'rifle-b');
    assert.ok(Math.abs(view.x - (startX + expectedTravel)) < 1e-6, `пуля у ближней грани: ${view.x}`);
    assert.ok(view.x < nearFace, `пуля не вошла в ящик (${view.x} < ${nearFace})`);
    assert.ok(view.x < farFace, `пуля не оказалась за ящиком (${view.x} < ${farFace})`);
    assert.equal(view.destroyCount, 0, 'пуля остаётся видимой у грани до removedObjects');
});

test('укрытие под точкой старта (t <= 1e-4) не замораживает пулю, следующее укрытие останавливает', () => {
    const startX = 3072;
    const boxAtStart = makeBoxShape('box-at-start', startX, 3072, 24, 24);
    const barrelAtStart = mustCollider({ id: 'barrel-at-start', type: 'barrel', x: startX, y: 3072, rotation: 0 });
    const aheadX = startX + 140;
    const aheadBarrel = mustCollider({ id: 'barrel-ahead', type: 'barrel', x: aheadX, y: 3072, rotation: 0 });
    assert.equal(barrelAtStart.kind, 'circle');
    assert.equal(aheadBarrel.r, BARREL_RADIUS);

    const extraSec = 0.04;
    const fullDist = 5000 * extraSec; // 200
    const expectedStopX = aheadX - BARREL_RADIUS - BULLET_RADIUS;
    const expectedFrac = (expectedStopX - startX) / fullDist;

    const frac = projectileExtrapolationFrac(startX, 3072, 5000, 0, extraSec, [boxAtStart, barrelAtStart, aheadBarrel]);
    assert.ok(frac > 0.05, `пуля не замирает под перекрытием старта: frac=${frac}`);
    assert.ok(Math.abs(frac - expectedFrac) < 1e-6, `frac=${frac} ≈ ${expectedFrac}`);

    const sync = new ObjectViewSync(makeMockScene());
    sync.sync([makeObject('b-start', 'projectile', startX, 3072, 5000, 0)], 40, [
        boxAtStart,
        barrelAtStart,
        aheadBarrel
    ]);
    const view = getView(sync, 'b-start');
    assert.ok(Math.abs(view.x - expectedStopX) < 1e-6, `остановка у второго укрытия: ${view.x} ≈ ${expectedStopX}`);
    assert.ok(view.x < aheadX - BARREL_RADIUS, 'пуля перед поверхностью второй бочки');
});

test('повёрнутый OBB bunker (0.5 рад) и диагональный выстрел под 35°: остановка ровно на раздутой грани', () => {
    const angle = (35 * Math.PI) / 180;
    const speed = 2000;
    const vx = Math.cos(angle) * speed;
    const vy = Math.sin(angle) * speed;
    const extraSec = 0.05;
    const bunker = mustCollider({
        id: 'bunker-diag',
        type: 'bunker',
        x: 3072 + Math.cos(angle) * 95,
        y: 3072 + Math.sin(angle) * 95,
        rotation: 0.5
    });

    const frac = projectileExtrapolationFrac(3072, 3072, vx, vy, extraSec, [bunker]);
    assert.ok(frac > 0 && frac < 1, `frac=${frac}`);

    const stopX = 3072 + vx * extraSec * frac;
    const stopY = 3072 + vy * extraSec * frac;
    const ex = 3072 + vx * extraSec;
    const ey = 3072 + vy * extraSec;

    assert.ok(
        Math.abs(obbClearance(bunker, stopX, stopY) - BULLET_RADIUS) < 1e-6,
        `зазор до OBB ровно BULLET_RADIUS: ${obbClearance(bunker, stopX, stopY)}`
    );
    assert.ok(obbClearance(bunker, ex, ey) < 1e-9, 'без зажима конец экстраполяции лежал внутри бункера');
    const hitBeforeStop = segmentShapeT(bunker, 3072, 3072, stopX, stopY, BULLET_RADIUS);
    assert.ok(hitBeforeStop === null || hitBeforeStop >= 1 - 1e-6, `путь до остановки чист: ${hitBeforeStop}`);
});

test('периметр (border): пуля упирается во внутреннюю грань стены даже при пустом shapes', () => {
    const frac = projectileExtrapolationFrac(160, 3072, -3000, 0, 0.03, []);
    const expectedStopX = WALL_THICKNESS + BULLET_RADIUS; // 132
    assert.ok(frac < 1, `frac=${frac} < 1`);
    assert.ok(Math.abs(frac - (160 - expectedStopX) / 90) < 1e-6, `frac=${frac}`);

    const stopX = 160 - 3000 * 0.03 * frac;
    assert.ok(stopX > WALL_THICKNESS, `stopX ${stopX} > ${WALL_THICKNESS}`);
    assert.ok(Math.abs(stopX - expectedStopX) < 1e-6);

    const sync = new ObjectViewSync(makeMockScene());
    sync.sync([makeObject('b-wall', 'projectile', 160, 3072, -3000, 0)], 30, []);
    assert.ok(Math.abs(getView(sync, 'b-wall').x - expectedStopX) < 1e-6);
});

test('ObjectViewSync.sync: живая пуля стоит у ящика до removedObjects, удаляется вместе с ним, 2 аргумента — прежнее поведение', () => {
    const crate = mustCollider({ id: 'crate-live', type: 'box', x: 3072 + 105, y: 3072, rotation: 0 });
    const crateNearFace = crate.x - crate.halfW; // 3113
    const contactX = crateNearFace - BULLET_RADIUS; // 3109
    const bullet = makeObject('b1', 'projectile', 3072, 3072, 2250, 0);

    const sync = new ObjectViewSync(makeMockScene());
    sync.sync([bullet], 60, [crate]);
    const view = getView(sync, 'b1');
    assert.ok(view.x < crateNearFace, `x=${view.x} перед гранью ${crateNearFace}`);
    assert.ok(Math.abs(view.x - contactX) < 1e-6, `x=${view.x} ≈ ${contactX}`);
    assert.notEqual(view.x, bullet.x + bullet.vx * 0.06);
    assert.equal(view.y, bullet.y);
    assert.equal(view.visible, true);
    assert.equal(view.destroyCount, 0, 'пуля не спрятана заранее — ждёт серверного удаления и звука impact');

    // The server sent removedObjects: NetworkManager removed the id from objects, and the bullet disappears with the sound.
    sync.sync([], 60, [crate]);
    assert.equal(view.destroyCount, 1);
    assert.equal(sync.views.size, 0);

    // Backward compatibility: a two-argument call (without colliders) extrapolates without clamping.
    sync.sync([bullet], 60);
    const freeView = getView(sync, 'b1');
    assert.equal(freeView.x, bullet.x + bullet.vx * 0.06);

    // PROJECTILE_EXTRAPOLATION_MAX_MS still limits extrapolation on a clear path.
    sync.sync([bullet], 500, []);
    assert.equal(freeView.x, bullet.x + bullet.vx * 0.066);

    // Non-projectile objects are not extrapolated even with colliders and a large extrapolationMs.
    const boxState = makeObject('box-self', 'box', 2800, 3072, 400, -200);
    sync.sync([boxState, bullet], 120, [crate]);
    const boxView = getView(sync, 'box-self');
    assert.equal(boxView.x, boxState.x);
    assert.equal(boxView.y, boxState.y);
});
