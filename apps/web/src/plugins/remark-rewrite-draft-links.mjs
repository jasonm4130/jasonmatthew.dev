import { fileURLToPath } from 'node:url';
import { loadArticleStates, isPublished } from '../utils/article-publish.mjs';

const ARTICLES_DIR = fileURLToPath(new URL('../../../../packages/content/articles/', import.meta.url));

// Root-relative or absolute on-site article URL.
const ARTICLE_URL = /^(?:(?:https?:)?\/\/(?:www\.)?jasonmatthew\.dev)?\/writing\/([^/?#]+)/i;

/** The string href of a JSX `<a>`, including `href={'...'}`. */
function jsxHref(node) {
  const value = node.attributes.find((a) => a.name === 'href')?.value;
  if (typeof value === 'string') return value;
  return value?.value?.trim().match(/^(['"`])(.*)\1$/)?.[2];
}

function linkUrl(node, definitions) {
  if (node.type === 'link') return node.url;
  if (node.type === 'linkReference') return definitions.get(node.identifier);
  const isJsx = node.type === 'mdxJsxTextElement' || node.type === 'mdxJsxFlowElement';
  return isJsx && node.name === 'a' ? jsxHref(node) : undefined;
}

function collectDefinitions(node, definitions = new Map()) {
  // As in CommonMark, the first definition of an identifier wins.
  if (node.type === 'definition' && !definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
  for (const child of node.children ?? []) collectDefinitions(child, definitions);
  return definitions;
}

function stripLinksToDrafts(node, context) {
  if (!Array.isArray(node.children)) return;
  const { articles, definitions, now, downgraded } = context;
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    const slug = linkUrl(child, definitions)?.match(ARTICLE_URL)?.[1];
    if (slug) {
      // Unknown slug (link to a missing post) is treated as unpublished, as before.
      const state = articles.get(slug);
      if (!state || !isPublished(state, now)) {
        node.children.splice(i, 1, ...child.children);
        downgraded.push(slug);
        i--;
        continue;
      }
    }
    stripLinksToDrafts(child, context);
  }
}

export default function remarkRewriteDraftLinks({ articlesDir = ARTICLES_DIR } = {}) {
  return (tree, file) => {
    const downgraded = [];
    stripLinksToDrafts(tree, {
      articles: loadArticleStates(articlesDir),
      definitions: collectDefinitions(tree),
      now: Date.now(),
      downgraded,
    });
    if (downgraded.length > 0) {
      const sourcePath = file?.history?.[file.history.length - 1] || file?.path || 'unknown';
      const fileName = sourcePath.split('/').pop() || sourcePath;
      console.warn(
        `[draft-links] ${fileName}: stripped ${downgraded.length} link(s) to unpublished post(s): ${downgraded.join(', ')}`,
      );
    }
  };
}
