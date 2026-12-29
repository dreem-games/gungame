import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';

import { resolveCommitHash } from '../../vite.config.mts';

test('resolveCommitHash: приоритет VITE_COMMIT_HASH и GITHUB_SHA с урезанием до 7 символов, фолбэк на git', () => {
    assert.equal(resolveCommitHash({ VITE_COMMIT_HASH: '0123456789abcdef' }), '0123456');
    assert.equal(resolveCommitHash({ VITE_COMMIT_HASH: '  abcdef98765 ', GITHUB_SHA: 'ffffffffffffffff' }), 'abcdef9');
    assert.equal(resolveCommitHash({ GITHUB_SHA: 'abcdef1234567890' }), 'abcdef1');
    assert.equal(resolveCommitHash({ VITE_COMMIT_HASH: '  ', GITHUB_SHA: 'abcdef1234567890' }), 'abcdef1');

    const fromGit = resolveCommitHash({});
    assert.match(fromGit, /^[0-9a-f]{7}$/);
    assert.equal(fromGit, execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { encoding: 'utf8' }).trim());
});
