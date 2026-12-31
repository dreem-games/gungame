import assert from 'node:assert/strict';
import test from 'node:test';

import { GRENADE_BOX_HEIGHT, GRENADE_BOX_WIDTH } from '../../../shared/constants.ts';
import { colliderFromRecord, colliderFromState } from '../../../shared/geometry.ts';
import {
    PROTOCOL_VERSION,
    type GameEvent,
    type ObjectState,
    type ObjectType,
    type SelfState,
    type SnapshotMessage
} from '../../../shared/protocol.ts';
import {
    parseClientCommand,
    parseGameEvent,
    parseObjectState,
    parseServerMessage
} from '../../../shared/validators.ts';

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
        teleportSeq: 0,
        stamina: 100,
        weaponId: 'rifle',
        ammo: 5,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2
    };
}

function makeBoxObject(patch: Record<string, unknown> = {}): Record<string, unknown> {
    return { id: 'grenadeBox-130', type: 'grenadeBox', x: 926.3, y: 2006.8, vx: 0, vy: 0, rotation: 0, ...patch };
}

function snapshotWithObjects(objects: unknown[]): SnapshotMessage {
    return {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: 3,
        serverTimeMs: 1000,
        self: makeSelf(),
        players: [],
        objects: objects as ObjectState[],
        removedPlayers: [],
        removedObjects: [],
        events: []
    };
}

function roundTripObject(raw: unknown): ObjectState | null {
    const parsed = parseServerMessage(JSON.parse(JSON.stringify(snapshotWithObjects([raw]))));
    assert.ok(parsed !== null && parsed.type === 'snapshot', 'parseServerMessage обязан принять снимок');
    return parsed.objects[0] ?? null;
}

test('grenadeBox протокол: PROTOCOL_VERSION = 3, 12 ObjectType принимаются, неизвестные типы по-прежнему отклоняются', () => {
    assert.equal(PROTOCOL_VERSION, 3);
    const allTypes: ObjectType[] = [
        'box',
        'bunker',
        'barrel',
        'oilTank',
        'thinWall',
        'projectile',
        'oilPuddle',
        'scorch',
        'grenade',
        'weaponBench',
        'fire',
        'grenadeBox'
    ];
    assert.equal(new Set(allTypes).size, 12);
    for (const type of allTypes) {
        const needsRadius = type === 'oilPuddle' || type === 'scorch' || type === 'fire';
        const raw = {
            id: `o-${type}`,
            type,
            x: 100,
            y: 200,
            vx: 0,
            vy: 0,
            rotation: 0,
            ...(needsRadius ? { radius: 50 } : {})
        };
        const parsed = parseObjectState(raw);
        assert.ok(parsed !== null, `тип ${type} принимается parseObjectState`);
        assert.equal(parsed.type, type);
    }
    for (const bad of ['grenadeBox2', 'grenadebox', 'GrenadeBox', '', 'ammoBox']) {
        assert.equal(parseObjectState({ ...makeBoxObject(), type: bad }), null);
        assert.equal(parseServerMessage(snapshotWithObjects([{ ...makeBoxObject(), type: bad }])), null);
    }
});

test('parseObjectState: grenadeBox без supply проходит без ключа; валидный supply сохраняется чистым, лишние ключи внутри срезаются', () => {
    const idle = roundTripObject(makeBoxObject());
    assert.ok(idle !== null);
    assert.equal(idle.type, 'grenadeBox');
    assert.equal('supply' in idle, false, 'у готового ящика ключа supply нет');
    assert.deepEqual(Object.keys(idle).toSorted(), ['id', 'rotation', 'type', 'vx', 'vy', 'x', 'y']);

    const cd = roundTripObject(makeBoxObject({ supply: { readyAtMs: 12345 } }));
    assert.deepEqual(cd, { ...idle, supply: { readyAtMs: 12345 } });

    const zero = parseObjectState(
        makeBoxObject({ supply: { readyAtMs: 0, depositorId: 'p9', upgraded: true, extra: 1 } })
    );
    assert.deepEqual(zero?.supply, { readyAtMs: 0 });
    assert.equal(zero !== null && 'depositorId' in zero.supply!, false);
});

test('parseObjectState / parseServerMessage: битый supply на grenadeBox отклоняет объект и весь снапшот целиком', () => {
    const badSupplies: unknown[] = [
        {},
        { readyAtMs: -1 },
        { readyAtMs: Number.NaN },
        { readyAtMs: Number.POSITIVE_INFINITY },
        { readyAtMs: Number.NEGATIVE_INFINITY },
        { readyAtMs: '20000' },
        { readyAtMs: null },
        { readyAtMs: true },
        null,
        42,
        'cooldown',
        []
    ];
    for (const supply of badSupplies) {
        const obj = makeBoxObject({ supply });
        assert.equal(
            parseObjectState(obj),
            null,
            `parseObjectState должен отклонить supply=${String(JSON.stringify(supply))}`
        );
        assert.equal(parseServerMessage(snapshotWithObjects([obj])), null, 'битый supply отклоняет весь снапшот');
    }
    // NaN/Infinity в чистом объекте (не через JSON, где они стали бы null) тоже отклоняются parseServerMessage напрямую.
    for (const badNum of [Number.NaN, Number.POSITIVE_INFINITY]) {
        assert.equal(parseServerMessage(snapshotWithObjects([makeBoxObject({ supply: { readyAtMs: badNum } })])), null);
    }
});

test('parseObjectState: supply на всех других 11 типах объектов срезается, их JSON остаётся бит-в-бит прежним', () => {
    const others: ObjectType[] = [
        'box',
        'bunker',
        'barrel',
        'oilTank',
        'thinWall',
        'projectile',
        'oilPuddle',
        'scorch',
        'grenade',
        'weaponBench',
        'fire'
    ];
    for (const type of others) {
        const needsRadius = type === 'oilPuddle' || type === 'scorch' || type === 'fire';
        const base: Record<string, unknown> = {
            id: `id-${type}`,
            type,
            x: 1000,
            y: 2000,
            vx: 0,
            vy: 0,
            rotation: 0,
            ...(needsRadius ? { radius: 115 } : {})
        };
        const withSupply = parseObjectState({ ...base, supply: { readyAtMs: 55555 } });
        assert.ok(withSupply !== null);
        assert.equal('supply' in withSupply, false, `у ${type} supply срезается`);
        assert.equal(
            JSON.stringify(withSupply),
            JSON.stringify(parseObjectState(base)),
            `${type}: JSON бит-в-бит прежний`
        );
    }
});

test('протокол не вырос новыми командами/событиями: interact прежний, GameEvent ровно 6 типов, self/PlayerState ключи прежние', () => {
    assert.deepEqual(parseClientCommand({ v: 3, type: 'interact', benchId: 'x', boxId: 'y' }), {
        ok: true,
        command: { type: 'interact' }
    });
    const events: GameEvent[] = [
        { type: 'playerShot', playerId: 'p1', weaponId: 'rifle', x: 1, y: 2, angle: 0 },
        { type: 'playerDamaged', id: 'p1', damage: 10, x: 1, y: 2 },
        { type: 'explosion', id: 'b1', kind: 'barrel', x: 1, y: 2, radius: 300 },
        { type: 'zombieAttack', id: 'zombie-1', x: 1, y: 2, angle: 0 },
        { type: 'zombieAggro', id: 'zombie-1', x: 1, y: 2 },
        { type: 'impact', id: 'b1', x: 1, y: 2, surface: 'metal' }
    ];
    for (const ev of events) assert.deepEqual(parseGameEvent(ev), ev);
    assert.equal(parseGameEvent({ type: 'grenadeSupply', id: 'grenadeBox-130' }), null);
});

test('impact с surface metal и id grenadeBox проходит без damage/pierce (damage срезается валидатором на не-flesh/не-boss)', () => {
    const clean = parseGameEvent({ type: 'impact', id: 'grenadeBox-130', x: 10, y: 20, surface: 'metal' });
    assert.deepEqual(clean, { type: 'impact', id: 'grenadeBox-130', x: 10, y: 20, surface: 'metal' });
    const withDamage = parseGameEvent({
        type: 'impact',
        id: 'grenadeBox-130',
        x: 10,
        y: 20,
        surface: 'metal',
        damage: 55
    });
    assert.deepEqual(
        withDamage,
        clean,
        'валидатор сохраняет damage только у flesh BOSS_ID — у grenadeBox metal он срезан'
    );
});

test('colliderFromState и colliderFromRecord для grenadeBox возвращают OBB 56×38 с углом записи, лазерные укрытия совпадают', () => {
    const s = colliderFromState({ id: 'gb1', type: 'grenadeBox', x: 1000, y: 2000, rotation: 0.5 });
    assert.ok(s !== null && s.kind === 'box');
    assert.equal(s.halfW, GRENADE_BOX_WIDTH / 2);
    assert.equal(s.halfH, GRENADE_BOX_HEIGHT / 2);
    assert.equal(s.angle, 0.5);
    assert.equal(s.x, 1000);
    assert.equal(s.y, 2000);
    const r = colliderFromRecord({ id: 'gb1', type: 'grenadeBox', x: 1000, y: 2000, angle: 0.5 });
    assert.deepEqual(r, s);
    assert.equal(colliderFromState({ id: 'f', type: 'fire', x: 0, y: 0, rotation: 0 }), null);
});
