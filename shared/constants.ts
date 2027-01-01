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
// Короткое серверное окно защиты от продавливания корпусом NPC через thinWall сразу после отброса/клампа (не сериализуется).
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
// Корпус поворачивается медленно и с инерцией курса/мёртвой зоной, не привязан к мгновенному рывку игрока.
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
// Непрерывная LOS-блокировка очередного ствола при canSee: сначала принудительный выход к другой огневой точке,
// при ещё не решённой блокировке — страховочный выстрел готовым другим стволом на тех же таймерах огня.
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
// Допуск угла фактического ствола к линии прицела (не угла корпуса).
export const BOSS_FIRE_ANGLE_TOLERANCE = 0.08;
export const BOSS_MAX_LEAD_SEC = 0.28;
export const BOSS_BURST_SHOTS = 8;
export const BOSS_BURST_PAUSE_MS = 350;
export const BOSS_REACTION_MS = 220;

export const BOSS_AGGRO_RANGE = 2600;
// Зомби босс замечает и атакует только близко к себе (в пределах BOSS_FIRE_RANGE = 1250), за далёкими зомби не идёт.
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
export const BOSS_SMOKE_CYCLE_MS = 1600;

// Зомби-босс (второй босс цикла: робот -> орда -> зомби-босс -> робот через BOSS_RESPAWN_MS).
// Стадии по доле HP от текущего масштабированного максимума; границы совпадают с клиентским нормализованным r.hp.
export const ZOMBIE_BOSS_MAX_HP = 2400;
export const ZOMBIE_BOSS_STAGE2_RATIO = 0.75;
export const ZOMBIE_BOSS_STAGE3_RATIO = 0.5;
export const ZOMBIE_BOSS_STAGE4_RATIO = 0.25;
export const ZOMBIE_BOSS_WALK_SPEED = 350; // стадия 1: между шагом героя (300) и бегом (540) — герой убегает бегом
export const ZOMBIE_BOSS_CHASE_SPEED = 460; // погоня стадий 2–4 между рывками
export const ZOMBIE_BOSS_RUN_SPEED = 820; // беговой рывок стадий 2–3 (быстрее бега героя 540)
export const ZB_DEATH_BURN_MS = 1600; // мс горения тела зомби-босса (isDead: true) до кровавого взрыва; робот возрождается через BOSS_RESPAWN_MS после этого взрыва

export const ZB_NAV_CLEARANCE = 6;
export const ZB_TURN_RAD_PER_SEC = 6.5;
export const ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX = 152; // walk/chase stridePeriodPx = 4 * strideHalf(38); полуцикл = 76 px земли на шаг
export const ZOMBIE_BOSS_RUN_STRIDE_PERIOD_PX = 176; // burst/bullCharge stridePeriodPx = 4 * strideHalf(44); полуцикл = 88 px земли на шаг
export const ZOMBIE_BOSS_REST_PHASE_U = 0.25; // начальная фаза походки (restPhaseU клиента)
export const ZOMBIE_BOSS_WALK_SURGE_AMP = 0.2; // walk 350*[0.8..1.2] = 280..420, chase 460*[0.8..1.2] = 368..552 px/s
export const ZOMBIE_BOSS_RUN_SURGE_AMP = 0.2; // burst 820*[0.8..1.2] = 656..984 px/s
export const ZOMBIE_BOSS_BULL_SURGE_AMP = 0.14; // bullCharge 1500*[0.86..1.14] = 1290..1710 px/s
export const ZB_STEER_LOOKAHEAD_CHASE_MULT = 2.2; // lookahead обхода = BOSS_RADIUS * mult
export const ZB_STEER_LOOKAHEAD_BURST_MULT = 3;
export const ZB_STEER_LOOKAHEAD_SHORT_MULT = 1.5;
export const ZB_CHASE_STOP_DIST = 122;

// Ближняя атака когтями (замах с событием zombieAttack, широкий cleave в окне шага: максимум 1 удар на игрока за замах).
export const ZB_MELEE_RANGE = 215;
export const ZB_MELEE_HIT_RANGE = 285;
export const ZB_MELEE_WINDUP_MS = 240;
export const ZB_MELEE_DAMAGE = 22;
export const ZB_MELEE_KNOCKBACK_SPEED = 2000;
export const ZB_MELEE_INTERVAL_MS = 680;
export const ZB_MELEE_STEP_SPEED = 1250; // px/s вперёд на шаге удара melee с тика щелчка
export const ZB_MELEE_STEP_MS = 170; // мс шага корпуса после щелчка melee (~212 px, останавливается об укрытия)
export const ZB_MELEE_WINDUP_SPEED = 360; // px/s подшагивание вперёд к цели во время замаха melee
export const ZB_MELEE_TURN_RAD_PER_SEC = 10; // рад/с доворот корпуса к цели во время замаха и окна шага melee
export const ZB_MELEE_SWING_MS = 170; // мс активного окна поражения melee от щелчка (работает даже при упоре шага в стену)
export const ZB_MELEE_ARC_COS = Math.cos((85 * Math.PI) / 180); // cos(85°): конус melee ±85° вокруг boss.body.angle
export const ZB_MELEE_BODY_PAD = 35; // доп. ближний радиус у корпуса (54+30+35 = 119 px), бьёт во все стороны у тела

// Беговые рывки стадий 2–3 и запрет выпада/уворота после бега (от конца рывка).
export const ZB_BURST_MIN_DIST = 300;
export const ZB_BURST_MS = 700;
export const ZB_BURST_COOLDOWN_MS = 1100;
export const ZB_POST_RUN_NO_DASH_MS = 950;

// Разбрасывание ящиков box начиная со стадии 2 (скорости в px/s, делятся на TICK_HZ для Matter.Body.setVelocity).
export const ZB_BOX_SCATTER_RADIUS = 190;
export const ZB_BOX_SCATTER_SPEED = 1350;
export const ZB_BOX_SCATTER_RADIAL_WEIGHT = 0.65; // доля радиального «от босса» вектора в направлении разброса ящика
export const ZB_BOX_SCATTER_MOVE_WEIGHT = 0.75; // доля вектора скорости босса в направлении разброса ящика
export const ZB_BOX_SCATTER_SPIN = 0.22; // рад/тик
export const ZB_BOX_DEEP_PUSH_MULT = 1.35;
export const ZB_BULL_BOX_SCATTER_MULT = 1.5;
export const ZB_BARREL_PUSH_RADIUS = 132; // радиус от центра зомби-босса для расталкивания бочек (54+64+14 запас до контакта)
export const ZB_BARREL_PUSH_SPEED = 1000; // px/s радиального отталкивания бочек прочь от корпуса/ног зомби-босса

// Выпад вперёд с ударом стадии 3.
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

// Боковой уворот стадий 3–4 от крупного одиночного урона или упавшей рядом гранаты (не во время и после бега).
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

// Стадия 4 «бык»: замах с жёстким локом направления в конце, прямой рывок без наведения, остановка об стену и огненный след.
export const ZB_BULL_MIN_DIST = 220;
export const ZB_BULL_MAX_DIST = 1500;
export const ZB_BULL_WINDUP_MS = 850;
export const ZB_BULL_LOCK_MS = 350;
export const ZB_BULL_TURN_RATE = 4.5; // рад/с
export const ZB_BULL_CHARGE_MS = 1250;
export const ZB_BULL_SPEED = 1500;
export const ZB_BULL_HIT_RANGE = 130;
export const ZB_BULL_HIT_DAMAGE = 38;
export const ZB_BULL_KNOCKBACK_SPEED = 2600;
export const ZB_BULL_RECOVER_MS = 500;
export const ZB_BULL_COOLDOWN_MS = 2200; // от конца рывка быка
export const ZB_BULL_STAGGER_MS = 750;
export const ZB_BULL_WALL_STOP_RATIO = 0.35;
export const ZB_BULL_WALL_STOP_TICKS = 2;
export const ZB_BULL_SMASH_FRONT_DOT = 0.5; // cos(60°): снос thinWall быком только в переднем секторе ±60° вокруг bullDir

// Огненные лужи зомби-босса (не коллайдят; урон героям и поджог бочек с задержкой).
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
export const BARREL_FIRE_BURN_JITTER_MS = 600; // порог бочки 2400..2999 мс по стабильному хэшу id

// Зомби-преследователи (пачка по 3 в разнесённых точках вдали от игроков; по умолчанию включены в server/main.ts и Vite gameWs).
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
export const ZOMBIE_VIEW_INPUT_WAIT_MAX_MS = 1500; // максимальное ожидание первого конечного input.viewRadius от клиента перед спавном обычной группы (по nowMs шага, не системных часов)
export const ZOMBIE_RESPAWN_MIN_DIST = 2400;
export const ZOMBIE_RESPAWN_IDEAL_DIST = 2650;
export const ZOMBIE_SPAWN_CLEARANCE = 16;
export const ZOMBIE_SPAWN_MIN_SEPARATION = 1400;
export const ZOMBIE_SPAWN_VIEW_MARGIN = 96; // запас вне viewRadius: поглощает сдвиг resolveCircle и дискретность шага viewRadius (64)
export const ZOMBIE_SPAWN_RANDOM_CANDIDATES = 256;
export const ZOMBIE_SPAWN_GRID_STEP = 384;
export const ZOMBIE_AI_STAGGER_MS = 173;
// Зрение — небольшая дистанция + прямая видимость (меньше MIN_VIEW_RADIUS = 1400: игрок видит зомби раньше).
export const ZOMBIE_VISION_RANGE = 1000;
// Слух реагирует только на реальные выстрелы людей (не босса) и даёт память о позиции выстрела, а не wallhack.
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
// Мёртвая запись зомби (труп без тела Matter) остаётся в players столько мс; волна спавнится раньше через ZOMBIE_WAVE_DELAY_MS.
export const ZOMBIE_CORPSE_SNAPSHOT_MS = 30_000;
// Две позы трупа на общем кропе (поэтому origin 0.5/0.5 и единый ZOMBIE_CORPSE_SCALE без скачка центра/пропорций).
export const ZOMBIE_CORPSE_TEXTURE_KEYS = ['zombie-corpse-1', 'zombie-corpse-2'] as const;
export const ZOMBIE_CORPSE_WEBP_WIDTH = 576;
export const ZOMBIE_CORPSE_WEBP_HEIGHT = 330;
// 576*0.363 = 209.088 px по кадру, 330*0.363 = 119.79 px высота кадра; равномерный setScale(0.363), пропорция 1920:1100 сохранена.
export const ZOMBIE_CORPSE_SCALE = 0.363;
export const ZOMBIE_CORPSE_ANGLE_JITTER_RAD = 0.18;
// Фаза орды после гибели босса: трек horde_battle.ogg длится ~181.185 с, орда спавнится первые 156 с (2.6 мин),
// босс не возрождается до конца саундтрека (hordeEndMs = hordeStartMs + HORDE_DURATION_MS).
export const HORDE_SPAWN_DURATION_MS = 156_000;
export const HORDE_MUSIC_DURATION_MS = 181_200;
export const HORDE_DURATION_MS = HORDE_MUSIC_DURATION_MS;
export const HORDE_ROAR_DELAY_MS = 1000;
export const HORDE_AUDIO_RETRY_MS = 3_000; // кулдаун повтора фоновой загрузки аудио орды на ключ после ошибки и троттлинг повторного start()
export const HORDE_SPAWN_INTERVAL_MS = 5000;
export const HORDE_SPAWN_BATCH_SIZE = 10;
export const HORDE_MAX_ALIVE = 40;
// Множитель размера орды по числу подключённых игроков: ≤1 → 0.9 (36/9), 2 → 1 (40/10), 3 → 1.2 (48/12), ≥4 → 1.4 (56/14).
export const HORDE_SOLO_SIZE_MULT = 0.9;
export const HORDE_SIZE_MULT_3P = 1.2;
export const HORDE_SIZE_MULT_4P = 1.4;
// Множитель размера обычной пачки (при autoScaleZombies) и пауза между волнами: 1 → ×1/8 с, 2 → ×2/7 с, 3 → ×3/6 с, ≥4 → ×4/5 с.
export const ZOMBIE_WAVE_SIZE_MULT_2P = 2;
export const ZOMBIE_WAVE_SIZE_MULT_3P = 3;
export const ZOMBIE_WAVE_SIZE_MULT_4P = 4;
export const ZOMBIE_WAVE_DELAY_2P_MS = 7_000;
export const ZOMBIE_WAVE_DELAY_3P_MS = 6_000;
export const ZOMBIE_WAVE_DELAY_4P_MS = 5_000;
// HP враждебных NPC (босса и зомби) по числу подключённых игроков: 1 → −20%, 2 → −10%, 3+ → базовое. HP героев не меняется.
export const ENEMY_HP_MULT_1P = 0.8;
export const ENEMY_HP_MULT_2P = 0.9;
export const HORDE_SPAWN_CLUSTER_RADIUS = 180;
export const HORDE_VIEW_RECT_MARGIN_PX = 320; // запас отступа яруса «вне клампнутого worldView»: покрывает расхождение предиктора камеры и серверного тела до ~304 px (дэш/отброс/сеть)
export const ZOMBIE_HORDE_SPEED_MIN_MULT = 1.2;
export const ZOMBIE_HORDE_SPEED_MAX_MULT = 2;
// Пробитие одного героя/зомби пулей прокачанной винтовки (не босса и не укрытий).
export const UPGRADED_RIFLE_PIERCE_BODIES = 1;
// Крик аггро и смерти (zombie_scream.ogg 1.50 с): серверный zombieAggro доходит дальше viewRadius до SCREAM_MAX_HEAR_DIST.
export const ZOMBIE_SCREAM_MAX_HEAR_DIST = 4000;
export const ZOMBIE_AGGRO_EVENT_COOLDOWN_MS = 12_000;
// При минимальном rate 0.95 длина крика 1.50 / 0.95 ≈ 1.58 с < 1.65 с — повторные крики аггро не накладываются.
export const ZOMBIE_AGGRO_SCREAM_INTERVAL_MS = 1650;
export const ZOMBIE_SCREAM_VOLUME = 0.95;
export const ZOMBIE_SCREAM_FAR_RATIO = 0.32;
// Звуки замаха и щелчка укуса (ZombieView) слышны близко, без жёсткого потолка 2200 px computeShotVolume.
export const ZOMBIE_MELEE_SOUND_MAX_DIST = 2800;
export const ZOMBIE_MELEE_SOUND_FAR_RATIO = 0.2;

export const BARREL_RESPAWN_MS = 50_000;
// Минимальная дистанция от центра живого героя до центра возрождаемой бочки (вне урона/отброса её взрыва, не «вплотную»).
export const BARREL_RESPAWN_MIN_PLAYER_DIST = 800;
// Запас за пределами прямоугольника экрана (сверх габарита объекта) для «никто не видит»: накрывает сдвиг камеры клиентского
// предиктора predictor.visual() относительно серверного тела при беге/дэше и задержке сети (иначе точка вне серверного rect могла быть на экране).
export const SPAWN_UNSEEN_MARGIN_PX = 512;

// Меню диагностики: скользящее окно перцентилей времени работы серверного кадра (5 мин) и период пересчёта/обновления строки (1 с).
export const SERVER_TICK_STATS_WINDOW_MS = 300_000;
export const SERVER_TICK_STATS_REFRESH_MS = 1_000;
// Возраст последнего измерения пинга/снимка статистики, после которого меню показывает прочерк (защита от замерзших цифр при зависшем канале).
export const MENU_DIAGNOSTICS_STALE_MS = 3_000;
export const THIN_WALL_RESPAWN_MS = 45_000;
export const OIL_TANK_RESPAWN_MS = 60_000;
export const SWITCH_DELAY_MS = 250;

export const MAX_PLAYERS = 100;
// Потолок players в кадре: 99 чужих людей + босс + MAX_ZOMBIE_RECORDS зомби/трупов, +2 запаса; общий для валидатора и бюджета RecipientDelta.
export const MAX_ZOMBIE_RECORDS = Math.max(ZOMBIE_MAX_GROUP_SIZE, Math.round(HORDE_MAX_ALIVE * HORDE_SIZE_MULT_4P));
export const MAX_PLAYERS_PER_SNAPSHOT = MAX_PLAYERS + MAX_ZOMBIE_RECORDS + 2;
export const MAX_IDLE_SESSIONS = 300;
export const SESSION_GRACE_MS = 15_000;
export const HELLO_TIMEOUT_MS = 5000;
export const REPLACED_TERMINATE_MS = 2000;

export const INPUT_BUCKET_RATE = 60;
export const INPUT_BUCKET_BURST = 120;

export const MIN_VIEW_RADIUS = 1400;
// Потолок клампа viewRadius: углы worldView в углу карты на 4K (3840×2160 при зуме 0.5, ~8596.7 px) + запас 256 → 8896.
export const MAX_VIEW_RADIUS = 8896;
// Локальный кооп-вход по coopGroup: токен ≥20 символов, не больше 4 сессий в группе и окно близкого спавна 10 с от первой.
export const COOP_GROUP_MIN_LENGTH = 20;
export const COOP_GROUP_MAX_MEMBERS = 4;
export const COOP_GROUP_JOIN_WINDOW_MS = 10_000;
// Клиентский кооп: если снимки от слота 0 не приходили дольше этого порога, источник мира переключается на свежий сокет напарника.
export const COOP_WORLD_SOURCE_STALE_MS = 1_000;
// Безопасный респавн рядом с живым напарником кооп-группы: кольца до 1000 px (не другая часть карты), вне толпы зомби и линий огня.
export const COOP_RESPAWN_MIN_ZOMBIE_DIST = 650;
export const COOP_RESPAWN_FALLBACK_ZOMBIE_DIST = 380;
export const COOP_RESPAWN_ZOMBIE_CROWD_RADIUS = 1200;
export const COOP_RESPAWN_MAX_NEARBY_ZOMBIES = 3;
export const COOP_RESPAWN_SHOOTER_RANGE = 2000;
export const COOP_RESPAWN_SHOOTER_CONE_COS = Math.cos(0.35); // конус прицела стрелка ±0.35 рад (~20°) вокруг input.aimAngle
export const DEFAULT_VIEW_RADIUS = 2715;
export const RENDER_MAX_DPR = 2; // потолок плотности буфера рендерера (DPR > 2 не раздувает буфер в 9 раз)
export const CAMERA_BASE_ZOOM = 0.5; // базовый мировой зум камеры героя; эффективный zoom = CAMERA_BASE_ZOOM * effDpr
export const VIEW_RADIUS_MARGIN_PX = 256;
export const VIEW_RADIUS_STEP_PX = 64;

// Косметические события impact пуль: лимит за тик и резерв слотов под важные события (не вытесняют playerShot/playerDamaged).
export const IMPACT_EVENTS_MAX_PER_TICK = 12;
export const IMPACT_EVENT_IMPORTANT_RESERVE = 64;
// Потолок слышимости impact на клиенте не выше DEFAULT_VIEW_RADIUS (события вне viewRadius отсекаются в RecipientDelta).
export const IMPACT_SOUND_MAX_DIST = DEFAULT_VIEW_RADIUS;
export const IMPACT_SOUND_FAR_RATIO = 0.18;
export const ADAPTIVE_VOLUME_KNEE_RATIO = 0.85;
export const IMPACT_FLESH_INTERVAL_MS = 60;
// Независимый троттлинг мясного звука удара босса по игроку: защищает только от мгновенного дубля, не троттлится пулями.
export const IMPACT_BOSS_STRIKE_INTERVAL_MS = 100;
export const IMPACT_METAL_INTERVAL_MS = 90;
export const IMPACT_WOOD_INTERVAL_MS = 70;
export const IMPACT_FLESH_VOLUME = 0.85;
export const IMPACT_METAL_VOLUME = 0.8;
export const IMPACT_WOOD_VOLUME = 0.85;
export const IMPACT_CONCRETE_INTERVAL_MS = 80;
export const IMPACT_CONCRETE_VOLUME = 0.85;
export const HORDE_MUSIC_VOLUME = 0.45;
export const HORDE_MUSIC_VOLUME_BOOST = 1.1; // +10% к громкости трека на волне (орде) зомби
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
// В сетевой коррекции вне активного рывка жёсткий снап только при катастрофическом расхождении (меньшие ошибки гасятся renderOffset).
export const RECONCILE_DASH_HARD_SNAP_PX = 1000;
// Порог ошибки для watchdog зацикливания на коллайдере: 60 px меньше разности сторон даже самого тонкого укрытия thinWall (92 px).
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

// Ящик пополнения запаса гранат grenadeBox: размер коллайдера совпадает со спрайтом 560×380 (пропорция 28:19).
export const GRENADE_BOX_WIDTH = 112;
export const GRENADE_BOX_HEIGHT = 76;
export const GRENADE_BOX_COUNT = 1;
export const GRENADE_BOX_COOLDOWN_MS = 20_000;
export const GRENADE_BOX_INTERACT_RANGE = 200;

// Читы сессии (только сервер, не сериализуются в self/PlayerState): флаги хранятся per-player и применяются в World.
export const CHEAT_IDS = ['infiniteAmmo', 'oneShot', 'infiniteStamina', 'invincible'] as const;
export type CheatId = (typeof CHEAT_IDS)[number];
export type CheatFlags = Record<CheatId, boolean>;
// Дробина с читом: базовая 5*300 = 1500, дробина+ 6*300 = 1800; СМГ 10*300 = 3000, винтовка 55*300 = 16500 — пуля СМГ/винтовки и одна дробина+ убивают любого босса (робот 1200, зомби-босс до 1600) с 1 попадания, базовый дробовик — залпом дробин.
export const CHEAT_ONE_SHOT_DAMAGE_MULT = 300;
// Минимальный интервал выстрела при infiniteAmmo для стволов с fireIntervalMs <= 0: без релоада базовый дробовик иначе стреляет каждый тик 60 Гц и забивает снимок тысячами пуль; положительные fireIntervalMs других стволов не меняются.
export const CHEAT_INFINITE_AMMO_MIN_FIRE_INTERVAL_MS = 250;

export function createDefaultCheatFlags(): CheatFlags {
    return { infiniteAmmo: false, oneShot: false, infiniteStamina: false, invincible: false };
}

export function isCheatId(value: unknown): value is CheatId {
    return typeof value === 'string' && (CHEAT_IDS as readonly string[]).includes(value);
}
