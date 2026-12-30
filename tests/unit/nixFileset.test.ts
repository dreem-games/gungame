import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const rootDir = fileURLToPath(new URL('../../', import.meta.url));
const packagesNix = fs.readFileSync(path.join(rootDir, 'nix/packages.nix'), 'utf8');

function parseFilesetEntries(source: string, name: 'frontendSource' | 'serverSource'): string[] {
    const blockRe = new RegExp(`${name}\\s*=\\s*lib\\.fileset\\.toSource\\s*\\{([\\s\\S]*?)\\n  \\};`);
    const block = blockRe.exec(source)?.[1];
    assert.ok(block, `В nix/packages.nix не найден блок ${name}`);
    const unions = /lib\.fileset\.unions\s*\[([\s\S]*?)\]/.exec(block)?.[1];
    assert.ok(unions, `В ${name} не найден список lib.fileset.unions`);
    return [...unions.matchAll(/\.\.\/([^\s;\]]+)/g)].map((match) => match[1]);
}

function isInFileset(repoRelPath: string, entries: string[]): boolean {
    return entries.some((entry) => entry === repoRelPath || repoRelPath.startsWith(`${entry}/`));
}

function walkTsFiles(dir: string): string[] {
    const files: string[] = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) files.push(...walkTsFiles(full));
        else if (entry.isFile() && entry.name.endsWith('.ts')) files.push(full);
    }
    return files.toSorted();
}

function relativeImports(filePath: string): string[] {
    const specs: string[] = [];
    const re = /\b(?:from|import)\s*\(?\s*['"]([^'"]+)['"]/g;
    for (const match of fs.readFileSync(filePath, 'utf8').matchAll(re)) {
        if (match[1].startsWith('.')) specs.push(match[1]);
    }
    return specs;
}

function toRepoRel(absPath: string): string {
    return path.relative(rootDir, absPath).split(path.sep).join('/');
}

test('nix/packages.nix frontendSource включает все scripts/* файлы, импортируемые из src/tests/server/shared', () => {
    const entries = parseFilesetEntries(packagesNix, 'frontendSource');
    assert.ok(entries.length >= 15, `frontendSource должен содержать >= 15 записей, получено ${entries.length}`);
    assert.ok(entries.includes('scripts/pack_sfx.mjs'), 'frontendSource должен включать scripts/pack_sfx.mjs');

    const files = ['src', 'tests', 'server', 'shared'].flatMap((dir) => walkTsFiles(path.join(rootDir, dir)));
    let scriptImports = 0;
    for (const file of files) {
        for (const spec of relativeImports(file)) {
            const rel = toRepoRel(path.resolve(path.dirname(file), spec));
            if (!rel.startsWith('scripts/')) continue;
            scriptImports++;
            assert.ok(
                isInFileset(rel, entries),
                `${toRepoRel(file)} импортирует ${rel}, отсутствующий в fileset frontendSource (nix/packages.nix)`
            );
        }
    }
    assert.ok(scriptImports > 0, 'Не найдено ни одного импорта scripts/* — проверьте regex парсинга импортов');
});

test('nix/packages.nix serverSource закрывает относительные импорты server/ и shared/', () => {
    const entries = parseFilesetEntries(packagesNix, 'serverSource');
    assert.ok(entries.includes('server') && entries.includes('shared'), 'serverSource должен включать server и shared');

    const files = ['server', 'shared'].flatMap((dir) => walkTsFiles(path.join(rootDir, dir)));
    let importCount = 0;
    for (const file of files) {
        for (const spec of relativeImports(file)) {
            const resolved = path.resolve(path.dirname(file), spec);
            const rel = toRepoRel(resolved);
            importCount++;
            assert.ok(fs.existsSync(resolved), `${toRepoRel(file)}: импортируемый файл не существует: ${rel}`);
            assert.ok(
                isInFileset(rel, entries),
                `${toRepoRel(file)} импортирует ${rel} вне fileset serverSource (nix/packages.nix)`
            );
        }
    }
    assert.ok(importCount > 50, `Ожидалось > 50 относительных импортов в server/shared, найдено ${importCount}`);
});
