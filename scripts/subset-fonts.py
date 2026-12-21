# /// script
# requires-python = ">=3.11"
# dependencies = ["fonttools[woff]==4.63.0"]
# ///
"""Regenerate the Monaspace subsets in apps/web/src/assets/fonts/.

Run from the repo root: `uv run scripts/subset-fonts.py`

The OFL reserves the name "Monaspace" (and each member name), so a modified
(subset) font has to be renamed; the licence ships next to the files.
"""

import io
import urllib.parse
import urllib.request
from pathlib import Path

from fontTools import subset
from fontTools.ttLib import TTFont

TAG = "v1.400"
RAW = f"https://raw.githubusercontent.com/githubnext/monaspace/{TAG}/"
OUT = Path(__file__).resolve().parent.parent / "apps/web/src/assets/fonts"

# (upstream member, upstream style, new family, output name)
FACES = [
    ("Neon", "Regular", "Notebook Mono", "notebook-mono-400"),
    ("Neon", "Bold", "Notebook Mono", "notebook-mono-700"),
    ("Krypton", "Regular", "Notebook Code", "notebook-code-400"),
]

# Latin-1 plus the punctuation, arrows, box-drawing and symbols that prose, code
# and terminal output use. Add a range here if content starts needing one.
UNICODES = (
    "U+0020-007E,U+00A0-00FF,U+0131,U+0152-0153,U+02C6,U+02DA,U+02DC,U+0394,"
    "U+2010-2027,U+2030,U+2032-2033,U+2039-203A,U+2044,U+20AC,U+2122,"
    "U+2190-2199,U+21D0-21D4,U+2212,U+221E,U+2248,U+2260,U+2264-2265,"
    "U+2500-257F,U+2580,U+2584,U+2588,U+258C,U+2590-2593,"
    "U+25A0-25A1,U+25B2,U+25B6,U+25BC,U+25C0,U+25CB,U+25CF,U+2713,U+2717,U+FFFD"
)


def fetch(path: str) -> bytes:
    with urllib.request.urlopen(RAW + urllib.parse.quote(path)) as res:
        return res.read()


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    for member, style, family, name in FACES:
        src = fetch(f"fonts/Web Fonts/Static Web Fonts/Monaspace {member}/Monaspace{member}-{style}.woff2")
        font = TTFont(io.BytesIO(src), recalcTimestamp=False)

        # Default layout features (calt = texture healing, liga, ccmp, locl) are kept.
        options = subset.Options(hinting=False, desubroutinize=True, name_IDs=["*"])
        subsetter = subset.Subsetter(options)
        subsetter.populate(unicodes=subset.parse_unicodes(UNICODES))
        subsetter.subset(font)

        names = {1: family, 2: style, 3: f"{name};{TAG}", 4: f"{family} {style}", 5: f"Version {TAG[1:]}", 6: f"{family.replace(' ', '')}-{style}"}
        font["name"].names = [n for n in font["name"].names if n.nameID not in {*names, 16, 17, 18, 19, 21, 22, 25}]
        for name_id, value in names.items():
            font["name"].setName(value, name_id, 3, 1, 0x409)
        if "CFF " in font:
            cff = font["CFF "].cff
            cff.fontNames = [names[6]]
            cff.topDictIndex[0].FullName = names[4]
            cff.topDictIndex[0].FamilyName = family

        font.flavor = "woff2"
        font.save(OUT / f"{name}.woff2")
        print(f"{name}.woff2  {(OUT / f'{name}.woff2').stat().st_size:,} B")

    (OUT / "LICENSE-monaspace.txt").write_bytes(fetch("LICENSE"))


if __name__ == "__main__":
    main()
