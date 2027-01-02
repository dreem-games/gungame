// oxlint-disable no-await-in-loop
// Waiting for the angle to settle and polling the grenade throw condition must run sequentially.
import type { Page } from '@playwright/test';

import { generateMap } from '../../server/mapGen.ts';
import {
    GRENADE_AMMO_COUNT,
    GRENADE_BOX_COOLDOWN_MS,
    GRENADE_BOX_INTERACT_RANGE,
    GRENADE_RADIUS,
    PLAYER_RADIUS
} from '../../shared/constants.ts';
import {
    castRay,
    colliderFromRecord,
    collidersOverlap,
    makeCircleShape,
    muzzlePosition
} from '../../shared/geometry.ts';
import type { GameScene } from '../../src/scenes/GameScene.ts';
import type { UIScene } from '../../src/scenes/UIScene.ts';

import {
    aimMouseAtWorld,
    expect,
    expectNoErrors,
    moveToward,
    openAndWaitReady,
    readSelf,
    readWsTrace,
    requireSelf,
    tapKey,
    test,
    waitBrowserMs
} from './fixtures.ts';

async function readActionHud(page: Page): Promise<{
    text: string;
    visible: boolean;
    barBgVisible: boolean;
    barFillVisible: boolean;
}> {
    return page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('Нет window.__GAME__');
        const ui = game.scene.getScene('UIScene') as UIScene | null;
        if (!ui) throw new Error('UIScene не найдена');
        const find = (name: string): { text?: string; visible: boolean } | null =>
            ui.children.getByName(name) as unknown as { text?: string; visible: boolean } | null;
        const t = find('actionText');
        return {
            text: t?.text ?? '',
            visible: Boolean(t?.visible),
            barBgVisible: Boolean(find('actionBarBg')?.visible),
            barFillVisible: Boolean(find('actionBarFill')?.visible)
        };
    });
}

interface BoxSceneProbe {
    inVisible: boolean;
    x: number;
    y: number;
    supply: { readyAtMs: number } | undefined;
    hasSupplyKey: boolean;
    spriteTexture: string | null;
    spriteWidth: number | null;
    spriteHeight: number | null;
}

async function readBoxScene(page: Page, boxId: string): Promise<BoxSceneProbe> {
    return page.evaluate(
        ({ id, expectedType }: { id: string; expectedType: string }) => {
            const game = window.__GAME__;
            if (!game) throw new Error('Нет window.__GAME__');
            const gs = game.scene.getScene('GameScene') as GameScene;
            const obj = gs.network.getVisibleObjects().find((o) => o.id === id && o.type === expectedType);
            const view = gs.objectViews.get(id) as
                | { texture: { key: string }; displayWidth: number; displayHeight: number }
                | undefined;
            return {
                inVisible: Boolean(obj),
                x: obj?.x ?? 0,
                y: obj?.y ?? 0,
                supply: obj?.supply,
                hasSupplyKey: Boolean(obj && obj.supply !== undefined),
                spriteTexture: view ? view.texture.key : null,
                spriteWidth: view ? view.displayWidth : null,
                spriteHeight: view ? view.displayHeight : null
            };
        },
        { id: boxId, expectedType: 'grenadeBox' }
    );
}

async function wsSentCount(page: Page, type: string): Promise<number> {
    return (await readWsTrace(page)).sent.filter((m) => m.type === type).length;
}

async function estimatedServerNowMs(page: Page): Promise<number> {
    return page.evaluate(() => {
        const game = window.__GAME__;
        const gs = game?.scene.getScene('GameScene') as GameScene | undefined;
        return gs ? gs.network.getEstimatedServerNowMs() : 0;
    });
}

test('Ящик пополнения гранат: HUD/спрайт, полный запас no-op, E пополняет до 2 и ставит кулдаун 20 с, повторный E на кулдауне no-op, ящик неуязвим к пулям', async ({
    page,
    errors
}) => {
    test.setTimeout(150_000);

    const generated = generateMap(42);
    const boxes = generated.templates.filter((t) => t.type === 'grenadeBox');
    expect(boxes, 'на карте ровно 1 grenadeBox').toHaveLength(1);
    const gbT = boxes[0]!;
    const mapShapes = generated.templates
        .map((t) => colliderFromRecord(t))
        .filter((c): c is NonNullable<typeof c> => c !== null);

    const initial = await openAndWaitReady(page);

    // Choose a point free of cover within interact range (<200) and outside the box OBB (56×38 + r30).
    const offsets = [
        { dx: -140, dy: 0 },
        { dx: 140, dy: 0 },
        { dx: 0, dy: -125 },
        { dx: 0, dy: 125 },
        { dx: -125, dy: 85 },
        { dx: 125, dy: -85 }
    ]
        .map((o) => ({ x: gbT.x + o.dx, y: gbT.y + o.dy }))
        .filter(
            (p) =>
                !mapShapes.some((s) => collidersOverlap(makeCircleShape('p', p.x, p.y, PLAYER_RADIUS + 2), s, 0)) &&
                Math.hypot(p.x - gbT.x, p.y - gbT.y) < GRENADE_BOX_INTERACT_RANGE - 40
        )
        .toSorted(
            (a, b) => Math.hypot(a.x - initial.x, a.y - initial.y) - Math.hypot(b.x - initial.x, b.y - initial.y)
        );
    const spot = offsets[0];
    expect(spot, 'есть свободная точка взаимодействия у ящика').toBeDefined();
    if (!spot) return;

    await moveToward(page, spot.x, spot.y, 20, 60_000);
    await expect
        .poll(
            async () => {
                const s = await readSelf(page);
                return s ? Math.hypot(s.x - gbT.x, s.y - gbT.y) : Infinity;
            },
            { message: 'Герой в радиусе GRENADE_BOX_INTERACT_RANGE от центра ящика' }
        )
        .toBeLessThanOrEqual(GRENADE_BOX_INTERACT_RANGE - 10);

    // The box is visible to the client; its ObjectState and separate 112×76 grenade-box sprite are at the map position.
    await expect.poll(async () => (await readBoxScene(page, gbT.id)).inVisible).toBe(true);
    await expect
        .poll(
            async () => {
                const b = await readBoxScene(page, gbT.id);
                return (
                    b.spriteTexture === 'grenade-box' &&
                    b.spriteWidth !== null &&
                    Math.abs(b.spriteWidth - 112) < 0.5 &&
                    b.spriteHeight !== null &&
                    Math.abs(b.spriteHeight - 76) < 0.5 &&
                    Math.abs(b.x - gbT.x) < 2 &&
                    Math.abs(b.y - gbT.y) < 2
                );
            },
            { message: 'Спрайт ящика grenade-box размером 112×76 стоит на позиции карты' }
        )
        .toBe(true);

    // The server is shared across the run (including --repeat-each): if a previous repeat left the box on cooldown, wait for readiness.
    await expect
        .poll(async () => (await readBoxScene(page, gbT.id)).hasSupplyKey, {
            timeout: GRENADE_BOX_COOLDOWN_MS + 10_000,
            intervals: [200, 500, 1000],
            message: 'Ящик вышел из общего кулдауна и снова готов (supply исчез из дельты)'
        })
        .toBe(false);

    // 1. Full grenade supply: the "Grenade supply full" prompt appears, and E does not start cooldown.
    expect((await requireSelf(page)).grenadeAmmo).toBe(GRENADE_AMMO_COUNT);
    await expect
        .poll(async () => {
            const hud = await readActionHud(page);
            return hud.visible && hud.text === 'Запас гранат полон' && !hud.barBgVisible;
        })
        .toBe(true);

    await tapKey(page, 'KeyE');
    await expect.poll(() => wsSentCount(page, 'interact'), { timeout: 3000 }).toBeGreaterThanOrEqual(1);
    await waitBrowserMs(page, 400);
    expect((await requireSelf(page)).grenadeAmmo).toBe(GRENADE_AMMO_COUNT);
    expect((await readBoxScene(page, gbT.id)).hasSupplyKey, 'при полном запасе ящик остаётся готовым').toBe(false);

    // Throw into a wide clear corridor (pad = 56 around the muzzle line), using the actual settled input.aimAngle:
    // the grenade travels 900 px without touching cover and explodes beyond GRENADE_PUSH_RADIUS (560) from the hero.
    const corridorPad = GRENADE_RADIUS + 40; // 56 px
    const lastInputAimAngle = async (): Promise<number | null> => {
        const trace = await readWsTrace(page);
        for (let i = trace.sent.length - 1; i >= 0; i--) {
            const m = trace.sent[i]!;
            if (m.type === 'input' && typeof m.aimAngle === 'number') return m.aimAngle;
        }
        return null;
    };

    const throwOneGrenade = async (expectedAmmoAfter: number, expectedStartCount: number): Promise<void> => {
        const s = await requireSelf(page);
        let aimed = false;
        for (let i = 0; i < 64 && !aimed; i++) {
            const a = (i * Math.PI * 2) / 64;
            const m0 = muzzlePosition(s.x, s.y, a);
            if (castRay(m0.x, m0.y, Math.cos(a), Math.sin(a), 1100, mapShapes, corridorPad).hit !== null) continue;

            await aimMouseAtWorld(page, s.x + Math.cos(a) * 650, s.y + Math.sin(a) * 650);
            // Wait for predictor.renderAngle to finish turning: two consecutive input.aimAngle reads match.
            const stableDeadline = Date.now() + 3000;
            let settledA: number | null = null;
            while (Date.now() < stableDeadline) {
                const a1 = await lastInputAimAngle();
                await waitBrowserMs(page, 90);
                const a2 = await lastInputAimAngle();
                if (a1 !== null && a2 !== null && a1 === a2) {
                    settledA = a2;
                    break;
                }
            }
            if (settledA === null) continue;

            const m = muzzlePosition(s.x, s.y, settledA);
            if (castRay(m.x, m.y, Math.cos(settledA), Math.sin(settledA), 1100, mapShapes, corridorPad).hit !== null) {
                continue;
            }
            aimed = true;
        }
        expect(aimed, 'найден свободный широкий коридор для полного броска гранаты').toBe(true);

        await page.keyboard.down('KeyG');
        try {
            await expect.poll(() => wsSentCount(page, 'grenadeStart'), { timeout: 4000 }).toBe(expectedStartCount);
            // Full charge (with margin beyond GRENADE_CHARGE_FULL_MS = 1000 ms) gives exactly GRENADE_MAX_SPEED_PX_PER_SEC.
            const t0 = await estimatedServerNowMs(page);
            await expect
                .poll(async () => (await estimatedServerNowMs(page)) - t0 >= 1100, { timeout: 5000 })
                .toBe(true);
        } finally {
            await page.keyboard.up('KeyG');
        }
        await expect.poll(() => wsSentCount(page, 'grenadeEnd'), { timeout: 3000 }).toBe(expectedStartCount);
        await expect.poll(async () => (await requireSelf(page)).grenadeAmmo, { timeout: 4000 }).toBe(expectedAmmoAfter);
    };

    // 2. Throw 1 grenade (consumed on throw) → the prompt changes to "Replenish grenades" → E refills to exactly 2 and starts cooldown.
    await throwOneGrenade(1, 1);
    await expect
        .poll(async () => {
            const hud = await readActionHud(page);
            return hud.visible && hud.text === '[E / X] Пополнить гранаты' && !hud.barBgVisible;
        })
        .toBe(true);

    await tapKey(page, 'KeyE');
    await expect.poll(async () => (await requireSelf(page)).grenadeAmmo, { timeout: 5000 }).toBe(GRENADE_AMMO_COUNT);
    await expect.poll(async () => (await readBoxScene(page, gbT.id)).hasSupplyKey, { timeout: 5000 }).toBe(true);
    const readyAt1 = (await readBoxScene(page, gbT.id)).supply?.readyAtMs;
    expect(typeof readyAt1).toBe('number');

    await expect
        .poll(async () => {
            const hud = await readActionHud(page);
            const m = /^Пополнение гранат: (\d+) с$/.exec(hud.text);
            return (
                hud.visible &&
                m !== null &&
                Number(m[1]) >= 15 &&
                Number(m[1]) <= 20 &&
                hud.barBgVisible &&
                hud.barFillVisible
            );
        })
        .toBe(true);

    // 3. While the box is on cooldown, use another grenade and press E: no refill and no reset of readyAtMs.
    const afterThrow1Est = await estimatedServerNowMs(page);
    await expect
        .poll(async () => (await estimatedServerNowMs(page)) - afterThrow1Est >= 1200, { timeout: 5000 })
        .toBe(true);
    await throwOneGrenade(1, 2);

    await tapKey(page, 'KeyE');
    await expect.poll(() => wsSentCount(page, 'interact'), { timeout: 3000 }).toBeGreaterThanOrEqual(3);
    await waitBrowserMs(page, 400);
    expect((await requireSelf(page)).grenadeAmmo, 'на кулдауне E не выдаёт гранаты').toBe(1);
    expect((await readBoxScene(page, gbT.id)).supply?.readyAtMs, 'readyAtMs кулдауна не сбросился').toBe(readyAt1);
    expect((await readActionHud(page)).text).toMatch(/^Пополнение гранат: \d+ с$/);

    // 4. Box immunity to bullets: move ~320 px away to a point with clear muzzle LOS to the box and shoot.
    let shootSpot: { x: number; y: number } | null = null;
    for (let i = 0; i < 72 && !shootSpot; i++) {
        const a = (i * Math.PI * 2) / 72;
        const cand = { x: gbT.x + Math.cos(a) * 320, y: gbT.y + Math.sin(a) * 320 };
        if (mapShapes.some((s) => collidersOverlap(makeCircleShape('s', cand.x, cand.y, PLAYER_RADIUS + 4), s, 0))) {
            continue;
        }
        const angle = Math.atan2(gbT.y - cand.y, gbT.x - cand.x);
        const m = muzzlePosition(cand.x, cand.y, angle);
        const ray = castRay(m.x, m.y, Math.cos(angle), Math.sin(angle), 1200, mapShapes, 4);
        if (ray.hit !== null && ray.hit.id === gbT.id) shootSpot = cand;
    }
    expect(shootSpot, 'найдена точка с чистым прострелом дула в ящик').not.toBeNull();
    if (shootSpot) {
        await moveToward(page, shootSpot.x, shootSpot.y, 24, 20_000);
        await aimMouseAtWorld(page, gbT.x, gbT.y);
        const beforeImpacts = (await readWsTrace(page)).received.reduce<number>((acc, m) => {
            if (!Array.isArray(m.events)) return acc;
            const evs = m.events as Array<{ type?: unknown; id?: unknown }>;
            return acc + evs.filter((e) => e.type === 'impact' && e.id === gbT.id).length;
        }, 0);
        await page.mouse.down();
        try {
            await expect
                .poll(
                    async () => {
                        const trace = await readWsTrace(page);
                        return trace.received.reduce<number>((acc, m) => {
                            if (!Array.isArray(m.events)) return acc;
                            const evs = m.events as Array<{ type?: unknown; id?: unknown; surface?: unknown }>;
                            return (
                                acc +
                                evs.filter((e) => e.type === 'impact' && e.id === gbT.id && e.surface === 'metal')
                                    .length
                            );
                        }, 0);
                    },
                    { timeout: 6000, message: 'По ящику пришёл impact surface=metal (пули остановлены корпусом)' }
                )
                .toBeGreaterThan(beforeImpacts);
        } finally {
            await page.mouse.up();
        }

        const boxAfterShots = await readBoxScene(page, gbT.id);
        expect(boxAfterShots.inVisible, 'ящик не разрушен и не удалён после попаданий пуль').toBe(true);
        expect(boxAfterShots.x).toBeCloseTo(gbT.x, 0);
        expect(boxAfterShots.y).toBeCloseTo(gbT.y, 0);
        expect(boxAfterShots.supply?.readyAtMs, 'стрельба не меняет серверный кулдаун ящика').toBe(readyAt1);
    }

    expectNoErrors(errors);
});
