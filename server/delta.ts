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
        for (const entry of entries) {
            const ev = entry.event;
            const isVictim = ev.type === 'playerDamaged' && ev.id === selfId;
            const dist = Math.hypot(ev.x - centerX, ev.y - centerY);
            if (isVictim || dist <= radius) {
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

    /**
     * Формирует JSON строку кадра (не меняет previous до commit).
     * Возвращает null, если сообщение нарушило бы лимиты валидатора (например слишком много объектов в базлайне).
     */
    buildJson(input: DeltaBuildInput): { json: string; isBaseline: boolean } | null {
        const isBaseline = this.needsBaseline;
        const r2 = input.radius * input.radius;

        const visPlayerIds = new Set<string>();
        const nextPlayers = new Map<string, string>();
        const playerChunks: string[] = [];
        for (const entry of input.players) {
            if (entry.id === input.self.id) continue;
            const dx = entry.x - input.centerX;
            const dy = entry.y - input.centerY;
            if (dx * dx + dy * dy > r2) continue;
            visPlayerIds.add(entry.id);
            nextPlayers.set(entry.id, entry.json);
            if (isBaseline || this.prevPlayers.get(entry.id) !== entry.json) {
                playerChunks.push(entry.json);
            }
        }

        const nextObjects = new Map<string, string>();
        const objectChunks: string[] = [];
        let objectBudget = MAX_OBJECTS_PER_SNAPSHOT;
        for (const entry of input.objects) {
            if (objectBudget <= 0) break;
            const dx = entry.x - input.centerX;
            const dy = entry.y - input.centerY;
            if (dx * dx + dy * dy > r2) continue;
            if (nextObjects.has(entry.id)) continue;
            nextObjects.set(entry.id, entry.json);
            if (isBaseline || this.prevObjects.get(entry.id) !== entry.json) {
                objectChunks.push(entry.json);
                objectBudget -= 1;
            }
        }

        const removedPlayerChunks: string[] = [];
        const removedObjectChunks: string[] = [];
        if (!isBaseline) {
            for (const id of this.prevPlayers.keys()) {
                if (!visPlayerIds.has(id)) removedPlayerChunks.push(JSON.stringify(id));
            }
            for (const id of this.prevObjects.keys()) {
                if (!nextObjects.has(id)) removedObjectChunks.push(JSON.stringify(id));
            }
        }

        const eventChunks = this.pendingEventJsons.slice(-256);
        const json =
            `{"v":${PROTOCOL_VERSION},"type":"snapshot","baseline":${isBaseline ? 'true' : 'false'},` +
            `"tick":${input.tick},"serverTimeMs":${Math.round(input.serverTimeMs * 10) / 10},` +
            `"self":${JSON.stringify(input.self)},` +
            `"players":[${playerChunks.join(',')}],` +
            `"objects":[${objectChunks.join(',')}],` +
            `"removedPlayers":[${removedPlayerChunks.join(',')}],` +
            `"removedObjects":[${removedObjectChunks.join(',')}],` +
            `"events":[${eventChunks.join(',')}]}`;

        return { json, isBaseline };
    }

    /** Вызывается ТОЛЬКО после успешного синхронного вызова ws.send(text). */
    commitAfterSend(input: DeltaBuildInput): void {
        const r2 = input.radius * input.radius;
        const visPlayerIds = new Set<string>();
        const nextObjects = new Map<string, string>();
        for (const entry of input.players) {
            if (entry.id === input.self.id) continue;
            const dx = entry.x - input.centerX;
            const dy = entry.y - input.centerY;
            if (dx * dx + dy * dy <= r2) visPlayerIds.add(entry.id);
        }
        for (const entry of input.objects) {
            if (nextObjects.size >= MAX_OBJECTS_PER_SNAPSHOT) break;
            const dx = entry.x - input.centerX;
            const dy = entry.y - input.centerY;
            if (dx * dx + dy * dy <= r2 && !nextObjects.has(entry.id)) {
                nextObjects.set(entry.id, entry.json);
            }
        }
        for (const id of this.prevPlayers.keys()) {
            if (!visPlayerIds.has(id)) this.prevPlayers.delete(id);
        }
        for (const entry of input.players) {
            if (visPlayerIds.has(entry.id)) this.prevPlayers.set(entry.id, entry.json);
        }
        for (const id of this.prevObjects.keys()) {
            if (!nextObjects.has(id)) this.prevObjects.delete(id);
        }
        for (const [id, json] of nextObjects) this.prevObjects.set(id, json);
        this.needsBaseline = false;
        this.clearPendingEvents();
    }
}
