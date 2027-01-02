import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { test } from 'node:test';

import { WebSocket } from 'ws';

import { MAP_DATA } from '../../shared/mapData.ts';
import type { ObjectState, PlayerState, SelfState } from '../../shared/protocol.ts';
import { WEAPON_IDS } from '../../shared/weapons.ts';

import {
    BOTS_COUNT,
    BOT_VIEW_RADIUS,
    LOAD_WINDOW_SEC,
    WARMUP_SEC,
    evaluateLoadMetrics,
    median,
    parseProcCpuSeconds,
    parseVmRssKb,
    percentile
} from './thresholds.ts';
import type { LoadMetrics } from './thresholds.ts';

const CLK_TCK = Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim());
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

type ServerProc = {
    child: ChildProcessWithoutNullStreams;
    port: number;
    metrics: Array<{
        atMs: number;
        tick: number;
        shotsFired: number;
        eventLoopP95Ms: number;
        simulateP95Ms: number;
        broadcastP95Ms: number;
        backpressureSkips: number;
        buildLoopMs?: number;
        sendLoopMs?: number;
    }>;
    stop: () => Promise<void>;
};

type Frame = { wallMs: number; tick: number; bytes: number };

type Bot = {
    index: number;
    ws: WebSocket;
    id: string;
    welcomed: boolean;
    seqCounter: number;
    nextSendAt: number;
    welcomedAtMs: number;
    connectStartedMs: number;
    gotBaseline: boolean;
    self: SelfState | null;
    players: PlayerState[];
    objects: ObjectState[];
    playersById: Map<string, PlayerState>;
    objectsById: Map<string, ObjectState>;
    frames: Frame[];
    bytesInWindow: number;
    shotEventsSeen: number;
    damagedEventsSeen: number;
    centralSamples: number;
    centralOthersSum: number;
    centralObjectsSum: number;
    centralPlayerEntries: number;
    centralPeakOthers: number;
    outOfRadiusViolations: number;
    unexpectedCloses: number;
    orbitAngle: number;
    orbitRadius: number;
    nextDirAt: number;
    moveX: number;
    moveY: number;
    nextDashAt: number;
    nextSwitchAt: number;
    pendingWeapon: string | null;
    deadSinceMs: number | null;
    arRequested: boolean;
    windowPeakOthers: number;
    baselineFramesInWindow: number;
};

async function startServerProcess(): Promise<ServerProc> {
    const child = spawn(process.execPath, ['server/main.ts'], {
        cwd: process.cwd(),
        env: {
            ...process.env,
            HOST: '127.0.0.1',
            PORT: '0',
            GAME_SERVER_METRICS_LOG: '1',
            ALLOWED_ORIGINS: '',
            GUNGAME_BOSSES: '0'
        },
        stdio: ['pipe', 'pipe', 'pipe']
    });
    child.stderr.resume();
    const metrics: ServerProc['metrics'] = [];
    const port = await new Promise<number>((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error('Timed out waiting for listening line from server/main.ts')),
            10_000
        );
        let buffer = '';
        child.stdout.on('data', (chunk: Buffer) => {
            buffer += chunk.toString('utf8');
            let nl = buffer.indexOf('\n');
            while (nl >= 0) {
                const line = buffer.slice(0, nl).trim();
                buffer = buffer.slice(nl + 1);
                nl = buffer.indexOf('\n');
                if (!line) continue;
                try {
                    const parsed = JSON.parse(line) as {
                        event?: string;
                        port?: number;
                        tick?: number;
                        shotsFired?: number;
                        eventLoopP95Ms?: number;
                        simulateP95Ms?: number;
                        broadcastP95Ms?: number;
                        backpressureSkips?: number;
                        buildLoopMs?: number;
                        sendLoopMs?: number;
                    };
                    if (parsed.event === 'listening' && typeof parsed.port === 'number') {
                        clearTimeout(timer);
                        resolve(parsed.port);
                    } else if (parsed.event === 'metrics' && typeof parsed.eventLoopP95Ms === 'number') {
                        metrics.push({
                            atMs: performance.now(),
                            tick: parsed.tick ?? 0,
                            shotsFired: parsed.shotsFired ?? 0,
                            eventLoopP95Ms: parsed.eventLoopP95Ms,
                            simulateP95Ms: parsed.simulateP95Ms ?? 0,
                            broadcastP95Ms: parsed.broadcastP95Ms ?? 0,
                            backpressureSkips: parsed.backpressureSkips ?? 0,
                            buildLoopMs: parsed.buildLoopMs ?? 0,
                            sendLoopMs: parsed.sendLoopMs ?? 0
                        });
                    }
                } catch {
                    // Ignore output lines that are not JSON.
                }
            }
        });
        child.once('exit', (code) => {
            clearTimeout(timer);
            reject(new Error(`Server exited before listening (code ${code})`));
        });
    });
    return {
        child,
        port,
        metrics,
        stop: () =>
            new Promise<void>((resolve) => {
                if (child.exitCode !== null || child.signalCode !== null) {
                    resolve();
                    return;
                }
                const killTimer = setTimeout(() => {
                    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
                    resolve();
                }, 3000);
                child.once('exit', () => {
                    clearTimeout(killTimer);
                    resolve();
                });
                child.kill('SIGTERM');
            })
    };
}

function readProcCpuSeconds(pid: number): number {
    return parseProcCpuSeconds(readFileSync(`/proc/${pid}/stat`, 'utf8'), CLK_TCK);
}

function readRssMb(pid: number): number {
    return parseVmRssKb(readFileSync(`/proc/${pid}/status`, 'utf8')) / 1024;
}

test(
    '100 real WS bots combat: server and snapshot load budgets hold in a 30s window after 3s warmup',
    { timeout: 60_000 },
    async () => {
        const server = await startServerProcess();
        const half = MAP_DATA.worldSize / 2;
        const bots: Bot[] = [];
        let measureOpen = false;
        let driverTimer: ReturnType<typeof setInterval> | null = null;
        let rssTimer: ReturnType<typeof setInterval> | null = null;
        const rssSamples: Array<{ t: number; rss: number }> = [];

        try {
            const url = `ws://127.0.0.1:${server.port}/ws`;
            const startAll = performance.now();
            await Promise.all(
                Array.from({ length: BOTS_COUNT }, (_, index) => {
                    return new Promise<void>((resolve, reject) => {
                        const bot: Bot = {
                            index,
                            nextSendAt: performance.now() + (index * 33) / BOTS_COUNT,
                            ws: new WebSocket(url, { perMessageDeflate: true }),
                            id: '',
                            welcomed: false,
                            seqCounter: 0,
                            welcomedAtMs: 0,
                            connectStartedMs: performance.now(),
                            gotBaseline: false,
                            self: null,
                            players: [],
                            objects: [],
                            playersById: new Map(),
                            objectsById: new Map(),
                            frames: [],
                            bytesInWindow: 0,
                            shotEventsSeen: 0,
                            damagedEventsSeen: 0,
                            centralSamples: 0,
                            centralOthersSum: 0,
                            centralObjectsSum: 0,
                            centralPlayerEntries: 0,
                            centralPeakOthers: 0,
                            outOfRadiusViolations: 0,
                            unexpectedCloses: 0,
                            orbitAngle: (index / BOTS_COUNT) * Math.PI * 2,
                            orbitRadius: index % 2 === 0 ? 250 + ((index * 53) % 950) : 1500 + (index % 10) * 110,
                            nextDirAt: 0,
                            moveX: 1,
                            moveY: 0,
                            nextDashAt: startAll + 500 + (index % 20) * 100,
                            nextSwitchAt: startAll + 5000 + (index % 5) * 200,
                            pendingWeapon: null,
                            deadSinceMs: null,
                            arRequested: false,
                            windowPeakOthers: 0,
                            baselineFramesInWindow: 0
                        };
                        bot.ws.on('open', () => {
                            bot.ws.send(JSON.stringify({ v: 3, type: 'hello' }));
                        });
                        bot.ws.on('message', (data: Buffer, isBinary: boolean) => {
                            if (isBinary) return;
                            const nowMs = performance.now();
                            const msg = JSON.parse(data.toString('utf8')) as {
                                type: string;
                                id?: string;
                                baseline?: boolean;
                                tick?: number;
                                self?: SelfState;
                                players?: PlayerState[];
                                objects?: ObjectState[];
                                removedPlayers?: string[];
                                removedObjects?: string[];
                                events?: Array<{ type: string }>;
                            };
                            if (msg.type === 'welcome' && msg.id) {
                                if (!bot.welcomed) bot.welcomedAtMs = nowMs;
                                bot.welcomed = true;
                                bot.id = msg.id;
                                return;
                            }
                            if (msg.type !== 'snapshot' || !msg.self || !msg.tick) return;
                            bot.self = msg.self;
                            if (msg.baseline) {
                                bot.playersById.clear();
                                bot.objectsById.clear();
                                bot.gotBaseline = true;
                            }
                            for (const id of msg.removedPlayers ?? []) bot.playersById.delete(id);
                            for (const id of msg.removedObjects ?? []) bot.objectsById.delete(id);
                            for (const p of msg.players ?? []) if (p.id !== bot.id) bot.playersById.set(p.id, p);
                            for (const o of msg.objects ?? []) bot.objectsById.set(o.id, o);
                            bot.players = [...bot.playersById.values()];
                            bot.objects = [...bot.objectsById.values()];
                            if (!measureOpen) return;
                            bot.windowPeakOthers = Math.max(bot.windowPeakOthers, bot.players.length);
                            if (msg.baseline) bot.baselineFramesInWindow += 1;

                            bot.frames.push({ wallMs: nowMs, tick: msg.tick, bytes: data.length });
                            bot.bytesInWindow += data.length;
                            for (const ev of msg.events ?? []) {
                                if (ev.type === 'playerShot') bot.shotEventsSeen += 1;
                                else if (ev.type === 'playerDamaged') bot.damagedEventsSeen += 1;
                            }
                            const selfPos = bot.self;
                            const distToCenter = Math.hypot(selfPos.x - half, selfPos.y - half);
                            const inCentral = distToCenter <= 1200;
                            if (inCentral) {
                                bot.centralSamples += 1;
                                bot.centralOthersSum += bot.players.length;
                                bot.centralObjectsSum += bot.objects.length;
                                bot.centralPlayerEntries += bot.players.length;
                                bot.centralPeakOthers = Math.max(bot.centralPeakOthers, bot.players.length);
                            }
                            for (const p of bot.players) {
                                if (Math.hypot(p.x - selfPos.x, p.y - selfPos.y) > BOT_VIEW_RADIUS + 100)
                                    bot.outOfRadiusViolations += 1;
                            }
                        });
                        bot.ws.on('close', () => {
                            if (measureOpen) bot.unexpectedCloses += 1;
                        });
                        bot.ws.on('error', () => {});
                        bots.push(bot);
                        const timer = setTimeout(() => reject(new Error(`Bot ${index} did not welcome`)), 12_000);
                        const check = setInterval(() => {
                            if (bot.welcomed && bot.gotBaseline) {
                                clearTimeout(timer);
                                clearInterval(check);
                                resolve();
                            }
                        }, 20);
                    });
                })
            );

            const welcomeAvgMs = bots.reduce((sum, b) => sum + (b.welcomedAtMs - b.connectStartedMs), 0) / bots.length;
            assert.equal(bots.filter((b) => b.welcomed).length, BOTS_COUNT);
            for (const b of bots) {
                assert.ok(
                    !b.ws.extensions.includes('permessage-deflate'),
                    'Server must not negotiate permessage-deflate'
                );
            }

            // Bots move throughout warmup and combat; half aim at the central ring <= 1200 px.
            const sendBotInput = (bot: Bot, now: number): void => {
                if (bot.ws.readyState !== WebSocket.OPEN) return;
                if (now < bot.nextSendAt) return;
                bot.nextSendAt = now + 33;
                if (bot.self?.isDead) {
                    if (bot.deadSinceMs === null) bot.deadSinceMs = now;
                    else if (now - bot.deadSinceMs >= 2500) {
                        bot.ws.send(JSON.stringify({ v: 3, type: 'respawn' }));
                        bot.deadSinceMs = null;
                    }
                    return;
                }
                if (!bot.self) return;
                const self = bot.self;
                bot.deadSinceMs = null;
                if (now >= bot.nextDirAt) {
                    bot.orbitAngle += 0.35 + (((bot.index * 97 + Math.floor(now)) % 100) / 100) * 0.55;
                    const tx = half + Math.cos(bot.orbitAngle) * bot.orbitRadius;
                    const ty = half + Math.sin(bot.orbitAngle) * bot.orbitRadius;
                    const dx = tx - self.x;
                    const dy = ty - self.y;
                    const d = Math.hypot(dx, dy) || 1;
                    bot.moveX = dx / d;
                    bot.moveY = dy / d;
                    bot.nextDirAt = now + 300 + ((bot.index * 73 + Math.floor(now)) % 400);
                }
                let aimAngle = Math.atan2(bot.moveY, bot.moveX);
                let nearestSq = Infinity;
                for (const p of bot.players) {
                    const d2 = (p.x - self.x) ** 2 + (p.y - self.y) ** 2;
                    if (d2 < nearestSq) {
                        nearestSq = d2;
                        aimAngle = Math.atan2(p.y - self.y, p.x - self.x);
                    }
                }
                if (!bot.arRequested && bot.index % 5 !== 0 && bot.pendingWeapon === null) {
                    bot.arRequested = true;
                    const initial = bot.index % 5 === 1 ? 'rifle' : 'assaultRifle';
                    bot.pendingWeapon = initial;
                    bot.ws.send(JSON.stringify({ v: 3, type: 'switchWeapon', weaponId: initial }));
                }
                if (bot.index % 5 === 0 && now >= bot.nextSwitchAt && bot.pendingWeapon === null) {
                    const curIdx = WEAPON_IDS.indexOf(self.weaponId);
                    const nextWeapon = WEAPON_IDS[(curIdx + 1) % WEAPON_IDS.length];
                    bot.pendingWeapon = nextWeapon;
                    bot.nextSwitchAt = now + 5000;
                    bot.ws.send(JSON.stringify({ v: 3, type: 'switchWeapon', weaponId: nextWeapon }));
                }
                const dash = now >= bot.nextDashAt;
                if (dash) bot.nextDashAt = now + 1800 + (bot.index % 7) * 150;
                const firingBurst = (now + bot.index * 41) % 1900 < 700;
                bot.seqCounter += 1;
                bot.ws.send(
                    JSON.stringify({
                        v: 3,
                        type: 'input',
                        seq: bot.seqCounter,
                        moveX: bot.moveX,
                        moveY: bot.moveY,
                        aimAngle,
                        running: self.stamina > 35,
                        trigger: firingBurst && bot.players.length > 0,
                        dash,
                        viewRadius: BOT_VIEW_RADIUS
                    })
                );
            };

            const driverStartMs = performance.now();
            const botNextSend = new Float64Array(bots.length);
            for (let i = 0; i < bots.length; i++) botNextSend[i] = driverStartMs + (i * 33.333) / bots.length;
            driverTimer = setInterval(() => {
                const now = performance.now();
                for (let i = 0; i < bots.length; i++) {
                    if (now < botNextSend[i]) continue;
                    botNextSend[i] += 33.333;
                    if (botNextSend[i] < now - 20) botNextSend[i] = now + 33.333;
                    sendBotInput(bots[i], now);
                }
            }, 2);

            await sleep(WARMUP_SEC * 1000);
            // Balance the baseline counters immediately before the measurement window.
            const cpuStart = readProcCpuSeconds(server.child.pid ?? 0);
            const windowStart = performance.now();
            measureOpen = true;
            rssTimer = setInterval(() => {
                try {
                    rssSamples.push({ t: performance.now() - windowStart, rss: readRssMb(server.child.pid ?? 0) });
                } catch {
                    // The server may have exited; the peak assertions will reflect that.
                }
            }, 500);
            await sleep(LOAD_WINDOW_SEC * 1000);
            const windowEnd = performance.now();
            measureOpen = false;
            if (driverTimer) clearInterval(driverTimer);
            if (rssTimer) clearInterval(rssTimer);
            const cpuEnd = readProcCpuSeconds(server.child.pid ?? 0);
            const windowSec = (windowEnd - windowStart) / 1000;

            const tickRates: number[] = [];
            const snapshotRates: number[] = [];
            const inboundRates: number[] = [];
            const allIntervals: number[] = [];
            let minWindow1sTickHz = Infinity;
            let shotsSum = 0;
            let damagedSum = 0;
            let centralSamplesTotal = 0;
            let centralOthersTotal = 0;
            let centralObjectsTotal = 0;
            let centralEntriesTotal = 0;
            const centralPeaks = bots
                .filter((b) => b.index % 2 === 0)
                .slice(0, 20)
                .map((b) => b.windowPeakOthers);
            let outOfRadiusViolations = 0;
            let unexpectedCloses = 0;

            for (const b of bots) {
                assert.ok(b.frames.length >= 2, `Bot ${b.index} must receive snapshots in combat window`);
                const first = b.frames[0];
                const last = b.frames[b.frames.length - 1];
                tickRates.push(((last.tick - first.tick) / (last.wallMs - first.wallMs)) * 1000);
                snapshotRates.push(b.frames.length / windowSec);
                inboundRates.push(b.bytesInWindow / 1024 / windowSec);
                shotsSum += b.shotEventsSeen;
                damagedSum += b.damagedEventsSeen;
                centralSamplesTotal += b.centralSamples;
                centralOthersTotal += b.centralOthersSum;
                centralObjectsTotal += b.centralObjectsSum;
                centralEntriesTotal += b.centralPlayerEntries;

                outOfRadiusViolations += b.outOfRadiusViolations;
                unexpectedCloses += b.unexpectedCloses;

                let j = 1;
                for (let i = 0; i < b.frames.length; i++) {
                    while (j <= i || (j < b.frames.length && b.frames[j].wallMs - b.frames[i].wallMs < 1000)) j++;
                    if (j < b.frames.length) {
                        const dtSec = (b.frames[j].wallMs - b.frames[i].wallMs) / 1000;
                        minWindow1sTickHz = Math.min(minWindow1sTickHz, (b.frames[j].tick - b.frames[i].tick) / dtSec);
                    }
                }
                for (let i = 1; i < b.frames.length; i++)
                    allIntervals.push(b.frames[i].wallMs - b.frames[i - 1].wallMs);
            }

            // Fully inside the combat window: the 2-second histogram window excludes warmup.
            const inWindowMetrics = server.metrics.filter((m) => m.atMs - 2000 >= windowStart && m.atMs <= windowEnd);
            console.log(
                `[load-all-windows] ${JSON.stringify(server.metrics.map((m) => ({ rel: Math.round(m.atMs - windowStart), elP95: m.eventLoopP95Ms, bP95: m.broadcastP95Ms, sP95: m.simulateP95Ms })))}`
            );
            const shotsStartMetric = server.metrics.toReversed().find((m) => m.atMs <= windowStart);
            const shotsEndMetric =
                inWindowMetrics[inWindowMetrics.length - 1] ?? server.metrics[server.metrics.length - 1];
            const shotsDelta = shotsEndMetric ? shotsEndMetric.shotsFired - (shotsStartMetric?.shotsFired ?? 0) : 0;
            const around10s = rssSamples.filter((x) => x.t >= 9_500 && x.t <= 10_500).map((x) => x.rss);
            const around30s = rssSamples.filter((x) => x.t >= 29_000).map((x) => x.rss);
            const rssStartMedian = median(around10s.length > 0 ? around10s : [rssSamples[0]?.rss ?? 0]);
            const rssEndMedian = median(
                around30s.length > 0 ? around30s : [rssSamples[rssSamples.length - 1]?.rss ?? 0]
            );

            const measured: LoadMetrics = {
                medianTickHz: median(tickRates),
                minWindow1sTickHz: Number.isFinite(minWindow1sTickHz) ? minWindow1sTickHz : 60,
                medianSnapshotsPerSec: median(snapshotRates),
                intervalP95Ms: percentile(allIntervals, 0.95),
                intervalP99Ms: percentile(allIntervals, 0.99),
                maxWindowEventLoopP95Ms: Math.max(0, ...inWindowMetrics.map((m) => m.eventLoopP95Ms)),
                cpuDeltaSec: cpuEnd - cpuStart,
                cpuPercent: ((cpuEnd - cpuStart) / windowSec) * 100,
                cpuCount: os.cpus().length,
                shotsDelta,
                playerShotEvents: Math.floor(shotsSum / BOTS_COUNT),
                damagedEvents: Math.floor(damagedSum / BOTS_COUNT),
                meanCentralVisibleOthers: centralSamplesTotal > 0 ? centralOthersTotal / centralSamplesTotal : 0,
                minCentralVisibleOthersPeak: Math.min(...centralPeaks),
                centralPlayerEntriesTotal: centralEntriesTotal,
                meanCentralVisibleObjects: centralSamplesTotal > 0 ? centralObjectsTotal / centralSamplesTotal : 0,
                outOfRadiusViolations,
                welcomeAvgMs,
                unexpectedCloses,
                inboundKbPerSecMean: inboundRates.reduce((a, v) => a + v, 0) / inboundRates.length,
                inboundKbPerSecMedian: median(inboundRates),
                inboundKbPerSecMax: Math.max(...inboundRates),
                rssGrowthMb: rssEndMedian - rssStartMedian
            };

            console.log();
            console.log(`[load-metrics] ${JSON.stringify(measured)}`);
            console.log();
            const failures = evaluateLoadMetrics(measured);
            assert.deepEqual(failures, [], `Load budget failures:\n${failures.join('\n')}`);
        } finally {
            measureOpen = false;
            if (driverTimer) clearInterval(driverTimer);
            if (rssTimer) clearInterval(rssTimer);
            for (const b of bots) b.ws.terminate();
            await server.stop();
        }
    }
);
