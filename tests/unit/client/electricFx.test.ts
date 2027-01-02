import assert from 'node:assert/strict';
import test from 'node:test';

import type Phaser from 'phaser';

import { BOSS_ID } from '../../../shared/constants.ts';
import type { GameEvent, PlayerShotEvent } from '../../../shared/protocol.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const fx = await loadSrcModule<typeof import('../../../src/view/electricFx.ts')>('src/view/electricFx.ts');
const { DEPTHS } = await loadSrcModule<typeof import('../../../src/view/depths.ts')>('src/view/depths.ts');

test('окна электричества: ствол 850 мс без одновременных дуг и доля 0.18–0.22, зарядка ≤ 2 дуг, готов 110/1300 мс', () => {
    let activeWeapon = 0;
    let totalWeapon = 0;
    for (let t = 0; t < 850 * 5; t += 5) {
        const w = fx.weaponArcWindow(t);
        assert.equal(w.a && w.b, false, `обе дуги ствола одновременно активны при t=${t}`);
        assert.ok(Number.isInteger(w.windowIndex));
        if (w.a || w.b) activeWeapon += 1;
        totalWeapon += 1;
    }
    const duty = activeWeapon / totalWeapon;
    assert.ok(duty >= 0.18 && duty <= 0.22, `доля активности дуг ствола ${duty} вне 0.18–0.22`);

    assert.equal(fx.weaponArcWindow(0).a, true);
    assert.equal(fx.weaponArcWindow(84).a, true);
    assert.equal(fx.weaponArcWindow(85).a, false);
    assert.equal(fx.weaponArcWindow(420).b, true);
    assert.equal(fx.weaponArcWindow(499).b, true);
    assert.equal(fx.weaponArcWindow(500).b, false);
    assert.equal(fx.weaponArcWindow(0).windowIndex, fx.weaponArcWindow(849).windowIndex);
    assert.notEqual(fx.weaponArcWindow(0).windowIndex, fx.weaponArcWindow(850).windowIndex);

    // Charging: sweep the full 620 ms period in 1 ms steps; ≤ 2 simultaneous arcs, discharges at 0/210/420 lasting 85 ms.
    let maxSimul = 0;
    let activeChargingMs = 0;
    for (let t = 0; t < 620; t++) {
        const w = fx.benchChargingWindow(t);
        const count = (w.arcA ? 1 : 0) + (w.arcB ? 1 : 0);
        maxSimul = Math.max(maxSimul, count);
        if (count > 0) activeChargingMs += 1;
    }
    assert.ok(maxSimul <= 2, `одновременно активных дуг зарядки ${maxSimul} > 2`);
    assert.equal(activeChargingMs, 3 * 85, 'в периоде 620 мс три разряда по 85 мс суммарно 255 мс');
    for (const start of [0, 210, 420]) {
        assert.equal(
            fx.benchChargingWindow(start).arcA || fx.benchChargingWindow(start).arcB,
            true,
            `старт разряда ${start}`
        );
        assert.equal(fx.benchChargingWindow(start + 84).arcA || fx.benchChargingWindow(start + 84).arcB, true);
        assert.equal(fx.benchChargingWindow(start + 85).arcA || fx.benchChargingWindow(start + 85).arcB, false);
        assert.equal(
            fx.benchChargingWindow(start).windowIndex,
            fx.benchChargingWindow(start + 84).windowIndex,
            'номер окна стабилен внутри разряда (нет дрожания поворота 60 Гц)'
        );
    }

    // Ready box: exactly 110 ms out of 1300 ms.
    let readyActive = 0;
    for (let t = 0; t < 1300; t++) {
        if (fx.benchReadyWindow(t).arc) readyActive += 1;
    }
    assert.equal(readyActive, 110);
    assert.equal(fx.benchReadyWindow(0).arc, true);
    assert.equal(fx.benchReadyWindow(109).arc, true);
    assert.equal(fx.benchReadyWindow(110).arc, false);

    assert.equal(fx.upgradedShotArcSize('rifle'), 76);
    assert.equal(fx.upgradedShotArcSize('assaultRifle'), 52);
    assert.equal(fx.upgradedShotArcSize('shotgun'), 60);
});

interface FakeGradient {
    stops: Array<{ offset: number; color: string }>;
    addColorStop(offset: number, color: string): void;
}

function makeTextureFake(returnNull = false) {
    const keys = new Set<string>();
    const createCalls: Array<{ key: string; w: number; h: number }> = [];
    const contexts: Array<Record<string, unknown>> = [];
    const refreshCounts = new Map<string, number>();

    const textures = {
        exists: (key: string) => keys.has(key),
        createCanvas: (key: string, w: number, h: number) => {
            createCalls.push({ key, w, h });
            keys.add(key);
            if (returnNull) return null;
            const strokes: string[] = [];
            const lineWidths: number[] = [];
            const points: Array<[number, number]> = [];
            const gradients: Array<{ args: number[]; stops: Array<{ offset: number; color: string }> }> = [];
            let strokeStyle = '';
            let lineWidth = 1;
            let beginCount = 0;
            let strokeCount = 0;
            const ctx = {
                lineCap: '',
                lineJoin: '',
                get strokeStyle() {
                    return strokeStyle;
                },
                set strokeStyle(v: string) {
                    strokeStyle = v;
                },
                get lineWidth() {
                    return lineWidth;
                },
                set lineWidth(v: number) {
                    lineWidth = v;
                },
                fillStyle: '' as string | FakeGradient,
                beginPath() {
                    beginCount += 1;
                },
                moveTo(x: number, y: number) {
                    points.push([x, y]);
                },
                lineTo(x: number, y: number) {
                    points.push([x, y]);
                },
                closePath() {},
                stroke() {
                    strokeCount += 1;
                    strokes.push(strokeStyle);
                    lineWidths.push(lineWidth);
                },
                fillRect() {},
                createRadialGradient(...args: number[]) {
                    const g: FakeGradient = {
                        stops: [],
                        addColorStop(offset, color) {
                            g.stops.push({ offset, color });
                        }
                    };
                    gradients.push({ args, stops: g.stops });
                    return g;
                }
            };
            const entry = {
                key,
                strokes,
                lineWidths,
                points,
                gradients,
                ctx: ctx as unknown as CanvasRenderingContext2D,
                get beginCount() {
                    return beginCount;
                },
                get strokeCount() {
                    return strokeCount;
                }
            };
            contexts.push(entry as unknown as Record<string, unknown>);
            refreshCounts.set(key, 0);
            return {
                context: entry.ctx,
                refresh() {
                    refreshCounts.set(key, (refreshCounts.get(key) ?? 0) + 1);
                }
            };
        }
    };
    return { textures, createCalls, contexts, refreshCounts };
}

test('ensureElectricTextures: ровно 3 запечённые текстуры нужных размеров, палитра и контуры, refresh 1 раз, exists кэширует', () => {
    const { textures, createCalls, contexts, refreshCounts } = makeTextureFake();
    fx.ensureElectricTextures(textures);

    assert.deepEqual(createCalls, [
        { key: 'fx-arc-a', w: 256, h: 256 },
        { key: 'fx-arc-b', w: 256, h: 256 },
        { key: 'fx-cyan-glow', w: 128, h: 128 }
    ]);
    for (const key of ['fx-arc-a', 'fx-arc-b', 'fx-cyan-glow']) {
        assert.equal(refreshCounts.get(key), 1, `refresh() вызван ровно 1 раз для ${key}`);
    }

    for (const idx of [0, 1]) {
        const entry = contexts[idx] as unknown as {
            strokes: string[];
            lineWidths: number[];
            points: Array<[number, number]>;
            ctx: { lineCap: string; lineJoin: string };
            strokeCount: number;
        };
        assert.equal(entry.strokeCount, 3, `три прохода stroke для ${createCalls[idx]?.key}`);
        assert.deepEqual(entry.strokes, [
            'rgba(28, 130, 255, 0.42)',
            'rgba(80, 215, 255, 0.92)',
            'rgba(245, 253, 255, 1)'
        ]);
        assert.deepEqual(entry.lineWidths, [18, 7, 2.6]);
        assert.equal(entry.ctx.lineCap, 'round');
        assert.equal(entry.ctx.lineJoin, 'round');
        assert.ok(entry.points.length >= 12, 'молния зигзагообразная с ветвями (достаточно вершин)');
        for (const [x, y] of entry.points) {
            assert.ok(
                x >= 128 - 0.82 * 128 - 1e-9 &&
                    x <= 128 + 0.82 * 128 + 1e-9 &&
                    y >= 128 - 0.82 * 128 - 1e-9 &&
                    y <= 128 + 0.82 * 128 + 1e-9,
                `вершина (${x}, ${y}) внутри ±0.82 половины холста (не обрезается при повороте)`
            );
        }
    }
    const aPts = (contexts[0] as unknown as { points: Array<[number, number]> }).points;
    const bPts = (contexts[1] as unknown as { points: Array<[number, number]> }).points;
    assert.notDeepEqual(aPts, bPts, 'fx-arc-a и fx-arc-b — две разные молнии');

    const glow = contexts[2] as unknown as {
        gradients: Array<{ args: number[]; stops: Array<{ offset: number; color: string }> }>;
    };
    assert.equal(glow.gradients.length, 1);
    assert.deepEqual(glow.gradients[0]?.args, [64, 64, 4, 64, 64, 62]);
    assert.deepEqual(glow.gradients[0]?.stops, [
        { offset: 0, color: 'rgba(110,235,255,0.6)' },
        { offset: 0.5, color: 'rgba(40,165,255,0.28)' },
        { offset: 1, color: 'rgba(20,90,255,0)' }
    ]);

    // A repeated call with exists === true does not call createCanvas.
    fx.ensureElectricTextures(textures);
    assert.equal(createCalls.length, 3);

    // A null return from createCanvas does not crash or call refresh.
    const nullTm = makeTextureFake(true);
    assert.doesNotThrow(() => fx.ensureElectricTextures(nullTm.textures));
});

class FakeImg {
    texture: { key: string };
    frame: { name: string; realWidth: number; realHeight: number };
    x = 0;
    y = 0;
    rotation = 0;
    originX = 0.5;
    originY = 0.5;
    scaleX = 1;
    scaleY = 1;
    alpha = 1;
    visible = true;
    active = true;
    depth = 0;
    name = '';
    blendMode = 'NORMAL';
    destroyed = false;

    constructor(tex: string) {
        const size = tex === 'fx-cyan-glow' ? 128 : 256;
        this.texture = { key: tex };
        this.frame = { name: '__BASE', realWidth: size, realHeight: size };
    }

    get displayWidth(): number {
        return Math.abs(this.scaleX * this.frame.realWidth);
    }
    get displayHeight(): number {
        return Math.abs(this.scaleY * this.frame.realHeight);
    }
    setOrigin(x: number, y = x): this {
        this.originX = x;
        this.originY = y;
        return this;
    }
    setPosition(x: number, y: number): this {
        this.x = x;
        this.y = y;
        return this;
    }
    setRotation(r: number): this {
        this.rotation = r;
        return this;
    }
    setDisplaySize(w: number, h: number): this {
        this.scaleX = w / this.frame.realWidth;
        this.scaleY = h / this.frame.realHeight;
        return this;
    }
    setBlendMode(m: string): this {
        this.blendMode = m;
        return this;
    }
    setDepth(d: number): this {
        this.depth = d;
        return this;
    }
    setAlpha(a: number): this {
        this.alpha = a;
        return this;
    }
    setVisible(v: boolean): this {
        this.visible = v;
        return this;
    }
    setActive(v: boolean): this {
        this.active = v;
        return this;
    }
    setTexture(key: string): this {
        this.texture = { key };
        return this;
    }
    setName(n: string): this {
        this.name = n;
        return this;
    }
    destroy(): void {
        this.destroyed = true;
        this.visible = false;
    }
}

function makeManagerScene() {
    const images: FakeImg[] = [];
    const keys = new Set<string>();
    const fakeCtx = {
        lineCap: '',
        lineJoin: '',
        strokeStyle: '',
        lineWidth: 1,
        fillStyle: '',
        beginPath() {},
        moveTo() {},
        lineTo() {},
        closePath() {},
        stroke() {},
        fillRect() {},
        createRadialGradient: () => ({ addColorStop() {} })
    };
    const scene = {
        textures: {
            exists: (k: string) => keys.has(k),
            createCanvas: (k: string) => {
                keys.add(k);
                return { context: fakeCtx as unknown as CanvasRenderingContext2D, refresh() {} };
            }
        },
        add: {
            image(x: number, y: number, tex: string) {
                const img = new FakeImg(tex);
                img.x = x;
                img.y = y;
                images.push(img);
                return img;
            }
        }
    };
    return { scene: scene as unknown as Phaser.Scene, images };
}

const VIEW = { x: 0, y: 0, width: 10_000, height: 10_000 };

function auraTestCenter(t: { x: number; y: number; angle: number }): { x: number; y: number } {
    return {
        x: t.x + Math.cos(t.angle) * 95 - Math.sin(t.angle) * 36,
        y: t.y + Math.sin(t.angle) * 95 + Math.cos(t.angle) * 36
    };
}

function shot(id: string, x: number, y: number, overrides: Partial<PlayerShotEvent> = {}): PlayerShotEvent {
    return {
        type: 'playerShot',
        playerId: id,
        weaponId: 'rifle',
        x,
        y,
        angle: 0,
        upgraded: true,
        ...overrides
    };
}

test('ElectricFxManager: ринг 16 Image фильтрует upgraded/BOSS_ID/дистанцию, лимит 4 за вызов, затухание 100 мс', () => {
    const { scene, images } = makeManagerScene();
    const mgr = new fx.ElectricFxManager(scene);
    assert.equal(images.length, 16, 'сразу создан ринг ровно из 16 Image');
    assert.ok(
        images.every((i) => !i.visible && !i.active),
        'слоты ринга изначально скрыты'
    );

    const events: GameEvent[] = [
        shot('e1', 100, 100, { upgraded: false }),
        shot('e2', 100, 100, { upgraded: undefined }),
        shot(BOSS_ID, 100, 100, { upgraded: true }), // boss shots never produce player electric effects
        shot('far', 5000, 100, { upgraded: true }), // remote player farther than 2200 px
        shot('self-far', 6000, 6000, { upgraded: true, playerId: 'self' }) // self always included
    ];
    mgr.handleShotEvents(events, 1000, { x: 0, y: 0 }, 'self');
    let active = images.filter((i) => i.visible && i.active);
    assert.equal(active.length, 1, 'сработал только свой выстрел; обычный, босс и дальний чужой отфильтрованы');
    assert.equal(active[0]?.name, 'upgradedShotArc');
    assert.equal(active[0]?.blendMode, 'ADD');
    assert.equal(active[0]?.alpha, 0.85);

    // Offset 18 px forward along e.angle, rotation e.angle, dimensions by weapon type.
    mgr.handleShotEvents(
        [
            shot('a', 1000, 2000, { weaponId: 'rifle', angle: Math.PI / 2 }),
            shot('b', 1000, 2000, { weaponId: 'assaultRifle', angle: 0 }),
            shot('c', 1000, 2000, { weaponId: 'shotgun', angle: Math.PI })
        ],
        1100,
        { x: 1000, y: 2000 },
        'self'
    );
    active = images.filter((i) => i.visible && i.active);
    const rSlot = active.find((i) => Math.abs(i.x - 1000) < 1e-6 && Math.abs(i.y - 2018) < 1e-6);
    assert.ok(rSlot !== undefined, 'слот сдвинут на 18 px вперёд по angle от дула');
    assert.ok(Math.abs(rSlot.rotation - Math.PI / 2) < 1e-9);
    assert.equal(rSlot.displayWidth, 76);
    const arSlot = active.find((i) => Math.abs(i.x - 1018) < 1e-6 && Math.abs(i.y - 2000) < 1e-6);
    assert.equal(arSlot?.displayWidth, 52);
    const sgSlot = active.find((i) => Math.abs(i.x - 982) < 1e-6 && Math.abs(i.y - 2000) < 1e-6);
    assert.equal(sgSlot?.displayWidth, 60);

    // Limit of 4 spawns per call: only 4 of 10 new shots appear.
    const before = images.filter((i) => i.visible && i.active).length;
    const many = Array.from({ length: 10 }, (_, k) => shot(`m${k}`, 1200 + k, 2000));
    mgr.handleShotEvents(many, 1200, { x: 1000, y: 2000 }, 'self');
    const after = images.filter((i) => i.visible && i.active).length;
    assert.equal(after - before, 4, `за вызов заспавнено ${after - before} вместо 4`);

    // Ring overflow allocates no new Images; old slots are replaced at the cursor.
    for (let k = 0; k < 5; k++) {
        mgr.handleShotEvents(many, 1300 + k * 10, { x: 1000, y: 2000 }, 'self');
    }
    assert.equal(images.length, 16, 'общее число Image ринга всегда 16 без аллокаций');

    // Linear alpha fade toward end of life (ttl ≈ 100 ms), then setVisible(false).setActive(false).
    mgr.handleShotEvents([shot('fade', 500, 500)], 2000, { x: 500, y: 500 }, 'self');
    const fadeSlot = images.find((i) => i.x === 518 && i.y === 500 && i.visible);
    assert.ok(fadeSlot !== undefined);
    mgr.update(2050, [], VIEW);
    assert.ok(Math.abs(fadeSlot.alpha - 0.425) < 0.02, `через половину ttl alpha ~0.425, получено ${fadeSlot.alpha}`);
    mgr.update(2105, [], VIEW);
    assert.equal(fadeSlot.visible, false);
    assert.equal(fadeSlot.active, false);

    mgr.destroy();
    assert.ok(
        images.every((i) => i.destroyed),
        'destroy() уничтожает все Image ринга'
    );
    mgr.destroy();
});

test('ElectricFxManager: ауры улучшенного ствола — ≤ 3 Image на цель, ≤ 1 дуги, позиция (95,36), ореол, куллинг и чистка Map', () => {
    const { scene, images } = makeManagerScene();
    const mgr = new fx.ElectricFxManager(scene);

    const targets = [
        { id: 'p1', x: 1000, y: 1000, angle: 0.3 },
        { id: 'p2', x: 1200, y: 1000, angle: -0.7 }
    ];
    mgr.update(1000, targets, VIEW);
    assert.equal(mgr.auraCount, 2);
    assert.equal(images.length, 16 + 6, 'на каждую ауру ровно 3 Image (1 ореол + 2 дуги), созданные один раз');

    const groupOf = (t: { x: number; y: number; angle: number }): FakeImg[] => {
        const c = auraTestCenter(t);
        return images.filter((i) => Math.hypot(i.x - c.x, i.y - c.y) < 1e-9);
    };

    const glowAlphas: number[] = [];
    for (let t = 0; t < 850; t += 5) {
        const nowMs = 5000 + t;
        mgr.update(nowMs, targets, VIEW);
        assert.equal(images.length, 16 + 6, 'повторные update не создают новых Image для тех же целей');
        for (const target of targets) {
            const group = groupOf(target);
            assert.equal(group.length, 3, `на цель ${target.id} ровно 3 Image ауры`);
            const glow = group.find((i) => i.name === 'weaponElectricGlow');
            const arcs = group.filter((i) => i.name === 'weaponElectricArc');
            assert.ok(glow !== undefined && glow.visible, 'ореол виден и центрирован на позиции цевья');
            assert.equal(glow.blendMode, 'ADD');
            assert.equal(glow.depth, DEPTHS.weaponElectric);
            assert.ok(Math.abs(glow.displayWidth - 100) < 1e-6 && Math.abs(glow.displayHeight - 100) < 1e-6);
            glowAlphas.push(glow.alpha);
            assert.equal(arcs.length, 2);
            const visArcs = arcs.filter((a) => a.visible);
            assert.ok(visArcs.length <= 1, `одновременно видно ${visArcs.length} дуг ауры у цели`);
            for (const a of visArcs) {
                assert.equal(a.blendMode, 'ADD');
                assert.equal(a.alpha, 0.8);
                assert.ok(Math.abs(a.displayWidth - 68) < 1e-6 && Math.abs(a.displayHeight - 68) < 1e-6);
                assert.ok(Math.abs(a.rotation - target.angle) <= 1.5, 'поворот дуги близок к углу прицела');
            }
        }
    }
    assert.ok(DEPTHS.weaponElectric > DEPTHS.heroGlove && DEPTHS.weaponElectric < DEPTHS.laser);
    assert.ok(glowAlphas.length > 0 && Math.min(...glowAlphas) >= 0.1 && Math.max(...glowAlphas) <= 0.29 + 1e-9);
    // Halo rises by +0.08 exactly at the arc window boundary (t=419 → t=420), up to 0.28.
    const periodBase = Math.floor(20_000 / 850) * 850;
    mgr.update(periodBase + 419, targets, VIEW);
    const glowBefore = groupOf(targets[0]).find((i) => i.name === 'weaponElectricGlow')?.alpha ?? 0;
    mgr.update(periodBase + 420, targets, VIEW);
    const glowAfter = groupOf(targets[0]).find((i) => i.name === 'weaponElectricGlow')?.alpha ?? 0;
    assert.ok(
        glowAfter - glowBefore > 0.075 && glowAfter - glowBefore < 0.085,
        `подъём ореола ${glowBefore} → ${glowAfter}`
    );

    // Culling: a target outside worldView + 150 has hidden aura layers.
    const farTarget = { id: 'far', x: 50_000, y: 50_000, angle: 0 };
    mgr.update(6000, [...targets, farTarget], VIEW);
    assert.equal(mgr.auraCount, 3);
    assert.ok(
        groupOf(farTarget).every((i) => !i.visible),
        'цель вне камеры получает скрытые слои ауры'
    );

    // Departed targets (p2 and far) destroy their 3 Images and leave the Map; p1 remains alive.
    mgr.update(6100, [targets[0]], VIEW);
    assert.equal(mgr.auraCount, 1);
    assert.equal(images.filter((i) => i.destroyed).length, 6, 'две исчезнувшие цели уничтожили ровно свои 6 Image');
    assert.ok(
        groupOf(targets[0]).every((i) => !i.destroyed),
        'оставшаяся цель не потеряла свои Image'
    );

    mgr.destroy();
    assert.equal(mgr.auraCount, 0);
    assert.ok(
        images.every((i) => i.destroyed),
        'после destroy() все Image аур и ринга уничтожены'
    );
    mgr.destroy();
    mgr.update(7000, targets, VIEW);
    mgr.handleShotEvents([shot('p9', 100, 100)], 7000, { x: 0, y: 0 }, 'self');
    assert.ok(
        images.every((i) => i.destroyed && !i.visible),
        'после destroy() менеджер не оживает'
    );
});
