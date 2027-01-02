import {
    MAX_BUFFERED_BYTES,
    MAX_EVENTS_PER_SNAPSHOT,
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
    /** Pre-serialized shared fragment {"p95Ms":...,"p99Ms":...} (calculated once per second for all recipients). */
    serverStatsJson?: string;
}

// All bullets (players' and boss's) have type 'projectile' in ObjectState JSON; ObjectEntry does not duplicate type.
// The quoted substring cannot occur in server IDs (which contain no quotes), so it matches only type: 'projectile'.
function isProjectileObject(entry: ObjectEntry): boolean {
    return entry.json.includes('"type":"projectile"');
}

interface ObjectClassification {
    /** 1 means projectile, 0 means other; indices match input.objects. */
    flags: Uint8Array;
    hasDuplicates: boolean;
}

const objectClassifications = new WeakMap<readonly ObjectEntry[], ObjectClassification>();
const scratchObjectIds = new Set<string>();

// input.objects is shared by all recipients of one broadcast(): scan JSON and check duplicate IDs once per array,
// not per recipient on each of the two passes. WeakMap releases the array after the frame.
function classifyObjects(objects: readonly ObjectEntry[]): ObjectClassification {
    const cached = objectClassifications.get(objects);
    if (cached) return cached;
    const flags = new Uint8Array(objects.length);
    scratchObjectIds.clear();
    let hasDuplicates = false;
    for (let i = 0; i < objects.length; i++) {
        const entry = objects[i];
        flags[i] = isProjectileObject(entry) ? 1 : 0;
        if (!hasDuplicates) {
            scratchObjectIds.add(entry.id);
            if (scratchObjectIds.size !== i + 1) hasDuplicates = true;
        }
    }
    scratchObjectIds.clear();
    const next = { flags, hasDuplicates };
    objectClassifications.set(objects, next);
    return next;
}

/**
 * Delta snapshot state for one recipient.
 * Stores JSON strings of visible entities for O(1) comparison; the Map updates only after a successful `send`.
 */
export class RecipientDelta {
    needsBaseline = true;
    prevPlayers = new Map<string, string>();
    prevObjects = new Map<string, string>();
    pendingEvents: GameEvent[] = [];
    pendingEventJsons: string[] = [];

    private readonly budgetObjectIds = new Set<string>();
    private readonly budgetObjectEntries: ObjectEntry[] = [];
    private readonly budgetPlayerIds = new Set<string>();
    private readonly budgetPlayerEntries: PlayerEntry[] = [];
    // Filled in buildJson and reused in commitAfterSend only for the same input object.
    private lastSelectedInput: DeltaBuildInput | null = null;

    canSend(bufferedAmount: number): boolean {
        return bufferedAmount <= MAX_BUFFERED_BYTES;
    }

    /** When the buffer exceeds the limit, skip the frame, require a baseline, discard old events and leave previous untouched. */
    markBackpressureSkipped(): void {
        this.lastSelectedInput = null;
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
            // Aggro screams are audible beyond viewRadius (up to ZOMBIE_SCREAM_MAX_HEAR_DIST); other events use viewRadius strictly.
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

    // Stable selection of the first MAX_PLAYERS_PER_SNAPSHOT visible IDs in input.players order (no reshuffling between frames).
    // prevPlayers and removedPlayers are reconciled strictly through this set: IDs displaced by the budget enter removedPlayers.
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

    // Stable object selection within MAX_OBJECTS_PER_SNAPSHOT: first ALL non-bullet objects
    // (worldObjects, grenade, oilPuddle, scorch, fire) in original order, then bullets in the remaining budget.
    // prevObjects and removedObjects are reconciled strictly through this set (like selectBudgetPlayers for players).
    private selectBudgetObjects(input: DeltaBuildInput): ObjectEntry[] {
        const selected = this.budgetObjectEntries;
        const budgetIds = this.budgetObjectIds;
        selected.length = 0;
        budgetIds.clear();
        const objects = input.objects;
        const { flags, hasDuplicates } = classifyObjects(objects);
        const r2 = input.radius * input.radius;
        const cx = input.centerX;
        const cy = input.centerY;
        const limit = MAX_OBJECTS_PER_SNAPSHOT;
        if (!hasDuplicates) {
            for (let pass = 0; pass < 2; pass++) {
                for (let i = 0, len = objects.length; i < len; i++) {
                    if (flags[i] !== pass) continue;
                    const entry = objects[i];
                    const dx = entry.x - cx;
                    const dy = entry.y - cy;
                    if (dx * dx + dy * dy > r2) continue;
                    selected.push(entry);
                    budgetIds.add(entry.id);
                    if (selected.length >= limit) return selected;
                }
            }
            return selected;
        }
        for (let pass = 0; pass < 2; pass++) {
            for (let i = 0, len = objects.length; i < len; i++) {
                if (flags[i] !== pass) continue;
                const entry = objects[i];
                if (budgetIds.has(entry.id)) continue;
                const dx = entry.x - cx;
                const dy = entry.y - cy;
                if (dx * dx + dy * dy > r2) continue;
                selected.push(entry);
                budgetIds.add(entry.id);
                if (selected.length >= limit) return selected;
            }
        }
        return selected;
    }

    buildJson(input: DeltaBuildInput): { json: string; isBaseline: boolean } | null {
        const isBaseline = this.needsBaseline;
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

        const selectedObjects = this.selectBudgetObjects(input);
        this.lastSelectedInput = input;
        const budgetIds = this.budgetObjectIds;
        let objectsJson = '';
        let firstObject = true;
        for (const entry of selectedObjects) {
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
            this.pendingEventJsons.length > MAX_EVENTS_PER_SNAPSHOT
                ? this.pendingEventJsons.slice(-MAX_EVENTS_PER_SNAPSHOT)
                : this.pendingEventJsons;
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

    /** Called ONLY after a successful synchronous ws.send(text) call. */
    commitAfterSend(input: DeltaBuildInput): void {
        // In the normal GameServer loop, buildJson(input) already populated the selection and ID sets for this same input.
        if (this.lastSelectedInput !== input) {
            this.selectBudgetPlayers(input);
            this.selectBudgetObjects(input);
        }
        this.lastSelectedInput = null;
        const selectedPlayers = this.budgetPlayerEntries;
        const selectedObjects = this.budgetObjectEntries;
        const budgetPlayerIds = this.budgetPlayerIds;
        const prevPlayers = this.prevPlayers;
        for (const id of prevPlayers.keys()) {
            if (!budgetPlayerIds.has(id)) prevPlayers.delete(id);
        }
        for (let i = 0, n = selectedPlayers.length; i < n; i++) {
            const entry = selectedPlayers[i];
            prevPlayers.set(entry.id, entry.json);
        }
        const budgetIds = this.budgetObjectIds;
        const prevObjects = this.prevObjects;
        for (const id of prevObjects.keys()) {
            if (!budgetIds.has(id)) prevObjects.delete(id);
        }
        for (let i = 0, n = selectedObjects.length; i < n; i++) {
            const entry = selectedObjects[i];
            prevObjects.set(entry.id, entry.json);
        }
        this.needsBaseline = false;
        this.clearPendingEvents();
    }
}
