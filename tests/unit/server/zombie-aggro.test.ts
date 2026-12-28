import assert from 'node:assert/strict';
import { test } from 'node:test';

import Matter from 'matter-js';

import { RecipientDelta } from '../../../server/delta.ts';
import { World } from '../../../server/World.ts';
import {
    DEFAULT_VIEW_RADIUS,
    IMPACT_SOUND_MAX_DIST,
    MAX_EVENTS_PER_SNAPSHOT,
    STEP_MS,
    ZOMBIE_AGGRO_EVENT_COOLDOWN_MS,
    ZOMBIE_GUNSHOT_HEARING_RANGE,
    ZOMBIE_MAX_HP,
    ZOMBIE_SCREAM_MAX_HEAR_DIST,
    ZOMBIE_VISION_RANGE,
    ZOMBIE_WAVE_DELAY_MS
} from '../../../shared/constants.ts';
import type { GameEvent, ZombieAggroEvent } from '../../../shared/protocol.ts';
import { parseServerMessage } from '../../../shared/validators.ts';

import { baseInput, placePlayerWithViewRadius as placePlayer, runTicks } from './worldTestUtils.ts';

function clearObjects(world: World): void {
    for (const id of world.worldObjects.keys()) world.removeWorldObjectNow(id);
    world.respawning.clear();
}

function aggroOf(events: readonly GameEvent[]): ZombieAggroEvent[] {
    return events.filter((e): e is ZombieAggroEvent => e.type === 'zombieAggro');
}

test('zombieAggro: тихий игрок на 3000 px не вызывает аггро, реальный выстрел вызывает ровно 1 событие до потери цели', () => {
    const world = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 3 });
    clearObjects(world);
    const p = placePlayer(world, 'p1', 3072, 3072);
    runTicks(world, 3, 0);
    assert.ok(ZOMBIE_VISION_RANGE < 3000 && 3000 < ZOMBIE_GUNSHOT_HEARING_RANGE);

    const z0 = world.zombies[0];
    const nowMsRef = { value: world.lastNowMs };
    const hold = (ticks: number, fireTrigger: boolean, seqStart: number): void => {
        for (let i = 0; i < ticks; i++) {
            Matter.Body.setPosition(z0.body, { x: 2500, y: 3072 });
            Matter.Body.setVelocity(z0.body, { x: 0, y: 0 });
            Matter.Body.setPosition(p.body, { x: 2500 + 3000, y: 3072 }); // ровно 3000 px
            Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
            world.applyInput(p, baseInput({ seq: seqStart + i, aimAngle: Math.PI, trigger: fireTrigger }));
            world.step(1 / 60, (nowMsRef.value += STEP_MS));
        }
    };

    hold(30, false, 1);
    assert.equal(z0.ai.targetId, null, 'на 3000 px без выстрела зомби не заагрился');
    assert.equal(aggroOf(world.drainEvents()).length, 0, 'в покое zombieAggro не эмитится');

    hold(1, true, 100);
    assert.equal(z0.ai.targetId, p.id, 'услышал реальный выстрел человека');
    const aggAll = aggroOf(world.drainEvents());
    assert.ok(aggAll.length >= 1, 'аггро события эмитятся на переходе в цель');
    const agg1 = aggAll.filter((e) => e.id === z0.id);
    assert.equal(
        agg1.length,
        1,
        'для этого зомби на переходе null → цель эмитится ровно одно zombieAggro (остальные зомби слушают отдельно)'
    );
    assert.ok(Number.isFinite(agg1[0].x) && Number.isFinite(agg1[0].y));

    // Удерживаем цель непрерывно 180 тиков (3 с в пределах памяти, зомби не доходит до LOS 1000 px за 3 с при стартовых 3000 px).
    hold(180, false, 200);
    assert.equal(z0.ai.targetId, p.id, 'цель удерживается (не сбрасывается в null)');
    assert.equal(
        aggroOf(world.drainEvents()).filter((e) => e.id === z0.id).length,
        0,
        'при непрерывном удержании цели у этого зомби повторного zombieAggro нет'
    );
});

test('zombieAggro: кулдаун ZOMBIE_AGGRO_EVENT_COOLDOWN_MS и сброс кулдауна при спавне новой волны', () => {
    const world = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 1 });
    clearObjects(world);
    const p = placePlayer(world, 'p1', 3072, 3072);
    let nowMs = runTicks(world, 3, 0);
    const z = world.zombies[0];

    const placePair = (ticks: number): GameEvent[] => {
        const collected: GameEvent[] = [];
        for (let i = 0; i < ticks; i++) {
            Matter.Body.setPosition(z.body, { x: 3000, y: 3000 });
            Matter.Body.setVelocity(z.body, { x: 0, y: 0 });
            Matter.Body.setPosition(p.body, { x: 3500, y: 3000 });
            Matter.Body.setVelocity(p.body, { x: 0, y: 0 });
            world.applyInput(p, baseInput({ seq: 10 + i, trigger: false }));
            world.step(1 / 60, (nowMs += STEP_MS));
            collected.push(...world.drainEvents());
        }
        return collected;
    };

    const first = placePair(2);
    assert.equal(z.ai.targetId, p.id);
    assert.equal(aggroOf(first).length, 1, 'первый аггро сразу после спавна сработал');

    world.setConnected(p, false);
    placePair(1);
    assert.equal(z.ai.targetId, null);
    world.setConnected(p, true);
    const withinCd = placePair(3);
    assert.equal(z.ai.targetId, p.id, 'зомби перезахватил цель визуально');
    assert.equal(aggroOf(withinCd).length, 0, 'внутри кулдауна повторный zombieAggro не отправляется');

    world.setConnected(p, false);
    const stepsToCooldown = Math.ceil((ZOMBIE_AGGRO_EVENT_COOLDOWN_MS + 200) / STEP_MS);
    nowMs = runTicks(world, stepsToCooldown, nowMs);
    world.setConnected(p, true);
    const afterCd = placePair(3);
    assert.equal(z.ai.targetId, p.id);
    assert.equal(aggroOf(afterCd).length, 1, 'после истечения кулдауна zombieAggro снова эмитится');

    // После reconnect клиент присылает input.viewRadius, прежде чем ждать следующую волну.
    world.applyInput(p, baseInput({ seq: p.lastInputSeq + 1, viewRadius: p.viewRadius }));
    world.damageZombie(z, ZOMBIE_MAX_HP * 2, nowMs);
    nowMs = runTicks(world, Math.ceil(ZOMBIE_WAVE_DELAY_MS / STEP_MS) + 10, nowMs);
    const zNew = world.zombies[0];
    assert.ok(zNew.inWorld && zNew.teleportSeq === 2, 'новая волна появилась');
    assert.equal(zNew.ai.targetId, null);

    const freshWave = placePair(2);
    assert.ok(
        aggroOf(freshWave).some((e) => e.id === zNew.id),
        'новая волна после зачистки снова кричит при аггро сразу после спавна (кулдаун сброшен)'
    );
});

test('zombieAggro в RecipientDelta: доходит при 3300 px дальше viewRadius=2715 и проходит валидатор, а 4200 px и дальний impact отсекаются', () => {
    const self = {
        id: 'self-1',
        x: 2500,
        y: 2500,
        vx: 0,
        vy: 0,
        rotation: 0,
        hp: 100,
        isDead: false,
        teleportSeq: 0,
        stamina: 100,
        weaponId: 'rifle' as const,
        ammo: 5,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        respawnRemainingMs: 0,
        grenadeAmmo: 2
    };
    const cx = 2500;
    const cy = 2500;
    const radius = DEFAULT_VIEW_RADIUS;
    assert.ok(radius < 3300, `предпосылка теста: 3300 > viewRadius (${radius})`);
    assert.ok(
        ZOMBIE_SCREAM_MAX_HEAR_DIST > 3300 && ZOMBIE_SCREAM_MAX_HEAR_DIST < 4200,
        'дальность крика между 3300 и 4200 px'
    );

    const evs: GameEvent[] = [
        { type: 'zombieAggro', id: 'zombie-near', x: cx + 3300, y: cy },
        { type: 'zombieAggro', id: 'zombie-far', x: cx + 4200, y: cy },
        { type: 'impact', id: 'box-far', x: cx + 3300, y: cy, surface: 'wood' },
        { type: 'impact', id: 'box-near', x: cx + 2000, y: cy, surface: 'concrete' }
    ];
    assert.ok(IMPACT_SOUND_MAX_DIST <= DEFAULT_VIEW_RADIUS);

    const delta = new RecipientDelta();
    const entries = evs.map((event) => ({ event, json: JSON.stringify(event) }));
    delta.collectEvents(entries, cx, cy, radius, self.id);

    const input = {
        self,
        centerX: cx,
        centerY: cy,
        radius,
        players: [],
        objects: [],
        events: [],
        tick: 1,
        serverTimeMs: 33
    };
    const built = delta.buildJson(input);
    assert.ok(built !== null);
    const msg = parseServerMessage(JSON.parse(built.json));
    assert.ok(
        msg !== null && msg.type === 'snapshot',
        'снимок с zombieAggro вне viewRadius проходит parseServerMessage'
    );
    delta.commitAfterSend(input);

    assert.deepEqual(
        msg.events.filter((e) => e.type === 'zombieAggro').map((e) => e.id),
        ['zombie-near']
    );
    assert.deepEqual(
        msg.events.filter((e) => e.type === 'impact').map((e) => e.id),
        ['box-near']
    );

    const wide = new RecipientDelta();
    wide.collectEvents(entries, cx, cy, 5000, self.id);
    const wideBuilt = wide.buildJson({ ...input, radius: 5000 });
    assert.ok(wideBuilt);
    const wideMsg = parseServerMessage(JSON.parse(wideBuilt.json));
    assert.ok(wideMsg !== null && wideMsg.type === 'snapshot');
    assert.equal(wideMsg.events.filter((e) => e.type === 'zombieAggro').length, 2);
});

test('zombieAggro не раздувает очередь сверх MAX_EVENTS_PER_SNAPSHOT и не вытесняет playerDamaged', () => {
    const world = new World({ seed: 11, mapSeed: 42, bossCount: 0, zombieCount: 1 });
    clearObjects(world);
    const p = placePlayer(world, 'p1', 3000, 3000);
    runTicks(world, 3, 0);
    const z = world.zombies[0];

    // Держим зомби и игрока в 500 px на открытом месте перед шагом — на stepZombies зомби должен заагриться зрением.
    Matter.Body.setPosition(z.body, { x: 3500, y: 3000 });
    Matter.Body.setVelocity(z.body, { x: 0, y: 0 });
    Matter.Body.setPosition(p.body, { x: 3000, y: 3000 });
    world.damagePlayer(p, 1, world.lastNowMs); // проверка базовой записи playerDamaged
    assert.ok(world.drainEvents().some((e) => e.type === 'playerDamaged'));

    for (let i = 0; i < MAX_EVENTS_PER_SNAPSHOT; i++) {
        p.hp = 100;
        world.damagePlayer(p, 1, world.lastNowMs);
    }
    // Очередь тика уже заполнена важными playerDamaged до потолка MAX_EVENTS_PER_SNAPSHOT: аггро не должно ни вытеснить их, ни переполнить лимит.
    const tickNow = world.lastNowMs + STEP_MS;
    world.step(1 / 60, tickNow);
    const evs = world.drainEvents();
    const damaged = evs.filter((e) => e.type === 'playerDamaged');
    assert.equal(damaged.length, MAX_EVENTS_PER_SNAPSHOT, 'все важные playerDamaged дошли без потерь');
    assert.equal(
        aggroOf(evs).length,
        0,
        'при полной очереди zombieAggro не переполняет this.events сверх MAX_EVENTS_PER_SNAPSHOT'
    );
});
