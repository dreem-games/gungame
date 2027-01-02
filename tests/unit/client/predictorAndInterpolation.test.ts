import assert from 'node:assert/strict';
import test from 'node:test';

import {
    DASH_COOLDOWN_MS,
    DASH_STAMINA_COST,
    INTERPOLATION_HISTORY_MS,
    MAX_INTERP_SAMPLES,
    PLAYER_RADIUS,
    WALL_THICKNESS,
    WORLD_SIZE
} from '../../../shared/constants.ts';
import { collidersOverlap, makeBoxShape, makeCircleShape } from '../../../shared/geometry.ts';
import { mulberry32 } from '../../../shared/rng.ts';
import type { RemoteInterpolator, RemoteSample } from '../../../src/core/interpolator.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const predictorModule =
    await loadSrcModule<typeof import('../../../src/player/predictor.ts')>('src/player/predictor.ts');
const interpolatorModule =
    await loadSrcModule<typeof import('../../../src/core/interpolator.ts')>('src/core/interpolator.ts');
const Predictor = predictorModule.LocalHeroPredictor;
const Interpolator = interpolatorModule.RemoteInterpolator;

function sampleWithPos(x: number, patch: Partial<RemoteSample> = {}): RemoteSample {
    return { x, y: 0, vx: 0, vy: 0, rotation: 0, hp: 100, isDead: false, teleportSeq: 0, ...patch };
}

test('LocalHeroPredictor: advance клампит dtRaw в [0, 0.05] — 0.5с двигает как 0.05с', () => {
    const a = new Predictor({ x: 1000, y: 1000 }, 0);
    const b = new Predictor({ x: 1000, y: 1000 }, 0);
    a.advance(0.5, { x: 1, y: 0 }, false, 0.4, [], WORLD_SIZE, true);
    b.advance(0.05, { x: 1, y: 0 }, false, 0.4, [], WORLD_SIZE, true);
    assert.ok(Math.abs(a.simPos.x - b.simPos.x) < 1e-9);
    assert.ok(Math.abs(a.simPos.y - b.simPos.y) < 1e-9);
    assert.ok(Math.abs(a.renderAngle - b.renderAngle) < 1e-9);
    assert.ok(a.simPos.x > 1000);

    const neg = new Predictor({ x: 1000, y: 1000 }, 0);
    neg.advance(-5, { x: 1, y: 0 }, true, 0, [], WORLD_SIZE, true);
    assert.equal(neg.simPos.x, 1000);
});

test('LocalHeroPredictor: enabled=false замораживает simPos, renderOffset и visual()', () => {
    const p = new Predictor({ x: 2000, y: 2000 }, 0);
    p.snapTo(2000, 2000);
    p.reconcile({ x: 2020, y: 2000, vx: 0, vy: 0, isDead: false, teleportSeq: 0 }, 0);
    p.advance(1 / 60, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true);
    const simBefore = { ...p.simPos };
    const offsetBefore = { ...p.renderOffset };
    const visualBefore = p.visual();
    assert.ok(visualBefore.x > 2000 && visualBefore.x < 2020);

    for (let i = 0; i < 120; i++) {
        p.advance(1 / 60, { x: 1, y: -1 }, true, 1.5, [], WORLD_SIZE, false, true);
        assert.deepEqual(p.simPos, simBefore);
        assert.deepEqual(p.renderOffset, offsetBefore);
        assert.deepEqual(p.visual(), visualBefore);
    }
});

test('LocalHeroPredictor: reconcile в плавной ветви (dist ≤ 150) не меняет visual(), двигает simPos на 35%, offset затухает', () => {
    const p = new Predictor({ x: 1000, y: 1000 }, 0);
    p.reconcile({ x: 1000, y: 1000, vx: 0, vy: 0, isDead: false, teleportSeq: 1 }, 0);

    const before = p.visual();
    p.reconcile({ x: 1040, y: 1000, vx: 0, vy: 0, isDead: false, teleportSeq: 1 }, 0);
    const after = p.visual();
    assert.ok(Math.abs(after.x - before.x) < 1e-9 && Math.abs(after.y - before.y) < 1e-9);
    assert.ok(Math.abs(p.simPos.x - 1014) < 1e-9, `simPos.x=${p.simPos.x}`); // 1000 + 40 * 0.35
    assert.ok(Math.abs(p.renderOffset.x - (before.x - p.simPos.x)) < 1e-9);

    const dt = 1 / 60;
    const offBefore = p.renderOffset.x;
    p.advance(dt, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true);
    assert.ok(Math.abs(p.renderOffset.x - offBefore * Math.exp(-dt / 0.08)) < 1e-12);

    // Exactly 150 is still the smooth branch (snap condition is strictly > 150).
    const edge = new Predictor({ x: 1000, y: 1000 }, 0);
    edge.reconcile({ x: 1000, y: 1000, vx: 0, vy: 0, isDead: false, teleportSeq: 0 }, 0);
    edge.reconcile({ x: 1150, y: 1000, vx: 0, vy: 0, isDead: false, teleportSeq: 0 }, 0);
    assert.ok(Math.abs(edge.simPos.x - 1052.5) < 1e-9);
});

test('LocalHeroPredictor: ошибка сходится после прекращения рассинхрона (экспоненциальное затухание к серверу)', () => {
    const target = { x: 500, y: 500, vx: 0, vy: 0, isDead: false, teleportSeq: 0 };

    // §9.2: after releasing input with an initial 20 px error, visual error is < 3px after 500 ms of simulation
    // both at 15 snapshots per second (every 4 frames) and at one snapshot per 33 ms (every 2 frames of 16.67 ms).
    for (const everyFrames of [4, 2]) {
        const p = new Predictor({ x: 520, y: 500 }, 0);
        p.snapTo(520, 500); // initial 20 px error from server position (500, 500) inside arena [158..5986]
        for (let frame = 1; frame <= 30; frame++) {
            p.advance(1 / 60, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true);
            if (frame % everyFrames === 0) p.reconcile(target, 16);
        }
        const v = p.visual();
        assert.ok(
            Math.hypot(v.x - 500, v.y - 500) < 3,
            `every=${everyFrames} visual err=${Math.hypot(v.x - 500, v.y - 500)}`
        );

        // After snapshots stop, renderOffset decays to zero with an 80 ms time constant (visual converges to simPos).
        for (let frame = 0; frame < 40; frame++) {
            p.advance(1 / 60, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true);
        }
        assert.ok(Math.hypot(p.renderOffset.x, p.renderOffset.y) < 0.01);
        assert.ok(Math.hypot(p.visual().x - p.simPos.x, p.visual().y - p.simPos.y) < 0.01);
    }
});

test('LocalHeroPredictor: snap при dist > 150 и при смене teleportSeq (даже при малой ошибке), без lerp через карту', () => {
    const p = new Predictor({ x: 1000, y: 1000 }, 0);
    p.reconcile({ x: 1000, y: 1000, vx: 0, vy: 0, isDead: false, teleportSeq: 0 }, 0);

    // Error of 151 px -> hard snap and renderOffset = 0.
    p.reconcile({ x: 1151, y: 1000, vx: 0, vy: 0, isDead: false, teleportSeq: 0 }, 0);
    assert.deepEqual(p.simPos, { x: 1151, y: 1000 });
    assert.deepEqual(p.renderOffset, { x: 0, y: 0 });

    // Small 5 px error, but teleportSeq changed -> immediate snap and turn to rotation.
    p.reconcile({ x: 1156, y: 1000, vx: 0, vy: 0, isDead: false, teleportSeq: 1, rotation: -1.2 }, 0);
    assert.deepEqual(p.simPos, { x: 1156, y: 1000 });
    assert.deepEqual(p.renderOffset, { x: 0, y: 0 });
    assert.ok(Math.abs(p.renderAngle - -1.2) < 1e-9);

    // Teleport across the map.
    p.reconcile({ x: 5000, y: 5500, vx: 0, vy: 0, isDead: false, teleportSeq: 2 }, 0);
    assert.deepEqual(p.simPos, { x: 5000, y: 5500 });
    assert.deepEqual(p.renderOffset, { x: 0, y: 0 });
});

test('LocalHeroPredictor: ageMs клампится в 0..100, мёртвый не экстраполируется по vx/vy', () => {
    const a = new Predictor({ x: 1000, y: 1000 }, 0);
    const b = new Predictor({ x: 1000, y: 1000 }, 0);
    const state = { x: 1020, y: 1000, vx: 100, vy: -50, isDead: false, teleportSeq: 0 };
    a.reconcile(state, 0); // init -> both at (1020, 1000)
    b.reconcile(state, 0);
    a.reconcile(state, 5000);
    b.reconcile(state, 100);
    assert.ok(Math.abs(a.simPos.x - b.simPos.x) < 1e-9 && Math.abs(a.simPos.y - b.simPos.y) < 1e-9);
    assert.ok(a.simPos.x > 1020); // vx * 0.1 = +10px extrapolation applied

    const negA = new Predictor({ x: 1020, y: 1000 }, 0);
    const negB = new Predictor({ x: 1020, y: 1000 }, 0);
    negA.reconcile(state, 0);
    negB.reconcile(state, 0);
    negA.reconcile(state, -500);
    negB.reconcile(state, 0);
    assert.ok(Math.abs(negA.simPos.x - negB.simPos.x) < 1e-9);

    const deadA = new Predictor({ x: 1000, y: 1000 }, 0);
    deadA.snapTo(1000, 1000);
    deadA.reconcile({ ...state, isDead: true, teleportSeq: 0 }, 100);
    assert.ok(Math.abs(deadA.simPos.x - (1000 + 20 * 0.35)) < 1e-9);
});

test('LocalHeroPredictor: advance возвращает dashStarted только при реальном старте дэша', () => {
    const p = new Predictor({ x: 3000, y: 3000 }, 0);
    assert.equal(
        p.advance(1 / 60, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, false, true),
        false,
        'enabled=false без дэша'
    );
    assert.equal(p.advance(1 / 60, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true, true), true, 'первый дэш стартует');
    assert.equal(
        p.advance(1 / 60, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true, true),
        false,
        'в кулдауне повторно не стартует'
    );
    const cooldownTicks = Math.ceil(DASH_COOLDOWN_MS / (1000 / 60)) + 2;
    for (let i = 0; i < cooldownTicks; i++) {
        assert.equal(p.advance(1 / 60, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true, false), false);
    }
    p.localStamina = DASH_STAMINA_COST - 1;
    assert.equal(
        p.advance(1 / 60, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true, true),
        false,
        'мало стамины — дэша нет'
    );
    p.localStamina = DASH_STAMINA_COST;
    assert.equal(
        p.advance(1 / 60, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true, true),
        true,
        'после кулдауна и с достаточной стаминой дэш снова стартует'
    );
});

test('LocalHeroPredictor: столкновения с box 128x128, бочкой r=64 и стенами арены не дают провалиться центру', () => {
    const rng = mulberry32(77);
    const box = makeBoxShape('box', 3000, 3000, 64, 64, 0);
    const barrel = makeCircleShape('barrel', 3300, 3000, 64);
    const colliders = [box, barrel];

    for (let i = 0; i < 200; i++) {
        const startX = i < 140 ? 2850 + rng() * 600 : 60 + rng() * 150;
        const startY = i < 140 ? 2850 + rng() * 600 : 60 + rng() * 150;
        const p = new Predictor({ x: startX, y: startY }, rng() * Math.PI);
        p.snapTo(startX, startY);
        for (let k = 0; k < 10; k++) {
            const moveAngle = rng() * 2 * Math.PI;
            p.advance(
                1 / 60,
                { x: Math.cos(moveAngle), y: Math.sin(moveAngle) },
                true,
                moveAngle,
                colliders,
                WORLD_SIZE,
                true
            );
        }
        assert.ok(Number.isFinite(p.simPos.x) && Number.isFinite(p.simPos.y));
        assert.equal(
            collidersOverlap(makeCircleShape('p', p.simPos.x, p.simPos.y, PLAYER_RADIUS - 0.5), box, 0),
            false
        );
        assert.equal(
            collidersOverlap(makeCircleShape('p', p.simPos.x, p.simPos.y, PLAYER_RADIUS - 0.5), barrel, 0),
            false
        );
        assert.ok(p.simPos.x >= WALL_THICKNESS + PLAYER_RADIUS - 1e-6);
        assert.ok(p.simPos.y >= WALL_THICKNESS + PLAYER_RADIUS - 1e-6);
        assert.ok(p.simPos.x <= WORLD_SIZE - WALL_THICKNESS - PLAYER_RADIUS + 1e-6);
        assert.ok(p.simPos.y <= WORLD_SIZE - WALL_THICKNESS - PLAYER_RADIUS + 1e-6);
    }
});

test('RemoteInterpolator: линейная интерполяция между t=1000 (x=0) и t=1033 (x=100) и для 200px шага', () => {
    const interp: RemoteInterpolator = new Interpolator();
    interp.push('p1', 1000, sampleWithPos(0));
    interp.push('p1', 1033, sampleWithPos(100));
    const mid = interp.sample('p1', 1016.5);
    assert.ok(mid !== null);
    assert.ok(Math.abs(mid.x - 50) <= 1, `mid.x=${mid.x}`);

    // No “>80px = teleport” threshold: a 200px dash between snapshots is interpolated.
    interp.push('p2', 1000, sampleWithPos(0));
    interp.push('p2', 1033, sampleWithPos(200));
    const mid2 = interp.sample('p2', 1016.5);
    assert.ok(mid2 !== null && Math.abs(mid2.x - 100) < 1e-9);
    assert.equal(interp.sample('missing', 1000), null);
});

test('RemoteInterpolator: порядок прихода пакетов и джиттер не влияют — интерполяция по serverTimeMs', () => {
    const interp = new Interpolator();
    // Samples arrive in order 200, 0, 10 with local pauses (not passed to push; only serverTimeMs is).
    interp.push('p', 200, sampleWithPos(200));
    interp.push('p', 0, sampleWithPos(0));
    interp.push('p', 10, sampleWithPos(10));
    assert.ok(Math.abs((interp.sample('p', 5)?.x ?? -1) - 5) < 1e-9);
    assert.ok(Math.abs((interp.sample('p', 105)?.x ?? -1) - 105) < 1e-9);
    assert.ok(Math.abs((interp.sample('p', 123.4)?.x ?? -1) - 123.4) < 1e-9);

    // Uniform 33.33 ms server steps produce uniform velocity despite arrival jitter (10, 60, 25 ms).
    const smooth = new Interpolator();
    smooth.push('j', 0, sampleWithPos(0));
    smooth.push('j', 33.33, sampleWithPos(33.33));
    smooth.push('j', 66.66, sampleWithPos(66.66));
    smooth.push('j', 99.99, sampleWithPos(99.99));
    const a = smooth.sample('j', 16.665)?.x ?? -1;
    const b = smooth.sample('j', 33.33)?.x ?? -1;
    const c = smooth.sample('j', 49.995)?.x ?? -1;
    assert.ok(Math.abs(a - 16.665) < 0.01 && Math.abs(b - 33.33) < 0.01 && Math.abs(c - 49.995) < 0.01);
    assert.ok(Math.abs(c - b - (b - a)) < 1e-9);

    // Replacing the trailing sample with the same serverTimeMs updates the last point.
    interp.push('p', 200, sampleWithPos(250));
    assert.equal(interp.sample('p', 200)?.x, 250);
    assert.ok(Math.abs((interp.sample('p', 100)?.x ?? 0) - (10 + 240 * (90 / 190))) < 1e-9);
});

test('RemoteInterpolator: угловая интерполяция между 3.0 и -3.0 идёт через π, а не через 0', () => {
    const interp = new Interpolator();
    interp.push('p', 1000, sampleWithPos(0, { rotation: 3.0 }));
    interp.push('p', 1100, sampleWithPos(0, { rotation: -3.0 }));
    const mid = interp.sample('p', 1050);
    assert.ok(mid !== null);
    assert.ok(Math.abs(Math.sin(mid.rotation)) < 1e-9, `sin=${Math.sin(mid.rotation)}`);
    assert.ok(Math.cos(mid.rotation) < -0.99, `cos=${Math.cos(mid.rotation)}`);
    assert.ok(
        Math.abs(interpolatorModule.shortestAngleLerp(3, -3, 1) - 3.0 - Math.atan2(Math.sin(-6), Math.cos(-6))) < 1e-9
    );
});

test('RemoteInterpolator: кламп раньше истории, экстраполяция вперёд по vx/vy (px/s) не дальше 50 мс', () => {
    const interp = new Interpolator();
    interp.push('p', 1000, sampleWithPos(10, { y: 20, vx: 1000, vy: -500 }));
    interp.push('p', 1100, sampleWithPos(110, { y: 220, vx: 200, vy: 400 }));

    const before = interp.sample('p', 100);
    assert.ok(before !== null && before.x === 10 && before.y === 20);

    const expectedX = 110 + (200 * 50) / 1000;
    const expectedY = 220 + (400 * 50) / 1000;
    for (const dt of [50, 500, 5000, 10_000]) {
        const s = interp.sample('p', 1100 + dt);
        assert.ok(s !== null);
        assert.ok(Math.abs(s.x - expectedX) < 1e-9, `dt=${dt} x=${s.x}`);
        assert.ok(Math.abs(s.y - expectedY) < 1e-9);
        assert.equal(s.vx, 200); // other fields come from the last sample
    }
});

test('RemoteInterpolator: смена teleportSeq очищает историю игрока и сразу отдаёт новую точку', () => {
    const interp = new Interpolator();
    interp.push('p', 1000, sampleWithPos(0, { teleportSeq: 0 }));
    interp.push('p', 1033, sampleWithPos(33, { teleportSeq: 0 }));
    interp.push('p', 1066, sampleWithPos(50_000, { teleportSeq: 1, y: -20_000 }));

    assert.deepEqual(interp.trackedIds(), ['p']);
    assert.equal(interp.size, 1);
    const atNew = interp.sample('p', 1066);
    assert.ok(atNew !== null && atNew.x === 50_000 && atNew.y === -20_000);
    // The midpoint between old and new positions is no longer interpolated: history was cleared.
    const beforeNew = interp.sample('p', 1050);
    assert.ok(beforeNew !== null && beforeNew.x === 50_000 && beforeNew.y === -20_000);
});

test('RemoteInterpolator: история ограничена ≤40 сэмплами и окном ≤1000 мс; prune/remove/clear чистят игроков', () => {
    const interp = new Interpolator();
    let lastT = 0;
    let lastX = 0;
    for (let i = 0; i < 200; i++) {
        const t = i * 50; // 50 ms step -> ~20 samples over 1000 ms (< 40, the window trims first)
        interp.push('p1', t, sampleWithPos(i, { teleportSeq: 0 }));
        lastT = t;
        lastX = i;
    }
    const internal = interp as unknown as { histories: Map<string, Array<{ t: number; value: RemoteSample }>> };
    const arr = internal.histories.get('p1');
    assert.ok(arr !== undefined);
    assert.ok(arr.length <= MAX_INTERP_SAMPLES && arr.length >= 2);
    assert.ok(lastT - arr[0].t <= INTERPOLATION_HISTORY_MS + 1e-6);
    assert.equal(interp.size, 1);
    assert.deepEqual(interp.trackedIds(), ['p1']);

    // A sample well before the window clamps to the oldest RETAINED sample, not a discarded one.
    const oldestKeptX = arr[0].value.x;
    const sampled = interp.sample('p1', lastT - 5000);
    assert.ok(sampled !== null && sampled.x === oldestKeptX);
    assert.notEqual(oldestKeptX, 0);
    assert.equal(lastX, 199);

    interp.push('p2', lastT, sampleWithPos(1));
    interp.push('p3', lastT, sampleWithPos(2));
    assert.equal(interp.size, 3);
    interp.prune(new Set(['p2', 'p3']));
    assert.equal(interp.size, 2);
    assert.deepEqual(interp.trackedIds(), ['p2', 'p3']);
    interp.remove('p2');
    assert.deepEqual(interp.trackedIds(), ['p3']);
    interp.remove('p2'); // repeated removal is safe
    interp.clear();
    assert.equal(interp.size, 0);
    assert.deepEqual(interp.trackedIds(), []);
});
