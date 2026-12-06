# Roadmap

1. Detector fixes: prefixless key false positives (model names), mask false positives ("users..."), over-expanded
   rows when only one key exists, account detection by username as well as email.
2. More sites, plus a one-time "log in to these consoles" checklist.
3. Self-healing on step failure, with canary runs that stop before create.
4. Watcher: diff a known keys page against the last visit; log hand-made changes and offer to save a hand-made key.
5. Docs-first learning from `llms.txt` / auth docs, confirmed in the browser.
6. Creating a key on a new site needs the human's one-tap approval the first time per site; reuse can be automatic.
7. Before anyone else uses it: Chrome Web Store review (host permissions stay `<all_urls>`; installing is the
   consent, see `docs/open-questions.md`), and the `keystand-recipes` Pages repo and CI secrets
   (`docs/recipe-system-plan.md` E).
8. Recipe lookup: demand (miss lookups) and breakage (failure re-checks with step and kind) from requests the
   product makes anyway, no telemetry ([recipe-lookup.md](recipe-lookup.md)).
9. Several machines: the key's facts travel with it in the vault, every rotate or revoke updates every vault, and
   `list`/`check` work on machines without a browser ([multi-machine.md](multi-machine.md)). Moving secrets between
   machines stays the vault's job.
10. Agent sign-in without passwords: provider SSO, email codes, Chrome-filled forms; new consent, terms, passkeys and
    2FA apps stay human ([agent-sign-in.md](agent-sign-in.md)). After the Deno switch.
