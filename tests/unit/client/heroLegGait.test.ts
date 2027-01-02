import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { BOSS_ID, MAX_FRAME_MS, STEP_MS, STEP_SECONDS, WORLD_SIZE } from '../../../shared/constants.ts';
import { LocalHeroPredictor } from '../../../shared/predictor.ts';
import type { SelfState } from '../../../shared/protocol.ts';
import { mulberry32 } from '../../../shared/rng.ts';
import type { HeroLegSpriteLike } from '../../../src/player/heroLegGait.ts';
import type { HeroGait } from '../../../src/player/walkAnim.ts';
import type { BipedLegPose } from '../../../src/view/bipedGait.ts';
import { readPngRgba } from '../pngRgba.ts';
import { baseInput, makeCleanWorld, placePlayer } from '../server/worldTestUtils.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const bipedMod = await loadSrcModule<typeof import('../../../src/view/bipedGait.ts')>('src/view/bipedGait.ts');
const heroLegMod =
    await loadSrcModule<typeof import('../../../src/player/heroLegGait.ts')>('src/player/heroLegGait.ts');
const walkMod = await loadSrcModule<typeof import('../../../src/player/walkAnim.ts')>('src/player/walkAnim.ts');
const ctrlMod = await loadSrcModule<typeof import('../../../src/player/LocalHeroController.ts')>(
    'src/player/LocalHeroController.ts'
);
const legConstMod = await loadSrcModule<typeof import('../../../src/player/heroLegs.ts')>('src/player/heroLegs.ts');
const rigMod = await loadSrcModule<typeof import('../../../src/player/rigAnim.ts')>('src/player/rigAnim.ts');
const heroFrameMod = await loadSrcModule<typeof import('../../../src/player/heroFrame.ts')>('src/player/heroFrame.ts');
const { GameScene } = await loadSrcModule<typeof import('../../../src/scenes/GameScene.ts')>('src/scenes/GameScene.ts');

const { angleDiffRad, canonicalAngle } = bipedMod;
const {
    HERO_LEG_GAIT_TUNE,
    HERO_LEG_HOLD_BAND_PX,
    HERO_LEG_RUN_ENTER_SPEED,
    HERO_LEG_RUN_EXIT_SPEED,
    HERO_LEG_RUN_GAIT,
    HERO_LEG_RUN_MAX_SPEED,
    HERO_LEG_WALK_GAIT,
    applyHeroLegsPose,
    createHeroLegGaitState,
    stepHeroLegGait
} = heroLegMod;
const { LEG_ORIGIN_X, LEG_ORIGIN_Y, LEG_W, LEG_H } = legConstMod;

type HeroLegState = ReturnType<typeof createHeroLegGaitState>;
type HeroLegPoseResult = ReturnType<typeof stepHeroLegGait>;

type Point = { x: number; y: number };

const dot2 = (a: Point, b: Point): number => a.x * b.x + a.y * b.y;
const norm2 = (a: Point): number => Math.hypot(a.x, a.y);
const sub2 = (a: Point, b: Point): Point => ({ x: a.x - b.x, y: a.y - b.y });
const angleDiffAbs = (a: number, b: number): number => Math.abs(angleDiffRad(a, b));

function corrOf(a: readonly number[], b: readonly number[]): number {
    const ma = a.reduce((s, v) => s + v, 0) / a.length;
    const mb = b.reduce((s, v) => s + v, 0) / b.length;
    let cov = 0,
        va = 0,
        vb = 0;
    for (let i = 0; i < a.length; i++) {
        const da = a[i] - ma,
            db = b[i] - mb;
        cov += da * db;
        va += da * da;
        vb += db * db;
    }
    return va > 0 && vb > 0 ? cov / Math.sqrt(va * vb) : 0;
}

function stdOf(xs: readonly number[]): number {
    const m = xs.reduce((s, v) => s + v, 0) / xs.length;
    return Math.sqrt(xs.reduce((s, v) => s + (v - m) * (v - m), 0) / xs.length);
}

// Leg sprite matrix around heel origin (9, 14) in a 68×28 frame, exactly as in Phaser TransformMatrix.
function spritePixelToWorld(
    s: { x: number; y: number; rotation: number; scaleX: number; scaleY: number; originX: number; originY: number },
    px: number,
    py: number
): Point {
    const lx = (px - s.originX * LEG_W) * s.scaleX;
    const ly = (py - s.originY * LEG_H) * s.scaleY;
    const c = Math.cos(s.rotation);
    const sn = Math.sin(s.rotation);
    return { x: s.x + lx * c - ly * sn, y: s.y + lx * sn + ly * c };
}

type MockLegSprite = HeroLegSpriteLike & {
    x: number;
    y: number;
    rotation: number;
    originX: number;
    originY: number;
    visible: boolean;
    setVisible(v: boolean): MockLegSprite;
    setPosition(x: number, y: number): MockLegSprite;
    setRotation(r: number): MockLegSprite;
};

function makeLegSpriteMock(): MockLegSprite {
    const s: MockLegSprite = {
        x: 0,
        y: 0,
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
        visible: false,
        originX: LEG_ORIGIN_X,
        originY: LEG_ORIGIN_Y,
        setVisible(v) {
            s.visible = v;
            return s;
        },
        setPosition(x, y) {
            s.x = x;
            s.y = y;
            return s;
        },
        setRotation(r) {
            s.rotation = r;
            return s;
        }
    };
    return s;
}

test('heroLegGait wall renderOffset tail: упор в периметр (simPos и self.x стоят) — остаточный хвост renderOffset не шагает ногами', () => {
    // E2E scenario pressed against the left perimeter: server self.x = 158 and predictor.simPos.x = 158 are stationary,
    // while residual renderOffset decays/is replenished by reconcile within ~1.5..5.5 px, producing 20–45 px/s trends over 0.15 s.
    for (const rotation of [0, Math.PI, 0.6]) {
        const st = createHeroLegGaitState();
        const dt = 1 / 60;
        const sL = makeLegSpriteMock(),
            sR = makeLegSpriteMock();
        let roX = 4.2;
        let prevL: Point | null = null,
            prevR: Point | null = null,
            maxDriftAfterStab = 0;
        const totalFrames = Math.round(2.2 * 60);
        const startFrame = Math.round(0.65 * 60); // 450 ms wait + 200 ms E2E stabilization
        for (let k = 0; k <= totalFrames; k++) {
            // Alternate exp(-dt/0.08) decay between reconcile “snapshots” (every 2 frames) with a renderOffset boost on snapshots.
            const isSnapshotFrame = k % 2 === 0;
            if (isSnapshotFrame) {
                // reconcile pulls simPos into the wall and back, visually leaving a small residual renderOffset
                roX = Math.max(1.3, roX * 0.72) + 1.15;
            } else {
                roX *= Math.exp(-dt / 0.08);
            }
            roX = Math.max(1.2, Math.min(5.6, roX));
            const x = 158 + roX;
            const p = stepHeroLegGait(st, { x, y: 1100, rotation, teleportSeq: 1, dtSec: dt, gait: 'idle' });
            applyHeroLegsPose(sL, sR, p.legs);
            assert.equal(sL.scaleX, 1);
            assert.equal(sR.scaleX, 1);
            if (k >= startFrame) {
                assert.equal(
                    st.idleDirect,
                    false,
                    `у стены на хвосте renderOffset idleDirect не должен включаться (k=${k})`
                );
                if (prevL && prevR) {
                    const dL = Math.hypot(sL.x - prevL.x, sL.y - prevL.y);
                    const dR = Math.hypot(sR.x - prevR.x, sR.y - prevR.y);
                    maxDriftAfterStab = Math.max(maxDriftAfterStab, dL, dR);
                    assert.ok(dL < 0.05 && dR < 0.05, `дрейф пяток у стены < 0.05 (k=${k}: ${dL}, ${dR})`);
                }
            }
            prevL = { x: sL.x, y: sL.y };
            prevR = { x: sR.x, y: sR.y };
        }
        assert.equal(
            maxDriftAfterStab,
            0,
            `после стабилизации у стены footWorld стоит абсолютно точно (факт ${maxDriftAfterStab})`
        );
    }
});

test('heroLegGait: чистый модуль без Phaser и top-down параметры ног героя', () => {
    const src = fs.readFileSync(new URL('../../../src/player/heroLegGait.ts', import.meta.url), 'utf8');
    assert.ok(!/from\s+['"]phaser['"]/.test(src), 'heroLegGait не импортирует Phaser');
    assert.deepEqual(HERO_LEG_WALK_GAIT, {
        strideHalf: 18,
        fxOffset: 48,
        fyStance: 12,
        footLength: 57,
        splayBoost: 2,
        liftScaleAmp: 0
    });
    assert.equal(HERO_LEG_RUN_GAIT.strideHalf, 24);
    assert.equal(HERO_LEG_RUN_GAIT.fxOffset, 48);
    assert.equal(HERO_LEG_RUN_GAIT.footLength, 57);
    assert.deepEqual(HERO_LEG_GAIT_TUNE, {
        hipX: -22,
        hipAbsY: 12,
        minScale: 0.5,
        maxScale: 1.4,
        headingTurnRate: 12,
        swingMaxStepSpeed: 1800,
        maxAnchorSpeed: 900
    });
    assert.equal(HERO_LEG_RUN_ENTER_SPEED, 400);
    assert.equal(HERO_LEG_RUN_EXIT_SPEED, 350);
    assert.equal(HERO_LEG_RUN_MAX_SPEED, 900);
    assert.equal(walkMod.classifyMoveGait(Math.PI, 'idle'), 'back');
});

test('heroLegGait top-down: стопа (fxOffset) впереди бедра вдоль хода', () => {
    assert.ok(
        HERO_LEG_WALK_GAIT.fxOffset > 0,
        `fxOffset должен быть > 0 (нога вперёд), получено ${HERO_LEG_WALK_GAIT.fxOffset}`
    );
});

test('heroLegGait top-down трансформ: постоянный scaleX=scaleY=1 без резины и носок вперёд по ходу', () => {
    for (const speed of [300, 540]) {
        const st = createHeroLegGaitState();
        const dt = 1 / 60;
        const sL = makeLegSpriteMock(),
            sR = makeLegSpriteMock();
        for (let k = 0; k <= 180; k++) {
            const p = stepHeroLegGait(st, {
                x: 3000 + (speed * k) / 60,
                y: 3000,
                rotation: 0,
                teleportSeq: 1,
                dtSec: dt,
                gait: 'fwd'
            });
            applyHeroLegsPose(sL, sR, p.legs);
            if (k < 60) continue;
            for (let i = 0; i < 2; i++) {
                const s = i === 0 ? sL : sR;
                const leg = p.legs[i];
                assert.ok(
                    s.scaleX === 1 && s.scaleY === 1,
                    `speed=${speed} k=${k} нога ${i}: scaleX=${s.scaleX}, scaleY=${s.scaleY} (ожидается постоянный 1)`
                );
                assert.ok(
                    Math.hypot(s.x - leg.footWorld.x, s.y - leg.footWorld.y) < 1e-7,
                    'origin спрайта стоит на footWorld'
                );
                const toe = spritePixelToWorld(s, 1, 14);
                const end = spritePixelToWorld(s, 66, 14);
                const toeDir = Math.atan2(toe.y - end.y, toe.x - end.x);
                assert.ok(
                    angleDiffAbs(toeDir, p.legHeading) < 0.6,
                    `speed=${speed} k=${k} нога ${i}: toeDir относительно курса ног = ${angleDiffAbs(toeDir, p.legHeading)} рад`
                );
            }
        }
    }
});

test('heroLegGait: прямая 300/540 fwd и back — 50/68 посадок, non-slip, scale=1 и носок вперёд без пятания', () => {
    // Actual retained-pair minima across all worldDir/back: 300 → [310, 130, 70], 540 → [292, 112, 52] (threshold ~0.97×).
    const heldMin: Record<number, [number, number, number]> = {
        300: [300, 126, 67],
        540: [283, 108, 50]
    };
    const expectedEntries: Record<number, number> = { 300: 50, 540: 68 };

    for (const speed of [300, 540]) {
        for (const worldDir of [1, -1]) {
            for (const back of [false, true]) {
                for (const Hz of [60, 30, 20]) {
                    const label = `speed=${speed} worldDir=${worldDir} back=${back} Hz=${Hz}`;
                    const st: HeroLegState = createHeroLegGaitState();
                    const dt = 1 / Hz;
                    const n = 6 * Hz;
                    const poses: HeroLegPoseResult[] = [];
                    const travelUnit: Point = { x: worldDir, y: 0 };
                    const rotation = back ? (worldDir === 1 ? Math.PI : 0) : worldDir === 1 ? 0 : Math.PI;
                    const gait: HeroGait = back ? 'back' : 'fwd';

                    for (let k = 0; k <= n; k++) {
                        const x = 3000 + worldDir * ((speed * k) / Hz);
                        poses.push(
                            stepHeroLegGait(st, {
                                x,
                                y: 3000,
                                rotation,
                                teleportSeq: 1,
                                dtSec: dt,
                                gait
                            })
                        );
                    }

                    // First frame resets with heading rotation; no subsequent teleports/releases/failures.
                    assert.equal(poses[0].teleportedThisFrame, true, `${label}: первый кадр — reset`);
                    assert.ok(
                        angleDiffAbs(poses[0].legHeading, rotation) < 1e-9,
                        `${label}: стартовый курс = rotation`
                    );
                    for (let k = 1; k <= n; k++) {
                        assert.equal(poses[k].teleportedThisFrame, false, `${label}: нет reset на k=${k}`);
                        assert.equal(poses[k].forcedRelease, false, `${label}: нет forcedRelease на k=${k}`);
                    }

                    let stanceEnteredTotal = 0;
                    let phaseEntryTotal = 0;
                    let heldPairsTotal = 0;
                    for (let i = 0; i < 2; i++) {
                        let enteredByFlag = 0;
                        let enteredByPhase = 0;
                        let legHeldPairs = 0;
                        let bestWindowIntervals = 0;
                        let curWindowIntervals = 0;
                        let prevU = (((poses[0].phaseCycles + i / 2) % 1) + 1) % 1;
                        for (let k = 1; k <= n; k++) {
                            const p = poses[k];
                            const u = (((p.phaseCycles + i / 2) % 1) + 1) % 1;
                            const phaseEntered = prevU >= 0.5 && u < 0.5;
                            if (phaseEntered) {
                                enteredByPhase++;
                                assert.equal(
                                    p.stanceEntered[i],
                                    true,
                                    `${label}: фазовый вход мах→стойка ноги ${i} на k=${k} даёт stanceEntered`
                                );
                                assert.equal(p.legs[i].inStance, true);
                                assert.equal(p.legs[i].anchored, true);
                                // At landing the foot lands AHEAD of the hip along leg heading and within the reach corridor (non-slip below).
                                const hx = p.legs[i].hipWorld.x,
                                    hy = p.legs[i].hipWorld.y;
                                const fxOff = p.legs[i].footWorld.x - hx,
                                    fyOff = p.legs[i].footWorld.y - hy;
                                const fwdProj = fxOff * Math.cos(p.legHeading) + fyOff * Math.sin(p.legHeading);
                                assert.ok(
                                    fwdProj > 0,
                                    `${label}: при захвате стопа впереди бедра по курсу ног (${fwdProj})`
                                );
                                const reach = Math.hypot(fxOff, fyOff),
                                    L = HERO_LEG_WALK_GAIT.footLength;
                                assert.ok(
                                    reach >= HERO_LEG_GAIT_TUNE.minScale * L - 1e-6 &&
                                        reach <= HERO_LEG_GAIT_TUNE.maxScale * L + 1e-6,
                                    `${label}: точка захвата в reach-коридоре (${reach})`
                                );
                            } else {
                                assert.equal(
                                    p.stanceEntered[i],
                                    false,
                                    `${label}: stanceEntered вне фазового входа на k=${k}`
                                );
                            }
                            if (p.stanceEntered[i]) enteredByFlag++;

                            const fNow = p.legs[i].footWorld;
                            const fPrev = poses[k - 1].legs[i].footWorld;
                            const df = sub2(fNow, fPrev);
                            const along = dot2(df, travelUnit);
                            assert.ok(along >= -1e-7, `${label}: стопа ноги ${i} пятится на k=${k}: along=${along}`);

                            if (p.legs[i].inStance && poses[k - 1].legs[i].inStance) {
                                assert.ok(
                                    norm2(df) < 1e-7,
                                    `${label}: сдвиг внутри стойки ноги ${i} на k=${k}: ${norm2(df)}`
                                );
                                legHeldPairs++;
                            }
                            if (norm2(df) < 1e-7) {
                                curWindowIntervals++;
                                bestWindowIntervals = Math.max(bestWindowIntervals, curWindowIntervals);
                            } else {
                                curWindowIntervals = 0;
                            }
                            prevU = u;
                        }
                        assert.equal(
                            enteredByFlag,
                            enteredByPhase,
                            `${label}: входы по фазе и stanceEntered совпадают (нога ${i})`
                        );
                        // Each leg holds stance from entry to last contact (<1e-7), measured from the entry point.
                        for (let k = 1; k <= n; k++) {
                            if (!poses[k].stanceEntered[i]) continue;
                            const ref = poses[k].legs[i].footWorld;
                            for (let m = k + 1; m <= n && poses[m].legs[i].inStance; m++) {
                                assert.ok(
                                    Math.hypot(
                                        poses[m].legs[i].footWorld.x - ref.x,
                                        poses[m].legs[i].footWorld.y - ref.y
                                    ) < 1e-7,
                                    `${label}: дрейф от точки посадки ноги ${i} до m=${m} (вход k=${k})`
                                );
                            }
                        }
                        stanceEnteredTotal += enteredByFlag;
                        phaseEntryTotal += enteredByPhase;
                        heldPairsTotal += legHeldPairs;
                        if (speed === 300 && Hz === 60) {
                            assert.ok(
                                bestWindowIntervals >= 3,
                                `${label}: окно ≥3 интервалов у ноги ${i} (есть ${bestWindowIntervals})`
                            );
                        }

                        // Constant scale 1 (no stretching), origin at footWorld, axis toward hip, toe forward along leg heading.
                        for (let k = 0; k <= n; k += 1) {
                            const sL = makeLegSpriteMock(),
                                sR = makeLegSpriteMock();
                            applyHeroLegsPose(sL, sR, poses[k].legs);
                            const s = i === 0 ? sL : sR;
                            const leg: BipedLegPose = poses[k].legs[i];
                            assert.ok(s.visible);
                            assert.equal(s.scaleX, 1, `${label}: scaleX всегда 1`);
                            assert.equal(s.scaleY, 1, `${label}: scaleY всегда 1`);
                            const heel = spritePixelToWorld(s, 9, 14);
                            assert.ok(Math.hypot(heel.x - leg.footWorld.x, heel.y - leg.footWorld.y) < 1e-7);
                            assert.ok(Math.hypot(s.x - leg.footWorld.x, s.y - leg.footWorld.y) < 1e-7);
                            assert.ok(
                                angleDiffAbs(
                                    s.rotation,
                                    Math.atan2(leg.hipWorld.y - leg.footWorld.y, leg.hipWorld.x - leg.footWorld.x)
                                ) < 1e-9,
                                `${label}: ось спрайта направлена от опоры к бедру`
                            );
                            if (k >= 30) {
                                const toe = spritePixelToWorld(s, 1, 14);
                                const end = spritePixelToWorld(s, 66, 14);
                                const toeDir = Math.atan2(toe.y - end.y, toe.x - end.x);
                                assert.ok(
                                    angleDiffAbs(toeDir, poses[k].legHeading) < 0.6,
                                    `${label}: носок направлен вперёд вдоль курса ног (${angleDiffAbs(toeDir, poses[k].legHeading)})`
                                );
                            }
                        }
                    }
                    assert.equal(stanceEnteredTotal, expectedEntries[speed], `${label}: успешных постановок`);
                    assert.equal(phaseEntryTotal, expectedEntries[speed], `${label}: фазовых входов мах→стойка`);
                    const hzIdx = Hz === 60 ? 0 : Hz === 30 ? 1 : 2;
                    assert.ok(
                        heldPairsTotal >= heldMin[speed][hzIdx],
                        `${label}: удержанных пар ${heldPairsTotal} < ${heldMin[speed][hzIdx]}`
                    );
                }
            }
        }
    }
});

// Actual alpha mask of the 'hero' frame: lossless PNG fixture of the exact crop (see fixtures/README.md), frame coordinates from
// hero.atlas (checked against hero.json). Pixels are read in pure JS (readPngRgba with node:zlib) without external utilities.
const HERO_ALPHA = (() => {
    const atlasPath = fileURLToPath(new URL('../../../tools/atlases/texture/hero.atlas', import.meta.url));
    const atlasText = fs.readFileSync(atlasPath, 'utf8');
    const m = /(?:^|\n)hero\n([\s\S]*?)(?:\n\s*\n|$)/.exec(atlasText);
    assert.ok(m, 'кадр hero найден в hero.atlas');
    const block = m[1];
    assert.ok(/rotate: false/.test(block), 'кадр hero не повёрнут в атласе');
    const xy = /xy: (\d+), (\d+)/.exec(block);
    const sz = /size: (\d+), (\d+)/.exec(block);
    const off = /offset: (\d+), (\d+)/.exec(block);
    assert.ok(xy && sz && off, 'поля xy/size/offset кадра hero присутствуют');
    assert.deepEqual(off.slice(1).map(Number), [0, 0], 'offset кадра hero = (0, 0)');
    const fx = Number(xy[1]),
        fy = Number(xy[2]),
        fw = Number(sz[1]),
        fh = Number(sz[2]);
    assert.deepEqual([fw, fh], [212, 152], 'размер кадра hero 212×152');
    const heroJson = JSON.parse(
        fs.readFileSync(fileURLToPath(new URL('../../../public/assets/texture/hero.json', import.meta.url)), 'utf8')
    ) as { frames: Record<string, { frame: { x: number; y: number; w: number; h: number } }> };
    const jf = heroJson.frames.hero.frame;
    assert.deepEqual(
        [jf.x, jf.y, jf.w, jf.h],
        [fx, fy, fw, fh],
        'прямоугольник hero в hero.atlas и hero.json совпадает'
    );

    const fixturePath = fileURLToPath(new URL('./fixtures/hero-torso-frame.png', import.meta.url));
    const png = readPngRgba(fixturePath);
    assert.deepEqual([png.width, png.height], [fw, fh], 'размер PNG-фикстуры кадра hero совпадает с кропом атласа');
    assert.ok(Buffer.isBuffer(png.rgba) && png.rgba.length === fw * fh * 4, 'RGBA буфер ровно 212×152×4');
    return { rgba: png.rgba, w: fw, h: fh };
})();

type TorsoTransform = {
    x: number;
    y: number;
    rotation: number;
    scaleX: number;
    scaleY: number;
    originX: number;
    originY: number;
};

function torsoAlphaAtWorld(base: TorsoTransform, wx: number, wy: number): number {
    const dx = wx - base.x,
        dy = wy - base.y;
    const c = Math.cos(base.rotation),
        s = Math.sin(base.rotation);
    const lx = (dx * c + dy * s) / base.scaleX,
        ly = (-dx * s + dy * c) / base.scaleY;
    const px = Math.round(base.originX * HERO_ALPHA.w + lx),
        py = Math.round(base.originY * HERO_ALPHA.h + ly);
    if (px < 0 || py < 0 || px >= HERO_ALPHA.w || py >= HERO_ALPHA.h) return 0;
    return HERO_ALPHA.rgba[(py * HERO_ALPHA.w + px) * 4 + 3];
}

function torsoMaskContains(base: TorsoTransform, wx: number, wy: number): boolean {
    return torsoAlphaAtWorld(base, wx, wy) >= 128;
}

function inRoundRect(x: number, y: number, rx: number, ry: number, rw: number, rh: number, r: number): boolean {
    if (x < rx || x > rx + rw || y < ry || y > ry + rh) return false;
    const cx = Math.max(rx + r, Math.min(rx + rw - r, x));
    const cy = Math.max(ry + r, Math.min(ry + rh - r, y));
    return Math.hypot(x - cx, y - cy) <= r;
}

const BOOT_PTS: Point[] = [];
const PANTS_PTS: Point[] = [];
for (let y = 0.5; y < LEG_H; y += 1) {
    for (let x = 0.5; x < LEG_W; x += 1) {
        if (inRoundRect(x, y, 1, 4, 31, 20, 9)) BOOT_PTS.push({ x, y });
        if (inRoundRect(x, y, 18, 2, 48, 24, 11)) PANTS_PTS.push({ x, y });
    }
}

type RigLayerMock = TorsoTransform & {
    frame: { name: string };
    visible: boolean;
    setFrame(name: string): RigLayerMock;
    setOrigin(x: number, y: number): RigLayerMock;
    setPosition(x: number, y: number): RigLayerMock;
    setRotation(r: number): RigLayerMock;
    setVisible(v: boolean): RigLayerMock;
};

function makeRigLayerMock(name: string): RigLayerMock {
    const s: RigLayerMock = {
        frame: { name },
        originX: 0.5,
        originY: 0.5,
        x: 0,
        y: 0,
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
        visible: true,
        setFrame(n) {
            s.frame = { name: n };
            return s;
        },
        setOrigin(x, y) {
            s.originX = x;
            s.originY = y;
            return s;
        },
        setPosition(x, y) {
            s.x = x;
            s.y = y;
            return s;
        },
        setRotation(r) {
            s.rotation = r;
            return s;
        },
        setVisible(v) {
            s.visible = v;
            return s;
        }
    };
    return s;
}

function makeRigMock() {
    return {
        base: makeRigLayerMock('hero'),
        weapon: makeRigLayerMock('weapon_rifle'),
        armU: makeRigLayerMock('hero_arm_u'),
        armB: makeRigLayerMock('hero_arm_b'),
        gloves: makeRigLayerMock('hero_gloves'),
        legL: makeRigLayerMock('leg'),
        legR: makeRigLayerMock('leg')
    };
}

test('heroLegGait IV.4 top-down: ноги под торсом, в покое почти не видны, в движении короткие кончики без разлёта и scale=1', (t) => {
    const { HERO_ORIGIN } = heroFrameMod;
    const modes: Array<{
        name: string;
        gait: HeroGait;
        dx: number;
        dy: number;
        rot: number;
        kind: 'motion' | 'idle' | 'spin';
    }> = [
        { name: 'fwd', gait: 'fwd', dx: 5, dy: 0, rot: 0, kind: 'motion' },
        { name: 'back', gait: 'back', dx: 5, dy: 0, rot: Math.PI, kind: 'motion' },
        { name: 'strafeUp', gait: 'strafeUp', dx: 0, dy: -5, rot: 0, kind: 'motion' },
        { name: 'strafeDown', gait: 'strafeDown', dx: 0, dy: 5, rot: 0, kind: 'motion' },
        { name: 'idle', gait: 'idle', dx: 0, dy: 0, rot: 0, kind: 'idle' },
        { name: 'spin4pi', gait: 'idle', dx: 0, dy: 0, rot: 0, kind: 'spin' }
    ];
    // Full leg-frame silhouette (shin ∪ trouser leg) using the same grid points as BOOT_PTS/PANTS_PTS.
    const ALL_LEG_PTS: Point[] = [];
    for (let y = 0.5; y < LEG_H; y += 1) {
        for (let x = 0.5; x < LEG_W; x += 1) {
            if (inRoundRect(x, y, 1, 4, 31, 20, 9) || inRoundRect(x, y, 18, 2, 48, 24, 11)) ALL_LEG_PTS.push({ x, y });
        }
    }
    const report: string[] = [];
    for (const m of modes) {
        const st = createHeroLegGaitState();
        const rig = makeRigMock();
        const samples: Array<{ pose: HeroLegPoseResult; x: number; y: number; rot: number }> = [];
        const startAt = m.kind === 'spin' ? 1 : m.kind === 'idle' ? 120 : 60;
        const totalSteps = startAt + 99;
        for (let k = 0; k <= totalSteps; k++) {
            const x = 3000 + m.dx * k,
                y = 3000 + m.dy * k;
            const rot = m.kind === 'spin' ? (4 * Math.PI * k) / 100 : m.rot;
            const pose = stepHeroLegGait(st, { x, y, rotation: rot, dtSec: 1 / 60, teleportSeq: 1, gait: m.gait });
            assert.equal(pose.teleportedThisFrame, k === 0, `spin/ход: reset только на первом кадре (k=${k})`);
            if (k >= startAt) {
                samples.push({ pose, x, y, rot });
            }
        }
        assert.equal(samples.length, 100, `${m.name}: ровно 100 фаз`);

        const applyRealRig = (s: { pose: HeroLegPoseResult; x: number; y: number; rot: number }): void => {
            const pose = s.pose;
            const rigPose = rigMod.computeRigPose({
                gait: m.gait,
                phase: (((pose.phaseCycles % 1) + 1) % 1) * Math.PI * 2,
                speedNorm: m.gait === 'idle' ? 0 : 1,
                isDead: false,
                weaponId: 'rifle'
            });
            rigMod.applyRigPose(rig as unknown as Parameters<typeof rigMod.applyRigPose>[0], {
                x: s.x,
                y: s.y,
                angle: s.rot,
                isDead: false,
                skinVariant: 0,
                weaponId: 'rifle',
                pose: rigPose
            });
            applyHeroLegsPose(rig.legL, rig.legR, pose.legs);
        };

        applyRealRig(samples[0]);
        const firstPose = samples[0].pose;
        const firstLeg = samples[0].pose.legs[0];
        const firstFoot = { x: firstLeg.footWorld.x, y: firstLeg.footWorld.y };
        const firstFootR = { x: firstPose.legs[1].footWorld.x, y: firstPose.legs[1].footWorld.y };
        const firstAngleL = rig.legL.rotation;
        const firstAngleR = rig.legR.rotation;
        const firstPhase = firstPose.phaseCycles;
        const firstHeading = firstPose.legHeading;

        let bootVisL = 0,
            bootVisR = 0,
            pantsVisSum = 0,
            legOutSum = 0,
            hipOverlapSum = 0,
            hipInsideOpaque = 0;
        let minFrameHipOverlap = Infinity,
            minBootCenterSep = Infinity;
        for (let idx = 0; idx < samples.length; idx++) {
            const { pose } = samples[idx];
            applyRealRig(samples[idx]);
            const sL = rig.legL,
                sR = rig.legR;
            assert.equal(rig.base.frame.name, 'hero');
            assert.ok(Math.abs(rig.base.originX - HERO_ORIGIN.x) < 1e-12, 'реальный originX торса = HERO_ORIGIN.x');
            assert.ok(Math.abs(rig.base.originY - HERO_ORIGIN.y) < 1e-12, 'реальный originY торса = HERO_ORIGIN.y');
            assert.ok(Math.abs(sL.originX - LEG_ORIGIN_X) < 1e-12 && Math.abs(sL.originY - LEG_ORIGIN_Y) < 1e-12);
            for (let li = 0; li < 2; li++) {
                const leg = pose.legs[li];
                const s = li === 0 ? sL : sR;
                assert.ok(s.visible, `${m.name}: нога видима`);
                assert.equal(s.scaleX, 1, `${m.name}: постоянный scaleX = 1 без растягивания`);
                assert.equal(s.scaleY, 1, `${m.name}: постоянный scaleY = 1`);
                const heel = spritePixelToWorld(s, 9, 14);
                assert.ok(
                    Math.hypot(heel.x - leg.footWorld.x, heel.y - leg.footWorld.y) < 1e-7 &&
                        Math.hypot(s.x - leg.footWorld.x, s.y - leg.footWorld.y) < 1e-7,
                    `${m.name}: origin (9,14) на мировой опоре footWorld`
                );
                assert.ok(
                    angleDiffAbs(
                        s.rotation,
                        Math.atan2(leg.hipWorld.y - leg.footWorld.y, leg.hipWorld.x - leg.footWorld.x)
                    ) < 1e-9,
                    `${m.name}: спрайт повёрнут от опоры к бедру`
                );
                // Actual torso mask: hip lies in opaque pixels of the real hero frame at actual base.rotation.
                assert.ok(
                    torsoMaskContains(rig.base, leg.hipWorld.x, leg.hipWorld.y),
                    `${m.name}: бедро в непрозрачной маске реального торса (alpha=${torsoAlphaAtWorld(rig.base, leg.hipWorld.x, leg.hipWorld.y)})`
                );
                hipInsideOpaque += torsoMaskContains(rig.base, leg.hipWorld.x, leg.hipWorld.y) ? 1 : 0;

                let bVis = 0;
                for (const bp of BOOT_PTS) {
                    const w = spritePixelToWorld(s, bp.x, bp.y);
                    if (!torsoMaskContains(rig.base, w.x, w.y)) bVis++;
                }
                let pVis = 0,
                    lOut = 0,
                    hipOverlap = 0,
                    hipZone = 0;
                for (const pp of PANTS_PTS) {
                    const w = spritePixelToWorld(s, pp.x, pp.y);
                    if (!torsoMaskContains(rig.base, w.x, w.y)) pVis++;
                    // Sprite hip region around hipWorld (at scale=1 the end (66,14) is not rigidly attached to hipWorld).
                    if (Math.hypot(w.x - leg.hipWorld.x, w.y - leg.hipWorld.y) <= 20) {
                        hipZone++;
                        if (torsoMaskContains(rig.base, w.x, w.y)) hipOverlap++;
                    }
                }
                for (const ap of ALL_LEG_PTS) {
                    const w = spritePixelToWorld(s, ap.x, ap.y);
                    if (!torsoMaskContains(rig.base, w.x, w.y)) lOut++;
                }
                assert.ok(hipZone >= 20, `${m.name}: бедренная зона спрайта непустая (${hipZone} точек)`);
                hipOverlapSum += hipOverlap / hipZone;
                minFrameHipOverlap = Math.min(minFrameHipOverlap, hipOverlap / hipZone);
                if (li === 0) bootVisL += bVis / BOOT_PTS.length;
                else bootVisR += bVis / BOOT_PTS.length;
                pantsVisSum += pVis / PANTS_PTS.length;
                legOutSum += lOut / ALL_LEG_PTS.length;
            }
            const bootCenterL = spritePixelToWorld(sL, 16, 14);
            const bootCenterR = spritePixelToWorld(sR, 16, 14);
            minBootCenterSep = Math.min(
                minBootCenterSep,
                Math.hypot(bootCenterL.x - bootCenterR.x, bootCenterL.y - bootCenterR.y)
            );

            if (m.kind === 'spin') {
                // Rotate 4π in place: phase, leg heading, world anchors and sprite angles all remain unchanged.
                assert.ok(Math.abs(pose.phaseCycles - firstPhase) < 1e-12);
                assert.ok(angleDiffAbs(pose.legHeading, firstHeading) < 1e-12);
                assert.ok(Math.hypot(sL.x - firstFoot.x, sL.y - firstFoot.y) < 1e-12);
                assert.ok(angleDiffAbs(sL.rotation, firstAngleL) < 1e-12);
                assert.ok(Math.hypot(sR.x - firstFootR.x, sR.y - firstFootR.y) < 1e-12);
                assert.ok(angleDiffAbs(sR.rotation, firstAngleR) < 1e-12);
            }
        }
        const meanBootL = bootVisL / samples.length,
            meanBootR = bootVisR / samples.length,
            meanPants = pantsVisSum / (2 * samples.length),
            meanLegOutside = legOutSum / (2 * samples.length),
            meanHipOverlap = hipOverlapSum / (2 * samples.length);
        assert.equal(
            hipInsideOpaque,
            2 * samples.length,
            `${m.name}: hipWorld в непрозрачных пикселях торса на 100% фаз`
        );
        assert.ok(
            meanHipOverlap >= 0.85,
            `${m.name}: среднее перекрытие ткани у бедра торсом >= 0.85 (факт ${meanHipOverlap.toFixed(4)})`
        );
        assert.ok(meanPants < 0.1, `${m.name}: штанина почти вся под торсом (снаружи ${meanPants.toFixed(4)} < 0.1)`);
        if (m.kind === 'motion') {
            // While walking/strafing, only a small portion of the toes protrudes beyond the torso silhouette, not a wide “wing”.
            assert.ok(
                meanLegOutside < 0.2,
                `${m.name}: средняя доля пикселей ног вне торса мала (${meanLegOutside.toFixed(4)} < 0.2)`
            );
        } else if (m.kind === 'idle') {
            // Pure rest against the torso alpha mask alone (no arms/weapon): only a tiny edge protrudes (<5%).
            assert.ok(
                meanLegOutside < 0.05 && meanPants < 0.02,
                `idle: ноги укрыты торсом (legOut=${meanLegOutside.toFixed(4)} < 0.05, pantsOut=${meanPants.toFixed(4)} < 0.02)`
            );
        }
        assert.ok(minBootCenterSep > 40, `${m.name}: берцы двух ног разнесены (${minBootCenterSep})`);
        report.push(
            `${m.name}: bootVisL=${meanBootL.toFixed(4)} bootVisR=${meanBootR.toFixed(4)} legOutT=${meanLegOutside.toFixed(4)} pantsOutT=${meanPants.toFixed(4)} meanHipOverlap=${meanHipOverlap.toFixed(4)} minFrameHipOverlap=${minFrameHipOverlap.toFixed(4)} hipInOpaque=${hipInsideOpaque}/${2 * samples.length} minBootCenterSep=${minBootCenterSep.toFixed(2)}`
        );
    }
    for (const line of report) t.diagnostic(line);
});

test('heroLegGait: стрейф вверх/вниз, fwd→back без сброса фазы, idle со сдвигом от коррекции', () => {
    // Strafe: leg heading follows actual path, step along path, p=dot(F−body,d) anticorrelates, std(p)>std(q)+1.5.
    for (const [gait, travelAngle, d] of [
        ['strafeUp', -Math.PI / 2, { x: 0, y: -1 }],
        ['strafeDown', Math.PI / 2, { x: 0, y: 1 }]
    ] as const) {
        const st = createHeroLegGaitState();
        const rows: Array<{ body: Point; feet: Point[] }> = [];
        const dt = 1 / 60;
        const n = { x: -d.y, y: d.x };
        for (let k = 0; k <= 180; k++) {
            const x = 3000 + d.x * 5 * k,
                y = 3000 + d.y * 5 * k;
            const p = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait });
            assert.equal(p.back, false);
            if (k > 45)
                rows.push({ body: { x, y }, feet: p.legs.map((l) => ({ x: l.footWorld.x, y: l.footWorld.y })) });
        }
        const pL = rows.map((r) => dot2(sub2(r.feet[0], r.body), d));
        const pR = rows.map((r) => dot2(sub2(r.feet[1], r.body), d));
        const qL = rows.map((r) => dot2(sub2(r.feet[0], r.body), n));
        const qR = rows.map((r) => dot2(sub2(r.feet[1], r.body), n));
        assert.ok(corrOf(pL, pR) < -0.8, `${gait}: p_L и p_R в противофазе`);
        assert.ok(
            stdOf(pL) > stdOf(qL) + 1.5 && stdOf(pR) > stdOf(qR) + 1.5,
            `${gait}: шаг вдоль пути преобладает над боковым`
        );
        assert.ok(angleDiffAbs(st.biped.legHeading, travelAngle) < 1e-6, `${gait}: курс ног по фактическому пути`);
        for (let k = 1; k < rows.length; k++) {
            for (let i = 0; i < 2; i++) {
                const df = sub2(rows[k].feet[i], rows[k - 1].feet[i]);
                assert.ok(dot2(df, d) >= -1e-7, `${gait}: стопа не пятится против пути`);
            }
        }
    }

    // fwd → back on continuous +X path: no reset, phase increases monotonically, back flag changes, heading turns at rate ≤ 12 rad/s.
    {
        const st = createHeroLegGaitState();
        const dt = 1 / 60;
        let prevHeading = 0;
        let prevPhase = 0;
        for (let k = 0; k < 120; k++) {
            const back = k >= 50;
            const p = stepHeroLegGait(st, {
                x: 3000 + 5 * k,
                y: 3000,
                rotation: back ? Math.PI : 0,
                dtSec: dt,
                teleportSeq: 1,
                gait: back ? 'back' : 'fwd'
            });
            if (k > 0) {
                assert.equal(p.teleportedThisFrame, false, 'fwd→back не даёт телепорт-сброса');
                assert.ok(p.phaseCycles > prevPhase, 'фаза не обнуляется при смене fwd/back');
                assert.ok(
                    angleDiffAbs(p.legHeading, prevHeading) <= HERO_LEG_GAIT_TUNE.headingTurnRate * dt + 1e-9,
                    'курс поворачивается не быстрее headingTurnRate'
                );
            }
            assert.equal(p.back, back);
            prevPhase = p.phaseCycles;
            prevHeading = p.legHeading;
        }
        assert.ok(
            angleDiffAbs(st.biped.legHeading, canonicalAngle(Math.PI)) < 1e-6,
            'после поворота курс против пути при back'
        );
    }

    // idle with ≥20 px/s movement from server correction: leg gait selected via classifyMoveGait(rotation−travel, previousGait).
    {
        const st = createHeroLegGaitState();
        const dt = 1 / 60;
        for (let k = 0; k < 30; k++) {
            stepHeroLegGait(st, { x: 3000, y: 3000, rotation: Math.PI, dtSec: dt, teleportSeq: 1, gait: 'idle' });
        }
        let backFlag = false;
        for (let k = 0; k < 80; k++) {
            const p = stepHeroLegGait(st, {
                x: 3000 + 6 * k,
                y: 3000,
                rotation: Math.PI,
                dtSec: dt,
                teleportSeq: 1,
                gait: 'idle'
            });
            backFlag = p.back;
        }
        assert.equal(backFlag, true, 'idle + сдвиг вперёд (+X) при прицеле назад (π) даёт back для ног');
        // Micro-drift < 20 px/s during idle: engine rests and feet stay still.
        const restState = createHeroLegGaitState();
        stepHeroLegGait(restState, { x: 5000, y: 5000, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
        const before = restState.biped.footWorld.map((f) => ({ x: f.x, y: f.y }));
        for (let k = 1; k <= 20; k++) {
            const p = stepHeroLegGait(restState, {
                x: 5000 + k * 0.2,
                y: 5000,
                rotation: 0,
                dtSec: dt,
                teleportSeq: 1,
                gait: 'idle'
            });
            assert.equal(p.speed < 20, true);
        }
        assert.ok(
            Math.hypot(restState.biped.footWorld[0].x - before[0].x, restState.biped.footWorld[0].y - before[0].y) <
                1e-9
        );
    }
});

test('heroLegGait: гистерезис бега 400/350/900, 100 мс при 540, дэш 3000/250 мс и перенос 50/100/150 без шага', () => {
    // Hysteresis: 399 does not enter, 400 enters, 350 holds, 349 exits, 350 from off does not enter, 900 enters/holds.
    const st = createHeroLegGaitState();
    const dt = 1 / 64; // power of two: speed*dt is binary-exact, so dist/dt does not drift at the 400/350/900 thresholds
    let x = 3000;
    let prevPhase = 0;
    const runSpeedStep = (speed: number): HeroLegPoseResult => {
        x += speed * dt;
        const p = stepHeroLegGait(st, { x, y: 3000, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'fwd' });
        return p;
    };
    // Warm up walking at 300
    let p = runSpeedStep(0);
    prevPhase = p.phaseCycles;
    p = runSpeedStep(300);
    prevPhase = p.phaseCycles;
    assert.equal(p.running, false);
    for (const [speed, expected] of [
        [399, false],
        [400, true],
        [370, true],
        [350, true],
        [349, false],
        [350, false],
        [400, true],
        [900, true]
    ] as const) {
        const beforePhase = prevPhase;
        p = runSpeedStep(speed);
        assert.equal(p.running, expected, `speed=${speed} → running=${expected}`);
        assert.equal(p.teleportedThisFrame, false, `смена режима на ${speed} без reset`);
        const expectedDPhase =
            (speed * dt) / (4 * (expected ? HERO_LEG_RUN_GAIT.strideHalf : HERO_LEG_WALK_GAIT.strideHalf));
        assert.ok(
            Math.abs(p.phaseCycles - beforePhase - expectedDPhase) < 1e-9,
            `на смене режима ${speed} меняется только sh, фаза не обнуляется`
        );
        prevPhase = p.phaseCycles;
    }

    // Exactly 900 is a normal step (not dash: speed > maxAnchorSpeed is strict); >900 translates feet by (dx,dy) without phase advance.
    {
        const s = createHeroLegGaitState();
        const d = 1 / 60;
        let px = 1000;
        stepHeroLegGait(s, { x: px, y: 2000, rotation: 0, dtSec: d, teleportSeq: 1, gait: 'fwd' });
        px += 15; // 900 px/s
        const p900 = stepHeroLegGait(s, { x: px, y: 2000, rotation: 0, dtSec: d, teleportSeq: 1, gait: 'fwd' });
        assert.ok(p900.phaseCycles > 0.25 + 1e-6, 'ровно 900 px/s идёт через фазу шага, не dash');
        const phaseBefore = p900.phaseCycles;
        const headingBefore = p900.legHeading;
        const feetBefore = p900.legs.map((l) => ({ x: l.footWorld.x, y: l.footWorld.y }));
        px += 20; // 1200 px/s > 900
        const p1200 = stepHeroLegGait(s, { x: px, y: 2000, rotation: 0, dtSec: d, teleportSeq: 1, gait: 'fwd' });
        assert.equal(p1200.phaseCycles, phaseBefore, 'dash >900 не меняет фазу');
        assert.equal(p1200.legHeading, headingBefore, 'dash >900 не меняет курс ног');
        assert.equal(p1200.landed, false);
        assert.deepEqual(p1200.stanceEntered, [false, false]);
        assert.equal(p1200.teleportedThisFrame, false);
        assert.equal(p1200.speed, 1200);
        assert.equal(p1200.running, true, 'выше 900 running держит предыдущее состояние');
        p1200.legs.forEach((leg, i) => {
            assert.ok(
                Math.hypot(leg.footWorld.x - (feetBefore[i].x + 20), leg.footWorld.y - feetBefore[i].y) < 1e-9,
                'dash переносит стопу ровно на (dx, dy)'
            );
        });
    }

    // 100 ms at 540 is NOT a dash or reset: phase advances, speed 540, running=true.
    {
        const s = createHeroLegGaitState();
        stepHeroLegGait(s, { x: 2000, y: 2000, rotation: 0, dtSec: 0.05, teleportSeq: 1, gait: 'fwd' });
        const p0 = stepHeroLegGait(s, { x: 2027, y: 2000, rotation: 0, dtSec: 0.05, teleportSeq: 1, gait: 'fwd' });
        assert.equal(p0.running, true);
        const phase0 = p0.phaseCycles;
        const p1 = stepHeroLegGait(s, { x: 2027 + 54, y: 2000, rotation: 0, dtSec: 0.1, teleportSeq: 1, gait: 'fwd' });
        assert.equal(p1.teleportedThisFrame, false);
        assert.ok(p1.phaseCycles > phase0, '100 мс при 540 не dash — фаза растёт');
        assert.ok(Math.abs(p1.phaseCycles - (phase0 + 54 / (4 * HERO_LEG_RUN_GAIT.strideHalf))) < 1e-9);
        assert.ok(Math.abs(p1.speed - 540) < 1e-6);
    }

    // Dash at 3000 px/s for 250 ms (750 px at dt=0.25, not >0.25 and plausible), plus 50/100/150 translations per full frame.
    {
        const s = createHeroLegGaitState();
        stepHeroLegGait(s, { x: 1000, y: 1000, rotation: 0, dtSec: 1 / 60, teleportSeq: 1, gait: 'fwd' });
        stepHeroLegGait(s, { x: 1010, y: 1000, rotation: 0, dtSec: 1 / 60, teleportSeq: 1, gait: 'fwd' });
        const phase0 = s.biped.phaseCycles;
        const heading0 = s.biped.legHeading;
        const feet0 = s.biped.footWorld.map((f) => ({ x: f.x, y: f.y }));
        const pd = stepHeroLegGait(s, {
            x: s.biped.lastX + 750,
            y: 1000,
            rotation: 0,
            dtSec: 0.25,
            teleportSeq: 1,
            gait: 'fwd'
        });
        assert.equal(pd.teleportedThisFrame, false);
        assert.equal(pd.phaseCycles, phase0);
        assert.equal(pd.legHeading, heading0);
        assert.equal(pd.speed, 3000);
        assert.equal(pd.landed, false);
        pd.legs.forEach((l, i) =>
            assert.ok(Math.hypot(l.footWorld.x - (feet0[i].x + 750), l.footWorld.y - feet0[i].y) < 1e-9)
        );

        for (const Hz of [60, 30]) {
            const s2 = createHeroLegGaitState();
            let cx = 1000;
            const d2 = 1 / Hz;
            stepHeroLegGait(s2, { x: cx, y: 1000, rotation: 0, dtSec: d2, teleportSeq: 1, gait: 'fwd' });
            for (const shift of [50, 100, 150]) {
                const prevFeet = s2.biped.footWorld.map((f) => ({ x: f.x, y: f.y }));
                const ph = s2.biped.phaseCycles;
                const hd = s2.biped.legHeading;
                cx += shift;
                const pShift = stepHeroLegGait(s2, {
                    x: cx,
                    y: 1000,
                    rotation: 0,
                    dtSec: d2,
                    teleportSeq: 1,
                    gait: 'fwd'
                });
                assert.equal(pShift.teleportedThisFrame, false, `перенос ${shift} на ${Hz} Гц — не reset`);
                assert.equal(pShift.phaseCycles, ph, `перенос ${shift} на ${Hz} Гц — без фазы`);
                assert.equal(pShift.legHeading, hd);
                assert.equal(pShift.landed, false);
                assert.deepEqual(pShift.stanceEntered, [false, false]);
                pShift.legs.forEach((l, i) => {
                    assert.ok(
                        Math.hypot(l.footWorld.x - (prevFeet[i].x + shift), l.footWorld.y - prevFeet[i].y) < 1e-9,
                        `перенос стопы ровно на ${shift}`
                    );
                });
            }
        }
    }
});

test('heroLegGait: пауза, dt=0 без сдвига и со сдвигом, reset по seq/dt/скачку', () => {
    const dt = 1 / 60;
    const st = createHeroLegGaitState();
    for (let k = 0; k <= 40; k++) {
        stepHeroLegGait(st, { x: 2000 + 5 * k, y: 2000, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'fwd' });
    }
    const phaseWalk = st.biped.phaseCycles;
    const feetWalk = st.biped.footWorld.map((f) => ({ x: f.x, y: f.y }));
    // Pause (stationary position): phase frozen, feet stationary in world space, sprite angles unchanged.
    for (let k = 0; k < 30; k++) {
        const p = stepHeroLegGait(st, { x: 2200, y: 2000, rotation: 1.3 * k, dtSec: dt, teleportSeq: 1, gait: 'idle' });
        assert.equal(p.phaseCycles, phaseWalk);
        assert.equal(p.teleportedThisFrame, false);
        for (let i = 0; i < 2; i++) {
            assert.ok(Math.hypot(p.legs[i].footWorld.x - feetWalk[i].x, p.legs[i].footWorld.y - feetWalk[i].y) < 1e-9);
        }
    }
    // dt=0 without movement preserves pose and produces no edges.
    const feetPause = st.biped.footWorld.map((f) => ({ x: f.x, y: f.y }));
    const p0 = stepHeroLegGait(st, { x: 2200, y: 2000, rotation: 0.5, dtSec: 0, teleportSeq: 1, gait: 'idle' });
    assert.equal(p0.teleportedThisFrame, false);
    assert.equal(p0.phaseCycles, phaseWalk);
    assert.equal(p0.speed, 0);
    p0.legs.forEach((l, i) =>
        assert.ok(Math.hypot(l.footWorld.x - feetPause[i].x, l.footWorld.y - feetPause[i].y) < 1e-12)
    );
    const pNaN = stepHeroLegGait(st, {
        x: 2200,
        y: 2000,
        rotation: 0.5,
        dtSec: Number.NaN,
        teleportSeq: 1,
        gait: 'idle'
    });
    assert.equal(pNaN.teleportedThisFrame, false);

    // Resets: teleportSeq change, dt>0.25, jump > 4000*dt+200, dt=0 with movement: all teleportedThisFrame=true, phase .25, running=false, no edges.
    const resets: Array<{ x: number; dt: number; seq: number }> = [
        { x: 2201, dt, seq: 2 },
        { x: 2202, dt: 0.3, seq: 1 },
        { x: 2200 + 300, dt, seq: 1 },
        { x: 2200 + 10, dt: 0, seq: 1 }
    ];
    for (const r of resets) {
        const s = createHeroLegGaitState();
        for (let k = 0; k <= 30; k++) {
            stepHeroLegGait(s, { x: 2200 + k * 8, y: 2000, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'fwd' });
        }
        assert.equal(s.running, true, 'прогрев на 480 px/s включает бег');
        const lastX = s.biped.lastX;
        const targetX = r.seq !== 1 ? lastX + 1 : lastX + (r.x - 2200);
        const pr = stepHeroLegGait(s, {
            x: targetX,
            y: 2000,
            rotation: 0.7,
            dtSec: r.dt,
            teleportSeq: r.seq,
            gait: 'fwd'
        });
        assert.equal(pr.teleportedThisFrame, true, `reset должен сработать для ${JSON.stringify(r)}`);
        assert.equal(pr.phaseCycles, bipedMod.BIPED_REST_PHASE_U);
        assert.equal(pr.running, false, 'running сбрасывается при reset');
        assert.equal(pr.landed, false);
        assert.deepEqual(pr.stanceEntered, [false, false]);
        assert.equal(pr.speed, 0);
        assert.ok(angleDiffAbs(pr.legHeading, 0.7) < 1e-9, 'при reset курс ног = rotation');
        for (const leg of pr.legs) assert.ok(leg.scale >= 0.5 && leg.scale <= 1.4);
    }
});

test('heroLegGait: пилообразный renderOffset у стены в idle не шагает и не вращает пятки', () => {
    const dt = 1 / 60;
    const st = createHeroLegGaitState();
    stepHeroLegGait(st, { x: 158, y: 3000, rotation: 0.5, dtSec: dt, teleportSeq: 1, gait: 'idle' });
    const sL = makeLegSpriteMock(),
        sR = makeLegSpriteMock();
    let prevL: Point | null = null,
        prevR: Point | null = null,
        baseRotL = 0,
        baseRotR = 0;
    for (let k = 1; k <= 90; k++) {
        // renderOffset sawtooth ±3 px with a 3-frame period (instantaneous speed up to 180 px/s, net displacement over 0.2 s ≈ 0).
        const jitter = k % 3 === 0 ? 0 : k % 3 === 1 ? 3 : -3;
        const p = stepHeroLegGait(st, {
            x: 158 + jitter,
            y: 3000 + jitter * 0.3,
            rotation: 0.5,
            dtSec: dt,
            teleportSeq: 1,
            gait: 'idle'
        });
        applyHeroLegsPose(sL, sR, p.legs);
        if (k === 1) {
            baseRotL = sL.rotation;
            baseRotR = sR.rotation;
        }
        if (prevL !== null && prevR !== null) {
            assert.ok(Math.hypot(sL.x - prevL.x, sL.y - prevL.y) < 1e-12, `пила не двигает пятку legL (k=${k})`);
            assert.ok(Math.hypot(sR.x - prevR.x, sR.y - prevR.y) < 1e-12, `пила не двигает пятку legR (k=${k})`);
        }
        assert.ok(Math.abs(sL.rotation - baseRotL) < 1e-12, `пила не вращает legL (k=${k})`);
        assert.ok(Math.abs(sR.rotation - baseRotR) < 1e-12, `пила не вращает legR (k=${k})`);
        prevL = { x: sL.x, y: sL.y };
        prevR = { x: sR.x, y: sR.y };
    }
});

// Mocks for LocalHeroController integration (slot 0 and extra slots) and GameScene (remote humans and cleanup).
type FullSpriteMock = {
    active: boolean;
    visible: boolean;
    x: number;
    y: number;
    rotation: number;
    scaleX: number;
    scaleY: number;
    depth: number;
    alpha: number;
    originX: number;
    originY: number;
    frame: { name: string };
    setFrame(name: string): FullSpriteMock;
    setOrigin(x: number, y: number): FullSpriteMock;
    setPosition(x: number, y: number): FullSpriteMock;
    setRotation(r: number): FullSpriteMock;
    setScale(x: number, y?: number): FullSpriteMock;
    setDisplaySize(w: number, h: number): FullSpriteMock;
    setVisible(v: boolean): FullSpriteMock;
    setDepth(d: number): FullSpriteMock;
    setAlpha(a: number): FullSpriteMock;
    setName(): FullSpriteMock;
    setTint(): FullSpriteMock;
    clearTint(): FullSpriteMock;
    destroy(): void;
};

function makeFullSprite(initialFrame = 'hero'): FullSpriteMock {
    const s: FullSpriteMock = {
        active: true,
        visible: true,
        x: 0,
        y: 0,
        rotation: 0,
        scaleX: 1,
        scaleY: 1,
        depth: 0,
        alpha: 1,
        originX: 0.5,
        originY: 0.5,
        frame: { name: initialFrame },
        setFrame(name) {
            s.frame = { name };
            return s;
        },
        setOrigin(x, y) {
            s.originX = x;
            s.originY = y;
            return s;
        },
        setPosition(x, y) {
            s.x = x;
            s.y = y;
            return s;
        },
        setRotation(r) {
            s.rotation = r;
            return s;
        },
        setScale(x, y = x) {
            s.scaleX = x;
            s.scaleY = y;
            return s;
        },
        setDisplaySize(w, h) {
            s.scaleX = w / 212;
            s.scaleY = h / 152;
            return s;
        },
        setVisible(v) {
            s.visible = v;
            return s;
        },
        setDepth(d) {
            s.depth = d;
            return s;
        },
        setAlpha(a) {
            s.alpha = a;
            return s;
        },
        setName() {
            return s;
        },
        setTint() {
            return s;
        },
        clearTint() {
            return s;
        },
        destroy() {
            s.active = false;
        }
    };
    return s;
}

function makeControllerFixture() {
    let laserVisible = false;
    const graphics = {
        active: true,
        lineStyle: () => graphics,
        beginPath: () => graphics,
        moveTo: () => graphics,
        lineTo: () => graphics,
        strokePath: () => graphics,
        clear: () => graphics,
        setVisible(v: boolean) {
            laserVisible = v;
            return graphics;
        },
        setDepth: () => graphics,
        destroy() {}
    };
    const sprites: FullSpriteMock[] = [];
    const scene = {
        add: {
            sprite: (_x: number, _y: number, _key: string, frame?: string) => {
                const s = makeFullSprite(frame);
                sprites.push(s);
                return s;
            },
            graphics: () => graphics
        },
        textures: { exists: () => true },
        events: { once: () => {}, off: () => {} },
        time: { delayedCall: () => ({ remove: () => {} }) }
    };
    const ctrl = new ctrlMod.LocalHeroController(
        scene as unknown as ConstructorParameters<typeof ctrlMod.LocalHeroController>[0],
        1000,
        1000
    );
    return { ctrl, sprites, isLaserVisible: () => laserVisible };
}

test('LocalHeroController ноги: слот 0 и доп. слот независимы, legacy без dtSec, snapTo/resetPrediction, смерть/респавн и лазер', () => {
    const a = makeControllerFixture();
    const b = makeControllerFixture();
    try {
        a.ctrl.snapTo(2000, 2000);
        b.ctrl.snapTo(5000, 5000);
        a.ctrl.predictor.renderAngle = 0;
        b.ctrl.predictor.renderAngle = Math.PI;

        const optsA = { gait: 'fwd' as const, dtSec: 1 / 60, teleportSeq: 1 };
        const optsB = { gait: 'back' as const, dtSec: 1 / 60, teleportSeq: 1 };
        let aAnchorFrames = 0;
        let bStillCount = 0;
        const bFeet0: Point[] = [];
        for (let k = 0; k <= 120; k++) {
            const prevA = { x: a.ctrl.legL.x, y: a.ctrl.legL.y };
            a.ctrl.predictor.simPos.x = 2000 + 5 * k;
            b.ctrl.predictor.simPos.x = 5000;
            a.ctrl.updateVisual(true, false, [], true, undefined, optsA);
            b.ctrl.updateVisual(true, false, [], false, undefined, optsB);
            assert.equal(a.ctrl.sprite.x, 2000 + 5 * k);
            assert.equal(a.ctrl.sprite.scaleX, 1, 'торс не масштабируется позой ног');
            assert.equal(a.ctrl.legL.scaleX, 1);
            assert.equal(a.ctrl.legL.scaleY, 1);
            assert.ok(a.ctrl.legL.visible && a.ctrl.legR.visible);
            assert.equal(a.isLaserVisible(), true, 'лазер живого героя рисуется при гейте ног');
            if (k > 0 && Math.hypot(a.ctrl.legL.x - prevA.x, a.ctrl.legL.y - prevA.y) < 1e-7) aAnchorFrames++;
            if (k === 10) bFeet0.push({ x: b.ctrl.legL.x, y: b.ctrl.legL.y }, { x: b.ctrl.legR.x, y: b.ctrl.legR.y });
            if (k > 10) {
                const d0 = Math.hypot(b.ctrl.legL.x - bFeet0[0].x, b.ctrl.legL.y - bFeet0[0].y);
                const d1 = Math.hypot(b.ctrl.legR.x - bFeet0[1].x, b.ctrl.legR.y - bFeet0[1].y);
                if (d0 < 1e-9 && d1 < 1e-9) bStillCount++;
            }
        }
        assert.ok(aAnchorFrames > 20, `у слота A есть мировые опоры (${aAnchorFrames})`);
        assert.ok(bStillCount > 50, 'слот B на месте не дёргается от движения слота A (разные legGait)');
        assert.equal(b.isLaserVisible(), false);

        // Legacy without dtSec: applyRigPose pose is preserved and scaleX returns to 1.
        a.ctrl.updateVisual(true, false, [], true, undefined, { gait: 'fwd' });
        assert.equal(a.ctrl.legL.scaleX, 1);
        assert.equal(a.ctrl.legR.scaleX, 1);
        assert.equal(a.ctrl.legL.scaleY, 1);

        // snapTo moves hero far away: feet immediately appear near the new point without pulling an old anchor across the map.
        a.ctrl.snapTo(9000, 9000);
        a.ctrl.updateVisual(true, false, [], true, undefined, optsA);
        assert.ok(
            Math.hypot(a.ctrl.legL.x - 9000, a.ctrl.legL.y - 9000) < 120,
            `после snapTo пятка рядом с новым корпусом: ${a.ctrl.legL.x}, ${a.ctrl.legL.y}`
        );

        // resetPrediction also resets leg state.
        for (let k = 0; k < 20; k++) {
            a.ctrl.predictor.simPos.x += 5;
            a.ctrl.updateVisual(true, false, [], true, undefined, optsA);
        }
        a.ctrl.resetPrediction();
        a.ctrl.predictor.simPos.x = 6000;
        a.ctrl.predictor.simPos.y = 6000;
        a.ctrl.updateVisual(true, false, [], true, undefined, optsA);
        assert.ok(
            Math.hypot(a.ctrl.legL.x - 6000, a.ctrl.legL.y - 6000) < 120,
            'после resetPrediction ноги стартуют у тела'
        );

        // Death: legs hidden, hero_dead, leg gait inactive; respawn: legs visible again.
        a.ctrl.predictor.renderAngle = 0.4;
        a.ctrl.updateVisual(true, true, [], true, -0.72, optsA);
        assert.equal(a.ctrl.legL.visible, false);
        assert.equal(a.ctrl.legR.visible, false);
        assert.equal(a.ctrl.sprite.frame.name, 'hero_dead');
        assert.equal(a.isLaserVisible(), false);
        a.ctrl.updateVisual(true, false, [], true, -0.72, optsA);
        assert.ok(a.ctrl.legL.visible && a.ctrl.legR.visible, 'после респавна ноги снова рисуются');
        assert.equal(a.ctrl.sprite.frame.name, 'hero');
        assert.equal(a.isLaserVisible(), true);
    } finally {
        a.ctrl.destroy();
        b.ctrl.destroy();
    }
});

type RemoteInternals = {
    syncRemotePlayers(delta?: number, net?: unknown): unknown[];
    cleanupScene(): void;
    onNetworkWelcome(): void;
    remoteLegGaits: Map<string, HeroLegState>;
    remoteSprites: Map<string, FullSpriteMock>;
    remoteRigLayers: Map<string, { legL: FullSpriteMock; legR: FullSpriteMock }>;
};

function makeSceneForRemotes(remotesRef: {
    current: Array<{
        id: string;
        x: number;
        y: number;
        rotation: number;
        hp: number;
        isDead: boolean;
        teleportSeq: number;
    }>;
}) {
    const scene: Record<string, unknown> = {
        game: { events: { emit() {} } },
        events: { off() {} },
        sound: { removeByKey() {}, play: () => true },
        textures: { exists: () => true },
        add: {
            sprite: (x: number, y: number, _key: string, frame?: string) => {
                const s = makeFullSprite(frame);
                s.x = x;
                s.y = y;
                return s;
            }
        },
        localHero: { predictor: { visual: () => ({ x: 3000, y: 3000 }) }, resetPrediction() {}, destroy() {} },
        extraLocalSlots: [],
        effects: null,
        network: {
            playerId: 'local-self',
            self: { id: 'local-self' },
            getRemotePlayers: () => remotesRef.current,
            getNowMs: () => 1000
        },
        remoteSprites: new Map(),
        remoteRigLayers: new Map(),
        remoteWeaponIds: new Map(),
        remoteWeaponUpgraded: new Map(),
        recoilByPlayer: new Map(),
        prevMap: new Map(),
        remoteWalkAnims: new Map(),
        remoteLegGaits: new Map(),
        localWalkAnim: { reset() {} },
        zombieViews: new Map(),
        zombieViewsNet: null,
        bossView: { update() {}, destroy() {} },
        zombieBossView: null,
        fireFx: null,
        bloodFx: null,
        benchOverlay: null,
        electricFx: null,
        music: null,
        hordeAudioPrefetch: null,
        sfxAudioPrefetch: null,
        grenadeGraphics: null,
        unsubscribeUiReady: null,
        scale: { off() {} },
        objectViewSync: { destroyAll() {} },
        inputManager: { destroy() {} },
        pushBenchPrompt() {},
        pauseMenu: { open: false },
        drawGrenadeIndicator() {}
    };
    const gs = Object.assign(Object.create(GameScene.prototype), scene) as unknown as RemoteInternals;
    return gs;
}

test('GameScene remoteLegGaits: только живые чужие люди (не localIds/NPC/мёртвые), удаление, повтор id, welcome и cleanup', () => {
    const remotesRef = {
        current: [
            { id: 'local-self', x: 1000, y: 1000, rotation: 0, hp: 100, isDead: false, teleportSeq: 1 },
            { id: 'remote-1', x: 2000, y: 2000, rotation: 0, hp: 100, isDead: false, teleportSeq: 1 },
            { id: BOSS_ID, x: 2500, y: 2500, rotation: 0, hp: 100, isDead: false, teleportSeq: 1 }
        ]
    };
    const gs = makeSceneForRemotes(remotesRef);
    const sync = (delta = 16.7): void => {
        gs.syncRemotePlayers(delta);
    };
    try {
        for (let k = 0; k < 40; k++) {
            remotesRef.current[1].x = 2000 + k * 4;
            sync();
            const rig = gs.remoteRigLayers.get('remote-1');
            assert.ok(rig);
            assert.equal(rig.legL.scaleX, 1);
            assert.equal(rig.legL.scaleY, 1);
        }
        assert.ok(gs.remoteLegGaits.has('remote-1'), 'для удалённого человека создана запись гейта');
        assert.ok(!gs.remoteLegGaits.has('local-self'), 'для localIds запись не создаётся');
        assert.ok(!gs.remoteSprites.has('local-self'), 'localIds не рисуется в удалённых');
        assert.ok(!gs.remoteLegGaits.has(BOSS_ID), 'для NPC босса запись remoteLegGaits не создаётся');
        assert.equal(gs.remoteSprites.has(BOSS_ID), false, 'робот-босс идёт в BossView, не в human риг');

        // A living remote player in stance holds the heel in world space between snapshots during interpolation/body movement; check retained frames over the interval.
        const rig1 = gs.remoteRigLayers.get('remote-1');
        assert.ok(rig1);

        // Remote player death: entry removed, legs hidden.
        remotesRef.current = remotesRef.current.map((r) => (r.id === 'remote-1' ? { ...r, isDead: true, hp: 0 } : r));
        sync();
        assert.equal(gs.remoteLegGaits.has('remote-1'), false, 'при смерти удалённого запись remoteLegGaits удалена');
        const rigDead = gs.remoteRigLayers.get('remote-1');
        assert.ok(rigDead && !rigDead.legL.visible && !rigDead.legR.visible, 'у мёртвого удалённого ноги скрыты');

        // Respawn with the same id: fresh entry, legs visible again.
        remotesRef.current = remotesRef.current.map((r) =>
            r.id === 'remote-1' ? { ...r, isDead: false, hp: 100, teleportSeq: 2, x: 2400, y: 2000 } : r
        );
        sync();
        assert.equal(gs.remoteLegGaits.has('remote-1'), true, 'после респавна удалённого создана свежая запись');
        assert.ok(rig1.legL.visible && rig1.legR.visible);

        // Remove id (left snapshot / viewRadius) and reintroduce the same id.
        remotesRef.current = remotesRef.current.filter((r) => r.id !== 'remote-1');
        sync();
        assert.equal(gs.remoteLegGaits.has('remote-1'), false, 'при удалении id remoteLegGaits очищается синхронно');
        assert.equal(gs.remoteSprites.has('remote-1'), false);
        remotesRef.current = [
            ...remotesRef.current,
            { id: 'remote-1', x: 3000, y: 2000, rotation: 0, hp: 100, isDead: false, teleportSeq: 3 }
        ];
        sync();
        assert.equal(gs.remoteLegGaits.has('remote-1'), true, 'при повторном появлении id состояние пересоздано');
        const rigNew = gs.remoteRigLayers.get('remote-1');
        assert.ok(rigNew);
        assert.ok(
            Math.hypot(rigNew.legL.x - 3000, rigNew.legL.y - 2000) < 120,
            'повторный id стартует у новой позиции тела, без старой опоры'
        );

        // Session change (welcome) clears the map.
        gs.onNetworkWelcome();
        assert.equal(gs.remoteLegGaits.size, 0, 'onNetworkWelcome очищает remoteLegGaits');

        sync();
        assert.equal(gs.remoteLegGaits.size > 0, true);
        gs.cleanupScene();
        assert.equal(gs.remoteLegGaits.size, 0, 'cleanupScene очищает remoteLegGaits');
    } finally {
        gs.cleanupScene();
    }
});

test('GameScene.stepExtraLocalSlot: доп. локальный слот коопа передаёт gait/dtSec/teleportSeq в свой LocalHeroController', () => {
    const sceneCtx = {
        add: {
            sprite: () => makeFullSprite(),
            graphics: () => ({
                active: true,
                lineStyle() {
                    return this;
                },
                beginPath() {
                    return this;
                },
                moveTo() {
                    return this;
                },
                lineTo() {
                    return this;
                },
                strokePath() {
                    return this;
                },
                clear() {
                    return this;
                },
                setVisible() {
                    return this;
                },
                setDepth() {
                    return this;
                },
                destroy() {}
            })
        },
        textures: { exists: () => true },
        events: { once: () => {}, off: () => {} },
        time: { delayedCall: () => ({ remove: () => {} }) }
    };
    const hero = new ctrlMod.LocalHeroController(
        sceneCtx as unknown as ConstructorParameters<typeof ctrlMod.LocalHeroController>[0],
        2000,
        2000
    );
    hero.snapTo(2000, 2000);
    hero.predictor.renderAngle = 0;

    const self = {
        id: 'coop-p2',
        x: 2000,
        y: 2000,
        vx: 300,
        vy: 0,
        rotation: 0,
        hp: 100,
        stamina: 100,
        isDead: false,
        teleportSeq: 1,
        weaponId: 'rifle',
        ammo: 20,
        grenadeAmmo: 2,
        reloadRemainingMs: 0,
        switchRemainingMs: 0,
        upgradedWeaponIds: []
    };
    const input = {
        update() {},
        updateTrigger() {},
        trigger: false,
        running: false,
        moveX: 1,
        moveY: 0,
        grenadeHeld: false,
        rightStick: { active: false },
        mouseAimEnabled: false,
        consumeDash: () => false,
        consumeReload: () => false,
        consumeInteract: () => false,
        consumeGrenadeStart: () => false,
        consumeGrenadeEnd: () => false,
        consumeConfirm: () => false,
        hasDirectWeaponSlot: () => false,
        consumeWeaponDelta: () => null,
        getSelectedSlot: () => 0
    };
    const net = {
        playerId: 'coop-p2',
        self,
        objects: new Map(),
        isReady: () => true,
        getPingMs: () => null,
        canServerDrainStamina: () => false,
        getSnapshotAgeMs: () => 0,
        sendInput: () => true,
        getLastInputSeq: () => 1
    };
    const slot = {
        network: net,
        input,
        hero,
        grenadeGraphics: { clear() {} },
        grenadeChargeMs: 0,
        walkAnim: new walkMod.HeroWalkAnimator(),
        prev: { x: 2000, y: 2000, teleportSeq: 1 },
        triggerPressedSinceInput: false,
        prevTriggerLevel: false,
        triggerWeaponId: null,
        inputAccumMs: 0
    };
    const gs = Object.assign(Object.create(GameScene.prototype), {
        input: { activePointer: { leftButtonDown: () => false } },
        colliders: [],
        effects: null,
        recoilByPlayer: new Map(),
        coopCam: null,
        cameras: { main: { displayWidth: 2560, displayHeight: 1440 } },
        worldNetwork: () => net,
        drawGrenadeIndicator() {}
    }) as unknown as {
        stepExtraLocalSlot(s: unknown, delta: number, menuOpen: boolean, menuJustOpened: boolean): void;
    };

    try {
        let anchoredMovingFrames = 0;
        let prevBodyX = hero.sprite.x;
        let prevLegLX = hero.legL.x;
        for (let k = 0; k < 90; k++) {
            self.x = 2000 + k * 5;
            gs.stepExtraLocalSlot(slot, 1000 / 60, false, false);
            const bodyDx = hero.sprite.x - prevBodyX;
            const footDx = Math.abs(hero.legL.x - prevLegLX);
            if (bodyDx > 1 && footDx < 1e-7 && hero.legL.visible) anchoredMovingFrames++;
            assert.equal(hero.legL.scaleY, 1);
            if (hero.legL.visible) {
                assert.equal(hero.legL.scaleX, 1);
            }
            prevBodyX = hero.sprite.x;
            prevLegLX = hero.legL.x;
        }
        assert.ok(hero.sprite.x - 2000 > 300, `доп. слот сдвинулся по X: ${hero.sprite.x}`);
        assert.ok(
            anchoredMovingFrames > 15,
            `в доп. слоте пятки держат мировую опору при ходе корпуса (${anchoredMovingFrames})`
        );
    } finally {
        hero.destroy();
    }
});

test('P1 регрессия heroLegGait: микродрейф 12 px/s в idle 1 с и остановка 1 с — running=false, старт ходьбы без скачка', () => {
    const st = createHeroLegGaitState();
    const dt = 1 / 60,
        y = 2000;
    let x = 1000;
    const pInit = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
    assert.equal(pInit.teleportedThisFrame, true, 'стартовый кадр покоя — reset с нулевой скоростью');
    let prevFeet: Point[] = pInit.legs.map((l) => ({ x: l.footWorld.x, y: l.footWorld.y }));
    let microEntered = 0;

    for (let k = 0; k < 60; k++) {
        x += 0.2;
        const p = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
        assert.equal(p.running, false, `running=false на кадре микродрейфа ${k}`);
        assert.equal(st.running, false, `state.running=false на кадре ${k}`);
        assert.ok(Math.abs(p.realSpeed - 12) < 1e-6, `реальная скорость за кадр 12 px/s (получено ${p.realSpeed})`);
        assert.ok(p.speed < 20, `скорость шага движка < 20 (${p.speed})`);
        assert.equal(st.prevRealX, x, 'prevRealX обновлён на каждом вызове');
        assert.equal(st.prevRealY, y, 'prevRealY обновлён на каждом вызове');
        assert.ok(Math.abs(st.holdX - x) <= HERO_LEG_HOLD_BAND_PX + 1e-9, 'hold в пределах мёртвого пояса от input.x');
        microEntered += (p.stanceEntered[0] ? 1 : 0) + (p.stanceEntered[1] ? 1 : 0);
        prevFeet = p.legs.map((l) => ({ x: l.footWorld.x, y: l.footWorld.y }));
    }

    let stopEntered = 0,
        maxStopFootMove = 0;
    for (let k = 0; k < 60; k++) {
        const p = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
        assert.equal(p.running, false, `после остановки running=false (${k})`);
        assert.equal(p.realSpeed, 0, 'после остановки realSpeed=0');
        assert.ok(p.speed < 20);
        stopEntered += (p.stanceEntered[0] ? 1 : 0) + (p.stanceEntered[1] ? 1 : 0);
        p.legs.forEach((l, i) => {
            const prev = prevFeet[i];
            maxStopFootMove = Math.max(maxStopFootMove, Math.hypot(l.footWorld.x - prev.x, l.footWorld.y - prev.y));
        });
        prevFeet = p.legs.map((l) => ({ x: l.footWorld.x, y: l.footWorld.y }));
    }
    assert.equal(microEntered, 0, 'на микродрейфе 12 px/s фазы стойки не перезахватываются рывками');
    assert.equal(stopEntered, 0, 'в покое после остановки stanceEntered не растёт');
    assert.ok(maxStopFootMove < 1e-9, `пятки после остановки стоят (${maxStopFootMove})`);

    const bodyStep = 5; // 300 px/s at 60 Hz
    let maxPoseSpeedWalk = 0;
    for (let k = 0; k < 10; k++) {
        x += bodyStep;
        const p = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'fwd' });
        assert.equal(p.teleportedThisFrame, false, `нет телепорт-сброса на старте ходьбы (кадр ${k})`);
        assert.ok(Math.abs(p.realSpeed - 300) < 1e-6, `реальная скорость ходьбы 300 (получено ${p.realSpeed})`);
        maxPoseSpeedWalk = Math.max(maxPoseSpeedWalk, p.speed);
        const sL = makeLegSpriteMock(),
            sR = makeLegSpriteMock();
        applyHeroLegsPose(sL, sR, p.legs);
        p.legs.forEach((l, i) => {
            const prev = prevFeet[i];
            const stepLen = Math.hypot(l.footWorld.x - prev.x, l.footWorld.y - prev.y);
            assert.ok(
                stepLen <= bodyStep + 3 + 1e-9,
                `сдвиг пятки ${i} на кадре ходьбы ${k} = ${stepLen} ≤ шаг корпуса + ≤3 px (не включает 12 px дрейфа разом)`
            );
        });
        assert.equal(sL.scaleX, 1);
        assert.equal(sR.scaleX, 1);
        prevFeet = p.legs.map((l) => ({ x: l.footWorld.x, y: l.footWorld.y }));
    }
    assert.ok(
        maxPoseSpeedWalk < HERO_LEG_RUN_MAX_SPEED,
        `нет dash-переноса (speedAll < 900, факт max ${maxPoseSpeedWalk})`
    );
});

test('P1 регрессия heroLegGait: дэш 3000 px/s с gait:idle 150 мс на 60/120 Гц без отставания и без скачка на смене gait', () => {
    for (const Hz of [60, 120]) {
        const st = createHeroLegGaitState();
        const dt = 1 / Hz;
        const stepPx = 3000 * dt;
        const y = 3000;
        let x = 3000;
        const pStart = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
        assert.equal(pStart.teleportedThisFrame, true, `${Hz} Гц: первый кадр — стартовый reset`);

        const nDash = Math.round(0.15 * Hz);
        const sL = makeLegSpriteMock(),
            sR = makeLegSpriteMock();
        const offsets: number[] = [];
        for (let k = 0; k < nDash; k++) {
            x += stepPx;
            const p = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
            applyHeroLegsPose(sL, sR, p.legs);
            assert.equal(p.teleportedThisFrame, false, `${Hz} Гц: ни одного teleportedThisFrame после старта (k=${k})`);
            assert.equal(st.prevRealX, x, 'prevRealX обновляется каждый кадр дэша');
            const mx = (sL.x + sR.x) / 2 - x,
                my = (sL.y + sR.y) / 2 - y;
            const off = Math.hypot(mx, my);
            offsets.push(off);
            assert.ok(
                off <= 70,
                `${Hz} Гц кадр ${k}: середина пяток от корпуса ${off} ≤ 70 px (нет отставания на 50+ px)`
            );
        }
        assert.ok(nDash * stepPx === 450, 'суммарно 150 мс × 3000 px/s = 450 px');
        for (let k = 1; k < offsets.length; k++) {
            assert.ok(
                Math.abs(offsets[k] - offsets[0]) < 1e-6,
                `${Hz} Гц: отклонение середины пяток от корпуса не нарастает (кадр ${k}: ${offsets[k]} vs ${offsets[0]})`
            );
        }

        // gait changes from 'idle' to 'fwd' (self.vx arrived), dash continues for 4 more frames: normal translation by body step plus tolerance.
        for (let k = 0; k < 4; k++) {
            x += stepPx;
            const prevFeet = st.biped.footWorld.map((f) => ({ x: f.x, y: f.y }));
            const p = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'fwd' });
            assert.equal(p.teleportedThisFrame, false, `${Hz} Гц: нет reset на смене gait (${k})`);
            assert.ok(Math.abs(p.realSpeed - 3000) < 1e-6);
            const newMidX = (p.legs[0].footWorld.x + p.legs[1].footWorld.x) / 2;
            const oldMidX = (prevFeet[0].x + prevFeet[1].x) / 2;
            assert.ok(
                Math.abs(newMidX - oldMidX - stepPx) <= HERO_LEG_HOLD_BAND_PX + 1e-9,
                `${Hz} Гц: сдвиг середины пяток ${newMidX - oldMidX} отличается от шага корпуса ${stepPx} не больше чем на малый допуск`
            );
            p.legs.forEach((l, i) => {
                const d = Math.hypot(l.footWorld.x - prevFeet[i].x, l.footWorld.y - prevFeet[i].y);
                assert.ok(d <= stepPx + HERO_LEG_HOLD_BAND_PX + 1e-9, `${Hz} Гц: сдвиг пятки ${d} ≤ ${stepPx}+полоса`);
            });
        }

        // After dash, speed drops to run 540 and walk 300 with 'fwd': no rebounds/reset/sticking.
        for (const spd of [540, 300]) {
            for (let k = 0; k < 20; k++) {
                x += spd * dt;
                const prevFeet = st.biped.footWorld.map((f) => ({ x: f.x, y: f.y }));
                const p = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'fwd' });
                assert.equal(p.teleportedThisFrame, false);
                applyHeroLegsPose(sL, sR, p.legs);
                const midX = (sL.x + sR.x) / 2;
                assert.ok(
                    Math.abs(midX - x) < 80,
                    `${Hz} Гц: после дэша (${spd} px/s) пятки рядом с корпусом (${Math.abs(midX - x)})`
                );
                p.legs.forEach((l, i) => {
                    const d = Math.hypot(l.footWorld.x - prevFeet[i].x, l.footWorld.y - prevFeet[i].y);
                    assert.ok(d <= spd * dt + 20, 'плавный перенос ног без скачка назад на старт дэша');
                });
            }
        }
    }
});

test('P1 регрессия heroLegGait: пила renderOffset sin(k*2.3) и случайная пила внутри полосы держат пятки (<0.05), running=false', () => {
    const dt = 1 / 60;
    const st = createHeroLegGaitState();
    stepHeroLegGait(st, { x: 1000, y: 2000, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
    let prevFeet = st.biped.footWorld.map((f) => ({ x: f.x, y: f.y }));
    for (let k = 1; k <= 180; k++) {
        const x = 1000 + 1.2 * Math.sin(k * 2.3);
        const p = stepHeroLegGait(st, { x, y: 2000, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
        assert.equal(p.running, false, `running=false при пиле sin(k*2.3) (${k})`);
        assert.equal(st.prevRealX, x, 'prevReal обновляется и при пиле');
        p.legs.forEach((l, i) => {
            const d = Math.hypot(l.footWorld.x - prevFeet[i].x, l.footWorld.y - prevFeet[i].y);
            assert.ok(d < 0.05, `дрейф пятки при пиле < 0.05 (факт ${d})`);
            assert.ok(d < 1e-9, `пятка строго стоит при пиле внутри полосы (факт ${d})`);
        });
        prevFeet = p.legs.map((l) => ({ x: l.footWorld.x, y: l.footWorld.y }));
    }

    // Deterministic correction noise within a ±2 px square around rest: no step or running; prevReal updated every frame.
    const s2 = createHeroLegGaitState();
    let seed = 123456789;
    const nextRnd = (): number => {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        return seed / 4294967296;
    };
    stepHeroLegGait(s2, { x: 1000, y: 2000, rotation: 0.3, dtSec: dt, teleportSeq: 1, gait: 'idle' });
    let prev2 = s2.biped.footWorld.map((f) => ({ x: f.x, y: f.y }));
    for (let k = 1; k <= 200; k++) {
        const x = 1000 + (nextRnd() * 2 - 1) * 2.0;
        const y = 2000 + (nextRnd() * 2 - 1) * 2.0;
        const p = stepHeroLegGait(s2, { x, y, rotation: 0.3, dtSec: dt, teleportSeq: 1, gait: 'idle' });
        assert.equal(p.running, false);
        assert.equal(s2.prevRealX, x);
        assert.equal(s2.prevRealY, y);
        p.legs.forEach((l, i) => {
            assert.ok(
                Math.hypot(l.footWorld.x - prev2[i].x, l.footWorld.y - prev2[i].y) < 1e-9,
                'пятка стоит при шуме в полосе'
            );
        });
        prev2 = p.legs.map((l) => ({ x: l.footWorld.x, y: l.footWorld.y }));
    }
});

test('P1 регрессия heroLegGait: prevReal и hold синхронно сбрасываются на badDt со сдвигом и teleportSeq reset', () => {
    const dt = 1 / 60,
        y = 1500;
    const st = createHeroLegGaitState();
    let x = 1000;
    for (let k = 0; k < 30; k++) {
        x += 5;
        stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'fwd' });
    }
    for (let k = 0; k < 10; k++) {
        x += 0.2;
        stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
    }
    assert.ok(Math.abs(st.holdX - x) > 2, 'подготовлено состояние с отличием hold от input');

    // dt = 0 with 5 px movement: per II.3 this resets, synchronizing prevReal and hold to input.
    x += 5;
    const pBad = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: 0, teleportSeq: 1, gait: 'idle' });
    assert.equal(pBad.teleportedThisFrame, true, 'dt=0 со сдвигом 5 px — reset в biped');
    assert.equal(st.prevRealX, x);
    assert.equal(st.prevRealY, y);
    assert.equal(st.holdX, x);
    assert.equal(st.holdY, y);

    // Next frame dt>0 with actual 5 px movement sees exactly 300 px/s, not accumulated movement from the old point.
    x += 5;
    const pNext = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'fwd' });
    assert.equal(pNext.teleportedThisFrame, false);
    assert.ok(Math.abs(pNext.realSpeed - 300) < 1e-6, `realSpeed от синхронного prevReal (${pNext.realSpeed})`);

    // teleportSeq change with a 500 px jump also synchronously resets prevReal/hold; next step has no false speed.
    x += 500;
    const pTel = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 2, gait: 'idle' });
    assert.equal(pTel.teleportedThisFrame, true);
    assert.equal(pTel.running, false);
    assert.equal(st.prevRealX, x);
    assert.equal(st.holdX, x);

    x += 5;
    const pAfter = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 2, gait: 'fwd' });
    assert.equal(pAfter.teleportedThisFrame, false);
    assert.ok(Math.abs(pAfter.realSpeed - 300) < 1e-6, `после teleportSeq realSpeed = 300 (${pAfter.realSpeed})`);
});

test('P1 r2 heroLegGait: дрейф 19 px/s 5 с (60/120 Гц) и пила вокруг 19 без скачков пяток и без бэклога', (tc) => {
    for (const Hz of [60, 120]) {
        const dt = 1 / Hz;
        for (const sawMode of [false, true]) {
            const st = createHeroLegGaitState();
            let x = 3000;
            const y = 3000;
            const pStart = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
            assert.equal(pStart.teleportedThisFrame, true);
            const sL = makeLegSpriteMock(),
                sR = makeLegSpriteMock();
            applyHeroLegsPose(sL, sR, pStart.legs);
            let prevL = { x: sL.x, y: sL.y },
                prevR = { x: sR.x, y: sR.y };
            const totalFrames = 5 * Hz;
            let maxStepAll = 0,
                maxPoseSpeed = 0,
                maxOffsetLastSecond = 0;
            for (let k = 1; k <= totalFrames; k++) {
                const bodyStep = sawMode ? (19 + 19 * (2 * (((k * dt) / 0.12) % 1) - 1)) * dt : 19 * dt;
                x += bodyStep;
                const p = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
                applyHeroLegsPose(sL, sR, p.legs);
                assert.equal(p.teleportedThisFrame, false, `19 px/s: нет reset после старта (k=${k})`);
                assert.equal(p.running, false, '19 px/s: running=false');
                assert.ok(p.speed < 100, `19 px/s: pose.speed не улетает (${p.speed})`);
                for (const s of [sL, sR]) {
                    assert.ok(
                        Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.rotation),
                        'конечные координаты и угол ноги'
                    );
                    assert.equal(s.scaleX, 1, `scaleX всегда 1: ${s.scaleX}`);
                    assert.equal(s.scaleY, 1);
                    assert.ok(s.visible);
                }
                for (const l of p.legs) {
                    const r = Math.hypot(l.footWorld.x - l.hipWorld.x, l.footWorld.y - l.hipWorld.y);
                    assert.ok(r <= 1.4 * 57 + 1e-6, `стопа в пределах модельного reach от hipWorld (${r} ≤ 79.8)`);
                }
                const dL = Math.hypot(sL.x - prevL.x, sL.y - prevL.y),
                    dR = Math.hypot(sR.x - prevR.x, sR.y - prevR.y);
                const stepBound = Math.max(6, bodyStep + 3);
                assert.ok(
                    dL <= stepBound && dR <= stepBound,
                    `шаг пятки ${dL}/${dR} ≤ ${stepBound} (без 16 px рывков)`
                );
                maxStepAll = Math.max(maxStepAll, dL, dR);
                maxPoseSpeed = Math.max(maxPoseSpeed, p.speed);
                if (k > totalFrames - Hz) {
                    maxOffsetLastSecond = Math.max(
                        maxOffsetLastSecond,
                        Math.hypot(sL.x - x, sL.y - y),
                        Math.hypot(sR.x - x, sR.y - y)
                    );
                }
                prevL = { x: sL.x, y: sL.y };
                prevR = { x: sR.x, y: sR.y };
            }
            assert.ok(
                maxOffsetLastSecond < 110,
                `отклонение пяток от корпуса ограничено, не растёт бесконечно (${maxOffsetLastSecond})`
            );
            assert.ok(maxPoseSpeed < 100, `19 px/s: maxPoseSpeed ${maxPoseSpeed} < 100`);
            tc.diagnostic(
                `19 ${sawMode ? 'saw' : 'lin'} Hz=${Hz}: maxFootStep=${maxStepAll.toFixed(4)} maxPoseSpeed=${maxPoseSpeed.toFixed(2)} maxFootOffLast1s=${maxOffsetLastSecond.toFixed(2)}`
            );
        }
    }
});

test('P1 r2 heroLegGait: дрейф 25 px/s 3 с (60/120 Гц) без скачка на кадрах 80–95 и на остановке 1 с', (tc) => {
    for (const Hz of [60, 120]) {
        const dt = 1 / Hz,
            v = 25,
            y = 3000;
        const st = createHeroLegGaitState();
        let x = 3000;
        const pStart = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
        assert.equal(pStart.teleportedThisFrame, true);
        const sL = makeLegSpriteMock(),
            sR = makeLegSpriteMock();
        applyHeroLegsPose(sL, sR, pStart.legs);
        let prevL = { x: sL.x, y: sL.y },
            prevR = { x: sR.x, y: sR.y };
        let maxStepAll = 0,
            maxStepWin = 0,
            maxSpeedWin = 0,
            maxSpeedAll = 0;
        const totalFrames = 3 * Hz;
        for (let k = 1; k <= totalFrames; k++) {
            const bodyStep = v * dt;
            x += bodyStep;
            const p = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
            applyHeroLegsPose(sL, sR, p.legs);
            assert.equal(p.teleportedThisFrame, false, `25 px/s: teleportedThisFrame=0 после старта (k=${k})`);
            assert.equal(p.running, false, `25 px/s: running=false (k=${k})`);
            assert.ok(p.speed < 100, `25 px/s: pose.speed не улетает в dash/бэклог (${p.speed})`);
            for (const s of [sL, sR]) {
                assert.ok(Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.rotation));
                assert.equal(s.scaleX, 1, `25 px/s scaleX всегда 1: ${s.scaleX}`);
                assert.equal(s.scaleY, 1);
            }
            const dL = Math.hypot(sL.x - prevL.x, sL.y - prevL.y),
                dR = Math.hypot(sR.x - prevR.x, sR.y - prevR.y);
            const stepBound = Math.max(6, bodyStep + 3);
            assert.ok(dL <= stepBound && dR <= stepBound, `25 px/s шаг пятки ${dL}/${dR} ≤ ${stepBound} (k=${k})`);
            maxStepAll = Math.max(maxStepAll, dL, dR);
            maxSpeedAll = Math.max(maxSpeedAll, p.speed);
            const inWin = Hz === 60 ? k >= 80 && k <= 95 : k >= 160 && k <= 190;
            if (inWin) {
                maxStepWin = Math.max(maxStepWin, dL, dR);
                maxSpeedWin = Math.max(maxSpeedWin, p.speed);
                assert.ok(dL < 2 && dR < 2, `25 px/s окно 80–95: шаг пятки ${dL}/${dR} < 2 px (никакого 16 px)`);
                assert.ok(p.speed < 60, `25 px/s окно 80–95: pose.speed ${p.speed} < 60`);
            }
            prevL = { x: sL.x, y: sL.y };
            prevR = { x: sR.x, y: sR.y };
        }

        // Complete stop for 1 s: heels stay still and running=false, teleportedThisFrame=0.
        let stopMaxStep = 0,
            stopRunTrue = 0,
            stopTel = 0;
        for (let k = 1; k <= Hz; k++) {
            const p = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
            applyHeroLegsPose(sL, sR, p.legs);
            if (p.running) stopRunTrue++;
            if (p.teleportedThisFrame) stopTel++;
            stopMaxStep = Math.max(
                stopMaxStep,
                Math.hypot(sL.x - prevL.x, sL.y - prevL.y),
                Math.hypot(sR.x - prevR.x, sR.y - prevR.y)
            );
            prevL = { x: sL.x, y: sL.y };
            prevR = { x: sR.x, y: sR.y };
        }
        assert.equal(stopRunTrue, 0, 'после остановки running=false');
        assert.equal(stopTel, 0, 'после остановки teleportedThisFrame=0');
        assert.ok(stopMaxStep < 1e-9, `после остановки пятки стоят (max сдвиг ${stopMaxStep})`);
        assert.ok(maxStepAll < 3, `25 px/s maxStepAll ${maxStepAll} < 3`);
        tc.diagnostic(
            `25 Hz=${Hz}: maxFootStep=${maxStepAll.toFixed(4)} maxFootStepWin=${maxStepWin.toFixed(4)} maxPoseSpeed=${maxSpeedAll.toFixed(2)} maxPoseSpeedWin=${maxSpeedWin.toFixed(2)} stopMaxFootStep=${stopMaxStep}`
        );
    }
});

test('P1 r2 heroLegGait: плавный разгон 0→200→0 в idle (60/120 Гц) — переступание на 200 и плавная остановка без бэклога', (tc) => {
    for (const Hz of [60, 120]) {
        const dt = 1 / Hz,
            y = 3000;
        const st = createHeroLegGaitState();
        let x = 3000,
            dist = 0;
        const pStart = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
        assert.equal(pStart.teleportedThisFrame, true);
        const sL = makeLegSpriteMock(),
            sR = makeLegSpriteMock();
        applyHeroLegsPose(sL, sR, pStart.legs);
        let prevL = { x: sL.x, y: sL.y },
            prevR = { x: sR.x, y: sR.y };

        const totalFrames = Math.round(1.9 * Hz); // 0.2 acceleration + 0.5 holding 200 + 0.2 deceleration + 1.0 rest
        let telCount = 0,
            runTrueCount = 0,
            enteredHold200 = 0,
            maxStepAll = 0,
            maxStepNear20 = 0,
            maxPoseSpeed = 0,
            midFootAtHoldStart = 0,
            midFootAtHoldEnd = 0,
            restLastHalfMaxStep = 0;
        for (let k = 1; k <= totalFrames; k++) {
            const t = k * dt;
            let v = 0;
            if (t <= 0.2 + 1e-9) v = 1000 * t;
            else if (t <= 0.7 + 1e-9) v = 200;
            else if (t <= 0.9 + 1e-9) v = 200 * (1 - (t - 0.7) / 0.2);
            v = Math.max(0, Math.min(200, v));
            dist += v * dt;
            x = 3000 + dist;
            const bodyStep = v * dt;
            const p = stepHeroLegGait(st, { x, y, rotation: 0, dtSec: dt, teleportSeq: 1, gait: 'idle' });
            applyHeroLegsPose(sL, sR, p.legs);
            if (p.teleportedThisFrame) telCount++;
            if (p.running) runTrueCount++;
            maxPoseSpeed = Math.max(maxPoseSpeed, p.speed);
            for (const s of [sL, sR]) {
                assert.ok(Number.isFinite(s.x) && Number.isFinite(s.y) && Number.isFinite(s.rotation));
                assert.equal(s.scaleX, 1, `разгон scaleX всегда 1: ${s.scaleX}`);
                assert.equal(s.scaleY, 1);
            }
            const dL = Math.hypot(sL.x - prevL.x, sL.y - prevL.y),
                dR = Math.hypot(sR.x - prevR.x, sR.y - prevR.y);
            maxStepAll = Math.max(maxStepAll, dL, dR);
            assert.ok(
                dL < 14 && dR < 14,
                `разгон: нет однокадрового прыжка бэклога/16 px (${dL}, ${dR}, t=${t.toFixed(3)})`
            );
            if (v >= 15 && v <= 50) {
                const crossBound = Math.max(4, bodyStep * 1.5 + 2);
                maxStepNear20 = Math.max(maxStepNear20, dL, dR);
                assert.ok(
                    dL <= crossBound && dR <= crossBound,
                    `при пересечении ~20 px/s шаг пятки ${dL}/${dR} ≤ ${crossBound} (шаг корпуса + допуск)`
                );
            }
            if (t > 0.2 + 1e-6 && t <= 0.7 + 1e-6) {
                enteredHold200 += p.stanceEntered[0] ? 1 : 0;
                enteredHold200 += p.stanceEntered[1] ? 1 : 0;
            }
            if (Math.abs(t - 0.2) < dt * 0.6) {
                midFootAtHoldStart = (sL.x + sR.x) / 2;
            }
            if (Math.abs(t - 0.7) < dt * 0.6) {
                midFootAtHoldEnd = (sL.x + sR.x) / 2;
            }
            if (t > 1.4 + 1e-6) {
                restLastHalfMaxStep = Math.max(restLastHalfMaxStep, dL, dR);
            }
            prevL = { x: sL.x, y: sL.y };
            prevR = { x: sR.x, y: sR.y };
        }
        assert.equal(telCount, 0, 'разгон/торможение/покой: teleportedThisFrame = 0 после стартового reset-кадра');
        assert.equal(runTrueCount, 0, '200 px/s < 350: running=false на всех кадрах');
        assert.ok(
            enteredHold200 > 0,
            `на удержании 200 px/s ноги реально переступают (stanceEntered=${enteredHold200} > 0)`
        );
        const holdMidAdvance = midFootAtHoldEnd - midFootAtHoldStart;
        assert.ok(
            holdMidAdvance > 50 && holdMidAdvance < 200,
            `смещение пяток за 0.5 с на 200 px/s следует за корпусом (тело ~100 px, пятки ${holdMidAdvance.toFixed(2)} px)`
        );
        assert.ok(maxPoseSpeed < 300, `pose.speed в разумных пределах шага (${maxPoseSpeed})`);
        assert.ok(
            restLastHalfMaxStep < 1e-9,
            `на последней 0.5 с покоя пятки стоят (max сдвиг ${restLastHalfMaxStep})`
        );
        assert.ok(
            maxStepAll < 12 && maxStepNear20 < 2.5,
            `контроль чисел: maxStepAll=${maxStepAll} < 12, maxStepNear20=${maxStepNear20} < 2.5 (защита от 16 px рывка)`
        );
        tc.diagnostic(
            `ramp Hz=${Hz}: maxFootStepAll=${maxStepAll.toFixed(4)} maxFootStepNear20=${maxStepNear20.toFixed(4)} maxPoseSpeed=${maxPoseSpeed.toFixed(2)} stanceEnteredHold200=${enteredHold200} holdMidFootAdvance=${holdMidAdvance.toFixed(2)} restLastHalfMaxStep=${restLastHalfMaxStep}`
        );
    }
});

function stdDevOfNumbers(xs: readonly number[]): number {
    const m = xs.reduce((s, v) => s + v, 0) / xs.length;
    return Math.sqrt(xs.reduce((s, v) => s + (v - m) * (v - m), 0) / xs.length);
}

function fract01(v: number): number {
    return ((v % 1) + 1) % 1;
}

function circularDistAbs(a: number, b: number): number {
    return Math.abs(fract01(a - b + 0.5) - 0.5);
}

function minCircularPairwise(xs: readonly number[]): number {
    let best = Infinity;
    for (let i = 0; i < xs.length; i++) {
        for (let j = i + 1; j < xs.length; j++) {
            const d = circularDistAbs(xs[i], xs[j]);
            if (d < best) best = d;
        }
    }
    return best;
}

// Strafe antiphase regression (E2E test 13 corrOf(pL, pR) < -0.8): run the actual client pipeline
// (server World at 60 Hz, snapshots at 30 Hz with transit, predictor.reconcile(ageMs)/advance, slideVelocity(simPos), and HeroWalkAnimator)
// through test 13 history: fwd (KeyD, aim 0) → pause → back (KeyD, aim π) → pause → aim right (0) → strafe (KeyS/KeyW),
// and check a 1250 ms window after a 350 ms transition over 32 initial phases k/32 and 4 dt profiles, with margin to -0.85.
test('heroLegGait регрессия: стрейф в противофазе на фазах k/32 и профилях dt — corrOf(pL, pR) < -0.85', (t) => {
    const dtProfiles: ReadonlyArray<{ name: string; nextDtMs: (rng: () => number) => number }> = [
        { name: 'steady60', nextDtMs: () => 1000 / 60 },
        { name: 'jitter14-20', nextDtMs: (rng) => 14 + 6 * rng() },
        { name: 'jitter14-20-hitches', nextDtMs: (rng) => (rng() < 0.04 ? 32 + 20 * rng() : 14 + 6 * rng()) },
        {
            name: 'mixed30-60',
            nextDtMs: (rng) => (rng() < 0.25 ? 28 + 6 * rng() : 13 + 5 * rng())
        }
    ];

    const runWindow = (
        profileIdx: number,
        k: number,
        strafeDown: boolean,
        corridorMoveMs: number
    ): {
        corr: number;
        stdOK: boolean;
        rows: number;
        nonSlip: boolean;
        scaleOk: boolean;
        startPhase: number;
        maxLandingStepPx: number;
        maxAnyStepPx: number;
        maxAnyStepExcess: number;
        maxEarly600LandingPx: number;
    } => {
        const profile = dtProfiles[profileIdx];
        const seed = 9109 + profileIdx * 100003 + k * 997 + (strafeDown ? 7 : 17);
        const rng = mulberry32(seed);
        const dtNextMs = (): number => profile.nextDtMs(rng);
        const transitMs = (): number => 8 + (k % 8) + 16 * rng();
        // 32 phases cover the full stride period at 300 px/s (4*strideHalf = 72 px → 240 ms).
        const phaseOffsetMs = (k / 32) * 240;

        const world = makeCleanWorld(7, 42);
        const serverP = placePlayer(world, 'p1', 3000, 3000);
        const pred = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
        pred.snapTo(3000, 3000);
        const legState = createHeroLegGaitState();
        const walkAnim = new walkMod.HeroWalkAnimator();

        let simNowMs = 0,
            serverAccMs = 0,
            snapAccMs = 0,
            sendAccMs = 0,
            nextSeq = 0;
        const inputQueue: Array<{ at: number; input: ReturnType<typeof baseInput> }> = [];
        const snapQueue: Array<{
            at: number;
            serverT: number;
            self: SelfState;
            ack: number;
        }> = [];
        let lastInput = baseInput({ seq: 0 });
        let curMove: Point = { x: 0, y: 0 };
        let aimAngle = 0;
        const netState: { pendingSnap: (typeof snapQueue)[number] | null; lastSelf: SelfState | null } = {
            pendingSnap: null,
            lastSelf: null
        };

        const deliverWorld = (ms: number): void => {
            let rem = ms;
            while (rem > 1e-9) {
                const h = Math.min(rem, 1);
                simNowMs += h;
                sendAccMs += h;
                if (sendAccMs >= 33) {
                    sendAccMs -= 33;
                    inputQueue.push({
                        at: simNowMs + transitMs(),
                        input: baseInput({
                            ...lastInput,
                            seq: nextSeq++,
                            moveX: curMove.x,
                            moveY: curMove.y,
                            aimAngle: pred.renderAngle
                        })
                    });
                }
                while (inputQueue.length > 0 && inputQueue[0].at <= simNowMs) {
                    const item = inputQueue.shift();
                    if (item) {
                        lastInput = item.input;
                        world.applyInput(serverP, item.input);
                    }
                }
                while (snapQueue.length > 0 && snapQueue[0].at <= simNowMs) {
                    const s = snapQueue.shift();
                    if (s) {
                        netState.pendingSnap = s;
                        netState.lastSelf = s.self;
                    }
                }
                serverAccMs += h;
                while (serverAccMs >= STEP_MS - 1e-9) {
                    serverAccMs -= STEP_MS;
                    world.step(STEP_SECONDS, simNowMs);
                }
                snapAccMs += h;
                while (snapAccMs >= 1000 / 30 - 1e-9) {
                    snapAccMs -= 1000 / 30;
                    snapQueue.push({
                        at: simNowMs + transitMs(),
                        serverT: simNowMs,
                        self: world.buildSelfState(serverP, simNowMs),
                        ack: serverP.tickAckInputSeq
                    });
                }
                rem -= h;
            }
        };

        const stepFrame = (dtMs: number): { lp: HeroLegPoseResult; body: Point } => {
            deliverWorld(dtMs);
            if (netState.pendingSnap) {
                const ageMs = Math.min(MAX_FRAME_MS, Math.max(0, simNowMs - netState.pendingSnap.serverT));
                pred.reconcile(netState.pendingSnap.self, ageMs, netState.pendingSnap.ack);
                netState.pendingSnap = null;
            }
            const dtSec = dtMs / 1000;
            pred.advance(dtSec, curMove, false, aimAngle, [], WORLD_SIZE, true, false, 1, true);
            const v = pred.visual();
            const selfNow = netState.lastSelf;
            const vx = selfNow ? selfNow.vx : 0,
                vy = selfNow ? selfNow.vy : 0;
            const moveVel = walkMod.slideVelocity(pred.simPos.x, pred.simPos.y, vx, vy, dtSec, []);
            const sw = walkAnim.update(pred.renderAngle, moveVel.vx, moveVel.vy, dtSec, false, serverP.teleportSeq);
            const lp = stepHeroLegGait(legState, {
                x: v.x,
                y: v.y,
                rotation: pred.renderAngle,
                dtSec,
                teleportSeq: serverP.teleportSeq,
                gait: sw.gait
            });
            return { lp, body: { x: v.x, y: v.y } };
        };

        const runSpan = (ms: number, move: Point, aim: number): void => {
            curMove = move;
            aimAngle = aim;
            let spentMs = 0;
            while (spentMs < ms - 1e-9) {
                const d = dtNextMs();
                stepFrame(d);
                spentMs += d;
            }
        };

        runSpan(350 + 1250, { x: 1, y: 0 }, 0);
        runSpan(200, { x: 0, y: 0 }, 0);
        runSpan(280, { x: 0, y: 0 }, Math.PI);
        runSpan(350 + 1250, { x: 1, y: 0 }, Math.PI);
        runSpan(200, { x: 0, y: 0 }, Math.PI);
        if (corridorMoveMs > 0) {
            const ang = k * 1.1;
            runSpan(corridorMoveMs, { x: Math.cos(ang), y: Math.sin(ang) }, 0);
            runSpan(200, { x: 0, y: 0 }, 0);
        }
        // 200 + 280 ms rest as in runGait, then calibrate ACTUAL phaseCycles with short movement along the corridor
        // (at rest <20 px/s biped freezes phase, so phase offset accumulates only during movement).
        runSpan(200 + 280, { x: 0, y: 0 }, 0);
        const sh = heroLegMod.HERO_LEG_WALK_GAIT.strideHalf;
        const targetPhase = k / 32;
        const calMove: Point = { x: k % 4 < 2 ? 1 : -1, y: 0 };
        curMove = calMove;
        aimAngle = 0;
        let calSpeed = 300;
        let warmT = 0;
        const warmMs = 260 + phaseOffsetMs;
        while (warmT < warmMs) {
            const d = dtNextMs();
            calSpeed = stepFrame(d).lp.speed;
            warmT += d;
        }
        // Coarse approach with a hard limit of 80 frames (no infinite loop).
        for (let it = 0; it < 80; it++) {
            const rem = fract01(targetPhase - fract01(legState.biped.phaseCycles));
            if (rem <= 0.12) break;
            calSpeed = stepFrame(dtNextMs()).lp.speed;
        }
        // Fine proportional adjustment using actual phaseCycles and feed speed, up to 40 microsteps.
        for (let it = 0; it < 40; it++) {
            const rem = fract01(targetPhase - fract01(legState.biped.phaseCycles));
            if (rem <= 0.002 || rem >= 1 - 0.001) break;
            const dtMs = Math.min(6, ((rem * 4 * sh * 1000) / Math.max(150, calSpeed)) * 0.85);
            calSpeed = stepFrame(Math.max(0.5, dtMs)).lp.speed;
        }
        const startPhase = fract01(legState.biped.phaseCycles);

        const dirY = strafeDown ? 1 : -1;
        curMove = { x: 0, y: dirY };
        aimAngle = 0;

        const sL = makeLegSpriteMock(),
            sR = makeLegSpriteMock();
        const landingLimitPx = heroLegMod.HERO_LEG_STRAFE_LANDING_MAX_STEP_PX;
        let maxLandingStepPx = 0,
            maxAnyStepPx = 0,
            maxAnyStepExcess = 0,
            maxEarly600LandingPx = 0;
        let tSinceKey = 0,
            nonSlip = true,
            scaleOk = true;
        let prevFeet: Point[] | null = legState.biped.footWorld.map((f) => ({ x: f.x, y: f.y }));
        let prevInStance: boolean[] = legState.biped.wasInStance.map((v) => v);

        const recordStep = (dtMs: number, r: { lp: HeroLegPoseResult }, inWin: boolean): void => {
            tSinceKey += dtMs;
            applyHeroLegsPose(sL, sR, r.lp.legs);
            if (sL.scaleX !== 1 || sL.scaleY !== 1 || sR.scaleX !== 1 || sR.scaleY !== 1) scaleOk = false;
            for (let i = 0; i < 2; i++) {
                const f = r.lp.legs[i].footWorld;
                const stepPx = prevFeet ? norm2(sub2(f, prevFeet[i])) : 0;
                const isLand = prevInStance !== null && r.lp.legs[i].inStance && !prevInStance[i];
                if (stepPx > maxAnyStepPx) maxAnyStepPx = stepPx;
                const boundPx = Math.max(landingLimitPx, 1800 * (dtMs / 1000));
                if (stepPx - boundPx > maxAnyStepExcess) maxAnyStepExcess = stepPx - boundPx;
                if (isLand) {
                    if (stepPx > maxLandingStepPx) maxLandingStepPx = stepPx;
                    if (tSinceKey <= 600 && stepPx > maxEarly600LandingPx) maxEarly600LandingPx = stepPx;
                }
                if (inWin && prevFeet && prevInStance[i] && r.lp.legs[i].inStance && stepPx >= 1e-7) {
                    nonSlip = false;
                }
            }
            prevFeet = r.lp.legs.map((l) => ({ x: l.footWorld.x, y: l.footWorld.y }));
            prevInStance = r.lp.legs.map((l) => l.inStance);
        };

        let elapsed = 0;
        while (elapsed < 3000) {
            const d = dtNextMs();
            recordStep(d, stepFrame(d), false);
            elapsed += d;
            if (netState.lastSelf && Math.hypot(netState.lastSelf.vx, netState.lastSelf.vy) > 50) break;
        }
        elapsed = 0;
        while (elapsed < 350) {
            const d = dtNextMs();
            recordStep(d, stepFrame(d), false);
            elapsed += d;
        }

        const pL: number[] = [],
            pR: number[] = [],
            qL: number[] = [],
            qR: number[] = [];
        const stD = { x: 0, y: dirY },
            stN = { x: -dirY, y: 0 };
        elapsed = 0;
        while (elapsed < 1250) {
            const d = dtNextMs();
            const r = stepFrame(d);
            recordStep(d, r, true);
            const rel = (i: number): Point => sub2(r.lp.legs[i].footWorld, r.body);
            pL.push(dot2(rel(0), stD));
            pR.push(dot2(rel(1), stD));
            qL.push(dot2(rel(0), stN));
            qR.push(dot2(rel(1), stN));
            elapsed += d;
        }
        return {
            corr: corrOf(pL, pR),
            stdOK: stdDevOfNumbers(pL) > stdDevOfNumbers(qL) + 1.5 && stdDevOfNumbers(pR) > stdDevOfNumbers(qR) + 1.5,
            rows: pL.length,
            nonSlip,
            scaleOk,
            startPhase,
            maxLandingStepPx,
            maxAnyStepPx,
            maxAnyStepExcess,
            maxEarly600LandingPx
        };
    };

    const LANDING_STEP_ASSERT_PX = 30;
    let globalMaxLand = 0,
        globalMaxAny = 0,
        globalMaxExcess = 0,
        globalMaxEarly600Land = 0,
        globalMaxPhaseDev = 0,
        globalMinPair = Infinity,
        globalMinBuckets = 32;

    for (let profileIdx = 0; profileIdx < dtProfiles.length; profileIdx++) {
        for (const corridorMoveMs of [0, 260]) {
            let worstCorr = -1;
            let fails = 0;
            const startPhases: number[] = [];
            let setMaxLand = 0,
                setMaxAny = 0,
                setMaxExcess = 0,
                setScaleOk = true,
                setMaxPhaseDev = 0,
                setMaxEarly600Land = 0;
            for (let k = 0; k < 32; k++) {
                const r = runWindow(profileIdx, k, k % 2 === 0, corridorMoveMs);
                worstCorr = Math.max(worstCorr, r.corr);
                if (!(r.corr < -0.85 && r.stdOK && r.nonSlip && r.rows >= 20)) fails++;
                startPhases.push(r.startPhase);
                setMaxLand = Math.max(setMaxLand, r.maxLandingStepPx);
                setMaxEarly600Land = Math.max(setMaxEarly600Land, r.maxEarly600LandingPx);
                setMaxAny = Math.max(setMaxAny, r.maxAnyStepPx);
                setMaxExcess = Math.max(setMaxExcess, r.maxAnyStepExcess);
                setScaleOk = setScaleOk && r.scaleOk;
                setMaxPhaseDev = Math.max(setMaxPhaseDev, circularDistAbs(r.startPhase, k / 32));
            }
            assert.equal(
                fails,
                0,
                `${dtProfiles[profileIdx].name} corridorMoveMs=${corridorMoveMs}: окон вне нормы ${fails}/32, худший corrOf=${worstCorr.toFixed(4)} (нужно < -0.85 с запасом к -0.8)`
            );

            const buckets = new Set(startPhases.map((p) => Math.round(fract01(p) * 32) % 32)).size;
            const minPair = minCircularPairwise(startPhases);
            assert.equal(
                buckets,
                32,
                `${dtProfiles[profileIdx].name} cm=${corridorMoveMs}: 32 уникальные корзины round(phase*32)%32`
            );
            assert.ok(
                setMaxPhaseDev < 1 / 64,
                `${dtProfiles[profileIdx].name} cm=${corridorMoveMs}: |startPhase - k/32| < 1/64 на каждом k (макс ${setMaxPhaseDev.toFixed(5)})`
            );
            assert.ok(
                minPair >= 1 / 64,
                `${dtProfiles[profileIdx].name} cm=${corridorMoveMs}: мин. попарное расстояние фаз по кругу >= 1/64 (факт ${minPair.toFixed(5)})`
            );
            assert.equal(
                setScaleOk,
                true,
                `${dtProfiles[profileIdx].name} cm=${corridorMoveMs}: scaleX === scaleY === 1 на всех кадрах включая переход`
            );
            assert.ok(
                setMaxLand <= LANDING_STEP_ASSERT_PX + 1e-9,
                `${dtProfiles[profileIdx].name} cm=${corridorMoveMs}: макс. шаг стопы на посадке <= ${LANDING_STEP_ASSERT_PX} px (факт ${setMaxLand.toFixed(3)} px)`
            );
            assert.ok(
                setMaxEarly600Land <= LANDING_STEP_ASSERT_PX + 1e-9,
                `${dtProfiles[profileIdx].name} cm=${corridorMoveMs}: макс. шаг стопы на посадке за 0..600 мс <= ${LANDING_STEP_ASSERT_PX} px (факт ${setMaxEarly600Land.toFixed(3)} px)`
            );
            assert.ok(
                setMaxExcess <= 1e-9,
                `${dtProfiles[profileIdx].name} cm=${corridorMoveMs}: шаг стопы <= max(${LANDING_STEP_ASSERT_PX}, 1800*dt) на каждом кадре (превышение ${setMaxExcess.toFixed(4)} px)`
            );

            globalMaxLand = Math.max(globalMaxLand, setMaxLand);
            globalMaxAny = Math.max(globalMaxAny, setMaxAny);
            globalMaxExcess = Math.max(globalMaxExcess, setMaxExcess);
            globalMaxEarly600Land = Math.max(globalMaxEarly600Land, setMaxEarly600Land);
            globalMaxPhaseDev = Math.max(globalMaxPhaseDev, setMaxPhaseDev);
            globalMinPair = Math.min(globalMinPair, minPair);
            globalMinBuckets = Math.min(globalMinBuckets, buckets);
        }
    }
    t.diagnostic(
        `P2b метрики теста: minBuckets=${globalMinBuckets}/32, max|startPhase-k/32|=${globalMaxPhaseDev.toFixed(5)}, minPairwiseCircular=${globalMinPair.toFixed(5)}, maxLandingStepPx=${globalMaxLand.toFixed(3)} (за 0..600 мс ${globalMaxEarly600Land.toFixed(3)}), maxAnyStepPx=${globalMaxAny.toFixed(3)}, maxAnyStepExcess=${globalMaxExcess.toFixed(4)}`
    );
});

const microDriftDtMsOf = (mode: string, rng: () => number): number => {
    if (mode === 'steady60') return 1000 / 60;
    if (mode === 'jitter') return 14 + 6 * rng();
    if (mode === 'mixed') return rng() < 0.25 ? 28 + 6 * rng() : 13 + 5 * rng();
    return 1000 / 30; // steady30
};

const runHeroLegIdleMicroDrift = (opts: {
    speed: number;
    dir: number;
    dtMode: string;
    speedModAmp: number;
    seed: number;
}): {
    idleDirectPostWarmFrames: number;
    landingsTotal: number;
    landingsPostWarm: number;
    maxLandStepAll: number;
    maxLandStepPostWarm: number;
    maxAnyStepPostWarm: number;
    maxAnchoredSlipPx: number;
    anchoredSlipMeasurements: number;
    scaleOk: boolean;
    teleportsAfterFirst: number;
} => {
    const { speed, dir, dtMode, speedModAmp, seed } = opts;
    const state = createHeroLegGaitState();
    const rng = mulberry32(seed);
    const sL = makeLegSpriteMock(),
        sR = makeLegSpriteMock();
    let y = 3000,
        simMs = 0,
        frameIdx = 0;
    let prevL: Point | null = null,
        prevR: Point | null = null,
        prevSt: [boolean, boolean] = [false, false],
        prevAnch: [boolean, boolean] = [false, false];
    let idleDirectPostWarmFrames = 0,
        landingsTotal = 0,
        landingsPostWarm = 0,
        maxLandStepAll = 0,
        maxLandStepPostWarm = 0,
        maxAnyStepPostWarm = 0,
        maxAnchoredSlipPx = 0,
        anchoredSlipMeasurements = 0,
        scaleOk = true,
        teleportsAfterFirst = 0;

    const totalMs = 12_000;
    while (simMs < totalMs - 1e-9) {
        frameIdx++;
        const dtMs = microDriftDtMsOf(dtMode, rng);
        simMs += dtMs;
        const tSec = simMs / 1000;
        const v = speed + speedModAmp * Math.sin(2 * Math.PI * 0.9 * tSec);
        y += dir * v * (dtMs / 1000) + 0.6 * 30 * (dtMs / 1000) * Math.sin(2 * Math.PI * 2.3 * tSec);
        const x = 3000 + 0.6 * Math.sin(2 * Math.PI * 1.3 * tSec);
        const lp = stepHeroLegGait(state, {
            x,
            y,
            rotation: 0,
            teleportSeq: 1,
            dtSec: dtMs / 1000,
            gait: 'idle'
        });
        if (frameIdx > 1 && lp.teleportedThisFrame) teleportsAfterFirst++;
        applyHeroLegsPose(sL, sR, lp.legs);
        if (sL.scaleX !== 1 || sL.scaleY !== 1 || sR.scaleX !== 1 || sR.scaleY !== 1) scaleOk = false;

        const nowL = { x: sL.x, y: sL.y },
            nowR = { x: sR.x, y: sR.y };
        for (let legIdx = 0; legIdx < 2; legIdx++) {
            const prevF = legIdx === 0 ? prevL : prevR;
            const curF = legIdx === 0 ? nowL : nowR;
            const stepPx = prevF ? Math.hypot(curF.x - prevF.x, curF.y - prevF.y) : 0;
            const curSt = lp.legs[legIdx].inStance;
            const isLand = frameIdx > 1 && !prevSt[legIdx] && curSt;
            if (prevAnch[legIdx] && lp.legs[legIdx].anchored) anchoredSlipMeasurements++;
            if (prevAnch[legIdx] && lp.legs[legIdx].anchored && stepPx > maxAnchoredSlipPx) {
                maxAnchoredSlipPx = stepPx;
            }
            if (isLand) {
                landingsTotal++;
                if (stepPx > maxLandStepAll) maxLandStepAll = stepPx;
                if (simMs >= 2000) {
                    landingsPostWarm++;
                    if (stepPx > maxLandStepPostWarm) maxLandStepPostWarm = stepPx;
                }
            }
            if (simMs >= 2000 && stepPx > maxAnyStepPostWarm) maxAnyStepPostWarm = stepPx;
        }
        prevL = nowL;
        prevR = nowR;
        prevSt = [lp.legs[0].inStance, lp.legs[1].inStance];
        prevAnch = [lp.legs[0].anchored, lp.legs[1].anchored];
        if (simMs >= 2000 && state.idleDirect) idleDirectPostWarmFrames++;
    }

    return {
        idleDirectPostWarmFrames,
        landingsTotal,
        landingsPostWarm,
        maxLandStepAll,
        maxLandStepPostWarm,
        maxAnyStepPostWarm,
        maxAnchoredSlipPx,
        anchoredSlipMeasurements,
        scaleOk,
        teleportsAfterFirst
    };
};

test('P2c heroLegGait: медленный боковой idle/idleDirect микродрейф — посадочный кап не повышает idle-кап, без скачков стоп', (t) => {
    const LANDING_STEP_MAX_PX = 12;
    const ANY_STEP_POSTWARM_MAX_PX = 12;

    let globalMaxLandAll = 0,
        globalMaxLandPost = 0,
        globalMaxAnyPost = 0,
        globalMaxAnchSlip = 0,
        minIdleDirectFrames = Infinity,
        minLandings = Infinity,
        minLandingsPostWarm = Infinity,
        minAnchoredSlipMeasurements = Infinity;
    let caseIdx = 0;
    for (const speed of [25, 28, 32]) {
        for (const dir of [1, -1]) {
            for (const dtMode of ['steady60', 'jitter', 'mixed', 'steady30']) {
                const label = `speed=${speed} dir=${dir} ${dtMode} mod=${[0, 4, 8][caseIdx % 3]}`;
                const r = runHeroLegIdleMicroDrift({
                    speed,
                    dir,
                    dtMode,
                    speedModAmp: [0, 4, 8][caseIdx % 3],
                    seed: 20260 + caseIdx * 101
                });
                caseIdx++;
                // Check mode reachability (true both before and after the fix; Red fails on the foot step below).
                assert.equal(r.scaleOk, true, `${label}: scaleX === scaleY === 1 на всех кадрах`);
                assert.equal(r.teleportsAfterFirst, 0, `${label}: без телепортов/сбросов после первого кадра`);
                assert.ok(
                    r.idleDirectPostWarmFrames >= 50,
                    `${label}: idleDirect реально активен после 2 с прогрева (кадров ${r.idleDirectPostWarmFrames})`
                );
                assert.ok(
                    r.landingsTotal >= 4,
                    `${label}: ноги шагают в режиме idleDirect (посадок ${r.landingsTotal})`
                );
                assert.ok(
                    r.landingsPostWarm >= 1,
                    `${label}: переходов !prevInStance → inStance после 2 с прогрева >= 1 (факт ${r.landingsPostWarm}, без стартовой стойки)`
                );
                assert.ok(
                    r.anchoredSlipMeasurements > 0,
                    `${label}: non-slip якорей измерялся на ненулевом числе удержанных пар (измерений ${r.anchoredSlipMeasurements} > 0)`
                );
                assert.ok(
                    r.maxAnchoredSlipPx < 1e-7,
                    `${label}: non-slip захваченных стоп в стойке < 1e-7 (факт ${r.maxAnchoredSlipPx})`
                );

                // Actual cap check: slow idle cap (~max(50, 2*feedSpeed)) must not be overwritten with 30/dtRaw.
                assert.ok(
                    r.maxLandStepAll <= LANDING_STEP_MAX_PX + 1e-9,
                    `${label}: макс. шаг стопы на посадке <= ${LANDING_STEP_MAX_PX} px (факт ${r.maxLandStepAll.toFixed(3)} px)`
                );
                assert.ok(
                    r.maxLandStepPostWarm <= LANDING_STEP_MAX_PX + 1e-9,
                    `${label}: макс. шаг посадки после 2 с <= ${LANDING_STEP_MAX_PX} px (факт ${r.maxLandStepPostWarm.toFixed(3)} px)`
                );
                assert.ok(
                    r.maxAnyStepPostWarm <= ANY_STEP_POSTWARM_MAX_PX + 1e-9,
                    `${label}: макс. шаг любой стопы после 2 с <= ${ANY_STEP_POSTWARM_MAX_PX} px (факт ${r.maxAnyStepPostWarm.toFixed(3)} px)`
                );

                globalMaxLandAll = Math.max(globalMaxLandAll, r.maxLandStepAll);
                globalMaxLandPost = Math.max(globalMaxLandPost, r.maxLandStepPostWarm);
                globalMaxAnyPost = Math.max(globalMaxAnyPost, r.maxAnyStepPostWarm);
                globalMaxAnchSlip = Math.max(globalMaxAnchSlip, r.maxAnchoredSlipPx);
                minIdleDirectFrames = Math.min(minIdleDirectFrames, r.idleDirectPostWarmFrames);
                minLandings = Math.min(minLandings, r.landingsTotal);
                minLandingsPostWarm = Math.min(minLandingsPostWarm, r.landingsPostWarm);
                minAnchoredSlipMeasurements = Math.min(minAnchoredSlipMeasurements, r.anchoredSlipMeasurements);
            }
        }
    }
    t.diagnostic(
        `P2c микродрейф: 24 случая, minIdleDirectFrames(>2с)=${minIdleDirectFrames}, minLandings(без стартовой)=${minLandings}, minLandingsPostWarm=${minLandingsPostWarm}, minAnchoredSlipMeasurements=${minAnchoredSlipMeasurements}, maxLandStepAll=${globalMaxLandAll.toFixed(3)} (после 2с ${globalMaxLandPost.toFixed(3)}), maxAnyStepPostWarm=${globalMaxAnyPost.toFixed(3)} (пороги ${LANDING_STEP_MAX_PX}/${ANY_STEP_POSTWARM_MAX_PX}), maxAnchoredSlip=${globalMaxAnchSlip}`
    );
});

test('P2c heroLegGait: длительный покой → стрейф сразу из idle и с задержкой серверного gait 200–300 мс — антифаза, non-slip, шаги, завершение alignAfterIdle', (t) => {
    const dtProfs: ReadonlyArray<{ name: string; nextDtMs: (rng: () => number) => number }> = [
        { name: 'steady60', nextDtMs: () => 1000 / 60 },
        { name: 'jitter14-20', nextDtMs: (rng) => 14 + 6 * rng() },
        { name: 'jitter14-20-hitches', nextDtMs: (rng) => (rng() < 0.04 ? 32 + 20 * rng() : 14 + 6 * rng()) },
        { name: 'mixed30-60', nextDtMs: (rng) => (rng() < 0.25 ? 28 + 6 * rng() : 13 + 5 * rng()) }
    ];
    const resumeMaxFrames: number = heroLegMod.HERO_LEG_RESUME_MAX_FRAMES;

    const runRestStrafe = (opts: {
        profileIdx: number;
        dirY: number;
        gaitDelayMs: number;
        immediateGait: boolean;
        seed: number;
    }): {
        idleRestHoldAtKey: boolean;
        alignFalseAtKey: boolean;
        alignFalseAtEnd: boolean;
        alignMaxRunAfterKey: number;
        alignFramesTotalAfterKey: number;
        scaleOkAll: boolean;
        nonSlipWin: boolean;
        corr: number;
        stdOK: boolean;
        rows: number;
        maxWinLand: number;
        winLandingsCount: number;
        winAnchoredSlipChecks: number;
        winMaxAnchoredSlipPx: number;
        winNonSlipChecks: number;
        maxExcessFromKey: number;
        firstStrafeGaitMs: number | null;
    } => {
        const { profileIdx, dirY, gaitDelayMs, immediateGait, seed } = opts;
        const rng = mulberry32(seed);
        const dtNextMs = (): number => dtProfs[profileIdx].nextDtMs(rng);
        const transitMs = (): number => 8 + 16 * rng();

        const world = makeCleanWorld(7, 42);
        const serverP = placePlayer(world, 'p1', 3000, 3000);
        const pred = new LocalHeroPredictor({ x: 3000, y: 3000 }, 0);
        pred.snapTo(3000, 3000);
        const legState = createHeroLegGaitState();
        const walkAnim = new walkMod.HeroWalkAnimator();

        let simNowMs = 0,
            serverAccMs = 0,
            snapAccMs = 0,
            sendAccMs = 0,
            nextSeq = 0;
        const inputQueue: Array<{ at: number; input: ReturnType<typeof baseInput> }> = [];
        const snapQueue: Array<{ at: number; serverT: number; self: SelfState; ack: number }> = [];
        let lastInput = baseInput({ seq: 0 });
        const curMove: Point = { x: 0, y: 0 };
        const aimAngle = 0;
        const netState: { pendingSnap: (typeof snapQueue)[number] | null; lastSelf: SelfState | null } = {
            pendingSnap: null,
            lastSelf: null
        };
        const gaitHist: Array<{ t: number; g: HeroGait }> = [];
        const strafeState = { active: false };

        const deliverWorld = (ms: number): void => {
            let rem = ms;
            while (rem > 1e-9) {
                const h = Math.min(rem, 1);
                simNowMs += h;
                sendAccMs += h;
                if (sendAccMs >= 33) {
                    sendAccMs -= 33;
                    inputQueue.push({
                        at: simNowMs + transitMs(),
                        input: baseInput({
                            ...lastInput,
                            seq: nextSeq++,
                            moveX: curMove.x,
                            moveY: curMove.y,
                            aimAngle: pred.renderAngle
                        })
                    });
                }
                while (inputQueue.length > 0 && inputQueue[0].at <= simNowMs) {
                    const item = inputQueue.shift();
                    if (item) {
                        lastInput = item.input;
                        world.applyInput(serverP, item.input);
                    }
                }
                while (snapQueue.length > 0 && snapQueue[0].at <= simNowMs) {
                    const s = snapQueue.shift();
                    if (s) {
                        netState.pendingSnap = s;
                        netState.lastSelf = s.self;
                    }
                }
                serverAccMs += h;
                while (serverAccMs >= STEP_MS - 1e-9) {
                    serverAccMs -= STEP_MS;
                    world.step(STEP_SECONDS, simNowMs);
                }
                snapAccMs += h;
                while (snapAccMs >= 1000 / 30 - 1e-9) {
                    snapAccMs -= 1000 / 30;
                    snapQueue.push({
                        at: simNowMs + transitMs(),
                        serverT: simNowMs,
                        self: world.buildSelfState(serverP, simNowMs),
                        ack: serverP.tickAckInputSeq
                    });
                }
                rem -= h;
            }
        };

        const sL = makeLegSpriteMock(),
            sR = makeLegSpriteMock();

        const stepFrame = (dtMs: number): { lp: HeroLegPoseResult; body: Point; feedGait: HeroGait } => {
            deliverWorld(dtMs);
            if (netState.pendingSnap) {
                const ageMs = Math.min(MAX_FRAME_MS, Math.max(0, simNowMs - netState.pendingSnap.serverT));
                pred.reconcile(netState.pendingSnap.self, ageMs, netState.pendingSnap.ack);
                netState.pendingSnap = null;
            }
            const dtSec = dtMs / 1000;
            pred.advance(dtSec, curMove, false, aimAngle, [], WORLD_SIZE, true, false, 1, true);
            const v = pred.visual();
            const vx = netState.lastSelf ? netState.lastSelf.vx : 0,
                vy = netState.lastSelf ? netState.lastSelf.vy : 0;
            const moveVel = walkMod.slideVelocity(pred.simPos.x, pred.simPos.y, vx, vy, dtSec, []);
            const sw = walkAnim.update(pred.renderAngle, moveVel.vx, moveVel.vy, dtSec, false, serverP.teleportSeq);
            gaitHist.push({ t: simNowMs, g: sw.gait });
            while (gaitHist.length > 2 && gaitHist[0].t < simNowMs - gaitDelayMs - 200) gaitHist.shift();

            let feedGait: HeroGait = sw.gait;
            if (immediateGait && strafeState.active) {
                feedGait = dirY > 0 ? 'strafeDown' : 'strafeUp';
            } else if (!immediateGait && gaitDelayMs > 0) {
                const targetT = simNowMs - gaitDelayMs;
                for (let idx = gaitHist.length - 1; idx >= 0; idx--) {
                    if (gaitHist[idx].t <= targetT) {
                        feedGait = gaitHist[idx].g;
                        break;
                    }
                }
            }
            const lp = stepHeroLegGait(legState, {
                x: v.x,
                y: v.y,
                rotation: pred.renderAngle,
                dtSec,
                teleportSeq: serverP.teleportSeq,
                gait: feedGait
            });
            applyHeroLegsPose(sL, sR, lp.legs);
            return {
                lp,
                body: { x: v.x, y: v.y },
                feedGait
            };
        };

        // Long stationary rest before pressing (350 ms initialization + 1250 ms rest ≥ 1 s).
        let el = 0;
        while (el < 350 + 1250) {
            const d = dtNextMs();
            stepFrame(d);
            el += d;
        }
        const idleRestHoldAtKey = legState.idleRestHold;
        const alignFalseAtKey = !legState.alignAfterIdle;

        strafeState.active = true;
        curMove.x = 0;
        curMove.y = dirY;
        const keySimNowMs = simNowMs;
        let prevFeet: Point[] = legState.biped.footWorld.map((f) => ({ x: f.x, y: f.y })),
            prevInStance: boolean[] = legState.biped.wasInStance.map((v) => v);
        let scaleOkAll = true,
            nonSlipWin = true,
            maxWinLand = 0,
            maxExcessFromKey = 0,
            alignMaxRunAfterKey = 0,
            alignFramesTotalAfterKey = 0,
            alignCur = 0,
            winLandingsCount = 0,
            winAnchoredSlipChecks = 0,
            winMaxAnchoredSlipPx = 0,
            winNonSlipChecks = 0;
        let prevAnchWin: boolean[] = [false, false];
        let firstStrafeGaitMs: number | null = null;
        const pL: number[] = [],
            pR: number[] = [],
            qL: number[] = [],
            qR: number[] = [];
        const stD = { x: 0, y: dirY },
            stN = { x: -dirY, y: 0 };

        el = 0;
        while (el < 350 + 1250) {
            const d = dtNextMs();
            const r = stepFrame(d);
            el += d;
            const tKey = simNowMs - keySimNowMs;
            if (firstStrafeGaitMs === null && (r.feedGait === 'strafeUp' || r.feedGait === 'strafeDown')) {
                firstStrafeGaitMs = tKey;
            }
            if (legState.alignAfterIdle) {
                alignFramesTotalAfterKey++;
                alignCur++;
                if (alignCur > alignMaxRunAfterKey) alignMaxRunAfterKey = alignCur;
            } else {
                alignCur = 0;
            }
            if (sL.scaleX !== 1 || sL.scaleY !== 1 || sR.scaleX !== 1 || sR.scaleY !== 1) scaleOkAll = false;

            for (let legIdx = 0; legIdx < 2; legIdx++) {
                const f = r.lp.legs[legIdx].footWorld;
                const stepPx = Math.hypot(f.x - prevFeet[legIdx].x, f.y - prevFeet[legIdx].y);
                const isLand = !prevInStance[legIdx] && r.lp.legs[legIdx].inStance;
                maxExcessFromKey = Math.max(maxExcessFromKey, stepPx - Math.max(30, 1800 * (d / 1000)));
                if (tKey >= 350) {
                    if (isLand) winLandingsCount++;
                    if (isLand && stepPx > maxWinLand) maxWinLand = stepPx;
                    if (prevInStance[legIdx] && r.lp.legs[legIdx].inStance) winNonSlipChecks++;
                    if (prevInStance[legIdx] && r.lp.legs[legIdx].inStance && stepPx >= 1e-7) nonSlipWin = false;
                    if (prevAnchWin[legIdx] && r.lp.legs[legIdx].anchored) {
                        winAnchoredSlipChecks++;
                        if (stepPx > winMaxAnchoredSlipPx) winMaxAnchoredSlipPx = stepPx;
                    }
                }
            }
            prevAnchWin = r.lp.legs.map((l) => l.anchored);
            if (tKey >= 350) {
                const rel0 = sub2(r.lp.legs[0].footWorld, r.body),
                    rel1 = sub2(r.lp.legs[1].footWorld, r.body);
                pL.push(dot2(rel0, stD));
                pR.push(dot2(rel1, stD));
                qL.push(dot2(rel0, stN));
                qR.push(dot2(rel1, stN));
            }
            prevFeet = r.lp.legs.map((l) => ({ x: l.footWorld.x, y: l.footWorld.y }));
            prevInStance = r.lp.legs.map((l) => l.inStance);
        }

        return {
            idleRestHoldAtKey,
            alignFalseAtKey,
            alignFalseAtEnd: !legState.alignAfterIdle,
            alignMaxRunAfterKey,
            alignFramesTotalAfterKey,
            scaleOkAll,
            nonSlipWin,
            corr: corrOf(pL, pR),
            stdOK: stdDevOfNumbers(pL) > stdDevOfNumbers(qL) + 1.5 && stdDevOfNumbers(pR) > stdDevOfNumbers(qR) + 1.5,
            rows: pL.length,
            maxWinLand,
            winLandingsCount,
            winAnchoredSlipChecks,
            winMaxAnchoredSlipPx,
            winNonSlipChecks,
            maxExcessFromKey,
            firstStrafeGaitMs
        };
    };

    const variants: ReadonlyArray<{ label: string; gaitDelayMs: number; immediateGait: boolean }> = [
        { label: 'мгновенный input.gait стрейфа (0 мс)', gaitDelayMs: 0, immediateGait: true },
        { label: 'серверный gait из walkAnim без добавки', gaitDelayMs: 0, immediateGait: false },
        { label: 'серверный gait +200 мс задержки', gaitDelayMs: 200, immediateGait: false },
        { label: 'серверный gait +300 мс задержки', gaitDelayMs: 300, immediateGait: false }
    ];

    let globalWorstCorr = -1,
        globalMaxWinLand = 0,
        globalMaxAlignRun = 0,
        globalMaxExcess = 0,
        minGaitArrive = Infinity,
        maxGaitArrive = 0;
    for (let profileIdx = 0; profileIdx < dtProfs.length; profileIdx++) {
        for (const dirY of [-1, 1]) {
            for (const v of variants) {
                const label = `${dtProfs[profileIdx].name} dirY=${dirY} ${v.label}`;
                const r = runRestStrafe({
                    profileIdx,
                    dirY,
                    gaitDelayMs: v.gaitDelayMs,
                    immediateGait: v.immediateGait,
                    seed: 7700 + profileIdx * 1009 + (dirY > 0 ? 5 : 0) + v.gaitDelayMs
                });
                assert.equal(
                    r.idleRestHoldAtKey,
                    true,
                    `${label}: перед стрейфом длительный покой с idleRestHold=true`
                );
                assert.equal(r.alignFalseAtKey, true, `${label}: перед стрейфом alignAfterIdle=false`);
                assert.equal(
                    r.scaleOkAll,
                    true,
                    `${label}: scaleX === scaleY === 1 на всех кадрах с первого кадра стрейфа`
                );
                assert.equal(r.nonSlipWin, true, `${label}: non-slip стойки < 1e-7 в окне 350..1600 мс`);
                assert.ok(
                    r.winNonSlipChecks >= 1,
                    `${label}: non-slip стойки проверялся на ненулевом числе пар в окне (проверок ${r.winNonSlipChecks} >= 1)`
                );
                assert.ok(
                    r.winAnchoredSlipChecks >= 1,
                    `${label}: удержанных пар якоря в окне >= 1 (факт ${r.winAnchoredSlipChecks}) — измерение non-slip якорей невакуумно`
                );
                assert.ok(
                    r.winMaxAnchoredSlipPx < 1e-7,
                    `${label}: non-slip удержанного якоря в окне < 1e-7 (факт ${r.winMaxAnchoredSlipPx})`
                );
                assert.ok(r.rows >= 20, `${label}: строк окна >= 20 (факт ${r.rows})`);
                assert.ok(
                    r.corr < -0.85,
                    `${label}: corrOf(pL, pR) < -0.85 в окне 350..1600 мс (факт ${r.corr.toFixed(4)})`
                );
                assert.ok(r.stdOK, `${label}: std(p) > std(q) + 1.5 в окне (стопы шагают вдоль пути)`);
                assert.ok(
                    r.winLandingsCount >= 1,
                    `${label}: посадок (переходов в стойку) в измерительном окне >= 1 (факт ${r.winLandingsCount}) — maxWinLand не вакуумный`
                );
                assert.ok(
                    r.maxWinLand <= 30 + 1e-9,
                    `${label}: макс. шаг посадки в окне <= 30 px (факт ${r.maxWinLand.toFixed(3)} px)`
                );
                assert.ok(
                    r.maxExcessFromKey <= 1e-9,
                    `${label}: шаг стопы <= max(30, 1800*dtRaw) с первого кадра стрейфа (превышение ${r.maxExcessFromKey.toFixed(4)} px)`
                );
                assert.ok(
                    r.alignMaxRunAfterKey <= resumeMaxFrames,
                    `${label}: alignAfterIdle не держится дольше HERO_LEG_RESUME_MAX_FRAMES=${resumeMaxFrames} (макс подряд ${r.alignMaxRunAfterKey})`
                );
                assert.equal(
                    r.alignMaxRunAfterKey,
                    0,
                    `${label}: на стрейфе за весь прогон 0..1600 мс alignAfterIdle не включается ни разу (макс. подряд ${r.alignMaxRunAfterKey})`
                );
                assert.equal(
                    r.alignFramesTotalAfterKey,
                    0,
                    `${label}: суммарно кадров alignAfterIdle на стрейфе 0..1600 мс === 0 (факт ${r.alignFramesTotalAfterKey})`
                );
                assert.equal(r.alignFalseAtEnd, true, `${label}: alignAfterIdle завершён к концу окна`);
                const firstGaitMs = r.firstStrafeGaitMs;
                assert.ok(
                    firstGaitMs !== null,
                    `${label}: feedGait стрейфа (strafeUp/strafeDown) реально пришёл за окно (firstStrafeGaitMs !== null)`
                );
                assert.ok(
                    firstGaitMs > 0 && firstGaitMs < 1600 && firstGaitMs >= v.gaitDelayMs,
                    `${label}: firstStrafeGaitMs=${firstGaitMs.toFixed(1)} мс > 0, < 1600 мс и >= gaitDelayMs=${v.gaitDelayMs} мс`
                );

                globalWorstCorr = Math.max(globalWorstCorr, r.corr);
                globalMaxWinLand = Math.max(globalMaxWinLand, r.maxWinLand);
                globalMaxAlignRun = Math.max(globalMaxAlignRun, r.alignMaxRunAfterKey);
                globalMaxExcess = Math.max(globalMaxExcess, r.maxExcessFromKey);
                minGaitArrive = Math.min(minGaitArrive, firstGaitMs);
                maxGaitArrive = Math.max(maxGaitArrive, firstGaitMs);
            }
        }
    }

    // Separately check the non-vacuous alignAfterIdle lifecycle: fwd from long rest enables and completes it within the cap.
    for (const dtMode of ['steady60', 'jitter'] as const) {
        let bestMaxRun = 0;
        for (let runIdx = 0; runIdx < 8; runIdx++) {
            const st = createHeroLegGaitState();
            const rng = mulberry32(4100 + runIdx * 73);
            const dtSecOf = (): number => (dtMode === 'steady60' ? 1000 / 60 : 14 + 6 * rng()) / 1000;
            let x = 3000;
            for (let i = 0; i < 90; i++) {
                stepHeroLegGait(st, { x, y: 3000, rotation: 0, dtSec: dtSecOf(), teleportSeq: 1, gait: 'idle' });
            }
            assert.equal(st.idleRestHold, true, `fwd из покоя (${dtMode}): idleRestHold=true перед стартом`);
            let alignRun = 0,
                alignTotalFramesRun = 0,
                sawAlign = false;
            for (let i = 0; i < 180; i++) {
                const dtSec = dtSecOf();
                x += 300 * dtSec;
                stepHeroLegGait(st, { x, y: 3000, rotation: 0, dtSec, teleportSeq: 1, gait: 'fwd' });
                if (st.alignAfterIdle) {
                    alignRun++;
                    alignTotalFramesRun++;
                    sawAlign = true;
                    if (alignRun > bestMaxRun) bestMaxRun = alignRun;
                } else {
                    alignRun = 0;
                }
            }
            assert.equal(sawAlign, true, `fwd из покоя (${dtMode} #${runIdx}): alignAfterIdle реально включался`);
            assert.ok(
                alignTotalFramesRun > 0 && alignTotalFramesRun <= resumeMaxFrames,
                `fwd из покоя (${dtMode} #${runIdx}): суммарно кадров alignAfterIdle ${alignTotalFramesRun} в (0, ${resumeMaxFrames}]`
            );
            assert.equal(st.alignAfterIdle, false, `fwd из покоя (${dtMode} #${runIdx}): alignAfterIdle завершён`);
        }
        assert.ok(
            bestMaxRun <= resumeMaxFrames,
            `fwd из покоя (${dtMode}): макс. подряд alignAfterIdle ${bestMaxRun} <= ${resumeMaxFrames}`
        );
        t.diagnostic(
            `P2c fwd из покоя (${dtMode}): alignAfterIdle активировался, макс. подряд ${bestMaxRun} кадров (кап ${resumeMaxFrames}), завершён`
        );
    }

    t.diagnostic(
        `P2c покой→стрейф: 32 прогона (4 dt × 2 dir × 4 варианта задержки gait 0/натурал/200/300 мс), худший corr=${globalWorstCorr.toFixed(4)} (< -0.85), maxLandWin=${globalMaxWinLand.toFixed(3)} (<=30), maxAnyExcess=${globalMaxExcess.toFixed(4)}, maxAlignRun=${globalMaxAlignRun}, приход feedGait=${minGaitArrive.toFixed(0)}..${maxGaitArrive.toFixed(0)} мс от keyDown`
    );
});
