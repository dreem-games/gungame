import assert from 'node:assert/strict';
import test from 'node:test';

import type { Intensity } from '../../../src/view/musicScore.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const { scoreStep, HARMONY, BAR_STEPS } =
    await loadSrcModule<typeof import('../../../src/view/musicScore.ts')>('src/view/musicScore.ts');

function midi(hz: number): number {
    return Math.round(69 + 12 * Math.log2(hz / 440));
}
function phrase(firstBar: number) {
    const notes = [];
    for (let i = 0; i < 32; i++) {
        const lead = scoreStep(firstBar + Math.floor(i / 16), i % 16, 'quiet', false).find((e) => e.layer === 'lead');
        if (lead) notes.push({ step: i, pitch: midi(lead.freqHz), length: lead.steps });
    }
    return notes;
}

// Compare intervals between six beats in the original rhythm; a missing beat is a mismatch.
function contour(notes: ReturnType<typeof phrase>) {
    const pitches = [0, 4, 12, 16, 20, 24].map((step) => notes.find((n) => n.step === step)?.pitch ?? NaN);
    return pitches.slice(1).map((pitch, i) => pitch - pitches[i]);
}
function similarity(notes: ReturnType<typeof phrase>, reference: number[]) {
    return contour(notes).filter((delta, i) => delta === reference[i]).length / reference.length;
}

test('Тема: квинта и вздох узнаются в украшениях и секвенции, ответ меняет ритм', () => {
    const reference = contour(phrase(0));
    assert.deepEqual(reference, [7, -5, 1, -3, 0]);
    const variants = new Set<string>();
    const rhythms = new Set<string>();
    for (let bar = 0; bar < 32; bar += 2) {
        const notes = phrase(bar);
        variants.add(JSON.stringify(notes));
        rhythms.add(JSON.stringify(notes.map((n) => [n.step, n.length])));
        if (bar % 8 === 6) assert.ok(similarity(notes, reference) <= 0.2);
        else assert.ok(similarity(notes, reference) >= 0.8);
        assert.ok(notes.reduce((sum, n) => sum + n.length, 0) <= 32 * 0.7);
        assert.ok(new Set(notes.map((n) => n.length)).size >= 3);
    }
    assert.ok(variants.size >= 8);
    assert.ok(rhythms.size >= 4);
    assert.ok(
        similarity(
            phrase(0).map(({ step, length }, i) => ({ step, length, pitch: 60 + i })),
            reference
        ) < 0.4
    );
});

function density(mode: Intensity, tired = false) {
    let count = 0;
    for (let bar = 0; bar < 64; bar++) {
        const chord = HARMONY[bar % HARMONY.length];
        const tones = new Set([chord.root, ...chord.pad].map((n) => n % 12));
        for (let step = 0; step < BAR_STEPS; step++) {
            const events = scoreStep(bar, step, mode, tired);
            assert.deepEqual(events, scoreStep(bar, step, mode, tired));
            if (!step) assert.equal(midi(events.find((e) => e.layer === 'bass')?.freqHz ?? 0), chord.root);
            assert.equal(events.filter((e) => e.layer === 'pad').length, step === 0 ? 4 : 0);
            assert.equal(
                events.some((e) => e.layer === 'kick'),
                mode === 'combat' && step % 4 === 0
            );
            assert.equal(
                events.some((e) => e.layer === 'snare'),
                mode === 'combat' && step % 8 === 4
            );
            if (bar % 2 === 1 && step === 14)
                assert.equal(
                    events.some((e) => e.layer === 'counter'),
                    mode === 'combat' && !tired
                );
            for (const e of events) {
                assert.ok(
                    e.freqHz >= 20 &&
                        e.freqHz <= 6000 &&
                        e.steps > 0 &&
                        Number.isFinite(e.steps) &&
                        e.velocity >= 0 &&
                        e.velocity <= 1
                );
                if (
                    e.layer === 'counter' ||
                    e.layer === 'pad' ||
                    e.layer === 'bass' ||
                    (e.layer === 'lead' && step % 4 === 0)
                ) {
                    assert.ok(tones.has(midi(e.freqHz) % 12), `${bar}:${step} ${e.layer} ${midi(e.freqHz)}`);
                }
                if (['kick', 'snare', 'hat', 'bass', 'counter'].includes(e.layer)) count++;
            }
        }
    }
    return count;
}

test('Пэд-войсинги без полутоновых и целотоновых трений: соседние голоса не ближе малой терции', () => {
    for (const chord of HARMONY) {
        for (let i = 1; i < chord.pad.length; i++) {
            const gap = chord.pad[i] - chord.pad[i - 1];
            assert.ok(
                gap >= 3,
                `кластер в аккорде ${chord.root}: ${chord.pad[i - 1]}→${chord.pad[i]} (${gap} полутона)`
            );
        }
    }
});

test('Два полных цикла: гармония, детерминизм, плотность и усталость', () => {
    const pulse = density('pulse');
    const combat = density('combat');
    assert.ok(density('quiet') < pulse && pulse < combat);
    assert.ok(density('combat', true) < combat);
});
