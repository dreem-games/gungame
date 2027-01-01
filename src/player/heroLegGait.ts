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
// Мёртвый пояс и лимит скорости удерживающего режима в idle: движение hold всегда ниже порога покоя biped (20 px/s).
export const HERO_LEG_HOLD_BAND_PX = 3.2;
export const HERO_LEG_HOLD_MAX_RATE_PX_PER_SEC = 18;
// Вход в активное следование пути из idle — по реальной скорости быстрого шага (дэш/отброс) или по окну реальных позиций
// с чистым трендом ≥20 px/s и прямолинейностью net/path ≥0.8 (пила у стены ходит туда-сюда: у неё net/path ≤ ~0.56).
export const HERO_LEG_IDLE_FAST_STEP_PX = 22;
export const HERO_LEG_IDLE_TREND_WINDOW_SEC = 0.15;
export const HERO_LEG_IDLE_TREND_MIN_STRAIGHTNESS = 0.8;
// Вход в idleDirect из удержания: тренд строго выше 20 px/s покоя biped и реальное отставание |input - hold| за пределами
// мелкого экспоненциального хвоста renderOffset (1–5 px у стены); удержание активного idleDirect — по trend.speed >= 20.
export const HERO_LEG_IDLE_TREND_ENTER_SPEED = 24;
export const HERO_LEG_IDLE_DIRECT_MIN_LAG_PX = 8;
// Непрерывный (не временно-оконный) потолок скорости маха в idle: мягко ограничивает шаг пятки от feedSpeed без скачка при снятии капа.
export const HERO_LEG_IDLE_SWING_SPEED_MULT = 2;
export const HERO_LEG_IDLE_MIN_SWING_SPEED = 50;
// Плавный добор остатка (input - feed) в активном режиме: feed движется на реальный шаг dReal + экспоненциальный добор ≤2 px/кадр,
// поэтому никогда не выплёвывает накопленный лаг hold одним кадром.
export const HERO_LEG_FEED_TAU_SEC = 0.18;
export const HERO_LEG_MAX_CATCHUP_STEP_PX = 2;
// Макс. сдвиг пятки за кадр на доводке ног к циклу сразу после idle-покоя (до первой посадки якоря каждой ногой).
export const HERO_LEG_RESUME_MAX_STEP_PX = 8;
export const HERO_LEG_RESUME_MAX_FRAMES = 60;

export const HERO_LEG_WALK_GAIT: BipedGaitParams = {
    strideHalf: 18,
    fxOffset: 48,
    fyStance: 12,
    footLength: 57,
    splayBoost: 2,
    liftScaleAmp: 0
};

export const HERO_LEG_RUN_GAIT: BipedGaitParams = {
    ...HERO_LEG_WALK_GAIT,
    strideHalf: 24
};

export const HERO_LEG_GAIT_TUNE: BipedGaitTune = {
    hipX: -22,
    hipAbsY: 12,
    minScale: 0.5,
    maxScale: 1.4,
    headingTurnRate: 12,
    swingMaxStepSpeed: 1800,
    maxAnchorSpeed: 900
};

// Выше этой реальной скорости корпуса в input.gait:idle (задержка серверного vx/vy) idle-кап маха снимается:
// при обычном ходе 300 px/s цель маха wp в мире движется быстрее max(50, 2*feedSpeed), и мах не успевает до enteredPhase.
export const HERO_LEG_IDLE_CAP_MAX_REAL_SPEED = 220;
// Потолок swingMaxStepSpeed на посадке стрейфа в мировых px на кадр (MAX/dtRaw → maxStepPx подшага MAX/nSub),
// применяемый через min к уже действующему капу (не повышает более строгий idle-кап). Не абсолютный предел footWorld:
// forced-возврат reach (cPrev) в bipedGait может сдвинуть стопу дальше maxStepPx.
export const HERO_LEG_STRAFE_LANDING_MAX_STEP_PX = 30;
// Доворот курса ног на стрейфе быстрее базового HERO_LEG_GAIT_TUNE.headingTurnRate (12 рад/с): 29 рад/с — это до ~0.48 рад
// за кадр 60 FPS (~0.24 рад за подшаг при 2 подшагах), полный разворот на π ≈ 0.11 с; курс быстрее идёт к пути.
export const HERO_LEG_STRAFE_TURN_RATE = 29;
// Малый внутренний minR на непосадочных активных кадрах вне isReset/badDt (activeStrideFrame: gait !== 'idle' или realSpeed >= 220,
// включая back и быстрый idle): цель маха не тянется, хорда реже режет диск minR и freeStep не замирает на guard.
export const HERO_LEG_STRAFE_SWING_MIN_SCALE = 0.1;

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
    clockSec: number;
    realHist: Array<{ t: number; x: number; y: number }>;
    lastInputGait: HeroGait;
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
    state.clockSec = 0;
    state.realHist = [{ t: 0, x, y }];
    state.lastInputGait = 'idle';
    state.idleRestHold = false;
    state.alignAfterIdle = false;
    state.alignFrames = 0;
    state.alignLanded[0] = false;
    state.alignLanded[1] = false;
}

export function createHeroLegGaitState(): HeroLegGaitState {
    const st: HeroLegGaitState = {
        biped: createBipedState(),
        running: false,
        previousGait: 'idle',
        prevRealX: 0,
        prevRealY: 0,
        hasPrevReal: false,
        holdX: 0,
        holdY: 0,
        idleDirect: false,
        clockSec: 0,
        realHist: [],
        lastInputGait: 'idle',
        idleRestHold: false,
        alignAfterIdle: false,
        alignFrames: 0,
        alignLanded: [false, false]
    };
    resetIdleTracking(st, 0, 0);
    st.hasPrevReal = false;
    return st;
}

// Окно реальных координат: оценка скорости чистого тренда и доли пути (прямолинейности) за ~150 мс.
function computeRealTrend(state: HeroLegGaitState): { speed: number; straightness: number; covered: boolean } {
    const hist = state.realHist;
    if (hist.length < 3) return { speed: 0, straightness: 0, covered: false };
    const newest = hist[hist.length - 1];
    let refIdx = 0;
    for (let i = hist.length - 1; i >= 0; i--) {
        if (newest.t - hist[i].t >= HERO_LEG_IDLE_TREND_WINDOW_SEC - 1e-6) {
            refIdx = i;
            break;
        }
    }
    const ref = hist[refIdx];
    const spanT = newest.t - ref.t;
    const covered = spanT >= HERO_LEG_IDLE_TREND_WINDOW_SEC * 0.8;
    let pathDist = 0;
    for (let i = refIdx + 1; i < hist.length; i++) {
        pathDist += Math.hypot(hist[i].x - hist[i - 1].x, hist[i].y - hist[i - 1].y);
    }
    const netDist = Math.hypot(newest.x - ref.x, newest.y - ref.y);
    const speed = spanT > 0 ? netDist / spanT : 0;
    const straightness = pathDist > 1e-6 ? netDist / pathDist : 0;
    return { speed, straightness, covered };
}

export function stepHeroLegGait(state: HeroLegGaitState, input: HeroLegGaitInput): HeroLegGaitPose {
    const b = state.biped;
    const dtRaw = input.dtSec;
    const badDt = !Number.isFinite(dtRaw) || dtRaw <= 0;
    // Реальный сдвиг корпуса за кадр и остаток лага считаются только от собственных prevRealX/Y и hold.
    const prevRealX = state.prevRealX;
    const prevRealY = state.prevRealY;
    const dxReal = input.x - prevRealX;
    const dyReal = input.y - prevRealY;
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

    const prevFeedX = b.hasLast ? b.lastX : state.holdX;
    const prevFeedY = b.hasLast ? b.lastY : state.holdY;
    const wasIdleRestHold = state.idleRestHold;
    let feedX = state.holdX;
    let feedY = state.holdY;
    let legGait: HeroGait = input.gait;
    let back = input.gait === 'back';

    if (isReset) {
        resetIdleTracking(state, input.x, input.y);
        feedX = input.x;
        feedY = input.y;
    } else if (badDt) {
        // dt <= 0 / NaN без реального сдвига: окно очищается текущей точкой, feed не двигается, prevReal обновляется ниже.
        state.realHist = [{ t: state.clockSec, x: input.x, y: input.y }];
        state.idleDirect = false;
        state.lastInputGait = input.gait;
        state.idleRestHold = false;
        feedX = state.holdX;
        feedY = state.holdY;
    } else {
        state.clockSec += dtRaw;
        // При смене gait окно начинается заново с текущей точки: старые точки прежнего режима не дают ложного тренда.
        if (state.lastInputGait !== input.gait) {
            state.realHist = [{ t: state.clockSec, x: input.x, y: input.y }];
            state.lastInputGait = input.gait;
        } else {
            state.realHist.push({ t: state.clockSec, x: input.x, y: input.y });
        }
        const maxAge = 2 * HERO_LEG_IDLE_TREND_WINDOW_SEC;
        while (state.realHist.length > 2 && state.clockSec - state.realHist[0].t > maxAge) {
            state.realHist.shift();
        }

        if (input.gait === 'idle') {
            const trend = computeRealTrend(state);
            const trendActive =
                trend.covered &&
                trend.speed >= BIPED_REST_SPEED_PX_PER_SEC &&
                trend.straightness >= HERO_LEG_IDLE_TREND_MIN_STRAIGHTNESS;
            const bigStep = distReal >= HERO_LEG_IDLE_FAST_STEP_PX;
            if (state.idleDirect) {
                // Прямой режим держится только пока есть большой шаг кадра (дэш 3000: 25–50 px/кадр ≥ 22) или чистый
                // тренд окна ≥20 px/s (прямолинейность ≥0.8); пила у стены не включает ни то, ни другое и остаётся в hold.
                if (!bigStep && !trendActive) {
                    state.idleDirect = false;
                    state.realHist = [{ t: state.clockSec, x: input.x, y: input.y }];
                }
            } else {
                const lagPx = Math.hypot(input.x - state.holdX, input.y - state.holdY);
                if (
                    bigStep ||
                    (trendActive &&
                        trend.speed >= HERO_LEG_IDLE_TREND_ENTER_SPEED &&
                        lagPx >= HERO_LEG_IDLE_DIRECT_MIN_LAG_PX)
                ) {
                    state.idleDirect = true;
                }
            }
        } else {
            state.idleDirect = false;
        }

        const activeFeed = input.gait !== 'idle' || state.idleDirect;
        if (activeFeed) {
            // Непрерывный шаг feed: реальный шаг корпуса (dxReal, dyReal) + маленький добор остатка (input_prev - hold_prev).
            // Остаток после шага равен prevErr - catchup (модуль только уменьшается), никогда не выплёвывает бэклог разом.
            const prevErrX = prevRealX - state.holdX;
            const prevErrY = prevRealY - state.holdY;
            const errLen = Math.hypot(prevErrX, prevErrY);
            const alpha = Math.min(1, dtRaw / HERO_LEG_FEED_TAU_SEC);
            const c = Math.min(errLen * alpha, HERO_LEG_MAX_CATCHUP_STEP_PX);
            const k = errLen > 1e-12 ? c / errLen : 0;
            feedX = state.holdX + dxReal + prevErrX * k;
            feedY = state.holdY + dyReal + prevErrY * k;
            state.holdX = feedX;
            state.holdY = feedY;
            state.idleRestHold = false;
        } else {
            // Удерживающий idle: движение hold всегда ≤18 px/s < 20 px/s порога покоя biped — пятки стоят, пила сглаживается.
            const hdx = input.x - state.holdX;
            const hdy = input.y - state.holdY;
            const hd = Math.hypot(hdx, hdy);
            if (hd > HERO_LEG_HOLD_BAND_PX) {
                const mv = Math.min(hd - HERO_LEG_HOLD_BAND_PX, HERO_LEG_HOLD_MAX_RATE_PX_PER_SEC * dtRaw);
                state.holdX += (hdx / hd) * mv;
                state.holdY += (hdy / hd) * mv;
            }
            feedX = state.holdX;
            feedY = state.holdY;
            state.idleRestHold = true;
        }

        const feedSpeed = Math.hypot(feedX - prevFeedX, feedY - prevFeedY) / dtRaw;
        if (
            input.gait === 'idle' &&
            feedSpeed >= BIPED_REST_SPEED_PX_PER_SEC &&
            realSpeed >= BIPED_REST_SPEED_PX_PER_SEC
        ) {
            legGait = classifyMoveGait(input.rotation - Math.atan2(dyReal, dxReal), state.previousGait);
            back = legGait === 'back';
        }
        if (input.gait !== 'idle') {
            // На стрейфе legHeading доворачивается к пути на 90–180°: кап 8 px/кадр медленнее цели маха на дуге поворота,
            // из-за чего стопа садится позади корпуса и ломает антифазу далеко за 350 мс перехода.
            if (wasIdleRestHold && input.gait !== 'strafeUp' && input.gait !== 'strafeDown') {
                state.alignAfterIdle = true;
                state.alignFrames = 0;
                state.alignLanded[0] = false;
                state.alignLanded[1] = false;
            }
            state.idleRestHold = false;
        } else if (!activeFeed) {
            state.alignAfterIdle = false;
            state.alignFrames = 0;
            state.alignLanded[0] = false;
            state.alignLanded[1] = false;
        }
    }
    state.previousGait = legGait;

    const gait = state.running ? HERO_LEG_RUN_GAIT : HERO_LEG_WALK_GAIT;
    // Кадр содержит фазовый вход мах→стойку хотя бы одной ноги (u пересекает границу 1→0 за сдвиг feed за кадр).
    let landingThisFrame = false;
    if (!isReset && !badDt) {
        const distFeed = Math.hypot(feedX - prevFeedX, feedY - prevFeedY);
        const feedSpeed = distFeed / dtRaw;
        if (feedSpeed >= BIPED_REST_SPEED_PX_PER_SEC && feedSpeed <= HERO_LEG_GAIT_TUNE.maxAnchorSpeed) {
            const dPhase = distFeed / (4 * gait.strideHalf);
            for (let i = 0; i < 2; i++) {
                const u0 = (((b.phaseCycles + i / 2) % 1) + 1) % 1;
                if (u0 >= 0.5 - 1e-9 && u0 + dPhase >= 1 - 1e-9) landingThisFrame = true;
            }
        }
    }
    const activeStrideFrame = input.gait !== 'idle' || realSpeed >= HERO_LEG_IDLE_CAP_MAX_REAL_SPEED;
    let tune: BipedGaitTune =
        !landingThisFrame && activeStrideFrame && !isReset && !badDt
            ? { ...HERO_LEG_GAIT_TUNE, minScale: HERO_LEG_STRAFE_SWING_MIN_SCALE }
            : HERO_LEG_GAIT_TUNE;

    if (state.alignAfterIdle && !isReset) {
        tune = { ...tune, swingMaxStepSpeed: HERO_LEG_RESUME_MAX_STEP_PX / dtRaw };
        state.alignFrames += 1;
    }
    if (input.gait === 'idle' && !isReset && Number.isFinite(dtRaw) && dtRaw > 0) {
        const feedSpd = Math.hypot(feedX - prevFeedX, feedY - prevFeedY) / dtRaw;
        const idleSwingCap =
            realSpeed >= HERO_LEG_IDLE_CAP_MAX_REAL_SPEED
                ? HERO_LEG_GAIT_TUNE.swingMaxStepSpeed
                : Math.max(HERO_LEG_IDLE_MIN_SWING_SPEED, feedSpd * HERO_LEG_IDLE_SWING_SPEED_MULT);
        tune = { ...tune, swingMaxStepSpeed: Math.min(tune.swingMaxStepSpeed, idleSwingCap) };
    }
    // Стрейф и ранний боковой переход к нему (угол хода feed к прицелу с |sin| > 0.5; на прямой fwd/back синус ≈ 0).
    const feedTravelAngle = Math.atan2(feedY - prevFeedY, feedX - prevFeedX);
    const lateralToAim = Math.abs(Math.sin(input.rotation - feedTravelAngle)) > 0.5;
    const isStrafeFrame =
        input.gait === 'strafeUp' || input.gait === 'strafeDown' || (input.gait !== 'back' && lateralToAim);
    if (isStrafeFrame && landingThisFrame && !state.alignAfterIdle) {
        // min с текущим капом: более строгий idle-кап (медленный idleDirect, ~max(50, 2*feedSpeed) px/s) не повышается на посадке.
        tune = {
            ...tune,
            swingMaxStepSpeed: Math.min(tune.swingMaxStepSpeed, HERO_LEG_STRAFE_LANDING_MAX_STEP_PX / dtRaw)
        };
    }
    if (isStrafeFrame && !isReset && !badDt) {
        tune = { ...tune, headingTurnRate: HERO_LEG_STRAFE_TURN_RATE };
    }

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
    state.lastInputGait = input.gait;

    return { ...pose, running: state.running, back, realSpeed };
}

// Origin (9, 14) у мыска ставится в мировую опору footWorld, ось +X повёрнута к бедру, масштаб всегда 1 (вид сверху, без резины).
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
        sprite.scaleX = 1;
        sprite.scaleY = 1;
    };
    applyOne(legL, legs[0]);
    applyOne(legR, legs[1]);
}
