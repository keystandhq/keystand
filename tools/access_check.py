#!/usr/bin/env python3
"""Validate sites/access.json (docs/access.md): shape, vocabulary and the evidence rules.

Stdlib only. Exit 0 when valid, 1 with one line per problem otherwise.
  python3 tools/access_check.py [path]      default: sites/access.json
"""
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent

END_TO_END = {"yes", "after-setup", "no"}
METHODS = {"google", "github", "microsoft", "email-code", "magic-link", "password", "sso-enterprise"}
BLOCKERS = {
    "password-only", "captcha", "phone", "payment", "paid-plan", "signups-closed", "account-link-password",
    "cluster-or-project", "popup", "invite-only", "region", "manual-review", "passkey",
}
CHECK_BY = {"public-page", "docs", "live-run", "second-check"}
SITE_KEYS = {"endToEnd", "signIn", "signUp", "blockers", "humanSteps", "checked"}
CHECK_KEYS = {"by", "date", "result"}
SITE_RE = re.compile(r"^[a-z0-9][a-z0-9-]{0,40}$")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
# Blockers that need three independent checks that agree (public-page, docs, second-check).
TRIPLE = {"password-only"}
NO_PERSONAL = [
    (re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}"), "an email address"),
    (re.compile(r"\b(sk|pk|rk|gsk|hf|r8|fc|tvly|sbp|napi|re|vcp|e2b|oak|rlwy)[-_][A-Za-z0-9]{12,}"), "a key-like string"),
]


def check(doc):
    errs = []
    if not isinstance(doc, dict) or set(doc) != {"version", "sites"}:
        return ["top level must be exactly {version, sites}"]
    if doc["version"] != 1:
        errs.append("version must be 1")
    sites = doc["sites"]
    if not isinstance(sites, dict) or not sites:
        return errs + ["sites must be a non-empty object"]
    for name, s in sites.items():
        p = f"{name}:"
        if not SITE_RE.match(name):
            errs.append(f"{p} site name must be lowercase letters, digits and dashes")
        if not isinstance(s, dict):
            errs.append(f"{p} must be an object")
            continue
        if set(s) != SITE_KEYS:
            missing, extra = SITE_KEYS - set(s), set(s) - SITE_KEYS
            errs.append(f"{p} keys must be {sorted(SITE_KEYS)} (missing {sorted(missing)}, extra {sorted(extra)})")
            continue
        if s["endToEnd"] not in END_TO_END:
            errs.append(f"{p} endToEnd must be one of {sorted(END_TO_END)}")
        for field, vocab in (("signIn", METHODS), ("signUp", METHODS), ("blockers", BLOCKERS)):
            v = s[field]
            if not isinstance(v, list) or not all(isinstance(x, str) for x in v):
                errs.append(f"{p} {field} must be a list of strings")
                continue
            bad = [x for x in v if x not in vocab]
            if bad:
                errs.append(f"{p} {field} has unknown values {bad}")
            if len(set(v)) != len(v):
                errs.append(f"{p} {field} has duplicates")
        hs = s["humanSteps"]
        if not isinstance(hs, list) or not all(isinstance(x, str) and x.strip() and len(x) <= 200 for x in hs):
            errs.append(f"{p} humanSteps must be a list of non-empty strings of at most 200 characters")
            hs = []
        ch = s["checked"]
        if not isinstance(ch, list) or not ch:
            errs.append(f"{p} checked must be a non-empty list")
            ch = []
        for i, c in enumerate(ch):
            if not isinstance(c, dict) or set(c) != CHECK_KEYS:
                errs.append(f"{p} checked[{i}] keys must be {sorted(CHECK_KEYS)}")
                continue
            if c["by"] not in CHECK_BY:
                errs.append(f"{p} checked[{i}].by must be one of {sorted(CHECK_BY)}")
            if not isinstance(c["date"], str) or not DATE_RE.match(c["date"]):
                errs.append(f"{p} checked[{i}].date must be YYYY-MM-DD")
            if not isinstance(c["result"], str) or not c["result"].strip() or len(c["result"]) > 400 or "\n" in c["result"]:
                errs.append(f"{p} checked[{i}].result must be one line of at most 400 characters")
        e2e, blockers = s["endToEnd"], set(s["blockers"]) if isinstance(s["blockers"], list) else set()
        # Consistency between the fields.
        if e2e == "yes" and (hs or blockers):
            errs.append(f"{p} endToEnd 'yes' means no humanSteps and no blockers")
        if e2e in ("after-setup", "no") and not hs:
            errs.append(f"{p} endToEnd '{e2e}' needs humanSteps (what the human must do, or why it can't be done)")
        if "password-only" in blockers:
            bad = [m for m in s["signIn"] + s["signUp"] if m not in ("password", "sso-enterprise")]
            if bad:
                errs.append(f"{p} password-only but signIn/signUp list {bad}")
            if e2e == "yes":
                errs.append(f"{p} password-only can't be endToEnd 'yes'")
        if "signups-closed" in blockers and s["signUp"]:
            errs.append(f"{p} signups-closed but signUp lists methods")
        by = {c.get("by") for c in ch if isinstance(c, dict)}
        for b in TRIPLE & blockers:
            need = {"public-page", "docs", "second-check"} - by
            if need:
                errs.append(f"{p} {b} needs the three independent checks; missing {sorted(need)}")
        for b in ("signups-closed", "captcha"):
            if b in blockers and not by & {"public-page", "live-run"}:
                errs.append(f"{p} {b} needs a public-page or live-run check that saw it")
        text = json.dumps(s)
        for rx, what in NO_PERSONAL:
            if rx.search(text):
                errs.append(f"{p} contains {what}; no personal data or key fragments in this file")
    return errs


def main(argv):
    path = Path(argv[1]) if len(argv) > 1 else ROOT / "sites" / "access.json"
    try:
        doc = json.loads(path.read_text())
    except (OSError, ValueError) as e:
        print(f"access: can't read {path.name}: {e}")
        return 1
    errs = check(doc)
    # Every site in the domain registry has a row.
    reg = ROOT / "sites" / "registry.json"
    if len(argv) <= 1 and reg.exists() and isinstance(doc, dict) and isinstance(doc.get("sites"), dict):
        missing = sorted(set(json.loads(reg.read_text()).get("sites", {})) - set(doc["sites"]))
        if missing:
            errs.append(f"registry sites without an access row: {missing}")
    for e in errs:
        print(f"access: {e}")
    if not errs:
        n = len(doc["sites"])
        counts = {k: sum(1 for s in doc["sites"].values() if s["endToEnd"] == k) for k in ("yes", "after-setup", "no")}
        print(f"access: {n} sites valid ({counts['yes']} yes, {counts['after-setup']} after-setup, {counts['no']} no)")
    return 1 if errs else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
