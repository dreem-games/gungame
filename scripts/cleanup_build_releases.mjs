#!/usr/bin/env node
// Планировщик очистки старых build-релизов gungame-build-<40 hex> (по умолчанию dry-run).
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BUILD_RELEASE_TAG_RE = /^gungame-build-[0-9a-f]{40}$/;

export function planBuildReleaseCleanup(options) {
    const releases = Array.isArray(options.releases) ? options.releases : [];
    const nowMs = options.nowMs;
    const olderThanDays = options.olderThanDays ?? 30;
    const keepTags = new Set(options.keepTags ?? []);
    const cutoffMs = olderThanDays * 86_400_000;

    const buildReleases = [];
    const skipped = [];

    for (const release of releases) {
        const tag = release.tagName ?? release.tag;
        if (typeof tag !== 'string' || !BUILD_RELEASE_TAG_RE.test(tag)) {
            skipped.push({ tag: String(tag ?? ''), reason: 'non-build-tag' });
            continue;
        }
        if (release.isDraft === true) {
            skipped.push({ tag, reason: 'draft' });
            continue;
        }
        buildReleases.push(release);
    }

    buildReleases.sort((a, b) => {
        const ta = Date.parse(a.createdAt || '') || 0;
        const tb = Date.parse(b.createdAt || '') || 0;
        return tb - ta || String(b.tagName ?? b.tag).localeCompare(String(a.tagName ?? a.tag));
    });

    const toDelete = [];
    let recentKept = 0;
    for (const release of buildReleases) {
        const tag = release.tagName ?? release.tag;
        const ts = Date.parse(release.createdAt || release.publishedAt || '');
        if (keepTags.has(tag)) {
            skipped.push({ tag, reason: 'keep-tag' });
            continue;
        }
        if (!Number.isFinite(ts)) {
            skipped.push({ tag, reason: 'unknown-age' });
            continue;
        }
        const olderEnough = nowMs - ts >= cutoffMs;
        if (!olderEnough) {
            skipped.push({ tag, reason: 'too-new' });
            continue;
        }
        if (recentKept < 5) {
            recentKept++;
            skipped.push({ tag, reason: 'recent-five' });
            continue;
        }
        toDelete.push({ tag, id: release.id, reason: 'older-than-threshold' });
    }

    const byTag = (a, b) => a.tag.localeCompare(b.tag);
    toDelete.sort(byTag);
    skipped.sort(byTag);
    return { toDelete, skipped };
}

function main(argv) {
    const execute = argv.includes('--execute');
    const olderIdx = argv.indexOf('--older-than-days');
    const olderThanDays = olderIdx >= 0 ? Number(argv[olderIdx + 1]) : 30;
    if (!Number.isFinite(olderThanDays) || olderThanDays <= 0) {
        throw new Error('--older-than-days must be a positive number');
    }
    const repo = process.env.GITHUB_REPOSITORY;
    if (!repo) throw new Error('GITHUB_REPOSITORY is required');

    const raw = execFileSync(
        'gh',
        ['release', 'list', '--repo', repo, '--limit', '1000', '--json', 'tagName,isDraft,createdAt'],
        { encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 }
    );
    const releases = JSON.parse(raw);
    const plan = planBuildReleaseCleanup({ releases, nowMs: Date.now(), olderThanDays });
    console.log(JSON.stringify({ dryRun: !execute, ...plan }, null, 2));

    if (execute) {
        for (const item of plan.toDelete) {
            if (!BUILD_RELEASE_TAG_RE.test(item.tag)) {
                throw new Error(`Refusing to delete non-build tag ${item.tag}`);
            }
            execFileSync('gh', ['release', 'delete', item.tag, '--repo', repo, '--yes', '--cleanup-tag'], {
                stdio: 'inherit'
            });
        }
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
    try {
        main(process.argv.slice(2));
    } catch (err) {
        console.error(err instanceof Error ? err.message : String(err));
        process.exitCode = 1;
    }
}
