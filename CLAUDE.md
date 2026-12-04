# KeyGal: instructions for AI assistants

## Vision

**"Get your keys in one tap."**

(The idea behind it: stay logged in, and your agents get their own API keys.)

Every agent setup hits the same chore for every service: sign up, find developer settings, create a key, copy it, paste it into the agent's config, then lose track of it forever. KeyGal removes the human from that loop.

- The human's only job is to **stay logged in** to the websites they use, and to approve anything sensitive.
- When an agent needs a key, KeyGal uses the human's **already-logged-in browser** to go to the site's dashboard, create the key and deliver it, without the agent ever seeing it.
- KeyGal **learns each site's flow once** (an agent explores it, or a human demonstrates it) and saves it as a recipe. Recipes contain no secrets, so they can be **shared**. Every user who teaches a site extends coverage for everyone.
- KeyGal **remembers every key it made**: which site, which account, and which row on the site's key page. It can **reuse** working keys instead of minting new ones, and **revoke** them on the site itself.

### What KeyGal is (and isn't)

- **It is the key *getter* and *lifecycle tracker* for dashboard-only sites.** Nobody else does this.
  - AgentKeys makes *new* agent accounts with hand-written scripts.
  - authsome, 1Password, Doppler and OneCLI/TwoCLI only store keys you already have.
  - See `research.md`.
- **It is not a password manager or a gateway.** Storage and injection belong to whatever the user already uses: `.env`, macOS Keychain, authsome (MIT, local) or TwoCLI (multi-agent gateway). KeyGal *delivers into* them.
- **OAuth/sign-in-only sites (e.g. Mobbin) are not KeyGal's core.** Existing tools (authsome, mcp-remote) already handle OAuth refresh. KeyGal may track those connections and disconnect them, but it shouldn't rebuild token refresh.

### The moat

1. **Breadth:** a recipe library for long-tail sites that vendors and big players won't cover.
   - **Decision (2026-12-03): first-party recipes only.** Recipes are learned and maintained by *our own* agent swarm, then published signed and pulled one-way by every KeyGal. **No crowd-submitted recipes**, because a shared recipe runs inside strangers' logged-in browsers and poisoning would be a serious risk.
   - Users can still teach sites for their own private use; nothing flows back.
   - Implications:
     - The swarm needs its own accounts on every site (some paid), which is the real cost of breadth.
     - Freshness comes from our own canary runs (stop before create), plus an optional anonymous "recipe X failed" signal from users.
     - Sites needing approval, region, enterprise or phone verification stay out of reach of the swarm; users' private recipes cover those.
2. **Recipes that stay current:** self-healing. When a step fails, the agent re-explores, finishes the job and saves a new recipe version, with canary checks that stop before the final create. This is the same skill as the sibling idea `api-breakage-fixer` (in `personal/solo-ideas`).

### Known threats (keep in mind when choosing what to build)

- Vendors shipping OAuth MCP or agent self-signup shrinks the gap.
- Claude in Chrome + 1Password could make "go get a key" a prompt. The clicking is commoditised; the recipes, the ledger and safe revoke are not.
- Vendors may add re-authentication before key creation (cf. the Alice.io PoC).
- **Logins, not learning, are the bottleneck:** many sites have a separate developer-console login (Virlo, LTX).

## How it works

```
agent ──`keygal get virlo`──▶ helper (127.0.0.1:8799) ◀──long-poll── Chrome extension (user's logged-in browser)
            │                     │                                  replays recipe / drive commands
            │                     ├─ ~/.keygal/ledger.json   (metadata only: no secrets, no file paths)
            │                     ├─ ~/.keygal/recipes/       (user's recipes; repo recipes/ = shared library)
            │                     └─ macOS Keychain, service "keygal", account "<site>:<id>"   (the secrets)
            ▼
   .env in the project (chmod 600, auto-added to .gitignore); the key is never printed
```

### Files

- `keygal`: the helper server plus CLI, one Python file with the standard library only.
  - The server owns the ledger and the Keychain.
  - The CLI talks to the server over localhost.
- `extension/` (Chrome MV3):
  - `background.js`: job loop (long-poll, ack, requeue), recipe replay, drive commands, `listKeyRows` (row detection and row-scoped clicks), `readKey`, `doStep`.
  - `recorder.js`: human-demo learn mode.
  - `clipboard-hook.js`: runs in the page's world. Captures keys copied via "Copy" buttons, and intercepts native `confirm()`/`alert()`, answering only when KeyGal expects a specific message.
  - `popup.*`: the toolbar UI.
- `recipes/*.json`: the shared recipe library. Fields: `site`, `envVar`, `startUrl`, `keysPage`, `steps[]` (`click`, `fill`, `goto`, `readKey`), `check` (a free validity endpoint) and `revoke` (`rowButton`, `nativeConfirm`).
- `research.md`: competitors, threats, demand and naming.

### Commands

```
keygal serve                         # run the helper (keep running)
keygal get <site> [--new] [--env .env] [--var NAME]   # reuse a working key from the ledger, else mint one via recipe
keygal list | import | where <id>    # ledger; `where` finds .env uses by hashing values
keygal match <id>                    # find this key's row on the site (mask fit / site key ID)
keygal revoke <id> --yes             # row-scoped revoke on the site; only at certain/strong confidence
# drive mode (an agent learns a site):
keygal info | open <url> [--fresh] | look | rows [url] | click "<text>" | fill <sel> <val>
keygal readkey --prefix … --site … | save <site> | rowclick <siteKeyId> "<text>" [--confirm text] | screenshot <png> | reload
```

## How to build

### Dev loop

1. `./keygal serve` (run it in the background). After editing `keygal`, restart it: `pkill -f "keygal serve"`, then serve again.
2. After editing `extension/*`, run `./keygal reload`. The extension reloads itself, with no trip to `chrome://extensions`.
   - Pages already open keep the old content scripts until they navigate.
   - The first load (or a moved folder) needs "Load unpacked" by the human.
3. Check syntax before reloading: `node --check extension/*.js` and `python3 -c "import ast;ast.parse(open('keygal').read())"`.
4. To see what the extension sees, use `keygal look` (keys masked) or `keygal screenshot /tmp/x.png`, then view the image. Don't guess at UI behaviour.
5. Use `bash -c` for shell loops over word lists. zsh doesn't word-split `$VAR`.

### Teaching a new site (drive mode)

1. Run `keygal open <site> --fresh`, then `look` to find Settings → API keys. Use `click` by visible text.
2. `rows <keysPage>` checks that masked key rows are detected and shows which internal IDs exist.
3. **Stop before the final "create" click unless the human has approved creating a key on that account.**
4. With approval: click create, `readkey --prefix … --site …`, close the "shown once" dialog, then `save <site>`.
5. Add `keysPage`, `check` and `revoke` to the recipe by hand. Learn the revoke flow by probing with `rowclick … --confirm "§decline§"`, which declines any popup.
6. Verify with `keygal get <site> --new` (a replay) and `keygal revoke <id> --yes`. Then hit the site's API with the dead key and expect a 401/403.

### Several Chrome profiles

- KeyGal can be loaded in more than one Chrome profile. Each copy sends its profile email (`X-KeyGal-Profile`) when it polls, and the helper only hands it jobs for that profile.
- `keygal profiles` shows which copies are connected and what each is doing.
- Routing order: `--profile <part of email>` (anywhere on the command line) or `KEYGAL_PROFILE`; otherwise the profile last seen logged in to that site (`~/.keygal/profiles.json`, written by `sites test`); otherwise the only connected profile. With several connected and no hint, the helper refuses (409) rather than guess.
- Drive commands (`open`, `click`, `look`…) have no site, so pass `--profile` when more than one copy is connected.
- `sites test` runs every recipe in every connected profile and records where each site is logged in.

### Which account is logged in

- `pageAccount` tries, in order: the recipe's `account: {url, field}` (the site's own whoami endpoint, called with the session); Clerk's in-page user; an email on the page or in avatar attributes; Firebase's IndexedDB user.
- The site account can differ from the Chrome profile (e.g. OpenRouter opened in a work Chrome profile can be signed in with a personal account). The ledger stores the site account.

### Cookie banners

- `doStep` declines consent banners ("Reject all", "Decline", "Only necessary"…, plus OneTrust/Cookiebot/CookieYes IDs) and never accepts. Consent dialogs are excluded from the "click inside the open dialog first" rule.
- Next: embed DuckDuckGo `@duckduckgo/autoconsent` (MPL-2.0, maintained, `autoAction: 'optOut'`) for wide coverage; keep the text fallback.

### Invariants (don't break these)

- **The agent never sees a key.**
  - `look` and `rows` mask key-like strings.
  - `readkey`/`get` write only to the Keychain and `.env`, and print the env var name plus a hint.
  - Never echo, log or commit a key, and never put one on a command line (the Keychain write goes through stdin to `security -i`).
- **The ledger holds no file paths and no secrets.** It records identity and origin only: `site`, `account`, `label`, `hint`, `sha256` and `siteRecord`. The user decided this: the ledger must not be a map to secrets.
- **Keep the site's masked display verbatim** (`siteRecord.display`). Don't add a second hash.
- **Confidence is never upgraded.** `certain` comes from the before/after diff at creation; `strong` means the mask fits exactly one row with at least 6 random characters visible. An internal-ID match only pins the row.
- **Revoke is row-scoped, with every check passing:**
  - confidence is certain or strong;
  - the site key ID is known;
  - exactly one row matches;
  - the clicked row's display equals the ledger's;
  - a native confirm is answered OK only when its text matches;
  - the row is verified gone afterwards.
- **Jobs must be acked** within 5 seconds or the helper requeues them, so extension reloads don't lose jobs.
- **Helper security:** bind to localhost only and require the `X-KeyGal` header. Reject web origins (only `chrome-extension://` or no Origin). `/request` is CLI-only.
- **Clicks prefer elements inside an open dialog.** Links with `target` open in the same tab.

### Human-in-the-loop rules

- **Ask the human before any of these:** creating a real key (it uses the account's key cap, e.g. Virlo allows 10 per team); approving an OAuth connection; accepting terms; signing in or up; revoking anything that isn't a KeyGal-made test key.
- Logins, 2FA, CAPTCHAs and paid-plan gates are the human's job. The extension detects login pages (`loginPatterns`) and waits.
- Never drive sensitive tabs (mail, banking or brokerage such as Groww, calendar) beyond what a task needs.
- The extension lives in the human's **main** Chrome profile. The Claude in Chrome tool may be connected to *different* profiles, so don't assume they're the same browser.

### Testing

- There's no test suite yet. Verification so far has been real end-to-end runs (see the README tables).
- Before claiming a change works, run it against a real site and check the effect independently: the site's API (200/401), `keygal rows`, the ledger file and the Keychain (`security find-generic-password -s keygal`).
- A good first automated test target is a local mock "dashboard" page (key list with masked rows, a Generate dialog, a native-confirm revoke), so the extension logic can be tested without touching real accounts.

## Roadmap

1. **Fix the known detector issues:**
   - key-like false positives without a prefix (model names);
   - mask false positives ("users...");
   - over-expanded rows when only one key exists;
   - account detection should handle usernames, not only emails.
2. **More sites:** finish Hugging Face, then OpenRouter, Groq and others once the human is logged in. Add a one-time "log in to these consoles" checklist.
3. **Self-healing:** on a step failure, fall back to drive-style exploration, finish the job and save a new recipe version. Add canary runs that stop before create.
4. **Delivery targets.** Decision (2026-12-03): **both ways**, as a choice.
   - `keygal get <site> --to authsome`: the key goes into authsome, and the agent runs `authsome run -- cmd`. The agent never sees the key, so this is the preferred mode.
   - `keygal get <site> --to env`: `.env` (chmod 600, gitignored). The agent can read it; KeyGal says so.
   - Set the default once in `~/.keygal/config` (`deliver = authsome|env`) and override with `--to`.
   - A recipe can say `deliver: env` for sites whose SDKs don't work through authsome's proxy (test per site; how authsome injects into HTTPS is still unverified).
   - Without authsome installed, fall back to `.env` with a one-time notice.
   - Don't deliver to both by default, since a key in `.env` defeats the hiding. Allow it only behind an explicit flag.
   - The ledger is identical in every mode.
   - Later targets: TwoCLI (`create-secret` + `grant`) for multi-agent servers.
   - **Separately:** reusing a key can be automatic, but *creating* a new key on a site needs the human's one-tap approval the first time per site.
5. **Watcher:** when the human opens a known keys page, diff the rows against the last visit and log keys created, revoked or renamed by hand. Offer to save a hand-made key.
6. **Docs-first learning:** use `llms.txt` or the auth docs to draft a recipe, then confirm it in the browser.
7. **Before anyone else uses it:**
   - per-site host permissions instead of `<all_urls>`;
   - a per-site "allow agent" approval;
   - Chrome Web Store review;
   - a signed first-party recipe feed (no crowd submissions).

## Conventions

- Python is standard library only (no pip install needed). The extension is plain JS with no build step.
- Keep both sides small and readable. In-page functions (`doStep`, `readKey`, `listKeyRows`, `describePage`, `pageAccount`) must be self-contained, because they're serialised into the page.
- Commit with descriptive messages and push to `origin` (private: github.com/indraneelk/keygal).
