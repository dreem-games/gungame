import assert from 'node:assert/strict';
import test from 'node:test';

import { BOSS_MAX_HP } from '../../../shared/constants.ts';
import { PROTOCOL_VERSION } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';
import { UPGRADED_WEAPONS, WEAPON_IDS, WEAPONS, maxWeaponAmmo, weaponSpecFor } from '../../../shared/weapons.ts';
import type { WeaponId } from '../../../shared/weapons.ts';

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

const SELF_BASE_KEYS = [
    'id',
    'x',
    'y',
    'vx',
    'vy',
    'rotation',
    'hp',
    'isDead',
    'teleportSeq',
    'stamina',
    'weaponId',
    'ammo',
    'reloadRemainingMs',
    'switchRemainingMs',
    'respawnRemainingMs',
    'grenadeAmmo'
];

test('UPGRADED_WEAPONS: точные параметры трёх улучшенных стволов, хелперы и неизменность базы', () => {
    assert.equal(PROTOCOL_VERSION, 3);
    assert.deepEqual([...WEAPON_IDS], ['rifle', 'assaultRifle', 'shotgun']);

    // Базовая таблица WEAPONS не изменилась.
    assert.equal(WEAPONS.rifle.damage, 55);
    assert.equal(WEAPONS.assaultRifle.damage, 10);
    assert.equal(WEAPONS.shotgun.damage, 5);
    assert.equal(WEAPONS.rifle.maxAmmo, 5);
    assert.equal(WEAPONS.assaultRifle.maxAmmo, 24);
    assert.equal(WEAPONS.shotgun.maxAmmo, 1);
    assert.equal(WEAPONS.shotgun.pellets, 32);
    assert.equal(WEAPONS.rifle.speedPxPerSec, 3600);
    assert.equal(WEAPONS.assaultRifle.speedPxPerSec, 1800);
    assert.equal(WEAPONS.shotgun.speedPxPerSec, 900);
    assert.equal(WEAPONS.rifle.fireIntervalMs, 1000);
    assert.equal(WEAPONS.assaultRifle.fireIntervalMs, 100);
    assert.equal(WEAPONS.shotgun.fireIntervalMs, 0);
    for (const id of WEAPON_IDS) {
        assert.equal(WEAPONS[id].reloadMs, 2700);
        assert.equal(WEAPONS[id].semiAuto, undefined);
        assert.equal(WEAPONS[id].ricochet, undefined);
    }

    const r = UPGRADED_WEAPONS.rifle;
    assert.equal(r.id, 'rifle');
    assert.equal(r.damage, 120);
    assert.equal(BOSS_MAX_HP / r.damage, 10, 'по боссу 1200 HP ровно 10 попаданий винтовки+ (120) вместо 11');
    assert.equal(r.maxAmmo, 8);
    assert.equal(r.speedPxPerSec, 4500);
    assert.equal(r.fireIntervalMs, 1000);
    assert.equal(r.pellets, 1);
    assert.equal(r.piercing, true);
    assert.equal(r.reloadMs, 2700);
    assert.equal(r.ricochet, true);
    assert.equal(r.semiAuto, undefined);
    assert.equal(r.spreadRad, WEAPONS.rifle.spreadRad);
    assert.equal(r.spreadMode, WEAPONS.rifle.spreadMode);
    assert.equal(r.iconFrame, WEAPONS.rifle.iconFrame);
    assert.equal(r.sound, WEAPONS.rifle.sound);
    assert.equal(r.flashRadius, WEAPONS.rifle.flashRadius);
    assert.equal(r.shakeMs, WEAPONS.rifle.shakeMs);
    assert.equal(r.shakeIntensity, WEAPONS.rifle.shakeIntensity);

    const ar = UPGRADED_WEAPONS.assaultRifle;
    assert.equal(ar.id, 'assaultRifle');
    assert.equal(ar.damage, 12);
    assert.equal(ar.maxAmmo, 42);
    assert.equal(ar.speedPxPerSec, 2250);
    assert.equal(ar.fireIntervalMs, 1000 / 12);
    assert.equal(ar.pellets, 1);
    assert.equal(ar.piercing, false);
    assert.equal(ar.reloadMs, 2700);
    assert.equal(ar.semiAuto, undefined);
    assert.equal(ar.ricochet, undefined);
    assert.equal(ar.spreadRad, WEAPONS.assaultRifle.spreadRad);
    assert.equal(ar.spreadMode, WEAPONS.assaultRifle.spreadMode);
    assert.equal(ar.iconFrame, WEAPONS.assaultRifle.iconFrame);

    const sg = UPGRADED_WEAPONS.shotgun;
    assert.equal(sg.id, 'shotgun');
    assert.equal(sg.damage, 5, 'урон одной дробины дробовика+ остаётся прежним 5');
    assert.equal(sg.pellets, 16);
    assert.equal(sg.maxAmmo, 12);
    assert.equal(sg.speedPxPerSec, 1125);
    assert.deepEqual(sg.speedVariance, [0.8, 1.2]);
    assert.equal(sg.fireIntervalMs, 250);
    assert.equal(sg.semiAuto, true);
    assert.equal(sg.ricochet, undefined);
    assert.equal(sg.piercing, false);
    assert.equal(sg.reloadMs, 2700);
    assert.equal(sg.spreadRad, WEAPONS.shotgun.spreadRad);
    assert.equal(sg.spreadMode, WEAPONS.shotgun.spreadMode);
    assert.equal(sg.iconFrame, WEAPONS.shotgun.iconFrame);

    for (const id of WEAPON_IDS) {
        assert.equal(weaponSpecFor(id, false), WEAPONS[id]);
        assert.equal(weaponSpecFor(id, true), UPGRADED_WEAPONS[id]);
    }
    assert.equal(maxWeaponAmmo('rifle'), 8);
    assert.equal(maxWeaponAmmo('assaultRifle'), 42);
    assert.equal(maxWeaponAmmo('shotgun'), 12);
});

test('parseServerMessage: потолок ammo maxWeaponAmmo (8/42/12), списки улучшений и 16 ключей дефолтного self', () => {
    const cases: Array<[WeaponId, number]> = [
        ['rifle', 8],
        ['assaultRifle', 42],
        ['shotgun', 12]
    ];
    for (const [weaponId, maxAmmo] of cases) {
        const other: WeaponId = weaponId === 'rifle' ? 'shotgun' : 'rifle';
        const ok = parseServerMessage(
            validSnapshot({
                self: validSelf({
                    weaponId,
                    ammo: maxAmmo,
                    upgradedWeaponIds: [weaponId],
                    benchedWeaponIds: [other]
                })
            })
        );
        assert.ok(ok !== null && ok.type === 'snapshot', `принят ${weaponId} с ammo=${maxAmmo}`);
        assert.equal(ok.self.ammo, maxAmmo);
        assert.deepEqual(ok.self.upgradedWeaponIds, [weaponId], 'upgradedWeaponIds не срезан валидатором');
        assert.deepEqual(ok.self.benchedWeaponIds, [other], 'benchedWeaponIds не срезан валидатором');
        assert.equal(
            Object.keys(ok.self).length,
            18,
            '16 базовых ключей + upgradedWeaponIds + benchedWeaponIds в конце'
        );
        assert.deepEqual(Object.keys(ok.self).slice(0, 16), SELF_BASE_KEYS);

        const benchedOnly = parseServerMessage(
            validSnapshot({ self: validSelf({ weaponId, ammo: maxAmmo, benchedWeaponIds: [other] }) })
        );
        assert.ok(benchedOnly !== null && benchedOnly.type === 'snapshot');
        assert.deepEqual(benchedOnly.self.benchedWeaponIds, [other]);
        assert.equal('upgradedWeaponIds' in benchedOnly.self, false);

        assert.equal(
            parseServerMessage(validSnapshot({ self: validSelf({ weaponId, ammo: maxAmmo + 1 }) })),
            null,
            `ammo=${maxAmmo + 1} для ${weaponId} отклоняется`
        );
        assert.equal(parseServerMessage(validSnapshot({ self: validSelf({ weaponId, ammo: -1 }) })), null);
        assert.equal(parseServerMessage(validSnapshot({ self: validSelf({ weaponId, ammo: 1.5 }) })), null);
    }

    const def = parseServerMessage(validSnapshot());
    assert.ok(def !== null && def.type === 'snapshot');
    assert.equal(Object.keys(def.self).length, 16);
    assert.deepEqual(Object.keys(def.self), SELF_BASE_KEYS);
    assert.equal('upgradedWeaponIds' in def.self, false);
    assert.equal('benchedWeaponIds' in def.self, false);

    const emptyLists = parseServerMessage(
        validSnapshot({ self: validSelf({ upgradedWeaponIds: [], benchedWeaponIds: [] }) })
    );
    assert.ok(emptyLists !== null && emptyLists.type === 'snapshot');
    assert.equal('upgradedWeaponIds' in emptyLists.self, false);
    assert.equal('benchedWeaponIds' in emptyLists.self, false);
    assert.equal(Object.keys(emptyLists.self).length, 16);
    assert.deepEqual(Object.keys(emptyLists.self), SELF_BASE_KEYS);

    for (const badList of [
        ['railgun'],
        ['rifle', 'rifle'],
        ['rifle', 'assaultRifle', 'shotgun', 'rifle'],
        [123],
        'rifle',
        null,
        [null]
    ]) {
        assert.equal(
            parseServerMessage(validSnapshot({ self: validSelf({ upgradedWeaponIds: badList }) })),
            null,
            `bad upgradedWeaponIds: ${JSON.stringify(badList)}`
        );
        assert.equal(
            parseServerMessage(validSnapshot({ self: validSelf({ benchedWeaponIds: badList }) })),
            null,
            `bad benchedWeaponIds: ${JSON.stringify(badList)}`
        );
    }
});

test('parseServerMessage: playerShot.upgraded и ObjectState.upgraded/weaponId проходят whitelist строго по правилам', () => {
    const shotBase = { type: 'playerShot', playerId: 'p1', weaponId: 'rifle', x: 10, y: 20, angle: 0.5 };

    const baseSnap = parseServerMessage(validSnapshot({ events: [shotBase] }));
    assert.ok(baseSnap !== null && baseSnap.type === 'snapshot');
    assert.deepEqual(Object.keys(baseSnap.events[0]), ['type', 'playerId', 'weaponId', 'x', 'y', 'angle']);

    const upSnap = parseServerMessage(validSnapshot({ events: [{ ...shotBase, upgraded: true }] }));
    assert.ok(upSnap !== null && upSnap.type === 'snapshot');
    const upEv = upSnap.events[0];
    assert.ok(upEv.type === 'playerShot');
    assert.equal(upEv.upgraded, true, 'upgraded:true доходит до клиента через валидатор');
    assert.deepEqual(Object.keys(upEv), ['type', 'playerId', 'weaponId', 'x', 'y', 'angle', 'upgraded']);

    const falseSnap = parseServerMessage(validSnapshot({ events: [{ ...shotBase, upgraded: false }] }));
    assert.ok(falseSnap !== null && falseSnap.type === 'snapshot');
    assert.equal('upgraded' in falseSnap.events[0], false);

    for (const badUpgraded of ['yes', 1, null, {}]) {
        assert.equal(
            parseServerMessage(validSnapshot({ events: [{ ...shotBase, upgraded: badUpgraded }] })),
            null,
            `playerShot.upgraded=${JSON.stringify(badUpgraded)} отклоняется`
        );
    }

    const bulletBase = { id: 's1', type: 'projectile', x: 10, y: 20, vx: 4500, vy: 0, rotation: 0 };
    const bUp = parseServerMessage(validSnapshot({ objects: [{ ...bulletBase, upgraded: true, weaponId: 'rifle' }] }));
    assert.ok(bUp !== null && bUp.type === 'snapshot');
    const bObj = bUp.objects[0];
    assert.equal(bObj.upgraded, true);
    assert.equal(bObj.weaponId, 'rifle');
    assert.deepEqual(Object.keys(bObj).slice(-2), ['upgraded', 'weaponId']);

    const bFalse = parseServerMessage(
        validSnapshot({ objects: [{ ...bulletBase, upgraded: false, weaponId: 'rifle' }] })
    );
    assert.ok(bFalse !== null && bFalse.type === 'snapshot');
    assert.equal('upgraded' in bFalse.objects[0], false);
    assert.equal('weaponId' in bFalse.objects[0], false);

    const bPlain = parseServerMessage(validSnapshot({ objects: [bulletBase] }));
    assert.ok(bPlain !== null && bPlain.type === 'snapshot');
    assert.deepEqual(Object.keys(bPlain.objects[0]), ['id', 'type', 'x', 'y', 'vx', 'vy', 'rotation']);

    for (const badObj of [
        { ...bulletBase, upgraded: true },
        { ...bulletBase, upgraded: true, weaponId: 'railgun' },
        { ...bulletBase, upgraded: 'yes', weaponId: 'rifle' }
    ]) {
        assert.equal(parseServerMessage(validSnapshot({ objects: [badObj] })), null);
    }

    const boxObj = {
        id: 'box1',
        type: 'box',
        x: 10,
        y: 20,
        vx: 0,
        vy: 0,
        rotation: 0,
        upgraded: true,
        weaponId: 'rifle'
    };
    const boxSnap = parseServerMessage(validSnapshot({ objects: [boxObj] }));
    assert.ok(boxSnap !== null && boxSnap.type === 'snapshot');
    assert.equal('upgraded' in boxSnap.objects[0], false);
    assert.equal('weaponId' in boxSnap.objects[0], false);
});
