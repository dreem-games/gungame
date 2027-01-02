import {
    BOSS_ID,
    COOP_GROUP_MIN_LENGTH,
    DASH_COOLDOWN_MS,
    DASH_DURATION_MS,
    HORDE_DURATION_MS,
    GRENADE_AMMO_COUNT,
    MAX_EVENTS_PER_SNAPSHOT,
    MAX_OBJECTS_PER_SNAPSHOT,
    MAX_PLAYERS_PER_SNAPSHOT,
    MAX_VIEW_RADIUS,
    WORLD_SIZE,
    isCheatId
} from './constants.ts';
import { canonicalAngle, normalizeMove } from './movement.ts';
import {
    PROTOCOL_VERSION,
    type BenchUpgradeState,
    type BossAttackKind,
    type ClientCommand,
    type GameEvent,
    type ObjectState,
    type ObjectType,
    type PlayerState,
    type SelfState,
    type ServerMessage
} from './protocol.ts';
import { WEAPON_IDS, isWeaponId, maxWeaponAmmo, type WeaponId } from './weapons.ts';

export { MAX_EVENTS_PER_SNAPSHOT, MAX_PLAYERS_PER_SNAPSHOT };
export const MAX_REMOVED_PER_SNAPSHOT = 2048;

export type ClientParseResult =
    | { ok: true; command: ClientCommand }
    | { ok: false; reason: 'invalid' | 'unsupported-version' };

function isRecord(v: unknown): v is Record<string, unknown> {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
    return typeof v === 'number' && Number.isFinite(v);
}

function isNonNegFinite(v: unknown): v is number {
    return isFiniteNumber(v) && v >= 0;
}

// Bounds exceed all server values (map 6144, bullets ≤3600 px/s, dash 3000, explosion 500), but reject garbage.
const MIN_COORD = -1_024;
const MAX_COORD = WORLD_SIZE + 1_024;
const MAX_ABS_SPEED = 20_000;
const MAX_ABS_ROTATION = 100_000;
const MAX_RADIUS = 2_000;

function isCoord(v: unknown): v is number {
    return isFiniteNumber(v) && v >= MIN_COORD && v <= MAX_COORD;
}

function isSpeed(v: unknown): v is number {
    return isFiniteNumber(v) && Math.abs(v) <= MAX_ABS_SPEED;
}

function isRotation(v: unknown): v is number {
    return isFiniteNumber(v) && Math.abs(v) <= MAX_ABS_ROTATION;
}

function isIdString(v: unknown): v is string {
    return typeof v === 'string' && v.length >= 1 && v.length <= 64;
}

function isTokenString(v: unknown): v is string {
    return typeof v === 'string' && v.length >= 1 && v.length <= 64 && /^[A-Za-z0-9_-]+$/.test(v);
}

const KNOWN_CLIENT_TYPES = new Set([
    'hello',
    'input',
    'reload',
    'switchWeapon',
    'respawn',
    'grenadeStart',
    'grenadeEnd',
    'interact',
    'cheat'
]);

export function parseClientCommand(raw: unknown): ClientParseResult {
    if (!isRecord(raw) || typeof raw.type !== 'string') return { ok: false, reason: 'invalid' };
    if (!KNOWN_CLIENT_TYPES.has(raw.type)) return { ok: false, reason: 'invalid' };
    if (raw.v !== PROTOCOL_VERSION || !Number.isInteger(raw.v)) return { ok: false, reason: 'unsupported-version' };

    switch (raw.type) {
        case 'hello': {
            if (raw.sessionToken !== undefined && !isTokenString(raw.sessionToken)) {
                return { ok: false, reason: 'invalid' };
            }
            if (
                raw.coopGroup !== undefined &&
                !(isTokenString(raw.coopGroup) && raw.coopGroup.length >= COOP_GROUP_MIN_LENGTH)
            ) {
                return { ok: false, reason: 'invalid' };
            }
            return {
                ok: true,
                command: {
                    type: 'hello',
                    ...(raw.sessionToken !== undefined ? { sessionToken: raw.sessionToken } : {}),
                    ...(raw.coopGroup !== undefined ? { coopGroup: raw.coopGroup } : {})
                }
            };
        }
        case 'input': {
            const hasHalfW = raw.viewHalfWidth !== undefined;
            const hasHalfH = raw.viewHalfHeight !== undefined;
            if (
                !Number.isSafeInteger(raw.seq) ||
                (raw.seq as number) < 0 ||
                !isFiniteNumber(raw.moveX) ||
                !isFiniteNumber(raw.moveY) ||
                !isFiniteNumber(raw.aimAngle) ||
                Math.abs(raw.aimAngle) > 100_000 ||
                typeof raw.running !== 'boolean' ||
                typeof raw.trigger !== 'boolean' ||
                typeof raw.dash !== 'boolean' ||
                (raw.viewRadius !== undefined && !isFiniteNumber(raw.viewRadius)) ||
                hasHalfW !== hasHalfH ||
                (hasHalfW &&
                    (!isFiniteNumber(raw.viewHalfWidth) ||
                        !isFiniteNumber(raw.viewHalfHeight) ||
                        raw.viewHalfWidth <= 0 ||
                        raw.viewHalfHeight <= 0 ||
                        raw.viewHalfWidth > MAX_VIEW_RADIUS ||
                        raw.viewHalfHeight > MAX_VIEW_RADIUS))
            ) {
                return { ok: false, reason: 'invalid' };
            }
            const move = normalizeMove(raw.moveX, raw.moveY);
            const aimAngle = canonicalAngle(raw.aimAngle);
            const command: ClientCommand = {
                type: 'input',
                seq: raw.seq as number,
                moveX: move.x,
                moveY: move.y,
                aimAngle,
                running: raw.running,
                trigger: raw.trigger,
                dash: raw.dash,
                ...(raw.viewRadius !== undefined ? { viewRadius: raw.viewRadius as number } : {}),
                ...(hasHalfW && hasHalfH
                    ? { viewHalfWidth: raw.viewHalfWidth as number, viewHalfHeight: raw.viewHalfHeight as number }
                    : {})
            };
            return { ok: true, command };
        }
        case 'reload':
            return { ok: true, command: { type: 'reload' } };
        case 'interact':
            return { ok: true, command: { type: 'interact' } };
        case 'switchWeapon':
            return isWeaponId(raw.weaponId)
                ? { ok: true, command: { type: 'switchWeapon', weaponId: raw.weaponId } }
                : { ok: false, reason: 'invalid' };
        case 'respawn':
            return { ok: true, command: { type: 'respawn' } };
        case 'grenadeStart':
            return { ok: true, command: { type: 'grenadeStart' } };
        case 'grenadeEnd':
            return { ok: true, command: { type: 'grenadeEnd' } };
        case 'cheat':
            // No target/playerId from the frame: the command affects only the sender's session (extra keys are stripped).
            return isCheatId(raw.cheat) && typeof raw.enabled === 'boolean'
                ? { ok: true, command: { type: 'cheat', cheat: raw.cheat, enabled: raw.enabled } }
                : { ok: false, reason: 'invalid' };
        default:
            return { ok: false, reason: 'invalid' };
    }
}

export function parseClientMessage(raw: unknown): ClientCommand | null {
    const result = parseClientCommand(raw);
    return result.ok ? result.command : null;
}

function isPlayerShape(v: Record<string, unknown>): boolean {
    return (
        isIdString(v.id) &&
        isCoord(v.x) &&
        isCoord(v.y) &&
        isSpeed(v.vx) &&
        isSpeed(v.vy) &&
        isRotation(v.rotation) &&
        isFiniteNumber(v.hp) &&
        v.hp >= 0 &&
        v.hp <= 100 &&
        typeof v.isDead === 'boolean' &&
        Number.isSafeInteger(v.teleportSeq) &&
        (v.teleportSeq as number) >= 0
    );
}

function toPlayerState(v: Record<string, unknown>): PlayerState {
    return {
        id: v.id as string,
        x: v.x as number,
        y: v.y as number,
        vx: v.vx as number,
        vy: v.vy as number,
        rotation: v.rotation as number,
        hp: v.hp as number,
        isDead: v.isDead as boolean,
        teleportSeq: v.teleportSeq as number
    };
}

export function parsePlayerState(v: unknown): PlayerState | null {
    if (!isRecord(v) || !isPlayerShape(v)) return null;
    const base = toPlayerState(v);
    if (v.bossKind !== undefined) {
        if (v.bossKind !== 'zombie' || v.id !== BOSS_ID) return null;
        return { ...base, bossKind: 'zombie' };
    }
    if (v.id !== BOSS_ID) return base;
    const out: PlayerState = { ...base };
    if (v.bossAimAngle !== undefined) {
        if (!isRotation(v.bossAimAngle)) return null;
        out.bossAimAngle = v.bossAimAngle;
    }
    if (v.bossArmAngles !== undefined) {
        if (
            !Array.isArray(v.bossArmAngles) ||
            v.bossArmAngles.length !== 2 ||
            !isRotation(v.bossArmAngles[0]) ||
            !isRotation(v.bossArmAngles[1])
        ) {
            return null;
        }
        out.bossArmAngles = [v.bossArmAngles[0], v.bossArmAngles[1]];
    }
    return out;
}

function parseWeaponIdList(raw: unknown): WeaponId[] | null {
    if (raw === undefined) return [];
    if (!Array.isArray(raw) || raw.length > WEAPON_IDS.length) return null;
    const out: WeaponId[] = [];
    for (const item of raw) {
        if (!isWeaponId(item)) return null;
        out.push(item);
    }
    if (new Set(out).size !== out.length) return null;
    return out;
}

export function parseSelfState(v: unknown): SelfState | null {
    if (!isRecord(v) || !isPlayerShape(v) || !isWeaponId(v.weaponId)) return null;
    let hordeRemainingMs: number | undefined;
    if (v.hordeRemainingMs !== undefined) {
        if (
            !isFiniteNumber(v.hordeRemainingMs) ||
            v.hordeRemainingMs < 0 ||
            v.hordeRemainingMs > HORDE_DURATION_MS + 60_000
        ) {
            return null;
        }
        hordeRemainingMs = v.hordeRemainingMs;
    }
    const upgradedIds = parseWeaponIdList(v.upgradedWeaponIds);
    const benchedIds = parseWeaponIdList(v.benchedWeaponIds);
    if (!upgradedIds || !benchedIds) return null;
    let dash: SelfState['dash'];
    if (v.dash !== undefined) {
        if (!isRecord(v.dash)) return null;
        const seq = v.dash.seq;
        const remainingMs = v.dash.remainingMs;
        const cooldownMs = v.dash.cooldownMs;
        if (
            !Number.isSafeInteger(seq) ||
            (seq as number) < 0 ||
            !isNonNegFinite(remainingMs) ||
            (remainingMs as number) > DASH_DURATION_MS ||
            !isNonNegFinite(cooldownMs) ||
            (cooldownMs as number) <= 0 ||
            (cooldownMs as number) > DASH_COOLDOWN_MS
        ) {
            return null;
        }
        dash = { seq: seq as number, remainingMs: remainingMs as number, cooldownMs: cooldownMs as number };
    }
    if (
        !isFiniteNumber(v.stamina) ||
        v.stamina < 0 ||
        v.stamina > 100 ||
        !Number.isSafeInteger(v.ammo) ||
        (v.ammo as number) < 0 ||
        (v.ammo as number) > maxWeaponAmmo(v.weaponId) ||
        !isNonNegFinite(v.reloadRemainingMs) ||
        !isNonNegFinite(v.switchRemainingMs) ||
        !isNonNegFinite(v.respawnRemainingMs) ||
        !Number.isSafeInteger(v.grenadeAmmo) ||
        (v.grenadeAmmo as number) < 0 ||
        (v.grenadeAmmo as number) > GRENADE_AMMO_COUNT
    ) {
        return null;
    }
    return {
        ...toPlayerState(v),
        stamina: v.stamina,
        weaponId: v.weaponId as WeaponId,
        ammo: v.ammo as number,
        reloadRemainingMs: v.reloadRemainingMs,
        switchRemainingMs: v.switchRemainingMs,
        respawnRemainingMs: v.respawnRemainingMs,
        grenadeAmmo: v.grenadeAmmo as number,
        ...(upgradedIds.length > 0 ? { upgradedWeaponIds: upgradedIds } : {}),
        ...(benchedIds.length > 0 ? { benchedWeaponIds: benchedIds } : {}),
        ...(hordeRemainingMs !== undefined ? { hordeRemainingMs } : {}),
        ...(dash !== undefined ? { dash } : {})
    };
}

const OBJECT_TYPES = new Set<string>([
    'box',
    'bunker',
    'barrel',
    'oilTank',
    'thinWall',
    'projectile',
    'oilPuddle',
    'scorch',
    'grenade',
    'weaponBench',
    'fire',
    'grenadeBox'
]);

const BOSS_ATTACK_KINDS = new Set<string>(['jabL', 'jabR', 'hookL', 'hookR', 'lunge', 'bull']);

function isBossAttackKind(v: unknown): v is BossAttackKind {
    return typeof v === 'string' && BOSS_ATTACK_KINDS.has(v);
}

export function parseObjectState(v: unknown): ObjectState | null {
    if (
        !isRecord(v) ||
        !isIdString(v.id) ||
        typeof v.type !== 'string' ||
        !OBJECT_TYPES.has(v.type) ||
        !isCoord(v.x) ||
        !isCoord(v.y) ||
        !isSpeed(v.vx) ||
        !isSpeed(v.vy) ||
        !isRotation(v.rotation)
    ) {
        return null;
    }
    if (v.radius !== undefined && (!isFiniteNumber(v.radius) || v.radius <= 0 || v.radius > MAX_RADIUS)) return null;
    if ((v.type === 'oilPuddle' || v.type === 'scorch' || v.type === 'fire') && v.radius === undefined) return null;
    if (v.type === 'projectile') {
        if (v.upgraded !== undefined && typeof v.upgraded !== 'boolean') return null;
        if (v.upgraded === true && !isWeaponId(v.weaponId)) return null;
    }
    let upgrade: BenchUpgradeState | undefined;
    if (v.type === 'weaponBench' && v.upgrade !== undefined) {
        const u = v.upgrade;
        if (!isRecord(u) || !isWeaponId(u.weaponId) || typeof u.upgraded !== 'boolean') return null;
        if (u.upgraded === false) {
            if (!isNonNegFinite(u.readyAtMs)) return null;
            upgrade = { weaponId: u.weaponId, upgraded: false, readyAtMs: u.readyAtMs };
        } else {
            upgrade = { weaponId: u.weaponId, upgraded: true };
        }
    }
    const base: ObjectState = {
        id: v.id,
        type: v.type as ObjectType,
        x: v.x,
        y: v.y,
        vx: v.vx,
        vy: v.vy,
        rotation: v.rotation
    };
    if (v.radius !== undefined) base.radius = v.radius;
    if (v.type === 'projectile' && v.upgraded === true && isWeaponId(v.weaponId)) {
        base.upgraded = true;
        base.weaponId = v.weaponId;
    }
    if (v.type === 'weaponBench' && upgrade) base.upgrade = upgrade;
    if (v.type === 'grenadeBox' && v.supply !== undefined) {
        const s = v.supply;
        if (!isRecord(s) || !isNonNegFinite(s.readyAtMs)) return null;
        base.supply = { readyAtMs: s.readyAtMs };
    }
    return base;
}

export function parseGameEvent(v: unknown): GameEvent | null {
    if (!isRecord(v) || typeof v.type !== 'string') return null;
    if (v.type === 'playerShot') {
        if (
            !isIdString(v.playerId) ||
            !isWeaponId(v.weaponId) ||
            !isCoord(v.x) ||
            !isCoord(v.y) ||
            !isRotation(v.angle) ||
            (v.upgraded !== undefined && typeof v.upgraded !== 'boolean')
        ) {
            return null;
        }
        return {
            type: 'playerShot',
            playerId: v.playerId,
            weaponId: v.weaponId,
            x: v.x,
            y: v.y,
            angle: v.angle,
            ...(v.upgraded === true ? { upgraded: true } : {})
        };
    }
    if (v.type === 'playerDamaged') {
        if (!isIdString(v.id) || !isNonNegFinite(v.damage) || !isCoord(v.x) || !isCoord(v.y)) return null;
        return { type: 'playerDamaged', id: v.id, damage: v.damage, x: v.x, y: v.y };
    }
    if (v.type === 'zombieAttack') {
        if (!isIdString(v.id) || !isCoord(v.x) || !isCoord(v.y) || !isRotation(v.angle)) return null;
        if (v.attackKind !== undefined) {
            if (!isBossAttackKind(v.attackKind)) return null;
            if (v.id === BOSS_ID) {
                return { type: 'zombieAttack', id: v.id, x: v.x, y: v.y, angle: v.angle, attackKind: v.attackKind };
            }
        }
        return { type: 'zombieAttack', id: v.id, x: v.x, y: v.y, angle: v.angle };
    }
    if (v.type === 'zombieAggro') {
        if (!isIdString(v.id) || !isCoord(v.x) || !isCoord(v.y)) return null;
        return { type: 'zombieAggro', id: v.id, x: v.x, y: v.y };
    }
    if (v.type === 'impact') {
        if (
            !isIdString(v.id) ||
            !isCoord(v.x) ||
            !isCoord(v.y) ||
            (v.surface !== 'flesh' && v.surface !== 'metal' && v.surface !== 'wood' && v.surface !== 'concrete') ||
            (v.pierce !== undefined && typeof v.pierce !== 'boolean') ||
            (v.damage !== undefined && (!isFiniteNumber(v.damage) || v.damage <= 0 || v.damage > 100_000))
        ) {
            return null;
        }
        if (v.pierce === true) {
            if (v.surface !== 'flesh' || !isRotation(v.angle)) return null;
            return {
                type: 'impact',
                id: v.id,
                x: v.x,
                y: v.y,
                surface: v.surface,
                pierce: true,
                angle: v.angle,
                ...(v.damage !== undefined && v.surface === 'flesh' && v.id === BOSS_ID ? { damage: v.damage } : {})
            };
        }
        return {
            type: 'impact',
            id: v.id,
            x: v.x,
            y: v.y,
            surface: v.surface,
            ...(v.damage !== undefined && v.surface === 'flesh' && v.id === BOSS_ID ? { damage: v.damage } : {})
        };
    }
    if (v.type === 'explosion') {
        if (
            !isIdString(v.id) ||
            (v.kind !== 'barrel' && v.kind !== 'oilTank' && v.kind !== 'grenade' && v.kind !== 'blood') ||
            !isCoord(v.x) ||
            !isCoord(v.y) ||
            !isFiniteNumber(v.radius) ||
            v.radius <= 0 ||
            v.radius > MAX_RADIUS ||
            (v.angle !== undefined && !isRotation(v.angle))
        ) {
            return null;
        }
        return {
            type: 'explosion',
            id: v.id,
            kind: v.kind,
            x: v.x,
            y: v.y,
            radius: v.radius,
            ...(v.kind === 'blood' && v.angle !== undefined ? { angle: v.angle } : {})
        };
    }
    return null;
}

function parseStringArray(raw: unknown, maxLen: number): string[] | null {
    if (!Array.isArray(raw) || raw.length > maxLen) return null;
    const out: string[] = [];
    for (const item of raw) {
        if (!isIdString(item)) return null;
        out.push(item);
    }
    return out;
}

function parseServerMessageInner(v: unknown): ServerMessage | null {
    if (!isRecord(v) || v.v !== PROTOCOL_VERSION || typeof v.type !== 'string') return null;

    if (v.type === 'welcome') {
        if (!isIdString(v.id) || !isTokenString(v.sessionToken)) return null;
        return { v: PROTOCOL_VERSION, type: 'welcome', id: v.id, sessionToken: v.sessionToken };
    }

    if (v.type !== 'snapshot') return null;
    if (
        typeof v.baseline !== 'boolean' ||
        !Number.isSafeInteger(v.tick) ||
        (v.tick as number) < 0 ||
        !isNonNegFinite(v.serverTimeMs) ||
        !Array.isArray(v.players) ||
        v.players.length > MAX_PLAYERS_PER_SNAPSHOT ||
        !Array.isArray(v.objects) ||
        v.objects.length > MAX_OBJECTS_PER_SNAPSHOT ||
        !Array.isArray(v.events) ||
        v.events.length > MAX_EVENTS_PER_SNAPSHOT
    ) {
        return null;
    }

    const self = parseSelfState(v.self);
    if (!self) return null;

    const players: PlayerState[] = [];
    for (const p of v.players) {
        const parsed = parsePlayerState(p);
        if (!parsed) return null;
        players.push(parsed);
    }

    const objects: ObjectState[] = [];
    for (const o of v.objects) {
        const parsed = parseObjectState(o);
        if (!parsed) return null;
        objects.push(parsed);
    }

    const removedPlayers = parseStringArray(v.removedPlayers, MAX_REMOVED_PER_SNAPSHOT);
    const removedObjects = parseStringArray(v.removedObjects, MAX_REMOVED_PER_SNAPSHOT);
    if (!removedPlayers || !removedObjects) return null;

    let ackInputSeq: number | undefined;
    if (v.ackInputSeq !== undefined) {
        if (!Number.isSafeInteger(v.ackInputSeq) || (v.ackInputSeq as number) < -1) return null;
        ackInputSeq = v.ackInputSeq as number;
    }
    let serverStats: { p95Ms: number; p99Ms: number } | undefined;
    if (v.serverStats !== undefined) {
        if (!isRecord(v.serverStats) || !isNonNegFinite(v.serverStats.p95Ms) || !isNonNegFinite(v.serverStats.p99Ms)) {
            return null;
        }
        serverStats = { p95Ms: v.serverStats.p95Ms, p99Ms: v.serverStats.p99Ms };
    }

    const events: GameEvent[] = [];
    for (const ev of v.events) {
        const parsed = parseGameEvent(ev);
        if (!parsed) return null;
        events.push(parsed);
    }

    return {
        v: PROTOCOL_VERSION,
        type: 'snapshot',
        baseline: v.baseline,
        tick: v.tick as number,
        serverTimeMs: v.serverTimeMs,
        self,
        players,
        objects,
        removedPlayers,
        removedObjects,
        events,
        ...(ackInputSeq !== undefined ? { ackInputSeq } : {}),
        ...(serverStats ? { serverStats } : {})
    };
}

export function parseServerMessage(v: unknown): ServerMessage | null {
    try {
        return parseServerMessageInner(v);
    } catch {
        return null;
    }
}

export function isServerMessage(v: unknown): v is ServerMessage {
    return parseServerMessage(v) !== null;
}
