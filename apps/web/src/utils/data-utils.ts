import type { CollectionEntry } from 'astro:content';
import { isPublished as isPublishedAt } from './article-publish.mjs';

// Used only by writing/[id].astro: it deliberately renders every non-draft post,
// including future-dated ones, so a scheduled post gets a live URL for OG-image
// generation + in-situ review before its publishDate. Everything user-facing
// (listings, RSS, tags, homepage) uses isPublished instead, and the sitemap
// filter in astro.config.mjs excludes the future-dated ones.
export function isNotDraft({ data }: { data: { draft?: boolean } }) {
  return !data.draft;
}

// The date rule (including the Brisbane offset) lives in article-publish.mjs.
// The dev server shows scheduled posts.
export function isPublished({ data }: { data: { draft?: boolean; publishDate: Date } }) {
  if (data.draft) return false;
  return import.meta.env.DEV || isPublishedAt({ draft: false, publishDate: data.publishDate }, Date.now());
}

export function sortItemsByDateDesc(itemA: { data: { publishDate: Date } }, itemB: { data: { publishDate: Date } }) {
  return new Date(itemB.data.publishDate).getTime() - new Date(itemA.data.publishDate).getTime();
}

export function sortItemsBySortOrder(
  itemA: { data: { sortOrder?: number; publishDate: Date } },
  itemB: { data: { sortOrder?: number; publishDate: Date } },
) {
  const orderA = itemA.data.sortOrder ?? Infinity;
  const orderB = itemB.data.sortOrder ?? Infinity;
  if (orderA !== orderB) return orderA - orderB;
  return new Date(itemB.data.publishDate).getTime() - new Date(itemA.data.publishDate).getTime();
}

export function getAllTags(posts: CollectionEntry<'blog'>[]) {
  const tags = new Map<string, number>();
  posts.forEach((post) => {
    post.data.tags.forEach((tag) => {
      tags.set(tag, (tags.get(tag) || 0) + 1);
    });
  });
  return tags;
}

export function getPostsByTag(posts: CollectionEntry<'blog'>[], tag: string) {
  return posts.filter((post) => post.data.tags.includes(tag));
}
