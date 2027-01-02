import assert from 'node:assert/strict';
import test from 'node:test';

import {
    WEAPON_BENCH_COUNT,
    WEAPON_BENCH_HEIGHT,
    WEAPON_BENCH_INTERACT_RANGE,
    WEAPON_BENCH_UPGRADE_MS,
    WEAPON_BENCH_WIDTH
} from '../../../shared/constants.ts';
import { PROTOCOL_VERSION, type ObjectState, type SelfState, type SnapshotMessage } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';
import { WEAPONS } from '../../../shared/weapons.ts';

function makeSelf(): SelfState {
    return {
        id: 'p-self',
        x: 1200,
        y: 1500,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead: false,
        teleportSeq: 0,
        stamina: 100,
        weaponId: 'rifle',
        ammo: WEAPONS.rifle.maxAmmo,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2
    };
}

function makeSnapshot(objects: ObjectState[]): SnapshotMessage {
    return {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: 7,
        serverTimeMs: 1234,
        self: makeSelf(),
        players: [],
        objects,
        removedPlayers: [],
        removedObjects: [],
        events: []
    };
}

test('weaponBench в протоколе и валидаторе: ObjectType принимается в снапшоте, PROTOCOL_VERSION = 3, константы эпика', () => {
    assert.equal(PROTOCOL_VERSION, 3);
    assert.equal(WEAPON_BENCH_WIDTH, 192);
    assert.equal(WEAPON_BENCH_HEIGHT, 120);
    assert.equal(WEAPON_BENCH_COUNT, 1);
    assert.equal(WEAPON_BENCH_UPGRADE_MS, 7000);
    assert.equal(WEAPON_BENCH_INTERACT_RANGE, 200);

    const bench: ObjectState = {
        id: 'weaponBench-129',
        type: 'weaponBench',
        x: 2456.7,
        y: 1890.2,
        vx: 0,
        vy: 0,
        rotation: 0
    };
    const parsed = parseServerMessage(makeSnapshot([bench]));
    assert.ok(parsed !== null && parsed.type === 'snapshot', 'снапшот с weaponBench обязан пройти parseServerMessage');
    assert.equal(parsed.objects.length, 1);
    assert.deepEqual(parsed.objects[0], bench);
    assert.equal(parsed.objects[0].radius, undefined);

    // Alongside a regular bunker, both types are accepted in one snapshot without changing the v3 schema.
    const bunker: ObjectState = { ...bench, id: 'bunker-1', type: 'bunker', rotation: 0.785 };
    const mixed = parseServerMessage(makeSnapshot([bench, bunker]));
    assert.ok(mixed !== null && mixed.type === 'snapshot');
    assert.deepEqual(
        mixed.objects.map((o) => o.type),
        ['weaponBench', 'bunker']
    );
});

test('weaponBench в валидаторе: неизвестные типы weaponBench2/fortress и битые поля отклоняются', () => {
    const bench: ObjectState = {
        id: 'weaponBench-130',
        type: 'weaponBench',
        x: 3000,
        y: 3000,
        vx: 0,
        vy: 0,
        rotation: 0
    };
    for (const badType of ['weaponBench2', 'weaponbench', 'fortress', '']) {
        assert.equal(parseServerMessage(makeSnapshot([{ ...bench, type: badType as ObjectState['type'] }])), null);
    }
    assert.equal(parseServerMessage(makeSnapshot([{ ...bench, x: Number.NaN }])), null);
    assert.equal(parseServerMessage(makeSnapshot([{ ...bench, id: '' }])), null);
});
