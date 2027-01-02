// oxlint-disable no-await-in-loop
// Aim, line-of-fire search and stepwise server polling loops are sequential by scenario design.
import type { Page } from '@playwright/test';

import { GRENADE_AMMO_COUNT, PLAYER_RADIUS, WALL_THICKNESS, WORLD_SIZE } from '../../shared/constants.ts';
import { castRay, colliderFromState, resolveCircle } from '../../shared/geometry.ts';
import type { ColliderShape } from '../../shared/geometry.ts';
import { muzzlePosition } from '../../shared/geometry.ts';
import type { ObjectState } from '../../shared/protocol.ts';
import { WEAPONS } from '../../shared/weapons.ts';
import { DEAD_FRAMES, DEAD_FRAMES_MASKED, pickSkinVariant } from '../../src/player/heroFrame.ts';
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

function meanOf(xs: readonly number[]): number {
    return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function vecSub(a: { x: number; y: number }, b: { x: number; y: number }): { x: number; y: number } {
    return { x: a.x - b.x, y: a.y - b.y };
}

function vecDot(a: { x: number; y: number }, b: { x: number; y: number }): number {
    return a.x * b.x + a.y * b.y;
}

function vecNorm(a: { x: number; y: number }): number {
    return Math.hypot(a.x, a.y);
}

function dirForKey(key: string): { x: number; y: number } {
    if (key === 'KeyW') return { x: 0, y: -1 };
    if (key === 'KeyS') return { x: 0, y: 1 };
    if (key === 'KeyA') return { x: -1, y: 0 };
    return { x: 1, y: 0 };
}

function corrOf(a: readonly number[], b: readonly number[]): number {
    const ma = meanOf(a);
    const mb = meanOf(b);
    let num = 0;
    let da = 0;
    let db = 0;
    for (let i = 0; i < a.length; i++) {
        const xa = a[i] - ma;
        const xb = b[i] - mb;
        num += xa * xb;
        da += xa * xa;
        db += xb * xb;
    }
    return num / Math.sqrt(da * db);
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
                if (!(s?.weaponId === weaponId && s.switchRemainingMs === 0)) return false;
                return page.evaluate((expectedWeaponFrame) => {
                    const g = window.__GAME__;
                    if (!g) return false;
                    const lh = (g.scene.getScene('GameScene') as GameScene).localHero;
                    return (
                        lh.weaponSprite.frame.name === expectedWeaponFrame &&
                        lh.weaponSprite.visible &&
                        lh.weaponSprite.scaleX === 1 &&
                        lh.weaponSprite.scaleY === 1
                    );
                }, `weapon_${weaponId}`);
            },
            { timeout: 8000, message: `Переключение оружия на ${weaponId} и кадр слоя оружия` }
        )
        .toBe(true);
}

test('13. Геймпад: прицел стиком у левого края карты, Y = 1 reload, A переподключает', async ({
    page,
    context,
    errors
}) => {
    test.setTimeout(120_000);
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
        // Move the hero to the left edge of the arena to check rest against the wall and sliding along the perimeter.
        const start = await requireSelf(page);
        const mySkin = pickSkinVariant(start.id);
        const masked = mySkin === 1;
        const idleFrameSelf = masked ? 'hero_m' : 'hero';

        await moveToward(page, 215, start.y, 35, 30_000);
        await expect.poll(async () => (await requireSelf(page)).x, { timeout: 5000 }).toBeLessThan(300);

        interface TorsoSample {
            timeMs: number;
            selfX: number;
            selfY: number;
            selfVx: number;
            body: { x: number; y: number };
            feet: Array<{ x: number; y: number }>;
            legsVisible: number;
            legsBelowBody: boolean;
            legLRot: number;
            legRRot: number;
            heroFrame: string;
            torsoRot: number;
            renderAngle: number;
            armURot: number;
            armBRot: number;
            glovePosDiff: number;
            gloveRotDiff: number;
            scaleOk: boolean;
            layersVisible: boolean;
        }
        const recordTorso = (ms: number): Promise<TorsoSample[]> =>
            page.evaluate(
                (durationMs) =>
                    new Promise<TorsoSample[]>((resolve) => {
                        const game = window.__GAME__;
                        if (!game) throw new Error('no __GAME__');
                        const gs = game.scene.getScene('GameScene') as GameScene;
                        const out: TorsoSample[] = [];
                        const t0 = performance.now();
                        let lastGameTime = Number.NaN;
                        const tick = (): void => {
                            const self = gs.network.self;
                            const lh = gs.localHero;
                            const sp = lh.sprite;
                            const w = lh.weaponSprite;
                            const au = lh.armU;
                            const ab = lh.armB;
                            const gl = lh.gloves;
                            const legsVis = (lh.legL.visible ? 1 : 0) + (lh.legR.visible ? 1 : 0);
                            if (self && gs.time.now !== lastGameTime) {
                                lastGameTime = gs.time.now;
                                out.push({
                                    timeMs: gs.time.now,
                                    selfX: self.x,
                                    selfY: self.y,
                                    selfVx: self.vx,
                                    body: { x: sp.x, y: sp.y },
                                    feet: [lh.legL, lh.legR].map(({ x, y }) => ({ x, y })),
                                    legsVisible: legsVis,
                                    legsBelowBody:
                                        lh.legL.depth < sp.depth && lh.legR.depth < sp.depth && lh.legL.depth > 1.5,
                                    legLRot: lh.legL.rotation,
                                    legRRot: lh.legR.rotation,
                                    heroFrame: String(sp.frame.name),
                                    torsoRot: sp.rotation,
                                    renderAngle: lh.predictor.renderAngle,
                                    armURot: Math.atan2(
                                        Math.sin(au.rotation - sp.rotation),
                                        Math.cos(au.rotation - sp.rotation)
                                    ),
                                    armBRot: Math.atan2(
                                        Math.sin(ab.rotation - sp.rotation),
                                        Math.cos(ab.rotation - sp.rotation)
                                    ),
                                    glovePosDiff: Math.hypot(gl.x - w.x, gl.y - w.y),
                                    gloveRotDiff: Math.abs(
                                        Math.atan2(
                                            Math.sin(gl.rotation - w.rotation),
                                            Math.cos(gl.rotation - w.rotation)
                                        )
                                    ),
                                    scaleOk:
                                        sp.scaleX === 1 &&
                                        sp.scaleY === 1 &&
                                        w.scaleX === 1 &&
                                        w.scaleY === 1 &&
                                        au.scaleX === 1 &&
                                        au.scaleY === 1 &&
                                        ab.scaleX === 1 &&
                                        ab.scaleY === 1 &&
                                        gl.scaleX === 1 &&
                                        gl.scaleY === 1 &&
                                        lh.legL.scaleX >= 0.5 - 1e-9 &&
                                        lh.legL.scaleX <= 1.4 + 1e-9 &&
                                        lh.legL.scaleY === 1 &&
                                        lh.legR.scaleX >= 0.5 - 1e-9 &&
                                        lh.legR.scaleX <= 1.4 + 1e-9 &&
                                        lh.legR.scaleY === 1,
                                    layersVisible: w.visible && au.visible && ab.visible && gl.visible
                                });
                            }
                            if (performance.now() - t0 < durationMs) requestAnimationFrame(tick);
                            else resolve(out);
                        };
                        requestAnimationFrame(tick);
                    }),
                ms
            );
        // At rest/against the wall, heels do not drift in world space across consecutive frames after 200 ms stabilization (<0.05 px).
        const expectStationaryFeet = (rows: TorsoSample[], label: string): void => {
            expect(rows.length, `${label}: выборка кадров покоя непуста`).toBeGreaterThanOrEqual(10);
            for (let i = 1; i < rows.length; i++) {
                const a = rows[i - 1];
                const b = rows[i];
                for (let leg = 0; leg < 2; leg++) {
                    const drift = Math.hypot(b.feet[leg].x - a.feet[leg].x, b.feet[leg].y - a.feet[leg].y);
                    expect(drift, `${label}: дрейф пятки ${leg} на неподвижном кадре`).toBeLessThan(0.05);
                }
            }
        };
        const expectIdleTorso = (allRows: TorsoSample[], minMeanVx: number): void => {
            expect(allRows.length).toBeGreaterThanOrEqual(15);
            const meanVx = allRows.reduce((acc, r) => acc + r.selfVx, 0) / allRows.length;
            expect(meanVx, 'Сервер при упоре в периметр отдаёт желаемую скорость в стену').toBeLessThan(minMeanVx);
            const xs = allRows.map((r) => r.selfX);
            expect(Math.max(...xs) - Math.min(...xs), 'Серверная позиция у стены стоит').toBeLessThan(0.5);
            for (const r of allRows) {
                expect(r.legsVisible, 'Базовые векторные ноги видны под корпусом живого героя').toBe(2);
                expect(r.legsBelowBody, 'Ноги на глубине ниже торса (фон), но выше гильз').toBe(true);
                expect(r.heroFrame).toBe(idleFrameSelf);
                expect(r.scaleOk).toBe(true);
                expect(r.layersVisible).toBe(true);
                expect(r.glovePosDiff, 'Перчатки на стволе (не дёргаются отдельно)').toBeLessThan(1e-6);
                expect(r.gloveRotDiff).toBeLessThan(1e-6);
                expect(
                    Math.abs(r.armURot),
                    'При упоре в стену плечи стоят (без марша на месте и дыхания)'
                ).toBeLessThan(1e-6);
                expect(Math.abs(r.armBRot)).toBeLessThan(1e-6);
            }
            const tStart = allRows[0].timeMs;
            const rows = allRows.filter((r) => r.timeMs - tStart >= 200);
            expect(rows.length, 'У стены после 200 мс стабилизации остаётся окно кадров').toBeGreaterThanOrEqual(10);
            expectStationaryFeet(rows, 'Упор в периметр');
        };

        try {
            await page.keyboard.down('KeyA');
            await expect.poll(async () => (await requireSelf(page)).x, { timeout: 5000 }).toBeLessThanOrEqual(158.5);
            await waitBrowserMs(page, 450);
            expectIdleTorso(await recordTorso(700), -200);

            await page.keyboard.down('ShiftLeft');
            await waitBrowserMs(page, 450);
            expectIdleTorso(await recordTorso(650), -400);
            await page.keyboard.up('ShiftLeft');
            await page.keyboard.up('KeyA');
            await waitBrowserMs(page, 200);

            const yBeforeSlide = (await requireSelf(page)).y;
            await page.keyboard.down('KeyA');
            await page.keyboard.down('KeyW');
            await waitBrowserMs(page, 600);
            const slideRows = await recordTorso(600);
            expect(slideRows.length).toBeGreaterThanOrEqual(15);
            expect(
                yBeforeSlide - slideRows[slideRows.length - 1].selfY,
                'Вдоль стены герой скользит вверх'
            ).toBeGreaterThan(100);
            for (const r of slideRows) {
                expect(r.selfX).toBeLessThan(164);
                expect(r.legsVisible).toBe(2);
                expect(r.legsBelowBody).toBe(true);
                expect(r.glovePosDiff).toBeLessThan(1e-6);
                expect(r.heroFrame).toBe(idleFrameSelf);
                expect(r.scaleOk).toBe(true);
                expect(r.layersVisible).toBe(true);
            }
            expect(
                new Set(slideRows.map((r) => `${r.armURot.toFixed(3)}:${r.armBRot.toFixed(3)}`)).size,
                'При скольжении вдоль стены процедурно двигаются плечи (не статичная поза)'
            ).toBeGreaterThanOrEqual(4);
        } finally {
            await page.keyboard.up('KeyA');
            await page.keyboard.up('KeyW');
            await page.keyboard.up('ShiftLeft');
        }
        await waitBrowserMs(page, 300);

        // 1) Rest + circular aim rotation: rotate around the head center, gloves stay on the gun, feet hold world anchors.
        const screenHero = await page.evaluate(() => {
            const game = window.__GAME__;
            if (!game) throw new Error('no __GAME__');
            const gs = game.scene.getScene('GameScene') as GameScene;
            const cam = gs.cameras.main;
            return {
                x: (gs.localHero.sprite.x - cam.worldView.x) * cam.zoom,
                y: (gs.localHero.sprite.y - cam.worldView.y) * cam.zoom
            };
        });
        const vpForIdle = page.viewportSize() ?? { width: 1280, height: 720 };
        const clampScreenX = (x: number): number => Math.max(12, Math.min(vpForIdle.width - 12, x));
        const clampScreenY = (y: number): number => Math.max(12, Math.min(vpForIdle.height - 12, y));
        await page.mouse.move(clampScreenX(screenHero.x + 160), clampScreenY(screenHero.y));
        await waitBrowserMs(page, 150);
        const idleSpinPromise = recordTorso(2200);
        for (let i = 0; i <= 14; i++) {
            const a = (i / 14) * Math.PI * 4; // two full cursor revolutions around the hero (within the viewport)
            await page.mouse.move(
                clampScreenX(screenHero.x + Math.cos(a) * 200),
                clampScreenY(screenHero.y + Math.sin(a) * 200)
            );
            await waitBrowserMs(page, 70);
        }
        const idleRows = await idleSpinPromise;
        expect(idleRows.length).toBeGreaterThanOrEqual(10);
        let aimTravel = 0;
        let legTravelL = 0;
        let legTravelR = 0;
        for (let i = 0; i < idleRows.length; i++) {
            const r = idleRows[i];
            expect(r.legsVisible).toBe(2);
            expect(r.heroFrame).toBe(idleFrameSelf);
            expect(r.scaleOk).toBe(true);
            expect(r.layersVisible).toBe(true);
            expect(r.glovePosDiff, 'В покое и при повороте мыши ладони остаются на стволе').toBeLessThan(1e-6);
            expect(r.gloveRotDiff).toBeLessThan(1e-6);
            expect(Math.abs(r.armURot), 'В покое при вращении мыши плечи не качаются').toBeLessThan(1e-6);
            expect(Math.abs(r.armBRot)).toBeLessThan(1e-6);
            if (i > 0) {
                aimTravel += angleDiffAbs(r.torsoRot, idleRows[i - 1].torsoRot);
                legTravelL += angleDiffAbs(r.legLRot, idleRows[i - 1].legLRot);
                legTravelR += angleDiffAbs(r.legRRot, idleRows[i - 1].legRRot);
            }
        }
        expect(aimTravel, 'Контроль: торс при этом реально развернулся за курсором').toBeGreaterThan(4.0);
        expect(legTravelL, 'В покое ноги не вращаются за прицелом (legL угловой ход < 0.1)').toBeLessThan(0.1);
        expect(legTravelR, 'В покое ноги не вращаются за прицелом (legR угловой ход < 0.1)').toBeLessThan(0.1);
        expectStationaryFeet(idleRows, 'Покой при круговом прицеле');

        // 2) Forward, backward and sideways: shoulders stay unchanged, feet step without slipping on fixed world anchors along the key direction.
        // Find the nearest point to the current position with a clear corridor >= 840 px along d for both phases of the window.
        const findCorridorStart = (d: { x: number; y: number }): Promise<{ x: number; y: number } | null> =>
            page.evaluate(
                ({ dx, dy, minB, worldSize, padR }) => {
                    const game = window.__GAME__;
                    if (!game) throw new Error('no __GAME__');
                    const gs = game.scene.getScene('GameScene') as GameScene;
                    const self = gs.network.self;
                    if (!self) return null;
                    const colliders = (
                        gs as unknown as {
                            colliders: Array<{
                                kind: string;
                                x: number;
                                y: number;
                                halfW: number;
                                halfH: number;
                                angle: number;
                                r: number;
                            }>;
                        }
                    ).colliders;
                    const freePoint = (px: number, py: number, r: number): boolean => {
                        if (px < minB || py < minB || px > worldSize - minB || py > worldSize - minB) return false;
                        for (const c of colliders) {
                            if (c.kind === 'circle') {
                                if (Math.hypot(px - c.x, py - c.y) < c.r + r) return false;
                            } else {
                                const vx = px - c.x;
                                const vy = py - c.y;
                                const ca = Math.cos(c.angle);
                                const sa = Math.sin(c.angle);
                                const lx = Math.abs(vx * ca + vy * sa);
                                const ly = Math.abs(-vx * sa + vy * ca);
                                if (lx <= c.halfW + r && ly <= c.halfH + r) return false;
                            }
                        }
                        return true;
                    };
                    const offsets: Array<[number, number]> = [[0, 0]];
                    for (const radius of [120, 240, 360, 480, 720, 960]) {
                        for (let a = 0; a < 16; a++) {
                            const ang = (a * Math.PI * 2) / 16;
                            offsets.push([Math.cos(ang) * radius, Math.sin(ang) * radius]);
                        }
                    }
                    for (const [ox, oy] of offsets) {
                        const cx = self.x + ox;
                        const cy = self.y + oy;
                        let ok = true;
                        for (let s = -30; s <= 840; s += 30) {
                            if (!freePoint(cx + dx * s, cy + dy * s, padR)) {
                                ok = false;
                                break;
                            }
                        }
                        if (ok) return { x: cx, y: cy };
                    }
                    return null;
                },
                {
                    dx: d.x,
                    dy: d.y,
                    minB: WALL_THICKNESS + PLAYER_RADIUS + 40,
                    worldSize: WORLD_SIZE,
                    padR: PLAYER_RADIUS + 8
                }
            );

        const runGait = async (
            key: string,
            aimDx: number,
            aimDy: number,
            holdMs = 1250
        ): Promise<{ rows: TorsoSample[]; dx: number; dy: number }> => {
            const d = dirForKey(key);
            const spot = await findCorridorStart(d);
            expect(spot, `Свободный коридор вдоль ${key} найден рядом с текущей позицией`).not.toBeNull();
            if (spot) {
                const cur = await requireSelf(page);
                if (Math.hypot(spot.x - cur.x, spot.y - cur.y) > 25) {
                    await moveToward(page, spot.x, spot.y, 20, 12_000);
                }
            }
            await waitBrowserMs(page, 200);
            const before = await requireSelf(page);
            await aimMouseAtWorld(page, before.x + aimDx, before.y + aimDy);
            await waitBrowserMs(page, 280);
            const s0 = await requireSelf(page);
            await page.keyboard.down(key);
            try {
                await expect
                    .poll(
                        async () => {
                            const s = await requireSelf(page);
                            return Math.hypot(s.vx, s.vy);
                        },
                        { timeout: 3000 }
                    )
                    .toBeGreaterThan(50);
                // Allow 350 ms of transition before the steady-motion window (no less than 350 ms).
                await waitBrowserMs(page, 350);
                const rows = await recordTorso(holdMs);
                const s1 = await requireSelf(page);
                return { rows, dx: s1.x - s0.x, dy: s1.y - s0.y };
            } finally {
                await page.keyboard.up(key);
                await waitBrowserMs(page, 200);
            }
        };

        const expectWorldStepGait = (rows: TorsoSample[], d: { x: number; y: number }, label: string): void => {
            expect(rows.length, `${label}: записано достаточно игровых кадров`).toBeGreaterThanOrEqual(20);
            expect(
                new Set(rows.map((r) => r.timeMs)).size,
                `${label}: выборки по разным игровым кадрам`
            ).toBeGreaterThanOrEqual(20);
            for (const r of rows) {
                expect(r.legsVisible).toBe(2);
                expect(r.legsBelowBody).toBe(true);
                expect(r.heroFrame).toBe(idleFrameSelf);
                expect(r.scaleOk).toBe(true);
                expect(r.layersVisible).toBe(true);
                expect(r.glovePosDiff).toBeLessThan(1e-6);
                expect(r.gloveRotDiff).toBeLessThan(1e-6);
                expect(angleDiffAbs(r.torsoRot, r.renderAngle)).toBeLessThan(0.04);
            }
            const first = rows[0];
            const last = rows[rows.length - 1];
            expect(
                vecDot(vecSub(last.body, first.body), d),
                `${label}: смещение визуального тела вдоль d > 240`
            ).toBeGreaterThan(240);

            for (let i = 0; i < 2; i++) {
                let holds = 0,
                    swaps = 0,
                    progress = 0,
                    worst = 0,
                    was = false;
                for (let k = 1; k < rows.length; k++) {
                    const a = rows[k - 1],
                        b = rows[k];
                    const step = vecDot(vecSub(b.body, a.body), d);
                    const df = vecSub(b.feet[i], a.feet[i]);
                    if (step < 1) {
                        was = false;
                        continue;
                    }
                    const fixed = vecNorm(df) < 0.05;
                    if (fixed) {
                        holds++;
                        if (!was) swaps++;
                    }
                    was = fixed;
                    progress += vecDot(df, d);
                    worst = Math.min(worst, vecDot(df, d));
                }
                expect(holds, `${label} нога ${i}: неподвижных кадров опоры`).toBeGreaterThanOrEqual(4);
                expect(swaps, `${label} нога ${i}: смен опоры (не статичная и не вечный мах)`).toBeGreaterThanOrEqual(
                    2
                );
                expect(progress, `${label} нога ${i}: продвижение пятки по ходу движения`).toBeGreaterThan(150);
                expect(worst, `${label} нога ${i}: пятка не откатывается назад относительно хода`).toBeGreaterThan(-2);
            }

            const starts: Array<{ t: number; leg: number }> = [];
            for (let i = 0; i < 2; i++) {
                let was = false;
                for (let k = 1; k < rows.length; k++) {
                    const a = rows[k - 1],
                        b = rows[k];
                    const step = vecDot(vecSub(b.body, a.body), d);
                    if (step < 1) {
                        was = false;
                        continue;
                    }
                    const fixed = vecNorm(vecSub(b.feet[i], a.feet[i])) < 0.05;
                    if (fixed && !was) starts.push({ t: b.timeMs, leg: i });
                    was = fixed;
                }
            }
            starts.sort((a, b) => a.t - b.t || a.leg - b.leg);
            const seq = starts.map((s) => s.leg);
            const hasOrder = (firstLeg: number, secondLeg: number): boolean => {
                let stage = 0;
                for (const leg of seq) {
                    if (stage === 0 && leg === firstLeg) stage = 1;
                    else if (stage === 1 && leg === secondLeg) stage = 2;
                    else if (stage === 2 && leg === firstLeg) return true;
                }
                return false;
            };
            expect(
                hasOrder(0, 1) || hasOrder(1, 0),
                `${label}: чередование начал опор L→R→L или R→L→R (фактически ${seq.join('')})`
            ).toBe(true);
        };

        const fwdG = await runGait('KeyD', 450, 0);
        expect(fwdG.dx).toBeGreaterThan(80);
        const fwdU = fwdG.rows.map((r) => r.armURot);
        const fwdB = fwdG.rows.map((r) => r.armBRot);
        for (const r of fwdG.rows) {
            expect(Math.cos(r.torsoRot)).toBeGreaterThan(0.8);
        }
        expectWorldStepGait(fwdG.rows, { x: 1, y: 0 }, 'fwd');
        expect(corrOf(fwdU, fwdB), 'fwd: верхнее и нижнее плечи работают в противофазе').toBeLessThan(-0.8);
        expect(Math.abs(meanOf(fwdU))).toBeLessThan(0.04);
        expect(new Set(fwdU.map((v) => v.toFixed(3))).size).toBeGreaterThanOrEqual(6);

        // Walking backward: same movement (KeyD -> right), but aim left; feet step along the world path without moonwalking.
        const backG = await runGait('KeyD', -450, 0);
        expect(backG.dx).toBeGreaterThan(80);
        const backU = backG.rows.map((r) => r.armURot);
        const backB = backG.rows.map((r) => r.armBRot);
        for (const r of backG.rows) {
            expect(r.glovePosDiff, 'back: перчатки держатся на стволе при ходьбе назад').toBeLessThan(1e-6);
            expect(Math.cos(r.torsoRot)).toBeLessThan(-0.8);
        }
        expectWorldStepGait(backG.rows, { x: 1, y: 0 }, 'back');
        expect(meanOf(backU), 'back: плечи поданы назад (отрицательное среднее угла плеча)').toBeLessThan(-0.018);
        expect(meanOf(backB)).toBeLessThan(-0.012);
        expect(corrOf(backU, backB)).toBeLessThan(0.5);

        // Sideways: aim right, move vertically toward the map center; feet step along the actual world path.
        const curForStrafe = await requireSelf(page);
        const strafeDown = curForStrafe.y < WORLD_SIZE / 2;
        const stG = await runGait(strafeDown ? 'KeyS' : 'KeyW', 450, 0);
        const expectDir = strafeDown ? 1 : -1;
        expect(stG.dy * expectDir, 'strafe: знак перемещения в мире совпадает с клавишей').toBeGreaterThan(70);
        const stU = stG.rows.map((r) => r.armURot);
        const stB = stG.rows.map((r) => r.armBRot);
        for (const r of stG.rows) {
            expect(Math.cos(r.torsoRot)).toBeGreaterThan(0.8);
        }
        const stD = { x: 0, y: expectDir };
        expectWorldStepGait(stG.rows, stD, strafeDown ? 'strafeDown' : 'strafeUp');
        const stNormal = { x: -stD.y, y: stD.x };
        const pL = stG.rows.map((r) => vecDot(vecSub(r.feet[0], r.body), stD));
        const pR = stG.rows.map((r) => vecDot(vecSub(r.feet[1], r.body), stD));
        const qL = stG.rows.map((r) => vecDot(vecSub(r.feet[0], r.body), stNormal));
        const qR = stG.rows.map((r) => vecDot(vecSub(r.feet[1], r.body), stNormal));
        const stdDev = (xs: number[]): number => {
            const m = meanOf(xs);
            return Math.sqrt(meanOf(xs.map((v) => (v - m) * (v - m))));
        };
        expect(corrOf(pL, pR), 'strafe: продольные координаты стоп вдоль пути в противофазе').toBeLessThan(-0.8);
        expect(stdDev(pL), 'strafe L: стопы шагают вдоль пути (std(p) > std(q)+1.5)').toBeGreaterThan(stdDev(qL) + 1.5);
        expect(stdDev(pR), 'strafe R: стопы шагают вдоль пути (std(p) > std(q)+1.5)').toBeGreaterThan(stdDev(qR) + 1.5);
        expect(corrOf(stU, stB), 'strafe: плечи идут согласованно в сторону шага').toBeGreaterThan(0.8);
        if (strafeDown) {
            expect(meanOf(stU)).toBeGreaterThan(0.016);
            expect(meanOf(stB)).toBeGreaterThan(0.013);
        } else {
            expect(meanOf(stU)).toBeLessThan(-0.016);
            expect(meanOf(stB)).toBeLessThan(-0.013);
        }

        // Place the mouse to the right deliberately: the right stick must take priority over cursor/camera.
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

        // Fire one mouse shot so the magazine is not full and the server accepts reload.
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

        // Hold Y (buttons[3]) for 300 ms → exactly 1 type:'reload' message over WS.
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

        // Connection loss → overlay → the A button (buttons[0]) press edge calls retryNow without a keyboard.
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
    await installSoundSpy(page);
    await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const w = window as unknown as { reloadSoundStops?: number };
        w['reloadSoundStops'] = 0;
        const orig = game.sound.removeByKey.bind(game.sound);
        game.sound.removeByKey = (key: string): number => {
            const removed = orig(key);
            if (key === 'reload' && removed > 0) w['reloadSoundStops'] = (w['reloadSoundStops'] ?? 0) + removed;
            return removed;
        };
    });
    const reloadStops = (): Promise<number> =>
        page.evaluate(() => (window as unknown as { reloadSoundStops?: number })['reloadSoundStops'] ?? 0);
    const reloadSoundCount = async (): Promise<number> =>
        (await readSoundCalls(page)).filter((c) => c.key === 'reload').length;

    // Full magazine: the server rejects reload, so no reload sound plays.
    await tapKey(page, 'KeyR');
    await waitBrowserMs(page, 300);
    expect(await reloadSoundCount(), 'R на полном магазине не даёт звука перезарядки').toBe(0);

    // Manual reload of a partially empty rifle: the server confirms the start and the sound plays exactly once.
    await aimMouseAtWorld(page, initial.x + 400, initial.y);
    await page.mouse.down();
    try {
        await expect.poll(async () => (await requireSelf(page)).ammo, { timeout: 4000 }).toBe(initial.ammo - 1);
    } finally {
        await page.mouse.up();
    }
    await tapKey(page, 'KeyR');
    await expect.poll(async () => (await requireSelf(page)).reloadRemainingMs, { timeout: 3000 }).toBeGreaterThan(0);
    await expect.poll(reloadSoundCount, { timeout: 2000 }).toBe(1);
    await tapKey(page, 'KeyR');
    await waitBrowserMs(page, 200);
    expect(await reloadSoundCount(), 'Повторный R во время перезарядки не перезапускает звук').toBe(1);
    const stopsBeforeManualCancel = await reloadStops();

    // 1) First shot immediately after click (< 1 s from browser mousedown): the server accepts it and reduces ammo by 1.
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

    // 2) Key 2 → assaultRifle (24 rounds), canceling the rifle reload in progress and stopping its sound.
    await switchAndWaitWeapon(page, 'Digit2', 'assaultRifle');
    await expect
        .poll(reloadStops, { timeout: 2000, message: 'Смена оружия обрывает звук отменённой перезарядки' })
        .toBeGreaterThan(stopsBeforeManualCancel);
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

    // 3) Hold LMB with the assault rifle → ammo reaches 0, server reloads, no projectile during reload.
    const arPos = await requireSelf(page);
    await aimMouseAtWorld(page, arPos.x + 520, arPos.y);
    await page.mouse.down();
    try {
        await expect
            .poll(async () => (await requireSelf(page)).ammo, { timeout: 8000, intervals: [25, 50, 100] })
            .toBe(0);
        // Release LMB as soon as the magazine empties (at the start of the 2.7 s reload), not after the 1.2 s polling window:
        // otherwise CDP delay could deliver mouseup at the end of reload and the server could fire in the same tick (ammo 23).
        await page.mouse.up();

        const reloadWindow = await page.evaluate(
            () =>
                new Promise<{
                    samples: number;
                    allAmmoZero: boolean;
                    allReloading: boolean;
                    barSeenVisible: boolean;
                    maxBarScale: number;
                    laserHiddenInReload: boolean;
                    weaponTiltSeen: boolean;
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
                    let laserHiddenInReload = true;
                    let weaponTiltSeen = false;
                    const timer = setInterval(() => {
                        const gs = game.scene.getScene('GameScene') as GameScene as GameScene;
                        const ui = game.scene.getScene('UIScene') as UIScene;
                        const self = gs.network.self;
                        samples += 1;
                        if (self) {
                            if (self.ammo !== 0) allAmmoZero = false;
                            if (!(self.reloadRemainingMs > 0)) allReloading = false;
                            else {
                                if (gs.localHero.laser.visible) laserHiddenInReload = false;
                                if (
                                    Math.abs(gs.localHero.weaponSprite.rotation - gs.localHero.sprite.rotation) > 0.01
                                ) {
                                    weaponTiltSeen = true;
                                }
                            }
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
                                laserHiddenInReload,
                                weaponTiltSeen,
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
        expect(
            reloadWindow.laserHiddenInReload,
            'Во время перезарядки лазер скрыт, чтобы не расходиться с наклонённым стволом'
        ).toBe(true);
        expect(reloadWindow.weaponTiltSeen, 'Во время перезарядки слой оружия реально анимируется (наклоняется)').toBe(
            true
        );
        const shotsInReloadWindow = (await readOwnShotTimes(page)).filter(
            (s) => s.playerId === initial.id && s.t >= reloadWindow.t0 && s.t <= reloadWindow.t1
        );
        expect(shotsInReloadWindow, 'За окно перезарядки от игрока не пришло ни одного playerShot').toEqual([]);
    } finally {
        // Release LMB before the 2.7-second reload ends to check that the magazine returns to maxAmmo.
        await page.mouse.up();
    }

    const arReloadSounds = await reloadSoundCount();
    expect(arReloadSounds, 'Автоперезарядка AR добавила ровно один звук перезарядки').toBe(2);
    const stopsBeforeNaturalEnd = await reloadStops();

    await expect
        .poll(
            async () => {
                const s = await requireSelf(page);
                return s.ammo === WEAPONS.assaultRifle.maxAmmo && s.reloadRemainingMs === 0;
            },
            { timeout: 6000, message: 'По окончании перезарядки сервер вернул maxAmmo = 24' }
        )
        .toBe(true);
    expect(await reloadSoundCount(), 'За всю автоперезарядку AR сыграл ровно один клип').toBe(2);
    expect(await reloadStops(), 'Естественное завершение не обрезает звук принудительно').toBe(stopsBeforeNaturalEnd);
    await expect
        .poll(
            async () => {
                const ui = await readUiFields(page);
                return ui && ui.ammoText === '24 / ∞' && !ui.reloadVisible;
            },
            { timeout: 4000 }
        )
        .toBe(true);

    // 4) Switch with 3 (shotgun) → shoot → switch with 1 (rifle) during reload cancels the reload.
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

    // Switch to rifle midway through shotgun reload; reloadRemainingMs must become 0.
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
    await expect.poll(reloadSoundCount, { timeout: 2000 }).toBe(3);
    await expect.poll(reloadStops, { timeout: 2000 }).toBeGreaterThan(stopsBeforeNaturalEnd);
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

    // Shell casings render strictly below the hero's body (depth 1.5 < torso 2).
    const shellStart = await requireSelf(page);
    await aimMouseAtWorld(page, shellStart.x + 400, shellStart.y);
    if (shellStart.ammo === 0) {
        await tapKey(page, 'KeyR');
        await expect.poll(async () => (await requireSelf(page)).ammo, { timeout: 5000 }).toBeGreaterThan(0);
    }
    await page.mouse.down();
    try {
        await expect
            .poll(async () => (await requireSelf(page)).ammo, { timeout: 5000 })
            .toBeLessThan(shellStart.ammo || 30);
    } finally {
        await page.mouse.up();
    }
    const shellDepths = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const heroDepth = gs.localHero.sprite.depth;
        const depths: number[] = [];
        for (const c of gs.children.list) {
            const obj = c as unknown as { visible: boolean; active: boolean; depth: number; frame?: { name: string } };
            if (obj.visible && obj.active && obj.frame?.name === 'shell') depths.push(obj.depth);
        }
        return { heroDepth, depths };
    });
    expect(shellDepths.depths.length, 'После выстрелов в сцене есть видимые гильзы').toBeGreaterThan(0);
    for (const d of shellDepths.depths) {
        expect(d).toBeLessThan(shellDepths.heroDepth);
        expect(d).toBeLessThan(2);
    }

    expectNoErrors(errors);
});

/** Brings players closer with guaranteed direct line of sight (no crate on the shot ray). */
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
        await Promise.all([installSoundSpy(page), installSoundSpy(page2)]);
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

        // The victim hears damage at full volume, and the death sound plays exactly once per death.
        const victimCalls = (await readSoundCalls(page2)).filter(
            (c) => c.key === 'death' || c.key === 'damage_1' || c.key === 'damage_2'
        );
        const ownDeathSounds = victimCalls.filter((c) => c.key === 'death');
        const ownDamageSounds = victimCalls.filter((c) => c.key !== 'death');
        expect(ownDeathSounds.length, 'При смерти свой звук death проигрался ровно 1 раз').toBe(1);
        expect(ownDamageSounds.length, 'При получении урона играют damage_1 или damage_2').toBeGreaterThan(0);
        expect(
            ownDamageSounds.every((c) => c.volume === 1),
            'Свой урон звучит с volume = 1'
        ).toBe(true);
        const shooterDeathSounds = (await readSoundCalls(page)).filter((c) => c.key === 'death');
        expect(shooterDeathSounds.length, 'Стрелок в 430 px слышит смерть ближнего противника').toBeGreaterThanOrEqual(
            1
        );

        const p2Skin = pickSkinVariant(p2Id);
        const p2DeadFrames: readonly string[] = p2Skin === 1 ? DEAD_FRAMES_MASKED : DEAD_FRAMES;
        await expect
            .poll(
                async () =>
                    page.evaluate(
                        ({ rid, frames }) => {
                            const game = window.__GAME__;
                            if (!game) return false;
                            const sp = (game.scene.getScene('GameScene') as GameScene).remoteSprites.get(rid);
                            return sp ? (frames as readonly string[]).includes(String(sp.frame.name)) : false;
                        },
                        { rid: p2Id, frames: p2DeadFrames }
                    ),
                { timeout: 5000 }
            )
            .toBe(true);
        const remoteCorpseFrame = await page.evaluate((rid) => {
            const game = window.__GAME__;
            if (!game) return '';
            const sp = (game.scene.getScene('GameScene') as GameScene).remoteSprites.get(rid);
            return sp ? String(sp.frame.name) : '';
        }, p2Id);
        expect(p2DeadFrames).toContain(remoteCorpseFrame);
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
                deadLegsVisible: gs ? (gs.localHero.legL.visible ? 1 : 0) + (gs.localHero.legR.visible ? 1 : 0) : -1,
                torsoScaleX: gs ? gs.localHero.sprite.scaleX : -1,
                torsoScaleY: gs ? gs.localHero.sprite.scaleY : -1,
                ownCorpseFrame: gs ? String(gs.localHero.sprite.frame.name) : ''
            };
        }, p2Id);
        const dmgSummary = await readPlayerDamagedSummary(page2, p2Id);
        expect(dmgSummary.count).toBeGreaterThan(0);
        expect(flashInfo.damageFlashCount).toBeGreaterThan(0);
        expect(
            flashInfo.deadLegsVisible,
            'У мёртвого локального героя ноги скрыты вместе с остальным живым ригом'
        ).toBe(0);
        expect(flashInfo.torsoScaleX, 'Труп своего героя не масштабируется: scaleX = 1').toBe(1);
        expect(flashInfo.torsoScaleY, 'Труп своего героя не масштабируется: scaleY = 1').toBe(1);
        expect(p2DeadFrames).toContain(flashInfo.ownCorpseFrame);
        const remoteCorpseLater = await page.evaluate((rid) => {
            const game = window.__GAME__;
            if (!game) return '';
            const sp = (game.scene.getScene('GameScene') as GameScene).remoteSprites.get(rid);
            return sp ? String(sp.frame.name) : '';
        }, p2Id);
        expect(remoteCorpseLater, 'Выбранный кадр смерти стабилен, пока игрок мёртв').toBe(remoteCorpseFrame);
        expect(
            flashInfo.ownCorpseFrame,
            'У погибшего и у наблюдателя один и тот же кадр смерти (по id и teleportSeq)'
        ).toBe(remoteCorpseFrame);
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

        const deadLayersHidden = await page2.evaluate(() => {
            const g = window.__GAME__;
            if (!g) return false;
            const lh = (g.scene.getScene('GameScene') as GameScene).localHero;
            return (
                !lh.armU.visible &&
                !lh.armB.visible &&
                !lh.weaponSprite.visible &&
                !lh.gloves.visible &&
                !lh.legL.visible &&
                !lh.legR.visible &&
                lh.sprite.visible
            );
        });
        expect(deadLayersHidden, 'У мёртвого локального героя труп виден, а живые слои рук, ног и оружия скрыты').toBe(
            true
        );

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
        expect(revived.frame).toBe(p2Skin === 1 ? 'hero_m' : 'hero');
        expect(revived.laser).toBe(true);
        expect(revived.hpScale).toBe(1);
        await expect
            .poll(
                async () =>
                    page2.evaluate(() => {
                        const game = window.__GAME__;
                        const gs = game ? (game.scene.getScene('GameScene') as GameScene) : null;
                        return gs ? (gs.localHero.legL.visible ? 1 : 0) + (gs.localHero.legR.visible ? 1 : 0) : -1;
                    }),
                { timeout: 3000 }
            )
            .toBe(2);
        expect(
            await page2.evaluate(() => {
                const g = window.__GAME__;
                return g ? (g.scene.getScene('GameScene') as GameScene).localHero.sprite.scaleX : -1;
            })
        ).toBe(1);
        // After respawn all layers are visible: shoulders/legs move on movement start at scale=1, and gloves hold the gun.
        const expectedAliveFrame = p2Skin === 1 ? 'hero_m' : 'hero';
        await page2.keyboard.down('KeyD');
        try {
            await expect
                .poll(
                    async () =>
                        page2.evaluate((aliveFrame) => {
                            const game = window.__GAME__;
                            const gs = game ? (game.scene.getScene('GameScene') as GameScene) : null;
                            if (!gs) return false;
                            const lh = gs.localHero;
                            return (
                                lh.legL.visible &&
                                lh.legR.visible &&
                                lh.gloves.visible &&
                                String(lh.sprite.frame.name) === aliveFrame &&
                                lh.armU.visible &&
                                lh.armB.visible &&
                                lh.weaponSprite.visible &&
                                lh.armU.scaleX === 1 &&
                                lh.armB.scaleX === 1 &&
                                lh.legL.scaleX >= 0.5 - 1e-9 &&
                                lh.legL.scaleX <= 1.4 + 1e-9 &&
                                Math.hypot(lh.gloves.x - lh.weaponSprite.x, lh.gloves.y - lh.weaponSprite.y) < 1e-3 &&
                                Math.abs(lh.armU.rotation - lh.sprite.rotation) > 0.01
                            );
                        }, expectedAliveFrame),
                    { timeout: 5000 }
                )
                .toBe(true);
        } finally {
            await page2.keyboard.up('KeyD');
            await waitBrowserMs(page2, 200);
        }
        expect((await readWsTrace(page2)).closes).toEqual([]);
        await expect
            .poll(async () => {
                const ov = await readOverlay(page2);
                return Boolean(ov && !ov.visible);
            })
            .toBe(true);
        const deathCallsAfterRevive = (await readSoundCalls(page2)).filter((c) => c.key === 'death');
        expect(deathCallsAfterRevive.length, 'После возрождения звук смерти не повторяется без новой смерти').toBe(1);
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
        // Large window for the distant observer: dynamic viewRadius (~3200+) covers the 2550–2690 px ring.
        await page2.setViewportSize({ width: 2560, height: 1440 });
        await Promise.all([openAndWaitReady(page), openAndWaitReady(page2)]);

        let barrels = (await getVisibleObjects(page)).filter((o) => o.type === 'barrel');
        if (barrels.length === 0) {
            await moveToward(page, WORLD_SIZE / 2, WORLD_SIZE / 2, 800, 20_000).catch(() => undefined);
            barrels = (await getVisibleObjects(page)).filter((o) => o.type === 'barrel');
        }
        expect(barrels.length, 'В зоне видимости есть бочки для подрыва').toBeGreaterThan(0);

        // Find a nearby shooter position 330–680 px from the barrel with clear line of fire and outside the lethal damage zone.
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
                    // The standing point may be blocked by a crate; try the next point around the barrel.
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

        // The distant observer (2560×1440 window, dynamic viewRadius >= 3200) moves to the 2550–2690 px ring around the barrel:
        // the explosion event arrives over WS, but distance exceeds EXPLOSION_AUDIBLE_RADIUS (2500) and EXPLOSION_SHAKE_RADIUS (1800).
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
                // Try the next point on the ring.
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

        // Recheck aim and line of fire to the barrel before shooting.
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

        // The same explosion reached the distant client over WS; computeExplosionFeedback deliberately suppressed sound and shake.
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

test('19. Гранаты: G и LB бросают по зарядке, HUD из self.grenadeAmmo, спрайт grenade и взрыв по фитилю', async ({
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
        (window as unknown as { padState?: PadMock })['padState'] = pad;
        Object.defineProperty(navigator, 'getGamepads', {
            configurable: true,
            writable: true,
            value: (): PadMock[] => {
                pad.timestamp = performance.now();
                return [pad];
            }
        });
    });

    const initial = await openAndWaitReady(page);
    expect(initial.grenadeAmmo).toBe(GRENADE_AMMO_COUNT);
    await installSoundSpy(page);

    const readGrenadeHud = (): Promise<{ text: string; iconFrame: string; iconTexture: string; iconAlpha: number }> =>
        page.evaluate(() => {
            const game = window.__GAME__;
            if (!game) throw new Error('no __GAME__');
            const ui = game.scene.getScene('UIScene') as UIScene;
            return {
                text: ui.grenadeText.text,
                iconFrame: String(ui.grenadeIcon.frame.name),
                iconTexture: ui.grenadeIcon.texture.key,
                iconAlpha: ui.grenadeIcon.alpha
            };
        });
    await expect.poll(async () => (await readGrenadeHud()).text, { timeout: 5000 }).toBe('2');
    const hud0 = await readGrenadeHud();
    expect(hud0.iconFrame).toBe('grenade');
    expect(hud0.iconTexture).toBe('projectiles');

    const wsCount = async (type: string): Promise<number> =>
        (await readWsTrace(page)).sent.filter((m) => m.type === type).length;
    expect(await wsCount('grenadeStart')).toBe(0);

    // 1) Hold G: exactly 1 grenadeStart is sent; the grenade has NOT been thrown yet.
    const s0 = await requireSelf(page);
    await aimMouseAtWorld(page, s0.x + 500, s0.y + 120);
    await page.keyboard.down('KeyG');
    await expect.poll(() => wsCount('grenadeStart'), { timeout: 3000 }).toBe(1);
    await waitBrowserMs(page, 350);
    expect(await wsCount('grenadeEnd')).toBe(0);
    expect((await requireSelf(page)).grenadeAmmo).toBe(2);

    // 2) Release G: exactly 1 grenadeEnd, consumption only from server self, HUD and sprite update.
    await page.keyboard.up('KeyG');
    await expect.poll(() => wsCount('grenadeEnd'), { timeout: 3000 }).toBe(1);
    await expect.poll(async () => (await requireSelf(page)).grenadeAmmo, { timeout: 3000 }).toBe(1);
    await expect.poll(async () => (await readGrenadeHud()).text, { timeout: 3000 }).toBe('1');

    const readFirstGrenadeView = (): Promise<{
        id: string;
        frame: string;
        texture: string;
        scaleX: number;
        scaleY: number;
    } | null> =>
        page.evaluate(() => {
            const game = window.__GAME__;
            if (!game) throw new Error('no __GAME__');
            const gs = game.scene.getScene('GameScene') as GameScene;
            for (const [id, view] of gs.objectViews) {
                if (view.getData('objType') !== 'grenade') continue;
                return {
                    id,
                    frame: String(view.frame.name),
                    texture: view.texture.key,
                    scaleX: view.scaleX,
                    scaleY: view.scaleY
                };
            }
            return null;
        });
    await expect.poll(readFirstGrenadeView, { timeout: 3000 }).not.toBeNull();
    const gv = await readFirstGrenadeView();
    expect(gv).not.toBeNull();
    if (!gv) throw new Error('grenade view missing');
    expect(gv.frame).toBe('grenade');
    expect(gv.texture).toBe('projectiles');
    expect(Math.abs(gv.scaleX - gv.scaleY), 'Пропорции кадра гранаты не искажены в квадрат').toBeLessThan(1e-6);

    // 3) Fuse explosion: grenade disappears from objectViews, snapshots contain explosion kind='grenade', and explosion sound plays.
    await expect
        .poll(
            async () =>
                page.evaluate((grenadeId) => {
                    const game = window.__GAME__;
                    if (!game) return true;
                    const gs = game.scene.getScene('GameScene') as GameScene;
                    return gs.objectViews.has(grenadeId);
                }, gv.id),
            { timeout: 6000 }
        )
        .toBe(false);
    const traceAfterBoom = await readWsTrace(page);
    const grenadeBoomEvents = traceAfterBoom.received.filter((m) => {
        if (!Array.isArray(m.events)) return false;
        const events = m.events as Array<{ type?: unknown; kind?: unknown }>;
        return events.some((e) => e.type === 'explosion' && e.kind === 'grenade');
    });
    expect(grenadeBoomEvents.length, 'По WS пришло серверное событие explosion kind=grenade').toBeGreaterThanOrEqual(1);
    const boomSounds = (await readSoundCalls(page)).filter((c) => c.key === 'barrel_explosion');
    expect(
        boomSounds.length,
        'Взрыв гранаты проиграл звук barrel_explosion через playServerEventsFeedback'
    ).toBeGreaterThanOrEqual(1);
    expect((await requireSelf(page)).grenadeAmmo).toBe(1);

    // 4) Throw the second grenade with gamepad LB (index 4): hold → release → ammo 0 and dimmed icon.
    const setLb = (down: boolean): Promise<void> =>
        page.evaluate((isDown) => {
            const w = window as unknown as { padState?: { buttons: Array<{ pressed: boolean; value: number }> } };
            const pad = w['padState'];
            if (!pad) throw new Error('no padState');
            pad.buttons[4].pressed = isDown;
            pad.buttons[4].value = isDown ? 1 : 0;
        }, down);

    await setLb(true);
    await expect.poll(() => wsCount('grenadeStart'), { timeout: 3000 }).toBe(2);
    await waitBrowserMs(page, 250);
    expect(await wsCount('grenadeEnd'), 'LB удерживается — grenadeEnd ещё не уходит').toBe(1);
    await setLb(false);
    await expect.poll(() => wsCount('grenadeEnd'), { timeout: 3000 }).toBe(2);
    await expect.poll(async () => (await requireSelf(page)).grenadeAmmo, { timeout: 3000 }).toBe(0);
    await expect.poll(async () => (await readGrenadeHud()).text, { timeout: 3000 }).toBe('0');
    await expect.poll(async () => (await readGrenadeHud()).iconAlpha, { timeout: 3000 }).toBeLessThan(1);

    // 5) With zero grenades the client sends no new grenadeStart, and the counter never goes negative.
    await tapKey(page, 'KeyG');
    await waitBrowserMs(page, 300);
    expect(await wsCount('grenadeStart'), 'При grenadeAmmo=0 клиент не шлёт grenadeStart').toBe(2);
    expect((await requireSelf(page)).grenadeAmmo).toBe(0);
    expectNoErrors(errors);
});
