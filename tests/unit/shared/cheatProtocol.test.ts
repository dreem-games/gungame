import assert from 'node:assert/strict';
import test from 'node:test';

import { CHEAT_IDS, createDefaultCheatFlags, isCheatId } from '../../../shared/constants.ts';
import type { CheatFlags } from '../../../shared/constants.ts';
import { PROTOCOL_VERSION, type GameEvent, type SelfState } from '../../../shared/protocol.ts';
import { parseClientCommand, parseServerMessage } from '../../../shared/validators.ts';

test('CHEAT_IDS, isCheatId и createDefaultCheatFlags: 4 ожидаемых id, свежий объект без общих ссылок', () => {
    assert.deepEqual(CHEAT_IDS, ['infiniteAmmo', 'oneShot', 'infiniteStamina', 'invincible']);
    for (const id of CHEAT_IDS) assert.equal(isCheatId(id), true, `валидный id ${id}`);
    for (const bad of [
        'godMode',
        '',
        'infiniteAmmo ',
        '__proto__',
        'toString',
        'constructor',
        1,
        null,
        undefined,
        {}
    ]) {
        assert.equal(isCheatId(bad), false, `невалидный id ${String(bad)}`);
    }
    const a: CheatFlags = createDefaultCheatFlags();
    const b = createDefaultCheatFlags();
    assert.notEqual(a, b, 'каждый вызов возвращает новый объект flags');
    assert.deepEqual(a, { infiniteAmmo: false, oneShot: false, infiniteStamina: false, invincible: false });
    a.oneShot = true;
    assert.equal(b.oneShot, false, 'мутация одного набора флагов не трогает другой');
});

test("parseClientCommand: 'cheat' валиден для всех 4 id и обоих boolean, срезает playerId/targetId/чужие ключи", () => {
    for (const cheat of CHEAT_IDS) {
        for (const enabled of [true, false]) {
            const res = parseClientCommand({ v: PROTOCOL_VERSION, type: 'cheat', cheat, enabled });
            assert.deepEqual(res, { ok: true, command: { type: 'cheat', cheat, enabled } });
            if (res.ok) {
                assert.deepEqual(Object.keys(res.command).toSorted(), ['cheat', 'enabled', 'type']);
            }
            const withExtras = parseClientCommand({
                v: PROTOCOL_VERSION,
                type: 'cheat',
                cheat,
                enabled,
                playerId: 'p999',
                targetId: 'boss',
                cheatId: 'godMode'
            });
            assert.deepEqual(withExtras, { ok: true, command: { type: 'cheat', cheat, enabled } });
        }
    }
});

test("parseClientCommand: 'cheat' строго отклоняет невалидный cheat и не-boolean enabled, чужой v → unsupported-version", () => {
    for (const cheat of ['godMode', '', 'INFINITEAMMO', '__proto__', 0, 1, true, null, undefined, ['oneShot']]) {
        assert.deepEqual(parseClientCommand({ v: PROTOCOL_VERSION, type: 'cheat', cheat, enabled: true }), {
            ok: false,
            reason: 'invalid'
        });
    }
    for (const enabled of [0, 1, -1, 'true', 'false', '', null, undefined, {}, []]) {
        assert.deepEqual(parseClientCommand({ v: PROTOCOL_VERSION, type: 'cheat', cheat: 'oneShot', enabled }), {
            ok: false,
            reason: 'invalid'
        });
    }
    assert.deepEqual(parseClientCommand({ v: PROTOCOL_VERSION, type: 'cheat' }), {
        ok: false,
        reason: 'invalid'
    });
    assert.deepEqual(parseClientCommand({ v: PROTOCOL_VERSION, type: 'cheat', cheat: 'oneShot' }), {
        ok: false,
        reason: 'invalid'
    });
    for (const type of ['cheats', 'setCheat', 'toggleCheat', 'Cheat']) {
        assert.deepEqual(parseClientCommand({ v: PROTOCOL_VERSION, type, cheat: 'oneShot', enabled: true }), {
            ok: false,
            reason: 'invalid'
        });
    }
    for (const v of [undefined, null, 1, 2, 4, 3.5, '3', NaN]) {
        assert.deepEqual(parseClientCommand({ v, type: 'cheat', cheat: 'oneShot', enabled: true }), {
            ok: false,
            reason: 'unsupported-version'
        });
    }
});

test('Протокол v:3 неизменен: базовый self имеет ровно 16 ключей без cheats, PlayerState без cheats, GameEvent ровно 6 типов', () => {
    const baseSelf: SelfState = {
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
    assert.equal(Object.keys(baseSelf).length, 16);
    const sixEvents: GameEvent[] = [
        { type: 'playerShot', playerId: 'p1', weaponId: 'rifle', x: 1000, y: 1000, angle: 0 },
        { type: 'playerDamaged', id: 'p1', damage: 10, x: 1000, y: 1000 },
        { type: 'explosion', id: 'b1', kind: 'barrel', x: 1000, y: 1000, radius: 500 },
        { type: 'zombieAttack', id: 'zombie-1', x: 1000, y: 1000, angle: 0 },
        { type: 'impact', id: 'zombie-1', x: 1000, y: 1000, surface: 'flesh' },
        { type: 'zombieAggro', id: 'zombie-1', x: 1000, y: 1000 }
    ];
    assert.equal(sixEvents.length, 6);
    assert.deepEqual([...new Set(sixEvents.map((e) => e.type))].toSorted(), [
        'explosion',
        'impact',
        'playerDamaged',
        'playerShot',
        'zombieAggro',
        'zombieAttack'
    ]);
    const msg = parseServerMessage({
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: 1,
        serverTimeMs: 16,
        self: { ...baseSelf, cheats: { oneShot: true } },
        players: [{ ...baseSelf, cheats: { oneShot: true } }],
        objects: [],
        removedPlayers: [],
        removedObjects: [],
        events: sixEvents
    });
    assert.ok(msg !== null && msg.type === 'snapshot');
    assert.equal(Object.keys(msg.self).length, 16, 'валидатор срезает неизвестный ключ cheats из self');
    assert.equal('cheats' in msg.self, false);
    assert.equal(Object.keys(msg.players[0]).length, 9, 'PlayerState остаётся 9 ключами без cheats');
    assert.equal('cheats' in msg.players[0], false);
    assert.equal(msg.events.length, 6);
});
