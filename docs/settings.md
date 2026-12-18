# Settings: what Keystand may do without asking

Every place Keystand used to stop and ask a human is a setting in `~/.keystand/config.json`, shown and changed with
`keystand settings`. A bare install is the safe one: it behaves as Keystand always did. The one yes in `keystand setup` (Enter = yes; decided
2026-12-18) says the person wants the ease-of-use tool, and writes `sign_in`, `sign_up`, `accept_terms`, `email_codes`
and `magic_links` on in one go, whichever of its 1/2/3 answers they pick. Nothing is on for someone who never ran
setup (pairing and `get` refuse without the consent too), and a stored setting is never overwritten except by a re-run
of setup. `keystand settings` is how a person tightens later; `.keystand.json` only tightens.

Code: `src/core/policy.ts` (values and rules), `src/cli/settings.ts` (the command), `src/helper/phase3.ts`
`gatedApprove` (the approval gates), `extension/signin.js` (sign-in and consent).

## The settings

| Setting                           | Values (strictest first)            | Default       | Governs                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| --------------------------------- | ----------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sign_in`                         | off, on                             | on            | signing in on a site's login page (SSO with this profile's account, a password Chrome filled)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `sign_up`                         | off, on                             | off (on after setup) | creating an account on a site that has none                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `accept_terms`                    | off, on                             | off (on after setup) | ticking a terms checkbox and accepting a consent screen during a sign-up (with `sign_up`); accepting updated terms on an existing account (with `sign_in`)                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `email_codes`                     | off, on                             | on            | reading a sign-in code from this profile's own Gmail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `magic_links`                     | off, on                             | off (on after setup) | opening the one sign-in link a site emailed to this profile's own Gmail                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `sso_providers`                   | a list of google, github, microsoft | all three     | which "Sign in with ..." buttons may be clicked                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `mint_approval`                   | `popup`, `terminal`, `trusted`      | `popup`       | creating a key: `keystand get` when it has to make a new one (never for reuse or adopt), `keystand click <ref> --mint`, `learn mint`, `webmcp mint`                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `revoke_approval`                 | `popup`, `trusted_own`, `trusted`   | `popup`       | an agent revoking a key, and rotating / replacing / linking / owning a key Keystand didn't make                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `delete_click_approval`           | `popup`, `trusted`                  | `popup`       | a drive `rowclick` on a delete/revoke-like button                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `site_approval`                   | `popup`, `trusted`                  | `popup`       | an agent clicking around a site itself (`session start`, `learn`; never `get` with a recipe): `popup` asks the first time per site. After a page hid instructions to an AI agent it always asks. Pressing an Authorize / Allow access button always asks, whatever this says                                                                                                                                                                                                                                                                                                           |
| `recipe_review`                   | `popup`, `trusted`                  | `popup`       | saving a learned or healed recipe the injection check flags for review                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `sso_popups`                      | off, on                             | off           | a site whose "Sign in with ..." opens a pop-up window: on = Chrome allows pop-ups from that site's own address for the one provider press, then your own pop-up setting comes back ([agent-sign-in.md](agent-sign-in.md), "Popup sign-in")                                                                                                                                                                                                                                                                                                                                             |
| `trusted_clicks`                  | `delete_only`, `chooser`            | `delete_only` | trusted input (CDP) beyond a revoke's delete click: `chooser` = one click on a provider's sign-in page (Google/GitHub/Microsoft), on this profile's own exact-email account row or that page's single Continue/Accept                                                                                                                                                                                                                                                                                                                                                                  |
| _(not a setting)_ `age_confirmed` |                                     | false         | set by the helper from the person's own consent (extension `automation-3`, terminal `terminal-2`: "You are 18 or older. When a site asks during sign-up, Keystand confirms that for you."), never by config, project file or env. Without it a sign-up's "I am 18 or over" control is left to the human (stop `age-statement`)                                                                                                                                                                                                                                                         |
| `consent`                         | `basic_only`, `any`                 | `basic_only`  | which OAuth consent screens a sign-up may accept (still needs `sign_up` and `accept_terms`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `anonymous_telemetry`             | off, on                             | on            | the `keystand` CLI's anonymous usage events ([telemetry.md](telemetry.md)); per machine: never per Chrome profile, never part of a job's policy                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `default_profile`                 | an email or folder                  | none          | which Chrome profile runs a command that names none, when several are connected (or several Playwright pairings exist): see below. Per machine: global config only, never `--profile`, a project file or an env var; not part of a job's policy                                                                                                                                                                                                                                                                                                                                        |
| `background_tabs`                 | off, on                             | off           | Playwright runs work in background tabs instead of the foreground. Off by default: hidden tabs made runs about 4x slower and many steps fail. On, Keystand asks the Playwright Extension for background tabs, keeps a same-site `target=_blank` link in the run's tab and, on macOS, gives the front back when Chrome opens a new window to connect (a short flash). Not an approval: `settings set background_tabs on` works anywhere. Per machine                                                                                                                                    |
| `engine_loop`                     | off, shadow, on                     | shadow        | Whether a Playwright run also looks at each page with the engine loop ([engine-loop.md](engine-loop.md)). `shadow`: report only: it clicks nothing, and only writes a line to the dev log where `~/.keystand/devlog.jsonl` exists. `on`: the reach loop also makes bounded, reversible moves before the create click (decline a banner, close a cover, a generic survey answer, Skip or Continue); it never presses a create, delete or pay control, types nothing, and approves nothing. Set by editing `config.json`; no command changes it. A bad value reads as `off`. Per machine |

`keystand settings` (text) shows each one under a plain group (Signing in and up, Keys, Recipes, Privacy) in plain words
("Create accounts no", "Create new keys asks you in the popup"), with the raw name, value and source beside it, dimmed
at a terminal (`sign_up off · default`: what `settings set` takes). `--json` is unchanged (`keystand.settings/1`). The
words live in `src/core/policy.ts` (`LABELS`, `plainValue`; a test fails when a setting has none).
`keystand help settings` lists every setting, generated from the same names list.

The yes-confirmation for a loosening (`confirmLines` in `src/cli/settings.ts`) numbers each change in plain words
(`PLAIN`), said once for whom. Anything that lets an agent delete keys (`revoke_approval`, `delete_click_approval`)
comes first, under its own heading ("These can delete keys, without asking you"), and is not dimmed; the rest follow by
group.

The sign-in settings are described in detail in [agent-sign-in.md](agent-sign-in.md#settings). The approval modes:

- **`popup`**: the Keystand popup shows an Approve / Deny card; only a click on Approve lets it go ahead (as before).
- **`terminal`** (`mint_approval` only): the command asks the person at the terminal that runs it to type `yes`. Without
  a terminal (an agent, `--json`, MCP) the helper refuses before anything is clicked (`kind: needs-terminal`).
- **`trusted`**: no question. The event goes in the key's history and the command's output:
  `mint approved by setting (trusted)`, `revoke approved by setting (trusted_own)`.
- **`trusted_own`** (`revoke_approval`): keys Keystand made (created by Keystand, value known, pinned to their row at
  creation `EXACT` or at revoke time `STRONG` via label plus key suffix) are revoked without a popup; a key Keystand
  didn't make still needs the click. `trusted` covers those too, including a `discovered` row (a key Keystand didn't
  make) pinned by the site's own id **and unused for 30+ days** (D30). A discovered key the site shows used in the last
  30 days, or doesn't date, is never covered by a standing setting: see "Keys Keystand didn't make" below.
- **`consent any`**: a sign-up may accept a consent screen that asks for more than basic identity; recorded as
  `consent accepted (broad, consent=any) <site> <provider>`.

What a setting changes is only **who consents**. Every other check runs exactly as before: the revoke's row identity
checks, a single matching row, the confirm-dialog checks, the never-click-a-mint-twice rule, the recipe's own domains,
the injection check. A session that saw a page hiding instructions to an AI agent always asks in the popup, whatever the
settings say.

## Rules (both builds, tested)

- **Loosening needs a human at a real terminal** who types `yes`: refused when stdin or stdout isn't a TTY, or with
  `--json`; no flag bypasses it. Loosening = a mode later in its list, off -> on, adding a provider, or removing a
  profile's own stricter value. **Tightening works anywhere**, so agents may tighten.
- **Per Chrome profile**: `settings set <name> <value> --profile EMAIL` writes `profilePolicy`; a profile's values
  replace the global ones for jobs that profile runs (looser or tighter).
- **Projects only tighten**: `.keystand.json` `{"policy": {"mint_approval": "popup"}}` makes this project stricter; a
  looser value there is ignored (and shown as ignored).
- **No environment variable loosens** anything; none is read, except that `KEYSTAND_TELEMETRY=0` and `DO_NOT_TRACK=1`
  turn `anonymous_telemetry` off (they can't turn it on).
- **`anonymous_telemetry` is per machine**: global config and a project's `.keystand.json` (off only); `--profile` and
  `profilePolicy` refuse it. On by default, so turning it off is tightening (anyone may) and turning it on is loosening
  (a human at a terminal).
- **`default_profile` is a choice of account, not an approval.** `settings set default_profile <email|folder>` (a
  profile Keystand knows; `--force-unknown-profile` at a terminal otherwise) makes commands that name no `--profile` run
  there when more than one profile is connected. Order: explicit `--profile` > the site's own `profiles set` pin >
  `default_profile` > the one connected profile > stop and ask (`needs_human`). A default that isn't connected stops
  with kind `default-not-connected`, never another profile. The same value picks the Playwright pairing (`get`) when
  several are paired. It loosens no approval (each profile keeps its own settings, every row and domain check still
  runs), but it decides which logged-in account an unattended agent acts in, so **setting or changing it needs a human
  at a terminal typing `yes`** (refused with `--json`, without a TTY, or from an agent); clearing it
  (`settings unset default_profile`) is back to "ask which" and works anywhere.
- **Keys Keystand didn't make** (rows `keystand discover` recorded; decided by the maintainer 2026-12-17). The row must
  still be pinned by the site's own key id (a name alone never revokes one), exactly one row matches, and every
  row-identity check runs. What changed is the 30-day rule. Unused 30+ days (or never used): a popup click, or
  `revoke_approval trusted`, as before. Used in the last 30 days, or the site says nothing about use: a **warning, not a
  refusal**, answered only by a person's explicit yes for that one key: the popup card (it shows the key's name, the
  mask as the site shows it, the last-used date and "this key was used N days ago; apps using it will stop working"), or
  a typed yes at a real terminal in the CLI (never `--json`, never an agent, never MCP). `revoke_approval trusted` does
  **not** cover that case (standing trust still needs the 30 days), and `trusted_own` never covers a key Keystand didn't
  make. `keystand revoke --site <site> --discovered` walks the list ([cli.md](cli.md)).
- **Computed at hand-out**: the helper computes the effective value when the approval is needed, for the Chrome profile
  the job is routed to and the project it was made for; a job pulled by an unknown profile gets the strictest value
  across all profiles. A broken config, or a job without a policy, gets the strictest: `popup` everywhere, sign-in off. A missing config file is not broken: it reads as the bare install.

## Trust agents in one go

```
$ keystand settings set --all trusted-defaults
For every Chrome profile without its own value: sign_up = on: Keystand may create an account ...
For every Chrome profile without its own value: mint_approval = trusted: an agent may create keys without asking ...
...
Type yes to allow all of these: yes
```

`trusted-defaults` (also `--all trusted`, the same set) turns on `sign_in`, `sign_up`, `accept_terms`, `email_codes`,
`magic_links`, and sets `mint_approval trusted`, `revoke_approval trusted_own` (only keys Keystand made; `trusted`, any
key, is its own yes), `delete_click_approval trusted`, `site_approval trusted`, `trusted_clicks chooser`,
`sso_popups on`. During the debug stage `trusted-defaults` collects every new permission (a test enforces it). It does
not set `consent any` or `recipe_review trusted`; set those one by one if you want them. Add `--profile EMAIL` for one
profile.

## Hard limits (never settings)

These are not settings, and no setting, flag or project file changes them:

- **CAPTCHAs** are never solved or bypassed: they exist to ask for a person, and the site's terms usually forbid it.
- **Passwords** are never typed, read or stored. Keystand clicks a password Chrome already filled; that is all.
- **Payment details and paid plans**: never entered or accepted. Money is the human's decision every time.
- **The agent never sees a key value**: the core promise. No output, setting or approval reveals one.

Logins that need a phone, passkey or authenticator code also stay with the human: there is nothing to automate safely.

## Agents

An agent should read `keystand settings --json` instead of assuming. With `mint_approval` `trusted` it may create keys
(`keystand get`, `--new`, a first key for a site) without asking the user first; with `popup` or `terminal` it asks the
user before creating a key, as before. With `revoke_approval` `trusted_own` it may revoke keys Keystand made without
asking; anything else still goes to the user. `keystand get` itself has no popup: the rule for it is the agent's
(skills/keystand/SKILL.md).
