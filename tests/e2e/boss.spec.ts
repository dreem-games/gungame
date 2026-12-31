import { BOSS_ID, BOSS_MUZZLE_LOCAL_X, BOSS_MUZZLE_LOCAL_Y } from '../../shared/constants.ts';
import type { GameEvent, PlayerShotEvent, PlayerState } from '../../shared/protocol.ts';
import { WEAPONS } from '../../shared/weapons.ts';
import { RB_BACKPACK, RB_TORSO_LAYER } from '../../src/view/robotBossArt.ts';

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

interface PointArg {
    x: number;
    y: number;
}

interface SceneProbe {
    bodyCount: number;
    barCount: number;
    bossViewAlive: boolean;
    zombieBossViewAlive: boolean;
    inRemoteSprites: boolean;
    bodyTexture: string | null;
    armLTexture: string | null;
    armRTexture: string | null;
    originX: number;
    originY: number;
    scaleX: number;
    scaleY: number;
    x: number;
    y: number;
    rotation: number;
    bodyRot: number;
    headRot: number;
    legCount: number;
    damageOverlayCount: number;
    sparkCount: number;
    smokeCount: number;
    flameCount: number;
    sparksOk: boolean;
    flamesMatch3: boolean;
}

interface ProbeArgs {
    bossId: string;
    arcLocal: PointArg;
    flameLocals: readonly PointArg[];
}

function probeBossInBrowser(args: ProbeArgs): SceneProbe {
    const game = window.__GAME__;
    if (!game) throw new Error('Нет window.__GAME__');
    const gs = game.scene.getScene('GameScene') as unknown as {
        children: { getAll(): Array<{ name?: string; visible: boolean; x?: number; y?: number }> };
        remoteSprites: Map<string, unknown>;
        bossView: unknown;
        zombieBossView: unknown;
    };
    const list = gs.children.getAll();
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- page.evaluate исполняет функцию в изолированном контексте браузера
    const texKey = (o: Record<string, unknown> | undefined): string | null => {
        const t = o?.texture as { key?: string } | undefined;
        return t && typeof t.key === 'string' ? t.key : null;
    };
    const findOne = (name: string): Record<string, unknown> | undefined =>
        list.find((o) => o.name === name) as unknown as Record<string, unknown> | undefined;
    const body = findOne('bossBody');
    const head = findOne('bossHead');
    const armL = findOne('bossArmL');
    const armR = findOne('bossArmR');

    const bx = Number(body?.x ?? 0);
    const by = Number(body?.y ?? 0);
    const brot = Number(body?.rotation ?? 0);
    const cosA = Math.cos(brot);
    const sinA = Math.sin(brot);
    const localToWorld = (p: PointArg): PointArg => ({
        x: bx + p.x * cosA - p.y * sinA,
        y: by + p.x * sinA + p.y * cosA
    });

    const sparks = list.filter((o) => o.name === 'bossSpark' && o.visible);
    const expectedArc = localToWorld(args.arcLocal);
    const nSparks = sparks.length;
    const sparksOk =
        nSparks > 0 &&
        sparks.every((s) => Math.hypot(Number(s.x ?? 0) - expectedArc.x, Number(s.y ?? 0) - expectedArc.y) < 8);

    const flames = list.filter((o) => o.name === 'bossFlame' && o.visible);
    const expectedFlames = args.flameLocals.map(localToWorld);
    let flamesMatch3 = flames.length === 3 && expectedFlames.length === 3;
    if (flamesMatch3) {
        const nearestIdx: number[] = [];
        for (const f of flames) {
            let bestIdx = 0;
            let bestD = Number.POSITIVE_INFINITY;
            for (let j = 0; j < expectedFlames.length; j++) {
                const d = Math.hypot(Number(f.x ?? 0) - expectedFlames[j].x, Number(f.y ?? 0) - expectedFlames[j].y);
                if (d < bestD) {
                    bestD = d;
                    bestIdx = j;
                }
            }
            if (bestD >= 8) flamesMatch3 = false;
            nearestIdx.push(bestIdx);
        }
        if (new Set(nearestIdx).size !== 3) flamesMatch3 = false;
    }

    return {
        bodyCount: list.filter((o) => o.name === 'bossBody').length,
        barCount: list.filter((o) => o.name === 'bossHealthBar').length,
        bossViewAlive: Boolean(gs.bossView),
        zombieBossViewAlive: Boolean(gs.zombieBossView),
        inRemoteSprites: gs.remoteSprites.has(args.bossId),
        bodyTexture: texKey(body),
        armLTexture: texKey(armL),
        armRTexture: texKey(armR),
        originX: Number(body?.originX ?? 0),
        originY: Number(body?.originY ?? 0),
        scaleX: Number(body?.scaleX ?? 0),
        scaleY: Number(body?.scaleY ?? 0),
        x: bx,
        y: by,
        rotation: brot,
        bodyRot: brot,
        headRot: Number(head?.rotation ?? 0),
        legCount: list.filter((o) => o.name === 'bossLegL' || o.name === 'bossLegR').length,
        damageOverlayCount: list.filter((o) => o.name === 'bossCracks').length,
        sparkCount: nSparks,
        smokeCount: list.filter((o) => o.name === 'bossSmoke' && o.visible).length,
        flameCount: flames.length,
        sparksOk,
        flamesMatch3
    };
}

test('Босс в браузере: многослойный робот, ноги и non-slip шаг с robot_step, руки по серверу, голова/торс, серво robot_turn, HP, взрыв, респавн, рестарт и смена вида', async ({
    page,
    errors
}) => {
    test.setTimeout(90_000);

    const ctl = {
        mode: 'off' as 'off' | 'alive' | 'kill',
        moveMode: 'stationary' as 'stationary' | 'orbit' | 'turn' | 'fixed',
        bossKind: 'robot' as 'robot' | 'zombie',
        hpPct: 100,
        rotation: 0.2,
        offsetX: 260,
        offsetY: -20,
        emitShots: false,
        teleportSeq: 1,
        lastShotWallMs: 0,
        nextBarrelSign: -1 as -1 | 1
    };
    let lastBossX = 0;
    let lastBossY = 0;
    let lastSentRot = ctl.rotation;
    let teleportSeq = 1;
    let prevMode: 'off' | 'alive' | 'kill' = 'off';
    let prevMoveMode: typeof ctl.moveMode = 'stationary';
    // Состояние траекторий прокси в контексте Node (переписываем исходящие серверные снимки, не трогая self клиента).
    let orbitCenterX = 0;
    let orbitCenterY = 0;
    let orbitT0 = 0;
    let turnFixedX = 0;
    let turnFixedY = 0;
    let turnT0 = 0;
    let turnBaseRot = 0;
    let fixedX = 0;
    let fixedY = 0;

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
                const serverTimeMs = Number(rec.serverTimeMs);
                const tSec = serverTimeMs / 1000;
                const out: Record<string, unknown> = {
                    ...rec,
                    players: [...(rec.players as PlayerState[])],
                    events: [...(rec.events as GameEvent[])],
                    removedPlayers: [...(rec.removedPlayers as string[])]
                };

                // Новая жизнь после off/kill — свежий teleportSeq, позиция от текущей точки.
                if (ctl.mode === 'alive' && prevMode !== 'alive') {
                    teleportSeq += 1;
                    ctl.teleportSeq = teleportSeq;
                    if (lastBossX === 0 && lastBossY === 0) {
                        lastBossX = self.x + ctl.offsetX;
                        lastBossY = self.y + ctl.offsetY;
                    }
                }

                // Переход между режимами движения без скачка позиции (вход в орбиту центром по первой точке).
                if (ctl.moveMode !== prevMoveMode) {
                    if (ctl.moveMode === 'orbit') {
                        const startX = lastBossX || self.x + ctl.offsetX;
                        const startY = lastBossY || self.y + ctl.offsetY;
                        orbitCenterX = startX - 75;
                        orbitCenterY = startY;
                        orbitT0 = tSec;
                    } else if (ctl.moveMode === 'turn') {
                        turnFixedX = lastBossX || self.x + ctl.offsetX;
                        turnFixedY = lastBossY || self.y + ctl.offsetY;
                        turnT0 = tSec;
                        turnBaseRot = lastSentRot;
                    } else if (ctl.moveMode === 'fixed') {
                        fixedX = lastBossX;
                        fixedY = lastBossY;
                        ctl.rotation = lastSentRot;
                    }
                    prevMoveMode = ctl.moveMode;
                }

                if (ctl.mode === 'alive') {
                    let bx: number;
                    let by: number;
                    let rot: number;
                    if (ctl.moveMode === 'orbit') {
                        const ang = 2.4 * (tSec - orbitT0);
                        bx = orbitCenterX + 75 * Math.cos(ang);
                        by = orbitCenterY + 75 * Math.sin(ang);
                        rot = ctl.rotation;
                    } else if (ctl.moveMode === 'turn') {
                        bx = turnFixedX;
                        by = turnFixedY;
                        rot = Math.atan2(
                            Math.sin(turnBaseRot + 2.2 * (tSec - turnT0)),
                            Math.cos(turnBaseRot + 2.2 * (tSec - turnT0))
                        );
                    } else if (ctl.moveMode === 'fixed') {
                        bx = fixedX;
                        by = fixedY;
                        rot = ctl.rotation;
                    } else {
                        bx = self.x + ctl.offsetX;
                        by = self.y + ctl.offsetY;
                        rot = ctl.rotation;
                    }
                    lastBossX = bx;
                    lastBossY = by;
                    lastSentRot = rot;
                    ctl.rotation = ctl.moveMode === 'turn' ? rot : ctl.rotation;
                    const bossState: PlayerState = {
                        id: BOSS_ID,
                        x: Math.round(bx * 10) / 10,
                        y: Math.round(by * 10) / 10,
                        vx: 0,
                        vy: 0,
                        rotation: rot,
                        hp: ctl.hpPct,
                        isDead: false,
                        teleportSeq: ctl.teleportSeq
                    };
                    if (ctl.bossKind === 'zombie') bossState.bossKind = 'zombie';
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
                    prevMode = 'off';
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
                    ws.send(JSON.stringify(out));
                    return;
                }

                prevMode = ctl.mode;
                ws.send(JSON.stringify(out));
            });
        }
    );

    await openAndWaitReady(page);
    // Жест пользователя + установка spy + ожидание разблокировки аудио (installSoundSpy сам ждёт декода всех 25 SFX).
    await page.mouse.click(640, 360);
    await installSoundSpy(page);
    await installFlashSpy(page);
    await expect
        .poll(
            () =>
                page.evaluate(() => {
                    const g = window.__GAME__;
                    return Boolean(g && g.sound && !g.sound.locked);
                }),
            { message: 'Аудио разблокировано после жеста и установки spy' }
        )
        .toBe(true);

    const probe = (): Promise<SceneProbe> =>
        page.evaluate<SceneProbe, ProbeArgs>(probeBossInBrowser, {
            bossId: BOSS_ID,
            arcLocal: RB_BACKPACK.arcLocal,
            flameLocals: RB_BACKPACK.flameLocals
        });

    const countServoPlaying = (): Promise<number> =>
        page.evaluate(() => {
            const g = window.__GAME__;
            if (!g) return 0;
            return g.sound.getAll('robot_turn').filter((s) => s.isPlaying).length;
        });

    const countStepPlaying = (): Promise<number> =>
        page.evaluate(() => {
            const g = window.__GAME__;
            if (!g) return 0;
            return g.sound.getAll('robot_step').filter((s) => s.isPlaying).length;
        });

    ctl.mode = 'alive';
    ctl.hpPct = 100;
    ctl.bossKind = 'robot';
    ctl.moveMode = 'stationary';
    ctl.emitShots = true;

    await expect.poll(async () => (await probe()).bodyCount, { message: 'Корпус босса создан ровно один раз' }).toBe(1);
    const initial = await probe();
    expect(initial.barCount, 'HP-полоска босса не рисуется').toBe(0);
    expect(initial.bossViewAlive).toBe(true);
    expect(initial.inRemoteSprites, 'босс не создаёт человеческий rig в remoteSprites').toBe(false);
    expect(initial.bodyTexture).toBe('robot-boss-torso-ok');
    expect(initial.armLTexture).toBe('robot-boss-arm-l-ok');
    expect(initial.armRTexture).toBe('robot-boss-arm-r-ok');
    expect(Math.abs(initial.originX - RB_TORSO_LAYER.originX)).toBeLessThan(1e-6);
    expect(Math.abs(initial.originY - RB_TORSO_LAYER.originY)).toBeLessThan(1e-6);
    expect(initial.scaleX).toBeCloseTo(1, 5);
    expect(initial.scaleY).toBeCloseTo(1, 5);
    expect(initial.legCount).toBe(2);
    expect(initial.damageOverlayCount).toBe(0);
    expect(initial.smokeCount).toBe(0);

    await page.screenshot({ path: 'test-results/boss-healthy.png' });

    // Поворот и сдвиг интерполируются и применяются к торсу/голове/рукам.
    ctl.rotation = 1.3;
    ctl.offsetX = 330;
    await expect
        .poll(async () => {
            const p = await probe();
            return Math.abs(p.bodyRot - 1.3) < 0.12 && Math.abs(p.headRot - 1.3) < 0.12;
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

    // Стадии повреждения по нормализованному HP из снимка: текстуры торса и рук ok → dmg без изменения origin/scale.
    ctl.hpPct = 55;
    await expect.poll(async () => (await probe()).bodyTexture).toBe('robot-boss-torso-dmg');
    await expect.poll(async () => (await probe()).armLTexture).toBe('robot-boss-arm-l-dmg');
    await expect.poll(async () => (await probe()).armRTexture).toBe('robot-boss-arm-r-dmg');
    const damaged = await probe();
    expect(damaged.bodyCount).toBe(1);
    expect(damaged.legCount).toBe(2);
    expect(damaged.damageOverlayCount).toBe(0);
    expect(damaged.smokeCount).toBe(0);
    expect(damaged.sparkCount).toBe(0);
    expect(Math.abs(damaged.originX - RB_TORSO_LAYER.originX)).toBeLessThan(1e-6);
    expect(damaged.scaleX).toBeCloseTo(1, 5);
    expect(damaged.scaleY).toBeCloseTo(1, 5);

    ctl.hpPct = 35;
    // Искры проверяются в одном poll вместе с ненулевым числом видимых и близостью к рюкзаку (<8 мир. px).
    await expect.poll(async () => (await probe()).sparksOk, { timeout: 8000 }).toBe(true);
    expect((await probe()).bodyTexture).toBe('robot-boss-torso-dmg');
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
    await expect.poll(async () => (await probe()).flamesMatch3, { timeout: 8000 }).toBe(true);
    await expect.poll(async () => (await probe()).smokeCount, { timeout: 8000 }).toBeGreaterThan(0);
    expect((await probe()).bodyTexture).toBe('robot-boss-torso-dmg');
    expect((await probe()).damageOverlayCount).toBe(0);
    await page.screenshot({ path: 'test-results/boss-critical.png' });

    // Орбита без скачка из покоя: радиус 75, угловая скорость 2.4 рад/с (~180 px/s), угол прицела фиксирован.
    ctl.hpPct = 100;
    ctl.rotation = 1.3;
    ctl.moveMode = 'orbit';
    // Даём орбите и интерполятору выйти на скорость, затем меряем прирост robot_step за 1.5 с.
    await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 500)));
    const stepsBefore = (await readSoundCalls(page)).filter((s) => s.key === 'robot_step').length;
    await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 1500)));
    const stepsAfter = (await readSoundCalls(page)).filter((s) => s.key === 'robot_step').length;
    expect(stepsAfter - stepsBefore, 'прирост robot_step за 1.5 с орбиты ≥ 3').toBeGreaterThanOrEqual(3);

    // Непрерывный поворот из зафиксированной последней позиции на 2.2t: одна и та же петля robot_turn, невидимая для sound.play spy.
    ctl.moveMode = 'turn';
    await expect.poll(countServoPlaying, { timeout: 8000 }).toBe(1);
    await page.evaluate(() => {
        const g = window.__GAME__;
        const w = window as unknown as { servoLoopRef?: unknown };
        w.servoLoopRef = g ? g.sound.getAll('robot_turn').find((s) => s.isPlaying) : undefined;
    });
    await page.evaluate(() => new Promise<void>((resolve) => setTimeout(resolve, 700)));
    const sameLoopStillPlaying = await page.evaluate(() => {
        const g = window.__GAME__;
        if (!g) return false;
        const playing = g.sound.getAll('robot_turn').filter((s) => s.isPlaying);
        const ref = (window as unknown as { servoLoopRef?: unknown }).servoLoopRef;
        return playing.length === 1 && playing[0] === ref;
    });
    expect(sameLoopStillPlaying, 'петля сервопривода остаётся тем же самым экземпляром').toBe(true);
    expect(
        (await readSoundCalls(page)).filter((s) => s.key === 'robot_turn').length,
        'spy на sound.play не видит петлю robot_turn (она идёт через sound.add)'
    ).toBe(0);

    // Заморозка угла: за 2 с ноль играющих robot_turn.
    ctl.moveMode = 'fixed';
    await expect.poll(countServoPlaying, { timeout: 2000 }).toBe(0);
    const maxServoAfterFreeze = await page.evaluate(
        () =>
            new Promise<number>((resolve) => {
                const g = window.__GAME__;
                let maxN = 0;
                const start = performance.now();
                const timer = setInterval(() => {
                    const n = g ? g.sound.getAll('robot_turn').filter((s) => s.isPlaying).length : 0;
                    maxN = Math.max(maxN, n);
                    if (performance.now() - start >= 1200) {
                        clearInterval(timer);
                        resolve(maxN);
                    }
                }, 50);
            })
    );
    expect(maxServoAfterFreeze, 'после заморозки угла петля серво не возобновляется в тишине').toBe(0);

    // Удаление (смерть) гасит петлю и недоигравший one-shot шага и сразу убирает BossView.
    ctl.moveMode = 'turn';
    await expect.poll(countServoPlaying, { timeout: 8000 }).toBe(1);
    ctl.mode = 'kill';
    await expect.poll(async () => (await probe()).bodyCount).toBe(0);
    const afterDeath = await probe();
    expect(afterDeath.barCount).toBe(0);
    expect(afterDeath.bossViewAlive).toBe(false);
    await expect.poll(countServoPlaying, { message: 'После смерти 0 играющих robot_turn' }).toBe(0);
    await expect.poll(countStepPlaying, { message: 'После смерти 0 играющих robot_step' }).toBe(0);
    await expect
        .poll(async () => (await readSoundCalls(page)).filter((s) => s.key === 'barrel_explosion').length)
        .toBeGreaterThan(0);

    // Респавн (повторное появление): новый чистый BossView, ровно один, при рестарте сцены старый view и петля остановлены.
    ctl.hpPct = 100;
    ctl.bossKind = 'robot';
    ctl.moveMode = 'stationary';
    ctl.mode = 'alive';
    await expect.poll(async () => (await probe()).bodyCount).toBe(1);
    const respawned = await probe();
    expect(respawned.bodyTexture).toBe('robot-boss-torso-ok');
    expect(respawned.armLTexture).toBe('robot-boss-arm-l-ok');
    expect(respawned.damageOverlayCount).toBe(0);
    expect(respawned.smokeCount).toBe(0);
    expect(respawned.barCount, 'после респавна HP-полоска не создаётся').toBe(0);

    ctl.moveMode = 'turn';
    await expect.poll(countServoPlaying).toBe(1);
    await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return;
        const gs = game.scene.getScene('GameScene') as unknown as { bossView: unknown };
        const w = window as unknown as {
            bossBeforeRestart?: unknown;
            servoBeforeRestart?: { isPlaying?: boolean };
            servoOldLifeCycle?: { stopCalls: number; destroyCalls: number };
        };
        w.bossBeforeRestart = gs.bossView;
        const oldLoop = game.sound.getAll('robot_turn').find((s) => s.isPlaying);
        w.servoBeforeRestart = oldLoop;
        const lifeCycle = { stopCalls: 0, destroyCalls: 0 };
        w.servoOldLifeCycle = lifeCycle;
        if (oldLoop) {
            const origStop = oldLoop.stop.bind(oldLoop);
            const origDestroy = oldLoop.destroy.bind(oldLoop);
            oldLoop.stop = () => {
                const wasPlaying = oldLoop.isPlaying;
                const result = origStop();
                if (wasPlaying) lifeCycle.stopCalls += 1;
                return result;
            };
            oldLoop.destroy = () => {
                lifeCycle.destroyCalls += 1;
                origDestroy();
            };
        }
        game.scene.getScene('GameScene').scene.restart();
    });
    // Сразу после вызова restart() переводим босса в покой, чтобы в новой сцене rotation не продолжала вращаться.
    ctl.moveMode = 'stationary';
    await expect
        .poll(
            async () => {
                const newInst = await page.evaluate(() => {
                    const game = window.__GAME__;
                    if (!game) return false;
                    const gs = game.scene.getScene('GameScene') as unknown as { bossView: unknown };
                    const w = window as unknown as { bossBeforeRestart?: unknown };
                    return Boolean(gs.bossView && gs.bossView !== w.bossBeforeRestart);
                });
                const bodyN = (await probe()).bodyCount;
                return newInst && bodyN === 1;
            },
            { message: 'После рестарта сцены создан новый ненулевой экземпляр BossView без дублей тела' }
        )
        .toBe(true);
    await expect.poll(countServoPlaying, { message: 'после рестарта в покое не играет лишняя петля' }).toBe(0);
    const oldServoState = await page.evaluate(() => {
        const w = window as unknown as {
            servoBeforeRestart?: { isPlaying?: boolean };
            servoOldLifeCycle?: { stopCalls: number; destroyCalls: number };
        };
        return {
            hasOldRef: Boolean(w.servoBeforeRestart),
            oldPlaying: w.servoBeforeRestart ? Boolean(w.servoBeforeRestart.isPlaying) : true,
            stopCalls: w.servoOldLifeCycle?.stopCalls ?? -1,
            destroyCalls: w.servoOldLifeCycle?.destroyCalls ?? -1
        };
    });
    expect(oldServoState.hasOldRef, 'ссылка на старую петлю до рестарта была сохранена').toBe(true);
    expect(oldServoState.oldPlaying, 'рестарт сцены остановил прежнюю петлю сервопривода').toBe(false);
    expect(oldServoState.stopCalls, 'прежняя петля остановлена ровно 1 раз').toBe(1);
    expect(oldServoState.destroyCalls, 'прежняя петля уничтожена ровно 1 раз').toBe(1);

    const afterRestart = await probe();
    expect(afterRestart.barCount, 'после рестарта сцены HP-полоска не создаётся').toBe(0);
    expect(afterRestart.bossViewAlive).toBe(true);
    expect(afterRestart.bodyTexture).toBe('robot-boss-torso-ok');

    // Смена вида робот → зомби-босс → робот гасит петлю сервопривода робота при переключении на ZombieBossView.
    ctl.moveMode = 'turn';
    await expect.poll(countServoPlaying, { timeout: 8000 }).toBe(1);
    ctl.bossKind = 'zombie';
    ctl.hpPct = 80;
    await expect
        .poll(
            async () => {
                const p = await probe();
                return !p.bossViewAlive && p.zombieBossViewAlive;
            },
            { message: 'Смена bossKind переключила BossView на ZombieBossView' }
        )
        .toBe(true);
    expect(await countServoPlaying(), 'при смене вида на зомби-босса петля серво робота остановлена').toBe(0);

    ctl.bossKind = 'robot';
    ctl.moveMode = 'stationary';
    ctl.hpPct = 100;
    await expect
        .poll(async () => {
            const p = await probe();
            return p.bodyCount === 1 && p.bossViewAlive && !p.zombieBossViewAlive;
        })
        .toBe(true);

    // Корректное удаление по протоколу (removedPlayers + explosion) и сразу после него — без фантомов и без петли.
    ctl.mode = 'kill';
    await expect.poll(async () => (await probe()).bodyCount).toBe(0);
    expect((await probe()).barCount).toBe(0);
    expect(await countServoPlaying()).toBe(0);

    expectNoErrors(errors);
});

test('Босс в браузере при low графике без EffectsManager (и переключении live normal→low→normal): слои, ноги, искры, пламя и дым рюкзака работают', async ({
    page,
    errors
}) => {
    test.setTimeout(60_000);

    const ctl = { hpPct: 100, present: true };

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
                    players: [...(rec.players as PlayerState[])].filter((p) => p.id !== BOSS_ID),
                    removedPlayers: (rec.removedPlayers as string[]).filter((id) => id !== BOSS_ID)
                };
                if (ctl.present) {
                    const bossState: PlayerState = {
                        id: BOSS_ID,
                        x: self.x + 280,
                        y: self.y,
                        vx: 0,
                        vy: 0,
                        rotation: 0.5,
                        hp: ctl.hpPct,
                        isDead: false,
                        teleportSeq: 1
                    };
                    out.players = [...(out.players as PlayerState[]), bossState];
                }
                ws.send(JSON.stringify(out));
            });
        }
    );

    await openAndWaitReady(page);
    await installSoundSpy(page);

    const probe = (): Promise<SceneProbe> =>
        page.evaluate<SceneProbe, ProbeArgs>(probeBossInBrowser, {
            bossId: BOSS_ID,
            arcLocal: RB_BACKPACK.arcLocal,
            flameLocals: RB_BACKPACK.flameLocals
        });

    await expect.poll(async () => (await probe()).bodyCount).toBe(1);
    expect((await probe()).legCount).toBe(2);
    expect((await probe()).bodyTexture).toBe('robot-boss-torso-ok');

    // Переключаем графику live в low без перезагрузки: EffectsManager удаляется (this.effects === null), BossView не зависит от него.
    await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return;
        const gs = game.scene.getScene('GameScene') as unknown as {
            graphicsQuality: string;
            setGraphicsQuality(q: 'normal' | 'low'): void;
        };
        gs.graphicsQuality = 'low';
        gs.setGraphicsQuality('low');
    });
    await expect
        .poll(() =>
            page.evaluate(() => {
                const game = window.__GAME__;
                if (!game) return false;
                const gs = game.scene.getScene('GameScene') as unknown as { effects: unknown; graphicsQuality: string };
                return gs.effects === null && gs.graphicsQuality === 'low';
            })
        )
        .toBe(true);

    ctl.hpPct = 35;
    await expect.poll(async () => (await probe()).sparksOk, { timeout: 8000 }).toBe(true);

    ctl.hpPct = 15;
    await expect.poll(async () => (await probe()).flamesMatch3, { timeout: 8000 }).toBe(true);
    await expect.poll(async () => (await probe()).smokeCount).toBeGreaterThan(0);
    expect((await probe()).legCount).toBe(2);

    // Возврат в normal и здоровый корпус: view тот же, все слои на месте, без ошибок и предупреждений текстур.
    await page.evaluate(() => {
        const game = window.__GAME__;
        if (!game) return;
        const gs = game.scene.getScene('GameScene') as unknown as {
            setGraphicsQuality(q: 'normal' | 'low'): void;
        };
        gs.setGraphicsQuality('normal');
    });
    ctl.hpPct = 100;
    await expect.poll(async () => (await probe()).bodyTexture).toBe('robot-boss-torso-ok');
    expect((await probe()).flamesMatch3).toBe(false);
    // Выпущенные клубы дымятся по инерции мира до конца жизни (~1.7 с), новые при HP 100 не спавнятся.
    await expect.poll(async () => (await probe()).smokeCount, { timeout: 4000 }).toBe(0);
    expect((await probe()).legCount).toBe(2);

    expectNoErrors(errors);
});
