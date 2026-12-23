import { MAX_BUFFERED_BYTES, MAX_OBJECTS_PER_SNAPSHOT, MAX_PENDING_EVENTS } from '../shared/constants.ts';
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
}

type Entry = { id: string; x: number; y: number };

type LookupCache<V extends Entry> = {
    map: Map<string, V>;
    duplicates: boolean;
};

const playerLookups = new WeakMap<readonly PlayerEntry[], LookupCache<PlayerEntry>>();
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
        for (const entry of entries) {
            const ev = entry.event;
            const dx = ev.x - centerX;
            const dy = ev.y - centerY;
            const isVictim = ev.type === 'playerDamaged' && ev.id === selfId;
            if (isVictim || dx * dx + dy * dy <= r2) {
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

    buildJson(input: DeltaBuildInput): { json: string; isBaseline: boolean } | null {
        const isBaseline = this.needsBaseline;
        const r2 = input.radius * input.radius;
        const cx = input.centerX;
        const cy = input.centerY;
        const selfId = input.self.id;
        const prevPlayers = this.prevPlayers;
        const prevObjects = this.prevObjects;

        let playersJson = '';
        let firstPlayer = true;
        for (const entry of input.players) {
            if (entry.id === selfId) continue;
            const dx = entry.x - cx;
            const dy = entry.y - cy;
            if (dx * dx + dy * dy > r2) continue;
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
            if (isBaseline || prevObjects.get(entry.id) !== entry.json) {
                objectsJson += (firstObject ? '' : ',') + entry.json;
                firstObject = false;
            }
        }

        const pLookup = cachedLookup(input.players, playerLookups).map;
        const oMap = objLookup.map;
        let removedPlayersJson = '';
        let removedObjectsJson = '';
        if (!isBaseline) {
            let firstRemovedP = true;
            for (const id of prevPlayers.keys()) {
                if (id === selfId) continue;
                const entry = pLookup.get(id);
                const dx = entry ? entry.x - cx : 0;
                const dy = entry ? entry.y - cy : 0;
                if (!entry || dx * dx + dy * dy > r2) {
                    removedPlayersJson += (firstRemovedP ? '' : ',') + JSON.stringify(id);
                    firstRemovedP = false;
                }
            }
            let firstRemovedO = true;
            for (const id of prevObjects.keys()) {
                const entry = oMap.get(id);
                const dx = entry ? entry.x - cx : 0;
                const dy = entry ? entry.y - cy : 0;
                if (!entry || dx * dx + dy * dy > r2) {
                    removedObjectsJson += (firstRemovedO ? '' : ',') + JSON.stringify(id);
                    firstRemovedO = false;
                }
            }
        }

        const eventJsons =
            this.pendingEventJsons.length > 256 ? this.pendingEventJsons.slice(-256) : this.pendingEventJsons;
        const json =
            `{"v":${PROTOCOL_VERSION},"type":"snapshot","baseline":${isBaseline ? 'true' : 'false'},` +
            `"tick":${input.tick},"serverTimeMs":${Math.round(input.serverTimeMs * 10) / 10},` +
            `"self":${JSON.stringify(input.self)},` +
            `"players":[${playersJson}],` +
            `"objects":[${objectsJson}],` +
            `"removedPlayers":[${removedPlayersJson}],` +
            `"removedObjects":[${removedObjectsJson}],` +
            `"events":[${eventJsons.join(',')}]}`;

        return { json, isBaseline };
    }

    /** Вызывается ТОЛЬКО после успешного синхронного вызова ws.send(text). */
    commitAfterSend(input: DeltaBuildInput): void {
        const r2 = input.radius * input.radius;
        const cx = input.centerX;
        const cy = input.centerY;
        const selfId = input.self.id;
        const pMap = cachedLookup(input.players, playerLookups).map;
        const oMap = cachedLookup(input.objects, objectLookups).map;
        for (const id of this.prevPlayers.keys()) {
            if (id === selfId) {
                this.prevPlayers.delete(id);
                continue;
            }
            const entry = pMap.get(id);
            const dx = entry ? entry.x - cx : 0;
            const dy = entry ? entry.y - cy : 0;
            if (!entry || dx * dx + dy * dy > r2) this.prevPlayers.delete(id);
        }
        for (const id of this.prevObjects.keys()) {
            const entry = oMap.get(id);
            const dx = entry ? entry.x - cx : 0;
            const dy = entry ? entry.y - cy : 0;
            if (!entry || dx * dx + dy * dy > r2) this.prevObjects.delete(id);
        }
        for (const entry of input.players) {
            if (entry.id !== selfId) {
                const dx = entry.x - cx;
                const dy = entry.y - cy;
                if (dx * dx + dy * dy <= r2) this.prevPlayers.set(entry.id, entry.json);
            }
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
            this.prevObjects.set(entry.id, entry.json);
        }
        this.needsBaseline = false;
        this.clearPendingEvents();
    }
}
