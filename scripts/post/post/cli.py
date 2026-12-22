"""post new | check | publish: drafts live outside this public repo, which only gets PRs."""

import argparse
import contextlib
import datetime as dt
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
from pathlib import Path
from zoneinfo import ZoneInfo

from post import frontmatter

REPO = Path(__file__).resolve().parents[3]
DRAFTS = "~/Code/main-vault/drafts/blog"
ARTICLES = "packages/content/articles"
WEB = "@jasonmatthew/web"
# What the site's pre-commit hook adds by itself.
GENERATED = ("apps/web/public/og/", "apps/web/public/favicon", "apps/web/public/apple-touch-icon.png")
SLUG_RE = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*\Z")
NOTE_RE = re.compile(r"\{/\*(?:(?!\*/).)*?(\bDRAFT\b|\bTODO\b|\bFIXME\b|^Q:)(?:(?!\*/).)*?\*/\}", re.S | re.M)
ANSI_RE = re.compile(r"\x1b\[[0-9;]*m")


class Stop(Exception):
    """A refusal or failure with a plain message."""


def today():
    return dt.datetime.now(ZoneInfo("Australia/Brisbane")).date()


def run(args, cwd=None, check=True, env=None, stdin=None):
    try:
        done = subprocess.run(
            [str(a) for a in args], cwd=cwd, input=stdin, capture_output=True, text=True,
            env={**os.environ, **(env or {})},
        )
    except FileNotFoundError:
        raise Stop(f"{args[0]} is not installed or not on PATH")
    if check and done.returncode:
        raise Stop(f"`{' '.join(map(str, args))}` failed:\n{tail(done.stdout + done.stderr)}")
    return done


def tail(output, limit=12):
    """The lines of a tool's output most likely to say what went wrong."""
    lines = [line.rstrip() for line in ANSI_RE.sub("", output).splitlines() if line.strip()]
    errors = [line for line in lines if re.search(r"error|✗|✖|✘|not ok|FAIL|\[warn\]", line, re.I)]
    return "\n".join(f"    {line[:200]}" for line in (errors[:limit] or lines[-limit:]))


def draft_path(slug):
    if not SLUG_RE.match(slug):
        raise Stop(f"'{slug}' is not a slug: use lowercase words joined by hyphens")
    folder = Path(os.environ.get("POST_DRAFTS") or DRAFTS).expanduser()
    if not folder.is_dir():
        raise Stop(f"no drafts folder at {folder} (set POST_DRAFTS)")
    return folder / f"{slug}.mdx"


def read_draft(slug):
    path = draft_path(slug)
    if not path.is_file():
        raise Stop(f"no draft at {path}")
    try:
        return path.read_bytes().decode("utf-8")
    except UnicodeDecodeError:
        raise Stop(f"{path} is not UTF-8")


def site_repo(option):
    path = Path(option or os.environ.get("POST_SITE_REPO") or REPO).expanduser()
    if not (path / ".git").exists():
        raise Stop(f"no site repo at {path} (use --site or POST_SITE_REPO)")
    return path


def on_site(repo, slug):
    """Article files for this slug on origin/main."""
    names = [f"{ARTICLES}/{slug}.mdx", f"{ARTICLES}/{slug}.md"]
    return run(["git", "ls-tree", "--name-only", "origin/main", "--", *names], cwd=repo).stdout.split()


# ---- new ----

def new(slug, title=None):
    path = draft_path(slug)
    title = title or slug.replace("-", " ").capitalize()
    quoted = title.replace("'", "''")
    if "\n" in title:
        raise Stop("the title must be one line")
    try:
        with path.open("x", encoding="utf-8", newline="") as handle:
            handle.write(f"---\ntitle: '{quoted}'\nexcerpt: ''\npublishDate: {today()}\n"
                         "tags: []\ndraft: true\nkind: essay\nthreads: []\n---\n")
    except FileExistsError:
        raise Stop(f"{path} already exists; not overwriting it")
    print(f"created {path}")


# ---- check ----

@contextlib.contextmanager
def temp_worktree(repo):
    holder = Path(tempfile.mkdtemp(prefix="post-check-"))
    tree = holder / "site"
    try:
        run(["git", "worktree", "add", "--quiet", "--detach", tree, "origin/main"], cwd=repo)
        yield tree
    finally:
        if tree.exists():
            run(["git", "worktree", "remove", "--force", tree], cwd=repo, check=False)
        shutil.rmtree(holder, ignore_errors=True)
        if str(tree.resolve()) in run(["git", "worktree", "list", "--porcelain"], cwd=repo, check=False).stdout:
            print(f"left behind: worktree entry {tree} (run `git -C {repo} worktree prune`)", file=sys.stderr)


def scan_secrets(text):
    """The site's hooks replace the global gitleaks hook, so scan here."""
    if not shutil.which("gitleaks"):
        return [], ["gitleaks is not installed; no secret scan ran"]
    config = Path("~/.config/gitleaks/gitleaks.toml").expanduser()
    extra = ["--config", config] if config.is_file() else []
    done = run(["gitleaks", "stdin", "--redact", "--no-banner", *extra], stdin=text, check=False)
    return (["gitleaks found something that looks like a secret"] if done.returncode else []), []


def build_findings(repo, slug, text):
    """Lint and build the draft as a live post dated today, in a throwaway worktree."""
    blockers, warnings = [], []
    live = frontmatter.for_publish(text, today())
    with temp_worktree(repo) as tree:
        print("building in a temporary site worktree...", file=sys.stderr, flush=True)
        run(["pnpm", "install", "--frozen-lockfile"], cwd=tree, env={"HUSKY": "0"})
        for existing in (tree / ARTICLES).glob(f"{slug}.md*"):
            existing.unlink()
        article = tree / ARTICLES / f"{slug}.mdx"
        article.write_bytes(live.encode("utf-8"))

        lint = run(["node", "scripts/voice-lint.mjs", f"{ARTICLES}/{slug}.mdx"], cwd=tree, check=False)
        found = [line for line in lint.stdout.splitlines() if line.startswith(("BLOCK", "WARN"))]
        for line in found:
            level, _, rest = line.partition(" ")
            rest = rest.strip().replace(f"{ARTICLES}/{slug}.mdx:", "line ")
            (blockers if level == "BLOCK" else warnings).append(f"voice-lint {rest}")
        if lint.returncode and not any(line.startswith("BLOCK") for line in found):
            blockers.append(f"voice-lint failed:\n{tail(lint.stdout + lint.stderr)}")

        pretty = run(["pnpm", "exec", "prettier", "--check", article], cwd=tree, check=False)
        if pretty.returncode:
            blockers.append("prettier would rewrite this file on commit; run prettier on the draft and read the diff")

        for label, command in (
            ("OG image generation", ["pnpm", "generate:og"]),
            ("site build", ["pnpm", "turbo", "build", f"--filter={WEB}"]),
            ("built-site tests", ["pnpm", "-F", WEB, "test:dist"]),
        ):
            done = run(command, cwd=tree, check=False)
            output = done.stdout + done.stderr
            stripped = re.search(rf"\[draft-links\] {re.escape(slug)}\.mdx: (.*)", ANSI_RE.sub("", output))
            if stripped and not any(stripped.group(1) in w for w in warnings):
                warnings.append(f"links: {stripped.group(1)}")
            if done.returncode:
                blockers.append(f"{label} failed:\n{tail(output)}")
                break
        else:
            if not (tree / "apps/web/dist/writing" / slug / "index.html").is_file():
                blockers.append(f"the build succeeded but made no page at /writing/{slug}/")
    return blockers, warnings


def check(repo, slug):
    """Print findings; return True when nothing blocks."""
    text = read_draft(slug)
    blockers, warnings = scan_secrets(text)
    if NOTE_RE.search(text):
        blockers.append("an MDX comment holds draft notes (DRAFT/TODO/Q:); it would be public in the repo")
    try:
        data = frontmatter.load(text)
        more_blockers, more_warnings = frontmatter.problems(data)
        blockers += more_blockers
        warnings += more_warnings
        run(["git", "fetch", "--quiet", "origin", "main"], cwd=repo)
        if on_site(repo, slug):
            warnings.append(f"'{slug}' is already on the site; publish will refuse it")
        built_blockers, built_warnings = build_findings(repo, slug, text)
        blockers += built_blockers
        warnings += built_warnings
    except frontmatter.FrontmatterError as error:
        blockers.append(f"{error} (not built)")
    for finding in blockers:
        print(f"BLOCK {finding}")
    for finding in warnings:
        print(f"warn  {finding}")
    print(f"{slug}: {len(blockers)} blocker(s), {len(warnings)} warning(s)")
    return not blockers


# ---- publish ----

def parse_date(value, allow_past):
    if value is None:
        return today()
    try:
        if not re.fullmatch(r"\d{4}-\d{2}-\d{2}", value):
            raise ValueError
        date = dt.date.fromisoformat(value)
    except ValueError:
        raise Stop(f"'{value}' is not a date; use YYYY-MM-DD")
    if date < today() and not allow_past:
        raise Stop(f"{date} is in the past (today in Brisbane is {today()}); add --past if you mean it")
    return date


def refuse_existing(repo, slug, branch, tree):
    if on_site(repo, slug):
        raise Stop(f"'{slug}' already exists on the site; nothing changed")
    if run(["git", "rev-parse", "--verify", "--quiet", f"refs/heads/{branch}"], cwd=repo, check=False).returncode == 0:
        raise Stop(f"branch {branch} already exists in {repo}; nothing changed")
    if run(["git", "ls-remote", "--heads", "origin", f"refs/heads/{branch}"], cwd=repo).stdout.strip():
        raise Stop(f"branch {branch} already exists on origin; nothing changed")
    if tree.exists():
        raise Stop(f"worktree path {tree} already exists; nothing changed")
    found = run(["gh", "pr", "list", "--head", branch, "--state", "all", "--json", "url", "--jq", ".[].url"],
                cwd=repo).stdout.strip()
    if found:
        raise Stop(f"a PR for {branch} already exists: {found.split()[0]}; nothing changed")


def publish(repo, slug, date_text=None, allow_past=False):
    date = parse_date(date_text, allow_past)
    text = read_draft(slug)
    branch = f"post/{slug}"
    base = Path(os.environ.get("POST_WORKTREES", "~/Code/.worktrees/jasonmatthew.dev")).expanduser()
    tree = base / f"post-{slug}"
    run(["git", "fetch", "--quiet", "origin", "main"], cwd=repo)
    refuse_existing(repo, slug, branch, tree)
    if not check(repo, slug):
        raise Stop("the check found blockers; nothing changed")
    if read_draft(slug) != text:
        raise Stop("the draft changed while it was being checked; nothing changed")
    try:
        content = frontmatter.for_publish(text, date).encode("utf-8")
    except frontmatter.FrontmatterError as error:
        raise Stop(str(error))
    refuse_existing(repo, slug, branch, tree)

    base.mkdir(parents=True, exist_ok=True)
    run(["git", "worktree", "add", "--quiet", "-b", branch, tree, "origin/main"], cwd=repo)
    left = [f"worktree {tree}", f"local branch {branch}"]
    try:
        # Installing also sets up husky; without it git would skip the hook silently.
        run(["pnpm", "install", "--frozen-lockfile"], cwd=tree)
        if not (tree / ".husky/_/pre-commit").is_file():
            raise Stop("husky did not install the pre-commit hook")
        article = f"{ARTICLES}/{slug}.mdx"
        (tree / article).write_bytes(content)
        run(["git", "add", "--", article], cwd=tree)
        run(["git", "commit", "--quiet", "-m", f"content: publish {slug}"], cwd=tree)
        committed = subprocess.run(["git", "show", f"HEAD:{article}"], cwd=tree, capture_output=True).stdout
        if committed != content:
            raise Stop("a commit hook rewrote the article; not pushing")
        files = run(["git", "diff", "--name-only", "origin/main", "HEAD"], cwd=tree).stdout.split()
        unexpected = [f for f in files if f != article and not f.startswith(GENERATED)]
        if unexpected:
            raise Stop(f"the commit holds unexpected files, not pushing: {', '.join(unexpected)}")
        if f"apps/web/public/og/blog/{slug}.png" not in files:
            raise Stop("the pre-commit hook made no OG image; not pushing")
        run(["git", "push", "--quiet", "-u", "origin", branch], cwd=tree)
        left.append(f"pushed branch origin/{branch}")
        when = "now" if date <= today() else f"on {date} (Brisbane); it stays hidden until then"
        body = f"Adds `/writing/{slug}/`, dated {date}.\n\nMerging this PR publishes it {when}."
        url = run(["gh", "pr", "create", "--base", "main", "--head", branch,
                   "--title", f"content: publish {slug}", "--body", body], cwd=tree).stdout.strip().splitlines()[-1]
    except BaseException:
        print("publish failed part way. The draft is untouched. Left behind:\n  "
              + "\n  ".join(left), file=sys.stderr)
        raise
    others = [f for f in files if f not in (article, f"apps/web/public/og/blog/{slug}.png")]
    if others:
        print(f"the hook also changed: {', '.join(others)}")
    print(f"PR: {url}\nNot merged. Merging it publishes the post {when}.\nWorktree kept at {tree}")


# ---- command line ----

def main(argv=None):
    parser = argparse.ArgumentParser(prog="post", description="Draft, check and publish blog posts.")
    commands = parser.add_subparsers(dest="command", required=True)
    make = commands.add_parser("new", help="create <slug>.mdx in the drafts folder")
    make.add_argument("slug")
    make.add_argument("--title")
    look = commands.add_parser("check", help="lint the draft and build it in the site")
    send = commands.add_parser("publish", help="open a PR on the site; merging it publishes")
    for command in (look, send):
        command.add_argument("slug")
        command.add_argument("--site", help="site repo (default: this one)")
    send.add_argument("date", nargs="?", help="YYYY-MM-DD, default today in Brisbane")
    send.add_argument("--past", action="store_true", help="allow a date before today")
    args = parser.parse_args(argv)

    def interrupted(*_):
        raise KeyboardInterrupt

    signal.signal(signal.SIGTERM, interrupted)  # so temporary worktrees are still removed
    try:
        if args.command == "new":
            new(args.slug, args.title)
        elif args.command == "check":
            return 0 if check(site_repo(args.site), args.slug) else 1
        else:
            publish(site_repo(args.site), args.slug, args.date, args.past)
    except Stop as error:
        print(f"post: {error}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("post: interrupted", file=sys.stderr)
        return 130
    return 0


if __name__ == "__main__":
    sys.exit(main())
