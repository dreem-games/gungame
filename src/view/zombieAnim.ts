import {
    ZOMBIE_BITE_ANIM_MS,
    ZOMBIE_BITE_RECOVER_MS,
    ZOMBIE_BITE_STRIKE_MS,
    ZOMBIE_CORPSE_ANGLE_JITTER_RAD,
    ZOMBIE_CORPSE_TEXTURE_KEYS,
    ZOMBIE_MOVE_SPEED,
    ZOMBIE_WINDUP_MS
} from '../../shared/constants.ts';

import { hashId } from './fxMath.ts';

const TAU = Math.PI * 2;
const ZOMBIE_GAIT_CYCLE_PX = 200;
const MAX_DT_SEC = 0.25;

export interface ZombiePartSpec {
    textureKey: string;
    originX: number;
    originY: number;
    displayWidth: number;
    displayHeight: number;
    localX: number;
    localY: number;
}

// Слои нарезаны в общих координатах исходника 2048x2048 (масштаб 0.19 мирового в текстуре, отображение 0.095).
// Пивоты рук — центры плечевых капсул, пивот головы — шея; позиции local* заданы от серверного центра (600, 1022) исходника.
export const ZOMBIE_PART_LAYOUT: Readonly<Record<'armU' | 'armL' | 'torso' | 'head', ZombiePartSpec>> = {
    armU: {
        textureKey: 'zombie-arm-u',
        originX: 0.153797,
        originY: 0.586354,
        displayWidth: 147.63,
        displayHeight: 44.555,
        localX: -5.225,
        localY: -33.915
    },
    armL: {
        textureKey: 'zombie-arm-l',
        originX: 0.139051,
        originY: 0.404358,
        displayWidth: 146.205,
        displayHeight: 39.235,
        localX: -5.225,
        localY: 38.285
    },
    torso: {
        textureKey: 'zombie-torso',
        originX: 0.5,
        originY: 0.5,
        displayWidth: 50.065,
        displayHeight: 108.49,
        localX: -11.447,
        localY: 0.095
    },
    head: {
        textureKey: 'zombie-head',
        originX: 0.292763,
        originY: 0.504202,
        displayWidth: 57.76,
        displayHeight: 45.22,
        localX: -7.125,
        localY: -0.095
    }
};

export interface ZombieCorpsePose {
    textureKey: 'zombie-corpse-1' | 'zombie-corpse-2';
    flipY: boolean;
    angleOffsetRad: number;
}

// Детерминированная поза трупа из id + teleportSeq. Младший бит hashId соседних id коррелирован,
// поэтому вариант чередуется по номеру слота N и волне teleportSeq: соседние слоты волны дают 2+1
// (никогда 3 одной картинки), а у слота поза меняется каждую волну. flipX не используется никогда.
export function computeZombieCorpsePose(id: string, teleportSeq: number): ZombieCorpsePose {
    const base = `${id}:${teleportSeq}`;
    const suffixMatch = /(\d+)$/.exec(id);
    const nParsed = suffixMatch ? Number(suffixMatch[1]) : Number.NaN;
    const n = Number.isSafeInteger(nParsed) ? nParsed : hashId(id);
    const seqInt = Number.isFinite(teleportSeq) ? Math.trunc(teleportSeq) : 0;
    const variantIdx = (n + seqInt) & 1;
    const flipY = (hashId(`${base}:flip`) & 1) === 1;
    const unit = (hashId(`${base}:angle`) % 2001) / 1000 - 1; // [-1, +1]
    return {
        textureKey: ZOMBIE_CORPSE_TEXTURE_KEYS[variantIdx],
        flipY,
        angleOffsetRad: unit * ZOMBIE_CORPSE_ANGLE_JITTER_RAD
    };
}

export interface ZombieAttackOffsets {
    armDelta: number;
    lungeX: number;
    reach: number;
    headForward: number;
    bodyTwist: number;
}

function clamp01(v: number): number {
    return v < 0 ? 0 : v > 1 ? 1 : v;
}

function easeOut(t: number): number {
    const c = clamp01(t);
    return 1 - (1 - c) * (1 - c);
}

function lerp(a: number, b: number, t: number): number {
    return a + (b - a) * t;
}

// Аддитивная надбавка к позе преследования, привязанная к моменту начала серверного замаха (elapsedMs от startAtMs).
// 0..WINDUP: широкий замах с дрожью и отклонением назад; WINDUP..+STRIKE: резкий щелчок челюстей/когтей вперёд; далее плавный возврат в ноль.
export function computeZombieBiteOffsets(elapsedMs: number | null): ZombieAttackOffsets {
    if (elapsedMs === null || !Number.isFinite(elapsedMs) || elapsedMs <= 0 || elapsedMs >= ZOMBIE_BITE_ANIM_MS) {
        return { armDelta: 0, lungeX: 0, reach: 0, headForward: 0, bodyTwist: 0 };
    }
    if (elapsedMs < ZOMBIE_WINDUP_MS) {
        const t = easeOut(elapsedMs / ZOMBIE_WINDUP_MS);
        const tremor = Math.sin((Math.PI * elapsedMs) / ZOMBIE_WINDUP_MS) * 0.06 * t;
        return {
            armDelta: -0.64 * t + tremor,
            lungeX: -12 * t,
            reach: -4 * t,
            headForward: -3 * t,
            bodyTwist: -0.08 * t
        };
    }
    const strikeEndMs = ZOMBIE_WINDUP_MS + ZOMBIE_BITE_STRIKE_MS;
    if (elapsedMs < strikeEndMs) {
        const t = easeOut((elapsedMs - ZOMBIE_WINDUP_MS) / ZOMBIE_BITE_STRIKE_MS);
        return {
            armDelta: lerp(-0.64, 0.44, t),
            lungeX: lerp(-12, 24, t),
            reach: lerp(-4, 12, t),
            headForward: lerp(-3, 14, t),
            bodyTwist: lerp(-0.08, 0.15, t)
        };
    }
    const t = 1 - (elapsedMs - strikeEndMs) / ZOMBIE_BITE_RECOVER_MS;
    return {
        armDelta: 0.44 * t,
        lungeX: 24 * t,
        reach: 12 * t,
        headForward: 14 * t,
        bodyTwist: 0.15 * t
    };
}

export interface ZombieAnimStep {
    phase: number;
    idleSec: number;
    speedNorm: number;
}

// Фаза цикла походки зависит от пройденного пути, а не от угла цели или часов стенки.
export class ZombieAnimator {
    private phase: number;
    private idleSec = 0;
    private lastX: number | null = null;
    private lastY: number | null = null;
    private lastSeq: number | null = null;

    constructor(seedId: string) {
        this.phase = ((hashId(seedId) % 1000) / 1000) * TAU;
    }

    update(input: { x: number; y: number; dtSec: number; teleportSeq: number }): ZombieAnimStep {
        const dt = Number.isFinite(input.dtSec) && input.dtSec > 0 ? Math.min(input.dtSec, MAX_DT_SEC) : 0;
        if (this.lastSeq !== input.teleportSeq || this.lastX === null || this.lastY === null) {
            this.lastSeq = input.teleportSeq;
            this.lastX = input.x;
            this.lastY = input.y;
        }
        const dist = Math.hypot(input.x - this.lastX, input.y - this.lastY);
        this.lastX = input.x;
        this.lastY = input.y;
        const speed = dt > 0 && dist < ZOMBIE_MOVE_SPEED * 6 * dt + 30 ? dist / dt : 0;
        if (speed > 15) {
            this.phase = (this.phase + ((speed * dt) / ZOMBIE_GAIT_CYCLE_PX) * TAU) % TAU;
        }
        this.idleSec += dt;

        return {
            phase: this.phase,
            idleSec: this.idleSec,
            speedNorm: Math.min(1, speed / ZOMBIE_MOVE_SPEED)
        };
    }
}

export interface ZombieLayerTransform {
    x: number;
    y: number;
    rotation: number;
    alpha: number;
}

export interface ZombieLayersPose {
    armU: ZombieLayerTransform;
    armL: ZombieLayerTransform;
    torso: ZombieLayerTransform;
    head: ZombieLayerTransform;
}

export interface ZombiePoseInput {
    x: number;
    y: number;
    angle: number;
    phase: number;
    idleSec: number;
    speedNorm: number;
    biteElapsedMs: number | null;
}

// Чистая сборка 4 слоёв в мировых координатах (оба рендерера, без Container и без setTint).
export function computeZombieLayers(input: ZombiePoseInput): ZombieLayersPose {
    const angle = Number.isFinite(input.angle) ? input.angle : 0;
    const move = clamp01(input.speedNorm);
    const lurch = Math.sin(input.phase);
    const atk = computeZombieBiteOffsets(input.biteElapsedMs);

    const idleSway = Math.sin(input.idleSec * 2.3);
    const chaseU = (0.12 * lurch + 0.04 * Math.sin(2 * input.phase + 0.7)) * (0.3 + 0.7 * move) + 0.04 * idleSway;
    const chaseL =
        (-0.11 * Math.sin(input.phase + 0.85) - 0.03 * Math.sin(2 * input.phase)) * (0.3 + 0.7 * move) -
        0.04 * idleSway;

    const swayY = 3.2 * lurch * move;
    const bobX = 1.8 * Math.sin(2 * input.phase) * move;
    const ox = bobX + atk.lungeX;
    const oy = swayY;
    const reachU = 4.5 * Math.max(0, lurch) * move + atk.reach;
    const reachL = 4.5 * Math.max(0, Math.sin(input.phase + 0.85)) * move + atk.reach;
    const headForward = 2 * Math.sin(2 * input.phase + 0.5) * move + atk.headForward;
    const headTilt = 0.13 * Math.sin(input.idleSec * 1.7 + 0.4) + 0.07 * lurch * move - 0.12 * clamp01(atk.lungeX / 24);
    const roll = 0.085 * lurch * move + 0.03 * Math.sin(input.idleSec * 1.4) + atk.bodyTwist;

    const bodyAngle = angle + roll;

    const c = Math.cos(bodyAngle);
    const s = Math.sin(bodyAngle);
    const place = (lx0: number, ly0: number, relAngle: number): ZombieLayerTransform => {
        const lx = lx0;
        const ly = ly0;
        return {
            x: input.x + c * lx - s * ly,
            y: input.y + s * lx + c * ly,
            rotation: bodyAngle + relAngle,
            alpha: 1
        };
    };

    return {
        armU: place(
            ZOMBIE_PART_LAYOUT.armU.localX + ox + reachU,
            ZOMBIE_PART_LAYOUT.armU.localY + oy,
            chaseU + atk.armDelta
        ),
        armL: place(
            ZOMBIE_PART_LAYOUT.armL.localX + ox + reachL,
            ZOMBIE_PART_LAYOUT.armL.localY + oy,
            chaseL - atk.armDelta
        ),
        torso: place(ZOMBIE_PART_LAYOUT.torso.localX + ox, ZOMBIE_PART_LAYOUT.torso.localY + oy, 0),
        head: place(ZOMBIE_PART_LAYOUT.head.localX + ox + headForward, ZOMBIE_PART_LAYOUT.head.localY + oy, headTilt)
    };
}
