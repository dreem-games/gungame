import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';

import type Phaser from 'phaser';

import { emitHudAction } from '../../../src/core/events.ts';
import type { HudActionPayload } from '../../../src/core/events.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { UIScene } = await loadSrcModule<typeof import('../../../src/scenes/UIScene.ts')>('src/scenes/UIScene.ts');

interface StubObj {
    x: number;
    y: number;
    visible: boolean;
    scaleX: number;
    scaleY: number;
    text: string;
    frame: { realHeight: number; realWidth: number; name: string };
    setVisible(v: boolean): StubObj;
    setPosition(x: number, y: number): StubObj;
    setOrigin(): StubObj;
    setName(): StubObj;
    setScale(sx: number, sy?: number): StubObj;
    setText(t: string): StubObj;
    setColor(): StubObj;
    setFillStyle(): StubObj;
    setStrokeStyle(): StubObj;
    setFrame(f: string): StubObj;
    setAlpha(): StubObj;
}

function makeStub(x = 0, y = 0, text = ''): StubObj {
    const o: StubObj = {
        x,
        y,
        visible: true,
        scaleX: 1,
        scaleY: 1,
        text,
        frame: { realHeight: 40, realWidth: 40, name: 'rifle' },
        setVisible(v) {
            o.visible = v;
            return o;
        },
        setPosition(nx, ny) {
            o.x = nx;
            o.y = ny;
            return o;
        },
        setOrigin: () => o,
        setName: () => o,
        setScale(sx, sy) {
            o.scaleX = sx;
            o.scaleY = sy ?? sx;
            return o;
        },
        setText(t) {
            o.text = t;
            return o;
        },
        setColor: () => o,
        setFillStyle: () => o,
        setStrokeStyle: () => o,
        setFrame(f) {
            o.frame = { ...o.frame, name: f };
            return o;
        },
        setAlpha: () => o
    };
    return o;
}

interface ActionInternals {
    actionBarBg: StubObj;
    actionBarFill: StubObj;
    cleanup(): void;
}

function addStub(x = 0, y = 0, third?: unknown): StubObj {
    return makeStub(x, y, typeof third === 'string' ? third : '');
}

function makeUiHarness(width: number, height: number) {
    const gameEmitter = new EventEmitter();
    const scaleEmitter = Object.assign(new EventEmitter(), { width, height });
    const ui = new UIScene();
    ui.game = { events: gameEmitter } as unknown as Phaser.Game;
    ui.events = new EventEmitter() as unknown as Phaser.Events.EventEmitter;
    ui.scale = scaleEmitter as unknown as Phaser.Scale.ScaleManager;
    ui.add = {
        sprite: addStub,
        image: addStub,
        text: addStub,
        rectangle: addStub
    } as unknown as Phaser.GameObjects.GameObjectFactory;
    const actionText = (): StubObj => ui.actionText as unknown as StubObj;
    const bars = (): { bg: StubObj; fill: StubObj } => {
        const i = ui as unknown as ActionInternals;
        return { bg: i.actionBarBg, fill: i.actionBarFill };
    };
    const cleanup = (): void => (ui as unknown as ActionInternals).cleanup();
    return { ui, game: ui.game, scaleEmitter, actionText, bars, cleanup };
}

function assertActionLayoutInside(h: ReturnType<typeof makeUiHarness>, width: number, height: number): void {
    const t = h.actionText();
    const { bg, fill } = h.bars();
    assert.equal(t.y, height - 48, `actionText.y = height - 48 (${height - 48})`);
    assert.equal(t.x, width / 2, `actionText.x по центру нового width=${width}`);
    assert.equal(bg.x, width / 2, 'actionBarBg.x по центру');
    assert.equal(bg.y, height - 48 + 18, 'actionBarBg.y на месте под текстом');
    assert.equal(
        fill.x,
        bg.x - 110,
        'actionBarFill.x совпадает с левым краем подложки (ACTION_BAR_WIDTH=220, originX=0)'
    );
    assert.equal(fill.y, bg.y, 'actionBarFill.y совпадает с y подложки');
    for (const [name, o] of [
        ['actionText', t],
        ['actionBarBg', bg],
        ['actionBarFill', fill]
    ] as const) {
        assert.ok(
            o.x >= 0 && o.x <= width && o.y >= 0 && o.y <= height,
            `${name} внутри ${width}×${height}: (${o.x}, ${o.y})`
        );
    }
}

test('P1-2: UIScene action prompt переложен на resize 1920×1080 → 1280×720, прогресс и видимость сохранены', () => {
    const h = makeUiHarness(1920, 1080);
    h.ui.create();
    assert.equal(h.actionText().y, 1032, 'предусловие: до ресайза текст на y=1032');

    const prompt: HudActionPayload = { text: 'Модификация…', visible: true, progressRatio: 0.5 };
    emitHudAction(h.game, prompt);
    assert.equal(h.actionText().visible, true);
    assert.equal(h.bars().fill.visible, true);
    assert.equal(h.bars().fill.scaleX, 0.5);

    h.scaleEmitter.width = 1280;
    h.scaleEmitter.height = 720;
    h.scaleEmitter.emit('resize', h.scaleEmitter);

    assertActionLayoutInside(h, 1280, 720);
    assert.equal(h.actionText().visible, true, 'visible текста не потерян');
    assert.equal(h.actionText().text, 'Модификация…', 'текст подсказки не потерян');
    assert.equal(h.bars().bg.visible, true, 'подложка прогресса остаётся видимой');
    assert.equal(h.bars().fill.visible, true, 'заливка прогресса остаётся видимой');
    assert.equal(h.bars().fill.scaleX, 0.5, 'scaleX заливки прогресса (0.5) не сброшен ресайзом');
    assert.equal(h.scaleEmitter.listenerCount('resize'), 1, 'подписка ровно на одно событие ресайза');

    h.cleanup();
    assert.equal(h.scaleEmitter.listenerCount('resize'), 0, 'после cleanup() подписок resize не осталось');
    const xAfter = h.actionText().x;
    const yAfter = h.actionText().y;
    h.scaleEmitter.width = 1000;
    h.scaleEmitter.height = 500;
    assert.doesNotThrow(() => h.scaleEmitter.emit('resize', h.scaleEmitter));
    assert.equal(h.actionText().x, xAfter, 'после cleanup повторный resize не двигает старые объекты');
    assert.equal(h.actionText().y, yAfter);
});

test('P1-2: 10 циклов create/cleanup не накапливают подписчиков resize на UIScene.scale', () => {
    const h = makeUiHarness(1920, 1080);
    for (let i = 0; i < 10; i++) {
        h.scaleEmitter.width = 1920;
        h.scaleEmitter.height = 1080;
        h.ui.create();
        emitHudAction(h.game, { text: '[E / X] Улучшить', visible: true, progressRatio: null });
        h.scaleEmitter.width = 1280;
        h.scaleEmitter.height = 720;
        h.scaleEmitter.emit('resize', h.scaleEmitter);
        assertActionLayoutInside(h, 1280, 720);
        assert.equal(h.scaleEmitter.listenerCount('resize'), 1, `цикл ${i}: ровно 1 подписчик после create`);
        h.cleanup();
        assert.equal(h.scaleEmitter.listenerCount('resize'), 0, `цикл ${i}: 0 подписчиков после cleanup`);
    }
});
