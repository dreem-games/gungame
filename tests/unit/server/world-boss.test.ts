import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { isSpawnUnseenByPlayers } from '../../../server/mapGen.ts';
import { World } from '../../../server/World.ts';
import {
    BLAST_PUSH_RADIUS,
    BOSS_BULLET_DAMAGE,
    BOSS_BULLET_SPEED,
    BOSS_ID,
    BOSS_MAX_HP,
    BOSS_RADIUS,
    BOSS_RESPAWN_MIN_DIST,
    BOSS_RESPAWN_MS,
    EXPLOSION_VISUAL_RADIUS,
    HORDE_DURATION_MS,
    HEALTH_MAX,
    RESPAWN_DELAY_MS,
    STEP_MS,
    STEP_SECONDS,
    WALL_THICKNESS,
    ZB_DEATH_BURN_MS,
    ZOMBIE_BOSS_MAX_HP
} from '../../../shared/constants.ts';
import { bossArmMuzzlePosition } from '../../../shared/geometry.ts';
import { parseServerMessage } from '../../../shared/validators.ts';

import {
    baseInput,
    bodyInEngine,
    countBodyInEngine,
    expectedEnemyMaxHp,
    injectBullet,
    placePlayer
} from './worldTestUtils.ts';

function makeBossWorld(bossCount: 0 | 1 = 1, seed = 11): World {
    const world = new World({ seed, mapSeed: 42, bossCount });
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
    world.drainEvents();
    return world;
}

function placeBoss(world: World, x: number, y: number, angle = 0): void {
    const boss = world.boss;
    assert.ok(boss);
    if (!boss.inWorld) {
        Matter.Composite.add(world.engine.world, boss.body);
        boss.inWorld = true;
        boss.everSpawned = true;
    }
    Matter.Body.setPosition(boss.body, { x, y });
    Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });
    boss.body.force.x = 0;
    boss.body.force.y = 0;
    Matter.Body.setAngle(boss.body, angle);
    boss.hp = expectedEnemyMaxHp(BOSS_MAX_HP, world);
    boss.knockback = { x: 0, y: 0 };
}

function stepTicks(world: World, count: number, startMs: number): number {
    let nowMs = startMs;
    for (let i = 1; i <= count; i++) {
        nowMs = startMs + i * STEP_MS;
        world.step(STEP_SECONDS, nowMs);
    }
    return nowMs;
}

test('World босс: по умолчанию выключен в чистом World, при bossCount=1 одно тело и вне players', () => {
    const plain = makeBossWorld(0);
    assert.equal(plain.boss, null);
    stepTicks(plain, 10, 0);
    assert.equal(plain.buildPlayerStates().length, 0);

    const world = makeBossWorld(1);
    assert.ok(world.boss);
    assert.equal(world.boss.inWorld, false, 'до первого тика тело ещё не добавлено');
    const p = placePlayer(world, 'p1', 3000, 3000);
    stepTicks(world, 5, 0);

    const boss = world.boss;
    assert.ok(boss && boss.inWorld && boss.everSpawned);
    assert.equal(world.players.has(BOSS_ID), false);
    assert.equal(world.players.size, 1);
    assert.equal(countBodyInEngine(world, boss.body), 1);
    assert.equal(boss.body.circleRadius, BOSS_RADIUS);
    assert.equal(boss.hp, expectedEnemyMaxHp(BOSS_MAX_HP, world));

    const distToPlayer = Math.hypot(boss.body.position.x - 3000, boss.body.position.y - 3000);
    assert.ok(distToPlayer >= BOSS_RESPAWN_MIN_DIST, `первый спавн далеко от игрока: ${distToPlayer}`);
    assert.ok(boss.body.position.x >= WALL_THICKNESS + BOSS_RADIUS - 1);

    const states = world.buildPlayerStates();
    assert.equal(states.length, 2);
    const bs = states.find((s) => s.id === BOSS_ID);
    assert.ok(bs);
    assert.equal(bs.hp, 100);
    assert.equal(bs.isDead, false);
    assert.equal(bs.teleportSeq, boss.teleportSeq);
    assert.ok(p.hp >= 0);
});

test('World босс: бесконечный боезапас без перезарядки, чередование стволов и убийство 4 попаданиями', () => {
    assert.ok(4 * BOSS_BULLET_DAMAGE >= HEALTH_MAX && 3 * BOSS_BULLET_DAMAGE < HEALTH_MAX);

    const world = makeBossWorld(1);
    const player = placePlayer(world, 'p1', 3000, 3000);
    world.step(STEP_SECONDS, STEP_MS);
    placeBoss(world, 2300, 3000, 0);
    Matter.Body.setPosition(player.body, { x: 3000, y: 3000 });

    const barrelSigns: number[] = [];
    let nowMs = STEP_MS;
    let deathAtMs = -1;
    let firstShotAtMs = -1;
    let lastShotMs = -1;
    let maxShotGapMs = 0;
    let shotsInSixSec = 0;

    for (let i = 1; i <= 360; i++) {
        nowMs += STEP_MS;
        // Keep the player alive for the first 6 s while checking that there is no magazine or long reload.
        if (player.isDead) {
            player.isDead = false;
            player.inWorld = true;
            Matter.Composite.add(world.engine.world, player.body);
        }
        player.hp = 100;
        player.input.trigger = false;
        const bossBefore = world.boss;
        assert.ok(bossBefore);
        const preBx = bossBefore.body.position.x;
        const preBy = bossBefore.body.position.y;
        world.step(STEP_SECONDS, nowMs);

        for (const ev of world.drainEvents()) {
            if (ev.type !== 'playerShot' || ev.playerId !== BOSS_ID) continue;
            if (lastShotMs >= 0) maxShotGapMs = Math.max(maxShotGapMs, nowMs - lastShotMs);
            lastShotMs = nowMs;
            shotsInSixSec += 1;
            const boss = world.boss;
            assert.ok(boss);
            // The server muzzle uses the body position BEFORE Engine.update (preBx/preBy) and the NEW body angle
            // (decision.rotation, applied by setAngle before fireBossProjectile and unchanged for a circle in Engine.update).
            const postAngle = boss.body.angle;
            const m0 = bossArmMuzzlePosition(preBx, preBy, postAngle, boss.ai.armAngles[0], -1);
            const m1 = bossArmMuzzlePosition(preBx, preBy, postAngle, boss.ai.armAngles[1], 1);
            const d0 = Math.hypot(ev.x - m0.x, ev.y - m0.y);
            const d1 = Math.hypot(ev.x - m1.x, ev.y - m1.y);
            assert.ok(Math.min(d0, d1) < 0.1, `выстрел из дула ствола (отклонение ${Math.min(d0, d1).toFixed(3)})`);
            barrelSigns.push(d0 < d1 ? -1 : 1);
        }
    }
    assert.ok(shotsInSixSec > 40, `за 6 с без перезарядки много выстрелов: ${shotsInSixSec}`);
    assert.ok(maxShotGapMs < 1000, `максимальный интервал ${maxShotGapMs} мс — без 2700 мс перезарядки`);
    assert.ok(barrelSigns.length >= 4);
    for (let i = 1; i < Math.min(barrelSigns.length, 30); i++) {
        assert.notEqual(barrelSigns[i], barrelSigns[i - 1], 'стрельба чередует верхний и нижний стволы');
    }

    // Explicitly check shots on ticks with nonzero body rotation (initial angle −1.1 outside the 0.5 rad dead zone):
    // catches using preAngle instead of the firing tick's angle.
    {
        const turnWorld = makeBossWorld(1);
        const tp = placePlayer(turnWorld, 'tp', 3000, 3000);
        placeBoss(turnWorld, 2300, 3000, -1.1);
        Matter.Body.setPosition(tp.body, { x: 3000, y: 3000 });
        let tNow = 0;
        let turningShots = 0;
        let shotsChecked = 0;
        for (let i = 1; i <= 360; i++) {
            tNow += STEP_MS;
            if (tp.isDead) {
                tp.isDead = false;
                tp.inWorld = true;
                Matter.Composite.add(turnWorld.engine.world, tp.body);
            }
            tp.hp = 100;
            tp.input.trigger = false;
            const bBefore = turnWorld.boss;
            assert.ok(bBefore);
            const preBx = bBefore.body.position.x;
            const preBy = bBefore.body.position.y;
            const preA = bBefore.body.angle;
            turnWorld.step(STEP_SECONDS, tNow);
            for (const ev of turnWorld.drainEvents()) {
                if (ev.type !== 'playerShot' || ev.playerId !== BOSS_ID) continue;
                const b = turnWorld.boss;
                assert.ok(b);
                const postA = b.body.angle;
                const turnedThisTick = Math.abs(Math.atan2(Math.sin(postA - preA), Math.cos(postA - preA))) > 1e-3;
                const m0 = bossArmMuzzlePosition(preBx, preBy, postA, b.ai.armAngles[0], -1);
                const m1 = bossArmMuzzlePosition(preBx, preBy, postA, b.ai.armAngles[1], 1);
                const d0 = Math.hypot(ev.x - m0.x, ev.y - m0.y);
                const d1 = Math.hypot(ev.x - m1.x, ev.y - m1.y);
                const idx = d0 <= d1 ? 0 : 1;
                const sign: -1 | 1 = d0 <= d1 ? -1 : 1;
                assert.ok(
                    Math.min(d0, d1) < 0.1,
                    `дуло по пост-шаг углу совпадает с событием (err=${Math.min(d0, d1)})`
                );
                shotsChecked += 1;
                if (turnedThisTick) {
                    turningShots += 1;
                    const mPre = bossArmMuzzlePosition(preBx, preBy, preA, b.ai.armAngles[idx], sign);
                    assert.ok(
                        Math.hypot(ev.x - mPre.x, ev.y - mPre.y) > 0.5,
                        'на тике поворота корпуса preAngle дал бы ложную позицию дула (> 0.5 px)'
                    );
                }
            }
        }
        assert.ok(shotsChecked > 0, 'в поворотном прогоне есть выстрелы босса');
        assert.ok(turningShots >= 1, `есть выстрелы на тиках с поворотом корпуса > 1e-3 рад (${turningShots})`);
    }

    // Unmodified combat without adjusting HP: death in 4 hits shortly after the burst begins.
    const lethalWorld = makeBossWorld(1, 17);
    const lp = placePlayer(lethalWorld, 'lp', 3000, 3000);
    lethalWorld.step(STEP_SECONDS, STEP_MS);
    placeBoss(lethalWorld, 2300, 3000, 0);
    Matter.Body.setPosition(lp.body, { x: 3000, y: 3000 });
    let lNow = STEP_MS;
    for (let i = 1; i <= 180 && !lp.isDead; i++) {
        lNow += STEP_MS;
        lethalWorld.step(STEP_SECONDS, lNow);
        for (const ev of lethalWorld.drainEvents()) {
            if (ev.type === 'playerShot' && ev.playerId === BOSS_ID && firstShotAtMs < 0) firstShotAtMs = lNow;
        }
        if (lp.isDead) deathAtMs = lNow;
    }
    assert.ok(firstShotAtMs > 0, 'босс начал стрелять по видимому игроку');
    assert.ok(
        deathAtMs > 0 && deathAtMs - firstShotAtMs <= 2000,
        `убил игрока за ${deathAtMs - firstShotAtMs} мс от первого выстрела`
    );
    assert.equal(lp.hp, 0);

    // Exactly 4 hits: 3 leave 22 HP, the fourth kills.
    const world2 = makeBossWorld(1);
    const target = placePlayer(world2, 'victim', 3000, 3000);
    placeBoss(world2, 1800, 4500, 0); // beyond BOSS_FIRE_RANGE, so the boss itself does not shoot the victim
    for (let hit = 1; hit <= 4; hit++) {
        injectBullet(world2, {
            x: 2930,
            y: 3000,
            dirX: 1,
            dirY: 0,
            speedPxPerSec: BOSS_BULLET_SPEED,
            damage: BOSS_BULLET_DAMAGE,
            ownerId: BOSS_ID
        });
        const boss = world2.boss;
        assert.ok(boss);
        Matter.Body.setPosition(boss.body, { x: 1800, y: 4500 });
        world2.step(STEP_SECONDS, hit * STEP_MS * 2);
        if (hit < 4) {
            assert.equal(target.hp, HEALTH_MAX - hit * BOSS_BULLET_DAMAGE);
            assert.equal(target.isDead, false);
        }
    }
    assert.equal(target.hp, 0);
    assert.equal(target.isDead, true);

    // Human respawn works normally.
    world2.queueRespawn(target);
    world2.step(STEP_SECONDS, 4 * STEP_MS * 2 + RESPAWN_DELAY_MS + STEP_MS);
    assert.equal(target.isDead, false);
    assert.equal(target.hp, 100);
});

test('World босс: пули игроков ранят босса, свои пули нет, укрытия и отсутствие регенерации', () => {
    const world = makeBossWorld(1);
    placePlayer(world, 'shooter', 1000, 1000); // far away: boss hunts, but its position is held manually
    stepTicks(world, 2, 0);
    const boss = world.boss;
    assert.ok(boss);
    placeBoss(world, 3000, 3000, 0);

    const pin = (x: number, y: number) => () => {
        Matter.Body.setPosition(boss.body, { x, y });
        boss.knockback.x = 0;
        boss.knockback.y = 0;
    };
    const keepAt = pin(3000, 3000);

    // 1) A player bullet hits the boss (55 rifle damage).
    let t = 1000;
    const hpBefore = boss.hp;
    injectBullet(world, {
        x: 2700,
        y: 3000,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 3600,
        damage: 55,
        ownerId: 'shooter',
        piercing: true
    });
    for (let k = 0; k < 20 && boss.hp === hpBefore; k++) {
        keepAt();
        t += STEP_MS;
        world.step(STEP_SECONDS, t);
    }
    assert.equal(boss.hp, hpBefore - 55);
    const normalized = world.buildPlayerStates().find((s) => s.id === BOSS_ID);
    assert.ok(normalized);
    assert.equal(normalized.hp, Math.ceil(((hpBefore - 55) * 100) / hpBefore));

    // 2) The boss's own bullet does not damage it.
    const ownHp = boss.hp;
    for (let k = 0; k < 10; k++) {
        injectBullet(world, { x: 2920, y: 3000, dirX: 1, dirY: 0, speedPxPerSec: 3600, damage: 50, ownerId: BOSS_ID });
        keepAt();
        t += STEP_MS;
        world.step(STEP_SECONDS, t);
    }
    assert.equal(boss.hp, ownHp);

    // 3) Another player hit causes damage, then 10 s without nearby targets: HP does not increase.
    injectBullet(world, { x: 2920, y: 3000, dirX: 1, dirY: 0, speedPxPerSec: 3600, damage: 50, ownerId: 'shooter' });
    for (let k = 0; k < 10 && boss.hp === ownHp; k++) {
        keepAt();
        t += STEP_MS;
        world.step(STEP_SECONDS, t);
    }
    assert.equal(boss.hp, ownHp - 50);
    const afterHits = boss.hp;
    // Remove the shooter from the world: the idle boss neither moves nor regenerates.
    world.setConnected(world.players.get('shooter')!, false);
    for (let i = 1; i <= 600; i++) {
        keepAt();
        world.step(STEP_SECONDS, t + i * STEP_MS);
    }
    assert.equal(boss.hp, afterHits, 'у босса нет пассивной регенерации HP');

    // 4) A bunker between shooter and boss stops the bullet.
    world.spawnObject('bunker', 2880, 3000);
    const hpBeforeCover = boss.hp;
    injectBullet(world, { x: 2780, y: 3000, dirX: 1, dirY: 0, speedPxPerSec: 3600, damage: 55, ownerId: 'shooter' });
    for (let k = 0; k < 10; k++) {
        keepAt();
        world.step(STEP_SECONDS, 20_000 + k * STEP_MS);
    }
    assert.equal(boss.hp, hpBeforeCover);

    // 5) A boss bullet (not piercing) stops at thinWall and damages it.
    const clean = makeBossWorld(1);
    const tw = clean.spawnObject('thinWall', 3200, 3000);
    placeBoss(clean, 3000, 3000, 0);
    const thp = tw.health;
    injectBullet(clean, {
        x: 3150,
        y: 3000,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: BOSS_BULLET_SPEED,
        damage: BOSS_BULLET_DAMAGE,
        ownerId: BOSS_ID
    });
    stepTicks(clean, 3, 50_000);
    assert.ok(tw.health < thp || !clean.worldObjects.has(tw.id), 'деревянная стена получила урон от пули босса');
});

test('World босс: переключение цели при попадании пули другого игрока через stepBullets', () => {
    const world = makeBossWorld(1);
    placePlayer(world, 'eastTarget', 3600, 3000);
    placePlayer(world, 'southAttacker', 3000, 3900);
    placePlayer(world, 'southNear', 3000, 3450);
    stepTicks(world, 1, 0);
    const boss = world.boss;
    assert.ok(boss);
    placeBoss(world, 3000, 3000, 0);
    boss.ai.targetId = 'eastTarget';
    boss.ai.retargetReadyAtMs = 0;

    injectBullet(world, {
        x: 3000,
        y: 3250,
        dirX: 0,
        dirY: -1,
        speedPxPerSec: 2400,
        damage: 55,
        ownerId: 'southAttacker'
    });
    let t = 0;
    for (let k = 0; k < 10 && boss.ai.targetId !== 'southNear'; k++) {
        Matter.Body.setPosition(boss.body, { x: 3000, y: 3000 });
        t += STEP_MS;
        world.step(STEP_SECONDS, t);
    }

    assert.equal(boss.ai.targetId, 'southNear', 'переключился на ближайшего игрока со стороны прилёта пули');
});

test('World босс: смерть от реальной пули — ровно 1 взрыв, урон/отброс, копоть, удаление тела и респавн вдали', () => {
    const world = makeBossWorld(1);
    const shooter = placePlayer(world, 'shooter', 2650, 3000);
    stepTicks(world, 2, 0);
    const boss = world.boss;
    assert.ok(boss);
    placeBoss(world, 3000, 3000, 0);
    const bunker = world.spawnObject('bunker', 3000 + 180, 3000);
    boss.hp = 30;
    world.drainEvents();

    injectBullet(world, {
        x: 2850,
        y: 3000,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 3600,
        damage: 55,
        ownerId: shooter.id
    });
    let now = 1000;
    for (let k = 0; k < 10 && boss.inWorld; k++) {
        Matter.Body.setPosition(boss.body, { x: 3000, y: 3000 });
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
    }

    assert.equal(boss.inWorld, false);
    assert.equal(boss.hp, 0);
    assert.equal(bodyInEngine(world, boss.body), false);
    assert.equal(
        world.buildPlayerStates().some((s) => s.id === BOSS_ID),
        false
    );

    const allEv = world.drainEvents();
    assert.equal(allEv.filter((e) => e.type === 'explosion' && e.id === BOSS_ID).length, 1, 'ровно один взрыв босса');
    assert.equal(world.scorches.size, 1);
    assert.ok(world.scorches.has('scorch-boss-1'));
    assert.ok(bunker.inWorld && world.worldObjects.has(bunker.id), 'бункер неуязвим для взрыва босса');

    // Measure damage/knockback to the nearby player and immunity of the distant player from the boss explosion.
    const worldB = makeBossWorld(1, 21);
    const pNear = placePlayer(worldB, 'pNear', 3300, 3000);
    const pFar = placePlayer(worldB, 'pFar', 3000 + BLAST_PUSH_RADIUS + 400, 3000);
    worldB.step(STEP_SECONDS, STEP_MS);
    placeBoss(worldB, 3000, 3000, 0);
    worldB.projectiles.clear();
    worldB.drainEvents();
    const hpNearBefore = pNear.hp;
    worldB.damageBoss(BOSS_MAX_HP + 10, 2000);

    const deathEvents = worldB.drainEvents();
    assert.equal(deathEvents.filter((e) => e.type === 'explosion' && e.id === BOSS_ID).length, 1);
    assert.ok(pNear.hp < hpNearBefore, 'ближний игрок получил взрывной урон при смерти босса');
    assert.ok(Math.hypot(pNear.knockback.x, pNear.knockback.y) > 100, 'ближний игрок получил отброс');
    assert.equal(pFar.hp, 100, 'дальний игрок за пределами радиуса не получил урона');

    // Repeated damage to the dead boss is a strict no-op, without a second explosion.
    const scorchCountAfterFirst = worldB.scorches.size;
    worldB.drainEvents();
    worldB.damageBoss(500, 2001);
    assert.equal(worldB.drainEvents().length, 0);
    assert.equal(worldB.scorches.size, scorchCountAfterFirst);

    // After the boss dies, the horde/soundtrack phase begins (HORDE_DURATION_MS = 181.2 s):
    // the boss does NOT respawn before the soundtrack ends (even after the old BOSS_RESPAWN_MS = 12 s), but does after hordeEndMs.
    const seqBefore = boss.teleportSeq;
    const bAfterShort = worldB.boss;
    assert.ok(bAfterShort);
    const tDeathMs = 2000;
    const respawnBeforeHordeEnd = tDeathMs + BOSS_RESPAWN_MS + 500; // 12.5 s > old BOSS_RESPAWN_MS
    const keepBothAlive = (): void => {
        for (const st of [pNear, pFar]) {
            st.isDead = false;
            st.hp = 100;
            if (!st.inWorld) {
                Matter.Composite.add(worldB.engine.world, st.body);
                st.inWorld = true;
            }
        }
    };
    for (const stepTo of [tDeathMs + 200, respawnBeforeHordeEnd, tDeathMs + HORDE_DURATION_MS - 50]) {
        keepBothAlive();
        worldB.step(STEP_SECONDS, stepTo);
        assert.equal(
            bAfterShort.inWorld,
            false,
            `босс не возрождается до конца саундтрека (проверка t=${stepTo - tDeathMs} мс)`
        );
    }
    assert.ok(HORDE_DURATION_MS > BOSS_RESPAWN_MS, 'длительность саундтрека длиннее прежних 12 с');

    let respawnMs = tDeathMs + HORDE_DURATION_MS - 50;
    for (let i = 0; i < 120 && !bAfterShort.inWorld; i++) {
        keepBothAlive();
        Matter.Body.setPosition(pNear.body, { x: 3300, y: 3000 });
        Matter.Body.setPosition(pFar.body, { x: 3000 + BLAST_PUSH_RADIUS + 400, y: 3000 });
        respawnMs += STEP_MS;
        worldB.step(STEP_SECONDS, respawnMs);
    }
    assert.ok(respawnMs >= tDeathMs + HORDE_DURATION_MS - 1, 'респавн наступил не раньше конца саундтрека');
    assert.equal(bAfterShort.inWorld, true, 'после окончания саундтрека босс возродился');
    assert.equal(bAfterShort.kind, 'zombie', 'после орды возродился зомби-босс');
    assert.equal(bAfterShort.hp, expectedEnemyMaxHp(ZOMBIE_BOSS_MAX_HP, worldB));
    assert.ok(bAfterShort.teleportSeq > seqBefore, 'teleportSeq вырос — клиент сделает snap');
    assert.equal(countBodyInEngine(worldB, bAfterShort.body), 1, 'тело ровно одно в Composite');
    assert.equal(
        worldB.buildPlayerStates().find((s) => s.id === BOSS_ID)?.bossKind,
        'zombie',
        'PlayerState зомби-босса несёт bossKind: zombie'
    );
    for (const st of [pNear, pFar]) {
        assert.ok(st.inWorld, `игрок ${st.id} жив при проверке точки респавна`);
        const d = Math.hypot(
            bAfterShort.body.position.x - st.body.position.x,
            bAfterShort.body.position.y - st.body.position.y
        );
        assert.ok(d >= BOSS_RESPAWN_MIN_DIST - 1, `респавн далеко от живого игрока ${st.id}: ${d}`);
    }

    // Zombie boss death: first ZB_DEATH_BURN_MS of burning (isDead: true, bossKind: 'zombie'), then exactly one explosion
    // of kind 'blood' with body angle and no scorch/horde/AoE; the robot respawns BOSS_RESPAWN_MS AFTER the explosion.
    const scorchesBeforeZbDeath = worldB.scorches.size;
    const hEndBeforeZbDeath = worldB.hordeEndMs;
    const zbDeathPos = { x: bAfterShort.body.position.x, y: bAfterShort.body.position.y };
    worldB.drainEvents();
    const zbKillNow = respawnMs + 10;
    worldB.damageBoss(ZOMBIE_BOSS_MAX_HP + 10, zbKillNow);
    assert.equal(bAfterShort.inWorld, false, 'зомби-босс убит');
    assert.equal(bAfterShort.kind, 'zombie', 'пока тело горит, kind остаётся zombie');
    assert.equal(bAfterShort.zbDeathExplodeAtMs, zbKillNow + ZB_DEATH_BURN_MS);
    assert.equal(bAfterShort.respawnAtMs, zbKillNow + ZB_DEATH_BURN_MS + BOSS_RESPAWN_MS);
    assert.equal(worldB.scorches.size, scorchesBeforeZbDeath, 'смерть зомби-босса не создаёт копоть');
    assert.equal(worldB.hordeEndMs, hEndBeforeZbDeath, 'смерть зомби-босса не трогает поля орды');
    assert.equal(worldB.isHordeActive(zbKillNow), false);
    assert.deepEqual(worldB.drainEvents(), [], 'в момент гибели взрыва ещё нет — тело разгорается');
    const burningEntry = worldB.buildPlayerStates().find((s) => s.id === BOSS_ID);
    assert.ok(burningEntry && burningEntry.isDead && burningEntry.hp === 0 && burningEntry.bossKind === 'zombie');

    const seqBeforeRobotReturn = bAfterShort.teleportSeq;
    const bloodEvents: unknown[] = [];
    while (bAfterShort.zbDeathExplodeAtMs > 0) {
        keepBothAlive();
        respawnMs += STEP_MS;
        worldB.step(STEP_SECONDS, respawnMs);
        for (const e of worldB.drainEvents()) {
            if (e.type === 'explosion' && e.kind === 'blood') bloodEvents.push(e);
        }
        if (bAfterShort.zbDeathExplodeAtMs > 0) {
            assert.equal(bloodEvents.length, 0, 'до окончания разгорания blood-взрыва нет');
        }
    }
    assert.ok(
        respawnMs >= zbKillNow + ZB_DEATH_BURN_MS - STEP_MS - 1e-4 &&
            respawnMs <= zbKillNow + ZB_DEATH_BURN_MS + STEP_MS + 1e-4
    );
    assert.equal(bloodEvents.length, 1, 'после разгорания ровно один explosion kind blood');
    assert.deepEqual(bloodEvents[0], {
        type: 'explosion',
        id: BOSS_ID,
        kind: 'blood',
        x: Math.round(zbDeathPos.x * 10) / 10,
        y: Math.round(zbDeathPos.y * 10) / 10,
        radius: EXPLOSION_VISUAL_RADIUS,
        angle: Math.round(Math.atan2(Math.sin(bAfterShort.body.angle), Math.cos(bAfterShort.body.angle)) * 1000) / 1000
    });
    assert.equal(bAfterShort.kind, 'robot', 'в момент взрыва kind переключается на robot');
    assert.equal(
        worldB.buildPlayerStates().some((s) => s.id === BOSS_ID),
        false,
        'после взрыва записи босса нет'
    );

    // Robot returns BOSS_RESPAWN_MS (12 s) after the zombie boss corpse explodes, without bossKind.
    for (let i = 0; i < 2000 && !bAfterShort.inWorld; i++) {
        keepBothAlive();
        respawnMs += STEP_MS;
        worldB.step(STEP_SECONDS, respawnMs);
        worldB.drainEvents();
    }
    assert.ok(bAfterShort.inWorld, 'робот возродился в пределах 2000 тиков после взрыва зомби-босса');
    assert.ok(respawnMs >= zbKillNow + ZB_DEATH_BURN_MS + BOSS_RESPAWN_MS - STEP_MS - 1);
    assert.equal(bAfterShort.kind, 'robot');
    assert.equal(bAfterShort.hp, expectedEnemyMaxHp(BOSS_MAX_HP, worldB));
    assert.ok(bAfterShort.teleportSeq > seqBeforeRobotReturn);
    assert.equal('bossKind' in (worldB.buildPlayerStates().find((s) => s.id === BOSS_ID) ?? {}), false);

    // The robot's next death again produces a 'barrel' explosion and a NEW unique scorch ID for the new lifeSeq.
    const lifeSeqBeforeSecond = bAfterShort.lifeSeq;
    const posSecondDeath = { x: bAfterShort.body.position.x, y: bAfterShort.body.position.y };
    worldB.drainEvents();
    worldB.damageBoss(BOSS_MAX_HP + 10, respawnMs + 10);
    assert.ok(bAfterShort.lifeSeq > lifeSeqBeforeSecond, 'lifeSeq вырос');
    const secondExplosions = worldB.drainEvents().filter((e) => e.type === 'explosion' && e.id === BOSS_ID);
    assert.equal(secondExplosions.length, 1);
    assert.equal(secondExplosions[0].type === 'explosion' ? secondExplosions[0].kind : '', 'barrel');
    const secondScorchId = `scorch-boss-${bAfterShort.lifeSeq}`;
    assert.notEqual(secondScorchId, 'scorch-boss-1');
    const secondScorch = worldB.scorches.get(secondScorchId);
    assert.ok(secondScorch, `создан новый след ${secondScorchId}`);
    assert.ok(Math.abs(secondScorch.x - posSecondDeath.x) < 0.2 && Math.abs(secondScorch.y - posSecondDeath.y) < 0.2);
});

test('World босс: взрывы бочек ранят и отбрасывают босса, а взрыв босса вызывает цепной взрыв бочек', () => {
    const world = makeBossWorld(1);
    stepTicks(world, 1, 0);
    placeBoss(world, 3000, 3000, 0);
    const boss = world.boss;
    assert.ok(boss);

    const barrel = world.spawnObject('barrel', 3000 + 80, 3000);
    const hpBefore = boss.hp;
    world.queueExplosion(barrel.id, world.lastNowMs + 1);
    world.step(STEP_SECONDS, world.lastNowMs + 10);
    assert.ok(boss.hp < hpBefore, `взрыв бочки ранит босса: было ${hpBefore}, стало ${boss.hp}`);
    assert.ok(Math.hypot(boss.knockback.x, boss.knockback.y) > 0, 'взрыв бочки отбрасывает босса');

    const clean = makeBossWorld(1, 33);
    clean.step(STEP_SECONDS, STEP_MS);
    placeBoss(clean, 4000, 4000, 0);
    const chainBarrel = clean.spawnObject('barrel', 4000 + 120, 4000);
    clean.drainEvents();
    const b = clean.boss;
    assert.ok(b);
    clean.damageBoss(b.hp + 1, 100);
    assert.equal(chainBarrel.inWorld, true, 'соседняя бочка ещё не взорвалась мгновенно — ждёт очередь цепи');
    stepTicks(clean, 10, 100);
    assert.equal(clean.worldObjects.has(chainBarrel.id), false, 'соседняя бочка взорвалась в цепочке от босса');
});

test('World босс (реальная карта mapSeed=42, настоящая физика): стоящий игрок убит во всех ранее зацикленных точках', () => {
    const spots: ReadonlyArray<readonly [number, number, number]> = [
        [1900, 4900, 12345],
        [2500, 1900, 12345],
        [3100, 2500, 12345],
        [3072, 1000, 77],
        [5664, 2451, 7]
    ];
    for (const [px, py, seed] of spots) {
        const world = new World({ seed, mapSeed: 42, bossCount: 1 });
        const player = placePlayer(world, 'p1', px, py);
        let nowMs = 0;
        let killMs = -1;
        const maxMs = 75_000;
        for (let i = 1; i <= Math.ceil(maxMs / STEP_MS); i++) {
            nowMs += STEP_MS;
            if (seed === 77) Matter.Body.setPosition(player.body, { x: px, y: py });
            world.step(STEP_SECONDS, nowMs);
            world.drainEvents();
            if (player.isDead) {
                killMs = nowMs;
                break;
            }
        }
        assert.ok(
            killMs > 0 && killMs <= 60_000,
            `игрок (${px}, ${py}) seed ${seed} убит за ${killMs} мс вместо лайвлока`
        );
        assert.equal(player.hp, 0);
        assert.equal(world.boss?.inWorld, true, 'босс жив после убийства');
    }
});

test('Валидатор v3 принимает босса в players, его выстрелы и взрыв с id босса', () => {
    const msg = {
        v: 3,
        type: 'snapshot',
        baseline: true,
        tick: 10,
        serverTimeMs: 166,
        self: {
            id: 'p1',
            x: 3000,
            y: 3000,
            vx: 0,
            vy: 0,
            rotation: 0,
            hp: 74,
            isDead: false,
            teleportSeq: 0,
            stamina: 100,
            weaponId: 'rifle',
            ammo: 5,
            reloadRemainingMs: 0,
            switchRemainingMs: 0,
            respawnRemainingMs: 0,
            grenadeAmmo: 2
        },
        players: [
            {
                id: BOSS_ID,
                x: 3500,
                y: 3000,
                vx: 120,
                vy: 0,
                rotation: 0.5,
                hp: 88,
                isDead: false,
                teleportSeq: 1
            }
        ],
        objects: [],
        removedPlayers: [],
        removedObjects: [],
        events: [
            { type: 'playerShot', playerId: BOSS_ID, weaponId: 'assaultRifle', x: 3650, y: 2920, angle: 0.4 },
            { type: 'explosion', id: BOSS_ID, kind: 'barrel', x: 3500, y: 3000, radius: 500 }
        ]
    };
    const parsed = parseServerMessage(msg);
    assert.ok(parsed && parsed.type === 'snapshot');
    assert.equal(parsed.players[0].id, BOSS_ID);
    assert.equal(parsed.events.length, 2);
});

test('World первый спавн босса: chooseBossSpawn получает зрителей — босс вне экрана игрока и не ближе BOSS_RESPAWN_MIN_DIST', () => {
    const world = makeBossWorld(1, 11);
    const p = placePlayer(world, 'p1', 3072, 3072);
    world.applyInput(p, baseInput({ seq: 1, viewRadius: 2715, viewHalfWidth: 1280, viewHalfHeight: 720 }));
    world.step(STEP_SECONDS, STEP_MS);

    const boss = world.boss;
    assert.ok(boss && boss.inWorld, 'босс появился на первом шаге при живом игроке');
    const bx = boss.body.position.x;
    const by = boss.body.position.y;
    const viewers = [
        {
            x: p.body.position.x,
            y: p.body.position.y,
            viewRadius: p.viewRadius,
            viewHalfWidth: p.viewHalfWidth,
            viewHalfHeight: p.viewHalfHeight
        }
    ];
    assert.ok(isSpawnUnseenByPlayers(viewers, bx, by, BOSS_RADIUS, world.worldSize), 'босс появился вне экрана игрока');
    assert.ok(Math.hypot(bx - 3072, by - 3072) >= BOSS_RESPAWN_MIN_DIST, 'при этом соблюдён порог дистанции 2400');
});
