# Keystand: use cases and UX design (stores edition)

> Historical record. Written while Keystand also had a Python build (`keystand-py`, `kgstores/`, helper on 8799), which
> was removed on 2026-12-08. Python file and command names below refer to that build; the Deno build in `src/` is the
> only one now.

Status: design proposal, 2026-12-04. Pitch: **"Get your keys in one tap."** Basis: README.md, CLAUDE.md,
`extension/popup.*`, and the argparse section of `keystand` (current commands:
`serve get list revoke match import where profiles info reload open look click fill readkey save rowclick rows recipe …`).
Web research is cited in section 7. Where a source was only seen as a search snippet I say so.

## 0. Design stance (read this first)

1. **The agent is the primary user of the CLI; the human is the primary user of the popup.** Every CLI output must be
   correct for a model reading it with no context. Every popup screen must be answerable in one glance by a tired human.
2. **The key never crosses the agent's terminal.** Keystand's job ends when the key is in a _store_. The agent gets a
   _reference_ (an env var name, an `op://` URI, a Keychain item name), never the value.
3. **The human's work is: stay logged in, and approve what is irreversible or new.** Everything else is silent.
4. **Failure messages are instructions to a human, relayed by an agent.** Format: what happened, who must act
   (human/agent), exact action, and the command to retry.
5. **Defaults are zero-config; config only narrows.** `keystand-py get tavily` must work on day one (default store:
   `.env` + Keychain, as today).
6. **Do not rebuild vaults.** Stores are adapters that shell out to the vault's own CLI (`op`, `bw`, `doppler`,
   `infisical`, `vault`, `gh`, `vercel`, `wrangler`, `aws`/`gcloud`/`az`), so the user's existing unlock, biometrics and
   policy apply. This also means Keystand never holds vault credentials.

## 1. Personas and jobs-to-be-done

| Persona                                    | Context                                                                                                                            | Top jobs (JTBD)                                                                                                                                               | What they fear                                                        |
| ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| **P1 Solo dev + Claude Code/Cursor/Codex** | One Mac, 1-2 Chrome profiles, maybe 1Password. Agent hits "I need a Tavily key" mid-task.                                          | "Give my agent a working key without me leaving the terminal." "Don't make me create a 6th OpenAI key." "Know what keys exist and kill the ones I forgot."    | Keys in chat logs or committed `.env`; being interrupted every 5 min. |
| **P2 Vibe-coder (non-expert)**             | Builds with an agent, doesn't know what an env var is. May not have a vault.                                                       | "Make the app work." "Don't make me understand .env."                                                                                                         | Jargon; breaking something; a surprise bill.                          |
| **P3 Agency / freelancer**                 | 8 clients, each with their own OpenAI/ElevenLabs/Vercel accounts. Several Chrome profiles (one per client or per Google identity). | "Right client's account, every time." "Per-client key hygiene and a clean handover (revoke at project end)." "Never mix client A's key into client B's repo." | Wrong-account mint (billing and legal blast radius).                  |
| **P4 Team lead** (later, paid Teams)       | 5-30 devs and agents.                                                                                                              | "See which keys exist, who minted them, and when." "Offboard someone: revoke everything they minted." "Policies: who may mint, which sites, expiry."          | Shadow keys; ex-employee still holding live keys.                     |
| **P5 CI / deploy**                         | GitHub Actions, Vercel, Cloudflare, a VPS. No browser, no human present.                                                           | "Get a key into `gh secret` / Vercel env once, from a dev machine." "Rotate without touching CI config."                                                      | Secrets going stale and silently breaking prod.                       |

### Cross-cutting: multiple accounts per site and multiple Chrome profiles

This is the hard part and drives several flows. Facts from the current code: `keystand-py profiles` already lists Chrome
profiles with Keystand connected; ledger entries carry `account`.

- **Identity of a key = (site, account, workspace/org/team, project)**. "Account" is as the site shows it (email or
  username; HF shows a username). "Workspace" covers OpenAI org/project, Vercel team, ElevenLabs workspace, Virlo team.
- **Profile != account.** One Chrome profile may be logged into two accounts on a site (rare, usually via separate
  containers) and two profiles may be on the same account. Keystand should treat the _profile_ as "where I can act" and
  the _account string_ as the identity, detected on the page after login.
- **Resolution order for `get`** (first hit wins; never guess when ambiguous and the mint is irreversible):
  1. Explicit flag: `--account`, `--profile`, `--workspace`.
  2. Project binding in `.keystand.toml` (`[sites.openai] account = "acme-corp"`).
  3. Remembered choice for this directory (written after a human picks once; stored in ledger-side state, not in the
     repo).
  4. Exactly one profile logged in to the site: use it.
  5. Otherwise: **ask the human** (popup picker + OS notification), return `needs_choice` to the agent with the
     candidate list (labels only, emails partially masked).
- The agent can learn the choice is needed but should not choose between client accounts on its own unless the project
  binding says so. For P3 this is the default-safe behavior.

## 2. User stories and flows

Notation: **A** = agent, **H** = human, **K** = Keystand. Exit codes are in section 3.3. "Store" = destination.

### S1. First run and onboarding (human, then agent)

Goal: from zero to a first key in under 5 minutes, with the extension install being the only manual step.

1. H installs the helper: `brew install keystand` (or `pipx install keystand`). Runs `keystand-py init`.
2. `keystand-py init` (interactive, short): starts the helper as a background service (launchd; no more "leave a
   terminal open"), then **opens the extension install page** (Chrome Web Store; until then it opens
   `chrome://extensions` with step text printed) and polls until the extension pings the helper. It shows a pairing
   step: _"Open the Keystand popup and press Connect (code 4F-9K)."_ A short code, shown in both places, binds extension
   to helper so a random local process cannot impersonate either (pattern: Stripe/gh pairing code, section 7).
3. `init` runs `keystand-py stores` detection and asks one question: _"Where should keys go by default?"_ with detected
   options preselected (1Password found: "1Password + .env"). Default if skipped: `.env` + Keychain.
4. `init` offers to install agent integration: a snippet for `CLAUDE.md` / `AGENTS.md` / Cursor rules ("When you need an
   API key run `keystand-py get <site> --json`; never ask the user to paste one"), and optionally registers an MCP-style
   tool wrapper later.
5. `init` ends with a **test run on a safe target** (`keystand-py doctor`) rather than minting a real key. Failure
   handling: extension not detected after 90 s prints the exact reason (helper not reachable / wrong Chrome version /
   extension disabled) and the one thing to click.

### S2. Agent needs a key mid-task (the core loop)

1. A is building a feature, sees `TAVILY_API_KEY` is unset. Runs `keystand-py get tavily --json`.
2. K resolves site (alias table: "tavily" -> recipe), resolves stores from project config, checks the ledger/stores for
   an existing working key (S3).
3. No key: K queues a mint job; the logged-in profile's extension replays the recipe. Popup badge shows "1"; the human
   sees nothing if confirmation policy allows silent mint (section 5), else a one-tap confirm.
4. K validates the key (recipe `check` endpoint), writes it to the store(s), records metadata in the ledger.
5. K prints to A (stdout JSON):
   `{"status":"ok","site":"tavily","action":"minted","env":"TAVILY_API_KEY","delivered":[{"store":"env","target":".env"},{"store":"1password","target":"op://Dev/Keystand tavily/credential"}],"key_id":"kg_01H…","hint":"tvly-…a1b2"}`.
6. A continues: it knows the variable exists; it loads it via `keystand run -- <cmd>` or by reading `.env` as its
   project already does. Timing target: under 20 s warm, with at most one human tap on first use of a site.

### S3. Key already exists in 1Password -> reuse

1. A runs `keystand-py get openai`.
2. K checks, in order: (a) ledger for an active key for this (site, account) whose `check` passes; (b) **each configured
   read-capable store** for an item tagged/named for this site (1Password: item with tag `keystand` or matching
   `op://<vault>/openai`; also scans titles for "OpenAI API key" if `discover = true`, read-only, human-visible in
   `keystand-py stores`).
3. Hit: K validates it (free `check` endpoint), then **delivers it from store to store** (1Password -> `.env`) _without
   minting_. Output: `"action":"reused","source":"1password"`.
4. If the 1Password item is found but not recognized as Keystand-made, K does not adopt it silently: it reuses it
   (read-only) and offers `keystand adopt` to add it to the ledger (so revoke/rotate can work; needs the site row match
   from README "Matching ledger keys").
5. Rejected key (401): mark `invalid` in the ledger, say so in output, and mint (S2) unless `--no-mint`. Why this
   matters: avoids caps (Virlo's 10 keys) and key sprawl, the number one hygiene win.

### S4. Save to 1Password and `.env` (multi-store delivery)

1. H sets `to = ["1password", "env"]` once (or A passes `--to 1password,env`).
2. K mints, then writes to **the first store as source of truth**, then fans out. If the second store fails, the key is
   not lost: it is already in store 1, the result says `partial`, and the retry command re-delivers without minting.
3. For `.env` in a git repo: ensure `.gitignore` has the file (existing behavior). If `.env` is tracked, **refuse and
   tell the agent** (`env_tracked_by_git`), suggesting `--to 1password` plus `op://` references in `.env` (S5-style
   references).
4. Output lists per-store status so the agent can report accurately to the human. Design note: prefer **writing
   references** where the store supports it. `.env` gets `TAVILY_API_KEY=op://Dev/Tavily/credential`, run with
   `keystand run`/`op run`. This follows 1Password's `op run --env-file` model, so plaintext never lands on disk
   (section 7). Offer plaintext `.env` as the compatibility default because most agent projects need it, but label it in
   `keystand-py stores` as "plaintext on disk".

### S5. Project setup: "give me all keys this repo needs"

1. A (or H) runs `keystand setup` in a repo.
2. K reads `.env.example`, `.env.sample`, `.env.template`, `README` env tables, and
   `docker-compose`/`vercel.json`/`wrangler.toml` env hints. Maps variable names to sites using recipe `envVar` plus
   aliases (`OPENAI_API_KEY`, `ELEVENLABS_API_KEY`, `HF_TOKEN`) and heuristics (prefix list).
3. K prints a **plan** first (no side effects):
   - `OPENAI_API_KEY` -> openai (recipe: verified) -> reuse available in 1Password
   - `TAVILY_API_KEY` -> tavily -> will mint
   - `STRIPE_SECRET_KEY` -> unsupported (OAuth/finance, deliberately excluded) -> ask human
   - `DATABASE_URL` -> not a key Keystand can create -> skipped, flagged
4. `keystand setup --apply` (or confirm in popup: one **batch confirm** card listing sites and accounts) executes them
   sequentially, stops on the first login wall and groups all login requests into one "log in to these 3 sites" list so
   H does one pass (S11).
5. Output: JSON array of per-variable results, plus `unresolved` with reasons. Never touches variables it cannot map.
   Safety rule: secrets-looking variables for payment/production (`STRIPE_*`, `AWS_*`, `*_PROD`) are never minted
   automatically; they appear as "needs human".

### S6. Rotate

1. `keystand-py rotate <site|key_id>` (or `get --rotate`). Policy: **mint new -> deliver to all stores that held the old
   one -> verify new works -> revoke old** in that order, so there is no downtime window.
2. K finds where the old key lives via the ledger's recorded stores (names/URIs only; `where` for `.env` uses hash
   matching as today).
3. If old key is in a store K cannot write (read-only Vault path, locked 1Password), stop before revoking and say which
   store blocked. Never revoke an old key whose replacement did not land everywhere.
4. Rotation reasons recorded: `scheduled`, `leak`, `expiry`, `manual`.
5. Optional `keystand-py rotate --due` for P5/P4 with `max_age_days` from config, run from cron/launchd; produces a
   notification, not a silent revoke, unless policy says so.

### S7. Revoke old keys (cleanup)

1. `keystand-py list --stale` shows keys not matched to a store item, older than N days, or `weak`/`ambiguous` match
   confidence.
2. `keystand-py revoke <id>` requires **certain/strong** match confidence (existing rule). For weaker ones, the popup
   shows the site's key page with the candidate row highlighted and asks H to confirm the row visually: the one place a
   human visually verifies.
3. Revoking a key that is still referenced in a store or `.env` (by hash/where): warn (`in_use`) and require
   `--yes --force-in-use`, because it will break that project.
4. After revoke: remove from stores that K wrote, mark ledger `revoked`, and verify the site now returns 401 (existing
   behavior).
5. Batch: `keystand-py revoke --all --site openai --older-than 90d` produces a plan first.

### S8. Key leaked -> revoke now

Trigger paths: H runs `keystand panic <key_id|--site X|--hint a1b2>`; the popup has a **"Leaked?"** button per recent
key; later, a GitHub secret-scanning email/webhook could trigger it.

1. Fast path ignoring politeness: bypass reuse logic and `--yes` friction for **that single key only** (the human
   explicitly invoked it, so one tap is the confirm).
2. Order: **revoke first, then replace**. Revoke on the site (find row), verify 401, delete from stores. Then offer
   "Mint replacement and redeliver" (S6 steps).
3. If the site row cannot be matched with confidence: open the site's key page in the right profile with the likely rows
   highlighted, and tell H "delete the row ending `…a1b2`". Speed beats certainty here, but state which rule was
   relaxed.
4. For keys Keystand never made (pasted hint only): `keystand panic --site openai --hint a1b2 --adopt` matches the hint
   to a masked row.
5. Output includes a post-incident checklist for the human (check usage dashboard, rotate dependent keys, scrub git
   history), since revoke alone does not undo exposure.

### S9. New machine

1. On Mac #2: `keystand-py init`, install extension, log in to sites.
2. Keys are **not copied by Keystand**; they come back via stores. If default store is 1Password/Doppler/etc.,
   `keystand-py get <site>` finds them (S3) and delivers to the local `.env`. Keychain-only users have nothing to
   restore, and K says so honestly with "mint new key (recommended: old machine's key stays valid, labelled
   `keystand-<host>-<date>`)".
3. Ledger sync: solo tier does **not** upload anything. Optional `keystand ledger export/import` (metadata only,
   encrypted) or sync via a store that supports notes (1Password secure note). Teams tier syncs ledger metadata
   server-side (never values).
4. Recipes re-pull from the signed feed automatically; user-taught recipes need export/import
   (`keystand-py recipe export`), or the helper offers to store them in the store as a note.

### S10. Site not supported -> request or learn

1. `keystand-py get acme-ai` with no recipe returns `{"status":"unsupported", ...}` with three ordered next steps, each
   runnable:
   - **A can try**: `keystand learn acme-ai --agent` (drive mode: A explores using `open/look/click/fill/readkey`; K
     stops before the final create and asks H to confirm once).
   - **H can demonstrate**: popup -> Learn on this tab (existing).
   - **Request**: `keystand request acme-ai` opens the prefilled GitHub issue (existing flow); or "tell me when it
     ships" (opt-in notification when the signed feed gains it).
2. Docs-first learning: K fetches `llms.txt` and the auth docs page first to draft steps (README "Next").
3. The agent must **not** be told to ask the human for the key by pasting, unless all else failed; that is the exact
   chore Keystand exists to remove. Last-resort fallback is `keystand-py import acme-ai --stdin` (human pastes into the
   terminal prompt, never into chat) so the key still gets tracked and sunk.

### S11. Login required -> hand off to human

1. Recipe replay hits a login page. Extension badge shows LOGIN (existing), OS notification: **"Keystand needs you to
   log in to Tavily (profile: Work). I'll continue automatically."** Click focuses that tab in the right profile window.
2. A's CLI call does **not** hang silently: it prints a one-line status to stderr every 10 s
   (`waiting_for_human: login tavily`) and the `--json` result, if it times out, returns `needs_login` with exit
   code 11. Default wait: 120 s interactive, `--wait 0` for CI.
3. A is told how to resume: `keystand-py get tavily --resume job_8f2` (continues the same job, no duplicate mints).
4. Separate developer-console logins (Virlo, LTX) are named in the message ("console.ltx.io, not ltx.io") because the
   CLAUDE.md notes this is the dominant failure.
5. 2FA, CAPTCHA, email verify, paywall: same mechanism with a different `reason` (`needs_2fa`, `needs_captcha`,
   `needs_payment`, `needs_email_verify`).
6. Never type passwords for the user. A later optional "autofill via 1Password" is the browser's job, not Keystand's.

### S12. Store locked (1Password locked / bw session expired)

1. K mints successfully but the **write fails** because the store is locked. Critical rule: **a minted key must never be
   lost** (many sites show it once). K holds it in a short-lived, memory-only buffer in the helper for 10 minutes and,
   if still undelivered, falls back to the Keychain `keystand` service as a safety net and says so.
2. Output:
   `{"status":"store_locked","store":"1password","key_held":true,"human":"Unlock 1Password (app or: eval $(op signin)), then run: keystand flush"}`.
   The popup shows a "1 key waiting for 1Password" card with an **Unlock and deliver** button that re-tries when the
   vault answers.
3. Preflight avoids most of this: `get` checks store readiness **before minting** (`op whoami`/`bw status`/`doppler me`)
   and asks H to unlock _first_ (cheaper than a held key). Only a lock that happens mid-job uses the buffer.
4. Bitwarden specifically: `BW_SESSION` expires and is per-shell, so K tells the agent the exact command
   (`bw unlock --raw`) and never asks the agent to handle the session token; the helper stores nothing and asks H to run
   `keystand store bw unlock` which holds the session in the helper's memory only.
5. `keystand flush` delivers held keys. `keystand-py doctor` lists any held key as a warning.

### S13. Choosing which account or workspace

1. Site has two accounts, or an OpenAI org with several projects. K returns `needs_choice` (exit 12) with
   `choices: [{"id":"c1","label":"acme-corp (org) / prod","profile":"Work"},{"id":"c2",...}]`.
2. The popup shows a picker with radio buttons and **"Remember for this folder"** checked by default; OS notification
   mirrors it for when the popup is closed.
3. After the human picks, K writes the binding to local state and offers (not forces) a `.keystand.toml` entry
   (`keystand bind openai --account acme-corp`) so teammates share the binding, containing no secrets.
4. A can retry with `--choice c1` only if the human gave the agent that id (output of `keystand choices`) or the binding
   exists, otherwise an agent guess is rejected for **P3**-class sites (`policy.require_human_account_choice = true`).
5. Multi-profile: if the site is logged in on profiles Work and Personal but only Work matches the bound account, K uses
   Work silently. If the extension is connected on only one profile and the bound account lives on the other, error:
   `account_not_in_connected_profiles` plus `keystand-py profiles` output.

### S14. Agency: per-client isolation (P3)

1. `keystand client add acme` creates a named scope that binds sites -> accounts -> stores (`[clients.acme]` in user
   config, referenced from the project's `.keystand.toml` as `client = "acme"`).
2. Stores are scoped: client keys go to vault `Clients/Acme` only. A mint in a repo bound to `acme` can never fall back
   to the default personal store.
3. End of engagement: `keystand offboard-client acme` lists every key minted under the scope, with `revoke all` and
   "export handover sheet" (metadata only, for the invoice and the client's records).

### S15. CI and deploy (P5)

1. H on a dev machine runs `keystand-py get openai --to gh-secret:acme/app` (or `vercel:production`,
   `cloudflare:worker-name`). K mints (or reuses) locally and **writes straight to the CI store**, never to disk.
2. Naming and labelling: key label on the site is `keystand-ci-acme-app-2026-12`, so the dashboard row is understandable
   later.
3. Rotation for CI: `keystand-py rotate openai --to gh-secret:acme/app` pushes the new value then revokes the old one
   (S6 order). GitHub secrets are write-only, so K records which secrets it set and warns when it cannot verify the
   value arrived (`unverifiable_store`).
4. CI itself never calls Keystand for minting (no browser). In CI `keystand-py get` returns exit 13 `no_browser` with
   the message "mint on a dev machine with `--to ...`". CI reads from the secret store the normal way.

### S16. Teams: offboarding and policy (later, paid)

1. Lead connects a workspace; each member's Keystand posts **metadata only** (site, account label, hint hash, minted by,
   store type, created at, last rotated) to the shared ledger.
2. **Offboard**: `keystand teams offboard alice@example.com` produces a plan: keys she minted that live on shared team
   accounts, with a revoke task. Revocation must still run **in a browser logged in to that site with enough rights**
   (the lead's, or a shared ops profile). Plan lists which keys the lead can revoke immediately and which need the
   departing person's own account (those are listed as "ask Alice or revoke at the vendor admin console").
3. Policy file (`policy.toml`, set by lead): allowed sites, required stores (no plaintext `.env` for prod), max age,
   confirm-always sites, forbidden sites. K enforces locally and reports violations.
4. Honest limit: Keystand cannot revoke keys on accounts nobody can log in to. Design copy should say so rather than
   imply total control.

### S17. Extension or helper out of date, or not connected

`keystand-py get` fails fast with one of: `helper_not_running` (and K auto-starts via launchd, so rare),
`extension_not_connected` (names the Chrome profile if known; "open Chrome"), `extension_outdated` (existing "update the
Keystand extension"), each with the exact fix. `keystand-py doctor` runs all of these checks in one place (section 3.4).

## 3. CLI design

### 3.1 Command map

Keep existing commands. Group the rest. Names favor verbs an agent will guess correctly.

```
keystand-py get <site> [--to STORES] [--env FILE] [--var NAME] [--account A] [--workspace W]
                  [--profile P] [--new | --reuse-only | --no-mint] [--label TEXT]
                  [--wait SECS] [--resume JOB] [--json | --quiet] [--dry-run]
keystand setup [--from .env.example] [--apply] [--to STORES] [--json]     # S5
keystand-py rotate <site|id> [--to STORES] [--keep-old] [--json]             # S6
keystand-py revoke <id|--site S ...> [--yes] [--force-in-use]               # S7 (existing)
keystand panic  <id|--site S --hint XXXX>                                # S8
keystand-py list [--site S] [--status active|revoked|invalid] [--stale] [--json]
keystand-py where <id>                          # existing; also lists stores
keystand adopt <site> --from STORE_REF        # bring existing key under tracking
keystand run [--env-file F] -- <cmd...>      # resolve refs from stores into the child env only
keystand flush                               # deliver keys held after a store failure (S12)
keystand-py init | doctor | status
keystand-py stores [list|test <store>|set-default <stores>|add|rm]
keystand-py profiles                            # existing
keystand bind <site> --account A [--workspace W] [--profile P]
keystand choices                             # list pending choices for the agent (labels only)
keystand learn <site> [--agent]              # wraps drive mode
keystand request <site>
keystand-py recipe ...                          # existing
keystand ledger export|import               # metadata only
keystand teams ...                           # later
```

Compatibility: keep `get` default behavior (`.env` + Keychain) so nothing in the README breaks. Move the drive commands
(`open look click fill readkey rows rowclick screenshot`) under `keystand drive ...`, keep old names as hidden aliases.

### 3.2 `--to` semantics and defaults

- `--to` accepts a comma list: `--to 1password,env`. First = source of truth, rest = fan-out.
- Store spec grammar: `NAME[:TARGET]`. Examples: `env` (uses `--env`, default `.env`), `env:.env.local`, `keychain`,
  `1password:Dev/Tavily` (vault/item), `bitwarden:Dev`, `doppler:myproj/dev`, `infisical:proj/dev`,
  `vault:secret/data/keys`, `aws-sm:prod/openai`, `gh-secret:owner/repo`, `vercel:team/proj/production`,
  `cloudflare:worker`, `stdout-fd:3` (see below), `authsome`, `onecli`.
- **Default resolution:** `--to` flag > project `.keystand.toml` `[delivery] to` > user `~/.keystand/config.toml`
  `[delivery] to` > built-in `["env","keychain"]`.
- `keychain` is always written as a **safety copy unless `keychain = false`**: protects against store failure and
  matches today's behavior.
- **No `stdout` store** for the key. An escape hatch for humans only: `--to clipboard` (auto-clears after 30 s, like
  password managers), which the popup already approximates.
- `--dry-run` resolves everything (site, account, stores, reuse candidate) and prints the plan, no browser action: lets
  an agent preview and lets the human trust it.

### 3.3 Output contract for agents

- **Detection:** `--json` explicit; if `KEYSTAND_JSON=1` or stdout is not a TTY, default to JSON. Human text goes to
  stderr, JSON to stdout, so agents can parse stdout cleanly. Progress lines on stderr only.
- **Never print the key.** Allowed fields: `hint` (prefix + last 4, as the site shows it), `key_id`, `sha256` prefix (8
  chars) for matching. A `--debug` flag must not add the value either; there is no flag for that.
- **Single schema, always the same top-level keys:**

```json
{
  "schema": "keystand.result/1",
  "status": "ok | needs_human | error",
  "code": "ok | needs_login | needs_choice | needs_confirm | store_locked | unsupported | ...",
  "site": "tavily",
  "action": "minted | reused | rotated | revoked | none",
  "key_id": "kg_01H...",
  "hint": "tvly-…a1b2",
  "account": "user@…",
  "workspace": "acme-corp",
  "env": "TAVILY_API_KEY",
  "delivered": [
    { "store": "env", "target": ".env", "ok": true },
    { "store": "1password", "target": "op://Dev/Tavily/credential", "ok": true }
  ],
  "use": "keystand run -- <cmd>  |  source .env",
  "human": null,
  "retry": null
}
```

`human` is a block only when `status = needs_human`:
`{"who":"human","action":"Log in to Tavily in Chrome profile 'Work'","where":"popup + notification sent","then":"keystand-py get tavily --resume job_8f2"}`.

- **Exit codes** (stable, documented): 0 ok; 2 usage; 10 `needs_confirm`; 11 `needs_login` (or 2FA/captcha); 12
  `needs_choice`; 13 `no_browser`/extension not connected; 14 `store_locked`; 15 `unsupported`; 16 `policy_denied`; 17
  `partial` (minted, some store failed); 20 site/network error; 21 recipe step failed (includes "Report broken" link).
- **Agent-facing hint string:** every non-zero result includes `agent_note` in plain English with the rule the agent
  must follow, e.g. `"Do not ask the user to paste a key. Tell the user: <human.action>. Then run <retry>."`
- **Idempotency:** `get` twice in a row returns `reused` the second time. A `--resume JOB` never double-mints. This
  prevents the agent retry loop from creating 10 keys (the Virlo cap problem).
- **Rate guard:** per-site mint limit in helper (default 3 per hour per site) returns `policy_denied` with
  `reason: mint_rate_limit`, protecting against a looping agent.

### 3.4 `keystand-py doctor` and `keystand-py stores`

`keystand-py doctor` (read-only, safe for agents to run, JSON with `--json`):

```
Keystand doctor
  ok    helper running (127.0.0.1:8799, launchd, pid 4121)
  ok    extension connected: Chrome 139, ext 0.6.2, profile "Work" (1 of 2 profiles)
  warn  profile "Personal": extension not connected     -> open Chrome with that profile
  ok    recipe feed: verified, 2026-12-04 08:00, 41 recipes
  ok    stores: env, keychain, 1password (unlocked), gh (authed as indraneelk)
  warn  bitwarden: bw found, vault LOCKED                -> run: bw unlock
  warn  1 key waiting to be delivered (tavily -> 1password) -> keystand flush
  ok    .gitignore covers .env in this repo
  info  3 active keys older than 90 days                  -> keystand-py list --stale
```

Each line ends with the **single next action**. Exit 0 if no `fail`, 1 otherwise.

`keystand-py stores` shows what is installed and ready, plus what each stores and its risk:

```
STORE         INSTALLED  READY      STORES              WRITE  READ  NOTES
env          yes        yes        plaintext file      yes    yes   .env (gitignored) - visible to agents
keychain     yes        yes        macOS Keychain      yes    yes   service "keystand"
1password    op 2.3x    unlocked   vault item          yes    yes   account: my.1password.com; vault: Dev
bitwarden    bw 2024.x  LOCKED     vault item          yes    yes   run: bw unlock
doppler      no         -          project/config      -      -     brew install dopplerhq/cli/doppler
infisical    no         -          project/env         -      -
vault        vault 1.x  no token   KV path             -      -     VAULT_ADDR unset
gh-secret    gh 2.x     authed     repo/org secret     yes    no    write-only (GitHub cannot return values)
vercel       no         -          project env         -      -
authsome     yes        yes        local store         yes    yes
```

Detection method: `command -v`, a cheap status call per tool (`op whoami`, `bw status`, `doppler me`, `infisical user`?,
`vault token lookup`, `gh auth status`), never listing secrets. **READ** matters because stores that are write-only
cannot support "reuse" (S3) or verification (S15). `keystand-py stores test <store>` writes and deletes a throwaway item
to confirm permission.

### 3.5 Config files

Two files, **user config for preferences and identity bindings; project file for repo-shareable, secret-free intent**.
Split matches how `vercel link`, `doppler setup` and Infisical's `.infisical.json` work: a small checked-in pointer, not
the secrets (section 7).

`~/.keystand/config.toml` (user, never committed, mode 600):

```toml
version = 1

[delivery]
to = ["1password", "env"]       # default stores; first = source of truth
keychain_safety_copy = true

[stores.1password]
account = "my.1password.com"
vault   = "Dev"
tag     = "keystand"
discover = true                 # allow read-only search for existing keys (S3)

[stores.env]
file = ".env"
write_references = false        # true: write op:// refs instead of values where possible

[confirm]                       # see section 5
first_mint_per_site = "tap"     # tap | notify | silent
subsequent_mint     = "silent"
revoke              = "tap"
rotate              = "tap"
bulk                = "tap"
new_account_on_site = "tap"

[limits]
mint_per_site_per_hour = 3
wait_login_seconds = 120

[sites.openai]                  # per-site defaults (account identity, not credentials)
account = "me@example.com"
profile = "Personal"

[clients.acme]                  # agency scope (S14)
stores = ["1password:Clients/Acme"]
sites = { openai = "billing@example.com", elevenlabs = "ops@example.com" }
profile = "Acme"
```

`.keystand.toml` (project, **safe to commit**, contains no secrets, no emails unless the team agrees):

```toml
version = 1
client = "acme"                 # optional: use that user-level scope

[delivery]
to = ["env"]                    # this repo wants plain .env
env_file = ".env.local"

[keys]                          # what this repo needs; drives `keystand setup` and `get` with no args
OPENAI_API_KEY     = { site = "openai" }
TAVILY_API_KEY     = { site = "tavily", label = "web search" }
ELEVENLABS_API_KEY = { site = "elevenlabs", optional = true }

[sites.openai]
workspace = "acme-corp/prod"    # org/project name only
```

Precedence: CLI flag > env var (`KEYSTAND_TO`, `KEYSTAND_ACCOUNT`) > `.keystand.toml` > `~/.keystand/config.toml` >
built-in. **Stricter wins for confirmation**: a project file may require _more_ confirmation than the user config but
cannot lower it, so a cloned malicious repo cannot make Keystand silent. Same for stores: a project file cannot point
delivery at a store the user has not enabled in user config (blocks "deliver my key to attacker's Vault" via a poisoned
`.keystand.toml`; this is a **must-have security rule**). `keystand-py init-project` generates `.keystand.toml` from
`.env.example` (S5).

### 3.6 Error message style

Template (human text on stderr; mirrored in JSON):

```
Keystand: <what happened>.
  Who:   <you (the human) | the agent>
  Do:    <exact action in one sentence, with button/menu names>
  Then:  <exact command to continue>
```

Examples:

```
Keystand: Tavily needs you to log in.
  Who:   the human (not the agent)
  Do:    In Chrome profile "Work", log in at app.tavily.com. A notification was sent.
  Then:  keystand-py get tavily --resume job_8f2     (it also continues by itself once you're in)
  Agent: do not ask the user to paste a key; wait or run the command above.

Keystand: 1Password is locked. Your new OpenAI key is held safely (10 min).
  Do:    Unlock 1Password (menu bar icon, or Touch ID prompt).
  Then:  keystand flush

Keystand: openai is logged in under 2 accounts. I won't guess which one.
  Do:    Pick one in the Keystand popup (a notification is waiting), or choose now:
           keystand-py get openai --choice c1   # acme-corp (Work)
           keystand-py get openai --choice c2   # personal (Personal)
```

Avoid: stack traces, "failed", unexplained codes, and any message that reveals page URLs/emails to a logging agent
without masking (account strings are masked to `n…@gmail.com` in agent output; full strings only in the popup).

## 4. Extension popup design

Current popup: a 320 px card list (server dot, "Teach a new site", "Learned sites", share panel, request link).
Proposed: **a state-driven single column with a primary status header, one primary action per state, and tabs only for
Keys / Stores.** Width 360 px. A badge on the toolbar icon signals state: none (idle), number (jobs), `LOGIN`, `!`
(needs choice/confirm), red dot (offline).

### 4.1 State map

| State              | Trigger                 | Primary action            |
| ------------------ | ----------------------- | ------------------------- |
| A. Not connected   | helper not reachable    | Fix helper                |
| B. Connected, idle | normal                  | Teach / see keys          |
| C. Job running     | agent request in flight | Watch (cancel)            |
| D. Confirm mint    | policy says tap         | **Approve**               |
| E. Needs login     | login wall              | Go to login               |
| F. Choose account  | ambiguous               | Pick                      |
| G. Store waiting   | locked store holds key  | Unlock and deliver        |
| H. Done            | job finished            | (auto-dismiss)            |
| I. Recent keys     | tab                     | Rotate / Leaked? / Revoke |
| J. Stores          | tab                     | Set default               |
| K. Learn / Share   | existing                | Save recipe               |

### 4.2 Wireframes

**A. Not connected** (replaces the plain "helper not running")

```
+----------------------------------------+
| Keystand                       (o) offline|
+----------------------------------------+
|  Your agent helper isn't running.       |
|                                         |
|  [ Start helper ]   (or run: keystand-py init)|
|                                         |
|  Pairing code  4F-9K  (matches terminal)|
+----------------------------------------+
```

The popup cannot start a process itself; the button uses a native-messaging launcher or shows the one command with a
copy button.

**B. Connected, idle (home)**

```
+----------------------------------------+
| Keystand            (*) connected  Work v |   <- profile switcher label
+----------------------------------------+
| Keys   Stores   Sites                     |
+----------------------------------------+
| This tab: dashboard.tavily.com           |
|  Tavily - logged in as n…@gmail.com      |
|  [ Get key ]  -> .env + 1Password        |
|                                          |
| Recent                                   |
|  OpenAI   sk-…1a2b  today   [..]         |
|  Tavily   tvly-…a1b2 2d     [..]         |
|  HF       hf_…wXYz  9d      [..]         |
|                                          |
| [ Teach a new site ]      Request a site |
+----------------------------------------+
```

The "this tab" card is the one-tap entrance for humans (the same pitch as the agent path). If the tab's site has no
recipe: "Not supported yet. [Teach it] [Request it]".

**C. Job running**

```
+----------------------------------------+
| Keystand            (*) working...        |
+----------------------------------------+
| Claude Code asked for: Tavily            |
| Project: ~/code/research-bot             |
|                                          |
|  [x] Check existing key       none       |
|  [>] Create key  (step 3 of 6)           |
|  [ ] Verify key                          |
|  [ ] Save to .env + 1Password            |
|                                          |
|                         [ Cancel ]       |
+----------------------------------------+
```

Show **who asked and for which project** (agent name via the helper's caller metadata, cwd), since a "who requested
this" line is what makes approvals meaningful.

**D. Confirm mint**

```
+----------------------------------------+
| Create a new key?                        |
+----------------------------------------+
| Claude Code wants a key for              |
|   Tavily  (n…@gmail.com, profile Work)   |
|   Project: ~/code/research-bot           |
|                                          |
| Will do:  create key "keystand-research-   |
|           bot-1204" on tavily.com        |
| Save to:  .env  +  1Password (Dev)       |
|                                          |
| [x] Don't ask again for Tavily here      |
|                                          |
|   [ Deny ]               [ Create key ]  |
+----------------------------------------+
```

Same card appears in an OS notification with action buttons (macOS UNUserNotification actions) for the common case
(section 5).

**E. Needs login**

```
+----------------------------------------+
| Log in to continue                       |
+----------------------------------------+
|  Tavily needs you to sign in (console:   |
|  app.tavily.com). Keystand will carry on   |
|  by itself afterwards.                   |
|                                          |
|  [ Open Tavily login ]   [ Cancel job ]  |
|                                          |
|  Waiting... 0:42                         |
+----------------------------------------+
```

**F. Choose account**

```
+----------------------------------------+
| Which OpenAI account?                    |
+----------------------------------------+
|  ( ) acme-corp / prod       profile Work |
|  ( ) acme-corp / staging    profile Work |
|  (o) personal               profile Pers.|
|                                          |
|  [x] Remember for ~/code/research-bot    |
|  [ ] Also save to this repo's .keystand.toml|
|                              [ Use this ]|
+----------------------------------------+
```

**G. Store waiting**

```
+----------------------------------------+
| 1 key waiting for 1Password   (!)       |
+----------------------------------------+
|  OpenAI key created 0:40 ago.            |
|  1Password is locked. The key is held    |
|  safely on this Mac (9 min left).        |
|                                          |
|  [ Unlock and save ]                     |
+----------------------------------------+
```

**H. Done** (toast, auto-dismiss after 3 s; never show the key)

```
| (v) Tavily key ready: tvly-…a1b2         |
|     saved to .env and 1Password          |
```

Existing behavior copies the key to the clipboard after a manual "Get key". Keep that **only for popup-initiated,
human-requested** runs and auto-clear after 30 s; never for agent jobs.

**I. Recent keys (Keys tab)**

```
+----------------------------------------+
| Keys   Stores   Sites                     |
| [ Search ]   filter: all accounts v      |
+----------------------------------------+
| OpenAI  sk-…1a2b    acme-corp   today    |
|   in: .env, 1Password          [ ... ]   |
|   [ Rotate ] [ Leaked? ] [ Revoke ]      |
| Tavily  tvly-…a1b2  n…@gmail    2d       |
|   in: .env                               |
| HF      hf_…wXYz    team-hf    9d  stale |
|   match: weak  [ Verify row ]            |
+----------------------------------------+
| Show revoked (4)                         |
```

"Leaked?" is red, one tap, opens a confirm with consequences ("revokes on openai.com, deletes from .env and 1Password,
then offers a replacement").

**J. Stores tab**

```
+----------------------------------------+
| Keys   Stores   Sites                     |
+----------------------------------------+
| Default:  1Password + .env       [ Edit ]|
|                                          |
| (v) .env             plaintext on disk   |
| (v) Keychain         safety copy         |
| (v) 1Password        unlocked  Dev       |
| (!) Bitwarden        locked   [ Unlock ] |
| ( ) Doppler          not installed [Install]|
| ( ) Vault            not configured      |
|                                          |
| [ Test all stores ]       [ Refresh ]     |
+----------------------------------------+
```

This screen is the GUI twin of `keystand-py stores`; both read the same helper endpoint.

**K. Learn and Share**: keep the existing Learning and Share screens; add the site/env-var autofill suggestions from the
page, and the privacy line "emails, keys and IDs removed" already present.

### 4.3 Popup principles

- The popup **never renders a key** (existing: shows mask + clipboard). Keep.
- Every card says _who_ is asking (agent + project directory) and _what account_. Account strings are shown masked in
  notifications, fully inside the popup.
- At most one primary button per card; destructive actions need a second visual step (a confirm card, not a browser
  `confirm()`).
- Profile label always visible (multi-profile users need it; also tells them which window will be used).
- The helper chooses _which profile's_ extension acts; if two profiles both could, state F appears, not a coin flip.

## 5. Confirmation design

### Principle

Confirm **new capability and irreversibility**, not repetition. A good rule: _asks scale with blast radius_. This
mirrors device-flow and pairing flows where the human approves once in a trusted surface and the CLI continues (section
7).

### Matrix

| Action                                                                                  | Default                                                                                           | Why                                                                             | Where                                                                 |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| **First mint on a site** (new site, or new account on a site)                           | **Tap to approve**, with "Don't ask again for <site> in <dir/client>"                             | Establishes consent per site; the key is a new credential with billing exposure | OS notification with Approve/Deny buttons; popup card D as fallback   |
| **Subsequent mint, same site+account+project, within limits**                           | **Silent**, and an unobtrusive notification ("Created key for Tavily")                            | One-tap feel; reversible (revoke)                                               | Notification only (info, no action)                                   |
| **Reuse an existing key** (incl. from a vault)                                          | Silent                                                                                            | Nothing new is created                                                          | none; ledger record                                                   |
| **Mint on a site flagged "paid/billing"** in the recipe (OpenAI, ElevenLabs, Anthropic) | Tap the first time per project, silent afterwards                                                 | Money exposure is higher                                                        | Notification                                                          |
| **Mint with an account not bound to this project**                                      | Always tap                                                                                        | Wrong-account risk (agency)                                                     | Popup F + notification                                                |
| **Delivery to a new store never used before**                                           | Tap once per store                                                                                | Stops redirection of secrets                                                    | Notification, config change in CLI (`keystand-py stores set-default`) |
| **Revoke** (single, certain/strong match)                                               | **Tap** if the revoke came from an agent; **CLI `--yes` suffices** if typed by the human in a TTY | Irreversible, and agents shouldn't revoke alone                                 | Notification with row text + masked key                               |
| **Revoke, weak match**                                                                  | Always tap with row highlight (visual verify)                                                     | Could delete a colleague's key                                                  | Popup, site page highlighted                                          |
| **Rotate**                                                                              | Tap once per rotation job (covers mint + revoke)                                                  | Contains a revoke                                                               | Notification                                                          |
| **Bulk (setup, revoke --all, offboard)**                                                | **One batch confirm** listing everything                                                          | Prevents N prompts, keeps consent informed                                      | Popup batch card                                                      |
| **`panic`**                                                                             | The invocation _is_ the consent for that key                                                      | Speed during an incident                                                        | one extra confirm only if >1 key matches                              |
| **Policy denies (Teams)**                                                               | No override locally                                                                               | Org rule                                                                        | Error 16                                                              |

### How to tell "human typed this" from "agent typed this"

Honest limit: a local process cannot prove who typed a command. Heuristics, applied in order:

1. A **TTY-attached shell with the parent process not an agent runtime** -> treat as human (CLI prompt allowed; `--yes`
   honored).
2. Env/process markers (`CLAUDECODE`, `CURSOR_*`, `CODEX_*`, known parent process names) or non-TTY -> **agent**:
   confirmations go to the popup/notification only and the CLI never prompts on stdin (an agent could auto-answer a
   stdin prompt).
3. **`--yes` from an agent never bypasses revoke confirmation.** The agent flag is accepted but the helper still demands
   the out-of-band tap unless the human has set `confirm.revoke = "agent-yes"` in user config (not available in project
   config). Treat the tap in a surface the agent cannot reach (browser popup, OS notification) as the trust anchor.

### Keeping "one tap" alive

- **Batch** (S5) and **remember** (checkbox default on) cut repeated asks. After the first mint on a site per project,
  steady-state is zero taps.
- **Approve from the notification** without opening Chrome: native macOS action buttons. If the user is at the terminal,
  the notification arrives in the same place their eyes are.
- **Pre-authorize in `init`/`setup`**: the `setup` plan screen is itself the consent for the listed sites, so the user
  approves once for the whole repo.
- **Short, specific copy**: who asked, which site, which account, where the key goes. No jargon (P2).
- **Time-boxed trust**: "Allow Claude Code to mint Tavily keys in this folder for 8 hours" as an alternative to
  "always".
- **Timeout behavior**: if no response in 120 s, return `needs_confirm` (exit 10) with the exact line telling the agent
  to retry after the human acts, so the agent can say "waiting on your approval" rather than loop.
- **Never silent for**: a first-ever mint on a site, a new account, a new store, any revoke from an agent. These four
  are the product's safety story and should be in the marketing page.

### Where each surface is used

- **Popup**: richest context (choices, row highlight, batch). Opens automatically for F, G and batch only when Chrome is
  frontmost; otherwise notification first.
- **OS notification**: default for single approvals. Approve/Deny buttons, plus a body line "Claude Code,
  ~/code/research-bot".
- **CLI prompt**: only when a human is demonstrably at an interactive TTY (init, `revoke` typed by hand, `panic`).
- **Never**: a prompt that the agent's own tool call can answer.

## 6. Prioritized recommendations

1. **Make a fixed JSON result schema with exit codes and `human:{who,action,then}` blocks the first deliverable.** It is
   cheap, and it unlocks agent reliability.
2. **Ship `init` + `doctor` + `stores` before adding store count.** Detection and "next single action" lines remove most
   support burden. Start with `env`, `keychain`, `1password` (via `op`), then `gh-secret`, `vercel`, `doppler`.
3. **Preflight the store before minting, and buffer any minted key** (sites show keys once). Treat "lost key" as a P0
   bug class.
4. **Reuse-from-store (S3) beats minting** as the default, to avoid caps and key sprawl; requires read-capable stores
   and an `adopt` path.
5. **Confirm on novelty and irreversibility, stay silent on repetition**, using OS notification buttons as the main
   surface. Project config can raise but never lower confirmation or add stores.
6. **Account/workspace resolution with an explicit `needs_choice` state and project bindings**; never guess for agency
   users.
7. **Run as a launchd background service**; "leave `keystand-py serve` running in a terminal" is the single biggest
   onboarding sore.
8. **Rate limit and idempotency** (`--resume`, per-site mint cap) so a looping agent cannot burn through the key caps.
9. Teams: sell on **metadata ledger + offboard plan + policy**, and state clearly that revoke needs a logged-in browser
   with rights.

## 7. Sources and what they inform

Caveat: these were gathered by search; several were seen only as result summaries, not fully read. Vendor blogs are
marketing. I did not find direct Hacker News or Reddit threads; the "developer complaints" below come from blog posts,
issue trackers and security write-ups.

**Developer pain with API keys and AI agents**

- [Sonar: your secrets are leaking to AI coding agents](https://www.sonarsource.com/blog/your-secrets-are-leaking-to-ai-coding-agents/),
  [Dark Reading: AI coding agents leak thousands of secrets to GitHub](https://darkreading.com/cyber-risk/ai-coding-agents-leak-secrets-github),
  [Backslash: secrets exposed via AI chat logs](https://backslash.security/blog/secrets-exposed-on-github-by-ai-coding-tools-chat-logs)
  (reported ~10% of scanned repos with agent chat logs contained secrets; a security vendor's figure),
  [Radware: keys hard-coded in CLAUDE.md/agent files](https://www.radware.com/blog/posts/the-new-code-env-code-measuring-credential-leakage/),
  [DEV: 6 ways AI agents leak your secrets](https://dev.to/jaspernoboxdev/6-ways-ai-agents-leak-your-secrets-dlb),
  [Bitwarden: secure AI agent access](https://bitwarden.com/blog/secure-ai-agent-access-with-secrets-manager/). Informs:
  never print/store keys where an agent reads them; `.env` plaintext warning; delivery by reference; agent cannot alter
  policy (reported agents editing their own ignore files, so policy must live outside the repo).
- [DEV: why AI agents fail at account creation](https://dev.to/sergiov7_2/why-ai-agents-fail-at-account-creation-and-how-to-work-around-it-5bbc),
  [earezki: the last mile of AI-assisted coding is a signup form](https://earezki.com/ai-news/2026-07-02-the-last-mile-of-ai-assisted-coding-is-a-signup-form/),
  [Buttondown: 30 developer tools that block AI agents](https://buttondown.com/agentnative/archive/30-developer-tools-that-block-ai-agents-and-what),
  [DEV: shouldn't require 47 different API keys](https://dev.to/paul_vongjalorn/why-building-ai-agents-shouldnt-require-47-different-api-keys-347),
  [Zuplo: auth.md agent signup](https://zuplo.com//blog/auth-md-agent-signup). Informs: signup/CAPTCHA/login are the
  human hand-off points (S11), key sprawl framing, and the competitive threat of vendor-built agent signup.
- Prior art for in-market competitors (signup + key save for agents), e.g. a Product Hunt listing "Trusty Squire" and
  "keychain dev" appeared in results
  ([Product Hunt thread](https://www.producthunt.com/p/tumcp/ai-agents-need-a-safer-way-to-use-api-keys)); not evaluated
  here.

**CLI and auth patterns**

- 1Password CLI: [secret references](https://developer.1password.com/docs/cli/secret-references),
  [load secrets into the environment (`op run`)](https://developer.1password.com/docs/cli/secrets-environment-variables),
  [config files (`op inject`)](https://developer.1password.com/docs/cli/secrets-config-files). Informs: write `op://`
  references instead of values, `keystand run` that injects only into the child process, output masking by default.
  Community note: nested references behaved differently in `op run` vs `op inject`
  ([thread](https://www.1password.community/discussions/developers/is-env-variable-referencing-supported/100393/replies/100395)),
  so test before promising it.
- Doppler: [CLI docs](https://docs.doppler.com/docs/cli) (`doppler login`, `doppler setup` per repo, `doppler run --`).
  Informs: login once, bind a repo to a project/config with a tiny file (`.keystand.toml`), run-with-injection.
- Infisical: [login](https://infisical.com/docs/cli/commands/login) (browser by default, `-i` for headless),
  [run](https://www.infisical.com/docs/cli/commands/run). Informs: headless fallback for the login hand-off,
  link-then-run.
- dotenvx: [private key lookup order](https://dotenvx.com/docs/advanced/run-dotenv-private-key) (README warns agents can
  read env vars, prefer a global key file). Informs: keep the secret out of places agents read by default.
- Vercel: [`vercel env pull`](https://vercel.com/docs/cli/pull) and [`vercel env`](https://vercel.com/docs/cli/env)
  (needs `vercel link` first; snapshot semantics; sources disagree whether it merges or replaces an existing file).
  Informs: our `.env` store must **merge, never overwrite**, and say what it did.
- GitHub CLI: [`gh auth login`](https://cli.github.com/manual/gh_auth_login) (browser flow, prints URL if it cannot open
  one, `--with-token` for headless). Informs: always print the fallback URL/command; token-on-stdin path (our
  `import --stdin`).
- Stripe CLI: [`stripe login`](https://docs.stripe.com/cli/login) (pairing code confirmed in the dashboard;
  `--interactive` for no-browser), and the [login package](https://pkg.go.dev/github.com/stripe/stripe-cli
  v1.40.6/pkg/login) describing a non-interactive mode that prints JSON with a browser URL, verification code and the
  next command, then exits (seen as a package description; verify before copying). Informs: pairing code in `init`, and
  the `human:{action,then}` + `--resume` shape. A [WSL2 issue](https://github.com/stripe/stripe-cli/issues/1168) shows
  why a fallback text path is required when no browser can open.
- Tailscale: [`tailscale up`](https://tailscale.com/kb/1241/tailscale-up) (prints a login URL; `--qr`; `--auth-key` for
  unattended). Informs: shareable URL for the human step, a clearly separate unattended path (CI).
- MCP auth: [Claude connectors, lazy authentication](https://claude.com/docs/connectors/building/lazy-authentication),
  [step-up authorization docs gap issue](https://claudeissues.com/issue/52201-docs-mcp-oauth-docs-omit-step-up-authorization-re-authorization-behavior),
  [WorkOS on step-up auth for agents](https://workos.com/blog/step-up-authentication-ai-agents). Informs: **ask for
  authority at the moment of need (lazy), then retry the same call after consent** (our `needs_confirm`/`needs_login`
  plus `--resume`), and the lesson that re-auth/consent behavior must be documented. Reported headless pain: users
  pasting callback URLs manually, which supports a copy-able fallback in our flows.

## 8. Open questions

1. Does the helper get reliable caller metadata (agent name, cwd) to show "Claude Code, ~/code/x" in confirmations? If
   not, show cwd only.
2. Native macOS notification actions need a small signed helper app; is that acceptable, or do we start with popup plus
   basic notifications?
3. Can the extension be reached to start the helper (native messaging host) so state A has a real "Start helper" button?
4. For Teams: which sites let an admin revoke another member's key? That list decides how honest the offboarding promise
   can be.
5. 1Password `discover` (reading item titles to find existing keys) needs a clear consent screen; decide the exact
   permissions text.
