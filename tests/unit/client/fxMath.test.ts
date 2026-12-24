import assert from 'node:assert/strict';
import test from 'node:test';

import { loadSrcModule } from './srcModuleLoader.ts';

const fx = await loadSrcModule<typeof import('../../../src/view/fxMath.ts')>('src/view/fxMath.ts');

test('hashId: детерминизм, uint32 диапазон и отсутствие коллизий на серии из 200 id', () => {
    const { hashId } = fx;
    const samples = ['', 'box-1', 'barrel-42', 'puddle-9', 'объект-кириллица-🎯'];
    for (const s of samples) {
        const first = hashId(s);
        hashId('другой-id-перед-повтором');
        assert.equal(hashId(s), first, `hashId("${s}") детерминирован`);
        assert.ok(Number.isInteger(first) && first >= 0 && first <= 0xffffffff, `uint32 для "${s}"`);
    }

    const ids = Array.from({ length: 200 }, (_, i) => `obj-${i}`);
    const hashes = ids.map((id) => hashId(id));
    assert.equal(new Set(hashes).size, 200, '200 разных id дают 200 разных uint32 хешей');
});

test('hashId: по модулю 3 и битам 256/512 (как в objectView.ts) все 3 скина и 4 flip-комбинации встречаются', () => {
    const { hashId } = fx;
    const skinCounts = [0, 0, 0];
    const flipCounts = [0, 0, 0, 0];
    const combos = new Set<string>();
    for (let i = 0; i < 200; i++) {
        const h = hashId(`item-${i}`);
        const skin = h % 3;
        const fxBit = (h & 256) !== 0;
        const fyBit = (h & 512) !== 0;
        skinCounts[skin] += 1;
        flipCounts[(fxBit ? 2 : 0) + (fyBit ? 1 : 0)] += 1;
        combos.add(`${skin}:${fxBit ? 1 : 0}:${fyBit ? 1 : 0}`);
    }
    for (const c of skinCounts) assert.ok(c >= 40 && c <= 90, `равномерность скинов, получено ${skinCounts.join(',')}`);
    for (const c of flipCounts) assert.ok(c >= 25 && c <= 80, `равномерность flip, получено ${flipCounts.join(',')}`);
    assert.equal(combos.size, 12, 'все 3 скина × 4 комбинации flipX/flipY реально встречаются');

    const barrelSkins = new Set(Array.from({ length: 40 }, (_, i) => hashId(`barrel-${i}`) % 3));
    assert.deepEqual([...barrelSkins].toSorted(), [0, 1, 2], 'на id бочек все 3 скина встречаются');
});

test('clampDtSec: 0, отрицательные, 16.7 мс, 50 мс, 5000 мс и нечисловые значения', () => {
    const { clampDtSec } = fx;
    assert.equal(clampDtSec(0), 0);
    assert.equal(clampDtSec(-16), 0);
    assert.ok(Math.abs(clampDtSec(16.7) - 0.0167) < 1e-12);
    assert.equal(clampDtSec(50), 0.05);
    assert.equal(clampDtSec(5000), 0.05);
    assert.equal(clampDtSec(Number.NaN), 0);
    assert.equal(clampDtSec(Number.POSITIVE_INFINITY), 0);
    assert.equal(clampDtSec(Number.NEGATIVE_INFINITY), 0);

    for (const v of [0, 0.1, 16.7, 33.3, 49.9, 50, 51, 100, 250, 10000, Number.NaN, Number.POSITIVE_INFINITY]) {
        const out = clampDtSec(v);
        assert.ok(Number.isFinite(out) && out >= 0 && out <= 0.05, `dtSec в [0, 0.05] для ${String(v)}: ${out}`);
    }
});

test('clampDtSec: монотонность и отсутствие NaN на широкой сетке отрицательных и положительных шагов', () => {
    const { clampDtSec } = fx;
    let prev = 0;
    for (let ms = -1000; ms <= 10000; ms += 13.7) {
        const dt = clampDtSec(ms);
        assert.ok(Number.isFinite(dt) && dt >= 0 && dt <= 0.05);
        assert.ok(dt >= prev - 1e-15, `монотонность клампа при ${ms} мс`);
        prev = dt;
    }
});

test('ringIndex: кольцевой индекс строго внутри зоны пула для положительных, больших и отрицательных курсоров', () => {
    const { ringIndex } = fx;
    for (const [start, length] of [
        [0, 480],
        [480, 220]
    ] as const) {
        assert.equal(ringIndex(0, start, length), start);
        assert.equal(ringIndex(length - 1, start, length), start + length - 1);
        assert.equal(ringIndex(length, start, length), start);
        assert.equal(ringIndex(length + 1, start, length), start + 1);
        assert.equal(ringIndex(-1, start, length), start + length - 1);
        assert.equal(ringIndex(-length, start, length), start);
        for (const cursor of [37, 999, 123456, -7, -9999]) {
            const idx = ringIndex(cursor, start, length);
            assert.ok(
                Number.isInteger(idx) && idx >= start && idx < start + length,
                `индекс ${idx} внутри [${start}, ${start + length})`
            );
            assert.equal(
                ringIndex(cursor + 7 * length, start, length),
                idx,
                'сдвиг курсора на целое число длин зоны не меняет слот'
            );
        }
    }
});

test('ringIndex: при насыщении зоны вытесняется старейший слот только своей зоны и пул не переполняется', () => {
    const { ringIndex } = fx;
    const fastStart = 0;
    const fastLen = 480;
    const longStart = 480;
    const longLen = 220;
    const owner = Array.from({ length: fastLen + longLen }, () => -1);
    let fastCursor = 0;
    let longCursor = 0;

    const allocFast = (tag: number): number => {
        const idx = ringIndex(fastCursor++, fastStart, fastLen);
        owner[idx] = tag;
        return idx;
    };
    const allocLong = (tag: number): number => {
        const idx = ringIndex(longCursor++, longStart, longLen);
        owner[idx] = tag;
        return idx;
    };

    const firstFast = Array.from({ length: fastLen }, (_, i) => allocFast(i));
    assert.equal(new Set(firstFast).size, fastLen, 'первая волна занимает ровно 480 уникальных быстрых слотов');
    assert.ok(firstFast.every((i) => i >= 0 && i < 480));
    assert.ok(
        owner.slice(longStart).every((v) => v === -1),
        'быстрая зона не трогает слоты долгой зоны'
    );

    const longTags = Array.from({ length: longLen * 3 + 17 }, (_, tag) => allocLong(tag));
    for (const idx of longTags)
        assert.ok(idx >= longStart && idx < longStart + longLen, 'долгая зона не выходит за 480..699');
    assert.ok(
        owner.slice(0, fastLen).every((v, i) => v === i),
        'насыщение долгой зоны не вытесняет слоты быстрой зоны'
    );

    // Следующий вызов должен перезаписать слот, который был выдан ровно longLen вызовов назад (старейший).
    // Проверяем точное правило вытеснения: каждый переиспользуемый слот содержит самую старую живую метку своей зоны.
    const live = new Map<number, number>();
    let cFast = 0;
    let cLong = 0;
    for (let step = 0; step < 2000; step++) {
        const toLong = step % 3 !== 0;
        const start = toLong ? longStart : fastStart;
        const length = toLong ? longLen : fastLen;
        const cursor = toLong ? cLong++ : cFast++;
        const idx = ringIndex(cursor, start, length);
        assert.ok(idx >= start && idx < start + length);
        if (live.has(idx)) {
            let minLiveTag = Infinity;
            for (const [slotIdx, tag] of live) {
                if (slotIdx >= start && slotIdx < start + length && tag < minLiveTag) minLiveTag = tag;
            }
            assert.equal(
                live.get(idx),
                minLiveTag,
                `шаг ${step}: вытесняется старейший слот своей зоны (${live.get(idx)} против ${minLiveTag})`
            );
        }
        live.set(idx, step);
        assert.ok(live.size <= fastLen + longLen);
    }
    assert.ok(
        [...live.keys()].some((i) => i >= longStart),
        'обе зоны реально использовались'
    );
    assert.ok(
        [...live.keys()].some((i) => i < fastStart + fastLen),
        'быстрая зона реально использовалась'
    );
});
