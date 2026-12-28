import assert from 'node:assert/strict';
import test from 'node:test';

import { RecipientDelta } from '../../../server/delta.ts';
import type { DeltaBuildInput, EventEntry, ObjectEntry, PlayerEntry } from '../../../server/delta.ts';
import {
    MAX_BUFFERED_BYTES,
    MAX_OBJECTS_PER_SNAPSHOT,
    MAX_VIEW_RADIUS,
    MIN_VIEW_RADIUS
} from '../../../shared/constants.ts';
import type { GameEvent, ObjectState, PlayerState, SelfState, SnapshotMessage } from '../../../shared/protocol.ts';
import { mulberry32 } from '../../../shared/rng.ts';
import { MAX_EVENTS_PER_SNAPSHOT, MAX_PLAYERS_PER_SNAPSHOT, parseServerMessage } from '../../../shared/validators.ts';
import { WEAPONS, WEAPON_IDS } from '../../../shared/weapons.ts';

function makeSelf(patch: Partial<SelfState> = {}): SelfState {
    return {
        id: 'p1',
        x: 1000,
        y: 1000,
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
        grenadeAmmo: 2,
        ...patch
    };
}

function makePlayerState(id: string, x: number, y: number, patch: Partial<PlayerState> = {}): PlayerState {
    return { id, x, y, vx: 0, vy: 0, rotation: 0, hp: 100, isDead: false, teleportSeq: 0, ...patch };
}

function makeObjectState(id: string, x: number, y: number, patch: Partial<ObjectState> = {}): ObjectState {
    return { id, type: 'box', x, y, vx: 0, vy: 0, rotation: 0, ...patch };
}

function toPlayerEntry(p: PlayerState): PlayerEntry {
    return { id: p.id, state: p, json: JSON.stringify(p), x: p.x, y: p.y };
}

function toObjectEntry(o: ObjectState): ObjectEntry {
    return { id: o.id, json: JSON.stringify(o), x: o.x, y: o.y };
}

function toEventEntry(e: GameEvent): EventEntry {
    return { event: e, json: JSON.stringify(e) };
}

function canonP(p: PlayerState): string {
    return JSON.stringify([p.id, p.x, p.y, p.vx, p.vy, p.rotation, p.hp, p.isDead, p.teleportSeq]);
}

function canonO(o: ObjectState): string {
    return JSON.stringify([o.id, o.type, o.x, o.y, o.vx, o.vy, o.rotation, o.radius ?? null]);
}

function canonE(e: GameEvent): string {
    return JSON.stringify(e);
}

function makeInput(patch: Partial<DeltaBuildInput> = {}): DeltaBuildInput {
    return {
        self: makeSelf(),
        centerX: 1000,
        centerY: 1000,
        radius: 1400,
        players: [],
        objects: [],
        events: [],
        tick: 1,
        serverTimeMs: 100,
        ...patch
    };
}

test('RecipientDelta: canSend на границе 65536, baseline удаления пустые, previous меняется только в commitAfterSend', () => {
    const delta = new RecipientDelta();
    assert.equal(MAX_BUFFERED_BYTES, 65_536);
    assert.equal(delta.canSend(0), true);
    assert.equal(delta.canSend(65_536), true);
    assert.equal(delta.canSend(65_537), false);
    assert.equal(delta.needsBaseline, true);

    const p1 = makePlayerState('p1', 1000, 1000);
    const p2 = makePlayerState('p2', 1100, 1000); // виден (100px)
    const pFar = makePlayerState('p3', 5000, 5000); // невиден (>1400px)
    const o1 = makeObjectState('o1', 1200, 1000);
    const oFar = makeObjectState('oFar', 5000, 1000); // невиден (4000px > радиуса 1400)

    const input = makeInput({
        players: [toPlayerEntry(p1), toPlayerEntry(p2), toPlayerEntry(pFar)],
        objects: [toObjectEntry(o1), toObjectEntry(oFar)]
    });
    const built = delta.buildJson(input);
    assert.ok(built !== null);
    assert.equal(built.isBaseline, true);
    assert.equal(delta.needsBaseline, true, 'buildJson сам не сбрасывает needsBaseline до commit');
    assert.equal(delta.prevPlayers.size, 0, 'prevPlayers не изменён до commitAfterSend');
    assert.equal(delta.prevObjects.size, 0);

    const raw = JSON.parse(built.json) as Record<string, unknown>;
    assert.deepEqual(raw.removedPlayers, [], 'на baseline removedPlayers пустой массив');
    assert.deepEqual(raw.removedObjects, [], 'на baseline removedObjects пустой массив');

    const parsed = parseServerMessage(raw);
    assert.ok(parsed !== null && parsed.type === 'snapshot');
    assert.deepEqual(parsed.self, input.self, 'self передаётся целиком');
    assert.deepEqual(
        parsed.players.map((p) => p.id),
        ['p2'],
        'self исключён из players, дальний игрок отфильтрован'
    );
    assert.deepEqual(
        parsed.objects.map((o) => o.id),
        ['o1']
    );

    delta.commitAfterSend(input);
    assert.equal(delta.needsBaseline, false);
    assert.equal(delta.prevPlayers.size, 1);
    assert.equal(delta.prevObjects.size, 1);

    // Неизменный следующий кадр: sparse delta без players/objects, но self всегда полный.
    const sameBuilt = delta.buildJson({ ...input, tick: 2 });
    assert.ok(sameBuilt !== null && sameBuilt.isBaseline === false);
    const sameMsg = parseServerMessage(JSON.parse(sameBuilt.json));
    assert.ok(sameMsg !== null && sameMsg.type === 'snapshot');
    assert.deepEqual(sameMsg.players, []);
    assert.deepEqual(sameMsg.objects, []);
    assert.deepEqual(sameMsg.removedPlayers, []);
    assert.deepEqual(sameMsg.removedObjects, []);
    assert.deepEqual(sameMsg.self, input.self);
    delta.commitAfterSend({ ...input, tick: 2 });

    // Изменился p2, o1 вышел за радиус / удалён -> дельта содержит только changed и removed*, prev* не копит мёртвые ключи.
    const p2Moved = makePlayerState('p2', 1150, 1000, { hp: 70 });
    const oNew = makeObjectState('oNew', 1300, 1000);
    const input3 = makeInput({
        tick: 3,
        players: [toPlayerEntry(p1), toPlayerEntry(p2Moved), toPlayerEntry(pFar)],
        objects: [toObjectEntry(oNew)]
    });
    const delta3Built = delta.buildJson(input3);
    assert.ok(delta3Built !== null);
    const msg3 = parseServerMessage(JSON.parse(delta3Built.json));
    assert.ok(msg3 !== null && msg3.type === 'snapshot' && msg3.baseline === false);
    assert.deepEqual(
        msg3.players.map((p) => p.id),
        ['p2']
    );
    assert.deepEqual(
        msg3.objects.map((o) => o.id),
        ['oNew']
    );
    assert.deepEqual(msg3.removedPlayers, []);
    assert.deepEqual(msg3.removedObjects, ['o1']);

    // До коммита prevObjects ещё содержит старый набор.
    assert.equal(delta.prevObjects.has('o1'), true);
    delta.commitAfterSend(input3);
    assert.equal(delta.prevObjects.has('o1'), false, 'commit удаляет устаревшие ключи из prevObjects');
    assert.equal(delta.prevObjects.has('oNew'), true);
    assert.equal(delta.prevPlayers.size, 1);
    assert.equal(delta.prevObjects.size, 1);
});

test('RecipientDelta: события фильтруются по radius, жертва всегда получает своё playerDamaged, лимиты 1000/256 соблюдаются', () => {
    const delta = new RecipientDelta();
    const events: GameEvent[] = [
        { type: 'playerShot', playerId: 'p2', weaponId: 'rifle', x: 1000 + 1400, y: 1000, angle: 0 }, // ровно на радиусе
        { type: 'playerShot', playerId: 'p2', weaponId: 'rifle', x: 1000 + 1400.5, y: 1000, angle: 0 }, // чуть за радиусом
        { type: 'explosion', id: 'b1', kind: 'barrel', x: 500, y: 500, radius: 500 }, // внутри
        { type: 'explosion', id: 'b2', kind: 'oilTank', x: 5_500, y: 5_500, radius: 500 }, // далеко
        { type: 'playerDamaged', id: 'p1', damage: 25, x: 6_500, y: 6_500 }, // жертва — сам получатель, очень далеко
        { type: 'playerDamaged', id: 'p2', damage: 25, x: 6_500, y: 6_500 } // чужой урон очень далеко
    ];
    delta.collectEvents(events.map(toEventEntry), 1000, 1000, 1400, 'p1');
    assert.equal(delta.pendingEvents.length, 3, 'на радиусе, внутри радиуса и урон самому получателю — 3 события');
    assert.deepEqual(
        delta.pendingEvents.map((e) => (e.type === 'explosion' ? e.id : e.type === 'playerDamaged' ? e.id : 'shot')),
        ['shot', 'b1', 'p1']
    );

    // Отправили baseline -> события ушли один раз и очищены после commitAfterSend.
    const input = makeInput();
    const b1 = delta.buildJson(input);
    assert.ok(b1 !== null);
    const m1 = parseServerMessage(JSON.parse(b1.json));
    assert.ok(m1 !== null && m1.type === 'snapshot' && m1.events.length === 3);
    delta.commitAfterSend(input);
    assert.equal(delta.pendingEvents.length, 0);
    assert.equal(delta.pendingEventJsons.length, 0);

    const b2 = delta.buildJson(input);
    assert.ok(b2 !== null);
    const m2 = parseServerMessage(JSON.parse(b2.json));
    assert.ok(m2 !== null && m2.type === 'snapshot');
    assert.equal(m2.events.length, 0, 'после успешной отправки событие не дублируется');

    // Пропуск по backpressure сбрасывает накопленные события (не доходят после пропуска), previous НЕ трогает.
    delta.prevPlayers.set('p2', 'json-before');
    const prevSnapshot = new Map(delta.prevPlayers);
    delta.collectEvents(
        [toEventEntry({ type: 'explosion', id: 'skipped', kind: 'barrel', x: 1000, y: 1000, radius: 500 })],
        1000,
        1000,
        1400,
        'p1'
    );
    assert.equal(delta.pendingEvents.length, 1);
    delta.markBackpressureSkipped();
    assert.equal(delta.needsBaseline, true);
    assert.equal(delta.pendingEvents.length, 0, 'при backpressure-пропуске pendingEvents сброшены');
    assert.deepEqual(delta.prevPlayers, prevSnapshot, 'previous при skip не тронут');

    // После skip новое событие доставляется в следующем baseline ровно один раз, событие из skipped не воскресает.
    delta.collectEvents(
        [toEventEntry({ type: 'playerDamaged', id: 'p1', damage: 5, x: 1000, y: 1000 })],
        1000,
        1000,
        1400,
        'p1'
    );
    const afterSkipBuilt = delta.buildJson(input);
    assert.ok(afterSkipBuilt !== null && afterSkipBuilt.isBaseline === true);
    const afterSkipMsg = parseServerMessage(JSON.parse(afterSkipBuilt.json));
    assert.ok(afterSkipMsg !== null && afterSkipMsg.type === 'snapshot');
    assert.equal(afterSkipMsg.events.length, 1);
    assert.ok(afterSkipMsg.events[0].type === 'playerDamaged' && afterSkipMsg.events[0].damage === 5);
    delta.commitAfterSend(input);
    assert.equal(delta.prevPlayers.has('p2'), false, 'baseline commit перезаписал previous видимым набором');

    // Потолки памяти: pendingEvents ≤ 1000, а в JSON уходит ≤256 событий (лимит валидатора MAX_EVENTS_PER_SNAPSHOT).
    const many: EventEntry[] = [];
    for (let i = 0; i < 1050; i++) {
        many.push(toEventEntry({ type: 'playerDamaged', id: 'p2', damage: i, x: 1000, y: 1000 }));
    }
    delta.collectEvents(many, 1000, 1000, 1400, 'p1');
    assert.equal(delta.pendingEvents.length, 1000, 'MAX_PENDING_EVENTS = 1000');
    const cappedBuilt = delta.buildJson(input);
    assert.ok(cappedBuilt !== null);
    const cappedMsg = parseServerMessage(JSON.parse(cappedBuilt.json));
    assert.ok(cappedMsg !== null && cappedMsg.type === 'snapshot');
    assert.equal(MAX_EVENTS_PER_SNAPSHOT, 256);
    assert.equal(cappedMsg.events.length, 256, 'валидатор принимает сообщение с урезанными до 256 событиями');

    assert.ok(MAX_OBJECTS_PER_SNAPSHOT >= 1);
});

test('RecipientDelta: лимит объектов в baseline не превышает MAX_OBJECTS_PER_SNAPSHOT и принимается валидатором', () => {
    const delta = new RecipientDelta();
    const objects: ObjectEntry[] = [];
    for (let i = 0; i < MAX_OBJECTS_PER_SNAPSHOT + 50; i++) {
        objects.push(toObjectEntry(makeObjectState(`obj-${i}`, 1000 + (i % 50), 1000)));
    }
    const input = makeInput({ objects });
    const built = delta.buildJson(input);
    assert.ok(built !== null);
    const parsed = parseServerMessage(JSON.parse(built.json));
    assert.ok(parsed !== null && parsed.type === 'snapshot');
    assert.equal(parsed.objects.length, MAX_OBJECTS_PER_SNAPSHOT);
    delta.commitAfterSend(input);
    assert.ok(delta.prevObjects.size <= MAX_OBJECTS_PER_SNAPSHOT);
});

test('RecipientDelta: объекты, срезанные бюджетом кадра, снимаются у клиента через removedObjects и не залипают', () => {
    const delta = new RecipientDelta();
    const objects: ObjectEntry[] = [];
    for (let i = 0; i < MAX_OBJECTS_PER_SNAPSHOT + 30; i++) {
        objects.push(toObjectEntry(makeObjectState(`obj-${i}`, 1000 + (i % 100), 1000)));
    }
    const client = new Map<string, string>();
    const apply = (msg: { objects: ObjectState[]; removedObjects: string[] }) => {
        for (const o of msg.objects) client.set(o.id, canonO(o));
        for (const id of msg.removedObjects) client.delete(id);
    };
    const in1 = makeInput({ objects });
    const b1 = delta.buildJson(in1);
    assert.ok(b1);
    const m1 = parseServerMessage(JSON.parse(b1.json));
    assert.ok(m1 && m1.type === 'snapshot');
    apply(m1);
    assert.equal(client.size, MAX_OBJECTS_PER_SNAPSHOT);
    delta.commitAfterSend(in1);

    // Сдвигаем в начало новые объекты: первые в бюджете теперь другие id, часть прежних 2000 вытеснена.
    const rotated = [...objects.slice(30), ...objects.slice(0, 30)];
    const in2 = makeInput({ objects: rotated, tick: 2 });
    const b2 = delta.buildJson(in2);
    assert.ok(b2);
    const m2 = parseServerMessage(JSON.parse(b2.json));
    assert.ok(m2 && m2.type === 'snapshot');
    apply(m2);
    delta.commitAfterSend(in2);
    assert.equal(delta.prevObjects.size, MAX_OBJECTS_PER_SNAPSHOT);
    assert.equal(client.size, MAX_OBJECTS_PER_SNAPSHOT);
    assert.ok(m2.removedObjects.length > 0, 'вытесненные бюджетом объекты должны быть в removedObjects');
});
test('RecipientDelta: бюджет players не превышает MAX_PLAYERS_PER_SNAPSHOT, выборка стабильна, вытесненные уходят через removedPlayers без призраков', () => {
    const total = MAX_PLAYERS_PER_SNAPSHOT + 40;
    const basePlayers = Array.from({ length: total + 1 }, (_, i) => {
        if (i === 0) return makePlayerState('p1', 1000, 1000); // self получателя
        return makePlayerState(`other-${i}`, 1000 + (i % 20), 1000 + (i % 17));
    });
    const baseEntries = basePlayers.map(toPlayerEntry);

    const clientPlayers = new Map<string, string>();
    const applyAndCommit = (delta: RecipientDelta, input: DeltaBuildInput, label: string): SnapshotMessage => {
        const built = delta.buildJson(input);
        assert.ok(built !== null, `${label}: buildJson не null`);
        const parsed = parseServerMessage(JSON.parse(built.json));
        assert.ok(parsed !== null && parsed.type === 'snapshot', `${label}: снимок проходит parseServerMessage`);
        assert.ok(parsed.players.length <= MAX_PLAYERS_PER_SNAPSHOT, `${label}: players <= потолка`);
        assert.ok(!parsed.players.some((p) => p.id === 'p1'), `${label}: self не попадает в players`);

        if (parsed.baseline) clientPlayers.clear();
        for (const p of parsed.players) clientPlayers.set(p.id, canonP(p));
        for (const id of parsed.removedPlayers) {
            assert.notEqual(id, 'p1');
            clientPlayers.delete(id);
        }
        delta.commitAfterSend(input);

        assert.equal(delta.prevPlayers.size, clientPlayers.size, `${label}: prevPlayers размер равен клиентской Map`);
        assert.ok(delta.prevPlayers.size <= MAX_PLAYERS_PER_SNAPSHOT, `${label}: prevPlayers не выше потолка`);
        for (const [id, val] of clientPlayers) {
            const prevJson = delta.prevPlayers.get(id);
            assert.ok(prevJson !== undefined, `${label}: prevPlayers содержит ${id}`);
            assert.equal(
                canonP(JSON.parse(prevJson) as PlayerState),
                val,
                `${label}: prevPlayers[id] совпадает с клиентом`
            );
        }
        assert.deepEqual([...clientPlayers.keys()].toSorted(), [...delta.prevPlayers.keys()].toSorted());
        return parsed;
    };

    const delta = new RecipientDelta();
    const in1 = makeInput({ players: baseEntries, radius: 1400 });
    const m1 = applyAndCommit(delta, in1, 'baseline');
    assert.equal(m1.baseline, true);
    assert.equal(m1.players.length, MAX_PLAYERS_PER_SNAPSHOT, 'baseline заполняет ровно бюджет первых видимых');
    assert.equal(clientPlayers.size, MAX_PLAYERS_PER_SNAPSHOT);

    // Кадр 2: ротация входного массива — новые id входят в первые по бюджету, часть старых вытесняется бюджетом, но не выходила из radius.
    const rotated = [...baseEntries.slice(41), ...baseEntries.slice(0, 41)];
    const in2 = makeInput({ players: rotated, radius: 1400, tick: 2 });
    const m2 = applyAndCommit(delta, in2, 'rotated delta');
    assert.equal(m2.baseline, false);
    assert.ok(
        m2.removedPlayers.length > 0,
        'вытесненные бюджетом игроки, остававшиеся в radius, пришли в removedPlayers'
    );
    assert.equal(clientPlayers.size, MAX_PLAYERS_PER_SNAPSHOT);

    // Кадр 3: тот же порядок и неизменные состояния — выборка стабильна, ни спама в players, ни вытеснений в removedPlayers.
    const in3 = makeInput({ players: rotated, radius: 1400, tick: 3 });
    const m3 = applyAndCommit(delta, in3, 'stable repeat');
    assert.equal(m3.players.length, 0, 'неизменные выбранные игроки не пересылаются каждый кадр');
    assert.equal(m3.removedPlayers.length, 0, 'при стабильном порядке бюджет не переключает подмножества туда-сюда');

    // Кадр 4: снимаем первые 50 игроков из входа (ушли/погибли) — освободившийся бюджет отдаёт место ранее отсечённым id,
    // и они ДОЛЖНЫ прийти полными объектами в players (раньше их не было в prevPlayers, а не просто отфильтрованы как unchanged).
    const survivors = rotated.slice(50);
    const in4 = makeInput({ players: survivors, radius: 1400, tick: 4 });
    const m4 = applyAndCommit(delta, in4, 'after removing head entries');
    assert.ok(m4.players.length > 0, 'ранее отсечённые бюджетом id прислали свои состояния в players');
    const expectedBudgetIds = survivors
        .filter((e) => e.id !== 'p1')
        .slice(0, MAX_PLAYERS_PER_SNAPSHOT)
        .map((e) => e.id)
        .toSorted();
    assert.deepEqual([...clientPlayers.keys()].toSorted(), expectedBudgetIds);

    // Кадр 5: backpressure skip при неизменном входе — prevPlayers и клиент не расходятся, baseline восстанавливает точное зеркало.
    delta.markBackpressureSkipped();
    const in5 = makeInput({ players: survivors, radius: 1400, tick: 5 });
    const m5 = applyAndCommit(delta, in5, 'post-backpressure baseline');
    assert.equal(m5.baseline, true);
    assert.deepEqual([...clientPlayers.keys()].toSorted(), expectedBudgetIds);
});

test('Свойство дельта ≡ baseline: 200 seed × 100 шагов, модель клиента побитово совпадает с видимостью сервера (<3000мс)', () => {
    const tStart = performance.now();
    const objTypes = ['box', 'barrel', 'oilTank', 'thinWall', 'projectile', 'oilPuddle', 'scorch'] as const;

    let sentCount = 0;
    let skipCount = 0;
    let baselineCount = 0;

    for (let seed = 1; seed <= 200; seed++) {
        const rng = mulberry32(seed * 7919);
        const delta = new RecipientDelta();
        const selfId = 'p0';
        let clientPlayers = new Map<string, string>();
        let clientObjects = new Map<string, string>();

        const playersBase: PlayerState[] = [];
        for (let i = 0; i < 6; i++) {
            playersBase.push(
                makePlayerState(`p${i}`, 1000 + rng() * 4000, 1000 + rng() * 4000, {
                    vx: 10 * i,
                    vy: -5 * i,
                    rotation: i * 0.3
                })
            );
        }
        const objsBase: ObjectState[] = [];
        for (let i = 0; i < 32; i++) {
            const type = objTypes[i % objTypes.length];
            objsBase.push(makeObjectState(`o${i}`, 500 + rng() * 5000, 500 + rng() * 5000, { type }));
        }

        let tick = 0;
        let expectBaseline = true;
        let prevPlayersJsonBeforeSkip = '';
        let prevObjectsJsonBeforeSkip = '';

        for (let s = 0; s < 100; s++) {
            tick++;
            // Перемещения, рождение/смерть (hp/isDead), смена teleportSeq, удаления объектов.
            if (rng() < 0.05) {
                playersBase[Math.floor(rng() * 6)].teleportSeq += 1;
            }
            for (const p of playersBase) {
                if (rng() < 0.6) {
                    p.x = Math.min(6_080, Math.max(64, p.x + (rng() - 0.5) * 400));
                    p.y = Math.min(6_080, Math.max(64, p.y + (rng() - 0.5) * 400));
                    p.hp = Math.floor(rng() * 101);
                    p.isDead = p.hp === 0;
                }
            }
            const objs: ObjectState[] = [];
            for (const base of objsBase) {
                if (rng() < 0.12) continue; // объект временно отсутствует в мире (смерть/удаление)
                const ox = Math.min(6_080, Math.max(64, base.x + (rng() - 0.5) * 150));
                const oy = Math.min(6_080, Math.max(64, base.y + (rng() - 0.5) * 150));
                const o = makeObjectState(base.id, ox, oy, {
                    type: base.type,
                    vx: 3,
                    vy: -2
                });
                if (base.type === 'oilPuddle' || base.type === 'scorch') o.radius = 100 + Math.floor(rng() * 300);
                objs.push(o);
                base.x = o.x;
                base.y = o.y;
            }
            const selfRef = playersBase[0];
            const weaponId = WEAPON_IDS[Math.floor(rng() * 3)];
            const self = makeSelf({
                id: selfId,
                x: Math.round(selfRef.x * 10) / 10,
                y: Math.round(selfRef.y * 10) / 10,
                rotation: selfRef.rotation,
                hp: selfRef.hp,
                isDead: selfRef.isDead,
                teleportSeq: selfRef.teleportSeq,
                weaponId,
                ammo: Math.floor(rng() * (WEAPONS[weaponId].maxAmmo + 1)),
                respawnRemainingMs: selfRef.isDead ? 1000 : 0
            });
            selfRef.x = self.x;
            selfRef.y = self.y;

            const radius = MIN_VIEW_RADIUS + Math.floor(rng() * (MAX_VIEW_RADIUS - MIN_VIEW_RADIUS));
            const centerX = self.x;
            const centerY = self.y;

            const pEntries = playersBase.map(toPlayerEntry);
            const oEntries = objs.map(toObjectEntry);

            const events: GameEvent[] = [];
            if (rng() < 0.5) {
                const victim = rng() < 0.5;
                const farX = centerX + radius + 500 <= 7_000 ? centerX + radius + 500 : centerX - radius - 500;
                const ex = Math.max(-1_000, Math.min(7_100, victim ? farX : centerX + (rng() - 0.5) * radius * 2.4));
                const ey = victim ? centerY : Math.max(-1_000, Math.min(7_100, centerY + (rng() - 0.5) * radius * 2.4));
                events.push({ type: 'playerDamaged', id: victim ? selfId : 'p2', damage: 5, x: ex, y: ey });
            }
            const eventEntries = events.map(toEventEntry);

            const input: DeltaBuildInput = {
                self,
                centerX,
                centerY,
                radius,
                players: pEntries,
                objects: oEntries,
                events: eventEntries,
                tick,
                serverTimeMs: tick * 33.333
            };

            // Ровно порядок GameServer.broadcast: collectEvents -> canSend -> (skip) или buildJson -> commitAfterSend.
            delta.collectEvents(input.events, centerX, centerY, radius, selfId);

            if (rng() < 0.18) {
                prevPlayersJsonBeforeSkip = JSON.stringify([...delta.prevPlayers.entries()]);
                prevObjectsJsonBeforeSkip = JSON.stringify([...delta.prevObjects.entries()]);
                if (delta.canSend(70_000)) throw new Error(`seed=${seed} шаг=${s}: canSend(70000) вернул true`);
                delta.markBackpressureSkipped();
                skipCount++;
                expectBaseline = true;
                if (
                    !delta.needsBaseline ||
                    JSON.stringify([...delta.prevPlayers.entries()]) !== prevPlayersJsonBeforeSkip ||
                    JSON.stringify([...delta.prevObjects.entries()]) !== prevObjectsJsonBeforeSkip
                ) {
                    throw new Error(`seed=${seed} шаг=${s}: skip изменил previous или не выставил needsBaseline`);
                }
                continue;
            }

            const built = delta.buildJson(input);
            if (!built) throw new Error(`seed=${seed} шаг=${s}: buildJson вернул null`);
            if (built.isBaseline !== expectBaseline) {
                throw new Error(`seed=${seed} шаг=${s}: isBaseline=${built.isBaseline}, ожидалось ${expectBaseline}`);
            }

            // Валидатор принимает КАЖДЫЙ отправленный сервером снапшот (baseline и разреженную дельту).
            const msg = parseServerMessage(JSON.parse(built.json));
            if (!msg || msg.type !== 'snapshot') {
                throw new Error(`seed=${seed} шаг=${s}: parseServerMessage отклонил отправленный снапшот`);
            }

            if (msg.baseline) {
                if (msg.removedPlayers.length !== 0 || msg.removedObjects.length !== 0) {
                    throw new Error(`seed=${seed} шаг=${s}: на baseline непустые removed*`);
                }
                clientPlayers = new Map();
                clientObjects = new Map();
                baselineCount++;
            }

            // Правила §7: baseline заменяет Map, иначе upsert + removed*.
            for (const p of msg.players) {
                if (p.id === selfId) throw new Error(`seed=${seed} шаг=${s}: self найден в players`);
                clientPlayers.set(p.id, canonP(p));
            }
            for (const o of msg.objects) clientObjects.set(o.id, canonO(o));
            for (const id of msg.removedPlayers) {
                if (id === selfId) throw new Error(`seed=${seed} шаг=${s}: self найден в removedPlayers`);
                clientPlayers.delete(id);
            }
            for (const id of msg.removedObjects) clientObjects.delete(id);

            // self есть и полный каждый кадр.
            if (JSON.stringify(msg.self) !== JSON.stringify(self)) {
                throw new Error(`seed=${seed} шаг=${s}: self в сообщении не совпадает с серверным self`);
            }

            delta.commitAfterSend(input);

            // Эталонная видимость сервера для этого получателя на момент отправки.
            const r2 = radius * radius;
            const expectedP = new Map<string, string>();
            for (const p of playersBase) {
                if (p.id !== selfId && (p.x - centerX) ** 2 + (p.y - centerY) ** 2 <= r2) {
                    expectedP.set(p.id, canonP(p));
                }
            }
            const expectedO = new Map<string, string>();
            for (const o of objs) {
                if ((o.x - centerX) ** 2 + (o.y - centerY) ** 2 <= r2) expectedO.set(o.id, canonO(o));
            }

            // Точное совпадение множеств id (по размеру и двустороннему членству) и значений полей.
            if (clientPlayers.size !== expectedP.size || clientObjects.size !== expectedO.size) {
                throw new Error(
                    `seed=${seed} шаг=${s}: размеры клиента ${clientPlayers.size}/${clientObjects.size} != сервера ${expectedP.size}/${expectedO.size}`
                );
            }
            for (const [id, val] of expectedP) {
                if (clientPlayers.get(id) !== val) throw new Error(`seed=${seed} шаг=${s}: игрок ${id} отличается`);
            }
            for (const id of clientPlayers.keys()) {
                if (!expectedP.has(id)) throw new Error(`seed=${seed} шаг=${s}: лишний игрок ${id} в модели клиента`);
            }
            for (const [id, val] of expectedO) {
                if (clientObjects.get(id) !== val) throw new Error(`seed=${seed} шаг=${s}: объект ${id} отличается`);
            }
            for (const id of clientObjects.keys()) {
                if (!expectedO.has(id)) throw new Error(`seed=${seed} шаг=${s}: лишний объект ${id} в модели клиента`);
            }

            // Инвариант памяти previous: размер prev* не превышает размер отправленного видимого набора.
            if (delta.prevPlayers.size > expectedP.size || delta.prevObjects.size > expectedO.size) {
                throw new Error(`seed=${seed} шаг=${s}: prev* накопил мёртвые ключи`);
            }
            if (delta.needsBaseline) throw new Error(`seed=${seed} шаг=${s}: needsBaseline не сброшен после commit`);

            const expectedEventStrs = events
                .filter((e) => {
                    const isVictim = e.type === 'playerDamaged' && e.id === selfId;
                    const dist = Math.hypot(e.x - centerX, e.y - centerY);
                    return isVictim || dist <= radius;
                })
                .map(canonE)
                .toSorted();
            const gotEventStrs = msg.events.map(canonE).toSorted();
            if (JSON.stringify(expectedEventStrs) !== JSON.stringify(gotEventStrs)) {
                throw new Error(`seed=${seed} шаг=${s}: набор доставленных событий не совпал с видимыми`);
            }

            sentCount++;
            expectBaseline = false;
        }
    }

    const elapsed = performance.now() - tStart;
    assert.equal(sentCount + skipCount, 200 * 100, 'сыграно ровно 200×100 шагов симуляции');
    assert.equal(baselineCount > 0, true);
    assert.ok(sentCount > 15_000 && skipCount > 0, 'достаточно и обычных отправок, и backpressure-пропусков');
    assert.ok(elapsed < 3000, `property-тест 200×100 занял ${elapsed.toFixed(0)} мс (ожидалось < 3000)`);
});

function applySnapshotToClient(
    msg: SnapshotMessage,
    clientObjects: Map<string, string>,
    clientPlayers: Map<string, string>
): void {
    if (msg.baseline) {
        clientObjects.clear();
        clientPlayers.clear();
    }
    for (const o of msg.objects) clientObjects.set(o.id, canonO(o));
    for (const p of msg.players) clientPlayers.set(p.id, canonP(p));
    for (const id of msg.removedObjects) clientObjects.delete(id);
    for (const id of msg.removedPlayers) clientPlayers.delete(id);
}

test('RecipientDelta при меняющемся viewRadius: рост доставляет дальние объекты дельтой, сужение удаляет без призраков, повторный рост возвращает', () => {
    assert.ok(MAX_VIEW_RADIUS > 6000, `ожидается поднятый потолок MAX_VIEW_RADIUS, получено ${MAX_VIEW_RADIUS}`);
    const delta = new RecipientDelta();
    const cx = 3072;
    const cy = 3072;
    const self = makeSelf({ id: 'p1', x: cx, y: cy });
    const players = [
        makePlayerState('p1', cx, cy),
        makePlayerState('nearP', cx + 900, cy),
        makePlayerState('midP', cx + 2400, cy + 2200), // ~3255 px (> старого потолка 2900)
        makePlayerState('farP', cx + 4050, cy - 4050) // ~5728 px, координаты внутри [-1024, 7168] валидатора
    ].map(toPlayerEntry);
    const objects = [
        makeObjectState('nearO', cx + 800, cy),
        makeObjectState('midO1', cx - 2350, cy + 2250), // ~3258 px
        makeObjectState('midO2', cx + 3300, cy - 300), // ~3313 px
        makeObjectState('farO', cx - 4050, cy + 4050) // ~5728 px
    ].map(toObjectEntry);

    const clientObjects = new Map<string, string>();
    const clientPlayers = new Map<string, string>();
    let tick = 0;

    const buildRadiusInput = (radius: number): DeltaBuildInput => {
        tick += 1;
        return {
            self,
            centerX: cx,
            centerY: cy,
            radius,
            players,
            objects,
            events: [],
            tick,
            serverTimeMs: tick * (1000 / 30)
        };
    };

    const assertExactMirror = (radius: number, label: string): void => {
        const r2 = radius * radius;
        const expectedO = new Set(objects.filter((o) => (o.x - cx) ** 2 + (o.y - cy) ** 2 <= r2).map((o) => o.id));
        const expectedP = new Set(
            players.filter((p) => p.id !== 'p1' && (p.x - cx) ** 2 + (p.y - cy) ** 2 <= r2).map((p) => p.id)
        );
        assert.deepEqual([...clientObjects.keys()].toSorted(), [...expectedO].toSorted(), `${label}: clientObjects`);
        assert.deepEqual([...clientPlayers.keys()].toSorted(), [...expectedP].toSorted(), `${label}: clientPlayers`);
        assert.equal(delta.prevObjects.size, expectedO.size, `${label}: prevObjects не содержит мёртвых ключей`);
        assert.equal(delta.prevPlayers.size, expectedP.size, `${label}: prevPlayers не содержит мёртвых ключей`);
        assert.equal(delta.needsBaseline, false, `${label}: needsBaseline сброшен`);
    };

    const narrow = MIN_VIEW_RADIUS;
    const mid = 4800;
    const wide = MAX_VIEW_RADIUS;

    // Стартовый узкий радиус: первый кадр — baseline.
    const input0 = buildRadiusInput(narrow);
    const first = delta.buildJson(input0);
    assert.ok(first && first.isBaseline);
    const m0 = parseServerMessage(JSON.parse(first.json));
    assert.ok(m0 && m0.type === 'snapshot');
    applySnapshotToClient(m0, clientObjects, clientPlayers);
    delta.commitAfterSend(input0);
    assertExactMirror(narrow, 'initial narrow');

    // buildJson без commitAfterSend не мутирует prev* и повторяет один и тот же кадр.
    const beforeCommitPrev = JSON.stringify([...delta.prevObjects.entries()]);
    const inputGrow = buildRadiusInput(mid);
    const b1 = delta.buildJson(inputGrow);
    const b2 = delta.buildJson(inputGrow);
    assert.ok(b1 && b2);
    assert.equal(b1.json, b2.json);
    assert.equal(b1.isBaseline, false, 'рост радиуса не требует baseline');
    assert.equal(
        JSON.stringify([...delta.prevObjects.entries()]),
        beforeCommitPrev,
        'prevObjects меняется только в commitAfterSend'
    );

    // Применяем b1 как клиент и коммитим: ранее скрытые mid-объекты (>2900 px) пришли обычной дельтой.
    const mGrow = parseServerMessage(JSON.parse(b1.json));
    assert.ok(mGrow && mGrow.type === 'snapshot' && !mGrow.baseline);
    assert.ok(mGrow.objects.some((o) => o.id === 'midO1') && mGrow.objects.some((o) => o.id === 'midO2'));
    assert.ok(mGrow.players.some((p) => p.id === 'midP'));
    applySnapshotToClient(mGrow, clientObjects, clientPlayers);
    delta.commitAfterSend(inputGrow);
    assertExactMirror(mid, 'после роста до mid дельтой');

    // Стабильный следующий кадр на том же радиусе: никаких повторных объектов/removed.
    const steadyInput = buildRadiusInput(mid);
    const steadyBuilt = delta.buildJson(steadyInput);
    assert.ok(steadyBuilt);
    const steady = parseServerMessage(JSON.parse(steadyBuilt.json));
    assert.ok(steady && steady.type === 'snapshot');
    assert.equal(steady.baseline, false);
    assert.equal(steady.objects.length, 0);
    assert.equal(steady.players.length, 0);
    assert.equal(steady.removedObjects.length, 0);
    assert.equal(steady.removedPlayers.length, 0);
    applySnapshotToClient(steady, clientObjects, clientPlayers);
    delta.commitAfterSend(steadyInput);

    // Сужение до 1400 без baseline: вышедшие объекты и игроки приходят в removed* и исчезают у клиента.
    const shrinkInput = buildRadiusInput(narrow);
    const shrinkBuilt = delta.buildJson(shrinkInput);
    assert.ok(shrinkBuilt && !shrinkBuilt.isBaseline);
    const shrunk = parseServerMessage(JSON.parse(shrinkBuilt.json));
    assert.ok(shrunk && shrunk.type === 'snapshot' && !shrunk.baseline);
    assert.ok(shrunk.removedObjects.includes('midO1') && shrunk.removedObjects.includes('midO2'));
    assert.ok(shrunk.removedPlayers.includes('midP'));
    applySnapshotToClient(shrunk, clientObjects, clientPlayers);
    delta.commitAfterSend(shrinkInput);
    assertExactMirror(narrow, 'после сужения до narrow (нет призраков)');

    // Повторный рост до wide возвращает все ранее скрытые объекты (mid и far, дальше 2900) дельтой.
    const regrowInput = buildRadiusInput(wide);
    const regrowBuilt = delta.buildJson(regrowInput);
    assert.ok(regrowBuilt && !regrowBuilt.isBaseline);
    const regrown = parseServerMessage(JSON.parse(regrowBuilt.json));
    assert.ok(regrown && regrown.type === 'snapshot' && !regrown.baseline);
    for (const id of ['midO1', 'midO2', 'farO']) {
        assert.ok(
            regrown.objects.some((o) => o.id === id),
            `${id} должен вернуться при повторном росте`
        );
    }
    assert.ok(regrown.players.some((p) => p.id === 'farP'));
    applySnapshotToClient(regrown, clientObjects, clientPlayers);
    delta.commitAfterSend(regrowInput);
    assertExactMirror(wide, 'после повторного роста до wide');
});

test('RecipientDelta: смена viewRadius во время backpressure-пропуска и needsBaseline даёт точный baseline без призраков и старых событий', () => {
    const delta = new RecipientDelta();
    const cx = 3000;
    const cy = 3000;
    const self = makeSelf({ id: 'p1', x: cx, y: cy });
    const objects = [
        makeObjectState('nearO', cx + 500, cy),
        makeObjectState('farO', cx + 3800, cy) // 3800 px: виден только на широком радиусе
    ].map(toObjectEntry);
    const farEvent: GameEvent = {
        type: 'playerShot',
        playerId: 'farP',
        weaponId: 'rifle',
        x: cx + 3800,
        y: cy,
        angle: 0
    };
    const selfHit: GameEvent = { type: 'playerDamaged', id: 'p1', damage: 10, x: cx, y: cy };

    const clientObjects = new Map<string, string>();
    const clientPlayers = new Map<string, string>();
    let tick = 0;

    const runSend = (radius: number): SnapshotMessage => {
        tick += 1;
        const input: DeltaBuildInput = {
            self,
            centerX: cx,
            centerY: cy,
            radius,
            players: [],
            objects,
            events: [],
            tick,
            serverTimeMs: tick * 33.3
        };
        assert.equal(delta.canSend(0), true);
        const built = delta.buildJson(input);
        assert.ok(built);
        const msg = parseServerMessage(JSON.parse(built.json));
        assert.ok(msg && msg.type === 'snapshot');
        applySnapshotToClient(msg, clientObjects, clientPlayers);
        delta.commitAfterSend(input);
        return msg;
    };

    // Накапливаем широкое состояние.
    delta.collectEvents([toEventEntry(farEvent)], cx, cy, 5200, 'p1');
    runSend(5200);
    assert.ok(clientObjects.has('farO'), 'на широком радиусе farO виден');
    assert.equal(delta.prevObjects.size, 2);

    // Сужаем радиус до 1400 в момент перегруза буфера: кадр пропускается, previous НЕ трогается, needsBaseline = true.
    delta.collectEvents([toEventEntry(farEvent), toEventEntry(selfHit)], cx, cy, 1400, 'p1');
    assert.equal(delta.canSend(MAX_BUFFERED_BYTES + 1), false);
    delta.markBackpressureSkipped();
    assert.equal(delta.needsBaseline, true);
    assert.equal(delta.prevObjects.size, 2, 'при backpressure prevObjects не меняется');
    assert.ok(delta.prevObjects.has('farO'), 'старый ключ farO остаётся в prevObjects до следующего успешного send');
    assert.equal(delta.pendingEvents.length, 0, 'старые события сброшены при backpressure');
    assert.equal(delta.pendingEventJsons.length, 0);

    // Baseline на узком радиусе обязан вычистить farO без призраков и прийти с пустыми removed* и старыми событиями.
    const recoverNarrow = runSend(1400);
    assert.equal(recoverNarrow.baseline, true);
    assert.deepEqual(recoverNarrow.removedObjects, []);
    assert.deepEqual(recoverNarrow.removedPlayers, []);
    assert.deepEqual(
        [...clientObjects.keys()],
        ['nearO'],
        'baseline на узком радиусе вычищает дальние объекты без призраков'
    );
    assert.equal(delta.prevObjects.size, 1);
    assert.equal(delta.prevObjects.has('farO'), false);

    // События фильтруются текущим радиусом: событие на 3800 px не попадает при 1400, попадает при 5200.
    delta.collectEvents([toEventEntry(farEvent), toEventEntry(selfHit)], cx, cy, 1400, 'p1');
    const narrowEv = runSend(1400);
    assert.ok(!narrowEv.events.some((e) => e.type === 'playerShot'), 'playerShot на 3800 px вне радиуса 1400');
    assert.ok(
        narrowEv.events.some((e) => e.type === 'playerDamaged' && e.id === 'p1'),
        'собственный playerDamaged доходит всегда'
    );

    // Сужение во время ещё одного backpressure-пропуска с широкого радиуса -> baseline на широком радиусе восстанавливает полный набор.
    delta.collectEvents([toEventEntry(farEvent)], cx, cy, 5200, 'p1');
    const wideEv = runSend(5200);
    assert.ok(
        wideEv.events.some((e) => e.type === 'playerShot'),
        'playerShot на 3800 px виден в радиусе 5200'
    );
    assert.ok(clientObjects.has('farO') && clientObjects.has('nearO') && clientObjects.size === 2);

    delta.markBackpressureSkipped();
    assert.equal(delta.needsBaseline, true);
    const wideBaseline = runSend(5200);
    assert.equal(wideBaseline.baseline, true);
    assert.deepEqual([...clientObjects.keys()].toSorted(), ['farO', 'nearO'].toSorted());
    assert.equal(delta.prevObjects.size, 2);
});
