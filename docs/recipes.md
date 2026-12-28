# Recipes, the engine and the signed feed

The rules every recipe follows, how the helper and the extension pick one, the ENGINE number, the signed feed and how
contributions arrive. `keystand recipe lint` is authoritative; `schema/recipe.schema.json` is a reference.

## Where recipes live

The first-party library is its own git repo,
[keystandhq/keystand-recipes](https://github.com/keystandhq/keystand-recipes) (`<site>.json`, generated
`v2/<site>.json`, `LICENSE` CC-BY-4.0, at the repo root). This repo does not track it: `recipes.lock.json` pins the
keystand-recipes commit (and its git tree) the code here is built and tested against, and `deno task recipes`
(`tools/recipes.ts`) makes `recipes/` a git clone of keystand-recipes checked out at exactly that commit. Everything
that reads `recipes/` (tests, lint, schema, the site, the feed bundle, canary) finds it where it always was; the test
tiers and those `deno task`s run the fetch first, silently when `recipes/` is already the locked commit. Nothing floats
to "latest": only `deno task recipes update` moves the lock.

| Command                    | What it does                                                                                                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `deno task recipes`        | Make `recipes/` the locked commit: fetched if missing (one line), silent when current, moved when it is a clean clone on another detached commit. Edits are never touched.                                                                                                           |
| `deno task recipes status` | One line naming the state; exit 0 only when `recipes/` is exactly the locked commit.                                                                                                                                                                                                 |
| `deno task recipes update` | Fetch keystand-recipes `main`, move the lock to its newest commit, list the sites added, removed and changed. Refuses with uncommitted edits or unpushed commits in `recipes/`. Commit `recipes.lock.json` after the full tier passes (frozen goldens and hashes may need updating). |
| `deno task recipes reset`  | Put a clean `recipes/` back on the locked commit (a branch you were on is kept).                                                                                                                                                                                                     |

Where the commit comes from, first that has it: `recipes/` itself, a sibling clone (`../keystand-recipes`, beside this
checkout or beside the main checkout of a worktree), the main checkout's `recipes/` (worktrees), then a bare cache in
the git dir (`.git/keystand-recipes.git`), fetched from GitHub over your usual git credentials only when no local copy
has it. Offline with none of those: one line saying what to run. CI checks out the locked commit with `actions/checkout`
(secret `KEYSTAND_RECIPES_TOKEN` while the repo is private) and runs `deno task recipes status`.

**The states** (`tests/deno/recipes_lock_test.ts` fails, naming the state, unless it is the first):

- _current_: `recipes/` is exactly the locked tree.
- _unlocked_: edits, new or deleted files, or a branch you switched to. Left alone; every fetch prints one warning line
  and the rest of the suite runs against your edits, so you can test them, but the tier cannot end "all passed" until
  the lock matches.
- _missing_ / _stale_ (a clean detached clone on another commit, e.g. after pulling a new lock): fixed by the fetch.
- _not-a-clone_: a `recipes/` folder without its own `.git` is refused, never overwritten.

**Editing recipes** (`keystand learn`, `recipe convert`, `heal`, a hand fix): `recipes/` _is_ a keystand-recipes clone,
so you edit there and run this repo's tools against it:

```sh
git -C recipes fetch origin && git -C recipes switch main && git -C recipes merge --ff-only origin/main
                                                    # start from the newest recipes, on a branch
# edit recipes/<site>.json (or copy a learned one from ~/.keystand/recipes), then:
deno run -A src/cli/main.ts recipe convert          # regenerate recipes/v2/
deno task recipe-lint && tools/test_quick.sh        # warns "unlocked" and the lock test fails: expected
git -C recipes commit -am "<site>: ..." && git -C recipes push
deno task recipes update                            # lock this repo to it; run tools/test_full.sh; commit the lock
```

Commits in `recipes/` get this repo's pre-commit hook (the PII check and the noreply author email): the fetch sets the
clone's `core.hooksPath` to `tools/git-hooks`. keystand-recipes runs its own CI (`.github/workflows/check.yml`: lint v1
and v2, `v2/` is the converter's output, schema, PII) with this repo's tools at a pinned commit (`KEYSTAND_REF`; bump it
when the linter changes). The installed binaries never read any of this: they get official recipes only from the signed
feed and the bundled snapshot.

## Writing a recipe in phases

A recipe is written in phases, in `recipes/phases/<site>.json`, and compiled into the flat `recipes/<site>.json` the
engines run (the same idea as `recipes/v2/`). The head of the file (site, domains, startUrl, check, …) is unchanged;
`steps`, `signIn` and `revoke` move inside `phases`:

| Phase           | What goes in it                                                                                                                                    | Compiles to                                      |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `signUp`        | `screens`: one line per screen a brand-new account sees, in order, with what to click                                                              | nothing (for whoever builds or retests it)       |
| `signIn`        | the routes, as before: `{ "sso": ["google"] }`                                                                                                     | `signIn`                                         |
| `onboarding`    | the steps that clear the first-time screens. Every one has a `note` naming its screen                                                              | `steps`, each `optional`                         |
| `create`        | from the keys page to `readKey`, including the one `mints` click                                                                                   | `steps`, after onboarding                        |
| `revoke`        | how to find the key's row and delete it, as before                                                                                                 | `revoke`                                         |
| `deleteAccount` | how to delete the test account so sign-up can be tested again: `status` (`not-mapped`, `mapped`, `tested`, `not-offered`), `url`, `steps` in words | nothing, ever: it never reaches a shipped recipe |

```sh
deno task recipe-phases --new daytona   # start the phases file from an existing flat recipe
deno task recipe-phases                 # compile into recipes/<site>.json, then: keystand recipe convert
deno task recipe-phases --check         # valid, and the flat recipes are up to date
```

What signing up means agreeing to goes in `signUp.terms` (`keystand terms <site>` shows it in brief, in our own words;
`--full` prints the recorded wording). `asked: {card, phone}` says whether it asked for those; leave a key out if
unknown. It is only ever written from a watched sign-up:
`deno task recipe-phases --terms <site> <learn-muse recording.jsonl>`.

A recipe is not done from sign-up until its terms are recorded and collected. A Playwright `keystand get` that signs in
or up writes what it was asked to agree to (agreement sentences and links, checkboxes, Google's scopes, whether a card
or a phone number was asked for) to `~/.keystand/terms/<site>.json`, on that machine only. After proving a site on a
fresh account, run `deno run -A tools/terms_collect.ts <site> --recipes <keystand-recipes clone>`: it writes a record
from a real sign-up into `phases.signUp.terms` (or `signup-terms/<site>.json` for a site with no phases file) and
refuses one that only saw a sign-in. Read the diff, then commit it there.

The raw recording stays private (`learn-muse` saves it in `keystand-internal/recordings/muse/`, or
`~/.keystand/recordings/muse/`); only what is written into the phases file goes to the public keystand-recipes.

Once a site has a phases file, edit that and compile; don't edit its flat recipe by hand (a test fails if they differ).
Sites without one still work as they are.

## Recipe format (lint-enforced)

- Required: `site` (= file name), `domains` (hostnames; every URL must be `https://` on one of them or a subdomain),
  `envVar` (`*_KEY|_TOKEN|_SECRET`, not reserved like `GITHUB_TOKEN`, unique in the library), `startUrl`, `steps`,
  `learnedBy` (`agent|human|maintainer`), `verified {level, at, notes}`.
- `verified.level`: `docs-only` (never replayed; never ships), `canary` (replayed up to the mint), `minted` (a real key
  was made), `key` (signed in, made a key, deleted it), `start-to-revoke` (the same from a brand-new account: sign up,
  make a key, delete it), `lifecycle` (sign up all the way to deleting our test account, so it can be retested from
  zero). Claim only what was run: a sign-in is not a sign-up. All three ship in the feed as `lifecycle`, the word
  installed copies know; the site shows them separately. Closing an account is only ever done to our own test accounts.
- Steps: `click {text, textRe?, selector, pick?, expect?, mints, capturePrompt?}`, `fill {selector, value}` (`{label}`,
  `{date}`, `{date+N}` or a short literal), `select {selector, option?, pick?}`, `goto {url}`,
  `gmailCode {from?, since?, want?, timeout?, hosts?}`, `checkPerms {scope?}`,
  `readKey {prefix, selector, from?, urlPrefix?, reveal?, existing?}`.
  - `optional: true` (engine 13; on a `click` or `fill` before the mint, v2 in the step's `keystand` fields or
    `keystand.fill`'s parameters): a first-time setup step, such as a new account's "create an organization" or "create
    project" page. It runs when its control is on the page and is skipped after 5 seconds when it isn't (an account that
    already did it). Never on the mints click and never after it (lint, and the engine checks again), so a skipped step
    can't stand in for a create click or repeat one. Fill values are a short literal or `{label}` (no personal data); a
    setup form that asks for more (a role, a phone number) stays the human's.
  - `{scope:NAME}` and `{scope:NAME|Default}` (in a click's `text`, `textRe` or v2 aria/text alternative): the user's
    own choice on the page, filled from `--scope NAME=value` (values are lowercase words joined by `-`, matched against
    the page's text ignoring case, spaces, `-` and `_`; never typed). A name with no value and no default stops the run
    (`--scope NAME=<value>` is asked for); with a default (up to 40 characters of the page's own text, no `{`, `}` or
    `|`) the default is used, so a choice the user may leave alone, such as a token's preset or expiry, never stops a
    get. In a `textRe` the value is one escaped word pattern, so `"{scope:preset|Read-only}(?:\\s.*)?"` also matches an
    option that carries a description. Supabase: `--scope preset=full-access --scope expiry=24-hours`.
  - `checkPerms` (engine 8; v2 `customStep keystand.checkPerms {scope?}`): the extension sets the permission checkboxes
    itself, so `keystand get <site> --perm a,b` makes a key with exactly `a` and `b`. It ticks the boxes whose visible
    label (whitespace folded, case ignored) equals a requested perm, unticks every other ticked box labelled with a
    `permsAllowed` name, repeats until nothing changes, and stops before the mint (`perms-missing`, `perms-failed`) when
    a requested label has no checkbox or a tick doesn't hold. Requested perms come from the get job (`--perm`), else the
    recipe's `perms`; every one must be in the recipe's `permsAllowed` (top level: the exact checkbox labels, lowercase
    perm syntax, no `*`), checked by the helper (`needs_human` listing the allowed names, nothing minted) and again by
    the extension (`perms-refused`, nothing ticked). Only boxes labelled with an allowed name are ever clicked. `scope`
    (optional, ≤ 200-char CSS) limits the search to the one element holding the list; inside it a ticked box with any
    other label is a refusal. Lint: at most one, before the mint; `permsAllowed` needs the step and the step needs
    `permsAllowed` and default `perms` ⊆ it. The minted key is recorded with the ticked perms (`permsSource: "recipe"`);
    reuse takes a live key whose recorded perms cover the request. Canaries tick the default perms (nothing is created
    before the mint).
  - `gmailCode`: reads an emailed verification code (or link) from the profile's own Gmail search page, read-only (spam
    included, newer than the step start); a later `fill` uses `{code}`. A recipe with a `gmailCode` step declares
    `emailVerify {method: code|link|none, from, note}` (lint checks they agree).
  - `readKey.reveal: {text} | {selector}` (engine 7; readKey only): after the mint, clicked inside the dialog the mint
    opened and nowhere else ("Show API key", an eye icon; a Copy button only when the clipboard hook is installed, the
    key is then read from the copied text). `reveal.scope: "row"` looks only inside the one new row instead of a dialog
    (Webshare). Lint refuses destructive/risky words.
  - `click.capturePrompt: true` (engine 10; v2 `keystand.mint` parameter; the mints click only): the site's Copy button
    falls back to `window.prompt(message, key)` when the browser refuses the copy (the copy-to-clipboard library does
    this for a scripted click; Comet). The native-prompt guard takes the prompt's default text as the captured key only
    when it is a `prompt` (never alert/confirm/beforeunload), it comes from a frame on the recipe's `domains` (https),
    and it is the first one while that one click runs; the prompt is answered Cancel. The text stays in the run's guard
    (dropped when the run ends), never logged, and goes through readKey like a clipboard capture (key shape, prefix,
    regex, after the mint unless `existing`). Any other prompt still stops the run
    ([native-prompts.md](native-prompts.md)).
  - `readKey.existing: true` (engine 10): for a site that has at most one API key per user, which this recipe only shows
    or copies (Twelve Data's Secret key, Comet's current key). That key is on the page before the "mint" click, so the
    after-the-mint rule below would hide it. With `existing`, readKey reads only the one element `selector` names (it
    must match exactly one) and the mints click's captured prompt, and takes exactly one distinct key-shaped string that
    fits the prefix and the pattern regex (when known); never the rest of the page or the clipboard. Lint: needs a
    `selector` or `capturePrompt`; not with `from: "response"` or `reveal`; the mints click's words may not create,
    regenerate, roll or reset (`Generate new API key` would replace the user's key). The step stays `mints: true`, so a
    failure after it is finish-by-hand, never retried. No new row is pinned, so the ledger row stays low confidence and
    an engine revoke is refused; such recipes have no `revoke` block.
  - Short keys (engine 11; MapTiler's 20 base62 characters): "key-shaped" means the generic shape (24+ key characters
    with a letter and a digit) everywhere: the in-page scan, `keyProblem`, `validateKey` and the paste box. A key under
    it counts only when the job's key regex (`patterns/<site>.json`, else the brief's `keyFormat.regex`; no recipe
    field) is strict, as `shortKeyRegexMin` (`src/core/injection.ts`, bundled as KRI) decides: it parses in a small
    grammar (token-character literals and escapes, `\d`, `\w`, non-negated classes of token characters, groups, `|`, and
    only the bounded quantifiers `{n}`, `{n,m}`, `?`; an optional `^`/`$` around the whole) with every alternative
    between 16 and 1024 characters long. `.`, `*`, `+`, `{n,}`, `\s`, `\W`, negated classes and lookarounds make it
    permissive, and then nothing changes. The candidate must then be one token of `[A-Za-z0-9_.~+/=-]` (≤ 1024), match
    the regex anchored (`^(?:regex)$`) in full, and not be a plain word (it has a digit, or upper- and lower-case
    letters past its first character). In the page the regex scan keeps only whole tokens (never a 20-character window
    of a longer string). Everything else still applies: prefix, the before-mint baseline (except `existing`), the
    one-element selector and the exactly-one-candidate rule. The helper gates a job on engine 11 when its strict regex
    describes only keys under 24 characters (`jobNeed`, `SHORT_KEY_ENGINE` in `src/core/recipe/features.ts`): an
    engine-10 extension would refuse every such key after the run. A regex that also allows long keys (Fireworks'
    `fw_` + 20-40) keeps the recipe's engine. The in-page "before" picture (`markPreMint`) scans the strict regex too,
    so a short key already on the page is never taken as new. The regex reaches the job only when the helper sees
    `patterns/` (a checkout) or a brief with the regex.
  - readKey only takes a key that appeared after the mint (background keeps a "before" list from just before the mint
    click, so a reload can't lose it), with the recipe's prefix (required when the recipe has one; a prefixless
    `prefix: null` recipe takes a key only from the mint dialog or new row with exactly one candidate) and, for `get`,
    the pattern catalog's regex (`patterns/<site>.json`, secret types at docs confidence). A mint click that changes
    nothing (same URL, nodes, text, dialogs, request count) stops with `mint-no-effect`.
  - The row pinned at creation (`siteRecord` diff-at-creation, certain; 2026-12-08): before the mint the run keeps, per
    page (origin + path), the latest key list it saw there, never rows inside an open dialog; at the mint step it lets a
    single-page app finish drawing that list. After the key is read (and the tidy-up clicks), it compares the list on
    the page it is then on with the "before" list of the same page (or of the mint page, for a sub-path), once a new row
    is there and the list's size holds still: a list that grew, or one new row in a capped list. Relative times
    ("Created 2 minutes ago") are not a change, and a row with the same site id shown as text is the same row. No
    "before" list for that page: nothing is pinned. v2 recipes honour `readKey.reveal` like v1.
  - An id:secret key (fal): when the site brief's `keyFormat.value.pair` is `{"sep": ":"}`, a piece of the public id
    half shown in the one new row (with our key's name) pins it as `rowBy: "textId"`, and `match` finds the one row
    showing a 6+ character piece of it (strong); the secret half keeps the "no 5 characters of the key" rule. Exactly
    one click has `mints: true`; one `readKey` follows it; only clicks run after it.
  - `text` (and `revoke.rowButton|menuItem|confirmButton`, `select.option`) may be a list of up to 8 alternatives.
    `textRe`: ≤ 100 chars, anchored and case-insensitive by the engine; lint refuses lookarounds/named groups,
    backreferences, `{}` and quantified groups containing quantifiers. Matching: exact alternative → regex → substring;
    dialog buttons first.
  - `pick: "first"|"last"|0-50` chooses among the best matches by position (lint warns without a `note` saying what it
    picks).
  - `expect: "<selector>"`: re-click (bounded backoff) until it appears. A `mints` click is re-clicked only if the page
    fingerprint (URL, node count, text length, open dialogs) **and** the request counter are unchanged; otherwise
    `expect-missing` → finish by hand.
  - `readKey.from: "response"` needs `urlPrefix` (https, with a path, on `domains`); falls back to the DOM read.
- Optional: `perms` (list of permission strings the keys this recipe creates get, e.g. `["r2:read"]`; recorded on minted
  keys with `permsSource: "recipe"`; a hint, never verified; `get --perm` refuses to mint when they don't cover the
  request; with `permsAllowed` they are the default the `checkPerms` step ticks), `permsAllowed` (engine 8, with a
  `checkPerms` step: the only permission checkbox labels a get may ask for), `labelFormat` (`"snake"`: the site's name
  field takes only lowercase letters, digits and underscore; the helper turns the key's label into that before the run,
  default labels too, so the ledger label and the name on the site are the same; helper-side, not engine-gated),
  `envAliases` (≤ 8 other names apps use for this key, e.g. `COHERE_API_KEY`; `keystand init` maps them; unique across
  the library like `envVar`), `keysPage`, `loginPatterns`, `loginCookie` (name; presence only), `reauthPatterns` (≤ 10
  URL parts or page text), `signIn {sso?: [google|github|microsoft], emailCode?: {from, since?}}` (how an agent may sign
  in on a login page: [agent-sign-in.md](agent-sign-in.md); ignored by older engines, which wait for the human, so not
  ENGINE-gated), `expiry {days}`, `check {url, header, value, method?, body?, headers?, vars?}` (a free validity
  endpoint, on `domains`; it must refuse a made-up key of the recipe's shape with 401/403: `learn finish` probes it and
  refuses to save one that answers 2xx, and `keystand recipe probe-check <site>` checks a saved one. `headers`: at most
  4 extra fixed request headers an API requires, e.g. Runway's `{"X-Runway-Version": "2024-11-06"}`; names
  `[A-Za-z][A-Za-z0-9-]{1,40}` and never one the client or `check.header` sets (Authorization, Cookie, Host, Content-_,
  User-Agent, Origin, Sec-_, ...), values literal (letters, digits, spaces and `. _ : / = , ; + -`, at most 100, or
  `{var:name}`): no `{key}`, no `$ENV`; the key goes only in `header`/`value`),
  `revoke {rowButton, rowButtonSelector?, rowText?, menuItem?, confirmButton?, nativeConfirm?, mode?, confirmPageText?}`
  (or alone `revoke {unsupported}`: [A site that cannot delete its keys](#a-site-that-cannot-delete-its-keys))
  (`mode: "page"` and `confirmPageText`, engine 12: [One-key sites and page revokes](#one-key-sites-and-page-revokes);
  also the top-level `oneKey` and `create`), (`rowButtonSelector`: a ≤ 100-char CSS selector run inside the matched row
  only, for icon-only delete controls; it must match exactly one element; then `rowButton` is optional. `rowText`: how a
  row shows our key when the page has no masked display, `{label}` plus one `{lastN}` (N 3-8), e.g. OpenRouter's
  `"{label}({last3})"`; the helper fills it), `check.hint` (a plain phrase of at most 100 characters: how a recording
  saw the key work; documentation only), `check.rejectedIf` (plain text, 3-60 characters: a 2xx answer whose first 8 KB
  carry it counts as the key refused, for an API that never answers 401, such as Railway's GraphQL `"Not Authorized"`;
  read by the helper's check only, ungated: an older client counts the 2xx as valid, as before),
  `account ({page} | {url, field})`, and free text `note`/`docs` (stripped from the feed). `revoke.confirmType` (engine
  7): `"{label}"` or `"{siteLabel}"` (both the name the site shows, i.e. the label at creation, even after a local
  `keystand label` rename), one word of letters (≤ 20) or the fixed words the dialog asks for (up to six words of
  letters, ≤ 40 characters: Gladia's `revoke API key`), typed into the confirm dialog's one text field before
  `confirmButton` (needs one); the helper fills it and sends `confirmValue`.
- Lint also rejects unknown fields/actions, recorder leftovers (`url`, `via`), delete/revoke-style wording outside
  `revoke` (every alternative and every `textRe`), and emails, keys, UUIDs or 8+ digit runs anywhere (UUIDs are fine in
  `docs` URLs). It warns on "no expiration" / "no limit" choices.
- Key pattern (engine, recorder, scrubbers, lint): 24+ of `[A-Za-z0-9_-]` with a letter and a digit; a `.` may sit
  inside when 8+ key characters follow it (z.ai `{32hex}.{secret}`). In a drive or learn session the helper also masks
  any whole token that fully matches the session site's own key regex (`patterns/<site>.json`, through `keyRegexFor`),
  however short: MapTiler's 20 base62 characters are under the generic 24. It does so in the page (`snapshot`, `look`)
  and again on every drive/learn answer (`rows`, refs, errors). There is no generic rule for shorter tokens.
- Saving a learned recipe (`keystand save` / `learn finish`) tidies then lints; a failure is **rejected** (popup Learn
  keeps its recipe in that browser only); your own recipes in `~/.keystand/recipes` that fail lint are **refused** too
  (stderr says why once per file version).

## Resolution order (helper and extension)

1. **user**: `~/.keystand/recipes/<site>.json` (the extension: recipes learned in the popup). Always wins. If it fails
   and an official one exists, the CLI says so: `keystand recipe rm <site>`.
2. **dev**: the checkout's fetched `recipes/` (the keystand-recipes clone, above), only in dev mode, which takes an
   explicit `KEYSTAND_DEV=1`. Running from a git checkout no longer turns it on by itself (a cloned repo in the working
   folder could otherwise shadow the signed recipes); `deno task serve` and the test tiers set the variable, so the
   helper here serves those recipes, edits included (`KEYSTAND_DEV=1 deno run -A src/cli/main.ts serve` by hand). The
   working folder counts as a checkout only in dev mode. A checkout that has not fetched `recipes/` yet (it has
   `recipes.lock.json`) has no dev recipes: resolution falls through to official.
3. **official**: the helper takes the newer of its verified feed cache (`~/.keystand/feed/`) and the verified bundled
   snapshot (`extension/recipes.json`); the extension has only the bundled snapshot. Recipes needing a newer engine are
   skipped for a compatible copy.

### The domain ceiling

Whatever its source (user, dev, feed or bundled snapshot), a resolved recipe runs with **its declared `domains` that
fall under the registry's domains for its site**: the registry baked into the binary (`src/generated/sites.ts`, compiled
from `sites/registry.json`; `src/core/ceiling.ts`). A declared domain outside them is dropped; if none is left, the
registry's own list is used. Its `site` is set to the name it was resolved under. A **multi-tenant root**
(`atlassian.net`, `fal.run`, `railway.app`, `weaviate.cloud` and common hosting suffixes such as `vercel.app`;
`MULTI_TENANT` in `src/core/pyurl.ts` and `extension/background.js`) matches only that exact host, never its subdomains,
in lint and at run time.

A **site the registry doesn't list** (a site you taught yourself) keeps the domains its recipe declares, so learning and
getting keys work, but it gets **no automatic key check**: a check sends a stored key, and only the registry says where
a site's API really is. Its keys read as validity unknown. (The one exception is the probe before a learned recipe with
a `check` is saved: it sends a made-up key, never a stored one.)

**Per-key values in checks.** A check may need facts that differ per account. All of them are non-secret, never printed
or logged, and the key still goes only to the recipe's own domains (the ceiling is checked on the filled-in URL).

- `{key}` may sit in `check.url`'s path or query (MapTiler `?key={key}`, Algolia `/1/keys/{key}`), percent-encoded,
  never in the scheme or host.
- `{profileEmail}` in `check.value` (also inside `{b64(...)}`, e.g. Upstash's `Basic {b64({profileEmail}:{key})}`): the
  email of the Chrome profile the get ran under. The helper records it on the key's ledger row (`checkEmail`) only when
  the recipe's check names it; with none known the check sends nothing and says unknown.
- `check.vars` (at most 3): `{appId: {from: "page", near: "Application ID", match?: "[A-Z0-9]{10}"}}` reads a short
  value (letters, digits, `_`, `-`, 4 to 64 characters) from the page the mint left, as the word after the label words
  `near` (with no `match` it must contain a digit); `{ref: {from: "url", match: "/project/([a-z]{20})(?:/|$)"}}` takes
  the first capture group from the page address. The Playwright runner reads them right after the key is read; a value
  it cannot read is left out, never guessed. The helper stores them on the row as `checkVars`. Use `{var:appId}` in
  `check.url` (host label, path or query), in `check.value` and in `check.headers` values. Lint: every `{var:x}` is
  declared, every declared var is used, and the host template (with a stand-in for each var) is on the recipe's
  `domains`; under a multi-tenant root (`supabase.co`) the var is the whole one label before the root
  (`https://{var:ref}.supabase.co/...`). The Keystand extension does not capture vars yet: a key it made has none, and
  its check says unknown until `keystand check` finds the value (a Playwright get records it).
- A host with a var in it is never baked into the helper (`CHECK_HOSTS`): the extension calls it, with the URL, value
  and headers already filled in by the helper.

**Env vars in checks.** `check.url`, `check.value` (also inside `{b64(...)}`), `check.body` and `check.headers` may name
only the env vars on `CHECK_ENV_ALLOW` (`ATLASSIAN_SITE`, `ATLASSIAN_EMAIL`): non-secret values a person sets. Lint (v1
and v2) rejects any other `$VAR` / `${VAR}`, and the helper never reads one (nor any store's auth variable) at run time.
`https://$ATLASSIAN_SITE.atlassian.net/...` is the one tenant template: the subdomain comes from the person's env and
must be a single DNS label.

Helper-started jobs (`get`, `canary`, `revoke`) carry the resolved recipe and
`recipeMeta {source, version, hash, level, shadows}`, so the extension runs exactly what the helper chose. The
extension's own resolution (user → the local helper's `/recipes/<site>` → the snapshot bundled in its package) only
serves popup runs. **The extension never fetches the feed or any recipe from the network** (Chrome Web Store remote-code
rule, [store-listing.md](store-listing.md)): newer official recipes reach it only inside helper jobs. **Never fall back
to another recipe mid-run** (it could mint twice).

### A site that cannot delete its keys

`revoke: {"unsupported": "<one plain sentence for the person>"}` says the site only lets a key expire (WorkOS: "WorkOS
API keys can only be expired in the dashboard, not deleted."). It stands alone in `revoke` (no `rowButton`,
`confirmButton` or any other revoke field). The sentence is one line, at most 200 characters, with no URL and no second
sentence; lint refuses anything else, and it is the only place a person-facing sentence ships in the feed (not stripped
like `note`).

- `keystand revoke <id>` answers with that sentence, word for word, before any approval, job, browser or store: status
  `needs_human` (exit 2, as for any refusal by design), `reason: "revoke_unsupported"`, `message` and `notes` carry the
  sentence, `error` and `human` are null. It never opens a browser or clicks, never touches a store, and leaves the
  ledger row as it is. Both engines: the helper answers before a job exists. (Rotate or `rotate --finish` of such a key
  gets the same answer, so its old key stays.)
- `keystand check` works as for any key. `check`, `revoke` and `keystand list` note `revokeUnsupported` on the key's
  ledger row; `list` shows `[cannot be revoked here]` (and `revoke: "unsupported"`, `revokeNote` in `--json`), so it is
  not read as a leftover problem.
- Proof: such a recipe can reach `verified.level: key` (signed in, made a key, `check` passed) and no further. Lint
  refuses `start-to-revoke` and `lifecycle` with it: those mean a revoke was proved. A tool that counts keys as proven
  or revoked counts these keys as made and checked, never as revoked.

### One-key sites and page revokes

Two recipe features for a site like MapTiler (a free plan holds one key, and revoking is a link in the key's row to a
page with one confirm button). Both are engine 12 (`ENGINE_FEATURES`: `revoke.mode page`, `oneKey / create`).

- `revoke.mode: "page"` with `rowButton` (the row link's label), `confirmButton` (the one button on the page) and an
  optional `confirmPageText` (an anchored regex, the `textRe` limits: some short block of the page must match it in
  full). No `menuItem`, `nativeConfirm`, `confirmType` or `rowButtonSelector`. The row is found by the usual rules (the
  site key id, a unique display, row text); the engine takes the link from THAT row's own `href` (https, on the recipe's
  domains, never built), opens it in the revoke's own tab and checks the page: it says what the recipe expects, its
  address carries the site key id (else it shows our name or masked display), no other row's name or mask, not several
  keys; exactly one confirm button in one form (never a link, nothing in the nav) is pressed once. The keys list is then
  opened again: only it proves the row gone. A site key id may be a UUID in a row link's path
  (`/account/keys/<uuid>/revoke`): the engine reports it as the row's `hrefId`.
- `oneKey: true` with `create {url, nameSelector?, submit, keySelector?}`: `keystand rotate` of such a key revokes the
  old key on the site first (pending ledger row; every store copy stays), then makes the new one through `create` (go to
  `url`, type `{label}` into `nameSelector`, press `submit`: the one mint click; read the key from `keySelector`),
  checks and delivers it to the same places and only then clears the old key's copies. A failed revoke makes no key; a
  failed create after the revoke is reported (`keystand add <site>`), never retried. `get` of such a site never uses
  `create`.

### Method auto: the engine reads the row (engine 15, Playwright only)

Decided 2026-12-19 by the maintainer. `"revoke": {"method": "auto"}` names no control. The recipe picks the method,
never a run-time guess: a recipe without `method` runs the named method above exactly as before, and `method` beside any
named-control field (`rowButton`, `rowButtonSelector`, `menuItem`, `confirmButton`, `mode`, `rowOpen`, `after`, ...) is
a lint error and a refused job. Full rules: [invariants.md](invariants.md#revoke-row-scoped-every-check-must-pass) and
[revoke-simple.md](revoke-simple.md#method-auto).

What the engine does, in order (`src/playwright/revoke_auto.ts`, the chooser in `src/core/revoke_auto_pick.ts`):

1. Finds our key's one row with the simple finder (`src/core/rowfind.ts`), nothing else. Table rows, list items and
   lists built from plain boxes.
2. Reads the controls inside that row only: visible text, `aria-label`, `title`, the `<svg><title>`, a tooltip shown on
   hover, the test id, the icon's class, the icon's shape (`src/core/icon_shapes.ts`). Delete words: delete, revoke,
   remove, trash, bin, destroy, erase. Never regenerate, rotate, roll, reset, renew or restore. Never a bulk control
   (all, selected, every).
3. Presses one control, once: the one delete; else the one menu ("more", three dots, `aria-haspopup`); else the row's
   one control with no name at all. Two candidates at any step stop with nothing pressed.
4. Reads only what that press opened. A menu: its one delete item is pressed. Something that is not a delete (a rename
   dialog): Escape, stop.
5. In the layer our press opened: stops if it names another key that is on the list; types our key's name or the word
   the dialog quotes (letters only) into its one field; ticks one "I understand" box; presses the one delete-like
   confirm. A native prompt our press opened that says delete, revoke or remove is answered OK; any other is Cancel.
6. Proves it by the usual rules: the delete request, else the list loaded again without our row, else "pressed,
   unverified".

Optional fields (all others are refused): `rowText` (as above), `openVia` (the tab to open first), `words` (up to 8 more
delete words for this site, 1 to 3 words of letters each, e.g. `["Deactivate"]` or a translation; never a regenerate or
bulk word), `confirmType` (a fixed word the dialog wants), `nativeConfirm`, `verify`, `recorded`, `note`.

- `verify`: how to check the key is gone, as the steps Muse verified its own delete by (the guide writes them). An
  ordered list of 1 to 8 read-only steps; nothing is pressed: `{action: "goto", path: "/..."}` (a path on the keys
  page's host; no host, query or fragment), `{action: "reload"}`, `{action: "wait-list-drawn"}`,
  `{action: "expect-absent", text: "{label}"}`, `{action: "expect-text", text}` (at most 60 plain characters, `{label}`
  allowed), `{action: "expect-count-drops"}`. At least one expect step. The engine runs them after the confirm, as
  written, and that is proof route (c) for this recipe: every step must hold and our key must have been looked for
  (`expect-absent` or `expect-count-drops`) on a page loaded after the press (the list is loaded again first when the
  steps never load one). Our row seen again is "still there". Words alone (a toast) are never the proof, and a list that
  did not draw proves nothing: "pressed, unverified". The delete request (a) and the stored key's check (b) decide as
  always, and a check answering 2xx beats it.
- `recorded {rowButton?, rowButtonSelector?, menuItem?, confirmButton?, confirmType?, nativeConfirm?, note?}`: what a
  recording pressed, as words. Documentation only: the helper strips it from the job and no engine reads it.

`deno run -A tools/muse_to_phases.ts <recording.jsonl> <site>` writes a Muse recording's delete this way
(`--named-revoke` for the old form). The extension answers `needs_human`, reason `needs_playwright`, before any job.
Every stop carries one reason code from a closed list (`src/core/revoke_why.ts`: `opener-not-found`, `two-controls`,
`menu-item-not-found`, `confirm-not-found`, `another-keys-row`, `still-there`, `proof-unclear`, `email-confirm-pending`,
...), for both methods, in the result's `why` and the dev test log.

### A key list behind more than one click

`revoke.openVia` is the text of the link pressed after `keysPage` loads, when no address reaches the key list alone (a
per-account URL). Some consoles draw the list two or three clicks from the only address that loads (Qdrant: Access
Management, then Cloud Management Keys). Then `openVia` is a list of up to 3 link texts, pressed in order:

```json
"revoke": { "method": "auto", "openVia": ["Access Management", "Cloud Management Keys"] }
```

- A plain string is one link, exactly as before, and needs no newer engine. The list form (any length) needs engine 16
  (served since ENGINE 16); an installed copy older than 16 never takes such a recipe from the feed. The Keystand
  extension presses `openVia` (either form) from engine 17; the helper sends such a revoke only to an engine-17
  extension ([extension-parity.md](extension-parity.md)).
- Since 1.1.5 (Playwright): an entry that does not draw as exact text (an icon's `<title>` adds a word) is pressed when
  exactly ONE button, link or tab has those words as its own text without its icons; when no entry was pressed the list
  is never read as "already gone" ([invariants.md](invariants.md), "Navigator engine features").
- `revoke.slot` (Playwright, since 1.1.5): the fixed row words of a site that holds one key of a kind and shows no name
  or mask (Healthchecks: `"slot": "API key"`, beside a named `rowButton`). Used only when the stored key answers its
  check on a baked check host 2xx right then, and the pick always asks once.
- `revoke.checkLag` (since 1.1.8, read by the helper only): whole seconds, 30 to 600, that the site takes to stop
  accepting a deleted key (Kong Konnect: about 6 minutes). After the delete, the proof check is asked again every 30 s
  for that long. Nothing is pressed again, and a key that still answers 2xx at the end is still `key_still_valid`.
  Needs a `check`.
- Navigation only: each entry is matched as the exact text of a link or tab, pressed at most once. Lint and the runner
  refuse (before anything is pressed) an entry with delete-like, replacing or bulk wording (delete, remove, revoke,
  regenerate, rotate, roll, reset, expire, "revoke all"...).
- A link that does not draw within its wait is passed over and the next one tried (the page may already be past it).
  After every press the address must still be on the recipe's domains, else the revoke refuses. The proof's reload of
  the list presses the same links again.
- Works with both delete methods (named controls and `method: "auto"`).

### A revoke through several pages

Some sites delete a key only on its own page (searchapi: the list row has the key's name link and a View button, then
the key's page, Edit, Delete (a link that opens a dialog), and a Confirm dialog). Engine 14, Playwright only: a paired
extension refuses it before a tab opens (`runs only through Playwright`), as it does `expire`. (`goneStatus` runs in the
extension from engine 17.)

```json
"revoke": {
  "rowText": "{label}",
  "rowOpen": { "text": "View" },
  "after": [{ "click": "Edit" }, { "click": "Delete" }, { "click": "Confirm" }]
}
```

- `rowOpen {text | textRe | selector}`: the control inside OUR row (a link, a View button, the name link). The row is
  found and approved by the usual rules first (id, name, mask, only row); `rowOpen` replaces `rowButton` and is never
  destructive wording. It is pressed once.
- `after`: 1 to 4 single clicks, in order, each `{"click": "<label>"}` or `{"click": {text | textRe | selector}}`, the
  last one the confirm. Each must be the one visible control of that name on the key's page (in the open dialog, when
  there is one). Not with `rowButton`, `menuItem`, `confirmButton`, `confirmType`, `mode`, `inlineConfirm`,
  `overlayConfirm`, `expire`, `goneStatus`. `nativeConfirm` still works.
- Before every click in `after` the page must show our key (its name, mask or a long id its row showed) and no other
  row's name or mask (in the open dialog, when there is one); otherwise the revoke refuses and nothing more is pressed.
  A missing control is an `error` naming the step; nothing is retried. The keys list is loaded again and the usual gone
  proof applies.
- Muse does not compile this form yet: a recording with more than one hop after the row press still writes a single-page
  revoke (or none) and a note; write `rowOpen` and `after` by hand.

### A delete inside a panel

Some sites open no page of the key's own: `rowOpen` opens a PANEL, inside the list or beside it, and the delete is in
that panel (Instatus: each row's "Details for <name>" button opens Edit, Rotate, Copy key ID, Revoke in place, and
Revoke turns into "Click again to revoke"; GoldRush: pressing a key in the list fills a panel beside it whose Details
tab holds "Delete key"). The other keys' rows stay drawn beside the panel, so the several-pages rule above ("the page
shows no other row's name") refuses. `"panel": true` (engine 16, Playwright only; the extension refuses it by name) says
the clicks are inside the panel our press opened:

```json
"revoke": {
  "rowText": "{label}",
  "rowOpen": { "selector": "button[aria-label^=\"Details for\"]" },
  "after": [{ "click": "Revoke" }, { "click": "Click again to revoke" }],
  "panel": true
}
```

- Only with `rowOpen` + `after`; everything in "A revoke through several pages" holds (one row pinned and approved
  first, `rowOpen` pressed once in that row, each click the one control of its name, never retried, no bulk wording, the
  same gone proof).
- The panel is found after every press (`src/playwright/panel_page.ts`), and the first rule that finds anything decides:
  (1) our row now holds more controls than before the press, one of them new: the panel is in our row; (2) a new box
  with a control drawn straight after our row; (3) a box outside every key row, holding none, that names our key (the
  largest such box: a panel beside the list, drawn again for our key). Two candidates by the deciding rule, or none,
  stop with nothing more pressed. A dialog, a toast, a tooltip and the page's nav, header and footer are never the
  panel.
- Before each click the panel (or a dialog our clicks opened, which is looked in first) must show our key and no other
  row's name or mask; the click is looked for only there. In a panel a tab counts as a control (GoldRush's Details tab).
- `inlineConfirm` still does not go with `menuItem`: a confirm drawn in place inside a panel is written as this form.

### A revoke that finishes with an emailed confirmation

Decided 2026-12-19 by the maintainer (a delete may finish with an emailed confirmation, read as narrowly as a sign-in
code; the full rule is in [invariants.md](invariants.md), "Revoke: emailed confirmation"). Some sites do not delete a
key when Delete is confirmed: they email a link to open, or a code to type, and the key lives until that is done. Engine
15, Playwright only (the feed does not serve it to engine 14; a paired extension refuses it by name).

```json
"revoke": {
  "rowText": "{label}",
  "rowButton": "Delete",
  "confirmButton": "Delete token",
  "emailConfirm": { "from": "example.com", "kind": "link", "subjectRe": "^Confirm (?:the )?deletion" }
}
```

```json
"emailConfirm": { "from": "example.com", "kind": "code", "button": "Confirm" }
```

- `from`: the sender's domain, on the recipe's own `domains` (never an address; a subdomain of it matches too).
- `kind`: `"link"` (the message's one https link on the recipe's domains is opened in the revoke's tab; needs the
  person's `magic_links`) or `"code"` (typed into the one text field of the dialog our press opened; needs
  `email_codes`).
- `subjectRe` (optional): a pattern the subject must match, anchored with `^`, same rules as other recipe patterns. Add
  it whenever the site sends other mail from the same domain.
- `since` (optional): only `"press"`. Mail older than our delete press is never read, with or without the field.
- `button`: the one button pressed once afterwards. Required for `code` (the dialog's submit); optional for `link` (a
  confirm on the page the link opens). Never bulk wording.
- Not with `expire`. Everything else of the revoke (row, menu, confirm, proof) is unchanged, and a recipe without
  `emailConfirm` runs exactly as before.
- No mail within about a minute, the setting off, or a link that is not exactly one https link on the site's domains:
  `keystand revoke` answers `partial`, reason `email_confirm_pending`, and keeps the stored copies. The person confirms
  in their own mail; `keystand check <id>` then sees the key dead and settles it. Nothing is pressed again. A recipe
  with `emailConfirm` should have a `check` (lint warns without one).
- Muse: the guide reads no mail. When the page says, after the delete press, that the delete is confirmed by email, it
  writes an `email_confirm` row and stops for a person; the converter turns that row into `emailConfirm` with the site's
  own domain as the sender (a note says it is assumed). Check `from`, and add `subjectRe`, against the real message.

### Regenerate-only sites (regenerate is rotate)

Decided 2026-12-18: for a site with ONE key per account whose only way to change the key is a Regenerate or Roll button
(no delete, no name field: Twelve Data, Comet, GNews), Keystand treats regenerate as rotate. Engine 14
(`ENGINE_FEATURES`: `oneKey / regenerate`); the Playwright runner implements it, a paired extension refuses it before
anything is clicked.

- `oneKey: true` with `regenerate {url?, button, confirm?, nativeConfirm?, keySelector?}` and no `create`, no `revoke`.
  `button` is the Regenerate control; with `confirm` it only opens a dialog and the dialog's `confirm` is the one mint
  click, else the button is; `nativeConfirm` (instead of `confirm`) answers a native `confirm()` OK only when its text
  contains that string, and only in this run; `keySelector` is the one element that shows the new key.
- The recipe's own `steps` still only read the existing key (`readKey.existing`). `keystand get` never presses
  Regenerate.
- `keystand rotate <id>` writes the pending rotation row (mode `regenerate`), presses once (the mint click: the site
  kills the old key by its own rule), reads the new key, checks it, then checks the OLD value fails the recipe's `check`
  (the proof; with no check or no readable copy the site's rule is noted instead), delivers to the same stores and only
  then clears the old key's copies. A read that fails after the press is reported and never retried
  (`keystand add <site>`). A refusal before the run (no approval, extension browser, a profile choice) leaves the old
  key active.
- `keystand revoke <id>` refuses with `no_delete_regenerate_only` before any approval: regenerating replaces a key, it
  doesn't remove one. It never presses Regenerate.

- A `readKey.existing` run records the page's one row as the key's row (`siteRecord.rowBy: siteKeyId`, confidence
  `strong`, `matchedBy: existing-key`) when the page lists exactly one row with a site key id, so a revoke can find it
  and `revoke_approval trusted_own` can apply. The site's own key shape (the job's `keyRegex`) is masked in every row
  the extension reports, and the helper takes the key's text out of them too: a key shown in plain text never reaches
  the ledger.

### Two-part keys (an id and a secret)

A site whose credential is two values that only work together (Mux: token id + token secret) declares `keyParts`: the
id, then the secret. The secret is the recipe's own key (`envVar`, the `readKey` step); the id is read from the same
dialog by a `selector` or by the label words `near` it, and stored under its own env var beside the secret. A check uses
both with `{part:id}` in `check.value`, for example `"Basic {b64({part:id}:{key})}"`. Playwright only, `.env` and the
recovery store only, engine 15. The whole design: [two-part-keys.md](two-part-keys.md).

### Recipe format 3 (optional, alongside v2)

Step 3 of the recipe-engine rethink. A v3 recipe is nine fields of words and nothing else: no CSS selector, no generated
id (`#x`, `.btn`, `[name=..]`, `:r1:`, uuids, hash suffixes: the linter refuses all of them), `src/core/recipe/v3.ts`.
`"format": "keystand.recipe/3"`, `site` and `legacy` are the envelope. Needs engine 15 (not shipped yet: today's engines
run v2 only, and the feed carries both forms for one release once v3 is published). v2 files stay as they are; nothing
reads v3 until the engine does.

```json
{
  "format": "keystand.recipe/3",
  "site": "mockdash",
  "domains": ["mockdash.dev"],
  "envVar": "MOCKDASH_API_KEY",
  "keysPage": "https://app.mockdash.dev/keys",
  "signIn": { "route": ["github", "email code"], "from": "mockdash.dev" },
  "create": { "press": ["Create API key"], "name": ["Name"], "key": ["API key"] },
  "delete": {
    "path": ["View", "Edit", "Delete", "Confirm"],
    "typeConfirm": "{label}",
    "nativeConfirm": "Delete this key?"
  },
  "check": { "url": "https://api.mockdash.dev/v1/me", "header": "Authorization", "value": "Bearer {key}" },
  "when": [{ "see": "Accept all cookies", "press": "Reject all" }],
  "nav": ["Settings", "API keys"],
  "legacy": { "...": "the v2 recipe, verbatim" }
}
```

- `domains`, `envVar`, `keysPage`, `check`: the same rules as v2. `signIn.route`: `github`, `google`, `microsoft`,
  `email code` (the sender in `from`). Settings still decide whether a route may be used.
- `create`: `press` the button words, `name` the name field's words, optional `key` hint words for where the key shows.
- `delete.path`: 1 to 5 words. The first is pressed inside OUR row (after the usual ledger pin); each later one inside
  what the previous press opened. An `icon:trash` entry is a control named by its icon (aria-label, `<img alt>`, svg
  title, test id), for icon-only buttons; it needs a step after it. Run by the multi-hop revoke above: more than one
  entry means `path[0]` is `rowOpen` and the rest `after`; every guard stays (one row pinned before the click, never
  retried, only our row's dialog or page, `nativeConfirm` exact text, the gone proof). `path[0]` may be the row's own
  Delete button that opens a confirm dialog; a bulk control ("delete all keys") is never allowed.
- `delete.typeConfirm` (the confirm asks for the key's name typed) runs the single-page form (row control, menu item,
  confirm button: a path of 2 or 3 words, no icon), because the multi-hop revoke does not type names.
- `when`: unordered "when you see X press Y"; only reversible presses (no create, delete, accept, upgrade).
- `nav`: words to press to get from the start to the keys page.
- `legacy`: the v2 recipe it was made from, verbatim; the fallback for reach, read and find, never across a mint or
  delete.
- There is no command for it yet: `convertV2ToV3` (`src/core/recipe/convert3.ts`) is the mechanical converter; it
  reports what it cannot map.

## ENGINE

- **16** (current): `revoke.openVia` as a list of up to 3 links pressed in order (Rollbar, Qdrant), and `revoke.panel`
  (a multi-page revoke whose clicks are inside the panel `rowOpen` opened: Instatus, GoldRush). Both run on the
  Playwright runner alone. The rows live in `ENGINE_FEATURES`; a recipe using either needs engine 16 and is served only
  to engine >= 16 (`tests/deno/engine16_test.ts`, `carry_feed_test.ts`); an engine-15 copy skips it in the feed, so it
  keeps its older recipe or none. `NEXT_ENGINE_FEATURES` is empty until engine 17 work.
- **15**: `revoke.method: "auto"` with `words`, `verify`, `recorded` (the Playwright runner alone runs it; the extension
  path is answered `needs_human` before any job), `revoke.emailConfirm` (a delete finished by an emailed link or code),
  and `keyParts` (a two-part key, `docs/two-part-keys.md`). The rows live in `ENGINE_FEATURES` in
  `src/core/recipe/features.ts`; a recipe using either needs engine 15 and is served only to engine >= 15
  (`tests/deno/engine15_test.ts`).
- An integer in `extension/background.js` and `ENGINE` in `src/core/resolve.ts`: both at **16** (the helper serves
  engine-16 recipes; job payloads: `tests/deno/engine7_jobs_test.ts`). 12: `revoke.mode: "page"`,
  `revoke.confirmPageText`, `oneKey`/`create`, the row-link uuid as a site key id, site-shaped keys masked in reported
  rows. 11: short keys under a strict job `keyRegex` (a job gate, not a recipe field: `jobNeed`; see "Short keys"
  above). 10: `click.capturePrompt` and `readKey.existing` (`tests/deno/engine10_test.ts`; an engine-9 extension would
  cancel the prompt and stop, or hide the existing key behind the baseline). 9: `readKey.reveal` (dialog or row-scoped;
  an engine-8 extension silently drops it). 8: `permsAllowed` and the `checkPerms` step (the get job carries `perms`).
  7: `revoke.confirmType` and revokes scoped to what the row button opened (`revokeStep`). 5: the `probe` job. 6: recipe
  format v2 replayed natively (`extension/replay.js`), snapshot refs, and the paired keystand helper on 8798 (see
  [repo-layout.md](repo-layout.md)). 2: domain guard, `revoke.menuItem`/`confirmButton`, `check.method`/`body`. 3:
  `readKey.from: "response"`, label lists/`textRe`, `pick`, `expect`, `select`, `{date+N}`. 4:
  `revoke.rowButtonSelector`, `revoke.rowText`, and revoke jobs that find the row by masked display or rowText (no site
  key ID). `loginCookie`, `reauthPatterns` and `expiry` are ignored by older engines without harm, so they aren't gated.
  Bump both when the engine learns a new action or field that an older engine would get wrong, and add a row to
  `ENGINE_FEATURES` in `src/core/feed.ts`.
- The bundler stamps each recipe's `minEngine`. The extension sends `X-Keystand-Engine` on `/next`; the helper refuses
  (409, "update the Keystand extension") jobs needing a newer engine, and `JobBox` filters by engine on top of the
  profile routing.

## The feed

- `https://recipes.keystand.dev/v1/recipes.json` + `.sig` (override `KEYSTAND_FEED_URL`). Format:
  `{format: 1, version: YYYYMMDDHHMM, generatedAt, commit, minEngine, recipes: {site: {hash, minEngine, verified, recipe}}}`;
  the hash is sha256 of canonical JSON (sorted keys, Python-compatible separators and escaping: `src/core/pyjson.ts`).
  The signature file lists `{keyId, alg: "Ed25519", sig}`; any one verifying under a pinned key passes.
- Optional `release: {cli, extension, minCli?, minExtension?}`: the latest released versions, copied from the tracked
  `release/latest.json` (written by `deno task release latest` after a release is published, [release.md](release.md))
  when present; an invalid file fails the bundle. It shares the bundle's signature and anti-rollback. The helper reads
  it from the newest verified bundle (`src/core/update.ts parseRelease`: X.Y.Z digits only for the CLI, 1-4 numbers for
  the extension; anything else drops the whole block) for `keystand update`, `GET /version` (CLI) and `GET /ext/version`
  (the paired extension's update card). Older helpers and the extension's `bundled.js` ignore the field; it is data, not
  an engine feature, so ENGINE didn't change. Nothing in it becomes a command: the update command is a fixed string
  chosen by how the binary was installed.
- Only `canary|minted|key|start-to-revoke|lifecycle` recipes ship (the last three as `lifecycle`), with `note`, `docs`,
  `verified.notes` stripped. `keystand recipe bundle` is deterministic per commit (version = HEAD commit time).
- **Pinned keys:** `TRUSTED_KEYS` in `src/core/feed.ts` and `extension/bundled.js`. They hold the placeholder
  `{"UNSET": ""}` until the maintainer generates the real key; with the placeholder the feed (and any snapshot) is
  **disabled** and only user/dev recipes run. Rotation: add the new key, release, CI signs with both, later drop the
  old. Compromise: release without that key.
- Anti-rollback: the last good `version` is stored (`~/.keystand/feed/state.json`) and lower versions are refused. No
  expiry, by decision: re-signing is not automated, so an expiry would break every install the day nobody re-signed. A
  mirror can therefore withhold newer feeds (freeze), including a newer block list; it cannot forge or roll back one.
- Only the helper pulls the feed: hourly, and after a failed job at most every 5 minutes. The extension never does
  (1.0.0 removed its own hourly refresh and its `github.io` host; an update deletes its old `feed` / `feedLastVersion`
  storage). The release ships the latest verified bundle inside the extension zip as `recipes.json` + `.sig`
  (`bundled.js` verifies it against the same pinned keys; the Python helper reads the same file as its bundled
  fallback). Planned: a per-site lookup on a miss and a failure re-check that reports the failing step
  ([recipe-lookup.md](recipe-lookup.md)).
- Publishing is by hand, on the maintainer's computer (first published 2026-12-15):
  `deno task feed --out <dir>
  --commit <keystand-recipes commit from recipes.lock.json>` lints the fetched `recipes/`,
  bundles, signs with `~/.keystand/feed-signing.private.json`, verifies against the pinned keys and leaves out anything
  below `canary`. Commit `<dir>/v1/` to the `gh-pages` branch of keystand-recipes (GitHub Pages serves it at the feed
  URL). Do this after a recipe change is locked here; nothing does it automatically.

### The block list

The feed's kill-switch (`src/core/blocklist.ts`). An optional `blocklist` array inside the signed bundle switches off a
bad service, a bad recipe or a domain without a new binary or a Chrome Web Store review:

- Entries: `{site, recipe?, domain?, reason, since}`. `site` is a site name, or `*` with a `domain` (any recipe on that
  domain or a subdomain). `recipe` is one recipe's feed hash (`sha256:…`): only that recipe is blocked and a fixed one
  can ship. Every field an entry names must match. `reason` is a fixed word, shown with a fixed sentence, never free
  text: `unsafe-recipe`, `broken-recipe`, `compromised`, `site-request`, `legal`, `other`. `since` is YYYY-MM-DD. At
  most 500 entries; one invalid entry invalidates the whole field (it is then treated as absent).
- Trust: the same Ed25519 signature and anti-rollback as the recipes; nothing else is read. The list in force is the one
  in the newest verified bundle that carries a valid field (the feed cache, the copy the helper keeps beside it in
  `~/.keystand/feed/blocklist-bundle.json(.sig)`, or the bundled snapshot), re-verified on every read. A tampered,
  unsigned, rolled-back or unreachable feed changes nothing; a newer feed **without** the field (or with a malformed
  one) keeps the previous list; only a newer bundle with an explicit list replaces it (`[]` lifts every block).
- Effects, enforced by the helper (and by the CLI for the checks it runs itself), so they work with an old CLI and an
  old extension: `get` and `checkvalue` are refused before anything runs (no reuse check, no pending row, no job); no
  job for that site, recipe or domain is handed to the extension (`get`, revoke, check, learn, drive: kind `blocked`,
  the reason code, never page text); `keystand check`, `add`, `link`, `replace` and `rotate` send no key to the blocked
  site's check endpoint (validity unknown); the popup gets no recipe from the helper for it. `keystand get` prints one
  line (`keystand: failed: <site> is switched off by a signed Keystand block (<reason>: …)`, exit 1; `--json`:
  `status: error`, `reason: blocked`, `blocked: {site, reason, since}`).
- What it does not cover: the extension never fetches the feed (Chrome Web Store rule), so a popup run started with no
  helper running, or from a recipe the user taught in that browser, isn't blocked; keys already in stores stay there and
  still work (a block never deletes anything; revoking on a blocked site waits for the block to lift). User recipes for
  a blocked site are blocked too.
- `keystand feed blocklist [--json]` shows the list in force. There is no local command to lift or ignore a block: a
  block is the maintainer's signed statement that running that recipe may harm the user, and a local switch is the first
  thing a prompt-injected agent would flip. A human who disagrees can still add a key by hand (`keystand add`).
- Building it: `release/blocklist.json` and `deno task feed --block site[:reason]` (runbook:
  [release.md](release.md#emergency-block)). The build leaves blocked recipes out and refuses a bundle that would ship a
  recipe its own list blocks.

## Contributions (no backend)

- **Share** (popup) / `keystand recipe submit`: scrubbed JSON (known fields only, masked emails/keys/ids) → user reviews
  → prefilled `recipe-submission.yml` issue (clipboard fallback above ~7 KB).
- **Report broken** (popup after a failed official run) / the link a failed `keystand get` prints: `broken-recipe.yml`
  with site, hash, version, source, step, action, error kind, extension version, ENGINE, Chrome major. Never page URLs,
  buttons, emails or keys.
- **Request a site**: `request-site.yml`. Issues go to `ISSUES_REPO` (`keystandhq/keystand`, in `src/cli/port.ts` and
  `extension/scrub.js`); it must be public for other users. They still go to this repo, not keystand-recipes, although
  the recipes live there: moving them means the issue forms move too and installed extensions keep opening the old URL
  until they update, so it is left as a decision for going public.
- Nightly canary (`tools/canary.sh` -> `tools/canary.ts`, launchd 03:00; `keystand recipe test` through the helper
  on 8798) files/closes `[canary] <site>` issues with `gh` and notifies on needs-login.

## Teaching a new site

Use the Deno build (`keystand`, helper on 8798, extension paired with `keystand pair`). Everything runs in one session
tab: `keystand session start <site>` first, `keystand session end` when done.

**A site Keystand doesn't know yet** (no `sites/registry.json` entry, recipe or brief): name its hostnames when the
session starts, `keystand session start <site> --domains example.ai,console.example.ai` (or
`keystand learn start
<site> --domains …`). No hand-made stub is needed. The list is validated (hostnames only, at most
8; never a mail, banking or password host, a provider sign-in host such as accounts.google.com, a whole platform domain
such as google.com or github.com, a public suffix or an IP) and kept in that session only: nothing is written to the
registry. A known site can't widen its domains this way; when it redirects somewhere new, `open` says so ("the site
redirected to <host>, which isn't in this recipe's domains; add it to the registry/recipe") and the host goes into the
registry entry or the recipe's `domains`.

**The create click is always the mint gate.** A plain `click` (or a `click` while learning) on a control that looks like
it creates a key is refused before anything happens: a create verb with a key word ("Create API Key", "+ New token",
"Generate secret"), or a bare "Create" / "New" / "+" on a keys page or inside a dialog about keys. Some sites mint on
the first click with no dialog in between (Hyperbolic). Use `keystand click <ref> --mint` (then `readkey`) or, while
learning, `keystand learn mint <ref>`; a human approves either. A control that declares it opens a menu or dialog
(`aria-haspopup`, `aria-expanded`) and a real link pass as a plain click. When `learn mint` was used on a button that
only opened the create form, judged by the result (no key read, no key-like text that wasn't on the page before, no new
row, and a new or newly shown dialog or form with a text field, empty or prefilled as on Spider, with no "key created"
wording), it is recorded as a plain click and the session keeps its one mint for the form's own create button. A
recorded mint that made nothing the extension could see (no key read, no key-like text, no new row) can be dropped with
`learn undo`; one that made or showed a key can't. `learn mint` also says whether a revoke could pin the new row
(`revokeRow`: the site's key id, a masked key, the id shown as text, or nothing but a name).

The snapshot shows controls in open shadow roots (refs carry `pierce/` selectors), in same-origin frames (a frame
chain), `<a>` elements with no `href` and other elements a script made clickable (an `onclick` attribute, `tabindex`

> = 0, or where a pointer cursor starts), and an app root left `aria-hidden` when no modal is open. A page with no ref
> yet (an SPA still drawing) is looked at again for a few seconds. Since 2026-12-08 (Jina's /api-dashboard top bar) the
> snapshot first waits until the page stops adding elements (400 ms quiet, and the page at least 2 s old; at most 2.5
> s), so a bar drawn after the main content is in it, and a `visibility: hidden` element hides only its own box and
> text: a child that sets `visibility: visible` again is shown (CSS allows it; a shell kept hidden until the app has
> drawn). Closed shadow roots and frames of another origin stay out of reach. After an approved `click --mint`, a later
> click (an eye or "Show" button) notes the elements showing a masked value; `readkey` takes the key that replaces the
> mask there.

Create buttons shown only on hover (opacity 0 until the row or card is hovered, or fading in) are hovered and focused
first, the transition is waited out, and the page's own `:hover` / `:focus-within` CSS is read; a control a hover
reveals counts as visible, while a decoy hidden with no such rule is still refused.

1. **Find the keys page.** `keystand open <url>`, then `snapshot` (or `look`) to see the page with numbered refs;
   `click <ref>` / `fill <ref> <value>` to move through Settings → API keys. `rows` checks that masked key rows are
   detected and shows which internal IDs exist. `keystand info <site>` shows what the site's brief already knows.
   **Signing in:** when the login page offers provider SSO (Google, GitHub, Microsoft), prefer it over the emailed-code
   route: `keystand signin --route sso`, and the recipe gets `signIn.sso`. Use `--route email` only when no provider is
   offered: codes are slower, may land in Spam, and a site may put a CAPTCHA behind its Send code button (Kimi), which
   stops the run for the human (`captcha`; Keystand won't press send again for that site for 15 minutes).
2. **Start recording.** `keystand learn start <site> [--start-url U]`. Every `click`/`fill` from here is recorded as a
   v2 step from snapshot refs; `learn show` prints what's recorded, `learn undo` drops the last step.
3. **Stop before the final "create" click unless the human has approved creating a key on that account.**
4. **The mint.** With approval: `keystand learn mint <ref> [--prefix P]` clicks create and captures the new key (it
   stays in the extension's memory for the live test; the agent never sees it).
5. **Finish.** `keystand learn finish [--env-var V]` builds the recipe, lints it and saves it to
   `~/.keystand/recipes/<site>.json`. `keysPage` is the brief's, else the page the mint button was on (origin + path, a
   short `#fragment` or one `?tab=word`; nothing per-account-looking). Add `check` and `revoke` by hand where the
   recording can't infer them. Selectors keep the control's accessible name and text first; a positional CSS path
   (`div:nth-of-type(3) > button`) is kept only for a control with neither, and ids a UI library generates (React useId,
   Radix, Headless UI, hashed tails) are never used. Lint warns when a page URL holds one account's own org/project slug
   (`/orgs/acme-x1y2/`, `/jane_workspace/~/`): right for your own copy, an error at `--tier community|verified`.
6. **Verify.** `keystand learn test <site>` replays it up to the mint, checks the test key and revokes its row when the
   recipe can. A test key it can't revoke (no revoke steps, the row can't be pinned, the revoke failed) is never just
   dropped: `readkey` is refused while learning, so `learn test` takes it from the extension and delivers it like any
   key, to the recovery store (Keychain / secret-tool) with a ledger row, so it is tracked and revocable later; the
   human deletes the row and runs `keystand forget <id> --revoked-by-hand` (which wants a proof), or
   `keystand revoke
   <id>` once the recipe has a working revoke. `learn finish --no-test` does the same at once. With
   the Keychain off there is nowhere to track it: the answer says so and the key stays in the extension for 30 minutes.
   Run `learn
   test` within those 30 minutes. Then `keystand get <site> --new` and `keystand revoke <id> --yes`, and
   hit the site's API with the dead key: expect a 401/403.
7. **Publish.** Copy `~/.keystand/recipes/<site>.json` into the fetched `recipes/` (a keystand-recipes clone, on its
   `main` branch: "Where recipes live" above), add `domains`, set `learnedBy: "maintainer"` and `verified.level` to what
   you actually saw (`canary`, `minted`, `key`, `start-to-revoke` or `lifecycle`), remove anything personal, run
   `recipe convert` and `keystand recipe lint`, then commit and push in `recipes/` and run `deno task recipes update`
   here. The signed feed is built from keystand-recipes (once the signing secrets exist).

A broken step on an existing recipe: `keystand heal <site>` replays up to the failing step (never past a mint) and
`heal apply <ref>` fixes it. A heal never points a plain step before the mint at a create-key control (canary and heal
replays click every such step, so that would make a key): it is refused, and the site is learned again.

`keystand rowclick <siteKeyId> "<text>" --confirm NONE` probes a revoke flow inside a session (declining any native
confirm unless its text matches).

## Cookie banners

- `doStep` declines consent banners ("Reject all", "Decline", "Only necessary"…, plus OneTrust/Cookiebot/CookieYes IDs)
  or closes them with their own close control, and never accepts. Consent dialogs are excluded from the "click inside
  the open dialog first" rule.
- On sign-in and sign-up pages (`keystand signin`, and a get job's sign-in), banners are handled before each step by
  `declineConsent`, in every frame and in open shadow roots: each decline control is pressed in turn, then each close
  control, until the banner goes away; never one that accepts, agrees, allows or saves. A banner whose buttons do
  nothing (Novita's "Reject optional", 2026-12-07) is hidden from view, which consents to nothing.
- Promo/onboarding modals (no form fields, an explicit close control, promo wording, not holding the step's exact
  target) are closed with that control before acting; nothing else inside them is ever clicked.
- Next: embed DuckDuckGo `@duckduckgo/autoconsent` (MPL-2.0, maintained, `autoAction: 'optOut'`) for wide coverage; keep
  the text fallback.
