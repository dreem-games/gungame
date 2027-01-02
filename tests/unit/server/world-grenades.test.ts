import assert from 'node:assert/strict';
import test from 'node:test';

import type { ServerPlayer } from '../../../server/World.ts';
import {
    BOX_HALF,
    GRENADE_AMMO_COUNT,
    GRENADE_ARM_MS,
    GRENADE_BLAST_RADIUS,
    GRENADE_CHAIN_DELAY_MS,
    GRENADE_CHARGE_FULL_MS,
    GRENADE_COOLDOWN_MS,
    GRENADE_FUSE_MS,
    GRENADE_MAX_SPEED_PX_PER_SEC,
    GRENADE_MIN_SPEED_PX_PER_SEC,
    GRENADE_RADIUS,
    GRENADE_RESTITUTION,
    GRENADE_STOP_MS,
    STEP_MS,
    STEP_SECONDS,
    THIN_WALL_HP,
    WALL_THICKNESS,
    explosionDamageAt,
    grenadeFreeTravelPx,
    grenadeThrowSpeedPxPerSec
} from '../../../shared/constants.ts';
import { muzzlePosition } from '../../../shared/geometry.ts';
import type { GameEvent } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';

import { baseInput, injectBullet, makeCleanWorld, placePlayer } from './worldTestUtils.ts';

function makeSim(seed = 7) {
    const w = makeCleanWorld(seed);
    let tick = 0;
    const step = (count = 1): GameEvent[] => {
        const events: GameEvent[] = [];
        for (let i = 0; i < count; i++) {
            tick += 1;
            w.step(STEP_SECONDS, tick * STEP_MS);
            events.push(...w.drainEvents());
        }
        return events;
    };
    const stepTo = (targetTick: number): GameEvent[] => (targetTick > tick ? step(targetTick - tick) : []);
    const throwHolding = (p: ServerPlayer, holdTicks: number): void => {
        w.queueGrenadeStart(p);
        step(1);
        if (holdTicks > 1) step(holdTicks - 1);
        w.queueGrenadeEnd(p);
        step(1);
    };
    const nowMs = (): number => tick * STEP_MS;
    return { w, step, stepTo, throwHolding, nowMs };
}

test('Гранаты: формулы силы и свободной дальности, стартовые 2 шт., end без start no-op, кулдаун и лимит ammo', () => {
    assert.equal(grenadeThrowSpeedPxPerSec(0), GRENADE_MIN_SPEED_PX_PER_SEC);
    assert.equal(grenadeThrowSpeedPxPerSec(1), GRENADE_MAX_SPEED_PX_PER_SEC);
    assert.equal(grenadeThrowSpeedPxPerSec(2), GRENADE_MAX_SPEED_PX_PER_SEC);
    assert.equal(grenadeThrowSpeedPxPerSec(NaN), GRENADE_MIN_SPEED_PX_PER_SEC);
    assert.equal(grenadeThrowSpeedPxPerSec(0.5), (GRENADE_MIN_SPEED_PX_PER_SEC + GRENADE_MAX_SPEED_PX_PER_SEC) / 2);
    assert.ok(GRENADE_MIN_SPEED_PX_PER_SEC < GRENADE_MAX_SPEED_PX_PER_SEC);
    assert.equal(grenadeFreeTravelPx(1000), 500 * (GRENADE_STOP_MS / 1000));
    assert.ok(GRENADE_RESTITUTION > 0 && GRENADE_RESTITUTION < 1);

    const { w, step, throwHolding, nowMs } = makeSim(11);
    const p = placePlayer(w, 'p1', 3000, 3000);
    assert.equal(p.grenadeAmmo, GRENADE_AMMO_COUNT);
    assert.equal(GRENADE_AMMO_COUNT, 2);
    assert.equal(w.buildSelfState(p, 0).grenadeAmmo, 2);

    // Release without a prior start is a no-op (fix for the Java throwTimer=0 bug).
    for (let i = 0; i < 5; i++) {
        w.queueGrenadeEnd(p);
        step(1);
    }
    assert.equal(w.nextGrenadeSeq, 0);
    assert.equal(p.grenadeAmmo, 2);

    // Full hold: charging before release neither creates a projectile nor spends ammo.
    w.queueGrenadeStart(p);
    step(1);
    assert.equal(p.grenadeCharging, true);
    assert.equal(p.grenadeChargeStartMs, nowMs());
    step(59); // tick 60 -> 1000 ms, no release yet
    assert.equal(w.grenades.size, 0);
    assert.equal(p.grenadeAmmo, 2);
    w.queueGrenadeEnd(p);
    step(1); // tick 61, full charge (held > GRENADE_CHARGE_FULL_MS)
    assert.equal(p.grenadeCharging, false);
    assert.equal(p.grenadeAmmo, 1);
    assert.equal(w.grenades.size, 1);
    assert.equal(w.nextGrenadeSeq, 1);
    assert.equal(GRENADE_COOLDOWN_MS, 1000);
    assert.ok(Math.abs(p.grenadeReadyAtMs - (nowMs() + GRENADE_COOLDOWN_MS)) < 1e-6);
    const g1 = [...w.grenades.values()][0];
    assert.ok(Math.abs(g1.vx - GRENADE_MAX_SPEED_PX_PER_SEC * (1 - STEP_SECONDS)) < 1e-6);
    assert.ok(g1.vx > 0 && Math.abs(g1.vy) < 1, 'бросок идёт по серверному aimAngle');

    // An immediate retry (1000 ms cooldown from the throw) is a no-op.
    w.queueGrenadeStart(p);
    step(1);
    assert.equal(p.grenadeCharging, false, 'кулдаун блокирует старт новой зарядки');
    w.queueGrenadeEnd(p);
    step(1);
    assert.equal(w.nextGrenadeSeq, 1);
    assert.equal(p.grenadeAmmo, 1);

    // After cooldown, a second medium-strength throw leaves ammo=0 and prevents further throws.
    const ticksToReady = Math.max(1, Math.ceil((p.grenadeReadyAtMs - nowMs()) / STEP_MS) + 1);
    step(ticksToReady);
    throwHolding(p, 30);
    assert.equal(p.grenadeAmmo, 0);
    assert.equal(w.nextGrenadeSeq, 2);

    const snap = {
        v: 3,
        type: 'snapshot',
        baseline: true,
        tick: w.tick,
        serverTimeMs: w.lastNowMs,
        self: w.buildSelfState(p, w.lastNowMs),
        players: [],
        objects: w.buildObjectStates(),
        removedPlayers: [],
        removedObjects: [],
        events: []
    };
    assert.ok(parseServerMessage(snap) !== null, 'parseServerMessage принимает снимок с гранатами в objects');

    for (let i = 0; i < 10; i++) {
        w.queueGrenadeStart(p);
        w.queueGrenadeEnd(p);
        step(1);
    }
    assert.equal(w.nextGrenadeSeq, 2);
    assert.equal(p.grenadeAmmo, 0, 'ammo никогда не уходит в минус');
});

test('Гранаты: мин. бросок в один тик, останов на 1000 мс, взрыв ровно на фитиле 2000 мс с событием explosion', () => {
    const { w, step, stepTo } = makeSim(12);
    const p = placePlayer(w, 'p1', 3000, 3000);
    w.applyInput(p, baseInput({ seq: 1, aimAngle: 0 }));

    // start and end in the same tick give minimum strength without division by zero or invalid power.
    w.queueGrenadeStart(p);
    w.queueGrenadeEnd(p);
    step(1);
    const g = [...w.grenades.values()][0];
    assert.ok(g);
    const bornTick = Math.round(g.bornAtMs / STEP_MS);
    assert.ok(
        g.vx < GRENADE_MIN_SPEED_PX_PER_SEC && g.vx > GRENADE_MIN_SPEED_PX_PER_SEC - 20,
        `первый шаг торможения: vx=${g.vx}`
    );
    assert.equal(g.explodeAtMs - g.bornAtMs, GRENADE_FUSE_MS);
    assert.equal(g.stopAtMs - g.bornAtMs, GRENADE_STOP_MS);

    const stopTicks = Math.round(GRENADE_STOP_MS / STEP_MS);
    const fuseTicks = Math.round(GRENADE_FUSE_MS / STEP_MS);
    stepTo(bornTick + stopTicks - 2); // ~2 ticks before stopAtMs, still moving
    assert.ok(Math.hypot(g.vx, g.vy) > 0);
    stepTo(bornTick + stopTicks);
    assert.ok(w.lastNowMs + 1e-6 >= g.stopAtMs);
    assert.equal(g.vx, 0);
    assert.equal(g.vy, 0);
    const sx = g.x;
    const sy = g.y;
    stepTo(bornTick + stopTicks + 40); // stationary on the ground
    assert.equal(g.x, sx);
    assert.equal(g.y, sy);
    assert.equal(w.grenades.size, 1);

    stepTo(bornTick + fuseTicks - 1); // last tick strictly before fuse expires
    assert.ok(w.lastNowMs < g.explodeAtMs - 1);
    assert.equal(w.grenades.has(g.id), true, 'до истечения фитиля граната ещё не взорвалась');

    const explosionEvents = step(1).filter((e) => e.type === 'explosion' && e.kind === 'grenade');
    assert.equal(explosionEvents.length, 1);
    assert.equal(explosionEvents[0].type === 'explosion' && explosionEvents[0].id, g.id);
    assert.equal(explosionEvents[0].type === 'explosion' && explosionEvents[0].radius, GRENADE_BLAST_RADIUS);
    assert.equal(w.grenades.size, 0);
    assert.equal(
        w.buildObjectStates().some((o) => o.id === g.id),
        false
    );
});

test('Гранаты: рикошет от бункера, отскок от периметра арены и пролёт сквозь укрытие под дулом', () => {
    const w = makeCleanWorld(13);
    const bunker = w.spawnObject('bunker', 3200, 3000, 0); // left face 3136
    const p = placePlayer(w, 'p1', 3000, 3000);
    w.applyInput(p, baseInput({ seq: 1, aimAngle: 0 }));
    w.queueGrenadeStart(p);
    w.queueGrenadeEnd(p);
    w.step(STEP_SECONDS, STEP_MS);
    const g = [...w.grenades.values()][0];
    const bunkerLeft = bunker.body.position.x - 64;
    assert.ok(g.x <= bunkerLeft - GRENADE_RADIUS + 0.5, 'старт не внутри бункера');
    let bounced = false;
    for (let i = 0; i < 10; i++) {
        w.step(STEP_SECONDS, (i + 2) * STEP_MS);
        assert.ok(g.x <= bunkerLeft - GRENADE_RADIUS + 0.5, `граната не проникает в бункер: x=${g.x}`);
        if (g.vx < 0) bounced = true;
    }
    assert.ok(bounced, 'граната отскочила от бункера с vx < 0');

    // Full-strength throw left into the perimeter wall: never leaves the arena and bounces back right.
    const w2 = makeCleanWorld(14);
    const p2 = placePlayer(w2, 'p2', 300, 3000);
    w2.applyInput(p2, baseInput({ seq: 1, aimAngle: Math.PI }));
    w2.queueGrenadeStart(p2);
    w2.step(STEP_SECONDS, STEP_MS);
    for (let i = 2; i <= Math.round(GRENADE_CHARGE_FULL_MS / STEP_MS); i++) w2.step(STEP_SECONDS, i * STEP_MS);
    w2.queueGrenadeEnd(p2);
    const releaseTime = Math.round(GRENADE_CHARGE_FULL_MS / STEP_MS) * STEP_MS;
    w2.step(STEP_SECONDS, releaseTime);
    const g2 = [...w2.grenades.values()][0];
    assert.ok(g2);
    let bouncedBack = false;
    for (let i = 1; i <= 30; i++) {
        w2.step(STEP_SECONDS, releaseTime + i * STEP_MS);
        assert.ok(g2.x >= WALL_THICKNESS + GRENADE_RADIUS - 0.5, `не пересекает стену периметра: x=${g2.x}`);
        if (g2.vx > 1) bouncedBack = true;
    }
    assert.ok(bouncedBack, 'от стены периметра граната отскочила вправо');

    // Throw with the muzzle inside a bunker: like a bullet, the grenade ignores cover under the muzzle and passes through it.
    const w3 = makeCleanWorld(19);
    w3.spawnObject('bunker', 3200, 3000, 0);
    const p3 = placePlayer(w3, 'p3', 3070, 3000);
    w3.applyInput(p3, baseInput({ seq: 1, aimAngle: 0 }));
    w3.queueGrenadeStart(p3);
    w3.queueGrenadeEnd(p3);
    w3.step(STEP_SECONDS, STEP_MS);
    const g3 = [...w3.grenades.values()][0];
    assert.ok(g3);
    assert.ok(g3.x > 3136, `старт у дула внутри укрытия под дулом, без отката перед ним: x=${g3.x}`);
    for (let i = 2; i <= 25; i++) {
        w3.step(STEP_SECONDS, i * STEP_MS);
    }
    assert.ok(g3.x > 3264 + GRENADE_RADIUS, `граната пролетела сквозь бункер под дулом: x=${g3.x}`);
});

test('Гранаты из-за укрытия: muzzleIgnoreIds как у пули, отскок от следующего бункера и непробиваемый периметр', () => {
    // A) Cover between center and muzzle, with muzzle beyond its far face (outside muzzleIgnoreIds): start at muzzle, not before cover.
    const a = makeSim(21);
    const pA = placePlayer(a.w, 'p1', 3000, 3000);
    a.w.applyInput(pA, baseInput({ seq: 1, aimAngle: 0 }));
    const muzzleA = muzzlePosition(3000, 3000, 0);
    const wallA = a.w.spawnObject('thinWall', muzzleA.x - 16 - 20, muzzleA.y, 0); // far face 20 px behind muzzle
    a.throwHolding(pA, 1);
    const gA = [...a.w.grenades.values()][0];
    assert.ok(gA);
    assert.ok(gA.x >= muzzleA.x - 1e-6, `старт гранаты у дула за укрытием, без отката: x=${gA.x} muzzle=${muzzleA.x}`);
    assert.equal(gA.ignoreIds?.size ?? 0, 0);
    a.step(5);
    assert.ok(gA.vx > 0 && gA.x > muzzleA.x + 30, 'граната полетела дальше от дула и не отскочила от укрытия позади');
    assert.equal(wallA.health, THIN_WALL_HP);

    // B) Muzzle inside a box (muzzleIgnoreIds): the box is ignored and the bunker beyond it reflects the grenade.
    const b = makeSim(22);
    const pB = placePlayer(b.w, 'p1', 3000, 3000);
    b.w.applyInput(pB, baseInput({ seq: 1, aimAngle: 0 }));
    const muzzleB = muzzlePosition(3000, 3000, 0);
    const boxB = b.w.spawnObject('box', muzzleB.x + 10, muzzleB.y, 0);
    const bunkerB = b.w.spawnObject('bunker', muzzleB.x + 500, muzzleB.y, 0);
    b.throwHolding(pB, 60);
    const gB = [...b.w.grenades.values()][0];
    assert.ok(gB);
    assert.equal(gB.ignoreIds?.has(boxB.id), true);
    assert.equal(gB.ignoreIds?.has(bunkerB.id), false);
    assert.ok(gB.x > boxB.body.position.x, `граната внутри игнорируемого ящика, а не перед ним: x=${gB.x}`);
    const bunkerLeft = bunkerB.body.position.x - 64;
    let bouncedOffBunker = false;
    for (let i = 0; i < 60; i++) {
        assert.ok(gB.x <= bunkerLeft - GRENADE_RADIUS + 0.5, `граната не входит в бункер: x=${gB.x}`);
        if (!bouncedOffBunker) assert.ok(gB.vx > 0, 'до первого отскока граната летит вперёд — ящик её не остановил');
        b.step(1);
        if (gB.vx < 0) {
            assert.ok(
                gB.x > boxB.body.position.x + BOX_HALF + GRENADE_RADIUS,
                'первый отскок уже за ящиком (от бункера)'
            );
            bouncedOffBunker = true;
        }
    }
    assert.ok(bouncedOffBunker, 'о неперекрытом дулом бункере граната отскочила');
    assert.equal(boxB.inWorld, true);

    // C) ignoreIds never disables the arena border: muzzle inside the perimeter wall, grenade spawns inside and bounces.
    const c = makeSim(23);
    const pC = placePlayer(c.w, 'p1', WALL_THICKNESS + 30, 3000);
    c.w.applyInput(pC, baseInput({ seq: 1, aimAngle: Math.PI }));
    c.throwHolding(pC, 30);
    const gC = [...c.w.grenades.values()][0];
    assert.ok(gC);
    for (let i = 0; i < 10; i++) {
        c.step(1);
        assert.ok(gC.x >= WALL_THICKNESS + GRENADE_RADIUS - 0.5, `граната не ушла в стену периметра: x=${gC.x}`);
    }
    assert.ok(gC.vx > 0, 'от стены периметра граната отскочила вправо');
});

test('Гранаты: пуля детонирует после взведения (даже piercing), залп за тик даёт 1 взрыв, укрытие защищает', () => {
    const { w, step } = makeSim(15);
    const p = placePlayer(w, 'p1', 3000, 3000);
    w.queueGrenadeStart(p);
    w.queueGrenadeEnd(p);
    step(1);
    const g = [...w.grenades.values()][0];

    assert.ok(w.lastNowMs - g.bornAtMs < GRENADE_ARM_MS);
    injectBullet(w, {
        x: g.x - 30,
        y: g.y,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 3600,
        ttlSec: 0.05,
        ownerId: p.id
    });
    step(1);
    assert.equal(w.grenades.has(g.id), true, 'в окне взведения пуля не подрывает гранату (нет самоподрыва в дуле)');

    step(Math.round(GRENADE_STOP_MS / STEP_MS));
    assert.ok(w.lastNowMs - g.bornAtMs >= GRENADE_ARM_MS);
    const b1 = injectBullet(w, {
        x: g.x - 60,
        y: g.y,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 3600,
        piercing: true,
        ownerId: 'other'
    });
    const evs = step(1);
    assert.equal(w.grenades.has(g.id), false);
    assert.equal(evs.filter((e) => e.type === 'explosion' && e.kind === 'grenade').length, 1);
    assert.equal(w.projectiles.has(b1.id), false, 'даже piercing-пуля останавливается о гранату');

    // A volley of 16 bullets hits the same stationary grenade in one tick: exactly one explosion and one event.
    const p2 = placePlayer(w, 'p2', 3400, 3400);
    w.applyInput(p2, baseInput({ seq: 1, aimAngle: 0 }));
    w.queueGrenadeStart(p2);
    w.queueGrenadeEnd(p2);
    step(1);
    const g2 = [...w.grenades.values()][0];
    step(Math.round(GRENADE_STOP_MS / STEP_MS));
    for (let i = 0; i < 16; i++) {
        const a = (i / 16) * Math.PI * 2;
        injectBullet(w, {
            x: g2.x + Math.cos(a) * 50,
            y: g2.y + Math.sin(a) * 50,
            dirX: -Math.cos(a),
            dirY: -Math.sin(a),
            speedPxPerSec: 3600,
            piercing: i % 3 === 0,
            ownerId: p2.id
        });
    }
    const volleyEvents = step(1).filter((e) => e.type === 'explosion' && e.kind === 'grenade');
    assert.equal(volleyEvents.length, 1, '16 пуль (часть piercing) в одном тике дают ровно 1 взрыв гранаты');
    assert.equal(w.grenades.has(g2.id), false);

    // A box between the bullet and grenade intercepts the bullet at an earlier t; the grenade behind it survives.
    const p3 = placePlayer(w, 'p3', 4000, 4000);
    w.applyInput(p3, baseInput({ seq: 1, aimAngle: 0 }));
    w.queueGrenadeStart(p3);
    w.queueGrenadeEnd(p3);
    step(1);
    const g3 = [...w.grenades.values()][0];
    step(Math.round(GRENADE_STOP_MS / STEP_MS));
    // Left face of the 128×128 box at g3.x - 120: g3.x - 120 - 64 = g3.x - 184; the bullet crosses it in one tick.
    w.spawnObject('box', g3.x - 120, g3.y, 0);
    const coverBullet = injectBullet(w, {
        x: g3.x - 230,
        y: g3.y,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 3600,
        piercing: true,
        ownerId: p3.id
    });
    const coverEvents = step(1).filter((e) => e.type === 'explosion' && e.kind === 'grenade');
    assert.equal(coverEvents.length, 0);
    assert.equal(w.grenades.has(g3.id), true, 'ящик на луче пули защищает гранату от детонации');
    assert.equal(w.projectiles.has(coverBullet.id), false, 'пуля погасла о ящик, а не долетела до гранаты');
});

test('Гранаты: смерть/офлайн отменяют зарядку без броска, респавн возвращает 2 гранаты, античит раннего respawn', () => {
    const { w, step, nowMs } = makeSim(16);
    const p = placePlayer(w, 'p1', 3000, 3000);

    w.queueGrenadeStart(p);
    step(1);
    assert.equal(p.grenadeCharging, true);
    w.killPlayer(p, nowMs());
    assert.equal(p.grenadeCharging, false);
    assert.equal(p.wantGrenadeStart, false);
    assert.equal(p.wantGrenadeEnd, false);
    w.queueGrenadeEnd(p);
    step(Math.round(2100 / STEP_MS));
    assert.equal(p.isDead, true);
    assert.equal(w.grenades.size, 0);

    w.queueRespawn(p);
    step(1);
    assert.equal(p.isDead, false);
    assert.equal(p.grenadeAmmo, GRENADE_AMMO_COUNT);

    // Throw one grenade and die: early respawn is rejected; after 2 s respawn restores the full grenade supply.
    w.queueGrenadeStart(p);
    step(1);
    w.queueGrenadeEnd(p);
    step(1);
    assert.equal(p.grenadeAmmo, 1);
    w.killPlayer(p, nowMs());
    w.queueRespawn(p);
    step(1);
    assert.equal(p.isDead, true);
    step(Math.round(2100 / STEP_MS));
    w.queueRespawn(p);
    step(1);
    assert.equal(p.isDead, false);
    assert.equal(p.grenadeAmmo, GRENADE_AMMO_COUNT);

    // Going offline while charging clears the charge and queued commands, preventing a phantom throw on resume.
    w.queueGrenadeStart(p);
    step(1);
    assert.equal(p.grenadeCharging, true);
    w.setConnected(p, false);
    assert.equal(p.grenadeCharging, false);
    w.queueGrenadeEnd(p);
    w.setConnected(p, true);
    step(5);
    assert.equal(w.nextGrenadeSeq, 1, 'после офлайна/возврата не было отложенного броска');
    assert.equal(p.grenadeAmmo, GRENADE_AMMO_COUNT);
});

test('Гранаты: взрыв бьёт игроков (включая владельца) и укрытия кроме бункера, цепи гранат/бочек без повторов', () => {
    const { w, step, nowMs } = makeSim(17);
    const thrower = placePlayer(w, 'owner', 3060, 3000);
    const victim = placePlayer(w, 'victim', 2920, 3000);
    const far = placePlayer(w, 'far', 3000 + GRENADE_BLAST_RADIUS + 200, 3000);

    const bunker = w.spawnObject('bunker', 3000, 3220, 0);
    const barrel = w.spawnObject('barrel', 3150, 3000, 0);
    const wall = w.spawnObject('thinWall', 2900, 3120, 0, 0);

    const t0 = nowMs();
    w.grenades.set('chain-a', {
        id: 'chain-a',
        ownerId: thrower.id,
        x: 3000,
        y: 3000,
        prevX: 3000,
        prevY: 3000,
        vx: 0,
        vy: 0,
        rotation: 0,
        decel: 0,
        bornAtMs: t0 - 1000,
        stopAtMs: t0 - 1,
        explodeAtMs: t0 + STEP_MS
    });
    w.grenades.set('chain-b', {
        id: 'chain-b',
        ownerId: victim.id,
        x: 3150,
        y: 3100,
        prevX: 3150,
        prevY: 3100,
        vx: 0,
        vy: 0,
        rotation: 0,
        decel: 0,
        bornAtMs: t0,
        stopAtMs: t0 + GRENADE_STOP_MS,
        explodeAtMs: t0 + 60_000
    });

    const ev1 = step(1).filter((e) => e.type === 'explosion');
    assert.equal(ev1.length, 1, 'сразу взрывается только первая граната');
    assert.equal(ev1[0].type === 'explosion' && ev1[0].kind, 'grenade');
    assert.equal(w.grenades.has('chain-a'), false);
    assert.equal(w.grenades.has('chain-b'), true, 'цепная детонация через очередь с задержкой, не рекурсией в стеке');

    assert.ok(thrower.hp < 100, 'владелец НЕ иммунен к своей гранате (самоурон, как в Java и от бочек)');
    assert.ok(victim.hp < 100);
    assert.equal(far.hp, 100, 'вне радиуса урона игрок не ранен');
    assert.equal(explosionDamageAt(0, GRENADE_BLAST_RADIUS), 100);
    assert.ok(bunker.health === Infinity);
    assert.equal(bunker.body.position.y, 3220);
    assert.equal(w.worldObjects.has(wall.id), false, 'тонкая деревянная стена ломается и удаляется взрывом гранаты');
    assert.equal(wall.inWorld, false);

    const chainSteps = Math.ceil((GRENADE_CHAIN_DELAY_MS + GRENADE_CHAIN_DELAY_MS + 10) / STEP_MS);
    const evChain = step(chainSteps).filter((e) => e.type === 'explosion');
    const grenadeKinds = evChain.filter((e) => e.type === 'explosion' && e.kind === 'grenade');
    const barrelKinds = evChain.filter((e) => e.type === 'explosion' && e.kind === 'barrel');
    assert.equal(grenadeKinds.length, 1);
    assert.equal(grenadeKinds[0].type === 'explosion' && grenadeKinds[0].id, 'chain-b');
    assert.equal(barrelKinds.length, 1);
    assert.equal(barrelKinds[0].type === 'explosion' && barrelKinds[0].id, barrel.id);
    assert.equal(w.grenades.size, 0);

    const evAfter = step(120).filter((e) => e.type === 'explosion');
    assert.equal(evAfter.filter((e) => e.type === 'explosion' && e.kind === 'grenade').length, 0);
    assert.equal(evAfter.filter((e) => e.type === 'explosion' && e.id === barrel.id).length, 0);

    // Reverse chain: a barrel explosion detonates a nearby grenade.
    const w2 = makeCleanWorld(18);
    const b2 = w2.spawnObject('barrel', 2500, 2500, 0);
    w2.grenades.set('near-barrel', {
        id: 'near-barrel',
        ownerId: 'nobody',
        x: 2650,
        y: 2500,
        prevX: 2650,
        prevY: 2500,
        vx: 0,
        vy: 0,
        rotation: 0,
        decel: 0,
        bornAtMs: 0,
        stopAtMs: -1,
        explodeAtMs: 999_999
    });
    w2.queueExplosion(b2.id, 0);
    let chainExplodedGrenade = false;
    for (let i = 1; i <= 20; i++) {
        w2.step(STEP_SECONDS, i * STEP_MS);
        for (const ev of w2.drainEvents()) {
            if (ev.type === 'explosion' && ev.kind === 'grenade' && ev.id === 'near-barrel')
                chainExplodedGrenade = true;
        }
    }
    assert.ok(chainExplodedGrenade, 'взрыв бочки детонирует гранату в её радиусе урона');
});
