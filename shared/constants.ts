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
// Рикошет винтовки+ только при скользящем ударе: sin(угла к плоскости стены) строго < sin(30°) = 0.5.
export const RICOCHET_MAX_PLANE_SIN = 0.5;
// Погрешность Math.sin(Math.PI/6) (~5.6e-17): допуск отодвигает порог на ~2e-9°, чтобы ровно 30° не рикошетило.
export const RICOCHET_SIN_EPSILON = 1e-9;
// Отступ новой стартовой точки наружу по нормали от стены после отскока (защита от самопересечения).
export const RICOCHET_EPSILON_PX = 1;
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

export const GRENADE_AMMO_COUNT = 2;
export const GRENADE_COOLDOWN_MS = 1000;
export const GRENADE_CHARGE_FULL_MS = 1000;
export const GRENADE_MIN_SPEED_PX_PER_SEC = 600;
export const GRENADE_MAX_SPEED_PX_PER_SEC = 1800;
export const GRENADE_STOP_MS = 1000;
export const GRENADE_FUSE_MS = 2000;
export const GRENADE_ARM_MS = 100;
export const GRENADE_RADIUS = 16;
export const GRENADE_RESTITUTION = 0.7;
export const GRENADE_BLAST_RADIUS = 400;
export const GRENADE_PUSH_RADIUS = 560;
export const GRENADE_CHAIN_DELAY_MS = 60;
export const GRENADE_SPIN_RAD_PER_SEC = 8;
export const GRENADE_DISPLAY_HEIGHT = 40;

export const OIL_PUDDLE_TTL_MS = 20_000;
export const OIL_PUDDLE_RING_COUNT = 8;
export const OIL_PUDDLE_RING_DIST = 390;
export const OIL_PUDDLE_CENTER_RADIUS = 420;
export const OIL_PUDDLE_RING_RADIUS = 210;
export const SCORCH_TTL_MS = 60_000;

export const RESPAWN_DELAY_MS = 2000;
export const HEALTH_REGEN_DELAY_MS = 7500;
export const HEALTH_REGEN_INTERVAL_MS = 500;
export const HEALTH_REGEN_AMOUNT = 2;
export const HEALTH_MAX = 100;

// Босс-робот с двумя автоматами (1 по умолчанию в обычной игре, 0 в программных тестах без опции).
export const BOSS_ID = 'boss';
export const BOSS_MAX_HP = 1200;
export const BOSS_RADIUS = 54;
export const BOSS_MASS = 350;

export const BOSS_SOURCE_SCALE = 0.18;
export const BOSS_ORIGIN_X = 107 / 365;
export const BOSS_ORIGIN_Y = 0.5;
export const BOSS_DISPLAY_WIDTH = 1825 * BOSS_SOURCE_SCALE;
export const BOSS_DISPLAY_HEIGHT = 1320 * BOSS_SOURCE_SCALE;
export const BOSS_MUZZLE_LOCAL_X = 1275 * BOSS_SOURCE_SCALE;
export const BOSS_MUZZLE_LOCAL_Y = 458 * BOSS_SOURCE_SCALE;

export const BOSS_MOVE_SPEED = 200;
export const BOSS_STRAFE_SPEED = 155;
export const BOSS_TURN_RAD_PER_SEC = 3.6;
export const BOSS_KNOCKBACK_FACTOR = 0.35;

export const BOSS_BULLET_DAMAGE = 26;
export const BOSS_BULLET_SPEED = 2400;
export const BOSS_FIRE_INTERVAL_MS = 100;
export const BOSS_SPREAD_RAD = 0.018;
export const BOSS_FIRE_RANGE = 1250;
export const BOSS_BULLET_RANGE = 1600;
export const BOSS_FIRE_ANGLE_TOLERANCE = 0.12;
export const BOSS_MAX_LEAD_SEC = 0.55;
export const BOSS_BURST_SHOTS = 8;
export const BOSS_BURST_PAUSE_MS = 350;
export const BOSS_REACTION_MS = 220;

export const BOSS_AGGRO_RANGE = 2600;
export const BOSS_MIN_DISTANCE = 580;
export const BOSS_PREFERRED_DISTANCE = 800;
export const BOSS_MAX_DISTANCE = 980;
export const BOSS_FLUSH_DISTANCE = 340;
export const BOSS_FLUSH_AFTER_MS = 1200;
export const BOSS_RETARGET_COOLDOWN_MS = 900;
export const BOSS_RETARGET_CONE_COS = Math.SQRT1_2;
export const BOSS_STRAFE_SWITCH_MS = 1700;
export const BOSS_THINK_INTERVAL_MS = 100;
export const BOSS_STUCK_CHECK_MS = 600;
export const BOSS_STUCK_MIN_PROGRESS = 24;

export const BOSS_NAV_CELL = 128;
export const BOSS_NAV_CLEARANCE = 6;
export const BOSS_REPATH_MS = 500;
export const BOSS_WAYPOINT_RADIUS = 48;
export const BOSS_FINAL_WAYPOINT_RADIUS = 0.5;
export const BOSS_STEER_SAMPLE_STEP = 16;
export const BOSS_REPOSITION_COMMIT_MS = 650;
export const BOSS_ESCAPE_COMMIT_MS = 400;
export const BOSS_PATH_GOAL_SHIFT = 192;
export const BOSS_PATH_MAX_EXPANSIONS = 2304;
export const BOSS_STEER_LOOKAHEAD = 96;

export const BOSS_RESPAWN_MS = 12_000;
export const BOSS_RESPAWN_MIN_DIST = 2400;
export const BOSS_SPAWN_CLEARANCE = 12;

export const BOSS_CRACK_HP_RATIO = 0.6;
export const BOSS_SPARK_HP_RATIO = 0.4;
export const BOSS_CRITICAL_HP_RATIO = 0.2;
export const BOSS_SPARK_INTERVAL_MS = 200;
export const BOSS_SPARK_DURATION_MS = 70;
export const BOSS_SMOKE_CYCLE_MS = 1600;
export const BOSS_HP_BAR_WIDTH = 152;
export const BOSS_HP_BAR_HEIGHT = 10;
export const BOSS_HP_BAR_GAP = 18;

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
// Потолок клампа viewRadius: углы worldView в углу карты на 4K (3840×2160 при зуме 0.5, ~8596.7 px) + запас 256 → 8896.
export const MAX_VIEW_RADIUS = 8896;
export const DEFAULT_VIEW_RADIUS = 2715;
export const VIEW_RADIUS_MARGIN_PX = 256;
export const VIEW_RADIUS_STEP_PX = 64;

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

export function explosionDamageAt(distance: number, radius: number = BLAST_DAMAGE_RADIUS): number {
    if (distance >= radius) return 0;
    return Math.round(BLAST_MAX_DAMAGE * (1 - (distance / radius) ** 2));
}

export function grenadeThrowSpeedPxPerSec(power: number): number {
    const p = Math.min(1, Math.max(0, Number.isFinite(power) ? power : 0));
    return GRENADE_MIN_SPEED_PX_PER_SEC + (GRENADE_MAX_SPEED_PX_PER_SEC - GRENADE_MIN_SPEED_PX_PER_SEC) * p;
}

// Свободный путь до остановки при равномерном торможении за GRENADE_STOP_MS (для серверной модели и индикатора).
export function grenadeFreeTravelPx(speedPxPerSec: number): number {
    return 0.5 * speedPxPerSec * (GRENADE_STOP_MS / 1000);
}

// Станция модификации оружия weaponBench: физический размер, количество на карте и параметры цикла улучшения.
export const WEAPON_BENCH_WIDTH = 192;
export const WEAPON_BENCH_HEIGHT = 120;
export const WEAPON_BENCH_COUNT = 1;
export const WEAPON_BENCH_UPGRADE_MS = 7000;
export const WEAPON_BENCH_INTERACT_RANGE = 200;
