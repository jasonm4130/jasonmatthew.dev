import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseFrontmatter, isPublished, isPreviewBuild, isVisible } from './article-publish.mjs';

// Fixed reference points (Date.now() is not used in tests).
const NOW = new Date('2026-07-18T00:00:00Z').getTime();
const FUTURE = { draft: false, publishDate: new Date('2026-08-01T00:00:00Z') };
const PAST = { draft: false, publishDate: new Date('2026-07-01T00:00:00Z') };

test('parseFrontmatter reads draft + publishDate (LF)', () => {
  const { draft, publishDate } = parseFrontmatter('---\ntitle: X\npublishDate: 2026-08-01\ndraft: true\n---\n\nBody');
  assert.equal(draft, true);
  assert.equal(publishDate.getTime(), new Date('2026-08-01T00:00:00Z').getTime());
});

test('parseFrontmatter reads quoted publishDate and CRLF', () => {
  const { draft, publishDate } = parseFrontmatter("---\r\ntitle: X\r\npublishDate: '2026-08-01'\r\n---\r\n\r\nBody");
  assert.equal(draft, true); // no draft field → draft
  assert.equal(publishDate.getTime(), new Date('2026-08-01T00:00:00Z').getTime());
});

test('parseFrontmatter preserves a timestamped publishDate (matches Zod coercion)', () => {
  const { publishDate } = parseFrontmatter("---\npublishDate: '2026-08-01T23:59:00Z'\n---\nx");
  assert.equal(publishDate.toISOString(), '2026-08-01T23:59:00.000Z');
});

test('parseFrontmatter ignores a YAML inline comment on publishDate', () => {
  const { publishDate } = parseFrontmatter('---\npublishDate: 2026-08-01 # scheduled\n---\nx');
  assert.equal(publishDate.getTime(), new Date('2026-08-01T00:00:00Z').getTime());
});

test('isPublished: draft is never published', () => {
  assert.equal(isPublished({ draft: true, publishDate: new Date('2020-01-01') }, NOW), false);
});

test('isPublished: past date is published, future date is not', () => {
  assert.equal(isPublished(PAST, NOW), true);
  assert.equal(isPublished(FUTURE, NOW), false);
});

test('isPublished: a non-draft with no date is published', () => {
  assert.equal(isPublished({ draft: false, publishDate: null }, NOW), true);
});

test('only an explicit draft: false publishes', () => {
  const read = (line) => parseFrontmatter(`---\npublishDate: 2026-07-01\n${line}\n---\nx`);
  assert.equal(isPublished(read('title: X'), NOW), false);
  assert.equal(isPublished(read('draft: true'), NOW), false);
  assert.equal(isPublished(read('draft: false'), NOW), true);
});

test('a bare publishDate arrives at midnight in Brisbane', () => {
  const state = parseFrontmatter('---\npublishDate: 2026-08-01\ndraft: false\n---\nx');
  const midnight = Date.parse('2026-08-01T00:00:00+10:00');
  assert.equal(isPublished(state, midnight - 1), false);
  assert.equal(isPublished(state, midnight), true);
});

test('isPublished respects a time of day', () => {
  const state = { draft: false, publishDate: new Date('2026-08-01T23:59:00Z') };
  assert.equal(isPublished(state, Date.parse('2026-08-01T00:00:00Z')), false);
});

test('isPreviewBuild: only a non-main Workers Build', () => {
  assert.equal(isPreviewBuild({ WORKERS_CI: '1', WORKERS_CI_BRANCH: 'feat/x' }), true);
  for (const env of [
    {},
    { WORKERS_CI: '1' },
    { WORKERS_CI: '1', WORKERS_CI_BRANCH: '' },
    { WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main' },
    { WORKERS_CI_BRANCH: 'feat/x' },
    { CI: 'true', GITHUB_ACTIONS: 'true', GITHUB_REF_NAME: 'feat/x' },
  ]) {
    assert.equal(isPreviewBuild(env), false, JSON.stringify(env));
  }
});

test('isVisible: preview shows drafts and scheduled posts, production neither', () => {
  for (const state of [FUTURE, { ...PAST, draft: true }]) {
    assert.equal(isVisible(state, { now: NOW, preview: true }), true);
    assert.equal(isVisible(state, { now: NOW, preview: false }), false);
  }
  assert.equal(isVisible(PAST, { now: NOW, preview: false }), true);
});

test('parseFrontmatter fails closed on malformed frontmatter', () => {
  const cases = [
    'no frontmatter',
    '---\npublishDate: 2026-07-01\nunterminated',
    '---\ntitle: X\n---\nx',
    '---\ndraft: false\npublishDate:\n---\nx',
    '---\ndraft: false\npublishDate: soon\n---\nx',
    "---\npublishDate: 2026-07-01\ndraft: 'false'\n---\nx",
    '---\ndraft: false\npublishDate: 2026-07-01\ntags: [unclosed\n---\nx',
  ];
  for (const raw of cases) {
    // Twice: gray-matter's cache would swallow the YAML error on a repeat parse.
    assert.equal(isPublished(parseFrontmatter(raw), NOW), false, raw);
    assert.equal(isPublished(parseFrontmatter(raw), NOW), false, raw);
  }
});
