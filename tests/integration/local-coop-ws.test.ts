import assert from 'node:assert/strict';
import { test } from 'node:test';

import { isSpawnAreaFree } from '../../server/mapGen.ts';
import { PLAYER_RADIUS } from '../../shared/constants.ts';

import { SocketBag, connectWelcomed, openTestSocket, startTestServer, waitFor } from './helpers.ts';

test(
    'Два игрока с одного компьютера (один IP, независимые сессии): без hello тела нет, после hello две независимые сессии и независимое движение',
    { timeout: 20_000 },
    async () => {
        const bag = new SocketBag();
        try {
            const { server, url } = await startTestServer(
                { bossCount: 0, zombieCount: 0, mapSeed: 42, seed: 12345 },
                bag
            );
            // Сокет открыт, но hello не отправлен (клиентское лобби до старта) — игрок не спавнится и не занимает onlineCount.
            bag.trackClient(await openTestSocket(url, {}, bag));
            await waitFor(() => server.pendingSockets.size === 1, 2000, 10);
            await new Promise((resolve) => setTimeout(resolve, 50));
            assert.equal(server.world.players.size, 0, 'открытый TCP/WS без hello не создаёт персонажа');
            assert.equal(server.onlineCount, 0, 'onlineCount не считает сокет до hello');

            const p1 = await connectWelcomed(url, {}, bag);
            assert.equal(server.world.players.size, 1, 'первый hello создал ровно одного игрока');
            const p2 = await connectWelcomed(url, {}, bag);
            assert.ok(p1.id && p2.id && p1.id !== p2.id, 'два игрока с одного IP получили разные id');
            assert.ok(
                p1.lastWelcome && p2.lastWelcome && p1.lastWelcome.sessionToken !== p2.lastWelcome.sessionToken,
                'sessionToken у сессий разные — сессии не перехватывают друг друга (код 4001 отсутствует)'
            );
            assert.equal(server.onlineCount, 2);

            await waitFor(() => p1.lastSnapshot !== null && p2.lastSnapshot !== null, 5000, 10);
            assert.equal(p1.lastSnapshot?.self.id, p1.id, 'self первого клиента принадлежит ему');
            assert.equal(p2.lastSnapshot?.self.id, p2.id, 'self второго клиента принадлежит ему');
            assert.equal(
                p1.lastSnapshot && Object.keys(p1.lastSnapshot.self).length === 16,
                true,
                'базовый self не изменился (16 ключей, протокол v: 3)'
            );

            const sp1 = server.world.players.get(p1.id!);
            const sp2 = server.world.players.get(p2.id!);
            assert.ok(sp1 && sp2);
            const x1Start = sp1.body.position.x;
            const x2Start = sp2.body.position.x;
            p1.sendJson({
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
            await waitFor(() => sp1.body.position.x - x1Start > 20, 3000, 20);
            const snapBefore = p2.snapshotCount;
            p1.sendJson({
                v: 3,
                type: 'input',
                seq: 2,
                moveX: 1,
                moveY: 0,
                aimAngle: 0,
                running: false,
                trigger: false,
                dash: false,
                viewRadius: 2715
            });
            await waitFor(() => p2.snapshotCount > snapBefore + 3, 3000, 20);
            assert.ok(
                Math.abs(sp2.body.position.x - x2Start) < 1,
                `второй игрок не сдвинулся от ввода первого (сдвиг ${Math.abs(sp2.body.position.x - x2Start).toFixed(2)} px)`
            );

            // Первый отключается — вторая сессия продолжает получать снимки.
            const snapBeforeClose = p2.snapshotCount;
            p1.ws.close(1000);
            await waitFor(() => server.onlineCount === 1, 5000, 20);
            await waitFor(() => p2.snapshotCount > snapBeforeClose + 3, 5000, 20);
            assert.equal(p2.closed, false, 'второй клиент не отключён при закрытии сокета первого');
        } finally {
            await bag.cleanup();
        }
    }
);

test(
    'coopGroup по реальному WS: напарники группы спавнятся рядом (< 650 px) на карте с укрытиями, чужая группа обычно, невалидный coopGroup → 1008 до сессии',
    { timeout: 20_000 },
    async () => {
        const bag = new SocketBag();
        try {
            const { server, url } = await startTestServer({ bossCount: 0, zombieCount: 0 }, bag);
            const a = await connectWelcomed(url, { helloOverrides: { coopGroup: 'grp-alpha-000000000001' } }, bag);
            const b = await connectWelcomed(url, { helloOverrides: { coopGroup: 'grp-alpha-000000000001' } }, bag);
            const other = await connectWelcomed(url, { helloOverrides: { coopGroup: 'grp-beta-0000000000002' } }, bag);
            assert.ok(a.id && b.id && other.id && a.id !== b.id && b.id !== other.id);

            const pa = server.world.players.get(a.id!);
            const pb = server.world.players.get(b.id!);
            const po = server.world.players.get(other.id!);
            assert.ok(pa && pb && po);
            const abDist = Math.hypot(pa.body.position.x - pb.body.position.x, pa.body.position.y - pb.body.position.y);
            assert.ok(
                abDist < 650,
                `напарники одной coopGroup спавнятся рядом на полной карте (дистанция ${abDist.toFixed(1)} px)`
            );
            assert.ok(abDist >= 60, 'тела напарников не перекрываются');
            assert.equal(pa.hp, 100);
            assert.equal(pb.hp, 100);
            const otherDist = Math.hypot(
                po.body.position.x - pa.body.position.x,
                po.body.position.y - pa.body.position.y
            );
            assert.ok(
                otherDist > 1000,
                `чужая coopGroup НЕ использует близкий спавн группы (дистанция до A ${otherDist.toFixed(0)} px)`
            );

            // Лимит 4 сессии в группе: 3-й и 4-й встают рядом, 5-й сверх лимита — обычный спавн вдали от группы.
            const c3 = await connectWelcomed(url, { helloOverrides: { coopGroup: 'grp-alpha-000000000001' } }, bag);
            const c4 = await connectWelcomed(url, { helloOverrides: { coopGroup: 'grp-alpha-000000000001' } }, bag);
            const c5 = await connectWelcomed(url, { helloOverrides: { coopGroup: 'grp-alpha-000000000001' } }, bag);
            const pc4 = server.world.players.get(c4.id!)!;
            const pc5 = server.world.players.get(c5.id!)!;
            assert.ok(c3.id && c4.id && c5.id);
            assert.ok(
                Math.hypot(pc4.body.position.x - pa.body.position.x, pc4.body.position.y - pa.body.position.y) < 900,
                '4-й участник группы спавнится рядом'
            );
            const d5 = Math.hypot(pc5.body.position.x - pa.body.position.x, pc5.body.position.y - pa.body.position.y);
            assert.ok(
                d5 > 1000,
                `5-я сессия той же группы сверх лимита спавнится обычно и далеко (${d5.toFixed(0)} px)`
            );
            assert.equal(server.onlineCount, 6, 'созданы ровно 6 сессий (a, b, other, c3, c4, c5)');

            // Плохие форматы coopGroup до сессии закрывают сокет 1008 и не создают сессию (в т.ч. слишком короткий id).
            await Promise.all(
                ['bad group with spaces', 'short-id'].map(async (badGroup) => {
                    const bad = await openTestSocket(
                        url,
                        { onOpenSend: JSON.stringify({ v: 3, type: 'hello', coopGroup: badGroup }) },
                        bag
                    );
                    await waitFor(() => bad.closed, 3000, 20);
                    assert.equal(bad.closeCode, 1008, `coopGroup=${badGroup} → close 1008`);
                })
            );
            assert.equal(server.onlineCount, 6, 'невалидные coopGroup не создали новых сессий');
        } finally {
            await bag.cleanup();
        }
    }
);

test(
    'coopGroup: окно близкого спавна 10 с от первой сессии (resume окно не продлевает), поздний вход группы идёт обычным chooseSpawn',
    { timeout: 20_000 },
    async () => {
        const bag = new SocketBag();
        try {
            const { server, url } = await startTestServer({ bossCount: 0, zombieCount: 0 }, bag);
            const grp = 'grp-window-00000000001';
            const a = await connectWelcomed(url, { helloOverrides: { coopGroup: grp } }, bag);
            const tokA = a.lastWelcome?.sessionToken;
            assert.ok(tokA);
            // Resume той же сессии через 6 с: coopGroupSinceMs и токен меняются по правилам, но начало окна НЕ сдвигается.
            const gs = server as unknown as { simulationTimeMs: number };
            gs.simulationTimeMs += 6_000;
            const aResumed = await connectWelcomed(
                url,
                { sessionToken: tokA, helloOverrides: { coopGroup: grp } },
                bag
            );
            assert.equal(aResumed.id, a.id, 'resume вернул ту же сессию/id');
            // Ещё через 5 с суммарно от первой сессии прошло 11 с > окна 10 с (хотя от resume прошло бы только 5 с).
            gs.simulationTimeMs += 5_000;
            const late = await connectWelcomed(url, { helloOverrides: { coopGroup: grp } }, bag);
            const pa = server.world.players.get(a.id!)!;
            const pl = server.world.players.get(late.id!)!;
            const d = Math.hypot(pl.body.position.x - pa.body.position.x, pl.body.position.y - pa.body.position.y);
            assert.ok(
                d > 1000,
                `через 11 с от первой сессии группы близкий спавн уже закрыт (дистанция ${d.toFixed(0)} px)`
            );
        } finally {
            await bag.cleanup();
        }
    }
);

test(
    'coopGroup респавн по реальному WS: погибший напарник возрождается рядом с живым членом группы в том же playerId; соло — без coopGroup',
    { timeout: 20_000 },
    async () => {
        const bag = new SocketBag();
        try {
            const { server, url } = await startTestServer(
                { bossCount: 0, zombieCount: 0, mapSeed: 42, seed: 12345 },
                bag
            );
            const grp = 'grp-respawn-00000000001';
            const a = await connectWelcomed(url, { helloOverrides: { coopGroup: grp } }, bag);
            const b = await connectWelcomed(url, { helloOverrides: { coopGroup: grp } }, bag);
            const solo = await connectWelcomed(url, {}, bag);
            await waitFor(
                () => a.lastSnapshot !== null && b.lastSnapshot !== null && solo.lastSnapshot !== null,
                5000,
                10
            );

            const spA = server.world.players.get(a.id!)!;
            const spB = server.world.players.get(b.id!)!;
            const spSolo = server.world.players.get(solo.id!)!;
            assert.equal(spA.coopGroup, grp, 'сервер записал coopGroup на ServerPlayer из hello');
            assert.equal(spB.coopGroup, grp, 'у второго напарника та же coopGroup');
            assert.equal(spSolo.coopGroup, undefined, 'у соло без coopGroup поле группы не появляется');

            server.world.damagePlayer(spB, 999, server.simulationTimeMs);
            await waitFor(
                () => b.lastSnapshot?.self.isDead === true && b.lastSnapshot.self.respawnRemainingMs === 0,
                6000,
                20
            );
            const bIdBefore = b.lastSnapshot!.self.id;
            b.sendJson({ v: 3, type: 'respawn' });
            await waitFor(() => b.lastSnapshot?.self.isDead === false, 5000, 20);
            const bSelf = b.lastSnapshot!.self;
            const aPos = spA.body.position;
            assert.equal(bSelf.id, bIdBefore, 'респавн в ту же серверную сессию/персонажа (тот же playerId)');
            const distAB = Math.hypot(bSelf.x - aPos.x, bSelf.y - aPos.y);
            assert.ok(
                distAB <= 1100,
                `по WS напарник возродился рядом с живым членом группы (dist=${distAB.toFixed(1)} <= 1100 px)`
            );
            assert.equal(
                isSpawnAreaFree(
                    bSelf.x,
                    bSelf.y,
                    PLAYER_RADIUS,
                    server.world.nonPlayerObstacleShapes(),
                    server.world.worldSize
                ),
                true,
                'точка респавна напарника не пересекает укрытия'
            );
        } finally {
            await bag.cleanup();
        }
    }
);
