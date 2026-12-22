"""Read and check blog frontmatter, and change only the draft/publishDate lines."""

import datetime as dt
import re

import yaml

# Mirrors the `blog` schema in the site's apps/web/src/content.config.ts. The site
# build is the authority; this gives a plain message before the slow part.
KINDS = ("essay", "buildlog", "incident", "architecture")
STRINGS = ("title", "excerpt", "series")
BOOLS = ("draft", "featured")
KNOWN = {*STRINGS, *BOOLS, "publishDate", "updatedDate", "image", "tags", "kind",
         "threads", "seriesOrder", "related"}

BLOCK_RE = re.compile(r"\A(\ufeff?---\r?\n)(.*?)(^---[ \t]*\r?$)", re.S | re.M)


class FrontmatterError(Exception):
    pass


def split(text):
    """Return (opening fence, yaml block, closing fence onwards)."""
    match = BLOCK_RE.match(text)
    if not match:
        raise FrontmatterError("no frontmatter block between --- lines")
    return match.group(1), match.group(2), text[match.start(3):]


def load(text):
    try:
        data = yaml.safe_load(split(text)[1])
    except (yaml.YAMLError, ValueError) as error:
        raise FrontmatterError(f"frontmatter is not valid YAML: {' '.join(str(error).split())}")
    if not isinstance(data, dict):
        raise FrontmatterError("frontmatter is not a set of key: value lines")
    return data


def _is_date(value):
    if isinstance(value, dt.date):
        return True
    try:
        dt.date.fromisoformat(str(value)[:10])
    except ValueError:
        return False
    return isinstance(value, str)


def problems(data):
    """Return (blockers, warnings)."""
    blockers, warnings = [], []
    for key in ("title", "excerpt", "publishDate"):
        if data.get(key) is None or (isinstance(data[key], str) and not data[key].strip()):
            blockers.append(f"frontmatter: {key} is missing or empty")
    for key, value in data.items():
        if key not in KNOWN:
            warnings.append(f"frontmatter: the site ignores unknown key '{key}'")
        elif key in STRINGS and value is not None and not isinstance(value, str):
            blockers.append(f"frontmatter: {key} must be text")
        elif key in BOOLS and not isinstance(value, bool):
            blockers.append(f"frontmatter: {key} must be true or false")
        elif key in ("publishDate", "updatedDate") and value not in (None, "") and not _is_date(value):
            blockers.append(f"frontmatter: {key} is not a date")
        elif key in ("tags", "threads") and not (
            isinstance(value, list) and all(isinstance(item, str) for item in value)
        ):
            blockers.append(f"frontmatter: {key} must be a list of text")
        elif key == "kind" and value not in KINDS:
            blockers.append(f"frontmatter: kind must be one of {', '.join(KINDS)}")
    return blockers, warnings


def _set_line(block, key, value, newline):
    pattern = re.compile(rf"^({key}:)[ \t]*([^\r\n#]*?)([ \t]+#[^\r\n]*)?(?=\r?$)", re.M)
    found = list(pattern.finditer(block))
    if not found:
        return f"{block}{key}: {value}{newline}"
    match = found[0]
    following = block[match.end():].lstrip("\r\n")
    if len(found) > 1 or not match.group(2) or following[:1] in (" ", "\t"):
        raise FrontmatterError(f"{key} is repeated or spread over lines; put it on one line")
    return f"{block[:match.start()]}{key}: {value}{match.group(3) or ''}{block[match.end():]}"


def for_publish(text, date):
    """The draft with draft: false and publishDate set; every other byte unchanged."""
    before = load(text)
    opening, block, rest = split(text)
    newline = "\r\n" if opening.endswith("\r\n") else "\n"
    block = _set_line(block, "draft", "false", newline)
    block = _set_line(block, "publishDate", date.isoformat(), newline)
    result = opening + block + rest
    if load(result) != {**before, "draft": False, "publishDate": date}:
        raise FrontmatterError("could not set draft and publishDate without changing other keys")
    return result
