import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import type Phaser from 'phaser';

import {
    WEAPON_BENCH_HEIGHT,
    WEAPON_BENCH_INTERACT_RANGE,
    WEAPON_BENCH_UPGRADE_MS,
    WEAPON_BENCH_WIDTH
} from '../../../shared/constants.ts';
import type { ObjectState, SelfState } from '../../../shared/protocol.ts';
import { emitHudAction, onHudAction } from '../../../src/core/events.ts';
import type { HudActionPayload } from '../../../src/core/events.ts';

import { loadSrcModule } from './srcModuleLoader.ts';
import { makeUiStubScene, type StubObj } from './uiStubUtils.ts';

const { DEPTHS } = await loadSrcModule<typeof import('../../../src/view/depths.ts')>('src/view/depths.ts');

const promptMod = await loadSrcModule<typeof import('../../../src/view/benchPrompt.ts')>('src/view/benchPrompt.ts');
const overlayMod = await loadSrcModule<typeof import('../../../src/view/benchOverlay.ts')>('src/view/benchOverlay.ts');
const { computeBenchPrompt, nextAvailableWeaponId } = promptMod;

function benchObj(x: number, y: number, upgrade?: ObjectState['upgrade']): ObjectState {
    return {
        id: `bench-${x}-${y}`,
        type: 'weaponBench',
        x,
        y,
        vx: 0,
        vy: 0,
        rotation: 0,
        ...(upgrade !== undefined ? { upgrade } : {})
    };
}

test('computeBenchPrompt: не ready, мёртв, нет бенча, далеко, граница радиуса', () => {
    const hidden = { text: '', visible: false, progressRatio: null };
    const b = benchObj(1000, 1000);
    assert.deepEqual(
        computeBenchPrompt({ ready: false, isDead: false, bench: b, playerX: 1000, playerY: 1000, serverNowMs: 0 }),
        hidden
    );
    assert.deepEqual(
        computeBenchPrompt({ ready: true, isDead: true, bench: b, playerX: 1000, playerY: 1000, serverNowMs: 0 }),
        hidden
    );
    assert.deepEqual(
        computeBenchPrompt({ ready: true, isDead: false, bench: null, playerX: 1000, playerY: 1000, serverNowMs: 0 }),
        hidden
    );
    assert.deepEqual(
        computeBenchPrompt({
            ready: true,
            isDead: false,
            bench: b,
            playerX: 1000 + WEAPON_BENCH_INTERACT_RANGE + 0.5,
            playerY: 1000,
            serverNowMs: 0
        }),
        hidden
    );
    assert.deepEqual(
        computeBenchPrompt({
            ready: true,
            isDead: false,
            bench: b,
            playerX: 1000 + WEAPON_BENCH_INTERACT_RANGE,
            playerY: 1000,
            serverNowMs: 0
        }),
        { text: '[E / X] Улучшить', visible: true, progressRatio: null }
    );
});

test('computeBenchPrompt: пустой, зарядка 0/0.5/1 с клампом и без readyAtMs, готовый', () => {
    const base = { ready: true, isDead: false, playerX: 1000, playerY: 1000 };
    assert.deepEqual(computeBenchPrompt({ ...base, bench: benchObj(1000, 1000), serverNowMs: 0 }), {
        text: '[E / X] Улучшить',
        visible: true,
        progressRatio: null
    });

    assert.equal(WEAPON_BENCH_UPGRADE_MS, 7000);
    const charging = (readyAtMs?: number): ObjectState =>
        benchObj(1000, 1000, { weaponId: 'rifle', upgraded: false, ...(readyAtMs !== undefined ? { readyAtMs } : {}) });

    const r0 = computeBenchPrompt({ ...base, bench: charging(7000), serverNowMs: 0 });
    assert.equal(r0.text, 'Модификация…');
    assert.equal(r0.visible, true);
    assert.equal(r0.progressRatio, 0);

    const rHalf = computeBenchPrompt({ ...base, bench: charging(7000), serverNowMs: 3500 });
    assert.equal(rHalf.text, 'Модификация…');
    assert.equal(rHalf.visible, true);
    assert.ok(Math.abs((rHalf.progressRatio ?? -1) - 0.5) < 1e-9);

    const r1 = computeBenchPrompt({ ...base, bench: charging(7000), serverNowMs: 7000 });
    assert.equal(r1.progressRatio, 1);
    const rClampLow = computeBenchPrompt({ ...base, bench: charging(7000), serverNowMs: -500 });
    assert.equal(rClampLow.progressRatio, 0);
    const rClampHigh = computeBenchPrompt({ ...base, bench: charging(7000), serverNowMs: 9000 });
    assert.equal(rClampHigh.progressRatio, 1);

    const rMissing = computeBenchPrompt({ ...base, bench: charging(undefined), serverNowMs: 100 });
    assert.deepEqual(rMissing, { text: 'Модификация…', visible: true, progressRatio: null });
    const rNan = computeBenchPrompt({
        ...base,
        bench: benchObj(1000, 1000, { weaponId: 'rifle', upgraded: false, readyAtMs: NaN }),
        serverNowMs: 100
    });
    assert.deepEqual(rNan, { text: 'Модификация…', visible: true, progressRatio: null });

    assert.deepEqual(
        computeBenchPrompt({
            ...base,
            bench: benchObj(1000, 1000, { weaponId: 'shotgun', upgraded: true, readyAtMs: 123 }),
            serverNowMs: 50
        }),
        { text: '[E / X] Забрать', visible: true, progressRatio: null }
    );
});

test('nextAvailableWeaponId: пропуск 1 и 2 заблокированных слотов, wrap-around и отсутствие зацикливания', () => {
    assert.equal(nextAvailableWeaponId('rifle', undefined, 1), 'assaultRifle');
    assert.equal(nextAvailableWeaponId('rifle', [], 1), 'assaultRifle');
    assert.equal(nextAvailableWeaponId('rifle', [], -1), 'shotgun');
    assert.equal(nextAvailableWeaponId('rifle', [], 2), 'shotgun');
    assert.equal(nextAvailableWeaponId('rifle', ['assaultRifle'], 1), 'shotgun', 'пропуск 1 заблокированного');
    assert.equal(nextAvailableWeaponId('shotgun', ['shotgun'], -1), 'assaultRifle', 'wrap-around через начало списка');
    assert.equal(
        nextAvailableWeaponId('shotgun', ['assaultRifle'], 1),
        'rifle',
        'wrap-around с конца в начало минуя заблокированный'
    );
    assert.equal(
        nextAvailableWeaponId('rifle', ['assaultRifle', 'shotgun'], 1),
        null,
        '2 заблокированных слота → нет другого доступного → null (не текущий и не зависание)'
    );
    assert.equal(
        nextAvailableWeaponId('assaultRifle', ['rifle', 'shotgun'], -1),
        null,
        'все остальные заблокированы → null за конечное число шагов'
    );
    assert.equal(nextAvailableWeaponId('rifle', ['rifle'], 1), 'assaultRifle');

    // Direct number selection (directSlot = true): a blocked target slot returns null (do not send), an available one returns the exact slot.
    assert.equal(nextAvailableWeaponId('assaultRifle', ['rifle'], -1, true), null);
    assert.equal(nextAvailableWeaponId('rifle', [], 2, true), 'shotgun');
    assert.equal(nextAvailableWeaponId('shotgun', ['rifle', 'assaultRifle'], -1, true), null);
    assert.equal(nextAvailableWeaponId('shotgun', ['rifle'], -1, true), 'assaultRifle');
});

test('emitHudAction / onHudAction: типизированная доставка на game.events и отписка', () => {
    const emitter = new EventEmitter();
    const game = { events: emitter } as unknown as Phaser.Game;
    const got: HudActionPayload[] = [];
    const off = onHudAction(game, (p) => got.push(p));

    const payload: HudActionPayload = { text: 'Модификация…', visible: true, progressRatio: 0.25 };
    emitHudAction(game, payload);
    assert.deepEqual(got, [payload]);

    off();
    emitHudAction(game, { text: '', visible: false, progressRatio: null });
    assert.equal(got.length, 1, 'после отписки слушатель не вызывается');
});

test('isBenchBluePixel и benchGlowAlpha: фильтр синих пикселей и плавные диапазоны alpha idle/charging', () => {
    assert.equal(overlayMod.isBenchBluePixel(40, 160, 230, 255), true, 'яркий циановый/синий пиксель выбран');
    assert.equal(overlayMod.isBenchBluePixel(90, 190, 220, 80), true, 'голубой непрозрачный пиксель выбран');
    assert.equal(overlayMod.isBenchBluePixel(40, 160, 230, 10), false, 'прозрачный пиксель (alpha <= 40) отсеян');
    assert.equal(overlayMod.isBenchBluePixel(120, 125, 130, 255), false, 'серый металл не выбран');
    assert.equal(overlayMod.isBenchBluePixel(210, 180, 60, 255), false, 'жёлтая полоса не выбрана');
    assert.equal(overlayMod.isBenchBluePixel(220, 40, 30, 255), false, 'красный пиксель не выбран');
    assert.equal(overlayMod.isBenchBluePixel(150, 210, 180, 255), false, 'зеленоватый с b < g не выбран (b >= g)');

    const sample = (charging: boolean): number[] => {
        const out: number[] = [];
        for (let t = 0; t <= 5600; t += 25) out.push(overlayMod.benchGlowAlpha(charging, t));
        return out;
    };
    const idle = sample(false);
    const charging = sample(true);
    assert.ok(
        idle.every((a) => a >= 0.35 - 1e-9 && a <= 0.95 + 1e-9),
        `idle alpha в 0.35..0.95: min=${Math.min(...idle)}, max=${Math.max(...idle)}`
    );
    assert.ok(
        charging.every((a) => a >= 0.65 - 1e-9 && a <= 1 + 1e-9),
        `charging alpha в 0.65..1: min=${Math.min(...charging)}, max=${Math.max(...charging)}`
    );
    assert.ok(Math.max(...idle) - Math.min(...idle) > 0.4, 'в idle есть плавное дыхание (размах > 0.4)');
    assert.ok(Math.max(...charging) - Math.min(...charging) > 0.25, 'в зарядке есть живая пульсация');

    // Smoothness: no jumps between consecutive 16 ms frames (no strobing).
    for (const chargingFlag of [false, true]) {
        for (let t = 0; t < 6000; t += 16) {
            const a0 = overlayMod.benchGlowAlpha(chargingFlag, t);
            const a1 = overlayMod.benchGlowAlpha(chargingFlag, t + 16);
            assert.ok(Math.abs(a1 - a0) < 0.06, `плавная пульсация без скачков при t=${t}`);
        }
    }
});

interface FakeFrame {
    name: string | number;
    realWidth: number;
    realHeight: number;
}

interface FakeObj {
    kind: 'image' | 'rect';
    texture: { key: string };
    frame: FakeFrame;
    x: number;
    y: number;
    rotation: number;
    originX: number;
    originY: number;
    scaleX: number;
    scaleY: number;
    alpha: number;
    visible: boolean;
    active: boolean;
    depth: number;
    name: string;
    blendMode: string;
    fillColor: number;
    fillAlpha: number;
    data: Record<string, unknown>;
    destroyed: boolean;
    setFrameCalls: number;
    displayWidth: number;
    displayHeight: number;
    width: number;
    height: number;
    setOrigin(x: number, y?: number): FakeObj;
    setPosition(x: number, y: number): FakeObj;
    setRotation(r: number): FakeObj;
    setScale(x: number, y?: number): FakeObj;
    setDisplaySize(w: number, h: number): FakeObj;
    setBlendMode(m: string): FakeObj;
    setDepth(d: number): FakeObj;
    setAlpha(a: number): FakeObj;
    setVisible(v: boolean): FakeObj;
    setActive(v: boolean): FakeObj;
    setFrame(name: string): FakeObj;
    setTexture(key: string, frame?: string): FakeObj;
    setName(n: string): FakeObj;
    setData(k: string, v: unknown): FakeObj;
    setFillStyle(c: number, a?: number): FakeObj;
    destroy(): void;
}

function frameDims(tex: string, frame?: string): { realWidth: number; realHeight: number } {
    if (tex === 'level1' || tex === 'fx-bench-blue-glow') return { realWidth: 352, realHeight: 220 };
    if (tex === 'fx-cyan-glow') return { realWidth: 128, realHeight: 128 };
    if (tex === 'guns') {
        if (frame === 'smg') return { realWidth: 512, realHeight: 318 };
        if (frame === 'shotgun') return { realWidth: 512, realHeight: 233 };
        return { realWidth: 512, realHeight: 223 };
    }
    if (tex === 'gun-up-rifle') return { realWidth: 512, realHeight: 223 };
    if (tex === 'gun-up-smg') return { realWidth: 512, realHeight: 318 };
    if (tex === 'gun-up-shotgun') return { realWidth: 512, realHeight: 233 };
    return { realWidth: 256, realHeight: 256 };
}

function makeFakeObj(
    kind: 'image' | 'rect',
    x: number,
    y: number,
    tex: string,
    frameName?: string,
    w = 120,
    h = 8
): FakeObj {
    const dims = kind === 'image' ? frameDims(tex, frameName) : { realWidth: w, realHeight: h };
    const obj: FakeObj = {
        kind,
        texture: { key: tex },
        frame: { name: frameName ?? '__BASE', realWidth: dims.realWidth, realHeight: dims.realHeight },
        x,
        y,
        rotation: 0,
        originX: 0.5,
        originY: 0.5,
        scaleX: 1,
        scaleY: 1,
        alpha: 1,
        visible: true,
        active: true,
        depth: 0,
        name: '',
        blendMode: 'NORMAL',
        fillColor: 0,
        fillAlpha: 1,
        data: {},
        destroyed: false,
        setFrameCalls: 0,
        width: kind === 'rect' ? w : dims.realWidth,
        height: kind === 'rect' ? h : dims.realHeight,
        get displayWidth() {
            return Math.abs(this.scaleX * this.width);
        },
        set displayWidth(v: number) {
            this.scaleX = v / this.width;
        },
        get displayHeight() {
            return Math.abs(this.scaleY * this.height);
        },
        set displayHeight(v: number) {
            this.scaleY = v / this.height;
        },
        setOrigin(px, py = px) {
            obj.originX = px;
            obj.originY = py;
            return obj;
        },
        setPosition(px, py) {
            obj.x = px;
            obj.y = py;
            return obj;
        },
        setRotation(r) {
            obj.rotation = r;
            return obj;
        },
        setScale(sx, sy = sx) {
            obj.scaleX = sx;
            obj.scaleY = sy;
            return obj;
        },
        setDisplaySize(w2, h2) {
            obj.scaleX = w2 / obj.frame.realWidth;
            obj.scaleY = h2 / obj.frame.realHeight;
            return obj;
        },
        setBlendMode(m) {
            obj.blendMode = m;
            return obj;
        },
        setDepth(d) {
            obj.depth = d;
            return obj;
        },
        setAlpha(a) {
            obj.alpha = a;
            return obj;
        },
        setVisible(v) {
            obj.visible = v;
            return obj;
        },
        setActive(v) {
            obj.active = v;
            return obj;
        },
        setFrame(name) {
            obj.setFrameCalls += 1;
            obj.frame = { name, ...frameDims(obj.texture.key, name) };
            if (obj.kind === 'image') {
                obj.width = obj.frame.realWidth;
                obj.height = obj.frame.realHeight;
            }
            return obj;
        },
        setTexture(key, frame) {
            obj.texture = { key };
            obj.frame = { name: frame ?? '__BASE', ...frameDims(key, frame) };
            if (obj.kind === 'image') {
                obj.width = obj.frame.realWidth;
                obj.height = obj.frame.realHeight;
            }
            return obj;
        },
        setName(n) {
            obj.name = n;
            return obj;
        },
        setData(k, v) {
            obj.data[k] = v;
            return obj;
        },
        setFillStyle(c, a = 1) {
            obj.fillColor = c;
            obj.fillAlpha = a;
            return obj;
        },
        destroy() {
            obj.destroyed = true;
            obj.visible = false;
            obj.active = false;
        }
    };
    return obj;
}

interface FakeGradient {
    stops: Array<{ offset: number; color: string }>;
    addColorStop(offset: number, color: string): void;
}

function makeFakeCtx() {
    const strokes: string[] = [];
    const fills: Array<string | FakeGradient> = [];
    const points: Array<[number, number]> = [];
    const gradientStops: Array<{ offset: number; color: string }> = [];
    let strokeStyle = '';
    let fillStyle: string | FakeGradient = '';
    const ctx = {
        lineCap: 'butt',
        lineJoin: 'miter',
        lineWidth: 1,
        get strokeStyle() {
            return strokeStyle;
        },
        set strokeStyle(v: string) {
            strokeStyle = v;
        },
        get fillStyle() {
            return fillStyle;
        },
        set fillStyle(v: string | FakeGradient) {
            fillStyle = v;
        },
        beginPath() {},
        moveTo(x: number, y: number) {
            points.push([x, y]);
        },
        lineTo(x: number, y: number) {
            points.push([x, y]);
        },
        closePath() {},
        stroke() {
            strokes.push(strokeStyle);
        },
        fill() {
            fills.push(fillStyle);
        },
        fillRect() {
            fills.push(fillStyle);
        },
        drawImage() {},
        createLinearGradient() {
            return { addColorStop() {} };
        },
        putImageData() {},
        createRadialGradient() {
            const g: FakeGradient = {
                stops: [],
                addColorStop(offset, color) {
                    g.stops.push({ offset, color });
                    gradientStops.push({ offset, color });
                }
            };
            return g;
        }
    };
    return { ctx, strokes, fills, points, gradientStops };
}

function makeOverlayScene() {
    const all: FakeObj[] = [];
    const images: FakeObj[] = [];
    const rects: FakeObj[] = [];
    const canvases: Array<{ key: string; w: number; h: number }> = [];
    const keys = new Set<string>(['guns', 'level1']);
    const fakeCtx = makeFakeCtx();
    const scene = {
        textures: {
            exists: (key: string) => keys.has(key),
            getFrame(tex: string, frame?: string) {
                const dims = frameDims(tex, frame);
                return { cutX: 0, cutY: 0, cutWidth: dims.realWidth, cutHeight: dims.realHeight };
            },
            get(tex: string) {
                if (!keys.has(tex)) return undefined;
                return { getSourceImage: () => ({}) };
            },
            createCanvas(key: string, w: number, h: number) {
                keys.add(key);
                canvases.push({ key, w, h });
                return {
                    context: fakeCtx.ctx as unknown as CanvasRenderingContext2D,
                    refresh() {}
                };
            }
        },
        add: {
            image(x: number, y: number, tex: string, frame?: string) {
                const o = makeFakeObj('image', x, y, tex, frame);
                images.push(o);
                all.push(o);
                return o;
            },
            rectangle(x: number, y: number, w: number, h: number, color = 0, alpha = 1) {
                const o = makeFakeObj('rect', x, y, '', undefined, w, h);
                o.width = w;
                o.height = h;
                o.fillColor = color;
                o.fillAlpha = alpha;
                o.frame = { name: '__BASE', realWidth: w, realHeight: h };
                rects.push(o);
                all.push(o);
                return o;
            }
        }
    };
    return { scene: scene as unknown as Phaser.Scene, all, images, rects, canvases };
}

const FULL_VIEW = { x: 0, y: 0, width: 20_000, height: 20_000 };

test('WeaponBenchOverlay: idle — только свечение синих; зарядка — лоток/полоска/дуги; готов — улучшенный лоток без полоски', () => {
    const { scene, images, rects } = makeOverlayScene();
    const overlay = new overlayMod.WeaponBenchOverlay(scene);

    const bIdle = benchObj(1000, 1000);
    const bCharge = benchObj(2000, 1000, { weaponId: 'rifle', upgraded: false, readyAtMs: 5000 });
    const bReady = benchObj(3000, 1000, { weaponId: 'assaultRifle', upgraded: true });
    const box: ObjectState = { id: 'box-1', type: 'box', x: 1500, y: 1000, vx: 0, vy: 0, rotation: 0 };

    const serverNowMs = 1500; // 1 - (5000 - 1500)/7000 = 0.5
    overlay.update([bIdle, bCharge, bReady, box], serverNowMs, 100, FULL_VIEW);
    assert.equal(overlay.trackedBenches, 3, '3 бенча отслеживаются, box игнорируется');

    const layersOf = (b: ObjectState): FakeObj[] => [
        ...images.filter((o) => o.data.benchId === b.id && !o.destroyed),
        ...rects.filter((o) => o.data.benchId === b.id && !o.destroyed)
    ];

    // idle: glow visible, item/progress/halo/arcs hidden, glow geometry 1:1 (192×120, origin 0.5, depth).
    const idleLayers = layersOf(bIdle);
    const idleGlow = idleLayers.find((o) => o.name === 'benchBlueGlow');
    assert.ok(idleGlow !== undefined, 'у idle бенча есть слой benchBlueGlow');
    assert.equal(idleGlow.visible, true);
    assert.equal(idleGlow.x, bIdle.x);
    assert.equal(idleGlow.y, bIdle.y);
    assert.equal(idleGlow.originX, 0.5);
    assert.equal(idleGlow.originY, 0.5);
    assert.ok(Math.abs(idleGlow.displayWidth - WEAPON_BENCH_WIDTH) < 1e-6);
    assert.ok(Math.abs(idleGlow.displayHeight - WEAPON_BENCH_HEIGHT) < 1e-6);
    assert.ok(
        idleGlow.depth > DEPTHS.objectShadowTop && idleGlow.depth < DEPTHS.crateItem,
        `глубина benchGlow ${idleGlow.depth} выше корпуса/тени и ниже лотка`
    );
    assert.ok(
        idleLayers.filter((o) => o !== idleGlow).every((o) => !o.visible),
        'в idle все служебные слои (кроме свечения синих) скрыты'
    );

    // charging: tray shows the base weapon from the side (guns/rifle frame, width 120 px, aspect ratio 223/512), progress ~0.5.
    const chargeLayers = layersOf(bCharge);
    const chargeGlow = chargeLayers.find((o) => o.name === 'benchBlueGlow');
    const item = chargeLayers.find((o) => o.name === 'benchTrayItem');
    assert.ok(item !== undefined);
    assert.equal(item.visible, true);
    assert.equal(item.frame.name, 'rifle');
    assert.equal(item.texture.key, 'guns');
    assert.equal(item.rotation, 0);
    assert.equal(item.x, bCharge.x);
    assert.equal(item.y, bCharge.y);
    assert.ok(Math.abs(item.displayWidth - 120) < 1e-6, `ширина на лотке 120, получено ${item.displayWidth}`);
    assert.ok(
        Math.abs(item.displayHeight / item.displayWidth - 223 / 512) < 1e-9,
        `боковая пропорция rifle 223/512 без искажения, получено ${item.displayHeight}/${item.displayWidth}`
    );
    assert.ok(
        item.displayHeight > 45,
        'боковой ствол заметно выше плоского верхнего силуэта 144×40 (у того было ~33 px высотой при ширине 120)'
    );
    assert.equal(item.depth, DEPTHS.crateItem, 'лоток на DEPTHS.crateItem');

    const fill = chargeLayers.find((o) => o.name === 'benchProgressFill');
    const bg = chargeLayers.find((o) => o.name === 'benchProgressBg');
    assert.ok(fill !== undefined && bg !== undefined);
    assert.equal(fill.visible, true);
    assert.equal(bg.visible, true);
    assert.equal(fill.fillColor, 0x5ee8ff);
    assert.equal(bg.fillColor, 0x0b0e12);
    assert.equal(fill.y, bCharge.y - WEAPON_BENCH_HEIGHT / 2 - 12);
    assert.ok(
        Math.abs(fill.displayWidth - 60) < 1e-6,
        `при ratio=0.5 ширина заливки 60, получено ${fill.displayWidth}`
    );

    // Sweep the 620 ms charging period in 1 ms steps: at most 2 arcs are visible simultaneously, with arcs in every discharge window.
    let maxVisibleChargeArcs = 0;
    let sawChargingArc = false;
    for (let t = 0; t < 620; t++) {
        overlay.update([bCharge], serverNowMs, 1000 + t, FULL_VIEW);
        const visArcs = images.filter(
            (o) => !o.destroyed && o.data.benchId === bCharge.id && o.name === 'benchArc' && o.visible
        );
        maxVisibleChargeArcs = Math.max(maxVisibleChargeArcs, visArcs.length);
        if (visArcs.length > 0) sawChargingArc = true;
        for (const a of visArcs) {
            assert.equal(a.alpha, 0.88);
            assert.ok(Math.abs(a.displayWidth - 115) < 1e-6);
            assert.ok(
                Math.abs(Math.abs(a.x - bCharge.x) - WEAPON_BENCH_WIDTH * 0.28) < 1e-6,
                'дуги расположены у левой/правой катушек (±0.28 ширины)'
            );
        }
        if (chargeGlow) {
            assert.ok(chargeGlow.alpha >= 0.65 - 1e-9 && chargeGlow.alpha <= 1 + 1e-9);
        }
        assert.equal(chargeGlow?.setFrameCalls, 0, 'свечение синих не меняет кадр в update');
    }
    assert.ok(maxVisibleChargeArcs <= 2, `одновременно дуг в зарядке ${maxVisibleChargeArcs} <= 2`);
    assert.equal(sawChargingArc, true, 'в зарядке электрические дуги реально видны');
    assert.ok(chargeGlow !== undefined);

    // Ready: upgraded side-view gun-up-smg texture on the tray, bar hidden, ≤ 1 arc in a 110 ms window per 1300 ms, halo 0.18..0.22.
    overlay.update([bReady], serverNowMs, 2000, FULL_VIEW);
    const readyLayers = layersOf(bReady);
    const readyItem = readyLayers.find((o) => o.name === 'benchTrayItem');
    assert.equal(readyItem?.visible, true);
    assert.equal(readyItem?.texture.key, 'gun-up-smg');
    assert.ok(readyItem && readyItem.displayHeight > 60, 'улучшенный ПП с видом сбоку (с магазином и прикладом)');
    assert.ok(
        readyItem && Math.abs(readyItem.scaleX - readyItem.scaleY) < 1e-12,
        'равномерный масштаб улучшенного ствола без искажения пропорций'
    );
    assert.equal(readyLayers.find((o) => o.name === 'benchProgressFill')?.visible, false);
    assert.equal(readyLayers.find((o) => o.name === 'benchProgressBg')?.visible, false);

    let arcVisibleMs = 0;
    let maxReadyArcs = 0;
    for (let t = 0; t < 1300; t++) {
        overlay.update([bReady], serverNowMs, 10_000 + t, FULL_VIEW);
        const visArcs = images.filter(
            (o) => !o.destroyed && o.data.benchId === bReady.id && o.name === 'benchArc' && o.visible
        );
        maxReadyArcs = Math.max(maxReadyArcs, visArcs.length);
        if (visArcs.length > 0) arcVisibleMs += 1;
        const halo = images.find((o) => o.data.benchId === bReady.id && o.name === 'benchHalo');
        assert.ok(
            halo && halo.alpha >= 0.18 - 1e-9 && halo.alpha <= 0.22 + 1e-9,
            `тихий ореол ready alpha=${halo?.alpha}`
        );
    }
    assert.equal(maxReadyArcs, 1, 'в готовом состоянии одновременно не больше 1 дуги');
    assert.equal(arcVisibleMs, 110, `в готовом состоянии дуга горит ровно 110 мс из 1300, получено ${arcVisibleMs}`);

    // Changing weapon type or base ↔ upgraded on an active bench switches the side-view texture/frame via setTexture.
    const bCharge2: ObjectState = { ...bCharge, upgrade: { weaponId: 'shotgun', upgraded: false, readyAtMs: 8000 } };
    overlay.update([bCharge2], serverNowMs, 30_000, FULL_VIEW);
    const liveItem = layersOf(bCharge2).find((o) => o.name === 'benchTrayItem');
    assert.equal(liveItem?.texture.key, 'guns');
    assert.equal(liveItem?.frame.name, 'shotgun');
    overlay.update([{ ...bCharge2, upgrade: { weaponId: 'shotgun', upgraded: true } }], serverNowMs, 30_050, FULL_VIEW);
    assert.equal(
        liveItem?.texture.key,
        'gun-up-shotgun',
        'тот же Image переключился на текстуру улучшенного дробовика'
    );
    assert.equal(liveItem?.originX, 0.5);
    assert.equal(liveItem?.originY, 0.5);
    overlay.update(
        [{ ...bCharge2, upgrade: { weaponId: 'rifle', upgraded: false, readyAtMs: 8000 } }],
        serverNowMs,
        30_100,
        FULL_VIEW
    );
    assert.equal(liveItem?.texture.key, 'guns');
    assert.equal(liveItem?.frame.name, 'rifle', 'тот же Image на лотке вернулся к базовому кадру guns/rifle');
    overlay.update([bCharge2], serverNowMs, 30_200, FULL_VIEW);

    // Outside the expanded worldView (+200 world units), extra layers are hidden.
    overlay.update([bCharge2], serverNowMs, 31_000, { x: 0, y: 0, width: 500, height: 500 });
    assert.ok(
        layersOf(bCharge2).every((o) => !o.visible),
        'вне камеры все доп. слои бенча скрыты'
    );

    // When no longer visible, all bench objects are destroyed and removed from the internal set; the box and other benches remain untouched.
    const bCharge2Layers = layersOf(bCharge2);
    overlay.update([bIdle], serverNowMs, 32_000, FULL_VIEW);
    assert.ok(
        bCharge2Layers.every((o) => o.destroyed),
        'все слои ушедшего бенча получили destroy()'
    );
    assert.equal(overlay.trackedBenches, 1, 'во внутреннем наборе остался только bIdle');

    // Idempotent destroy(): everything is destroyed, repeat calls are safe, and update creates nothing afterward.
    overlay.destroy();
    assert.equal(overlay.trackedBenches, 0);
    const totalObjects = images.length + rects.length;
    assert.ok(
        images.concat(rects).every((o) => o.destroyed),
        'все объекты оверлея уничтожены'
    );
    overlay.destroy();
    overlay.update([bCharge, bReady], serverNowMs, 33_000, FULL_VIEW);
    assert.equal(images.length + rects.length, totalObjects, 'после destroy() повторный update не создаёт новых слоёв');

    assert.equal(rects.length > 0, true);
});

interface BenchSceneMock {
    scene: {
        pushHud(): void;
        pushBenchPrompt(forceHidden?: boolean): void;
        lastActionKey: string;
    };
    actions: HudActionPayload[];
    setSelf(next: SelfState | null): void;
    predictorVisualCalls(): number;
}

async function makeBenchSceneMock(
    self: SelfState | null,
    objects: ObjectState[],
    visualPoint: { x: number; y: number }
): Promise<BenchSceneMock> {
    const mod = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');
    const emitter = new EventEmitter();
    const game = { events: emitter } as unknown as Phaser.Game;
    const actions: HudActionPayload[] = [];
    onHudAction(game, (p) => actions.push(p));
    let visualCalls = 0;
    const scene = Object.assign(Object.create(mod.GameScene.prototype), {
        game,
        network: {
            self,
            isReady: () => true,
            getVisibleObjects: () => objects,
            getEstimatedServerNowMs: () => 0
        },
        localHero: {
            predictor: {
                visual: () => {
                    visualCalls += 1;
                    return visualPoint;
                }
            }
        },
        lastActionKey: ''
    }) as unknown as BenchSceneMock['scene'];
    return {
        scene,
        actions,
        setSelf(next) {
            (scene as unknown as { network: { self: SelfState | null } }).network.self = next;
        },
        predictorVisualCalls: () => visualCalls
    };
}

function selfAt(x: number, y: number, isDead = false): SelfState {
    return {
        id: 'p1',
        x,
        y,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead,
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

test('GameScene.pushHud: повторный pushHud/onUiReady пересылает актуальную подсказку при неизменном ящике, дедуп и скрытие вне радиуса сохранены', async () => {
    const bench = benchObj(1000, 1000);
    const h = await makeBenchSceneMock(selfAt(1000 + WEAPON_BENCH_INTERACT_RANGE, 1000), [bench], {
        x: 1000,
        y: 1000
    });
    const promptPayload: HudActionPayload = { text: '[E / X] Улучшить', visible: true, progressRatio: null };

    h.scene.pushHud();
    assert.deepEqual(h.actions, [promptPayload]);
    assert.notEqual(h.scene.lastActionKey, '', 'после отправки ключ дедупликации выставлен');

    h.scene.pushBenchPrompt();
    assert.equal(h.actions.length, 1, 'покадровый pushBenchPrompt без изменений дедуплицируется');

    h.scene.pushHud();
    assert.deepEqual(
        h.actions,
        [promptPayload, promptPayload],
        'повторный pushHud (onUiReady) пересылает ту же подсказку'
    );

    h.setSelf(selfAt(1000 + WEAPON_BENCH_INTERACT_RANGE + 0.5, 1000));
    h.scene.pushBenchPrompt();
    assert.equal(h.actions.length, 3, 'выход из радиуса отправляет скрытие');
    assert.deepEqual(h.actions[2], { text: '', visible: false, progressRatio: null });

    h.scene.pushBenchPrompt();
    assert.equal(h.actions.length, 3, 'повторное скрытие вне радиуса дедуплицируется');

    h.setSelf(selfAt(1000 + WEAPON_BENCH_INTERACT_RANGE, 1000));
    h.scene.pushBenchPrompt();
    assert.equal(h.actions.length, 4, 'возврат в радиус снова показывает подсказку');
    assert.deepEqual(h.actions[3], promptPayload);
});

test('GameScene.pushBenchPrompt: позиция из серверного self, а не predictor.visual(), и скрытие при self === null или смерти', async () => {
    const bench = benchObj(1000, 1000);
    const h = await makeBenchSceneMock(null, [bench], { x: 1000, y: 1000 });
    const hidden: HudActionPayload = { text: '', visible: false, progressRatio: null };

    h.scene.pushHud();
    assert.deepEqual(h.actions.at(-1), hidden, 'isReady=true, но self === null → подсказки нет');

    // Server position inside the radius, smoothed visual() far away: prompt is visible and predictor.visual() is not called.
    h.setSelf(selfAt(1000 + WEAPON_BENCH_INTERACT_RANGE - 1, 1000));
    h.scene.pushHud();
    assert.deepEqual(h.actions.at(-1), {
        text: '[E / X] Улучшить',
        visible: true,
        progressRatio: null
    });
    assert.equal(h.predictorVisualCalls(), 0, 'позиция подсказки не берётся из predictor.visual()');

    // Opposite boundary: visual() is on the box, but server self is already outside, so the prompt is hidden.
    h.setSelf(selfAt(1000 + WEAPON_BENCH_INTERACT_RANGE + 1, 1000));
    h.scene.pushHud();
    assert.deepEqual(h.actions.at(-1), hidden);

    h.setSelf(selfAt(1000, 1000, true));
    h.scene.pushHud();
    assert.deepEqual(h.actions.at(-1), hidden, 'мёртвый self не видит подсказку');
});

test('Инвариант Canvas2D: в исходниках electricFx.ts и benchOverlay.ts нет вызовов setTint, глубины DEPTHS согласованы', async () => {
    assert.ok(DEPTHS.worldObject < DEPTHS.benchGlow && DEPTHS.benchGlow < DEPTHS.crateItem);
    assert.ok(DEPTHS.objectShadowTop < DEPTHS.benchGlow);
    assert.ok(DEPTHS.crateItem < DEPTHS.shell);
    assert.ok(DEPTHS.fxSmokeHigh < DEPTHS.crateProgress && DEPTHS.crateProgress < DEPTHS.muzzleFlash);
    assert.ok(DEPTHS.heroGlove < DEPTHS.weaponElectric && DEPTHS.weaponElectric < DEPTHS.laser);

    for (const rel of ['src/view/electricFx.ts', 'src/view/benchOverlay.ts']) {
        const path = fileURLToPath(new URL(`../../../${rel}`, import.meta.url));
        const source = fs.readFileSync(path, 'utf8');
        assert.equal(source.includes('setTint'), false, `${rel} не должен вызывать setTint`);
    }
});

test('computeBenchPrompt: idle с уже улучшенным в руках оружием → «Это оружие нельзя улучшить», зарядка/готовность и базовый слот прежние', () => {
    const base = {
        ready: true,
        isDead: false,
        bench: benchObj(1000, 1000),
        playerX: 1000,
        playerY: 1000,
        serverNowMs: 0
    };
    const withUp = (extra: Record<string, unknown>, over: Record<string, unknown> = {}) => ({
        ...base,
        ...extra,
        ...over
    });

    assert.deepEqual(
        computeBenchPrompt(withUp({ weaponId: 'rifle', upgradedWeaponIds: ['rifle'] })),
        { text: 'Это оружие нельзя улучшить', visible: true, progressRatio: null },
        'idle + текущий rifle уже улучшен → надпись без клавиши E/X и без полосы'
    );
    assert.deepEqual(
        computeBenchPrompt(withUp({ weaponId: 'shotgun', upgradedWeaponIds: ['rifle'] })),
        { text: '[E / X] Улучшить', visible: true, progressRatio: null },
        'улучшен другой слот (rifle), а в руках базовый shotgun → можно улучшать текущий'
    );
    assert.deepEqual(computeBenchPrompt(withUp({ weaponId: 'rifle', upgradedWeaponIds: [] })), {
        text: '[E / X] Улучшить',
        visible: true,
        progressRatio: null
    });

    const charging = benchObj(1000, 1000, { weaponId: 'shotgun', upgraded: false, readyAtMs: 7000 });
    const ch = computeBenchPrompt(
        withUp({ weaponId: 'rifle', upgradedWeaponIds: ['rifle'] }, { bench: charging, serverNowMs: 3500 })
    );
    assert.equal(ch.text, 'Модификация…');
    assert.equal(ch.visible, true);
    assert.equal(ch.progressRatio, 0.5, 'зарядка с улучшенным в руках оружием не перекрывается');

    const readyBench = benchObj(1000, 1000, { weaponId: 'shotgun', upgraded: true });
    assert.deepEqual(
        computeBenchPrompt(withUp({ weaponId: 'rifle', upgradedWeaponIds: ['rifle'] }, { bench: readyBench })),
        { text: '[E / X] Забрать', visible: true, progressRatio: null },
        'готовый станок показывает [E / X] Забрать независимо от улучшенного оружия в руках'
    );

    const hidden = { text: '', visible: false, progressRatio: null };
    assert.deepEqual(
        computeBenchPrompt(withUp({ weaponId: 'rifle', upgradedWeaponIds: ['rifle'] }, { ready: false })),
        hidden
    );
    assert.deepEqual(
        computeBenchPrompt(withUp({ weaponId: 'rifle', upgradedWeaponIds: ['rifle'] }, { isDead: true })),
        hidden
    );
    assert.deepEqual(
        computeBenchPrompt(
            withUp(
                { weaponId: 'rifle', upgradedWeaponIds: ['rifle'] },
                { playerX: 1000 + WEAPON_BENCH_INTERACT_RANGE + 1 }
            )
        ),
        hidden
    );
});

test('GameScene → UIScene: смена «Модификация…»/база/улучшен у idle ящика без залипания lastActionKey, полоса скрывается', async () => {
    const { UIScene } = await loadSrcModule<typeof import('../../../src/scenes/UIScene.ts')>('src/scenes/UIScene.ts');
    const { GameScene } =
        await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');
    const uiH = makeUiStubScene(UIScene);
    uiH.ui.create();

    let benchState: ObjectState = benchObj(1000, 1000);
    let serverNowMs = 0;
    const baseSelf = {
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
        weaponId: 'rifle' as const,
        ammo: 5,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2
    };
    const network = {
        self: { ...baseSelf, upgradedWeaponIds: [] } as SelfState,
        isReady: () => true,
        getVisibleObjects: () => [benchState],
        getEstimatedServerNowMs: () => serverNowMs
    };
    const gs = Object.assign(Object.create(GameScene.prototype), {
        game: uiH.game,
        network,
        lastActionKey: '',
        localHero: { predictor: { visual: () => ({ x: 1000, y: 1000 }) } }
    });
    const pushPrompt = () => (gs as { pushBenchPrompt(): void }).pushBenchPrompt();

    const actionText = (): StubObj => (uiH.ui as unknown as { actionText: StubObj }).actionText;

    pushPrompt();
    assert.equal(actionText().text, '[E / X] Улучшить');
    assert.equal(actionText().visible, true);
    assert.equal(uiH.bars().bg.visible, false);

    benchState = benchObj(1000, 1000, { weaponId: 'shotgun', upgraded: false, readyAtMs: 7000 });
    serverNowMs = 3500;
    pushPrompt();
    assert.equal(actionText().text, 'Модификация…');
    assert.equal(uiH.bars().bg.visible, true, 'при зарядке полоса прогресса видима');
    assert.equal(uiH.bars().fill.visible, true);

    benchState = benchObj(1000, 1000);
    serverNowMs = 0;
    network.self = { ...baseSelf, weaponId: 'rifle', ammo: 8, upgradedWeaponIds: ['rifle'] };
    pushPrompt();
    assert.equal(actionText().text, 'Это оружие нельзя улучшить', 'точный текст владельца у idle станка');
    assert.equal(actionText().visible, true);
    assert.equal(uiH.bars().bg.visible, false, 'подложка полосы прогресса скрыта');
    assert.equal(uiH.bars().fill.visible, false, 'заливка полосы прогресса скрыта');

    network.self = { ...baseSelf, weaponId: 'shotgun', ammo: 1, upgradedWeaponIds: ['rifle'] };
    pushPrompt();
    assert.equal(
        actionText().text,
        '[E / X] Улучшить',
        'переключение на базовый shotgun сразу меняет подсказку без сброса ключа снаружи'
    );

    network.self = { ...baseSelf, weaponId: 'rifle', ammo: 8, upgradedWeaponIds: ['rifle'] };
    pushPrompt();
    assert.equal(
        actionText().text,
        'Это оружие нельзя улучшить',
        'обратное переключение на улучшенный rifle тоже обновляет HUD'
    );

    uiH.cleanup();
});
