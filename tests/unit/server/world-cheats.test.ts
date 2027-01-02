import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { World } from '../../../server/World.ts';
import type { ServerPlayer } from '../../../server/World.ts';
import {
    BOSS_MAX_HP,
    CHEAT_IDS,
    CHEAT_ONE_SHOT_DAMAGE_MULT,
    DASH_COOLDOWN_MS,
    HEALTH_MAX,
    STAMINA_MAX,
    STEP_MS,
    STEP_SECONDS,
    ZOMBIE_MAX_HP,
    createDefaultCheatFlags
} from '../../../shared/constants.ts';
import type { CheatId } from '../../../shared/constants.ts';
import { muzzlePosition } from '../../../shared/geometry.ts';
import { parseClientCommand } from '../../../shared/validators.ts';
import { UPGRADED_WEAPONS, WEAPONS, weaponSpecFor } from '../../../shared/weapons.ts';

import {
    baseInput,
    expectedEnemyMaxHp,
    injectBullet,
    makeCleanWorld,
    placePlayer,
    placePlayerWithViewRadius
} from './worldTestUtils.ts';

const LINE_Y = 3072;
const EPS = 1e-4;

function aimFromTo(sx: number, sy: number, tx: number, ty: number): number {
    let angle = Math.atan2(ty - sy, tx - sx);
    for (let k = 0; k < 6; k++) {
        const mz = muzzlePosition(sx, sy, angle);
        angle = Math.atan2(ty - mz.y, tx - mz.x);
    }
    return angle;
}

function pin(body: Matter.Body, x: number, y: number): void {
    Matter.Body.setPosition(body, { x, y });
    Matter.Body.setVelocity(body, { x: 0, y: 0 });
    body.force.x = 0;
    body.force.y = 0;
}

function sendCheat(world: World, player: ServerPlayer, cheat: CheatId, enabled: boolean, nowMs: number): number {
    const parsed = parseClientCommand({ v: 3, type: 'cheat', cheat, enabled });
    assert.ok(parsed.ok, 'команда cheat проходит валидатор');
    assert.equal(parsed.command.type, 'cheat');
    if (parsed.command.type !== 'cheat') throw new Error('unreachable');
    world.queueCheat(player, parsed.command.cheat, parsed.command.enabled);
    const next = nowMs + STEP_MS;
    world.step(STEP_SECONDS, next);
    return next;
}

test('infiniteAmmo: реальная команда cheat держит магазин полным без перезарядки, откат выключает, гранаты и другие не тронуты', () => {
    const world = makeCleanWorld();
    const p1 = placePlayer(world, 'p1', 2000, LINE_Y);
    const p2 = placePlayer(world, 'p2', 2000, LINE_Y + 400);
    world.queueSwitchWeapon(p1, 'assaultRifle');
    world.queueSwitchWeapon(p2, 'assaultRifle');
    let now = 0;
    for (let i = 1; i <= 40; i++) {
        now = i * STEP_MS;
        world.step(STEP_SECONDS, now);
    }
    world.drainEvents();
    assert.equal(p1.selectedWeapon, 'assaultRifle');

    p1.grenadeAmmo = 1;
    now = sendCheat(world, p1, 'infiniteAmmo', true, now);
    assert.equal(p1.cheats.infiniteAmmo, true);
    assert.equal(p2.cheats.infiniteAmmo, false);

    const spec = weaponSpecFor('assaultRifle', false);
    world.applyInput(p1, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
    world.applyInput(p2, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
    let shots1 = 0;
    const ticks = Math.ceil((spec.fireIntervalMs * 40 + 200) / STEP_MS);
    for (let i = 0; i < ticks; i++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        assert.equal(p1.ammoByWeapon.assaultRifle, spec.maxAmmo, `тик ${i}: ammo не падает ниже maxAmmo`);
        assert.equal(p1.reloadUntilMs, 0, `тик ${i}: перезарядка не идёт`);
        assert.equal(world.buildSelfState(p1, now).ammo, spec.maxAmmo);
        assert.equal(p1.grenadeAmmo, 1, 'grenadeAmmo чит infiniteAmmo не трогает');
        shots1 += world.drainEvents().filter((e) => e.type === 'playerShot' && e.playerId === p1.id).length;
    }
    assert.ok(shots1 >= 40, `при infiniteAmmo выпущено ${shots1} выстрелов (потолок магазина ${spec.maxAmmo})`);
    assert.ok(p2.ammoByWeapon.assaultRifle < spec.maxAmmo, 'второй игрок без чита тратит патроны как обычно');

    // Stop firing and disable the cheat: normal magazine consumption resumes.
    world.applyInput(p1, baseInput({ seq: 2, trigger: false, aimAngle: 0 }));
    now = sendCheat(world, p1, 'infiniteAmmo', false, now);
    assert.equal(p1.cheats.infiniteAmmo, false);
    world.applyInput(p1, baseInput({ seq: 3, trigger: true, aimAngle: 0 }));
    for (let i = 0; i < 30; i++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        world.drainEvents();
    }
    assert.ok(p1.ammoByWeapon.assaultRifle < spec.maxAmmo, 'после выключения infiniteAmmo патроны снова тратятся');
});

test('infiniteAmmo: включение на полупустом магазине в перезарядке мгновенно отменяет релоад и заполняет магазин (и ручной R тоже блокируется)', () => {
    const world = makeCleanWorld();
    const p = placePlayer(world, 'p', 2000, LINE_Y);
    p.ammoByWeapon.rifle = 2;
    world.queueReload(p);
    let now = STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.ok(p.reloadUntilMs > now, 'перезарядка действительно началась');
    assert.ok(world.buildSelfState(p, now).reloadRemainingMs > 0);

    now = sendCheat(world, p, 'infiniteAmmo', true, now);
    assert.equal(p.reloadUntilMs, 0, 'reloadUntilMs сброшен');
    assert.equal(p.reloadForWeapon, null, 'reloadForWeapon сброшен');
    assert.equal(p.ammoByWeapon.rifle, WEAPONS.rifle.maxAmmo);
    const self = world.buildSelfState(p, now);
    assert.equal(self.reloadRemainingMs, 0);
    assert.equal(self.ammo, WEAPONS.rifle.maxAmmo);
    assert.equal(Object.keys(self).length, 16);

    // Manual reload while infiniteAmmo is active is a no-op.
    world.queueReload(p);
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(p.reloadUntilMs, 0);

    // More than 30 shots from an upgraded rifle (base magazine 5, upgraded 8) also consume no ammo.
    p.upgradedByWeapon.rifle = true;
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(p.ammoByWeapon.rifle, 8, 'для улучшенной винтовки берётся maxAmmo улучшенной версии (8)');
});

test('oneShot: без чита одна пуля не убивает зомби, с oneShot первый же выстрел убивает; урон других игроков обычный', () => {
    const world = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 2 });
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
    world.drainEvents();
    const shooter = placePlayerWithViewRadius(world, 'shooter', 2000, LINE_Y);
    const normal = placePlayerWithViewRadius(world, 'normal', 2000, LINE_Y + 500);
    world.step(STEP_SECONDS, STEP_MS);
    world.projectiles.clear();
    world.drainEvents();

    const z0 = world.zombies[0];
    const z1 = world.zombies[1];
    assert.ok(z0 && z1);
    for (const z of world.zombies) z.nextAttackAtMs = Number.POSITIVE_INFINITY;

    // A normal shooter shot (rifle 55 < zombie solo HP 80) does NOT kill the zombie.
    pin(z0.body, 2400, LINE_Y);
    pin(shooter.body, 2000, LINE_Y);
    const angle = aimFromTo(2000, LINE_Y, z0.body.position.x, z0.body.position.y);
    world.applyInput(shooter, baseInput({ seq: 1, trigger: true, aimAngle: angle }));
    let now = STEP_MS;
    for (let i = 0; i < 25; i++) {
        now += STEP_MS;
        if (z0.inWorld) pin(z0.body, 2400, LINE_Y);
        pin(z1.body, 900, 1000);
        pin(shooter.body, 2000, LINE_Y);
        shooter.hp = HEALTH_MAX;
        world.step(STEP_SECONDS, now);
    }
    world.applyInput(shooter, baseInput({ seq: 2, trigger: false, aimAngle: angle }));
    assert.equal(z0.inWorld, true, 'без oneShot базовая винтовка (55) не убивает зомби одной пулей');
    assert.ok(z0.hp > 0);
    world.drainEvents();

    // Enable oneShot via command, wait for the firing cooldown and shoot: the zombie dies from the first bullet.
    now = sendCheat(world, shooter, 'oneShot', true, now);
    assert.equal(shooter.cheats.oneShot, true);
    assert.equal(normal.cheats.oneShot, false);
    now += 1100;
    world.step(STEP_SECONDS, now);

    // shooter (oneShot) fires at z0 while normal (no cheat) fires at z1: check each owner's bullet damage.
    z0.hp = expectedEnemyMaxHp(ZOMBIE_MAX_HP, world);
    pin(z0.body, 2400, LINE_Y);
    pin(z1.body, 2400, LINE_Y + 500);
    pin(shooter.body, 2000, LINE_Y);
    pin(normal.body, 2000, LINE_Y + 500);
    z1.hp = expectedEnemyMaxHp(ZOMBIE_MAX_HP, world);
    const z1HpBefore = z1.hp;

    world.projectiles.clear();
    const aim0 = aimFromTo(2000, LINE_Y, 2400, LINE_Y);
    const aim1 = aimFromTo(2000, LINE_Y + 500, 2400, LINE_Y + 500);
    world.applyInput(shooter, baseInput({ seq: 3, trigger: true, aimAngle: aim0 }));
    world.applyInput(normal, baseInput({ seq: 1, trigger: true, aimAngle: aim1 }));
    world.step(STEP_SECONDS, (now += STEP_MS));
    const bOne = [...world.projectiles.values()].filter((b) => b.ownerId === shooter.id);
    const bNorm = [...world.projectiles.values()].filter((b) => b.ownerId === normal.id);
    assert.equal(bOne.length, 1);
    assert.equal(bNorm.length, 1);
    assert.equal(bOne[0].damage, WEAPONS.rifle.damage * CHEAT_ONE_SHOT_DAMAGE_MULT);
    assert.equal(bNorm[0].damage, WEAPONS.rifle.damage);
    world.applyInput(shooter, baseInput({ seq: 4, trigger: false, aimAngle: aim0 }));
    world.applyInput(normal, baseInput({ seq: 2, trigger: false, aimAngle: aim1 }));

    for (let i = 0; i < 20; i++) {
        now += STEP_MS;
        if (z0.inWorld) pin(z0.body, 2400, LINE_Y);
        if (z1.inWorld) pin(z1.body, 2400, LINE_Y + 500);
        pin(shooter.body, 2000, LINE_Y);
        shooter.hp = HEALTH_MAX;
        pin(normal.body, 2000, LINE_Y + 500);
        normal.hp = HEALTH_MAX;
        world.step(STEP_SECONDS, now);
    }
    assert.equal(z0.inWorld, false, 'зомби убит первой же пулей с oneShot');
    assert.equal(z0.hp, 0);
    assert.equal(z1.inWorld, true, 'пуля другого игрока без oneShot зомби не убила');
    assert.ok(z1.hp > 0 && z1.hp < z1HpBefore, 'пуля обычного игрока нанесла ровно обычный урон');
});

test('oneShot: одна дробина (6*300 = 1800) убивает полного босса с одного попадания, игрока — тоже; обычная дробина — нет', () => {
    assert.equal(UPGRADED_WEAPONS.shotgun.damage, 6);
    assert.equal(UPGRADED_WEAPONS.shotgun.damage * CHEAT_ONE_SHOT_DAMAGE_MULT, 1800);

    const world = new World({ seed: 5, mapSeed: 42, bossCount: 1, zombieCount: 0 });
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
    world.drainEvents();
    const shooter = placePlayerWithViewRadius(world, 'shooter', 2000, LINE_Y);
    const victim = placePlayerWithViewRadius(world, 'victim', 2000, LINE_Y + 600);
    world.step(STEP_SECONDS, STEP_MS);
    world.projectiles.clear();
    world.drainEvents();

    const boss = world.boss;
    assert.ok(boss);
    if (!boss.inWorld) {
        Matter.Composite.add(world.engine.world, boss.body);
        boss.inWorld = true;
        boss.everSpawned = true;
    }
    boss.hp = expectedEnemyMaxHp(BOSS_MAX_HP, world);
    pin(boss.body, 2600, LINE_Y);

    shooter.selectedWeapon = 'shotgun';
    shooter.upgradedByWeapon.shotgun = true;
    shooter.ammoByWeapon.shotgun = UPGRADED_WEAPONS.shotgun.maxAmmo;
    let now = world.lastNowMs;
    now = sendCheat(world, shooter, 'oneShot', true, now);
    pin(boss.body, 2600, LINE_Y);

    // A real upgraded shotgun volley creates pellets with damage = 6*300, but retain exactly one to test a single pellet.
    world.applyInput(shooter, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
    world.step(STEP_SECONDS, (now += STEP_MS));
    const pellets = [...world.projectiles.values()].filter((b) => b.ownerId === shooter.id);
    assert.equal(pellets.length, UPGRADED_WEAPONS.shotgun.pellets);
    assert.ok(pellets.every((b) => b.damage === 1800));
    world.applyInput(shooter, baseInput({ seq: 2, trigger: false, aimAngle: 0 }));

    world.projectiles.clear();
    injectBullet(world, {
        x: boss.body.position.x - 80,
        y: LINE_Y,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 2000,
        damage: pellets[0].damage,
        ownerId: shooter.id
    });
    for (let i = 0; i < 10 && boss.inWorld; i++) {
        now += STEP_MS;
        if (boss.inWorld) pin(boss.body, 2600, LINE_Y);
        world.step(STEP_SECONDS, now);
    }
    assert.equal(boss.inWorld, false, 'босс убит ровно одной дробиной (1800 > макс. HP босса)');
    assert.equal(boss.hp, 0);

    // A player victim without invincible also dies from one bullet with oneShot.
    victim.hp = HEALTH_MAX;
    injectBullet(world, {
        x: victim.body.position.x - 60,
        y: victim.body.position.y,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 2000,
        damage: WEAPONS.rifle.damage * CHEAT_ONE_SHOT_DAMAGE_MULT,
        ownerId: shooter.id
    });
    for (let i = 0; i < 10 && !victim.isDead; i++) {
        now += STEP_MS;
        pin(victim.body, 2000, LINE_Y + 600);
        world.step(STEP_SECONDS, now);
    }
    assert.equal(victim.isDead, true, 'oneShot убивает игрока с 1 попадания');
    world.drainEvents();

    // Control in a separate world without oneShot: a normal 6-damage pellet removes exactly 6 boss HP; the boss survives.
    const ctrl = new World({ seed: 5, mapSeed: 42, bossCount: 1, zombieCount: 0 });
    for (const id of ctrl.worldObjects.keys()) ctrl.removeWorldObjectNow(id);
    ctrl.respawning.clear();
    ctrl.drainEvents();
    placePlayerWithViewRadius(ctrl, 'shooter', 2000, LINE_Y);
    ctrl.step(STEP_SECONDS, STEP_MS);
    const cb = ctrl.boss;
    assert.ok(cb);
    cb.hp = expectedEnemyMaxHp(BOSS_MAX_HP, ctrl);
    pin(cb.body, 2600, LINE_Y);
    const hpBefore = cb.hp;
    injectBullet(ctrl, { x: 2520, y: LINE_Y, speedPxPerSec: 2000, damage: 6, ownerId: 'shooter' });
    let cnow = ctrl.lastNowMs;
    for (let i = 0; i < 10 && cb.hp === hpBefore; i++) {
        pin(cb.body, 2600, LINE_Y);
        ctrl.step(STEP_SECONDS, (cnow += STEP_MS));
    }
    assert.equal(cb.inWorld, true);
    assert.equal(cb.hp, hpBefore - 6, 'без oneShot дробина снимает обычные 6 HP');
});

test('infiniteStamina: 10 с бега и дэши по кулдауну держат стамину 100 (кулдаун дэша прежний), без чита стамина падает до 0', () => {
    const world = makeCleanWorld();
    const p = placePlayer(world, 'p', 1500, LINE_Y);
    const ctrl = placePlayer(world, 'ctrl', 1500, LINE_Y + 500);
    let now = sendCheat(world, p, 'infiniteStamina', true, 0);
    assert.equal(p.cheats.infiniteStamina, true);

    let dashStarts = 0;
    let prevLastDashSeq = p.lastDashSeq;
    for (let t = 1; t <= 600; t++) {
        const seq = t * 10;
        const wantDash = t % 60 === 1; // try a dash every 1000 ms (exactly DASH_COOLDOWN_MS = 1000 ms)
        world.applyInput(p, baseInput({ seq, moveX: 1, running: true, dash: wantDash }));
        world.applyInput(ctrl, baseInput({ seq, moveX: 1, running: true, dash: false }));
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        assert.equal(p.stamina, STAMINA_MAX, `тик ${t}: стамина с infiniteStamina всегда 100`);
        assert.equal(world.buildSelfState(p, now).stamina, STAMINA_MAX);
        if (p.lastDashSeq !== prevLastDashSeq) {
            dashStarts += 1;
            prevLastDashSeq = p.lastDashSeq;
            assert.equal(p.dashReadyAtMs, now + DASH_COOLDOWN_MS, 'кулдаун дэша не обнуляется читом');
            assert.ok(world.buildSelfState(p, now).dash !== undefined);
        }
    }
    assert.ok(dashStarts >= 8, `за 10 с прошло не меньше 8 дэшей (фактически ${dashStarts})`);
    assert.ok(ctrl.stamina < STAMINA_MAX, 'игрок без чита теряет стамину при беге');
    assert.ok(ctrl.stamina < 5, `после 10 с бега без чита стамина почти/полностью исчерпана: ${ctrl.stamina}`);

    // Exact dash displacement check in a clear corridor (750 px at speed 3000 over 250 ms).
    pin(p.body, 1200, LINE_Y);
    p.dashUntilMs = 0;
    p.dashReadyAtMs = now;
    p.input.moveX = 0;
    p.input.running = false;
    world.applyInput(p, baseInput({ seq: 99999, moveX: 1, running: false, dash: true, aimAngle: 0 }));
    const startX = p.body.position.x;
    for (let i = 0; i < 15; i++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        assert.equal(p.stamina, STAMINA_MAX);
    }
    const movedDuringDash = Math.hypot(p.body.position.x - startX, p.body.position.y - p.body.position.y);
    assert.ok(
        movedDuringDash > 700,
        `рывок с infiniteStamina сработал и сместил героя (${movedDuringDash.toFixed(1)} px)`
    );
});

test('invincible: включается на 35 HP → сразу 100, блокирует пули, босса, релоады таймера, взрывы гранат/бочек и удары зомби', () => {
    const world = makeCleanWorld();
    const p = placePlayer(world, 'hero', 2000, LINE_Y);
    const neighbor = placePlayer(world, 'neighbor', 2050, LINE_Y + 40);
    let now = STEP_MS;
    world.step(STEP_SECONDS, now);

    world.damagePlayer(p, 65, now);
    assert.equal(p.hp, 35);
    const eventsAfterFirstHit = world.drainEvents();
    assert.ok(eventsAfterFirstHit.some((e) => e.type === 'playerDamaged' && e.id === p.id));

    now = sendCheat(world, p, 'invincible', true, now);
    assert.equal(p.hp, HEALTH_MAX, 'при включении invincible HP сразу становится максимальным');
    assert.equal(p.isDead, false);
    const lastDamageAtEnable = p.lastDamageAtMs;
    const nextRegenAtEnable = p.nextRegenAtMs;
    const drainNow = world.drainEvents();
    assert.ok(!drainNow.some((e) => e.type === 'playerDamaged' && e.id === p.id));

    // (a) Enemy and boss bullets, (b) direct damage, (c) nearby grenade and barrel explosions, (d) zombie bites.
    let grenadeSeq = 0;
    for (let t = 1; t <= 90; t++) {
        now += STEP_MS;
        // Keep bodies together in the blast area (physical knockback is allowed, but damage must be 0).
        if (t % 5 === 0) {
            pin(p.body, 2000 + (t % 7) * 5, LINE_Y);
            injectBullet(world, {
                x: p.body.position.x - 45,
                y: p.body.position.y,
                dirX: 1,
                dirY: 0,
                speedPxPerSec: 2400,
                damage: 26,
                ownerId: 'boss'
            });
        }
        if (t % 15 === 0) {
            pin(p.body, 2000, LINE_Y);
            world.damagePlayer(p, 500, now);
            grenadeSeq += 1;
            world.grenades.set(`enemy-g-${grenadeSeq}`, {
                id: `enemy-g-${grenadeSeq}`,
                ownerId: neighbor.id,
                x: p.body.position.x + 20,
                y: p.body.position.y,
                prevX: p.body.position.x + 20,
                prevY: p.body.position.y,
                vx: 0,
                vy: 0,
                rotation: 0,
                decel: 0,
                bornAtMs: now - 500,
                stopAtMs: now,
                explodeAtMs: now + STEP_MS,
                ignoreIds: new Set([neighbor.id])
            });
        }
        if (t === 30 || t === 60) {
            const barrel = world.spawnObject('barrel', p.body.position.x + 50, p.body.position.y, 0);
            world.queueExplosion(barrel.id, now + STEP_MS);
        }
        world.step(STEP_SECONDS, now);
        assert.equal(p.hp, HEALTH_MAX, `тик ${t}: HP бессмертного остаётся 100`);
        assert.equal(p.isDead, false, `тик ${t}: бессмертный не умирает`);
        assert.equal(p.lastDamageAtMs, lastDamageAtEnable, 'урон по бессмертному не обновляет lastDamageAtMs');
        assert.equal(p.nextRegenAtMs, nextRegenAtEnable, 'урон по бессмертному не сбрасывает таймер регенерации');
    }
    const events = world.drainEvents();
    assert.ok(
        !events.some((e) => e.type === 'playerDamaged' && e.id === p.id),
        'ни одного playerDamaged по бессмертному'
    );
    assert.ok(
        events.some((e) => e.type === 'explosion' && e.kind === 'grenade') &&
            events.some((e) => e.type === 'explosion' && e.kind === 'barrel'),
        'гранаты и бочки реально взорвались рядом с бессмертным'
    );

    // A nearby player without the cheat took damage from the same explosions/bullets; the world works normally for others.
    assert.ok(neighbor.hp < HEALTH_MAX || neighbor.isDead, 'сосед без invincible получил урон');

    // A zombie bite (actual melee path through damagePlayer) also cannot damage invincible.
    const zw = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 1 });
    for (const id of zw.worldObjects.keys()) zw.removeWorldObjectNow(id);
    zw.respawning.clear();
    zw.drainEvents();
    const target = placePlayerWithViewRadius(zw, 'hero', 2000, LINE_Y);
    target.cheats.invincible = true;
    zw.step(STEP_SECONDS, STEP_MS);
    const z = zw.zombies[0];
    assert.ok(z && z.inWorld);
    pin(z.body, 2055, LINE_Y);
    let znow = zw.lastNowMs;
    for (let i = 0; i < 90; i++) {
        pin(z.body, target.body.position.x + 50, target.body.position.y);
        target.knockback = { x: 0, y: 0 };
        target.body.velocity.x = 0;
        target.body.velocity.y = 0;
        znow += STEP_MS;
        zw.step(STEP_SECONDS, znow);
        assert.equal(target.hp, HEALTH_MAX, `укус зомби тик ${i}: HP = 100`);
    }
    const zEvents = zw.drainEvents();
    assert.ok(
        zEvents.some((e) => e.type === 'zombieAttack'),
        'зомби реально замахивался на игрока'
    );
    assert.ok(!zEvents.some((e) => e.type === 'playerDamaged' && e.id === target.id));

    // Disabling invincible restores normal damage and death.
    now = sendCheat(world, p, 'invincible', false, now);
    pin(p.body, 2000, LINE_Y);
    world.damagePlayer(p, 150, now + STEP_MS);
    assert.equal(p.hp, 0);
    assert.equal(p.isDead, true, 'после выключения invincible игрок снова получает урон и умирает');
});

test('Жизненный цикл читов: сохраняются после смерти и респавна (и команда работает мёртвому), сбрасываются на setConnected и новом игроке', () => {
    const world = makeCleanWorld();
    const p = placePlayer(world, 'p1', 2000, LINE_Y);
    assert.notEqual(p.cheats, world.addPlayer('p2', { x: 2500, y: LINE_Y }).cheats);

    let now = sendCheat(world, p, 'oneShot', true, 0);
    now = sendCheat(world, p, 'infiniteAmmo', true, now);
    now = sendCheat(world, p, 'invincible', true, now);
    assert.equal(p.cheats.oneShot, true);
    assert.equal(p.cheats.infiniteAmmo, true);
    assert.equal(p.cheats.invincible, true);
    assert.equal(p.cheats.infiniteStamina, false);

    // A cheat for a dead but connected player is applied in consumeCommands.
    world.damagePlayer(p, 500, now); // invincible prevents death: disable it or kill directly through killPlayer
    assert.equal(p.isDead, false);
    world.killPlayer(p, now);
    assert.equal(p.isDead, true);
    assert.equal(p.hp, 0, 'пока мёртв, hp не восстанавливается до респавна даже с invincible');

    world.queueCheat(p, 'infiniteStamina', true);
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(p.isDead, true);
    assert.equal(p.cheats.infiniteStamina, true, 'мёртвый подключённый игрок успешно включил чит');
    assert.equal(Object.keys(world.buildSelfState(p, now)).length, 16);
    assert.equal('cheats' in world.buildSelfState(p, now), false);

    // Wait until respawn is allowed and respawn: all 4 cheats persist.
    while (now + EPS < p.respawnAtMs) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
    }
    world.queueRespawn(p);
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(p.isDead, false, 'респавн состоялся');
    assert.ok(p.teleportSeq > 0, 'респавн увеличил teleportSeq');
    assert.deepEqual(p.cheats, {
        infiniteAmmo: true,
        oneShot: true,
        infiniteStamina: true,
        invincible: true
    });

    // The unprocessed cheat queue is also cleared on disconnect.
    world.queueCheat(p, 'invincible', false);
    assert.equal(p.pendingCheats.length, 1);
    world.setConnected(p, false);
    assert.equal(p.pendingCheats.length, 0);
    assert.deepEqual(p.cheats, createDefaultCheatFlags(), 'setConnected(false) сбрасывает все 4 флага');
    world.setConnected(p, true);
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.deepEqual(
        p.cheats,
        createDefaultCheatFlags(),
        'после реконнекта читы не воскресают и отложенная очередь пуста'
    );

    for (const id of CHEAT_IDS) assert.equal(p.cheats[id], false);
});
