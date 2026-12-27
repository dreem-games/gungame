import { AUTO_RELOAD_STORAGE_KEY } from '../../src/core/autoReload.ts';

import {
    expect,
    expectNoErrors,
    openAndWaitReady,
    readSelfAndReady,
    readTokenStorage,
    readWsTrace,
    requireSelf,
    test,
    waitBrowserMs
} from './fixtures.ts';

type AutoReloadRecord = { targetBuild: string; attempts: number; lastAtMs: number };

async function readAutoReloadRecord(page: import('@playwright/test').Page): Promise<AutoReloadRecord | null> {
    const raw = await page.evaluate((key) => sessionStorage.getItem(key), AUTO_RELOAD_STORAGE_KEY);
    if (raw === null) return null;
    return JSON.parse(raw) as AutoReloadRecord;
}

async function dispatchVisibleAndWaitFetch(page: import('@playwright/test').Page): Promise<{ build?: unknown }> {
    const responsePromise = page.waitForResponse((res) => new URL(res.url()).pathname === '/version.json', {
        timeout: 10_000
    });
    await page.evaluate(() => {
        document.dispatchEvent(new Event('visibilitychange'));
    });
    const response = await responsePromise;
    expect(response.status()).toBe(200);
    return (await response.json()) as { build?: unknown };
}

async function waitGameReady(page: import('@playwright/test').Page): Promise<void> {
    await expect
        .poll(
            async () => {
                const st = await readSelfAndReady(page);
                return st.ready && st.self !== null;
            },
            { intervals: [50, 100, 200], timeout: 15_000, message: 'Ожидание готовности сети после перезагрузки' }
        )
        .toBe(true);
}

test('новый build в /version.json перезагружает клиент без Ctrl+Shift+R и возвращает того же игрока по sessionToken', async ({
    page,
    errors
}) => {
    // Node-запрос page.request идёт напрямую на сервер мимо page.route.
    const versionResp = await page.request.get('/version.json');
    expect(versionResp.status()).toBe(200);
    expect(versionResp.headers()['content-type'] ?? '').toContain('application/json');
    expect(versionResp.headers()['cache-control']).toContain('no-store');
    const versionBody = (await versionResp.json()) as { build?: unknown };
    expect(typeof versionBody.build).toBe('string');
    const initialBuild = String(versionBody.build);
    expect(initialBuild.length).toBeGreaterThan(0);

    const versionWithQuery = await page.request.get('/version.json?bust=1');
    expect(versionWithQuery.status()).toBe(200);
    expect(((await versionWithQuery.json()) as { build?: unknown }).build).toBe(initialBuild);

    let loadCount = 0;
    let serveNew = false;
    page.on('load', () => {
        loadCount += 1;
    });

    // Пока страница на старом бандле (loadCount < 2) отдаём «новый» build; после reload — реальный build бандла.
    await page.route('**/version.json*', async (route) => {
        const build = serveNew && loadCount < 2 ? 'e2e-deployed-next-build' : initialBuild;
        await route.fulfill({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            headers: { 'Cache-Control': 'no-store' },
            body: JSON.stringify({ build })
        });
    });

    const initialSelf = await openAndWaitReady(page);
    expect(loadCount).toBe(1);
    expect(await page.evaluate(() => document.visibilityState)).toBe('visible');
    expect(await readAutoReloadRecord(page)).toBeNull();
    const tokenBefore = await readTokenStorage(page);
    expect(tokenBefore).toBeTruthy();

    // Первый триггер страницы проходит без MIN_FETCH_GAP (lastFetchAtMs ещё не задан).
    serveNew = true;
    await page.evaluate(() => {
        document.dispatchEvent(new Event('visibilitychange'));
    });

    // Страница должна перезагрузиться ровно один раз (при этом первая загрузка заняла < 10 с до initial-таймера).
    await expect
        .poll(() => loadCount, { timeout: 10_000, message: 'Ожидание ровно одной авто-перезагрузки на новый build' })
        .toBe(2);

    await waitGameReady(page);
    const selfAfter = await requireSelf(page);
    expect(selfAfter.id).toBe(initialSelf.id);

    // Resume доказан: перезагруженная вкладка отправила hello с тем sessionToken, что был до reload, и получила тот же playerId.
    const trace = await readWsTrace(page);
    const hello = trace.sent.find((m) => m.type === 'hello');
    expect(hello?.sessionToken).toBe(tokenBefore);
    const tokenAfter = await readTokenStorage(page);
    expect(tokenAfter).toBeTruthy();

    // Запись антицикла пережила перезагрузку в sessionStorage.
    const rec = await readAutoReloadRecord(page);
    expect(rec?.targetBuild).toBe('e2e-deployed-next-build');
    expect(rec?.attempts).toBe(1);

    // Теперь /version.json отдаёт initialBuild, который совпадает с currentBuild нового бандла: повторной перезагрузки нет.
    const sameBuildBody = await dispatchVisibleAndWaitFetch(page);
    expect(sameBuildBody.build).toBe(initialBuild);
    await waitBrowserMs(page, 500);
    expect(loadCount).toBe(2);

    expectNoErrors(errors);
});

test('антицикл: при вечно новой сборке sessionStorage cooldown не даёт перезагружаться повторно', async ({
    page,
    errors
}) => {
    let loadCount = 0;
    page.on('load', () => {
        loadCount += 1;
    });

    await page.route('**/version.json*', async (route) => {
        await route.fulfill({
            status: 200,
            contentType: 'application/json; charset=utf-8',
            headers: { 'Cache-Control': 'no-store' },
            body: JSON.stringify({ build: 'always-different-build' })
        });
    });

    await openAndWaitReady(page);
    expect(loadCount).toBe(1);

    await page.evaluate(() => {
        document.dispatchEvent(new Event('visibilitychange'));
    });
    await expect
        .poll(() => loadCount, { timeout: 10_000, message: 'Первая авто-перезагрузка должна произойти' })
        .toBe(2);

    await waitGameReady(page);
    const recAfterFirst = await readAutoReloadRecord(page);
    expect(recAfterFirst?.targetBuild).toBe('always-different-build');
    expect(recAfterFirst?.attempts).toBe(1);

    // Первый диспатч после reload делает реальный fetch (lastFetchAtMs нового экземпляра пуст), но cooldown блокирует reload.
    const served = await dispatchVisibleAndWaitFetch(page);
    expect(served.build).toBe('always-different-build');

    await page.evaluate(() => {
        for (let i = 0; i < 3; i++) document.dispatchEvent(new Event('visibilitychange'));
    });
    await waitBrowserMs(page, 1_200);

    expect(loadCount).toBe(2);
    const recAfterRetries = await readAutoReloadRecord(page);
    expect(recAfterRetries).toEqual(recAfterFirst);

    expectNoErrors(errors);
});
