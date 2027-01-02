import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';

import { WebSocket } from 'ws';

import { TOKEN_STORAGE_KEY } from '../../shared/sessionEnv.ts';
import { WEAPONS } from '../../shared/weapons.ts';
import type { TokenStorage, WebSocketLike } from '../../src/core/NetworkManager.ts';

import {
    REPO_ROOT,
    SocketBag,
    connectWelcomed,
    findFreeTmpDir,
    flushClientSocket,
    inputPayload,
    startTestServer,
    waitFor,
    sleep
} from './helpers.ts';

type NmExports = typeof import('../../src/core/NetworkManager.ts');
type NmInstance = InstanceType<NmExports['NetworkManager']>;

let moduleCache: Promise<{ mod: NmExports; dir: string }> | null = null;

/**
 * Node 26 determines the .ts format from the nearest package.json: the root uses "type": "commonjs",
 * so src/core/NetworkManager.ts cannot be imported directly by an ESM test.
 * Copy the UNMODIFIED src/core + shared sources into a temporary ESM directory and load them natively.
 */
function loadRealNetworkManager(): Promise<{ mod: NmExports; dir: string }> {
    if (moduleCache) return moduleCache;
    moduleCache = (async () => {
        const dir = findFreeTmpDir('gungame-nm-itest-');
        fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ type: 'module' }));
        fs.symlinkSync(path.join(REPO_ROOT, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
        fs.cpSync(path.join(REPO_ROOT, 'shared'), path.join(dir, 'shared'), { recursive: true });
        fs.mkdirSync(path.join(dir, 'src', 'core'), { recursive: true });
        fs.copyFileSync(
            path.join(REPO_ROOT, 'src', 'core', 'NetworkManager.ts'),
            path.join(dir, 'src', 'core', 'NetworkManager.ts')
        );
        fs.copyFileSync(
            path.join(REPO_ROOT, 'src', 'core', 'interpolator.ts'),
            path.join(dir, 'src', 'core', 'interpolator.ts')
        );
        const url = pathToFileURL(path.join(dir, 'src', 'core', 'NetworkManager.ts')).href;
        const mod = (await import(url)) as NmExports;
        return { mod, dir };
    })();
    return moduleCache;
}

after(async () => {
    if (moduleCache) {
        try {
            const { dir } = await moduleCache;
            fs.rmSync(dir, { recursive: true, force: true });
        } catch {
            // The temporary directory has already been removed.
        }
    }
});

interface FactoryRecorder {
    urls: string[];
    count: number;
}

function makeFactory(recorder: FactoryRecorder, bag: SocketBag): (url: string) => WebSocketLike {
    return (url: string) => {
        recorder.urls.push(url);
        recorder.count += 1;
        const ws = new WebSocket(url, { perMessageDeflate: false });
        ws.on('error', () => {});
        bag.trackSocket(ws);
        return ws as unknown as WebSocketLike;
    };
}

function makeMapStorage(): TokenStorage & { map: Map<string, string> } {
    const map = new Map<string, string>();
    return {
        map,
        getItem: (key) => map.get(key) ?? null,
        setItem: (key, value) => {
            map.set(key, value);
        },
        removeItem: (key) => {
            map.delete(key);
        }
    };
}

function idleInput(moveX = 0, moveY = 0): Parameters<NmInstance['sendInput']>[0] {
    return { moveX, moveY, aimAngle: 0, running: false, trigger: false, dash: false };
}

test(
    'real NetworkManager <-> real GameServer: ready gate, input, switchWeapon, reload, URL without token and clean parse',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { mod } = await loadRealNetworkManager();
        const { server, port } = await startTestServer({}, bag);
        const url = `ws://127.0.0.1:${port}/ws`;

        const storage = makeMapStorage();
        const recorder: FactoryRecorder = { urls: [], count: 0 };
        const nm = new mod.NetworkManager({
            url,
            wsFactory: makeFactory(recorder, bag),
            storage
        });
        t.after(() => nm.destroy());

        // Before welcome the socket is not ready: commands are not sent and return false.
        assert.equal(nm.isReady(), false);
        assert.equal(nm.sendInput(idleInput(1, 0)), false);
        assert.equal(nm.sendReload(), false);
        assert.equal(nm.sendSwitchWeapon('assaultRifle'), false);
        assert.equal(nm.sendRespawn(), false);

        await waitFor(() => nm.isReady(), 5000);
        assert.equal(nm.connectionState, 'ready');
        assert.equal(nm.welcomeCount, 1);
        assert.ok(nm.playerId !== null);
        await waitFor(() => nm.self !== null, 2000);

        const player = server.world.players.get(nm.playerId!)!;
        const x0 = player.body.position.x;
        const y0 = player.body.position.y;
        assert.equal(nm.sendInput(idleInput(1, 0)), true);
        await waitFor(() => Math.hypot(player.body.position.x - x0, player.body.position.y - y0) > 25, 3000);
        nm.sendInput(idleInput(0, 0));

        assert.equal(nm.sendSwitchWeapon('assaultRifle'), true);
        await waitFor(() => nm.self?.weaponId === 'assaultRifle', 2000);
        assert.equal(player.selectedWeapon, 'assaultRifle');
        await waitFor(() => nm.self?.switchRemainingMs === 0, 2000);

        nm.sendInput({ ...idleInput(), trigger: true });
        await waitFor(() => (nm.self?.ammo ?? WEAPONS.assaultRifle.maxAmmo) < WEAPONS.assaultRifle.maxAmmo, 2000);
        nm.sendInput({ ...idleInput(), trigger: false });
        await waitFor(() => player.input.trigger === false);

        assert.equal(nm.sendReload(), true);
        await waitFor(() => (nm.self?.reloadRemainingMs ?? 0) > 0, 2000);
        assert.ok(player.reloadUntilMs > 0, 'manual reload over NetworkManager starts real server reload');

        assert.ok(Array.isArray(nm.getRemotePlayers()));
        assert.equal(nm.droppedMessages, 0, 'NetworkManager parsed every server frame without drops');
        assert.equal(storage.getItem(TOKEN_STORAGE_KEY), nm.sessionToken);

        assert.ok(recorder.urls.length >= 1);
        for (const u of recorder.urls) {
            assert.equal(u, url);
            assert.ok(u.includes('/ws'));
            assert.ok(!u.includes('?'), `WS URL must not contain query: ${u}`);
            assert.ok(!u.includes('session='), `WS URL must not contain session=: ${u}`);
        }
    }
);

test(
    'NetworkManager F5 reload via closeSocketForReload resumes same player, rotates token and accepts seq=1 again',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { mod } = await loadRealNetworkManager();
        const { server, url } = await startTestServer({}, bag);

        const storage = makeMapStorage();
        const recorder: FactoryRecorder = { urls: [], count: 0 };
        const factory = makeFactory(recorder, bag);

        const nm1 = new mod.NetworkManager({ url, wsFactory: factory, storage });
        t.after(() => {
            nm1.destroy();
        });
        await waitFor(() => nm1.isReady(), 5000);
        const idA = nm1.playerId!;
        const tok1 = nm1.sessionToken!;
        const player = server.world.players.get(idA)!;

        // Send 35 input frames with increasing seq so server lastInputSeq reaches >= 30.
        for (let i = 0; i < 35; i += 1) nm1.sendInput(idleInput(1, 0));
        await waitFor(() => player.lastInputSeq >= 30, 3000);
        nm1.sendInput(idleInput(0, 0));
        await waitFor(() => player.input.moveX === 0 && player.lastInputSeq >= 35);
        const xA = player.body.position.x;
        const yA = player.body.position.y;
        const sizeBefore = server.world.players.size;

        // F5: close the socket without destroy() and without clearing sessionStorage.
        nm1.closeSocketForReload();
        assert.equal(nm1.isReady(), false);
        assert.equal(storage.getItem(TOKEN_STORAGE_KEY), tok1, 'closeSocketForReload keeps sessionToken in storage');

        const nm2 = new mod.NetworkManager({ url, wsFactory: factory, storage });
        t.after(() => nm2.destroy());
        await waitFor(() => nm2.isReady(), 5000);

        assert.equal(nm2.playerId, idA, 'F5 resumes same player id');
        assert.notEqual(nm2.sessionToken, tok1, 'token rotated on resume');
        assert.equal(storage.getItem(TOKEN_STORAGE_KEY), nm2.sessionToken, 'rotated token saved to storage');
        assert.equal(server.world.players.size, sizeBefore, 'no extra ghost player created on F5 resume');

        await waitFor(() => nm2.self !== null, 2000);
        assert.ok(
            Math.hypot(nm2.self!.x - xA, nm2.self!.y - yA) < 2,
            `position preserved across reload: got (${nm2.self!.x}, ${nm2.self!.y}) expected (${xA}, ${yA})`
        );
        assert.equal(player.lastInputSeq, -1, 'server lastInputSeq reset to -1 on new socket attach');

        // The first input on the new nm2 socket has seq = 1; the server must accept and apply it.
        assert.equal(nm2.sendInput(idleInput(1, 0)), true);
        await waitFor(() => player.lastInputSeq === 1 && player.body.position.x > xA + 10, 3000);

        // seq strictly increases on one socket: the server ignores old or duplicate seq values.
        const raw = await connectWelcomed(url, {}, bag);
        const rawPlayer = server.world.players.get(raw.id!)!;
        raw.sendJson(inputPayload(10, { moveX: 1 }));
        await waitFor(() => rawPlayer.lastInputSeq === 10);
        raw.sendJson(inputPayload(5, { moveX: -1 }));
        raw.sendJson(inputPayload(10, { moveX: -1 }));
        await flushClientSocket(raw);
        assert.equal(rawPlayer.lastInputSeq, 10);
        assert.equal(rawPlayer.input.moveX, 1, 'input with seq <= lastInputSeq must not roll back movement direction');

        for (const u of recorder.urls) {
            assert.ok(!u.includes('?') && !u.includes('session='));
        }
    }
);

test(
    'NetworkManager destroy() clears stored token (fresh player next) and real 4001 puts client in replaced without reconnects',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { mod } = await loadRealNetworkManager();
        const { url } = await startTestServer({}, bag);

        // destroy() clears the token, so the next NetworkManager with the same storage gets a new player.
        const storageA = makeMapStorage();
        const recA: FactoryRecorder = { urls: [], count: 0 };
        const nmA = new mod.NetworkManager({ url, wsFactory: makeFactory(recA, bag), storage: storageA });
        await waitFor(() => nmA.isReady(), 5000);
        const oldId = nmA.playerId!;
        assert.notEqual(storageA.getItem(TOKEN_STORAGE_KEY), null);

        nmA.destroy();
        assert.equal(storageA.getItem(TOKEN_STORAGE_KEY), null);
        assert.equal(nmA.sessionToken, null);
        assert.equal(nmA.isReady(), false);
        assert.equal(nmA.sendInput(idleInput(1, 0)), false);
        assert.equal(nmA.retryNow(), false);

        const nmB = new mod.NetworkManager({ url, wsFactory: makeFactory(recA, bag), storage: storageA });
        t.after(() => nmB.destroy());
        await waitFor(() => nmB.isReady(), 5000);
        assert.notEqual(nmB.playerId, oldId, 'after destroy() token cleared so next client starts a fresh session');

        // A real server 4001 when a second client takes over the session: replaced state and zero reconnects.
        const storageB = makeMapStorage();
        const recB: FactoryRecorder = { urls: [], count: 0 };
        const nm1 = new mod.NetworkManager({ url, wsFactory: makeFactory(recB, bag), storage: storageB });
        t.after(() => nm1.destroy());
        await waitFor(() => nm1.isReady(), 5000);
        assert.equal(recB.count, 1);
        const tokenB = nm1.sessionToken!;

        const takeover = await connectWelcomed(url, { sessionToken: tokenB }, bag);
        assert.equal(takeover.id, nm1.playerId);

        await waitFor(() => nm1.connectionState === 'replaced', 3000);
        assert.equal(nm1.lastCloseCode, 4001);
        assert.equal(nm1.sessionToken, null);
        assert.equal(storageB.getItem(TOKEN_STORAGE_KEY), null);
        assert.equal(recB.count, 1);

        await sleep(700);
        assert.equal(recB.count, 1, 'no reconnect attempts within 700ms after 4001');
        assert.equal(nm1.connectionState, 'replaced');
        assert.equal(nm1.retryNow(), false, 'retryNow forbidden in terminal replaced state');
        assert.equal(nm1.sendReload(), false);
        assert.equal(nm1.sendRespawn(), false);
        assert.equal(recB.count, 1);
        assert.equal(takeover.ws.readyState, 1);
    }
);

test(
    'NetworkManager real 1013 close enters server-full with >=5s auto-reconnect delay and destroy() cancels timer',
    { timeout: 20_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { mod } = await loadRealNetworkManager();
        const { url } = await startTestServer({ maxPlayers: 1 }, bag);

        const occupier = await connectWelcomed(url, {}, bag);
        assert.ok(occupier.id);

        const storage = makeMapStorage();
        const rec: FactoryRecorder = { urls: [], count: 0 };
        const nm = new mod.NetworkManager({ url, wsFactory: makeFactory(rec, bag), storage });
        t.after(() => nm.destroy());

        await waitFor(() => nm.connectionState === 'server-full', 3000);
        assert.equal(nm.lastCloseCode, 1013);
        assert.equal(nm.isReady(), false);
        assert.equal(nm.welcomeCount, 0);
        assert.equal(rec.count, 1);

        await sleep(600);
        assert.equal(rec.count, 1, 'no automatic reconnect earlier than 5s after 1013');

        // destroy() cancels the scheduled server-full reconnect timer and closes the client permanently.
        nm.destroy();
        assert.equal(nm.isReady(), false);
        assert.equal(nm.sendInput(idleInput(1, 0)), false);
        assert.equal(nm.retryNow(), false);
        await sleep(300);
        assert.equal(rec.count, 1, 'destroy() leaves no reconnect timers behind');
    }
);
