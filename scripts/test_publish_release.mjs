import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const SCRIPT = new URL('./publish_nix_release.sh', import.meta.url).pathname;
const sha = 'a'.repeat(40);
const assetName = `gungame-${sha}-x86_64-linux.nix-cache.tar.gz`;

function runPublish(state, options = {}) {
    const root = mkdtempSync(join(tmpdir(), 'publish-test-'));
    try {
        const binDir = join(root, 'bin');
        const assetDir = join(root, 'incoming', `gungame-release-${sha}`);
        mkdirSync(binDir, { recursive: true });
        mkdirSync(assetDir, { recursive: true });
        const asset = join(assetDir, assetName);
        const checksum = `${asset}.sha256`;
        writeFileSync(asset, 'payload');
        writeFileSync(checksum, `${'0'.repeat(64)}  ${assetName}\n`);

        const ghPath = join(binDir, 'gh');
        writeFileSync(
            ghPath,
            `#!/usr/bin/env bash
set -euo pipefail
printf '%s\\n' "$*" >> "$MOCK_ROOT/calls"
if [[ "$1" == "api" ]]; then
    for arg in "$@"; do
        case "$arg" in
            */releases/tags/*) echo "123"; exit 0 ;;
            */assets*) if [[ "$MOCK_STATE" == "incomplete" ]]; then echo "${assetName}"; else printf '%s\\n%s\\n' "${assetName}" "${assetName}.sha256"; fi; exit 0 ;;
        esac
    done
    echo "unexpected api call: $*" >&2
    exit 1
fi
case "$1 $2" in
    "release view")
        if [[ "$*" == *"--json author"* ]]; then
            echo "\${MOCK_AUTHOR:-github-actions[bot]}"
            exit 0
        fi
        case "$MOCK_STATE" in
            absent) exit 1 ;;
            denied) exit 1 ;;
            draft) echo true ;;
            published|incomplete) echo false ;;
            *) echo true ;;
        esac
        ;;
    "release create")
        if [[ "$MOCK_STATE" == "denied" ]]; then exit 1; fi
        ;;
    "release upload")
        if [[ "$MOCK_STATE" == "upload-fail" ]]; then exit 1; fi
        ;;
esac
`
        );
        chmodSync(ghPath, 0o755);

        const result = spawnSync('bash', [SCRIPT], {
            encoding: 'utf8',
            env: {
                ...process.env,
                PATH: `${binDir}:${process.env.PATH}`,
                MOCK_ROOT: root,
                MOCK_STATE: state,
                MOCK_AUTHOR: options.author ?? 'github-actions[bot]',
                GITHUB_REPOSITORY: 'dreem-games/gungame',
                COMMIT_SHA: sha,
                REF_TYPE: options.refType ?? 'tag',
                REF_NAME: options.refName ?? 'v1.2.3',
                ASSET: asset,
                CHECKSUM: checksum
            }
        });
        const callsPath = join(root, 'calls');
        const calls = existsSync(callsPath) ? readFileSync(callsPath, 'utf8').trim().split('\n').filter(Boolean) : [];
        return { status: result.status, stdout: result.stdout, stderr: result.stderr, calls };
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

test('already published complete release is left untouched', () => {
    const result = runPublish('published');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /already published/);
    assert.ok(!result.calls.some((c) => c.startsWith('release upload')));
    assert.ok(!result.calls.some((c) => c.startsWith('release edit')));
});

test('absent release is created as a draft, uploaded, and published', () => {
    const result = runPublish('absent');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.calls.length, 4);
    assert.ok(result.calls[0].startsWith('release view'));
    assert.ok(result.calls[1].startsWith('release create'));
    assert.ok(result.calls[1].includes('--draft'));
    assert.ok(result.calls[1].includes('--verify-tag'));
    assert.ok(result.calls[2].startsWith('release upload'));
    assert.ok(result.calls[3].startsWith('release edit'));
    assert.ok(result.calls[3].includes('--draft=false'));
});

test('branch web release creates prerelease tag gungame-build-<sha>', () => {
    const result = runPublish('absent', { refType: 'branch', refName: 'web' });
    assert.equal(result.status, 0, result.stderr);
    assert.ok(result.calls[1].includes(`gungame-build-${sha}`));
    assert.ok(result.calls[1].includes('--prerelease'));
    assert.ok(result.calls[1].includes('--target'));
});

test('non-SemVer tag is rejected before any gh call', () => {
    const result = runPublish('absent', { refType: 'tag', refName: 'v0.1-dev' });
    assert.notEqual(result.status, 0);
    assert.equal(result.calls.length, 0);
});

test('denied draft lookup fails on create without uploading', () => {
    const result = runPublish('denied');
    assert.notEqual(result.status, 0);
    assert.ok(!result.calls.some((c) => c.startsWith('release upload')));
});

test('incomplete immutable published release fails closed', () => {
    const result = runPublish('incomplete');
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /incomplete/i);
    assert.ok(!result.calls.some((c) => c.startsWith('release upload')));
});

test('retry resumes a bot-owned draft with upload and edit', () => {
    const result = runPublish('draft');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.calls.length, 4);
    assert.ok(result.calls[0].startsWith('release view'));
    assert.ok(result.calls[1].includes('--json author'));
    assert.ok(result.calls[2].startsWith('release upload'));
    assert.ok(result.calls[3].startsWith('release edit'));
});

test('upload failure leaves draft unpublished', () => {
    const result = runPublish('upload-fail');
    assert.notEqual(result.status, 0);
    assert.ok(!result.calls.some((c) => c.startsWith('release edit')));
});

test('human-owned draft is never uploaded to or published', () => {
    const result = runPublish('draft', { author: 'octocat' });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /not created by github-actions\[bot\]/);
    assert.ok(!result.calls.some((c) => c.startsWith('release upload')));
    assert.ok(!result.calls.some((c) => c.startsWith('release edit')));
});
