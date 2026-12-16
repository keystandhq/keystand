# Data model review: one source of truth for per-site facts

> Historical record. Written while Keystand also had a Python build (`keystand-py`, `kgstores/`, helper on 8799), which
> was removed on 2026-12-08. Python file and command names below refer to that build; the Deno build in `src/` is the
> only one now.

Date: 2026-12-06. Method: full inventory of all catalogs (not a sample) — 35 recipes in `recipes/`, 40 patterns, 40
briefs, 40 `site/data` pages, plus `recipes/v2/` (35, generated). Runtime consumers (`extension/engine.js`,
`extension/background.js`, `src/core/catalog.ts`, `src/core/perms.ts`, `src/core/recipe/convert.ts`,
`tools/patterns_split.ts`) read to confirm what is load-bearing. Nothing here is implemented; this is analysis plus a
proposal.

## 1. Catalog census

| Catalog                 | Files             | Role                                                                  | Audience                          |
| ----------------------- | ----------------- | --------------------------------------------------------------------- | --------------------------------- |
| `recipes/<site>.json`   | 35 (+35 in `v2/`) | executable mint/check/revoke flows                                    | extension engine + helper         |
| `patterns/<site>.json`  | 40                | key recognition (regex/prefix/envVars), 64 key types                  | engine readKey gate, scrub, masks |
| `briefs/<site>.json`    | 40                | per-fact research with provenance (`source`/`fetchedAt`/`confidence`) | humans, agents learning sites     |
| `site/data/<site>.json` | 40 (+drafts)      | landing-page copy with evidence quotes                                | keystand site build               |

Union across catalogs: **47 distinct sites**. Only **26 sites** exist in all three of recipes/patterns/briefs. 12
patterns are recognition-only (aws, github, linear, mailgun, netlify, notion, postmark, sendgrid, slack, stripe, twilio,
vercel — keys keystand can _recognize_ but not _mint_); 7 recipes have no pattern (cerebras, clerk, langfuse, neon,
upstash, virlo, voyage — keys keystand can _mint_ but not _recognize_). That asymmetry is fine, but it means every "make
these agree" mechanism must handle absent halves.

## 2. Duplication inventory (counts from the full corpus)

The same six facts are written in multiple catalogs today:

| Fact             | Copies per site                                                                                                                         | Counts / drift found                                                                                                                                                                                                                  |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| env var name     | recipe `envVar`, pattern `keyTypes[].envVars`, brief `envVars.value.primary`                                                            | 27/28 overlapping sites agree exactly. HF lists 4 envVars in the pattern, 1 in the recipe — the pattern is the better source.                                                                                                         |
| key format       | pattern `regex`/`prefixes`/`length`, brief `keyFormat.value.{prefix,regex,length}`, recipe `readKey.prefix`, prose in `site/data` story | **5 recipe-vs-pattern prefix mismatches** (below). 27/40 briefs lack `keyFormat`; where both exist, regexes agree modulo `^$` in only 3/10. Replicate's landing-page story hardcodes "40-character token starting with r8_" as prose. |
| check endpoint   | recipe `check{url,header,value}`, brief `check.value{url,method,header,value,valid,invalid}`                                            | 21/24 agree; **3 diverge** (cohere, replicate, supabase — all cases where the recipe was live-verified and the brief records what docs said).                                                                                         |
| keys page        | recipe `startUrl`/`keysPage`, brief `dashboard.value.keysPage`, prose in `site/data` steps                                              | agrees everywhere today (written in the same burst).                                                                                                                                                                                  |
| revoke semantics | recipe `revoke{...}` (selectors), brief `revoke.value.how` (prose)                                                                      | 33 briefs carry the prose twin of every recipe's revoke.                                                                                                                                                                              |
| docs URLs        | recipe `docs[]` (17 URLs), pattern `sources[]` (34), brief per-fact `source` (434 refs, 174 unique)                                     | only 22 URLs appear in ≥2 catalogs; 2 in all three. Provenance is fragmented by design — briefs are the deep layer.                                                                                                                   |

**The drift that already exists is instructive.** All five prefix mismatches are the same failure mode — the pattern and
the recipe are updated by hand at different moments:

- `supabase`: recipe mints `sbp_` keys; `patterns/supabase.json` knows only `sb_secret_`/`sb_publishable_`/`eyJ…`. **A
  key keystand itself minted is invisible to the recognition catalog** (scrub, masks, ledger re-detection). This is a
  live latent bug, not a hypothetical.
- `cohere`, `mistral`: recipes carry `readKey.prefix` (`cohere_`, `mstrl_`); patterns have `prefixes: []` — format
  knowledge lives on the wrong side.
- `anthropic`, `sentry`: recipe uses a broad prefix (`sk-ant-`, `sntry`), pattern has finer per-type prefixes — benign,
  but only because a human remembered the relationship.

The replicate/huggingface `verified.notes` describe the manual process that causes this: during a live learning session,
the agent edits `recipes/<site>.json` _and_ `patterns/<site>.json` in the same sitting ("patterns/replicate.json gained
the observed shape… same class of bug as anthropic's missing usr pattern"). Every learned site is a two-file
synchronized write done under time pressure.

## 3. Access scopes: a model exists, half-wired

- The runtime **already has** a perms model: `src/core/perms.ts` (perms list + scope map, validated,
  `permsSource ∈ {recipe, user, import, site, cloudflare-api}`) and the ledger stores `perms`/`permsSource`/`permsAt`
  per key (`src/core/ledger.ts`).
- The recipe schema has `perms?: string[]` and `expiry?: {days, note?}`. Adoption: **perms on 4/35 recipes** (algolia
  `["search"]`, supabase `["read-only"]`, upstash `["read-only"]`, langfuse `["application"]`), **expiry on 10/35**
  (cloudflare 90, elevenlabs 90, supabase 7, the rest 30).
- Where a site has a scope picker, the _intent_ is buried in an anonymous click step with a note. Sites with real scope
  pickers in their recipes: **huggingface** (`Read-Only` preset radio; presets Read-Only/Inference/Write/CI-CD/Full
  Access/Custom, URL flips to `?preset=read-only`), **sentry** (`Read` = org:read, least privilege), **supabase**
  (`Preset · No access` → `Read-only`; presets No access/Read-only/Full access), **upstash** (`Read Only` radio),
  **posthog** (`Select preset` scope select). Expiration pickers (a sibling concern): openai, openrouter, langfuse,
  fireworks, groq, mistral.
- Briefs already carry a hand-started bridge: `briefs/huggingface.json` `perms.value.keystand` maps
  `"perm read" → "read role"`, `"perm all" → "write role"`.

So "no scope model" is really: **the click that enacts a scope, the `perms[]` that records it, and the brief that
documents it are three unconnected encodings**, and 31/35 recipes record no mint intent at all. The single highest-value
semantic addition in this whole review is a scope-preset library where `default: read-only` both generates the
preset-click step and populates `recipe.perms` → ledger.

## 4. Flow archetypes (all 35 recipes classified)

**Revoke — 34/35 fit four archetypes:**

| Archetype                            | Shape                                           | Count  | Sites                                                                                                                               |
| ------------------------------------ | ----------------------------------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| A. row-button → confirm              | labeled row button → confirm dialog             | **14** | algolia, cerebras, clerk, cohere, deepgram, google-ai-studio, lumalabs, openai, posthog, sentry, together, upstash, virlo, webshare |
| B. row-menu → item → confirm         | labeled row button → menu → item → confirm      | **13** | anthropic, assemblyai, elevenlabs, exa, firecrawl, fireworks, huggingface, langfuse, neon, openrouter, resend, supabase, tavily     |
| C. row-icon (selector) → confirm     | unlabeled icon chosen by CSS selector → confirm | **6**  | deepseek, groq, mistral, replicate, voyage, zai                                                                                     |
| D. row-icon (selector) → menu → item | selector icon → menu → item                     | **1**  | pinecone                                                                                                                            |
| E. none (API revocation)             | `apiMint: "cloudflare"`                         | 1      | cloudflare                                                                                                                          |

28/35 sit in archetypes A+B. The per-site delta within an archetype is tiny: rowButton label (or selector), menuItem,
confirmButton, plus a `semantics` note (delete vs disable — replicate disables and keeps the row; HF deletes it).
`confirmButton` alone is the highest-entropy field: 16 distinct values, all Delete/Delete key/Delete API
key/Revoke/Revoke key/Confirm/Disable variants — a classic case for "archetype + delta" instead of 35 hand-written
blocks. Engine-wide fixes also land once: the 2026-12-06 "pre-existing hidden dialog" staleness fix in `revokeStep` was
archetype-B/C behavior fixed 19 times over.

**Mint — one canonical shape plus deltas:**

- Clicks before the name fill: **0** (inline form: replicate), **1** (dialog/page form: 26), **2** (5), **4**
  (langfuse).
- Reveal mode: DOM (33) — of which the interesting sub-modes are reveal-page navigation (replicate), input-value-only in
  a modal (huggingface: token never in page text) — vs **response capture** (cloudflare, openrouter).
- Extra form machinery beyond name+submit: scope/expiry preset clicks (8 recipes), a second fill (openai permissions
  checkboxes, elevenlabs), native `select` (mistral), emailed code step (clerk `gmailCode`).

Canonical mint = `[open] → fill {label} → [preset clicks] → submit (mints) → readKey → [dismiss]`. Everything else is a
delta.

**Check — 32/35 have one; two derivable conventions dominate:**

| Style                         | Count | Examples                                                                                                           |
| ----------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------ |
| whoami/introspect             | 12    | hf `whoami-v2`, openrouter `/api/v1/key`, posthog `@me`, neon `users/me`                                           |
| OpenAI-compatible models list | 10    | anthropic, cerebras, cohere, fireworks, google, groq, mistral, openai, replicate, zai — all `GET {apiBase}/models` |
| resource list                 | 10    | deepgram `/projects`, pinecone `/indexes`, resend `/api-keys`, sentry orgs                                         |
| none                          | 3     | algolia, langfuse, upstash                                                                                         |

Auth: `Authorization: Bearer` 24, raw `{key}` 6 (x-api-key ×2, x-goog-api-key, Api-Key, xi-api-key, lowercase
authorization), `Token {key}` 2. An `endpoints{apiBase, style, path, auth}` block would mechanically generate **22/32**
checks and correctly leave the 10 bespoke resource-lists as explicit paths.

## 5. Precedent already in the repo

This proposal does not introduce a new pattern — it generalizes two that exist:

- `tools/patterns_split.ts`: deterministic generator with `--check` (exit 1 if `patterns/` differs from what the seed
  produces). Exactly the generated-view + no-op-diff lint proposed below.
- `src/core/recipe/convert.ts`: v1↔v2 with stable step indexes — proof that "one source, derived runtime views"
  round-trips in this codebase.
- `tools/schema_check.py`, `schema/*.schema.json`, `src/core/recipe/lint_v1.ts`/`lint_v2.ts`: the lint surface to hang
  drift rules on.

## 6. Proposed model

One source-of-truth document per site, `facts/<site>.json` (`keystand.facts/1`), from which `recipes/` and `patterns/`
are **generated, byte-stable** (existing canonical JSON formatting). The extension/helper runtime is untouched — it
keeps reading the flat files it reads today, via the same helper. Briefs and site/data stay separate (§8).

```jsonc
// facts/replicate.json — the whole site in one file
{
  "format": "keystand.facts/1",
  "site": "replicate",
  "name": "Replicate",
  "category": "image-video",
  "domains": { "official": ["replicate.com", "api.replicate.com"] },
  "dashboard": {
    "keysPage": "https://replicate.com/account/api-tokens",
    "loginPatterns": ["/signin", "github.com/login/oauth", "github.com/session"]
  },

  // today's pattern keyTypes, verbatim — minus the recipe/brief back-pointers
  "keyFormats": [{
    "id": "replicate.token",
    "displayName": "Replicate API token",
    "secret": true,
    "regex": "r8_[A-Za-z0-9]{37}",
    "prefixes": ["r8_"],
    "length": { "min": 40, "max": 40 },
    "alphabet": "alphanumeric",
    "envVars": ["REPLICATE_API_TOKEN"], // superset of recipe.envVar; generator picks [0] or an explicit primary
    "display": { "shape": "HEAD_TAIL", "head": 11, "tail": 4, "confidence": "live" },
    "shownOnce": true,
    "listApi": null,
    "confidence": "live",
    "regexFrom": "live mint 2026-12-06 (…)",
    "sources": ["https://replicate.com/docs/topics/security/api-tokens"],
    "selfTest": { "matches": [{ "len": 40, "tail": "none" }] }
  }],

  // NEW: semantic intent, not click choreography
  "scopePresets": [], // replicate has none — token acts as the account (brief agrees)
  "expiryPresets": [],

  "endpoints": {
    "apiBase": "https://api.replicate.com",
    "introspect": {
      "style": "openai-models",
      "path": "/v1/models",
      "auth": { "header": "Authorization", "scheme": "Bearer" }
    },
    "managementApi": false
  },

  "flows": {
    "mint": {
      "archetype": "inline-form", // registry: [open?] → fill → submit → readKey → [dismiss]
      "nameField": "input[name=\"name\"]",
      "submitButton": "Create token",
      "reveal": { "mode": "reveal-page", "prefix": "r8_" }, // prefix generated FROM keyFormats, never hand-copied
      "dismissButton": "Done"
    },
    "revoke": {
      "archetype": "row-icon-confirm", // registry: selector icon → confirm
      "rowButtonSelector": "button.r8-btn--danger",
      "confirmButton": "Disable",
      "semantics": "disable"
    } // disable | delete — engine gone-proof already branches on this
  },

  "verification": {
    "learnedBy": "agent",
    "learnedAt": "2026-12-06T00:00:00.000Z",
    "verified": { "level": "key", "at": "2026-12-06", "notes": "…" }
  },
  "docs": ["https://replicate.com/docs/topics/security/api-tokens"],
  "provenance": { "brief": "briefs/replicate.json" },
  "notes": { "mint": "…", "revoke": "…" } // the long learned-live notes move here, verbatim
}
```

```jsonc
// facts/huggingface.json — the interesting deltas only
{
  "format": "keystand.facts/1",
  "site": "huggingface",
  "name": "Hugging Face",
  "category": "ml-platform",
  "domains": { "official": ["huggingface.co"] },
  "dashboard": { "keysPage": "https://huggingface.co/settings/tokens" },

  "keyFormats": [{
    "id": "huggingface.user",
    "regex": "hf_[A-Za-z0-9_\\-]{34}",
    "prefixes": ["hf_"],
    "envVars": ["HF_TOKEN", "HUGGING_FACE_HUB_TOKEN", "HUGGINGFACEHUB_API_TOKEN", "HUGGINGFACE_API_KEY"],
    "confidence": "live",
    "regexFrom": "gitleaks (MIT) rule, widened twice from live captures 2026-1…"
    // …same envelope as replicate
  }],

  // NEW: this is the scope library doing real work
  "scopePresets": [{
    "id": "read-only",
    "label": "Read-Only", // the literal radio label the engine clicks
    "perms": ["repo:read"], // ledger vocabulary (src/core/perms.ts already validates this shape)
    "default": true
  }],
  // Inference / Write / CI-CD / Full Access / Custom recorded as non-default presets with their perm tokens

  "endpoints": {
    "apiBase": "https://huggingface.co",
    "introspect": {
      "style": "whoami",
      "path": "/api/whoami-v2",
      "auth": { "header": "Authorization", "scheme": "Bearer" }
    }
  },

  "flows": {
    "mint": {
      "archetype": "page-form", // open (Create new token) → fill → presets → submit → readKey → dismiss
      "openButton": "Create new token",
      "nameField": "input[name=\"displayName\"]",
      "scopePreset": "read-only", // GENERATES the preset click AND recipe.perms — one source
      "submitButton": "Create token",
      "reveal": { "mode": "input-value", "prefix": "hf_" }, // modal shows token only as input value
      "dismissButton": "Done"
    },
    "revoke": {
      "archetype": "row-menu", // registry: row button → menu → item → confirm
      "rowButton": "Token actions",
      "menuItem": "Delete",
      "confirmButton": "I understand, delete this token",
      "semantics": "delete",
      "neverClick": ["Invalidate and refresh"]
    } // rotates the value — never what keystand wants
  }
  // verification / provenance as above
}
```

**Generator + archetype registry.** `deno task gen` (a `tools/gen_catalog.ts` sibling of `patterns_split.ts`) expands
`facts/*.json` into `recipes/*.json` (v1, and `recipes/v2/` via the existing `convert.ts`) and `patterns/*.json`. The
registry holds the ~7 archetypes (mint: inline-form, dialog-form, page-form × reveal modes
reveal-page/dialog-input/input-value/response; revoke: A–D above). Recipes stay **fully expanded flat files** —
archetypes are a compression of the source layer only, never a runtime indirection, so the engine, the feed, and the
server protocol are untouched. Per-site weirdness (clerk's `gmailCode`, elevenlabs' second fill, supabase's org/project
scope clicks) is expressed as explicit extra steps in the facts file — the archetype expands around them; anything the
registry can't express falls back to literal steps, so the generator can onboard sites incrementally.

**Lint (the actual payoff).** `deno task gen --check` exits 1 if regenerating differs from what's committed — the
`patterns_split.ts --check` pattern, extended. Plus cross-rules that today are enforced by memory:

1. `readKey.prefix` ∈ union of `keyFormats[].prefixes` (would have caught supabase/cohere/mistral).
2. `recipe.envVar` ∈ `keyFormats[].envVars`.
3. `recipe.check` == derivation from `endpoints` (or the site is marked bespoke).
4. default scope preset's `perms` == `recipe.perms` (kills the 4/35 adoption gap going forward).
5. every pattern-only site (no flows) and recipe-only site (no keyFormats — minting unrecognized keys) is flagged as a
   deliberate `coverage: "recognition-only" | "mint-only"` marker rather than an accident.

## 7. Migration plan (order matters)

1. **Freeze semantics, not files.** No behavior change. Add `tools/gen_catalog.ts` with a pure extractor: read today's
   `recipes/` + `patterns/`, emit `facts/*.json` (round-trip-clean for the ~25 archetype-shaped sites; carry the rest as
   literal steps). Verify: regenerate → byte-identical recipes/patterns.
2. **Fix the found bugs in the source layer as they migrate**: add `supabase.sbp` keyFormat (recipe mints `sbp_`,
   catalog doesn't recognize it); give cohere/mistral their recipe prefixes in the pattern; record anthropic/sentry's
   broad-vs-fine prefix relationship explicitly (`prefixOf: [...]` on the fine types).
3. **Add scopePresets/expiryPresets** for the 5 scope-picker sites + 6 expiry-picker sites, wire `default: read-only`
   semantics. Generated recipes gain `perms`/`expiry` and the preset clicks from one field.
4. **Switch the learning loop**: `keystand learn` writes `facts/<site>.json`; `gen` produces the runtime pair. The
   two-file synchronized hand-edit during live sessions (the documented anthropic/replicate failure mode) becomes
   impossible.
5. **Flip the lint on** in `deno task check` (gen --check + rules 1–5). From here recipes/patterns are build artifacts:
   diffs show generated changes, reviews happen on facts/.
6. **Briefs get a one-way relationship**: facts cites `provenance.brief`; a lint warns when a brief's
   `keyFormat`/`check` diverges from facts _without_ a `verified.level ≥ canary` on the facts side — i.e., docs-claims
   vs live-verified divergence is allowed but must be deliberate.

## 8. What NOT to merge

- **`site/data/` — keep separate, full stop.** It is a publishing artifact: marketing voice, evidence quotes for the
  landing page, its own review pipeline (`review: "pending"`, `drafted: "gemini-swarm"`). Self-containment is a feature
  there. At most, generate its `steps` field from the mint flow someday; do not fold it into facts.
- **`briefs/` — keep as the provenance layer.** 434 sourced fields with per-fact `fetchedAt`/`confidence`. They record
  what _docs claim_; recipes record what was _verified live_. The 3 check-URL divergences are not drift to eliminate —
  they are the docs-vs-live signal. Facts references briefs; briefs never get absorbed.
- **Pattern-only sites** (stripe, github, twilio, …): they have no flows and never will (keys arrive via CLI tools, not
  dashboards). Their facts files are keyFormats-only; don't invent empty flow scaffolding for them.
- **Bespoke checks.** Resource-list checks (sentry orgs, pinecone indexes, exa search) stay hand-written paths.
  `endpoints.style` covers whoami + openai-models (22/32); forcing the other 10 into a style enum would add schema
  without dedup.
- **`recipes/v2/`.** Already generated from v1 via `convert.ts`; it just becomes a second output of `gen`. Nothing new
  to decide.

## 9. Honest assessment: is it worth it?

**Yes, but for the semantics, not the dedup.** The raw duplication cost today is modest — the catalog was written in a
recent burst (nearly everything learned 2026-12-05/06) and is currently in near-agreement. If keystand had 15 stable
sites I would say leave it alone. At 47 sites with a learning loop that edits 2–3 files per session by hand, the drift
mechanics (not the current drift) are the cost: one already-real bug (supabase `sbp_` unrecognized), two format facts
living on the wrong side (cohere, mistral), and a class of bug the repo's own verified-notes name twice.

Ranked by payoff:

1. **Scope preset library** — new capability, not consolidation: default read-only minting across sites, one field
   generating both the click and the ledger perms (runtime model already exists in `perms.ts`; adoption is 4/35 today).
2. **Archetype registry in the source layer** — 34/35 revokes in 4 shapes; new-site learning becomes "pick archetype,
   fill ~5 delta fields"; engine-wide revoke fixes land once instead of 19 times.
3. **Generated views + no-op-diff lint** — mechanical, precedented (`patterns_split.ts --check`), zero runtime risk, and
   it makes the supabase-class bug unrepresentable.
4. **`endpoints{}` → `check{}`** — 22/32 derived; nice, but the smallest win; do it as part of facts rather than for its
   own sake.

If only one thing is done from this review, do the scope preset library; it is the only item that changes what keystand
can _do_ rather than how cleanly it stores what it already does.
