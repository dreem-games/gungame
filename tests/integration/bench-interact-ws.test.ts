import assert from 'node:assert/strict';
import { test } from 'node:test';

import { PLAYER_RADIUS, WEAPON_BENCH_INTERACT_RANGE } from '../../shared/constants.ts';
import { collidersOverlap, makeCircleShape } from '../../shared/geometry.ts';
import type { ObjectState } from '../../shared/protocol.ts';
import { parseServerMessage } from '../../shared/validators.ts';
import { UPGRADED_WEAPONS } from '../../shared/weapons.ts';

import {
    SocketBag,
    connectWelcomed,
    openTestSocket,
    placePlayerAt,
    rawDataToString,
    startTestServer,
    waitFor,
    waitForClose
} from './helpers.ts';
import type { TestClient } from './helpers.ts';

function trackObjects(client: TestClient): Map<string, ObjectState> {
    const map = new Map<string, ObjectState>();
    const apply = (s: TestClient['lastSnapshot']): void => {
        if (!s) return;
        if (s.baseline) {
            const ids = new Set(s.objects.map((o) => o.id));
            for (const id of map.keys()) if (!ids.has(id)) map.delete(id);
        }
        for (const id of s.removedObjects) map.delete(id);
        for (const o of s.objects) map.set(o.id, o);
    };
    for (const s of client.snapshots) apply(s);
    client.snapshotListeners.add(apply);
    return map;
}

test('interact до hello закрывает сокет кодом 1008', { timeout: 10_000 }, async (t) => {
    const bag = new SocketBag();
    t.after(() => bag.cleanup());
    const { url } = await startTestServer({ bossCount: 0 }, bag);

    const raw = await openTestSocket(url, {}, bag);
    raw.sendJson({ v: 3, type: 'interact' });
    const closed = await waitForClose(raw, 3000);
    assert.equal(closed.code, 1008, `ожидался close 1008 до hello, получен ${closed.code}`);
});

test(
    'реальный WS цикл станка: interact валидируется в каждом снимке, игнорирует поддельный benchId, 7 с и забор',
    { timeout: 30_000 },
    async (t) => {
        const bag = new SocketBag();
        t.after(() => bag.cleanup());
        const { server, url } = await startTestServer({ bossCount: 0, mapSeed: 42 }, bag);
        const world = server.world;

        const c = await connectWelcomed(url, {}, bag);
        assert.ok(c.id !== null);
        let rawSnapshots = 0;
        let rawInvalid = 0;
        c.ws.on('message', (data) => {
            try {
                const parsed = parseServerMessage(JSON.parse(rawDataToString(data)));
                if (parsed && parsed.type === 'snapshot') rawSnapshots += 1;
                else if (!parsed) rawInvalid += 1;
            } catch {
                rawInvalid += 1;
            }
        });

        const objects = trackObjects(c);
        const benches = [...world.worldObjects.values()].filter((o) => o.type === 'weaponBench');
        assert.equal(benches.length, 1, 'на реальной карте ровно один станок');
        const bench = benches[0];
        assert.ok(bench !== undefined);
        const bx = bench.body.position.x;
        const by = bench.body.position.y;

        // Свободная точка в радиусе WEAPON_BENCH_INTERACT_RANGE вне тела станка и других коллайдеров.
        const blockers = world.physicalColliderShapes().filter((s) => s.id !== bench.id);
        const candidates = [
            { x: bx - 150, y: by },
            { x: bx + 150, y: by },
            { x: bx, y: by - 125 },
            { x: bx, y: by + 125 },
            { x: bx - 115, y: by - 95 },
            { x: bx + 115, y: by + 95 }
        ];
        const spot = candidates.find(
            (pt) =>
                Math.hypot(pt.x - bx, pt.y - by) <= WEAPON_BENCH_INTERACT_RANGE - 10 &&
                !blockers.some((s) => collidersOverlap(makeCircleShape('spot', pt.x, pt.y, PLAYER_RADIUS + 2), s, 0))
        );
        assert.ok(spot !== undefined, 'найдена свободная точка рядом со станком');
        const p = world.players.get(c.id);
        assert.ok(p !== undefined);
        placePlayerAt(world, p, spot.x, spot.y);

        // Поддельный benchId далёкого программного станка — сервер обязан работать только с ближайшим в радиусе.
        const farBench = world.spawnObject('weaponBench', 4500, 4500, 0);
        assert.ok(Math.hypot(farBench.body.position.x - spot.x, farBench.body.position.y - spot.y) > 1000);

        await waitFor(() => objects.get(bench.id) !== undefined && c.self !== null, 5000, 20);

        c.sendRaw(
            JSON.stringify({ v: 3, type: 'interact', benchId: farBench.id, weaponId: 'shotgun', x: 4500, y: 4500 })
        );

        await waitFor(
            () => {
                const w = c.self?.benchedWeaponIds?.[0];
                const up = objects.get(bench.id)?.upgrade;
                return Boolean(w && up && up.upgraded === false && typeof up.readyAtMs === 'number');
            },
            5000,
            15
        );

        const benchedWeapon = c.self?.benchedWeaponIds?.[0];
        assert.ok(benchedWeapon !== undefined, 'benchedWeaponIds дошёл через валидатор клиента');
        assert.equal(farBench.bench, undefined, 'поддельный далёкий benchId не задействован — farBench пуст');
        const chargingReadyAt = objects.get(bench.id)?.upgrade?.readyAtMs;
        assert.equal(typeof chargingReadyAt, 'number');

        // Повторный interact во время зарядки не меняет readyAtMs.
        c.sendJson({ v: 3, type: 'interact' });
        await waitFor(() => c.snapshotCount >= 20, 3000, 20);
        assert.equal(objects.get(bench.id)?.upgrade?.readyAtMs, chargingReadyAt);

        // switchWeapon на сданный слот сервер игнорирует.
        c.sendJson({ v: 3, type: 'switchWeapon', weaponId: benchedWeapon });
        const snapsBeforeSwitch = c.snapshotCount;
        await waitFor(() => c.snapshotCount >= snapsBeforeSwitch + 3, 2000, 15);
        assert.notEqual(c.self?.weaponId, benchedWeapon, 'серверный self.weaponId не переключился на сданный слот');
        assert.equal(p.selectedWeapon, c.self?.weaponId);

        // Ждём реальную готовность через опрос условия (таймаут 10 с, без слепого sleep).
        await waitFor(() => objects.get(bench.id)?.upgrade?.upgraded === true, 10_000, 25);
        assert.equal(farBench.bench, undefined);

        // Забираем улучшенное оружие обратно тем же interact.
        c.sendJson({ v: 3, type: 'interact' });
        await waitFor(
            () => {
                const s = c.self;
                if (!s) return false;
                return (
                    s.weaponId === benchedWeapon &&
                    (s.upgradedWeaponIds?.includes(benchedWeapon) ?? false) &&
                    s.ammo === UPGRADED_WEAPONS[benchedWeapon].maxAmmo &&
                    !(s.benchedWeaponIds ?? []).includes(benchedWeapon) &&
                    objects.get(bench.id)?.upgrade === undefined
                );
            },
            5000,
            15
        );

        // Ещё несколько кадров: магазин остаётся улучшенным, все сырые снимки проходят валидатор.
        const settledCount = c.snapshotCount;
        await waitFor(() => c.snapshotCount >= settledCount + 5, 3000, 15);
        assert.equal(c.self?.ammo, UPGRADED_WEAPONS[benchedWeapon].maxAmmo);
        assert.equal(c.self?.weaponId, benchedWeapon);
        assert.equal(
            c.parseFailures,
            0,
            `TestClient parseFailures=${c.parseFailures}, rawTypes=${c.rawTypes.slice(-5)}`
        );
        assert.equal(rawInvalid, 0, `сырых кадров отброшено валидатором: ${rawInvalid}`);
        assert.ok(rawSnapshots > 100, `получено достаточно сырых снимков (${rawSnapshots})`);
    }
);
