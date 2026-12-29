import assert from 'node:assert/strict';
import test from 'node:test';

import { PROTOCOL_VERSION } from '../../shared/protocol.ts';

import { SocketBag, connectWelcomed, inputPayload, startTestServer, waitFor } from './helpers.ts';

test('WS диагностика кадра сервера: каждый снимок несёт валидные ackInputSeq и serverStats, ack следует за вводом', async (t) => {
    const bag = new SocketBag();
    t.after(async () => bag.cleanup());

    const srv = await startTestServer({ bossCount: 0, zombieCount: 0 }, bag);
    const client = await connectWelcomed(srv.url, {}, bag);

    await waitFor(() => client.snapshots.length >= 2, 3000, 10);
    for (const s of client.snapshots) {
        assert.equal(s.v, PROTOCOL_VERSION);
        assert.equal(typeof s.ackInputSeq, 'number', 'каждый снимок сервера содержит числовой ackInputSeq');
        assert.ok((s.ackInputSeq ?? -99) >= -1);
        assert.ok(s.serverStats !== undefined, 'каждый снимок сервера содержит serverStats');
        assert.ok(Number.isFinite(s.serverStats?.p95Ms) && (s.serverStats?.p95Ms ?? -1) >= 0);
        assert.ok(Number.isFinite(s.serverStats?.p99Ms) && (s.serverStats?.p99Ms ?? -1) >= 0);
        assert.ok((s.serverStats?.p99Ms ?? 0) >= (s.serverStats?.p95Ms ?? 0), 'p99 >= p95');
    }

    client.sendJson(inputPayload(77));
    await waitFor(() => client.snapshots.some((s) => s.ackInputSeq === 77), 3000, 5);
    const acked = client.snapshots.find((s) => s.ackInputSeq === 77);
    assert.ok(acked !== undefined, 'после input seq=77 сервер вернул снимок с ackInputSeq=77');
    assert.equal(client.parseFailures, 0, 'все снимки с новыми полями прошли parseServerMessage без отказов');
    assert.deepEqual(client.errors, []);
    assert.equal(client.closed, false, 'соединение осталось живым');

    // Детерминированная проверка: заранее известный ненулевой сэмпл проходит через пересчёт и настоящий broadcast.
    // Следующий пересчёт не раньше чем через 1000 мс — вся эта секунда снимки несут именно 123.4.
    const internals = srv.server as unknown as {
        serverFrameWindow: { reset(): void; push(t: number, d: number): void };
        serverStatsCalculatedAtMs: number;
    };
    const nowPerf = performance.now();
    internals.serverFrameWindow.reset();
    internals.serverFrameWindow.push(nowPerf, 123.4);
    internals.serverStatsCalculatedAtMs = Number.NEGATIVE_INFINITY;
    srv.server.broadcast();

    await waitFor(
        () => client.lastSnapshot?.serverStats?.p95Ms === 123.4 && client.lastSnapshot?.serverStats?.p99Ms === 123.4,
        3000,
        5
    );
    assert.equal(client.parseFailures, 0, 'снимки с ненулевой статистикой также валидны');
});
