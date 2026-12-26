import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const SCRIPT = new URL('./build_nix_release.sh', import.meta.url).pathname;

function git(cwd, args) {
    const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
}

function setupRepo() {
    const root = mkdtempSync(join(tmpdir(), 'build-guard-'));
    const repo = join(root, 'repo');
    const bin = join(root, 'bin');
    mkdirSync(repo);
    mkdirSync(bin);
    git(repo, ['init', '-q', '-b', 'web']);
    git(repo, ['config', 'user.email', 'test@example.com']);
    git(repo, ['config', 'user.name', 'Test']);
    writeFileSync(join(repo, 'file.txt'), 'clean\n');
    git(repo, ['add', 'file.txt']);
    git(repo, ['commit', '-q', '-m', 'init']);
    const sha = git(repo, ['rev-parse', 'HEAD']);

    const nixLog = join(root, 'nix-calls');
    const nixPath = join(bin, 'nix');
    writeFileSync(
        nixPath,
        `#!/usr/bin/env bash
echo "NIX WAS CALLED: $*" >> "${nixLog}"
if [[ "\${1:-}" == "build" ]]; then
    if [[ "$*" == *gungame-frontend* ]]; then
        echo "/nix/store/00000000000000000000000000000000-gungame-frontend"
    else
        echo "/nix/store/00000000000000000000000000000000-gungame-server"
    fi
elif [[ "\${1:-}" == "hash" ]]; then
    echo "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
fi
`
    );
    chmodSync(nixPath, 0o755);
    return { root, repo, bin, sha, nixLog };
}

function runBuild(ctx, envOverrides = {}) {
    const result = spawnSync('bash', [SCRIPT, join(ctx.root, 'out')], {
        cwd: ctx.repo,
        encoding: 'utf8',
        env: {
            ...process.env,
            PATH: `${ctx.bin}:${process.env.PATH}`,
            GUNGAME_COMMIT_SHA: ctx.sha,
            GUNGAME_REF_TYPE: 'branch',
            GUNGAME_REF_NAME: 'web',
            GUNGAME_BASELINE_SHA: ctx.sha,
            ...envOverrides
        }
    });
    const nixCalled = existsSync(ctx.nixLog);
    const nixText = nixCalled ? readFileSync(ctx.nixLog, 'utf8') : '';
    return { status: result.status, stderr: result.stderr, nixCalled, nixText, root: ctx.root, sha: ctx.sha };
}

test('clean tree on web passes guards and invokes nix build', () => {
    const ctx = setupRepo();
    try {
        const result = runBuild(ctx);
        assert.equal(result.status, 0, result.stderr);
        assert.ok(result.nixCalled);
        const manifest = JSON.parse(readFileSync(join(ctx.root, 'out', 'manifest.json'), 'utf8'));
        assert.equal(manifest.commitSha, ctx.sha);
        assert.equal(manifest.refName, 'web');
        assert.equal(manifest.refType, 'branch');
    } finally {
        rmSync(ctx.root, { recursive: true, force: true });
    }
});

test('clean tree on preview passes guards and invokes nix build', () => {
    const ctx = setupRepo();
    try {
        const result = runBuild(ctx, { GUNGAME_REF_NAME: 'feat/visual-epic' });
        assert.equal(result.status, 0, result.stderr);
        assert.ok(result.nixCalled);
        const manifest = JSON.parse(readFileSync(join(ctx.root, 'out', 'manifest.json'), 'utf8'));
        assert.equal(manifest.commitSha, ctx.sha);
        assert.equal(manifest.refName, 'feat/visual-epic');
        assert.equal(manifest.refType, 'branch');
    } finally {
        rmSync(ctx.root, { recursive: true, force: true });
    }
});

test('clean tree on SemVer tag passes guards', () => {
    const ctx = setupRepo();
    try {
        git(ctx.repo, ['tag', 'v1.2.3']);
        const result = runBuild(ctx, { GUNGAME_REF_TYPE: 'tag', GUNGAME_REF_NAME: 'v1.2.3' });
        assert.equal(result.status, 0, result.stderr);
        assert.ok(result.nixCalled);
    } finally {
        rmSync(ctx.root, { recursive: true, force: true });
    }
});

test('modified tracked file is rejected before nix is invoked', () => {
    const ctx = setupRepo();
    try {
        writeFileSync(join(ctx.repo, 'file.txt'), 'dirty\n');
        const result = runBuild(ctx);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /dirty working tree/i);
        assert.equal(result.nixCalled, false);
    } finally {
        rmSync(ctx.root, { recursive: true, force: true });
    }
});

test('untracked file is rejected before nix is invoked', () => {
    const ctx = setupRepo();
    try {
        writeFileSync(join(ctx.repo, 'untracked.txt'), 'new\n');
        const result = runBuild(ctx);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /dirty working tree/i);
        assert.equal(result.nixCalled, false);
    } finally {
        rmSync(ctx.root, { recursive: true, force: true });
    }
});

test('invalid branch name is rejected before nix is invoked', () => {
    const ctx = setupRepo();
    try {
        const result = runBuild(ctx, { GUNGAME_REF_NAME: 'feat/../bad' });
        assert.notEqual(result.status, 0);
        assert.equal(result.nixCalled, false);
    } finally {
        rmSync(ctx.root, { recursive: true, force: true });
    }
});

test('HEAD mismatch is rejected before nix is invoked', () => {
    const ctx = setupRepo();
    try {
        const result = runBuild(ctx, { GUNGAME_COMMIT_SHA: '0'.repeat(40) });
        assert.notEqual(result.status, 0);
        assert.equal(result.nixCalled, false);
    } finally {
        rmSync(ctx.root, { recursive: true, force: true });
    }
});
