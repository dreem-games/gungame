import assert from 'node:assert/strict';
import test from 'node:test';

import Matter from 'matter-js';

import { RecipientDelta } from '../../../server/delta.ts';
import type { DeltaBuildInput } from '../../../server/delta.ts';
import { World } from '../../../server/World.ts';
import type { ServerBoss, ServerPlayer } from '../../../server/World.ts';
import { createZombieBossAiState, stepZombieBossAi } from '../../../server/zombieBossAi.ts';
import type { ZombieBossAiInput } from '../../../server/zombieBossAi.ts';
import {
    BOSS_ID,
    BOSS_MAX_HP,
    BOSS_RESPAWN_MS,
    EXPLOSION_VISUAL_RADIUS,
    IMPACT_EVENTS_MAX_PER_TICK,
    MAX_EVENTS_PER_SNAPSHOT,
    MAX_VIEW_RADIUS,
    STEP_MS,
    STEP_SECONDS,
    WORLD_SIZE,
    ZB_BULL_HIT_DAMAGE,
    ZB_DEATH_BURN_MS,
    ZB_LUNGE_DAMAGE,
    ZB_MELEE_DAMAGE,
    ZB_MELEE_STEP_MS,
    ZB_MELEE_STEP_SPEED,
    ZB_MELEE_SWING_MS,
    ZB_MELEE_WINDUP_MS,
    ZOMBIE_BOSS_MAX_HP,
    enemyHpMultiplierForPlayers
} from '../../../shared/constants.ts';
import { makeBoxShape, muzzlePosition } from '../../../shared/geometry.ts';
import { canonicalAngle } from '../../../shared/movement.ts';
import type { BossAttackKind, GameEvent, ImpactEvent, SnapshotMessage } from '../../../shared/protocol.ts';
import { PROTOCOL_VERSION } from '../../../shared/protocol.ts';
import { mulberry32 } from '../../../shared/rng.ts';
import { parseGameEvent, parsePlayerState, parseServerMessage } from '../../../shared/validators.ts';
import { UPGRADED_WEAPONS, WEAPONS, type WeaponId } from '../../../shared/weapons.ts';

import {
    baseInput,
    connectedPlayerCount,
    countBodyInEngine,
    expectedEnemyMaxHp,
    injectBullet,
    placePlayer
} from './worldTestUtils.ts';

const ALL_BOSS_ATTACK_KINDS: readonly BossAttackKind[] = ['jabL', 'jabR', 'hookL', 'hookR', 'lunge', 'bull'];

function validSelfInput(): Record<string, unknown> {
    return {
        id: 'p-self',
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
        grenadeAmmo: 2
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

function makeWorld(zombieCount = 0): World {
    const world = new World({ seed: 7, mapSeed: 42, bossCount: 1, zombieCount });
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
    world.drainEvents();
    return world;
}

function pin(body: Matter.Body, x: number, y: number): void {
    Matter.Body.setPosition(body, { x, y });
    Matter.Body.setVelocity(body, { x: 0, y: 0 });
    body.force.x = 0;
    body.force.y = 0;
}

function spawnZombieBossAt(world: World, x: number, y: number, hpRatio = 1): ServerBoss {
    const boss = world.boss;
    assert.ok(boss, 'мир создан с bossCount: 1');
    boss.kind = 'zombie';
    if (!boss.inWorld) {
        Matter.Composite.add(world.engine.world, boss.body);
        boss.inWorld = true;
    }
    boss.everSpawned = true;
    pin(boss.body, x, y);
    Matter.Body.setAngle(boss.body, 0);
    boss.knockback = { x: 0, y: 0 };
    boss.zbDeathExplodeAtMs = 0;
    boss.hp = ZOMBIE_BOSS_MAX_HP * enemyHpMultiplierForPlayers(connectedPlayerCount(world)) * hpRatio;
    boss.zbAi = createZombieBossAiState(world.lastNowMs, x, y);
    boss.teleportSeq += 1;
    world.drainEvents();
    return boss;
}

function isBulletBossStrikeImpact(ev: GameEvent): ev is ImpactEvent {
    return ev.type === 'impact' && ev.id === BOSS_ID && ev.surface === 'flesh' && !('damage' in ev);
}

function aimFromTo(sx: number, sy: number, tx: number, ty: number): number {
    let angle = Math.atan2(ty - sy, tx - sx);
    for (let k = 0; k < 6; k++) {
        const mz = muzzlePosition(sx, sy, angle);
        angle = Math.atan2(ty - mz.y, tx - mz.x);
    }
    return canonicalAngle(angle);
}

// --- 1. Protocol v:3 and validators ---

test('zombieAttack: attackKind whitelist на BOSS_ID (6 ключей), срезание на других id, отказ невалидного, 5 ключей без поля', () => {
    assert.equal(PROTOCOL_VERSION, 3);

    for (const kind of ALL_BOSS_ATTACK_KINDS) {
        const raw = { type: 'zombieAttack', id: BOSS_ID, x: 100, y: 200, angle: 0.5, attackKind: kind };
        const parsed = parseGameEvent(raw);
        assert.deepEqual(parsed, raw);
        assert.deepEqual(Object.keys(parsed ?? {}), ['type', 'id', 'x', 'y', 'angle', 'attackKind']);
        const snap = parseServerMessage(validSnapshot({ events: [raw] }));
        assert.ok(snap !== null && snap.type === 'snapshot');
        assert.deepEqual(snap.events[0], raw);
    }

    for (const bad of ['foo', 1, null, {}, true]) {
        const raw = { type: 'zombieAttack', id: BOSS_ID, x: 1, y: 2, angle: 0, attackKind: bad };
        assert.equal(parseGameEvent(raw), null, `attackKind=${String(bad)} отклонён`);
        assert.equal(
            parseServerMessage(validSnapshot({ events: [raw] })),
            null,
            'снимок с битым attackKind отклонён целиком'
        );
    }

    // On a normal zombie, valid attackKind is stripped to the same 5 keys; invalid values are still rejected.
    const ordinary = parseGameEvent({
        type: 'zombieAttack',
        id: 'zombie-1',
        x: 10,
        y: 20,
        angle: -0.3,
        attackKind: 'hookL'
    });
    assert.deepEqual(ordinary, { type: 'zombieAttack', id: 'zombie-1', x: 10, y: 20, angle: -0.3 });
    assert.equal(Object.keys(ordinary ?? {}).length, 5);
    assert.equal(
        parseGameEvent({ type: 'zombieAttack', id: 'zombie-1', x: 1, y: 2, angle: 0, attackKind: 'foo' }),
        null
    );

    const bossPlain = { type: 'zombieAttack', id: BOSS_ID, x: 100, y: 200, angle: 0.5 };
    const bossPlainParsed = parseGameEvent(bossPlain);
    assert.equal(JSON.stringify(bossPlainParsed), JSON.stringify(bossPlain));
});

test('impact: damage только на BOSS_ID+flesh, валидация числа, обычный impact/pierce бит-в-бит прежние', () => {
    const bossHit = { type: 'impact', id: BOSS_ID, x: 10.5, y: 20.25, surface: 'flesh', damage: 10 };
    const bossParsed = parseGameEvent(bossHit);
    assert.deepEqual(bossParsed, bossHit);
    assert.equal(Object.keys(bossParsed ?? {}).length, 6);

    const snap = parseServerMessage(validSnapshot({ events: [bossHit] }));
    assert.ok(snap !== null && snap.type === 'snapshot');
    assert.deepEqual(snap.events[0], bossHit);

    for (const stripCase of [
        { type: 'impact', id: BOSS_ID, x: 1, y: 2, surface: 'metal', damage: 55 },
        { type: 'impact', id: 'p1', x: 1, y: 2, surface: 'flesh', damage: 55 },
        { type: 'impact', id: 'zombie-1', x: 1, y: 2, surface: 'flesh', damage: 55 },
        { type: 'impact', id: BOSS_ID, x: 1, y: 2, surface: 'concrete', damage: 55 },
        { type: 'impact', id: BOSS_ID, x: 1, y: 2, surface: 'wood', damage: 55 },
        { type: 'impact', id: 'p2', x: 1, y: 2, surface: 'flesh', pierce: true, angle: 0.3, damage: 120 }
    ]) {
        const parsed = parseGameEvent(stripCase);
        assert.ok(parsed !== null && parsed.type === 'impact');
        assert.equal('damage' in parsed, false, `damage срезан: ${JSON.stringify(stripCase)}`);
    }

    const plain = { type: 'impact', id: BOSS_ID, x: 3, y: 4, surface: 'flesh' };
    assert.equal(JSON.stringify(parseGameEvent(plain)), JSON.stringify(plain));
    const pierce = { type: 'impact', id: 'p1', x: 3, y: 4, surface: 'flesh', pierce: true, angle: -0.5 };
    assert.deepEqual(parseGameEvent(pierce), pierce);
    assert.equal(Object.keys(parseGameEvent(pierce) ?? {}).length, 7);

    for (const badDamage of [0, -5, Number.NaN, Number.POSITIVE_INFINITY, '10', 100_001, null]) {
        const raw = { type: 'impact', id: BOSS_ID, x: 1, y: 2, surface: 'flesh', damage: badDamage };
        assert.equal(parseGameEvent(raw), null, `damage=${String(badDamage)} отклонён`);
        assert.equal(parseServerMessage(validSnapshot({ events: [raw] })), null);
    }
    // Invalid damage is also rejected in the pierce branch, even if surface/id would allow stripping it.
    assert.equal(
        parseGameEvent({
            type: 'impact',
            id: 'p1',
            x: 1,
            y: 2,
            surface: 'flesh',
            pierce: true,
            angle: 0.2,
            damage: -1
        }),
        null
    );
});

test('explosion: angle сохраняется только у kind blood, невалидный angle отклоняется, остальные kind прежние', () => {
    const blood = { type: 'explosion', id: BOSS_ID, kind: 'blood', x: 10, y: 20, radius: 500, angle: -1.234 };
    const bloodParsed = parseGameEvent(blood);
    assert.deepEqual(bloodParsed, blood);
    assert.equal(Object.keys(bloodParsed ?? {}).length, 7);

    const bloodNoAngle = { type: 'explosion', id: BOSS_ID, kind: 'blood', x: 10, y: 20, radius: 500 };
    assert.equal(Object.keys(parseGameEvent(bloodNoAngle) ?? {}).length, 6);

    for (const badAngle of [Number.NaN, Number.POSITIVE_INFINITY, '0.5', null]) {
        const raw = { type: 'explosion', id: BOSS_ID, kind: 'blood', x: 1, y: 2, radius: 500, angle: badAngle };
        assert.equal(parseGameEvent(raw), null);
        assert.equal(parseServerMessage(validSnapshot({ events: [raw] })), null);
    }

    for (const kind of ['barrel', 'grenade', 'oilTank']) {
        const plain = { type: 'explosion', id: 'o1', kind, x: 5, y: 6, radius: 400 };
        const withAngle = parseGameEvent({ ...plain, angle: 1.1 });
        assert.equal(JSON.stringify(withAngle), JSON.stringify(plain), `angle срезан у kind=${kind}`);
        assert.equal(
            parseGameEvent({ ...plain, angle: Number.NaN }),
            null,
            'невалидный angle отклонён даже при срезании'
        );
    }
});

test('parsePlayerState и parseServerMessage принимают горящего мёртвого зомби-босса (isDead:true, hp:0, bossKind:zombie)', () => {
    const burning = {
        id: BOSS_ID,
        x: 1500,
        y: 1600,
        vx: 0,
        vy: 0,
        rotation: 0.4,
        hp: 0,
        isDead: true,
        teleportSeq: 3,
        bossKind: 'zombie'
    };
    const parsed = parsePlayerState(burning);
    assert.deepEqual(parsed, burning);
    assert.equal(Object.keys(parsed ?? {}).length, 10);

    const snap = parseServerMessage(validSnapshot({ players: [burning] }));
    assert.ok(snap !== null && snap.type === 'snapshot');
    assert.deepEqual(snap.players[0], burning);
});

// --- 2. Death cycle "burn → explosion" and RecipientDelta ---

function assertBurningBossEntry(world: World, x: number, y: number): void {
    const entries = world.buildPlayerStates().filter((s) => s.id === BOSS_ID);
    assert.equal(entries.length, 1, 'в players ровно одна запись горящего босса');
    const st = entries[0];
    assert.ok(st);
    assert.equal(st.isDead, true);
    assert.equal(st.hp, 0);
    assert.equal(st.bossKind, 'zombie');
    assert.equal(st.vx, 0);
    assert.equal(st.vy, 0);
    assert.ok(Math.abs(st.x - x) < 1e-6 && Math.abs(st.y - y) < 1e-6, 'горящее тело не сдвигается с места гибели');
    assert.equal(Object.keys(st).length, 10);
    assert.notEqual(parsePlayerState(st), null);
}

test('World: смерть зомби-босса → ZB_DEATH_BURN_MS горения → ровно 1 blood-взрыв с angle → робот через BOSS_RESPAWN_MS', () => {
    const world = makeWorld(0);
    const bystander = placePlayer(world, 'near', 3000, 3192); // 120 px from body: within melee and the old blast zone
    let now = STEP_MS;
    world.step(STEP_SECONDS, now);
    const boss = spawnZombieBossAt(world, 3000, 3072, 1);
    Matter.Body.setAngle(boss.body, 0.73);
    pin(bystander.body, 3000, 3192);
    world.drainEvents();

    const tKill = now;
    const hordeEndBefore = world.hordeEndMs;
    const scorchesBefore = world.scorches.size;
    world.damageBoss(boss.hp + 10, tKill);

    assert.equal(boss.inWorld, false);
    assert.equal(boss.hp, 0);
    assert.equal(boss.kind, 'zombie', 'kind остаётся zombie всё время разгорания');
    assert.equal(boss.zbDeathExplodeAtMs, tKill + ZB_DEATH_BURN_MS);
    assert.equal(boss.respawnAtMs, tKill + ZB_DEATH_BURN_MS + BOSS_RESPAWN_MS);
    assert.equal(countBodyInEngine(world, boss.body), 0, 'тела нет в Matter Composite');
    assert.deepEqual(world.drainEvents(), [], 'в момент смерти ни взрыва, ни иных событий');
    assertBurningBossEntry(world, 3000, 3072);
    assert.equal(bystander.hp, 100, 'нет AoE урона по ближнему игроку');
    assert.ok(Math.hypot(bystander.knockback.x, bystander.knockback.y) < 1e-6, 'нет отброса от смерти');
    assert.equal(world.scorches.size, scorchesBefore, 'scorch не создаётся');
    assert.equal(world.hordeEndMs, hordeEndBefore, 'hordeEndMs не меняется');
    assert.equal(world.isHordeActive(tKill), false);
    assert.equal(
        world.buildObjectStates().some((o) => o.type === 'scorch'),
        false
    );

    // Bullets pass through the burning corpse: no hits or impact on BOSS_ID (ttlSec limits travel to the perimeter).
    injectBullet(world, {
        x: 2920,
        y: 3072,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 2400,
        damage: 50,
        ownerId: bystander.id,
        ttlSec: 0.2
    });
    const preExplodeTarget = tKill + ZB_DEATH_BURN_MS - 20;
    while (now + 1e-4 < preExplodeTarget) {
        const nextNow = Math.min(preExplodeTarget, now + STEP_MS);
        const dt = (nextNow - now) / 1000;
        now = nextNow;
        world.step(dt, now);
        assert.equal(
            world
                .drainEvents()
                .filter(
                    (e) =>
                        e.type === 'explosion' ||
                        e.type === 'playerDamaged' ||
                        (e.type === 'impact' && e.id === BOSS_ID)
                ).length,
            0,
            'горящий босс не цель пуль, не взрывается и не бьёт во время разгорания'
        );
        assertBurningBossEntry(world, 3000, 3072);
        assert.equal(bystander.hp, 100);
        assert.equal(
            world.buildObjectStates().some((o) => o.type === 'scorch'),
            false
        );
    }

    // Step exactly to explodeAt: exactly one blood explosion with valid angle, and the record disappears.
    const explodeAt = boss.respawnAtMs - BOSS_RESPAWN_MS;
    const dtToExplode = (explodeAt - now) / 1000;
    now = explodeAt;
    world.step(dtToExplode, now);
    const explodeEvents = world.drainEvents();
    const bloods = explodeEvents.filter((e) => e.type === 'explosion');
    assert.equal(bloods.length, 1, 'на тике explodeAt ровно одно событие explosion');
    const bloodEv = bloods[0];
    assert.ok(bloodEv && bloodEv.type === 'explosion');
    assert.equal(bloodEv.id, BOSS_ID);
    assert.equal(bloodEv.kind, 'blood');
    assert.equal(bloodEv.x, Math.round(3000 * 10) / 10);
    assert.equal(bloodEv.y, Math.round(3072 * 10) / 10);
    assert.equal(bloodEv.radius, EXPLOSION_VISUAL_RADIUS);
    assert.equal(typeof bloodEv.angle, 'number');
    assert.ok(bloodEv.angle !== undefined && Math.abs(bloodEv.angle - 0.73) < 0.01, 'angle равен углу корпуса');
    assert.deepEqual(parseGameEvent(bloodEv), bloodEv);
    assert.equal(boss.zbDeathExplodeAtMs, 0);
    assert.equal(boss.kind, 'robot');
    assert.equal(boss.inWorld, false);
    assert.equal(
        boss.respawnAtMs,
        tKill + ZB_DEATH_BURN_MS + BOSS_RESPAWN_MS,
        'respawnAtMs не пересчитывается при взрыве'
    );
    assert.equal(
        world.buildPlayerStates().some((s) => s.id === BOSS_ID),
        false,
        'после взрыва записи босса нет'
    );
    assert.equal(bystander.hp, 100, 'blood-взрыв не наносит AoE урона');
    assert.ok(Math.hypot(bystander.knockback.x, bystander.knockback.y) < 1e-6, 'blood-взрыв не отбрасывает');
    assert.equal(world.hordeEndMs, hordeEndBefore);

    // Before BOSS_RESPAWN_MS expires, no robot respawn or repeated blood explosions; at the deadline, robot without bossKind.
    const beforeRespawn = explodeAt + BOSS_RESPAWN_MS - STEP_MS;
    while (now + 1e-4 < beforeRespawn) {
        const nextNow = Math.min(beforeRespawn, now + STEP_MS);
        const dt = (nextNow - now) / 1000;
        now = nextNow;
        world.step(dt, now);
        assert.equal(world.drainEvents().filter((e) => e.type === 'explosion').length, 0, 'повторных взрывов нет');
        assert.equal(boss.inWorld, false, 'до истечения BOSS_RESPAWN_MS после взрыва босс не в мире');
    }
    for (let guard = 0; guard < 10 && !boss.inWorld; guard++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        world.drainEvents();
    }
    assert.equal(boss.inWorld, true, 'робот возродился после взрыва + BOSS_RESPAWN_MS');
    assert.equal(boss.kind, 'robot');
    assert.equal(boss.hp, expectedEnemyMaxHp(BOSS_MAX_HP, world));
    assert.equal(world.hordeEndMs, hordeEndBefore, 'цикл зомби-босс→робот не запускает орду');
    const robotEntry = world.buildPlayerStates().find((s) => s.id === BOSS_ID);
    assert.ok(robotEntry && !robotEntry.isDead);
    assert.equal('bossKind' in robotEntry, false);
    assert.equal(Object.keys(robotEntry).length, 11);
});

test('World: blood-взрыв при шаге с опозданием +50 мс не переносит respawnAtMs (от момента взрыва по расписанию)', () => {
    const world = makeWorld(0);
    placePlayer(world, 'p1', 1200, 1200);
    const boss = spawnZombieBossAt(world, 3000, 3072, 1);
    const tKill = 500;
    world.damageBoss(boss.hp + 1, tKill);
    const explodeAt = tKill + ZB_DEATH_BURN_MS;
    const scheduledRespawn = explodeAt + BOSS_RESPAWN_MS;

    // Step to explodeAt - 1 ms: still burning, then jump to explodeAt + 50 ms.
    world.step((explodeAt - 1 - tKill) / 1000, explodeAt - 1);
    assert.equal(world.drainEvents().filter((e) => e.type === 'explosion').length, 0);
    assertBurningBossEntry(world, 3000, 3072);

    world.step(51 / 1000, explodeAt + 50);
    const bloods = world.drainEvents().filter((e) => e.type === 'explosion' && e.kind === 'blood');
    assert.equal(bloods.length, 1);
    assert.equal(boss.zbDeathExplodeAtMs, 0);
    assert.equal(boss.respawnAtMs, scheduledRespawn, 'respawnAtMs остался от расписания, не explodeAt+50+12с');
    assert.notEqual(boss.respawnAtMs, explodeAt + 50 + BOSS_RESPAWN_MS);
});

test('RecipientDelta: запись горящего босса приходит в players, а на тике взрыва — explosion и removedPlayers [boss]', () => {
    const world = makeWorld(0);
    const self = placePlayer(world, 'p-self', 3400, 3400);
    let now = STEP_MS;
    world.step(STEP_SECONDS, now);
    const boss = spawnZombieBossAt(world, 3000, 3072, 1);
    const delta = new RecipientDelta();

    const sendFrame = (nowMs: number): SnapshotMessage => {
        const players = world.buildPlayerStates().map((st) => ({
            id: st.id,
            state: st,
            json: JSON.stringify(st),
            x: st.x,
            y: st.y
        }));
        const objects = world.buildObjectStates().map((o) => ({
            id: o.id,
            json: JSON.stringify(o),
            x: o.x,
            y: o.y
        }));
        const events = world.drainEvents().map((ev) => ({ event: ev, json: JSON.stringify(ev) }));
        delta.collectEvents(events, self.body.position.x, self.body.position.y, MAX_VIEW_RADIUS, self.id);
        const input: DeltaBuildInput = {
            self: world.buildSelfState(self, nowMs),
            centerX: self.body.position.x,
            centerY: self.body.position.y,
            radius: MAX_VIEW_RADIUS,
            players,
            objects,
            events,
            tick: world.tick,
            serverTimeMs: nowMs
        };
        const built = delta.buildJson(input);
        assert.ok(built !== null);
        delta.commitAfterSend(input);
        const parsed = parseServerMessage(JSON.parse(built.json));
        assert.ok(parsed !== null && parsed.type === 'snapshot', 'JSON дельты проходит parseServerMessage');
        return parsed;
    };

    const frameAlive = sendFrame(now);
    assert.equal(frameAlive.baseline, true);
    assert.equal(frameAlive.players.find((s) => s.id === BOSS_ID)?.isDead, false);

    const tKill = now;
    world.damageBoss(boss.hp + 10, tKill);
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    const frameBurn = sendFrame(now);
    assert.equal(frameBurn.baseline, false);
    const burnPlayer = frameBurn.players.find((s) => s.id === BOSS_ID);
    assert.ok(burnPlayer && burnPlayer.isDead && burnPlayer.hp === 0 && burnPlayer.bossKind === 'zombie');
    assert.equal(frameBurn.removedPlayers.includes(BOSS_ID), false);
    assert.equal(frameBurn.events.filter((e) => e.type === 'explosion').length, 0);

    let frameExplode: SnapshotMessage | null = null;
    for (let guard = 0; guard < 200 && frameExplode === null; guard++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        const msg = sendFrame(now);
        if (msg.events.some((e) => e.type === 'explosion' && e.kind === 'blood')) frameExplode = msg;
    }
    assert.ok(frameExplode !== null, 'кадр взрыва доставлен дельтой');
    assert.equal(
        frameExplode.players.some((s) => s.id === BOSS_ID),
        false
    );
    assert.ok(frameExplode.removedPlayers.includes(BOSS_ID), 'removedPlayers содержит BOSS_ID на тике взрыва');
    assert.equal(frameExplode.events.filter((e) => e.type === 'explosion' && e.kind === 'blood').length, 1);
});

test('Взрыв зомби-босса при заполненном буфере событий не вытесняет важные playerDamaged и доставляется в снимке ≤256', () => {
    const world = makeWorld(0);
    const self = placePlayer(world, 'p-victim', 3100, 3072);
    const boss = spawnZombieBossAt(world, 3000, 3072, 1);
    const tKill = 1000;
    world.damageBoss(boss.hp + 10, tKill);
    const explodeAt = tKill + ZB_DEATH_BURN_MS;

    // Fill the internal buffer with exactly 256 important playerDamaged events via the public API (victim alive, HP restored before each).
    for (let k = 0; k < MAX_EVENTS_PER_SNAPSHOT; k++) {
        self.hp = 100;
        world.damagePlayer(self, 1, tKill + k * 0.001);
    }

    world.step((explodeAt - tKill) / 1000, explodeAt);
    const events = world.drainEvents();
    assert.equal(
        events.filter((e) => e.type === 'playerDamaged').length,
        MAX_EVENTS_PER_SNAPSHOT,
        'ни одно важное playerDamaged не потеряно в World.events при косметическом blood-взрыве'
    );
    const bloods = events.filter((e) => e.type === 'explosion' && e.kind === 'blood');
    assert.equal(bloods.length, 1);
    assert.equal(events[events.length - 1], bloods[0], 'взрыв стоит в конце — при срезе окна выживает он');

    const delta = new RecipientDelta();
    const players = world.buildPlayerStates().map((st) => ({
        id: st.id,
        state: st,
        json: JSON.stringify(st),
        x: st.x,
        y: st.y
    }));
    const input: DeltaBuildInput = {
        self: world.buildSelfState(self, explodeAt),
        centerX: self.body.position.x,
        centerY: self.body.position.y,
        radius: MAX_VIEW_RADIUS,
        players,
        objects: [],
        events: events.map((ev) => ({ event: ev, json: JSON.stringify(ev) })),
        tick: world.tick,
        serverTimeMs: explodeAt
    };
    delta.collectEvents(input.events, self.body.position.x, self.body.position.y, MAX_VIEW_RADIUS, self.id);
    const built = delta.buildJson(input);
    assert.ok(built !== null);
    delta.commitAfterSend(input);
    const msg = parseServerMessage(JSON.parse(built.json));
    assert.ok(msg !== null && msg.type === 'snapshot', 'проводной снимок с переполнением валиден');
    assert.ok(msg.events.length <= MAX_EVENTS_PER_SNAPSHOT);
    assert.equal(msg.events.filter((e) => e.type === 'explosion' && e.kind === 'blood').length, 1);
});

// --- 3. AI attacks, body step, impact sound, strong knockback, bullet damage ---

function pureAiInput(nowMs: number, patch: Partial<ZombieBossAiInput> = {}): ZombieBossAiInput {
    return {
        x: 0,
        y: 0,
        rotation: 0,
        nowMs,
        dtSeconds: STEP_SECONDS,
        stage: 1,
        worldSize: WORLD_SIZE,
        obstacles: [],
        targets: [{ id: 'p1', x: 130, y: 0 }],
        grenades: [],
        movedSinceLastStepPx: 0,
        rng: mulberry32(1234),
        ...patch
    };
}

test('ИИ: windupAttackKind для melee по последовательности jabR/hookL/jabL/hookR, для lunge и bull — свои kind', () => {
    const ai = createZombieBossAiState(0);
    const pose = { x: 0, y: 0, rotation: 0 };
    const meleeKinds: (BossAttackKind | null)[] = [];
    let prevMovedPx = 0;
    let mismatchCount = 0;
    for (let i = 0; i < 372; i++) {
        const t = i * STEP_MS;
        const d = stepZombieBossAi(
            ai,
            pureAiInput(t, {
                x: pose.x,
                y: pose.y,
                rotation: pose.rotation,
                movedSinceLastStepPx: prevMovedPx,
                targets: [{ id: 'p1', x: 130, y: 0 }]
            })
        );
        const mx = d.vx * STEP_SECONDS;
        const my = d.vy * STEP_SECONDS;
        pose.x += mx;
        pose.y += my;
        pose.rotation = d.rotation;
        prevMovedPx = Math.hypot(mx, my);
        if ((d.windupAngle !== null) !== (d.windupAttackKind !== null)) mismatchCount += 1;
        if (d.windupAngle !== null) meleeKinds.push(d.windupAttackKind);
    }
    assert.equal(mismatchCount, 0, 'windupAttackKind задан iff windupAngle !== null');
    assert.ok(meleeKinds.length >= 5, `за ~6.2 с минимум 5 melee-замахов: ${meleeKinds.length}`);
    assert.deepEqual(meleeKinds.slice(0, 5), ['jabR', 'hookL', 'jabL', 'hookR', 'jabR']);

    // Pure chase without windup returns windupAttackKind === null.
    const chaseAi = createZombieBossAiState(0);
    const chaseD = stepZombieBossAi(chaseAi, pureAiInput(0, { targets: [{ id: 'p1', x: 900, y: 0 }] }));
    assert.equal(chaseD.windupAngle, null);
    assert.equal(chaseD.windupAttackKind, null);

    // lunge: stage 3, distance 300 in [ZB_LUNGE_MIN_DIST..ZB_LUNGE_MAX_DIST], outside melee and below burst threshold (>300).
    const lungeAi = createZombieBossAiState(0);
    const lungeD = stepZombieBossAi(lungeAi, pureAiInput(0, { stage: 3, targets: [{ id: 'p1', x: 300, y: 0 }] }));
    assert.equal(lungeD.mode, 'lungeWindup');
    assert.ok(lungeD.windupAngle !== null);
    assert.equal(lungeD.windupAttackKind, 'lunge');

    // bull: stage 4, distance 800 in [ZB_BULL_MIN_DIST..ZB_BULL_MAX_DIST].
    const bullAi = createZombieBossAiState(0);
    const bullD = stepZombieBossAi(bullAi, pureAiInput(0, { stage: 4, targets: [{ id: 'p1', x: 800, y: 0 }] }));
    assert.equal(bullD.mode, 'bullWindup');
    assert.ok(bullD.windupAngle !== null);
    assert.equal(bullD.windupAttackKind, 'bull');
});

test('ИИ: на щелчке melee корпус шагает вперёд с ZB_MELEE_STEP_SPEED, при стене на пути шага скорость 0, а удар есть', () => {
    // Unblocked step: on the strike tick and during the continuation window, velocity points forward along rot.
    const ai = createZombieBossAiState(0);
    const start = stepZombieBossAi(ai, pureAiInput(0, { targets: [{ id: 'p1', x: 130, y: 0 }] }));
    assert.equal(start.mode, 'meleeWindup');
    const strike = stepZombieBossAi(
        ai,
        pureAiInput(ZB_MELEE_WINDUP_MS, { x: 0, y: 0, rotation: 0, targets: [{ id: 'p1', x: 130, y: 0 }] })
    );
    assert.equal(strike.mode, 'chase');
    assert.equal(strike.meleeStrikeTargetId, 'p1');
    assert.equal(strike.windupAngle, null);
    assert.equal(strike.windupAttackKind, null);
    assert.ok(Math.abs(strike.vx - ZB_MELEE_STEP_SPEED) < 1e-6 && Math.abs(strike.vy) < 1e-6);
    assert.ok(ai.meleeStepUntilMs > ZB_MELEE_WINDUP_MS);

    const cont = stepZombieBossAi(
        ai,
        pureAiInput(ZB_MELEE_WINDUP_MS + STEP_MS, { rotation: strike.rotation, targets: [{ id: 'p1', x: 130, y: 0 }] })
    );
    assert.equal(cont.meleeStrikeTargetId, null, 'повторного удара на тиках шага нет');
    assert.ok(Math.hypot(cont.vx, cont.vy) >= ZB_MELEE_STEP_SPEED * 0.99, 'шаг продолжается на следующем тике');
    assert.equal(cont.mode, 'chase');

    // Wall blocks the step path (introduced after windup begins): speed 0, meleeStepUntilMs = 0, but strikeId is returned.
    const wallAi = createZombieBossAiState(0);
    stepZombieBossAi(wallAi, pureAiInput(0, { targets: [{ id: 'p1', x: 150, y: 0 }] }));
    const wall = makeBoxShape('bunker-step-wall', 95, 0, 10, 120, 0);
    const blocked = stepZombieBossAi(
        wallAi,
        pureAiInput(ZB_MELEE_WINDUP_MS, {
            obstacles: [wall],
            targets: [{ id: 'p1', x: 150, y: 0 }]
        })
    );
    assert.equal(blocked.meleeStrikeTargetId, 'p1', 'удар рукой наносится и при закрытом пути шага');
    assert.equal(blocked.vx, 0);
    assert.equal(blocked.vy, 0);
    assert.equal(wallAi.meleeStepUntilMs, 0);
    assert.ok(
        wallAi.meleeSwingUntilMs > ZB_MELEE_WINDUP_MS,
        'окно поражения melee открыто даже при стене на пути шага'
    );

    // Block during the step continuation window: clear the window and resume normal chase, not ZB_MELEE_STEP_SPEED.
    const contAi = createZombieBossAiState(0);
    stepZombieBossAi(contAi, pureAiInput(0, { targets: [{ id: 'p1', x: 130, y: 0 }] }));
    const freeStrike = stepZombieBossAi(contAi, pureAiInput(ZB_MELEE_WINDUP_MS));
    assert.ok(freeStrike.vx > 0, 'при свободном пути шаг начался');
    const farWall = makeBoxShape('bunker-cont-wall', 110, 0, 10, 120, 0);
    const stopped = stepZombieBossAi(
        contAi,
        pureAiInput(ZB_MELEE_WINDUP_MS + STEP_MS, {
            x: 20,
            y: 0,
            rotation: freeStrike.rotation,
            obstacles: [farWall]
        })
    );
    assert.equal(contAi.meleeStepUntilMs, 0, 'упор в стену закрывает окно melee-шага');
    assert.ok(
        Math.hypot(stopped.vx, stopped.vy) < ZB_MELEE_STEP_SPEED * 0.9,
        `после обрыва шага идёт обычный chase, а не скорость шага: ${Math.hypot(stopped.vx, stopped.vy).toFixed(1)} px/s`
    );
});

test('World melee: impact звука удара есть при 12 пульных impact в тот же тик, отброс игрока заметный, босс шагает вперёд', () => {
    const world = makeWorld(0);
    const bossX = 3000;
    const bossY = 3072;
    const p = placePlayer(world, 'p1', bossX + 130, bossY);
    let now = STEP_MS;
    world.step(STEP_SECONDS, now);
    const boss = spawnZombieBossAt(world, bossX, bossY, 1);

    // 12 dummies to the side for a simultaneous bullet barrage exactly on the melee strike tick.
    const bystanders: ServerPlayer[] = [];
    for (let k = 0; k < IMPACT_EVENTS_MAX_PER_TICK; k++) {
        bystanders.push(placePlayer(world, `by-${k}`, 700 + k * 140, 700));
    }

    let strikeNow = -1;
    let playerXBeforeStrike = 0;
    let playerYBeforeStrike = 0;
    let bossXBeforeStrike = 0;
    let strikeTickImpacts: ImpactEvent[] = [];
    let meleeDamagedCount = 0;
    let meleeDamagedInSwingWindow = 0;
    let bossStepDx = 0;

    const totalTicks = 120;
    for (let i = 0; i < totalTicks; i++) {
        const nextNow = now + STEP_MS;
        world.applyInput(p, baseInput({ seq: i + 1, moveX: 0, moveY: 0, running: false, trigger: false }));
        const prevPx = p.body.position.x;
        const prevPy = p.body.position.y;
        const prevBx = boss.body.position.x;

        if (strikeNow < 0 && boss.zbAi.mode === 'meleeWindup' && nextNow + 1e-4 >= boss.zbAi.modeUntilMs) {
            for (const b of bystanders) {
                injectBullet(world, {
                    x: b.body.position.x - 10,
                    y: b.body.position.y,
                    dirX: 1,
                    dirY: 0,
                    speedPxPerSec: 3000,
                    damage: 1,
                    ownerId: p.id
                });
            }
        }

        now = nextNow;
        world.step(STEP_SECONDS, now);
        const evs = world.drainEvents();
        for (const e of evs) {
            if (e.type === 'playerDamaged' && e.id === p.id && e.damage === ZB_MELEE_DAMAGE) {
                meleeDamagedCount += 1;
                if (strikeNow >= 0 && now <= strikeNow + ZB_MELEE_SWING_MS + 1e-3) meleeDamagedInSwingWindow += 1;
            }
        }

        if (strikeNow < 0) {
            const hitThisTick = evs.some(
                (e) => e.type === 'playerDamaged' && e.id === p.id && e.damage === ZB_MELEE_DAMAGE
            );
            if (hitThisTick) {
                strikeNow = now;
                playerXBeforeStrike = prevPx;
                playerYBeforeStrike = prevPy;
                bossXBeforeStrike = prevBx;
                strikeTickImpacts = evs.filter((e): e is ImpactEvent => e.type === 'impact');
                meleeDamagedInSwingWindow = 1;
                // Isolate one windup: prohibit the next at the 680 ms cooldown and observe the step and knockback window (~0.5 s).
                boss.zbAi.nextMeleeAtMs = 1e12;
            }
        } else {
            if (bossStepDx === 0 && now + 1e-4 >= strikeNow + ZB_MELEE_STEP_MS) {
                bossStepDx = boss.body.position.x - bossXBeforeStrike;
            }
            if (now >= strikeNow + 500 && bossStepDx !== 0) break;
        }
    }

    assert.equal(
        meleeDamagedInSwingWindow,
        1,
        'внутри одного окна meleeSwingUntilMs повторных попаданий по тому же игроку нет'
    );

    assert.ok(strikeNow > 0, 'melee-удар по стоящему игроку состоялся');
    assert.equal(meleeDamagedCount, 1, 'один удар melee на замах');
    assert.equal(p.hp, 100 - ZB_MELEE_DAMAGE, 'HP игрока снизилось на ZB_MELEE_DAMAGE');

    const bulletImpacts = strikeTickImpacts.filter((e) => e.id !== BOSS_ID);
    const bossStrikeImpacts = strikeTickImpacts.filter(isBulletBossStrikeImpact);
    assert.equal(
        bulletImpacts.length,
        IMPACT_EVENTS_MAX_PER_TICK,
        'пульный бюджет impact в этот тик заполнен полностью (12)'
    );
    assert.equal(bossStrikeImpacts.length, 1, 'impact мясного удара босса присутствует несмотря на полный бюджет пуль');
    const strikeImpact = bossStrikeImpacts[0];
    assert.ok(strikeImpact);
    assert.equal('damage' in strikeImpact, false, 'удар босса не несёт damage (не пуля в босса)');
    assert.deepEqual(parseGameEvent(strikeImpact), strikeImpact);
    assert.ok(strikeTickImpacts.length > IMPACT_EVENTS_MAX_PER_TICK);

    const playerKnockbackDist = Math.hypot(
        p.body.position.x - playerXBeforeStrike,
        p.body.position.y - playerYBeforeStrike
    );
    assert.ok(
        playerKnockbackDist >= 120,
        `заметный отброс игрока за ~0.5 с: ${playerKnockbackDist.toFixed(1)} px (>= 120)`
    );
    assert.ok(
        bossStepDx > 100,
        `корпус босса фактически шагнул вперёд на ударе (> 100 px): ${bossStepDx.toFixed(1)} px`
    );
    console.log(
        `[ZB-v2 measured] meleePlayerKnockbackPx=${playerKnockbackDist.toFixed(2)} bossMeleeStepForwardPx=${bossStepDx.toFixed(2)}`
    );
});

test('World lunge и bull: фактическое попадание даёт impact звука без damage в том же тике и windup attackKind', () => {
    // Lunge (stage 3, distance 300).
    const wLunge = makeWorld(0);
    const pL = placePlayer(wLunge, 'pL', 2300, 3072);
    wLunge.step(STEP_SECONDS, STEP_MS);
    const bL = spawnZombieBossAt(wLunge, 2000, 3072, 0.4);
    const lineYL = bL.body.position.y;
    let nowL = wLunge.lastNowMs;
    let sawLungeWindupKind = false;
    let lungeHitChecked = false;
    for (let i = 0; i < 120 && !lungeHitChecked; i++) {
        pin(pL.body, 2300, lineYL);
        nowL += STEP_MS;
        wLunge.step(STEP_SECONDS, nowL);
        const evs = wLunge.drainEvents();
        for (const e of evs) {
            if (e.type === 'zombieAttack' && e.id === BOSS_ID) {
                assert.equal(e.attackKind, 'lunge');
                sawLungeWindupKind = true;
            }
        }
        if (evs.some((e) => e.type === 'playerDamaged' && e.id === pL.id && e.damage === ZB_LUNGE_DAMAGE)) {
            const strikeSound = evs.filter(isBulletBossStrikeImpact);
            assert.equal(strikeSound.length, 1, 'lunge-попадание породило ровно один impact звука в тик попадания');
            lungeHitChecked = true;
        }
    }
    assert.equal(sawLungeWindupKind, true);
    assert.equal(lungeHitChecked, true, 'lunge реально попал по цели');

    // Bull (stage 4, distance 600 on the locked line).
    const wBull = makeWorld(0);
    const pB = placePlayer(wBull, 'pB', 2600, 3072);
    wBull.step(STEP_SECONDS, STEP_MS);
    const bB = spawnZombieBossAt(wBull, 2000, 3072, 0.2);
    const startBX = bB.body.position.x;
    const lineYB = bB.body.position.y;
    let nowB = wBull.lastNowMs;
    let sawBullKind = false;
    let bullHitChecked = false;
    for (let i = 0; i < 200 && !bullHitChecked; i++) {
        pin(pB.body, 2600, lineYB);
        nowB += STEP_MS;
        wBull.step(STEP_SECONDS, nowB);
        const evs = wBull.drainEvents();
        for (const e of evs) {
            if (e.type === 'zombieAttack' && e.id === BOSS_ID) {
                assert.equal(e.attackKind, 'bull');
                sawBullKind = true;
            }
        }
        if (evs.some((e) => e.type === 'playerDamaged' && e.id === pB.id && e.damage === ZB_BULL_HIT_DAMAGE)) {
            const strikeSound = evs.filter(isBulletBossStrikeImpact);
            assert.equal(strikeSound.length, 1, 'bull-попадание породило ровно один impact звука в тик попадания');
            assert.ok(bB.body.position.x > startBX + 100, 'босс действительно таранил вперёд');
            bullHitChecked = true;
        }
    }
    assert.equal(sawBullKind, true);
    assert.equal(bullHitChecked, true, 'bull реально попал по цели');
});

test('Пули игроков по боссам: ПП→damage 10, винтовка→55, винтовка+→120 по зомби-боссу (flesh); по роботу metal без damage', () => {
    const world = makeWorld(0);
    const shooter = placePlayer(world, 'shooter', 2200, 3072);
    world.step(STEP_SECONDS, STEP_MS);
    const boss = spawnZombieBossAt(world, 2600, 3072, 1);
    const bossHpScale = enemyHpMultiplierForPlayers(connectedPlayerCount(world));

    const fireOneShotAndCollectImpacts = (weaponId: WeaponId): ImpactEvent[] => {
        world.queueSwitchWeapon(shooter, weaponId);
        let now = world.lastNowMs;
        for (let i = 0; i < 60; i++) {
            pin(boss.body, 2600, 3072);
            shooter.ammoByWeapon[weaponId] = Math.max(
                shooter.ammoByWeapon[weaponId],
                weaponId === 'rifle' && shooter.upgradedByWeapon.rifle
                    ? UPGRADED_WEAPONS.rifle.maxAmmo
                    : WEAPONS[weaponId].maxAmmo
            );
            now += STEP_MS;
            world.step(STEP_SECONDS, now);
            if (shooter.selectedWeapon === weaponId && shooter.switchUntilMs <= now && shooter.reloadUntilMs <= now)
                break;
        }
        assert.equal(shooter.selectedWeapon, weaponId);
        assert.ok(shooter.switchUntilMs <= now && shooter.reloadUntilMs <= now);
        shooter.nextFireAtMs = 0;
        shooter.ammoByWeapon[weaponId] =
            weaponId === 'rifle' && shooter.upgradedByWeapon.rifle ? 8 : WEAPONS[weaponId].maxAmmo;
        world.drainEvents();

        const sx = shooter.body.position.x;
        const sy = shooter.body.position.y;
        const aim = aimFromTo(sx, sy, 2600, 3072);
        const hpBefore = boss.hp;
        const collected: ImpactEvent[] = [];
        for (let i = 0; i < 30; i++) {
            pin(boss.body, 2600, 3072);
            world.applyInput(shooter, baseInput({ seq: shooter.lastInputSeq + 1, aimAngle: aim, trigger: i === 0 }));
            now += STEP_MS;
            world.step(STEP_SECONDS, now);
            for (const e of world.drainEvents()) {
                if (e.type === 'impact' && e.id === BOSS_ID) collected.push(e);
            }
            if (collected.length > 0 && boss.hp < hpBefore) break;
        }
        return collected;
    };

    // Base SMG (assaultRifle) → 10.
    const smgImps = fireOneShotAndCollectImpacts('assaultRifle');
    assert.equal(smgImps.length, 1, 'одна пуля ПП дала один impact по зомби-боссу');
    assert.deepEqual(smgImps[0], {
        type: 'impact',
        id: BOSS_ID,
        x: smgImps[0]?.x,
        y: smgImps[0]?.y,
        surface: 'flesh',
        damage: WEAPONS.assaultRifle.damage
    });
    assert.equal(smgImps[0]?.damage, 10);

    // Base rifle → 55.
    const rifleImps = fireOneShotAndCollectImpacts('rifle');
    assert.equal(rifleImps.length, 1, 'одна пуля винтовки дала один impact');
    assert.equal(rifleImps[0]?.surface, 'flesh');
    assert.equal(rifleImps[0]?.damage, 55);
    assert.equal(rifleImps[0] !== undefined && 'pierce' in rifleImps[0], false);
    assert.equal(Object.keys(rifleImps[0] ?? {}).length, 6);
    assert.deepEqual(parseGameEvent(rifleImps[0]), rifleImps[0]);

    // Rifle+ → 120 (server self uses the shared magazine ceiling, so the validator accepts it).
    shooter.upgradedByWeapon.rifle = true;
    const rifleUpImps = fireOneShotAndCollectImpacts('rifle');
    assert.equal(rifleUpImps.length, 1);
    assert.equal(rifleUpImps[0]?.surface, 'flesh');
    assert.equal(rifleUpImps[0]?.damage, 120);
    assert.equal(UPGRADED_WEAPONS.rifle.damage, 120);
    assert.notEqual(bossHpScale, 0);
    assert.ok(boss.hp < ZOMBIE_BOSS_MAX_HP * bossHpScale);

    // Base rifle against robot: unchanged 5-key metal impact without damage.
    const wRobot = makeWorld(0);
    const rShooter = placePlayer(wRobot, 'rShooter', 2200, 3072);
    wRobot.step(STEP_SECONDS, STEP_MS);
    const robot = wRobot.boss;
    assert.ok(robot && robot.inWorld && robot.kind === 'robot');
    robot.ai.nextShotAtMs = Number.POSITIVE_INFINITY;
    let rNow = wRobot.lastNowMs;
    const rAim = aimFromTo(rShooter.body.position.x, rShooter.body.position.y, 2600, 3072);
    const rImps: ImpactEvent[] = [];
    for (let i = 0; i < 30 && rImps.length === 0; i++) {
        pin(robot.body, 2600, 3072);
        wRobot.applyInput(rShooter, baseInput({ seq: rShooter.lastInputSeq + 1, aimAngle: rAim, trigger: i === 0 }));
        rNow += STEP_MS;
        wRobot.step(STEP_SECONDS, rNow);
        for (const e of wRobot.drainEvents()) {
            if (e.type === 'impact' && e.id === BOSS_ID) rImps.push(e);
        }
    }
    assert.equal(rImps.length, 1, 'пуля винтовки попала в робота');
    const rImp = rImps[0];
    assert.ok(rImp);
    assert.equal(rImp.surface, 'metal');
    assert.equal('damage' in rImp, false);
    assert.equal(Object.keys(rImp).length, 5);
    assert.deepEqual(parseGameEvent(rImp), rImp);
});
