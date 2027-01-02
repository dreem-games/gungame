import assert from 'node:assert/strict';
import test from 'node:test';

import { RecipientDelta } from '../../../server/delta.ts';
import type { DeltaBuildInput } from '../../../server/delta.ts';
import { World } from '../../../server/World.ts';
import type { ServerPlayer, WorldObject } from '../../../server/World.ts';
import {
    STEP_SECONDS,
    SWITCH_DELAY_MS,
    WEAPON_BENCH_COUNT,
    WEAPON_BENCH_INTERACT_RANGE,
    WEAPON_BENCH_UPGRADE_MS
} from '../../../shared/constants.ts';
import { PROTOCOL_VERSION, type ObjectState, type SelfState, type SnapshotMessage } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';
import { UPGRADED_WEAPONS, type WeaponId } from '../../../shared/weapons.ts';

import { baseInput, makeCleanWorld, placePlayer } from './worldTestUtils.ts';

function slotOf(obj: WorldObject): WorldObject['bench'] {
    return obj.bench;
}

function getBenchState(world: World, id: string): ObjectState {
    const st = world.buildObjectStates().find((o) => o.id === id);
    assert.ok(st !== undefined, `объект ${id} присутствует в buildObjectStates`);
    return st;
}

function placeNearBench(world: World, id: string, bench: WorldObject, dx = -150, dy = 0): ServerPlayer {
    const p = placePlayer(world, id, bench.body.position.x + dx, bench.body.position.y + dy);
    world.applyInput(p, baseInput({ seq: p.lastInputSeq + 1, moveX: 0, moveY: 0, trigger: false }));
    return p;
}

function depositCurrent(world: World, player: ServerPlayer, atMs: number): void {
    world.queueInteract(player);
    assert.equal(player.wantInteract, true, 'queueInteract ставит wantInteract живому подключённому');
    world.step(STEP_SECONDS, atMs);
}

function depositAndFinish(
    world: World,
    player: ServerPlayer,
    bench: WorldObject,
    weaponId: WeaponId,
    startMs: number,
    offsetX = -150
): number {
    placeNearBench(world, player.id, bench, offsetX, 0);
    player.selectedWeapon = weaponId;
    depositCurrent(world, player, startMs);
    const readyAtMs = startMs + WEAPON_BENCH_UPGRADE_MS;
    assert.equal(slotOf(bench)?.weaponId, weaponId, 'сдан ожидаемый тип оружия');
    assert.equal(slotOf(bench)?.readyAtMs, readyAtMs);
    world.step(STEP_SECONDS, readyAtMs);
    assert.equal(slotOf(bench)?.upgraded, true, 'станок дозрел до upgraded=true');
    return readyAtMs;
}

function parseSnapshot(world: World, player: ServerPlayer, nowMs: number): SnapshotMessage {
    const raw = {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: world.tick,
        serverTimeMs: nowMs,
        self: world.buildSelfState(player, nowMs),
        players: world.buildPlayerStates(),
        objects: world.buildObjectStates(),
        removedPlayers: [],
        removedObjects: [],
        events: []
    };
    const parsed = parseServerMessage(JSON.parse(JSON.stringify(raw)));
    assert.ok(parsed !== null && parsed.type === 'snapshot', 'полный снапшот проходит parseServerMessage');
    return parsed;
}

function deltaFrame(
    world: World,
    delta: RecipientDelta,
    player: ServerPlayer,
    nowMs: number
): { objects: ObjectState[]; self: SelfState } {
    const self = world.buildSelfState(player, nowMs);
    const objectStates = world.buildObjectStates();
    const input: DeltaBuildInput = {
        self,
        centerX: player.body.position.x,
        centerY: player.body.position.y,
        radius: player.viewRadius,
        players: world
            .buildPlayerStates()
            .map((p) => ({ id: p.id, state: p, json: JSON.stringify(p), x: p.x, y: p.y })),
        objects: objectStates.map((o) => ({ id: o.id, json: JSON.stringify(o), x: o.x, y: o.y })),
        events: [],
        tick: world.tick,
        serverTimeMs: nowMs
    };
    const built = delta.buildJson(input);
    assert.ok(built !== null);
    delta.commitAfterSend(input);
    const wire = JSON.parse(built.json) as { objects: ObjectState[]; self: SelfState };
    const parsed = parseServerMessage(JSON.parse(built.json));
    assert.ok(parsed !== null, 'дельта-кадр проходит parseServerMessage');
    return wire;
}

test('на реальной карте ровно WEAPON_BENCH_COUNT = 1 станок, spawnObject добавляет дополнительные программно', () => {
    const world = new World({ seed: 42, mapSeed: 42 });
    const benches = [...world.worldObjects.values()].filter((o) => o.type === 'weaponBench');
    assert.equal(WEAPON_BENCH_COUNT, 1);
    assert.equal(benches.length, 1);

    const extra = world.spawnObject('weaponBench', 3000, 3000, 0);
    assert.equal(extra.type, 'weaponBench');
    assert.equal(extra.inWorld, true);
    assert.equal(slotOf(extra), undefined);
});

test('полный цикл rifle: кладка 7 с, инвариантный JSON 7000 мс, no-op в зарядке, забор другим игроком B разблокирует A', () => {
    const world = makeCleanWorld(11);
    const bench = world.spawnObject('weaponBench', 3000, 3000, 0);
    const a = placeNearBench(world, 'A', bench, -150, 0);
    a.selectedWeapon = 'rifle';
    a.ammoByWeapon.rifle = 2;
    world.queueReload(a);
    world.step(STEP_SECONDS, 50);
    assert.ok(a.reloadUntilMs > 0 && a.reloadForWeapon === 'rifle', 'до сдачи шла перезарядка rifle');

    depositCurrent(world, a, 100);
    const readyAtMs = 100 + WEAPON_BENCH_UPGRADE_MS;
    assert.equal(WEAPON_BENCH_UPGRADE_MS, 7000);
    const depSlot = slotOf(bench);
    assert.ok(depSlot !== undefined);
    assert.equal(depSlot.weaponId, 'rifle');
    assert.equal(depSlot.readyAtMs, readyAtMs);
    assert.equal(depSlot.upgraded, false);
    assert.equal(depSlot.depositorId, 'A');
    assert.equal(a.benchedWeapons.has('rifle'), true);
    assert.deepEqual(world.buildSelfState(a, 100).benchedWeaponIds, ['rifle']);
    assert.notEqual(a.selectedWeapon, 'rifle');
    assert.equal(a.selectedWeapon, 'assaultRifle', 'переключило сразу на следующий по кругу доступный');
    assert.equal(a.switchUntilMs, 100 + SWITCH_DELAY_MS);
    assert.equal(a.reloadUntilMs, 0, 'прежний релоад отменён');
    assert.equal(a.reloadForWeapon, null);

    const json0 = JSON.stringify(getBenchState(world, bench.id));

    // Repeated interaction while charging, by either player, is a strict no-op.
    const b = placeNearBench(world, 'B', bench, 150, 0);
    b.selectedWeapon = 'shotgun';
    for (const atMs of [100, 200, 3600]) {
        world.queueInteract(a);
        world.queueInteract(b);
        world.step(STEP_SECONDS, atMs);
        assert.equal(slotOf(bench)?.readyAtMs, readyAtMs);
        assert.equal(slotOf(bench)?.weaponId, 'rifle');
        assert.equal(b.benchedWeapons.size, 0, 'чужое interact в зарядке ничего не кладёт');
        assert.equal(b.upgradedByWeapon.rifle, false, 'раньше времени забрать нельзя');
        assert.equal(a.selectedWeapon, 'assaultRifle');
        assert.equal(JSON.stringify(getBenchState(world, bench.id)), json0, `JSON неизменен на ${atMs} мс`);
    }

    world.step(STEP_SECONDS, readyAtMs - 1);
    assert.equal(slotOf(bench)?.upgraded, false, 'на readyAtMs - 1 (+6999 мс) ещё не готово');
    assert.equal(JSON.stringify(getBenchState(world, bench.id)), json0, 'JSON неизменен на +6999 мс');
    world.step(STEP_SECONDS, readyAtMs - 0.0005);
    assert.equal(slotOf(bench)?.upgraded, false, 'раньше readyAtMs - EPS_MS ещё не готово');

    world.step(STEP_SECONDS, readyAtMs);
    assert.equal(slotOf(bench)?.upgraded, true, 'на readyAtMs (с EPS_MS) готово');
    assert.deepEqual(getBenchState(world, bench.id).upgrade, { weaponId: 'rifle', upgraded: true });

    // A DIFFERENT player B collects it: B gets the rifle upgrade and a full magazine of 8; A's slot is also unlocked.
    b.selectedWeapon = 'shotgun';
    b.ammoByWeapon.rifle = 1;
    b.benchedWeapons.add('assaultRifle'); // another player's locked slot must remain unchanged
    world.queueInteract(b);
    world.step(STEP_SECONDS, readyAtMs + 30);
    assert.equal(slotOf(bench), undefined, 'ящик пуст после забора');
    assert.equal(getBenchState(world, bench.id).upgrade, undefined);
    assert.equal(b.upgradedByWeapon.rifle, true);
    assert.equal(b.ammoByWeapon.rifle, 8);
    assert.equal(b.ammoByWeapon.rifle, UPGRADED_WEAPONS.rifle.maxAmmo);
    assert.equal(b.selectedWeapon, 'rifle');
    assert.equal(b.switchUntilMs, readyAtMs + 30 + SWITCH_DELAY_MS);
    assert.equal(b.benchedWeapons.has('rifle'), false);
    assert.equal(b.benchedWeapons.has('assaultRifle'), true);
    assert.equal(a.benchedWeapons.has('rifle'), false, 'у сдающего A слот rifle разблокирован через depositorId');
    assert.equal(a.upgradedByWeapon.rifle, false, 'A получил разблокировку слота, а не чужое улучшение');

    const aSwitchAt = readyAtMs + 500;
    world.queueSwitchWeapon(a, 'rifle');
    world.step(STEP_SECONDS, aSwitchAt);
    assert.equal(a.selectedWeapon, 'rifle');
});

test('забор, когда базовый W уже в руках и идёт его перезарядка: релоад отменён, магазин 8/42/12 не перезаписывается', () => {
    const cases: Array<[WeaponId, number]> = [
        ['rifle', 8],
        ['assaultRifle', 42],
        ['shotgun', 12]
    ];
    for (const [weaponId, expectedMax] of cases) {
        const world = makeCleanWorld(23);
        const bench = world.spawnObject('weaponBench', 3200, 3100, 0);
        const donor = placeNearBench(world, `donor-${weaponId}`, bench, -150, 0);
        depositAndFinish(world, donor, bench, weaponId, 1000, -150);

        const p = placeNearBench(world, `picker-${weaponId}`, bench, 150, 0);
        p.selectedWeapon = weaponId;
        p.ammoByWeapon[weaponId] = 0;
        world.queueReload(p);
        world.step(STEP_SECONDS, 9000);
        assert.ok(p.reloadUntilMs > 0, `${weaponId}: релоад шёл до забора`);

        world.queueInteract(p);
        const pickAt = 9016;
        world.step(STEP_SECONDS, pickAt);
        assert.equal(p.reloadUntilMs, 0, `${weaponId}: перезарядка отменена при заборе`);
        assert.equal(p.reloadForWeapon, null);
        assert.equal(p.upgradedByWeapon[weaponId], true);
        assert.equal(p.selectedWeapon, weaponId);
        assert.equal(p.ammoByWeapon[weaponId], expectedMax, `${weaponId}: полный улучшенный магазин сразу`);
        assert.equal(p.switchUntilMs, pickAt + SWITCH_DELAY_MS);

        // Many ticks after the original reload deadline: the old timer does not overwrite the magazine with the base capacity.
        for (let k = 1; k <= 200; k++) {
            world.step(STEP_SECONDS, pickAt + k * (1000 / 60));
        }
        assert.equal(p.ammoByWeapon[weaponId], expectedMax, `${weaponId}: магазин не перезаписан базовым позже`);
        assert.equal(p.reloadUntilMs, 0);
        assert.equal(p.upgradedByWeapon[weaponId], true);
    }
});

test('идемпотентность повторного забора улучшенного слота и работа при удалённом сдавшем (depositorId не в players)', () => {
    const world = makeCleanWorld(29);
    const bench = world.spawnObject('weaponBench', 3000, 3000, 0);
    const d1 = placeNearBench(world, 'D1', bench, -150, 0);
    depositAndFinish(world, d1, bench, 'rifle', 100);

    const p = placeNearBench(world, 'P', bench, 150, 0);
    p.upgradedByWeapon.rifle = true;
    p.ammoByWeapon.rifle = 2;
    world.queueInteract(p);
    world.step(STEP_SECONDS, 7200);
    assert.equal(p.upgradedByWeapon.rifle, true);
    assert.equal(p.ammoByWeapon.rifle, 8);
    assert.equal(slotOf(bench), undefined);

    const d2 = placeNearBench(world, 'D2', bench, -150, 0);
    depositAndFinish(world, d2, bench, 'shotgun', 10_000);
    world.removePlayer(d2);
    assert.equal(world.players.has('D2'), false);
    world.queueInteract(p);
    world.step(STEP_SECONDS, 18_000);
    assert.equal(p.upgradedByWeapon.shotgun, true);
    assert.equal(p.ammoByWeapon.shotgun, 12);
    assert.equal(slotOf(bench), undefined);
});

test('запрет класть уже улучшенное и последнее доступное оружие — строгий no-op', () => {
    const world = makeCleanWorld(31);
    const b1 = world.spawnObject('weaponBench', 2000, 3000, 0);
    const b2 = world.spawnObject('weaponBench', 4000, 3000, 0);
    const b3 = world.spawnObject('weaponBench', 5000, 3000, 0);
    const p = placeNearBench(world, 'p', b1, -150, 0);

    p.selectedWeapon = 'rifle';
    p.upgradedByWeapon.rifle = true;
    const selBefore = p.selectedWeapon;
    world.queueInteract(p);
    world.step(STEP_SECONDS, 100);
    assert.equal(b1.bench, undefined, 'улучшенный rifle не принят станком');
    assert.equal(p.selectedWeapon, selBefore);
    assert.equal(p.benchedWeapons.size, 0);
    p.upgradedByWeapon.rifle = false;

    // Deposit the other two slots in separate benches, leaving only rifle available.
    p.selectedWeapon = 'assaultRifle';
    depositCurrent(world, p, 200);
    assert.equal(slotOf(b1)?.weaponId, 'assaultRifle');
    assert.equal(p.selectedWeapon, 'shotgun', 'автопереключение по кругу миновало сданный rifle на shotgun');

    placeNearBench(world, 'p', b2, -150, 0);
    depositCurrent(world, p, 400);
    assert.equal(slotOf(b2)?.weaponId, 'shotgun');
    assert.equal(p.selectedWeapon, 'rifle');
    assert.equal(p.benchedWeapons.size, 2);

    // Depositing the last available weapon at a third empty bench is forbidden; the slot remains selected and available.
    placeNearBench(world, 'p', b3, -150, 0);
    world.queueInteract(p);
    world.step(STEP_SECONDS, 600);
    assert.equal(b3.bench, undefined, 'последний доступный ствол не сдан');
    assert.equal(p.selectedWeapon, 'rifle');
    assert.equal(p.benchedWeapons.has('rifle'), false);
    assert.equal(p.wantInteract, false);
});

test('смена оружия на сданный слот — no-op без отмены релоада; другой доступный переключает; laser и дальность безопасны', () => {
    const world = makeCleanWorld(37);
    const bench = world.spawnObject('weaponBench', 3000, 3000, 0);
    const p = placeNearBench(world, 'p', bench, -150, 0);
    depositCurrent(world, p, 100); // deposited rifle → switched to assaultRifle
    assert.equal(p.selectedWeapon, 'assaultRifle');

    p.ammoByWeapon.assaultRifle = 10;
    world.queueReload(p);
    world.step(STEP_SECONDS, 200);
    assert.ok(p.reloadUntilMs > 0);
    const reloadUntil = p.reloadUntilMs;
    const switchUntil = p.switchUntilMs;

    world.queueSwitchWeapon(p, 'rifle');
    world.step(STEP_SECONDS, 216);
    assert.equal(p.selectedWeapon, 'assaultRifle', 'переключение на сданный rifle отклонено');
    assert.equal(p.reloadUntilMs, reloadUntil, 'активный релоад текущего оружия НЕ отменён');
    assert.equal(p.reloadForWeapon, 'assaultRifle');
    assert.equal(p.switchUntilMs, switchUntil, 'новая задержка смены не выставлена');

    assert.doesNotThrow(() => {
        world.queueSwitchWeapon(p, 'laser' as WeaponId);
        world.step(STEP_SECONDS, 232);
    });
    assert.equal(p.selectedWeapon, 'assaultRifle');
    assert.equal(p.reloadUntilMs, reloadUntil);

    world.queueSwitchWeapon(p, 'shotgun');
    world.step(STEP_SECONDS, 248);
    assert.equal(p.selectedWeapon, 'shotgun');
    assert.equal(p.reloadUntilMs, 0);

    // Outside WEAPON_BENCH_INTERACT_RANGE, interact is a strict no-op (the flag is cleared).
    const farBench = world.spawnObject('weaponBench', 5000, 3000, 0);
    const farP = placePlayer(world, 'far-p', 5000 + WEAPON_BENCH_INTERACT_RANGE + 40, 3000);
    world.queueInteract(farP);
    world.step(STEP_SECONDS, 300);
    assert.equal(farBench.bench, undefined, 'станок дальше 200 px не получает оружие');
    assert.equal(farP.wantInteract, false);

    // At exactly WEAPON_BENCH_INTERACT_RANGE, interaction is available (distance between body and bench centers).
    const edgeP = placePlayer(world, 'edge-p', 5000 - WEAPON_BENCH_INTERACT_RANGE, 3000);
    world.queueInteract(edgeP);
    world.step(STEP_SECONDS, 316);
    assert.ok(slotOf(farBench) !== undefined, 'на границе 200 px interact срабатывает');

    // At equal distances, the lexicographically smaller obj.id wins (both benches manually created, 240 px apart).
    const nb1 = world.spawnObject('weaponBench', 1000, 1000, 0);
    const nb2 = world.spawnObject('weaponBench', 1240, 1000, 0);
    const tieP = placePlayer(world, 'tie-p', 1120, 870); // dist = hypot(120, -130) ≈ 176.6 to both centers, outside OBB (70 clearance on y)
    world.queueInteract(tieP);
    world.step(STEP_SECONDS, 400);
    const expectedFirstId = [nb1.id, nb2.id].toSorted()[0];
    const firstObj = world.worldObjects.get(expectedFirstId);
    assert.ok(firstObj?.bench !== undefined, 'при равной дистанции выбран лексикографически меньший id');
    assert.equal(nb1.id === expectedFirstId ? nb2.bench : nb1.bench, undefined, 'второй равноудалённый пуст');

    // Of two benches, select the nearest rather than the first encountered.
    const nearP = placePlayer(world, 'near-p', 1240, 870);
    world.queueInteract(nearP);
    world.step(STEP_SECONDS, 416);
    assert.ok(slotOf(nb2) !== undefined, 'выбран ближайший второй станок nb2');
    assert.ok(slotOf(nb1) !== undefined);
});

test('устаревший wantInteract при смерти/офлайне сбрасывается и не срабатывает после респавна/реконнекта; мёртвый no-op', () => {
    const world = makeCleanWorld(41);
    const bench = world.spawnObject('weaponBench', 3000, 3000, 0);
    const p = placeNearBench(world, 'p', bench, -150, 0);

    world.queueInteract(p);
    assert.equal(p.wantInteract, true);
    world.setConnected(p, false);
    assert.equal(p.wantInteract, false, 'setConnected(false) сбрасывает wantInteract');
    world.step(STEP_SECONDS, 100);
    world.setConnected(p, true);
    world.applyInput(p, baseInput({ seq: 5 }));
    world.step(STEP_SECONDS, 200);
    assert.equal(slotOf(bench), undefined, 'после реконнекта отложенная кладка сама не срабатывает');

    world.queueInteract(p);
    world.damagePlayer(p, 200, 250);
    assert.equal(p.isDead, true);
    assert.equal(p.wantInteract, false, 'killPlayer сбрасывает wantInteract');
    world.queueInteract(p);
    assert.equal(p.wantInteract, false, 'queueInteract мёртвому не ставит флаг');

    p.wantInteract = true; // even when set manually before processing
    world.step(STEP_SECONDS, 300);
    assert.equal(p.wantInteract, false, 'consumeCommands всегда сбрасывает wantInteract');
    assert.equal(slotOf(bench), undefined, 'мёртвый не кладёт');

    bench.bench = { weaponId: 'rifle', readyAtMs: 100, upgraded: true, depositorId: null };
    p.wantInteract = true;
    world.step(STEP_SECONDS, 400);
    assert.equal(p.upgradedByWeapon.rifle, false, 'мёртвый не забирает');
    assert.ok(slotOf(bench) !== undefined, 'предмет остаётся лежать на станке');

    world.queueRespawn(p);
    world.step(STEP_SECONDS, 3000);
    assert.equal(p.isDead, false, 'респавн исполнен после respawnAtMs');
    assert.equal(p.wantInteract, false);
    assert.equal(p.benchedWeapons.size, 0);
    world.step(STEP_SECONDS, 3100);
    assert.equal(p.upgradedByWeapon.rifle, false, 'после респавна отложенный флаг сам не срабатывает');
});

test('гонка двух игроков в один тик: у готового первый забирает, второй не кладёт; у пустого ровно один предмет', () => {
    const worldA = makeCleanWorld(43);
    const benchReady = worldA.spawnObject('weaponBench', 3000, 3000, 0);
    benchReady.bench = { weaponId: 'rifle', readyAtMs: 10, upgraded: true, depositorId: 'someone-else' };
    const a1 = placeNearBench(worldA, 'a-first', benchReady, -150, 0);
    const b1 = placeNearBench(worldA, 'b-second', benchReady, 150, 0);
    a1.selectedWeapon = 'assaultRifle';
    b1.selectedWeapon = 'shotgun';

    worldA.queueInteract(a1);
    worldA.queueInteract(b1);
    worldA.step(STEP_SECONDS, 100);

    assert.equal(benchReady.bench, undefined, 'после гонки у готового ящик пуст — второй не положил своё');
    const aGot = a1.upgradedByWeapon.rifle;
    const bGot = b1.upgradedByWeapon.rifle;
    assert.notEqual(aGot, bGot, 'улучшенный rifle достался ровно одному игроку');
    assert.equal(a1.benchedWeapons.size + b1.benchedWeapons.size, 0, 'проигравший гонку не сдал своё оружие');
    const winner = aGot ? a1 : b1;
    assert.equal(winner.selectedWeapon, 'rifle');

    const worldB = makeCleanWorld(47);
    const benchEmpty = worldB.spawnObject('weaponBench', 3000, 3000, 0);
    const a2 = placeNearBench(worldB, 'a-first', benchEmpty, -150, 0);
    const b2 = placeNearBench(worldB, 'b-second', benchEmpty, 150, 0);
    a2.selectedWeapon = 'assaultRifle';
    b2.selectedWeapon = 'shotgun';
    worldB.queueInteract(a2);
    worldB.queueInteract(b2);
    worldB.step(STEP_SECONDS, 100);
    assert.ok(slotOf(benchEmpty) !== undefined, 'предмет появился');
    assert.equal(a2.benchedWeapons.size + b2.benchedWeapons.size, 1, 'сдан ровно один слот у одного игрока');
    const expectedWeapon = a2.benchedWeapons.size === 1 ? 'assaultRifle' : 'shotgun';
    assert.equal(slotOf(benchEmpty)?.weaponId, expectedWeapon);
});

test('смерть/респавн/офлайн не удаляют предмет, станок дозревает без сдавшего; респавн даёт базу и 3 доступных слота', () => {
    const world = makeCleanWorld(53);
    const bench = world.spawnObject('weaponBench', 3200, 3000, 0);
    const a = placeNearBench(world, 'A', bench, -150, 0);
    a.selectedWeapon = 'assaultRifle';

    depositCurrent(world, a, 100); // readyAtMs = 7100
    const readyAtMs = 7100;
    assert.equal(a.benchedWeapons.has('assaultRifle'), true);

    world.damagePlayer(a, 200, 500);
    assert.equal(a.isDead, true);
    assert.equal(a.benchedWeapons.has('assaultRifle'), true, 'killPlayer не очищает benchedWeapons');
    world.queueRespawn(a);
    world.step(STEP_SECONDS, 2600);
    assert.equal(a.isDead, false, 'A возродился до готовности предмета');
    assert.deepEqual(a.ammoByWeapon, { rifle: 5, assaultRifle: 24, shotgun: 1 });
    assert.deepEqual(a.upgradedByWeapon, { rifle: false, assaultRifle: false, shotgun: false });
    assert.equal(a.benchedWeapons.size, 0, 'после респавна все 3 слота снова доступны (benchedWeapons пуст)');
    assert.equal(world.buildSelfState(a, 2600).benchedWeaponIds, undefined);
    assert.equal(slotOf(bench)?.weaponId, 'assaultRifle');
    assert.equal(slotOf(bench)?.readyAtMs, readyAtMs, 'readyAtMs не пересчитывается после смерти/респавна');
    assert.equal(slotOf(bench)?.upgraded, false);

    assert.ok(Math.hypot(a.body.position.x - 3200, a.body.position.y - 3000) > WEAPON_BENCH_INTERACT_RANGE);
    world.step(STEP_SECONDS, readyAtMs);
    assert.equal(slotOf(bench)?.upgraded, true, 'таймер дозрел без живого рядом сдавшего');
    assert.equal(slotOf(bench)?.weaponId, 'assaultRifle');

    placeNearBench(world, 'A', bench, -150, 0);
    world.queueInteract(a);
    world.step(STEP_SECONDS, readyAtMs + 100);
    assert.equal(a.upgradedByWeapon.assaultRifle, true);
    assert.equal(a.ammoByWeapon.assaultRifle, 42);
    assert.equal(a.selectedWeapon, 'assaultRifle');
    assert.equal(slotOf(bench), undefined);

    // Offline for 10 s: the item remains, the timer runs, and benchedWeapons persists in the offline player's memory.
    const b = placeNearBench(world, 'B-offline', bench, 150, 0);
    b.selectedWeapon = 'rifle';
    depositCurrent(world, b, 20_000); // readyAtMs = 27000
    world.setConnected(b, false);
    assert.equal(b.inWorld, false);
    for (let t = 20_100; t <= 32_000; t += 1000) {
        world.step(STEP_SECONDS, t);
    }
    assert.equal(slotOf(bench)?.upgraded, true, 'за 10 с офлайна ящик не сбросился, а дозрел');
    assert.equal(b.benchedWeapons.has('rifle'), true, 'в памяти офлайн-сессии флаг слота сохранён');
    world.setConnected(b, true);
    world.step(STEP_SECONDS, 32_100);
    assert.equal(b.benchedWeapons.has('rifle'), true);
});

test('край с 2 ящиками: забрав готовый rifle из ящика 2, A сразу разблокирован; поздний забор из ящика 1 не сбрасывает A', () => {
    const world = makeCleanWorld(59);
    const bench1 = world.spawnObject('weaponBench', 2000, 3000, 0);
    const bench2 = world.spawnObject('weaponBench', 4000, 3000, 0);
    const a = placeNearBench(world, 'A', bench1, -150, 0);

    // First D deposits a rifle in bench 2 (ready earlier), then A deposits their base rifle in bench 1.
    const d = placeNearBench(world, 'D', bench2, -150, 0);
    d.selectedWeapon = 'rifle';
    depositCurrent(world, d, 50); // ready2 = 7050

    a.selectedWeapon = 'rifle';
    depositCurrent(world, a, 100); // ready1 = 7100
    assert.equal(bench1.bench?.weaponId, 'rifle');
    assert.equal(a.benchedWeapons.has('rifle'), true);

    world.step(STEP_SECONDS, 7050);
    assert.equal(bench2.bench?.upgraded, true);
    assert.equal(bench1.bench?.upgraded, false, 'ящик 1 ещё в зарядке на момент забора из ящика 2');

    // A collects the ready rifle+ from bench 2: A's rifle slot is immediately unlocked AND upgraded while their item remains in bench 1.
    placeNearBench(world, 'A', bench2, -150, 0);
    world.queueInteract(a);
    world.step(STEP_SECONDS, 7060);
    assert.equal(a.upgradedByWeapon.rifle, true);
    assert.equal(a.benchedWeapons.has('rifle'), false, 'забор из ящика 2 разблокировал слот rifle у A');
    assert.equal(a.ammoByWeapon.rifle, 8);
    assert.equal(a.selectedWeapon, 'rifle');
    assert.ok(bench1.bench !== undefined, 'предмет A всё ещё лежит/заряжается в ящике 1');
    assert.equal(d.benchedWeapons.has('rifle'), false, 'у сдавшего D ящик 2 тоже снята временная блокировка');

    // Let bench 1 become ready; A spends some ammo, then C collects the item from bench 1.
    world.step(STEP_SECONDS, 7100);
    assert.equal(bench1.bench?.upgraded, true);
    a.ammoByWeapon.rifle = 3;
    const c = placeNearBench(world, 'C', bench1, 150, 0);
    world.queueInteract(c);
    world.step(STEP_SECONDS, 7200);
    assert.equal(c.upgradedByWeapon.rifle, true, 'C получил улучшенный rifle из ящика 1');
    assert.equal(a.upgradedByWeapon.rifle, true, 'флаг улучшения A остался true');
    assert.equal(a.ammoByWeapon.rifle, 3, 'магазин A не сброшен чужим забором');
    assert.equal(a.selectedWeapon, 'rifle', 'выбранное оружие A не изменилось чужим забором');
});

test('P2 из #113: setConnected(false) потребляет незакрытый фронт полуавтомата — после реконнекта 0 фантомных выстрелов', () => {
    const controlWorld = makeCleanWorld(61);
    const shooter = placePlayer(controlWorld, 'shooter', 3000, 3000);
    shooter.selectedWeapon = 'shotgun';
    shooter.upgradedByWeapon.shotgun = true;
    shooter.ammoByWeapon.shotgun = 3;
    controlWorld.applyInput(shooter, baseInput({ seq: 1, trigger: true }));
    controlWorld.step(STEP_SECONDS, 16);
    assert.equal(controlWorld.shotsFired, 1, 'контроль без офлайна: клик shotgun+ даёт 1 выстрел');

    const world = makeCleanWorld(62);
    const p = placePlayer(world, 'p', 3000, 3000);
    p.selectedWeapon = 'shotgun';
    p.upgradedByWeapon.shotgun = true;
    p.ammoByWeapon.shotgun = 3;
    world.applyInput(p, baseInput({ seq: 1, trigger: true }));
    assert.equal(p.triggerPressSeq, 1);
    assert.equal(p.consumedTriggerPressSeq, 0);

    world.setConnected(p, false);
    world.setConnected(p, true);
    world.applyInput(p, baseInput({ seq: 2, trigger: false }));
    world.step(STEP_SECONDS, 16);
    for (let k = 2; k <= 10; k++) world.step(STEP_SECONDS, k * (1000 / 60));

    assert.equal(world.shotsFired, 0, 'фантомный выстрел после реконнекта не произошёл');
    assert.equal(world.projectiles.size, 0);
    assert.equal(p.ammoByWeapon.shotgun, 3);
    assert.equal(p.consumedTriggerPressSeq, p.triggerPressSeq);
});

test('снапшоты и RecipientDelta: upgrade/benchedWeaponIds проходят валидатор, дельта шлёт бенч только 2 раза + забор', () => {
    const world = makeCleanWorld(67);
    const bench = world.spawnObject('weaponBench', 3000, 3000, 0);
    const a = placeNearBench(world, 'A', bench, -150, 0);
    a.selectedWeapon = 'rifle';

    const delta = new RecipientDelta();
    world.step(STEP_SECONDS, 0);
    const idleParsed = parseSnapshot(world, a, 0);
    assert.equal(idleParsed.objects.find((o) => o.id === bench.id)?.upgrade, undefined);
    const idleDelta = deltaFrame(world, delta, a, 0);
    assert.equal(idleDelta.objects.find((o) => o.id === bench.id)?.upgrade, undefined);

    depositCurrent(world, a, 100); // readyAtMs = 7100
    const chargingParsed = parseSnapshot(world, a, 100);
    assert.deepEqual(chargingParsed.self.benchedWeaponIds, ['rifle']);
    assert.deepEqual(chargingParsed.objects.find((o) => o.id === bench.id)?.upgrade, {
        weaponId: 'rifle',
        upgraded: false,
        readyAtMs: 7100
    });

    const depositDelta = deltaFrame(world, delta, a, 116);
    assert.deepEqual(depositDelta.self.benchedWeaponIds, ['rifle']);
    assert.equal(depositDelta.objects.filter((o) => o.id === bench.id).length, 1, 'после кладки ящик пришёл один раз');

    for (const dt of [100, 1000, 3500, 6999]) {
        const t = 100 + dt;
        world.step(STEP_SECONDS, t);
        const full = parseSnapshot(world, a, t);
        assert.deepEqual(full.objects.find((o) => o.id === bench.id)?.upgrade, {
            weaponId: 'rifle',
            upgraded: false,
            readyAtMs: 7100
        });
        assert.deepEqual(full.self.benchedWeaponIds, ['rifle']);
        const d = deltaFrame(world, delta, a, t);
        assert.equal(
            d.objects.some((o) => o.id === bench.id),
            false,
            `на +${dt} мс ящик не попадает в изменившиеся объекты дельты`
        );
    }

    world.step(STEP_SECONDS, 7100);
    const readyFull = parseSnapshot(world, a, 7100);
    assert.deepEqual(readyFull.objects.find((o) => o.id === bench.id)?.upgrade, {
        weaponId: 'rifle',
        upgraded: true
    });
    const readyDelta = deltaFrame(world, delta, a, 7100);
    const readyEntries = readyDelta.objects.filter((o) => o.id === bench.id);
    assert.equal(readyEntries.length, 1, 'на переходе в готовое ящик пришёл ровно один раз');
    assert.deepEqual(readyEntries[0]?.upgrade, { weaponId: 'rifle', upgraded: true });

    world.step(STEP_SECONDS, 7600);
    const stillReadyDelta = deltaFrame(world, delta, a, 7600);
    assert.equal(
        stillReadyDelta.objects.some((o) => o.id === bench.id),
        false,
        'в готовом состоянии бенч не шлётся'
    );

    world.queueInteract(a);
    world.step(STEP_SECONDS, 7700);
    const afterPickFull = parseSnapshot(world, a, 7700);
    assert.equal(afterPickFull.objects.find((o) => o.id === bench.id)?.upgrade, undefined);
    assert.equal(afterPickFull.self.benchedWeaponIds, undefined);
    const pickDelta = deltaFrame(world, delta, a, 7700);
    const pickEntries = pickDelta.objects.filter((o) => o.id === bench.id);
    assert.equal(pickEntries.length, 1, 'после забора пришло одно обновление объекта ящика');
    assert.equal(pickEntries[0]?.upgrade, undefined);
    assert.equal(pickDelta.self.benchedWeaponIds, undefined);
});
