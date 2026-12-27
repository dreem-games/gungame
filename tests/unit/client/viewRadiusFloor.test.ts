import assert from 'node:assert/strict';
import test from 'node:test';

import { RecipientDelta } from '../../../server/delta.ts';
import type { World } from '../../../server/World.ts';
import { DEFAULT_VIEW_RADIUS, STEP_MS } from '../../../shared/constants.ts';
import type { SelfState } from '../../../shared/protocol.ts';
import { computeRequiredViewRadius } from '../../../shared/viewRadius.ts';
import { computeExplosionFeedback } from '../../../src/view/effects.ts';
import { makeCleanWorld, placePlayer } from '../server/worldTestUtils.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { GameScene } = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');

const noop = (): void => {};

function runViewRadiusCase(
    worldView: { x: number; y: number; width: number; height: number },
    selfPos: { x: number; y: number }
) {
    const w: World = makeCleanWorld(88);
    const p = placePlayer(w, 'p1', selfPos.x, selfPos.y);
    const sent: Array<{ viewRadius?: number; trigger: boolean }> = [];
    const scene = new GameScene();
    const inputManagerStub = {
        trigger: false,
        moveX: 0,
        moveY: 0,
        running: false,
        grenadeHeld: false,
        update: noop,
        updateTrigger: noop,
        consumeDash: () => false,
        consumeReload: () => false,
        consumeInteract: () => false,
        consumeConfirm: () => false,
        consumeGrenadeStart: () => false,
        consumeGrenadeEnd: () => false,
        hasDirectWeaponSlot: () => false,
        consumeWeaponDelta: () => null,
        getSelectedSlot: () => 0,
        destroy: noop
    };
    const network = {
        self: w.buildSelfState(p) as SelfState,
        isReady: () => true,
        objects: new Map(),
        sendInput: (payload: { viewRadius?: number; trigger: boolean }) => {
            sent.push(payload);
            return true;
        },
        getVisibleObjects: () => [],
        getSnapshotAgeMs: () => 0
    };
    Object.assign(scene as unknown as Record<string, unknown>, {
        network,
        inputManager: inputManagerStub,
        cameras: { main: { worldView } },
        localHero: {
            sprite: { ...selfPos },
            predictor: { renderAngle: 0, visual: () => selfPos, simPos: { ...selfPos }, advance: () => false },
            applyPendingReconcile: noop,
            updateVisual: noop
        },
        objectViewSync: { sync: noop },
        computeAimTarget: () => 0,
        syncRemotePlayers: () => [],
        pushBenchPrompt: noop,
        pushOverlay: noop,
        updateGrenadeIndicator: noop,
        sound: { play: noop },
        input: { activePointer: { leftButtonDown: () => false } }
    });
    scene.update(0, STEP_MS);
    scene.update(0, STEP_MS);
    const last = sent[sent.length - 1];
    assert.ok(last, 'sendInput был вызван в окне накопления ~33 мс');
    return last.viewRadius ?? 0;
}

test('P2-3: на окне 1280×720 в центре карты GameScene шлёт viewRadius >= DEFAULT_VIEW_RADIUS (пол 2715), взрыв в 2000 px доходит', () => {
    const worldView = { x: 3072 - 1280, y: 3072 - 720, width: 2560, height: 1440 };
    const computedOnly = computeRequiredViewRadius(worldView, 3072, 3072);
    assert.ok(
        computedOnly < DEFAULT_VIEW_RADIUS,
        `предусловие: чистый угловой радиус 1280×720 (${computedOnly}) < 2715`
    );

    const radius = runViewRadiusCase(worldView, { x: 3072, y: 3072 });
    assert.ok(
        radius >= DEFAULT_VIEW_RADIUS,
        `viewRadius клиента ${radius} >= DEFAULT_VIEW_RADIUS (${DEFAULT_VIEW_RADIUS})`
    );
    assert.equal(
        radius,
        DEFAULT_VIEW_RADIUS,
        'на маленьком окне в центре берётся ровно пол DEFAULT_VIEW_RADIUS = 2715'
    );

    const d = new RecipientDelta();
    const ev = { type: 'explosion', id: 'b2000', kind: 'barrel', x: 3072 + 2000, y: 3072, radius: 500 } as const;
    d.collectEvents([{ event: ev, json: JSON.stringify(ev) }], 3072, 3072, radius, 'p1');
    assert.equal(
        d.pendingEvents.length,
        1,
        'событие взрыва на дистанции 2000 px доходит от сервера при этом viewRadius'
    );
    assert.equal(computeExplosionFeedback(2000, false, radius).play, true, 'и звук взрыва в 2000 px слышен клиенту');
});

test('P2-3: на большом окне/в углу карты viewRadius клиента по-прежнему растёт выше DEFAULT_VIEW_RADIUS по worldView', () => {
    const worldView = { x: 0, y: 0, width: 5120, height: 2880 };
    const pos = { x: 220, y: 220 };
    const required = Math.max(computeRequiredViewRadius(worldView, pos.x, pos.y));
    const radius = runViewRadiusCase(worldView, pos);
    assert.ok(radius > DEFAULT_VIEW_RADIUS, `большой угловой радиус ${radius} > ${DEFAULT_VIEW_RADIUS}`);
    assert.ok(radius >= required, `радиус клиента ${radius} покрывает расчёт по 4 углам ${required}`);
});
