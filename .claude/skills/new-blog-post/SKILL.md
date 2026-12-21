---
name: new-blog-post
description: Create a new blog post with proper frontmatter
allowed-tools: Read, Bash
---

Create a new blog post: $ARGUMENTS

Drafts are written in the private `prose-editor` repo, not in this public one.

## Steps

1. In `~/Code/prose-editor`, run `uv run post new <slug> --title "..."`. It creates
   `drafts/<slug>.mdx` with `draft: true` and never overwrites.
2. Add the outline there, following that repo's `AGENTS.md`.
3. Check it with `uv run post check <slug>`.

`uv run post publish <slug> [YYYY-MM-DD]` opens the pull request that adds it here.
