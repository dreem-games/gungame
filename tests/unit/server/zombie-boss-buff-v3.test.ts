import assert from 'node:assert/strict';
import test from 'node:test';

import Matter from 'matter-js';

import { isSegmentBlocked } from '../../../server/bossAi.ts';
import { defaultRespawnMs } from '../../../server/mapGen.ts';
import { World } from '../../../server/World.ts';
import type { ServerBoss } from '../../../server/World.ts';
import { createZombieBossAiState, stepZombieBossAi } from '../../../server/zombieBossAi.ts';
import type { ZombieBossAiInput } from '../../../server/zombieBossAi.ts';
import {
    BARREL_HP,
    BARREL_RADIUS,
    BLAST_MAX_DAMAGE,
    BOSS_ID,
    BOSS_RADIUS,
    BOSS_RESPAWN_MS,
    BUNKER_SIZE,
    HEALTH_MAX,
    PLAYER_RADIUS,
    STEP_MS,
    STEP_SECONDS,
    THIN_WALL_SEGMENT_SIZE,
    WORLD_SIZE,
    ZB_BARREL_PUSH_RADIUS,
    ZB_BARREL_PUSH_SPEED,
    ZB_BULL_HIT_DAMAGE,
    ZB_BULL_HIT_RANGE,
    ZB_BULL_LOCK_MS,
    ZB_BULL_WALL_STOP_TICKS,
    ZB_BULL_WINDUP_MS,
    ZB_DEATH_BURN_MS,
    ZB_MELEE_BODY_PAD,
    ZB_MELEE_DAMAGE,
    ZB_MELEE_HIT_RANGE,
    ZB_MELEE_INTERVAL_MS,
    ZB_MELEE_STEP_MS,
    ZB_MELEE_STEP_SPEED,
    ZB_MELEE_SWING_MS,
    ZB_MELEE_WINDUP_MS,
    ZOMBIE_BOSS_MAX_HP,
    ZOMBIE_BOSS_STAGE2_RATIO,
    enemyHpMultiplierForPlayers
} from '../../../shared/constants.ts';
import type { GameEvent } from '../../../shared/protocol.ts';
import { mulberry32 } from '../../../shared/rng.ts';
import { WEAPONS } from '../../../shared/weapons.ts';

import {
    baseInput,
    bodyInEngine,
    connectedPlayerCount,
    expectedEnemyMaxHp,
    injectBullet,
    placePlayer,
    placePlayerWithViewRadius
} from './worldTestUtils.ts';

function makeBossWorld(): World {
    const world = new World({ seed: 7, mapSeed: 42, bossCount: 1, zombieCount: 0 });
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

function isBossMeleeStrikeImpact(ev: GameEvent): boolean {
    return ev.type === 'impact' && ev.id === BOSS_ID && ev.surface === 'flesh' && !('damage' in ev);
}

function armMeleeStrike(world: World, boss: ServerBoss, targetId: string): void {
    boss.zbAi.mode = 'meleeWindup';
    boss.zbAi.meleeTargetId = targetId;
    boss.zbAi.modeUntilMs = world.lastNowMs + STEP_MS;
    boss.zbAi.nextMeleeAtMs = 1e12;
    boss.zbAi.meleeSwingUntilMs = 0;
    boss.zbAi.meleeSwingHitIds.clear();
}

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
        targets: [{ id: 'p1', x: 150, y: 0 }],
        grenades: [],
        movedSinceLastStepPx: 0,
        rng: mulberry32(1234),
        ...patch
    };
}

test('Бафф зомби-босса: HP ×1.5 = 2400 (1920/2160/2400 по игрокам), быстрые melee-константы', () => {
    assert.equal(ZOMBIE_BOSS_MAX_HP, 2400);
    assert.equal(ZOMBIE_BOSS_MAX_HP * 0.8, 1920);
    assert.equal(ZOMBIE_BOSS_MAX_HP * 0.9, 2160);
    assert.equal(ZB_MELEE_WINDUP_MS, 240);
    assert.equal(ZB_MELEE_INTERVAL_MS, 680);
    assert.equal(ZB_MELEE_HIT_RANGE, 285);
    assert.ok(ZB_MELEE_HIT_RANGE > 205, 'радиус удара больше прежних 205');
    assert.equal(ZB_MELEE_BODY_PAD, 35);
    assert.equal(BOSS_RADIUS + PLAYER_RADIUS + ZB_MELEE_BODY_PAD, 119);
    assert.equal(ZB_BARREL_PUSH_RADIUS, 132);
    assert.equal(ZB_BARREL_PUSH_SPEED, 1000);

    const expectedByCount = [
        [1, 1920],
        [2, 2160],
        [3, 2400],
        [4, 2400]
    ] as const;
    for (const [count, expectedMax] of expectedByCount) {
        const world = makeBossWorld();
        for (let i = 0; i < count; i++) placePlayer(world, `p${i + 1}`, 600 + i * 120, 600);
        world.step(STEP_SECONDS, STEP_MS);
        const boss = spawnZombieBossAt(world, 3000, 3072, 1);
        assert.equal(expectedEnemyMaxHp(ZOMBIE_BOSS_MAX_HP, world), expectedMax);
        assert.equal(boss.hp, expectedMax, `при ${count} игроках полное HP зомби-босса = ${expectedMax}`);
        assert.equal(enemyHpMultiplierForPlayers(count), expectedMax / ZOMBIE_BOSS_MAX_HP);
    }
});

for (const shootSmg of [true, false]) {
    test(`Жалоба владельца (World): касательный стрейф на ~195 px ${shootSmg ? 'с огнём ПП по боссу' : 'без стрельбы'} ловится melee за <= 3 с, 1 удар на окно`, () => {
        const world = makeBossWorld();
        const bossX = 3072;
        const bossY = 3072;
        const startDist = 195;
        const p = placePlayerWithViewRadius(world, 'p1', bossX + startDist, bossY);
        assert.equal(WEAPONS.assaultRifle.damage, 10);
        p.selectedWeapon = 'assaultRifle'; // ПП (assaultRifle), 10 урона < ZB_BIG_HIT_DAMAGE — стимула уворота нет
        let now = STEP_MS;
        world.step(STEP_SECONDS, now);
        const boss = spawnZombieBossAt(world, bossX, bossY, 1);
        const simStartMs = now;

        let seq = 100;
        let firstHitAtMs = -1;
        let firstWindupAtMs = -1;
        let meleeHits = 0;
        let meleeHitsAfterFirstInWindow = 0;
        let bossImpactsOnFirstHitTick = 0;
        let smgShots = 0;
        let dodgeTicks = 0;
        let smgHitsOnBoss = 0;
        const maxTicks = Math.ceil(3000 / STEP_MS);

        for (let i = 0; i < maxTicks; i++) {
            const bx = boss.body.position.x;
            const by = boss.body.position.y;
            const px = p.body.position.x;
            const py = p.body.position.y;
            const dx = px - bx;
            const dy = py - by;
            const d = Math.hypot(dx, dy) || 1;
            // Касательное движение по дуге вокруг босса с мягким удержанием радиуса около стартовых 195 px.
            const tx = -dy / d;
            const ty = dx / d;
            const radialBias = Math.max(-0.6, Math.min(0.6, ((startDist - d) / startDist) * 2));
            let mx = tx + (dx / d) * radialBias;
            let my = ty + (dy / d) * radialBias;
            const mLen = Math.hypot(mx, my) || 1;
            mx /= mLen;
            my /= mLen;

            now += STEP_MS;
            world.applyInput(
                p,
                baseInput({
                    seq: ++seq,
                    moveX: mx,
                    moveY: my,
                    aimAngle: Math.atan2(by - py, bx - px),
                    running: true,
                    trigger: shootSmg,
                    viewRadius: p.viewRadius
                })
            );
            world.step(STEP_SECONDS, now);
            const evs = world.drainEvents();

            if (boss.inWorld && boss.zbAi.mode === 'dodge') dodgeTicks += 1;
            for (const e of evs) {
                if (e.type === 'zombieAttack' && e.id === BOSS_ID && firstWindupAtMs < 0) firstWindupAtMs = now;
                if (e.type === 'playerShot' && e.playerId === p.id) smgShots += 1;
                if (e.type === 'impact' && e.id === BOSS_ID && e.surface === 'flesh' && 'damage' in e) {
                    smgHitsOnBoss += 1;
                }
                if (e.type === 'playerDamaged' && e.id === p.id && e.damage === ZB_MELEE_DAMAGE) {
                    meleeHits += 1;
                    if (firstHitAtMs < 0) {
                        firstHitAtMs = now;
                        bossImpactsOnFirstHitTick = evs.filter(isBossMeleeStrikeImpact).length;
                    } else if (now <= firstHitAtMs + ZB_MELEE_SWING_MS) {
                        meleeHitsAfterFirstInWindow += 1;
                    }
                }
            }

            if (firstHitAtMs >= 0 && now + 1e-4 >= firstHitAtMs + ZB_MELEE_SWING_MS) break;
        }

        assert.ok(boss.inWorld, 'босс не убит ПП за время сценария');
        assert.ok(
            boss.hp / expectedEnemyMaxHp(ZOMBIE_BOSS_MAX_HP, world) > ZOMBIE_BOSS_STAGE2_RATIO,
            'босс остаётся на стадии 1 (без беговых рывков/уворотов)'
        );
        assert.ok(firstWindupAtMs > 0, 'босс переходил в замах melee (не пассивен)');
        if (shootSmg) {
            assert.ok(smgShots >= 3, `игрок реально стрелял из ПП по боссу (выстрелов: ${smgShots})`);
            assert.ok(smgHitsOnBoss >= 1, `пули ПП попадали в босса (${smgHitsOnBoss} попаданий)`);
            assert.equal(dodgeTicks, 0, 'пули ПП по 10 урона не вызывают уворот босса');
        } else {
            assert.equal(smgShots, 0, 'режим без стрельбы: выстрелов игрока нет');
        }
        assert.ok(firstHitAtMs > 0, 'первый melee-удар по касательно стрейфящему игроку состоялся за <= 3 с');
        assert.equal(
            meleeHitsAfterFirstInWindow,
            0,
            'в течение ZB_MELEE_SWING_MS от первого удара повторного урона того же замаха нет'
        );
        assert.equal(meleeHits, 1, 'за замах ровно 1 событие melee-урона по игроку');
        assert.equal(bossImpactsOnFirstHitTick, 1, 'ровно 1 melee impact (звук удара) на тике попадания');
        assert.equal(p.hp, HEALTH_MAX - ZB_MELEE_DAMAGE, 'HP игрока снижено ровно на урон одного melee');
        assert.equal(p.isDead, false, 'игрок жив после одного удара');

        console.log(
            `[ZB-buff-v3 strafe] shootSmg=${shootSmg} firstHitMs=${(firstHitAtMs - simStartMs).toFixed(1)} windupToHitMs=${(firstHitAtMs - firstWindupAtMs).toFixed(1)} smgShots=${smgShots} smgHitsOnBoss=${smgHitsOnBoss}`
        );
    });
}

test('Melee: доворот корпусом на 90° за замах 240 мс, широкая дуга по 4 целям, ближний круг сзади, пределы конуса/радиуса', () => {
    // 1) Чистый ИИ: цель уходит на 90° вбок после старта замаха — корпус доворачивается на неё к щелчку с ZB_MELEE_TURN_RAD_PER_SEC.
    const turnAi = createZombieBossAiState(0);
    const start = stepZombieBossAi(turnAi, pureAiInput(0, { targets: [{ id: 'p1', x: 150, y: 0 }] }));
    assert.equal(start.mode, 'meleeWindup');
    assert.ok(Math.abs(start.rotation) < 1e-6);
    let rot = start.rotation;
    let strikeRot = 0;
    let strikeVx = 0;
    let strikeVy = 0;
    for (let i = 1; i < 30; i++) {
        const tMs = i * STEP_MS;
        const d = stepZombieBossAi(turnAi, pureAiInput(tMs, { rotation: rot, targets: [{ id: 'p1', x: 0, y: 150 }] }));
        rot = d.rotation;
        if (d.meleeStrikeTargetId !== null) {
            strikeRot = d.rotation;
            strikeVx = d.vx;
            strikeVy = d.vy;
            assert.equal(d.meleeStrikeTargetId, 'p1');
            break;
        }
    }
    assert.ok(strikeRot > 0, 'щелчок melee состоялся');
    assert.ok(
        Math.abs(strikeRot - Math.PI / 2) < 0.12,
        `к моменту щелчка корпус довернулся на цель под 90° (угол ${((strikeRot * 180) / Math.PI).toFixed(1)}°)`
    );
    assert.ok(
        strikeVy > ZB_MELEE_STEP_SPEED * 0.9 && Math.abs(strikeVx) < ZB_MELEE_STEP_SPEED * 0.15,
        'шаг выпада направлен по довороту вдоль +Y'
    );

    // 2) Реальный World: одиночный cleave по дуге после шага корпуса.
    const world = makeBossWorld();
    const bx = 3000;
    const by = 3072;
    const pAim = placePlayer(world, 'pAim', bx + 240, by); // 0°, 240 px (> старого 205, < 285)
    const pMinus60 = placePlayer(
        world,
        'pMinus60',
        bx + 240 * Math.cos(-Math.PI / 3),
        by + 240 * Math.sin(-Math.PI / 3)
    );
    const pPlus60 = placePlayer(world, 'pPlus60', bx + 240 * Math.cos(Math.PI / 3), by + 240 * Math.sin(Math.PI / 3));
    const pFar = placePlayer(world, 'pFar', bx + ZB_MELEE_HIT_RANGE + 40, by); // дальше радиуса удара
    const pBackFar = placePlayer(world, 'pBackFar', bx - 180, by); // сзади вне конуса и вне ближнего круга (119)
    const pBackNear = placePlayer(world, 'pBackNear', bx - 92, by); // на пятке внутри ближнего круга (после шага ~113 <= 119)

    let now = STEP_MS;
    world.step(STEP_SECONDS, now);
    const boss = spawnZombieBossAt(world, bx, by, 1);
    Matter.Body.setAngle(boss.body, 0);
    armMeleeStrike(world, boss, pAim.id);
    const ai = boss.zbAi;
    world.drainEvents();

    const hitPlayers = [pAim, pMinus60, pPlus60, pBackNear];
    const missPlayers = [pFar, pBackFar];
    const damagedById = new Map<string, number>();
    for (const p of [...hitPlayers, ...missPlayers]) damagedById.set(p.id, 0);

    let strikeNow = -1;
    let strikeKnockbacksOk = true;
    let strikeBossImpacts = 0;
    for (let t = 0; t < 30; t++) {
        // Держим pFar строго за пределами ZB_MELEE_HIT_RANGE от движущегося на шаге босса в течение всего окна свинга.
        pin(pFar.body, boss.body.position.x + ZB_MELEE_HIT_RANGE + 40, boss.body.position.y);
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        const evs = world.drainEvents();
        for (const e of evs) {
            if (e.type === 'playerDamaged') {
                damagedById.set(e.id, (damagedById.get(e.id) ?? 0) + 1);
                assert.equal(e.damage, ZB_MELEE_DAMAGE, `урон melee у ${e.id} = ZB_MELEE_DAMAGE`);
            }
        }
        if (strikeNow < 0 && ai.meleeSwingUntilMs > 0) {
            strikeNow = now;
            strikeBossImpacts = evs.filter(isBossMeleeStrikeImpact).length;
            for (const p of hitPlayers) {
                if (Math.hypot(p.knockback.x, p.knockback.y) <= 0) strikeKnockbacksOk = false;
            }
        }
        if (strikeNow >= 0 && now >= strikeNow + ZB_MELEE_SWING_MS + STEP_MS) break;
    }

    assert.ok(strikeNow > 0, 'щелчок melee в реальном World произошёл');
    for (const p of hitPlayers) {
        assert.equal(damagedById.get(p.id), 1, `${p.id} получил ровно 1 melee-урон за замах`);
        assert.equal(p.hp, HEALTH_MAX - ZB_MELEE_DAMAGE, `HP ${p.id} снижено на ZB_MELEE_DAMAGE`);
    }
    for (const p of missPlayers) {
        assert.equal(damagedById.get(p.id), 0, `${p.id} НЕ должен быть поражён этим ударом`);
        assert.equal(p.hp, HEALTH_MAX);
    }
    assert.equal(strikeBossImpacts, hitPlayers.length, 'по одному melee impact (звуку удара) на каждого поражённого');
    assert.equal(ai.meleeSwingHitIds.size, hitPlayers.length, 'все 4 поражённых id в meleeSwingHitIds');
    assert.ok(strikeKnockbacksOk, 'у каждого поражённого ненулевой отброс knockback сразу после удара');
});

test('Melee LOS: barrel не съедает удар рядом с ним, а bunker блокирует удар сквозь него', () => {
    // (а) Бочка прямо на линии между боссом и игроком внутри радиуса — игрок получает урон, бочка остаётся цела.
    {
        const world = makeBossWorld();
        const bx = 3000;
        const by = 3072;
        const barrel = world.spawnObject('barrel', bx + 140, by, 0); // 3076..3204 по X: вне тела босса (3054), на луче удара
        const p = placePlayer(world, 'p1', bx + 260, by); // 260 px (< 285), луч к игроку проходит через бочку
        let now = STEP_MS;
        world.step(STEP_SECONDS, now);
        const boss = spawnZombieBossAt(world, bx, by, 1);
        const barrelLeftEdge = barrel.body.position.x - BARREL_RADIUS;
        const barrelRightEdge = barrel.body.position.x + BARREL_RADIUS;
        assert.ok(barrelLeftEdge > bx + BOSS_RADIUS, 'бочка не перекрывает тело босса до удара');
        assert.ok(barrelRightEdge < p.body.position.x - PLAYER_RADIUS, 'бочка целиком между боссом и игроком');
        // Бочку фиксируем на месте на тик удара (иначе расталкивание отодвинет её с луча до щелчка — проверяем именно LOS через неё).
        pin(barrel.body, bx + 140, by);

        armMeleeStrike(world, boss, p.id);
        world.drainEvents();
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        const evs = world.drainEvents();
        assert.ok(
            evs.some((e) => e.type === 'playerDamaged' && e.id === p.id && e.damage === ZB_MELEE_DAMAGE),
            'игрок за бочкой получил melee-урон — бочка больше не съедает удар'
        );
        assert.equal(evs.filter(isBossMeleeStrikeImpact).length, 1, '1 impact звука удара');
        assert.ok(world.worldObjects.has(barrel.id) && barrel.inWorld, 'сама бочка ударом melee не взрывается');
        assert.equal(p.hp, HEALTH_MAX - ZB_MELEE_DAMAGE);
    }

    // (б) Неразрушимый bunker между боссом и игроком — удар сквозь него НЕ проходит.
    {
        const world = makeBossWorld();
        const bx = 3000;
        const by = 3072;
        const bunker = world.spawnObject('bunker', bx + 120, by, 0); // 3056..3184 по X (BUNKER_SIZE/2 = 64)
        const p = placePlayer(world, 'p1', bx + 240, by); // 240 px (< 285), за бункером
        assert.ok(bunker.body.position.x - BUNKER_SIZE / 2 > bx + BOSS_RADIUS, 'бункер не перекрывает корпус босса');
        let now = STEP_MS;
        world.step(STEP_SECONDS, now);
        const boss = spawnZombieBossAt(world, bx, by, 1);
        armMeleeStrike(world, boss, p.id);
        world.drainEvents();
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        const evs = world.drainEvents();
        assert.ok(
            !evs.some((e) => e.type === 'playerDamaged' && e.id === p.id),
            'сквозь bunker melee-урон не проходит'
        );
        assert.equal(evs.filter(isBossMeleeStrikeImpact).length, 0, 'нет melee impact при ударе в bunker');
        assert.equal(p.hp, HEALTH_MAX);
        assert.ok(world.worldObjects.has(bunker.id) && bunker.inWorld, 'bunker цел');
    }
});

test('Melee LOS: thinWall между боссом и целью блокирует melee-удар во все тики активного окна meleeSwingUntilMs', () => {
    // (а) Сегмент thinWall (32×32, полутолщина 16) ровно на луче босс→игрок на дистанции 240 px (< 285, > круга 119).
    const world = makeBossWorld();
    const bx = 3000;
    const by = 3072;
    const wall = world.spawnObject('thinWall', bx + 120, by, 0);
    const p = placePlayer(world, 'p1', bx + 240, by);
    let now = STEP_MS;
    world.step(STEP_SECONDS, now);
    const boss = spawnZombieBossAt(world, bx, by, 1);
    const shapes = world.physicalColliderShapes();
    const wallShape = shapes.find((s) => s.id === wall.id);
    assert.ok(wallShape, 'коллайдер thinWall присутствует в physicalColliderShapes');
    assert.ok(
        isSegmentBlocked(bx, by, bx + 240, by, shapes, 2),
        'луч от центра босса к игроку проходит через thinWall (пад=2)'
    );
    assert.ok(BOSS_RADIUS + PLAYER_RADIUS + ZB_MELEE_BODY_PAD < 240 && 240 < ZB_MELEE_HIT_RANGE);
    const wallLeftEdge = wall.body.position.x - THIN_WALL_SEGMENT_SIZE / 2;
    const wallRightEdge = wall.body.position.x + THIN_WALL_SEGMENT_SIZE / 2;
    assert.ok(wallLeftEdge > bx + BOSS_RADIUS, 'стена не перекрывает тело босса');
    assert.ok(wallRightEdge < p.body.position.x - PLAYER_RADIUS, 'стена целиком между боссом и игроком');

    armMeleeStrike(world, boss, p.id);
    world.drainEvents();
    let activeSwingTicks = 0;
    let sawStrike = false;
    let playerDamages = 0;
    let bossStrikeImpacts = 0;
    for (let t = 0; t < 14; t++) {
        pin(boss.body, bx, by);
        Matter.Body.setAngle(boss.body, 0);
        pin(p.body, bx + 240, by);
        p.knockback = { x: 0, y: 0 };
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        const evs = world.drainEvents();
        if (boss.zbAi.meleeSwingUntilMs > 0) sawStrike = true;
        if (now + 1e-4 < boss.zbAi.meleeSwingUntilMs) {
            activeSwingTicks += 1;
            assert.equal(boss.zbAi.mode, 'chase', 'босс остаётся в chase (блокирует только LOS стены, не режим)');
            assert.equal(boss.zbAi.meleeStepUntilMs, 0, 'шаг корпуса также заблокирован стеной');
        }
        playerDamages += evs.filter((e) => e.type === 'playerDamaged' && e.id === p.id).length;
        bossStrikeImpacts += evs.filter(isBossMeleeStrikeImpact).length;
    }

    assert.ok(sawStrike, 'щелчок melee произошёл');
    assert.ok(activeSwingTicks >= 8, `проверено тиков активного окна meleeSwingUntilMs: ${activeSwingTicks} (>= 8)`);
    assert.equal(playerDamages, 0, 'сквозь thinWall melee-урон не проходит ни на одном тике окна');
    assert.equal(bossStrikeImpacts, 0, 'сквозь thinWall нет melee impact звука удара');
    assert.equal(p.hp, HEALTH_MAX);

    // (б) Контроль без стены при тех же координатах: цель в зоне удара получает ровно 1 melee-урон и 1 impact в окне свинга.
    {
        const ctrlWorld = makeBossWorld();
        const ctrlP = placePlayer(ctrlWorld, 'p1', bx + 240, by);
        let ctrlNow = STEP_MS;
        ctrlWorld.step(STEP_SECONDS, ctrlNow);
        const ctrlBoss = spawnZombieBossAt(ctrlWorld, bx, by, 1);
        assert.ok(!isSegmentBlocked(bx, by, bx + 240, by, ctrlWorld.physicalColliderShapes(), 2));
        armMeleeStrike(ctrlWorld, ctrlBoss, ctrlP.id);
        ctrlWorld.drainEvents();

        let ctrlHits = 0;
        let ctrlImpacts = 0;
        let ctrlHitInSwing = false;
        for (let t = 0; t < 5; t++) {
            pin(ctrlBoss.body, bx, by);
            Matter.Body.setAngle(ctrlBoss.body, 0);
            pin(ctrlP.body, bx + 240, by);
            ctrlP.knockback = { x: 0, y: 0 };
            ctrlNow += STEP_MS;
            ctrlWorld.step(STEP_SECONDS, ctrlNow);
            const evs = ctrlWorld.drainEvents();
            const hits = evs.filter((e) => e.type === 'playerDamaged' && e.id === ctrlP.id).length;
            ctrlHits += hits;
            ctrlImpacts += evs.filter(isBossMeleeStrikeImpact).length;
            if (hits > 0 && ctrlNow + 1e-4 < ctrlBoss.zbAi.meleeSwingUntilMs) ctrlHitInSwing = true;
        }
        assert.equal(ctrlHits, 1, 'без стены цель на 240 px получает ровно 1 melee-удар');
        assert.equal(ctrlImpacts, 1, 'без стены ровно 1 melee impact');
        assert.ok(ctrlHitInSwing, 'контрольный удар прошёл в активном окне meleeSwingUntilMs');
        assert.equal(ctrlP.hp, HEALTH_MAX - ZB_MELEE_DAMAGE);
    }
});

test('Melee окно meleeSwingUntilMs: при реальном уходе в dodge после щелчка (шаг заблокирован) урона/impact нет, а в chase — есть', () => {
    for (const withDodgeBullet of [false, true]) {
        const world = makeBossWorld();
        const bx = 3000;
        const by = 3100;
        // Бункер снизу гранью на y = by-56: перекрывает путь шага melee (clearR = 54+6 = 60 > 56), но не луч LOS по y = by (pad 2).
        world.spawnObject('bunker', bx + 40, by - 120, 0);
        const pTarget = placePlayer(world, 'pTarget', bx + 180, by);
        const shooter = placePlayer(world, 'shooter', bx - 1000, by);
        const pVictim = placePlayer(world, 'pVictim', bx - 1000, by + 500);
        let now = STEP_MS;
        world.step(STEP_SECONDS, now);
        const boss = spawnZombieBossAt(world, bx, by, 0.4); // стадия 3 (dodge доступен)
        assert.ok(Math.abs(boss.hp / expectedEnemyMaxHp(ZOMBIE_BOSS_MAX_HP, world) - 0.4) < 1e-6);
        world.drainEvents();

        let strikeNow = -1;
        let strikeStepUntilMs = -1;
        let strikeInSwing = false;
        let windowTicks = 0;
        let dodgeWindowTicks = 0;
        let nonChaseWindowTicks = 0;
        let nonChaseDamages = 0;
        let nonChaseImpacts = 0;
        let chaseWindowTicks = 0;
        let chaseVictimMeleeHits = 0;
        let chaseImpacts = 0;

        for (let t = 0; t < 40; t++) {
            now += STEP_MS;
            const ai = boss.zbAi;
            const b = boss.body.position;
            const isStrikeTick = ai.mode === 'meleeWindup' && now + 1e-4 >= ai.modeUntilMs;
            if (strikeNow < 0) {
                // На щелчке цель чуть дальше 285, чтобы урон по ней самому не смешивался с проверкой окна после щелчка.
                pin(pTarget.body, isStrikeTick ? bx + 320 : bx + 180, by);
                pin(pVictim.body, bx - 1000, by + 500);
            } else {
                pin(pTarget.body, b.x + 340, b.y);
                // Живой второй игрок в ~105 px от корпуса (внутри ближнего круга 119, конуса и радиуса 285) на тиках после щелчка.
                pin(pVictim.body, b.x + 100, b.y + 32);
            }
            for (const p of [pTarget, pVictim, shooter]) {
                p.knockback = { x: 0, y: 0 };
                world.applyInput(p, baseInput({ seq: t + 1 }));
            }
            if (withDodgeBullet && strikeNow < 0 && isStrikeTick) {
                injectBullet(world, {
                    x: b.x - 120,
                    y: b.y,
                    dirX: 1,
                    dirY: 0,
                    speedPxPerSec: 6000,
                    damage: 55, // > ZB_BIG_HIT_DAMAGE (45) — реальный стимул уворота в стадии 3
                    ownerId: shooter.id
                });
            }

            world.step(STEP_SECONDS, now);
            const evs = world.drainEvents();

            if (strikeNow < 0 && ai.meleeSwingUntilMs > 0) {
                strikeNow = now;
                strikeStepUntilMs = ai.meleeStepUntilMs;
                strikeInSwing = now + 1e-4 < ai.meleeSwingUntilMs;
            } else if (strikeNow >= 0 && now + 1e-4 < ai.meleeSwingUntilMs) {
                windowTicks += 1;
                if (ai.mode === 'dodge') dodgeWindowTicks += 1;
                if (ai.mode !== 'chase') {
                    nonChaseWindowTicks += 1;
                    nonChaseDamages += evs.filter((e) => e.type === 'playerDamaged').length;
                    nonChaseImpacts += evs.filter(isBossMeleeStrikeImpact).length;
                } else {
                    chaseWindowTicks += 1;
                    chaseVictimMeleeHits += evs.filter(
                        (e) => e.type === 'playerDamaged' && e.id === pVictim.id && e.damage === ZB_MELEE_DAMAGE
                    ).length;
                    chaseImpacts += evs.filter(isBossMeleeStrikeImpact).length;
                }
            }
            if (strikeNow > 0 && now + 1e-4 >= strikeNow + ZB_MELEE_SWING_MS + 2 * STEP_MS) break;
        }

        assert.ok(strikeNow > 0, `withDodgeBullet=${withDodgeBullet}: щелчок melee состоялся`);
        assert.equal(
            strikeStepUntilMs,
            0,
            `withDodgeBullet=${withDodgeBullet}: шаг melee заблокирован (meleeStepUntilMs = 0)`
        );
        assert.equal(
            strikeInSwing,
            true,
            `withDodgeBullet=${withDodgeBullet}: окно meleeSwingUntilMs открыто после щелчка`
        );
        assert.ok(
            windowTicks >= 8,
            `withDodgeBullet=${withDodgeBullet}: тиков активного окна после щелчка = ${windowTicks}`
        );

        if (!withDodgeBullet) {
            assert.equal(nonChaseWindowTicks, 0, 'контроль без пули: весь остаток окна босс в режиме chase');
            assert.ok(chaseWindowTicks >= 8);
            assert.equal(
                chaseVictimMeleeHits,
                1,
                'контроль: в режиме chase тот же игрок в ~105 px получает melee-урон 22'
            );
            assert.ok(chaseImpacts >= 1, 'контроль: melee impact звука удара присутствует');
            assert.equal(pVictim.hp, HEALTH_MAX - ZB_MELEE_DAMAGE);
        } else {
            assert.ok(
                dodgeWindowTicks >= 5,
                `ИИ сам перевёл босса в dodge на тиках активного окна (тиков dodge = ${dodgeWindowTicks})`
            );
            assert.equal(nonChaseWindowTicks, windowTicks, 'все проверенные тики окна — вне режима chase');
            assert.equal(nonChaseDamages, 0, 'пока ai.mode !== chase, ни один игрок не получает playerDamaged от окна');
            assert.equal(nonChaseImpacts, 0, 'пока ai.mode !== chase, нет melee impact от босса');
            assert.equal(pVictim.hp, HEALTH_MAX, 'игрок в ~105 px на пути dodge получил 0 урона когтей');
        }
    }
});

test('Melee окно meleeSwingUntilMs: старт lungeWindup/bullWindup/burst откладывается до конца окна и разблокируется сразу после', () => {
    const configs = [
        { mode: 'lungeWindup', hpRatio: 0.4, postX: -150, postY: 210, attackKind: 'lunge' },
        { mode: 'bullWindup', hpRatio: 0.2, postX: -190, postY: 170, attackKind: 'bull' },
        { mode: 'burst', hpRatio: 0.65, postX: -260, postY: 230, attackKind: null }
    ] as const;

    for (const cfg of configs) {
        const world = makeBossWorld();
        const bx = 3000;
        const by = 3100;
        world.spawnObject('bunker', bx + 40, by - 120, 0); // блокирует шаг melee (meleeStepUntilMs = 0), луч к 180 открыт
        const p = placePlayer(world, 'p1', bx + 180, by);
        let now = STEP_MS;
        world.step(STEP_SECONDS, now);
        const boss = spawnZombieBossAt(world, bx, by, cfg.hpRatio);

        let strikeNow = -1;
        let strikeStepUntilMs = -1;
        let swingTicks = 0;
        let nonChaseInSwing = 0;
        let specialWindupDuringSwing = 0;
        let enteredAtMs = -1;
        let windupEventAtMs = -1;

        for (let t = 0; t < 40; t++) {
            now += STEP_MS;
            const ai = boss.zbAi;
            if (strikeNow < 0) {
                pin(p.body, bx + 180, by);
            } else {
                // Уводим цель на дистанцию атаки cfg.mode (lunge 130..460 / bull >= 220 / burst > 300) в чистом направлении от бункера.
                pin(p.body, boss.body.position.x + cfg.postX, boss.body.position.y + cfg.postY);
            }
            p.knockback = { x: 0, y: 0 };
            world.applyInput(p, baseInput({ seq: t + 1 }));
            world.step(STEP_SECONDS, now);
            const evs = world.drainEvents();

            if (strikeNow < 0 && ai.meleeSwingUntilMs > 0) {
                strikeNow = now;
                strikeStepUntilMs = ai.meleeStepUntilMs;
            } else if (strikeNow >= 0) {
                const inSwing = now + 1e-4 < ai.meleeSwingUntilMs;
                if (inSwing) {
                    swingTicks += 1;
                    if (ai.mode !== 'chase') nonChaseInSwing += 1;
                    for (const e of evs) {
                        if (
                            e.type === 'zombieAttack' &&
                            e.id === BOSS_ID &&
                            (e.attackKind === 'lunge' || e.attackKind === 'bull')
                        ) {
                            specialWindupDuringSwing += 1;
                        }
                    }
                }
                if (ai.mode === cfg.mode && enteredAtMs < 0) enteredAtMs = now;
                if (
                    cfg.attackKind !== null &&
                    windupEventAtMs < 0 &&
                    evs.some((e) => e.type === 'zombieAttack' && e.id === BOSS_ID && e.attackKind === cfg.attackKind)
                ) {
                    windupEventAtMs = now;
                }
            }
            if (strikeNow > 0 && now + 1e-4 >= strikeNow + ZB_MELEE_SWING_MS + 120) break;
        }

        assert.ok(strikeNow > 0, `${cfg.mode}: щелчок melee произошёл`);
        assert.equal(strikeStepUntilMs, 0, `${cfg.mode}: шаг melee заблокирован бункером (meleeStepUntilMs = 0)`);
        assert.ok(swingTicks >= 8, `${cfg.mode}: проверено ${swingTicks} тиков активного окна (>= 8)`);
        assert.equal(nonChaseInSwing, 0, `${cfg.mode}: пока meleeSwingUntilMs активен, босс остаётся в chase`);
        assert.equal(
            specialWindupDuringSwing,
            0,
            `${cfg.mode}: ни lunge, ни bull замах не стартуют внутри окна свинга`
        );
        assert.ok(
            enteredAtMs >= strikeNow + ZB_MELEE_SWING_MS,
            `${cfg.mode}: режим входит не раньше конца meleeSwingUntilMs`
        );
        assert.ok(
            enteredAtMs - strikeNow < ZB_MELEE_SWING_MS + 4 * STEP_MS,
            `${cfg.mode}: ИИ свободен и входит в ${cfg.mode} сразу после окна (задержка ${(enteredAtMs - strikeNow).toFixed(1)} мс от щелчка)`
        );
        if (cfg.attackKind !== null) {
            assert.ok(
                windupEventAtMs >= strikeNow + ZB_MELEE_SWING_MS,
                `${cfg.attackKind}: zombieAttack событие тоже после окна`
            );
        }
    }
});

test('Melee выпад вперёд на открытом поле сильнее прежних ~94 px (сдвиг корпуса > 130 px за окно шага)', () => {
    const world = makeBossWorld();
    const bx = 3000;
    const by = 3072;
    const p = placePlayer(world, 'p1', bx + 190, by);
    let now = STEP_MS;
    world.step(STEP_SECONDS, now);
    const boss = spawnZombieBossAt(world, bx, by, 1);
    boss.zbAi.nextMeleeAtMs = 0;
    world.drainEvents();

    let windupSeen = false;
    let bossXBeforeStrikeTick = 0;
    let strikeNow = -1;
    let bossShift = 0;
    for (let t = 0; t < 120; t++) {
        const nextNow = now + STEP_MS;
        // На тике щелчка уводим цель далеко по оси X (угол тот же), чтобы Matter-корпус игрока не тормозил шаг босса.
        if (
            windupSeen &&
            strikeNow < 0 &&
            boss.zbAi.mode === 'meleeWindup' &&
            nextNow + 1e-4 >= boss.zbAi.modeUntilMs
        ) {
            pin(p.body, boss.body.position.x + 2000, boss.body.position.y);
        }
        now = nextNow;
        world.step(STEP_SECONDS, now);
        world.drainEvents();
        if (!windupSeen && boss.zbAi.mode === 'meleeWindup') windupSeen = true;
        if (windupSeen && strikeNow < 0 && boss.zbAi.meleeSwingUntilMs > 0) {
            strikeNow = now;
            // Позиция корпуса до Engine.update тика щелчка = zbLastX, выставленному в pre-step этого тика.
            bossXBeforeStrikeTick = boss.zbAi.zbLastX;
        } else if (strikeNow >= 0 && bossShift === 0 && now + 1e-4 >= strikeNow + ZB_MELEE_STEP_MS) {
            bossShift = boss.body.position.x - bossXBeforeStrikeTick;
        }
        if (bossShift !== 0) break;
    }

    assert.ok(strikeNow > 0, 'замах и щелчок melee состоялись');
    assert.ok(
        bossShift > 130 && bossShift > (720 * ZB_MELEE_STEP_MS) / 1000,
        `сдвиг корпуса за окно шага ${bossShift.toFixed(1)} px (> 130 и сильно больше прежних ~94 px)`
    );
    console.log(
        `[ZB-buff-v3 melee] openFieldStepPx=${bossShift.toFixed(2)} (prev ~94 px, nominal ${((ZB_MELEE_STEP_SPEED * ZB_MELEE_STEP_MS) / 1000).toFixed(0)} px)`
    );
});

test('Бык сносит деревянный забор thinWall насквозь до Engine.update и продолжает рывок без stagger, bunker не сносится', () => {
    const world = makeBossWorld();
    const lineY = 3072;
    const bossStartX = 1600;
    const fenceX = 2400;
    const p = placePlayer(world, 'p1', fenceX + 80, lineY); // 880 px от босса: стадия 4 входит в bullWindup по линии X
    const boss = spawnZombieBossAt(world, bossStartX, lineY, 0.2); // стадия 4
    world.drainEvents();

    const segments = [];
    for (let k = -7; k <= 7; k++) {
        segments.push(world.spawnObject('thinWall', fenceX, lineY + k * THIN_WALL_SEGMENT_SIZE, 0));
    }
    const sideBunker = world.spawnObject('bunker', fenceX, lineY + 320, 0); // в стороне от рывка — цел
    world.drainEvents();

    let now = world.lastNowMs;
    const destroyNowById = new Map<string, number>();
    let sawCharge = false;
    let maxStuckInCharge = 0;
    let crossedFenceInCharge = false;
    let sawStagger = false;
    let woodImpacts = 0;
    const smashedIds = new Set<string>();

    for (let t = 0; t < 300; t++) {
        const m = boss.zbAi.mode;
        const lockAtMs = boss.zbAi.windupStartMs + (ZB_BULL_WINDUP_MS - ZB_BULL_LOCK_MS);
        if (m === 'bullCharge' || (m === 'bullWindup' && now >= lockAtMs)) {
            // После лока bullDir уводим игрока с линии огня, чтобы изолировать снос забора от урона игроку.
            pin(p.body, bossStartX + 500, lineY + 900);
        }

        const beforeIds = new Set(world.worldObjects.keys());
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        const evs = world.drainEvents();

        if (boss.zbAi.mode === 'bullCharge') {
            sawCharge = true;
            maxStuckInCharge = Math.max(maxStuckInCharge, boss.zbAi.bullStuckTicks);
            if (boss.body.position.x > fenceX + 100) crossedFenceInCharge = true;
        }
        if (boss.zbAi.mode === 'stagger') sawStagger = true;

        for (const seg of segments) {
            if (beforeIds.has(seg.id) && !world.worldObjects.has(seg.id)) {
                destroyNowById.set(seg.id, now);
            }
        }
        for (const e of evs) {
            if (e.type === 'impact' && e.surface === 'wood') {
                woodImpacts += 1;
                smashedIds.add(e.id);
            }
        }

        if (crossedFenceInCharge) break;
    }

    assert.ok(sawCharge, 'босс дошёл до фазы bullCharge на стадии 4');
    assert.equal(sawStagger, false, 'бык НЕ ушёл в stagger о деревянный забор');
    assert.ok(
        crossedFenceInCharge,
        `бык пересёк линию забора x=${fenceX} в режиме bullCharge (текущий режим: ${boss.zbAi.mode})`
    );

    // Все сегменты в полосе корпуса (|dy| <= BOSS_RADIUS) снесены, далёкие сегменты забора целы.
    const corridorSegs = segments.filter((s) => Math.abs(s.body.position.y - lineY) <= BOSS_RADIUS);
    const outerSegs = segments.filter((s) => Math.abs(s.body.position.y - lineY) >= 160);
    assert.ok(corridorSegs.length >= 3, 'в полосе корпуса есть сегменты забора');
    for (const seg of corridorSegs) {
        assert.equal(world.worldObjects.has(seg.id), false, `сегмент ${seg.id} удалён из worldObjects`);
        assert.equal(seg.inWorld, false, `сегмент ${seg.id} inWorld=false`);
        assert.equal(bodyInEngine(world, seg.body), false, `тела сегмента ${seg.id} нет в Matter Composite`);
        const dNow = destroyNowById.get(seg.id);
        assert.ok(dNow !== undefined, `сегмент ${seg.id} снесён в ходе рывка`);
        const entry = world.respawning.get(seg.template.id);
        assert.ok(entry, `для ${seg.id} стоит respawning по шаблону`);
        assert.equal(entry.template.type, 'thinWall');
        assert.equal(
            entry.respawnAtMs,
            dNow + defaultRespawnMs('thinWall'),
            'респавн через штатные 45 с по невидимости'
        );
    }
    for (const seg of outerSegs) {
        assert.ok(world.worldObjects.has(seg.id) && seg.inWorld, `дальний сегмент ${seg.id} вне полосы корпуса цел`);
    }
    assert.ok(woodImpacts >= corridorSegs.length, `снос забора дал wood impact события (${woodImpacts})`);
    for (const seg of corridorSegs) {
        assert.ok(smashedIds.has(seg.id), `wood impact содержит id снесённого сегмента ${seg.id}`);
    }
    assert.ok(world.worldObjects.has(sideBunker.id) && sideBunker.inWorld, 'bunker быком не сносится и цел');

    console.log(
        `[ZB-buff-v3 bull-fence] corridorDestroyed=${corridorSegs.length} totalDestroyed=${destroyNowById.size} maxBullStuckTicks=${maxStuckInCharge} bossX=${boss.body.position.x.toFixed(1)} mode=${boss.zbAi.mode}`
    );
});

test('Бык взрывает 3 бочки строго на линии рывка (ровно 1 explosion на id, без двойного взрыва), проезжает сквозь них без stagger и ранит игрока рядом с бочкой взрывом', () => {
    const world = makeBossWorld();
    const lineY = 3072;
    const bossStartX = 1400;
    // Свидетель взрыва у второй бочки на смещении 220 px от оси (> ZB_BULL_HIT_RANGE 130): радиальный отброс всех бочек на оси
    // толкает его строго от оси в +Y, поэтому прямого тарана быка у него быть не может ни на одном тике.
    const p = placePlayer(world, 'p1', bossStartX + 520, lineY + 220);
    // Дальний живой якорь-цель: даже если свидетель погибнет от серии взрывов, цель у ИИ остаётся и bullCharge не сбросится по !target.
    const anchor = placePlayer(world, 'pAnchor', bossStartX - 2000, lineY + 2000);
    anchor.nextRegenAtMs = Number.POSITIVE_INFINITY;
    const boss = spawnZombieBossAt(world, bossStartX, lineY, 0.2); // стадия 4, HP = 1920*0.2 = 384
    world.drainEvents();

    const barrelOffsets = [260, 520, 780] as const;
    const barrels = barrelOffsets.map((off) => world.spawnObject('barrel', bossStartX + off, lineY, 0));
    world.drainEvents();

    let now = world.lastNowMs;
    let sawCharge = false;
    let sawStagger = false;
    let maxBullStuckTicks = 0;
    let crossedThirdBarrelInCharge = false;
    let minDistWitnessToBoss = Infinity;
    const explosionCountById = new Map<string, number>();
    const modeAtBarrelExplosion = new Map<string, string>();
    const playerDamages: number[] = [];

    const totalTicks = Math.ceil((ZB_BULL_WINDUP_MS + 3000) / STEP_MS);
    let postRunExtraTicks = 0;
    for (let t = 0; t < totalTicks; t++) {
        const m = boss.zbAi.mode;
        const lockAtMs = boss.zbAi.windupStartMs + (ZB_BULL_WINDUP_MS - ZB_BULL_LOCK_MS);
        if (m === 'bullWindup' && now < lockAtMs) {
            pin(p.body, bossStartX + 900, lineY);
        } else if (m === 'bullWindup') {
            pin(p.body, bossStartX + 520, lineY + 220);
        }

        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        const evs = world.drainEvents();

        if (boss.inWorld) {
            const dW = Math.hypot(p.body.position.x - boss.body.position.x, p.body.position.y - boss.body.position.y);
            if (sawCharge || boss.zbAi.mode === 'bullCharge') minDistWitnessToBoss = Math.min(minDistWitnessToBoss, dW);
        }
        if (boss.zbAi.mode === 'bullCharge') {
            sawCharge = true;
            maxBullStuckTicks = Math.max(maxBullStuckTicks, boss.zbAi.bullStuckTicks);
            if (boss.body.position.x > bossStartX + barrelOffsets[2] + 40) crossedThirdBarrelInCharge = true;
        }
        if (boss.zbAi.mode === 'stagger') sawStagger = true;

        for (const e of evs) {
            if (e.type === 'explosion' && e.kind === 'barrel') {
                explosionCountById.set(e.id, (explosionCountById.get(e.id) ?? 0) + 1);
                if (!modeAtBarrelExplosion.has(e.id)) modeAtBarrelExplosion.set(e.id, boss.zbAi.mode);
            }
            if (e.type === 'playerDamaged' && e.id === p.id) playerDamages.push(e.damage);
        }

        if (crossedThirdBarrelInCharge) break;
    }
    // 60+ тиков после прохода третьей бочки: проверяем, что ни одна запись explosionQueue не дала повторного взрыва.
    for (let extra = 0; extra < 75; extra++) {
        postRunExtraTicks += 1;
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        for (const e of world.drainEvents()) {
            if (e.type === 'explosion' && e.kind === 'barrel') {
                explosionCountById.set(e.id, (explosionCountById.get(e.id) ?? 0) + 1);
            }
            if (e.type === 'playerDamaged' && e.id === p.id) playerDamages.push(e.damage);
        }
    }

    assert.ok(sawCharge, 'босс вошёл в bullCharge');
    assert.equal(sawStagger, false, 'бык НЕ ушёл в stagger от взрывов собственных бочек');
    for (const b of barrels) {
        assert.equal(explosionCountById.get(b.id) ?? 0, 1, `бочка ${b.id} дала ровно 1 explosion за весь прогон`);
        assert.equal(world.worldObjects.has(b.id), false, `бочка ${b.id} удалена из worldObjects`);
        assert.equal(b.inWorld, false);
        assert.equal(bodyInEngine(world, b.body), false, `тела бочки ${b.id} нет в Matter`);
        assert.equal(modeAtBarrelExplosion.get(b.id), 'bullCharge', `бочка ${b.id} взорвалась в фазе bullCharge`);
    }
    assert.ok(crossedThirdBarrelInCharge, 'бык фактически проехал точку спавна третьей бочки ещё в bullCharge');
    assert.ok(
        maxBullStuckTicks < ZB_BULL_WALL_STOP_TICKS,
        `bullStuckTicks оставался ниже порога стенного стопа (max ${maxBullStuckTicks})`
    );

    assert.ok(
        minDistWitnessToBoss > ZB_BULL_HIT_RANGE,
        `бык ни разу не подошёл к свидетелю на дистанцию тарана (${minDistWitnessToBoss.toFixed(1)} px > ${ZB_BULL_HIT_RANGE})`
    );
    assert.ok(playerDamages.length >= 1, 'свидетель рядом с бочками получил урон взрыва');
    assert.ok(
        playerDamages.every((d) => d > 0 && d <= BLAST_MAX_DAMAGE && d !== ZB_BULL_HIT_DAMAGE),
        `все уроны свидетелю — взрывные (≤ ${BLAST_MAX_DAMAGE}), не таран: [${playerDamages.join(', ')}]`
    );
    assert.ok(
        playerDamages.some((d) => d >= 40),
        `среди урона свидетелю есть мощный близкий взрыв бочки (>= 40): [${playerDamages.join(', ')}]`
    );

    console.log(
        `[ZB-buff-v3 bull-barrels] explosions=[${barrels.map((b) => explosionCountById.get(b.id)).join(',')}] maxBullStuckTicks=${maxBullStuckTicks} crossedThirdInCharge=${crossedThirdBarrelInCharge} extraTicksNoDup=${postRunExtraTicks} minDistWitnessToBossPx=${minDistWitnessToBoss.toFixed(1)} witnessDamages=[${playerDamages.join(',')}] bossHpAfter=${boss.hp} bossInWorld=${boss.inWorld} bossModeAfter=${boss.zbAi.mode}`
    );
});

test('Бык при гибели от взрыва бочки: корректное разгорание тела, 1 blood-взрыв и штатный возврат робота', () => {
    const world = makeBossWorld();
    const lineY = 3072;
    const bossStartX = 2000;
    const p = placePlayer(world, 'p1', bossStartX - 1200, lineY + 800); // далеко от взрыва — остаётся живым
    let now = STEP_MS;
    world.step(STEP_SECONDS, now);
    const boss = spawnZombieBossAt(world, bossStartX, lineY, 0.2);
    boss.hp = 40; // мало HP: один близкий взрыв бочки (~93 урона на ~130 px) смертелен
    const barrel = world.spawnObject('barrel', bossStartX + 130, lineY, 0); // капсула касается на 1-м же тике рывка
    boss.zbAi.mode = 'bullCharge';
    boss.zbAi.modeUntilMs = now + 1250;
    boss.zbAi.bullDirX = 1;
    boss.zbAi.bullDirY = 0;
    world.drainEvents();

    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    const deathTickEvents = world.drainEvents();

    assert.ok(
        deathTickEvents.some((e) => e.type === 'explosion' && e.id === barrel.id && e.kind === 'barrel'),
        'бочка на пути быка взорвалась'
    );
    assert.equal(boss.hp, 0, 'HP босса обнулилось от взрыва бочки');
    assert.equal(boss.inWorld, false, 'тело босса убрано из мира');
    assert.equal(boss.kind, 'zombie', 'тип остаётся zombie на время разгорания трупа');
    assert.equal(boss.zbDeathExplodeAtMs, now + ZB_DEATH_BURN_MS, 'запланировано разгорание на ZB_DEATH_BURN_MS');
    assert.ok(Number.isFinite(boss.body.position.x) && Number.isFinite(boss.body.position.y), 'позиция тела конечна');
    assert.ok(Number.isFinite(boss.body.velocity.x) && Number.isFinite(boss.body.velocity.y), 'скорость тела конечна');
    assert.equal(bodyInEngine(world, boss.body), false, 'физического тела мёртвого босса нет в Matter');

    const burnUntilMs = boss.zbDeathExplodeAtMs;
    const expectedRobotRespawnMs = burnUntilMs + BOSS_RESPAWN_MS;
    let bloodExplosions = 0;
    let barrelKindBossExplosions = 0;
    const endMs = expectedRobotRespawnMs + 10_000;
    while (now < endMs) {
        now += STEP_MS;
        world.applyInput(p, baseInput({ seq: Math.round(now), moveX: 0, moveY: 0, running: false, trigger: false }));
        world.step(STEP_SECONDS, now);
        for (const e of world.drainEvents()) {
            if (e.type === 'explosion' && e.id === BOSS_ID && e.kind === 'blood') bloodExplosions += 1;
            if (e.type === 'explosion' && e.id === BOSS_ID && e.kind === 'barrel') barrelKindBossExplosions += 1;
        }
    }

    assert.ok(p.hp > 0 && !p.isDead, 'игрок остался жив для респавна босса');
    assert.equal(bloodExplosions, 1, 'труп зомби-босса взорвался ровно один раз с kind blood');
    assert.equal(barrelKindBossExplosions, 0, 'смерть зомби-босса не дала explosion kind barrel по id босса');
    assert.equal(boss.zbDeathExplodeAtMs, 0, 'разгорание завершено');
    assert.equal(boss.inWorld, true, 'робот вернулся в мир после BOSS_RESPAWN_MS');
    assert.equal(boss.kind, 'robot', 'следующий босс снова робот');
    assert.ok(now >= expectedRobotRespawnMs, 'прогон дошёл за точку штатного респавна робота');
});

test('Расталкивание бочек: пеший зомби-босс стадии 1 идёт к игроку сквозь линию бочек и раздвигает их вместо обхода (без взрывов)', () => {
    const world = makeBossWorld();
    const lineY = 3072;
    const bossStartX = 2400;
    const playerX = 3000; // 600 px от босса по прямой +X
    const p = placePlayer(world, 'p1', playerX, lineY);
    world.applyInput(p, baseInput({ seq: 0, moveX: 0, moveY: 0, running: false, trigger: false }));
    let now = STEP_MS;
    world.step(STEP_SECONDS, now);
    const boss = spawnZombieBossAt(world, bossStartX, lineY, 1); // стадия 1, полное HP
    assert.ok(boss.hp / ZOMBIE_BOSS_MAX_HP > ZOMBIE_BOSS_STAGE2_RATIO, 'босс на стадии 1');

    const b1 = world.spawnObject('barrel', bossStartX + 160, lineY, 0); // первая бочка прямо на луче погони
    const b2 = world.spawnObject('barrel', bossStartX + 320, lineY, 0); // вторая бочка на том же луче
    world.drainEvents();
    const startPos = new Map([
        [b1.id, { x: b1.body.position.x, y: b1.body.position.y }],
        [b2.id, { x: b2.body.position.x, y: b2.body.position.y }]
    ]);
    const startDistToPlayer = Math.hypot(playerX - bossStartX, 0);

    let minDistToPlayer = startDistToPlayer;
    let barrelExplosions = 0;
    let minBarrelGapSeen = Infinity;
    let nearPushStartDist = 0;
    let nearPushEndDist = 0;

    for (let t = 1; t <= 300; t++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        for (const e of world.drainEvents()) {
            if (e.type === 'explosion' && e.kind === 'barrel') barrelExplosions += 1;
        }
        const d = Math.hypot(p.body.position.x - boss.body.position.x, p.body.position.y - boss.body.position.y);
        minDistToPlayer = Math.min(minDistToPlayer, d);
        for (const b of [b1, b2]) {
            if (!b.inWorld) continue;
            const gap = Math.hypot(b.body.position.x - boss.body.position.x, b.body.position.y - boss.body.position.y);
            minBarrelGapSeen = Math.min(minBarrelGapSeen, gap);
        }
        if (t === 180) break; // 3 с погони стадии 1 достаточно, чтобы пройти линию бочек
    }

    const b1Move = Math.hypot(b1.body.position.x - startPos.get(b1.id)!.x, b1.body.position.y - startPos.get(b1.id)!.y);
    const b2Move = Math.hypot(b2.body.position.x - startPos.get(b2.id)!.x, b2.body.position.y - startPos.get(b2.id)!.y);
    assert.equal(barrelExplosions, 0, 'ни одна бочка не взорвалась от пешего босса стадии 1');
    assert.ok(b1.inWorld && world.worldObjects.has(b1.id), 'первая бочка жива');
    assert.ok(b2.inWorld && world.worldObjects.has(b2.id), 'вторая бочка жива');
    assert.ok(b1Move > 50, `первая бочка растолкнута от исходной точки (${b1Move.toFixed(1)} px > 50)`);
    assert.ok(b2Move > 50, `вторая бочка растолкнута от исходной точки (${b2Move.toFixed(1)} px > 50)`);
    assert.ok(
        minDistToPlayer < startDistToPlayer * 0.6,
        `босс существенно сократил дистанцию до игрока (с ${startDistToPlayer} до ${minDistToPlayer.toFixed(1)} px), не застрял на бочках`
    );

    // Отдельная проверка ближней бочки (120 px от центра босса): за несколько тиков откатывается строго дальше от центра.
    {
        const w2 = makeBossWorld();
        const p2 = placePlayer(w2, 'p1', 4500, lineY); // игрок вне melee, босс идёт к нему, бочка позади босса
        void p2;
        w2.step(STEP_SECONDS, STEP_MS);
        const boss2 = spawnZombieBossAt(w2, 4200, lineY, 1);
        boss2.zbAi.nextMeleeAtMs = 1e12;
        const closeBarrel = w2.spawnObject('barrel', 4200 - 120, lineY, 0); // 120 px сзади от центра босса (радиус пуша 132)
        w2.drainEvents();
        nearPushStartDist = Math.hypot(
            closeBarrel.body.position.x - boss2.body.position.x,
            closeBarrel.body.position.y - boss2.body.position.y
        );
        let maxD = nearPushStartDist;
        for (let i = 0; i < 10; i++) {
            // Держим позицию босса неизменной, изолируя откат бочки от движения босса.
            pin(boss2.body, 4200, lineY);
            w2.step(STEP_SECONDS, w2.lastNowMs + STEP_MS);
            w2.drainEvents();
            const d = Math.hypot(
                closeBarrel.body.position.x - boss2.body.position.x,
                closeBarrel.body.position.y - boss2.body.position.y
            );
            maxD = Math.max(maxD, d);
        }
        nearPushEndDist = Math.hypot(
            closeBarrel.body.position.x - boss2.body.position.x,
            closeBarrel.body.position.y - boss2.body.position.y
        );
        assert.ok(
            nearPushEndDist > nearPushStartDist + 20 && maxD > BOSS_RADIUS + BARREL_RADIUS,
            `бочка в 120 px от центра откатилась дальше: ${nearPushStartDist.toFixed(1)} -> ${nearPushEndDist.toFixed(1)} (контакт ${BOSS_RADIUS + BARREL_RADIUS})`
        );
    }

    console.log(
        `[ZB-buff-v3 barrel-push] b1MovedPx=${b1Move.toFixed(1)} b2MovedPx=${b2Move.toFixed(1)} minDistToPlayerPx=${minDistToPlayer.toFixed(1)} (start ${startDistToPlayer}) minBarrelCenterDistPx=${minBarrelGapSeen.toFixed(1)} nearPush120to=${nearPushEndDist.toFixed(1)}`
    );
});

test('Расталкивание бочек: 120 тиков рядом с игроком и боссом не взрывают бочки и не наносят урона взрывом игроку', () => {
    const world = makeBossWorld();
    const bx = 3072;
    const by = 3072;
    // Игрок внутри ZB_CHASE_STOP_DIST (122) — босс стоит на месте в chaseStop (melee отключён nextMeleeAtMs), бочки вокруг обоих.
    const p = placePlayer(world, 'p1', bx + 115, by);
    let now = STEP_MS;
    world.step(STEP_SECONDS, now);
    const boss = spawnZombieBossAt(world, bx, by, 1);
    boss.zbAi.nextMeleeAtMs = 1e12;

    const offsets: Array<[number, number]> = [
        [95, 0],
        [0, 95],
        [-95, 0],
        [0, -95],
        [60, 80],
        [120, 40],
        [-70, 90]
    ];
    const barrels = offsets.map(([ox, oy]) => world.spawnObject('barrel', bx + ox, by + oy, 0));
    world.drainEvents();

    let explosionEvents = 0;
    let playerDamagedEvents = 0;
    for (let t = 0; t < 120; t++) {
        now += STEP_MS;
        world.applyInput(p, baseInput({ seq: t + 1, moveX: 0, moveY: 0, running: false, trigger: false }));
        world.step(STEP_SECONDS, now);
        for (const e of world.drainEvents()) {
            if (e.type === 'explosion') explosionEvents += 1;
            if (e.type === 'playerDamaged' && e.id === p.id) playerDamagedEvents += 1;
        }
    }

    assert.equal(explosionEvents, 0, 'за 120 тиков расталкивания ни одного события explosion');
    assert.equal(playerDamagedEvents, 0, 'игрок рядом с расталкиваемыми бочками не получил ни одного playerDamaged');
    assert.equal(p.hp, HEALTH_MAX);
    for (const b of barrels) {
        assert.ok(b.inWorld && world.worldObjects.has(b.id), `бочка ${b.id} жива в worldObjects`);
        assert.equal(b.health, BARREL_HP, `бочка ${b.id} не получила урона здоровью (${b.health} == ${BARREL_HP})`);
        assert.ok(
            Number.isFinite(b.body.position.x) && Number.isFinite(b.body.position.y),
            `позиция бочки ${b.id} конечна`
        );
    }
});
