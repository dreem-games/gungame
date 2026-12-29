import assert from 'node:assert/strict';
import test from 'node:test';

import { GRENADE_AMMO_COUNT, MAX_OBJECTS_PER_SNAPSHOT, MAX_VIEW_RADIUS } from '../../../shared/constants.ts';
import { PROTOCOL_VERSION } from '../../../shared/protocol.ts';
import { mulberry32 } from '../../../shared/rng.ts';
import {
    isServerMessage,
    MAX_PLAYERS_PER_SNAPSHOT,
    parseClientCommand,
    parseClientMessage,
    parseServerMessage
} from '../../../shared/validators.ts';
import {
    isWeaponId,
    maxWeaponAmmo,
    START_WEAPON,
    WEAPON_IDS,
    WEAPONS,
    sampleSpreadRad
} from '../../../shared/weapons.ts';
import type { WeaponId } from '../../../shared/weapons.ts';

const VALID_INPUT = {
    v: 3,
    type: 'input',
    seq: 0,
    moveX: 0,
    moveY: 0,
    aimAngle: 0,
    running: false,
    trigger: false,
    dash: false
};

function validSelf(patch: Record<string, unknown> = {}): Record<string, unknown> {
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
        ...patch
    };
}

function validSnapshot(patch: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: 1,
        serverTimeMs: 100,
        self: validSelf(),
        players: [],
        objects: [],
        removedPlayers: [],
        removedObjects: [],
        events: [],
        ...patch
    };
}

test('WEAPONS: точная таблица характеристик трёх видов оружия и START_WEAPON', () => {
    assert.equal(START_WEAPON, 'rifle');
    assert.deepEqual([...WEAPON_IDS], ['rifle', 'assaultRifle', 'shotgun']);

    const rifle = WEAPONS.rifle;
    assert.equal(rifle.damage, 55);
    assert.equal(rifle.speedPxPerSec, 3600);
    assert.equal(rifle.maxAmmo, 5);
    assert.equal(rifle.fireIntervalMs, 1000);
    assert.equal(rifle.piercing, true);
    assert.equal(rifle.spreadMode, 'uniform');
    assert.equal(rifle.spreadRad, 0.01);
    assert.equal(rifle.pellets, 1);
    assert.equal(rifle.reloadMs, 2700);

    const ar = WEAPONS.assaultRifle;
    assert.equal(ar.damage, 10);
    assert.equal(ar.speedPxPerSec, 1800);
    assert.equal(ar.maxAmmo, 24);
    assert.equal(ar.fireIntervalMs, 100);
    assert.equal(ar.piercing, false);
    assert.equal(ar.spreadMode, 'gaussian');
    assert.equal(ar.spreadRad, 0.035);
    assert.equal(ar.pellets, 1);
    assert.equal(ar.reloadMs, 2700);

    const shotgun = WEAPONS.shotgun;
    assert.equal(shotgun.damage, 5);
    assert.equal(shotgun.speedPxPerSec, 900);
    assert.deepEqual(shotgun.speedVariance, [0.8, 1.2]);
    assert.equal(shotgun.maxAmmo, 1);
    assert.equal(shotgun.fireIntervalMs, 0);
    assert.equal(shotgun.pellets, 32);
    assert.equal(shotgun.piercing, false);
    assert.equal(shotgun.spreadMode, 'gaussian');
    assert.equal(shotgun.spreadRad, 0.1);
    assert.equal(shotgun.reloadMs, 2700);

    assert.equal(isWeaponId('rifle'), true);
    assert.equal(isWeaponId('bazooka'), false);
    assert.equal(isWeaponId(null), false);
});

test('sampleSpreadRad: детерминизм по mulberry32, uniform в [-0.01, 0.01], gaussian в разумных пределах', () => {
    const rngA = mulberry32(42);
    const rngB = mulberry32(42);
    for (let i = 0; i < 1000; i++) {
        assert.equal(sampleSpreadRad(WEAPONS.rifle, rngA), sampleSpreadRad(WEAPONS.rifle, rngB));
    }

    const uniformRng = mulberry32(7);
    let minU = Infinity;
    let maxU = -Infinity;
    for (let i = 0; i < 10_000; i++) {
        const v = sampleSpreadRad(WEAPONS.rifle, uniformRng);
        minU = Math.min(minU, v);
        maxU = Math.max(maxU, v);
        assert.ok(v >= -0.01 && v <= 0.01);
    }
    assert.ok(minU < -0.009 && maxU > 0.009, `uniform range ${minU}..${maxU}`);

    for (const spec of [WEAPONS.assaultRifle, WEAPONS.shotgun]) {
        const rng = mulberry32(123);
        let sum = 0;
        for (let i = 0; i < 10_000; i++) {
            const v = sampleSpreadRad(spec, rng);
            assert.ok(Number.isFinite(v) && Math.abs(v) <= 3 * spec.spreadRad + 1e-12);
            assert.ok(v >= -1 && v <= 1);
            sum += v;
        }
        assert.ok(Math.abs(sum / 10_000) < 0.01, `mean spread=${sum / 10_000}`);
    }
});

test('parseClientCommand: отклоняет не-объекты, неизвестный type и нецелый/чужой v', () => {
    for (const raw of [
        null,
        undefined,
        [],
        [1],
        42,
        'input',
        true,
        {},
        { type: 'unknown', v: 3 },
        { type: 123, v: 3 }
    ]) {
        assert.deepEqual(parseClientCommand(raw), { ok: false, reason: 'invalid' }, `raw=${String(raw)}`);
    }
    for (const type of [
        'hello',
        'input',
        'reload',
        'switchWeapon',
        'respawn',
        'grenadeStart',
        'grenadeEnd',
        'interact'
    ]) {
        for (const v of [undefined, 2, 4, 3.5, '3', NaN, null]) {
            const res = parseClientCommand({ type, v, weaponId: 'rifle' });
            assert.deepEqual(res, { ok: false, reason: 'unsupported-version' }, `type=${type}, v=${String(v)}`);
        }
    }
    // У неизвестного типа даже неправильный v даёт invalid (проверка типа раньше версии).
    assert.deepEqual(parseClientCommand({ type: 'unknown', v: 99 }), { ok: false, reason: 'invalid' });
});

test('parseClientCommand: input отклоняет NaN/Infinity, 1e999 из JSON, не-boolean и viewRadius:null', () => {
    const badPatches: Array<Record<string, unknown>> = [
        { moveX: NaN },
        { moveY: Infinity },
        { moveX: -Infinity },
        { aimAngle: NaN },
        { aimAngle: '0' },
        { trigger: 1 },
        { dash: 'false' },
        { running: 0 },
        { seq: 1.5 },
        { seq: -1 },
        { viewRadius: null },
        { viewRadius: NaN }
    ];
    for (const patch of badPatches) {
        assert.deepEqual(
            parseClientCommand({ ...VALID_INPUT, ...patch }),
            { ok: false, reason: 'invalid' },
            JSON.stringify(patch)
        );
    }

    for (const field of ['moveX', 'moveY', 'aimAngle', 'viewRadius']) {
        const baseJson = JSON.stringify({ ...VALID_INPUT, viewRadius: 1000 });
        const needle = field === 'viewRadius' ? '"viewRadius":1000' : `"${field}":0`;
        const json = baseJson.replace(needle, `"${field}":1e999`);
        assert.ok(json.includes('1e999'));
        const parsed = JSON.parse(json) as Record<string, unknown>;
        assert.equal(Number.isFinite(parsed[field]), false);
        assert.deepEqual(parseClientCommand(parsed), { ok: false, reason: 'invalid' }, `1e999 in ${field}`);
    }
});

test('parseClientCommand: input viewHalfWidth/viewHalfHeight опциональны строго парой, валидируются > 0 и <= MAX_VIEW_RADIUS', () => {
    // Валидная пара сохраняется:
    const okRes = parseClientCommand({ ...VALID_INPUT, viewRadius: 2715, viewHalfWidth: 1280, viewHalfHeight: 720 });
    assert.equal(okRes.ok, true);
    if (okRes.ok && okRes.command.type === 'input') {
        assert.deepEqual(okRes.command, {
            type: 'input',
            seq: 0,
            moveX: 0,
            moveY: 0,
            aimAngle: 0,
            running: false,
            trigger: false,
            dash: false,
            viewRadius: 2715,
            viewHalfWidth: 1280,
            viewHalfHeight: 720
        });
    }

    // Отсутствие обоих полей — ключи в распарсенной команде отсутствуют, объект бит-в-бит прежний:
    const plainRes = parseClientCommand(VALID_INPUT);
    assert.equal(plainRes.ok, true);
    if (plainRes.ok && plainRes.command.type === 'input') {
        assert.equal('viewHalfWidth' in plainRes.command, false);
        assert.equal('viewHalfHeight' in plainRes.command, false);
        assert.deepEqual(plainRes.command, {
            type: 'input',
            seq: VALID_INPUT.seq,
            moveX: 0,
            moveY: 0,
            aimAngle: 0,
            running: false,
            trigger: false,
            dash: false
        });
    }

    // Только одно из двух полей — отклоняется:
    assert.deepEqual(parseClientCommand({ ...VALID_INPUT, viewHalfWidth: 1280 }), { ok: false, reason: 'invalid' });
    assert.deepEqual(parseClientCommand({ ...VALID_INPUT, viewHalfHeight: 720 }), { ok: false, reason: 'invalid' });

    // Невалидные значения любого из полей отклоняют команду целиком:
    for (const bad of [
        Number.NaN,
        Number.POSITIVE_INFINITY,
        Number.NEGATIVE_INFINITY,
        0,
        -10,
        '1280',
        null,
        MAX_VIEW_RADIUS + 1
    ]) {
        assert.deepEqual(
            parseClientCommand({ ...VALID_INPUT, viewHalfWidth: bad, viewHalfHeight: 720 }),
            { ok: false, reason: 'invalid' },
            `bad viewHalfWidth=${String(bad)}`
        );
        assert.deepEqual(
            parseClientCommand({ ...VALID_INPUT, viewHalfWidth: 1280, viewHalfHeight: bad }),
            { ok: false, reason: 'invalid' },
            `bad viewHalfHeight=${String(bad)}`
        );
    }

    const jsonBad = JSON.stringify({ ...VALID_INPUT, viewHalfWidth: 1280, viewHalfHeight: 720 }).replace(
        '"viewHalfWidth":1280',
        '"viewHalfWidth":1e999'
    );
    assert.ok(jsonBad.includes('1e999'));
    assert.deepEqual(parseClientCommand(JSON.parse(jsonBad)), { ok: false, reason: 'invalid' });
});

test('parseClientCommand: нормализация move, канонический aimAngle (-π, π] и срезание лишних полей', () => {
    const res = parseClientCommand({
        ...VALID_INPUT,
        seq: 7,
        moveX: 3,
        moveY: 4,
        aimAngle: -Math.PI,
        damage: 999,
        speed: 99999,
        x: 123,
        y: 456,
        piercing: true,
        weaponId: 'shotgun',
        ammo: 999
    });
    assert.equal(res.ok, true);
    if (!res.ok || res.command.type !== 'input') return;
    assert.ok(Math.abs(res.command.moveX - 0.6) < 1e-12 && Math.abs(res.command.moveY - 0.8) < 1e-12);
    assert.ok(Math.abs(Math.hypot(res.command.moveX, res.command.moveY) - 1) < 1e-12);
    assert.equal(res.command.aimAngle, Math.PI);
    assert.deepEqual(Object.keys(res.command).toSorted(), [
        'aimAngle',
        'dash',
        'moveX',
        'moveY',
        'running',
        'seq',
        'trigger',
        'type'
    ]);

    for (const angle of [3 * Math.PI, -3 * Math.PI, 7.5 * Math.PI, -12.3]) {
        const r = parseClientCommand({ ...VALID_INPUT, aimAngle: angle });
        assert.equal(r.ok, true);
        if (!r.ok || r.command.type !== 'input') continue;
        const a = r.command.aimAngle;
        assert.ok(a > -Math.PI && a <= Math.PI, `canonical angle=${a}`);
        assert.ok(Math.abs(Math.sin(a) - Math.sin(angle)) < 1e-12);
        assert.ok(Math.abs(Math.cos(a) - Math.cos(angle)) < 1e-12);
    }
    const triplePi = parseClientCommand({ ...VALID_INPUT, aimAngle: 3 * Math.PI });
    assert.ok(
        triplePi.ok && triplePi.command.type === 'input' && Math.abs(triplePi.command.aimAngle - Math.PI) < 1e-12
    );
});

test('parseClientCommand: switchWeapon/reload/respawn/hello валидируются по белому списку', () => {
    for (const weaponId of WEAPON_IDS) {
        const r = parseClientCommand({ v: 3, type: 'switchWeapon', weaponId });
        assert.deepEqual(r, { ok: true, command: { type: 'switchWeapon', weaponId } });
    }
    for (const weaponId of ['laser', '', null, 1, undefined]) {
        assert.deepEqual(parseClientCommand({ v: 3, type: 'switchWeapon', weaponId }), {
            ok: false,
            reason: 'invalid'
        });
    }
    assert.deepEqual(parseClientCommand({ v: 3, type: 'reload', extra: 1 }), { ok: true, command: { type: 'reload' } });
    assert.deepEqual(parseClientCommand({ v: 3, type: 'respawn' }), { ok: true, command: { type: 'respawn' } });
    assert.deepEqual(parseClientCommand({ v: 3, type: 'hello' }), { ok: true, command: { type: 'hello' } });
    for (const type of ['grenadeStart', 'grenadeEnd']) {
        assert.deepEqual(
            parseClientCommand({ v: 3, type, power: 999, x: 1, y: 2, angle: 9 }),
            { ok: true, command: { type } },
            `${type} принимает только v/type и срезает клиентские силу и координаты`
        );
        assert.deepEqual(parseClientCommand({ v: 2, type }), { ok: false, reason: 'unsupported-version' });
    }

    for (const token of ['a', 'AbC_09-', 'x'.repeat(64)]) {
        const r = parseClientCommand({ v: 3, type: 'hello', sessionToken: token });
        assert.deepEqual(r, { ok: true, command: { type: 'hello', sessionToken: token } });
    }
    for (const token of ['', 'x'.repeat(65), 'x'.repeat(1_000_000), 'with space', 'bad!char', 123, null]) {
        assert.deepEqual(parseClientCommand({ v: 3, type: 'hello', sessionToken: token }), {
            ok: false,
            reason: 'invalid'
        });
    }
    assert.equal(parseClientMessage({ v: 3, type: 'reload' })?.type, 'reload');
    assert.equal(parseClientMessage({ v: 2, type: 'reload' }), null);
});

test('parseServerMessage: валидные welcome и snapshot принимаются, isServerMessage согласован', () => {
    const welcome = { v: 3, type: 'welcome', id: 'p1', sessionToken: 'tok_123' };
    assert.deepEqual(parseServerMessage(welcome), welcome);
    assert.equal(isServerMessage(welcome), true);
    assert.equal(parseServerMessage({ ...welcome, sessionToken: 'x'.repeat(65) }), null);
    assert.equal(parseServerMessage({ ...welcome, id: '' }), null);

    const snap = validSnapshot();
    const parsed = parseServerMessage(snap);
    assert.ok(parsed !== null && parsed.type === 'snapshot');
    assert.equal(isServerMessage(snap), true);
});

test('parseServerMessage: players:[null], битые players/objects/removed*, не-boolean baseline и tick отклоняются', () => {
    const goodPlayer = validSelf();
    delete goodPlayer.stamina;
    delete goodPlayer.weaponId;
    delete goodPlayer.ammo;
    delete goodPlayer.reloadRemainingMs;
    delete goodPlayer.switchRemainingMs;
    delete goodPlayer.respawnRemainingMs;

    const badSnaps: Array<Record<string, unknown>> = [
        validSnapshot({ players: [null] }),
        validSnapshot({ players: [{ id: 1, x: 'abc' }] }),
        validSnapshot({ players: [{ ...goodPlayer, hp: 120 }] }),
        validSnapshot({ self: null }),
        validSnapshot({ objects: [{ id: 'x', type: 'alien', x: 0, y: 0, vx: 0, vy: 0, rotation: 0 }] }),
        validSnapshot({ objects: [{ id: 'x', type: 'box', x: 0, y: 0, vx: 0, vy: 0, rotation: 0, radius: 0 }] }),
        validSnapshot({ removedObjects: [123] }),
        validSnapshot({ removedPlayers: [null] }),
        validSnapshot({ baseline: 1 }),
        validSnapshot({ baseline: undefined }),
        validSnapshot({ tick: -1 }),
        validSnapshot({ tick: 1.5 }),
        validSnapshot({ v: 2 }),
        validSnapshot({ v: 3.1 }),
        validSnapshot({ type: 'other' }),
        validSnapshot({
            players: Array.from({ length: MAX_PLAYERS_PER_SNAPSHOT + 1 }, () => goodPlayer)
        })
    ];
    const missingBaseline = validSnapshot();
    delete missingBaseline.baseline;
    badSnaps.push(missingBaseline);

    for (const snap of badSnaps) {
        assert.equal(parseServerMessage(snap), null);
        assert.equal(isServerMessage(snap), false);
    }

    // Контроль: goodPlayer сам по себе валиден.
    assert.ok(parseServerMessage(validSnapshot({ players: [goodPlayer] })) !== null);
});

test('parseServerMessage: self проверяет ammo против maxAmmo каждого оружия и все служебные поля', () => {
    for (const weaponId of ['rifle', 'assaultRifle', 'shotgun'] as WeaponId[]) {
        const maxAmmo = maxWeaponAmmo(weaponId);
        assert.ok(parseServerMessage(validSnapshot({ self: validSelf({ weaponId, ammo: maxAmmo }) })) !== null);
        assert.ok(parseServerMessage(validSnapshot({ self: validSelf({ weaponId, ammo: 0 }) })) !== null);
        assert.equal(parseServerMessage(validSnapshot({ self: validSelf({ weaponId, ammo: maxAmmo + 1 }) })), null);
        assert.equal(parseServerMessage(validSnapshot({ self: validSelf({ weaponId, ammo: -1 }) })), null);
        assert.equal(parseServerMessage(validSnapshot({ self: validSelf({ weaponId, ammo: 1.5 }) })), null);
    }
    const noReload = validSelf();
    delete noReload.reloadRemainingMs;
    const noGrenades = validSelf();
    delete noGrenades.grenadeAmmo;
    const badSelfPatches: Array<Record<string, unknown>> = [
        { hp: 101 },
        { hp: -1 },
        { weaponId: 'railgun' },
        { teleportSeq: 1.5 },
        { teleportSeq: -1 },
        { isDead: 'false' },
        { stamina: 101 },
        { stamina: -0.1 },
        { reloadRemainingMs: -1 },
        { switchRemainingMs: -1 },
        { respawnRemainingMs: NaN },
        { grenadeAmmo: -1 },
        { grenadeAmmo: GRENADE_AMMO_COUNT + 1 },
        { grenadeAmmo: 1.5 }
    ];
    for (const patch of badSelfPatches) {
        assert.equal(parseServerMessage(validSnapshot({ self: validSelf(patch) })), null, JSON.stringify(patch));
    }
    assert.equal(parseServerMessage(validSnapshot({ self: noReload })), null);
    assert.equal(parseServerMessage(validSnapshot({ self: noGrenades })), null);
    for (let n = 0; n <= GRENADE_AMMO_COUNT; n++) {
        assert.notEqual(parseServerMessage(validSnapshot({ self: validSelf({ grenadeAmmo: n }) })), null);
    }
});

test('parseServerMessage: принимает 6 типов GameEvent (включая impact 4 поверхностей и zombieAggro) и отклоняет битые', () => {
    const impactEvents = (['flesh', 'metal', 'wood', 'concrete'] as const).map((surface, i) => ({
        type: 'impact',
        id: `t-${surface}`,
        x: 10 + i,
        y: 20 + i,
        surface
    }));
    const goodEvents = [
        { type: 'playerShot', playerId: 'p1', weaponId: 'shotgun', x: 1, y: 2, angle: 0.3 },
        { type: 'playerDamaged', id: 'p1', damage: 10, x: 1, y: 2 },
        { type: 'zombieAttack', id: 'zombie-1', x: 30, y: 40, angle: -0.7 },
        { type: 'zombieAggro', id: 'zombie-2', x: 3100, y: 3200 },
        ...impactEvents,
        { type: 'explosion', id: 'b1', kind: 'oilTank', x: 5, y: 6, radius: 500 },
        { type: 'explosion', id: 'g1', kind: 'grenade', x: 7, y: 8, radius: 400 }
    ];
    const parsed = parseServerMessage(
        validSnapshot({
            events: [...goodEvents, { ...impactEvents[0], id: 'with-extra', extra: 123, damage: 50 }]
        })
    );
    assert.ok(parsed !== null && parsed.type === 'snapshot');
    assert.deepEqual(parsed.events[2], goodEvents[2]);
    assert.deepEqual(parsed.events[3], goodEvents[3]);
    assert.deepEqual(parsed.events[4], impactEvents[0]);
    assert.deepEqual(
        parsed.events[parsed.events.length - 1],
        { ...impactEvents[0], id: 'with-extra' },
        'лишние поля impact срезаются'
    );
    const zombieAggroParsed = parseServerMessage(validSnapshot({ events: [{ ...goodEvents[3], extra: 'noise' }] }));
    assert.ok(zombieAggroParsed !== null && zombieAggroParsed.type === 'snapshot');
    assert.deepEqual(zombieAggroParsed.events[0], goodEvents[3], 'лишние поля zombieAggro срезаются');

    // Опциональный признак пробития винтовкой+ на impact: валидная пара pierce:true + angle сохраняется,
    // angle без pierce:true (и pierce:false) срезается до бит-в-бит прежнего объекта из 5 ключей.
    const pierceParsed = parseServerMessage(
        validSnapshot({
            events: [
                { type: 'impact', id: 'p1', x: 10, y: 20, surface: 'flesh', pierce: true, angle: -0.785, extra: 99 },
                { type: 'impact', id: 'p2', x: 11, y: 21, surface: 'flesh', pierce: false, angle: 1.2 },
                { type: 'impact', id: 'zombie-1', x: 12, y: 22, surface: 'flesh', angle: 0.3 },
                { type: 'impact', id: 'p3', x: 13, y: 23, surface: 'flesh', pierce: false }
            ]
        })
    );
    assert.ok(pierceParsed !== null && pierceParsed.type === 'snapshot');
    assert.deepEqual(pierceParsed.events, [
        { type: 'impact', id: 'p1', x: 10, y: 20, surface: 'flesh', pierce: true, angle: -0.785 },
        { type: 'impact', id: 'p2', x: 11, y: 21, surface: 'flesh' },
        { type: 'impact', id: 'zombie-1', x: 12, y: 22, surface: 'flesh' },
        { type: 'impact', id: 'p3', x: 13, y: 23, surface: 'flesh' }
    ]);
    assert.equal(
        JSON.stringify(pierceParsed.events[1]),
        JSON.stringify({ type: 'impact', id: 'p2', x: 11, y: 21, surface: 'flesh' }),
        'непробивной impact сериализуется бит-в-бит как прежде'
    );

    const badEvents: unknown[][] = [
        [{ type: 'kill', id: 'p1' }],
        [{ ...goodEvents[2], angle: Infinity }],
        [{ ...goodEvents[2], id: '' }],
        [{ type: 'zombieAggro', id: '', x: 1, y: 2 }],
        [{ type: 'zombieAggro', id: 'z1', x: Infinity, y: 2 }],
        [{ type: 'zombieAggro', id: 'z1', x: 1 }],
        [{ type: 'impact', id: 'z1', x: 1, y: 2, surface: 'stone' }],
        [{ type: 'impact', id: 'z1', x: 1, y: 2, surface: 'brick' }],
        [{ type: 'impact', id: 'z1', x: 1, y: 2, surface: 'bunker' }],
        [{ type: 'impact', id: '', x: 1, y: 2, surface: 'flesh' }],
        [{ type: 'impact', id: 'z1', x: Infinity, y: 2, surface: 'metal' }],
        [{ type: 'impact', id: 'z1', x: 1, y: NaN, surface: 'wood' }],
        [{ type: 'impact', id: 'z1', x: 1, y: 2, surface: 'flesh', pierce: 'yes', angle: 0.5 }],
        [{ type: 'impact', id: 'z1', x: 1, y: 2, surface: 'flesh', pierce: 1, angle: 0.5 }],
        [{ type: 'impact', id: 'z1', x: 1, y: 2, surface: 'flesh', pierce: true }],
        [{ type: 'impact', id: 'z1', x: 1, y: 2, surface: 'flesh', pierce: true, angle: NaN }],
        [{ type: 'impact', id: 'z1', x: 1, y: 2, surface: 'flesh', pierce: true, angle: Infinity }],
        [{ type: 'impact', id: 'z1', x: 1, y: 2, surface: 'flesh', pierce: true, angle: '0.5' }],
        [{ type: 'impact', id: 'z1', x: 1, y: 2, surface: 'metal', pierce: true, angle: 0.5 }],
        [{ ...goodEvents[1], damage: Infinity }],
        [{ ...goodEvents[1], damage: -1 }],
        [{ ...goodEvents[8], kind: 'nuke' }],
        [{ ...goodEvents[8], radius: 0 }],
        [{ ...goodEvents[0], weaponId: 'bad' }],
        [{ ...goodEvents[0], x: NaN }],
        [{ foo: 'bar' }],
        [null],
        Array.from({ length: 257 }, () => goodEvents[0])
    ];
    for (const events of badEvents) {
        assert.equal(parseServerMessage(validSnapshot({ events })), null);
    }
});

test('parseServerMessage: массивы 100001+ элементов отклоняются до обхода за <50ms и не мутируют элементы', () => {
    const sentinel: Record<string, unknown> = {};
    const hugePlayers = Array.from({ length: 100_001 }, () => sentinel);
    const hugeObjects = Array.from({ length: 100_000 }, () => sentinel);
    const overCapObjects = Array.from({ length: MAX_OBJECTS_PER_SNAPSHOT + 1 }, () => sentinel);

    const t0 = performance.now();
    const r1 = parseServerMessage(validSnapshot({ players: hugePlayers }));
    const r2 = parseServerMessage(validSnapshot({ objects: hugeObjects }));
    const r3 = parseServerMessage(validSnapshot({ objects: overCapObjects }));
    const elapsed = performance.now() - t0;

    assert.equal(r1, null);
    assert.equal(r2, null);
    assert.equal(r3, null);
    assert.ok(elapsed < 50, `validator took ${elapsed.toFixed(2)}ms`);
    assert.equal(Object.keys(sentinel).length, 0);
    assert.equal(hugePlayers[50_000], sentinel);
    assert.equal(hugePlayers.length, 100_001);
});

test('parseServerMessage/parseClientCommand: экзотические входы (Proxy, циклы, глубокая вложенность) не роняют тест', () => {
    // Циклические ссылки и глубокие массивы не вызывают исключений и всегда отклоняются.
    const cyclic: Record<string, unknown> = { v: 3, type: 'input' };
    cyclic.moveX = cyclic;
    assert.doesNotThrow(() => {
        assert.equal(parseClientCommand(cyclic).ok, false);
    });
    const cyclicSnap = validSnapshot();
    cyclicSnap.self = cyclicSnap;
    assert.doesNotThrow(() => {
        assert.equal(parseServerMessage(cyclicSnap), null);
    });

    let deep: unknown = 1;
    for (let i = 0; i < 50_000; i++) deep = [deep];
    assert.doesNotThrow(() => {
        assert.equal(parseClientCommand(deep).ok, false);
        assert.equal(parseServerMessage(deep), null);
    });

    // Proxy, бросающий в get: парсер обязан либо вернуть null, либо бросить (на проводе JSON.parse Proxy не создаёт).
    const throwingProxy = new Proxy([], {
        get() {
            throw new Error('boom');
        }
    });
    const weirdInputs: unknown[] = [
        validSnapshot({ players: throwingProxy }),
        Object.create(null, { v: { value: 3 }, type: { value: 'snapshot' } })
    ];
    for (const input of weirdInputs) {
        let parsed: unknown = null;
        try {
            parsed = parseServerMessage(input);
        } catch {
            parsed = null;
        }
        assert.equal(parsed, null);
        assert.doesNotThrow(() => parseClientCommand(input));
    }
});

test('parseServerMessage: лишние поля срезаются и не текут в SelfState/PlayerState/сообщение', () => {
    const self = validSelf({ hack: true, admin: 'yes', x: 555 });
    const player = {
        id: 'p2',
        x: 1,
        y: 2,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 80,
        isDead: false,
        teleportSeq: 1,
        damage: 9999,
        isAdmin: true
    };
    const parsed = parseServerMessage(validSnapshot({ self, players: [player], extraTop: 123 }));
    assert.ok(parsed !== null && parsed.type === 'snapshot');
    assert.equal('extraTop' in parsed, false);
    assert.equal('hack' in parsed.self, false);
    assert.equal('admin' in parsed.self, false);
    assert.equal(Object.keys(parsed.self).length, 16);
    assert.equal(parsed.self.x, 555);
    assert.equal(parsed.players.length, 1);
    assert.equal(Object.keys(parsed.players[0]).length, 9);
    assert.equal('damage' in parsed.players[0], false);
    assert.equal('isAdmin' in parsed.players[0], false);
});

test('parseServerMessage: границы координат, скоростей, урона, radius и обязательность radius у лужи/копоти', () => {
    assert.equal(parseServerMessage(validSnapshot({ self: validSelf({ x: 1e9 }) })), null);
    assert.equal(parseServerMessage(validSnapshot({ self: validSelf({ vx: -1e9 }) })), null);
    assert.equal(parseServerMessage(validSnapshot({ self: validSelf({ rotation: 1e12 }) })), null);
    assert.equal(parseServerMessage(validSnapshot({ players: [validSelf({ y: 1e12 })] })), null);
    // Реальные значения мира (0..6144 px, дэш 3000 px/s) принимаются.
    assert.notEqual(
        parseServerMessage(validSnapshot({ self: validSelf({ x: 6144, y: 1, vx: 3000, rotation: 12 }) })),
        null
    );

    const baseObj = { id: 'o1', vx: 0, vy: 0, rotation: 0 };
    // Поддельная огромная/отрицательная/бесконечная область радиуса отвергается.
    assert.equal(
        parseServerMessage(validSnapshot({ objects: [{ ...baseObj, type: 'oilPuddle', x: 10, y: 10, radius: 1e12 }] })),
        null
    );
    assert.equal(
        parseServerMessage(validSnapshot({ objects: [{ ...baseObj, type: 'oilPuddle', x: 10, y: 10 }] })),
        null
    );
    assert.equal(parseServerMessage(validSnapshot({ objects: [{ ...baseObj, type: 'scorch', x: 10, y: 10 }] })), null);
    // Штатные лужа и копоть с серверным radius принимаются, box без radius — тоже.
    assert.notEqual(
        parseServerMessage(validSnapshot({ objects: [{ ...baseObj, type: 'oilPuddle', x: 10, y: 10, radius: 420 }] })),
        null
    );
    assert.notEqual(
        parseServerMessage(validSnapshot({ objects: [{ ...baseObj, type: 'scorch', x: 10, y: 10, radius: 350 }] })),
        null
    );
    assert.notEqual(parseServerMessage(validSnapshot({ objects: [{ ...baseObj, type: 'box', x: 10, y: 10 }] })), null);

    assert.equal(
        parseServerMessage(
            validSnapshot({ events: [{ type: 'explosion', id: 'b1', kind: 'barrel', x: 5, y: 5, radius: 1e9 }] })
        ),
        null
    );
    assert.equal(
        parseServerMessage(
            validSnapshot({ events: [{ type: 'explosion', id: 'b1', kind: 'barrel', x: 1e12, y: 5, radius: 500 }] })
        ),
        null
    );
    assert.equal(
        parseServerMessage(validSnapshot({ events: [{ type: 'playerDamaged', id: 'p1', damage: -1, x: 1, y: 2 }] })),
        null
    );
    assert.equal(
        parseServerMessage(
            validSnapshot({
                events: [{ type: 'playerShot', playerId: 'p1', weaponId: 'rifle', x: 1e12, y: 2, angle: 0 }]
            })
        ),
        null
    );
    assert.notEqual(
        parseServerMessage(
            validSnapshot({ events: [{ type: 'explosion', id: 'b1', kind: 'barrel', x: 5, y: 6, radius: 500 }] })
        ),
        null
    );
});

test('parseServerMessage: ObjectState type grenade принимается без radius и с валидными полями', () => {
    const base = { id: 'g1', type: 'grenade', x: 3000, y: 3000, vx: 120, vy: -40, rotation: 0.7 };
    const parsed = parseServerMessage(validSnapshot({ objects: [base, { ...base, radius: 16 }] }));
    assert.ok(parsed !== null && parsed.type === 'snapshot');
    assert.equal(parsed.objects.length, 2);
    assert.equal(parsed.objects[0].type, 'grenade');
    assert.equal('radius' in parsed.objects[0], false);
    for (const bad of [
        { ...base, vx: Infinity },
        { ...base, id: '' },
        { ...base, type: 'grenade2' }
    ]) {
        assert.equal(parseServerMessage(validSnapshot({ objects: [bad] })), null);
    }
});
