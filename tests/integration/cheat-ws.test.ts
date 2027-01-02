import assert from 'node:assert/strict';
import { test } from 'node:test';

import { WebSocket } from 'ws';

import { CHEAT_IDS, createDefaultCheatFlags } from '../../shared/constants.ts';

import { SocketBag, connectWelcomed, startTestServer, waitFor } from './helpers.ts';

test(
    'cheat по реальному WS: пачка 4 toggle за тик применяется только к отправителю, бег держит stamina=100, невалидные cheat игнорируются без закрытия',
    { timeout: 20_000 },
    async () => {
        const bag = new SocketBag();
        try {
            const { server, url } = await startTestServer({ bossCount: 0, zombieCount: 0, mapSeed: 42 }, bag);
            const c = await connectWelcomed(url, {}, bag);
            const other = await connectWelcomed(url, {}, bag);
            assert.ok(c.id !== null && other.id !== null);
            const p = server.world.players.get(c.id);
            const otherP = server.world.players.get(other.id);
            assert.ok(p && otherP);
            assert.deepEqual(p.cheats, createDefaultCheatFlags());

            await waitFor(() => c.self !== null && other.self !== null, 5000, 10);

            // A forged playerId for another session is stripped by the validator and does not affect that player.
            for (const cheat of CHEAT_IDS) {
                c.sendJson({ v: 3, type: 'cheat', cheat, enabled: true, playerId: other.id, targetId: other.id });
            }

            await waitFor(() => CHEAT_IDS.every((id) => p.cheats[id]) && c.self?.stamina === 100, 5000, 10);
            assert.deepEqual(otherP.cheats, createDefaultCheatFlags(), 'флаги другого игрока остались выключены');
            assert.ok(c.self && !('cheats' in c.self), 'self не несёт флагов читов');
            assert.equal(c.self && Object.keys(c.self).length === 16, true, 'базовый self остаётся 16 ключами');

            // Run: server self.stamina remains 100 across a series of snapshots.
            c.sendJson({
                v: 3,
                type: 'input',
                seq: 1,
                moveX: 1,
                moveY: 0,
                aimAngle: 0,
                running: true,
                trigger: false,
                dash: false,
                viewRadius: 2715
            });
            await waitFor(() => c.snapshotCount >= 20, 5000, 15);
            const startCount = c.snapshotCount;
            await waitFor(() => c.snapshotCount >= startCount + 15, 5000, 10);
            const recent = c.snapshots.slice(-15);
            assert.equal(recent.length, 15);
            for (let i = 0; i < recent.length; i++) {
                assert.equal(recent[i].self.stamina, 100, `снимок ${i}: self.stamina === 100 во время бега`);
            }
            assert.equal(p.stamina, 100, 'серверная player.stamina === 100 после серии снимков бега');

            // Invalid cheat commands after session creation are ignored without closing the socket or changing flags.
            const badPayloads: unknown[] = [
                { v: 3, type: 'cheat', cheat: 'godMode', enabled: true },
                { v: 3, type: 'cheat', cheat: 'infiniteStamina', enabled: 1 },
                { v: 3, type: 'cheat', cheat: 'invincible', enabled: 'true' },
                { v: 3, type: 'cheat', cheat: 'oneShot', enabled: null },
                { v: 3, type: 'cheat', enabled: true },
                { v: 3, type: 'cheat', cheat: 'infiniteAmmo' }
            ];
            const snapsBeforeBad = c.snapshotCount;
            for (const bad of badPayloads) c.sendJson(bad);

            await waitFor(() => c.snapshotCount >= snapsBeforeBad + 6, 5000, 15);
            assert.equal(c.closed, false, 'сокет не закрыт после невалидных cheat');
            assert.equal(c.ws.readyState, WebSocket.OPEN, 'WebSocket.readyState остаётся OPEN');
            assert.deepEqual(
                p.cheats,
                { infiniteAmmo: true, oneShot: true, infiniteStamina: true, invincible: true },
                'невалидные пакеты не изменили серверные флаги'
            );

            // After invalid commands, a valid command disables one cheat on the same socket.
            c.sendJson({ v: 3, type: 'cheat', cheat: 'oneShot', enabled: false });
            await waitFor(() => !p.cheats.oneShot, 5000, 10);
            assert.equal(p.cheats.infiniteStamina, true);
            assert.equal(c.closed, false);
            assert.equal(c.parseFailures, 0, 'все серверные снимки проходят валидатор клиента');

            // Closing the socket resets cheats on the server (setConnected(false)).
            c.ws.close(1000);
            await waitFor(() => !p.connected, 5000, 10);
            assert.deepEqual(p.cheats, createDefaultCheatFlags(), 'после дисконнекта читы сброшены на сервере');
        } finally {
            await bag.cleanup();
        }
    }
);
