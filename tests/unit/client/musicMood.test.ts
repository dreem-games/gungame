import assert from 'node:assert/strict';
import test from 'node:test';

import { BOSS_ID, RUN_SPEED, STAMINA_MAX } from '../../../shared/constants.ts';
import type { GameEvent } from '../../../shared/protocol.ts';
import type { MusicMoodInput, MusicMoodState, MusicThreat } from '../../../src/view/musicMood.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const music = await loadSrcModule<typeof import('../../../src/view/musicMood.ts')>('src/view/musicMood.ts');

function makeInput(patch: Partial<MusicMoodInput> = {}): MusicMoodInput {
    return {
        ready: true,
        isDead: false,
        hp: 100,
        stamina: STAMINA_MAX,
        speed: 0,
        running: false,
        trigger: false,
        dashStarted: false,
        nearbyThreat: 0,
        eventPeak: 0,
        dtMs: 100,
        ...patch
    };
}

function runSteps(initial: MusicMoodState, input: MusicMoodInput, steps: number, dtMs = input.dtMs): MusicMoodState {
    let state = initial;
    for (let i = 0; i < steps; i++) state = music.stepMusicMood(state, { ...input, dtMs });
    return state;
}

function shot(playerId: string, x = 0, y = 0): GameEvent {
    return { type: 'playerShot', playerId, weaponId: 'assaultRifle', x, y, angle: 0 };
}

function damaged(id: string, x = 0, y = 0): GameEvent {
    return { type: 'playerDamaged', id, damage: 20, x, y };
}

function explosionAt(x: number): GameEvent {
    return { type: 'explosion', id: `e-${x}`, kind: 'barrel', x, y: 0, radius: 200 };
}

function peakOf(events: readonly GameEvent[], patch: Partial<Parameters<typeof music.computeMusicEventPeak>[0]> = {}) {
    return music.computeMusicEventPeak({
        events,
        heroPos: { x: 0, y: 0 },
        selfId: 'p1',
        ready: true,
        isDead: false,
        ...patch
    });
}

test('initialMusicMood: начальное состояние тихое и независимое между вызовами', () => {
    const a = music.initialMusicMood();
    const b = music.initialMusicMood();
    assert.deepEqual(a, { adrenaline: 0, fatigue: 0, lowHp: 0, master: 0, impulse: 0 });
    assert.notEqual(a, b);
});

test('stepMusicMood: здоровый неподвижный герой плавно включает только master', () => {
    const state = runSteps(music.initialMusicMood(), makeInput({ dtMs: 50 }), 100);
    assert.ok(state.master > 0.99, `master=${state.master}`);
    assert.ok(state.master <= 1);
    assert.equal(state.adrenaline, 0);
    assert.equal(state.fatigue, 0);
    assert.equal(state.lowHp, 0);
    assert.equal(state.impulse, 0);
});

test('stepMusicMood: низкий HP плавно поднимает сердцебиение по порогам 60/35/10', () => {
    const at60 = runSteps(music.initialMusicMood(), makeInput({ hp: 60 }), 50);
    assert.ok(at60.lowHp < 1e-9, `lowHp(60)=${at60.lowHp}`);

    const at35 = runSteps(music.initialMusicMood(), makeInput({ hp: 35 }), 100);
    assert.ok(Math.abs(at35.lowHp - 0.5) < 1e-6, `lowHp(35)=${at35.lowHp}`);

    const at10 = runSteps(music.initialMusicMood(), makeInput({ hp: 10 }), 100);
    assert.ok(Math.abs(at10.lowHp - 1) < 1e-6, `lowHp(10)=${at10.lowHp}`);
});

test('stepMusicMood: усталость зависит от серверной стамины и плавно восстанавливается', () => {
    const full = runSteps(music.initialMusicMood(), makeInput({ stamina: STAMINA_MAX }), 50);
    assert.ok(full.fatigue < 1e-9);
    const half = runSteps(music.initialMusicMood(), makeInput({ stamina: 50 }), 100);
    assert.ok(Math.abs(half.fatigue - 0.5) < 1e-6, `fatigue(50)=${half.fatigue}`);
    const empty = runSteps(music.initialMusicMood(), makeInput({ stamina: 0 }), 100);
    assert.ok(Math.abs(empty.fatigue - 1) < 1e-6, `fatigue(0)=${empty.fatigue}`);

    const recovered = runSteps(empty, makeInput({ stamina: STAMINA_MAX }), 100);
    assert.ok(recovered.fatigue < 0.01, `recovered fatigue=${recovered.fatigue}`);
});

test('stepMusicMood: бег требует фактического движения, а не только зажатой клавиши', () => {
    const stuckAtWall = runSteps(music.initialMusicMood(), makeInput({ running: true, speed: 0 }), 30);
    assert.equal(stuckAtWall.adrenaline, 0);

    const moving = runSteps(music.initialMusicMood(), makeInput({ running: true, speed: RUN_SPEED }), 30);
    assert.ok(moving.adrenaline > 0.1, `adrenaline бега=${moving.adrenaline}`);
});

test('stepMusicMood: trigger даёт слабый фон, dashStarted — выраженный импульс', () => {
    const triggerOnly = runSteps(music.initialMusicMood(), makeInput({ trigger: true }), 5);
    const dashStep = music.stepMusicMood(music.initialMusicMood(), makeInput({ dashStarted: true }));
    assert.ok(dashStep.impulse >= 0.65);
    assert.ok(
        dashStep.adrenaline > triggerOnly.adrenaline * 2,
        `dash=${dashStep.adrenaline}, trigger=${triggerOnly.adrenaline}`
    );

    const afterDash = music.stepMusicMood(dashStep, makeInput({ dashStarted: false }));
    assert.ok(afterDash.impulse < dashStep.impulse, 'импульс дэша затухает без нового дэша');
    assert.ok(afterDash.impulse > 0.5, 'но не падает мгновенно за 100 мс');
});

test('computeMusicEventPeak: свой выстрел, чужой, босс и затухание по дистанции', () => {
    assert.ok(Math.abs(peakOf([shot('p1')]) - 0.44) < 1e-12);
    assert.ok(Math.abs(peakOf([shot('p2')]) - 0.58) < 1e-12);
    assert.ok(Math.abs(peakOf([shot(BOSS_ID)]) - 0.72) < 1e-12);
    assert.equal(peakOf([shot('p2', 1100, 0)]), 0.58 * 0.5 * 0.5);
    assert.equal(peakOf([shot('p2', 2200, 0)]), 0);
    assert.equal(peakOf([shot('p2', 5000, 5000)]), 0);
});

test('computeMusicEventPeak: взрыв затухает по computeExplosionFeedback', () => {
    assert.ok(Math.abs(peakOf([explosionAt(0)]) - 0.9) < 1e-12);
    assert.ok(Math.abs(peakOf([explosionAt(1250)]) - 0.225) < 1e-12);
    assert.equal(peakOf([explosionAt(2500)]), 0);
});

test('computeMusicEventPeak: свой урон 0.95, чужой по дистанции, входы не мутируются', () => {
    const events = Object.freeze([Object.freeze(damaged('p1'))]);
    assert.equal(peakOf(events), 0.95);
    assert.ok(Math.abs(peakOf([damaged('p2')]) - 0.65) < 1e-12);
    assert.ok(Math.abs(peakOf([damaged('p2', 1100, 0)]) - 0.65 * 0.25) < 1e-12);
    assert.equal(events[0] && (events[0] as { damage?: number }).damage, 20);
});

test('computeMusicEventPeak: дробь и пачка повторов не суммируются', () => {
    const one = [shot('p2', 300, 0)];
    const burst = Array.from({ length: 32 }, () => shot('p2', 300, 0));
    assert.equal(peakOf(one), peakOf(burst));
    const mixed = [...burst, damaged('p1'), shot('p1')];
    assert.equal(peakOf(mixed), 0.95);
});

test('computeMusicEventPeak: косметические impact и zombieAggro не дают пик адреналина (строго 0)', () => {
    const cosmetic: GameEvent[] = [
        { type: 'impact', id: 'zombie-1', x: 100, y: 0, surface: 'flesh' },
        { type: 'impact', id: 'box-1', x: 50, y: 0, surface: 'wood' },
        { type: 'impact', id: 'boss', x: 20, y: 0, surface: 'metal' },
        { type: 'impact', id: 'bunker-1', x: 30, y: 0, surface: 'concrete' },
        { type: 'zombieAggro', id: 'zombie-1', x: 200, y: 0 }
    ];
    assert.equal(peakOf(cosmetic), 0);
});

test('computeMusicEventPeak: смерть и офлайн дают строго 0', () => {
    const loud = [damaged('p1'), explosionAt(0)];
    assert.equal(peakOf(loud, { isDead: true }), 0);
    assert.equal(peakOf(loud, { ready: false }), 0);
});

test('computeNearbyThreat: мёртвые и дальние не влияют, босс весит больше, потолок 0.55', () => {
    const pos = { x: 0, y: 0 };
    const enemies: MusicThreat[] = [
        { id: 'dead', x: 100, y: 0, isDead: true },
        { id: 'far', x: 1300, y: 0, isDead: false },
        { id: 'near', x: 600, y: 0, isDead: false }
    ];
    assert.equal(music.computeNearbyThreat(enemies, pos), 0.125);
    assert.equal(music.computeNearbyThreat([{ id: BOSS_ID, x: 600, y: 0, isDead: false }], pos), 0.25);
    const crowd: MusicThreat[] = Array.from({ length: 20 }, (_, i) => ({ id: `p${i}`, x: 10, y: 0, isDead: false }));
    assert.equal(music.computeNearbyThreat(crowd, pos), 0.55);
});

test('stepMusicMood: 30 фоновых снимков в секунду не насыщают адреналин, близкий урон даёт всплеск', () => {
    const bgEventPeak = peakOf([shot('p2', 1100, 0)]);
    const calmBg = runSteps(music.initialMusicMood(), makeInput({ eventPeak: bgEventPeak, dtMs: 33.333 }), 90, 33.333);
    assert.ok(calmBg.adrenaline < 0.16, `фоновый адреналин=${calmBg.adrenaline}`);

    const combatPeak = peakOf([damaged('p1')]);
    const combat = runSteps(calmBg, makeInput({ eventPeak: combatPeak, dtMs: 33.333 }), 10, 33.333);
    assert.ok(combat.adrenaline > 0.5, `боевой адреналин=${combat.adrenaline}`);
});

test('stepMusicMood: после боя напряжение плавно затухает до нуля', () => {
    let state = runSteps(music.initialMusicMood(), makeInput({ eventPeak: 0.95 }), 5);
    const peakAdrenaline = state.adrenaline;
    state = runSteps(state, makeInput({ eventPeak: 0 }), 10);
    assert.ok(state.adrenaline < peakAdrenaline, 'адреналин падает в покое');
    state = runSteps(state, makeInput({ eventPeak: 0 }), 200);
    assert.ok(state.adrenaline < 0.005, `спустя время адреналин близок к нулю: ${state.adrenaline}`);
    assert.ok(state.impulse < 1e-9, `импульс затух: ${state.impulse}`);
});

test('stepMusicMood: смерть и потеря связи сбрасывают импульс, гасят master, возрождение без всплеска', () => {
    const fighting = runSteps(music.initialMusicMood(), makeInput({ eventPeak: 0.95, dashStarted: true }), 20);
    assert.ok(fighting.master > 0.9 && fighting.adrenaline > 0.5);

    const dead1 = music.stepMusicMood(fighting, makeInput({ isDead: true, eventPeak: 0.95, dashStarted: true }));
    assert.equal(dead1.impulse, 0, 'в смерти импульс не поднимается даже от события снимка');
    assert.ok(dead1.master < fighting.master);

    const deadLater = runSteps(dead1, makeInput({ isDead: true }), 50);
    assert.deepEqual(deadLater, music.initialMusicMood());

    const offline = runSteps(fighting, makeInput({ ready: false }), 50);
    assert.deepEqual(offline, music.initialMusicMood());

    const revived = music.stepMusicMood(deadLater, makeInput({ isDead: false, eventPeak: 0 }));
    assert.equal(revived.impulse, 0);
    assert.equal(revived.adrenaline, 0, 'старое напряжение прошлой жизни не возвращается');
    assert.ok(revived.master > 0 && revived.master < 0.2, `плавный подъём master, а не скачок: ${revived.master}`);
});

test('stepMusicMood: сглаживание не зависит от частоты кадров при постоянной цели', () => {
    const input = makeInput({ hp: 25, stamina: 30, running: true, speed: RUN_SPEED, trigger: true, nearbyThreat: 0.3 });
    const at30 = runSteps(music.initialMusicMood(), input, 60, 1000 / 30);
    const at60 = runSteps(music.initialMusicMood(), input, 120, 1000 / 60);
    const at120 = runSteps(music.initialMusicMood(), input, 240, 1000 / 120);
    for (const key of ['adrenaline', 'fatigue', 'lowHp', 'master', 'impulse'] as const) {
        assert.ok(Math.abs(at30[key] - at60[key]) < 1e-9, `${key}: 30fps=${at30[key]} vs 60fps=${at60[key]}`);
        assert.ok(Math.abs(at60[key] - at120[key]) < 1e-9, `${key}: 60fps=${at60[key]} vs 120fps=${at120[key]}`);
    }
});

test('stepMusicMood: NaN, Infinity, отрицательные значения и большой delta не дают NaN и держат [0, 1]', () => {
    const state = music.stepMusicMood(
        { adrenaline: NaN, fatigue: Number.POSITIVE_INFINITY, lowHp: -5, master: 2, impulse: NaN },
        makeInput({
            hp: Number.NaN,
            stamina: Number.NEGATIVE_INFINITY,
            speed: Number.POSITIVE_INFINITY,
            nearbyThreat: Number.NaN,
            eventPeak: Number.POSITIVE_INFINITY,
            dtMs: 100_000
        })
    );
    for (const value of Object.values(state)) {
        assert.ok(Number.isFinite(value) && value >= 0 && value <= 1, `некорректный выход ${value}`);
    }
    const neg = music.stepMusicMood(music.initialMusicMood(), makeInput({ dtMs: -100, hp: -50, stamina: 999 }));
    assert.ok(Object.values(neg).every((v) => Number.isFinite(v) && v >= 0 && v <= 1));
});
