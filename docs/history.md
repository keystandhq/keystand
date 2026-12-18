# Early notes (2026-12-03)

The prototype's first notes, moved here from the README on 2026-12-12. They describe where Keystand started; the current
plan is [roadmap.md](roadmap.md).

## Problem and idea

**Problem:** every service an agent uses (Virlo, Mobbin, …) means: sign up → find developer settings → create key → copy
→ paste into the agent's `.env`. This doesn't scale, and nothing on the market creates keys for you (see "Landscape"
below).

**Idea:** a browser extension that uses your already-logged-in browser to create the key, then a local helper puts it
where the agent needs it. Each site's flow is **learned once** (you demonstrate it), saved as a recipe, and can then be
replayed by any agent and **shared** with other people.

```
agent ──`keystand get virlo`──▶ helper (127.0.0.1:8798) ◀──long-poll── Chrome extension
                                   │                                   replays recipe in your session
                                   ▼                                   (pauses for you if it hits a login page)
                         writes VIRLO_API_KEY to .env (chmod 600, key never printed)
```

## Breadth test (2026-12-03, unattended, stopped before creating keys)

| Site         | Result                             | Steps | Notes                                                                                                                                            |
| ------------ | ---------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| Virlo        | Full: learn, replay, reuse, revoke | 6     | Masks the prefix plus 8 characters; native `confirm()` on revoke                                                                                 |
| Hugging Face | Learned up to the form             | 3     | Settings → Access Tokens → Create (name + Read/Write/Fine-grained). Masks `hf_...wXYz` (last 4). Account shows as a username, not an email       |
| Mobbin       | No API keys exist                  | –     | OAuth MCP only. The "connected apps" list is a lifecycle opportunity (track and disconnect)                                                      |
| LTX          | Login wall                         | 1     | `console.ltx.io` has a separate login, and signing in accepts the API License Agreement. "Get API Key" opened a new tab (fixed: same-tab clicks) |
| OpenRouter   | Not logged in                      | –     | Login detected correctly                                                                                                                         |
| Groq         | Not logged in                      | –     | Login detected correctly                                                                                                                         |

Learnings to fix:

- The key detector flags model names as key-like (too broad without a prefix).
- The row detector treats "users..." as a mask, and over-expands the row when only one key exists.
- Account detection needs usernames, not only emails.
- Separate "app" and "console" logins are common (Virlo, LTX).

## Landscape (checked 2026-12-03)

Nothing found that creates keys on arbitrary sites using your session.

- 1Password Agentic Autofill / Credential Broker: fills or stores keys you already have.
- Keyring: hands the agent your cookies instead of a key.
- BazaarLink, AnyAPI, AgentDoor: agent self-signup, but each vendor has to build it.
- Key wallet extensions: storage only.

## Virlo findings (from dev.virlo.ai/docs/authentication)

- Flow: sign up → **add funds** (keys need a balance) → API keys page → **Generate Key** → copy. The key is **shown only
  once**.
- Keys start with `virlo_tkn_`, which gives `readKey` a reliable prefix.
- **Cap of 10 active keys per team.** Making a new key on every request would hit this, so Keystand should reuse the key
  already in `.env` and revoke old ones.
- Only team owners and admins can generate keys.
- Virlo also has an MCP server where Claude sign-in mints a team key automatically. That's the vendor-built OAuth path,
  exactly what long-tail sites lack.
- They publish `llms.txt` and `.md` versions of their docs for agents. **Learning lead:** read a site's `llms.txt` or
  auth docs to find the "get an API key" steps automatically, before any human demo.

## Next (as written then)

- [ ] Learn Virlo for real (needs login), then Mobbin
- [ ] "Ask Claude to learn it": Claude in Chrome explores the site and writes the recipe, so no human demo is needed
- [ ] Self-healing: when a step fails, an LLM re-finds the button and updates the recipe (overlaps with
      api-breakage-fixer)
- [x] Signed recipe feed, "share", "report broken" and "request a site" (built 2026-12-04; needs the signing key and
      Pages repo to go live)
- [ ] Rotation and expiry detection
- [ ] Reuse the existing key when it's still valid, since a new key per call hits caps like Virlo's 10-key limit
- [ ] Docs-first learning: llms.txt → auth page → draft recipe
