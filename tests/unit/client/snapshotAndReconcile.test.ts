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
    applyServerState(self: SelfState, ageMs: number, ackInputSeq?: number): void;
    applyPendingReconcile(ageMs?: number): void;
};

test('LocalHeroController: живой герой плавно сходится к серверу, смерть и teleport — точный snap без offset', async () => {
    const mod = await loadSrcModule<typeof import('../../../src/player/LocalHeroController.ts')>(
        'src/player/LocalHeroController.ts'
    );
    const c = Object.create(mod.LocalHeroController.prototype) as ControllerLike;
    c.predictor = new LocalHeroPredictor();

    // Simulate the state after predictor steps: simPos has moved away from the rendered position.
    c.predictor.snapTo(500, 500);
    c.predictor.simPos = { x: 520, y: 505 };
    c.predictor.renderOffset = { x: -20, y: -5 };

    c.applyServerState(selfAt(540, 510, { vx: 100 }), 30);
    c.applyPendingReconcile();
    const visualAfter = c.predictor.visual();
    assert.ok(
        Math.abs(visualAfter.x - 500) < 1e-9 && Math.abs(visualAfter.y - 500) < 1e-9,
        `visual в кадре коррекции не прыгает (ADR 001): ${visualAfter.x}, ${visualAfter.y}`
    );
    assert.ok(
        c.predictor.simPos.x > 520 && c.predictor.simPos.x < 543,
        `simPos плавно приближен к серверу: ${c.predictor.simPos.x}`
    );
    for (let i = 0; i < 40; i++) {
        c.predictor.advance(0.016, { x: 0, y: 0 }, false, 0, [], 6144, true);
        c.applyServerState(selfAt(540, 510), 16);
        c.applyPendingReconcile();
    }
    assert.ok(Math.hypot(c.predictor.visual().x - 540, c.predictor.visual().y - 510) < 5, 'visual сходится к серверу');
    assert.ok(Math.abs(c.predictor.renderOffset.x) < 1, 'renderOffset затухает, не застывая');

    // On teleportSeq change, reconcile snaps; an additional pull does not move the teleport point.
    c.applyServerState(selfAt(900, 900, { teleportSeq: 1 }), 16);
    c.applyPendingReconcile();
    assert.deepEqual(c.predictor.simPos, { x: 900, y: 900 });
    assert.deepEqual(c.predictor.visual(), { x: 900, y: 900 });

    // On death, advance() is not called (enabled=false), so reconcile must immediately clear renderOffset.
    c.predictor.renderOffset = { x: 37, y: -22 };
    c.applyServerState(selfAt(612, 488, { isDead: true, hp: 0 }), 16);
    c.applyPendingReconcile();
    assert.deepEqual(c.predictor.visual(), { x: 612, y: 488 });
    assert.deepEqual(c.predictor.renderOffset, { x: 0, y: 0 });
});

test('LocalHeroController: applyServerState/applyPendingReconcile передают ackInputSeq в предиктор и не делают второй сдвиг simPos', async () => {
    const mod = await loadSrcModule<typeof import('../../../src/player/LocalHeroController.ts')>(
        'src/player/LocalHeroController.ts'
    );
    const c = Object.create(mod.LocalHeroController.prototype) as ControllerLike;
    c.predictor = new LocalHeroPredictor();
    c.predictor.snapTo(500, 500);

    const reconcileCalls: Array<{ ageMs: number; ack?: number }> = [];
    const origReconcile = c.predictor.reconcile.bind(c.predictor);
    c.predictor.reconcile = (state, ageMs, ackInputSeq) => {
        reconcileCalls.push({ ageMs, ack: ackInputSeq });
        origReconcile(state, ageMs, ackInputSeq);
    };

    c.applyServerState(selfAt(530, 500), 20, 77);
    c.applyPendingReconcile(45);
    assert.equal(reconcileCalls.length, 1);
    assert.equal(reconcileCalls[0]?.ack, 77, 'ackInputSeq из снимка доходит до predictor.reconcile');
    assert.equal(reconcileCalls[0]?.ageMs, 45, 'при переданном возрасте на момент применения используется он');
    assert.ok(Math.abs(c.predictor.visual().y - 500) < 1e-6);
});

test('GameScene.handleSnapshot: colliders берутся из объединённой карты network.objects, а не из дельта-массива', async () => {
    const mod = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');
    const staticWall = objAt('wall-static', 1000, 1000);
    const newBox = objAt('box-new', 1200, 1000);
    // NetworkManager already merged the delta into network.objects (wall-static remains; msg.objects only contains changes).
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

    // Removing an entry from the merged map (removedObjects in NetworkManager) removes its collider on the next frame.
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

test('GameScene.handleSnapshot: маршрутизирует impact/zombieAggro в звуки в обход FX-пайплайна и экрана, не ломая playerShot', async () => {
    const mod = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');
    const self = selfAt(900, 900);
    const played: Array<{ key: string; opts: { volume?: number; rate?: number } }> = [];
    let flashes = 0;
    let sprites = 0;
    let fxEventTypes: string[] | null = null;

    const scene = Object.create(mod.GameScene.prototype) as Record<string, unknown>;
    Object.assign(scene, {
        network: {
            objects: new Map<string, ObjectState>(),
            self,
            playerId: 'p1',
            connectionState: 'ready',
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
        recoilByPlayer: new Map(),
        remoteWeaponIds: new Map(),
        remoteWeaponUpgraded: new Map(),
        zombieViews: new Map(),
        game: { events: { emit() {} } },
        cameras: { main: { shake() {}, worldView: { contains: () => false } } },
        flashManager: {
            createShotFlash() {
                flashes += 1;
            }
        },
        add: {
            sprite() {
                sprites += 1;
            }
        },
        effects: {
            handleEvents(events: readonly { type: string }[]) {
                fxEventTypes = events.map((e) => e.type);
            }
        },
        sound: {
            play(key: string, opts: { volume?: number; rate?: number }) {
                played.push({ key, opts });
                return true;
            },
            removeByKey: () => 0
        },
        time: { now: 1000 },
        lastDamageSoundAtMs: Number.NEGATIVE_INFINITY,
        lastPlayerId: 'p1',
        lastAmmoKey: `${self.weaponId}:${self.ammo}:${self.grenadeAmmo}:false`,
        lastOverlay: { text: '', visible: false }
    });

    const msg: SnapshotMessage = {
        v: 3,
        type: 'snapshot',
        baseline: false,
        tick: 2,
        serverTimeMs: 1000,
        self,
        players: [],
        objects: [],
        removedObjects: [],
        removedPlayers: [],
        events: [
            { type: 'impact', id: 'zombie-1', x: 920, y: 900, surface: 'flesh' },
            { type: 'impact', id: 'box-1', x: 930, y: 900, surface: 'wood' },
            { type: 'impact', id: 'bunker-1', x: 940, y: 900, surface: 'concrete' },
            { type: 'impact', id: 'boss', x: 950, y: 900, surface: 'metal' },
            { type: 'zombieAggro', id: 'zombie-2', x: 900 + 3300, y: 900 },
            { type: 'playerShot', playerId: 'p2', weaponId: 'assaultRifle', x: 1000, y: 900, angle: 0 }
        ]
    };

    (scene as unknown as { handleSnapshot(m: SnapshotMessage): void }).handleSnapshot(msg);

    const keys = played.map((p) => p.key);
    for (const k of ['impact_flesh', 'impact_wood', 'impact_concrete', 'impact_metal', 'zombie_scream']) {
        assert.ok(keys.includes(k), `сыгран звук ${k} (всего: ${keys.join(',')})`);
    }
    const scream = played.find((p) => p.key === 'zombie_scream');
    assert.ok(
        scream && scream.opts.volume !== undefined && scream.opts.volume >= 0.15,
        'дальний крик аггро играет слышно и с rate'
    );
    assert.equal(scream.opts.rate !== undefined, true, 'zombie_scream играется с rate');
    assert.equal(flashes, 1, 'чужой playerShot по-прежнему делает вспышку (не проглочен фильтром)');
    assert.ok(keys.includes('smg_shot_sound'), 'звук выстрела ПП проигран');
    assert.equal(sprites, 0, 'ни impact, ни zombieAggro не создают спрайт взрыва');
    assert.deepEqual(
        fxEventTypes,
        ['playerShot'],
        'в playServerEventsFeedback/EffectsManager попадает только playerShot'
    );
});

test('GameScene.handleSnapshot: пуля в своего героя озвучивается impact_flesh в дополнение к голосу урона и глушится SFX 0%', async () => {
    const { BOSS_ID } = await import('../../../shared/constants.ts');
    const mod = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');
    const self = selfAt(900, 900);
    const played: Array<{ key: string; opts: { volume?: number; rate?: number } }> = [];
    let flashes = 0;

    const scene = Object.assign(Object.create(mod.GameScene.prototype), {
        volumes: { sfx: 100, music: 100 },
        network: {
            objects: new Map<string, ObjectState>(),
            self,
            playerId: 'p1',
            connectionState: 'ready',
            getSnapshotServerAgeMs: () => 10,
            getSnapshotAgeMs: () => 10,
            isReady: () => true
        },
        localHero: {
            snapTo() {},
            applyServerState() {},
            flashDamage() {
                flashes += 1;
            },
            predictor: { visual: () => ({ x: 900, y: 900 }) }
        },
        inputManager: { syncWeaponId() {} },
        recoilByPlayer: new Map(),
        remoteWeaponIds: new Map(),
        remoteWeaponUpgraded: new Map(),
        zombieViews: new Map(),
        bossView: null,
        game: { events: { emit() {} } },
        cameras: { main: { shake() {}, worldView: { contains: () => false } } },
        flashManager: { createShotFlash() {} },
        add: { sprite: () => ({}) },
        sound: {
            play(key: string, opts: { volume?: number; rate?: number }) {
                played.push({ key, opts });
                return true;
            },
            removeByKey: () => 0
        },
        time: { now: 1000 },
        lastDamageSoundAtMs: Number.NEGATIVE_INFINITY,
        lastPlayerId: 'p1',
        lastAmmoKey: '',
        lastOverlay: { text: '', visible: false }
    });

    const makeMsg = (events: SnapshotMessage['events'], tick: number): SnapshotMessage => ({
        v: 3,
        type: 'snapshot',
        baseline: false,
        tick,
        serverTimeMs: 1000 + tick * 16,
        self,
        players: [],
        objects: [],
        removedObjects: [],
        removedPlayers: [],
        events
    });
    const runSnapshot = (events: SnapshotMessage['events'], tick: number) => {
        (scene as unknown as { handleSnapshot(m: SnapshotMessage): void }).handleSnapshot(makeMsg(events, tick));
    };

    // A robot boss bullet (ownerId BOSS_ID) hits our hero 'p1'.
    runSnapshot(
        [
            { type: 'playerShot', playerId: BOSS_ID, weaponId: 'assaultRifle', x: 700, y: 900, angle: 0 },
            { type: 'impact', id: 'p1', x: 910, y: 900, surface: 'flesh' },
            { type: 'playerDamaged', id: 'p1', damage: 26, x: 900, y: 900 }
        ],
        1
    );

    const fleshAfterFirst = played.filter((p) => p.key === 'impact_flesh');
    assert.equal(
        fleshAfterFirst.length,
        1,
        'снимок с попаданием пули в себя вызывает playSfx → sound.play impact_flesh ровно 1 раз'
    );
    assert.ok((fleshAfterFirst[0].opts.volume ?? 0) > 0.5, 'impact_flesh по нам громкий');
    assert.equal(typeof fleshAfterFirst[0].opts.rate, 'number', 'impact_flesh играет с rate');
    assert.ok(
        played.some((p) => p.key === 'damage_1' || p.key === 'damage_2'),
        'голосовой звук урона damage_1/damage_2 звучит вместе с impact_flesh (аддитивно)'
    );
    assert.equal(flashes, 1, 'красная вспышка урона от playerDamaged сохранилась');

    // At 0% SFX volume, the same playSfx path mutes impact_flesh (including a later snapshot after throttling).
    (scene as { volumes: { sfx: number; music: number } }).volumes = { sfx: 0, music: 100 };
    scene.time.now = 2000;
    runSnapshot([{ type: 'impact', id: 'p1', x: 910, y: 900, surface: 'flesh' }], 2);
    assert.equal(
        played.filter((p) => p.key === 'impact_flesh').length,
        1,
        'при громкости эффектов 0% новый impact_flesh не проигрывается'
    );
    assert.equal(
        (scene as unknown as { impactSoundState: { selfBulletAtMs: number } }).impactSoundState.selfBulletAtMs,
        2000,
        'планировщик selfBullet отработал штатно, звук погашен именно в playSfx'
    );
});
