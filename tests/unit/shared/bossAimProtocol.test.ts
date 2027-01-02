import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { World } from '../../../server/World.ts';
import { BOSS_ID, INTERP_DELAY_MS, STEP_MS, STEP_SECONDS } from '../../../shared/constants.ts';
import { RemoteInterpolator, shortestAngleDelta } from '../../../shared/interpolator.ts';
import { canonicalAngle } from '../../../shared/movement.ts';
import { createMemoryStorage } from '../../../shared/sessionEnv.ts';
import { parsePlayerState, parseSelfState, parseServerMessage } from '../../../shared/validators.ts';
import type { WebSocketLike } from '../../../src/core/NetworkManager.ts';
import { loadSrcModule } from '../client/srcModuleLoader.ts';
import { placePlayer } from '../server/worldTestUtils.ts';

const netMod = await loadSrcModule<typeof import('../../../src/core/NetworkManager.ts')>('src/core/NetworkManager.ts');

const angleDelta = (from: number, to: number): number => canonicalAngle(to - from);
const BASE9_KEYS = ['id', 'x', 'y', 'vx', 'vy', 'rotation', 'hp', 'isDead', 'teleportSeq'];

function makeCleanWorld(seed = 11): World {
    const world = new World({ seed, mapSeed: 42, bossCount: 1 });
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
    world.drainEvents();
    return world;
}

function baseRobotLiteral(over: Record<string, unknown> = {}): Record<string, unknown> {
    return {
        id: BOSS_ID,
        x: 3500,
        y: 3000,
        vx: 120,
        vy: 0,
        rotation: 0.5,
        hp: 88,
        isDead: false,
        teleportSeq: 1,
        ...over
    };
}

function snapshotWithPlayers(players: unknown[], self: unknown, serverTimeMs = 166): Record<string, unknown> {
    return {
        v: 3,
        type: 'snapshot',
        baseline: true,
        tick: 10,
        serverTimeMs,
        self,
        players,
        objects: [],
        removedPlayers: [],
        removedObjects: [],
        events: []
    };
}

test('робот: в снимке есть bossAimAngle и голова мгновенно смотрит на цель при недовёрнутом корпусе', () => {
    const world = makeCleanWorld();
    const p = placePlayer(world, 'p1', 3800, 3000);
    let nowMs = 0;
    for (let i = 0; i < 3; i++) {
        nowMs += STEP_MS;
        world.step(STEP_SECONDS, nowMs);
    }
    const boss = world.boss;
    assert.ok(boss && boss.inWorld && boss.kind === 'robot');
    Matter.Body.setPosition(boss.body, { x: 3000, y: 3000 });
    Matter.Body.setAngle(boss.body, 0);

    // Keep the target ahead on +X for 0.6 s so the body faces roughly 0.
    for (let i = 0; i < 36; i++) {
        nowMs += STEP_MS;
        Matter.Body.setPosition(p.body, { x: boss.body.position.x + 800, y: boss.body.position.y });
        Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
        world.step(STEP_SECONDS, nowMs);
    }

    // The target moves sharply sideways (~57°): the head must track immediately while the body is still turning.
    for (let i = 0; i < 4; i++) {
        nowMs += STEP_MS;
        Matter.Body.setPosition(p.body, { x: boss.body.position.x + 450, y: boss.body.position.y + 700 });
        Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
        world.step(STEP_SECONDS, nowMs);
    }
    const bx = boss.body.position.x;
    const by = boss.body.position.y;
    const targetAngle = Math.atan2(p.body.position.y - by, p.body.position.x - bx);

    const entry = world.buildPlayerStates().find((s) => s.id === BOSS_ID);
    assert.ok(entry, 'робот есть в buildPlayerStates');
    assert.equal(entry.bossAimAngle !== undefined, true, 'у робота есть bossAimAngle');
    const headAngle = entry.bossAimAngle;
    assert.ok(headAngle !== undefined);
    assert.ok(
        Math.abs(angleDelta(targetAngle, headAngle)) < 0.02,
        `голова смотрит на цель (target=${targetAngle}, head=${headAngle})`
    );
    assert.ok(
        Math.abs(angleDelta(entry.rotation, headAngle)) > 0.5,
        `голова смотрит на цель, пока корпус ещё не довёрнут (body=${entry.rotation}, head=${headAngle})`
    );

    const parsed = parsePlayerState(JSON.parse(JSON.stringify(entry)));
    assert.ok(parsed, 'parsePlayerState принимает живого робота');
    assert.equal(parsed.bossAimAngle, entry.bossAimAngle, 'round-trip сохраняет bossAimAngle');
    assert.deepEqual(parsed.bossArmAngles, entry.bossArmAngles, 'round-trip сохраняет bossArmAngles');
});

test('робот: buildBossState выдаёт ровно 11 ключей в порядке и снимок проходит parseServerMessage', () => {
    const world = makeCleanWorld();
    const p = placePlayer(world, 'p1', 3000, 3000);
    for (let i = 1; i <= 5; i++) world.step(STEP_SECONDS, i * STEP_MS);

    const states = world.buildPlayerStates();
    const robot = states.find((s) => s.id === BOSS_ID);
    assert.ok(robot);
    assert.deepEqual(Object.keys(robot), [...BASE9_KEYS, 'bossAimAngle', 'bossArmAngles']);
    assert.equal('bossKind' in robot, false);
    assert.equal(robot.bossAimAngle !== undefined && Number.isFinite(robot.bossAimAngle), true);
    assert.ok(Array.isArray(robot.bossArmAngles) && robot.bossArmAngles.length === 2);
    assert.ok(robot.bossArmAngles.every((a) => Number.isFinite(a)));

    const human = states.find((s) => s.id === 'p1');
    assert.ok(human);
    assert.deepEqual(Object.keys(human), BASE9_KEYS);

    const self = world.buildSelfState(p, world.lastNowMs);
    assert.equal(Object.keys(self).length, 16);
    assert.equal('bossAimAngle' in self, false);
    assert.equal('bossArmAngles' in self, false);

    const snap = snapshotWithPlayers(JSON.parse(JSON.stringify(states)), JSON.parse(JSON.stringify(self)));
    const parsedSnap = parseServerMessage(snap);
    assert.ok(parsedSnap && parsedSnap.type === 'snapshot', 'parseServerMessage принимает реальный снимок');
    const parsedBoss = parsedSnap.players.find((s) => s.id === BOSS_ID);
    assert.ok(parsedBoss);
    assert.deepEqual(Object.keys(parsedBoss), [...BASE9_KEYS, 'bossAimAngle', 'bossArmAngles']);
    assert.equal(parsedBoss.bossAimAngle, robot.bossAimAngle);
    assert.deepEqual(parsedBoss.bossArmAngles, robot.bossArmAngles);

    const parsedHuman = parsedSnap.players.find((s) => s.id === 'p1');
    assert.ok(parsedHuman);
    assert.equal(JSON.stringify(parsedHuman), JSON.stringify(human), 'человек в players бит-в-бит прежний');
});

test('parsePlayerState: строгая валидация новых полей робота и отклонение всего снимка', () => {
    const self = {
        ...baseRobotLiteral({ id: 'p1' }),
        stamina: 100,
        weaponId: 'rifle',
        ammo: 5,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2
    };

    // Robot input with 9 keys and no new fields yields exactly 9 keys, without undefined values.
    const base9Robot = parsePlayerState(baseRobotLiteral());
    assert.ok(base9Robot);
    assert.deepEqual(Object.keys(base9Robot), BASE9_KEYS);

    // The fields are independently optional for the robot.
    const onlyHead = parsePlayerState(baseRobotLiteral({ bossAimAngle: -1.25 }));
    assert.ok(onlyHead);
    assert.deepEqual(Object.keys(onlyHead), [...BASE9_KEYS, 'bossAimAngle']);
    assert.equal(onlyHead.bossAimAngle, -1.25);
    const onlyArms = parsePlayerState(baseRobotLiteral({ bossArmAngles: [0.1, -0.2] }));
    assert.ok(onlyArms);
    assert.deepEqual(Object.keys(onlyArms), [...BASE9_KEYS, 'bossArmAngles']);
    assert.deepEqual(onlyArms.bossArmAngles, [0.1, -0.2]);

    const badAimValues: unknown[] = [NaN, Infinity, -Infinity, '0.5', null, true, {}, 200_000];
    for (const bad of badAimValues) {
        const raw = baseRobotLiteral({ bossAimAngle: bad, bossArmAngles: [0, 0] });
        assert.equal(parsePlayerState(raw), null, `bossAimAngle=${String(bad)} отклонён в parsePlayerState`);
        assert.equal(
            parseServerMessage(snapshotWithPlayers([raw], self)),
            null,
            `bossAimAngle=${String(bad)} отклоняет снимок целиком`
        );
    }

    const badArmValues: unknown[] = [
        [0],
        [0, 1, 2],
        [0, NaN],
        [Infinity, 0],
        '0,1',
        null,
        { 0: 0, 1: 1, length: 2 },
        [0, '0.5']
    ];
    for (const bad of badArmValues) {
        const raw = baseRobotLiteral({ bossAimAngle: 0.1, bossArmAngles: bad });
        assert.equal(parsePlayerState(raw), null, 'невалидный bossArmAngles отклонён в parsePlayerState');
        assert.equal(
            parseServerMessage(snapshotWithPlayers([raw], self)),
            null,
            'невалидный bossArmAngles отклоняет весь снимок'
        );
    }
});

test('parsePlayerState/parseSelfState: у людей, зомби и зомби-босса новые поля срезаются, self — 16 ключей', () => {
    const humanClean = baseRobotLiteral({ id: 'p1' });
    const humanDirty = parsePlayerState({ ...humanClean, bossAimAngle: 1.2, bossArmAngles: [0.3, -0.4] });
    assert.ok(humanDirty);
    assert.equal(humanDirty.id, 'p1');
    assert.deepEqual(Object.keys(humanDirty), BASE9_KEYS);
    assert.equal(
        JSON.stringify(humanDirty),
        JSON.stringify(parsePlayerState(humanClean)),
        'JSON людей бит-в-бит прежний'
    );

    // For other ids, the fields are stripped without rejecting the snapshot.
    const zombieDirty = parsePlayerState({
        ...baseRobotLiteral({ id: 'zombie-1' }),
        bossAimAngle: 99,
        bossArmAngles: [99, 99]
    });
    assert.ok(zombieDirty);
    assert.deepEqual(Object.keys(zombieDirty), BASE9_KEYS);

    // The zombie boss retains exactly 10 keys including bossKind, even when bossAimAngle/bossArmAngles are supplied.
    const zbDirty = parsePlayerState({
        ...baseRobotLiteral(),
        bossKind: 'zombie',
        bossAimAngle: 1.2,
        bossArmAngles: [0.1, 0.2]
    });
    assert.ok(zbDirty);
    assert.equal(zbDirty.bossKind, 'zombie');
    assert.deepEqual(Object.keys(zbDirty), [...BASE9_KEYS, 'bossKind']);
    assert.equal('bossAimAngle' in zbDirty, false);
    assert.equal('bossArmAngles' in zbDirty, false);

    // The existing strict validation of bossKind is preserved.
    assert.equal(parsePlayerState({ ...baseRobotLiteral({ id: 'p1' }), bossKind: 'zombie' }), null);
    assert.equal(parsePlayerState(baseRobotLiteral({ bossKind: 'robot' })), null);

    const world = makeCleanWorld();
    const p = placePlayer(world, 'p1', 3000, 3000);
    world.step(STEP_SECONDS, STEP_MS);
    const self = world.buildSelfState(p, world.lastNowMs);
    assert.equal(Object.keys(self).length, 16);
    const parsedSelf = parseSelfState({ ...self, bossAimAngle: 0.7, bossArmAngles: [0.7, 0.8] });
    assert.ok(parsedSelf);
    assert.equal(Object.keys(parsedSelf).length, 16);
    assert.equal('bossAimAngle' in parsedSelf, false);
    assert.equal('bossArmAngles' in parsedSelf, false);
});

test('RemoteInterpolator: кратчайший lerp bossAimAngle/bossArmAngles через ±π и отсутствие залипания ключей', () => {
    const interp = new RemoteInterpolator();
    const base = { x: 100, y: 200, vx: 0, vy: 0, rotation: 0, hp: 100, isDead: false, teleportSeq: 1 };
    interp.push(BOSS_ID, 1000, { ...base, bossAimAngle: 3.1, bossArmAngles: [3.12, -3.12] });
    interp.push(BOSS_ID, 1100, { ...base, bossAimAngle: -3.1, bossArmAngles: [-3.12, 3.12] });

    const mid = interp.sample(BOSS_ID, 1050);
    assert.ok(mid);
    assert.ok(mid.bossAimAngle !== undefined);
    assert.ok(
        Math.abs(shortestAngleDelta(mid.bossAimAngle, Math.PI)) < 0.05,
        `bossAimAngle интерполируется через π, а не через 0 (${mid.bossAimAngle})`
    );
    assert.ok(mid.bossArmAngles);
    assert.ok(Math.abs(Math.abs(mid.bossArmAngles[0]) - Math.PI) < 0.05, 'armAngles[0] около π');
    assert.ok(Math.abs(Math.abs(mid.bossArmAngles[1]) - Math.PI) < 0.05, 'armAngles[1] около π');

    // A zombie boss snapshot without the new fields does not retain stale keys.
    interp.push(BOSS_ID, 1200, { ...base, bossKind: 'zombie' });
    const towardZombie = interp.sample(BOSS_ID, 1150);
    assert.ok(towardZombie);
    assert.equal(towardZombie.bossKind, 'zombie');
    assert.equal('bossAimAngle' in towardZombie, false);
    assert.equal('bossArmAngles' in towardZombie, false);

    // The extrapolation branch (>= last.t) copies last.value and also has no extra keys.
    const lastZombie = interp.sample(BOSS_ID, 1250);
    assert.ok(lastZombie);
    assert.equal('bossAimAngle' in lastZombie, false);
    assert.equal('bossArmAngles' in lastZombie, false);
    assert.equal(lastZombie.bossKind, 'zombie');
    assert.deepEqual(Object.keys(lastZombie).toSorted(), [...Object.keys(base), 'bossKind'].toSorted());

    // If fields exist only on b, its array is copied; if only on a, the field is omitted.
    const interp2 = new RemoteInterpolator();
    interp2.push('p2', 1000, { ...base });
    interp2.push('p2', 1100, { ...base, bossAimAngle: 0.7, bossArmAngles: [0.6, 0.8] });
    const onlyB = interp2.sample('p2', 1050);
    assert.ok(onlyB);
    assert.equal(onlyB.bossAimAngle, 0.7);
    assert.deepEqual(onlyB.bossArmAngles, [0.6, 0.8]);
    interp2.push('p2', 1200, { ...base });
    const onlyA = interp2.sample('p2', 1150);
    assert.ok(onlyA);
    assert.equal('bossAimAngle' in onlyA, false);
    assert.equal('bossArmAngles' in onlyA, false);

    // A sample before the first point for a regular player has no undefined keys.
    interp2.push('p3', 1000, { ...base });
    const firstSample = interp2.sample('p3', 900);
    assert.ok(firstSample);
    assert.equal('bossAimAngle' in firstSample, false);
    assert.equal('bossArmAngles' in firstSample, false);
});

class FakeWs implements WebSocketLike {
    readyState = 0;
    onopen: ((ev?: unknown) => void) | null = null;
    onmessage: ((ev: { data: unknown }) => void) | null = null;
    onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
    onerror: ((ev?: unknown) => void) | null = null;
    readonly sent: string[] = [];

    open(): void {
        this.readyState = 1;
        this.onopen?.({});
    }
    send(data: string): void {
        this.sent.push(data);
    }
    close(code = 1000, reason = ''): void {
        if (this.readyState === 3) return;
        this.readyState = 3;
        this.onclose?.({ code, reason });
    }
    receive(payload: unknown): void {
        this.onmessage?.({ data: typeof payload === 'string' ? payload : JSON.stringify(payload) });
    }
}

test('NetworkManager: getRemotePlayers передаёт bossAimAngle/bossArmAngles робота и не добавляет их другим', () => {
    let nowMs = 1000;
    const sockets: FakeWs[] = [];
    const nm = new netMod.NetworkManager({
        url: 'ws://127.0.0.1:8080/ws',
        storage: createMemoryStorage(),
        now: () => nowMs,
        setTimer: () => 1,
        clearTimer: () => {},
        wsFactory: () => {
            const s = new FakeWs();
            sockets.push(s);
            return s;
        }
    });
    try {
        const s = sockets[0];
        assert.ok(s);
        s.open();
        s.receive({ v: 3, type: 'welcome', id: 'p1', sessionToken: 'tok-boss-aim-123' });

        const selfPayload = {
            id: 'p1',
            x: 3000,
            y: 3000,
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
        const humanBase = {
            id: 'p2',
            x: 2800,
            y: 3000,
            vx: 0,
            vy: 0,
            rotation: 0.2,
            hp: 100,
            isDead: false,
            teleportSeq: 0
        };

        nowMs = 1000;
        s.receive(
            snapshotWithPlayers(
                [humanBase, baseRobotLiteral({ bossAimAngle: 0.2, bossArmAngles: [0.1, 0.3] })],
                selfPayload,
                1000
            )
        );
        nowMs = 1100;
        s.receive(
            snapshotWithPlayers(
                [humanBase, baseRobotLiteral({ bossAimAngle: 0.4, bossArmAngles: [0.35, 0.45], x: 3520 })],
                { ...selfPayload },
                1100
            )
        );

        // Exact interpolation between snapshots 1000 and 1100 through the public NetworkManager interpolator.
        const midSample = nm.interpolator.sample(BOSS_ID, 1050);
        assert.ok(midSample);
        assert.ok(midSample.bossAimAngle !== undefined && Math.abs(midSample.bossAimAngle - 0.3) < 1e-12);
        assert.ok(midSample.bossArmAngles !== undefined);
        assert.ok(Math.abs(midSample.bossArmAngles[0] - 0.225) < 1e-12);
        assert.ok(Math.abs(midSample.bossArmAngles[1] - 0.375) < 1e-12);

        // The full getRemotePlayers path (latest snapshot / interpolation): the robot has the fields, the human does not.
        const remotes = nm.getRemotePlayers(1200 + INTERP_DELAY_MS);
        const bossRemote = remotes.find((r) => r.id === BOSS_ID);
        const humanRemote = remotes.find((r) => r.id === 'p2');
        assert.ok(bossRemote && humanRemote);
        assert.equal(typeof bossRemote.bossAimAngle, 'number');
        assert.ok(Array.isArray(bossRemote.bossArmAngles) && bossRemote.bossArmAngles.length === 2);
        assert.equal('bossAimAngle' in humanRemote, false);
        assert.equal('bossArmAngles' in humanRemote, false);
        assert.equal(Object.keys(humanRemote).length, 7);

        // After switching to the zombie boss in the next snapshot, NetworkManager does not retain stale keys.
        nowMs = 1200;
        s.receive(snapshotWithPlayers([humanBase, baseRobotLiteral({ bossKind: 'zombie' })], { ...selfPayload }, 1200));
        const zbRemote = nm.getRemotePlayers(1200 + INTERP_DELAY_MS + 50).find((r) => r.id === BOSS_ID);
        assert.ok(zbRemote);
        assert.equal(zbRemote.bossKind, 'zombie');
        assert.equal('bossAimAngle' in zbRemote, false);
        assert.equal('bossArmAngles' in zbRemote, false);
    } finally {
        nm.destroy();
    }
});
