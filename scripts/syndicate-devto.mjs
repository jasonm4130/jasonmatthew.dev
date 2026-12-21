#!/usr/bin/env node
/**
 * Mirror published articles to dev.to with a canonical_url pointing home.
 *
 * dev.to is a SYNDICATION MIRROR, not a home. See
 * docs/distribution-and-syndication.md for why it is
 * the only platform left worth mirroring to, and why the delay below is not optional.
 *
 * Two rules this script exists to enforce:
 *
 *   1. NEVER mirror before the original is indexed. Google treats rel=canonical as
 *      "a hint, not a rule", and a high-authority dev.to copy demonstrably outranks
 *      a low-authority personal domain. Publishing the mirror same-day is how you
 *      lose your own post. Hence SYNDICATE_DELAY_DAYS.
 *   2. NEVER post twice. Idempotency comes from asking dev.to what it already has
 *      (matching on canonical_url), not from a state file in the repo — a stale or
 *      mis-committed state file is the documented way these pipelines spam the API.
 *
 * Usage:
 *   node scripts/syndicate-devto.mjs              # dry run — prints what it WOULD do
 *   node scripts/syndicate-devto.mjs --publish    # actually mirrors
 *   SYNDICATE_DELAY_DAYS=<number >= 0>           # default 5; anything else is an error
 *   DEVTO_API_KEY=... required for both (the dry run still reads your dev.to articles)
 */

import { realpathSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import matter from 'gray-matter';
import { isPublished, parseFrontmatter } from '../apps/web/src/utils/article-publish.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ARTICLES_DIR = path.join(__dirname, '..', 'packages', 'content', 'articles');
const SITE = 'https://jasonmatthew.dev';
const API = 'https://dev.to/api';

// Give Google time to crawl and settle the canonical on the original first.
const DEFAULT_DELAY_DAYS = 5;
// dev.to caps tags at 4, alphanumeric only.
const MAX_TAGS = 4;
// dev.to rate-limits writes (~10 requests / 30s, undocumented — you find it via 429s).
// The first run is a backfill of the whole archive, so cap the batch and space it out.
const DEFAULT_MAX_PER_RUN = 5;
const THROTTLE_MS = 5_000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** A typo such as `5d` must stop the run, not silently disable the delay gate. */
function parseDelayDays(raw = String(DEFAULT_DELAY_DAYS)) {
  const days = Number(raw);
  if (raw.trim() === '' || !Number.isFinite(days) || days < 0) {
    throw new Error(`SYNDICATE_DELAY_DAYS must be a number >= 0, got ${JSON.stringify(raw)}`);
  }
  return days;
}

const canonicalFor = (slug) => `${SITE}/writing/${slug}`;
// Posts syndicated before the /blog→/writing rename stored a /blog canonical_url.
// Match it too so the archive isn't re-published as duplicates on dev.to.
const legacyCanonicalFor = (slug) => `${SITE}/blog/${slug}`;
const devtoTag = (t) => t.replace(/[^a-z0-9]/gi, '').toLowerCase();

// The import block at the top of an MDX file. Later `import` lines are content
// (usually inside code fences) and must survive.
const LEADING_IMPORTS = /^(?:\s*import\s+(?:[\w$*{}\s,]+?\s+from\s+)?(['"])[^'"\n]+\1[ \t]*;?[ \t]*(?=\r?\n|$))+/;

// Group 1 matches code (fenced or inline) so it is left alone; group 4 is the text
// leading up to a root-relative URL in a link, image, reference definition or tag.
const CODE_OR_ROOT_URL =
  /(^[ \t]*(`{3,}|~{3,})[^\n]*\n[\s\S]*?(?:^[ \t]*\2[`~]*[ \t]*$|(?![\s\S]))|(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\3(?!`))|(\]\([ \t]*<?|^ {0,3}\[(?!\^)[^\]\n]+\]:[ \t]*<?|<[a-z][^<>]*?\s(?:href|src)=["'])(?=\/(?!\/))/gm;

/** dev.to resolves `/path` against its own origin, so point those back home. */
const absoluteUrls = (body) =>
  body.replace(CODE_OR_ROOT_URL, (match, code, _fence, _ticks, prefix) => (code ? match : `${prefix}${SITE}`));

/** MDX that dev.to cannot render: imports and JSX component tags. */
export function toPlainMarkdown(body, slug) {
  const withoutImports = body.replace(LEADING_IMPORTS, '').trimStart();
  const jsx = withoutImports.match(/^<[A-Z][\w.]*/gm);
  if (jsx) {
    console.warn(
      `  ! ${slug}: contains JSX components (${[...new Set(jsx)].join(', ')}) that dev.to will not render.\n` +
        `    Mirror it by hand, or strip the components first. Skipping.`,
    );
    return null;
  }
  return absoluteUrls(withoutImports);
}

async function devtoRequest(apiKey, pathname, init = {}) {
  const res = await fetch(`${API}${pathname}`, {
    ...init,
    headers: { 'api-key': apiKey, 'Content-Type': 'application/json', ...init.headers },
  });
  if (!res.ok) {
    throw new Error(`dev.to ${init.method ?? 'GET'} ${pathname} → ${res.status}: ${(await res.text()).slice(0, 300)}`);
  }
  return res.json();
}

/** Ask dev.to what it already has. Idempotency without a state file. */
async function alreadySyndicated(apiKey) {
  const mine = [];
  for (let page = 1; ; page++) {
    const batch = await devtoRequest(apiKey, `/articles/me/all?per_page=100&page=${page}`);
    mine.push(...batch);
    if (batch.length < 100) break;
  }
  return new Set(mine.map((a) => a.canonical_url).filter(Boolean));
}

export async function run({
  env = process.env,
  argv = process.argv.slice(2),
  articlesDir = ARTICLES_DIR,
  now = Date.now(),
} = {}) {
  const delayDays = parseDelayDays(env.SYNDICATE_DELAY_DAYS);
  const maxPerRun = Number(env.SYNDICATE_MAX_PER_RUN ?? DEFAULT_MAX_PER_RUN);
  const publish = argv.includes('--publish');
  const apiKey = env.DEVTO_API_KEY;
  if (!apiKey) throw new Error('DEVTO_API_KEY is not set. Create one at https://dev.to/settings/extensions');

  const cutoff = now - delayDays * 86_400_000;
  const files = (await readdir(articlesDir)).filter((f) => f.endsWith('.mdx'));
  const existing = await alreadySyndicated(apiKey);

  const eligible = [];
  for (const file of files) {
    const slug = path.basename(file, '.mdx');
    const raw = await readFile(path.join(articlesDir, file), 'utf8');

    const state = parseFrontmatter(raw);
    if (state.publishDate === null) {
      console.warn(`  ! ${slug}: unreadable frontmatter or publishDate — skipping`);
      continue;
    }
    // Never mirror a post the site itself does not list, whatever the delay is.
    if (!isPublished(state, now)) continue;
    if (state.publishDate.getTime() > cutoff) continue; // too fresh: let the original get indexed first
    if (existing.has(canonicalFor(slug)) || existing.has(legacyCanonicalFor(slug))) continue; // already mirrored (incl. pre-rename /blog canonical)

    const { data, content } = matter(raw, {});
    const body = toPlainMarkdown(content, slug);
    if (body === null) continue;

    eligible.push({ slug, data, body });
  }

  if (eligible.length === 0) {
    console.log(
      `Nothing to syndicate. (${files.length} articles; delay ${delayDays}d; ${existing.size} already mirrored.)`,
    );
    return;
  }

  const batch = eligible.slice(0, maxPerRun);
  if (eligible.length > batch.length) {
    console.log(
      `${eligible.length} eligible; mirroring ${batch.length} this run (SYNDICATE_MAX_PER_RUN=${maxPerRun}).\n` +
        `Re-run to continue — dev.to rate-limits writes, and the archive backfill is not worth a 429 storm.\n`,
    );
  }

  for (const [i, { slug, data, body }] of batch.entries()) {
    const article = {
      title: data.title,
      body_markdown: body,
      published: true,
      canonical_url: canonicalFor(slug),
      description: data.excerpt ?? '',
      tags: (data.tags ?? []).map(devtoTag).filter(Boolean).slice(0, MAX_TAGS),
    };

    if (!publish) {
      console.log(
        `[dry run] would mirror "${article.title}"\n           canonical → ${article.canonical_url}\n           tags: ${article.tags.join(', ')}`,
      );
      continue;
    }

    if (i > 0) await sleep(THROTTLE_MS); // stay under dev.to's write rate limit
    const created = await devtoRequest(apiKey, '/articles', { method: 'POST', body: JSON.stringify({ article }) });
    console.log(`mirrored "${article.title}" → ${created.url}`);
  }

  if (!publish) console.log(`\n${eligible.length} eligible. Re-run with --publish to mirror (${maxPerRun} per run).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  try {
    await run();
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }
}
