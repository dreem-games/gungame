// oxlint-disable no-await-in-loop -- rAF walking windows are captured sequentially for one zombie at a time, without overlap.
import { WORLD_SIZE } from '../../shared/constants.ts';
import { borderWallShapes, collidersOverlap, makeCircleShape } from '../../shared/geometry.ts';
import type { ColliderShape } from '../../shared/geometry.ts';
import type { GameEvent, PlayerState } from '../../shared/protocol.ts';
import { DEPTHS } from '../../src/view/depths.ts';

import { expect, expectNoErrors, openAndWaitReady, test, waitBrowserMs } from './fixtures.ts';

interface ZombieProbePart {
    texture: string | null;
    visible: boolean;
    depth: number;
    x: number;
    y: number;
    rotation: number;
    scaleX: number;
    scaleY: number;
    originX: number;
    originY: number;
    alpha: number;
}

interface ZombieProbeEntry {
    exists: boolean;
    visibleCount: number;
    helmetVisibleCount: number;
    armU: ZombieProbePart;
    armL: ZombieProbePart;
    torso: ZombieProbePart;
    head: ZombieProbePart;
    corpse: ZombieProbePart;
    legL: ZombieProbePart & { footX: number; footY: number };
    legR: ZombieProbePart & { footX: number; footY: number };
    helmet: ZombieProbePart;
    inRemoteSprites: boolean;
}

type ZombieProbeMap = Record<'zombie-1' | 'zombie-2' | 'zombie-3' | 'zombie-4', ZombieProbeEntry>;

interface LegFrame {
    t: number;
    bodyX: number;
    bodyY: number;
    footLX: number;
    footLY: number;
    footRX: number;
    footRY: number;
    scaleL: number;
    scaleR: number;
    anchL: boolean;
    anchR: boolean;
}

const PROBE_IDS = ['zombie-1', 'zombie-2', 'zombie-3', 'zombie-4'] as const;

function readProbeInBrowser(): ZombieProbeMap {
    const game = window.__GAME__;
    if (!game) throw new Error('Нет window.__GAME__');
    const gs = game.scene.getScene('GameScene') as unknown as {
        zombieViews: Map<
            string,
            {
                armU: Record<string, unknown>;
                armL: Record<string, unknown>;
                torso: Record<string, unknown>;
                head: Record<string, unknown>;
                corpse: Record<string, unknown>;
                legL: Record<string, unknown>;
                legR: Record<string, unknown>;
                helmet: Record<string, unknown>;
            }
        >;
        remoteSprites: Map<string, unknown>;
    };
    // oxlint-disable-next-line unicorn/consistent-function-scoping -- page.evaluate runs the function in an isolated browser context
    const toPart = (raw: Record<string, unknown> | undefined): ZombieProbePart => {
        const r = raw ?? {};
        const tex = r.texture as { key?: string } | undefined;
        return {
            texture: tex && typeof tex.key === 'string' ? tex.key : null,
            visible: r.visible === true,
            depth: Number(r.depth ?? 0),
            x: Number(r.x ?? 0),
            y: Number(r.y ?? 0),
            rotation: Number(r.rotation ?? 0),
            scaleX: Number(r.scaleX ?? 0),
            scaleY: Number(r.scaleY ?? 0),
            originX: Number(r.originX ?? 0),
            originY: Number(r.originY ?? 0),
            alpha: Number(r.alpha ?? 0)
        };
    };
    const out = {} as ZombieProbeMap;
    for (const id of ['zombie-1', 'zombie-2', 'zombie-3', 'zombie-4'] as const) {
        const v = gs.zombieViews.get(id);
        const legL = toPart(v?.legL);
        const legR = toPart(v?.legR);
        const parts = v
            ? [v.armU, v.armL, v.torso, v.head, v.corpse, v.legL, v.legR, v.helmet].map((p) => p?.visible === true)
            : [];
        out[id] = {
            exists: Boolean(v),
            visibleCount: parts.filter(Boolean).length,
            helmetVisibleCount: v?.helmet.visible === true ? 1 : 0,
            armU: toPart(v?.armU),
            armL: toPart(v?.armL),
            torso: toPart(v?.torso),
            head: toPart(v?.head),
            corpse: toPart(v?.corpse),
            legL: {
                ...legL,
                footX: legL.x + 66 * legL.scaleX * Math.cos(legL.rotation),
                footY: legL.y + 66 * legL.scaleX * Math.sin(legL.rotation)
            },
            legR: {
                ...legR,
                footX: legR.x + 66 * legR.scaleX * Math.cos(legR.rotation),
                footY: legR.y + 66 * legR.scaleX * Math.sin(legR.rotation)
            },
            helmet: toPart(v?.helmet),
            inRemoteSprites: gs.remoteSprites.has(id)
        };
    }
    return out;
}

function sampleLegsFramesInBrowser(args: { id: string; durationMs: number }): Promise<LegFrame[]> {
    return new Promise<LegFrame[]>((resolve) => {
        const game = window.__GAME__;
        if (!game) throw new Error('Нет window.__GAME__');
        const gs = game.scene.getScene('GameScene') as unknown as {
            zombieViews: Map<
                string,
                {
                    legL: Record<string, unknown>;
                    legR: Record<string, unknown>;
                    torso: Record<string, unknown>;
                    gaitState?: { anchorActive: boolean[] };
                }
            >;
        };
        const rows: LegFrame[] = [];
        const start = performance.now();
        const step = (): void => {
            const now = performance.now();
            const v = gs.zombieViews.get(args.id);
            if (v) {
                const ll = v.legL;
                const lr = v.legR;
                const lx = Number(ll.x);
                const ly = Number(ll.y);
                const lrot = Number(ll.rotation);
                const ls = Number(ll.scaleX);
                const rx = Number(lr.x);
                const ry = Number(lr.y);
                const rrot = Number(lr.rotation);
                const rs = Number(lr.scaleX);
                rows.push({
                    t: now,
                    bodyX: Number(v.torso.x),
                    bodyY: Number(v.torso.y),
                    footLX: lx + 66 * ls * Math.cos(lrot),
                    footLY: ly + 66 * ls * Math.sin(lrot),
                    footRX: rx + 66 * rs * Math.cos(rrot),
                    footRY: ry + 66 * rs * Math.sin(rrot),
                    scaleL: ls,
                    scaleR: rs,
                    anchL: v.gaitState?.anchorActive?.[0] === true,
                    anchR: v.gaitState?.anchorActive?.[1] === true
                });
            }
            if (now - start >= args.durationMs) resolve(rows);
            else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    });
}

function measureSettledHelmetInBrowser(args: {
    durationMs: number;
}): Promise<{ x: number; y: number; rot: number; t: number; visible: boolean; depth: number }[]> {
    return new Promise((resolve) => {
        const game = window.__GAME__;
        if (!game) throw new Error('Нет window.__GAME__');
        const gs = game.scene.getScene('GameScene') as unknown as {
            zombieViews: Map<
                string,
                { helmet: { x: number; y: number; rotation: number; visible: boolean; depth: number } }
            >;
        };
        const rows: Array<{ x: number; y: number; rot: number; t: number; visible: boolean; depth: number }> = [];
        const start = performance.now();
        const step = (): void => {
            const now = performance.now();
            const v = gs.zombieViews.get('zombie-3');
            if (v)
                rows.push({
                    x: v.helmet.x,
                    y: v.helmet.y,
                    rot: v.helmet.rotation,
                    t: now,
                    visible: v.helmet.visible,
                    depth: v.helmet.depth
                });
            if (now - start >= args.durationMs) resolve(rows);
            else requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
    });
}

function saveZombie3RefsInBrowser(): number {
    const game = window.__GAME__;
    if (!game) throw new Error('Нет window.__GAME__');
    const gs = game.scene.getScene('GameScene') as unknown as {
        zombieViews: Map<string, Record<string, unknown>>;
    };
    const v = gs.zombieViews.get('zombie-3');
    if (!v) return 0;
    const imgs = [v.armU, v.armL, v.torso, v.head, v.corpse, v.legL, v.legR, v.helmet];
    (window as unknown as { z3SavedImages: unknown[] }).z3SavedImages = imgs;
    return imgs.length;
}

function checkZombie3RemovalInBrowser(): { viewExists: boolean; removedFromDisplay: number; total: number } {
    const game = window.__GAME__;
    if (!game) throw new Error('Нет window.__GAME__');
    const gs = game.scene.getScene('GameScene') as unknown as {
        zombieViews: Map<string, unknown>;
        children: { getAll(): unknown[] };
    };
    const w = window as unknown as { z3SavedImages?: unknown[] };
    const imgs = w.z3SavedImages ?? [];
    const display = gs.children.getAll();
    return {
        viewExists: gs.zombieViews.has('zombie-3'),
        removedFromDisplay: imgs.filter((im) => !display.includes(im)).length,
        total: imgs.length
    };
}

function maxStepInLongestHold(
    frames: LegFrame[],
    side: 'L' | 'R'
): { intervals: number; maxStep: number; swaps: number; holds: number } {
    let holds = 0;
    let swaps = 0;
    let was = false;
    let bestLen = 0;
    let bestMaxStep = Number.POSITIVE_INFINITY;
    let curLen = 0;
    let curMax = 0;
    for (let k = 1; k < frames.length; k++) {
        const a = frames[k - 1];
        const b = frames[k];
        const dx = side === 'L' ? b.footLX - a.footLX : b.footRX - a.footRX;
        const dy = side === 'L' ? b.footLY - a.footLY : b.footRY - a.footRY;
        const step = Math.hypot(dx, dy);
        const fixed = step < 0.05;
        if (fixed) {
            holds++;
            if (!was) swaps++;
            curLen += 1;
            curMax = Math.max(curMax, step);
            if (curLen > bestLen) {
                bestLen = curLen;
                bestMaxStep = curMax;
            }
        } else {
            curLen = 0;
            curMax = 0;
        }
        was = fixed;
    }
    return { intervals: bestLen, maxStep: bestMaxStep, swaps, holds };
}

test('Обычные зомби в браузере: варианты b/cBare/cHelmet/a, ноги non-slip и стойка, каска cHelmet при смерти, респавн и удаление', async ({
    page,
    errors
}) => {
    test.setTimeout(90_000);

    const ctl = {
        speed: 0,
        z3Seq: 1,
        z3Dead: false,
        activeZ3: true,
        activeZ2: true,
        z2Dead: false,
        emitImpactBeforeZ3Death: false,
        impactPending: false
    };

    await page.routeWebSocket(
        (url) => url.pathname.endsWith('/ws'),
        (ws) => {
            const server = ws.connectToServer();
            ws.onMessage((message) => server.send(message));

            interface ZTrack {
                posX: number;
                posY: number;
                lastT: number | null;
                init: boolean;
            }
            const tracks: Record<string, ZTrack> = {
                'zombie-1': { posX: 0, posY: 0, lastT: null, init: false },
                'zombie-2': { posX: 0, posY: 0, lastT: null, init: false },
                'zombie-3': { posX: 0, posY: 0, lastT: null, init: false },
                'zombie-4': { posX: 0, posY: 0, lastT: null, init: false }
            };
            const offsets: Record<string, [number, number]> = {
                'zombie-1': [240, -180],
                'zombie-2': [240, -60],
                'zombie-3': [240, 60],
                'zombie-4': [240, 180]
            };
            // Direction from the outer wall to the arena center, fixed once for the whole route before measurement.
            let routeDirX: number | null = null;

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
                if (rec.type !== 'snapshot' || !Array.isArray(rec.players)) {
                    ws.send(message);
                    return;
                }

                const self = rec.self as { x: number; y: number };
                if (routeDirX === null) routeDirX = self.x > WORLD_SIZE / 2 ? -1 : 1;
                const dirX = routeDirX;
                const serverTimeMs = Number(rec.serverTimeMs);
                const outPlayers = (rec.players as PlayerState[]).filter(
                    (p) => typeof p.id !== 'string' || !p.id.startsWith('zombie-')
                );
                const rawRem = Array.isArray(rec.removedPlayers) ? (rec.removedPlayers as string[]) : [];
                const outRemSet = new Set<string>(rawRem.filter((id) => !id.startsWith('zombie-')));
                const extraEvents: GameEvent[] = [];

                for (const id of PROBE_IDS) {
                    const tr = tracks[id];
                    const [ox, oy] = offsets[id];
                    if (!tr.init) {
                        tr.posX = self.x + dirX * Math.abs(ox);
                        tr.posY = self.y + oy;
                        tr.init = true;
                    }
                    if (tr.lastT !== null && Number.isFinite(serverTimeMs) && serverTimeMs > tr.lastT) {
                        const dt = Math.min(0.25, (serverTimeMs - tr.lastT) / 1000);
                        tr.posX += dirX * ctl.speed * dt;
                    }
                    tr.lastT = Number.isFinite(serverTimeMs) ? serverTimeMs : tr.lastT;

                    const active = id === 'zombie-3' ? ctl.activeZ3 : id === 'zombie-2' ? ctl.activeZ2 : true;
                    if (!active) {
                        outRemSet.add(id);
                        continue;
                    }
                    const seq = id === 'zombie-3' ? ctl.z3Seq : 1;
                    const isDead = id === 'zombie-3' ? ctl.z3Dead : id === 'zombie-2' ? ctl.z2Dead : false;
                    outPlayers.push({
                        id,
                        x: Math.round(tr.posX * 100) / 100,
                        y: Math.round(tr.posY * 100) / 100,
                        vx: isDead ? 0 : dirX * ctl.speed,
                        vy: 0,
                        rotation: dirX === 1 ? 0 : Math.PI,
                        hp: isDead ? 0 : 100,
                        isDead,
                        teleportSeq: seq
                    });
                }

                if (ctl.emitImpactBeforeZ3Death && !ctl.impactPending) {
                    ctl.impactPending = true;
                    extraEvents.push({
                        type: 'impact',
                        id: 'zombie-3',
                        x: tracks['zombie-3'].posX - dirX * 30,
                        y: tracks['zombie-3'].posY,
                        surface: 'flesh'
                    });
                }

                const out: Record<string, unknown> = {
                    ...rec,
                    players: outPlayers,
                    events: [...(rec.events as GameEvent[]), ...extraEvents],
                    removedPlayers: [...outRemSet]
                };
                ws.send(JSON.stringify(out));
            });
        }
    );

    await openAndWaitReady(page);
    const probe = (): Promise<ZombieProbeMap> => page.evaluate(readProbeInBrowser);

    // 1. Four living variants at seq=1 → b / cBare / cHelmet / a, each with 6 visible parts, exact textures and depths.
    await expect
        .poll(
            async () => {
                const p = await probe();
                return (
                    p['zombie-1'].exists &&
                    p['zombie-4'].exists &&
                    p['zombie-1'].torso.texture === 'zombie-b-torso' &&
                    p['zombie-2'].torso.texture === 'zombie-c-torso' &&
                    p['zombie-3'].head.texture === 'zombie-c-head-h' &&
                    p['zombie-4'].torso.texture === 'zombie-torso' &&
                    PROBE_IDS.every((id) => p[id].visibleCount === 6)
                );
            },
            { timeout: 10_000, message: 'Появились 4 зомби вариантов b/cBare/cHelmet/a по 6 видимых частей' }
        )
        .toBe(true);

    const initial = await probe();
    const expectedAlive: Record<string, { armU: string; armL: string; torso: string; head: string }> = {
        'zombie-1': { armU: 'zombie-b-arm-u', armL: 'zombie-b-arm-l', torso: 'zombie-b-torso', head: 'zombie-b-head' },
        'zombie-2': {
            armU: 'zombie-c-arm-u',
            armL: 'zombie-c-arm-l',
            torso: 'zombie-c-torso',
            head: 'zombie-c-head-a'
        },
        'zombie-3': {
            armU: 'zombie-c-arm-u',
            armL: 'zombie-c-arm-l',
            torso: 'zombie-c-torso',
            head: 'zombie-c-head-h'
        },
        'zombie-4': { armU: 'zombie-arm-u', armL: 'zombie-arm-l', torso: 'zombie-torso', head: 'zombie-head' }
    };
    for (const id of PROBE_IDS) {
        const p = initial[id];
        const exp = expectedAlive[id];
        expect(p.visibleCount, `${id}: 6 видимых частей у живого`).toBe(6);
        expect(p.inRemoteSprites, `${id}: не создаёт human sprite в remoteSprites`).toBe(false);
        expect(p.armU.texture).toBe(exp.armU);
        expect(p.armL.texture).toBe(exp.armL);
        expect(p.torso.texture).toBe(exp.torso);
        expect(p.head.texture).toBe(exp.head);
        expect(p.legL.texture).toBe('zombie-leg');
        expect(p.legR.texture).toBe('zombie-leg');
        expect(p.legL.originX).toBe(0.125);
        expect(p.legL.originY).toBe(0.5);
        expect(p.armU.depth).toBe(DEPTHS.zombieArms);
        expect(p.armL.depth).toBe(DEPTHS.zombieArms);
        expect(p.torso.depth).toBe(DEPTHS.heroAndProjectile);
        expect(p.head.depth).toBe(DEPTHS.zombieHead);
        expect(p.legL.depth).toBe(DEPTHS.heroLegs);
        expect(p.legR.depth).toBe(DEPTHS.heroLegs);
        expect(p.corpse.visible, `${id}: труп скрыт у живого`).toBe(false);
        expect(p.helmet.visible, `${id}: отдельная каска скрыта у живого (у cHelmet каска в head-h)`).toBe(false);
        expect(p.helmetVisibleCount).toBe(0);
    }

    // 2. Walking at 315 px/s: stepping and stationary stance measured at foot pixel leg.position + 66*scaleX*(cos,sin).
    ctl.speed = 315;
    await waitBrowserMs(page, 300); // move past initial phase setup/smoothing
    for (const id of ['zombie-1', 'zombie-3'] as const) {
        const frames = await page.evaluate(sampleLegsFramesInBrowser, { id, durationMs: 1800 });
        expect(frames.length, `${id}: собрано достаточно кадров ходьбы`).toBeGreaterThan(40);
        const lStats = maxStepInLongestHold(frames, 'L');
        const rStats = maxStepInLongestHold(frames, 'R');
        for (const [side, st] of [
            ['L', lStats],
            ['R', rStats]
        ] as const) {
            expect(
                st.swaps,
                `${id} нога ${side}: нога переступает (несколько стоек), а не стоит/скользит`
            ).toBeGreaterThanOrEqual(3);
            expect(st.holds, `${id} нога ${side}: есть интервалы опоры`).toBeGreaterThanOrEqual(6);
            expect(st.intervals, `${id} нога ${side}: опора держится ≥3 интервалов подряд`).toBeGreaterThanOrEqual(3);
        }
        // Strict non-slip of actual pixel (82,20) across pairs of consecutive frames with a held anchor.
        for (const side of ['L', 'R'] as const) {
            let anchorPairs = 0;
            let maxAnchorSlip = 0;
            for (let k = 1; k < frames.length; k++) {
                const a = frames[k - 1];
                const b = frames[k];
                const held = side === 'L' ? a.anchL && b.anchL : a.anchR && b.anchR;
                if (!held) continue;
                anchorPairs++;
                const slip =
                    side === 'L'
                        ? Math.hypot(b.footLX - a.footLX, b.footLY - a.footLY)
                        : Math.hypot(b.footRX - a.footRX, b.footRY - a.footRY);
                maxAnchorSlip = Math.max(maxAnchorSlip, slip);
            }
            expect(anchorPairs, `${id} нога ${side}: непустая выборка удержанного якоря`).toBeGreaterThan(20);
            expect(maxAnchorSlip, `${id} нога ${side}: скольжение пикселя стопы на якоре < 1e-7`).toBeLessThan(1e-7);
        }
        const bodyAdvance = Math.abs(frames.at(-1)!.bodyX - frames[0].bodyX);
        expect(bodyAdvance, `${id}: корпус реально прошёл вперёд на ходе 315`).toBeGreaterThan(300);
        for (const f of frames) {
            expect(f.scaleL).toBeGreaterThanOrEqual(0.6 - 1e-6);
            expect(f.scaleL).toBeLessThanOrEqual(1.6 + 1e-6);
            expect(f.scaleR).toBeGreaterThanOrEqual(0.6 - 1e-6);
            expect(f.scaleR).toBeLessThanOrEqual(1.6 + 1e-6);
        }
    }

    // 3. Stop: both foot points stay still (after the interpolator reaches zero speed).
    ctl.speed = 0;
    await waitBrowserMs(page, 450); // INTERP_DELAY_MS = 100 ms plus broadcast margin
    const stopFrames = await page.evaluate(sampleLegsFramesInBrowser, { id: 'zombie-1', durationMs: 650 });
    const settledWindow = stopFrames.filter((f) => f.t >= stopFrames.at(-1)!.t - 400);
    expect(settledWindow.length).toBeGreaterThan(10);
    const firstSettled = settledWindow[0];
    for (const f of settledWindow) {
        expect(Math.hypot(f.footLX - firstSettled.footLX, f.footLY - firstSettled.footLY)).toBeLessThan(0.05);
        expect(Math.hypot(f.footRX - firstSettled.footRX, f.footRY - firstSettled.footRY)).toBeLessThan(0.05);
    }

    // 4. Death of zombie-3 (cHelmet): 6 parts hidden, corpse and one helmet visible — flight, then ≥ 1 s at rest.
    ctl.emitImpactBeforeZ3Death = true;
    ctl.z3Dead = true;

    await expect
        .poll(
            async () => {
                const p = (await probe())['zombie-3'];
                return (
                    p.exists &&
                    p.corpse.visible &&
                    p.helmet.visible &&
                    p.helmet.depth === DEPTHS.fxDebris &&
                    p.visibleCount === 2
                );
            },
            {
                timeout: 4000,
                intervals: [15, 25, 40],
                message: 'Замечена фаза полёта каски (глубина fxDebris, труп и каска видны)'
            }
        )
        .toBe(true);

    const inFlight = (await probe())['zombie-3'];
    expect(inFlight.helmetVisibleCount, 'видна ровно одна каска у погибшего cHelmet').toBe(1);
    for (const part of [inFlight.armU, inFlight.armL, inFlight.torso, inFlight.head, inFlight.legL, inFlight.legR]) {
        expect(part.visible).toBe(false);
    }
    expect(inFlight.corpse.texture).toBeTruthy();
    expect(inFlight.corpse.texture?.startsWith('zombie-c-corpse-')).toBe(true);

    await expect
        .poll(
            async () => {
                const p = (await probe())['zombie-3'];
                return p.helmet.visible && p.helmet.depth === DEPTHS.zombieHelmet;
            },
            { timeout: 4000, message: 'Каска долетела и перешла на наземную глубину DEPTHS.zombieHelmet' }
        )
        .toBe(true);

    const settledSamples = await page.evaluate(measureSettledHelmetInBrowser, { durationMs: 1150 });
    expect(settledSamples.length).toBeGreaterThan(20);
    const lastSettled = settledSamples.at(-1)!;
    expect(lastSettled.t - settledSamples[0].t).toBeGreaterThanOrEqual(1000);
    for (const s of settledSamples) {
        expect(s.visible).toBe(true);
        expect(s.depth).toBe(DEPTHS.zombieHelmet);
        expect(Math.hypot(s.x - lastSettled.x, s.y - lastSettled.y)).toBeLessThan(0.05);
        expect(Math.abs(s.rot - lastSettled.rot)).toBeLessThan(1e-4);
    }
    const landedProbe = (await probe())['zombie-3'];
    expect(landedProbe.helmet.scaleX).toBe(0.5);
    expect(landedProbe.helmet.scaleY).toBe(0.5);
    expect(landedProbe.corpse.visible).toBe(true);
    expect(landedProbe.visibleCount).toBe(2);

    // The landing point is on open ground outside real cover and the perimeter, at most 210 px from the corpse.
    const sceneColliders = await page.evaluate((): ColliderShape[] => {
        const game = window.__GAME__;
        if (!game) throw new Error('Нет window.__GAME__');
        const gs = game.scene.getScene('GameScene') as unknown as {
            colliders: Array<{
                id: string;
                kind: 'box' | 'circle';
                x: number;
                y: number;
                halfW: number;
                halfH: number;
                angle: number;
                r: number;
            }>;
        };
        return gs.colliders.map((c) => ({
            id: c.id,
            kind: c.kind,
            x: c.x,
            y: c.y,
            halfW: c.halfW,
            halfH: c.halfH,
            angle: c.angle,
            r: c.r
        }));
    });
    const corpsePos = { x: landedProbe.corpse.x, y: landedProbe.corpse.y };
    const allCheckShapes = [...sceneColliders, ...borderWallShapes()];
    const hatCircle = makeCircleShape('hat', landedProbe.helmet.x, landedProbe.helmet.y, 27 - 1e-5);
    for (const s of allCheckShapes) {
        expect(collidersOverlap(hatCircle, s), `каска вне коллайдера ${s.id}`).toBe(false);
    }
    expect(Math.hypot(landedProbe.helmet.x - corpsePos.x, landedProbe.helmet.y - corpsePos.y)).toBeLessThanOrEqual(
        210.5
    );

    // 5. Death of cBare (zombie-2): the corpse is visible, with NO separate helmet (1 visible part, helmet hidden).
    ctl.z2Dead = true;
    await expect
        .poll(
            async () => {
                const p = (await probe())['zombie-2'];
                return (
                    p.corpse.visible &&
                    !p.helmet.visible &&
                    p.visibleCount === 1 &&
                    p.helmet.depth === DEPTHS.zombieHelmet
                );
            },
            { timeout: 5000, message: 'У мёртвого cBare виден только труп, каска скрыта' }
        )
        .toBe(true);
    expect((await probe())['zombie-3'].helmet.visible, 'каска zombie-3 лежит рядом без изменений').toBe(true);

    // 6. Respawn zombie-3 with teleportSeq = 2: both corpse and helmet are hidden, living parts visible again.
    ctl.z3Seq = 2;
    ctl.z3Dead = false;
    await expect
        .poll(
            async () => {
                const p = (await probe())['zombie-3'];
                return p.exists && !p.corpse.visible && !p.helmet.visible && p.visibleCount === 6;
            },
            { timeout: 5000, message: 'Респавн seq=2 скрыл и труп, и каску и вернул 6 живых частей' }
        )
        .toBe(true);
    // zombie-3 at seq=2: mod(3−1+2, 4) = 0 → variant a (no helmet on its next death in this seq either).
    expect((await probe())['zombie-3'].torso.texture).toBe('zombie-torso');

    // 7. Removing zombie-3 via removedPlayers removes ZombieView from the map and all 8 Images from DisplayList.
    expect(await page.evaluate(saveZombie3RefsInBrowser)).toBe(8);
    ctl.activeZ3 = false;
    await expect
        .poll(async () => (await page.evaluate(checkZombie3RemovalInBrowser)).viewExists, {
            timeout: 5000,
            message: 'ZombieView удалённого зомби исчезает из zombieViews'
        })
        .toBe(false);
    const removal = await page.evaluate(checkZombie3RemovalInBrowser);
    expect(removal.viewExists).toBe(false);
    expect(removal.total).toBe(8);
    expect(removal.removedFromDisplay, 'все 8 Image уничтожены и убраны из DisplayList').toBe(8);

    expectNoErrors(errors);
});
