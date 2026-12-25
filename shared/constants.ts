import { MAP_DATA } from './mapData.ts';

export const TICK_HZ = 60;
export const STEP_SECONDS = 1 / TICK_HZ;
export const STEP_MS = 1000 / TICK_HZ;
export const BROADCAST_HZ = 30;
export const MAX_FRAME_MS = 250;

export const WORLD_SIZE = MAP_DATA.worldSize;
export const WALL_THICKNESS = 128;
export const PLAYER_RADIUS = MAP_DATA.playerRadius;
export const PLAYER_MASS = 100;

export const BOX_SIZE = 128;
export const BOX_HALF = BOX_SIZE / 2;
export const BOX_MASS = 70;
export const BOX_HP = Infinity;

export const BARREL_RADIUS = 64;
export const BARREL_MASS = 50;
export const BARREL_HP = 50;

export const OIL_TANK_RADIUS = 102.4;
export const OIL_TANK_HP = 100;
export const OIL_TANK_MASS = 200;

export const THIN_WALL_SEGMENTS = 8;
export const THIN_WALL_SEGMENT_SIZE = 32;
export const THIN_WALL_HP = 30;

export const BUNKER_SIZE = 128;
export const BORDER_CUT_LEG = 520;
export const BORDER_CUT_EXT = 48;

export const BULLET_RADIUS = 4;
// Зона игнорирования у дула строго больше свипа BULLET_RADIUS, чтобы граница t=0 не убивала пулю в тик рождения.
export const MUZZLE_IGNORE_RADIUS = BULLET_RADIUS + 1;
export const BULLET_TTL_SEC = 3;
// Дуло относительно серверного центра игрока (= центра головы в кадре живого героя): кадр оружия держит дуло в (211, 112) при origin (95, 76).
export const BARREL_LOCAL_X = 116;
export const BARREL_LOCAL_Y = 36;

export const WALK_SPEED = 300;
export const RUN_SPEED = 540;
export const DASH_SPEED = 3000;
export const DASH_DURATION_MS = 250;
export const DASH_COOLDOWN_MS = 1000;
export const DASH_STAMINA_COST = 30;
export const STAMINA_MAX = 100;
export const RUN_STAMINA_PER_SEC = 20;
export const STAMINA_REGEN_PER_SEC = 15;
export const OIL_SLOW_MULTIPLIER = 0.45;

export const BLAST_DAMAGE_RADIUS = 500;
export const BLAST_MAX_DAMAGE = 100;
export const BLAST_PUSH_RADIUS = 700;
export const BLAST_KNOCKBACK_SPEED = 1800;
export const KNOCKBACK_DECAY_PER_SEC = 8;
export const KNOCKBACK_MIN_SPEED = 5;
export const BARREL_CHAIN_DELAY_MS = 60;
export const EXPLOSION_VISUAL_RADIUS = 500;
export const SCORCH_RADIUS = 350;

export const OIL_PUDDLE_TTL_MS = 20_000;
export const OIL_PUDDLE_RING_COUNT = 8;
export const OIL_PUDDLE_RING_DIST = 390;
export const OIL_PUDDLE_CENTER_RADIUS = 420;
export const OIL_PUDDLE_RING_RADIUS = 210;
export const SCORCH_TTL_MS = 60_000;

export const RESPAWN_DELAY_MS = 2000;
export const HEALTH_REGEN_DELAY_MS = 5000;
export const HEALTH_REGEN_INTERVAL_MS = 500;
export const HEALTH_REGEN_AMOUNT = 5;
export const HEALTH_MAX = 100;

export const BARREL_RESPAWN_MS = 50_000;
// Минимальная дистанция от центра живого героя до центра возрождаемой бочки (вне урона/отброса её взрыва, не «вплотную»).
export const BARREL_RESPAWN_MIN_PLAYER_DIST = 800;
export const THIN_WALL_RESPAWN_MS = 45_000;
export const OIL_TANK_RESPAWN_MS = 60_000;
export const SWITCH_DELAY_MS = 250;

export const MAX_PLAYERS = 100;
export const MAX_IDLE_SESSIONS = 300;
export const SESSION_GRACE_MS = 15_000;
export const HELLO_TIMEOUT_MS = 5000;
export const REPLACED_TERMINATE_MS = 2000;

export const INPUT_BUCKET_RATE = 60;
export const INPUT_BUCKET_BURST = 120;

export const MIN_VIEW_RADIUS = 1400;
export const MAX_VIEW_RADIUS = 2900;
export const DEFAULT_VIEW_RADIUS = 2715;

export const MAX_PAYLOAD_BYTES = 16_384;
export const MAX_WS_MESSAGE_BYTES = MAX_PAYLOAD_BYTES;
export const MAX_BUFFERED_BYTES = 65_536;
export const MAX_PENDING_EVENTS = 1000;
export const HEARTBEAT_INTERVAL_MS = 30_000;

export const INTERP_DELAY_MS = 100;
export const INTERPOLATION_HISTORY_MS = 1000;
export const MAX_INTERP_SAMPLES = 40;
export const MAX_EXTRAPOLATION_MS = 50;
export const SNAPSHOT_EXTRAPOLATION_MAX_MS = 100;
export const MAX_TURN_RAD_PER_SEC = 18;
export const MAX_OBJECTS_PER_SNAPSHOT = 2000;

export function clampViewRadius(radius: number): number {
    if (!Number.isFinite(radius)) return DEFAULT_VIEW_RADIUS;
    return Math.min(MAX_VIEW_RADIUS, Math.max(MIN_VIEW_RADIUS, radius));
}

export function explosionDamageAt(distance: number): number {
    if (distance >= BLAST_DAMAGE_RADIUS) return 0;
    return Math.round(BLAST_MAX_DAMAGE * (1 - (distance / BLAST_DAMAGE_RADIUS) ** 2));
}
