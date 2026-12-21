// The one publish rule, used by pages and listings (data-utils.ts), the content
// graph gate, the draft-link remark plugin, the OG image script, dev.to syndication
// and the dist test.
//
// Plain .mjs (not TS) so it can run in the Astro config and in Node scripts, where
// the astro:content API is not available.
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
 * unparseable publishDate, or a non-boolean draft, also reads as a draft. Only an
 * explicit `draft: false` publishes.
 * @param {Record<string, unknown>} data
 * @returns {{ draft: boolean, publishDate: Date | null }}
 */
export function publishState({ draft = true, publishDate }) {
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
 * Public on the production site: not a draft, and its date has arrived. A bare
 * date arrives at midnight in Brisbane.
 * @param {{ draft: boolean, publishDate: Date | null }} state
 * @param {number} now epoch ms
 */
export function isPublished({ draft, publishDate }, now) {
  if (draft) return false;
  if (!publishDate) return true;
  return publishDate.getTime() <= now + BRISBANE_OFFSET_MS;
}

/**
 * True only for a Workers Builds build of a branch other than main. Anything not
 * positively identified as one (GitHub Actions, local builds, the dev server) is
 * production.
 * @param {Record<string, string | undefined>} [env]
 */
export function isPreviewBuild(env = process.env) {
  return env.WORKERS_CI === '1' && Boolean(env.WORKERS_CI_BRANCH) && env.WORKERS_CI_BRANCH !== 'main';
}

/**
 * Whether this build gives an entry a page, listings and links. A preview build
 * shows everything; the dev server also shows scheduled entries, but not drafts.
 * @param {{ draft: boolean, publishDate: Date | null }} state
 * @param {{ now?: number, preview?: boolean, dev?: boolean }} [options]
 */
export function isVisible(state, { now = Date.now(), preview = isPreviewBuild(), dev = false } = {}) {
  if (preview) return true;
  return dev ? !state.draft : isPublished(state, now);
}

/**
 * Read every entry in a collection and return Map<slug, { draft, publishDate }>,
 * keyed by the Astro content id (path relative to dir, without extension).
 * @param {string} dir absolute path to a content collection
 * @returns {Map<string, { draft: boolean, publishDate: Date | null }>}
 */
export function loadEntryStates(dir) {
  const states = new Map();
  let entries;
  try {
    entries = readdirSync(dir, { recursive: true });
  } catch {
    return states; // no directory → nothing to know
  }
  for (const name of entries) {
    const ext = extname(name);
    if (ext !== '.md' && ext !== '.mdx') continue;
    const slug = name.slice(0, -ext.length).split(sep).join('/'); // Astro id uses '/'
    states.set(slug, parseFrontmatter(readFileSync(join(dir, name), 'utf8')));
  }
  return states;
}
