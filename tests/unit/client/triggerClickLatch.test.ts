import assert from 'node:assert/strict';
import test from 'node:test';

import type Phaser from 'phaser';

import { STEP_MS, STEP_SECONDS } from '../../../shared/constants.ts';
import type { InputPayload } from '../../../shared/protocol.ts';
import { UPGRADED_WEAPONS, WEAPONS } from '../../../shared/weapons.ts';
import { makeCleanWorld, placePlayer } from '../server/worldTestUtils.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { GameScene } = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');
const { InputManager } =
    await loadSrcModule<typeof import('../../../src/core/InputManager.ts')>('src/core/InputManager.ts');

const noop = (): void => {};

function equipShotgunPlus(world: ReturnType<typeof makeCleanWorld>, p: ReturnType<typeof placePlayer>): void {
    p.selectedWeapon = 'shotgun';
    p.upgradedByWeapon.shotgun = true;
    p.ammoByWeapon.shotgun = UPGRADED_WEAPONS.shotgun.maxAmmo;
    p.switchUntilMs = 0;
    p.nextFireAtMs = 0;
    world.drainEvents();
}

function makeLatchHarness(mode: 'shotgun' | 'assaultRifle') {
    const world = makeCleanWorld(77);
    const player = placePlayer(world, 'p1', 3000, 3000);
    if (mode === 'shotgun') {
        equipShotgunPlus(world, player);
    } else {
        player.selectedWeapon = 'assaultRifle';
        player.upgradedByWeapon.assaultRifle = false;
        player.ammoByWeapon.assaultRifle = WEAPONS.assaultRifle.maxAmmo;
        player.switchUntilMs = 0;
        player.nextFireAtMs = 0;
    }

    let down = false;
    let readyFlag = true;
    let nowMs = 0;
    let inputSeq = 0;
    const sent: InputPayload[] = [];
    const attemptedTriggers: boolean[] = [];

    const scene = new GameScene();
    scene.input = {
        on: noop,
        activePointer: { leftButtonDown: () => down },
        keyboard: { addKey: () => ({ isDown: false }) }
    } as unknown as Phaser.Input.InputPlugin;
    scene.inputManager = new InputManager(scene, () => []);

    const network = {
        self: world.buildSelfState(player),
        playerId: player.id,
        isReady: () => readyFlag,
        objects: new Map(),
        sendInput: (payload: InputPayload): boolean => {
            attemptedTriggers.push(payload.trigger);
            if (!readyFlag) return false;
            sent.push(payload);
            world.applyInput(player, { ...payload, seq: ++inputSeq });
            return true;
        },
        getVisibleObjects: () => [],
        getSnapshotAgeMs: () => 0
    };

    Object.assign(scene as unknown as Record<string, unknown>, {
        network,
        cameras: { main: { worldView: { x: 1800, y: 1800, width: 2400, height: 1800 } } },
        localHero: {
            sprite: { x: 3000, y: 3000 },
            predictor: {
                renderAngle: 0,
                visual: () => ({ x: 3000, y: 3000 }),
                simPos: { x: 3000, y: 3000 },
                advance: noop
            },
            applyPendingReconcile: noop,
            updateVisual: noop,
            destroy: noop
        },
        objectViewSync: { sync: noop },
        computeAimTarget: () => 0,
        syncRemotePlayers: () => [],
        pushBenchPrompt: noop,
        pushOverlay: noop,
        updateGrenadeIndicator: noop,
        sound: { play: noop }
    });

    return {
        world,
        player,
        sent,
        attemptedTriggers,
        stepFrame(level: boolean): void {
            down = level;
            scene.update(0, STEP_MS);
            nowMs += STEP_MS;
            world.step(STEP_SECONDS, nowMs);
        },
        syncSelf(): void {
            network.self = world.buildSelfState(player);
        },
        setReady(value: boolean): void {
            readyFlag = value;
        }
    };
}

function runFrames(h: ReturnType<typeof makeLatchHarness>, levels: readonly boolean[]): void {
    for (const level of levels) h.stepFrame(level);
}

test('P1-1: короткий клик дробовика+ между отправками input даёт ровно 1 выстрел, повторный клик ещё 1, триггер true шлётся один раз', () => {
    const h = makeLatchHarness('shotgun');
    runFrames(h, [false, false, true, false, false, false]);

    assert.deepEqual(
        h.sent.map((s) => s.trigger),
        [false, true, false],
        'короткий клик между отправками даёт один пакет trigger:true и следующий снова trigger:false'
    );
    assert.equal(h.world.shotsFired, 1, 'реальный World с дробовиком+ сделал ровно 1 выстрел');
    assert.equal(h.world.drainEvents().filter((e) => e.type === 'playerShot').length, 1, 'ровно 1 событие playerShot');
    assert.equal(
        h.player.ammoByWeapon.shotgun,
        UPGRADED_WEAPONS.shotgun.maxAmmo - 1,
        'ammo убавился ровно на 1 (12 → 11)'
    );

    // Wait for the upgraded shotgun cooldown (250 ms); trigger edges during cooldown are discarded by the server.
    runFrames(
        h,
        Array.from({ length: 30 }, () => false)
    );
    const sentBeforeSecondClick = h.sent.length;
    runFrames(h, [false, false, true, false, false, false]);
    assert.deepEqual(
        h.sent.slice(sentBeforeSecondClick).map((s) => s.trigger),
        [false, true, false],
        'повторное зажатие после отпускания и кулдауна'
    );
    assert.equal(h.world.shotsFired, 2, 'повторный клик после отпускания даёт ещё 1 выстрел (всего 2)');
    assert.equal(
        h.world.drainEvents().filter((e) => e.type === 'playerShot').length,
        1,
        'ещё ровно 1 playerShot на второй клик'
    );
    assert.equal(h.player.ammoByWeapon.shotgun, UPGRADED_WEAPONS.shotgun.maxAmmo - 2, 'ammo 12 → 10 после двух кликов');
});

test('P1-1: удержание триггера передаёт trigger:true во всех пакетах и сохраняет автоматический огонь ПП', () => {
    const h = makeLatchHarness('assaultRifle');
    runFrames(
        h,
        Array.from({ length: 20 }, () => true)
    );

    assert.ok(h.sent.length >= 5, `за 20 кадров прошло несколько штатных отправок (${h.sent.length})`);
    assert.ok(
        h.sent.every((s) => s.trigger === true),
        'при удержании все отправленные input имеют trigger:true'
    );
    assert.ok(h.world.shotsFired >= 3, `удержание ПП даёт серию выстрелов (${h.world.shotsFired})`);
    assert.ok(
        h.player.ammoByWeapon.assaultRifle < WEAPONS.assaultRifle.maxAmmo,
        'патроны ПП расходуются при удержании'
    );

    runFrames(
        h,
        Array.from({ length: 8 }, () => false)
    );
    assert.equal(h.sent[h.sent.length - 1]?.trigger, false, 'после отпускания следующий input несёт trigger:false');
    const afterReleaseShots = h.world.shotsFired;
    runFrames(
        h,
        Array.from({ length: 12 }, () => false)
    );
    assert.equal(h.world.shotsFired, afterReleaseShots, 'после отпускания ПП перестаёт стрелять');
});

test('P1-1: защёлкнутый клик сбрасывается при смерти героя и не даёт выстрела после неё', () => {
    const h = makeLatchHarness('shotgun');
    h.stepFrame(true); // First frame: the click is latched, but input has not been sent yet (< 33 ms accumulated).
    assert.equal(h.sent.length, 0, 'предусловие: первый input ещё не отправлен, нажатие только в защёлке');

    h.player.hp = 0;
    h.player.isDead = true;
    h.syncSelf();
    runFrames(h, [false, false, false, false, false, false, false, false]);

    assert.ok(h.sent.length > 0, 'пока мёртв сцена продолжает штатные попытки/отправки input');
    assert.ok(
        h.sent.every((s) => s.trigger === false),
        'ни один input после смерти не несёт защёлкнутый trigger:true'
    );
    assert.equal(h.world.shotsFired, 0, 'после смерти выстрелов нет');
});

test('P1-1: защёлкнутый клик сбрасывается при смене self.weaponId, новый клик после смены работает', () => {
    const h = makeLatchHarness('shotgun');
    h.stepFrame(true); // click latched with the old weapon before the server-side switch
    assert.equal(h.sent.length, 0);

    h.player.selectedWeapon = 'rifle';
    h.syncSelf();
    runFrames(h, [false, false, false, false, false, false, false, false]);

    assert.ok(h.sent.length > 0);
    assert.ok(
        h.sent.every((s) => s.trigger === false),
        'ни один input после смены self.weaponId не несёт старую защёлку'
    );
    assert.equal(h.world.shotsFired, 0, 'клик до переключения не выстрелил из нового оружия');
    assert.equal(h.player.ammoByWeapon.rifle, WEAPONS.rifle.maxAmmo);

    runFrames(h, [false, false, true, false, false, false]);
    assert.deepEqual(
        h.sent.slice(-3).map((s) => s.trigger),
        [false, true, false],
        'свежий клик новым оружием передаётся'
    );
    assert.equal(h.world.shotsFired, 1, 'новое нажатие после переключения штатно стреляет ровно 1 раз');
});

test('P1-1: потеря isReady()/офлайн сбрасывает защёлку и prevTriggerLevel — после реконнекта липкого true нет', () => {
    const h = makeLatchHarness('shotgun');
    h.stepFrame(true); // latched
    assert.equal(h.sent.length, 0);

    h.setReady(false);
    const attemptsBeforeOffline = h.attemptedTriggers.length;
    runFrames(h, [false, false, false, false, false, false, false, false]);
    assert.ok(h.attemptedTriggers.length > attemptsBeforeOffline, 'update вызывал штатный sendInput в окне накопления');
    assert.ok(
        h.attemptedTriggers.slice(attemptsBeforeOffline).every((t) => t === false),
        'при потере isReady() в sendInput не передаётся защёлкнутый trigger:true'
    );

    h.setReady(true);
    const sentBeforeReconnect = h.sent.length;
    runFrames(h, [false, false, false, false, false, false]);
    assert.ok(h.sent.length > sentBeforeReconnect, 'после реконнекта input снова реально отправляется');
    assert.ok(
        h.sent.slice(sentBeforeReconnect).every((s) => s.trigger === false),
        'первые пакеты после реконнекта не содержат липкий trigger:true от старого клика'
    );
    assert.equal(h.world.shotsFired, 0, 'ни один фантомный выстрел не произошёл');
});
