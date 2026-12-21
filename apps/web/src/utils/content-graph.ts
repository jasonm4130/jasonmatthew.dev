// Shared resolver + referential-integrity validator for the notebook content
// graph (threads, series, related cross-links). Pure functions over a normalized
// GraphEntry[] — NO runtime `astro:content` import — so this module is safe to
// import from astro.config.mjs (the build-time gate) as well as from pages and
// unit tests. The collection-backed adapter that calls getCollection() lives with
// the page code that renders the graph.
//
// Fail-closed by design: Astro 5's reference() no longer validates existence at
// build time (it silently yields undefined), so cross-entry integrity is enforced
// here and throws — a broken thread slug, a gapped series, or a related link to a
// missing or draft entry fails the build rather than shipping a dead surface.

export interface RelatedLink {
  label: string;
  href: string;
}

export interface GraphEntry {
  /** Astro content id / slug. */
  id: string;
  collection: 'blog' | 'projects';
  title: string;
  threads: string[];
  /** Articles only. */
  kind?: string;
  series?: string;
  seriesOrder?: number;
  related?: RelatedLink[];
  draft: boolean;
  /** Whether this build shows the entry (see isVisible in article-publish.mjs). */
  published: boolean;
}

/** Maps an internal article or project href to its target collection + id, or null
 * for external / unrecognised hrefs (left unvalidated). Articles route at `/writing/`
 * (the `blog` collection, renamed from `/blog/` in Stage C); projects route at
 * `/projects/`. The gate validates against the ACTIVE route set on purpose: a
 * `/writing/<missing>` link fails closed, and a legacy `/blog/<id>` href is NOT
 * quietly accepted here (it no longer routes on-site — the edge 301 forwards real
 * visitors, but a stale in-content link should surface as a build error). */
export function parseInternalHref(href: string): { collection: 'blog' | 'projects'; id: string } | null {
  // Strip a query/fragment first: `/writing/foo#section` and `/projects/foo?ref=x`
  // still target the entry `foo`, so they must be validated, not waved through as
  // "external" — the entry either exists or the whole link is dead.
  const path = href.split(/[?#]/)[0];
  const m = path.match(/^\/(writing|projects)\/([^/]+)\/?$/);
  if (!m) return null;
  const id = decodeURIComponent(m[2]);
  return { collection: m[1] === 'projects' ? 'projects' : 'blog', id };
}

class ContentGraphError extends Error {
  constructor(message: string) {
    super(`Content graph integrity check failed: ${message}`);
    this.name = 'ContentGraphError';
  }
}

/**
 * Throws on any referential-integrity violation across the whole content graph:
 *   1. a `threads` slug absent from the controlled vocabulary
 *   2. a `series`/`seriesOrder` pairing that is incomplete, duplicated or gapped
 *   3. a `related` link to an internal entry that is missing, or a draft while the
 *      linking entry is not. A link to a scheduled entry is allowed: pages omit it
 *      until the target is published.
 * Returns void on success. Callers (build gate, pages) treat a throw as a hard
 * build failure.
 */
export function validateContentGraph(entries: GraphEntry[], threadSlugs: ReadonlySet<string>): void {
  const byKey = new Map(entries.map((e) => [`${e.collection}:${e.id}`, e]));

  // 1. thread slugs
  for (const entry of entries) {
    for (const slug of entry.threads) {
      if (!threadSlugs.has(slug)) {
        throw new ContentGraphError(
          `${entry.collection}/${entry.id} references unknown thread "${slug}" — add it to src/data/threads.ts or fix the slug.`,
        );
      }
    }
  }

  // 2. series contiguity
  const series = new Map<string, GraphEntry[]>();
  for (const entry of entries) {
    const hasName = entry.series != null;
    const hasOrder = entry.seriesOrder != null;
    if (hasName !== hasOrder) {
      throw new ContentGraphError(
        `${entry.collection}/${entry.id} must set both series and seriesOrder together (got series=${String(
          entry.series,
        )}, seriesOrder=${String(entry.seriesOrder)}).`,
      );
    }
    if (hasName) {
      const list = series.get(entry.series!) ?? [];
      list.push(entry);
      series.set(entry.series!, list);
    }
  }
  for (const [name, members] of series) {
    const orders = members.map((m) => m.seriesOrder!).sort((a, b) => a - b);
    orders.forEach((order, i) => {
      if (order !== i + 1) {
        throw new ContentGraphError(
          `series "${name}" has a duplicate or gapped seriesOrder: expected a contiguous 1..${
            members.length
          }, got [${orders.join(', ')}].`,
        );
      }
    });
  }

  // 3. related cross-links
  for (const entry of entries) {
    for (const link of entry.related ?? []) {
      const target = parseInternalHref(link.href);
      if (!target) continue; // external / non-entry link — not our contract
      const found = byKey.get(`${target.collection}:${target.id}`);
      if (!found) {
        throw new ContentGraphError(
          `${entry.collection}/${entry.id} has a related link to "${link.href}" but no such entry exists.`,
        );
      }
      if (found.draft && !entry.draft) {
        throw new ContentGraphError(
          `${entry.collection}/${entry.id} has a related link to "${link.href}" which is a draft — drop the link or set draft: false on the target.`,
        );
      }
    }
  }
}

/** Published entries belonging to a thread, newest first. Members carry their own
 * threads so a caller can mark cross-listed pieces. */
export function threadEntries(slug: string, entries: GraphEntry[]): GraphEntry[] {
  return entries.filter((e) => e.published && e.threads.includes(slug));
}

/** The published, order-sorted chapters of a series. Generic so callers passing a
 * richer entry type (e.g. the adapter's ResolvedEntry) get it back unwidened. */
export function seriesEntries<T extends GraphEntry>(name: string, entries: T[]): T[] {
  return entries
    .filter((e) => e.published && e.series === name)
    .sort((a, b) => (a.seriesOrder ?? 0) - (b.seriesOrder ?? 0));
}

/** The previous/next published chapters around `entry` within series `name`, for the
 * article template's prev/next arrows. Empty when `entry` is not a published member. */
export function seriesAdjacent<T extends GraphEntry>(
  name: string,
  entry: GraphEntry,
  entries: T[],
): { prev?: T; next?: T } {
  const chapters = seriesEntries(name, entries);
  const idx = chapters.findIndex((e) => e.collection === entry.collection && e.id === entry.id);
  if (idx === -1) return {};
  return { prev: chapters[idx - 1], next: chapters[idx + 1] };
}
