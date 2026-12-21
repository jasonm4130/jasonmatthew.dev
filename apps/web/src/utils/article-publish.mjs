// Single source of truth for build-time "is this article published yet" logic,
// shared by the sitemap filter (astro.config.mjs) and the draft-link remark plugin
// (plugins/remark-rewrite-draft-links.mjs). The runtime equivalent for Astro
// content collections (data-utils.ts) calls isPublished here with the Zod-parsed
// Date.
//
// Plain .mjs (not TS) so it can run in the Astro config, where the astro:content
// API is not available.
import { readdirSync, readFileSync } from 'node:fs';
import { join, extname, sep } from 'node:path';
import matter from 'gray-matter';

// Brisbane is UTC+10 year-round (no DST). A bare YYYY-MM-DD publishDate parses as
// UTC midnight but authors mean midnight AEST, so shift "now" forward by the offset.
export const BRISBANE_OFFSET_MS = 10 * 60 * 60 * 1000;

// Requires a closing fence, and no language tag (gray-matter evaluates `---js`).
const FRONTMATTER = /^\uFEFF?---\r?\n[\s\S]*?\r?\n---/;
const UNREADABLE = Object.freeze({ draft: true, publishDate: null });

/**
 * Normalise parsed frontmatter into publish state. Fails closed: a missing or
 * unparseable publishDate, or a non-boolean draft, reads as a draft.
 * @param {Record<string, unknown>} data
 * @returns {{ draft: boolean, publishDate: Date | null }}
 */
export function publishState({ draft = false, publishDate }) {
  if (typeof draft !== 'boolean') return UNREADABLE;
  if (!(publishDate instanceof Date) && typeof publishDate !== 'string') return UNREADABLE;
  const date = new Date(publishDate);
  if (Number.isNaN(date.getTime())) return UNREADABLE;
  return { draft, publishDate: date };
}

/**
 * @param {string} raw full file contents
 * @returns {{ draft: boolean, publishDate: Date | null }}
 */
export function parseFrontmatter(raw) {
  if (!FRONTMATTER.test(raw)) return UNREADABLE;
  try {
    // The options object disables gray-matter's cache, which would otherwise
    // return empty data (no throw) on a second parse of invalid YAML.
    return publishState(matter(raw, {}).data);
  } catch {
    return UNREADABLE;
  }
}

/**
 * A post is published once it is not a draft and either has no date or its date
 * has arrived (AEST-adjusted). No date is treated as published.
 * @param {{ draft: boolean, publishDate: Date | null }} state
 * @param {number} now epoch ms
 */
export function isPublished({ draft, publishDate }, now) {
  if (draft) return false;
  if (!publishDate) return true;
  return publishDate.getTime() <= now + BRISBANE_OFFSET_MS;
}

/**
 * A post is "scheduled" (generated but not yet public) when it is a non-draft with
 * a future date — the complement of isPublished for dated non-drafts.
 * @param {{ draft: boolean, publishDate: Date | null }} state
 * @param {number} now epoch ms
 */
export function isFutureDated(state, now) {
  return !state.draft && state.publishDate != null && !isPublished(state, now);
}

/**
 * Read every article and return Map<slug, { draft, publishDate }>, keyed by the
 * Astro content id (path relative to articlesDir, without extension).
 * @param {string} articlesDir absolute path to packages/content/articles
 * @returns {Map<string, { draft: boolean, publishDate: Date | null }>}
 */
export function loadArticleStates(articlesDir) {
  const states = new Map();
  let entries;
  try {
    entries = readdirSync(articlesDir, { recursive: true });
  } catch {
    return states; // no articles dir → nothing to know
  }
  for (const name of entries) {
    const ext = extname(name);
    if (ext !== '.md' && ext !== '.mdx') continue;
    const slug = name.slice(0, -ext.length).split(sep).join('/'); // Astro id uses '/'
    states.set(slug, parseFrontmatter(readFileSync(join(articlesDir, name), 'utf8')));
  }
  return states;
}

/**
 * The set of slugs that are generated but still scheduled — used by the sitemap
 * filter to drop pre-publish pages.
 * @param {string} articlesDir absolute path to packages/content/articles
 * @param {number} [now] epoch ms (defaults to build time)
 * @returns {Set<string>}
 */
export function futureDatedSlugs(articlesDir, now = Date.now()) {
  const slugs = new Set();
  for (const [slug, state] of loadArticleStates(articlesDir)) {
    if (isFutureDated(state, now)) slugs.add(slug);
  }
  return slugs;
}

/**
 * Extract a decoded article slug from a full page URL, or null if the URL is not
 * an individual article (the /writing/ index and non-article URLs return null).
 * Articles route at /writing/ since the Stage C rename (was /blog/).
 * @param {string} url
 * @returns {string | null}
 */
export function blogSlugFromUrl(url) {
  let path;
  try {
    path = new URL(url).pathname;
  } catch {
    path = String(url);
  }
  const m = path.match(/^\/writing\/(.+?)\/?$/);
  if (!m) return null;
  // Content ids are decoded (e.g. "café"); the URL path is percent-encoded.
  try {
    return decodeURIComponent(m[1]);
  } catch {
    return m[1];
  }
}
