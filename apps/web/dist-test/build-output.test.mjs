// Checks the built site, so it runs after `astro build` (not part of `pnpm test`),
// with the same environment as the build, which decides production or preview.
// Publishing a post needs no edit here: the snapshot only has to stay true for the
// pages it lists. After deliberately changing a snapshotted heading or removing a
// page, rewrite it with `UPDATE_SNAPSHOT=1 pnpm -F @jasonmatthew/web test:dist`.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isPreviewBuild, isVisible, loadEntryStates } from '../src/utils/article-publish.mjs';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const dist = path('../dist/');
const snapshotFile = path('./snapshot.json');
const read = (file) => readFileSync(dist + file, 'utf8');
const fileFor = (route) => (route.endsWith('/') ? `${route.slice(1)}index.html` : route.slice(1));

const files = readdirSync(dist, { recursive: true }).filter((file) => /\.(html|xml)$/.test(file));
// The moment of the build, so a post whose date arrives afterwards still counts as scheduled.
const builtAt = statSync(`${dist}rss.xml`).mtimeMs;
const preview = isPreviewBuild();

const collections = Object.fromEntries(
  [
    ['writing', '../../../packages/content/articles'],
    ['projects', '../../../packages/content/projects'],
  ].map(([section, dir]) => [section, loadEntryStates(path(dir))]),
);
const entries = Object.entries(collections).flatMap(([section, states]) =>
  [...states].map(([slug, state]) => ({ section, slug, state, route: `/${section}/${slug}/` })),
);
const published = entries.filter(({ state }) => isVisible(state, { now: builtAt, preview }));
const hidden = entries.filter((entry) => !published.includes(entry));

const headingIds = (route) =>
  [...read(fileFor(route)).matchAll(/<h[1-6]\b[^>]*?\sid="([^"]*)"/g)].map((match) => match[1]);
const linksTo = (text, { section, slug }) =>
  new RegExp(`/${section}/${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[/"'<?#])`).test(text);

if (process.env.UPDATE_SNAPSHOT) {
  const routes = [
    '/',
    '/404.html',
    '/about/',
    '/contact/',
    '/now/',
    '/projects/',
    '/rss.xml',
    '/sitemap-0.xml',
    '/sitemap-index.xml',
    '/tags/',
    '/threads/',
    '/writing/',
  ];
  const ids = Object.fromEntries(published.map(({ route }) => [route, headingIds(route)]).sort());
  writeFileSync(snapshotFile, `${JSON.stringify({ routes, headingIds: ids }, null, 2)}\n`);
}
const snapshot = JSON.parse(readFileSync(snapshotFile, 'utf8'));

test('every expected route is built', () => {
  const expected = [...snapshot.routes, ...Object.keys(snapshot.headingIds), ...published.map(({ route }) => route)];
  assert.deepEqual(
    expected.filter((route) => !existsSync(dist + fileFor(route))),
    [],
  );
});

test('heading IDs match the snapshot, so existing anchor links still land', () => {
  const current = Object.fromEntries(Object.keys(snapshot.headingIds).map((route) => [route, headingIds(route)]));
  assert.deepEqual(current, snapshot.headingIds);
});

test('published entries are in the sitemap, and published articles in RSS', () => {
  const sitemap = read('sitemap-0.xml');
  const rss = read('rss.xml');
  for (const entry of published) {
    assert.ok(linksTo(sitemap, entry), `${entry.route} missing from the sitemap`);
    if (entry.section === 'writing') assert.ok(linksTo(rss, entry), `${entry.route} missing from RSS`);
  }
});

test('drafts and scheduled entries have no page and nothing links to them', () => {
  for (const entry of hidden) {
    assert.ok(!existsSync(dist + fileFor(entry.route)), `${entry.route} was built`);
    assert.deepEqual(
      files.filter((file) => linksTo(read(file), entry)),
      [],
      `links to unpublished ${entry.route}`,
    );
  }
});

test('only a preview build is marked and sends noindex', () => {
  const wrong = files.filter((file) => {
    const html = read(file);
    // Pages built from the layout; redirect stubs and the XML files are not.
    if (!html.includes('property="og:site_name"')) return false;
    return (
      html.includes('<meta name="robots" content="noindex"') !== preview || html.includes('preview-mark') !== preview
    );
  });
  assert.deepEqual(wrong, []);
});
