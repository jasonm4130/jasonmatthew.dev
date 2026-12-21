// Checks the built site, so it runs after `astro build` (not part of `pnpm test`).
// Publishing a post needs no edit here: the snapshot only has to stay true for the
// pages it lists. After deliberately changing a snapshotted heading or removing a
// page, rewrite it with `UPDATE_SNAPSHOT=1 pnpm -F @jasonmatthew/web test:dist`.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isFutureDated, isPublished, loadArticleStates } from '../src/utils/article-publish.mjs';

const path = (relative) => fileURLToPath(new URL(relative, import.meta.url));
const dist = path('../dist/');
const snapshotFile = path('./snapshot.json');
const read = (file) => readFileSync(dist + file, 'utf8');
const fileFor = (route) => (route.endsWith('/') ? `${route.slice(1)}index.html` : route.slice(1));

const files = readdirSync(dist, { recursive: true }).filter((file) => /\.(html|xml)$/.test(file));
// The moment of the build, so a post whose date arrives afterwards still counts as scheduled.
const builtAt = statSync(`${dist}rss.xml`).mtimeMs;

const collections = Object.fromEntries(
  [
    ['writing', '../../../packages/content/articles'],
    ['projects', '../../../packages/content/projects'],
  ].map(([section, dir]) => [section, loadArticleStates(path(dir))]),
);
const entries = Object.entries(collections).flatMap(([section, states]) =>
  [...states].map(([slug, state]) => ({ section, slug, state, route: `/${section}/${slug}/` })),
);
const published = entries.filter(({ state }) => isPublished(state, builtAt));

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

test('drafts have no page and nothing links to them', () => {
  for (const entry of entries.filter(({ state }) => state.draft)) {
    assert.ok(!existsSync(dist + fileFor(entry.route)), `${entry.route} was built`);
    assert.deepEqual(
      files.filter((file) => linksTo(read(file), entry)),
      [],
      `links to draft ${entry.route}`,
    );
  }
});

// A scheduled article has a page, and other articles may link to it; listings and feeds may not.
test('scheduled articles are absent from listings, RSS and the sitemap', () => {
  const entryPages = new Set(entries.map(({ route }) => fileFor(route)));
  const listings = files.filter((file) => !entryPages.has(file));
  for (const entry of entries.filter(({ section, state }) => section === 'writing' && isFutureDated(state, builtAt))) {
    assert.deepEqual(
      listings.filter((file) => linksTo(read(file), entry)),
      [],
      `${entry.route} is listed`,
    );
  }
});
