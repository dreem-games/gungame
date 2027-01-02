export const BAR_STEPS = 16;
export type Intensity = 'quiet' | 'pulse' | 'combat';
export interface ScoreEvent {
    layer: 'bass' | 'pad' | 'lead' | 'counter' | 'kick' | 'snare' | 'hat' | 'heart';
    freqHz: number;
    steps: number;
    velocity: number;
}

// Bass separately; the upper voices contain the third, fifth, seventh and ninth.
const dm = { root: 38, pad: [53, 57, 60, 64] };
const bb = { root: 34, pad: [50, 57, 60, 65] };
const gm = { root: 43, pad: [53, 58, 62, 69] };
const eb = { root: 39, pad: [55, 58, 62, 65] };
const a7b9 = { root: 33, pad: [55, 58, 61, 64] };
export const HARMONY = [dm, bb, dm, bb, gm, eb, gm, a7b9] as const;

type Note = readonly [step: number, midi: number, steps: number];
export const LEITMOTIF: readonly Note[] = [
    [0, 62, 3],
    [4, 69, 4],
    [10, 65, 1],
    [12, 64, 3],
    [16, 65, 2],
    [20, 62, 2],
    [23, 60, 1],
    [24, 62, 3]
];
// Two responses to the descending tail of the theme. The second enters a sixteenth note later.
const ANSWER: readonly Note[] = [
    [0, 70, 3],
    [4, 69, 2],
    [7, 67, 1],
    [8, 65, 4],
    [17, 64, 2],
    [21, 62, 1],
    [23, 61, 1],
    [24, 57, 5]
];

export function midiToFreq(midi: number): number {
    return 440 * 2 ** ((midi - 69) / 12);
}

function melody(bar: number, step: number, decorated: boolean): Note | undefined {
    const phrase = Math.floor((bar % 8) / 2);
    const cycle = Math.floor(bar / 8) % 4;
    const pos = (bar % 2) * BAR_STEPS + step;
    if (phrase === 3) return ANSWER.find(([at]) => at === pos);
    const shift = phrase === 2 ? 5 : 0;
    const ornament = phrase === 1 || decorated || cycle === 2;
    if (ornament && pos === 3) return [pos, 67 + shift, 0.8];
    if (ornament && pos === 15) return [pos, 67 + shift, 0.7];
    // Subsequent statements vary the pickup, articulation and upper voice of the cadence.
    if (cycle % 2 && pos === 9) return [pos, 67 + shift, 0.8];
    if (cycle === 3 && pos === 28) return [pos, 69 + shift, 2];
    const note = LEITMOTIF.find(([at]) => at === pos);
    if (!note) return;
    if (phrase === 1 && pos === 23) return [pos, 58, 1];
    const midi = phrase === 1 && pos === 24 ? 60 : note[1];
    const length = pos === 24 && cycle % 2 ? 2 : note[2];
    return [pos, midi + shift, length];
}

export function scoreStep(bar: number, step: number, mode: Intensity, tired: boolean): ScoreEvent[] {
    const { root, pad } = HARMONY[bar % HARMONY.length];
    const events: ScoreEvent[] = [];
    const combat = mode === 'combat';
    const quiet = mode === 'quiet';
    if (step === 0) {
        for (const midi of pad) events.push({ layer: 'pad', freqHz: midiToFreq(midi), steps: 16, velocity: 0.72 });
    }
    const note = melody(bar, step, !quiet && !tired);
    if (note)
        events.push({
            layer: 'lead',
            freqHz: midiToFreq(note[1]),
            steps: note[2],
            velocity: note[2] < 1 ? 0.48 : step % 4 === 0 ? 1 : 0.75
        });
    if (step % (quiet ? 8 : combat ? 2 : 4) === 0) {
        const offset = [0, 12, 7, 0, 12, 7, 0, 7][step / 2];
        events.push({
            layer: 'bass',
            freqHz: midiToFreq(root + offset),
            steps: quiet ? 6 : combat ? 1.8 : 3,
            velocity: step % 4 === 0 ? 1 : 0.72
        });
    }
    if (!quiet && (step % 4 === 2 || (combat && !tired && step % 2 === 0))) {
        events.push({ layer: 'hat', freqHz: 4800, steps: 0.32, velocity: step % 4 === 2 ? 0.85 : 0.45 });
    }
    if (combat) {
        if (step % 4 === 0) events.push({ layer: 'kick', freqHz: 130, steps: 1.75, velocity: 0.95 });
        if (step % 8 === 4) events.push({ layer: 'snare', freqHz: 1800, steps: 1.2, velocity: 0.9 });
        const shortRest = bar % 8 === 7 || Math.floor(bar / 8) % 4 === 3;
        if (!tired && bar % 2 === 1 && (step === 14 || (step === 13 && !shortRest))) {
            events.push({
                layer: 'counter',
                freqHz: midiToFreq(pad[step === 13 ? 3 : 1] + 12),
                steps: step === 13 ? 0.9 : 1.8,
                velocity: 0.62
            });
        }
    }
    return events;
}
