import type Phaser from 'phaser';

import { HEALTH_MAX, STAMINA_MAX } from '../../shared/constants.ts';
import type { SelfState, SnapshotMessage } from '../../shared/protocol.ts';
import { mulberry32 } from '../../shared/rng.ts';

import {
    MUSIC,
    computeMusicEventPeak,
    computeNearbyThreat,
    initialMusicMood,
    stepMusicMood,
    type MusicMoodState,
    type MusicThreat
} from './musicMood.ts';
import { BAR_STEPS, scoreStep, type Intensity, type ScoreEvent } from './musicScore.ts';

export interface MusicSynthUpdate {
    deltaMs: number;
    self: SelfState | null;
    ready: boolean;
    speed: number;
    running: boolean;
    trigger: boolean;
    dashStarted: boolean;
    remotes: readonly MusicThreat[];
    heroPos: { x: number; y: number };
    suppressed?: boolean; // procedural synthesis falls silent during the horde soundtrack to avoid interfering
    volumeScale?: number; // music volume multiplier 0..1 from menu settings (default 1)
}

interface MusicGraph {
    master: GainNode;
    compressor: DynamicsCompressorNode;
    inputs: Record<ScoreEvent['layer'], AudioNode>;
    strings: BiquadFilterNode;
    melody: GainNode;
    bass: GainNode;
    heart: GainNode;
    noiseBuffer: AudioBuffer;
    nodes: AudioNode[];
}

interface MusicVoice {
    sources: AudioScheduledSourceNode[];
    nodes: AudioNode[];
    startAt: number;
    endAt: number;
}

function disconnectVoice(voice: MusicVoice, stopAt?: number): void {
    if (stopAt !== undefined) {
        for (const source of voice.sources) {
            try {
                source.stop(stopAt);
            } catch {
                /* Already stopped. */
            }
        }
    }
    for (const node of voice.nodes) node.disconnect();
}

const LOOK_AHEAD_SEC = 0.28;
const START_LEAD_SEC = 0.02;
const MAX_STEPS_PER_UPDATE = 8;
const MAX_ACTIVE_VOICES = 24;
const PARAM_SMOOTH_SEC = 0.05;
const BACKGROUND_GAP_MS = 500;

function clampFreq(freq: number, sampleRate: number): number {
    const upper = Math.max(40, Math.min(16000, sampleRate * 0.45));
    return Number.isFinite(freq) ? Math.max(20, Math.min(freq, upper)) : 220;
}

// Without cancel*, the automation event list grows every frame for the entire session; hold limits it to 1–2 events.
function approachParam(param: AudioParam, target: number, now: number): void {
    if (!Number.isFinite(target)) return;
    if (typeof param.cancelAndHoldAtTime === 'function') {
        param.cancelAndHoldAtTime(now);
    } else {
        const current = param.value;
        param.cancelScheduledValues(now);
        param.setValueAtTime(current, now);
    }
    param.setTargetAtTime(target, now, PARAM_SMOOTH_SEC);
}

// Procedural synthesis directly in Phaser's AudioContext (via sound.destination, respecting Phaser mute/volume).
// Does not use scene.sound.play/add, so it does not interfere with SFX, their removeByKey or the E2E sound.play spy.
export class MusicSynth {
    private ctx: AudioContext | null;
    private destination: AudioNode | null;
    private graph: MusicGraph | null = null;
    private voices: MusicVoice[] = [];
    private mood: MusicMoodState = initialMusicMood();
    private pendingPeak = 0;
    private playerId: string | null = null;
    private teleportSeq: number | null = null;
    private nextNoteTime = 0;
    private stepIndex = 0;
    private mode: Intensity = 'quiet';
    private tired = false;
    private wasScheduling = false;
    private lastWallMs: number | null = null;
    private destroyed = false;

    constructor(ctx: AudioContext, destination: AudioNode) {
        this.ctx = ctx;
        this.destination = destination;
    }

    static create(sound: Phaser.Sound.BaseSoundManager): MusicSynth | null {
        if (typeof AudioContext === 'undefined' || typeof AudioNode === 'undefined') return null;
        const candidate = sound as Phaser.Sound.BaseSoundManager & {
            context?: unknown;
            destination?: unknown;
        };
        const ctx = candidate.context;
        const destination = candidate.destination;
        if (!(ctx instanceof AudioContext) || !(destination instanceof AudioNode)) return null;
        if (destination.context !== ctx || ctx.state === 'closed') return null;
        return new MusicSynth(ctx, destination);
    }

    // Events are read exactly once from the original msg.events (before boss shots are separated for BossView).
    handleSnapshot(msg: SnapshotMessage, heroPos: { x: number; y: number }, ready: boolean): void {
        if (this.destroyed || !this.ctx || this.ctx.state === 'closed') return;
        const self = msg.self;
        if (this.playerId !== self.id || this.teleportSeq !== self.teleportSeq) {
            this.playerId = self.id;
            this.teleportSeq = self.teleportSeq;
            this.cancelFutureVoices(this.ctx.currentTime);
            this.mood = { ...initialMusicMood(), master: this.mood.master };
            this.pendingPeak = 0;
            this.nextNoteTime = 0;
            this.stepIndex = 0;
            return;
        }
        if (msg.baseline) {
            this.pendingPeak = 0;
            return;
        }
        if (!ready || self.isDead || this.ctx.state !== 'running') return;
        const peak = computeMusicEventPeak({
            events: msg.events,
            heroPos,
            selfId: self.id,
            ready,
            isDead: self.isDead
        });
        if (peak > this.pendingPeak) this.pendingPeak = peak;
    }

    update(input: MusicSynthUpdate): void {
        if (this.destroyed) return;
        const ctx = this.ctx;
        const destination = this.destination;
        if (!ctx || !destination) return;
        if (ctx.state === 'closed') {
            this.destroy();
            return;
        }

        const wallNow = typeof performance !== 'undefined' ? performance.now() : 0;
        const gap = this.lastWallMs !== null && wallNow - this.lastWallMs > BACKGROUND_GAP_MS;
        this.lastWallMs = wallNow;
        if (gap || ctx.state !== 'running') {
            this.pendingPeak = 0;
            this.mood = initialMusicMood();
            this.nextNoteTime = 0;
            this.stepIndex = 0;
            this.cancelFutureVoices(ctx.currentTime);
            this.wasScheduling = false;
            if (ctx.state !== 'running') {
                this.pruneFinishedVoices(ctx.currentTime);
                return;
            }
        }

        if (!this.graph) this.graph = this.buildGraph(ctx, destination);
        const now = ctx.currentTime;
        this.pruneFinishedVoices(now);

        const active = input.ready && input.self !== null && !input.self.isDead;
        this.mood = stepMusicMood(this.mood, {
            ready: input.ready && input.self !== null,
            isDead: input.self?.isDead ?? true,
            hp: input.self ? input.self.hp : HEALTH_MAX,
            stamina: input.self ? input.self.stamina : STAMINA_MAX,
            speed: input.speed,
            running: input.running,
            trigger: input.trigger,
            dashStarted: active && input.dashStarted,
            nearbyThreat: computeNearbyThreat(input.remotes, input.heroPos),
            eventPeak: active ? this.pendingPeak : 0,
            dtMs: input.deltaMs
        });
        this.pendingPeak = 0;

        const rawScale = input.volumeScale;
        const volumeScale =
            typeof rawScale === 'number' && Number.isFinite(rawScale) ? Math.max(0, Math.min(1, rawScale)) : 1;
        if (input.suppressed || volumeScale <= 0) this.mood.master = 0;
        this.applyLayerParams(this.graph, now, volumeScale);

        if (!active || input.suppressed || volumeScale <= 0) {
            if (this.wasScheduling) this.cancelFutureVoices(now);
            this.wasScheduling = false;
            this.nextNoteTime = 0;
            this.stepIndex = 0;
            return;
        }

        this.wasScheduling = true;
        const { adrenaline, fatigue, lowHp } = this.mood;
        const bpm = 76 + 60 * Math.min(1, adrenaline * 2);
        const stepDuration = 15 / bpm;

        if (this.nextNoteTime < now || this.nextNoteTime > now + 2) {
            this.nextNoteTime = now + START_LEAD_SEC;
        }
        let scheduled = 0;
        while (this.nextNoteTime < now + LOOK_AHEAD_SEC && scheduled < MAX_STEPS_PER_UPDATE) {
            const step = this.stepIndex % BAR_STEPS;
            if (step === 0) {
                this.mode = adrenaline >= 0.36 ? 'combat' : adrenaline >= 0.14 ? 'pulse' : 'quiet';
                this.tired = fatigue > 0.65;
            }
            const bar = Math.floor(this.stepIndex / BAR_STEPS);
            const t = this.nextNoteTime;
            for (const event of scoreStep(bar, step, this.mode, this.tired)) {
                this.play(ctx, this.graph, event, t, stepDuration * event.steps);
            }
            if (lowHp > 0.05 && step % (lowHp > 0.65 ? 4 : 8) === 0) {
                this.play(ctx, this.graph, { layer: 'heart', freqHz: 72, steps: 1, velocity: 1 }, t, 0.09);
                this.play(ctx, this.graph, { layer: 'heart', freqHz: 58, steps: 1, velocity: 0.65 }, t + 0.12, 0.09);
            }
            this.stepIndex++;
            this.nextNoteTime += stepDuration;
            scheduled++;
        }
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;

        if (this.graph) for (const node of this.graph.nodes) node.disconnect();
        for (const voice of this.voices) disconnectVoice(voice, this.ctx?.currentTime);
        this.voices = [];
        this.graph = null;
        this.ctx = null;
        this.destination = null;
        this.mood = initialMusicMood();
        this.pendingPeak = 0;
        this.nextNoteTime = 0;
        this.wasScheduling = false;
    }

    private buildGraph(ctx: AudioContext, destination: AudioNode): MusicGraph {
        const nodes: AudioNode[] = [];
        function gain(value: number, output?: AudioNode): GainNode {
            const node = ctx.createGain();
            nodes.push(node);
            node.gain.value = value;
            if (output) node.connect(output);
            return node;
        }
        function filter(type: BiquadFilterType, hz: number, output: AudioNode): BiquadFilterNode {
            const node = ctx.createBiquadFilter();
            nodes.push(node);
            node.type = type;
            node.frequency.value = clampFreq(hz, ctx.sampleRate);
            node.Q.value = 0.5;
            node.connect(output);
            return node;
        }
        const compressor = ctx.createDynamicsCompressor();
        nodes.push(compressor);
        compressor.threshold.value = -12;
        compressor.knee.value = 14;
        compressor.ratio.value = 3;
        compressor.attack.value = 0.005;
        compressor.release.value = 0.15;
        compressor.connect(destination);
        const master = gain(0, compressor);
        const melody = gain(0.1, master);
        const bass = gain(0.08, master);
        const heart = gain(0, master);
        const strings = filter('lowpass', 700, gain(0.033, master));
        const delay = ctx.createDelay();
        nodes.push(delay);
        delay.delayTime.value = 0.375;
        melody.connect(gain(0.9, delay));
        delay.connect(filter('lowpass', 2100, gain(0.32, delay)));
        delay.connect(gain(0.26, master));
        const inputs = {
            lead: melody,
            counter: melody,
            pad: strings,
            bass: filter('lowpass', 290, bass),
            heart,
            kick: gain(0.24, master),
            snare: gain(0.18, master),
            hat: filter('highpass', 4800, gain(0.065, master))
        };
        const noiseBuffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * 0.3), ctx.sampleRate);
        const channel = noiseBuffer.getChannelData(0);
        const rng = mulberry32(42);
        for (let i = 0; i < channel.length; i++) channel[i] = rng() * 2 - 1;
        return { nodes, master, compressor, inputs, strings, melody, bass, heart, noiseBuffer };
    }

    private applyLayerParams(g: MusicGraph, now: number, volumeScale: number): void {
        const { adrenaline: a, fatigue: f, lowHp: h, master: m } = this.mood;
        approachParam(g.master.gain, MUSIC.masterMaxGain * m * volumeScale, now);
        approachParam(g.bass.gain, 0.085 + 0.15 * a, now);
        approachParam(g.melody.gain, (0.11 + 0.16 * a) * (1 - 0.25 * f), now);
        approachParam(g.heart.gain, 0.115 * h, now);
        approachParam(g.strings.frequency, (720 + 1800 * a) * (1 - 0.55 * f), now);
    }

    private play(ctx: AudioContext, g: MusicGraph, event: ScoreEvent, when: number, duration: number): void {
        if (this.voices.length >= MAX_ACTIVE_VOICES) return;
        const { layer, freqHz, velocity } = event;
        const t = Math.max(ctx.currentTime, when);
        const endAt = t + duration;
        const envelope = ctx.createGain();
        const sources: AudioScheduledSourceNode[] = [];
        const nodes: AudioNode[] = [envelope];
        function tone(type: OscillatorType, hz: number, target: AudioNode = envelope): OscillatorNode {
            const osc = ctx.createOscillator();
            osc.type = type;
            osc.frequency.setValueAtTime(hz, t);
            osc.connect(target);
            sources.push(osc);
            return osc;
        }
        const attack = layer === 'pad' ? 0.28 : layer === 'bass' ? 0.014 : layer === 'lead' ? 0.008 : 0.003;
        const sustain = layer === 'pad' ? 0.94 : layer === 'bass' ? 0.7 : 0.36;
        envelope.gain.setValueAtTime(0, t);
        envelope.gain.linearRampToValueAtTime(velocity, t + Math.min(attack, duration * 0.3));
        envelope.gain.linearRampToValueAtTime(velocity * sustain, t + duration * (layer === 'pad' ? 0.8 : 0.45));
        envelope.gain.linearRampToValueAtTime(0, endAt);
        envelope.connect(g.inputs[layer]);
        if (layer === 'lead' || layer === 'counter') {
            const carrier = tone('sine', freqHz);
            const index = ctx.createGain();
            nodes.push(index);
            index.gain.setValueAtTime(freqHz * (0.95 + this.mood.adrenaline) * (1 - 0.55 * this.mood.fatigue), t);
            index.gain.linearRampToValueAtTime(0, t + Math.min(0.32, duration));
            index.connect(carrier.frequency);
            tone('sine', freqHz * 2, index);
        } else if (layer === 'pad') {
            tone('sawtooth', freqHz).detune.value = -4;
            tone('triangle', freqHz).detune.value = 4;
        } else if (layer === 'hat' || layer === 'snare') {
            const noise = ctx.createBufferSource();
            noise.buffer = g.noiseBuffer;
            sources.push(noise);
            if (layer === 'snare') {
                const band = ctx.createBiquadFilter();
                band.type = 'bandpass';
                band.frequency.value = freqHz;
                band.Q.value = 1.2;
                const body = ctx.createGain();
                body.gain.value = 0.35;
                nodes.push(band, body);
                noise.connect(band);
                band.connect(envelope);
                tone('sine', 185, body);
                body.connect(envelope);
            } else noise.connect(envelope);
        } else if (layer === 'kick') {
            tone('sine', freqHz).frequency.exponentialRampToValueAtTime(45, t + 0.08);
        } else tone(layer === 'bass' ? 'triangle' : 'sine', freqHz);
        for (const source of sources) {
            source.start(t);
            source.stop(endAt);
        }
        this.voices.push({ sources, nodes: [...nodes, ...sources], startAt: t, endAt });
    }

    private pruneFinishedVoices(now: number): void {
        for (let i = this.voices.length - 1; i >= 0; i--) {
            const voice = this.voices[i];
            if (voice.endAt <= now) {
                disconnectVoice(voice);
                this.voices.splice(i, 1);
            }
        }
    }

    private cancelFutureVoices(now: number): void {
        for (let i = this.voices.length - 1; i >= 0; i--) {
            const voice = this.voices[i];
            if (voice.startAt > now) {
                disconnectVoice(voice, now);
                this.voices.splice(i, 1);
            }
        }
    }
}
