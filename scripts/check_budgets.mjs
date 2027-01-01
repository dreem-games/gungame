#!/usr/bin/env node
// Проверка бюджетов ТОЛЬКО критического пути открытия игры (по решению владельца «бюджет только на критический путь»):
// стартовый JS gzip и единый предагруз критического пути (текстуры, иконки, шрифт и 3 выстрела из sound/).
// Размеры sfx/ (фоновые SFX), music/ и общих public/assets/dist выводятся только информационно и никогда не валят бюджет.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

export const INITIAL_JS_GZIP_MAX_BYTES = 1_048_576;
export const CRITICAL_PRELOAD_MAX_BYTES = 4_194_304;
export const GUNS_IMAGE_MAX_BYTES = 128 * 1024;

export const CRITICAL_PRELOAD_SUBDIRS = ['texture', 'ui', 'font', 'sound'];

export function evaluateAssetBudgets(metrics) {
    const failures = [];
    const checkMax = (label, value, limit) => {
        if (!(Number.isFinite(value) && value <= limit)) {
            failures.push(`${label}: ${value} exceeds limit ${limit} (or not a finite number)`);
        }
    };
    checkMax('critical preload bytes', metrics.criticalPreloadBytes, CRITICAL_PRELOAD_MAX_BYTES);
    checkMax('guns image bytes', metrics.gunsImageBytes, GUNS_IMAGE_MAX_BYTES);
    checkMax('initial JS gzip bytes', metrics.initialJsGzipBytes ?? metrics.jsGzipBytes, INITIAL_JS_GZIP_MAX_BYTES);
    if ((metrics.wavInDistCount ?? 0) !== 0) failures.push(`dist contains .wav files: ${metrics.wavInDistCount}`);
    if ((metrics.atlasInDistCount ?? 0) !== 0) failures.push(`dist contains .atlas files: ${metrics.atlasInDistCount}`);
    if ((metrics.jsFileCount ?? 0) < 1) failures.push('dist contains no JS bundles');
    return { ok: failures.length === 0, failures };
}

export const evaluateBudgets = evaluateAssetBudgets;

function walkFiles(dir) {
    const out = [];
    if (!existsSync(dir)) return out;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, entry.name);
        if (entry.isDirectory()) out.push(...walkFiles(full));
        else if (entry.isFile()) out.push(full);
    }
    return out;
}

function sumFiles(files) {
    return files.reduce((sum, f) => sum + statSync(f).size, 0);
}

export function measureCriticalPreloadBytes(rootDir = process.cwd()) {
    let total = 0;
    for (const sub of CRITICAL_PRELOAD_SUBDIRS) {
        total += sumFiles(walkFiles(join(rootDir, 'public', 'assets', sub)));
    }
    return total;
}

export function measureBudgets(rootDir = process.cwd()) {
    const distDir = join(rootDir, 'dist');
    if (!existsSync(join(distDir, 'index.html'))) {
        throw new Error('dist/index.html не найден — сначала выполните npm run build');
    }
    const publicFiles = walkFiles(join(rootDir, 'public/assets'));
    const distFiles = walkFiles(distDir);
    const jsFiles = distFiles.filter((f) => f.endsWith('.js'));
    return {
        criticalPreloadBytes: measureCriticalPreloadBytes(rootDir),
        publicAssetsBytes: sumFiles(publicFiles),
        distBytes: sumFiles(distFiles),
        soundDirBytes: sumFiles(publicFiles.filter((f) => f.startsWith(join(rootDir, 'public/assets', 'sound')))),
        sfxDirBytes: sumFiles(publicFiles.filter((f) => f.startsWith(join(rootDir, 'public/assets', 'sfx')))),
        musicDirBytes: sumFiles(publicFiles.filter((f) => f.startsWith(join(rootDir, 'public/assets', 'music')))),
        gunsImageBytes: publicFiles
            .filter((f) => /ui[\\/]guns\.webp$/.test(f))
            .reduce((sum, f) => sum + statSync(f).size, 0),
        wavInDistCount: distFiles.filter((f) => f.endsWith('.wav')).length,
        atlasInDistCount: distFiles.filter((f) => f.endsWith('.atlas')).length,
        initialJsGzipBytes: jsFiles.reduce((sum, f) => sum + gzipSync(readFileSync(f), { level: 9 }).length, 0),
        jsFileCount: jsFiles.length
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        const metrics = measureBudgets();
        const result = evaluateAssetBudgets(metrics);
        console.log(JSON.stringify(metrics, null, 2));
        if (!result.ok) {
            console.error(`Budget failures:\n${result.failures.join('\n')}`);
            process.exitCode = 1;
        } else {
            console.log('Critical preload and JS gzip budgets OK.');
        }
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    }
}
