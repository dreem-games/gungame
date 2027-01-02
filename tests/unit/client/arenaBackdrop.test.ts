import assert from 'node:assert/strict';
import { test } from 'node:test';

import type Phaser from 'phaser';

import { WORLD_SIZE } from '../../../shared/constants.ts';
import { drawArenaBackdrop } from '../../../src/view/arenaBackdrop.ts';
import { DEPTHS } from '../../../src/view/depths.ts';

interface RecordedImage {
    texture: string;
    x: number;
    y: number;
    calls: string[];
    width: number | null;
    height: number | null;
    depth: number | null;
    originX: number;
    originY: number;
}

function makeCachedBackdropScene() {
    const images: RecordedImage[] = [];
    let createCanvasCalls = 0;
    const scene = {
        textures: {
            exists: (key: string) => key === 'arena-ground-baked' || key === 'arena-perimeter-baked',
            createCanvas: () => {
                createCanvasCalls += 1;
                throw new Error('createCanvas must not be called on cache hit');
            }
        },
        add: {
            image(x: number, y: number, texture: string) {
                const rec: RecordedImage = {
                    texture,
                    x,
                    y,
                    calls: [],
                    width: null,
                    height: null,
                    depth: null,
                    originX: 0.5,
                    originY: 0.5
                };
                images.push(rec);
                const chain = {
                    setPosition(px: number, py: number) {
                        rec.calls.push('setPosition');
                        rec.x = px;
                        rec.y = py;
                        return chain;
                    },
                    setOrigin(ox: number, oy: number) {
                        rec.calls.push('setOrigin');
                        rec.originX = ox;
                        rec.originY = oy;
                        return chain;
                    },
                    setDisplaySize(w: number, h: number) {
                        rec.calls.push('setDisplaySize');
                        rec.width = w;
                        rec.height = h;
                        return chain;
                    },
                    setDepth(d: number) {
                        rec.calls.push('setDepth');
                        rec.depth = d;
                        return chain;
                    }
                };
                return chain;
            }
        }
    };
    return { scene: scene as unknown as Phaser.Scene, images, createCanvasCount: () => createCanvasCalls };
}

test('drawArenaBackdrop: cache-hit ставит ровно 2 Image в центре с размером арены и без createCanvas', () => {
    const { scene, images, createCanvasCount } = makeCachedBackdropScene();

    drawArenaBackdrop(scene, WORLD_SIZE);

    assert.equal(createCanvasCount(), 0);
    assert.equal(images.length, 2);
    assert.deepEqual(images[0], {
        texture: 'arena-ground-baked',
        x: WORLD_SIZE / 2,
        y: WORLD_SIZE / 2,
        calls: ['setDisplaySize', 'setDepth'],
        width: WORLD_SIZE,
        height: WORLD_SIZE,
        depth: DEPTHS.ground,
        originX: 0.5,
        originY: 0.5
    });
    assert.deepEqual(images[1], {
        texture: 'arena-perimeter-baked',
        x: WORLD_SIZE / 2,
        y: WORLD_SIZE / 2,
        calls: ['setDisplaySize', 'setDepth'],
        width: WORLD_SIZE,
        height: WORLD_SIZE,
        depth: DEPTHS.perimeterWall,
        originX: 0.5,
        originY: 0.5
    });
    assert.equal(DEPTHS.ground, -2);
    assert.equal(DEPTHS.perimeterWall, 0.8);
});

test('drawArenaBackdrop: cache-hit использует half переданного worldSize для позиции и setDisplaySize', () => {
    const { scene, images, createCanvasCount } = makeCachedBackdropScene();

    drawArenaBackdrop(scene, 4096);

    assert.equal(createCanvasCount(), 0);
    assert.equal(images.length, 2);
    assert.equal(images[0].x, 2048);
    assert.equal(images[0].y, 2048);
    assert.equal(images[0].width, 4096);
    assert.equal(images[0].height, 4096);
    assert.equal(images[1].x, 2048);
    assert.equal(images[1].y, 2048);
    assert.equal(images[1].width, 4096);
    assert.equal(images[1].height, 4096);
});
