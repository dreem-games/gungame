import Phaser from 'phaser';

import {
    BARREL_LOCAL_X,
    BARREL_LOCAL_Y,
    BOSS_ID,
    BLAST_KNOCKBACK_SPEED,
    DASH_SPEED,
    DASH_STAMINA_COST,
    DEFAULT_VIEW_RADIUS,
    GRENADE_BLAST_RADIUS,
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
import { computeClampedWorldViewRect, computeRequiredViewRadius } from '../../shared/viewRadius.ts';
import { START_WEAPON, WEAPONS, weaponSpecFor } from '../../shared/weapons.ts';
import type { WeaponId } from '../../shared/weapons.ts';
import {
    emitHudAction,
    emitHudGrenades,
    emitHudHealth,
    emitHudMenu,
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
    HORDE_MUSIC_AUDIO_KEY,
    HORDE_ROAR_AUDIO_KEY,
    type HordeAudioPrefetch
} from '../core/hordeAudioPrefetch.ts';
import { InputManager } from '../core/InputManager.ts';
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
import { createHeroLegSprites } from '../player/heroLegs.ts';
import { LocalHeroController } from '../player/LocalHeroController.ts';
import { applyRigPose, computeRigPose } from '../player/rigAnim.ts';
import { HeroWalkAnimator, slideVelocity } from '../player/walkAnim.ts';
import { WeaponBenchOverlay } from '../view/benchOverlay.ts';
import { computeBenchPrompt, nextAvailableWeaponId } from '../view/benchPrompt.ts';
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
    private deathSoundState: DeathSoundState | null = null;
    private lastDamageSoundAtMs = Number.NEGATIVE_INFINITY;
    private impactSoundState: ImpactSoundState = initialImpactSoundState();
    private zombieAggroSoundState: ZombieAggroSoundState = initialZombieAggroSoundState();
    private grenadeGraphics: Phaser.GameObjects.Graphics | null = null;
    private grenadeChargeMs = 0;
    private bossView: BossView | null = null;
    private zombieBossView: ZombieBossView | null = null;
    private readonly zombieViews = new Map<string, ZombieView>();
    private music: MusicSynth | null = null;
    private hordeMusicState: HordeMusicState = initialHordeMusicState();
    private hordeAudioPrefetch: HordeAudioPrefetch | null = null;
    private hordeAudioPrefetchLastKickMs = 0;
    private electricFx: ElectricFxManager | null = null;
    private benchOverlay: WeaponBenchOverlay | null = null;
    private bloodFx: BloodFxManager | null = null;
    private fireFx: FireFxManager | null = null;
    private lastActionKey = '';
    private pauseMenu: PauseMenuState = initialPauseMenuState();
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
        cam.setZoom(computeGameCameraZoom(getBrowserDevicePixelRatio()));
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
        this.deathSoundState = null;
        this.lastDamageSoundAtMs = Number.NEGATIVE_INFINITY;
        this.impactSoundState = initialImpactSoundState();
        this.zombieAggroSoundState = initialZombieAggroSoundState();
        this.sound.removeByKey(HORDE_MUSIC_AUDIO_KEY);
        this.hordeMusicState = initialHordeMusicState();
        this.hordeAudioPrefetch = null;
        this.grenadeChargeMs = 0;
        this.bossView = null;
        this.zombieBossView = null;
        this.electricFx = null;
        this.benchOverlay = null;
        this.bloodFx = null;
        this.fireFx = null;
        this.lastActionKey = '';
        this.pauseMenu = initialPauseMenuState();
        this.cheatFlags = createDefaultCheatFlags();
        this.volumes = loadVolumeSettings();
        this.graphicsQuality = getActiveGraphicsQuality();
        this.lastMenuKey = '';
        this.lastMenuDiagnosticsMs = Number.NEGATIVE_INFINITY;
        this.zombieViews.clear();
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
        this.hordeAudioPrefetchLastKickMs = performance.now();
        this.hordeAudioPrefetch = createHordeAudioPrefetch({
            fetchBuffer: async (url) => {
                const res = await fetch(url);
                if (!res.ok) throw new Error(`HTTP ${res.status} при загрузке ${url}`);
                return res.arrayBuffer();
            },
            decode: async (buf) => {
                const ctx = (this.sound as Phaser.Sound.BaseSoundManager & { context?: AudioContext }).context;
                if (!ctx) throw new Error('WebAudio AudioContext недоступен для фоновой музыки орды');
                return ctx.decodeAudioData(buf.slice(0));
            },
            has: (key) => this.cache?.audio?.exists(key) ?? false,
            put: (key, decoded) => {
                // Тот же путь, что и штатный WebAudioSoundManager Phaser: cache.audio.add(key, audioBuffer).
                this.cache?.audio?.add(key, decoded as AudioBuffer);
            },
            now: () => performance.now(),
            isCacheAlive: () => Boolean(this.cache?.audio),
            // Только warn (никогда console.error), частота ограничена HORDE_AUDIO_RETRY_MS на ключ.
            onError: (err) => {
                console.warn('horde audio prefetch retry:', err instanceof Error ? err.message : String(err));
            }
        });
        this.hordeAudioPrefetch.start();
        this.inputManager = new InputManager(this);
        this.flashManager = new FlashManager(this, () => this.colliders, this.graphicsQuality === 'low');
        if (!this.network) this.network = new NetworkManager({ viewRadius: DEFAULT_VIEW_RADIUS });

        this.localHero = new LocalHeroController(this, WORLD_SIZE / 2, WORLD_SIZE / 2);
        this.localWalkAnim.reset();
        this.remoteWalkAnims.clear();
        this.cameras.main
            .setBounds(0, 0, WORLD_SIZE, WORLD_SIZE)
            .setZoom(computeGameCameraZoom(getBrowserDevicePixelRatio()))
            .startFollow(this.localHero.sprite, true, 1, 1);
        this.onScaleResizeDpr();
        this.scale.on('resize', this.onScaleResizeDpr);

        this.network.onSnapshot = (msg) => this.handleSnapshot(msg);
        this.network.onStateChange = () => this.pushOverlay();
        this.network.onWelcome = () => this.onNetworkWelcome();
        this.unsubscribeUiReady = onUiReady(this.game, () => {
            this.pushHud();
            this.pushMenu(true);
        });
        if (!this.scene.isActive('UIScene')) this.scene.launch('UIScene');

        if (this.network.self) {
            this.localHero.snapTo(this.network.self.x, this.network.self.y);
            this.localHero.predictor.reconcile(this.network.self, 0);
        }
        this.pushHud();
        this.pushMenu(true);
        this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.cleanupScene, this);
    }

    update(_time: number, delta: number): void {
        this.inputManager.update();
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

        const visual = this.localHero.predictor.visual();
        const aimTarget = this.computeAimTarget(visual.x, visual.y, this.localHero.predictor.renderAngle);
        let slowed = false;
        for (const o of this.network.objects.values())
            if (o.type === 'oilPuddle' && Math.hypot(o.x - visual.x, o.y - visual.y) <= (o.radius ?? 0)) slowed = true;
        const ageNowMs =
            typeof this.network.getSnapshotServerAgeMs === 'function'
                ? this.network.getSnapshotServerAgeMs()
                : undefined;
        this.localHero.applyPendingReconcile(ageNowMs);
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
                const expectedView = computeClampedWorldViewRect(viewPos.x, viewPos.y, hw, hh, WORLD_SIZE);
                let viewRadius = Math.max(
                    DEFAULT_VIEW_RADIUS,
                    computeRequiredViewRadius(expectedView, viewPos.x, viewPos.y)
                );
                viewRadius = Math.max(viewRadius, computeRequiredViewRadius(expectedView, self.x, self.y));
                const sendOk = this.network.sendInput({
                    moveX: inputEnabled ? this.inputManager.moveX : 0,
                    moveY: inputEnabled ? this.inputManager.moveY : 0,
                    aimAngle: this.localHero.predictor.renderAngle,
                    running: inputEnabled && this.inputManager.running,
                    trigger: inputEnabled && (triggerNow || this.triggerPressedSinceInput),
                    // На сервер уходит только фактически предсказанный рывок — сервер не дэшится там, где клиент не дэшился.
                    dash: dashStarted,
                    viewRadius,
                    viewHalfWidth: hw,
                    viewHalfHeight: hh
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
            rigPose
        });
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
        const visibleObjects = this.network.getVisibleObjects();
        this.objectViewSync.sync(visibleObjects, this.network.getSnapshotAgeMs(), this.colliders);
        this.effects?.update(delta);
        const remotes = this.syncRemotePlayers(delta);
        const auraTargets: WeaponAuraTarget[] = [];
        if (enabled && self && selfUpgraded) {
            const lv = this.localHero.predictor.visual();
            auraTargets.push({ id: self.id, x: lv.x, y: lv.y, angle: this.localHero.predictor.renderAngle });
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
        this.bloodFx?.update(fxNowMs, bloodEntities, this.objectViewSync.views);
        this.pushBenchPrompt(this.pauseMenu.open, visibleObjects);
        // Пока музыка/рык не в общем cache.audio — повторный start() с троттлингом HORDE_AUDIO_RETRY_MS (общий реестр и кулдаун внутри).
        if (this.hordeAudioPrefetch && !this.hordeAudioPrefetch.isReady()) {
            if (fxNowMs - this.hordeAudioPrefetchLastKickMs >= HORDE_AUDIO_RETRY_MS) {
                this.hordeAudioPrefetchLastKickMs = fxNowMs;
                this.hordeAudioPrefetch.start();
            }
        }
        stepHordeMusic(
            ready ? this.network.self?.hordeRemainingMs : undefined,
            fxNowMs,
            Boolean(
                this.cache?.audio?.exists(HORDE_MUSIC_AUDIO_KEY) && this.cache?.audio?.exists(HORDE_ROAR_AUDIO_KEY)
            ),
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

    private handleSnapshot(msg: SnapshotMessage): void {
        const self = msg.self;
        if (this.lastPlayerId !== self.id) {
            this.lastPlayerId = self.id;
            this.localHero.snapTo(self.x, self.y);
        }
        this.localHero.applyServerState(self, this.network.getSnapshotServerAgeMs(), msg.ackInputSeq);
        this.inputManager.syncWeaponId(self.weaponId);
        for (const ev of msg.events) {
            if (ev.type === 'playerShot' && ev.playerId !== BOSS_ID) {
                this.recoilByPlayer.set(ev.playerId, 1);
                this.remoteWeaponIds.set(ev.playerId, ev.weaponId);
                (this.remoteWeaponUpgraded ??= new Map<string, boolean>()).set(ev.playerId, ev.upgraded === true);
            }
        }
        const nextColliders: ColliderShape[] = [];
        for (const o of this.network.objects.values()) {
            const c = colliderFromState(o);
            if (c) nextColliders.push(c);
        }
        this.colliders = nextColliders;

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

        const heroPos = this.localHero.predictor.visual();
        this.music?.handleSnapshot(msg, heroPos, this.network.isReady());
        const deathSound = stepDeathSounds(
            this.deathSoundState ?? { selfDead: null, remoteDead: new Map<string, boolean>() },
            self.id,
            self.isDead,
            msg.players,
            msg.removedPlayers,
            msg.baseline,
            heroPos
        );
        this.deathSoundState = deathSound.state;
        if (deathSound.volume > 0) this.playSfx('death', { volume: deathSound.volume });
        const damageSound = stepDamageSound(
            this.lastDamageSoundAtMs,
            this.time.now,
            msg.events,
            heroPos,
            this.network.playerId,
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
            heroPos.x,
            heroPos.y,
            soundNowMs,
            this.impactSoundState,
            (key, volume, rate) => {
                this.playSfx(key, { volume, rate });
            }
        );
        stepZombieAggroSounds(
            msg.events,
            heroPos.x,
            heroPos.y,
            soundNowMs,
            this.zombieAggroSoundState,
            (key, volume, rate) => {
                this.playSfx(key, { volume, rate });
            }
        );

        const ammoKey = `${self.weaponId}:${self.ammo}:${self.grenadeAmmo}:${selfUpgraded}`;
        if (ammoKey !== this.lastAmmoKey) {
            this.lastAmmoKey = ammoKey;
            this.pushHud();
        }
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
        const heroVisual = this.localHero.predictor.visual();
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
        this.electricFx?.handleShotEvents(msg.events, performance.now(), heroVisual, this.network.playerId);
        playServerEventsFeedback(
            this,
            immediateEvents,
            heroVisual,
            this.network.playerId,
            this.flashManager,
            () => this.localHero.flashDamage(),
            this.effects ?? undefined,
            this.sfxVolumeScale()
        );
        if (bossShots.length > 0) {
            // performance.now() идёт и при остановленном RAF в фоновой вкладке — часы очереди не замирают.
            if (this.bossView) this.bossView.queueShots(bossShots, performance.now());
            else {
                playServerEventsFeedback(
                    this,
                    bossShots,
                    heroVisual,
                    this.network.playerId,
                    this.flashManager,
                    () => this.localHero.flashDamage(),
                    this.effects ?? undefined,
                    this.sfxVolumeScale()
                );
            }
        }
        this.pushOverlay();
    }

    private computeAimTarget(px: number, py: number, currentAngle: number): number {
        const rs = this.inputManager.rightStick;
        if (rs.active) return Math.atan2(rs.y, rs.x);
        const pointer = this.input.activePointer;
        const worldPoint = this.cameras.main.getWorldPoint(pointer.x, pointer.y);
        const dx = worldPoint.x - px;
        const dy = worldPoint.y - py;
        if (dx * dx + dy * dy <= BARREL_LOCAL_X ** 2 + BARREL_LOCAL_Y ** 2) return currentAngle;
        // Точное решение (T - m(a))×dir(a) = 0: итерация от m(currentAngle) даёт колебания периода 2.
        return Math.atan2(dy, dx) - Math.asin(BARREL_LOCAL_Y / Math.hypot(dx, dy));
    }

    private syncRemotePlayers(delta = 0): RemotePlayerViewState[] {
        const remotes = this.network.getRemotePlayers(this.network.getNowMs());
        const dtSec = delta > 0 && delta <= 250 ? delta / 1000 : 0;
        const nowMs = performance.now();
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
                        getSfxVolumeScale: () => this.sfxVolumeScale()
                    });
                }
                this.bossView.update(bossState, nowMs);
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
                        getSelfId: () => this.network.playerId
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
        const g = this.grenadeGraphics;
        if (!g) return;
        g.clear();
        if (!show) return;
        const pos = this.localHero.predictor.visual();
        const angle = this.localHero.predictor.renderAngle;
        const start = muzzlePosition(pos.x, pos.y, angle);
        const speed = grenadeThrowSpeedPxPerSec(this.grenadeChargeMs / GRENADE_CHARGE_FULL_MS);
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
        return typeof this.network.getEstimatedServerNowMs === 'function' ? this.network.getEstimatedServerNowMs() : 0;
    }

    private pushBenchPrompt(forceHidden = false, objectsParam?: ObjectState[]): void {
        if (forceHidden) {
            if (this.lastActionKey !== 'hidden') {
                this.lastActionKey = 'hidden';
                emitHudAction(this.game, { text: '', visible: false, progressRatio: null });
            }
            return;
        }
        const self = this.network.self;
        const objects =
            objectsParam ??
            (typeof this.network.getVisibleObjects === 'function' ? this.network.getVisibleObjects() : []);
        const playerX = self?.x ?? 0;
        const playerY = self?.y ?? 0;
        let nearest: ObjectState | null = null;
        let bestDist = Number.POSITIVE_INFINITY;
        for (const o of objects) {
            if (o.type !== 'weaponBench') continue;
            const d = Math.hypot(o.x - playerX, o.y - playerY);
            if (d <= WEAPON_BENCH_INTERACT_RANGE && d < bestDist) {
                bestDist = d;
                nearest = o;
            }
        }
        const prompt = computeBenchPrompt({
            ready: this.network.isReady() && self !== null,
            isDead: Boolean(self?.isDead),
            bench: nearest,
            playerX,
            playerY,
            serverNowMs: this.getServerNowMs(),
            ...(self ? { weaponId: self.weaponId, upgradedWeaponIds: self.upgradedWeaponIds } : {})
        });
        const pct = prompt.progressRatio === null ? 'none' : String(Math.round(prompt.progressRatio * 100));
        const key = `${prompt.visible}:${prompt.text}:${pct}`;
        if (key !== this.lastActionKey) {
            this.lastActionKey = key;
            emitHudAction(this.game, {
                text: prompt.text,
                visible: prompt.visible,
                progressRatio: prompt.progressRatio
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
        // Сервер сбрасывает читы на смене сокета/сессии (setConnected) — UI переключателей синхронизирован с ним.
        this.cheatFlags = createDefaultCheatFlags();
        if (this.pauseMenu.open) this.pushMenu();
    }

    private pushMenu(force = false): void {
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
        const volume = Math.min(1, baseVolume * scale);
        this.sound.play(key, opts?.rate !== undefined ? { volume, rate: opts.rate } : { volume });
    }

    private applyVolumesToPlaying(prevSfxScale: number, prevMusicScale: number): void {
        const sfxScale = this.sfxVolumeScale();
        if (sfxScale !== prevSfxScale && typeof this.sound.getAllPlaying === 'function') {
            for (const item of this.sound.getAllPlaying()) {
                if (item.key === HORDE_MUSIC_AUDIO_KEY) continue;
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
        const self = this.network.self;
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
        this.hordeAudioPrefetchLastKickMs = 0;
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
        if (this.reloadSoundState?.playing) this.sound.removeByKey('reload');
        this.reloadSoundState = null;
        this.deathSoundState = null;
        this.impactSoundState = initialImpactSoundState();
        this.zombieAggroSoundState = initialZombieAggroSoundState();
        this.grenadeGraphics?.destroy();
        this.grenadeGraphics = null;
        this.grenadeChargeMs = 0;
        this.unsubscribeUiReady?.();
        this.unsubscribeUiReady = null;
        this.scale?.off('resize', this.onScaleResizeDpr);
        this.network.onSnapshot = undefined;
        this.network.onStateChange = undefined;
        this.network.onWelcome = undefined;
        this.objectViewSync.destroyAll();
        this.inputManager.destroy();
        this.localHero.destroy();
        this.localWalkAnim.reset();
        this.remoteWalkAnims.clear();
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
