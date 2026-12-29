import {
    MAX_BUFFERED_BYTES,
    MAX_OBJECTS_PER_SNAPSHOT,
    MAX_PENDING_EVENTS,
    MAX_PLAYERS_PER_SNAPSHOT,
    ZOMBIE_SCREAM_MAX_HEAR_DIST
} from '../shared/constants.ts';
import { PROTOCOL_VERSION } from '../shared/protocol.ts';
import type { GameEvent, PlayerState, SelfState } from '../shared/protocol.ts';

export interface PlayerEntry {
    id: string;
    state: PlayerState;
    json: string;
    x: number;
    y: number;
}

export interface ObjectEntry {
    id: string;
    json: string;
    x: number;
    y: number;
}

export interface EventEntry {
    event: GameEvent;
    json: string;
}

export interface DeltaBuildInput {
    self: SelfState;
    centerX: number;
    centerY: number;
    radius: number;
    players: readonly PlayerEntry[];
    objects: readonly ObjectEntry[];
    events: readonly EventEntry[];
    tick: number;
    serverTimeMs: number;
    ackInputSeq?: number;
    /** Предсериализованный общий фрагмент {"p95Ms":...,"p99Ms":...} (считается раз в секунду на всех получателей). */
    serverStatsJson?: string;
}

type Entry = { id: string; x: number; y: number };

type LookupCache<V extends Entry> = {
    map: Map<string, V>;
    duplicates: boolean;
};

const objectLookups = new WeakMap<readonly ObjectEntry[], LookupCache<ObjectEntry>>();

function cachedLookup<V extends Entry>(
    arr: readonly V[],
    cache: WeakMap<readonly V[], LookupCache<V>>
): LookupCache<V> {
    let cached = cache.get(arr);
    if (!cached) {
        const map = new Map<string, V>();
        for (const entry of arr) map.set(entry.id, entry);
        cached = { map, duplicates: map.size !== arr.length };
        cache.set(arr, cached);
    }
    return cached;
}

/**
 * Состояние дельта-снимков одного получателя.
 * Хранит JSON-строки видимых сущностей для O(1) сравнения и Map обновляется только после успешного `send`.
 */
export class RecipientDelta {
    needsBaseline = true;
    prevPlayers = new Map<string, string>();
    prevObjects = new Map<string, string>();
    pendingEvents: GameEvent[] = [];
    pendingEventJsons: string[] = [];

    private readonly dedupeObjectIds = new Set<string>();
    private readonly budgetObjectIds = new Set<string>();
    private readonly budgetPlayerIds = new Set<string>();
    private readonly budgetPlayerEntries: PlayerEntry[] = [];

    canSend(bufferedAmount: number): boolean {
        return bufferedAmount <= MAX_BUFFERED_BYTES;
    }

    /** При превышении буфера пропускаем кадр, требуем baseline, старые события сбрасываем, previous НЕ трогаем. */
    markBackpressureSkipped(): void {
        this.needsBaseline = true;
        this.pendingEvents = [];
        this.pendingEventJsons = [];
    }

    clearPendingEvents(): void {
        this.pendingEvents = [];
        this.pendingEventJsons = [];
    }

    collectEvents(
        entries: readonly EventEntry[],
        centerX: number,
        centerY: number,
        radius: number,
        selfId: string
    ): void {
        const r2 = radius * radius;
        const screamR = Math.max(radius, ZOMBIE_SCREAM_MAX_HEAR_DIST);
        const screamR2 = screamR * screamR;
        for (const entry of entries) {
            const ev = entry.event;
            const dx = ev.x - centerX;
            const dy = ev.y - centerY;
            const isVictim = ev.type === 'playerDamaged' && ev.id === selfId;
            // Крик аггро слышен дальше viewRadius (до ZOMBIE_SCREAM_MAX_HEAR_DIST); остальные события — строго по viewRadius.
            const limitR2 = ev.type === 'zombieAggro' ? screamR2 : r2;
            if (isVictim || dx * dx + dy * dy <= limitR2) {
                this.pendingEvents.push(ev);
                this.pendingEventJsons.push(entry.json);
            }
        }
        if (this.pendingEvents.length > MAX_PENDING_EVENTS) {
            const drop = this.pendingEvents.length - MAX_PENDING_EVENTS;
            this.pendingEvents.splice(0, drop);
            this.pendingEventJsons.splice(0, drop);
        }
    }

    // Стабильная выборка первых MAX_PLAYERS_PER_SNAPSHOT видимых id в порядке input.players (без перетасовки между кадрами).
    // prevPlayers и removedPlayers согласуются строго через этот набор: вытесненные бюджетом id уходят в removedPlayers.
    private selectBudgetPlayers(input: DeltaBuildInput): PlayerEntry[] {
        const selected = this.budgetPlayerEntries;
        const budgetIds = this.budgetPlayerIds;
        selected.length = 0;
        budgetIds.clear();
        const r2 = input.radius * input.radius;
        const cx = input.centerX;
        const cy = input.centerY;
        const selfId = input.self.id;
        for (const entry of input.players) {
            if (selected.length >= MAX_PLAYERS_PER_SNAPSHOT) break;
            if (entry.id === selfId || budgetIds.has(entry.id)) continue;
            const dx = entry.x - cx;
            const dy = entry.y - cy;
            if (dx * dx + dy * dy > r2) continue;
            selected.push(entry);
            budgetIds.add(entry.id);
        }
        return selected;
    }

    buildJson(input: DeltaBuildInput): { json: string; isBaseline: boolean } | null {
        const isBaseline = this.needsBaseline;
        const r2 = input.radius * input.radius;
        const cx = input.centerX;
        const cy = input.centerY;
        const selfId = input.self.id;
        const prevPlayers = this.prevPlayers;
        const prevObjects = this.prevObjects;

        const selectedPlayers = this.selectBudgetPlayers(input);
        const budgetPlayerIds = this.budgetPlayerIds;
        let playersJson = '';
        let firstPlayer = true;
        for (const entry of selectedPlayers) {
            if (isBaseline || prevPlayers.get(entry.id) !== entry.json) {
                playersJson += (firstPlayer ? '' : ',') + entry.json;
                firstPlayer = false;
            }
        }

        const objLookup = cachedLookup(input.objects, objectLookups);
        const dedupe = objLookup.duplicates ? this.dedupeObjectIds : null;
        if (dedupe) dedupe.clear();

        let objectsJson = '';
        let firstObject = true;
        let objectBudget = MAX_OBJECTS_PER_SNAPSHOT;
        const budgetIds = this.budgetObjectIds;
        budgetIds.clear();
        for (const entry of input.objects) {
            if (objectBudget <= 0) break;
            const dx = entry.x - cx;
            const dy = entry.y - cy;
            if (dx * dx + dy * dy > r2) continue;
            if (dedupe) {
                const before = dedupe.size;
                dedupe.add(entry.id);
                if (dedupe.size === before) continue;
            }
            objectBudget -= 1;
            budgetIds.add(entry.id);
            if (isBaseline || prevObjects.get(entry.id) !== entry.json) {
                objectsJson += (firstObject ? '' : ',') + entry.json;
                firstObject = false;
            }
        }

        let removedPlayersJson = '';
        let removedObjectsJson = '';
        if (!isBaseline) {
            let firstRemovedP = true;
            for (const id of prevPlayers.keys()) {
                if (id === selfId || budgetPlayerIds.has(id)) continue;
                removedPlayersJson += (firstRemovedP ? '' : ',') + JSON.stringify(id);
                firstRemovedP = false;
            }
            let firstRemovedO = true;
            for (const id of prevObjects.keys()) {
                if (!budgetIds.has(id)) {
                    removedObjectsJson += (firstRemovedO ? '' : ',') + JSON.stringify(id);
                    firstRemovedO = false;
                }
            }
        }

        const eventJsons =
            this.pendingEventJsons.length > 256 ? this.pendingEventJsons.slice(-256) : this.pendingEventJsons;
        const diagnosticsJson =
            (input.ackInputSeq !== undefined ? `,"ackInputSeq":${input.ackInputSeq}` : '') +
            (input.serverStatsJson !== undefined ? `,"serverStats":${input.serverStatsJson}` : '');
        const json =
            `{"v":${PROTOCOL_VERSION},"type":"snapshot","baseline":${isBaseline ? 'true' : 'false'},` +
            `"tick":${input.tick},"serverTimeMs":${Math.round(input.serverTimeMs * 10) / 10},` +
            `"self":${JSON.stringify(input.self)},` +
            `"players":[${playersJson}],` +
            `"objects":[${objectsJson}],` +
            `"removedPlayers":[${removedPlayersJson}],` +
            `"removedObjects":[${removedObjectsJson}],` +
            `"events":[${eventJsons.join(',')}]${diagnosticsJson}}`;

        return { json, isBaseline };
    }

    /** Вызывается ТОЛЬКО после успешного синхронного вызова ws.send(text). */
    commitAfterSend(input: DeltaBuildInput): void {
        const selectedPlayers = this.selectBudgetPlayers(input);
        const budgetPlayerIds = this.budgetPlayerIds;
        for (const id of this.prevPlayers.keys()) {
            if (!budgetPlayerIds.has(id)) this.prevPlayers.delete(id);
        }
        for (const entry of selectedPlayers) {
            this.prevPlayers.set(entry.id, entry.json);
        }
        const r2 = input.radius * input.radius;
        const cx = input.centerX;
        const cy = input.centerY;
        const budgetIds = this.budgetObjectIds;
        for (const id of this.prevObjects.keys()) {
            if (!budgetIds.has(id)) this.prevObjects.delete(id);
        }
        let budget = MAX_OBJECTS_PER_SNAPSHOT;
        const dedupe = this.dedupeObjectIds;
        dedupe.clear();
        const hasDup = cachedLookup(input.objects, objectLookups).duplicates;
        for (const entry of input.objects) {
            if (budget <= 0) break;
            const dx = entry.x - cx;
            const dy = entry.y - cy;
            if (dx * dx + dy * dy > r2) continue;
            if (hasDup) {
                const before = dedupe.size;
                dedupe.add(entry.id);
                if (dedupe.size === before) continue;
            }
            budget -= 1;
            budgetIds.add(entry.id);
            this.prevObjects.set(entry.id, entry.json);
        }
        this.needsBaseline = false;
        this.clearPendingEvents();
    }
}
