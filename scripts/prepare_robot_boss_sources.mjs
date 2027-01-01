#!/usr/bin/env node
// РУЧНОЙ скрипт (не вызывается pack_*/тестами/CI): готовит 8 PNG в tools/robot-boss-src/ из сырых холстов tmp/robot_boss/.
// 7 слоёв тела/головы/рук: crop холста 2048x2048 -> Lanczos resize до точных размеров таблицы (round(crop*0.18)).
// leg.png: процедурный SDF 128x72 с 4x4 суперсемплингом, записанный через convert из сырого RGBA.
// После prepare соберите WebP и manifest.json командой: node scripts/pack_robot_boss_textures.mjs
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readPngSize } from './pack_textures.mjs';

const defaultRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const LAYER_SOURCES = [
    { name: 'torso-ok', src: 'body_ok.png', crop: [72, 552, 882, 944] },
    { name: 'torso-dmg', src: 'body_damaged.png', crop: [72, 552, 882, 944] },
    { name: 'head', src: 'head.png', crop: [285, 740, 568, 568] },
    { name: 'arm-l-ok', src: 'l_arm_or.png', crop: [366, 354, 1544, 390] },
    { name: 'arm-l-dmg', src: 'l_arm_damaged.png', crop: [366, 354, 1544, 390] },
    { name: 'arm-r-ok', src: 'r_arm_ok.png', crop: [367, 1274, 1544, 421] },
    { name: 'arm-r-dmg', src: 'r_arm_damaged.png', crop: [367, 1274, 1544, 421] }
];

const LW = 128;
const LH = 72;
const HX = 16;
const HY = 36;

function sdPoly(px, py, pts) {
    let inside = false;
    let d = 1e9;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i];
        const [xj, yj] = pts[j];
        if (yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi) + xi) inside = !inside;
        const dx = xj - xi;
        const dy = yj - yi;
        const t = Math.max(0, Math.min(1, ((px - xi) * dx + (py - yi) * dy) / (dx * dx + dy * dy)));
        d = Math.min(d, Math.hypot(px - (xi + t * dx), py - (yi + t * dy)));
    }
    return inside ? -d : d;
}

function metal(u, lo = 32, hi = 112) {
    const spec = 0.6 * Math.exp(-((u + 0.35) ** 2) / 0.1) + 0.4 * (1 - Math.abs(u));
    const v = lo + (hi - lo) * Math.max(0, Math.min(1, spec));
    return [v, v + 3, v + 7];
}

function robotLegShade(x, y) {
    const out = [0, 0, 0, 0];
    const over = (col, alpha) => {
        if (alpha <= 0) return;
        const a = Math.max(0, Math.min(1, alpha));
        const pa = out[3] / 255;
        const oa = a + pa * (1 - a);
        for (let c = 0; c < 3; c++) out[c] = (col[c] * a + out[c] * pa * (1 - a)) / oa;
        out[3] = oa * 255;
    };
    const aaShape = (sd, colFn) => {
        const a = Math.max(0, Math.min(1, 0.5 - sd));
        if (a > 0) over(colFn(sd), a);
    };
    const sdC = (cx, cy, r) => Math.hypot(x - cx, y - cy) - r;
    const bootPts = [
        [HX + 68, HY - 14],
        [HX + 97, HY - 16],
        [HX + 106, HY - 11],
        [HX + 106, HY + 11],
        [HX + 97, HY + 16],
        [HX + 68, HY + 14]
    ];
    aaShape(sdPoly(x, y, bootPts), (sd) => {
        if (sd > -1.3) return [22, 24, 28];
        let col = metal((y - HY) / 15, 34, 108);
        for (const gx of [HX + 80, HX + 88, HX + 96]) {
            if (Math.abs(x - gx) < 1.0 && Math.abs(y - HY) < 12) col = [18, 20, 24];
        }
        if (x > HX + 100) col = [58, 62, 68];
        if (x < HX + 72) col = [30, 33, 38];
        return col;
    });
    for (const sy of [-12.5, 12.5]) {
        const cy = HY + sy;
        aaShape(Math.max(Math.abs(y - cy) - 3.4, Math.max(HX + 2 - x, x - (HX + 26))), () =>
            (y - cy) / 3.4 < -0.25 ? [118, 124, 132] : [66, 71, 78]
        );
        aaShape(Math.max(Math.abs(y - cy) - 2.0, Math.max(HX + 25 - x, x - (HX + 58))), () => {
            const u = (y - cy) / 2.0;
            return u < -0.25 ? [204, 210, 218] : u < 0.45 ? [152, 159, 168] : [96, 102, 110];
        });
    }
    const shinPts = [
        [HX + 50, HY - 10],
        [HX + 74, HY - 11.5],
        [HX + 76, HY - 9],
        [HX + 76, HY + 9],
        [HX + 74, HY + 11.5],
        [HX + 50, HY + 10]
    ];
    aaShape(sdPoly(x, y, shinPts), (sd) => {
        if (sd > -1.3) return [25, 27, 31];
        let col = metal((y - HY) / 11, 34, 116);
        if (x > HX + 56 && x < HX + 66 && (Math.abs(y - (HY - 4)) < 1.2 || Math.abs(y - (HY + 4)) < 1.2))
            col = [16, 18, 22];
        return col;
    });
    const thighPts = [
        [HX - 1, HY - 9.5],
        [HX + 44, HY - 8],
        [HX + 44, HY + 8],
        [HX - 1, HY + 9.5]
    ];
    aaShape(sdPoly(x, y, thighPts), (sd) => {
        if (sd > -1.2) return [24, 26, 30];
        let col = metal((y - HY) / 9, 30, 110);
        if (Math.abs(x - (HX + 28)) < 0.8) col = [22, 24, 28];
        return col;
    });
    aaShape(sdC(HX + 47, HY, 10.5), (sd) => {
        if (sd > -1.4) return [26, 28, 32];
        if (sdC(HX + 47, HY, 4.5) < 0) return [50, 54, 60];
        return metal((y - HY) / 10, 36, 124);
    });
    aaShape(sdC(HX, HY, 13), (sd) => {
        if (sd > -1.6) return [24, 26, 30];
        if (sdC(HX, HY, 7.5) < 0) {
            for (const [bx, by] of [
                [HX - 5.2, HY - 5.2],
                [HX + 5.2, HY - 5.2],
                [HX - 5.2, HY + 5.2],
                [HX + 5.2, HY + 5.2]
            ]) {
                if (sdC(bx, by, 1.3) < 0) return [172, 178, 186];
            }
            return [58, 63, 70];
        }
        if (sdC(HX, HY, 3.5) < 0) return [34, 37, 42];
        return metal((y - HY) / 13, 40, 130);
    });
    return out;
}

function renderLegRgba() {
    const SS = 4;
    const rgba = Buffer.alloc(LW * LH * 4);
    for (let y = 0; y < LH; y++) {
        for (let x = 0; x < LW; x++) {
            let sr = 0;
            let sg = 0;
            let sb = 0;
            let sa = 0;
            for (let sy = 0; sy < SS; sy++) {
                for (let sx = 0; sx < SS; sx++) {
                    const c = robotLegShade(x + (sx + 0.5) / SS, y + (sy + 0.5) / SS);
                    const af = c[3] / 255;
                    sr += c[0] * af;
                    sg += c[1] * af;
                    sb += c[2] * af;
                    sa += af;
                }
            }
            const p = (y * LW + x) * 4;
            rgba[p + 3] = Math.round((sa / (SS * SS)) * 255);
            if (sa > 1e-6) {
                rgba[p] = Math.round(sr / sa);
                rgba[p + 1] = Math.round(sg / sa);
                rgba[p + 2] = Math.round(sb / sa);
            }
        }
    }
    return rgba;
}

function convertOrThrow(args, label, input) {
    const res = spawnSync('convert', args, { input, maxBuffer: 64 * 1024 * 1024 });
    if (res.error || res.status !== 0) {
        throw new Error(`${label} завершился с ошибкой: ${res.error?.message ?? res.stderr}`);
    }
    return res.stdout;
}

function assertSourcePngMargins(pngPath, width, height, label) {
    const ihdr = readPngSize(fs.readFileSync(pngPath));
    if (ihdr.width !== width || ihdr.height !== height) {
        throw new Error(`${label}: PNG ${ihdr.width}x${ihdr.height} != ${width}x${height}`);
    }
    const b = convertOrThrow([pngPath, '-alpha', 'on', '-depth', '8', 'rgba:-'], `decode ${label}`);
    if (b.length !== width * height * 4) throw new Error(`${label}: неверный размер RGBA`);
    let minX = width;
    let minY = height;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            if (b[(y * width + x) * 4 + 3] > 128) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
        }
    }
    const margins = [minX, minY, width - 1 - maxX, height - 1 - maxY];
    if (maxX < 0 || margins.some((m) => m < 2)) {
        throw new Error(`${label}: неверные alpha-поля ${JSON.stringify(margins)}`);
    }
    return margins;
}

export function prepareRobotBossSources(rootDir = defaultRootDir) {
    const srcRoot = path.join(rootDir, 'tmp/robot_boss');
    const outDir = path.join(rootDir, 'tools/robot-boss-src');
    fs.mkdirSync(outDir, { recursive: true });
    const written = [];
    for (const item of LAYER_SOURCES) {
        const srcPath = path.join(srcRoot, item.src);
        if (!fs.existsSync(srcPath)) throw new Error(`Нет исходного холста: ${srcPath}`);
        const [x, y, cw, ch] = item.crop;
        const w = Math.round(cw * 0.18);
        const h = Math.round(ch * 0.18);
        const outPng = path.join(outDir, `${item.name}.png`);
        convertOrThrow(
            [
                srcPath,
                '-crop',
                `${cw}x${ch}+${x}+${y}`,
                '+repage',
                '-filter',
                'Lanczos',
                '-resize',
                `${w}x${h}!`,
                `PNG32:${outPng}`
            ],
            `crop ${item.name}`
        );
        const margins = assertSourcePngMargins(outPng, w, h, item.name);
        written.push({ png: `${item.name}.png`, width: w, height: h, margins });
    }
    const legPng = path.join(outDir, 'leg.png');
    convertOrThrow(['-size', `${LW}x${LH}`, '-depth', '8', 'rgba:-', `PNG32:${legPng}`], 'leg png', renderLegRgba());
    const legMargins = assertSourcePngMargins(legPng, LW, LH, 'leg');
    written.push({ png: 'leg.png', width: LW, height: LH, margins: legMargins });
    return { outDir, count: written.length, files: written };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const r = prepareRobotBossSources();
    console.log(JSON.stringify({ outDir: r.outDir, count: r.count }));
}
