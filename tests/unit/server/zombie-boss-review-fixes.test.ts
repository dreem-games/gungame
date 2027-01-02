import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { isSegmentBlocked } from '../../../server/bossAi.ts';
import { RecipientDelta } from '../../../server/delta.ts';
import type { DeltaBuildInput } from '../../../server/delta.ts';
import { World } from '../../../server/World.ts';
import type { ServerBoss, ServerPlayer, WorldObject } from '../../../server/World.ts';
import { createZombieBossAiState, strideSurgeMultiplier } from '../../../server/zombieBossAi.ts';
import {
    BOSS_ID,
    BOSS_RADIUS,
    CHEAT_INFINITE_AMMO_MIN_FIRE_INTERVAL_MS,
    HEALTH_MAX,
    MAX_OBJECTS_PER_SNAPSHOT,
    MAX_VIEW_RADIUS,
    STEP_MS,
    STEP_SECONDS,
    THIN_WALL_HP,
    ZB_BULL_HIT_DAMAGE,
    ZB_BULL_HIT_RANGE,
    ZB_BULL_SPEED,
    ZB_LUNGE_DAMAGE,
    ZB_LUNGE_FRONT_DOT,
    ZB_LUNGE_HIT_RANGE,
    ZB_LUNGE_SPEED,
    ZOMBIE_BOSS_BULL_SURGE_AMP,
    ZOMBIE_BOSS_FIRE_RADIUS,
    ZOMBIE_BOSS_MAX_HP
} from '../../../shared/constants.ts';
import { parseServerMessage } from '../../../shared/validators.ts';
import { WEAPONS } from '../../../shared/weapons.ts';

import {
    baseInput,
    expectedEnemyMaxHp,
    makeCleanWorld,
    placePlayer,
    placePlayerWithViewRadius
} from './worldTestUtils.ts';

function pinBody(body: Matter.Body, x: number, y: number): void {
    Matter.Body.setPosition(body, { x, y });
    Matter.Body.setVelocity(body, { x: 0, y: 0 });
    body.force.x = 0;
    body.force.y = 0;
}

function spawnZombieBossAt(world: World, x: number, y: number, hpRatio: number): ServerBoss {
    const boss = world.boss;
    assert.ok(boss, 'мир создан с bossCount: 1');
    boss.kind = 'zombie';
    if (!boss.inWorld) {
        Matter.Composite.add(world.engine.world, boss.body);
        boss.inWorld = true;
    }
    boss.everSpawned = true;
    pinBody(boss.body, x, y);
    Matter.Body.setAngle(boss.body, 0);
    boss.knockback = { x: 0, y: 0 };
    boss.hp = expectedEnemyMaxHp(ZOMBIE_BOSS_MAX_HP, world) * hpRatio;
    boss.zbAi = createZombieBossAiState(world.lastNowMs, x, y);
    return boss;
}

test('P1-1 infiniteAmmo базовый дробовик: кулдаун 250 мс, пули и снимок далеко ниже бюджета, огонь и гранаты в снимке', () => {
    assert.equal(WEAPONS.shotgun.fireIntervalMs, 0, 'базовый spec дробовика не менялся (fireIntervalMs = 0)');
    assert.equal(WEAPONS.shotgun.maxAmmo, 1, 'базовый магазин дробовика не менялся (1)');
    assert.equal(WEAPONS.shotgun.pellets, 32);
    assert.equal(CHEAT_INFINITE_AMMO_MIN_FIRE_INTERVAL_MS, 250);

    const world = makeCleanWorld();
    const px = 1500;
    const py = 3072;
    const p = placePlayer(world, 'p1', px, py);
    p.selectedWeapon = 'shotgun';
    p.upgradedByWeapon.shotgun = false;
    p.ammoByWeapon.shotgun = WEAPONS.shotgun.maxAmmo;

    world.queueCheat(p, 'infiniteAmmo', true);
    world.applyInput(p, baseInput({ seq: 0, trigger: true, aimAngle: 0 }));

    let now = world.lastNowMs;
    let maxProjectiles = 0;
    let shotsAt60 = 0;
    let shotsAt240 = 0;
    for (let t = 1; t <= 300; t++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        maxProjectiles = Math.max(maxProjectiles, world.projectiles.size);
        assert.ok(world.projectiles.size < 900, `тик ${t}: активных пуль ${world.projectiles.size} < 900`);
        assert.equal(p.ammoByWeapon.shotgun, WEAPONS.shotgun.maxAmmo, `тик ${t}: магазин при infiniteAmmo полон`);
        assert.equal(p.reloadUntilMs, 0, `тик ${t}: перезарядка при infiniteAmmo не идёт`);
        if (t === 60) shotsAt60 = world.shotsFired;
        if (t === 240) shotsAt240 = world.shotsFired;
    }
    const volleysFirst4s = shotsAt240;
    const volleysWindow4s = world.shotsFired - shotsAt60; // 240 ticks (4 s) after 1 s ramp-up
    assert.ok(Math.abs(volleysFirst4s - 16) <= 2, `за первые 4 с ~16 залпов (факт ${volleysFirst4s})`);
    assert.ok(
        volleysWindow4s >= 12 && volleysWindow4s <= 20,
        `за 4 с после разгона ${volleysWindow4s} залпов (в [12, 20], а не 240 на частоте тика)`
    );
    assert.ok(Math.abs(volleysWindow4s - 16) <= 2, `4-с окно после разгона близко к 4000/250 = 16: ${volleysWindow4s}`);
    assert.ok(maxProjectiles < 900, `макс. активных пуль за 5 с непрерывной стрельбы ${maxProjectiles} << 2000`);

    // Fire patches and grenades near the player, but outside the pellet cone (±0.1 rad around +X) and player burn range:
    // buildObjectStates places them AFTER projectiles; previously the 2000 budget cut them off when bullets filled the snapshot.
    const fireIds: string[] = [];
    for (let k = 0; k < 3; k++) {
        const id = `review-fire-${k}`;
        fireIds.push(id);
        world.fires.set(id, {
            id,
            x: px + 120 + k * 30,
            y: py + 220,
            radius: ZOMBIE_BOSS_FIRE_RADIUS,
            expiresAtMs: now + 60_000
        });
    }
    const grenadeIds = ['review-grenade-0', 'review-grenade-1'];
    const gCoords = [
        { x: px + 120, y: py - 200 },
        { x: px + 150, y: py - 230 }
    ];
    for (let k = 0; k < grenadeIds.length; k++) {
        const id = grenadeIds[k];
        const g = gCoords[k];
        world.grenades.set(id, {
            id,
            ownerId: 'test-source',
            x: g.x,
            y: g.y,
            prevX: g.x,
            prevY: g.y,
            vx: 0,
            vy: 0,
            rotation: 0,
            decel: 0,
            bornAtMs: now - 1000,
            stopAtMs: now,
            explodeAtMs: now + 60_000,
            ignoreIds: new Set()
        });
    }

    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(p.hp, HEALTH_MAX, 'игрок не задет огнём и своими пулями');

    const delta = new RecipientDelta();
    const objectStates = world.buildObjectStates();
    const deltaInput: DeltaBuildInput = {
        self: world.buildSelfState(p, now),
        centerX: px,
        centerY: py,
        radius: MAX_VIEW_RADIUS,
        players: [],
        objects: objectStates.map((o) => ({ id: o.id, json: JSON.stringify(o), x: o.x, y: o.y })),
        events: world.drainEvents().map((e) => ({ event: e, json: JSON.stringify(e) })),
        tick: world.tick,
        serverTimeMs: now
    };
    const built = delta.buildJson(deltaInput);
    assert.ok(built !== null && built.isBaseline, 'построен baseline снимок RecipientDelta');
    delta.commitAfterSend(deltaInput);

    assert.ok(objectStates.length < MAX_OBJECTS_PER_SNAPSHOT, `buildObjectStates ${objectStates.length} < 2000`);
    const parsed = parseServerMessage(JSON.parse(built.json));
    assert.ok(parsed !== null && parsed.type === 'snapshot', 'снимок проходит parseServerMessage (objects валидны)');
    assert.ok(
        parsed.objects.length < 900 && parsed.objects.length < MAX_OBJECTS_PER_SNAPSHOT,
        `objects в сериализованном снимке: ${parsed.objects.length} < 900 < 2000`
    );
    for (const id of [...fireIds, ...grenadeIds]) {
        assert.ok(
            parsed.objects.some((o) => o.id === id) && built.json.includes(`"id":"${id}"`),
            `объект ${id} присутствует в сериализованном snapshot.objects и не вытеснен пулями`
        );
        assert.ok(delta.prevObjects.has(id), `объект ${id} закоммичен в prevObjects получателя`);
    }

    console.log(
        `[P1-1 measured] volleysFirst4s=${volleysFirst4s} volleysWindow4s=${volleysWindow4s} maxProjectiles=${maxProjectiles} snapshotObjects=${parsed.objects.length}`
    );
});

test('P1-1 откат и база без infiniteAmmo: магазин 1 патрон, fireIntervalMs = 0, авто-перезарядка 2700 мс; ПП каденс прежний', () => {
    const world = makeCleanWorld();
    const p = placePlayer(world, 'p1', 1500, 3072);
    p.selectedWeapon = 'shotgun';
    p.upgradedByWeapon.shotgun = false;
    p.ammoByWeapon.shotgun = WEAPONS.shotgun.maxAmmo;
    world.applyInput(p, baseInput({ seq: 0, trigger: true, aimAngle: 0 }));

    let now = world.lastNowMs;
    // 1) Without cheat: 1 immediate shot, magazine at 0, 2700 ms auto-reload blocks the held trigger.
    for (let t = 1; t <= 60; t++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        assert.equal(world.shotsFired, 1, `без чита тик ${t}: только 1 выстрел до конца перезарядки`);
    }
    assert.equal(p.ammoByWeapon.shotgun, 0, 'патрон в магазине израсходован');
    assert.equal(
        p.reloadUntilMs,
        STEP_MS + WEAPONS.shotgun.reloadMs,
        'перезарядка началась на тике 1 и длится spec.reloadMs'
    );
    assert.equal(p.reloadForWeapon, 'shotgun');

    // 2) Enable infiniteAmmo: reload is canceled and volleys fire at 250 ms intervals (~4 in the next 1 s).
    world.queueCheat(p, 'infiniteAmmo', true);
    const shotsBeforeCheat = world.shotsFired;
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    assert.equal(p.reloadUntilMs, 0, 'infiniteAmmo отменил релоад');
    assert.equal(p.ammoByWeapon.shotgun, WEAPONS.shotgun.maxAmmo);
    assert.equal(world.shotsFired, shotsBeforeCheat + 1, 'первый залп с читом сразу на тике включения');
    const afterFirstCheatShot = world.shotsFired;
    for (let t = 0; t < 60; t++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        assert.equal(p.reloadUntilMs, 0);
        assert.equal(p.ammoByWeapon.shotgun, WEAPONS.shotgun.maxAmmo);
    }
    const cheatVolleysPerSec = world.shotsFired - afterFirstCheatShot;
    assert.ok(
        cheatVolleysPerSec >= 3 && cheatVolleysPerSec <= 4,
        `за 1 с удержания с infiniteAmmo ~4 залпа (после первого на тике включения): ${cheatVolleysPerSec}`
    );

    // 3) Disable infiniteAmmo while holding trigger: magazine 1 → 0, nextFireAtMs = now (fireIntervalMs 0), reload 2700 ms.
    world.queueCheat(p, 'infiniteAmmo', false);
    const shotsBeforeOff = world.shotsFired;
    let fireOffNow = -1;
    for (let t = 1; t <= 30 && fireOffNow < 0; t++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        if (world.shotsFired > shotsBeforeOff) fireOffNow = now;
    }
    assert.ok(fireOffNow > 0, 'после выключения чита выстрел произошёл');
    assert.equal(p.cheats.infiniteAmmo, false);
    assert.equal(world.shotsFired, shotsBeforeOff + 1);
    assert.equal(p.nextFireAtMs, fireOffNow, 'без чита nextFireAtMs = now + spec.fireIntervalMs (0)');
    assert.equal(p.ammoByWeapon.shotgun, 0, 'без чита патрон списан из магазина');
    assert.equal(p.reloadUntilMs, fireOffNow + WEAPONS.shotgun.reloadMs, 'снова запущен обычный релоад 2700 мс');
    for (let t = 0; t < 60; t++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);
        assert.equal(world.shotsFired, shotsBeforeOff + 1, `тик ${t} после отката: стрельба заблокирована релоадом`);
    }

    // 4) Positive fireIntervalMs for other weapons is unchanged with infiniteAmmo: base SMG (100 ms) → ~20 shots/s.
    const w2 = makeCleanWorld();
    const p2 = placePlayer(w2, 'p1', 1500, 3072);
    p2.selectedWeapon = 'assaultRifle';
    p2.ammoByWeapon.assaultRifle = WEAPONS.assaultRifle.maxAmmo;
    w2.queueCheat(p2, 'infiniteAmmo', true);
    w2.applyInput(p2, baseInput({ seq: 0, trigger: true, aimAngle: 0 }));
    let now2 = 0;
    for (let t = 0; t < 120; t++) {
        now2 += STEP_MS;
        w2.step(STEP_SECONDS, now2);
    }
    assert.ok(
        w2.shotsFired >= 19 && w2.shotsFired <= 21,
        `ПП с infiniteAmmo сохраняет интервал 100 мс (~20 выстр. за 2 с): ${w2.shotsFired}`
    );
});

type CoverProbeKind = 'bull' | 'lunge';
type WallMode = 'synthetic' | 'real' | 'none';

interface CoverProbeResult {
    hpAfterBlocked: number;
    blockedDmgEvents: number;
    blockedSpecDmgEvents: number;
    hitIdsSizeAfterBlocked: number;
    maxKnockbackBlocked: number;
    maxDistBlocked: number;
    minDotBlocked: number;
    nonModeTicks: number;
    modeAfterBlocked: string;
    firesSpawned: number;
    wallIntact: boolean;
    clearHp: number;
    clearDmgEvents: number;
    clearSpecDmgEvents: number;
    clearInHitIds: boolean;
    clearKnockback: number;
}

// Real World.step ticks (Engine.update and boss post-step run normally). The boss in bullCharge/lunge mode moves
// along an intact thinWall while the player is on the other side, within hit range and cone on every tick.
function runCoverProbe(kind: CoverProbeKind, wallMode: WallMode, addBoxes = false): CoverProbeResult {
    const isBull = kind === 'bull';
    const world = new World({ seed: 7, mapSeed: 42, bossCount: 1, zombieCount: 0 });
    if (wallMode !== 'real') {
        for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    }
    world.respawning.clear();
    world.drainEvents();

    let wallObjs: WorldObject[] = [];
    let wallY = 3000;
    let wallCx = 2400;
    if (wallMode === 'real') {
        const realWalls = [...world.worldObjects.values()].filter((o) => o.type === 'thinWall');
        assert.equal(realWalls.length, 8, 'на seed 42 ровно 8 сегментов thinWall');
        wallY = realWalls[0].body.position.y;
        wallCx = realWalls.reduce((s, o) => s + o.body.position.x, 0) / realWalls.length;
        wallObjs = realWalls;
    } else if (wallMode === 'synthetic') {
        for (let k = -12; k <= 12; k++) world.spawnObject('thinWall', wallCx + k * 32, wallY, 0);
        wallObjs = [...world.worldObjects.values()].filter((o) => o.type === 'thinWall');
        assert.equal(wallObjs.length, 25);
    }

    const bossPos = { x: wallCx, y: wallY - 71 }; // 55 px from wall face (1 px clearance to body radius 54)
    const playerY = wallY + 52; // 36 px from opposite wall face (6 px clearance to player radius 30)
    const p: ServerPlayer = placePlayer(world, 'p1', wallCx + 30, playerY);
    world.applyInput(p, baseInput({ seq: 0, trigger: false }));

    const boss = spawnZombieBossAt(world, bossPos.x, bossPos.y, isBull ? 0.15 : 0.4);
    const ai = boss.zbAi;
    ai.mode = isBull ? 'bullCharge' : 'lunge';
    ai.modeUntilMs = 1e12;
    ai.lungeDirX = 1;
    ai.lungeDirY = 0;
    ai.bullDirX = 1;
    ai.bullDirY = 0;
    ai.lungeHitIds.clear();
    ai.bullHitIds.clear();

    const boxes = [];
    if (addBoxes) {
        for (let k = 0; k < 3; k++) {
            boxes.push(world.spawnObject('box', wallCx + 40 + k * 60, bossPos.y - 130, 0));
        }
    }
    const boxStart = boxes.map((b) => ({ x: b.body.position.x, y: b.body.position.y }));

    const rangeLimit = isBull ? ZB_BULL_HIT_RANGE : ZB_LUNGE_HIT_RANGE;
    const specDamage = isBull ? ZB_BULL_HIT_DAMAGE : ZB_LUNGE_DAMAGE;
    const expectedMode = isBull ? 'bullCharge' : 'lunge';

    let now = world.lastNowMs;
    let blockedDmgEvents = 0;
    let blockedSpecDmgEvents = 0;
    let maxKnockbackBlocked = 0;
    let maxDistBlocked = 0;
    let minDotBlocked = 1;
    let nonModeTicks = 0;

    for (let t = 1; t <= 120; t++) {
        pinBody(boss.body, bossPos.x, bossPos.y);
        const stepX = isBull
            ? ZB_BULL_SPEED * strideSurgeMultiplier(ai.stridePhaseCycles, ZOMBIE_BOSS_BULL_SURGE_AMP) * STEP_SECONDS
            : ZB_LUNGE_SPEED * STEP_SECONDS;
        pinBody(p.body, bossPos.x + stepX + 30, playerY);
        p.knockback = { x: 0, y: 0 };
        // Isolate direct lunge/bull hit from the fire trail: one-tick movement (~25 px) is less than fire spacing 95 px.
        ai.zbFireAccumPx = 0;
        if (isBull) ai.bullLastSpeedPxPerSec = 0;

        now += STEP_MS;
        world.step(STEP_SECONDS, now);

        if (ai.mode !== expectedMode) nonModeTicks += 1;
        const dx = p.body.position.x - boss.body.position.x;
        const dy = p.body.position.y - boss.body.position.y;
        const dist = Math.hypot(dx, dy);
        maxDistBlocked = Math.max(maxDistBlocked, dist);
        minDotBlocked = Math.min(minDotBlocked, dx / dist);
        maxKnockbackBlocked = Math.max(maxKnockbackBlocked, Math.hypot(p.knockback.x, p.knockback.y));
        assert.ok(dist <= rangeLimit, `тик ${t}: дистанция ${dist.toFixed(2)} в пределах хита ${rangeLimit}`);
        for (const e of world.drainEvents()) {
            if (e.type === 'playerDamaged' && e.id === p.id) {
                blockedDmgEvents += 1;
                if (e.damage === specDamage) blockedSpecDmgEvents += 1;
            }
        }
    }

    if (addBoxes) {
        for (let i = 0; i < boxes.length; i++) {
            const moved = Math.hypot(
                boxes[i].body.position.x - boxStart[i].x,
                boxes[i].body.position.y - boxStart[i].y
            );
            assert.ok(moved > 1, `ящик box ${i} разброшен в стадии >= 2 (сдвиг ${moved.toFixed(1)} px)`);
        }
    }

    const hpAfterBlocked = p.hp;
    const hitIdsSizeAfterBlocked = (isBull ? ai.bullHitIds : ai.lungeHitIds).size;
    const modeAfterBlocked = ai.mode;
    const wallIntact =
        wallMode === 'none' ||
        wallObjs.every((o) => o.inWorld && o.health === THIN_WALL_HP && world.worldObjects.has(o.id));

    // Same continuous bullCharge/lunge (mode NOT restarted): move the player into clear LOS on the boss's side.
    pinBody(boss.body, bossPos.x, bossPos.y);
    const clearStepX = isBull
        ? ZB_BULL_SPEED * strideSurgeMultiplier(ai.stridePhaseCycles, ZOMBIE_BOSS_BULL_SURGE_AMP) * STEP_SECONDS
        : ZB_LUNGE_SPEED * STEP_SECONDS;
    pinBody(p.body, bossPos.x + clearStepX + 90, bossPos.y);
    p.knockback = { x: 0, y: 0 };
    ai.zbFireAccumPx = 0;
    if (isBull) ai.bullLastSpeedPxPerSec = 0;
    now += STEP_MS;
    world.step(STEP_SECONDS, now);
    let clearDmgEvents = 0;
    let clearSpecDmgEvents = 0;
    for (const e of world.drainEvents()) {
        if (e.type === 'playerDamaged' && e.id === p.id) {
            clearDmgEvents += 1;
            if (e.damage === specDamage) clearSpecDmgEvents += 1;
        }
    }

    return {
        hpAfterBlocked,
        blockedDmgEvents,
        blockedSpecDmgEvents,
        hitIdsSizeAfterBlocked,
        maxKnockbackBlocked,
        maxDistBlocked,
        minDotBlocked,
        nonModeTicks,
        modeAfterBlocked,
        firesSpawned: world.fires.size,
        wallIntact,
        clearHp: p.hp,
        clearDmgEvents,
        clearSpecDmgEvents,
        clearInHitIds: (isBull ? ai.bullHitIds : ai.lungeHitIds).has(p.id),
        clearKnockback: Math.hypot(p.knockback.x, p.knockback.y)
    };
}

for (const kind of ['bull', 'lunge'] as const) {
    const label = kind === 'bull' ? 'Бык (bullCharge)' : 'Выпад (lunge)';
    const expectedDmg = kind === 'bull' ? ZB_BULL_HIT_DAMAGE : ZB_LUNGE_DAMAGE;

    test(`${label}: сквозь целую thinWall (синтетика и реальная карта seed 42) урон/отброс/hitIds не проходят, в открытом простреле бьют`, () => {
        for (const wallMode of ['synthetic', 'real'] as const) {
            const r = runCoverProbe(kind, wallMode);
            assert.equal(
                r.nonModeTicks,
                0,
                `${wallMode}: босс пробыл в ${kind === 'bull' ? 'bullCharge' : 'lunge'} все 120 тиков`
            );
            assert.equal(r.modeAfterBlocked, kind === 'bull' ? 'bullCharge' : 'lunge');
            assert.ok(r.maxDistBlocked <= (kind === 'bull' ? ZB_BULL_HIT_RANGE : ZB_LUNGE_HIT_RANGE));
            assert.ok(
                r.minDotBlocked > ZB_LUNGE_FRONT_DOT,
                `${wallMode}: относительное направление в конусе лобового удара (${r.minDotBlocked.toFixed(3)})`
            );
            assert.equal(r.firesSpawned, 0, `${wallMode}: следов огня в этой изолированной проверке нет`);
            assert.equal(r.hpAfterBlocked, HEALTH_MAX, `${wallMode}: 120 тиков за стеной — HP игрока неизменен (100)`);
            assert.equal(r.blockedDmgEvents, 0, `${wallMode}: 0 событий playerDamaged сквозь стену`);
            assert.equal(r.blockedSpecDmgEvents, 0, `${wallMode}: 0 урона ${expectedDmg} сквозь стену`);
            assert.equal(r.maxKnockbackBlocked, 0, `${wallMode}: отброса игрока от босса сквозь стену нет`);
            assert.equal(
                r.hitIdsSizeAfterBlocked,
                0,
                `${wallMode}: игрок НЕ добавлен в hitIds, пока стена блокирует LOS`
            );
            assert.equal(r.wallIntact, true, `${wallMode}: стена thinWall цела и не получила урона от босса`);

            // The same continuous charge/lunge hits exactly once after LOS clears (hitIds was not contaminated).
            assert.equal(
                r.clearSpecDmgEvents,
                1,
                `${wallMode}: после выхода на чистый LOS ровно 1 урон ${expectedDmg}`
            );
            assert.equal(r.clearDmgEvents, 1, `${wallMode}: ровно одно событие урона на чистом простреле`);
            assert.equal(r.clearHp, HEALTH_MAX - expectedDmg, `${wallMode}: HP уменьшился ровно на урон удара`);
            assert.equal(r.clearInHitIds, true, `${wallMode}: после реального попадания id добавлен в hitIds`);
            assert.ok(
                r.clearKnockback > 0,
                `${wallMode}: на чистом простреле отброс применён (${r.clearKnockback.toFixed(1)})`
            );
        }

        // Open ground without a wall: hit and knockback work, with no repeat damage during the mode (hitIds deduplication).
        const open = runCoverProbe(kind, 'none');
        assert.equal(open.nonModeTicks, 0);
        assert.equal(open.hpAfterBlocked, HEALTH_MAX - expectedDmg, `открытый грунт: ровно один урон ${expectedDmg}`);
        assert.equal(
            open.blockedSpecDmgEvents,
            1,
            `открытый грунт: ровно 1 событие урона ${expectedDmg} за 120 тиков перекрытия`
        );
        assert.equal(open.blockedDmgEvents, 1, 'открытый грунт: других источников урона нет');
        assert.equal(open.hitIdsSizeAfterBlocked, 1, 'открытый грунт: игрок в hitIds ровно один раз');
        assert.ok(open.maxKnockbackBlocked > 0, 'открытый грунт: отброс работает');

        // Box scattering in stages >= 2 remains, and boxes do not block strikes (excluded from melee LOS obstacles).
        const withBoxes = runCoverProbe(kind, 'none', true);
        assert.equal(withBoxes.blockedSpecDmgEvents, 1, `box не блокирует ${kind}: урон нанесён как в открытом поле`);
        assert.equal(withBoxes.hpAfterBlocked, HEALTH_MAX - expectedDmg);
    });
}

test('P1-3 регрессия на реальной карте seed 42: стадия 1 за тонкой стеной на dist <= ZB_CHASE_STOP_DIST обходит стену и бьёт в melee', () => {
    const world = new World({ seed: 7, mapSeed: 42, bossCount: 1, zombieCount: 0 });
    const walls = [...world.worldObjects.values()]
        .filter((o) => o.type === 'thinWall')
        .toSorted((a, b) => a.body.position.x - b.body.position.x);
    assert.equal(walls.length, 8, 'на дефолтной карте seed 42 одна полоса из 8 сегментов thinWall');
    const wallAngle = walls[0].body.angle;
    assert.ok(Math.abs(wallAngle) < 1e-9, 'стена seed 42 горизонтальная (angle = 0)');

    const minX = walls[0].body.position.x - 16;
    const maxX = walls[walls.length - 1].body.position.x + 16;
    const wallCy = walls.reduce((s, o) => s + o.body.position.y, 0) / walls.length;
    const minY = wallCy - 16;
    const maxY = wallCy + 16;
    const wallCx = (minX + maxX) / 2;

    // Exact reviewer layout: boss 71 px above wall center, player 48 px below wall center (dist = 119 < 122).
    const bossStartX = wallCx;
    const bossStartY = wallCy - 71;
    const playerX = wallCx;
    const playerY = wallCy + 48;

    const p = placePlayerWithViewRadius(world, 'p1', playerX, playerY);
    world.applyInput(p, baseInput({ seq: 1, moveX: 0, moveY: 0, running: false, trigger: false, dash: false }));
    const boss = spawnZombieBossAt(world, bossStartX, bossStartY, 1); // full HP → stage 1
    Matter.Body.setAngle(boss.body, Math.PI / 2); // faces down toward the player through the wall

    let now = world.lastNowMs;
    let firstDamageTick = -1;
    let damageEvents = 0;
    let meleeWindups = 0;
    let minWallRectDist = Infinity;
    let maxDistFromStart = 0;
    let pathPx = 0;
    let prevX = bossStartX;
    let prevY = bossStartY;
    let losClearAtFirstDamage = false;

    for (let t = 1; t <= 900; t++) {
        now += STEP_MS;
        world.step(STEP_SECONDS, now);

        const bx = boss.body.position.x;
        const by = boss.body.position.y;
        const stepD = Math.hypot(bx - prevX, by - prevY);
        assert.ok(
            stepD < BOSS_RADIUS,
            `тик ${t}: корпус босса не телепортируется сквозь стену (шаг ${stepD.toFixed(2)} px)`
        );
        pathPx += stepD;
        prevX = bx;
        prevY = by;
        maxDistFromStart = Math.max(maxDistFromStart, Math.hypot(bx - bossStartX, by - bossStartY));

        // Boss-center distance to wall rectangle >= BOSS_RADIUS - 1 every tick rules out passing through the wall.
        const dx = Math.max(minX - bx, 0, bx - maxX);
        const dy = Math.max(minY - by, 0, by - maxY);
        const dRect = Math.hypot(dx, dy);
        minWallRectDist = Math.min(minWallRectDist, dRect);
        assert.ok(
            dRect >= BOSS_RADIUS - 1,
            `тик ${t}: центр босса вне стены с зазором ${dRect.toFixed(2)} >= ${BOSS_RADIUS - 1}`
        );

        for (const e of world.drainEvents()) {
            if (e.type === 'zombieAttack' && e.id === BOSS_ID) meleeWindups += 1;
            if (e.type === 'playerDamaged' && e.id === p.id) {
                damageEvents += 1;
                if (firstDamageTick < 0) {
                    firstDamageTick = t;
                    losClearAtFirstDamage = !isSegmentBlocked(
                        bx,
                        by,
                        p.body.position.x,
                        p.body.position.y,
                        world.physicalColliderShapes(),
                        2
                    );
                }
            }
        }
    }

    const finalDistFromStart = Math.hypot(boss.body.position.x - bossStartX, boss.body.position.y - bossStartY);
    assert.ok(
        walls.every((o) => o.inWorld && o.health === THIN_WALL_HP && world.worldObjects.has(o.id)),
        'все 8 сегментов thinWall целы и не повреждены'
    );
    assert.ok(
        maxDistFromStart > 200,
        `босс существенно сдвинулся от старта в обход стены (max ${maxDistFromStart.toFixed(1)} > 200 px)`
    );
    // The boss went around the wall, caught and killed the stationary target in ~356 ticks, then stood over the corpse (dead targets are ignored),
    // so the final point at tick 900 is the death location (~158 px from start), not a continuing chase beyond 200 px.
    assert.ok(
        finalDistFromStart > 100,
        `финальная позиция босса убита/догнана цели отличается от стартовой точки у стены (${finalDistFromStart.toFixed(1)} > 100 px)`
    );
    assert.ok(
        firstDamageTick > 0 && firstDamageTick <= 900,
        `первый урон получен в пределах 900 тиков: тик ${firstDamageTick}`
    );
    assert.ok(damageEvents >= 1, `получены события playerDamaged по игроку: ${damageEvents}`);
    assert.ok(meleeWindups >= 1, `босс перешёл к melee-атаке (zombieAttack): ${meleeWindups}`);
    assert.ok(p.hp < HEALTH_MAX, `HP игрока снизилось ниже 100: ${p.hp}`);
    assert.equal(losClearAtFirstDamage, true, 'первый урон нанесён при чистом простреле melee (после обхода стены)');

    console.log(
        `[P1-3 measured] firstDamageTick=${firstDamageTick} damageEvents=${damageEvents} meleeWindups=${meleeWindups} minWallRectDist=${minWallRectDist.toFixed(2)} pathPx=${pathPx.toFixed(1)} maxDistFromStart=${maxDistFromStart.toFixed(1)} finalDistFromStart=${finalDistFromStart.toFixed(1)}`
    );
});
