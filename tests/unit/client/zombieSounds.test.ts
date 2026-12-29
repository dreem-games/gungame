import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { CRITICAL_PRELOAD_MAX_BYTES, measureCriticalPreloadBytes } from '../../../scripts/check_budgets.mjs';
import { SFX_SPECS, checkPackedSfx, readVorbisStreamInfo } from '../../../scripts/pack_sfx.mjs';
import {
    DEFAULT_VIEW_RADIUS,
    IMPACT_CONCRETE_INTERVAL_MS,
    IMPACT_CONCRETE_VOLUME,
    IMPACT_FLESH_INTERVAL_MS,
    IMPACT_FLESH_VOLUME,
    IMPACT_METAL_INTERVAL_MS,
    IMPACT_METAL_VOLUME,
    IMPACT_SOUND_FAR_RATIO,
    IMPACT_SOUND_MAX_DIST,
    IMPACT_WOOD_INTERVAL_MS,
    IMPACT_WOOD_VOLUME,
    ZOMBIE_AGGRO_EVENT_COOLDOWN_MS,
    ZOMBIE_AGGRO_SCREAM_INTERVAL_MS,
    ZOMBIE_GUNSHOT_HEARING_RANGE,
    ZOMBIE_SCREAM_FAR_RATIO,
    ZOMBIE_SCREAM_MAX_HEAR_DIST,
    ZOMBIE_SCREAM_VOLUME
} from '../../../shared/constants.ts';

const rootDir = fileURLToPath(new URL('../../../', import.meta.url));

const EXPECTED_NEW_OGG = [
    'zombie_growl',
    'zombie_scream',
    'impact_flesh',
    'impact_metal',
    'impact_wood',
    'impact_concrete',
    'boss_step',
    'boss_dodge',
    'boss_roar',
    'boss_heart_ok',
    'boss_heart_high',
    'boss_heart_fire'
];

test('pack_sfx: 12 новых .ogg в HQ 44 100 Гц mono на месте с OggS, старые zombie_bite/zombie_hurt удалены, 23 .ogg в критическом бюджете', () => {
    assert.deepEqual(
        SFX_SPECS.map((s) => s.key),
        EXPECTED_NEW_OGG
    );
    assert.deepEqual(checkPackedSfx(rootDir), { ok: true, errors: [] });

    const soundDir = path.join(rootDir, 'public/assets/sound');
    const files = fs.readdirSync(soundDir);
    assert.ok(!files.some((f) => f.endsWith('.wav')), 'в public/assets/sound не должно быть .wav');
    assert.ok(!files.includes('zombie_bite.ogg') && !files.includes('zombie_hurt.ogg'));

    const oggFiles = files.filter((f) => f.endsWith('.ogg'));
    assert.equal(oggFiles.length, 23, 'ровно 23 .ogg (11 базовых + 12 новых)');

    // Критический путь включает sound/ и НЕ включает music/ — общий бюджет критического предагруза проходит.
    assert.ok(measureCriticalPreloadBytes(rootDir) <= CRITICAL_PRELOAD_MAX_BYTES);
    for (const key of EXPECTED_NEW_OGG) {
        const buf = fs.readFileSync(path.join(soundDir, `${key}.ogg`));
        assert.equal(buf.subarray(0, 4).toString('ascii'), 'OggS', `${key}.ogg начинается с OggS`);
        assert.ok(buf.length > 2000, `${key}.ogg содержит реальные аудиоданные, а не пустой контейнер`);
        assert.deepEqual(
            readVorbisStreamInfo(buf),
            { sampleRate: 44_100, channels: 1 },
            `${key}.ogg в HQ 44 100 Гц mono`
        );
    }
});

test('pack_sfx --check: CLI завершается с кодом 0 при пустом PATH (ffmpeg не вызывается) и не меняет файлы', () => {
    const soundDir = path.join(rootDir, 'public/assets/sound');
    const snapshotBefore = new Map<string, { size: number; mtimeMs: number }>();
    for (const f of fs.readdirSync(soundDir)) {
        const st = fs.statSync(path.join(soundDir, f));
        snapshotBefore.set(f, { size: st.size, mtimeMs: st.mtimeMs });
    }

    const res = spawnSync(process.execPath, [path.join(rootDir, 'scripts/pack_sfx.mjs'), '--check'], {
        env: { ...process.env, PATH: '' },
        encoding: 'utf8'
    });
    assert.equal(res.error, undefined, `дочерний процесс запущен: ${res.error?.message ?? ''}`);
    assert.equal(res.status, 0, `--check прошёл без ffmpeg (stderr: ${res.stderr})`);
    assert.match(res.stdout, /Packed SFX OK/);

    const afterFiles = fs.readdirSync(soundDir);
    assert.equal(afterFiles.length, snapshotBefore.size, 'число файлов после --check не изменилось');
    for (const [f, prev] of snapshotBefore) {
        const st = fs.statSync(path.join(soundDir, f));
        assert.equal(st.size, prev.size, `${f}: размер не изменился`);
        assert.equal(st.mtimeMs, prev.mtimeMs, `${f}: время изменения не тронуто (--check ничего не пишет)`);
    }
});

test('tools/sfx-src: 11 исходных WAV с заголовками RIFF/WAVE и README на месте', () => {
    const srcDir = path.join(rootDir, 'tools/sfx-src');
    for (const name of [
        'flesh_hit.wav',
        'metal_hit.wav',
        'wood_hit.wav',
        'zombie_scream.wav',
        'concrete_hit.wav',
        'boss_step.wav',
        'boss_dodge.wav',
        'boss_roar.wav',
        'boss_heart_ok.wav',
        'boss_heart_high.wav',
        'boss_heart_fire.wav'
    ]) {
        const p = path.join(srcDir, name);
        assert.ok(fs.existsSync(p), `есть исходник ${name}`);
        const buf = fs.readFileSync(p);
        assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF');
        assert.equal(buf.subarray(8, 12).toString('ascii'), 'WAVE');
        assert.ok(buf.length > 10_000, `${name}: полноразмерная запись`);
    }
    assert.ok(fs.existsSync(path.join(srcDir, 'README.md')));
});

test('Константы звуков попаданий и крика аггро валидны и согласованы с радиусами слуха/доставки и длительностью крика', () => {
    for (const interval of [
        IMPACT_FLESH_INTERVAL_MS,
        IMPACT_METAL_INTERVAL_MS,
        IMPACT_WOOD_INTERVAL_MS,
        IMPACT_CONCRETE_INTERVAL_MS,
        ZOMBIE_AGGRO_SCREAM_INTERVAL_MS,
        ZOMBIE_AGGRO_EVENT_COOLDOWN_MS
    ]) {
        assert.ok(Number.isFinite(interval) && interval > 0, `интервал > 0: ${interval}`);
    }
    for (const vol of [
        IMPACT_FLESH_VOLUME,
        IMPACT_METAL_VOLUME,
        IMPACT_WOOD_VOLUME,
        IMPACT_CONCRETE_VOLUME,
        ZOMBIE_SCREAM_VOLUME
    ]) {
        assert.ok(vol > 0 && vol <= 1, `множитель громкости в (0, 1]: ${vol}`);
    }
    for (const ratio of [IMPACT_SOUND_FAR_RATIO, ZOMBIE_SCREAM_FAR_RATIO]) {
        assert.ok(ratio > 0 && ratio < 1, `farRatio в (0, 1): ${ratio}`);
    }
    assert.ok(
        ZOMBIE_SCREAM_MAX_HEAR_DIST >= ZOMBIE_GUNSHOT_HEARING_RANGE,
        'дальность слышимости крика игроком не меньше радиуса слуха зомби (зомби на краю слуха тоже слышен)'
    );
    assert.ok(
        IMPACT_SOUND_MAX_DIST <= DEFAULT_VIEW_RADIUS,
        'потолок impact не выше дефолтного viewRadius фильтра дельты'
    );
    // zombie_scream.ogg длится 1.50 с: даже при минимальном rate 0.95 (1.50 / 0.95 ≈ 1.58 с) крик заканчивается до интервала.
    assert.ok(ZOMBIE_AGGRO_SCREAM_INTERVAL_MS >= 1500 / 0.95, 'крики аггро не накладываются друг на друга');
});
