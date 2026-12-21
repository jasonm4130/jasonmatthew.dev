import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseFrontmatter } from '../src/utils/article-publish.mjs';

const path = (relative: string) => fileURLToPath(new URL(`../../../${relative}`, import.meta.url));

// OG images are committed, not built, so a missed `pnpm generate:og` ships a broken card.
describe.each([
  ['articles', 'blog'],
  ['projects', 'projects'],
])('OG images for %s', (collection, ogDir) => {
  const dir = path(`packages/content/${collection}/`);

  // Scheduled entries count: the nightly build publishes them without a commit.
  it('exist for every non-draft entry', () => {
    const missing = readdirSync(dir)
      .filter((file) => /\.mdx?$/.test(file))
      .filter((file) => !parseFrontmatter(readFileSync(dir + file, 'utf8')).draft)
      .map((file) => `apps/web/public/og/${ogDir}/${file.replace(/\.mdx?$/, '')}.png`)
      .filter((image) => !existsSync(path(image)));
    expect(missing).toEqual([]);
  });
});
