// oxlint-disable no-await-in-loop
// Real mouse movements and DPR context changes run sequentially on one page.
import { expect, test } from '@playwright/test';
import type { BrowserContext, Page } from '@playwright/test';

import { BARREL_LOCAL_Y, CAMERA_BASE_ZOOM, RENDER_MAX_DPR } from '../../shared/constants.ts';
import type { GameScene } from '../../src/scenes/GameScene.ts';
import type { UIScene } from '../../src/scenes/UIScene.ts';

import { openAndWaitReady, projectBaseURL, setBloodForE2E, tapKey, waitBrowserMs, watchErrors } from './fixtures.ts';

interface SceneSample {
    canvasWidth: number;
    canvasHeight: number;
    rectWidth: number;
    rectHeight: number;
    worldViewX: number;
    worldViewY: number;
    worldViewWidth: number;
    worldViewHeight: number;
    heroDisplayWidth: number;
    heroDisplayHeight: number;
    ammoX: number;
    ammoY: number;
    ammoFontSize: string;
    ammoScreenCssX: number;
    ammoScreenCssY: number;
}

async function readSceneSample(page: Page): Promise<SceneSample> {
    return page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const ui = game.scene.getScene('UIScene') as UIScene;
        const cam = gs.cameras.main;
        cam.preRender();
        const rect = game.canvas.getBoundingClientRect();
        const ucam = ui.cameras.main;
        ucam.preRender();
        const m = ucam.matrixCombined.matrix;
        const ax = ui.ammoText.x;
        const ay = ui.ammoText.y;
        const bufferX = m[0] * ax + m[2] * ay + m[4];
        const bufferY = m[1] * ax + m[3] * ay + m[5];
        const ratioX = game.canvas.width / rect.width;
        const ratioY = game.canvas.height / rect.height;
        const fontSize = ui.ammoText.style.fontSize;
        return {
            canvasWidth: game.canvas.width,
            canvasHeight: game.canvas.height,
            rectWidth: rect.width,
            rectHeight: rect.height,
            worldViewX: cam.worldView.x,
            worldViewY: cam.worldView.y,
            worldViewWidth: cam.worldView.width,
            worldViewHeight: cam.worldView.height,
            heroDisplayWidth: gs.localHero.sprite.displayWidth,
            heroDisplayHeight: gs.localHero.sprite.displayHeight,
            ammoX: ax,
            ammoY: ay,
            ammoFontSize: typeof fontSize === 'string' ? fontSize : String(fontSize),
            ammoScreenCssX: bufferX / ratioX,
            ammoScreenCssY: bufferY / ratioY
        };
    });
}

interface PointerSample {
    offsetWorldX: number;
    offsetWorldY: number;
    aimAngleFromCenter: number;
}

async function readPointerSample(page: Page, clientX: number, clientY: number): Promise<PointerSample> {
    await page.mouse.move(clientX, clientY);
    // Wait for DOM mousemove to actually reach activePointer (CSS px, accounting for displayScale), without a blind sleep.
    // This also checks displayScale: buffer position divided by buffer scale equals the CSS mouse position.
    await expect
        .poll(
            async () =>
                page.evaluate(
                    ({ x, y }) => {
                        const game = window.__GAME__;
                        if (!game) return Number.MAX_SAFE_INTEGER;
                        const p = game.input.activePointer;
                        if (!p) return Number.MAX_SAFE_INTEGER;
                        const rect = game.canvas.getBoundingClientRect();
                        const ratioX = game.canvas.width / rect.width;
                        const ratioY = game.canvas.height / rect.height;
                        const cssPX = rect.left + p.x / ratioX;
                        const cssPY = rect.top + p.y / ratioY;
                        return Math.hypot(cssPX - x, cssPY - y);
                    },
                    { x: clientX, y: clientY }
                ),
            { timeout: 8_000, message: 'Phaser activePointer дошёл до запрошенной CSS-точки мыши' }
        )
        .toBeLessThanOrEqual(1);
    return page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const cam = gs.cameras.main;
        cam.preRender();
        const pointer = game.input.activePointer;
        const wp = cam.getWorldPoint(pointer.x, pointer.y);
        const withAim = gs as unknown as {
            computeAimTarget(px: number, py: number, currentAngle: number): number;
        };
        return {
            offsetWorldX: wp.x - cam.worldView.centerX,
            offsetWorldY: wp.y - cam.worldView.centerY,
            aimAngleFromCenter: withAim.computeAimTarget(cam.worldView.centerX, cam.worldView.centerY, 0)
        };
    });
}

async function readMenuScreenCenterCss(page: Page): Promise<{ visible: boolean; cssX: number; cssY: number }> {
    return page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const ui = game.scene.getScene('UIScene') as UIScene;
        const ucam = ui.cameras.main;
        ucam.preRender();
        const bg = ui.children.getByName('pauseMenuBg') as Phaser.GameObjects.Rectangle | undefined;
        const rect = game.canvas.getBoundingClientRect();
        if (!bg) return { visible: false, cssX: 0, cssY: 0 };
        const m = ucam.matrixCombined.matrix;
        const bx = m[0] * bg.x + m[2] * bg.y + m[4];
        const by = m[1] * bg.x + m[3] * bg.y + m[5];
        return {
            visible: bg.visible,
            cssX: bx / (game.canvas.width / rect.width),
            cssY: by / (game.canvas.height / rect.height)
        };
    });
}

test('DPR: буфер рендера масштабируется до RENDER_MAX_DPR, а worldView, прицел мыши и HUD не меняются', async ({
    browser
}, testInfo) => {
    test.setTimeout(60_000);
    const baseURL = projectBaseURL(testInfo);
    const contexts: BrowserContext[] = [];
    const openAtDpr = async (dpr: number): Promise<{ context: BrowserContext; page: Page; errors: string[] }> => {
        const context = await browser.newContext({
            baseURL,
            viewport: { width: 1280, height: 720 },
            deviceScaleFactor: dpr
        });
        contexts.push(context);
        if (process.env.GUNGAME_E2E_BLOOD !== '1') await setBloodForE2E(context, false);
        const page = await context.newPage();
        const errors = watchErrors(page);
        await openAndWaitReady(page);
        await waitBrowserMs(page, 300);
        return { context, page, errors };
    };

    try {
        const base = await openAtDpr(1);
        const baseSample = await readSceneSample(base.page);
        expect(baseSample.rectWidth).toBe(1280);
        expect(baseSample.rectHeight).toBe(720);
        expect(Math.abs(baseSample.canvasWidth - baseSample.rectWidth)).toBeLessThanOrEqual(2);

        const points: Array<[number, number]> = [
            [640 + 300, 360],
            [640 - 300, 360],
            [640, 360 + 200],
            [640, 360 - 200]
        ];

        for (const dpr of [1.5, RENDER_MAX_DPR, RENDER_MAX_DPR + 1]) {
            const effDpr = Math.min(Math.max(dpr, 1), RENDER_MAX_DPR);
            const target = await openAtDpr(dpr);
            const sample = await readSceneSample(target.page);
            expect(sample.rectWidth).toBe(1280);
            expect(sample.rectHeight).toBe(720);
            expect(Math.abs(sample.canvasWidth - 1280 * effDpr)).toBeLessThanOrEqual(2);
            expect(Math.abs(sample.canvasHeight - 720 * effDpr)).toBeLessThanOrEqual(2);

            expect(Math.abs(sample.worldViewWidth - baseSample.worldViewWidth)).toBeLessThanOrEqual(2);
            expect(Math.abs(sample.worldViewHeight - baseSample.worldViewHeight)).toBeLessThanOrEqual(2);
            expect(Math.abs(sample.worldViewWidth - 2560)).toBeLessThanOrEqual(2);
            expect(Math.abs(sample.worldViewHeight - 1440)).toBeLessThanOrEqual(2);

            expect(sample.heroDisplayWidth).toBeCloseTo(baseSample.heroDisplayWidth, 1);
            expect(sample.heroDisplayHeight).toBeCloseTo(baseSample.heroDisplayHeight, 1);
            expect(sample.ammoX).toBeCloseTo(baseSample.ammoX, 1);
            expect(sample.ammoY).toBeCloseTo(baseSample.ammoY, 1);
            expect(sample.ammoFontSize).toBe(baseSample.ammoFontSize);
            expect(Math.abs(sample.ammoScreenCssX - baseSample.ammoScreenCssX)).toBeLessThanOrEqual(1);
            expect(Math.abs(sample.ammoScreenCssY - baseSample.ammoScreenCssY)).toBeLessThanOrEqual(1);

            // Maximum |f(dx+δx, dy+δy) − f(dx, dy)| for δx,δy ∈ [−2, 2] at bases (±600,0)/(0,±400) = 0.005478050108 rad (< 0.0105).
            const maxAimAngleDeltaRad = 0.0105;
            for (let i = 0; i < points.length; i++) {
                const [cx, cy] = points[i]!;
                const got = await readPointerSample(target.page, cx, cy);
                // Analytical expectation from the exact window center (effDpr cancels out at zoom = CAMERA_BASE_ZOOM * effDpr):
                const expectedOffsetWorldX = (cx - baseSample.rectWidth / 2) / CAMERA_BASE_ZOOM;
                const expectedOffsetWorldY = (cy - baseSample.rectHeight / 2) / CAMERA_BASE_ZOOM;
                const expectedAimAngle =
                    Math.atan2(expectedOffsetWorldY, expectedOffsetWorldX) -
                    Math.asin(BARREL_LOCAL_Y / Math.hypot(expectedOffsetWorldX, expectedOffsetWorldY));
                expect(Math.abs(got.offsetWorldX - expectedOffsetWorldX)).toBeLessThanOrEqual(2);
                expect(Math.abs(got.offsetWorldY - expectedOffsetWorldY)).toBeLessThanOrEqual(2);
                expect(Math.abs(got.aimAngleFromCenter - expectedAimAngle)).toBeLessThanOrEqual(maxAimAngleDeltaRad);
            }

            if (dpr === RENDER_MAX_DPR) {
                // The Esc menu opens; its screen center via the UI camera matrix is (640, 360) CSS ± 2 px.
                await target.page.mouse.move(640, 360);
                await tapKey(target.page, 'Escape');
                await expect
                    .poll(async () => (await readMenuScreenCenterCss(target.page)).visible, { timeout: 8_000 })
                    .toBe(true);
                const menu1280 = await readMenuScreenCenterCss(target.page);
                expect(Math.abs(menu1280.cssX - 640)).toBeLessThanOrEqual(2);
                expect(Math.abs(menu1280.cssY - 360)).toBeLessThanOrEqual(2);

                // Live resize at DPR=2 with the menu open: buffer 2048×1280, CSS 1024×640, worldView 2048×1280.
                await target.page.setViewportSize({ width: 1024, height: 640 });
                await expect
                    .poll(
                        async () => {
                            const s = await readSceneSample(target.page);
                            return (
                                Math.abs(s.canvasWidth - 2048) <= 4 &&
                                Math.abs(s.canvasHeight - 1280) <= 4 &&
                                Math.abs(s.rectWidth - 1024) <= 2 &&
                                Math.abs(s.rectHeight - 640) <= 2 &&
                                Math.abs(s.worldViewWidth - 2048) <= 4 &&
                                Math.abs(s.worldViewHeight - 1280) <= 4
                            );
                        },
                        { timeout: 8_000 }
                    )
                    .toBe(true);

                // After resize, pointer (300, 200) yields offset ((300-512)/0.5, (200-320)/0.5) = (-424, -240) from worldView center.
                const resizedPointer = await readPointerSample(target.page, 300, 200);
                expect(Math.abs(resizedPointer.offsetWorldX - -424)).toBeLessThanOrEqual(4);
                expect(Math.abs(resizedPointer.offsetWorldY - -240)).toBeLessThanOrEqual(4);

                // The open menu's screen center via ucam.matrixCombined was recalculated to (512, 320) CSS ± 3 px.
                await expect
                    .poll(
                        async () => {
                            const m = await readMenuScreenCenterCss(target.page);
                            return m.visible && Math.abs(m.cssX - 512) <= 3 && Math.abs(m.cssY - 320) <= 3;
                        },
                        { timeout: 8_000 }
                    )
                    .toBe(true);
            }

            expect(target.errors).toEqual([]);
            // Close the target context immediately so SwiftShader does not accumulate rendering canvases from previous DPRs.
            await target.context.close();
        }

        expect(base.errors).toEqual([]);
    } finally {
        for (const context of contexts) await context.close().catch(() => {});
    }
});
