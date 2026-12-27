import assert from 'node:assert/strict';
import test from 'node:test';

import Matter from 'matter-js';

import { World } from '../../../server/World.ts';
import type { ServerPlayer } from '../../../server/World.ts';
import {
    BARREL_LOCAL_X,
    BARREL_LOCAL_Y,
    BOSS_MAX_HP,
    RESPAWN_DELAY_MS,
    STEP_MS,
    STEP_SECONDS,
    SWITCH_DELAY_MS,
    THIN_WALL_HP
} from '../../../shared/constants.ts';
import { PROTOCOL_VERSION } from '../../../shared/protocol.ts';
import type { SnapshotMessage } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';
import { UPGRADED_WEAPONS, WEAPONS } from '../../../shared/weapons.ts';

import { baseInput, makeCleanWorld, placePlayer } from './worldTestUtils.ts';

function shootInput(world: World, p: ServerPlayer, trigger: boolean, seqRef: { seq: number }): void {
    seqRef.seq += 1;
    world.applyInput(p, baseInput({ seq: seqRef.seq, trigger, aimAngle: p.input.aimAngle, moveX: 0, moveY: 0 }));
}

function stepOnce(world: World, nowMs: number): void {
    world.step(STEP_SECONDS, nowMs);
}

function countShotEvents(world: World): number {
    return world.drainEvents().filter((ev) => ev.type === 'playerShot').length;
}

function makeSnapshotMsg(world: World, selfPlayer: ServerPlayer, nowMs: number): SnapshotMessage {
    return {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: world.tick,
        serverTimeMs: nowMs,
        self: world.buildSelfState(selfPlayer, nowMs),
        players: world.buildPlayerStates(),
        objects: world.buildObjectStates(),
        removedPlayers: [],
        removedObjects: [],
        events: []
    };
}

function makeBossCleanWorld(): World {
    const world = new World({ seed: 11, mapSeed: 42, bossCount: 1 });
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
    world.drainEvents();
    return world;
}

function placeBossAt(world: World, x: number, y: number): { hpBefore: () => number } {
    const boss = world.boss;
    assert.ok(boss, 'мир создан с bossCount=1');
    if (!boss.inWorld) {
        Matter.Composite.add(world.engine.world, boss.body);
        boss.inWorld = true;
        boss.everSpawned = true;
    }
    Matter.Body.setPosition(boss.body, { x, y });
    Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });
    boss.body.force.x = 0;
    boss.body.force.y = 0;
    boss.knockback = { x: 0, y: 0 };
    boss.hp = BOSS_MAX_HP;
    return { hpBefore: () => boss.hp };
}

test('Винтовка+: магазин 8, ручная перезарядка 6→8, урон 120 (игрок и босс), скорость 4500, флаги сети, piercing только по дереву', () => {
    const w = makeCleanWorld(21);
    const p = placePlayer(w, 'shooter', 3000, 3000);
    p.upgradedByWeapon.rifle = true;
    p.selectedWeapon = 'rifle';
    p.ammoByWeapon.rifle = UPGRADED_WEAPONS.rifle.maxAmmo;

    assert.deepEqual(w.buildSelfState(p, 0).upgradedWeaponIds, ['rifle']);

    // Ручная перезарядка при частичном улучшенном магазине 6/8 запускается (6 < 8, а не базовый лимит 5) и заряжает до 8.
    p.ammoByWeapon.rifle = 6;
    w.queueReload(p);
    stepOnce(w, STEP_MS);
    assert.ok(p.reloadUntilMs > STEP_MS, 'ручной reload при 6/8 запустился');
    assert.equal(p.reloadForWeapon, 'rifle');
    stepOnce(w, STEP_MS + 2700 - 1);
    assert.equal(p.ammoByWeapon.rifle, 6, 'до окончания reload магазин не пополнен');
    stepOnce(w, STEP_MS + 2700);
    assert.equal(p.ammoByWeapon.rifle, 8, 'после reload магазин винтовки+ равен 8');

    // Боевой выстрел в открытом месте: параметры пули, события и self проходят parseServerMessage.
    const open = makeCleanWorld(21);
    const sp = placePlayer(open, 'shooter', 3000, 3000 - BARREL_LOCAL_Y);
    sp.upgradedByWeapon.rifle = true;
    sp.ammoByWeapon.rifle = 8;
    const seqRef = { seq: 0 };
    shootInput(open, sp, true, seqRef);
    stepOnce(open, STEP_MS);
    const shotEvents = open.drainEvents().filter((ev) => ev.type === 'playerShot');
    assert.equal(shotEvents.length, 1);
    assert.equal(
        shotEvents[0].type === 'playerShot' && shotEvents[0].upgraded,
        true,
        'playerShot несёт upgraded: true'
    );
    assert.equal(sp.ammoByWeapon.rifle, 7);

    const bullets = [...open.projectiles.values()];
    assert.equal(bullets.length, 1);
    assert.equal(bullets[0].damage, 120);
    assert.equal(bullets[0].speedPxPerSec, 4500);
    assert.equal(bullets[0].piercing, true);
    assert.equal(bullets[0].upgraded, true);
    const bState = open.buildObjectStates().find((o) => o.id === bullets[0].id);
    assert.ok(bState);
    assert.equal(bState.upgraded, true);
    assert.equal(bState.weaponId, 'rifle');

    const snap = makeSnapshotMsg(open, sp, STEP_MS);
    const parsed = parseServerMessage(JSON.parse(JSON.stringify(snap)));
    assert.ok(parsed !== null, 'снапшот с улучшенным магазином 7/8 и пулей upgraded проходит parseServerMessage');
    assert.ok(parsed.type === 'snapshot');
    assert.deepEqual(parsed.self.upgradedWeaponIds, ['rifle']);
    const parsedBullet = parsed.objects.find((o) => o.id === bullets[0].id);
    assert.equal(parsedBullet?.upgraded, true);
    assert.equal(parsedBullet?.weaponId, 'rifle');

    // Урон ровно 120: одиночное попадание убивает игрока 100 HP и снимает ровно 120 HP у босса.
    const target = placePlayer(open, 'target', 3000 + 600, 3000);
    let now = STEP_MS;
    for (let i = 0; i < 20 && !target.isDead; i++) {
        now += STEP_MS;
        stepOnce(open, now);
    }
    assert.equal(target.isDead, true, 'винтовка+ (120 урона) убивает 100 HP игрока одним попаданием');
    assert.ok(open.drainEvents().some((ev) => ev.type === 'playerDamaged' && ev.id === target.id && ev.damage === 120));

    const bw = makeBossCleanWorld();
    const bp = placePlayer(bw, 'shooter', 3000, 3000 - BARREL_LOCAL_Y);
    bp.upgradedByWeapon.rifle = true;
    bp.ammoByWeapon.rifle = 8;
    const bx = 3000 + 700;
    placeBossAt(bw, bx, 3000);
    shootInput(bw, bp, true, { seq: 0 });
    let bNow = 0;
    const bossRef = bw.boss;
    assert.ok(bossRef);
    for (let i = 0; i < 20 && bossRef.hp === BOSS_MAX_HP; i++) {
        Matter.Body.setPosition(bossRef.body, { x: bx, y: 3000 });
        bossRef.knockback = { x: 0, y: 0 };
        bp.hp = 100;
        bNow += STEP_MS;
        stepOnce(bw, bNow);
    }
    assert.equal(bossRef.hp, BOSS_MAX_HP - 120, 'по боссу ровно -120 HP от пули винтовки+');

    // Пробитие: сквозь thinWall проходит и поражает цель за ней, а о bunker останавливается.
    const tw = makeCleanWorld(31);
    const wall = tw.spawnObject('thinWall', 3200, 3000, 0, 0);
    const behindTarget = placePlayer(tw, 'behind', 3600, 3000);
    const rShooter = placePlayer(tw, 'shooter', 2650, 3000 - BARREL_LOCAL_Y);
    rShooter.upgradedByWeapon.rifle = true;
    rShooter.ammoByWeapon.rifle = 8;
    shootInput(tw, rShooter, true, { seq: 0 });
    let twNow = 0;
    for (let i = 0; i < 40; i++) {
        twNow += STEP_MS;
        stepOnce(tw, twNow);
    }
    assert.equal(tw.worldObjects.has(wall.id), false, 'thinWall разрушена пулей винтовки+');
    assert.equal(behindTarget.isDead, true, 'пуля винтовки+ пробила thinWall и поразила цель за ней');

    const bk = makeCleanWorld(32);
    const bunker = bk.spawnObject('bunker', 3300, 3000, 0);
    const woodBehind = bk.spawnObject('thinWall', 3500, 3000, 0, 0);
    const safeTarget = placePlayer(bk, 'safe', 3750, 3000);
    const bShooter = placePlayer(bk, 'shooter', 2650, 3000 - BARREL_LOCAL_Y);
    bShooter.upgradedByWeapon.rifle = true;
    bShooter.ammoByWeapon.rifle = 8;
    shootInput(bk, bShooter, true, { seq: 0 });
    let bkNow = 0;
    for (let i = 0; i < 60; i++) {
        bkNow += STEP_MS;
        stepOnce(bk, bkNow);
    }
    assert.equal(safeTarget.hp, 100, 'bunker остановил пулю винтовки+');
    assert.equal(safeTarget.isDead, false);
    assert.equal(bk.worldObjects.get(woodBehind.id)?.health, THIN_WALL_HP, 'thinWall за бункером не повреждена');
    assert.ok(bk.worldObjects.has(bunker.id) && bunker.health === Number.POSITIVE_INFINITY);
});

test('Базовая винтовка без флага стреляет прежним JSON без upgraded, уроном 55, магазином 5 и скоростью 3600', () => {
    const w = makeCleanWorld(41);
    const p = placePlayer(w, 'p', 3000, 3000 - BARREL_LOCAL_Y);
    assert.deepEqual(p.upgradedByWeapon, { rifle: false, assaultRifle: false, shotgun: false });
    shootInput(w, p, true, { seq: 0 });
    stepOnce(w, STEP_MS);
    const events = w.drainEvents();
    assert.equal(events.length, 1);
    assert.deepEqual(events[0], {
        type: 'playerShot',
        playerId: 'p',
        weaponId: 'rifle',
        x: 3000 + BARREL_LOCAL_X,
        y: 3000,
        angle: 0
    });
    assert.equal('upgraded' in events[0], false);
    const bullet = [...w.projectiles.values()][0];
    assert.equal(bullet.damage, 55);
    assert.equal(bullet.speedPxPerSec, 3600);
    assert.equal('upgraded' in bullet, false, 'у базовой пули нет собственного поля upgraded');
    const bObj = w.buildObjectStates().find((o) => o.id === bullet.id);
    assert.ok(bObj);
    assert.equal('upgraded' in bObj, false);
    assert.equal('weaponId' in bObj, false);
    assert.equal(p.ammoByWeapon.rifle, 4);

    const target = placePlayer(w, 't', 3000 + 600, 3000);
    let now = STEP_MS;
    for (let i = 0; i < 20 && target.hp === 100; i++) {
        now += STEP_MS;
        stepOnce(w, now);
    }
    assert.equal(target.hp, 100 - 55, 'базовая винтовка наносит прежний урон 55');

    // Полный цикл базовой перезарядки возвращает ровно 5 патронов, self без upgradedWeaponIds.
    shootInput(w, p, false, { seq: 1 });
    w.queueReload(p);
    stepOnce(w, now + STEP_MS);
    stepOnce(w, now + STEP_MS + 2700);
    assert.equal(p.ammoByWeapon.rifle, 5);
    const self = w.buildSelfState(p, now + STEP_MS + 2700);
    assert.equal('upgradedWeaponIds' in self, false);
    assert.equal(Object.keys(self).length, 16);
});

function measureArShots(upgraded: boolean, ticks: number): { times: number[]; speed: number; ammoAfter: number } {
    const w = makeCleanWorld(51);
    const p = placePlayer(w, 'p', 3000, 3000);
    p.selectedWeapon = 'assaultRifle';
    p.upgradedByWeapon.assaultRifle = upgraded;
    p.ammoByWeapon.assaultRifle = upgraded ? 42 : WEAPONS.assaultRifle.maxAmmo;
    w.applyInput(p, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
    const times: number[] = [];
    let lastShots = w.shotsFired;
    let speed = 0;
    for (let t = 1; t <= ticks; t++) {
        const now = t * STEP_MS;
        w.applyInput(p, baseInput({ seq: t + 1, trigger: true, aimAngle: 0 }));
        w.step(STEP_SECONDS, now);
        if (w.shotsFired !== lastShots) {
            times.push(now);
            lastShots = w.shotsFired;
            if (t === 1) speed = [...w.projectiles.values()][0].speedPxPerSec;
        }
    }
    return { times, speed, ammoAfter: p.ammoByWeapon.assaultRifle };
}

test('ПП+ (assaultRifle): магазин 42, скорость 2250, урон 12 по боссу, темп 12 выстр./с (5 тиков) против базовых 10 (6 тиков)', () => {
    const measureShots = measureArShots;
    const up = measureShots(true, 120); // ровно 2 с виртуального времени
    assert.equal(up.times.length, 24, 'ПП+ за 2 с делает 24 выстрела (12 выстр./с), патронов 42 хватает');
    assert.equal(up.speed, 2250);
    assert.equal(up.ammoAfter, 42 - 24);
    for (let i = 1; i < up.times.length; i++) {
        const dt = up.times[i] - up.times[i - 1];
        assert.ok(Math.abs(dt - 5 * STEP_MS) < 1e-6, `интервал ПП+ = 5 тиков (${dt} мс вместо ${5 * STEP_MS})`);
    }

    const base = measureShots(false, 120);
    assert.equal(base.times.length, 20, 'базовый ПП за 2 с делает 20 выстрелов (10 выстр./с)');
    assert.equal(base.speed, 1800);
    for (let i = 1; i < base.times.length; i++) {
        assert.ok(
            Math.abs(base.times[i] - base.times[i - 1] - 6 * STEP_MS) < 1e-6,
            'интервал базового ПП = 6 тиков (100 мс)'
        );
    }

    // Перезарядка до 42 и точный урон 12 по боссу.
    const w = makeCleanWorld(52);
    const p = placePlayer(w, 'p', 3000, 3000 - BARREL_LOCAL_Y);
    p.selectedWeapon = 'assaultRifle';
    p.upgradedByWeapon.assaultRifle = true;
    p.ammoByWeapon.assaultRifle = 30;
    w.queueReload(p);
    stepOnce(w, STEP_MS);
    assert.ok(p.reloadUntilMs > 0);
    stepOnce(w, STEP_MS + 2700);
    assert.equal(p.ammoByWeapon.assaultRifle, 42, 'перезарядка ПП+ заряжает 42 патронов');

    const bw = makeBossCleanWorld();
    const bp = placePlayer(bw, 'shooter', 3000, 3000 - BARREL_LOCAL_Y);
    bp.selectedWeapon = 'assaultRifle';
    bp.upgradedByWeapon.assaultRifle = true;
    bp.ammoByWeapon.assaultRifle = 36;
    const bx = 3000 + 450;
    placeBossAt(bw, bx, 3000);
    const boss = bw.boss;
    assert.ok(boss);
    shootInput(bw, bp, true, { seq: 0 });
    stepOnce(bw, STEP_MS);
    shootInput(bw, bp, false, { seq: 0 });
    assert.equal([...bw.projectiles.values()].length, 1);
    assert.equal([...bw.projectiles.values()][0].damage, 12);
    let now = STEP_MS;
    for (let i = 0; i < 30 && boss.hp === BOSS_MAX_HP; i++) {
        Matter.Body.setPosition(boss.body, { x: bx, y: 3000 });
        boss.knockback = { x: 0, y: 0 };
        bp.hp = 100;
        now += STEP_MS;
        stepOnce(bw, now);
    }
    assert.equal(boss.hp, BOSS_MAX_HP - 12, 'одна пуля ПП+ снимает боссу ровно 12 HP');
});

test('Дробовик+: 16 дробин по 5 урона, скорости 900–1350, 1 патрон 12→11, upgraded в пулях/событии; база не изменилась', () => {
    const w = makeCleanWorld(61);
    const p = placePlayer(w, 'p', 3000, 3000);
    p.selectedWeapon = 'shotgun';
    p.upgradedByWeapon.shotgun = true;
    p.ammoByWeapon.shotgun = 1;
    // Сначала проверим, что ручная перезарядка базового остатка 1 добирает до улучшенного магазина 12.
    w.queueReload(p);
    stepOnce(w, STEP_MS);
    stepOnce(w, STEP_MS + 2700);
    assert.equal(p.ammoByWeapon.shotgun, 12, 'после перезарядки дробовик+ имеет 12 патронов');

    const seqRef = { seq: 0 };
    shootInput(w, p, true, seqRef);
    stepOnce(w, STEP_MS + 2700 + STEP_MS);
    shootInput(w, p, false, seqRef);

    assert.equal(w.projectiles.size, 16, 'один выстрел дробовика+ создаёт ровно 16 дробин');
    for (const b of w.projectiles.values()) {
        assert.equal(b.damage, 5, 'урон дробины прежний 5 (не 6)');
        assert.equal(b.weaponId, 'shotgun');
        assert.ok(
            b.speedPxPerSec >= 900 - 1e-6 && b.speedPxPerSec <= 1350 + 1e-6,
            `скорость дроби ${b.speedPxPerSec} в 900..1350`
        );
        assert.equal(b.upgraded, true);
        assert.equal(b.piercing, false);
    }
    assert.equal(p.ammoByWeapon.shotgun, 11, 'выстрел списал ровно 1 патрон из 12');
    const shots = w.drainEvents().filter((e) => e.type === 'playerShot');
    assert.equal(shots.length, 1);
    assert.ok(shots[0].type === 'playerShot' && shots[0].upgraded === true);
    const objs = w.buildObjectStates().filter((o) => o.type === 'projectile');
    assert.equal(objs.length, 16);
    for (const o of objs) {
        assert.equal(o.upgraded, true);
        assert.equal(o.weaponId, 'shotgun');
    }

    // Базовый дробовик: 32 дроби, магазин 1, повторный выстрел после автоперезарядки при зажатом триггере.
    const bw = makeCleanWorld(62);
    const bp = placePlayer(bw, 'p', 3000, 3000);
    bp.selectedWeapon = 'shotgun';
    assert.equal(bp.ammoByWeapon.shotgun, 1);
    bw.applyInput(bp, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
    stepOnce(bw, STEP_MS);
    assert.equal(bw.projectiles.size, 32, 'базовый дробовик выпускает 32 дроби');
    assert.equal(bp.ammoByWeapon.shotgun, 0);
    assert.ok(bp.reloadUntilMs > 0, 'при пустом магазине 1 началась авто-перезарядка');
    for (let t = 2; t <= 170; t++) {
        bw.applyInput(bp, baseInput({ seq: t + 1, trigger: true, aimAngle: 0 }));
        stepOnce(bw, t * STEP_MS);
    }
    assert.equal(bw.shotsFired, 2, 'базовый дробовик при удержании кнопки снова выстреливает после перезарядки');
    for (const b of bw.projectiles.values()) {
        assert.equal('upgraded' in b, false);
    }
});

test('Полуавтомат дробовика+: удержание ≥8 с (в т.ч. через авто-reload с 1 патрона) даёт ровно 1 выстрел', () => {
    for (const startAmmo of [12, 1]) {
        const w = makeCleanWorld(71);
        const p = placePlayer(w, 'p', 3000, 3000);
        p.selectedWeapon = 'shotgun';
        p.upgradedByWeapon.shotgun = true;
        p.ammoByWeapon.shotgun = startAmmo;
        let totalShots = 0;
        for (let t = 1; t <= 540; t++) {
            // Уровень trigger держится true и подтверждается новыми seq каждый тик.
            w.applyInput(p, baseInput({ seq: t, trigger: true, aimAngle: 0 }));
            stepOnce(w, t * STEP_MS);
            totalShots += countShotEvents(w);
        }
        assert.equal(totalShots, 1, `startAmmo=${startAmmo}: за 9 с удержания ровно 1 выстрел`);
        assert.equal(p.consumedTriggerPressSeq, p.triggerPressSeq);
        if (startAmmo === 1) {
            assert.equal(p.reloadUntilMs, 0, 'авто-перезарядка после 1-го выстрела успела завершиться');
            assert.equal(
                p.ammoByWeapon.shotgun,
                12,
                'после авто-перезарядки магазин 12, но авто-выстрела без фронта нет'
            );
        }
    }
});

test('Полуавтомат дробовика+: быстрый клик true→false между двумя step даёт ровно 1 выстрел на следующем step', () => {
    const w = makeCleanWorld(72);
    const p = placePlayer(w, 'p', 3000, 3000);
    p.selectedWeapon = 'shotgun';
    p.upgradedByWeapon.shotgun = true;
    p.ammoByWeapon.shotgun = 3;

    w.applyInput(p, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
    w.applyInput(p, baseInput({ seq: 2, trigger: false, aimAngle: 0 }));
    assert.equal(p.input.trigger, false, 'к началу step уровень триггера уже false');

    stepOnce(w, STEP_MS);
    assert.equal(countShotEvents(w), 1, 'быстрый клик между тиками пойман счётчиком фронтов в applyInput');
    assert.equal(p.ammoByWeapon.shotgun, 2);

    // Повторные тики без нового фронта не дают второго выстрела.
    for (let t = 2; t <= 120; t++) stepOnce(w, t * STEP_MS);
    assert.equal(countShotEvents(w), 0);
    assert.equal(p.ammoByWeapon.shotgun, 2);
});

test('Полуавтомат дробовика+: клик во время перезарядки сгорает, а новый клик после перезарядки стреляет', () => {
    const w = makeCleanWorld(73);
    const p = placePlayer(w, 'p', 3000, 3000);
    p.selectedWeapon = 'shotgun';
    p.upgradedByWeapon.shotgun = true;
    p.ammoByWeapon.shotgun = 3;

    // Первый выстрел 3→2 и ручная перезарядка.
    w.applyInput(p, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
    stepOnce(w, STEP_MS);
    assert.equal(countShotEvents(w), 1);
    w.applyInput(p, baseInput({ seq: 2, trigger: false, aimAngle: 0 }));
    w.queueReload(p);
    stepOnce(w, 2 * STEP_MS);
    assert.ok(p.reloadUntilMs > 0, 'ручная перезарядка при частичном магазине идёт');

    // Короткий клик true→false между тиками во время перезарядки + отпущенная кнопка.
    w.applyInput(p, baseInput({ seq: 3, trigger: true, aimAngle: 0 }));
    w.applyInput(p, baseInput({ seq: 4, trigger: false, aimAngle: 0 }));
    let now = 2 * STEP_MS;
    for (let i = 0; i < 200; i++) {
        now += STEP_MS;
        stepOnce(w, now);
    }
    assert.equal(p.reloadUntilMs, 0, 'перезарядка завершилась');
    assert.equal(p.ammoByWeapon.shotgun, 12);
    assert.equal(countShotEvents(w), 0, 'после окончания перезарядки сгоревший клик НЕ выстрелил (+60 тиков запаса)');

    // Клик, поданный ещё и удержанный 3 тика во время следующей перезарядки, тоже сгорает.
    w.applyInput(p, baseInput({ seq: 5, trigger: true, aimAngle: 0 }));
    stepOnce(w, (now += STEP_MS));
    assert.equal(countShotEvents(w), 1);
    w.applyInput(p, baseInput({ seq: 6, trigger: false, aimAngle: 0 }));
    w.queueReload(p);
    stepOnce(w, (now += STEP_MS));
    assert.ok(p.reloadUntilMs > 0);
    w.applyInput(p, baseInput({ seq: 7, trigger: true, aimAngle: 0 }));
    for (let i = 0; i < 180; i++) {
        if (i === 3) w.applyInput(p, baseInput({ seq: 8, trigger: false, aimAngle: 0 }));
        stepOnce(w, (now += STEP_MS));
    }
    assert.equal(p.reloadUntilMs, 0);
    assert.equal(countShotEvents(w), 0, 'удержанный 3 тика в перезарядке клик тоже не стреляет после неё');

    // Новый фронт ПОСЛЕ перезарядки срабатывает ровно один раз.
    w.applyInput(p, baseInput({ seq: 9, trigger: true, aimAngle: 0 }));
    w.applyInput(p, baseInput({ seq: 10, trigger: false, aimAngle: 0 }));
    stepOnce(w, (now += STEP_MS));
    assert.equal(countShotEvents(w), 1, 'свежий клик после перезарядки даёт ровно 1 выстрел');
});

test('Полуавтомат дробовика+: макро-спам фронтов 60 Гц ограничен кулдауном 250 мс и магазином', () => {
    const w = makeCleanWorld(74);
    const p = placePlayer(w, 'p', 3000, 3000);
    p.selectedWeapon = 'shotgun';
    p.upgradedByWeapon.shotgun = true;
    p.ammoByWeapon.shotgun = 3;

    // 30 тиков (500 мс): по 2 фронта true→false за каждый тик = 30 фронтов пришло, уровень на step всегда false.
    let seq = 0;
    let shotsFirst500 = 0;
    for (let t = 1; t <= 30; t++) {
        for (let k = 0; k < 2; k++) {
            w.applyInput(p, baseInput({ seq: ++seq, trigger: true, aimAngle: 0 }));
            w.applyInput(p, baseInput({ seq: ++seq, trigger: false, aimAngle: 0 }));
        }
        stepOnce(w, t * STEP_MS);
        shotsFirst500 += countShotEvents(w);
    }
    assert.ok(shotsFirst500 >= 1 && shotsFirst500 <= 3, `за 500 мс при 30 фронтах выстрелов ${shotsFirst500} (≤ 3)`);

    // Полные 2 с спама с докидыванием патронов (чистый тест антимакро-кулдауна без перезарядки).
    const w2 = makeCleanWorld(75);
    const p2 = placePlayer(w2, 'p2', 3000, 3000);
    p2.selectedWeapon = 'shotgun';
    p2.upgradedByWeapon.shotgun = true;
    let shots2s = 0;
    for (let t = 1; t <= 120; t++) {
        p2.ammoByWeapon.shotgun = 3;
        w2.applyInput(p2, baseInput({ seq: 2 * t - 1, trigger: true, aimAngle: 0 }));
        w2.applyInput(p2, baseInput({ seq: 2 * t, trigger: false, aimAngle: 0 }));
        stepOnce(w2, t * STEP_MS);
        shots2s += countShotEvents(w2);
    }
    assert.ok(
        shots2s > 0 && shots2s <= 9,
        `за 2 с спама с полным магазином выстрелов ${shots2s} (> 0 и ≤ 9 при кулдауне 250 мс)`
    );
});

test('Полуавтомат: клик во время смены оружия сгорает до конца SWITCH_DELAY_MS; респавн сбрасывает улучшения и даёт базовые магазины', () => {
    const w = makeCleanWorld(76);
    const p = placePlayer(w, 'p', 3000, 3000);
    p.upgradedByWeapon.rifle = true;
    p.upgradedByWeapon.shotgun = true;
    p.selectedWeapon = 'rifle';
    p.ammoByWeapon.shotgun = 3;

    // Переключаемся на дробовик+ (semiAuto): consumeCommands в первом step ставит switchUntilMs = now + SWITCH_DELAY_MS.
    w.queueSwitchWeapon(p, 'shotgun');
    let now = STEP_MS;
    stepOnce(w, now);
    assert.equal(p.selectedWeapon, 'shotgun');
    assert.ok(p.switchUntilMs >= now + SWITCH_DELAY_MS - 1);

    // Клик во время окна смены оружия (уже после начала switchUntilMs).
    w.applyInput(p, baseInput({ seq: 1, trigger: true, aimAngle: 0 }));
    w.applyInput(p, baseInput({ seq: 2, trigger: false, aimAngle: 0 }));
    for (let t = 2; t <= 30; t++) {
        stepOnce(w, (now = t * STEP_MS));
    }
    assert.ok(now >= p.switchUntilMs + 100, 'окно SWITCH_DELAY_MS полностью позади');
    assert.equal(countShotEvents(w), 0, 'клик во время смены оружия не выстрелил новым оружием после SWITCH_DELAY_MS');
    assert.equal(p.consumedTriggerPressSeq, p.triggerPressSeq);

    // Смена обратно на rifle+, потом на shotgun+ — старый неконсумированный фронт не всплывёт.
    w.queueSwitchWeapon(p, 'rifle');
    stepOnce(w, (now += STEP_MS));
    w.applyInput(p, baseInput({ seq: 3, trigger: true, aimAngle: 0 }));
    w.applyInput(p, baseInput({ seq: 4, trigger: false, aimAngle: 0 }));
    stepOnce(w, (now += STEP_MS));
    w.queueSwitchWeapon(p, 'shotgun');
    for (let t = 0; t < 40; t++) stepOnce(w, (now += STEP_MS));
    assert.equal(
        countShotEvents(w),
        0,
        'фронт на не-semiAuto стволе не превращается в выстрел при возврате на shotgun+'
    );

    // Снапшот с активными улучшениями и частичным магазином валиден по протоколу v: 3.
    const beforeSnap = makeSnapshotMsg(w, p, now);
    const parsedBefore = parseServerMessage(JSON.parse(JSON.stringify(beforeSnap)));
    assert.ok(parsedBefore !== null && parsedBefore.type === 'snapshot');
    assert.deepEqual(parsedBefore.self.upgradedWeaponIds, ['rifle', 'shotgun']);

    // Смерть и респавн: все флаги false, базовые магазины {5, 24, 1}, self без upgradedWeaponIds (16 ключей).
    p.ammoByWeapon.rifle = 2;
    p.ammoByWeapon.assaultRifle = 9;
    w.killPlayer(p, now);
    now += RESPAWN_DELAY_MS;
    w.queueRespawn(p);
    stepOnce(w, now);
    assert.equal(p.isDead, false, 'игрок возродился после RESPAWN_DELAY_MS');
    assert.deepEqual(p.upgradedByWeapon, { rifle: false, assaultRifle: false, shotgun: false });
    assert.deepEqual(p.ammoByWeapon, { rifle: 5, assaultRifle: 24, shotgun: 1 });
    assert.equal(p.consumedTriggerPressSeq, p.triggerPressSeq);
    const afterSelf = w.buildSelfState(p, now);
    assert.equal('upgradedWeaponIds' in afterSelf, false);
    assert.equal(Object.keys(afterSelf).length, 16);
    const afterSnap = makeSnapshotMsg(w, p, now);
    const parsedAfter = parseServerMessage(JSON.parse(JSON.stringify(afterSnap)));
    assert.ok(parsedAfter !== null && parsedAfter.type === 'snapshot');
    assert.equal('upgradedWeaponIds' in parsedAfter.self, false);
    assert.equal(afterSnap.self.upgradedWeaponIds, undefined);
});
