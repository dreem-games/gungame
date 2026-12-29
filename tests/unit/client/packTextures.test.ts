import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import * as pack from '../../../scripts/pack_textures.mjs';

interface AtlasFrameEntry {
    frame: { x: number; y: number; w: number; h: number };
    rotated: boolean;
    trimmed: boolean;
    spriteSourceSize: { x: number; y: number; w: number; h: number };
    sourceSize: { w: number; h: number };
}

interface ConvertAtlasExports {
    ATLASES: Array<{ key: string; atlas: string; out: string }>;
    convertAtlasContent: (text: string) => { frames: Record<string, AtlasFrameEntry> };
}

const require = createRequire(import.meta.url);
const convert = require('../../../scripts/convert_atlas.js') as unknown as ConvertAtlasExports;
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

const EXPECTED_SIZES: Record<string, number | readonly [number, number]> = {
    barrel: 256,
    box: 256,
    grass: 256,
    wall: 256,
    oilTank: 256,
    bunker: 256,
    thinWall: 128,
    scorch: 512,
    ground_dirt: 512,
    ground_concrete: 512,
    ground_grass_dark: 512,
    ground_asphalt: 512,
    decal_crack: 256,
    decal_rubble: 256,
    decal_tracks: 256,
    wall_hazard: 256,
    glow: 256,
    ring: 256,
    smoke: 128,
    spark: 64,
    shard: 32,
    shell: 32,
    drop: 32,
    splat1: 256,
    splat2: 256,
    splat3: 256,
    puddle1: 512,
    puddle2: 512,
    puddle3: 512,
    ground_wear: 256,
    ground_verge: 256,
    barrel_b: 224,
    barrel_c: 224,
    box_b: 224,
    box_c: 224,
    boss: [310, 224],
    upgrade_station: [352, 220],
    boss_damaged: [310, 224],
    blood_pierce_player: [288, 195],
    blood_pierce_zombie: [288, 179],
    blood_pool_1: [208, 157],
    blood_pool_2: [208, 161],
    blood_drop_1: [96, 90],
    blood_drop_2: [96, 87]
};

function assertNoOverlapWithGap(
    rects: Array<{ name: string; x: number; y: number; width: number; height: number }>,
    gap: number,
    pageWidth: number,
    pageHeight: number,
    pad: number
): void {
    for (const r of rects) {
        assert.ok(r.x >= pad && r.y >= pad, `${r.name}: рамка левее/выше поля PAD`);
        assert.ok(
            r.x + r.width <= pageWidth - pad && r.y + r.height <= pageHeight - pad,
            `${r.name}: рамка выходит за страницу`
        );
    }
    for (let i = 0; i < rects.length; i++) {
        for (let j = i + 1; j < rects.length; j++) {
            const a = rects[i];
            const b = rects[j];
            const separated =
                a.x + a.width + gap <= b.x ||
                b.x + b.width + gap <= a.x ||
                a.y + a.height + gap <= b.y ||
                b.y + b.height + gap <= a.y;
            assert.ok(separated, `Рамки ${a.name} и ${b.name} пересекаются или ближе зазора ${gap}`);
        }
    }
}

function makeSyntheticWebp(fourcc: string, totalBytes: number, chunkSize: number, fill: (buf: Buffer) => void): Buffer {
    const buf = Buffer.alloc(totalBytes, 0);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(totalBytes - 8, 4);
    buf.write('WEBP', 8, 'ascii');
    buf.write(fourcc, 12, 'ascii');
    buf.writeUInt32LE(chunkSize, 16);
    fill(buf);
    return buf;
}

test('pack_textures.mjs: каталог FRAMES — 44 кадра (37 прежних + boss_damaged и 6 кадров крови) с фиксированными именами и размерами', () => {
    assert.equal(pack.FRAMES.length, 44);
    assert.deepEqual(
        pack.FRAMES.map((f) => f.name),
        Object.keys(EXPECTED_SIZES),
        'первые 37 кадров неизменны (crate_gun_* удалены), boss_damaged и 6 кадров крови дописаны append-only в конце'
    );
    for (const f of pack.FRAMES) {
        const expected = EXPECTED_SIZES[f.name];
        if (typeof expected === 'number') {
            assert.equal(f.width, expected, `неожиданная ширина ${f.name}`);
            assert.equal(f.height, expected, `неожиданная высота ${f.name}`);
        } else {
            assert.ok(expected);
            assert.equal(f.width, expected[0], `неожиданная ширина ${f.name}`);
            assert.equal(f.height, expected[1], `неожиданная высота ${f.name}`);
        }
        assert.equal(f.srcFile, `tools/art-src/${f.name}.png`);
        assert.ok(!f.name.includes(':') && !/\s/.test(f.name));
    }
    const histogram = new Map<number, number>();
    for (const f of pack.FRAMES) histogram.set(f.width, (histogram.get(f.width) ?? 0) + 1);
    assert.deepEqual(
        [...histogram.entries()].toSorted((a, b) => b[0] - a[0]),
        [
            [512, 8],
            [352, 1],
            [310, 2],
            [288, 2],
            [256, 17],
            [224, 4],
            [208, 2],
            [128, 2],
            [96, 2],
            [64, 1],
            [32, 3]
        ]
    );
});

test('pack_textures.mjs: computeAtlasLayout детерминирован, без пересечений, с GAP/PAD и строго append-only', () => {
    assert.equal(pack.ATLAS_WIDTH, 2048);
    assert.equal(pack.ATLAS_HEIGHT, 2048);
    assert.equal(pack.ATLAS_GAP, 6);
    assert.equal(pack.ATLAS_PAD, 4);

    const first = pack.computeAtlasLayout(pack.FRAMES);
    const second = pack.computeAtlasLayout(pack.FRAMES);
    assert.notEqual(first, second);
    assert.deepEqual(first, second);
    assert.equal(first.length, 44);
    assert.deepEqual(first[35], { name: 'boss', x: 4, y: 1820, width: 310, height: 224 });
    assertNoOverlapWithGap(first, pack.ATLAS_GAP, pack.ATLAS_WIDTH, pack.ATLAS_HEIGHT, pack.ATLAS_PAD);

    // Каждый префикс раскладки совпадает с полной раскладкой в тех же координатах xy.
    for (let k = 0; k <= pack.FRAMES.length; k++) {
        assert.deepEqual(pack.computeAtlasLayout(pack.FRAMES.slice(0, k)), first.slice(0, k));
    }

    // Дописывание новых кадров в конец списка не сдвигает ни одну существующую рамку.
    const extended = [
        ...pack.FRAMES,
        { name: 'future_a', width: 128, height: 128, srcFile: 'tools/art-src/future_a.png' },
        { name: 'future_b', width: 64, height: 64, srcFile: 'tools/art-src/future_b.png' },
        { name: 'future_c', width: 32, height: 32, srcFile: 'tools/art-src/future_c.png' }
    ];
    const extLayout = pack.computeAtlasLayout(extended);
    assert.deepEqual(extLayout.slice(0, pack.FRAMES.length), first);
    assertNoOverlapWithGap(extLayout, pack.ATLAS_GAP, pack.ATLAS_WIDTH, pack.ATLAS_HEIGHT, pack.ATLAS_PAD);

    // Работает и на произвольном переданном наборе размеров без чтения диска.
    const custom = [
        { name: 'c1', width: 300, height: 200, srcFile: 'unused' },
        { name: 'c2', width: 150, height: 150, srcFile: 'unused' },
        { name: 'c3', width: 64, height: 512, srcFile: 'unused' }
    ];
    const customLayout = pack.computeAtlasLayout(custom);
    assert.equal(customLayout.length, 3);
    assertNoOverlapWithGap(customLayout, pack.ATLAS_GAP, pack.ATLAS_WIDTH, pack.ATLAS_HEIGHT, pack.ATLAS_PAD);

    // Переполнение и невалидные спецификации отклоняются исключением.
    const tooMany = Array.from({ length: 20 }, (_, i) => ({
        name: `big_${i}`,
        width: 512,
        height: 512,
        srcFile: 'unused'
    }));
    assert.throws(() => pack.computeAtlasLayout(tooMany), /не помещается/);
    assert.throws(() => pack.computeAtlasLayout([{ name: 'bad:name', width: 32, height: 32, srcFile: 'x' }]));
    assert.throws(() =>
        pack.computeAtlasLayout([
            { name: 'dup', width: 32, height: 32, srcFile: 'x' },
            { name: 'dup', width: 64, height: 64, srcFile: 'y' }
        ])
    );
    assert.throws(() => pack.computeAtlasLayout([{ name: 'neg', width: 0, height: 10, srcFile: 'x' }]));
});

test('pack_textures.mjs: buildLevel1AtlasText генерирует точный libGDX шаблон без пустой первой строки', () => {
    const layout = [
        { name: 'barrel', x: 4, y: 10, width: 256, height: 256 },
        { name: 'thinWall', x: 266, y: 10, width: 128, height: 128 }
    ];
    const text = pack.buildLevel1AtlasText(layout);
    assert.ok(
        text.startsWith('level1.webp\nsize: 2048, 2048\nformat: RGBA8888\nfilter: Nearest, Nearest\nrepeat: none\n')
    );
    assert.ok(text.endsWith('  index: -1\n'));
    assert.ok(!text.endsWith('\n\n'));
    assert.ok(!text.includes('\r'));
    assert.ok(
        text.includes(
            'barrel\n  rotate: false\n  xy: 4, 10\n  size: 256, 256\n  orig: 256, 256\n  offset: 0, 0\n  index: -1\n'
        )
    );
    assert.ok(
        text.includes(
            'thinWall\n  rotate: false\n  xy: 266, 10\n  size: 128, 128\n  orig: 128, 128\n  offset: 0, 0\n  index: -1\n'
        )
    );
});

test('pack_textures.mjs: readPngSize читает IHDR и отклоняет битые/усечённые буферы', () => {
    const png = Buffer.alloc(33, 0);
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(png, 0);
    png.writeUInt32BE(13, 8);
    png.write('IHDR', 12, 'ascii');
    png.writeUInt32BE(512, 16);
    png.writeUInt32BE(256, 20);
    assert.deepEqual(pack.readPngSize(png), { width: 512, height: 256 });

    assert.throws(() => pack.readPngSize(Buffer.alloc(20)), /короткий/);
    const badSig = Buffer.from(png);
    badSig[0] = 0;
    assert.throws(() => pack.readPngSize(badSig), /сигнатура/);
    const badLen = Buffer.from(png);
    badLen.writeUInt32BE(12, 8);
    assert.throws(() => pack.readPngSize(badLen), /IHDR/);
    const badType = Buffer.from(png);
    badType.write('IDAT', 12, 'ascii');
    assert.throws(() => pack.readPngSize(badType), /IHDR/);
});

test('pack_textures.mjs: webpSize читает VP8X, VP8, VP8L и отклоняет ошибки сигнатур/границ', () => {
    const vp8x = makeSyntheticWebp('VP8X', 30, 10, (b) => {
        b.writeUIntLE(1919, 24, 3); // 1920 - 1
        b.writeUIntLE(1079, 27, 3); // 1080 - 1
    });
    assert.deepEqual(pack.webpSize(vp8x), { width: 1920, height: 1080 });

    const vp8 = makeSyntheticWebp('VP8 ', 30, 10, (b) => {
        b[23] = 0x9d;
        b[24] = 0x01;
        b[25] = 0x2a;
        b.writeUInt16LE(2048 | 0x4000, 26);
        b.writeUInt16LE(512, 28);
    });
    assert.deepEqual(pack.webpSize(vp8), { width: 2048, height: 512 });

    const vp8l = makeSyntheticWebp('VP8L', 25, 5, (b) => {
        b[20] = 0x2f;
        b.writeUInt32LE((255 - 1) | ((127 - 1) << 14), 21);
    });
    assert.deepEqual(pack.webpSize(vp8l), { width: 255, height: 127 });

    assert.throws(() => pack.webpSize(Buffer.alloc(10)), /короткий/);
    const badRiff = Buffer.from(vp8x);
    badRiff.write('RIFX', 0, 'ascii');
    assert.throws(() => pack.webpSize(badRiff), /RIFF/);
    const badWebp = Buffer.from(vp8x);
    badWebp.write('AVIF', 8, 'ascii');
    assert.throws(() => pack.webpSize(badWebp), /RIFF/);
    assert.throws(() => pack.webpSize(makeSyntheticWebp('XXXX', 30, 10, () => {})), /Неизвестный chunk/);
    assert.throws(() => pack.webpSize(makeSyntheticWebp('VP8X', 30, 100, () => {})), /chunk/);
    assert.throws(() => {
        const truncatedRiff = Buffer.from(vp8x);
        truncatedRiff.writeUInt32LE(9999, 4);
        pack.webpSize(truncatedRiff);
    }, /RIFF/);
    assert.throws(() => pack.webpSize(makeSyntheticWebp('VP8 ', 30, 10, () => {})), /VP8/);
    assert.throws(() => pack.webpSize(makeSyntheticWebp('VP8L', 25, 5, () => {})), /VP8L/);
});

test('pack_textures: закоммиченные level1.atlas, level1.webp и level1.json согласованы со спекой и друг с другом', () => {
    const srcDir = path.join(repoRoot, 'tools/art-src');
    assert.deepEqual(
        fs.readdirSync(srcDir).toSorted(),
        pack.FRAMES.map((f) => `${f.name}.png`).toSorted(),
        'в tools/art-src лежат ровно 44 плоских PNG исходника'
    );

    const check = pack.checkPackedLevel1(repoRoot);
    assert.deepEqual(check, { ok: true, errors: [] });

    const atlasText = fs.readFileSync(path.join(repoRoot, 'tools/atlases/texture/level1.atlas'), 'utf8');
    assert.equal(atlasText, pack.expectedLevel1AtlasText(repoRoot));
    assert.equal(atlasText, pack.buildLevel1AtlasText(pack.computeAtlasLayout(pack.FRAMES)));

    const webpBuf = fs.readFileSync(path.join(repoRoot, 'public/assets/texture/level1.webp'));
    const webpDims = pack.webpSize(webpBuf);
    assert.ok(webpDims.width > 0 && webpDims.height > 0);
    assert.ok(webpBuf.toString('ascii', 0, 4) === 'RIFF' && webpBuf.toString('ascii', 8, 12) === 'WEBP');

    const jsonRaw: unknown = JSON.parse(
        fs.readFileSync(path.join(repoRoot, 'public/assets/texture/level1.json'), 'utf8')
    );
    assert.ok(jsonRaw !== null && typeof jsonRaw === 'object' && 'frames' in jsonRaw);
    const frames = (jsonRaw as { frames: Record<string, AtlasFrameEntry> }).frames;
    assert.deepEqual(
        Object.keys(frames).toSorted(),
        pack.FRAMES.map((f) => f.name).toSorted(),
        'в level1.json ровно 44 ожидаемых имени без суффиксов _0'
    );

    const fromAtlas = convert.convertAtlasContent(atlasText).frames;
    assert.deepEqual(frames, fromAtlas, 'level1.json совпадает с конвертацией level1.atlas');

    const expectedLayout = pack.computeAtlasLayout(pack.FRAMES);
    for (const spec of pack.FRAMES) {
        const entry = frames[spec.name];
        assert.ok(entry !== undefined, `нет кадра ${spec.name}`);
        assert.equal(entry.rotated, false, `${spec.name}: rotated должен быть false`);
        assert.deepEqual(entry.sourceSize, { w: spec.width, h: spec.height }, `${spec.name}: sourceSize`);
        assert.deepEqual(
            entry.spriteSourceSize,
            { x: 0, y: 0, w: spec.width, h: spec.height },
            `${spec.name}: spriteSourceSize`
        );
        assert.equal(entry.frame.w, spec.width);
        assert.equal(entry.frame.h, spec.height);
        assert.ok(entry.frame.x >= 0 && entry.frame.y >= 0);
        assert.ok(entry.frame.x + entry.frame.w <= webpDims.width, `${spec.name} выходит за ширину WebP`);
        assert.ok(entry.frame.y + entry.frame.h <= webpDims.height, `${spec.name} выходит за высоту WebP`);

        const placed = expectedLayout.find((p) => p.name === spec.name);
        assert.ok(placed !== undefined);
        assert.equal(entry.frame.x, placed.x);
        assert.equal(entry.frame.y, placed.y);
    }

    const jsonRects = pack.FRAMES.map((f) => {
        const fr = frames[f.name].frame;
        return { name: f.name, x: fr.x, y: fr.y, width: fr.w, height: fr.h };
    });
    assertNoOverlapWithGap(jsonRects, pack.ATLAS_GAP, webpDims.width, webpDims.height, pack.ATLAS_PAD);
});

test('pack_textures: у всех 5 атласов из ATLASES размер страницы size: в .atlas равен webpSize их .webp', () => {
    assert.equal(convert.ATLASES.length, 5);
    for (const entry of convert.ATLASES) {
        const atlasText = fs.readFileSync(path.join(repoRoot, entry.atlas), 'utf8');
        const trimmed = atlasText.trimStart();
        const sizeLine = trimmed.split('\n').find((line) => line.startsWith('size:'));
        assert.ok(sizeLine !== undefined, `${entry.key}: нет строки size: в .atlas`);
        const m = /^size:\s*(\d+),\s*(\d+)\s*$/.exec(sizeLine);
        assert.ok(m !== null, `${entry.key}: некорректный формат строки size: ${sizeLine}`);

        const webpRel = entry.out.replace(/\.json$/, '.webp');
        const webpPath = path.join(repoRoot, webpRel);
        const dims = pack.webpSize(fs.readFileSync(webpPath));
        assert.deepEqual(
            dims,
            { width: Number(m[1]), height: Number(m[2]) },
            `${entry.key}: ${webpRel} размеры не совпадают с ${entry.atlas}`
        );
    }
});

test('атлас guns: высокодетальные боковые иконки 512 px из tools/guns-src с Linear-фильтром и без наложений', () => {
    const atlasRel = 'tools/atlases/ui/guns.atlas';
    const atlasText = fs.readFileSync(path.join(repoRoot, atlasRel), 'utf8');
    assert.ok(atlasText.includes('filter: Linear, Linear'), 'guns.atlas использует сглаживающий Linear-фильтр');
    const { frames } = convert.convertAtlasContent(atlasText);
    assert.deepEqual(Object.keys(frames), ['rifle', 'smg', 'shotgun']);

    const srcMap: Record<string, string> = {
        rifle: 'tools/guns-src/rifle.png',
        smg: 'tools/guns-src/smg.png',
        shotgun: 'tools/guns-src/shotgun.png'
    };
    const srcJson = JSON.parse(fs.readFileSync(path.join(repoRoot, 'public/assets/ui/guns.json'), 'utf8')) as {
        frames: Record<string, AtlasFrameEntry>;
    };
    const boxes: Array<{ x: number; y: number; w: number; h: number }> = [];
    for (const [key, srcRel] of Object.entries(srcMap)) {
        const f = frames[key];
        assert.ok(f, `кадр ${key} есть в guns.atlas`);
        assert.equal(f.frame.w, 512, `${key}: иконка шириной 512 px (не старый пиксельный мини-кадр)`);
        assert.equal(f.rotated, false);
        assert.deepEqual(f.sourceSize, { w: f.frame.w, h: f.frame.h });
        assert.deepEqual(f.spriteSourceSize, { x: 0, y: 0, w: f.frame.w, h: f.frame.h });
        assert.ok(f.frame.x >= 1 && f.frame.y >= 1 && f.frame.x + f.frame.w < 1024 && f.frame.y + f.frame.h < 1024);
        for (const b of boxes) {
            const overlapX: number = Math.min(f.frame.x + f.frame.w, b.x + b.w) - Math.max(f.frame.x, b.x);
            const overlapY: number = Math.min(f.frame.y + f.frame.h, b.y + b.h) - Math.max(f.frame.y, b.y);
            assert.ok(overlapX <= -4 || overlapY <= -4, `${key} пересекается с соседним кадром`);
        }
        boxes.push(f.frame);

        assert.deepEqual(srcJson.frames[key], f, `guns.json[${key}] синхронен с guns.atlas`);
        const srcDims = pack.readPngSize(fs.readFileSync(path.join(repoRoot, srcRel)));
        assert.deepEqual(srcDims, { width: f.frame.w, height: f.frame.h }, srcRel);
    }

    const dims = pack.webpSize(fs.readFileSync(path.join(repoRoot, 'public/assets/ui/guns.webp')));
    assert.deepEqual(dims, { width: 1024, height: 1024 });
});
