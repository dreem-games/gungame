#!/usr/bin/env node
// Сборка 14 звуков игры (6 звуков зомби/попаданий + 6 звуков зомби-босса + 2 звука робот-босса) из записей владельца (tools/sfx-src/*.wav) в .ogg через ffmpeg libvorbis (44100 Гц, mono, -q:a 6).
// Все 14 пишутся в public/assets/sfx/; ещё 8 базовых некритических .ogg лежат там же после сборки scripts/reencode_assets.sh (всего 22 .ogg в sfx/).
// В public/assets/sound/ остаются только 3 критических выстрела (44 670 Б), которые грузит PreloadScene. Всего 25 .ogg (3 + 22).
// Высокое качество по требованию владельца: 44 100 Гц mono Vorbis -q:a 6, без низкого битрейта и без синтеза PCM.
// --check читает только готовые файлы (включая sample rate/channels из Vorbis id-заголовка), не пишет и не запускает ffmpeg.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { ZOMBIE_WINDUP_MS } from '../shared/constants.ts';

const SAMPLE_RATE = 44100;
const CHANNELS = 1;
const VORBIS_QUALITY = '6';
const OGG_MAGIC = 'OggS';
const MAX_DECODED_PEAK_DB = -0.5;
const MIN_OGG_BYTES = 400;
const MAX_OGG_BYTES = 40_000;
export const CRITICAL_OGG_COUNT = 3;
export const SFX_OGG_COUNT = 22;
export const TOTAL_OGG_COUNT = CRITICAL_OGG_COUNT + SFX_OGG_COUNT;

export const CRITICAL_SOUND_OGG_NAMES = ['rifle_shot_sound.ogg', 'shotgun_shot_sound.ogg', 'smg_shot_sound.ogg'];
export const BASE_SFX_OGG_NAMES = [
    'barrel_explosion.ogg',
    'damage_1.ogg',
    'damage_2.ogg',
    'dash_1.ogg',
    'dash_2.ogg',
    'death.ogg',
    'empty_gun_shot.ogg',
    'reload.ogg'
].toSorted();

const GROWL_START_SEC = 0.155;
const GROWL_SLICE_SEC = 0.32;
const GROWL_FADE_IN_SEC = 0.006;
const GROWL_FADE_OUT_SEC = 0.08;

const SCREAM_START_SEC = 0.15;
const SCREAM_END_SEC = 1.65;
const SCREAM_FADE_OUT_SEC = 0.12;

const FADE_IN_SEC = 0.005;

const FLESH_END_SEC = 0.28;
const FLESH_FADE_OUT_SEC = 0.025;

const METAL_END_SEC = 0.65;
const METAL_FADE_OUT_SEC = 0.04;

const WOOD_END_SEC = 0.13;
const WOOD_FADE_OUT_SEC = 0.025;

const CONCRETE_END_SEC = 0.28;
const CONCRETE_FADE_OUT_SEC = 0.05;

const defaultRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const removedLegacyOgg = ['zombie_bite.ogg', 'zombie_hurt.ogg'];

function fadeFilter(fadeInSec, durationSec, fadeOutSec) {
    return [
        `afade=t=in:st=0:d=${fadeInSec}`,
        `afade=t=out:st=${(durationSec - fadeOutSec).toFixed(4)}:d=${fadeOutSec}`
    ];
}

function buildFilter(spec) {
    if (spec.key === 'boss_step') {
        // Удар/отталкивание лапы при беге/рывке: плотный удар 0.046–0.152 с, пик −1.9 dB в первые 10–20 мс.
        return 'atrim=start=0.046:end=0.152,asetpts=PTS-STARTPTS,pan=mono|c0=0.5*c0+0.5*c1,afade=t=in:st=0:d=0.002,afade=t=out:st=0.072:d=0.034,volume=1.8dB,aresample=44100';
    }
    if (spec.key === 'boss_dodge') {
        // Боковой рывок/уклонение: свуп 0.305–0.56 с ускорен ×1.3, лимитер держит пик −1.6 dB, звук слышен с первых 10 мс.
        return 'atrim=start=0.305:end=0.56,asetpts=PTS-STARTPTS,atempo=1.3,afade=t=in:st=0:d=0.004,afade=t=out:st=0.125:d=0.065,volume=7dB,alimiter=limit=0.88:level=false,aresample=44100';
    }
    if (spec.key === 'boss_roar') {
        // Рёв зомби-босса 0.035–2.96 с: слышен с первых 15 мс (fade-in 6 мс), хвост мягко затухает 305 мс, пик под лимитером.
        return 'atrim=start=0.035:end=2.96,asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.006,afade=t=out:st=2.62:d=0.305,volume=3.5dB,alimiter=limit=0.88:level=false,aresample=44100';
    }
    if (spec.key === 'boss_heart_ok' || spec.key === 'boss_heart_high') {
        // Бесшовные loop-кроссфейды уже запечены в исходных WAV: afade на кодировании создал бы провал на стыке цикла.
        return 'volume=1.0,aresample=44100';
    }
    if (spec.key === 'boss_heart_fire') {
        return 'volume=-0.5dB,aresample=44100';
    }
    if (spec.key === 'robot_step') {
        // Удар шага робота 0.512–0.802 с: короткая атака 2 мс, затухание хвоста к следующему шагу, пик под лимитером.
        return `atrim=start=${spec.startSec}:end=${spec.endSec},asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.002,afade=t=out:st=0.15:d=0.14,volume=${spec.volume}dB,alimiter=limit=0.8:level=false,aresample=44100`;
    }
    if (spec.key === 'robot_turn') {
        // Бесшовная петля сервопривода 1.5 с: стационарное окно 0.1–1.5 с, хвост 1.5–1.6 с склеен с началом 0–0.1 с кроссфейдом 100 мс.
        return 'atrim=start=0:end=1.6,asetpts=PTS-STARTPTS,asplit=3[a][b][c];[a]atrim=start=0.1:end=1.5,asetpts=PTS-STARTPTS[mid];[b]atrim=start=1.5,asetpts=PTS-STARTPTS[end];[c]atrim=end=0.1,asetpts=PTS-STARTPTS[start];[end][start]acrossfade=d=0.1:c1=qsin:c2=qsin[seam];[mid][seam]concat=n=2:v=0:a=1,aresample=44100';
    }
    if (spec.key === 'zombie_growl') {
        const windupSec = ZOMBIE_WINDUP_MS / 1000;
        const tempo = GROWL_SLICE_SEC / windupSec;
        return [
            `atrim=start=${GROWL_START_SEC}:duration=${GROWL_SLICE_SEC}`,
            'asetpts=PTS-STARTPTS',
            `atempo=${tempo.toFixed(6)}`,
            `apad=whole_dur=${windupSec.toFixed(4)}`,
            `atrim=end=${windupSec.toFixed(4)}`,
            ...fadeFilter(GROWL_FADE_IN_SEC, windupSec, GROWL_FADE_OUT_SEC),
            `volume=${spec.volume}`
        ].join(',');
    }
    const duration = spec.endSec - spec.startSec;
    const fades = fadeFilter(FADE_IN_SEC, duration, spec.fadeOutSec);
    if (spec.key === 'impact_concrete') {
        // У бетона тихая средняя часть (исходный mean -29.8 dB): upward-компрессия поднимает крошку, лимитер держит пик чистым.
        return [
            `atrim=start=${spec.startSec}:end=${spec.endSec}`,
            'asetpts=PTS-STARTPTS',
            ...fades,
            'acompressor=mode=upward:threshold=0.35:ratio=4:attack=3:release=50',
            `volume=${spec.volume}`,
            'alimiter=limit=0.72:level=false'
        ].join(',');
    }
    return [
        `atrim=start=${spec.startSec}:end=${spec.endSec}`,
        'asetpts=PTS-STARTPTS',
        ...fades,
        `volume=${spec.volume}`
    ].join(',');
}

export const SFX_SPECS = [
    {
        key: 'zombie_growl',
        src: 'zombie_scream.wav',
        volume: 1.6
    },
    {
        key: 'zombie_scream',
        src: 'zombie_scream.wav',
        startSec: SCREAM_START_SEC,
        endSec: SCREAM_END_SEC,
        fadeOutSec: SCREAM_FADE_OUT_SEC,
        volume: 1.45
    },
    {
        key: 'impact_flesh',
        src: 'flesh_hit.wav',
        startSec: 0,
        endSec: FLESH_END_SEC,
        fadeOutSec: FLESH_FADE_OUT_SEC,
        volume: 1.05
    },
    {
        key: 'impact_metal',
        src: 'metal_hit.wav',
        startSec: 0,
        endSec: METAL_END_SEC,
        fadeOutSec: METAL_FADE_OUT_SEC,
        volume: 0.95
    },
    {
        key: 'impact_wood',
        src: 'wood_hit.wav',
        startSec: 0,
        endSec: WOOD_END_SEC,
        fadeOutSec: WOOD_FADE_OUT_SEC,
        volume: 0.95
    },
    {
        key: 'impact_concrete',
        src: 'concrete_hit.wav',
        startSec: 0,
        endSec: CONCRETE_END_SEC,
        fadeOutSec: CONCRETE_FADE_OUT_SEC,
        volume: 1.4
    },
    {
        key: 'boss_step',
        src: 'boss_step.wav',
        startSec: 0.046,
        endSec: 0.152,
        volume: 1.8
    },
    {
        key: 'boss_dodge',
        src: 'boss_dodge.wav',
        startSec: 0.305,
        endSec: 0.56,
        volume: 7
    },
    {
        key: 'boss_roar',
        src: 'boss_roar.wav',
        startSec: 0.035,
        endSec: 2.96,
        volume: 3.5,
        maxBytes: 90_000
    },
    {
        key: 'boss_heart_ok',
        src: 'boss_heart_ok.wav',
        volume: 1,
        maxBytes: 150_000
    },
    {
        key: 'boss_heart_high',
        src: 'boss_heart_high.wav',
        volume: 1,
        maxBytes: 150_000
    },
    {
        key: 'boss_heart_fire',
        src: 'boss_heart_fire.wav',
        volume: -0.5,
        maxBytes: 240_000
    },
    {
        key: 'robot_step',
        src: 'robot_step.wav',
        startSec: 0.512,
        endSec: 0.802,
        volume: 1
    },
    {
        key: 'robot_turn',
        src: 'robot_turn.wav',
        volume: 1
    }
];

// Читает sample rate и channels из Vorbis identification header («\x01vorbis» + version(4) + channels(1) + rate(4) LE) без ffmpeg.
export function readVorbisStreamInfo(buf) {
    const marker = Buffer.from('\x01vorbis', 'latin1');
    const idx = buf.indexOf(marker);
    if (idx < 0 || idx + 19 > buf.length) return null;
    const channels = buf.readUInt8(idx + 11);
    const sampleRate = buf.readUInt32LE(idx + 12);
    return { sampleRate, channels };
}

function assertFfmpegOk(res, label) {
    if (res.error || res.status !== 0) {
        throw new Error(`${label} завершился с ошибкой: ${res.error?.message ?? res.stderr}`);
    }
}

function measureDecodedPeakDb(oggPath) {
    const res = spawnSync(
        'ffmpeg',
        ['-nostdin', '-hide_banner', '-i', oggPath, '-af', 'volumedetect', '-f', 'null', '-'],
        { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }
    );
    assertFfmpegOk(res, `ffmpeg volumedetect ${path.basename(oggPath)}`);
    const m = /max_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(res.stderr);
    if (!m) throw new Error(`Не удалось разобрать max_volume в выводе volumedetect для ${oggPath}`);
    return Number(m[1]);
}

// Только чтение файлов: никаких записей и вызовов ffmpeg.
export function checkPackedSfx(rootDir = defaultRootDir) {
    const errors = [];
    const soundDir = path.join(rootDir, 'public/assets/sound');
    const sfxDir = path.join(rootDir, 'public/assets/sfx');
    const expectedSoundOgg = CRITICAL_SOUND_OGG_NAMES.toSorted();
    const expectedSfxOgg = [...BASE_SFX_OGG_NAMES, ...SFX_SPECS.map((s) => `${s.key}.ogg`)].toSorted();

    if (expectedSfxOgg.length !== SFX_OGG_COUNT) {
        errors.push(`внутренняя ошибка списка SFX: ожидалось ${SFX_OGG_COUNT} имён, собрано ${expectedSfxOgg.length}`);
    }

    for (const [label, dir, expectedOgg] of [
        ['public/assets/sound', soundDir, expectedSoundOgg],
        ['public/assets/sfx', sfxDir, expectedSfxOgg]
    ]) {
        if (!fs.existsSync(dir)) {
            errors.push(`нет каталога ${label}`);
            continue;
        }
        const allFiles = fs.readdirSync(dir);
        if (allFiles.some((f) => f.endsWith('.wav'))) {
            errors.push(`в ${label} не должно быть .wav файлов`);
        }
        for (const legacy of removedLegacyOgg) {
            if (allFiles.includes(legacy)) {
                errors.push(`удалённый синтезированный звук всё ещё лежит в ${label}: ${legacy}`);
            }
        }
        const oggFiles = allFiles.filter((f) => f.endsWith('.ogg')).toSorted();
        if (oggFiles.join('\n') !== expectedOgg.join('\n')) {
            errors.push(
                `набор .ogg в ${label} не совпадает: ожидалось ${expectedOgg.length} [${expectedOgg.join(', ')}], найдено ${oggFiles.length} [${oggFiles.join(', ')}]`
            );
        }
    }

    const checkOggContainer = (file, label) => {
        const buf = fs.readFileSync(file);
        if (buf.subarray(0, 4).toString('ascii') !== OGG_MAGIC) {
            errors.push(`${label}: не Ogg-контейнер (нет OggS в заголовке)`);
            return null;
        }
        return { buf, info: readVorbisStreamInfo(buf) };
    };

    for (const name of CRITICAL_SOUND_OGG_NAMES) {
        const file = path.join(soundDir, name);
        if (!fs.existsSync(file)) continue;
        const res = checkOggContainer(file, `sound/${name}`);
        if (!res) continue;
        if (res.buf.length <= 4000) errors.push(`sound/${name} слишком мал (${res.buf.length} Б)`);
        if (!res.info || !(res.info.sampleRate > 0) || (res.info.channels !== 1 && res.info.channels !== 2)) {
            errors.push(`sound/${name}: некорректный Vorbis id-заголовок ${JSON.stringify(res.info)}`);
        }
    }

    for (const spec of SFX_SPECS) {
        const file = path.join(sfxDir, `${spec.key}.ogg`);
        if (!fs.existsSync(file)) {
            errors.push(`нет public/assets/sfx/${spec.key}.ogg`);
            continue;
        }
        const res = checkOggContainer(file, `sfx/${spec.key}.ogg`);
        if (!res) continue;
        if (res.buf.length < MIN_OGG_BYTES || res.buf.length > (spec.maxBytes ?? MAX_OGG_BYTES)) {
            errors.push(`${spec.key}.ogg неправдоподобного размера (${res.buf.length} Б)`);
        }
        if (!res.info || res.info.sampleRate !== SAMPLE_RATE || res.info.channels !== CHANNELS) {
            errors.push(`${spec.key}.ogg должен быть ${SAMPLE_RATE} Гц mono, факт ${JSON.stringify(res.info)}`);
        }
    }

    for (const name of BASE_SFX_OGG_NAMES) {
        const file = path.join(sfxDir, name);
        if (!fs.existsSync(file)) continue;
        const res = checkOggContainer(file, `sfx/${name}`);
        if (!res) continue;
        if (res.buf.length <= 2000) errors.push(`sfx/${name} слишком мал (${res.buf.length} Б)`);
        if (
            !res.info ||
            (res.info.channels !== 1 && res.info.channels !== 2) ||
            ![22050, 44100, 48000].includes(res.info.sampleRate)
        ) {
            errors.push(`sfx/${name}: неожиданные параметры Vorbis ${JSON.stringify(res.info)}`);
        }
    }

    return { ok: errors.length === 0, errors };
}

export function packSfx(rootDir = defaultRootDir, keys) {
    let specsToBuild = SFX_SPECS;
    if (keys !== undefined) {
        const known = new Set(SFX_SPECS.map((s) => s.key));
        for (const key of keys) {
            if (!known.has(key)) throw new Error(`Неизвестный ключ SFX для выборочной сборки: ${key}`);
        }
        const wanted = new Set(keys);
        specsToBuild = SFX_SPECS.filter((s) => wanted.has(s.key));
    }

    const srcDir = path.join(rootDir, 'tools/sfx-src');
    for (const file of new Set(specsToBuild.map((s) => s.src))) {
        const srcPath = path.join(srcDir, file);
        if (!fs.existsSync(srcPath)) throw new Error(`Нет исходного WAV: ${srcPath}`);
        const head = fs.readFileSync(srcPath).subarray(0, 12).toString('ascii');
        if (head.slice(0, 4) !== 'RIFF' || head.slice(8, 12) !== 'WAVE') {
            throw new Error(`Исходник не RIFF/WAVE: ${srcPath}`);
        }
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-sfx-'));
    try {
        const encoded = [];
        for (const spec of specsToBuild) {
            const oggPath = path.join(tmpDir, `${spec.key}.ogg`);
            const res = spawnSync(
                'ffmpeg',
                [
                    '-nostdin',
                    '-y',
                    '-loglevel',
                    'error',
                    '-i',
                    path.join(srcDir, spec.src),
                    '-af',
                    buildFilter(spec),
                    '-c:a',
                    'libvorbis',
                    '-q:a',
                    VORBIS_QUALITY,
                    '-ar',
                    String(SAMPLE_RATE),
                    '-ac',
                    String(CHANNELS),
                    oggPath
                ],
                { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
            );
            assertFfmpegOk(res, `ffmpeg encode ${spec.key}`);

            const peakDb = measureDecodedPeakDb(oggPath);
            if (!Number.isFinite(peakDb) || peakDb > MAX_DECODED_PEAK_DB) {
                throw new Error(`${spec.key}: слишком высокий пик ${peakDb} dB (порог ${MAX_DECODED_PEAK_DB} dB)`);
            }
            encoded.push({ key: spec.key, buf: fs.readFileSync(oggPath), peakDb });
        }

        const sfxDir = path.join(rootDir, 'public/assets/sfx');
        fs.mkdirSync(sfxDir, { recursive: true });
        for (const legacy of removedLegacyOgg) {
            fs.rmSync(path.join(sfxDir, legacy), { force: true });
        }
        for (const item of encoded) {
            fs.writeFileSync(path.join(sfxDir, `${item.key}.ogg`), item.buf);
        }

        const check = checkPackedSfx(rootDir);
        if (!check.ok) throw new Error(check.errors.join('; '));
        return { ...check, peaksDb: Object.fromEntries(encoded.map((e) => [e.key, e.peakDb])) };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    const args = process.argv.slice(2);
    try {
        if (args.length === 1 && args[0] === '--check') {
            const check = checkPackedSfx();
            if (!check.ok) throw new Error(check.errors.join('; '));
            console.log('Packed SFX OK.');
        } else if (args.length === 0) {
            const result = packSfx();
            console.log(`Packed SFX generated. Decoded peaks dB: ${JSON.stringify(result.peaksDb)}`);
        } else {
            throw new Error('Использование: node scripts/pack_sfx.mjs [--check]');
        }
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    }
}
