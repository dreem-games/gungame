// oxlint-disable no-await-in-loop
// Циклы прицеливания, поиска линии огня и пошагового опроса сервера последовательны по смыслу сценария.
import type { Page } from '@playwright/test';

import { PLAYER_RADIUS, WORLD_SIZE } from '../../shared/constants.ts';
import { castRay, colliderFromState, resolveCircle } from '../../shared/geometry.ts';
import type { ColliderShape } from '../../shared/geometry.ts';
import { muzzlePosition } from '../../shared/geometry.ts';
import type { ObjectState } from '../../shared/protocol.ts';
import { WEAPONS } from '../../shared/weapons.ts';
import type { GameScene } from '../../src/scenes/GameScene.ts';
import type { UIScene } from '../../src/scenes/UIScene.ts';
import { computeExplosionFeedback } from '../../src/view/effects.ts';

import {
    aimMouseAtWorld,
    expect,
    expectNoErrors,
    getVisibleObjects,
    installShakeSpy,
    installSoundSpy,
    moveToward,
    openAndWaitReady,
    openSecondPlayer,
    projectBaseURL,
    readOverlay,
    readSelf,
    readShakeCalls,
    readSoundCalls,
    readUiFields,
    readWsTrace,
    requireSelf,
    tapKey,
    test,
    traceShotObstacleId,
    waitBrowserMs
} from './fixtures.ts';

function angleDiffAbs(a: number, b: number): number {
    return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

type ExplosionHit = { x: number; y: number; t: number; selfX: number; selfY: number };

function findExplosionOnPage(
    p: Page,
    wx: number,
    wy: number,
    radius: number,
    sincePerf: number,
    centerT: number | null
): Promise<ExplosionHit | null> {
    return p.evaluate(
        ({ x0, y0, r, since, center }) => {
            const w = window as unknown as {
                __recvWs?: Record<string, unknown>[];
                __recvTimes?: number[];
            };
            const frames = w['__recvWs'] ?? [];
            const times = w['__recvTimes'] ?? [];
            for (let i = 0; i < frames.length; i++) {
                const t = times[i] ?? 0;
                if (t < since) continue;
                if (center !== null && Math.abs(t - center) > 900) continue;
                const f = frames[i];
                if (!f || f.type !== 'snapshot' || !Array.isArray(f.events)) continue;
                const s = f.self as { x?: number; y?: number } | undefined;
                if (!s || typeof s.x !== 'number' || typeof s.y !== 'number') continue;
                for (const ev of f.events) {
                    if (typeof ev !== 'object' || ev === null) continue;
                    const e = ev as Record<string, unknown>;
                    if (
                        e.type === 'explosion' &&
                        typeof e.x === 'number' &&
                        typeof e.y === 'number' &&
                        Math.hypot(e.x - x0, e.y - y0) < r
                    ) {
                        return { x: e.x, y: e.y, t, selfX: s.x, selfY: s.y };
                    }
                }
            }
            return null;
        },
        { x0: wx, y0: wy, r: radius, since: sincePerf, center: centerT }
    );
}

async function pollForValue<T>(fn: () => Promise<T | null>, timeoutMs: number, message: string): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const value = await fn();
        if (value !== null) return value;
        await new Promise<void>((resolve) => setTimeout(resolve, 80));
    }
    throw new Error(`Таймаут ожидания: ${message}`);
}

async function readOwnShotTimes(page: Page): Promise<Array<{ t: number; playerId: string }>> {
    return page.evaluate(() => {
        interface RawFrames {
            __recvWs?: Record<string, unknown>[];
            __recvTimes?: number[];
        }
        const w = window as unknown as RawFrames;
        const frames = w['__recvWs'] ?? [];
        const times = w['__recvTimes'] ?? [];
        const out: Array<{ t: number; playerId: string }> = [];
        for (let i = 0; i < frames.length; i++) {
            const f = frames[i];
            if (!f || f.type !== 'snapshot' || !Array.isArray(f.events)) continue;
            for (const ev of f.events) {
                if (
                    typeof ev === 'object' &&
                    ev !== null &&
                    'type' in ev &&
                    ev.type === 'playerShot' &&
                    'playerId' in ev
                ) {
                    out.push({ t: times[i] ?? 0, playerId: String(ev.playerId) });
                }
            }
        }
        return out;
    });
}

async function readPlayerDamagedSummary(page: Page, victimId: string): Promise<{ count: number; damageSum: number }> {
    return page.evaluate(
        ({ vid }): { count: number; damageSum: number } => {
            const w = window as unknown as { __recvWs?: Record<string, unknown>[] };
            let count = 0;
            let damageSum = 0;
            for (const f of w['__recvWs'] ?? []) {
                if (!f || f.type !== 'snapshot' || !Array.isArray(f.events)) continue;
                for (const ev of f.events) {
                    if (
                        typeof ev === 'object' &&
                        ev !== null &&
                        'type' in ev &&
                        ev.type === 'playerDamaged' &&
                        'id' in ev &&
                        ev.id === vid &&
                        'damage' in ev &&
                        typeof ev.damage === 'number'
                    ) {
                        count += 1;
                        damageSum += ev.damage;
                    }
                }
            }
            return { count, damageSum };
        },
        { vid: victimId }
    );
}

async function switchAndWaitWeapon(page: Page, key: string, weaponId: string): Promise<void> {
    await tapKey(page, key);
    await expect
        .poll(
            async () => {
                const s = await readSelf(page);
                return s?.weaponId === weaponId && s.switchRemainingMs === 0;
            },
            { timeout: 8000, message: `Переключение оружия на ${weaponId}` }
        )
        .toBe(true);
}

test('13. Геймпад: прицел стиком у левого края карты, Y = 1 reload, A переподключает', async ({
    page,
    context,
    errors
}) => {
    test.setTimeout(90_000);
    await context.addInitScript(() => {
        interface PadButtonMock {
            pressed: boolean;
            value: number;
            touched: boolean;
        }
        interface PadMock {
            id: string;
            index: number;
            connected: boolean;
            mapping: string;
            timestamp: number;
            axes: number[];
            buttons: PadButtonMock[];
            vibrationActuator: null;
        }
        const buttons: PadButtonMock[] = [];
        for (let i = 0; i < 17; i++) buttons.push({ pressed: false, value: 0, touched: false });
        const pad: PadMock = {
            id: 'E2E Standard Gamepad',
            index: 0,
            connected: true,
            mapping: 'standard',
            timestamp: performance.now(),
            axes: [0, 0, 0, 0],
            buttons,
            vibrationActuator: null
        };
        (window as unknown as { __padState?: PadMock })['__padState'] = pad;
        Object.defineProperty(navigator, 'getGamepads', {
            configurable: true,
            writable: true,
            value: (): PadMock[] => {
                pad.timestamp = performance.now();
                return [pad];
            }
        });
    });

    await openAndWaitReady(page);

    try {
        // Доводим героя к левому краю арены (серверный self.x < 300), чтобы камера уперлась в границу.
        const start = await requireSelf(page);
        await moveToward(page, 215, start.y, 35, 30_000);
        await expect.poll(async () => (await requireSelf(page)).x, { timeout: 5000 }).toBeLessThan(300);

        // Упор своего героя в не-Matter периметр: сервер отдаёт желаемый self.vx, но ноги обязаны стоять, а не маршировать.
        interface LegWallSample {
            selfX: number;
            selfY: number;
            selfVx: number;
            lr: number;
            fwd0: number;
            fwd1: number;
            legs: Array<[number, number, number]>;
        }
        const recordWallLegs = (ms: number): Promise<LegWallSample[]> =>
            page.evaluate(
                (durationMs) =>
                    new Promise<LegWallSample[]>((resolve) => {
                        const game = window.__GAME__;
                        if (!game) throw new Error('no __GAME__');
                        const gs = game.scene.getScene('GameScene') as GameScene;
                        const out: LegWallSample[] = [];
                        const t0 = performance.now();
                        const tick = (): void => {
                            const self = gs.network.self;
                            const imgs = gs.children.list.filter((c) => c.name === 'localHeroLeg');
                            const sp = gs.localHero.sprite;
                            if (self && imgs.length === 2) {
                                const ca = Math.cos(gs.localHero.predictor.renderAngle);
                                const sa = Math.sin(gs.localHero.predictor.renderAngle);
                                const hipX = sp.x + ca * 40.05 - sa * 5.91;
                                const hipY = sp.y + sa * 40.05 + ca * 5.91;
                                const poses: Array<[number, number, number]> = imgs.map((c) => [
                                    (c as unknown as { x: number }).x,
                                    (c as unknown as { y: number }).y,
                                    (c as unknown as { rotation: number }).rotation
                                ]);
                                const proj = (p: number[], idx: number): number =>
                                    (p[0] - hipX) * Math.cos(poses[idx][2]) + (p[1] - hipY) * Math.sin(poses[idx][2]);
                                out.push({
                                    selfX: self.x,
                                    selfY: self.y,
                                    selfVx: self.vx,
                                    lr: poses[0][2],
                                    fwd0: proj(poses[0], 0),
                                    fwd1: proj(poses[1], 1),
                                    legs: poses
                                });
                            }
                            if (performance.now() - t0 < durationMs) requestAnimationFrame(tick);
                            else resolve(out);
                        };
                        requestAnimationFrame(tick);
                    }),
                ms
            );
        const expectFrozenLegs = (rows: LegWallSample[], minMeanVx: number): void => {
            expect(rows.length).toBeGreaterThanOrEqual(15);
            const meanVx = rows.reduce((acc, r) => acc + r.selfVx, 0) / rows.length;
            expect(meanVx, 'Сервер при упоре в периметр отдаёт желаемую скорость в стену').toBeLessThan(minMeanVx);
            const xs = rows.map((r) => r.selfX);
            expect(Math.max(...xs) - Math.min(...xs), 'Серверная позиция у стены стоит').toBeLessThan(0.5);
            for (const key of ['lr', 'fwd0', 'fwd1'] as const) {
                const vals = rows.map((r) => r[key]);
                expect(
                    Math.max(...vals) - Math.min(...vals),
                    `Нет шага на месте у стены (${key} размах = 0)`
                ).toBeLessThan(1e-9);
            }
        };

        try {
            await page.keyboard.down('KeyA');
            await expect.poll(async () => (await requireSelf(page)).x, { timeout: 5000 }).toBeLessThanOrEqual(158.5);
            await waitBrowserMs(page, 450);
            expectFrozenLegs(await recordWallLegs(700), -200);

            await page.keyboard.down('ShiftLeft');
            await waitBrowserMs(page, 450);
            expectFrozenLegs(await recordWallLegs(650), -400);
            await page.keyboard.up('ShiftLeft');
            await page.keyboard.up('KeyA');
            await waitBrowserMs(page, 200);

            const yBeforeSlide = (await requireSelf(page)).y;
            await page.keyboard.down('KeyA');
            await page.keyboard.down('KeyW');
            await waitBrowserMs(page, 600);
            const slideRows = await recordWallLegs(600);
            expect(slideRows.length).toBeGreaterThanOrEqual(15);
            expect(
                yBeforeSlide - slideRows[slideRows.length - 1].selfY,
                'Вдоль стены герой скользит вверх'
            ).toBeGreaterThan(100);
            for (const r of slideRows) {
                expect(r.selfX).toBeLessThan(164);
                for (const leg of r.legs) {
                    expect(Math.sin(leg[2]), 'При скольжении вверх носки смотрят вверх вдоль стены').toBeLessThan(
                        -0.92
                    );
                    expect(Math.abs(Math.cos(leg[2])), 'Ноги не направлены внутрь стены').toBeLessThan(0.38);
                }
            }
        } finally {
            await page.keyboard.up('KeyA');
            await page.keyboard.up('KeyW');
            await page.keyboard.up('ShiftLeft');
        }

        // Мышь специально ставим вправо: правый стик должен иметь приоритет над курсором/камерой.
        const vp = page.viewportSize() ?? { width: 1280, height: 720 };
        await page.mouse.move(vp.width - 12, Math.floor(vp.height / 2));

        await page.evaluate(() => {
            const pad = (window as unknown as { __padState: { axes: number[] } })['__padState'];
            pad.axes[2] = -1;
            pad.axes[3] = 0;
        });
        await expect
            .poll(async () => Math.cos((await requireSelf(page)).rotation), {
                timeout: 6000,
                message: 'Стик влево → серверный self.rotation смотрит влево (cos < -0.9)'
            })
            .toBeLessThan(-0.9);

        await page.evaluate(() => {
            const pad = (window as unknown as { __padState: { axes: number[] } })['__padState'];
            pad.axes[2] = 1;
            pad.axes[3] = 0;
        });
        await expect
            .poll(async () => Math.cos((await requireSelf(page)).rotation), {
                timeout: 6000,
                message: 'Стик вправо → серверный self.rotation смотрит вправо (cos > 0.9)'
            })
            .toBeGreaterThan(0.9);

        await page.evaluate(() => {
            const pad = (window as unknown as { __padState: { axes: number[] } })['__padState'];
            pad.axes[2] = 0;
            pad.axes[3] = 0;
        });

        // Делаем одиночный выстрел мышью, чтобы магазин стал неполным и сервер принял reload.
        const selfBeforeShot = await requireSelf(page);
        await aimMouseAtWorld(page, selfBeforeShot.x + 450, selfBeforeShot.y);
        await page.mouse.down();
        try {
            await expect
                .poll(async () => (await requireSelf(page)).ammo, { timeout: 5000 })
                .toBeLessThan(selfBeforeShot.ammo);
        } finally {
            await page.mouse.up();
        }
        await expect.poll(async () => (await requireSelf(page)).reloadRemainingMs, { timeout: 2000 }).toBe(0);

        // Кнопка Y (buttons[3]) удерживается 300 мс → ровно 1 сообщение type:'reload' по WS.
        const reloadMsgsBefore = (await readWsTrace(page)).sent.filter((m) => m.type === 'reload').length;
        await page.evaluate(() => {
            const pad = (window as unknown as { __padState: { buttons: Array<{ pressed: boolean; value: number }> } })[
                '__padState'
            ];
            pad.buttons[3].pressed = true;
            pad.buttons[3].value = 1;
        });
        await waitBrowserMs(page, 300);
        await page.evaluate(() => {
            const pad = (window as unknown as { __padState: { buttons: Array<{ pressed: boolean; value: number }> } })[
                '__padState'
            ];
            pad.buttons[3].pressed = false;
            pad.buttons[3].value = 0;
        });
        await page.evaluate(
            () =>
                new Promise<void>((resolve) => {
                    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
                })
        );
        const reloadMsgsAfter = (await readWsTrace(page)).sent.filter((m) => m.type === 'reload').length;
        expect(reloadMsgsAfter - reloadMsgsBefore, 'За 300 мс удержания Y уходит ровно 1 команда reload').toBe(1);
        await expect
            .poll(async () => (await requireSelf(page)).reloadRemainingMs, { timeout: 3000 })
            .toBeGreaterThan(0);

        // Потеря связи → оверлей → кнопка A (buttons[0]) на фронте нажатия вызывает retryNow без клавиатуры.
        await page.evaluate(() => {
            const game = window.__GAME__!;
            if (!game) throw new Error('no __GAME__');
            const gs = game.scene.getScene('GameScene') as GameScene as GameScene;
            gs.network.closeSocketForReload();
        });
        await expect
            .poll(
                async () => {
                    const ov = await readOverlay(page);
                    return Boolean(ov && ov.visible && ov.text.includes('Соединение потеряно'));
                },
                { timeout: 5000 }
            )
            .toBe(true);

        await page.evaluate(() => {
            const pad = (window as unknown as { __padState: { buttons: Array<{ pressed: boolean; value: number }> } })[
                '__padState'
            ];
            pad.buttons[0].pressed = true;
            pad.buttons[0].value = 1;
        });
        try {
            await expect
                .poll(
                    async () =>
                        page.evaluate(() => {
                            const game = window.__GAME__!;
                            if (!game) return false;
                            const gs = game.scene.getScene('GameScene') as GameScene as GameScene;
                            return gs.network.isReady();
                        }),
                    { timeout: 10_000, message: 'Кнопка A геймпада восстановила соединение без клавиатуры' }
                )
                .toBe(true);
        } finally {
            await page.evaluate(() => {
                const pad = (
                    window as unknown as { __padState: { buttons: Array<{ pressed: boolean; value: number }> } }
                )['__padState'];
                pad.buttons[0].pressed = false;
                pad.buttons[0].value = 0;
            });
        }
        await expect.poll(async () => (await readOverlay(page))?.visible).toBe(false);
    } finally {
        await page.evaluate(() => {
            const pad = (
                window as unknown as {
                    __padState?: { axes: number[]; buttons: Array<{ pressed: boolean; value: number }> };
                }
            )['__padState'];
            if (pad) {
                pad.axes.fill(0);
                for (const b of pad.buttons) {
                    b.pressed = false;
                    b.value = 0;
                }
            }
            delete (navigator as unknown as Record<string, unknown>).getGamepads;
        });
    }

    expectNoErrors(errors);
});

test('14. Авторитетный бой: быстрый первый выстрел, магазин, перезарядка без выстрелов и смена оружия', async ({
    page,
    errors
}) => {
    test.setTimeout(90_000);
    const initial = await openAndWaitReady(page);
    expect(initial.weaponId).toBe('rifle');
    expect(initial.ammo).toBe(WEAPONS.rifle.maxAmmo);

    // 1) Первый выстрел сразу после клика (< 1 с от события mousedown в браузере): сервер принимает и уменьшает ammo на 1.
    await page.mouse.move(900, 360);
    await page.evaluate(() => {
        window.addEventListener(
            'mousedown',
            () => ((window as unknown as { __downT?: number })['__downT'] = performance.now()),
            {
                capture: true,
                once: true
            }
        );
    });
    await page.mouse.down();
    try {
        await expect
            .poll(async () => (await readSelf(page))?.ammo ?? -1, {
                timeout: 4000,
                intervals: [20, 50, 80, 100],
                message: 'Серверный ammo уменьшился на 1'
            })
            .toBe(initial.ammo - 1);
    } finally {
        await page.mouse.up();
    }
    const ownShotsAfterFirst = (await readOwnShotTimes(page)).filter((s) => s.playerId === initial.id);
    expect(ownShotsAfterFirst.length).toBeGreaterThanOrEqual(1);
    const clickPerf = await page.evaluate(() => (window as unknown as { __downT?: number })['__downT'] ?? 0);
    expect(clickPerf, 'Событие mousedown доставлено на страницу').toBeGreaterThan(0);
    expect(ownShotsAfterFirst[0].t - clickPerf, 'Первый выстрел после события клика < 1 с').toBeLessThan(1000);

    // 2) Клавиша 2 → assaultRifle (24 патрона), иконка и текст патронов соответствуют self.
    await switchAndWaitWeapon(page, 'Digit2', 'assaultRifle');
    await expect
        .poll(
            async () => {
                const [ui, s] = await Promise.all([readUiFields(page), requireSelf(page)]);
                return (
                    ui &&
                    s &&
                    ui.iconFrame === WEAPONS.assaultRifle.iconFrame &&
                    ui.ammoText === `${s.ammo} / ∞` &&
                    s.ammo === 24
                );
            },
            { timeout: 5000 }
        )
        .toBe(true);

    // 3) Удержание ЛКМ с автоматом → ammo до 0, серверная перезарядка, ни одного снаряда во время перезарядки.
    const arPos = await requireSelf(page);
    await aimMouseAtWorld(page, arPos.x + 520, arPos.y);
    await page.mouse.down();
    try {
        await expect
            .poll(async () => (await requireSelf(page)).ammo, { timeout: 8000, intervals: [25, 50, 100] })
            .toBe(0);
        // Отпускаем ЛКМ сразу по опустошении магазина (в начале 2.7-с перезарядки), а не после 1.2-с окна опроса:
        // иначе из-за задержки CDP mouseup мог прийти к самому концу перезарядки, и сервер в тот же тик успевал выстрелить (ammo 23).
        await page.mouse.up();

        const reloadWindow = await page.evaluate(
            () =>
                new Promise<{
                    samples: number;
                    allAmmoZero: boolean;
                    allReloading: boolean;
                    barSeenVisible: boolean;
                    maxBarScale: number;
                    t0: number;
                    t1: number;
                }>((resolve) => {
                    const game = window.__GAME__!;
                    if (!game) throw new Error('no __GAME__');
                    const t0 = performance.now();
                    let samples = 0;
                    let allAmmoZero = true;
                    let allReloading = true;
                    let barSeenVisible = false;
                    let maxBarScale = 0;
                    const timer = setInterval(() => {
                        const gs = game.scene.getScene('GameScene') as GameScene as GameScene;
                        const ui = game.scene.getScene('UIScene') as UIScene;
                        const self = gs.network.self;
                        samples += 1;
                        if (self) {
                            if (self.ammo !== 0) allAmmoZero = false;
                            if (!(self.reloadRemainingMs > 0)) allReloading = false;
                        }
                        if (ui && ui.reloadBar.visible) barSeenVisible = true;
                        if (ui && ui.reloadBar.scaleX > maxBarScale) maxBarScale = ui.reloadBar.scaleX;
                        if (performance.now() - t0 >= 1200) {
                            clearInterval(timer);
                            resolve({
                                samples,
                                allAmmoZero,
                                allReloading,
                                barSeenVisible,
                                maxBarScale,
                                t0,
                                t1: performance.now()
                            });
                        }
                    }, 50);
                })
        );
        expect(reloadWindow.samples).toBeGreaterThanOrEqual(8);
        expect(reloadWindow.allAmmoZero, 'Пока идёт перезарядка серверный ammo держится на 0').toBe(true);
        expect(reloadWindow.allReloading).toBe(true);
        expect(reloadWindow.barSeenVisible, 'Полоска reloadBar видна во время перезарядки').toBe(true);
        expect(reloadWindow.maxBarScale).toBeGreaterThan(0);
        const shotsInReloadWindow = (await readOwnShotTimes(page)).filter(
            (s) => s.playerId === initial.id && s.t >= reloadWindow.t0 && s.t <= reloadWindow.t1
        );
        expect(shotsInReloadWindow, 'За окно перезарядки от игрока не пришло ни одного playerShot').toEqual([]);
    } finally {
        // Отпускаем ЛКМ раньше конца 2.7-секундной перезарядки, чтобы проверить возврат магазина к maxAmmo.
        await page.mouse.up();
    }

    await expect
        .poll(
            async () => {
                const s = await requireSelf(page);
                return s.ammo === WEAPONS.assaultRifle.maxAmmo && s.reloadRemainingMs === 0;
            },
            { timeout: 6000, message: 'По окончании перезарядки сервер вернул maxAmmo = 24' }
        )
        .toBe(true);
    await expect
        .poll(
            async () => {
                const ui = await readUiFields(page);
                return ui && ui.ammoText === '24 / ∞' && !ui.reloadVisible;
            },
            { timeout: 4000 }
        )
        .toBe(true);

    // 4) Переключение 3 (shotgun) → выстрел → во время перезарядки переключение 1 (rifle) отменяет перезарядку.
    await switchAndWaitWeapon(page, 'Digit3', 'shotgun');
    await expect
        .poll(
            async () => {
                const [ui, s] = await Promise.all([readUiFields(page), requireSelf(page)]);
                return (
                    ui &&
                    s &&
                    ui.iconFrame === WEAPONS.shotgun.iconFrame &&
                    s.ammo === WEAPONS.shotgun.maxAmmo &&
                    ui.ammoText === `${s.ammo} / ∞`
                );
            },
            { timeout: 5000 }
        )
        .toBe(true);

    const sgPos = await requireSelf(page);
    await aimMouseAtWorld(page, sgPos.x + 500, sgPos.y);
    await page.mouse.down();
    try {
        await expect.poll(async () => (await requireSelf(page)).ammo, { timeout: 5000 }).toBe(0);
    } finally {
        await page.mouse.up();
    }
    await expect.poll(async () => (await requireSelf(page)).reloadRemainingMs, { timeout: 3000 }).toBeGreaterThan(0);

    // Переключаемся на rifle прямо в середине перезарядки shotgun — reloadRemainingMs должен стать 0.
    await tapKey(page, 'Digit1');
    await expect
        .poll(
            async () => {
                const s = await requireSelf(page);
                return s.weaponId === 'rifle' && s.reloadRemainingMs === 0;
            },
            { timeout: 5000, message: 'Переключение оружия отменило перезарядку на сервере' }
        )
        .toBe(true);
    const rifleAfterSwitch = await requireSelf(page);
    expect(rifleAfterSwitch.ammo).toBeLessThan(WEAPONS.rifle.maxAmmo);
    await expect
        .poll(
            async () => {
                const [ui, s] = await Promise.all([readUiFields(page), requireSelf(page)]);
                return (
                    ui &&
                    s &&
                    ui.iconFrame === WEAPONS.rifle.iconFrame &&
                    ui.ammoText === `${s.ammo} / ∞` &&
                    s.weaponId === 'rifle'
                );
            },
            { timeout: 5000 }
        )
        .toBe(true);

    expectNoErrors(errors);
});

/** Сближает игроков с гарантированной прямой видимостью между ними (без ящика на луче выстрела). */
const clearLine = (px: number, py: number, tx: number, ty: number, objects: ObjectState[]): boolean => {
    const shapes = objects.map((o) => colliderFromState(o)).filter((c): c is ColliderShape => c !== null);
    const angle = Math.atan2(ty - py, tx - px);
    const m = muzzlePosition(px, py, angle);
    const dist = Math.hypot(tx - m.x, ty - m.y);
    if (dist < 90) return false;
    const hit = castRay(m.x, m.y, Math.cos(angle), Math.sin(angle), dist - 25, shapes, 6);
    return hit.hit === null;
};

async function bringPlayersToClearLine(page1: Page, page2: Page, maxDist: number): Promise<void> {
    for (let attempt = 0; attempt < 22; attempt++) {
        const [p1, p2Now] = await Promise.all([requireSelf(page1), requireSelf(page2)]);
        if (p1.isDead || p2Now.isDead) {
            await waitBrowserMs(page1, 600);
            continue;
        }
        const ringR = attempt < 12 ? 330 : 410;
        const angle = ((attempt % 12) / 12) * Math.PI * 2;
        const tx = Math.min(WORLD_SIZE - 400, Math.max(400, p1.x + Math.cos(angle) * ringR));
        const ty = Math.min(WORLD_SIZE - 400, Math.max(400, p1.y + Math.sin(angle) * ringR));
        if (Math.hypot(tx - p2Now.x, ty - p2Now.y) > 40) {
            await moveToward(page2, tx, ty, 55, 5_000).catch(() => undefined);
        }
        const [cur1, cur2, after] = await Promise.all([
            requireSelf(page1),
            requireSelf(page2),
            getVisibleObjects(page1)
        ]);
        const dist = Math.hypot(cur1.x - cur2.x, cur1.y - cur2.y);
        const midX = (cur1.x + cur2.x) / 2;
        const midY = (cur1.y + cur2.y) / 2;
        const blastNear = after.some(
            (o) => (o.type === 'barrel' || o.type === 'oilTank') && Math.hypot(o.x - midX, o.y - midY) < 540
        );
        if (
            !cur1.isDead &&
            !cur2.isDead &&
            dist >= 140 &&
            dist <= maxDist &&
            !blastNear &&
            clearLine(cur1.x, cur1.y, cur2.x, cur2.y, after)
        ) {
            return;
        }
    }
    const [s1, s2] = await Promise.all([requireSelf(page1), requireSelf(page2)]);
    throw new Error(
        `Не удалось найти свободный коридор для дуэли: dist=${Math.hypot(s1.x - s2.x, s1.y - s2.y).toFixed(0)}`
    );
}

test('15. Урон, единый источник HP, смерть и респавн через Enter в том же сокете', async ({
    page,
    browser,
    errors
}, testInfo) => {
    test.setTimeout(150_000);
    const second = await openSecondPlayer(browser, projectBaseURL(testInfo));
    const page2 = second.page;
    try {
        await Promise.all([openAndWaitReady(page), openAndWaitReady(page2)]);
        const p2Id = (await requireSelf(page2)).id;
        expect((await requireSelf(page)).id).not.toBe(p2Id);

        await bringPlayersToClearLine(page, page2, 430);
        await switchAndWaitWeapon(page, 'Digit2', 'assaultRifle');
        await tapKey(page2, 'Digit1');

        await expect
            .poll(
                async () =>
                    page.evaluate((rid) => {
                        const game = window.__GAME__;
                        if (!game) return null;
                        const gs = game.scene.getScene('GameScene') as GameScene;
                        const sp = gs.remoteSprites.get(rid);
                        return sp ? sp.originX - gs.localHero.sprite.originX : 999;
                    }, p2Id),
                { timeout: 8000 }
            )
            .toBeCloseTo(0, 6);

        await page2.evaluate(() => {
            const game = window.__GAME__;
            if (!game) return;
            const gs = game.scene.getScene('GameScene') as GameScene;
            const ui = game.scene.getScene('UIScene') as UIScene;
            const mon = { frames: 0, hudMismatches: 0, wsMismatches: 0, minHp: 100, stop: () => undefined as void };
            const handler = (): void => {
                const self = gs.network.self;
                if (!self) return;
                mon.frames += 1;
                mon.minHp = Math.min(mon.minHp, self.hp);
                if (Math.abs(ui.healthBar.scaleX * 100 - self.hp) > 1e-6) mon.hudMismatches += 1;
                const w = window as unknown as { __recvWs?: Record<string, unknown>[] };
                const frames = w['__recvWs'] ?? [];
                for (let i = frames.length - 1; i >= 0; i--) {
                    const f = frames[i] as { type?: string; self?: { hp?: number } };
                    if (f.type === 'snapshot' && f.self) {
                        if (f.self.hp !== self.hp) mon.wsMismatches += 1;
                        break;
                    }
                }
            };
            gs.events.on('postupdate', handler);
            mon.stop = () => gs.events.off('postupdate', handler);
            (window as unknown as { __hpMon2?: typeof mon })['__hpMon2'] = mon;
        });

        let finished = false;
        const aimDriver = (async (): Promise<void> => {
            for (let aimStep = 0; aimStep < 120; aimStep++) {
                if (finished) break;
                const target = await requireSelf(page2);
                if (target.isDead || finished) break;
                await aimMouseAtWorld(page, target.x, target.y);
                await waitBrowserMs(page, 320);
            }
        })();
        await page.mouse.down();

        const deadFast = page2
            .waitForFunction(
                () => {
                    const w = window as unknown as { __recvWs?: Array<{ type?: string; self?: { isDead?: boolean } }> };
                    const arr = w['__recvWs'] ?? [];
                    for (let i = arr.length - 1; i >= 0; i--) {
                        const m = arr[i];
                        if (m.type === 'snapshot' && m.self) return m.self.isDead === true;
                    }
                    return false;
                },
                undefined,
                { polling: 25, timeout: 40_000 }
            )
            .then(
                () => true,
                () => false
            );
        const deadObserved = await Promise.race([deadFast, waitBrowserMs(page2, 38_000).then(() => false)]);
        finished = true;
        expect(deadObserved, 'p2 погиб от серверных попаданий p1 за отведённое время').toBe(true);

        const early = await page2.evaluate(() => {
            const w = window as unknown as {
                __sentWs?: Record<string, unknown>[];
                __recvWs?: Record<string, unknown>[];
            };
            const sentCount = (w['__sentWs'] ?? []).filter((m) => m.type === 'respawn').length;
            const arr = w['__recvWs'] ?? [];
            let rem = -1;
            for (let i = arr.length - 1; i >= 0; i--) {
                const f = arr[i] as { type?: string; self?: { respawnRemainingMs?: number } };
                if (f.type === 'snapshot' && f.self) {
                    rem = f.self.respawnRemainingMs ?? 0;
                    break;
                }
            }
            return { sentCount, rem };
        });
        await page2.keyboard.down('Enter');
        await waitBrowserMs(page2, 120);
        await page2.keyboard.up('Enter');
        await waitBrowserMs(page2, 180);
        void aimDriver.catch(() => undefined);
        await page.mouse.up();

        const afterEarly = await requireSelf(page2);
        const sentAfterEarly = (await readWsTrace(page2)).sent.filter((m) => m.type === 'respawn').length;
        expect(early.rem, 'На момент раннего Enter серверный cooldown ещё идёт').toBeGreaterThan(250);
        expect(afterEarly.isDead, 'Сервер проигнорировал ранний respawn и игрок остался мёртв').toBe(true);
        expect(sentAfterEarly - early.sentCount).toBeGreaterThanOrEqual(1);

        await expect
            .poll(
                async () =>
                    page.evaluate((rid) => {
                        const game = window.__GAME__;
                        if (!game) return '';
                        const sp = (game.scene.getScene('GameScene') as GameScene).remoteSprites.get(rid);
                        return sp ? String(sp.frame.name) : '';
                    }, p2Id),
                { timeout: 5000 }
            )
            .toBe('hero_dead');
        const overlayDeath = await readOverlay(page2);
        expect(Boolean(overlayDeath && overlayDeath.visible && overlayDeath.text.startsWith('Вы погибли'))).toBe(true);

        const mon = await page2.evaluate(() => {
            const m = (
                window as unknown as {
                    __hpMon2?: {
                        frames: number;
                        hudMismatches: number;
                        wsMismatches: number;
                        minHp: number;
                        stop: () => void;
                    };
                }
            )['__hpMon2'];
            if (!m) throw new Error('no hp monitor');
            m.stop();
            return { frames: m.frames, hudMismatches: m.hudMismatches, wsMismatches: m.wsMismatches, minHp: m.minHp };
        });
        expect(mon.frames).toBeGreaterThan(20);
        expect(mon.hudMismatches).toBe(0);
        expect(mon.wsMismatches).toBe(0);
        expect(mon.minHp).toBe(0);
        const flashInfo = await page2.evaluate((victimId) => {
            const game = window.__GAME__;
            const gs = game ? (game.scene.getScene('GameScene') as GameScene) : null;
            const w = window as unknown as { __recvWs?: Record<string, unknown>[] };
            let dmgEvents = 0;
            for (const f of w['__recvWs'] ?? []) {
                const m = f as { type?: string; events?: Array<{ type?: string; id?: string }> };
                if (m.type === 'snapshot' && Array.isArray(m.events)) {
                    for (const ev of m.events) if (ev.type === 'playerDamaged' && ev.id === victimId) dmgEvents += 1;
                }
            }
            return {
                damageFlashCount: gs ? gs.localHero.damageFlashCount : 0,
                dmgEvents,
                deadLegsVisible: gs
                    ? gs.children.list.filter((c) => c.name === 'localHeroLeg' && 'visible' in c && c.visible === true)
                          .length
                    : -1,
                torsoScaleX: gs ? gs.localHero.sprite.scaleX : -1,
                torsoScaleY: gs ? gs.localHero.sprite.scaleY : -1
            };
        }, p2Id);
        const dmgSummary = await readPlayerDamagedSummary(page2, p2Id);
        expect(dmgSummary.count).toBeGreaterThan(0);
        expect(flashInfo.damageFlashCount).toBeGreaterThan(0);
        expect(flashInfo.deadLegsVisible, 'У погибшего своего героя векторные ноги скрыты').toBe(0);
        expect(flashInfo.torsoScaleX, 'Труп своего героя не дышит: scaleX = 1').toBe(1);
        expect(flashInfo.torsoScaleY, 'Труп своего героя не дышит: scaleY = 1').toBe(1);
        expect(Math.abs(flashInfo.damageFlashCount - flashInfo.dmgEvents)).toBeLessThanOrEqual(2);

        const seqBefore = afterEarly.teleportSeq;
        await page2
            .waitForFunction(
                () => {
                    const g = window.__GAME__;
                    const gs = g ? (g.scene.getScene('GameScene') as GameScene) : null;
                    return Boolean(gs && gs.network.self && gs.network.self.respawnRemainingMs <= 0);
                },
                undefined,
                { polling: 30, timeout: 8000 }
            )
            .catch(() => undefined);

        await page2.keyboard.down('Enter');
        await waitBrowserMs(page2, 120);
        await page2.keyboard.up('Enter');
        await expect
            .poll(
                async () => {
                    const s = await readSelf(page2);
                    return Boolean(s && !s.isDead && s.hp === 100 && s.stamina === 100);
                },
                { timeout: 10_000, intervals: [50, 100] }
            )
            .toBe(true);

        const revived = await page2.evaluate(() => {
            const game = window.__GAME__;
            const gs = game ? (game.scene.getScene('GameScene') as GameScene) : null;
            const ui = game ? (game.scene.getScene('UIScene') as UIScene) : null;
            const s = gs?.network.self;
            return {
                id: s?.id ?? '',
                teleportSeq: s?.teleportSeq ?? -1,
                welcomeCount: gs?.network.welcomeCount ?? -1,
                frame: gs ? String(gs.localHero.sprite.frame.name) : '',
                laser: gs?.localHero.laser.visible ?? false,
                hpScale: ui?.healthBar.scaleX ?? -1
            };
        });
        expect(revived.id).toBe(p2Id);
        expect(revived.teleportSeq).toBeGreaterThan(seqBefore);
        expect(revived.welcomeCount).toBe(1);
        expect(revived.frame).toBe('hero');
        expect(revived.laser).toBe(true);
        expect(revived.hpScale).toBe(1);
        await expect
            .poll(
                async () =>
                    page2.evaluate(() => {
                        const game = window.__GAME__;
                        const gs = game ? (game.scene.getScene('GameScene') as GameScene) : null;
                        return gs
                            ? gs.children.list.filter(
                                  (c) => c.name === 'localHeroLeg' && 'visible' in c && c.visible === true
                              ).length
                            : -1;
                    }),
                { timeout: 3000 }
            )
            .toBe(2);
        expect((await readWsTrace(page2)).closes).toEqual([]);
        await expect
            .poll(async () => {
                const ov = await readOverlay(page2);
                return Boolean(ov && !ov.visible);
            })
            .toBe(true);
        expectNoErrors(errors);
        expectNoErrors(second.errors);
    } finally {
        await second.context.close();
    }
});

test('16. Взрывы бочек: звук и тряска камеры у ближнего наблюдателя и тишина у дальнего', async ({
    page,
    browser,
    errors
}, testInfo) => {
    test.setTimeout(120_000);
    const second = await openSecondPlayer(browser, projectBaseURL(testInfo));
    const page2 = second.page;
    try {
        await Promise.all([openAndWaitReady(page), openAndWaitReady(page2)]);

        let barrels = (await getVisibleObjects(page)).filter((o) => o.type === 'barrel');
        if (barrels.length === 0) {
            await moveToward(page, WORLD_SIZE / 2, WORLD_SIZE / 2, 800, 20_000).catch(() => undefined);
            barrels = (await getVisibleObjects(page)).filter((o) => o.type === 'barrel');
        }
        expect(barrels.length, 'В зоне видимости есть бочки для подрыва').toBeGreaterThan(0);

        // Подбираем ближнюю позицию стрелка в 330–680 px от бочки с прямой простреливаемой линией и вне смертельной зоны урона.
        const p1Start = await requireSelf(page);
        const sortedBarrels = [...barrels].toSorted(
            (a, b) => Math.hypot(a.x - p1Start.x, a.y - p1Start.y) - Math.hypot(b.x - p1Start.x, b.y - p1Start.y)
        );
        const radialOffsets = [0, 0.7, -0.7, 1.4, -1.4, Math.PI];
        let chosenBarrelId: string | null = null;
        let chosenBarrelPos: { x: number; y: number } | null = null;

        for (const b of sortedBarrels.slice(0, 8)) {
            const pNow = await requireSelf(page);
            const baseAngle = Math.atan2(pNow.y - b.y, pNow.x - b.x);
            const objsBefore = await getVisibleObjects(page);
            const objShapesBefore = objsBefore
                .map((o) => colliderFromState(o))
                .filter((c): c is ColliderShape => c !== null);
            for (const off of radialOffsets) {
                const ang = baseAngle + off;
                const sx = Math.min(WORLD_SIZE - 240, Math.max(240, b.x + Math.cos(ang) * 470));
                const sy = Math.min(WORLD_SIZE - 240, Math.max(240, b.y + Math.sin(ang) * 470));
                const resSpot = resolveCircle(sx, sy, PLAYER_RADIUS, objShapesBefore, WORLD_SIZE);
                if (Math.hypot(resSpot.x - sx, resSpot.y - sy) >= 2) continue;
                try {
                    await moveToward(page, sx, sy, 65, 8_000);
                } catch {
                    // Точка встания могла быть перекрыта ящиком — пробуем следующую по кругу вокруг бочки.
                }
                const afterMove = await requireSelf(page);
                const objsNow = await getVisibleObjects(page);
                const bNow = objsNow.find((o) => o.id === b.id && o.type === 'barrel');
                if (!bNow) continue;
                const d = Math.hypot(afterMove.x - bNow.x, afterMove.y - bNow.y);
                const obstacleId = traceShotObstacleId(afterMove.x, afterMove.y, bNow.x, bNow.y, objsNow);
                if (d >= 330 && d <= 680 && obstacleId === bNow.id) {
                    chosenBarrelId = bNow.id;
                    chosenBarrelPos = { x: bNow.x, y: bNow.y };
                    break;
                }
            }
            if (chosenBarrelId) break;
        }
        expect(chosenBarrelId, 'Найдена позиция с чистым выстрелом по бочке вблизи').not.toBeNull();
        if (!chosenBarrelId || !chosenBarrelPos) throw new Error('Бочка не выбрана');
        const barrelId = chosenBarrelId;
        const barrelFallbackPos: { x: number; y: number } = chosenBarrelPos;

        // Дальний наблюдатель уходит на кольцо 2550–2690 px от бочки: событие взрыва доходит (viewRadius 2715),
        // но расстояние больше EXPLOSION_AUDIBLE_RADIUS (2500) и EXPLOSION_SHAKE_RADIUS (1800).
        const farRingRadius = 2620;
        type RingCandidate = { x: number; y: number; walk: number };
        const buildRing = async (): Promise<RingCandidate[]> => {
            const [objs, objs2] = await Promise.all([getVisibleObjects(page), getVisibleObjects(page2)]);
            const bNow = objs.find((o) => o.id === barrelId) ?? barrelFallbackPos;
            const merged = new Map<string, ObjectState>();
            for (const o of objs) merged.set(o.id, o);
            for (const o of objs2) merged.set(o.id, o);
            const objColliders: ColliderShape[] = [];
            for (const o of merged.values()) {
                const c = colliderFromState(o);
                if (c) objColliders.push(c);
            }
            const p2s = await requireSelf(page2);
            const out: RingCandidate[] = [];
            for (let i = 0; i < 72; i++) {
                const a = (i / 72) * Math.PI * 2;
                const tx = Math.min(WORLD_SIZE - 240, Math.max(240, bNow.x + Math.cos(a) * farRingRadius));
                const ty = Math.min(WORLD_SIZE - 240, Math.max(240, bNow.y + Math.sin(a) * farRingRadius));
                const dCenter = Math.hypot(tx - bNow.x, ty - bNow.y);
                if (dCenter < 2520 || dCenter > 2700) continue;
                const res = resolveCircle(tx, ty, PLAYER_RADIUS, objColliders, WORLD_SIZE);
                if (Math.hypot(res.x - tx, res.y - ty) >= 2) continue;
                out.push({ x: tx, y: ty, walk: Math.hypot(tx - p2s.x, ty - p2s.y) });
            }
            return out.toSorted((a, b) => a.walk - b.walk);
        };

        const candidates = await buildRing();
        expect(candidates.length).toBeGreaterThan(0);
        let farDistance = 0;
        for (const c of candidates.slice(0, 10)) {
            try {
                await moveToward(page2, c.x, c.y, 45, 6_000);
            } catch {
                // Пробуем следующую точку кольца.
            }
            const [p2s, objs] = await Promise.all([requireSelf(page2), getVisibleObjects(page2)]);
            const bNow = objs.find((o) => o.id === barrelId);
            const bx = bNow ? bNow.x : barrelFallbackPos.x;
            const by = bNow ? bNow.y : barrelFallbackPos.y;
            const d = Math.hypot(p2s.x - bx, p2s.y - by);
            if (d >= 2550 && d <= 2690) {
                farDistance = d;
                break;
            }
            farDistance = d;
        }
        expect(
            farDistance,
            'Дальний наблюдатель на дистанции 2525–2800 px от бочки (за пределом звука и тряски)'
        ).toBeGreaterThanOrEqual(2525);
        expect(farDistance).toBeLessThanOrEqual(2800);

        await installSoundSpy(page);
        await installShakeSpy(page);
        await installSoundSpy(page2);
        await installShakeSpy(page2);

        // Перепроверяем прицел и линию огня по бочке перед выстрелом.
        await expect
            .poll(
                async () => {
                    const [s, objs] = await Promise.all([requireSelf(page), getVisibleObjects(page)]);
                    const bNow = objs.find((o) => o.id === barrelId);
                    if (!bNow) return 999;
                    await aimMouseAtWorld(page, bNow.x, bNow.y);
                    const m = muzzlePosition(s.x, s.y, s.rotation);
                    const targetAngle = Math.atan2(bNow.y - m.y, bNow.x - m.x);
                    const obstacle = traceShotObstacleId(s.x, s.y, bNow.x, bNow.y, objs);
                    if (obstacle !== bNow.id) return 999;
                    return angleDiffAbs(s.rotation, targetAngle);
                },
                { timeout: 6000, message: 'Стрелок навёлся на бочку без препятствий на луче' }
            )
            .toBeLessThan(0.045);

        const shotStartPerf = await page.evaluate(() => performance.now());
        await page.mouse.down();
        let explosionP1: { x: number; y: number; t: number; selfX: number; selfY: number };
        try {
            explosionP1 = await pollForValue(
                () => findExplosionOnPage(page, barrelFallbackPos.x, barrelFallbackPos.y, 220, shotStartPerf, null),
                12_000,
                'Бочка взорвалась: событие explosion получено ближним клиентом'
            );
        } finally {
            await page.mouse.up();
        }

        const nearSounds = (await readSoundCalls(page)).filter(
            (s) => s.key === 'barrel_explosion' && s.t >= explosionP1.t - 20 && s.t <= explosionP1.t + 180
        );
        expect(nearSounds.length, 'У ближнего наблюдателя прозвучал barrel_explosion').toBeGreaterThan(0);
        expect(
            nearSounds.some((s) => s.volume >= 0.5 && s.volume <= 1),
            'Громкость взрыва у ближнего наблюдателя в пределах 0.5–1'
        ).toBe(true);
        const dNear = Math.hypot(explosionP1.x - explosionP1.selfX, explosionP1.y - explosionP1.selfY);
        const expectedNearFb = computeExplosionFeedback(dNear, true);
        expect(nearSounds[0].volume).toBeCloseTo(expectedNearFb.volume, 1);

        const nearShakes = (await readShakeCalls(page)).filter(
            (s) => s.duration === 400 && s.intensity > 0 && s.t >= explosionP1.t - 20 && s.t <= explosionP1.t + 180
        );
        expect(
            nearShakes.length,
            'У ближнего наблюдателя сработала тряска камеры от взрыва (shakeMs = 400)'
        ).toBeGreaterThan(0);

        // Тот же взрыв пришёл по WS и на дальнего клиента — клиент сознательно подавил звук и тряску по computeExplosionFeedback.
        const explosionP2 = await pollForValue(
            () => findExplosionOnPage(page2, explosionP1.x, explosionP1.y, 40, explosionP1.t - 900, explosionP1.t),
            5000,
            'Дальний клиент тоже получил серверное событие explosion по WS'
        );

        const farDist = Math.hypot(explosionP2.x - explosionP2.selfX, explosionP2.y - explosionP2.selfY);
        expect(
            farDist,
            'Расстояние дальнего наблюдателя до точки взрыва больше радиуса слышимости 2500'
        ).toBeGreaterThan(2500);
        const expectedFarFb = computeExplosionFeedback(farDist, false);
        expect(expectedFarFb.play).toBe(false);
        expect(expectedFarFb.shakeIntensity).toBe(0);

        const farSounds = (await readSoundCalls(page2)).filter(
            (s) => s.key === 'barrel_explosion' && s.t >= explosionP2.t - 20 && s.t <= explosionP2.t + 180
        );
        const farShakes = (await readShakeCalls(page2)).filter(
            (s) => s.duration === 400 && s.t >= explosionP2.t - 20 && s.t <= explosionP2.t + 180
        );
        expect(farSounds, 'У дальнего наблюдателя звук взрыва подавлен').toEqual([]);
        expect(farShakes, 'У дальнего наблюдателя тряска камеры от взрыва отсутствует').toEqual([]);

        expectNoErrors(errors);
        expectNoErrors(second.errors);
    } finally {
        await second.context.close();
    }
});
