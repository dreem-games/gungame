import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));

// Убираем блочные комментарии и строки целострочных комментариев, чтобы текст документации не давал ложных срабатываний.
function codeOnly(source: string): string {
    return source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('//'))
        .join('\n');
}

function tsFilesIn(dirName: string): string[] {
    const dir = resolve(repoRoot, dirName);
    return readdirSync(dir)
        .filter((name) => name.endsWith('.ts'))
        .toSorted()
        .map((name) => resolve(dir, name));
}

test('Границы модулей: server/ не читает системные часы Date.now, server/ и shared/ не трогают window./document.', () => {
    const wallClockNeedle = ['Date', 'now'].join('.');
    const windowNeedle = ['window', ''].join('.');
    const documentNeedle = ['document', ''].join('.');

    // Негативные фикстуры: проверяем, что сам детектор ловит запрещённые обращения и пропускает комментарии.
    const fakeBadSource = `const t = ${wallClockNeedle}();\n// ${windowNeedle}open('x')`;
    assert.ok(codeOnly(fakeBadSource).includes(wallClockNeedle), 'детектор ловит Date.now в коде');
    assert.equal(codeOnly('// ' + wallClockNeedle + '()').includes(wallClockNeedle), false, 'комментарий не считается');

    const serverFiles = tsFilesIn('server');
    const sharedFiles = tsFilesIn('shared');
    assert.ok(serverFiles.length >= 4 && sharedFiles.length >= 10, 'файлы модулей найдены на диске');

    for (const file of [...serverFiles, ...sharedFiles]) {
        const code = codeOnly(readFileSync(file, 'utf8'));
        assert.equal(code.includes(wallClockNeedle), false, `${file} содержит обращение к системным часам`);
        assert.equal(code.includes(windowNeedle), false, `${file} обращается к браузерному window`);
        assert.equal(code.includes(documentNeedle), false, `${file} обращается к браузерному document`);
    }
});

test('Чистота симуляции: World.ts не знает про WebSocket/ws/сокеты, Matter импортируется только из matter-js', () => {
    const worldCode = codeOnly(readFileSync(resolve(repoRoot, 'server/World.ts'), 'utf8'));
    assert.equal(worldCode.includes('WebSocket'), false);
    assert.equal(/\bsocket\b/i.test(worldCode), false, 'в World.ts нет слова socket');
    assert.equal(/from\s+['"]ws['"]/.test(worldCode), false);

    for (const file of [...tsFilesIn('server'), ...tsFilesIn('shared')]) {
        const code = codeOnly(readFileSync(file, 'utf8'));
        const importLines = code.split('\n').filter((l) => l.includes('matter'));
        for (const line of importLines) {
            assert.ok(line.includes("from 'matter-js'"), `импорт физики только из matter-js: ${file}: ${line}`);
        }
    }
    assert.ok(worldCode.includes("from 'matter-js'"), 'сам World.ts использует Matter через пакет matter-js');
});
