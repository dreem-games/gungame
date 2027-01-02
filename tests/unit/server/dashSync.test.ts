import assert from 'node:assert/strict';
import test from 'node:test';

import {
    DASH_COOLDOWN_MS,
    DASH_DURATION_MS,
    DASH_STAMINA_COST,
    STEP_MS,
    STEP_SECONDS,
    WORLD_SIZE
} from '../../../shared/constants.ts';
import { LocalHeroPredictor } from '../../../shared/predictor.ts';
import { PROTOCOL_VERSION, type SelfState } from '../../../shared/protocol.ts';
import { parseClientCommand, parseServerMessage } from '../../../shared/validators.ts';

import { baseInput, makeCleanWorld, placePlayer } from './worldTestUtils.ts';

type DashWire = { seq: number; remainingMs: number; cooldownMs: number };

function readDash(self: SelfState): DashWire | undefined {
    return (self as unknown as { dash?: DashWire }).dash;
}

function readTickAck(player: object): unknown {
    return (player as Record<string, unknown>).tickAckInputSeq;
}

function snapshotWithSelf(self: unknown, players: unknown[] = []): Record<string, unknown> {
    return {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: true,
        tick: 10,
        serverTimeMs: 1000,
        self,
        players,
        objects: [],
        removedPlayers: [],
        removedObjects: [],
        events: []
    };
}

test('self.dash: сервер передаёт seq принятого дэша и таймеры только в кулдауне, вне кулдауна self снова 16 ключей', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'd1', 3000, 3000);
    const idleSelf = w.buildSelfState(p, 0);
    assert.equal(readDash(idleSelf), undefined);
    assert.equal(Object.keys(idleSelf).length, 16);

    w.applyInput(p, baseInput({ seq: 42, moveX: 1, moveY: 0, dash: true }));
    w.step(STEP_SECONDS, 1000);
    const startSelf = w.buildSelfState(p, w.lastNowMs);
    const dash = readDash(startSelf);
    assert.ok(dash !== undefined, 'во время кулдауна self.dash присутствует');
    assert.equal(dash.seq, 42, 'seq соответствует input, начавшему этот серверный дэш');
    assert.ok(dash.cooldownMs > 0 && dash.cooldownMs <= DASH_COOLDOWN_MS, `cooldownMs=${dash.cooldownMs}`);
    assert.ok(
        dash.remainingMs > 0 && dash.remainingMs < DASH_DURATION_MS,
        `после стартового тика уже пройден 1 шаг движения, остаток движения ${dash.remainingMs} < ${DASH_DURATION_MS}`
    );

    const parsed = parseServerMessage(snapshotWithSelf(startSelf));
    assert.ok(parsed !== null && parsed.type === 'snapshot');
    assert.deepEqual(readDash(parsed.self), dash, 'опциональное dash проходит валидатор и снимок');
    assert.equal(Object.keys(parsed.self).length, 17, '16 базовых ключей + dash');

    // After 15 ticks dash movement is over but cooldown remains: remainingMs = 0 (do not extrapolate 3000 px/s further).
    for (let k = 0; k < 14; k++) w.step(STEP_SECONDS, 1000 + (k + 1) * STEP_MS);
    assert.ok(
        Math.abs(p.body.position.x - 3000 - 750) < 2,
        `после 15 тиков движения дэш прошёл ~750 px, фактически ${(p.body.position.x - 3000).toFixed(1)}`
    );
    const endMotionSelf = w.buildSelfState(p, w.lastNowMs);
    const endDash = readDash(endMotionSelf);
    assert.ok(endDash !== undefined);
    assert.equal(endDash.remainingMs, 0, 'на последнем тике движения остаток движения = 0 при сохранённом кулдауне');
    assert.ok(endDash.cooldownMs > 0);

    // After cooldown expires the key is omitted again and self returns to exactly 16 keys.
    for (let k = 0; k < 50; k++) w.step(STEP_SECONDS, w.lastNowMs + STEP_MS);
    const afterCdSelf = w.buildSelfState(p, w.lastNowMs);
    assert.equal(readDash(afterCdSelf), undefined);
    assert.equal(Object.keys(afterCdSelf).length, 16);
});

test('parseServerMessage: валидация self.dash (строгие типы/границы, срезание лишних ключей, players[] не получают dash)', () => {
    const wVal = makeCleanWorld(7);
    const baseSelf = wVal.buildSelfState(placePlayer(wVal, 'x', 3000, 3000), 0);
    const validDash = { seq: 5, remainingMs: 120, cooldownMs: 600 };

    const okExtra = parseServerMessage(snapshotWithSelf({ ...baseSelf, dash: { ...validDash, hack: true } }));
    assert.ok(okExtra !== null && okExtra.type === 'snapshot');
    assert.deepEqual(readDash(okExtra.self), validDash, 'лишние ключи внутри dash срезаются');

    const okZeroSeq = parseServerMessage(snapshotWithSelf({ ...baseSelf, dash: { ...validDash, seq: 0 } }));
    assert.ok(
        okZeroSeq !== null && okZeroSeq.type === 'snapshot',
        'input.seq=0 разрешён протоколом — self.dash.seq=0 тоже валиден'
    );
    assert.equal(readDash(okZeroSeq.self)?.seq, 0);

    const badValues: unknown[] = [
        'dash',
        null,
        { ...validDash, seq: -1 },
        { ...validDash, seq: 1.5 },
        { ...validDash, seq: '5' },
        { ...validDash, remainingMs: -1 },
        { ...validDash, remainingMs: Number.NaN },
        { ...validDash, remainingMs: DASH_DURATION_MS + 100 },
        { ...validDash, cooldownMs: 0 },
        { ...validDash, cooldownMs: -5 },
        { ...validDash, cooldownMs: DASH_COOLDOWN_MS + 100 },
        { ...validDash, cooldownMs: Number.POSITIVE_INFINITY }
    ];
    for (const dash of badValues) {
        assert.equal(
            parseServerMessage(snapshotWithSelf({ ...baseSelf, dash })),
            null,
            `должен отклонять dash=${JSON.stringify(dash)}`
        );
    }

    const playerEntry = { ...baseSelf, stamina: undefined, dash: validDash };
    delete (playerEntry as Record<string, unknown>).stamina;
    const parsedPlayers = parseServerMessage(snapshotWithSelf(baseSelf, [playerEntry]));
    assert.ok(parsedPlayers !== null && parsedPlayers.type === 'snapshot');
    assert.equal('dash' in (parsedPlayers.players[0] ?? {}), false, 'PlayerState в players не получает поле dash');
});

test('Дэш и стамина: ровно 30 стамины при зажатом Shift — сервер и предиктор стартуют одинаково и списывают ровно 30', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'edge', 3000, 3000);
    p.stamina = DASH_STAMINA_COST; // exactly 30: predictor spends 30 before stamina step; old server spent 20/60 before checking
    w.applyInput(p, baseInput({ seq: 1, moveX: 1, moveY: 0, running: true, dash: true }));
    w.step(STEP_SECONDS, 1000);

    const pred = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
    pred.snapTo(3000, 3000);
    pred.localStamina = DASH_STAMINA_COST;
    const predStarted = pred.advance(STEP_SECONDS, { x: 1, y: 0 }, true, 0, [], WORLD_SIZE, true, true);

    assert.equal(predStarted, true, 'предиктор стартует дэш при ровно 30 стамины');
    assert.equal(
        p.dashUntilMs,
        1000 + DASH_DURATION_MS,
        'сервер также стартует дэш при ровно 30 стамины (без предварительного сжигания бега)'
    );
    assert.ok(
        Math.abs(p.stamina - pred.localStamina) < 1e-6,
        `стамина сервера ${p.stamina} совпадает с предиктором ${pred.localStamina}`
    );
});

test('Направление дэша берётся из пакета дэша, а не из следующего input, пришедшего до тика (движение и прицел)', () => {
    // Packet 1: dash right; packet 2 before the same tick: move left.
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'dir1', 3000, 3000);
    const x0 = p.body.position.x;
    w.applyInput(p, baseInput({ seq: 1, moveX: 1, moveY: 0, aimAngle: 0, dash: true }));
    w.applyInput(p, baseInput({ seq: 2, moveX: -1, moveY: 0, aimAngle: Math.PI, dash: false }));
    w.step(STEP_SECONDS, 1000);
    assert.equal(
        (p as unknown as { dashQueued: unknown }).dashQueued,
        null,
        'очередь рывка потреблена ровно одним тиком'
    );
    for (let k = 1; k <= 14; k++) w.step(STEP_SECONDS, 1000 + k * STEP_MS);
    assert.ok(
        p.body.position.x - x0 > 700,
        `серверный дэш должен идти вправо по пакету дэша (~+750 px), фактически сдвиг ${(p.body.position.x - x0).toFixed(1)}`
    );

    // Standing still: dash packet with aimAngle = π/2 (+Y), followed by input changing aimAngle to 0 (+X) before the tick.
    const w2 = makeCleanWorld(7);
    const p2 = placePlayer(w2, 'dir2', 3000, 3000);
    const x2 = p2.body.position.x,
        y2 = p2.body.position.y;
    w2.applyInput(p2, baseInput({ seq: 1, moveX: 0, moveY: 0, aimAngle: Math.PI / 2, dash: true }));
    w2.applyInput(p2, baseInput({ seq: 2, moveX: 0, moveY: 0, aimAngle: 0, dash: false }));
    for (let k = 0; k < 15; k++) w2.step(STEP_SECONDS, 1000 + k * STEP_MS);
    assert.ok(
        p2.body.position.y - y2 > 700,
        `дэш стоя должен идти по углу пакета дэша (+Y), dy=${(p2.body.position.y - y2).toFixed(1)}`
    );
    assert.ok(
        Math.abs(p2.body.position.x - x2) < 10,
        `поздняя смена прицела не должна уводить уже начатый дэш по X (dx=${(p2.body.position.x - x2).toFixed(1)})`
    );

    // A dash rejected by cooldown leaves the last accepted dash seq in self.dash unchanged and clears the queue.
    const w3 = makeCleanWorld(7);
    const p3 = placePlayer(w3, 'cd', 3000, 3000);
    w3.applyInput(p3, baseInput({ seq: 10, moveX: 1, moveY: 0, dash: true }));
    w3.step(STEP_SECONDS, 1000);
    w3.applyInput(p3, baseInput({ seq: 11, moveX: -1, moveY: 0, dash: true }));
    w3.step(STEP_SECONDS, 1000 + STEP_MS);
    assert.equal((p3 as unknown as { dashQueued: unknown }).dashQueued, null);
    assert.equal(
        readDash(w3.buildSelfState(p3, w3.lastNowMs))?.seq,
        10,
        'self.dash.seq остаётся seq последнего принятого дэша'
    );
});

test('tickAckInputSeq: продвигается только после завершённого тика симуляции и сбрасывается при смене связи', () => {
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'ack1', 3000, 3000);
    assert.equal(readTickAck(p), -1, 'изначально обработанного тиком ввода нет (-1)');

    w.applyInput(p, baseInput({ seq: 77, moveX: 1, moveY: 0, dash: true }));
    assert.equal(p.lastInputSeq, 77);
    assert.equal(
        readTickAck(p),
        -1,
        'applyInput ещё не выполнен в тике: tickAckInputSeq не должен опережать симуляцию'
    );

    w.step(STEP_SECONDS, 1000);
    assert.equal(readTickAck(p), 77, 'после завершённого тика tickAckInputSeq равен применённому seq');
    assert.equal(
        readDash(w.buildSelfState(p, w.lastNowMs))?.seq,
        77,
        'self в момент tickAckInputSeq=77 уже отражает старт дэша seq=77'
    );

    w.setConnected(p, false);
    assert.equal(readTickAck(p), -1, 'при офлайне tickAckInputSeq сброшен');
    assert.equal((p as unknown as { dashQueued: unknown }).dashQueued, null, 'при офлайне очередь рывка очищена');

    // A dash queued before reconnect's setConnected(true) must not survive the session/socket change.
    const w2 = makeCleanWorld(7);
    const p2 = placePlayer(w2, 'ack2', 3000, 3000);
    w2.setConnected(p2, true);
    w2.applyInput(p2, baseInput({ seq: 5, dash: true }));
    assert.notEqual((p2 as unknown as { dashQueued: unknown }).dashQueued, null, 'очередь дэша поставлена');
    w2.setConnected(p2, true);
    assert.equal(
        (p2 as unknown as { dashQueued: unknown }).dashQueued,
        null,
        'setConnected(true) очищает очередь прежнего сокета'
    );
    w2.step(STEP_SECONDS, 2000);
    assert.equal(p2.dashUntilMs, 0, 'старый дэш не стартует после повторного setConnected(true)');
});

test('input.seq=0 с dash проходит полный путь parseClientCommand → World → self.dash → parseServerMessage без отклонения', () => {
    const wire = parseClientCommand({
        v: PROTOCOL_VERSION,
        type: 'input',
        seq: 0,
        moveX: 1,
        moveY: 0,
        aimAngle: 0,
        running: false,
        trigger: false,
        dash: true
    });
    assert.ok(wire.ok && wire.command.type === 'input', 'parseClientCommand принимает input.seq=0');
    const c = wire.command;
    const w = makeCleanWorld(7);
    const p = placePlayer(w, 'zero', 3000, 3000);
    w.applyInput(p, {
        seq: c.seq,
        moveX: c.moveX,
        moveY: c.moveY,
        aimAngle: c.aimAngle,
        running: c.running,
        trigger: c.trigger,
        dash: c.dash
    });
    w.step(STEP_SECONDS, 1000);
    const self = w.buildSelfState(p, w.lastNowMs);
    const parsed = parseServerMessage(snapshotWithSelf(self));
    assert.ok(parsed !== null && parsed.type === 'snapshot', 'снимок с self.dash.seq=0 принимается валидатором');
    assert.equal(readDash(parsed.self)?.seq, 0);
});
