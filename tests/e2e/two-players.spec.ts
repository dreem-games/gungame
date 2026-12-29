import { castRay, colliderFromState, muzzlePosition } from '../../shared/geometry.ts';
import { WEAPONS } from '../../shared/weapons.ts';
import { pickSkinVariant } from '../../src/player/heroFrame.ts';
import type { GameScene } from '../../src/scenes/GameScene.ts';

import {
    aimMouseAtWorld,
    expect,
    expectNoErrors,
    foldVisibleObjectsFromWs,
    getVisibleObjects,
    installFlashSpy,
    installSoundSpy,
    openAndWaitReady,
    openSecondPlayer,
    projectBaseURL,
    readFlashCalls,
    readSelf,
    readSoundCalls,
    readWsTrace,
    requireSelf,
    tapKey,
    test,
    waitBrowserMs,
    waitForPlayersWithin
} from './fixtures.ts';

test('6. Чужой выстрел слышен, даёт вспышку и снаряд виден второму игроку', async ({
    page,
    browser,
    errors
}, testInfo) => {
    test.setTimeout(90_000);
    const second = await openSecondPlayer(browser, projectBaseURL(testInfo));
    const page2 = second.page;
    try {
        await Promise.all([openAndWaitReady(page), openAndWaitReady(page2)]);
        await waitForPlayersWithin(page, page2, 600, 50_000);
        await expect
            .poll(
                async () => {
                    const [a, b] = await Promise.all([requireSelf(page), requireSelf(page2)]);
                    return Math.hypot(a.x - b.x, a.y - b.y);
                },
                { timeout: 5000, message: 'Координаты self второго игрока в пределах 800 px от первого' }
            )
            .toBeLessThanOrEqual(800);

        await installSoundSpy(page2);
        await installFlashSpy(page2);

        // Стрелок переключается на автомат (AR) — звук WEAPONS.assaultRifle.sound === 'smg_shot_sound'.
        await tapKey(page, 'Digit2');
        await expect
            .poll(
                async () => {
                    const s = await readSelf(page);
                    return s?.weaponId === 'assaultRifle' && s.switchRemainingMs === 0;
                },
                { timeout: 8000 }
            )
            .toBe(true);

        const p1Id = (await requireSelf(page)).id;
        // Гарантия «p1 и дуло p1 на экране page2»: дуло в пределах hypot(116, 36) ≈ 121.5 px от корпуса p1,
        // поэтому при внутреннем отступе корпуса 80 px от worldView любое дуло лежит внутри worldView (+pad 200) ещё с запасом ~158.5 px.
        // Смещения offsets шпионов снимаем только ПОСЛЕ этого предусловия, исключая фазу сближения и доворот камеры.
        await expect
            .poll(
                async () => {
                    const p1s = await requireSelf(page);
                    return page2.evaluate(
                        ({ pid, x1, y1 }) => {
                            const game = window.__GAME__;
                            if (!game) return false;
                            const gs = game.scene.getScene('GameScene') as GameScene;
                            const s2 = gs.network.self;
                            if (!s2) return false;
                            const cam = gs.cameras.main;
                            cam.preRender();
                            const wv = cam.worldView;
                            if (!(wv.width > 0 && wv.height > 0)) return false;
                            const inner = 80;
                            const inInnerView = (x: number, y: number): boolean =>
                                x >= wv.x + inner &&
                                x <= wv.x + wv.width - inner &&
                                y >= wv.y + inner &&
                                y <= wv.y + wv.height - inner;
                            const r1 = gs.network.getRemotePlayers(gs.network.getNowMs()).find((r) => r.id === pid);
                            if (!r1) return false;
                            const dist = Math.hypot(x1 - s2.x, y1 - s2.y);
                            return (
                                dist <= 800 &&
                                Math.hypot(r1.x - s2.x, r1.y - s2.y) <= 800 &&
                                inInnerView(x1, y1) &&
                                inInnerView(r1.x, r1.y)
                            );
                        },
                        { pid: p1Id, x1: p1s.x, y1: p1s.y }
                    );
                },
                { timeout: 8000, message: 'На page2 камера стабилизировалась: p1 и дуло внутри экрана, dist <= 800' }
            )
            .toBe(true);

        const soundOffset = (await readSoundCalls(page2)).length;
        const flashOffset = (await readFlashCalls(page2)).length;

        const sawProjectilesInViewsOnP2 = await page2.evaluate(() => {
            const game = window.__GAME__;
            if (!game) return false;
            const gs = game.scene.getScene('GameScene') as GameScene;
            (window as unknown as { __sawProjViews?: boolean })['__sawProjViews'] = false;
            gs.events.on('postupdate', () => {
                const w = window as unknown as { __sawProjViews?: boolean };
                if (w['__sawProjViews']) return;
                for (const o of gs.network.getVisibleObjects()) {
                    if (o.type === 'projectile' && gs.objectViews.has(o.id)) {
                        w['__sawProjViews'] = true;
                        return;
                    }
                }
            });
            return true;
        });
        expect(sawProjectilesInViewsOnP2).toBe(true);

        try {
            const t1 = await requireSelf(page2);
            await aimMouseAtWorld(page, t1.x, t1.y);
            await page.mouse.down();

            await expect
                .poll(
                    async () => {
                        const calls = (await readSoundCalls(page2)).slice(soundOffset);
                        return calls.some((c) => c.key === WEAPONS.assaultRifle.sound);
                    },
                    { timeout: 8000, message: 'На клиенте p2 прозвучал звук выстрела оружия p1' }
                )
                .toBe(true);

            await waitBrowserMs(page, 1500);
            const t1Again = await requireSelf(page2);
            await aimMouseAtWorld(page, t1Again.x, t1Again.y);
            await waitBrowserMs(page, 800);
        } finally {
            await page.mouse.up();
        }

        const shotSoundName = WEAPONS.assaultRifle.sound;
        const heardSounds = (await readSoundCalls(page2)).slice(soundOffset);
        const matchingSounds = heardSounds.filter((c) => c.key === shotSoundName);
        expect(shotSoundName).toBe('smg_shot_sound');
        expect(matchingSounds.length).toBeGreaterThan(0);
        for (const c of matchingSounds) {
            expect(c.volume).toBeGreaterThan(0);
            expect(c.volume).toBeLessThanOrEqual(1);
        }

        const flashes = (await readFlashCalls(page2)).slice(flashOffset);
        expect(flashes.length, 'Шпион flashManager зафиксировал вспышки от чужих выстрелов').toBeGreaterThan(0);
        const p1Now = await requireSelf(page);
        const nearFlashes = flashes.filter(
            (f) => Math.hypot(f.x - p1Now.x, f.y - p1Now.y) < 400 && f.radius === WEAPONS.assaultRifle.flashRadius
        );
        expect(nearFlashes.length, 'Вспышка создана в позиции дула игрока p1 с радиусом оружия AR').toBeGreaterThan(0);

        // Чужой спрайт на p2 — обычный герой: alpha = 1, без голубого tint.
        await expect
            .poll(
                async () =>
                    page2.evaluate((pid) => {
                        const game = window.__GAME__;
                        if (!game) return null;
                        const gs = game.scene.getScene('GameScene') as GameScene;
                        const s = gs.remoteSprites.get(pid);
                        if (!s) return null;
                        return {
                            alpha: s.alpha,
                            isTinted: s.isTinted,
                            tintTopLeft: s.tintTopLeft,
                            frameName: String(s.frame.name)
                        };
                    }, p1Id),
                { timeout: 8000, message: 'Удалённый спрайт p1 появился в remoteSprites у p2' }
            )
            .not.toBeNull();
        const remoteInfo = await page2.evaluate((pid) => {
            const game = window.__GAME__;
            if (!game) return null;
            const gs = game.scene.getScene('GameScene') as GameScene;
            const s = gs.remoteSprites.get(pid);
            return s
                ? { alpha: s.alpha, isTinted: s.isTinted, tintTopLeft: s.tintTopLeft, frameName: String(s.frame.name) }
                : null;
        }, p1Id);
        expect(remoteInfo).not.toBeNull();
        expect(remoteInfo?.alpha).toBe(1);
        expect(remoteInfo?.isTinted).toBe(false);
        expect(remoteInfo?.tintTopLeft).toBe(0xffffff);
        expect(remoteInfo?.frameName).toBe(pickSkinVariant(p1Id) === 1 ? 'hero_m' : 'hero');

        await expect
            .poll(
                async () => {
                    const alreadySeen = await page2.evaluate(
                        () => (window as unknown as { __sawProjViews?: boolean })['__sawProjViews'] === true
                    );
                    if (alreadySeen) return true;
                    const s = await requireSelf(page);
                    const objsNow = await getVisibleObjects(page);
                    const shapes = objsNow.map((o) => colliderFromState(o)).filter((c) => c !== null);
                    const p2 = await requireSelf(page2);
                    const toP2 = Math.atan2(p2.y - s.y, p2.x - s.x);
                    let bestAngle: number | null = null;
                    let bestScore = -1;
                    for (let i = 0; i < 32; i++) {
                        const a = (i * Math.PI) / 16;
                        const diff = Math.abs(Math.atan2(Math.sin(a - toP2), Math.cos(a - toP2)));
                        if (diff > 0.7) continue;
                        const m = muzzlePosition(s.x, s.y, a);
                        const d = castRay(m.x, m.y, Math.cos(a), Math.sin(a), 1200, shapes, 24).dist;
                        const score = Math.min(d, 1000) - 300 * diff;
                        if (score > bestScore) {
                            bestScore = score;
                            bestAngle = a;
                        }
                    }
                    if (bestAngle === null || bestScore < 420) return false;
                    const cur = await requireSelf(page);
                    const mAim = muzzlePosition(cur.x, cur.y, bestAngle);
                    await aimMouseAtWorld(page, mAim.x + Math.cos(bestAngle) * 350, mAim.y + Math.sin(bestAngle) * 350);
                    await page.mouse.down();
                    await waitBrowserMs(page, 500);
                    await page.mouse.up();
                    return page2.evaluate(
                        () => (window as unknown as { __sawProjViews?: boolean })['__sawProjViews'] === true
                    );
                },
                { timeout: 20_000, intervals: [100, 200] }
            )
            .toBe(true);

        // 3.5 с — время жизни снаряда с запасом; после него «призрачных» спрайтов остаться не должно.
        await waitBrowserMs(page2, 3500);
        await expect
            .poll(
                async () => {
                    const client = await page2.evaluate(() => {
                        const game = window.__GAME__;
                        if (!game) throw new Error('no __GAME__');
                        const gs = game.scene.getScene('GameScene') as GameScene;
                        const viewProj: string[] = [];
                        const netProj: string[] = [];
                        let ghosts = 0;
                        const netIds = new Set(gs.network.getVisibleObjects().map((o) => o.id));
                        for (const [id, view] of gs.objectViews) {
                            if (!netIds.has(id)) ghosts += 1;
                            if (view.getData('objType') === 'projectile') viewProj.push(id);
                        }
                        for (const o of gs.network.getVisibleObjects()) if (o.type === 'projectile') netProj.push(o.id);
                        return { viewProj: viewProj.toSorted(), netProj: netProj.toSorted(), ghosts };
                    });
                    const wsProj = [...foldVisibleObjectsFromWs((await readWsTrace(page2)).received).values()]
                        .filter((o) => o.type === 'projectile')
                        .map((o) => o.id)
                        .toSorted();
                    return (
                        client.ghosts === 0 &&
                        client.viewProj.join(',') === client.netProj.join(',') &&
                        client.viewProj.join(',') === wsProj.join(',')
                    );
                },
                { timeout: 5000, message: 'Через 3.5 с на p2 нет призрачных спрайтов пуль (view === network === WS)' }
            )
            .toBe(true);

        expectNoErrors(errors);
        expectNoErrors(second.errors);
    } finally {
        await second.context.close();
    }
});
