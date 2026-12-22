---
name: new-blog-post
description: Create a new blog post with proper frontmatter
allowed-tools: Read, Bash
---

Create a new blog post: $ARGUMENTS

Drafts are written in the private vault, in `~/Code/main-vault/drafts/blog/`, not in
this public repo.

## Steps

1. Run `pnpm post new <slug> --title "..."` from this repo. It creates `<slug>.mdx`
   there with `draft: true` and never overwrites.
2. Add the outline to that file.
3. Check it with `pnpm post check <slug>`.

`pnpm post publish <slug> [YYYY-MM-DD]` opens the pull request that adds it here.
