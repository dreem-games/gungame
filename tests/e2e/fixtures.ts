// oxlint-disable no-await-in-loop, unicorn/consistent-function-scoping
// Поллинг в E2E по природе последователен, а хелперы внутри page.evaluate/addInitScript
// обязаны объявляться локально: внешние замыкания Node в браузер не сериализуются.
import { test as base, expect } from '@playwright/test';
import type { Browser, BrowserContext, Page, TestInfo } from '@playwright/test';

import { bulletSpawnPoint, castRay, colliderFromState } from '../../shared/geometry.ts';
import type { ColliderShape } from '../../shared/geometry.ts';
import type { ObjectState, SelfState } from '../../shared/protocol.ts';
import { TOKEN_STORAGE_KEY } from '../../shared/sessionEnv.ts';
import type { GameScene } from '../../src/scenes/GameScene.ts';
import type { UIScene } from '../../src/scenes/UIScene.ts';

/**
 * Каждый тест работает только со своими player.id, никогда не полагается на точное общее
 * количество игроков на общем сервере и не меняет глобальные настройки для всех.
 */
export interface WsTrace {
    urls: string[];
    count: number;
    sent: Record<string, unknown>[];
    received: Record<string, unknown>[];
    receivedTimes: number[];
    welcomeTimes: number[];
    closes: number[];
}

export interface TrafficLog {
    urls: string[];
    responses: Array<{ url: string; status: number; contentType: string }>;
    failed: string[];
}

export type PlayerHandle = { context: BrowserContext; page: Page; errors: string[] };

type E2EFixtures = {
    errors: string[];
    traffic: TrafficLog;
};

const MOVEMENT_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD'] as const;

function wsTraceInitScript(): void {
    interface TraceWindow extends Window {
        __wsUrls: string[];
        __wsCount: number;
        __sentWs: Record<string, unknown>[];
        __recvWs: Record<string, unknown>[];
        __recvTimes: number[];
        __welcomeTimes: number[];
        __wsCloses: number[];
    }
    const w = window as unknown as TraceWindow;
    w['__wsUrls'] = [];
    w['__wsCount'] = 0;
    w['__sentWs'] = [];
    w['__recvWs'] = [];
    w['__recvTimes'] = [];
    w['__welcomeTimes'] = [];
    w['__wsCloses'] = [];

    const NativeWS = window.WebSocket;
    const isGameSocket = (rawUrl: string): boolean => {
        try {
            return new URL(rawUrl, window.location.href).pathname.endsWith('/ws');
        } catch {
            return false;
        }
    };
    const tryParseObject = (text: string): Record<string, unknown> | null => {
        try {
            const value: unknown = JSON.parse(text);
            return typeof value === 'object' && value !== null && !Array.isArray(value)
                ? (value as Record<string, unknown>)
                : null;
        } catch {
            return null;
        }
    };

    const Wrapped = new Proxy(NativeWS, {
        construct(Target, args: unknown[]) {
            const ws = Reflect.construct(Target, args) as WebSocket;
            const rawUrl = String(args[0] ?? '');
            if (isGameSocket(rawUrl)) {
                w['__wsUrls'].push(rawUrl);
                w['__wsCount'] += 1;
                const originalSend = ws.send.bind(ws);
                ws.send = (data) => {
                    if (typeof data === 'string') {
                        const parsed = tryParseObject(data);
                        if (parsed && w['__sentWs'].length < 100_000) w['__sentWs'].push(parsed);
                    }
                    originalSend(data);
                };
                ws.addEventListener('message', (ev: MessageEvent) => {
                    if (typeof ev.data !== 'string' || w['__recvWs'].length >= 100_000) return;
                    const parsed = tryParseObject(ev.data);
                    if (!parsed) return;
                    const t = performance.now();
                    w['__recvWs'].push(parsed);
                    w['__recvTimes'].push(t);
                    if (parsed.type === 'welcome') w['__welcomeTimes'].push(t);
                });
                ws.addEventListener('close', (ev: CloseEvent) => {
                    w['__wsCloses'].push(ev.code);
                });
            }
            return ws;
        }
    });
    window.WebSocket = Wrapped as unknown as typeof WebSocket;
}

export async function installWsTrace(context: BrowserContext): Promise<void> {
    await context.addInitScript(wsTraceInitScript);
}

// GUNGAME_E2E_BLOOD: '1' — кровь везде включена; незадан — выключена везде, кроме pierce-blood; '0' — выключена строго везде.
export async function setBloodForE2E(context: BrowserContext, enabled: boolean): Promise<void> {
    await context.addInitScript(
        (args: { key: string; value: string; onlyIfNotOne: boolean }) => {
            try {
                if (!args.onlyIfNotOne || localStorage.getItem(args.key) !== '1') {
                    localStorage.setItem(args.key, args.value);
                }
            } catch {
                // localStorage недоступен на about:blank — initScript повторится при навигации на страницу игры.
            }
        },
        { key: 'gungame.blood', value: enabled ? '1' : '0', onlyIfNotOne: !enabled }
    );
}

export function watchErrors(page: Page): string[] {
    const out: string[] = [];
    page.on('pageerror', (err) => out.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
        const text = msg.text();
        if (msg.type() === 'error' || text.includes('not found in texture')) out.push(`console.${msg.type()}: ${text}`);
    });
    return out;
}

export function watchPageErrors(page: Page): string[] {
    const out: string[] = [];
    page.on('pageerror', (err) => out.push(err.message));
    return out;
}

export function expectNoErrors(errors: string[]): void {
    expect(errors, 'Неперехваченные исключения, console.error и предупреждения о кадрах текстур').toEqual([]);
}

export const test = base.extend<E2EFixtures>({
    context: async ({ context }, use) => {
        await installWsTrace(context);
        if (process.env.GUNGAME_E2E_BLOOD !== '1') await setBloodForE2E(context, false);
        await use(context);
    },
    errors: async ({ page }, use) => {
        const errors = watchErrors(page);
        await use(errors);
    },
    traffic: async ({ page }, use) => {
        const log: TrafficLog = { urls: [], responses: [], failed: [] };
        page.on('request', (req) => log.urls.push(req.url()));
        page.on('response', (res) => {
            log.responses.push({
                url: res.url(),
                status: res.status(),
                contentType: res.headers()['content-type'] ?? ''
            });
        });
        page.on('requestfailed', (req) => log.failed.push(req.url()));
        await use(log);
    }
});

export { expect };

export function projectBaseURL(testInfo: TestInfo): string {
    const baseURL = testInfo.project.use.baseURL;
    if (!baseURL) throw new Error('В проекте Playwright не задан baseURL');
    return baseURL;
}

export async function openSecondPlayer(browser: Browser, baseURL: string): Promise<PlayerHandle> {
    const context = await browser.newContext({ baseURL });
    try {
        await installWsTrace(context);
        if (process.env.GUNGAME_E2E_BLOOD !== '1') await setBloodForE2E(context, false);
        const page = await context.newPage();
        const errors = watchErrors(page);
        return { context, page, errors };
    } catch (err) {
        await context.close();
        throw err;
    }
}

export async function readWsTrace(page: Page): Promise<WsTrace> {
    return page.evaluate((): WsTrace => {
        interface RawTrace {
            __wsUrls?: string[];
            __wsCount?: number;
            __sentWs?: Record<string, unknown>[];
            __recvWs?: Record<string, unknown>[];
            __recvTimes?: number[];
            __welcomeTimes?: number[];
            __wsCloses?: number[];
        }
        const w = window as unknown as RawTrace;
        return {
            urls: (w['__wsUrls'] ?? []).slice(),
            count: w['__wsCount'] ?? 0,
            sent: (w['__sentWs'] ?? []).slice(),
            received: (w['__recvWs'] ?? []).slice(),
            receivedTimes: (w['__recvTimes'] ?? []).slice(),
            welcomeTimes: (w['__welcomeTimes'] ?? []).slice(),
            closes: (w['__wsCloses'] ?? []).slice()
        };
    });
}

export function isSelfStateLike(value: unknown): value is SelfState {
    if (typeof value !== 'object' || value === null) return false;
    const v = value as Record<string, unknown>;
    return (
        typeof v.id === 'string' &&
        typeof v.x === 'number' &&
        Number.isFinite(v.x) &&
        typeof v.y === 'number' &&
        Number.isFinite(v.y) &&
        typeof v.vx === 'number' &&
        typeof v.vy === 'number' &&
        typeof v.rotation === 'number' &&
        typeof v.hp === 'number' &&
        typeof v.stamina === 'number' &&
        typeof v.ammo === 'number' &&
        typeof v.weaponId === 'string' &&
        typeof v.reloadRemainingMs === 'number' &&
        typeof v.switchRemainingMs === 'number' &&
        typeof v.respawnRemainingMs === 'number' &&
        typeof v.grenadeAmmo === 'number' &&
        typeof v.teleportSeq === 'number' &&
        typeof v.isDead === 'boolean'
    );
}

export function isObjectStateLike(value: unknown): value is ObjectState {
    if (typeof value !== 'object' || value === null) return false;
    const v = value as Record<string, unknown>;
    return (
        typeof v.id === 'string' &&
        typeof v.type === 'string' &&
        typeof v.x === 'number' &&
        typeof v.y === 'number' &&
        typeof v.vx === 'number' &&
        typeof v.vy === 'number' &&
        typeof v.rotation === 'number'
    );
}

/** Сворачивает поток snapshot/delta кадров в текущий набор видимых сервером объектов. */
export function foldVisibleObjectsFromWs(frames: readonly Record<string, unknown>[]): Map<string, ObjectState> {
    const map = new Map<string, ObjectState>();
    for (const frame of frames) {
        if (frame.type !== 'snapshot') continue;
        const objects = Array.isArray(frame.objects) ? frame.objects : [];
        if (frame.baseline === true) {
            const keep = new Set<string>();
            for (const item of objects) if (isObjectStateLike(item)) keep.add(item.id);
            for (const id of Array.from(map.keys())) if (!keep.has(id)) map.delete(id);
        }
        if (Array.isArray(frame.removedObjects)) {
            for (const id of frame.removedObjects) if (typeof id === 'string') map.delete(id);
        }
        for (const item of objects) if (isObjectStateLike(item)) map.set(item.id, item);
    }
    return map;
}

export async function readSelfAndReady(
    page: Page
): Promise<{ self: SelfState | null; ready: boolean; playerId: string | null; connectionState: string }> {
    return page.evaluate(() => {
        function selfFromFrames(frames: Record<string, unknown>[]): SelfState | null {
            for (let i = frames.length - 1; i >= 0; i--) {
                const frame = frames[i];
                if (frame && frame.type === 'snapshot') {
                    const s = frame.self;
                    if (typeof s === 'object' && s !== null && 'x' in s && 'id' in s && typeof s.x === 'number') {
                        return s as SelfState;
                    }
                }
            }
            return null;
        }
        const game = window.__GAME__;
        if (game) {
            const gs = game.scene.getScene('GameScene') as GameScene | null;
            if (gs && gs.network) {
                const self = gs.network.self;
                return {
                    self,
                    ready: gs.network.isReady(),
                    playerId: gs.network.playerId,
                    connectionState: gs.network.connectionState
                };
            }
        }
        const w = window as unknown as { __recvWs?: Record<string, unknown>[] };
        const self = selfFromFrames(w['__recvWs'] ?? []);
        return {
            self,
            ready: self !== null,
            playerId: self ? self.id : null,
            connectionState: self ? 'ready' : 'connecting'
        };
    });
}

export async function readSelf(page: Page): Promise<SelfState | null> {
    return (await readSelfAndReady(page)).self;
}

export async function requireSelf(page: Page): Promise<SelfState> {
    const self = await readSelf(page);
    if (!self) throw new Error('network.self ещё не получен');
    return self;
}

/**
 * Проходит стартовое лобби одним игроком на клавиатуре: Enter (добавить) + Enter (выйти в игру).
 * Работает и на dev (есть __GAME__), и на prod-бандле (где __GAME__ undefined, но есть WS-трейс по addInitScript),
 * и на ручных browser.newContext без трейса (для них достаточно флага сокета в GameScene).
 * Нажатие Enter строго одно за итерацию — на медленных кадрах (DPR 2–3) гарантирован отдельный enterEdge с отпусканием.
 */
export async function leaveLobbySolo(page: Page, timeoutMs = 10_000): Promise<void> {
    await expect
        .poll(
            async () => {
                const st = await readSelfAndReady(page);
                if (st.ready && st.self !== null) return true;
                const hasHello = (await readWsTrace(page)).sent.some((m) => m.type === 'hello');
                if (hasHello) return true;
                const gsState = await page.evaluate(() => {
                    const game = window.__GAME__;
                    if (!game) return { sceneKnown: false, left: false };
                    const gs = game.scene.getScene('GameScene') as unknown as {
                        lobbyMenu?: unknown;
                        network?: { ws?: unknown; isReady?: () => boolean };
                    } | null;
                    if (!gs || !gs.network || typeof gs.network.isReady !== 'function') {
                        return { sceneKnown: false, left: false };
                    }
                    return {
                        sceneKnown: true,
                        left: !gs.lobbyMenu && gs.network.ws !== null && gs.network.ws !== undefined
                    };
                });
                if (gsState.left) return true;
                // Авто-resume с sessionToken пропускает лобби (retryNow в create): Enter вызвал бы второй retryNow() со старым токеном.
                const hasStoredToken = await page.evaluate((key: string): boolean => {
                    const gs = window.__GAME__?.scene.getScene('GameScene') as GameScene | null;
                    try {
                        return gs?.network ? gs.network.sessionToken !== null : Boolean(sessionStorage.getItem(key));
                    } catch {
                        return false;
                    }
                }, TOKEN_STORAGE_KEY);
                if (hasStoredToken) return false;
                // На prod (без __GAME__) жмём вслепую — первая серия тапов попадёт в открытое пустое лобби и пришлёт hello.
                await tapKey(page, 'Enter');
                return false;
            },
            {
                intervals: [90, 150, 220],
                timeout: timeoutMs,
                message: 'Выход из лобби (отправлен hello / открыт сокет)'
            }
        )
        .toBe(true);
}

export async function openAndWaitReady(page: Page, timeoutMs = 15_000): Promise<SelfState> {
    await page.goto('/');
    await leaveLobbySolo(page, timeoutMs);
    await expect
        .poll(
            async () => {
                const st = await readSelfAndReady(page);
                return st.ready && st.self !== null;
            },
            {
                intervals: [20, 40, 60, 100],
                timeout: timeoutMs,
                message: 'Ожидание welcome, isReady и первого снапшота self'
            }
        )
        .toBe(true);
    return requireSelf(page);
}

export async function readTokenStorage(page: Page): Promise<string | null> {
    return page.evaluate((key) => sessionStorage.getItem(key), TOKEN_STORAGE_KEY);
}

export async function readOverlay(page: Page): Promise<{ text: string; visible: boolean; bgVisible: boolean } | null> {
    return page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return null;
        const ui = game.scene.getScene('UIScene') as UIScene | null;
        if (!ui || !ui.overlayText) return null;
        const named = ui.children.getByName('overlayText');
        if (!named) return { text: ui.overlayText.text, visible: ui.overlayText.visible, bgVisible: false };
        return {
            text: ui.overlayText.text,
            visible: ui.overlayText.visible,
            bgVisible: ui.overlayBg ? ui.overlayBg.visible : false
        };
    });
}

export async function readUiFields(page: Page): Promise<{
    weaponIconName: string | null;
    iconFrame: string;
    iconTexture: string;
    iconVisible: boolean;
    iconDisplayWidth: number;
    iconDisplayHeight: number;
    frameWidth: number;
    frameHeight: number;
    ammoText: string;
    ammoFont: string;
    healthScaleX: number;
    healthVisible: boolean;
    staminaScaleX: number;
    staminaVisible: boolean;
    reloadVisible: boolean;
    reloadScaleX: number;
} | null> {
    return page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return null;
        const ui = game.scene.getScene('UIScene') as UIScene;
        if (!ui || !ui.ammoText) return null;
        const iconObj = ui.children.getByName('weaponIcon');
        return {
            weaponIconName: iconObj && iconObj === ui.weaponIcon ? iconObj.name : null,
            iconFrame: String(ui.weaponIcon.frame.name),
            iconTexture: ui.weaponIcon.frame.texture.key,
            iconVisible: ui.weaponIcon.visible,
            iconDisplayWidth: ui.weaponIcon.displayWidth,
            iconDisplayHeight: ui.weaponIcon.displayHeight,
            frameWidth: ui.weaponIcon.frame.realWidth,
            frameHeight: ui.weaponIcon.frame.realHeight,
            ammoText: ui.ammoText.text,
            ammoFont: String(ui.ammoText.style.fontFamily),
            healthScaleX: ui.healthBar.scaleX,
            healthVisible: ui.healthBar.visible,
            staminaScaleX: ui.staminaBar.scaleX,
            staminaVisible: ui.staminaBar.visible,
            reloadVisible: ui.reloadBar.visible,
            reloadScaleX: ui.reloadBar.scaleX
        };
    });
}

/** Надёжный фронт нажатия клавиши: Phaser обрабатывает очередь клавиш по кадрам, мгновенный press теряет edge. */
export async function tapKey(page: Page, key: string): Promise<void> {
    await page.keyboard.down(key);
    await page.evaluate(
        () =>
            new Promise<void>((resolve) => {
                requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
            })
    );
    await page.keyboard.up(key);
    await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
}

export async function releaseMoveKeys(page: Page): Promise<void> {
    try {
        await Promise.all(MOVEMENT_KEYS.map((key) => page.keyboard.up(key)));
    } catch {
        // Страница могла уже закрыться в finally — освобождение клавиш не должно маскировать исходную ошибку.
    }
}

function directionKeys(dx: number, dy: number, threshold: number): string[] {
    const out: string[] = [];
    if (dx > threshold) out.push('KeyD');
    if (dx < -threshold) out.push('KeyA');
    if (dy > threshold) out.push('KeyS');
    if (dy < -threshold) out.push('KeyW');
    return out;
}

async function applyHeldKeys(page: Page, held: Set<string>, next: string[]): Promise<void> {
    const wanted = new Set(next);
    const toUp: string[] = [];
    for (const key of held) if (!wanted.has(key)) toUp.push(key);
    const toDown: string[] = [];
    for (const key of wanted) if (!held.has(key)) toDown.push(key);
    held.clear();
    for (const key of wanted) held.add(key);
    await Promise.all([...toUp.map((k) => page.keyboard.up(k)), ...toDown.map((k) => page.keyboard.down(k))]);
}

export async function moveToward(page: Page, tx: number, ty: number, stopDist = 60, timeoutMs = 30_000): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const held = new Set<string>();
    let bestDist = Infinity;
    let lastProgressAt = Date.now();
    let sidestepUntil = 0;
    let sidestepDir = { x: 1, y: 0 };
    let sideSign = 1;
    try {
        while (Date.now() < deadline) {
            const self = await readSelf(page);
            if (self) {
                const dx = tx - self.x;
                const dy = ty - self.y;
                const dist = Math.hypot(dx, dy);
                if (dist <= stopDist) return;
                if (dist < bestDist - 20) {
                    bestDist = dist;
                    lastProgressAt = Date.now();
                }
                const now = Date.now();
                if (now < sidestepUntil) {
                    // После бокового обхода даём герою окно прямого движения к цели, иначе неудачный обход сразу запускает следующий.
                    lastProgressAt = sidestepUntil;
                    await applyHeldKeys(page, held, directionKeys(sidestepDir.x, sidestepDir.y, 0.2));
                } else {
                    if (now - lastProgressAt > 850) {
                        sideSign = -sideSign;
                        sidestepUntil = now + 550;
                        const ux = dx / (dist || 1);
                        const uy = dy / (dist || 1);
                        sidestepDir = { x: -uy * sideSign, y: ux * sideSign };
                        await applyHeldKeys(page, held, directionKeys(sidestepDir.x, sidestepDir.y, 0.2));
                    } else {
                        await applyHeldKeys(page, held, directionKeys(dx, dy, 12));
                    }
                }
            }
            await new Promise<void>((resolve) => setTimeout(resolve, 110));
        }
        throw new Error(`Не удалось дойти до (${Math.round(tx)}, ${Math.round(ty)}) за ${timeoutMs} мс`);
    } finally {
        await releaseMoveKeys(page);
    }
}

export async function pressDirectionFor(page: Page, dx: number, dy: number, durationMs: number): Promise<void> {
    const keys = directionKeys(dx, dy, 0.15);
    try {
        await Promise.all(keys.map((key) => page.keyboard.down(key)));
        await page.evaluate((ms) => new Promise<void>((resolve) => setTimeout(() => resolve(), ms)), durationMs);
    } finally {
        await releaseMoveKeys(page);
    }
}

export async function waitForPlayersWithin(
    page1: Page,
    page2: Page,
    maxDist: number,
    timeoutMs = 45_000
): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    const held1 = new Set<string>();
    const held2 = new Set<string>();
    const side1 = { until: 0, x: 0, y: 1, sign: 1 };
    const side2 = { until: 0, x: 0, y: 1, sign: -1 };
    const lastProgress = new Map<{ until: number; x: number; y: number; sign: number }, number>();
    lastProgress.set(side1, Date.now());
    lastProgress.set(side2, Date.now());
    const bestDists = new Map<{ until: number; x: number; y: number; sign: number }, number>([
        [side1, Infinity],
        [side2, Infinity]
    ]);

    const computeKeys = (
        sx: number,
        sy: number,
        mx: number,
        my: number,
        side: { until: number; x: number; y: number; sign: number }
    ): string[] => {
        const now = Date.now();
        const dx = mx - sx;
        const dy = my - sy;
        const dist = Math.hypot(dx, dy);
        if (now < side.until) return directionKeys(side.x, side.y, 0.2);
        if (now - (lastProgress.get(side) ?? now) > 900) {
            side.sign = -side.sign;
            side.until = now + 520;
            side.x = -dy / (dist || 1);
            side.y = dx / (dist || 1);
            return directionKeys(side.x, side.y, 0.2);
        }
        return directionKeys(dx, dy, 14);
    };

    try {
        while (Date.now() < deadline) {
            const [s1, s2] = await Promise.all([readSelf(page1), readSelf(page2)]);
            if (s1 && s2 && !s1.isDead && !s2.isDead) {
                const pairDist = Math.hypot(s1.x - s2.x, s1.y - s2.y);
                if (pairDist <= maxDist) break;
                const mx = (s1.x + s2.x) / 2;
                const my = (s1.y + s2.y) / 2;
                const d1 = Math.hypot(s1.x - mx, s1.y - my);
                const d2 = Math.hypot(s2.x - mx, s2.y - my);
                if (d1 < (bestDists.get(side1) ?? Infinity) - 20) {
                    bestDists.set(side1, d1);
                    lastProgress.set(side1, Date.now());
                }
                if (d2 < (bestDists.get(side2) ?? Infinity) - 20) {
                    bestDists.set(side2, d2);
                    lastProgress.set(side2, Date.now());
                }
                await Promise.all([
                    applyHeldKeys(page1, held1, computeKeys(s1.x, s1.y, mx, my, side1)),
                    applyHeldKeys(page2, held2, computeKeys(s2.x, s2.y, mx, my, side2))
                ]);
            }
            await new Promise<void>((resolve) => setTimeout(resolve, 110));
        }
    } finally {
        await Promise.all([releaseMoveKeys(page1), releaseMoveKeys(page2)]);
    }

    await expect
        .poll(
            async () => {
                const [s1, s2] = await Promise.all([readSelf(page1), readSelf(page2)]);
                if (!s1 || !s2) return Infinity;
                return Math.hypot(s1.x - s2.x, s1.y - s2.y);
            },
            { timeout: 5_000, message: `Ожидание сближения игроков в пределах ${maxDist} px` }
        )
        .toBeLessThanOrEqual(maxDist);
}

/** Экранные CSS-координаты для мировой точки (с проверкой обратного преобразования camera.getWorldPoint). */
export async function screenPointForWorld(page: Page, wx: number, wy: number): Promise<{ x: number; y: number }> {
    const res = await page.evaluate(
        ({ worldX, worldY }): { x: number; y: number; roundTripError: number } => {
            const game = window.__GAME__;
            if (!game) throw new Error('screenPointForWorld требует dev-режим с window.__GAME__');
            const scene = game.scene.getScene('GameScene');
            const cam = scene.cameras.main;
            const p0 = cam.getWorldPoint(0, 0);
            const px = cam.getWorldPoint(1, 0);
            const py = cam.getWorldPoint(0, 1);
            const a = px.x - p0.x;
            const b = py.x - p0.x;
            const c = px.y - p0.y;
            const d = py.y - p0.y;
            const det = a * d - b * c;
            let sx = 0;
            let sy = 0;
            if (Math.abs(det) > 1e-12) {
                sx = ((worldX - p0.x) * d - (worldY - p0.y) * b) / det;
                sy = (a * (worldY - p0.y) - c * (worldX - p0.x)) / det;
            }
            const check = cam.getWorldPoint(sx, sy);
            const roundTripError = Math.hypot(check.x - worldX, check.y - worldY);
            const rect = game.canvas.getBoundingClientRect();
            const cx = Math.min(rect.width - 4, Math.max(4, sx));
            const cy = Math.min(rect.height - 4, Math.max(4, sy));
            return { x: rect.left + cx, y: rect.top + cy, roundTripError };
        },
        { worldX: wx, worldY: wy }
    );
    if (res.roundTripError > 1) throw new Error(`camera.getWorldPoint round-trip ошибка ${res.roundTripError}`);
    return { x: res.x, y: res.y };
}

export async function aimMouseAtWorld(page: Page, wx: number, wy: number): Promise<void> {
    const hasGame = await page.evaluate(() => Boolean(window.__GAME__));
    if (hasGame) {
        const p = await screenPointForWorld(page, wx, wy);
        await page.mouse.move(p.x, p.y);
        return;
    }
    const self = await readSelf(page);
    const viewport = page.viewportSize() ?? { width: 1280, height: 720 };
    if (!self) {
        await page.mouse.move(viewport.width / 2 + 200, viewport.height / 2);
        return;
    }
    const dx = wx - self.x;
    const dy = wy - self.y;
    const len = Math.hypot(dx, dy) || 1;
    const cx = viewport.width / 2;
    const cy = viewport.height / 2;
    const sx = Math.min(viewport.width - 8, Math.max(8, cx + (dx / len) * 260));
    const sy = Math.min(viewport.height - 8, Math.max(8, cy + (dy / len) * 260));
    await page.mouse.move(sx, sy);
}

export async function getVisibleObjects(page: Page): Promise<ObjectState[]> {
    return page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return [];
        const gs = game.scene.getScene('GameScene') as GameScene;
        return gs.network ? gs.network.getVisibleObjects() : [];
    });
}

export function buildColliders(objects: readonly ObjectState[]): ColliderShape[] {
    const out: ColliderShape[] = [];
    for (const o of objects) {
        const c = colliderFromState(o);
        if (c) out.push(c);
    }
    return out;
}

/** Возвращает id первого препятствия на луче выстрела от muzzle к цели (null — луч чистый). */
export function traceShotObstacleId(
    px: number,
    py: number,
    tx: number,
    ty: number,
    objects: readonly ObjectState[]
): string | null {
    const shapes = buildColliders(objects);
    const angle = Math.atan2(ty - py, tx - px);
    const start = bulletSpawnPoint(px, py, angle, shapes);
    const dist = Math.max(0, Math.hypot(tx - start.x, ty - start.y) - 6);
    const blocking = shapes.filter((s) => !start.ignoreIds.has(s.id));
    const ray = castRay(start.x, start.y, Math.cos(angle), Math.sin(angle), dist, blocking);
    return ray.hit ? ray.hit.id : null;
}

// Все 25 ключей SFX AUDIO_KEYS в точном порядке I.4 (3 выстрела из sound/ в Preload + 22 фоновых из sfx/).
export const ALL_SFX_AUDIO_KEYS = [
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

// Ждём, пока все 25 SFX окажутся в game.cache.audio (иначе тесты звуков, поставившие spy на sound.play,
// гонятся с фоновым декодированием sfx/ и не видят ранних вызовов). Только для dev (где есть __GAME__).
export async function waitForAllSfxDecoded(page: Page): Promise<void> {
    await expect
        .poll(
            () =>
                page.evaluate(
                    (keys: readonly string[]) => {
                        const g = window.__GAME__;
                        if (!g || !g.cache || !g.cache.audio) return 0;
                        let n = 0;
                        for (const k of keys) if (g.cache.audio.exists(k)) n++;
                        return n;
                    },
                    [...ALL_SFX_AUDIO_KEYS]
                ),
            {
                timeout: 20_000,
                message: 'Все 25 SFX декодированы в game.cache.audio до начала сценария со звуками'
            }
        )
        .toBe(25);
}

export async function installSoundSpy(page: Page): Promise<void> {
    await waitForAllSfxDecoded(page);
    await page.evaluate(() => {
        interface SoundCall {
            key: string;
            volume: number;
            t: number;
        }
        const w = window as unknown as { __soundCalls?: SoundCall[]; __soundSpyInstalled?: boolean };
        w['__soundCalls'] = w['__soundCalls'] ?? [];
        if (w['__soundSpyInstalled']) return;
        const game = window.__GAME__;
        if (!game) throw new Error('installSoundSpy требует window.__GAME__');
        w['__soundSpyInstalled'] = true;
        const original = game.sound.play.bind(game.sound);
        game.sound.play = (key, extra) => {
            const volume =
                extra && typeof extra === 'object' && 'volume' in extra && typeof extra.volume === 'number'
                    ? extra.volume
                    : 1;
            w['__soundCalls']?.push({ key, volume, t: performance.now() });
            return original(key, extra);
        };
    });
}

export async function readSoundCalls(page: Page): Promise<Array<{ key: string; volume: number; t: number }>> {
    return page.evaluate(() => {
        const w = window as unknown as { __soundCalls?: Array<{ key: string; volume: number; t: number }> };
        return (w['__soundCalls'] ?? []).slice();
    });
}

export async function installShakeSpy(page: Page): Promise<void> {
    await page.evaluate(() => {
        interface ShakeCall {
            duration: number;
            intensity: number;
            t: number;
        }
        const w = window as unknown as { __shakeCalls?: ShakeCall[]; __shakeSpyInstalled?: boolean };
        w['__shakeCalls'] = w['__shakeCalls'] ?? [];
        if (w['__shakeSpyInstalled']) return;
        const game = window.__GAME__;
        if (!game) throw new Error('installShakeSpy требует window.__GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        w['__shakeSpyInstalled'] = true;
        const cam = gs.cameras.main;
        const original = cam.shake.bind(cam);
        const spy: typeof cam.shake = (duration, intensity, ...rest) => {
            w['__shakeCalls']?.push({
                duration: duration ?? 100,
                intensity: typeof intensity === 'number' ? intensity : -1,
                t: performance.now()
            });
            return original(duration, intensity, ...rest);
        };
        cam.shake = spy;
    });
}

export async function readShakeCalls(page: Page): Promise<Array<{ duration: number; intensity: number; t: number }>> {
    return page.evaluate(() => {
        const w = window as unknown as { __shakeCalls?: Array<{ duration: number; intensity: number; t: number }> };
        return (w['__shakeCalls'] ?? []).slice();
    });
}

export async function installFlashSpy(page: Page): Promise<void> {
    await page.evaluate(() => {
        interface FlashCall {
            x: number;
            y: number;
            angle: number;
            radius: number;
            t: number;
        }
        const w = window as unknown as { __flashCalls?: FlashCall[]; __flashSpyInstalled?: boolean };
        w['__flashCalls'] = w['__flashCalls'] ?? [];
        if (w['__flashSpyInstalled']) return;
        const game = window.__GAME__;
        if (!game) throw new Error('installFlashSpy требует window.__GAME__');
        const gs = game.scene.getScene('GameScene') as GameScene;
        w['__flashSpyInstalled'] = true;
        const fm = gs.flashManager;
        const original = fm.createShotFlash.bind(fm);
        fm.createShotFlash = (x, y, angle, radius) => {
            w['__flashCalls']?.push({ x, y, angle, radius, t: performance.now() });
            original(x, y, angle, radius);
        };
    });
}

export async function readFlashCalls(
    page: Page
): Promise<Array<{ x: number; y: number; angle: number; radius: number; t: number }>> {
    return page.evaluate(() => {
        const w = window as unknown as {
            __flashCalls?: Array<{ x: number; y: number; angle: number; radius: number; t: number }>;
        };
        return (w['__flashCalls'] ?? []).slice();
    });
}

export async function waitBrowserMs(page: Page, ms: number): Promise<void> {
    await page.evaluate((duration) => new Promise<void>((resolve) => setTimeout(() => resolve(), duration)), ms);
}
