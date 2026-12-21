import type { CollectionEntry } from 'astro:content';
import { isVisible as isVisibleState, publishState } from './article-publish.mjs';

/** The collection filter for every page, listing and feed. The rule is in article-publish.mjs. */
export function isVisible({ data }: { data: { draft?: boolean; publishDate: Date } }) {
  return isVisibleState(publishState(data), { dev: import.meta.env.DEV });
}

export function sortItemsByDateDesc(itemA: { data: { publishDate: Date } }, itemB: { data: { publishDate: Date } }) {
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
