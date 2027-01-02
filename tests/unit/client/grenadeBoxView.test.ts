import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import type Phaser from 'phaser';

import { GRENADE_BOX_HEIGHT, GRENADE_BOX_WIDTH } from '../../../shared/constants.ts';
import { PROTOCOL_VERSION, type ObjectState, type SelfState, type SnapshotMessage } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';
import { onHudAction, type HudActionPayload } from '../../../src/core/events.ts';
import type { GameScene } from '../../../src/scenes/GameScene.ts';
import type { ObjectViewSync } from '../../../src/view/objectView.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { OBJECT_VIEW, ObjectViewSync: ObjectViewSyncClass } =
    await loadSrcModule<typeof import('../../../src/view/objectView.ts')>('src/view/objectView.ts');
const { DEPTHS } = await loadSrcModule<typeof import('../../../src/view/depths.ts')>('src/view/depths.ts');
const { computeGrenadeBoxPrompt, pickInteractionPrompt } =
    await loadSrcModule<typeof import('../../../src/view/benchPrompt.ts')>('src/view/benchPrompt.ts');
const { GameScene: GameSceneClass } =
    await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');
const { NetworkManager: NetworkManagerClass } =
    await loadSrcModule<typeof import('../../../src/core/NetworkManager.ts')>('src/core/NetworkManager.ts');

function makeSelf(patch: Partial<SelfState> = {}): SelfState {
    return {
        id: 'p1',
        x: 1000,
        y: 1000,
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

function makeBox(patch: Partial<ObjectState> = {}): ObjectState {
    return { id: 'grenadeBox-130', type: 'grenadeBox', x: 1100, y: 1000, vx: 0, vy: 0, rotation: 0, ...patch };
}

test('OBJECT_VIEW.grenadeBox: отдельная текстура grenade-box, кадр __BASE, uniform height 76, DEPTHS.worldObject без тинта, 12 типов в OBJECT_VIEW', () => {
    assert.equal(Object.keys(OBJECT_VIEW).length, 12, 'OBJECT_VIEW содержит ровно 12 типов объектов');
    const spec = OBJECT_VIEW.grenadeBox;
    assert.ok(spec !== undefined);
    assert.equal(spec.texture, 'grenade-box');
    assert.equal(spec.frame, '__BASE');
    assert.equal(spec.height, GRENADE_BOX_HEIGHT);
    assert.equal(spec.height, 76);
    assert.equal(spec.displaySize, undefined, 'масштаб выставляется по height (uniform), без displaySize');
    assert.equal(spec.depth, DEPTHS.worldObject);
    assert.equal(DEPTHS.worldObject, 1);
    assert.equal(spec.tint, undefined);
});

test('ObjectViewSync создаёт для grenadeBox спрайт 112×76 (uniform scale 0.2 из кадра 560×380) на DEPTHS.worldObject и чистит за собой', () => {
    interface MockImg {
        texture: { key: string };
        frame: { name: string; realWidth: number; realHeight: number };
        x: number;
        y: number;
        scaleX: number;
        scaleY: number;
        depth: number;
        name: string;
        destroyed: boolean;
        data: Record<string, unknown>;
        setPosition(x: number, y: number): MockImg;
        setRotation(r: number): MockImg;
        setScale(s: number): MockImg;
        setDisplaySize(w: number, h: number): MockImg;
        setDepth(d: number): MockImg;
        setName(n: string): MockImg;
        setData(k: string, v: unknown): MockImg;
        destroy(): void;
    }
    const made: MockImg[] = [];
    const scene = {
        add: {
            image(x: number, y: number, texture: string, frame?: string): MockImg {
                const img: MockImg = {
                    texture: { key: texture },
                    frame: {
                        name: frame ?? '__BASE',
                        realWidth: texture === 'grenade-box' ? 560 : 128,
                        realHeight: texture === 'grenade-box' ? 380 : 128
                    },
                    x,
                    y,
                    scaleX: 1,
                    scaleY: 1,
                    depth: 0,
                    name: '',
                    destroyed: false,
                    data: {},
                    setPosition(px, py) {
                        this.x = px;
                        this.y = py;
                        return this;
                    },
                    setRotation() {
                        return this;
                    },
                    setScale(s) {
                        this.scaleX = s;
                        this.scaleY = s;
                        return this;
                    },
                    setDisplaySize(w, h) {
                        this.scaleX = w / this.frame.realWidth;
                        this.scaleY = h / this.frame.realHeight;
                        return this;
                    },
                    setDepth(d) {
                        this.depth = d;
                        return this;
                    },
                    setName(n) {
                        this.name = n;
                        return this;
                    },
                    setData(k, v) {
                        this.data[k] = v;
                        return this;
                    },
                    destroy() {
                        this.destroyed = true;
                    }
                };
                made.push(img);
                return img;
            }
        }
    } as unknown as Phaser.Scene;

    const sync: ObjectViewSync = new ObjectViewSyncClass(scene);
    const st = makeBox({ x: 1234, y: 2345 });
    sync.sync([st], 50, []);
    assert.equal(made.length, 1);
    const v = made[0]!;
    assert.equal(v.texture.key, 'grenade-box', 'текстура ровно grenade-box (не level1)');
    assert.equal(v.frame.name, '__BASE');
    assert.ok(Math.abs(v.scaleX - v.scaleY) < 1e-12, 'масштаб равномерный без искажения пропорции');
    assert.ok(Math.abs(v.frame.realWidth * v.scaleX - GRENADE_BOX_WIDTH) < 1e-9, 'ширина спрайта = 112 px');
    assert.ok(Math.abs(v.frame.realHeight * v.scaleY - GRENADE_BOX_HEIGHT) < 1e-9, 'высота спрайта = 76 px');
    assert.equal(v.depth, DEPTHS.worldObject);
    assert.equal(v.x, 1234);
    assert.equal(v.y, 2345);
    assert.equal(v.data['objType'], 'grenadeBox');
    assert.equal(v.destroyed, false);

    sync.sync([makeBox({ x: 1500, y: 2400 })], 0, []);
    assert.equal(made.length, 1, 'повторный sync переиспользует view');
    assert.equal(v.x, 1500);

    sync.sync([], 0, []);
    assert.equal(v.destroyed, true);
    assert.equal(sync.views.size, 0);
});

test('computeGrenadeBoxPrompt: радиус/ready/смерть и все 3 текстовых состояния, конвенция progressRatio как у станка', () => {
    const base = {
        ready: true,
        isDead: false,
        box: makeBox({ x: 1000, y: 1000 }),
        playerX: 1150,
        playerY: 1000,
        serverNowMs: 0
    };
    const hidden = { text: '', visible: false, progressRatio: null };
    assert.deepEqual(computeGrenadeBoxPrompt({ ...base, ready: false, grenadeAmmo: 0 }), hidden);
    assert.deepEqual(computeGrenadeBoxPrompt({ ...base, isDead: true, grenadeAmmo: 0 }), hidden);
    assert.deepEqual(computeGrenadeBoxPrompt({ ...base, box: null, grenadeAmmo: 0 }), hidden);
    assert.deepEqual(
        computeGrenadeBoxPrompt({ ...base, playerX: 1000 + 200.5, grenadeAmmo: 0 }),
        hidden,
        'вне радиуса 200'
    );
    assert.equal(
        computeGrenadeBoxPrompt({ ...base, playerX: 1000 + 200, grenadeAmmo: 0 }).visible,
        true,
        'ровно на 200 видна'
    );

    assert.deepEqual(computeGrenadeBoxPrompt({ ...base, grenadeAmmo: 0 }), {
        text: '[E / X] Пополнить гранаты',
        visible: true,
        progressRatio: null
    });
    assert.deepEqual(computeGrenadeBoxPrompt({ ...base, grenadeAmmo: 1 }), {
        text: '[E / X] Пополнить гранаты',
        visible: true,
        progressRatio: null
    });
    assert.deepEqual(computeGrenadeBoxPrompt({ ...base, grenadeAmmo: 2 }), {
        text: 'Запас гранат полон',
        visible: true,
        progressRatio: null
    });

    const cdBox = makeBox({ supply: { readyAtMs: 20_000 } });
    const r0 = computeGrenadeBoxPrompt({ ...base, box: cdBox, grenadeAmmo: 1, serverNowMs: 0 });
    assert.deepEqual(r0, { text: 'Пополнение гранат: 20 с', visible: true, progressRatio: 0 });
    const rHalf = computeGrenadeBoxPrompt({ ...base, box: cdBox, grenadeAmmo: 0, serverNowMs: 10_000 });
    assert.deepEqual(rHalf, { text: 'Пополнение гранат: 10 с', visible: true, progressRatio: 0.5 });
    const rLate = computeGrenadeBoxPrompt({ ...base, box: cdBox, grenadeAmmo: 0, serverNowMs: 19_200 });
    assert.equal(rLate.text, 'Пополнение гранат: 1 с', 'секунды округляются вверх, не меньше 1');
    assert.ok(rLate.progressRatio !== null && Math.abs(rLate.progressRatio - 0.96) < 1e-12);
    assert.ok(r0.progressRatio !== null && rHalf.progressRatio !== null && r0.progressRatio < rHalf.progressRatio);
    for (const r of [r0, rHalf, rLate]) {
        assert.ok(r.progressRatio !== null && r.progressRatio >= 0 && r.progressRatio <= 1, 'progressRatio в [0,1]');
    }

    // At readiness, readyAtMs <= serverNowMs: show the ready box state.
    assert.equal(
        computeGrenadeBoxPrompt({ ...base, box: cdBox, grenadeAmmo: 1, serverNowMs: 20_000 }).text,
        '[E / X] Пополнить гранаты'
    );
});

function vis(
    text: string,
    progressRatio: number | null
): { text: string; visible: boolean; progressRatio: number | null } {
    return { text, visible: true, progressRatio };
}

function makePromptMock(opts: {
    self: SelfState | null;
    objects: ObjectState[];
    extras?: Array<{ slotNumber: number; self: SelfState | null; isReady: boolean; x: number; y: number }>;
    closeHint?: boolean;
}) {
    const emitter = new EventEmitter();
    const game = { events: emitter } as unknown as Phaser.Game;
    const actions: HudActionPayload[] = [];
    onHudAction(game, (p) => actions.push(p));
    const net = {
        self: opts.self,
        isReady: () => true,
        getVisibleObjects: () => opts.objects,
        getEstimatedServerNowMs: () => 0,
        getSnapshotAgeMs: () => 0
    };
    const extras = (opts.extras ?? []).map((e) => ({
        slotNumber: e.slotNumber,
        network: {
            self: e.self,
            isReady: () => e.isReady,
            getSnapshotAgeMs: () => 0
        },
        hero: { predictor: { visual: () => ({ x: e.x, y: e.y }) } }
    }));
    const gs = Object.assign(Object.create(GameSceneClass.prototype), {
        game,
        network: net,
        extraLocalSlots: extras,
        coopCloseHint: opts.closeHint ?? false,
        lastActionKey: '',
        localHero: { predictor: { visual: () => ({ x: 9999, y: 9999 }) } }
    }) as unknown as GameScene;
    const push = (forceHidden = false): void =>
        (gs as unknown as { pushBenchPrompt(f?: boolean): void }).pushBenchPrompt(forceHidden);
    return { push, actions };
}

test('pickInteractionPrompt: зарядка станка выше всего, иначе ближайший видимый объект, ровно один источник', () => {
    const hidden = { text: '', visible: false, progressRatio: null };

    const chargingBench = vis('Модификация…', 0.3);
    const boxNear = vis('[E / X] Пополнить гранаты', null);
    assert.equal(
        pickInteractionPrompt({ prompt: chargingBench, dist: 199 }, { prompt: boxNear, dist: 50 }).source,
        'bench'
    );
    assert.equal(
        pickInteractionPrompt({ prompt: vis('[E / X] Улучшить', null), dist: 150 }, { prompt: boxNear, dist: 100 })
            .source,
        'grenadeBox'
    );
    assert.equal(
        pickInteractionPrompt({ prompt: vis('[E / X] Улучшить', null), dist: 100 }, { prompt: boxNear, dist: 150 })
            .source,
        'bench'
    );
    assert.equal(
        pickInteractionPrompt({ prompt: vis('[E / X] Улучшить', null), dist: 100 }, { prompt: boxNear, dist: 100 })
            .source,
        'bench'
    );
    assert.equal(
        pickInteractionPrompt({ prompt: hidden, dist: Infinity }, { prompt: boxNear, dist: 100 }).source,
        'grenadeBox'
    );
    assert.equal(
        pickInteractionPrompt({ prompt: hidden, dist: Infinity }, { prompt: hidden, dist: Infinity }).source,
        null
    );
});

test('NetworkManager сохраняет supply у grenadeBox из parseServerMessage и заменяет запись целиком при снятии кулдауна', () => {
    const fakeSocket = {
        readyState: 1,
        send() {},
        close() {},
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null
    };
    const nm = new NetworkManagerClass({ url: 'ws://127.0.0.1:1/ws', storage: null, autoConnect: false });
    try {
        const priv = nm as unknown as {
            ws: unknown;
            welcomedSocket: unknown;
            playerId: string | null;
            handleSnapshot(socket: unknown, msg: SnapshotMessage): void;
        };
        priv.ws = fakeSocket;
        priv.welcomedSocket = fakeSocket;
        priv.playerId = 'p1';
        nm.onSnapshot = () => {};

        const mkMsg = (obj: ObjectState, baseline: boolean): SnapshotMessage => ({
            v: PROTOCOL_VERSION,
            type: 'snapshot',
            baseline,
            tick: 1,
            serverTimeMs: 1000,
            self: makeSelf(),
            players: [],
            objects: [obj],
            removedPlayers: [],
            removedObjects: [],
            events: []
        });

        const m1 = parseServerMessage(mkMsg(makeBox({ supply: { readyAtMs: 99_000 } }), true));
        assert.ok(m1 !== null && m1.type === 'snapshot');
        priv.handleSnapshot(fakeSocket, m1);
        const seen1 = nm.getVisibleObjects().find((o) => o.type === 'grenadeBox');
        assert.deepEqual(seen1?.supply, { readyAtMs: 99_000 });

        // Cooldown ended: the server sends the same id without supply; NetworkManager does not retain the old supply.
        const m2 = parseServerMessage(mkMsg(makeBox(), false));
        assert.ok(m2 !== null && m2.type === 'snapshot');
        priv.handleSnapshot(fakeSocket, m2);
        const seen2 = nm.getVisibleObjects().find((o) => o.type === 'grenadeBox');
        assert.ok(seen2 !== undefined);
        assert.equal('supply' in seen2, false);
        assert.equal(seen2.supply, undefined);
    } finally {
        nm.destroy();
    }
});

test('GameScene.pushBenchPrompt: подсказка grenadeBox в hudAction (без префикса у P1, Игрок 2 у доп. слота), кооп closeHint и дедуп работают', () => {
    const box = makeBox({ x: 1000, y: 1000 });

    const h1 = makePromptMock({ self: makeSelf({ x: 1150, y: 1000, grenadeAmmo: 1 }), objects: [box] });
    h1.push();
    assert.deepEqual(h1.actions, [{ text: '[E / X] Пополнить гранаты', visible: true, progressRatio: null }]);
    h1.push();
    assert.equal(h1.actions.length, 1, 'дедуп по ключу не шлёт повторный hudAction');

    const hDead = makePromptMock({
        self: makeSelf({ x: 1150, y: 1000, grenadeAmmo: 1, isDead: true }),
        objects: [box]
    });
    hDead.push();
    assert.deepEqual(hDead.actions.at(-1), { text: '', visible: false, progressRatio: null });

    const hHint = makePromptMock({
        self: makeSelf({ x: 100, y: 100, grenadeAmmo: 1 }),
        objects: [box],
        closeHint: true
    });
    hHint.push();
    assert.deepEqual(hHint.actions.at(-1), {
        text: 'Подойдите ближе друг к другу',
        visible: true,
        progressRatio: null
    });

    // Dead P1 and living P2 (slot 2) are near the box: the prompt has the player 2 prefix and uses P2 grenades.
    const hCoop = makePromptMock({
        self: makeSelf({ x: 1150, y: 1000, grenadeAmmo: 0, isDead: true }),
        objects: [box],
        extras: [
            {
                slotNumber: 2,
                self: makeSelf({ id: 'p2', x: 1150, y: 1000, grenadeAmmo: 1 }),
                isReady: true,
                x: 1150,
                y: 1000
            }
        ]
    });
    hCoop.push();
    assert.deepEqual(hCoop.actions.at(-1), {
        text: 'Игрок 2: [E / X] Пополнить гранаты',
        visible: true,
        progressRatio: null
    });

    // An extra slot that is not ready does not produce a prompt.
    const hNotReady = makePromptMock({
        self: null,
        objects: [box],
        extras: [
            {
                slotNumber: 2,
                self: makeSelf({ id: 'p2', x: 1150, y: 1000, grenadeAmmo: 0 }),
                isReady: false,
                x: 1150,
                y: 1000
            }
        ]
    });
    hNotReady.push();
    assert.deepEqual(hNotReady.actions.at(-1), { text: '', visible: false, progressRatio: null });

    // The box cooldown bar reaches the HUD.
    const hCd = makePromptMock({
        self: makeSelf({ x: 1150, y: 1000, grenadeAmmo: 0 }),
        objects: [makeBox({ x: 1000, y: 1000, supply: { readyAtMs: 10_000 } })]
    });
    hCd.push();
    assert.deepEqual(hCd.actions.at(-1), {
        text: 'Пополнение гранат: 10 с',
        visible: true,
        progressRatio: 0.5
    });
});

test('grenadeBox refill plays no sound (no reload or other sfx on ammo refill)', () => {
    const box = makeBox({ x: 1100, y: 1000, supply: { readyAtMs: 21_000 } });
    const sfxCalls: Array<{ key: string; opts?: { volume?: number; rate?: number } }> = [];
    const soundPlayCalls: Array<{ key: string; opts?: { volume?: number; rate?: number } }> = [];
    const removedKeys: string[] = [];
    const appliedAmmo: number[] = [];
    let currentSelf = makeSelf({ x: 1000, y: 1000, grenadeAmmo: 0 });

    const network = {
        self: currentSelf,
        objects: new Map<string, ObjectState>([[box.id, box]]),
        playerId: 'p1',
        connectionState: 'ready',
        isReady: () => true,
        getSnapshotServerAgeMs: () => 10,
        getSnapshotAgeMs: () => 10,
        getEstimatedServerNowMs: () => 1000,
        getVisibleObjects: () => [box]
    };

    const scene = Object.assign(Object.create(GameSceneClass.prototype), {
        network,
        localHero: {
            snapTo() {},
            applyServerState(s: SelfState) {
                appliedAmmo.push(s.grenadeAmmo);
            },
            flashDamage() {},
            predictor: { visual: () => ({ x: currentSelf.x, y: currentSelf.y }) }
        },
        inputManager: { syncWeaponId() {} },
        recoilByPlayer: new Map(),
        remoteWeaponIds: new Map(),
        remoteWeaponUpgraded: new Map(),
        zombieViews: new Map(),
        bossView: null,
        extraLocalSlots: [],
        coopCloseHint: false,
        lastActionKey: '',
        game: { events: { emit() {} } },
        cameras: { main: { shake() {}, worldView: { contains: () => false } } },
        flashManager: { createShotFlash() {} },
        add: { sprite: () => ({}) },
        volumes: { sfx: 100, music: 100 },
        sound: {
            play(key: string, opts?: { volume?: number; rate?: number }) {
                soundPlayCalls.push(opts === undefined ? { key } : { key, opts });
                return true;
            },
            removeByKey(key: string) {
                removedKeys.push(key);
                return 0;
            }
        },
        time: { now: 1000 },
        lastDamageSoundAtMs: Number.NEGATIVE_INFINITY,
        lastPlayerId: 'p1',
        lastAmmoKey: '',
        lastOverlay: { text: '', visible: false },
        deathSoundState: null,
        reloadSoundState: null
    }) as GameScene;

    const protoPlaySfx = (
        GameSceneClass.prototype as unknown as {
            playSfx(key: string, opts?: { volume?: number; rate?: number }): void;
        }
    ).playSfx;
    (scene as unknown as { playSfx(key: string, opts?: { volume?: number; rate?: number }): void }).playSfx = (
        key,
        opts
    ) => {
        sfxCalls.push(opts === undefined ? { key } : { key, opts });
        protoPlaySfx.call(scene, key, opts);
    };

    const runSnapshot = (grenadeAmmo: number, tick: number, baseline = false): void => {
        currentSelf = makeSelf({ x: 1000, y: 1000, grenadeAmmo });
        network.self = currentSelf;
        const msg: SnapshotMessage = {
            v: PROTOCOL_VERSION,
            type: 'snapshot',
            baseline,
            tick,
            serverTimeMs: 1000 + tick * 16,
            self: currentSelf,
            players: [],
            objects: [],
            removedObjects: [],
            removedPlayers: [],
            events: []
        };
        (scene as unknown as { handleSnapshot(m: SnapshotMessage): void }).handleSnapshot(msg);
    };

    runSnapshot(0, 1);
    assert.equal(appliedAmmo.at(-1), 0);
    assert.equal(sfxCalls.length, 0, 'первый снимок без гранат не даёт SFX');
    assert.equal(soundPlayCalls.length, 0, 'первый снимок без гранат не вызывает sound.play');

    // Refill 0 → 2 for a living hero outside baseline: only self.grenadeAmmo changes and events are empty.
    const ammoBeforeRefill = currentSelf.grenadeAmmo;
    sfxCalls.length = 0;
    soundPlayCalls.length = 0;
    removedKeys.length = 0;
    runSnapshot(2, 2);

    assert.ok(currentSelf.grenadeAmmo > ammoBeforeRefill, 'self.grenadeAmmo вырос 0 → 2');
    assert.equal(appliedAmmo.at(-1), 2, 'пополнение дошло до localHero.applyServerState');
    assert.deepEqual(sfxCalls, [], 'при пополнении гранат ни один playSfx не вызывается');
    assert.deepEqual(soundPlayCalls, [], 'при пополнении гранат ни один sound.play не вызывается');
    assert.ok(!removedKeys.includes('reload'), 'пополнение гранат не обрывает канал reload');

    // An increase from 1 → 2 outside baseline is also silent.
    runSnapshot(1, 3);
    sfxCalls.length = 0;
    soundPlayCalls.length = 0;
    runSnapshot(2, 4);
    assert.equal(appliedAmmo.at(-1), 2, 'self.grenadeAmmo вырос 1 → 2');
    assert.deepEqual(sfxCalls, [], 'рост 1 → 2 тоже без playSfx');
    assert.deepEqual(soundPlayCalls, [], 'рост 1 → 2 тоже без sound.play');
});

test('grenadeBox refill has no supply-sound scheduler in sources', () => {
    const benchSource = readFileSync(new URL('../../../src/view/benchPrompt.ts', import.meta.url), 'utf8');
    const sceneSource = readFileSync(new URL('../../../src/scenes/GameScene.ts', import.meta.url), 'utf8');
    const fnNeedle = ['stepGrenade', 'SupplySound'].join('');
    const stateNeedle = ['grenadeSupply', 'SoundState'].join('');
    assert.ok(!benchSource.includes(fnNeedle), 'benchPrompt.ts больше не содержит планировщик звука пополнения');
    assert.ok(!sceneSource.includes(fnNeedle), 'GameScene.ts больше не вызывает планировщик звука пополнения');
    assert.ok(!sceneSource.includes(stateNeedle), 'GameScene.ts больше не хранит состояние звука пополнения');
});
