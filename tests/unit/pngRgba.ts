import assert from 'node:assert/strict';
import fs from 'node:fs';
import { inflateSync } from 'node:zlib';

// Минимальный pure-JS декодер non-interlaced PNG (bitDepth=8, colorType 6 RGBA / 2 RGB) на node:zlib:
// нужен unit-тестам масок, чтобы не запускать ImageMagick convert и работать на голом раннере без внешних утилит.
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function paethPredictor(a: number, b: number, c: number): number {
    const p = a + b - c;
    const pa = Math.abs(p - a);
    const pb = Math.abs(p - b);
    const pc = Math.abs(p - c);
    if (pa <= pb && pa <= pc) return a;
    return pb <= pc ? b : c;
}

export function readPngRgba(absPath: string): { width: number; height: number; rgba: Buffer } {
    const buf = fs.readFileSync(absPath);
    assert.ok(buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE), `${absPath}: не PNG сигнатура`);

    let width = 0;
    let height = 0;
    let bpp = 0;
    let colorType = -1;
    let sawIhdr = false;
    const idatParts: Buffer[] = [];
    let offset = 8;

    while (offset < buf.length) {
        assert.ok(offset + 12 <= buf.length, `${absPath}: обрезан заголовок чанка PNG`);
        const len = buf.readUInt32BE(offset);
        const next = offset + 12 + len;
        assert.ok(next <= buf.length, `${absPath}: чанк PNG выходит за пределы файла`);
        const type = buf.toString('ascii', offset + 4, offset + 8);

        if (type === 'IHDR') {
            assert.ok(!sawIhdr && len === 13, `${absPath}: некорректный IHDR`);
            sawIhdr = true;
            width = buf.readUInt32BE(offset + 8);
            height = buf.readUInt32BE(offset + 12);
            const bitDepth = buf[offset + 16];
            colorType = buf[offset + 17];
            const compression = buf[offset + 18];
            const filter = buf[offset + 19];
            const interlace = buf[offset + 20];
            assert.ok(width > 0 && height > 0, `${absPath}: нулевой размер PNG`);
            assert.equal(bitDepth, 8, `${absPath}: поддерживается только bitDepth=8`);
            assert.equal(interlace, 0, `${absPath}: поддерживается только interlace=0`);
            assert.equal(compression, 0, `${absPath}: неизвестный метод сжатия PNG`);
            assert.equal(filter, 0, `${absPath}: неизвестный метод фильтрации PNG`);
            assert.ok(
                colorType === 6 || colorType === 2,
                `${absPath}: поддерживается только colorType 6/2, получен ${colorType}`
            );
            bpp = colorType === 6 ? 4 : 3;
        } else if (type === 'IDAT') {
            idatParts.push(buf.subarray(offset + 8, offset + 8 + len));
        } else if (type === 'IEND') {
            break;
        }
        offset = next;
    }

    assert.ok(sawIhdr && idatParts.length > 0, `${absPath}: нет IHDR или IDAT`);
    const raw = inflateSync(Buffer.concat(idatParts));
    const stride = width * bpp;
    assert.equal(raw.length, height * (stride + 1), `${absPath}: неожиданный размер распакованного IDAT`);

    // Развязка фильтров 0..4 по байтам в плотный буфер строк без байта типа фильтра.
    const flat = Buffer.allocUnsafe(stride * height);
    for (let y = 0; y < height; y++) {
        const filterType = raw[y * (stride + 1)];
        const srcBase = y * (stride + 1) + 1;
        const dstBase = y * stride;
        const prevBase = (y - 1) * stride;
        for (let i = 0; i < stride; i++) {
            const x = raw[srcBase + i];
            const a = i >= bpp ? flat[dstBase + i - bpp] : 0;
            const b = y > 0 ? flat[prevBase + i] : 0;
            const c = y > 0 && i >= bpp ? flat[prevBase + i - bpp] : 0;
            let v: number;
            switch (filterType) {
                case 0:
                    v = x;
                    break;
                case 1:
                    v = x + a;
                    break;
                case 2:
                    v = x + b;
                    break;
                case 3:
                    v = x + ((a + b) >>> 1);
                    break;
                case 4:
                    v = x + paethPredictor(a, b, c);
                    break;
                default:
                    throw new Error(`${absPath}: неизвестный тип фильтра PNG ${filterType} в строке ${y}`);
            }
            flat[dstBase + i] = v & 0xff;
        }
    }

    if (colorType === 6) return { width, height, rgba: flat };

    const rgba = Buffer.allocUnsafe(width * height * 4);
    for (let p = 0, q = 0; p < flat.length; p += 3, q += 4) {
        rgba[q] = flat[p];
        rgba[q + 1] = flat[p + 1];
        rgba[q + 2] = flat[p + 2];
        rgba[q + 3] = 255;
    }
    return { width, height, rgba };
}
