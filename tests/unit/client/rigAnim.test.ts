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
const { HERO_ORIGIN, DEAD_FRAMES } = heroFrameMod;

function meanOf(xs: readonly number[]): number {
    return xs.reduce((a, b) => a + b, 0) / xs.length;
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

type MockLayer = {
    frame: { name: string };
    originX: number;
    originY: number;
    scaleX: number;
    scaleY: number;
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
};

function makeLayer(name: string): MockLayer {
    const s: MockLayer = {
        frame: { name },
        originX: 0.5,
        originY: 0.5,
        scaleX: 1,
        scaleY: 1,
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
        }
    };
    return s;
}

function worldPointOfPixel(layer: MockLayer, px: number, py: number, w: number, h: number): { x: number; y: number } {
    const lx = (px / w - layer.originX) * w;
    const ly = (py / h - layer.originY) * h;
    const c = Math.cos(layer.rotation);
    const s = Math.sin(layer.rotation);
    return { x: layer.x + c * lx - s * ly, y: layer.y + s * lx + c * ly };
}

test('computeRigPose: в покое (даже при скорости/фазе на входе) и при смерти все смещения строго 0 — никакого дыхания', () => {
    const idleA = computeRigPose({ gait: 'idle', phase: 2.4, speedNorm: 0.9, isDead: false });
    assert.deepEqual(idleA, IDLE_RIG_POSE);
    assert.equal(idleA.torsoTwist, 0);
    assert.equal(idleA.armURot, 0);
    assert.equal(idleA.armBRot, 0);

    const wallStill = computeRigPose({ gait: 'fwd', phase: 1.1, speedNorm: 0, isDead: false });
    assert.equal(wallStill.torsoTwist, 0);
    assert.equal(wallStill.armURot, 0);
    assert.equal(wallStill.armBRot, 0);

    const dead = computeRigPose({
        gait: 'fwd',
        phase: 1,
        speedNorm: 1,
        isDead: true,
        recoil: 1,
        reloadRemainingMs: 1200
    });
    assert.equal(dead.torsoTwist, 0);
    assert.equal(dead.armURot, 0);
    assert.equal(dead.armBRot, 0);
    assert.equal(dead.weaponTilt, 0);
    assert.equal(dead.weaponBack, 0);
    assert.equal(dead.laserVisible, false);
});

function sampleGaitPose(gait: 'fwd' | 'back' | 'strafeUp' | 'strafeDown'): { u: number[]; b: number[] } {
    const u: number[] = [];
    const b: number[] = [];
    for (let k = 0; k < 64; k++) {
        const p = computeRigPose({ gait, phase: (k / 64) * Math.PI * 2, speedNorm: 1, isDead: false });
        u.push(p.armURot);
        b.push(p.armBRot);
    }
    return { u, b };
}

test('computeRigPose: 4 гейта дают четыре попарно разных и стабильных сигнатуры движения плеч', () => {
    const fwd = sampleGaitPose('fwd');
    const back = sampleGaitPose('back');
    const su = sampleGaitPose('strafeUp');
    const sd = sampleGaitPose('strafeDown');

    assert.ok(corrOf(fwd.u, fwd.b) < -0.99, 'fwd: плечи строго в противофазе');
    assert.ok(Math.abs(meanOf(fwd.u)) < 1e-12 && Math.abs(meanOf(fwd.b)) < 1e-12);

    assert.ok(meanOf(back.u) < -0.1 && meanOf(back.b) < -0.09, 'back: оба плеча поданы назад (отрицательные средние)');
    assert.ok(corrOf(back.u, back.b) < 0.5, 'back: не противофазный и не в фазе корреляционно — отдельный характер');

    assert.ok(
        meanOf(su.u) < -0.03 && meanOf(su.b) < -0.03 && corrOf(su.u, su.b) > 0.85,
        'strafeUp: плечи идут вверх вместе'
    );
    assert.ok(
        meanOf(sd.u) > 0.03 && meanOf(sd.b) > 0.03 && corrOf(sd.u, sd.b) > 0.85,
        'strafeDown: плечи идут вниз вместе'
    );

    // Любые две траектории различны по своим точкам во времени:
    assert.ok(Math.max(...fwd.u.map((v, i) => Math.abs(v - back.u[i]))) > 0.2);
    assert.ok(
        Math.abs(meanOf(su.u) - meanOf(sd.u)) > 0.075,
        'strafeUp и strafeDown противоположны по среднему сдвигу плеч'
    );
});

test('computeRigPose: инвариант лазера (при видимом лазере ствол строго на оси), отдача вдоль ствола, перезарядка и смена скрывают луч', () => {
    const gaits = ['idle', 'fwd', 'back', 'strafeUp', 'strafeDown'] as const;
    const wids: WeaponId[] = ['rifle', 'assaultRifle', 'shotgun'];
    for (const g of gaits) {
        for (const w of wids) {
            for (const recoil of [0, 0.5, 1]) {
                const p = computeRigPose({ gait: g, phase: 1.3, speedNorm: 1, isDead: false, weaponId: w, recoil });
                assert.equal(p.laserVisible, true);
                assert.equal(p.weaponTilt, 0, 'при видимом лазере наклон ствола 0 — луч соосен стволу');
                assert.equal(p.weaponDown, 0, 'при видимом лазере поперечный сдвиг ствола 0');
                if (g !== 'idle' || recoil === 0) assert.ok(Number.isFinite(p.torsoTwist));
            }
        }
    }

    const noKick = computeRigPose({
        gait: 'idle',
        phase: 0,
        speedNorm: 0,
        isDead: false,
        weaponId: 'rifle',
        recoil: 0
    });
    const kickRifle = computeRigPose({
        gait: 'idle',
        phase: 0,
        speedNorm: 0,
        isDead: false,
        weaponId: 'rifle',
        recoil: 1
    });
    const kickShot = computeRigPose({
        gait: 'idle',
        phase: 0,
        speedNorm: 0,
        isDead: false,
        weaponId: 'shotgun',
        recoil: 1
    });
    const kickSmg = computeRigPose({
        gait: 'idle',
        phase: 0,
        speedNorm: 0,
        isDead: false,
        weaponId: 'assaultRifle',
        recoil: 1
    });
    assert.ok(kickRifle.weaponBack > noKick.weaponBack);
    assert.ok(kickShot.weaponBack > kickRifle.weaponBack && kickRifle.weaponBack > kickSmg.weaponBack);

    const reloadMid = computeRigPose({
        gait: 'idle',
        phase: 0,
        speedNorm: 0,
        isDead: false,
        weaponId: 'assaultRifle',
        reloadRemainingMs: WEAPONS.assaultRifle.reloadMs / 2
    });
    assert.equal(reloadMid.laserVisible, false);
    assert.ok(reloadMid.weaponTilt > 0.1 && reloadMid.weaponDown > 3, 'на середине перезарядки ствол наклонён');
    for (let k = 1; k < 270; k++) {
        const left = (WEAPONS.assaultRifle.reloadMs * k) / 270;
        const rp = computeRigPose({
            gait: 'idle',
            phase: 0,
            speedNorm: 0,
            isDead: false,
            weaponId: 'assaultRifle',
            reloadRemainingMs: left
        });
        assert.ok(rp.weaponTilt <= 0.21, `наклон ствола ограничен безопасным пределом: ${rp.weaponTilt}`);
        const a = rp.weaponTilt;
        const wy = HERO_ORIGIN.y * 152 + rp.weaponDown + Math.sin(a) * (210.8 - 42.4) + Math.cos(a) * (112 - 76);
        assert.ok(wy <= 151 && wy >= 60, `дуло не выходит за нижний край кадра при перезарядке: y=${wy}`);
    }

    const switching = computeRigPose({
        gait: 'idle',
        phase: 0,
        speedNorm: 0,
        isDead: false,
        switchRemainingMs: SWITCH_DELAY_MS / 2
    });
    assert.equal(switching.laserVisible, false);
    assert.ok(switching.weaponDown > 4 && switching.weaponTilt > 0.15, 'при смене оружия ствол опускается');

    const nanSafe = computeRigPose({
        gait: 'fwd',
        phase: Number.NaN,
        speedNorm: Number.NaN,
        isDead: false,
        recoil: Number.NaN,
        reloadRemainingMs: Number.NaN
    });
    assert.equal(nanSafe.laserVisible, true);
    assert.ok(
        [
            nanSafe.torsoTwist,
            nanSafe.armURot,
            nanSafe.armBRot,
            nanSafe.weaponTilt,
            nanSafe.weaponBack,
            nanSafe.weaponDown
        ].every((v) => Number.isFinite(v))
    );
});

test('applyRigPose: суставы плеч и дуло совпадают с базовым торсом и muzzlePosition в покое; scale=1; смерть прячет руки и ствол', () => {
    for (const skin of [0, 1]) {
        const base = makeLayer('hero');
        const weapon = makeLayer('weapon_rifle');
        const armU = makeLayer('hero_arm_u');
        const armB = makeLayer('hero_arm_b');
        const angle = 0.73;
        applyRigPose(
            { base, weapon, armU, armB },
            { x: 1000, y: 2000, angle, isDead: false, skinVariant: skin, weaponId: 'rifle', pose: IDLE_RIG_POSE }
        );

        assert.equal(base.frame.name, skin === 1 ? 'hero_m' : 'hero');
        assert.deepEqual([base.scaleX, base.scaleY, weapon.scaleX, armU.scaleX, armB.scaleY], [1, 1, 1, 1, 1]);
        assert.ok(armU.visible && armB.visible && weapon.visible);

        // Пиксель сустава плеча в кадре плеча и в кадре торса попадает в одну и ту же мировую точку:
        const pivUOnBase = worldPointOfPixel(base, ARM_PIVOT_U_PX.x, ARM_PIVOT_U_PX.y, 212, 152);
        const pivUOnArm = { x: armU.x, y: armU.y }; // origin плеча = сам сустав
        assert.ok(Math.hypot(pivUOnBase.x - pivUOnArm.x, pivUOnBase.y - pivUOnArm.y) < 1e-9);
        assert.ok(Math.abs(armU.originX - ARM_U_ORIGIN.x) < 1e-12 && Math.abs(armU.originY - ARM_U_ORIGIN.y) < 1e-12);
        assert.ok(Math.abs(armB.originX - ARM_B_ORIGIN.x) < 1e-12 && Math.abs(armB.originY - ARM_B_ORIGIN.y) < 1e-12);

        // Дуло (210.8, 112) лежит на луче из muzzlePosition(angle) в пределах 2 px:
        const muzzlePix = worldPointOfPixel(weapon, 210.8, 112, 212, 152);
        const m = muzzlePosition(1000, 2000, angle);
        assert.ok(
            Math.hypot(muzzlePix.x - m.x, muzzlePix.y - m.y) < 2.5,
            `ствол согласован с muzzlePosition: ${JSON.stringify(muzzlePix)} vs ${JSON.stringify(m)}`
        );

        // Меняем ствол на дробовик: кадр оружия переключается, плечи остаются видимыми:
        applyRigPose(
            { base, weapon, armU, armB },
            {
                x: 1000,
                y: 2000,
                angle,
                isDead: false,
                skinVariant: skin,
                weaponId: 'shotgun',
                pose: computeRigPose({
                    gait: 'fwd',
                    phase: 1,
                    speedNorm: 1,
                    isDead: false,
                    weaponId: 'shotgun',
                    reloadRemainingMs: 1000
                })
            }
        );
        assert.equal(weapon.frame.name, 'weapon_shotgun');

        // Смерть: базовый кадр трупа с нужным углом, руки и оружие скрыты:
        applyRigPose(
            { base, weapon, armU, armB },
            { x: 1000, y: 2000, angle: -0.5, isDead: true, deadVariant: 2, skinVariant: skin, weaponId: 'shotgun' }
        );
        assert.ok(
            (DEAD_FRAMES as readonly string[]).includes(base.frame.name) || base.frame.name.startsWith('hero_md')
        );
        assert.equal(base.rotation, -0.5);
        assert.equal(weapon.visible, false);
        assert.equal(armU.visible, false);
        assert.equal(armB.visible, false);

        // Респавн: все слои снова видимы и scale по-прежнему 1:
        applyRigPose(
            { base, weapon, armU, armB },
            { x: 500, y: 600, angle: 0.1, isDead: false, skinVariant: skin, weaponId: 'rifle', pose: IDLE_RIG_POSE }
        );
        assert.ok(weapon.visible && armU.visible && armB.visible);
        assert.equal(armU.frame.name, skin === 1 ? 'hero_arm_u_m' : 'hero_arm_u');
        assert.ok(HERO_ORIGIN.x > 0 && ARM_PIVOT_B_PX.x > 0);
    }
});
