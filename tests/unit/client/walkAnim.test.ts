import assert from 'node:assert/strict';
import test from 'node:test';

import { PLAYER_RADIUS, WALL_THICKNESS, WORLD_SIZE } from '../../../shared/constants.ts';
import { makeBoxShape, resolveCircle } from '../../../shared/geometry.ts';
import type { HeroGait } from '../../../src/player/walkAnim.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const walkMod = await loadSrcModule<typeof import('../../../src/player/walkAnim.ts')>('src/player/walkAnim.ts');
const { HeroWalkAnimator, classifyMoveGait, slideVelocity, WALK_CYCLE_PX } = walkMod;

type Step = { gait: HeroGait; phase: number; speedNorm: number };

function runTicks(
    anim: InstanceType<typeof HeroWalkAnimator>,
    count: number,
    opts: { aim?: number; vx: number; vy: number; dt?: number; seq?: number }
): Step[] {
    const out: Step[] = [];
    for (let i = 0; i < count; i++) {
        out.push(anim.update(opts.aim ?? 0, opts.vx, opts.vy, opts.dt ?? 1 / 60, false, opts.seq ?? 1));
    }
    return out;
}

test('classifyMoveGait: сектора вперёд/пятится/стрейф вверх/стрейф вниз и гистерезис', () => {
    assert.equal(classifyMoveGait(0, 'idle'), 'fwd');
    assert.equal(classifyMoveGait(Math.PI / 2, 'idle'), 'strafeUp');
    assert.equal(classifyMoveGait(-Math.PI / 2, 'idle'), 'strafeDown');
    assert.equal(classifyMoveGait(Math.PI, 'idle'), 'back');
    assert.equal(classifyMoveGait(0.95, 'fwd'), 'fwd');
    assert.equal(classifyMoveGait(0.95, 'idle'), 'strafeUp');
    assert.equal(classifyMoveGait(-0.95, 'fwd'), 'fwd');
    assert.equal(classifyMoveGait(-0.95, 'idle'), 'strafeDown');
    assert.equal(classifyMoveGait(2.25, 'back'), 'back');
    assert.equal(classifyMoveGait(2.25, 'idle'), 'strafeUp');
    assert.equal(classifyMoveGait(0.72, 'strafeUp'), 'strafeUp');
    assert.equal(classifyMoveGait(-0.72, 'strafeDown'), 'strafeDown');
});

test('при движении внутри одного гейта фаза и амплитуда плеч побитово не зависят от угла прицела мыши', () => {
    const a = new HeroWalkAnimator();
    const b = new HeroWalkAnimator();
    for (let k = 0; k < 120; k++) {
        const sa = a.update(0, 300, 0, 1 / 60, false, 1);
        const sb = b.update(0.4 + k * 0.004, 300, 0, 1 / 60, false, 1); // aim 0.4..0.88 within fwd (<1.0)
        assert.equal(sa.gait, 'fwd');
        assert.equal(sb.gait, 'fwd');
        assert.deepEqual(sa, sb, 'ни gait, ни phase, ни speedNorm шага не дёргаются от поворота мыши');
    }
});

test('вперёд, пятится, шаг вверх и шаг вниз при aim=0 дают 4 разных гейта и непрерывную фазу цикла', () => {
    const cases = [
        { vx: 300, vy: 0, gait: 'fwd' },
        { vx: -300, vy: 0, gait: 'back' },
        { vx: 0, vy: -300, gait: 'strafeUp' },
        { vx: 0, vy: 300, gait: 'strafeDown' }
    ] as const;
    const TAU = Math.PI * 2;

    for (const c of cases) {
        const anim = new HeroWalkAnimator();
        const steps = runTicks(anim, 120, { aim: 0, vx: c.vx, vy: c.vy });
        assert.ok(
            steps.every((s) => s.gait === c.gait),
            `ожидался гейт ${c.gait}`
        );
        assert.ok(steps.every((s) => s.speedNorm > 0.99 && s.speedNorm <= 1));
        for (let k = 1; k < steps.length; k++) {
            const d = (steps[k].phase - steps[k - 1].phase + TAU) % TAU;
            assert.ok(
                d > 0 && d < 0.5,
                `фаза цикла идёт плавно вперёд без скачков: ${steps[k - 1].phase} -> ${steps[k].phase}`
            );
        }
        assert.ok(
            steps.some((s) => s.phase > 0) && steps.some((s) => s.phase < TAU * 0.5),
            'цикл проходит разные фазы'
        );
    }
});

test('покой, упор в периметр и стрейф вдоль стены; пауза замораживает фазу; смерть/телепорт/overspeed сбрасывают ход', () => {
    const anim = new HeroWalkAnimator();
    const moving = runTicks(anim, 25, { vx: 300, vy: 0 });
    const last = moving[moving.length - 1];
    assert.deepEqual(anim.update(1.2, 300, 0, 0, false, 1), last, 'dtSec=0 замораживает позу');
    assert.deepEqual(anim.update(2.4, 300, 0, Number.NaN, false, 1), last, 'dtSec=NaN замораживает позу');

    const dead = anim.update(0, 300, 0, 1 / 60, true, 1);
    assert.deepEqual(dead, { gait: 'idle', phase: 0, speedNorm: 0 });

    const wallX = WALL_THICKNESS + PLAYER_RADIUS;
    const pressed = slideVelocity(wallX, 2000, -300, 0, 1 / 60, []);
    assert.ok(Math.abs(pressed.vx) < 1e-9 && pressed.vy === 0);
    const afterWall = anim.update(0, pressed.vx, pressed.vy, 1 / 60, false, 1);
    assert.deepEqual(afterWall, { gait: 'idle', phase: 0, speedNorm: 0 }, 'упор в стену из покоя даёт строгий idle');

    // Sliding along the perimeter: shoulders move up (movement along -Y).
    const vy = -212.13;
    for (let k = 0; k < 60; k++) {
        const v = slideVelocity(wallX, 2000 - k * 3.5, -212.13, vy, 1 / 60, []);
        assert.ok(v.vy < -200);
        const step = anim.update(0, v.vx, v.vy, 1 / 60, false, 1);
        if (k === 59) assert.equal(step.gait, 'strafeUp');
    }

    assert.deepEqual(
        anim.update(0, 5000, 0, 1 / 60, false, 1),
        { gait: 'idle', phase: 0, speedNorm: 0 },
        'overspeed игнорируется'
    );
    assert.deepEqual(
        anim.update(0, Number.NaN, 0, 1 / 60, false, 1),
        { gait: 'idle', phase: 0, speedNorm: 0 },
        'NaN скорости игнорируется'
    );

    runTicks(anim, 30, { vx: 300, vy: 0, seq: 2 });
    const tele = anim.update(0, 300, 0, 1 / 60, false, 3);
    const expectedFirstStepPhase = ((300 * (1 / 60)) / WALK_CYCLE_PX.fwd) * Math.PI * 2;
    assert.equal(tele.gait, 'fwd');
    assert.ok(
        Math.abs(tele.phase - expectedFirstStepPhase) < 1e-12,
        'смена teleportSeq сбрасывает фазу в начало цикла'
    );
});

test('slideVelocity: свободный ход, упор в периметр, срез, скольжение вдоль бункера и защита dtSec', () => {
    const wallX = WALL_THICKNESS + PLAYER_RADIUS;
    const dt = 1 / 60;
    const free = slideVelocity(1000, 2000, -300, 0, dt, []);
    assert.ok(Math.abs(free.vx - -300) < 1e-9 && Math.abs(free.vy) < 1e-9);
    for (const vx of [-300, -540]) {
        const p = slideVelocity(wallX, 2000, vx, 0, dt, []);
        assert.ok(Math.abs(p.vx) < 1e-9 && p.vy === 0);
    }
    const cutEdge = resolveCircle(250, 250, PLAYER_RADIUS, [], WORLD_SIZE);
    const cutPressed = slideVelocity(cutEdge.x, cutEdge.y, -300, -300, dt, []);
    assert.ok(Math.hypot(cutPressed.vx, cutPressed.vy) < 1e-6);
    const bunker = makeBoxShape('bunker-test', 1000, 1000, 64, 64);
    const boxHit = slideVelocity(1000 - 64 - PLAYER_RADIUS, 1000, 300, 300, dt, [bunker]);
    assert.ok(Math.abs(boxHit.vx) < 1e-9 && Math.abs(boxHit.vy - 300) < 1e-6);
    assert.deepEqual(slideVelocity(1000, 2000, 300, 0, 0, []), { vx: 0, vy: 0 });
});
