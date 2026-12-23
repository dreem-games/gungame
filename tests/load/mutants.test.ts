import assert from 'node:assert/strict';
import { readFileSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { connect as tcpConnect } from 'node:net';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import Matter from 'matter-js';
import { WebSocket } from 'ws';

import type { RecipientDelta as RecipientDeltaType } from '../../server/delta.ts';
import { GameServer } from '../../server/GameServer.ts';
import { World } from '../../server/World.ts';
import type { ServerPlayer } from '../../server/World.ts';
import { STEP_MS, STEP_SECONDS } from '../../shared/constants.ts';

import { evaluateLoadMetrics } from './thresholds.ts';
import type { LoadMetrics } from './thresholds.ts';

const SERVER_DIR = new URL('../../server/', import.meta.url).pathname;
const tempFiles: string[] = [];
let seq = 0;

after(() => {
    for (const file of tempFiles) {
        if (existsOnDisk(file)) unlinkSync(file);
    }
    for (const name of readdirSync(SERVER_DIR)) {
        if (name.startsWith('.tmp-mutant-')) unlinkSync(join(SERVER_DIR, name));
    }
});

function existsOnDisk(path: string): boolean {
    try {
        readFileSync(path);
        return true;
    } catch {
        return false;
    }
}

function mutateFile(relName: string, mutate: (source: string) => string): string {
    const filePath = join(SERVER_DIR, relName);
    const source = readFileSync(filePath, 'utf8');
    const mutated = mutate(source);
    assert.notEqual(mutated, source, `Mutant transform must change ${relName}`);
    seq += 1;
    const tmpPath = join(SERVER_DIR, `.tmp-mutant-${process.pid}-${seq}-${relName}`);
    writeFileSync(tmpPath, mutated);
    tempFiles.push(tmpPath);
    return tmpPath;
}

function replaceOnce(source: string, needle: string, replacement: string): string {
    const count = source.split(needle).length - 1;
    assert.equal(count, 1, `Expected 1 occurrence of needle, found ${count}: ${needle.slice(0, 80)}`);
    return source.replace(needle, replacement);
}

function replaceAllCount(source: string, needle: string, replacement: string, count: number): string {
    const found = source.split(needle).length - 1;
    assert.equal(found, count, `Expected ${count} occurrences of needle, found ${found}: ${needle.slice(0, 80)}`);
    return source.split(needle).join(replacement);
}

async function importWorldFrom(filePath: string): Promise<World> {
    const mod = (await import(pathToFileURL(filePath).href)) as unknown as {
        World: new (opts?: { seed?: number; mapSeed?: number }) => World;
    };
    return new mod.World({ seed: 7, mapSeed: 42 });
}

async function importGameServerFrom(
    filePath: string,
    opts: Record<string, unknown> = { host: '127.0.0.1', port: 0 }
): Promise<GameServer> {
    const mod = (await import(pathToFileURL(filePath).href)) as unknown as {
        GameServer: new (opts?: Record<string, unknown>) => GameServer;
    };
    return new mod.GameServer(opts);
}

async function importDeltaFrom(filePath: string): Promise<RecipientDeltaType> {
    const mod = (await import(pathToFileURL(filePath).href)) as unknown as {
        RecipientDelta: new () => RecipientDeltaType;
    };
    return new mod.RecipientDelta();
}

function goodMetrics(): LoadMetrics {
    return {
        medianTickHz: 60,
        minWindow1sTickHz: 58,
        medianSnapshotsPerSec: 30,
        intervalP95Ms: 36,
        intervalP99Ms: 50,
        maxWindowEventLoopP95Ms: 3,
        cpuDeltaSec: 4,
        cpuPercent: 33,
        cpuCount: 8,
        shotsDelta: 3000,
        playerShotEvents: 100,
        damagedEvents: 50,
        meanCentralVisibleOthers: 20,
        minCentralVisibleOthersPeak: 4,
        centralPlayerEntriesTotal: 5000,
        meanCentralVisibleObjects: 40,
        outOfRadiusViolations: 0,
        welcomeAvgMs: 30,
        unexpectedCloses: 0,
        inboundKbPerSecMean: 80,
        inboundKbPerSecMedian: 80,
        inboundKbPerSecMax: 110,
        rssGrowthMb: 10
    };
}

function clearArena(world: World): void {
    for (const id of Array.from(world.worldObjects.keys())) world.removeWorldObjectNow(id);
}

function placeBody(player: ServerPlayer, x: number, y: number): void {
    Matter.Body.setPosition(player.body, { x, y });
    Matter.Body.setVelocity(player.body, { x: 0, y: 0 });
}

function waitUntil(cond: () => boolean, timeoutMs = 3000, startedAt = performance.now()): Promise<void> {
    if (cond()) return Promise.resolve();
    if (performance.now() - startedAt > timeoutMs) return Promise.reject(new Error('Timed out waiting for condition'));
    return new Promise((resolve) => setTimeout(resolve, 10)).then(() => waitUntil(cond, timeoutMs, startedAt));
}

test('baseline load predicate passes synthetic good metrics (control for mutant checks)', () => {
    assert.deepEqual(evaluateLoadMetrics(goodMetrics()), []);
});

test('M-B: snapshot with players:[] is caught by delta and central visibility budget', async () => {
    const realDelta = await importDeltaFrom(join(SERVER_DIR, 'delta.ts'));
    const mutPath = mutateFile('delta.ts', (src) =>
        replaceOnce(src, '`"players":[${playersJson}],` +', '`"players":[],` +')
    );
    const mutDelta = await importDeltaFrom(mutPath);

    const selfState = {
        id: 'self',
        x: 3072,
        y: 3072,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead: false,
        teleportSeq: 0,
        stamina: 100,
        weaponId: 'rifle' as const,
        ammo: 5,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0
    };
    const other = { id: 'other', x: 3100, y: 3072, vx: 0, vy: 0, rotation: 0, hp: 100, isDead: false, teleportSeq: 0 };
    const input = {
        self: selfState,
        centerX: 3072,
        centerY: 3072,
        radius: 2715,
        players: [{ id: other.id, state: other, json: JSON.stringify(other), x: other.x, y: other.y }],
        objects: [],
        events: [],
        tick: 1,
        serverTimeMs: 0
    };
    const realBuilt = realDelta.buildJson(input);
    const mutBuilt = mutDelta.buildJson(input);
    assert.ok(realBuilt && mutBuilt);
    const realParsed = JSON.parse(realBuilt.json) as { players: unknown[] };
    const mutParsed = JSON.parse(mutBuilt.json) as { players: unknown[] };
    assert.equal(realParsed.players.length, 1);
    assert.equal(mutParsed.players.length, 0);

    const realFail = evaluateLoadMetrics({ ...goodMetrics(), meanCentralVisibleOthers: realParsed.players.length });
    const mutFail = evaluateLoadMetrics({
        ...goodMetrics(),
        meanCentralVisibleOthers: mutParsed.players.length,
        minCentralVisibleOthersPeak: 0,
        centralPlayerEntriesTotal: 0
    });
    assert.deepEqual(realFail, []);
    assert.ok(mutFail.some((line) => line.includes('central visible') || line.includes('M-B')));
});

test('M-C: Atomics.wait 25ms inside broadcast raises eventLoopP95Ms and fails load predicate', async () => {
    // 1) Примитив реально блокирует поток, а не «пустой цикл».
    const t0 = performance.now();
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);
    assert.ok(performance.now() - t0 >= 20, 'Atomics.wait must actually block ~25ms');

    // 2) Реальный серверный экземпляр с внедрённым 25ms блоком в broadcast().
    const prevMetricsEnv = process.env.GAME_SERVER_METRICS_LOG;
    process.env.GAME_SERVER_METRICS_LOG = '1';
    const mutPath = mutateFile('GameServer.ts', (src) =>
        replaceOnce(
            src,
            '    broadcast(): void {\n        const wss = this.wss;',
            '    broadcast(): void {\n        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25);\n        const wss = this.wss;'
        )
    );
    const gs = await importGameServerFrom(mutPath);
    const sockets: WebSocket[] = [];
    const metricLines: Array<{ eventLoopP95Ms: number }> = [];
    const origLog = console.log;
    console.log = (...args: unknown[]): void => {
        const first = args[0];
        if (typeof first === 'string' && first.includes('"event":"metrics"')) {
            metricLines.push(JSON.parse(first) as { eventLoopP95Ms: number });
        }
        origLog.apply(console, args);
    };
    try {
        const { port } = await gs.start({ host: '127.0.0.1', port: 0 });
        const url = `ws://127.0.0.1:${port}/ws`;
        for (let i = 0; i < 8; i++) {
            const ws = new WebSocket(url);
            sockets.push(ws);
            ws.on('message', (raw) => {
                const msg = JSON.parse(String(raw)) as { type: string; sessionToken?: string };
                if (msg.type === 'welcome') {
                    ws.send(
                        JSON.stringify({
                            v: 3,
                            type: 'input',
                            seq: 1,
                            moveX: 1,
                            moveY: 0,
                            aimAngle: 0,
                            running: true,
                            trigger: true,
                            dash: false
                        })
                    );
                } else if (msg.sessionToken) {
                    ws.send(JSON.stringify({ v: 3, type: 'hello' }));
                }
            });
            ws.on('open', () => ws.send(JSON.stringify({ v: 3, type: 'hello' })));
            ws.on('error', () => {});
        }
        await new Promise((resolve) => setTimeout(resolve, 2600));
    } finally {
        console.log = origLog;
        for (const ws of sockets) ws.terminate();
        await gs.stop();
        if (prevMetricsEnv === undefined) delete process.env.GAME_SERVER_METRICS_LOG;
        else process.env.GAME_SERVER_METRICS_LOG = prevMetricsEnv;
    }

    assert.ok(metricLines.length >= 1, 'Expected at least one metrics window from mutant server');
    const maxLoopP95 = Math.max(...metricLines.map((m) => m.eventLoopP95Ms));
    assert.ok(maxLoopP95 >= 20, `Mutant eventLoopP95Ms must exceed 20ms, got ${maxLoopP95}`);
    const failures = evaluateLoadMetrics({ ...goodMetrics(), maxWindowEventLoopP95Ms: maxLoopP95 });
    assert.ok(failures.some((line) => line.includes('event loop p95')));
});

test('M-D: shotgun with 24 pellets instead of 32 fails pellet-count invariant', async () => {
    const realWorld = new World({ seed: 1 });
    const mutWorld = await importWorldFrom(
        mutateFile('World.ts', (src) =>
            replaceOnce(
                src,
                'for (let i = 0; i < spec.pellets; i++) {',
                'for (let i = 0; i < (spec.pellets === 32 ? 24 : spec.pellets); i++) {'
            )
        )
    );
    const countPellets = (w: World): number => {
        clearArena(w);
        const shooter = w.addPlayer('shooter', { x: 3072, y: 3072 });
        shooter.selectedWeapon = 'shotgun';
        w.applyInput(shooter, { seq: 1, moveX: 0, moveY: 0, aimAngle: 0, running: false, trigger: true, dash: false });
        const before = w.projectiles.size;
        w.step(STEP_SECONDS, 16);
        return w.projectiles.size - before;
    };
    const realCount = countPellets(realWorld);
    const mutCount = countPellets(mutWorld);
    assert.equal(realCount, 32);
    assert.equal(mutCount, 24);
    assert.throws(() => assert.equal(mutCount, 32));
});

test('M-ammo: firing without ammo check drives ammo negative and fails magazine budget', async () => {
    const mutWorld = await importWorldFrom(
        mutateFile('World.ts', (src) => {
            let out = replaceOnce(src, 'player.ammoByWeapon[player.selectedWeapon] <= 0', 'false');
            out = replaceAllCount(out, 'player.ammoByWeapon[player.selectedWeapon] === 0', 'false', 2);
            return out;
        })
    );
    const minAmmoOverRun = (w: World): number => {
        clearArena(w);
        const shooter = w.addPlayer('shooter', { x: 3072, y: 3072 });
        w.applyInput(shooter, { seq: 1, moveX: 0, moveY: 0, aimAngle: 0, running: false, trigger: true, dash: false });
        let minAmmo = 5;
        for (let t = 1; t <= 480; t++) {
            w.applyInput(shooter, {
                seq: t + 1,
                moveX: 0,
                moveY: 0,
                aimAngle: 0,
                running: false,
                trigger: true,
                dash: false
            });
            w.step(STEP_SECONDS, t * STEP_MS);
            minAmmo = Math.min(minAmmo, shooter.ammoByWeapon[shooter.selectedWeapon]);
        }
        return minAmmo;
    };
    const realWorld = new World({ seed: 1 });
    const realMin = minAmmoOverRun(realWorld);
    const mutMin = minAmmoOverRun(mutWorld);
    assert.ok(realMin >= 0);
    assert.ok(mutMin < 0);
    assert.throws(() => assert.ok(mutMin >= 0));
});

test('M-tunnel: non-swept point collision check misses dashes that real swept World catches', async () => {
    const mutWorld = await importWorldFrom(
        mutateFile('World.ts', (src) =>
            replaceOnce(
                src,
                'const t = segmentCircleT(\n                    bullet.x - prev.x,\n                    bullet.y - prev.y,\n                    nx - next.x,\n                    ny - next.y,\n                    0,\n                    0,\n                    PLAYER_RADIUS + BULLET_RADIUS\n                );',
                'const t = Math.hypot(nx - next.x, ny - next.y) <= PLAYER_RADIUS + BULLET_RADIUS ? 0 : null;'
            )
        )
    );
    const countDashMisses = (w: World, speedPxPerSec: number): number => {
        clearArena(w);
        const owner = w.addPlayer('owner', { x: 800, y: 4500 });
        let misses = 0;
        for (let k = 0; k < 200; k++) {
            w.projectiles.clear();
            w.drainEvents();
            const bx = 2850 + (k * 60) / 200;
            w.projectiles.set(`s${k}`, {
                id: `s${k}`,
                ownerId: owner.id,
                weaponId: speedPxPerSec > 2000 ? 'rifle' : 'assaultRifle',
                x: bx,
                y: 2000,
                dirX: 1,
                dirY: 0,
                speedPxPerSec,
                damage: speedPxPerSec > 2000 ? 55 : 10,
                piercing: false,
                ttlSec: 3,
                hitIds: new Set()
            });
            const target = w.addPlayer(`dash-${k}`, { x: 3200, y: 2000 });
            for (let t = 1; t <= 24; t++) {
                w.applyInput(target, {
                    seq: t,
                    moveX: -1,
                    moveY: 0,
                    aimAngle: Math.PI,
                    running: false,
                    trigger: false,
                    dash: t === 1
                });
                w.step(STEP_SECONDS, t * STEP_MS);
                if (target.hp < 100 || !w.projectiles.has(`s${k}`)) break;
            }
            if (target.hp >= 100) misses += 1;
            w.removePlayer(target);
        }
        w.removePlayer(owner);
        return misses;
    };
    const realRifleMisses = countDashMisses(new World({ seed: 1 }), 3600);
    const realArMisses = countDashMisses(new World({ seed: 1 }), 1800);
    assert.equal(realRifleMisses, 0, 'Real rifle swept bullets must hit all 200 dashing targets');
    assert.equal(realArMisses, 0, 'Real AR swept bullets must hit all 200 dashing targets');

    // Mutant projectile objects применяются на инстансе mutWorld.
    const mutMisses = countDashMisses(mutWorld, 3600);
    assert.ok(mutMisses > 0, `M-tunnel mutant must miss some dashing targets, got ${mutMisses}`);
    assert.throws(() => assert.equal(mutMisses, 0));
});

test('M-revive: allowing respawn on alive player fails strict no-op invariant', async () => {
    const mutWorld = await importWorldFrom(
        mutateFile('World.ts', (src) =>
            replaceOnce(
                src,
                'if (player.isDead && player.connected && nowMs + EPS_MS >= player.respawnAtMs) {',
                'if (player.connected) {'
            )
        )
    );
    const aliveRespawnMutates = (w: World): boolean => {
        clearArena(w);
        const p = w.addPlayer('p', { x: 2000, y: 2000 });
        w.damagePlayer(p, 30, 0);
        w.step(STEP_SECONDS, 10);
        const before = { hp: p.hp, seq: p.teleportSeq, x: p.body.position.x, ammo: p.ammoByWeapon.rifle };
        p.ammoByWeapon.rifle = 2;
        w.queueRespawn(p);
        w.step(STEP_SECONDS, 50);
        return !(p.hp === before.hp && p.teleportSeq === before.seq && Math.abs(p.body.position.x - before.x) < 1);
    };
    assert.equal(aliveRespawnMutates(new World({ seed: 1 })), false);
    assert.equal(aliveRespawnMutates(mutWorld), true);
});

async function probeHmr(
    createGs: (httpSrv: Server) => Promise<GameServer>
): Promise<{ response: string; gameConnections: number }> {
    const httpSrv: Server = createServer();
    await new Promise<void>((resolve) => httpSrv.listen(0, '127.0.0.1', () => resolve()));
    const gs = await createGs(httpSrv);
    await gs.start({});
    let gameConnections = 0;
    gs.wss?.on('connection', () => {
        gameConnections += 1;
    });
    httpSrv.on('upgrade', (req, socket) => {
        if (socket.destroyed || req.headers['sec-websocket-protocol'] !== 'vite-hmr') return;
        socket.write(
            'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nX-Hmr-Marker: vite\r\n\r\n'
        );
        socket.end();
    });
    const addr = httpSrv.address();
    const port = typeof addr === 'object' && addr ? addr.port : 0;
    const response = await new Promise<string>((resolve) => {
        const sock = tcpConnect({ host: '127.0.0.1', port }, () => {
            sock.write(
                'GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Protocol: vite-hmr\r\n\r\n'
            );
        });
        let text = '';
        sock.on('data', (chunk: Buffer) => {
            text += chunk.toString('utf8');
        });
        sock.on('error', () => {});
        setTimeout(() => {
            sock.destroy();
            resolve(text);
        }, 250);
    });
    await gs.stop();
    httpSrv.closeAllConnections();
    await new Promise<void>((resolve) => httpSrv.close(() => resolve()));
    return { response, gameConnections };
}

test('M-E: embedded game upgrade handler that also handles "/" breaks Vite HMR upgrades', async () => {
    const realProbe = await probeHmr(async (httpSrv) => new GameServer({ server: httpSrv, embedded: true }));
    assert.equal(realProbe.gameConnections, 0, 'Embedded game server must not open game connection on /');
    assert.match(realProbe.response, /X-Hmr-Marker: vite/, 'Embedded game server must leave / upgrade to Vite HMR');

    const mutProbe = await probeHmr(async (httpSrv) => {
        const mutSrc = mutateFile('GameServer.ts', (src) =>
            replaceOnce(
                src,
                "        if (pathname !== '/ws') {\n            if (this.embedded) return;\n            rejectUpgrade(socket, 404);\n            return;\n        }",
                "        if (pathname !== '/ws') {\n            if (!this.embedded) {\n                rejectUpgrade(socket, 404);\n                return;\n            }\n        }"
            )
        );
        return importGameServerFrom(mutSrc, { server: httpSrv, embedded: true });
    });
    assert.ok(
        mutProbe.gameConnections > 0,
        `M-E mutant must steal / upgrade into game wss, got ${mutProbe.gameConnections}`
    );
    assert.throws(() => assert.equal(mutProbe.gameConnections, 0));
});

test('M-G: resume teleporting player to (1000,1000) fails position-preservation check', async () => {
    const runResume = async (gs: GameServer): Promise<number> => {
        const { port } = await gs.start({ host: '127.0.0.1', port: 0 });
        const url = `ws://127.0.0.1:${port}/ws`;
        const helloOnce = (token?: string): Promise<{ id: string; token: string; ws: WebSocket }> =>
            new Promise((resolve, reject) => {
                const ws = new WebSocket(url);
                ws.on('open', () =>
                    ws.send(JSON.stringify({ v: 3, type: 'hello', ...(token ? { sessionToken: token } : {}) }))
                );
                ws.on('message', (raw) => {
                    const m = JSON.parse(String(raw)) as { type: string; id?: string; sessionToken?: string };
                    if (m.type === 'welcome' && m.id && m.sessionToken)
                        resolve({ id: m.id, token: m.sessionToken, ws });
                });
                ws.on('error', reject);
            });

        const a = await helloOnce();
        const playerA = gs.world.players.get(a.id);
        assert.ok(playerA);
        placeBody(playerA, 2500, 3200);
        gs.world.step(STEP_SECONDS, 100);
        const beforeX = playerA.body.position.x;
        const beforeY = playerA.body.position.y;
        a.ws.close();
        await waitUntil(() => playerA.connected === false);

        const b = await helloOnce(a.token);
        assert.equal(b.id, a.id);
        const resumed = gs.world.players.get(b.id);
        assert.ok(resumed);
        const distance = Math.hypot(resumed.body.position.x - beforeX, resumed.body.position.y - beforeY);
        b.ws.close();
        a.ws.terminate();
        await gs.stop();
        return distance;
    };

    const mutGs = await importGameServerFrom(
        mutateFile(
            'GameServer.ts',
            (src) =>
                "import Matter from 'matter-js';\n" +
                replaceOnce(
                    src,
                    '        this.world.setConnected(session.player, true);',
                    '        this.world.setConnected(session.player, true);\n        Matter.Body.setPosition(session.player.body, { x: 1000, y: 1000 });'
                )
        )
    );
    const realDist = await runResume(new GameServer({ port: 0 }));
    const mutDist = await runResume(mutGs);
    assert.ok(realDist < 1, `Real resume must preserve position (<1px), got ${realDist}`);
    assert.ok(mutDist > 100, `M-G mutant must teleport far away, got ${mutDist}`);
    assert.throws(() => assert.ok(mutDist < 1));
});
