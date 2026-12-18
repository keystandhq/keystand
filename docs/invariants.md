# Invariants: the full rules

The full text of Keystand's rules, with the mechanism detail. [CLAUDE.md](../CLAUDE.md) has the short form. Where the
short form leaves something out, this file still applies. Many mechanisms below are described as the Keystand extension
does them; the Playwright runner keeps the same recipe rules itself ([browser-backend.md](browser-backend.md)).

## Core concepts (short)

- **Recipe resolution:** user (`~/.keystand/recipes`, always wins) → dev (the checkout's fetched `recipes/`, only with
  an explicit `KEYSTAND_DEV=1`, never just because it runs from a checkout; `deno task serve` and the test tiers set it;
  not fetched = no dev recipes) → official (newer of the verified feed cache and the bundled snapshot). Helper jobs
  carry the resolved recipe; **never fall back to another recipe mid-run** (it could mint twice).
- **Domain ceiling** (`src/core/ceiling.ts`): every resolved recipe, whatever its source, keeps only the declared
  domains under the baked registry's domains for its site (`src/generated/sites.ts`, from `sites/registry.json`;
  multi-tenant roots such as `atlassian.net` match only themselves). A site the registry doesn't list keeps its own
  domains but gets no automatic key check. Check templates may name only the env vars on `CHECK_ENV_ALLOW`.
- **Recipes live in `keystandhq/keystand-recipes`**, not here. `recipes.lock.json` pins the commit;
  `deno task
  recipes` puts it in `recipes/` (a clone; the test tiers and recipe-reading tasks do it first). Edit
  recipes inside `recipes/`, commit and push there, then `deno task recipes update` (lists sites added/removed/changed)
  and commit the lock. Never let recipes float: `recipes_lock_test` fails, naming the state, until `recipes/` is the
  locked commit.
- **ENGINE** is 14 in `extension/background.js` and `src/core/resolve.ts`. Bump both when the engine learns a field an
  older engine would get wrong, and add a row to `ENGINE_FEATURES` (`src/core/recipe/features.ts`). The helper refuses
  jobs an extension is too old for. 12: `revoke.mode: "page"` (the row's own link opens a page with one confirm button;
  [recipes](recipes.md#one-key-sites-and-page-revokes)) and `oneKey`/`create` (rotate revokes first, then creates). 13:
  `optional` on a click/fill before the mint (a new account's first-time setup step, skipped when its control isn't
  there). 14: `revoke.expire`, `goneStatus`, `inlineConfirm`, `overlayConfirm` (Playwright runner only; the extension
  refuses them).
- **Feed trust:** pinned `TRUSTED_KEYS` (the `{"UNSET": ""}` placeholder disables the feed); anti-rollback on `version`;
  only `canary|minted|key|start-to-revoke|lifecycle` recipes ship, notes stripped (`key` = sign in, create, delete the
  key; `start-to-revoke` = the same from sign-up; `lifecycle` = sign-up through deleting our test account; all three
  ship as `lifecycle`, the word installed copies know). **The extension never fetches the feed or any recipe** (Chrome
  Web Store remote-code rule): it has the verified snapshot in its package (`bundled.js`) and the recipe each helper job
  carries; only the helper pulls the feed. No expiry (by decision). The feed's signed `blocklist`
  (`src/core/blocklist.ts`, fixed reason codes) is the kill-switch: the helper refuses blocked sites' gets, jobs and key
  checks (kind `blocked`); a feed without the field never lifts a block; no local override.
- **Release trust:** `SHA256SUMS` is signed (SSHSIG + raw Ed25519) by a release key separate from the feed key, pinned
  in `tools/release_sign.ts` and `site/install.sh`, which refuses an unsigned release. The release key is used offline
  by the maintainer only, never a GitHub secret; CI attests build provenance. Users' side: SECURITY.md "Verifying
  Keystand"; maintainer's: [docs/release.md](release.md#the-release-key).
- **get:** reuse (ledger pointers, value re-hashed, recipe `check`) → adopt (Keystand-marked items in readable stores) →
  mint. More than one matching live key → `needs_human` with candidates, never a silent pick.
- **Onboarding** ([docs/onboarding-init.md](onboarding-init.md)): `init` reports how a folder stores and reads secrets
  (names only) and _suggests_ a store; it edits only run scripts/README/`.env.tpl`, after confirmation, never app code.
  `copy --migrate` deletes a source only after a verified copy, through its adapter. The project root is the nearest
  `.keystand.json` up to the git top level (one per monorepo app).
- **Exit codes / output:** `keystand.result/1` with status `ok|partial|needs_human|error`; exit 0 ok, 2 needs human, 3
  partial delivery, 1 error.
- **Perms and scope** record what the user, recipe or import said. Keystand never verifies them with the site.

## Rules that must never break

### Secrets

- **The agent never sees a key.** `look` and `rows` mask key-like strings; `get`/`readkey` write only to the configured
  stores and print the env var name, a hint and where it went. There is no agent-facing reveal command.
- Never echo, log or commit a key; never put one on a command line or in a child's env. No exceptions: `netlify` goes
  through `env:import` of a 0600 temp file (or Netlify's API with a `context`) and `latchkey` through Node + latchkey's
  exported `runCli` with the key on stdin. `allow_argv_secrets` is retired (read, ignored).
- **Never write any part of a real key** into recipes, notes, `regexFrom`, briefs, docs, fixtures or commits: not the
  key, not its first/last characters, not the masked display a dashboard shows. Refer to a key by its ledger id or
  label; the ledger's local `hint` is the only place a masked hint lives. Examples use obvious placeholders
  (`hf_abcd…wxyz`); recordings use `@@FAKEKEY(prefix,len)@@`. Enforced by `tools/pii_check.ts` (`deno task pii`; the
  pre-commit hook, which checks the staged content: `git config core.hooksPath tools/git-hooks` once per clone).
- Secrets travel as `Secret` (redacted repr; refuses copy/serialisation); `.reveal()` only into stdin, a request body or
  a 0600 temp file (`~/.keystand/run/`, deleted in `finally`).
- `src/helper/stores/runner.ts` is the only subprocess path for stores: `shell=False`, absolute binary, env built from
  scratch plus that store's allowlisted auth vars, stdin or `/dev/null`, own session, timeout kills the group, output
  redacted in raw/base64/hex/urlencoded/JSON forms. It refuses a secret in argv or env.
- A pasted key (finish by hand) goes popup → background → localhost HTTP body only.
- `net-hook.js` reads response bodies only while armed by a run (nonce, URL prefix on the recipe's domains, 3-minute
  expiry), keeps one string in a closure and never logs or posts it.
- Tool output reaches the user only as a redacted one-line reason. Run errors carry a fixed `kind`, step index and
  action, never page text.

### Ledger and stores

- **The ledger holds no file paths and no secrets**: identity and origin (`site`, `account`, `label`, `hint`, `sha256`,
  `siteRecord`) plus pointers (`store`, `loc`, `scope`; `.env` by project id). `Ledger.save` refuses a path-like
  pointer. The ledger must not be a map to secrets.
- Keep the site's masked display verbatim (`siteRecord.display`). Don't add a second hash.
- Built-in store adapters only: **no webhook/http/exec/script store and no plugin loading, ever.** Only the global
  `~/.keystand/config.json` may define stores, endpoints, binaries or env forwarding; `.keystand.json` may only choose
  among enabled stores. **No `KEYSTAND_*` env var selects or redirects a store.**
- The Keychain (secret-tool on Linux, the Credential Manager `wincred` on Windows; the "recovery store") is one of every
  project's stores by default; the user can turn it off (`"keychain": false` in the global config, or for one project in
  `.keystand.json`). It is always the safety net: if a mint's delivery to every chosen store that can read a key back
  fails, the key goes to the Keychain temporarily (pointer `temp`), the row keeps its `pending` deliveries, and `sync`
  deletes that copy (our marker and matching id only) once the key is where the user wanted it. A key shown only once is
  never lost. No plaintext-file fallback: with no Keychain and no chosen store that can read a key back, Keystand
  refuses to mint. `import` respects the setting too (Keychain off: the chosen readable stores, no safety net; none:
  exit 2).
- Before a mint every target store must be ready, else exit 2. A `pending` ledger row is written before the mint. **The
  mint is never retried automatically**; failed deliveries go to `pending` for `keystand sync`. If a key exists but its
  stores are locked, refuse to mint a duplicate (`--new` overrides).
- Deleting from a store: only items carrying a Keystand marker (any of keystand/keyrack/keygal) and the matching ledger
  id; a `.env` line only if its value still hashes to the ledger's sha256; a write-only deploy secret only if no newer
  Keystand key took the name.
- Every identifier is allowlist-validated at the helper/CLI boundary and again in the adapter; ledger pointers are
  re-parsed strictly before use.

### Recipes and the engine

- **Chrome Web Store invariants** ([docs/store-listing.md](store-listing.md)): the extension fetches nothing but the
  helper on 127.0.0.1 (plus one keepalive WebSocket to its `/ws`, which carries no jobs: Origin, Host and a
  pairing-token hello are checked); no always-on content scripts (`net-hook.js`/`clipboard-hook.js` are registered on
  demand by `hookSites` for the domains Keystand ran on, never Gmail/providers; `recorder.js` is injected into the learn
  tab); the only browser setting it changes is `contentSettings.popups`: one rule for the site being signed in to, set
  only with the human's `sso_popups on` for the one provider press and cleared right after (also on worker start);
  nothing happens before the one consent to automation on the setup page (`consent.version` = `CONSENT_VERSION`; it
  covers reading emailed codes, the CLI's `email_codes`/`magic_links` are the switches; once paired the helper records
  it in `~/.keystand/consents.json`). Keep the permission table in store-listing.md matching the manifest.
- **Recipes are declarative data; no remote code, ever.** The feed only adds data the engine interprets (`textRe` is
  data too: lint-limited, anchored).
- **A recipe acts only on its own `domains`**: the extension refuses goto/click/fill elsewhere (login/SSO pages exempt),
  and the helper never sends a key to a `check.url` off those domains.
- **Never click a `mints` step twice** unless nothing at all happened after the first click (`clickUntil`: same URL,
  nodes, text, dialogs and request count). readKey takes only a key that appeared after the mint, except
  `readKey.existing` (engine 10, a site with at most one key per user that the recipe only shows): then only the one
  element its selector names or the mint click's captured prompt, exactly one key-shaped candidate, and the mint click
  may not generate/regenerate. `click.capturePrompt` reads (never fills) one `prompt()` on the recipe's domains during
  that click and answers it Cancel ([docs/native-prompts.md](native-prompts.md)).
- **Confidence is never upgraded.** `certain` comes from the before/after diff at creation; `strong` means the mask fits
  exactly one row with at least 6 random characters visible. An internal-ID match only pins the row. (The one exception:
  a human's `match --pick` in a TTY may lift to STRONG, never to certain/EXACT.) A row `discover` wrote
  (`origin: "discovered"`, `valueKnown: false`, `matchedBy: "discover"`) is a key the user made: its `strong` /
  `siteKeyId` only pins the row and is never consent to revoke it. `revokeGate` allows revoking one only pinned by the
  site's own key id (never a name alone), exactly one row, every Revoke check below unchanged, and only with consent
  (D30, rewritten 2026-12-17, decided by the maintainer): unused 30+ days (or never used) = a popup click, or
  `revoke_approval trusted`; used in the last 30 days, or undated by the site = a **warning, not a refusal**, but only a
  person's explicit yes covers it: the popup card for that one key (name, the mask as the site shows it, last-used date,
  "used N days ago; apps using it will stop working"), or a human typing yes at a real TTY in the CLI (never `--json`,
  an agent or MCP). `revoke_approval trusted` never covers a recently used or undated found key (`revokeTrusted`, and
  `revokeGate` refuses an approval `bySetting`); `trusted_own` never covers a found key.
  `keystand revoke --site S --discovered` is the walk-through (docs/cli.md). Checked before any other shortcut.
- Clicks prefer elements inside an open dialog. Links with `target` open in the same tab.
- Login detection: a password field alone isn't a login page; it takes a login-like URL, or a password field with a
  sign-in button, no change-password fields and no app navigation.
- Consent banners are declined or closed, never accepted. Promo modals are closed with their own close control; nothing
  else inside them is clicked.
- Trusted input (CDP through `chrome.debugger`, attached per job, detached in `finally`) is the last escalation after a
  bare click and a pointer sequence had no effect, and only for: a revoke's delete click (always), and, with the setting
  `trusted_clicks chooser` (off by default; a human loosens it at a TTY), ONE click on a provider's sign-in page
  (Google/GitHub/Microsoft) on the profile's own exact-email account row or that page's single Continue/Accept, verified
  with `elementFromPoint`. Never for mints, fills, passwords, CAPTCHAs or anything else (decided 2026-12-07).
- A link that only _names_ an action is not the control (e.g. a "Delete API key" `<a>` that opens the docs).
- **Native prompts** ([docs/native-prompts.md](native-prompts.md)): every get/revoke tab is guarded (debugger attached
  at tab creation, detached in `finally`; a watchdog for a tab that stops answering). A native dialog is answered
  Cancel, never accepted blindly: OK only for a confirm whose message contains the recipe's `nativeConfirm` text ("OK"
  alone accepts nothing); beforeunload Leave only while Keystand itself navigates or closes that tab. File pickers and
  HTTP auth are cancelled (no file, no credentials), certificate errors reported, never bypassed. Anything unanswerable
  ends the run with kind `native-prompt` and the prompt's kind only (no page text) → `needs_human`; nothing more runs in
  that tab.

### Revoke (row-scoped, every check must pass)

- **Row choice: similarity (decided 2026-12-18 by the maintainer).** This replaces the earlier "certain or strong
  confidence" gate, the exactly-one-identity-match rule and the name-whole veto for choosing the row. The maintainer's
  words: "Have a key similarity system, a probability based on the info there is. And under a probability just have
  keystand ask are you sure, but which still just needs a yes"; "name matching rule is ruining our life"; and, of what it
  costs, "Loosened for every user". Code: `src/core/similarity.ts` (scoring, `decideMatch`), the same function in
  `extension/engine.js` `listKeyRows` (between the `ks-similarity` markers; `tests/deno/similarity_test.ts` runs both on
  the same vectors), used by the Playwright runner (`revoke_row.ts`) and the extension job alike.
  - Signals and weights (a row's score is their sum, capped at 1): the site's own key id on exactly one row = 1.0
    (decisive; the same id on several rows adds 0.4); a mask equal to the ledger's +0.5, one half of a one-piece mask +0.3;
    our name whole as text and as drawn (or alone in its own element) +0.5, a name glued to a badge but whole as drawn
    +0.35; +0.2 when no other row has it; +0.1 when Keystand generated the name at random (`labelGenerated`); +0.05
    when the rehearsal found it (`rehearsal.found`); the recorded row text +0.3; created near the mint (36 h) +0.1 and +0.05
    when it is the only row made near it; last used "never" +0.03; the row's position recorded at the mint +0.05. A row whose
    id or mask is another key's is capped at 0.3. **Partial or prefix names (`ab` inside `ab12`, `.bak`, `-2`, a zero-width
    joiner) score nothing for the name.** Below 0.15 a row does not resemble our key at all.
  - Decision (`HIGH` 0.85, `MARGIN` 0.25, `FLOOR` 0.15): top at or above HIGH and at least MARGIN ahead of the runner-up
    (a runner-up under FLOOR does not count) = delete that row, no question. Top and runner-up within MARGIN, both at or
    above FLOOR = a tie: nothing is deleted, the row is picked with `keystand match --pick`. Otherwise top between FLOOR and
    HIGH = nothing is deleted and a person is asked. Top under FLOOR, or no rows = refused.
  - **Who says yes: a double question (decided 2026-12-18; the maintainer: "It's not just a person who should answer.
    It's just an are-you-sure question: a double question.").** Below the threshold the first answer is the ask:
    `needs_human`, reason `confirm_match`, with the row's own words (masked), its date, the score, its fingerprint (its
    text without ticking times, and its mask) and a single-use `confirm_token`. **Any caller (a person, an agent,
    `--json`) may answer by repeating the question explicitly: `keystand revoke <id> --yes --confirm-match`**, or
    `confirm_match: true` (optionally with `confirm_fp` and `confirm_token`) in the helper request. A plain `--yes` alone
    never deletes below the threshold. At a terminal the prompt "Are you sure you want to revoke this row? Type yes:"
    stays. No setting (`revoke_approval trusted_own` and `trusted`) covers it.
  - The confirmation is bound to the key id and the fingerprint of the row the ask showed, valid 5 minutes, used once
    (any answer, right or wrong, uses it up; a newer ask for the key replaces an older). With no ask before it, or with
    another row's fingerprint, a replayed or made-up token, it is `needs_human` (`confirm_invalid`) and nothing is
    pressed. The page scores again right before the click and refuses if that row is no longer on top. The extension path
    goes through the same helper ask, so it gets the same `needs_human` with the two-flag command (an old extension that
    ignores `similar` keeps the old strict rules). The revoke result carries `similarity` (the score), `matchedBy` and
    `confirmed` (`person` for a typed yes at a terminal, `double-confirm` for `--confirm-match`, `none`).
  - A name chosen by the user or an agent (`--label`) is a normal signal, no longer a veto (decided 2026-12-18): name .5 +
    unique .2 + created near the mint .1 + only new row .05 + never used .03 = 0.88 deletes without a question
    (`tests/deno/similarity_test.ts` pins it); without the dates it is 0.7 and asks.
  - The score is computed once per revoke attempt, never raised on a retry, and a failed revoke is not retried. The
    key's history (`revoke row chosen`, `revoke row not chosen`, `match scored by similarity`) and the revoke result's
    `matchedBy` carry `matched by similarity 0.xx (signals: ...)` so proofs made before and after this rule can be told
    apart. Metadata only: scores, signal names, never a key.
  - Not changed: exactly one row is pressed per revoke, one at a time, never retried; the row is re-scored right before
    the click (a changed list or a moved row refuses); the confirm dialog or page must belong to that row and show no
    other key; native confirms OK only on the recipe's exact `nativeConfirm`; no bulk control (select-all, delete selected,
    revoke all, regenerate/rotate on a one-key site) at any score; verified gone afterwards; site first, then stores.
  - A key Keystand never held (discovered, imported, adopted) still needs the site's own id and a person's consent;
    one used in the last 30 days (or undated) still needs that person's explicit yes. Similarity never replaces either.
  - A made key with no pinned row (`similarityPin`) is found by the same rule; `nameAlonePin` stays for older entries.
  - The older identity rules below (id, mask, row text, textId) still produce the ledger's facts, and the checks of an
    old page that cannot be scored (an engine without the rule: the extension is older) stay as they were.
- (The ledger's identity, as facts for the score; it no longer vetoes by itself.) The row identity is known (`siteRecord.rowBy`): the site key ID; or, when the page has no non-key-like ID, a masked
  display exactly one row shows (and, with the key, exactly one display fits); or the recipe's `rowText` filled with our
  label and key suffix (or our label alone when the site shows no mask: it names the key, the one row that shows it,
  checked again just before the click), found in exactly one row; or (`textId`, pinned at creation) the site's key ID
  shown only as text, which no other row shows, with no 5 characters of the key, AND our key's name in that one row and
  no other. Never a row position (a name is a signal, scored as above). The revoke opens `siteRecord.listUrl` (the keys list the row was seen
  on: https on the recipe's domains, origin + path only, nothing of the key) when kept, else `keysPage`.
- Every other identity the ledger has (`expectDisplay`, `expectRowText`, the key's name) is checked in the page
  **before** the row is clicked. Structural attributes (`data-component`, `data-source-file`, test ids, CamelCase
  component names) and an id shared by several rows are never a site key ID.
- The row button is the only match in that row; the menu item is in the menu that button controls; the confirm button is
  looked for only in the one dialog that opened after the click, never on the page behind it. A dialog that shows a key
  name or a (masked) key must show ours and no other row's, else `revoke-refused`.
- A native confirm is answered OK only when its text matches. A dialog that opens when the recipe has no `confirmButton`
  stops the run (`confirm-unhandled`), never counted as success.
- A revoke is never retried: refusals are final, an unacknowledged revoke job is failed (not requeued), a timed-out one
  is withdrawn, and only one revoke runs at a time, in its own tab.
- The row is verified gone afterwards (empty-state rows like "No tokens yet" are not rows). The exceptions are the
  engine 14 revokes, which only the Playwright runner does: a site with only an expiry is proved by the helper with the
  key itself (2xx before the press, 401 twice in a row after it); see [browser-backend.md](browser-backend.md).
- `revoke.mode: "page"` (engine 12; a row link that opens a confirm page): the row is found by exactly the rules above;
  nothing is clicked in it. The link is that ROW's own `href` (never built; https, on the recipe's domains), opened in
  the revoke's own tab; the page must say what `confirmPageText` expects, its address must carry the site key id (or it
  must show our name or masked display), never another row's name or mask or several keys; exactly one confirm button
  (not a link, not in the nav) inside one form is pressed once (a lost answer after the press is uncertain, never
  repeated); the row must then be gone from the keys list itself (an empty page elsewhere proves nothing).
- `revoke`: the website first (stop if it fails), then every store pointer, recovery store last. A one-key site
  (`oneKey`) `rotate`s the other way round: pending ledger row, the site row only (every store copy stays), then the new
  key through `create`, its check, its delivery, and only then the old key's copies are cleared. A failed revoke makes
  no key; a failed create is never retried.

### Helper and jobs

- Bind to localhost only and require the `X-Keystand` header (old `X-Keyrack`/`X-KeyGal` accepted). Reject web origins
  (only `chrome-extension://` or no Origin). `/request` is CLI-only. The helper also needs pairing. A `/next` poll
  speaks for its pairing's profile (not its header); `/ack` and `/result` only from the extension the job was handed to.
- Jobs must be acked within 5 seconds or the helper requeues them (revoke excepted, above).
- Drive tabs: `--session ID` gives each agent its own work tab; get/revoke jobs run in their own tabs, which a drive
  session never adopts; a command resolves its tab by session id, never "the active tab", and only `open` makes one.
  Nothing is clicked, typed or read while the page is hidden: the tab is made active in its window first (the window
  focused only if still hidden) and the human's tab given back after ([docs/tabs.md](tabs.md)); a visibility refusal
  comes only after animations settled. A drive `click` on a delete/revoke-like label is refused (403 `drive-refused`;
  use `rowclick`, which pins exactly one row): every drive open/click/fill passes `learnStepProblem`, learning or not.
  Drive clicks also match `data-identifier`/`data-email`/aria-labels (account choosers).
- Check requests send `User-Agent: keystand/0.2`; a 403 with an HTML/CDN challenge body is `unknown`, not unauthorised.
  `invalid` needs two unauthorised answers 10+ minutes apart.

### Human in the loop

- **Approvals are settings** (decided 2026-12-07; [docs/settings.md](settings.md)). `keystand settings` shows them
  (`--json` for agents); defaults for a new install are the safe ones: `sign_in` on, `sign_up` off, `accept_terms` off,
  `email_codes` on, `magic_links` off, `sso_providers` all, `mint_approval popup` (popup|terminal|trusted),
  `revoke_approval popup` (popup|trusted_own|trusted), `delete_click_approval popup`, `recipe_review popup`,
  `consent basic_only` (basic_only|any), `sso_popups off` (on: a site's pop-ups allowed for one provider press). With
  `mint_approval trusted` (set by the human) agents may create keys without asking; with `popup`/`terminal` they ask the
  user first. With `revoke_approval trusted_own` agents may autonomously revoke a Keystand-made key whose row they can
  pinpoint (by site key id, or label plus key suffix); anything else they ask about unless it is `trusted`. Same rules
  for every setting: loosening only by a human at a real TTY typing `yes` (never `--json`, no flag; the one exception is
  `keystand setup`'s first-run 1/2/3 question, where Enter is 1 = `trusted-defaults`, decided 2026-12-17); per-profile
  `profilePolicy`; `.keystand.json` only tightens; no env var loosens; computed at hand-out for the profile that runs
  the job; no policy or a broken one = the strictest. `settings set --all trusted-defaults` loosens the usual set with
  one yes. A setting only changes who consents: every row, domain, mint-once and injection check still runs, and a
  session that saw hidden instructions to an AI agent always asks in the popup.
- **Terminal consent** (2026-12-16): `keystand consent` (and `keystand setup` step 1) records the same agreement the
  extension's setup page asks for, as Enter or `y` at a real terminal (never `--json`, never an agent): one row in
  `consents.json` (profile `terminal`, version `terminal-2`; `terminal-1` rows stay valid but carry no age statement).
  The Playwright way has no page, so `pair playwright` and a Playwright `get` refuse (kind `consent`) until it exists.
  The extension's own page stays: the Chrome Web Store wants the disclosure in the extension. Docs:
  [docs/playwright-ux-plan.md](playwright-ux-plan.md).
- **Hard limits, never settings:** CAPTCHAs are never solved or bypassed; a password is never typed, read or stored;
  payment details and paid plans are never entered or accepted; the agent never sees a key value. Phone/SMS codes,
  passkeys and authenticator codes stay with the human too.
- **Agents may sign in and sign up** (decided 2026-12-06; with `sign_up` on, a sign-in that doesn't get in tries the
  site's own sign-up page once, and the run records signed up / signed in / already signed in / unknown, decided
  2026-12-17) when it's needed for a key the human asked for: provider SSO, email codes, magic links (only with the
  `magic_links` setting on, default off: exactly one https sign-in link on the recipe's domains, from the recipe's
  sender, opened in the run's tab), Chrome-filled passwords, and accepting a site's terms or a basic-identity consent
  (name, email; GitHub App and Microsoft offline-access boilerplate only alongside basic identity; broader consent only
  with `consent any`) during sign-up. An unambiguous "I am 18 or over" box or button is part of accepting the terms
  (2026-12-16; never a birth date) and is pressed only when the person's own consent includes the age statement ("You
  are 18 or older. When a site asks during sign-up, Keystand confirms that for you."; extension `automation-3`, terminal
  `terminal-2`): the helper puts `age_confirmed` in the job policy from that consent row, it is not a setting, and
  without it the run stops at that control (`age-statement`). Each accepted terms page or consent is recorded in the
  key's history. A site's updated terms on an existing account are accepted too, with `sign_in` and `accept_terms`
  (decided 2026-12-07). Always the human's: an account chooser without exactly one match for this profile. Design:
  [docs/agent-sign-in.md](agent-sign-in.md) (built in the extension, `extension/signin.js`, 2026-12-07; live test
  pending).
- Sign-in/sign-up are gated by `policy` settings; only a human at a TTY can loosen them; projects and env can only
  tighten. A job without a policy (an older helper) gets none: the extension just waits.
- Per Chrome profile: global-config `profilePolicy` overrides `policy` for jobs that profile runs (looser or tighter;
  computed when the job is pulled, an unknown puller gets the strictest); any change that loosens any profile's
  effective value needs a human typing "yes" at a TTY.
- The extension detects login and re-auth pages, tries the sign-in routes the policy allows, and otherwise waits (badge,
  window focused).
- Drive on sign-in pages (`keystand`, 2026-12-07): `keystand signin [--route sso|email|autofill]` runs that same routine
  on the session tab with the profile's policy (computed at hand-out; none = deny). On the site's own login pages
  snapshot/look/click/fill work only when the policy allows (sign_in, or sign_up on a sign-up page); never a password
  field, a stop-line page or control, or any fill but `{email}` / `{code}`. Provider pages (Google, GitHub, Microsoft)
  get no raw drive action, only `keystand signin`. Sign-in steps are never recorded into a recipe.
- **Finish by hand:** a run that fails at or after the mint step may have made a key, so it is never retried. The job
  carries a single-use token (helper memory, 30 minutes); `get` returns `needs_human`; the popup shows a password-type
  paste box; `POST /manual` (extension origin only) validates prefix, key pattern and `check`, then delivers, replacing
  the pending ledger row. A popup run (no job token) that fails at or past the mint gets no paste box: it points to
  `keystand add <site> --browser`. Recipes taught in the popup stay in that browser.
- Never drive sensitive tabs (mail, banking, brokerage, calendar) beyond what a task needs. The `gmailCode` step only
  reads the profile's own Gmail search page for a verification code (and the magic-link route only the newest message
  from the recipe's sender; with no sender named, the email-code route reads only the search result rows after its own
  send-code press and takes a code only from exactly one message naming the site, else stops: docs/agent-sign-in.md
  "Finding the code's sender"); mail/calendar/banking hosts are refused for drive and probe.
- The extension lives in the human's main Chrome profile. Claude in Chrome may be connected to a different profile;
  don't assume they're the same browser. Several profiles: the helper routes by profile and never guesses
  ([docs/cli.md](cli.md#several-chrome-profiles)).

**Teaching a site:** `keystand learn` ([docs/recipes.md](recipes.md#teaching-a-new-site)). **Stop before the final
create click unless the human approved a key on that account** (or `mint_approval` is `trusted`). Site-specific lessons
go in the recipe's `note`. A first-party recipe is published by committing it in the `recipes/` clone (keystand-recipes)
and locking it here ([docs/recipes.md](recipes.md#where-recipes-live)).

## The website (`site/`)

- `deno task site` builds `site/dist` with `site/build.ts` (zero deps; target `https://keystand.dev` on Cloudflare
  Pages, `SITE_URL` overrides): one page per `site/data/<site>.json`, joined with its brief and recipe level/date (never
  recipe notes; from the fetched `recipes/`, so `deno task site` fetches the locked keystand-recipes commit first), plus
  `llms.txt`, `get/index.json` and a `.md` twin of every page (a key page lives at `/get/<site>/`, mirroring
  `keystand get <site>`; `_redirects` sends the old `/keys/` URLs there). `site/docs.ts` renders `/docs/` from
  `docs/*.md` and the CLI usage block (a test fails if a command has no entry); `site/lib.ts` holds the layout and the
  styles from `design/tokens.css`; `/terms/` comes from `legal/terms.md`.
- Key pages: the how-to question is answered with at most 6 one-line manual steps, then always the Keystand command; no
  HowTo schema; no key formats anywhere on the site (both tested).
- Each key page may carry a `snippet` (one official, source-cited call that reads the recipe's own env var; at most 14
  lines, no key-shaped text) and `errors`; draft them into `site/drafts/snippets/`, then
  `deno run -A
  tools/snippets_merge.ts [--apply]` validates and merges. `tools/og_images.ts` (macOS) makes the
  per-site social card `site/static/og/<site>.png`. Fonts are self-hosted (`site/static/fonts/`); `site/static/_headers`
  sets the security headers, CSP and caching on Cloudflare Pages. The sitemap's `lastmod` comes from git
  (`--allow-run=git`).
- `review: "pending"` = built but noindex and unlisted until a human approves.
- Voice and hard rules: `site/STYLE.md`.

## Conventions

- The Deno build has zero dependencies (not even `@std`); the extension is plain JS (TS sources in `src/extension/` are
  built, the rest has no build step); tools are Deno scripts (`tools/*.ts`). No Python. Keep both sides small and
  readable.
- In-page functions (`doStep`, `readKey`, `listKeyRows`, `describePage`, `pageAccount`) must be self-contained; they are
  serialised into the page.
- Paths are relative to the script, never a hardcoded checkout folder.
- Commit with descriptive messages; `origin` is github.com/keystandhq/keystand. Issues go to `keystandhq/keystand`.

## Renamed (compat)

Keystand ← Keyrack (2026-12-06) ← KeyGal (2026-12-05; stores were "sinks"). Every reader still accepts the old names.
Code: `src/core/compat.ts`; tests: `tests/deno/compat_test.ts`.

| Thing                  | Written now                                | Still read                                                               |
| ---------------------- | ------------------------------------------ | ------------------------------------------------------------------------ |
| Data dir               | `~/.keystand`                              | `~/.keyrack` and `~/.keygal` (moved once, left as symlinks)              |
| SQLite ledger          | `keystand.db`                              | `keyrack.db` (renamed on open)                                           |
| Project file           | `.keystand.json`                           | `.keyrack.json`, `.keygal.json`                                          |
| Env vars               | `KEYSTAND_*`                               | `KEYRACK_*`, then `KEYGAL_*`                                             |
| HTTP headers           | `X-Keystand*`                              | `X-Keyrack*`, `X-KeyGal*` (CLIs and extension send both for one release) |
| JSON schemas           | `keystand.*/1`                             | `keyrack.*`, `keygal.*`                                                  |
| Keychain service       | `keystand`, `keystand-fingerprint`         | `keyrack`, `keygal` (read/delete; salt copied to new name)               |
| Store item markers     | keystand spelling                          | keyrack and KeyGal markers (ours if any marker + matching id)            |
| Config / ledger fields | `stores`, `store_options`, pointer `store` | `sinks`, `sink_options`, `sink` (forever)                                |
| Recipe v2 step names   | `keystand.*`, extras `keystand`            | `keyrack.*`                                                              |
| Feed                   | `recipes.keystand.dev`                     | `KEYSTAND_FEED_URL` > `KEYRACK_` > `KEYGAL_` override                    |

**Restart a running helper after upgrading** (`keystand serve`): a helper started before the rename keeps its SQLite
handle on the old `keyrack.db` (it survives the rename to `keystand.db`) and its old code writes old names. The README's
upgrade note says the same.

The old CLI names (`keyrack`, `keygal`, `keystand-py`, the hidden `sinks` command) went with the Python build. Drop the
one-release shims (env/header fallbacks) in a later release; keep the data readers forever.
