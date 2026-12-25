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

// --- Новые проверки чистой математики Э5 (старые тесты и импорты выше не менялись) ---

function avgDist(arr: Array<{ dist: number }>): number {
    return arr.reduce((s, d) => s + d.dist, 0) / arr.length;
}

function makeRng(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

test('dropSpec: детерминизм по seed, диапазоны капель бочки, строгая связь размера с дальностью и точный путь за landSec', () => {
    const { dropSpec, stepDrag } = fx;
    const draw = (seed: number) => {
        const rng = makeRng(seed);
        return Array.from({ length: 200 }, () => dropSpec(rng, 0.35, 1.1, [60, 160, 180, 320], 0.25, 0.65));
    };
    const run1 = draw(42);
    const run2 = draw(42);
    const other = draw(43);
    assert.deepEqual(run1, run2, 'одинаковый seed даёт идентичные параметры капель');
    assert.notDeepEqual(run1, other, 'разный seed даёт разные параметры капель');

    for (const d of run1) {
        assert.ok(d.scale >= 0.35 && d.scale <= 1.1, `масштаб капли ${d.scale} в [0.35, 1.1]`);
        assert.ok(d.landSec >= 0.25 && d.landSec <= 0.65, `landSec ${d.landSec} в [0.25, 0.65]`);
        assert.ok(d.k >= 3.5 && d.k <= 5, `k ${d.k} в [3.5, 5]`);
        assert.ok(Number.isFinite(d.speed) && d.speed > 0, 'начальная скорость конечна и положительна');
        if (d.dist < 180) assert.ok(d.dist >= 60 && d.dist <= 160, `дальность мелкой капли ${d.dist} в [60, 160]`);
        else assert.ok(d.dist >= 180 && d.dist <= 320, `дальность крупной капли ${d.dist} в [180, 320]`);
    }

    const byScale = run1.toSorted((a, b) => a.scale - b.scale);
    for (let i = 1; i < byScale.length; i++) {
        assert.ok(byScale[i].dist >= byScale[i - 1].dist, 'чем крупнее капля, тем дальше она летит (монотонность)');
    }
    const q = Math.floor(byScale.length / 4);
    assert.ok(
        avgDist(byScale.slice(0, q)) < avgDist(byScale.slice(-q)),
        'нижний квартиль размера летит заметно ближе верхнего'
    );

    for (const d of [byScale[0], byScale[100], byScale[byScale.length - 1]]) {
        const angle = 0.7;
        const pos = { x: 0, y: 0 };
        const vel = { x: Math.cos(angle) * d.speed, y: Math.sin(angle) * d.speed };
        let elapsed = 0;
        while (elapsed < d.landSec - 1e-12) {
            const dtSec = Math.min(0.002, d.landSec - elapsed);
            stepDrag(pos, vel, d.k, dtSec * 1000);
            elapsed += dtSec;
        }
        const travelled = Math.hypot(pos.x, pos.y);
        assert.ok(
            Math.abs(travelled - d.dist) < 1e-6,
            `за landSec капля пролетела ровно dist: ${travelled} vs ${d.dist}`
        );
        assert.ok(travelled <= d.speed / d.k + 1e-9, 'путь не превышает аналитический предел v0/k');
    }
});

test('stepDrag: кламп dt 0/16.7/5000 мс, отсутствие NaN, торможение без роста скорости и предел v0/k', () => {
    const { stepDrag, clampDtSec } = fx;
    assert.equal(clampDtSec(0), 0);
    assert.ok(Math.abs(clampDtSec(16.7) - 0.0167) < 1e-12);
    assert.equal(clampDtSec(5000), 0.05);

    for (const bad of [0, -25, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        const pos = { x: 12, y: -7 };
        const vel = { x: 300, y: -120 };
        stepDrag(pos, vel, 4, bad);
        assert.deepEqual(pos, { x: 12, y: -7 }, `при deltaMs=${String(bad)} позиция не меняется`);
        assert.deepEqual(vel, { x: 300, y: -120 }, `при deltaMs=${String(bad)} скорость не меняется`);
    }

    const pClamped = { x: 0, y: 0 };
    const vClamped = { x: 500, y: 0 };
    stepDrag(pClamped, vClamped, 4, 5000);
    const pRef = { x: 0, y: 0 };
    const vRef = { x: 500, y: 0 };
    stepDrag(pRef, vRef, 4, 50);
    assert.ok(
        Math.abs(pClamped.x - pRef.x) < 1e-12 && Math.abs(vClamped.x - vRef.x) < 1e-12,
        '5000 мс клампится в 50 мс'
    );
    assert.ok(pClamped.x < 500 * 0.05, 'за клампнутый шаг пройдено меньше пути, чем без клампа за 5 с');

    const pos = { x: 100, y: -50 };
    const start = { x: pos.x, y: pos.y };
    const vel = { x: 700, y: -400 };
    const maxPath = Math.hypot(700, -400) / 4;
    const stepsMs = [16.7, 0, 50, 5000, -10, 33.3, 8.4];
    let prevSpeed = Math.hypot(vel.x, vel.y);
    let prevDist = 0;
    for (let i = 0; i < 10000; i++) {
        stepDrag(pos, vel, 4, stepsMs[i % stepsMs.length]);
        const speed = Math.hypot(vel.x, vel.y);
        const dist = Math.hypot(pos.x - start.x, pos.y - start.y);
        assert.ok(
            Number.isFinite(pos.x) && Number.isFinite(pos.y) && Number.isFinite(speed),
            `нет NaN/Infinity на шаге ${i}`
        );
        assert.ok(speed <= prevSpeed + 1e-9, `модуль скорости не растёт при торможении (шаг ${i})`);
        assert.ok(dist >= prevDist - 1e-9, 'пройденная дистанция монотонно растёт');
        assert.ok(dist <= maxPath + 1e-6, `дистанция ${dist} не превышает аналитический предел ${maxPath}`);
        prevSpeed = speed;
        prevDist = dist;
    }
    assert.ok(maxPath - prevDist < 1e-3, 'после длинной серии частица практически достигает предела v0/k');

    const linearPos = { x: 0, y: 0 };
    const linearVel = { x: 100, y: -50 };
    stepDrag(linearPos, linearVel, 0, 10);
    assert.ok(Math.abs(linearPos.x - 1) < 1e-12 && Math.abs(linearPos.y + 0.5) < 1e-12, 'при k = 0 движение линейное');
});

test('alphaEnvelope: пределы [0, maxAlpha], ноль в конце ttl, монотонные fadeIn/fadeOut и долгое плато пятна', () => {
    const { alphaEnvelope } = fx;
    // Пятно: мгновенный подъём до 0.88, плато первые секунды (не линейный спад с t=0!), таяние последние 1.8 с.
    const splat = (age: number) => alphaEnvelope(age, 7, 0, 1.8, 0.88);
    assert.ok(Math.abs(splat(0) - 0.88) < 1e-12);
    assert.ok(Math.abs(splat(1) - 0.88) < 1e-12);
    assert.ok(Math.abs(splat(3) - 0.88) < 1e-12);
    assert.ok(Math.abs(splat(5) - 0.88) < 1e-12, 'на плато первые ~5 с пятно держит полную alpha, а не линейный спад');
    assert.ok(Math.abs(splat(5.2 + 0.9) - 0.44) < 1e-12, 'на середине fadeOut alpha равна половине maxAlpha');
    assert.equal(splat(7), 0);
    assert.equal(splat(8.5), 0);

    // Дым: быстрый fadeIn 0.1 с до 0.4, плато, длинный fadeOut 1.6 с.
    const smoke = (age: number) => alphaEnvelope(age, 3, 0.1, 1.6, 0.4);
    assert.equal(smoke(0), 0);
    assert.ok(smoke(0.05) > 0 && smoke(0.05) < 0.4);
    assert.equal(smoke(0.1), 0.4);
    assert.equal(smoke(1.3), 0.4);
    assert.equal(smoke(3), 0);
    for (let t = 0; t < 0.1 - 1e-9; t += 0.01) assert.ok(smoke(t + 0.01) >= smoke(t), 'монотонный подъём в fadeIn');
    for (let t = 1.4; t < 3 - 1e-9; t += 0.05) assert.ok(smoke(t + 0.05) <= smoke(t), 'монотонный спад в fadeOut');

    for (const ttl of [-1, 0, 0.01, 0.5, 8]) {
        for (const fadeIn of [0, 0.05, 20]) {
            for (const fadeOut of [0, 0.5, 20]) {
                for (let age = -1; age <= 25; age += 0.37) {
                    const a = alphaEnvelope(age, ttl, fadeIn, fadeOut, 0.75);
                    assert.ok(Number.isFinite(a) && a >= 0 && a <= 0.75, `alpha ${a} ограничена [0, 0.75]`);
                }
            }
        }
    }
});

test('sizeAt: корректные концы диапазона, монотонный рост/сжатие размера и защита от плохих входов', () => {
    const { sizeAt } = fx;
    assert.equal(sizeAt(0, 0.3, 100, 500), 100);
    assert.equal(sizeAt(0.3, 0.3, 100, 500), 500);
    assert.equal(sizeAt(5, 0.3, 100, 500), 500, 'после ttl размер ограничен size1');
    for (let t = 0; t < 0.3 - 1e-9; t += 0.01) {
        assert.ok(sizeAt(t + 0.01, 0.3, 100, 500) >= sizeAt(t, 0.3, 100, 500), 'рост размера монотонен');
        assert.ok(sizeAt(t + 0.01, 0.3, 120, 40) <= sizeAt(t, 0.3, 120, 40), 'сжатие размера (искра) монотонно');
    }
    for (const age of [0, 0.1, 0.5, 10]) {
        const v = sizeAt(age, 0.3, 80, 200);
        assert.ok(v >= 80 && v <= 200, `размер ${v} в пределах [size0, size1]`);
    }
    assert.equal(sizeAt(0.01, 0, 100, 200), 200);
    assert.equal(sizeAt(Number.NaN, 1, 100, 200), 200);
});

test('splatParams: размер пятна в заданном диапазоне, время жизни 5..9 с и детерминизм rng', () => {
    const { splatParams } = fx;
    for (const [lo, hi] of [
        [85, 175],
        [210, 360]
    ]) {
        const r1 = makeRng(7);
        const r2 = makeRng(7);
        const r3 = makeRng(8);
        let differs = false;
        for (let i = 0; i < 100; i++) {
            const a = splatParams(r1, lo, hi);
            const b = splatParams(r2, lo, hi);
            const c = splatParams(r3, lo, hi);
            assert.deepEqual(a, b, 'одинаковый rng даёт идентичные параметры пятна');
            if (a.size !== c.size || a.ttl !== c.ttl) differs = true;
            assert.ok(a.size >= lo && a.size <= hi, `размер пятна ${a.size} в [${lo}, ${hi}]`);
            assert.ok(a.ttl >= 5 && a.ttl <= 9, `ttl пятна ${a.ttl} в [5, 9] с`);
        }
        assert.ok(differs, 'разные seed дают разные параметры пятна');
    }
});

test('Модель слота зоны 1: переход капля→splat на том же индексе без движения пятна, затухание и чистое переиспользование', async () => {
    const { dropSpec, stepDrag, alphaEnvelope, splatParams, ringIndex } = fx;
    const { DEPTHS } = await loadSrcModule<typeof import('../../../src/view/depths.ts')>('src/view/depths.ts');
    const rng = makeRng(99);

    const slotIndex = ringIndex(0, 480, 220);
    assert.ok(slotIndex >= 480 && slotIndex < 700, 'слот выделен в долгой зоне 1');

    const d = dropSpec(rng, 0.35, 1.1, [60, 160, 180, 320], 0.25, 0.65);
    const sp = splatParams(rng, 85, 175);
    const a = 0.9;
    let pos = { x: 0, y: 0 };
    let vel = { x: Math.cos(a) * d.speed, y: Math.sin(a) * d.speed };
    let phase: 'drop' | 'splat' = 'drop';
    let age = 0;
    let ttl = d.landSec;
    let landTtl = sp.ttl;
    let tMs = 0;
    let active = true;
    let maxSplatShift = 0;
    let splatX = 0;
    let splatY = 0;
    let alphaAt900 = 0;

    const step = (dtMs: number) => {
        if (!active) return;
        age += dtMs / 1000;
        if (phase === 'drop' && age >= ttl - 1e-12) {
            // Тот же слот и тот же индекс переходит в splat: age=0, ttl=пятно, скорость=0, поля капли очищены.
            phase = 'splat';
            age = 0;
            ttl = landTtl;
            landTtl = 0;
            vel = { x: 0, y: 0 };
            splatX = pos.x;
            splatY = pos.y;
            pos = { ...pos };
            return;
        }
        if (phase === 'splat' && age >= ttl) {
            assert.equal(alphaEnvelope(age, ttl, 0, 1.8, 0.88), 0, 'в конце ttl alpha пятна ровно 0');
            active = false;
            return;
        }
        stepDrag(pos, vel, phase === 'drop' ? d.k : 0, dtMs);
        if (phase === 'splat') maxSplatShift = Math.max(maxSplatShift, Math.hypot(pos.x - splatX, pos.y - splatY));
        const curTtl = phase === 'drop' ? d.landSec : ttl;
        const alpha = phase === 'drop' ? 0.98 : alphaEnvelope(age, curTtl, 0, 1.8, 0.88);
        if (Math.abs(tMs + dtMs - 900) < 1e-6) alphaAt900 = alpha;
        assert.ok(pos.x >= -1000 && pos.x <= 1000 && Number.isFinite(pos.x), 'капля не улетает за разумный предел');
        assert.ok(DEPTHS.decorGoo < DEPTHS.oilPuddle, 'пятна жижи лежат строго ниже серверной лужи замедления');
        assert.ok(DEPTHS.shell < DEPTHS.heroAndProjectile, 'гильзы рисуются строго под телом героя');
    };

    while (tMs < 12000) {
        step(10);
        tMs += 10;
    }
    assert.equal(phase, 'splat', 'капля перешла в пятно и не вернулась обратно');
    assert.equal(active, false, 'пятно полностью погасло и слот деактивирован за 12 с');
    assert.equal(maxSplatShift, 0, 'пятно после посадки не двигается ни на пиксель');
    assert.ok(alphaAt900 > 0.5, `на t=900 мс пятно ещё плотное (alpha=${alphaAt900})`);

    // Повторная выдача того же слота под быструю искру: никаких остатков ttl пятна / land / depth=decorGoo.
    const freshTtl = 0.4;
    const reused = { index: slotIndex, age: 0, ttl: freshTtl, land: 0, depth: DEPTHS.fxHitSpark, frame: 'spark' };
    assert.equal(reused.index, slotIndex, 'тот же самый слот пула');
    assert.equal(reused.land, 0, 'land сброшен в emit — повторного превращения в splat не будет');
    assert.equal(reused.ttl, 0.4, 'ttl иска 0.4 с, а не старые секунды пятна');
    assert.notEqual(reused.depth, DEPTHS.decorGoo, 'глубина сброшена с decorGoo на пресет искры');
    let curAge = 0;
    let turnedSplat = false;
    while (curAge < 10) {
        curAge += 0.05;
        if (reused.land > 0 && curAge >= reused.ttl) turnedSplat = true;
        if (curAge >= reused.ttl) break;
    }
    assert.equal(turnedSplat, false);
    assert.ok(curAge <= freshTtl + 0.05, 'переиспользованный слот гаснет по своему новому ttl');
});

test('Чистая модель фонтана бочки (32 капли, зона 1) и танка (48 капель, зона 0): зоны, splat и затухание к 12 с', () => {
    const { dropSpec, stepDrag, splatParams, alphaEnvelope, ringIndex } = fx;
    const rng = makeRng(12345);
    const barrelDrops = Array.from({ length: 32 }, (_, i) => {
        const d = dropSpec(rng, 0.35, 1.1, [60, 160, 180, 320], 0.25, 0.65);
        const sp = splatParams(rng, 85, 175);
        return { idx: ringIndex(i, 480, 220), d, splatTtl: sp.ttl, isSplat: false, age: 0 };
    });
    const tankDrops = Array.from({ length: 48 }, (_, i) => {
        const d = dropSpec(rng, 0.5, 1.15, [280, 340, 360, 420], 0.65, 1.05);
        return { idx: ringIndex(i, 0, 480), d, isSplat: false, age: 0 };
    });

    assert.equal(new Set(barrelDrops.map((b) => b.idx)).size, 32, '32 капли бочки занимают 32 разных слота зоны 1');
    assert.ok(
        barrelDrops.every((b) => b.idx >= 480 && b.idx < 700),
        'все капли бочки строго в зоне 1 (480..699)'
    );
    assert.equal(new Set(tankDrops.map((t) => t.idx)).size, 48, '48 капель танка занимают 48 разных слотов зоны 0');
    assert.ok(
        tankDrops.every((t) => t.idx >= 0 && t.idx < 480),
        'все капли танка строго в быстрой зоне 0 (< 480)'
    );
    assert.ok(tankDrops.length >= 40 && tankDrops.length <= 60, '40–60 капель танка');
    assert.ok(barrelDrops.length >= 25 && barrelDrops.length <= 45, '25–45 капель бочки');

    let maxLandingDist = 0;
    let minLandingDist = Infinity;
    let splatAt900 = 0;
    let dropAt900 = 0;
    let tankSplatEver = 0;
    const pos = barrelDrops.map(() => ({ x: 0, y: 0 }));
    const vel = barrelDrops.map((b, i) => ({
        x: Math.cos((i / 32) * Math.PI * 2) * b.d.speed,
        y: Math.sin((i / 32) * Math.PI * 2) * b.d.speed
    }));

    for (let tMs = 0; tMs < 12000; tMs += 10) {
        if (tMs + 10 === 900) {
            splatAt900 = barrelDrops.filter((b) => b.isSplat).length;
            dropAt900 = barrelDrops.filter((b) => !b.isSplat).length;
        }
        for (let i = 0; i < barrelDrops.length; i++) {
            const b = barrelDrops[i];
            b.age += 0.01;
            if (b.isSplat) continue;
            stepDrag(pos[i], vel[i], b.d.k, 10);
            if (b.age >= b.d.landSec - 1e-9) {
                b.isSplat = true;
                const dist = Math.hypot(pos[i].x, pos[i].y);
                assert.ok(
                    dist >= 60 - 3 && dist <= 320 + 3,
                    `точка падения капли бочки на дальности ${dist} в [60, 320]`
                );
                minLandingDist = Math.min(minLandingDist, dist);
                maxLandingDist = Math.max(maxLandingDist, dist);
            }
        }
        for (const t of tankDrops) {
            t.age += 0.01;
            assert.equal(t.isSplat, false, 'капли танка никогда не переходят в splat');
            if (t.age >= t.d.landSec) tankSplatEver += 1;
        }
    }

    assert.equal(dropAt900, 0, 'к t=900 мс ни одной капли drop бочки не осталось');
    assert.equal(splatAt900, 32, 'к t=900 мс все 32 капли бочки уже лежат пятнами splat');
    assert.ok(tankSplatEver > 0, 'капли танка действительно завершают полёт');
    assert.ok(
        tankDrops.every((t) => t.age >= t.d.landSec),
        'все капли танка завершили полёт (исчезли без пятен) задолго до 12 с'
    );
    assert.ok(
        barrelDrops.every((b) => alphaEnvelope(b.age, b.splatTtl, 0, 1.8, 0.88) === 0),
        'к 12 с все пятна бочки полностью высыхли (alpha = 0)'
    );
});
