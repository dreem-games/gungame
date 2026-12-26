import assert from 'node:assert/strict';
import test from 'node:test';

import { LocalHeroPredictor } from '../../../shared/predictor.ts';
import type { ObjectState, SelfState, SnapshotMessage } from '../../../shared/protocol.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

function selfAt(x: number, y: number, patch: Partial<SelfState> = {}): SelfState {
    return {
        id: 'p1',
        x,
        y,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead: false,
        teleportSeq: 0,
        stamina: 100,
        weaponId: 'rifle',
        ammo: 10,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2,
        ...patch
    };
}

function objAt(id: string, x: number, y: number): ObjectState {
    return { id, type: 'box', x, y, vx: 0, vy: 0, rotation: 0 };
}

type ControllerLike = {
    predictor: LocalHeroPredictor;
    applyServerState(self: SelfState, ageMs: number): void;
    applyPendingReconcile(): void;
};

test('LocalHeroController: живой герой плавно сходится к серверу, смерть и teleport — точный snap без offset', async () => {
    const mod = await loadSrcModule<typeof import('../../../src/player/LocalHeroController.ts')>(
        'src/player/LocalHeroController.ts'
    );
    const c = Object.create(mod.LocalHeroController.prototype) as ControllerLike;
    c.predictor = new LocalHeroPredictor();

    // Смоделируем состояние после шагов предиктора: simPos убежал от отрисованной позиции.
    c.predictor.snapTo(500, 500);
    c.predictor.simPos = { x: 520, y: 505 };
    c.predictor.renderOffset = { x: -20, y: -5 };

    c.applyServerState(selfAt(540, 510, { vx: 100 }), 30);
    c.applyPendingReconcile();
    const visualAfter = c.predictor.visual();
    assert.ok(visualAfter.x > 500 && visualAfter.x < 543, `visual x мягко движется к серверу: ${visualAfter.x}`);
    for (let i = 0; i < 40; i++) {
        c.predictor.advance(0.016, { x: 0, y: 0 }, false, 0, [], 6144, true);
        c.applyServerState(selfAt(540, 510), 16);
        c.applyPendingReconcile();
    }
    assert.ok(Math.hypot(c.predictor.visual().x - 540, c.predictor.visual().y - 510) < 5, 'visual сходится к серверу');
    assert.ok(Math.abs(c.predictor.renderOffset.x) < 1, 'renderOffset затухает, не застывая');

    // Смена teleportSeq: reconcile делает snap, дополнительный pull не сдвигает точку телепорта.
    c.applyServerState(selfAt(900, 900, { teleportSeq: 1 }), 16);
    c.applyPendingReconcile();
    assert.deepEqual(c.predictor.simPos, { x: 900, y: 900 });
    assert.deepEqual(c.predictor.visual(), { x: 900, y: 900 });

    // Смерть: advance() не вызывается (enabled=false), поэтому reconcile обязан убрать renderOffset сразу.
    c.predictor.renderOffset = { x: 37, y: -22 };
    c.applyServerState(selfAt(612, 488, { isDead: true, hp: 0 }), 16);
    c.applyPendingReconcile();
    assert.deepEqual(c.predictor.visual(), { x: 612, y: 488 });
    assert.deepEqual(c.predictor.renderOffset, { x: 0, y: 0 });
});

test('GameScene.handleSnapshot: colliders берутся из объединённой карты network.objects, а не из дельта-массива', async () => {
    const mod = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');
    const staticWall = objAt('wall-static', 1000, 1000);
    const newBox = objAt('box-new', 1200, 1000);
    // NetworkManager уже свёл дельту в network.objects (wall-static остался, msg.objects содержит только изменения).
    const mergedObjects = new Map<string, ObjectState>([
        [staticWall.id, staticWall],
        [newBox.id, newBox]
    ]);
    const self = selfAt(900, 900);
    const emitted: string[] = [];

    const scene = Object.create(mod.GameScene.prototype) as Record<string, unknown>;
    Object.assign(scene, {
        network: {
            objects: mergedObjects,
            self,
            playerId: 'p1',
            connectionState: 'connected',
            getSnapshotServerAgeMs: () => 10,
            getSnapshotAgeMs: () => 10,
            isReady: () => true
        },
        localHero: {
            snapTo() {},
            applyServerState() {},
            flashDamage() {},
            predictor: { visual: () => ({ x: 900, y: 900 }) }
        },
        inputManager: { syncWeaponId() {} },
        game: { events: { emit: (name: string) => emitted.push(name) } },
        flashManager: {},
        sound: { play: () => true, removeByKey: () => 0 },
        time: { now: 1000 },
        lastDamageSoundAtMs: Number.NEGATIVE_INFINITY,
        lastPlayerId: 'p1',
        lastAmmoKey: '',
        lastOverlay: { text: '', visible: false }
    });

    const deltaMsg: SnapshotMessage = {
        v: 3,
        type: 'snapshot',
        baseline: false,
        tick: 2,
        serverTimeMs: 1000,
        self,
        players: [],
        objects: [newBox],
        removedObjects: [],
        removedPlayers: [],
        events: []
    };
    (scene as unknown as { handleSnapshot(msg: SnapshotMessage): void }).handleSnapshot(deltaMsg);
    const colliders = (scene as { colliders: unknown[] }).colliders;
    assert.ok(emitted.length > 0, 'HUD события эмитятся без падения');
    assert.ok(
        colliders.some((c) => (c as { x: number; halfW?: number; w?: number }).x === staticWall.x),
        `неизменный статический коллайдер потерян: ${JSON.stringify(colliders)}`
    );
    assert.equal(colliders.length, 2);

    // Удаление из объединённой карты (removedObjects в NetworkManager) убирает коллайдер на следующем кадре.
    mergedObjects.delete(staticWall.id);
    (scene as unknown as { handleSnapshot(msg: SnapshotMessage): void }).handleSnapshot({
        ...deltaMsg,
        tick: 3,
        objects: []
    });
    assert.equal((scene as { colliders: unknown[] }).colliders.length, 1);
});

test('GameScene.computeAimTarget: аналитический угол без обратной связи итераций — луч из ствола проходит точно через цель', async () => {
    const mod = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');
    const { muzzlePosition } = await import('../../../shared/geometry.ts');
    let worldTarget = { x: 0, y: 0 };
    const scene = Object.assign(Object.create(mod.GameScene.prototype), {
        inputManager: { rightStick: { active: false, x: 0, y: 0 } },
        input: { activePointer: { x: 0, y: 0 } },
        cameras: { main: { getWorldPoint: () => worldTarget } }
    });
    const compute = (px: number, py: number, currentAngle: number): number =>
        (scene as unknown as { computeAimTarget(x: number, y: number, a: number): number }).computeAimTarget(
            px,
            py,
            currentAngle
        );

    const px = 2000;
    const py = 2000;
    for (const r of [175, 200, 340, 430, 900, 2000]) {
        for (const alpha of [0, 0.7, 1.96, 2.39, -1.2, 3.0]) {
            worldTarget = { x: px + Math.cos(alpha) * r, y: py + Math.sin(alpha) * r };
            const aim = compute(px, py, 0.5);
            const m = muzzlePosition(px, py, aim);
            const vx = worldTarget.x - m.x;
            const vy = worldTarget.y - m.y;
            const cos = Math.cos(aim);
            const sin = Math.sin(aim);
            assert.ok(Math.abs(vx * sin - vy * cos) < 1e-6, `cross≠0 при r=${r}, alpha=${alpha}`);
            assert.ok(vx * cos + vy * sin > 0, `цель позади ствола при r=${r}, alpha=${alpha}`);
            assert.equal(compute(px, py, aim + 2.5), aim, 'aimTarget не зависит от прошлого currentAngle (нет цикла)');
        }
    }

    scene.inputManager = { rightStick: { active: true, x: 1, y: 1 } };
    assert.ok(Math.abs(compute(px, py, 0) - Math.PI / 4) < 1e-9, 'стик геймпада приоритетнее мыши');
});
