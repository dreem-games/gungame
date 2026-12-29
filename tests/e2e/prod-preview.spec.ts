import { expect, projectBaseURL, test } from './fixtures.ts';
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

test('17 (prod). Сетевые загрузки ассетов prod: 19 ogg (17+2 фон), 0 wav/atlas, все 200 и верный MIME', async ({
    page,
    errors,
    traffic
}) => {
    test.setTimeout(60_000);
    await scenario17AssetsAndViews(page, errors, traffic);
    expect(await page.evaluate(() => window.__GAME__ === undefined)).toBe(true);
});
