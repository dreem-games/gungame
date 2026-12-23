import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { findOnlyMarkers } from './run_node_tests.mjs';

const RUNNER = new URL('./run_node_tests.mjs', import.meta.url).pathname;

test('findOnlyMarkers detects focused test/it/describe calls and ignores // comments', () => {
    const tOnly = `test${'.only'}`;
    const iOnly = `it${'.only'}`;
    const dOnly = `describe${'.only'}`;
    const code = [
        "test('ok', () => {});",
        `${tOnly}("bad", () => {});`,
        `${iOnly} ("bad2", () => {});`,
        `${dOnly}("bad3", () => {});`,
        `// ${tOnly}("commented", () => {});`,
        `   // ${dOnly}("also commented", () => {});`
    ].join('\n');
    const markers = findOnlyMarkers(code);
    assert.equal(markers.length, 3);
});

test('runner fails when zero test files match', () => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-empty-'));
    try {
        const result = spawnSync(process.execPath, [RUNNER, dir], { encoding: 'utf8' });
        assert.notEqual(result.status, 0);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('runner rejects .only in files before running any tests', () => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-only-'));
    try {
        mkdirSync(join(dir, 'sub'));
        const tOnly = `test${'.only'}`;
        writeFileSync(join(dir, 'sub', 'a.test.mjs'), `import test from 'node:test';\n${tOnly}('x', () => {});\n`);
        writeFileSync(join(dir, 'sentinel.txt'), 'untouched');
        const result = spawnSync(process.execPath, [RUNNER, dir], { encoding: 'utf8' });
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /\.only/);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});

test('runner executes passing .test.mjs files in explicit file mode and returns exit code', () => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-pass-'));
    try {
        const file = join(dir, 'single.spec.mjs');
        writeFileSync(
            file,
            "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('ok', () => assert.equal(1, 1));\n"
        );
        const ok = spawnSync(process.execPath, [RUNNER, file], { encoding: 'utf8' });
        assert.equal(ok.status, 0, ok.stderr);

        writeFileSync(
            file,
            "import test from 'node:test';\nimport assert from 'node:assert/strict';\ntest('fail', () => assert.equal(1, 2));\n"
        );
        const bad = spawnSync(process.execPath, [RUNNER, file], { encoding: 'utf8' });
        assert.notEqual(bad.status, 0);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
