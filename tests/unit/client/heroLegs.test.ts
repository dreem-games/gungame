import assert from 'node:assert/strict';
import test from 'node:test';

import { PLAYER_RADIUS, WALL_THICKNESS, WORLD_SIZE } from '../../../shared/constants.ts';
import { makeBoxShape, resolveCircle } from '../../../shared/geometry.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { HeroLegs, createHeroLegs, legMoveVelocity } =
    await loadSrcModule<typeof import('../../../src/player/heroLegs.ts')>('src/player/heroLegs.ts');

type MockLegImg = {
    x: number;
    y: number;
    rotation: number;
    visible: boolean;
    originX: number;
    originY: number;
    depth: number;
    name: string;
    destroyCount: number;
    setPosition(x: number, y: number): MockLegImg;
    setRotation(r: number): MockLegImg;
    setVisible(v: boolean): MockLegImg;
    setOrigin(x: number, y: number): MockLegImg;
    setDepth(d: number): MockLegImg;
    setName(n: string): MockLegImg;
    destroy(): void;
};

function makeLegImg(): MockLegImg {
    const img: MockLegImg = {
        x: 0,
        y: 0,
        rotation: 0,
        visible: true,
        originX: 0,
        originY: 0,
        depth: 0,
        name: '',
        destroyCount: 0,
        setPosition(x, y) {
            img.x = x;
            img.y = y;
            return img;
        },
        setRotation(r) {
            img.rotation = r;
            return img;
        },
        setVisible(v) {
            img.visible = v;
            return img;
        },
        setOrigin(x, y) {
            img.originX = x;
            img.originY = y;
            return img;
        },
        setDepth(d) {
            img.depth = d;
            return img;
        },
        setName(n) {
            img.name = n;
            return img;
        },
        destroy() {
            img.destroyCount += 1;
        }
    };
    return img;
}

function makePair() {
    const a = makeLegImg();
    const b = makeLegImg();
    return { a, b, legs: new HeroLegs(a, b) };
}

const HIP_LOCAL_X = 40.05;
const HIP_LOCAL_Y = 5.91;

function expectedHip(bodyX: number, bodyY: number, aimAngle: number): { x: number; y: number } {
    const ca = Math.cos(aimAngle);
    const sa = Math.sin(aimAngle);
    return {
        x: bodyX + ca * HIP_LOCAL_X - sa * HIP_LOCAL_Y,
        y: bodyY + sa * HIP_LOCAL_X + ca * HIP_LOCAL_Y
    };
}

function midpoint(a: MockLegImg, b: MockLegImg) {
    return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function runFrames(
    legs: InstanceType<typeof HeroLegs>,
    n: number,
    params: {
        x?: number;
        y?: number;
        aim?: number;
        vx?: number;
        vy?: number;
        dead?: boolean;
        seq?: number;
        dt?: number;
    }
): void {
    const dt = params.dt ?? 1 / 60;
    for (let k = 0; k < n; k++) {
        legs.update(
            params.x ?? 1000,
            params.y ?? 2000,
            params.aim ?? 0,
            params.vx ?? 0,
            params.vy ?? 0,
            dt,
            params.dead ?? false,
            params.seq ?? 1
        );
    }
}

test('ноги идут по направлению движения (не прицела), в противофазе вокруг точки таза на корпусе', () => {
    const { a, b, legs } = makePair();
    // Прицел вправо (aim=0), движение вниз (vx=0, vy=300 -> moveAngle = +PI/2).
    runFrames(legs, 150, { aim: 0, vx: 0, vy: 300 });

    assert.ok(Math.abs(a.rotation - Math.PI / 2) < 1e-9, `угол левой ноги ${a.rotation} != PI/2`);
    assert.ok(Math.abs(b.rotation - Math.PI / 2) < 1e-9, `угол правой ноги ${b.rotation} != PI/2`);
    assert.equal(a.visible, true);
    assert.equal(b.visible, true);

    let maxForeAftSpread = 0;
    for (let k = 0; k < 40; k++) {
        legs.update(1000, 2000, 0, 0, 300, 1 / 60, false, 1);
        const hip = expectedHip(1000, 2000, 0);
        const mid = midpoint(a, b);
        assert.ok(Math.hypot(mid.x - hip.x, mid.y - hip.y) < 1e-9, 'середина пары ног всегда на точке таза корпуса');
        maxForeAftSpread = Math.max(maxForeAftSpread, Math.abs(a.y - b.y));
    }
    assert.ok(maxForeAftSpread > 18, `ноги ступают в противофазе вдоль хода (max spread ${maxForeAftSpread})`);
});

test('при покое и упоре в стену ноги плавно замирают в неподвижной стойке без марша на месте', () => {
    const { a, b, legs } = makePair();
    runFrames(legs, 60, { aim: 0.4, vx: 300, vy: 0 });
    runFrames(legs, 90, { aim: 0.4, vx: 0, vy: 0 });

    const snap = () => [a.x, a.y, a.rotation, b.x, b.y, b.rotation];
    const first = snap();
    for (let k = 0; k < 60; k++) {
        legs.update(1000, 2000, 0.4, 0, 0, 1 / 60, false, 1);
        assert.deepEqual(snap(), first, `кадр покоя ${k} изменил позу ног (марш на месте)`);
    }
    // dtSec = 0 (пауза) тоже не двигает ноги:
    legs.update(1000, 2000, 0.4, 300, 0, 0, false, 1);
    assert.deepEqual(snap(), first);
});

test('точка бёдер поворачивается за aimAngle корпуса, при смерти ноги скрыты, после возрождения видимы', () => {
    const { a, b, legs } = makePair();
    runFrames(legs, 10, { aim: 0, vx: 0, vy: 0 });
    const mid0 = midpoint(a, b);
    assert.ok(Math.abs(mid0.x - expectedHip(1000, 2000, 0).x) < 1e-9);

    runFrames(legs, 1, { aim: Math.PI, vx: 0, vy: 0 });
    const midPi = midpoint(a, b);
    assert.ok(Math.abs(midPi.x - expectedHip(1000, 2000, Math.PI).x) < 1e-9);
    assert.ok(
        Math.abs(midPi.x - mid0.x - -2 * HIP_LOCAL_X) < 1e-9,
        'бедра сместились на противоположную сторону за поворотом корпуса'
    );

    runFrames(legs, 5, { aim: Math.PI, vx: 200, vy: 0, dead: true });
    assert.equal(a.visible, false);
    assert.equal(b.visible, false);

    runFrames(legs, 1, { aim: 0.2, vx: 0, vy: 0, dead: false, seq: 2 });
    assert.equal(a.visible, true);
    assert.equal(b.visible, true);
    assert.ok(Number.isFinite(a.x) && Number.isFinite(b.y) && Number.isFinite(a.rotation));
});

test('смена teleportSeq сбрасывает шаг без перелёта ног через карту; сверхскорость и NaN безопасны', () => {
    const { a, b, legs } = makePair();
    for (let k = 0; k < 120 && Math.abs(a.x - b.x) <= 15; k++) {
        legs.update(1000, 1000, 0, 300, 0, 1 / 60, false, 1);
    }
    assert.ok(Math.abs(a.x - b.x) > 15, 'до телепорта ноги явно разнесены фазой шага');

    legs.update(5000, 6000, 0, 300, 0, 1 / 60, false, 2);
    const hip = expectedHip(5000, 6000, 0);
    const mid = midpoint(a, b);
    assert.ok(
        Math.hypot(mid.x - hip.x, mid.y - hip.y) < 1e-9,
        'после телепорта середина ног сразу на тазу нового тела'
    );
    assert.ok(Math.abs(a.x - b.x) < 3, 'прежняя фаза шага сброшена при телепорте с ненулевой скоростью');

    legs.update(5000, 6000, 0, 0, 0, 1 / 60, false, 2);
    assert.ok(Math.hypot(a.x - hip.x, a.y - hip.y) < 20);
    assert.ok(Math.hypot(b.x - hip.x, b.y - hip.y) < 20);

    legs.update(5000, 6000, 0, Number.NaN, 0, 1 / 60, false, 2);
    assert.ok(Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(a.rotation));

    runFrames(legs, 40, { vx: 5000, vy: 0 });
    const snap = () => [a.x, a.y, a.rotation, b.x, b.y, b.rotation];
    const beforeOverspeed = snap();
    runFrames(legs, 40, { vx: 0, vy: 5000 });
    assert.deepEqual(snap(), beforeOverspeed, 'скорость выше потолка игнорируется: ноги не шагают и не поворачиваются');
});

test('legMoveVelocity отдаёт желаемую скорость в свободе и фактическую — у периметра, срезов и объектов', () => {
    const wallX = WALL_THICKNESS + PLAYER_RADIUS;
    const dt = 1 / 60;
    const free = legMoveVelocity(1000, 2000, -300, 0, dt, []);
    assert.ok(
        Math.abs(free.vx - -300) < 1e-9 && Math.abs(free.vy) < 1e-9,
        'в свободном ходу скорость без шума равна vx, vy'
    );

    for (const vx of [-300, -540]) {
        const pressed = legMoveVelocity(wallX, 2000, vx, 0, dt, []);
        assert.ok(
            Math.abs(pressed.vx) < 1e-9 && pressed.vy === 0,
            `упор в полосу периметра при vx=${vx} обнуляет сдвиг`
        );
    }

    const slide = legMoveVelocity(wallX, 2000, -212.13, -212.13, dt, []);
    assert.ok(Math.abs(slide.vx) < 1e-9 && slide.vy < -200, 'вдоль стены остаётся только касательная составляющая');

    const cutEdge = resolveCircle(250, 250, PLAYER_RADIUS, [], WORLD_SIZE);
    assert.ok(
        cutEdge.x > wallX + 50 && cutEdge.y > wallX + 50,
        'точка лежит на скошенном срезе, а не на прямой полосе'
    );
    const cutPressed = legMoveVelocity(cutEdge.x, cutEdge.y, -300, -300, dt, []);
    assert.ok(Math.hypot(cutPressed.vx, cutPressed.vy) < 1e-6, 'упор в срез периметра не даёт ложного смещения');

    const bunker = makeBoxShape('bunker-test', 1000, 1000, 64, 64);
    const boxLeft = 1000 - 64 - PLAYER_RADIUS;
    const boxHit = legMoveVelocity(boxLeft, 1000, 300, 300, dt, [bunker]);
    assert.ok(
        Math.abs(boxHit.vx) < 1e-9 && Math.abs(boxHit.vy - 300) < 1e-6,
        'вдоль бункера скольжение сохраняется без нормали'
    );

    assert.deepEqual(legMoveVelocity(1000, 2000, 300, 0, 0, []), { vx: 0, vy: 0 });
    assert.deepEqual(legMoveVelocity(1000, 2000, Number.NaN, 0, dt, []), { vx: 0, vy: 0 });
});

test('свои ноги через legMoveVelocity не маршируют в периметр и смотрят вдоль стены при скольжении', () => {
    const wallX = WALL_THICKNESS + PLAYER_RADIUS;
    const dt = 1 / 60;
    const { a, b, legs } = makePair();

    runFrames(legs, 60, { x: wallX, y: 2000, vx: -300, vy: 0 });
    const snap = () => [a.x, a.y, a.rotation, b.x, b.y, b.rotation];
    let standing = snap();
    for (let k = 0; k < 120; k++) {
        const v = legMoveVelocity(wallX, 2000, -300, 0, dt, []);
        legs.update(wallX, 2000, 0, v.vx, v.vy, dt, false, 1);
        if (k >= 60) assert.deepEqual(snap(), standing, `упор в периметр: кадр ${k} изменил позу ног`);
        else standing = snap();
    }

    const legs2 = makePair();
    let y = 2000;
    for (let k = 0; k < 120; k++) {
        const v = legMoveVelocity(wallX, y, -212.13, -212.13, dt, []);
        y += v.vy * dt;
        legs2.legs.update(wallX, y, 0, v.vx, v.vy, dt, false, 1);
    }
    assert.ok(
        Math.abs(legs2.a.rotation - -Math.PI / 2) < 1e-9,
        `при скольжении вверх ноги смотрят на -PI/2, а не ${legs2.a.rotation}`
    );
});

test('createHeroLegs создаёт одну общую текстуру на рестарты, глубину 1.95 и идемпотентный destroy', () => {
    const createdKeys: string[] = [];
    const ctx = new Proxy(
        {},
        {
            get: () => () => {},
            set: () => true
        }
    ) as unknown as CanvasRenderingContext2D;
    const images: MockLegImg[] = [];
    const textureSet = new Set<string>();
    const sceneMock = {
        textures: {
            exists: (k: string) => textureSet.has(k),
            createCanvas: (k: string) => {
                textureSet.add(k);
                createdKeys.push(k);
                return { context: ctx, refresh() {} };
            }
        },
        add: {
            image: () => {
                const img = makeLegImg();
                images.push(img);
                return img;
            }
        }
    };
    const scene = sceneMock as unknown as Parameters<typeof createHeroLegs>[0];
    const pair1 = createHeroLegs(scene, 'localHeroLeg');
    const pair2 = createHeroLegs(scene, 'heroLeg');

    assert.deepEqual(createdKeys, ['hero-leg'], 'текстура ноги создаётся ровно один раз при повторных createHeroLegs');
    assert.equal(images.length, 4);
    assert.equal(images[0].name, 'localHeroLeg');
    assert.equal(images[2].name, 'heroLeg');
    for (const img of images) {
        assert.ok(Math.abs(img.depth - 1.95) < 1e-12, 'ноги лежат строго ниже торса (глубина 1.95 < 2)');
        assert.ok(img.originY === 0.5);
        assert.equal(img.visible, false, 'новые спрайты ног создаются скрытыми до первого update');
    }

    pair1.destroy();
    pair1.destroy();
    assert.equal(images[0].destroyCount, 1);
    assert.equal(images[1].destroyCount, 1);
    assert.equal(images[2].destroyCount, 0, 'destroy одной пары не трогает другую');
    pair1.update(0, 0, 0, 0, 0, 1 / 60, false, 1);
    assert.equal(images[0].visible, false, 'после destroy update не делает ноги видимыми');
    pair2.destroy();
    assert.equal(images[2].destroyCount, 1);
});
