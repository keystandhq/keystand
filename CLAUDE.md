# Keystand: instructions for AI agents

## 1. What Keystand is

Keystand gets an API key from a website, in the user's own Chrome, with one command, and puts it where the app reads it.
It can sign in or sign up first, if the user's settings allow. It remembers every key it made, so it can check it,
rotate it and revoke it on the site. The agent never sees the key value.

## 2. How it works

A CLI (`keystand`) talks to a helper on `127.0.0.1:8798` (`keystand-helper`). The helper decides and records everything.
A browser side does the clicking.

**Playwright path** ([docs/browser-backend.md](docs/browser-backend.md), [docs/playwright.md](docs/playwright.md))

1. `keystand consent`: a person types `yes` at a terminal. Without it, pairing and `get` refuse.
2. `keystand pair playwright`: a person pairs Microsoft's Playwright Extension. Its token can control that whole Chrome;
   it lives in `~/.keystand/playwright.json` (0600) by default. The last pairing is the browser Keystand uses.
3. `keystand get <site>`: the helper reuses a working key if there is one. Otherwise it resolves the recipe (the user's
   own, else the signed feed from recipes.keystand.dev), applies the domain ceiling, block list, settings and approvals,
   checks the stores are ready and writes a pending ledger row.
4. It starts the runner (`keystand-playwright`, shipped in every release) with that one recipe on stdin. The runner signs in or
   up as policy allows, clicks create once and returns the key on a pipe. With no extension connected, an approval is a
   `yes` typed where the command runs.
5. The helper delivers the key to the stores (`.env` by default, plus the Keychain) and records it in the ledger
   (metadata and pointers, never the value).
6. `keystand check [<id>]` asks whether stored keys still work (the recipe's `check`).
7. `keystand revoke <id> --yes` pins the key's one row from the ledger, deletes it on the site through the same runner,
   proves it is gone, then deletes the stored copies.

Drive and learn don't run through Playwright yet.

**Keystand extension path.** `keystand pair <6-digit code>` pairs our own MV3 extension (`extension/`); its setup page
asks for the consent. It long-polls the helper for jobs and approvals are clicks in its popup. Everything else (recipe,
stores, ledger, check, revoke rules) is the same. Engine 14 revoke modes run only on Playwright.

## 3. How we test

- **While working:** unit tests. `tools/test_quick.sh [touched slow test files]` (about 45 s), or one file.
- **Before a release:** `tools/test_release.sh` (about 6 minutes: unit tests, static checks, a browser smoke set). It
  comes from the `fast-tests` branch; on a checkout that doesn't have it yet, run `tools/test_full.sh`.
- Unit tests never need real keys, real vaults or the real `~/.keystand`. Suites and tiers:
  [docs/testing.md](docs/testing.md).
- **Recipes and engine changes need a real run** on the site, with the effect checked independently (the site's key list
  or API, the ledger, the store). Unit tests don't prove browser behaviour.
- **A site counts as working only if all of this happened, on the published version, with an account new to that site:**
  1. Keystand signed up,
  2. `keystand get` made the key,
  3. `keystand check` passed,
  4. `keystand revoke` deleted it.

  If sign-up wasn't done, it doesn't count. Dev scripts (`tools/pw_get.ts` etc.), Muse runs, local recipes and hand
  clicks never count.
- **Always say how a number was measured**: which version, which path, which accounts, what counted as a pass.
- **Don't spend a fresh account on a site that hasn't passed on an old one.**

## 4. How we work

- Branch off `dev` and merge back to `dev`. **Never push to `main` except as part of a release.** One exception: a
  change that only touches the website (`site/`, admin) can go to `main`, because the site deploys from there. Merge
  `main` back into `dev` afterwards.
- Other sessions share checkouts. Never stash, reset, commit or discard files you didn't change.
- Once per clone: `git config core.hooksPath tools/git-hooks` (the PII and key check on commits).
- After editing `src/`, restart the helper (`deno task serve`; CLI from a checkout: `deno run -A src/cli/main.ts`).
  After `extension/*`: `keystand reload`. After `src/extension/*.ts`: `deno task build`.
- **Recipes** live in `keystandhq/keystand-recipes`; `deno task recipes` clones them into `recipes/`. Edit them on a
  branch there. **Its `main` is what gets signed and shipped to every user**: nothing lands on it unproven.
- **`recipes.lock.json` pins a commit and its git tree.** After pushing recipe work, `deno task recipes update` and
  commit the lock. Never hand-edit it or let `recipes/` float ([docs/recipes.md](docs/recipes.md#where-recipes-live)).
- The Deno build has zero dependencies; only the Playwright runner compiles one in. No Python. In-page functions must be
  self-contained.
- While exploring a site, **stop before the final create click** unless the human approved a key on that account (or
  `mint_approval` is `trusted`).

## 5. How we publish

Follow [.claude/skills/keystand-release/SKILL.md](.claude/skills/keystand-release/SKILL.md); detail in
[docs/release.md](docs/release.md). GitHub Actions is off, so it all runs from the maintainer's machine. **Every
outward-facing step (push, release, deploy, npm, feed, tap, store) needs the maintainer's yes for that step.** A yes to
one is not a yes to the next.

1. `tools/test_release.sh` passes. `deno task ship` (read-only) shows what is behind.
2. Bump `version` in `deno.json` and `extension/manifest.json`, `deno task compile`, commit, merge to main:
   `git push origin main`.
3. `deno task release build`, then `deno task release sign && deno task release verify` (offline key, never on GitHub).
4. GitHub release: `gh release create v<version> dist/release/* --generate-notes`.
5. Website:
   `doppler run -p keystand -c dev --only-secrets CLOUDFLARE_API_TOKEN,CLOUDFLARE_ACCOUNT_ID -- deno task deploy:site`
   (`--dry-run` first).
6. npm: `deno task publish:npm --dry-run`, then `deno task publish:npm` (the maintainer taps a passkey per package).
7. Recipe feed: `deno task deploy:feed --dry-run`, then `deno task deploy:feed` (signs keystand-recipes `main`).
8. Only when 4, 5 and 6 are live: `deno task release latest`, commit, feed again (this tells installed copies to
   update).
9. Homebrew tap, Context7, Chrome Web Store: steps 10 to 10c in the skill.
10. `deno task ship` until nothing is red.

A broken or unsafe recipe in the wild: [the emergency block](docs/release.md#emergency-block).

**Is this machine really on the public version?** Check all four before trusting a test result:

```sh
which -a keystand && keystand --version            # the installed binary, not a checkout's
lsof -nP -iTCP:8798 -sTCP:LISTEN                   # the pid serving the helper
ps -o command= -p <pid>                            # must be the installed keystand-helper, not deno or dist/
grep -n -A3 '"runner"' ~/.keystand/browser.json    # no output = shipped keystand-playwright; a dir = a dev checkout
```

Also look in `~/.keystand/recipes/`: a recipe there beats the feed. `keystand doctor` and `keystand pair list` say the
rest.

## 6. Rules that must never break

Short form. The full text is [docs/invariants.md](docs/invariants.md): **read the relevant section before changing code
in that area.** Shortening here never loosens a rule there.

**Secrets**

- The agent never sees a key value. There is no reveal command; `look` and `rows` mask key-like text.
- Never echo, log or commit a key, or put one on a command line or in a child's env.
- Never write any part of a real key (first/last characters and masked displays included) into recipes, notes, briefs,
  docs, fixtures or commits.
- Keys travel as `Secret`; revealed only into stdin, a request body or a 0600 temp file that is deleted. Stores run only
  through `src/helper/stores/runner.ts`. Errors carry a fixed kind and step, never page text.

**Ledger and stores**

- The ledger holds no secrets and no file paths.
- Built-in store adapters only: no webhook, http, exec or script store, no plugins. Only the global config defines
  stores, endpoints or binaries; no env var redirects one.
- No plaintext-file fallback. Every target store is ready before a mint; with nowhere safe to keep the key, refuse to
  mint.
- Delete from a store only what carries our marker and matching id (or a `.env` line that still hashes to ours).

**Mint once**

- A pending ledger row is written first. **A mint is never retried automatically**, and a `mints` step is never clicked
  twice unless nothing at all happened after the first click. A failure at or after the mint may have made a key: no
  retry.
- Never fall back to another recipe mid-run. A working key is reused; several matches go to the human.
- A new key's name is unique on its site, decided before the create click (`src/core/labels.ts`); a taken `--label` is refused, never minted.

**Revoke**

- **Which row is chosen (decided 2026-12-18 by the maintainer; replaces the confidence gates and the name rules for
  the row choice).** The maintainer said: "Have a key similarity system, a probability based on the info there is. And
  under a probability just have keystand ask are you sure, but which still just needs a yes" and "name matching rule is
  ruining our life". Every row on the keys list gets a similarity score in [0,1] from what the ledger knows
  (`src/core/similarity.ts`; the Playwright runner and `extension/engine.js` run the same scoring; weights in
  [docs/invariants.md](docs/invariants.md#revoke-row-scoped-every-check-must-pass)). The best row is deleted without a
  question only at 0.85 or more AND 0.25 ahead of the runner-up. Two rows within that margin: nothing is deleted
  (`keystand match --pick`). Below 0.85 (above 0.15) with no close rival: nothing is deleted and Keystand asks "Are you sure?", showing the row (its own words, date, never a key) with a single-use token bound to the key and that row's fingerprint. **Any caller may answer, by repeating the question explicitly: `keystand revoke <id> --yes --confirm-match`** (or the same two flags in a `--json` request); a plain `--yes` alone only gets the ask (`needs_human`, `confirm_match`). Decided by the maintainer 2026-12-18: "It's not just a person who should answer. It's just an are-you-sure question: a double question." The second confirmation covers that one row (the page rescored, refused if another row is on top), once, within 5 minutes; at a terminal the prompt "Are you sure you want to revoke this row? Type yes:" stays and counts as `confirmed: "person"`, otherwise `"double-confirm"`. No setting (`revoke_approval trusted_own` etc.) gives that yes. The maintainer's words for the cost: "Loosened for every user". Partial or prefix names (`ab` inside `ab12`)
  score nothing for the name. The score is computed once per attempt, recorded on the key's history with its signals
  (`matched by similarity 0.xx`), never raised on a retry. Discovered, imported or adopted keys keep the site's own id plus
  a person's consent: similarity never replaces either.
  A name the user or an agent chose (`--label`) is a normal signal now, no longer a veto (decided 2026-12-18): with the
  name unique and the dates fitting it can reach 0.88 and delete without a question; without the dates it asks.
  The ask's yes needs a one-time nonce the helper hands only to the terminal prompt, bound to that key and row.
- Exactly one row pressed per revoke, re-scored right before the click (a list that changed, or a row that moved, refuses).
  No bulk control (select-all, delete selected, revoke all, a one-key site's regenerate) is ever pressed, at any score.
- Confirm only in the dialog or page that belongs to that row and shows no other key. Native confirms: OK only on the
  recipe's exact `nativeConfirm` text.
- Never retried; one at a time. Verified gone afterwards. Site first, then stores (a `oneKey` rotate has its own order).
- A key the user made (discovered) is revoked only with their consent and pinned by the site's id; one used in the last
  30 days (or undated) takes a person's explicit yes for that key, never a setting.

**Recipes and pages**

- Recipes are declarative data. **No remote code, ever.** Only signed, verified feed data reaches users; the block list
  has no local override.
- A recipe acts only on its own `domains`, capped by the baked registry (the domain ceiling). A key is never sent to a
  check URL off those domains.
- Consent banners are declined or closed, never accepted. Native prompts are answered Cancel unless a rule says
  otherwise.
- Trusted (CDP) input only for a revoke's delete click and, if the human enabled it, one provider chooser click.

**Humans decide**

- Consent and any loosening of a setting: only a human at a real TTY. Never an agent, `--json`, a flag or an env var.
  `keystand consent` and `keystand setup` take Enter as yes (and setup's 1/2/3 autonomy question defaults to 1, asked
  once; decided 2026-12-17 by the maintainer); `keystand settings` takes a typed `yes`. `.keystand.json` only tightens.
  No policy or a broken one means the strictest.
- Sign-in, sign-up, accepting terms, emailed codes and magic links happen only for a key the human asked for and only as
  their settings allow (`sign_up`, `accept_terms` and `magic_links` are off by default). Provider pages get no raw drive
  actions. An ambiguous account chooser is the human's.
- **Hard limits, never settings:** no solving or bypassing CAPTCHAs; no typing, reading or storing passwords; no payment
  details or paid plans; phone/SMS codes, passkeys and authenticator codes stay with the human.
- Never drive mail, banking, brokerage or calendar tabs, beyond the narrow read of a verification code or sign-in link.

**Helper and extension**

- The helper binds to localhost, requires pairing and its header, and rejects web origins. Drive never clicks
  delete/revoke-like controls or creates a key outside the mint gate.
- Chrome Web Store invariants: the extension fetches nothing but the helper on 127.0.0.1 (never a recipe or the feed),
  has no always-on content scripts, does nothing before the one consent, and its permissions match
  [docs/store-listing.md](docs/store-listing.md).
- Data written under the old names (Keyrack, KeyGal) must keep reading.

## 7. Where things are

| Path                                   | What                                                                                                                                                                                  |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/cli/`, `src/helper/`, `src/core/` | the CLI, the 8798 helper (flow, stores, revoke), shared logic                                                                                                                         |
| `src/playwright/`, `tools/pw_*.ts`     | the Playwright runner                                                                                                                                                                 |
| `extension/`, `src/extension/`         | the Keystand extension; the TS sources built into it                                                                                                                                  |
| `recipes/`, `recipes.lock.json`        | clone of keystand-recipes at the locked commit (not tracked here)                                                                                                                     |
| `sites/`, `patterns/`, `briefs/`       | domain registry, key patterns (mirror changes in `tests/fixtures/masks/patterns.seed.json`), per-site facts                                                                           |
| `site/`                                | keystand.dev; `deno task site` builds it, voice in `site/STYLE.md`                                                                                                                    |
| `tests/`, `tools/`                     | tests; test, release and deploy scripts                                                                                                                                               |
| `docs/`                                | start at [repo-layout](docs/repo-layout.md), [cli](docs/cli.md), [settings](docs/settings.md), [recipes](docs/recipes.md), [stores](docs/stores.md), [invariants](docs/invariants.md) |

Private maintainer notes: a gitignored `CLAUDE.local.md` beside this file, and the private `keystand-internal` repo.
After a test against a real site or store, upload the dev test log as `CLAUDE.local.md` says.
