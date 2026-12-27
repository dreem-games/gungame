import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';

import type Phaser from 'phaser';

export interface FakeFrame {
    name: string;
    realWidth: number;
    realHeight: number;
    cutX: number;
    cutY: number;
    cutWidth: number;
    cutHeight: number;
    texture: { key: string };
}

export interface StubObj {
    x: number;
    y: number;
    visible: boolean;
    scaleX: number;
    scaleY: number;
    text: string;
    name: string;
    strokeColors: number[];
    texture: { key: string };
    frame: FakeFrame;
    setVisible(v: boolean): StubObj;
    setPosition(x: number, y: number): StubObj;
    setOrigin(): StubObj;
    setName(n: string): StubObj;
    setScale(sx: number, sy?: number): StubObj;
    setText(t: string): StubObj;
    setColor(): StubObj;
    setFillStyle(): StubObj;
    setStrokeStyle(w: number, color?: number): StubObj;
    setFrame(f: string): StubObj;
    setTexture(key: string, frameName?: string): StubObj;
    setAlpha(): StubObj;
    destroy(): void;
}

export interface FakeGradient {
    stops: string[];
    addColorStop(offset: number, color: string): void;
}

export function makeFakeCtx() {
    const colors: string[] = [];
    const drawImageCalls: Array<{ image: unknown; rect: number[] }> = [];
    const state = {
        fillRectCount: 0,
        strokeRectCount: 0,
        colors,
        drawImageCalls
    };
    const gradientFactory = (): FakeGradient => ({
        stops: [],
        addColorStop(_offset: number, color: string) {
            colors.push(color);
        }
    });
    const base: Record<string, unknown> = {
        stats: state,
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        createLinearGradient: gradientFactory,
        createRadialGradient: gradientFactory,
        drawImage: (image: unknown, ...args: number[]) => {
            drawImageCalls.push({ image, rect: args.slice(0, 4).map(Number) });
        },
        fillRect: () => {
            state.fillRectCount += 1;
        },
        strokeRect: () => {
            state.strokeRectCount += 1;
        },
        fill: () => undefined
    };
    return new Proxy(base, {
        get(target, prop: string | symbol) {
            if (typeof prop === 'string' && prop in target) return target[prop];
            return () => undefined;
        },
        set(target, prop: string | symbol, value: unknown) {
            if (prop === 'fillStyle' || prop === 'strokeStyle') {
                if (typeof value === 'string') colors.push(value);
            }
            target[prop as string] = value;
            return true;
        }
    }) as unknown as CanvasRenderingContext2D & {
        stats: {
            fillRectCount: number;
            strokeRectCount: number;
            colors: string[];
            drawImageCalls: Array<{ image: unknown; rect: number[] }>;
        };
    };
}

export interface FakeCanvasTextureEntry {
    key: string;
    width: number;
    height: number;
    ctx: ReturnType<typeof makeFakeCtx>;
    refreshCount: number;
}

const gunsJson = JSON.parse(readFileSync(new URL('../../../public/assets/ui/guns.json', import.meta.url), 'utf8')) as {
    frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }>;
};

export class FakeTextureManager {
    readonly entries = new Map<string, FakeCanvasTextureEntry>();
    readonly createCanvasCalls: string[] = [];
    readonly gunsImage = { tag: 'fake-guns-source-image' };

    exists(key: string): boolean {
        return key === 'guns' || this.entries.has(key);
    }

    createCanvas(key: string, width: number, height: number) {
        this.createCanvasCalls.push(key);
        const ctx = makeFakeCtx();
        const entry: FakeCanvasTextureEntry = { key, width, height, ctx, refreshCount: 0 };
        this.entries.set(key, entry);
        return {
            context: ctx as unknown as CanvasRenderingContext2D,
            refresh() {
                entry.refreshCount += 1;
            }
        };
    }

    get(key: string) {
        return {
            getSourceImage: (_frame?: string) => this.gunsImage,
            get: (name?: string) => this.getFrame(key, name)
        };
    }

    getSourceImage(_key?: string) {
        return this.gunsImage;
    }

    getFrame(key: string, frameName?: string): FakeFrame {
        if (key === 'guns' && frameName && gunsJson.frames[frameName]) {
            const r = gunsJson.frames[frameName].frame;
            return {
                name: frameName,
                realWidth: r.w,
                realHeight: r.h,
                cutX: r.x,
                cutY: r.y,
                cutWidth: r.w,
                cutHeight: r.h,
                texture: { key }
            };
        }
        const entry = this.entries.get(key);
        if (entry) {
            return {
                name: frameName ?? '__BASE',
                realWidth: entry.width,
                realHeight: entry.height,
                cutX: 0,
                cutY: 0,
                cutWidth: entry.width,
                cutHeight: entry.height,
                texture: { key }
            };
        }
        return {
            name: frameName ?? '__BASE',
            realWidth: 40,
            realHeight: 40,
            cutX: 0,
            cutY: 0,
            cutWidth: 40,
            cutHeight: 40,
            texture: { key }
        };
    }
}

export function makeStubObj(tm: FakeTextureManager, x = 0, y = 0, text = '', texKey = '', initialFrame = ''): StubObj {
    const o: StubObj = {
        x,
        y,
        visible: true,
        scaleX: 1,
        scaleY: 1,
        text,
        name: '',
        strokeColors: [],
        texture: { key: texKey },
        frame: tm.getFrame(texKey, initialFrame),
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
        setName(n) {
            o.name = n;
            return o;
        },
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
        setStrokeStyle(_w, color) {
            if (typeof color === 'number') o.strokeColors.push(color);
            return o;
        },
        setFrame(f) {
            o.frame = tm.getFrame(o.texture.key, f);
            return o;
        },
        setTexture(key, frameName) {
            o.texture = { key };
            o.frame = tm.getFrame(key, frameName);
            return o;
        },
        setAlpha: () => o,
        destroy() {
            o.visible = false;
        }
    };
    return o;
}

export interface UiStubHarness<T extends Phaser.Scene> {
    ui: T;
    game: Phaser.Game;
    gameEvents: EventEmitter;
    scaleEmitter: EventEmitter & { width: number; height: number };
    tm: FakeTextureManager;
    createdObjects: StubObj[];
    bars: () => { bg: StubObj; fill: StubObj };
    cleanup: () => void;
}

export function makeUiStubScene<T extends Phaser.Scene>(
    Ctor: new () => T,
    width = 1280,
    height = 720,
    sharedTm?: FakeTextureManager,
    sharedEvents?: EventEmitter
): UiStubHarness<T> {
    const tm = sharedTm ?? new FakeTextureManager();
    const gameEvents = sharedEvents ?? new EventEmitter();
    const scaleEmitter = Object.assign(new EventEmitter(), { width, height });
    const createdObjects: StubObj[] = [];
    const ui = new Ctor();
    ui.game = { events: gameEvents } as unknown as Phaser.Game;
    ui.events = new EventEmitter() as unknown as Phaser.Events.EventEmitter;
    ui.scale = scaleEmitter as unknown as Phaser.Scale.ScaleManager;
    ui.textures = tm as unknown as Phaser.Textures.TextureManager;

    ui.add = {
        sprite: (x: number, y: number, texKey?: string, frame?: string) => {
            const s = makeStubObj(tm, x, y, '', texKey ?? '', frame ?? '');
            createdObjects.push(s);
            return s;
        },
        image: (x: number, y: number, texKey?: string, frame?: string) => {
            const s = makeStubObj(tm, x, y, '', texKey ?? '', frame ?? '');
            createdObjects.push(s);
            return s;
        },
        text: (x: number, y: number, text?: string) => {
            const s = makeStubObj(tm, x, y, text ?? '', 'text-stub', '');
            createdObjects.push(s);
            return s;
        },
        rectangle: (x: number, y: number) => {
            const s = makeStubObj(tm, x, y, '', 'rect-stub', '');
            createdObjects.push(s);
            return s;
        }
    } as unknown as Phaser.GameObjects.GameObjectFactory;

    const bars = () => {
        const bg = createdObjects.find((o) => o.name === 'actionBarBg');
        const fill = createdObjects.find((o) => o.name === 'actionBarFill');
        if (!bg || !fill) throw new Error('actionBarBg/actionBarFill не найдены среди созданных объектов');
        return { bg, fill };
    };

    return {
        ui,
        game: ui.game,
        gameEvents,
        scaleEmitter,
        tm,
        createdObjects,
        bars,
        cleanup: () => (ui as unknown as { cleanup(): void }).cleanup()
    };
}
