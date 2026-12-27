import type Phaser from 'phaser';

import {
    BOSS_CRITICAL_HP_RATIO,
    BOSS_CRACK_HP_RATIO,
    BOSS_DISPLAY_HEIGHT,
    BOSS_DISPLAY_WIDTH,
    BOSS_ORIGIN_X,
    BOSS_ORIGIN_Y,
    BOSS_RADIUS,
    BOSS_SPARK_DURATION_MS,
    BOSS_SPARK_HP_RATIO,
    BOSS_SPARK_INTERVAL_MS,
    BOSS_SMOKE_CYCLE_MS,
    INTERP_DELAY_MS
} from '../../shared/constants.ts';
import type { PlayerShotEvent } from '../../shared/protocol.ts';
import type { FlashManager } from '../core/FlashManager.ts';

import { DEPTHS } from './depths.ts';
import { playServerEventsFeedback } from './effects.ts';
import type { EffectsManager } from './effectsManager.ts';
import { ensureObjectsMipTexture } from './objectView.ts';

export interface BossRenderState {
    x: number;
    y: number;
    rotation: number;
    hp: number; // нормализованный HP 0..100 из PlayerState
}

export interface BossViewDeps {
    flashManager: FlashManager;
    effects?: EffectsManager;
    getHeroPos: () => { x: number; y: number };
    getSelfId: () => string | null;
}

export function bossDamageStage(hpPct: number): { cracks: boolean; sparks: boolean; critical: boolean } {
    return {
        cracks: hpPct <= BOSS_CRACK_HP_RATIO * 100,
        sparks: hpPct <= BOSS_SPARK_HP_RATIO * 100,
        critical: hpPct <= BOSS_CRITICAL_HP_RATIO * 100
    };
}

// Плавное свечение с лёгким живым мерцанием красной оптики босса: сумма двух синусоид строго в [0.55, 1.0].
export function bossEyeGlowAlpha(nowMs: number): number {
    return 0.775 + 0.15 * Math.sin(nowMs * 0.0042) + 0.075 * Math.sin(nowMs * 0.0113 + 1.3);
}

const MAX_PENDING_SHOTS = 16;
const STALE_SHOT_WINDOW_MS = INTERP_DELAY_MS * 2;
const MAX_SHOT_FX_PER_FRAME = 4;

const CRACK_SIZE = BOSS_RADIUS * 2.15;
const FX_CANVAS_SIZE = 256;
const BOSS_FRAME_W = 310;
const BOSS_FRAME_H = 224;

// Фиксированные полилинии трещин от центра к ободку сферы (в долях радиуса текстуры 0..1 от центра).
const CRACK_PATHS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
    [
        [0.05, -0.05],
        [0.22, -0.18],
        [0.31, -0.35],
        [0.52, -0.42],
        [0.63, -0.66],
        [0.74, -0.78]
    ],
    [
        [0.22, -0.18],
        [0.38, -0.12],
        [0.52, -0.22]
    ],
    [
        [-0.06, -0.04],
        [-0.24, -0.2],
        [-0.44, -0.26],
        [-0.58, -0.46],
        [-0.8, -0.52]
    ],
    [
        [-0.24, -0.2],
        [-0.3, -0.44],
        [-0.42, -0.55]
    ],
    [
        [0.08, 0.06],
        [0.26, 0.22],
        [0.3, 0.42],
        [0.52, 0.55],
        [0.6, 0.8]
    ],
    [
        [0.3, 0.42],
        [0.56, 0.36],
        [0.78, 0.44]
    ],
    [
        [-0.06, 0.08],
        [-0.18, 0.3],
        [-0.4, 0.38],
        [-0.52, 0.6],
        [-0.72, 0.72]
    ],
    [
        [-0.18, 0.3],
        [-0.08, 0.54],
        [-0.16, 0.78]
    ]
];

// Молнии в координатах поляны текстуры (-1..1): разветвлённые зигзаги через бронесферу.
const ARC_PATHS: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
    [
        [-0.88, -0.42],
        [-0.52, -0.3],
        [-0.34, -0.48],
        [-0.06, -0.18],
        [0.14, -0.3],
        [0.38, 0.02],
        [0.66, -0.08],
        [0.92, 0.22]
    ],
    [
        [-0.06, -0.18],
        [-0.14, 0.12],
        [0.06, 0.3],
        [-0.04, 0.62],
        [0.22, 0.88]
    ],
    [
        [-0.68, 0.56],
        [-0.38, 0.34],
        [-0.2, 0.44],
        [0.12, 0.16],
        [0.44, 0.32],
        [0.78, 0.62]
    ]
];

function strokePaths(
    ctx: CanvasRenderingContext2D,
    paths: ReadonlyArray<ReadonlyArray<readonly [number, number]>>,
    scalePx: number
): void {
    const half = FX_CANVAS_SIZE / 2;
    ctx.beginPath();
    for (const path of paths) {
        for (let i = 0; i < path.length; i++) {
            const x = half + path[i][0] * scalePx;
            const y = half + path[i][1] * scalePx;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
        }
    }
    ctx.stroke();
}

// Кэшируемые в TextureManager текстуры трещин и молний: рисуются один раз и работают и в WebGL, и в Canvas2D.
function ensureBossFxTextures(scene: Phaser.Scene): void {
    const tm = scene.textures;
    if (!tm.exists('boss-cracks')) {
        const t = tm.createCanvas('boss-cracks', FX_CANVAS_SIZE, FX_CANVAS_SIZE);
        if (t) {
            const ctx = t.context;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.strokeStyle = 'rgba(10, 12, 16, 0.92)';
            ctx.lineWidth = 9;
            strokePaths(ctx, CRACK_PATHS, 108);
            ctx.strokeStyle = 'rgba(232, 242, 250, 0.98)';
            ctx.lineWidth = 3.6;
            strokePaths(ctx, CRACK_PATHS, 108);
            t.refresh();
        }
    }
    if (!tm.exists('boss-cracks-hot')) {
        const t = tm.createCanvas('boss-cracks-hot', FX_CANVAS_SIZE, FX_CANVAS_SIZE);
        if (t) {
            const ctx = t.context;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.strokeStyle = 'rgba(60, 14, 4, 0.95)';
            ctx.lineWidth = 11;
            strokePaths(ctx, CRACK_PATHS, 108);
            ctx.strokeStyle = 'rgba(255, 112, 26, 0.98)';
            ctx.lineWidth = 6;
            strokePaths(ctx, CRACK_PATHS, 108);
            ctx.strokeStyle = 'rgba(255, 232, 140, 1)';
            ctx.lineWidth = 2.4;
            strokePaths(ctx, CRACK_PATHS, 108);
            t.refresh();
        }
    }
    if (!tm.exists('boss-arc')) {
        const t = tm.createCanvas('boss-arc', FX_CANVAS_SIZE, FX_CANVAS_SIZE);
        if (t) {
            const ctx = t.context;
            ctx.lineCap = 'round';
            ctx.lineJoin = 'round';
            ctx.strokeStyle = 'rgba(40, 170, 255, 0.45)';
            ctx.lineWidth = 16;
            strokePaths(ctx, ARC_PATHS, 100);
            ctx.strokeStyle = 'rgba(110, 224, 255, 0.95)';
            ctx.lineWidth = 7;
            strokePaths(ctx, ARC_PATHS, 100);
            ctx.strokeStyle = 'rgba(255, 255, 255, 1)';
            ctx.lineWidth = 2.8;
            strokePaths(ctx, ARC_PATHS, 100);
            t.refresh();
        }
    }
    if (!tm.exists('boss-flame')) {
        const t = tm.createCanvas('boss-flame', 128, 128);
        if (t) {
            const ctx = t.context;
            const halo = ctx.createRadialGradient(64, 72, 6, 64, 72, 60);
            halo.addColorStop(0, 'rgba(255, 170, 40, 0.65)');
            halo.addColorStop(0.6, 'rgba(245, 90, 12, 0.35)');
            halo.addColorStop(1, 'rgba(200, 40, 0, 0)');
            ctx.fillStyle = halo;
            ctx.fillRect(0, 0, 128, 128);

            ctx.beginPath();
            ctx.moveTo(64, 10);
            ctx.bezierCurveTo(100, 46, 112, 92, 64, 116);
            ctx.bezierCurveTo(16, 92, 28, 46, 64, 10);
            ctx.closePath();
            const grad = ctx.createRadialGradient(64, 80, 4, 64, 72, 52);
            grad.addColorStop(0, 'rgba(255, 246, 170, 1)');
            grad.addColorStop(0.35, 'rgba(255, 196, 48, 0.98)');
            grad.addColorStop(0.7, 'rgba(245, 100, 16, 0.95)');
            grad.addColorStop(1, 'rgba(200, 38, 0, 0.85)');
            ctx.fillStyle = grad;
            ctx.fill();
            t.refresh();
        }
    }
    if (!tm.exists('boss-smoke')) {
        const t = tm.createCanvas('boss-smoke', 128, 128);
        if (t) {
            const ctx = t.context;
            const blobs: ReadonlyArray<readonly [number, number, number]> = [
                [64, 64, 54],
                [44, 52, 38],
                [86, 58, 40],
                [58, 88, 38]
            ];
            for (const [bx, by, br] of blobs) {
                const g = ctx.createRadialGradient(bx, by, 2, bx, by, br);
                g.addColorStop(0, 'rgba(30, 32, 36, 0.8)');
                g.addColorStop(0.55, 'rgba(40, 43, 48, 0.52)');
                g.addColorStop(1, 'rgba(52, 56, 62, 0)');
                ctx.fillStyle = g;
                ctx.fillRect(0, 0, 128, 128);
            }
            t.refresh();
        }
    }
    // Свечение красной оптики босса в координатах кадра boss (310×224): дуга оптики в (102..122, 93..130), центр (112, 112).
    // Мягкий красный ореол + яркие красно-оранжевые ядра по дуге глаза запекаются в пиксели без тинта Image.
    if (!tm.exists('boss-eye-glow')) {
        const t = tm.createCanvas('boss-eye-glow', BOSS_FRAME_W, BOSS_FRAME_H);
        if (t) {
            const ctx = t.context;
            const outer = ctx.createRadialGradient(112, 112, 4, 112, 112, 52);
            outer.addColorStop(0, 'rgba(255, 48, 24, 0.55)');
            outer.addColorStop(0.45, 'rgba(255, 30, 16, 0.26)');
            outer.addColorStop(1, 'rgba(255, 20, 10, 0)');
            ctx.fillStyle = outer;
            ctx.fillRect(0, 0, BOSS_FRAME_W, BOSS_FRAME_H);

            const cores: ReadonlyArray<readonly [number, number]> = [
                [110, 101],
                [114, 112],
                [110, 123]
            ];
            for (const [cx, cy] of cores) {
                const core = ctx.createRadialGradient(cx, cy, 2, cx, cy, 14);
                core.addColorStop(0, 'rgba(255, 190, 150, 0.95)');
                core.addColorStop(0.35, 'rgba(255, 92, 44, 0.9)');
                core.addColorStop(1, 'rgba(255, 40, 16, 0)');
                ctx.fillStyle = core;
                ctx.fillRect(0, 0, BOSS_FRAME_W, BOSS_FRAME_H);
            }
            t.refresh();
        }
    }
}

/**
 * Представление робота-босса: спрайт корпуса с origin в центре бронесферы, свечение красных глаз, трещины,
 * электроразряды и огонь/дым (без HP-полоски). Все игровые объекты принадлежат этому BossView и уничтожаются в destroy().
 * Выстрелы босса воспроизводятся с задержкой INTERP_DELAY_MS, синхронно с интерполированным телом.
 */
export class BossView {
    readonly body: Phaser.GameObjects.Image;
    readonly cracks: Phaser.GameObjects.Image;
    readonly eyeGlow: Phaser.GameObjects.Image;

    private readonly scene: Phaser.Scene;
    private readonly deps: BossViewDeps;
    private readonly arcGlow: Phaser.GameObjects.Image;
    private readonly fireGlow: Phaser.GameObjects.Image;
    private readonly arcs: Phaser.GameObjects.Image[];
    private readonly flames: Phaser.GameObjects.Image[];
    private readonly smoke: Phaser.GameObjects.Image[];
    private readonly pendingShots: { dueAtMs: number; event: PlayerShotEvent }[] = [];

    private lastHp: number | null = null;
    private hitFlashUntilMs = 0;
    private tinted = false;
    private destroyed = false;

    constructor(scene: Phaser.Scene, deps: BossViewDeps) {
        this.scene = scene;
        this.deps = deps;
        ensureBossFxTextures(scene);
        const textureKey = ensureObjectsMipTexture(scene);

        this.body = scene.add
            .image(0, 0, textureKey, 'boss')
            .setOrigin(BOSS_ORIGIN_X, BOSS_ORIGIN_Y)
            .setDisplaySize(BOSS_DISPLAY_WIDTH, BOSS_DISPLAY_HEIGHT)
            .setDepth(DEPTHS.heroAndProjectile)
            .setName('bossBody');

        this.cracks = scene.add
            .image(0, 0, 'boss-cracks')
            .setOrigin(0.5, 0.5)
            .setDisplaySize(CRACK_SIZE, CRACK_SIZE)
            .setDepth(DEPTHS.bossCracks)
            .setVisible(false)
            .setName('bossCracks');

        // Оверлей той же геометрии, что и корпус (кадр 310×224, тот же origin/displaySize/rotation): глаза на корпусе 1:1.
        this.eyeGlow = scene.add
            .image(0, 0, 'boss-eye-glow')
            .setOrigin(BOSS_ORIGIN_X, BOSS_ORIGIN_Y)
            .setDisplaySize(BOSS_DISPLAY_WIDTH, BOSS_DISPLAY_HEIGHT)
            .setBlendMode('ADD')
            .setDepth(DEPTHS.bossEyeGlow)
            .setVisible(true)
            .setActive(true)
            .setName('bossEyeGlow');

        this.arcGlow = scene.add
            .image(0, 0, 'level1', 'glow')
            .setBlendMode('ADD')
            .setTint(0x3ec8ff)
            .setDepth(DEPTHS.fxGlow)
            .setVisible(false)
            .setName('bossArcGlow');
        this.fireGlow = scene.add
            .image(0, 0, 'level1', 'glow')
            .setBlendMode('ADD')
            .setTint(0xff4800)
            .setDepth(DEPTHS.heroAndProjectile + 0.02)
            .setVisible(false)
            .setName('bossFireGlow');

        this.arcs = [];
        for (let i = 0; i < 2; i++) {
            this.arcs.push(
                scene.add
                    .image(0, 0, 'boss-arc')
                    .setBlendMode('ADD')
                    .setDepth(DEPTHS.fxHitSpark)
                    .setVisible(false)
                    .setName('bossSpark')
            );
        }

        this.flames = [];
        for (let i = 0; i < 3; i++) {
            this.flames.push(
                scene.add
                    .image(0, 0, 'boss-flame')
                    .setOrigin(0.5, 0.5)
                    .setDepth(DEPTHS.fxDebris)
                    .setVisible(false)
                    .setName('bossFlame')
            );
        }

        this.smoke = [];
        for (let i = 0; i < 4; i++) {
            this.smoke.push(
                scene.add.image(0, 0, 'boss-smoke').setDepth(DEPTHS.fxSmokeHigh).setVisible(false).setName('bossSmoke')
            );
        }
    }

    queueShots(events: readonly PlayerShotEvent[], nowMs: number): void {
        if (this.destroyed) return;
        for (const event of events) {
            if (event.type !== 'playerShot') continue;
            while (this.pendingShots.length >= MAX_PENDING_SHOTS) this.pendingShots.shift();
            this.pendingShots.push({ dueAtMs: nowMs + INTERP_DELAY_MS, event });
        }
    }

    update(r: BossRenderState, nowMs: number): void {
        if (this.destroyed) return;

        this.body.setPosition(r.x, r.y).setRotation(r.rotation);
        this.eyeGlow
            .setPosition(r.x, r.y)
            .setRotation(r.rotation)
            .setAlpha(bossEyeGlowAlpha(nowMs))
            .setVisible(this.body.visible && this.body.active)
            .setActive(this.body.active);

        // Короткая вспышка корпуса при падении HP (попадания по боссу видны по изменению HP снимка).
        if (this.lastHp !== null && r.hp < this.lastHp) {
            this.hitFlashUntilMs = nowMs + 70;
        }
        this.lastHp = r.hp;
        const shouldTint = nowMs < this.hitFlashUntilMs;
        if (shouldTint !== this.tinted) {
            this.tinted = shouldTint;
            if (shouldTint) this.body.setTint(0xffc0a0);
            else this.body.clearTint();
        }

        const stage = bossDamageStage(r.hp);

        // Трещины: кэшированная текстура с зубчатыми разломами; при критическом HP — раскалённая версия.
        this.cracks
            .setVisible(stage.cracks)
            .setTexture(stage.critical ? 'boss-cracks-hot' : 'boss-cracks')
            .setPosition(r.x, r.y)
            .setRotation(r.rotation);

        // Электрические разряды при HP ≤ 40%: два разряда сменяют друг друга с короткими паузами.
        if (stage.sparks) {
            const windowIdx = Math.floor(nowMs / BOSS_SPARK_INTERVAL_MS);
            const inWindow = ((nowMs % BOSS_SPARK_INTERVAL_MS) + BOSS_SPARK_INTERVAL_MS) % BOSS_SPARK_INTERVAL_MS;
            const activeIndex =
                inWindow < BOSS_SPARK_DURATION_MS
                    ? 0
                    : inWindow >= BOSS_SPARK_INTERVAL_MS - BOSS_SPARK_DURATION_MS
                      ? 1
                      : -1;
            this.arcGlow
                .setVisible(activeIndex >= 0)
                .setPosition(r.x, r.y)
                .setAlpha(0.4)
                .setDisplaySize(BOSS_RADIUS * 2.8, BOSS_RADIUS * 2.8);
            for (let i = 0; i < this.arcs.length; i++) {
                const arc = this.arcs[i];
                const on = activeIndex === i;
                arc.setVisible(on);
                if (!on) continue;
                const angle = windowIdx * 1.37 + i * 1.9;
                arc.setPosition(r.x, r.y)
                    .setRotation(angle)
                    .setDisplaySize(BOSS_RADIUS * 2.7, BOSS_RADIUS * 2.7)
                    .setAlpha(0.95);
            }
        } else {
            this.arcGlow.setVisible(false);
            for (const arc of this.arcs) arc.setVisible(false);
        }

        // Критический HP ≤ 20%: тёплое свечение под трещинами, языки пламени по ободу брони и густой дым сверху.
        if (stage.critical) {
            const flicker = Math.sin(nowMs * 0.023) * 0.5 + Math.sin(nowMs * 0.051) * 0.5;
            this.fireGlow
                .setVisible(true)
                .setPosition(r.x, r.y)
                .setAlpha(0.38 + 0.1 * flicker)
                .setDisplaySize(BOSS_RADIUS * 2.6, BOSS_RADIUS * 2.6);
            for (let i = 0; i < this.flames.length; i++) {
                const fl = this.flames[i];
                const phase = nowMs * 0.0045 + i * 2.09;
                const offA = i * ((Math.PI * 2) / this.flames.length) + 0.4 + Math.sin(phase * 0.6) * 0.2;
                const offD = BOSS_RADIUS * 0.82;
                const fx = r.x + Math.cos(offA) * offD;
                const fy = r.y + Math.sin(offA) * offD;
                fl.setVisible(true)
                    .setPosition(fx, fy)
                    .setRotation(offA + Math.PI / 2 + Math.sin(phase * 2.1) * 0.18)
                    .setAlpha(0.92)
                    .setDisplaySize(78 + 12 * Math.sin(phase * 2.3), 96 + 18 * Math.cos(phase * 1.9));
            }
            for (let i = 0; i < this.smoke.length; i++) {
                const sm = this.smoke[i];
                const p = (((nowMs / BOSS_SMOKE_CYCLE_MS + i / this.smoke.length) % 1) + 1) % 1;
                const sway = Math.sin(nowMs * 0.0012 + i * 1.7) * 30 * p;
                const size = 74 + 86 * p;
                sm.setVisible(true)
                    .setPosition(r.x + sway + (i - 1.5) * 12, r.y - 30 - p * 175)
                    .setRotation(i * 1.3 + p * 1.6)
                    .setDisplaySize(size, size)
                    .setAlpha(0.85 * Math.min(1, p * 6) * (1 - p));
            }
        } else {
            this.fireGlow.setVisible(false);
            for (const fl of this.flames) fl.setVisible(false);
            for (const sm of this.smoke) sm.setVisible(false);
        }

        this.flushDueShots(nowMs);
    }

    private flushDueShots(nowMs: number): void {
        if (this.pendingShots.length === 0) return;
        // Созревшие и свежие играем (не больше лимита за кадр), протухшие после лага/фона отбрасываем без залпа звуков.
        let write = 0;
        const due: PlayerShotEvent[] = [];
        for (let i = 0; i < this.pendingShots.length; i++) {
            const item = this.pendingShots[i];
            if (item.dueAtMs > nowMs) {
                this.pendingShots[write++] = item;
            } else if (item.dueAtMs >= nowMs - STALE_SHOT_WINDOW_MS && due.length < MAX_SHOT_FX_PER_FRAME) {
                due.push(item.event);
            }
        }
        this.pendingShots.length = write;
        if (due.length === 0) return;
        playServerEventsFeedback(
            this.scene,
            due,
            this.deps.getHeroPos(),
            this.deps.getSelfId(),
            this.deps.flashManager,
            () => {},
            this.deps.effects
        );
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;
        this.pendingShots.length = 0;
        this.lastHp = null;
        this.body.destroy();
        this.cracks.destroy();
        this.arcGlow.destroy();
        this.fireGlow.destroy();
        for (const arc of this.arcs) arc.destroy();
        for (const fl of this.flames) fl.destroy();
        for (const sm of this.smoke) sm.destroy();
        this.eyeGlow.destroy();
        this.arcs.length = 0;
        this.flames.length = 0;
        this.smoke.length = 0;
    }
}
