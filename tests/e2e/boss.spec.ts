import {
    BOSS_DISPLAY_HEIGHT,
    BOSS_DISPLAY_WIDTH,
    BOSS_ID,
    BOSS_MUZZLE_LOCAL_X,
    BOSS_MUZZLE_LOCAL_Y,
    BOSS_ORIGIN_X
} from '../../shared/constants.ts';
import type { GameEvent, PlayerShotEvent, PlayerState } from '../../shared/protocol.ts';
import { WEAPONS } from '../../shared/weapons.ts';

import {
    expect,
    expectNoErrors,
    installFlashSpy,
    installSoundSpy,
    openAndWaitReady,
    readFlashCalls,
    readSoundCalls,
    test
} from './fixtures.ts';

interface SceneProbe {
    bodyCount: number;
    barCount: number;
    bossViewAlive: boolean;
    inRemoteSprites: boolean;
    frameName: string | null;
    originX: number;
    originY: number;
    displayW: number;
    displayH: number;
    x: number;
    y: number;
    rotation: number;
    damageOverlayCount: number;
    sparkCount: number;
    smokeCount: number;
    flameCount: number;
}

function probeBossInBrowser(bossId: string): SceneProbe {
    const game = window.__GAME__;
    if (!game) throw new Error('Нет window.__GAME__');
    const gs = game.scene.getScene('GameScene') as unknown as {
        children: { getAll(): Array<{ name?: string; visible: boolean }> };
        remoteSprites: Map<string, unknown>;
        bossView: unknown;
    };
    const list = gs.children.getAll();
    const findOne = (name: string): Record<string, unknown> | undefined =>
        list.find((o) => o.name === name) as unknown as Record<string, unknown> | undefined;
    const body = findOne('bossBody');
    const frameObj = body?.frame as { name?: string } | undefined;
    return {
        bodyCount: list.filter((o) => o.name === 'bossBody').length,
        barCount: list.filter((o) => o.name === 'bossHealthBar').length,
        bossViewAlive: Boolean(gs.bossView),
        inRemoteSprites: gs.remoteSprites.has(bossId),
        frameName: frameObj?.name ?? null,
        originX: Number(body?.originX ?? 0),
        originY: Number(body?.originY ?? 0),
        displayW: Number(body?.displayWidth ?? 0),
        displayH: Number(body?.displayHeight ?? 0),
        x: Number(body?.x ?? 0),
        y: Number(body?.y ?? 0),
        rotation: Number(body?.rotation ?? 0),
        damageOverlayCount: list.filter((o) => o.name === 'bossCracks').length,
        sparkCount: list.filter((o) => o.name === 'bossSpark' && o.visible).length,
        smokeCount: list.filter((o) => o.name === 'bossSmoke' && o.visible).length,
        flameCount: list.filter((o) => o.name === 'bossFlame' && o.visible).length
    };
}

test('Босс в браузере: свой кадр и origin без рига героя, HP, смена кадра на boss_damaged и искры/огонь/дым, выстрелы 2 стволов, взрыв и респавн', async ({
    page,
    errors
}) => {
    test.setTimeout(60_000);

    const ctl = {
        mode: 'off' as 'off' | 'alive' | 'kill',
        hpPct: 100,
        rotation: 0.2,
        offsetX: 260,
        offsetY: -20,
        emitShots: false,
        lastShotWallMs: 0,
        nextBarrelSign: -1 as -1 | 1
    };
    let lastBossX = 0;
    let lastBossY = 0;

    await page.routeWebSocket(
        (url) => url.pathname.endsWith('/ws'),
        (ws) => {
            const server = ws.connectToServer();
            ws.onMessage((message) => server.send(message));
            server.onMessage((message) => {
                const text = typeof message === 'string' ? message : message.toString('utf8');
                let parsed: unknown;
                try {
                    parsed = JSON.parse(text);
                } catch {
                    ws.send(message);
                    return;
                }
                const rec = parsed as Record<string, unknown>;
                if (rec.type !== 'snapshot' || rec.baseline === true || !Array.isArray(rec.players)) {
                    ws.send(message);
                    return;
                }

                const self = rec.self as { x: number; y: number };
                const out: Record<string, unknown> = {
                    ...rec,
                    players: [...(rec.players as PlayerState[])],
                    events: [...(rec.events as GameEvent[])],
                    removedPlayers: [...(rec.removedPlayers as string[])]
                };

                if (ctl.mode === 'alive') {
                    const bx = Math.round((self.x + ctl.offsetX + Math.sin(Number(rec.tick) * 0.03) * 18) * 10) / 10;
                    const by = Math.round((self.y + ctl.offsetY) * 10) / 10;
                    lastBossX = bx;
                    lastBossY = by;
                    const bossState: PlayerState = {
                        id: BOSS_ID,
                        x: bx,
                        y: by,
                        vx: 0,
                        vy: 0,
                        rotation: ctl.rotation,
                        hp: ctl.hpPct,
                        isDead: false,
                        teleportSeq: 1
                    };
                    out.players = [...(out.players as PlayerState[]).filter((p) => p.id !== BOSS_ID), bossState];

                    const nowWall = Date.now();
                    if (ctl.emitShots && nowWall - ctl.lastShotWallMs >= 120) {
                        ctl.lastShotWallMs = nowWall;
                        const sign = ctl.nextBarrelSign;
                        ctl.nextBarrelSign = sign === -1 ? 1 : -1;
                        const c = Math.cos(ctl.rotation);
                        const s = Math.sin(ctl.rotation);
                        const ly = sign * BOSS_MUZZLE_LOCAL_Y;
                        const mx = bx + c * BOSS_MUZZLE_LOCAL_X - s * ly;
                        const my = by + s * BOSS_MUZZLE_LOCAL_X + c * ly;
                        const shot: PlayerShotEvent = {
                            type: 'playerShot',
                            playerId: BOSS_ID,
                            weaponId: 'assaultRifle',
                            x: mx,
                            y: my,
                            angle: ctl.rotation
                        };
                        out.events = [...(out.events as GameEvent[]), shot];
                    }
                } else if (ctl.mode === 'kill') {
                    ctl.mode = 'off';
                    const rem = out.removedPlayers as string[];
                    if (!rem.includes(BOSS_ID)) rem.push(BOSS_ID);
                    const explosion: GameEvent = {
                        type: 'explosion',
                        id: BOSS_ID,
                        kind: 'barrel',
                        x: lastBossX,
                        y: lastBossY,
                        radius: 500
                    };
                    out.events = [...(out.events as GameEvent[]), explosion];
                }

                ws.send(JSON.stringify(out));
            });
        }
    );

    await openAndWaitReady(page);
    await installSoundSpy(page);
    await installFlashSpy(page);

    const probe = (): Promise<SceneProbe> => page.evaluate(probeBossInBrowser, BOSS_ID) as Promise<SceneProbe>;

    ctl.mode = 'alive';
    ctl.hpPct = 100;
    ctl.emitShots = true;

    await expect.poll(async () => (await probe()).bodyCount, { message: 'Корпус босса создан ровно один раз' }).toBe(1);
    const initial = await probe();
    expect(initial.barCount, 'HP-полоска босса не рисуется').toBe(0);
    expect(initial.bossViewAlive).toBe(true);
    expect(initial.inRemoteSprites, 'босс не создаёт человеческий rig в remoteSprites').toBe(false);
    expect(initial.frameName).toBe('boss');
    expect(initial.originX).toBeCloseTo(BOSS_ORIGIN_X, 5);
    expect(initial.originY).toBeCloseTo(0.5, 5);
    expect(initial.displayW).toBeCloseTo(BOSS_DISPLAY_WIDTH, 1);
    expect(initial.displayH).toBeCloseTo(BOSS_DISPLAY_HEIGHT, 1);
    expect(initial.damageOverlayCount).toBe(0);
    expect(initial.smokeCount).toBe(0);

    await page.screenshot({ path: 'test-results/boss-healthy.png' });

    // Поворот и сдвиг интерполируются и применяются к спрайту корпуса.
    ctl.rotation = 1.3;
    ctl.offsetX = 330;
    await expect
        .poll(async () => {
            const p = await probe();
            return Math.abs(p.rotation - 1.3) < 0.12;
        })
        .toBe(true);

    // Стрельба босса идёт через штатные вспышки и звук автомата (с задержкой под интерполированное тело).
    await expect
        .poll(async () => {
            const sounds = await readSoundCalls(page);
            return sounds.filter((s) => s.key === WEAPONS.assaultRifle.sound).length;
        })
        .toBeGreaterThan(2);
    const flashes = await readFlashCalls(page);
    expect(flashes.length, 'вспышки дула босса через FlashManager по event.x/y').toBeGreaterThan(2);

    // Стадии повреждения по нормализованному HP из снимка: полноценный кадр boss_damaged на том же единственном Image.
    ctl.hpPct = 55;
    await expect.poll(async () => (await probe()).frameName).toBe('boss_damaged');
    const damaged = await probe();
    expect(damaged.bodyCount).toBe(1);
    expect(damaged.damageOverlayCount).toBe(0);
    expect(damaged.smokeCount).toBe(0);
    expect(damaged.sparkCount).toBe(0);
    expect(damaged.originX).toBeCloseTo(BOSS_ORIGIN_X, 5);
    expect(damaged.displayW).toBeCloseTo(BOSS_DISPLAY_WIDTH, 1);
    expect(damaged.displayH).toBeCloseTo(BOSS_DISPLAY_HEIGHT, 1);

    ctl.hpPct = 35;
    await expect.poll(async () => (await probe()).sparkCount).toBeGreaterThan(0);
    expect((await probe()).frameName).toBe('boss_damaged');
    expect((await probe()).damageOverlayCount).toBe(0);
    await page.screenshot({ path: 'test-results/boss-sparks.png' });
    const sparkFramesSeen = await page.evaluate(async () => {
        const game = window.__GAME__;
        if (!game) return 0;
        const gs = game.scene.getScene('GameScene');
        let framesWithSpark = 0;
        for (let i = 0; i < 30; i++) {
            // oxlint-disable-next-line eslint/no-await-in-loop -- покадровая выборка последовательна по rAF
            await new Promise((r) => requestAnimationFrame(r));
            const sparks = gs.children
                .getAll()
                .filter((o) => o.name === 'bossSpark' && (o as unknown as { visible?: boolean }).visible);
            if (sparks.length > 0) framesWithSpark += 1;
        }
        return framesWithSpark;
    });
    expect(sparkFramesSeen, 'электрические искры реально появляются на кадрах при HP ≤ 40%').toBeGreaterThan(0);

    ctl.emitShots = false;
    ctl.hpPct = 15;
    await expect.poll(async () => (await probe()).smokeCount).toBe(4);
    await expect.poll(async () => (await probe()).flameCount).toBe(3);
    expect((await probe()).frameName).toBe('boss_damaged');
    expect((await probe()).damageOverlayCount).toBe(0);
    await page.screenshot({ path: 'test-results/boss-critical.png' });

    // Смерть босса: мгновенный штатный взрыв и удаление всех объектов BossView (HP-полоска не создаётся).
    ctl.mode = 'kill';
    await expect.poll(async () => (await probe()).bodyCount).toBe(0);
    const afterDeath = await probe();
    expect(afterDeath.barCount).toBe(0);
    expect(afterDeath.bossViewAlive).toBe(false);
    await expect
        .poll(async () => (await readSoundCalls(page)).filter((s) => s.key === 'barrel_explosion').length)
        .toBeGreaterThan(0);

    // Респавн (повторное появление): новый чистый BossView без старых повреждений, ровно один.
    ctl.hpPct = 100;
    ctl.mode = 'alive';
    await expect.poll(async () => (await probe()).bodyCount).toBe(1);
    const respawned = await probe();
    expect(respawned.frameName).toBe('boss');
    expect(respawned.damageOverlayCount).toBe(0);
    expect(respawned.smokeCount).toBe(0);
    expect(respawned.barCount, 'после респавна HP-полоска не создаётся').toBe(0);

    // Перезапуск сцены при живом боссе: SHUTDOWN уничтожает старый BossView, после create нет дублей тела.
    ctl.hpPct = 100;
    ctl.mode = 'alive';
    await expect.poll(async () => (await probe()).bodyCount).toBe(1);
    await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return;
        game.scene.getScene('GameScene').scene.restart();
    });
    await expect.poll(async () => (await probe()).bodyCount).toBe(1);
    const afterRestart = await probe();
    expect(afterRestart.barCount, 'после рестарта сцены HP-полоска не создаётся').toBe(0);
    expect(afterRestart.bossViewAlive).toBe(true);

    // Корректное удаление по протоколу (removedPlayers + explosion) и сразу после него — без фантомов.
    ctl.mode = 'kill';
    await expect.poll(async () => (await probe()).bodyCount).toBe(0);
    expect((await probe()).barCount).toBe(0);

    expectNoErrors(errors);
});
