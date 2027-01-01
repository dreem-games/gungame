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
    /** Предсериализованный общий фрагмент {"p95Ms":...,"p99Ms":...} (считается раз в секунду на всех получателей). */
    serverStatsJson?: string;
}

// Все пули (игроков и босса) имеют type 'projectile' в JSON ObjectState; ObjectEntry не дублирует поле type.
// Подстрока с кавычками не встречается в серверных id (без кавычек), поэтому совпадает строго с type: 'projectile'.
function isProjectileObject(entry: ObjectEntry): boolean {
    return entry.json.includes('"type":"projectile"');
}

interface ObjectClassification {
    /** 1 — projectile, 0 — остальные; индексы совпадают с input.objects. */
    flags: Uint8Array;
    hasDuplicates: boolean;
}

const objectClassifications = new WeakMap<readonly ObjectEntry[], ObjectClassification>();
const scratchObjectIds = new Set<string>();

// input.objects общий для всех получателей одного broadcast(): скан JSON и проверка дублей id идут 1 раз на массив,
// а не на каждого получателя в каждом из двух проходов. WeakMap отпускает массив после завершения кадра.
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
 * Состояние дельта-снимков одного получателя.
 * Хранит JSON-строки видимых сущностей для O(1) сравнения и Map обновляется только после успешного `send`.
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
    // Заполняется в buildJson и переиспользуется в commitAfterSend только при том же объекте input.
    private lastSelectedInput: DeltaBuildInput | null = null;

    canSend(bufferedAmount: number): boolean {
        return bufferedAmount <= MAX_BUFFERED_BYTES;
    }

    /** При превышении буфера пропускаем кадр, требуем baseline, старые события сбрасываем, previous НЕ трогаем. */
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

    // Стабильная выборка объектов в бюджет MAX_OBJECTS_PER_SNAPSHOT: сначала ВСЕ не-пулевые объекты
    // (worldObjects, grenade, oilPuddle, scorch, fire) в исходном порядке, затем пули на оставшийся бюджет.
    // prevObjects и removedObjects согласуются строго через этот набор (как selectBudgetPlayers для игроков).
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

    /** Вызывается ТОЛЬКО после успешного синхронного вызова ws.send(text). */
    commitAfterSend(input: DeltaBuildInput): void {
        // В штатном цикле GameServer buildJson(input) уже заполнил выборку и множества id для этого же input.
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
