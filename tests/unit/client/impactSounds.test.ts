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

    // Конкретные значения двухсегментного профиля (knee = 3400, far = 0.32):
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
    // Слушатель в (1000, 2000).
    const events: GameEvent[] = [
        { type: 'impact', id: 'f-far', x: 1800, y: 2000, surface: 'flesh' },
        { type: 'impact', id: 'f-near', x: 1100, y: 2000, surface: 'flesh' }, // 100 px — ближайший flesh
        { type: 'impact', id: 'm-far', x: 2000, y: 2000, surface: 'metal' },
        { type: 'impact', id: 'm-near', x: 1300, y: 2000, surface: 'metal' }, // 300 px — ближайший metal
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

test('stepImpactSounds: независимый троттлинг поверхностей, self-flesh молчит, metal босса играет стрелку', () => {
    const state = initialImpactSoundState();
    const rec = recorder();
    const batch: GameEvent[] = [
        { type: 'impact', id: 'hero', x: 1010, y: 2000, surface: 'flesh' }, // свой герой — молчит!
        { type: 'impact', id: BOSS_ID, x: 1020, y: 2000, surface: 'metal' }, // босс — металл играет даже при своей стрельбе
        { type: 'impact', id: 'box-1', x: 1030, y: 2000, surface: 'wood' },
        { type: 'impact', id: 'wall-1', x: 1040, y: 2000, surface: 'concrete' }
    ];
    stepImpactSounds(batch, 'hero', 1000, 2000, 2000, state, rec.fn);
    assert.deepEqual(
        rec.calls.map((c) => c.key).toSorted(),
        ['impact_concrete', 'impact_metal', 'impact_wood'],
        'свой flesh пропущен (звук урона играет stepDamageSound), остальные 3 поверхности звучат'
    );

    // Первый чужой flesh (id zombie-1) играет и взводит троттлинг flesh, не трогая чужие поверхности.
    const alienFlesh: GameEvent[] = [{ type: 'impact', id: 'zombie-1', x: 1100, y: 2000, surface: 'flesh' }];
    stepImpactSounds(alienFlesh, 'hero', 1000, 2000, 2000, state, rec.fn);
    assert.equal(rec.calls.filter((c) => c.key === 'impact_flesh').length, 1, 'чужой flesh звучит');
    const fleshCountAfterFirst = 1;

    stepImpactSounds(alienFlesh, 'hero', 1000, 2000, 2000 + IMPACT_FLESH_INTERVAL_MS - 5, state, rec.fn);
    assert.equal(
        rec.calls.filter((c) => c.key === 'impact_flesh').length,
        fleshCountAfterFirst,
        'flesh внутри своего интервала молчит'
    );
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
    stepImpactSounds(alienFlesh, 'hero', 1000, 2000, 2000 + IMPACT_FLESH_INTERVAL_MS, state, rec.fn);
    assert.equal(
        rec.calls.filter((c) => c.key === 'impact_flesh').length,
        fleshCountAfterFirst + 1,
        'flesh после своего интервала звучит'
    );

    // Убедимся, что интервал wood и concrete > 0 и отличается/совпадает без влияния на flesh
    assert.ok(IMPACT_WOOD_INTERVAL_MS > 0 && IMPACT_CONCRETE_INTERVAL_MS > 0);
});

test('stepImpactSounds: тишина ниже MIN_PLAY_VOLUME не обновляет lastAtMs и счётчик, rate чередуется детерминированно', () => {
    const state = initialImpactSoundState();
    const rec = recorder();
    // Далеко за IMPACT_SOUND_MAX_DIST — volume = 0, playSound не вызывается.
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

    // Ближний удар в тот же момент времени сразу играет (не заблокирован предыдущей тихой попыткой).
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

    // Порог MIN_PLAY_VOLUME соблюдается на слабых хвостах у границы дальности.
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

test('stepZombieAggroSounds: 1 крик на снимок и не чаще интервала, ближайший источник, дальность до 4000 px и громкость на 3500 px', () => {
    const state = initialZombieAggroSoundState();
    const rec = recorder();
    const events: GameEvent[] = [
        { type: 'zombieAggro', id: 'z-far', x: 1000 + 3200, y: 2000 },
        { type: 'zombieAggro', id: 'z-near', x: 1000 + 1000, y: 2000 }, // ближайший (1000 px) → самый громкий
        { type: 'zombieAggro', id: 'z-mid', x: 1000 + 2200, y: 2000 }
    ];
    stepZombieAggroSounds(events, 1000, 2000, 1000, state, rec.fn);
    assert.equal(rec.calls.length, 1, 'из 3 событий аггро за снимок играет ровно 1 крик');
    assert.equal(rec.calls[0].key, 'zombie_scream');
    const expectedVol =
        computeAdaptiveVolume(1000, ZOMBIE_SCREAM_MAX_HEAR_DIST, ZOMBIE_SCREAM_FAR_RATIO) * ZOMBIE_SCREAM_VOLUME;
    assert.ok(Math.abs(rec.calls[0].volume - expectedVol) < 1e-9, 'громкость взята по ближайшему зомби');
    const firstRate = rec.calls[0].rate;

    // Через 200 мс — тишина.
    stepZombieAggroSounds(events, 1000, 2000, 1200, state, rec.fn);
    assert.equal(rec.calls.length, 1, 'повтор через 200 мс подавлен интервалом');
    // Через полный интервал — играет снова с другим rate из цикла.
    stepZombieAggroSounds(events, 1000, 2000, 1000 + ZOMBIE_AGGRO_SCREAM_INTERVAL_MS, state, rec.fn);
    assert.equal(rec.calls.length, 2, 'после ZOMBIE_AGGRO_SCREAM_INTERVAL_MS крик повторяется');
    assert.notEqual(rec.calls[1].rate, firstRate);

    // За пределом ZOMBIE_SCREAM_MAX_HEAR_DIST молчит даже спустя много времени.
    stepZombieAggroSounds(
        [{ type: 'zombieAggro', id: 'z-too-far', x: 1000 + ZOMBIE_SCREAM_MAX_HEAR_DIST + 50, y: 2000 }],
        1000,
        2000,
        10_000,
        state,
        rec.fn
    );
    assert.equal(rec.calls.length, 2, 'событие за пределами дальности слышимости отбрасывается на клиенте');

    // На дистанции 3500 px (за пределами computeShotVolume 2200 px!) громкость вызова заметная ≥ 0.15.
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
