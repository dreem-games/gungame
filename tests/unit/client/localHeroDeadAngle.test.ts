import assert from 'node:assert/strict';
import test from 'node:test';

import Matter from 'matter-js';

import { makeCleanWorld, placePlayer } from '../server/worldTestUtils.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { LocalHeroController } = await loadSrcModule<typeof import('../../../src/player/LocalHeroController.ts')>(
    'src/player/LocalHeroController.ts'
);

const makeSpriteMock = (initialFrame: string) => {
    const s = {
        active: true,
        visible: true,
        scaleX: 1,
        scaleY: 1,
        x: 0,
        y: 0,
        rotation: 0,
        frame: { name: initialFrame },
        originX: 0.2,
        originY: 0.5,
        setFrame(name: string) {
            s.frame = { name };
            return s;
        },
        setOrigin(x: number, y: number) {
            s.originX = x;
            s.originY = y;
            return s;
        },
        setPosition(x: number, y: number) {
            s.x = x;
            s.y = y;
            return s;
        },
        setRotation(r: number) {
            s.rotation = r;
            return s;
        },
        setVisible(v: boolean) {
            s.visible = v;
            return s;
        },
        setTint: () => s,
        clearTint: () => s,
        setDepth: () => s,
        setName: () => s,
        destroy() {
            s.active = false;
        }
    };
    return s;
};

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
    const sprites: Array<ReturnType<typeof makeSpriteMock>> = [];
    const scene = {
        add: {
            sprite: (_x: number, _y: number, _key: string, frame: string) => {
                const s = makeSpriteMock(frame);
                sprites.push(s);
                return s;
            },
            graphics: () => graphics
        },
        textures: { exists: () => true },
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
        sprite: sprites[0],
        extraSprites: sprites.slice(1),
        isLaserVisible: () => laserVisible,
        destroy: () => ctrl.destroy()
    };
}

test('мёртвый свой герой держит серверный deadRotation и кадр hero_dead при вращении renderAngle', () => {
    const { ctrl, sprite, extraSprites, isLaserVisible, destroy } = makeController();
    try {
        ctrl.predictor.renderAngle = 1.35;
        ctrl.updateVisual(false, true, [], true, -0.72);
        assert.equal(sprite.rotation, -0.72);
        assert.equal(sprite.frame.name, 'hero_dead');
        assert.equal(isLaserVisible(), false);
        for (const part of extraSprites) assert.equal(part.visible, false, 'у трупа скрыты плечи и оружие рига');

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
    const { ctrl, sprite, extraSprites, isLaserVisible, destroy } = makeController();
    try {
        ctrl.predictor.renderAngle = 0.4;
        ctrl.updateVisual(false, true, [], true, 2.1);
        assert.equal(sprite.rotation, 2.1);

        ctrl.predictor.renderAngle = 1.1;
        ctrl.updateVisual(true, false, [], true, 2.1);
        assert.equal(sprite.rotation, 1.1);
        assert.equal(sprite.frame.name, 'hero');
        assert.equal(isLaserVisible(), true);
        for (const part of extraSprites) assert.equal(part.visible, true, 'после респавна слои плеч и оружия видимы');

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

test('128 D: при ходьбе назад обе пятки имеют неподвижную опору', () => {
    const { ctrl, destroy } = makeController();
    const opts = { skinVariant: 0, gait: 'back' as const, teleportSeq: 1, dtSec: 1 / 60 };
    try {
        ctrl.snapTo(2000, 2000);
        ctrl.predictor.renderAngle = Math.PI;
        const legs = [ctrl.legL, ctrl.legR];
        const streak = [0, 0];
        const best = [0, 0];
        for (let k = 0; k <= 120; k++) {
            const before = legs.map(({ x, y }) => ({ x, y }));
            ctrl.predictor.simPos.x = 2000 + 5 * k;
            ctrl.updateVisual(true, false, [], false, undefined, opts);
            assert.equal(ctrl.sprite.x, 2000 + 5 * k);
            legs.forEach((leg, i) => {
                const slip = Math.hypot(leg.x - before[i].x, leg.y - before[i].y);
                streak[i] = k > 0 && leg.visible && slip < 1e-7 ? streak[i] + 1 : 0;
                best[i] = Math.max(best[i], streak[i]);
            });
        }
        assert.ok(
            best.every((n) => n >= 3),
            `Нет четырёх кадров опоры: ${best.join('/')}`
        );
    } finally {
        destroy();
    }
});
