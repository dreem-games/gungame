#!/usr/bin/env node
// Проверка бюджетов ресурсов и JS-бандла по реальным файлам dist/ и public/assets/.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { gzipSync } from 'node:zlib';

export const PUBLIC_ASSETS_MAX_BYTES = 1.2 * 1024 * 1024;
export const DIST_MAX_BYTES = 2.5 * 1024 * 1024;
export const SOUNDS_MAX_BYTES = 260 * 1024;
export const GUNS_IMAGE_MAX_BYTES = 30 * 1024;
export const INITIAL_JS_GZIP_MAX_BYTES = 420 * 1024;

export function evaluateAssetBudgets(metrics) {
    const failures = [];
    const checkMax = (label, value, limit) => {
        if (!(value <= limit)) failures.push(`${label}: ${value} > ${limit}`);
    };
    checkMax('public/assets bytes', metrics.publicAssetsBytes, PUBLIC_ASSETS_MAX_BYTES);
    checkMax('dist bytes', metrics.distBytes, DIST_MAX_BYTES);
    checkMax('sound directory bytes', metrics.soundDirBytes, SOUNDS_MAX_BYTES);
    checkMax('guns image bytes', metrics.gunsImageBytes, GUNS_IMAGE_MAX_BYTES);
    checkMax(
        'initial JS gzip bytes',
        metrics.initialJsGzipBytes ?? metrics.jsGzipBytes ?? 0,
        INITIAL_JS_GZIP_MAX_BYTES
    );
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

export function measureBudgets(rootDir = process.cwd()) {
    const distDir = join(rootDir, 'dist');
    if (!existsSync(join(distDir, 'index.html'))) {
        throw new Error('dist/index.html не найден — сначала выполните npm run build');
    }
    const publicFiles = walkFiles(join(rootDir, 'public/assets'));
    const distFiles = walkFiles(distDir);
    const jsFiles = distFiles.filter((f) => f.endsWith('.js'));
    return {
        publicAssetsBytes: publicFiles.reduce((sum, f) => sum + statSync(f).size, 0),
        distBytes: distFiles.reduce((sum, f) => sum + statSync(f).size, 0),
        soundDirBytes: publicFiles
            .filter((f) => f.includes(`${join('assets', 'sound')}`) || f.includes('/sound/'))
            .reduce((sum, f) => sum + statSync(f).size, 0),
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
            console.log('Asset and JS gzip budgets OK.');
        }
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    }
}
