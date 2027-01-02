import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { RecipientDelta } from '../../../server/delta.ts';
import { World } from '../../../server/World.ts';
import type { ServerPlayer } from '../../../server/World.ts';
import {
    BOSS_ID,
    BOSS_RADIUS,
    BULLET_RADIUS,
    IMPACT_EVENTS_MAX_PER_TICK,
    MAX_EVENTS_PER_SNAPSHOT,
    MAX_VIEW_RADIUS,
    PLAYER_RADIUS,
    STEP_MS,
    WALL_THICKNESS,
    ZOMBIE_MAX_HP,
    ZOMBIE_RADIUS
} from '../../../shared/constants.ts';
import type { GameEvent, ImpactEvent } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';

import {
    baseInput,
    expectedEnemyMaxHp,
    injectBullet,
    placePlayerWithViewRadius as placePlayer,
    runTicks
} from './worldTestUtils.ts';

function clearObjects(world: World): void {
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
}

function impactsOf(events: readonly GameEvent[]): ImpactEvent[] {
    return events.filter((e): e is ImpactEvent => e.type === 'impact');
}

test('impact: точная точка удара на swept-отрезке и surface flesh для игрока и зомби', () => {
    const world = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    clearObjects(world);
    placePlayer(world, 'shooter', 1000, 3000);
    const victim = placePlayer(world, 'victim', 2200, 3000);
    runTicks(world, 2, 0);
    world.drainEvents();

    injectBullet(world, {
        x: 1900,
        y: 3000,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 1800,
        damage: 20,
        ownerId: 'shooter'
    });
    runTicks(world, 12, world.lastNowMs);
    const evs = world.drainEvents();
    const imp = impactsOf(evs);
    assert.equal(imp.length, 1, 'пуля по игроку породила ровно один impact');
    assert.equal(imp[0].surface, 'flesh');
    assert.equal(imp[0].id, victim.id);
    const expectedHitX = 2200 - (PLAYER_RADIUS + BULLET_RADIUS);
    assert.ok(Math.abs(imp[0].x - expectedHitX) < 2, `x удара точный (${imp[0].x} ≈ ${expectedHitX.toFixed(1)})`);
    assert.ok(Math.abs(imp[0].y - 3000) < 1, `y удара на луче (${imp[0].y})`);
    assert.ok(
        evs.some((e) => e.type === 'playerDamaged' && e.id === victim.id),
        'урон игроку и playerDamaged сохранены'
    );
    assert.equal(victim.hp, 80);

    const zw = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 1 });
    clearObjects(zw);
    const zp = placePlayer(zw, 'shooter', 1000, 3000);
    let nowMs = runTicks(zw, 3, 0);
    const z = zw.zombies[0];
    const stepPinned = (ticks: number): void => {
        for (let i = 0; i < ticks; i++) {
            Matter.Body.setPosition(z.body, { x: 2200, y: 3000 });
            Matter.Body.setVelocity(z.body, { x: 0, y: 0 });
            Matter.Body.setPosition(zp.body, { x: 1000, y: 3000 });
            Matter.Body.setVelocity(zp.body, { x: 0, y: 0 });
            zw.step(1 / 60, (nowMs += STEP_MS));
        }
    };
    stepPinned(2);
    zw.drainEvents();
    injectBullet(zw, {
        x: 1900,
        y: 3000,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 1800,
        damage: 30,
        ownerId: 'shooter'
    });
    stepPinned(10);
    const zImp = impactsOf(zw.drainEvents());
    assert.equal(zImp.length, 1);
    assert.equal(zImp[0].surface, 'flesh');
    assert.equal(zImp[0].id, z.id);
    const expectedZHitX = 2200 - (ZOMBIE_RADIUS + BULLET_RADIUS);
    assert.ok(Math.abs(zImp[0].x - expectedZHitX) < 2, `x удара по зомби (${zImp[0].x} ≈ ${expectedZHitX.toFixed(1)})`);
});

test('impact: пробитие тела винтовкой+ помечается pierce:true и углом пули только на пробитых телах, обычные и стоп-попадание прежние', () => {
    const world = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    clearObjects(world);
    placePlayer(world, 'shooter', 1500, 3300);
    const v1 = placePlayer(world, 'victim-1', 2000, 2800);
    const v2 = placePlayer(world, 'victim-2', 2400, 2400);
    runTicks(world, 2, 0);
    world.drainEvents();

    // The bullet travels along x + y = 4800 at -π/4, pierces the first body (pierceBodiesLeft = 1), and stops at the second.
    const b = injectBullet(world, {
        x: 1600,
        y: 3200,
        dirX: 1,
        dirY: -1,
        speedPxPerSec: 2400,
        damage: 20,
        ownerId: 'shooter',
        weaponId: 'rifle'
    });
    b.upgraded = true;
    b.pierceBodiesLeft = 1;
    runTicks(world, 40, world.lastNowMs);

    const flesh = impactsOf(world.drainEvents()).filter((e) => e.surface === 'flesh');
    assert.equal(flesh.length, 2, 'попадания в двух героев дали ровно 2 flesh impact');
    const first = flesh.find((e) => e.id === v1.id);
    const second = flesh.find((e) => e.id === v2.id);
    assert.ok(first && second, 'есть impact и по первому, и по второму телу');
    assert.equal(first.pierce, true, 'первое тело пробито насквозь — pierce: true');
    assert.ok(
        typeof first.angle === 'number' && Math.abs(first.angle - -Math.PI / 4) < 0.002,
        `angle совпадает с направлением пули -π/4 (${first.angle})`
    );
    assert.equal('pierce' in second, false, 'второе тело остановило пулю — pierce отсутствует');
    assert.equal('angle' in second, false, 'у непробивного impact нет angle');
    assert.deepEqual(Object.keys(second).toSorted(), ['id', 'surface', 'type', 'x', 'y'], '5 прежних ключей');

    // Piercing a zombie by the same mechanism also carries pierce/angle (the client selects the right frame via isZombieId(ev.id)).
    const zw = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 1 });
    clearObjects(zw);
    const zp = placePlayer(zw, 'shooter', 1500, 3000);
    let nowMs = runTicks(zw, 3, 0);
    const z = zw.zombies[0];
    for (let i = 0; i < 20; i++) {
        Matter.Body.setPosition(z.body, { x: 2200, y: 3000 });
        Matter.Body.setVelocity(z.body, { x: 0, y: 0 });
        Matter.Body.setPosition(zp.body, { x: 1500, y: 3000 });
        Matter.Body.setVelocity(zp.body, { x: 0, y: 0 });
        if (i === 1) zw.drainEvents();
        if (i === 2) {
            const zb = injectBullet(zw, {
                x: 1950,
                y: 3000,
                dirX: 1,
                dirY: 0,
                speedPxPerSec: 2400,
                damage: 20,
                ownerId: 'shooter',
                weaponId: 'rifle'
            });
            zb.pierceBodiesLeft = 1;
        }
        zw.step(1 / 60, (nowMs += STEP_MS));
    }
    const zImp = impactsOf(zw.drainEvents()).filter((e) => e.id === z.id);
    assert.ok(zImp.length >= 1, 'пуля попала в зомби');
    assert.equal(zImp[0].pierce, true);
    assert.ok(typeof zImp[0].angle === 'number' && Math.abs(zImp[0].angle) < 0.002);

    // A normal base rifle (without pierceBodiesLeft) does not mark impact as pierce.
    const bw = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    clearObjects(bw);
    placePlayer(bw, 'shooter', 1000, 3000);
    placePlayer(bw, 'victim', 2200, 3000);
    runTicks(bw, 2, 0);
    bw.drainEvents();
    injectBullet(bw, {
        x: 1900,
        y: 3000,
        dirX: 1,
        dirY: 0,
        speedPxPerSec: 1800,
        damage: 55,
        ownerId: 'shooter',
        weaponId: 'rifle'
    });
    runTicks(bw, 12, bw.lastNowMs);
    const bImp = impactsOf(bw.drainEvents());
    assert.equal(bImp.length, 1);
    assert.equal('pierce' in bImp[0], false);
    assert.equal('angle' in bImp[0], false);

    // The validator accepts a server snapshot with both impact types (piercing and ordinary) without losing fields.
    const snap = {
        v: 3,
        type: 'snapshot' as const,
        baseline: true,
        tick: 1,
        serverTimeMs: 1,
        self: {
            id: 'shooter',
            x: 1,
            y: 1,
            vx: 0,
            vy: 0,
            rotation: 0,
            hp: 100,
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
        players: [],
        objects: [],
        removedPlayers: [],
        removedObjects: [],
        events: [first, second]
    };
    const parsed = parseServerMessage(JSON.parse(JSON.stringify(snap)));
    assert.ok(parsed !== null && parsed.type === 'snapshot', 'снимок с pierce impact проходит валидатор');
    assert.deepEqual(parsed.events, [first, second]);
});

test('impact: босс/weaponBench/bunker/barrel/oilTank → metal, box/thinWall → wood, bunker без урона, border → concrete', () => {
    const world = new World({ seed: 11, mapSeed: 42, bossCount: 1, zombieCount: 0 });
    clearObjects(world);
    const shooter = placePlayer(world, 'shooter', 1000, 1000);
    runTicks(world, 3, 0);
    const boss = world.boss;
    assert.ok(boss);
    Matter.Body.setPosition(shooter.body, { x: 1000, y: 1000 });
    boss.ai.nextShotAtMs = Number.POSITIVE_INFINITY;

    const testObjectImpact = (
        type: 'box' | 'thinWall' | 'barrel' | 'oilTank' | 'weaponBench' | 'bunker',
        tx: number,
        ricochet = false
    ) => {
        const obj = world.spawnObject(type, tx, 3000, 0);
        world.drainEvents();
        const b = injectBullet(world, {
            x: tx - 120,
            y: 3000,
            dirX: 1,
            dirY: 0,
            speedPxPerSec: 3000,
            damage: 40,
            ownerId: shooter.id,
            ttlSec: 2
        });
        if (ricochet) {
            b.ricochetsLeft = 1;
            b.weaponId = 'rifle';
            b.upgraded = true;
        }
        runTicks(world, 6, world.lastNowMs);
        const imp = impactsOf(world.drainEvents()).filter((e) => e.id === obj.id);
        return { obj, imp, b };
    };

    // Boss.
    world.drainEvents();
    injectBullet(world, { x: 1800, y: 3000, dirX: 1, dirY: 0, speedPxPerSec: 3000, damage: 40, ownerId: shooter.id });
    for (let i = 0; i < 8; i++) {
        Matter.Body.setPosition(boss.body, { x: 2200, y: 3000 });
        Matter.Body.setVelocity(boss.body, { x: 0, y: 0 });
        runTicks(world, 1, world.lastNowMs);
    }
    const bossImp = impactsOf(world.drainEvents());
    assert.ok(
        bossImp.some((e) => e.surface === 'metal' && e.id === BOSS_ID),
        'по боссу играет metal с id BOSS_ID'
    );
    assert.ok(
        Math.abs(bossImp[0].x - (2200 - (BOSS_RADIUS + BULLET_RADIUS))) < 3,
        'точка попадания на контуре брони босса'
    );
    Matter.Body.setPosition(boss.body, { x: 5000, y: 5000 });
    world.projectiles.clear();

    const box = testObjectImpact('box', 2200);
    assert.ok(
        box.imp.some((e) => e.surface === 'wood'),
        'box → wood'
    );

    const wall = testObjectImpact('thinWall', 2600);
    assert.ok(
        wall.imp.some((e) => e.surface === 'wood'),
        'thinWall → wood'
    );

    const barrel = testObjectImpact('barrel', 3000);
    assert.ok(
        barrel.imp.some((e) => e.surface === 'metal'),
        'barrel → metal'
    );

    const tank = testObjectImpact('oilTank', 3400);
    assert.ok(
        tank.imp.some((e) => e.surface === 'metal'),
        'oilTank → metal'
    );

    const bench = testObjectImpact('weaponBench', 3800, true);
    assert.ok(
        bench.imp.some((e) => e.surface === 'metal'),
        'weaponBench → metal'
    );
    assert.equal(
        world.projectiles.has(bench.b.id),
        false,
        'пуля (даже винтовки+) остановилась о weaponBench без рикошета'
    );
    assert.equal(bench.obj.inWorld, true, 'weaponBench остался невредим');

    const bunker = testObjectImpact('bunker', 4200);
    assert.ok(
        bunker.imp.some((e) => e.surface === 'metal' && e.id === bunker.obj.id),
        'неподвижный ящик bunker → metal при остановке пули'
    );
    assert.ok(
        bunker.imp.every((e) => Number.isFinite(e.x) && Number.isFinite(e.y) && Math.abs(e.y - 3000) < 60),
        'у impact бункера корректные координаты удара x/y'
    );
    assert.equal(bunker.obj.health, Number.POSITIVE_INFINITY, 'бункер неуязвим к пулям');
    assert.equal(world.projectiles.has(bunker.b.id), false, 'пуля остановилась о бункер');

    world.drainEvents();
    injectBullet(world, { x: 400, y: 4500, dirX: -1, dirY: 0, speedPxPerSec: 3000, damage: 40, ownerId: shooter.id });
    runTicks(world, 10, world.lastNowMs);
    const bImp = impactsOf(world.drainEvents()).filter((e) => e.surface === 'concrete');
    assert.ok(
        bImp.some((e) => e.id.startsWith('border')),
        'border → concrete'
    );
    const firstBorder = bImp[0];
    assert.ok(firstBorder);
    assert.ok(
        firstBorder.x >= WALL_THICKNESS - BULLET_RADIUS - 5 && firstBorder.x <= WALL_THICKNESS + BULLET_RADIUS + 5,
        `точка на внутренней грани стены: ${firstBorder.x}`
    );
});

test('impact не влияет на слух зомби (нет событий в playerGunshots от ударов пуль по ящикам)', () => {
    const world = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 1 });
    clearObjects(world);
    placePlayer(world, 'p1', 1000, 1000);
    let nowMs = runTicks(world, 3, 0);
    const z = world.zombies[0];
    const box = world.spawnObject('box', 2600, 3000, 0);

    const hold = (ticks: number): void => {
        for (let i = 0; i < ticks; i++) {
            Matter.Body.setPosition(z.body, { x: 2600, y: 3400 });
            Matter.Body.setVelocity(z.body, { x: 0, y: 0 });
            world.step(1 / 60, (nowMs += STEP_MS));
        }
    };
    hold(2);
    world.drainEvents();

    injectBullet(world, { x: 2300, y: 3000, dirX: 1, dirY: 0, speedPxPerSec: 2400, damage: 10, ownerId: 'p1' });
    hold(10);
    assert.ok(
        impactsOf(world.drainEvents()).some((e) => e.id === box.id),
        'пуля попала в ящик рядом с зомби (400 px) и создала impact'
    );
    assert.equal(
        z.ai.targetId,
        null,
        'зомби в 400 px от удара по ящику не услышал impact (слух только от реального выстрела из оружия)'
    );
    assert.equal(z.hp, expectedEnemyMaxHp(ZOMBIE_MAX_HP, world));
});

test('impact при плотном обстреле: не больше IMPACT_EVENTS_MAX_PER_TICK за тик, playerShot/playerDamaged не вытесняются, снимки валидны', () => {
    const world = new World({ seed: 42, mapSeed: 42, bossCount: 1, zombieCount: 32 });
    const selfP = placePlayer(world, 'self-1', 3072, 3072);
    const humans: ServerPlayer[] = [selfP];
    for (let i = 1; i < 80; i++) {
        const a = (i / 80) * Math.PI * 2;
        humans.push(placePlayer(world, `h-${i}`, 3072 + Math.cos(a) * 900, 3072 + Math.sin(a) * 900));
    }
    runTicks(world, 3, 0);

    let totalShots = 0;
    let totalPlayerDamaged = 0;
    let totalImpacts = 0;
    let ticksWithCapHit = 0;
    let nowMs = world.lastNowMs;

    const delta = new RecipientDelta();
    for (let tick = 1; tick <= 240; tick++) {
        for (const [i, p] of humans.entries()) {
            if (p.isDead || !p.connected) continue;
            const aim = ((tick * 37 + i * 131) % 360) * (Math.PI / 180);
            world.applyInput(p, baseInput({ seq: tick, aimAngle: aim, trigger: true }));
            // Additional damage in the same tick as volleys: verify impact does not displace playerDamaged.
            world.damagePlayer(p, 0.5, nowMs);
        }
        nowMs += STEP_MS;
        world.step(1 / 60, nowMs);
        const evs = world.drainEvents();
        const imps = impactsOf(evs);
        assert.ok(
            imps.length <= IMPACT_EVENTS_MAX_PER_TICK,
            `за тик impact ≤ ${IMPACT_EVENTS_MAX_PER_TICK}: ${imps.length}`
        );
        if (imps.length === IMPACT_EVENTS_MAX_PER_TICK) ticksWithCapHit += 1;
        totalShots += evs.filter((e) => e.type === 'playerShot').length;
        totalPlayerDamaged += evs.filter((e) => e.type === 'playerDamaged').length;
        totalImpacts += imps.length;

        delta.collectEvents(
            evs.map((ev) => ({ event: ev, json: JSON.stringify(ev) })),
            selfP.body.position.x,
            selfP.body.position.y,
            MAX_VIEW_RADIUS,
            selfP.id
        );
        if (tick % 2 === 0) {
            const input = {
                self: world.buildSelfState(selfP, nowMs),
                centerX: selfP.body.position.x,
                centerY: selfP.body.position.y,
                radius: MAX_VIEW_RADIUS,
                players: [],
                objects: [],
                events: [],
                tick: world.tick,
                serverTimeMs: nowMs
            };
            const built = delta.buildJson(input);
            assert.ok(built !== null);
            assert.ok(parseServerMessage(JSON.parse(built.json)) !== null, `снимок на тике ${tick} валиден`);
            delta.commitAfterSend(input);
        }
        // Heal survivors (and respawn fallen players according to the rules) through the public API to sustain the barrage for 4 s.
        for (const p of humans) {
            if (p.isDead) world.queueRespawn(p);
        }
    }

    assert.ok(
        ticksWithCapHit > 0,
        `лимит IMPACT_EVENTS_MAX_PER_TICK реально нагружался (тиков на потолке: ${ticksWithCapHit})`
    );
    assert.ok(totalShots > 100, `playerShot не потеряны (всего ${totalShots})`);
    assert.ok(totalPlayerDamaged > 5000, `playerDamaged не вытеснены impact (всего ${totalPlayerDamaged})`);
    assert.ok(totalImpacts > 200, `impact события реально присутствуют (всего ${totalImpacts})`);
    assert.ok(ticksWithCapHit >= 1, `потолок IMPACT_EVENTS_MAX_PER_TICK в живом шквале достигался: ${ticksWithCapHit}`);
    assert.ok(MAX_EVENTS_PER_SNAPSHOT > IMPACT_EVENTS_MAX_PER_TICK * 10);
});

test('impact: жёсткий потолок IMPACT_EVENTS_MAX_PER_TICK — 40 попаданий в 1 тик дают ровно 12 impact и все 40 playerDamaged', () => {
    const world = new World({ seed: 3, mapSeed: 42, bossCount: 0, zombieCount: 0 });
    clearObjects(world);
    const targets = [];
    for (let k = 0; k < 40; k++) {
        targets.push(placePlayer(world, `t-${k}`, 2000 + k * 120, 3000));
    }
    runTicks(world, 2, 0);
    world.drainEvents();

    for (let round = 0; round < 5; round++) {
        for (const t of targets) {
            injectBullet(world, {
                x: t.body.position.x - 8,
                y: t.body.position.y,
                dirX: 1,
                dirY: 0,
                speedPxPerSec: 3000,
                damage: 1,
                ownerId: `bullet-owner-${t.id}`
            });
        }
        runTicks(world, 1, world.lastNowMs);
        const evs = world.drainEvents();
        const imps = impactsOf(evs);
        const dmgs = evs.filter((e) => e.type === 'playerDamaged');
        assert.equal(
            imps.length,
            IMPACT_EVENTS_MAX_PER_TICK,
            `ровно ${IMPACT_EVENTS_MAX_PER_TICK} impact на косметику (раунд ${round})`
        );
        assert.equal(dmgs.length, 40, `все 40 playerDamaged сохранены и не вытеснены impact (раунд ${round})`);
    }
});
