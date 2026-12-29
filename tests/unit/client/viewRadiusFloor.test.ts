import assert from 'node:assert/strict';
import test from 'node:test';

import { RecipientDelta } from '../../../server/delta.ts';
import type { World } from '../../../server/World.ts';
import { DEFAULT_VIEW_RADIUS, STEP_MS, WORLD_SIZE } from '../../../shared/constants.ts';
import type { SelfState } from '../../../shared/protocol.ts';
import { computeClampedWorldViewRect, computeRequiredViewRadius } from '../../../shared/viewRadius.ts';
import { computeExplosionFeedback } from '../../../src/view/effects.ts';
import { makeCleanWorld, placePlayer } from '../server/worldTestUtils.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { GameScene } = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');

const noop = (): void => {};

interface SentInputPayload {
    viewRadius?: number;
    viewHalfWidth?: number;
    viewHalfHeight?: number;
    trigger: boolean;
}

interface ViewRadiusCaseResult {
    viewRadius: number | null; // null — если ни одного sendInput не было
    sent: SentInputPayload[];
    advanceCalls: number; // сколько раз вызван predictor.advance (контроль, что update не оборвался)
}

function runViewRadiusCase(
    worldView: { x: number; y: number; width: number; height: number },
    selfPos: { x: number; y: number },
    opts: {
        staleCameraWorldView?: { x: number; y: number; width: number; height: number };
        hasSelf?: boolean;
        camZoom?: number; // zoomX = 0.5 * effDpr
        camPixelWidth?: number; // cam.width — физический буфер (CSS * effDpr)
        camPixelHeight?: number; // cam.height — физический буфер (CSS * effDpr)
    } = {}
): ViewRadiusCaseResult {
    const camZoom = opts.camZoom ?? 0.5;
    const camPixelWidth = opts.camPixelWidth ?? worldView.width * camZoom;
    const camPixelHeight = opts.camPixelHeight ?? worldView.height * camZoom;
    const w: World = makeCleanWorld(88);
    const p = placePlayer(w, 'p1', selfPos.x, selfPos.y);
    const sent: SentInputPayload[] = [];
    let advanceCalls = 0;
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
        self: opts.hasSelf === false ? null : (w.buildSelfState(p) as SelfState),
        isReady: () => true,
        objects: new Map(),
        sendInput: (payload: SentInputPayload) => {
            sent.push(payload);
            return true;
        },
        getVisibleObjects: () => [],
        getSnapshotAgeMs: () => 0
    };
    const mainCam = {
        worldView: opts.staleCameraWorldView ?? worldView,
        width: camPixelWidth,
        height: camPixelHeight,
        zoomX: camZoom,
        zoomY: camZoom,
        // Настоящий геттер Phaser BaseCamera: displayWidth = width / zoomX (не поле, жёстко равное worldView.width).
        get displayWidth(): number {
            return this.width / this.zoomX;
        },
        get displayHeight(): number {
            return this.height / this.zoomY;
        }
    };
    Object.assign(scene as unknown as Record<string, unknown>, {
        network,
        inputManager: inputManagerStub,
        // worldView в preRender пересчитывается позже; sendInput обязан использовать displayWidth/displayHeight камеры,
        // а не worldView предыдущего кадра (в новом тесте подсовываем staleCameraWorldView = (0,0,0,0) или сдвинутый).
        cameras: { main: mainCam },
        localHero: {
            sprite: { ...selfPos },
            predictor: {
                renderAngle: 0,
                visual: () => selfPos,
                simPos: { ...selfPos },
                advance: () => {
                    advanceCalls++;
                    return false;
                }
            },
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
    return {
        viewRadius: sent.length > 0 ? (sent[sent.length - 1].viewRadius ?? null) : null,
        sent,
        advanceCalls
    };
}

function assertHalvesInSentPayload(sent: readonly SentInputPayload[], hw: number, hh: number): void {
    assert.ok(sent.length > 0, 'хотя бы один input отправлен');
    for (const payload of sent) {
        assert.ok(
            'viewHalfWidth' in payload && 'viewHalfHeight' in payload,
            'в payload input присутствуют ключи viewHalfWidth и viewHalfHeight'
        );
        assert.equal(payload.viewHalfWidth, hw, `viewHalfWidth = ${hw} (по displayWidth, не по cam.width)`);
        assert.equal(payload.viewHalfHeight, hh, `viewHalfHeight = ${hh} (по displayHeight, не по cam.height)`);
    }
}

test('P2-3: на окне 1280×720 в центре карты GameScene шлёт viewRadius >= DEFAULT_VIEW_RADIUS (пол 2715), взрыв в 2000 px доходит', () => {
    const worldView = { x: 3072 - 1280, y: 3072 - 720, width: 2560, height: 1440 };
    const computedOnly = computeRequiredViewRadius(worldView, 3072, 3072);
    assert.ok(
        computedOnly < DEFAULT_VIEW_RADIUS,
        `предусловие: чистый угловой радиус 1280×720 (${computedOnly}) < 2715`
    );

    const r = runViewRadiusCase(worldView, { x: 3072, y: 3072 });
    const radius = r.viewRadius ?? 0;
    assert.ok(
        radius >= DEFAULT_VIEW_RADIUS,
        `viewRadius клиента ${radius} >= DEFAULT_VIEW_RADIUS (${DEFAULT_VIEW_RADIUS})`
    );
    assert.equal(
        radius,
        DEFAULT_VIEW_RADIUS,
        'на маленьком окне в центре берётся ровно пол DEFAULT_VIEW_RADIUS = 2715'
    );
    assertHalvesInSentPayload(r.sent, 1280, 720);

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
    const r = runViewRadiusCase(worldView, pos);
    const radius = r.viewRadius ?? 0;
    assert.ok(radius > DEFAULT_VIEW_RADIUS, `большой угловой радиус ${radius} > ${DEFAULT_VIEW_RADIUS}`);
    assert.ok(radius >= required, `радиус клиента ${radius} покрывает расчёт по 4 углам ${required}`);
    assertHalvesInSentPayload(r.sent, 2560, 1440);
});

test('sendInput до первого авторитетного self не вызывается (0 вызовов network.sendInput, но update и advance идут дальше)', () => {
    const worldView = { x: 0, y: 0, width: 5120, height: 2880 };
    const r = runViewRadiusCase(
        worldView,
        { x: 0, y: 0 },
        { hasSelf: false, staleCameraWorldView: { x: 0, y: 0, width: 0, height: 0 } }
    );
    assert.equal(
        r.sent.length,
        0,
        `ни одного network.sendInput до первого self (фактически вызван ${r.sent.length} раз)`
    );
    assert.equal(r.viewRadius, null, 'ни одного payload с viewRadius до self');
    assert.equal(
        r.advanceCalls,
        2,
        'predictor.advance вызывается каждый кадр — ранний пропуск касается только sendInput, не всего update'
    );
});

test('sendInput считает viewRadius по ожидаемому клампнутому worldView ТЕКУЩЕГО кадра (viewPos), не по worldView прошлого кадра, и шлёт половины', () => {
    // Позиция (1100, 1100) у левого-верхнего края: клампнутый worldView = [0, 0, 5120, 2880] (не [1100-2560..] отрицательный),
    // hw = 2560, hh = 1440 — реальный нужный viewRadius = 4672. Подсовываем «запаздавший» worldView (0,0,0,0) предыдущего кадра.
    const staleWv = { x: 0, y: 0, width: 0, height: 0 };
    const worldViewThisFrame = { x: 0, y: 0, width: 5120, height: 2880 };
    const r = runViewRadiusCase(worldViewThisFrame, { x: 1100, y: 1100 }, { staleCameraWorldView: staleWv });
    const rect = computeClampedWorldViewRect(1100, 1100, 2560, 1440, WORLD_SIZE);
    assert.deepEqual(
        rect,
        { x: 0, y: 0, width: 5120, height: 2880 },
        'клампнутый прямоугольник при self=(1100,1100) и hw=2560/hh=1440'
    );
    assert.equal(r.viewRadius, 4672, `ожидаемый viewRadius = 4672, получено ${r.viewRadius}`);
    assert.equal(
        r.viewRadius,
        computeRequiredViewRadius(rect, 1100, 1100),
        'совпадает с computeRequiredViewRadius от клампнутого rect'
    );
    assertHalvesInSentPayload(r.sent, 2560, 1440);
});

test('sendInput половины и viewRadius не зависят от DPR (DPR=1: cam.width=1280, zoom=0.5 и DPR=2: cam.width=2560, zoom=1 дают hw=1280, hh=720)', () => {
    // CSS-окно 1280×720 при CAMERA_BASE_ZOOM = 0.5 → мировой worldView 2560×1440 (hw = 1280, hh = 720).
    // При DPR=1 cam.width = 1280, zoomX = 0.5; при DPR=2 cam.width = 2560 (буфер ×2), zoomX = 1 (0.5 × 2).
    // Если код ошибочно возьмёт cam.width / 2 вместо cam.displayWidth / 2, на DPR=1 получится hw = 640, а на DPR=2 hw = 1280.
    const worldView = { x: 0, y: 380, width: 2560, height: 1440 };
    const pos = { x: 1100, y: 1100 };
    const expectedRect = computeClampedWorldViewRect(pos.x, pos.y, 1280, 720, WORLD_SIZE);
    const expectedRadius = Math.max(
        DEFAULT_VIEW_RADIUS,
        computeRequiredViewRadius(expectedRect, pos.x, pos.y),
        computeRequiredViewRadius(expectedRect, pos.x, pos.y)
    );

    const dpr1 = runViewRadiusCase(worldView, pos, { camZoom: 0.5, camPixelWidth: 1280, camPixelHeight: 720 });
    const dpr2 = runViewRadiusCase(worldView, pos, { camZoom: 1, camPixelWidth: 2560, camPixelHeight: 1440 });

    assertHalvesInSentPayload(dpr1.sent, 1280, 720);
    assertHalvesInSentPayload(dpr2.sent, 1280, 720);
    assert.equal(dpr1.viewRadius, expectedRadius, `viewRadius при DPR=1 = ${expectedRadius}`);
    assert.equal(
        dpr2.viewRadius,
        expectedRadius,
        `viewRadius при DPR=2 = ${expectedRadius} и равен DPR=1 (${dpr1.viewRadius})`
    );
});
