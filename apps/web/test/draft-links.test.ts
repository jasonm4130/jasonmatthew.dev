import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { compile } from '@mdx-js/mdx';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import remarkRewriteDraftLinks from '../src/plugins/remark-rewrite-draft-links.mjs';

let articlesDir: string;

beforeAll(() => {
  articlesDir = mkdtempSync(join(tmpdir(), 'draft-links-'));
  writeFileSync(join(articlesDir, 'live.mdx'), '---\npublishDate: 2020-01-01\n---\n');
  writeFileSync(join(articlesDir, 'hidden.mdx'), '---\npublishDate: 2020-01-01\ndraft: true\n---\n');
  writeFileSync(join(articlesDir, 'broken.mdx'), '---\npublishDate: soon\n---\n');
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterAll(() => {
  vi.restoreAllMocks();
  rmSync(articlesDir, { recursive: true, force: true });
});

const build = async (source: string) =>
  String(await compile(source, { jsx: true, remarkPlugins: [[remarkRewriteDraftLinks, { articlesDir }]] }));

const forms: [string, (url: string) => string][] = [
  ['inline', (url) => `See [the post](${url}).`],
  ['full reference', (url) => `See [the post][ref].\n\n[ref]: ${url}`],
  ['shortcut reference', (url) => `See [the post].\n\n[the post]: ${url}`],
  ['inline JSX anchor', (url) => `See <a href="${url}">the post</a>.`],
  ['block JSX anchor', (url) => `<a href="${url}">\n  the post\n</a>`],
  ['JSX expression href', (url) => `See <a href={'${url}'}>the post</a>.`],
  ['nested in a component', (url) => `<div>\n\n[the post](${url})\n\n</div>`],
];

describe.each(forms)('draft links: %s', (_name, write) => {
  it.each([
    '/writing/hidden/',
    '/writing/missing',
    '/writing/broken#part',
    'https://jasonmatthew.dev/writing/hidden/',
    'https://www.jasonmatthew.dev/writing/hidden?x=1',
  ])('unwraps %s and keeps the text', async (url) => {
    const output = await build(write(url));
    expect(output).not.toContain(url);
    expect(output).toContain('the post');
  });

  it.each(['/writing/live/', 'https://jasonmatthew.dev/writing/live/', 'https://example.com/writing/hidden/'])(
    'keeps %s',
    async (url) => {
      expect(await build(write(url))).toContain(url);
    },
  );
});
