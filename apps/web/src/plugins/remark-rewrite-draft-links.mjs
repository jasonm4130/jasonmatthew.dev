import { fileURLToPath } from 'node:url';
import { loadEntryStates, isVisible } from '../utils/article-publish.mjs';

const ARTICLES_DIR = fileURLToPath(new URL('../../../../packages/content/articles/', import.meta.url));
const PROJECTS_DIR = fileURLToPath(new URL('../../../../packages/content/projects/', import.meta.url));

// Root-relative or absolute on-site article or project URL.
const ENTRY_URL = /^(?:(?:https?:)?\/\/(?:www\.)?jasonmatthew\.dev)?\/(writing|projects)\/([^/?#]+)/i;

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
  const { entries, definitions, now, preview, downgraded } = context;
  for (let i = 0; i < node.children.length; i++) {
    const child = node.children[i];
    const match = linkUrl(child, definitions)?.match(ENTRY_URL);
    if (match) {
      const [, section, slug] = match;
      // A link to a missing entry is stripped in every build.
      const state = entries[section.toLowerCase()].get(slug);
      if (!state || !isVisible(state, { now, preview })) {
        node.children.splice(i, 1, ...child.children);
        downgraded.push(`${section}/${slug}`);
        i--;
        continue;
      }
    }
    stripLinksToDrafts(child, context);
  }
}

export default function remarkRewriteDraftLinks({
  articlesDir = ARTICLES_DIR,
  projectsDir = PROJECTS_DIR,
  preview,
} = {}) {
  return (tree, file) => {
    const downgraded = [];
    stripLinksToDrafts(tree, {
      entries: { writing: loadEntryStates(articlesDir), projects: loadEntryStates(projectsDir) },
      preview,
      definitions: collectDefinitions(tree),
      now: Date.now(),
      downgraded,
    });
    if (downgraded.length > 0) {
      const sourcePath = file?.history?.[file.history.length - 1] || file?.path || 'unknown';
      const fileName = sourcePath.split('/').pop() || sourcePath;
      console.warn(
        `[draft-links] ${fileName}: stripped ${downgraded.length} link(s) to unpublished entries: ${downgraded.join(', ')}`,
      );
    }
  };
}
