# Anonymous telemetry

The `keystand` command-line tool sends a few anonymous usage events, so we can see which sites and steps break and
fix them first. It is on by default and off with one command. The Chrome extension sends nothing anywhere but the
helper on your computer. The helper (`keystand serve`) sends nothing.

## Turn it off

```sh
keystand settings set anonymous_telemetry off
```

Or set `KEYSTAND_TELEMETRY=0` or `DO_NOT_TRACK=1` in your environment. A project can turn it off for itself with
`"policy": {"anonymous_telemetry": false}` in its `.keystand.json`. Turning it off drops anything still queued.

Anyone (you, a script, an agent) can turn it off. Turning it back on is a loosening setting like the others in
`keystand settings`: only a person at a real terminal, typing `yes`, can do it (`keystand settings set
anonymous_telemetry on`). An environment variable or a project file can only turn it off.

`keystand telemetry status` says whether it is on and why. `keystand telemetry show` prints every queued event and
the exact JSON the next batch would send.

The first command that records anything prints this once, to stderr (never into `--json` output):

> Keystand sends anonymous usage events once a day (command, official site name, outcome, kinds of page seen, timings;
> no keys, accounts, URLs, IP or any ID). See exactly what: keystand telemetry show. Turn off: keystand settings set
> anonymous_telemetry off

Nothing is sent on the day of that notice: the first batch goes out the first time Keystand runs a day later, so there
is a full day to turn it off first.

## What is sent

One event per command run, for these commands only: get, revoke, rotate, signin, sync, init, up, doctor, list, check,
import, copy, learn, heal, match, resolve, forget, discover, link, track, replace, identify, adopt, facts, label,
perms, where, stores, profiles, info, pair, session, readkey, save, feed, recipe, cloudflare, ledger. Nothing for
`serve`, `mcp`, `settings`, `telemetry` or the drive commands.

| Field | What | Values |
|---|---|---|
| `ts` | the day it ran, UTC (never the hour: hours would show one install's working hours, a hint of its time zone) | `2026-12-07` |
| `action` | the command name (never its arguments) | the list above |
| `step` | how it ended up | `reuse`, `adopt`, `mint`, `deliver`, `check`, `revoke`, `rotate`, `sync`, `signin`, `import`, `copy`, `none`, or null |
| `outcome` | the result | `ok`, `needs_human`, `partial`, `error` |
| `kind` | Keystand's fixed error code, never an error message. A get, revoke or rotate that ended `needs_human` or `error` always has one | e.g. `needs-login`, `step-failed`, `locked`, `helper-down`, `needs-approval`, `label-taken`; any other code is `other`; or null |
| `site` | the site's name, only when it is in the official library (the sites in `sites/registry.json` built into Keystand, plus the verified recipe feed) | e.g. `openai`; any other site, such as a recipe you taught Keystand for an internal tool, is `other`; or null |
| `store` | the store **type** a key went to | e.g. `keychain`, `op`, `env`, `doppler`; never a vault, item, project or path; or null |
| `duration` | how long the command took | `<10s`, `10-60s`, `>60s` |
| `version` | the Keystand release, without any pre-release or build tag (a custom tag could name a company) | `2.0.0` (a `2.0.0-phase4` build sends `2.0.0`) |
| `os` | the operating system | `macos`, `linux`, `windows` |
| `browser` | the browser the paired extension runs in | `chrome`, `edge`, `other`, `none` (Brave and Arc report Chrome's user agent, so they show as `chrome`) |
| `install_age` | days since Keystand first recorded an event on this machine, as a bucket | `0`, `1-7`, `8-30`, `30+` |
| `first_key` | true only on the event where the first key ever is created and delivered on this machine | `true`, `false` |
| `pages` | the kinds of page a browser run passed through, in order (at most 20; a repeat of the previous kind isn't added again); empty for commands with no browser run | a list of: `login`, `signup`, `password-form`, `email-code-form`, `code-boxes`, `magic-link-sent`, `provider-chooser`, `provider-consent`, `provider-login`, `provider-passkey`, `provider-2fa`, `passkey`, `2fa`, `captcha`, `terms`, `cookie-banner`, `paywall`, `reauth`, `keys-page`, `create-dialog`, `key-revealed`, `revoke-dialog`, `popup-opened`, `popup-blocked`, `popup-adopted`, `popup-closed`, `signed-in`, `off-domain`, `page-error`, `unknown` |
| `route` | how the run signed in, if it had to | `sso-google`, `sso-github`, `sso-microsoft`, `sso-other`, `email-code`, `magic-link`, `autofill`, `none`, or null |
| `stop` | why the sign-in routine stopped (its fixed reason, as in the key's history) | e.g. `captcha`, `passkey`, `phone`, `chooser-several`, `no-code`, `popup-blocked`, `policy` (the full list is `STOPS` in the schema); or null |
| `t_run` | how long the command took, finer | `<1s`, `1-3s`, `3-10s`, `10-30s`, `30-120s`, `>120s` |
| `t_signin` | from the first sign-in page to signed in | the same buckets, or null |
| `t_mail` | waiting for an emailed code or sign-in link | the same buckets, or null |
| `t_human` | waiting for you (to sign in, or to confirm your password) | the same buckets, or null |
| `steps` | steps the browser run took (recipe steps and sign-in pages acted on) | a whole number 0 to 40 (more is recorded as 40), or null |
| `retries` | repeats in that run (a click tried again, a provider page pressed again) | a whole number 0 to 10 (more is recorded as 10), or null |
| `failed_step` | the recipe step a get, revoke or rotate that didn't go through stopped at, when the run said | a whole number 0 to 40 (more is recorded as 40), or null |
| `account` | what a `get` or `signin` did about the site account, when the run could tell (also when it failed) | `signed_up`, `signed_in`, `already_in`, or null |
| `test` | true only on a maintainer's machine, one where the dev test log `~/.keystand/devlog.jsonl` exists, so our own test runs can be left out of the numbers | `true`, `false` (null in events from before 1.0.17) |

`account` comes from the Playwright runner's own word for the run (the one in the key's history), or, with the Keystand
extension, from the run's page kinds. The run details (`pages` to `retries`) come from browser runs: `get` (when it creates a key), `revoke` (on the site)
and `signin`. The extension picks each page's kind from a fixed list while it works (what the sign-in routine found
on the page, plus two yes/no checks: is it a sign-up page, is the code split over one box per digit), and hands the
words, milliseconds and counts to the helper on `127.0.0.1` with the job's answer; the helper turns the times into
buckets and checks every value against the lists above; the CLI checks them again before it queues the event, and
takes them off the helper's answer before printing anything. No URL, title, page text, label, account or key is
ever part of them.

Never sent: your IP address (the server doesn't read or store it), any install, user, machine, batch or per-command
id, keys or any part of one, accounts, emails, URLs, hostnames, the name of a site that isn't in the official library,
file paths, page text or titles, labels, Chrome profiles (`--profile`), command arguments, environment variable names,
vault or item names, error messages, a version's pre-release or build tag, any time finer than the day. Every field is
checked against these lists before an event is queued, again before a batch is sent, and again by the server, which
drops any field it doesn't know and any run detail outside its list, and rejects the whole batch if any other field
doesn't fit.

An example batch, exactly as sent:

```json
{"schema":"keystand.telemetry/1","events":[{"ts":"2026-12-07","action":"get","step":"mint","outcome":"ok","kind":null,"site":"openai","store":"keychain","duration":"10-60s","version":"2.0.0","os":"macos","browser":"chrome","install_age":"0","first_key":true,"pages":["login","provider-chooser","signed-in","keys-page","create-dialog","key-revealed"],"route":"sso-google","stop":null,"t_run":"30-120s","t_signin":"3-10s","t_mail":null,"t_human":null,"steps":9,"retries":0,"failed_step":null,"account":"signed_in","test":false},{"ts":"2026-12-07","action":"get","step":null,"outcome":"needs_human","kind":"needs-login","site":"other","store":null,"duration":">60s","version":"2.0.0","os":"macos","browser":"chrome","install_age":"0","first_key":false,"pages":["login","email-code-form","captcha"],"route":"email-code","stop":"captcha","t_run":">120s","t_signin":null,"t_mail":"10-30s","t_human":">120s","steps":3,"retries":0,"failed_step":2,"account":null,"test":false},{"ts":"2026-12-07","action":"list","step":null,"outcome":"ok","kind":null,"site":null,"store":null,"duration":"<10s","version":"2.0.0","os":"macos","browser":"chrome","install_age":"0","first_key":false,"pages":[],"route":null,"stop":null,"t_run":"<1s","t_signin":null,"t_mail":null,"t_human":null,"steps":null,"retries":null,"failed_step":null,"account":null,"test":false}]}
```

## How it is sent

- Events wait in `~/.keystand/telemetry.json` (readable only by you). That file also holds the date Keystand first
  recorded an event there, used only to compute `install_age` locally; the date itself is never sent.
- At most once a day (the first time a day after the first event), the queue goes out in one HTTPS POST to
  `https://telemetry.keystand.dev/v1/events` with the user agent `keystand` (no version, nothing else). The address is built into
  Keystand; no setting or environment variable changes it.
- It is fire-and-forget: a two-second timeout, no retry. If it fails, that batch is dropped. It never slows down or
  fails a command. If more than 200 events pile up, the queue is dropped.
- The compiled `keystand` binary may reach `telemetry.keystand.dev` only because it is in its baked network
  permissions (`keystand permissions` lists them).

## The server

The receiver is a small Cloudflare Worker, and its source is in this repository:
[telemetry/worker/src/receiver.ts](../telemetry/worker/src/receiver.ts) (the entry point `src/index.ts` only exports
its handlers), with the shared field rules in [src/core/telemetry_schema.ts](../src/core/telemetry_schema.ts) and the
table in [telemetry/worker/migrations/](../telemetry/worker/migrations/) (`0001_init.sql`, `0002_run_details.sql` for
the run details, `0003_anonymous.sql`, which removed the per-command id and the hour and made row ids random,
`0004_get_health.sql` for `failed_step`, `account` and `test`).

- It accepts only `POST /v1/events`, at most 256 KB and 500 events per batch. Everything else gets 404.
- It drops every field it doesn't know (in the batch or an event) without storing it, and sets a run detail that is
  missing (an older client) or outside its list to empty; an older client's hour becomes its day, its version tag is
  cut off, and a site that isn't in the official library becomes `other`. Any other field that doesn't fit rejects
  the whole batch.
- It reads no header except `Content-Type` and `Content-Length`: never the IP address, the country, network or data
  centre Cloudflare attaches to a request, or the user agent. Cloudflare, which runs it, sees the IP to deliver the
  request and to apply a per-IP rate limit at its edge, as for any website it hosts. The Worker writes no logs: it
  never prints, has no analytics binding, and its request logs, Logpush and observability are off. We never attach a
  live log stream (`wrangler tail`) to it, because one would show request headers.
- It stores each event as one row with the day it arrived, plus one row per batch (the day, version, OS and install
  age bucket) so we can count daily active installs without any id. Row ids are random, so nothing in a row or in the
  order of rows says when within the day it arrived or which rows came in together, and nothing can be lined up with
  any log by sequence.
- A daily job deletes everything older than **180 days**.

### How anonymous it is

- **Nothing joins days.** An install sends at most one batch a day, and no field is shared across batches: there is
  no install, run or batch id, and the install's first day is kept only on your computer. `install_age` is one of four
  wide buckets.
- **Within one day** the events of a batch arrive together, so the server can tell they came from one computer that
  day while it is receiving them; it doesn't keep anything that ties them together afterwards (no batch id, random row
  ids). Of the timestamps, only days are kept.
- **Small groups.** While few people use Keystand, a rare combination (say Windows, Edge and an older version) could
  be the only one of its kind on a given day. That can tell us "one install on Windows had trouble with this site",
  never who: there is no name, account, address, IP or machine id to tie it to. We look only at totals and trends.
- These numbers are anonymous signals. Anyone could send a well-formed batch, and nothing can tell a real install from
  a fake one, so we read them as trends, watch for bursts from one version or OS, and never treat them as exact counts.

### Try it locally, read the numbers

- `deno run -A tools/telemetry_local_e2e.ts` runs the whole path on your computer: the Worker under
  `wrangler dev --local` with a throwaway local D1 (migrations applied), Keystand's own telemetry code sending real
  batches to it through a test-only transport (the built-in address is never changed), then checks that the stored
  rows hold exactly the fields above, that a bad batch is refused and unknown fields are dropped, and that the 180-day
  purge works. Needs Node (`npx` fetches wrangler); it deploys nothing and never touches the real database.
- `deno run -A tools/telemetry_report.ts` prints the basic totals (daily active installs, outcomes per site, failure
  kinds per site, the top sign-in stop reasons) from the local D1; `--remote` reads the deployed one, only when asked.
  It runs SELECTs only. `tools/telemetry_query.sh` has more saved queries (remote).

## Questions

Open an issue at github.com/keystandhq/keystand. The privacy policy is at [legal/privacy.md](../legal/privacy.md).
