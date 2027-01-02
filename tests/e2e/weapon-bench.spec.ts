import fs from 'node:fs';

import type { Page } from '@playwright/test';

import { generateMap } from '../../server/mapGen.ts';
import { WEAPON_BENCH_INTERACT_RANGE } from '../../shared/constants.ts';
import type { ObjectState } from '../../shared/protocol.ts';
import { UPGRADED_WEAPONS, WEAPONS, type WeaponId } from '../../shared/weapons.ts';
import type { GameScene } from '../../src/scenes/GameScene.ts';
import type { UIScene } from '../../src/scenes/UIScene.ts';
import { DEPTHS } from '../../src/view/depths.ts';

import {
    expect,
    expectNoErrors,
    moveToward,
    openAndWaitReady,
    readSelf,
    requireSelf,
    tapKey,
    test,
    waitBrowserMs
} from './fixtures.ts';

// Expected side view on the tray: a base guns frame or gun-up-* texture, without loading Phaser in Node.
const UP_TRAY_TEXTURE: Record<WeaponId, string> = {
    rifle: 'gun-up-rifle',
    assaultRifle: 'gun-up-smg',
    shotgun: 'gun-up-shotgun'
};

const GUNS_JSON = JSON.parse(fs.readFileSync(new URL('../../public/assets/ui/guns.json', import.meta.url), 'utf8')) as {
    frames: Record<string, { frame: { w: number; h: number } }>;
};

function expectedTrayItem(weaponId: WeaponId, upgraded: boolean): { textureKey: string; frameName: string } {
    return upgraded
        ? { textureKey: UP_TRAY_TEXTURE[weaponId], frameName: '__BASE' }
        : { textureKey: 'guns', frameName: WEAPONS[weaponId].iconFrame };
}

function expectedTrayAspect(weaponId: WeaponId): number {
    const f = GUNS_JSON.frames[WEAPONS[weaponId].iconFrame].frame;
    return f.h / f.w;
}

function hasExpectedTrayItem(sc: BenchSceneProbe, weaponId: WeaponId, upgraded: boolean): boolean {
    const expected = expectedTrayItem(weaponId, upgraded);
    return sc.trayItems.some((t) => t.textureKey === expected.textureKey && t.frameName === expected.frameName);
}

function slotDigitKey(weaponId: WeaponId): string {
    return weaponId === 'rifle' ? 'Digit1' : weaponId === 'assaultRifle' ? 'Digit2' : 'Digit3';
}

async function readBenchHud(page: Page): Promise<{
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

interface BenchSceneProbe {
    benchInVisible: boolean;
    benchUpgrade: ObjectState['upgrade'] | null;
    benchHasUpgradeKey: boolean;
    trayItems: Array<{ textureKey: string; frameName: string }>;
    trayAspect: number | null;
    trayDepth: number | null;
    worldProgressVisible: boolean;
    worldProgressWidth: number;
    actionObjectCount: number;
}

async function readBenchScene(page: Page): Promise<BenchSceneProbe> {
    return page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('Нет window.__GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const bench = gs.network.getVisibleObjects().find((o) => o.type === 'weaponBench');
        const children = gs.children.getAll() as unknown as Array<{
            name?: string;
            visible: boolean;
            depth: number;
            displayWidth: number;
            frame?: { name?: string };
            texture?: { key?: string };
            displayHeight?: number;
        }>;
        const tray = children.filter((o) => o.name === 'benchTrayItem' && o.visible);
        const fill = children.find((o) => o.name === 'benchProgressFill');
        return {
            benchInVisible: Boolean(bench),
            benchUpgrade: bench?.upgrade ?? null,
            benchHasUpgradeKey: Boolean(bench && 'upgrade' in bench && bench.upgrade !== undefined),
            trayItems: tray.map((o) => ({
                textureKey: String(o.texture?.key ?? ''),
                frameName: String(o.frame?.name ?? '')
            })),
            trayAspect: tray.length > 0 ? Number(tray[0].displayHeight) / tray[0].displayWidth : null,
            trayDepth: tray.length > 0 ? tray[0].depth : null,
            worldProgressVisible: Boolean(fill?.visible),
            worldProgressWidth: fill?.displayWidth ?? 0,
            actionObjectCount: children.filter((o) => o.name === 'benchBlueGlow').length
        };
    });
}

test('Станок модификации: E кладка → 7 с зарядки (HUD/лоток/прогресс/блок слота) → забор улучшенного и аудит views', async ({
    page,
    errors
}) => {
    test.setTimeout(120_000);

    // The E2E web server map is deterministic (GameServer defaults to mapSeed = 42).
    const generated = generateMap(42);
    const benchTemplates = generated.templates.filter((t) => t.type === 'weaponBench');
    expect(benchTemplates, 'на карте ровно 1 станок').toHaveLength(1);
    const benchT = benchTemplates[0];
    expect(benchT !== undefined).toBe(true);
    if (!benchT) return;

    const initial = await openAndWaitReady(page);
    // The bench side nearest the hero's start is in range but outside the OBB (halfH 60 + r 30 = 90 on y, 96 + 30 = 126 on x).
    const offsets = [
        { x: benchT.x - 145, y: benchT.y },
        { x: benchT.x + 145, y: benchT.y },
        { x: benchT.x, y: benchT.y - 132 },
        { x: benchT.x, y: benchT.y + 132 }
    ];
    offsets.sort((a, b) => Math.hypot(a.x - initial.x, a.y - initial.y) - Math.hypot(b.x - initial.x, b.y - initial.y));
    const spot = offsets[0];
    if (!spot) return;

    await moveToward(page, spot.x, spot.y, 22, 50_000);

    await expect
        .poll(
            async () => {
                const s = await readSelf(page);
                return s ? Math.hypot(s.x - benchT.x, s.y - benchT.y) : Infinity;
            },
            { message: 'Герой в радиусе WEAPON_BENCH_INTERACT_RANGE - 20 от центра станка' }
        )
        .toBeLessThanOrEqual(WEAPON_BENCH_INTERACT_RANGE - 20);

    // The bench is visible to the client (within viewRadius), its coordinates match the map, and the bottom prompt is visible.
    await expect.poll(async () => (await readBenchScene(page)).benchInVisible).toBe(true);
    const seenBench = await page.evaluate(() => {
        const game = window.__GAME__;
        const gs = game?.scene.getScene('GameScene') as GameScene | null;
        const b = gs?.network.getVisibleObjects().find((o) => o.type === 'weaponBench');
        return b ? { id: b.id, x: b.x, y: b.y } : null;
    });
    expect(seenBench).not.toBeNull();
    expect(Math.abs((seenBench?.x ?? 0) - benchT.x)).toBeLessThan(2);
    expect(Math.abs((seenBench?.y ?? 0) - benchT.y)).toBeLessThan(2);

    await expect.poll(async () => (await readBenchHud(page)).visible).toBe(true);
    const idleHud = await readBenchHud(page);
    expect(idleHud.text).toBe('[E / X] Улучшить');
    expect(idleHud.barBgVisible).toBe(false);

    const beforeDeposit = await requireSelf(page);
    const w = beforeDeposit.weaponId;
    expect(beforeDeposit.upgradedWeaponIds?.includes(w) ?? false).toBe(false);

    // 2. Pressing E deposits the current weapon on the bench.
    await tapKey(page, 'KeyE');

    await expect
        .poll(
            async () => {
                const s = await readSelf(page);
                const sc = await readBenchScene(page);
                return Boolean(
                    s?.benchedWeaponIds?.includes(w) &&
                    s.weaponId !== w &&
                    sc.benchUpgrade &&
                    sc.benchUpgrade.upgraded === false &&
                    typeof sc.benchUpgrade.readyAtMs === 'number' &&
                    hasExpectedTrayItem(sc, w, false)
                );
            },
            { timeout: 12_000, message: 'Сданный слот в benchedWeaponIds, оружие переключено, upgrade и лоток видны' }
        )
        .toBe(true);

    const chargingHud = await readBenchHud(page);
    expect(chargingHud.visible).toBe(true);
    expect(chargingHud.text).toBe('Модификация…');
    const chargingScene = await readBenchScene(page);
    expect(chargingScene.trayDepth).toBe(DEPTHS.crateItem);
    expect(chargingScene.trayAspect, 'оружие на лотке с видом сбоку в исходных пропорциях кадра').toBeCloseTo(
        expectedTrayAspect(w),
        3
    );
    expect(chargingScene.worldProgressVisible).toBe(true);
    expect(chargingScene.worldProgressWidth).toBeGreaterThan(0);
    expect(chargingScene.worldProgressWidth).toBeLessThanOrEqual(120.5);
    // The prompt is visible, but the box creates no extra objectViews keys (checked by the 1:1 audit below).

    // 3. Pressing E again during charging does not change readyAtMs or the item.
    const readyAtBeforeRepeat = chargingScene.benchUpgrade?.readyAtMs;
    await tapKey(page, 'KeyE');
    await waitBrowserMs(page, 250);
    const repeatScene = await readBenchScene(page);
    expect(repeatScene.benchUpgrade?.weaponId).toBe(w);
    expect(repeatScene.benchUpgrade?.readyAtMs).toBe(readyAtBeforeRepeat);
    expect(repeatScene.benchUpgrade?.upgraded).toBe(false);

    // The deposited slot cannot be selected, either by a direct network command or a keyboard digit.
    const currentBeforeSwitchTry = (await requireSelf(page)).weaponId;
    await page.evaluate((weaponId) => {
        const game = window.__GAME__;
        const gs = game?.scene.getScene('GameScene') as GameScene | null;
        gs?.network.sendSwitchWeapon(weaponId);
    }, w);
    await tapKey(page, slotDigitKey(w));
    await waitBrowserMs(page, 450);
    await expect.poll(async () => (await requireSelf(page)).weaponId).toBe(currentBeforeSwitchTry);
    expect((await requireSelf(page)).weaponId).not.toBe(w);
    // 4. Wait for readiness by condition (timeout ≥ 12 s, not a blind sleep).
    await expect
        .poll(async () => (await readBenchScene(page)).benchUpgrade?.upgraded, {
            timeout: 15_000,
            intervals: [100, 200, 300],
            message: 'Станок перешёл в upgraded === true'
        })
        .toBe(true);

    await expect
        .poll(
            async () => {
                const sc = await readBenchScene(page);
                const hud = await readBenchHud(page);
                return (
                    hasExpectedTrayItem(sc, w, true) &&
                    !sc.worldProgressVisible &&
                    hud.text === '[E / X] Забрать' &&
                    hud.visible &&
                    !hud.barBgVisible &&
                    !hud.barFillVisible
                );
            },
            { timeout: 5000, message: 'На лотке улучшенный кадр, прогресс скрыт, подсказка «Забрать»' }
        )
        .toBe(true);
    const readyScene = await readBenchScene(page);
    expect(readyScene.trayAspect ?? 0).toBeCloseTo(expectedTrayAspect(w), 3);

    // Retrieve with E.
    await tapKey(page, 'KeyE');
    await expect
        .poll(
            async () => {
                const s = await readSelf(page);
                const sc = await readBenchScene(page);
                return Boolean(
                    s &&
                    s.weaponId === w &&
                    s.upgradedWeaponIds?.includes(w) &&
                    s.ammo === UPGRADED_WEAPONS[w].maxAmmo &&
                    !(s.benchedWeaponIds ?? []).includes(w) &&
                    !sc.benchHasUpgradeKey
                );
            },
            { timeout: 10_000, message: 'Получен улучшенный слот с полным магазином, ящик пуст' }
        )
        .toBe(true);

    // Audit: objectViews keys match visible server object IDs 1:1, with no phantom overlays or physics bodies.
    await expect
        .poll(
            async () =>
                page.evaluate(() => {
                    const game = window.__GAME__;
                    if (!game) return false;
                    const gs = game.scene.getScene('GameScene') as GameScene;
                    const netIds = gs.network
                        .getVisibleObjects()
                        .map((o) => o.id)
                        .toSorted();
                    const viewIds = [...gs.objectViews.keys()].toSorted();
                    if (netIds.join(',') !== viewIds.join(',')) return false;
                    for (const view of gs.objectViews.values()) {
                        const body = (view as unknown as { body?: unknown }).body;
                        if (body !== undefined && body !== null) return false;
                    }
                    return true;
                }),
            { timeout: 5000, message: 'objectViews совпадает 1:1 с серверными объектами и без body' }
        )
        .toBe(true);

    expectNoErrors(errors);
});
