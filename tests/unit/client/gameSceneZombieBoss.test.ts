import assert from 'node:assert/strict';
import fs from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import type Phaser from 'phaser';

import { BOSS_ID } from '../../../shared/constants.ts';
import type { GameEvent, ImpactEvent, PlayerState, SelfState, SnapshotMessage } from '../../../shared/protocol.ts';
import { createMemoryStorage } from '../../../shared/sessionEnv.ts';
import type { RemotePlayerViewState, WebSocketLike } from '../../../src/core/NetworkManager.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

type GameSceneModule = typeof import('../../../src/scenes/GameScene.ts');
type NetworkModule = typeof import('../../../src/core/NetworkManager.ts');

const gameSceneMod = await loadSrcModule<GameSceneModule>('src/scenes/GameScene.ts');
const netMod = await loadSrcModule<NetworkModule>('src/core/NetworkManager.ts');
const { GameScene } = gameSceneMod;
const robotArtMod = await loadSrcModule<typeof import('../../../src/view/robotBossArt.ts')>('src/view/robotBossArt.ts');

const level1Json = JSON.parse(
    fs.readFileSync(fileURLToPath(new URL('../../../public/assets/texture/level1.json', import.meta.url)), 'utf8')
) as { frames: Record<string, { frame: { w: number; h: number } }> };

function frameSize(name: string): { realWidth: number; realHeight: number } {
    const f = level1Json.frames[name]?.frame;
    return f ? { realWidth: f.w, realHeight: f.h } : { realWidth: 310, realHeight: 224 };
}

interface MockImage {
    texture: string;
    frame: { name: string; realWidth: number; realHeight: number };
    name: string;
    x: number;
    y: number;
    rotation: number;
    originX: number;
    originY: number;
    scaleX: number;
    scaleY: number;
    alpha: number;
    depth: number;
    visible: boolean;
    active: boolean;
    blendMode: string | number;
    destroyCount: number;
    setTexture(key: string, frame?: string, updateSize?: boolean, updateOrigin?: boolean): MockImage;
    setFrame(frame: string): MockImage;
    setOrigin(x: number, y?: number): MockImage;
    setPosition(x: number, y: number): MockImage;
    setRotation(r: number): MockImage;
    setScale(x: number, y?: number): MockImage;
    setDisplaySize(w: number, h: number): MockImage;
    setAlpha(a: number): MockImage;
    setVisible(v: boolean): MockImage;
    setActive(v: boolean): MockImage;
    setDepth(d: number): MockImage;
    setBlendMode(m: string | number): MockImage;
    setName(n: string): MockImage;
    setFlip(): MockImage;
    setData(): MockImage;
    setTint(t?: number): MockImage;
    clearTint(): MockImage;
    tint: number | null;
    destroy(): void;
}

function makeImageFactory(images: MockImage[]) {
    return (x: number, y: number, texture: string, frame?: string): MockImage => {
        const fn = frame ?? '__BASE';
        const img: MockImage = {
            texture,
            frame: { name: fn, ...frameSize(fn) },
            name: '',
            x,
            y,
            rotation: 0,
            originX: 0.5,
            originY: 0.5,
            scaleX: 1,
            scaleY: 1,
            alpha: 1,
            tint: null,
            depth: 0,
            visible: true,
            active: true,
            blendMode: 0,
            destroyCount: 0,
            setTexture(key, f) {
                this.texture = key;
                const n = f ?? '__BASE';
                this.frame = { name: n, ...frameSize(n) };
                return this;
            },
            setFrame(f) {
                this.frame = { name: f, ...frameSize(f) };
                return this;
            },
            setOrigin(px, py = px) {
                this.originX = px;
                this.originY = py;
                return this;
            },
            setPosition(px, py) {
                this.x = px;
                this.y = py;
                return this;
            },
            setRotation(r) {
                this.rotation = r;
                return this;
            },
            setScale(sx, sy = sx) {
                this.scaleX = sx;
                this.scaleY = sy;
                return this;
            },
            setDisplaySize(w, h) {
                this.scaleX = w / this.frame.realWidth;
                this.scaleY = h / this.frame.realHeight;
                return this;
            },
            setAlpha(a) {
                this.alpha = a;
                return this;
            },
            setVisible(v) {
                this.visible = v;
                return this;
            },
            setActive(v) {
                this.active = v;
                return this;
            },
            setDepth(d) {
                this.depth = d;
                return this;
            },
            setBlendMode(m) {
                this.blendMode = m;
                return this;
            },
            setName(n) {
                this.name = n;
                return this;
            },
            setFlip() {
                return this;
            },
            setData() {
                return this;
            },
            setTint(t?: number) {
                this.tint = t ?? 0;
                return this;
            },
            clearTint() {
                this.tint = null;
                return this;
            },
            destroy() {
                this.destroyCount += 1;
            }
        };
        images.push(img);
        return img;
    };
}

function makeGameSceneViewMock(remotesRef: { current: RemotePlayerViewState[] }) {
    const images: MockImage[] = [];
    const spriteCalls: string[] = [];
    const canvasKeys = new Set<string>();
    const gradient = { addColorStop() {} };
    const ctx = new Proxy(
        {
            createRadialGradient: () => gradient,
            createLinearGradient: () => gradient
        } as Record<string, unknown>,
        {
            get(target, prop: string) {
                if (prop in target) return target[prop];
                return () => {};
            },
            set(target, prop: string, value) {
                target[prop] = value;
                return true;
            }
        }
    );

    interface FakeLoop {
        key: string;
        volume: number;
        stopCalls: number;
        destroyCalls: number;
        playCalls: number;
        setVolume(v: number): unknown;
        play(): boolean;
        stop(): boolean;
        destroy(): void;
    }
    const loops: FakeLoop[] = [];
    const removedKeys: string[] = [];
    const soundPlayed: Array<{ key: string; volume?: number; rate?: number }> = [];

    const scene: Record<string, unknown> = {
        images,
        game: { renderer: {}, events: { emit() {} } },
        textures: {
            exists: (key: string) => key === 'level1-objects' || canvasKeys.has(key),
            get: () => null,
            createCanvas(key: string, w: number, h: number) {
                void w;
                void h;
                canvasKeys.add(key);
                return { context: ctx, refresh() {} };
            }
        },
        add: {
            image: makeImageFactory(images),
            sprite(x: number, y: number, key: string, frame?: string) {
                spriteCalls.push(`${key}:${frame ?? ''}`);
                return makeImageFactory([])(x, y, key, frame);
            }
        },
        cameras: { main: { worldView: { x: 0, y: 0, width: 4000, height: 4000 }, shake() {} } },
        sound: {
            locked: false,
            loops,
            add(key: string, config: { loop: boolean; volume: number }) {
                const loop: FakeLoop = {
                    key,
                    volume: config.volume,
                    stopCalls: 0,
                    destroyCalls: 0,
                    playCalls: 0,
                    setVolume(v: number) {
                        this.volume = v;
                        return this;
                    },
                    play() {
                        this.playCalls += 1;
                        return true;
                    },
                    stop() {
                        this.stopCalls += 1;
                        return true;
                    },
                    destroy() {
                        this.destroyCalls += 1;
                    }
                };
                loops.push(loop);
                return loop;
            },
            play(key: string, opts?: { volume?: number; rate?: number }) {
                soundPlayed.push({ key, volume: opts?.volume, rate: opts?.rate });
                return true;
            },
            removeByKey(key: string) {
                removedKeys.push(key);
                return 0;
            }
        },
        localHero: { predictor: { visual: () => ({ x: 3000, y: 3000 }) }, destroy() {} },
        flashManager: { createShotFlash() {} },
        effects: null, // low графика: EffectsManager отсутствует — все наши view обязаны работать
        network: {
            playerId: 'p1',
            self: null,
            objects: new Map(),
            connectionState: 'connected',
            isReady: () => true,
            getSnapshotAgeMs: () => 0,
            getNowMs: () => 1000,
            getRemotePlayers: () => remotesRef.current,
            getVisibleObjects: () => []
        },
        remoteSprites: new Map(),
        remoteRigLayers: new Map(),
        remoteWeaponIds: new Map(),
        remoteWeaponUpgraded: new Map(),
        recoilByPlayer: new Map(),
        prevMap: new Map(),
        remoteWalkAnims: new Map(),
        remoteLegGaits: new Map(),
        localWalkAnim: { reset() {} },
        zombieViews: new Map(),
        bossView: null,
        zombieBossView: null,
        fireFx: null,
        bloodFx: null,
        benchOverlay: null,
        electricFx: null,
        music: null,
        hordeAudioPrefetch: null,
        grenadeGraphics: null,
        unsubscribeUiReady: null,
        scale: { off() {} },
        objectViewSync: { destroyAll() {} },
        inputManager: { destroy() {} },
        lastOverlay: { text: '', visible: false },
        pushBenchPrompt() {},
        volumes: { sfx: 100, music: 100 }
    };
    return { scene, images, spriteCalls, loops, removedKeys, soundPlayed };
}

interface BossInternals {
    syncRemotePlayers(delta?: number): RemotePlayerViewState[];
    cleanupScene(): void;
    zombieBossView: { torso: unknown; destroy(): void } | null;
    bossView: { body: unknown; destroy(): void } | null;
    fireFx: { destroy(): void } | null;
    bloodFx: { destroy(): void } | null;
}

test('GameScene.syncRemotePlayers: робот и зомби-босс делят BOSS_ID без перекрёстных утечек, без human-рига, cleanupScene всё чистит', async () => {
    const { BloodFxManager } =
        await loadSrcModule<typeof import('../../../src/view/bloodFx.ts')>('src/view/bloodFx.ts');
    const { FireFxManager } = await loadSrcModule<typeof import('../../../src/view/fireFx.ts')>('src/view/fireFx.ts');

    const remotesRef = {
        current: [
            {
                id: BOSS_ID,
                x: 3100,
                y: 3000,
                rotation: 0.2,
                hp: 80,
                isDead: false,
                teleportSeq: 1,
                bossKind: 'zombie' as const
            }
        ] as RemotePlayerViewState[]
    };
    const { scene, images, spriteCalls, loops, removedKeys, soundPlayed } = makeGameSceneViewMock(remotesRef);
    const gs = Object.assign(Object.create(GameScene.prototype), scene) as unknown as BossInternals;
    gs.bloodFx = new BloodFxManager(scene as unknown as Phaser.Scene) as unknown as { destroy(): void };
    gs.fireFx = new FireFxManager(scene as unknown as Phaser.Scene) as unknown as { destroy(): void };

    const callSync = (): void => {
        (GameScene.prototype as unknown as BossInternals).syncRemotePlayers.call(gs, 16.7);
    };

    // 1. Зомби-босс: только ZombieBossView, ни BossView, ни human Sprite, ни ZombieView.
    callSync();
    const zbView1 = gs.zombieBossView;
    assert.ok(zbView1 !== null, 'создан ZombieBossView');
    assert.equal(gs.bossView, null, 'BossView робота не создан');
    assert.equal((scene.remoteSprites as Map<string, unknown>).size, 0, 'человеческий remoteSprite не создан');
    assert.equal((scene.zombieViews as Map<string, unknown>).size, 0, 'ZombieView для BOSS_ID не создан');
    assert.equal(spriteCalls.length, 0, 'add.sprite для героя не вызывался');
    const zbTorsoImg = images.find((i) => i.texture === 'zombie-boss-torso');
    assert.ok(zbTorsoImg, 'есть Image торса зомби-босса');
    assert.ok(Math.abs(zbTorsoImg.x - 3100) < 1e-6 && Math.abs(zbTorsoImg.y - 3000) < 1e-6);

    callSync();
    assert.equal(gs.zombieBossView, zbView1, 'повторный кадр зомби-босса переиспользует тот же ZombieBossView');
    assert.ok(!removedKeys.includes('boss_roar'), 'пока зомби-босс жив removeByKey(boss_roar) не вызывается');
    const firstLifeLoops = loops.slice();
    assert.ok(firstLifeLoops.length >= 1, 'на близком боссе сердце запущено');

    // 2. Переход на робота без bossKind: ZombieBossView уничтожен ровно один раз, появляется BossView, сердце и рык сняты.
    remotesRef.current = [{ id: BOSS_ID, x: 3200, y: 3100, rotation: -0.3, hp: 90, isDead: false, teleportSeq: 2 }];
    callSync();
    assert.ok(removedKeys.includes('boss_roar'), 'при переключении на робота вызван removeByKey(boss_roar)');
    assert.ok(
        firstLifeLoops.every((l) => l.stopCalls === 1 && l.destroyCalls === 1),
        'все heart-циклы первого вида остановлены при смене вида'
    );
    assert.equal(gs.zombieBossView, null);
    assert.equal(zbTorsoImg.destroyCount, 1, 'Image торса зомби-босса уничтожен при смене вида');
    const rbView1 = gs.bossView;
    assert.ok(rbView1 !== null, 'создан BossView робота');
    const robotBodyImg = images.find((i) => i.name === 'bossBody');
    assert.ok(robotBodyImg);
    assert.equal(
        robotBodyImg.texture,
        'robot-boss-torso-ok',
        'робот рисуется многослойно со здоровой текстурой торса robot-boss-torso-ok'
    );
    assert.equal(robotBodyImg.originX, robotArtMod.RB_TORSO_LAYER.originX);
    assert.equal(robotBodyImg.scaleX, 1);
    assert.ok(
        images.some((i) => i.name === 'bossLegL' && !i.destroyCount),
        'у робота есть живая левая нога bossLegL'
    );
    assert.ok(
        images.some((i) => i.name === 'bossLegR' && !i.destroyCount),
        'у робота есть живая правая нога bossLegR'
    );

    callSync();
    assert.equal(gs.bossView, rbView1, 'робот переиспользует свой BossView');
    assert.equal(spriteCalls.length, 0, 'робот по-прежнему без human-спрайта');
    assert.ok(!soundPlayed.some((s) => s.key === 'boss_roar'), 'при роботе boss_roar никогда не проигрывается');
    assert.equal(
        removedKeys.filter((k) => k === 'boss_roar').length,
        1,
        'removeByKey(boss_roar) зовётся только при снятии вида'
    );

    // 3. Исчезновение босса из remotes (removedPlayers): оба вида убраны.
    remotesRef.current = [];
    callSync();
    assert.equal(gs.bossView, null);
    assert.equal(gs.zombieBossView, null);
    assert.equal(robotBodyImg.destroyCount, 1, 'Image робота уничтожен при исчезновении босса');

    // 4. Снова зомби-босс (новая жизнь), затем cleanupScene уничтожает всё, включая fireFx/bloodFx.
    remotesRef.current = [
        {
            id: BOSS_ID,
            x: 3300,
            y: 3200,
            rotation: 0,
            hp: 100,
            isDead: false,
            teleportSeq: 3,
            bossKind: 'zombie' as const
        }
    ];
    // SFX-слайдер на 50%: boss_roar идёт через playSfx и масштабируется ровно один раз.
    (gs as unknown as { volumes: { sfx: number; music: number } }).volumes = { sfx: 50, music: 100 };
    callSync();
    const zbView2 = gs.zombieBossView;
    assert.ok(zbView2 !== null && zbView2 !== zbView1, 'новый ZombieBossView на новую жизнь');
    const roarPlays = soundPlayed.filter((s) => s.key === 'boss_roar');
    assert.equal(roarPlays.length, 1, 'на свежий зомби-босс hp=100 прозвучал ровно один boss_roar');
    assert.equal(roarPlays[0].rate, 1, 'boss_roar играет с rate 1');
    const effectsMod = await loadSrcModule<typeof import('../../../src/view/effects.ts')>('src/view/effects.ts');
    const animMod =
        await loadSrcModule<typeof import('../../../src/view/zombieBossAnim.ts')>('src/view/zombieBossAnim.ts');
    const distBossHero = Math.hypot(3300 - 3000, 3200 - 3000);
    const expectedBaseRoar = Math.min(
        1,
        effectsMod.computeAdaptiveVolume(distBossHero, animMod.ZB_ROAR_MAX_DIST, animMod.ZB_ROAR_FAR_RATIO) *
            animMod.ZB_ROAR_BASE_VOLUME
    );
    assert.ok(
        Math.abs((roarPlays[0].volume ?? 0) - expectedBaseRoar * 0.5) < 1e-9,
        `громкость boss_roar = base(${expectedBaseRoar.toFixed(4)}) × 0.5 ровно один раз (факт ${roarPlays[0].volume})`
    );
    assert.equal(
        removedKeys.filter((k) => k === 'boss_roar').length,
        1,
        'после старта рыка removeByKey не вызывался и не оборвал его'
    );

    // Огонь на земле для fireFx — проверяем, что cleanupScene и его тоже уничтожит.
    const fireImgsBefore = images.filter(
        (i) => i.name.startsWith('fireGlow:') || i.name.startsWith('fireFlame:')
    ).length;
    const fireFxAny = gs.fireFx as unknown as {
        update(states: unknown[], nowMs: number, view: unknown): void;
    };
    fireFxAny.update([{ id: 'fire-1', type: 'fire', x: 100, y: 100, vx: 0, vy: 0, rotation: 0, radius: 115 }], 1000, {
        x: 0,
        y: 0,
        width: 1000,
        height: 1000
    });
    assert.equal(images.filter((i) => i.name.startsWith('fireGlow:')).length > fireImgsBefore, true);

    (GameScene.prototype as unknown as BossInternals).cleanupScene.call(gs);
    assert.equal(gs.zombieBossView, null);
    assert.equal(gs.bossView, null);
    assert.equal(gs.fireFx, null);
    assert.equal(gs.bloodFx, null);
    assert.ok(removedKeys.filter((k) => k === 'boss_roar').length >= 2, 'cleanupScene (SHUTDOWN) удаляет boss_roar');
    assert.ok(
        loops.every((l) => l.stopCalls === 1 && l.destroyCalls === 1),
        'cleanupScene оставил ноль неочищенных heart-циклов'
    );
    assert.ok(
        images.every((i) => i.destroyCount <= 1),
        'ни один Image не уничтожен дважды'
    );
    assert.ok(
        images
            .filter((i) => i.name.startsWith('fireGlow:') || i.name.startsWith('fireFlame:'))
            .every((i) => i.destroyCount === 1),
        'cleanupScene уничтожил FireFxManager'
    );
});

test('GameScene.syncRemotePlayers: горящий зомби-босс (isDead: true, bossKind: zombie) держит ZombieBossView до взрыва и не создаёт BossView', async () => {
    const remotesRef: { current: RemotePlayerViewState[] } = {
        current: [
            {
                id: BOSS_ID,
                x: 3100,
                y: 3000,
                rotation: 0.2,
                hp: 5,
                isDead: false,
                teleportSeq: 4,
                bossKind: 'zombie' as const
            }
        ]
    };
    const { scene, images, removedKeys, soundPlayed, loops } = makeGameSceneViewMock(remotesRef);
    const gs = Object.assign(Object.create(GameScene.prototype), scene) as unknown as BossInternals;

    const callSync = (): void => {
        (GameScene.prototype as unknown as BossInternals).syncRemotePlayers.call(gs, 16.7);
    };

    callSync();
    const zbView = gs.zombieBossView;
    assert.ok(zbView !== null, 'живой зомби-босс создал ZombieBossView');
    const zbTorsoImg = images.find((i) => i.texture === 'zombie-boss-torso');
    assert.ok(zbTorsoImg);
    const heartLoops = loops.slice();
    assert.ok(heartLoops.length >= 1 && heartLoops.every((l) => l.stopCalls === 0));

    // Переход в горение: сервер оставляет BOSS_ID в players с isDead: true, hp: 0, bossKind: 'zombie'.
    remotesRef.current = [
        {
            id: BOSS_ID,
            x: 3100,
            y: 3000,
            rotation: 0.2,
            hp: 0,
            isDead: true,
            teleportSeq: 4,
            bossKind: 'zombie' as const
        }
    ];
    callSync();
    assert.equal(gs.zombieBossView, zbView, 'ZombieBossView НЕ уничтожается при isDead: true у зомби-босса');
    assert.equal(zbTorsoImg.destroyCount, 0, 'торс зомби-босса продолжает жить в горении');
    assert.equal(gs.bossView, null, 'BossView робота НЕ создаётся для горящего зомби-босса');
    assert.equal((scene.remoteSprites as Map<string, unknown>).size, 0, 'человеческий спрайт не создаётся');
    assert.ok(
        heartLoops.every((l) => l.volume === 0 || l.stopCalls >= 1),
        'сердцебиение начало гаснуть в горении'
    );

    // Симулируем ~1 с горения (60 кадров по 16.7 мс из 1600 мс ZB_DEATH_BURN_MS): вид продолжает жить и обновляться.
    for (let f = 0; f < 60; f++) callSync();
    assert.equal(gs.zombieBossView, zbView, 'ZombieBossView жив на протяжении горения');
    assert.equal(zbTorsoImg.destroyCount, 0);
    assert.ok(
        heartLoops.every((l) => l.stopCalls === 1 && l.destroyCalls === 1),
        'сердцебиение полностью остановлено и уничтожено после fade-out в горении'
    );
    assert.equal(
        images.filter((i) => i.texture === 'zb-flame' && i.visible).length,
        5,
        'на горящем корпусе видны 5 языков bodyFlames (engineFlames скрыты)'
    );

    const agonyRoars = soundPlayed.filter((s) => s.key === 'boss_roar' && s.rate === 0.8);
    assert.equal(agonyRoars.length, 1, 'агония boss_roar rate 0.8 сыграла ровно 1 раз на переход в смерть');
    assert.ok(!removedKeys.includes('boss_roar'), 'пока тело горит, removeByKey(boss_roar) НЕ вызывается');

    // Следующие кадры горения продолжают update без повторной агонии и без destroy.
    callSync();
    callSync();
    assert.equal(gs.zombieBossView, zbView);
    assert.equal(soundPlayed.filter((s) => s.key === 'boss_roar' && s.rate === 0.8).length, 1);
    assert.equal(zbTorsoImg.destroyCount, 0);

    // Взрыв: сервер убрал BOSS_ID из players (removedPlayers) → ZombieBossView.destroy() и removeByKey('boss_roar') ровно 1 раз.
    remotesRef.current = [];
    callSync();
    assert.equal(gs.zombieBossView, null, 'после исчезновения boss из remotes ZombieBossView очищен');
    assert.equal(zbTorsoImg.destroyCount, 1, 'торс уничтожен ровно 1 раз');
    assert.equal(removedKeys.filter((k) => k === 'boss_roar').length, 1, 'removeByKey(boss_roar) вызван ровно 1 раз');
    callSync();
    assert.equal(zbTorsoImg.destroyCount, 1, 'повторный кадр без босса не вызывает повторный destroy');
    assert.equal(removedKeys.filter((k) => k === 'boss_roar').length, 1);

    (GameScene.prototype as unknown as BossInternals).cleanupScene.call(gs);
});

test('GameScene.handleSnapshot: explosion kind:blood → spawnBossBurst(angle) + barrel_explosion/impact_flesh без дублей/boss_step/fireball; attackKind → queueWindup', () => {
    const self: SelfState = {
        id: 'p1',
        x: 3000,
        y: 3000,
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
        grenadeAmmo: 2
    };
    const bursts: Array<[number, number, number | undefined]> = [];
    const burstColliders: Array<readonly unknown[] | undefined> = [];
    const windups: Array<{ angle: number; kind: string | undefined }> = [];
    const bites: number[] = [];
    const impacts: Array<readonly unknown[]> = [];
    const soundPlayed: Array<{ key: string; volume?: number; rate?: number }> = [];
    const fxHandled: GameEvent[][] = [];
    let explosionSprites = 0;
    let shakes = 0;

    const scene = Object.assign(Object.create(GameScene.prototype), {
        volumes: { sfx: 100, music: 100 },
        network: {
            objects: new Map(),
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
            predictor: { visual: () => ({ x: 3000, y: 3000 }) }
        },
        inputManager: { syncWeaponId() {} },
        game: { events: { emit() {} } },
        flashManager: { createShotFlash() {} },
        add: {
            sprite: (_x: number, _y: number, key: string) => {
                if (key === 'explosion') explosionSprites += 1;
                return {
                    setScale() {
                        return this;
                    },
                    setDepth() {
                        return this;
                    },
                    once() {
                        return this;
                    },
                    play() {
                        return this;
                    }
                };
            }
        },
        cameras: {
            main: {
                shake() {
                    shakes += 1;
                },
                worldView: { x: 0, y: 0, width: 6000, height: 6000, contains: () => true }
            }
        },
        effects: { handleEvents: (evs: readonly GameEvent[]) => fxHandled.push([...evs]) },
        sound: {
            play(key: string, opts?: { volume?: number; rate?: number }) {
                soundPlayed.push({ key, volume: opts?.volume, rate: opts?.rate });
            },
            removeByKey() {}
        },
        bloodFx: {
            handleEvents() {},
            spawnBossBurst(x: number, y: number, _nowMs: number, angle?: number, colliders?: readonly unknown[]) {
                bursts.push([x, y, angle]);
                burstColliders.push(colliders);
            }
        },
        zombieBossView: {
            queueWindup(angle: number, _nowMs: number, attackKind?: string) {
                windups.push({ angle, kind: attackKind });
            }
        },
        zombieViews: new Map([
            [
                'zombie-1',
                {
                    queueBite: () => bites.push(1),
                    noteImpact: (...args: readonly unknown[]) => impacts.push(args),
                    destroy() {}
                }
            ]
        ]),
        bossView: null,
        time: { now: 777 },
        lastDamageSoundAtMs: Number.NEGATIVE_INFINITY,
        lastPlayerId: 'p1',
        lastAmmoKey: '',
        lastOverlay: { text: '', visible: false },
        recoilByPlayer: new Map(),
        remoteWeaponIds: new Map(),
        deathSoundState: null
    });

    const makeMsg = (events: GameEvent[], tick: number): SnapshotMessage => ({
        v: 3,
        type: 'snapshot',
        baseline: false,
        tick,
        serverTimeMs: 9000 + tick,
        self,
        players: [],
        objects: [],
        removedPlayers: [],
        removedObjects: [],
        events
    });
    const handleSnapshot = (GameScene.prototype as unknown as { handleSnapshot(m: SnapshotMessage): void })
        .handleSnapshot;

    const events: GameEvent[] = [
        { type: 'explosion', id: BOSS_ID, kind: 'blood', x: 3100, y: 3000, radius: 500, angle: 0.45 },
        { type: 'zombieAttack', id: BOSS_ID, x: 3050, y: 3000, angle: 0.7, attackKind: 'jabR' },
        { type: 'zombieAttack', id: BOSS_ID, x: 3050, y: 3000, angle: -0.4, attackKind: 'hookL' },
        { type: 'zombieAttack', id: BOSS_ID, x: 3050, y: 3000, angle: 1.1, attackKind: 'lunge' },
        { type: 'zombieAttack', id: BOSS_ID, x: 3050, y: 3000, angle: 0.3 },
        { type: 'zombieAttack', id: 'zombie-1', x: 3020, y: 3000, angle: 0.2 }
    ];
    handleSnapshot.call(scene, makeMsg(events, 9));

    assert.deepEqual(bursts, [[3100, 3000, 0.45]], 'spawnBossBurst получил x, y и angle из explosion kind:blood');
    assert.equal(
        burstColliders[0],
        (scene as { colliders: unknown }).colliders,
        'spawnBossBurst получил 5-м аргументом this.colliders'
    );
    assert.equal(explosionSprites, 0, 'огненный шар explosion для kind:blood НЕ создаётся');
    assert.deepEqual(
        windups,
        [
            { angle: 0.7, kind: 'jabR' },
            { angle: -0.4, kind: 'hookL' },
            { angle: 1.1, kind: 'lunge' },
            { angle: 0.3, kind: undefined }
        ],
        'zombieAttack BOSS_ID передаёт attackKind третьим аргументом в queueWindup (без kind → undefined)'
    );
    assert.equal(bites.length, 1, 'zombieAttack обычного зомби по-прежнему ушёл в queueBite, не в queueWindup');

    // Реальный GameScene.playSfx → scene.sound.play: barrel_explosion ровно 1 (без дубля из playServerEventsFeedback), impact_flesh 1 с rate 0.72, без boss_step.
    assert.deepEqual(
        soundPlayed.filter((s) => s.key === 'barrel_explosion').map((s) => s.volume),
        [1 - 100 / 2500],
        'barrel_explosion прозвучал ровно 1 раз через playSfx с громкостью fb.volume'
    );
    const fleshPlays = soundPlayed.filter((s) => s.key === 'impact_flesh');
    assert.equal(fleshPlays.length, 1, 'мясной impact_flesh ровно 1 раз');
    assert.equal(fleshPlays[0].rate, 0.72);
    assert.ok(Math.abs((fleshPlays[0].volume ?? 0) - (1 - 100 / 2500)) < 1e-9);
    assert.ok(!soundPlayed.some((s) => s.key === 'boss_step'), 'boss_step больше не играет');
    assert.ok(shakes >= 1, 'тряска камеры от взрыва работает');
    assert.equal(fxHandled.flat().length, 0, 'в EffectsManager/ immediateEvents blood и zombieAttack не попали');

    // SFX-слайдер 0% глушит оба звука взрыва через playSfx, но визуальный всплеск и тряска продолжают работать.
    (scene as { volumes: { sfx: number; music: number } }).volumes = { sfx: 0, music: 100 };
    const beforeMuteCount = soundPlayed.length;
    const shakesBeforeMute = shakes;
    handleSnapshot.call(
        scene,
        makeMsg([{ type: 'explosion', id: BOSS_ID, kind: 'blood', x: 3100, y: 3000, radius: 500 }], 10)
    );
    assert.equal(soundPlayed.length, beforeMuteCount, 'при SFX 0% ни barrel_explosion, ни impact_flesh не играют');
    assert.deepEqual(
        bursts[1],
        [3100, 3000, undefined],
        'без angle в событии в spawnBossBurst передаётся undefined (дефолт 0)'
    );
    assert.ok(shakes > shakesBeforeMute, 'тряска камеры не зависит от громкости');
    assert.equal(impacts.length, 0, 'во взрывах и zombieAttack нет impact — noteImpact не вызывается');
});

test('GameScene.handleWorldEvents: impact flesh обычного зомби идёт в noteImpact только текущего источника, без босса/чужих поверхностей, со сбросом views при смене net', () => {
    const self: SelfState = {
        id: 'p1',
        x: 3000,
        y: 3000,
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
        grenadeAmmo: 2
    };
    const zombiePlayer: PlayerState = {
        id: 'zombie-1',
        x: 3100,
        y: 3000,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 50,
        isDead: false,
        teleportSeq: 1
    };
    const noteCalls: Array<{ zombieId: string; evId: string; seq: number }> = [];
    const bloodHandled: GameEvent[][] = [];
    let destroyedMockViews = 0;

    const makeNet = (playerId: string) => ({
        playerId,
        objects: new Map(),
        self,
        isReady: () => true,
        getSnapshotAgeMs: () => 10,
        getRemotePlayers: () => []
    });
    const netA = makeNet('p1');
    const netB = makeNet('p2');

    const scene = Object.assign(Object.create(GameScene.prototype), {
        volumes: { sfx: 100, music: 100 },
        network: netA,
        extraLocalSlots: [],
        localHero: {
            predictor: { visual: () => ({ x: 3000, y: 3000 }) },
            flashDamage() {}
        },
        game: { events: { emit() {} } },
        flashManager: { createShotFlash() {} },
        music: null,
        bloodFx: {
            handleEvents(evs: readonly GameEvent[]) {
                bloodHandled.push(evs.map((e) => ({ ...e })));
            }
        },
        effects: null,
        electricFx: null,
        bossView: null,
        zombieBossView: null,
        zombieViews: new Map([
            [
                'zombie-1',
                {
                    queueBite() {},
                    noteImpact(ev: ImpactEvent, players: readonly PlayerState[], _nowMs: number) {
                        const p = players.find((pl) => pl.id === ev.id);
                        noteCalls.push({ zombieId: 'zombie-1', evId: ev.id, seq: p?.teleportSeq ?? -1 });
                    },
                    destroy() {
                        destroyedMockViews += 1;
                    }
                }
            ],
            [
                'zombie-2',
                {
                    queueBite() {},
                    noteImpact(ev: ImpactEvent) {
                        noteCalls.push({ zombieId: 'zombie-2', evId: ev.id, seq: -1 });
                    },
                    destroy() {
                        destroyedMockViews += 1;
                    }
                }
            ]
        ]),
        time: { now: 777 },
        deathSoundState: null,
        impactSoundState: null,
        zombieAggroSoundState: null,
        lastDamageSoundAtMs: Number.NEGATIVE_INFINITY,
        recoilByPlayer: new Map(),
        remoteWeaponIds: new Map(),
        sound: { play: () => true, removeByKey() {} }
    });

    const events: GameEvent[] = [
        { type: 'impact', id: 'zombie-1', x: 3070, y: 3000, surface: 'flesh' },
        { type: 'impact', id: 'zombie-2', x: 3070, y: 3010, surface: 'flesh', pierce: true, angle: 0.3 },
        { type: 'impact', id: 'zombie-1', x: 3070, y: 3000, surface: 'metal' },
        { type: 'impact', id: BOSS_ID, x: 3000, y: 3000, surface: 'flesh' },
        { type: 'impact', id: 'zombie-99', x: 3000, y: 3000, surface: 'flesh' }
    ];
    const makeMsg = (evs: GameEvent[]): SnapshotMessage => ({
        v: 3,
        type: 'snapshot',
        baseline: false,
        tick: 1,
        serverTimeMs: 10_000,
        self,
        players: [zombiePlayer],
        objects: [],
        removedPlayers: [],
        removedObjects: [],
        events: evs
    });

    const worldEvents = (
        scene as unknown as {
            handleWorldEvents(m: SnapshotMessage, n: unknown): void;
        }
    ).handleWorldEvents;

    // 1. Текущий источник (netA): noteImpact получают только impact flesh обычных зомби с существующим view.
    worldEvents.call(scene, makeMsg(events), netA);
    assert.deepEqual(noteCalls, [
        { zombieId: 'zombie-1', evId: 'zombie-1', seq: 1 },
        { zombieId: 'zombie-2', evId: 'zombie-2', seq: -1 }
    ]);
    assert.equal(bloodHandled.length, 1, 'bloodFx.handleEvents по-прежнему получает полный массив событий');
    assert.equal(bloodHandled[0].length, events.length);

    // 2. Чужой (не текущий источник мира) netB напрямую — доставки noteImpact нет, views текущего источника не трогаются.
    noteCalls.length = 0;
    worldEvents.call(scene, makeMsg(events), netB);
    assert.deepEqual(noteCalls, [], 'чужой источник не вызывает доставку noteImpact');
    assert.equal(destroyedMockViews, 0);

    // 3. Смена активного источника на netB (например netA перестал быть worldNetwork): старые views уничтожены ДО событий.
    (scene.network as unknown) = netB;
    netA.isReady = () => false; // теперь worldNetwork() выбирает netB (fallback по isReady)
    noteCalls.length = 0;
    worldEvents.call(scene, makeMsg(events), netB);
    assert.equal(destroyedMockViews, 2, 'при смене источника старые ZombieView обоих зомби уничтожены');
    assert.equal(noteCalls.length, 0, 'старые views не получают impact нового источника');
    assert.equal(
        (scene.zombieViews as Map<string, unknown>).size,
        0,
        'карта zombieViews очищена от старых экземпляров'
    );
});

class FakeWs implements WebSocketLike {
    readyState = 0;
    onopen: ((ev?: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
    onerror: ((ev?: unknown) => void) | null = null;
    readonly sent: string[] = [];
    readonly url: string;
    constructor(url: string) {
        this.url = url;
    }
    open() {
        this.readyState = 1;
        this.onopen?.({});
    }
    send(data: string) {
        this.sent.push(data);
    }
    close() {
        this.readyState = 3;
        this.onclose?.({ code: 1000 });
    }
    receive(payload: unknown) {
        this.onmessage?.({ data: JSON.stringify(payload) });
    }
}

function makeBossSelf(): SelfState {
    return {
        id: 'p1',
        x: 100,
        y: 100,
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
        grenadeAmmo: 2
    };
}

function makeBossPlayer(x: number, kind?: 'zombie'): PlayerState {
    return {
        id: BOSS_ID,
        x,
        y: 500,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 80,
        isDead: false,
        teleportSeq: 0,
        ...(kind ? { bossKind: kind } : {})
    };
}

test('NetworkManager: bossKind проходит валидатор и интерполятор в getRemotePlayers, у робота ключ отсутствует; fire radius в objects', () => {
    let nowMs = 1000;
    const sockets: FakeWs[] = [];
    const nm = new netMod.NetworkManager({
        url: 'ws://127.0.0.1:8080/ws',
        storage: createMemoryStorage(),
        now: () => nowMs,
        wsFactory: (url) => {
            const s = new FakeWs(url);
            sockets.push(s);
            return s;
        }
    });
    try {
        const s = sockets[0];
        s.open();
        s.receive({ v: 3, type: 'welcome', id: 'p1', sessionToken: 'tok' });

        nowMs = 1000;
        s.receive({
            v: 3,
            type: 'snapshot',
            baseline: true,
            tick: 1,
            serverTimeMs: 5000,
            self: makeBossSelf(),
            players: [makeBossPlayer(1000, 'zombie')],
            objects: [{ id: 'fire-7', type: 'fire', x: 1200, y: 500, vx: 0, vy: 0, rotation: 0.4, radius: 115 }],
            removedPlayers: [],
            removedObjects: [],
            events: [
                { type: 'zombieAttack', id: BOSS_ID, x: 1000, y: 500, angle: 1.2 },
                { type: 'explosion', id: BOSS_ID, kind: 'blood', x: 1000, y: 500, radius: 500 }
            ]
        });
        nowMs = 1033;
        s.receive({
            v: 3,
            type: 'snapshot',
            baseline: false,
            tick: 2,
            serverTimeMs: 5033,
            self: makeBossSelf(),
            players: [makeBossPlayer(1066, 'zombie')],
            objects: [],
            removedPlayers: [],
            removedObjects: [],
            events: []
        });

        assert.equal(nm.droppedMessages, 0, 'снимки с bossKind/fire/blood прошли валидатор');
        assert.equal(nm.objects.get('fire-7')?.radius, 115, 'fire с radius хранится в NetworkManager.objects');

        nowMs = 1100; // renderTime = 1100 + (5000-1000) - 100 = 5000 (первый сэмпл)
        const remotes = nm.getRemotePlayers();
        const boss = remotes.find((r) => r.id === BOSS_ID);
        assert.ok(boss);
        assert.equal(boss.bossKind, 'zombie');
        assert.equal(Object.keys(boss).length, 8);

        // Следующий босс — робот (bossKind опущен): ключ bossKind НЕ присутствует в объекте (deepEqual безопасно).
        nowMs = 1033;
        s.receive({
            v: 3,
            type: 'snapshot',
            baseline: false,
            tick: 3,
            serverTimeMs: 5066,
            self: makeBossSelf(),
            players: [makeBossPlayer(1200)],
            objects: [],
            removedPlayers: [],
            removedObjects: [],
            events: []
        });
        const robotList = nm.getRemotePlayers(1200); // renderTime ≈ 5100 ≥ 5066 — сэмпл уже робота (bossKind нет)
        assert.equal(robotList.length, 1);
        assert.ok(Math.abs(robotList[0].x - 1200) < 1, 'интерполятор уже на позиции робота');
        assert.equal('bossKind' in robotList[0], false, 'у робота ключ bossKind полностью отсутствует');
        assert.equal(Object.keys(robotList[0]).length, 7);

        // Снимок без bossKind должен очистить прежний флаг, если босс сменился/переродился на том же слоте истории.
        nm.interpolator.remove(BOSS_ID);
        nowMs = 1066;
        s.receive({
            v: 3,
            type: 'snapshot',
            baseline: false,
            tick: 4,
            serverTimeMs: 5099,
            self: makeBossSelf(),
            players: [makeBossPlayer(1200)],
            objects: [],
            removedPlayers: [],
            removedObjects: [],
            events: []
        });
        const cleanRobot = nm.getRemotePlayers(1200).find((r) => r.id === BOSS_ID);
        assert.ok(cleanRobot);
        assert.deepEqual(cleanRobot, {
            id: BOSS_ID,
            x: 1200,
            y: 500,
            rotation: 0,
            hp: 80,
            isDead: false,
            teleportSeq: 0
        });
    } finally {
        nm.destroy();
    }
});

async function startRobotTurningScenario() {
    const remotesRef: { current: RemotePlayerViewState[] } = {
        current: [{ id: BOSS_ID, x: 3200, y: 3100, rotation: 0, hp: 80, isDead: false, teleportSeq: 1 }]
    };
    const m = makeGameSceneViewMock(remotesRef);
    const gs = Object.assign(Object.create(GameScene.prototype), m.scene) as unknown as BossInternals & {
        volumes: { sfx: number; music: number };
        sfxBaseVolumes: Map<unknown, number>;
        sound: {
            add: (...args: unknown[]) => unknown;
            getAllPlaying?: () => Array<{ key: string; volume: number; setVolume(v: number): unknown }>;
        };
    };
    gs.sfxBaseVolumes = new Map();
    const callSync = (): void => {
        (GameScene.prototype as unknown as BossInternals).syncRemotePlayers.call(gs, 16.7);
    };
    let rot = 0;
    for (let k = 0; k < 60; k++) {
        rot = (rot + 2.4 * 0.0167) % (Math.PI * 2);
        remotesRef.current = [{ id: BOSS_ID, x: 3200, y: 3100, rotation: rot, hp: 80, isDead: false, teleportSeq: 1 }];
        callSync();
    }
    const servoLoops = m.loops.filter((l) => l.key === 'robot_turn');
    assert.equal(servoLoops.length, 1, 'при непрерывном вращении робота создан ровно 1 loop robot_turn');
    const loop = servoLoops[0];
    assert.equal(loop.playCalls, 1);
    assert.ok(loop.volume > 0.05, `петля robot_turn играет с слышимой громкостью (${loop.volume})`);
    assert.ok(!m.removedKeys.includes('robot_turn'), 'петля не снимается через removeByKey');

    // applyVolumesToPlaying при смене слайдера SFX пропускает robot_turn — сам планировщик серво пересчитает gain*sfxScale сам.
    const volBefore = loop.volume;
    let setVolumeCallsOnLoop = 0;
    const origLoopSetVolume = loop.setVolume.bind(loop);
    loop.setVolume = (v: number) => {
        setVolumeCallsOnLoop += 1;
        return origLoopSetVolume(v);
    };
    (gs.sound as unknown as Record<string, unknown>).getAllPlaying = () => [
        { key: 'robot_turn', volume: loop.volume, setVolume: (v: number) => loop.setVolume(v) }
    ];
    gs.volumes = { sfx: 20, music: 100 };
    (
        GameScene.prototype as unknown as { applyVolumesToPlaying(a: number, b: number): void }
    ).applyVolumesToPlaying.call(gs, 1, 1);
    assert.ok(
        loop.volume === volBefore,
        `applyVolumesToPlaying не меняет volume петли (${loop.volume} === ${volBefore})`
    );
    assert.equal(setVolumeCallsOnLoop, 0, 'applyVolumesToPlaying ни разу не вызывает setVolume у петли robot_turn');
    // Следующий кадр планировщика подхватывает новый SFX-масштаб (0.2): громкость падает пропорционально.
    const prevVol = loop.volume;
    rot = (rot + 2.4 * 0.0167) % (Math.PI * 2);
    remotesRef.current = [{ id: BOSS_ID, x: 3200, y: 3100, rotation: rot, hp: 80, isDead: false, teleportSeq: 1 }];
    callSync();
    assert.ok(
        loop.volume < prevVol * 0.5,
        `после кадра серво громкость следует слайдеру 20% (${loop.volume} от ${prevVol})`
    );

    // Возвращаем громкий слайдер, чтобы дальше гасить уже слышимый голос:
    gs.volumes = { sfx: 100, music: 100 };
    for (let k = 0; k < 10; k++) {
        rot = (rot + 2.4 * 0.0167) % (Math.PI * 2);
        remotesRef.current = [{ id: BOSS_ID, x: 3200, y: 3100, rotation: rot, hp: 80, isDead: false, teleportSeq: 1 }];
        callSync();
    }

    return { gs, m, remotesRef, loop, rot, callSync };
}

test('GameScene: петля robot_turn живёт в BossView, не перезаписывается applyVolumesToPlaying и останавливается при смене вида/удалении/SHUTDOWN/смене net на пустой', async () => {
    const startRobotTurning = startRobotTurningScenario;

    // 1. Смена вида на зомби-босса: BossView уничтожен, петля остановлена и уничтожена по 1 разу.
    {
        const { gs, m, remotesRef, loop } = await startRobotTurning();
        const stopBefore = loop.stopCalls;
        remotesRef.current = [
            {
                id: BOSS_ID,
                x: 3200,
                y: 3100,
                rotation: loop.volume,
                hp: 90,
                isDead: false,
                teleportSeq: 2,
                bossKind: 'zombie'
            }
        ];
        (GameScene.prototype as unknown as BossInternals).syncRemotePlayers.call(gs, 16.7);
        assert.equal(gs.bossView, null, 'при смене на зомби-босса BossView робота удалён');
        assert.ok(gs.zombieBossView !== null);
        assert.equal(loop.stopCalls - stopBefore, 1, 'петля robot_turn остановлена 1 раз при смене вида');
        assert.equal(loop.destroyCalls, 1, 'петля robot_turn уничтожена 1 раз при смене вида');
        assert.ok(!m.removedKeys.includes('robot_turn'), 'при смене вида removeByKey(robot_turn) не вызывается');
        (GameScene.prototype as unknown as BossInternals).cleanupScene.call(gs);
        assert.equal(loop.stopCalls - stopBefore, 1, 'повторный cleanupScene не трогает уже уничтоженную петлю');
    }

    // 2. Удаление босса из remotes: петля остановлена, недоигравший robot_step снят через removeByKey.
    {
        const { gs, m, remotesRef, loop } = await startRobotTurning();
        const stopBefore = loop.stopCalls;
        remotesRef.current = [];
        (GameScene.prototype as unknown as BossInternals).syncRemotePlayers.call(gs, 16.7);
        assert.equal(gs.bossView, null);
        assert.equal(loop.stopCalls - stopBefore, 1);
        assert.equal(loop.destroyCalls, 1);
        assert.ok(m.removedKeys.includes('robot_step'), 'при удалении BossView снимается one-shot robot_step');
        assert.ok(!m.removedKeys.includes('robot_turn'), 'removeByKey(robot_turn) не вызывается при удалении');
    }

    // 3. SHUTDOWN (cleanupScene): все циклы (включая серво) остановлены и уничтожены ровно по 1 разу.
    {
        const { gs, m, loop } = await startRobotTurning();
        (GameScene.prototype as unknown as BossInternals).cleanupScene.call(gs);
        assert.equal(gs.bossView, null);
        assert.equal(loop.stopCalls, 1);
        assert.equal(loop.destroyCalls, 1);
        assert.ok(m.loops.every((l) => l.stopCalls === 1 && l.destroyCalls === 1));
    }

    // 4. Смена источника мира на свежий пустой net: syncRemotePlayers(0, freshNet) уничтожает BossView вместе с петлёй
    // (тот же вызов syncRemotePlayers(0, this.network) с пустым network используется в конце returnToLobby).
    {
        const { gs, remotesRef, loop } = await startRobotTurning();
        remotesRef.current = [];
        const freshNet = {
            playerId: null,
            getRemotePlayers: () => [],
            getNowMs: () => 1000,
            isReady: () => true
        };
        (GameScene.prototype as unknown as { syncRemotePlayers(d?: number, n?: unknown): void }).syncRemotePlayers.call(
            gs,
            0,
            freshNet
        );
        assert.equal(gs.bossView, null, 'при syncRemotePlayers с новым пустым net BossView робота очищен');
        assert.equal(loop.stopCalls, 1, 'при syncRemotePlayers с новым пустым net петля серво остановлена ровно 1 раз');
        assert.equal(loop.destroyCalls, 1);
    }
});
