#!/usr/bin/env node
// РУЧНОЙ скрипт (не вызывается pack_*/тестами/CI): готовит 16 PNG в tools/zombie-variants-src/ из tmp/zombie/zombie_b и zombie_c.
// Только вывод PNG (плюс проверки масок/PCA/посадки головы). cwebp запускает pack_zombie_variants_textures.mjs.
// После prepare выполните: node scripts/pack_zombie_variants_textures.mjs
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { readPngSize } from './pack_textures.mjs';

const defaultRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const LIVING = [
    { key: 'zombie-b-torso', src: 'zombie_b/body.png', crop: [204, 412, 643, 1245], pivot: [479.5, 1023] },
    { key: 'zombie-b-head', src: 'zombie_b/head.png', crop: [332, 768, 633, 512], pivot: [525, 1021] },
    { key: 'zombie-b-arm-u', src: 'zombie_b/left_arm.png', crop: [366, 378, 1504, 406], pivot: [545, 665] },
    { key: 'zombie-b-arm-l', src: 'zombie_b/right_arm.png', crop: [326, 1256, 1555, 413], pivot: [545, 1425] },
    { key: 'zombie-c-torso', src: 'zombie_c/body.png', crop: [204, 418, 611, 1245], pivot: [479.5, 1023] },
    { key: 'zombie-c-head-a', src: 'zombie_c/head_a.png', crop: [330, 770, 664, 496], pivot: [525, 1021] },
    { key: 'zombie-c-head-b', src: 'zombie_c/head_b.png', crop: [330, 770, 664, 496], pivot: [525, 1021] },
    {
        key: 'zombie-c-head-h',
        src: null,
        alignedHelmet: true,
        crop: [330, 770, 664, 496],
        pivot: [525, 1021]
    },
    {
        key: 'zombie-c-arm-u',
        src: 'zombie_c/Gemini_Generated_Image_9aa54284b4affc5d (2).png',
        crop: [215, 378, 1655, 479],
        pivot: [545, 665]
    },
    { key: 'zombie-c-arm-l', src: 'zombie_c/arm_r.png', crop: [225, 1214, 1656, 468], pivot: [545, 1425] }
];

// Включительные координаты связных компонент на листе 2688x1512; кроп с запасом 8 px, поворот PCA на горизонталь и 180° (голова +X).
const CORPSES = [
    {
        key: 'zombie-b-corpse-1',
        sheet: 'zombie_b/Gemini_Generated_Image_bd273f2a14a8fdb3.png',
        offset: 0,
        box: [80, 410, 1328, 1120],
        angle: -1.33,
        rw: 474,
        rh: 272,
        bodyWidthPx: 471,
        expectBareRed: false
    },
    {
        key: 'zombie-b-corpse-2',
        sheet: 'zombie_b/Gemini_Generated_Image_bd273f2a14a8fdb3.png',
        offset: 1344,
        box: [1434, 476, 2586, 1096],
        angle: -4.47,
        rw: 496,
        rh: 255,
        bodyWidthPx: 494,
        expectBareRed: false
    },
    {
        key: 'zombie-c-corpse-1',
        sheet: 'zombie_c/dead.png',
        offset: 0,
        box: [96, 506, 1242, 1114],
        angle: -7.39,
        rw: 496,
        rh: 264,
        bodyWidthPx: 494,
        expectBareRed: true
    },
    {
        key: 'zombie-c-corpse-2',
        sheet: 'zombie_c/dead.png',
        offset: 1344,
        box: [1364, 388, 2602, 1190],
        angle: -1.28,
        rw: 418,
        rh: 272,
        bodyWidthPx: 415,
        expectBareRed: true
    }
];

function exec(cmd, args, input) {
    return execFileSync(cmd, args, { input, maxBuffer: 64 * 1024 * 1024 });
}

function decodeRgba(file, width, height) {
    const out = exec('convert', [file, '-alpha', 'on', '-depth', '8', 'rgba:-']);
    if (out.length !== width * height * 4) throw new Error(`RGBA размер не совпадает для ${file}`);
    return out;
}

function maskMetrics(buf, w, h) {
    let minX = w;
    let minY = h;
    let maxX = -1;
    let maxY = -1;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (buf[(y * w + x) * 4 + 3] > 128) {
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
        }
    }
    if (maxX < 0) throw new Error('Пустая альфа-маска');
    let sx = 0;
    let sy = 0;
    let n = 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (buf[(y * w + x) * 4 + 3] >= 128) {
                sx += x;
                sy += y;
                n++;
            }
        }
    }
    const cx = sx / n;
    const cy = sy / n;
    let vxx = 0;
    let vyy = 0;
    let vxy = 0;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            if (buf[(y * w + x) * 4 + 3] >= 128) {
                const dx = x - cx;
                const dy = y - cy;
                vxx += dx * dx;
                vyy += dy * dy;
                vxy += dx * dy;
            }
        }
    }
    // Формула плана: угол в градусах = -atan2(2*covXY, varX - varY) / 2 (величина пропорциональна 1/N и сокращается в atan2).
    const rotationDeg = (-Math.atan2(2 * vxy, vxx - vyy) / 2) * (180 / Math.PI);
    const principalDeg = (0.5 * Math.atan2(2 * vxy, vxx - vyy) * 180) / Math.PI;
    return {
        minX,
        minY,
        maxX,
        maxY,
        bodyWidthPx: maxX - minX + 1,
        margins: [minX, minY, w - 1 - maxX, h - 1 - maxY],
        rotationDeg,
        principalDeg
    };
}

function zoneMeanRgb(buf, w, x0, x1, y0, y1) {
    let r = 0;
    let g = 0;
    let b = 0;
    let n = 0;
    let red = 0;
    for (let y = y0; y <= y1; y++) {
        for (let x = x0; x <= x1; x++) {
            const o = (y * w + x) * 4;
            if (buf[o + 3] > 128) {
                r += buf[o];
                g += buf[o + 1];
                b += buf[o + 2];
                n++;
                if (buf[o] > buf[o + 1] + 30) red++;
            }
        }
    }
    if (n === 0) throw new Error('Пустая зона RGB');
    return { r: r / n, g: g / n, b: b / n, redPx: red };
}

function drawRgbaPng(dir, name, W, H, shade) {
    const a = Buffer.alloc(W * H * 4);
    for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
            const sum = [0, 0, 0];
            let n = 0;
            for (let i = 0; i < 16; i++) {
                const c = shade(x + ((i % 4) + 0.5) / 4, y + (Math.floor(i / 4) + 0.5) / 4);
                if (c) {
                    n++;
                    for (let j = 0; j < 3; j++) sum[j] += c[j];
                }
            }
            if (n) {
                a.set([...sum.map((v) => Math.round(v / n)), Math.round((n * 255) / 16)], 4 * (y * W + x));
            }
        }
    }
    const p = `${dir}/${name}`;
    exec('convert', ['-size', `${W}x${H}`, '-depth', '8', 'rgba:-', `PNG32:${p}.png`], a);
    return a;
}

export function prepareZombieVariantSources(rootDir = defaultRootDir) {
    const srcBase = path.join(rootDir, 'tmp/zombie');
    const outDir = path.join(rootDir, 'tools/zombie-variants-src');
    fs.mkdirSync(outDir, { recursive: true });
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'prepare-zvariants-'));
    const summary = [];

    try {
        // 1. Выравнивание крупного рендера головы в шлеме на холст 2048x2048 (рецепт III.1).
        const helmSrc = path.join(srcBase, 'zombie_c/head_helmet.png');
        const alignedHelmetPath = path.join(tmpDir, 'head_helmet_aligned.png');
        exec('convert', [
            helmSrc,
            '-crop',
            '1517x1137+271+464',
            '+repage',
            '-filter',
            'Lanczos',
            '-resize',
            '576x432!',
            '-background',
            'none',
            '-gravity',
            'NorthWest',
            '-extent',
            '2048x2048-344-806',
            `PNG32:${alignedHelmetPath}`
        ]);
        const alignedRgba = decodeRgba(alignedHelmetPath, 2048, 2048);
        let ellipseIn = 0;
        let ellipseTotal = 0;
        for (let y = 1022 - 175; y <= 1022 + 175; y++) {
            for (let x = 560 - 195; x <= 560 + 195; x++) {
                const u = (x - 560) / 195;
                const v = (y - 1022) / 175;
                if (u * u + v * v <= 1) {
                    ellipseTotal++;
                    if (alignedRgba[(y * 2048 + x) * 4 + 3] >= 128) ellipseIn++;
                }
            }
        }
        const ellipseCoverage = ellipseIn / ellipseTotal;
        if (ellipseCoverage < 0.99) {
            throw new Error(`Эллипс купола не покрыт каской на 99% (факт ${ellipseCoverage.toFixed(4)})`);
        }
        summary.push({ check: 'helmetEllipseAlphaCoverage', value: Number(ellipseCoverage.toFixed(5)) });

        // 2. Живые слои b и c (crop по таблице, Lanczos resize round(crop*0.19)).
        for (const item of LIVING) {
            const [x, y, cw, ch] = item.crop;
            const w = Math.round(cw * 0.19);
            const h = Math.round(ch * 0.19);
            const src = item.alignedHelmet ? alignedHelmetPath : path.join(srcBase, item.src);
            if (!fs.existsSync(src)) throw new Error(`Нет исходника слоя: ${src}`);
            const outPng = path.join(outDir, `${item.key}.png`);
            exec('convert', [
                src,
                '-crop',
                `${cw}x${ch}+${x}+${y}`,
                '+repage',
                '-filter',
                'Lanczos',
                '-resize',
                `${w}x${h}!`,
                `PNG32:${outPng}`
            ]);
            const ihdr = readPngSize(fs.readFileSync(outPng));
            if (ihdr.width !== w || ihdr.height !== h) throw new Error(`${item.key}: размер PNG не совпал`);
            const b = decodeRgba(outPng, w, h);
            const m = maskMetrics(b, w, h);
            if (m.margins.some((v) => v < 2))
                throw new Error(`${item.key}: малые alpha-поля ${JSON.stringify(m.margins)}`);
            // Пивот лежит строго внутри origin живого слоя (originX/Y в (0,1)).
            const ox = (item.pivot[0] - x) / cw;
            const oy = (item.pivot[1] - y) / ch;
            if (!(ox > 0 && ox < 1 && oy > 0 && oy < 1)) throw new Error(`${item.key}: pivot вне (0,1)`);
            summary.push({ key: item.key, width: w, height: h, margins: m.margins });
        }

        // 3. Четыре трупа: раздел листа по x=1344, кроп включительных координат с запасом 8, поворот по PCA, 180° (голова +X), fit в 512x288.
        for (const c of CORPSES) {
            const sheetPath = path.join(srcBase, c.sheet);
            if (!fs.existsSync(sheetPath)) throw new Error(`Нет листа трупов: ${sheetPath}`);
            const halfPath = path.join(tmpDir, `${c.key}-half.png`);
            exec('convert', [sheetPath, '-crop', `1344x1512+${c.offset}+0`, '+repage', `PNG32:${halfPath}`]);
            const [x, y, X, Y] = c.box;
            const cw = X - x + 17;
            const ch = Y - y + 17;
            const left = x - 8 - c.offset;
            const top = y - 8;
            const prePath = path.join(tmpDir, `${c.key}-pre.png`);
            exec('convert', [halfPath, '-crop', `${cw}x${ch}+${left}+${top}`, '+repage', `PNG32:${prePath}`]);
            const preBuf = decodeRgba(prePath, cw, ch);
            const measuredAngle = Number(maskMetrics(preBuf, cw, ch).rotationDeg.toFixed(2));
            if (measuredAngle !== c.angle) {
                throw new Error(`${c.key}: PCA угол ${measuredAngle} != зафиксированному ${c.angle}`);
            }
            const rotPath = path.join(tmpDir, `${c.key}-rot.png`);
            exec('convert', [
                prePath,
                '-background',
                'none',
                '-rotate',
                String(c.angle),
                '-trim',
                '+repage',
                '-rotate',
                '180',
                '-trim',
                '+repage',
                `PNG32:${rotPath}`
            ]);
            const outPng = path.join(outDir, `${c.key}.png`);
            exec('convert', [
                rotPath,
                '-filter',
                'Lanczos',
                '-resize',
                `${c.rw}x${c.rh}!`,
                '-background',
                'none',
                '-gravity',
                'center',
                '-extent',
                '512x288',
                `PNG32:${outPng}`
            ]);
            const fin = decodeRgba(outPng, 512, 288);
            const m = maskMetrics(fin, 512, 288);
            if (Math.abs(m.principalDeg) >= 0.1) throw new Error(`${c.key}: PCA после сборки ${m.principalDeg}°`);
            if (m.margins.some((v) => v < 8)) throw new Error(`${c.key}: поле < 8 px ${JSON.stringify(m.margins)}`);
            if (m.bodyWidthPx !== c.bodyWidthPx) {
                throw new Error(`${c.key}: bodyWidthPx ${m.bodyWidthPx} != ${c.bodyWidthPx}`);
            }
            const span = m.maxX - m.minX;
            const lMean = zoneMeanRgb(
                fin,
                512,
                m.minX,
                Math.round(m.minX + 0.15 * span),
                Math.round(288 * 0.28),
                Math.round(288 * 0.72)
            );
            const rMean = zoneMeanRgb(
                fin,
                512,
                Math.round(m.minX + 0.78 * span),
                m.maxX,
                Math.round(288 * 0.28),
                Math.round(288 * 0.72)
            );
            if (!(rMean.r > lMean.r && rMean.g > lMean.g)) throw new Error(`${c.key}: голова не на +X`);
            if (c.expectBareRed && !(rMean.g < 80 && rMean.redPx > 100)) {
                throw new Error(`${c.key}: голова трупа c не босая/без крови`);
            }
            summary.push({
                key: c.key,
                angle: measuredAngle,
                pcaAfterDeg: Number(m.principalDeg.toFixed(4)),
                bodyWidthPx: m.bodyWidthPx,
                margins: m.margins
            });
        }
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    // 4. Общая нога зомби 128x40 (только PNG; cwebp делает pack).
    const legRgba = drawRgbaPng(outDir, 'zombie-leg', 128, 40, (x, y) => {
        const t = y - 20;
        const h = Math.abs(t);
        if (x >= 64 && x <= 100 && h < 9 - Math.max(0, x - 94) * 0.55) {
            if (x < 66 || x > 98 || h > 7 - Math.max(0, x - 94) * 0.55) return [23, 21, 19];
            if (x < 93 && Math.abs(((x - 66) % 7) - 3) < 1 && h < 6) return [24, 22, 20];
            const v = 52 - 2 * t;
            return [v, v - 5, v - 9];
        }
        if (x >= 6 && x < 68 && h < 8 - (x - 6) / 40) {
            const v = h > 6 - (x - 6) / 40 ? 30 : 62 - 2 * t + 6 * Math.cos(x * 0.45);
            return [v, v - 3, v - 6];
        }
    });
    const hipAlpha = legRgba[(20 * 128 + 16) * 4 + 3];
    const footAlpha = legRgba[(20 * 128 + 82) * 4 + 3];
    if (hipAlpha < 250 || footAlpha < 250)
        throw new Error('zombie-leg: бедро (16,20) или центр стопы (82,20) прозрачны');

    // 5. Отлетающая каска 77x70: силуэт эллипса из выровненной маски, палитра купола с кантом и заклёпками (без пикселей лица).
    const helmRgba = drawRgbaPng(outDir, 'zombie-helmet', 77, 70, (x, y) => {
        const u = ((406 * x) / 77 - 203) / 195;
        const v = ((366 * y) / 70 - 183) / 175;
        const r = Math.hypot(u, v);
        if (r > 1) return;
        if (r > 0.95 || Math.abs(r - 0.82) < 0.022) return [57, 39, 23];
        if (r > 0.82 && Math.cos(12 * Math.atan2(v, u)) > 0.97) return [236, 192, 119];
        const k =
            0.58 +
            0.55 * Math.sqrt(1 - r * r) -
            0.23 * v +
            0.11 * u +
            0.23 * Math.exp(-((u - 0.22) ** 2 + (v + 0.42) ** 2) * 15) +
            0.018 * Math.sin(71 * u + 23 * v);
        return [162, 112, 52].map((c) => Math.min(255, c * k));
    });
    for (let i = 0; i < helmRgba.length; i += 4) {
        if (helmRgba[i + 3] > 0 && !(helmRgba[i] > helmRgba[i + 1] && helmRgba[i + 1] > helmRgba[i + 2])) {
            throw new Error('zombie-helmet: исходный пиксель вне латунной палитры (риск пикселей лица)');
        }
    }

    const expectedCount = 16;
    const pngCount = fs.readdirSync(outDir).filter((f) => f.endsWith('.png')).length;
    if (pngCount !== expectedCount) throw new Error(`Ожидалось ${expectedCount} PNG в ${outDir}, найдено ${pngCount}`);
    return { outDir, count: pngCount, summary };
}

export const prepareZombieVariantsSources = prepareZombieVariantSources;

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const r = prepareZombieVariantSources();
    console.log(JSON.stringify({ outDir: r.outDir, count: r.count }));
}
