import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import type Phaser from 'phaser';

import { HORDE_MUSIC_VOLUME, HORDE_MUSIC_VOLUME_BOOST, HORDE_ROAR_VOLUME } from '../../../shared/constants.ts';
import type { InputPayload, ObjectState, SelfState } from '../../../shared/protocol.ts';
import { createMemoryStorage, type TokenStorage } from '../../../shared/sessionEnv.ts';
import type { HudMenuPayload } from '../../../src/core/events.ts';
import { onHudMenu } from '../../../src/core/events.ts';
import type { PadButtonLike, PadLike } from '../../../src/core/InputManager.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const volMod = await loadSrcModule<typeof import('../../../src/core/volumeSettings.ts')>('src/core/volumeSettings.ts');
const { InputManager } =
    await loadSrcModule<typeof import('../../../src/core/InputManager.ts')>('src/core/InputManager.ts');
const { GameScene } = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');
const { playServerEventsFeedback } =
    await loadSrcModule<typeof import('../../../src/view/effects.ts')>('src/view/effects.ts');
const { computePauseMenuView } =
    await loadSrcModule<typeof import('../../../src/core/pauseMenu.ts')>('src/core/pauseMenu.ts');

const {
    VOLUME_STORAGE_KEY,
    DEFAULT_VOLUME_PERCENT,
    defaultVolumeSettings,
    clampVolumePercent,
    adjustVolumePercent,
    volumeScale,
    computeHordeMusicVolume,
    loadVolumeSettings,
    saveVolumeSettings
} = volMod;

test('volumeSettings: кламп 0..100, шаг ±10%, шкала 0..1 и точные проценты без float-дрейфа', () => {
    assert.deepEqual(defaultVolumeSettings(), { sfx: 100, music: 100 });
    assert.equal(DEFAULT_VOLUME_PERCENT, 100);
    assert.equal(clampVolumePercent(-20), 0);
    assert.equal(clampVolumePercent(120), 100);
    assert.equal(clampVolumePercent(49.6), 50);
    assert.equal(clampVolumePercent(Number.NaN), 100);
    assert.equal(clampVolumePercent('50'), 100);

    let v = 100;
    for (let i = 0; i < 15; i++) v = adjustVolumePercent(v, -10);
    assert.equal(v, 0);
    for (let i = 0; i < 5; i++) v = adjustVolumePercent(v, 10);
    assert.equal(v, 50);
    for (let i = 0; i < 15; i++) v = adjustVolumePercent(v, 10);
    assert.equal(v, 100);

    assert.equal(volumeScale(50), 0.5);
    assert.equal(volumeScale(0), 0);
    assert.equal(volumeScale(100), 1);
});

test('volumeSettings: музыка волны зомби ровно на 10% громче базовой (HORDE_MUSIC_VOLUME) и масштабируется слайдером музыки', () => {
    assert.equal(HORDE_MUSIC_VOLUME_BOOST, 1.1);
    const base100 = computeHordeMusicVolume(100);
    assert.ok(Math.abs(base100 - HORDE_MUSIC_VOLUME * 1.1) < 1e-12);
    assert.ok(Math.abs(base100 / HORDE_MUSIC_VOLUME - 1.1) < 1e-12, 'отношение громкости трека в орде к прежней = 1.1');
    assert.ok(Math.abs(computeHordeMusicVolume(50) - base100 * 0.5) < 1e-12);
    assert.equal(computeHordeMusicVolume(0), 0);
    assert.equal(computeHordeMusicVolume(300), Math.min(1, HORDE_MUSIC_VOLUME * 1.1));
});

test('volumeSettings: сохранение/чтение из storage, битый JSON, нечисловые значения и падающее storage', () => {
    const store = createMemoryStorage();
    assert.deepEqual(loadVolumeSettings(store), { sfx: 100, music: 100 });

    saveVolumeSettings({ sfx: 30, music: 70 }, store);
    assert.deepEqual(loadVolumeSettings(store), { sfx: 30, music: 70 });
    assert.ok(store.getItem(VOLUME_STORAGE_KEY)?.includes('"sfx":30'));

    store.setItem(VOLUME_STORAGE_KEY, '{broken json');
    assert.deepEqual(loadVolumeSettings(store), { sfx: 100, music: 100 });

    store.setItem(VOLUME_STORAGE_KEY, JSON.stringify({ sfx: 250, music: -5 }));
    assert.deepEqual(loadVolumeSettings(store), { sfx: 100, music: 0 });

    store.setItem(VOLUME_STORAGE_KEY, JSON.stringify([1, 2]));
    assert.deepEqual(loadVolumeSettings(store), { sfx: 100, music: 100 });

    const throwing: TokenStorage = {
        getItem() {
            throw new Error('denied');
        },
        setItem() {
            throw new Error('quota');
        },
        removeItem() {}
    };
    assert.deepEqual(loadVolumeSettings(throwing), { sfx: 100, music: 100 });
    saveVolumeSettings({ sfx: 10, music: 20 }, throwing);
});

test('playServerEventsFeedback: sfxVolumeScale масштабирует/отключает звук, но не трогает вспышки и тряску камеры', () => {
    const played: Array<{ key: string; opts?: { volume?: number } }> = [];
    const flashes: number[] = [];
    const shakes: number[] = [];
    const scene = {
        sound: { play: (key: string, opts?: { volume?: number }) => void played.push({ key, opts }) },
        add: {
            sprite: () => ({
                setScale() {
                    return this;
                },
                setDepth() {
                    return this;
                },
                once() {},
                play() {}
            })
        },
        cameras: { main: { worldView: { contains: () => true }, shake: (ms: number) => void shakes.push(ms) } }
    } as unknown as Phaser.Scene;

    const events = [
        { type: 'playerShot', playerId: 'p2', weaponId: 'rifle', x: 1050, y: 1000, angle: 0 },
        { type: 'explosion', id: 'b1', kind: 'barrel', x: 1100, y: 1000, radius: 200 }
    ] as Parameters<typeof playServerEventsFeedback>[1];
    const flashManager = {
        createShotFlash: (x: number) => void flashes.push(x)
    } as unknown as Parameters<typeof playServerEventsFeedback>[4];

    playServerEventsFeedback(scene, events, { x: 1000, y: 1000 }, 'me', flashManager, () => {}, undefined, 0.5);
    assert.equal(played.length, 2, 'при 50% оба звука играют');
    assert.ok(played.every((p) => (p.opts?.volume ?? 1) > 0 && (p.opts?.volume ?? 1) < 1));

    played.length = 0;
    playServerEventsFeedback(scene, events, { x: 1000, y: 1000 }, 'me', flashManager, () => {}, undefined, 0);
    assert.equal(played.length, 0, 'при 0% звуки не создаются');
    assert.equal(flashes.length, 2, 'вспышки выстрелов работают и при 0% звука');
    assert.ok(shakes.length >= 2, 'тряска камеры работает и при 0% звука');
});

function baseSelf(overrides: Partial<SelfState> = {}): SelfState {
    return {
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
        ammo: 8,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2,
        ...overrides
    };
}

type FakePlayingSound = { key: string; volume: number; isPlaying: boolean; setVolume(v: number): void };

function makeSceneVolumeHarness() {
    const scene = new GameScene();
    const keys: Record<string, { isDown: boolean }> = {};
    const pad: PadLike & { buttons: PadButtonLike[] } = {
        axes: [0, 0, 0, 0],
        buttons: Array.from({ length: 16 }, () => ({ pressed: false, value: 0 })),
        connected: true
    };

    scene.input = {
        keyboard: {
            addKey(code: string) {
                const key = { isDown: false };
                keys[code] = key;
                return key;
            }
        },
        on: () => scene.input,
        activePointer: { leftButtonDown: () => false }
    } as unknown as Phaser.Input.InputPlugin;
    scene.inputManager = new InputManager(scene, () => [pad]);

    const gameEvents = new EventEmitter();
    scene.game = { events: gameEvents } as unknown as Phaser.Game;
    const menus: HudMenuPayload[] = [];
    onHudMenu(scene.game, (p: HudMenuPayload) => menus.push(p));

    const played: Array<{ key: string; opts?: { volume?: number; rate?: number; loop?: boolean } }> = [];
    const liveSounds: FakePlayingSound[] = [];
    const switchWeapons: string[] = [];
    const musicUpdates: Array<{ volumeScale?: number; suppressed?: boolean }> = [];

    const self = baseSelf();
    Object.assign(scene as unknown as Record<string, unknown>, {
        network: {
            self,
            playerId: 'p1',
            connectionState: 'ready',
            isReady: () => true,
            getSnapshotAgeMs: () => 0,
            objects: new Map<string, ObjectState>(),
            getVisibleObjects: () => [],
            getRemotePlayers: () => [],
            getNowMs: () => 0,
            sendInput: (_p: InputPayload) => true,
            sendSwitchWeapon: (id: string) => {
                switchWeapons.push(id);
                return true;
            }
        },
        cameras: { main: { worldView: { x: 0, y: 0, width: 2400, height: 1800 } } },
        localHero: {
            sprite: { x: 3000, y: 3000 },
            predictor: {
                renderAngle: 0,
                visual: () => ({ x: 3000, y: 3000 }),
                simPos: { x: 3000, y: 3000 },
                advance: () => false
            },
            applyPendingReconcile: () => {},
            updateVisual: () => {}
        },
        objectViewSync: { sync: () => {} },
        computeAimTarget: () => 0,
        syncRemotePlayers: () => [],
        music: { update: (input: { volumeScale?: number; suppressed?: boolean }) => musicUpdates.push(input) },
        cache: { audio: { exists: () => true } },
        sound: {
            play: (key: string, opts?: { volume?: number; rate?: number; loop?: boolean }) => {
                played.push({ key, ...(opts !== undefined ? { opts } : {}) });
                return true;
            },
            removeByKey: () => 0,
            getAllPlaying: () => liveSounds.filter((s) => s.isPlaying),
            getAll: (key?: string) => liveSounds.filter((s) => key === undefined || s.key === key)
        }
    });

    return {
        scene,
        self,
        keys,
        pad,
        menus,
        played,
        liveSounds,
        switchWeapons,
        musicUpdates,
        frame(delta = 16) {
            scene.update(0, delta);
        },
        tapKey(code: string) {
            keys[code].isDown = true;
            scene.update(0, 16);
            keys[code].isDown = false;
            scene.update(0, 16);
        },
        tapPad(index: number) {
            pad.buttons[index] = { pressed: true, value: 1 };
            scene.update(0, 16);
            pad.buttons[index] = { pressed: false, value: 0 };
            scene.update(0, 16);
        },
        sfxScale(): number {
            return (scene as unknown as { sfxVolumeScale(): number }).sfxVolumeScale();
        },
        playSfx(key: string, volume?: number) {
            (scene as unknown as { playSfx(k: string, o?: { volume?: number }): void }).playSfx(
                key,
                volume === undefined ? undefined : { volume }
            );
        }
    };
}

test('GameScene громкость: слайдеры эффектов и музыки независимы, живут после переоткрытия меню и применяются к звукам', () => {
    const savedBackup = loadVolumeSettings();
    const h = makeSceneVolumeHarness();
    try {
        h.tapKey('ESC');
        h.tapKey('DOWN'); // индекс 1 — громкость эффектов
        h.tapKey('LEFT');
        h.tapKey('LEFT');
        h.tapKey('DOWN'); // индекс 2 — громкость музыки
        h.tapKey('LEFT'); // музыка 90%
        h.tapPad(14); // D-pad влево — музыка 80%
        h.tapPad(15); // D-pad вправо — музыка 90%

        const bodyLines = (h.menus.at(-1)?.body ?? '').split('\n');
        assert.equal(
            bodyLines.findIndex((l) => l.startsWith('▸ ')),
            2
        );
        assert.ok(bodyLines.includes('  Громкость эффектов: 80%'));
        assert.ok(bodyLines.includes('▸ Громкость музыки: 90%'));
        assert.equal(h.switchWeapons.length, 0, 'D-pad ←/→ в меню громкости не переключает оружие');

        // Музыка влияет на MusicSynth (volumeScale) и horde_music (с бустом +10% при волне), но не на SFX.
        h.self.hordeRemainingMs = 60_000;
        h.played.length = 0;
        h.frame();
        const hordePlay = h.played.find((p) => p.key === 'horde_music');
        assert.ok(hordePlay, 'horde_music запущен во время фазы орды');
        assert.ok(
            Math.abs((hordePlay.opts?.volume ?? 0) - computeHordeMusicVolume(90)) < 1e-12,
            `громкость horde_music (${hordePlay.opts?.volume}) равна computeHordeMusicVolume(90)`
        );
        assert.ok(
            Math.abs((hordePlay.opts?.volume ?? 0) - HORDE_MUSIC_VOLUME * 1.1 * 0.9) < 1e-12,
            'трек орды играет с +10% к базе и множителем слайдера музыки 90%'
        );
        assert.equal(h.musicUpdates.at(-1)?.volumeScale, 0.9, 'MusicSynth получил volumeScale = 0.9');
        assert.equal(h.musicUpdates.at(-1)?.suppressed, true, 'MusicSynth мьютится треком орды');

        // Рык орды — это SFX: масштабируется громкостью эффектов (80%), а не музыки.
        const hs = (
            h.scene as unknown as {
                hordeMusicState: { active: boolean; startedAtMs: number; roarPlayed: boolean };
            }
        ).hordeMusicState;
        assert.equal(hs.active, true);
        hs.startedAtMs = performance.now() - 1500;
        h.played.length = 0;
        h.frame(16);
        const roar = h.played.find((p) => p.key === 'horde_roar');
        assert.ok(roar, 'horde_roar сыграл через 1000 мс после старта трека');
        assert.ok(Math.abs((roar.opts?.volume ?? 0) - HORDE_ROAR_VOLUME * 0.8) < 1e-12, 'рыку применён sfx=80%');
        h.self.hordeRemainingMs = undefined;
        h.tapKey('ESC'); // закрыть меню

        // playSfx масштабирует громкость эффектов, при 0% не вызывает play.
        h.played.length = 0;
        h.playSfx('reload');
        assert.equal(h.played.at(-1)?.opts?.volume, 0.8);
        h.playSfx('shot', 0.5);
        assert.ok(Math.abs((h.played.at(-1)?.opts?.volume ?? 0) - 0.4) < 1e-12);

        // Уже играющие SFX и horde_music меняют громкость вживую при движении слайдера, эффекты ≠ музыка.
        const liveReload: FakePlayingSound = {
            key: 'reload',
            volume: 0.8,
            isPlaying: true,
            setVolume(v) {
                this.volume = v;
            }
        };
        const liveMusic: FakePlayingSound = {
            key: 'horde_music',
            volume: computeHordeMusicVolume(90),
            isPlaying: true,
            setVolume(v) {
                this.volume = v;
            }
        };
        h.liveSounds.push(liveReload, liveMusic);

        h.tapKey('ESC'); // открыть меню (выделение сбрасывается на 0)
        h.tapPad(12); // 12 циклически ведёт на последний индекс (COUNT-1)
        h.tapPad(13); // последний -> 0
        h.tapPad(13); // 0 -> 1 (эффекты)
        // Заглушим звуки эффектов до 0: 8 шагов по 10% с 80% → 0% (8 шагов добирают до 0 клампом).
        for (let i = 0; i < 8; i++) h.tapPad(14);
        assert.equal(liveReload.volume, 0, 'уже играющий SFX приглушён до 0');
        assert.ok(
            Math.abs(liveMusic.volume - computeHordeMusicVolume(90)) < 1e-12,
            'музыка не изменилась от слайдера SFX'
        );

        // Вернуть эффекты на 50% — восстанавливается базовая громкость (не остаток от 0!).
        for (let i = 0; i < 5; i++) h.tapPad(15);
        assert.ok(
            Math.abs(liveReload.volume - 0.5) < 1e-12,
            `reload восстановлен до 0.5 (фактически ${liveReload.volume})`
        );

        // Слайдер музыки вниз с 90% до 50% меняет только horde_music.
        h.tapPad(13); // 1 -> 2 (музыка)
        for (let i = 0; i < 4; i++) h.tapPad(14);
        assert.ok(Math.abs(liveReload.volume - 0.5) < 1e-12, 'SFX не изменился от слайдера музыки');
        assert.ok(Math.abs(liveMusic.volume - computeHordeMusicVolume(50)) < 1e-12, 'horde_music обновлён до 50%');

        // Переоткрытие меню сохраняет выбранные значения (50 / 50), а новый экземпляр читает их из storage.
        h.tapKey('ESC');
        h.tapKey('ESC');
        assert.ok(h.menus.at(-1)?.body.includes('Громкость эффектов: 50%'));
        assert.ok(h.menus.at(-1)?.body.includes('Громкость музыки: 50%'));

        const freshVolumes = loadVolumeSettings();
        assert.deepEqual(freshVolumes, { sfx: 50, music: 50 }, 'громкость сохранена в storage');
        assert.ok(
            computePauseMenuView({ open: true, page: 'menu', selectedIndex: 1 }, freshVolumes).body.includes(
                '▸ Громкость эффектов: 50%'
            )
        );

        h.played.length = 0;
        (h.scene as unknown as { volumes: { sfx: number; music: number } }).volumes = { sfx: 0, music: 50 };
        h.playSfx('reload');
        assert.equal(h.played.length, 0, 'при sfx=0% SFX не стартует');
    } finally {
        saveVolumeSettings(savedBackup);
    }
});
