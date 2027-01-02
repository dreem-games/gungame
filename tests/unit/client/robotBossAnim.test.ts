import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { BOSS_MUZZLE_LOCAL_X, BOSS_MUZZLE_LOCAL_Y } from '../../../shared/constants.ts';
import { RemoteInterpolator } from '../../../shared/interpolator.ts';
import type { BipedGaitParams, BipedGaitTune } from '../../../src/view/bipedGait.ts';
import { readPngRgba } from '../pngRgba.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const artMod = await loadSrcModule<typeof import('../../../src/view/robotBossArt.ts')>('src/view/robotBossArt.ts');
const gaitMod = await loadSrcModule<typeof import('../../../src/view/bipedGait.ts')>('src/view/bipedGait.ts');
const animMod = await loadSrcModule<typeof import('../../../src/view/robotBossAnim.ts')>('src/view/robotBossAnim.ts');
const servoMod = await loadSrcModule<typeof import('../../../src/view/robotServo.ts')>('src/view/robotServo.ts');
const bossViewMod = await loadSrcModule<typeof import('../../../src/view/bossView.ts')>('src/view/bossView.ts');

const {
    RB_ARM_L_LAYER,
    RB_ARM_R_LAYER,
    RB_BACKPACK,
    RB_EYE_LOCAL,
    RB_GAIT,
    RB_GAIT_TUNE,
    RB_HEAD_LAYER,
    RB_HEAD_PIVOT_LOCAL,
    RB_LEG_LAYER,
    RB_PIVOT_LOCAL,
    RB_TORSO_LAYER
} = artMod;

const { createBipedState, computeBipedLegBase, stepBipedGait, angleDiffRad: bipedAngleDiff } = gaitMod;

const {
    createRobotBossAnimState,
    stepRobotBossAnim,
    createRobotStepSoundState,
    stepRobotBossSounds,
    computeRobotSuspensionOffsetPx,
    bossMuzzlePosition,
    angleDiffRad,
    canonicalAngle,
    placeLocalOnBody
} = animMod;

const {
    createRobotTurnServoState,
    stepRobotTurnServo,
    stopRobotTurnServo,
    ROBOT_TURN_ENTER_OMEGA,
    ROBOT_TURN_EXIT_OMEGA
} = servoMod;

interface ManifestSpec {
    key: string;
    width: number;
    height: number;
    originX: number;
    originY: number;
    displayWidth: number;
    displayHeight: number;
    sourceCrop?: number[];
    pivotLocal?: { x: number; y: number };
    footLength?: number;
}

const manifest = JSON.parse(
    fs.readFileSync(fileURLToPath(new URL('../../../tools/robot-boss-src/manifest.json', import.meta.url)), 'utf8')
) as {
    pivotLocal: { x: number; y: number };
    RB_EYE_LOCAL: { x: number; y: number };
    RB_BACKPACK: typeof RB_BACKPACK;
    specs: ManifestSpec[];
};

function specByKey(key: string): ManifestSpec {
    const s = manifest.specs.find((item) => item.key === key);
    assert.ok(s, `manifest содержит спеку ${key}`);
    return s;
}

function makeFakeServoManager(mode: 'ok' | 'false' | 'null' | 'throw' = 'ok') {
    const handles: Array<{
        key: string;
        loop: boolean;
        initVolume: number;
        volume: number;
        isPlaying: boolean;
        playCalls: number;
        stopCalls: number;
        destroyCalls: number;
        setVolumeCalls: number;
        play(): boolean;
        stop(): boolean;
        setVolume(v: number): unknown;
        destroy(): void;
    }> = [];
    let addCalls = 0;
    const mgr = {
        add(key: string, config: { loop: boolean; volume: number }) {
            addCalls += 1;
            if (mode === 'null') return null;
            const h = {
                key,
                loop: config.loop,
                initVolume: config.volume,
                volume: config.volume,
                isPlaying: false,
                playCalls: 0,
                stopCalls: 0,
                destroyCalls: 0,
                setVolumeCalls: 0,
                play() {
                    h.playCalls += 1;
                    if (mode === 'throw') throw new Error('synthetic play failure');
                    if (mode === 'false') return false;
                    h.isPlaying = true;
                    return true;
                },
                stop() {
                    h.stopCalls += 1;
                    h.isPlaying = false;
                    return true;
                },
                setVolume(v: number) {
                    h.setVolumeCalls += 1;
                    h.volume = v;
                    return h;
                },
                destroy() {
                    h.destroyCalls += 1;
                }
            };
            handles.push(h);
            return h;
        }
    };
    return {
        mgr,
        handles,
        getAddCalls: () => addCalls
    };
}

const SERVO_BASE_INPUT = {
    distPx: 100,
    sfxVolumeScale: 1,
    audioUnlocked: true,
    keyReady: true,
    aimJump: false,
    teleported: false,
    isDead: false
};

function servoInput(over: Partial<Parameters<typeof servoMod.stepRobotTurnServo>[2]> = {}) {
    return { dtSec: 1 / 60, torsoOmegaRadPerSec: 3, ...SERVO_BASE_INPUT, ...over };
}

// ---------- Constant parity with manifest.json (strict double ===) ----------

test('robotBossArt: origin/pivot/size/crop/RB_EYE_LOCAL/RB_BACKPACK строго равны manifest.json как IEEE-754 double', () => {
    assert.equal(RB_PIVOT_LOCAL.x, manifest.pivotLocal.x);
    assert.equal(RB_PIVOT_LOCAL.y, manifest.pivotLocal.y);
    assert.equal(RB_HEAD_PIVOT_LOCAL.x, manifest.pivotLocal.x);
    assert.equal(RB_HEAD_PIVOT_LOCAL.y, manifest.pivotLocal.y);
    assert.equal(RB_EYE_LOCAL.x, manifest.RB_EYE_LOCAL.x);
    assert.equal(RB_EYE_LOCAL.y, manifest.RB_EYE_LOCAL.y);
    assert.deepEqual(RB_BACKPACK, manifest.RB_BACKPACK);

    const checks: Array<{ layer: Record<string, unknown>; key: string }> = [
        { layer: RB_TORSO_LAYER, key: 'robot-boss-torso-ok' },
        { layer: RB_HEAD_LAYER, key: 'robot-boss-head' },
        { layer: RB_ARM_L_LAYER, key: 'robot-boss-arm-l-ok' },
        { layer: RB_ARM_R_LAYER, key: 'robot-boss-arm-r-ok' },
        { layer: RB_LEG_LAYER, key: 'robot-boss-leg' }
    ];
    for (const { layer, key } of checks) {
        const sp = specByKey(key);
        assert.equal(layer.textureKey, sp.key);
        assert.equal(layer.width, sp.width, `width ${key}`);
        assert.equal(layer.height, sp.height, `height ${key}`);
        assert.equal(layer.originX, sp.originX, `originX ${key} (${String(layer.originX)} vs ${sp.originX})`);
        assert.equal(layer.originY, sp.originY, `originY ${key} (${String(layer.originY)} vs ${sp.originY})`);
        assert.equal(layer.scale, 1);
        assert.equal(layer.displayWidth, sp.displayWidth);
        assert.equal(layer.displayHeight, sp.displayHeight);
        if (sp.sourceCrop) assert.deepEqual(layer.sourceCrop, sp.sourceCrop);
    }

    // All ok/dmg variants share the exact origin of their manifest counterpart.
    for (const [layer, okKey, dmgKey] of [
        [RB_TORSO_LAYER, 'robot-boss-torso-ok', 'robot-boss-torso-dmg'],
        [RB_ARM_L_LAYER, 'robot-boss-arm-l-ok', 'robot-boss-arm-l-dmg'],
        [RB_ARM_R_LAYER, 'robot-boss-arm-r-ok', 'robot-boss-arm-r-dmg']
    ] as const) {
        const okS = specByKey(okKey);
        const dmgS = specByKey(dmgKey);
        assert.equal(layer.textureKey, okS.key);
        assert.equal(layer.damagedTextureKey, dmgS.key);
        assert.equal(okS.originX, dmgS.originX);
        assert.equal(okS.originY, dmgS.originY);
        assert.deepEqual(layer.pivotLocal, dmgS.pivotLocal);
        if (layer !== RB_TORSO_LAYER) {
            assert.equal(layer.pivotLocal.x, dmgS.pivotLocal!.x);
            assert.equal(layer.pivotLocal.y, dmgS.pivotLocal!.y);
        }
    }
    assert.equal(RB_HEAD_LAYER.pivotLocal.x, specByKey('robot-boss-head').pivotLocal!.x);
    assert.equal(RB_HEAD_LAYER.pivotLocal.y, specByKey('robot-boss-head').pivotLocal!.y);

    assert.equal(RB_LEG_LAYER.originX * RB_LEG_LAYER.width, 16);
    assert.equal(RB_LEG_LAYER.originY * RB_LEG_LAYER.height, 36);
    assert.equal(RB_LEG_LAYER.originX, RB_LEG_LAYER.footLength === 88 ? 0.125 : -1, 'точный originX 0.125 без toFixed');
    assert.equal(RB_LEG_LAYER.footLength, specByKey('robot-boss-leg').footLength);
    assert.equal(RB_LEG_LAYER.hipPx + RB_LEG_LAYER.footLength, 104, 'пиксель центра стопы (104, 36)');
});

// ---------- Muzzle and actual foot-pixel geometry through the Image transform ----------

interface MockImg {
    texture: string;
    x: number;
    y: number;
    rotation: number;
    originX: number;
    originY: number;
    scaleX: number;
    scaleY: number;
    alpha: number;
    visible: boolean;
    active: boolean;
    blendMode: string | number;
    tint: number | null;
    depth: number;
    name: string;
    destroyed: boolean;
    [key: string]: unknown;
}

function makeRobotScene() {
    const images: MockImg[] = [];
    const loops: Array<{
        key: string;
        volume: number;
        isPlaying: boolean;
        stopCalls: number;
        destroyCalls: number;
        playCalls: number;
        setVolume(v: number): unknown;
        play(): boolean;
        stop(): boolean;
        destroy(): void;
    }> = [];
    const fakeCtx = new Proxy({ createRadialGradient: () => ({ addColorStop() {} }) } as Record<string, unknown>, {
        get(target, prop: string) {
            if (prop in target) return target[prop];
            return () => {};
        },
        set(target, prop: string, value) {
            target[prop] = value;
            return true;
        }
    });
    const makeImg = (texture: string): MockImg => {
        const img: MockImg = {
            texture,
            x: 0,
            y: 0,
            rotation: 0,
            originX: 0.5,
            originY: 0.5,
            scaleX: 1,
            scaleY: 1,
            alpha: 1,
            visible: true,
            active: true,
            blendMode: 0,
            tint: null,
            depth: 0,
            name: '',
            destroyed: false
        };
        const chain = (fn: () => void) => () => {
            fn();
            return img;
        };
        img.setOrigin = (x: number, y: number) => {
            img.originX = x;
            img.originY = y;
            return img;
        };
        img.setScale = (x: number, y = x) => {
            img.scaleX = x;
            img.scaleY = y;
            return img;
        };
        img.setPosition = (x: number, y: number) => {
            img.x = x;
            img.y = y;
            return img;
        };
        img.setRotation = (r: number) => {
            img.rotation = r;
            return img;
        };
        img.setAlpha = (a: number) => {
            img.alpha = a;
            return img;
        };
        img.setVisible = (v: boolean) => {
            img.visible = v;
            return img;
        };
        img.setActive = (v: boolean) => {
            img.active = v;
            return img;
        };
        img.setBlendMode = (m: string) => {
            img.blendMode = m;
            return img;
        };
        img.setDepth = (d: number) => {
            img.depth = d;
            return img;
        };
        img.setName = (n: string) => {
            img.name = n;
            return img;
        };
        img.setTexture = (t: string) => {
            img.texture = t;
            return img;
        };
        img.setTint = (t: number) => {
            img.tint = t;
            return img;
        };
        img.clearTint = () => {
            img.tint = null;
            return img;
        };
        img.destroy = chain(() => {
            img.destroyed = true;
        });
        return img;
    };
    const scene = {
        textures: {
            exists: () => true,
            createCanvas: () => ({ context: fakeCtx, refresh() {} })
        },
        add: {
            image: (_x: number, _y: number, texture: string) => {
                const img = makeImg(texture);
                images.push(img);
                return img;
            }
        },
        sound: {
            locked: false,
            play() {
                return true;
            },
            add(key: string, cfg: { loop: boolean; volume: number }) {
                const l = {
                    key,
                    volume: cfg.volume,
                    isPlaying: false,
                    stopCalls: 0,
                    destroyCalls: 0,
                    playCalls: 0,
                    setVolume(v: number) {
                        l.volume = v;
                        return l;
                    },
                    play() {
                        l.playCalls += 1;
                        l.isPlaying = true;
                        return true;
                    },
                    stop() {
                        l.stopCalls += 1;
                        l.isPlaying = false;
                        return true;
                    },
                    destroy() {
                        l.destroyCalls += 1;
                    }
                };
                loops.push(l);
                return l;
            },
            removeByKey() {
                return 0;
            }
        },
        cameras: { main: { shake() {}, worldView: { contains: () => true } } }
    };
    return { scene, images, loops };
}

// Phaser sprite texture UV point (u, v) in world coordinates (excluding camera world rotation).
function uvToWorld(img: MockImg, texW: number, texH: number, px: number, py: number): { x: number; y: number } {
    const u = px / texW;
    const v = py / texH;
    const lx = (u - img.originX) * texW * img.scaleX;
    const ly = (v - img.originY) * texH * img.scaleY;
    const c = Math.cos(img.rotation);
    const s = Math.sin(img.rotation);
    return { x: img.x + lx * c - ly * s, y: img.y + lx * s + ly * c };
}

test('Дула двух рук совпадают с bossMuzzlePosition <0.1 px (6 углов × 2 руки, и при активной подвеске); пиксель стопы (104,36) точен', () => {
    const { scene } = makeRobotScene();
    const view = new bossViewMod.BossView(scene as never, {
        flashManager: { createShotFlash() {} } as never,
        getHeroPos: () => ({ x: 3000, y: 3000 }),
        getSelfId: () => 'p1'
    });
    try {
        const armL = view.armL as unknown as MockImg;
        const armR = view.armR as unknown as MockImg;
        const legL = view.legL as unknown as MockImg;
        const legR = view.legR as unknown as MockImg;
        const angles = [0, 0.7, 1.3, 2.2, -1.9, Math.PI];
        const pureStill = createRobotBossAnimState();

        for (const rotation of angles) {
            view.update({ x: 3100, y: 3000, rotation, hp: 100, teleportSeq: 1 }, rotation * 1000, 1 / 60);
            const purePose = stepRobotBossAnim(pureStill, {
                x: 3100,
                y: 3000,
                rotation,
                teleportSeq: 1,
                dtSec: 1 / 60
            });
            for (const [arm, spec, sign] of [
                [armL, specByKey(RB_ARM_L_LAYER.textureKey), -1],
                [armR, specByKey(RB_ARM_R_LAYER.textureKey), 1]
            ] as const) {
                const [cx, cy, cw, ch] = spec.sourceCrop!;
                // World point on the arm Image where the muzzle is drawn in the original canvas (1888.5, 1020.5 + sign*458):
                const muzzlePxX = ((1888.5 - cx) / cw) * spec.width;
                const muzzlePxY = ((1020.5 + sign * 458 - cy) / ch) * spec.height;
                const got = uvToWorld(arm, spec.width, spec.height, muzzlePxX, muzzlePxY);
                const expected = bossMuzzlePosition(3100, 3000, rotation, sign);
                const err = Math.hypot(got.x - expected.x, got.y - expected.y);
                assert.ok(
                    err < 0.1,
                    `дуло sign=${sign} при rotation=${rotation} отличается на ${err.toFixed(5)} px (<0.1)`
                );
            }

            for (const [leg, i] of [
                [legL, 0],
                [legR, 1]
            ] as const) {
                const expectedLeg = purePose.legs[i];
                const foot = uvToWorld(leg, RB_LEG_LAYER.width, RB_LEG_LAYER.height, 104, 36);
                const hip = uvToWorld(leg, RB_LEG_LAYER.width, RB_LEG_LAYER.height, 16, 36);
                assert.equal(leg.scaleX, leg.scaleY, 'нога использует единый setScale');
                assert.ok(
                    Math.hypot(leg.x - expectedLeg.hipWorld.x, leg.y - expectedLeg.hipWorld.y) < 1e-7,
                    `Image ноги ${i} позиционируется на hipWorld движка`
                );
                assert.ok(
                    Math.hypot(hip.x - expectedLeg.hipWorld.x, hip.y - expectedLeg.hipWorld.y) < 1e-7,
                    `рендеренный пиксель бедра (16,36) ноги ${i} совпадает с hipWorld`
                );
                assert.ok(
                    Math.hypot(foot.x - expectedLeg.footWorld.x, foot.y - expectedLeg.footWorld.y) < 1e-7,
                    `рендеренный пиксель стопы (104,36) ноги ${i} совпадает с footWorld (${Math.hypot(foot.x - expectedLeg.footWorld.x, foot.y - expectedLeg.footWorld.y)})`
                );
            }
        }

        // With active body suspension (just after foot landing while moving), arms and muzzles are NOT displaced by suspension.
        // Use a separate fresh BossView so gait/legHeading history from k=0 matches the parallel pure model step by step.
        {
            const movingScene = makeRobotScene();
            const viewMove = new bossViewMod.BossView(movingScene.scene as never, {
                flashManager: { createShotFlash() {} } as never,
                getHeroPos: () => ({ x: 3000, y: 3000 }),
                getSelfId: () => 'p1'
            });
            try {
                const mArmL = viewMove.armL as unknown as MockImg;
                const mArmR = viewMove.armR as unknown as MockImg;
                const mLegL = viewMove.legL as unknown as MockImg;
                const mLegR = viewMove.legR as unknown as MockImg;
                let nowMs = 50_000;
                let sawSuspension = false;
                const dt = 1 / 60;
                const pureMove = createRobotBossAnimState();
                for (let k = 0; k < 120; k++) {
                    nowMs += dt * 1000;
                    const x = 3100 + 200 * (k * dt);
                    const r = { x, y: 3000, rotation: 0.35, hp: 100, teleportSeq: 1 };
                    viewMove.update(r, nowMs, dt);
                    const purePose = stepRobotBossAnim(pureMove, {
                        x,
                        y: 3000,
                        rotation: 0.35,
                        teleportSeq: 1,
                        dtSec: dt
                    });
                    const bodyX = (viewMove.body as unknown as MockImg).x;
                    const susp = Math.hypot(bodyX - r.x, (viewMove.body as unknown as MockImg).y - r.y);
                    if (susp > 0.2) sawSuspension = true;
                    for (const [arm, spec, sign] of [
                        [mArmL, specByKey(RB_ARM_L_LAYER.textureKey), -1],
                        [mArmR, specByKey(RB_ARM_R_LAYER.textureKey), 1]
                    ] as const) {
                        const [cx, cy, cw, ch] = spec.sourceCrop!;
                        const muzzlePxX = ((1888.5 - cx) / cw) * spec.width;
                        const muzzlePxY = ((1020.5 + sign * 458 - cy) / ch) * spec.height;
                        const got = uvToWorld(arm, spec.width, spec.height, muzzlePxX, muzzlePxY);
                        const expected = bossMuzzlePosition(r.x, r.y, r.rotation, sign);
                        assert.ok(
                            Math.hypot(got.x - expected.x, got.y - expected.y) < 0.1,
                            'дуло не затронуто подвеской (<0.1 px)'
                        );
                    }
                    // Compare foot pixel (104,36) from the actual BossView Image transform with the pure engine pose footWorld.
                    for (const [legImg, i] of [
                        [mLegL, 0],
                        [mLegR, 1]
                    ] as const) {
                        const expectedLeg = purePose.legs[i];
                        const foot = uvToWorld(legImg, RB_LEG_LAYER.width, RB_LEG_LAYER.height, 104, 36);
                        const hip = uvToWorld(legImg, RB_LEG_LAYER.width, RB_LEG_LAYER.height, 16, 36);
                        assert.ok(
                            Math.hypot(legImg.x - expectedLeg.hipWorld.x, legImg.y - expectedLeg.hipWorld.y) < 1e-7,
                            'позиция Image ноги совпадает с hipWorld чистой позы'
                        );
                        assert.ok(
                            Math.hypot(hip.x - expectedLeg.hipWorld.x, hip.y - expectedLeg.hipWorld.y) < 1e-7,
                            'пиксель бедра (16,36) в мире совпадает с hipWorld'
                        );
                        assert.ok(
                            Math.hypot(foot.x - expectedLeg.footWorld.x, foot.y - expectedLeg.footWorld.y) < 1e-7,
                            `рендеренный пиксель стопы (104,36) совпадает с footWorld чистой позы (ошибка ${Math.hypot(foot.x - expectedLeg.footWorld.x, foot.y - expectedLeg.footWorld.y)})`
                        );
                        assert.ok(
                            Math.abs(bipedAngleDiff(legImg.rotation, purePose.legHeading + expectedLeg.angle)) < 1e-12,
                            'rotation Image ноги равен legHeading + leg.angle'
                        );
                    }
                }
                assert.ok(sawSuspension, 'на движении корпус реально получает ненулевую подвеску');
            } finally {
                viewMove.destroy();
            }
        }
    } finally {
        view.destroy();
    }
});

// ---------- Base gait curve, back mode and C1 ----------

test('bipedGait.computeBipedLegBase: фазы стойки/маха, C1 на стыках, sign=-1 меняет только e (продольный ход)', () => {
    const g: BipedGaitParams = {
        strideHalf: 24,
        fxOffset: 78,
        fyStance: 24,
        footLength: 88,
        splayBoost: 4,
        liftScaleAmp: 0.05
    };
    for (const side of [-1, 1]) {
        for (const u of [0.25, 0.1, 0.4]) {
            const b = computeBipedLegBase(u, side, g, 1);
            assert.equal(b.inStance, true);
            assert.equal(b.liftPop, 1);
            assert.equal(b.fy, side * g.fyStance);
        }
        const mid = computeBipedLegBase(0.75, side, g, 1);
        assert.equal(mid.inStance, false);
        assert.ok(mid.liftPop > 1);

        // Continuity and fx derivative along phase: stance→swing boundary (u=0.5) and swing→stance (u=0/1).
        for (const seam of [0, 0.5]) {
            const eps = 1e-6;
            const before = computeBipedLegBase(seam - eps, side, g, 1);
            const after = computeBipedLegBase(seam + eps, side, g, 1);
            assert.ok(Math.abs(before.fx - after.fx) < 1e-3, `C0 fx на шве u=${seam}`);
            assert.ok(Math.abs(before.fy - after.fy) < 1e-3, `C0 fy на шве u=${seam}`);
            assert.ok(Math.abs(before.liftPop - after.liftPop) < 1e-5, `C0 liftPop на шве u=${seam}`);
            const dBefore = (before.fx - computeBipedLegBase(seam - 2 * eps, side, g, 1).fx) / eps;
            const dAfter = (computeBipedLegBase(seam + 2 * eps, side, g, 1).fx - after.fx) / eps;
            assert.ok(Math.abs(dBefore - dAfter) < 1, `C1 наклон fx на шве u=${seam} (${dBefore} vs ${dAfter})`);
            assert.ok(Math.abs(dBefore - -4 * g.strideHalf) < 1, `наклон fx на концах = -4*sh (${dBefore})`);
        }

        // The back sign changes only e (sign*e within fxOffset); fy and liftPop do not change.
        for (const u of [0.1, 0.3, 0.6, 0.8, 0.95]) {
            const fwd = computeBipedLegBase(u, side, g, 1);
            const back = computeBipedLegBase(u, side, g, -1);
            assert.ok(Math.abs(fwd.fx - g.fxOffset + (back.fx - g.fxOffset)) < 1e-12, 'back отражает только e');
            assert.equal(fwd.fy, back.fy);
            assert.equal(fwd.liftPop, back.liftPop);
            assert.equal(fwd.inStance, back.inStance);
        }
    }
    // fract wrapping for u
    assert.deepEqual(computeBipedLegBase(-0.25, -1, g, 1), computeBipedLegBase(0.75, -1, g, 1));
});

// ---------- Numerical robot runs II.3 / V.2 (all 5 trajectories at 200 + straight at 155, 60/30/20 Hz) ----------

function trajectoryPoint(
    mode: string,
    v: number,
    t: number,
    prevP: { x: number; y: number },
    hz: number
): { x: number; y: number } {
    const half = Math.floor(2 * t) % 2;
    let a = 0;
    let vk = v;
    if (mode === 'side') a = Math.PI / 2;
    else if (mode === 'circle') a = 2 * t;
    else if (mode === 'zig') a = half === 0 ? Math.PI / 3 : -Math.PI / 3;
    else if (mode === 'rev') a = half === 0 ? 0 : Math.PI;
    else if (mode === 'stop') vk = half === 0 ? v : 0;
    if (t === 0) return { x: prevP.x, y: prevP.y };
    return { x: prevP.x + (vk / hz) * Math.cos(a), y: prevP.y + (vk / hz) * Math.sin(a) };
}

const ROBOT_CASES: Array<[string, number, string]> = [
    ['прямо 200', 200, 'straight'],
    ['side 200', 200, 'side'],
    ['круг 200', 200, 'circle'],
    ['zig 200', 200, 'zig'],
    ['rev 200', 200, 'rev'],
    ['прямо 155', 155, 'straight']
];

test('bipedGait робот: 6 эталонных траекторий × 60/30/20 Гц — лимит шага, опоры, scale, 0 forcedRelease, контроль пикселя (104,36)', () => {
    const expectedPairsMin = [240, 120, 75];
    for (const [caseName, v, mode] of ROBOT_CASES) {
        for (const hz of [60, 30, 20]) {
            const st = createBipedState();
            let p = { x: 0, y: 0 };
            const prevF = [
                { x: 0, y: 0 },
                { x: 0, y: 0 }
            ];
            const prevAnch = [false, false];
            const prevStance = [true, true];
            let maxMove = 0;
            let pairsAnch = 0;
            const perLegPairs = [0, 0];
            let forcedCount = 0;
            let minScale = Infinity;
            let maxScale = -Infinity;
            let phaseEntries = 0;
            const landingsByLeg = [0, 0];
            const landPoint: Array<{ x: number; y: number } | null> = [null, null];
            let maxHoldSlipAfterEntry = 0;
            const fullStanceLengths = [0, 0];
            const bestStreak = [0, 0];
            const streak = [0, 0];

            for (let k = 0; k <= 6 * hz; k++) {
                if (k > 0) p = trajectoryPoint(mode, v, k / hz, p, hz);
                const pose = stepBipedGait(
                    st,
                    { x: p.x, y: p.y, rotation: 0, teleportSeq: 1, dtSec: k === 0 ? 0 : 1 / hz },
                    RB_GAIT,
                    RB_GAIT_TUNE
                );
                if (pose.forcedRelease) forcedCount++;
                assert.equal(pose.legs.length, 2);
                for (let i = 0; i < 2; i++) {
                    const leg = pose.legs[i];
                    const f = leg.footWorld;
                    minScale = Math.min(minScale, leg.scale);
                    maxScale = Math.max(maxScale, leg.scale);

                    // Check world-space foot pixel (104,36) in the leg via sprite transform (origin 0.125, 0.5):
                    const rot = pose.legHeading + leg.angle;
                    const spritePx = leg.hipWorld.x + Math.cos(rot) * (RB_LEG_LAYER.footLength * leg.scale);
                    const spritePy = leg.hipWorld.y + Math.sin(rot) * (RB_LEG_LAYER.footLength * leg.scale);
                    assert.ok(
                        Math.hypot(spritePx - f.x, spritePy - f.y) < 1e-7,
                        `пиксель стопы совпадает с footWorld: ${Math.hypot(spritePx - f.x, spritePy - f.y)}`
                    );

                    if (k > 0) {
                        const mv = Math.hypot(f.x - prevF[i].x, f.y - prevF[i].y);
                        maxMove = Math.max(maxMove, mv);
                        assert.ok(
                            mv <= 1100 / hz + 1e-6,
                            `${caseName} @${hz}Hz: сдвиг ноги ${mv.toFixed(4)} ≤ ${(1100 / hz).toFixed(4)} на кадре ${k}`
                        );
                        if (prevAnch[i] && leg.anchored) {
                            pairsAnch++;
                            perLegPairs[i]++;
                        }
                    }

                    const phaseEntered = k > 0 && leg.inStance && !prevStance[i] && !pose.teleportedThisFrame;
                    if (phaseEntered) {
                        phaseEntries++;
                        if (mode === 'straight' || mode === 'side' || v === 155) {
                            assert.ok(
                                pose.stanceEntered[i],
                                `${caseName} @${hz}: вход фазы стойки имеет stanceEntered`
                            );
                        }
                    }
                    if (pose.stanceEntered[i]) {
                        landingsByLeg[i]++;
                        landPoint[i] = { x: f.x, y: f.y };
                        streak[i] = 0;
                    }
                    const lp = landPoint[i];
                    if (leg.inStance && lp && !phaseEntered) {
                        // On subsequent frames of the same stance after entry, the foot stays within <1e−7 of the landing point.
                        const slip = Math.hypot(f.x - lp.x, f.y - lp.y);
                        if (!leg.stanceReleased) maxHoldSlipAfterEntry = Math.max(maxHoldSlipAfterEntry, slip);
                    }
                    if (
                        k > 0 &&
                        pose.stanceEntered[i] === false &&
                        leg.inStance &&
                        prevStance[i] &&
                        mvIsTiny(prevF[i], f)
                    ) {
                        streak[i]++;
                    } else {
                        streak[i] = 0;
                    }
                    bestStreak[i] = Math.max(bestStreak[i], streak[i]);
                    if (!leg.inStance) landPoint[i] = null;
                    fullStanceLengths[i] += leg.inStance ? 1 : 0;

                    prevF[i] = { x: f.x, y: f.y };
                    prevAnch[i] = leg.anchored;
                    prevStance[i] = leg.inStance;
                }
            }

            assert.ok(maxMove <= 1100 / hz + 1e-6, `${caseName} @${hz}Hz maxMove ${maxMove} ≤ ${1100 / hz + 1e-6}`);
            assert.ok(
                pairsAnch >= expectedPairsMin[hz === 60 ? 0 : hz === 30 ? 1 : 2],
                `${caseName} @${hz}Hz пар удержания ${pairsAnch} ≥ ожидаемого минимума`
            );
            assert.ok(perLegPairs[0] > 0 && perLegPairs[1] > 0, `${caseName} @${hz}: обе ноги имеют опоры`);
            assert.ok(
                minScale >= 0.6 - 1e-9 && maxScale <= 1.5 + 1e-9,
                `scale в [0.6, 1.5]: [${minScale}, ${maxScale}]`
            );
            assert.equal(forcedCount, 0, `${caseName} @${hz}Hz: ни одного forcedRelease на эталоне`);
            assert.ok(phaseEntries > 0 && landingsByLeg[0] > 0 && landingsByLeg[1] > 0, 'непустые посадки обеих ног');
            assert.ok(
                maxHoldSlipAfterEntry < 1e-7,
                `${caseName} @${hz}: непрерывный якорь держит стопу <1e−7 (факт ${maxHoldSlipAfterEntry})`
            );
            assert.ok(bestStreak[0] >= 3 && bestStreak[1] >= 3, 'полные стойки из ≥3 удержанных кадров у каждой ноги');
        }
    }
});

function mvIsTiny(a: { x: number; y: number }, b: { x: number; y: number }): boolean {
    return Math.hypot(a.x - b.x, a.y - b.y) < 1e-7;
}

test('bipedGait робот: на прямой 200/155 нет срывов/пропусков посадок, захват = goal, монотонный ход F вперёд', () => {
    for (const v of [200, 155]) {
        for (const hz of [60, 30, 20]) {
            const st = createBipedState();
            let phaseEntries = 0;
            let landedEvents = 0;
            const prevInSt = [true, false];
            const prevF = [
                { x: 0, y: 0 },
                { x: 0, y: 0 }
            ];
            let prevPhase = 0.25;
            const landPt: Array<{ x: number; y: number } | null> = [null, null];
            let maxSlipFromLand = 0;
            for (let k = 0; k <= 6 * hz; k++) {
                const x = (v * k) / hz;
                const pose = stepBipedGait(
                    st,
                    { x, y: 0, rotation: 0, teleportSeq: 1, dtSec: k === 0 ? 0 : 1 / hz },
                    RB_GAIT,
                    RB_GAIT_TUNE
                );
                if (k > 0) assert.equal(pose.teleportedThisFrame, false);
                if (pose.landed) landedEvents++;
                for (let i = 0; i < 2; i++) {
                    const l = pose.legs[i],
                        f = l.footWorld;
                    if (k > 0 && l.inStance && !prevInSt[i]) {
                        phaseEntries++;
                        assert.equal(pose.stanceEntered[i], true, 'каждый фазовый вход дал stanceEntered');
                        // On a straight path, the anchor point equals the curve goal at the actual phaseCycles/legHeading.
                        const u = (((pose.phaseCycles + i / 2) % 1) + 1) % 1;
                        const b = computeBipedLegBase(u, i === 0 ? -1 : 1, RB_GAIT, 1);
                        const hip = placeLocalOnBody(
                            x,
                            0,
                            pose.legHeading,
                            RB_GAIT_TUNE.hipX,
                            (i === 0 ? -1 : 1) * RB_GAIT_TUNE.hipAbsY
                        );
                        const wp = placeLocalOnBody(hip.x, hip.y, pose.legHeading, b.fx * b.liftPop, b.fy * b.liftPop);
                        assert.ok(Math.hypot(f.x - wp.x, f.y - wp.y) < 1e-7, `прямая: захват ${f.x} == goal ${wp.x}`);
                        landPt[i] = { x: f.x, y: f.y };
                    }
                    const lp = landPt[i];
                    if (lp && l.inStance)
                        maxSlipFromLand = Math.max(maxSlipFromLand, Math.hypot(f.x - lp.x, f.y - lp.y));
                    if (!l.inStance) landPt[i] = null;
                    if (k > 0) {
                        const dx = f.x - prevF[i].x;
                        assert.ok(dx >= -1e-7, `нога не откатывается назад по курсу пути (${dx})`);
                    }
                    prevInSt[i] = l.inStance;
                    prevF[i] = { x: f.x, y: f.y };
                }
                prevPhase = pose.phaseCycles;
            }
            assert.ok(prevPhase > 0);
            assert.equal(phaseEntries, landedEvents, `все фазовые входы дают landed без пропусков (${phaseEntries})`);
            assert.ok(phaseEntries > 15);
            assert.ok(
                maxSlipFromLand < 1e-7,
                `ни одного срыва на прямой: макс. отклонение от точки посадки ${maxSlipFromLand}`
            );
        }
    }
});

// ---------- Rest, turning in place, swing pause, dt=0, 100 ms, teleport and interpolator ----------

test('bipedGait краевые случаи: вращение на месте без сдвига стоп, пауза в махе и рестарт, teleport, dt=0 и 100 мс, интерполятор', () => {
    // 1. Rotate stationary body by 4π: feet and leg heading remain still, speed 0, no cue.
    {
        const st = createBipedState();
        stepBipedGait(st, { x: 500, y: 500, rotation: 0, teleportSeq: 1, dtSec: 0 }, RB_GAIT, RB_GAIT_TUNE);
        const f0 = st.footWorld.map((p) => ({ x: p.x, y: p.y }));
        const h0 = st.legHeading;
        const ph0 = st.phaseCycles;
        for (let k = 1; k <= 120; k++) {
            const rot = (4 * Math.PI * k) / 120;
            const pose = stepBipedGait(
                st,
                { x: 500, y: 500, rotation: rot, teleportSeq: 1, dtSec: 1 / 60 },
                RB_GAIT,
                RB_GAIT_TUNE
            );
            assert.equal(pose.speed, 0);
            assert.equal(pose.landed, false);
            assert.equal(pose.phaseCycles, ph0);
            assert.equal(pose.legHeading, h0);
            for (let i = 0; i < 2; i++) {
                assert.equal(pose.legs[i].footWorld.x, f0[i].x);
                assert.equal(pose.legs[i].footWorld.y, f0[i].y);
            }
        }
    }

    // 2. Pause exactly mid-swing and restart: phase and feet freeze during pause; restart without reset or release.
    {
        const st = createBipedState();
        const dt = 1 / 60;
        let k = 0;
        let pausePose = null as null | ReturnType<typeof stepBipedGait>;
        for (; k < 120; k++) {
            const pose = stepBipedGait(
                st,
                { x: 200 * k * dt, y: 0, rotation: 0, teleportSeq: 1, dtSec: dt },
                RB_GAIT,
                RB_GAIT_TUNE
            );
            const u0 = pose.phaseCycles % 1;
            if (u0 > 0.62 && u0 < 0.78 && pose.legs.some((l) => !l.inStance)) {
                pausePose = pose;
                k++;
                break;
            }
        }
        assert.ok(pausePose, 'нашли кадр с ногой в середине маха для паузы');
        const xPause = (k - 1) * 200 * dt;
        const frozenF = st.footWorld.map((p) => ({ x: p.x, y: p.y }));
        const phPause = st.phaseCycles;
        for (let j = 0; j < 60; j++) {
            const pose = stepBipedGait(
                st,
                { x: xPause, y: 0, rotation: 1.1, teleportSeq: 1, dtSec: dt },
                RB_GAIT,
                RB_GAIT_TUNE
            );
            assert.equal(pose.landed, false, 'пауза не даёт звуковых фронтов');
            assert.equal(pose.phaseCycles, phPause, 'фаза заморожена в паузе');
            assert.equal(pose.legHeading, pausePose!.legHeading, 'курс ног заморожен при вращении корпуса в паузе');
            for (let i = 0; i < 2; i++) {
                assert.ok(
                    Math.hypot(pose.legs[i].footWorld.x - frozenF[i].x, pose.legs[i].footWorld.y - frozenF[i].y) < 1e-12
                );
            }
        }
        const startX = xPause;
        let landedAfter = 0;
        for (let j = 1; j <= 180; j++) {
            const x = startX + 200 * j * dt;
            const pose = stepBipedGait(st, { x, y: 0, rotation: 0, teleportSeq: 1, dtSec: dt }, RB_GAIT, RB_GAIT_TUNE);
            assert.equal(pose.teleportedThisFrame, false, 'рестарт после паузы не считается телепортом');
            assert.equal(pose.forcedRelease, false, 'рестарт после паузы без forcedRelease');
            if (pose.landed) landedAfter++;
            for (const l of pose.legs) assert.ok(l.scale >= 0.6 - 1e-9 && l.scale <= 1.5 + 1e-9);
        }
        assert.ok(landedAfter >= 10, 'после рестарта походка продолжает шагать и сажать ноги');
    }

    // 3. dt = 0 without movement preserves pose; dt = 0 with movement and teleportSeq change reset without edges.
    {
        const st = createBipedState();
        stepBipedGait(st, { x: 0, y: 0, rotation: 0, teleportSeq: 1, dtSec: 0 }, RB_GAIT, RB_GAIT_TUNE);
        stepBipedGait(st, { x: 2, y: 0, rotation: 0, teleportSeq: 1, dtSec: 1 / 60 }, RB_GAIT, RB_GAIT_TUNE);
        const snapF = st.footWorld.map((p) => ({ x: p.x, y: p.y }));
        const snapPh = st.phaseCycles;
        const zeroDt = stepBipedGait(
            st,
            { x: 2, y: 0, rotation: 0.8, teleportSeq: 1, dtSec: 0 },
            RB_GAIT,
            RB_GAIT_TUNE
        );
        assert.equal(zeroDt.speed, 0);
        assert.equal(zeroDt.landed, false);
        assert.equal(zeroDt.teleportedThisFrame, false);
        assert.equal(zeroDt.phaseCycles, snapPh);
        for (let i = 0; i < 2; i++) assert.equal(zeroDt.legs[i].footWorld.x, snapF[i].x);

        const tele = stepBipedGait(
            st,
            { x: 502, y: 100, rotation: 1.2, teleportSeq: 2, dtSec: 1 / 60 },
            RB_GAIT,
            RB_GAIT_TUNE
        );
        assert.equal(tele.teleportedThisFrame, true);
        assert.equal(tele.landed, false);
        assert.deepEqual(tele.stanceEntered, [false, false]);
        assert.equal(tele.speed, 0);
        assert.ok(Math.abs(tele.legHeading - 1.2) < 1e-12);
        assert.equal(tele.phaseCycles, 0.25);

        // A path jump without seq change > 4000*dt + 200 also resets.
        const jump = stepBipedGait(
            st,
            { x: 1200, y: 100, rotation: 1.2, teleportSeq: 2, dtSec: 1 / 60 },
            RB_GAIT,
            RB_GAIT_TUNE
        );
        assert.equal(jump.teleportedThisFrame, true);
        assert.equal(jump.landed, false);

        // dt = 0 with movement resets.
        const dt0Move = stepBipedGait(
            st,
            { x: 1210, y: 100, rotation: 1.2, teleportSeq: 2, dtSec: 0 },
            RB_GAIT,
            RB_GAIT_TUNE
        );
        assert.equal(dt0Move.teleportedThisFrame, true);
        assert.equal(dt0Move.landed, false);
    }

    // 4. A 100 ms frame (dt = 0.1) is subdivided; normal gait without teleport or forcedRelease.
    {
        const st = createBipedState();
        stepBipedGait(st, { x: 0, y: 0, rotation: 0, teleportSeq: 1, dtSec: 0 }, RB_GAIT, RB_GAIT_TUNE);
        let lands = 0;
        for (let k = 1; k <= 30; k++) {
            const pose = stepBipedGait(
                st,
                { x: 200 * k * 0.1, y: 0, rotation: 0, teleportSeq: 1, dtSec: 0.1 },
                RB_GAIT,
                RB_GAIT_TUNE
            );
            assert.equal(pose.teleportedThisFrame, false);
            assert.equal(pose.forcedRelease, false);
            if (pose.landed) lands++;
            for (const l of pose.legs) assert.ok(l.scale >= 0.6 - 1e-9 && l.scale <= 1.5 + 1e-9);
        }
        assert.ok(lands >= 8, 'при 10 FPS подшаги сохраняют переступание');
    }

    // 5. Server snapshot interpolator 30 Hz → 60 Hz sampling: scale bounded, anchors hold within <1e−7, no forcedRelease.
    {
        const interp = new RemoteInterpolator({ historyMs: 600, maxExtrapolationMs: 100 });
        for (let s = 0; s <= 30; s++) {
            const tMs = s * (1000 / 30);
            const x = 3000 + (200 * tMs) / 1000;
            const y = 3000 + 40 * Math.sin(tMs / 600);
            interp.push('b1', tMs, { x, y, vx: 200, vy: 0, rotation: 0, hp: 100, isDead: false, teleportSeq: 1 });
        }
        const st = createBipedState();
        const prevF = [
            { x: 0, y: 0 },
            { x: 0, y: 0 }
        ];
        const prevAnch = [false, false];
        for (let k = 0; k <= 300; k++) {
            const t = 150 + k * (1000 / 60);
            const s = interp.sample('b1', t)!;
            const pose = stepBipedGait(
                st,
                { x: s.x, y: s.y, rotation: s.rotation, teleportSeq: s.teleportSeq, dtSec: k === 0 ? 0 : 1 / 60 },
                RB_GAIT,
                RB_GAIT_TUNE
            );
            assert.equal(pose.forcedRelease, false);
            for (let i = 0; i < 2; i++) {
                const f = pose.legs[i].footWorld;
                assert.ok(pose.legs[i].scale >= 0.6 - 1e-9 && pose.legs[i].scale <= 1.5 + 1e-9);
                if (k > 0 && prevAnch[i] && pose.legs[i].anchored) {
                    assert.ok(
                        Math.hypot(f.x - prevF[i].x, f.y - prevF[i].y) < 1e-7,
                        'через интерполятор якорь держит стопу <1e−7'
                    );
                }
                prevF[i] = { x: f.x, y: f.y };
                prevAnch[i] = pose.legs[i].anchored;
            }
        }
    }
});

// ---------- Torso/head turns, suspension and aim jumps (II.4) ----------

test('stepRobotBossAnim: торс ровно по серверному rotation, голова мгновенно по headAngle, скачок головы не даёт aimJump', () => {
    const state = createRobotBossAnimState();
    const dt = 1 / 60;
    for (let k = 0; k <= 120; k++) {
        const rot = k * 0.004; // slow smooth body rotation
        const headInput = k < 60 ? 0.2 : 1.4; // midway headAngle jumps +1.2 rad while the body turns smoothly
        const pose = stepRobotBossAnim(state, {
            x: 0,
            y: 0,
            rotation: rot,
            headAngle: headInput,
            teleportSeq: 1,
            dtSec: dt
        });
        assert.equal(pose.torsoAngle, rot, `торс до бита равен input.rotation на кадре ${k}`);
        assert.equal(pose.headAngle, headInput, `голова сразу равна headAngle на кадре ${k}`);
        if (k > 0) {
            assert.equal(pose.aimJump, false, `скачок головы/плавный корпус не даёт aimJump на кадре ${k}`);
        } else {
            assert.equal(pose.torsoOmegaRadPerSec, 0);
        }
        if (k > 1) {
            const expectedOmega = Math.abs(angleDiffRad((k - 1) * 0.004, rot)) / dt;
            assert.ok(
                Math.abs(pose.torsoOmegaRadPerSec - expectedOmega) < 1e-9,
                `torsoOmegaRadPerSec считается только по корпусу (${pose.torsoOmegaRadPerSec})`
            );
        }
    }

    // A +1.2 rad headAngle jump does not zero the rotating body omega.
    {
        const s = createRobotBossAnimState();
        let omegaBefore = 0;
        for (let k = 0; k < 20; k++) {
            const p = stepRobotBossAnim(s, {
                x: 0,
                y: 0,
                rotation: k * 0.03,
                headAngle: -1.5,
                teleportSeq: 1,
                dtSec: dt
            });
            if (k === 19) omegaBefore = p.torsoOmegaRadPerSec;
        }
        const p = stepRobotBossAnim(s, { x: 0, y: 0, rotation: 20 * 0.03, headAngle: 1.8, teleportSeq: 1, dtSec: dt });
        assert.equal(p.aimJump, false);
        assert.equal(p.headAngle, 1.8);
        assert.equal(p.torsoAngle, 20 * 0.03);
        assert.ok(Math.abs(p.torsoOmegaRadPerSec - omegaBefore) < 1e-9 && p.torsoOmegaRadPerSec > 1);
    }

    // Shortest transition across ±π: head and body move smoothly without a 2π turn.
    {
        const s3 = createRobotBossAnimState();
        stepRobotBossAnim(s3, {
            x: 0,
            y: 0,
            rotation: Math.PI - 0.1,
            headAngle: Math.PI - 0.1,
            teleportSeq: 1,
            dtSec: dt
        });
        let totalHeadTravel = 0;
        let totalTorsoTravel = 0;
        let prevH = Math.PI - 0.1;
        let prevT = Math.PI - 0.1;
        for (let k = 1; k <= 90; k++) {
            const aim = canonicalAngle(Math.PI - 0.1 + (0.2 * k) / 90); // crosses +π → −π+δ
            const headTarget = canonicalAngle(Math.PI - 0.1 + (0.25 * k) / 90);
            const p = stepRobotBossAnim(s3, {
                x: 0,
                y: 0,
                rotation: aim,
                headAngle: headTarget,
                teleportSeq: 1,
                dtSec: dt
            });
            const stepH = Math.abs(angleDiffRad(prevH, p.headAngle));
            assert.ok(stepH < 0.1, `между кадрами нет скачка 2π на шве π (шаг ${stepH} < 0.1 рад)`);
            totalHeadTravel += stepH;
            totalTorsoTravel += Math.abs(angleDiffRad(prevT, p.torsoAngle));
            assert.equal(p.torsoAngle, aim);
            assert.equal(p.headAngle, headTarget);
            prevH = p.headAngle;
            prevT = p.torsoAngle;
        }
        assert.ok(totalHeadTravel < 1.2 * Math.PI, `голова прошла короткую сторону (${totalHeadTravel} рад < 1.2π)`);
        assert.ok(totalTorsoTravel < 1.2 * Math.PI, `торс прошёл короткую сторону (${totalTorsoTravel} рад < 1.2π)`);
    }

    // A sudden 2 rad body jump in one frame: aimJump, immediate synchronization and omega=0 (servo silent).
    {
        const s4 = createRobotBossAnimState();
        stepRobotBossAnim(s4, { x: 0, y: 0, rotation: 0.1, teleportSeq: 1, dtSec: dt });
        const pJump = stepRobotBossAnim(s4, { x: 0, y: 0, rotation: 2.1, teleportSeq: 1, dtSec: dt });
        assert.equal(pJump.aimJump, true);
        assert.ok(Math.abs(pJump.torsoAngle - 2.1) < 1e-12 && Math.abs(pJump.headAngle - 2.1) < 1e-12);
        assert.equal(pJump.torsoOmegaRadPerSec, 0);

        const { mgr, getAddCalls } = makeFakeServoManager('ok');
        const servoState = createRobotTurnServoState();
        stepRobotTurnServo(mgr, servoState, servoInput({ torsoOmegaRadPerSec: 3 }));
        assert.ok(servoState.voice !== null);
        const loopBefore = getAddCalls();
        stepRobotTurnServo(
            mgr,
            servoState,
            servoInput({ torsoOmegaRadPerSec: pJump.torsoOmegaRadPerSec, aimJump: pJump.aimJump })
        );
        assert.equal(servoState.voice, null, 'на кадре aimJump голос сервопривода мгновенно остановлен');
        assert.equal(getAddCalls(), loopBefore, 'на кадре aimJump сервопривод не создаёт новый голос');
    }

    // Body suspension: −1.5·sin(π·age/110) on [0,110) and 0 after 110 ms; landed edge resets suspensionAgeMs.
    assert.equal(computeRobotSuspensionOffsetPx(0), 0);
    assert.ok(computeRobotSuspensionOffsetPx(55) < 0, 'смещение отрицательное (назад по +X)');
    assert.ok(Math.abs(computeRobotSuspensionOffsetPx(55) + 1.5) < 1e-12, 'пик подвески ровно −1.5 px на 55 мс');
    assert.equal(computeRobotSuspensionOffsetPx(110), 0);
    assert.equal(computeRobotSuspensionOffsetPx(1000), 0);
    {
        const st = createRobotBossAnimState();
        let landedAgeReset = false;
        for (let k = 0; k < 120; k++) {
            const p = stepRobotBossAnim(st, { x: 200 * k * dt, y: 0, rotation: 0, teleportSeq: 1, dtSec: dt });
            if (p.landed) {
                landedAgeReset = true;
                assert.ok(
                    p.suspOffset < 1e-9 && p.suspOffset >= -0.05,
                    'на самом тике касания подвеска начинается с 0'
                );
            }
        }
        assert.ok(landedAgeReset);
    }
});

// ---------- Footstep sound on landing (II.6.1) ----------

test('stepRobotBossSounds: на прямой 200 и 155 (60 и 30 Гц) cue = фазовым входам (25=25, 19=19), интервалы ≥200 мс и без лишних фронтов', () => {
    for (const v of [200, 155]) {
        for (const hz of [60, 30]) {
            const st = createRobotBossAnimState();
            const sst = createRobotStepSoundState();
            const dt = 1 / hz;
            const times: number[] = [];
            let entries = 0;
            for (let k = 0; k <= 6 * hz; k++) {
                const pose = stepRobotBossAnim(st, {
                    x: v * k * dt,
                    y: 0,
                    rotation: 0,
                    teleportSeq: 1,
                    dtSec: k === 0 ? 0 : dt
                });
                if (pose.landed) entries++;
                const cues = stepRobotBossSounds(sst, {
                    dtSec: k === 0 ? 0 : dt,
                    landed: pose.landed,
                    teleportedThisFrame: pose.teleportedThisFrame,
                    isDead: false,
                    speed: pose.speed,
                    distToHero: 100,
                    stepReady: true,
                    teleportSeq: 1
                });
                if (cues.length > 0) {
                    assert.ok(cues.length <= 4, '≤4 cue за кадр');
                    assert.ok(
                        pose.stanceEntered[0] || pose.stanceEntered[1],
                        'звук cue играет только в кадре реального входа стопы в опору'
                    );
                    assert.equal(cues[0].key, 'robot_step');
                    assert.ok(cues[0].volume > 0.05 && cues[0].volume <= 1);
                    times.push(sst.soundElapsedMs);
                }
            }
            assert.equal(times.length, entries, `число cue (${times.length}) равно числу входов в опору (${entries})`);
            assert.equal(times.length, v === 200 ? 25 : 19);
            for (let i = 1; i < times.length; i++) {
                assert.ok(times[i] - times[i - 1] >= 200 - 1e-6, `интервал ${times[i] - times[i - 1]} ≥ 200 мс`);
            }
            if (v === 200) {
                let minInt = Infinity;
                for (let i = 1; i < times.length; i++) minInt = Math.min(minInt, times[i] - times[i - 1]);
                assert.ok(
                    Math.abs(minInt - 233.333333) < 0.01,
                    `мин. интервал при 200 px/s ≈233.33 мс (факт ${minInt.toFixed(3)})`
                );
            } else {
                let minInt = Infinity;
                for (let i = 1; i < times.length; i++) minInt = Math.min(minInt, times[i] - times[i - 1]);
                assert.ok(
                    Math.abs(minInt - 300) < 1e-6,
                    `мин. интервал при 155 px/s = 300.00 мс (факт ${minInt.toFixed(3)})`
                );
            }
        }
    }

    // The rate cycle [0.94, 1.0, 1.06] is deterministic and repeats.
    {
        const st = createRobotStepSoundState();
        const rates: number[] = [];
        for (let k = 0; k < 20; k++) {
            const cues = stepRobotBossSounds(st, {
                dtSec: 0.1,
                landed: true,
                teleportedThisFrame: false,
                isDead: false,
                speed: 200,
                distToHero: 100,
                stepReady: true,
                teleportSeq: 1
            });
            for (const c of cues) rates.push(c.rate);
        }
        assert.deepEqual(
            rates.slice(0, 5),
            [0.94, 1.0, 1.06, 0.94, 1.0],
            'цикл rate [0.94,1.0,1.06] повторяется детерминированно'
        );
    }

    // Distance >= MAX_DIST: no cue or timer update. stepReady=false: 0 cues. Teleport and first frame: 0 cues.
    {
        const st = createRobotStepSoundState();
        let lastTimer = st.lastStepSoundAtMs;
        for (let k = 0; k < 10; k++) {
            const c = stepRobotBossSounds(st, {
                dtSec: 0.25,
                landed: true,
                teleportedThisFrame: false,
                isDead: false,
                speed: 200,
                distToHero: 2600,
                stepReady: true,
                teleportSeq: 1
            });
            assert.equal(c.length, 0);
        }
        assert.equal(st.lastStepSoundAtMs, lastTimer, 'на дальности >= MAX_DIST таймер не взводится');
        assert.equal(st.stepSoundCount, 0);
        lastTimer = st.lastStepSoundAtMs;

        // First trigger a normal nearby sound, then verify that a distant landed event does not reset it.
        const near = stepRobotBossSounds(st, {
            dtSec: 0.25,
            landed: true,
            teleportedThisFrame: false,
            isDead: false,
            speed: 200,
            distToHero: 100,
            stepReady: true,
            teleportSeq: 1
        });
        assert.equal(near.length, 1);
        const timerAfterNear = st.lastStepSoundAtMs;
        for (let k = 0; k < 5; k++) {
            stepRobotBossSounds(st, {
                dtSec: 0.25,
                landed: true,
                teleportedThisFrame: false,
                isDead: false,
                speed: 200,
                distToHero: 2700,
                stepReady: true,
                teleportSeq: 1
            });
        }
        assert.equal(st.lastStepSoundAtMs, timerAfterNear);
        assert.ok(Number.isFinite(lastTimer) || lastTimer === Number.NEGATIVE_INFINITY);

        // stepReady=false → 0 cue.
        const sBlocked = createRobotStepSoundState();
        for (let k = 0; k < 20; k++) {
            const c = stepRobotBossSounds(sBlocked, {
                dtSec: 0.3,
                landed: true,
                teleportedThisFrame: false,
                isDead: false,
                speed: 200,
                distToHero: 100,
                stepReady: false,
                teleportSeq: 1
            });
            assert.equal(c.length, 0);
        }
        // First frame and teleport → 0 cues.
        const sTel = createRobotStepSoundState();
        const first = stepRobotBossSounds(sTel, {
            dtSec: 0,
            landed: true,
            teleportedThisFrame: true,
            isDead: false,
            speed: 200,
            distToHero: 100,
            stepReady: true,
            teleportSeq: 1
        });
        assert.equal(first.length, 0);
        const tel = stepRobotBossSounds(sTel, {
            dtSec: 1 / 60,
            landed: true,
            teleportedThisFrame: true,
            isDead: false,
            speed: 200,
            distToHero: 100,
            stepReady: true,
            teleportSeq: 1
        });
        assert.equal(tel.length, 0);
        // A new life (teleportSeq change) resets history; its first frame is silent.
        const newLifeFirst = stepRobotBossSounds(sTel, {
            dtSec: 1 / 60,
            landed: true,
            teleportedThisFrame: false,
            isDead: false,
            speed: 200,
            distToHero: 100,
            stepReady: true,
            teleportSeq: 2
        });
        assert.equal(newLifeFirst.length, 0, 'первый кадр новой жизни молчит');
        // Death → 0 cues.
        const deadCue = stepRobotBossSounds(sTel, {
            dtSec: 0.3,
            landed: true,
            teleportedThisFrame: false,
            isDead: true,
            speed: 200,
            distToHero: 100,
            stepReady: true,
            teleportSeq: 2
        });
        assert.equal(deadCue.length, 0);
    }
});

// ---------- Pure robot_turn loop scheduler (II.6.2 and V.2) ----------

test('robotServo: гистерезис 0.2–0.35, непрерывные 10 с = 1 голос, слайдер SFX 1→0.5→0→1, гейты unlocked/keyReady/teleport/dead/aimJump', () => {
    // 1. Hysteresis.
    {
        const { mgr, handles } = makeFakeServoManager('ok');
        const st = createRobotTurnServoState();
        for (let i = 0; i < 60; i++)
            stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: ROBOT_TURN_ENTER_OMEGA - 0.2 })); // below entry threshold from false
        assert.equal(
            handles.length,
            0,
            `omega=${ROBOT_TURN_ENTER_OMEGA - 0.2} ниже порога входа ${ROBOT_TURN_ENTER_OMEGA} — не включается`
        );
        for (let i = 0; i < 30; i++) stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 1.6 }));
        assert.equal(handles.length, 1, 'разгон до 1.6 включает петлю');
        const h = handles[0];
        assert.ok(st.voice === h && h.isPlaying);
        for (let i = 0; i < 30; i++) stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 0.28 })); // between 0.2 and 0.35 remains active
        assert.equal(st.voice, h, 'в полосе 0.2–0.35 держит прошлое состояние (0.28 продолжает звучать)');
        assert.ok(h.isPlaying && h.stopCalls === 0);

        // Drop below EXIT → fade and stop within <0.8 s, exactly 1 stop and 1 destroy, no repeated handle access.
        let stopFrame = -1;
        for (let i = 1; i <= 60; i++) {
            stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: ROBOT_TURN_EXIT_OMEGA * 0.5 }));
            if (st.voice === null) {
                stopFrame = i;
                break;
            }
        }
        assert.ok(
            stopFrame >= 1 && stopFrame / 60 < 0.8,
            `остановка после omega<${ROBOT_TURN_EXIT_OMEGA} заняла ${(stopFrame / 60).toFixed(3)} с (<0.8 с)`
        );
        assert.equal(h.stopCalls, 1);
        assert.equal(h.destroyCalls, 1);
        assert.equal(h.isPlaying, false);
        const elapsedAtStop = st.elapsedMs;

        // Rotation returns immediately: no restart before the 150 ms lock expires, then exactly one restart.
        let restarted = false;
        for (let i = 0; i < 30; i++) {
            stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 3 }));
            if (st.voice !== null) {
                restarted = true;
                assert.ok(
                    st.elapsedMs >= elapsedAtStop + 150 - 1e-6,
                    `рестарт не раньше 150 мс (факт ${st.elapsedMs - elapsedAtStop} мс)`
                );
                break;
            }
        }
        assert.ok(restarted, 'после истечения запрета 150 мс вращение снова включает петлю');
        assert.equal(h.stopCalls, 1, 'старый handle больше не трогается');
        assert.equal(h.destroyCalls, 1);
    }

    // 2. Continuous rotation for 10 s → exactly 1 add and 1 play, no loop clicks.
    {
        const { mgr, handles, getAddCalls } = makeFakeServoManager('ok');
        const st = createRobotTurnServoState();
        for (let i = 0; i < 600; i++) {
            stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 2.4 }));
            // small omega fluctuations within the hysteresis band and around the volume target
            stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 1.2, dtSec: 1 / 60 }));
        }
        assert.equal(getAddCalls(), 1, '10 с колебаний внутри гистерезиса дают ровно 1 add');
        assert.equal(handles.length, 1);
        assert.equal(handles[0].playCalls, 1, 'ровно 1 play — петля не пересоздаётся и не щёлкает');
        assert.equal(handles[0].stopCalls, 0);
        assert.ok(handles[0].volume > 0.2);
    }

    // 3. Target accuracy 0.640523 at 100 px, ω=3 and 0.320261 at 50%; 13 frames to stop at ω=0.
    {
        const { mgr, handles } = makeFakeServoManager('ok');
        const st = createRobotTurnServoState();
        for (let i = 0; i < 240; i++) stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 3 }));
        assert.ok(Math.abs(st.gain - 0.640523) < 1e-6, `gain цели 0.640523 (факт ${st.gain})`);
        assert.ok(Math.abs(handles[0].volume - 0.640523) < 1e-3);
        for (let i = 0; i < 5; i++)
            stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 3, sfxVolumeScale: 0.5 }));
        assert.ok(Math.abs(handles[0].volume - 0.320261) < 1e-4, `при 50% цель 0.320261 (факт ${handles[0].volume})`);

        const st2 = createRobotTurnServoState();
        const m2 = makeFakeServoManager('ok');
        for (let i = 0; i < 240; i++) stepRobotTurnServo(m2.mgr, st2, servoInput({ torsoOmegaRadPerSec: 3 }));
        let stopFrame = 0;
        for (let i = 1; i <= 60; i++) {
            stepRobotTurnServo(m2.mgr, st2, servoInput({ torsoOmegaRadPerSec: 0 }));
            if (st2.voice === null) {
                stopFrame = i;
                break;
            }
        }
        assert.equal(stopFrame, 13, 'от установившейся громкости при ω=0 остановка ровно за 13 кадров 60 Гц');
    }

    // 4. SFX slider 1 → 0.5 → 0 → 1 and preserving the lock deadline after an earlier failure.
    {
        const { mgr, handles } = makeFakeServoManager('ok');
        const st = createRobotTurnServoState();
        for (let i = 0; i < 120; i++) stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 3 }));
        const baseVol = handles[0].volume;
        stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 3, sfxVolumeScale: 0.5 }));
        assert.ok(
            handles[0].volume <= baseVol * 0.55 && handles[0].volume >= baseVol * 0.45,
            'при 50% громкость снижается на следующем кадре'
        );
        stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 3, sfxVolumeScale: 0 }));
        assert.equal(st.voice, null);
        assert.equal(handles[0].stopCalls, 1);
        assert.equal(handles[0].destroyCalls, 1, 'при SFX 0% голос остановлен и уничтожен в тот же кадр');

        // Returning the slider to 1 during rotation starts a new voice (through the start threshold).
        for (let i = 0; i < 10; i++)
            stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 3, sfxVolumeScale: 1 }));
        assert.equal(handles.length, 2, 'после возврата слайдера к 1 стартовал новый голос');
        assert.equal(st.voice, handles[1]);

        // Now failure lock + brief mute preserves nextStartMs (neither resets nor shortens it).
        stopRobotTurnServo(st);
        const { mgr: fmgr } = makeFakeServoManager('false');
        const fst = createRobotTurnServoState();
        stepRobotTurnServo(fmgr, fst, servoInput({ torsoOmegaRadPerSec: 3 }));
        assert.ok(fst.voice === null);
        const bannedUntil = fst.nextStartMs;
        assert.ok(bannedUntil > fst.elapsedMs + 490);
        // A brief block (keyReady=false / mute) does not reset the lock deadline.
        stepRobotTurnServo(fmgr, fst, servoInput({ keyReady: false }));
        assert.equal(fst.nextStartMs, bannedUntil, 'срок запрета сохраняется при краткой блокировке');
        stepRobotTurnServo(fmgr, fst, servoInput({ sfxVolumeScale: 0 }));
        assert.equal(fst.nextStartMs, bannedUntil, 'mute сохраняет срок запрета');
    }

    // 5. Hard gates: audioUnlocked=false, keyReady=false, teleported, isDead, aimJump, dt=0, negative omega.
    {
        for (const key of ['audioUnlocked', 'teleported', 'isDead', 'aimJump'] as const) {
            const { mgr, handles } = makeFakeServoManager('ok');
            const st = createRobotTurnServoState();
            for (let i = 0; i < 60; i++) stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 3 }));
            assert.ok(st.voice !== null);
            const h = handles[0];
            stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 3, [key]: key !== 'audioUnlocked' }));
            assert.equal(st.voice, null, `${key} мгновенно гасит голос`);
            assert.equal(h.stopCalls, 1);
            assert.equal(h.destroyCalls, 1);
        }
        // keyReady=false from the start: add is never called.
        {
            const { mgr, getAddCalls } = makeFakeServoManager('ok');
            const st = createRobotTurnServoState();
            for (let i = 0; i < 120; i++) stepRobotTurnServo(mgr, st, servoInput({ keyReady: false }));
            assert.equal(getAddCalls(), 0, 'при keyReady=false add не вызывается');
        }
        // dt=0 without hard stop does not start a voice even at omega=3 and high targetFinal.
        {
            const { mgr, getAddCalls } = makeFakeServoManager('ok');
            const st = createRobotTurnServoState();
            for (let i = 0; i < 30; i++) stepRobotTurnServo(mgr, st, servoInput({ dtSec: 0 }));
            assert.equal(getAddCalls(), 0, 'dt=0 не запускает голос');
        }
        // Negative angular velocity also plays (omega = abs, both rotation directions).
        {
            const { mgr } = makeFakeServoManager('ok');
            const st = createRobotTurnServoState();
            for (let i = 0; i < 30; i++) stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: -2.5 }));
            assert.ok(st.voice !== null, 'вращение влево (omega<0) работает через abs');
        }
    }
});

test('robotServo: отказ play()=false/null/throw за 3 с даёт ровно 6 попыток на кадрах 1+j·Hz/2 (60/30/20 Гц), успех на следующей, затухание без рестарта', () => {
    for (const hz of [60, 30, 20]) {
        const expectedFrames = [0, 1, 2, 3, 4, 5].map((j) => 1 + j * (hz / 2));
        for (const mode of ['false', 'null', 'throw'] as const) {
            const { mgr, handles, getAddCalls } = makeFakeServoManager(mode);
            const st = createRobotTurnServoState();
            const attemptFrames: number[] = [];
            for (let k = 0; k < 3 * hz; k++) {
                const before = getAddCalls();
                stepRobotTurnServo(mgr, st, servoInput({ dtSec: 1 / hz, torsoOmegaRadPerSec: 3 }));
                if (getAddCalls() !== before) attemptFrames.push(k + 1);
            }
            assert.deepEqual(attemptFrames, expectedFrames, `${mode} @${hz}Hz кадры попыток совпадают с 1+j·Hz/2`);
            assert.equal(getAddCalls(), 6, `${mode} @${hz}Hz ровно 6 add за 3 с`);
            assert.equal(st.voice, null);
            if (mode === 'null') {
                assert.equal(handles.length, 0, 'при add→null ни один handle не возвращается и не создаёт play');
            } else {
                assert.equal(handles.length, 6, `${mode} @${hz}Hz 6 handle`);
                assert.ok(
                    handles.every((h) => h.playCalls === 1),
                    `${mode}: каждый handle получил ровно 1 play (суммарно 6 play)`
                );
                assert.ok(
                    handles.every((h) => h.destroyCalls === 1),
                    `${mode}: каждый handle уничтожен ровно 1 раз`
                );
            }

            // Succeed on the next (7th) allowed attempt and retain the loop after success.
            let callNo = 0;
            const liveHandles: Array<{
                stopCalls: number;
                destroyCalls: number;
                isPlaying: boolean;
                play(): boolean;
                stop(): boolean;
                setVolume(): void;
                destroy(): void;
            }> = [];
            const flexMgr = {
                add() {
                    callNo++;
                    const okNow = callNo === 7;
                    const h = {
                        stopCalls: 0,
                        destroyCalls: 0,
                        isPlaying: false,
                        play() {
                            if (!okNow) return false;
                            h.isPlaying = true;
                            return true;
                        },
                        stop() {
                            h.stopCalls += 1;
                            h.isPlaying = false;
                            return true;
                        },
                        setVolume() {},
                        destroy() {
                            h.destroyCalls += 1;
                        }
                    };
                    liveHandles.push(h);
                    return h;
                }
            };
            const stFlex = createRobotTurnServoState();
            for (let k = 0; k < 4 * hz; k++)
                stepRobotTurnServo(flexMgr, stFlex, servoInput({ dtSec: 1 / hz, torsoOmegaRadPerSec: 3 }));
            assert.equal(callNo, 7, `@${hz}Hz: 6 отказов, успех ровно на 7-й попытке`);
            assert.ok(stFlex.voice !== null);
            assert.equal(stFlex.voice, liveHandles[6]);
            assert.equal(liveHandles[6].stopCalls, 0, 'успешный голос не остановлен');
            assert.equal(liveHandles[6].destroyCalls, 0);
        }
    }

    // null produces 6 add and exactly 0 play calls (play has a separate counter).
    {
        let adds = 0;
        const mgr = {
            add() {
                adds++;
                return null;
            }
        };
        const st = createRobotTurnServoState();
        for (let k = 0; k < 3 * 60; k++) {
            stepRobotTurnServo(mgr, st, servoInput({}));
        }
        assert.equal(adds, 6, 'null-возврат add даёт 6 попыток add за 3 с');
        assert.equal(st.voice, null);
    }

    // A brief return of rotation before fade-out completes continues the SAME voice without restart.
    {
        const { mgr, handles } = makeFakeServoManager('ok');
        const st = createRobotTurnServoState();
        for (let i = 0; i < 120; i++) stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 3 }));
        // Several frames of omega=0 (fade not complete: gain still >= 0.01), then omega=3 returns:
        for (let i = 0; i < 4; i++) stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 0 }));
        assert.ok(st.voice !== null, 'затухание ещё не дошло до остановки');
        for (let i = 0; i < 60; i++) stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 3 }));
        assert.equal(handles.length, 1, 'краткое возвращение вращения до конца затухания продолжает тот же голос');
        assert.equal(handles[0].stopCalls, 0);
    }
});

test('robotServo + stepRobotBossAnim: непрерывность петли через ±π при монотонном повороте в обе стороны и смене жизни/смерти', () => {
    for (const dir of [1, -1]) {
        const st = createRobotBossAnimState();
        const { mgr, handles, getAddCalls } = makeFakeServoManager('ok');
        const servo = createRobotTurnServoState();
        let prevOmegaAvg = 0;
        for (let k = 0; k < 180; k++) {
            const aim = canonicalAngle(2.9 + dir * 2.4 * (k / 60)); // crosses π and -π
            const pose = stepRobotBossAnim(st, { x: 0, y: 0, rotation: aim, teleportSeq: 1, dtSec: 1 / 60 });
            if (k > 0) {
                assert.equal(pose.aimJump, false, `монотонный переход через ±π не даёт aimJump на кадре ${k}`);
            }
            if (k >= 11) {
                assert.ok(
                    Math.abs(pose.torsoOmegaRadPerSec - 2.4) < 0.01,
                    `torsoOmega стабилизирован на 2.4 (${pose.torsoOmegaRadPerSec})`
                );
            }
            prevOmegaAvg = pose.torsoOmegaRadPerSec;
            stepRobotTurnServo(
                mgr,
                servo,
                servoInput({
                    torsoOmegaRadPerSec: prevOmegaAvg,
                    aimJump: pose.aimJump,
                    teleported: pose.teleportedThisFrame
                })
            );
        }
        assert.equal(getAddCalls(), 1, 'при непрерывном повороте через ±π создан ровно 1 голос и он не прерывался');
        assert.ok(handles[0].isPlaying && handles[0].stopCalls === 0);

        // A life change (seq) immediately stops the loop (teleport/sync without sound).
        const poseNewLife = stepRobotBossAnim(st, { x: 900, y: 900, rotation: 0, teleportSeq: 2, dtSec: 1 / 60 });
        stepRobotTurnServo(
            mgr,
            servo,
            servoInput({
                torsoOmegaRadPerSec: poseNewLife.torsoOmegaRadPerSec,
                aimJump: poseNewLife.aimJump,
                teleported: poseNewLife.teleportedThisFrame
            })
        );
        assert.equal(servo.voice, null, 'смена teleportSeq останавливает сервопривод');
        assert.equal(handles[0].stopCalls, 1);
        assert.equal(handles[0].destroyCalls, 1);

        // isDead immediately stops the voice and creates no new ones while isDead=true.
        for (let i = 0; i < 60; i++)
            stepRobotTurnServo(mgr, servo, servoInput({ torsoOmegaRadPerSec: 3, isDead: true }));
        assert.equal(servo.voice, null);
        assert.equal(getAddCalls(), 1);
    }
});

// ---------- External zombie (III.4) and hero (IV.2) parameters on the shared bipedGait API (contract for C and D) ----------

test('bipedGait API принимает без правок параметры зомби (III.4) и героя шаг/бег/back (II.3/IV.2): базовые инварианты V.3/V.4', () => {
    // Table II.3: zombie.
    const Z_GAIT: BipedGaitParams = {
        strideHalf: 32,
        fxOffset: -64,
        fyStance: 32,
        footLength: 66,
        splayBoost: 5,
        liftScaleAmp: 0.04
    };
    const Z_TUNE: BipedGaitTune = {
        hipX: 4,
        hipAbsY: 20,
        minScale: 0.6,
        maxScale: 1.6,
        headingTurnRate: 10,
        swingMaxStepSpeed: 2100,
        maxAnchorSpeed: Infinity
    };
    // Table II.3: hero walk / run.
    const H_WALK: BipedGaitParams = {
        strideHalf: 26,
        fxOffset: -34,
        fyStance: 32,
        footLength: 57,
        splayBoost: 3,
        liftScaleAmp: 0
    };
    const H_RUN: BipedGaitParams = { ...H_WALK, strideHalf: 32 };
    const H_TUNE: BipedGaitTune = {
        hipX: -8,
        hipAbsY: 17,
        minScale: 0.5,
        maxScale: 1.4,
        headingTurnRate: 12,
        swingMaxStepSpeed: 1800,
        maxAnchorSpeed: 900
    };

    // Zombie straight at 630: 59 entries at each frequency, ≥290/115/55 pairs, scale [0.6,1.6], 0 releases, pixel (82,20).
    for (const [hz, minPairs] of [
        [60, 290],
        [30, 115],
        [20, 55]
    ] as const) {
        const st = createBipedState();
        const prevInSt = [true, false],
            prevAnch = [false, false];
        const prevF = [
            { x: 0, y: 0 },
            { x: 0, y: 0 }
        ];
        let entries = 0,
            landings = 0,
            pairs = 0,
            maxMove = 0;
        for (let k = 0; k <= 6 * hz; k++) {
            const p = stepBipedGait(
                st,
                { x: (630 * k) / hz, y: 0, rotation: 0, teleportSeq: 1, dtSec: 1 / hz },
                Z_GAIT,
                Z_TUNE
            );
            assert.equal(p.forcedRelease, false);
            for (let i = 0; i < 2; i++) {
                const l = p.legs[i];
                assert.ok(l.scale >= 0.6 - 1e-9 && l.scale <= 1.6 + 1e-9);
                if (k > 0 && l.inStance && !prevInSt[i]) entries++;
                if (p.stanceEntered[i]) landings++;
                if (k > 0) {
                    const mv = Math.hypot(l.footWorld.x - prevF[i].x, l.footWorld.y - prevF[i].y);
                    maxMove = Math.max(maxMove, mv);
                    if (prevAnch[i] && l.anchored) pairs++;
                    // Boot reference pixel (82,20): relative to hip (16,20), (66*scale, 0) along rotation.
                    const rot = p.legHeading + l.angle;
                    const px = l.hipWorld.x + Math.cos(rot) * (66 * l.scale);
                    const py = l.hipWorld.y + Math.sin(rot) * (66 * l.scale);
                    assert.ok(Math.hypot(px - l.footWorld.x, py - l.footWorld.y) < 1e-7);
                }
                prevF[i] = { x: l.footWorld.x, y: l.footWorld.y };
                prevInSt[i] = l.inStance;
                prevAnch[i] = l.anchored;
            }
        }
        assert.ok(maxMove <= 2100 / hz + 1e-6, `зомби 630 @${hz} maxMove ${maxMove} ≤ ${2100 / hz + 1e-6}`);
        assert.equal(entries, 59, `зомби 630 @${hz}: 59 фазовых входов`);
        assert.equal(landings, 59, `зомби 630 @${hz}: все 59 посадок состоялись`);
        assert.ok(pairs >= minPairs, `зомби 630 @${hz}: пар ${pairs} ≥ ${minPairs}`);
    }

    // Hero 300 fwd/back and 540 fwd/back: 35/35 and 51/51 successful landings, 0 releases, scale in [0.5,1.4].
    for (const [v, gait, expected] of [
        [300, H_WALK, 35],
        [540, H_RUN, 51]
    ] as const) {
        for (const back of [false, true]) {
            for (const hz of [60, 30, 20]) {
                const st = createBipedState();
                let lands = 0;
                const prevInSt = [true, false];
                for (let k = 0; k <= 6 * hz; k++) {
                    const p = stepBipedGait(
                        st,
                        {
                            x: 3000 + (v * k) / hz,
                            y: 3000,
                            rotation: back ? Math.PI : 0,
                            teleportSeq: 1,
                            dtSec: 1 / hz,
                            back
                        },
                        gait,
                        H_TUNE
                    );
                    assert.equal(p.forcedRelease, false);
                    for (let i = 0; i < 2; i++) {
                        const l = p.legs[i];
                        assert.ok(l.scale >= 0.5 - 1e-9 && l.scale <= 1.4 + 1e-9);
                        if (k > 0 && l.inStance && !prevInSt[i]) {
                            assert.equal(p.stanceEntered[i], true);
                        }
                        if (p.stanceEntered[i]) lands++;
                        prevInSt[i] = l.inStance;
                    }
                }
                assert.equal(lands, expected, `герой ${v} back=${back} @${hz}: ${expected}/${expected} посадок`);
            }
        }
    }

    // Hero dash (speed > maxAnchorSpeed = 900): translate feet by (dx, dy) without a step, heading change or cue; 50/100/150 px per frame.
    {
        const st = createBipedState();
        stepBipedGait(st, { x: 0, y: 0, rotation: 0.3, teleportSeq: 1, dtSec: 0 }, H_WALK, H_TUNE);
        const h0 = st.legHeading;
        const ph0 = st.phaseCycles;
        for (const jump of [50, 100, 150]) {
            const prev = st.footWorld.map((p) => ({ x: p.x, y: p.y }));
            const p = stepBipedGait(
                st,
                { x: st.lastX + jump, y: st.lastY, rotation: 0.3, teleportSeq: 1, dtSec: 1 / 60 },
                H_WALK,
                H_TUNE
            );
            assert.equal(p.landed, false);
            assert.equal(p.phaseCycles, ph0, 'dash не двигает фазу');
            assert.equal(p.legHeading, h0, 'dash не меняет курс');
            for (let i = 0; i < 2; i++) {
                assert.ok(
                    Math.abs(p.legs[i].footWorld.x - (prev[i].x + jump)) < 1e-9,
                    'стопа перенесена ровно на dx без шага'
                );
                assert.ok(Math.abs(p.legs[i].footWorld.y - prev[i].y) < 1e-9);
            }
        }
    }
});

// ---------- Boot visibility and hip placement computed from WebP alpha masks (II.5 line 401, VII.4) ----------

function isOpaque(buf: Uint8Array, w: number, h: number, px: number, py: number): boolean {
    if (px < 0 || py < 0 || px >= w || py >= h) return false;
    return buf[(py * w + px) * 4 + 3] >= 128;
}

const covers = (
    buf: Uint8Array,
    w: number,
    h: number,
    spec: { originX: number; originY: number },
    wx: number,
    wy: number,
    bx: number,
    by: number,
    rot: number
): boolean => {
    const dx = wx - bx;
    const dy = wy - by;
    const c = Math.cos(-rot);
    const s = Math.sin(-rot);
    const lx = dx * c - dy * s;
    const ly = dx * s + dy * c;
    return isOpaque(buf, w, h, Math.floor(lx + spec.originX * w), Math.floor(ly + spec.originY * h));
};

// Read source RGBA PNG tools/robot-boss-src/<name>.png (already target size w×h, see pack_robot_boss_textures.mjs):
// the WebP alpha channel (alpha_q 100) matches byte for byte, so α≥128 masks are identical without external utilities.
function readRobotPartRgba(name: string, w: number, h: number): Uint8Array {
    const abs = fileURLToPath(new URL(`../../../tools/robot-boss-src/${name}.png`, import.meta.url));
    const png = readPngRgba(abs);
    assert.deepEqual(
        [png.width, png.height, png.rgba.length],
        [w, h, w * h * 4],
        `${name}.png должен быть ${w}×${h} RGBA`
    );
    return png.rgba;
}

test('II.5 видимость ботинка ноги робота (x≥84, α≥128) и нахлёст бедра на 100 фазах вперёд/боком/назад при ok и dmg масках', (t) => {
    const leg = readRobotPartRgba('leg', 128, 72);
    const torsoOk = readRobotPartRgba('torso-ok', 159, 170);
    const torsoDmg = readRobotPartRgba('torso-dmg', 159, 170);
    const armLOk = readRobotPartRgba('arm-l-ok', 278, 70);
    const armLDmg = readRobotPartRgba('arm-l-dmg', 278, 70);
    const armROk = readRobotPartRgba('arm-r-ok', 278, 76);
    const armRDmg = readRobotPartRgba('arm-r-dmg', 278, 76);

    const bootPixels: Array<[number, number]> = [];
    const hipPixels: Array<[number, number]> = [];
    for (let y = 0; y < 72; y++) {
        for (let x = 0; x < 128; x++) {
            const a = leg[(y * 128 + x) * 4 + 3];
            if (x >= 84 && a >= 128) bootPixels.push([x, y]);
            if (x >= 2 && x <= 26 && a >= 128) hipPixels.push([x, y]);
        }
    }
    assert.ok(bootPixels.length > 500, 'ботинок содержит непустую область видимых пикселей');

    const modes: Array<[string, number, number]> = [
        ['прямо', 0, 1],
        ['боком', Math.PI / 2, 1],
        ['назад', Math.PI, 1],
        ['back-флаг', 0, -1]
    ];

    const metrics: string[] = [];
    for (const [hpLabel, tBuf, alBuf, arBuf] of [
        ['HP100', torsoOk, armLOk, armROk],
        ['HP55', torsoDmg, armLDmg, armRDmg]
    ] as const) {
        for (const [modeName, legHeading, sign] of modes) {
            let minVis = Infinity;
            let sumVis = 0;
            let minHipOverlap = Infinity;
            for (let k = 0; k < 100; k++) {
                const phase = k / 100;
                let vis = 0;
                let tot = 0;
                let hipHit = 0;
                let hipTot = 0;
                for (let i = 0; i < 2; i++) {
                    const q = i === 0 ? -1 : 1;
                    const b = computeBipedLegBase((phase + i / 2) % 1, q, RB_GAIT, sign);
                    const ox = b.fx * b.liftPop;
                    const oy = b.fy * b.liftPop;
                    const angle = Math.atan2(oy, ox);
                    const scale = Math.hypot(ox, oy) / RB_LEG_LAYER.footLength;
                    const hipLocalX = RB_GAIT_TUNE.hipX;
                    const hipLocalY = q * RB_GAIT_TUNE.hipAbsY;
                    const hipPos = placeLocalOnBody(0, 0, legHeading, hipLocalX, hipLocalY);
                    const legRot = legHeading + angle;
                    const cosL = Math.cos(legRot);
                    const sinL = Math.sin(legRot);
                    const toWorld = (x: number, y: number) => {
                        const lx = (x - 16) * scale;
                        const ly = (y - 36) * scale;
                        return { wx: hipPos.x + cosL * lx - sinL * ly, wy: hipPos.y + sinL * lx + cosL * ly };
                    };
                    const occluded = (wx: number, wy: number): boolean =>
                        covers(tBuf, 159, 170, RB_TORSO_LAYER, wx, wy, 0, 0, 0) ||
                        covers(
                            alBuf,
                            278,
                            70,
                            RB_ARM_L_LAYER,
                            wx,
                            wy,
                            RB_ARM_L_LAYER.shoulderLocalX,
                            RB_ARM_L_LAYER.shoulderLocalY,
                            0
                        ) ||
                        covers(
                            arBuf,
                            278,
                            76,
                            RB_ARM_R_LAYER,
                            wx,
                            wy,
                            RB_ARM_R_LAYER.shoulderLocalX,
                            RB_ARM_R_LAYER.shoulderLocalY,
                            0
                        );

                    for (const [x, y] of bootPixels) {
                        tot++;
                        const { wx, wy } = toWorld(x, y);
                        if (!occluded(wx, wy)) vis++;
                    }
                    for (const [x, y] of hipPixels) {
                        hipTot++;
                        const { wx, wy } = toWorld(x, y);
                        if (occluded(wx, wy)) hipHit++;
                    }
                }
                const frac = vis / tot;
                minVis = Math.min(minVis, frac);
                sumVis += frac;
                minHipOverlap = Math.min(minHipOverlap, hipHit / hipTot);
            }
            const meanVis = sumVis / 100;
            metrics.push(
                `${hpLabel} ${modeName}: boot visible min=${(minVis * 100).toFixed(1)}% mean=${(meanVis * 100).toFixed(1)}%, hip overlap min=${(minHipOverlap * 100).toFixed(1)}%`
            );
            assert.ok(
                minVis > 0.05,
                `${hpLabel} ${modeName}: ботинок виден на всех 100 фазах (min ${(minVis * 100).toFixed(1)}% > 5%) — нет полного скрытия`
            );
            assert.ok(
                minHipOverlap > 0.3,
                `${hpLabel} ${modeName}: бедро уходит под торс (нахлёст бедра min ${(minHipOverlap * 100).toFixed(1)}%) — нет оторванной ноги`
            );
        }
    }
    for (const line of metrics) t.diagnostic(line);
});

test('упоминания базовых констант дула совпадают с manifest origin расчётом (самопроверка без магических расхождений)', () => {
    assert.equal(BOSS_MUZZLE_LOCAL_X, 1275 * 0.18);
    assert.equal(BOSS_MUZZLE_LOCAL_Y, 458 * 0.18);
});

function findAnchoredRobotStep() {
    const st = createBipedState();
    let prevAnch = [false, false];
    for (let k = 0; k < 120; k++) {
        const x = (200 * k) / 60;
        const pose = stepBipedGait(
            st,
            { x, y: 0, rotation: 0, teleportSeq: 1, dtSec: k === 0 ? 0 : 1 / 60 },
            RB_GAIT,
            RB_GAIT_TUNE
        );
        for (let i = 0; i < 2; i++) {
            if (pose.legs[i].anchored && prevAnch[i] && pose.legs[i].inStance) {
                return { st, pose, legIndex: i, xNow: x };
            }
        }
        prevAnch = pose.legs.map((l) => l.anchored);
    }
    throw new Error('не найден кадр с активным якорем в середине стойки');
}

test('P1-1 регрессия bipedGait: кадр dtSec=0 / <0 / NaN без сдвига сохраняет активный якорь стойки, а dtSec<=0 со сдвигом идёт в reset', () => {
    for (const dtZero of [0, -1 / 60, -0.5, Number.NaN]) {
        const { st, legIndex, xNow } = findAnchoredRobotStep();
        const footBefore = { x: st.footWorld[legIndex].x, y: st.footWorld[legIndex].y };
        const anchorFlagsBefore = [...st.anchorActive];
        const zeroFrame = stepBipedGait(
            st,
            { x: xNow, y: 0, rotation: 0, teleportSeq: 1, dtSec: dtZero },
            RB_GAIT,
            RB_GAIT_TUNE
        );
        assert.equal(zeroFrame.teleportedThisFrame, false, `dtSec=${String(dtZero)} без сдвига не должен быть reset`);
        assert.equal(zeroFrame.landed, false);
        assert.deepEqual(zeroFrame.stanceEntered, [false, false]);
        assert.equal(zeroFrame.speed, 0);
        assert.equal(st.anchorActive[legIndex], true, 'state.anchorActive стойки сохранён');
        assert.equal(zeroFrame.legs[legIndex].anchored, true, 'leg.anchored активного якоря сохранён после dt=0');
        assert.ok(
            Math.hypot(
                zeroFrame.legs[legIndex].footWorld.x - footBefore.x,
                zeroFrame.legs[legIndex].footWorld.y - footBefore.y
            ) < 1e-7,
            'footWorld на кадре dt=0 не сдвинулся'
        );
        for (let j = 0; j < 2; j++) {
            assert.equal(
                zeroFrame.legs[j].anchored,
                anchorFlagsBefore[j] && st.wasInStance[j],
                'anchored ноги j соответствует её якорю (не blanket true)'
            );
        }

        // Next normal movement frame: the foot continues to hold its anchor.
        const nextPose = stepBipedGait(
            st,
            { x: xNow + 200 / 60, y: 0, rotation: 0, teleportSeq: 1, dtSec: 1 / 60 },
            RB_GAIT,
            RB_GAIT_TUNE
        );
        assert.equal(nextPose.legs[legIndex].anchored, true, 'на следующем кадре движения нога остаётся anchored');
        assert.ok(
            Math.hypot(
                nextPose.legs[legIndex].footWorld.x - footBefore.x,
                nextPose.legs[legIndex].footWorld.y - footBefore.y
            ) < 1e-7,
            `footWorld после кадра dt=0 и кадра движения сдвинулся <1e-7 от исходной точки (факт ${Math.hypot(nextPose.legs[legIndex].footWorld.x - footBefore.x, nextPose.legs[legIndex].footWorld.y - footBefore.y)})`
        );
    }

    // dtSec <= 0 / NaN WITH movement must enter the reset branch, not the pose-preservation branch.
    for (const dtBad of [0, -1 / 60, Number.NaN]) {
        const { st, xNow } = findAnchoredRobotStep();
        const shifted = stepBipedGait(
            st,
            { x: xNow + 5, y: 0, rotation: 0, teleportSeq: 1, dtSec: dtBad },
            RB_GAIT,
            RB_GAIT_TUNE
        );
        assert.equal(
            shifted.teleportedThisFrame,
            true,
            `dtSec=${String(dtBad)} со сдвигом 5 px — reset (teleportedThisFrame)`
        );
        assert.equal(shifted.landed, false, 'на сбросе нет звукового фронта');
        assert.deepEqual(shifted.stanceEntered, [false, false]);
    }
});

test('P2-4 регрессия robotServo: исключение setVolume при старте и в ходе игры гасит и уничтожает голос, сбрасывает lastVolume и взводит retry 500 мс', () => {
    // Case 1: setVolume throws on the initial call after successful play().
    {
        let throwSetVolume = true;
        let addCalls = 0;
        const handles: Array<{
            volume: number;
            setCalls: number;
            stopCalls: number;
            destroyCalls: number;
            playCalls: number;
        }> = [];
        const mgr = {
            add() {
                addCalls += 1;
                const h = {
                    volume: 0,
                    setCalls: 0,
                    stopCalls: 0,
                    destroyCalls: 0,
                    playCalls: 0,
                    play() {
                        h.playCalls += 1;
                        return true;
                    },
                    stop() {
                        h.stopCalls += 1;
                        return true;
                    },
                    setVolume(v: number) {
                        h.setCalls += 1;
                        if (throwSetVolume) throw new Error('synthetic setVolume failure on start');
                        h.volume = v;
                    },
                    destroy() {
                        h.destroyCalls += 1;
                    }
                };
                handles.push(h);
                return h;
            }
        };
        const st = createRobotTurnServoState();
        stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 3, dtSec: 1 / 60 }));
        assert.equal(addCalls, 1);
        assert.equal(handles[0].playCalls, 1);
        assert.ok(handles[0].setCalls >= 1, 'setVolume реально вызывался на старте');
        assert.equal(st.voice, null, 'после исключения setVolume голос не остаётся висеть в state.voice');
        assert.equal(st.gain, 0);
        assert.equal(st.lastVolume, 0, 'lastVolume не остаётся выставленным на упавшее значение');
        assert.equal(handles[0].stopCalls, 1, 'упавший handle остановлен ровно 1 раз');
        assert.equal(handles[0].destroyCalls, 1, 'упавший handle уничтожен ровно 1 раз');
        assert.ok(Math.abs(st.nextStartMs - (st.elapsedMs + 500)) < 1e-6, 'retry назначен через 500 мс');

        // During the first 500 ms retry lock add is not called; after expiry with working setVolume, a clean new voice starts.
        stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 3, dtSec: 0.2 }));
        assert.equal(addCalls, 1, 'в период запрета 500 мс повторного add нет');
        throwSetVolume = false;
        for (let i = 0; i < 10; i++) stepRobotTurnServo(mgr, st, servoInput({ torsoOmegaRadPerSec: 3, dtSec: 0.05 }));
        assert.ok(st.voice !== null, 'после истечения retry стартует новый голос');
        assert.equal(handles.length, 2);
        assert.ok(
            Math.abs(st.lastVolume - handles[1].volume) < 1e-12,
            'lastVolume соответствует реально выставленному volume'
        );
        assert.ok(handles[1].volume > 0);
    }

    // Case 2: setVolume throws on an already-playing voice (when the SFX slider changes): stop under the same rule.
    {
        let throwSetVolume = false;
        const live: Array<{ volume: number; stopCalls: number; destroyCalls: number }> = [];
        const wrappedMgr = {
            add() {
                const h = {
                    volume: 0,
                    stopCalls: 0,
                    destroyCalls: 0,
                    setVolume(v: number) {
                        if (throwSetVolume) throw new Error('setVolume fail mid-play');
                        h.volume = v;
                    },
                    play() {
                        return true;
                    },
                    stop() {
                        h.stopCalls += 1;
                        return true;
                    },
                    destroy() {
                        h.destroyCalls += 1;
                    }
                };
                live.push(h);
                return h;
            }
        };
        const st = createRobotTurnServoState();
        for (let i = 0; i < 60; i++) stepRobotTurnServo(wrappedMgr, st, servoInput({ torsoOmegaRadPerSec: 3 }));
        assert.ok(st.voice !== null);
        assert.ok(live[0].volume > 0);
        throwSetVolume = true;
        stepRobotTurnServo(wrappedMgr, st, servoInput({ torsoOmegaRadPerSec: 3, sfxVolumeScale: 0.5 }));
        assert.equal(st.voice, null);
        assert.equal(st.gain, 0);
        assert.equal(st.lastVolume, 0);
        assert.equal(live[0].stopCalls, 1);
        assert.equal(live[0].destroyCalls, 1);
        assert.ok(Math.abs(st.nextStartMs - (st.elapsedMs + 500)) < 1e-6);
    }
});

test('P2-5 регрессия подвески: suspensionAgeMs растёт ровно на dt*1000 без звукового клампа 0.1 с (звуковые часы сохраняют кламп 0.1 с)', () => {
    const st = createRobotBossAnimState();
    let tSec = 0;
    let checkedBigDtFrames = 0;
    for (let k = 0; k < 240; k++) {
        const dt = k % 3 === 0 ? 0.15 : k % 3 === 1 ? 0.12 : 1 / 60; // all dt <= 0.25, so no reset due to dt
        const prevAge = st.suspensionAgeMs;
        const hadLast = st.biped.hasLast;
        tSec += dt;
        const pose = stepRobotBossAnim(st, { x: 200 * tSec, y: 0, rotation: 0, teleportSeq: 1, dtSec: dt });
        if (!hadLast) {
            assert.equal(pose.teleportedThisFrame, true);
            continue;
        }
        assert.equal(pose.teleportedThisFrame, false);
        if (pose.landed) {
            assert.equal(pose.suspensionAgeMs, 0, 'фронт landed сбрасывает suspensionAgeMs в 0');
        } else {
            const expected = prevAge + dt * 1000;
            assert.ok(
                Math.abs(pose.suspensionAgeMs - expected) < 1e-5,
                `suspensionAgeMs прибавляет dt*1000=${dt * 1000} мс без клампа (ожид ${expected}, факт ${pose.suspensionAgeMs})`
            );
            if (dt > 0.1) checkedBigDtFrames++;
        }
    }
    assert.ok(
        checkedBigDtFrames > 0,
        'проверены кадры с dt > 0.1 с (0.12/0.15 с), которые раньше ошибочно клампились до 100 мс'
    );

    // Sound clocks still use the 0.1 s clamp ceiling from II.6.1.
    const sst = createRobotStepSoundState();
    stepRobotBossSounds(sst, {
        dtSec: 0.5,
        landed: false,
        teleportedThisFrame: false,
        isDead: false,
        speed: 0,
        distToHero: 100,
        stepReady: true,
        teleportSeq: 1
    });
    assert.ok(
        Math.abs(sst.soundElapsedMs - 100) < 1e-9,
        `звуковой кламп dtSec до 0.1 с сохранён (факт ${sst.soundElapsedMs} мс)`
    );
});
