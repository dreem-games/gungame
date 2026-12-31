// Чистый общий движок двуногой non-slip походки (робот, зомби, герой).
// Без Phaser и импортов модулей видов C/D — только входные координаты и параметры гейта (px, с, рад).

export interface BipedPoint {
    x: number;
    y: number;
}

/** Первые шесть параметров походки из таблицы II.3. */
export interface BipedGaitParams {
    strideHalf: number;
    fxOffset: number;
    fyStance: number;
    footLength: number;
    splayBoost: number;
    liftScaleAmp: number;
}

/** Остальные параметры походки из таблицы II.3. */
export interface BipedGaitTune {
    hipX: number;
    hipAbsY: number;
    minScale: number;
    maxScale: number;
    headingTurnRate: number;
    swingMaxStepSpeed: number;
    maxAnchorSpeed: number;
}

export interface BipedGaitInput {
    x: number;
    y: number;
    rotation: number;
    teleportSeq: number;
    dtSec: number;
    back?: boolean;
}

export interface BipedLegBase {
    fx: number;
    fy: number;
    liftPop: number;
    inStance: boolean;
}

export interface BipedLegPose {
    hipLocalX: number;
    hipLocalY: number;
    hipWorld: BipedPoint;
    footWorld: BipedPoint;
    inStance: boolean;
    anchored: boolean;
    stanceReleased: boolean;
    angle: number;
    scale: number;
}

export interface BipedGaitPose {
    legs: BipedLegPose[];
    legHeading: number;
    phaseCycles: number;
    teleportedThisFrame: boolean;
    vx: number;
    vy: number;
    speed: number;
    stanceEntered: [boolean, boolean];
    landed: boolean;
    forcedRelease: boolean;
}

export interface BipedGaitState {
    lastX: number;
    lastY: number;
    lastTeleportSeq: number;
    hasLast: boolean;
    phaseCycles: number;
    legHeading: number;
    footWorld: BipedPoint[];
    wasInStance: [boolean, boolean];
    anchorActive: [boolean, boolean];
    stanceReleased: [boolean, boolean];
    forcedRelease: boolean;
}

export const BIPED_REST_PHASE_U = 0.25;
export const BIPED_REST_SPEED_PX_PER_SEC = 20;
export const BIPED_RESET_MAX_DT_SEC = 0.25;
export const BIPED_SUBSTEP_MAX_DT_SEC = 0.05;
export const BIPED_MAX_PLAUSIBLE_SPEED = 4000;
export const BIPED_FRAME_JUMP_MARGIN_PX = 200;

const TWO_PI = Math.PI * 2;

export function canonicalAngle(a: number): number {
    if (!Number.isFinite(a)) return 0;
    let r = Math.atan2(Math.sin(a), Math.cos(a));
    // Нормализация строго в [−π, π): ровно π → −π.
    if (r >= Math.PI) r -= TWO_PI;
    else if (r < -Math.PI) r += TWO_PI;
    return r;
}

export function angleDiffRad(from: number, to: number): number {
    return canonicalAngle(to - from);
}

export function placeLocalOnBody(bx: number, by: number, bodyAngle: number, lx: number, ly: number): BipedPoint {
    const c = Math.cos(bodyAngle);
    const s = Math.sin(bodyAngle);
    return { x: bx + lx * c - ly * s, y: by + lx * s + ly * c };
}

function fract(v: number): number {
    return ((v % 1) + 1) % 1;
}

function clamp(v: number, lo: number, hi: number): number {
    return v < lo ? lo : v > hi ? hi : v;
}

export function createBipedState(): BipedGaitState {
    return {
        lastX: 0,
        lastY: 0,
        lastTeleportSeq: 0,
        hasLast: false,
        phaseCycles: BIPED_REST_PHASE_U,
        legHeading: 0,
        footWorld: [
            { x: 0, y: 0 },
            { x: 0, y: 0 }
        ],
        wasInStance: [true, false],
        anchorActive: [false, false],
        stanceReleased: [false, false],
        forcedRelease: false
    };
}

export function computeBipedLegBase(uRaw: number, side: number, gait: BipedGaitParams, sign = 1): BipedLegBase {
    const u = fract(uRaw);
    const sh = gait.strideHalf;
    if (u < 0.5) {
        const e = sh * (1 - 4 * u);
        return { fx: gait.fxOffset + sign * e, fy: side * gait.fyStance, liftPop: 1, inStance: true };
    }
    const w = 2 * u - 1;
    const j = Math.sin(Math.PI * w) ** 2;
    const f = -w + 6 * w * w - 4 * w * w * w;
    const e = sh * (-1 + 2 * f);
    return {
        fx: gait.fxOffset + sign * e,
        fy: side * (gait.fyStance + gait.splayBoost * j),
        liftPop: 1 + gait.liftScaleAmp * j,
        inStance: false
    };
}

// C(p) = hip + unit(p - hip) * clamp(|p - hip|, L*minScale, L*maxScale); при вырождении unit = R(1, 0).
function clampToReach(
    hip: BipedPoint,
    heading: number,
    px: number,
    py: number,
    gait: BipedGaitParams,
    tune: BipedGaitTune
): BipedPoint {
    const dx = px - hip.x;
    const dy = py - hip.y;
    const len = Math.hypot(dx, dy);
    const minR = tune.minScale * gait.footLength;
    const maxR = tune.maxScale * gait.footLength;
    if (len <= 1e-9) {
        return { x: hip.x + Math.cos(heading) * minR, y: hip.y + Math.sin(heading) * minR };
    }
    const k = clamp(len, minR, maxR) / len;
    return { x: hip.x + dx * k, y: hip.y + dy * k };
}

function buildLeg(
    fw: BipedPoint,
    hip: BipedPoint,
    hipLocalX: number,
    hipLocalY: number,
    heading: number,
    inStance: boolean,
    anchored: boolean,
    stanceReleased: boolean,
    footLength: number
): BipedLegPose {
    const dx = fw.x - hip.x;
    const dy = fw.y - hip.y;
    return {
        hipLocalX,
        hipLocalY,
        hipWorld: { x: hip.x, y: hip.y },
        footWorld: { x: fw.x, y: fw.y },
        inStance,
        anchored,
        stanceReleased,
        angle: canonicalAngle(Math.atan2(dy, dx) - heading),
        scale: Math.hypot(dx, dy) / footLength
    };
}

export function stepBipedGait(
    state: BipedGaitState,
    input: BipedGaitInput,
    gait: BipedGaitParams,
    tune: BipedGaitTune
): BipedGaitPose {
    const dtRaw = input.dtSec;
    const x0 = input.x;
    const y0 = input.y;
    const dxAll = x0 - state.lastX;
    const dyAll = y0 - state.lastY;
    const distAll = Math.hypot(dxAll, dyAll);
    const seqChanged = state.hasLast && input.teleportSeq !== state.lastTeleportSeq;
    const badDt = !Number.isFinite(dtRaw) || dtRaw <= 0;
    const isReset =
        !state.hasLast ||
        seqChanged ||
        dtRaw > BIPED_RESET_MAX_DT_SEC ||
        (badDt && distAll > 1e-6) ||
        (Number.isFinite(dtRaw) &&
            dtRaw > 0 &&
            distAll > BIPED_MAX_PLAUSIBLE_SPEED * dtRaw + BIPED_FRAME_JUMP_MARGIN_PX);

    state.forcedRelease = false;
    state.lastX = x0;
    state.lastY = y0;
    state.lastTeleportSeq = input.teleportSeq;
    state.hasLast = true;

    const sh = gait.strideHalf;
    const minR = tune.minScale * gait.footLength;
    const maxR = tune.maxScale * gait.footLength;

    const makeSimpleResult = (
        legs: BipedLegPose[],
        vx: number,
        vy: number,
        speed: number,
        teleported: boolean
    ): BipedGaitPose => ({
        legs,
        legHeading: state.legHeading,
        phaseCycles: state.phaseCycles,
        teleportedThisFrame: teleported,
        vx,
        vy,
        speed,
        stanceEntered: [false, false],
        landed: false,
        forcedRelease: false
    });

    if (isReset) {
        state.phaseCycles = BIPED_REST_PHASE_U;
        state.legHeading = Number.isFinite(input.rotation) ? canonicalAngle(input.rotation) : 0;
        state.anchorActive[0] = false;
        state.anchorActive[1] = false;
        state.stanceReleased[0] = false;
        state.stanceReleased[1] = false;
        const legs: BipedLegPose[] = [];
        for (let i = 0; i < 2; i++) {
            const q = i === 0 ? -1 : 1;
            const b = computeBipedLegBase(fract(state.phaseCycles + i / 2), q, gait, 1);
            const hip = placeLocalOnBody(x0, y0, state.legHeading, tune.hipX, q * tune.hipAbsY);
            const wp = placeLocalOnBody(hip.x, hip.y, state.legHeading, b.fx * b.liftPop, b.fy * b.liftPop);
            const fw = clampToReach(hip, state.legHeading, wp.x, wp.y, gait, tune);
            state.footWorld[i] = { x: fw.x, y: fw.y };
            state.wasInStance[i] = b.inStance;
            legs.push(
                buildLeg(
                    fw,
                    hip,
                    tune.hipX,
                    q * tune.hipAbsY,
                    state.legHeading,
                    b.inStance,
                    false,
                    false,
                    gait.footLength
                )
            );
        }
        return makeSimpleResult(legs, 0, 0, 0, true);
    }

    if (badDt) {
        // dt = 0 / < 0 / нечисловой без сдвига: сохраняет позу и активный якорь стойки, обнуляет скорость, без событий.
        const legs: BipedLegPose[] = [];
        for (let i = 0; i < 2; i++) {
            const q = i === 0 ? -1 : 1;
            const hip = placeLocalOnBody(x0, y0, state.legHeading, tune.hipX, q * tune.hipAbsY);
            legs.push(
                buildLeg(
                    state.footWorld[i],
                    hip,
                    tune.hipX,
                    q * tune.hipAbsY,
                    state.legHeading,
                    state.wasInStance[i],
                    state.anchorActive[i] && state.wasInStance[i],
                    state.stanceReleased[i],
                    gait.footLength
                )
            );
        }
        return makeSimpleResult(legs, 0, 0, 0, false);
    }

    const speedAll = distAll / dtRaw;
    const vxAll = dxAll / dtRaw;
    const vyAll = dyAll / dtRaw;

    // Покой (<20 px/s): фаза и курс заморожены даже при вращении корпуса, стопы держатся в мире, якоря сняты,
    // при накопившемся медленном дрейфе положение стоп ограничивается reach.
    if (speedAll < BIPED_REST_SPEED_PX_PER_SEC) {
        const legs: BipedLegPose[] = [];
        for (let i = 0; i < 2; i++) {
            const q = i === 0 ? -1 : 1;
            const hip = placeLocalOnBody(x0, y0, state.legHeading, tune.hipX, q * tune.hipAbsY);
            const p = state.footWorld[i];
            const d = Math.hypot(p.x - hip.x, p.y - hip.y);
            const fw =
                d < minR || d > maxR ? clampToReach(hip, state.legHeading, p.x, p.y, gait, tune) : { x: p.x, y: p.y };
            state.anchorActive[i] = false;
            state.footWorld[i] = { x: fw.x, y: fw.y };
            legs.push(
                buildLeg(
                    fw,
                    hip,
                    tune.hipX,
                    q * tune.hipAbsY,
                    state.legHeading,
                    state.wasInStance[i],
                    false,
                    state.stanceReleased[i],
                    gait.footLength
                )
            );
        }
        return makeSimpleResult(legs, vxAll, vyAll, speedAll, false);
    }

    // Dash (speed > maxAnchorSpeed) распознаётся до деления на подшаги: перенос стоп на (dx, dy) без шага и смены курса.
    if (speedAll > tune.maxAnchorSpeed) {
        const legs: BipedLegPose[] = [];
        for (let i = 0; i < 2; i++) {
            const q = i === 0 ? -1 : 1;
            const hip = placeLocalOnBody(x0, y0, state.legHeading, tune.hipX, q * tune.hipAbsY);
            const fw = { x: state.footWorld[i].x + dxAll, y: state.footWorld[i].y + dyAll };
            state.anchorActive[i] = false;
            state.footWorld[i] = fw;
            legs.push(
                buildLeg(
                    fw,
                    hip,
                    tune.hipX,
                    q * tune.hipAbsY,
                    state.legHeading,
                    state.wasInStance[i],
                    false,
                    state.stanceReleased[i],
                    gait.footLength
                )
            );
        }
        return makeSimpleResult(legs, vxAll, vyAll, speedAll, false);
    }

    const sign = input.back ? -1 : 1;
    const N = Math.max(1, Math.ceil(dtRaw / BIPED_SUBSTEP_MAX_DT_SEC - 1e-9), Math.ceil(distAll / sh - 1e-9));
    const subDt = dtRaw / N;
    const subDist = distAll / N;
    const maxStepPx = tune.swingMaxStepSpeed * subDt;
    const target = canonicalAngle(Math.atan2(dyAll, dxAll) + (input.back ? Math.PI : 0));
    const maxTurn = tune.headingTurnRate * subDt;

    let legs: BipedLegPose[] = [];
    const anyEntered = [false, false];
    let anyForced = false;

    for (let s = 1; s <= N; s++) {
        const fracDone = 1 - s / N;
        const px = x0 - dxAll * fracDone;
        const py = y0 - dyAll * fracDone;
        state.legHeading = canonicalAngle(
            state.legHeading + clamp(angleDiffRad(state.legHeading, target), -maxTurn, maxTurn)
        );
        state.phaseCycles += subDist / (4 * sh);

        legs = [];
        for (let i = 0; i < 2; i++) {
            const q = i === 0 ? -1 : 1;
            const b = computeBipedLegBase(fract(state.phaseCycles + i / 2), q, gait, sign);
            const hip = placeLocalOnBody(px, py, state.legHeading, tune.hipX, q * tune.hipAbsY);
            const prevX = state.footWorld[i].x;
            const prevY = state.footWorld[i].y;
            const enteredPhase = b.inStance && !state.wasInStance[i];
            let forced = false;

            const freeStep = (): BipedPoint => {
                const wp = placeLocalOnBody(hip.x, hip.y, state.legHeading, b.fx * b.liftPop, b.fy * b.liftPop);
                const goal = clampToReach(hip, state.legHeading, wp.x, wp.y, gait, tune);
                const gx = goal.x - prevX;
                const gy = goal.y - prevY;
                const gd = Math.hypot(gx, gy);
                if (gd <= maxStepPx || gd < 1e-12) return goal;
                const ux = gx / gd;
                const uy = gy / gd;
                const p = clampToReach(
                    hip,
                    state.legHeading,
                    prevX + ux * maxStepPx,
                    prevY + uy * maxStepPx,
                    gait,
                    tune
                );
                if (Math.hypot(p.x - prevX, p.y - prevY) > maxStepPx + 1e-9) {
                    const cPrev = clampToReach(hip, state.legHeading, prevX, prevY, gait, tune);
                    if (Math.hypot(cPrev.x - prevX, cPrev.y - prevY) > maxStepPx + 1e-9) forced = true;
                    return cPrev;
                }
                return p;
            };

            let fw: BipedPoint;
            let anchored = false;
            let released = state.stanceReleased[i];
            if (!b.inStance) {
                // Мах очищает оба флага.
                state.anchorActive[i] = false;
                released = false;
                fw = freeStep();
            } else if (enteredPhase) {
                // Переход мах → стойка: посадка в freeStep() и запоминание фактической точки.
                released = false;
                fw = freeStep();
                const r = Math.hypot(fw.x - hip.x, fw.y - hip.y);
                if (!forced && r >= minR - 1e-6 && r <= maxR + 1e-6) {
                    state.anchorActive[i] = true;
                    anyEntered[i] = true;
                    anchored = true;
                } else {
                    state.anchorActive[i] = false;
                    released = true;
                }
            } else if (state.anchorActive[i] && !released) {
                const r = Math.hypot(prevX - hip.x, prevY - hip.y);
                if (r >= minR - 1e-9 && r <= maxR + 1e-9) {
                    fw = { x: prevX, y: prevY };
                    anchored = true;
                } else {
                    // Выход за reach: отпустить до следующего входа в стойку.
                    state.anchorActive[i] = false;
                    released = true;
                    fw = freeStep();
                }
            } else {
                fw = freeStep();
            }

            state.stanceReleased[i] = released;
            state.wasInStance[i] = b.inStance;
            state.footWorld[i] = { x: fw.x, y: fw.y };
            if (forced) anyForced = true;
            legs.push(
                buildLeg(
                    fw,
                    hip,
                    tune.hipX,
                    q * tune.hipAbsY,
                    state.legHeading,
                    b.inStance,
                    anchored,
                    released,
                    gait.footLength
                )
            );
        }
    }

    state.forcedRelease = anyForced;
    const stanceEntered: [boolean, boolean] = [anyEntered[0], anyEntered[1]];
    return {
        legs,
        legHeading: state.legHeading,
        phaseCycles: state.phaseCycles,
        teleportedThisFrame: false,
        vx: vxAll,
        vy: vyAll,
        speed: speedAll,
        stanceEntered,
        landed: stanceEntered[0] || stanceEntered[1],
        forcedRelease: anyForced
    };
}
