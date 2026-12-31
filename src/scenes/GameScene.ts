import Phaser from 'phaser';

import {
    BARREL_LOCAL_X,
    BARREL_LOCAL_Y,
    BOSS_ID,
    BLAST_KNOCKBACK_SPEED,
    COOP_WORLD_SOURCE_STALE_MS,
    DASH_SPEED,
    DASH_STAMINA_COST,
    DEFAULT_VIEW_RADIUS,
    GRENADE_BLAST_RADIUS,
    GRENADE_BOX_INTERACT_RANGE,
    GRENADE_CHARGE_FULL_MS,
    HORDE_AUDIO_RETRY_MS,
    HORDE_ROAR_VOLUME,
    OIL_SLOW_MULTIPLIER,
    RUN_SPEED,
    SERVER_TICK_STATS_REFRESH_MS,
    STEP_MS,
    SWITCH_DELAY_MS,
    WEAPON_BENCH_INTERACT_RANGE,
    WORLD_SIZE,
    createDefaultCheatFlags,
    grenadeFreeTravelPx,
    grenadeThrowSpeedPxPerSec,
    isZombieId,
    type CheatFlags
} from '../../shared/constants.ts';
import { colliderFromState, muzzlePosition } from '../../shared/geometry.ts';
import type { ColliderShape } from '../../shared/geometry.ts';
import { computeDashStaminaGate } from '../../shared/movement.ts';
import type { GameEvent, ObjectState, PlayerShotEvent, SnapshotMessage } from '../../shared/protocol.ts';
import { TOKEN_STORAGE_KEY } from '../../shared/sessionEnv.ts';
import { computeClampedWorldViewRect, computeRequiredViewRadius } from '../../shared/viewRadius.ts';
import { START_WEAPON, WEAPONS, weaponSpecFor } from '../../shared/weapons.ts';
import type { WeaponId } from '../../shared/weapons.ts';
import {
    emitHudAction,
    emitHudGrenades,
    emitHudHealth,
    emitHudMenu,
    emitHudPlayerStatus,
    emitHudProgress,
    emitHudStamina,
    emitHudWeapon,
    emitUiOverlay,
    onUiReady
} from '../core/events.ts';
import { FlashManager } from '../core/FlashManager.ts';
import {
    getActiveGraphicsQuality,
    saveGraphicsQuality,
    setActiveGraphicsQuality,
    type GraphicsQuality
} from '../core/graphicsQuality.ts';
import {
    createHordeAudioPrefetch,
    createHtml5AudioPrefetch,
    createSfxAudioPrefetch,
    HORDE_MUSIC_AUDIO_KEY,
    HORDE_PREFETCH_AUDIO,
    HORDE_ROAR_AUDIO_KEY,
    resolveAudioBackend,
    SFX_PREFETCH_AUDIO,
    type AudioBackendKind,
    type HordeAudioPrefetch,
    type HordeAudioPrefetchDeps,
    type Html5AudioSharedState
} from '../core/hordeAudioPrefetch.ts';
import { InputManager } from '../core/InputManager.ts';
import {
    COOP_ZOOM_HINT_ENTER,
    COOP_ZOOM_HINT_EXIT,
    LOCAL_SLOT_COLORS,
    LobbyMenuTracker,
    computeCoopViewBounds,
    computeLobbyMenuView,
    computeSlotStatusText,
    makeCoopGroupId,
    stepCoopCamera,
    type LobbyDevice
} from '../core/localCoop.ts';
import { NetworkManager, type RemotePlayerViewState } from '../core/NetworkManager.ts';
import { computeOverlayState } from '../core/overlay.ts';
import { computePauseMenuView, initialPauseMenuState, stepPauseMenu, type PauseMenuState } from '../core/pauseMenu.ts';
import { applyScaleBufferDpr, computeGameCameraZoom, getBrowserDevicePixelRatio } from '../core/renderResolution.ts';
import {
    DEFAULT_VOLUME_PERCENT,
    adjustVolumePercent,
    computeHordeMusicVolume,
    defaultVolumeSettings,
    loadVolumeSettings,
    saveVolumeSettings,
    volumeScale,
    type VolumeSettings
} from '../core/volumeSettings.ts';
import { pickDeadVariant, pickSkinVariant } from '../player/heroFrame.ts';
import { applyHeroLegsPose, createHeroLegGaitState, stepHeroLegGait } from '../player/heroLegGait.ts';
import { createHeroLegSprites } from '../player/heroLegs.ts';
import { LocalHeroController } from '../player/LocalHeroController.ts';
import { applyRigPose, computeRigPose } from '../player/rigAnim.ts';
import { HeroWalkAnimator, slideVelocity } from '../player/walkAnim.ts';
import { WeaponBenchOverlay } from '../view/benchOverlay.ts';
import {
    computeBenchPrompt,
    computeGrenadeBoxPrompt,
    nextAvailableWeaponId,
    pickInteractionPrompt,
    stepGrenadeSupplySound,
    type GrenadeSupplySoundState
} from '../view/benchPrompt.ts';
import { BloodFxManager, type BloodEntityState } from '../view/bloodFx.ts';
import { BossView } from '../view/bossView.ts';
import { DEPTHS } from '../view/depths.ts';
import {
    MIN_PLAY_VOLUME,
    computeExplosionFeedback,
    initialImpactSoundState,
    initialZombieAggroSoundState,
    isBloodExplosionEvent,
    isInPaddedWorldView,
    playServerEventsFeedback,
    stepDamageSound,
    stepDeathSounds,
    stepHordeMusic,
    initialHordeMusicState,
    isSfxCached,
    type HordeMusicState,
    stepImpactSounds,
    stepReloadSound,
    stepZombieAggroSounds,
    type DeathSoundState,
    type ImpactSoundState,
    type ReloadSoundState,
    type ZombieAggroSoundState
} from '../view/effects.ts';
import { EffectsManager } from '../view/effectsManager.ts';
import { ElectricFxManager, type WeaponAuraTarget } from '../view/electricFx.ts';
import { FireFxManager } from '../view/fireFx.ts';
import { MusicSynth } from '../view/musicSynth.ts';
import { drawArenaBackdrop, ObjectViewSync, type ObjectViewObject } from '../view/objectView.ts';
import { ZombieBossView } from '../view/zombieBossView.ts';
import { ZombieView } from '../view/zombieView.ts';

const MAX_VFX_SPEED = DASH_SPEED + BLAST_KNOCKBACK_SPEED;

type AdjustableSound = { volume: number; setVolume(value: number): unknown };

function isFreshWorldSource(net: NetworkManager): boolean {
    if (!net.isReady() || net.self === null) return false;
    return typeof net.getSnapshotAgeMs !== 'function' || net.getSnapshotAgeMs() < COOP_WORLD_SOURCE_STALE_MS;
}

function adjustableSound(sound: Phaser.Sound.BaseSound): AdjustableSound | null {
    const candidate = sound as Partial<AdjustableSound>;
    return typeof candidate.setVolume === 'function' && typeof candidate.volume === 'number'
        ? (candidate as AdjustableSound)
        : null;
}

export class GameScene extends Phaser.Scene {
    network!: NetworkManager;
    localHero!: LocalHeroController;
    flashManager!: FlashManager;
    objectViewSync!: ObjectViewSync;
    inputManager!: InputManager;
    effects: EffectsManager | null = null;

    readonly remoteSprites = new Map<string, Phaser.GameObjects.Sprite>();
    private readonly remoteRigLayers = new Map<string, RemoteRigLayers>();
    private readonly remoteWeaponIds = new Map<string, WeaponId>();
    private remoteWeaponUpgraded: Map<string, boolean> | undefined = new Map<string, boolean>();
    private readonly recoilByPlayer = new Map<string, number>();
    private localWalkAnim = new HeroWalkAnimator();
    private readonly remoteWalkAnims = new Map<string, HeroWalkAnimator>();
    private readonly remoteLegGaits = new Map<string, ReturnType<typeof createHeroLegGaitState>>();
    private readonly prevMap = new Map<string, { x: number; y: number; teleportSeq: number }>();
    private readonly localPrev = { x: 0, y: 0, teleportSeq: -1 };
    private unsubscribeUiReady: (() => void) | null = null;
    private colliders: ColliderShape[] = [];
    private inputAccumMs = 0;
    private triggerPressedSinceInput = false;
    private prevTriggerLevel = false;
    private triggerWeaponId: WeaponId | null = null;
    private lastPlayerId: string | null = null;
    private lastOverlay = { text: '', visible: false };
    private lastAmmoKey = '';
    private reloadSoundState: ReloadSoundState | null = null;
    private grenadeSupplySoundState: GrenadeSupplySoundState | null = null;
    private deathSoundState: DeathSoundState | null = null;
    private lastDamageSoundAtMs = Number.NEGATIVE_INFINITY;
    private impactSoundState: ImpactSoundState = initialImpactSoundState();
    private zombieAggroSoundState: ZombieAggroSoundState = initialZombieAggroSoundState();
    private grenadeGraphics: Phaser.GameObjects.Graphics | null = null;
    private grenadeChargeMs = 0;
    private bossView: BossView | null = null;
    private zombieBossView: ZombieBossView | null = null;
    private readonly zombieViews = new Map<string, ZombieView>();
    private zombieViewsNet: NetworkManager | null = null;
    private music: MusicSynth | null = null;
    private hordeMusicState: HordeMusicState = initialHordeMusicState();
    private hordeAudioPrefetch: HordeAudioPrefetch | null = null;
    private sfxAudioPrefetch: HordeAudioPrefetch | null = null;
    private hordeAudioPrefetchLastKickMs = 0;
    // Стартовое значение для старых моков сцены без create(); реальный create() выставляет бэкенд в setupBackgroundAudioPrefetch().
    private audioPrefetchBackend: AudioBackendKind = 'webaudio';
    private html5PrefetchShared: Html5AudioSharedState = { busy: false };
    private electricFx: ElectricFxManager | null = null;
    private benchOverlay: WeaponBenchOverlay | null = null;
    private bloodFx: BloodFxManager | null = null;
    private fireFx: FireFxManager | null = null;
    private lastActionKey = '';
    private pauseMenu: PauseMenuState = initialPauseMenuState();
    private lobbyMenu: LobbyMenuTracker | null = null;
    private lastLobbyMenuKey = '';
    private extraLocalSlots: ExtraLocalSlot[] = [];
    private lastStatusKey = '["","","",""]';
    private coopCam: { x: number; y: number; zoom: number } | null = null;
    private collidersNet: NetworkManager | null = null;
    private localLabels: Phaser.GameObjects.Text[] = [];
    private coopCloseHint = false;
    private prevLobbyExitBackspace = false;
    // Локальное отображение переключателей меню читов; меняется только после успешного sendCheat и сбрасывается на welcome.
    private cheatFlags: CheatFlags = createDefaultCheatFlags();
    private volumes: VolumeSettings = defaultVolumeSettings();
    private graphicsQuality: GraphicsQuality = 'normal';
    private readonly sfxBaseVolumes = new WeakMap<Phaser.Sound.BaseSound, number>();
    private lastMenuKey = '';
    private lastMenuDiagnosticsMs = Number.NEGATIVE_INFINITY;
    private readonly onScaleResizeDpr = (): void => {
        const cam = this.cameras?.main;
        if (!cam) return;
        cam.setSize(this.scale.baseSize?.width ?? this.scale.width, this.scale.baseSize?.height ?? this.scale.height);
        if ((this.extraLocalSlots?.length ?? 0) === 0) {
            cam.setZoom(computeGameCameraZoom(getBrowserDevicePixelRatio()));
        }
    };

    get objectViews(): Map<string, ObjectViewObject> {
        return this.objectViewSync.views;
    }

    constructor() {
        super('GameScene');
    }

    create(): void {
        this.lastPlayerId = null;
        this.lastAmmoKey = '';
        this.reloadSoundState = null;
        this.grenadeSupplySoundState = null;
        this.deathSoundState = null;
        this.lastDamageSoundAtMs = Number.NEGATIVE_INFINITY;
        this.impactSoundState = initialImpactSoundState();
        this.zombieAggroSoundState = initialZombieAggroSoundState();
        this.sound.removeByKey(HORDE_MUSIC_AUDIO_KEY);
        this.hordeMusicState = initialHordeMusicState();
        this.hordeAudioPrefetch = null;
        this.sfxAudioPrefetch = null;
        this.html5PrefetchShared = { busy: false };
        this.audioPrefetchBackend = 'noaudio';
        this.grenadeChargeMs = 0;
        this.bossView = null;
        this.zombieBossView = null;
        this.electricFx = null;
        this.benchOverlay = null;
        this.bloodFx = null;
        this.fireFx = null;
        this.lastActionKey = '';
        this.pauseMenu = initialPauseMenuState();
        this.lobbyMenu = null;
        this.lastLobbyMenuKey = '';
        this.extraLocalSlots = [];
        this.lastStatusKey = '["","","",""]';
        this.coopCam = null;
        this.collidersNet = null;
        this.localLabels = [];
        this.coopCloseHint = false;
        this.prevLobbyExitBackspace = false;
        this.cheatFlags = createDefaultCheatFlags();
        this.volumes = loadVolumeSettings();
        this.graphicsQuality = getActiveGraphicsQuality();
        this.lastMenuKey = '';
        this.lastMenuDiagnosticsMs = Number.NEGATIVE_INFINITY;
        this.zombieViews.clear();
        this.zombieViewsNet = null;
        this.lastOverlay = { text: '', visible: false };
        this.remoteSprites.clear();
        this.remoteRigLayers.clear();
        this.remoteWeaponIds.clear();
        this.remoteWeaponUpgraded?.clear();
        this.recoilByPlayer.clear();
        this.prevMap.clear();
        this.localPrev.teleportSeq = -1;
        this.inputAccumMs = 0;
        this.triggerPressedSinceInput = false;
        this.prevTriggerLevel = false;
        this.triggerWeaponId = null;
        drawArenaBackdrop(this, WORLD_SIZE);

        this.objectViewSync = new ObjectViewSync(this);
        this.electricFx = new ElectricFxManager(this);
        this.benchOverlay = new WeaponBenchOverlay(this);
        this.bloodFx = new BloodFxManager(this);
        this.fireFx = new FireFxManager(this);
        this.grenadeGraphics = this.add.graphics().setDepth(DEPTHS.laser);
        this.effects = this.graphicsQuality === 'low' ? null : new EffectsManager(this);
        this.music = MusicSynth.create(this.sound);
        this.setupBackgroundAudioPrefetch();
        this.inputManager = new InputManager(this);
        this.flashManager = new FlashManager(this, () => this.colliders, this.graphicsQuality === 'low');
        // Подключение откладываем до выхода из лобби (если нет sessionToken на resume) — на сервере герой не спавнится.
        if (!this.network) this.network = new NetworkManager({ viewRadius: DEFAULT_VIEW_RADIUS, autoConnect: false });

        this.localHero = new LocalHeroController(this, WORLD_SIZE / 2, WORLD_SIZE / 2);
        this.localWalkAnim.reset();
        this.remoteWalkAnims.clear();
        this.remoteLegGaits?.clear();
        this.cameras.main
            .setBounds(0, 0, WORLD_SIZE, WORLD_SIZE)
            .setZoom(computeGameCameraZoom(getBrowserDevicePixelRatio()))
            .startFollow(this.localHero.sprite, true, 1, 1);
        this.onScaleResizeDpr();
        this.scale.on('resize', this.onScaleResizeDpr);

        this.bindPrimaryNetwork();
        this.unsubscribeUiReady = onUiReady(this.game, () => {
            this.pushHud();
            if (this.lobbyMenu) this.pushLobbyMenu(true);
            else this.pushMenu(true);
        });
        if (!this.scene.isActive('UIScene')) this.scene.launch('UIScene');

        if (this.network.self) {
            this.localHero.snapTo(this.network.self.x, this.network.self.y);
            this.localHero.predictor.reconcile(this.network.self, 0);
        }
        if (this.network.isReady() || this.network.sessionToken !== null) {
            // F5 / автообновление сборки с sessionToken — сразу продолжаем сессию, минуя лобби.
            if (!this.network.isReady()) this.network.retryNow();
        } else if (this.network.self === null) {
            this.lobbyMenu = new LobbyMenuTracker();
            this.localHero.setVisible(false);
            this.pushLobbyMenu(true);
            this.lastOverlay = { text: '', visible: false };
            emitUiOverlay(this.game, this.lastOverlay);
        }
        this.pushHud();
        this.pushMenu(true);
        this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.cleanupScene, this);
    }

    private setupBackgroundAudioPrefetch(): void {
        this.hordeAudioPrefetchLastKickMs = performance.now();
        this.hordeAudioPrefetch = null;
        this.sfxAudioPrefetch = null;
        const gameConfig = (this.game?.config ?? {}) as {
            audio?: { noAudio?: boolean; disableWebAudio?: boolean };
        };
        const deviceAudio = (this.game?.device as { audio?: { webAudio?: boolean; audioData?: boolean } } | undefined)
            ?.audio;
        const backend = resolveAudioBackend(gameConfig.audio, deviceAudio);
        this.audioPrefetchBackend = backend;
        if (backend === 'noaudio') return;

        if (backend === 'webaudio') {
            const ctx = (this.sound as Phaser.Sound.BaseSoundManager & { context?: AudioContext }).context;
            if (!ctx || ctx.state === 'closed') {
                this.audioPrefetchBackend = 'noaudio';
                return;
            }
            const prefetchDeps: HordeAudioPrefetchDeps = {
                fetchBuffer: async (url) => {
                    const res = await fetch(url);
                    if (!res.ok) throw new Error(`HTTP ${res.status} при загрузке ${url}`);
                    return res.arrayBuffer();
                },
                decode: async (buf) => ctx.decodeAudioData(buf.slice(0)),
                has: (key) => this.cache?.audio?.exists(key) ?? false,
                put: (key, decoded) => {
                    // Тот же путь, что и штатный WebAudioSoundManager Phaser: cache.audio.add(key, audioBuffer).
                    this.cache?.audio?.add(key, decoded as AudioBuffer);
                },
                now: () => performance.now(),
                isCacheAlive: () => Boolean(this.cache?.audio),
                // Только warn (никогда console.error), частота ограничена HORDE_AUDIO_RETRY_MS на ключ.
                onError: (err) => {
                    console.warn('background audio prefetch retry:', err instanceof Error ? err.message : String(err));
                }
            };
            this.hordeAudioPrefetch = createHordeAudioPrefetch(prefetchDeps);
            this.sfxAudioPrefetch = createSfxAudioPrefetch(prefetchDeps);
        } else {
            this.hordeAudioPrefetch = this.createSceneHtml5Prefetch(HORDE_PREFETCH_AUDIO);
            this.sfxAudioPrefetch = this.createSceneHtml5Prefetch(SFX_PREFETCH_AUDIO);
        }
        this.hordeAudioPrefetch?.start();
        this.sfxAudioPrefetch?.start();
    }

    // Общий локальный метод HTML5-очереди для обоих списков: единый пакет 22 SFX + 2 хорды (SFX первыми) и один load.start() на пакет.
    private createSceneHtml5Prefetch(items: readonly { key: string; url: string }[]): HordeAudioPrefetch {
        return createHtml5AudioPrefetch(items, {
            loader: {
                audio: (key, url) => this.load.audio(key, url),
                start: () => this.load.start(),
                on: (event, listener) => this.load.on(event, listener),
                off: (event, listener) => this.load.off(event, listener),
                isLoading: () => this.load.isLoading()
            },
            has: (key) => this.cache?.audio?.exists(key) ?? false,
            isPlayable: (key) => isSfxCached(this, key),
            batchItems: [...SFX_PREFETCH_AUDIO, ...HORDE_PREFETCH_AUDIO],
            shared: this.html5PrefetchShared,
            now: () => performance.now(),
            onError: (err) => {
                console.warn('html5 audio prefetch retry:', err instanceof Error ? err.message : String(err));
            }
        });
    }

    private kickBackgroundAudioPrefetch(): void {
        const nowMs = performance.now();
        if (nowMs - this.hordeAudioPrefetchLastKickMs < HORDE_AUDIO_RETRY_MS) return;
        this.hordeAudioPrefetchLastKickMs = nowMs;
        if (this.hordeAudioPrefetch && !this.hordeAudioPrefetch.isReady()) this.hordeAudioPrefetch.start();
        if (this.sfxAudioPrefetch && !this.sfxAudioPrefetch.isReady()) this.sfxAudioPrefetch.start();
    }

    update(_time: number, delta: number): void {
        this.inputManager.update();
        this.kickBackgroundAudioPrefetch();
        if (this.lobbyMenu) {
            this.prevLobbyExitBackspace =
                typeof this.inputManager.readLobbyRaw === 'function'
                    ? this.inputManager.readLobbyRaw().backspace
                    : false;
            this.updateLobby();
            return;
        }
        // Возврат всей группы в стартовое лобби: Backspace в корне открытого меню паузы.
        const lobbyExitDown =
            typeof this.inputManager.readLobbyRaw === 'function' ? this.inputManager.readLobbyRaw().backspace : false;
        const lobbyExitEdge = lobbyExitDown && !this.prevLobbyExitBackspace;
        this.prevLobbyExitBackspace = lobbyExitDown;
        if (lobbyExitEdge && this.pauseMenu.open && this.pauseMenu.page === 'menu') {
            this.returnToLobby();
            return;
        }
        this.inputManager.updateTrigger(this.input.activePointer.leftButtonDown());

        const menuToggle = this.inputManager.consumeMenuToggle?.() ?? false;
        const menuUp = this.inputManager.consumeMenuUp?.() ?? false;
        const menuDown = this.inputManager.consumeMenuDown?.() ?? false;
        const menuLeft = this.inputManager.consumeMenuLeft?.() ?? false;
        const menuRight = this.inputManager.consumeMenuRight?.() ?? false;
        const menuBack = this.inputManager.consumeMenuBack?.() ?? false;
        const confirmEdge = this.inputManager.consumeConfirm();
        // O читается безусловно каждый кадр до проверки inputEnabled: в открытом меню игровой ввод выключен.
        const cheatMenuEdge = this.inputManager.consumeCheatMenuToggle?.() ?? false;
        const menuWasOpen = this.pauseMenu.open;
        const step = stepPauseMenu(
            this.pauseMenu,
            {
                toggle: menuToggle,
                up: menuUp,
                down: menuDown,
                left: menuLeft,
                right: menuRight,
                back: menuBack,
                confirm: menuWasOpen ? confirmEdge : false,
                cheatMenu: cheatMenuEdge
            },
            this.cheatFlags
        );
        if (step.graphicsToggle) {
            this.setGraphicsQuality(this.graphicsQuality === 'low' ? 'normal' : 'low');
            this.pushMenu();
        }
        if (step.volumeStep) {
            const target = step.volumeStep.target;
            const next = adjustVolumePercent(this.volumes[target], step.volumeStep.deltaPercent);
            if (next !== this.volumes[target]) {
                const prevSfxScale = this.sfxVolumeScale();
                const prevMusicScale = this.musicVolumeScale();
                this.volumes = { ...this.volumes, [target]: next };
                saveVolumeSettings(this.volumes);
                this.applyVolumesToPlaying(prevSfxScale, prevMusicScale);
                this.pushMenu();
            }
        }
        if (step.cheatToggle) {
            const { cheat, enabled: nextEnabled } = step.cheatToggle;
            // Локальный флаг меняется только после успешной постановки команды на сервер (иначе UI врёт о состоянии).
            if (this.network.sendCheat(cheat, nextEnabled)) {
                this.cheatFlags[cheat] = nextEnabled;
                this.pushMenu();
            }
        }
        if (step.state !== this.pauseMenu || step.action !== 'none') {
            this.pauseMenu = step.state;
            if (step.action === 'opened') {
                this.triggerPressedSinceInput = false;
                this.prevTriggerLevel = false;
                this.grenadeChargeMs = 0;
            }
            this.pushMenu();
        }
        if (this.pauseMenu.open && this.pauseMenu.page !== 'controls') {
            const nowPerfMs = performance.now();
            if (nowPerfMs - this.lastMenuDiagnosticsMs >= SERVER_TICK_STATS_REFRESH_MS) {
                this.lastMenuDiagnosticsMs = nowPerfMs;
                this.pushMenu();
            }
        }

        const self = this.network.self;
        const ready = this.network.isReady();
        if (!ready && this.reloadSoundState?.playing) {
            this.sound.removeByKey('reload');
            this.reloadSoundState.playing = false;
        }
        const enabled = ready && self !== null && !self.isDead;
        const inputEnabled = enabled && !this.pauseMenu.open && step.action !== 'opened';
        const triggerNow = this.inputManager.trigger;
        if (
            !inputEnabled ||
            (self !== null && this.triggerWeaponId !== null && self.weaponId !== this.triggerWeaponId)
        ) {
            this.triggerPressedSinceInput = false;
            this.prevTriggerLevel = false;
        } else {
            if (triggerNow && !this.prevTriggerLevel) this.triggerPressedSinceInput = true;
            this.prevTriggerLevel = triggerNow;
        }
        this.triggerWeaponId = self ? self.weaponId : null;
        // Кадр закрытия меню по B (кнопка 1) не должен одновременно давать рывок.
        const dashEdge = this.inputManager.consumeDash() && !menuWasOpen;
        const reloadEdge = this.inputManager.consumeReload();
        const interactEdge = this.inputManager.consumeInteract();
        const grenadeStartEdge = this.inputManager.consumeGrenadeStart();
        const grenadeEndEdge = this.inputManager.consumeGrenadeEnd();
        const directWeaponSlot = this.inputManager.hasDirectWeaponSlot();
        const weaponDelta = this.inputManager.consumeWeaponDelta(this.inputManager.getSelectedSlot());

        if (confirmEdge && !menuWasOpen) {
            if (!ready) this.network.retryNow();
            else if (self?.isDead) this.network.sendRespawn();
        }
        if (inputEnabled && reloadEdge) this.network.sendReload();
        if (inputEnabled && interactEdge) this.network.sendInteract();
        if (inputEnabled && grenadeStartEdge && self && self.grenadeAmmo > 0) this.network.sendGrenadeStart();
        // Отпускание G шлём и в открытом меню, иначе начатая до меню зарядка на сервере зависнет.
        if (enabled && grenadeEndEdge) this.network.sendGrenadeEnd();
        if (inputEnabled && self && self.grenadeAmmo > 0 && this.inputManager.grenadeHeld) {
            this.grenadeChargeMs += delta > 0 ? delta : 0;
        } else {
            this.grenadeChargeMs = 0;
        }
        if (inputEnabled && weaponDelta !== null && self) {
            const next = nextAvailableWeaponId(self.weaponId, self.benchedWeaponIds, weaponDelta, directWeaponSlot);
            if (next !== null && next !== self.weaponId) this.network.sendSwitchWeapon(next);
        }

        const worldNet = this.worldNetwork();
        if (this.collidersNet !== worldNet) this.rebuildColliders(worldNet);
        const visual = this.localHero.predictor.visual();
        const aimTarget = this.computeAimTarget(visual.x, visual.y, this.localHero.predictor.renderAngle);
        let slowed = false;
        for (const o of worldNet.objects.values())
            if (o.type === 'oilPuddle' && Math.hypot(o.x - visual.x, o.y - visual.y) <= (o.radius ?? 0)) slowed = true;
        const ageNowMs =
            typeof this.network.getSnapshotServerAgeMs === 'function'
                ? this.network.getSnapshotServerAgeMs()
                : undefined;
        this.localHero.applyPendingReconcile(ageNowMs);
        for (const s of this.extraLocalSlots ?? []) s.hero?.applyPendingReconcile(s.network.getSnapshotServerAgeMs());
        this.updateCoopCamera(delta);
        // Разблокировка рывка: серверная стамина (с запасом на расход бега, пока сервер может исполнять бег), серверный кулдаун (self.dash) и нет неподтверждённого рывка.
        const pingMs = typeof this.network.getPingMs === 'function' ? this.network.getPingMs() : null;
        const oneWayMs = pingMs !== null ? pingMs / 2 : 0;
        const serverMayDrain =
            typeof this.network.canServerDrainStamina === 'function'
                ? this.network.canServerDrainStamina()
                : inputEnabled &&
                  this.inputManager.running &&
                  Math.hypot(this.inputManager.moveX, this.inputManager.moveY) > 1e-6;
        const serverStaminaForGate = computeDashStaminaGate({
            serverStamina: self ? self.stamina : 0,
            serverMayDrain,
            stateAgeMs: this.network.getSnapshotAgeMs() + oneWayMs,
            transitMs: oneWayMs + STEP_MS
        });
        const pendingDashSeq = this.localHero.predictor.pendingDashSeq ?? null;
        const serverDashGateOk =
            self !== null &&
            self.dash === undefined &&
            pendingDashSeq === null &&
            serverStaminaForGate >= DASH_STAMINA_COST;
        const dashStarted = this.localHero.predictor.advance(
            delta / 1000,
            { x: inputEnabled ? this.inputManager.moveX : 0, y: inputEnabled ? this.inputManager.moveY : 0 },
            inputEnabled && this.inputManager.running,
            aimTarget,
            this.colliders,
            WORLD_SIZE,
            inputEnabled,
            inputEnabled && dashEdge,
            slowed ? OIL_SLOW_MULTIPLIER : 1,
            serverDashGateOk
        );
        this.updateGrenadeIndicator(
            inputEnabled && Boolean(self && self.grenadeAmmo > 0 && this.inputManager.grenadeHeld)
        );

        this.inputAccumMs += delta;
        let dashSentOk = false;
        if (this.inputAccumMs >= 33 || (inputEnabled && dashEdge) || step.action === 'opened') {
            this.inputAccumMs = 0;
            // До первого авторитетного self input не отправляем (ранний пропуск только sendInput — остальной update идёт дальше).
            if (self !== null) {
                const cam = this.cameras.main;
                // Ожидаемый клампнутый worldView ТЕКУЩЕГО кадра от predictor.visual() после advance (не worldView прошлого кадра
                // из preRender, который до первого render равен (0,0,0,0)). displayWidth = cam.width / zoom не зависит от DPR.
                const viewPos = this.localHero.predictor.visual();
                const hw = cam.displayWidth / 2;
                const hh = cam.displayHeight / 2;
                // В локальном кооперативе viewRadius слота 0 накрывает общий экран камеры, чтобы объекты/события
                // вокруг второго героя приходили с одного снимка (без дублей мира и звуков).
                const isCoop = (this.extraLocalSlots?.length ?? 0) > 0;
                const viewCenter = isCoop && this.coopCam ? this.coopCam : viewPos;
                const expectedView = computeClampedWorldViewRect(viewCenter.x, viewCenter.y, hw, hh, WORLD_SIZE);
                let soloViewRadius = Math.max(
                    DEFAULT_VIEW_RADIUS,
                    computeRequiredViewRadius(expectedView, viewPos.x, viewPos.y)
                );
                soloViewRadius = Math.max(soloViewRadius, computeRequiredViewRadius(expectedView, self.x, self.y));
                const viewFields = isCoop
                    ? computeCoopViewBounds(
                          viewCenter,
                          cam.displayWidth,
                          cam.displayHeight,
                          { x: self.x, y: self.y },
                          WORLD_SIZE
                      )
                    : { viewRadius: soloViewRadius, viewHalfWidth: hw, viewHalfHeight: hh };
                const sendOk = this.network.sendInput({
                    moveX: inputEnabled ? this.inputManager.moveX : 0,
                    moveY: inputEnabled ? this.inputManager.moveY : 0,
                    aimAngle: this.localHero.predictor.renderAngle,
                    running: inputEnabled && this.inputManager.running,
                    trigger: inputEnabled && (triggerNow || this.triggerPressedSinceInput),
                    // На сервер уходит только фактически предсказанный рывок — сервер не дэшится там, где клиент не дэшился.
                    dash: dashStarted,
                    ...viewFields
                });
                this.triggerPressedSinceInput = false;
                if (dashStarted) {
                    if (sendOk !== false) {
                        dashSentOk = true;
                        if (typeof this.network.getLastInputSeq === 'function') {
                            this.localHero.predictor.noteDashSent(this.network.getLastInputSeq());
                        }
                    } else {
                        this.localHero.predictor.rollbackLocalDashStart();
                    }
                }
            }
        }
        const dashStartedConfirmed = dashStarted && dashSentOk;
        if (dashStartedConfirmed) this.playSfx(Math.random() < 0.5 ? 'dash_1' : 'dash_2');

        const lp = this.localPrev;
        const dtSec = delta > 0 && delta <= 250 ? delta / 1000 : 0;
        const seq = self?.teleportSeq ?? -1;
        const isDead = Boolean(self?.isDead);
        const localPlayerId = self?.id ?? this.network.playerId ?? '';
        const localDeadVariant = pickDeadVariant(localPlayerId, seq);
        let speed = 0;
        if (enabled && self && dtSec > 0 && lp.teleportSeq === seq) {
            const v = Math.hypot(self.vx, self.vy);
            if (v <= MAX_VFX_SPEED) speed = v;
        }
        const simPos = this.localHero.predictor.simPos;
        const moveVel =
            enabled && self && lp.teleportSeq === seq
                ? slideVelocity(simPos.x, simPos.y, self.vx, self.vy, dtSec, this.colliders)
                : { vx: 0, vy: 0 };
        const walkStep = this.localWalkAnim.update(
            this.localHero.predictor.renderAngle,
            moveVel.vx,
            moveVel.vy,
            dtSec,
            isDead,
            seq
        );
        for (const [id, r] of this.recoilByPlayer) {
            const next = r * Math.exp(-dtSec * 16);
            if (next < 0.02) this.recoilByPlayer.delete(id);
            else this.recoilByPlayer.set(id, next);
        }
        const weaponId = self?.weaponId ?? START_WEAPON;
        const rigPose = computeRigPose({
            gait: walkStep.gait,
            phase: walkStep.phase,
            speedNorm: walkStep.speedNorm,
            isDead,
            weaponId,
            reloadRemainingMs: enabled && self ? self.reloadRemainingMs : 0,
            switchRemainingMs: enabled && self ? self.switchRemainingMs : 0,
            recoil: this.recoilByPlayer.get(localPlayerId) ?? 0
        });
        const selfUpgraded = self !== null && (self.upgradedWeaponIds?.includes(self.weaponId) ?? false);
        this.localHero.updateVisual(enabled, isDead, this.colliders, true, self?.rotation, {
            deadVariant: localDeadVariant,
            skinVariant: pickSkinVariant(localPlayerId),
            weaponId,
            weaponUpgraded: selfUpgraded,
            rigPose,
            gait: walkStep.gait,
            dtSec,
            teleportSeq: self?.teleportSeq ?? 0
        });
        // В коопе не рисуем «призрак» при обрыве и не оставляем тело мёртвого на месте гибели (респавн рядом с напарником).
        if ((this.extraLocalSlots?.length ?? 0) > 0 && (!ready || isDead)) this.localHero.setVisible(false);
        const sp = this.localHero.sprite;
        if (speed > RUN_SPEED + 100) {
            for (let k = 2; k >= 0; k--) {
                const t = k * 0.5;
                this.effects?.spawnHeroTrail(lp.x + (sp.x - lp.x) * t, lp.y + (sp.y - lp.y) * t, speed);
            }
        } else {
            this.effects?.spawnHeroTrail(lp.x, lp.y, speed);
        }
        lp.x = sp.x;
        lp.y = sp.y;
        lp.teleportSeq = seq;
        for (const s of this.extraLocalSlots ?? []) {
            this.stepExtraLocalSlot(
                s,
                delta,
                this.pauseMenu.open || step.action === 'opened',
                step.action === 'opened'
            );
        }
        this.updateLocalLabels();
        const visibleObjects = worldNet.getVisibleObjects();
        this.objectViewSync.sync(visibleObjects, worldNet.getSnapshotAgeMs(), this.colliders);
        this.effects?.update(delta);
        const remotes = this.syncRemotePlayers(delta, worldNet);
        const auraTargets: WeaponAuraTarget[] = [];
        if (enabled && self && selfUpgraded) {
            const lv = this.localHero.predictor.visual();
            auraTargets.push({ id: self.id, x: lv.x, y: lv.y, angle: this.localHero.predictor.renderAngle });
        }
        for (const s of this.extraLocalSlots ?? []) {
            const es = s.network.self;
            if (!es) continue;
            if (s.network.isReady() && !es.isDead && (es.upgradedWeaponIds?.includes(es.weaponId) ?? false) && s.hero) {
                const lv = s.hero.predictor.visual();
                auraTargets.push({ id: es.id, x: lv.x, y: lv.y, angle: s.hero.predictor.renderAngle });
            }
        }
        for (const r of remotes) {
            if (r.id === BOSS_ID || r.isDead || this.remoteWeaponUpgraded?.get(r.id) !== true) continue;
            auraTargets.push({ id: r.id, x: r.x, y: r.y, angle: r.rotation });
        }
        const fxNowMs = performance.now();
        this.electricFx?.update(fxNowMs, auraTargets, this.cameras.main.worldView);
        this.benchOverlay?.update(visibleObjects, this.getServerNowMs(), fxNowMs, this.cameras.main.worldView);
        this.fireFx?.update(visibleObjects, fxNowMs, this.cameras.main.worldView);
        const bloodEntities: BloodEntityState[] = [];
        if (self) {
            bloodEntities.push({
                id: self.id,
                x: sp.x,
                y: sp.y,
                isDead: self.isDead,
                hp: self.hp,
                teleportSeq: self.teleportSeq
            });
        }
        for (const r of remotes) bloodEntities.push(r);
        for (const s of this.extraLocalSlots ?? []) {
            const es = s.network.self;
            if (!es) continue;
            bloodEntities.push({
                id: es.id,
                x: s.hero ? s.hero.sprite.x : es.x,
                y: s.hero ? s.hero.sprite.y : es.y,
                isDead: es.isDead,
                hp: es.hp,
                teleportSeq: es.teleportSeq
            });
        }
        this.bloodFx?.update(fxNowMs, bloodEntities, this.objectViewSync.views);
        this.pushLocalStatuses();
        this.pushBenchPrompt(this.pauseMenu.open, visibleObjects);
        stepHordeMusic(
            worldNet.isReady() ? worldNet.self?.hordeRemainingMs : undefined,
            fxNowMs,
            this.audioPrefetchBackend !== 'noaudio' &&
                isSfxCached(this, HORDE_MUSIC_AUDIO_KEY) &&
                isSfxCached(this, HORDE_ROAR_AUDIO_KEY),
            this.hordeMusicState,
            {
                startMusic: () => {
                    this.sound.removeByKey(HORDE_MUSIC_AUDIO_KEY);
                    this.sound.play(HORDE_MUSIC_AUDIO_KEY, {
                        volume: computeHordeMusicVolume(this.volumes.music),
                        loop: false
                    });
                },
                stopMusic: () => {
                    this.sound.removeByKey(HORDE_MUSIC_AUDIO_KEY);
                },
                playRoar: () => {
                    this.sound.removeByKey(HORDE_ROAR_AUDIO_KEY);
                    this.playSfx(HORDE_ROAR_AUDIO_KEY, { volume: HORDE_ROAR_VOLUME });
                }
            }
        );
        this.music?.update({
            deltaMs: delta,
            self,
            ready,
            speed,
            running: enabled && this.inputManager.running,
            trigger: enabled && this.inputManager.trigger,
            dashStarted: dashStartedConfirmed,
            remotes,
            heroPos: { x: sp.x, y: sp.y },
            suppressed: this.hordeMusicState.active,
            volumeScale: this.musicVolumeScale()
        });
        this.pushOverlay();
    }

    private bindPrimaryNetwork(): void {
        this.network.onSnapshot = (msg) => this.handleSnapshot(msg);
        this.network.onStateChange = () => this.pushOverlay();
        this.network.onWelcome = () => this.onNetworkWelcome();
    }

    /** Активный источник общего мира: свежий сокет P1 в приоритете, иначе первый свежий сокет напарника (не замирает при обрыве P1). */
    private worldNetwork(): NetworkManager {
        if (isFreshWorldSource(this.network)) return this.network;
        for (const s of this.extraLocalSlots ?? []) if (isFreshWorldSource(s.network)) return s.network;
        if (this.network.isReady()) return this.network;
        for (const s of this.extraLocalSlots ?? []) if (s.network.isReady()) return s.network;
        return this.network;
    }

    private syncZombieViewsSource(net: NetworkManager): void {
        const prev = this.zombieViewsNet ?? null;
        if (prev === net) return;
        if (prev !== null) {
            for (const view of this.zombieViews.values()) view.destroy();
            this.zombieViews.clear();
        }
        this.zombieViewsNet = net;
    }

    private rebuildColliders(net: NetworkManager): void {
        const nextColliders: ColliderShape[] = [];
        for (const o of net.objects.values()) {
            const c = colliderFromState(o);
            if (c) nextColliders.push(c);
        }
        this.colliders = nextColliders;
        this.collidersNet = net;
    }

    private handleSnapshot(msg: SnapshotMessage): void {
        const self = msg.self;
        if (this.lastPlayerId !== self.id) {
            this.lastPlayerId = self.id;
            this.localHero.snapTo(self.x, self.y);
            this.remoteLegGaits?.clear();
        }
        this.localHero.applyServerState(self, this.network.getSnapshotServerAgeMs(), msg.ackInputSeq);
        this.inputManager.syncWeaponId(self.weaponId);
        emitHudHealth(this.game, { hp: self.hp });
        emitHudStamina(this.game, { stamina: self.stamina });
        const selfUpgraded = self.upgradedWeaponIds?.includes(self.weaponId) ?? false;
        emitHudProgress(this.game, {
            reloadRemainingMs: self.reloadRemainingMs,
            reloadTotalMs: weaponSpecFor(self.weaponId, selfUpgraded).reloadMs,
            switchRemainingMs: self.switchRemainingMs,
            switchTotalMs: SWITCH_DELAY_MS
        });
        const reloadSound = stepReloadSound(this.reloadSoundState, self, this.network.isReady(), msg.baseline);
        this.reloadSoundState = reloadSound.state;
        if (reloadSound.stop || reloadSound.play) this.sound.removeByKey('reload');
        if (reloadSound.play) this.playSfx('reload');
        const supplySound = stepGrenadeSupplySound(
            this.grenadeSupplySoundState,
            self,
            this.network.isReady(),
            msg.baseline
        );
        this.grenadeSupplySoundState = supplySound.state;
        if (supplySound.play) this.playSfx('reload', { volume: 0.8 });
        const ammoKey = `${self.weaponId}:${self.ammo}:${self.grenadeAmmo}:${selfUpgraded}`;
        if (ammoKey !== this.lastAmmoKey) {
            this.lastAmmoKey = ammoKey;
            this.pushHud();
        }
        // Мировую часть применяем только от выбранного источника мира — иначе эффекты/звуки продублируются при переключении.
        if (this.worldNetwork() === this.network) this.handleWorldEvents(msg, this.network);
        this.pushOverlay();
    }

    /** Общие для экрана объекты/коллайдеры/события/FX/звуки от одного активного сетевого источника net. */
    private handleWorldEvents(msg: SnapshotMessage, net: NetworkManager): void {
        const isWorldSource = this.worldNetwork() === net;
        if (isWorldSource) this.syncZombieViewsSource(net);
        const self = msg.self;
        for (const ev of msg.events) {
            if (ev.type === 'playerShot' && ev.playerId !== BOSS_ID) {
                this.recoilByPlayer.set(ev.playerId, 1);
                this.remoteWeaponIds.set(ev.playerId, ev.weaponId);
                (this.remoteWeaponUpgraded ??= new Map<string, boolean>()).set(ev.playerId, ev.upgraded === true);
            }
        }
        this.rebuildColliders(net);

        // Слушатель общего экрана: живая позиция P1, а если источник — напарник или P1 погиб — центр общей камеры (где живые).
        const heroVisual =
            net === this.network && !self.isDead
                ? this.localHero.predictor.visual()
                : this.coopCam
                  ? { x: this.coopCam.x, y: this.coopCam.y }
                  : { x: self.x, y: self.y };
        this.music?.handleSnapshot(msg, heroVisual, net.isReady());
        const deathSound = stepDeathSounds(
            this.deathSoundState ?? { selfDead: null, remoteDead: new Map<string, boolean>() },
            self.id,
            self.isDead,
            msg.players,
            msg.removedPlayers,
            msg.baseline,
            heroVisual
        );
        this.deathSoundState = deathSound.state;
        if (deathSound.volume > 0) this.playSfx('death', { volume: deathSound.volume });
        const damageSound = stepDamageSound(
            this.lastDamageSoundAtMs,
            this.time.now,
            msg.events,
            heroVisual,
            net.playerId,
            self.isDead
        );
        this.lastDamageSoundAtMs = damageSound.lastPlayedAtMs;
        if (damageSound.play) {
            this.playSfx(Math.random() < 0.5 ? 'damage_1' : 'damage_2', { volume: damageSound.volume });
        }
        const soundNowMs = this.time.now;
        this.impactSoundState ??= initialImpactSoundState();
        this.zombieAggroSoundState ??= initialZombieAggroSoundState();
        stepImpactSounds(
            msg.events,
            self.id,
            heroVisual.x,
            heroVisual.y,
            soundNowMs,
            this.impactSoundState,
            (key, volume, rate) => {
                this.playSfx(key, { volume, rate });
            }
        );
        stepZombieAggroSounds(
            msg.events,
            heroVisual.x,
            heroVisual.y,
            soundNowMs,
            this.zombieAggroSoundState,
            (key, volume, rate) => {
                this.playSfx(key, { volume, rate });
            }
        );

        // Выстрелы босса проигрываются с задержкой INTERP_DELAY_MS внутри BossView под интерполированное тело.
        const immediateEvents: GameEvent[] = [];
        const bossShots: PlayerShotEvent[] = [];
        for (const ev of msg.events) {
            if (ev.type === 'playerShot' && ev.playerId === BOSS_ID) bossShots.push(ev);
            else if (
                ev.type !== 'zombieAttack' &&
                ev.type !== 'impact' &&
                ev.type !== 'zombieAggro' &&
                !isBloodExplosionEvent(ev)
            ) {
                immediateEvents.push(ev);
            }
        }
        const nowPerfMs = performance.now();
        this.bloodFx?.handleEvents(msg.events, nowPerfMs, this.colliders);
        // Взрыв смерти зомби-босса kind:'blood': брызги/части/лужи и звук взрыва с мясным разрывом без огненного шара.
        let bloodBursts = 0;
        for (const ev of msg.events) {
            if (ev.type !== 'explosion' || ev.kind !== 'blood' || bloodBursts >= 2) continue;
            bloodBursts += 1;
            this.bloodFx?.spawnBossBurst(ev.x, ev.y, nowPerfMs, ev.angle, this.colliders);
            const dist = Math.hypot(ev.x - heroVisual.x, ev.y - heroVisual.y);
            const fb = computeExplosionFeedback(dist, isInPaddedWorldView(this, ev.x, ev.y, ev.radius));
            if (fb.play && fb.volume >= MIN_PLAY_VOLUME) {
                this.playSfx('barrel_explosion', { volume: fb.volume });
                this.playSfx('impact_flesh', { volume: fb.volume, rate: 0.72 });
            }
            if (fb.shakeIntensity > 0) this.cameras.main.shake(fb.shakeMs, fb.shakeIntensity);
        }
        for (const ev of msg.events) {
            if (ev.type !== 'zombieAttack') continue;
            if (ev.id === BOSS_ID) this.zombieBossView?.queueWindup(ev.angle, nowPerfMs, ev.attackKind);
            else this.zombieViews.get(ev.id)?.queueBite(nowPerfMs);
        }
        if (isWorldSource) {
            for (const ev of msg.events) {
                if (ev.type !== 'impact' || ev.surface !== 'flesh' || !isZombieId(ev.id)) continue;
                this.zombieViews.get(ev.id)?.noteImpact(ev, msg.players, nowPerfMs);
            }
        }
        this.electricFx?.handleShotEvents(msg.events, performance.now(), heroVisual, net.playerId);
        const onSelfDamaged = (): void => {
            if (net === this.network) this.localHero.flashDamage();
            else (this.extraLocalSlots ?? []).find((s) => s.network === net)?.hero?.flashDamage();
        };
        playServerEventsFeedback(
            this,
            immediateEvents,
            heroVisual,
            net.playerId,
            this.flashManager,
            onSelfDamaged,
            this.effects ?? undefined,
            this.sfxVolumeScale()
        );
        const extraSlots = this.extraLocalSlots ?? [];
        if (extraSlots.length > 0) {
            for (const ev of msg.events) {
                if (ev.type !== 'playerDamaged') continue;
                for (const s of extraSlots)
                    if (s.network !== net && s.network.self?.id === ev.id) s.hero?.flashDamage();
            }
        }
        if (bossShots.length > 0) {
            // performance.now() идёт и при остановленном RAF в фоновой вкладке — часы очереди не замирают.
            if (this.bossView) this.bossView.queueShots(bossShots, performance.now());
            else {
                playServerEventsFeedback(
                    this,
                    bossShots,
                    heroVisual,
                    net.playerId,
                    this.flashManager,
                    onSelfDamaged,
                    this.effects ?? undefined,
                    this.sfxVolumeScale()
                );
            }
        }
    }

    private computeAimTarget(
        px: number,
        py: number,
        currentAngle: number,
        im: Pick<InputManager, 'rightStick' | 'mouseAimEnabled'> = this.inputManager
    ): number {
        const rs = im.rightStick;
        if (rs.active) return Math.atan2(rs.y, rs.x);
        if (im.mouseAimEnabled === false) return currentAngle;
        const pointer = this.input.activePointer;
        const worldPoint = this.cameras.main.getWorldPoint(pointer.x, pointer.y);
        const dx = worldPoint.x - px;
        const dy = worldPoint.y - py;
        if (dx * dx + dy * dy <= BARREL_LOCAL_X ** 2 + BARREL_LOCAL_Y ** 2) return currentAngle;
        // Точное решение (T - m(a))×dir(a) = 0: итерация от m(currentAngle) даёт колебания периода 2.
        return Math.atan2(dy, dx) - Math.asin(BARREL_LOCAL_Y / Math.hypot(dx, dy));
    }

    private syncRemotePlayers(delta = 0, net: NetworkManager = this.network): RemotePlayerViewState[] {
        const localIds = new Set<string>();
        if (this.network?.playerId) localIds.add(this.network.playerId);
        if (this.network?.self) localIds.add(this.network.self.id);
        for (const s of this.extraLocalSlots ?? []) {
            if (s.network.playerId) localIds.add(s.network.playerId);
            if (s.network.self) localIds.add(s.network.self.id);
        }
        const allRemotes = net.getRemotePlayers(net.getNowMs());
        const remotes = localIds.size > 0 ? allRemotes.filter((r) => !localIds.has(r.id)) : allRemotes;
        const dtSec = delta > 0 && delta <= 250 ? delta / 1000 : 0;
        const nowMs = performance.now();
        this.syncZombieViewsSource(net);
        const bossState = remotes.find((r) => r.id === BOSS_ID);
        if (bossState && bossState.bossKind === 'zombie') {
            if (this.bossView) {
                this.bossView.destroy();
                this.bossView = null;
            }
            if (!this.zombieBossView) {
                this.zombieBossView = new ZombieBossView(this, {
                    playSound: (key, volume, rate) => {
                        this.playSfx(key, rate !== undefined ? { volume, rate } : { volume });
                    },
                    getEffects: () => this.effects ?? undefined,
                    getHeroPos: () => this.localHero.predictor.visual(),
                    getSelfId: () => this.network.playerId,
                    getSfxVolumeScale: () => this.sfxVolumeScale(),
                    isAudioUnlocked: () => !this.sound.locked
                });
            }
            this.zombieBossView.update(bossState, dtSec, nowMs);
        } else {
            if (this.zombieBossView) {
                this.zombieBossView.destroy();
                this.zombieBossView = null;
                this.sound.removeByKey('boss_roar');
            }
            if (bossState && !bossState.isDead) {
                if (!this.bossView) {
                    this.bossView = new BossView(this, {
                        flashManager: this.flashManager,
                        getEffects: () => this.effects ?? undefined,
                        getHeroPos: () => this.localHero.predictor.visual(),
                        getSelfId: () => this.network.playerId,
                        getSfxVolumeScale: () => this.sfxVolumeScale(),
                        playSound: (key, volume, rate) => {
                            this.playSfx(key, rate !== undefined ? { volume, rate } : { volume });
                        },
                        removeSound: (key) => {
                            this.sound.removeByKey(key);
                        },
                        isAudioUnlocked: () => !this.sound.locked
                    });
                }
                this.bossView.update(bossState, nowMs, dtSec);
            } else if (this.bossView) {
                this.bossView.destroy();
                this.bossView = null;
            }
        }

        const seen = new Set<string>();
        const seenZombies = new Set<string>();
        for (const r of remotes) {
            if (r.id === BOSS_ID) continue;
            if (isZombieId(r.id)) {
                // Живой зомби и труп (isDead) ведут один ZombieView; труп не исчезает по клиентскому таймеру — только по уходу id.
                seenZombies.add(r.id);
                let view = this.zombieViews.get(r.id);
                if (!view) {
                    view = new ZombieView(this, r.id, {
                        getEffects: () => this.effects ?? undefined,
                        playSound: (key, volume, rate) => {
                            this.playSfx(key, rate !== undefined ? { volume, rate } : { volume });
                        },
                        getHeroPos: () => this.localHero.predictor.visual(),
                        getSelfId: () => this.network.playerId,
                        getColliders: () => this.colliders
                    });
                    this.zombieViews.set(r.id, view);
                }
                view.update(r, dtSec, nowMs);
                continue;
            }
            seen.add(r.id);
            let sprite = this.remoteSprites.get(r.id);
            if (!sprite) {
                sprite = this.add.sprite(r.x, r.y, 'hero', 'hero').setDepth(DEPTHS.heroAndProjectile).setAlpha(1);
                this.remoteSprites.set(r.id, sprite);
            }
            let rigLayers = this.remoteRigLayers.get(r.id);
            if (!rigLayers) {
                rigLayers = createRemoteRigLayers(this, r.x, r.y);
                this.remoteRigLayers.set(r.id, rigLayers);
            }
            let speed = 0;
            let moveVx = 0;
            let moveVy = 0;
            let sx = r.x;
            let sy = r.y;
            let prev = this.prevMap.get(r.id);
            if (!prev) {
                prev = { x: r.x, y: r.y, teleportSeq: r.teleportSeq };
                this.prevMap.set(r.id, prev);
            } else {
                if (dtSec > 0 && !r.isDead && prev.teleportSeq === r.teleportSeq) {
                    const dx = r.x - prev.x;
                    const dy = r.y - prev.y;
                    const v = Math.hypot(dx, dy) / dtSec;
                    if (v <= MAX_VFX_SPEED) {
                        speed = v;
                        moveVx = dx / dtSec;
                        moveVy = dy / dtSec;
                        sx = prev.x;
                        sy = prev.y;
                    }
                }
            }
            let walkAnim = this.remoteWalkAnims.get(r.id);
            if (!walkAnim) {
                walkAnim = new HeroWalkAnimator();
                this.remoteWalkAnims.set(r.id, walkAnim);
            }
            const walkStep = walkAnim.update(r.rotation, moveVx, moveVy, dtSec, r.isDead, r.teleportSeq);
            prev.x = r.x;
            prev.y = r.y;
            prev.teleportSeq = r.teleportSeq;
            const remoteWid = this.remoteWeaponIds.get(r.id) ?? START_WEAPON;
            const remotePose = computeRigPose({
                gait: walkStep.gait,
                phase: walkStep.phase,
                speedNorm: walkStep.speedNorm,
                isDead: r.isDead,
                weaponId: remoteWid,
                recoil: r.isDead ? 0 : (this.recoilByPlayer.get(r.id) ?? 0)
            });
            applyRigPose(
                {
                    base: sprite,
                    weapon: rigLayers.weapon,
                    armU: rigLayers.armU,
                    armB: rigLayers.armB,
                    gloves: rigLayers.gloves,
                    legL: rigLayers.legL,
                    legR: rigLayers.legR
                },
                {
                    x: r.x,
                    y: r.y,
                    angle: r.rotation,
                    isDead: r.isDead,
                    deadVariant: pickDeadVariant(r.id, r.teleportSeq),
                    skinVariant: pickSkinVariant(r.id),
                    weaponId: remoteWid,
                    weaponUpgraded: this.remoteWeaponUpgraded?.get(r.id) === true,
                    pose: remotePose
                }
            );
            if (r.isDead) {
                this.remoteLegGaits?.delete(r.id);
            } else {
                let legGait = this.remoteLegGaits?.get(r.id);
                if (!legGait) {
                    legGait = createHeroLegGaitState();
                    this.remoteLegGaits?.set(r.id, legGait);
                }
                const legPose = stepHeroLegGait(legGait, {
                    x: r.x,
                    y: r.y,
                    rotation: r.rotation,
                    dtSec,
                    teleportSeq: r.teleportSeq,
                    gait: walkStep.gait
                });
                applyHeroLegsPose(rigLayers.legL, rigLayers.legR, legPose.legs);
            }
            if (speed > RUN_SPEED + 100) {
                for (let k = 2; k >= 0; k--) {
                    const t = k * 0.5;
                    this.effects?.spawnHeroTrail(sx + (r.x - sx) * t, sy + (r.y - sy) * t, speed);
                }
            } else {
                this.effects?.spawnHeroTrail(sx, sy, speed);
            }
        }
        for (const [id, sprite] of this.remoteSprites)
            if (!seen.has(id)) {
                sprite.destroy();
                this.remoteSprites.delete(id);
                this.prevMap.delete(id);
                this.remoteWalkAnims.delete(id);
                this.remoteLegGaits?.delete(id);
                this.remoteWeaponIds.delete(id);
                this.remoteWeaponUpgraded?.delete(id);
                this.recoilByPlayer.delete(id);
                const extra = this.remoteRigLayers.get(id);
                if (extra) {
                    destroyRemoteRigLayers(extra);
                    this.remoteRigLayers.delete(id);
                }
            }
        for (const [id, view] of this.zombieViews) {
            if (seenZombies.has(id)) continue;
            view.destroy();
            this.zombieViews.delete(id);
        }
        return remotes;
    }

    private updateGrenadeIndicator(show: boolean): void {
        this.drawGrenadeIndicator(
            this.grenadeGraphics ?? undefined,
            show,
            this.localHero.predictor.visual(),
            this.localHero.predictor.renderAngle,
            this.grenadeChargeMs
        );
    }

    private drawGrenadeIndicator(
        g: Phaser.GameObjects.Graphics | undefined,
        show: boolean,
        pos: { x: number; y: number },
        angle: number,
        chargeMs: number
    ): void {
        if (!g) return;
        g.clear();
        if (!show) return;
        const start = muzzlePosition(pos.x, pos.y, angle);
        const speed = grenadeThrowSpeedPxPerSec(chargeMs / GRENADE_CHARGE_FULL_MS);
        const travel = grenadeFreeTravelPx(speed);
        const tx = start.x + Math.cos(angle) * travel;
        const ty = start.y + Math.sin(angle) * travel;
        g.fillStyle(0xff6633, 0.1);
        g.fillCircle(tx, ty, GRENADE_BLAST_RADIUS);
        g.lineStyle(2, 0xff7744, 0.55);
        g.strokeCircle(tx, ty, GRENADE_BLAST_RADIUS);
        g.lineStyle(2, 0xa0e86a, 0.75);
        g.lineBetween(start.x, start.y, tx, ty);
    }

    private getServerNowMs(): number {
        const net = this.worldNetwork();
        return typeof net.getEstimatedServerNowMs === 'function' ? net.getEstimatedServerNowMs() : 0;
    }

    private pushBenchPrompt(forceHidden = false, objectsParam?: ObjectState[]): void {
        if (forceHidden) {
            if (this.lastActionKey !== 'hidden') {
                this.lastActionKey = 'hidden';
                emitHudAction(this.game, { text: '', visible: false, progressRatio: null });
            }
            return;
        }
        const extras = this.extraLocalSlots ?? [];
        const self = this.network.self;
        const objects =
            objectsParam ??
            (typeof this.network.getVisibleObjects === 'function' ? this.network.getVisibleObjects() : []);
        const candidates = [
            { label: '', net: this.network, self, x: self?.x ?? 0, y: self?.y ?? 0 },
            ...extras.flatMap((s) => {
                const es = s.network.self;
                if (!es) return [];
                const p = s.hero ? s.hero.predictor.visual() : { x: es.x, y: es.y };
                return [{ label: `Игрок ${s.slotNumber}: `, net: s.network, self: es, x: p.x, y: p.y }];
            })
        ].filter((c) => c.net.isReady() && c.self !== null && !c.self.isDead);
        const firstCandidate = { label: '', net: this.network, self, x: self?.x ?? 0, y: self?.y ?? 0 };
        let chosenBench = firstCandidate;
        let nearestBench: ObjectState | null = null;
        let bestBenchDist = Number.POSITIVE_INFINITY;
        let chosenBox = firstCandidate;
        let nearestBox: ObjectState | null = null;
        let bestBoxDist = Number.POSITIVE_INFINITY;
        // Только живые и подключённые кандидаты: мёртвый/отключённый напарник у объекта не должен скрывать подсказку живому.
        for (const c of candidates) {
            for (const o of objects) {
                const d = Math.hypot(o.x - c.x, o.y - c.y);
                if (o.type === 'weaponBench' && d <= WEAPON_BENCH_INTERACT_RANGE && d < bestBenchDist) {
                    bestBenchDist = d;
                    nearestBench = o;
                    chosenBench = c;
                } else if (o.type === 'grenadeBox' && d <= GRENADE_BOX_INTERACT_RANGE && d < bestBoxDist) {
                    bestBoxDist = d;
                    nearestBox = o;
                    chosenBox = c;
                }
            }
        }
        const serverNowMs = this.getServerNowMs();
        const benchPrompt = computeBenchPrompt({
            ready: chosenBench.net.isReady() && chosenBench.self !== null,
            isDead: Boolean(chosenBench.self?.isDead),
            bench: nearestBench,
            playerX: chosenBench.x,
            playerY: chosenBench.y,
            serverNowMs,
            ...(chosenBench.self
                ? { weaponId: chosenBench.self.weaponId, upgradedWeaponIds: chosenBench.self.upgradedWeaponIds }
                : {})
        });
        const boxPrompt = computeGrenadeBoxPrompt({
            ready: chosenBox.net.isReady() && chosenBox.self !== null,
            isDead: Boolean(chosenBox.self?.isDead),
            box: nearestBox,
            grenadeAmmo: chosenBox.self?.grenadeAmmo ?? 0,
            playerX: chosenBox.x,
            playerY: chosenBox.y,
            serverNowMs
        });
        const picked = pickInteractionPrompt(
            { prompt: benchPrompt, dist: bestBenchDist },
            { prompt: boxPrompt, dist: bestBoxDist }
        );
        const prompt = picked.prompt;
        const chosen = picked.source === 'grenadeBox' ? chosenBox : chosenBench;
        const closeHint = this.coopCloseHint === true;
        const finalVisible = Boolean(prompt.visible) || closeHint;
        const finalText =
            !prompt.visible && closeHint
                ? 'Подойдите ближе друг к другу'
                : prompt.visible && chosen.label
                  ? `${chosen.label}${prompt.text}`
                  : prompt.text;
        const finalRatio = prompt.visible ? prompt.progressRatio : null;
        const pct = finalRatio === null ? 'none' : String(Math.round(finalRatio * 100));
        const key = `${finalVisible}:${finalText}:${pct}`;
        if (key !== this.lastActionKey) {
            this.lastActionKey = key;
            emitHudAction(this.game, {
                text: finalText,
                visible: finalVisible,
                progressRatio: finalRatio
            });
        }
    }

    private pushHud(): void {
        const self = this.network.self;
        if (self) {
            emitHudWeapon(this.game, {
                weaponId: self.weaponId,
                iconFrame: WEAPONS[self.weaponId].iconFrame,
                ammo: self.ammo,
                upgraded: self.upgradedWeaponIds?.includes(self.weaponId) ?? false
            });
            emitHudHealth(this.game, { hp: self.hp });
            emitHudStamina(this.game, { stamina: self.stamina });
            emitHudGrenades(this.game, { grenadeAmmo: self.grenadeAmmo });
        }
        this.lastActionKey = '';
        this.pushBenchPrompt();
    }

    setGraphicsQuality(mode: GraphicsQuality): void {
        this.graphicsQuality = mode === 'low' ? 'low' : 'normal';
        setActiveGraphicsQuality(this.graphicsQuality);
        saveGraphicsQuality(this.graphicsQuality);
        this.flashManager?.setLowQuality(this.graphicsQuality === 'low');
        if (this.graphicsQuality === 'low') {
            this.effects?.destroy();
            this.effects = null;
        } else if (!this.effects) {
            this.effects = new EffectsManager(this);
        }
        if (
            typeof window !== 'undefined' &&
            this.scale &&
            this.scale.displaySize &&
            this.scale.canvas &&
            this.scale.baseSize
        ) {
            applyScaleBufferDpr(this.scale, window.innerWidth, window.innerHeight, getBrowserDevicePixelRatio());
        }
        this.onScaleResizeDpr();
    }

    private onNetworkWelcome(): void {
        this.localHero.resetPrediction();
        this.remoteLegGaits?.clear();
        this.grenadeSupplySoundState = null;
        // Сервер сбрасывает читы на смене сокета/сессии (setConnected) — UI переключателей синхронизирован с ним.
        this.cheatFlags = createDefaultCheatFlags();
        if (this.pauseMenu.open) this.pushMenu();
    }

    private pushLobbyMenu(force = false): void {
        if (!this.lobbyMenu) return;
        const view = computeLobbyMenuView(this.lobbyMenu.state);
        const payload = { visible: true as const, page: 'menu' as const, ...view };
        const key = JSON.stringify(payload);
        if (force || key !== this.lastLobbyMenuKey) {
            this.lastLobbyMenuKey = key;
            this.lastMenuKey = '';
            emitHudMenu(this.game, payload);
        }
    }

    private updateLobby(): void {
        if (!this.lobbyMenu) return;
        const startedNow = this.lobbyMenu.update(this.inputManager.readLobbyRaw());
        this.pushLobbyMenu();
        this.pushOverlay();
        if (!startedNow) return;
        const devices = this.lobbyMenu.state.players;
        this.lobbyMenu = null;
        this.pushMenu(true);
        this.startLocalPlayers(devices);
        this.pushOverlay();
    }

    /** Выход из игры обратно в стартовое лобби (Backspace в корне меню паузы): закрывает все локальные сессии и забывает токен P1. */
    private returnToLobby(): void {
        this.pauseMenu = initialPauseMenuState();
        this.cheatFlags = createDefaultCheatFlags();
        this.pushMenu(true);
        for (const s of this.extraLocalSlots ?? []) {
            s.network.onSnapshot = undefined;
            s.network.onStateChange = undefined;
            s.network.onWelcome = undefined;
            s.network.destroy();
            s.input.destroy();
            s.hero?.destroy();
            s.grenadeGraphics?.destroy();
        }
        this.extraLocalSlots = [];
        for (const label of this.localLabels ?? []) label.destroy();
        this.localLabels = [];
        this.coopCam = null;
        this.collidersNet = null;
        this.coopCloseHint = false;
        this.prevLobbyExitBackspace = true; // пока Backspace удерживается, лобби не удаляет игрока на следующем кадре
        for (let i = 0; i < 4; i++) {
            emitHudPlayerStatus(this.game, { slot: i, text: '', visible: i === 0 });
        }
        this.lastStatusKey = '["","","",""]';
        if (this.reloadSoundState?.playing) this.sound.removeByKey('reload');
        this.reloadSoundState = null;
        this.grenadeSupplySoundState = null;
        this.deathSoundState = null;
        this.grenadeGraphics?.clear();
        this.grenadeChargeMs = 0;
        this.triggerPressedSinceInput = false;
        this.prevTriggerLevel = false;
        this.triggerWeaponId = null;
        this.lastAmmoKey = '';
        this.localPrev.teleportSeq = -1;
        this.sound.removeByKey(HORDE_MUSIC_AUDIO_KEY);
        this.hordeMusicState = initialHordeMusicState();
        this.music?.update({
            deltaMs: 16,
            self: null,
            ready: false,
            speed: 0,
            running: false,
            trigger: false,
            dashStarted: false,
            remotes: [],
            heroPos: { x: 0, y: 0 },
            suppressed: true,
            volumeScale: this.musicVolumeScale()
        });

        this.network.onSnapshot = undefined;
        this.network.onStateChange = undefined;
        this.network.onWelcome = undefined;
        this.network.destroy();
        try {
            globalThis.sessionStorage?.removeItem(TOKEN_STORAGE_KEY);
        } catch {
            // Без sessionStorage токена и так нет — лобби откроется в чистом состоянии.
        }
        this.network = new NetworkManager({ viewRadius: DEFAULT_VIEW_RADIUS, autoConnect: false });
        this.bindPrimaryNetwork();

        this.lastPlayerId = null;
        this.localHero.resetPrediction();
        this.remoteLegGaits?.clear();
        this.localHero.setVisible(false);
        this.objectViewSync.destroyAll();
        this.inputManager.gamepadIndex = undefined;
        this.inputManager.keyboardEnabled = true;
        this.inputManager.mouseAimEnabled = true;
        this.inputManager.update();

        const cam = this.cameras.main;
        cam.useBounds = true;
        cam.setBounds(0, 0, WORLD_SIZE, WORLD_SIZE);
        cam.setZoom(computeGameCameraZoom(getBrowserDevicePixelRatio()));
        cam.startFollow(this.localHero.sprite, true, 1, 1);
        this.syncRemotePlayers(0, this.network);

        this.lobbyMenu = new LobbyMenuTracker();
        this.lastLobbyMenuKey = '';
        this.pushLobbyMenu(true);
        this.lastOverlay = { text: '', visible: false };
        emitUiOverlay(this.game, this.lastOverlay);
        this.pushHud();
    }

    private configureSlotInput(im: InputManager, device: LobbyDevice, isolate: boolean): void {
        if (device.kind === 'keyboard') {
            im.keyboardEnabled = true;
            im.mouseAimEnabled = true;
            im.gamepadIndex = isolate ? null : undefined;
        } else {
            im.gamepadIndex = device.padIndex;
            im.keyboardEnabled = !isolate;
            im.mouseAimEnabled = false;
        }
        // Пересчитываем prevKeys/prevPadButtons уже для НОВОГО устройства до потребления фронтов: зажатая в лобби кнопка
        // (A, которой стартовали, или Start) на первом игровом кадре не даёт ложный confirm/menuToggle/dash.
        if (typeof im.update === 'function') im.update();
        im.consumeConfirm();
        im.consumeDash();
        im.consumeReload();
        im.consumeInteract();
        im.consumeGrenadeStart();
        im.consumeGrenadeEnd();
        im.consumeWeaponDelta(0);
        im.consumeMenuToggle?.();
        im.consumeMenuUp?.();
        im.consumeMenuDown?.();
        im.consumeMenuLeft?.();
        im.consumeMenuRight?.();
        im.consumeMenuBack?.();
    }

    private startLocalPlayers(devices: LobbyDevice[]): void {
        const first = devices[0];
        if (!first) return;
        this.configureSlotInput(this.inputManager, first, devices.length > 1);
        // Только многопользовательский вход из лобби шлёт coopGroup (у соло hello прежний бит-в-бит и спавн chooseSpawn).
        const coopGroup = devices.length > 1 ? makeCoopGroupId() : undefined;
        this.network.coopGroup = coopGroup;
        this.extraLocalSlots = [];
        for (let i = 1; i < devices.length; i++) {
            const device = devices[i];
            // storage: null → память только этого слота: P2 не читает и не перезаписывает sessionToken первого игрока.
            const net = new NetworkManager({
                viewRadius: DEFAULT_VIEW_RADIUS,
                storage: null,
                ...(coopGroup ? { coopGroup } : {})
            });
            const input = new InputManager(this, undefined, {
                keyboard: device.kind === 'keyboard',
                gamepadIndex: device.kind === 'gamepad' ? device.padIndex : null
            });
            this.configureSlotInput(input, device, true);
            const slot: ExtraLocalSlot = {
                hudSlot: i,
                slotNumber: i + 1,
                device,
                network: net,
                input,
                hero: null,
                grenadeGraphics: this.add.graphics().setDepth(DEPTHS.laser),
                grenadeChargeMs: 0,
                walkAnim: new HeroWalkAnimator(),
                prev: { x: 0, y: 0, teleportSeq: -1 },
                lastPlayerId: null,
                lastAmmoKey: '',
                triggerPressedSinceInput: false,
                prevTriggerLevel: false,
                triggerWeaponId: null,
                inputAccumMs: 0
            };
            net.onSnapshot = (msg) => this.handleExtraSnapshot(slot, msg);
            net.onStateChange = () => this.pushOverlay();
            net.onWelcome = () => slot.hero?.resetPrediction();
            this.extraLocalSlots.push(slot);
        }
        if (this.extraLocalSlots.length > 0) this.cameras.main.stopFollow();
        if (!this.network.isReady()) this.network.retryNow();
        this.pushHud();
    }

    private handleExtraSnapshot(slot: ExtraLocalSlot, msg: SnapshotMessage): void {
        const self = msg.self;
        const net = slot.network;
        if (!slot.hero) {
            slot.hero = new LocalHeroController(this, self.x, self.y);
            slot.hero.snapTo(self.x, self.y);
        }
        if (slot.lastPlayerId !== self.id) {
            slot.lastPlayerId = self.id;
            slot.hero.snapTo(self.x, self.y);
        }
        slot.hero.applyServerState(self, net.getSnapshotServerAgeMs(), msg.ackInputSeq);
        slot.input.syncWeaponId(self.weaponId);
        const hudSlot = slot.hudSlot;
        emitHudHealth(this.game, { hp: self.hp, slot: hudSlot });
        emitHudStamina(this.game, { stamina: self.stamina, slot: hudSlot });
        const selfUpgraded = self.upgradedWeaponIds?.includes(self.weaponId) ?? false;
        emitHudProgress(this.game, {
            reloadRemainingMs: self.reloadRemainingMs,
            reloadTotalMs: weaponSpecFor(self.weaponId, selfUpgraded).reloadMs,
            switchRemainingMs: self.switchRemainingMs,
            switchTotalMs: SWITCH_DELAY_MS,
            slot: hudSlot
        });
        const ammoKey = `${self.weaponId}:${self.ammo}:${self.grenadeAmmo}:${selfUpgraded}`;
        if (ammoKey !== slot.lastAmmoKey) {
            slot.lastAmmoKey = ammoKey;
            emitHudWeapon(this.game, {
                weaponId: self.weaponId,
                iconFrame: WEAPONS[self.weaponId].iconFrame,
                ammo: self.ammo,
                upgraded: selfUpgraded,
                slot: hudSlot
            });
            emitHudGrenades(this.game, { grenadeAmmo: self.grenadeAmmo, slot: hudSlot });
        }
        // Если этот сокет сейчас выбран активным источником общего мира (слот 0 офлайн/завис) — мир и события берём от него.
        if (net !== this.network && this.worldNetwork() === net) this.handleWorldEvents(msg, net);
        this.pushOverlay();
    }

    private stepExtraLocalSlot(slot: ExtraLocalSlot, delta: number, menuOpen: boolean, menuJustOpened: boolean): void {
        slot.input.update();
        slot.input.updateTrigger(this.input.activePointer.leftButtonDown());
        const net = slot.network;
        const self = net.self;
        const ready = net.isReady();
        const enabled = ready && self !== null && !self.isDead;
        const inputEnabled = enabled && !menuOpen;
        const triggerNow = slot.input.trigger;
        if (
            !inputEnabled ||
            (self !== null && slot.triggerWeaponId !== null && self.weaponId !== slot.triggerWeaponId)
        ) {
            slot.triggerPressedSinceInput = false;
            slot.prevTriggerLevel = false;
        } else {
            if (triggerNow && !slot.prevTriggerLevel) slot.triggerPressedSinceInput = true;
            slot.prevTriggerLevel = triggerNow;
        }
        slot.triggerWeaponId = self ? self.weaponId : null;

        const dashEdge = slot.input.consumeDash() && !menuOpen;
        const reloadEdge = slot.input.consumeReload();
        const interactEdge = slot.input.consumeInteract();
        const grenadeStartEdge = slot.input.consumeGrenadeStart();
        const grenadeEndEdge = slot.input.consumeGrenadeEnd();
        const confirmEdge = slot.input.consumeConfirm();
        const directWeaponSlot = slot.input.hasDirectWeaponSlot();
        const weaponDelta = slot.input.consumeWeaponDelta(slot.input.getSelectedSlot());

        if (confirmEdge && !menuOpen) {
            if (!ready) net.retryNow();
            else if (self?.isDead) net.sendRespawn();
        }
        if (inputEnabled && reloadEdge) net.sendReload();
        if (inputEnabled && interactEdge) net.sendInteract();
        if (inputEnabled && grenadeStartEdge && self && self.grenadeAmmo > 0) net.sendGrenadeStart();
        if (enabled && grenadeEndEdge) net.sendGrenadeEnd();
        if (inputEnabled && weaponDelta !== null && self) {
            const next = nextAvailableWeaponId(self.weaponId, self.benchedWeaponIds, weaponDelta, directWeaponSlot);
            if (next !== null && next !== self.weaponId) net.sendSwitchWeapon(next);
        }

        if (inputEnabled && self && self.grenadeAmmo > 0 && slot.input.grenadeHeld) {
            slot.grenadeChargeMs += delta > 0 ? delta : 0;
        } else {
            slot.grenadeChargeMs = 0;
        }

        const hero = slot.hero;
        if (!hero) {
            slot.grenadeGraphics.clear();
            return;
        }

        const visual = hero.predictor.visual();
        const aimTarget = this.computeAimTarget(visual.x, visual.y, hero.predictor.renderAngle, slot.input);
        let slowed = false;
        for (const o of this.worldNetwork().objects.values()) {
            if (o.type === 'oilPuddle' && Math.hypot(o.x - visual.x, o.y - visual.y) <= (o.radius ?? 0)) slowed = true;
        }
        const pingMs = typeof net.getPingMs === 'function' ? net.getPingMs() : null;
        const oneWayMs = pingMs !== null ? pingMs / 2 : 0;
        const serverMayDrain =
            typeof net.canServerDrainStamina === 'function'
                ? net.canServerDrainStamina()
                : inputEnabled && slot.input.running && Math.hypot(slot.input.moveX, slot.input.moveY) > 1e-6;
        const serverStaminaForGate = computeDashStaminaGate({
            serverStamina: self ? self.stamina : 0,
            serverMayDrain,
            stateAgeMs: net.getSnapshotAgeMs() + oneWayMs,
            transitMs: oneWayMs + STEP_MS
        });
        const pendingDashSeq = hero.predictor.pendingDashSeq ?? null;
        const serverDashGateOk =
            self !== null &&
            self.dash === undefined &&
            pendingDashSeq === null &&
            serverStaminaForGate >= DASH_STAMINA_COST;
        const dashStarted = hero.predictor.advance(
            delta / 1000,
            { x: inputEnabled ? slot.input.moveX : 0, y: inputEnabled ? slot.input.moveY : 0 },
            inputEnabled && slot.input.running,
            aimTarget,
            this.colliders,
            WORLD_SIZE,
            inputEnabled,
            inputEnabled && dashEdge,
            slowed ? OIL_SLOW_MULTIPLIER : 1,
            serverDashGateOk
        );

        slot.inputAccumMs += delta;
        let dashSentOk = false;
        if (slot.inputAccumMs >= 33 || (inputEnabled && dashEdge) || menuJustOpened) {
            slot.inputAccumMs = 0;
            if (self !== null) {
                const cam = this.cameras.main;
                const viewPos = hero.predictor.visual();
                const viewFields = computeCoopViewBounds(
                    this.coopCam ?? viewPos,
                    cam.displayWidth,
                    cam.displayHeight,
                    { x: self.x, y: self.y },
                    WORLD_SIZE
                );
                const sendOk = net.sendInput({
                    moveX: inputEnabled ? slot.input.moveX : 0,
                    moveY: inputEnabled ? slot.input.moveY : 0,
                    aimAngle: hero.predictor.renderAngle,
                    running: inputEnabled && slot.input.running,
                    trigger: inputEnabled && (triggerNow || slot.triggerPressedSinceInput),
                    dash: dashStarted,
                    ...viewFields
                });
                slot.triggerPressedSinceInput = false;
                if (dashStarted) {
                    if (sendOk !== false) {
                        dashSentOk = true;
                        if (typeof net.getLastInputSeq === 'function') {
                            hero.predictor.noteDashSent(net.getLastInputSeq());
                        }
                    } else {
                        hero.predictor.rollbackLocalDashStart();
                    }
                }
            }
        }
        if (dashStarted && dashSentOk) this.playSfx(Math.random() < 0.5 ? 'dash_1' : 'dash_2');

        const prev = slot.prev;
        const dtSec = delta > 0 && delta <= 250 ? delta / 1000 : 0;
        const seq = self?.teleportSeq ?? -1;
        const isDead = Boolean(self?.isDead);
        const playerId = self?.id ?? net.playerId ?? '';
        let speed = 0;
        if (enabled && self && dtSec > 0 && prev.teleportSeq === seq) {
            const v = Math.hypot(self.vx, self.vy);
            if (v <= MAX_VFX_SPEED) speed = v;
        }
        const simPos = hero.predictor.simPos;
        const moveVel =
            enabled && self && prev.teleportSeq === seq
                ? slideVelocity(simPos.x, simPos.y, self.vx, self.vy, dtSec, this.colliders)
                : { vx: 0, vy: 0 };
        const walkStep = slot.walkAnim.update(hero.predictor.renderAngle, moveVel.vx, moveVel.vy, dtSec, isDead, seq);
        const weaponId = self?.weaponId ?? START_WEAPON;
        const rigPose = computeRigPose({
            gait: walkStep.gait,
            phase: walkStep.phase,
            speedNorm: walkStep.speedNorm,
            isDead,
            weaponId,
            reloadRemainingMs: enabled && self ? self.reloadRemainingMs : 0,
            switchRemainingMs: enabled && self ? self.switchRemainingMs : 0,
            recoil: this.recoilByPlayer.get(playerId) ?? 0
        });
        const selfUpgraded = self !== null && (self.upgradedWeaponIds?.includes(self.weaponId) ?? false);
        hero.updateVisual(enabled, isDead, this.colliders, true, self?.rotation, {
            deadVariant: pickDeadVariant(playerId, seq),
            skinVariant: pickSkinVariant(playerId),
            weaponId,
            weaponUpgraded: selfUpgraded,
            rigPose,
            gait: walkStep.gait,
            dtSec,
            teleportSeq: self?.teleportSeq ?? 0
        });
        if (!ready || isDead) hero.setVisible(false);
        this.drawGrenadeIndicator(
            slot.grenadeGraphics,
            inputEnabled && Boolean(self && self.grenadeAmmo > 0 && slot.input.grenadeHeld),
            visual,
            hero.predictor.renderAngle,
            slot.grenadeChargeMs
        );
        const sp = hero.sprite;
        if (speed > RUN_SPEED + 100) {
            for (let k = 2; k >= 0; k--) {
                const t = k * 0.5;
                this.effects?.spawnHeroTrail(prev.x + (sp.x - prev.x) * t, prev.y + (sp.y - prev.y) * t, speed);
            }
        } else {
            this.effects?.spawnHeroTrail(prev.x, prev.y, speed);
        }
        prev.x = sp.x;
        prev.y = sp.y;
        prev.teleportSeq = seq;
    }

    private updateCoopCamera(delta: number): void {
        const extras = this.extraLocalSlots ?? [];
        if (extras.length === 0) return;
        const points: { x: number; y: number }[] = [];
        // Камера следует только за живыми подключёнными локальными игроками: отключённый сокет не тянет камеру в точку обрыва.
        const self0 = this.network.self;
        if (this.network.isReady() && self0 && !self0.isDead) points.push(this.localHero.predictor.visual());
        for (const s of extras) {
            const es = s.network.self;
            if (s.network.isReady() && es && !es.isDead)
                points.push(s.hero ? s.hero.predictor.visual() : { x: es.x, y: es.y });
        }
        if (points.length === 0) {
            if (this.network.isReady() && self0) points.push({ x: self0.x, y: self0.y });
            for (const s of extras) {
                const es = s.network.self;
                if (s.network.isReady() && es) points.push({ x: es.x, y: es.y });
            }
        }
        if (points.length === 0) {
            if (self0) points.push({ x: self0.x, y: self0.y });
            for (const s of extras) {
                const es = s.network.self;
                if (es) points.push({ x: es.x, y: es.y });
            }
        }
        if (points.length === 0) return;
        const cam = this.cameras.main;
        const baseZoom = computeGameCameraZoom(getBrowserDevicePixelRatio());
        const dtSec = delta > 0 && delta <= 250 ? delta / 1000 : 0;
        this.coopCam = stepCoopCamera(
            this.coopCam,
            points,
            cam.width || 1280,
            cam.height || 720,
            baseZoom,
            WORLD_SIZE,
            dtSec
        );
        // У камеры Phaser clampX/подсчёт scroll смешивает width и displayWidth при zoom != 1 — центр задаём сами без bounds.
        cam.useBounds = false;
        cam.stopFollow();
        cam.setZoom(this.coopCam.zoom);
        cam.centerOn(this.coopCam.x, this.coopCam.y);
    }

    /** Метки P1..P4 постоянного экранного размера над локальными героями + флаг мягкой подсказки о сближении при сильном отзуме. */
    private updateLocalLabels(): void {
        const extras = this.extraLocalSlots ?? [];
        if (extras.length === 0) {
            this.coopCloseHint = false;
            for (const label of this.localLabels ?? []) label.setVisible(false);
            return;
        }
        if (this.localLabels.length === 0) {
            this.localLabels = Array.from({ length: extras.length + 1 }, (_, i) =>
                this.add
                    .text(0, 0, `P${i + 1}`, {
                        fontFamily: 'Orbitron, monospace',
                        fontSize: '24px',
                        fontStyle: 'bold',
                        color: LOCAL_SLOT_COLORS[i] ?? '#ffffff',
                        stroke: '#000000',
                        strokeThickness: 4,
                        resolution: 2
                    })
                    .setOrigin(0.5, 1)
                    .setDepth(DEPTHS.muzzleFlash + 1)
                    .setVisible(false)
            );
        }
        const cam = this.cameras.main;
        const effDpr = getBrowserDevicePixelRatio();
        const zoomX = Math.max(0.01, cam.zoomX || 0.5);
        const zoomNorm = zoomX / effDpr;
        if (!this.coopCloseHint && zoomNorm < COOP_ZOOM_HINT_ENTER) this.coopCloseHint = true;
        else if (this.coopCloseHint && zoomNorm > COOP_ZOOM_HINT_EXIT) this.coopCloseHint = false;

        const scale = (16 * effDpr) / (24 * zoomX);
        for (let i = 0; i < this.localLabels.length; i++) {
            const label = this.localLabels[i];
            const isFirst = i === 0;
            const s = isFirst ? undefined : extras[i - 1];
            const net = isFirst ? this.network : s?.network;
            const sprite = isFirst ? this.localHero.sprite : s?.hero?.sprite;
            const show = Boolean(net?.isReady() && net.self !== null && !net.self.isDead && sprite);
            if (show && net && sprite) {
                // Низ метки — над верхом спрайта + 6 CSS px (при базовом зуме совпадает с прежним sprite.y - 88).
                label.setPosition(sprite.x, sprite.y - sprite.displayHeight * sprite.originY - (6 * effDpr) / zoomX);
                label.setScale(scale, scale);
            }
            label.setVisible(show);
        }
    }

    private pushLocalStatuses(): void {
        const extras = this.extraLocalSlots ?? [];
        const self0 = this.network.self;
        const texts: string[] = [];
        for (let i = 0; i < 4; i++) {
            if (i === 0) {
                texts.push(
                    extras.length === 0
                        ? ''
                        : computeSlotStatusText({
                              slotNumber: 1,
                              deviceKind: this.inputManager.mouseAimEnabled ? 'keyboard' : 'gamepad',
                              ready: this.network.isReady(),
                              connectionState: this.network.connectionState,
                              isDead: Boolean(self0?.isDead),
                              respawnRemainingMs: self0
                                  ? Math.max(0, self0.respawnRemainingMs - this.network.getSnapshotAgeMs())
                                  : 0,
                              showLabel: true
                          })
                );
                continue;
            }
            const s = extras.find((item) => item.hudSlot === i);
            const es = s?.network.self;
            texts.push(
                s
                    ? computeSlotStatusText({
                          slotNumber: s.slotNumber,
                          deviceKind: s.device.kind,
                          ready: s.network.isReady(),
                          connectionState: s.network.connectionState,
                          isDead: Boolean(es?.isDead),
                          respawnRemainingMs: es
                              ? Math.max(0, es.respawnRemainingMs - s.network.getSnapshotAgeMs())
                              : 0,
                          showLabel: true
                      })
                    : ''
            );
        }
        const key = JSON.stringify(texts);
        if (key === this.lastStatusKey) return;
        this.lastStatusKey = key;
        for (let i = 0; i < texts.length; i++) {
            if (i > 0 && !extras.some((item) => item.hudSlot === i)) continue;
            emitHudPlayerStatus(this.game, {
                slot: i,
                text: texts[i],
                visible: i === 0 || extras.some((item) => item.hudSlot === i)
            });
        }
    }

    private pushMenu(force = false): void {
        if (this.lobbyMenu) {
            this.pushLobbyMenu(force);
            return;
        }
        const diagnostics =
            typeof this.network.getMenuDiagnostics === 'function' ? this.network.getMenuDiagnostics() : null;
        const view = computePauseMenuView(
            this.pauseMenu,
            this.volumes,
            this.graphicsQuality,
            undefined,
            diagnostics,
            this.cheatFlags
        );
        const key = JSON.stringify(view);
        if (force || key !== this.lastMenuKey) {
            this.lastMenuKey = key;
            emitHudMenu(this.game, view);
        }
    }

    private sfxVolumeScale(): number {
        return volumeScale(this.volumes?.sfx ?? DEFAULT_VOLUME_PERCENT);
    }

    private musicVolumeScale(): number {
        return volumeScale(this.volumes?.music ?? DEFAULT_VOLUME_PERCENT);
    }

    private playSfx(key: string, opts?: { volume?: number; rate?: number }): void {
        const scale = this.sfxVolumeScale();
        const baseVolume = opts?.volume ?? 1;
        if (scale <= 0 || baseVolume <= 0) return;
        if (!isSfxCached(this, key)) return;
        const volume = Math.min(1, baseVolume * scale);
        this.sound.play(key, opts?.rate !== undefined ? { volume, rate: opts.rate } : { volume });
    }

    private applyVolumesToPlaying(prevSfxScale: number, prevMusicScale: number): void {
        const sfxScale = this.sfxVolumeScale();
        if (sfxScale !== prevSfxScale && typeof this.sound.getAllPlaying === 'function') {
            for (const item of this.sound.getAllPlaying()) {
                // Петля серво сама пересчитывает gain * sfxScale каждый кадр; общий слайдер ей не перезаписывает громкость.
                if (item.key === HORDE_MUSIC_AUDIO_KEY || item.key === 'robot_turn') continue;
                const sound = adjustableSound(item);
                if (!sound) continue;
                const base = this.sfxBaseVolumes.get(item) ?? (prevSfxScale > 0 ? sound.volume / prevSfxScale : 1);
                this.sfxBaseVolumes.set(item, base);
                sound.setVolume(Math.min(1, base * sfxScale));
            }
        }
        const musicScale = this.musicVolumeScale();
        if (musicScale !== prevMusicScale && typeof this.sound.getAll === 'function') {
            const volume = computeHordeMusicVolume(this.volumes.music);
            for (const item of this.sound.getAll(HORDE_MUSIC_AUDIO_KEY)) {
                adjustableSound(item)?.setVolume(volume);
            }
        }
    }

    private pushOverlay(): void {
        if (this.lobbyMenu) {
            const hidden = { text: '', visible: false };
            if (this.lastOverlay.text !== hidden.text || this.lastOverlay.visible !== hidden.visible) {
                this.lastOverlay = hidden;
                emitUiOverlay(this.game, hidden);
            }
            return;
        }
        const self = this.network.self;
        const extras = this.extraLocalSlots ?? [];
        if (extras.length > 0) {
            const slots = [
                { net: this.network, self },
                ...extras.map((s) => ({ net: s.network, self: s.network.self }))
            ];
            const readySlots = slots.filter((s) => s.net.isReady());
            if (readySlots.length > 0) {
                const deadReady = readySlots.find((s) => s.self !== null && s.self.isDead);
                const anyAlive = readySlots.some((s) => s.self !== null && !s.self.isDead);
                const next =
                    !anyAlive && deadReady?.self
                        ? computeOverlayState({
                              state: deadReady.net.connectionState,
                              isReady: true,
                              isDead: true,
                              respawnRemainingMs: Math.max(
                                  0,
                                  deadReady.self.respawnRemainingMs - deadReady.net.getSnapshotAgeMs()
                              )
                          })
                        : { text: '', visible: false };
                if (next.text !== this.lastOverlay.text || next.visible !== this.lastOverlay.visible) {
                    this.lastOverlay = next;
                    emitUiOverlay(this.game, next);
                }
                return;
            }
            // Ни один локальный слот сейчас не ready — ниже общий баннер потери соединения.
        }
        const next = computeOverlayState({
            state: this.network.connectionState,
            isReady: this.network.isReady(),
            isDead: Boolean(self?.isDead),
            respawnRemainingMs: self ? Math.max(0, self.respawnRemainingMs - this.network.getSnapshotAgeMs()) : 0
        });
        if (next.text !== this.lastOverlay.text || next.visible !== this.lastOverlay.visible) {
            this.lastOverlay = next;
            emitUiOverlay(this.game, next);
        }
    }

    private cleanupScene(): void {
        this.music?.destroy();
        this.music = null;
        this.hordeAudioPrefetch?.stop();
        this.hordeAudioPrefetch = null;
        this.sfxAudioPrefetch?.stop();
        this.sfxAudioPrefetch = null;
        this.hordeAudioPrefetchLastKickMs = 0;
        if (this.html5PrefetchShared) this.html5PrefetchShared.busy = false;
        this.audioPrefetchBackend = 'noaudio';
        this.sound.removeByKey(HORDE_MUSIC_AUDIO_KEY);
        this.sound.removeByKey(HORDE_ROAR_AUDIO_KEY);
        this.hordeMusicState = initialHordeMusicState();
        this.bossView?.destroy();
        this.bossView = null;
        this.zombieBossView?.destroy();
        this.zombieBossView = null;
        this.sound.removeByKey('boss_roar');
        this.electricFx?.destroy();
        this.electricFx = null;
        this.benchOverlay?.destroy();
        this.benchOverlay = null;
        this.bloodFx?.destroy();
        this.bloodFx = null;
        this.fireFx?.destroy();
        this.fireFx = null;
        this.pushBenchPrompt(true);
        this.lastActionKey = '';
        this.pauseMenu = initialPauseMenuState();
        this.cheatFlags = createDefaultCheatFlags();
        this.lastMenuKey = '';
        this.lastMenuDiagnosticsMs = Number.NEGATIVE_INFINITY;
        emitHudMenu(this.game, computePauseMenuView(this.pauseMenu));
        this.triggerPressedSinceInput = false;
        this.prevTriggerLevel = false;
        this.triggerWeaponId = null;
        for (const view of this.zombieViews.values()) view.destroy();
        this.zombieViews.clear();
        this.zombieViewsNet = null;
        if (this.reloadSoundState?.playing) this.sound.removeByKey('reload');
        this.reloadSoundState = null;
        this.grenadeSupplySoundState = null;
        this.deathSoundState = null;
        this.impactSoundState = initialImpactSoundState();
        this.zombieAggroSoundState = initialZombieAggroSoundState();
        this.grenadeGraphics?.destroy();
        this.grenadeGraphics = null;
        this.grenadeChargeMs = 0;
        this.unsubscribeUiReady?.();
        this.unsubscribeUiReady = null;
        this.scale?.off('resize', this.onScaleResizeDpr);
        for (const s of this.extraLocalSlots ?? []) {
            s.network.onSnapshot = undefined;
            s.network.onStateChange = undefined;
            s.network.onWelcome = undefined;
            s.network.destroy();
            s.input.destroy();
            s.hero?.destroy();
            s.grenadeGraphics?.destroy();
        }
        this.extraLocalSlots = [];
        this.lobbyMenu = null;
        this.lastLobbyMenuKey = '';
        this.lastStatusKey = '';
        this.coopCam = null;
        this.collidersNet = null;
        this.coopCloseHint = false;
        this.prevLobbyExitBackspace = false;
        for (const label of this.localLabels ?? []) label.destroy();
        this.localLabels = [];
        for (let i = 0; i < 4; i++) {
            emitHudPlayerStatus(this.game, { slot: i, text: '', visible: i === 0 });
        }
        this.network.onSnapshot = undefined;
        this.network.onStateChange = undefined;
        this.network.onWelcome = undefined;
        this.objectViewSync.destroyAll();
        this.inputManager.destroy();
        this.localHero.destroy();
        this.localWalkAnim.reset();
        this.remoteWalkAnims.clear();
        this.remoteLegGaits?.clear();
        for (const extra of this.remoteRigLayers.values()) {
            destroyRemoteRigLayers(extra);
        }
        this.remoteRigLayers.clear();
        this.remoteWeaponIds.clear();
        this.remoteWeaponUpgraded?.clear();
        this.recoilByPlayer.clear();
        this.remoteSprites.clear();
        this.prevMap.clear();
        this.effects?.destroy();
        this.effects = null;
    }
}

type ExtraLocalSlot = {
    hudSlot: number;
    slotNumber: number;
    device: LobbyDevice;
    network: NetworkManager;
    input: InputManager;
    hero: LocalHeroController | null;
    grenadeGraphics: Phaser.GameObjects.Graphics;
    grenadeChargeMs: number;
    walkAnim: HeroWalkAnimator;
    prev: { x: number; y: number; teleportSeq: number };
    lastPlayerId: string | null;
    lastAmmoKey: string;
    triggerPressedSinceInput: boolean;
    prevTriggerLevel: boolean;
    triggerWeaponId: WeaponId | null;
    inputAccumMs: number;
};

type RemoteRigLayers = {
    weapon: Phaser.GameObjects.Sprite;
    armU: Phaser.GameObjects.Sprite;
    armB: Phaser.GameObjects.Sprite;
    gloves: Phaser.GameObjects.Sprite;
    legL: Phaser.GameObjects.Sprite;
    legR: Phaser.GameObjects.Sprite;
};

function createRemoteRigLayers(scene: Phaser.Scene, x: number, y: number): RemoteRigLayers {
    const weapon = scene.add
        .sprite(x, y, 'hero', 'weapon_rifle')
        .setDepth(DEPTHS.heroWeapon)
        .setName('heroWeapon')
        .setVisible(false);
    const armU = scene.add
        .sprite(x, y, 'hero', 'hero_arm_u')
        .setDepth(DEPTHS.heroArm)
        .setName('heroArm')
        .setVisible(false);
    const armB = scene.add
        .sprite(x, y, 'hero', 'hero_arm_b')
        .setDepth(DEPTHS.heroArm)
        .setName('heroArm')
        .setVisible(false);
    const gloves = scene.add
        .sprite(x, y, 'hero', 'hero_gloves')
        .setDepth(DEPTHS.heroGlove)
        .setName('heroGloves')
        .setVisible(false);
    const [legL, legR] = createHeroLegSprites(scene, x, y, 'heroLeg');
    return { weapon, armU, armB, gloves, legL, legR };
}

function destroyRemoteRigLayers(extra: RemoteRigLayers): void {
    extra.weapon.destroy();
    extra.armU.destroy();
    extra.armB.destroy();
    extra.gloves.destroy();
    extra.legL.destroy();
    extra.legR.destroy();
}
