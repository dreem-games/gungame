import assert from 'node:assert/strict';
import test from 'node:test';

import { PROTOCOL_VERSION, type ObjectState, type SelfState, type SnapshotMessage } from '../../../shared/protocol.ts';
import { isServerMessage, parseClientCommand, parseServerMessage } from '../../../shared/validators.ts';

function makeSelf(patch: Partial<SelfState> = {}): SelfState {
    return {
        id: 'p1',
        x: 1000,
        y: 1000,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead: false,
        teleportSeq: 0,
        stamina: 100,
        weaponId: 'rifle',
        ammo: 5,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2,
        ...patch
    };
}

function makeObject(id: string, patch: Partial<ObjectState> = {}): ObjectState {
    return { id, type: 'box', x: 1100, y: 1000, vx: 0, vy: 0, rotation: 0, ...patch };
}

function snapshotWith(objects: ObjectState[], self: SelfState = makeSelf()): SnapshotMessage {
    return {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: 7,
        serverTimeMs: 1234,
        self,
        players: [],
        objects,
        removedPlayers: [],
        removedObjects: [],
        events: []
    };
}

function parsedObjects(snapshot: SnapshotMessage): ObjectState[] {
    const parsed = parseServerMessage(JSON.parse(JSON.stringify(snapshot)));
    assert.ok(parsed !== null && parsed.type === 'snapshot', 'снапшот обязан пройти parseServerMessage');
    return parsed.objects;
}

test("parseClientCommand: 'interact' валиден, срезает benchId/weaponId/x/y, чужая версия → unsupported-version", () => {
    assert.deepEqual(parseClientCommand({ v: 3, type: 'interact' }), { ok: true, command: { type: 'interact' } });
    assert.deepEqual(
        parseClientCommand({
            v: 3,
            type: 'interact',
            benchId: 'weaponBench-999',
            weaponId: 'rifle',
            x: 100,
            y: 200
        }),
        { ok: true, command: { type: 'interact' } }
    );
    for (const v of [2, 1, 4, undefined, null, '3']) {
        assert.deepEqual(
            parseClientCommand({ v, type: 'interact' }),
            { ok: false, reason: 'unsupported-version' },
            `v=${String(v)} → unsupported-version`
        );
    }
});

test('parseObjectState: обе валидные формы upgrade на weaponBench сохраняются чистыми, без depositorId и лишних полей', () => {
    const chargingRaw = {
        ...makeObject('bench-c', { type: 'weaponBench' }),
        upgrade: {
            weaponId: 'assaultRifle',
            upgraded: false,
            readyAtMs: 8123.5,
            depositorId: 'p-secret',
            progress: 0.4
        }
    };
    const zeroReadyRaw = {
        ...makeObject('bench-zero', { type: 'weaponBench' }),
        upgrade: { weaponId: 'rifle', upgraded: false, readyAtMs: 0 }
    };
    const readyRaw = {
        ...makeObject('bench-r', { type: 'weaponBench' }),
        upgrade: { weaponId: 'shotgun', upgraded: true, readyAtMs: 99999 }
    };
    const self = makeSelf({ upgradedWeaponIds: ['rifle'], benchedWeaponIds: ['assaultRifle'] });
    const objects = parsedObjects(snapshotWith([chargingRaw, zeroReadyRaw, readyRaw] as ObjectState[], self));

    assert.deepEqual(objects[0]?.upgrade, { weaponId: 'assaultRifle', upgraded: false, readyAtMs: 8123.5 });
    assert.equal('depositorId' in (objects[0]?.upgrade ?? {}), false, 'depositorId не должен уходить на клиент');
    assert.equal('progress' in (objects[0]?.upgrade ?? {}), false);
    assert.deepEqual(objects[1]?.upgrade, { weaponId: 'rifle', upgraded: false, readyAtMs: 0 });
    assert.deepEqual(objects[2]?.upgrade, { weaponId: 'shotgun', upgraded: true });
    assert.equal('readyAtMs' in (objects[2]?.upgrade ?? {}), false, 'при upgraded=true readyAtMs не копируется');

    const parsed = parseServerMessage(JSON.parse(JSON.stringify(snapshotWith([chargingRaw] as ObjectState[], self))));
    assert.ok(parsed !== null && parsed.type === 'snapshot');
    assert.deepEqual(parsed.self.upgradedWeaponIds, ['rifle']);
    assert.deepEqual(parsed.self.benchedWeaponIds, ['assaultRifle']);
});

test('parseObjectState: пустой weaponBench без upgrade проходит без поля upgrade, box с upgrade срезает upgrade, пули не сломаны', () => {
    const idleBench = makeObject('bench-idle', { type: 'weaponBench' });
    const boxWithUpgrade = makeObject('box-1', { type: 'box' });
    const boxRaw = {
        ...boxWithUpgrade,
        upgrade: { weaponId: 'rifle', upgraded: false, readyAtMs: 500 }
    };
    const bulletRaw = {
        ...makeObject('b-1', { type: 'projectile' }),
        upgraded: true,
        weaponId: 'rifle',
        upgrade: { weaponId: 'rifle', upgraded: true }
    };

    const objects = parsedObjects(snapshotWith([idleBench, boxRaw, bulletRaw] as ObjectState[]));
    assert.equal(objects.length, 3);
    assert.ok(objects[0] !== undefined && !('upgrade' in objects[0]), 'пустой бенч без ключа upgrade');
    assert.ok(objects[1] !== undefined && !('upgrade' in objects[1]), 'на box поле upgrade срезается');
    assert.ok(objects[2] !== undefined && !('upgrade' in objects[2]), 'на projectile поле upgrade срезается');
    assert.equal(objects[2]?.upgraded, true);
    assert.equal(objects[2]?.weaponId, 'rifle');
});

test('parseObjectState: битый upgrade на weaponBench отклоняет весь снапшот (parseServerMessage → null)', () => {
    const invalidUpgrades: unknown[] = [
        null,
        [],
        'ready',
        42,
        {},
        { weaponId: 'laser', upgraded: false, readyAtMs: 100 },
        { weaponId: 'rifle', upgraded: 'false', readyAtMs: 100 },
        { weaponId: 'rifle', upgraded: 1, readyAtMs: 100 },
        { upgraded: false, readyAtMs: 100 },
        { weaponId: 'rifle', upgraded: false },
        { weaponId: 'rifle', upgraded: false, readyAtMs: -1 },
        { weaponId: 'rifle', upgraded: false, readyAtMs: NaN },
        { weaponId: 'rifle', upgraded: false, readyAtMs: Infinity },
        { weaponId: 'rifle', upgraded: false, readyAtMs: '7000' }
    ];
    for (const upgrade of invalidUpgrades) {
        const rawBench = { ...makeObject('bad-bench', { type: 'weaponBench' }), upgrade };
        const msg = JSON.parse(JSON.stringify(snapshotWith([rawBench as ObjectState])));
        // JSON.stringify превращает NaN/Infinity в null — проверяем оба варианта (и сырым объектом без сериализации).
        const directMsg = snapshotWith([rawBench as ObjectState]);
        assert.equal(parseServerMessage(msg), null, `JSON round-trip upgrade=${JSON.stringify(upgrade)}`);
        assert.equal(parseServerMessage(directMsg), null, `direct upgrade=${String(upgrade)}`);
        assert.equal(isServerMessage(directMsg), false);
    }
});
