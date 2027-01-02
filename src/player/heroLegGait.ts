// Visual hero leg gait on the shared bipedGait engine: client-side leg sprite transforms only.
// No Phaser value import or predictor/physics changes: leg heading and heel follow the body's actual path.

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
// Deadband and speed limit for idle hold mode: hold always moves below the biped rest threshold (20 px/s).
export const HERO_LEG_HOLD_BAND_PX = 3.2;
export const HERO_LEG_HOLD_MAX_RATE_PX_PER_SEC = 18;
// Enter active path following from idle on actual fast-step speed (dash/knockback) or a real-position window
// with net trend ≥20 px/s and straightness net/path ≥0.8 (wall jitter goes back and forth, with net/path ≤ ~0.56).
export const HERO_LEG_IDLE_FAST_STEP_PX = 22;
export const HERO_LEG_IDLE_TREND_WINDOW_SEC = 0.15;
export const HERO_LEG_IDLE_TREND_MIN_STRAIGHTNESS = 0.8;
// Enter idleDirect from hold when trend is strictly above biped's 20 px/s rest threshold and actual lag |input - hold| exceeds
// the small exponential renderOffset tail (1–5 px at a wall); keep idleDirect active while trend.speed >= 20.
export const HERO_LEG_IDLE_TREND_ENTER_SPEED = 24;
export const HERO_LEG_IDLE_DIRECT_MIN_LAG_PX = 8;
// Continuous (not time-windowed) idle swing speed cap: softly limits heel step from feedSpeed without a jump when removed.
export const HERO_LEG_IDLE_SWING_SPEED_MULT = 2;
export const HERO_LEG_IDLE_MIN_SWING_SPEED = 50;
// Smoothly catch up remaining (input - feed) in active mode: feed moves by actual dReal plus exponential catch-up ≤2 px/frame,
// so it never releases accumulated hold lag in a single frame.
export const HERO_LEG_FEED_TAU_SEC = 0.18;
export const HERO_LEG_MAX_CATCHUP_STEP_PX = 2;
// Maximum heel displacement per frame while aligning legs to the cycle immediately after idle rest (until each foot first anchors).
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

// Above this actual body speed with input.gait:idle (server vx/vy delay), remove the idle swing cap:
// at normal 300 px/s walking speed, the world-space swing target wp moves faster than max(50, 2*feedSpeed), so swing misses enteredPhase.
export const HERO_LEG_IDLE_CAP_MAX_REAL_SPEED = 220;
// swingMaxStepSpeed cap on strafe landing in world px per frame (MAX/dtRaw → substep maxStepPx MAX/nSub),
// applied via min to the existing cap (does not raise a stricter idle cap). Not an absolute footWorld limit:
// forced reach correction (cPrev) in bipedGait can move the foot farther than maxStepPx.
export const HERO_LEG_STRAFE_LANDING_MAX_STEP_PX = 30;
// Strafe leg heading turns faster than base HERO_LEG_GAIT_TUNE.headingTurnRate (12 rad/s): 29 rad/s gives up to ~0.48 rad
// per 60 FPS frame (~0.24 rad per substep with 2 substeps), a full π turn in ≈ 0.11 s; heading follows the path sooner.
export const HERO_LEG_STRAFE_TURN_RATE = 29;
// Small internal minR on active non-landing frames outside isReset/badDt (activeStrideFrame: gait !== 'idle' or realSpeed >= 220,
// including back and fast idle): swing target is not stretched, the chord less often crosses the minR disk, and freeStep does not stall at the guard.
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

// Window of actual coordinates: estimate net trend speed and path ratio (straightness) over ~150 ms.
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
    // Compute actual body displacement per frame and remaining lag only from our own prevRealX/Y and hold.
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
        // Above 900 (dash translation) and in hysteresis band [350, 400), retain the previous mode.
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
        // dt <= 0 / NaN without actual displacement: reset window to current point, do not move feed, update prevReal below.
        state.realHist = [{ t: state.clockSec, x: input.x, y: input.y }];
        state.idleDirect = false;
        state.lastInputGait = input.gait;
        state.idleRestHold = false;
        feedX = state.holdX;
        feedY = state.holdY;
    } else {
        state.clockSec += dtRaw;
        // On gait change, restart the window at the current point so old mode points do not create a false trend.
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
                // Direct mode persists only for a large frame step (dash 3000: 25–50 px/frame ≥ 22) or net window trend
                // ≥20 px/s (straightness ≥0.8); wall jitter triggers neither and stays in hold.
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
            // Continuous feed step: actual body step (dxReal, dyReal) + small catch-up of remaining (input_prev - hold_prev).
            // Remainder after the step is prevErr - catchup (magnitude only decreases); backlog is never released all at once.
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
            // Holding idle: hold moves at ≤18 px/s < biped's 20 px/s rest threshold, so heels stay put and jitter is smoothed.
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
            // During strafe legHeading turns 90–180° toward the path: an 8 px/frame cap is slower than the swing target on the arc,
            // causing the foot to land behind the body and break antiphase well beyond the 350 ms transition.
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
    // Frame contains a swing→stance phase entry for at least one foot (u crosses 1→0 during the frame's feed displacement).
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
    // Strafe and early lateral transition to it (feed travel relative to aim has |sin| > 0.5; straight fwd/back has sin ≈ 0).
    const feedTravelAngle = Math.atan2(feedY - prevFeedY, feedX - prevFeedX);
    const lateralToAim = Math.abs(Math.sin(input.rotation - feedTravelAngle)) > 0.5;
    const isStrafeFrame =
        input.gait === 'strafeUp' || input.gait === 'strafeDown' || (input.gait !== 'back' && lateralToAim);
    if (isStrafeFrame && landingThisFrame && !state.alignAfterIdle) {
        // min with the current cap: a stricter idle cap (slow idleDirect, ~max(50, 2*feedSpeed) px/s) is not raised on landing.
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

// Place origin (9, 14) at the toe on world-space footWorld, rotate +X toward the hip, scale always 1 (top-down, no stretching).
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
