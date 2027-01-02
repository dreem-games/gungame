import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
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

const EXPECTED_SFX_SPECS_KEYS = [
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
    'boss_heart_fire',
    'robot_step',
    'robot_turn'
];

const EXPECTED_SFX_DIR_22_NAMES = [
    'barrel_explosion.ogg',
    'boss_dodge.ogg',
    'boss_heart_fire.ogg',
    'boss_heart_high.ogg',
    'boss_heart_ok.ogg',
    'boss_roar.ogg',
    'boss_step.ogg',
    'damage_1.ogg',
    'damage_2.ogg',
    'dash_1.ogg',
    'dash_2.ogg',
    'death.ogg',
    'empty_gun_shot.ogg',
    'impact_concrete.ogg',
    'impact_flesh.ogg',
    'impact_metal.ogg',
    'impact_wood.ogg',
    'reload.ogg',
    'robot_step.ogg',
    'robot_turn.ogg',
    'zombie_growl.ogg',
    'zombie_scream.ogg'
].toSorted();

const EXPECTED_SOUND_3_NAMES = ['rifle_shot_sound.ogg', 'shotgun_shot_sound.ogg', 'smg_shot_sound.ogg'].toSorted();

// SHA-256 of the original 23 .ogg files before the sound/ (3) and sfx/ (20) split: moved with git mv without re-encoding.
// Hashes are hardcoded so the test does not read git or /tmp in CI.
const ORIGINAL_23_SHA256: Record<string, string> = {
    'barrel_explosion.ogg': '4661255431cf7826ecd0d185896ba8452114f88d2ca304d5adfd41ca08f8e068',
    'boss_dodge.ogg': '40836da508064987867ef16866409dc73a86c54d7ab79ba0a32cc18ed4619ea4',
    'boss_heart_fire.ogg': '35e2b927517742222ea16306eb6ce75f4d0536a20a208be3887d067230e81b56',
    'boss_heart_high.ogg': 'c00a50e0db7ecee86198f126a769445ebc8d8fed715c0bb7b289d1f891a32d78',
    'boss_heart_ok.ogg': 'dd1f6f2b4e89ac49d7fa5a39beb6e3f4b1851b8fb198f7d766527cf206693ecc',
    'boss_roar.ogg': '8afbef7e83914f7f4e804e42b04194de510d5e5744873c674755a0f4c9f01ab2',
    'boss_step.ogg': 'b17f5145c4bbf62402256f1380d768630d0a46b17934d3974e79097f9952cf35',
    'damage_1.ogg': 'e839787e46e269b32dafb980fbdd3e56a1805b8ac3cb6690541acb823accb797',
    'damage_2.ogg': '52176dce58d4c67bfcc1119bd92fa3f66428dc27f261c5c05f39f6c28b90aabb',
    'dash_1.ogg': '7fc4d4984f977ac9189ea450c9c2cb83e36ebafd2e6641b393c97ab1db74f92f',
    'dash_2.ogg': 'c13e48442eb2b21b942f5424dc05bed5cf028deeb15b42183c22bdf0d65b9256',
    'death.ogg': 'bc5c3e6043ce9b169425fb91ff333b400696b7a911819692e9560adc1ff136e0',
    'empty_gun_shot.ogg': '68644a4734d5ef4122cdd9569ecc45883bad24455ee6bf432594b2a5df3c5aa1',
    'impact_concrete.ogg': '03dbe765b5ff6b1b46ffe84960837774740e2b1800fe2079df5f34492461daf3',
    'impact_flesh.ogg': '5e244f6cddb16cbd032a00db97ddc4325e3b7d77ef796ace3b6ba5ab7b201e04',
    'impact_metal.ogg': '5057d629b8087bef76dea4a2c6f52c52873be6005dfe24329bebbc8b0fcfaf6b',
    'impact_wood.ogg': '368cdaaa89a35d2a7ef4648c00cdf99d0a41eec735ab124bb3c5302326f700f9',
    'reload.ogg': '4a3ea15b4e07ecd403b789297a3b16c003cde5c3c470665055b26db474c894cb',
    'rifle_shot_sound.ogg': 'cb09aafed9be72fdf997e9006eb3f17db083a965d26b9f8e7a03657fbd2c1ff0',
    'shotgun_shot_sound.ogg': 'f9d5524578c8a37ab26ae7f83a0daa341ca38013ae92f41a6dfd4deb17544f3e',
    'smg_shot_sound.ogg': '7645dc452f36bb9644edb976e3cdb4357bb698e61fcc93fa69bba9c0e825d8a8',
    'zombie_growl.ogg': '2fa159cb541c5b8ba0069fa70d07a06175dd0165d34522d86663bfba1517b93a',
    'zombie_scream.ogg': 'bce9577819da923bcb68e8b543de09714691f395bf6c0c2ed45b51ae3ec8d9a6'
};

test('pack_sfx: 14 SFX в sfx/ (44.1k mono, OggS), 3 выстрела в sound/, суммарно 25 .ogg без .wav, критический бюджет проходит', () => {
    assert.deepEqual(
        SFX_SPECS.map((s) => s.key),
        EXPECTED_SFX_SPECS_KEYS
    );
    assert.deepEqual(checkPackedSfx(rootDir), { ok: true, errors: [] });

    const soundDir = path.join(rootDir, 'public/assets/sound');
    const sfxDir = path.join(rootDir, 'public/assets/sfx');
    const soundFiles = fs.readdirSync(soundDir);
    const sfxFiles = fs.readdirSync(sfxDir);
    assert.ok(!soundFiles.some((f) => f.endsWith('.wav')), 'в public/assets/sound не должно быть .wav');
    assert.ok(!sfxFiles.some((f) => f.endsWith('.wav')), 'в public/assets/sfx не должно быть .wav');
    assert.ok(!soundFiles.includes('zombie_bite.ogg') && !soundFiles.includes('zombie_hurt.ogg'));
    assert.ok(!sfxFiles.includes('zombie_bite.ogg') && !sfxFiles.includes('zombie_hurt.ogg'));

    assert.deepEqual(soundFiles.toSorted(), EXPECTED_SOUND_3_NAMES);
    assert.equal(sfxFiles.length, 22);
    assert.deepEqual(sfxFiles.toSorted(), EXPECTED_SFX_DIR_22_NAMES);
    assert.equal(soundFiles.length + sfxFiles.length, 25, 'суммарно 3 + 22 = 25 .ogg');

    // The critical path includes sound/ (3 shots) but NOT sfx/ or music/; the official 4 MiB limit is unchanged.
    assert.equal(CRITICAL_PRELOAD_MAX_BYTES, 4_194_304);
    assert.ok(measureCriticalPreloadBytes(rootDir) <= CRITICAL_PRELOAD_MAX_BYTES);

    for (const key of EXPECTED_SFX_SPECS_KEYS) {
        const p = path.join(sfxDir, `${key}.ogg`);
        assert.ok(!fs.existsSync(path.join(soundDir, `${key}.ogg`)), `${key}.ogg только в sfx/`);
        const buf = fs.readFileSync(p);
        assert.equal(buf.subarray(0, 4).toString('ascii'), 'OggS', `${key}.ogg начинается с OggS`);
        assert.ok(buf.length > 2000, `${key}.ogg содержит реальные аудиоданные`);
        assert.deepEqual(
            readVorbisStreamInfo(buf),
            { sampleRate: 44_100, channels: 1 },
            `${key}.ogg в HQ 44 100 Гц mono`
        );
    }
    for (const name of ['reload.ogg', 'boss_heart_ok.ogg']) {
        assert.ok(fs.existsSync(path.join(sfxDir, name)), `${name} лежит в sfx/`);
        assert.ok(!fs.existsSync(path.join(soundDir, name)), `${name} отсутствует в sound/`);
    }
    const boomInfo = readVorbisStreamInfo(fs.readFileSync(path.join(sfxDir, 'barrel_explosion.ogg')));
    assert.deepEqual(boomInfo, { sampleRate: 44_100, channels: 2 }, 'barrel_explosion стерео без перекодирования');

    // All 23 original .ogg files (3 in sound/ and 20 in sfx/) match the originals byte for byte by filename.
    // All 23 original keys in ORIGINAL_23_SHA256 must be checked.
    assert.equal(Object.keys(ORIGINAL_23_SHA256).length, 23);
    for (const [name, sha] of Object.entries(ORIGINAL_23_SHA256)) {
        const dir = EXPECTED_SOUND_3_NAMES.includes(name) ? soundDir : sfxDir;
        const digest = crypto
            .createHash('sha256')
            .update(fs.readFileSync(path.join(dir, name)))
            .digest('hex');
        assert.equal(digest, sha, `SHA-256 ${name} побайтово сохранён`);
    }
});

test('pack_sfx --check: CLI завершается с кодом 0 при пустом PATH (ffmpeg не вызывается) и не меняет файлы в sound/ и sfx/', () => {
    const soundDir = path.join(rootDir, 'public/assets/sound');
    const sfxDir = path.join(rootDir, 'public/assets/sfx');
    const snapshotBefore = new Map<string, { size: number; mtimeMs: number }>();
    for (const dir of [soundDir, sfxDir]) {
        for (const f of fs.readdirSync(dir)) {
            const full = path.join(dir, f);
            const st = fs.statSync(full);
            snapshotBefore.set(full, { size: st.size, mtimeMs: st.mtimeMs });
        }
    }

    const res = spawnSync(process.execPath, [path.join(rootDir, 'scripts/pack_sfx.mjs'), '--check'], {
        env: { ...process.env, PATH: '' },
        encoding: 'utf8'
    });
    assert.equal(res.error, undefined, `дочерний процесс запущен: ${res.error?.message ?? ''}`);
    assert.equal(res.status, 0, `--check прошёл без ffmpeg (stderr: ${res.stderr})`);
    assert.match(res.stdout, /Packed SFX OK/);

    for (const dir of [soundDir, sfxDir]) {
        const afterFiles = fs.readdirSync(dir);
        const beforeInDir = [...snapshotBefore.keys()].filter((k) => path.dirname(k) === dir);
        assert.equal(afterFiles.length, beforeInDir.length, `число файлов в ${dir} после --check не изменилось`);
    }
    for (const [full, prev] of snapshotBefore) {
        const st = fs.statSync(full);
        assert.equal(st.size, prev.size, `${full}: размер не изменился`);
        assert.equal(st.mtimeMs, prev.mtimeMs, `${full}: время изменения не тронуто (--check ничего не пишет)`);
    }
});

test('tools/sfx-src: 13 исходных WAV с заголовками RIFF/WAVE и README на месте', () => {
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
        'boss_heart_fire.wav',
        'robot_step.wav',
        'robot_turn.wav'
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
    // zombie_scream.ogg lasts 1.50 s: even at minimum rate 0.95 (1.50 / 0.95 ≈ 1.58 s), the scream ends before the interval.
    assert.ok(ZOMBIE_AGGRO_SCREAM_INTERVAL_MS >= 1500 / 0.95, 'крики аггро не накладываются друг на друга');
});

test('128 A: в пакере есть оба звука робота', () => {
    assert.deepEqual(SFX_SPECS.map((s) => s.key).slice(-2), ['robot_step', 'robot_turn']);
    assert.equal(SFX_SPECS.length, 14);
});
