# Recipe lookup: demand and breakage without telemetry

Status: design, not built (2026-12-06).

## The idea

Keystand learns which sites people want and where recipes break **from requests the product has to make anyway**, not
from a telemetry channel. Two requests do it:

1. **Miss lookup.** `get <site>` finds no recipe locally, so it asks the server. A 404 is a recipe request.
2. **Failure re-check.** A run fails, so it asks the server whether a fixed recipe exists and says which step failed. A
   cluster of these on one site and version is a broken recipe.

Both answers are useful to the user (an alias, a newer recipe, a fix), so the request earns its place.

| We want to know                                              | Comes from                                                          |
| ------------------------------------------------------------ | ------------------------------------------------------------------- |
| Sites people ask for that we don't have (the recipe backlog) | miss lookups returning 404, counted by name                         |
| Aliases people type (`hf`, `together`)                       | miss lookups that resolve to an existing site                       |
| Which recipe broke, which version, at which step, and how    | failure re-checks: `have`, `failedStep`, `kind`                     |
| Whether a fix landed                                         | re-checks for the old version stop; the new version has no failures |

What it does **not** show: successful runs of sites already in the local bundle (they never hit the server), and why a
step failed beyond the fixed `kind`. The nightly canary and a drive run fill that in.

## Why not stream the recipe step by step

It was considered: the last step served would show where a run stopped. Rejected because:

- **It turns a signed, pinned recipe into remote control.** Today the whole recipe is verified and fixed before the
  first click, auditable and identical for everyone. Served live, the server could choose the next step per user based
  on progress, in a logged-in browser. Even unused, that capability breaks the security story (and Chrome Web Store
  review).
- **Mint safety.** A network gap between the mint step and readKey leaves a key made but not captured. A mint is never
  retried, so the run would be lost. Today the recipe is local before the run starts.
- **The server would become a hard dependency.** Today Keystand runs offline on the bundled snapshot.
- **It would be telemetry in disguise:** progress per user, without saying so.
- **It would be less precise than it looks:** "stopped after step 5" can be a broken step, a login wall, or a closed
  laptop. A fixed `kind` says which.

## Protocol

Host: `https://keystand.dev/v1/` (Cloudflare Pages + one Worker, so request logs exist; GitHub Pages has none). The
signed bundle (`recipes.json` + `.sig`) keeps its current URL and role.

### Miss lookup

```
GET /v1/sites/<name>
200 {"site": "huggingface", "version": 15, "recipe": {...}, "sig": "..."}   alias or newer than the cache
404 {"site": null}                                                          unknown: counted as demand
```

- Sent only when user, dev and official resolution all miss. Sites in the local bundle never trigger it.
- `<name>` is lowercased and allowlist-validated (`[a-z0-9.-]{1,64}`) before sending. Anything else is not sent and
  `get` fails locally as today.
- A returned recipe is verified exactly like the feed (pinned `TRUSTED_KEYS`, engine check, anti-rollback against the
  cached version) before use. The response is data; nothing in it is executed.

### Failure re-check

```
GET /v1/sites/<site>?have=<version>&engine=<n>&failedStep=<i>&kind=<kind>&phase=<pre|post>
200 {"version": 16, "recipe": {...}, "sig": "..."}   a fix exists
204                                                  no fix yet (the report is recorded)
```

- Sent once per failed run of an **official** recipe. User and dev recipes are never reported (they're private), and nor
  are revoke runs.
- `kind` is the run error's fixed kind (e.g. `selector-missing`, `mint-not-observed`, `readkey-failed`,
  `check-unauthorized`), or a `needs_human` reason (`login`, `2fa`, `captcha`, `paid-plan`, `reauth`). `failedStep` is
  the step index. `phase` says whether the failure came before or after the mint step.
- This replaces the helper's existing "pull the whole feed after a failed job (at most every 5 minutes)". The bundle
  pull stays hourly.
- **A fix is used automatically only when `phase=pre`** (nothing was minted), and only once per `get`. With
  `phase=post`, a key may exist: the run stays `needs_human` (finish by hand), and the new recipe only serves the next
  `get`. This is the existing "never mint twice" rule, unchanged.

### What is sent, and what never is

| Sent                                                                                                 | Never sent                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| site name (validated as above), recipe version, engine, step index, fixed kind, phase, build version | the key or its hint, account or email, label, any URL beyond the site name, page text, store names or locations, project paths, user or dev recipes |

The request also reveals an IP address and a timestamp, like any download. No install ID, no cookies, no user agent
beyond `keystand/<version>`.

## Consent and disclosure

- One sentence in onboarding, the README and the privacy page: _"When Keystand doesn't know a site, or a recipe fails,
  it asks keystand.dev for a recipe and says which step failed, so we can fix it. No keys, accounts or page content are
  ever sent."_
- Off switches: `keystand lookup off` (config `lookup: false`), `KEYSTAND_NO_LOOKUP=1`, `DO_NOT_TRACK=1`. When off,
  misses fail locally and failures fall back to the hourly bundle.
- `keystand lookup show` prints the last request exactly as it was sent.
- **Private names:** a user who types `get acme-internal-billing` sends that name. The lookup can't work without it. The
  docs say so, and the off switch covers anyone who minds.

## Server side

- Worker: serve `sites/<name>.json` (and `.sig`) from the signed per-site files CI already produces from the bundle; log
  `(day, path, have, engine, failedStep, kind, phase, status)` to D1 or Analytics Engine. **IPs are not stored.**
- Retention: raw rows for 30 days, then daily counts only.
- Signing stays in CI with the existing key (`keystand-main-1`). The Worker holds no signing key and can't sign. Even a
  compromised Worker can only serve recipes that are already signed (or replay older ones, which anti-rollback refuses).

### Dashboards (queries over the log)

- **Backlog:** top 404 names over 7 and 30 days, minus names that are aliases → add a recipe or an alias.
- **Breakage:** failure re-checks per site, version and `failedStep` per day; alert when a version with no failures
  starts failing. A single `kind` dominating a step points straight at the fix.
- **Human friction:** `needs_human` reasons per site, e.g. a site where most runs hit re-auth is a candidate for a
  better `reauthPatterns`, or a note on its site page.

## Build plan

1. CI: emit per-site signed files next to the bundle (`v1/sites/<site>.json`, `.sig`). The signature covers site,
   version and recipe, so files can't be swapped between sites.
2. Worker + D1 on `keystand.dev/v1/`; logging as above; retention job.
3. Clients (`src/`; the extension only for popup runs): miss lookup in resolution, the failure re-check replacing the
   post-failure feed pull, the `phase=pre` auto-retry, `lookup on|off|show`, the env switches.
4. Tests: payload allowlist (a test fails if any field outside the "Sent" column appears); name validation; a fix is
   never applied after the mint; per-site signature and anti-rollback; off switches send nothing.
5. Docs: privacy page, README, onboarding sentence, CLAUDE.md rule ("lookup requests carry only the allowlisted
   fields").

## Open

- Whether to also fetch per site on every first `get` (instead of the whole bundle), which would show demand for known
  sites too. It costs offline-first. Revisit once miss and failure data show whether known-site demand matters.
- The per-site endpoint makes the freeze-attack gap (no feed expiry) slightly more relevant; add an expiry to signed
  files when building step 1.
