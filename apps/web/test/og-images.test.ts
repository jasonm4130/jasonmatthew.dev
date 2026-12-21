import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';
import { describe, expect, it } from 'vitest';

const path = (relative: string) => fileURLToPath(new URL(`../../../${relative}`, import.meta.url));

// OG images are committed, not built, so a missed `pnpm generate:og` ships a broken card.
describe.each([
  ['articles', 'blog'],
  ['projects', 'projects'],
])('OG images for %s', (collection, ogDir) => {
  const dir = path(`packages/content/${collection}/`);

  it('exist for every non-draft entry', () => {
    const missing = readdirSync(dir)
      .filter((file) => /\.mdx?$/.test(file))
      .filter((file) => !matter(readFileSync(dir + file, 'utf8')).data.draft)
      .map((file) => `apps/web/public/og/${ogDir}/${file.replace(/\.mdx?$/, '')}.png`)
      .filter((image) => !existsSync(path(image)));
    expect(missing).toEqual([]);
  });
});
