import assert from 'node:assert/strict';
import test from 'node:test';

import { SWITCH_DELAY_MS } from '../../../shared/constants.ts';
import { muzzlePosition } from '../../../shared/geometry.ts';
import { WEAPONS } from '../../../shared/weapons.ts';
import type { WeaponId } from '../../../shared/weapons.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

const rigMod = await loadSrcModule<typeof import('../../../src/player/rigAnim.ts')>('src/player/rigAnim.ts');
const { computeRigPose, applyRigPose, IDLE_RIG_POSE, ARM_PIVOT_U_PX, ARM_PIVOT_B_PX, ARM_U_ORIGIN, ARM_B_ORIGIN } =
    rigMod;
const heroFrameMod = await loadSrcModule<typeof import('../../../src/player/heroFrame.ts')>('src/player/heroFrame.ts');
const { HERO_ORIGIN, HERO_ANCHOR_PX, DEAD_FRAMES } = heroFrameMod;
const legMod = await loadSrcModule<typeof import('../../../src/player/heroLegs.ts')>('src/player/heroLegs.ts');
const { LEG_SPLAY } = legMod;

function meanOf(xs: readonly number[]): number {
    return xs.reduce((a, b) => a + b, 0) / xs.length;
}

function stdOf(xs: readonly number[]): number {
    const m = meanOf(xs);
    return Math.sqrt(xs.reduce((a, v) => a + (v - m) * (v - m), 0) / xs.length);
}

function corrOf(a: readonly number[], b: readonly number[]): number {
    const ma = meanOf(a);
    const mb = meanOf(b);
    let num = 0;
    let da = 0;
    let db = 0;
    for (let i = 0; i < a.length; i++) {
        const xa = a[i] - ma;
        const xb = b[i] - mb;
        num += xa * xb;
        da += xa * xa;
        db += xb * xb;
    }
    return num / Math.sqrt(da * db);
}

function angleDiffAbs(a: number, b: number): number {
    return Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
}

type MockLayer = {
    frame: { name: string };
    originX: number;
    originY: number;
    scaleX: number;
    scaleY: number;
    scaleCalls: number;
    visible: boolean;
    x: number;
    y: number;
    rotation: number;
    frameCalls: string[];
    setFrame(key: string): MockLayer;
    setOrigin(x: number, y: number): MockLayer;
    setPosition(x: number, y: number): MockLayer;
    setRotation(r: number): MockLayer;
    setVisible(v: boolean): MockLayer;
    setScale(x: number, y: number): MockLayer;
};

function makeLayer(name: string): MockLayer {
    const s: MockLayer = {
        frame: { name },
        originX: 0.5,
        originY: 0.5,
        scaleX: 1,
        scaleY: 1,
        scaleCalls: 0,
        visible: true,
        x: 0,
        y: 0,
        rotation: 0,
        frameCalls: [],
        setFrame(key) {
            s.frameCalls.push(key);
            s.frame = { name: key };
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
        },
        setScale(x, y) {
            s.scaleCalls += 1;
            s.scaleX = x;
            s.scaleY = y;
            return s;
        }
    };
    return s;
}

function makeRig() {
    return {
        base: makeLayer('hero'),
        weapon: makeLayer('weapon_rifle'),
        armU: makeLayer('hero_arm_u'),
        armB: makeLayer('hero_arm_b'),
        gloves: makeLayer('hero_gloves'),
        legL: makeLayer('hero-leg'),
        legR: makeLayer('hero-leg')
    };
}

type Rig = ReturnType<typeof makeRig>;

function worldPointOfPixel(layer: MockLayer, px: number, py: number, w: number, h: number): { x: number; y: number } {
    const lx = (px / w - layer.originX) * w;
    const ly = (py / h - layer.originY) * h;
    const c = Math.cos(layer.rotation);
    const s = Math.sin(layer.rotation);
    return { x: layer.x + c * lx - s * ly, y: layer.y + s * lx + c * ly };
}

function allLayers(r: Rig): MockLayer[] {
    return [r.base, r.weapon, r.armU, r.armB, r.gloves, r.legL, r.legR];
}

test('computeRigPose: в покое, упоре в стену (speedNorm=0) и смерти все смещения строго +0 — никакого дыхания', () => {
    const idleA = computeRigPose({ gait: 'idle', phase: 2.4, speedNorm: 0.9, isDead: false });
    assert.deepEqual(idleA, IDLE_RIG_POSE);
    const wallStill = computeRigPose({ gait: 'fwd', phase: 1.1, speedNorm: 0, isDead: false });
    for (const v of Object.values(wallStill)) {
        if (typeof v === 'number') {
            assert.equal(v, 0);
            assert.ok(Object.is(v, 0) || Object.is(v, -0) === false, 'нулевые смещения строго +0 без -0');
        }
    }

    const dead = computeRigPose({
        gait: 'fwd',
        phase: 1,
        speedNorm: 1,
        isDead: true,
        recoil: 1,
        reloadRemainingMs: 1200
    });
    for (const [k, v] of Object.entries(dead)) {
        if (k !== 'laserVisible') assert.equal(v, 0, `${k} у мёртвого = 0`);
    }
    assert.equal(dead.laserVisible, false);
});

function sampleShoulders(gait: 'fwd' | 'back' | 'strafeUp' | 'strafeDown'): { u: number[]; b: number[] } {
    const u: number[] = [];
    const b: number[] = [];
    for (let k = 0; k < 64; k++) {
        const p = computeRigPose({ gait, phase: (k / 64) * Math.PI * 2, speedNorm: 1, isDead: false });
        u.push(p.armURot);
        b.push(p.armBRot);
    }
    return { u, b };
}

function sampleLegs(gait: 'fwd' | 'back' | 'strafeUp' | 'strafeDown'): {
    lf: number[];
    rf: number[];
    ll: number[];
    rl: number[];
} {
    const lf: number[] = [];
    const rf: number[] = [];
    const ll: number[] = [];
    const rl: number[] = [];
    for (let k = 0; k < 64; k++) {
        const p = computeRigPose({ gait, phase: (k / 64) * Math.PI * 2, speedNorm: 1, isDead: false });
        lf.push(p.legLFwd);
        rf.push(p.legRFwd);
        ll.push(p.legLLat);
        rl.push(p.legRLat);
    }
    return { lf, rf, ll, rl };
}

test('computeRigPose: перчатки не входят в параметры ходовой качки; 4 гейта плеч различны и мягки', () => {
    const fwd = sampleShoulders('fwd');
    const back = sampleShoulders('back');
    const su = sampleShoulders('strafeUp');
    const sd = sampleShoulders('strafeDown');

    assert.ok(corrOf(fwd.u, fwd.b) < -0.99, 'fwd: плечи в противофазе');
    assert.ok(Math.abs(meanOf(fwd.u)) < 1e-12 && Math.abs(meanOf(fwd.b)) < 1e-12);
    assert.ok(meanOf(back.u) < -0.018 && meanOf(back.b) < -0.012, 'back: плечи поданы назад');
    assert.ok(corrOf(back.u, back.b) < 0.5);
    assert.ok(
        meanOf(su.u) < -0.02 && meanOf(sd.u) > 0.02 && corrOf(sd.u, sd.b) > 0.85,
        'strafeUp/strafeDown противоположны по знаку'
    );
    assert.ok(Math.max(...fwd.u.map((v) => Math.abs(v))) <= 0.1, 'плечи двигаются умеренно (<= ~5.7°)');
});

test('computeRigPose: ноги различают fwd / back / strafeUp / strafeDown и не шагают в покое', () => {
    const fwd = sampleLegs('fwd');
    const back = sampleLegs('back');
    const su = sampleLegs('strafeUp');
    const sd = sampleLegs('strafeDown');

    assert.ok(
        corrOf(fwd.lf, fwd.rf) < -0.99 && Math.abs(meanOf(fwd.lf)) < 1e-9,
        'fwd: шаг вперёд чередует стопы в противофазе'
    );
    assert.ok(Math.max(...fwd.lf) > 12, 'fwd: заметный шаг стоп вперёд');

    assert.ok(meanOf(back.lf) < -8 && meanOf(back.rf) < -8, 'back: обе ноги поданы назад (отрицательное среднее)');
    assert.ok(
        Math.abs(meanOf(back.lf) - meanOf(fwd.lf)) > 8,
        'ход назад отличается от хода вперёд по среднему смещению ног'
    );

    assert.ok(corrOf(back.lf, back.rf) < -0.99, 'back: стопы чередуются');
    assert.ok(meanOf(su.ll) < -6 && meanOf(su.rl) < -6 && corrOf(su.ll, su.rl) < -0.99, 'strafeUp: боковой шаг вверх');
    assert.ok(meanOf(sd.ll) > 6 && meanOf(sd.rl) > 6 && corrOf(sd.ll, sd.rl) < -0.99, 'strafeDown: боковой шаг вниз');
    assert.ok(
        stdOf(su.ll) > stdOf(su.lf) && stdOf(sd.rl) > stdOf(sd.rf),
        'при шаге вбок боковая качка ног сильнее продольной'
    );

    const idleLegs = computeRigPose({ gait: 'idle', phase: 3, speedNorm: 1, isDead: false });
    assert.deepEqual(
        [idleLegs.legLFwd, idleLegs.legLLat, idleLegs.legRFwd, idleLegs.legRLat],
        [0, 0, 0, 0],
        'на покое ноги стоят'
    );
});

test('computeRigPose: инвариант лазера, отдача вдоль ствола, перезарядка/смена скрывают луч и держат дуло в кадре 212x152', () => {
    const gaits = ['idle', 'fwd', 'back', 'strafeUp', 'strafeDown'] as const;
    const wids: WeaponId[] = ['rifle', 'assaultRifle', 'shotgun'];
    for (const g of gaits) {
        for (const w of wids) {
            for (const recoil of [0, 0.5, 1]) {
                const p = computeRigPose({ gait: g, phase: 1.3, speedNorm: 1, isDead: false, weaponId: w, recoil });
                assert.equal(p.laserVisible, true);
                assert.equal(p.weaponTilt, 0);
                assert.equal(p.weaponDown, 0);
            }
        }
    }

    const kick = (w: WeaponId) =>
        computeRigPose({ gait: 'idle', phase: 0, speedNorm: 0, isDead: false, weaponId: w, recoil: 1 }).weaponBack;
    assert.ok(kick('shotgun') > kick('rifle') && kick('rifle') > kick('assaultRifle') && kick('rifle') > 0);

    // Muzzle in the weapon texture (211, 112) relative to origin HERO_ANCHOR_PX (95, 76):
    const dxM = 211 - HERO_ANCHOR_PX.x;
    const dyM = 112 - HERO_ANCHOR_PX.y;
    const checkMuzzleInFrame = (p: ReturnType<typeof computeRigPose>): void => {
        const a = p.weaponTilt;
        const lx = -p.weaponBack + Math.cos(a) * dxM - Math.sin(a) * dyM;
        const ly = p.weaponDown + Math.sin(a) * dxM + Math.cos(a) * dyM;
        const fx = HERO_ANCHOR_PX.x + lx;
        const fy = HERO_ANCHOR_PX.y + ly;
        assert.ok(fy >= 60 && fy <= 151, `дуло внутри высоты кадра: y=${fy}`);
        assert.ok(fx >= 60 && fx <= 211.5, `дуло внутри ширины кадра: x=${fx}`);
    };

    for (let k = 1; k < 270; k++) {
        const rp = computeRigPose({
            gait: 'idle',
            phase: 0,
            speedNorm: 0,
            isDead: false,
            weaponId: 'assaultRifle',
            reloadRemainingMs: (WEAPONS.assaultRifle.reloadMs * k) / 270
        });
        assert.equal(rp.laserVisible, false);
        assert.ok(rp.weaponTilt <= 0.21);
        checkMuzzleInFrame(rp);
    }
    for (let k = 1; k < 100; k++) {
        const sp = computeRigPose({
            gait: 'fwd',
            phase: 0.7,
            speedNorm: 1,
            isDead: false,
            switchRemainingMs: (SWITCH_DELAY_MS * k) / 100
        });
        assert.equal(sp.laserVisible, false);
        checkMuzzleInFrame(sp);
    }

    const nanSafe = computeRigPose({
        gait: 'fwd',
        phase: Number.NaN,
        speedNorm: Number.NaN,
        isDead: false,
        recoil: Number.NaN,
        reloadRemainingMs: Number.NaN
    });
    assert.equal(nanSafe.laserVisible, true);
    for (const [k, v] of Object.entries(nanSafe)) {
        if (k !== 'laserVisible') assert.ok(Number.isFinite(v as number), `${k} конечно при NaN входе`);
    }
});

test('applyRigPose: вращение от центра головы, дуло = muzzlePosition, перчатки = оружие, ноги с корпусом, scale=1', () => {
    for (const skin of [0, 1]) {
        const rig = makeRig();
        for (const angle of [0, 0.73, -2.4, 2.95]) {
            applyRigPose(rig, {
                x: 1000,
                y: 2000,
                angle,
                isDead: false,
                skinVariant: skin,
                weaponId: 'rifle',
                pose: IDLE_RIG_POSE
            });

            assert.equal(rig.base.frame.name, skin === 1 ? 'hero_m' : 'hero');
            assert.equal(rig.gloves.frame.name, skin === 1 ? 'hero_gloves_m' : 'hero_gloves');
            assert.deepEqual([rig.base.x, rig.base.y], [1000, 2000]);
            assert.equal(rig.base.rotation, angle, 'в покое торс смотрит ровно в угол прицела');
            assert.deepEqual([rig.base.originX, rig.base.originY], [HERO_ORIGIN.x, HERO_ORIGIN.y]);

            // The head center (HERO_ANCHOR_PX pixel) is exactly at the server point (x, y) on screen and does not shift with angle:
            const headWorld = worldPointOfPixel(rig.base, HERO_ANCHOR_PX.x, HERO_ANCHOR_PX.y, 212, 152);
            assert.ok(
                Math.hypot(headWorld.x - 1000, headWorld.y - 2000) < 1e-9,
                'центр головы совпадает с позицией без орбиты'
            );

            // The muzzle (211, 112) exactly matches muzzlePosition (laser and bullets emerge from it):
            const muzzlePix = worldPointOfPixel(rig.weapon, 211, 112, 212, 152);
            const m = muzzlePosition(1000, 2000, angle);
            assert.ok(Math.hypot(muzzlePix.x - m.x, muzzlePix.y - m.y) < 1e-9, 'дуло совпадает с muzzlePosition');
        }

        // Throughout walking, recoil, reload, and switching, gloves share the weapon transform and legs remain aligned with the torso over 360°:
        for (const gait of ['idle', 'fwd', 'back', 'strafeUp', 'strafeDown'] as const) {
            for (let k = 0; k < 16; k++) {
                const pose = computeRigPose({
                    gait,
                    phase: (k / 16) * Math.PI * 2,
                    speedNorm: 1,
                    isDead: false,
                    weaponId: 'shotgun',
                    recoil: k % 3 === 0 ? 1 : 0,
                    switchRemainingMs: k % 3 === 1 ? SWITCH_DELAY_MS / 2 : 0,
                    reloadRemainingMs: k % 3 === 2 ? WEAPONS.shotgun.reloadMs / 2 : 0
                });
                applyRigPose(rig, {
                    x: 500,
                    y: 700,
                    angle: 0.4,
                    isDead: false,
                    skinVariant: skin,
                    weaponId: 'shotgun',
                    pose
                });
                assert.equal(rig.gloves.x, rig.weapon.x);
                assert.equal(rig.gloves.y, rig.weapon.y);
                assert.equal(rig.gloves.rotation, rig.weapon.rotation);
                const stance = 0.4 + pose.torsoTwist;
                assert.ok(Math.abs(angleDiffAbs(rig.legL.rotation, stance) - LEG_SPLAY) < 1e-12);
                assert.ok(Math.abs(angleDiffAbs(rig.legR.rotation, stance) - LEG_SPLAY) < 1e-12);
                assert.equal(rig.weapon.frame.name, 'weapon_shotgun');
                for (const l of allLayers(rig)) {
                    assert.equal(l.scaleCalls, 0, 'setScale не вызывается ни у одного слоя');
                    assert.deepEqual([l.scaleX, l.scaleY], [1, 1]);
                    assert.equal(l.visible, true);
                }
                for (const [arm, cuff, x, y] of [
                    [rig.armU, ARM_PIVOT_U_PX, 122, 47],
                    [rig.armB, ARM_PIVOT_B_PX, 59, 102]
                ] as const) {
                    const wrist = worldPointOfPixel(rig.gloves, cuff.x, cuff.y, 212, 152);
                    assert.ok(Math.hypot(wrist.x - arm.x, wrist.y - arm.y) < 1e-9, 'манжета остаётся на перчатке');
                    const shoulder = worldPointOfPixel(rig.base, x, y, 212, 152);
                    const sleeve = worldPointOfPixel(arm, x, y, 212, 152);
                    assert.ok(Math.hypot(shoulder.x - sleeve.x, shoulder.y - sleeve.y) < 8, 'рукав прилегает к плечу');
                }
                assert.ok(
                    Math.abs(rig.armU.originX - ARM_U_ORIGIN.x) < 1e-12 &&
                        Math.abs(rig.armB.originX - ARM_B_ORIGIN.x) < 1e-12
                );
            }
        }

        // Reload: gloves stay on the weapon (same origin/position/angle), and laserVisible=false hides the beam:
        const reloadPose = computeRigPose({
            gait: 'idle',
            phase: 0,
            speedNorm: 0,
            isDead: false,
            weaponId: 'rifle',
            reloadRemainingMs: WEAPONS.rifle.reloadMs / 2
        });
        applyRigPose(rig, {
            x: 100,
            y: 200,
            angle: 1.1,
            isDead: false,
            skinVariant: skin,
            weaponId: 'rifle',
            pose: reloadPose
        });
        assert.equal(reloadPose.laserVisible, false);
        assert.equal(rig.gloves.x, rig.weapon.x);
        assert.equal(rig.gloves.rotation, rig.weapon.rotation);
        const gripOnWeapon = worldPointOfPixel(rig.weapon, 155, 110, 212, 152);
        const gripOnGloves = worldPointOfPixel(rig.gloves, 155, 110, 212, 152);
        assert.ok(Math.hypot(gripOnWeapon.x - gripOnGloves.x, gripOnWeapon.y - gripOnGloves.y) < 1e-9);

        // Death hides all living layers except the corpse frame; respawn restores them:
        applyRigPose(rig, {
            x: 100,
            y: 200,
            angle: -0.5,
            isDead: true,
            deadVariant: 2,
            skinVariant: skin,
            weaponId: 'rifle'
        });
        assert.ok(
            (DEAD_FRAMES as readonly string[]).includes(rig.base.frame.name) ||
                rig.base.frame.name.startsWith('hero_md')
        );
        assert.equal(rig.base.rotation, -0.5);
        for (const l of [rig.weapon, rig.armU, rig.armB, rig.gloves, rig.legL, rig.legR])
            assert.equal(l.visible, false);

        applyRigPose(rig, {
            x: 300,
            y: 400,
            angle: 0.2,
            isDead: false,
            skinVariant: skin,
            weaponId: 'rifle',
            pose: IDLE_RIG_POSE
        });
        for (const l of allLayers(rig)) assert.equal(l.visible, true);
        assert.equal(rig.armU.frame.name, skin === 1 ? 'hero_arm_u_m' : 'hero_arm_u');
    }
});
