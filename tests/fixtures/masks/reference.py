"""Reference implementation for docs/research/key-masks.md (research code, not shipped): parse a masked display, fit a value,
compute visible bits, grade. Validates tests/fixtures/masks/*.json. Run: python3 -I tests/fixtures/masks/reference.py tests/fixtures/masks"""
import json, math, re, sys, unicodedata

MASK_CH = "*•·●∙◦⋅"            # single-char mask glyphs
ELL = "…"
ZW = re.compile("[​-‍⁠﻿­]")
MASK_RUN = re.compile(r"\s*(?:[%s]|%s|\.{3,})+\s*" % (re.escape(MASK_CH), ELL))
ALPHA = {"hex": "0123456789abcdef", "HEX": "0123456789ABCDEF", "hexmixed": "0123456789abcdefABCDEF",
         "base62": "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
         "base64url": "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-_",
         "base64": "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz+/",
         "alpha": "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz",
         "lower36": "0123456789abcdefghijklmnopqrstuvwxyz",
         "upper32": "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", "digits": "0123456789"}
FILL = {"hex": "feedface0", "HEX": "FEEDFACE0", "hexmixed": "feedface0", "alpha": "fakefake",
        "upper32": "FAKE2FAKE7", "digits": "0123456789", "lower36": "fake0", "base62": "fake0",
        "base64url": "fake0", "base64": "fake0"}


def expand(spec, kt):
    """Value spec {prefix?, head, tail, len, fill?, mid?} -> an obviously fake value (never stored literally)."""
    p = spec.get("prefix", kt["prefixes"][0] if kt.get("prefixes") else "")
    head, tail, mid = spec.get("head", ""), spec.get("tail", ""), spec.get("mid", "")
    fill = spec.get("fill") or FILL[kt["alphabet"]]
    n = spec["len"] - len(p) - len(head) - len(tail) - len(mid)
    assert n >= 0, spec
    body = (fill * 40)[:n]
    if mid:   # a fixed inner marker at spec["midAt"] chars after the prefix+head
        at = spec.get("midAt", n // 2)
        body = body[:at] + mid + body[at:]
    return p + head + body + tail


def bits_per_char(kt, folded):
    a = ALPHA[kt["alphabet"]]
    if folded:
        a = set(c.lower() for c in a)
    return math.log2(len(a))


def parse(display, kt):
    """-> dict(kind, shape, prefix, head, tail, segments, maskChar, maskLen, bits, ...)."""
    s = ZW.sub("", unicodedata.normalize("NFC", display)).strip()
    folded = bool(kt.get("display", {}).get("caseFolded"))
    if kt.get("idRegex") and re.fullmatch(kt["idRegex"], s):           # a public id that is part of the value
        return {"kind": "mask", "shape": "ID_VISIBLE", "siteKeyId": s, "bits": None}
    if kt.get("regex") and re.fullmatch(kt["regex"], s):
        return {"kind": "full-value", "shape": "FULL_VALUE"}            # never store; the page leaked the key
    xs = kt.get("display", {}).get("xIsMask")
    work = re.sub(r"[xX]{3,}", lambda m: "*" * len(m.group()), s) if xs else s
    runs = list(MASK_RUN.finditer(work))
    if not runs:
        lt = re.fullmatch(r"(?P<label>.+?)\s*\((?P<tail>[^()\s]{2,8})\)", s)
        if lt and kt.get("display", {}).get("shape") == "LABEL_PLUS_TAIL":
            t = lt.group("tail")
            return {"kind": "mask", "shape": "LABEL_PLUS_TAIL", "label": lt.group("label"), "prefix": "",
                    "head": "", "tail": t, "segments": ["", t], "maskChar": None, "maskLen": None,
                    "bits": round(len(t) * bits_per_char(kt, folded), 1)}
        return {"kind": "not-a-mask", "shape": "NAME_ONLY"}
    segs, last = [], 0
    for m in runs:
        segs.append(work[last:m.start()]); last = m.end()
    segs.append(work[last:])
    if any(re.search(r"\s", x) for x in segs):
        return {"kind": "not-a-mask", "shape": None, "why": "whitespace inside visible text (truncated label?)"}
    glyphs = re.sub(r"\s", "", runs[0].group())
    mask_char = "..." if glyphs.startswith("...") else glyphs[0]
    mask_len = len(glyphs) if mask_char not in ("...", ELL) else None
    left, right = segs[0], segs[-1]
    cmp = (lambda a: a.lower()) if folded else (lambda a: a)
    prefix = ""
    for p in sorted(kt.get("prefixes", []), key=len, reverse=True):
        if cmp(left).startswith(cmp(p)):
            prefix = left[:len(p)]; break
    else:
        # a display that cuts inside the prefix ("sk-…" for sk-proj-): all of it is prefix, 0 bits
        if any(cmp(p).startswith(cmp(left)) for p in kt.get("prefixes", [])) and left:
            prefix = left
    if kt.get("prefixes") and left and not prefix:
        return {"kind": "not-a-mask", "shape": None, "why": "visible start is not this key type's prefix"}
    head = left[len(prefix):]
    allowed = set(ALPHA[kt["alphabet"]]) | set(kt.get("structural", ""))
    if folded:
        allowed |= {c.lower() for c in allowed} | {c.upper() for c in allowed}
    vis = head + "".join(segs[1:])
    if any(c not in allowed for c in vis):
        return {"kind": "not-a-mask", "shape": None, "why": "visible characters outside the key alphabet"}
    fixed = kt.get("fixedTail", "")   # constant trailing chars carry no bits (e.g. Anthropic 'AA')
    overlap = next((k for k in range(min(len(fixed), len(right)), 0, -1) if right.endswith(fixed[-k:])), 0)
    alpha = ALPHA[kt["alphabet"]]
    rnd = lambda x: sum(1 for c in x if c in alpha or (folded and (c.lower() in alpha or c.upper() in alpha)))
    mids = "".join(segs[1:-1])
    bpc = bits_per_char(kt, folded)
    ta = kt.get("tailAlphabet")         # e.g. Cloudflare: the last 8 chars are a hex checksum
    tail_rnd = right[:len(right) - overlap]
    if ta:
        k = min(ta["chars"], len(tail_rnd))
        tail_bits = rnd(tail_rnd[:len(tail_rnd) - k]) * bpc + k * math.log2(len(ALPHA[ta["alphabet"]]))
    else:
        tail_bits = rnd(tail_rnd) * bpc
    nbits = (rnd(head) + rnd(mids)) * bpc + tail_bits
    if len(segs) > 2:
        shape = "MULTI"
    elif not head and not right:
        shape = "PREFIX_ONLY"
    elif head and right:
        shape = "HEAD_TAIL"
    elif head:
        shape = "PREFIX_HEAD" if prefix else "HEAD"
    else:
        shape = "PREFIX_TAIL" if prefix else "TAIL"
    return {"kind": "mask", "shape": shape, "prefix": prefix, "head": head, "tail": right, "segments": segs,
            "maskChar": mask_char, "maskLen": mask_len,
            "maskLenMeaningful": bool(kt.get("display", {}).get("maskCountExact")), "caseFolded": folded,
            "bits": round(nbits, 1)}


def fits(value, pr, kt):
    if kt.get("regex") and not re.fullmatch(kt["regex"], value):
        return False
    if pr["kind"] != "mask":
        return False
    if pr["shape"] == "ID_VISIBLE":
        return kt.get("idFromValue") is not None and re.match(kt["idFromValue"], value).group(1) == pr["siteKeyId"]
    f = (lambda a: a.lower()) if pr.get("caseFolded") else (lambda a: a)
    if kt.get("display", {}).get("of") == "id":     # the page masks the key's id part, not the whole value
        value = re.match(kt["idFromValue"], value).group(1)
    v, segs = f(value), [f(x) for x in pr["segments"]]
    if pr["shape"] == "LABEL_PLUS_TAIL":
        return v.endswith(segs[-1])
    gap = ".{%d}" % pr["maskLen"] if pr.get("maskLenMeaningful") and pr.get("maskLen") else ".+"
    return re.fullmatch(gap.join(re.escape(x) for x in segs), v, re.S) is not None


def grade(n_cand, m_rows, fit_matrix, bits, hard_conflict=False, soft_conflict=False, exact=False):
    """fit_matrix[i][j]: candidate i fits row j. Returns grade for candidate 0 vs its row."""
    if exact:
        return "EXACT"
    F = lambda i, j: i < len(fit_matrix) and j < len(fit_matrix[i]) and bool(fit_matrix[i][j])   # absent = no fit
    rows = [j for j in range(m_rows) if F(0, j)]
    if not rows:
        return "NONE"
    if len(rows) > 1:
        return "AMBIGUOUS"
    j = rows[0]
    if sum(1 for i in range(n_cand) if F(i, j)) > 1:
        return "AMBIGUOUS"
    if hard_conflict:
        return "CONFLICT"
    fp = n_cand * m_rows * 2 ** -bits
    if bits >= 20 and fp <= 1e-4:
        return "PROBABLE" if soft_conflict else "STRONG"
    return "PROBABLE"


if __name__ == "__main__":
    d = sys.argv[1]
    cat = {k["id"]: k for k in json.load(open(f"{d}/patterns.seed.json"))["keyTypes"]}
    bad = 0
    for kt in cat.values():
        for ex in kt.get("selfTest", {}).get("matches", []):
            v = expand(ex, kt)
            if not re.fullmatch(kt["regex"], v):
                print("SELFTEST regex miss", kt["id"], len(v)); bad += 1
    vec = json.load(open(f"{d}/vectors.json"))
    for t in vec["vectors"]:
        kt = dict(cat[t["keyType"]])
        if t.get("displayOverride"):
            kt["display"] = {**kt.get("display", {}), **t["displayOverride"]}
        disp = t["display"] if "display" in t else expand(t["displaySpec"], kt)
        pr = parse(disp, kt)
        for k, want in t["expect"].items():
            if pr.get(k) != want:
                print("PARSE", t["id"], k, "got", pr.get(k), "want", want); bad += 1
        for spec in t.get("fits", []):
            v = expand(spec, kt)
            if not fits(v, pr, kt):
                print("SHOULD FIT", t["id"], spec, re.fullmatch(kt["regex"], v) is not None); bad += 1
        for spec in t.get("misfits", []):
            v = expand(spec, cat.get(spec.get("keyType", t["keyType"])))
            if fits(v, pr, kt):
                print("SHOULD NOT FIT", t["id"], spec); bad += 1
    for g in vec.get("grading", []):
        got = grade(g["n"], g["m"], g["fit"], g["bits"], g.get("hardConflict", False), g.get("softConflict", False), g.get("exact", False))
        if got != g["want"]:
            print("GRADE", g["id"], got, g["want"]); bad += 1
    print("failures:", bad, "vectors:", len(vec["vectors"]), "keyTypes:", len(cat))
    sys.exit(1 if bad else 0)
