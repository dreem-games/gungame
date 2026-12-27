'use strict';

// Детерминированный конвертер libGDX .atlas → Phaser JSON (входы в tools/atlases/, выходы в public/assets/).
// Использование: node scripts/convert_atlas.js [--check] [atlasKey ...]

const fs = require('node:fs');
const path = require('node:path');

const rootDir = path.resolve(__dirname, '..');

const ATLASES = [
    { key: 'hero', atlas: 'tools/atlases/texture/hero.atlas', out: 'public/assets/texture/hero.json' },
    { key: 'level1', atlas: 'tools/atlases/texture/level1.atlas', out: 'public/assets/texture/level1.json' },
    { key: 'explosion', atlas: 'tools/atlases/texture/explosion.atlas', out: 'public/assets/texture/explosion.json' },
    {
        key: 'projectiles',
        atlas: 'tools/atlases/texture/projectiles.atlas',
        out: 'public/assets/texture/projectiles.json'
    },
    { key: 'guns', atlas: 'tools/atlases/ui/guns.atlas', out: 'public/assets/ui/guns.json' }
];

function parsePair(value, fallback) {
    if (typeof value !== 'string') return fallback;
    const parts = value.split(',').map((s) => Number(s.trim()));
    if (parts.length !== 2 || parts.some((n) => !Number.isFinite(n))) return fallback;
    return parts;
}

// Разбор текстового содержимого libGDX .atlas без привязки к порядку полей региона.
function convertAtlasContent(text) {
    const lines = text.split(/\r?\n/);
    const frames = {};
    let i = 0;

    while (i < lines.length) {
        const raw = lines[i];
        const line = raw.trim();
        i++;
        if (!line) continue;

        // Пропускаем заголовочный блок страницы (строки вида key: value) до имени первого кадра.
        if (line.includes(':')) continue;

        const name = line;
        const props = {};
        while (i < lines.length) {
            const propLine = lines[i].trim();
            if (!propLine) {
                i++;
                break;
            }
            const colon = propLine.indexOf(':');
            if (colon < 0) break;
            props[propLine.slice(0, colon).trim()] = propLine.slice(colon + 1).trim();
            i++;
        }

        const xy = parsePair(props.xy, null);
        const size = parsePair(props.size, null);
        if (!xy || !size) continue;
        const orig = parsePair(props.orig, size);
        const offsetBottom = parsePair(props.offset, [0, 0]);
        const index = props.index !== undefined ? Number(props.index) : -1;
        const rotated = props.rotate === 'true' || props.rotate === '90';

        // libGDX хранит offset снизу вверх, Phaser — сверху вниз.
        const offsetYFromTop = orig[1] - offsetBottom[1] - size[1];
        const frameKey = Number.isInteger(index) && index !== -1 ? `${name}_${index}` : name;

        frames[frameKey] = {
            frame: { x: xy[0], y: xy[1], w: size[0], h: size[1] },
            rotated,
            trimmed: true,
            spriteSourceSize: { x: offsetBottom[0], y: offsetYFromTop, w: size[0], h: size[1] },
            sourceSize: { w: orig[0], h: orig[1] }
        };
    }

    return { frames };
}

// Полный прогон всех атласов или подмножества; в режиме checkOnly файлы не перезаписываются.
function generateAtlases(options = {}) {
    const baseDir = options.rootDir || rootDir;
    const only = options.only || null;
    const checkOnly = Boolean(options.checkOnly);
    const mismatches = [];
    const written = [];

    for (const entry of ATLASES) {
        if (only && !only.includes(entry.key)) continue;
        const atlasPath = path.join(baseDir, entry.atlas);
        const outPath = path.join(baseDir, entry.out);
        const content = convertAtlasContent(fs.readFileSync(atlasPath, 'utf8'));
        const serialized = `${JSON.stringify(content, null, 2)}\n`;
        const existing = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : null;

        if (existing !== serialized) {
            mismatches.push(entry.out);
            if (!checkOnly) {
                fs.mkdirSync(path.dirname(outPath), { recursive: true });
                fs.writeFileSync(outPath, serialized, 'utf8');
                written.push(entry.out);
            }
        }
    }

    return { mismatches, written };
}

module.exports = {
    ATLASES,
    convertAtlasContent,
    parseLibGdxAtlas: convertAtlasContent,
    generateAtlases
};

if (require.main === module) {
    const args = process.argv.slice(2);
    const checkOnly = args.includes('--check');
    const only = args.filter((a) => !a.startsWith('--'));
    const result = generateAtlases({ only: only.length ? only : null, checkOnly });

    if (checkOnly) {
        if (result.mismatches.length > 0) {
            console.error(
                `Atlas JSON out of date (run node scripts/convert_atlas.js): ${result.mismatches.join(', ')}`
            );
            process.exitCode = 1;
        } else {
            console.log('All atlas JSON files match tools/atlases sources.');
        }
    } else {
        console.log(
            result.written.length
                ? `Updated atlas JSON: ${result.written.join(', ')}`
                : 'Atlas JSON files already up to date.'
        );
    }
}
