import {
    BOSS_ID,
    DEFAULT_VIEW_RADIUS,
    HEALTH_MAX,
    RUN_SPEED,
    STAMINA_MAX,
    WALK_SPEED
} from '../../shared/constants.ts';
import type { GameEvent } from '../../shared/protocol.ts';

import { computeExplosionFeedback, computeShotVolume } from './effects.ts';

export interface MusicMoodInput {
    ready: boolean;
    isDead: boolean;
    hp: number;
    stamina: number;
    speed: number;
    running: boolean;
    trigger: boolean;
    dashStarted: boolean;
    nearbyThreat: number;
    eventPeak: number;
    dtMs: number;
}

export interface MusicMoodState {
    adrenaline: number;
    fatigue: number;
    lowHp: number;
    master: number;
    impulse: number;
}

export interface MusicEventInput {
    events: readonly GameEvent[];
    heroPos: { x: number; y: number };
    selfId: string;
    ready: boolean;
    isDead: boolean;
}

export interface MusicThreat {
    id: string;
    x: number;
    y: number;
    isDead: boolean;
}

// Cosmetic music tuning: unused by the server, so the constants live here rather than in shared/constants.ts.
export const MUSIC = {
    lowHpStartHp: 60,
    lowHpFullHp: 10,
    threatRadius: 1200,
    threatMax: 0.55,
    threatPlayerWeight: 0.25,
    threatBossWeight: 0.5,
    impulseDecaySec: 0.85,
    dashImpulse: 0.65,
    adrenalineAttackSec: 0.16,
    adrenalineReleaseSec: 2.8,
    inactiveReleaseSec: 0.25,
    fatigueAttackSec: 0.65,
    fatigueReleaseSec: 1.5,
    lowHpAttackSec: 0.25,
    lowHpReleaseSec: 1.2,
    masterFadeInSec: 0.55,
    masterFadeOutSec: 0.18,
    masterMaxGain: 0.34,
    maxDeltaMs: 250
} as const;

const SHOT_OWN_WEIGHT = 0.44;
const SHOT_OTHER_WEIGHT = 0.58;
const SHOT_BOSS_WEIGHT = 0.72;
const EXPLOSION_WEIGHT = 0.9;
const DAMAGE_OWN_WEIGHT = 0.95;
const DAMAGE_OTHER_WEIGHT = 0.65;
const RUN_ACTIVITY_WEIGHT = 0.18;
const TRIGGER_ACTIVITY_WEIGHT = 0.1;
const THREAT_ACTIVITY_BONUS = 0.15;
const MASTER_EPSILON = 0.001;

function clamp01(value: number): number {
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function smooth(current: number, target: number, dtSec: number, attackSec: number, releaseSec: number): number {
    const tau = target > current ? attackSec : releaseSec;
    return current + (target - current) * (1 - Math.exp(-dtSec / tau));
}

export function initialMusicMood(): MusicMoodState {
    return { adrenaline: 0, fatigue: 0, lowHp: 0, master: 0, impulse: 0 };
}

// Maximum weight, not the sum: 32 shotgun pellets and the 30 Hz broadcast rate do not saturate adrenaline on their own.
export function computeMusicEventPeak(input: MusicEventInput): number {
    if (!input.ready || input.isDead) return 0;
    let peak = 0;
    for (const event of input.events) {
        const distance = Math.hypot(event.x - input.heroPos.x, event.y - input.heroPos.y);
        if (!Number.isFinite(distance)) continue;
        let weight = 0;
        if (event.type === 'playerShot') {
            if (event.playerId === input.selfId) {
                weight = SHOT_OWN_WEIGHT;
            } else {
                const s = computeShotVolume(distance, DEFAULT_VIEW_RADIUS);
                weight = (event.playerId === BOSS_ID ? SHOT_BOSS_WEIGHT : SHOT_OTHER_WEIGHT) * s * s;
            }
        } else if (event.type === 'explosion' && event.kind !== 'blood') {
            const v = computeExplosionFeedback(distance, false, DEFAULT_VIEW_RADIUS).volume;
            weight = EXPLOSION_WEIGHT * v * v;
        } else if (event.type === 'playerDamaged') {
            if (event.id === input.selfId) {
                weight = DAMAGE_OWN_WEIGHT;
            } else {
                const s = computeShotVolume(distance, DEFAULT_VIEW_RADIUS);
                weight = DAMAGE_OTHER_WEIGHT * s * s;
            }
        }
        if (weight > peak) peak = weight;
    }
    return clamp01(peak);
}

export function computeNearbyThreat(remotes: readonly MusicThreat[], heroPos: { x: number; y: number }): number {
    let threat = 0;
    for (const remote of remotes) {
        if (remote.isDead) continue;
        const distance = Math.hypot(remote.x - heroPos.x, remote.y - heroPos.y);
        if (!Number.isFinite(distance)) continue;
        const proximity = clamp01(1 - distance / MUSIC.threatRadius);
        threat += (remote.id === BOSS_ID ? MUSIC.threatBossWeight : MUSIC.threatPlayerWeight) * proximity;
        if (threat >= MUSIC.threatMax) return MUSIC.threatMax;
    }
    return Math.min(MUSIC.threatMax, threat);
}

export function stepMusicMood(prev: MusicMoodState, input: MusicMoodInput): MusicMoodState {
    const dtSec = Number.isFinite(input.dtMs) ? Math.max(0, Math.min(input.dtMs, MUSIC.maxDeltaMs)) / 1000 : 0;
    const active = input.ready && !input.isDead;
    const hp = Number.isFinite(input.hp) ? Math.max(0, Math.min(HEALTH_MAX, input.hp)) : HEALTH_MAX;
    const stamina = Number.isFinite(input.stamina) ? Math.max(0, Math.min(STAMINA_MAX, input.stamina)) : STAMINA_MAX;
    const speed = Number.isFinite(input.speed) ? Math.max(0, input.speed) : 0;

    const prevAdrenaline = clamp01(prev.adrenaline);
    const prevFatigue = clamp01(prev.fatigue);
    const prevLowHp = clamp01(prev.lowHp);
    const prevMaster = clamp01(prev.master);
    const prevImpulse = clamp01(prev.impulse);

    const fatigueTarget = clamp01(1 - stamina / STAMINA_MAX);
    const lowHpTarget = clamp01((MUSIC.lowHpStartHp - hp) / (MUSIC.lowHpStartHp - MUSIC.lowHpFullHp));

    // Holding Shift without actual movement (against a wall) does not count as running.
    const runAmount = input.running ? clamp01((speed - WALK_SPEED) / (RUN_SPEED - WALK_SPEED)) : 0;
    const activity = RUN_ACTIVITY_WEIGHT * runAmount + (input.trigger ? TRIGGER_ACTIVITY_WEIGHT : 0);
    const nearbyThreat = clamp01(input.nearbyThreat);

    const impulse = active
        ? Math.max(
              prevImpulse * Math.exp(-dtSec / MUSIC.impulseDecaySec),
              clamp01(input.eventPeak),
              input.dashStarted ? MUSIC.dashImpulse : 0
          )
        : 0;
    const adrenalineTarget = active
        ? clamp01(Math.max(activity + nearbyThreat, impulse) + THREAT_ACTIVITY_BONUS * nearbyThreat)
        : 0;

    const master = clamp01(smooth(prevMaster, active ? 1 : 0, dtSec, MUSIC.masterFadeInSec, MUSIC.masterFadeOutSec));
    if (!active && master < MASTER_EPSILON) return initialMusicMood();

    return {
        adrenaline: clamp01(
            smooth(
                prevAdrenaline,
                adrenalineTarget,
                dtSec,
                MUSIC.adrenalineAttackSec,
                active ? MUSIC.adrenalineReleaseSec : MUSIC.inactiveReleaseSec
            )
        ),
        fatigue: clamp01(
            smooth(prevFatigue, active ? fatigueTarget : 0, dtSec, MUSIC.fatigueAttackSec, MUSIC.fatigueReleaseSec)
        ),
        lowHp: clamp01(smooth(prevLowHp, active ? lowHpTarget : 0, dtSec, MUSIC.lowHpAttackSec, MUSIC.lowHpReleaseSec)),
        master,
        impulse: clamp01(impulse)
    };
}
