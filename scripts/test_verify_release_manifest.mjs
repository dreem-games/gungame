import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
    verifyManifest,
    validateManifestFields,
    verifyReleaseManifest,
    verifyRequiredChecks,
    waitForChecks
} from './verify_release_manifest.mjs';

const sha = '1'.repeat(40);
const otherSha = '2'.repeat(40);

function validManifest(overrides = {}) {
    return {
        schemaVersion: 2,
        projectId: 'gungame',
        commitSha: sha,
        refType: 'branch',
        refName: 'web',
        system: 'x86_64-linux',
        outputs: {
            frontend: '/nix/store/00000000000000000000000000000000-gungame-frontend',
            backend: '/nix/store/11111111111111111111111111111111-gungame-server'
        },
        ...overrides
    };
}

test('valid web branch manifest passes', () => {
    assert.doesNotThrow(() =>
        verifyManifest(validManifest(), { commitSha: sha, refType: 'branch', refName: 'web', isCommitOnRef: true })
    );
});

test('valid SemVer tag manifest passes', () => {
    assert.doesNotThrow(() =>
        verifyManifest(validManifest({ refType: 'tag', refName: 'v1.2.3' }), {
            commitSha: sha,
            refType: 'tag',
            refName: 'v1.2.3',
            isCommitOnRef: true
        })
    );
});

test('preview must belong to its source branch', () => {
    const preview = validManifest({ refName: 'feat/visual-epic' });
    assert.doesNotThrow(() => verifyManifest(preview, { isCommitOnRef: true }));
    assert.throws(() => verifyManifest(preview, { isCommitOnRef: false }), /ancestor/i);
    assert.throws(() => verifyManifest(validManifest({ refName: 'feat/../bad' })), /refName/i);
});

test('non-SemVer tags v0.1 and v0.1-dev are rejected', () => {
    for (const tag of ['v0.1', 'v0.1-dev', '1.2.3', 'v01.2.3']) {
        assert.throws(
            () => verifyManifest(validManifest({ refType: 'tag', refName: tag }), { isCommitOnRef: true }),
            /refName|SemVer/i
        );
    }
});

test('commitSha mismatch against expected SHA is rejected', () => {
    assert.throws(() => verifyManifest(validManifest(), { commitSha: otherSha, isCommitOnRef: true }), /commitSha/i);
});

test('commit outside origin/web ancestry is rejected for branch and tag', () => {
    assert.throws(() => verifyManifest(validManifest(), { isCommitOnRef: false }), /web/i);
    assert.throws(
        () => verifyManifest(validManifest({ refType: 'tag', refName: 'v1.2.3' }), { isCommitOnRef: false }),
        /web/i
    );
});

test('schemaVersion, projectId, system, and unknown extra keys are rejected', () => {
    assert.throws(() => verifyManifest(validManifest({ schemaVersion: 1 })), /schemaVersion/i);
    assert.throws(() => verifyManifest(validManifest({ projectId: 'other' })), /projectId/i);
    assert.throws(() => verifyManifest(validManifest({ system: 'aarch64-linux' })), /system/i);
    assert.throws(() => verifyManifest(validManifest({ schema: 2 })), /key|schema/i);
});

test('store paths outside /nix/store strict format are rejected', () => {
    assert.throws(
        () =>
            verifyManifest(
                validManifest({ outputs: { frontend: '/tmp/evil', backend: validManifest().outputs.backend } })
            ),
        /store/i
    );
});

test('sha256 mismatch and inner/outer manifest mismatch are rejected', () => {
    assert.throws(
        () => verifyManifest(validManifest(), { assetSha256Hex: 'a'.repeat(64), actualSha256Hex: 'b'.repeat(64) }),
        /sha256/i
    );
    assert.throws(
        () =>
            verifyManifest(validManifest(), {
                outerManifestBytes: Buffer.from('{"a":1}'),
                innerManifestBytes: Buffer.from('{"a":2}')
            }),
        /manifest/i
    );
    const bytes = Buffer.from('{"same":true}');
    assert.doesNotThrow(() =>
        verifyManifest(validManifest(), { outerManifestBytes: bytes, innerManifestBytes: Buffer.from(bytes) })
    );
});

test('aliases point to the same verifier', () => {
    assert.equal(validateManifestFields, verifyManifest);
    assert.equal(verifyReleaseManifest, verifyManifest);
});

function check(name, conclusion, id, status = 'completed') {
    return { name, conclusion, status, id };
}

test('verifyRequiredChecks passes when all checks are green', () => {
    assert.doesNotThrow(() =>
        verifyRequiredChecks({
            check_runs: [
                check('Quality', 'success', 10),
                check('Nix packages', 'success', 11),
                check('E2E', 'success', 12)
            ]
        })
    );
});

test('verifyRequiredChecks uses max id (latest run) per check name', () => {
    const rerunFailed = {
        check_runs: [
            check('Quality', 'success', 10),
            check('Nix packages', 'success', 11),
            check('Quality', 'failure', 20)
        ]
    };
    assert.throws(() => verifyRequiredChecks(rerunFailed), /Quality/);
    const rerunPassed = {
        check_runs: [
            check('Quality', 'failure', 10),
            check('Quality', 'success', 20),
            check('Nix packages', 'success', 11),
            check('E2E', 'success', 12)
        ]
    };
    assert.doesNotThrow(() => verifyRequiredChecks(rerunPassed));
});

test('verifyRequiredChecks fails on missing, in_progress, or non-success checks', () => {
    assert.throws(() => verifyRequiredChecks({ check_runs: [check('Quality', 'success', 10)] }), /Nix packages/);
    assert.throws(
        () =>
            verifyRequiredChecks({
                check_runs: [check('Quality', null, 10, 'in_progress'), check('Nix packages', 'success', 11)]
            }),
        /Quality/
    );
    assert.throws(
        () =>
            verifyRequiredChecks({
                check_runs: [check('Quality', 'cancelled', 10), check('Nix packages', 'success', 11)]
            }),
        /Quality/
    );
});

test('verifyRequiredChecks rejects non-array payload safely', () => {
    assert.throws(() => verifyRequiredChecks(null));
    assert.throws(() => verifyRequiredChecks({ check_runs: 'nope' }));
});

test('publish-release.yml uses verified artifact manifest commitSha instead of workflow_run.head_sha and re-checks tags', () => {
    const yaml = readFileSync(new URL('../.github/workflows/publish-release.yml', import.meta.url), 'utf8');
    assert.equal(yaml.includes('EXPECTED_SHA: ${{ github.event.workflow_run.head_sha }}'), false);
    assert.equal(yaml.includes('COMMIT_SHA: ${{ github.event.workflow_run.head_sha }}'), false);
    assert.ok(yaml.includes('echo "EXPECTED_SHA=$commit_sha"'));
    assert.ok(yaml.includes('process.stdout.write(m.commitSha)'));
    assert.ok(yaml.includes('refs/tags/$ref_name:refs/tags/$ref_name'));
    assert.ok(yaml.includes('git rev-list -n 1 "refs/tags/$ref_name"'));
    const verifyIdx = yaml.indexOf('node scripts/verify_release_manifest.mjs');
    const publishIdx = yaml.indexOf('bash scripts/publish_nix_release.sh');
    const tagCheckIdx = yaml.indexOf('git rev-list -n 1 "refs/tags/$ref_name"');
    assert.ok(verifyIdx > 0 && publishIdx > verifyIdx && tagCheckIdx > verifyIdx && tagCheckIdx < publishIdx);
});

test('publish-release.yml passes GH_TOKEN to the publish step that runs gh release commands', () => {
    const yaml = readFileSync(new URL('../.github/workflows/publish-release.yml', import.meta.url), 'utf8');
    const stepIdx = yaml.indexOf('- name: Publish verified release');
    assert.ok(stepIdx > 0);
    const stepBlock = yaml.slice(stepIdx);
    const tokenIdx = stepBlock.indexOf('GH_TOKEN: ${{ github.token }}');
    const scriptIdx = stepBlock.indexOf('bash scripts/publish_nix_release.sh');
    assert.ok(tokenIdx > 0 && scriptIdx > tokenIdx);
});

test('CI waits for missing, queued and running checks, including E2E', async () => {
    const green = [check('Quality', 'success', 1), check('Nix packages', 'success', 2)];
    const states = [
        green,
        ...['queued', 'in_progress', 'completed'].map((status) =>
            green.concat(check('E2E', status === 'completed' ? 'success' : null, 3, status))
        )
    ];
    let elapsed = 0;
    await waitForChecks(() => states.shift(), {
        now: () => elapsed,
        delay: (ms) => {
            elapsed += ms;
        }
    });
    assert.equal(elapsed, 45000);
});

test('CI stops on terminal errors even while other checks are missing', async () => {
    await Promise.all(
        ['cancelled', 'failure', 'timed_out', 'skipped'].map((conclusion) =>
            assert.rejects(
                waitForChecks(() => [{ ...check('E2E', conclusion, 1), html_url: 'https://example.org/job' }], {
                    delay: assert.fail
                }),
                /example.org/
            )
        )
    );
    await assert.rejects(
        waitForChecks(() => [], { timeoutMs: 0 }),
        /CI timeout/
    );
    await assert.rejects(
        waitForChecks(
            () => {
                throw new Error('API error');
            },
            { delay: assert.fail }
        ),
        /API error/
    );
});
