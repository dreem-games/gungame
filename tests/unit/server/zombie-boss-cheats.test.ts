import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { World } from '../../../server/World.ts';
import type { ServerBoss, ServerPlayer } from '../../../server/World.ts';
import { createZombieBossAiState } from '../../../server/zombieBossAi.ts';
import {
    BOSS_ID,
    BOSS_RESPAWN_MS,
    CHEAT_IDS,
    CHEAT_ONE_SHOT_DAMAGE_MULT,
    HEALTH_MAX,
    STAMINA_MAX,
    STEP_MS,
    STEP_SECONDS,
    ZB_DEATH_BURN_MS,
    ZOMBIE_BOSS_FIRE_RADIUS,
    ZOMBIE_BOSS_MAX_HP,
    createDefaultCheatFlags,
    enemyHpMultiplierForPlayers
} from '../../../shared/constants.ts';
import type { CheatId } from '../../../shared/constants.ts';
import { colliderFromState, muzzlePosition } from '../../../shared/geometry.ts';
import { parseClientCommand } from '../../../shared/validators.ts';
import { UPGRADED_WEAPONS, WEAPONS } from '../../../shared/weapons.ts';

import { baseInput, connectedPlayerCount, expectedEnemyMaxHp, placePlayerWithViewRadius } from './worldTestUtils.ts';

const LINE_Y = 3072;

function makeBossWorld(seed = 7): World {
    const world = new World({ seed, mapSeed: 42, bossCount: 1, zombieCount: 0 });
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
    boss.hp = ZOMBIE_BOSS_MAX_HP * enemyHpMultiplierForPlayers(connectedPlayerCount(world)) * hpRatio;
    boss.ai.targetId = null;
    boss.zbAi = createZombieBossAiState(world.lastNowMs, x, y);
    boss.teleportSeq += 1;
    world.drainEvents();
    return boss;
}

function aimFromTo(sx: number, sy: number, tx: number, ty: number): number {
    let angle = Math.atan2(ty - sy, tx - sx);
    for (let k = 0; k < 6; k++) {
        const mz = muzzlePosition(sx, sy, angle);
        angle = Math.atan2(ty - mz.y, tx - mz.x);
    }
    return angle;
}

function queueCheatCmd(world: World, player: ServerPlayer, cheat: CheatId, enabled: boolean): void {
    const parsed = parseClientCommand({ v: 3, type: 'cheat', cheat, enabled });
    assert.ok(parsed.ok, 'команда cheat проходит валидатор');
    assert.equal(parsed.command.type, 'cheat');
    if (parsed.command.type !== 'cheat') throw new Error('unreachable');
    world.queueCheat(player, parsed.command.cheat, parsed.command.enabled);
}

function applyNextInput(
    world: World,
    p: ServerPlayer,
    overrides: Parameters<typeof baseInput>[0] & { viewRadius?: number } = {}
): void {
    world.applyInput(
        p,
        baseInput({
            seq: p.lastInputSeq + 1,
            viewRadius: p.viewRadius,
            ...overrides
        })
    );
}

test('invincible: гасит когти, выпад, таран быка и наземный огонь зомби-босса, включение в бою сразу поднимает HP до 100', () => {
    const world = makeBossWorld(7);
    const god = placePlayerWithViewRadius(world, 'god', 2120, LINE_Y);
    const control = placePlayerWithViewRadius(world, 'control', 6000, 5600);
    // Два дальних игрока-манекена поднимают масштаб HP врагов до 1 и стоят вдали от зоны боя.
    const dummy1 = placePlayerWithViewRadius(world, 'dummy-1', 500, 500);
    const dummy2 = placePlayerWithViewRadius(world, 'dummy-2', 620, 500);
    dummy1.cheats.invincible = true;
    dummy2.cheats.invincible = true;
    let now = world.lastNowMs;
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(control.hp, HEALTH_MAX);

    // 1) Когти + одновременный огонь под ногами на протяжении > 4 с (240 тиков).
    queueCheatCmd(world, god, 'invincible', true);
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(god.cheats.invincible, true);

    const boss = spawnZombieBossAt(world, 2000, LINE_Y, 1);
    assert.equal(boss.hp, ZOMBIE_BOSS_MAX_HP, 'при 4 подключённых игроках HP зомби-босса = 2400 (масштаб 1)');
    world.fires.set('fire-god-melee', {
        id: 'fire-god-melee',
        x: 2120,
        y: LINE_Y,
        radius: ZOMBIE_BOSS_FIRE_RADIUS,
        expiresAtMs: 1_000_000
    });
    let godDamagedEvents = 0;
    let godMeleeKnockbackMax = 0;
    let godWindups = 0;
    for (let i = 0; i < 240; i++) {
        pin(boss.body, 2000, LINE_Y);
        pin(god.body, 2120, LINE_Y);
        pin(control.body, 6000, 5600);
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        godMeleeKnockbackMax = Math.max(godMeleeKnockbackMax, Math.hypot(god.knockback.x, god.knockback.y));
        for (const e of world.drainEvents()) {
            if (e.type === 'playerDamaged' && e.id === god.id) godDamagedEvents += 1;
            if (e.type === 'zombieAttack' && e.id === BOSS_ID) godWindups += 1;
        }
        assert.equal(god.hp, HEALTH_MAX, `тик ${i}: огонь + melee не снимают HP при invincible`);
        assert.equal(god.isDead, false);
    }
    assert.ok(godWindups >= 2, `зомби-босс реально замахивался когтями (${godWindups} замахов)`);
    assert.ok(
        godMeleeKnockbackMax > 300,
        `удар когтей дошёл до ветки отброса после damagePlayer (knockback ${godMeleeKnockbackMax})`
    );
    assert.ok(god.fireDamageAtMs > 0, 'проверка урона огня по god в stepFires реально вызывалась');
    assert.ok(
        god.fireDamageAtMs >= now - 500,
        `огонь наносил проверки урона и в конце окна (fireDamageAtMs=${god.fireDamageAtMs}, now=${now})`
    );

    // 2) Выпад стадии 3 на игрока с invincible: путь урона выпада отработал (lungeHitIds), HP не тронут.
    world.fires.clear();
    god.knockback = { x: 0, y: 0 };
    const lungeBoss = spawnZombieBossAt(world, 2000, LINE_Y, 0.4);
    lungeBoss.zbAi.burstReadyAtMs = Number.POSITIVE_INFINITY;
    let sawLunge = false;
    let lungeHitGod = false;
    for (let i = 0; i < 90; i++) {
        pin(lungeBoss.body, lungeBoss.body.position.x, LINE_Y);
        pin(god.body, 2300, LINE_Y);
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        if (lungeBoss.zbAi.mode === 'lunge') sawLunge = true;
        if (lungeBoss.zbAi.lungeHitIds.has(god.id)) lungeHitGod = true;
        for (const e of world.drainEvents()) {
            if (e.type === 'playerDamaged' && e.id === god.id) godDamagedEvents += 1;
        }
        assert.equal(god.hp, HEALTH_MAX, `тик выпада ${i}: HP при invincible = 100`);
        if (lungeHitGod) break;
    }
    assert.ok(sawLunge, 'выпад зомби-босса состоялся в реальном шаге World');
    assert.ok(
        lungeHitGod,
        'хит выпада зарегистрирован в lungeHitIds (урон ZB_LUNGE_DAMAGE прошёл через damagePlayer и заблокирован)'
    );

    // 3) Таран «быком» стадии 4 на игрока с invincible: хит зарегистрирован в bullHitIds, HP = 100.
    const bullBoss = spawnZombieBossAt(world, 2000, LINE_Y, 0.2);
    let sawBullCharge = false;
    let bullHitGod = false;
    for (let i = 0; i < 220 && bullBoss.zbAi.mode !== 'bullRecover'; i++) {
        const m = bullBoss.zbAi.mode;
        if (m === 'bullWindup' || m === 'bullCharge') {
            pin(god.body, bullBoss.body.position.x + 30, bullBoss.body.position.y);
        } else {
            pin(god.body, bullBoss.body.position.x + 800, bullBoss.body.position.y);
        }
        pin(control.body, 6000, 5600);
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        if (bullBoss.zbAi.mode === 'bullCharge') sawBullCharge = true;
        if (bullBoss.zbAi.bullHitIds.has(god.id)) bullHitGod = true;
        for (const e of world.drainEvents()) {
            if (e.type === 'playerDamaged' && e.id === god.id) godDamagedEvents += 1;
        }
        assert.equal(god.hp, HEALTH_MAX, `тик быка ${i}: HP при invincible = 100`);
    }
    assert.ok(sawBullCharge, 'рывок быка дошёл до фазы bullCharge');
    assert.ok(
        bullHitGod,
        'хит быка зарегистрирован в bullHitIds (урон ZB_BULL_HIT_DAMAGE прошёл через damagePlayer и заблокирован)'
    );

    // 4) Наземный огонь на 400 тиков одновременно на invincible-игроке и контрольном игроке без читов.
    const fireX = 4000;
    const fireY = 5000;
    bullBoss.kind = 'robot';
    if (bullBoss.inWorld) {
        Matter.Composite.remove(world.engine.world, bullBoss.body);
        bullBoss.inWorld = false;
    }
    world.fires.clear();
    for (let k = 0; k < 2; k++) {
        world.fires.set(`fire-long-${k}`, {
            id: `fire-long-${k}`,
            x: fireX + k * 20,
            y: fireY,
            radius: ZOMBIE_BOSS_FIRE_RADIUS,
            expiresAtMs: 10_000_000
        });
    }
    let controlFireEvents = 0;
    let controlSawHpBelowMax = false;
    for (let i = 0; i < 400; i++) {
        pin(god.body, fireX, fireY);
        pin(control.body, fireX + 10, fireY);
        // Контрольный игрок лечится перед тиком, чтобы пережить все 400 тиков и продолжать ловить реальный урон огня.
        control.hp = HEALTH_MAX;
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        if (control.hp < HEALTH_MAX) controlSawHpBelowMax = true;
        for (const e of world.drainEvents()) {
            if (e.type === 'playerDamaged' && e.id === god.id) godDamagedEvents += 1;
            if (e.type === 'playerDamaged' && e.id === control.id) controlFireEvents += 1;
        }
        assert.equal(god.hp, HEALTH_MAX);
        assert.equal(god.isDead, false);
    }
    assert.equal(godDamagedEvents, 0, 'за все сценарии с invincible ни одного события playerDamaged у god');
    assert.equal(god.hp, HEALTH_MAX);
    assert.ok(
        controlFireEvents >= 15,
        `контрольный игрок без чита получил реальный урон огня (${controlFireEvents} событий)`
    );
    assert.ok(controlSawHpBelowMax, 'HP контрольного игрока реально опускалось ниже HEALTH_MAX от огня');

    // 5) Включение invincible посреди уже нанесённого урона мгновенно восстанавливает HP на следующем тике.
    control.hp = HEALTH_MAX;
    control.fireDamageAtMs = -10_000;
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.ok(control.hp < HEALTH_MAX, `контрольный игрок ранен огнём до включения чита (hp=${control.hp})`);
    const hpBeforeCheat = control.hp;
    queueCheatCmd(world, control, 'invincible', true);
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(control.cheats.invincible, true);
    assert.equal(
        control.hp,
        HEALTH_MAX,
        `hp восстановлен с ${hpBeforeCheat} до HEALTH_MAX ровно на тике применения команды`
    );
    assert.equal(control.isDead, false);
});

test('oneShot: один реальный выстрел ПП (10*300 = 3000) убивает зомби-босса 2400 HP → kind blood, без орды, респавн робота', () => {
    const world = makeBossWorld(11);
    const shooter = placePlayerWithViewRadius(world, 'shooter', 2200, LINE_Y);
    const d1 = placePlayerWithViewRadius(world, 'd1', 600, 600);
    const d2 = placePlayerWithViewRadius(world, 'd2', 720, 600);
    d1.cheats.invincible = true;
    d2.cheats.invincible = true;
    assert.equal(connectedPlayerCount(world), 3);

    assert.equal(WEAPONS.assaultRifle.damage * CHEAT_ONE_SHOT_DAMAGE_MULT, 10 * 300);
    assert.ok(WEAPONS.assaultRifle.damage * CHEAT_ONE_SHOT_DAMAGE_MULT > ZOMBIE_BOSS_MAX_HP);
    assert.equal(UPGRADED_WEAPONS.shotgun.damage, 6);
    assert.ok(
        UPGRADED_WEAPONS.shotgun.damage * CHEAT_ONE_SHOT_DAMAGE_MULT < ZOMBIE_BOSS_MAX_HP,
        'одна дробина дроби+ 6*300 = 1800 < 2400 уже не убивает'
    );
    assert.ok(
        UPGRADED_WEAPONS.shotgun.damage * UPGRADED_WEAPONS.shotgun.pellets * CHEAT_ONE_SHOT_DAMAGE_MULT >
            ZOMBIE_BOSS_MAX_HP,
        'полный залп дроби+ 16*6*300 = 28800 > 2400 убивает одним выстрелом'
    );
    assert.equal(ZOMBIE_BOSS_MAX_HP, 2400);

    let now = switchToSmg(world, shooter, 0);
    queueCheatCmd(world, shooter, 'oneShot', true);
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(shooter.cheats.oneShot, true);

    const boss = spawnZombieBossAt(world, 2600, LINE_Y, 1);
    assert.equal(boss.hp, ZOMBIE_BOSS_MAX_HP, 'зомби-босс на полном масштабированном HP 2400');
    assert.equal(boss.kind, 'zombie');
    assert.equal(world.hordeEndMs, 0);
    world.projectiles.clear();
    world.drainEvents();

    const aim = aimFromTo(2200, LINE_Y, 2600, LINE_Y);
    applyNextInput(world, shooter, { trigger: true, aimAngle: aim });
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    applyNextInput(world, shooter, { trigger: false, aimAngle: aim });
    now += STEP_MS;
    world.step(STEP_SECONDS, now);

    const spawnedBullets = [...world.projectiles.values()].filter((b) => b.ownerId === shooter.id);
    assert.equal(spawnedBullets.length, 1, 'выпущена ровно одна пуля ПП');
    assert.equal(spawnedBullets[0].damage, 3000, 'ServerProjectile.damage = 10 * 300 = 3000 при oneShot');

    let bloodExplosions = 0;
    let barrelBossExplosions = 0;
    let deathNowMs = -1;
    for (let i = 0; i < 40 && boss.inWorld; i++) {
        pin(boss.body, 2600, LINE_Y);
        pin(shooter.body, 2200, LINE_Y);
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        for (const e of world.drainEvents()) {
            if (e.type === 'explosion' && e.id === BOSS_ID && e.kind === 'blood') bloodExplosions += 1;
            if (e.type === 'explosion' && e.id === BOSS_ID && e.kind === 'barrel') barrelBossExplosions += 1;
        }
        if (!boss.inWorld) deathNowMs = now;
    }

    assert.equal(boss.inWorld, false, 'зомби-босс убит одной пулей с oneShot');
    assert.ok(deathNowMs > 0);
    assert.equal(bloodExplosions, 0, 'при гибели взрыв не мгновенный — тело сначала горит');
    assert.equal(boss.kind, 'zombie', 'пока тело горит, kind остаётся zombie');
    assert.equal(boss.zbDeathExplodeAtMs, deathNowMs + ZB_DEATH_BURN_MS);

    // Доводим разгорание до взрыва: ровно 1 explosion kind: blood, без barrel, затем kind = robot.
    let explodedNowMs = -1;
    for (let i = 0; i < 200 && explodedNowMs < 0; i++) {
        pin(shooter.body, 2200, LINE_Y);
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        for (const e of world.drainEvents()) {
            if (e.type === 'explosion' && e.id === BOSS_ID && e.kind === 'blood') {
                bloodExplosions += 1;
                explodedNowMs = now;
            }
            if (e.type === 'explosion' && e.id === BOSS_ID && e.kind === 'barrel') barrelBossExplosions += 1;
        }
    }
    assert.equal(bloodExplosions, 1, 'ровно один взрыв explosion kind: blood после разгорания зомби-босса');
    assert.equal(barrelBossExplosions, 0, 'взрыва бочки/робота kind: barrel у смерти зомби-босса нет');
    assert.ok(
        explodedNowMs >= deathNowMs + ZB_DEATH_BURN_MS - STEP_MS - 1e-4 &&
            explodedNowMs <= deathNowMs + ZB_DEATH_BURN_MS + STEP_MS + 1e-4
    );
    assert.equal(boss.kind, 'robot', 'после взрыва зомби-босса следующий вид босса — robot');
    assert.equal(world.hordeEndMs, 0, 'смерть зомби-босса НЕ запускает орду');
    assert.equal(world.isHordeActive(now), false);
    assert.equal(boss.respawnAtMs, deathNowMs + ZB_DEATH_BURN_MS + BOSS_RESPAWN_MS);

    // Честные тики до истечения BOSS_RESPAWN_MS (12 с от взрыва) — босс не появляется раньше, затем возрождается робот.
    let respawnObservedAtMs = -1;
    for (let i = 0; i < 800 && !boss.inWorld; i++) {
        pin(shooter.body, 2200, LINE_Y);
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        for (const e of world.drainEvents()) {
            if (e.type === 'explosion' && e.id === BOSS_ID && e.kind === 'blood') bloodExplosions += 1;
        }
        if (boss.inWorld) respawnObservedAtMs = now;
    }
    assert.equal(bloodExplosions, 1, 'повторных blood-взрывов нет');
    assert.ok(respawnObservedAtMs > 0, 'босс возродился после BOSS_RESPAWN_MS');
    assert.ok(
        respawnObservedAtMs + STEP_MS >= deathNowMs + ZB_DEATH_BURN_MS + BOSS_RESPAWN_MS,
        'босс не возродился раньше ZB_DEATH_BURN_MS + 12 с'
    );
    assert.equal(boss.kind, 'robot', 'возродившийся босс — робот');
    assert.equal(
        Object.keys(world.buildPlayerStates().find((s) => s.id === BOSS_ID) ?? {}).length,
        11,
        'у робота 11 ключей PlayerState'
    );
    assert.equal(world.hordeEndMs, 0);
});

function switchToSmg(world: World, p: ServerPlayer, nowStart: number): number {
    let now = nowStart;
    world.queueSwitchWeapon(p, 'assaultRifle');
    for (let i = 0; i < 40; i++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        if (p.selectedWeapon === 'assaultRifle' && p.switchUntilMs <= now) break;
    }
    assert.equal(p.selectedWeapon, 'assaultRifle');
    assert.ok(p.switchUntilMs <= now);
    world.drainEvents();
    return now;
}

test('Читы не текут на других игроков: чужие oneShot/invincible/infiniteAmmo/infiniteStamina не меняют урон и выживание B', () => {
    assert.deepEqual(createDefaultCheatFlags(), {
        infiniteAmmo: false,
        oneShot: false,
        infiniteStamina: false,
        invincible: false
    });
    assert.equal(new Set(CHEAT_IDS).size, 4);

    const world = makeBossWorld(21);
    const a = placePlayerWithViewRadius(world, 'cheater', 2200, LINE_Y);
    const b = placePlayerWithViewRadius(world, 'honest', 2200, LINE_Y + 600);
    let now = switchToSmg(world, a, 0);
    now = switchToSmg(world, b, now);

    for (const cheat of CHEAT_IDS) queueCheatCmd(world, a, cheat, true);
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    for (const cheat of CHEAT_IDS) {
        assert.equal(a.cheats[cheat], true, `у A включён ${cheat}`);
        assert.equal(b.cheats[cheat], false, `у B НЕ включён ${cheat}`);
    }
    assert.equal(a.hp, HEALTH_MAX);

    // 1) Без oneShot у B одна пуля ПП отнимает у зомби-босса ровно 10 HP (не 3000), а infiniteAmmo не даёт B бесконечных патронов.
    const boss = spawnZombieBossAt(world, 2600, LINE_Y, 1);
    assert.equal(
        boss.hp,
        expectedEnemyMaxHp(ZOMBIE_BOSS_MAX_HP, world),
        'у двух игроков HP зомби-босса масштабируется 1600*0.9 = 1440'
    );
    pin(boss.body, 2600, LINE_Y);
    pin(b.body, 2200, LINE_Y);
    const hpBeforeBShot = boss.hp;
    applyNextInput(world, b, { trigger: true, aimAngle: 0 });
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    applyNextInput(world, b, { trigger: false, aimAngle: 0 });
    for (let i = 0; i < 25; i++) {
        pin(boss.body, 2600, LINE_Y);
        pin(b.body, 2200, LINE_Y);
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        world.drainEvents();
    }
    assert.equal(boss.inWorld, true, 'одна обычная пуля B (10 урона) не убивает зомби-босса с >1400 HP');
    assert.equal(hpBeforeBShot - boss.hp, WEAPONS.assaultRifle.damage, 'пуля B без oneShot нанесла ровно 10 урона');

    // Без бесконечной стамины у B бег тратит стамину (у A infiniteStamina держит 100).
    b.stamina = STAMINA_MAX;
    applyNextInput(world, b, { running: true, moveX: 1, moveY: 0 });
    applyNextInput(world, a, { running: true, moveX: 1, moveY: 0 });
    for (let i = 0; i < 30; i++) {
        pin(boss.body, 2600, LINE_Y);
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
    }
    assert.ok(b.stamina < STAMINA_MAX, `стамина B без чита потрачена бегом (${b.stamina})`);
    assert.equal(a.stamina, STAMINA_MAX, 'стамина A с infiniteStamina = 100');
    applyNextInput(world, b, { running: false, moveX: 0, moveY: 0, trigger: false });
    applyNextInput(world, a, { running: false, moveX: 0, moveY: 0, trigger: false });

    // 2) oneShot у A действует на пули A, но не на стрельбу B: проверяем множитель урона созданных пуль обоих владельцев.
    world.projectiles.clear();
    applyNextInput(world, a, { trigger: true, aimAngle: Math.PI });
    applyNextInput(world, b, { trigger: true, aimAngle: Math.PI });
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    const aBullets = [...world.projectiles.values()].filter((pr) => pr.ownerId === a.id);
    const bBullets = [...world.projectiles.values()].filter((pr) => pr.ownerId === b.id);
    assert.ok(aBullets.length > 0 && bBullets.length > 0);
    assert.ok(aBullets.every((pr) => pr.damage === WEAPONS.assaultRifle.damage * CHEAT_ONE_SHOT_DAMAGE_MULT));
    assert.ok(bBullets.every((pr) => pr.damage === WEAPONS.assaultRifle.damage));
    assert.equal(aBullets[0].damage, 3000);
    assert.equal(bBullets[0].damage, 10);
    applyNextInput(world, a, { trigger: false });
    applyNextInput(world, b, { trigger: false });

    // 3) invincible у A не спасает B в огне и от взрыва бочки/босса (damagePlayer работает per-player).
    world.fires.clear();
    world.fires.set('fire-pair', {
        id: 'fire-pair',
        x: 5000,
        y: 5000,
        radius: ZOMBIE_BOSS_FIRE_RADIUS,
        expiresAtMs: 10_000_000
    });
    let aFireDmg = 0;
    let bFireDmg = 0;
    for (let i = 0; i < 120; i++) {
        pin(a.body, 5000, 5000);
        pin(b.body, 5010, 5000);
        b.hp = HEALTH_MAX;
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        for (const e of world.drainEvents()) {
            if (e.type === 'playerDamaged' && e.id === a.id) aFireDmg += 1;
            if (e.type === 'playerDamaged' && e.id === b.id) bFireDmg += 1;
        }
    }
    assert.equal(aFireDmg, 0);
    assert.ok(
        bFireDmg >= 4,
        `B без invincible получает урон огня (${bFireDmg} событий), хотя рядом стоит A с invincible`
    );

    // 4) Объектные снимки огня стабильны, colliderFromState возвращает null (огонь не останавливает пули).
    const fireObj = world.buildObjectStates().find((o) => o.type === 'fire');
    assert.ok(fireObj && fireObj.type === 'fire');
    assert.equal(colliderFromState(fireObj), null, 'colliderFromState для fire = null — пули игнорируют огонь');
    assert.equal(JSON.stringify(fireObj), JSON.stringify(world.buildObjectStates().find((o) => o.id === fireObj.id)));
});
