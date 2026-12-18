# Keystand v2: the Deno/TypeScript port, recipe format v2, learning by recording, MCP, trust pipeline, distribution

> Historical record. Written while Keystand also had a Python build (`keystand-py`, `kgstores/`, helper on 8799), which
> was removed on 2026-12-08. Python file and command names below refer to that build; the Deno build in `src/` is the
> only one now.

Written 2026-12-05. The decisions (A–J) were made by the user; this file turns them into phases with exit criteria.
Paths are relative to the repo root. Where this plan and the code disagree after a phase lands, the code and CLAUDE.md
win and this file gets a dated note.

**Ground rules for every phase**

- The Python `keystand-py` (+ `kgstores/`) stays the working product until the Deno build reaches parity (Phase 4 exit).
  No phase changes its behaviour. Its test suites run unchanged in every phase.
- The Deno build ships as `keystand` until the switch, so both can be installed side by side.
- Zero third-party dependencies: no npm, no jsr (not even `@std`; we write the ~200 lines we'd use). `deno.json` has no
  `imports`; `deno.lock` stays empty; CI fails if either changes (Phase 1 adds the check).
- Tests never touch `~/.keystand` (temp `HOME`), never mint/revoke real keys, never sign in anywhere.

---

## 0. Why Deno, and what "narrow permissions" can and can't mean

Decision A: TypeScript on Deno 2.9, shipped as `deno compile` binaries with permissions baked in. Reason: npm worms
(s1ngularity, Shai-Hulud, 2025) stole API keys from developer machines; a key getter must not pull a dependency tree.
Deno gives us a typed language, WebCrypto (Ed25519), `fetch`, subprocesses and a test runner with nothing installed, and
a permission sandbox the binary can't escape.

**Measured constraint (Phase 1, Deno 2.9.8):** baked permission paths are not expanded at runtime: `~` and `$HOME` stay
literal, and relative paths resolve against the process's **start directory**. A binary built on one machine therefore
cannot name "the user's `~/.keystand`". The design uses this instead of fighting it:

| process                                             | started where                                                    | fs permissions (relative, resolved at start)                                                                                                                                                                            |
| --------------------------------------------------- | ---------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `keystand-helper` (the long-running `serve`)        | launchd `WorkingDirectory=$HOME` / systemd `WorkingDirectory=%h` | read+write `.keystand`, `.keyrack`, `.keygal` (= `~/.keystand`, `~/.keyrack`, `~/.keygal`); read-only the fixed scan places of `where` (`.zsh_history`, `.bash_history`, `.config`, `.zshrc`, `.bashrc`, `.profile`, …) |
| `keystand` (CLI, run by agents/humans in a project) | the project folder                                               | read+write `.` (the project: `.env*`, `.keystand.json`, `.gitignore`); nothing in `$HOME`                                                                                                                               |

- The CLI reaches `~/.keystand` **only through the helper** (`/ledger`, `/recipes`, `/config`): one writer, no lock
  races. When the helper is down, CLI commands that need it say `keystand service start` (and `keystand setup` installs
  it as a service, so that is rare).
- `.env` delivery moves from the helper into the CLI process (the helper has no project access): the helper returns the
  minted key to the CLI over the localhost socket **only when `env` is a target**, the CLI writes it (0600, gitignored
  check) and zeroes its copy. The key is never printed. This is a small change in the threat model (the key transits the
  CLI process, which is ours); recorded in §11 Risks.
- The CLI must run from the project root for `.env` writes (Python uses the git toplevel). If
  `git rev-parse
  --show-toplevel` differs from the cwd, the CLI says `cd <root>` instead of reaching upwards.
- `where.paths` from the global config (arbitrary absolute paths) can't be granted; `where` scans only the fixed places,
  and the doc says so. Custom Vault/OpenBao/Infisical/Render hosts (user config) are the other unbakeable thing: see
  `--allow-net` below.

**Phase 1 exception, documented:** `keystand` in Phase 1 is a single CLI with no helper, so it needs unscoped
`--allow-read` to read `~/.keystand` (ledger, user recipes). Every file read goes through `src/core/fs.ts`, which
refuses paths outside `~/.keystand`, `~/.keyrack`, `~/.keygal`, the cwd, the dev recipe folder and files named on the
command line; a test fails if any other module calls `Deno.read*`/`Deno.open*`/`Deno.write*`. Writes are baked to `.`
(cwd) only.

### 0.1 The exact permission set (final, Phase 4)

Generated from one source, `src/permissions.ts`, by `deno task compile`; `keystand permissions` prints it.

`keystand-helper`:

```
--allow-read=.keystand,.keyrack,.keygal,.zsh_history,.bash_history,.history,.config,.zshrc,.bashrc,.bash_profile,.profile,.zprofile
--allow-write=.keystand,.keyrack,.keygal
--allow-net=127.0.0.1:8799,indraneelk.github.io,<check hosts>,<api-mint hosts>,<store REST hosts>
--allow-run=security,secret-tool,op,bw,pass,gh,vercel,fly,flyctl,wrangler,doppler,infisical,vault,bao,aws,gcloud,az,supabase,firebase,railway,netlify,node,git
--allow-env=HOME,USER,LOGNAME,LANG,LC_ALL,TMPDIR,PATH,KEYSTAND_*,KEYGAL_*,<every store's auth_env>
--allow-sys=hostname,osRelease
--no-prompt
```

(`.netrc` and every `scan.DENY` place are deliberately not listed.)

`keystand` (CLI):

```
--allow-read=.            --allow-write=.
--allow-net=127.0.0.1:8799
--allow-run=git           (gitignore checks; stores run in the helper)
--allow-env=HOME,USER,LANG,LC_ALL,TMPDIR,PATH,KEYSTAND_*,KEYGAL_*,<forward_env names>
--no-prompt
```

- **check hosts** = the host of every first-party recipe's `check.url` at build time (21 today: `api.openai.com`,
  `api.anthropic.com`, `openrouter.ai`, `api.z.ai`, …). A user recipe whose `check.url` host isn't baked runs its check
  **in the extension** (it already has host access to the recipe's own domains): the helper sends a `check` job. No key
  leaves for a host outside `domains` either way.
- **api-mint hosts** = `api.cloudflare.com` today; Phase 5 adds `api.openai.com`, `api.anthropic.com`,
  `api.supabase.com`, `api.vercel.com`, `api.github.com`.
- **store REST hosts** = `app.infisical.com`, `eu.infisical.com`, `api.render.com`, `api.netlify.com`, `127.0.0.1:8200`
  (dev Vault). Self-hosted Vault/Infisical addresses from the config can't be baked: `keystand setup` detects them and
  prints the one-line build command for a local binary with that host added (`deno task compile --extra-net host`), or
  the user keeps the Python helper for that store. Listed as a risk.
- `--allow-run` names are resolved on `PATH` at start; `stores.<name>.bin` absolute pins from the config must match the
  resolved path or the store is refused.

---

## 1. Module map (Python → TypeScript)

```
src/
  core/                      shared, pure where possible; also bundled into the extension where marked [ext]
    patterns.ts              KEY_RE, EMAIL_RE, UUID_RE, …, pyFull()/pyMatch() (Python `re.match` + `$` semantics)   [ext]
    canonical.ts             canonical JSON (= json.dumps sort_keys, (",",":"), ensure_ascii=False), sha256, recipe_hash
    fs.ts                    the only file I/O; root allowlist; atomic 0600 writes; file lock
    compat.ts                env() KEYSTAND_ then KEYRACK_ then KEYGAL_, home resolution (~/.keystand, else the old ~/.keyrack / ~/.keygal; since 2026-12-06 it renames the old dir once), schema_is
    perms.ts                 ← src/core/perms.ts (check/parse/matches/describe/encode/decode)
    labels.ts                ← src/core/labels.ts (check, glob (fnmatchcase), site_label, candidates)
    idents.ts                ← src/helper/stores/base.ts _RULES/validate
    ledger.ts                ← src/core/ledger.ts + keystand-py list/expiry_note/perms_fields
    config.ts                ← src/core/config.ts (normalize sinks→stores, check, plan, parse_to, project)
    stores_table.json        exported from src/helper/stores/registry.ts (caps, options, auth_env); drift test
    siteprofiles.ts          ← src/core/siteprofiles.ts (normalize, record, route)
    scrub.ts                 ← keystand scrub_recipe + extension/scrub.js                                           [ext]
    feed.ts                  ← verify_bundle/version_ok/recipe_min_engine (WebCrypto Ed25519)                        [ext]
    resolve.ts               ← recipe_candidates/resolve_recipe/list_recipes
    registry.ts              sites/registry.json load + domain checks
    recipe/
      types.ts               v1 + v2 types                                                                          [ext]
      lint_v1.ts             ← lint_recipe/lint_files, byte-for-byte same messages                                  [ext]
      lint_v2.ts             v2 lint = shared meta rules + v2 step rules + registry + risky pages                    [ext]
      convert.ts             v1 → v2, v2 → v1 (when representable), round-trip normaliser                           [ext]
      chrome.ts              Chrome DevTools Recorder JSON import                                                    [ext]
      selectors.ts           parse/format selector alternatives (aria/, text/, xpath/, pierce/, css)                [ext]
  extension/
    snapshot.ts              DOM → Playwright-style ref tree, masked; self-contained in-page function              [ext]
    webmcp.ts                WebMCP detection (navigator.modelContext, declarative form tools); flagged            [ext, Phase 3]
  helper/                    Phase 2–4: HTTP server (JobBox, /next /ack /result /request …), feed pull, flow
    server.ts jobs.ts flow.ts check.ts rotate.ts where.ts scan.ts fingerprint.ts
    stores/<one per store>.ts runner.ts                                      ← kgstores/*.py
  mcp/                       Phase 3: stdio JSON-RPC server
    server.ts tools.ts
  learn/                     Phase 3: learn sessions, step recording, heal
  cli/
    main.ts                  argv parsing (hand-written), command table
    commands/*.ts
  generated/                 build_info.ts (version, baked permissions), notices.ts (THIRD_PARTY_NOTICES)
tools/build_extension.ts     src/core|extension → extension/*.js (deno bundle, iife, no deps)
tools/compile.ts             deno compile with flags from src/permissions.ts
tests/deno/                  deno tests; tests/fixtures/deno/ fixtures; py_oracle.py (differential harness)
```

Python → TS map for everything else (Phase 2–4): `keystand` Handler → `helper/server.ts`; `src/helper/flow.ts` →
`helper/flow.ts`; `runner.py` → `helper/stores/runner.ts` (`Deno.Command`, `clearEnv: true`, env built from the
allowlist, stdin piped, process group kill on timeout, output redaction); each store module → one TS file with the same
`caps/options/detect_rules/list_by`; `project.py` → `cli/init.ts`; `where.py`, `scan.py`, `fingerprint.py` (HMAC via
WebCrypto), `rotate.py` → `helper/*.ts`; `cloudflare.py` → `helper/apimint/cloudflare.ts`.

---

## 2. Recipe format v2

Schema: `schema/recipe.v2.schema.json` (reference; `lint_v2` is authoritative, as with v1).

- **Outer metadata is v1's, unchanged**:
  `site, domains, envVar, envAliases, perms, apiMint, startUrl, keysPage,
  loginPatterns, loginCookie, reauthPatterns, expiry, check, revoke, account, learnedBy, learnedAt, verified,
  docs, note`.
  New: `"format": "keystand.recipe/2"` (required; how v1 and v2 are told apart) and optional `"title"` (Chrome
  Recorder's title; informational).
- **Steps are Chrome DevTools Recorder / `@puppeteer/replay` steps.** Each targeting step has `selectors`: a list of
  alternatives, each alternative a list of strings (more than one string = shadow DOM / frame chain, as in Recorder
  exports). Preference order, enforced by lint:
  1. `aria/<accessible name>` or `aria/<name>[role="<role>"]`
  2. `text/<visible text>`
  3. CSS (no prefix), `xpath/…`, `pierce/…`
- Standard step types accepted: `navigate {url}`, `click`, `doubleClick`, `hover`, `change {value}`,
  `keyDown/keyUp {key}`, `scroll`, `waitForElement`, `setViewport` (ignored), `close` (refused). Standard steps may
  carry `offsetX/offsetY`, `target`, `frame`, `timeout`, `assertedEvents` (accepted, mostly ignored), and Keystand's
  optional extras object `"keystand": {note?, pick?, textRe?, expect?}`.
- **Keystand custom steps** (`{"type": "customStep", "name": …, "parameters": {…}}`):
  - `keystand.mint` `{selectors, textRe?, pick?, expect?, note?}`: the one click that creates the key.
  - `keystand.readKey` `{prefix?, selectors?, from?: "dom"|"response", urlPrefix?, note?}`.
  - `keystand.fill` `{selectors, value}`: a templated fill (`{label}`, `{date}`, `{date+N}`). A literal fill is a plain
    `change`.
  - `keystand.select` `{selectors, option?, pick?, note?}`: v1 `select`.
- **v1 stays readable forever.** A file without `format` is v1. **ENGINE 6 replays v2 natively** (Phase 2; this replaces
  the earlier "engine 7" wording): a v2 recipe that `v2ToV1` can express is served as v1 to an older engine; one it
  can't (`null`) needs engine 6. The Python helper never sends v2 (it refuses v2 user recipes, DIFFERENCES.md D7), so an
  ENGINE 6 extension serves it exactly as before.

**v1 → v2 conversion** (`keystand-py recipe convert`), one v2 step per v1 step (so step indexes and lint paths stay the
same):

| v1                                | v2                                                 |
| --------------------------------- | -------------------------------------------------- |
| `click {text, selector}`          | `click {selectors: [aria/t…] + [text/t…] + [css]}` |
| `click … textRe/pick/expect/note` | same, extras in `keystand: {…}`                    |
| `click {mints: true}`             | `customStep keystand.mint`                         |
| `fill {selector, value with {…}}` | `customStep keystand.fill`                         |
| `fill {selector, literal}`        | `change {selectors: [[css]], value}`               |
| `select`                          | `customStep keystand.select`                       |
| `goto {url}`                      | `navigate {url}`                                   |
| `readKey`                         | `customStep keystand.readKey`                      |

`v2ToV1(v1ToV2(r))` equals `normalizeV1(r)` for all 21 recipes (tested); `normalizeV1` only drops `selector: null` and
orders keys (both are no-ops for the engine).

**Chrome Recorder import** (`keystand-py recipe import <recording.json> --site s --mint N [--read-prefix p]`): first
`navigate` → `startUrl`, `setViewport` dropped, step N becomes `keystand.mint`, a `keystand.readKey` is appended after
it, the domains come from the registry (else from `startUrl`, as a local-tier draft), literal `change` values that look
personal are replaced by `{label}` (scrubber rules), then lint v2 runs.

---

## 3. Lint v2 and the domain registry (Decision H, rules)

`lint_v1` is a byte-for-byte port of Python `lint_recipe` (differential test). `lint_v2` = the same meta rules (shared
code) + v2 step rules + these new rules (also available for v1 files with `--strict`):

- **Selectors**: 1–8 alternatives, each 1–4 strings of ≤ 200 chars; aria/text first when the step has any; CSS/xpath
  alternatives may not contain emails, keys, UUIDs, 8+ digit runs or long attribute values (per-account ids). Every
  alternative's text is checked for destructive wording and no-expiry wording, as v1 checks `text`.
- **Domain registry** (`sites/registry.json`): `{format: 1, sites: {site: {domains, reviewed, evidence[]}}}`. Seeded in
  Phase 1 from the 21 recipes. A recipe for a registered site may only use registered domains (or subdomains). An
  unregistered site: warning for local recipes, **error** for `--tier community|verified`. Registry changes need
  maintainer review plus evidence (a docs URL on the domain, or the site's `/.well-known/` / DNS proof); CI marks any PR
  touching it `registry-change`. Runtime: the helper refuses a community/verified recipe whose domains disagree with the
  registry, and the extension's domain guard uses the intersection.
- **Risky pages**: outside `revoke`, no URL (`startUrl`, `keysPage`, `navigate`, `goto`, `account.page`) and no click
  text may point at members/team invites, billing/payment/invoices/subscription/upgrade, webhooks, ownership/transfer,
  SSO, audit logs, "danger zone". Error.
- **Key risk warnings**: no `expiry` and no `{date+N}` fill → "keys never expire"; `perms` with `admin`/`*`, or click
  text like "admin", "full access", "all permissions", "owner" → "admin-level key; prefer the least privilege the site
  offers".

---

## 4. Agent page view, learning, self-healing, WebMCP (Decisions C, D, E, F)

### Snapshot (Phase 1 core, Phase 2 wiring)

`snapshotTree(root)` (pure; `src/extension/snapshot.ts`, bundled as `extension/snapshot.js`) returns

```
- heading "API keys" [level=1]
- button "Create new secret key" [ref=e3]
- textbox "Name" [ref=e4]
- table:
  - row "ci-runner sk-…[KEY-LIKE 51 chars] Created Dec 4" [ref=e9]:
    - button "Row actions" [ref=e10]
- dialog "Save your key" [ref=e12]:
  - text: "[KEY-LIKE sk-proj-… 164 chars]"
```

plus `refs: {eN: {role, name, selectors: [[aria…], [text…], [css]]}}`. Roles: explicit `role`, else the HTML-AAM
implicit role; names: `aria-label` > `aria-labelledby` > `<label>` > text content > `title`/`placeholder`/`alt`. Hidden
subtrees (`hidden`, `aria-hidden=true`, `display:none`, `inert`) are skipped; generic `div/span` are flattened. Every
name/text goes through the key mask (same KEY_RE and `[KEY-LIKE …]` text as `describePage`); input values are omitted
(`[hidden]`) unless they are values Keystand typed from a template in this session (`showValues`); `password` inputs
never show a value. The in-page wrapper stores the element map under a per-document random epoch; a ref from another
epoch (after navigation) is answered `stale-ref` and the agent must snapshot again. Extension: new job type `snapshot`
(no ENGINE bump: an older extension answers "Unknown command", which the helper maps to "update the extension").

### Learning by recording (Phase 3)

```
keystand learn start <site>           -> session (~/.keystand/learn/<site>.json), bound to the registry domains; opens the
                                         brief's keys page (§7.1) and loads its key prefix + check endpoint as priors
keystand snapshot | click <ref> | fill <ref> <value> | select <ref> <option> | goto <url>
                                      -> each SUCCESSFUL action records a v2 step with the ref's selector list
keystand learn mint <ref>              -> the mint click (human approval required, as today); then readKey
keystand learn finish                  -> builds the recipe (agent never hand-writes it), tidy, lint v2, save to
                                         ~/.keystand/recipes/<site>.json, live test create→check→revoke (with approval),
                                         then offers `keystand-py recipe share`
```

Fill values are recorded as `{label}`/`{date+N}` when they equal the run's label/date, else checked by `safe_literal`
and refused if personal.

### Self-healing (Phase 3; Stagehand pattern)

Replay is deterministic. When every selector of a step fails, the run stops **before** that step and returns
`{status: "heal", step, action, want: {role, name, text}, snapshot}`. The agent answers with a ref
(`keystand heal <ref>` / MCP `keystand_click` with `heal: true`); the run continues and the step is rewritten in the
user's local copy (new selector list first, old alternatives kept after it, `learnedBy: agent`, `verified.level` drops
to `canary` until a full run). A heal at or after the mint step never re-clicks (`clickUntil` rules stay). Healed shared
recipes go through the same share/review path as new ones.

### WebMCP (Phase 3, behind `KEYSTAND_WEBMCP=1`)

Detection in the extension: `navigator.modelContext` present (imperative tools registered by the page) or
`form[toolname]` (declarative tools with `tooldescription`). (Attribute and method names follow the WebMCP explainer;
re-check them against developer.chrome.com/docs/ai/webmcp when the Chrome 149 origin trial starts.) A tool whose name or
description matches `/(create|new|generate).*(api[ _-]?key|token|secret)/i` is preferred over the recipe steps: the
extension calls it with `{name: label}` and reads the key from the tool result (masked from the agent; same
`validateKey`). The ledger records `via: "webmcp"`. Revoke still uses recipe rows unless a matching revoke tool exists.
Off by default until a real site ships one.

---

## 5. MCP server (Decision G)

`keystand mcp`: stdio, newline-delimited JSON-RPC 2.0, hand-written, MCP spec revision 2025-11-25 (`initialize` →
`protocolVersion`, `capabilities: {tools: {listChanged: false}}`, `serverInfo`; `notifications/initialized`;
`tools/list`; `tools/call` → `{content: [{type: "text"}], structuredContent,
isError}`; `ping`). Unknown methods →
`-32601`. Stdout carries only protocol messages; logs go to stderr. Results never contain a key (same rules as the CLI).
Tool annotations: `readOnlyHint` for snapshot/get-less reads, `destructiveHint` for revoke/rotate.

| tool                         | input schema (JSON Schema, all `additionalProperties: false`)                                                                      |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `keystand_snapshot`          | `{profile?: string}`                                                                                                               |
| `keystand_click`             | `{ref: string (^e\d+$), epoch?: string, heal?: boolean}`                                                                           |
| `keystand_fill`              | `{ref, value: string (≤ 200), epoch?}`                                                                                             |
| `keystand_learn_start`       | `{site: ^[a-z0-9][a-z0-9_-]{0,63}$, startUrl?: https url}`                                                                         |
| `keystand_learn_mint`        | `{ref, prefix?: string}`                                                                                                           |
| `keystand_learn_finish`      | `{envVar?: string, test?: boolean (default true)}`                                                                                 |
| `keystand_get`               | `{site, label?, id?, new?: boolean, to?: string, var?: string, perm?: string[], scope?: object}`                                   |
| `keystand_where`             | `{key: string (id or label), repo?: boolean}`                                                                                      |
| `keystand_rotate`            | `{key, dryRun?: boolean, grace?: string (^\d+[dh]$)}`                                                                              |
| `keystand_list`              | `{site?, label?: glob, perm?: string[]}`                                                                                           |
| `keystand_check`             | `{key?: string}`                                                                                                                   |
| `keystand_revoke`            | `{key: string, confirm: const "revoke <key>"}`: anything else → `isError`, nothing done                                            |
| `keystand_link` (Phase 4)    | `{key: string, from: string (path:VAR or store:name)}`: links a tracked key to its row; refuses below STRONG or owner ≠ yours/team |
| `keystand_replace` (Phase 4) | `{key: string, from: string}`: writes an owner-supplied new value to every confirmed place of the old one                          |

`keystand_get` with `env` delivery runs in the agent's project dir (the MCP server is started there).

---

## 6. Trust pipeline (Decision H)

- **Tiers**: `local` (yours: `~/.keystand/recipes`), `community` (merged from a PR, unsigned-by-lab), `verified`
  (maintainer/lab replay or 3 independent reports). Feed v2 entries carry `tier`; the extension shows it.
- **Share**: `keystand-py recipe share <site>`: scrub (v2-aware scrubber: selectors go through the same masks) → preview
  → `gh pr create` into `recipes/community/<site>.json` when `gh` is authenticated and the user agrees; else the
  prefilled issue URL (today's path).
- **CI bot on recipe PRs** (`.github/workflows/recipe-review.yml`): strict lint (`--tier community`), risk diff vs the
  current version (new domains, changed `check.url`, new fill literals, risky words, new selectors that aren't
  aria/text), registry check, and an optional LLM review step (runs only if `ANTHROPIC_API_KEY` secret exists; prompt =
  the diff + rules; posts a comment; never approves). Labels: `risk:low|medium|high`.
- **Runtime**: community recipes run with a confirm-before-mint prompt (popup/CLI shows site, domains, mint button text,
  check host). Verified run as today.
- **Promotion to verified**: a lab replay (our own accounts) **or** 3 independent opt-in success reports. Report format
  (`keystand.report/1`, sent only with `keystand config set reports on`):
  ```json
  {
    "schema": "keystand.report/1",
    "site": "groq",
    "recipeHash": "sha256:…",
    "stepReached": 4,
    "ok": true,
    "engine": 7,
    "client": "keystand 2.0.0",
    "day": "2026-12-05",
    "nonce": "<random per report>"
  }
  ```
  Nothing personal: no account, profile, URL, label or key hint, and the collector (the reports Worker, §8.1) stores no
  IP. "Independent" = 3 distinct installs (a random install id hashed with the site, rotated yearly) on ≥ 2 different
  days.

---

## 7. Scaling (Decision I)

### 7.1 Site briefs (proto-recipes)

Decision I's "docs-to-draft" becomes **site briefs**: one structured, sourced knowledge file per site,
`briefs/<site>.json`, made by an agent crawling the provider's official docs (and its `llms.txt` where one exists)
before anyone has a working recipe. A brief holds **facts, not steps**: it has no steps, selectors or fill values, so it
can never drive the browser. Schema: `schema/brief.v1.schema.json` (Phase 2).

Every fact is an object `{value, source, fetchedAt, confidence}`: `source` is an official URL, `confidence` is `docs`
(read in docs), `observed` (seen live by Keystand in a learn/replay run) or `verified` (seen live by the
maintainer/lab). Fields:

| field                  | what                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------- |
| `dashboard`            | keys page URL, login URL                                                                |
| `keyTypes`             | user / project / service-account / admin, and `preferForAgents`                         |
| `keyFormat`            | prefix, regex, length (feeds `readKey.prefix`, `validateKey`)                           |
| `shownOnce`            | whether the full key is shown only at creation                                          |
| `perms`                | the site's permission/scope vocabulary and its mapping to Keystand `--perm` / `--scope` |
| `expiry`, `spendLimit` | the options the dashboard offers (feeds the no-expiry/admin lint warnings)              |
| `envVars`              | official SDK env var names (feeds `envVar` / `envAliases`)                              |
| `check`                | a free validity endpoint, method/header, expected codes for valid / invalid keys        |
| `revoke`               | where keys are revoked                                                                  |
| `managementApi`        | whether a key-management API exists (an `apiMint` candidate)                            |
| `checkCost`            | rate limits / cost of calling the check endpoint                                        |
| `tos`                  | ToS notes on automation                                                                 |
| `domains`              | official domains with evidence (feeds `sites/registry.json` review)                     |

Uses:

- **Priors during `keystand learn`**: the agent opens the keys page directly, knows the key prefix for
  `keystand.readKey` and the check endpoint for the live test.
- **Observed beats docs**: facts seen live override the brief, and every disagreement is recorded in the brief
  (`disagreements: [{field, docs, observed, at}]`). Real case (2026-12-05): Luma's docs point at the old
  `api.lumalabs.ai/dream-machine` API, but live keys only work on `agents.lumalabs.ai/v1` (found in the official
  `luma-agents` SDK); the brief records both, with the observed one winning.
- **Evidence** for registry changes and recipe review (the CI bot links the brief).
- **`keystand-py info <site>`** shows what a key will be able to do (type, perms, expiry, spend limit, shown once)
  before anything is minted.
- **A funnel at scale**: briefs are cheap (thousands, generated from docs) → draft recipe (from `learn`, with the brief
  as priors) → community → verified.

Brief lint (`keystand brief lint`, shared code with recipe lint): no `steps`, selectors or fill values anywhere; no
emails, keys, UUIDs or long digit runs (same PII walk); every URL `https` on the brief's official `domains` or on a docs
host listed for the site in the registry; each fact has `source`, `fetchedAt` and a valid `confidence`;
`observed`/`verified` facts must name the run (`recipeHash` or date), never an account.

**Phasing:** the schema, `brief lint` and five seed briefs (lumalabs, cloudflare, openrouter, zai, openai) land in
**Phase 2**, so `learn` (Phase 3) uses them from the start. The generator
(`keystand brief draft <site>
--from-docs URL`, an agent workflow `skills/keystand/BRIEF.md`, batch runs over a site
list) is **Phase 5**.

### 7.2 Drafts, API mints, sign-in sprints

- `keystand-py recipe draft <site>` (Phase 5) starts from the site's brief: a `docs-only` v2 draft with only a
  `navigate` to the brief's keys page, `envVar`, `check` and `readKey.prefix` filled in from the brief; the agent then
  runs `learn start` to add the steps.
- More API mints (`apiMint`): OpenAI admin API (project API keys), Anthropic Admin API (workspace keys), Supabase
  Management API, Vercel tokens, GitHub fine-grained tokens (where an API exists; else recipes).
- **Sign-in sprint**: `keystand lab signin <site…>` opens N signup/login pages in a dedicated Chrome lab profile
  (`--user-data-dir ~/.keystand/lab-profile`), a checklist in the popup; the human does only the Google account click /
  CAPTCHA / codes. Keystand never types a password, solves a CAPTCHA or reads a code.

---

## 8. Install and distribution (Decision J; built and tested locally, nothing published)

- `keystand setup [--json]`: config (salt), service install, store detection, skill install, extension check;
  `next: [{who: "human"|"agent", do, why}]`.
- `keystand service install|uninstall|status` (launchd plist / systemd user unit, `WorkingDirectory` = home, see §0),
  `keystand-py doctor --wait` (polls until helper + extension connected, 120 s).
- `keystand skill install [--claude|--cursor|--codex]`, `keystand extension` (prints/open the unpacked path or the store
  link), `keystand update` (download, checksum + signature, swap), `keystand uninstall [--purge]`.
- **Pairing**: on first connect the extension shows a 6-digit code; `keystand pair <code>` (or the setup flow) confirms;
  the helper then requires the per-extension token on `/next` (replaces "any chrome-extension origin").
- `install.sh`: detect OS/arch, download the release binary + `SHA256SUMS` + `SHA256SUMS.sig` (Ed25519, key pinned in
  the script), verify both, install to `~/.local/bin`, run `keystand setup`.
- Homebrew tap formula (`Formula/keystand.rb`, binary download + sha256), npm package `keystand` that only downloads and
  verifies the binary in a `bin` shim at first run (**no install scripts**).
- `agents.md` + `llms.txt` for keystand.dev; `THIRD_PARTY_NOTICES` (Deno MIT, V8 BSD-3, Rust crates) and
  `keystand licenses`.
- `.github/workflows/release.yml` (`workflow_dispatch` only, not triggered): compile for darwin-arm64/x64,
  linux-arm64/x64; checksums; sign; draft release.

### 8.1 Infrastructure (no server you operate)

Everything runs in users' browsers, GitHub, and one small optional Cloudflare Worker. There is no Keystand server,
database or server-side browser.

1. **Briefs** (§7.1) are refreshed by a scheduled GitHub Actions workflow in the public recipes repo
   (`.github/workflows/briefs.yml`, weekly + `workflow_dispatch`). With an LLM API key secret it refreshes the top-N
   provider briefs from official docs and `llms.txt`, diffs them against the committed ones, and opens a PR (brief lint
   must pass; the PR shows only changed facts). Without the secret it logs "skipped" and exits 0. On demand: when no
   brief exists, the user's own agent writes a local one (`~/.keystand/briefs/<site>.json`) during `learn`, and
   `keystand brief share <site>` sends it through the same scrub → preview → PR flow as recipes.
2. **Recipes** are made only in users' signed-in browsers and in the maintainer's lab profile. No server-side browser,
   no shared accounts, no credentials anywhere but the user's own Chrome.
3. **The feed is static**: GitHub Pages today (`indraneelk.github.io/keystand-recipes`), `keystand.dev` later; the same
   signed bundle (Ed25519, pinned keys, anti-rollback) either way, so moving hosts changes a URL, not the trust model.
4. **Submissions and review** are GitHub PRs and Actions (§6): strict lint, risk diff, registry check, the optional LLM
   review step, maintainer approval.
5. **The only backend piece**: `workers/reports/`, a Cloudflare Worker (TypeScript, no dependencies, D1 for rows, KV for
   rate-limit counters) that receives anonymous `keystand.report/1` success reports (site, recipe hash, step reached,
   ok, engine version, coarse day, per-site install hash). It stores **no IP** (it reads `CF-Connecting-IP` only to key
   a short-lived rate-limit counter, hashed with a daily rotating salt, never written to D1), accepts only the exact
   schema (≤ 1 KB, fixed fields), rate-limits per install hash and per IP bucket, and exposes one read endpoint:
   `GET /v1/promotions` (recipe hashes with ≥ 3 independent reports on ≥ 2 days) that the promotion workflow reads. It
   is needed only for the "3 independent reports" path in Phase 5; it is written and tested there (Miniflare-free: plain
   `fetch` handler tests with an in-memory D1/KV fake) and deployed later by the maintainer with `wrangler deploy`.
   **Not deployed in any phase of this plan.**
6. **Costs and limits**: GitHub Pages and Actions are free for a public repo (Actions minutes are free on public repos;
   the weekly brief job costs only LLM tokens, roughly a few dollars per 100 briefs at current prices, capped by N).
   Cloudflare Workers free tier: 100k requests/day; D1 free tier: 5 GB, 5M reads/day, 100k writes/day; reports are one
   write each, so ~100k successful runs/day before paying (then ~$5/month for Workers Paid). A real server becomes
   necessary only for: full-text **search** across thousands of briefs/recipes beyond what a static JSON index can do
   (~10k entries / a few MB per index), a **dashboard** with per-user state (accounts, private recipes synced across
   machines), or report **volume** beyond the free tiers (millions/day) or needing real analytics. None of these are in
   this plan.

### 8.2 Storage (decision 2026-12-05)

Two kinds of data, stored differently:

- **What Keystand ships** (key patterns, site briefs, recipes): authored **one file per provider in git**
  (`recipes/<site>.json`, `briefs/<site>.json`, the pattern catalog's per-provider files), reviewed as PRs, and
  **compiled by CI into one signed bundle** (Ed25519, pinned keys, anti-rollback, as the recipe feed today). At runtime
  the helper and the extension load the verified bundle into an **in-memory prefix index**: an Aho-Corasick / trie
  prefilter over the literal prefixes and fixed substrings, then the full regex only for the candidates it yields.
  Thousands of patterns stay a few MB and match in one pass over a file; nothing is queried over the network.
- **What Keystand observes on the user's machine** (the ledger, discovered rows, match records, scan history): moves
  from JSON files to a **local SQLite database** (`~/.keystand/keystand.db`, 0600) in **Phase 4**, through Deno's
  built-in `node:sqlite` (no dependency; the zero-deps rule holds). The same rules as the JSON ledger: **no secrets and
  no file paths** in any table (values never stored; pointers by project id / store name; `Ledger.save`'s path and perms
  checks become table constraints plus the same validation before every write). Migration: on first use the JSON ledger
  is imported (and kept, as `ledger.json` plus a `.v2.bak`); during the transition the TS build also writes
  `ledger.json` after every change, so the **Python `keystand-py` keeps reading the JSON** until it is retired (Phase 4
  exit). One writer: the helper.
- **As built (Phase 4, 2026-12-05): the coexistence rules, exactly** (`src/core/db.ts`):
  1. `keystand` keeps the ledger in `~/.keystand/keystand.db` (node:sqlite, 0600, journal mode DELETE: no -wal/-shm
     files) and **mirrors it to `~/.keystand/ledger.json` after every write**, byte-identical to what the Python
     `Ledger.save` writes for that list. Every load and edit takes the same `ledger.json.lock` flock the Python build
     takes, so the two never write at once.
  2. Before every load/edit, if `ledger.json`'s sha256 differs from the last one keystand imported or exported (i.e. the
     Python build wrote it), the JSON is imported again: **the JSON wins** for every entry it holds.
  3. Entries the Python build doesn't need (discovered rows Keystand never held a value for: `origin`
     `discovered`/`found` with `valueKnown: false`, and tracked entries with no pointers) live only in SQLite and
     survive a re-import; everything else is exported. Match records, scan history and discover runs are SQLite-only.
  4. First use: `ledger.json` is imported, kept in place, and copied once to `ledger.json.v2.bak` (0600).
  5. Entries keystand creates carry extra fields (`origin`, `owner`, `ownerEvidence`, `management`, `valueKnown`,
     `row`); the Python build ignores unknown fields and keeps them through its own edits (it edits dicts in place).
  6. No secrets and no paths: every entry is validated as `serialize()` does (path check over the whole entry, perms)
     and the table has CHECK constraints mirroring `PATHLIKE`. `KEYSTAND_LEDGER=json` makes keystand use the JSON file
     only (no database). `keystand ledger status|export|import` shows and forces the sync.
  7. Retiring the Python build (switch-over): stop running `keystand`; keep the mirror for one release, then drop step
     1's JSON write (`ledgerFor()` is the only switch).
- **The only server-side database is the reports Worker's D1** (§8.1 item 5): anonymous success reports, no IP, not
  deployed in this plan. There is no Keystand server holding user data.

---

## 9. Phases and exit criteria

### Phase 1: foundation (done 2026-12-05)

Deliver: `deno.json` + tasks (`test`, `build`, `compile`, `lint`, `fmt`, `check`), the `src/` layout; shared core
(types, v1→v2 converter + all 21 converted into `recipes/v2/` with round-trip, lint v1 (exact port) + v2 (new rules),
scrubber, Ed25519 feed verify with RFC 8032 vectors, ledger read/write, config with old-name compat, profile routing);
`sites/registry.json`; the extension `snapshot` job (bundled from TS); `keystand` binary with
`recipe lint|convert|show|list`, `list`, `licenses`, `permissions`, `--version`; differential tests. **Exit:**
`deno task test` green; Python suite (649) and node suite unchanged and green; `./keystand-py recipe lint` 21/21;
`keystand recipe lint` 21/21 on v1 and v2; PII check clean; lint and `list --json` match Python on fixtures (documented
exceptions only); no deps (`deno.json` has no imports, no lockfile entries).

### Phase 2: helper parity (read side) and replay of v2

TS helper (`keystand serve` on a **different port**, 8798, so it can run next to the Python one): JobBox,
`/next /ack /result /health /recipes`, feed pull + anti-rollback, recipe resolution, profile routing, `get --dry-run`,
`look`/`snapshot`/`click`/`fill` by ref, `check` (helper + extension `check` job). Extension ENGINE 6: replays v2 steps
natively (selector alternatives in order; aria via computed role/name from the same snapshot code; text/; css; xpath),
`keystand.*` custom steps, refs. Differential: the same mock dashboards (minidom recordings) replayed by both engines
give the same results. **Site briefs (§7.1):** `schema/brief.v1.schema.json`, `keystand brief lint|show`,
`keystand-py info <site>` (reads the brief), and seed briefs for lumalabs, cloudflare, openrouter, zai and openai,
written from official docs plus what our live runs observed (Luma's `agents.lumalabs.ai/v1` disagreement recorded).
Exit: the five briefs lint clean, and a brief with a step, a selector, an email or an off-domain URL fails lint.

**Drive-surface hardening (part of Phase 2; plan only for the Python extension, built into the v2 design).** Today's
agent-driving commands in `extension/background.js` (`open/look/click/fill/screenshot/info/rowclick`) are
general-purpose. In v2 they become a narrow, session-scoped surface:

1. **`open` / `goto`**: https only. Refuse sensitive hosts: `probe.js` `sensitiveHost` extended into one shared list
   (`src/core/sensitive.ts`, bundled): mail, calendar, banking/brokerage, password managers (1password.com,
   bitwarden.com, lastpass.com, …), and `accounts.google.com` except as a login page the human handles. Every drive
   command runs inside a **session** opened by `learn start <site>` (or a recipe run) and bound to that site's `domains`
   (registry first); off-domain navigation is allowed only as a login redirect (`loginPatterns` / login-wall
   heuristics), during which the agent gets no snapshot and no actions until the tab is back on the site's domains.
2. **`screenshot`** is removed from the agent surface (CLI, MCP, helper drive API). It stays a human-only debugging
   command (`keystand debug screenshot`, TTY confirmation, never over MCP), and even then key-like text is
   overlay-hidden first (every element whose text or value matches KEY_RE gets a black box before capture) and it is
   refused from the mint step until the run ends.
3. **`fill`** values follow the recipe-lint fill rules: `{label}`, `{date}`, `{date+N}` or a short literal with no `@`,
   URL or key-like text (`safe_literal`), checked in the helper **and** again in the extension. A prompt-injected agent
   can't type an attacker's email into an invite form.
4. **`info`** returns only the Chrome profile, extension version and ENGINE: no list of open tabs or hosts.
5. **Authentication**: the pairing token (§8) gates every drive command as well as jobs; the CLI and the MCP server
   authenticate to the helper with a per-install token in `~/.keystand` (0600; the CLI asks the helper for a short-lived
   session token at `learn start`). Any other local process that reaches 127.0.0.1 gets 401.
6. **Snapshot**: keys masked (done in Phase 1), and input values omitted (`[hidden]`) except the values Keystand itself
   typed from a template in this session (the helper passes them as `showValues`); password fields never show a value.

**Exit:** every recording in `tests/recordings` passes under v2 replay; dry-run JSON matches Python for all 21 sites;
nothing minted; **and** tests prove each of 1–6: `open` of http, a sensitive host and an off-session domain is refused
(login redirect allowed); no `screenshot` tool or route exists for agents and the debug path masks and refuses after
mint; `fill` with an email/URL/key-like value is refused by helper and extension; `info` has no tab list; drive calls
without the token get 401; snapshot hides values other than `showValues`.

**Status (2026-12-05): done.** What shipped and where it differs from the text above:

- `keystand serve` (from source: `deno task serve`; compiled: `dist/keystand-helper`, which only starts in `$HOME`) on
  127.0.0.1:8798, `src/helper/server.ts`. The CLI is a separate binary (`dist/keystand`, net only to 8798), as §0 splits
  them. Phase 2 has **no `get` job**: the TS helper resolves and dry-runs, it never mints.
- Pairing (built here rather than in Phase 6, because hardening 5 needs it): the extension makes a 6-digit code and a
  random token, registers both (`POST /pair/request`; the helper stores only the token's sha256 in
  `~/.keystand/next/pairings.json`), shows the code (badge PAIR, popup); `keystand pair <code>` confirms. The CLI
  authenticates with `~/.keystand/next/cli.token` (0600, made by the helper). Everything but `/health` and
  `/pair/request` needs one of the two tokens (401); pending pair requests are capped at 8, 10 minutes each.
- Drive sessions: `keystand session start <site>` (domains from the registry, else the recipe, else the brief; `{label}`
  fixed per session; 30-minute idle expiry) is a helper-side session the CLI token owns; the "short-lived session token"
  of item 5 is this session id (the CLI doesn't hold a second token).
- ENGINE 6 (`extension/replay.js`, built from `src/extension/replay.ts`): a v2 targeting step is located in the isolated
  world (`v2Locate`, aria/ by the accessible name/role that `snapshotPage` computes; text/; css; xpath/; pierce/;
  `keystand.textRe` slotted after the aria alternatives; dialog-first for labelled clicks; `pick`) and the element is
  then acted on by the v1 `doStep` through a one-time `data-keystand-t` mark, so cookie banners, native confirms and the
  key baseline behave exactly as in v1. Refs: `refTarget` (stale after a new document/epoch; never a password field).
  The extension polls both helpers; jobs from 8798 go to `handleNextJob` only (no screenshot, no open-anything, no tab
  list); jobs from 8799 run the unchanged legacy handler.
- Differential: the 4 recordings plus a generated mock dashboard per first-party recipe (21; decoy buttons, wizard
  order, dialog-first, from:response) replayed by both engines with identical clicks, fills and keys
  (`tests/replay.test.js`); `get --dry-run` JSON equal to Python for the 21 sites plus 12 ledger cases
  (`tests/deno/dryrun_test.ts`; intentional differences D10–D15 in `tests/deno/DIFFERENCES.md`).
- `check`: the helper reads the key back only from the recovery store (Keychain/secret-tool) in Phase 2; check hosts
  baked into the helper binary (`CHECK_HOSTS`, = every first-party recipe's `check.url` host) are called by the helper,
  others by the extension (`check` job). Ledger writes under the shared flock.
- Live verification of the extension side (pairing, snapshot/click/fill on a real keys page, `recipe test --v2`) is done
  by the maintainer after reloading the extension; it can't run in CI.

### Phase 3: learning, healing, MCP, WebMCP flag

`learn start/mint/finish`, heal requests, `keystand mcp` with the §5 tools, WebMCP detection behind the flag. **Exit:**
a mock dashboard (minidom + a local HTTPS-less fixture page in the extension test harness) learned end to end by a
scripted "agent" over MCP produces a recipe that lints and replays; heal rewrites a step after a selector change; MCP
conformance tests (initialize, list, call, errors) pass.

**Status (2026-12-05): done.** What shipped and where it differs from the text above:

- `keystand learn start <site> [--start-url U]` / `learn mint <ref> [--prefix P]` / `learn finish [--env-var V]` /
  `learn test <site> [--done]` / `learn undo|show` (`src/learn/learn.ts` pure, `src/helper/phase3.ts` routes). A
  learning session is a drive session with a recorder: every successful `open`/`click`/`fill` (by a ref from the
  session's LAST snapshot) becomes one v2 step with that element's selectors as the snapshot computed them (aria
  role+name, text, CSS; per-account/key-like alternatives dropped); fills are recorded as `{label}`/`{date}`/`{date+N}`
  when they are one, else a fill-rule-checked literal (`change`); a `<select>` becomes `keystand.select`. The brief
  gives the priors (keys page opened at start, key prefix for `readKey`, check endpoint, env var). `finish` builds the
  recipe (the agent never writes it), lints v2 with the registry, saves it to `~/.keystand/recipes/<site>.json` (user
  tier; tool output names it `~/.keystand/…`, never an absolute path) and reports the live test as the next step.
- **The mint key and the live test.** keystand has no stores until Phase 4, so `learn mint` (popup approval first) keeps
  the new key **in the extension's memory only** (30 minutes, never stored, never sent to a helper; the agent gets
  `keyFound`, length, masked new rows). `learn test <site>` = replay to the mint (located, not clicked) + check the held
  key against the recipe's check endpoint (in the extension) + revoke: the human deletes the row (`--done` drops the
  held key); keystand can't revoke on a site until Phase 4. Superseded 2026-12-08: a test key `learn test` can't revoke
  is taken from the extension (`learn-take`) into the recovery store and the ledger (tracked, revocable later); `--done`
  no longer drops it ([recipes](recipes.md#teaching-a-new-site), step 6).
- Heal: `keystand heal <site> [--scope k=v]` (MCP `keystand_heal {site}`) replays up to the mint with `heal: true`; the
  extension's `canaryV2` stops BEFORE a step whose alternatives all fail (only steps up to and including the mint:
  `KR6.healable`; nothing after a mint ever heals, so nothing is clicked twice) and returns
  `{status: "heal", step,
  action, mint, snapshot}`; the helper answers the agent with the failed selectors, the masked
  snapshot text and the refs' role+name. `heal apply <ref>` (MCP `keystand_heal {site, ref}` or
  `keystand_click {ref, heal: true}`) writes the user's copy only (new alternatives first, old kept, `learnedBy: agent`,
  `verified.level: canary`), after lint; dev/feed recipes are never modified (the user copy shadows them;
  `keystand-py recipe rm` goes back).
- `keystand mcp` (`src/mcp/`): hand-written stdio JSON-RPC, spec 2025-11-25 (also answers 2025-06-18, 2025-03-26,
  2024-11-05). Tools:
  `keystand_snapshot, _click, _fill, _learn_start, _learn_mint, _learn_finish, _heal,
  _get, _where, _list, _check, _info, _revoke, _link, _rotate`.
  Schema errors are tool errors (`isError`), unknown tools `-32602`. Every result goes through `noKeys` (key-like
  strings masked). `keystand_get` is **always a dry run** (the TS helper can't mint until Phase 4); `keystand_where`
  reads ledger pointers only; `keystand_link`/`_rotate` answer `phase_4`. Add it to Claude Code:
  `claude mcp add keystand -- keystand mcp` (from source:
  `claude mcp add keystand -- deno run -A <repo>/src/cli/main.ts mcp`).
- Popup approvals (lifecycle decision 2): the helper parks an `approve` job; the extension shows an Approve/Deny card in
  the popup (badge `OK?`), only a click there answers (`approval-answer` from a tab or another extension is refused); no
  answer in 120 s = denied. Used by `learn mint`, `webmcp mint` and `keystand_revoke`
  (`{key, confirm: "revoke <key>"}`): after the approval the revoke is handed to the Python build (`reason: not_ported`,
  `human: keystand-py revoke <id> --yes`) until Phase 4 ports the stores.
- WebMCP (`KEYSTAND_WEBMCP=1` on the helper; `src/extension/webmcp.ts`): the Chrome docs name the API
  `document.modelContext` (`getTools()`, `executeTool(tool, args)`; `navigator.modelContext` is checked as a fallback)
  plus declarative `<form toolname tooldescription>`. Snapshots then carry `webmcp: {tools, createKey}`;
  `webmcp mint <tool>` (session + approval) calls only a create-key tool and keeps the key in the extension like
  `readKey`. Declarative tools are reported, never submitted.
- Injection seams (`src/learn/hooks.ts`): `pageText`/`pageData` (every page-derived string to the agent), `checkStep`
  (one pre-record check per learned/healed step), `scoreRecipe`, `readKeyGuard`; defaults are no-ops.
- Also ported from Python today: `{scope:NAME}` (`src/core/scope.ts`, rendered in the canary/heal job path, lint v2
  accepts it only in click/mint aria/text alternatives), G13 key references in `check` and `keystand_revoke`, the
  `keystand.result/1` envelope (`src/core/result.ts`); D17 removed (two strikes are identical, differential test).
- Tests: `tests/deno/phase3_e2e_test.ts` (MCP process -> helper -> the real `background.js` under Node on
  `tests/mockdash.js` via `tests/fake_extension.js`), `learn_test.ts`, `mcp_test.ts`, `tests/phase3.test.js`.

### Phase 4: stores, ledger writes, rotate, where: parity and switch

Port `kgstores/` (runner, every store, flow, sync, where, scan, fingerprint, rotate, cloudflare), `init/up`, `doctor`,
`profiles`, `perms`, `label`, `import`. Port the Python tests' intent to `deno test` (one TS test file per Python test
module, same fake CLIs: `tests/fakes/fakecli.ts` stays and is put first on PATH). Differential: every command with
`--json` run by both against the same temp HOME + fakes, outputs compared.

**Existing keys: discover, link, track** (new in Phase 4, built next to `where`/`rotate`). Keys the user made by hand
before Keystand, or outside it, become visible and, once a local copy is found, manageable. Vocabulary (user decision
2026-12-05, `docs/key-lifecycle-ux.md` §1): "adopt" is now **link**, "unmanaged" is now **tracked**;
`management: managed | linked | tracked` (managed = linked, for keys Keystand created).

- `keystand discover <site> [--json]`: **read-only**. Opens the recipe's `keysPage` and runs the existing `rows` job
  (`listKeyRows`); every row becomes a **tracked** ledger entry with **no value**: site, account, profile, the site's
  name for the key (`siteLabel`), the masked display verbatim (`siteRecord.display`, as today), `siteKeyId` when the
  page carries one, and created / last-used / expiry / status where the page shows them; flags `management: "tracked"`,
  `origin: "discovered"`, `owner: "unknown"` (unless the page is the user's own keys page: row match),
  `valueKnown: false`, `source: "discover"`, `discoveredAt`. Re-running updates those rows (matched by `siteKeyId`, else
  display + name) and marks rows that vanished `status: "gone"`. Where the site has a list API, that is used instead of
  the page: Cloudflare `GET /user/tokens` (real `expires_on`, `last_used_on`, policies → `perms`/`scope` with
  `permsSource: "site"`), later others with `managementApi` in their brief (§7.1).
- **Matching local copies** to site keys: the `where` scanner (`.env` files, stores' listings, shell and git history, rc
  files) finds key-like values; for each, `mask_fits(value, display)` (the prefix and suffix the site shows) and the
  recipe's `rowText` rules (e.g. OpenRouter `{label}({last3})`) are tried against the tracked rows. Certainty: exactly
  one row fits → `display`; a prefix-only display (e.g. `sk-proj-…`) or several fits → `ambiguous`, listed as
  candidates. A value that fits no row is reported as "a key Keystand can't place".
- `keystand link <id> --from <path:VAR | store:name>`: only when the local copy fits **exactly one** tracked row. Reads
  the value in memory, records `sha256` + fingerprint, adds a pointer for where it was found, and links it to that row:
  the entry becomes `management: "linked"` (only at grade STRONG or EXACT and owner yours/team), `valueKnown: true`,
  confidence `strong` (never `certain`: that only comes from a creation diff). Values are never printed; output is id,
  site, name, display and where.
- **Tracking keys**: `list` shows them (marked `tracked`), expiry warnings, last-used, an "unused for N days" finding
  (from the site's last-used column or API), and `where <id>` lists places by mask match (certainty
  `display`/`ambiguous`, below `fingerprint`).
- **Rotate/revoke**: a tracked key can be rotated only after `link` (and only with owner yours/team), or with
  `--include-unconfirmed` when its places come from mask matching. Same rotate flow as today: mint the replacement with
  the same name and perms, write it to every found place, grace period, revoke the old one only once the site's
  last-used stops moving. Revoking an unused tracked key needs an explicit confirmation naming it (`--yes <siteLabel>`),
  and the usual row-scoped revoke checks (display or siteKeyId must identify exactly one row).
- **Safety**: discover only reads; it stores only the masked display the site already shows (not a secret); Keystand
  never infers or reconstructs full values from masks; the ledger still holds no paths (`--from` paths become pointers
  by project id / store name, as today).
- Building blocks already there: `rows`/`listKeyRows`, `mask_fits`, `import`, the `where` scanner, fingerprints,
  Cloudflare's token API.

**Key pattern catalog** (Phase 4, next to discover/link): the third signed feed artifact after recipes and briefs (same
bundle, signature and anti-rollback). Per key type: provider, regex / prefix / length / alphabet, secret vs public id,
common env var names, and links to the site's brief and recipe. Format and seed data are being drafted in
`docs/research/key-masks.md` (possibly importing gitleaks' MIT rules, with attribution; trufflehog is AGPL, so nothing
is copied from it); this plan only references it. Uses: `keystand identify` (local only: the value is never sent
anywhere or printed), classifying key-like strings found by `where` and `discover`, mapping unknown `.env` variables to
a provider, brief and recipe, and feeding the cleanup findings (unused / unplaceable keys). Lint: no real key values;
every example must be obviously fake (`@@FAKEKEY(prefix,len)@@` style, as in the recordings). A Phase 5 scheduled job
refreshes it (with the brief workflow, §8.1).

**Ownership and origin** (user decision 2026-12-05, "important"; `docs/key-lifecycle-ux.md` §1.1/1.1a). Every ledger
entry gets `origin` (`created | imported | discovered | found`, never changes) and `owner`
(`unknown |
yours | team | external`, evidence-based; `unknown` for anything Keystand didn't create), plus `ownerName`
(what the user typed), `ownerAccountId` (from who-am-I), `ownerEvidence[]` (`whoami`, `row-match`, `created`, `user`),
`receivedFrom`/`receivedAt`, `purpose` and `note`. Owner is set by the site's key-only **who-am-I check** (a new recipe
and brief field `whoami: {url, header, accountPath}`), a row match on the user's own keys page, or the user's `--owner`.
Rotate and revoke on the site require owner ∈ {yours, team}; any owner gets track, check, `where` and
**`keystand replace <id> --from …`** (write an owner-supplied new value to every confirmed place of the old one:
rotation without minting). The TS ledger types (`src/core/ledger.ts`) gain these fields in Phase 4; Phase 2 didn't touch
them.

**Inputs for discover/link/where matching:** `docs/research/key-masks.md` (mask taxonomy, matching grades and their
exact thresholds, the tracked-entry and match-record data model, the key pattern catalog format) and the fixtures in
`tests/fixtures/masks/`.

**Lifecycle decisions (settled 2026-12-05, `docs/key-lifecycle-ux.md` §8; build every phase to these; the Python
behaviour is unchanged):**

1. A human's `match --pick` can raise a grade to STRONG; an agent's pick never does.
2. Risky agent actions (rotate/revoke of `linked` keys, anything with an unconfirmed place, `--grace 0`) need a click in
   the Keystand popup; an agent's `--yes` is not enough. (Phase 3/4: the helper parks the job and the popup shows it;
   the paired extension is the only channel that can approve.)
3. Sites with no usage signal: finishing a rotation waits 7 days and holds while any place is unconfirmed.
4. The nightly job never creates keys: it checks, warns and finishes rotations that meet the rules.
5. Discovered keys whose value Keystand never held: revoke only by a human, pinned by the site's own id, unused 30+
   days.
6. **Two strikes**: a key is `invalid` only after two clear "unauthorised" answers at least 10 minutes apart; the first
   is "check failed, will retry". (Built into `keystand check` in Phase 2: `checkFailedAt` on the entry.)
7. **Backup copy: none by default**; Keystand reads from where the key already lives; the user's primary vault is the
   backup when there is one; the Keychain only as a last resort, when a key would otherwise live only in write-only
   stores, and Keystand says so. `link` follows this rule.
8. `keystand-py init` shows the summary and waits for one Enter; it never links or changes anything silently.
9. `.keystand.json` is committed (names and needs only); personal choices go in a gitignored `.keystand.local.json`.
10. Teammates get their own keys from their own accounts by default; a shared team vault when the repo declares one.

**Storage moves to SQLite** (§8.2): the ledger, discovered rows, match records and scan history move from JSON to
`~/.keystand/keystand.db` in this phase, with the JSON migration.

**Exit:** all ported tests green; the ledger lives in SQLite (JSON migrated, Python still reads the JSON); differential
suite green for every JSON command; discover/link tested against recorded keys pages (minidom) and the fake Cloudflare
API: re-discover marks gone rows, link refuses ambiguous and zero matches, no value appears in any output or in the
ledger; the user runs `keystand` for a week with the Python helper (`keystand-py`) as fallback, then Python retires. The
shared `keyrack` names (data dir, schemas, headers, feed) were renamed to `keystand` on 2026-12-06 with every old name
still read (CLAUDE.md "Renamed from Keyrack").

**Status (2026-12-06): built and renamed to Keystand (command `keystand`, was keystand-next; the shared data, schema,
header and feed names followed on 2026-12-06; see CLAUDE.md "Renamed from Keyrack"). The week of side-by-side use is
what's left.** What shipped:

- Stores: every `kgstores` adapter in `src/helper/stores/*.ts` (runner: argv only, env from scratch, stdin or a 0600
  temp file under `~/.keystand/run` for secrets, timeouts kill, output redacted; registry checked against
  `src/core/stores_table.json`). Flow (`src/helper/flow.ts`): reuse -> find in read stores (adopt) -> mint through the
  extension (`get` job on 8798), recovery store first, pending + `sync`; perms/scope/labels/`--id`/`--label`; profile
  routing incl. `--account`. Cloudflare API minting (`src/helper/apimint/cloudflare.ts`).
- `where`/scan/fingerprints (`src/helper/where.ts`, `scan.ts`, `fingerprint.ts`, `storeview.ts`), `rotate` with the G9
  preflight and the G11 usage-aware finish (`src/helper/rotate.ts`; `lastUsed` also from discover's data, G4), `sync`,
  `check` reading through every read store (two strikes), `revoke` on the site behind the decision table
  (`src/helper/sitekeys.ts revokeGate`, §3.4 of the lifecycle doc) with popup approvals for agents, `match`.
- Existing keys: `discover` (keys page rows via the `keyrows` job, or Cloudflare's token list; re-discover marks
  vanished rows `gone` only on a complete page of a known account), `identify` (local, the catalog below),
  `link --from path:VAR|store:ITEM` (grade STRONG+ against that row, check not invalid, owner yours/team; no extra copy,
  decision 7), `track` (findings), `replace --from` (any owner; confirmed places only). who-am-I: recipe/brief field
  `whoami: {url, header?, value?, accountPath}` (`sitekeys.whoami`), owner `external` only from a who-am-I answer naming
  another account.
- Pattern catalog: `patterns/<provider>.json` (from `tests/fixtures/masks/patterns.seed.json`,
  `tools/patterns_split.ts`), `src/core/catalog.ts` (Aho-Corasick prefilter + regex confirm, `lintCatalog`),
  `src/core/masks.ts` (display parsing, fits, bits, the §3.4 grades; same answers as
  `tests/fixtures/masks/reference.ts`).
- Storage: SQLite (`src/core/db.ts`) with the JSON mirror above.
- MCP: `keystand_get` mints (dryRun keeps the report), `keystand_where` scans, `keystand_revoke` revokes after the
  popup, `keystand_link`/`_rotate`/`_replace`/`_discover`/`_identify`/`_track` run the CLI in-process as an agent.
- `learn test <site> --full`: create (real mint with the learned recipe; the key stays in the helper's memory) -> check
  -> revoke its row on the site; nothing stored.
- Extension: `handleNextJob` gained `get`, `revoke` (the same code as the Python helper's jobs) and `keyrows`
  (read-only); no ENGINE bump (8798 jobs only).
- Compiled profiles `phase4-cli`/`phase4-helper` (src/permissions.ts): the stores run in the CLI as in Python, so write
  is unscoped and guarded by `src/core/fs.ts` until Phase 6 splits the binaries again.
- Tests: `tests/deno/phase4_e2e_test.ts` (get -> check -> revoke, discover -> link -> revoke of a linked key with the
  popup, learn test --full, through the real background.js on the mock dashboard), `lifecycle_test.ts`,
  `stores_*_test.ts`, `flow_test.ts`, `rotate_test.ts`, `where_test.ts`, `scan_test.ts`, `fingerprint_test.ts`,
  `cloudflare_test.ts`, `catalog_test.ts`, `masks_test.ts`, `db_test.ts`, `diff4_test.ts` (Python vs TS per JSON
  command).
- `init` / `up` (done): `src/cli/init.ts` (`cmdInit`, `cmdUp`) with `src/helper/projectplan.ts` (start/run command,
  `build`, `mergeAdditive`, gitignore state), `src/core/difflib.ts` (Python `unified_diff`);
  `tests/deno/init_up_test.ts` runs the fixture repos through both builds (identical stdout/stderr/exit
  code/`.keystand.json`/`.gitignore`) and `up` against a fake 8798 helper (phases, readiness gate, exit codes).
  Difference D25.
- `doctor [--json]` (`keystand.doctor/1`) and `profiles [--json]` / `profiles scan [site...]` / `profiles set|unset`
  (`keystand.profiles/1`, `keystand.profiles.scan/1`; `src/cli/profiles.ts`): same JSON, texts and exit codes as Python
  (differential `tests/deno/profiles_test.ts`); doctor checks the 8798 helper, the connected extensions' engine and
  pairing, config, the recovery store and stores, the ledger, and mentions the Python helper (8799) only when it
  answers. keystand's helper now learns `sites.json` like Python's (a poll, a probe, a canary, a mint, a revoke);
  `profiles.json` is written only by `profiles set|unset` (D14 and D26 in `tests/deno/DIFFERENCES.md`).
- Not done: `health` as its own command (`track` covers the findings; `docs/key-lifecycle-ux.md` §5.3 is a screen sketch
  whose findings need public-repo detection, rotation holds and per-site discover summaries that aren't built, so a
  faithful `health` waits for them), `.env` delivery in the CLI process (decided: stays in the helper until the Phase 6
  binary split, below).
- Built after the first Phase 4 pass (2026-12-05): `match <id> --pick`, `resolve <id>`, `forget <id>`
  (`src/cli/pick.ts`; lifecycle-ux §1.4, §4.5, §6.8, decisions 1-2). A human's pick is the one thing that lifts
  PROBABLE/AMBIGUOUS to STRONG (`human-pick` evidence + time, never EXACT); an agent (`--json`, no TTY, even with
  `--yes`) gets exit 2 + candidates. `resolve` is human-only (an agent gets the evidence, exit 2): pick the owner of a
  row (the others release it), mark a place as holding another key, or forget the entry. `forget` drops the ledger row
  and never touches the site or any store; a human confirms y/N, an agent needs `--yes`; `--revoked-by-hand` keeps the
  row as `revoked` only once `check` says invalid. Finish by hand on 8798: `get` hands the extension a single-use token
  (`args.manual`, helper memory, 30 minutes); a run that failed at or after the mint click returns `needs_human` action
  `manual` and `POST /manual` (paired extension + `chrome-extension://` origin, `src/helper/manual.ts`) validates the
  paste (prefix, key pattern, recipe `check`) and delivers through `recordNew`, replacing the pending row. The extension
  remembers which helper issued the token (`manual.helper`) and pastes back to that one (8798 with its paired token;
  8799 unchanged). Popup runs without a token stay with the Python helper.
- **Decision, `.env` delivery:** the helper keeps writing `.env` (as Python does). §0's "move it into the CLI" only
  makes sense once the helper loses project access (the Phase 6 binary split); today both Phase 4 profiles hold the same
  guarded fs access, and moving it now would pass every minted key through the CLI process for no gain and would break
  finish-by-hand (the helper delivers on `/manual` with no CLI running). Revisit with the split.

- Engine 7 parity (2026-12-06): keystand serves engine-7 recipes (`ENGINE = 7` in `src/core/resolve.ts`) and its 8798
  jobs carry exactly the Python helper's payloads (`tests/deno/engine7_jobs_test.ts`, differential): revoke jobs fill
  `revoke.confirmType` (`{label}`/`{siteLabel}`/a word -> `confirmValue`; the template stays in the helper) and carry
  `name`, `expectDisplay`, `expectRowText` for the engine's pre-click checks; structural or shared row ids are never a
  site key ID (`site_id`/`site_record`/`revoke_identity`); the clicked row's display is checked after every revoke; an
  unacked revoke is failed, never requeued; jobs an extension is too old for are refused up front (`engine_error`).
  `get` jobs carry the pattern catalog's `keyRegex` (`key_regex_for`) and the finish-by-hand context
  (`manual: {token, url, prefix}`); `minEngine` follows `recipe_min_engine` (v2: at least 6, engine-7 fields read from
  step parameters). `check` sends `User-Agent: keystand/0.2` and treats a CDN challenge 403 as unknown. `key_hint` takes
  a prefixless (`prefix: null`) recipe. `keystand gmail` (the Gmail API) stays Python-only (D27); the `gmailCode` step
  runs in the extension for both helpers.

### Phase 5: trust pipeline and scaling

`recipe share` (PR via gh), tiers, the review workflow, reports + promotion, the site-brief generator
(`brief draft --from-docs`, batch runs) and `recipe draft` from a brief, API mints (OpenAI, Anthropic, Supabase, Vercel,
GitHub), sign-in sprint. Also `workers/reports/` (§8.1 item 5, not deployed), `.github/workflows/briefs.yml` (§8.1
item 1) and the scheduled refresh of the key pattern catalog (Phase 4). **Exit:** a test PR in a fork gets the bot's
risk diff; promotion logic unit-tested with synthetic reports; the reports Worker's handler tests pass (schema refusal,
no IP in stored rows, rate limit, promotions query); the brief generator produces lint-clean briefs for 20 sites from
docs alone (no browser).

### Phase 6: distribution

setup/service/doctor --wait/skill/extension/update/uninstall, pairing, install.sh, brew formula, npm shim, agents.md,
llms.txt, release workflow (not triggered). **Exit:** install.sh installs from a local file server into a temp HOME and
verifies signature; launchd/systemd unit files validated (`plutil -lint`, `systemd-analyze verify` in CI container);
nothing published.

---

## 10. Test strategy

- `deno test` in `tests/deno/` (fixtures in `tests/fixtures/deno/`, skipped by the PII check). Pure modules get unit
  tests that port the intent of the Python tests (`test_lint`, `test_feed` vectors, `test_perms`, `test_labels`,
  `test_profiles`, `test_config`, `test_rename_compat`), reusing the same fixture files
  (`tests/fixtures/{good,bad,scrub}`, `tests/vectors/ed25519.json`).
- **Differential testing**: `tests/deno/py_oracle.py` loads the Python `keystand-py` exactly like `tests/_kg.py` (temp
  HOME, fakes first on PATH) and prints JSON for: lint results per fixture, `list --json` on a fixture ledger,
  `recipe list --json`, profile routing scenarios, scrub outputs, perms matching, config plans. The TS side computes the
  same and the tests compare. Intentional differences are listed in `tests/deno/DIFFERENCES.md` and asserted (so a new
  difference fails).
- Extension: `node --test tests/` keeps running the existing suites; `tests/snapshot.test.js` runs the bundled
  `extension/snapshot.js` against `tests/minidom.js` pages, so the shipped JS (not only the TS) is tested.
- The compiled binary has a smoke test (`deno task compile && tests/deno/binary_test.ts`): version, licenses, lint, list
  in a temp HOME, and a permission denial (reading `/etc/hosts` is refused by fs.ts; `--allow-net` is absent).

---

## 11. Risks

1. **Fs permissions can't name `$HOME` at build time** (§0). Mitigation: helper/CLI split with relative paths; Phase 1
   uses unscoped read guarded by `fs.ts`. If launchd/systemd ever start the helper elsewhere, it would read
   `<cwd>/.keystand`: the helper refuses to start unless `cwd == $HOME`.
2. **The key transits the CLI for `.env`** delivery in the split design. Mitigation: only for `env`, never printed,
   zeroed buffer, same localhost auth + pairing token.
3. **Custom store hosts** (self-hosted Vault/Infisical) aren't bakeable. Mitigation: local build with `--extra-net`, or
   keep the Python helper for those users.
4. **Regex dialect drift** between Python `re` and JS RegExp (lint `textRe`, `\w` Unicode in Python's `EMAIL_RE`, `$`
   matching before a trailing newline). Mitigation: `pyFull`/`pyMatch` helpers, the differential lint tests, and
   DIFFERENCES.md.
5. **Canonical JSON** must match Python's `json.dumps(sort_keys=True, separators=(",",":"),
   ensure_ascii=False)` or
   feed hashes break. Mitigation: hash test over every recipe against Python's `recipe_hash`; floats are refused in
   recipes.
6. **Chrome Recorder format churn** (new step types). Mitigation: unknown types are lint errors, the importer lists what
   it dropped.
7. **WebMCP is pre-standard** (origin trial). Behind a flag; detection only matches create-key tools.
8. **Community recipes run in strangers' browsers.** Tiers, registry, confirm-before-mint, risk diff, LLM review only
   advises, promotion needs lab replay or 3 independent reports.
9. **Two implementations drift during the port.** The differential suite runs in CI on every push.
10. **Binary size** (~60–90 MB per platform with V8). Acceptable for a CLI; noted in the release notes.
