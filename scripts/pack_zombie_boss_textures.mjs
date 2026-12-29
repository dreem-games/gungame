#!/usr/bin/env node
// Упаковка 5 подготовленных слоёв кибер-зомби босса из tools/zombie-boss-src/ в отдельные WebP с альфой.
// Все исходники уже обрезаны/уменьшены до точных размеров WebP (см. tools/zombie-boss-src/README.md и manifest.json):
// tmp/zombie_boss при сборке и --check НЕ нужен.
// --check полностью pure JS: не запускает convert/cwebp/ffmpeg и ничего не пишет.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { readPngSize, webpSize } from './pack_textures.mjs';

const defaultRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const ZOMBIE_BOSS_TEXTURE_SPECS = [
    {
        key: 'torso',
        width: 183,
        height: 317,
        srcFile: 'tools/zombie-boss-src/torso.png',
        outFile: 'public/assets/texture/zombie-boss-torso.webp'
    },
    {
        key: 'head',
        width: 145,
        height: 98,
        srcFile: 'tools/zombie-boss-src/head.png',
        outFile: 'public/assets/texture/zombie-boss-head.webp'
    },
    {
        key: 'armUpper',
        width: 340,
        height: 121,
        srcFile: 'tools/zombie-boss-src/arm-u.png',
        outFile: 'public/assets/texture/zombie-boss-arm-u.webp'
    },
    {
        key: 'armLower',
        width: 341,
        height: 116,
        srcFile: 'tools/zombie-boss-src/arm-l.png',
        outFile: 'public/assets/texture/zombie-boss-arm-l.webp'
    },
    {
        key: 'leg',
        width: 192,
        height: 68,
        srcFile: 'tools/zombie-boss-src/leg.png',
        outFile: 'public/assets/texture/zombie-boss-leg.webp'
    }
];

const EXPECTED_LAYER_KEYS = ['torso', 'head', 'armUpper', 'armLower', 'leg'];
const MANIFEST_REL = 'tools/zombie-boss-src/manifest.json';

// Pure JS проверка наличия альфы в заголовках WebP: VP8X alpha flag (0x10) + чанк ALPH/VP8L либо флаг alpha_is_used в VP8L.
export function webpHasAlpha(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 20) return false;
    if (buf.toString('ascii', 0, 4) !== 'RIFF' || buf.toString('ascii', 8, 12) !== 'WEBP') return false;
    const riffEnd = Math.min(buf.length, buf.readUInt32LE(4) + 8);
    let pos = 12;
    let vp8xAlphaFlag = false;
    let hasAlphaPayloadChunk = false;
    let vp8lAlpha = false;
    while (pos + 8 <= riffEnd) {
        const fourcc = buf.toString('ascii', pos, pos + 4);
        const size = buf.readUInt32LE(pos + 4);
        if (size > riffEnd || pos + 8 + size > riffEnd) return false;
        if (fourcc === 'VP8X') {
            if (size < 10 || pos + 8 + 10 > buf.length) return false;
            vp8xAlphaFlag = (buf[pos + 8] & 0x10) !== 0;
        } else if (fourcc === 'ALPH') {
            hasAlphaPayloadChunk = true;
        } else if (fourcc === 'VP8L') {
            if (size < 5 || pos + 8 + 5 > buf.length || buf[pos + 8] !== 0x2f) return false;
            hasAlphaPayloadChunk = true;
            if ((buf.readUInt32LE(pos + 9) >>> 28) & 1) vp8lAlpha = true;
        }
        pos += 8 + size + (size & 1);
    }
    return (vp8xAlphaFlag && hasAlphaPayloadChunk) || vp8lAlpha;
}

function isFiniteNum(v) {
    return typeof v === 'number' && Number.isFinite(v);
}

function isPoint2(v) {
    return Boolean(v) && typeof v === 'object' && isFiniteNum(v.x) && isFiniteNum(v.y);
}

function legPoseLocal(u, side, gait, G) {
    const { strideHalf, fxOffset, fyStance, splayBoost, liftScaleAmp } = G;
    const uu = ((u % 1) + 1) % 1;
    let fx;
    let fyMag;
    let liftPop;
    if (uu < 0.5) {
        fx = fxOffset + strideHalf - 4 * strideHalf * uu;
        fyMag = fyStance;
        liftPop = 1;
    } else {
        const w = (uu - 0.5) / 0.5;
        const smooth = w * w * (3 - 2 * w);
        const s = Math.sin(Math.PI * w);
        const s2 = s * s;
        fx = fxOffset - strideHalf + smooth * (2 * strideHalf);
        fyMag = fyStance + splayBoost * s2;
        liftPop = 1 + liftScaleAmp * s2;
    }
    const fy = side * fyMag;
    const reach = Math.hypot(fx, fy);
    const theta = Math.atan2(fy, fx);
    const sc = (reach / gait.footLength) * liftPop;
    const legScale = isFiniteNum(gait.legScale) ? gait.legScale : 1;
    const renderedFootLen = gait.footLength * legScale * sc;
    const bx = gait.hipX + renderedFootLen * Math.cos(theta);
    const by = side * gait.hipAbsY + renderedFootLen * Math.sin(theta);
    return { fx, fy, liftPop, reach, bx, by, theta, sc };
}

function computeAngleAndFootBounds(gait, G, phases = 200) {
    let minX = Infinity;
    let maxX = -Infinity;
    let minAbsY = Infinity;
    let maxAbsY = -Infinity;
    let minAng = Infinity;
    let maxAng = -Infinity;
    let minSep = Infinity;
    for (let i = 0; i < phases; i++) {
        const u = i / phases;
        const l = legPoseLocal(u, -1, gait, G);
        const r = legPoseLocal((u + 0.5) % 1, 1, gait, G);
        for (const p of [l, r]) {
            minX = Math.min(minX, p.bx);
            maxX = Math.max(maxX, p.bx);
            minAbsY = Math.min(minAbsY, Math.abs(p.by));
            maxAbsY = Math.max(maxAbsY, Math.abs(p.by));
        }
        minAng = Math.min(minAng, l.theta);
        maxAng = Math.max(maxAng, l.theta);
        minSep = Math.min(minSep, Math.abs(l.by - r.by));
    }
    return { minX, maxX, minAbsY, maxAbsY, minAng, maxAng, minSep };
}

function stanceScaleRange(gait, G) {
    let minSc = Infinity;
    let maxSc = -Infinity;
    for (let i = 0; i <= 1000; i++) {
        const u = (0.5 * i) / 1000;
        const sc = legPoseLocal(u, -1, gait, G).sc;
        if (sc < minSc) minSc = sc;
        if (sc > maxSc) maxSc = sc;
    }
    return [minSc, maxSc];
}

// Pure-JS 60 Hz world-space 2D boot displacement simulation over consecutive stance frame pairs.
function simulateStanceSlip2D(gait, G, speedPxPerSec, dtSec = 1 / 60, frames = 500) {
    const period = 4 * G.strideHalf;
    const legScale = isFiniteNum(gait.legScale) ? gait.legScale : 1;
    let maxSlip = 0;
    let pairsChecked = 0;
    for (const heading of [0, 1.1]) {
        const vx = Math.cos(heading) * speedPxPerSec;
        const vy = Math.sin(heading) * speedPxPerSec;
        const ch = Math.cos(heading);
        const sh = Math.sin(heading);
        let bossX = 0;
        let bossY = 0;
        let phaseDist = 0;
        const prevBoot = { '-1': null, 1: null };
        const prevU = { '-1': null, 1: null };
        for (let f = 0; f < frames; f++) {
            if (f > 0) {
                bossX += vx * dtSec;
                bossY += vy * dtSec;
                phaseDist += speedPxPerSec * dtSec;
            }
            const uL = (((phaseDist / period) % 1) + 1) % 1;
            for (const side of [-1, 1]) {
                const u = side === -1 ? uL : (((uL + 0.5) % 1) + 1) % 1;
                const p = legPoseLocal(u, side, gait, G);
                const rFoot = gait.footLength * legScale * p.sc;
                const localX = gait.hipX + rFoot * Math.cos(p.theta);
                const localY = side * gait.hipAbsY + rFoot * Math.sin(p.theta);
                const wx = bossX + localX * ch - localY * sh;
                const wy = bossY + localX * sh + localY * ch;
                const key = String(side);
                const pu = prevU[key];
                if (
                    prevBoot[key] !== null &&
                    u < 0.5 &&
                    pu < 0.5 &&
                    u >= pu &&
                    Math.floor(2 * u) === Math.floor(2 * pu)
                ) {
                    const slip = Math.hypot(wx - prevBoot[key][0], wy - prevBoot[key][1]);
                    if (slip > maxSlip) maxSlip = slip;
                    pairsChecked++;
                }
                prevBoot[key] = [wx, wy];
                prevU[key] = u;
            }
        }
    }
    return { maxSlip, pairsChecked };
}

function validateManifest(manifest, dimsByKey, errors) {
    const fail = (msg) => errors.push(`manifest: ${msg}`);
    if (!manifest || typeof manifest !== 'object') {
        fail('корень не объект');
        return;
    }
    if (manifest.fileCount !== 5 || manifest.textureCount !== 5) {
        fail(`ожидалось textureCount = fileCount = 5, получено ${manifest.textureCount}/${manifest.fileCount}`);
    }
    if (!manifest.layers || typeof manifest.layers !== 'object') {
        fail('нет объекта layers');
        return;
    }
    const layerKeys = Object.keys(manifest.layers).toSorted();
    if (layerKeys.join(',') !== [...EXPECTED_LAYER_KEYS].toSorted().join(',')) {
        fail(`ключи layers должны быть ровно ${EXPECTED_LAYER_KEYS.join(', ')}, получено ${layerKeys.join(', ')}`);
    }

    for (const spec of ZOMBIE_BOSS_TEXTURE_SPECS) {
        const layer = manifest.layers[spec.key];
        if (!layer || typeof layer !== 'object') continue;
        const expectedBase = path.basename(spec.outFile);
        if (layer.file !== expectedBase) fail(`layers.${spec.key}.file = ${layer.file} != ${expectedBase}`);
        if (layer.width !== spec.width || layer.height !== spec.height) {
            fail(`layers.${spec.key} размеры ${layer.width}x${layer.height} != спеки ${spec.width}x${spec.height}`);
        }
        const realDims = dimsByKey[spec.key];
        if (realDims && (layer.width !== realDims.width || layer.height !== realDims.height)) {
            fail(
                `layers.${spec.key} размеры ${layer.width}x${layer.height} != WebP ${realDims.width}x${realDims.height}`
            );
        }
        if (!isFiniteNum(layer.scale) || layer.scale <= 0) {
            fail(`layers.${spec.key}.scale должен быть конечным > 0`);
        }
        for (const uv of ['originX', 'originY']) {
            if (!isFiniteNum(layer[uv]) || layer[uv] < 0 || layer[uv] > 1) {
                fail(`layers.${spec.key}.${uv} должен лежать в [0, 1]`);
            }
        }
        if (spec.key !== 'leg') {
            if (!isFiniteNum(layer.pivotX) || !isFiniteNum(layer.pivotY)) {
                fail(`layers.${spec.key}.pivotX/pivotY должны быть конечными числами`);
            }
        }
        if (spec.key === 'armUpper' || spec.key === 'armLower') {
            if (!isFiniteNum(layer.tipAngleRad)) fail(`layers.${spec.key}.tipAngleRad не число`);
            if (!isFiniteNum(layer.clawX) || !isFiniteNum(layer.clawY)) {
                fail(`layers.${spec.key}.clawX/clawY не числа`);
            }
            if (
                !Array.isArray(layer.clawOffsetFromBoss) ||
                layer.clawOffsetFromBoss.length !== 2 ||
                Math.abs(layer.clawOffsetFromBoss[0] - (layer.pivotX + layer.clawX)) > 1e-6 ||
                Math.abs(layer.clawOffsetFromBoss[1] - (layer.pivotY + layer.clawY)) > 1e-6
            ) {
                fail(`layers.${spec.key}.clawOffsetFromBoss != [pivotX+clawX, pivotY+clawY]`);
            }
            if (!isPoint2(layer.clawTipFromPivot)) fail(`layers.${spec.key}.clawTipFromPivot некорректен`);
        }
    }

    const t = manifest.layers.torso;
    if (t) {
        const left = -t.originX * t.width * t.scale;
        const right = (1 - t.originX) * t.width * t.scale;
        const top = -t.originY * t.height * t.scale;
        const bottom = (1 - t.originY) * t.height * t.scale;
        for (const [name, val, expected] of [
            ['torsoMinLocalX', manifest.torsoMinLocalX, left],
            ['torsoMaxLocalX', manifest.torsoMaxLocalX, right],
            ['torsoMinLocalY', manifest.torsoMinLocalY, top],
            ['torsoMaxLocalY', manifest.torsoMaxLocalY, bottom]
        ]) {
            if (!isFiniteNum(val) || Math.abs(val - expected) > 0.01) {
                fail(`${name} (${val}) не сходится с origin/размерами torso (${expected})`);
            }
        }
        if (
            !isFiniteNum(manifest.torsoHalfLenX) ||
            manifest.torsoHalfLenX <= 0 ||
            !isFiniteNum(manifest.torsoHalfSpanY) ||
            manifest.torsoHalfSpanY <= 0
        ) {
            fail('torsoHalfLenX / torsoHalfSpanY должны быть > 0');
        }
    }

    for (const k of [
        'engineLocal',
        'exhaustLeftLocal',
        'exhaustRightLocal',
        'headEyeLocal',
        'eyeLocalFromBossAtRest'
    ]) {
        if (!isPoint2(manifest[k])) fail(`${k} должен быть объектом {x, y} с конечными числами`);
    }
    if (manifest.exhaustLeftLocal && manifest.exhaustLeftLocal.x >= 0) {
        fail('exhaustLeftLocal должен быть сзади (x < 0)');
    }
    if (manifest.exhaustRightLocal && manifest.exhaustRightLocal.x >= 0) {
        fail('exhaustRightLocal должен быть сзади (x < 0)');
    }
    if (manifest.headEyeLocal && manifest.eyeLocalFromBossAtRest && isPoint2(manifest.layers.head)) {
        const h = manifest.layers.head;
        const ex = h.pivotX + manifest.headEyeLocal.x;
        const ey = h.pivotY + manifest.headEyeLocal.y;
        if (
            Math.abs(manifest.eyeLocalFromBossAtRest.x - ex) > 1e-6 ||
            Math.abs(manifest.eyeLocalFromBossAtRest.y - ey) > 1e-6
        ) {
            fail('eyeLocalFromBossAtRest != head.pivot + headEyeLocal');
        }
    }

    // Чисто математическая проверка gait (без доступа к альфа-маске torso — exposedFraction проверяем по порогам и диапазонам).
    const g = manifest.gait;
    if (!g || typeof g !== 'object') {
        fail('нет объекта gait');
        return;
    }
    if (!isFiniteNum(g.hipX) || !isFiniteNum(g.hipAbsY) || g.hipAbsY < 0) {
        fail('gait.hipX/hipAbsY некорректны');
        return;
    }
    for (const k of ['footLength', 'footLengthTip', 'bootHalfW', 'bootHalfH']) {
        if (!isFiniteNum(g[k]) || g[k] <= 0) fail(`gait.${k} должен быть > 0`);
    }
    if (!isFiniteNum(g.legScale) || g.legScale <= 0) fail('gait.legScale должен быть > 0');
    const leg = manifest.layers.leg;
    if (leg) {
        if (
            leg.footLength !== g.footLength ||
            leg.bootHalfW !== g.bootHalfW ||
            leg.bootHalfH !== g.bootHalfH ||
            leg.hipPivotX !== g.hipX ||
            leg.hipPivotY !== -g.hipAbsY ||
            !leg.hipPivotForPlusYLeg ||
            leg.hipPivotForPlusYLeg.x !== g.hipX ||
            leg.hipPivotForPlusYLeg.y !== g.hipAbsY
        ) {
            fail('layers.leg и gait расходятся в hip/footLength/bootHalf размерах');
        }
        if (isFiniteNum(leg.scale) && isFiniteNum(g.legScale) && Math.abs(leg.scale - g.legScale) > 1e-12) {
            fail('gait.legScale расходится с layers.leg.scale');
        }
    }

    // Rest stance: u = 0.25 -> fx = fxOffsetWalk, fy = side*fyStanceWalk, liftPop = 1.
    if (g.walk) {
        const expAngle = Math.abs(Math.atan2(g.walk.fyStance, g.walk.fxOffset));
        const expScale = Math.hypot(g.walk.fxOffset, g.walk.fyStance) / g.footLength;
        if (
            g.restPhaseU !== 0.25 ||
            !isFiniteNum(g.legBaseAngleAbsRad) ||
            Math.abs(g.legBaseAngleAbsRad - expAngle) > 1e-9 ||
            !isFiniteNum(g.restScaleFactor) ||
            Math.abs(g.restScaleFactor - expScale) > 1e-9
        ) {
            fail(
                'gait.restPhaseU / legBaseAngleAbsRad / restScaleFactor не соответствуют симметричной стойке при u=0.25'
            );
        }
    }
    if (
        !isFiniteNum(g.restExposedFractionVsTorsoAlpha) ||
        g.restExposedFractionVsTorsoAlpha < 0.1 ||
        g.restExposedFractionVsTorsoAlpha > 0.3
    ) {
        fail(
            `gait.restExposedFractionVsTorsoAlpha должен быть в [0.10, 0.30], факт ${g.restExposedFractionVsTorsoAlpha}`
        );
    }

    for (const name of ['walk', 'run']) {
        const G = g[name];
        if (!G || typeof G !== 'object') {
            fail(`нет gait.${name}`);
            continue;
        }
        if (
            !isFiniteNum(G.strideHalf) ||
            G.strideHalf <= 0 ||
            !isFiniteNum(G.fxOffset) ||
            !isFiniteNum(G.fyStance) ||
            G.fyStance <= 0 ||
            !isFiniteNum(G.splayBoost) ||
            G.splayBoost < 0 ||
            !isFiniteNum(G.liftScaleAmp) ||
            G.liftScaleAmp < 0 ||
            G.liftScaleAmp > 0.3
        ) {
            fail(`gait.${name} некорректные stride/fyStance/scale параметры`);
            continue;
        }
        if (!isFiniteNum(G.stridePeriodPx) || G.stridePeriodPx !== 4 * G.strideHalf) {
            fail(`gait.${name}.stridePeriodPx !== 4*strideHalf (нарушен non-slip инвариант)`);
        }
        if (
            !isFiniteNum(G.meanExposedFraction) ||
            !isFiniteNum(G.maxMeanExposedFraction) ||
            !isFiniteNum(G.minBootYSeparationPx) ||
            !isFiniteNum(G.stanceNonSlipMax2DErrorPx)
        ) {
            fail(`gait.${name} отсутствуют метрики покрытия/скольжения`);
            continue;
        }

        const computed = computeAngleAndFootBounds(g, G, 200);
        const mb = G.footCenterBounds;
        if (
            !mb ||
            Math.abs(mb.minX - computed.minX) > 0.05 ||
            Math.abs(mb.maxX - computed.maxX) > 0.05 ||
            Math.abs(mb.minAbsY - computed.minAbsY) > 0.05 ||
            Math.abs(mb.maxAbsY - computed.maxAbsY) > 0.05
        ) {
            fail(`gait.${name}.footCenterBounds не совпадает с пересчётом по формуле (200 фаз)`);
        }
        if (
            !Array.isArray(G.legMinusYAngleRangeRad) ||
            G.legMinusYAngleRangeRad.length !== 2 ||
            Math.abs(G.legMinusYAngleRangeRad[0] - computed.minAng) > 0.05 ||
            Math.abs(G.legMinusYAngleRangeRad[1] - computed.maxAng) > 0.05
        ) {
            fail(`gait.${name}.legMinusYAngleRangeRad не совпадает с пересчётом (200 фаз)`);
        }
        const scRange = stanceScaleRange(g, G);
        if (
            !Array.isArray(G.stanceScaleFactorRange) ||
            G.stanceScaleFactorRange.length !== 2 ||
            Math.abs(G.stanceScaleFactorRange[0] - scRange[0]) > 1e-6 ||
            Math.abs(G.stanceScaleFactorRange[1] - scRange[1]) > 1e-6
        ) {
            fail(`gait.${name}.stanceScaleFactorRange не совпадает с пересчётом`);
        }
        if (!isFiniteNum(computed.minSep) || Math.abs(G.minBootYSeparationPx - computed.minSep) > 0.05) {
            fail(`gait.${name}.minBootYSeparationPx не совпадает с пересчётом по рендеренным центрам (200 фаз)`);
        }

        if (name === 'walk') {
            if (
                G.stridePeriodPx !== 208 ||
                G.strideHalf < 45 ||
                G.strideHalf > 60 ||
                !(G.meanExposedFraction > 0.05 && G.meanExposedFraction < 0.6) ||
                G.minBootYSeparationPx < 200 ||
                computed.minSep < 200
            ) {
                fail(
                    `gait.walk Variant B вне рамок (stridePeriod 208, strideHalf [45,60], meanExposed (0.05,0.6), minSep >= 200), факт ${G.stridePeriodPx}/${G.strideHalf}/${G.meanExposedFraction}/${G.minBootYSeparationPx}`
                );
            }
            if (
                scRange[0] < 0.78 ||
                scRange[1] > 1.14 ||
                G.stanceScaleFactorRange[0] < 0.78 ||
                G.stanceScaleFactorRange[1] > 1.14
            ) {
                fail(`gait.walk stance scaleFactor вне [0.78, 1.14]: ${JSON.stringify(scRange)}`);
            }
        } else {
            if (G.stridePeriodPx !== 380 || G.strideHalf < 85 || G.strideHalf > 110 || !(G.meanExposedFraction > 0.5)) {
                fail(
                    `gait.run Variant B вне рамок (stridePeriod 380, strideHalf [85,110], meanExposed > 0.5), факт ${G.stridePeriodPx}/${G.strideHalf}/${G.meanExposedFraction}`
                );
            }
            if (
                scRange[0] < 0.8 ||
                scRange[1] > 1.21 ||
                G.stanceScaleFactorRange[0] < 0.8 ||
                G.stanceScaleFactorRange[1] > 1.21
            ) {
                fail(`gait.run stance scaleFactor вне [0.80, 1.21]: ${JSON.stringify(scRange)}`);
            }
            if (computed.maxX > 30 || (mb && mb.maxX > 30)) {
                fail(`gait.run нарушен инвариант «лапы не заходят в зону рук» (maxX <= 30): ${computed.maxX}`);
            }
            if (computed.maxX - computed.minX < 180 || (mb && mb.maxX - mb.minX < 180)) {
                fail(`gait.run fore-aft размах центров лап < 180 px: ${computed.maxX - computed.minX}`);
            }
            if (G.minBootYSeparationPx < 200 || computed.minSep < 200) {
                fail(`gait.run разнос центров L/R лап < 200 px: ${G.minBootYSeparationPx}`);
            }
            if (
                computed.minAng < -2.5 ||
                computed.maxAng > -0.95 ||
                G.legMinusYAngleRangeRad[0] < -2.5 ||
                G.legMinusYAngleRangeRad[1] > -0.95
            ) {
                fail(`gait.run диапазон угла вне [-2.5, -0.95]: ${JSON.stringify(G.legMinusYAngleRangeRad)}`);
            }
        }

        // Станс-инварианты по чистой формуле: fy постоянна (d(fy)=0), liftPop=1, наклон fx = -stridePeriodPx,
        // и рендеренный центр лапы совпадает с (hipX + fx, hipY + fy) в пределах 1e-9.
        for (let i = 0; i < 100; i++) {
            const u0 = (0.48 * i) / 100;
            const u1 = u0 + 0.001;
            if (u1 >= 0.5) continue;
            const p0 = legPoseLocal(u0, -1, g, G);
            const p1 = legPoseLocal(u1, -1, g, G);
            if (p0.fy !== p1.fy || p0.liftPop !== 1 || p1.liftPop !== 1) {
                fail(`gait.${name}: в стойке fy/liftPop не постоянны`);
                break;
            }
            if (Math.abs(p1.fx - p0.fx + (u1 - u0) * G.stridePeriodPx) > 1e-9) {
                fail(`gait.${name}: наклон fx не равен -stridePeriodPx`);
                break;
            }
        }
        for (let i = 0; i < 200; i++) {
            const p = legPoseLocal(i / 400, -1, g, G);
            const targetBx = g.hipX + p.fx;
            const targetBy = -g.hipAbsY + p.fy;
            if (Math.hypot(p.bx - targetBx, p.by - targetBy) >= 1e-9) {
                fail(`gait.${name}: рендеренная позиция лапы в стойке расходится с (fx, fy) на >= 1e-9`);
                break;
            }
        }
        const slipInputsOk =
            isFiniteNum(G.slipTestSpeedPxPerSec) &&
            G.slipTestSpeedPxPerSec > 0 &&
            isFiniteNum(G.slipTestDtSec) &&
            G.slipTestDtSec > 0 &&
            Number.isInteger(G.slipTestFrames) &&
            G.slipTestFrames > 0;
        const slipSim = slipInputsOk
            ? simulateStanceSlip2D(g, G, G.slipTestSpeedPxPerSec, G.slipTestDtSec, G.slipTestFrames)
            : { maxSlip: Infinity, pairsChecked: 0 };
        if (
            !slipInputsOk ||
            slipSim.pairsChecked < 100 ||
            slipSim.maxSlip >= 1e-9 ||
            G.stanceNonSlipMax2DErrorPx >= 1e-9
        ) {
            fail(
                `gait.${name}: 2D non-slip проверка не прошла (sim=${slipSim.maxSlip}, stored=${G.stanceNonSlipMax2DErrorPx}, pairs=${slipSim.pairsChecked})`
            );
        }
    }

    const gc = manifest.gaitCheck;
    if (!gc || typeof gc !== 'object') {
        fail('нет объекта gaitCheck');
    } else if (g.walk && g.run) {
        if (
            Math.abs(gc.walkExposedFraction - g.walk.meanExposedFraction) > 1e-12 ||
            Math.abs(gc.runExposedFraction - g.run.meanExposedFraction) > 1e-12 ||
            Math.abs(gc.walkMax2DStanceSlipPx - g.walk.stanceNonSlipMax2DErrorPx) > 1e-12 ||
            Math.abs(gc.runMax2DStanceSlipPx - g.run.stanceNonSlipMax2DErrorPx) > 1e-12
        ) {
            fail('gaitCheck exposed/slip метрики расходятся с gait.walk/run');
        }
        for (const [gcKey, gKey] of [
            ['walkFootBounds', 'walk'],
            ['runFootBounds', 'run']
        ]) {
            const a = gc[gcKey];
            const b = g[gKey] && g[gKey].footCenterBounds;
            if (
                !a ||
                !b ||
                Math.abs(a.minX - b.minX) > 1e-12 ||
                Math.abs(a.maxX - b.maxX) > 1e-12 ||
                Math.abs(a.minAbsY - b.minAbsY) > 1e-12 ||
                Math.abs(a.maxAbsY - b.maxAbsY) > 1e-12
            ) {
                fail(`gaitCheck.${gcKey} расходится с gait.${gKey}.footCenterBounds`);
            }
        }
    }

    // Проверка previewPoses: ноги L/R в противофазе (разница phaseU = 0.5 mod 1 для walk/stride)
    // и все поля ноги соответствуют новой формуле походки именно для её phaseU и side.
    const pp = manifest.previewPoses;
    if (!pp || typeof pp !== 'object') {
        fail('нет объекта previewPoses');
        return;
    }
    for (const name of ['rest', 'walk', 'stride']) {
        const pose = pp[name];
        const G = g[name === 'rest' ? 'walk' : name === 'walk' ? 'walk' : 'run'];
        if (!pose || !Array.isArray(pose.legs) || pose.legs.length !== 2 || !G) {
            fail(`previewPoses.${name}.legs должен содержать ровно 2 записи`);
            continue;
        }
        const legL = pose.legs.find((l) => l && l.side === -1);
        const legR = pose.legs.find((l) => l && l.side === 1);
        if (!legL || !legR) {
            fail(`previewPoses.${name}.legs должны иметь side = -1 и side = +1`);
            continue;
        }
        if (name !== 'rest') {
            const diff = (((legR.phaseU - legL.phaseU) % 1) + 1) % 1;
            if (!isFiniteNum(legL.phaseU) || !isFiniteNum(legR.phaseU) || Math.abs(diff - 0.5) > 1e-9) {
                fail(`previewPoses.${name} phaseU L (${legL.phaseU}) и R (${legR.phaseU}) не отличаются на 0.5 mod 1`);
            }
            if (isFiniteNum(pose.phaseU) && Math.abs(legL.phaseU - pose.phaseU) > 1e-9) {
                fail(`previewPoses.${name}.phaseU (${pose.phaseU}) != phaseU ноги L (${legL.phaseU})`);
            }
        }
        for (const legEntry of [legL, legR]) {
            const computed = legPoseLocal(legEntry.phaseU, legEntry.side, g, G);
            if (
                legEntry.hipX !== g.hipX ||
                Math.abs(legEntry.hipY - legEntry.side * g.hipAbsY) > 1e-9 ||
                !isFiniteNum(legEntry.angleRad) ||
                Math.abs(legEntry.angleRad - computed.theta) > 1e-9 ||
                !isFiniteNum(legEntry.scaleFactor) ||
                Math.abs(legEntry.scaleFactor - computed.sc) > 1e-9 ||
                !Array.isArray(legEntry.bootCenterLocal) ||
                legEntry.bootCenterLocal.length !== 2 ||
                Math.abs(legEntry.bootCenterLocal[0] - computed.bx) > 1e-9 ||
                Math.abs(legEntry.bootCenterLocal[1] - computed.by) > 1e-9
            ) {
                fail(
                    `previewPoses.${name} leg side=${legEntry.side} не совпадает с формулой походки на своём phaseU=${legEntry.phaseU}`
                );
            }
            if (name === 'rest') {
                if (
                    Math.abs(legEntry.phaseU - g.restPhaseU) > 1e-9 ||
                    Math.abs(legEntry.scaleFactor - g.restScaleFactor) > 1e-9 ||
                    Math.abs(legEntry.angleRad - legEntry.side * g.legBaseAngleAbsRad) > 1e-9
                ) {
                    fail(
                        'previewPoses.rest должна использовать angleRad = side*legBaseAngleAbsRad и scaleFactor = restScaleFactor при restPhaseU'
                    );
                }
            }
        }
        if (name === 'stride') {
            const dxSep = Math.abs(legL.bootCenterLocal[0] - legR.bootCenterLocal[0]);
            if (dxSep < 100) {
                fail(`previewPoses.stride лапы недостаточно противопоставлены по X (|dx|=${dxSep} < 100)`);
            }
        }
    }
}

export function checkZombieBossTextures(rootDir = defaultRootDir) {
    const errors = [];
    const dimsByKey = {};
    const expectedWebpFiles = ZOMBIE_BOSS_TEXTURE_SPECS.map((s) => path.basename(s.outFile)).toSorted();
    const expectedPngFiles = ZOMBIE_BOSS_TEXTURE_SPECS.map((s) => path.basename(s.srcFile)).toSorted();

    for (const spec of ZOMBIE_BOSS_TEXTURE_SPECS) {
        const pngPath = path.join(rootDir, spec.srcFile);
        const webpPath = path.join(rootDir, spec.outFile);
        if (!fs.existsSync(pngPath)) {
            errors.push(`нет ${spec.srcFile}`);
        } else {
            try {
                const png = readPngSize(fs.readFileSync(pngPath));
                if (png.width !== spec.width || png.height !== spec.height) {
                    errors.push(`${spec.srcFile}: PNG ${png.width}x${png.height} != ${spec.width}x${spec.height}`);
                }
            } catch (err) {
                errors.push(`${spec.srcFile}: ошибка заголовка PNG (${err.message})`);
            }
        }
        if (!fs.existsSync(webpPath)) {
            errors.push(`нет ${spec.outFile}`);
            continue;
        }
        try {
            const buf = fs.readFileSync(webpPath);
            const webp = webpSize(buf);
            dimsByKey[spec.key] = webp;
            if (webp.width !== spec.width || webp.height !== spec.height) {
                errors.push(`${spec.outFile}: WebP ${webp.width}x${webp.height} != ${spec.width}x${spec.height}`);
            }
            if (!webpHasAlpha(buf)) {
                errors.push(`${spec.outFile}: в заголовке WebP нет признака альфа-канала (VP8X/VP8L)`);
            }
        } catch (err) {
            errors.push(`${spec.outFile}: ошибка чтения WebP (${err.message})`);
        }
    }

    const texDir = path.join(rootDir, 'public/assets/texture');
    if (fs.existsSync(texDir)) {
        const found = fs
            .readdirSync(texDir)
            .filter((f) => f.startsWith('zombie-boss-') && f.endsWith('.webp'))
            .toSorted();
        if (found.join(',') !== expectedWebpFiles.join(',')) {
            errors.push(
                `набор zombie-boss-*.webp в public/assets/texture не совпадает: ожидалось [${expectedWebpFiles.join(', ')}], найдено [${found.join(', ')}]`
            );
        }
    }

    const srcDir = path.join(rootDir, 'tools/zombie-boss-src');
    if (fs.existsSync(srcDir)) {
        const pngs = fs
            .readdirSync(srcDir)
            .filter((f) => f.endsWith('.png'))
            .toSorted();
        if (pngs.join(',') !== expectedPngFiles.join(',')) {
            errors.push(
                `набор PNG в tools/zombie-boss-src не совпадает: ожидалось [${expectedPngFiles.join(', ')}], найдено [${pngs.join(', ')}]`
            );
        }
    }

    const manifestPath = path.join(rootDir, MANIFEST_REL);
    if (!fs.existsSync(manifestPath)) {
        errors.push(`нет ${MANIFEST_REL}`);
    } else {
        try {
            const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
            validateManifest(manifest, dimsByKey, errors);
        } catch (err) {
            errors.push(`ошибка чтения ${MANIFEST_REL}: ${err instanceof Error ? err.message : String(err)}`);
        }
    }

    return { ok: errors.length === 0, errors };
}

function runTool(cmd, args, label) {
    const res = spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 });
    if (res.error || res.status !== 0) {
        throw new Error(`${label} завершился с ошибкой: ${res.error?.message ?? res.stderr}`);
    }
    return res.stdout;
}

// Только при сборке (convert): проверяем фактический альфа-канал собранного WebP (декодируем WebP обратно).
function assertWebpAlphaSanity(webpPath, width, height, key) {
    const raw = spawnSync('convert', [webpPath, '-alpha', 'on', '-depth', '8', 'rgba:-'], {
        maxBuffer: 32 * 1024 * 1024
    });
    if (raw.error || raw.status !== 0 || raw.stdout.length !== width * height * 4) {
        throw new Error(`alpha sanity: не удалось декодировать RGBA ${webpPath}`);
    }
    const b = raw.stdout;
    const aAt = (x, y) => b[(y * width + x) * 4 + 3];
    if (aAt(0, 0) !== 0 || aAt(width - 1, 0) !== 0 || aAt(0, height - 1) !== 0 || aAt(width - 1, height - 1) !== 0) {
        throw new Error(`${webpPath}: углы кадра должны быть прозрачными (alpha = 0)`);
    }
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (aAt(x, y) > 128) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
        }
    }
    if (maxX < 0) throw new Error(`${webpPath}: пустой alpha bbox`);
    if (minX <= 0 || minY <= 0 || maxX >= width - 1 || maxY >= height - 1) {
        throw new Error(
            `${webpPath}: alpha bbox (${minX},${minY})..(${maxX},${maxY}) касается границы кадра ${width}x${height}`
        );
    }
    // Тонкая кромка: внешние 1 и 2 пикселя не должны образовывать непрозрачную рамку (пороги 0.5% и 2% от 255).
    for (const band of [1, 2]) {
        let sum = 0;
        let count = 0;
        for (let y = 0; y < height; y++) {
            for (let x = 0; x < width; x++) {
                if (x < band || x >= width - band || y < band || y >= height - band) {
                    sum += aAt(x, y);
                    count++;
                }
            }
        }
        const meanFrac = sum / (count * 255);
        const limit = band === 1 ? 0.005 : 0.02;
        if (!(meanFrac < limit)) {
            throw new Error(
                `${webpPath}: средняя альфа внешней полосы ${band}px = ${(meanFrac * 100).toFixed(3)}% (лимит < ${(limit * 100).toFixed(1)}%) — похоже на рамку фона`
            );
        }
    }
    if (key === 'leg') {
        let chromaticBad = 0;
        let maxSpread = 0;
        for (let i = 0; i < width * height; i++) {
            const a = b[i * 4 + 3];
            if (a <= 100) continue;
            const r = b[i * 4];
            const g = b[i * 4 + 1];
            const bl = b[i * 4 + 2];
            const mx = Math.max(r, g, bl);
            const mn = Math.min(r, g, bl);
            if (mx - mn > maxSpread) maxSpread = mx - mn;
            const greenCast = g > r + 35 && g > bl + 20;
            const magentaCast = bl > r + 40 && r > g + 10;
            const neonSpread = mx - mn > 95 && (g === mx || bl === mx);
            if (greenCast || magentaCast || neonSpread || mx - mn > 60) chromaticBad++;
        }
        console.log(
            `leg chromatic-artifact pixels (alpha>100): ${chromaticBad}, maxChannelSpread=${maxSpread}, alpha>128 bbox margins=[${minX},${minY},${width - 1 - maxX},${height - 1 - maxY}]`
        );
        if (chromaticBad > 0) {
            throw new Error(
                `${webpPath}: найдено ${chromaticBad} хроматических (зелёных/пурпурных/циан) пикселей на лапе`
            );
        }
    }
}

export function packZombieBossTextures(rootDir = defaultRootDir, options = {}) {
    const quality = options.quality ?? 90;
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-zombie-boss-'));
    try {
        const outputs = [];
        for (const spec of ZOMBIE_BOSS_TEXTURE_SPECS) {
            const srcPath = path.join(rootDir, spec.srcFile);
            if (!fs.existsSync(srcPath)) throw new Error(`Нет исходного PNG: ${srcPath}`);
            const ihdr = readPngSize(fs.readFileSync(srcPath));
            if (ihdr.width !== spec.width || ihdr.height !== spec.height) {
                throw new Error(`${spec.srcFile}: размер ${ihdr.width}x${ihdr.height} != ${spec.width}x${spec.height}`);
            }
            const tmpWebp = path.join(tmpDir, `${spec.key}.webp`);
            runTool(
                'cwebp',
                ['-q', String(quality), '-m', '6', '-sharp_yuv', '-alpha_q', '100', '-exact', srcPath, '-o', tmpWebp],
                `cwebp ${spec.key}`
            );
            assertWebpAlphaSanity(tmpWebp, spec.width, spec.height, spec.key);
            outputs.push({ outPath: path.join(rootDir, spec.outFile), buf: fs.readFileSync(tmpWebp) });
        }
        for (const item of outputs) fs.writeFileSync(item.outPath, item.buf);
        const check = checkZombieBossTextures(rootDir);
        if (!check.ok) throw new Error(`Проверка после упаковки не прошла: ${check.errors.join('; ')}`);
        return check;
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    const args = process.argv.slice(2);
    try {
        if (args.length === 1 && args[0] === '--check') {
            const check = checkZombieBossTextures();
            if (!check.ok) throw new Error(check.errors.join('; '));
            console.log('Zombie boss textures OK.');
        } else if (args.length === 0) {
            packZombieBossTextures();
            console.log('Zombie boss textures packed.');
        } else {
            throw new Error('Использование: node scripts/pack_zombie_boss_textures.mjs [--check]');
        }
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    }
}
