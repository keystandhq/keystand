# Roadmap

1. Detector fixes: prefixless key false positives (model names), mask false positives ("users..."), over-expanded
   rows when only one key exists, account detection by username as well as email.
2. More sites, plus a one-time "log in to these consoles" checklist.
3. Self-healing on step failure, with canary runs that stop before create.
4. Watcher: diff a known keys page against the last visit; log hand-made changes and offer to save a hand-made key.
5. Docs-first learning from `llms.txt` / auth docs, confirmed in the browser.
6. Creating a key on a new site needs the human's one-tap approval the first time per site; reuse can be automatic.
7. Before anyone else uses it: per-site host permissions instead of `<all_urls>`, a per-site "allow agent"
   approval, Chrome Web Store review, and the real feed signing key, `keystand-recipes` Pages repo and CI secrets
   (`docs/recipe-system-plan.md` E).
