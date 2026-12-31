// Визуальная походка ног героя поверх общего движка bipedGait: только клиентские трансформы спрайтов ног.
// Без value-импорта Phaser и без правок предиктора/физики: курс ног и пятка считаются по фактическому пути корпуса.

import {
    BIPED_FRAME_JUMP_MARGIN_PX,
    BIPED_MAX_PLAUSIBLE_SPEED,
    BIPED_RESET_MAX_DT_SEC,
    BIPED_REST_SPEED_PX_PER_SEC,
    createBipedState,
    stepBipedGait
} from '../view/bipedGait.ts';
import type { BipedGaitParams, BipedGaitPose, BipedGaitState, BipedGaitTune, BipedLegPose } from '../view/bipedGait.ts';

import { classifyMoveGait } from './walkAnim.ts';
import type { HeroGait } from './walkAnim.ts';

export const HERO_LEG_RUN_ENTER_SPEED = 400;
export const HERO_LEG_RUN_EXIT_SPEED = 350;
export const HERO_LEG_RUN_MAX_SPEED = 900;
// Мёртвый пояс-леаш удержания позиции в idle: |hold - input| ограничен, пила renderOffset у стены и микродрейф не шевелят пятки.
export const HERO_LEG_HOLD_BAND_PX = 3.2;
// Макс. скорость догонки hold в неподтверждённом idle ниже порога покоя движка (20 px/s): любые неконтролируемые поправки
// идут через ветку покоя biped и не двигают footWorld. Выход из режима удержания в прямой путь — при отрыве input от hold
// больше HERO_LEG_HOLD_MAX_DEV_PX (реальный быстрый сдвиг/дэш в idle), обратно — при остановке <20 px/s или смене знака хода.
export const HERO_LEG_HOLD_MAX_RATE_PX_PER_SEC = 15;
export const HERO_LEG_HOLD_MAX_DEV_PX = 16;
// Макс. сдвиг пятки за кадр на доводке ног к циклу сразу после idle-покоя (до первой посадки якоря каждой ногой).
export const HERO_LEG_RESUME_MAX_STEP_PX = 8;
export const HERO_LEG_RESUME_MAX_FRAMES = 60;

export const HERO_LEG_WALK_GAIT: BipedGaitParams = {
    strideHalf: 26,
    fxOffset: -34,
    fyStance: 32,
    footLength: 57,
    splayBoost: 3,
    liftScaleAmp: 0
};

export const HERO_LEG_RUN_GAIT: BipedGaitParams = {
    ...HERO_LEG_WALK_GAIT,
    strideHalf: 32
};

export const HERO_LEG_GAIT_TUNE: BipedGaitTune = {
    hipX: -8,
    hipAbsY: 17,
    minScale: 0.5,
    maxScale: 1.4,
    headingTurnRate: 12,
    swingMaxStepSpeed: 1800,
    maxAnchorSpeed: 900
};

export type HeroLegGaitInput = {
    x: number;
    y: number;
    rotation: number;
    dtSec: number;
    teleportSeq: number;
    gait: HeroGait;
};

export type HeroLegGaitState = {
    biped: BipedGaitState;
    running: boolean;
    previousGait: HeroGait;
    prevRealX: number;
    prevRealY: number;
    hasPrevReal: boolean;
    holdX: number;
    holdY: number;
    idleDirect: boolean;
    idleDirX: number;
    idleDirY: number;
    idleRestHold: boolean;
    alignAfterIdle: boolean;
    alignFrames: number;
    alignLanded: [boolean, boolean];
};

export type HeroLegGaitPose = BipedGaitPose & {
    running: boolean;
    back: boolean;
    realSpeed: number;
};

export type HeroLegSpriteLike = {
    setVisible(value: boolean): unknown;
    setPosition(x: number, y: number): unknown;
    setRotation(rotation: number): unknown;
    scaleX: number;
    scaleY: number;
};

function resetIdleTracking(state: HeroLegGaitState, x: number, y: number): void {
    state.holdX = x;
    state.holdY = y;
    state.idleDirect = false;
    state.idleDirX = 0;
    state.idleDirY = 0;
    state.idleRestHold = false;
    state.alignAfterIdle = false;
    state.alignFrames = 0;
    state.alignLanded[0] = false;
    state.alignLanded[1] = false;
}

export function createHeroLegGaitState(): HeroLegGaitState {
    return {
        biped: createBipedState(),
        running: false,
        previousGait: 'idle',
        prevRealX: 0,
        prevRealY: 0,
        hasPrevReal: false,
        holdX: 0,
        holdY: 0,
        idleDirect: false,
        idleDirX: 0,
        idleDirY: 0,
        idleRestHold: false,
        alignAfterIdle: false,
        alignFrames: 0,
        alignLanded: [false, false]
    };
}

export function stepHeroLegGait(state: HeroLegGaitState, input: HeroLegGaitInput): HeroLegGaitPose {
    const b = state.biped;
    const dtRaw = input.dtSec;
    const badDt = !Number.isFinite(dtRaw) || dtRaw <= 0;
    // Реальный сдвиг корпуса за кадр считается только от собственных prevRealX/Y, которые обновляются на каждом вызове.
    const dxReal = input.x - state.prevRealX;
    const dyReal = input.y - state.prevRealY;
    const distReal = Math.hypot(dxReal, dyReal);
    const seqChanged = b.hasLast && input.teleportSeq !== b.lastTeleportSeq;
    const isReset =
        !state.hasPrevReal ||
        !b.hasLast ||
        seqChanged ||
        dtRaw > BIPED_RESET_MAX_DT_SEC ||
        (badDt && distReal > 1e-6) ||
        (Number.isFinite(dtRaw) &&
            dtRaw > 0 &&
            distReal > BIPED_MAX_PLAUSIBLE_SPEED * dtRaw + BIPED_FRAME_JUMP_MARGIN_PX);
    const realSpeed = !isReset && !badDt ? distReal / dtRaw : 0;

    if (isReset) {
        state.running = false;
    } else if (!badDt) {
        if (realSpeed < HERO_LEG_RUN_EXIT_SPEED) state.running = false;
        else if (realSpeed >= HERO_LEG_RUN_ENTER_SPEED && realSpeed <= HERO_LEG_RUN_MAX_SPEED) state.running = true;
        // Выше 900 (dash-перенос) и в полосе гистерезиса [350, 400) предыдущий режим сохраняется.
    }

    const prevFeedX = b.hasLast ? b.lastX : input.x;
    const prevFeedY = b.hasLast ? b.lastY : input.y;
    let feedX = input.x;
    let feedY = input.y;
    let legGait: HeroGait = input.gait;
    let back = input.gait === 'back';
    let tune: BipedGaitTune = HERO_LEG_GAIT_TUNE;

    if (isReset || badDt) {
        resetIdleTracking(state, input.x, input.y);
        if (badDt && !isReset && b.hasLast) {
            feedX = b.lastX;
            feedY = b.lastY;
        }
    } else if (input.gait === 'idle') {
        const hdx = input.x - state.holdX;
        const hdy = input.y - state.holdY;
        const hd = Math.hypot(hdx, hdy);

        if (state.idleDirect) {
            const along = distReal > 1e-9 ? dxReal * state.idleDirX + dyReal * state.idleDirY : 0;
            if (realSpeed < BIPED_REST_SPEED_PX_PER_SEC || (distReal > 1e-9 && along <= 0)) {
                // Реальный сдвиг закончился или развернулся — плавно возвращаемся в режим удержания (hold уже на input).
                state.idleDirect = false;
            }
        }
        if (!state.idleDirect && hd > HERO_LEG_HOLD_MAX_DEV_PX && distReal > 1e-6) {
            // Быстрый сдвиг в idle (дэш предиктора 3000 px/s до self.vx, отброс): переходим на реальный input сразу.
            state.idleDirect = true;
            state.idleDirX = dxReal / distReal;
            state.idleDirY = dyReal / distReal;
        }

        if (state.idleDirect) {
            state.holdX = input.x;
            state.holdY = input.y;
            feedX = input.x;
            feedY = input.y;
            state.idleRestHold = false;
        } else {
            // Неподтверждённый idle: hold догоняет input не быстрее MAX_RATE (<20 px/s порога покоя biped) и с мёртвым поясом BAND.
            // Любая пила/микродрейф идут в ветку покоя biped (footWorld стоит в мире), а направленный сдвиг ≤15 px/s
            // сопровождается hold с ограниченным лагом ≤ BAND, без накопленного разрыва.
            if (hd > HERO_LEG_HOLD_BAND_PX) {
                const mv = Math.min(hd - HERO_LEG_HOLD_BAND_PX, HERO_LEG_HOLD_MAX_RATE_PX_PER_SEC * dtRaw);
                state.holdX += (hdx / hd) * mv;
                state.holdY += (hdy / hd) * mv;
            }
            feedX = state.holdX;
            feedY = state.holdY;
        }

        const feedSpeed = Math.hypot(feedX - prevFeedX, feedY - prevFeedY) / dtRaw;
        if (feedSpeed >= BIPED_REST_SPEED_PX_PER_SEC && realSpeed >= BIPED_REST_SPEED_PX_PER_SEC) {
            legGait = classifyMoveGait(input.rotation - Math.atan2(dyReal, dxReal), state.previousGait);
            back = legGait === 'back';
        }
        state.idleRestHold = !state.idleDirect && feedSpeed < BIPED_REST_SPEED_PX_PER_SEC;
        state.alignAfterIdle = false;
        state.alignFrames = 0;
        state.alignLanded[0] = false;
        state.alignLanded[1] = false;
    } else {
        state.holdX = input.x;
        state.holdY = input.y;
        state.idleDirect = false;
        if (state.idleRestHold) {
            state.alignAfterIdle = true;
            state.alignFrames = 0;
            state.alignLanded[0] = false;
            state.alignLanded[1] = false;
        }
        state.idleRestHold = false;
    }
    state.previousGait = legGait;

    if (state.alignAfterIdle && !isReset) {
        // Ноги, стоявшие в idle-покое вне своего текущего goal, доводятся к фазе мягко (≤ HERO_LEG_RESUME_MAX_STEP_PX за кадр),
        // без одного общего рывка и без включения накопленного микродрейфа в dash-перенос.
        tune = { ...HERO_LEG_GAIT_TUNE, swingMaxStepSpeed: HERO_LEG_RESUME_MAX_STEP_PX / dtRaw };
        state.alignFrames += 1;
    }

    const gait = state.running ? HERO_LEG_RUN_GAIT : HERO_LEG_WALK_GAIT;
    const pose = stepBipedGait(
        b,
        {
            x: feedX,
            y: feedY,
            rotation: input.rotation,
            teleportSeq: input.teleportSeq,
            dtSec: input.dtSec,
            back
        },
        gait,
        tune
    );

    if (pose.teleportedThisFrame) {
        state.running = false;
        resetIdleTracking(state, input.x, input.y);
    } else if (state.alignAfterIdle) {
        state.alignLanded[0] = state.alignLanded[0] || pose.stanceEntered[0] || pose.legs[0].anchored;
        state.alignLanded[1] = state.alignLanded[1] || pose.stanceEntered[1] || pose.legs[1].anchored;
        if ((state.alignLanded[0] && state.alignLanded[1]) || state.alignFrames >= HERO_LEG_RESUME_MAX_FRAMES) {
            state.alignAfterIdle = false;
        }
    }

    state.prevRealX = input.x;
    state.prevRealY = input.y;
    state.hasPrevReal = true;

    return { ...pose, running: state.running, back, realSpeed };
}

// Пятка — origin спрайта (9, 14), конец брючины (66, 14) в 57 px от пятки: спрайт идёт от пятки к бедру.
// Продольный scaleX растягивает длину ровно до hipWorld, поперечный scaleY всегда 1.
export function applyHeroLegsPose(
    legL: HeroLegSpriteLike,
    legR: HeroLegSpriteLike,
    legs: readonly BipedLegPose[]
): void {
    const applyOne = (sprite: HeroLegSpriteLike, leg: BipedLegPose): void => {
        const f = leg.footWorld;
        const h = leg.hipWorld;
        sprite.setVisible(true);
        sprite.setPosition(f.x, f.y);
        sprite.setRotation(Math.atan2(h.y - f.y, h.x - f.x));
        sprite.scaleX = Math.hypot(h.x - f.x, h.y - f.y) / HERO_LEG_WALK_GAIT.footLength;
        sprite.scaleY = 1;
    };
    applyOne(legL, legs[0]);
    applyOne(legR, legs[1]);
}
