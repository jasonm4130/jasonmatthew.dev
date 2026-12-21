# jasonmatthew.dev

[![Website](https://img.shields.io/website?url=https%3A%2F%2Fjasonmatthew.dev&style=flat-square)](https://jasonmatthew.dev)
[![Built with Astro](https://img.shields.io/badge/Astro-5-bc52ee?style=flat-square&logo=astro&logoColor=white)](https://astro.build)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind%20CSS-4-06b6d4?style=flat-square&logo=tailwindcss&logoColor=white)](https://tailwindcss.com)
[![Deployed on Cloudflare Workers](https://img.shields.io/badge/Cloudflare%20Workers-deployed-f38020?style=flat-square&logo=cloudflare&logoColor=white)](https://workers.cloudflare.com)
[![Scheduled Rebuild](https://img.shields.io/github/actions/workflow/status/jasonm4130/jasonmatthew.dev/scheduled-rebuild.yml?style=flat-square&label=scheduled%20rebuild)](https://github.com/jasonm4130/jasonmatthew.dev/actions/workflows/scheduled-rebuild.yml)

Personal portfolio and blog for [Jason Matthew](https://jasonmatthew.dev). Brisbane-based engineer building production AI systems, edge infrastructure, and ML platforms at scale.

## What This Is

The site publishes writing on production AI systems, engineering leadership, and platform architecture. It also serves as a portfolio of side projects. The technical choices here reflect the same decisions I make in my day job: static-first where possible, edge-deployed, no unnecessary runtime dependencies.

OG images are rendered with Satori and committed to the repo. No CMS. Content lives in MDX files under version control.

## Tech Stack

| Layer     | Tech                                                                                        |
| --------- | ------------------------------------------------------------------------------------------- |
| Framework | [Astro 7](https://astro.build) with TypeScript strict mode                                  |
| Styling   | [Tailwind CSS v4](https://tailwindcss.com) via `@tailwindcss/vite`                          |
| Content   | MDX with Zod-validated schemas                                                              |
| Highlight | [Expressive Code](https://expressive-code.com) with a self-hosted Krypton theme             |
| Fonts     | Sora (headings) + Libre Baskerville (body) + Monaspace subsets as Notebook Mono / Code      |
| OG Images | [Satori](https://github.com/vercel/satori) + resvg-js (pre-generated, committed)            |
| Deploy    | [Cloudflare Workers](https://workers.cloudflare.com) with static assets (`wrangler deploy`) |
| Monorepo  | [Turborepo](https://turbo.build) + pnpm workspaces                                          |
| Quality   | ESLint, Prettier, Husky + lint-staged                                                       |

## Project Structure

```
apps/web/              Astro site (components, layouts, pages, styles)
packages/content/      MDX content (articles, projects, pages)
scripts/               OG image generation and build tooling
```

## Getting Started

**Prerequisites:** the Node version in `.nvmrc` and pnpm 10+

```bash
pnpm install           # Install dependencies
pnpm dev               # Start dev server
pnpm build             # Test and build for production
pnpm -F @jasonmatthew/web preview   # Preview production build
```

## Other Commands

```bash
pnpm typecheck         # TypeScript checking
pnpm lint              # ESLint
pnpm format            # Prettier format
pnpm format:check      # Prettier check (CI)
pnpm generate:og       # Regenerate OG images
pnpm generate:diagrams # Regenerate architecture SVGs from scripts/diagrams/*.mmd
```

`generate:diagrams` uses `@mermaid-js/mermaid-cli` which needs a local Chromium. One-time setup:

```bash
pnpm dlx @puppeteer/browsers install chrome-headless-shell
```

## OG images

`pnpm generate:og` writes `apps/web/public/og/` and the favicons. The pre-commit hook runs it and stages the output whenever anything under `packages/content/` is staged; the build does not generate images, and a test fails if a non-draft article or project has none.

## Publishing

An article or project is public only when its frontmatter says `draft: false` and its `publishDate` has arrived (midnight in Brisbane). Until then the production site has no trace of its page. Unfinished drafts are kept in a separate private repo.

## Deployment

Cloudflare Workers Builds deploys `main`. A GitHub Actions workflow (`scheduled-rebuild.yml`) also rebuilds and deploys nightly, so scheduled posts appear on their publish date.

Other branches get a preview build from Workers Builds, linked from the pull request. It includes drafts and scheduled posts, is marked "Preview" and sends `noindex`. Preview URLs are public.

## License

MIT. See [LICENSE](LICENSE) for details.
