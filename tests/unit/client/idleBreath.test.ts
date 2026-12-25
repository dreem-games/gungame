import assert from 'node:assert/strict';
import test from 'node:test';

import { BARREL_LOCAL_Y } from '../../../shared/constants.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { IdleBreath, BREATH_PERIOD_SEC, BREATH_SCALE_AMP } =
    await loadSrcModule<typeof import('../../../src/player/idleBreath.ts')>('src/player/idleBreath.ts');

const DT = 1 / 60;

function run(breath: InstanceType<typeof IdleBreath>, n: number, state: 'idle' | 'move' | 'dead'): number[] {
    const out: number[] = [];
    for (let i = 0; i < n; i++) out.push(breath.update(DT, state));
    return out;
}

function spread(rows: number[]): number {
    return Math.max(...rows) - Math.min(...rows);
}

test('дыхание в покое плавно нарастает, период 2.5–3 с, амплитуда около ±1.8%, сдвиг ствола < 1 px', () => {
    assert.ok(BREATH_PERIOD_SEC >= 2.5 && BREATH_PERIOD_SEC <= 3.0, `период ${BREATH_PERIOD_SEC} вне 2.5–3 с`);
    assert.ok(BREATH_SCALE_AMP >= 0.01 && BREATH_SCALE_AMP <= 0.02, 'амплитуда масштаба около 1.5–2%');
    assert.ok(BARREL_LOCAL_Y * BREATH_SCALE_AMP < 1, 'сдвиг дула поперёк ствола меньше 1 px — лазер остаётся в стволе');

    const b = new IdleBreath();
    const first = b.update(DT, 'idle');
    assert.equal(first, 1, 'первый кадр покоя начинается строго с scale = 1 без скачка');

    const seq = run(b, 15 * 60, 'idle');
    let maxJump = 0;
    for (let i = 1; i < seq.length; i++) maxJump = Math.max(maxJump, Math.abs(seq[i] - seq[i - 1]));
    assert.ok(maxJump < 0.001, `изменение scale между соседними кадрами плавное (max ${maxJump})`);

    // Плавный разгон: первая секунда ближе к 1, чем пятая секунда.
    assert.ok(
        spread(seq.slice(0, 60)) < spread(seq.slice(300, 360)) * 0.6,
        'огибающая разгоняется постепенно, а не скачком'
    );

    const settled = run(b, 600, 'idle');
    const peaks: number[] = [];
    for (let i = 1; i < settled.length - 1; i++) {
        if (settled[i - 1] < settled[i] && settled[i] >= settled[i + 1]) peaks.push(i);
    }
    assert.ok(peaks.length >= 3, `на 10 с окна есть повторяющиеся циклы дыхания (пиков ${peaks.length})`);
    for (let i = 1; i < peaks.length; i++) {
        const period = (peaks[i] - peaks[i - 1]) * DT;
        assert.ok(
            Math.abs(period - BREATH_PERIOD_SEC) < 0.04,
            `период цикла ${period.toFixed(3)} ≈ ${BREATH_PERIOD_SEC} с`
        );
    }
    const maxS = Math.max(...settled);
    const minS = Math.min(...settled);
    assert.ok(Math.abs(maxS - (1 + BREATH_SCALE_AMP)) < 1e-9, `пик scale ${maxS} ≈ 1 + amp`);
    assert.ok(Math.abs(minS - (1 - BREATH_SCALE_AMP)) < 1e-9, `минимум scale ${minS} ≈ 1 - amp`);
});

test('при движении дыхание плавно гаснет и после settle даёт строгий scale = 1; пауза сразу даёт scale = 1', () => {
    const b = new IdleBreath();
    run(b, 900, 'idle');
    const untilPeak: number[] = [];
    for (let i = 0; i < 200; i++) {
        const s = b.update(DT, 'idle');
        untilPeak.push(s);
        if (s > 1 + BREATH_SCALE_AMP - 0.0005) break;
    }
    const peakS = untilPeak[untilPeak.length - 1];
    assert.ok(peakS > 1 + BREATH_SCALE_AMP - 0.0005, 'дошли до пика дыхания перед движением');

    const moving = run(b, 120, 'move');
    assert.ok(
        Math.abs(moving[0] - 1) > 0.005,
        `на первом кадре движения дыхание гаснет плавно (scale ${moving[0]}), а не мгновенно`
    );
    assert.ok(moving[1] < moving[0], 'при спаде от положительного пика scale плавно убывает к 1');
    for (let i = 1; i < 40; i++) {
        assert.ok(Math.abs(moving[i] - 1) <= Math.abs(moving[i - 1] - 1) + 1e-12, 'отклонение от 1 монотонно затухает');
    }
    for (const s of run(b, 120, 'move')) assert.equal(s, 1, 'в движении после settle scale строго равен 1');

    run(b, 900, 'idle');
    assert.notEqual(b.update(DT, 'idle'), 1, 'контроль: в покое дыхание активно перед паузой');
    assert.equal(b.update(0, 'idle'), 1, 'пауза dtSec = 0 даёт строгий scale = 1');
    assert.equal(b.update(-0.016, 'move'), 1, 'отрицательный dtSec безопасен');
    assert.equal(b.update(Number.NaN, 'idle'), 1, 'NaN dtSec безопасен');

    const shortStep = new IdleBreath();
    run(shortStep, 900, 'idle');
    for (let i = 0; i < 200 && shortStep.update(DT, 'idle') < 1.0175; i++) {
        // доводим фазу близко к пику синуса перед коротким шагом
    }
    const moveBlip = run(shortStep, 3, 'move');
    const backIdle = shortStep.update(DT, 'idle');
    assert.ok(
        Math.abs(backIdle - moveBlip[moveBlip.length - 1]) < 0.002,
        `короткий шаг туда-обратно не даёт скачка scale (было ${moveBlip[moveBlip.length - 1]}, стало ${backIdle})`
    );
});

test('при смерти scale строго 1 с первого кадра и на трупе, после респавна дыхание разгоняется с 1 без скачка', () => {
    const b = new IdleBreath();
    run(b, 900, 'idle');
    let hot = 1;
    for (let i = 0; i < 200 && hot < 1 + BREATH_SCALE_AMP - 0.0005; i++) hot = b.update(DT, 'idle');
    assert.ok(hot > 1.01, 'дыхание разогрето перед смертью');

    assert.equal(b.update(DT, 'dead'), 1, 'в кадр смерти scale мгновенно строго 1');
    for (const s of run(b, 90, 'dead')) assert.equal(s, 1, 'труп не дышит: scale строго 1');
    for (const s of run(b, 30, 'move')) assert.equal(s, 1, 'движение сразу после смерти/респавна даёт строгий scale 1');

    const reviveStart = run(b, 15, 'idle');
    assert.equal(reviveStart[0], 1, 'после респавна дыхание стартует с ровно scale = 1');
    for (let i = 1; i < reviveStart.length; i++) {
        assert.ok(
            Math.abs(reviveStart[i] - reviveStart[i - 1]) < 0.0008,
            'после респавна нет резкого скачка масштаба между соседними кадрами'
        );
    }
    assert.ok(Math.max(...reviveStart.slice(0, 5).map((s) => Math.abs(s - 1))) < 0.0015, 'разгон стартует мягко');
    const later = run(b, 300, 'idle');
    assert.ok(
        Math.max(...later) > 1 + BREATH_SCALE_AMP * 0.85,
        'в покое после респавна дыхание выходит на рабочую амплитуду'
    );
});
