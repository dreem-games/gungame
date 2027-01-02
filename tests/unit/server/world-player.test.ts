import assert from 'node:assert/strict';
import test from 'node:test';

import Matter from 'matter-js';

import { isSpawnAreaFree, isSpawnUnseenByPlayers } from '../../../server/mapGen.ts';
import { World } from '../../../server/World.ts';
import {
    DASH_DURATION_MS,
    OIL_SLOW_MULTIPLIER,
    OIL_PUDDLE_TTL_MS,
    PLAYER_RADIUS,
    RESPAWN_DELAY_MS,
    RUN_SPEED,
    STEP_SECONDS,
    STAMINA_MAX,
    WALK_SPEED,
    WORLD_SIZE
} from '../../../shared/constants.ts';
import { WEAPONS } from '../../../shared/weapons.ts';

import {
    baseInput,
    bodyInEngine,
    countBodyInEngine,
    injectBullet,
    makeCleanWorld,
    placePlayer,
    runTicks
} from './worldTestUtils.ts';

const DT_MS = 1000 * STEP_SECONDS;

test('Стамина и скорости: ходьба 300 (300px за 60 тиков), бег 540 с расходом 20/с, стоящий Shift реген 15/с, vx в px/s', () => {
    // Walk for 1 s in an empty field: exactly 300 ± 1 px and vx ≈ 300 px/s (not 5 px/tick).
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'walker', 3000, 3000);
    w.applyInput(p, baseInput({ seq: 1, moveX: 1, moveY: 0, running: false, aimAngle: 0.3 }));
    const x0 = p.body.position.x;
    runTicks(w, 60, 1000);
    assert.ok(Math.abs(p.body.position.x - x0 - WALK_SPEED) <= 1, `сдвиг за 1с ходьбы=${p.body.position.x - x0}`);
    assert.ok(Math.abs(p.body.position.y - 3000) < 1e-6);
    const walkState = w.buildSelfState(p, 7000);
    assert.ok(
        Math.abs(walkState.vx - 300) < 0.2 && Math.abs(walkState.vy) < 0.2,
        `vx=${walkState.vx} (должен быть px/s ~300)`
    );
    assert.equal(walkState.stamina, 100, 'ходьба не тратит стамину');

    // Run for 60 ticks: stamina 100 -> 80 ± 0.05, speed 540 px/s.
    const wr = makeCleanWorld(7);
    const pr = placePlayer(wr, 'runner', 3000, 3000);
    wr.applyInput(pr, baseInput({ seq: 1, moveX: 1, moveY: 0, running: true }));
    runTicks(wr, 60, 1000);
    assert.ok(Math.abs(pr.stamina - 80) < 0.05, `бег 1с стамина=${pr.stamina}`);
    const runSelf = wr.buildSelfState(pr, 2000);
    assert.ok(Math.abs(runSelf.vx - RUN_SPEED) < 0.2, `vx бега=${runSelf.vx}`);

    // Standing with Shift held restores rather than spends stamina: +15 in 1 s (50 -> 65).
    const ws = makeCleanWorld(7);
    const ps = placePlayer(ws, 'stander', 3000, 3000);
    ps.stamina = 50;
    ws.applyInput(ps, baseInput({ seq: 1, moveX: 0, moveY: 0, running: true }));
    runTicks(ws, 60, 1000);
    assert.ok(Math.abs(ps.stamina - 65) < 0.1, `стоящий Shift 1с стамина=${ps.stamina}`);
});

test('0 стамины при Shift + движении: 30 подряд тиков стамина ровно 0 и скорость стабильно 300 (без мерцания 540)', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'tired', 3000, 3000);
    p.stamina = 0;
    w.applyInput(p, baseInput({ seq: 1, moveX: 1, moveY: 0, running: true }));

    for (let i = 1; i <= 30; i++) {
        w.step(STEP_SECONDS, 1000 + i * DT_MS);
        assert.equal(p.stamina, 0, `тик ${i}: стамина должна оставаться 0`);
        const vx = w.buildSelfState(p, 1000 + i * DT_MS).vx;
        assert.ok(Math.abs(vx - WALK_SPEED) < 0.2, `тик ${i}: скорость ${vx} мерцает вместо стабильных 300`);
    }

    // Releasing Shift while moving starts regeneration and keeps walking speed.
    w.applyInput(p, baseInput({ seq: 2, moveX: 1, moveY: 0, running: false }));
    w.step(STEP_SECONDS, 1000 + 31 * DT_MS);
    assert.ok(p.stamina > 0, 'после отпускания Shift стамина начала восстанавливаться');

    // The server renormalizes moveX=3, moveY=4 -> speed remains 300, not 5*300.
    w.applyInput(p, baseInput({ seq: 3, moveX: 3, moveY: 4, running: true }));
    w.step(STEP_SECONDS, 2000);
    const s = w.buildSelfState(p, 2000);
    assert.ok(Math.abs(Math.hypot(s.vx, s.vy) - WALK_SPEED) < 0.5, `скорость при move(3,4)=${Math.hypot(s.vx, s.vy)}`);
    assert.ok(Math.abs(p.body.angle - p.input.aimAngle) < 1e-9);
});

test('Дэш: на месте по aimAngle проходит ~750px по +Y, списывает 30 один раз, импульс сбрасывается за 1 step', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'dasher', 3072, 2000);
    const x0 = p.body.position.x;
    const y0 = p.body.position.y;

    w.applyInput(p, baseInput({ seq: 1, moveX: 0, moveY: 0, aimAngle: Math.PI / 2, dash: true }));
    w.step(STEP_SECONDS, 1000);
    assert.equal(p.stamina, STAMINA_MAX - 30, 'ровно 30 стамины списано на старте дэша');
    assert.equal(p.dashQueued, null, 'импульс dash сбрасывается после одного step');
    assert.equal(p.dashUntilMs, 1000 + DASH_DURATION_MS);
    assert.equal(p.dashReadyAtMs, 1000 + 1000);

    // Send dash:true with new seq EVERY tick during cooldown: no repeated dash or stamina charge.
    for (let tick = 2; tick <= 15; tick++) {
        w.applyInput(p, baseInput({ seq: tick, aimAngle: Math.PI / 2, dash: true }));
        w.step(STEP_SECONDS, 1000 + (tick - 1) * DT_MS);
        assert.equal(p.dashQueued, null);
    }
    const dx = p.body.position.x - x0;
    const dy = p.body.position.y - y0;
    assert.ok(Math.abs(dx) < 1, `на месте дэш с aim=π/2 не должен смещать x, dx=${dx}`);
    assert.ok(Math.abs(dy - 750) <= 750 * 0.05, `путь дэша dy=${dy}, ожидалось ~750 (±5%)`);
    assert.equal(p.stamina, STAMINA_MAX - 30, 'стамина за 15 тиков дэша списана один раз (30), без повторных списаний');

    // During cooldown (until t0+1000), repeated dashes do not move the player or reduce stamina below 70.
    const posAfterDash = { x: p.body.position.x, y: p.body.position.y };
    for (let tick = 16; tick <= 58; tick++) {
        w.applyInput(p, baseInput({ seq: tick, aimAngle: Math.PI / 2, dash: true }));
        w.step(STEP_SECONDS, 1000 + (tick - 1) * DT_MS);
    }
    assert.ok(
        Math.hypot(p.body.position.x - posAfterDash.x, p.body.position.y - posAfterDash.y) < 1,
        'повторный dash в кулдауне не сработал'
    );
    assert.ok(p.stamina >= 70 - 1e-6, 'повторного списания 30 стамины не произошло');
});

test('Дэш кулдаун 1000 мс на целочисленных тиках: на 1000−1 тик не срабатывает, ровно на 1000 мс срабатывает; диагональ', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'd', 3072, 2000);
    // First dash exactly at t0 = 0.
    w.applyInput(p, baseInput({ seq: 1, aimAngle: 0, dash: true }));
    w.step(STEP_SECONDS, 0);
    assert.equal(p.dashReadyAtMs, 1000);

    // Advance to tick 59 (nowMs = 983.333 ms = 1000 − 1 tick).
    for (let tick = 1; tick <= 59; tick++) {
        if (tick === 59) w.applyInput(p, baseInput({ seq: 2, aimAngle: 0, dash: true }));
        w.step(STEP_SECONDS, tick * DT_MS);
    }
    assert.equal(p.dashReadyAtMs, 1000, 'на тике 59 (983.33 мс) дэш отклонён кулдауном');
    assert.equal(p.dashUntilMs, DASH_DURATION_MS, 'dashUntilMs остался от первого дэша');

    // At exactly 1000 ms (tick 60), a new impulse starts a dash.
    const xBefore = p.body.position.x;
    w.applyInput(p, baseInput({ seq: 3, aimAngle: 0, dash: true }));
    w.step(STEP_SECONDS, 60 * DT_MS);
    assert.equal(p.dashUntilMs, 1250);
    assert.equal(p.dashReadyAtMs, 2000);
    assert.ok(p.body.position.x > xBefore, 'новый дэш начал движение в тик 60');

    // A diagonal dash fixes dashDir to the movement vector, not aimAngle (aimAngle=0, movement (1,-1)).
    const wd = makeCleanWorld(7);
    const pd = placePlayer(wd, 'diag', 3000, 3000);
    wd.applyInput(pd, baseInput({ seq: 1, moveX: 1, moveY: -1, aimAngle: 0, dash: true }));
    runTicks(wd, 15, 0);
    const dx = pd.body.position.x - 3000;
    const dy = pd.body.position.y - 3000;
    assert.ok(dx > 500 && dy < -500 && Math.abs(dx + dy) < 5, `диагональный дэш dx=${dx}, dy=${dy}`);

    // Zero stamina (<30) prevents the dash, but the impulse is still cleared.
    const wLow = makeCleanWorld(7);
    const pLow = placePlayer(wLow, 'low', 3000, 3000);
    pLow.stamina = 10;
    wLow.applyInput(pLow, baseInput({ seq: 1, dash: true }));
    wLow.step(STEP_SECONDS, 1000);
    assert.equal(pLow.dashUntilMs, 0);
    assert.equal(pLow.dashQueued, null);
});

test('Масляная лужа: ходьба 135 px/s (300*0.45) и бег 243 px/s (540*0.45), после истечения TTL замедление пропадает', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'p', 3000, 3000);
    const puddleId = 'test-puddle';
    const t0 = 10_000;
    w.puddles.set(puddleId, { id: puddleId, x: 3000, y: 3000, radius: 420, expiresAtMs: t0 + OIL_PUDDLE_TTL_MS });
    assert.ok(Math.abs(OIL_SLOW_MULTIPLIER - 0.45) < 1e-12);

    // Walk for 1 s inside the puddle (135px displacement < 420 radius, so the player stays inside).
    w.applyInput(p, baseInput({ seq: 1, moveX: 1, moveY: 0, running: false }));
    runTicks(w, 60, t0);
    assert.ok(Math.hypot(p.body.position.x - 3000, p.body.position.y - 3000) < 420, 'всё ещё внутри лужи');
    const walkSlowedVx = w.buildSelfState(p, t0 + 1000).vx;
    assert.ok(Math.abs(walkSlowedVx - 135) < 0.2, `скорость в луже ходьбой=${walkSlowedVx}, ожидалось 135`);
    assert.ok(Math.abs(p.body.position.x - (3000 + 135)) < 1.5);

    // Running in the puddle -> 243 px/s.
    p.input.moveX = 0;
    w.applyInput(p, baseInput({ seq: 2, moveX: 1, moveY: 0, running: true }));
    w.step(STEP_SECONDS, t0 + 1100);
    assert.ok(
        Math.abs(w.buildSelfState(p, t0 + 1100).vx - 243) < 0.5,
        `скорость бега в луже=${w.buildSelfState(p, t0 + 1100).vx}`
    );

    // For expiration, place the player at the center of a separate new puddle with a 100 ms TTL.
    w.puddles.clear();
    Matter.Body.setPosition(p.body, { x: 3000, y: 3000 });
    Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
    w.puddles.set('short', { id: 'short', x: 3000, y: 3000, radius: 420, expiresAtMs: t0 + 5000 + 100 });
    w.applyInput(p, baseInput({ seq: 3, moveX: 1, moveY: 0, running: false }));
    w.step(STEP_SECONDS, t0 + 5000 + 50);
    assert.ok(Math.abs(w.buildSelfState(p).vx - 135) < 0.5);
    w.step(STEP_SECONDS, t0 + 5000 + 100); // on the removal tick the puddle is erased from the map
    assert.equal(w.puddles.has('short'), false, 'истёкшая лужа удалена из world.puddles');
    assert.equal(
        w.buildObjectStates().some((o) => o.id === 'short'),
        false,
        'лужа исчезла и из сериализации объектов'
    );
    w.step(STEP_SECONDS, t0 + 5000 + 200);
    assert.ok(
        Math.abs(w.buildSelfState(p).vx - WALK_SPEED) < 0.2,
        'после исчезновения лужи замедление 0.45 больше не применяется'
    );
});

test('Регенерация HP вне боя: 50 до +7499 мс, 52 на +7500, далее +2 каждые 500 мс (4 HP/с) и потолок ровно 100', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'regen', 3000, 3000);
    const t0 = 100_000;
    w.damagePlayer(p, 50, t0);
    assert.equal(p.hp, 50);

    for (const dt of [1000, 5000, 7499]) {
        w.step(STEP_SECONDS, t0 + dt);
        assert.equal(p.hp, 50, `на +${dt} мс HP ещё 50 (реген не начался раньше 7500 мс)`);
    }
    w.step(STEP_SECONDS, t0 + 7500);
    assert.equal(p.hp, 52, 'ровно на +7500 мс первая порция +2 (HP = 52)');
    w.step(STEP_SECONDS, t0 + 8000);
    assert.equal(p.hp, 54, 'на +8000 мс HP = 54');
    w.step(STEP_SECONDS, t0 + 8990);
    assert.equal(p.hp, 56, 'на +8990 мс HP = 56 (порция +2 на +8500 уже пришла, на +8990 новой нет)');
    w.step(STEP_SECONDS, t0 + 9000);
    assert.equal(p.hp, 58, 'на +9000 мс HP = 58 (скорость ровно 4 HP/с)');

    // The while loop catches up after a large nowMs jump at +2 per interval, capped at exactly 100.
    w.step(STEP_SECONDS, t0 + 12_000);
    assert.equal(p.hp, 70, 'скачок до +12000 мс догоняет 6 интервалов 9500..12000 по +2 ровно до 70 HP');
    w.step(STEP_SECONDS, t0 + 19_000);
    assert.equal(p.hp, 98, 'на +19000 мс HP = 98 (ещё 14 шагов по +2 от 70)');
    w.step(STEP_SECONDS, t0 + 19_500);
    assert.equal(p.hp, 100, 'на +19500 мс HP достигает ровно 100');
    assert.ok(Number.isInteger(p.hp), 'hp остаётся целым');

    // Clamp the last increment for odd HP: 99 + 2 -> exactly 100, not 101.
    w.damagePlayer(p, 1, t0 + 20_000);
    assert.equal(p.hp, 99);
    w.step(STEP_SECONDS, t0 + 20_000 + 7499);
    assert.equal(p.hp, 99, 'после повторного урона на 99 HP до +7499 мс хила нет');
    w.step(STEP_SECONDS, t0 + 20_000 + 7500);
    assert.equal(p.hp, 100, 'порция +2 при HP = 99 обрезается клампом ровно до 100 (не 101)');
    w.step(STEP_SECONDS, t0 + 30_000);
    assert.equal(p.hp, 100, 'HP никогда не превышает 100');
});

test('Регенерация HP: новый урон (прямой, нулевой и пулей) сбрасывает 7,5-секундный таймер', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'regenReset', 3000, 3000);
    w.damagePlayer(p, 40, 1000); // hp 60, first increment would occur at 8500
    w.damagePlayer(p, 0, 3000); // zero damage is a no-op and does not reset the timer
    w.damagePlayer(p, 10, 5000); // hp 50 at t + 4000: restart timer at 5000 -> first increment at 12500
    assert.equal(p.hp, 50);

    w.step(STEP_SECONDS, 8500); // exactly +7500 from first hit, but only +3500 from second
    assert.equal(p.hp, 50, 'на 8500 мс (7,5 с от первого урона) хила нет — таймер сброшен');
    w.step(STEP_SECONDS, 5000 + 7499);
    assert.equal(p.hp, 50, 'на 12499 мс (+7499 от второго урона) хила нет');
    w.step(STEP_SECONDS, 5000 + 7500);
    assert.equal(p.hp, 52, 'на 12500 мс (+7500 от второго урона) приходит первая порция +2');
    w.step(STEP_SECONDS, 5000 + 8000);
    assert.equal(p.hp, 54, 'на 13000 мс (+8000 от второго урона) приходит вторая порция +2');

    // Repeat with a real bullet: bullet damage also goes through damagePlayer and resets the timer.
    const wb = makeCleanWorld(7);
    const pb = placePlayer(wb, 'bulletRegen', 3000, 3000);
    wb.damagePlayer(pb, 40, 1000);
    wb.step(STEP_SECONDS, 4000);
    const hpBeforeBullet: number = pb.hp;
    assert.equal(hpBeforeBullet, 60);
    injectBullet(wb, { x: 2900, y: 3000, dirX: 1, dirY: 0, speedPxPerSec: 1800, damage: 10, ownerId: 'other' });
    let hitAtMs = 0;
    for (let t = 5000; t <= 5600 && hitAtMs === 0; t += DT_MS) {
        wb.step(STEP_SECONDS, t);
        if (pb.hp < hpBeforeBullet) hitAtMs = t;
    }
    assert.ok(hitAtMs > 0 && hitAtMs < 8500, `пуля попала на ${hitAtMs} мс, hp=${pb.hp}`);
    assert.equal(pb.hp, 50, 'пуля нанесла ровно 10 урона');
    wb.step(STEP_SECONDS, 8500); // first regeneration time from first damage (1000 + 7500)
    assert.equal(pb.hp, 50, 'после попадания пули первый таймер 1000+7500 уже не лечит');
    wb.step(STEP_SECONDS, hitAtMs + 7499);
    assert.equal(pb.hp, 50, 'после пули до +7499 мс от попадания хила нет');
    wb.step(STEP_SECONDS, hitAtMs + 7500);
    assert.equal(pb.hp, 52, 'после пули первая порция +2 ровно на +7500 мс от попадания');
});

test('Регенерация HP: мёртвый не лечится (0 HP на +10 с и +30 с), респавн даёт 100 HP и сбрасывает таймеры', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'deadRegen', 3000, 3000);
    w.damagePlayer(p, 200, 10_000);
    assert.equal(p.isDead, true);
    assert.equal(p.hp, 0);
    const respawnAt = p.respawnAtMs;

    w.step(STEP_SECONDS, 10_000 + 10_000);
    assert.equal(p.hp, 0, 'спустя 10 с после смерти hp остаётся 0');
    w.step(STEP_SECONDS, 10_000 + 30_000);
    assert.equal(p.hp, 0, 'спустя 30 с после смерти hp остаётся 0');
    assert.equal(p.isDead, true);

    // Respawn after respawnAtMs restores 100 HP, and subsequent damage again requires the full 7.5 s wait.
    w.queueRespawn(p);
    w.step(STEP_SECONDS, Math.max(respawnAt, 10_000 + 30_000) + 100);
    assert.equal(p.isDead, false);
    assert.equal(p.hp, 100, 'после респавна HP = 100');

    const tHit = w.lastNowMs + 1000;
    w.step(STEP_SECONDS, tHit);
    w.damagePlayer(p, 30, tHit);
    assert.equal(p.hp, 70);
    w.step(STEP_SECONDS, tHit + 7499);
    assert.equal(p.hp, 70, 'после респавна и нового урона до +7499 мс хила нет');
    w.step(STEP_SECONDS, tHit + 7500);
    assert.equal(p.hp, 72, 'после респавна и нового урона первая порция +2 ровно на +7500 мс');
});

test('Регенерация HP офлайн и при реконнекте: 20 с офлайна без хила и без мгновенной догонки до 100, +2 на +7500 мс', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'offRegen', 3000, 3000);
    const t0 = 50_000;
    w.damagePlayer(p, 60, t0); // hp 40
    w.step(STEP_SECONDS, t0 + 1000);
    assert.equal(p.hp, 40);

    w.setConnected(p, false);
    for (let i = 1; i <= 19; i++) {
        const t = t0 + 1000 + i * 1000;
        w.step(STEP_SECONDS, t);
        assert.equal(p.hp, 40, `офлайн на ${t - t0} мс: hp остаётся 40`);
    }

    const reconnectBase = w.lastNowMs;
    assert.equal(reconnectBase, t0 + 20_000);
    w.setConnected(p, true);
    assert.equal(p.hp, 40, 'сразу после setConnected(true) hp ещё 40');

    w.step(STEP_SECONDS, reconnectBase);
    assert.equal(p.hp, 40, 'первый тик после реконнекта не догоняет пропущенные порции (нет мгновенного хила до 100)');
    w.step(STEP_SECONDS, reconnectBase + DT_MS);
    assert.equal(p.hp, 40, 'на следующем тике после реконнекта hp всё ещё 40');
    w.step(STEP_SECONDS, reconnectBase + 7499);
    assert.equal(p.hp, 40, 'до +7499 мс от реконнекта хила нет');
    w.step(STEP_SECONDS, reconnectBase + 7500);
    assert.equal(p.hp, 42, 'ровно на +7500 мс от реконнекта приходит одна порция +2 (HP = 42), а не догонка');
    w.step(STEP_SECONDS, reconnectBase + 8000);
    assert.equal(p.hp, 44, 'на +8000 мс от реконнекта приходит следующая порция +2 (HP = 44)');
});

test('Смерть идемпотентна: тело сразу из engine.world, повторный урон/kill без новых событий и без сброса respawnAtMs', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'die', 3000, 3000);
    w.applyInput(p, baseInput({ seq: 1, trigger: true, running: true, moveX: 1 }));
    w.drainEvents();

    const t = 5000;
    w.damagePlayer(p, 100, t);
    assert.equal(p.hp, 0);
    assert.equal(p.isDead, true);
    assert.equal(p.inWorld, false);
    assert.equal(p.respawnAtMs, t + RESPAWN_DELAY_MS);
    assert.equal(p.input.trigger, false);
    assert.equal(p.input.running, false);
    assert.equal(p.input.moveX, 0);
    assert.equal(countBodyInEngine(w, p.body), 0);
    assert.equal(
        Matter.Composite.allBodies(w.engine.world).some((b) => b.id === p.body.id),
        false
    );
    assert.equal(w.buildPlayerStates().find((s) => s.id === p.id)?.isDead, true);

    const eventsAfterFirst = w.drainEvents();
    assert.equal(eventsAfterFirst.filter((e) => e.type === 'playerDamaged').length, 1);

    // Repeated calls on an already dead player are a complete no-op.
    w.damagePlayer(p, 50, t + 100);
    w.killPlayer(p, t + 200);
    w.killPlayer(p, t + 300);
    assert.equal(w.drainEvents().length, 0, 'мёртвый игрок не эмитит повторных playerDamaged');
    assert.equal(p.hp, 0);
    assert.equal(p.respawnAtMs, t + RESPAWN_DELAY_MS, 'respawnAtMs не переносится повторными попытками');
    assert.equal(countBodyInEngine(w, p.body), 0);
});

test('Античит respawn: живому strict no-op; мёртвому до respawnAtMs no-op, ровно на respawnAtMs полное восстановление', () => {
    const w = new World({ seed: 5 }); // world with real obstacles to check position clearance
    const p = placePlayer(w, 'cheater', MAP_CENTER(), MAP_CENTER());
    w.damagePlayer(p, 20, 1000);
    p.ammoByWeapon.rifle = 2;
    const before = {
        hp: p.hp,
        x: p.body.position.x,
        y: p.body.position.y,
        ammo: { ...p.ammoByWeapon },
        teleportSeq: p.teleportSeq
    };
    w.queueRespawn(p);
    w.queueRespawn(p);
    w.step(STEP_SECONDS, 1100);
    assert.equal(p.hp, before.hp, 'живой игрок не вылечился от команд respawn');
    assert.deepEqual(p.ammoByWeapon, before.ammo, 'патроны живого игрока не изменились');
    assert.ok(Math.hypot(p.body.position.x - before.x, p.body.position.y - before.y) < 1e-6);
    assert.equal(p.teleportSeq, before.teleportSeq, 'teleportSeq живого не увеличился');

    // Kill the player and check the 2000 ms wait.
    w.damagePlayer(p, 200, 2000);
    assert.equal(p.isDead, true);
    assert.equal(p.respawnAtMs, 4000);
    const seqBeforeDeathRespawn = p.teleportSeq;

    // Repeated respawn requests before the deadline are no-ops.
    for (let i = 0; i < 5; i++) w.queueRespawn(p);
    w.step(STEP_SECONDS, 3999);
    assert.equal(p.isDead, true, 'до respawnAtMs возрождение не происходит');
    assert.equal(countBodyInEngine(w, p.body), 0);

    // At exactly respawnAtMs = 4000, respawn once even if the command was sent repeatedly.
    for (let i = 0; i < 3; i++) w.queueRespawn(p);
    w.step(STEP_SECONDS, p.respawnAtMs);
    assert.equal(p.isDead, false);
    assert.equal(p.inWorld, true);
    assert.equal(p.hp, 100);
    assert.equal(p.stamina, STAMINA_MAX);
    assert.deepEqual(p.ammoByWeapon, {
        rifle: WEAPONS.rifle.maxAmmo,
        assaultRifle: WEAPONS.assaultRifle.maxAmmo,
        shotgun: WEAPONS.shotgun.maxAmmo
    });
    assert.equal(p.reloadUntilMs, 0);
    assert.equal(p.reloadForWeapon, null);
    assert.equal(p.switchUntilMs, 0);
    assert.deepEqual(p.knockback, { x: 0, y: 0 });
    assert.equal(p.dashUntilMs, 0);
    assert.equal(p.teleportSeq, seqBeforeDeathRespawn + 1, 'teleportSeq вырос ровно на 1');
    assert.equal(countBodyInEngine(w, p.body), 1, 'в engine.world ровно одно тело игрока');
    assert.equal(w.buildPlayerStates().filter((s) => s.id === p.id).length, 1);
    assert.equal(
        isSpawnAreaFree(p.body.position.x, p.body.position.y, PLAYER_RADIUS, w.physicalColliderShapes(), WORLD_SIZE),
        true,
        'позиция возрождения не пересекается ни одним препятствием (isSpawnAreaFree)'
    );
});

function MAP_CENTER(): number {
    return WORLD_SIZE / 2;
}

test('Дисконнект (setConnected false) убирает тело из физики и снапшотов; reconnect ставит в ту же (x,y) с lastInputSeq=-1', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'off', 2634.5, 2712.3);
    const shooter = placePlayer(w, 'shooter', 3100, 2712.3);
    w.damagePlayer(p, 30, 1000); // hp 70 to verify offline and reconnect do not change hp
    const savedX = p.body.position.x;
    const savedY = p.body.position.y;
    const savedHp = p.hp;

    w.setConnected(p, false);
    assert.equal(p.connected, false);
    assert.equal(p.inWorld, false);
    assert.equal(bodyInEngine(w, p.body), false);
    assert.equal(countBodyInEngine(w, p.body), 0);
    assert.equal(
        w.buildPlayerStates().some((s) => s.id === p.id),
        false,
        'офлайн игрок отсутствует в buildPlayerStates'
    );
    assert.equal(w.buildPlayerStates().length, 1, 'онлайн стрелок остаётся в списке');

    // While offline, applyInput is ignored; 100 ticks of fire past/through the old position leave hp and (x, y) unchanged.
    w.applyInput(p, baseInput({ seq: 99, moveX: 1, trigger: true }));
    assert.equal(p.lastInputSeq, -1, 'input от офлайн игрока игнорируется');
    shooter.selectedWeapon = 'assaultRifle';
    shooter.ammoByWeapon.assaultRifle = 24;
    shooter.nextFireAtMs = 0;
    for (let i = 1; i <= 100; i++) {
        w.applyInput(shooter, baseInput({ seq: i, trigger: true, aimAngle: Math.PI })); // fires toward p's old position
        shooter.nextFireAtMs = 0;
        w.step(STEP_SECONDS, 2000 + i * DT_MS);
    }
    assert.equal(p.hp, savedHp, 'hp офлайн игрока не меняется за 100 тиков обстрела');
    assert.ok(Math.abs(p.body.position.x - savedX) < 1e-9 && Math.abs(p.body.position.y - savedY) < 1e-9);

    // Reconnect: body at the same point (<1px), hp unchanged, seq reset to -1.
    w.setConnected(p, true);
    assert.equal(p.connected, true);
    assert.equal(p.inWorld, true);
    assert.equal(countBodyInEngine(w, p.body), 1);
    assert.ok(
        Math.hypot(p.body.position.x - savedX, p.body.position.y - savedY) < 1,
        'reconnect ставит тело в ту же (x, y)'
    );
    assert.equal(p.hp, savedHp);
    assert.equal(p.lastInputSeq, -1, 'seq сброшен в -1 для нового сокета');
    assert.equal(
        w.buildPlayerStates().some((s) => s.id === p.id),
        true
    );

    w.applyInput(p, baseInput({ seq: 5, moveX: 1 }));
    assert.equal(p.lastInputSeq, 5, 'после reconnect старые seq соединения снова принимаются с новой нумерации');
});

test('lastInputSeq: пакеты с seq <= lastInputSeq игнорируются, больший seq применяется', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'seq', 3000, 3000);
    w.applyInput(p, baseInput({ seq: 5, moveX: 1, moveY: 0 }));
    assert.equal(p.input.moveX, 1);
    assert.equal(p.lastInputSeq, 5);

    w.applyInput(p, baseInput({ seq: 3, moveX: -1, moveY: 1 }));
    assert.equal(p.input.moveX, 1, 'устаревший seq 3 не перезаписал input');
    assert.equal(p.input.moveY, 0);
    assert.equal(p.lastInputSeq, 5);

    w.applyInput(p, baseInput({ seq: 5, moveX: -1 }));
    assert.equal(p.input.moveX, 1, 'повторный seq 5 тоже игнорируется');

    w.applyInput(p, baseInput({ seq: 6, moveX: -1 }));
    assert.equal(p.input.moveX, -1);
    assert.equal(p.lastInputSeq, 6);
});

test('World спавн героя: addPlayer выбирает точку вне экрана других игроков (вне worldView + габарит и запас)', () => {
    const w = makeCleanWorld(11);
    const watcher = placePlayer(w, 'watcher', 3072, 3072);
    w.applyInput(watcher, baseInput({ seq: 1, viewRadius: 2715, viewHalfWidth: 1280, viewHalfHeight: 720 }));
    const viewers = [
        {
            x: watcher.body.position.x,
            y: watcher.body.position.y,
            viewRadius: watcher.viewRadius,
            viewHalfWidth: watcher.viewHalfWidth,
            viewHalfHeight: watcher.viewHalfHeight
        }
    ];
    assert.ok(
        w.spawnSpots().some((s) => isSpawnUnseenByPlayers(viewers, s.x, s.y, PLAYER_RADIUS, w.worldSize)),
        'контроль сценария: невидимые точки спавна существуют'
    );

    const newcomer = w.addPlayer('newcomer');
    assert.ok(
        isSpawnUnseenByPlayers(viewers, newcomer.body.position.x, newcomer.body.position.y, PLAYER_RADIUS, w.worldSize),
        `новый герой (${newcomer.body.position.x}, ${newcomer.body.position.y}) не появился на экране существующего игрока`
    );
});
