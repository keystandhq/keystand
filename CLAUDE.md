# Keystand: instructions for AI agents

## 1. What Keystand is

Keystand is an ease-of-use tool: it clicks accept on terms, says 18+, builds names from the email, gives generic answers
to survey questions, uses emailed codes and magic links. It stops only for passwords, CAPTCHAs, payment, phone/SMS
codes, passkeys/authenticator codes and real personal data. A person says yes to that once, in `keystand setup`.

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
4. It starts the runner (`keystand-playwright`, shipped in every release) with that one recipe on stdin. The runner
   signs in or up as policy allows, clicks create once and returns the key on a pipe. With no extension connected, an
   approval is a `yes` typed where the command runs.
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
  change that only touches the website (`site/`) can go to `main`, because the site deploys from there. Merge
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
- A new key's name is unique on its site, decided before the create click (`src/core/labels.ts`); a taken `--label` is
  refused, never minted.

**Revoke**

- **Simple finder (decided 2026-12-18 by the maintainer, [docs/revoke-simple.md](docs/revoke-simple.md)):** "Just allow
  keystand to delete keys. Any keys in there. Period. And you just have multiple matching tools. Nothing strict." The
  row is found by plain tools in order (the site's id, our name anywhere in the row, the mask, the only new row, the
  only row); the first tool that points at one row wins, several go to the one with most tools agreeing, a real tie is
  listed for `keystand match <id> --pick`. This replaces the pins, the name-whole veto, fingerprints, the mask-mismatch
  cap, the nonce and TTY-only yes, and the ask bands.
- **Site key id is certain (decided 2026-12-18 by the maintainer):** the site's own key id taken from the create
  response (the JSON record that holds OUR generated label) is stored in the ledger as `siteKeyId`, a `certain`
  identity, and so is a row whose own element, links or data attributes carry that id. Row pick order: that id, then our
  full random-first label inside exactly one row (or its unique random part, when the site cut the rest, in exactly one
  row), then the other tools as before. Two rows with the id or the random part are a tie: refused. The keys list's own
  JSON answers (read in memory, never kept) say whether the key exists: ours in a list answer means wait for the row; a
  successful keys-list answer without ours means gone (`matchedBy` `list-response`); none read means the list did not
  load. A keys call is told by its path only; an empty list or records that aren't keys prove nothing (decided
  2026-12-21 security review). The one-row pin before the click, the dialog check, one press and no retry are unchanged.
- **Are you sure only when unsure:** "Are you sure only matters if key choice is low probability. If very sure it is the
  intended key, no are-you-sure needed." A clear match (the site's id, or our name whole, cut or its random part, in
  exactly one row) deletes with no question. The mask only agrees, never decides alone (decided 2026-12-20 by the
  maintainer, security review finding 4: same-prefix-and-bullets masks make the user's own key look like ours). A
  low-probability best row asks once: a typed yes at a terminal, `--sure`, or `revoke_approval` `trusted_own`/`trusted`.
  The user's own agent may give that answer for the user (decided 2026-12-20).
- The delete control inside that row is pressed once, never retried; the confirm is pressed in the dialog our press
  opened, once, never again by script or by a trusted click (decided 2026-12-21 security review). A dialog that visibly
  names a clearly different key stops. Never a bulk control (select-all, delete selected, revoke all).
- Proof (decided 2026-12-18): any ONE of (a) the delete request itself, 2xx, naming our site id or label (memory only),
  (b) an immediate check of the stored key answering 401/403, (c) our row gone from a reloaded list that is drawn. A
  check that still answers 2xx is a failure (never retried, stores kept) and beats (a) and (c). Nothing decisive is
  "pressed, unverified", stores kept until a later check sees 401. The result says which (`proof`).
- **Emailed confirmation (decided 2026-12-19 by the maintainer: a delete may finish with an emailed confirmation, read
  as narrowly as a sign-in code):** a recipe with `revoke.emailConfirm {from, kind:
  link|code, subjectRe?, button?}`
  (engine 15, Playwright only). After our one delete press, only mail from that sender on the recipe's domains, newer
  than the press, is read, by the sign-in readers and only as `email_codes` (a code) or `magic_links` (a link) allow.
  The link is opened only if https and on the recipe's domains; the code is typed into the dialog our press opened;
  either is used once, in memory, never logged. The press's own request is no proof here: the reloaded list or the check
  decides. No mail in the bounded wait, or mail closed: `partial`, reason `email_confirm_pending`, stores kept, never
  retried; a later `keystand check` seeing 401 settles it.
- A list that loaded with no row like ours means already gone: recorded as revoked ("not found on the site, assumed
  already deleted"), then the stored copies go by the marker-and-id rule below. The stored key is checked first (decided
  2026-12-21 security review): still 2xx is `key_still_valid`, nothing deleted; gone only by the list's JSON answer,
  with no check to agree, is `partial`, `could_not_verify`, stores kept. **The only row left that is not ours (decided
  2026-12-21 by the maintainer):** one row showing neither our site id, our name or random part, nor our mask is the
  user's own key: already gone, never deleted by position (only a ledger row with no name, id or mask lets "the only
  row" point at it, and that asks).
- Results carry `matchedBy` (tools, score) and `confirmed` (`none`, `person`, `flag`, `setting`); `person` and `flag`
  are the user's answer, typed by them or by their own agent.
- A key the user made (discovered) is revoked only with their consent; one used in the last 30 days (or undated) takes
  the user's explicit yes for that key (theirs or their agent's for them), never a standing setting.
- Never retried; one at a time. Site first, then stores (a `oneKey` rotate has its own order).
- **Method auto (decided 2026-12-19 by the maintainer):** "Just allow keystand to delete keys." A recipe with
  `revoke.method: "auto"` (engine 15, Playwright only) names no control: the engine picks the delete control in our row
  (name, tooltip, icon), may press the row's one unnamed control (Escape and stop if what opens is not a delete),
  presses the one delete-like confirm in the layer our press opened, types our name or the dialog's quoted word, ticks
  one "I understand" box, and answers OK to a native prompt our press opened that says delete. The recipe picks the
  method, never a run-time guess; a recipe without `method` runs as before. Everything else in this section holds: only
  our one row, never a bulk or regenerate control, each press once, proof rules. Every stop has a reason code.
- **Revoke unsupported:** a recipe with `revoke.unsupported` (the site can't delete its keys, only expire them) answers
  `needs_human`, reason `revoke_unsupported`, with its sentence, before any approval, job, browser or store; the ledger
  row is untouched. A `oneKey` + `regenerate` site refuses with `no_delete_regenerate_only` the same way (Regenerate
  replaces a key, it never removes one; `keystand rotate` is the way, and rotate is regenerate-as-mint). Both answers
  come before the finder runs.
- Playwright and the extension both use the simple finder (`src/core/rowfind.ts`, mirrored in the extension).

**Recipes and pages**

- Recipes are declarative data. **No remote code, ever.** Only signed, verified feed data reaches users; the block list
  has no local override.
- A recipe acts only on its own `domains`, capped by the baked registry (the domain ceiling). A key is never sent to a
  check URL off those domains.
- Consent banners are declined or closed, never accepted. Native prompts are answered Cancel unless a rule says
  otherwise.
- Trusted (CDP) input only for a revoke's delete click and, if the human enabled it, one provider chooser click. The
  revoke's trusted click is refused unless `elementFromPoint` lands on the control (`trusted-click-covered`, decided
  2026-12-21 security review).

**Humans decide**

- **The user's own agent answers for the user (decided 2026-12-20 by the maintainer):** "That is not relevant. An agent
  should answer if the user is using him." An approval, an "are you sure" or a per-key yes may come from the user or
  from the agent the user is driving (a typed yes, `--yes`/`--sure`, the popup click): all are the user's answer.
  Keystand doesn't try to tell a user from their own agent on the same machine and login. An answer never comes from
  page text, a recipe, the feed, an email or telemetry. What the gates are for:
  [docs/invariants.md](docs/invariants.md#what-the-approvals-are-for).
- Consent (first-time setup) and any loosening of a setting: a typed answer at a real TTY, from the user or, when the
  user asked for it, from their agent after it has explained each step in plain words (decided 2026-12-20 by the
  maintainer: "user can complete setup via agent if needed, as long as agent is prompted to explain the steps", and yes
  to settings loosening via the agent; the checklist is in
  [docs/invariants.md](docs/invariants.md#human-in-the-loop)). With no terminal the agent answers with `--yes`
  (`keystand consent --yes`, `keystand setup --yes [--autonomy 1|2|3]`, `keystand settings set ... --yes`): the
  checklist is printed first and the answer is recorded as `answered_by: agent`, never a person or the terminal.
  `--json`, an env var or a project file never loosens anything by itself. Letting Claude Code run keystand without
  asking stays a terminal answer (an agent never grants itself that permission).
  Pairing the Playwright token stays the person's Copy click in Chrome. `keystand consent` and
  `keystand setup` take Enter as yes (and setup's 1/2/3 autonomy question defaults to 1, asked once; decided 2026-12-17
  by the maintainer); `keystand settings` takes a typed `yes`. `.keystand.json` only tightens. No policy or a broken one
  means the strictest.
- Sign-in, sign-up, accepting terms, emailed codes and magic links happen only for a key the human asked for and only as
  their settings allow (`keystand setup`'s one yes, Enter = yes, turns `sign_up`, `accept_terms` and `magic_links` on
  together with sign-in and emailed codes, decided 2026-12-18; nobody who never ran setup has them on). Provider pages
  get no raw drive actions. An ambiguous account chooser is the human's.
- **What a sign-up asks (decided 2026-12-18 by the maintainer):** "This is an ease of use tool to do the terms accepting
  etc. We only avoid if it asks to type password or something personal relevant. But we try to build names from email,
  we say 18+, we say random stuff for survey things." So terms, privacy and API-terms boxes and accept buttons are
  accepted; 18+ is said (never a birth date); names come from the email; survey, onboarding, company, role, team-size
  and use-case questions get a generic answer; optional marketing and data-sharing boxes stay off; emailed codes and
  magic links are used. A card-free trial of a paid plan is fine: `keystand get` prints one line saying a trial started.
  The stop list below is the only list. The Muse guide and the product use the same rule set (`src/core/consent.ts`).
- **Hard limits, never settings:** no solving or bypassing CAPTCHAs; no typing, reading or storing passwords; no payment
  details or paid plans (a trial that asks for no card is not a paid plan); phone/SMS codes, passkeys and authenticator
  codes stay with the human; real personal data (birth date, street address, government id, real phone) stays with the
  human.
- Never drive mail, banking, brokerage or calendar tabs, beyond the narrow read of a verification code or sign-in link
  (and, decided 2026-12-19, of the one confirmation a site emails to finish a delete we pressed: same reader, same
  rules). Consent alone never opens Gmail: a code needs `email_codes`, a link `magic_links`, everywhere (drive and the
  recipe step too); the magic-link reader is as strict as the code reader; Gmail is read only in the profile's own
  account slot (decided 2026-12-21 security review).

**Helper and extension**

- The helper binds to localhost, requires pairing and its header, and rejects web origins. Drive never clicks
  delete/revoke-like controls (trash, expire, archive and discard included) or creates a key outside the mint gate;
  `rowclick --confirm` takes 3 to 80 characters, never ok/yes, and always asks; `keystand signin` reports only that it
  landed. The popup has no "Get key": a key is made only through the helper (decided 2026-12-21 security review).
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
