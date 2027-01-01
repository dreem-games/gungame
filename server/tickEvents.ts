import {
    BOSS_ID,
    IMPACT_EVENTS_MAX_PER_TICK,
    IMPACT_EVENT_IMPORTANT_RESERVE,
    MAX_EVENTS_PER_SNAPSHOT
} from '../shared/constants.ts';
import type { GameEvent, ImpactSurface } from '../shared/protocol.ts';

import { r1 } from './snapshot.ts';
import type { ZombieGunshotSound } from './zombieAi.ts';

export class TickEvents {
    events: GameEvent[] = [];
    readonly playerGunshots: ZombieGunshotSound[] = [];
    impactEventsThisTick = 0;

    // Косметический impact пуль не вытесняет важные события: ограничен за тик и не пишется в резерв слотов под урон/выстрелы.
    // pierceAngle задаётся только при пробитии тела насквозь винтовкой+; без него и damage JSON события бит-в-бит прежний.
    // damage передаётся только при попадании пули игрока в живого зомби-босса (id BOSS_ID, surface 'flesh').
    pushImpact(id: string, x: number, y: number, surface: ImpactSurface, pierceAngle?: number, damage?: number): void {
        if (this.impactEventsThisTick >= IMPACT_EVENTS_MAX_PER_TICK) return;
        if (this.events.length >= MAX_EVENTS_PER_SNAPSHOT - IMPACT_EVENT_IMPORTANT_RESERVE) return;
        this.impactEventsThisTick += 1;
        if (pierceAngle !== undefined) {
            this.events.push({
                type: 'impact',
                id,
                x: r1(x),
                y: r1(y),
                surface,
                pierce: true,
                angle: Math.round(pierceAngle * 1000) / 1000
            });
        } else if (
            typeof damage === 'number' &&
            Number.isFinite(damage) &&
            damage > 0 &&
            surface === 'flesh' &&
            id === BOSS_ID
        ) {
            this.events.push({ type: 'impact', id, x: r1(x), y: r1(y), surface, damage: r1(damage) });
        } else {
            this.events.push({ type: 'impact', id, x: r1(x), y: r1(y), surface });
        }
    }

    // Мясной звук попадания удара босса по игроку: id BOSS_ID и без damage (отличается от пули в босса),
    // вне счётчика косметических impact пуль (не тонет в шквале пуль), но в жёстком потолке событий снимка.
    pushBossStrike(x: number, y: number): void {
        if (this.events.length >= MAX_EVENTS_PER_SNAPSHOT) return;
        this.events.push({ type: 'impact', id: BOSS_ID, x: r1(x), y: r1(y), surface: 'flesh' });
    }

    drain(): GameEvent[] {
        const out = this.events;
        this.events = [];
        return out;
    }

    beginTick(): void {
        this.playerGunshots.length = 0;
        this.impactEventsThisTick = 0;
    }
}
