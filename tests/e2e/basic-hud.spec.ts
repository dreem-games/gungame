import { castRay, colliderFromState } from '../../shared/geometry.ts';
import type { GameScene } from '../../src/scenes/GameScene.ts';

import {
    expect,
    expectNoErrors,
    getVisibleObjects,
    openAndWaitReady,
    requireSelf,
    test,
    waitBrowserMs
} from './fixtures.ts';
import { scenario1WelcomeAndCleanStart, scenario2HudAndOrbitron } from './sharedScenarios.ts';

test('1. Загрузка: welcome, baseline, isReady за ≤10 с, чистый экран и консоль', async ({ page, errors }) => {
    await scenario1WelcomeAndCleanStart(page, errors);
});

test('2. HUD на старте: иконка оружия, патроны, HP, стамина и шрифт Orbitron', async ({ page, errors }) => {
    await scenario2HudAndOrbitron(page, errors);
});

test('3. Скорость локального героя и реконсиляция без рывков на кадрах снапшотов', async ({ page, errors }) => {
    test.setTimeout(60_000);
    await openAndWaitReady(page);
    // Даём герою встать на месте, чтобы стартовое движение не портило базовую точку.
    await waitBrowserMs(page, 350);
    const clearCorridor = async (tries: number): Promise<void> => {
        if (tries <= 0) return;
        const s = await requireSelf(page);
        const objs = await getVisibleObjects(page);
        const shapes = objs.map((o) => colliderFromState(o)).filter((x): x is NonNullable<typeof x> => x !== null);
        if (castRay(s.x, s.y, 1, 0, 420, shapes, 32).hit === null) return;
        await page.keyboard.down('KeyW');
        await waitBrowserMs(page, 380);
        await page.keyboard.up('KeyW');
        await waitBrowserMs(page, 180);
        return clearCorridor(tries - 1);
    };
    await clearCorridor(6);

    interface MoveSample {
        t: number;
        x: number;
        selfX: number;
        vx: number;
        ageMs: number;
        teleportSeq: number;
    }
    type RecorderWindow = Window & { __moveRec?: { active: boolean; samples: MoveSample[] } };

    await page.evaluate(() => {
        interface Sample {
            t: number;
            x: number;
            selfX: number;
            vx: number;
            ageMs: number;
            teleportSeq: number;
        }
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const w = window as unknown as { __moveRec?: { active: boolean; samples: Sample[] } };
        const rec: { active: boolean; samples: Sample[] } = { active: true, samples: [] };
        w['__moveRec'] = rec;
        const tick = (): void => {
            if (!rec.active) return;
            const gs = game.scene.getScene('GameScene') as GameScene;
            const net = gs.network;
            const self = net.self;
            rec.samples.push({
                t: performance.now(),
                x: gs.localHero.sprite.x,
                selfX: self ? self.x : NaN,
                vx: self ? self.vx : 0,
                ageMs: net.getSnapshotAgeMs(),
                teleportSeq: self ? self.teleportSeq : -1
            });
            requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
    });

    await page.keyboard.down('KeyD');
    const downT = await page.evaluate(() => performance.now());
    await waitBrowserMs(page, 800);
    await page.keyboard.up('KeyD');
    const upT = await page.evaluate(() => performance.now());
    await waitBrowserMs(page, 600);

    const samples = await page.evaluate((): MoveSample[] => {
        const w = window as unknown as RecorderWindow;
        const rec = w['__moveRec'];
        if (!rec) return [];
        rec.active = false;
        return rec.samples.slice();
    });

    const holdSamples = samples.filter((s) => s.t >= downT - 80 && s.t <= upT + 30);
    expect(holdSamples.length, 'Достаточно rAF-сэмплов за окно удержания KeyD').toBeGreaterThanOrEqual(20);

    let minDeltaX = Infinity;
    for (let i = 1; i < holdSamples.length; i++) {
        const dx = holdSamples[i].x - holdSamples[i - 1].x;
        if (dx < minDeltaX) minDeltaX = dx;
    }
    expect(minDeltaX, 'Визуальная позиция монотонно идёт вправо без откатов назад > 5 px').toBeGreaterThanOrEqual(-5);
    const totalMove = holdSamples[holdSamples.length - 1].x - holdSamples[0].x;
    expect(totalMove, 'Герой реально прошёл вправо за 800 мс').toBeGreaterThan(150);

    const steadySamples = samples.filter((s) => s.t >= downT + 400 && s.t <= upT);
    expect(steadySamples.length, 'Есть сэмплы после 400 мс движения').toBeGreaterThan(5);
    let maxLagAfter400 = 0;
    for (const s of steadySamples) {
        const extrapolatedServerX = s.selfX + s.vx * (Math.min(s.ageMs, 100) / 1000);
        const lag = Math.abs(s.x - extrapolatedServerX);
        if (lag > maxLagAfter400) maxLagAfter400 = lag;
    }
    expect(
        maxLagAfter400,
        'Отставание визуала от экстраполированной серверной позиции ≤ 30 px после 400 мс'
    ).toBeLessThanOrEqual(30);

    // Отсутствие скачка > 40 px между соседними rAF-кадрами (в том числе на кадрах прихода снапшотов), кроме телепорта.
    let maxStepPx = 0;
    let snapshotArrivalChecks = 0;
    for (let i = 1; i < samples.length; i++) {
        const cur = samples[i];
        const prev = samples[i - 1];
        const step = Math.abs(cur.x - prev.x);
        if (cur.teleportSeq === prev.teleportSeq && step > maxStepPx) maxStepPx = step;
        if (cur.teleportSeq === prev.teleportSeq && cur.ageMs < prev.ageMs) {
            snapshotArrivalChecks += 1;
            expect(step, 'На кадре прихода снапшота нет скачка > 40 px').toBeLessThanOrEqual(40);
        }
    }
    expect(snapshotArrivalChecks, 'В записи были кадры с приходом снапшотов').toBeGreaterThan(10);
    expect(maxStepPx).toBeLessThanOrEqual(40);

    const afterStop = await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) throw new Error('no __GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        const self = gs.network.self;
        if (!self) throw new Error('no self после остановки');
        return {
            visualX: gs.localHero.sprite.x,
            selfX: self.x,
            vx: self.vx,
            ageMs: gs.network.getSnapshotAgeMs()
        };
    });
    const serverEstimate = afterStop.selfX + afterStop.vx * (Math.min(afterStop.ageMs, 100) / 1000);
    expect(
        Math.abs(afterStop.visualX - serverEstimate),
        'Через 600 мс после KeyD.up ошибка визуала к серверу < 3 px'
    ).toBeLessThan(3);
    expect(Math.abs(afterStop.visualX - afterStop.selfX)).toBeLessThan(3);

    expectNoErrors(errors);
});
