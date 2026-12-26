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
}

interface MusicGraph {
    sampleRate: number;
    master: GainNode;
    bass: GainNode;
    arp: GainNode;
    hat: GainNode;
    heart: GainNode;
    arpFilter: BiquadFilterNode;
    hatFilter: BiquadFilterNode;
    noiseBuffer: AudioBuffer;
    nodes: AudioNode[];
}

interface MusicVoice {
    source: AudioScheduledSourceNode;
    envelope: GainNode;
    startAt: number;
    endAt: number;
}

const LOOK_AHEAD_SEC = 0.2;
const START_LEAD_SEC = 0.02;
const MAX_STEPS_PER_UPDATE = 4;
const MAX_ACTIVE_VOICES = 24;
const PARAM_SMOOTH_SEC = 0.05;
const BACKGROUND_GAP_MS = 500;
const NOISE_BUFFER_SEC = 0.1;

const BASS_HZ = [55, 55, 65.406, 73.416] as const;
const ARP_HZ = [220, 329.628, 261.626, 391.995, 293.665, 329.628, 261.626, 220] as const;

function clampUnit(value: number): number {
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function clampFreq(freq: number, sampleRate: number): number {
    const upper = Math.max(40, Math.min(16000, sampleRate * 0.45));
    return Number.isFinite(freq) ? Math.max(20, Math.min(freq, upper)) : 220;
}

// Без cancel* список automation-событий растёт на каждый кадр за всю сессию; с hold он ограничен 1–2 событиями.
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

// Процедурный синтез напрямую в AudioContext Phaser (через sound.destination: учитывает mute/volume Phaser).
// Не использует scene.sound.play/add, поэтому не пересекается с SFX, их removeByKey и E2E-шпионом sound.play.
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

    // События читаются ровно один раз из исходного msg.events (до разделения босс-выстрелов и BossView).
    handleSnapshot(msg: SnapshotMessage, heroPos: { x: number; y: number }, ready: boolean): void {
        if (this.destroyed || !this.ctx || this.ctx.state === 'closed') return;
        const self = msg.self;
        if (this.playerId === null) {
            this.playerId = self.id;
            this.teleportSeq = self.teleportSeq;
        } else if (this.playerId !== self.id || this.teleportSeq !== self.teleportSeq) {
            this.playerId = self.id;
            this.teleportSeq = self.teleportSeq;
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
        if (this.lastWallMs !== null && wallNow - this.lastWallMs > BACKGROUND_GAP_MS) {
            // Возврат из фоновой вкладки или фриз main-потока: будущие ноты и старый боевой настрой не продолжаем.
            this.pendingPeak = 0;
            this.mood = initialMusicMood();
            this.nextNoteTime = 0;
            this.cancelFutureVoices(ctx.currentTime);
        }
        this.lastWallMs = wallNow;

        if (ctx.state !== 'running') {
            // Phaser ставит context.suspend() по blur: отложенные голоса иначе сыграют поверх новых после resume.
            this.pendingPeak = 0;
            this.mood = initialMusicMood();
            this.nextNoteTime = 0;
            this.cancelFutureVoices(ctx.currentTime);
            this.wasScheduling = false;
            this.pruneFinishedVoices(ctx.currentTime);
            return;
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

        this.applyLayerParams(this.graph, now);

        if (!active) {
            if (this.wasScheduling) this.cancelFutureVoices(now);
            this.wasScheduling = false;
            this.nextNoteTime = 0;
            this.stepIndex = 0;
            return;
        }

        this.wasScheduling = true;
        const { adrenaline, fatigue, lowHp } = this.mood;
        const bpm = 76 + 52 * adrenaline + 12 * fatigue;
        const stepDuration = Math.max(0.08, 30 / bpm);

        if (this.nextNoteTime < now || this.nextNoteTime > now + 2) {
            this.nextNoteTime = now + START_LEAD_SEC;
        }
        let scheduled = 0;
        while (this.nextNoteTime < now + LOOK_AHEAD_SEC && scheduled < MAX_STEPS_PER_UPDATE) {
            this.scheduleStep(this.stepIndex, this.nextNoteTime, stepDuration, adrenaline, lowHp);
            this.stepIndex = (this.stepIndex + 1) % 16;
            this.nextNoteTime += stepDuration;
            scheduled++;
        }
    }

    destroy(): void {
        if (this.destroyed) return;
        this.destroyed = true;

        if (this.graph) {
            this.graph.master.disconnect();
            for (const node of this.graph.nodes) node.disconnect();
        }
        for (const voice of this.voices) {
            try {
                voice.source.stop();
            } catch {
                // Источник уже завершился по своему stop(endAt).
            }
            voice.source.disconnect();
            voice.envelope.disconnect();
        }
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
        const now = ctx.currentTime;
        const master = ctx.createGain();
        master.gain.setValueAtTime(0, now);

        const bass = ctx.createGain();
        const arp = ctx.createGain();
        const hat = ctx.createGain();
        const heart = ctx.createGain();
        for (const gain of [bass, arp, hat, heart]) {
            gain.gain.setValueAtTime(0, now);
            gain.connect(master);
        }

        const arpFilter = ctx.createBiquadFilter();
        arpFilter.type = 'lowpass';
        arpFilter.Q.setValueAtTime(1.1, now);
        arpFilter.frequency.setValueAtTime(700, now);
        arpFilter.connect(arp);

        const hatFilter = ctx.createBiquadFilter();
        hatFilter.type = 'highpass';
        hatFilter.frequency.setValueAtTime(clampFreq(4200, ctx.sampleRate), now);
        hatFilter.connect(hat);

        master.connect(destination);

        const noiseBuffer = ctx.createBuffer(1, Math.ceil(ctx.sampleRate * NOISE_BUFFER_SEC), ctx.sampleRate);
        const channel = noiseBuffer.getChannelData(0);
        const rng = mulberry32(42);
        for (let i = 0; i < channel.length; i++) channel[i] = rng() * 2 - 1;

        return {
            sampleRate: ctx.sampleRate,
            master,
            bass,
            arp,
            hat,
            heart,
            arpFilter,
            hatFilter,
            noiseBuffer,
            nodes: [master, bass, arp, hat, heart, arpFilter, hatFilter]
        };
    }

    private applyLayerParams(g: MusicGraph, now: number): void {
        const { adrenaline: a, fatigue: f, lowHp: h, master: m } = this.mood;
        approachParam(g.master.gain, MUSIC.masterMaxGain * m, now);
        approachParam(g.bass.gain, clampUnit(0.24 + 0.12 * a + 0.05 * f), now);
        approachParam(g.arp.gain, clampUnit((0.13 + 0.13 * a) * (1 - 0.4 * f)), now);
        approachParam(g.hat.gain, clampUnit(0.12 * a * a), now);
        approachParam(g.heart.gain, clampUnit(0.3 * h), now);
        approachParam(g.arpFilter.frequency, clampFreq(700 + 2200 * a - 400 * f, g.sampleRate), now);
    }

    private scheduleStep(step: number, t: number, stepDuration: number, adrenaline: number, lowHp: number): void {
        const g = this.graph;
        if (!g) return;

        if (step % 4 === 0 || (adrenaline > 0.55 && step % 2 === 0)) {
            const bassFreq = BASS_HZ[Math.floor(step / 4) % BASS_HZ.length];
            this.spawnTone(t, bassFreq, Math.min(0.75, stepDuration * 1.8), 0.9, 0.015, 0.35, 'triangle', g.bass);
        }

        if (step % 2 === 0 || adrenaline > 0.45) {
            const index = adrenaline > 0.45 ? step % ARP_HZ.length : Math.floor(step / 2) % ARP_HZ.length;
            this.spawnTone(
                t,
                ARP_HZ[index],
                Math.min(0.36, stepDuration * 0.9),
                0.55,
                0.01,
                0.4,
                'triangle',
                g.arpFilter
            );
        }

        if (adrenaline > 0.2 && step % 2 === 1) {
            this.spawnNoise(t, 0.045, 0.7, 0.003, g.hatFilter);
        }

        const heartStep = lowHp > 0.65 ? step % 2 === 0 : step % 4 === 0;
        if (lowHp > 0.05 && heartStep) {
            this.spawnTone(t, 72, 0.09, 1, 0.012, 0.3, 'sine', g.heart);
            this.spawnTone(t + 0.12, 58, 0.09, 0.65, 0.012, 0.3, 'sine', g.heart);
        }
    }

    private spawnTone(
        when: number,
        freqHz: number,
        durationSec: number,
        peak: number,
        attackSec: number,
        sustainRatio: number,
        type: OscillatorType,
        target: AudioNode
    ): void {
        const ctx = this.ctx;
        const g = this.graph;
        if (!ctx || !g || this.voices.length >= MAX_ACTIVE_VOICES) return;
        const t = Math.max(ctx.currentTime, when);
        const duration = Math.max(0.03, Math.min(2, durationSec));
        const attack = Math.min(attackSec, duration * 0.3);
        const endAt = t + duration;

        const osc = ctx.createOscillator();
        osc.type = type;
        osc.frequency.setValueAtTime(clampFreq(freqHz, g.sampleRate), t);

        const envelope = ctx.createGain();
        // Только линейные рампы: старт и финал строго в нуле до stop(), без щелчков и правил пересечения setTargetAtTime.
        envelope.gain.setValueAtTime(0, t);
        envelope.gain.linearRampToValueAtTime(clampUnit(peak), t + attack);
        envelope.gain.linearRampToValueAtTime(clampUnit(peak * sustainRatio), t + duration * 0.5);
        envelope.gain.linearRampToValueAtTime(0, endAt);

        osc.connect(envelope);
        envelope.connect(target);
        osc.start(t);
        osc.stop(endAt);
        this.voices.push({ source: osc, envelope, startAt: t, endAt });
    }

    private spawnNoise(when: number, durationSec: number, peak: number, attackSec: number, target: AudioNode): void {
        const ctx = this.ctx;
        const g = this.graph;
        if (!ctx || !g || this.voices.length >= MAX_ACTIVE_VOICES) return;
        const t = Math.max(ctx.currentTime, when);
        const duration = Math.max(0.02, durationSec);
        const attack = Math.min(attackSec, duration * 0.3);
        const endAt = t + duration;

        const src = ctx.createBufferSource();
        src.buffer = g.noiseBuffer;
        src.loop = true;

        const envelope = ctx.createGain();
        envelope.gain.setValueAtTime(0, t);
        envelope.gain.linearRampToValueAtTime(clampUnit(peak), t + attack);
        envelope.gain.linearRampToValueAtTime(0, endAt);

        src.connect(envelope);
        envelope.connect(target);
        src.start(t);
        src.stop(endAt);
        this.voices.push({ source: src, envelope, startAt: t, endAt });
    }

    private pruneFinishedVoices(now: number): void {
        for (let i = this.voices.length - 1; i >= 0; i--) {
            const voice = this.voices[i];
            if (voice.endAt <= now) {
                voice.source.disconnect();
                voice.envelope.disconnect();
                this.voices.splice(i, 1);
            }
        }
    }

    // Снимаем только ещё не стартовавшие голоса (их огибающая ещё в нуле — без щелчка).
    private cancelFutureVoices(now: number): void {
        for (let i = this.voices.length - 1; i >= 0; i--) {
            const voice = this.voices[i];
            if (voice.startAt > now) {
                try {
                    voice.source.stop(now);
                } catch {
                    // Источник уже остановлен.
                }
                voice.source.disconnect();
                voice.envelope.disconnect();
                this.voices.splice(i, 1);
            }
        }
    }
}
