import { expect, projectBaseURL, readSelf, readWsTrace, tapKey, test } from './fixtures.ts';
import {
    scenario12ProtocolGarbageResilience,
    scenario17AssetsAndViews,
    scenario1WelcomeAndCleanStart,
    scenario2HudAndOrbitron,
    scenario7ProjectileViewLifecycle
} from './sharedScenarios.ts';

test('1 (prod). Прод-бандл подключается (welcome + baseline), __GAME__ отсутствует, консоль чистая', async ({
    page,
    errors
}) => {
    test.setTimeout(60_000);
    await scenario1WelcomeAndCleanStart(page, errors);
    expect(await page.evaluate(() => window.__GAME__ === undefined)).toBe(true);
});

test('2 (prod). HUD/шрифт Orbitron и серверное начальное ammo на prod-бандле', async ({ page, errors }) => {
    test.setTimeout(60_000);
    await scenario2HudAndOrbitron(page, errors);
    expect(await page.evaluate(() => window.__GAME__ === undefined)).toBe(true);
});

test('7 (prod). Снаряды и жизненный цикл их объектов на prod-бандле без __GAME__', async ({
    page,
    browser,
    errors
}, testInfo) => {
    test.setTimeout(90_000);
    await scenario7ProjectileViewLifecycle(page, browser, projectBaseURL(testInfo), errors);
    expect(await page.evaluate(() => window.__GAME__ === undefined)).toBe(true);
});

test('12 (prod). Мусор в протоколе не валит prod-клиент; close 4002 без автопереподключения', async ({
    page,
    errors
}) => {
    test.setTimeout(90_000);
    await scenario12ProtocolGarbageResilience(page, errors);
    expect(await page.evaluate(() => window.__GAME__ === undefined)).toBe(true);
});

test('17 (prod). Сетевые загрузки ассетов prod: 25 ogg (23+2 фон), 0 wav/atlas, все 200 и верный MIME', async ({
    page,
    errors,
    traffic
}) => {
    test.setTimeout(60_000);
    await scenario17AssetsAndViews(page, errors, traffic);
    expect(await page.evaluate(() => window.__GAME__ === undefined)).toBe(true);
});

test('18 (prod). При открытии открывается лобби без hello/спавна; первый Enter добавляет, второй входит игроком', async ({
    page,
    errors
}) => {
    test.setTimeout(45_000);
    await page.goto('/');
    // Prod-бандл не выставляет __GAME__: ждём фактическое прохождение лобби через Enter, по одному нажатию на опрос,
    // и проверяем, что после кадров с добавлением игрока hello всё ещё 0 (лобби реально открылось без спавна).
    let sawTapWithoutHello = false;
    await expect
        .poll(
            async () => {
                const self = await readSelf(page);
                const helloCount = (await readWsTrace(page)).sent.filter((m) => m.type === 'hello').length;
                if (self !== null) return helloCount === 1;
                await tapKey(page, 'Enter');
                const after = (await readWsTrace(page)).sent.filter((m) => m.type === 'hello').length;
                if (after === 0) sawTapWithoutHello = true;
                return false;
            },
            { intervals: [100, 180, 260], timeout: 15_000 }
        )
        .toBe(true);
    expect(
        sawTapWithoutHello,
        'после нажатия Enter в уже открытом лобби hello ещё не отправлялся (только добавление)'
    ).toBe(true);
    expect((await readWsTrace(page)).sent.filter((m) => m.type === 'hello').length).toBe(1);
    expect(await page.evaluate(() => window.__GAME__ === undefined)).toBe(true);
    expect(errors).toEqual([]);
});
