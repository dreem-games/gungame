import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
    BOSS_ID,
    IMPACT_CONCRETE_INTERVAL_MS,
    IMPACT_CONCRETE_VOLUME,
    IMPACT_FLESH_INTERVAL_MS,
    IMPACT_FLESH_VOLUME,
    IMPACT_METAL_INTERVAL_MS,
    IMPACT_METAL_VOLUME,
    IMPACT_SOUND_FAR_RATIO,
    IMPACT_SOUND_MAX_DIST,
    IMPACT_WOOD_INTERVAL_MS,
    IMPACT_WOOD_VOLUME,
    ZOMBIE_AGGRO_SCREAM_INTERVAL_MS,
    ZOMBIE_SCREAM_FAR_RATIO,
    ZOMBIE_SCREAM_MAX_HEAR_DIST,
    ZOMBIE_SCREAM_VOLUME
} from '../../../shared/constants.ts';
import type { GameEvent } from '../../../shared/protocol.ts';
import {
    MIN_PLAY_VOLUME,
    computeAdaptiveVolume,
    initialImpactSoundState,
    initialZombieAggroSoundState,
    stepDamageSound,
    stepImpactSounds,
    stepZombieAggroSounds
} from '../../../src/view/effects.ts';

interface Played {
    key: string;
    volume: number;
    rate: number;
}

function recorder(): { calls: Played[]; fn: (key: string, volume: number, rate: number) => void } {
    const calls: Played[] = [];
    return {
        calls,
        fn: (key, volume, rate) => {
            calls.push({ key, volume, rate });
        }
    };
}

test('computeAdaptiveVolume: значения в ключевых точках, плавный спад до 0 на границе, монотонность и защита входов', () => {
    assert.equal(computeAdaptiveVolume(0, 4000, 0.32), 1);
    assert.equal(computeAdaptiveVolume(-10, 4000, 0.32), 1);
    assert.equal(computeAdaptiveVolume(4000, 4000, 0.32), 0);
    assert.equal(computeAdaptiveVolume(4200, 4000, 0.32), 0);
    assert.equal(computeAdaptiveVolume(Number.NaN, 4000, 0.32), 0);
    assert.equal(computeAdaptiveVolume(Number.POSITIVE_INFINITY, 4000, 0.32), 0);
    assert.equal(computeAdaptiveVolume(Number.NEGATIVE_INFINITY, 4000, 0.32), 0);
    assert.equal(computeAdaptiveVolume(100, 0, 0.32), 0);
    assert.equal(computeAdaptiveVolume(100, -50, 0.32), 0);

    // Specific values of the two-segment profile (knee = 3400, far = 0.32):
    assert.ok(Math.abs(computeAdaptiveVolume(1000, 4000, 0.32) - 0.8) < 1e-9, 'd=1000 → 0.8');
    assert.ok(Math.abs(computeAdaptiveVolume(2400, 4000, 0.32) - 0.52) < 1e-9, 'd=2400 → 0.52');
    const v3600 = computeAdaptiveVolume(3600, 4000, 0.32);
    assert.ok(v3600 >= 0.2, `на радиусе слуха зомби 3600 px громкость остаётся ощутимой ≥ 0.2: ${v3600.toFixed(4)}`);
    const v3900 = computeAdaptiveVolume(3900, 4000, 0.32);
    assert.ok(v3900 > 0 && v3900 < 0.1, `у самой границы 3900 px плавно тихнет к 0 без скачка: ${v3900}`);

    let prev = 1;
    for (let d = 0; d <= 4000; d += 25) {
        const v = computeAdaptiveVolume(d, 4000, 0.32);
        assert.ok(Number.isFinite(v) && v >= 0 && v <= 1, `v в [0,1] на d=${d}: ${v}`);
        assert.ok(v <= prev + 1e-12, `монотонно невозрастает на d=${d}: ${v} <= ${prev}`);
        prev = v;
    }
});

test('stepImpactSounds: до 1 звука каждой из 4 поверхностей за снимок, выбор ближайшего источника', () => {
    const state = initialImpactSoundState();
    const rec = recorder();
    // Listener at (1000, 2000).
    const events: GameEvent[] = [
        { type: 'impact', id: 'f-far', x: 1800, y: 2000, surface: 'flesh' },
        { type: 'impact', id: 'f-near', x: 1100, y: 2000, surface: 'flesh' }, // 100 px: nearest flesh
        { type: 'impact', id: 'm-far', x: 2000, y: 2000, surface: 'metal' },
        { type: 'impact', id: 'm-near', x: 1300, y: 2000, surface: 'metal' }, // 300 px: nearest metal
        { type: 'impact', id: 'w-1', x: 1500, y: 2000, surface: 'wood' },
        { type: 'impact', id: 'c-1', x: 1600, y: 2000, surface: 'concrete' }
    ];
    stepImpactSounds(events, 'hero', 1000, 2000, 1000, state, rec.fn);

    assert.deepEqual(rec.calls.map((c) => c.key).toSorted(), [
        'impact_concrete',
        'impact_flesh',
        'impact_metal',
        'impact_wood'
    ]);
    const flesh = rec.calls.find((c) => c.key === 'impact_flesh');
    const metal = rec.calls.find((c) => c.key === 'impact_metal');
    assert.ok(flesh && metal, 'проиграны звуки flesh и metal');
    const expectedFleshVol =
        computeAdaptiveVolume(100, IMPACT_SOUND_MAX_DIST, IMPACT_SOUND_FAR_RATIO) * IMPACT_FLESH_VOLUME;
    const expectedMetalVol =
        computeAdaptiveVolume(300, IMPACT_SOUND_MAX_DIST, IMPACT_SOUND_FAR_RATIO) * IMPACT_METAL_VOLUME;
    const wood = rec.calls.find((c) => c.key === 'impact_wood');
    const concrete = rec.calls.find((c) => c.key === 'impact_concrete');
    assert.ok(wood && concrete, 'проиграны и wood, и concrete');
    assert.ok(
        Math.abs(
            wood.volume - computeAdaptiveVolume(500, IMPACT_SOUND_MAX_DIST, IMPACT_SOUND_FAR_RATIO) * IMPACT_WOOD_VOLUME
        ) < 1e-9,
        'wood играет со своим множителем громкости'
    );
    assert.ok(
        Math.abs(
            concrete.volume -
                computeAdaptiveVolume(600, IMPACT_SOUND_MAX_DIST, IMPACT_SOUND_FAR_RATIO) * IMPACT_CONCRETE_VOLUME
        ) < 1e-9,
        'concrete играет со своим множителем громкости'
    );
    assert.ok(
        Math.abs(flesh.volume - expectedFleshVol) < 1e-9,
        'flesh громкость соответствует ближайшему (100 px), а не дальнему'
    );
    assert.ok(Math.abs(metal.volume - expectedMetalVol) < 1e-9, 'metal выбрал ближайший из двух (300 px)');
    assert.ok(flesh.volume > metal.volume, 'более близкий flesh звучит громче дальнего metal');
});

test('initialImpactSoundState: независимые начальные таймеры и счётчики общего пула, bossStrike и selfBullet', () => {
    assert.deepEqual(initialImpactSoundState(), {
        lastAtMs: {
            flesh: Number.NEGATIVE_INFINITY,
            metal: Number.NEGATIVE_INFINITY,
            wood: Number.NEGATIVE_INFINITY,
            concrete: Number.NEGATIVE_INFINITY
        },
        playCount: { flesh: 0, metal: 0, wood: 0, concrete: 0 },
        bossStrikeAtMs: Number.NEGATIVE_INFINITY,
        bossStrikeCount: 0,
        selfBulletAtMs: Number.NEGATIVE_INFINITY,
        selfBulletCount: 0
    });
});

test('stepImpactSounds: независимый троттлинг поверхностей и каналов selfBullet/flesh, metal босса играет стрелку', () => {
    const state = initialImpactSoundState();
    const rec = recorder();
    const fleshCalls = () => rec.calls.filter((c) => c.key === 'impact_flesh').length;

    // 1. Local flesh plays exactly once per snapshot via selfBullet and does NOT update shared lastAtMs.flesh.
    const ownFlesh: GameEvent = { type: 'impact', id: 'hero', x: 1010, y: 2000, surface: 'flesh' };
    const batch: GameEvent[] = [
        ownFlesh,
        { type: 'impact', id: 'hero', x: 1015, y: 2000, surface: 'flesh' }, // second hit on us: still one selfBullet sound
        { type: 'impact', id: BOSS_ID, x: 1020, y: 2000, surface: 'metal' }, // boss metal plays even during our own fire
        { type: 'impact', id: 'box-1', x: 1030, y: 2000, surface: 'wood' },
        { type: 'impact', id: 'wall-1', x: 1040, y: 2000, surface: 'concrete' }
    ];
    stepImpactSounds(batch, 'hero', 1000, 2000, 2000, state, rec.fn);
    assert.deepEqual(
        rec.calls.map((c) => c.key).toSorted(),
        ['impact_concrete', 'impact_flesh', 'impact_metal', 'impact_wood'],
        'свой flesh звучит ровно 1 раз (канал selfBullet), наряду с metal, wood, concrete'
    );
    assert.equal(state.selfBulletAtMs, 2000, 'selfBullet взвёл свой таймер selfBulletAtMs');
    assert.equal(state.selfBulletCount, 1, 'счётчик selfBullet увеличился на 1');
    assert.equal(state.lastAtMs.flesh, Number.NEGATIVE_INFINITY, 'общий lastAtMs.flesh остался нетронутым');
    assert.equal(state.playCount.flesh, 0, 'общий счётчик playCount.flesh не изменился');

    // 2. Remote flesh in the same millisecond snapshot (t = 2000) plays through the shared channel: local selfBullet did not block it.
    const alienFlesh: GameEvent[] = [{ type: 'impact', id: 'zombie-1', x: 1100, y: 2000, surface: 'flesh' }];
    stepImpactSounds(alienFlesh, 'hero', 1000, 2000, 2000, state, rec.fn);
    assert.equal(fleshCalls(), 2, 'чужой flesh звучит сразу после своего (общий lastAtMs.flesh был -Infinity)');
    assert.equal(state.lastAtMs.flesh, 2000, 'общий lastAtMs.flesh взведён чужой пулей');
    assert.equal(state.selfBulletAtMs, 2000, 'selfBulletAtMs не изменился от чужой пули');

    // 3. Within the interval (t = 2055), both channels throttle independently and timers do not move.
    stepImpactSounds([...alienFlesh, ownFlesh], 'hero', 1000, 2000, 2000 + IMPACT_FLESH_INTERVAL_MS - 5, state, rec.fn);
    assert.equal(fleshCalls(), 2, 'внутри IMPACT_FLESH_INTERVAL_MS ни свой, ни чужой flesh не играют повторно');
    assert.equal(state.selfBulletAtMs, 2000);
    assert.equal(state.lastAtMs.flesh, 2000);

    // 4. At the interval boundary selfBullet plays even if remote flesh is still throttled (checked with an offset remote timer).
    stepImpactSounds([ownFlesh], 'hero', 1000, 2000, 2000 + IMPACT_FLESH_INTERVAL_MS, state, rec.fn);
    assert.equal(fleshCalls(), 3, 'selfBullet звучит ровно через IMPACT_FLESH_INTERVAL_MS от selfBulletAtMs');
    assert.equal(state.selfBulletAtMs, 2060);
    assert.equal(state.lastAtMs.flesh, 2000, 'свой selfBullet не тронул общий lastAtMs.flesh');

    // 5. Reverse independence with fresh state: remote flesh first updates lastAtMs.flesh, yet local selfBullet still plays.
    const reverseState = initialImpactSoundState();
    const revRec = recorder();
    stepImpactSounds(alienFlesh, 'hero', 1000, 2000, 5000, reverseState, revRec.fn);
    assert.equal(revRec.calls.length, 1, 'чужой flesh сыграл первым');
    assert.equal(reverseState.lastAtMs.flesh, 5000);
    assert.equal(reverseState.selfBulletAtMs, Number.NEGATIVE_INFINITY);

    stepImpactSounds([ownFlesh], 'hero', 1000, 2000, 5005, reverseState, revRec.fn);
    assert.equal(
        revRec.calls.length,
        2,
        'свой пульный impact звучит через 5 мс после чужого flesh — чужой троттлинг его не съедает'
    );
    assert.equal(reverseState.selfBulletAtMs, 5005);
    assert.equal(reverseState.lastAtMs.flesh, 5000, 'общий lastAtMs.flesh не сдвинут своим selfBullet');

    // selfBullet stays silent within its interval and plays exactly at selfBulletAtMs + IMPACT_FLESH_INTERVAL_MS.
    stepImpactSounds([ownFlesh], 'hero', 1000, 2000, 5005 + IMPACT_FLESH_INTERVAL_MS - 1, reverseState, revRec.fn);
    assert.equal(revRec.calls.length, 2, 'selfBullet молчит на миллисекунду раньше своего интервала');
    assert.equal(reverseState.selfBulletAtMs, 5005);
    stepImpactSounds([ownFlesh], 'hero', 1000, 2000, 5005 + IMPACT_FLESH_INTERVAL_MS, reverseState, revRec.fn);
    assert.equal(revRec.calls.length, 3, 'selfBullet срабатывает ровно на границе своего интервала');
    assert.equal(reverseState.selfBulletAtMs, 5065);

    // metal observes its own interval independently of flesh.
    stepImpactSounds(
        [{ type: 'impact', id: 'm2', x: 1100, y: 2000, surface: 'metal' }],
        'hero',
        1000,
        2000,
        2000 + IMPACT_METAL_INTERVAL_MS + 1,
        state,
        rec.fn
    );
    assert.equal(
        rec.calls.filter((c) => c.key === 'impact_metal').length,
        2,
        'metal прошёл свой интервал независимо от flesh'
    );
    assert.ok(IMPACT_WOOD_INTERVAL_MS > 0 && IMPACT_CONCRETE_INTERVAL_MS > 0);
});

test('stepImpactSounds: тишина ниже MIN_PLAY_VOLUME не обновляет lastAtMs и счётчик, rate чередуется детерминированно', () => {
    const state = initialImpactSoundState();
    const rec = recorder();
    // Far beyond IMPACT_SOUND_MAX_DIST: volume = 0 and playSound is not called.
    stepImpactSounds(
        [{ type: 'impact', id: 'w-far', x: 1000 + IMPACT_SOUND_MAX_DIST + 500, y: 2000, surface: 'wood' }],
        'hero',
        1000,
        2000,
        500,
        state,
        rec.fn
    );
    assert.equal(rec.calls.length, 0);
    assert.equal(state.lastAtMs.wood, Number.NEGATIVE_INFINITY, 'неудачный (тихий) спавн не трогает lastAtMs');
    assert.equal(state.playCount.wood, 0, 'счётчик rate не инкрементируется без проигрывания');

    // A nearby impact at the same time plays immediately (not blocked by the previous silent attempt).
    const rates: number[] = [];
    let t = 500;
    for (let i = 0; i < 6; i++) {
        const recI = recorder();
        stepImpactSounds(
            [{ type: 'impact', id: `w-${i}`, x: 1200, y: 2000, surface: 'wood' }],
            'hero',
            1000,
            2000,
            t,
            state,
            recI.fn
        );
        rates.push(recI.calls[0].rate);
        t += IMPACT_WOOD_INTERVAL_MS + 1;
    }
    assert.deepEqual(rates, [0.96, 1.04, 1, 0.92, 1.08, 0.96], 'rate идёт по циклу детерминированно и оборачивается');

    // The MIN_PLAY_VOLUME threshold applies to quiet tails near the distance limit.
    const edge = recorder();
    const nearEdgeState = initialImpactSoundState();
    stepImpactSounds(
        [{ type: 'impact', id: 'w-edge', x: 1000 + IMPACT_SOUND_MAX_DIST - 2, y: 2000, surface: 'wood' }],
        'hero',
        1000,
        2000,
        10_000,
        nearEdgeState,
        edge.fn
    );
    for (const c of edge.calls) assert.ok(c.volume >= MIN_PLAY_VOLUME);
});

test('P1-2 stepImpactSounds: удар босса (id BOSS_ID, flesh без damage) идёт отдельным каналом и не трогается пулями ПП в босса и огнём', () => {
    const seconds = 120;
    const totalTicks = seconds * 60;
    const meleeTicks = new Set<number>();
    for (let t = 60; t < totalTicks; t += 66) meleeTicks.add(t); // boss strike every 1100 ms on a 60 Hz grid

    interface SimResult {
        strikes: number;
        strikeCalls: Played[];
        allFleshCalls: Played[];
        playCountFlesh: number;
        lastAtMsFlesh: number;
        anySoundPct: number;
        strikeSoundPct: number;
        maxStrikeVolume: number;
    }

    const sim = (opts: { bullets: boolean; strikes: boolean; fireDot: boolean }): SimResult => {
        const state = initialImpactSoundState();
        const rec = recorder();
        const hero = { x: 0, y: 0 };
        let dmgLastAt = Number.NEGATIVE_INFINITY;
        let strikes = 0;
        let strikeSoundSnaps = 0;
        let anySoundSnaps = 0;
        let maxStrikeVolume = 0;

        for (let snap = 1; snap <= totalTicks / 2; snap++) {
            const nowMs = snap * 2 * (1000 / 60);
            const events: GameEvent[] = [];
            for (let k = (snap - 1) * 2 + 1; k <= snap * 2; k++) {
                if (opts.bullets) {
                    // 2 SMGs firing at the zombie boss: 100 ms cadence with staggered shooters (about every 50 ms on the tick grid).
                    const periodTicks = 100 / (1000 / 60);
                    for (let s = 0; s < 2; s++) {
                        const prevK = k - 1;
                        const curCount = Math.floor((k - s * (periodTicks / 2)) / periodTicks + 1e-9);
                        const prevCount = Math.floor((prevK - s * (periodTicks / 2)) / periodTicks + 1e-9);
                        if (curCount > prevCount && k >= 10) {
                            events.push({
                                type: 'impact',
                                id: BOSS_ID,
                                x: 66,
                                y: s === 0 ? -55 : 55,
                                surface: 'flesh',
                                damage: 10
                            });
                        }
                    }
                }
                if (opts.fireDot && k % 24 === 0) {
                    events.push({ type: 'playerDamaged', id: 'victim', damage: 7, x: 0, y: 0 });
                }
                if (opts.strikes && meleeTicks.has(k)) {
                    events.push({ type: 'impact', id: BOSS_ID, x: 0, y: 0, surface: 'flesh' });
                    events.push({ type: 'playerDamaged', id: 'victim', damage: 22, x: 0, y: 0 });
                }
            }
            const beforeFlesh = state.playCount.flesh;
            const beforeCalls = rec.calls.length;
            stepImpactSounds(events, 'victim', hero.x, hero.y, nowMs, state, rec.fn);
            const fleshPlayedNow =
                state.playCount.flesh > beforeFlesh ||
                rec.calls.slice(beforeCalls).some((c) => c.key === 'impact_flesh');
            const d = stepDamageSound(dmgLastAt, nowMs, events, hero, 'victim', false);
            dmgLastAt = d.lastPlayedAtMs;

            const hasStrikeEvent =
                opts.strikes && events.some((e) => e.type === 'impact' && e.id === BOSS_ID && e.damage === undefined);
            if (hasStrikeEvent) {
                strikes += 1;
                const newCalls = rec.calls.slice(beforeCalls).filter((c) => c.key === 'impact_flesh');
                if (newCalls.length > 0) {
                    strikeSoundSnaps += 1;
                    for (const c of newCalls) maxStrikeVolume = Math.max(maxStrikeVolume, c.volume);
                }
                if (fleshPlayedNow || d.play) anySoundSnaps += 1;
            }
        }

        return {
            strikes,
            strikeCalls: rec.calls,
            allFleshCalls: rec.calls.filter((c) => c.key === 'impact_flesh'),
            playCountFlesh: state.playCount.flesh,
            lastAtMsFlesh: state.lastAtMs.flesh,
            anySoundPct: strikes > 0 ? (100 * anySoundSnaps) / strikes : 100,
            strikeSoundPct: strikes > 0 ? (100 * strikeSoundSnaps) / strikes : 100,
            maxStrikeVolume
        };
    };

    for (const fireDot of [false, true]) {
        const control = sim({ bullets: true, strikes: false, fireDot });
        const combined = sim({ bullets: true, strikes: true, fireDot });
        const strikeOnly = sim({ bullets: false, strikes: true, fireDot });

        assert.ok(combined.strikes >= 100, 'за 120 с произошло достаточно ударов босса');
        // The bullet flesh channel is fully independent of boss strikes: sound count and timer exactly match the control.
        assert.equal(
            combined.playCountFlesh,
            control.playCountFlesh,
            'ударные impact не меняют число пульных звуков flesh'
        );
        assert.equal(
            combined.lastAtMsFlesh,
            control.lastAtMsFlesh,
            'ударные impact не трогают lastAtMs.flesh пульного канала'
        );
        // The difference in impact_flesh counts with and without strikes equals the played strike sounds: ≥ 98% (100% expected).
        const extraStrikeSounds = combined.allFleshCalls.length - control.allFleshCalls.length;
        assert.ok(
            extraStrikeSounds >= 0.98 * combined.strikes,
            `под огнём 2 ПП по боссу (и fireDot=${fireDot}) звучит ≥ 98% ударов: доп. impact_flesh=${extraStrikeSounds} из ${combined.strikes}`
        );
        // In the strike-only stream (with fireDot + stepDamageSound), every played sound is a strike impact_flesh at volume ≥ 0.7 for the victim.
        assert.equal(strikeOnly.allFleshCalls.length, strikeOnly.strikeCalls.length);
        assert.ok(
            strikeOnly.strikeSoundPct >= 98,
            `strikeOnly: ≥ 98% снимков с ударом дают impact_flesh (факт ${strikeOnly.strikeSoundPct.toFixed(1)}%)`
        );
        assert.ok(
            strikeOnly.maxStrikeVolume >= 0.7,
            `удар у слушателя звучит громко (volume=${strikeOnly.maxStrikeVolume})`
        );
        assert.equal(strikeOnly.anySoundPct, 100, 'каждый удар слышен (impact_flesh канала удара) — silencePct = 0%');
    }
});

function strikeAt(x: number, y: number): GameEvent[] {
    return [{ type: 'impact', id: BOSS_ID, x, y, surface: 'flesh' }];
}

test('P1-2 stepImpactSounds: канал удара босса имеет свой интервал 100 мс, не блокируется пулями flesh и молчит вдали без сброса таймера', () => {
    const state = initialImpactSoundState();
    const rec = recorder();

    // A flesh bullet impact on a zombie (id ≠ BOSS_ID, no damage) plays at the same time and does NOT interfere with the boss strike.
    stepImpactSounds(
        [{ type: 'impact', id: 'zombie-1', x: 1010, y: 0, surface: 'flesh' }, ...strikeAt(0, 0)],
        'victim',
        0,
        0,
        1000,
        state,
        rec.fn
    );
    assert.equal(
        rec.calls.filter((c) => c.key === 'impact_flesh').length,
        2,
        'и пульный flesh, и удар босса прозвучали одним снимком'
    );
    assert.equal(state.lastAtMs.flesh, 1000, 'пульный lastAtMs.flesh обновлён пулей');
    const bulletLastAt = state.lastAtMs.flesh;

    // After 50 ms (< 100 ms strike interval), the second strike is silent and does not touch lastAtMs.flesh.
    stepImpactSounds(strikeAt(0, 0), 'victim', 0, 0, 1050, state, rec.fn);
    assert.equal(
        rec.calls.filter((c) => c.key === 'impact_flesh').length,
        2,
        'повтор удара через 50 мс подавлен своим интервалом'
    );
    assert.equal(state.lastAtMs.flesh, bulletLastAt, 'подавленный удар не трогает lastAtMs.flesh');

    // Boss strikes do not touch lastAtMs.flesh: the bullet plays exactly 60 ms after the previous bullet (1000+60), despite strikes at 1000 and 1050.
    stepImpactSounds(
        [{ type: 'impact', id: 'zombie-1', x: 1010, y: 0, surface: 'flesh' }],
        'victim',
        0,
        0,
        1000 + IMPACT_FLESH_INTERVAL_MS,
        state,
        rec.fn
    );
    assert.equal(
        rec.calls.filter((c) => c.key === 'impact_flesh').length,
        3,
        'пульный flesh играет строго через IMPACT_FLESH_INTERVAL_MS после предыдущей пули, не от удара босса'
    );

    // A strike too far away (volume < MIN_PLAY_VOLUME) does not update the strike timer; a nearby one plays immediately.
    stepImpactSounds(strikeAt(IMPACT_SOUND_MAX_DIST + 500, 0), 'victim', 0, 0, 1300, state, rec.fn);
    assert.equal(
        rec.calls.filter((c) => c.key === 'impact_flesh').length,
        3,
        'далёкий удар ниже порога громкости молчит'
    );
    stepImpactSounds(strikeAt(0, 0), 'victim', 0, 0, 1300, state, rec.fn);
    assert.equal(
        rec.calls.filter((c) => c.key === 'impact_flesh').length,
        4,
        'ближний удар в тот же момент сразу играет (тихий не взводил таймер)'
    );
});

test('stepImpactSounds selfBullet: пули робота-босса и других игроков по герою дают impact_flesh и не смешиваются с bossStrike', () => {
    const state = initialImpactSoundState();
    const rec = recorder();
    const listener = { x: 1000, y: 1000 };

    // 1. Robot boss shot + its bullet hits our hero: the server sends impact with the victim id ('hero').
    const robotShotEvents: GameEvent[] = [
        { type: 'playerShot', playerId: BOSS_ID, weaponId: 'assaultRifle', x: 700, y: 1000, angle: 0 },
        { type: 'impact', id: 'hero', x: 1030, y: 1000, surface: 'flesh' },
        { type: 'playerDamaged', id: 'hero', damage: 26, x: 1000, y: 1000 }
    ];
    stepImpactSounds(robotShotEvents, 'hero', listener.x, listener.y, 5000, state, rec.fn);
    assert.equal(rec.calls.length, 1, 'пуля робота-босса по нам даёт ровно 1 impact_flesh в stepImpactSounds');
    assert.equal(rec.calls[0].key, 'impact_flesh');
    assert.ok(rec.calls[0].volume > 0.7, `звук по своему телу громкий (volume=${rec.calls[0].volume.toFixed(3)})`);
    assert.equal(state.selfBulletCount, 1);
    assert.equal(state.bossStrikeCount, 0, 'пулевое попадание не притворяется ударом босса (bossStrikeCount = 0)');
    assert.equal(state.bossStrikeAtMs, Number.NEGATIVE_INFINITY);
    assert.equal(state.lastAtMs.flesh, Number.NEGATIVE_INFINITY);

    // 2. Another player’s bullet hits us (after IMPACT_FLESH_INTERVAL_MS): also impact_flesh on hero.
    const playerShotEvents: GameEvent[] = [
        { type: 'playerShot', playerId: 'p2', weaponId: 'rifle', x: 600, y: 1000, angle: 0 },
        { type: 'impact', id: 'hero', x: 970, y: 1000, surface: 'flesh' },
        { type: 'playerDamaged', id: 'hero', damage: 40, x: 1000, y: 1000 }
    ];
    stepImpactSounds(playerShotEvents, 'hero', listener.x, listener.y, 5000 + IMPACT_FLESH_INTERVAL_MS, state, rec.fn);
    assert.equal(rec.calls.filter((c) => c.key === 'impact_flesh').length, 2);
    assert.equal(state.selfBulletCount, 2);
    assert.equal(state.bossStrikeCount, 0);

    // 3. One snapshot contains both a boss strike (bossStrike) and a bullet hitting us (selfBullet): BOTH channels play with separate counters.
    const mixedEvents: GameEvent[] = [
        { type: 'impact', id: BOSS_ID, x: 1010, y: 1000, surface: 'flesh' }, // boss strike (no damage, pierce ≠ true)
        { type: 'impact', id: 'hero', x: 990, y: 1000, surface: 'flesh' }, // bullet hitting our hero
        { type: 'playerDamaged', id: 'hero', damage: 22, x: 1000, y: 1000 }
    ];
    const beforeMixed = rec.calls.length;
    stepImpactSounds(mixedEvents, 'hero', listener.x, listener.y, 5400, state, rec.fn);
    const mixedCalls = rec.calls.slice(beforeMixed);
    assert.equal(mixedCalls.length, 2, 'удар босса и пулевое попадание по нам звучат одним снимком независимо');
    assert.ok(mixedCalls.every((c) => c.key === 'impact_flesh'));
    assert.equal(state.bossStrikeCount, 1, 'удар босса прошёл через bossStrike');
    assert.equal(state.selfBulletCount, 3, 'пуля прошла через selfBullet');
    assert.equal(state.lastAtMs.flesh, Number.NEGATIVE_INFINITY, 'общий пул flesh остался нетронутым');

    // Additionally, vocal stepDamageSound continues to work in parallel (additively).
    const dmg = stepDamageSound(Number.NEGATIVE_INFINITY, 5400, mixedEvents, listener, 'hero', false);
    assert.equal(dmg.play, true, 'голос боли stepDamageSound играет параллельно с мясным impact_flesh');
});

test('stepImpactSounds selfBullet: 20 чужих flesh вокруг не съедают и не сбивают своё попадание', () => {
    const state = initialImpactSoundState();
    const rec = recorder();
    const swarm: GameEvent[] = Array.from({ length: 20 }, (_, i) => ({
        type: 'impact',
        id: `zombie-${i + 1}`,
        x: 5 + i * 10, // nearest remote impact is 5 px from the listener
        y: i % 2 === 0 ? 20 : -20,
        surface: 'flesh'
    }));
    const selfHit: GameEvent = { type: 'impact', id: 'hero', x: 30, y: 0, surface: 'flesh' };

    // Snapshot 1: 20 remote hits on zombies + 1 local hit → exactly 1 remote flesh (shared channel) and 1 local (selfBullet).
    stepImpactSounds([...swarm, selfHit], 'hero', 0, 0, 1000, state, rec.fn);
    assert.equal(rec.calls.length, 2, 'за снимок ровно 2 звука impact_flesh: один общий чужой и один свой');
    assert.ok(rec.calls.every((c) => c.key === 'impact_flesh'));
    const bestAlienD = Math.hypot(5, 20);
    const expectedAlienVol =
        computeAdaptiveVolume(bestAlienD, IMPACT_SOUND_MAX_DIST, IMPACT_SOUND_FAR_RATIO) * IMPACT_FLESH_VOLUME;
    const expectedSelfVol =
        computeAdaptiveVolume(30, IMPACT_SOUND_MAX_DIST, IMPACT_SOUND_FAR_RATIO) * IMPACT_FLESH_VOLUME;
    const volumes = rec.calls.map((c) => c.volume).toSorted((a, b) => a - b);
    const expectedVols = [expectedSelfVol, expectedAlienVol].toSorted((a, b) => a - b);
    assert.ok(Math.abs(volumes[0] - expectedVols[0]) < 1e-9 && Math.abs(volumes[1] - expectedVols[1]) < 1e-9);
    assert.equal(state.lastAtMs.flesh, 1000);
    assert.equal(state.playCount.flesh, 1);
    assert.equal(state.selfBulletAtMs, 1000);
    assert.equal(state.selfBulletCount, 1);

    // Snapshot 2 (t=1030, within 60 ms): both shared and local channels independently throttled; 0 new sounds, timers unchanged.
    stepImpactSounds([...swarm, selfHit], 'hero', 0, 0, 1030, state, rec.fn);
    assert.equal(rec.calls.length, 2, 'повтор внутри 60 мс молчит в обоих каналах');
    assert.equal(state.selfBulletAtMs, 1000);

    // Snapshot 3 (t=1035): only remote bullets hitting zombies; they do not set or postpone selfBulletAtMs.
    stepImpactSounds(swarm, 'hero', 0, 0, 1035, state, rec.fn);
    assert.equal(rec.calls.length, 2);
    assert.equal(state.selfBulletAtMs, 1000, 'selfBulletAtMs не сбился от чужих пуль в следующих снимках');

    // Snapshot 4 (t=1060 = 1000 + 60 ms): only local hit, playing exactly on schedule from the FIRST local selfBulletAtMs.
    stepImpactSounds([selfHit], 'hero', 0, 0, 1000 + IMPACT_FLESH_INTERVAL_MS, state, rec.fn);
    assert.equal(rec.calls.length, 3, 'своё попадание звучит строго по своему таймеру, а не по таймеру чужих пуль');
    assert.equal(state.selfBulletAtMs, 1060);
    assert.equal(state.selfBulletCount, 2);
    assert.equal(state.lastAtMs.flesh, 1000, 'общий lastAtMs.flesh не тронут своим попаданием');
});

test('stepImpactSounds selfBullet: пробитие насквозь (pierce: true, angle) по своему герою озвучивается 1 раз по ближайшему', () => {
    const state = initialImpactSoundState();
    const rec = recorder();
    const events: GameEvent[] = [
        { type: 'impact', id: 'hero', x: 40, y: 0, surface: 'flesh', pierce: true, angle: 0.5 },
        { type: 'impact', id: 'hero', x: 15, y: 0, surface: 'flesh', pierce: true, angle: 0.5 },
        { type: 'impact', id: 'hero', x: -60, y: 0, surface: 'flesh', pierce: true, angle: 0.5 }
    ];
    stepImpactSounds(events, 'hero', 0, 0, 7000, state, rec.fn);
    assert.equal(rec.calls.length, 1, 'из 3 пробитий за снимок звучит ровно 1 impact_flesh');
    assert.equal(rec.calls[0].key, 'impact_flesh');
    const expectedVol = computeAdaptiveVolume(15, IMPACT_SOUND_MAX_DIST, IMPACT_SOUND_FAR_RATIO) * IMPACT_FLESH_VOLUME;
    assert.ok(Math.abs(rec.calls[0].volume - expectedVol) < 1e-9, 'volume взят по ближайшему к слушателю попаданию');
    assert.equal(state.selfBulletAtMs, 7000);
    assert.equal(state.selfBulletCount, 1);
    assert.equal(state.lastAtMs.flesh, Number.NEGATIVE_INFINITY);
    assert.equal(state.bossStrikeAtMs, Number.NEGATIVE_INFINITY);
});

test('stepImpactSounds selfBullet: тишина и края (selfId null, пачка без selfId, пули по зомби-боссу, не-пульный урон)', () => {
    // 1. selfId === null: selfBullet stays silent (event id 'hero' goes to the shared pool as ordinary remote flesh).
    const nullState = initialImpactSoundState();
    const nullRec = recorder();
    stepImpactSounds(
        [{ type: 'impact', id: 'hero', x: 10, y: 0, surface: 'flesh' }],
        null,
        0,
        0,
        1000,
        nullState,
        nullRec.fn
    );
    assert.equal(nullRec.calls.length, 1, 'при selfId === null общий flesh работает как прежде');
    assert.equal(nullState.lastAtMs.flesh, 1000);
    assert.equal(nullState.selfBulletAtMs, Number.NEGATIVE_INFINITY);
    assert.equal(nullState.selfBulletCount, 0);

    // 2. Batch without id === selfId: playerDamaged on us (fire/bite/explosion), remote flesh, wood, boss strike; selfBullet stays silent.
    const state = initialImpactSoundState();
    const rec = recorder();
    const noSelfImpact: GameEvent[] = [
        { type: 'playerDamaged', id: 'hero', damage: 14, x: 0, y: 0 }, // zombie bite / damage without bullet impact
        { type: 'impact', id: 'zombie-1', x: 200, y: 0, surface: 'flesh' },
        { type: 'impact', id: 'box-1', x: 300, y: 0, surface: 'wood' },
        ...strikeAt(50, 0),
        { type: 'impact', id: 'hero', x: 5, y: 0, surface: 'metal' } // non-flesh surface does not go to selfBullet
    ];
    stepImpactSounds(noSelfImpact, 'hero', 0, 0, 2000, state, rec.fn);
    assert.equal(
        rec.calls.filter((c) => c.key === 'impact_flesh').length,
        2,
        'звучат только чужой flesh (общий канал) и удар босса (bossStrike), без третьего selfBullet'
    );
    assert.equal(state.selfBulletAtMs, Number.NEGATIVE_INFINITY, 'selfBulletAtMs не изменился без своего flesh');
    assert.equal(state.selfBulletCount, 0, 'selfBulletCount не изменился без своего flesh');

    // A snapshot containing only playerDamaged (bite/fire) produces no impact_flesh from stepImpactSounds.
    const dotRec = recorder();
    stepImpactSounds(
        [{ type: 'playerDamaged', id: 'hero', damage: 7, x: 0, y: 0 }],
        'hero',
        0,
        0,
        3000,
        state,
        dotRec.fn
    );
    assert.equal(
        dotRec.calls.length,
        0,
        'playerDamaged без impact не порождает пульный звук (его озвучивает stepDamageSound)'
    );

    // 3. OUR hero’s bullet hits the zombie boss: id = BOSS_ID (not selfId!), surface flesh, damage > 0.
    // Plays through shared flesh as before, and does NOT trigger either selfBullet or bossStrike.
    const bossHitState = initialImpactSoundState();
    const bossHitRec = recorder();
    stepImpactSounds(
        [{ type: 'impact', id: BOSS_ID, x: 400, y: 0, surface: 'flesh', damage: 10 }],
        'hero',
        0,
        0,
        4000,
        bossHitState,
        bossHitRec.fn
    );
    assert.equal(bossHitRec.calls.length, 1);
    assert.equal(bossHitRec.calls[0].key, 'impact_flesh');
    assert.equal(bossHitState.lastAtMs.flesh, 4000, 'пуля по зомби-боссу играет через общий flesh');
    assert.equal(bossHitState.playCount.flesh, 1);
    assert.equal(bossHitState.selfBulletAtMs, Number.NEGATIVE_INFINITY, 'selfBullet не сработал на id BOSS_ID');
    assert.equal(bossHitState.selfBulletCount, 0);
    assert.equal(bossHitState.bossStrikeAtMs, Number.NEGATIVE_INFINITY, 'bossStrike не сработал на пулю с damage');
});

test('stepZombieAggroSounds: 1 крик на снимок и не чаще интервала, ближайший источник, дальность до 4000 px и громкость на 3500 px', () => {
    const state = initialZombieAggroSoundState();
    const rec = recorder();
    const events: GameEvent[] = [
        { type: 'zombieAggro', id: 'z-far', x: 1000 + 3200, y: 2000 },
        { type: 'zombieAggro', id: 'z-near', x: 1000 + 1000, y: 2000 }, // nearest (1000 px) → loudest
        { type: 'zombieAggro', id: 'z-mid', x: 1000 + 2200, y: 2000 }
    ];
    stepZombieAggroSounds(events, 1000, 2000, 1000, state, rec.fn);
    assert.equal(rec.calls.length, 1, 'из 3 событий аггро за снимок играет ровно 1 крик');
    assert.equal(rec.calls[0].key, 'zombie_scream');
    const expectedVol =
        computeAdaptiveVolume(1000, ZOMBIE_SCREAM_MAX_HEAR_DIST, ZOMBIE_SCREAM_FAR_RATIO) * ZOMBIE_SCREAM_VOLUME;
    assert.ok(Math.abs(rec.calls[0].volume - expectedVol) < 1e-9, 'громкость взята по ближайшему зомби');
    const firstRate = rec.calls[0].rate;

    // After 200 ms: silence.
    stepZombieAggroSounds(events, 1000, 2000, 1200, state, rec.fn);
    assert.equal(rec.calls.length, 1, 'повтор через 200 мс подавлен интервалом');
    // After the full interval: plays again with a different rate from the cycle.
    stepZombieAggroSounds(events, 1000, 2000, 1000 + ZOMBIE_AGGRO_SCREAM_INTERVAL_MS, state, rec.fn);
    assert.equal(rec.calls.length, 2, 'после ZOMBIE_AGGRO_SCREAM_INTERVAL_MS крик повторяется');
    assert.notEqual(rec.calls[1].rate, firstRate);

    // Beyond ZOMBIE_SCREAM_MAX_HEAR_DIST it remains silent even after a long time.
    stepZombieAggroSounds(
        [{ type: 'zombieAggro', id: 'z-too-far', x: 1000 + ZOMBIE_SCREAM_MAX_HEAR_DIST + 50, y: 2000 }],
        1000,
        2000,
        10_000,
        state,
        rec.fn
    );
    assert.equal(rec.calls.length, 2, 'событие за пределами дальности слышимости отбрасывается на клиенте');

    // At distance 3500 px (beyond computeShotVolume’s 2200 px!), call volume remains noticeable at ≥ 0.15.
    const farRec = recorder();
    stepZombieAggroSounds(
        [{ type: 'zombieAggro', id: 'z-3500', x: 3500, y: 0 }],
        0,
        0,
        20_000,
        initialZombieAggroSoundState(),
        farRec.fn
    );
    assert.equal(farRec.calls.length, 1, 'аггро с 3500 px озвучивается');
    assert.equal(farRec.calls[0].key, 'zombie_scream');
    assert.ok(
        farRec.calls[0].volume >= 0.15,
        `на 3500 px крик слышно хорошо: volume=${farRec.calls[0].volume.toFixed(3)}`
    );
    assert.ok(farRec.calls[0].rate >= 0.95 && farRec.calls[0].rate <= 1.06);
});
