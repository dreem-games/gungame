import assert from 'node:assert/strict';
import test from 'node:test';

import { RecipientDelta } from '../../../server/delta.ts';
import type { DeltaBuildInput } from '../../../server/delta.ts';
import { ServerFrameTimeWindow } from '../../../server/GameServer.ts';
import type { SelfState } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';

function makeSelf(): SelfState {
    return {
        id: 'p1',
        x: 1000,
        y: 1000,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead: false,
        teleportSeq: 1,
        stamina: 100,
        weaponId: 'rifle',
        ammo: 5,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2
    };
}

function makeInput(patch: Partial<DeltaBuildInput> = {}): DeltaBuildInput {
    return {
        self: makeSelf(),
        centerX: 1000,
        centerY: 1000,
        radius: 1400,
        players: [],
        objects: [],
        events: [],
        tick: 1,
        serverTimeMs: 100,
        ...patch
    };
}

test('ServerFrameTimeWindow: перцентили P95/P99, вытеснение старше 5 минут, сброс и кольцевой предел', () => {
    const w = new ServerFrameTimeWindow();
    assert.deepEqual(w.percentiles(1000), { p95Ms: 0, p99Ms: 0 }, 'пустое окно даёт 0');

    for (let v = 1; v <= 100; v++) w.push(1000, v);
    assert.deepEqual(w.percentiles(1000), { p95Ms: 95, p99Ms: 99 }, 'на 1..100 перцентили 95 и 99');

    const sliding = new ServerFrameTimeWindow(100, 300_000);
    for (let i = 0; i < 10; i++) sliding.push(0, 1000);
    for (let i = 0; i < 90; i++) sliding.push(200_000, 2);
    assert.deepEqual(
        sliding.percentiles(200_000),
        { p95Ms: 1000, p99Ms: 1000 },
        'на отметке 200 с старые всплески t=0 ещё внутри 5-минутного окна'
    );
    assert.deepEqual(
        sliding.percentiles(300_001),
        { p95Ms: 2, p99Ms: 2 },
        'через 5 мин + 1 мс старые значения t=0 выпадают из скользящего окна'
    );

    const ring = new ServerFrameTimeWindow(16, 300_000);
    ring.push(1, 5000);
    for (let i = 0; i < 16; i++) ring.push(2, 3);
    assert.deepEqual(ring.percentiles(2), { p95Ms: 3, p99Ms: 3 }, 'самый старый всплеск вытеснен кольцом из 16 слотов');

    ring.reset();
    assert.deepEqual(ring.percentiles(2), { p95Ms: 0, p99Ms: 0 }, 'после reset окно пусто');
    ring.push(10, -5);
    ring.push(10, Number.NaN);
    assert.deepEqual(ring.percentiles(10), { p95Ms: 0, p99Ms: 0 }, 'отрицательные/NaN длительности игнорируются');
});

test('RecipientDelta + parseServerMessage: необязательные ackInputSeq и serverStats, без них ключи не добавляются', () => {
    const plain = new RecipientDelta().buildJson(makeInput());
    assert.ok(plain !== null);
    assert.equal(plain.json.includes('ackInputSeq'), false);
    assert.equal(plain.json.includes('serverStats'), false);
    const parsedPlain = parseServerMessage(JSON.parse(plain.json));
    assert.ok(parsedPlain !== null && parsedPlain.type === 'snapshot');
    assert.equal('ackInputSeq' in parsedPlain, false);
    assert.equal('serverStats' in parsedPlain, false);

    const withDiag = new RecipientDelta().buildJson(
        makeInput({ ackInputSeq: 42, serverStatsJson: '{"p95Ms":0.8,"p99Ms":1.4}' })
    );
    assert.ok(withDiag !== null);
    const parsed = parseServerMessage(JSON.parse(withDiag.json));
    assert.ok(parsed !== null && parsed.type === 'snapshot');
    assert.equal(parsed.ackInputSeq, 42);
    assert.deepEqual(parsed.serverStats, { p95Ms: 0.8, p99Ms: 1.4 });

    // До первого ввода сервер шлёт player.lastInputSeq = -1 — валидное значение.
    const initial = parseServerMessage({
        ...JSON.parse(plain.json),
        ackInputSeq: -1,
        serverStats: { p95Ms: 0, p99Ms: 0 }
    });
    assert.ok(initial !== null && initial.type === 'snapshot');
    assert.equal(initial.ackInputSeq, -1);

    for (const badAck of [-2, 1.5, '1', NaN, Infinity, null]) {
        assert.equal(
            parseServerMessage({ ...JSON.parse(plain.json), ackInputSeq: badAck }),
            null,
            `ack ${String(badAck)}`
        );
    }
    const baseRaw: Record<string, unknown> = JSON.parse(plain.json) as Record<string, unknown>;
    for (const badStats of [{ p95Ms: -0.1, p99Ms: 1 }, { p95Ms: 1, p99Ms: Number.NaN }, { p95Ms: 1 }, 'bad', null]) {
        assert.equal(
            parseServerMessage({ ...baseRaw, serverStats: badStats }),
            null,
            `stats ${JSON.stringify(badStats)}`
        );
    }
    // Большой реальный лаг сервера не отсекается валидатором (статистика не должна скрывать фризы).
    const slowServer = parseServerMessage({ ...baseRaw, serverStats: { p95Ms: 250.5, p99Ms: 1800 } });
    assert.ok(slowServer !== null && slowServer.type === 'snapshot');
});
