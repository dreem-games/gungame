import assert from 'node:assert/strict';
import test from 'node:test';

import {
    DASH_COOLDOWN_MS,
    DASH_DURATION_MS,
    DASH_SPEED,
    DASH_STAMINA_COST,
    OIL_SLOW_MULTIPLIER,
    STEP_MS,
    STEP_SECONDS,
    WALK_SPEED,
    WORLD_SIZE
} from '../../../shared/constants.ts';
import { LocalHeroPredictor } from '../../../shared/predictor.ts';
import type { SelfState } from '../../../shared/protocol.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const noop = (): void => {};

type DashSelfExtra = { dash?: { seq: number; remainingMs: number; cooldownMs: number } };

function serverSelf(x: number, y: number, patch: Partial<SelfState> & DashSelfExtra = {}): SelfState & DashSelfExtra {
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
        ammo: 5,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2,
        ...patch
    };
}

type DashPredictorApi = {
    noteDashSent: (seq: number) => void;
    rollbackLocalDashStart: () => void;
    resetForSession: () => void;
    pendingDashSeq: number | null;
};

function dashApi(p: LocalHeroPredictor): DashPredictorApi {
    const candidate = p as unknown as Partial<DashPredictorApi>;
    assert.equal(
        typeof candidate.noteDashSent,
        'function',
        'предиктор имеет noteDashSent(seq) для связи дэша с input.seq'
    );
    assert.equal(typeof candidate.rollbackLocalDashStart, 'function', 'предиктор имеет rollbackLocalDashStart()');
    assert.equal(typeof candidate.resetForSession, 'function', 'предиктор имеет resetForSession()');
    return p as unknown as DashPredictorApi;
}

test('Сетевой reconcile: снимки до ack дэша не возвращают героя назад — дэш визуально монотонно идёт вперёд', () => {
    const p = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
    p.snapTo(3000, 3000);
    p.reconcile(serverSelf(3000, 3000, { stamina: 100 }), 30, 10);

    // Локальный дэш стартует с серверным гейтом true.
    const started = p.advance(STEP_SECONDS, { x: 1, y: 0 }, false, 0, [], WORLD_SIZE, true, true, 1, true);
    assert.equal(started, true, 'дэш стартует при серверном гейте true и полной стамине');
    dashApi(p).noteDashSent(11);

    let prevVisualX = p.visual().x;
    assert.ok(prevVisualX > 3000);
    // 10 кадров (~166 мс при 60 FPS) приходят снимки со старой серверной позицией x=3000 и старым ack=10 (<11):
    for (let i = 0; i < 10; i++) {
        p.reconcile(serverSelf(3000, 3000, { stamina: 100, vx: 0 }), 30, 10);
        const afterRec = p.visual().x;
        assert.ok(
            afterRec >= prevVisualX - 1e-6,
            `кадр ${i}: reconcile не должен двигать visual назад (${prevVisualX} -> ${afterRec})`
        );
        p.advance(STEP_SECONDS, { x: 1, y: 0 }, false, 0, [], WORLD_SIZE, true, false, 1, true);
        const afterAdv = p.visual().x;
        assert.ok(
            afterAdv >= afterRec - 1e-6,
            `кадр ${i}: advance дэша не двигается назад (${afterRec} -> ${afterAdv})`
        );
        prevVisualX = afterAdv;
    }
    assert.ok(
        prevVisualX > 3500,
        `герой продолжает предсказанный рывок без возврата в начало (x=${prevVisualX.toFixed(1)})`
    );
});

test('Сетевой reconcile: принятие проверяется по self.dash.seq, отклонённый дэш отменяется даже при кулдауне прежнего дэша', () => {
    // 1) Принятый сервером дэш: ack >= pending и self.dash.seq === pendingDashSeq -> локальный дэш продолжается, стамина синхронизируется.
    const p = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
    p.snapTo(3000, 3000);
    p.reconcile(serverSelf(3000, 3000), 30, 10);
    assert.equal(p.advance(STEP_SECONDS, { x: 1, y: 0 }, false, 0, [], WORLD_SIZE, true, true, 1, true), true);
    dashApi(p).noteDashSent(20);
    const pendingBefore = dashApi(p).pendingDashSeq;
    assert.equal(pendingBefore, 20);

    p.reconcile(
        serverSelf(3120, 3000, { vx: 3000, stamina: 70, dash: { seq: 20, remainingMs: 183, cooldownMs: 916 } }),
        60,
        20
    );
    assert.equal(dashApi(p).pendingDashSeq, null, 'после ack ожидание исхода снято');
    const xBefore = p.visual().x;
    p.advance(STEP_SECONDS, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true, false, 1, true);
    assert.ok(
        p.visual().x > xBefore + 40,
        `принятый дэш не отменяется ack-снимком (шаг ${(p.visual().x - xBefore).toFixed(1)} px)`
    );
    assert.ok(
        Math.abs(p.localStamina - 70) < 2,
        `localStamina синхронизирована с сервером (~70), фактически ${p.localStamina}`
    );

    // 2) Отклонённый дэш: сервер применил input в тике (ack = 30), но self.dash принадлежит ПРЕЖНЕМУ дэшу seq=5 (кулдаун 20 мс ещё идёт).
    const p2 = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
    p2.snapTo(3000, 3000);
    p2.localStamina = 50;
    assert.equal(p2.advance(STEP_SECONDS, { x: 1, y: 0 }, false, 0, [], WORLD_SIZE, true, true, 1, true), true);
    dashApi(p2).noteDashSent(30);

    p2.reconcile(
        serverSelf(3045, 3000, { vx: 0, stamina: 48, dash: { seq: 5, remainingMs: 0, cooldownMs: 20 } }),
        30,
        30
    );
    assert.equal(dashApi(p2).pendingDashSeq, null);
    assert.ok(
        Math.abs(p2.localStamina - 48) < 1e-6,
        `при отклонении дэша стамина восстановлена из серверного self.stamina (48), фактически ${p2.localStamina}`
    );
    const xAfterReject = p2.simPos.x;
    for (let i = 0; i < 10; i++) {
        p2.advance(STEP_SECONDS, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true, false, 1, true);
    }
    assert.ok(
        Math.abs(p2.simPos.x - xAfterReject) < WALK_SPEED * 0.2 + 5,
        `после отклонения локальный дэш не продолжает лететь на 3000 px/s (сдвиг за 10 кадров ${(p2.simPos.x - xAfterReject).toFixed(1)} px)`
    );

    // 3) Пакет дэша потерян (rate limit), но следующие input дошли: ack >= pendingDashSeq, self.dash отсутствует -> отмена локального рывка.
    const p3 = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
    p3.snapTo(3000, 3000);
    assert.equal(p3.advance(STEP_SECONDS, { x: 1, y: 0 }, false, 0, [], WORLD_SIZE, true, true, 1, true), true);
    dashApi(p3).noteDashSent(15);
    p3.reconcile(serverSelf(3005, 3000, { vx: 0, stamina: 99 }), 30, 16); // ack=16 (>15), но dash отсутствует — дэш не состоялся
    assert.equal(dashApi(p3).pendingDashSeq, null);
    assert.ok(Math.abs(p3.localStamina - 99) < 1e-6);
});

test('Гейт сервера в advance: serverGateOk=false запрещает предсказание дэша даже при полной localStamina', () => {
    const p = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
    p.snapTo(3000, 3000);
    assert.equal(p.localStamina, 100);
    assert.equal(
        p.advance(STEP_SECONDS, { x: 1, y: 0 }, false, 0, [], WORLD_SIZE, true, true, 1, false),
        false,
        'при serverGateOk=false локальный дэш не стартует'
    );
    assert.equal(p.localStamina, 100, 'при заблокированном дэше стамина не списывается');
    assert.equal(
        p.advance(STEP_SECONDS, { x: 1, y: 0 }, false, 0, [], WORLD_SIZE, true, true, 1, true),
        true,
        'при serverGateOk=true дэш стартует'
    );
});

test('Дэш: ровно ~750 px на масле (slowMultiplier) и на 30/60/144 FPS, без перелёта последнего кадра', () => {
    for (const fps of [30, 60, 144]) {
        for (const slowMult of [1, OIL_SLOW_MULTIPLIER]) {
            const p = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
            p.snapTo(3000, 3000);
            const dt = 1 / fps;
            const frames = Math.ceil(0.45 * fps); // 450 мс > DURATION (250 мс), move=0 — после дэша движения нет
            let startedCount = 0;
            for (let i = 0; i < frames; i++) {
                if (p.advance(dt, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true, i === 0, slowMult, true))
                    startedCount++;
            }
            const dist = p.simPos.x - 3000;
            assert.equal(startedCount, 1);
            assert.ok(
                Math.abs(dist - 750) < 2.5,
                `fps=${fps}, slowMult=${slowMult}: длина дэша должна быть ~750 px (DASH_SPEED*DURATION), фактически ${dist.toFixed(1)} px`
            );
            assert.ok(Math.abs(DASH_SPEED * (DASH_DURATION_MS / 1000) - 750) < 1e-9);
        }
    }
});

test('Сбросы предиктора: rollbackLocalDashStart при неудаче sendInput и resetForSession при reconnect/welcome', () => {
    const p = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
    p.snapTo(3000, 3000);
    const api = dashApi(p);

    assert.equal(p.advance(STEP_SECONDS, { x: 1, y: 0 }, false, 0, [], WORLD_SIZE, true, true, 1, true), true);
    assert.ok(p.localStamina < DASH_STAMINA_COST * 2.5);
    api.rollbackLocalDashStart();
    assert.ok(
        Math.abs(p.localStamina - 100) < 1e-6,
        'при неудачной отправке дэша списанные 30 стамины возвращаются локально'
    );
    const xAfterRollback = p.simPos.x;
    p.advance(STEP_SECONDS, { x: 0, y: 0 }, false, 0, [], WORLD_SIZE, true, false, 1, true);
    assert.ok(
        p.simPos.x - xAfterRollback < DASH_SPEED * STEP_SECONDS * 0.5,
        'откаченный локальный дэш не продолжает движение'
    );

    p.localStamina = 25;
    api.noteDashSent(5000); // старый seq до переподключения (на новом сокете seq пойдёт с 1)
    api.resetForSession();
    assert.equal(api.pendingDashSeq, null, 'resetForSession сбрасывает ожидающий seq старого соединения');
    // Первый снимок новой сессии с маленьким ackInputSeq=1 и новым стамина/кулдауном синхронизируется без блокировки старым pending:
    p.reconcile(serverSelf(3500, 3500, { stamina: 88, dash: { seq: 1, remainingMs: 100, cooldownMs: 800 } }), 20, 1);
    assert.ok(Math.abs(p.localStamina - 88) < 1e-6, 'после reconnect стамина сразу берётся из серверного self');
});

test('Локальный кулдаун не даёт спамить рывки на клиенте: синхронизация dashReadyAtMs из server dash.cooldownMs', () => {
    const p = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
    p.snapTo(3000, 3000);
    p.reconcile(serverSelf(3000, 3000), 20, 1);
    // Сервер сообщает активный кулдаун прежнего дэша (seq=5) ещё 400 мс — даже при serverGateOk=true локальный таймер держит кулдаун.
    p.reconcile(serverSelf(3000, 3000, { dash: { seq: 5, remainingMs: 0, cooldownMs: 400 } }), 20, 2);
    assert.equal(
        p.advance(STEP_SECONDS, { x: 1, y: 0 }, false, 0, [], WORLD_SIZE, true, true, 1, true),
        false,
        'пока dashReadyAtMs из серверного cooldownMs не истёк, локальный предиктор дэш не запускает'
    );
    assert.ok(DASH_COOLDOWN_MS > DASH_DURATION_MS);
    assert.ok(Math.abs(STEP_MS * 60 - 1000) < 1e-9);
});

test('GameScene.update: в input уходит dash=dashStarted (не сырой dashEdge), noteDashSent только при успешном sendInput', async () => {
    const mod = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');

    const makeScene = (advanceResult: boolean, sendOk: boolean, selfPatch: Partial<SelfState> & DashSelfExtra = {}) => {
        const sentInputs: Array<Record<string, unknown>> = [];
        const notes: number[] = [];
        const rollbacks: number[] = [];
        const sounds: string[] = [];
        const advanceArgs: unknown[][] = [];
        const lastSeqBox = { seq: 41 };

        const scene = new mod.GameScene() as unknown as Record<string, unknown>;
        const predictor = {
            renderAngle: 0,
            simPos: { x: 3000, y: 3000 },
            visual: () => ({ x: 3000, y: 3000 }),
            advance: (...args: unknown[]) => {
                advanceArgs.push(args);
                return advanceResult;
            },
            noteDashSent: (seq: number) => notes.push(seq),
            rollbackLocalDashStart: () => rollbacks.push(1),
            pendingDashSeq: null
        };
        const network = {
            self: serverSelf(3000, 3000, selfPatch),
            playerId: 'p1',
            objects: new Map(),
            isReady: () => true,
            sendInput: (payload: Record<string, unknown>) => {
                sentInputs.push(payload);
                lastSeqBox.seq += 1;
                return sendOk;
            },
            getLastInputSeq: () => lastSeqBox.seq,
            getSnapshotServerAgeMs: () => 0,
            getSnapshotAgeMs: () => 0,
            getPingMs: () => 60,
            getVisibleObjects: () => [],
            getEstimatedServerNowMs: () => 1000
        };
        const inputManagerStub = {
            trigger: false,
            moveX: 0,
            moveY: 0,
            running: false,
            grenadeHeld: false,
            update: noop,
            updateTrigger: noop,
            consumeDash: () => true,
            consumeReload: () => false,
            consumeInteract: () => false,
            consumeConfirm: () => false,
            consumeGrenadeStart: () => false,
            consumeGrenadeEnd: () => false,
            consumeMenuToggle: () => false,
            hasDirectWeaponSlot: () => false,
            consumeWeaponDelta: () => null,
            getSelectedSlot: () => 0,
            syncWeaponId: noop
        };
        const mainCam = {
            width: 1280,
            height: 720,
            zoomX: 0.5,
            zoomY: 0.5,
            worldView: { x: 0, y: 0, width: 2560, height: 1440 },
            get displayWidth() {
                return this.width / this.zoomX;
            },
            get displayHeight() {
                return this.height / this.zoomY;
            }
        };
        Object.assign(scene, {
            network,
            inputManager: inputManagerStub,
            cameras: { main: mainCam },
            input: { activePointer: { leftButtonDown: () => false } },
            localHero: { sprite: { x: 3000, y: 3000 }, predictor, applyPendingReconcile: noop, updateVisual: noop },
            objectViewSync: { sync: noop },
            computeAimTarget: () => 0,
            syncRemotePlayers: () => [],
            pushBenchPrompt: noop,
            pushOverlay: noop,
            updateGrenadeIndicator: noop,
            localWalkAnim: { update: () => ({ gait: 0, phase: 0, speedNorm: 0 }) },
            sound: { play: noop, removeByKey: noop },
            playSfx: (key: string) => sounds.push(key)
        });
        return {
            scene: scene as unknown as { update(time: number, delta: number): void },
            sentInputs,
            notes,
            rollbacks,
            sounds,
            advanceArgs
        };
    };

    // 1) Предиктор отклонил дэш (advance -> false) при фронте клавиши: в сеть НЕ должен уходить dash:true.
    const rejected = makeScene(false, true);
    rejected.scene.update(0, 16.7);
    assert.ok(rejected.sentInputs.length > 0, 'input отправлен');
    assert.equal(
        rejected.sentInputs.at(-1)?.dash,
        false,
        'dash в input равен dashStarted (false), а не сырому dashEdge'
    );
    assert.deepEqual(rejected.notes, []);
    assert.deepEqual(
        rejected.sounds.filter((k) => k === 'dash_1' || k === 'dash_2'),
        []
    );

    // 2) Предиктор стартовал дэш, input успешно ушёл: dash:true, noteDashSent(seq) и звук рывка.
    const accepted = makeScene(true, true);
    accepted.scene.update(0, 16.7);
    assert.equal(accepted.sentInputs.at(-1)?.dash, true);
    assert.deepEqual(accepted.notes, [42], 'noteDashSent получает seq фактически отправленного input (42)');
    assert.equal(accepted.rollbacks.length, 0);
    assert.equal(
        accepted.sounds.filter((k) => k === 'dash_1' || k === 'dash_2').length,
        1,
        'звук рывка сыгран один раз после успешной отправки'
    );

    // 3) Предиктор стартовал локально, но sendInput вернул false: откат предсказания, без noteDashSent и без звука дэша.
    const failedSend = makeScene(true, false);
    failedSend.scene.update(0, 16.7);
    assert.deepEqual(failedSend.notes, []);
    assert.equal(failedSend.rollbacks.length, 1, 'при sendInput=false вызван rollbackLocalDashStart');
    assert.deepEqual(
        failedSend.sounds.filter((k) => k === 'dash_1' || k === 'dash_2'),
        [],
        'при неудаче отправки звук дэша не играет'
    );

    // 4) Серверный гейт в advance: серверный кулдаун (self.dash) или низкая серверная стамина закрывают гейт (10-й аргумент false).
    const cdClosed = makeScene(false, true, { dash: { seq: 3, remainingMs: 0, cooldownMs: 500 } });
    cdClosed.scene.update(0, 16.7);
    assert.equal(
        cdClosed.advanceArgs.at(-1)?.[9],
        false,
        'при активном серверном кулдауне self.dash гейт рывка закрыт'
    );

    const staminaClosed = makeScene(false, true, { stamina: DASH_STAMINA_COST - 1 });
    staminaClosed.scene.update(0, 16.7);
    assert.equal(
        staminaClosed.advanceArgs.at(-1)?.[9],
        false,
        'при серверной стамине ниже DASH_STAMINA_COST гейт рывка закрыт'
    );

    const gateOpen = makeScene(true, true);
    gateOpen.scene.update(0, 16.7);
    assert.equal(
        gateOpen.advanceArgs.at(-1)?.[9],
        true,
        'при достаточной серверной стамине и без серверного кулдауна гейт открыт'
    );
});

test('Подшаги рывка: на 20 FPS дэш не проскакивает бункер на чужую сторону, а застревание ошибки у стены выходит через watchdog', async () => {
    const { makeBoxShape } = await import('../../../shared/geometry.ts');
    const bunker = makeBoxShape('bunker', 3000, 3000, 64, 64, 0);
    const colliders = [bunker];

    for (const fps of [20, 30]) {
        const p = new LocalHeroPredictor({ x: 2820, y: 3000 }, 0); // левее левой грани (2906) на 86 px
        p.snapTo(2820, 3000);
        p.reconcile(serverSelf(2820, 3000), 30, 1);
        const dt = 1 / fps;
        const frames = Math.ceil(0.45 * fps);
        for (let i = 0; i < frames; i++) {
            p.advance(dt, { x: 0, y: 0 }, false, 0, colliders, WORLD_SIZE, true, i === 0, 1, true);
        }
        // Расширенная грань бункера слева = 3000 - 64 - 30 = 2906 px: герой не должен оказаться справа от бункера (3094).
        assert.ok(
            p.simPos.x <= 2906 + 2,
            `FPS=${fps}: предиктор дэша не проскакивает бункер на чужую сторону (x=${p.simPos.x.toFixed(1)} <= 2908)`
        );
    }

    // Watchdog застрявшей ошибки: simPos оказался по правую сторону бункера (3094), а сервер — слева (2906, vx=0).
    const stuck = new LocalHeroPredictor({ x: 3094, y: 3000 }, 0);
    stuck.snapTo(3094, 3000);
    stuck.reconcile(serverSelf(3094, 3000), 20, 1);
    // Сдвигаем simPos вручную на «чужую» сторону (моделируем редкое расхождение коллизий после факта):
    stuck.simPos = { x: 3094, y: 3000 };
    stuck.renderOffset = { x: 0, y: 0 };
    // Но сервер на самом деле слева от бункера — первый reconcile попадёт в legacy snap если >150? Здесь сетевой ack режим:
    // в сетевом режиме ошибка 188 px < 1000 — раньше без watchdog никогда не сходилась из-за resolveCircle push-back.
    const serverLeft = serverSelf(2906, 3000, { vx: 0, stamina: 80 });
    for (let i = 0; i < 8; i++) {
        stuck.reconcile(serverLeft, 20, 2);
        stuck.advance(STEP_SECONDS, { x: 0, y: 0 }, false, 0, colliders, WORLD_SIZE, true, false, 1, true);
    }
    assert.ok(
        Math.abs(stuck.visual().x - 2906) < 20,
        `watchdog выводит предиктор из вечного застревания на чужой стороне укрытия к серверу (x=${stuck.visual().x.toFixed(1)} vs 2906)`
    );
});

test('Откат позиции при sendInput=false и проекция коррекции при неединичном dashDir (частичный стик геймпада)', () => {
    const p = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
    p.snapTo(3000, 3000);
    const preX = p.simPos.x;
    assert.equal(p.advance(0.05, { x: 1, y: 0 }, false, 0, [], WORLD_SIZE, true, true, 1, true), true);
    assert.ok(p.simPos.x - preX > 100, 'на кадре 50 мс дэш сдвинул героя > 100 px');
    dashApi(p).rollbackLocalDashStart();
    assert.ok(
        Math.abs(p.simPos.x - preX) < 1e-9,
        `rollbackLocalDashStart возвращает simPos в позицию до предсказанного старта (${p.simPos.x} vs ${preX})`
    );
    assert.ok(Math.abs(p.localStamina - 100) < 1e-6);

    // Неполный стик moveX = 0.5 → dashDir имеет длину 0.5; отрицательная проекция коррекции вдоль dashDir должна полностью вычитаться:
    const p2 = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
    p2.snapTo(3000, 3000);
    p2.reconcile(serverSelf(3000, 3000), 20, 1);
    assert.equal(p2.advance(STEP_SECONDS, { x: 0.5, y: 0 }, false, 0, [], WORLD_SIZE, true, true, 1, true), true);
    dashApi(p2).noteDashSent(5);
    const simBeforeRec = p2.simPos.x;
    // Принятый дэш (self.dash.seq = 5), серверная цель позади simPos вдоль dashDir (меньше x):
    p2.reconcile(
        serverSelf(simBeforeRec - 60, 3000, {
            vx: 0,
            stamina: 70,
            dash: { seq: 5, remainingMs: 120, cooldownMs: 900 }
        }),
        20,
        5
    );
    assert.ok(
        p2.simPos.x >= simBeforeRec - 1e-6,
        `проекция коррекции не двигает simPos назад вдоль dashDir даже при |dashDir| ≠ 1 (${simBeforeRec} -> ${p2.simPos.x})`
    );
});

test('Сетевой reconcile вне активной фазы рывка: расхождение >1000 px делает точный снап к серверу, ошибка 200 px сходится плавно', () => {
    const p = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
    p.snapTo(3000, 3000);
    p.reconcile(serverSelf(3000, 3000), 20, 1);
    // Вне дэша ошибка 1200 px > RECONCILE_DASH_HARD_SNAP_PX (1000):
    p.reconcile(serverSelf(4200, 3000, { vx: 0 }), 20, 2);
    assert.deepEqual(p.simPos, { x: 4200, y: 3000 });
    assert.deepEqual(p.renderOffset, { x: 0, y: 0 });

    // Ошибка 200 px (между 150 и 1000), но simPos реально смещается к цели при каждом reconcile — watchdog не должен снапить:
    const beforeX = p.visual().x;
    p.reconcile(serverSelf(4400, 3000, { vx: 0 }), 20, 3);
    const afterX = p.visual().x;
    assert.ok(Math.abs(afterX - beforeX) < 1e-9, 'плавная ветвь сохраняет непрерывность visual()');
    assert.ok(
        p.simPos.x > 4200 && p.simPos.x < 4400,
        `simPos сдвинулся к серверу (${p.simPos.x}), не ушёл в жёсткий снап`
    );
});

test('thinWall на 20/30/60/144 FPS: подшаг ≤ PLAYER_RADIUS не даёт вытолкнуться на чужую сторону даже из касания стены; watchdog ловит разность 92 px', async () => {
    const { makeBoxShape } = await import('../../../shared/geometry.ts');
    const wall = makeBoxShape('thinWall', 3000, 3000, 16, 16, 0); // полоса коллизии [2954..3046] (полуширина 46 px)
    const colliders = [wall];
    const leftEdge = 3000 - 16 - 30; // 2954

    for (const fps of [20, 30, 60, 144]) {
        // Старт в 2 px от стены слева (2952): подшаг 50 px попадал бы в 3002 (за середину 3000) → выталкивание вправо на чужую сторону.
        const p = new LocalHeroPredictor({ x: leftEdge - 2, y: 3000 }, 0);
        p.snapTo(leftEdge - 2, 3000);
        p.reconcile(serverSelf(leftEdge - 2, 3000), 20, 1);
        const dt = 1 / fps;
        const frames = Math.ceil(0.45 * fps);
        for (let i = 0; i < frames; i++) {
            p.advance(dt, { x: 0, y: 0 }, false, 0, colliders, WORLD_SIZE, true, i === 0, 1, true);
        }
        assert.ok(
            p.simPos.x <= leftEdge + 1.5,
            `FPS=${fps}: дэш из касания thinWall остаётся слева от стены (x=${p.simPos.x.toFixed(2)} <= ${leftEdge + 1.5})`
        );
    }

    // Разность сторон thinWall = 92 px (меньше 150): watchdog должен вывести на сторону сервера даже при такой малой ошибке.
    const stuck = new LocalHeroPredictor({ x: 3000 + 46, y: 3000 }, 0); // 3046 — справа от стены
    stuck.snapTo(3046, 3000);
    stuck.reconcile(serverSelf(3046, 3000), 20, 1);
    const serverLeft = serverSelf(leftEdge, 3000, { vx: 0, stamina: 80 });
    for (let i = 0; i < 10; i++) {
        stuck.reconcile(serverLeft, 20, 2);
        stuck.advance(STEP_SECONDS, { x: 0, y: 0 }, false, 0, colliders, WORLD_SIZE, true, false, 1, true);
    }
    assert.ok(
        Math.abs(stuck.visual().x - leftEdge) < 20,
        `расхождение 92 px по разные стороны thinWall не зависает навсегда (x=${stuck.visual().x.toFixed(1)} vs ${leftEdge})`
    );
});
