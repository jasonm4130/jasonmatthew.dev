import { test, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { run, toPlainMarkdown } from './syndicate-devto.mjs';

// Nothing here may reach dev.to: fetch is replaced for every test.
const NOW = Date.parse('2026-07-18T00:00:00Z');
let dir;
let posted;
let fetchMock;

const article = (slug, frontmatter, body = 'Body') =>
  writeFileSync(join(dir, `${slug}.mdx`), `---\ntitle: ${slug}\n${frontmatter}\n---\n\n${body}\n`);

const publish = (env = {}) =>
  run({ env: { DEVTO_API_KEY: 'fake', ...env }, argv: ['--publish'], articlesDir: dir, now: NOW });

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'syndicate-'));
  posted = [];
  fetchMock = mock.method(globalThis, 'fetch', async (url, init = {}) => {
    if (init.method !== 'POST') return Response.json([]);
    posted.push(JSON.parse(init.body).article);
    return Response.json({ url: 'https://dev.to/fake' });
  });
  mock.method(console, 'log', () => {});
  mock.method(console, 'warn', () => {});
});

afterEach(() => {
  mock.restoreAll();
  rmSync(dir, { recursive: true, force: true });
});

test('a non-numeric, negative or empty delay errors before any request', async () => {
  article('future', 'publishDate: 2027-01-01');
  for (const value of ['5d', '-1', '', ' ', 'Infinity', 'NaN']) {
    await assert.rejects(publish({ SYNDICATE_DELAY_DAYS: value }), /SYNDICATE_DELAY_DAYS/);
  }
  assert.equal(fetchMock.mock.callCount(), 0);
});

test('with no delay, only published posts are mirrored', async () => {
  article('live', 'publishDate: 2026-07-01\ndraft: false');
  article('no-draft-line', 'publishDate: 2026-07-01');
  article('future', 'publishDate: 2026-08-01\ndraft: false');
  article('draft', 'publishDate: 2026-07-01\ndraft: true');
  article('quoted-draft', "publishDate: 2026-07-01\ndraft: 'true'");
  article('bad-date', 'publishDate: soon\ndraft: false');
  article('no-date', 'draft: false');
  article('bad-yaml', 'publishDate: 2026-07-01\ndraft: false\ntags: [unclosed');

  await publish({ SYNDICATE_DELAY_DAYS: '0' });

  assert.deepEqual(
    posted.map((a) => a.title),
    ['live'],
  );
});

test('the delay holds back a freshly published post', async () => {
  article('fresh', 'publishDate: 2026-07-16\ndraft: false');
  await publish();
  assert.equal(posted.length, 0);
});

test('only the leading imports are stripped', () => {
  const body = [
    "import A from './a';",
    'import {',
    '  b,',
    "} from 'b'",
    '',
    'Text',
    '',
    '```js',
    "import fs from 'node:fs';",
    '```',
  ].join('\n');
  assert.equal(toPlainMarkdown(body, 'x'), "Text\n\n```js\nimport fs from 'node:fs';\n```");
});

test('root-relative links and images get the site origin', () => {
  const site = 'https://jasonmatthew.dev';
  const body = [
    'A [link](/writing/x) and ![image](/images/y.svg "t").',
    '[ref]: /projects/z',
    '<a href="/now">now</a> <img alt="i" src="/i.png">',
  ].join('\n');
  assert.equal(
    toPlainMarkdown(body, 'x'),
    [
      `A [link](${site}/writing/x) and ![image](${site}/images/y.svg "t").`,
      `[ref]: ${site}/projects/z`,
      `<a href="${site}/now">now</a> <img alt="i" src="${site}/i.png">`,
    ].join('\n'),
  );
});

test('code, anchors and external URLs are left alone', () => {
  const body = [
    'Write `[a](/b)` or ``<a href="/c">``.',
    '',
    '````md',
    '```',
    '[a](/b)',
    '```',
    '````',
    '',
    '~~~',
    '[ref]: /b',
    '~~~',
    '',
    '[h](#top) [e](https://example.com/x) [p](//cdn.example.com/x)',
  ].join('\n');
  assert.equal(toPlainMarkdown(body, 'x'), body);
});

test('run as a CLI, a bad delay exits non-zero', () => {
  const script = fileURLToPath(new URL('./syndicate-devto.mjs', import.meta.url));
  // No API key, so even a broken delay check could not reach dev.to.
  const result = spawnSync(process.execPath, [script, '--publish'], {
    env: { SYNDICATE_DELAY_DAYS: '5d' },
    encoding: 'utf8',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /SYNDICATE_DELAY_DAYS/);
});
