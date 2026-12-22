# jasonmatthew.dev — Project Guidelines

## Build, test & deploy

- **There is no root `test` script** — `pnpm test` fails. Run
  `pnpm -F @jasonmatthew/web test` (Vitest in `apps/web/test/` + the `article-publish`
  node:test) or `turbo test`. `build` depends on `test` in `turbo.json`, so a broken
  test also fails the build and the `pr-checks` workflow.
- After a build, `pnpm -F @jasonmatthew/web test:dist` checks `dist/` (routes, heading IDs
  against `apps/web/dist-test/snapshot.json`, draft and scheduled leaks). `pr-checks` runs it.
  Give it the same `WORKERS_CI*` environment as the build: that decides which it expects.
- Deploy is **Cloudflare Workers static assets** (`apps/web/wrangler.jsonc`,
  `wrangler deploy`), not Cloudflare Pages. Don't reach for `wrangler pages …` or
  Pages-only config.
- `.husky/pre-commit` runs `pnpm generate:og` and then `git add`s the regenerated OG
  images and favicons whenever anything under `packages/content/` is staged. It will
  add files you did not stage — expect it on every content commit, and check
  `git status` before and after.
- Editing a text colour token in `apps/web/src/styles/global.css` can fail the build:
  `scripts/check-contrast.mjs` enforces WCAG AA 4.5:1 for coral/muted/faint against
  paper **and** surface, in both themes. Fix the token, never bypass the gate.
- Referential integrity is build-time and fail-closed (`apps/web/astro.config.mjs` →
  `apps/web/src/utils/content-graph.ts`): an unknown thread slug, a gapped/duplicate
  `seriesOrder`, a `related` link to a missing entry, or one from a non-draft to a draft
  fails the build. A `related` or body link to a scheduled entry is left out until its date.

## Publishing

- One rule, in `apps/web/src/utils/article-publish.mjs`: an article or project is public
  only with an explicit `draft: false` and a `publishDate` that has arrived (midnight in
  Brisbane). Otherwise it has no page, listing, feed, tag, sitemap entry or link. Pages
  and feeds filter with `isVisible`; use it on every new surface.
- The nightly rebuild (`scheduled-rebuild.yml`) publishes a scheduled entry on its date.
  Its OG image is committed and reachable before then.
- A preview build (a Workers Builds build of any branch but `main`) shows drafts and
  scheduled entries, sends `noindex` and is marked "Preview". Everything else, including
  GitHub Actions and local builds, is production. The dev server shows scheduled entries,
  not drafts.
- Unfinished drafts are kept in `drafts/blog/` in Jason's private vault
  (`~/Code/main-vault`), not here. This repo is public.
- `pnpm post new <slug>`, `pnpm post check <slug>` and
  `pnpm post publish <slug> [YYYY-MM-DD]` work on those drafts (`POST_DRAFTS` overrides the
  folder). `check` builds the draft in a temporary worktree. `publish` opens a PR and never
  merges: merging publishes it, on its date if that is later. The draft stays as it is.
  Tests: `uv run --project scripts/post pytest scripts/post`.

## Code

- All components are `.astro` — no React, Vue or Svelte. Don't add a UI framework
  dependency to solve a component problem.

## Content

- `content:` is an in-use commit type here, alongside the conventional set.
- Start a new post with `pnpm post new <slug>`.
- Read `docs/design-system.md` before authoring article MDX — it documents the prose
  furniture (`:::note[Label]` callouts, `[^n]` footnotes rendered as Tufte margin
  notes) and the Krypton code-theme token roles.
- Articles live at `/writing/`, not `/blog/` (301s in `apps/web/public/_redirects`).
  The `/og/blog/…` and `/images/blog/…` asset dirs deliberately keep `blog` — renaming
  them breaks OG images and content images.
