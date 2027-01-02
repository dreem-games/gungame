#!/usr/bin/env node
// Verify release manifest.json and CI check-runs from a trusted checkout of the web branch.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

export const REQUIRED_CI_CHECKS = ['Quality', 'Nix packages', 'E2E'];
export const SEMVER_TAG_RE = /^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/;
export const STORE_PATH_RE = /^\/nix\/store\/[0-9abcdfghijklmnpqrsvwxyz]{32}-[A-Za-z0-9+._?=-]+$/;
const COMMIT_RE = /^[0-9a-f]{40}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const MANIFEST_KEYS = ['commitSha', 'outputs', 'projectId', 'refName', 'refType', 'schemaVersion', 'system'];

function isPlainObject(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function assertExactKeys(obj, expectedKeys, label) {
    if (!isPlainObject(obj)) throw new Error(`${label} must be an object`);
    const keys = Object.keys(obj).toSorted();
    const expected = Array.from(expectedKeys).toSorted();
    if (keys.length !== expected.length || keys.some((k, i) => k !== expected[i])) {
        throw new Error(`${label} has unexpected keys: ${keys.join(', ')}`);
    }
}

export function verifyManifest(manifest, expected = {}) {
    assertExactKeys(manifest, MANIFEST_KEYS, 'manifest');
    if (manifest.schemaVersion !== 2) throw new Error(`Unsupported schemaVersion: ${String(manifest.schemaVersion)}`);
    if (manifest.projectId !== 'gungame') throw new Error(`Unexpected projectId: ${String(manifest.projectId)}`);
    if (manifest.system !== 'x86_64-linux') throw new Error(`Unexpected system: ${String(manifest.system)}`);
    if (typeof manifest.commitSha !== 'string' || !COMMIT_RE.test(manifest.commitSha)) {
        throw new Error('Invalid commitSha in manifest');
    }
    if (manifest.refType !== 'branch' && manifest.refType !== 'tag') {
        throw new Error(`Invalid refType: ${String(manifest.refType)}`);
    }
    if (typeof manifest.refName !== 'string') throw new Error('refName must be a string');
    if (manifest.refType === 'branch') {
        try {
            execFileSync('git', ['check-ref-format', '--branch', manifest.refName], { stdio: 'ignore' });
        } catch {
            throw new Error('Invalid branch refName');
        }
    }
    if (manifest.refType === 'tag' && !SEMVER_TAG_RE.test(manifest.refName)) {
        throw new Error(`Tag refName must match strict SemVer vX.Y.Z, got ${manifest.refName}`);
    }

    assertExactKeys(manifest.outputs, ['frontend', 'backend'], 'manifest.outputs');
    for (const [key, value] of Object.entries(manifest.outputs)) {
        if (typeof value !== 'string' || !STORE_PATH_RE.test(value)) {
            throw new Error(`outputs.${key} is not a valid /nix/store path`);
        }
    }

    if (expected.commitSha !== undefined && manifest.commitSha !== expected.commitSha) {
        throw new Error(`commitSha mismatch: ${manifest.commitSha} !== ${expected.commitSha}`);
    }
    if (expected.refType !== undefined && manifest.refType !== expected.refType) {
        throw new Error(`refType mismatch: ${manifest.refType} !== ${expected.refType}`);
    }
    if (expected.refName !== undefined && manifest.refName !== expected.refName) {
        throw new Error(`refName mismatch: ${manifest.refName} !== ${expected.refName}`);
    }
    if (expected.isCommitOnRef !== undefined && expected.isCommitOnRef !== true) {
        throw new Error(
            `commit ${manifest.commitSha} is not an ancestor of ${manifest.refType === 'tag' ? 'web' : manifest.refName}`
        );
    }
    if (expected.assetSha256Hex !== undefined) {
        if (typeof expected.actualSha256Hex !== 'string' || expected.actualSha256Hex !== expected.assetSha256Hex) {
            throw new Error('Asset sha256 checksum mismatch');
        }
    }
    if (expected.outerManifestBytes !== undefined && expected.innerManifestBytes !== undefined) {
        const inner = Buffer.isBuffer(expected.innerManifestBytes)
            ? expected.innerManifestBytes
            : Buffer.from(expected.innerManifestBytes);
        const outer = Buffer.isBuffer(expected.outerManifestBytes)
            ? expected.outerManifestBytes
            : Buffer.from(expected.outerManifestBytes);
        if (inner.length !== outer.length || inner.compare(outer) !== 0) {
            throw new Error('Inner archive manifest.json differs byte-for-byte from outer manifest.json');
        }
    }

    return { ok: true, manifest };
}

export const validateManifestFields = verifyManifest;
export const verifyReleaseManifest = verifyManifest;

class PendingChecks extends Error {}

export function verifyRequiredChecks(checkRunsJson, requiredNames = REQUIRED_CI_CHECKS) {
    const runs = Array.isArray(checkRunsJson)
        ? checkRunsJson
        : isPlainObject(checkRunsJson) && Array.isArray(checkRunsJson.check_runs)
          ? checkRunsJson.check_runs
          : null;
    if (!runs) throw new Error('Invalid check-runs response');

    const latestByName = new Map();
    for (const run of runs) {
        if (!isPlainObject(run) || typeof run.name !== 'string' || typeof run.id !== 'number') continue;
        const prev = latestByName.get(run.name);
        if (!prev || run.id > prev.id) latestByName.set(run.name, run);
    }

    const pending = [];
    for (const name of requiredNames) {
        const run = latestByName.get(name);
        if (!run) {
            pending.push(name + ' is missing');
            continue;
        }
        const detail = name + ' (#' + run.id + '): ' + run.status + ' / ' + run.conclusion + ' ' + (run.html_url ?? '');
        if (['queued', 'requested', 'waiting', 'pending', 'in_progress'].includes(run.status)) {
            pending.push(detail);
        } else if (run.status !== 'completed' || run.conclusion !== 'success') {
            throw new Error('CI failed: ' + detail);
        }
    }
    if (pending.length) throw new PendingChecks(pending.join(', '));
    return { ok: true };
}

export async function waitForChecks(fetchRuns, { timeoutMs = 25 * 60_000, now = Date.now, delay = sleep } = {}) {
    const deadline = now() + timeoutMs;
    for (;;) {
        try {
            return verifyRequiredChecks(fetchRuns());
        } catch (error) {
            if (!(error instanceof PendingChecks)) throw error;
            const remaining = deadline - now();
            if (remaining <= 0) throw new Error('CI timeout: ' + error.message, { cause: error });
            console.log('Waiting for CI: ' + error.message);
            // oxlint-disable-next-line no-await-in-loop -- poll only after the previous request completes
            await delay(Math.min(15_000, remaining));
        }
    }
}

export function fetchCheckRunsForCommit(commitSha, repo, token) {
    const out = execFileSync('gh', ['api', `repos/${repo}/commits/${commitSha}/check-runs?per_page=100`], {
        encoding: 'utf8',
        maxBuffer: 16 * 1024 * 1024,
        timeout: 30_000,
        env: { ...process.env, GH_TOKEN: token, GITHUB_TOKEN: token }
    });
    return JSON.parse(out);
}

function isCommitAncestor(commitSha, baseRef) {
    try {
        execFileSync('git', ['merge-base', '--is-ancestor', commitSha, baseRef], { stdio: 'ignore' });
        return true;
    } catch {
        return false;
    }
}

export function verifyReleaseArtifactFromEnv(env = process.env) {
    const assetPath = env.ASSET_PATH;
    const expectedSha = env.EXPECTED_SHA;
    const expectedRefType = env.EXPECTED_REF_TYPE;
    const expectedRefName = env.EXPECTED_REF_NAME;
    const repo = env.GITHUB_REPOSITORY;
    const token = env.GH_TOKEN || env.GITHUB_TOKEN || '';
    if (!assetPath || !expectedSha || !repo || !token) {
        throw new Error('ASSET_PATH, EXPECTED_SHA, GITHUB_REPOSITORY and GH_TOKEN are required');
    }

    const expectedAssetName = `gungame-${expectedSha}-x86_64-linux.nix-cache.tar.gz`;
    if (basename(assetPath) !== expectedAssetName) {
        throw new Error(`Unexpected artifact filename: ${basename(assetPath)}`);
    }

    const shaFile = readFileSync(`${assetPath}.sha256`, 'utf8').trim();
    const shaParts = shaFile.split(/\s+/);
    if (shaParts.length < 2 || shaParts[1] !== basename(assetPath)) {
        throw new Error('Invalid .sha256 file content');
    }
    const actualSha256 = createHash('sha256').update(readFileSync(assetPath)).digest('hex');
    if (!HEX64_RE.test(shaParts[0]) || actualSha256 !== shaParts[0].toLowerCase()) {
        throw new Error('Asset sha256 does not match checksum file');
    }

    const outerBytes = readFileSync(join(dirname(assetPath), 'manifest.json'));
    const innerBytes = execFileSync('tar', ['-xOzf', assetPath, './manifest.json'], { maxBuffer: 4 * 1024 * 1024 });
    const manifest = JSON.parse(outerBytes.toString('utf8'));

    const webRef = env.WEB_REF || 'FETCH_HEAD';
    verifyManifest(manifest, { commitSha: expectedSha });
    const sourceRef = manifest.refType === 'tag' ? webRef : `refs/remotes/origin/${manifest.refName}`;
    const isCommitOnRef = isCommitAncestor(manifest.commitSha, sourceRef);
    const baselineOk = env.BASELINE_SHA ? isCommitAncestor(env.BASELINE_SHA, manifest.commitSha) : true;
    if (!baselineOk) throw new Error('commitSha does not descend from deployment baseline');

    verifyManifest(manifest, {
        commitSha: expectedSha,
        refType: expectedRefType,
        refName: expectedRefName,
        isCommitOnRef,
        outerManifestBytes: outerBytes,
        innerManifestBytes: innerBytes,
        assetSha256Hex: shaParts[0].toLowerCase(),
        actualSha256Hex: actualSha256
    });

    verifyRequiredChecks(fetchCheckRunsForCommit(manifest.commitSha, repo, token), REQUIRED_CI_CHECKS);
    return { ok: true, commitSha: manifest.commitSha };
}

async function main(argv) {
    if (argv[0] === '--check-ci') {
        const commitSha = argv[1];
        const repo = process.env.GITHUB_REPOSITORY;
        const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN || '';
        if (!commitSha || !COMMIT_RE.test(commitSha) || !repo || !token) {
            throw new Error(
                'Usage: verify_release_manifest.mjs --check-ci <40-hex-sha> [--wait] with GITHUB_REPOSITORY and GH_TOKEN'
            );
        }
        const fetchRuns = () => fetchCheckRunsForCommit(commitSha, repo, token);
        if (argv[2] === '--wait') await waitForChecks(fetchRuns);
        else verifyRequiredChecks(fetchRuns());
        console.log(`Required CI checks are green for ${commitSha}`);
        return;
    }
    const result = verifyReleaseArtifactFromEnv();
    console.log(`Release artifact verified for ${result.commitSha}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        await main(process.argv.slice(2));
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    }
}
