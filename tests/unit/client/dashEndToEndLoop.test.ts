import assert from 'node:assert/strict';
import test from 'node:test';

import { World, type TimedCircleEffect } from '../../../server/World.ts';
import {
    BROADCAST_HZ,
    DASH_DURATION_MS,
    DASH_STAMINA_COST,
    DEFAULT_VIEW_RADIUS,
    OIL_SLOW_MULTIPLIER,
    STEP_MS,
    STEP_SECONDS,
    WORLD_SIZE
} from '../../../shared/constants.ts';
import { computeDashStaminaGate } from '../../../shared/movement.ts';
import { LocalHeroPredictor } from '../../../shared/predictor.ts';
import { PROTOCOL_VERSION } from '../../../shared/protocol.ts';
import { createMemoryStorage } from '../../../shared/sessionEnv.ts';
import { parseClientCommand } from '../../../shared/validators.ts';
import type { WebSocketLike } from '../../../src/core/NetworkManager.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const netMod = await loadSrcModule<typeof import('../../../src/core/NetworkManager.ts')>('src/core/NetworkManager.ts');
const ctrlMod = await loadSrcModule<typeof import('../../../src/player/LocalHeroController.ts')>(
    'src/player/LocalHeroController.ts'
);

type LoopResult = {
    predDashes: number;
    srvDashes: number;
    maxBackstepPx: number;
    maxPullbackPx: number;
    settledPosErrPx: number;
};

function runClosedLoop(opts: {
    rttMs: number;
    fps: number;
    durationMs: number;
    oilSlow?: boolean;
    script: (
        frame: number,
        tMs: number,
        env: { serverStamina: number; selfStamina: number }
    ) => { dashEdge: boolean; moveX: number; moveY: number; running: boolean; aim: number };
}): LoopResult {
    const world = new World({ seed: 7, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    for (const id of Array.from(world.worldObjects.keys())) world.removeWorldObjectNow(id);
    world.respawning.clear();
    const p = world.addPlayer('p1', { x: 3000, y: 3000 });
    if (opts.oilSlow) {
        const oilPuddle: TimedCircleEffect = { id: 'oil-e2e', x: 3400, y: 3000, radius: 700, expiresAtMs: 1e12 };
        world.puddles.set('oil-e2e', oilPuddle);
    }
    const serverClockOffsetMs = 12_345;
    const oneWayMs = opts.rttMs / 2;
    let nowMs = 0;

    type Ev = { t: number; prio: number; ord: number; run: () => void };
    const heap: Ev[] = [];
    let ord = 0;
    const less = (a: Ev, b: Ev): boolean =>
        a.t < b.t || (a.t === b.t && (a.prio < b.prio || (a.prio === b.prio && a.ord < b.ord)));
    const schedule = (tRaw: number, prio: number, run: () => void): void => {
        const e: Ev = { t: Math.round(tRaw * 1e6) / 1e6, prio, ord: ord++, run };
        heap.push(e);
        let i = heap.length - 1;
        while (i > 0) {
            const par = (i - 1) >> 1;
            if (!less(heap[i]!, heap[par]!)) break;
            [heap[i], heap[par]] = [heap[par]!, heap[i]!];
            i = par;
        }
    };
    const popEv = (): Ev => {
        const top = heap[0]!;
        const last = heap.pop()!;
        if (heap.length > 0) {
            heap[0] = last;
            let i = 0;
            while (true) {
                const l = 2 * i + 1,
                    r = l + 1;
                let s = i;
                if (l < heap.length && less(heap[l]!, heap[s]!)) s = l;
                if (r < heap.length && less(heap[r]!, heap[s]!)) s = r;
                if (s === i) break;
                [heap[i], heap[s]] = [heap[s]!, heap[i]!];
                i = s;
            }
        }
        return top;
    };

    let lastC2sArrive = -1e9;
    let lastS2cArrive = -1e9;

    class LoopSocket implements WebSocketLike {
        readyState = 1;
        onopen: ((ev?: unknown) => void) | null = null;
        onmessage: ((ev: { data: unknown }) => void) | null = null;
        onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
        onerror: ((ev?: unknown) => void) | null = null;
        close(): void {}

        send(data: string): void {
            const cmd = parseClientCommand(JSON.parse(data));
            if (!cmd.ok || cmd.command.type !== 'input') return;
            const c = cmd.command;
            lastC2sArrive = Math.max(lastC2sArrive, nowMs + oneWayMs);
            const arr = lastC2sArrive;
            schedule(arr, 0, () => {
                world.applyInput(p, {
                    seq: c.seq,
                    moveX: c.moveX,
                    moveY: c.moveY,
                    aimAngle: c.aimAngle,
                    running: c.running,
                    trigger: c.trigger,
                    dash: c.dash,
                    ...(c.viewRadius !== undefined ? { viewRadius: c.viewRadius } : {})
                });
            });
        }

        deliverFromServer(msg: unknown): void {
            lastS2cArrive = Math.max(lastS2cArrive, nowMs + oneWayMs);
            const arr = lastS2cArrive;
            schedule(arr, 3, () => {
                this.onmessage?.({ data: JSON.stringify(msg) });
            });
        }
    }

    const socket = new LoopSocket();
    const nm = new netMod.NetworkManager({
        url: 'ws://127.0.0.1/ws',
        wsFactory: () => socket,
        storage: createMemoryStorage(),
        autoConnect: true,
        now: () => nowMs,
        setTimer: () => ({}),
        clearTimer: () => {}
    });
    socket.onopen?.({});
    socket.onmessage?.({
        data: JSON.stringify({ v: PROTOCOL_VERSION, type: 'welcome', id: 'p1', sessionToken: 'tok-loop' })
    });

    const controller = Object.assign(
        Object.create(ctrlMod.LocalHeroController.prototype) as InstanceType<typeof ctrlMod.LocalHeroController>,
        { predictor: new LocalHeroPredictor({ x: p.body.position.x, y: p.body.position.y }, 0) }
    );
    controller.predictor.snapTo(p.body.position.x, p.body.position.y);
    nm.onSnapshot = (msg) => {
        controller.applyServerState(msg.self, nm.getSnapshotServerAgeMs(), msg.ackInputSeq);
    };
    socket.onmessage?.({
        data: JSON.stringify({
            v: PROTOCOL_VERSION,
            type: 'snapshot',
            baseline: true,
            tick: world.tick,
            serverTimeMs: world.lastNowMs,
            self: world.buildSelfState(p, world.lastNowMs),
            players: [],
            objects: [],
            removedPlayers: [],
            removedObjects: [],
            events: [],
            ackInputSeq: p.tickAckInputSeq
        })
    });

    let srvDashes = 0;
    for (let k = 1; k * STEP_MS <= opts.durationMs + 50; k++) {
        const tTick = k * STEP_MS;
        schedule(tTick, 1, () => {
            const prevDashUntil = p.dashUntilMs;
            world.step(STEP_SECONDS, serverClockOffsetMs + tTick);
            if (
                p.dashUntilMs !== prevDashUntil &&
                Math.abs(p.dashUntilMs - (serverClockOffsetMs + tTick + DASH_DURATION_MS)) < 0.05
            ) {
                srvDashes++;
            }
        });
    }
    for (let m = 1; (m * 1000) / BROADCAST_HZ <= opts.durationMs + 50; m++) {
        const tB = (m * 1000) / BROADCAST_HZ;
        schedule(tB, 2, () => {
            socket.deliverFromServer({
                v: PROTOCOL_VERSION,
                type: 'snapshot',
                baseline: true,
                tick: world.tick,
                serverTimeMs: world.lastNowMs,
                self: world.buildSelfState(p, world.lastNowMs),
                players: [],
                objects: [],
                removedPlayers: [],
                removedObjects: [],
                events: [],
                ackInputSeq: p.tickAckInputSeq
            });
        });
    }

    type DashWindow = {
        endFt: number;
        x0: number;
        y0: number;
        dx: number;
        dy: number;
        prevProj: number;
        maxProj: number;
    };
    let activeDash: DashWindow | null = null;
    let predDashes = 0;
    let maxBackstepPx = 0;
    let maxPullbackPx = 0;
    const frameMs = 1000 / opts.fps;
    let inputAccumMs = 0;

    for (let f = 0; f * frameMs <= opts.durationMs; f++) {
        const ft = f * frameMs;
        schedule(ft, 4, () => {
            const self = nm.self;
            const s = opts.script(f, ft, {
                serverStamina: p.stamina,
                selfStamina: self ? self.stamina : 100
            });
            const inputEnabled = nm.isReady() && self !== null && !self.isDead;
            const dashEdge = inputEnabled && s.dashEdge;

            controller.applyPendingReconcile(nm.getSnapshotServerAgeMs());

            const pingMs = nm.getPingMs();
            const oneWayEst = pingMs !== null ? pingMs / 2 : 0;
            const sprinting = inputEnabled && s.running && Math.hypot(s.moveX, s.moveY) > 1e-6;
            const nmDrain = nm as unknown as { canServerDrainStamina?: () => boolean };
            const serverMayDrain =
                typeof nmDrain.canServerDrainStamina === 'function' ? nmDrain.canServerDrainStamina() : sprinting;
            const serverStamina = computeDashStaminaGate({
                serverStamina: self ? self.stamina : 0,
                serverMayDrain,
                stateAgeMs: nm.getSnapshotAgeMs() + oneWayEst,
                transitMs: oneWayEst + STEP_MS
            });
            const serverGateOk =
                self !== null &&
                self.dash === undefined &&
                !controller.predictor.pendingDashSeq &&
                serverStamina >= DASH_STAMINA_COST;

            const preV = controller.predictor.visual();
            const slowMult = opts.oilSlow ? OIL_SLOW_MULTIPLIER : 1;
            const dashStarted = controller.predictor.advance(
                frameMs / 1000,
                inputEnabled ? { x: s.moveX, y: s.moveY } : { x: 0, y: 0 },
                inputEnabled && s.running,
                s.aim,
                [],
                WORLD_SIZE,
                inputEnabled,
                dashEdge,
                slowMult,
                serverGateOk
            );
            const v = controller.predictor.visual();

            if (dashStarted) {
                predDashes++;
                const ddx = v.x - preV.x;
                const ddy = v.y - preV.y;
                const len = Math.hypot(ddx, ddy) || 1;
                activeDash = {
                    endFt: ft + DASH_DURATION_MS + 300,
                    x0: preV.x,
                    y0: preV.y,
                    dx: ddx / len,
                    dy: ddy / len,
                    prevProj: 0,
                    maxProj: 0
                };
            }
            if (activeDash && ft <= activeDash.endFt) {
                const proj = (v.x - activeDash.x0) * activeDash.dx + (v.y - activeDash.y0) * activeDash.dy;
                if (proj < activeDash.maxProj) {
                    maxPullbackPx = Math.max(maxPullbackPx, activeDash.maxProj - proj);
                } else {
                    activeDash.maxProj = proj;
                }
                if (proj < activeDash.prevProj) {
                    maxBackstepPx = Math.max(maxBackstepPx, activeDash.prevProj - proj);
                }
                activeDash.prevProj = proj;
            }

            inputAccumMs += frameMs;
            if (inputAccumMs >= 33 || dashEdge) {
                inputAccumMs = 0;
                const ok = nm.sendInput({
                    moveX: inputEnabled ? s.moveX : 0,
                    moveY: inputEnabled ? s.moveY : 0,
                    aimAngle: s.aim,
                    running: inputEnabled && s.running,
                    trigger: false,
                    dash: dashStarted,
                    viewRadius: DEFAULT_VIEW_RADIUS
                });
                if (dashStarted) {
                    if (ok) controller.predictor.noteDashSent(nm.getLastInputSeq());
                    else controller.predictor.rollbackLocalDashStart();
                }
            }
        });
    }

    // Симуляция обеих сторон останавливается в один момент времени durationMs (сервер не «доигрывает» вперёд без клиента).
    while (heap.length > 0 && heap[0]!.t <= opts.durationMs + 1e-6) {
        const ev = popEv();
        nowMs = ev.t;
        ev.run();
    }

    const visualEnd = controller.predictor.visual();
    const serverEnd = { x: p.body.position.x, y: p.body.position.y };
    nm.destroy();

    return {
        predDashes,
        srvDashes,
        maxBackstepPx,
        maxPullbackPx,
        settledPosErrPx: Math.hypot(visualEnd.x - serverEnd.x, visualEnd.y - serverEnd.y)
    };
}

test('Сквозной цикл World(Matter)+NetworkManager+LocalHeroPredictor+валидаторы: рывок без отката назад на реальной сети с задержкой', () => {
    for (const rttMs of [20, 60, 120, 200]) {
        for (const fps of [30, 60, 144]) {
            const r = runClosedLoop({
                rttMs,
                fps,
                durationMs: 1800,
                script: (f) => ({
                    dashEdge: f === 6,
                    moveX: 0,
                    moveY: 0,
                    running: false,
                    aim: 0
                })
            });
            const forwardStepPx = 3000 / fps;
            assert.equal(r.predDashes, 1, `RTT=${rttMs} FPS=${fps}: клиент предсказал 1 дэш`);
            assert.equal(r.srvDashes, 1, `RTT=${rttMs} FPS=${fps}: сервер выполнил тот же 1 дэш`);
            assert.ok(
                r.maxBackstepPx < Math.min(25, forwardStepPx * 0.6),
                `RTT=${rttMs} FPS=${fps}: макс. однокадровый шаг назад в рывке < ${Math.min(25, forwardStepPx * 0.6).toFixed(1)} px (шаг вперёд ~${forwardStepPx.toFixed(0)} px), фактически ${r.maxBackstepPx.toFixed(1)} px`
            );
            assert.ok(
                r.maxPullbackPx < 120,
                `RTT=${rttMs} FPS=${fps}: суммарный откат от пика < 120 px, фактически ${r.maxPullbackPx.toFixed(1)} px`
            );
            assert.ok(
                r.settledPosErrPx < 15,
                `RTT=${rttMs} FPS=${fps}: после рывка позиция сошлась с сервером (<15 px), ошибка ${r.settledPosErrPx.toFixed(1)} px`
            );
        }
    }
});

test('Сквозной цикл на масле и повторные рывки после кулдауна: дэш 3000 px/s и сходимость к серверу без телепорта назад', () => {
    const oil = runClosedLoop({
        rttMs: 60,
        fps: 60,
        durationMs: 1600,
        oilSlow: true,
        script: (f) => ({ dashEdge: f === 6, moveX: 1, moveY: 0, running: false, aim: 0 })
    });
    assert.equal(oil.predDashes, 1);
    assert.equal(oil.srvDashes, 1);
    assert.ok(oil.maxBackstepPx < 20, `на масле нет шага назад (>20px), max=${oil.maxBackstepPx.toFixed(1)}`);
    assert.ok(oil.settledPosErrPx < 15, `на масле позиция сошлась с сервером, err=${oil.settledPosErrPx.toFixed(1)}`);

    for (const rttMs of [60, 120]) {
        const multi = runClosedLoop({
            rttMs,
            fps: 60,
            durationMs: 3600,
            script: (_f, t) => ({
                dashEdge: (t >= 200 && t < 220) || (t >= 1500 && t < 1520) || (t >= 2800 && t < 2820),
                moveX: 0.6,
                moveY: 0.2,
                running: t < 1500,
                aim: 0.3
            })
        });
        assert.ok(multi.predDashes >= 2, `RTT=${rttMs}: клиент выполнил минимум 2 рывка (${multi.predDashes})`);
        assert.equal(multi.predDashes, multi.srvDashes, `RTT=${rttMs}: число рывков клиента и сервера совпадает`);
        assert.ok(multi.maxBackstepPx < 25, `RTT=${rttMs}: нет шага назад >25 px (${multi.maxBackstepPx.toFixed(1)})`);
        assert.ok(
            multi.settledPosErrPx < 20,
            `RTT=${rttMs}: позиция сошлась с сервером (${multi.settledPosErrPx.toFixed(1)})`
        );
    }
});

test('Сквозной цикл при RTT 200 мс: отпускание Shift + Space в одном кадре у порога стамины не даёт серверному отклонению рывка', () => {
    let phase: 0 | 1 | 2 = 0; // 0 — разгон бегом до ~31, 1 — отпустили Shift+Space в одном кадре, 2 — повторные попытки после окна остановки
    let releaseTMs = -1;
    const r = runClosedLoop({
        rttMs: 200,
        fps: 60,
        durationMs: 4500,
        script: (_f, t, env) => {
            if (phase === 0) {
                if (env.serverStamina <= 31.2) {
                    phase = 1;
                    releaseTMs = t;
                    // В этом кадре Shift ОТПУЩЕН и Space НАЖАТ одновременно:
                    return { dashEdge: true, moveX: 1, moveY: 0, running: false, aim: 0 };
                }
                return { dashEdge: false, moveX: 1, moveY: 0, running: true, aim: 0 };
            }
            // Повторные нажатия в окне после окна остановки (кулдаун предиктора сам отсекает повторные старты):
            const retryDash = phase >= 1 && t - releaseTMs >= 260 && t - releaseTMs < 520;
            if (retryDash) phase = 2;
            return { dashEdge: retryDash, moveX: retryDash ? 1 : 0, moveY: 0, running: false, aim: 0 };
        }
    });
    assert.ok(r.srvDashes >= 1, 'рывок после подтверждённого отпускания Shift сервер выполняет');
    assert.equal(
        r.predDashes,
        r.srvDashes,
        `ни один предсказанный рывок не должен быть отклонён сервером (pred=${r.predDashes}, srv=${r.srvDashes})`
    );
    assert.ok(
        r.maxBackstepPx < 30,
        `нет резкого шага назад после отклонения/рывка (max=${r.maxBackstepPx.toFixed(1)})`
    );
});
