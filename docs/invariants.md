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
- **ENGINE** is 16 in `extension/background.js` and `src/core/resolve.ts`. Bump both when the engine learns a field an
  older engine would get wrong, and add a row to `ENGINE_FEATURES` (`src/core/recipe/features.ts`). The helper refuses
  jobs an extension is too old for. 12: `revoke.mode: "page"` (the row's own link opens a page with one confirm button;
  [recipes](recipes.md#one-key-sites-and-page-revokes)) and `oneKey`/`create` (rotate revokes first, then creates). 13:
  `optional` on a click/fill before the mint (a new account's first-time setup step, skipped when its control isn't
  there). 14: `revoke.expire`, `goneStatus`, `inlineConfirm`, `overlayConfirm` (Playwright runner only; the extension
  refuses them). 15: `revoke.method: "auto"`, `revoke.emailConfirm`, `keyParts`. 16: `revoke.openVia` as a list of up to
  3 links pressed in order (navigation only; lint and the runner refuse delete-like or bulk wording in any entry), and
  `revoke.panel` (Playwright only; the extension and the helper refuse it on the extension path by name).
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
- A master key that mints other keys through a site's API (recipe `apiMint`; today the Cloudflare token creator) is
  delivered to the project's stores like any key (changed by the maintainer 2026-12-20: "Keep in project vault right
  now"; it used to be the recovery store only), under its own variable (`CLOUDFLARE_TOKEN_CREATOR`, never the app's
  `CLOUDFLARE_API_TOKEN`). It is made only by step 1 (`get <site> --creator`), never returned by any request, never in
  the ledger or output, and step 2 reads it back from its stores (ledger pointers) into memory only.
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
  nothing happens before the one consent to automation on the setup page (`consent.version` = `CONSENT_VERSION`,
  `automation-4` since 2026-12-21: it says plainly that Keystand reads a sign-in code or link, or the one confirmation a
  site emails to finish a delete it pressed, from the Gmail tab, used once in memory and never stored; an older
  agreement is kept but asks again, and the helper, `doctor` and the popup say it needs renewing; it covers reading
  emailed codes, the CLI's `email_codes`/`magic_links` are the switches; once paired the helper records it in
  `~/.keystand/consents.json`). **Consent alone never opens Gmail** (decided 2026-12-21, security review H3): reading a
  code needs `email_codes` on and reading a link needs `magic_links` on, everywhere: a job's sign-in, the recipe step
  `keystand.gmailCode`, drive `fill {code}` and `keystand signin`. Keep the permission table in store-listing.md
  matching the manifest.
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
  "used N days ago; apps using it will stop working"), or a yes for that one key in the CLI, given by the user or by the
  agent the user is driving (decided 2026-12-20, see "Human in the loop"); never a standing setting, page text, a
  recipe, the feed, mail or telemetry. `revoke_approval trusted` never covers a recently used or undated found key
  (`revokeTrusted`, and `revokeGate` refuses an approval `bySetting`); `trusted_own` never covers a found key.
  `keystand revoke --site S --discovered` is the walk-through (docs/cli.md). Checked before any other shortcut.
- Clicks prefer elements inside an open dialog. Links with `target` open in the same tab.
- Login detection: a password field alone isn't a login page; it takes a login-like URL, or a password field with a
  sign-in button, no change-password fields and no app navigation.
- Consent banners are declined or closed, never accepted. Promo modals are closed with their own close control; nothing
  else inside them is clicked.
- Trusted input (CDP through `chrome.debugger`, attached per job, detached in `finally`) is the last escalation after a
  bare click and a pointer sequence had no effect, and only for: a revoke's delete click (the row's delete control or
  its menu item, at most one trusted click, and that step is never run again; never the confirm), and, with the setting
  `trusted_clicks chooser` (off by default; a human loosens it at a TTY), ONE click on a provider's sign-in page
  (Google/GitHub/Microsoft) on the profile's own exact-email account row or that page's single Continue/Accept, verified
  with `elementFromPoint`. Never for mints, fills, passwords, CAPTCHAs or anything else (decided 2026-12-07). The
  revoke's trusted click goes only to a verified point (decided 2026-12-21, security review H2): the control is scrolled
  into view, at least 4 px, `elementFromPoint` at its point is the control (or inside it), and it is probed again from
  the ISOLATED world just before the CDP events; otherwise nothing is clicked and the revoke stops (`revoke-refused`,
  `trusted-click-covered`).
- A link that only _names_ an action is not the control (e.g. a "Delete API key" `<a>` that opens the docs).
- **The reach loop** ([docs/engine-loop.md](engine-loop.md); Playwright runner, `engine_loop on`, added 2026-12-18) only
  adds to the rules above; it loosens none. It makes **reversible moves only**, from the fixed table in
  `src/playwright/reach.ts`, on the recipe's own domains: decline or close a banner, close a covering dialog by a close
  word, tick a required terms box (only with `sign_up` and `accept_terms`), one generic answer to an onboarding
  question, Skip or Continue, go to the recipe's own keys page. It **never presses** a control named create, generate,
  new key, delete, remove, revoke, regenerate, rotate, reset, pay, buy, upgrade, subscribe, invite, connect, send, sign
  out, accept or allow (`NEVER_PRESS`), **types nothing** (no password, code, name or guess), and never touches a dialog
  that shows a key. It is bounded: 12 moves a run, the screen must change after each, no move twice on the same screen,
  no move on a screen it is not sure of. It **stops for a person**, naming the kind, on a CAPTCHA, a phone or SMS step,
  a card or paid plan, a passkey or authenticator, a password, the person's own details or an age box, a waitlist, an
  account chooser. It runs only before the create click: never at it, never after it, never across a delete. Sign-in
  screens go to the sign-in routine; a provider's page gets no move from it. A press it could not make because the
  control is covered goes to the covered-control resolver (`src/playwright/cover.ts`) and is then tried once more at
  most; a banner that only offers accept is never accepted and ends the run for a person (`banner-accept-only`). Since
  1.0.38 it also acts in the default mode (`engine_loop shadow`), only as a recovery for a step that could not target or
  press its control, or for a create button seen to be covered before anything is pressed on it, and then with its own
  table (decided 2026-12-18, "What a sign-up asks"; every consent decision is `src/core/consent.ts`'s): decline a
  banner; close or skip by a plain word, else the screen's own Continue; tick a required terms box with `sign_up` and
  `accept_terms`; say 18+ only when the person's own consent has the statement; one generic answer to an onboarding or
  survey question (never a marketing, research or data box); it types nothing and goes to no other page. Once the create
  click was tried it never runs: a mint is still never retried. No language model decides anything in a run. The mint
  and the revoke stay the fixed code they are. word, tick a required terms box and press the one Continue of that page
  or a sign-up's own "Complete sign up" (each only with `sign_up` and `accept_terms`), one generic answer to an
  onboarding question, Skip or Continue, go to the recipe's own keys page. It **never presses** a control named create,
  generate, new key, delete, remove, revoke, regenerate, rotate, reset, pay, buy, upgrade, subscribe, invite, connect,
  send, sign out, accept or allow (`NEVER_PRESS`), **types nothing** (no password, code, name or guess), and never
  touches a dialog that shows a key. It is bounded: 12 moves a run, the screen must change after each, no move twice on
  the same screen, no move on a screen it is not sure of. It **stops for a person**, naming the kind, on a CAPTCHA, a
  phone or SMS step, a card or paid plan, a passkey or authenticator, a password, the person's own details or an age
  box, a waitlist, an account chooser. It runs only before the create click: never at it, never after it, never across a
  delete. Sign-in screens go to the sign-in routine; a provider's page gets no move from it. A press it could not make
  because the control is covered goes to the covered-control resolver (`src/playwright/cover.ts`) and is then tried once
  more at most; a banner that only offers accept is never accepted and ends the run for a person (`banner-accept-only`).
  No language model decides anything in a run. The mint and the revoke stay the fixed code they are.
- **A press that could not be made**
  ([docs/engine-loop.md](engine-loop.md#a-control-that-is-there-but-cannot-be-pressed-the-press-why); Playwright runner,
  added 2026-12-19) adds to the rules above and loosens none. The create click is pressed once and gets no help after
  the press was tried: no second press, no scripted click, no press of another control in its place. Before its press,
  only looks: clear a cover, scroll, and one tick of a required terms or 18+ box by the consent rules and the person's
  `sign_up` and `accept_terms`. For other steps the last resort is one scripted click (an ordinary untrusted event;
  trusted input stays what the rule above says), never on a disabled or inert control, never under a banner, dialog,
  frame or overlay, never in a rotate run, never on delete-like words. The reason is logged as one fixed word
  (`src/playwright/press_why.ts`), never page text.
- **A click target that is not there** ([docs/engine-loop.md](engine-loop.md#a-target-that-is-not-there); Playwright
  runner, added 2026-12-19, **decided 2026-12-19 by the maintainer**). Only for a plain click before the create click,
  after the recovery had its turn, and never once the create click was tried. One control at most is pressed in its
  place, once: the same words written another way, another wording of "create a key" on a page that is the keys page by
  its heading or address with no form open, or another wording of the link to the keys page. Two that fit is none. Never
  a control with delete-like words (delete, remove, revoke, regenerate, rotate, roll, reset, expire), money, people or
  accepting; never on a person's screen; and in the form that makes a key no create-like button at all: that one stays
  the recipe's create step, pressed once, there. If the page's create button makes a key at once, the run ends as
  `create-pressed` (the create has happened; no retry). The same change lets a default-mode recovery go to the recipe's
  own keys page while the recipe itself has pressed nothing yet, press a first-project screen's own "start blank" or its
  Continue over a name the site filled in (only with `sign_up`), and press a page's own "scroll to bottom" before a
  terms box that is greyed until then (with `sign_up` and `accept_terms`). It still types nothing.
- **A leading step that is not there, on the keys page** (added 2026-12-19, branch `signin-classes`; asked for by the
  maintainer's run coordinator, not yet a maintainer decision of its own). A plain click among a recipe's leading clicks
  (before any fill, select or create, and never the last of them, which opens the form) whose control is not on the page
  is passed over only when the page is the keys page at 0.9 or more with no dialog up. Never a step whose words choose
  something for the key (a scope, a role, an expiry), never a delete-like one, never the create step or a fill; two a
  run at most. After a pass nothing is pressed under other words for the rest of that run: the recipe's opener and
  create step must be there as written. A question drawn as buttons may get up to three generic answers when the screen
  changed after each and still shows no way on; every rule of an answer holds for each. A recipe that names no sign-in
  provider is tried with Google, then GitHub, then Microsoft, as in the extension: any but Google needs `sign_up`, and
  `sso_providers` narrows the list in the Playwright runner too. Google's own rendered sign-in button (one frame from
  accounts.google.com/gsi/button on the site's sign-in page) counts as the site's Google button: one real click, by the
  same settings, nothing in the frame read; a provider's window is followed only if it appeared after our press.
- **A snapshot is words only** (`src/playwright/snapshot.ts`): what was typed into a field (a password too) is dropped
  when the page is read; key-like text and emails are masked in every name and text; the shadow and reach records in the
  dev log carry fixed words and counts, never a control's name, an address or page text.
- **Native prompts** ([docs/native-prompts.md](native-prompts.md)): every get/revoke tab is guarded (debugger attached
  at tab creation, detached in `finally`; a watchdog for a tab that stops answering). A native dialog is answered
  Cancel, never accepted blindly: OK only for a confirm whose message contains the recipe's `nativeConfirm` text ("OK"
  alone accepts nothing); beforeunload Leave only while Keystand itself navigates or closes that tab. File pickers and
  HTTP auth are cancelled (no file, no credentials), certificate errors reported, never bypassed. Anything unanswerable
  ends the run with kind `native-prompt` and the prompt's kind only (no page text) → `needs_human`; nothing more runs in
  that tab.

### Revoke (row-scoped, every check must pass)

- **Row choice: the simple finder (decided 2026-12-18 by the maintainer; design in
  [revoke-simple.md](revoke-simple.md)).** This replaces every strict row gate: pins and the "certain or strong"
  confidence, the name-whole and drawn-whole veto, fingerprint uniqueness, the mask-mismatch cap, the terminal-only yes
  with its nonce, and the ask bands. The maintainer's words: "I need that guard rethought completely. Our whole project
  is getting hurt because the way we delete keys is too guarded to do anything. Come up with something way simpler and
  more direct, less guards"; "Just allow keystand to delete keys. Any keys in there. Period. And you just have multiple
  matching tools. Nothing strict."; "It's just an are-you-sure question: a double question."; and "Are you sure only
  matters if key choice is low probability. If very sure it is the intended key, no are-you-sure needed." Code:
  `src/core/rowfind.ts`, used by the Playwright runner (`src/playwright/revoke_row.ts`).
  - Find: every row of the keys list is looked at with plain tools, in this order, and the first tool that points at
    exactly one row wins: (a) the site's own key id from the ledger; (b) our name anywhere in the row (text, aria-label,
    title, data attributes, glued to a badge, prefix or suffix, cut off with an ellipsis, any case, zero-width
    characters ignored); (c) the masked display; (d) the only new row since the mint; (e) the only row on the page.
    **The only row left that is not ours (decided 2026-12-21 by the maintainer):** a loaded list whose one row shows
    neither our site id, nor our name or its random part, nor our mask is the user's own key: ours is not found, already
    gone (below), never deleted by position; (d) and (e) point at that row only when the ledger row has no name, id or
    mask at all. Several rows on one tool: the one with the most tools agreeing; a real tie is refused and the
    candidates are listed (`keystand match <id> --pick`).
  - **Site key id is certain (decided 2026-12-18 by the maintainer).** The site's own key id taken from the create
    response, from the same JSON record that holds OUR generated label (`siteIdFromCapture`,
    `src/playwright/capture.ts`), is kept in the ledger as the key's `siteKeyId` (`withCreateId`,
    `src/helper/sitekeys.ts`; `matchedBy` `create-response`, `confidence` `certain`), and counts as a `certain` identity
    for revoke; so does a row whose own element, links or data attributes carry that id (whole word; a longer id around
    it is another key's). Pick order: (1) that id; (2) our full random-first name in exactly one row, or its unique
    random part (`ks-k7f2`) in exactly one row when the site cut the rest (`name-rand`, clear); (3) the tools above,
    unchanged. Two rows holding the id or the random part are a tie, never a pick by score. Old ledger rows (no site id,
    old-format names) behave as before.
  - **List answers (`src/playwright/listtrace.ts`).** While the keys list loads, the runner reads the JSON answers from
    the recipe's domains in memory and keeps only a summary (holds our label or id, number of entries, keys-call,
    paged); bodies are never stored, logged or put in a result. Ours in a successful answer: the key is on the site, the
    row is waited for (about 30 s), never "list did not load". A successful keys-list answer (the address's path, never
    its query or fragment, names keys, tokens, secrets or credentials; not paged) that lists other key-like records and
    not ours: already gone, `matchedBy` `list-response` (and the stores wait for the check: "Already gone" below). An
    empty list, or records that aren't keys (orgs, members, sessions), prove nothing (decided 2026-12-21, security
    review M2). No usable answer: as before (the words on the page decide, else the list did not load, a person
    decides). Paged answers prove nothing. The extension reads these answers in the page (`net-hook.js`, built from
    `src/core/listtrace.ts`) with the native functions captured when the hook loads, so a page that later patches
    `String.prototype.includes`, `JSON.parse` and the like can't change the summary. Unchanged: exactly one row, pinned
    and checked before the click; the dialog check; never retried; one at a time.
  - Ask: **a clear match deletes with no question**: the site's id, or our name whole, cut with an ellipsis or its
    random part, in exactly one row. The mask only agrees, never decides alone (decided 2026-12-20 by the maintainer,
    security review finding 4). Only a low-probability best row (the mask alone, our name in several rows told apart
    only by the mask, our name only inside a longer name, or only "the only row", or the only new row) asks **once**:
    "are you sure", answered by the user at a terminal or by `--sure` (either may come from the user's own agent acting
    for them, decided 2026-12-20), or skipped by a `revoke_approval` of `trusted_own` or `trusted`. No nonce, no
    terminal-only rule, no bands.
  - Press: the delete control inside that row (or its menu) is pressed once, never retried. The confirm button is
    pressed in the one dialog that opens from our press, once: one real-mouse-shaped press, never pressed again by
    script and never escalated to a trusted click (decided 2026-12-21, security review H1); a menu item found inside a
    dialog gets the confirm's "names another key" check, and a menu item or confirm whose words revoke many keys is
    never pressed (named method too, M5). The dialog need not name the key. **One check stays: a dialog that visibly
    shows a clearly different key's name than ours stops.** Never a bulk control (select-all, delete selected, revoke
    all).
  - Prove (decided 2026-12-18 by the maintainer; [revoke-simple.md](revoke-simple.md),
    `src/playwright/revoke_proof.ts`). After the confirm press and the closed dialog, the cheapest sufficient evidence
    decides, with no 10-minute wait: (a) the press's own network request (kept in memory only, never a body): a 2xx
    DELETE, POST, PATCH or PUT on the recipe's domains that names OUR site id, our name or its random part =
    server-confirmed; a 2xx DELETE naming only another key's id, when the ledger holds the site's id for ours, is the
    wrong key (`needs_human`, nothing deleted); (b) an immediate check of the stored key: 401 or 403 = dead, **a 2xx =
    the key still works = failure**, reported, never retried, stores and ledger kept, and (b) saying valid beats (a) and
    (c); (c) the list loaded again without our row (a longer name beside it is not our row) and drawn: other rows, an
    empty list, "No API keys", a loaded table without ours; (d) otherwise "pressed, unverified": stores kept until a
    later `keystand check` sees 401 (the two-answer rule stays only here). Any one of (a), (b), (c) is enough, and
    stores are deleted only after one of them. The result and the key's history say which decided (`proof`: `request`,
    `check`, `list` or `unverified`).
  - Already gone: when the list loaded (twice) and no row looks like our key, the stored key is checked first when the
    recipe has a check (decided 2026-12-21, security review M2; it tightens the 2026-12-18 list-answer rule). Still
    working (2xx): not gone, an error with reason `key_still_valid`, nothing deleted anywhere. Gone only by the list's
    own JSON answer (`list-response`) with no check to agree: `partial`, reason `could_not_verify`, stores and ledger
    kept, a later `keystand check` seeing 401 settles it. Otherwise (the check says 401/403, or a drawn list without our
    row and no check) the ledger row is recorded as revoked, with the history note "not found on the site, assumed
    already deleted", and the stored copies are cleared by the usual marker and id rule.
  - Closed dead (the one case where no row was seen, let alone pressed): when the keys list never loads (or shows no
    row) and the ledger's last `keystand check` left the key `invalid` (the check's own two answers, 10 or more minutes
    apart) with that check made at least 10 minutes after the mint, the ledger row is closed as `revoked` with the note
    "the site's own check says this key is dead; the row was not seen (list did not load)", the stored copies are
    cleared by the same marker and id rule, and the action is `closed-dead`, with `matchedBy` `dead-check`. It is not a
    deletion claim and not a proof of one. The normal row search always runs first; an unknown or valid check never
    qualifies.
  - Every result carries what was used: `matchedBy` (tool names and score), `score` and `confirmed` (`none`, `person`,
    `flag` or `setting`), so reports can label proofs made under this rule. Metadata only, never a key. `person` and
    `flag` are the user's answer, whether the user typed it or their own agent did.
  - Gates in the helper that refused a delete by row grade, owner, conflict or a vault's facts are gone; a key still
    needs the ordinary yes (`--yes` or the popup). **Kept:** a key Keystand never held (discovered, imported, adopted)
    used in the last 30 days (or undated) still needs the user's explicit yes for that key (theirs, or their own agent's
    for them), never a setting.
  - The Chrome extension runs the same finder, mirrored in `extension/engine.js` (`tests/deno/rowfind_ext_test.ts`
    checks both on the same vectors).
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
- **Revoke: emailed confirmation (decided 2026-12-19 by the maintainer: a delete may finish with an emailed
  confirmation, read as narrowly as a sign-in code).** The maintainer asked for it ("it needs that in the recipe", after
  Gcore emailed a key-deletion confirmation) and approved it ("Yes i approve"); it widens the mail rule below from
  sign-in to revoke, and to nothing else. A recipe says so with
  `revoke.emailConfirm {from, kind: "link" | "code",
  subjectRe?, since: "press"?, button?}`
  (`src/core/recipe/email_confirm.ts`; engine 15, Playwright only: the feed does not serve it to an older engine and the
  extension path refuses it by name before any job). Recipes without the field revoke exactly as before. Code:
  `src/playwright/revoke_email.ts`, called after our one delete press and its confirm, before the proof, by both delete
  methods (`runRevoke` for a recipe's named controls, `revokeAuto` for `revoke.method: "auto"`).
  - **What is read.** Only mail from `from` (a sender domain on the recipe's own domains, never an address or a bare
    word; every participant of the thread must match), dated after our press, in the inbox (never Spam or Trash), with a
    subject matching `subjectRe` when the recipe gives one. It is read by the sign-in readers and no other code
    (`tools/pw_gmail.ts`: the code reader for `code`, the link reader for `link`), in the paired profile's own Gmail
    tab, which is closed afterwards. Nothing else in the mailbox is searched, opened or changed. No mail body is kept,
    logged, returned or put in a result; reasons are fixed words.
  - **Settings.** A code is read only while `email_codes` is on, a link only while `magic_links` is on (off by default).
    The helper sends the runner only those sign-in settings, and only for a recipe with `emailConfirm`. With the setting
    off nothing is read: the delete is still pressed (the person asked for it) and the person confirms in their own
    mail.
  - **What is done with it.** A link is opened once, in the revoke's own tab, only when it is the message's one https
    link on the recipe's domains (the domain ceiling; no user info, no port; a click-tracker is not followed), judged by
    the reader and again by the runner before any navigation; a landing off those domains stops. A code (4 to 10 letters
    or digits) is typed once into the one visible text field of the dialog that opened after our press; with no such
    field no mail is read at all, and never behind a visible CAPTCHA. `button`, when the recipe names one, is pressed
    once and only when exactly one is there (in that dialog for a code, on the opened page for a link); lint refuses
    bulk wording for it. Nothing is pressed twice and the delete is never retried.
  - **Proof.** Unchanged, with one tightening: the press's own request (evidence (a)) proves nothing for such a site,
    because it only asked for the delete. The reloaded list without our row, or the check answering 401/403, decides.
  - **Pending.** No matching mail within the reader's bounded wait (about a minute), a reader the settings keep closed,
    a refused link, or anything not exactly as expected: the runner answers "unverified" with `emailPending`, the helper
    checks the stored key once (no recheck wait): 401/403 is `revoked` with proof `check`; otherwise the result is
    `partial`, action `revoked-unverified`, reason `email_confirm_pending`, the history note `email-confirm-pending`,
    stores and ledger kept. It is not the "key still works" failure, and a later `keystand check` seeing 401 settles it.
    A malformed `emailConfirm` is refused before anything is pressed.
- `revoke.rowOpen` + `revoke.after` (engine 14, Playwright only; the extension refuses it by name): our row is found and
  approved by exactly the rules above; `rowOpen` (never destructive wording) is pressed once in THAT row. Before every
  click in `after` the page must show our key (name, mask or an id its row showed) and no other row's name or mask (in
  the open dialog, when there is one), each click is the one visible control of that name, a native confirm is OK only
  on `nativeConfirm`'s text, nothing is retried, and a refusal or missing control stops with nothing more pressed. The
  keys list is loaded again and the same gone proof applies.
- `revoke.panel: true` (engine 16, Playwright only, only with `rowOpen` + `after`): `rowOpen` opened a panel for our key
  (in our row, straight after it, or beside the list), not a page. Everything in the rule above holds, with "the page"
  read as THAT panel: it is found after every press by fixed rules (`src/playwright/panel_page.ts`: our row grew new
  controls; else a new box with a control straight after our row; else the one box outside every key row, holding none,
  that names our key), never a dialog, toast, tooltip, nav, header or footer; two candidates or none stop with nothing
  more pressed. Before each click the panel (or a dialog our clicks opened, looked in first) must show our key and no
  other row's name or mask, and the click's one control is looked for only there. It loosens nothing else: one row
  pinned before the first press, each press once, never retried, never a bulk control, the same proof.
- **Method auto (decided 2026-12-19 by the maintainer: method auto).** "Just allow keystand to delete keys." A recipe
  with `revoke.method: "auto"` (engine 15, Playwright only; the extension answers `needs_human`, `needs_playwright`,
  before any job) names no control: the engine picks them. The recipe picks the method, never a run-time guess and never
  a fallback from one method to the other; a recipe without `method` runs the named method unchanged, and `method`
  beside a named-control field is refused. For auto only, the maintainer said yes to:
  1. the engine picks the delete control in OUR row, by its name, tooltip, svg title or icon (a fixed table);
  2. it may press one unnamed control when that is the only unnamed control left in our row, and if what opens is not a
     delete it presses Escape and stops;
  3. it presses the one delete-like confirm in the layer our press opened;
  4. it types our key's name, or the word the dialog quotes (letters only), into that dialog's one field;
  5. it answers a native prompt OK when our press opened it and it says delete, revoke or remove (any other: Cancel, and
     the revoke stops);
  6. it ticks one "I understand" box inside the delete dialog;
  7. a dialog stops the revoke only when it names another key that is on the list (our own mask in another format does
     not);
  8. the row is chosen by `src/core/rowfind.ts` alone;
  9. every stop carries a reason code from a closed list (`src/core/revoke_why.ts`), for both methods, in the dev log.

  Unchanged, and tested for auto as for the named method: one pinned row; only our row's controls (a control in another
  row is never pressed, also when ours has none); never a bulk control (select-all, delete selected, revoke all); never
  a regenerate, rotate, reset or roll control; each press made once and never retried; two candidates at any step stop
  with nothing more pressed; one revoke at a time; site first, then stores; the proof rules above (the recipe's `verify`
  steps, read-only and from Muse's own check, are how route (c) is looked for: our key absent from a list loaded after
  the press and drawn; words alone never prove; a check answering 2xx still beats it); the unsupported and
  regenerate-only answers; a discovered key needs its person's yes; a low-probability row asks; trusted input only for
  the delete click; no remote code; the domain ceiling. `recorded` in such a recipe is documentation and reaches no
  engine.
- **Navigator engine features (on in the product since 1.1.5; robot five 2026-12-27, maintainer: yes).** Before 1.1.5
  they ran only beside a dev checkout (marker files, `KEYSTAND_NAV_SLOT=1`); now they are on for everyone, with no
  marker, env var or setting that turns one on or off (`src/playwright/nav_flags.ts`; tests switch one off in-process).
  Each keeps its own narrow rule, and nothing above is loosened:
  1. _Greyed confirm (type-to-confirm), method auto only._ When the enabled controls of the dialog our press opened hold
     no confirm and the dialog has exactly one field, its greyed controls are listed too. A greyed confirm is never
     pressed as it is: our name (or the dialog's quoted word) is typed into that field first, the controls are read
     again, and a confirm still greyed stops (`confirm-not-found`). One press, never retried.
  2. _Pin again, method auto only._ When the list drew itself again between our looks (the last look or the second read
     of our row's controls no longer match), and nothing has been pressed yet, the engine waits for the list to hold
     still and decides again with the same rules: the same tool must pick the row with the same clear-ness. Once only;
     never after a press; a second mismatch stops (`row-not-pinned`).
  3. _The "I understand" box by its sentence, method auto only._ The one unticked box of the dialog our press opened
     that has no label of its own is read by its nearest ancestor (3 levels at most) that holds this one checkbox and no
     other control, 200 characters at most; it is ticked only when that sentence is an "I understand" sentence (never
     one about all keys or another key).
  4. _openVia by role._ When the recipe's `openVia` words do not draw as exact text, the ONE button, link or tab whose
     own text without its icons is exactly those words is pressed (navigation words only, as before; two or none: no
     press). With no openVia link pressed the list may not be open: our row found on the page is still found, but the
     list is never read as "already gone" (`needs_human`).
  5. _One-slot revoke (`revoke.slot`, Playwright only)._ A site that holds one key of a kind in a fixed row and shows no
     name or usable mask (Healthchecks' "API key"). The helper hands the slot words to the finder ONLY when the stored
     key answers its recipe check on a baked check host 2xx right now (one key per slot, ours is live, so the slot holds
     ours); the recipe alone never sets it. The slot row is a low-probability match: it always asks once (a typed yes,
     `--sure`, or `revoke_approval` `trusted_own`/`trusted`); one row only, two slot rows are a tie; never a bulk
     control; after the delete, the row showing no key is the proof as for any row.
  6. _Settings hub (lint)._ A step's words that are EXACTLY "Settings & Members" (or "Settings and Members") are no
     risky area; anything more (an invite, a member's row, billing) and every selector still refuse.
  7. _Field names (sign-in snapshot)._ A text field the aria tree gives no name takes the DOM field's own words and type
     at the same place, only when the two field counts agree.
  8. _Name and mask in one box (since 1.1.7), method auto only._ On a list drawn as plain boxes, our name and our mask
     in two cells of one box are one row: the climb to the row's box stops only at a second place showing the SAME
     string (our key drawn twice: a tie or the whole list), never at the cell beside it. The finder still picks the row.
  9. _Plain Delete over Revoke (since 1.1.7), method auto only._ When OUR one row's control opens a menu (even one drawn
     as a dialog, with no field, box or cancel) of items like Edit / Revoke / Delete, the one item named plain "Delete"
     (or "Delete token/key") beside items that only say "Revoke" is pressed once, then the confirm it opens is read as
     before. Never when that menu holds a bulk item or a regenerate, rotate, roll or reset item; two plain Deletes stop.
  10. _A missing id never means gone (since 1.1.7)._ `keystand match` marks a key `revoked-on-site` only when the list's
      rows carry site ids at all, ours is not among them, and no row shows our mask or our name; a list with no ids
      (Kong Konnect) leaves the key as it was. A row of ours found later puts a wrongly marked key back to active.
  11. _A prefixed key that ends in base64 (since 1.1.8)._ For a recipe with its own `prefix` only, a value that starts
      with that prefix and runs on through base64's `+ / =` (24 to 1024 characters, a letter and a digit, no URL) is
      read whole, from the named element or the page, and the helper accepts it (Teable); the cut head inside it is no
      longer a candidate. No prefix, no change; every other read rule (new since the create click, one candidate, never
      a masked display) holds.
  12. _Cells share by visible text (since 1.1.8)._ Item 8's "same string" must be in both places' visible text: a link
      that only carries our id in its address (Tolgee's Regenerate link beside the name link) is a cell of our row, not
      a second drawing of our key.
  13. _A provider popup that closes while read (since 1.1.8, Playwright sign-in)._ The site's own tab decides, as when
      the popup closed between looks; nothing is pressed again (Fish Audio).
  14. _A site that is slow to forget a deleted key (since 1.1.8)._ A recipe's `revoke.checkLag` (whole seconds, 30 to
      600) makes the helper ask the proof check again every 30 s for that long after the delete (Kong Konnect answers a
      deleted token 2xx for about 6 minutes). Only the check repeats; a key that still answers 2xx at the end is still a
      failure (`key_still_valid`), stores kept. The CLI waits up to 15 minutes for a revoke.
  15. _A chat widget's note over the control we press (since 1.1.9, `CHAT_NOTES`)._ Before each revoke press, Intercom's
      notification frames (an iframe whose name starts `intercom-notification`) are hidden in our own tab by style
      (visibility hidden, pointer-events none). Nothing inside them is pressed, read or answered; the launcher and the
      messenger are left as they are. Kong Konnect: a new account's welcome note lay over the row menu's Delete.
  16. _A typed confirm that names the key's short id (since 1.1.10, `TYPE_ID`)._ Method auto's confirm dialog (the one
      our press opened, one text field, its confirm greyed until typed) whose own sentence says "type <word> to/below"
      about ONE short id of letters and digits (6 to 40, no other sign) that the dialog also draws emphasised (code,
      kbd, strong): that id is typed. Never a quoted plain-text word (those stay letters only), never a word the
      sentence does not name, never with two such words. Mixlayer: "Type 5PCGn0bc to confirm" beside our name and the
      mask. Since 1.1.11 the id may be letters only (another Mixlayer account drew "DpybBhyy"); it still needs one
      letter, and the words delete, confirm, remove and revoke are left to the quoted-word rule.
  17. _An error page is a short error line (since 1.1.11, `ERROR_SHORT`)._ The screen classifier's error-text rule reads
      a page as an error only by a line of at most 100 characters; a long paragraph that merely holds the words (Morph's
      "Notice to AI agents ... has not authorized security testing of ...", drawn on every page) is not an error. The
      heading rule is unchanged.
- **The proof's reason code.** A revoke the helper proved (the immediate check answered 401 after our one press:
  `proof: "check"`; or the request or the reloaded list) carries no stop code from the runner, also when a store copy
  was left behind (`partial`): the runner's "proof-unclear" before the helper's check is not the result.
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
  Trash, expire, archive and discard count as delete-like too (decided 2026-12-21, security review M3).
  `rowclick
  --confirm` takes the words the site's confirm popup says, 3 to 80 characters, never a bare
  ok/yes/true/confirm, and a rowclick with `--confirm` always asks; the page's `confirm()` hook answers OK only on whole
  words (M4). Drive clicks also match `data-identifier`/`data-email`/aria-labels (account choosers).
- Check requests send `User-Agent: keystand/0.2`; a 403 with an HTML/CDN challenge body is `unknown`, not unauthorised.
  `invalid` needs two unauthorised answers 10+ minutes apart.

### What the approvals are for

The approvals, the "are you sure", the per-key yes and the setting gates protect the user from parties who are **not**
the user:

- a web page (prompt injection through page text, hidden instructions, a spoofed dialog);
- a recipe or the recipe feed (a hostile or broken recipe, a rolled-back or unsigned feed);
- mail (a spoofed sender, a link or code that isn't the site's);
- telemetry or any other remote answer;
- other users and processes of other accounts on the machine.

They also keep key values away from the agent (see Secrets). They are **not** a wall between the user and the user's own
agent on the same machine and login: when the user drives an agent, the agent is the user's hands, and its yes is the
user's yes (decided 2026-12-20, below). A review finding that a same-user agent can answer an approval (by typing at a
pty, `script`, `--sure`, or the helper's request fields) is expected behaviour, not a bypass. A finding that a page,
recipe, feed, email, telemetry or another account can answer one is a real bug.

### Human in the loop

- **The user's own agent answers for the user** (decided 2026-12-20 by the maintainer, after a security review reported
  that a same-user agent could pass the "human at a terminal" gates: "That is not relevant. An agent should answer if
  the user is using him. Correct the docs."). An approval, an "are you sure" or a per-key yes may be given by the user
  or by the agent the user is driving: a typed yes at a terminal, `--yes`, `--sure` and the popup click are all the
  user's answer. Keystand does not try to tell a user from their own agent on the same machine and login. An answer must
  never come from page content, a recipe, the feed, an email or telemetry; `--json`, flags and env vars stay refused
  only where they would let one of those (not the user's agent) loosen something. This replaces the older "never an
  agent" wording on approvals, the "are you sure" and the per-key yes for a found key. **Unchanged:** the hard limits
  below; the agent never sees a key value; pairing the Playwright token stays the person's Copy click in Chrome (the
  agent may run `keystand pair playwright` and explain it). Code that still refuses a non-terminal answer to an approval
  or "are you sure" is a follow-up, not the rule.
- **Setup through the agent** (decided 2026-12-20 by the maintainer: "I am saying user can complete setup via agent if
  needed, as long as agent is prompted to explain the steps."). First-time consent (`keystand consent`),
  `keystand
  setup` (its Enter-as-yes and the 1/2/3 autonomy question) and a loosening in `keystand settings` may be
  answered by the user's agent when the user asked it to set Keystand up, **after** the agent has told the user, in
  plain words:
  1. Keystand will drive the user's own logged-in Chrome (with the Playwright way, the whole Chrome profile);
  2. what the yes turns on: sign-in, sign-up, accepting terms, saying 18+, names built from the email, generic survey
     answers, emailed codes and magic links; and what the 1/2/3 choice (or the setting) lets happen without asking
     (creating keys, revoking keys Keystand made);
  3. what Keystand never does: type or read passwords, solve CAPTCHAs, pay or pick a paid plan, take phone/SMS codes,
     passkeys or authenticator codes, or give real personal data;
  4. the agent never sees a key value: keys go to the stores, the agent gets the variable name;
  5. pairing Chrome is the user's own step: the 6-digit code in the Keystand extension's popup, or their Copy click for
     the Playwright token.

  At a terminal the answer is typed as before. With no terminal the agent answers with `--yes`
  (`keystand consent
  --yes`, `keystand setup --yes [--autonomy 1|2|3]`, default 1 like Enter,
  `keystand settings set ... --yes`, decided 2026-12-20 by the maintainer, settings loosening included): the checklist
  above is printed first (and returned as `checklist` with `--json`), and the answer is recorded as the agent's
  (`consents.json` `answeredBy: "agent"`, `setup.json` and `config.json` `answers` `answered_by: "agent"`), never as a
  person or the terminal. Only the command line's `--yes` answers: `--json`, an env var or a project file never supplies
  it or loosens anything by itself. Never because a page, a recipe, the feed, an email or telemetry asked. Setup's step
  that lets Claude Code run keystand without asking stays a terminal answer: an agent never grants itself that
  permission.
- **Approvals are settings** (decided 2026-12-07; [docs/settings.md](settings.md)). `keystand settings` shows them
  (`--json` for agents); a bare install is the safe one: `sign_in` on, `sign_up` off, `accept_terms` off, `email_codes`
  on, `magic_links` off, until the person's yes in `keystand setup` (Enter = yes, decided 2026-12-18: one yes turns
  sign-in, sign-up, accept-terms, emailed codes and magic links on together, whatever 1/2/3 they pick; no setup, no yes,
  nothing changes), `sso_providers` all, `mint_approval popup` (popup|terminal|trusted), `revoke_approval popup`
  (popup|trusted_own|trusted), `delete_click_approval popup`, `recipe_review popup`, `consent basic_only`
  (basic_only|any), `sso_popups off` (on: a site's pop-ups allowed for one provider press). With `mint_approval trusted`
  (set by the human) agents may create keys without asking; with `popup`/`terminal` they ask the user first. With
  `revoke_approval trusted_own` agents may autonomously revoke a Keystand-made key whose row they can pinpoint (by site
  key id, or label plus key suffix); anything else they ask about unless it is `trusted`. Same rules for every setting:
  loosening only by a typed `yes` at a real TTY, or by the user's agent's `--yes` with no terminal after the checklist
  above (decided 2026-12-20; `--json`, an env var or a project file alone never; the one exception is `keystand setup`'s
  first-run 1/2/3 question, where Enter is 1 = `trusted-defaults`, decided 2026-12-17); per-profile `profilePolicy`;
  `.keystand.json` only tightens; no env var loosens; computed at hand-out for the profile that runs the job; no policy
  or a broken one = the strictest. `settings set --all
  trusted-defaults` loosens the usual set with one yes. A setting
  only changes who consents: every row, domain, mint-once and injection check still runs, and a session that saw hidden
  instructions to an AI agent always asks in the popup.
- **Terminal consent** (2026-12-16): `keystand consent` (and `keystand setup` step 1) records the same agreement the
  extension's setup page asks for, as Enter or `y` at a real terminal (or `keystand consent --yes` with no terminal,
  recorded `answeredBy: "agent"`; `--json` alone never; the user's agent may give it after the setup checklist above):
  one row in `consents.json` (profile `terminal`, version `terminal-2`; `terminal-1` rows stay valid but carry no age
  statement). The Playwright way has no page, so `pair playwright` and a Playwright `get` refuse (kind `consent`) until
  it exists. The extension's own page stays: the Chrome Web Store wants the disclosure in the extension. Docs:
  [docs/playwright-ux-plan.md](playwright-ux-plan.md).
- **What a sign-up asks** (decided 2026-12-18 by the maintainer: "ease of use tool to do the terms accepting etc. We
  only avoid if it asks to type password or something personal relevant. But we try to build names from email, we say
  18+, we say random stuff for survey things"; and "magic links and verification codes the system should work with and
  allow"): terms, privacy and API-terms boxes and accept buttons are accepted; 18+ is said (never a birth date); names
  come from the email; survey, onboarding, company, role, team-size and use-case questions get a generic answer;
  optional marketing and data-sharing boxes stay off unless required to go on; a cookie banner that only offers Accept
  is still a stop; emailed codes and magic links are used (one sign-in link, from the recipe's sender, as above). Where
  an older line below says role, company or a survey is "the human's", this paragraph wins. One rule set
  (`src/core/consent.ts`) serves the Playwright loop, the extension and the Muse guide.
- **A plan picker during our own sign-up: the free plan (1.1.5, robot five 2026-12-27).** A page whose heading or
  address alone says payment ("Choose a plan"), with no card field, no payment frame, no password and nothing to type,
  right after this run's own sign-up with `sign_up` on: the ONE plan whose own words say free (or $0) and nothing paid,
  trial or upgrade is chosen (one press, only when a paid plan is shown as chosen), then the one plain Continue/Next is
  pressed. Two free plans, no priced plan beside it, no plain way on, or an Upgrade / Checkout / Start trial button as
  the only way on: the payment stop, as before (`extension/signin.js`, shared by both browsers).
- **Hard limits, never settings:** CAPTCHAs are never solved or bypassed; a password is never typed, read or stored;
  payment details and paid plans are never entered or accepted (a trial that asks for no card is not a paid plan: the
  run says so in one line after `get`); the agent never sees a key value. Phone/SMS codes, passkeys and authenticator
  codes stay with the human too, and so does real personal data (birth date, street address, government id, real phone).
- **Agents may sign in and sign up** (decided 2026-12-06; with `sign_up` on, a sign-in that doesn't get in tries the
  site's own sign-up page once, and the run records signed up / signed in / already signed in / unknown, decided
  2026-12-17) when it's needed for a key the human asked for: provider SSO, email codes, magic links (only with the
  `magic_links` setting on (the setup yes turns it on): exactly one https sign-in link on the recipe's domains, from the
  recipe's sender, opened in the run's tab), Chrome-filled passwords, and accepting a site's terms or a basic-identity
  consent (name, email; GitHub App and Microsoft offline-access boilerplate only alongside basic identity; broader
  consent only with `consent any`) during sign-up. An unambiguous "I am 18 or over" box or button is part of accepting
  the terms (2026-12-16; never a birth date) and is pressed only when the person's own consent includes the age
  statement ("You are 18 or older. When a site asks during sign-up, Keystand confirms that for you."; extension
  `automation-3`, terminal `terminal-2`): the helper puts `age_confirmed` in the job policy from that consent row, it is
  not a setting, and without it the run stops at that control (`age-statement`). Each accepted terms page or consent is
  recorded in the key's history. A site's updated terms on an existing account are accepted too, with `sign_in` and
  `accept_terms` (decided 2026-12-07). Always the human's: an account chooser without exactly one match for this
  profile. Design: [docs/agent-sign-in.md](agent-sign-in.md) (built in the extension, `extension/signin.js`, 2026-12-07;
  live test pending).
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
  get no raw drive action, only `keystand signin`. Sign-in steps are never recorded into a recipe. `keystand signin`
  reads a code only with `email_codes` and a link only with `magic_links`, reads no mail after a human stop (CAPTCHA,
  passkey, a policy stop), and reports only that it landed, never the landing address (decided 2026-12-21, security
  review H3, M7).
- **Finish by hand:** a run that fails at or after the mint step may have made a key, so it is never retried. The job
  carries a single-use token (helper memory, 30 minutes); `get` returns `needs_human`; the popup shows a password-type
  paste box; `POST /manual` (extension origin only) validates prefix, key pattern and `check`, then delivers, replacing
  the pending ledger row. The popup makes no key itself: its "Get key" was removed (decided 2026-12-21, security review
  M1; it minted with no pending ledger row and put the key in the OS clipboard); a recipe's button there points at
  `keystand get <site>`. Recipes taught in the popup stay in that browser.
- A delete's emailed confirmation (`revoke.emailConfirm`, decided 2026-12-19 by the maintainer) is read by the same
  readers under the same rules as the sign-in mail in the next item, and by nothing else: see "Revoke: emailed
  confirmation" above.
- Never drive sensitive tabs (mail, banking, brokerage, calendar) beyond what a task needs. The `gmailCode` step only
  reads the profile's own Gmail search page for a verification code (with no sender named, the email-code route reads
  only the search result rows after its own send-code press and takes a code only from exactly one message naming the
  site, else stops: docs/agent-sign-in.md "Finding the code's sender"); mail/calendar/banking hosts are refused for
  drive and probe. Gmail is read only in the slot of the profile's own account; another account there, or none, reads
  nothing (decided 2026-12-21, security review M7). **The magic-link reader is as strict as the code reader** (H4):
  dated rows newer than the request only, every participant the recipe's sender on its domains, the opened message's
  sender and date fail closed, quoted text skipped, exactly one https link on the recipe's domains, no tracked links.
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
