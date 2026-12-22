#!/usr/bin/env python3
"""slop_tells.py - rule-based AI-prose tell detector (stdlib only).

Usage:
  python3 -I slop_tells.py FILE [FILE...]            # table of per-1k-word rates
  python3 -I slop_tells.py --hits FILE                 # also print every matched snippet
  python3 -I slop_tells.py --json FILE ...             # machine-readable

Handles .mdx/.md (strips frontmatter, code, JSX, link targets) and plain .txt.
Every feature is a rate per 1,000 words (or a ratio), so documents of different
length are comparable. They are measurements, not limits: compare with a published
article, and do not push them all to zero.
"""
import json
import math
import re
import statistics
import sys
from collections import Counter

# ---------------------------------------------------------------- word lists
# AI vocabulary. Sources: Wikipedia "Signs of AI writing" (era lists, accessed
# 2026-11-25), Kobak et al. 2025 (Sci. Adv.) excess style words, Liang et al.
# 2024 (ICLR reviews), Juzek & Ward 2025 (COLING). Stems match inflections.
AI_VOCAB = {
    # 2023-mid 2024 (GPT-4 era)
    "delve", "tapestry", "testament", "intricate", "intricacies", "meticulous",
    "meticulously", "pivotal", "underscore", "underscores", "underscoring",
    "underscored", "bolster", "bolstered", "garner", "garnered", "interplay",
    "vibrant", "commendable", "realm", "embark", "multifaceted",
    "nuanced", "seamless", "seamlessly", "showcase", "showcasing", "showcases",
    "fostering", "foster", "fosters", "enhance", "enhancing", "enhances",
    "crucial", "paramount", "invaluable", "noteworthy", "groundbreaking",
    "transformative", "unparalleled", "elevate", "elevating",
    "harnessing", "leverage", "leveraging", "navigate", "navigating",
    "landscape", "ever-evolving", "evolving", "holistic", "robust",
    "streamline", "streamlining", "endeavor", "endeavour", "profound",
    "resonate", "resonates", "encompass", "encompassing", "unwavering",
    "indelible", "beacon", "symphony", "comprehensive", "furthermore",
    "moreover", "additionally", "notably", "intrinsically", "plethora",
    "myriad", "realms", "unlock", "unlocking", "empower", "empowering",
    # mid-2026 (Wikipedia lists for GPT-6 era)
    "quietly", "dependable", "universally", "prioritize", "multifaceted",
}
# Words that are AI-overused but also everyday technical English; reported
# separately so they don't swamp the score for engineering prose.
AI_VOCAB_TECH_AMBIG = {"robust", "leverage", "leveraging", "landscape",
                       "comprehensive", "enhance", "enhances", "enhancing",
                       "navigate", "navigating", "evolving", "streamline",
                       "streamlining", "crucial", "quietly", "dependable"}

PHRASES = {
    # puffery / undue significance (Wikipedia WP:AILEGACY, WP:AIPUFFERY)
    "puffery": [
        r"\b(?:stands|serves) as (?:a|an)\b", r"\bis a testament\b",
        r"\ba testament to\b", r"\b(?:plays?|played) a (?:crucial|pivotal|vital|key|significant) role\b",
        r"\b(?:crucial|pivotal|vital|key) role\b", r"\brich tapestry\b",
        r"\bindelible mark\b", r"\bdeeply rooted\b", r"\bevolving landscape\b",
        r"\bsetting the stage for\b", r"\bmarks? a (?:shift|turning point)\b",
        r"\breflects? (?:a )?broader\b", r"\bin the heart of\b", r"\bnestled\b",
        r"\bgame[- ]changer\b", r"\bparadigm shift\b", r"\bnew era\b",
        r"\bat the forefront\b", r"\bcutting[- ]edge\b", r"\bstate[- ]of[- ]the[- ]art\b",
    ],
    # copula avoidance (Wikipedia WP:AICOPULA; Geng & Trotta)
    "copula_avoid": [
        r"\b(?:serves|stands|functions|operates) as\b", r"\bboasts? (?:a|an)\b",
        r"\bfeatures (?:a|an)\b", r"\boffers (?:a|an)\b",
    ],
    # signposting / throat-clearing
    "signpost": [
        r"\blet'?s (?:dive|delve|break (?:it|this) down|take a (?:closer )?look|explore|unpack)\b",
        r"\bin this (?:post|article|guide|piece),? (?:we|I)(?:'ll| will)\b",
        r"\bhere'?s (?:what you need to know|the thing|why|how|the kicker|the catch|the twist)\b",
        r"\bthe (?:short|long) answer\b", r"\bbuckle up\b", r"\bdeep dive\b",
        r"\bwithout further ado\b", r"\bfirst things first\b",
    ],
    # "it's worth noting" family / filler emphasis
    "filler_emphasis": [
        r"\bit'?s (?:worth|important to) (?:noting|note|mentioning|remembering)\b",
        r"\bit is (?:worth|important to) (?:noting|note|mentioning)\b",
        r"\bworth noting\b", r"\bimportantly,", r"\bnotably,", r"\bcrucially,",
        r"\bat the end of the day\b", r"\bwhen it comes to\b",
        r"\bin today'?s (?:fast-paced|digital|ever-changing|world|landscape)\b",
        r"\bin an era (?:of|where)\b", r"\bthe reality is\b", r"\bthe truth is\b",
        r"\blet that sink in\b", r"\bmake no mistake\b",
    ],
    # recap / conclusion markers (checked again position-aware below)
    "recap_marker": [
        r"\bin (?:conclusion|summary)\b", r"\bto (?:sum|wrap) (?:it )?up\b",
        r"\bultimately,", r"\boverall,", r"\bthe (?:bottom line|key takeaway|takeaway)\b",
        r"\bkey takeaways\b", r"\bat its core\b",
    ],
    # hedging / false balance
    "hedge": [
        r"\b(?:may|might|could) potentially\b", r"\barguably\b",
        r"\bit (?:can|could) be argued\b", r"\bto some extent\b",
        r"\bin many (?:ways|cases)\b", r"\bgenerally speaking\b",
        r"\bwhile (?:it'?s|it is) true that\b", r"\bboth .{3,40} and .{3,40} have their (?:merits|place)\b",
        r"\bthere'?s no one-size-fits-all\b", r"\bit depends\b",
        r"\bstrikes? a balance\b", r"\bnuanced\b",
    ],
    # vague attribution (WP:AIWEASEL)
    "vague_attrib": [
        r"\b(?:experts|critics|observers|researchers|studies|many) (?:say|argue|suggest|believe|note|have noted|agree)\b",
        r"\bstudies (?:show|have shown)\b", r"\bsome (?:would|might) argue\b",
        r"\bwidely (?:regarded|considered|recognized)\b",
    ],
    # stakes inflation / hype
    "stakes": [
        r"\brevolutioni[sz]e\w*\b", r"\btransformative\b", r"\bsupercharg\w+\b",
        r"\bunlock(?:s|ing)? (?:the )?(?:full )?(?:potential|power)\b",
        r"\bfundamentally (?:changes?|reshap\w+|transform\w+)\b",
        r"\bchanges everything\b", r"\bthe future of\b", r"\bnever been more\b",
        r"\bmore (?:important|critical) than ever\b",
    ],
    # sycophancy and chatbot leakage
    "chatbot": [
        r"\bgreat question\b", r"\byou'?re (?:absolutely )?right\b", r"\bi hope this helps\b",
        r"\bcertainly!", r"\bof course!", r"\blet me know if\b", r"\bfeel free to\b",
        r"\bhappy to help\b", r"\bas an ai\b", r"\bwould you like (?:me )?to\b",
    ],
    # intensifier stacking
    "intensifier": [
        r"\b(?:incredibly|truly|deeply|profoundly|remarkably|exceptionally|undeniably|genuinely|absolutely)\b",
    ],
}

# Not-X-but-Y family. RE_NOT_BUT adapted from sam-paech/slop-score
# js/regexes-stage1.js; the rest are simplified ports. Used under the MIT licence:
#
# Copyright (c) 2025 Sam Paech
#
# Permission is hereby granted, free of charge, to any person obtaining a copy
# of this software and associated documentation files (the "Software"), to deal
# in the Software without restriction, including without limitation the rights
# to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
# copies of the Software, and to permit persons to whom the Software is
# furnished to do so, subject to the following conditions:
#
# The above copyright notice and this permission notice shall be included in all
# copies or substantial portions of the Software.
#
# THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
# IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
# FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
# AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
# LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
# OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
# SOFTWARE.
BE_NEG = r"(?:is\s+not|are\s+not|was\s+not|were\s+not|isn't|aren't|wasn't|weren't)"
PRON = r"(?:it|they|this|that)"
NOT_X_BUT_Y = {
    "not_but": re.compile(
        r"\b(?:" + BE_NEG + r"|not(?!\s+(?:that|only)\b))\s+(?:(?!\bbut\b|[.?!]).){1,100}?[,;:]\s*but\s+"
        r"(?!when\b|while\b|which\b|who\b|where\b|if\b|that\b|as\b|because\b|although\b|though\b|until\b|unless\b|"
        r"here\b|there\b|then\b|my\b|we\b|I\b|you\b|it\s+seems\b|anything\b)", re.I),
    "not_just_but": re.compile(r"\bnot (?:just|only|merely|simply)\b[^.?!]{1,120}?\bbut(?: also)?\b", re.I),
    "not_dash": re.compile(r"\b(?:\w+n't|not)\s+(?:just\s+|only\s+|merely\s+)?[^.?!]{1,160}?\s*[—–]\s*" + PRON + r"(?:'s|'re|\s+(?:is|are|was|were))\b", re.I),
    "isnt_its": re.compile(r"(?:^|(?<=[.?!]\s))[^.?!]{0,160}?\b(?:" + BE_NEG + r"|isn't|it's not|that's not|they're not)\b[^.?!]{0,160}[.;:]\s*(?:it|that|this|they)(?:'s|'re|\s+is|\s+are|\s+was|\s+were)\b(?!\s+not)", re.I),
    "neither_nor": re.compile(r"\bneither\b[^.?!]{1,60}?\bnor\b", re.I),
    "isnt_about": re.compile(r"\b(?:isn't|is not|wasn't|was not|it's not|this isn't)\s+(?:really\s+)?about\b", re.I),
    "rather_than": re.compile(r"\brather than\b", re.I),
    "no_longer": re.compile(r"\bno longer\b[^.;:?!]{0,160}[.;:?!]\s*(?:it|they|this|that)\s+(?:is|are|was|were)\b", re.I),
    "not_because": re.compile(r"\bnot because\b[^.?!]{1,120}?\bbut because\b", re.I),
}

# -------------------------------------------------------------- text cleanup
def clean_mdx(raw):
    t = raw
    t = re.sub(r"\A---\n.*?\n---\n", "", t, flags=re.S)           # frontmatter
    t = re.sub(r"```.*?```", "", t, flags=re.S)                   # fenced code
    t = re.sub(r"^\s*(?:import|export) .*$", "", t, flags=re.M)    # mdx imports
    t = re.sub(r"<[A-Z][^>]*/>", "", t)                            # self-closing JSX
    t = re.sub(r"</?[A-Za-z][^>]*>", "", t)                        # other tags
    t = re.sub(r"`[^`]*`", "CODE", t)                              # inline code
    t = re.sub(r"!\[[^\]]*\]\([^)]*\)", "", t)                    # images
    t = re.sub(r"\[([^\]]*)\]\([^)]*\)", r"\1", t)                # links -> text
    return t

def split_blocks(t):
    """Return (headers, list_items, paragraphs) from markdown-ish text."""
    headers, items, paras = [], [], []
    for block in re.split(r"\n\s*\n", t):
        lines = [l for l in block.split("\n") if l.strip()]
        if not lines:
            continue
        prose = []
        for l in lines:
            if re.match(r"^\s*#{1,6}\s", l):
                headers.append(re.sub(r"^\s*#+\s*", "", l).strip())
            elif re.match(r"^\s*(?:[-*+]|\d+[.)])\s+", l):
                items.append(re.sub(r"^\s*(?:[-*+]|\d+[.)])\s+", "", l).strip())
            elif l.strip().startswith(">") or l.strip().startswith("|"):
                continue
            else:
                prose.append(l.strip())
        if prose:
            paras.append(" ".join(prose))
    return headers, items, paras

ABBR = r"(?:e\.g|i\.e|etc|vs|Dr|Mr|Mrs|Ms|St|approx|cf)\."
def sentences(p):
    p = re.sub(ABBR, lambda m: m.group(0).replace(".", "<DOT>"), p)
    parts = re.split(r"(?<=[.!?])[\"'”’)]*\s+(?=[\"'“‘(]*[A-Z0-9])", p)
    return [s.replace("<DOT>", ".").strip() for s in parts if s.strip()]

WORD = re.compile(r"[A-Za-z][A-Za-z'\-]*")
def words(s):
    return WORD.findall(s)

def mattr(tokens, w=100):
    """Moving-average type-token ratio; window 100 because blog posts are short."""
    toks = [t.lower() for t in tokens]
    if len(toks) < w:
        return len(set(toks)) / max(1, len(toks))
    c = Counter(toks[:w]); vals = [len(c) / w]
    for i in range(w, len(toks)):
        c[toks[i]] += 1; c[toks[i - w]] -= 1
        if c[toks[i - w]] == 0:
            del c[toks[i - w]]
        vals.append(len(c) / w)
    return statistics.mean(vals)

def cv(xs):
    return statistics.pstdev(xs) / statistics.mean(xs) if len(xs) > 1 and statistics.mean(xs) else 0.0

# ------------------------------------------------------------------ analysis
def analyse(raw, name="doc"):
    t = clean_mdx(raw)
    headers, items, paras = split_blocks(t)
    prose = "\n\n".join(paras)
    allprose = prose + "\n\n" + "\n".join(items)
    sents = [s for p in paras for s in sentences(p)]
    toks = words(allprose)
    n = max(1, len(toks))
    per1k = lambda k: round(1000 * k / n, 2)
    hits = {}

    def record(key, m, src):
        a, b = max(0, m.start() - 40), min(len(src), m.end() + 40)
        hits.setdefault(key, []).append(src[a:b].replace("\n", " "))

    f = {"words": len(toks), "sentences": len(sents), "paragraphs": len(paras)}

    # lexical
    low = [w.lower() for w in toks]
    vocab_hits = [w for w in low if w in AI_VOCAB]
    f["ai_vocab_per1k"] = per1k(len(vocab_hits))
    f["ai_vocab_strict_per1k"] = per1k(sum(1 for w in vocab_hits if w not in AI_VOCAB_TECH_AMBIG))
    f["ai_vocab_types"] = dict(Counter(vocab_hits).most_common(8))
    for key, pats in PHRASES.items():
        k = 0
        for p in pats:
            for m in re.finditer(p, allprose, re.I):
                k += 1; record(key, m, allprose)
        f[key + "_per1k"] = per1k(k)

    # syntactic
    em = allprose.count("—") + len(re.findall(r"\s--\s", allprose))
    f["em_dash_per1k"] = per1k(em)
    f["spaced_em_dash_share"] = round(len(re.findall(r"\s—\s", allprose)) / em, 2) if em else 0.0
    spans = []
    for key, rx in NOT_X_BUT_Y.items():
        k = 0
        for m in rx.finditer(prose):
            k += 1; record("nxby:" + key, m, prose)
            if key != "rather_than":
                spans.append((m.start(), m.end()))
        f["nxby_" + key + "_per1k"] = per1k(k)
    # composite: overlapping matches from different sub-patterns count once
    merged = []
    for a, b in sorted(spans):
        if merged and a <= merged[-1][1]:
            merged[-1][1] = max(merged[-1][1], b)
        else:
            merged.append([a, b])
    f["not_x_but_y_per1k"] = per1k(len(merged))
    # tricolon: "A, B, and C" / "A, B and C" with short items (<=4 words each)
    tri = re.compile(r"\b(\w+(?: \w+){0,3}), (\w+(?: \w+){0,3}),? (?:and|or) (\w+(?: \w+){0,3})\b")
    k = 0
    for s in sents:
        for m in tri.finditer(s):
            k += 1; record("tricolon", m, s)
    f["tricolon_per1k"] = per1k(k)
    # adjective/abstract-noun triads at sentence end ("clear, concise, and actionable.")
    # trailing participial clause: ", highlighting/ensuring/reflecting ..." (Reinhart: 2-5x human rate)
    trail = re.compile(r",\s+(?:\w+ly\s+)?(\w+ing)\b(?:(?![.!?]).)*[.!?]?$")
    opener = re.compile(r"^(?:[A-Z]\w+ing|Having \w+|By \w+ing)\b[^,]{0,80},")
    kt = ko = 0
    for s in sents:
        m = trail.search(s)
        if m and m.group(1).lower() not in {"thing", "something", "nothing", "anything", "everything", "morning", "evening", "string", "during", "king", "bring", "spring", "ceiling"}:
            kt += 1; record("trailing_participle", m, s)
        m = opener.search(s)
        if m:
            ko += 1; record("participial_opener", m, s)
    f["trailing_participle_per1k"] = per1k(kt)
    f["participial_opener_per1k"] = per1k(ko)
    # colon/question reveal: "The result? X." / "The catch: ..."
    k = 0
    for m in re.finditer(r"(?:^|(?<=[.!?]\s))(?:The|And the|So the|Here'?s the)? ?\w+(?: \w+)?\?\s+[A-Z]", prose):
        k += 1; record("question_reveal", m, prose)
    f["question_reveal_per1k"] = per1k(k)

    # discourse: sentence-initial transitions, sentence openers repetition
    trans = re.compile(r"^(?:Additionally|Moreover|Furthermore|However|Notably|Importantly|Ultimately|Overall|Consequently|In addition|That said|Indeed|Crucially|Interestingly)\b")
    f["initial_transition_per1k"] = per1k(sum(1 for s in sents if trans.match(s)))
    first = Counter(" ".join(words(s)[:1]).lower() for s in sents if words(s))
    f["top_opener_share"] = round(first.most_common(1)[0][1] / len(sents), 3) if sents else 0.0
    # recap ending: last paragraph has a recap marker or restates the title
    last = paras[-1] if paras else ""
    # kicker ending: contrast / reframe aphorism in the final paragraph
    f["kicker_contrast_ending"] = int(any(rx.search(last) for k, rx in NOT_X_BUT_Y.items() if k != "rather_than"))
    f["recap_ending"] = int(bool(re.search(r"\b(?:in (?:conclusion|summary)|ultimately|overall|the bottom line|takeaway|to sum up|at the end of the day|so,? (?:next time|the lesson))\b", last, re.I)))

    # structural
    sl = [len(words(s)) for s in sents if words(s)]
    pl = [len(sentences(p)) for p in paras]
    pw = [len(words(p)) for p in paras]
    f["sent_len_mean"] = round(statistics.mean(sl), 1) if sl else 0
    f["sent_len_sd"] = round(statistics.pstdev(sl), 1) if len(sl) > 1 else 0
    f["sent_len_cv"] = round(cv(sl), 3)                      # burstiness proxy
    f["short_sent_share"] = round(sum(1 for x in sl if x <= 6) / len(sl), 3) if sl else 0
    f["long_sent_share"] = round(sum(1 for x in sl if x >= 35) / len(sl), 3) if sl else 0
    # sentence lengths clamped to an 8-20 band (Wikipedia: mid-2026 GPT-6 tell)
    f["sent_in_8_20_share"] = round(sum(1 for x in sl if 8 <= x <= 20) / len(sl), 3) if sl else 0
    f["para_words_cv"] = round(cv(pw), 3)
    f["one_sentence_para_share"] = round(sum(1 for x in pl if x == 1) / len(pl), 3) if pl else 0
    f["headers_per1k"] = per1k(len(headers))
    f["title_case_header_share"] = round(sum(1 for h in headers if len(h.split()) >= 3 and all(w[0].isupper() for w in h.split() if len(w) > 3)) / len(headers), 2) if headers else 0
    f["list_item_share"] = round(len(items) / max(1, len(items) + len(paras)), 3)
    f["bold_lead_items"] = sum(1 for i in items if re.match(r"^\*\*[^*]+(?::\*\*|\*\*\s*[:—-])", i))
    f["bold_per1k"] = per1k(len(re.findall(r"\*\*[^*]+\*\*", allprose)))
    f["emoji"] = len(re.findall("[\U0001F300-\U0001FAFF✅✨❌⚠]", allprose))
    f["mattr100"] = round(mattr(toks), 3)
    f["exclaim_per1k"] = per1k(allprose.count("!"))
    f["you_per1k"] = per1k(sum(1 for w in low if w in {"you", "your", "you're", "yourself"}))
    f["i_per1k"] = per1k(sum(1 for w in low if w in {"i", "i'm", "i've", "i'd", "my", "me"}))
    # specificity proxy: digits and proper-noun-ish tokens mid-sentence (human detail)
    f["numbers_per1k"] = per1k(len(re.findall(r"\b\d[\d.,%]*\b", allprose)))
    return f, hits

COLS = ["words", "ai_vocab_per1k", "ai_vocab_strict_per1k", "puffery_per1k", "copula_avoid_per1k",
        "signpost_per1k", "filler_emphasis_per1k", "hedge_per1k", "stakes_per1k", "intensifier_per1k",
        "em_dash_per1k", "not_x_but_y_per1k", "nxby_rather_than_per1k", "tricolon_per1k",
        "trailing_participle_per1k", "participial_opener_per1k", "question_reveal_per1k",
        "initial_transition_per1k", "recap_ending", "kicker_contrast_ending", "sent_len_mean", "sent_len_cv", "short_sent_share",
        "sent_in_8_20_share", "para_words_cv", "one_sentence_para_share", "headers_per1k", "list_item_share",
        "bold_lead_items", "mattr100", "i_per1k", "you_per1k", "numbers_per1k"]

def main(argv):
    show_hits = "--hits" in argv
    as_json = "--json" in argv
    files = [a for a in argv if not a.startswith("--")]
    results = {}
    for fn in files:
        raw = open(fn, encoding="utf-8", errors="replace").read()
        f, h = analyse(raw, fn)
        results[fn.rsplit("/", 1)[-1]] = {"features": f, "hits": h}
    if as_json:
        print(json.dumps(results, indent=1)); return
    names = list(results)
    w = max(len(c) for c in COLS)
    print(" " * w + "  " + "  ".join(f"{n[:14]:>14}" for n in names))
    for c in COLS:
        print(f"{c:<{w}}  " + "  ".join(f"{results[n]['features'].get(c, ''):>14}" for n in names))
    if show_hits:
        for n in names:
            print(f"\n=== {n}  vocab={results[n]['features']['ai_vocab_types']}")
            for k, v in results[n]["hits"].items():
                if k in ("intensifier",):
                    continue
                print(f"  [{k}] x{len(v)}")
                for s in v[:6]:
                    print(f"      ...{s}...")

if __name__ == "__main__":
    main(sys.argv[1:])
