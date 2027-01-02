import { WORLD_SIZE } from '../../shared/constants.ts';
import type { GameScene } from '../../src/scenes/GameScene.ts';

import {
    expect,
    expectNoErrors,
    getVisibleObjects,
    buildColliders,
    openAndWaitReady,
    projectBaseURL,
    requireSelf,
    tapKey,
    test,
    waitBrowserMs
} from './fixtures.ts';
import { scenario7ProjectileViewLifecycle } from './sharedScenarios.ts';

test('4. Ноль тел Matter на клиенте и отсутствие дрейфа сервера от 200 шагов предсказания', async ({
    page,
    errors
}) => {
    await openAndWaitReady(page);
    await waitBrowserMs(page, 300);

    const objects = await getVisibleObjects(page);
    const colliders = buildColliders(objects);
    const physicsCheck = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const sysMatter = (gs.sys as unknown as Record<string, unknown>).matter;
        const physicsCfg = (game.config as unknown as { physics?: { default?: unknown } }).physics;
        const heroBody = (gs.localHero.sprite as unknown as { body?: unknown }).body;
        let viewBodies = 0;
        for (const view of gs.objectViews.values()) {
            const body = (view as unknown as { body?: unknown }).body;
            if (body !== undefined && body !== null) viewBodies += 1;
        }
        return {
            sysMatterUndefined: sysMatter === undefined,
            configMatterOff: !physicsCfg || physicsCfg.default !== 'matter',
            heroBodyAbsent: heroBody === undefined || heroBody === null,
            viewBodies,
            heroVisible: gs.localHero.sprite.visible,
            heroX: gs.localHero.sprite.x,
            selfX: gs.network.self ? gs.network.self.x : NaN,
            selfY: gs.network.self ? gs.network.self.y : NaN
        };
    });
    expect(physicsCheck.sysMatterUndefined).toBe(true);
    expect(physicsCheck.configMatterOff).toBe(true);
    expect(physicsCheck.heroBodyAbsent).toBe(true);
    expect(physicsCheck.viewBodies).toBe(0);
    expect(physicsCheck.heroVisible).toBe(true);
    expect(Number.isFinite(physicsCheck.heroX)).toBe(true);
    expect(Math.abs(physicsCheck.heroX - physicsCheck.selfX)).toBeLessThan(20);

    const predictorResult = await page.evaluate(
        ({ shapes, worldSize }) => {
            const game = window.__GAME__;
            if (!game) throw new Error('no __GAME__');
            const gs = game.scene.getScene('GameScene') as GameScene;
            const predictor = gs.localHero.predictor;
            const netSelf = gs.network.self;
            if (!netSelf) throw new Error('no self');
            predictor.snapTo(netSelf.x, netSelf.y);

            // 200 movement steps with dashes through obstacles use only the local model; nothing is sent to the server.
            let maxLocalExcursion = 0;
            for (let i = 0; i < 200; i++) {
                const phase = i * 0.17;
                predictor.advance(
                    1 / 30,
                    { x: Math.cos(phase), y: Math.sin(phase * 1.3) },
                    true,
                    phase,
                    shapes,
                    worldSize,
                    true,
                    i % 6 === 0
                );
                const v = predictor.visual();
                const exc = Math.hypot(v.x - netSelf.x, v.y - netSelf.y);
                if (exc > maxLocalExcursion) maxLocalExcursion = exc;
            }

            // The snap rule for large divergence (> 150 px) and changes in teleportSeq.
            predictor.reconcile({ ...netSelf, x: netSelf.x + 420, y: netSelf.y + 40 }, 0);
            const afterBigReconcile = predictor.visual();
            const bigSnapExact =
                Math.hypot(afterBigReconcile.x - (netSelf.x + 420), afterBigReconcile.y - (netSelf.y + 40)) < 1e-9;

            predictor.reconcile(
                { ...netSelf, x: netSelf.x + 25, y: netSelf.y - 25, teleportSeq: netSelf.teleportSeq + 1 },
                0
            );
            const afterTeleport = predictor.visual();
            const teleportSnapExact =
                Math.hypot(afterTeleport.x - (netSelf.x + 25), afterTeleport.y - (netSelf.y - 25)) < 1e-9 &&
                predictor.renderOffset.x === 0 &&
                predictor.renderOffset.y === 0;

            predictor.snapTo(netSelf.x, netSelf.y);
            predictor.reconcile(netSelf, 0);
            return {
                maxLocalExcursion,
                bigSnapExact,
                teleportSnapExact,
                renderFinite: Number.isFinite(predictor.visual().x)
            };
        },
        { shapes: colliders, worldSize: WORLD_SIZE }
    );
    expect(predictorResult.renderFinite).toBe(true);
    expect(predictorResult.bigSnapExact, 'Расхождение > 150 px делает точный снап к серверной точке').toBe(true);
    expect(predictorResult.teleportSnapExact, 'Смена teleportSeq делает снап без renderOffset').toBe(true);

    await waitBrowserMs(page, 300);
    const serverAfter = await requireSelf(page);
    const serverDrift = Math.hypot(serverAfter.x - physicsCheck.selfX, serverAfter.y - physicsCheck.selfY);
    expect(
        serverDrift,
        'Серверная позиция не сдрейфовала от локальных скачков предсказания (дрейф ≤ 150 px)'
    ).toBeLessThanOrEqual(150);

    expectNoErrors(errors);
});

test('Дэш по Space в браузере: сервер выполняет рывок, предиктор не возвращает героя назад и сходится с self', async ({
    page,
    errors
}) => {
    await openAndWaitReady(page);
    await waitBrowserMs(page, 400);

    const before = await requireSelf(page);
    await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const samples: Array<{ t: number; vx: number; vy: number; sx: number; sy: number }> = [];
        (window as unknown as { dashSamples: typeof samples }).dashSamples = samples;
        const t0 = performance.now();
        const step = (): void => {
            const v = gs.localHero.predictor.visual();
            const s = gs.network.self;
            samples.push({ t: performance.now() - t0, vx: v.x, vy: v.y, sx: s ? s.x : NaN, sy: s ? s.y : NaN });
            if (performance.now() - t0 < 900) requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    });

    // A clear corridor left from any initial spawn is guaranteed to x = 215 (a ~800 px displacement stays inside it).
    await page.keyboard.down('KeyA');
    await tapKey(page, 'Space');
    await waitBrowserMs(page, 280);
    await page.keyboard.up('KeyA');
    await waitBrowserMs(page, 600);

    const samples = await page.evaluate(
        () =>
            (
                window as unknown as {
                    dashSamples: Array<{ t: number; vx: number; vy: number; sx: number; sy: number }>;
                }
            ).dashSamples
    );
    expect(samples.length).toBeGreaterThan(10);

    const startX = before.x;
    const minServerX = Math.min(...samples.map((s) => s.sx).filter(Number.isFinite), startX);
    const serverLeftTravel = startX - minServerX;

    let maxRightBackstepPx = 0;
    for (let i = 1; i < samples.length; i++) {
        const stepRight = samples[i]!.vx - samples[i - 1]!.vx;
        if (stepRight > maxRightBackstepPx) maxRightBackstepPx = stepRight;
    }
    const last = samples[samples.length - 1]!;
    const settledErr = Math.hypot(last.vx - last.sx, last.vy - last.sy);

    expect(
        serverLeftTravel,
        `сервер реально выполнил рывок влево (~750 px), сдвиг=${serverLeftTravel.toFixed(1)}`
    ).toBeGreaterThan(700);
    expect(
        maxRightBackstepPx,
        `предиктор не делает шаг назад (вправо) во время/после рывка, макс. шаг назад=${maxRightBackstepPx.toFixed(1)} px`
    ).toBeLessThan(60);
    expect(
        settledErr,
        `после рывка visual сходится к серверному self, ошибка=${settledErr.toFixed(1)} px`
    ).toBeLessThan(25);

    expectNoErrors(errors);
});

test('5. Атласы, анимация взрыва (25 кадров) и неизменность центра getBounds()', async ({ page, errors }) => {
    await openAndWaitReady(page);

    const beforeRestart = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const tex = game.textures.get('explosion');
        const anim = game.anims.get('explosion');
        if (!anim) throw new Error('Анимация explosion не создана');
        (window as unknown as { __explosionAnimRef?: unknown })['__explosionAnimRef'] = anim;
        return {
            frameTotal: tex.frameTotal,
            animFramesLength: anim.frames.length,
            firstFrameName: anim.frames[0] ? String(anim.frames[0].frame.name) : null
        };
    });
    expect(beforeRestart.frameTotal).toBe(26);
    expect(beforeRestart.animFramesLength).toBe(25);
    expect(beforeRestart.firstFrameName).toBe('explosion_1');

    // Restarting the scene must not recreate the global explosion animation.
    await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        game.scene.getScene('GameScene').scene.restart();
    });
    await page.evaluate(
        () =>
            new Promise<void>((resolve) => {
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            })
    );
    await expect
        .poll(
            async () =>
                page.evaluate(() => {
                    const game = window.__GAME__;
                    if (!game) return false;
                    const gs = game.scene.getScene('GameScene') as GameScene;
                    return (
                        game.scene.isActive('GameScene') &&
                        Boolean(gs.localHero && gs.localHero.sprite && gs.localHero.sprite.active && gs.objectViewSync)
                    );
                }),
            { timeout: 10_000 }
        )
        .toBe(true);

    const afterRestart = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const anim = game.anims.get('explosion');
        const w = window as unknown as { __explosionAnimRef?: unknown };
        return {
            sameInstance: Boolean(anim) && anim === w['__explosionAnimRef'],
            framesLength: anim ? anim.frames.length : 0,
            firstFrameName: anim && anim.frames[0] ? String(anim.frames[0].frame.name) : null
        };
    });
    expect(afterRestart.sameInstance, 'anims.get("explosion") остаётся тем же экземпляром после рестарта').toBe(true);
    expect(afterRestart.framesLength).toBe(25);
    expect(afterRestart.firstFrameName).toBe('explosion_1');

    const self = await requireSelf(page);
    const x0 = self.x + 120;
    const y0 = self.y + 60;
    const playback = await page.evaluate(
        ({ px, py }): Promise<{ centers: Array<{ cx: number; cy: number }>; frames: string[] }> => {
            const game = window.__GAME__;
            if (!game) throw new Error('no __GAME__');
            const gs = game.scene.getScene('GameScene') as GameScene;
            return new Promise((resolve) => {
                const sprite = gs.add.sprite(px, py, 'explosion', 'explosion_1');
                const centers: Array<{ cx: number; cy: number }> = [];
                const frames: string[] = [];
                let done = false;
                const finish = (): void => {
                    if (done) return;
                    done = true;
                    clearTimeout(timer);
                    if (sprite.active) sprite.destroy();
                    resolve({ centers, frames });
                };
                const timer = setTimeout(finish, 3000);
                sprite.on('animationupdate', () => {
                    const b = sprite.getBounds();
                    centers.push({ cx: b.x + b.width / 2, cy: b.y + b.height / 2 });
                    frames.push(String(sprite.frame.name));
                });
                sprite.once('animationcomplete', finish);
                sprite.play('explosion');
            });
        },
        { px: x0, py: y0 }
    );

    expect(playback.centers.length, 'Снято не менее 10 кадров во время проигрывания explosion').toBeGreaterThanOrEqual(
        10
    );
    expect(new Set(playback.frames).size, 'Анимация реально прошла разные кадры').toBeGreaterThanOrEqual(10);
    for (const c of playback.centers) {
        expect(
            Math.hypot(c.cx - x0, c.cy - y0),
            'Центр bounds в каждом кадре отклоняется от (x0, y0) не более чем на 5 px'
        ).toBeLessThanOrEqual(5);
    }

    expectNoErrors(errors);
});

test('7. Отсутствие «призрачных» и «воскресающих» пуль (без физических тел)', async ({
    page,
    browser,
    errors
}, testInfo) => {
    test.setTimeout(90_000);
    await scenario7ProjectileViewLifecycle(page, browser, projectBaseURL(testInfo), errors);
});
