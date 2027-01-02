import assert from 'node:assert/strict';
import test from 'node:test';

import { BOSS_ID, EXPLOSION_VISUAL_RADIUS, ZOMBIE_BOSS_FIRE_RADIUS } from '../../../shared/constants.ts';
import { colliderFromState } from '../../../shared/geometry.ts';
import { RemoteInterpolator } from '../../../shared/interpolator.ts';
import { PROTOCOL_VERSION } from '../../../shared/protocol.ts';
import type { ObjectState, PlayerState } from '../../../shared/protocol.ts';
import {
    parseGameEvent,
    parseObjectState,
    parsePlayerState,
    parseSelfState,
    parseServerMessage
} from '../../../shared/validators.ts';

const BASE_BOSS: PlayerState = {
    id: BOSS_ID,
    x: 1500,
    y: 1600,
    vx: 12,
    vy: -8,
    rotation: 0.25,
    hp: 100,
    isDead: false,
    teleportSeq: 3
};

function validSelfInput(extra: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        id: 'p1',
        x: 100,
        y: 200,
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
        ...extra
    };
}

function validSnapshot(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: 1,
        serverTimeMs: 100,
        self: validSelfInput(),
        players: [],
        objects: [],
        removedPlayers: [],
        removedObjects: [],
        events: [],
        ...overrides
    };
}

test('bossKind в PlayerState: zombie на BOSS_ID -> 10 ключей, робот без ключа -> бит-в-бит 9 ключей, self никогда не получает bossKind', () => {
    const robotParsed = parsePlayerState({ ...BASE_BOSS, extra: 1 });
    assert.ok(robotParsed !== null);
    assert.equal(Object.keys(robotParsed).length, 9);
    assert.equal('bossKind' in robotParsed, false);
    assert.equal(JSON.stringify(robotParsed), JSON.stringify(BASE_BOSS));

    const zombieParsed = parsePlayerState({ ...BASE_BOSS, bossKind: 'zombie' });
    assert.ok(zombieParsed !== null);
    assert.equal(Object.keys(zombieParsed).length, 10);
    assert.equal(zombieParsed.bossKind, 'zombie');
    assert.deepEqual(Object.keys(zombieParsed), [...Object.keys(BASE_BOSS), 'bossKind']);

    for (const bad of [
        { id: 'p1', bossKind: 'zombie' },
        { id: BOSS_ID, bossKind: 'robot' },
        { id: BOSS_ID, bossKind: 'alien' },
        { id: BOSS_ID, bossKind: null },
        { id: BOSS_ID, bossKind: true }
    ]) {
        assert.equal(parsePlayerState({ ...BASE_BOSS, ...bad }), null, JSON.stringify(bad));
    }

    // Even a malicious bossKind in self is stripped: basic self retains exactly its original 16 keys.
    const selfParsed = parseSelfState(validSelfInput({ bossKind: 'zombie' }));
    assert.ok(selfParsed !== null);
    assert.equal(Object.keys(selfParsed).length, 16);
    assert.equal('bossKind' in selfParsed, false);

    // Full snapshot round-trip through parseServerMessage(JSON.parse(JSON.stringify(...))).
    const wire = JSON.parse(
        JSON.stringify(validSnapshot({ players: [{ ...BASE_BOSS, bossKind: 'zombie' }] }))
    ) as Record<string, unknown>;
    const parsed = parseServerMessage(wire);
    assert.ok(parsed !== null && parsed.type === 'snapshot');
    assert.equal(Object.keys(parsed.self).length, 16);
    assert.equal('bossKind' in parsed.self, false);
    assert.equal(parsed.players[0]?.bossKind, 'zombie');
    assert.equal(Object.keys(parsed.players[0] ?? {}).length, 10);
});

test("ObjectType 'fire': обязательный radius 0 < r <= 2000, срезает projectile/bench поля, colliderFromState = null", () => {
    const fireObj = {
        id: 'fire-1',
        type: 'fire',
        x: 2000.5,
        y: 2500.25,
        vx: 0,
        vy: 0,
        rotation: 1.234,
        radius: ZOMBIE_BOSS_FIRE_RADIUS,
        upgraded: true,
        weaponId: 'rifle',
        upgrade: { weaponId: 'rifle', upgraded: true }
    };
    const parsed = parseObjectState(fireObj);
    assert.ok(parsed !== null);
    assert.deepEqual(parsed, {
        id: 'fire-1',
        type: 'fire',
        x: 2000.5,
        y: 2500.25,
        vx: 0,
        vy: 0,
        rotation: 1.234,
        radius: ZOMBIE_BOSS_FIRE_RADIUS
    });
    assert.equal(colliderFromState(parsed), null);
    assert.equal(colliderFromState({ id: 'fire-2', type: 'fire', x: 1, y: 2, rotation: 0, radius: 115 }), null);

    for (const bad of [
        { ...fireObj, radius: undefined },
        { ...fireObj, radius: 0 },
        { ...fireObj, radius: -5 },
        { ...fireObj, radius: 2001 },
        { ...fireObj, radius: Number.NaN }
    ]) {
        assert.equal(parseObjectState(bad), null);
        assert.equal(parseServerMessage(validSnapshot({ objects: [bad] })), null);
    }

    const snap = parseServerMessage(validSnapshot({ objects: [fireObj] }));
    assert.ok(snap !== null && snap.type === 'snapshot');
    const asObj: ObjectState = snap.objects[0];
    assert.equal(asObj.type, 'fire');
    assert.equal(asObj.radius, ZOMBIE_BOSS_FIRE_RADIUS);
    assert.equal('upgrade' in asObj, false);
    assert.equal('upgraded' in asObj, false);
});

test("explosion kind 'blood' принимается ровно с 6 ключами, 'nuke' отклоняется, zombieAttack босса валиден, 6 типов GameEvent не выросли", () => {
    const blood = parseGameEvent({
        type: 'explosion',
        id: BOSS_ID,
        kind: 'blood',
        x: 100.1,
        y: 200.2,
        radius: EXPLOSION_VISUAL_RADIUS,
        extra: 'strip-me'
    });
    assert.deepEqual(blood, {
        type: 'explosion',
        id: BOSS_ID,
        kind: 'blood',
        x: 100.1,
        y: 200.2,
        radius: EXPLOSION_VISUAL_RADIUS
    });
    assert.equal(Object.keys(blood ?? {}).length, 6);
    for (const kind of ['barrel', 'oilTank', 'grenade']) {
        assert.notEqual(parseGameEvent({ type: 'explosion', id: 'x', kind, x: 1, y: 2, radius: 100 }), null);
    }
    for (const badKind of ['nuke', 'bloodFire', 'robot']) {
        assert.equal(parseGameEvent({ type: 'explosion', id: 'x', kind: badKind, x: 1, y: 2, radius: 100 }), null);
    }

    const atk = parseGameEvent({ type: 'zombieAttack', id: BOSS_ID, x: 100, y: 200, angle: 0.123, damage: 99 });
    assert.deepEqual(atk, { type: 'zombieAttack', id: BOSS_ID, x: 100, y: 200, angle: 0.123 });
    // No new GameEvent.type values were added: fire/blood are not event types.
    assert.equal(parseGameEvent({ type: 'fire', id: BOSS_ID, x: 1, y: 2 }), null);
    assert.equal(parseGameEvent({ type: 'blood', id: BOSS_ID, x: 1, y: 2, radius: 500 }), null);

    const snap = parseServerMessage(
        validSnapshot({
            events: [
                { type: 'explosion', id: BOSS_ID, kind: 'blood', x: 1, y: 2, radius: EXPLOSION_VISUAL_RADIUS },
                { type: 'zombieAttack', id: BOSS_ID, x: 1, y: 2, angle: 0.5 }
            ]
        })
    );
    assert.ok(snap !== null && snap.type === 'snapshot');
    assert.equal(snap.events.length, 2);
});

test('RemoteInterpolator проносит bossKind только когда он задан, не оставляя ключ undefined у обычных игроков', () => {
    const interp = new RemoteInterpolator();
    const s0 = { ...BASE_BOSS, vx: 0, vy: 0, bossKind: 'zombie' as const };
    const s1 = { ...s0, x: 1700 };
    interp.push(BOSS_ID, 1000, s0);
    interp.push(BOSS_ID, 1100, s1);

    const early = interp.sample(BOSS_ID, 900);
    const mid = interp.sample(BOSS_ID, 1050);
    const late = interp.sample(BOSS_ID, 1120);
    for (const sample of [early, mid, late]) {
        assert.ok(sample !== null);
        assert.equal(sample.bossKind, 'zombie');
        assert.equal(Object.keys(sample).length, 9); // 8 RemoteSample keys + bossKind (the sample does not store id)
    }

    const plain = new RemoteInterpolator();
    plain.push('p2', 1000, {
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead: false,
        teleportSeq: 0,
        bossKind: undefined
    });
    plain.push('p2', 1100, { x: 100, y: 0, vx: 0, vy: 0, rotation: 0, hp: 100, isDead: false, teleportSeq: 0 });
    for (const t of [900, 1050, 1120]) {
        const s = plain.sample('p2', t);
        assert.ok(s !== null);
        assert.equal('bossKind' in s, false);
        assert.equal(Object.keys(s).length, 8);
        assert.deepEqual(s, {
            x: s.x,
            y: s.y,
            vx: s.vx,
            vy: s.vy,
            rotation: s.rotation,
            hp: s.hp,
            isDead: s.isDead,
            teleportSeq: s.teleportSeq
        });
    }
});
