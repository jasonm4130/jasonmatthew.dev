---
name: prose-polish
description: Two-stage MDX prose polish (local Gemma 4 26B-A4B via oMLX, deterministic structural/numeric parity gate, and Claude Opus 5.6 confirmation gate) for blog drafts and case studies.
allowed-tools: Read, Write, Edit, Glob, Grep, Bash
---

# Prose Polish

Polish an MDX blog post or project case study: $ARGUMENTS

Unfinished drafts live in `~/Code/main-vault/drafts/blog/` (not this public repo).
Outputs are **non-destructive by default** (`<stem>.gemma4.mdx` and `<stem>.opus56.mdx`) unless `--in-place` or `--out` is explicitly passed.

## Pipeline

1. **Stage 1 — Local Gemma 4 rewrite (`http://127.0.0.1:8000`)**
   - Locks YAML frontmatter and leading multi-line `import`/`export` statements verbatim.
   - Splits the body at `## ` headings outside fenced code blocks and rewrites each section with `mlx-community/gemma-4-26b-a4b-it-8bit` (`enable_thinking: false`, `reasoning_effort: "off"`, `temperature: 1.0`, `top_p: 0.95`, `top_k: 64`, `presence_penalty: 0.0`).
   - Enforces Australian English, short varied sentences, flat-claim headings, and zero AI-prose padding while preserving every number, technical ID, table, code fence, Expressive Code meta string, JSX figure, `:::note`, `[^n]` sidenote, and caveat.

2. **Stage 2 — Deterministic parity gate (`scripts/prose-parity.mjs`)**
   - Validates frontmatter schema (`article` or `project`), imports, JSX tags, MDX validity (`&lt;32` vs raw `<32`, balanced `{}`), `h2` headings, links/images, `:::` directives, `[^n]` sidenote balance, fenced code blocks, cell-by-cell Markdown tables, inline code spans, atomic technical identifiers, and normalised quantitative tokens.
   - Automatically runs one repair retry per section if section parity fails, then verifies full-document parity + optional non-blocking `scripts/slop_tells.py` telemetry.

3. **Stage 3 — Claude Opus 5.6 confirmation gate (`claude -p --model claude-opus-5-6`)**
   - Checks `claude auth status` first (never refreshes OAuth). If logged out, leaves `<out>` untouched, prints a staged `--opus-only` command, and exits `2`.
   - Audits the original MDX, Gemma 4 draft, parity report, `slop_tells.py` delta, and optional `--fact-sheet <fact-sheet.md>`.
   - Writes `<out>` only when Verdict is `PASS` or `PASS WITH FIXES`, `<<<FINAL_MDX>>>...<<<END_FINAL_MDX>>>` sentinels are valid, and Stage 3 parity passes. Otherwise saves the audit to `<out>.audit.txt` and exits `1`.

## Commands

```bash
# Full two-stage run (non-destructive sibling outputs)
node scripts/prose-polish.mjs <draft.mdx> --fact-sheet <fact-sheet.md>

# Stage 1 + Stage 2 only (skip Opus 5.6)
node scripts/prose-polish.mjs <draft.mdx> --skip-opus

# Stage 3 only after renewing `claude auth login`
node scripts/prose-polish.mjs <draft.mdx> --gemma-out <draft.gemma4.mdx> --out <draft.opus56.mdx> --fact-sheet <fact-sheet.md> --opus-only

# Standalone deterministic parity + non-blocking slop telemetry
node scripts/prose-parity.mjs <original.mdx> <candidate.mdx> --slop
```

Read `docs/design-system.md` and `.claude/rules/content.md` before manual edits.
