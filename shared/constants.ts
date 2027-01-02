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
// The muzzle ignore zone is strictly larger than the BULLET_RADIUS sweep, so a t=0 boundary does not kill a newly spawned bullet.
export const MUZZLE_IGNORE_RADIUS = BULLET_RADIUS + 1;
export const BULLET_TTL_SEC = 3;
// Rifle+ ricochets only on glancing hits: sin(angle to the wall plane) strictly < sin(30°) = 0.5.
export const RICOCHET_MAX_PLANE_SIN = 0.5;
// Math.sin(Math.PI/6) error (~5.6e-17): tolerance shifts the threshold by ~2e-9° so exactly 30° does not ricochet.
export const RICOCHET_SIN_EPSILON = 1e-9;
// Offset the new start point outward along the wall normal after a ricochet (prevents self-intersection).
export const RICOCHET_EPSILON_PX = 1;
// Muzzle relative to the server player center (= head center in the live hero frame): weapon frame muzzle at (211, 112), origin (95, 76).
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
// Short server-side guard window against NPC bodies pushing a player through thinWall after knockback/clamping (not serialized).
export const THIN_WALL_KNOCKBACK_GUARD_MS = 500;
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

// Robot boss with two automatic guns (1 by default in normal play, 0 in programmatic tests without the option).
export const BOSS_ID = 'boss';
export const BOSS_MAX_HP = 1200;
export const BOSS_RADIUS = 54;
export const BOSS_MASS = 350;

export const BOSS_SOURCE_SCALE = 0.18;
export const BOSS_MUZZLE_LOCAL_X = 1275 * BOSS_SOURCE_SCALE;
export const BOSS_MUZZLE_LOCAL_Y = 458 * BOSS_SOURCE_SCALE;

export const BOSS_MOVE_SPEED = 200;
export const BOSS_STRAFE_SPEED = 155;
// The body turns slowly with course inertia and a dead zone, independent of the player's instantaneous dash.
export const BOSS_TURN_RAD_PER_SEC = 1.5;
export const BOSS_KNOCKBACK_FACTOR = 0.35;

export const BOSS_SHOULDER_LOCAL_X = -13.95;
export const BOSS_ARM_MUZZLE_DIST = BOSS_MUZZLE_LOCAL_X - BOSS_SHOULDER_LOCAL_X;
export const BOSS_BODY_AIM_TAU_SEC = 1.1;
export const BOSS_BODY_TURN_ENTER_RAD = 0.5;
export const BOSS_BODY_TURN_EXIT_RAD = 0.15;
export const BOSS_BODY_COURSE_MIN_SPEED = 20;
export const BOSS_ARM_YAW_MAX_RAD = 0.8;
export const BOSS_ARM_SPRING_K = 144;
export const BOSS_ARM_SPRING_C = 5.4;
export const BOSS_ARM_MAX_OMEGA = 5;
export const BOSS_ARM_MAX_FIRE_OMEGA = 3;
export const BOSS_ARM_SWEEP_IDLE_AMP = 0.05;
export const BOSS_ARM_SWEEP_MAX_AMP = 0.22;
export const BOSS_ARM_SWEEP_RATE = 3.2;
export const BOSS_ARM_SWEEP_AMP_TAU_SEC = 0.15;
export const BOSS_ARM_SWEEP_ERR_GAIN = 0.35;
export const BOSS_ARM_SWEEP_PHASE_OFFSET = 0.7;
// Continuous LOS blockage of the next barrel while canSee: first force movement to another firing spot;
// if still blocked, allow a fallback shot from the ready other barrel using the same firing timers.
export const BOSS_BARREL_BLOCK_REPOSITION_MS = 800;
export const BOSS_BARREL_BLOCK_FALLBACK_MS = 1500;
export const BOSS_BARREL_DEBT_DECAY_RATIO = 0.5;
export const BOSS_BARREL_ESCAPE_GOAL_COMMIT_MS = 2500;
export const BOSS_BARREL_REPOSITION_RADII_PX = [192, 288, 384, 512, 640] as const;
export const BOSS_BARREL_REPOSITION_DIRECTIONS = 16;
export const BOSS_BARREL_ESCAPE_INDIRECT_SCORE_MULT = 2.5;
export const BOSS_BARREL_REPOSITION_STILL_SPEED = 1;
export const BOSS_BARREL_ESCAPE_RETRY_MS = 500;

export const BOSS_BULLET_DAMAGE = 26;
export const BOSS_BULLET_SPEED = 2400;
export const BOSS_FIRE_INTERVAL_MS = 100;
export const BOSS_SPREAD_RAD = 0.045;
export const BOSS_FIRE_RANGE = 1250;
export const BOSS_BULLET_RANGE = 1600;
// Tolerance between the actual barrel angle and the aim line (not the body angle).
export const BOSS_FIRE_ANGLE_TOLERANCE = 0.08;
export const BOSS_MAX_LEAD_SEC = 0.28;
export const BOSS_BURST_SHOTS = 8;
export const BOSS_BURST_PAUSE_MS = 350;
export const BOSS_REACTION_MS = 220;

export const BOSS_AGGRO_RANGE = 2600;
// The boss notices and attacks zombies only nearby (within BOSS_FIRE_RANGE = 1250); it does not pursue distant zombies.
export const BOSS_ZOMBIE_AGGRO_RANGE = 1200;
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

// Zombie boss (second boss in the cycle: robot -> horde -> zombie boss -> robot after BOSS_RESPAWN_MS).
// Stages use HP fraction of the current scaled maximum; thresholds match the client's normalized r.hp.
export const ZOMBIE_BOSS_MAX_HP = 2400;
export const ZOMBIE_BOSS_STAGE2_RATIO = 0.75;
export const ZOMBIE_BOSS_STAGE3_RATIO = 0.5;
export const ZOMBIE_BOSS_STAGE4_RATIO = 0.25;
export const ZOMBIE_BOSS_WALK_SPEED = 350; // stage 1: between hero walk (300) and run (540), so the hero can run away
export const ZOMBIE_BOSS_CHASE_SPEED = 460; // stage 2–4 chase between bursts
export const ZOMBIE_BOSS_RUN_SPEED = 820; // stage 2–3 running burst (faster than hero run at 540)
export const ZB_DEATH_BURN_MS = 1600; // ms the zombie boss corpse burns (isDead: true) before the blood explosion; robot respawns BOSS_RESPAWN_MS after it

export const ZB_NAV_CLEARANCE = 6;
export const ZB_TURN_RAD_PER_SEC = 6.5;
export const ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX = 152; // walk/chase stridePeriodPx = 4 * strideHalf(38); half-cycle = 76 ground px per step
export const ZOMBIE_BOSS_RUN_STRIDE_PERIOD_PX = 176; // burst/bullCharge stridePeriodPx = 4 * strideHalf(44); half-cycle = 88 ground px per step
export const ZOMBIE_BOSS_REST_PHASE_U = 0.25; // initial gait phase (client restPhaseU)
export const ZOMBIE_BOSS_WALK_SURGE_AMP = 0.2; // walk 350*[0.8..1.2] = 280..420, chase 460*[0.8..1.2] = 368..552 px/s
export const ZOMBIE_BOSS_RUN_SURGE_AMP = 0.2; // burst 820*[0.8..1.2] = 656..984 px/s
export const ZOMBIE_BOSS_BULL_SURGE_AMP = 0.14; // bullCharge 1500*[0.86..1.14] = 1290..1710 px/s
export const ZB_STEER_LOOKAHEAD_CHASE_MULT = 2.2; // avoidance lookahead = BOSS_RADIUS * mult
export const ZB_STEER_LOOKAHEAD_BURST_MULT = 3;
export const ZB_STEER_LOOKAHEAD_SHORT_MULT = 1.5;
export const ZB_CHASE_STOP_DIST = 122;

// Melee claw attack (windup with zombieAttack event, wide cleave during the step window: at most 1 hit per player per swing).
export const ZB_MELEE_RANGE = 215;
export const ZB_MELEE_HIT_RANGE = 285;
export const ZB_MELEE_WINDUP_MS = 240;
export const ZB_MELEE_DAMAGE = 22;
export const ZB_MELEE_KNOCKBACK_SPEED = 2000;
export const ZB_MELEE_INTERVAL_MS = 680;
export const ZB_MELEE_STEP_SPEED = 1250; // px/s forward during the melee strike step from the strike tick
export const ZB_MELEE_STEP_MS = 170; // ms body step after the melee strike (~212 px, stops at cover)
export const ZB_MELEE_WINDUP_SPEED = 360; // px/s forward toward the target during melee windup
export const ZB_MELEE_TURN_RAD_PER_SEC = 10; // rad/s body turn toward target during windup and melee step window
export const ZB_MELEE_SWING_MS = 170; // ms active melee hit window from strike (even when the step is blocked by a wall)
export const ZB_MELEE_ARC_COS = Math.cos((85 * Math.PI) / 180); // cos(85°): melee cone ±85° around boss.body.angle
export const ZB_MELEE_BODY_PAD = 35; // additional close body radius (54+30+35 = 119 px), hits in every direction near the body

// Stage 2–3 running bursts and lunge/dodge lockout after running (from the end of the burst).
export const ZB_BURST_MIN_DIST = 300;
export const ZB_BURST_MS = 700;
export const ZB_BURST_COOLDOWN_MS = 1100;
export const ZB_POST_RUN_NO_DASH_MS = 950;

// Scatter box objects starting at stage 2 (speeds in px/s, divided by TICK_HZ for Matter.Body.setVelocity).
export const ZB_BOX_SCATTER_RADIUS = 190;
export const ZB_BOX_SCATTER_SPEED = 1350;
export const ZB_BOX_SCATTER_RADIAL_WEIGHT = 0.65; // weight of the radial "away from boss" vector in box scatter direction
export const ZB_BOX_SCATTER_MOVE_WEIGHT = 0.75; // weight of boss velocity in box scatter direction
export const ZB_BOX_SCATTER_SPIN = 0.22; // rad/tick
export const ZB_BOX_DEEP_PUSH_MULT = 1.35;
export const ZB_BULL_BOX_SCATTER_MULT = 1.5;
export const ZB_BARREL_PUSH_RADIUS = 132; // radius from zombie boss center for pushing barrels (54+64+14 margin before contact)
export const ZB_BARREL_PUSH_SPEED = 1000; // px/s radial barrel push away from zombie boss body/feet

// Stage 3 forward lunge with a hit.
export const ZB_LUNGE_MIN_DIST = 130;
export const ZB_LUNGE_MAX_DIST = 460;
export const ZB_LUNGE_WINDUP_MS = 220;
export const ZB_LUNGE_MS = 230;
export const ZB_LUNGE_SPEED = 1750;
export const ZB_LUNGE_HIT_RANGE = 175;
export const ZB_LUNGE_DAMAGE = 30;
export const ZB_LUNGE_KNOCKBACK_SPEED = 2400;
export const ZB_LUNGE_COOLDOWN_MS = 1500;
export const ZB_POST_LUNGE_RECOVER_MS = 350;
export const ZB_LUNGE_FRONT_DOT = 0.2;
export const ZB_LUNGE_BODY_PAD = 25;

// Stage 3–4 lateral dodge from a large single hit or nearby grenade (not during or immediately after running).
export const ZB_BIG_HIT_DAMAGE = 45;
export const ZB_STIMULUS_TTL_MS = 350;
export const ZB_GRENADE_DODGE_DIST = 330;
export const ZB_GRENADE_DODGE_MIN_AGE_MS = 80;
export const ZB_GRENADE_DODGE_JITTER_RAD = 0.3;
export const ZB_DODGE_COOLDOWN_MS = 1400;
export const ZB_DODGE_MS = 180;
export const ZB_DODGE_SPEED = 2100;
export const ZB_DODGE_DIST = 360;
export const ZB_DODGE_CLEAR_PAD = 4;

// Stage 4 "bull": windup with direction locked at the end, straight charge without steering, wall stop and fire trail.
export const ZB_BULL_MIN_DIST = 220;
export const ZB_BULL_MAX_DIST = 1500;
export const ZB_BULL_WINDUP_MS = 850;
export const ZB_BULL_LOCK_MS = 350;
export const ZB_BULL_TURN_RATE = 4.5; // rad/s
export const ZB_BULL_CHARGE_MS = 1250;
export const ZB_BULL_SPEED = 1500;
export const ZB_BULL_HIT_RANGE = 130;
export const ZB_BULL_HIT_DAMAGE = 38;
export const ZB_BULL_KNOCKBACK_SPEED = 2600;
export const ZB_BULL_RECOVER_MS = 500;
export const ZB_BULL_COOLDOWN_MS = 2200; // from the end of the bull charge
export const ZB_BULL_STAGGER_MS = 750;
export const ZB_BULL_WALL_STOP_RATIO = 0.35;
export const ZB_BULL_WALL_STOP_TICKS = 2;
export const ZB_BULL_SMASH_FRONT_DOT = 0.5; // cos(60°): bull smashes thinWall only in the front sector ±60° around bullDir

// Zombie boss fire patches (no collision; damage heroes and ignite barrels after a delay).
export const ZOMBIE_BOSS_FIRE_RADIUS = 115;
export const ZOMBIE_BOSS_FIRE_TTL_MS = 9000;
export const ZOMBIE_BOSS_FIRE_DAMAGE = 7;
export const FIRE_DAMAGE_INTERVAL_MS = 400;
export const FIRE_PLAYER_RADIUS_FACTOR = 0.4;
export const BARREL_FIRE_RADIUS_FACTOR = 0.5;
export const ZB_FIRE_SPAWN_STEP_PX = 95;
export const ZB_FIRE_MERGE_DIST_PX = 105;
export const ZB_MAX_FIRE_PATCHES = 64;
export const BARREL_FIRE_BURN_MS = 2400;
export const BARREL_FIRE_BURN_JITTER_MS = 600; // barrel threshold 2400..2999 ms from a stable id hash

// Zombie pursuers (groups of 3 at separated points away from players; enabled by default in server/main.ts and Vite gameWs).
export const ZOMBIE_ID_PREFIX = 'zombie-';
export const ZOMBIE_GROUP_SIZE = 3;
export const ZOMBIE_MAX_GROUP_SIZE = 32;
export const ZOMBIE_MAX_HP = 100;
export const ZOMBIE_RADIUS = 28;
export const ZOMBIE_MASS = 90;
export const ZOMBIE_MOVE_SPEED = 315;
export const ZOMBIE_TURN_RAD_PER_SEC = 5.5;
export const ZOMBIE_KNOCKBACK_FACTOR = 0.8;
export const ZOMBIE_DAMAGE = 14;
export const ZOMBIE_ATTACK_RANGE = 86;
export const ZOMBIE_ATTACK_INTERVAL_MS = 850;
export const ZOMBIE_WINDUP_MS = 240;
export const ZOMBIE_BITE_STRIKE_MS = 130;
export const ZOMBIE_BITE_RECOVER_MS = 230;
export const ZOMBIE_BITE_ANIM_MS = ZOMBIE_WINDUP_MS + ZOMBIE_BITE_STRIKE_MS + ZOMBIE_BITE_RECOVER_MS;
export const ZOMBIE_WAVE_DELAY_MS = 8000;
export const ZOMBIE_VIEW_INPUT_WAIT_MAX_MS = 1500; // maximum wait for first finite client input.viewRadius before spawning a normal group (step nowMs, not wall clock)
export const ZOMBIE_RESPAWN_MIN_DIST = 2400;
export const ZOMBIE_RESPAWN_IDEAL_DIST = 2650;
export const ZOMBIE_SPAWN_CLEARANCE = 16;
export const ZOMBIE_SPAWN_MIN_SEPARATION = 1400;
export const ZOMBIE_SPAWN_VIEW_MARGIN = 96; // margin outside viewRadius: absorbs resolveCircle displacement and viewRadius quantization (64)
export const ZOMBIE_SPAWN_RANDOM_CANDIDATES = 256;
export const ZOMBIE_SPAWN_GRID_STEP = 384;
export const ZOMBIE_AI_STAGGER_MS = 173;
// Vision: short range + line of sight (less than MIN_VIEW_RADIUS = 1400, so players see zombies first).
export const ZOMBIE_VISION_RANGE = 1000;
// Hearing reacts only to actual human shots (not the boss) and remembers the shot position, not a wallhack.
export const ZOMBIE_GUNSHOT_HEARING_RANGE = 3600;
export const ZOMBIE_TARGET_MEMORY_MS = 5000;
export const ZOMBIE_MEMORY_ARRIVE_RADIUS = 72;
export const ZOMBIE_NAV_CLEARANCE = 4;
export const ZOMBIE_REPATH_MS = 700;
export const ZOMBIE_WAYPOINT_RADIUS = 42;
export const ZOMBIE_PATH_GOAL_SHIFT = 160;
export const ZOMBIE_STUCK_CHECK_MS = 900;
export const ZOMBIE_STUCK_MIN_PROGRESS = 26;
export const ZOMBIE_ESCAPE_COMMIT_MS = 380;
export const ZOMBIE_STEER_LOOKAHEAD = 80;
// A dead zombie record (corpse without a Matter body) stays in players for this many ms; the wave spawns earlier after ZOMBIE_WAVE_DELAY_MS.
export const ZOMBIE_CORPSE_SNAPSHOT_MS = 30_000;
// Two corpse poses share a crop (hence origin 0.5/0.5 and one ZOMBIE_CORPSE_SCALE without center/aspect jumps).
export const ZOMBIE_CORPSE_TEXTURE_KEYS = ['zombie-corpse-1', 'zombie-corpse-2'] as const;
export const ZOMBIE_CORPSE_WEBP_WIDTH = 576;
export const ZOMBIE_CORPSE_WEBP_HEIGHT = 330;
// 576*0.363 = 209.088 px frame width, 330*0.363 = 119.79 px frame height; uniform setScale(0.363) preserves the 1920:1100 aspect ratio.
export const ZOMBIE_CORPSE_SCALE = 0.363;
export const ZOMBIE_CORPSE_ANGLE_JITTER_RAD = 0.18;
// Horde phase after boss death: horde_battle.ogg lasts ~181.185 s, the horde spawns for the first 156 s (2.6 min),
// and the boss cannot respawn until the soundtrack ends (hordeEndMs = hordeStartMs + HORDE_DURATION_MS).
export const HORDE_SPAWN_DURATION_MS = 156_000;
export const HORDE_MUSIC_DURATION_MS = 181_200;
export const HORDE_DURATION_MS = HORDE_MUSIC_DURATION_MS;
export const HORDE_ROAR_DELAY_MS = 1000;
export const HORDE_AUDIO_RETRY_MS = 3_000; // per-key horde audio background retry cooldown after errors and repeated start() throttle
export const HORDE_SPAWN_INTERVAL_MS = 5000;
export const HORDE_SPAWN_BATCH_SIZE = 10;
export const HORDE_MAX_ALIVE = 40;
// Horde size multiplier by connected players: ≤1 → 0.9 (36/9), 2 → 1 (40/10), 3 → 1.2 (48/12), ≥4 → 1.4 (56/14).
export const HORDE_SOLO_SIZE_MULT = 0.9;
export const HORDE_SIZE_MULT_3P = 1.2;
export const HORDE_SIZE_MULT_4P = 1.4;
// Normal group size multiplier (with autoScaleZombies) and wave delay: 1 → ×1/8 s, 2 → ×2/7 s, 3 → ×3/6 s, ≥4 → ×4/5 s.
export const ZOMBIE_WAVE_SIZE_MULT_2P = 2;
export const ZOMBIE_WAVE_SIZE_MULT_3P = 3;
export const ZOMBIE_WAVE_SIZE_MULT_4P = 4;
export const ZOMBIE_WAVE_DELAY_2P_MS = 7_000;
export const ZOMBIE_WAVE_DELAY_3P_MS = 6_000;
export const ZOMBIE_WAVE_DELAY_4P_MS = 5_000;
// Enemy NPC HP (boss and zombies) by connected players: 1 → −20%, 2 → −10%, 3+ → base. Hero HP is unchanged.
export const ENEMY_HP_MULT_1P = 0.8;
export const ENEMY_HP_MULT_2P = 0.9;
export const HORDE_SPAWN_CLUSTER_RADIUS = 180;
export const HORDE_VIEW_RECT_MARGIN_PX = 320; // "outside clamped worldView" tier margin: covers camera predictor/server body divergence up to ~304 px (dash/knockback/network)
export const ZOMBIE_HORDE_SPEED_MIN_MULT = 1.2;
export const ZOMBIE_HORDE_SPEED_MAX_MULT = 2;
// Upgraded rifle bullet penetrates one hero/zombie (not the boss or cover).
export const UPGRADED_RIFLE_PIERCE_BODIES = 1;
// Aggro and death scream (zombie_scream.ogg 1.50 s): server zombieAggro reaches beyond viewRadius up to SCREAM_MAX_HEAR_DIST.
export const ZOMBIE_SCREAM_MAX_HEAR_DIST = 4000;
export const ZOMBIE_AGGRO_EVENT_COOLDOWN_MS = 12_000;
// At minimum rate 0.95 the scream lasts 1.50 / 0.95 ≈ 1.58 s < 1.65 s, so repeated aggro screams do not overlap.
export const ZOMBIE_AGGRO_SCREAM_INTERVAL_MS = 1650;
export const ZOMBIE_SCREAM_VOLUME = 0.95;
export const ZOMBIE_SCREAM_FAR_RATIO = 0.32;
// Bite windup and strike sounds (ZombieView) are audible nearby, without computeShotVolume's hard 2200 px limit.
export const ZOMBIE_MELEE_SOUND_MAX_DIST = 2800;
export const ZOMBIE_MELEE_SOUND_FAR_RATIO = 0.2;

export const BARREL_RESPAWN_MS = 50_000;
// Minimum distance from a live hero's center to a respawning barrel's center (outside its explosion damage/knockback, not touching).
export const BARREL_RESPAWN_MIN_PLAYER_DIST = 800;
// Margin outside the screen rectangle (beyond object extent) for "nobody sees": covers the client predictor camera's
// predictor.visual() displacement from the server body during running/dashing and network latency (otherwise a point outside the server rect could be visible).
export const SPAWN_UNSEEN_MARGIN_PX = 512;

// Diagnostics menu: rolling server frame duration percentile window (5 min) and recalculation/line refresh period (1 s).
export const SERVER_TICK_STATS_WINDOW_MS = 300_000;
export const SERVER_TICK_STATS_REFRESH_MS = 1_000;
// Age of the last ping measurement/statistics snapshot after which the menu shows a dash (prevents stale numbers on a stalled connection).
export const MENU_DIAGNOSTICS_STALE_MS = 3_000;
export const THIN_WALL_RESPAWN_MS = 45_000;
export const OIL_TANK_RESPAWN_MS = 60_000;
export const SWITCH_DELAY_MS = 250;

export const MAX_PLAYERS = 100;
// players limit per frame: 99 other humans + boss + MAX_ZOMBIE_RECORDS zombies/corpses, +2 spare; shared by validator and RecipientDelta budget.
export const MAX_ZOMBIE_RECORDS = Math.max(ZOMBIE_MAX_GROUP_SIZE, Math.round(HORDE_MAX_ALIVE * HORDE_SIZE_MULT_4P));
export const MAX_PLAYERS_PER_SNAPSHOT = MAX_PLAYERS + MAX_ZOMBIE_RECORDS + 2;
export const MAX_IDLE_SESSIONS = 300;
export const SESSION_GRACE_MS = 15_000;
export const HELLO_TIMEOUT_MS = 5000;
export const REPLACED_TERMINATE_MS = 2000;

export const INPUT_BUCKET_RATE = 60;
export const INPUT_BUCKET_BURST = 120;

export const MIN_VIEW_RADIUS = 1400;
// viewRadius clamp ceiling: worldView corners at a map corner on 4K (3840×2160 at zoom 0.5, ~8596.7 px) + 256 margin → 8896.
export const MAX_VIEW_RADIUS = 8896;
// Local co-op join via coopGroup: token ≥20 characters, at most 4 sessions per group and a 10 s nearby-spawn window from the first.
export const COOP_GROUP_MIN_LENGTH = 20;
export const COOP_GROUP_MAX_MEMBERS = 4;
export const COOP_GROUP_JOIN_WINDOW_MS = 10_000;
// Client co-op: if slot 0 snapshots are older than this threshold, switch the world source to a teammate's fresh socket.
export const COOP_WORLD_SOURCE_STALE_MS = 1_000;
// Safe respawn near a live co-op teammate: rings up to 1000 px (not another part of the map), away from zombie crowds and lines of fire.
export const COOP_RESPAWN_MIN_ZOMBIE_DIST = 650;
export const COOP_RESPAWN_FALLBACK_ZOMBIE_DIST = 380;
export const COOP_RESPAWN_ZOMBIE_CROWD_RADIUS = 1200;
export const COOP_RESPAWN_MAX_NEARBY_ZOMBIES = 3;
export const COOP_RESPAWN_SHOOTER_RANGE = 2000;
export const COOP_RESPAWN_SHOOTER_CONE_COS = Math.cos(0.35); // shooter aim cone ±0.35 rad (~20°) around input.aimAngle
export const DEFAULT_VIEW_RADIUS = 2715;
export const RENDER_MAX_DPR = 2; // renderer buffer density ceiling (DPR > 2 does not inflate the buffer ninefold)
export const CAMERA_BASE_ZOOM = 0.5; // hero camera base world zoom; effective zoom = CAMERA_BASE_ZOOM * effDpr
export const VIEW_RADIUS_MARGIN_PX = 256;
export const VIEW_RADIUS_STEP_PX = 64;

// Cosmetic bullet impact events: per-tick limit and reserved slots for important events (do not displace playerShot/playerDamaged).
export const IMPACT_EVENTS_MAX_PER_TICK = 12;
export const IMPACT_EVENT_IMPORTANT_RESERVE = 64;
// Client impact hearing range is capped at DEFAULT_VIEW_RADIUS (RecipientDelta filters events outside viewRadius).
export const IMPACT_SOUND_MAX_DIST = DEFAULT_VIEW_RADIUS;
export const IMPACT_SOUND_FAR_RATIO = 0.18;
export const ADAPTIVE_VOLUME_KNEE_RATIO = 0.85;
export const IMPACT_FLESH_INTERVAL_MS = 60;
// Independent throttle for the flesh sound of a boss hitting a player: prevents immediate duplicates only, unaffected by bullets.
export const IMPACT_BOSS_STRIKE_INTERVAL_MS = 100;
export const IMPACT_METAL_INTERVAL_MS = 90;
export const IMPACT_WOOD_INTERVAL_MS = 70;
export const IMPACT_FLESH_VOLUME = 0.85;
export const IMPACT_METAL_VOLUME = 0.8;
export const IMPACT_WOOD_VOLUME = 0.85;
export const IMPACT_CONCRETE_INTERVAL_MS = 80;
export const IMPACT_CONCRETE_VOLUME = 0.85;
export const HORDE_MUSIC_VOLUME = 0.45;
export const HORDE_MUSIC_VOLUME_BOOST = 1.1; // +10% track volume during the zombie wave (horde)
export const HORDE_ROAR_VOLUME = 0.9;

export const MAX_PAYLOAD_BYTES = 16_384;
export const MAX_WS_MESSAGE_BYTES = MAX_PAYLOAD_BYTES;
export const MAX_BUFFERED_BYTES = 65_536;
export const MAX_PENDING_EVENTS = 1000;
export const MAX_EVENTS_PER_SNAPSHOT = 256;
export const HEARTBEAT_INTERVAL_MS = 30_000;

export const INTERP_DELAY_MS = 100;
export const INTERPOLATION_HISTORY_MS = 1000;
export const MAX_INTERP_SAMPLES = 40;
export const MAX_EXTRAPOLATION_MS = 50;
export const SNAPSHOT_EXTRAPOLATION_MAX_MS = 100;
// Outside an active dash, network reconciliation hard-snaps only on catastrophic divergence (smaller errors decay through renderOffset).
export const RECONCILE_DASH_HARD_SNAP_PX = 1000;
// Error threshold for the collider-loop watchdog: 60 px is less than the crossing distance of even the thinnest cover, thinWall (92 px).
export const RECONCILE_STUCK_ERR_PX = 2 * PLAYER_RADIUS;
export const MAX_TURN_RAD_PER_SEC = 18;
export const MAX_OBJECTS_PER_SNAPSHOT = 2000;

export function isZombieId(id: string): boolean {
    return id.startsWith(ZOMBIE_ID_PREFIX);
}

export function enemyHpMultiplierForPlayers(connectedPlayers: number): number {
    if (connectedPlayers <= 1) return ENEMY_HP_MULT_1P;
    if (connectedPlayers === 2) return ENEMY_HP_MULT_2P;
    return 1;
}

export function hordeSizeMultiplierForPlayers(connectedPlayers: number): number {
    if (connectedPlayers <= 1) return HORDE_SOLO_SIZE_MULT;
    if (connectedPlayers === 2) return 1;
    if (connectedPlayers === 3) return HORDE_SIZE_MULT_3P;
    return HORDE_SIZE_MULT_4P;
}

export function normalWaveSizeMultiplierForPlayers(connectedPlayers: number): number {
    if (connectedPlayers <= 1) return 1;
    if (connectedPlayers === 2) return ZOMBIE_WAVE_SIZE_MULT_2P;
    if (connectedPlayers === 3) return ZOMBIE_WAVE_SIZE_MULT_3P;
    return ZOMBIE_WAVE_SIZE_MULT_4P;
}

export function normalWaveSizeForPlayers(connectedPlayers: number, baseZombieCount: number): number {
    if (!Number.isFinite(baseZombieCount) || baseZombieCount <= 0) return 0;
    return Math.max(
        1,
        Math.min(
            ZOMBIE_MAX_GROUP_SIZE,
            Math.round(baseZombieCount * normalWaveSizeMultiplierForPlayers(connectedPlayers))
        )
    );
}

export function normalWaveDelayMsForPlayers(connectedPlayers: number): number {
    if (connectedPlayers <= 1) return ZOMBIE_WAVE_DELAY_MS;
    if (connectedPlayers === 2) return ZOMBIE_WAVE_DELAY_2P_MS;
    if (connectedPlayers === 3) return ZOMBIE_WAVE_DELAY_3P_MS;
    return ZOMBIE_WAVE_DELAY_4P_MS;
}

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

// Free travel distance to rest under uniform deceleration over GRENADE_STOP_MS (for server model and indicator).
export function grenadeFreeTravelPx(speedPxPerSec: number): number {
    return 0.5 * speedPxPerSec * (GRENADE_STOP_MS / 1000);
}

// weaponBench modification station: physical size, map count and upgrade cycle parameters.
export const WEAPON_BENCH_WIDTH = 192;
export const WEAPON_BENCH_HEIGHT = 120;
export const WEAPON_BENCH_COUNT = 1;
export const WEAPON_BENCH_UPGRADE_MS = 7000;
export const WEAPON_BENCH_INTERACT_RANGE = 200;

// grenadeBox grenade supply crate: collider size matches the 560×380 sprite (28:19 aspect ratio).
export const GRENADE_BOX_WIDTH = 112;
export const GRENADE_BOX_HEIGHT = 76;
export const GRENADE_BOX_COUNT = 1;
export const GRENADE_BOX_COOLDOWN_MS = 20_000;
export const GRENADE_BOX_INTERACT_RANGE = 200;

// Session cheats (server only, not serialized in self/PlayerState): flags are per-player and applied in World.
export const CHEAT_IDS = ['infiniteAmmo', 'oneShot', 'infiniteStamina', 'invincible'] as const;
export type CheatId = (typeof CHEAT_IDS)[number];
export type CheatFlags = Record<CheatId, boolean>;
// With the cheat: base pellet 5*300 = 1500, pellet+ 6*300 = 1800; SMG 10*300 = 3000, rifle 55*300 = 16500 — an SMG/rifle bullet or one pellet+ kills any boss (robot 1200, zombie boss up to 1600) in one hit; the base shotgun needs a pellet volley.
export const CHEAT_ONE_SHOT_DAMAGE_MULT = 300;
// Minimum infiniteAmmo firing interval for weapons with fireIntervalMs <= 0: without reload the base shotgun would otherwise fire every 60 Hz tick and flood snapshots with thousands of bullets; other weapons' positive fireIntervalMs values are unchanged.
export const CHEAT_INFINITE_AMMO_MIN_FIRE_INTERVAL_MS = 250;

export function createDefaultCheatFlags(): CheatFlags {
    return { infiniteAmmo: false, oneShot: false, infiniteStamina: false, invincible: false };
}

export function isCheatId(value: unknown): value is CheatId {
    return typeof value === 'string' && (CHEAT_IDS as readonly string[]).includes(value);
}
