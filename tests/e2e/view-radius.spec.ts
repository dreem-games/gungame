// oxlint-disable no-await-in-loop, unicorn/consistent-function-scoping
// The dynamic view-radius check runs sequentially in a live client with real hero movement.
import { mkdirSync } from 'node:fs';

import type { Page } from '@playwright/test';

import { generateMap } from '../../server/mapGen.ts';
import { PLAYER_RADIUS, WALL_THICKNESS, WORLD_SIZE } from '../../shared/constants.ts';
import type { GameScene } from '../../src/scenes/GameScene.ts';

import { expect, expectNoErrors, moveToward, openAndWaitReady, test } from './fixtures.ts';

const ARTIFACT_DIR = '/tmp/opencode/view-radius-artifacts';
const WIDE_VIEWPORT = { width: 2560, height: 1440 };
const SMALL_VIEWPORT = { width: 1280, height: 720 };
const OLD_MAX_VIEW_RADIUS = 2900;
const SCREEN_INSET_PX = 24;
// Static invulnerable map templates: their server IDs and coordinates stay fixed throughout the session (dev server mapSeed = 42).
const STATIC_GROUND_TRUTH = generateMap(42)
    .templates.filter((t) => t.type === 'bunker' || t.type === 'weaponBench')
    .map((t) => ({ id: t.id, x: t.x, y: t.y }));

interface ViewProbe {
    selfX: number;
    selfY: number;
    zoom: number;
    worldView: { x: number; y: number; width: number };
    lastSentViewRadius: number | null;
    maxCornerDistSelf: number;
    maxCornerDistVisual: number;
    farInViewCount: number;
    missingNetworkIds: string[];
    missingViewIds: string[];
    presentStaticIds: string[];
    ghostIds: string[];
    debugInfo: string;
}

async function probeView(page: Page): Promise<ViewProbe> {
    return page.evaluate(
        ({ groundTruth, screenInsetPx, oldMaxRadius }): ViewProbe => {
            const game = window.__GAME__;
            if (!game) throw new Error('probeView требует dev-режим с window.__GAME__');
            const gs = game.scene.getScene('GameScene') as GameScene;
            const cam = gs.cameras.main;
            const wv = cam.worldView;
            const self = gs.network.self;
            if (!self) throw new Error('network.self ещё не получен');
            const vis = gs.localHero.predictor.visual();
            const w = window as unknown as { __sentWs?: Array<Record<string, unknown>> };
            const sent = w['__sentWs'] ?? [];
            let lastSentViewRadius: number | null = null;
            for (let i = sent.length - 1; i >= 0; i -= 1) {
                const m = sent[i];
                if (m && m.type === 'input' && typeof m.viewRadius === 'number') {
                    lastSentViewRadius = m.viewRadius;
                    break;
                }
            }
            const x0 = wv.x;
            const y0 = wv.y;
            const x1 = wv.x + wv.width;
            const y1 = wv.y + wv.height;
            const maxCornerDistSelf = Math.max(
                Math.hypot(x0 - self.x, y0 - self.y),
                Math.hypot(x1 - self.x, y0 - self.y),
                Math.hypot(x0 - self.x, y1 - self.y),
                Math.hypot(x1 - self.x, y1 - self.y)
            );
            const maxCornerDistVisual = Math.max(
                Math.hypot(x0 - vis.x, y0 - vis.y),
                Math.hypot(x1 - vis.x, y0 - vis.y),
                Math.hypot(x0 - vis.x, y1 - vis.y),
                Math.hypot(x1 - vis.x, y1 - vis.y)
            );
            const inset = screenInsetPx / cam.zoom;
            const inView = groundTruth.filter(
                (o) => o.x >= x0 + inset && o.x <= x1 - inset && o.y >= y0 + inset && o.y <= y1 - inset
            );
            const missingNetworkIds = inView.filter((o) => !gs.network.objects.has(o.id)).map((o) => o.id);
            let debugInfo = '';
            if (missingNetworkIds.length > 0) {
                debugInfo = ` | wv=${Math.round(wv.x)},${Math.round(wv.y)},${Math.round(wv.width)} self=(${Math.round(self.x)},${Math.round(self.y)}) lastSentVR=${lastSentViewRadius} dropped=${gs.network.droppedMessages} missingDetail=${missingNetworkIds
                    .map((id) => {
                        const g = groundTruth.find((o) => o.id === id);
                        return `${id}@${Math.round(g ? Math.hypot(g.x - self.x, g.y - self.y) : 0)}`;
                    })
                    .join(',')}`;
            }
            return {
                selfX: self.x,
                selfY: self.y,
                zoom: cam.zoom,
                worldView: { x: wv.x, y: wv.y, width: wv.width },
                lastSentViewRadius,
                maxCornerDistSelf,
                maxCornerDistVisual,
                farInViewCount: inView.filter((o) => Math.hypot(o.x - self.x, o.y - self.y) > oldMaxRadius).length,
                missingNetworkIds,
                missingViewIds: inView.filter((o) => !gs.objectViews.has(o.id)).map((o) => o.id),
                presentStaticIds: groundTruth.filter((o) => gs.network.objects.has(o.id)).map((o) => o.id),
                ghostIds:
                    lastSentViewRadius === null
                        ? []
                        : groundTruth
                              .filter(
                                  (o) =>
                                      Math.hypot(o.x - self.x, o.y - self.y) > lastSentViewRadius + 64 &&
                                      (gs.network.objects.has(o.id) || gs.objectViews.has(o.id))
                              )
                              .map((o) => o.id),
                debugInfo
            };
        },
        { groundTruth: STATIC_GROUND_TRUTH, screenInsetPx: SCREEN_INSET_PX, oldMaxRadius: OLD_MAX_VIEW_RADIUS }
    );
}

async function expectViewCovered(page: Page, minFarInView = 0): Promise<ViewProbe> {
    let last: ViewProbe | null = null;
    const current = (): ViewProbe | null => last;
    try {
        await expect
            .poll(
                async () => {
                    const st = await probeView(page);
                    last = st;
                    const vp = page.viewportSize();
                    const matchesViewport = !vp || Math.abs(st.worldView.width - vp.width / st.zoom) < 2;
                    return (
                        matchesViewport &&
                        st.lastSentViewRadius !== null &&
                        st.lastSentViewRadius >= st.maxCornerDistSelf &&
                        st.lastSentViewRadius >= st.maxCornerDistVisual &&
                        st.missingNetworkIds.length === 0 &&
                        st.missingViewIds.length === 0 &&
                        st.farInViewCount >= minFarInView
                    );
                },
                {
                    timeout: 20_000,
                    intervals: [100, 200, 300, 500],
                    message: 'Ожидание покрытия camera.worldView радиусом и наличия всех видимых статических объектов'
                }
            )
            .toBe(true);
    } catch (err) {
        const st = current();
        const detail = st
            ? `self=(${Math.round(st.selfX)},${Math.round(st.selfY)}) wv=(${Math.round(st.worldView.x)},${Math.round(st.worldView.y)},${Math.round(st.worldView.width)}) sentVR=${st.lastSentViewRadius} cornerSelf=${Math.round(st.maxCornerDistSelf)} cornerVis=${Math.round(st.maxCornerDistVisual)} missingNet=${JSON.stringify(st.missingNetworkIds)} missingViews=${JSON.stringify(st.missingViewIds)} farInView=${st.farInViewCount}${st.debugInfo}`
            : 'probe ещё не выполнялся';
        throw new Error(`worldView не покрыт радиусом/объектами: ${detail}`, { cause: err });
    }
    const st = current();
    if (!st) throw new Error('probeView не вернул состояние');
    return st;
}

test.use({ viewport: WIDE_VIEWPORT });

test('viewRadius подстраивается под реальный worldView на 2560×1440: центр, угол карты, сужение и возврат без призраков', async ({
    page,
    errors
}) => {
    test.setTimeout(120_000);
    mkdirSync(ARTIFACT_DIR, { recursive: true });
    await openAndWaitReady(page);

    // 1. Map center: the corners of a 2560×1440 worldView (half-diagonal ~2938 world px) already exceed the old 2900 limit.
    await moveToward(page, WORLD_SIZE / 2, WORLD_SIZE / 2, 200, 45_000);
    const center = await expectViewCovered(page);
    expect(center.maxCornerDistSelf).toBeGreaterThan(OLD_MAX_VIEW_RADIUS);
    await page.screenshot({ path: `${ARTIFACT_DIR}/wide-center-2560.png` });

    // 2. Map corner: the camera reaches the bounds, the hero is off-center in worldView, and far screen corners exceed 2900 px.
    const cornerTarget = WALL_THICKNESS + PLAYER_RADIUS;
    await moveToward(page, cornerTarget, cornerTarget, 350, 45_000).catch(() => undefined);
    await expect.poll(async () => (await probeView(page)).selfX, { timeout: 10_000 }).toBeLessThan(WORLD_SIZE * 0.2);
    const corner = await expectViewCovered(page, 1);
    expect(corner.selfX).toBeLessThan(WORLD_SIZE * 0.2);
    expect(corner.selfY).toBeLessThan(WORLD_SIZE * 0.2);
    expect(corner.maxCornerDistSelf).toBeGreaterThan(OLD_MAX_VIEW_RADIUS);
    await page.screenshot({ path: `${ARTIFACT_DIR}/wide-corner-2560.png` });

    // 3. Shrink the window to 1280×720: the radius decreases and previously visible distant objects are removed (no ghosts).
    await page.setViewportSize(SMALL_VIEWPORT);
    let narrowSentRadius = 0;
    let removedPreviouslyPresent = 0;
    await expect
        .poll(
            async () => {
                const st = await probeView(page);
                if (Math.abs(st.worldView.width - SMALL_VIEWPORT.width / st.zoom) > 2) return false;
                const sent = st.lastSentViewRadius ?? 0;
                narrowSentRadius = sent;
                removedPreviouslyPresent = corner.presentStaticIds.filter((id) => {
                    if (st.presentStaticIds.includes(id)) return false;
                    const o = STATIC_GROUND_TRUTH.find((g) => g.id === id);
                    return o ? Math.hypot(o.x - st.selfX, o.y - st.selfY) > sent + 64 : false;
                }).length;
                return (
                    sent < (corner.lastSentViewRadius ?? 0) &&
                    st.lastSentViewRadius !== null &&
                    sent >= st.maxCornerDistSelf &&
                    st.ghostIds.length === 0 &&
                    st.missingNetworkIds.length === 0
                );
            },
            { timeout: 15_000, intervals: [100, 200, 300], message: 'Ожидание сужения радиуса без призраков' }
        )
        .toBe(true);
    expect(narrowSentRadius).toBeGreaterThan(0);
    expect(
        removedPreviouslyPresent,
        'сужение радиуса должно удалить ранее доставленные дальние объекты'
    ).toBeGreaterThan(0);

    // 4. Expanding the window again restores distant corner objects to client state.
    await page.setViewportSize(WIDE_VIEWPORT);
    await expectViewCovered(page, 1);

    expectNoErrors(errors);
});

test('viewRadius работает и в Phaser.CANVAS (отрисовка угла на 2560×1440)', async ({ page, context, errors }) => {
    test.setTimeout(90_000);
    mkdirSync(ARTIFACT_DIR, { recursive: true });
    await context.addInitScript(() => {
        const original = HTMLCanvasElement.prototype.getContext;
        HTMLCanvasElement.prototype.getContext = function (
            this: HTMLCanvasElement,
            type: string,
            ...args: unknown[]
        ): RenderingContext | null {
            if (type === 'webgl' || type === 'webgl2' || type === 'experimental-webgl') return null;
            return original.apply(this, [type, ...args] as Parameters<typeof original>);
        } as typeof HTMLCanvasElement.prototype.getContext;
    });
    await openAndWaitReady(page);
    const isCanvasRenderer = await page.evaluate(() => window.__GAME__?.renderer.type === 1);
    expect(isCanvasRenderer, 'ожидается Phaser.CANVAS (type === 1)').toBe(true);

    const cornerTarget = WALL_THICKNESS + PLAYER_RADIUS;
    await moveToward(page, cornerTarget, cornerTarget, 350, 45_000).catch(() => undefined);
    await expectViewCovered(page, 1);
    await page.screenshot({ path: `${ARTIFACT_DIR}/wide-corner-canvas.png` });
    expectNoErrors(errors);
});
