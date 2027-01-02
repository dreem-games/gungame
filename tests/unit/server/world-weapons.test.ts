import assert from 'node:assert/strict';
import test from 'node:test';

import type { ServerPlayer, World } from '../../../server/World.ts';
import { BULLET_TTL_SEC, STEP_SECONDS, SWITCH_DELAY_MS } from '../../../shared/constants.ts';
import type { GameEvent } from '../../../shared/protocol.ts';
import { START_WEAPON, WEAPONS } from '../../../shared/weapons.ts';
import type { WeaponId } from '../../../shared/weapons.ts';

import { baseInput, injectBullet, makeCleanWorld, placePlayer } from './worldTestUtils.ts';

const DT_MS = 1000 * STEP_SECONDS;

function fireForTicks(world: World, p: ServerPlayer, weaponId: WeaponId, aimAngle: number, t0: number): void {
    p.selectedWeapon = weaponId;
    p.ammoByWeapon[weaponId] = WEAPONS[weaponId].maxAmmo;
    p.reloadUntilMs = 0;
    p.reloadForWeapon = null;
    p.nextFireAtMs = 0;
    p.switchUntilMs = 0;
    p.input.aimAngle = aimAngle;
    world.applyInput(p, baseInput({ seq: p.lastInputSeq + 1, trigger: true, aimAngle }));
    world.step(STEP_SECONDS, t0);
    world.applyInput(p, baseInput({ seq: p.lastInputSeq + 1, trigger: false, aimAngle }));
}

test('Стартовое состояние игрока: START_WEAPON, полные магазины, nextFireAtMs=0, выстрел с первого шага', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'p1', 3000, 3000);
    assert.equal(p.selectedWeapon, START_WEAPON);
    assert.deepEqual(p.ammoByWeapon, { rifle: 5, assaultRifle: 24, shotgun: 1 });
    assert.equal(p.nextFireAtMs, 0);
    assert.equal(p.reloadUntilMs, 0);

    w.applyInput(p, baseInput({ seq: 0, trigger: true, aimAngle: 0.5 }));
    w.step(STEP_SECONDS, 0);
    assert.equal(w.shotsFired, 1);
    assert.equal(w.projectiles.size, 1);
    assert.equal(p.ammoByWeapon[START_WEAPON], WEAPONS[START_WEAPON].maxAmmo - 1);
    assert.ok(Math.abs(p.body.angle - 0.5) < 1e-9, 'поворот тела Matter совпадает с aimAngle');
});

test('Rifle: fireIntervalMs 1000 при удержании trigger, 5 патронов -> авто-reload 2700ms, границы reloadUntilMs', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'p1', 3000, 3000);
    w.applyInput(p, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));

    const shotTimes: number[] = [];
    let lastShots = 0;
    // Ticks 0..240 -> nowMs from 0 through 4000 inclusive (5 shots).
    for (let tick = 0; tick <= 240; tick++) {
        const now = tick * DT_MS;
        w.step(STEP_SECONDS, now);
        if (w.shotsFired !== lastShots) {
            assert.equal(w.shotsFired - lastShots, 1);
            shotTimes.push(now);
            lastShots = w.shotsFired;
        }
    }

    assert.equal(shotTimes.length, 5);
    assert.deepEqual(
        shotTimes.map((t) => Math.round(t)),
        [0, 1000, 2000, 3000, 4000]
    );
    for (let i = 1; i < shotTimes.length; i++) {
        assert.ok(shotTimes[i] - shotTimes[i - 1] >= 1000 - 1e-6, 'интервал между выстрелами >= 1000 мс');
    }
    assert.equal(p.ammoByWeapon.rifle, 0);
    assert.equal(p.reloadUntilMs, 4000 + WEAPONS.rifle.reloadMs);
    assert.equal(p.reloadForWeapon, 'rifle');

    // The sixth attempt and reload command during auto-reload neither fire nor shift reloadUntilMs.
    w.queueReload(p);
    w.step(STEP_SECONDS, 5000);
    assert.equal(w.shotsFired, 5);
    assert.equal(p.ammoByWeapon.rifle, 0);
    assert.equal(p.reloadUntilMs, 6700);

    // 10 ms before completion, ammo is still 0. Release the trigger to check the magazine exactly at the boundary.
    w.applyInput(p, baseInput({ seq: 2, trigger: false }));
    w.step(STEP_SECONDS, 6690);
    assert.equal(p.ammoByWeapon.rifle, 0);
    assert.equal(w.buildSelfState(p, 6690).reloadRemainingMs, 10);

    // Exactly when nowMs >= reloadUntilMs, the magazine is full at maxAmmo and reloadUntilMs === 0.
    w.step(STEP_SECONDS, 6700);
    assert.equal(p.ammoByWeapon.rifle, WEAPONS.rifle.maxAmmo);
    assert.equal(p.reloadUntilMs, 0);
    assert.equal(p.reloadForWeapon, null);
    assert.equal(w.buildSelfState(p, 6700).reloadRemainingMs, 0);
    assert.equal(w.shotsFired, 5);
});

test('Ручной reload: полный магазин no-op, частичный стартует 2700ms, повторный reload не продлевает таймер', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'p1', 3000, 3000);

    // A full magazine does not start a manual reload.
    w.queueReload(p);
    w.step(STEP_SECONDS, 100);
    assert.equal(p.reloadUntilMs, 0);
    assert.equal(p.reloadForWeapon, null);

    fireForTicks(w, p, 'rifle', 0, 200);
    assert.equal(p.ammoByWeapon.rifle, 4);

    w.queueReload(p);
    w.step(STEP_SECONDS, 1000);
    assert.equal(p.reloadUntilMs, 3700);
    assert.equal(p.reloadForWeapon, 'rifle');

    // Repeated queueReload calls midway and near the end neither reset nor extend reloadUntilMs.
    w.queueReload(p);
    w.step(STEP_SECONDS, 1500);
    assert.equal(p.reloadUntilMs, 3700);
    w.queueReload(p);
    w.queueReload(p);
    w.step(STEP_SECONDS, 3000);
    assert.equal(p.reloadUntilMs, 3700);
    assert.equal(p.ammoByWeapon.rifle, 4, 'до завершения магазин не пополняется');
    assert.equal(w.buildSelfState(p, 3000).reloadRemainingMs, 700, 'прогресс перезарядки не откатился');

    w.step(STEP_SECONDS, 3700);
    assert.equal(p.ammoByWeapon.rifle, 5);
    assert.equal(p.reloadUntilMs, 0);
});

test('switchWeapon во время перезарядки: отменяет reload без пополнения старого слота, cooldown 250 мс, магазины независимы', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'p1', 3000, 3000);

    fireForTicks(w, p, 'rifle', 0, 0); // rifle ammo -> 4
    assert.equal(p.ammoByWeapon.rifle, 4);
    w.queueReload(p);
    w.step(STEP_SECONDS, 500);
    assert.ok(p.reloadUntilMs > 500);

    const tSwitch = 800;
    w.queueSwitchWeapon(p, 'assaultRifle');
    w.step(STEP_SECONDS, tSwitch);
    assert.equal(p.selectedWeapon, 'assaultRifle');
    assert.equal(w.buildSelfState(p, tSwitch).weaponId, 'assaultRifle');
    assert.equal(p.reloadUntilMs, 0);
    assert.equal(p.reloadForWeapon, null);
    assert.equal(p.ammoByWeapon.rifle, 4, 'отмена перезарядки не дозаполняет старый магазин');
    assert.equal(p.switchUntilMs, tSwitch + SWITCH_DELAY_MS);
    assert.ok(p.nextFireAtMs >= tSwitch + 250 - 1e-6);

    // Advance well past the old reloadUntilMs; the old magazine remains partially empty.
    w.applyInput(p, baseInput({ seq: 10, trigger: true, aimAngle: 0 }));
    let shotsInCooldown = 0;
    const baseShots = w.shotsFired;
    let prevShots = baseShots;
    for (let tick = 1; tick <= 16; tick++) {
        // now runs from 816.67 to 1066.67; there must be no firing before 1050 (tSwitch + 250 = 1050).
        const now = tSwitch + tick * DT_MS;
        w.step(STEP_SECONDS, now);
        const delta = w.shotsFired - prevShots;
        prevShots = w.shotsFired;
        if (now < tSwitch + 250 - 1e-3) shotsInCooldown += delta;
    }
    assert.equal(shotsInCooldown, 0, 'в течение 250 мс после смены оружия стрельбы нет');
    assert.ok(w.shotsFired > baseShots, 'после switchUntilMs стреляет уже новое оружие');
    const arBullets = [...w.projectiles.values()].filter((b) => b.weaponId === 'assaultRifle');
    assert.ok(arBullets.length > 0, 'летят снаряды именно assaultRifle');
    assert.equal(p.ammoByWeapon.rifle, 4);

    // Spend exactly 3 AR rounds over 200 ms (100 ms interval), then check magazine independence.
    w.projectiles.clear();
    w.applyInput(p, baseInput({ seq: 20, trigger: false }));
    p.nextFireAtMs = 2000;
    p.switchUntilMs = 0;
    p.ammoByWeapon.assaultRifle = WEAPONS.assaultRifle.maxAmmo;
    for (const t of [2000, 2100, 2200]) {
        w.applyInput(p, baseInput({ seq: p.lastInputSeq + 1, trigger: true }));
        w.step(STEP_SECONDS, t);
        w.applyInput(p, baseInput({ seq: p.lastInputSeq + 1, trigger: false }));
    }
    assert.equal(p.ammoByWeapon.assaultRifle, 21);

    w.queueSwitchWeapon(p, 'rifle');
    w.step(STEP_SECONDS, 2300);
    assert.equal(p.ammoByWeapon.rifle, 4, 'при возврате на rifle сохранился его остаток 4');
    w.queueSwitchWeapon(p, 'assaultRifle');
    w.step(STEP_SECONDS, 2600);
    assert.equal(p.ammoByWeapon.assaultRifle, 21, 'при возврате на AR остаток 21 сохранился (перезарядки не было)');

    // The server ignores an unknown weapon string.
    w.queueSwitchWeapon(p, 'laser' as WeaponId);
    w.step(STEP_SECONDS, 2700);
    assert.equal(p.selectedWeapon, 'assaultRifle');
});

test('Мульти-оружейный залп невозможен: лишние поля в input срезаются, один step стреляет одним оружием', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'p1', 3000, 3000);
    const raw = {
        ...baseInput({ seq: 1, trigger: true, aimAngle: 0 }),
        weaponId: 'shotgun',
        weapon: 'shotgun',
        damage: 9999,
        speed: 99999,
        pellets: 32,
        piercing: false,
        ammo: 999
    };
    w.applyInput(p, raw);
    assert.deepEqual(Object.keys(p.input).toSorted(), [
        'aimAngle',
        'dash',
        'moveX',
        'moveY',
        'running',
        'seq',
        'trigger'
    ]);

    w.step(STEP_SECONDS, 0);
    assert.equal(w.shotsFired, 1);
    assert.equal(w.projectiles.size, 1, 'ровно 1 снаряд rifle, а не 32 дроби');
    const bullet = [...w.projectiles.values()][0];
    assert.equal(bullet.weaponId, 'rifle');
    assert.equal(bullet.damage, WEAPONS.rifle.damage);
    assert.equal(bullet.speedPxPerSec, WEAPONS.rifle.speedPxPerSec);
    assert.equal(bullet.piercing, true);
    assert.ok(
        Math.abs(
            Math.hypot(bullet.dirX * bullet.speedPxPerSec, bullet.dirY * bullet.speedPxPerSec) - bullet.speedPxPerSec
        ) < 1e-6
    );
});

function runShotgunVolley(seed: number) {
    const w = makeCleanWorld(seed);
    const p = placePlayer(w, 'shooter', 3000, 3000);
    w.queueSwitchWeapon(p, 'shotgun');
    w.step(STEP_SECONDS, 0); // consume switch -> switchUntilMs = 250

    w.applyInput(p, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
    w.step(STEP_SECONDS, 250); // exactly at switchUntilMs boundary

    const bullets = [...w.projectiles.values()];
    const spreadParams = bullets
        .map((b) => ({ angleOffset: Math.atan2(b.dirY, b.dirX), speed: b.speedPxPerSec }))
        .toSorted((a, b) => a.angleOffset - b.angleOffset);

    const allEvents: GameEvent[] = [];
    allEvents.push(...w.drainEvents());

    // Keep holding the trigger and spam reload until reloading ends; there must be no second shot.
    w.queueReload(p);
    for (const t of [300, 500, 1000, 2949]) {
        w.queueReload(p);
        w.step(STEP_SECONDS, t);
        allEvents.push(...w.drainEvents());
    }
    return { w, p, bullets, spreadParams, events: allEvents };
}

test('Shotgun: ровно 32 дроби на 1 выстрел, 1 ammo, ОДНО событие playerShot, скорости 720..1080, gaussian разброс и детерминизм', () => {
    const { w, p, bullets, spreadParams, events } = runShotgunVolley(1234);
    assert.equal(bullets.length, 32);
    assert.equal(w.projectiles.size, 32);
    for (const b of bullets) {
        assert.equal(b.weaponId, 'shotgun');
        assert.equal(b.damage, WEAPONS.shotgun.damage);
        assert.equal(b.piercing, false);
        assert.ok(b.speedPxPerSec >= 720 && b.speedPxPerSec <= 1080, `скорость дроби ${b.speedPxPerSec}`);
    }

    assert.equal(p.ammoByWeapon.shotgun, 0);
    assert.equal(w.shotsFired, 1, 'ровно один выстрел на сервере (не 32)');
    assert.equal(p.reloadUntilMs, 250 + WEAPONS.shotgun.reloadMs, 'магазин 1 -> немедленный auto-reload 2700 мс');
    assert.equal(p.reloadForWeapon, 'shotgun');
    assert.equal(w.shotsFired, 1, 'во время перезарядки дробовик не стреляет никаким trigger/reload');

    const shotEvents = events.filter((e) => e.type === 'playerShot');
    assert.equal(shotEvents.length, 1, 'ровно ОДНО событие playerShot на весь залп');
    assert.equal(shotEvents[0].weaponId, 'shotgun');
    assert.equal(shotEvents[0].playerId, p.id);
    assert.equal(shotEvents[0].angle, 0);

    const offsets = spreadParams.map((s) => s.angleOffset);
    const mean = offsets.reduce((a, b) => a + b, 0) / offsets.length;
    const variance = offsets.reduce((a, b) => a + (b - mean) ** 2, 0) / offsets.length;
    const std = Math.sqrt(variance);
    assert.ok(std > 0.04 && std < 0.2, `std разброса дроби=${std}`);
    assert.ok(Math.abs(mean) < 0.1);
    assert.ok(
        offsets.every((a) => Math.abs(a) <= 0.3 + 1e-9),
        'gaussian сумма трёх равномерных ограничена ±3*spreadRad'
    );
    assert.ok(new Set(offsets.map((a) => a.toFixed(6))).size > 24, 'дроби не летят одной линией');

    const repeat = runShotgunVolley(1234);
    assert.deepEqual(repeat.spreadParams, spreadParams, 'при одном seed набор (angleOffset, speed) совпадает побитово');
    const otherSeed = runShotgunVolley(999);
    assert.notDeepEqual(otherSeed.spreadParams, spreadParams);

    // At reloadUntilMs the shotgun is reloaded (trigger=false) and can fire 32 pellets again.
    w.applyInput(p, baseInput({ seq: 50, trigger: false }));
    w.step(STEP_SECONDS, 2950);
    assert.equal(p.ammoByWeapon.shotgun, 1);
    assert.equal(p.reloadUntilMs, 0);
    w.applyInput(p, baseInput({ seq: 51, trigger: true }));
    w.step(STEP_SECONDS, 3000);
    assert.equal(w.shotsFired, 2);
});

test('Иммунитет владельца: своя пуля не ранит стрелка и не гасится им (даже летя сквозь его центр)', () => {
    const w = makeCleanWorld(7);
    const shooter = placePlayer(w, 'shooter', 3000, 3000);
    const victim = placePlayer(w, 'victim', 3300, 3000);

    // Inject a bullet just behind the shooter, traveling through the shooter's center toward the target.
    injectBullet(w, {
        x: 2900,
        y: 3000,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 3600,
        damage: 55,
        piercing: false,
        ownerId: shooter.id
    });
    for (let i = 1; i <= 10; i++) w.step(STEP_SECONDS, i * DT_MS);

    assert.equal(shooter.hp, 100, 'владелец никогда не получает урон от своей пули');
    assert.equal(victim.hp, 45, 'пуля прошла сквозь владельца и нанесла damage цели');
    assert.equal(w.projectiles.size, 0, 'на игроке-жертве пуля погасилась');
    const dmgEvents = w.drainEvents().filter((e) => e.type === 'playerDamaged');
    assert.equal(dmgEvents.length, 1);
    assert.equal(dmgEvents[0].type === 'playerDamaged' && dmgEvents[0].id, victim.id);

    // A real rifle shot over 6 ticks in an empty field: the shooter does not stop it, and it travels 60 px/tick.
    const w2 = makeCleanWorld(8);
    const p = placePlayer(w2, 'solo', 3000, 3000);
    w2.applyInput(p, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
    w2.step(STEP_SECONDS, 0);
    w2.applyInput(p, baseInput({ seq: 2, trigger: false }));
    const b = [...w2.projectiles.values()][0];
    assert.ok(b !== undefined);
    const startX = b.x;
    const startY = b.y;
    for (let i = 1; i <= 6; i++) w2.step(STEP_SECONDS, i * DT_MS);
    const after = w2.projectiles.get(b.id);
    assert.ok(after !== undefined, 'своя пуля не исчезла на владельце');
    const alongFlight = (after.x - startX) * b.dirX + (after.y - startY) * b.dirY;
    const perpFlight = -(after.x - startX) * b.dirY + (after.y - startY) * b.dirX;
    assert.ok(Math.abs(alongFlight - 360) < 1e-6, `сдвиг вдоль линии за 6 тиков=${alongFlight}, ожидалось 360`);
    assert.ok(Math.abs(perpFlight) < 1e-6, 'траектория снаряда прямолинейна');
    assert.equal(p.hp, 100);
    assert.ok(after.ttlSec < BULLET_TTL_SEC && after.ttlSec > 2.8);
});
