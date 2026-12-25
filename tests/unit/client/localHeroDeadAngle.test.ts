import assert from 'node:assert/strict';
import test from 'node:test';

import Matter from 'matter-js';

import { makeCleanWorld, placePlayer } from '../server/worldTestUtils.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { LocalHeroController } = await loadSrcModule<typeof import('../../../src/player/LocalHeroController.ts')>(
    'src/player/LocalHeroController.ts'
);

function makeController() {
    let laserVisible = false;
    const graphics = {
        active: true,
        lineStyle: () => graphics,
        beginPath: () => graphics,
        moveTo: () => graphics,
        lineTo: () => graphics,
        strokePath: () => graphics,
        clear: () => graphics,
        setVisible(v: boolean) {
            laserVisible = v;
            return graphics;
        },
        setDepth: () => graphics,
        destroy() {}
    };
    const sprite = {
        active: true,
        x: 0,
        y: 0,
        rotation: 0,
        frame: { name: 'hero' },
        originX: 0.2,
        originY: 0.5,
        setFrame(name: string) {
            sprite.frame = { name };
            return sprite;
        },
        setOrigin(x: number, y: number) {
            sprite.originX = x;
            sprite.originY = y;
            return sprite;
        },
        setPosition(x: number, y: number) {
            sprite.x = x;
            sprite.y = y;
            return sprite;
        },
        setRotation(r: number) {
            sprite.rotation = r;
            return sprite;
        },
        setTint: () => sprite,
        clearTint: () => sprite,
        setDepth: () => sprite,
        setName: () => sprite,
        destroy() {
            sprite.active = false;
        }
    };
    const scene = {
        add: { sprite: () => sprite, graphics: () => graphics },
        events: { once: () => {}, off: () => {} },
        time: { delayedCall: () => ({ remove: () => {} }) }
    };
    const ctrl = new LocalHeroController(
        scene as unknown as ConstructorParameters<typeof LocalHeroController>[0],
        1000,
        1000
    );
    return {
        ctrl,
        sprite,
        isLaserVisible: () => laserVisible,
        destroy: () => ctrl.destroy()
    };
}

test('мёртвый свой герой держит серверный deadRotation и кадр hero_dead при вращении renderAngle', () => {
    const { ctrl, sprite, isLaserVisible, destroy } = makeController();
    try {
        ctrl.predictor.renderAngle = 1.35;
        ctrl.updateVisual(false, true, [], true, -0.72);
        assert.equal(sprite.rotation, -0.72);
        assert.equal(sprite.frame.name, 'hero_dead');
        assert.equal(isLaserVisible(), false);

        ctrl.predictor.renderAngle = -2.4;
        ctrl.updateVisual(true, true, [], true, -0.72);
        assert.equal(sprite.rotation, -0.72, 'смена renderAngle не вращает труп');
        assert.equal(sprite.frame.name, 'hero_dead');
        assert.equal(isLaserVisible(), false, 'лазер мёртвого скрыт даже при enabled=true');
    } finally {
        destroy();
    }
});

test('после возрождения угол снова берётся из predictor.renderAngle, а нечисловой deadRotation безопасен', () => {
    const { ctrl, sprite, isLaserVisible, destroy } = makeController();
    try {
        ctrl.predictor.renderAngle = 0.4;
        ctrl.updateVisual(false, true, [], true, 2.1);
        assert.equal(sprite.rotation, 2.1);

        ctrl.predictor.renderAngle = 1.1;
        ctrl.updateVisual(true, false, [], true, 2.1);
        assert.equal(sprite.rotation, 1.1);
        assert.equal(sprite.frame.name, 'hero');
        assert.equal(isLaserVisible(), true);

        ctrl.updateVisual(false, true, [], true, Number.NaN);
        assert.ok(Number.isFinite(sprite.rotation));
        assert.equal(sprite.rotation, 1.1);

        ctrl.updateVisual(false, true, [], false);
        assert.equal(sprite.rotation, 1.1);
    } finally {
        destroy();
    }
});

test('сервер buildSelfState мёртвого отдаёт неизменный corpseRotation при смене aimAngle и тиках step', () => {
    const world = makeCleanWorld(7, 42);
    const p = placePlayer(world, 'p-corpse', 1000, 1000);
    Matter.Body.setAngle(p.body, 0.85);
    world.killPlayer(p, 1000);
    assert.equal(p.isDead, true);

    for (let k = 1; k <= 20; k++) {
        p.input.aimAngle = k * 0.37;
        const nowMs = 1000 + k * (1000 / 60);
        world.step(1000 / 60, nowMs);
        const self = world.buildSelfState(p, nowMs);
        assert.equal(self.isDead, true);
        assert.equal(self.rotation, 0.85, `rotation мёртвого изменился на тике ${k}: ${self.rotation}`);
    }
});
