#!/usr/bin/env node
// Сборка 12 звуков игры (6 звуков зомби/попаданий + 6 звуков зомби-босса) из реальных записей владельца (tools/sfx-src/*.wav) в .ogg через ffmpeg libvorbis (44100 Гц, mono, -q:a 6).
// Ещё 11 базовых .ogg собираются scripts/reencode_assets.sh — суммарно в public/assets/sound/ ровно 23 .ogg.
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
const TOTAL_OGG_COUNT = 23;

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

    for (const spec of SFX_SPECS) {
        const file = path.join(soundDir, `${spec.key}.ogg`);
        if (!fs.existsSync(file)) {
            errors.push(`нет public/assets/sound/${spec.key}.ogg`);
            continue;
        }
        const buf = fs.readFileSync(file);
        if (buf.length < MIN_OGG_BYTES || buf.length > (spec.maxBytes ?? MAX_OGG_BYTES)) {
            errors.push(`${spec.key}.ogg неправдоподобного размера (${buf.length} Б)`);
        }
        if (buf.subarray(0, 4).toString('ascii') !== OGG_MAGIC) {
            errors.push(`${spec.key}.ogg не Ogg-контейнер (нет OggS в заголовке)`);
        }
        const info = readVorbisStreamInfo(buf);
        if (!info || info.sampleRate !== SAMPLE_RATE || info.channels !== CHANNELS) {
            errors.push(`${spec.key}.ogg должен быть ${SAMPLE_RATE} Гц mono, факт ${JSON.stringify(info)}`);
        }
    }

    for (const legacy of removedLegacyOgg) {
        if (fs.existsSync(path.join(soundDir, legacy))) {
            errors.push(`удалённый синтезированный звук всё ещё лежит в каталоге: ${legacy}`);
        }
    }

    if (fs.existsSync(soundDir)) {
        const oggFiles = fs.readdirSync(soundDir).filter((f) => f.endsWith('.ogg'));
        if (oggFiles.length !== TOTAL_OGG_COUNT) {
            errors.push(`ожидалось ровно ${TOTAL_OGG_COUNT} .ogg в public/assets/sound, найдено ${oggFiles.length}`);
        }
    }

    return { ok: errors.length === 0, errors };
}

export function packSfx(rootDir = defaultRootDir) {
    const srcDir = path.join(rootDir, 'tools/sfx-src');
    for (const file of new Set(SFX_SPECS.map((s) => s.src))) {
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
        for (const spec of SFX_SPECS) {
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

        const soundDir = path.join(rootDir, 'public/assets/sound');
        fs.mkdirSync(soundDir, { recursive: true });
        for (const legacy of removedLegacyOgg) {
            fs.rmSync(path.join(soundDir, legacy), { force: true });
        }
        for (const item of encoded) {
            fs.writeFileSync(path.join(soundDir, `${item.key}.ogg`), item.buf);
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
