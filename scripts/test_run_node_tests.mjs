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

test('findOnlyMarkers rejects skip/todo modifiers and process exit calls but not ordinary options', () => {
    const sSkip = ['test', 'skip'].join('.');
    const iTodo = ['it', 'todo'].join('.');
    const dSkip = ['describe', 'skip'].join('.');
    const skipOpt = ['skip', 'true'].join(': ');
    const exitCall = ['process', 'exit(0)'].join('.');
    const code = [
        `${sSkip}('s', () => {});`,
        `${iTodo}('t', () => {});`,
        `${dSkip} ('d', () => {});`,
        `test('o', { ${skipOpt} }, () => {});`,
        `${exitCall}`,
        `test('plain skip word', () => {}); // skip mention`
    ].join('\n');
    assert.equal(findOnlyMarkers(code).length, 5);
});

test('runner rejects skip option and process exit before executing any test', () => {
    const dir = mkdtempSync(join(tmpdir(), 'runner-skip-'));
    try {
        const f1 = join(dir, 'a.test.mjs');
        const f2 = join(dir, 'b.test.mjs');
        const skipOpt = ['skip', 'true'].join(': ');
        const exitCall = ['process', 'exit(0)'].join('.');
        writeFileSync(f1, `import test from 'node:test';\ntest('x', { ${skipOpt} }, () => {});\n`);
        writeFileSync(f2, `import test from 'node:test';\ntest('y', () => {});\n`);
        const r1 = spawnSync(process.execPath, [RUNNER, f1, f2], { encoding: 'utf8' });
        assert.notEqual(r1.status, 0);
        assert.match(r1.stderr, /forbidden/);

        writeFileSync(f1, `import test from 'node:test';\ntest('x', () => { ${exitCall}; });\n`);
        const r2 = spawnSync(process.execPath, [RUNNER, f1, f2], { encoding: 'utf8' });
        assert.notEqual(r2.status, 0);
        assert.match(r2.stderr, /forbidden/);
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
});
