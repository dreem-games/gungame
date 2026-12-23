import assert from 'node:assert/strict';
import test from 'node:test';

import { planBuildReleaseCleanup } from './cleanup_build_releases.mjs';

const nowMs = Date.parse('2026-06-01T00:00:00.000Z');
const daysAgo = (days) => new Date(nowMs - days * 86_400_000).toISOString();
const tagFor = (ch) => `gungame-build-${ch.repeat(40)}`;

test('cleanup deletes only old gungame-build tags and protects non-build, draft, keepTags and recent 5', () => {
    const releases = [
        ...Array.from({ length: 8 }, (_, i) => ({
            tagName: tagFor(String(i + 1)),
            createdAt: daysAgo(50 + i),
            isDraft: false
        })),
        { tagName: tagFor('a'), createdAt: daysAgo(90), isDraft: true },
        { tagName: tagFor('b'), createdAt: daysAgo(90), isDraft: false },
        { tagName: 'v1.2.3', createdAt: daysAgo(300), isDraft: false },
        { tagName: 'gungame-build-not-hex', createdAt: daysAgo(300), isDraft: false },
        { tagName: tagFor('c'), createdAt: daysAgo(10), isDraft: false }
    ];
    const plan = planBuildReleaseCleanup({ releases, nowMs, keepTags: [tagFor('b')] });
    const deletedTags = plan.toDelete.map((entry) => entry.tag);
    const skippedByTag = new Map(plan.skipped.map((entry) => [entry.tag, entry.reason]));

    assert.ok(!deletedTags.includes('v1.2.3'));
    assert.ok(!deletedTags.includes('gungame-build-not-hex'));
    assert.equal(skippedByTag.get('v1.2.3'), 'non-build-tag');
    assert.equal(skippedByTag.get(tagFor('a')), 'draft');
    assert.equal(skippedByTag.get(tagFor('b')), 'keep-tag');
    assert.equal(skippedByTag.get(tagFor('c')), 'too-new');
    for (const ch of ['1', '2', '3', '4', '5']) {
        assert.ok(!deletedTags.includes(tagFor(ch)), `recent tag ${ch} must be kept`);
        assert.equal(skippedByTag.get(tagFor(ch)), 'recent-five');
    }
    assert.deepEqual(deletedTags, [tagFor('6'), tagFor('7'), tagFor('8')]);
});

test('cleanup sorts output deterministically regardless of input order', () => {
    const items = [
        { tagName: tagFor('9'), createdAt: daysAgo(100), isDraft: false },
        { tagName: tagFor('3'), createdAt: daysAgo(50), isDraft: false },
        { tagName: tagFor('6'), createdAt: daysAgo(80), isDraft: false }
    ];
    const a = planBuildReleaseCleanup({ releases: items, nowMs });
    const b = planBuildReleaseCleanup({ releases: [...items].reverse(), nowMs });
    assert.deepEqual(a, b);
});

test('empty or malformed releases input never produces deletions of invalid tags', () => {
    const plan = planBuildReleaseCleanup({
        releases: [{ tagName: 'gungame-build-ABC', createdAt: daysAgo(500), isDraft: false }, { tagName: '' }],
        nowMs
    });
    assert.equal(plan.toDelete.length, 0);
});
