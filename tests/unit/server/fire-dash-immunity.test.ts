import assert from 'node:assert/strict';
import test from 'node:test';

import type { World } from '../../../server/World.ts';
import {
    DASH_DURATION_MS,
    DASH_STAMINA_COST,
    FIRE_DAMAGE_INTERVAL_MS,
    FIRE_PLAYER_RADIUS_FACTOR,
    HEALTH_MAX,
    PLAYER_RADIUS,
    RESPAWN_DELAY_MS,
    STAMINA_MAX,
    STEP_MS,
    STEP_SECONDS,
    ZOMBIE_BOSS_FIRE_DAMAGE,
    ZOMBIE_BOSS_FIRE_RADIUS,
    ZOMBIE_BOSS_FIRE_TTL_MS
} from '../../../shared/constants.ts';
import { PROTOCOL_VERSION } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';

import { baseInput, makeCleanWorld, placePlayer } from './worldTestUtils.ts';

const EPS_MS = 1e-4;
const NOW0 = 10_000;

function makeFireWorld(): World {
    const world = makeCleanWorld(7, 42);
    assert.equal(world.boss, null, 'в тестовом мире нет босса');
    assert.equal(world.zombies.length, 0, 'в тестовом мире нет зомби');
    assert.equal(world.worldObjects.size, 0, 'в тестовом мире нет бочек и укрытий на линии рывка');
    world.puddles.clear();
    world.fires.clear();
    world.drainEvents();
    return world;
}

function addFire(world: World, id: string, x: number, y: number, radius: number, nowMs: number): void {
    world.fires.set(id, {
        id,
        x,
        y,
        radius,
        expiresAtMs: nowMs + ZOMBIE_BOSS_FIRE_TTL_MS
    });
}

function inFireZone(x: number, y: number, fx: number, fy: number, radius: number): boolean {
    return Math.hypot(x - fx, y - fy) <= radius + PLAYER_RADIUS * FIRE_PLAYER_RADIUS_FACTOR;
}

function drainHeroDamage(world: World, playerId: string): number {
    let count = 0;
    for (const e of world.drainEvents()) {
        if (e.type === 'playerDamaged' && e.id === playerId) count += 1;
    }
    return count;
}

test('рывок извне через центр огня: весь рывок без урона от огня при созревшем таймере и огонь реально пересекается', () => {
    const world = makeFireWorld();
    const startX = 3000;
    const y = 3072;
    const fireX = startX + 190;
    const radius = ZOMBIE_BOSS_FIRE_RADIUS;
    assert.ok(!inFireZone(startX, y, fireX, y, radius), 'точка старта строго вне зоны поражения огня');

    const p = placePlayer(world, 'hero', startX, y);
    p.fireDamageAtMs = -10_000;
    addFire(world, 'f-main', fireX, y, radius, NOW0);

    world.applyInput(p, baseInput({ seq: 1, moveX: 1, moveY: 0, aimAngle: 0, dash: true }));

    let dashTicks = 0;
    let ticksInsideFireDuringDash = 0;
    for (let t = 0; t < 60; t++) {
        const now = NOW0 + (t + 1) * STEP_MS;
        if (t > 0 && now + EPS_MS >= p.dashUntilMs) break;
        world.step(STEP_SECONDS, now);

        dashTicks += 1;
        assert.ok(now + EPS_MS < p.dashUntilMs, `тик ${t}: рывок активен`);
        assert.equal(p.dashFireImmuneUntilMs, p.dashUntilMs, 'таймер иммунитета совпадает с концом рывка');
        assert.ok(now + EPS_MS < p.dashFireImmuneUntilMs, 'иммунитет активен на тике рывка');
        assert.equal(p.hp, HEALTH_MAX, `тик ${t}: HP полное внутри рывка`);
        assert.equal(p.fireDamageAtMs, -10_000, `тик ${t}: fireDamageAtMs не сброшен иммунитетом`);
        assert.equal(drainHeroDamage(world, p.id), 0, `тик ${t}: нет событий playerDamaged героя`);
        if (inFireZone(p.body.position.x, p.body.position.y, fireX, y, radius)) {
            ticksInsideFireDuringDash += 1;
        }
    }

    assert.ok(dashTicks >= 12, `тиков активного рывка >= 12, фактически ${dashTicks}`);
    assert.ok(
        ticksInsideFireDuringDash >= 3,
        `герой реально побывал в зоне огня >= 3 тиков во время рывка, фактически ${ticksInsideFireDuringDash}`
    );
});

test('огонь появляется под героем в середине рывка: рывок без урона, сразу после рывка урон идёт штатно', () => {
    const world = makeFireWorld();
    const startX = 3072;
    const y = 3072;
    const radius = ZOMBIE_BOSS_FIRE_RADIUS;
    const p = placePlayer(world, 'hero', startX, y);
    p.fireDamageAtMs = -10_000;
    assert.equal(world.fires.size, 0, 'на старте рывка огней нет вообще');

    world.applyInput(p, baseInput({ seq: 1, moveX: 1, moveY: 0, aimAngle: 0, dash: true }));

    let lastDashNow = NOW0;
    let midFireX = 0;
    let midFireY = 0;
    for (let t = 0; t < 60; t++) {
        const now = NOW0 + (t + 1) * STEP_MS;
        if (t > 0 && now + EPS_MS >= p.dashUntilMs) break;
        if (t === 3) {
            midFireX = p.body.position.x;
            midFireY = p.body.position.y;
            addFire(world, 'f-mid', midFireX, midFireY, radius, now);
        }
        world.step(STEP_SECONDS, now);
        lastDashNow = now;

        assert.ok(now + EPS_MS < p.dashUntilMs);
        assert.ok(now + EPS_MS < p.dashFireImmuneUntilMs, 'появление огня в середине рывка не отменяет иммунитет');
        if (t === 3 || t === 4) {
            assert.ok(
                inFireZone(p.body.position.x, p.body.position.y, midFireX, midFireY, radius),
                `тик ${t}: герой реально находится внутри нового огня во время рывка`
            );
        }
        assert.equal(p.hp, HEALTH_MAX, `тик ${t}: нет урона от огня во время рывка`);
        assert.equal(p.fireDamageAtMs, -10_000, `тик ${t}: fireDamageAtMs не изменился`);
        assert.equal(drainHeroDamage(world, p.id), 0);
    }
    const midFire = world.fires.get('f-mid');
    assert.ok(midFire !== undefined, 'созданное в середине рывка пятно живо');
    assert.ok(midFireX > startX, 'рывок продолжил движение и ушёл дальше точки появления огня');

    // Переносим центр того же пятна под героя после рывка, чтобы исключить выход за край на следующем тике.
    midFire.x = p.body.position.x;
    midFire.y = p.body.position.y;
    assert.ok(inFireZone(p.body.position.x, p.body.position.y, midFire.x, midFire.y, midFire.radius));

    const nextNow = lastDashNow + STEP_MS;
    assert.ok(nextNow + EPS_MS >= p.dashUntilMs, 'следующий тик уже вне времени рывка');
    assert.ok(nextNow + EPS_MS >= p.dashFireImmuneUntilMs, 'иммунитет истёк вместе с рывком');
    world.step(STEP_SECONDS, nextNow);

    assert.equal(
        p.hp,
        HEALTH_MAX - ZOMBIE_BOSS_FIRE_DAMAGE,
        'на первом же тике после рывка проходит штатный тик урона'
    );
    assert.equal(p.fireDamageAtMs, nextNow, 'таймер урона обновился первым реальным ожогом');
    assert.equal(drainHeroDamage(world, p.id), 1);
});

test('рывок, начатый внутри огня, иммунитета не даёт: урон проходит внутри рывка при созревании интервала', () => {
    const world = makeFireWorld();
    const x = 3072;
    const y = 3072;
    const bigRadius = 2000;
    const p = placePlayer(world, 'hero', x, y);
    addFire(world, 'f-big', x, y, bigRadius, NOW0);
    p.fireDamageAtMs = NOW0 - FIRE_DAMAGE_INTERVAL_MS + 2 * STEP_MS;

    world.applyInput(p, baseInput({ seq: 1, moveX: 1, moveY: 0, aimAngle: 0, dash: true }));

    const damageTicks: number[] = [];
    const damageTimes: number[] = [];
    let dashTicks = 0;
    for (let t = 0; t < 60; t++) {
        const now = NOW0 + (t + 1) * STEP_MS;
        if (t > 0 && now + EPS_MS >= p.dashUntilMs) break;
        world.step(STEP_SECONDS, now);
        dashTicks += 1;

        assert.ok(p.dashUntilMs > now, `тик ${t}: рывок действительно активен`);
        assert.equal(p.dashFireImmuneUntilMs, 0, `тик ${t}: иммунитета нет при старте внутри огня`);
        assert.ok(
            inFireZone(p.body.position.x, p.body.position.y, x, y, bigRadius),
            `тик ${t}: герой всё ещё внутри зоны огня`
        );
        const hits = drainHeroDamage(world, p.id);
        if (hits > 0) {
            assert.equal(hits, 1);
            damageTicks.push(t);
            damageTimes.push(now);
        }
        assert.equal(p.hp, HEALTH_MAX - damageTicks.length * ZOMBIE_BOSS_FIRE_DAMAGE);
    }

    assert.ok(dashTicks >= 12, `рывок длился ${dashTicks} тиков`);
    assert.deepEqual(damageTicks, [1], 'урон пришёл ровно один раз на 2-м тике рывка, когда созрел интервал 400 мс');
    assert.ok(damageTimes[0] + EPS_MS < p.dashUntilMs, 'фактический тик урона произошёл во время активного рывка');
    assert.equal(p.fireDamageAtMs, damageTimes[0]);
});

test('окончание рывка внутри огня снимает иммунитет сразу: тик урона сразу, без двойного урона за интервал', () => {
    const world = makeFireWorld();
    const fireX = 4000;
    const y = 3072;
    const radius = 600;
    const startX = fireX - 640;
    assert.ok(!inFireZone(startX, y, fireX, y, radius), 'старт вне зоны поражения широкого пятна');

    const p = placePlayer(world, 'hero', startX, y);
    p.fireDamageAtMs = -10_000;
    addFire(world, 'f-wide', fireX, y, radius, NOW0);

    world.applyInput(p, baseInput({ seq: 1, moveX: 1, moveY: 0, aimAngle: 0, dash: true }));

    let lastDashNow = NOW0;
    let ticksInsideFireDuringDash = 0;
    for (let t = 0; t < 60; t++) {
        const now = NOW0 + (t + 1) * STEP_MS;
        if (t > 0 && now + EPS_MS >= p.dashUntilMs) break;
        world.step(STEP_SECONDS, now);
        lastDashNow = now;

        assert.ok(now + EPS_MS < p.dashFireImmuneUntilMs);
        assert.equal(p.hp, HEALTH_MAX, `тик ${t} рывка: урона нет`);
        assert.equal(p.fireDamageAtMs, -10_000);
        assert.equal(drainHeroDamage(world, p.id), 0);
        if (inFireZone(p.body.position.x, p.body.position.y, fireX, y, radius)) {
            ticksInsideFireDuringDash += 1;
        }
    }
    assert.ok(ticksInsideFireDuringDash >= 10, `герой был в огне большую часть рывка: ${ticksInsideFireDuringDash}`);
    assert.ok(inFireZone(p.body.position.x, p.body.position.y, fireX, y, radius), 'после рывка герой остался в огне');

    // Первый тик после окончания рывка: интервал от -10_000 давно созрел -> урон сразу без индульгенции.
    let now = lastDashNow + STEP_MS;
    assert.ok(now + EPS_MS >= p.dashFireImmuneUntilMs);
    world.step(STEP_SECONDS, now);
    assert.equal(p.hp, HEALTH_MAX - ZOMBIE_BOSS_FIRE_DAMAGE, 'ровно один тик урона на первом тике после рывка');
    assert.equal(p.fireDamageAtMs, now);
    assert.equal(drainHeroDamage(world, p.id), 1);

    // Следующие 10 тиков (~167 мс < 400 мс интервала): повторного урона нет, герой всё ещё в огне.
    for (let k = 1; k <= 10; k++) {
        now = lastDashNow + STEP_MS + k * STEP_MS;
        world.step(STEP_SECONDS, now);
        assert.ok(inFireZone(p.body.position.x, p.body.position.y, fireX, y, radius), `тик +${k}: герой ещё в огне`);
        assert.equal(
            p.hp,
            HEALTH_MAX - ZOMBIE_BOSS_FIRE_DAMAGE,
            `тик +${k}: нет второго урона раньше интервала 400 мс`
        );
        assert.equal(p.fireDamageAtMs, lastDashNow + STEP_MS);
        assert.equal(drainHeroDamage(world, p.id), 0);
    }
});

test('отклонённый рывок (мало стамины или кулдаун) иммунитета от огня не даёт', () => {
    // А. Нехватка стамины.
    const wStamina = makeFireWorld();
    const p1 = placePlayer(wStamina, 'p-stamina', 3072, 3072);
    const r1 = ZOMBIE_BOSS_FIRE_RADIUS;
    addFire(wStamina, 'f-stamina', 3072, 3072, r1, NOW0);
    p1.fireDamageAtMs = -10_000;
    p1.stamina = DASH_STAMINA_COST - 1;

    wStamina.applyInput(p1, baseInput({ seq: 1, moveX: 1, moveY: 0, dash: true }));
    for (let t = 0; t < 12; t++) {
        const now = NOW0 + (t + 1) * STEP_MS;
        wStamina.step(STEP_SECONDS, now);
        assert.equal(p1.dashUntilMs, 0, 'рывок не стартовал из-за стамины');
        assert.equal(p1.dashFireImmuneUntilMs, 0, 'иммунитет не выдан при отклонённом рывке');
        assert.ok(inFireZone(p1.body.position.x, p1.body.position.y, 3072, 3072, r1), 'герой остаётся в огне');
    }
    assert.equal(p1.hp, HEALTH_MAX - ZOMBIE_BOSS_FIRE_DAMAGE, 'огонь нанёс обычный тик урона сразу и без повторов');

    // Б. Кулдаун рывка (стамина полная).
    const wCd = makeFireWorld();
    const p2 = placePlayer(wCd, 'p-cd', 3072, 3072);
    addFire(wCd, 'f-cd', 3072, 3072, r1, NOW0);
    p2.fireDamageAtMs = -10_000;
    p2.stamina = STAMINA_MAX;
    p2.dashReadyAtMs = NOW0 + 10_000;

    wCd.applyInput(p2, baseInput({ seq: 1, moveX: 1, moveY: 0, dash: true }));
    for (let t = 0; t < 12; t++) {
        const now = NOW0 + (t + 1) * STEP_MS;
        wCd.step(STEP_SECONDS, now);
        assert.equal(p2.dashUntilMs, 0, 'рывок не стартовал в кулдауне');
        assert.equal(p2.dashFireImmuneUntilMs, 0, 'иммунитет не выдан в кулдауне рывка');
        assert.ok(inFireZone(p2.body.position.x, p2.body.position.y, 3072, 3072, r1), 'герой остаётся в огне');
    }
    assert.equal(p2.hp, HEALTH_MAX - ZOMBIE_BOSS_FIRE_DAMAGE, 'огонь нанёс обычный тик урона и в кулдауне');
});

test('иммунитет персонален: рывковый герой в центре огня цел, стоящий рядом игрок в том же огне получает урон в тот же тик', () => {
    const world = makeFireWorld();
    const fireX = 3200;
    const fireY = 3072;
    const radius = ZOMBIE_BOSS_FIRE_RADIUS;

    const p1 = placePlayer(world, 'dasher', 3000, fireY);
    const p2 = placePlayer(world, 'stander', 3150, fireY + 80);
    assert.ok(!inFireZone(p1.body.position.x, p1.body.position.y, fireX, fireY, radius), 'dasher стартует вне огня');
    assert.ok(inFireZone(p2.body.position.x, p2.body.position.y, fireX, fireY, radius), 'stander внутри огня');

    addFire(world, 'f-shared', fireX, fireY, radius, NOW0);
    p1.fireDamageAtMs = -10_000;
    // Интервал stander созревает ровно на тике t=3, когда dasher находится в самом центре пятна (x = 3200).
    const firstNow = NOW0 + STEP_MS;
    p2.fireDamageAtMs = firstNow - FIRE_DAMAGE_INTERVAL_MS + 3 * STEP_MS;

    world.applyInput(p1, baseInput({ seq: 1, moveX: 1, moveY: 0, aimAngle: 0, dash: true }));

    let p1TicksInsideFire = 0;
    let standerHitsTotal = 0;
    let bothInsideFireAtStandersHit = false;
    for (let t = 0; t < 15; t++) {
        const now = NOW0 + (t + 1) * STEP_MS;
        world.step(STEP_SECONDS, now);

        assert.ok(now + EPS_MS < p1.dashUntilMs, `тик ${t}: рывок dasher ещё идёт`);
        assert.ok(now + EPS_MS < p1.dashFireImmuneUntilMs);
        assert.equal(p1.hp, HEALTH_MAX, `тик ${t}: dasher не получил урона`);
        assert.equal(p1.fireDamageAtMs, -10_000);
        assert.equal(p2.dashFireImmuneUntilMs, 0);
        assert.equal(p2.dashUntilMs, 0);

        const p1Inside = inFireZone(p1.body.position.x, p1.body.position.y, fireX, fireY, radius);
        const p2Inside = inFireZone(p2.body.position.x, p2.body.position.y, fireX, fireY, radius);
        if (p1Inside) p1TicksInsideFire += 1;

        let h1 = 0;
        let h2 = 0;
        for (const e of world.drainEvents()) {
            if (e.type !== 'playerDamaged') continue;
            if (e.id === p1.id) h1 += 1;
            if (e.id === p2.id) h2 += 1;
        }
        assert.equal(h1, 0, `тик ${t}: событий playerDamaged у dasher нет`);
        if (h2 > 0) {
            standerHitsTotal += h2;
            if (p1Inside && p2Inside && Math.hypot(p1.body.position.x - fireX, p1.body.position.y - fireY) < 1) {
                bothInsideFireAtStandersHit = true;
            }
        }
        assert.equal(p2.hp, HEALTH_MAX - standerHitsTotal * ZOMBIE_BOSS_FIRE_DAMAGE);
    }

    assert.ok(p1TicksInsideFire >= 3, `dasher побывал в общем огне >= 3 тиков: ${p1TicksInsideFire}`);
    assert.ok(bothInsideFireAtStandersHit, 'на тике урона stander оба игрока были внутри одного и того же огня');
    assert.equal(standerHitsTotal, 1, 'стоящий игрок получил ровно один штатный тик урона');
    assert.equal(p2.hp, HEALTH_MAX - ZOMBIE_BOSS_FIRE_DAMAGE);
    assert.equal(p1.hp, HEALTH_MAX);
});

test('сброс иммунитета при смерти, респавне и офлайне; протокол self/PlayerState и валидатор не изменились', () => {
    const world = makeFireWorld();
    const p = placePlayer(world, 'p-life', 3000, 3072);
    addFire(world, 'f-life', 3190, 3072, ZOMBIE_BOSS_FIRE_RADIUS, NOW0);

    world.applyInput(p, baseInput({ seq: 1, moveX: 1, moveY: 0, dash: true }));
    let now = NOW0 + STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.ok(p.dashFireImmuneUntilMs > now, 'предусловие: иммунитет активен до смерти');

    world.killPlayer(p, now);
    assert.equal(p.isDead, true);
    assert.equal(p.dashFireImmuneUntilMs, 0, 'killPlayer сбрасывает dashFireImmuneUntilMs');
    assert.equal(p.dashUntilMs, 0);

    // Прямая проверка respawnPlayer: маркируем таймер ненулевым перед возрождением.
    p.dashFireImmuneUntilMs = now + DASH_DURATION_MS;
    world.queueRespawn(p);
    now += RESPAWN_DELAY_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(p.isDead, false, 'игрок возродился после задержки респавна');
    assert.equal(p.inWorld, true);
    assert.equal(p.dashFireImmuneUntilMs, 0, 'respawnPlayer сбрасывает dashFireImmuneUntilMs');

    // Летальный урон через damagePlayer тоже сбрасывает активный иммунитет.
    const world2 = makeFireWorld();
    const pDmg = placePlayer(world2, 'p-dmg', 3000, 3072);
    world2.applyInput(pDmg, baseInput({ seq: 1, moveX: 1, moveY: 0, dash: true }));
    world2.step(STEP_SECONDS, NOW0 + STEP_MS);
    assert.ok(pDmg.dashFireImmuneUntilMs > NOW0 + STEP_MS);
    world2.damagePlayer(pDmg, 999, NOW0 + STEP_MS);
    assert.equal(pDmg.isDead, true);
    assert.equal(pDmg.dashFireImmuneUntilMs, 0, 'смерть через damagePlayer сбрасывает dashFireImmuneUntilMs');

    // Офлайн во время активного иммунитета.
    const worldOff = makeFireWorld();
    const pOff = placePlayer(worldOff, 'p-off', 3000, 3072);
    worldOff.applyInput(pOff, baseInput({ seq: 1, moveX: 1, moveY: 0, dash: true }));
    worldOff.step(STEP_SECONDS, NOW0 + STEP_MS);
    assert.ok(pOff.dashFireImmuneUntilMs > NOW0 + STEP_MS);
    worldOff.setConnected(pOff, false);
    assert.equal(pOff.connected, false);
    assert.equal(pOff.dashFireImmuneUntilMs, 0, 'setConnected(false) сбрасывает dashFireImmuneUntilMs');
    assert.equal(pOff.dashUntilMs, 0);

    // Протокол: поле только серверное и не попадает ни в self, ни в players.
    const wProto = makeFireWorld();
    const pProto = placePlayer(wProto, 'p-proto', 3000, 3072);
    wProto.applyInput(pProto, baseInput({ seq: 1, moveX: 1, moveY: 0, dash: true }));
    const protoNow = NOW0 + STEP_MS;
    wProto.step(STEP_SECONDS, protoNow);
    assert.ok(pProto.dashFireImmuneUntilMs > protoNow, 'иммунитет активен в момент снятия self');

    const activeSelf = wProto.buildSelfState(pProto, protoNow);
    assert.ok(!('dashFireImmuneUntilMs' in activeSelf), 'ключа dashFireImmuneUntilMs нет в активном self');
    assert.ok(!JSON.stringify(activeSelf).includes('dashFireImmuneUntilMs'));
    assert.equal(Object.keys(activeSelf).filter((k) => k !== 'dash').length, 16, '16 базовых ключей self без dash');

    const idle = placePlayer(wProto, 'p-idle', 5500, 5000);
    const idleSelf = wProto.buildSelfState(idle, protoNow);
    assert.ok(!('dashFireImmuneUntilMs' in idleSelf));
    assert.equal(Object.keys(idleSelf).length, 16, 'базовый self без кулдауна по-прежнему ровно 16 ключей');

    const players = wProto.buildPlayerStates();
    assert.equal(players.length, 2);
    for (const ps of players) {
        assert.ok(!('dashFireImmuneUntilMs' in ps), 'ключа нет в PlayerState');
        assert.equal(Object.keys(ps).length, 9, 'PlayerState обычного игрока по-прежнему 9 ключей');
    }

    const parsed = parseServerMessage({
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: wProto.tick,
        serverTimeMs: protoNow,
        self: activeSelf,
        players,
        objects: [],
        removedPlayers: [],
        removedObjects: [],
        events: []
    });
    assert.ok(parsed !== null && parsed.type === 'snapshot', 'снимок проходит parseServerMessage');
    assert.ok(!('dashFireImmuneUntilMs' in parsed.self));
    assert.deepEqual(parsed.self, activeSelf, 'валидатор self не меняет ключи');

    const parsedIdle = parseServerMessage({
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: wProto.tick,
        serverTimeMs: protoNow,
        self: idleSelf,
        players,
        objects: [],
        removedPlayers: [],
        removedObjects: [],
        events: []
    });
    assert.ok(parsedIdle !== null && parsedIdle.type === 'snapshot');
    assert.equal(Object.keys(parsedIdle.self).length, 16);
});
