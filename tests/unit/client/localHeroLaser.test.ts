import assert from 'node:assert/strict';
import test from 'node:test';

import { makeBoxShape, muzzlePosition } from '../../../shared/geometry.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { LocalHeroController } = await loadSrcModule<typeof import('../../../src/player/LocalHeroController.ts')>(
    'src/player/LocalHeroController.ts'
);

interface LaserSegment {
    moveTo: { x: number; y: number } | null;
    lineTo: { x: number; y: number } | null;
    visible: boolean;
}

function makeController(px: number, py: number, angle: number) {
    const segments: LaserSegment[] = [];
    let current: LaserSegment | null = null;
    const graphics = {
        active: true,
        lineStyle() {
            return graphics;
        },
        beginPath() {
            current = { moveTo: null, lineTo: null, visible: false };
            segments.push(current);
            return graphics;
        },
        moveTo(x: number, y: number) {
            if (current) current.moveTo = { x, y };
            return graphics;
        },
        lineTo(x: number, y: number) {
            if (current) current.lineTo = { x, y };
            return graphics;
        },
        strokePath() {
            return graphics;
        },
        clear() {
            return graphics;
        },
        setVisible(v: boolean) {
            if (current) current.visible = v;
            return graphics;
        },
        setDepth() {
            return graphics;
        },
        destroy() {}
    };
    const sprite = {
        active: true,
        frame: { name: 'hero' },
        originX: 0.2,
        originY: 0.5,
        setFrame(name: string) {
            sprite.frame.name = name;
            return sprite;
        },
        setOrigin(x: number, y: number) {
            sprite.originX = x;
            sprite.originY = y;
            return sprite;
        },
        setPosition() {
            return sprite;
        },
        setRotation() {
            return sprite;
        },
        setTint() {
            return sprite;
        },
        clearTint() {
            return sprite;
        },
        setDepth() {
            return sprite;
        },
        setName() {
            return sprite;
        },
        destroy() {}
    };
    const scene = {
        add: { sprite: () => sprite, graphics: () => graphics },
        events: { once: () => {} },
        time: { delayedCall: () => ({ remove: () => {} }) }
    };
    const ctrl = new LocalHeroController(
        scene as unknown as ConstructorParameters<typeof LocalHeroController>[0],
        px,
        py
    );
    ctrl.snapTo(px, py);
    ctrl.predictor.renderAngle = angle;
    return { ctrl, segments };
}

test('LocalHeroController рисует лазер из дула поверх коробки под дулом до следующего укрытия', () => {
    // Дуло на 4 px внутри ближней грани коробки A (центр 2000,1000, размер 128), коробка B на луче в (2500,1000).
    const boxA = makeBoxShape('a', 2000, 1000, 64, 64, 0);
    const boxB = makeBoxShape('b', 2500, 1000, 64, 64, 0);
    const mTarget = { x: 1940, y: 1000 };
    const angle = 0;
    const m0 = muzzlePosition(0, 0, angle);
    const px = mTarget.x - m0.x;
    const py = mTarget.y - m0.y;

    const { ctrl, segments } = makeController(px, py, angle);
    ctrl.updateVisual(true, false, [boxA, boxB], true);

    const seg = segments.at(-1);
    assert.ok(seg, 'сегмент лазера отрисован');
    assert.equal(seg.visible, true);
    assert.ok(seg.moveTo !== null && seg.lineTo !== null);
    assert.ok(Math.abs(seg.moveTo.x - mTarget.x) < 1e-6 && Math.abs(seg.moveTo.y - mTarget.y) < 1e-6);
    // Лазер не гаснет (не длина 0) и проходит коробку A (её дальняя грань x = 2064), упираясь в коробку B (2436).
    assert.ok(Math.abs(seg.lineTo.x - (2500 - 64)) < 1e-6, `lineTo.x=${seg.lineTo.x}`);
    assert.ok(Math.abs(seg.lineTo.y - mTarget.y) < 1e-6);
    ctrl.destroy();
});

test('LocalHeroController: лазер перед коробкой не проходит её насквозь, а упирается в ближнюю грань', () => {
    const boxA = makeBoxShape('a', 2000, 1000, 64, 64, 0);
    // Дуло на 30 px перед ближней гранью ящика (x = 1936 - 30 = 1906).
    const mTarget = { x: 1906, y: 1000 };
    const angle = 0;
    const m0 = muzzlePosition(0, 0, angle);
    const { ctrl, segments } = makeController(mTarget.x - m0.x, mTarget.y - m0.y, angle);

    ctrl.updateVisual(true, false, [boxA], true);
    const seg = segments.at(-1);
    assert.ok(seg && seg.lineTo !== null);
    assert.ok(Math.abs(seg.lineTo.x - (2000 - 64)) < 1e-6, `lineTo.x=${seg.lineTo.x}`);
    ctrl.destroy();
});
