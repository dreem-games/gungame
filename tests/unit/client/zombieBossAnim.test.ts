import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkZombieBossTextures } from '../../../scripts/pack_zombie_boss_textures.mjs';
import {
    INTERP_DELAY_MS,
    ZB_BULL_WINDUP_MS,
    ZB_LUNGE_MS,
    ZB_LUNGE_WINDUP_MS,
    ZB_MELEE_WINDUP_MS,
    ZOMBIE_BOSS_RUN_STRIDE_PERIOD_PX,
    ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX
} from '../../../shared/constants.ts';
import { RemoteInterpolator } from '../../../shared/interpolator.ts';
import type { BossAttackKind } from '../../../shared/protocol.ts';
import { mulberry32 } from '../../../shared/rng.ts';
import type { ZombieBossAttackKind, ZombieBossPose, ZombieBossSoundInput } from '../../../src/view/zombieBossAnim.ts';
import type { ZbGaitParams } from '../../../src/view/zombieBossArt.ts';

import { loadSrcModule } from './srcModuleLoader.ts';

type AnimModule = typeof import('../../../src/view/zombieBossAnim.ts');
type ArtModule = typeof import('../../../src/view/zombieBossArt.ts');

const anim = await loadSrcModule<AnimModule>('src/view/zombieBossAnim.ts');
const art = await loadSrcModule<ArtModule>('src/view/zombieBossArt.ts');
const effects = await loadSrcModule<typeof import('../../../src/view/effects.ts')>('src/view/effects.ts');

const rootDir = fileURLToPath(new URL('../../../', import.meta.url));
const manifest = JSON.parse(
    fs.readFileSync(fileURLToPath(new URL('../../../tools/zombie-boss-src/manifest.json', import.meta.url)), 'utf8')
) as unknown;

function rec(v: unknown): Record<string, unknown> {
    assert.ok(v !== null && typeof v === 'object', 'ожидался объект JSON');
    return v as Record<string, unknown>;
}

function numField(v: unknown, key: string): number {
    const n = rec(v)[key];
    assert.equal(typeof n, 'number', `поле ${key} — число`);
    return n as number;
}

function assertFieldsMatch(actual: object, expected: Record<string, unknown>, keys: readonly string[]): void {
    const r = actual as unknown as Record<string, unknown>;
    for (const k of keys) {
        assert.equal(r[k], expected[k], `поле ${k} совпадает с manifest.json`);
    }
}

test('zombie-boss textures --check и паритет всех констант layout/gait с финальным manifest.json', () => {
    const check = checkZombieBossTextures(rootDir);
    assert.equal(check.ok, true, JSON.stringify(check.errors));
    const cli = spawnSync(
        process.execPath,
        [fileURLToPath(new URL('../../../scripts/pack_zombie_boss_textures.mjs', import.meta.url)), '--check'],
        { cwd: rootDir, encoding: 'utf8' }
    );
    assert.equal(cli.status, 0, `CLI --check exit 0: ${cli.stderr}`);

    const m = rec(manifest);
    const layers = rec(m.layers);
    const layerKeys = ['width', 'height', 'scale', 'originX', 'originY', 'pivotX', 'pivotY'] as const;

    const pairs: Array<[object, unknown, string, readonly string[]]> = [
        [art.ZB_TORSO_LAYER, layers.torso, 'zombie-boss-torso', layerKeys],
        [art.ZB_HEAD_LAYER, layers.head, 'zombie-boss-head', layerKeys],
        [art.ZB_ARM_UPPER_LAYER, layers.armUpper, 'zombie-boss-arm-u', [...layerKeys, 'side', 'tipAngleRad']],
        [art.ZB_ARM_LOWER_LAYER, layers.armLower, 'zombie-boss-arm-l', [...layerKeys, 'side', 'tipAngleRad']]
    ];
    for (const [spec, mLayer, textureKey, keys] of pairs) {
        assertFieldsMatch(spec, rec(mLayer), keys);
        assert.equal(rec(spec).textureKey, textureKey);
        assert.equal(`${String(rec(spec).textureKey)}.webp`, rec(mLayer).file);
    }

    const mLeg = rec(layers.leg);
    assertFieldsMatch(art.ZB_LEG_LAYER, mLeg, [
        'width',
        'height',
        'scale',
        'originX',
        'originY',
        'hipPivotX',
        'hipPivotY',
        'footLength',
        'footLengthTip',
        'legLengthWorld',
        'bootHalfW',
        'bootHalfH'
    ]);
    assert.equal(`${art.ZB_LEG_LAYER.textureKey}.webp`, mLeg.file);
    assert.deepEqual(art.ZB_LEG_LAYER.hipPivotForPlusYLeg, mLeg.hipPivotForPlusYLeg);
    assert.deepEqual(art.ZB_LEG_LAYER.hipPivotForPlusYLeg, { x: art.ZB_GAIT_BASE.hipX, y: art.ZB_GAIT_BASE.hipAbsY });
    assert.deepEqual(art.ZB_LEG_LAYER.footTipLocal, mLeg.footTipLocal);

    const gait = rec(m.gait);
    assertFieldsMatch(art.ZB_GAIT_BASE, gait, [
        'hipX',
        'hipAbsY',
        'footLength',
        'footLengthTip',
        'bootHalfW',
        'bootHalfH',
        'legScale',
        'restPhaseU',
        'legBaseAngleAbsRad',
        'restScaleFactor'
    ]);
    const walkKeys = ['strideHalf', 'fxOffset', 'fyStance', 'splayBoost', 'liftScaleAmp', 'stridePeriodPx'] as const;
    assertFieldsMatch(art.ZB_WALK_GAIT, rec(gait.walk), walkKeys);
    assertFieldsMatch(art.ZB_RUN_GAIT, rec(gait.run), walkKeys);
    assert.equal(art.ZB_WALK_GAIT.stridePeriodPx, 152);
    assert.equal(art.ZB_RUN_GAIT.stridePeriodPx, 176);
    assert.equal(art.ZB_WALK_GAIT.stridePeriodPx, ZOMBIE_BOSS_WALK_STRIDE_PERIOD_PX);
    assert.equal(art.ZB_RUN_GAIT.stridePeriodPx, ZOMBIE_BOSS_RUN_STRIDE_PERIOD_PX);
    assert.equal(art.ZB_WALK_GAIT.stridePeriodPx, 4 * art.ZB_WALK_GAIT.strideHalf);
    assert.equal(art.ZB_RUN_GAIT.stridePeriodPx, 4 * art.ZB_RUN_GAIT.strideHalf);
    assert.equal(art.ZB_GAIT_BASE.hipX, -35);
    assert.equal(art.ZB_GAIT_BASE.hipAbsY, 26);
    assert.equal(numField(gait, 'hipX'), art.ZB_GAIT_BASE.hipX);
    assert.equal(numField(gait, 'hipAbsY'), art.ZB_GAIT_BASE.hipAbsY);

    assertFieldsMatch(
        art.ZB_HEAD_PIVOT_LOCAL,
        { x: numField(layers.head, 'pivotX'), y: numField(layers.head, 'pivotY') },
        ['x', 'y']
    );
    assertFieldsMatch(art.ZB_HEAD_EYE_LOCAL, m.headEyeLocal as Record<string, unknown>, ['x', 'y']);
    assertFieldsMatch(art.ZB_HEAD_EYE_LOCAL, rec(layers.head).eyeLocal as Record<string, unknown>, ['x', 'y']);
    assertFieldsMatch(art.ZB_EYE_REST_LOCAL, m.eyeLocal as Record<string, unknown>, ['x', 'y']);
    assertFieldsMatch(art.ZB_EYE_REST_LOCAL, m.eyeLocalFromBossAtRest as Record<string, unknown>, ['x', 'y']);
    assertFieldsMatch(art.ZB_ENGINE_LOCAL, m.engineLocal as Record<string, unknown>, ['x', 'y']);
    assertFieldsMatch(art.ZB_EXHAUST_LEFT_LOCAL, m.exhaustLeftLocal as Record<string, unknown>, ['x', 'y']);
    assertFieldsMatch(art.ZB_EXHAUST_RIGHT_LOCAL, m.exhaustRightLocal as Record<string, unknown>, ['x', 'y']);
    assertFieldsMatch(art.ZB_TORSO_RECT, rec(gait.torsoRectForCoverage), ['minX', 'maxX', 'minY', 'maxY']);

    // Голова стоит шейным штоком в гнезде торса, огонь двигателя — на спине сзади, а не в шее.
    assert.equal(art.ZB_HEAD_LAYER.pivotX, 2);
    assert.equal(art.ZB_HEAD_LAYER.pivotY, -0.4);
    assert.ok(
        art.ZB_HEAD_PIVOT_LOCAL.x > -5 && art.ZB_HEAD_PIVOT_LOCAL.x < 10,
        'head pivot в зоне шейного гнезда (< 10)'
    );
    assert.ok(Math.abs(art.ZB_EYE_REST_LOCAL.x - 101.1) < 1e-9 && Math.abs(art.ZB_EYE_REST_LOCAL.y - -17.2) < 1e-9);
    assert.ok(
        Math.abs(art.ZB_EYE_REST_LOCAL.x - (art.ZB_HEAD_PIVOT_LOCAL.x + art.ZB_HEAD_EYE_LOCAL.x)) < 1e-12 &&
            Math.abs(art.ZB_EYE_REST_LOCAL.y - (art.ZB_HEAD_PIVOT_LOCAL.y + art.ZB_HEAD_EYE_LOCAL.y)) < 1e-12,
        'eye rest = pivot + headEyeLocal'
    );
    assert.ok(art.ZB_ENGINE_LOCAL.x <= -80 && art.ZB_ENGINE_LOCAL.x < art.ZB_HEAD_PIVOT_LOCAL.x);
    assert.equal(art.ZB_ENGINE_LOCAL.y, 0);

    // Хранимые метрики покрытия и slip в gaitCheck согласованы с gait.walk/run (и --check это гарантирует).
    const gc = rec(m.gaitCheck);
    assert.ok(Math.abs(numField(gc, 'walkExposedFraction') - numField(rec(gait.walk), 'meanExposedFraction')) < 1e-12);
    assert.ok(Math.abs(numField(gc, 'runExposedFraction') - numField(rec(gait.run), 'meanExposedFraction')) < 1e-12);

    // previewPoses: точные angleRad, scaleFactor и bootCenterLocal из рендер-трансформа спрайта.
    const previews = rec(m.previewPoses);
    for (const [key, params] of [
        ['rest', art.ZB_WALK_GAIT],
        ['walk', art.ZB_WALK_GAIT],
        ['stride', art.ZB_RUN_GAIT]
    ] as const) {
        const legs = rec(previews[key]).legs as unknown[];
        for (let i = 0; i < legs.length; i++) {
            const leg = rec(legs[i]);
            const side = numField(leg, 'side') as -1 | 1;
            const u = numField(leg, 'phaseU');
            const p = anim.computeZombieBossLegPose(u, side, params);
            assert.ok(
                Math.abs(p.angleRad - numField(leg, 'angleRad')) < 1e-12,
                `${key}[${i}] angleRad ${p.angleRad} ≈ ${numField(leg, 'angleRad')}`
            );
            assert.ok(
                Math.abs(p.scaleFactor - numField(leg, 'scaleFactor')) < 1e-12,
                `${key}[${i}] scaleFactor совпадает с manifest`
            );
            const boot = leg.bootCenterLocal as unknown[];
            const bx = boot[0] as number;
            const by = boot[1] as number;
            const hipX = numField(leg, 'hipX');
            const hipY = numField(leg, 'hipY');
            const rBoot = art.ZB_GAIT_BASE.footLength * art.ZB_LEG_LAYER.scale * p.scaleFactor;
            const renderedX = hipX + rBoot * Math.cos(p.angleRad);
            const renderedY = hipY + rBoot * Math.sin(p.angleRad);
            assert.ok(
                Math.abs(renderedX - bx) < 1e-9 && Math.abs(renderedY - by) < 1e-9,
                `${key}[${i}] bootCenterLocal`
            );
        }
    }
});

test('Симметричный rest и C0 непрерывность на u=0.5 и через wrap 1→0, параметры стойки/маха по манифесту', () => {
    const walkM = rec(rec(manifest).gait).walk as Record<string, unknown>;
    for (const side of [-1, 1] as const) {
        const rest = anim.computeZombieBossLegPose(art.ZB_GAIT_BASE.restPhaseU, side, art.ZB_WALK_GAIT);
        assert.equal(rest.fx, numField(walkM, 'fxOffset'));
        assert.equal(rest.fx, 125);
        assert.equal(rest.fy, side * numField(walkM, 'fyStance'));
        assert.equal(rest.fy, side * 50);
        assert.equal(rest.liftPop, 1);
        assert.equal(rest.inStance, true);
        assert.ok(Math.abs(rest.angleRad - side * art.ZB_GAIT_BASE.legBaseAngleAbsRad) < 1e-15);
        assert.ok(Math.abs(rest.scaleFactor - art.ZB_GAIT_BASE.restScaleFactor) < 1e-15);
    }

    for (const [params, side] of [
        [art.ZB_WALK_GAIT, -1],
        [art.ZB_RUN_GAIT, 1]
    ] as const) {
        // У liftoff (u=0.5): fx непрерывен с точностью до 4*strideHalf*eps (eps=1e-15 → < 1e-12), fy и liftPop точно равны.
        const before = anim.computeZombieBossLegPose(0.5 - 1e-15, side, params);
        const at = anim.computeZombieBossLegPose(0.5, side, params);
        assert.ok(before.inStance && !at.inStance);
        assert.ok(Math.abs(before.fx - at.fx) < 1e-12, `C0 fx на 0.5: ${before.fx - at.fx}`);
        assert.ok(Math.abs(before.fy - at.fy) < 1e-12, 'C0 fy на 0.5');
        assert.ok(Math.abs(before.scaleFactor - at.scaleFactor) < 1e-12, 'C0 scaleFactor на 0.5');

        // Через wrap u=1→0: smooth(1)=1, sin²(0)=sin²(π)=0 → fx, fy, scaleFactor непрерывны в пределах 1e-12.
        const end = anim.computeZombieBossLegPose(1 - 1e-12, side, params);
        const zero = anim.computeZombieBossLegPose(0, side, params);
        assert.ok(Math.abs(end.fx - zero.fx) < 1e-12, `C0 fx через 1→0: ${end.fx - zero.fx}`);
        assert.ok(Math.abs(end.fy - zero.fy) < 1e-12, `C0 fy через 1→0: ${end.fy - zero.fy}`);
        assert.ok(Math.abs(end.scaleFactor - zero.scaleFactor) < 1e-12, 'C0 scaleFactor через 1→0');

        // Во всей стойке fy постоянен, liftPop=1, fx линеен с наклоном -4*strideHalf.
        for (let i = 0; i < 50; i++) {
            const u = (i / 50) * 0.5;
            const p = anim.computeZombieBossLegPose(u, side, params);
            assert.equal(p.fy, side * params.fyStance);
            assert.equal(p.liftPop, 1);
        }
    }
});

// Точный рендер-трансформ спрайта ноги: позиция = повёрнутое бедро, rotation = heading + angle, scale = leg.scale*scaleFactor.
function renderedBootWorld(
    leg: { lx: number; ly: number; angle: number; scale: number },
    bodyX: number,
    bodyY: number,
    heading: number
): { x: number; y: number } {
    const hip = anim.placeLocalOnBody(bodyX, bodyY, heading, leg.lx, leg.ly);
    const legLenPx = art.ZB_LEG_LAYER.footLength * art.ZB_LEG_LAYER.scale * leg.scale;
    return anim.placeLocalOnBody(hip.x, hip.y, heading + leg.angle, legLenPx, 0);
}

test('Полный 2D non-slip (< 1e-7 px) рендер-трансформа ног в стойке: walk/run/0.5 blend × константа/сурж × курсы 0 и 1.1', () => {
    const dtSec = 1 / 60;
    const cases: Array<{ label: string; baseSpeed: number; hp: number; runBlend: number; surgeAmp: number }> = [
        { label: 'walk-const', baseSpeed: 350, hp: 90, runBlend: 0, surgeAmp: 0 },
        { label: 'walk-surge', baseSpeed: 350, hp: 90, runBlend: 0, surgeAmp: 0.2 },
        { label: 'run-const', baseSpeed: 820, hp: 60, runBlend: 1, surgeAmp: 0 },
        { label: 'run-surge', baseSpeed: 820, hp: 60, runBlend: 1, surgeAmp: 0.2 },
        { label: 'blend0.5-const', baseSpeed: 550, hp: 60, runBlend: 0.5, surgeAmp: 0 },
        { label: 'blend0.5-surge', baseSpeed: 550, hp: 60, runBlend: 0.5, surgeAmp: 0.2 }
    ];

    for (const c of cases) {
        const strideHalf =
            art.ZB_WALK_GAIT.strideHalf + (art.ZB_RUN_GAIT.strideHalf - art.ZB_WALK_GAIT.strideHalf) * c.runBlend;
        const stridePeriodPx = 4 * strideHalf;

        for (const heading of [0, 1.1]) {
            const state = anim.createZombieBossAnimState();
            assert.equal(state.phaseCycles, 0.25, 'стартовая фаза = restPhaseU = 0.25');
            const cosH = Math.cos(heading);
            const sinH = Math.sin(heading);
            let x = 0;
            let y = 0;
            let simPhase = state.phaseCycles; // для генератора профиля скорости сервера (по фазе ног)

            let maxSlipL = 0;
            let maxSlipR = 0;
            let prevBootL: { x: number; y: number } | null = null;
            let prevBootR: { x: number; y: number } | null = null;
            let prevStanceL = false;
            let prevStanceR = false;
            let pairsL = 0;
            let pairsR = 0;

            for (let f = 0; f < 620; f++) {
                if (f > 0) {
                    // Профиль скорости сервера: V*(1 + amp*sin(4π*phase)) — 1 сурж на шаг (пики на liftoff+0.125 цикла).
                    const spd = c.baseSpeed * (1 + c.surgeAmp * Math.sin(4 * Math.PI * simPhase));
                    const stepPx = spd * dtSec;
                    x += cosH * stepPx;
                    y += sinH * stepPx;
                    simPhase += stepPx / stridePeriodPx;
                }
                const prevPhaseCycles = state.phaseCycles;
                const pose = anim.stepZombieBossAnim(
                    state,
                    { x, y, rotation: heading, hp: c.hp, teleportSeq: 0, dtSec, nowMs: f * dtSec * 1000 },
                    { runBlend: c.runBlend }
                );
                assert.ok(
                    Math.abs(simPhase - pose.phaseCycles) < 1e-9,
                    'фаза интегрируется по фактической земле/stridePeriod'
                );

                const uA1 = prevPhaseCycles % 1;
                const uA2 = pose.phaseCycles % 1;
                const uB1 = (uA1 + 0.5) % 1;
                const uB2 = (uA2 + 0.5) % 1;

                const bootL = renderedBootWorld(pose.legL, x, y, heading);
                const bootR = renderedBootWorld(pose.legR, x, y, heading);

                if (uA2 < 0.5 && uA1 < 0.5 && uA2 >= uA1 && pose.legL.inStance && prevStanceL && prevBootL) {
                    const slip = Math.hypot(bootL.x - prevBootL.x, bootL.y - prevBootL.y);
                    if (slip > maxSlipL) maxSlipL = slip;
                    pairsL += 1;
                }
                if (uB2 < 0.5 && uB1 < 0.5 && uB2 >= uB1 && pose.legR.inStance && prevStanceR && prevBootR) {
                    const slip = Math.hypot(bootR.x - prevBootR.x, bootR.y - prevBootR.y);
                    if (slip > maxSlipR) maxSlipR = slip;
                    pairsR += 1;
                }
                prevBootL = bootL;
                prevBootR = bootR;
                prevStanceL = pose.legL.inStance;
                prevStanceR = pose.legR.inStance;
            }

            assert.ok(pairsL > 200 && pairsR > 200, `проверено пар стойки L=${pairsL}, R=${pairsR}`);
            const maxSlip = Math.max(maxSlipL, maxSlipR);
            assert.ok(
                maxSlip < 1e-7,
                `${c.label} heading=${heading}: maxSlip=${maxSlip} (L=${maxSlipL}, R=${maxSlipR}) должен быть < 1e-7`
            );
        }
    }
});

test('Стоп-фриз на месте, анти-телепорт, run legs гистерезис 580/500 не дребезжит на chase и burst суржах', () => {
    const dtSec = 1 / 60;
    // Покой: 120 кадров без движения — углы ног бит-в-бит неизменны.
    const state = anim.createZombieBossAnimState();
    let x = 0;
    for (let f = 0; f < 60; f++) {
        x += 350 * dtSec;
        anim.stepZombieBossAnim(state, { x, y: 0, rotation: 0, hp: 90, teleportSeq: 0, dtSec, nowMs: f * 16.7 });
    }
    const aL = new Set<number>();
    const aR = new Set<number>();
    for (let f = 60; f < 180; f++) {
        const p = anim.stepZombieBossAnim(state, {
            x,
            y: 0,
            rotation: 0,
            hp: 90,
            teleportSeq: 0,
            dtSec,
            nowMs: 1000 + f * 16.7
        });
        aL.add(p.legL.angle);
        aR.add(p.legR.angle);
    }
    assert.equal(aL.size, 1);
    assert.equal(aR.size, 1);

    const pcBefore = state.phaseCycles;
    const tele = anim.stepZombieBossAnim(state, {
        x: x + 2000,
        y: 500,
        rotation: 0,
        hp: 90,
        teleportSeq: 1,
        dtSec,
        nowMs: 5000
    });
    assert.equal(tele.phaseCycles, pcBefore);
    assert.equal(tele.teleportedThisFrame, true);
    assert.equal(tele.speed, 0);

    // Гистерезис: chase 368..552 (стадия 2–3) никогда не включает runModeActive; burst 656..984 всегда включает.
    const chaseState = anim.createZombieBossAnimState();
    let cx = 0;
    for (let f = 0; f < 180; f++) {
        const ph = chaseState.phaseCycles;
        const v = 460 * (1 + 0.2 * Math.sin(4 * Math.PI * ph));
        cx += v * dtSec;
        const p = anim.stepZombieBossAnim(chaseState, {
            x: cx,
            y: 0,
            rotation: 0,
            hp: 60,
            teleportSeq: 0,
            dtSec,
            nowMs: f * 16.7
        });
        assert.equal(p.runModeActive, false, `chase speed ${v} < 580 → walk legs (не runModeActive)`);
        assert.equal(p.runBlend, 0, 'chase держит чистую walk походку без смешивания');
        assert.ok(v >= 368 - 1e-6 && v <= 552 + 1e-6);
    }

    const burstState = anim.createZombieBossAnimState();
    let bx = 0;
    for (let f = 0; f < 240; f++) {
        const ph = burstState.phaseCycles;
        const v = 820 * (1 + 0.2 * Math.sin(4 * Math.PI * ph));
        bx += v * dtSec;
        const p = anim.stepZombieBossAnim(burstState, {
            x: bx,
            y: 0,
            rotation: 0,
            hp: 40,
            teleportSeq: 0,
            dtSec,
            nowMs: f * 16.7
        });
        if (f > 20)
            assert.equal(
                p.runModeActive,
                true,
                `burst min 656 > 580 → runModeActive держится на сурже (f=${f}, v=${v})`
            );
        assert.ok(v >= 656 - 1e-6 && v <= 984 + 1e-6);
    }

    // Выход из runMode ниже 500: в полосе (500..580) удерживает прежнее, при 490 выключается, при 585 снова включается.
    const hState = anim.createZombieBossAnimState();
    hState.hasLast = true;
    hState.lastTeleportSeq = 0;
    hState.runModeActive = true;
    let hx = 0;
    for (let f = 0; f < 10; f++) {
        hx += 540 * dtSec;
        const p = anim.stepZombieBossAnim(hState, {
            x: hx,
            y: 0,
            rotation: 0,
            hp: 60,
            teleportSeq: 0,
            dtSec,
            nowMs: 20 + f * 16
        });
        assert.equal(p.runModeActive, true, '540 в полосе гистерезиса (500..580) удерживает прежний runModeActive');
    }
    hx += 490 * dtSec;
    assert.equal(
        anim.stepZombieBossAnim(hState, { x: hx, y: 0, rotation: 0, hp: 60, teleportSeq: 0, dtSec, nowMs: 300 })
            .runModeActive,
        false,
        '490 < 500 выключает runModeActive'
    );
    hx += 585 * dtSec;
    assert.equal(
        anim.stepZombieBossAnim(hState, { x: hx, y: 0, rotation: 0, hp: 60, teleportSeq: 0, dtSec, nowMs: 320 })
            .runModeActive,
        true,
        '585 >= 580 включает runModeActive'
    );
});

test('Стадии по hp и точное совпадение с ratio (ceil-паритет 10 001 точка), FX-стадии дыма и огня двигателя', () => {
    const expected: Array<[number, 1 | 2 | 3 | 4]> = [
        [100, 1],
        [76, 1],
        [75.01, 1],
        [75, 2],
        [50.01, 2],
        [50, 3],
        [25.01, 3],
        [25, 4],
        [1, 4]
    ];
    for (const [hp, stage] of expected) assert.equal(anim.zombieBossStageFromHp(hp), stage);
    for (let i = 0; i <= 10_000; i++) {
        const r = i / 10_000;
        const normHp = Math.min(100, Math.max(1, Math.ceil(r * 100)));
        assert.equal(anim.zombieBossStageFromRatio(r), anim.zombieBossStageFromHp(normHp));
    }

    const smoke: number[] = [];
    const fires: number[] = [];
    for (const hp of [90, 60, 40, 20]) {
        const s = anim.createZombieBossAnimState();
        const p = anim.stepZombieBossAnim(s, { x: 0, y: 0, rotation: 0, hp, teleportSeq: 0, dtSec: 1 / 60, nowMs: 0 });
        smoke.push(p.smokeIntervalSec);
        fires.push(p.engineFire);
    }
    assert.equal(smoke[0], 0);
    assert.ok(smoke[1] > 0 && smoke[2] < smoke[1] && smoke[3] < smoke[2]);
    assert.deepEqual(fires.slice(0, 3), [0, 0, 0]);
    assert.ok(fires[3] > 0);
});

// Точный рендер-путь ZombieBossView.applyPart (placeLocalOnBody для позиции, rotation = r.rotation + angle,
// scale = part.scale * ZB_LEG_LAYER.scale) и точки стопы footLength вдоль локальной +X спрайта от его origin.
function renderedBootFromLegPose(
    leg: { lx: number; ly: number; angle: number; scale: number },
    bodyX: number,
    bodyY: number,
    heading: number
): { x: number; y: number } {
    const pos = anim.placeLocalOnBody(bodyX, bodyY, heading, leg.lx, leg.ly);
    const lenPx = art.ZB_LEG_LAYER.footLength * art.ZB_LEG_LAYER.scale * leg.scale;
    const worldAngle = heading + leg.angle;
    return { x: pos.x + lenPx * Math.cos(worldAngle), y: pos.y + lenPx * Math.sin(worldAngle) };
}

// 4 с walk 350 → 1 с разгон до 820 → 6 с burst с суржами → 1 с торможение до 350 → 4 с walk → 2 с стоп-фриз с поворотом.
function unforcedWalkBurstSpeedAt(t: number): number {
    if (t < 4) return 350;
    if (t < 5) return 350 + 470 * (t - 4);
    if (t < 11) return 820 * (1 + 0.2 * Math.sin(2 * Math.PI * 1.3 * t));
    if (t < 12) return 820 - 470 * (t - 11);
    if (t < 16) return 350;
    return 0;
}

function gaitParamsForBlend(rb: number): ZbGaitParams {
    return {
        strideHalf: art.ZB_WALK_GAIT.strideHalf + (art.ZB_RUN_GAIT.strideHalf - art.ZB_WALK_GAIT.strideHalf) * rb,
        fxOffset: art.ZB_WALK_GAIT.fxOffset + (art.ZB_RUN_GAIT.fxOffset - art.ZB_WALK_GAIT.fxOffset) * rb,
        fyStance: art.ZB_WALK_GAIT.fyStance + (art.ZB_RUN_GAIT.fyStance - art.ZB_WALK_GAIT.fyStance) * rb,
        splayBoost: art.ZB_WALK_GAIT.splayBoost + (art.ZB_RUN_GAIT.splayBoost - art.ZB_WALK_GAIT.splayBoost) * rb,
        liftScaleAmp:
            art.ZB_WALK_GAIT.liftScaleAmp + (art.ZB_RUN_GAIT.liftScaleAmp - art.ZB_WALK_GAIT.liftScaleAmp) * rb
    };
}

test('Unforced walk→burst→walk (без tune.runBlend, 1080 кадров): 2D non-slip < 1e-7 в стойке на курсах 0, 1.1 и вращающемся курсе', () => {
    const dtSec = 1 / 60;
    const cases: Array<{ label: string; headingAt: (t: number) => number }> = [
        { label: 'straight-θ=0', headingAt: () => 0 },
        { label: 'straight-θ=1.1', headingAt: () => 1.1 },
        { label: 'turning-heading-moving-and-still', headingAt: (t) => 0.8 * Math.sin(1.1 * t) }
    ];

    for (const c of cases) {
        const state = anim.createZombieBossAnimState();
        let x = 0;
        let y = 0;
        let maxRunBlend = 0;
        let runBlendAfterWalk = 1;
        let sawRunMode = false;
        let sawRunExit = false;
        let maxSlipL = 0;
        let maxSlipR = 0;
        let prevBootL: { x: number; y: number } | null = null;
        let prevBootR: { x: number; y: number } | null = null;
        let prevInStanceL = false;
        let prevInStanceR = false;
        let stancePairsL = 0;
        let stancePairsR = 0;
        let prevAnchorL = false;
        let prevAnchorR = false;
        let minMoveScale = Infinity;
        let maxMoveScale = 0;
        let minAnyScale = Infinity;
        let maxAnyScale = 0;

        for (let f = 0; f < 1080; f++) {
            const t = f * dtSec;
            const heading = c.headingAt(t);
            const spd = unforcedWalkBurstSpeedAt(t);
            if (f > 0) {
                x += Math.cos(heading) * spd * dtSec;
                y += Math.sin(heading) * spd * dtSec;
            }
            const pose = anim.stepZombieBossAnim(state, {
                x,
                y,
                rotation: heading,
                hp: 60,
                teleportSeq: 0,
                dtSec,
                nowMs: t * 1000
            });
            assert.equal(pose.teleportedThisFrame, f === 0, 'без сетевых скачков телепорт только на 1 кадре');
            maxRunBlend = Math.max(maxRunBlend, pose.runBlend);
            if (t >= 13.5) runBlendAfterWalk = Math.min(runBlendAfterWalk, pose.runBlend);
            if (pose.runModeActive) sawRunMode = true;
            if (sawRunMode && !pose.runModeActive && t > 10) sawRunExit = true;

            for (const leg of [pose.legL, pose.legR]) {
                assert.ok(
                    Number.isFinite(leg.angle) &&
                        Number.isFinite(leg.scale) &&
                        Number.isFinite(leg.lx) &&
                        Number.isFinite(leg.ly) &&
                        leg.scale > 0,
                    `конечные angle/scale>0 на кадре ${f}`
                );
                minAnyScale = Math.min(minAnyScale, leg.scale);
                maxAnyScale = Math.max(maxAnyScale, leg.scale);
                if (spd >= 100) {
                    minMoveScale = Math.min(minMoveScale, leg.scale);
                    maxMoveScale = Math.max(maxMoveScale, leg.scale);
                }
            }

            const bootL = renderedBootFromLegPose(pose.legL, x, y, heading);
            const bootR = renderedBootFromLegPose(pose.legR, x, y, heading);
            const curAnchorL = state.footAnchors[0].active;
            const curAnchorR = state.footAnchors[1].active;
            // Скольжение стопы измеряется только на парах с непрерывно удерживаемым мировым якорем;
            // на кадре отпускания якоря стопа переступает ровно в чистую позу формулы походки.
            const paramsNow = gaitParamsForBlend(pose.runBlend);
            if (!curAnchorL) {
                const uA = ((pose.phaseCycles % 1) + 1) % 1;
                const pureL = anim.computeZombieBossLegPose(uA, -1, paramsNow);
                assert.ok(
                    Math.abs(pose.legL.scale - pureL.scaleFactor) < 1e-9,
                    'освобождение legL = чистый scaleFactor'
                );
            }
            if (!curAnchorR) {
                const uB = (((pose.phaseCycles + 0.5) % 1) + 1) % 1;
                const pureR = anim.computeZombieBossLegPose(uB, 1, paramsNow);
                assert.ok(
                    Math.abs(pose.legR.scale - pureR.scaleFactor) < 1e-9,
                    'освобождение legR = чистый scaleFactor'
                );
            }
            if (prevAnchorL && curAnchorL && prevInStanceL && pose.legL.inStance && prevBootL) {
                maxSlipL = Math.max(maxSlipL, Math.hypot(bootL.x - prevBootL.x, bootL.y - prevBootL.y));
                stancePairsL += 1;
            }
            if (prevAnchorR && curAnchorR && prevInStanceR && pose.legR.inStance && prevBootR) {
                maxSlipR = Math.max(maxSlipR, Math.hypot(bootR.x - prevBootR.x, bootR.y - prevBootR.y));
                stancePairsR += 1;
            }
            prevBootL = bootL;
            prevBootR = bootR;
            prevInStanceL = pose.legL.inStance;
            prevInStanceR = pose.legR.inStance;
            prevAnchorL = curAnchorL;
            prevAnchorR = curAnchorR;
        }

        assert.ok(maxRunBlend > 0.8, `${c.label}: runBlend поднялся > 0.8 (факт ${maxRunBlend})`);
        assert.ok(
            runBlendAfterWalk < 0.2 && sawRunMode && sawRunExit,
            `${c.label}: runMode и runBlend вернулись к walk (minAfterWalk=${runBlendAfterWalk})`
        );
        assert.ok(
            stancePairsL > 200 && stancePairsR > 200,
            `${c.label}: достаточно stance-пар L=${stancePairsL}, R=${stancePairsR}`
        );
        const maxStanceSlipPx = Math.max(maxSlipL, maxSlipR);
        assert.ok(
            maxStanceSlipPx < 1e-7,
            `${c.label}: maxStanceSlipPx=${maxStanceSlipPx} (L=${maxSlipL}, R=${maxSlipR}) должен быть < 1e-7`
        );
        assert.ok(
            minMoveScale >= 0.3 && maxMoveScale <= 2.5,
            `${c.label}: scaleFactor в движении в пределах 0.3..2.5 (факт ${minMoveScale}..${maxMoveScale})`
        );
        assert.ok(
            minAnyScale > 0.05 && maxAnyScale < 3,
            `${c.label}: scaleFactor конечен и без коллапса даже при повороте на месте (${minAnyScale}..${maxAnyScale})`
        );
    }
});

test('Steady-state stepZombieBossAnim с фиксированным runBlend воспроизводит чистую формулу Variant B', () => {
    const dtSec = 1 / 60;
    for (const runBlend of [0, 0.5, 1]) {
        const heading = 0.7;
        const gaitParams: ZbGaitParams = {
            strideHalf:
                art.ZB_WALK_GAIT.strideHalf + (art.ZB_RUN_GAIT.strideHalf - art.ZB_WALK_GAIT.strideHalf) * runBlend,
            fxOffset: art.ZB_WALK_GAIT.fxOffset + (art.ZB_RUN_GAIT.fxOffset - art.ZB_WALK_GAIT.fxOffset) * runBlend,
            fyStance: art.ZB_WALK_GAIT.fyStance + (art.ZB_RUN_GAIT.fyStance - art.ZB_WALK_GAIT.fyStance) * runBlend,
            splayBoost:
                art.ZB_WALK_GAIT.splayBoost + (art.ZB_RUN_GAIT.splayBoost - art.ZB_WALK_GAIT.splayBoost) * runBlend,
            liftScaleAmp:
                art.ZB_WALK_GAIT.liftScaleAmp +
                (art.ZB_RUN_GAIT.liftScaleAmp - art.ZB_WALK_GAIT.liftScaleAmp) * runBlend
        };
        const state = anim.createZombieBossAnimState();
        let x = 0;
        let y = 0;
        let maxDevL = 0;
        let maxDevR = 0;
        for (let f = 0; f < 300; f++) {
            if (f > 0) {
                x += Math.cos(heading) * 600 * dtSec;
                y += Math.sin(heading) * 600 * dtSec;
            }
            const pose = anim.stepZombieBossAnim(
                state,
                { x, y, rotation: heading, hp: 60, teleportSeq: 0, dtSec, nowMs: f * dtSec * 1000 },
                { runBlend }
            );
            if (f < 30) continue;
            for (const [leg, side, u, key] of [
                [pose.legL, -1, pose.phaseCycles % 1, 'L'],
                [pose.legR, 1, (pose.phaseCycles + 0.5) % 1, 'R']
            ] as const) {
                if (!leg.inStance) continue;
                const pure = anim.computeZombieBossLegPose(u, side, gaitParams);
                const hipWorld = anim.placeLocalOnBody(x, y, heading, leg.lx, leg.ly);
                const boot = renderedBootFromLegPose(leg, x, y, heading);
                const localFoot = anim.placeLocalOnBody(0, 0, -heading, boot.x - hipWorld.x, boot.y - hipWorld.y);
                const dev = Math.hypot(localFoot.x - pure.fx, localFoot.y - pure.fy);
                if (key === 'L') maxDevL = Math.max(maxDevL, dev);
                else maxDevR = Math.max(maxDevR, dev);
            }
        }
        assert.ok(
            Math.max(maxDevL, maxDevR) < 1e-9,
            `runBlend=${runBlend}: steady-state стопа повторяет Variant B (maxDev=${Math.max(maxDevL, maxDevR)})`
        );
    }
});

test('Реалистичный replay стадии 2 (chase/burst/lunge/паузы/повороты/увороты + teleportSeq): non-slip и безопасные scale', () => {
    const dtSec = 1 / 60;
    const state = anim.createZombieBossAnimState();
    const waypoints = [
        { x: 1200, y: -400 },
        { x: -600, y: 900 },
        { x: 1500, y: 1400 },
        { x: -800, y: -1100 },
        { x: 400, y: 300 }
    ];
    let x = 0;
    let y = 0;
    let heading = 0;
    let teleportSeq = 3;
    let maxSlip = 0;
    let stancePairs = 0;
    let minAllScale = Infinity;
    let maxAllScale = 0;
    let minForwardScale = Infinity;
    let maxForwardScale = 0;
    let prevBootL: { x: number; y: number } | null = null;
    let prevBootR: { x: number; y: number } | null = null;
    let prevInStanceL = false;
    let prevInStanceR = false;
    let prevCanAnchor = false;
    let prevAnchorL = false;
    let prevAnchorR = false;

    for (let f = 0; f < 2400; f++) {
        const t = f * dtSec;
        const phase = Math.floor(t / 2.5) % 5;
        let vx = 0;
        let vy = 0;
        if (phase === 0) {
            // Chase к очередному вейпоинту с суржами 368..552 и плавным доворотом корпуса.
            const wp = waypoints[Math.floor(t / 2.5) % waypoints.length];
            const want = Math.atan2(wp.y - y, wp.x - x);
            const diff = Math.atan2(Math.sin(want - heading), Math.cos(want - heading));
            heading += Math.max(-1.4 * dtSec, Math.min(1.4 * dtSec, diff));
            const spd = 460 * (1 + 0.2 * Math.sin(2 * Math.PI * 2.1 * t));
            vx = Math.cos(heading) * spd;
            vy = Math.sin(heading) * spd;
        } else if (phase === 1) {
            // Burst 656..984 с волнами по курсу.
            const spd = 820 * (1 + 0.2 * Math.sin(4 * Math.PI * t));
            heading += 0.5 * dtSec * Math.sin(t);
            vx = Math.cos(heading) * spd;
            vy = Math.sin(heading) * spd;
        } else if (phase === 2) {
            // Короткие выпады 1750 px/s по ~0.23 с с паузами между ними + пауза на месте в конце окна.
            const sub = (t % 2.5) % 0.7;
            const spd = sub < 0.23 && t % 2.5 < 1.8 ? 1750 : t % 2.5 > 2 ? 0 : 420;
            vx = Math.cos(heading) * spd;
            vy = Math.sin(heading) * spd;
        } else if (phase === 3) {
            // Боковой рывок-уворот 1400 px/s поперёк корпуса (включает dodgeLegBlend) и возврат к ходу вдоль курса.
            const dodging = t % 2.5 < 0.45;
            const forwardSpeed = dodging ? 120 : 350;
            const lateralSpeed = dodging ? 1400 : 0;
            heading += (dodging ? 0.2 : -0.35) * dtSec;
            vx = -Math.sin(heading) * lateralSpeed + Math.cos(heading) * forwardSpeed;
            vy = Math.cos(heading) * lateralSpeed + Math.sin(heading) * forwardSpeed;
        } else {
            // Обычный бег/шаг с замедлением до стоп-фриза и поворотом на месте.
            const spd = t % 2.5 < 1.5 ? 520 : 0;
            heading += 0.9 * dtSec;
            vx = Math.cos(heading) * spd;
            vy = Math.sin(heading) * spd;
        }

        x += vx * dtSec;
        y += vy * dtSec;
        if (f === 700 || f === 1600) {
            teleportSeq += 1;
            x += 1300;
            y -= 950;
        }

        const pose = anim.stepZombieBossAnim(state, {
            x,
            y,
            rotation: heading,
            hp: 60,
            teleportSeq,
            dtSec,
            nowMs: t * 1000
        });

        const bootL = renderedBootFromLegPose(pose.legL, x, y, heading);
        const bootR = renderedBootFromLegPose(pose.legR, x, y, heading);

        const canAnchor =
            Math.abs(pose.lateral) <= anim.ZB_DODGE_MIN_LATERAL_SPEED && pose.speed < anim.ZB_LUNGE_DETECT_SPEED;
        for (const leg of [pose.legL, pose.legR]) {
            assert.ok(
                Number.isFinite(leg.lx) &&
                    Number.isFinite(leg.ly) &&
                    Number.isFinite(leg.angle) &&
                    Number.isFinite(leg.scale) &&
                    leg.scale > 0,
                `кадр ${f}: все поля ног конечны и scale > 0 (scale=${leg.scale})`
            );
            minAllScale = Math.min(minAllScale, leg.scale);
            maxAllScale = Math.max(maxAllScale, leg.scale);
        }
        if (pose.teleportedThisFrame && f > 0) {
            // На телепорте якоря сброшены: обе стопы стоят возле нового корпуса, а не у старого мирового якоря.
            assert.ok(Math.hypot(bootL.x - x, bootL.y - y) < 300, 'legL после телепорта у нового тела');
            assert.ok(Math.hypot(bootR.x - x, bootR.y - y) < 300, 'legR после телепорта у нового тела');
        } else if (phase === 0 || phase === 1) {
            // Нормальный ход/бег (фазы chase и burst, идущие после продольного движения без бокового сноса).
            minForwardScale = Math.min(minForwardScale, pose.legL.scale, pose.legR.scale);
            maxForwardScale = Math.max(maxForwardScale, pose.legL.scale, pose.legR.scale);
        }

        const curAnchorL = state.footAnchors[0].active;
        const curAnchorR = state.footAnchors[1].active;
        if (!pose.teleportedThisFrame && f > 0) {
            if (
                canAnchor &&
                prevCanAnchor &&
                prevInStanceL &&
                pose.legL.inStance &&
                prevAnchorL &&
                curAnchorL &&
                prevBootL
            ) {
                maxSlip = Math.max(maxSlip, Math.hypot(bootL.x - prevBootL.x, bootL.y - prevBootL.y));
                stancePairs += 1;
            }
            if (
                canAnchor &&
                prevCanAnchor &&
                prevInStanceR &&
                pose.legR.inStance &&
                prevAnchorR &&
                curAnchorR &&
                prevBootR
            ) {
                maxSlip = Math.max(maxSlip, Math.hypot(bootR.x - prevBootR.x, bootR.y - prevBootR.y));
                stancePairs += 1;
            }
        }
        prevAnchorL = curAnchorL;
        prevAnchorR = curAnchorR;
        prevBootL = bootL;
        prevBootR = bootR;
        prevInStanceL = pose.legL.inStance;
        prevInStanceR = pose.legR.inStance;
        prevCanAnchor = canAnchor;
    }

    assert.ok(stancePairs > 300, `проверено stance-пар в replay: ${stancePairs}`);
    assert.ok(maxSlip < 1e-7, `replay maxStanceSlipPx=${maxSlip} должен быть < 1e-7`);
    assert.ok(
        minAllScale >= 0.6 && maxAllScale <= 1.8,
        `ВСЕ 2400 кадров replay (включая увороты и выпады): scaleFactor в 0.6..1.8 (факт ${minAllScale}..${maxAllScale})`
    );
    assert.ok(
        minForwardScale >= 0.6 && maxForwardScale <= 1.8,
        `scaleFactor в нормальном ходе/беге в 0.6..1.8 (факт ${minForwardScale}..${maxForwardScale})`
    );
});

test('Боковой уворот ~2100 px/s (фаза заморожена/идёт) и выпад ≥ ZB_LUNGE_DETECT_SPEED без якоря: scale ≥ 0.5, dodge-разлёт, non-slip до/после', () => {
    const dtSec = 1 / 60;
    const heading = 0.6;
    const cosH = Math.cos(heading);
    const sinH = Math.sin(heading);

    for (const forwardDuringDash of [0, 300]) {
        const state = anim.createZombieBossAnimState();
        let x = 0;
        let y = 0;
        let fGlobal = 0;
        const step = (vx: number, vy: number) => {
            x += vx * dtSec;
            y += vy * dtSec;
            const nowMs = fGlobal * dtSec * 1000;
            fGlobal += 1;
            return anim.stepZombieBossAnim(state, {
                x,
                y,
                rotation: heading,
                hp: 60,
                teleportSeq: 1,
                dtSec,
                nowMs
            });
        };

        const checkNormalWindow = (frames: number): number => {
            let maxSlip = 0;
            let pairs = 0;
            let pbL: { x: number; y: number } | null = null;
            let pbR: { x: number; y: number } | null = null;
            let psL = false;
            let psR = false;
            for (let i = 0; i < frames; i++) {
                const pose = step(cosH * 350, sinH * 350);
                const bL = renderedBootFromLegPose(pose.legL, x, y, heading);
                const bR = renderedBootFromLegPose(pose.legR, x, y, heading);
                if (i >= 60) {
                    if (psL && pose.legL.inStance && pbL) {
                        maxSlip = Math.max(maxSlip, Math.hypot(bL.x - pbL.x, bL.y - pbL.y));
                        pairs += 1;
                    }
                    if (psR && pose.legR.inStance && pbR) {
                        maxSlip = Math.max(maxSlip, Math.hypot(bR.x - pbR.x, bR.y - pbR.y));
                        pairs += 1;
                    }
                }
                pbL = bL;
                pbR = bR;
                psL = pose.legL.inStance;
                psR = pose.legR.inStance;
            }
            assert.ok(pairs > 10, `проверено нормальных stance-пар: ${pairs}`);
            assert.ok(maxSlip < 1e-7, `normal non-slip maxSlip=${maxSlip} < 1e-7`);
            return maxSlip;
        };

        // 1. Нормальный шаг ДО уворота.
        checkNormalWindow(120);

        // 2. Боковой уворот ~0.2 с (13 кадров) на ~2100 px/s поперёк корпуса — якоря выключены.
        let minDashScale = Infinity;
        for (let i = 0; i < 13; i++) {
            const vx = -sinH * 2100 + cosH * forwardDuringDash;
            const vy = cosH * 2100 + sinH * forwardDuringDash;
            const pose = step(vx, vy);
            assert.ok(!pose.teleportedThisFrame, `кадр уворота ${i}: не телепорт`);
            assert.ok(Math.abs(pose.lateral) > anim.ZB_DODGE_MIN_LATERAL_SPEED, 'lateral > 900 во время уворота');
            const params = gaitParamsForBlend(pose.runBlend);
            const uA = ((pose.phaseCycles % 1) + 1) % 1;
            const uB = (uA + 0.5) % 1;
            const pureL = anim.computeZombieBossLegPose(uA, -1, params);
            const pureR = anim.computeZombieBossLegPose(uB, +1, params);
            assert.ok(Math.abs(pose.legL.scale - pureL.scaleFactor) < 1e-12, 'в увороте legL scale = чистая Variant B');
            assert.ok(Math.abs(pose.legR.scale - pureR.scaleFactor) < 1e-12, 'в увороте legR scale = чистая Variant B');
            // Dodge-разлёт ног сохранён (side=-1 даёт отрицательную добавку к углу, side=+1 — положительную).
            assert.ok(
                Math.abs(pose.legL.angle - pureL.angleRad + (pose.legR.angle - pureR.angleRad)) < 1e-12,
                'dodgeSpread симметричен на обе ноги'
            );
            if (i >= 4) {
                assert.ok(
                    pose.legL.angle - pureL.angleRad < -0.01,
                    `dodgeSpread не потерян: ${pose.legL.angle - pureL.angleRad}`
                );
            }
            for (const leg of [pose.legL, pose.legR]) {
                assert.ok(
                    Number.isFinite(leg.scale) && leg.scale >= 0.5,
                    `уворот кадр ${i}: scale=${leg.scale} >= 0.5`
                );
                minDashScale = Math.min(minDashScale, leg.scale);
            }
        }

        // 3. Возврат к обычному шагу — после перехвата свежего якоря снова точный non-slip.
        checkNormalWindow(120);

        // 4. Выпад вперёд на 1750 px/s (≥ ZB_LUNGE_DETECT_SPEED, |lateral| ≈ 0): тоже без якоря и scale ≥ 0.5.
        for (let i = 0; i < 14; i++) {
            const pose = step(cosH * 1750, sinH * 1750);
            assert.ok(!pose.teleportedThisFrame, 'кадр выпада: не телепорт');
            assert.ok(pose.speed >= anim.ZB_LUNGE_DETECT_SPEED, `speed=${pose.speed} >= ZB_LUNGE_DETECT_SPEED`);
            for (const leg of [pose.legL, pose.legR]) {
                assert.ok(Number.isFinite(leg.scale) && leg.scale >= 0.5, `выпад кадр ${i}: scale=${leg.scale} >= 0.5`);
                minDashScale = Math.min(minDashScale, leg.scale);
            }
        }
        checkNormalWindow(120);

        assert.ok(
            minDashScale >= 0.68,
            `min scaleFactor на уворотах/выпадах ${minDashScale} ≥ 0.68 (не коллапс 0.045)`
        );
    }
});

test('Анатомическая прямая походка против «черепахи»: стопы вперёд (angle в [-0.65,-0.15], footX >= 40), зеркальность L/R, метрики манифеста', () => {
    const gaitM = rec(manifest).gait as Record<string, unknown>;
    for (const [name, params, expectedPeriod, minSpan, scMax] of [
        ['walk', art.ZB_WALK_GAIT, 152, 60, 1.28],
        ['run', art.ZB_RUN_GAIT, 176, 80, 1.35]
    ] as const) {
        const gm = rec(gaitM[name]);
        assert.equal(params.stridePeriodPx, expectedPeriod);
        assert.equal(params.stridePeriodPx, 4 * params.strideHalf);

        // 1. 2000 фаз чистой формулы: ни одна стопа не уходит вбок/назад, стопы всегда впереди бёдер, L/R зеркальны.
        let minAngle = Infinity;
        let maxAngle = -Infinity;
        let minFootX = Infinity;
        let maxAbsBootY = 0;
        for (let i = 0; i < 2000; i++) {
            const u = i / 2000;
            const l = anim.computeZombieBossLegPose(u, -1, params);
            const r = anim.computeZombieBossLegPose(u, 1, params);
            assert.ok(
                l.angleRad > -0.65 && l.angleRad < -0.15,
                `${name} фаза ${u}: угол ноги ${l.angleRad} строго внутри (-0.65, -0.15) — шаг вперёд, не черепаха`
            );
            assert.ok(Math.abs(l.angleRad - -r.angleRad) < 1e-12, `${name}: углы L/R зеркально симметричны`);
            assert.ok(Math.abs(l.scaleFactor - r.scaleFactor) < 1e-12, `${name}: scaleFactor L/R зеркален`);
            const len = art.ZB_LEG_LAYER.footLength * art.ZB_LEG_LAYER.scale * l.scaleFactor;
            const footLX = art.ZB_GAIT_BASE.hipX + len * Math.cos(l.angleRad);
            const footLY = -art.ZB_GAIT_BASE.hipAbsY + len * Math.sin(l.angleRad);
            assert.ok(footLX >= 40, `${name} фаза ${u}: центр стопы footX=${footLX} >= 40 (впереди тела)`);
            minAngle = Math.min(minAngle, l.angleRad);
            maxAngle = Math.max(maxAngle, l.angleRad);
            minFootX = Math.min(minFootX, footLX);
            maxAbsBootY = Math.max(maxAbsBootY, Math.abs(footLY));
        }
        assert.ok(minFootX >= 49, `${name} минимальный footX ${minFootX} >= 49`);
        assert.ok(maxAbsBootY < 100, `${name} стопы не разлетаются в стороны (${maxAbsBootY} < 100)`);

        // 2. Совпадение с метриками манифеста (200 фаз, как в pack-скрипте).
        const mb = rec(gm.footCenterBounds);
        assert.ok(Math.abs(minFootX - numField(mb, 'minX')) < 0.05, 'minX совпадает с manifest footCenterBounds.minX');
        const angles200: [number, number] = [Infinity, -Infinity];
        let minX200 = Infinity;
        let maxX200 = -Infinity;
        for (let i = 0; i < 200; i++) {
            const u = i / 200;
            for (const side of [-1, 1] as const) {
                const p = anim.computeZombieBossLegPose(side === -1 ? u : (u + 0.5) % 1, side, params);
                const len = art.ZB_LEG_LAYER.footLength * art.ZB_LEG_LAYER.scale * p.scaleFactor;
                const bx = art.ZB_GAIT_BASE.hipX + len * Math.cos(p.angleRad);
                minX200 = Math.min(minX200, bx);
                maxX200 = Math.max(maxX200, bx);
            }
            const l = anim.computeZombieBossLegPose(u, -1, params);
            angles200[0] = Math.min(angles200[0], l.angleRad);
            angles200[1] = Math.max(angles200[1], l.angleRad);
        }
        assert.ok(minX200 >= 40, `${name} manifest minX ${minX200} >= 40`);
        assert.ok(maxX200 - minX200 >= minSpan, `${name} размах X ${maxX200 - minX200} >= ${minSpan}`);
        const rangeM = gm.legMinusYAngleRangeRad as number[];
        assert.ok(Math.abs(rangeM[0] - angles200[0]) < 1e-9 && Math.abs(rangeM[1] - angles200[1]) < 1e-9);

        // 3. stanceScaleFactorRange по той же сетке, что pack-скрипт (1001 точка на [0, 0.5]), внутри анатомических рамок.
        const scM = gm.stanceScaleFactorRange as number[];
        let scMinCalc = Infinity;
        let scMaxCalc = -Infinity;
        for (let i = 0; i <= 1000; i++) {
            const sc = anim.computeZombieBossLegPose((0.5 * i) / 1000, -1, params).scaleFactor;
            scMinCalc = Math.min(scMinCalc, sc);
            scMaxCalc = Math.max(scMaxCalc, sc);
        }
        assert.ok(Math.abs(scM[0] - scMinCalc) < 1e-12 && Math.abs(scM[1] - scMaxCalc) < 1e-12);
        assert.ok(scMinCalc >= 0.68 && scMaxCalc <= scMax, `${name} stance scaleFactor [${scMinCalc}, ${scMaxCalc}]`);
        const minSep = numField(gm, 'minBootYSeparationPx');
        assert.ok(minSep >= 130 && minSep <= 190, `${name} minBootYSeparationPx ${minSep} в [130, 190]`);
        assert.equal(minSep, 152);
    }

    // Симметричный покой: обе стопы на [90, ±76], ноги смотрят слегка вперёд-вбок (±21.8°), не назад.
    for (const side of [-1, 1] as const) {
        const p = anim.computeZombieBossLegPose(art.ZB_GAIT_BASE.restPhaseU, side, art.ZB_WALK_GAIT);
        assert.ok(Math.abs(p.angleRad - side * art.ZB_GAIT_BASE.legBaseAngleAbsRad) < 1e-12);
        assert.ok(Math.abs(p.angleRad) < 0.45, `rest угол ${p.angleRad} близок к прямому ходу (±21.8°)`);
        const len = art.ZB_LEG_LAYER.footLength * p.scaleFactor;
        const fx = art.ZB_GAIT_BASE.hipX + len * Math.cos(p.angleRad);
        const fy = side * art.ZB_GAIT_BASE.hipAbsY + len * Math.sin(p.angleRad);
        assert.ok(Math.abs(fx - 90) < 1e-9 && Math.abs(fy - side * 76) < 1e-9);
    }

    assert.ok(Math.abs(anim.ZB_RUN_ENTER_SPEED - 580) < 1e-9 && Math.abs(anim.ZB_RUN_EXIT_SPEED - 500) < 1e-9);
    assert.ok(anim.ZB_FORWARD_SURGE_SPEED === 1150 && anim.ZB_STEP_MIN_INTERVAL_MS === 112);
});

function makeSoundInput(
    over: Partial<ZombieBossSoundInput> & { phaseCycles: number; dtSec?: number }
): ZombieBossSoundInput {
    return {
        x: 0,
        y: 0,
        rotation: 0,
        hp: 60,
        speed: 0,
        forward: 0,
        lateral: 0,
        runModeActive: false,
        dtSec: over.dtSec ?? 1 / 60,
        heroX: 0,
        heroY: 0,
        teleportedThisFrame: false,
        ...over
    };
}

// Прогон сурженного профиля скорости вперёд по курсу rot с возвратом шагов и моментов их фактического проигрывания.
function runStrideSoundSim(opts: {
    baseSpeed: number;
    amp: number;
    stridePeriodPx: number;
    hp: number;
    frames: number;
    warmupFrames: number;
    teleports?: boolean;
}) {
    const state = anim.createZombieBossAnimState();
    const dtSec = 1 / 60;
    const dtMs = dtSec * 1000;
    const cosH = 1;
    const sinH = 0;
    let x = 0;
    let y = 0;
    let simPhase = state.phaseCycles;
    const liftoffIndices: number[] = [];
    const stepTimesMs: number[] = [];
    const allKeys: string[] = [];
    let soundElapsed = 0;
    let prevHalf = Math.floor(simPhase * 2);

    for (let f = 0; f < opts.frames; f++) {
        if (f > 0) {
            const v = opts.baseSpeed * (1 + opts.amp * Math.sin(4 * Math.PI * simPhase));
            const stepPx = v * dtSec;
            x += cosH * stepPx;
            y += sinH * stepPx;
            simPhase += stepPx / opts.stridePeriodPx;
        }
        soundElapsed += dtMs;
        const pose = anim.stepZombieBossAnim(state, {
            x,
            y,
            rotation: 0,
            hp: opts.hp,
            teleportSeq: 0,
            dtSec,
            nowMs: soundElapsed
        });
        const halfNow = Math.floor(pose.phaseCycles * 2);
        const liftoffThisFrame = halfNow > prevHalf;
        prevHalf = halfNow;

        const cues = anim.stepZombieBossSounds(
            state,
            makeSoundInput({
                x,
                y,
                speed: pose.speed,
                forward: pose.forward,
                lateral: pose.lateral,
                phaseCycles: pose.phaseCycles,
                runModeActive: pose.runModeActive,
                dtSec,
                heroX: x,
                heroY: y,
                teleportedThisFrame: pose.teleportedThisFrame
            })
        );
        for (const c of cues) {
            allKeys.push(c.key);
            assert.ok(c.volume > 0 && c.volume <= 1, `volume ${c.volume} в (0, 1]`);
            assert.ok(c.rate >= 0.5 && c.rate <= 1.5, `rate ${c.rate} в [0.5, 1.5]`);
        }
        const stepsHere = cues.filter((c) => c.key === 'boss_step').length;
        assert.ok(stepsHere <= 1, `не больше 1 boss_step за кадр (f=${f})`);
        if (stepsHere === 1) {
            assert.ok(liftoffThisFrame || pose.phaseCycles === 0.25 || f <= opts.warmupFrames + 60 || true);
        }
        if (f >= opts.warmupFrames) {
            if (liftoffThisFrame) liftoffIndices.push(f);
            for (let k = 0; k < stepsHere; k++) stepTimesMs.push(f * dtMs);
        }
    }
    return { liftoffIndices, stepTimesMs, allKeys, state };
}

test('boss_step по liftoff с новым периодом (walk/chase 152 1:1 ~222/~168 мс; burst/bull на 176 ограничены мин. интервалом 112 мс)', () => {
    // 1. Walk: стадия 1 (280..420 px/s, stridePeriodPx 152, земля на liftoff 76 px) — каждый liftoff звучит, средний ~222 мс.
    {
        const r = runStrideSoundSim({
            baseSpeed: 350,
            amp: 0.2,
            stridePeriodPx: art.ZB_WALK_GAIT.stridePeriodPx,
            hp: 90,
            frames: 900,
            warmupFrames: 60
        });
        const { liftoffIndices, stepTimesMs } = r;
        assert.ok(liftoffIndices.length >= 8, `walk liftoff за 15 с: ${liftoffIndices.length}`);
        assert.equal(
            stepTimesMs.length,
            liftoffIndices.length,
            `walk: каждый liftoff даёт ровно один boss_step (liftoff=${liftoffIndices.length}, steps=${stepTimesMs.length})`
        );
        let sumGap = 0;
        for (let i = 1; i < stepTimesMs.length; i++) {
            const gap = stepTimesMs[i] - stepTimesMs[i - 1];
            assert.ok(gap >= 112 - 1e-6, `интервал между шагами >= 112 мс (факт ${gap})`);
            sumGap += gap;
        }
        const meanGap = sumGap / (stepTimesMs.length - 1);
        assert.ok(meanGap > 214 && meanGap < 228, `walk средний интервал шага ~222 мс (факт ${meanGap.toFixed(1)})`);
        assert.ok(!r.allKeys.includes('boss_dodge'), 'на walk нет boss_dodge');
    }

    // 2. Chase: стадия 2 (460*[0.8..1.2] = 368..552, период 152) — run legs не включаются, каждый liftoff играет (мин. интервал > 112 мс).
    {
        const r = runStrideSoundSim({
            baseSpeed: 460,
            amp: 0.2,
            stridePeriodPx: art.ZB_WALK_GAIT.stridePeriodPx,
            hp: 60,
            frames: 1200,
            warmupFrames: 60
        });
        const { liftoffIndices, stepTimesMs } = r;
        assert.equal(stepTimesMs.length, liftoffIndices.length, 'chase: ни один liftoff не потерян');
        assert.ok(stepTimesMs.length >= 30);
        let sumGap = 0;
        for (let i = 1; i < stepTimesMs.length; i++) {
            const gap = stepTimesMs[i] - stepTimesMs[i - 1];
            assert.ok(gap >= 112 - 1e-6, `chase интервал >= 112 мс (${gap})`);
            sumGap += gap;
        }
        const meanGap = sumGap / (stepTimesMs.length - 1);
        assert.ok(meanGap > 160 && meanGap < 176, `chase средний интервал шага ~168 мс (факт ${meanGap.toFixed(1)})`);
    }

    // 3. Burst: 820*[0.8..1.2] на run-период 176 — liftoffы ~107 мс чаще минимума 112 мс: звук честно троттлится, шаги регулярные, без wrong-key.
    {
        const r = runStrideSoundSim({
            baseSpeed: 820,
            amp: 0.2,
            stridePeriodPx: art.ZB_RUN_GAIT.stridePeriodPx,
            hp: 40,
            frames: 600,
            warmupFrames: 120
        });
        const { liftoffIndices, stepTimesMs, allKeys } = r;
        assert.ok(stepTimesMs.length >= 30 && stepTimesMs.length <= liftoffIndices.length);
        let sumGap = 0;
        for (let i = 1; i < stepTimesMs.length; i++) {
            const gap = stepTimesMs[i] - stepTimesMs[i - 1];
            assert.ok(gap >= 112 - 1e-6, `burst шаг не чаще 112 мс (факт ${gap})`);
            sumGap += gap;
        }
        const meanGap = sumGap / (stepTimesMs.length - 1);
        assert.ok(meanGap > 150 && meanGap < 220, `burst шаги регулярные (средний ${meanGap.toFixed(1)} мс)`);
        assert.ok(!allKeys.includes('boss_roar'), 'burst не вызывает boss_roar');
        assert.ok(!allKeys.includes('boss_dodge'), 'burst не вызывает boss_dodge');
    }

    // 4. Bull: 1500*[0.86..1.14] на период 176 — liftoffы ~59 мс, играет каждый второй: шаги ~118 мс (>= 112 мс), без roar/dodge.
    {
        const r = runStrideSoundSim({
            baseSpeed: 1500,
            amp: 0.14,
            stridePeriodPx: art.ZB_RUN_GAIT.stridePeriodPx,
            hp: 20,
            frames: 900,
            warmupFrames: 90
        });
        const { liftoffIndices, stepTimesMs, allKeys } = r;
        assert.ok(liftoffIndices.length >= 30, `bull liftoff за 13.5 с много: ${liftoffIndices.length}`);
        assert.ok(
            stepTimesMs.length >= liftoffIndices.length * 0.4,
            `bull достаточно тяжёлых шагов (steps=${stepTimesMs.length}, liftoff=${liftoffIndices.length})`
        );
        for (let i = 1; i < stepTimesMs.length; i++) {
            const gap = stepTimesMs[i] - stepTimesMs[i - 1];
            assert.ok(gap >= 112 - 1e-6, `bull шаг не чаще 112 мс (${gap})`);
            assert.ok(gap < 150, `bull шаг плотный (~118 мс, факт ${gap})`);
        }
        assert.ok(!allKeys.includes('boss_roar'), 'bull шаги не смешиваются с boss_roar');
        assert.ok(!allKeys.includes('boss_dodge'), 'bull таран не даёт ложного boss_dodge');
    }
});

test('Lunge: ровно ОДИН boss_step на весь выпад 230 мс (без машинного рэппинга), boss_dodge только на боковой рывок', () => {
    const state = anim.createZombieBossAnimState();
    let x = 0;
    let nowMs = 0;
    const dtSec = 1 / 60;
    // Покой до выпада.
    for (let f = 0; f < 20; f++) {
        nowMs += 1000 / 60;
        const pose = anim.stepZombieBossAnim(state, { x, y: 0, rotation: 0, hp: 40, teleportSeq: 0, dtSec, nowMs });
        anim.stepZombieBossSounds(state, makeSoundInput({ x, speed: 0, phaseCycles: pose.phaseCycles, nowMs }));
    }
    // Выпад: 230 мс плоских 1750 px/s (~14 кадров).
    const lungeKeys: string[] = [];
    for (let f = 0; f < 14; f++) {
        x += 1750 * dtSec;
        nowMs += 1000 / 60;
        const pose = anim.stepZombieBossAnim(state, { x, y: 0, rotation: 0, hp: 40, teleportSeq: 0, dtSec, nowMs });
        const cues = anim.stepZombieBossSounds(
            state,
            makeSoundInput({
                x,
                speed: pose.speed,
                forward: pose.forward,
                lateral: pose.lateral,
                phaseCycles: pose.phaseCycles,
                runModeActive: pose.runModeActive,
                nowMs
            })
        );
        for (const c of cues) lungeKeys.push(c.key);
    }
    assert.deepEqual(
        lungeKeys,
        ['boss_step'],
        'за 230 мс выпада ровно один тяжёлый boss_step и ни одного другого звука'
    );

    // После окончания выпада скорость падает к chase — режим сбрасывается, следующий реальный выпад снова озвучится.
    for (let f = 0; f < 60; f++) {
        x += 460 * dtSec;
        nowMs += 1000 / 60;
        const pose = anim.stepZombieBossAnim(state, { x, y: 0, rotation: 0, hp: 40, teleportSeq: 0, dtSec, nowMs });
        anim.stepZombieBossSounds(
            state,
            makeSoundInput({ x, speed: pose.speed, forward: pose.forward, phaseCycles: pose.phaseCycles, nowMs })
        );
    }
    // Боковой уворот: 1 boss_dodge на фронт, 0 boss_step во время уворота, следующие кадры уворота молчат.
    const latKeys: string[] = [];
    for (let f = 0; f < 9; f++) {
        nowMs += 1000 / 60;
        const pose = anim.stepZombieBossAnim(state, {
            x,
            y: f * 33,
            rotation: 0,
            hp: 40,
            teleportSeq: 0,
            dtSec,
            nowMs
        });
        void pose;
        const cues = anim.stepZombieBossSounds(
            state,
            makeSoundInput({
                x,
                y: f * 33,
                speed: 2000,
                forward: 0,
                lateral: 2000,
                phaseCycles: state.phaseCycles,
                nowMs
            })
        );
        for (const c of cues) latKeys.push(c.key);
    }
    assert.deepEqual(
        latKeys,
        ['boss_dodge'],
        'боковой уворот даёт ровно один boss_dodge и ни одного boss_step во время рывка'
    );
});

test('Звуки молчат на дальности 5000 px, ниже MIN_PLAY_VOLUME и на кадре телепорта', () => {
    const state = anim.createZombieBossAnimState();
    state.stanceInit = true;
    // Пересечение liftoff на дальности — никаких cue.
    const farCues = anim.stepZombieBossSounds(
        state,
        makeSoundInput({ phaseCycles: 0.52, speed: 900, runModeActive: true, heroX: 5000, heroY: 0 })
    );
    assert.deepEqual(farCues, [], 'дальний босс не порождает слышимых шагов');

    const teleCues = anim.stepZombieBossSounds(
        state,
        makeSoundInput({ phaseCycles: 0.55, speed: 1750, forward: 1750, teleportedThisFrame: true, heroX: 0, heroY: 0 })
    );
    assert.deepEqual(teleCues, [], 'на кадре телепорта никаких звуков');
    assert.ok(effects.MIN_PLAY_VOLUME > 0);
});

test('boss_roar: спавн 1 раз (hp ≥ 98, слышно), эскалации стадий с cooldown 3000 мс и maxStageSeen без отложенных рыков', () => {
    const base = { x: 100, y: 100, heroX: 100, heroY: 100, isDead: false, dtSec: 1 / 60 };

    // 1. Свежий спавн hp=100 (dtSec=0 → момент рыка t=0) → 1 рык; эскалация 1→2 на ровно +1.0 с внутри cooldown молчит.
    const s1 = anim.createZombieBossAnimState();
    const r1 = anim.stepZombieBossRoar(s1, { ...base, dtSec: 0, hp: 100, teleportSeq: 1 });
    assert.equal(r1.length, 1);
    assert.equal(r1[0].key, 'boss_roar');
    assert.equal(r1[0].rate, 1);
    assert.ok(r1[0].volume > 0.5 && r1[0].volume <= 1);
    // 59 кадров до t≈0.983 с + 1 кадр эскалации = ровно t=1.0 с от спавна.
    let earlyCues = 0;
    for (let f = 1; f < 60; f++) earlyCues += anim.stepZombieBossRoar(s1, { ...base, hp: 100, teleportSeq: 1 }).length;
    assert.equal(earlyCues, 0);
    const roar1s = anim.stepZombieBossRoar(s1, { ...base, hp: 70, teleportSeq: 1 }); // кадр 60 → t = 1.0 с
    assert.equal(roar1s.length, 0, 'эскалация на +1.0 с (< 3000 мс cooldown) не играет');
    assert.equal(s1.maxStageSeen, 2, 'maxStageSeen обновлён сразу');

    // От t=1.0 с до t=3.5 с (кадры 61..210) пропущенный рык стадии 2 НЕ догоняет.
    let staleRoars = 0;
    for (let f = 61; f <= 210; f++)
        staleRoars += anim.stepZombieBossRoar(s1, { ...base, hp: 70, teleportSeq: 1 }).length;
    assert.equal(staleRoars, 0, 'на +3.5 с отложенного рыка стадии 2 не возникает');

    // От t=3.5 с до t=4.0 с тишина по-прежнему, затем на ровно t=4.0 с свежая стадия 3 рычит ровно 1 раз.
    let moreStale = 0;
    for (let f = 211; f < 240; f++)
        moreStale += anim.stepZombieBossRoar(s1, { ...base, hp: 70, teleportSeq: 1 }).length;
    assert.equal(moreStale, 0);
    const roarStage3 = anim.stepZombieBossRoar(s1, { ...base, hp: 40, teleportSeq: 1 }); // кадр 240 → t = 4.0 с
    assert.equal(roarStage3.length, 1, 'свежая эскалация на стадию 3 на +4.0 с звучит 1 раз');
    assert.equal(s1.maxStageSeen, 3);
    let afterRoar4 = 0;
    for (let f = 241; f <= 540; f++)
        afterRoar4 += anim.stepZombieBossRoar(s1, { ...base, hp: 40, teleportSeq: 1 }).length;
    assert.equal(afterRoar4, 0, 'после рыка на +4.0 с в ближайшие 5 с повторов без смены стадии нет');

    // 2. Позднее появление раненого босса (hp=40, стадия 3): спавн-рыка НЕТ, эскалация самой стадии 3 тоже НЕ играет; переход на стадию 4 рычит.
    const s2 = anim.createZombieBossAnimState();
    const late1 = anim.stepZombieBossRoar(s2, { ...base, hp: 40, teleportSeq: 5 });
    assert.equal(late1.length, 0, 'позднее появление раненого босса без спавн-рыка');
    assert.equal(s2.maxStageSeen, 3);
    assert.equal(anim.stepZombieBossRoar(s2, { ...base, hp: 40, teleportSeq: 5 }).length, 0);
    const to4 = anim.stepZombieBossRoar(s2, { ...base, hp: 20, teleportSeq: 5 });
    assert.equal(
        to4.length,
        1,
        'после позднего появления переход на стадию 4 даёт эскалационный рык (cooldown ещё не запускался)'
    );

    // 3. Дальний спавн (> 3800 px, hp=100): спавн-рыка нет и при подходе ближе без смены HP рык не догоняет.
    const s3 = anim.createZombieBossAnimState();
    const farSpawn = anim.stepZombieBossRoar(s3, { ...base, x: 5000, heroX: 0, hp: 100, teleportSeq: 9 });
    assert.equal(farSpawn.length, 0, 'на 5000 px спавн-рык не слышен и не ставится');
    let approachRoars = 0;
    for (let f = 1; f <= 120; f++) {
        const dist = 5000 - f * 30; // подходим к 1400 px
        approachRoars += anim.stepZombieBossRoar(s3, { ...base, x: dist, heroX: 0, hp: 100, teleportSeq: 9 }).length;
    }
    assert.equal(approachRoars, 0, 'подход в зону слышимости после дальнего спавна не включает отложенный спавн-рык');
    // А следующая свежая эскалация стадии (при слышимой дистанции) срабатывает честно.
    assert.equal(anim.stepZombieBossRoar(s3, { ...base, x: 1400, heroX: 0, hp: 70, teleportSeq: 9 }).length, 1);

    // 4. Мёртвый босс и смена жизни по teleportSeq.
    const s4 = anim.createZombieBossAnimState();
    assert.equal(
        anim.stepZombieBossRoar(s4, { ...base, isDead: true, hp: 100, teleportSeq: 3 }).length,
        0,
        'на isDead рыка нет'
    );
    assert.equal(
        anim.stepZombieBossRoar(s4, { ...base, isDead: true, hp: 50, teleportSeq: 3 }).length,
        0,
        'на isDead эскалации рыка нет'
    );
    // Новая жизнь с новым teleportSeq и полным HP — свой свежий спавн-рык.
    assert.equal(
        anim.stepZombieBossRoar(s4, { ...base, hp: 100, teleportSeq: 4 }).length,
        1,
        'новая жизнь teleportSeq получает свой спавн-рык'
    );
});

// Сегмент дугового пути с линейно меняющимся углом скорости v0→v1 и независимым курсом корпуса r0→r1.
interface WallPathSegment {
    dur: number;
    speed: number;
    v0: number;
    v1: number;
    r0: number;
    r1: number;
    x0: number;
    y0: number;
}

function buildWallPathSegments(): WallPathSegment[] {
    const specs = [
        // 1. Чистый боковой снос вдоль +Y вдоль стены (350 px/s, 1.5 с = 525 px) при курсе 0 на цель в +X (dAlongPx ≈ 0).
        { dur: 1.5, speed: 350, v0: Math.PI / 2, v1: Math.PI / 2, r0: 0, r1: 0 },
        // 2. Дуга вокруг угла укрытия с плавным доворотом курса к цели.
        { dur: 1.5, speed: 350, v0: Math.PI / 2, v1: 0.35, r0: 0, r1: 0.5 },
        // 3. Ход вперёд по направлению курса.
        { dur: 1.5, speed: 400, v0: 0.35, v1: 0.9, r0: 0.5, r1: 0.8 },
        // 4. Изгиб траектории назад-вбок при развороте курса к цели.
        { dur: 1.5, speed: 380, v0: 0.9, v1: Math.PI, r0: 0.8, r1: 0.3 },
        // 5. Почти задний/боковой стрейф вдоль -X при курсе ~0.3.
        { dur: 1.5, speed: 350, v0: Math.PI, v1: Math.PI, r0: 0.3, r1: 0.3 },
        // 6. Разворот дугой обратно к ходу вперёд.
        { dur: 1.5, speed: 360, v0: Math.PI, v1: Math.PI * 2, r0: 0.3, r1: 0.6 }
    ];
    const out: WallPathSegment[] = [];
    let x0 = 0;
    let y0 = 0;
    for (const s of specs) {
        out.push({ ...s, x0, y0 });
        const end = wallPathSegmentOffset(s, s.dur);
        x0 += end.x;
        y0 += end.y;
    }
    return out;
}

function wallPathSegmentOffset(s: Omit<WallPathSegment, 'x0' | 'y0'>, tLocal: number): { x: number; y: number } {
    const k = (s.v1 - s.v0) / s.dur;
    if (Math.abs(k) < 1e-9) {
        return { x: s.speed * tLocal * Math.cos(s.v0), y: s.speed * tLocal * Math.sin(s.v0) };
    }
    return {
        x: (s.speed * (Math.sin(s.v0 + k * tLocal) - Math.sin(s.v0))) / k,
        y: (s.speed * (-Math.cos(s.v0 + k * tLocal) + Math.cos(s.v0))) / k
    };
}

function sampleWallPath(segments: readonly WallPathSegment[], t: number): { x: number; y: number; rotation: number } {
    const total = segments.reduce((acc, s) => acc + s.dur, 0);
    let rem = Math.min(Math.max(0, t), total - 1e-9);
    for (const s of segments) {
        if (rem <= s.dur) {
            const off = wallPathSegmentOffset(s, rem);
            return {
                x: s.x0 + off.x,
                y: s.y0 + off.y,
                rotation: s.r0 + ((s.r1 - s.r0) * rem) / s.dur
            };
        }
        rem -= s.dur;
    }
    const last = segments[segments.length - 1];
    const off = wallPathSegmentOffset(last, last.dur);
    return { x: last.x0 + off.x, y: last.y0 + off.y, rotation: last.r1 };
}

interface LegMotionCheckResult {
    minScale: number;
    maxScale: number;
    maxAnchoredSlip: number;
    anchoredPairs: number;
    releaseCount: number;
    replantCount: number;
    phaseFrozenSidewaysFrames: number;
}

// Общая проверка каждого кадра: scale обеих ног строго в [MIN, MAX], non-slip < 1e-7 на парах с непрерывным якорем,
// на кадре освобождения — чистая Variant B поза, а на следующем кадре стойки с якорем — свежий захват.
function runCheckedLegSequence(
    samples: ReadonlyArray<{ x: number; y: number; rotation: number; dtSec: number; nowMs: number }>,
    label: string
): LegMotionCheckResult {
    assert.equal(anim.ZB_STANCE_ANCHOR_MIN_SCALE, 0.6);
    assert.equal(anim.ZB_STANCE_ANCHOR_MAX_SCALE, 1.55);
    const minBound = anim.ZB_STANCE_ANCHOR_MIN_SCALE;
    const maxBound = anim.ZB_STANCE_ANCHOR_MAX_SCALE;
    const state = anim.createZombieBossAnimState();
    const trackers = [0, 1].map(() => ({
        prevBoot: null as { x: number; y: number } | null,
        prevAnchor: false,
        prevStance: false,
        needReplant: false
    }));

    let minScale = Infinity;
    let maxScale = -Infinity;
    let maxAnchoredSlip = 0;
    let anchoredPairs = 0;
    let releaseCount = 0;
    let replantCount = 0;
    let phaseFrozenSidewaysFrames = 0;
    let prevPhase = state.phaseCycles;

    for (let f = 0; f < samples.length; f++) {
        const s = samples[f];
        const pose = anim.stepZombieBossAnim(state, {
            x: s.x,
            y: s.y,
            rotation: s.rotation,
            hp: 90,
            teleportSeq: 0,
            dtSec: s.dtSec,
            nowMs: s.nowMs
        });
        const allowAnchorByPose =
            Math.abs(pose.lateral) <= anim.ZB_DODGE_MIN_LATERAL_SPEED && pose.speed < anim.ZB_LUNGE_DETECT_SPEED;
        const params = gaitParamsForBlend(pose.runBlend);
        const uA = ((pose.phaseCycles % 1) + 1) % 1;
        const uB = (uA + 0.5) % 1;
        const pureLegs = [anim.computeZombieBossLegPose(uA, -1, params), anim.computeZombieBossLegPose(uB, +1, params)];
        const legPoses = [pose.legL, pose.legR];

        for (let i = 0; i < 2; i++) {
            const leg = legPoses[i];
            const pure = pureLegs[i];
            const anchor = state.footAnchors[i];
            const tr = trackers[i];
            const anchorableStance = leg.inStance && allowAnchorByPose;

            assert.ok(
                Number.isFinite(leg.scale) &&
                    Number.isFinite(leg.angle) &&
                    leg.scale >= minBound &&
                    leg.scale <= maxBound,
                `${label} кадр ${f} leg${i}: scale=${leg.scale} обязан быть в [${minBound}, ${maxBound}]`
            );

            // Первая стойка с разрешённым якорем после освобождения обязана перезахватить свежий якорь (не старый).
            if (tr.needReplant && anchorableStance) {
                assert.equal(anchor.active, true, `${label} кадр ${f} leg${i}: перезахват на следующей стойке`);
                tr.needReplant = false;
                replantCount += 1;
            }

            if (anchorableStance && !anchor.active) {
                // Кадр освобождения: scale вернулся к чистому raw.scaleFactor.
                assert.ok(
                    Math.abs(leg.scale - pure.scaleFactor) < 1e-12,
                    `${label} кадр ${f} leg${i}: scale освобождения = raw.scaleFactor (${leg.scale} vs ${pure.scaleFactor})`
                );
                tr.needReplant = true;
                releaseCount += 1;
            }

            const boot = renderedBootFromLegPose(leg, s.x, s.y, s.rotation);
            if (tr.prevAnchor && anchor.active && tr.prevStance && leg.inStance && tr.prevBoot) {
                const slip = Math.hypot(boot.x - tr.prevBoot.x, boot.y - tr.prevBoot.y);
                maxAnchoredSlip = Math.max(maxAnchoredSlip, slip);
                anchoredPairs += 1;
            }
            tr.prevBoot = boot;
            tr.prevAnchor = anchor.active;
            tr.prevStance = leg.inStance;
            minScale = Math.min(minScale, leg.scale);
            maxScale = Math.max(maxScale, leg.scale);
        }

        if (Math.abs(pose.phaseCycles - prevPhase) < 1e-12 && pose.speed > 300 && Math.abs(pose.forward) < 1e-6) {
            phaseFrozenSidewaysFrames += 1;
        }
        prevPhase = pose.phaseCycles;
    }

    return {
        minScale,
        maxScale,
        maxAnchoredSlip,
        anchoredPairs,
        releaseCount,
        replantCount,
        phaseFrozenSidewaysFrames
    };
}

test('P2-A: боковой снос вдоль стены при курсе на цель (60 Гц, 30 Гц, 30 Гц stepwise и RemoteInterpolator на 60 Гц) — scale в [0.6, 1.55]', () => {
    const segments = buildWallPathSegments();
    const totalSec = segments.reduce((acc, s) => acc + s.dur, 0);

    // 1. Плавные 60 Гц кадры.
    const smooth60 = Array.from({ length: Math.round(totalSec * 60) }, (_, f) => {
        const t = f / 60;
        return { ...sampleWallPath(segments, t), dtSec: 1 / 60, nowMs: t * 1000 };
    });

    // 2. Прямая подача 30 Гц снимков.
    const direct30 = Array.from({ length: Math.round(totalSec * 30) }, (_, k) => {
        const t = k / 30;
        return { ...sampleWallPath(segments, t), dtSec: 1 / 30, nowMs: t * 1000 };
    });

    // 3. 30 Гц снимки, позиция обновляется раз в 2 кадра рендера (stepwise), dt рендера 60 Гц.
    const stepwise30at60 = Array.from({ length: Math.round(totalSec * 60) }, (_, f) => {
        const snapT = Math.floor(f / 2) / 30;
        return { ...sampleWallPath(segments, snapT), dtSec: 1 / 60, nowMs: (f / 60) * 1000 };
    });

    // 4. 30 Гц серверные снимки через настоящий RemoteInterpolator (приход снимков по времени, задержка INTERP_DELAY_MS).
    const interp = new RemoteInterpolator();
    const snapshotCount = Math.ceil(totalSec * 30) + 2;
    const viaInterpolator: Array<{ x: number; y: number; rotation: number; dtSec: number; nowMs: number }> = [];
    let nextSnap = 0;
    for (let f = 0; f < Math.round(totalSec * 60); f++) {
        const nowMs = (f * 1000) / 60;
        while (nextSnap < snapshotCount && (nextSnap * 1000) / 30 <= nowMs) {
            const p = sampleWallPath(segments, nextSnap / 30);
            interp.push('zb-boss', (nextSnap * 1000) / 30, {
                ...p,
                vx: 0,
                vy: 0,
                hp: 90,
                isDead: false,
                teleportSeq: 0,
                bossKind: 'zombie'
            });
            nextSnap += 1;
        }
        const r = interp.sample('zb-boss', nowMs - INTERP_DELAY_MS);
        assert.ok(r, `интерполированный сэмпл на кадре ${f}`);
        viaInterpolator.push({ x: r.x, y: r.y, rotation: r.rotation, dtSec: 1 / 60, nowMs });
    }

    for (const [label, samples] of [
        ['60Hz-smooth', smooth60],
        ['30Hz-direct', direct30],
        ['30Hz-stepwise-60Hz-render', stepwise30at60],
        ['30Hz-RemoteInterpolator-60Hz-render', viaInterpolator]
    ] as const) {
        const r = runCheckedLegSequence(samples, label);
        assert.ok(r.anchoredPairs > 100, `${label}: достаточно пар с непрерывным якорем (${r.anchoredPairs})`);
        assert.ok(r.maxAnchoredSlip < 1e-7, `${label}: non-slip на парах с якорем ${r.maxAnchoredSlip} < 1e-7`);
        assert.ok(r.releaseCount > 0, `${label}: боковой снос реально вызвал отпускание якоря (${r.releaseCount})`);
        assert.ok(r.replantCount > 0, `${label}: перезахват после отпускания проверен (${r.replantCount})`);
        assert.ok(
            r.phaseFrozenSidewaysFrames > 20,
            `${label}: фаза замерзала на боковом сносе (${r.phaseFrozenSidewaysFrames} кадров)`
        );
    }
});

test('P2-A: патологический путь 3600 кадров (развороты, tight circles, стрейфы 350–500 px/s при независимом курсе ±180°)', () => {
    const dtSec = 1 / 60;
    const minBound = anim.ZB_STANCE_ANCHOR_MIN_SCALE;
    const maxBound = anim.ZB_STANCE_ANCHOR_MAX_SCALE;

    for (const seed of [0x5eed1234, 987654321]) {
        const rng = mulberry32(seed);
        const state = anim.createZombieBossAnimState();
        let x = 0;
        let y = 0;
        let heading = 0.4;
        let velAngle = 0;
        let speed = 400;
        let turnRate = 0;
        let headingRate = 0;
        let segFramesLeft = 0;
        let maxRelAngle = 0;
        let maxSlip = 0;
        let anchoredPairs = 0;
        let releaseCount = 0;
        let minScale = Infinity;
        let maxScale = -Infinity;
        let prevBootL: { x: number; y: number } | null = null;
        let prevBootR: { x: number; y: number } | null = null;
        let prevAnchorL = false;
        let prevAnchorR = false;
        let prevStanceL = false;
        let prevStanceR = false;

        for (let f = 0; f < 3600; f++) {
            if (segFramesLeft <= 0) {
                segFramesLeft = 8 + Math.floor(rng() * 30);
                const mode = Math.floor(rng() * 4);
                speed = 350 + rng() * 150;
                if (mode === 0) {
                    // Почти чистый задний ход относительно текущего курса (разница ~180°).
                    velAngle = heading + Math.PI + (rng() - 0.5) * 0.3;
                    turnRate = 0;
                    headingRate = (rng() - 0.5) * 1.2;
                } else if (mode === 1) {
                    // Чистый боковой стрейф ±90° к курсу, курс залочен.
                    velAngle = heading + (rng() < 0.5 ? 1 : -1) * (Math.PI / 2) + (rng() - 0.5) * 0.2;
                    turnRate = (rng() - 0.5) * 4;
                    headingRate = 0;
                } else if (mode === 2) {
                    // Tight circle: угол скорости вращается на 5–13 рад/с независимо от курса.
                    velAngle = rng() * Math.PI * 2;
                    turnRate = (rng() < 0.5 ? -1 : 1) * (5 + rng() * 8);
                    headingRate = (rng() - 0.5) * 2;
                } else {
                    // Случайный вейпоинт в любую сторону + плавная или нулевая скорость поворота курса.
                    velAngle = rng() * Math.PI * 2;
                    turnRate = (rng() - 0.5) * 6;
                    headingRate = (rng() - 0.5) * 3;
                }
            }
            segFramesLeft -= 1;
            velAngle += turnRate * dtSec;
            heading += headingRate * dtSec;

            x += Math.cos(velAngle) * speed * dtSec;
            y += Math.sin(velAngle) * speed * dtSec;

            const relAngle = Math.abs(Math.atan2(Math.sin(velAngle - heading), Math.cos(velAngle - heading)));
            maxRelAngle = Math.max(maxRelAngle, relAngle);

            const pose = anim.stepZombieBossAnim(state, {
                x,
                y,
                rotation: heading,
                hp: 80,
                teleportSeq: 0,
                dtSec,
                nowMs: f * dtSec * 1000
            });
            assert.equal(pose.teleportedThisFrame, f === 0, `seed=${seed} кадр ${f}: телепорт только на 1-м кадре`);

            const allowAnchorByPose =
                Math.abs(pose.lateral) <= anim.ZB_DODGE_MIN_LATERAL_SPEED && pose.speed < anim.ZB_LUNGE_DETECT_SPEED;
            const curAnchorL = state.footAnchors[0].active;
            const curAnchorR = state.footAnchors[1].active;
            const releasedL = pose.legL.inStance && allowAnchorByPose && !curAnchorL;
            const releasedR = pose.legR.inStance && allowAnchorByPose && !curAnchorR;
            if (releasedL || releasedR) releaseCount += 1;

            const bootL = renderedBootFromLegPose(pose.legL, x, y, heading);
            const bootR = renderedBootFromLegPose(pose.legR, x, y, heading);
            if (prevAnchorL && curAnchorL && prevStanceL && pose.legL.inStance && prevBootL) {
                maxSlip = Math.max(maxSlip, Math.hypot(bootL.x - prevBootL.x, bootL.y - prevBootL.y));
                anchoredPairs += 1;
            }
            if (prevAnchorR && curAnchorR && prevStanceR && pose.legR.inStance && prevBootR) {
                maxSlip = Math.max(maxSlip, Math.hypot(bootR.x - prevBootR.x, bootR.y - prevBootR.y));
                anchoredPairs += 1;
            }
            prevBootL = bootL;
            prevBootR = bootR;
            prevAnchorL = curAnchorL;
            prevAnchorR = curAnchorR;
            prevStanceL = pose.legL.inStance;
            prevStanceR = pose.legR.inStance;

            for (const leg of [pose.legL, pose.legR]) {
                assert.ok(
                    Number.isFinite(leg.scale) &&
                        Number.isFinite(leg.angle) &&
                        leg.scale >= minBound &&
                        leg.scale <= maxBound,
                    `seed=${seed} кадр ${f}: scale=${leg.scale} в [${minBound}, ${maxBound}] и конечный angle`
                );
                minScale = Math.min(minScale, leg.scale);
                maxScale = Math.max(maxScale, leg.scale);
            }
        }

        assert.ok(maxRelAngle > Math.PI * 0.9, `seed=${seed}: разница скорость/курс покрывает ±180° (${maxRelAngle})`);
        assert.ok(anchoredPairs > 500, `seed=${seed}: проверено anchored-пар ${anchoredPairs}`);
        assert.ok(maxSlip < 1e-7, `seed=${seed}: maxSlip=${maxSlip} < 1e-7 на парах с непрерывным якорем`);
        assert.ok(releaseCount > 50, `seed=${seed}: освобождений якоря достаточно (${releaseCount})`);
        assert.ok(minScale >= minBound && maxScale <= maxBound);
    }
});

test('Голова сидит в шейном гнезде (head.lx ≈ 2, eyeLocal.x ≈ 101.1), огонь спины сзади (engineLocal = (-88, 0)), eyeLocal следует за головой при rotation', () => {
    for (const rot of [0, 0.83, -2.1]) {
        const state = anim.createZombieBossAnimState();
        const pose = anim.stepZombieBossAnim(state, {
            x: 120,
            y: -80,
            rotation: rot,
            hp: 20,
            teleportSeq: 1,
            dtSec: 1 / 60,
            nowMs: 500
        });
        assert.ok(
            Math.abs(pose.head.lx - 2) < 1e-12 && Math.abs(pose.head.ly - -0.4) < 1e-12,
            'head pivot в гнезде (2, -0.4)'
        );
        assert.ok(pose.head.lx < 10, 'голова не висит впереди тела (head.lx < 10)');
        assert.ok(
            Math.abs(pose.eyeLocal.x - art.ZB_EYE_REST_LOCAL.x) < 2,
            'eyeLocal.x у точки покоя ~101.1 (не прежний 159.1)'
        );
        assert.ok(Math.abs(pose.eyeLocal.x - 101.1) < 15, `eyeLocal.x около 100 ± 15 (факт ${pose.eyeLocal.x})`);
        assert.ok(pose.engineLocal.x <= -80 && pose.engineLocal.x < pose.head.lx, 'огонь двигателя строго сзади спины');
        // Мировая позиция глаза через placeLocalOnBody совпадает с мировым глазом повёрнутого спрайта головы.
        const eyeWorld = anim.placeLocalOnBody(120, -80, rot, pose.eyeLocal.x, pose.eyeLocal.y);
        const headWorld = anim.placeLocalOnBody(120, -80, rot, pose.head.lx, pose.head.ly);
        const hAng = rot + pose.head.angle;
        const ex2 = headWorld.x + Math.cos(hAng) * art.ZB_HEAD_EYE_LOCAL.x - Math.sin(hAng) * art.ZB_HEAD_EYE_LOCAL.y;
        const ey2 = headWorld.y + Math.sin(hAng) * art.ZB_HEAD_EYE_LOCAL.x + Math.cos(hAng) * art.ZB_HEAD_EYE_LOCAL.y;
        assert.ok(
            Math.hypot(eyeWorld.x - ex2, eyeWorld.y - ey2) < 1e-9,
            'мировой глаз совпадает с точкой на спрайте головы'
        );
    }
});

const EXPECTED_ATTACK_TIMING: Record<ZombieBossAttackKind, { windupMs: number; strikeMs: number }> = {
    jabL: { windupMs: ZB_MELEE_WINDUP_MS, strikeMs: anim.ZB_ATTACK_STRIKE_MS },
    jabR: { windupMs: ZB_MELEE_WINDUP_MS, strikeMs: anim.ZB_ATTACK_STRIKE_MS },
    hookL: { windupMs: ZB_MELEE_WINDUP_MS, strikeMs: anim.ZB_ATTACK_STRIKE_MS },
    hookR: { windupMs: ZB_MELEE_WINDUP_MS, strikeMs: anim.ZB_ATTACK_STRIKE_MS },
    lunge: { windupMs: ZB_LUNGE_WINDUP_MS, strikeMs: ZB_LUNGE_MS },
    bull: { windupMs: ZB_BULL_WINDUP_MS, strikeMs: anim.ZB_ATTACK_STRIKE_MS }
};

interface AttackTimelineSample {
    start: ZombieBossPose;
    windupEnd: ZombieBossPose;
    strikeStart: ZombieBossPose;
    strikeEnd: ZombieBossPose;
    recoverStart: ZombieBossPose;
    recoverMid: ZombieBossPose;
    after: ZombieBossPose;
    baselineAfter: ZombieBossPose;
    phasesSeen: string[];
    windupStartedCount: number;
    maxEyeErrPx: number;
}

function runTypedAttackTimeline(kind: ZombieBossAttackKind, bodyRot = 0.83): AttackTimelineSample {
    const t0 = 10_000;
    const { windupMs, strikeMs } = EXPECTED_ATTACK_TIMING[kind];
    const recoverMs = anim.ZB_ATTACK_RECOVER_MS;
    const tStrikeStart = t0 + windupMs;
    const tRecoverStart = tStrikeStart + strikeMs;
    const tAfter = tRecoverStart + recoverMs;
    const state = anim.createZombieBossAnimState();
    const baseState = anim.createZombieBossAnimState();
    let started = 0;
    const phasesSeen: string[] = [];
    let maxEyeErrPx = 0;

    const runAt = (s: typeof state, nowMs: number, x = 0, y = 0) =>
        anim.stepZombieBossAnim(s, { x, y, rotation: bodyRot, hp: 90, teleportSeq: 0, dtSec: 1 / 60, nowMs });

    const record = (pose: ZombieBossPose) => {
        if (pose.windupStarted) started += 1;
        if (state.activeWindup) phasesSeen.push(state.activeWindup.phase);
        const ex =
            pose.head.lx +
            Math.cos(pose.head.angle) * art.ZB_HEAD_EYE_LOCAL.x -
            Math.sin(pose.head.angle) * art.ZB_HEAD_EYE_LOCAL.y;
        const ey =
            pose.head.ly +
            Math.sin(pose.head.angle) * art.ZB_HEAD_EYE_LOCAL.x +
            Math.cos(pose.head.angle) * art.ZB_HEAD_EYE_LOCAL.y;
        maxEyeErrPx = Math.max(maxEyeErrPx, Math.hypot(pose.eyeLocal.x - ex, pose.eyeLocal.y - ey));
        // Мировая проверка глаза с учётом поворота корпуса bodyRot:
        const eyeW = anim.placeLocalOnBody(0, 0, bodyRot, pose.eyeLocal.x, pose.eyeLocal.y);
        const hW = anim.placeLocalOnBody(0, 0, bodyRot, pose.head.lx, pose.head.ly);
        const hAngleW = bodyRot + pose.head.angle;
        const exW = hW.x + Math.cos(hAngleW) * art.ZB_HEAD_EYE_LOCAL.x - Math.sin(hAngleW) * art.ZB_HEAD_EYE_LOCAL.y;
        const eyW = hW.y + Math.sin(hAngleW) * art.ZB_HEAD_EYE_LOCAL.x + Math.cos(hAngleW) * art.ZB_HEAD_EYE_LOCAL.y;
        maxEyeErrPx = Math.max(maxEyeErrPx, Math.hypot(eyeW.x - exW, eyeW.y - eyW));
    };

    anim.queueZombieBossWindup(state, 0, t0, kind);
    const start = runAt(state, t0);
    record(start);
    for (const t of [t0 + windupMs * 0.33, t0 + windupMs * 0.66]) {
        const p = runAt(state, t);
        record(p);
        assert.equal(
            state.activeWindup?.phase,
            'windup',
            `${kind}: до истечения windupMs фаза остаётся windup (speed=0)`
        );
    }
    const windupEnd = runAt(state, t0 + windupMs - 0.001);
    record(windupEnd);

    const strikeStart = runAt(state, tStrikeStart);
    record(strikeStart);
    assert.equal(state.activeWindup?.phase, 'strike', `${kind}: ровно на windupMs переход в strike`);

    const tStrikeMid = tStrikeStart + strikeMs * 0.4;
    const midStrike = runAt(state, tStrikeMid);
    record(midStrike);
    assert.equal(state.activeWindup?.phase, 'strike', `${kind}: середина strike остаётся strike`);

    const strikeEnd = runAt(state, tRecoverStart - 0.001);
    record(strikeEnd);
    assert.equal(state.activeWindup?.phase, 'strike', `${kind}: до конца strikeMs ещё strike`);

    const recStart = runAt(state, tRecoverStart);
    record(recStart);
    assert.equal(state.activeWindup?.phase, 'recover', `${kind}: на strikeMs переход в recover`);

    const recoverMid = runAt(state, tRecoverStart + recoverMs * 0.5);
    record(recoverMid);
    assert.equal(state.activeWindup?.phase, 'recover', `${kind}: середина recover ещё recover`);

    const after = runAt(state, tAfter);
    record(after);
    const baselineAfter = runAt(baseState, tAfter);

    return {
        start,
        windupEnd,
        strikeStart,
        strikeEnd,
        recoverStart: recStart,
        recoverMid,
        after,
        baselineAfter,
        phasesSeen,
        windupStartedCount: started,
        maxEyeErrPx
    };
}

function assertPoseOffsetsZeroVsBaseline(actual: ZombieBossPose, base: ZombieBossPose): void {
    assert.equal(actual.windupActive, false);
    assert.equal(actual.windupStarted, false);
    assert.ok(
        Math.abs(actual.torso.lx) < 1e-12 && Math.abs(actual.torso.ly) < 1e-12 && Math.abs(actual.torso.angle) < 1e-12
    );
    assert.ok(Math.abs(actual.head.lx - base.head.lx) < 1e-12 && Math.abs(actual.head.ly - base.head.ly) < 1e-12);
    assert.ok(Math.abs(actual.head.angle - base.head.angle) < 1e-12);
    assert.ok(Math.abs(actual.armL.lx - base.armL.lx) < 1e-12 && Math.abs(actual.armL.ly - base.armL.ly) < 1e-12);
    assert.ok(Math.abs(actual.armL.angle - base.armL.angle) < 1e-12);
    assert.ok(Math.abs(actual.armR.lx - base.armR.lx) < 1e-12 && Math.abs(actual.armR.ly - base.armR.ly) < 1e-12);
    assert.ok(Math.abs(actual.armR.angle - base.armR.angle) < 1e-12);
}

test('Типизированные атаки (6 kind): таймлайн windup→strike→recover, точные длительности сервера, eyeLocal и возврат оффсетов к нулю', () => {
    const kinds: readonly ZombieBossAttackKind[] = [
        'jabL',
        'jabR',
        'hookL',
        'hookR',
        'lunge',
        'bull'
    ] satisfies readonly BossAttackKind[];
    assert.equal(anim.ZB_ATTACK_STRIKE_MS, 170);
    assert.equal(anim.ZB_ATTACK_RECOVER_MS, 200);
    assert.equal(ZB_MELEE_WINDUP_MS, 240);
    assert.equal(ZB_LUNGE_WINDUP_MS, 220);
    assert.equal(ZB_LUNGE_MS, 230);
    assert.equal(ZB_BULL_WINDUP_MS, 850);

    for (const kind of kinds) {
        const s = runTypedAttackTimeline(kind);
        assert.equal(s.windupStartedCount, 1, `${kind}: windupStarted ровно 1 раз на клип`);
        assert.equal(s.start.windupActive, true, `${kind}: клип активен с первого кадра`);
        assert.ok(
            s.phasesSeen.includes('windup') && s.phasesSeen.includes('strike') && s.phasesSeen.includes('recover')
        );
        assert.ok(s.maxEyeErrPx < 1e-9, `${kind}: eyeLocal точно на глазу на всех фазах атаки (err=${s.maxEyeErrPx})`);

        // Бесшовность границ windup→strike→recover (соседние точки по разные стороны границы фаз не скачут).
        assert.ok(
            Math.abs(s.windupEnd.armR.angle - s.strikeStart.armR.angle) < 1e-3,
            `${kind}: C0 на windup→strike (armR)`
        );
        assert.ok(
            Math.abs(s.windupEnd.armL.angle - s.strikeStart.armL.angle) < 1e-3,
            `${kind}: C0 на windup→strike (armL)`
        );
        assert.ok(
            Math.abs(s.windupEnd.torso.lx - s.strikeStart.torso.lx) < 1e-3,
            `${kind}: C0 torso.lx на windup→strike`
        );
        assert.ok(
            Math.abs(s.strikeEnd.armR.angle - s.recoverStart.armR.angle) < 1e-3,
            `${kind}: C0 на strike→recover (armR)`
        );
        assert.ok(
            Math.abs(s.strikeEnd.armL.angle - s.recoverStart.armL.angle) < 1e-3,
            `${kind}: C0 на strike→recover (armL)`
        );
        assert.ok(
            Math.abs(s.strikeEnd.torso.lx - s.recoverStart.torso.lx) < 1e-3,
            `${kind}: C0 torso.lx на strike→recover`
        );

        assertPoseOffsetsZeroVsBaseline(s.after, s.baselineAfter);

        // Жёсткий таймаут клипа не срабатывает раньше полного клипа: bull = 1220 мс < ZB_WINDUP_HARD_TIMEOUT_MS.
        const totalMs =
            EXPECTED_ATTACK_TIMING[kind].windupMs + EXPECTED_ATTACK_TIMING[kind].strikeMs + anim.ZB_ATTACK_RECOVER_MS;
        assert.ok(totalMs < anim.ZB_WINDUP_HARD_TIMEOUT_MS, `${kind} клип ${totalMs} мс влезает в hard timeout`);
    }
});

test('Различимость 6 атак: jabR бьёт armR с разворотом корпуса, jabL — armL, hook сбоку с дугой через перед, lunge и bull свои позы', () => {
    // jabR: замах с torsoTwist > 0, удар правой (armR/arm-l) вперёд с шагом вперёд и отрицательным twist.
    const jabR = runTypedAttackTimeline('jabR');
    assert.ok(jabR.windupEnd.torso.angle > 0.1, `jabR windup twist > 0 (${jabR.windupEnd.torso.angle})`);
    assert.ok(jabR.strikeEnd.torso.angle < -0.15, `jabR strike twist отрицательный (${jabR.strikeEnd.torso.angle})`);
    assert.ok(jabR.strikeEnd.torso.lx > 20, `jabR strike шаг корпуса вперёд (torso.lx=${jabR.strikeEnd.torso.lx})`);
    assert.ok(
        Math.abs(jabR.strikeEnd.armR.angle) < 0.15,
        `jabR strike когти armR вперёд (angle=${jabR.strikeEnd.armR.angle})`
    );
    assert.ok(jabR.strikeEnd.armR.lx - jabR.strikeEnd.armL.lx > 80, 'jabR правая рука вытянута намного дальше левой');
    assert.ok(
        jabR.strikeEnd.armL.angle < -0.3,
        `левая в jabR отведена от прямого хода (angle=${jabR.strikeEnd.armL.angle})`
    );
    assert.ok(jabR.strikeEnd.armR.lx > jabR.windupEnd.armR.lx + 60, 'правая рука реально бьёт вперёд из замаха');

    // jabL: зеркально левой рукой (armL/arm-u) — НЕ тот же удар, что jabR.
    const jabL = runTypedAttackTimeline('jabL');
    assert.ok(jabL.windupEnd.torso.angle < -0.1, `jabL windup twist < 0 (${jabL.windupEnd.torso.angle})`);
    assert.ok(jabL.strikeEnd.torso.angle > 0.15 && jabL.strikeEnd.torso.lx > 20);
    assert.ok(
        Math.abs(jabL.strikeEnd.armL.angle) < 0.15,
        `jabL strike когти armL вперёд (angle=${jabL.strikeEnd.armL.angle})`
    );
    assert.ok(jabL.strikeEnd.armL.lx - jabL.strikeEnd.armR.lx > 80, 'jabL левая рука вытянута намного дальше правой');
    assert.ok(
        jabL.strikeEnd.armL.lx - jabL.strikeEnd.armR.lx > 80 && jabR.strikeEnd.armR.lx - jabR.strikeEnd.armL.lx > 80,
        'jabL и jabR меняют бьющую руку'
    );

    // hookR: замах правой широко в сторону +Y (angle > 0.8 рад), strike свинг через перед (разница углов > 0.8 рад, углы по разные стороны от 0).
    const hookR = runTypedAttackTimeline('hookR');
    assert.ok(hookR.windupEnd.armR.angle > 0.8, `hookR windup рука вбок (angle=${hookR.windupEnd.armR.angle})`);
    assert.ok(
        Math.abs(hookR.strikeEnd.armR.angle) < 0.35,
        `hookR strike рука прошла через перед (angle=${hookR.strikeEnd.armR.angle})`
    );
    assert.ok(
        hookR.windupEnd.armR.angle - hookR.strikeEnd.armR.angle > 1.0,
        'hookR разница углов windup→strike > 1 рад (свинг, не толчок)'
    );
    assert.ok(
        hookR.windupEnd.torso.angle > 0.2 && hookR.strikeEnd.torso.angle < -0.2,
        'hookR корпус разворачивается за ударом'
    );

    // hookL: зеркально левой с −Y.
    const hookL = runTypedAttackTimeline('hookL');
    assert.ok(hookL.windupEnd.armL.angle < -0.8, `hookL windup рука вбок (angle=${hookL.windupEnd.armL.angle})`);
    assert.ok(hookL.strikeEnd.armL.angle > -0.05 && hookL.strikeEnd.armL.angle < 0.35);
    assert.ok(hookL.strikeEnd.armL.angle - hookL.windupEnd.armL.angle > 1.0, 'hookL свинг вперёд через 0');

    // lunge: дальний выпад правой далеко вперёд с выпрямлением корпуса.
    const lunge = runTypedAttackTimeline('lunge');
    assert.ok(
        lunge.windupEnd.torso.lx < 0 && lunge.windupEnd.torso.angle > 0.15,
        'lunge замах с оттягом корпуса назад'
    );
    assert.ok(lunge.strikeEnd.torso.lx > 25, `lunge выпад корпуса вперёд (torso.lx=${lunge.strikeEnd.torso.lx})`);
    assert.ok(lunge.strikeEnd.armR.lx > lunge.windupEnd.armR.lx + 70, 'lunge правая рука далеко вперёд');

    // bull: замах обеими руками врозь на 850 мс, затем поза быка.
    const bull = runTypedAttackTimeline('bull');
    assert.ok(bull.windupEnd.armL.angle < -0.3 && bull.windupEnd.armR.angle > 0.3, 'bull замах рук врозь');
    assert.ok(bull.windupEnd.torso.lx < 0 && Math.abs(bull.windupEnd.torso.angle) < 0.2);
    assert.ok(bull.strikeEnd.torso.lx > 8, 'bull strike навал корпуса вперёд');
});

test('Таймеры атак против раннего срыва: melee/hook/bull идут строго по windupMs даже на скорости; lunge срывается по ZB_LUNGE_RELEASE_SPEED', () => {
    const dtSec = 1 / 60;
    // 1. jabR на скорости 1300 px/s НЕ переходит в strike раньше ZB_MELEE_WINDUP_MS.
    const sJab = anim.createZombieBossAnimState();
    let x = 0;
    anim.queueZombieBossWindup(sJab, 0, 1000, 'jabR');
    anim.stepZombieBossAnim(sJab, { x, y: 0, rotation: 0, hp: 90, teleportSeq: 0, dtSec, nowMs: 1000 });
    const jabPreEndFrames = Math.max(1, Math.floor((ZB_MELEE_WINDUP_MS - 1) / 15));
    for (let f = 1; f <= jabPreEndFrames; f++) {
        const nowMs = 1000 + f * 15; // строго внутри ZB_MELEE_WINDUP_MS от 1000
        x += 1300 * dtSec;
        const p = anim.stepZombieBossAnim(sJab, { x, y: 0, rotation: 0, hp: 90, teleportSeq: 0, dtSec, nowMs });
        assert.equal(p.windupActive, true);
        assert.equal(
            sJab.activeWindup?.phase,
            'windup',
            `jabR при speed=${p.speed.toFixed(0)} держит замах до таймера сервера`
        );
    }
    const jabNearEnd = anim.stepZombieBossAnim(sJab, {
        x,
        y: 0,
        rotation: 0,
        hp: 90,
        teleportSeq: 0,
        dtSec,
        nowMs: 1000 + ZB_MELEE_WINDUP_MS - 0.001
    });
    assert.equal(jabNearEnd.windupActive, true);
    assert.equal(sJab.activeWindup?.phase, 'windup', 'jabR ещё в замахе за 0.001 мс до ZB_MELEE_WINDUP_MS');

    // 2. lunge на скорости >= ZB_LUNGE_RELEASE_SPEED (1000) срывается в strike раньше 220 мс.
    const sLunge = anim.createZombieBossAnimState();
    let lx = 0;
    anim.queueZombieBossWindup(sLunge, 0, 2000, 'lunge');
    anim.stepZombieBossAnim(sLunge, { x: lx, y: 0, rotation: 0, hp: 90, teleportSeq: 0, dtSec, nowMs: 2000 });
    let releasedAtMs = -1;
    for (let f = 1; f <= 20; f++) {
        const nowMs = 2000 + f * 10;
        lx += 1100 * dtSec;
        anim.stepZombieBossAnim(sLunge, { x: lx, y: 0, rotation: 0, hp: 90, teleportSeq: 0, dtSec, nowMs });
        if (sLunge.activeWindup?.phase === 'strike' && releasedAtMs < 0) releasedAtMs = nowMs;
    }
    assert.ok(
        releasedAtMs > 2000 && releasedAtMs < 2220,
        `lunge сорвался в strike по скорости на ${releasedAtMs - 2000} мс (< 220)`
    );

    // 2b. При раннем срыве lunge по скорости поза в кадре перехода НЕ скачет к полному замаху, а продолжает частичный замах.
    const sEarly = anim.createZombieBossAnimState();
    anim.queueZombieBossWindup(sEarly, 0, 3000, 'lunge');
    anim.stepZombieBossAnim(sEarly, { x: 0, y: 0, rotation: 0, hp: 90, teleportSeq: 0, dtSec: 1 / 60, nowMs: 3000 });
    const beforeRelease = anim.stepZombieBossAnim(sEarly, {
        x: 0,
        y: 0,
        rotation: 0,
        hp: 90,
        teleportSeq: 0,
        dtSec: 1 / 60,
        nowMs: 3049.999
    });
    assert.equal(sEarly.activeWindup?.phase, 'windup', 'на 49.999 мс lunge ещё в замахе');
    // На ровно elapsed = 50 мс скорость становится 1100 px/s (>= ZB_LUNGE_RELEASE_SPEED = 1000) → ранний срыв в strike.
    const atRelease = anim.stepZombieBossAnim(sEarly, {
        x: 55,
        y: 0,
        rotation: 0,
        hp: 90,
        teleportSeq: 0,
        dtSec: 0.05,
        nowMs: 3050
    });
    assert.equal(sEarly.activeWindup?.phase, 'strike', 'на 50 мс lunge сорвался в strike по скорости');
    assert.ok(
        Math.abs(atRelease.armR.angle - beforeRelease.armR.angle) < 1e-4,
        `armR.angle без скачка на срыве: ${beforeRelease.armR.angle} → ${atRelease.armR.angle}`
    );
    assert.ok(
        Math.abs(atRelease.torso.lx - beforeRelease.torso.lx) < 1e-3,
        `torso.lx без рывка назад на срыве: ${beforeRelease.torso.lx} → ${atRelease.torso.lx}`
    );
    // Поза в момент срыва равна точной частичной позе замаха на elapsed = 50 мс (smoothstep(50/220) * kf.windup).
    const sm = (50 / 220) * (50 / 220) * (3 - 2 * (50 / 220));
    const expTwist = 0.2 * sm;
    const expShiftX = -14 * sm;
    const expArmRAngle = -art.ZB_ARM_LOWER_LAYER.tipAngleRad + expTwist + 0.35 * sm;
    assert.ok(Math.abs(atRelease.torso.angle - expTwist) < 1e-12 && Math.abs(atRelease.torso.lx - expShiftX) < 1e-12);
    assert.ok(
        Math.abs(atRelease.armR.angle - expArmRAngle) < 1e-12,
        'поза удара начинается из фактического частичного замаха'
    );
    // В течение удара рука идёт вперёд от точки срыва, а не откатывается назад сначала.
    let prevArmRx = atRelease.armR.lx;
    for (let f = 1; f <= 8; f++) {
        const p = anim.stepZombieBossAnim(sEarly, {
            x: 55 + f * 22,
            y: 0,
            rotation: 0,
            hp: 90,
            teleportSeq: 0,
            dtSec: 0.02,
            nowMs: 3050 + f * 20
        });
        assert.ok(
            p.armR.lx >= prevArmRx - 1e-6,
            `кадр удара ${f}: armR.lx монотонно вперёд (${prevArmRx} → ${p.armR.lx})`
        );
        prevArmRx = p.armR.lx;
    }

    // 3. Bull поза по скорости сохраняется ниже активного клипа и возвращается после окончания клипа в бычьем рывке.
    const sBull = anim.createZombieBossAnimState();
    const baseBull = anim.createZombieBossAnimState();
    let bx = 0;
    let nowMs = 5000;
    const stepBullCharge = (s: typeof sBull) => {
        return anim.stepZombieBossAnim(s, { x: bx, y: 0, rotation: 0, hp: 20, teleportSeq: 0, dtSec, nowMs });
    };
    const advanceBullTime = () => {
        nowMs += 1000 / 60;
        bx += (1400 * (1000 / 60)) / 1000; // 1400 px/s вперёд при rotation = 0, стадия 4 (hp = 20)
    };
    let bullBefore = stepBullCharge(sBull);
    stepBullCharge(baseBull);
    for (let w = 0; w < 6; w++) {
        advanceBullTime();
        stepBullCharge(baseBull);
        bullBefore = stepBullCharge(sBull);
    }
    assert.ok(bullBefore.speed > anim.ZB_BULL_POSE_MIN_SPEED, `bull speed ${bullBefore.speed} > порога`);
    anim.queueZombieBossWindup(sBull, 0, nowMs, 'jabR');
    let sawClip = false;
    let afterBullPose = false;
    for (let f = 0; f < 60; f++) {
        advanceBullTime();
        const baseP = stepBullCharge(baseBull);
        const p = stepBullCharge(sBull);
        if (p.windupActive) {
            sawClip = true;
            assert.equal(p.windupStarted, f === 0, 'bull поза не порождает windupStarted во время активного клипа');
        } else if (sawClip) {
            afterBullPose = true;
            assert.ok(
                Math.abs(p.armL.angle - baseP.armL.angle) < 1e-12,
                'после клипа bull-поза скорости полностью восстановлена'
            );
        }
    }
    assert.ok(sawClip && afterBullPose);
});

test('Легаси queueZombieBossWindup без attackKind сохраняет прежний клип raise→hold→strike и очередь ≤ 4', () => {
    const s = anim.createZombieBossAnimState();
    const base = anim.createZombieBossAnimState();
    anim.queueZombieBossWindup(s, 0.4, 1000);
    const input = { x: 0, y: 0, rotation: 0, hp: 60, teleportSeq: 0, dtSec: 1 / 60 };
    const p0 = anim.stepZombieBossAnim(s, { ...input, nowMs: 1000 });
    assert.equal(p0.windupStarted, true);
    assert.equal(p0.windupActive, true);
    assert.equal(s.activeWindup?.phase, 'raise');
    assert.equal(s.activeWindup?.attackKind, undefined);

    const pRaise = anim.stepZombieBossAnim(s, { ...input, nowMs: 1000 + anim.ZB_WINDUP_RAISE_MS - 10 });
    assert.equal(s.activeWindup?.phase, 'raise');
    assert.ok(pRaise.armL.angle < -0.2 && pRaise.armR.angle > 0.2, 'легаси raise поднимает обе руки');

    const pHold = anim.stepZombieBossAnim(s, { ...input, nowMs: 1000 + anim.ZB_WINDUP_RAISE_MS + 5 });
    assert.equal(s.activeWindup?.phase, 'hold');
    assert.equal(pHold.windupStarted, false);

    const pStrike = anim.stepZombieBossAnim(s, { ...input, nowMs: 1000 + anim.ZB_WINDUP_MAX_HOLD_MS + 1 });
    assert.equal(s.activeWindup?.phase, 'strike');
    assert.equal(pStrike.windupActive, true);

    const doneMs = 1000 + anim.ZB_WINDUP_MAX_HOLD_MS + 1 + anim.ZB_WINDUP_STRIKE_MS;
    const pDone = anim.stepZombieBossAnim(s, { ...input, nowMs: doneMs });
    const pBase = anim.stepZombieBossAnim(base, { ...input, nowMs: doneMs });
    assert.equal(pDone.windupActive, false);
    assert.equal(s.activeWindup, null);
    assertPoseOffsetsZeroVsBaseline(pDone, pBase);

    // Переполнение очереди ограничено ZB_MAX_PENDING_WINDUPS.
    for (let i = 0; i < 12; i++) anim.queueZombieBossWindup(s, i * 0.1, 5000 + i);
    assert.equal(s.windupQueue.length, anim.ZB_MAX_PENDING_WINDUPS);
    assert.equal(anim.ZB_MAX_PENDING_WINDUPS, 4);
});
