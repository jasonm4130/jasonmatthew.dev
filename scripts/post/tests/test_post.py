import datetime as dt
import os
import subprocess
import sys
from pathlib import Path

import pytest

from post import cli, frontmatter

DRAFT = """---
title: 'A  title'   # keep
excerpt: "An excerpt"
publishDate: 2026-07-17
tags:
  - ai
draft: true
threads: [applied-ai]
---

Body with draft: true and publishDate: 1999-01-01.
"""

# Stand-ins for node, pnpm, gh and gitleaks. git is real.
FAKE = r'''#!{python}
import os, pathlib, subprocess, sys
name, args = pathlib.Path(sys.argv[0]).name, sys.argv[1:]
cwd, state = pathlib.Path.cwd(), pathlib.Path(os.environ["FAKE_STATE"])
with (state / "calls").open("a") as log:
    log.write(name + " " + " ".join(args) + "\n")
if (state / "fail").exists() and (state / "fail").read_text() in name + " " + " ".join(args):
    print("Error: boom"); sys.exit(1)
if name == "gh":
    if args[:2] == ["pr", "list"] and (state / "pr").exists(): print("https://example/pr/9")
    if args[:2] == ["pr", "create"]:
        (state / "pr_args").write_text("\n".join(args)); print("https://example/pr/1")
elif name == "pnpm":
    slugs = [p.stem for p in cwd.glob("packages/content/articles/*.mdx")]
    if args[0] == "install" and os.environ.get("HUSKY") != "0":
        hook = cwd / ".husky/_/pre-commit"; hook.parent.mkdir(parents=True, exist_ok=True)
        (hook.parent / ".gitignore").write_text("*")
        hook.write_text("#!/bin/sh\nmkdir -p apps/web/public/og/blog\n"
            "for f in $(git diff --cached --name-only); do n=$(basename $f .mdx); "
            "echo png > apps/web/public/og/blog/$n.png; done\ngit add apps/web/public/og\n")
        hook.chmod(0o755)
        subprocess.run(["git", "config", "core.hooksPath", ".husky/_"], check=True)
    if args[0] == "turbo":
        for slug in slugs:
            page = cwd / "apps/web/dist/writing" / slug; page.mkdir(parents=True, exist_ok=True)
            (page / "index.html").write_text("ok")
'''


def git(cwd, *args):
    return subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, text=True).stdout


@pytest.fixture
def env(tmp_path, monkeypatch):
    bin_dir, state, drafts = tmp_path / "bin", tmp_path / "state", tmp_path / "drafts"
    for d in (bin_dir, state, drafts, tmp_path / "tmp"):
        d.mkdir()
    for name in ("node", "pnpm", "gh", "gitleaks"):
        (bin_dir / name).write_text(FAKE.replace("{python}", sys.executable))
        (bin_dir / name).chmod(0o755)
    config = tmp_path / "gitconfig"
    config.write_text("[user]\nname=t\nemail=t@example.invalid\n[init]\ndefaultBranch=main\n[commit]\ngpgsign=false\n")
    for key, value in {
        "HOME": str(tmp_path),
        "PATH": f"{bin_dir}{os.pathsep}{os.environ['PATH']}", "FAKE_STATE": str(state),
        "GIT_CONFIG_GLOBAL": str(config), "GIT_CONFIG_NOSYSTEM": "1",
        "POST_DRAFTS": str(drafts), "POST_WORKTREES": str(tmp_path / "trees"),
    }.items():
        monkeypatch.setenv(key, value)
    monkeypatch.setattr(cli.tempfile, "tempdir", str(tmp_path / "tmp"))
    origin, site = tmp_path / "origin.git", tmp_path / "site"
    git(tmp_path, "init", "-q", "--bare", str(origin))
    git(tmp_path, "clone", "-q", str(origin), str(site))
    article = site / cli.ARTICLES / "taken.mdx"
    article.parent.mkdir(parents=True)
    article.write_text(DRAFT)
    git(site, "add", cli.ARTICLES)
    git(site, "commit", "-qm", "init")
    git(site, "push", "-q", "origin", "main")
    (drafts / "fresh.mdx").write_text(DRAFT)
    return type("Env", (), {"site": site, "origin": origin, "state": state, "drafts": drafts, "root": tmp_path})


def post(env, *args):
    extra = [] if args[0] == "new" else ["--site", str(env.site)]
    return cli.main([*args, *extra])


def snapshot(env):
    return (git(env.site, "worktree", "list"), git(env.site, "branch", "--list"),
            git(env.origin, "branch", "--list"))


def test_publish_edit_changes_only_two_lines():
    out = frontmatter.for_publish(DRAFT, dt.date(2027, 1, 2))
    assert out == DRAFT.replace("publishDate: 2026-07-17", "publishDate: 2027-01-02").replace(
        "draft: true\nthreads", "draft: false\nthreads")


def test_edit_adds_missing_keys_keeps_crlf_and_comments():
    text = "---\r\ntitle: t\r\nexcerpt: e\r\npublishDate: '2026-01-01' # soon\r\n---\r\n\r\nbody\r\n"
    assert frontmatter.for_publish(text, dt.date(2027, 1, 2)) == text.replace(
        "'2026-01-01' # soon\r\n", "2027-01-02 # soon\r\ndraft: false\r\n")


@pytest.mark.parametrize("block", ["draft: true\ndraft: true", "publishDate:\n  2026-01-01", "other: |\n  x"])
def test_edit_refuses_what_it_cannot_do_safely(block):
    text = f"---\n{block}\n---\nbody\n"
    if block.startswith("other"):
        assert "draft: false" in frontmatter.for_publish(text, dt.date(2027, 1, 2))
    else:
        with pytest.raises(frontmatter.FrontmatterError):
            frontmatter.for_publish(text, dt.date(2027, 1, 2))


def test_today_is_brisbane_not_utc(monkeypatch):
    class Clock(dt.datetime):
        @classmethod
        def now(cls, tz=None):
            return dt.datetime(2026, 12, 31, 15, 0, tzinfo=dt.timezone.utc).astimezone(tz)

    monkeypatch.setattr(cli.dt, "datetime", Clock)
    assert cli.today() == dt.date(2027, 1, 1)


@pytest.mark.parametrize("value", ["2027-02-30", "20270101", "tomorrow", "2000-01-01"])
def test_bad_or_past_dates_change_nothing(env, value):
    before = snapshot(env)
    assert post(env, "publish", "fresh", value) == 1
    assert snapshot(env) == before


def test_past_date_allowed_with_flag():
    assert cli.parse_date("2000-01-01", True) == dt.date(2000, 1, 1)


def test_new_is_valid_apart_from_excerpt_and_never_overwrites(env):
    assert post(env, "new", "hello-there", "--title", "It's: here") == 0
    path = env.drafts / "hello-there.mdx"
    data = frontmatter.load(path.read_text())
    assert data["title"] == "It's: here" and data["draft"] is True
    assert frontmatter.problems(data) == (["frontmatter: excerpt is missing or empty"], [])
    path.write_text("mine")
    assert post(env, "new", "hello-there") == 1
    assert path.read_text() == "mine"
    assert post(env, "new", "../escape") == 1


def test_missing_drafts_folder_is_not_created(env, monkeypatch, capsys):
    missing = env.root / "gone/drafts"
    monkeypatch.setenv("POST_DRAFTS", str(missing))
    assert post(env, "new", "hello-there") == 1
    assert "no drafts folder" in capsys.readouterr().err
    assert not missing.parent.exists()


def test_site_defaults_to_this_repo(monkeypatch):
    monkeypatch.delenv("POST_SITE_REPO", raising=False)
    assert (cli.site_repo(None) / cli.ARTICLES).is_dir()


@pytest.mark.parametrize("failing", [None, "pnpm turbo", "pnpm install"])
def test_check_always_removes_its_worktree(env, failing):
    if failing:
        (env.state / "fail").write_text(failing)
    before = snapshot(env)
    assert post(env, "check", "fresh") == (1 if failing else 0)
    assert snapshot(env) == before
    assert not list((env.root / "tmp").iterdir())
    if failing is None:
        assert "voice-lint" not in (env.state / "calls").read_text()


def test_check_blocks_draft_notes(env, capsys):
    (env.drafts / "fresh.mdx").write_text(DRAFT + "\n{/* DRAFT v0\nQ: why? */}\n")
    assert post(env, "check", "fresh") == 1
    assert "draft notes" in capsys.readouterr().out


def test_publish_opens_pr_and_leaves_draft(env, capsys):
    main_before = git(env.origin, "rev-parse", "main")
    assert post(env, "publish", "fresh", "2999-01-01") == 0
    out = capsys.readouterr().out
    assert "https://example/pr/1" in out and "on 2999-01-01" in out
    published = git(env.origin, "show", f"post/fresh:{cli.ARTICLES}/fresh.mdx")
    assert published == frontmatter.for_publish(DRAFT, dt.date(2999, 1, 1))
    assert git(env.origin, "diff", "--name-only", "main", "post/fresh").split() == [
        "apps/web/public/og/blog/fresh.png", f"{cli.ARTICLES}/fresh.mdx"]
    assert git(env.origin, "rev-parse", "main") == main_before
    assert (env.drafts / "fresh.mdx").read_text() == DRAFT
    assert "merge" not in (env.state / "calls").read_text()
    assert str(env.drafts) not in (env.state / "pr_args").read_text()


@pytest.mark.parametrize("setup", ["slug", "local", "remote", "worktree", "pr"])
def test_publish_refuses_and_changes_nothing(env, setup):
    slug = "taken" if setup == "slug" else "fresh"
    (env.drafts / f"{slug}.mdx").write_text(DRAFT)
    if setup == "local":
        git(env.site, "branch", "post/fresh")
    if setup == "remote":
        git(env.site, "push", "-q", "origin", "main:post/fresh")
    if setup == "worktree":
        (env.root / "trees/post-fresh").mkdir(parents=True)
    if setup == "pr":
        (env.state / "pr").touch()
    before = snapshot(env)
    assert post(env, "publish", slug) == 1
    assert snapshot(env) == before


@pytest.mark.parametrize("failing,left", [("gh pr create", "pushed branch"), ("pnpm turbo", None)])
def test_publish_failure_says_what_is_left(env, capsys, failing, left):
    (env.state / "fail").write_text(failing)
    assert post(env, "publish", "fresh") == 1
    err = capsys.readouterr().err
    assert (env.drafts / "fresh.mdx").read_text() == DRAFT
    if left:
        assert left in err and "post-fresh" in err
    else:
        assert "nothing changed" in err and not (env.root / "trees/post-fresh").exists()
