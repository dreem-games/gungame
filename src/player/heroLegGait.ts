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
export const HERO_LEG_IDLE_SLIDE_WINDOW_SEC = 0.2;
export const HERO_LEG_IDLE_SLIDE_EXIT_SPEED = 15;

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
    clockSec: number;
    history: Array<{ t: number; x: number; y: number }>;
    idleSliding: boolean;
};

export type HeroLegGaitPose = BipedGaitPose & {
    running: boolean;
    back: boolean;
};

export type HeroLegSpriteLike = {
    setVisible(value: boolean): unknown;
    setPosition(x: number, y: number): unknown;
    setRotation(rotation: number): unknown;
    scaleX: number;
    scaleY: number;
};

export function createHeroLegGaitState(): HeroLegGaitState {
    return {
        biped: createBipedState(),
        running: false,
        previousGait: 'idle',
        clockSec: 0,
        history: [],
        idleSliding: false
    };
}

export function stepHeroLegGait(state: HeroLegGaitState, input: HeroLegGaitInput): HeroLegGaitPose {
    const b = state.biped;
    const dx = input.x - b.lastX;
    const dy = input.y - b.lastY;
    const dist = Math.hypot(dx, dy);
    const dtRaw = input.dtSec;
    const badDt = !Number.isFinite(dtRaw) || dtRaw <= 0;
    const seqChanged = b.hasLast && input.teleportSeq !== b.lastTeleportSeq;
    const isReset =
        !b.hasLast ||
        seqChanged ||
        dtRaw > BIPED_RESET_MAX_DT_SEC ||
        (badDt && dist > 1e-6) ||
        (Number.isFinite(dtRaw) && dtRaw > 0 && dist > BIPED_MAX_PLAUSIBLE_SPEED * dtRaw + BIPED_FRAME_JUMP_MARGIN_PX);

    const speed = !isReset && !badDt ? dist / dtRaw : 0;
    if (isReset) {
        state.running = false;
    } else if (!badDt) {
        if (speed < HERO_LEG_RUN_EXIT_SPEED) state.running = false;
        else if (speed >= HERO_LEG_RUN_ENTER_SPEED && speed <= HERO_LEG_RUN_MAX_SPEED) state.running = true;
        // Выше 900 (dash-перенос) и в полосе гистерезиса [350, 400) предыдущий режим сохраняется.
    }

    if (isReset) {
        state.clockSec = 0;
        state.history = [{ t: 0, x: input.x, y: input.y }];
        state.idleSliding = false;
    } else if (!badDt) {
        state.clockSec += dtRaw;
        state.history.push({ t: state.clockSec, x: input.x, y: input.y });
        while (
            state.history.length > 2 &&
            state.clockSec - state.history[0].t > 2 * HERO_LEG_IDLE_SLIDE_WINDOW_SEC + 0.1
        ) {
            state.history.shift();
        }
    }

    let legGait: HeroGait = input.gait;
    let back = input.gait === 'back';
    let feedX = input.x;
    let feedY = input.y;
    if (input.gait === 'idle' && !isReset) {
        // visual() предиктора у стены/покоя пилит вокруг точки (renderOffset): сравниваем средние двух соседних окон по 0.2 с,
        // чтобы фаза пилы сокращалась, а настоящий сдвиг коррекции ≥20 px/s давал устойчивый тренд без дребезга порога.
        const hist = state.history;
        if (hist.length > 0) {
            const newest = hist[hist.length - 1];
            const W = HERO_LEG_IDLE_SLIDE_WINDOW_SEC;
            let oldSumX = 0,
                oldSumY = 0,
                oldSumT = 0,
                oldN = 0;
            let recSumX = 0,
                recSumY = 0,
                recSumT = 0,
                recN = 0;
            for (let i = 0; i < hist.length; i++) {
                const h = hist[i];
                const age = newest.t - h.t;
                if (age > 2 * W + 1e-6) continue;
                if (age >= W - 1e-6) {
                    oldSumX += h.x;
                    oldSumY += h.y;
                    oldSumT += h.t;
                    oldN++;
                } else {
                    recSumX += h.x;
                    recSumY += h.y;
                    recSumT += h.t;
                    recN++;
                }
            }
            let idleSpeed = 0;
            let wdx = 0,
                wdy = 0;
            if (oldN >= 2 && recN >= 2 && newest.t - hist[0].t >= 2 * W - 0.03) {
                const oldMeanT = oldSumT / oldN,
                    recMeanT = recSumT / recN;
                const dtCenters = recMeanT - oldMeanT;
                if (dtCenters > 0) {
                    wdx = recSumX / recN - oldSumX / oldN;
                    wdy = recSumY / recN - oldSumY / oldN;
                    idleSpeed = Math.hypot(wdx, wdy) / dtCenters;
                }
            }
            if (state.idleSliding) {
                if (idleSpeed < HERO_LEG_IDLE_SLIDE_EXIT_SPEED) state.idleSliding = false;
            } else if (idleSpeed >= BIPED_REST_SPEED_PX_PER_SEC) {
                state.idleSliding = true;
            }
            if (state.idleSliding) {
                const travel = Math.atan2(wdy, wdx);
                legGait = classifyMoveGait(input.rotation - travel, state.previousGait);
                back = legGait === 'back';
            } else if (b.hasLast) {
                feedX = b.lastX;
                feedY = b.lastY;
            }
        } else if (b.hasLast) {
            feedX = b.lastX;
            feedY = b.lastY;
        }
    } else if (input.gait !== 'idle') {
        state.idleSliding = false;
    }
    state.previousGait = legGait;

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
        HERO_LEG_GAIT_TUNE
    );
    return { ...pose, running: state.running, back };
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
