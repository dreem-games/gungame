import assert from 'node:assert/strict';
import test from 'node:test';

import type { WebSocket } from 'ws';

import { GameServer } from '../../../server/GameServer.ts';
import type { ServerPlayer } from '../../../server/World.ts';
import { STEP_SECONDS } from '../../../shared/constants.ts';
import { UPGRADED_WEAPONS } from '../../../shared/weapons.ts';

import { baseInput } from './worldTestUtils.ts';

interface SessionInternals {
    player: ServerPlayer;
}

function makeMockSocket(): WebSocket {
    return {
        readyState: 1,
        send() {},
        close() {}
    } as unknown as WebSocket;
}

test('P2-1: resume на новый сокет без офлайна (замена активного сокета) не даёт фантомный выстрел дробовика+', async () => {
    const gs = new GameServer({ port: 0 });
    try {
        const callHello = (ws: WebSocket, token?: string): void =>
            (gs as unknown as { handleHello(ws: WebSocket, token?: string): void }).handleHello(ws, token);

        const oldSocket = makeMockSocket();
        callHello(oldSocket);
        const entries = [...gs.sessionsByToken.entries()];
        assert.equal(entries.length, 1);
        const token = entries[0]?.[0];
        assert.ok(token);
        const session = entries[0]?.[1] as unknown as SessionInternals;
        const p = session.player;

        p.selectedWeapon = 'shotgun';
        p.upgradedByWeapon.shotgun = true;
        p.ammoByWeapon.shotgun = UPGRADED_WEAPONS.shotgun.maxAmmo; // 12
        p.switchUntilMs = 0;
        p.nextFireAtMs = 0;

        gs.world.applyInput(p, baseInput({ seq: 1, trigger: true }));
        assert.notEqual(
            p.triggerPressSeq,
            p.consumedTriggerPressSeq,
            'предусловие: фронт нажатия ещё не потреблён step'
        );

        // The new socket sends hello with the same token while the old socket is still active (no onSocketClose / offline).
        const newSocket = makeMockSocket();
        callHello(newSocket, token);
        assert.equal(p.connected, true, 'игрок не переходил в офлайн');

        gs.world.step(STEP_SECONDS, 16);
        assert.equal(gs.world.shotsFired, 0, 'после активного resume до первого step нет выстрела (shotsFired = 0)');
        assert.equal(p.ammoByWeapon.shotgun, UPGRADED_WEAPONS.shotgun.maxAmmo, 'ammo остаётся 12 (не 11)');

        // A fresh click after resume fires exactly once.
        gs.world.applyInput(p, baseInput({ seq: 1, trigger: true }));
        gs.world.step(STEP_SECONDS, 1000);
        assert.equal(gs.world.shotsFired, 1, 'свежий клик после resume стреляет ровно 1 раз');
        assert.equal(p.ammoByWeapon.shotgun, UPGRADED_WEAPONS.shotgun.maxAmmo - 1, 'ammo стало 11 после свежего клика');
        gs.world.applyInput(p, baseInput({ seq: 2, trigger: false }));
        gs.world.step(STEP_SECONDS, 1300);
        assert.equal(gs.world.shotsFired, 1, 'после отпускания выстрелов больше нет');
    } finally {
        await gs.stop();
    }
});
