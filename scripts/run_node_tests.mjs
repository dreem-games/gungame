#!/usr/bin/env node
import { spawnSync } from 'node:child_process';
// Единый раннер node:test без зависимостей: принимает файлы и/или каталоги, запрещает .only/.skip/.todo, skip: true и process.exit.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ONLY_PATTERN = /\b(?:test|it|describe)\s*\.\s*(?:only|skip|todo)\b|\bskip\s*:\s*true\b|\bprocess\.exit\s*\(/;
const TEST_FILE_PATTERN = /\.test\.(?:ts|mjs|js)$/;

export function findOnlyMarkers(source) {
    const found = [];
    const lines = String(source).split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        if (line.trimStart().startsWith('//')) continue;
        const m = ONLY_PATTERN.exec(line);
        if (m) found.push({ line: i + 1, match: m[0] });
    }
    return found;
}

function collectFromDir(dir, out) {
    for (const entry of readdirSync(dir).toSorted()) {
        const full = resolve(dir, entry);
        if (statSync(full).isDirectory()) collectFromDir(full, out);
        else if (TEST_FILE_PATTERN.test(entry)) out.add(full);
    }
}

export function collectTestFiles(args) {
    const files = new Set();
    for (const arg of args) {
        const full = resolve(arg);
        if (!existsSync(full)) continue;
        if (statSync(full).isDirectory()) collectFromDir(full, files);
        else files.add(full);
    }
    return [...files].toSorted();
}

export function main(argv = process.argv.slice(2)) {
    const files = collectTestFiles(argv.length ? argv : ['tests']);
    if (files.length === 0) {
        console.error('run_node_tests: no test files matched the given paths.');
        process.exitCode = 1;
        return 1;
    }

    const onlyOffenders = [];
    for (const file of files) {
        for (const marker of findOnlyMarkers(readFileSync(file, 'utf8'))) {
            onlyOffenders.push(`${file}:${marker.line} (${marker.match})`);
        }
    }
    if (onlyOffenders.length > 0) {
        console.error(
            `run_node_tests: forbidden .only/.skip/.todo/skip:true/process.exit markers found before test execution:\n${onlyOffenders.join('\n')}`
        );
        process.exitCode = 1;
        return 1;
    }

    // Сбрасываем переменные дочернего раннера, чтобы вложенный node --test сам считал код возврата.
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('NODE_TEST')));
    const result = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env });
    const code = result.status ?? 1;
    process.exitCode = code;
    return code;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    main();
}
