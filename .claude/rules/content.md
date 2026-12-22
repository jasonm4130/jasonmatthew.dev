# Content Rules

- All dates in frontmatter use ISO 8601 format (YYYY-MM-DD)
- Excerpts are 1-2 sentences, plain text (no markdown)
- Tags are lowercase, hyphenated (e.g., "engineering-management")
- Articles and projects are drafts unless they say `draft: false`
- A draft, or an entry with a future publishDate, is left out of production builds completely (no page, listing, feed, sitemap or link) and shown in preview builds (non-main branches on Workers Builds)
- Unfinished drafts live in the private vault (`~/Code/main-vault/drafts/blog/`), not in this public repo
- Blog posts go in packages/content/articles/
- Projects go in packages/content/projects/
- Static pages go in packages/content/pages/
- Frontmatter must match Zod schemas in apps/web/src/content.config.ts
