#!/usr/bin/env node
// Build horde background music and horde roar at high quality: 44 100 Hz stereo Vorbis -q:a 6.
// Files are separate from SFX in public/assets/music/ and loaded by the browser in the background after GameScene starts.
// --check inspects bytes only (OggS, 44 100 Hz stereo Vorbis id header, reasonable sizes and file count), without writes or ffmpeg.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { HORDE_MUSIC_DURATION_MS } from '../shared/constants.ts';

import { readVorbisStreamInfo } from './pack_sfx.mjs';

const SAMPLE_RATE = 44100;
const CHANNELS = 2;
const VORBIS_QUALITY = '6';
const OGG_MAGIC = 'OggS';
const MAX_DECODED_PEAK_DB = -0.5;
const DURATION_TOLERANCE_SEC = 0.2;

const defaultRootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export const MUSIC_SPECS = [
    {
        key: 'horde_battle',
        src: 'horde_battle.mp3',
        channels: 2,
        minBytes: 1_000_000,
        maxBytes: 6_000_000,
        filter: 'afade=t=out:st=179.6:d=1.5,volume=0.8',
        expectedDurationSec: HORDE_MUSIC_DURATION_MS / 1000,
        durationToleranceSec: DURATION_TOLERANCE_SEC
    },
    {
        key: 'horde_roar',
        src: 'horde_roar.mp3',
        channels: 2,
        minBytes: 20_000,
        maxBytes: 1_000_000,
        filter: 'silenceremove=start_periods=1:start_threshold=-45dB,areverse,silenceremove=start_periods=1:start_threshold=-45dB,areverse,afade=t=out:st=4.5:d=1.2,volume=1.2',
        expectedDurationSec: null,
        durationToleranceSec: 0
    }
];

function assertToolOk(res, label) {
    if (res.error || res.status !== 0) {
        throw new Error(`${label} завершился с ошибкой: ${res.error?.message ?? res.stderr}`);
    }
}

function measureMusicDirBytes(musicDir) {
    if (!fs.existsSync(musicDir)) return 0;
    return fs
        .readdirSync(musicDir)
        .filter((f) => fs.statSync(path.join(musicDir, f)).isFile())
        .reduce((sum, f) => sum + fs.statSync(path.join(musicDir, f)).size, 0);
}

function measureDecodedPeakDb(oggPath) {
    const res = spawnSync(
        'ffmpeg',
        ['-nostdin', '-hide_banner', '-i', oggPath, '-af', 'volumedetect', '-f', 'null', '-'],
        { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    );
    assertToolOk(res, `ffmpeg volumedetect ${path.basename(oggPath)}`);
    const m = /max_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(res.stderr);
    if (!m) throw new Error(`Не удалось разобрать max_volume для ${oggPath}`);
    return Number(m[1]);
}

function measureMeanVolumeDb(oggPath) {
    const res = spawnSync(
        'ffmpeg',
        ['-nostdin', '-hide_banner', '-i', oggPath, '-af', 'volumedetect', '-f', 'null', '-'],
        { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    );
    assertToolOk(res, `ffmpeg volumedetect mean ${path.basename(oggPath)}`);
    const m = /mean_volume:\s*(-?\d+(?:\.\d+)?) dB/.exec(res.stderr);
    return m ? Number(m[1]) : null;
}

function probeDurationSec(oggPath) {
    const res = spawnSync(
        'ffprobe',
        ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', oggPath],
        { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 }
    );
    assertToolOk(res, `ffprobe duration ${path.basename(oggPath)}`);
    return Number(res.stdout.trim());
}

// Read-only: no writes or ffmpeg/ffprobe (safe to run with an empty PATH).
export function checkPackedMusic(rootDir = defaultRootDir) {
    const errors = [];
    const musicDir = path.join(rootDir, 'public/assets/music');

    for (const spec of MUSIC_SPECS) {
        const file = path.join(musicDir, `${spec.key}.ogg`);
        if (!fs.existsSync(file)) {
            errors.push(`нет public/assets/music/${spec.key}.ogg`);
            continue;
        }
        const buf = fs.readFileSync(file);
        if (buf.length < spec.minBytes || buf.length > spec.maxBytes) {
            errors.push(
                `${spec.key}.ogg неправдоподобного размера (${buf.length} Б, допустимо ${spec.minBytes}..${spec.maxBytes})`
            );
        }
        if (buf.subarray(0, 4).toString('ascii') !== OGG_MAGIC) {
            errors.push(`${spec.key}.ogg не Ogg-контейнер (нет OggS)`);
        }
        const info = readVorbisStreamInfo(buf);
        if (!info || info.sampleRate !== SAMPLE_RATE || info.channels !== spec.channels) {
            errors.push(
                `${spec.key}.ogg должен быть ${SAMPLE_RATE} Гц stereo (${spec.channels} кан.), факт ${JSON.stringify(info)}`
            );
        }
    }

    if (fs.existsSync(musicDir)) {
        const files = fs.readdirSync(musicDir).filter((f) => fs.statSync(path.join(musicDir, f)).isFile());
        if (files.length !== MUSIC_SPECS.length) {
            errors.push(`ожидалось ровно ${MUSIC_SPECS.length} файла в public/assets/music, найдено ${files.length}`);
        }
        if (files.some((f) => f.endsWith('.wav'))) {
            errors.push('в public/assets/music не должно быть .wav');
        }
    }

    return { ok: errors.length === 0, errors };
}

export function packMusic(rootDir = defaultRootDir) {
    const srcDir = path.join(rootDir, 'tools/music-src');
    for (const spec of MUSIC_SPECS) {
        const srcPath = path.join(srcDir, spec.src);
        if (!fs.existsSync(srcPath)) throw new Error(`Нет исходного MP3: ${srcPath}`);
        const head = fs.readFileSync(srcPath).subarray(0, 3);
        const hasId3 = head.toString('ascii') === 'ID3';
        const hasFrameSync = head[0] === 0xff && (head[1] & 0xe0) === 0xe0;
        if (!hasId3 && !hasFrameSync) throw new Error(`Исходник не MP3 (нет ID3/FrameSync): ${srcPath}`);
    }

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pack-music-'));
    try {
        const encoded = [];
        for (const spec of MUSIC_SPECS) {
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
                    spec.filter,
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
                { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }
            );
            assertToolOk(res, `ffmpeg encode ${spec.key}`);

            const peakDb = measureDecodedPeakDb(oggPath);
            if (!Number.isFinite(peakDb) || peakDb > MAX_DECODED_PEAK_DB) {
                throw new Error(`${spec.key}: слишком высокий пик ${peakDb} dB (порог ${MAX_DECODED_PEAK_DB} dB)`);
            }
            const durationSec = probeDurationSec(oggPath);
            if (
                spec.expectedDurationSec !== null &&
                Math.abs(durationSec - spec.expectedDurationSec) > spec.durationToleranceSec
            ) {
                throw new Error(
                    `${spec.key}: длительность ${durationSec} с отклоняется от ${spec.expectedDurationSec} с более чем на ${spec.durationToleranceSec} с`
                );
            }
            const buf = fs.readFileSync(oggPath);
            const info = readVorbisStreamInfo(buf);
            if (!info || info.sampleRate !== SAMPLE_RATE || info.channels !== CHANNELS) {
                throw new Error(`${spec.key}: неверный Vorbis id-заголовок ${JSON.stringify(info)}`);
            }
            encoded.push({
                key: spec.key,
                buf,
                info: {
                    bytes: buf.length,
                    peakDb,
                    meanDb: measureMeanVolumeDb(oggPath),
                    durationSec
                }
            });
        }

        // Move into public/assets/music only after both files pass validation in tmp.
        const musicDir = path.join(rootDir, 'public/assets/music');
        fs.mkdirSync(musicDir, { recursive: true });
        for (const item of encoded) {
            fs.writeFileSync(path.join(musicDir, `${item.key}.ogg`), item.buf);
        }

        const check = checkPackedMusic(rootDir);
        if (!check.ok) throw new Error(check.errors.join('; '));
        return {
            ...check,
            musicDirBytes: measureMusicDirBytes(musicDir),
            details: Object.fromEntries(encoded.map((e) => [e.key, e.info]))
        };
    } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    const args = process.argv.slice(2);
    try {
        if (args.length === 1 && args[0] === '--check') {
            const check = checkPackedMusic();
            if (!check.ok) throw new Error(check.errors.join('; '));
            console.log('Packed music OK.');
        } else if (args.length === 0) {
            const result = packMusic();
            console.log(`Packed music generated. musicDirBytes=${result.musicDirBytes}`);
            console.log(JSON.stringify(result.details, null, 2));
        } else {
            throw new Error('Использование: node scripts/pack_music.mjs [--check]');
        }
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    }
}
