import { defineConfig, fontProviders } from 'astro/config';
import expressiveCode from 'astro-expressive-code';
import mdx from '@astrojs/mdx';
import { unified } from '@astrojs/markdown-remark';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import rehypeSlug from 'rehype-slug';
import rehypeAutolinkHeadings from 'rehype-autolink-headings';
import { fileURLToPath } from 'node:url';
import remarkRewriteDraftLinks from './src/plugins/remark-rewrite-draft-links.mjs';
import remarkReadingTime from './src/plugins/remark-reading-time.mjs';
import remarkContainerDirective from './src/plugins/remark-container-directive.mjs';
import remarkCallouts from './src/plugins/remark-callouts.mjs';
import remarkSidenotes from './src/plugins/remark-sidenotes.mjs';
import rehypeSvgDimensions from './src/plugins/rehype-svg-dimensions.mjs';
import { kryptonThemes } from './src/lib/krypton-theme.ts';
import { futureDatedSlugs, blogSlugFromUrl } from './src/utils/article-publish.mjs';
import { readContentGraph } from './src/utils/content-graph-fs.mjs';
import { validateContentGraph } from './src/utils/content-graph.ts';
import { THREAD_SLUGS } from './src/data/threads.ts';

// Scheduled posts (draft:false but future-dated) keep a live /writing/<slug>/ page
// for OG-image generation + in-situ review, but must stay out of the sitemap.
const articlesDir = fileURLToPath(new URL('../../packages/content/articles', import.meta.url));
const projectsDir = fileURLToPath(new URL('../../packages/content/projects', import.meta.url));
const scheduledSlugs = futureDatedSlugs(articlesDir);

// Fail-closed content-graph gate. Runs on every build path (astro check + astro
// build both load this config), so a broken thread slug, gapped series or dead
// related cross-link fails the build here rather than shipping an empty surface —
// the guard against Astro 5's silently-undefined reference() regression.
validateContentGraph(readContentGraph(articlesDir, projectsDir), THREAD_SLUGS);

export default defineConfig({
  site: 'https://jasonmatthew.dev',
  // Astro 7 defaults to JSX whitespace rules, which drop the space between inline
  // elements split across lines. Keep the HTML-aware rules the templates are written for.
  compressHTML: true,
  vite: {
    plugins: [tailwindcss()],
  },
  integrations: [
    // Expressive Code MUST precede mdx() — it registers the code-block renderer the
    // markdown pipeline then uses. Replaces plain Shiki site-wide with the warm
    // "Krypton" theme; frames/copy/line-highlight/diff styled to the notebook system
    // (single coral accent — no green/red diff). Themes switch via [data-theme=…] to
    // stay in lockstep with global.css's tri-state.
    expressiveCode({
      themes: kryptonThemes,
      // Return only the theme selector — Expressive Code scopes it under `:root`
      // itself. Prefixing `:root` here doubles it (`:root:root…`) and, worse,
      // corrupts the generated `@media (prefers-color-scheme: dark)` rule into an
      // invalid selector the browser drops, breaking code-block theming for
      // no-choice dark-OS visitors. Matches EC's default `[data-theme='…']`.
      themeCssSelector: (theme) => `[data-theme='${theme.name}']`,
      useDarkModeMediaQuery: true,
      useThemedScrollbars: false,
      useThemedSelectionColors: false,
      styleOverrides: {
        borderRadius: '0',
        borderColor: 'var(--border)',
        borderWidth: '1px',
        codeBackground: 'var(--code-bg)',
        codeFontFamily: 'var(--font-mono-code)',
        codeFontSize: '0.85rem',
        codeLineHeight: '1.75',
        uiFontFamily: 'var(--font-mono)',
        frames: {
          frameBoxShadowCssValue: 'none',
          editorTabBarBackground: 'var(--code-bg)',
          editorActiveTabBackground: 'var(--code-bg)',
          editorActiveTabForeground: 'var(--muted)',
          editorActiveTabBorderColor: 'transparent',
          editorActiveTabIndicatorTopColor: 'transparent',
          editorActiveTabIndicatorBottomColor: 'transparent',
          editorTabBarBorderBottomColor: 'var(--border)',
          terminalTitlebarBackground: 'var(--code-bg)',
          terminalTitlebarForeground: 'var(--muted)',
          terminalTitlebarBorderBottomColor: 'var(--border)',
          tooltipSuccessBackground: 'var(--coral)',
        },
        textMarkers: {
          markBackground: 'color-mix(in srgb, var(--coral) 9%, transparent)',
          markBorderColor: 'var(--coral)',
          insBackground: 'color-mix(in srgb, var(--coral) 9%, transparent)',
          insBorderColor: 'var(--coral)',
          insDiffIndicatorColor: 'var(--coral)',
          delBackground: 'color-mix(in srgb, var(--faint) 12%, transparent)',
          delBorderColor: 'var(--faint)',
          delDiffIndicatorColor: 'var(--faint)',
        },
      },
    }),
    mdx(),
    sitemap({
      filter: (page) => {
        const slug = blogSlugFromUrl(page);
        return !(slug && scheduledSlugs.has(slug));
      },
    }),
  ],
  image: {
    layout: 'constrained',
    responsiveStyles: false,
  },
  // Self-host all three brand faces at build (copied to _astro/fonts) via the
  // Fontsource provider — zero runtime third-party font requests, automatic
  // preload links + metric-matched fallbacks for zero CLS. All SIL OFL 1.1.
  // The `cssVariable`s are consumed by src/styles/global.css (--font-sans/-serif/-mono resolve to these).
  fonts: [
    {
      provider: fontProviders.fontsource(),
      name: 'Sora',
      cssVariable: '--font-sora',
      weights: [400, 600, 700],
      styles: ['normal'],
      subsets: ['latin'],
      fallbacks: ['system-ui', 'sans-serif'],
    },
    {
      provider: fontProviders.fontsource(),
      name: 'Libre Baskerville',
      cssVariable: '--font-libre',
      weights: [400, 700],
      styles: ['normal', 'italic'],
      subsets: ['latin'],
      fallbacks: ['Georgia', 'serif'],
    },
    // The mono faces are local subsets of Monaspace (Latin, arrows, box drawing;
    // calt/texture healing kept), renamed as the OFL requires. Regenerate with
    // `uv run scripts/subset-fonts.py` from the repo root.
    {
      provider: fontProviders.local(),
      name: 'Notebook Mono',
      cssVariable: '--font-mono-neon',
      options: {
        variants: [
          { weight: 400, style: 'normal', src: ['./src/assets/fonts/notebook-mono-400.woff2'] },
          { weight: 700, style: 'normal', src: ['./src/assets/fonts/notebook-mono-700.woff2'] },
        ],
      },
      fallbacks: ['ui-monospace', 'monospace'],
    },
    {
      // The code face — Krypton, the "mechanical" Monaspace member; used only by
      // article/project code frames + inline `code`. Both are regular weight only:
      // the code themes set no bold token.
      provider: fontProviders.local(),
      name: 'Notebook Code',
      cssVariable: '--font-mono-krypton',
      options: {
        variants: [{ weight: 400, style: 'normal', src: ['./src/assets/fonts/notebook-code-400.woff2'] }],
      },
      fallbacks: ['ui-monospace', 'monospace'],
    },
  ],
  markdown: {
    // The remark/rehype pipeline rather than Astro 7's default (Sätteri): the plugins
    // below are unified plugins. `.mdx` inherits it through mdx().
    processor: unified({
      // Order matters: remark-container-directive parses `:::` syntax that remark-callouts then
      // remaps; remark-sidenotes rewrites GFM footnotes into gutter margin notes;
      // reading-time counts words last.
      remarkPlugins: [
        remarkContainerDirective,
        remarkCallouts,
        remarkRewriteDraftLinks,
        remarkSidenotes,
        remarkReadingTime,
      ],
      rehypePlugins: [
        rehypeSvgDimensions,
        rehypeSlug,
        [
          rehypeAutolinkHeadings,
          {
            behavior: 'append',
            properties: { class: 'heading-anchor', ariaLabel: 'Link to this section' },
            content: {
              type: 'element',
              tagName: 'span',
              properties: { class: 'heading-anchor-icon', ariaHidden: 'true' },
              children: [{ type: 'text', value: '#' }],
            },
          },
        ],
      ],
    }),
    // Code highlighting is owned by Expressive Code (integration above), not Shiki —
    // no `shikiConfig` here.
  },
});
