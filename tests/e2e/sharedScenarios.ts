// oxlint-disable no-await-in-loop
// Sweeping bursts and successive shot-exchange checks run strictly in time order.
import { expect } from '@playwright/test';
import type { Browser, Page, WebSocketRoute } from '@playwright/test';

import { computeOverlayState } from '../../shared/overlayText.ts';
import type { ObjectState } from '../../shared/protocol.ts';
import { WEAPONS } from '../../shared/weapons.ts';
import type { GameScene } from '../../src/scenes/GameScene.ts';
import type { UIScene } from '../../src/scenes/UIScene.ts';

import {
    aimMouseAtWorld,
    expectNoErrors,
    foldVisibleObjectsFromWs,
    isObjectStateLike,
    openAndWaitReady,
    openSecondPlayer,
    readOverlay,
    readSelf,
    readTokenStorage,
    readUiFields,
    readWsTrace,
    requireSelf,
    tapKey,
    waitBrowserMs,
    waitForPlayersWithin
} from './fixtures.ts';
import type { TrafficLog } from './fixtures.ts';

async function isDevHookAvailable(page: Page): Promise<boolean> {
    return page.evaluate(() => Boolean(window.__GAME__));
}

async function assertCanvasRenders(page: Page): Promise<void> {
    const canvas = page.locator('#game-container canvas');
    await expect(canvas).toHaveCount(1);
    await expect(canvas).toBeVisible();
    // A detailed scene with grass, objects and HUD compresses to a noticeably larger PNG than a solid-color placeholder.
    const shot = await page.screenshot();
    expect(shot.byteLength, 'Скриншот игрового canvas не должен быть однотонным').toBeGreaterThan(12_000);
}

function lastSnapshotTick(frames: readonly Record<string, unknown>[]): number {
    for (let i = frames.length - 1; i >= 0; i--) {
        const f = frames[i];
        if (f && f.type === 'snapshot' && typeof f.tick === 'number') return f.tick;
    }
    return 0;
}

export async function scenario1WelcomeAndCleanStart(page: Page, errors: string[]): Promise<void> {
    const self = await openAndWaitReady(page, 10_000);
    expect(self.hp).toBe(100);
    expect(self.isDead).toBe(false);

    const trace = await readWsTrace(page);
    const welcome = trace.received.find((m) => m.type === 'welcome');
    expect(welcome, 'Получен кадр welcome').toBeDefined();
    expect(welcome?.id).toBe(self.id);
    expect(
        trace.received.some((m) => m.type === 'snapshot' && m.baseline === true),
        'Получен первый baseline-снимок'
    ).toBe(true);

    const dev = await isDevHookAvailable(page);
    if (dev) {
        const ready = await page.evaluate(() => {
            const game = window.__GAME__;
            if (!game) return false;
            const gs = game.scene.getScene('GameScene') as GameScene;
            return gs.network.isReady() && game.scene.isActive('GameScene') && game.scene.isActive('UIScene');
        });
        expect(ready).toBe(true);
        await expect
            .poll(async () => (await readOverlay(page))?.visible, { timeout: 5000, message: 'Overlay скрыт на ready' })
            .toBe(false);
        const overlay = await readOverlay(page);
        expect(overlay?.text ?? '').toBe('');
        expect(overlay?.bgVisible).toBe(false);
        await assertCanvasRenders(page);
    } else {
        expect(await page.evaluate(() => window.__GAME__ === undefined)).toBe(true);
        expect(await readTokenStorage(page)).not.toBeNull();
        const idFromWelcome = typeof welcome?.id === 'string' ? welcome.id : null;
        expect(idFromWelcome).toBe(self.id);
        const tick0 = lastSnapshotTick(trace.received);
        await expect
            .poll(async () => lastSnapshotTick((await readWsTrace(page)).received), {
                timeout: 5000,
                message: 'Снапшоты продолжают приходить после baseline'
            })
            .toBeGreaterThan(tick0);
        await assertCanvasRenders(page);
    }
    expectNoErrors(errors);
}

export async function scenario2HudAndOrbitron(page: Page, errors: string[]): Promise<void> {
    await openAndWaitReady(page);
    const fontLoaded = await page.evaluate(() => document.fonts.check('28px Orbitron'));
    expect(fontLoaded, 'Шрифт Orbitron 28px загружен и доступен document.fonts.check').toBe(true);

    const dev = await isDevHookAvailable(page);
    if (dev) {
        const named = await page.evaluate(() => {
            const game = window.__GAME__;
            if (!game) return null;
            const ui = game.scene.getScene('UIScene') as UIScene;
            const names = ['weaponIcon', 'ammoText', 'healthBar', 'staminaBar'];
            return names.map((n) => {
                const obj = ui.children.getByName(n);
                return {
                    name: n,
                    found: obj !== null,
                    visible: obj ? Boolean((obj as { visible?: boolean }).visible) : false
                };
            });
        });
        expect(named).not.toBeNull();
        for (const entry of named ?? []) {
            expect(entry.found, `UIScene.getByName('${entry.name}')`).toBe(true);
            expect(entry.visible, `${entry.name} видим`).toBe(true);
        }

        const ui = await readUiFields(page);
        expect(ui).not.toBeNull();
        if (!ui) throw new Error('UIScene не вернула поля HUD');
        expect(ui.iconTexture).toBe('guns');
        expect(ui.iconVisible).toBe(true);
        const iconRatio = ui.iconDisplayWidth / ui.iconDisplayHeight;
        const frameRatio = ui.frameWidth / ui.frameHeight;
        expect(
            Math.abs(iconRatio / frameRatio - 1),
            'Пропорция иконки совпадает с кадром в пределах 2%'
        ).toBeLessThanOrEqual(0.02);
        expect(ui.iconDisplayWidth, 'Ширина иконки вписана в бокс 140 px').toBeLessThanOrEqual(141);
        expect(ui.iconDisplayHeight, 'Высота иконки вписана в бокс 44 px').toBeLessThanOrEqual(45);
        expect(ui.iconDisplayWidth).toBeGreaterThan(0);
        expect(ui.ammoFont).toContain('Orbitron');
        expect(ui.healthVisible).toBe(true);
        expect(ui.staminaVisible).toBe(true);

        const self = await requireSelf(page);
        expect(ui.ammoText).toBe(`${self.ammo} / ∞`);
        expect(self.ammo).toBe(WEAPONS[self.weaponId].maxAmmo);
        expect(ui.healthScaleX).toBeCloseTo(self.hp / 100, 5);
    } else {
        const self = await requireSelf(page);
        expect(self.ammo).toBe(WEAPONS[self.weaponId].maxAmmo);
        expect(self.hp).toBe(100);
        await assertCanvasRenders(page);
    }
    expectNoErrors(errors);
}

async function aimAtOther(page: Page, targetX: number, targetY: number): Promise<void> {
    await aimMouseAtWorld(page, targetX, targetY);
}

export async function scenario7ProjectileViewLifecycle(
    page: Page,
    browser: Browser,
    baseURL: string,
    errors: string[]
): Promise<void> {
    const second = await openSecondPlayer(browser, baseURL);
    const page2 = second.page;
    try {
        const [self1, self2] = await Promise.all([openAndWaitReady(page), openAndWaitReady(page2)]);
        const id1 = self1.id;
        const id2 = self2.id;
        expect(id1).not.toBe(id2);

        await waitForPlayersWithin(page, page2, 800, 50_000);

        // Switch both to the assault rifle with real keyboard input for a dense stream of projectiles.
        await tapKey(page, 'Digit2');
        await tapKey(page2, 'Digit2');
        await expect
            .poll(
                async () => {
                    const [a, b] = await Promise.all([readSelf(page), readSelf(page2)]);
                    return a?.weaponId === 'assaultRifle' && b?.weaponId === 'assaultRifle';
                },
                { timeout: 8000 }
            )
            .toBe(true);
        await expect
            .poll(
                async () => {
                    const a = await readSelf(page);
                    return a && a.switchRemainingMs === 0;
                },
                { timeout: 5000 }
            )
            .toBe(true);

        const dev = await isDevHookAvailable(page);
        if (dev) {
            await page.evaluate(() => {
                interface Audit {
                    frames: number;
                    viewSetMismatches: number;
                    bodyViolations: number;
                    objTypeMismatches: number;
                    maxSimultaneousViews: number;
                    distinctViewedIds: string[];
                    stop: () => void;
                }
                const game = window.__GAME__;
                if (!game) throw new Error('no __GAME__');
                const gs = game.scene.getScene('GameScene') as GameScene;
                const state: Audit = {
                    frames: 0,
                    viewSetMismatches: 0,
                    bodyViolations: 0,
                    objTypeMismatches: 0,
                    maxSimultaneousViews: 0,
                    distinctViewedIds: [],
                    stop: () => undefined
                };
                const distinct = new Set<string>();
                const handler = (): void => {
                    state.frames += 1;
                    const netObjects = gs.network.getVisibleObjects();
                    const stateById = new Map<string, ObjectState>();
                    const netProjIds: string[] = [];
                    for (const o of netObjects) {
                        stateById.set(o.id, o);
                        if (o.type === 'projectile') netProjIds.push(o.id);
                    }
                    const viewProjIds: string[] = [];
                    let projCount = 0;
                    for (const [id, view] of gs.objectViews) {
                        const body = (view as unknown as { body?: unknown }).body;
                        if (body !== undefined && body !== null) state.bodyViolations += 1;
                        const st = stateById.get(id);
                        if (!st) {
                            state.viewSetMismatches += 1;
                            continue;
                        }
                        if (view.getData('objType') !== st.type) state.objTypeMismatches += 1;
                        if (view.getData('objType') === 'projectile') {
                            viewProjIds.push(id);
                            projCount += 1;
                            if (!distinct.has(id)) {
                                distinct.add(id);
                                state.distinctViewedIds.push(id);
                            }
                        }
                    }
                    const netSorted = netProjIds.toSorted();
                    const viewSorted = viewProjIds.toSorted();
                    if (netSorted.join(',') !== viewSorted.join(',')) state.viewSetMismatches += 1;
                    if (projCount > state.maxSimultaneousViews) state.maxSimultaneousViews = projCount;
                };
                gs.events.on('postupdate', handler);
                state.stop = () => gs.events.off('postupdate', handler);
                (window as unknown as { __projAudit?: Audit })['__projAudit'] = state;
            });

            const fireBoth = async (durationMs: number): Promise<void> => {
                try {
                    const [s1, s2] = await Promise.all([requireSelf(page), requireSelf(page2)]);
                    await aimAtOther(page, s2.x, s2.y);
                    await aimAtOther(page2, s1.x, s1.y);
                    await page.mouse.down();
                    await page2.mouse.down();
                    // A small ±0.7 rad sweep around the line to the second player lets projectiles travel
                    // through windows and gaps too, rather than only hitting the nearest crate.
                    const base12 = Math.atan2(s2.y - s1.y, s2.x - s1.x);
                    const base21 = Math.atan2(s1.y - s2.y, s1.x - s2.x);
                    const offsets = [-1.5, -1.0, -0.5, 0, 0.5, 1.0, 1.5];
                    for (const off of offsets) {
                        await Promise.all([
                            aimAtOther(
                                page,
                                s1.x + Math.cos(base12 + off) * 1400,
                                s1.y + Math.sin(base12 + off) * 1400
                            ),
                            aimAtOther(
                                page2,
                                s2.x + Math.cos(base21 - off) * 1400,
                                s2.y + Math.sin(base21 - off) * 1400
                            )
                        ]);
                        await waitBrowserMs(page, Math.max(80, Math.floor(durationMs / offsets.length)));
                    }
                } finally {
                    await Promise.all([page.mouse.up(), page2.mouse.up()]);
                }
            };
            await fireBoth(2100);

            // Projectiles sometimes spawn and hit crates/walls between players; check the set at this instant.
            const duringBurst = await page.evaluate(() => {
                const audit = (window as unknown as { __projAudit?: { maxSimultaneousViews: number } })['__projAudit'];
                return audit ? audit.maxSimultaneousViews : 0;
            });
            expect(duringBurst, 'Во время обмена выстрелами клиент реально отображал снаряды').toBeGreaterThan(0);

            await fireBoth(1500);

            // 3.5 s covers bullet lifetime (3 s) with margin; this duration is part of the ghost-prevention check.
            await waitBrowserMs(page, 3500);

            const audit = await page.evaluate(() => {
                const holder = window as unknown as {
                    __projAudit?: {
                        frames: number;
                        viewSetMismatches: number;
                        bodyViolations: number;
                        objTypeMismatches: number;
                        maxSimultaneousViews: number;
                        distinctViewedIds: string[];
                        stop: () => void;
                    };
                };
                const a = holder['__projAudit'];
                if (!a) throw new Error('Audit не был запущен');
                a.stop();
                return {
                    frames: a.frames,
                    viewSetMismatches: a.viewSetMismatches,
                    bodyViolations: a.bodyViolations,
                    objTypeMismatches: a.objTypeMismatches,
                    maxSimultaneousViews: a.maxSimultaneousViews,
                    distinctViewedCount: a.distinctViewedIds.length
                };
            });
            expect(audit.frames).toBeGreaterThan(100);
            expect(audit.maxSimultaneousViews).toBeGreaterThan(1);
            expect(audit.distinctViewedCount).toBeGreaterThan(4);
            expect(audit.viewSetMismatches, 'Множества спрайтов снарядов и объектов с сервера равны каждый кадр').toBe(
                0
            );
            expect(audit.bodyViolations, 'Ни у одного view объекта нет физического тела').toBe(0);
            expect(audit.objTypeMismatches).toBe(0);

            await expect
                .poll(
                    async () => {
                        const clientSets = await page.evaluate(() => {
                            const game = window.__GAME__;
                            if (!game) throw new Error('no __GAME__');
                            const gs = game.scene.getScene('GameScene') as GameScene;
                            const viewProj: string[] = [];
                            const netProj: string[] = [];
                            const viewAll: string[] = [];
                            const netAll: string[] = [];
                            for (const [id, view] of gs.objectViews) {
                                viewAll.push(id);
                                if (view.getData('objType') === 'projectile') viewProj.push(id);
                            }
                            for (const o of gs.network.getVisibleObjects()) {
                                netAll.push(o.id);
                                if (o.type === 'projectile') netProj.push(o.id);
                            }
                            const viewProjS = viewProj.toSorted();
                            const netProjS = netProj.toSorted();
                            const viewAllS = viewAll.toSorted();
                            const netAllS = netAll.toSorted();
                            const sysMatter = (gs.sys as unknown as Record<string, unknown>).matter;
                            return {
                                viewProj: viewProjS,
                                netProj: netProjS,
                                allEqual: viewAllS.join(',') === netAllS.join(','),
                                matterAbsent: sysMatter === undefined
                            };
                        });
                        const wsMap = foldVisibleObjectsFromWs((await readWsTrace(page)).received);
                        const wsProj = [...wsMap.values()]
                            .filter((o) => o.type === 'projectile')
                            .map((o) => o.id)
                            .toSorted();
                        return (
                            clientSets.allEqual &&
                            clientSets.matterAbsent &&
                            clientSets.viewProj.join(',') === clientSets.netProj.join(',') &&
                            clientSets.netProj.join(',') === wsProj.join(',')
                        );
                    },
                    { timeout: 5000, message: 'После TTL множества пуль совпадают: view === network === WS-поток' }
                )
                .toBe(true);
        } else {
            const dev2 = await page2.evaluate(() => Boolean(window.__GAME__));
            expect(dev2).toBe(false);

            const fireWithFan = async (
                shooter: Page,
                targetPos: { x: number; y: number },
                ms: number
            ): Promise<void> => {
                try {
                    const s = await requireSelf(shooter);
                    const base = Math.atan2(targetPos.y - s.y, targetPos.x - s.x);
                    await shooter.mouse.down();
                    for (const off of [-0.6, -0.2, 0.2, 0.6]) {
                        await aimAtOther(shooter, s.x + Math.cos(base + off) * 600, s.y + Math.sin(base + off) * 600);
                        await waitBrowserMs(shooter, Math.max(120, Math.floor(ms / 4)));
                    }
                } finally {
                    await shooter.mouse.up();
                }
            };
            const t2pos = await requireSelf(page2);
            await fireWithFan(page, t2pos, 1100);
            const t1pos = await requireSelf(page);
            await fireWithFan(page2, t1pos, 1100);

            const trace2BeforeTtl = await readWsTrace(page);
            const projIdsInStream = new Set<string>();
            for (const frame of trace2BeforeTtl.received) {
                if (frame.type !== 'snapshot' || !Array.isArray(frame.objects)) continue;
                for (const item of frame.objects) {
                    if (isObjectStateLike(item) && item.type === 'projectile') projIdsInStream.add(item.id);
                }
            }
            expect(
                projIdsInStream.size,
                'В WS-потоке prod-игры реально присутствовали серверные снаряды'
            ).toBeGreaterThan(2);

            await waitBrowserMs(page, 3500);

            // Check delta stream integrity: projectiles removed by the server do not "resurrect" and are absent from the current set.
            const trace2 = await readWsTrace(page);
            const removedIdsOrder: string[] = [];
            const seenRemoval = new Set<string>();
            const resurrected: string[] = [];
            for (const frame of trace2.received) {
                if (frame.type !== 'snapshot') continue;
                if (Array.isArray(frame.removedObjects)) {
                    for (const id of frame.removedObjects) {
                        if (typeof id !== 'string' || !projIdsInStream.has(id) || seenRemoval.has(id)) continue;
                        seenRemoval.add(id);
                        removedIdsOrder.push(id);
                    }
                }
                if (Array.isArray(frame.objects)) {
                    for (const item of frame.objects) {
                        if (isObjectStateLike(item) && seenRemoval.has(item.id)) resurrected.push(item.id);
                    }
                }
            }
            expect(resurrected, 'ID удалённого снаряда не появляются повторно в потоке objects').toEqual([]);
            expect(seenRemoval.size, 'Сервер удалил часть снарядов после их рождения').toBeGreaterThan(0);
            const finalMap = foldVisibleObjectsFromWs(trace2.received);
            for (const id of removedIdsOrder) expect(finalMap.has(id)).toBe(false);
            expect(lastSnapshotTick(trace2.received)).toBeGreaterThan(0);
            await assertCanvasRenders(page);
        }

        expectNoErrors(errors);
        expectNoErrors(second.errors);
    } finally {
        await second.context.close();
    }
}

function wsRouteMatch(url: URL): boolean {
    return url.pathname.endsWith('/ws');
}

export async function scenario12ProtocolGarbageResilience(page: Page, errors: string[]): Promise<void> {
    const routeBox: { ws: WebSocketRoute | null } = { ws: null };
    await page.routeWebSocket(wsRouteMatch, (ws) => {
        const server = ws.connectToServer();
        routeBox.ws = ws;
        ws.onMessage((message) => server.send(message));
        server.onMessage((message) => ws.send(message));
    });

    const initialSelf = await openAndWaitReady(page);
    const trace0 = await readWsTrace(page);
    const welcome = trace0.received.find((m) => m.type === 'welcome');
    expect(welcome).toBeDefined();
    const idBefore = typeof welcome?.id === 'string' ? welcome.id : initialSelf.id;
    const tokenBeforeStorage = await readTokenStorage(page);
    expect(tokenBeforeStorage).not.toBeNull();

    // With dynamic viewRadius the first baseline (2715) exceeds the calculated worldView radius: wait for AOI to stabilize
    // so the test checks atomic rejection of injected removedObjects, not normal removal under the new radius.
    let prevObjectIds = '';
    let folded = foldVisibleObjectsFromWs(trace0.received);
    await expect
        .poll(
            async () => {
                const t = await readWsTrace(page);
                folded = foldVisibleObjectsFromWs(t.received);
                const ids = [...folded.keys()].toSorted().join(',');
                const stable = ids.length > 0 && ids === prevObjectIds;
                prevObjectIds = ids;
                return stable;
            },
            { timeout: 10_000, intervals: [250, 300] }
        )
        .toBe(true);
    const box = [...folded.values()].find((o) => o.type === 'box');
    expect(box, 'В установившемся видимом наборе есть ящик для проверки атомарности отбрасывания кадра').toBeDefined();
    const boxId = box ? box.id : '';

    await page.evaluate(() => {
        (window as unknown as { __marker12?: string })['__marker12'] = 'alive';
    });

    const devBefore = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return null;
        const gs = game.scene.getScene('GameScene') as GameScene;
        return {
            dropped: gs.network.droppedMessages,
            welcomeCount: gs.network.welcomeCount,
            token: gs.network.sessionToken,
            objectsSize: gs.network.objects.size
        };
    });

    const tickBeforeInject = lastSnapshotTick(trace0.received);
    const recvCountBeforeInject = trace0.received.length;
    const selfPayload = { ...initialSelf };
    const garbageFrames: string[] = [
        JSON.stringify({
            v: 3,
            type: 'snapshot',
            baseline: false,
            tick: 999_991,
            serverTimeMs: 1,
            self: selfPayload,
            players: [null],
            objects: [],
            removedPlayers: [],
            removedObjects: boxId ? [boxId] : [],
            events: []
        }),
        JSON.stringify({
            v: 3,
            type: 'snapshot',
            baseline: false,
            tick: 999_992,
            serverTimeMs: 1,
            self: selfPayload,
            players: [],
            objects: [{ id: 1, x: 'abc' }],
            removedPlayers: [],
            removedObjects: boxId ? [boxId] : [],
            events: []
        }),
        '{"v":3,"type":"snapshot","baseline":false,"tick":1e999,"serverTimeMs":1,"self":' +
            JSON.stringify(selfPayload) +
            ',"players":[],"objects":[],"removedPlayers":[],"removedObjects":[],"events":[]}',
        '{"v":3,"type":"snapshot","baseline":false,"tick":7,"serverTimeMs":1,"self":{"x":1e999},' +
            '"players":[],"objects":[],"removedPlayers":[],"removedObjects":[],"events":[]}',
        '{"v":3,"type":"snapshot","players":[',
        JSON.stringify({ v: 3, type: 'welcome', id: 'intruder-wrong-id', sessionToken: 'fake_session_token_999' })
    ];

    const rt: WebSocketRoute | null = routeBox.ws;
    if (!rt) throw new Error('WebSocketRoute не захвачен');
    for (const payload of garbageFrames) rt.send(payload);

    // Ordering barrier: after injection, new real snapshots arrive with a higher tick, so the client has parsed prior frames.
    await expect
        .poll(
            async () => {
                const t = await readWsTrace(page);
                const latestTick = lastSnapshotTick(t.received);
                return latestTick > tickBeforeInject && t.received.length >= recvCountBeforeInject + 4;
            },
            { timeout: 5000, message: 'После мусорных кадров продолжают обрабатываться настоящие снапшоты' }
        )
        .toBe(true);

    if (devBefore) {
        await expect
            .poll(
                async () =>
                    page.evaluate(() => {
                        const game = window.__GAME__;
                        if (!game) return -1;
                        const gs = game.scene.getScene('GameScene') as GameScene;
                        return gs.network.droppedMessages;
                    }),
                { timeout: 5000, message: 'Мусорные кадры дошли до парсера клиента и были отклонены валидатором' }
            )
            .toBeGreaterThanOrEqual(devBefore.dropped + 5);

        const afterDev = await page.evaluate(
            ({ expectedBoxId }) => {
                const game = window.__GAME__;
                if (!game) throw new Error('no __GAME__');
                const gs = game.scene.getScene('GameScene') as GameScene;
                const net = gs.network;
                return {
                    playerId: net.playerId,
                    token: net.sessionToken,
                    welcomeCount: net.welcomeCount,
                    isReady: net.isReady(),
                    boxStillInMap: expectedBoxId ? net.objects.has(expectedBoxId) : true,
                    objectsSize: net.objects.size,
                    selfX: net.self ? net.self.x : NaN,
                    selfY: net.self ? net.self.y : NaN
                };
            },
            { expectedBoxId: boxId }
        );
        expect(afterDev.playerId).toBe(idBefore);
        expect(afterDev.token).toBe(devBefore.token);
        expect(afterDev.welcomeCount).toBe(devBefore.welcomeCount);
        expect(afterDev.isReady).toBe(true);
        expect(afterDev.boxStillInMap).toBe(true);
        expect(afterDev.objectsSize).toBeGreaterThan(0);
        expect(Number.isFinite(afterDev.selfX) && Number.isFinite(afterDev.selfY)).toBe(true);
        expect(Math.hypot(afterDev.selfX - initialSelf.x, afterDev.selfY - initialSelf.y)).toBeLessThan(30);

        const loopCheck = await page.evaluate(
            () =>
                new Promise<{ frameDelta: number; marker: string | undefined }>((resolve) => {
                    const game = window.__GAME__;
                    if (!game) throw new Error('no __GAME__');
                    const f0 = game.loop.frame;
                    const t0 = performance.now();
                    const poll = (): void => {
                        if (performance.now() - t0 >= 1000) {
                            resolve({
                                frameDelta: game.loop.frame - f0,
                                marker: (window as unknown as { __marker12?: string })['__marker12']
                            });
                            return;
                        }
                        requestAnimationFrame(poll);
                    };
                    requestAnimationFrame(poll);
                })
        );
        expect(loopCheck.frameDelta).toBeGreaterThan(10);
        expect(loopCheck.marker).toBe('alive');

        await expect.poll(async () => (await readOverlay(page))?.visible, { timeout: 5000 }).toBe(false);
    } else {
        const afterProd = await readSelf(page);
        expect(afterProd).not.toBeNull();
        expect(afterProd?.id).toBe(idBefore);
        expect(Number.isFinite(afterProd?.x ?? NaN) && Number.isFinite(afterProd?.y ?? NaN)).toBe(true);
    }

    // In both dev and prod: session, token and page remain intact, and the socket was not recreated.
    expect(await readTokenStorage(page)).toBe(tokenBeforeStorage);
    const traceMid = await readWsTrace(page);
    expect(traceMid.count).toBe(trace0.count);
    expect(await page.evaluate(() => (window as unknown as { __marker12?: string })['__marker12'])).toBe('alive');
    expectNoErrors(errors);

    // Close 4002 → version-mismatch state, without automatic reconnect and with a prompt to refresh the page.
    const wsCountBefore4002 = traceMid.count;
    await rt.close({ code: 4002, reason: 'test-version-mismatch' });

    if (devBefore) {
        await expect
            .poll(
                async () =>
                    page.evaluate(() => {
                        const game = window.__GAME__;
                        if (!game) return null;
                        const gs = game.scene.getScene('GameScene') as GameScene;
                        return {
                            state: gs.network.connectionState,
                            code: gs.network.lastCloseCode,
                            ready: gs.network.isReady()
                        };
                    }),
                { timeout: 5000 }
            )
            .toEqual({ state: 'version-mismatch', code: 4002, ready: false });
        const expectedText = computeOverlayState({
            state: 'version-mismatch',
            isReady: false,
            isDead: false,
            respawnRemainingMs: 0
        }).text;
        expect(expectedText).toContain('обновите страницу');
        await expect
            .poll(
                async () => {
                    const ov = await readOverlay(page);
                    return ov && ov.visible && ov.text.includes('обновите страницу');
                },
                { timeout: 5000 }
            )
            .toBe(true);
    } else {
        await expect
            .poll(
                async () => {
                    const closes = (await readWsTrace(page)).closes;
                    const token = await readTokenStorage(page);
                    return token === null && closes.length > 0;
                },
                { timeout: 5000, message: 'Клиент prod обработал close 4002 и стёр токен сессии' }
            )
            .toBe(true);
    }

    // 2 s is the observation window for the auto-reconnect prohibition in table 12 (duration is part of the check).
    await waitBrowserMs(page, 2000);
    const traceEnd = await readWsTrace(page);
    expect(traceEnd.count).toBe(wsCountBefore4002);
    expect(await readTokenStorage(page)).toBeNull();
    expect(await page.evaluate(() => (window as unknown as { __marker12?: string })['__marker12'])).toBe('alive');
    expectNoErrors(errors);
}

const SCENARIO_17_AUDIO_KEYS = [
    'rifle_shot_sound',
    'smg_shot_sound',
    'shotgun_shot_sound',
    'reload',
    'empty_gun_shot',
    'barrel_explosion',
    'death',
    'damage_1',
    'damage_2',
    'dash_1',
    'dash_2',
    'zombie_growl',
    'zombie_scream',
    'impact_flesh',
    'impact_metal',
    'impact_wood',
    'impact_concrete',
    'boss_step',
    'boss_dodge',
    'boss_roar',
    'boss_heart_ok',
    'boss_heart_high',
    'boss_heart_fire',
    'robot_step',
    'robot_turn'
] as const;

export async function scenario17AssetsAndViews(page: Page, errors: string[], traffic: TrafficLog): Promise<void> {
    const self = await openAndWaitReady(page);

    // Real gameplay in the same session: shooting and reloading must not initiate unused lazy loads.
    await aimMouseAtWorld(page, self.x, Math.max(300, self.y - 600));
    try {
        await page.mouse.down();
        await expect
            .poll(async () => (await readSelf(page))?.ammo ?? 999, { timeout: 4000 })
            .toBeLessThan(WEAPONS[self.weaponId].maxAmmo);
    } finally {
        await page.mouse.up();
    }
    const ammoAfterShot = (await requireSelf(page)).ammo;
    if (ammoAfterShot < WEAPONS[self.weaponId].maxAmmo) {
        await tapKey(page, 'KeyR');
        await expect
            .poll(async () => (await readSelf(page))?.reloadRemainingMs ?? 0, { timeout: 4000 })
            .toBeGreaterThan(0);
        await expect.poll(async () => (await readSelf(page))?.reloadRemainingMs ?? -1, { timeout: 6000 }).toBe(0);
    }

    const dev = await isDevHookAvailable(page);
    if (dev) {
        // Immediately after joining (before waiting for background decode), the cache already contains 3 critical shots from PreloadScene.
        await expect
            .poll(
                async () =>
                    page.evaluate(() => {
                        const g = window.__GAME__;
                        if (!g || !g.cache?.audio) return false;
                        return ['rifle_shot_sound', 'smg_shot_sound', 'shotgun_shot_sound'].every((k) =>
                            g.cache.audio.exists(k)
                        );
                    }),
                { timeout: 5_000, message: '3 критических выстрела в cache.audio сразу после PreloadScene' }
            )
            .toBe(true);

        // Wait for all 25 SFX AUDIO_KEYS and 2 horde music keys to load in the background before checking audioPresent.
        await expect
            .poll(
                async () =>
                    page.evaluate(
                        (keys: string[]) => {
                            const g = window.__GAME__;
                            if (!g || !g.cache?.audio) return false;
                            return (
                                keys.every((k) => g.cache.audio.exists(k)) &&
                                g.cache.audio.exists('horde_music') &&
                                g.cache.audio.exists('horde_roar')
                            );
                        },
                        [...SCENARIO_17_AUDIO_KEYS]
                    ),
                { timeout: 20_000, message: 'Все 25 SFX AUDIO_KEYS и 2 ключа музыки хорды в game.cache.audio' }
            )
            .toBe(true);

        const cacheCheck = await page.evaluate(
            (audioKeys: string[]) => {
                const game = window.__GAME__;
                if (!game) throw new Error('no __GAME__');
                const atlasKeys = ['hero', 'level1', 'explosion', 'projectiles', 'guns'];
                const audioPresent = audioKeys.map((k) => game.cache.audio.exists(k));
                const atlasesPresent = atlasKeys.map((k) => game.textures.exists(k));
                const newTextureKeys = [
                    'robot-boss-torso-ok',
                    'robot-boss-torso-dmg',
                    'robot-boss-head',
                    'robot-boss-arm-l-ok',
                    'robot-boss-arm-l-dmg',
                    'robot-boss-arm-r-ok',
                    'robot-boss-arm-r-dmg',
                    'robot-boss-leg',
                    'zombie-b-torso',
                    'zombie-b-head',
                    'zombie-b-arm-u',
                    'zombie-b-arm-l',
                    'zombie-b-corpse-1',
                    'zombie-b-corpse-2',
                    'zombie-c-torso',
                    'zombie-c-head-a',
                    'zombie-c-head-b',
                    'zombie-c-head-h',
                    'zombie-c-arm-u',
                    'zombie-c-arm-l',
                    'zombie-c-corpse-1',
                    'zombie-c-corpse-2',
                    'zombie-leg',
                    'zombie-helmet'
                ];
                const newTexturesPresent = newTextureKeys.every((k) => game.textures.exists(k));

                const gs = game.scene.getScene('GameScene') as GameScene;
                const stateById = new Map<string, ObjectState>();
                for (const o of gs.network.getVisibleObjects()) stateById.set(o.id, o);
                let checked = 0;
                let maxCenterError = 0;
                for (const view of gs.objectViews.values()) {
                    const objType = view.getData('objType');
                    if (objType !== 'box' && objType !== 'barrel' && objType !== 'oilTank') continue;
                    const st = stateById.get(view.name.slice('object:'.length));
                    if (!st) continue;
                    const b = view.getBounds();
                    const cx = b.x + b.width / 2;
                    const cy = b.y + b.height / 2;
                    const err = Math.hypot(cx - st.x, cy - st.y);
                    if (err > maxCenterError) maxCenterError = err;
                    checked += 1;
                }
                return { audioPresent, atlasesPresent, newTexturesPresent, checked, maxCenterError };
            },
            [...SCENARIO_17_AUDIO_KEYS]
        );
        expect(cacheCheck.audioPresent, '25 SFX AUDIO_KEYS (3 preload + 22 фоновых sfx/) в кэше').toEqual(
            Array.from({ length: 25 }, () => true)
        );
        expect(cacheCheck.atlasesPresent).toEqual([true, true, true, true, true]);
        expect(cacheCheck.newTexturesPresent, '24 новых WebP робота и вариантов зомби загружены в textures').toBe(true);
        expect(cacheCheck.checked, 'В кадре есть спрайты box/barrel/oilTank для сверки центров').toBeGreaterThanOrEqual(
            5
        );
        expect(
            cacheCheck.maxCenterError,
            'Центр getBounds() спрайта совпадает с серверными координатами в пределах 2 px'
        ).toBeLessThan(2);
    }

    const wavPaths = traffic.urls.map((u) => new URL(u).pathname).filter((p) => p.toLowerCase().endsWith('.wav'));
    const atlasPaths = traffic.urls.map((u) => new URL(u).pathname).filter((p) => p.toLowerCase().endsWith('.atlas'));
    expect(wavPaths, 'Ни одного запроса .wav за сессию').toEqual([]);
    expect(atlasPaths, 'Ни одного запроса .atlas за сессию').toEqual([]);

    // Wait for all 27 .ogg network requests to finish (works in prod without __GAME__ and in dev before counting unique URLs).
    await expect
        .poll(
            () => {
                const paths = new Set(
                    traffic.responses.map((r) => new URL(r.url).pathname).filter((p) => p.endsWith('.ogg'))
                );
                return (
                    paths.size >= 27 &&
                    paths.has('/assets/music/horde_battle.ogg') &&
                    paths.has('/assets/music/horde_roar.ogg')
                );
            },
            { timeout: 20_000, message: 'Сетевые ответы для всех 27 уникальных .ogg (3+22+2)' }
        )
        .toBe(true);

    const assetPaths = traffic.responses.map((r) => ({
        ...r,
        pathname: new URL(r.url).pathname
    }));
    const oggResponses = assetPaths.filter((r) => r.pathname.endsWith('.ogg'));
    const uniqueOggPaths = new Set(oggResponses.map((r) => r.pathname));
    const criticalSoundNames = ['rifle_shot_sound.ogg', 'smg_shot_sound.ogg', 'shotgun_shot_sound.ogg'];
    const deferredSfxNames = [
        'barrel_explosion.ogg',
        'boss_dodge.ogg',
        'boss_heart_fire.ogg',
        'boss_heart_high.ogg',
        'boss_heart_ok.ogg',
        'boss_roar.ogg',
        'boss_step.ogg',
        'damage_1.ogg',
        'damage_2.ogg',
        'dash_1.ogg',
        'dash_2.ogg',
        'death.ogg',
        'empty_gun_shot.ogg',
        'impact_concrete.ogg',
        'impact_flesh.ogg',
        'impact_metal.ogg',
        'impact_wood.ogg',
        'reload.ogg',
        'robot_step.ogg',
        'robot_turn.ogg',
        'zombie_growl.ogg',
        'zombie_scream.ogg'
    ];
    const expectedOggPaths = [
        ...criticalSoundNames.map((n) => `/assets/sound/${n}`),
        ...deferredSfxNames.map((n) => `/assets/sfx/${n}`),
        '/assets/music/horde_battle.ogg',
        '/assets/music/horde_roar.ogg'
    ].toSorted();

    expect(
        uniqueOggPaths.size,
        '27 уникальных .ogg URL: 3 выстрела в sound/, 22 SFX фоном в sfx/, 2 музыки в music/'
    ).toBe(27);
    expect([...uniqueOggPaths].toSorted(), 'точные пути sound/ (3), sfx/ (22) и music/ (2)').toEqual(expectedOggPaths);

    for (const r of assetPaths) {
        if (r.pathname.endsWith('.ogg')) {
            expect(r.status, `Статус 200 для ${r.pathname}`).toBe(200);
            expect(r.contentType, `MIME audio/* для ${r.pathname}`).toMatch(/^(audio\/|application\/ogg)/);
        } else if (r.pathname.endsWith('.webp')) {
            expect(r.status, `Статус 200 для ${r.pathname}`).toBe(200);
            expect(r.contentType).toContain('image/webp');
        } else if (r.pathname.startsWith('/assets/') && r.pathname.endsWith('.json')) {
            expect(r.status, `Статус 200 для ${r.pathname}`).toBe(200);
            expect(r.contentType).toContain('json');
        }
    }
    expect(oggResponses.length).toBeGreaterThanOrEqual(25);

    if (!dev) {
        expect(await page.evaluate(() => window.__GAME__ === undefined)).toBe(true);
        expect(await page.evaluate(() => document.fonts.check('28px Orbitron'))).toBe(true);
        await assertCanvasRenders(page);
    }
    expectNoErrors(errors);
}
