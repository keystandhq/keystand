# KeyGal (agent keychain prototype)


**Get your keys in one tap.**

> Formerly "Keysmith" (renamed 2026-12-03: name taken on npm/PyPI). Moved out of `personal/solo-ideas/five-k/agent-keychain`.
Started 2026-12-03.

**Problem:** every service an agent uses (Virlo, Mobbin, …) means: sign up → find developer settings → create key → copy → paste into the agent's `.env`. This doesn't scale, and nothing on the market creates keys for you (see "Landscape" below).

**Idea:** a browser extension that uses your already-logged-in browser to create the key, then a local helper puts it where the agent needs it. Each site's flow is **learned once** (you demonstrate it), saved as a recipe, and can then be replayed by any agent and **shared** with other people.

```
agent ──`keygal get virlo`──▶ helper (127.0.0.1:8799) ◀──long-poll── Chrome extension
                                   │                                   replays recipe in your session
                                   ▼                                   (pauses for you if it hits a login page)
                         writes VIRLO_API_KEY to .env (chmod 600, key never printed)
```

## Set up (5 min)

1. `./keygal serve` in a terminal and leave it running.
2. Chrome → `chrome://extensions` → Developer mode → **Load unpacked** → pick `extension/`.
3. Teach a site: log in to it, open its dashboard, click the KeyGal icon → **Learn on this tab**, make an API key the normal way (click Copy if there is one), then **Save recipe**.
4. From any project: `/path/to/keygal get virlo --env .env`.

## Files

- `extension/recorder.js`: learn mode. Records clicks and form fills, and spots the new key as it appears on the page or on the clipboard.
- `extension/clipboard-hook.js`: catches keys exposed only through a "Copy" button.
- `extension/background.js`: replays recipes, waits for a human at login pages, and takes jobs from the helper.
- `keygal`: local helper and CLI (Python standard library only).
- `recipes/*.json`: learned recipes. This is the shareable library and the network-effect part.

## Recipe format

```json
{
  "site": "virlo",
  "envVar": "VIRLO_API_KEY",
  "startUrl": "https://dev.virlo.ai/dashboard",
  "loginPatterns": ["/login", "/signup"],
  "steps": [
    { "action": "click", "text": "API keys", "selector": "nav > a:nth-of-type(3)" },
    { "action": "fill", "selector": "#key-name", "value": "agent-{date}" },
    { "action": "click", "text": "Create key" },
    { "action": "readKey", "prefix": "virlo_tkn_", "selector": "code" }
  ]
}
```

Clicks match by selector first, then by visible text, so recipes survive small UI changes.

## Ledger (memory)

- `~/.keygal/ledger.json` (folder `700`, file `600`) has one entry per key: `id`, `site`, `status`, `label`, `account`, `hint`, `sha256`, `createdAt` and `source`.
- **No file paths and no secrets.** The ledger must not be a map to keys. `keygal where <id>` finds uses on demand by hashing `.env*` values.
- Keys live in the macOS Keychain (service `keygal`, account `<site>:<id>`). They're written via `security -i` on stdin, so they never appear in `ps`.
- `keygal get <site>` reuses the newest active key if the recipe's free `check` endpoint accepts it. Otherwise it runs the recipe, which creates a key labelled `keygal-<project>-<date>`. A rejected key is marked `invalid`. `--new` forces a new key.
- It writes the `.env` and adds it to `.gitignore` if the folder is a git repo.
- Other commands: `list`, `import`, `where`.

## Matching ledger keys to the site's rows (the site never shows the full key again)

- Each ledger entry gets a `siteRecord`: the site's masked text exactly as shown (`virlo_tkn_03uMJdsH••••`), the site's **internal key ID** if the page carries one (Virlo: a UUID React list key per row), the row text, `matchedBy` and `confidence`.
- **Certain:** a before/after diff at creation, where the one new row is ours.
- **Strong:** our full key fits only one row's mask, with at least 6 random characters visible.
- **Weak:** label only. **Ambiguous:** several rows fit. **Gone:** the ID has disappeared from the page.
- After the first match, the row is found by internal ID. Confidence never rises above how the key was first identified.
- "Last used" isn't relied on.

## Revoke

`keygal revoke <id> --yes` only proceeds if confidence is certain or strong and the internal ID is known. It clicks the button **inside the one row with that ID**, and checks the clicked row's masked text equals the ledger's. A native `confirm()` popup is answered OK only if its message contains the recipe's expected text. It then confirms the row is gone, marks the ledger `revoked` and deletes the Keychain item.

Tested 2026-12-03: both test keys were revoked, and Virlo's API returns 401 for each. The other three team keys were untouched.

## Breadth test (2026-12-03, unattended, stopped before creating keys)

| Site | Result | Steps | Notes |
|---|---|---|---|
| Virlo | Full: learn, replay, reuse, revoke | 6 | Masks the prefix plus 8 characters; native `confirm()` on revoke |
| Hugging Face | Learned up to the form | 3 | Settings → Access Tokens → Create (name + Read/Write/Fine-grained). Masks `hf_...xxxx` (last 4). Account shows as a username, not an email |
| Mobbin | No API keys exist | – | OAuth MCP only. The "connected apps" list is a lifecycle opportunity (track and disconnect) |
| LTX | Login wall | 1 | `console.ltx.io` has a separate login, and signing in accepts the API License Agreement. "Get API Key" opened a new tab (fixed: same-tab clicks) |
| OpenRouter | Not logged in | – | Login detected correctly |
| Groq | Not logged in | – | Login detected correctly |

Learnings to fix:
- The key detector flags model names as key-like (too broad without a prefix).
- The row detector treats "users..." as a mask, and over-expands the row when only one key exists.
- Account detection needs usernames, not only emails.
- Separate "app" and "console" logins are common (Virlo, LTX).

## Drive mode (an agent learns a site with no human demo)

`info`, `open <url> [--fresh]`, `look` (keys masked), `click "<text>"`, `fill <selector> <value>`, `readkey --prefix …`, `save <site>`, and `reload`. Learned this way, Virlo took six steps (see `recipes/virlo.json`).

## Security choices (prototype level)

- The helper binds to localhost only. It requires a custom `X-KeyGal` header and rejects any web origin. A website can't trigger it because a cross-origin custom header needs a CORS preflight, which the helper never approves.
- Only the CLI (no Origin header) can request keys. The extension can't request them, it can only answer.
- Keys go to `.env` with `0600` permissions and never appear on stdout or in the agent's transcript.
- The extension never stores keys. It never records password fields, and it never records a key as a typed value.
- **Not yet done:** per-site host permissions (currently `<all_urls>`), a confirmation prompt per agent request, and a vault backend (Keychain or 1Password).

## Where a human is still needed

Login or signup, 2FA, CAPTCHAs, paid-plan gates, and email verification. The extension pauses (badge shows LOGIN) and continues once you're through.

## Landscape (checked 2026-12-03)

Nothing found that creates keys on arbitrary sites using your session.
- 1Password Agentic Autofill / Credential Broker: fills or stores keys you already have.
- Keyring: hands the agent your cookies instead of a key.
- BazaarLink, AnyAPI, AgentDoor: agent self-signup, but each vendor has to build it.
- Key wallet extensions: storage only.

## Virlo findings (from dev.virlo.ai/docs/authentication)

- Flow: sign up → **add funds** (keys need a balance) → API keys page → **Generate Key** → copy. The key is **shown only once**.
- Keys start with `virlo_tkn_`, which gives `readKey` a reliable prefix.
- **Cap of 10 active keys per team.** Making a new key on every request would hit this, so KeyGal should reuse the key already in `.env` and revoke old ones.
- Only team owners and admins can generate keys.
- Virlo also has an MCP server where Claude sign-in mints a team key automatically. That's the vendor-built OAuth path, exactly what long-tail sites lack.
- They publish `llms.txt` and `.md` versions of their docs for agents. **Learning lead:** read a site's `llms.txt` or auth docs to find the "get an API key" steps automatically, before any human demo.

## Next

- [ ] Learn Virlo for real (needs login), then Mobbin
- [ ] "Ask Claude to learn it": Claude in Chrome explores the site and writes the recipe, so no human demo is needed
- [ ] Self-healing: when a step fails, an LLM re-finds the button and updates the recipe (overlaps with api-breakage-fixer)
- [ ] Public recipe registry, plus "request a site"
- [ ] Rotation and expiry detection
- [ ] Reuse the existing key when it's still valid, since a new key per call hits caps like Virlo's 10-key limit
- [ ] Docs-first learning: llms.txt → auth page → draft recipe
