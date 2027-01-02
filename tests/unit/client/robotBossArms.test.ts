import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createBossAiState, stepBossAi } from '../../../server/bossAi.ts';
import {
    BOSS_ARM_MUZZLE_DIST,
    BOSS_ARM_YAW_MAX_RAD,
    BOSS_ID,
    BOSS_MUZZLE_LOCAL_X,
    BOSS_MUZZLE_LOCAL_Y,
    BOSS_SHOULDER_LOCAL_X,
    STEP_MS,
    STEP_SECONDS,
    WORLD_SIZE
} from '../../../shared/constants.ts';
import {
    bossArmMuzzlePosition,
    bossMuzzlePosition,
    bossShoulderPosition,
    borderWallShapes
} from '../../../shared/geometry.ts';
import { canonicalAngle } from '../../../shared/movement.ts';
import { mulberry32 } from '../../../shared/rng.ts';
import { parsePlayerState } from '../../../shared/validators.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const bossViewMod = await loadSrcModule<typeof import('../../../src/view/bossView.ts')>('src/view/bossView.ts');
const animMod = await loadSrcModule<typeof import('../../../src/view/robotBossAnim.ts')>('src/view/robotBossAnim.ts');
const artMod = await loadSrcModule<typeof import('../../../src/view/robotBossArt.ts')>('src/view/robotBossArt.ts');
const servoMod = await loadSrcModule<typeof import('../../../src/view/robotServo.ts')>('src/view/robotServo.ts');

const { RB_ARM_L_LAYER, RB_ARM_R_LAYER, RB_EYE_LOCAL } = artMod;
const { placeLocalOnBody } = animMod;

// Muzzle pixel in the original robot art canvas (1888.5, 1020.5 + sign*458), as in robotBossAnim.test.ts.
const MUZZLE_SRC_X = 1888.5;
const MUZZLE_SRC_Y = 1020.5;
const MUZZLE_SRC_DY = 458;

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
        img.destroy = () => {
            img.destroyed = true;
            return img;
        };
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
            add() {
                return null;
            },
            removeByKey() {
                return 0;
            }
        },
        cameras: { main: { shake() {}, worldView: { contains: () => true } } }
    };
    return { scene, images };
}

function uvToWorld(img: MockImg, texW: number, texH: number, px: number, py: number): { x: number; y: number } {
    const u = px / texW;
    const v = py / texH;
    const lx = (u - img.originX) * texW * img.scaleX;
    const ly = (v - img.originY) * texH * img.scaleY;
    const c = Math.cos(img.rotation);
    const s = Math.sin(img.rotation);
    return { x: img.x + lx * c - ly * s, y: img.y + lx * s + ly * c };
}

function renderedArmMuzzle(img: MockImg, layer: typeof RB_ARM_L_LAYER | typeof RB_ARM_R_LAYER, sign: -1 | 1) {
    const [cx, cy, cw, ch] = layer.sourceCrop;
    const muzzlePxX = ((MUZZLE_SRC_X - cx) / cw) * layer.width;
    const muzzlePxY = ((MUZZLE_SRC_Y + sign * MUZZLE_SRC_DY - cy) / ch) * layer.height;
    return uvToWorld(img, layer.width, layer.height, muzzlePxX, muzzlePxY);
}

function angleDiff(from: number, to: number): number {
    return Math.atan2(Math.sin(to - from), Math.cos(to - from));
}

function round3(a: number): number {
    return Math.round(canonicalAngle(a) * 1000) / 1000 || 0;
}

test('паритет плеч арта с BOSS_SHOULDER_LOCAL_X/BOSS_MUZZLE_LOCAL_Y и геометрия bossArmMuzzlePosition', () => {
    assert.equal(RB_ARM_L_LAYER.shoulderLocalX, BOSS_SHOULDER_LOCAL_X);
    assert.equal(RB_ARM_R_LAYER.shoulderLocalX, BOSS_SHOULDER_LOCAL_X);
    assert.equal(RB_ARM_L_LAYER.shoulderLocalY, -BOSS_MUZZLE_LOCAL_Y);
    assert.equal(RB_ARM_R_LAYER.shoulderLocalY, BOSS_MUZZLE_LOCAL_Y);
    assert.equal(BOSS_ARM_MUZZLE_DIST, BOSS_MUZZLE_LOCAL_X - BOSS_SHOULDER_LOCAL_X);
    assert.ok(Math.abs(BOSS_ARM_MUZZLE_DIST - 243.45) < 1e-9);

    // View-module re-exports point to the shared geometry.
    assert.equal(bossViewMod.bossArmMuzzlePosition, bossArmMuzzlePosition);
    assert.equal(bossViewMod.bossMuzzlePosition, bossMuzzlePosition);
    assert.equal(animMod.bossArmMuzzlePosition, bossArmMuzzlePosition);

    // When armAngle === bodyAngle, the arm muzzle matches the original body muzzle bossMuzzlePosition.
    for (const angle of [0, 0.7, -1.9, Math.PI / 2, 3.0]) {
        for (const sign of [-1, 1] as const) {
            const armM = bossArmMuzzlePosition(3100, 3000, angle, angle, sign);
            const bodyM = bossMuzzlePosition(3100, 3000, angle, sign);
            assert.ok(Math.hypot(armM.x - bodyM.x, armM.y - bodyM.y) < 1e-9);
        }
    }
});

test('BossView: торс ровно r.rotation, голова мгновенно r.bossAimAngle (скачки 0.2→1.8→−2.4), руки в плечах по bossArmAngles', () => {
    const { scene } = makeRobotScene();
    const view = new bossViewMod.BossView(scene as never, {
        flashManager: { createShotFlash() {} } as never,
        getHeroPos: () => ({ x: 3000, y: 3000 }),
        getSelfId: () => 'p1'
    });
    try {
        const body = view.body as unknown as MockImg;
        const head = view.head as unknown as MockImg;
        const armL = view.armL as unknown as MockImg;
        const armR = view.armR as unknown as MockImg;
        const eyeGlow = view.eyeGlow as unknown as MockImg;

        const heads = [0.2, 1.8, -2.4, 2.9, -0.7];
        heads.forEach((aimAngle, k) => {
            const armAngles: [number, number] = [aimAngle - 0.3, aimAngle + 0.4];
            const r = {
                x: 3100,
                y: 3000,
                rotation: 0.3,
                bossAimAngle: aimAngle,
                bossArmAngles: armAngles,
                hp: 100,
                teleportSeq: 1
            };
            view.update(r, 1000 + k * 16.7, 1 / 60);
            assert.ok(Math.abs(body.rotation - 0.3) < 1e-12, `body.rotation неизменен (${body.rotation})`);
            assert.ok(
                Math.abs(head.rotation - aimAngle) < 1e-12,
                `head.rotation мгновенно bossAimAngle (${head.rotation})`
            );
            assert.ok(Math.abs(eyeGlow.rotation - head.rotation) < 1e-12, 'eyeGlow.rotation равен head.rotation');
            const expectedEye = placeLocalOnBody(head.x, head.y, head.rotation, RB_EYE_LOCAL.x, RB_EYE_LOCAL.y);
            assert.ok(
                Math.hypot(eyeGlow.x - expectedEye.x, eyeGlow.y - expectedEye.y) < 1e-9,
                'eyeGlow на глазу головы'
            );

            assert.ok(Math.abs(armL.rotation - armAngles[0]) < 1e-12, 'armL.rotation = bossArmAngles[0]');
            assert.ok(Math.abs(armR.rotation - armAngles[1]) < 1e-12, 'armR.rotation = bossArmAngles[1]');
            const shL = bossShoulderPosition(r.x, r.y, r.rotation, -1);
            const shR = bossShoulderPosition(r.x, r.y, r.rotation, 1);
            assert.ok(
                Math.hypot(armL.x - shL.x, armL.y - shL.y) < 1e-9,
                'плечо armL на корпусе (не на baseX подвески)'
            );
            assert.ok(Math.hypot(armR.x - shR.x, armR.y - shR.y) < 1e-9, 'плечо armR на корпусе');
        });

        // Without the new fields (old nine-key snapshot / E2E test), fall back to r.rotation as before.
        view.update({ x: 3100, y: 3000, rotation: 1.25, hp: 100, teleportSeq: 1 }, 1200, 1 / 60);
        assert.ok(Math.abs(head.rotation - 1.25) < 1e-12, 'fallback головы без bossAimAngle → r.rotation');
        assert.ok(
            Math.abs(armL.rotation - 1.25) < 1e-12 && Math.abs(armR.rotation - 1.25) < 1e-12,
            'fallback рук → r.rotation'
        );
    } finally {
        view.destroy();
    }
});

test('aimJump и torsoOmega считаются только от корпуса: скачки головы на ±2 рад не глушат петлю сервопривода', () => {
    const st = animMod.createRobotBossAnimState();
    const servo = servoMod.createRobotTurnServoState();
    const handles: Array<{ isPlaying: boolean; stopCalls: number }> = [];
    const mgr = {
        add: () => {
            const h = {
                isPlaying: false,
                stopCalls: 0,
                volume: 0,
                play() {
                    h.isPlaying = true;
                    return true;
                },
                stop() {
                    h.stopCalls += 1;
                    h.isPlaying = false;
                    return true;
                },
                setVolume(v: number) {
                    h.volume = v;
                    return true;
                },
                destroy() {
                    h.isPlaying = false;
                }
            };
            handles.push(h);
            return h;
        }
    };

    const dt = 1 / 60;
    let sawVoice = false;
    for (let k = 0; k < 60; k++) {
        const rotation = canonicalAngle(0.2 + k * 0.01); // body turns smoothly at 0.6 rad/s (> ENTER 0.35, step 0.01 << aimJump threshold)
        const headAngle = k % 2 === 0 ? 2.4 : -2.2; // head jumps nearly π every other frame
        const pose = animMod.stepRobotBossAnim(st, {
            x: 0,
            y: 0,
            rotation,
            headAngle,
            teleportSeq: 1,
            dtSec: dt
        });
        assert.equal(pose.torsoAngle, rotation);
        assert.equal(pose.headAngle, headAngle);
        if (k > 0) {
            assert.equal(pose.aimJump, false, `скачок головы на кадре ${k} не даёт aimJump`);
            assert.ok(
                pose.torsoOmegaRadPerSec > 0.5,
                `torsoOmegaRadPerSec корпуса не падает от головы (${pose.torsoOmegaRadPerSec})`
            );
        }
        servoMod.stepRobotTurnServo(mgr, servo, {
            dtSec: dt,
            torsoOmegaRadPerSec: pose.torsoOmegaRadPerSec,
            distPx: 400,
            sfxVolumeScale: 1,
            audioUnlocked: true,
            keyReady: true,
            aimJump: pose.aimJump,
            teleported: pose.teleportedThisFrame,
            isDead: false
        });
        if (servo.voice) sawVoice = true;
        if (sawVoice) {
            assert.notEqual(servo.voice, null, `петля серво не прерывается скачками головы на кадре ${k}`);
        }
    }
    assert.equal(sawVoice, true, 'петля серво стартовала от медленного поворота корпуса 0.6 рад/с');
    assert.equal(handles.length, 1, 'создан ровно один голос петли на всё время');

    // An actual 1 rad body jump sets aimJump true and immediately silences the servo.
    const pJump = animMod.stepRobotBossAnim(st, {
        x: 0,
        y: 0,
        rotation: st.prevAim + 1,
        headAngle: st.prevAim + 1,
        teleportSeq: 1,
        dtSec: dt
    });
    assert.equal(pJump.aimJump, true);
    servoMod.stepRobotTurnServo(mgr, servo, {
        dtSec: dt,
        torsoOmegaRadPerSec: pJump.torsoOmegaRadPerSec,
        distPx: 400,
        sfxVolumeScale: 1,
        audioUnlocked: true,
        keyReady: true,
        aimJump: pJump.aimJump,
        teleported: pJump.teleportedThisFrame,
        isDead: false
    });
    assert.equal(servo.voice, null, 'при настоящем скачке корпуса петля остановлена');
});

test('Отрендеренный пиксель дула Image совпадает с серверным bossArmMuzzlePosition <0.1 px на всех фазах размаха и при подвеске', () => {
    const obstacles = borderWallShapes(WORLD_SIZE);
    const ai = createBossAiState(0);
    const rng = mulberry32(2026);
    let x = 3072;
    let y = 3072;
    let rotation = 0;

    const { scene } = makeRobotScene();
    const view = new bossViewMod.BossView(scene as never, {
        flashManager: { createShotFlash() {} } as never,
        getHeroPos: () => ({ x: 3072, y: 3072 }),
        getSelfId: () => 'p1'
    });
    const armL = view.armL as unknown as MockImg;
    const armR = view.armR as unknown as MockImg;
    const head = view.head as unknown as MockImg;
    const body = view.body as unknown as MockImg;

    let maxMuzzleErr = 0;
    let suspensionTicks = 0;
    let coneMax = 0;

    try {
        // 360 ticks of real stepBossAi with a moving, dashing target → buildBossState-like JSON → parsePlayerState.
        for (let tick = 1; tick <= 360; tick++) {
            const t = tick * STEP_SECONDS;
            const bx = x;
            const by = y;
            const dashBurst = tick % 45 >= 30 && tick % 45 <= 36; // periodic lateral dashes by the target
            const tx = bx + 760 + (dashBurst ? 180 : 40 * Math.sin(t * 3));
            const ty = by + 520 * Math.sin(t * 2.1) + (dashBurst ? (tick % 90 < 45 ? 220 : -220) : 0);
            const d = stepBossAi(ai, {
                x: bx,
                y: by,
                rotation,
                nowMs: tick * STEP_MS,
                dtSeconds: STEP_SECONDS,
                worldSize: WORLD_SIZE,
                obstacles,
                targets: [{ id: 'p1', x: tx, y: ty, vx: dashBurst ? 1200 : 0, vy: 350 * Math.cos(t * 2.1) }],
                rng
            });
            x += d.vx * STEP_SECONDS;
            y += d.vy * STEP_SECONDS;
            rotation = d.rotation;

            const rawState = {
                id: BOSS_ID,
                x: Math.round(x * 10) / 10,
                y: Math.round(y * 10) / 10,
                vx: Math.round(d.vx),
                vy: Math.round(d.vy),
                rotation: round3(d.rotation),
                hp: 100,
                isDead: false,
                teleportSeq: 1,
                bossAimAngle: round3(d.headAngle),
                bossArmAngles: [round3(d.armAngles[0]), round3(d.armAngles[1])]
            };
            const r = parsePlayerState(JSON.parse(JSON.stringify(rawState)));
            assert.ok(r && r.bossArmAngles && r.bossAimAngle !== undefined);

            view.update(r, 50_000 + tick * STEP_MS, STEP_SECONDS);

            // The head renders exactly at server bossAimAngle from the parsed snapshot.
            assert.ok(Math.abs(head.rotation - r.bossAimAngle) < 1e-12);
            assert.ok(Math.abs(body.rotation - r.rotation) < 1e-12, 'body.rotation совпадает с r.rotation');

            const bodyShift = Math.hypot(body.x - r.x, body.y - r.y);
            if (bodyShift > 0.2) suspensionTicks += 1;

            for (const [arm, layer, sign, armAngle] of [
                [armL, RB_ARM_L_LAYER, -1, r.bossArmAngles[0]],
                [armR, RB_ARM_R_LAYER, 1, r.bossArmAngles[1]]
            ] as const) {
                coneMax = Math.max(coneMax, Math.abs(angleDiff(r.rotation, armAngle)));
                assert.ok(Math.abs(armAngle - arm.rotation) < 1e-12, 'Image руки повёрнута на серверный bossArmAngle');
                const got = renderedArmMuzzle(arm, layer, sign);
                const expected = bossArmMuzzlePosition(r.x, r.y, r.rotation, armAngle, sign);
                const err = Math.hypot(got.x - expected.x, got.y - expected.y);
                maxMuzzleErr = Math.max(maxMuzzleErr, err);
                assert.ok(
                    err < 0.1,
                    `пиксель дула sign=${sign} на тике ${tick} отличается на ${err.toFixed(5)} px (<0.1 px)`
                );
                const sh = bossShoulderPosition(r.x, r.y, r.rotation, sign);
                assert.ok(
                    Math.hypot(arm.x - sh.x, arm.y - sh.y) < 1e-9,
                    'плечо руки считается от r.x/r.y и r.rotation'
                );
            }
        }
    } finally {
        view.destroy();
    }

    assert.ok(suspensionTicks > 10, `подвеска действительно была активна на части кадров (${suspensionTicks} тиков)`);
    assert.ok(coneMax <= BOSS_ARM_YAW_MAX_RAD + 1e-9, `конус стволов соблюдён (max=${coneMax})`);
    assert.ok(
        maxMuzzleErr > 0.05 && maxMuzzleErr < 0.1,
        `ожидаемая погрешность округления WebP ~0.0701 px (факт ${maxMuzzleErr})`
    );
});
