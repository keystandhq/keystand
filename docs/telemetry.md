# Anonymous telemetry

The `keystand` command-line tool sends one small anonymous event when a command finishes, so we know right away when a
site or a step breaks and can fix it. It is on by default and off with one command. The Chrome extension sends nothing
anywhere but your own computer. The background service (`keystand serve`) sends no events; it fetches the signed recipe
feed about hourly.

Two things are separate from telemetry and don't turn off with it: **we count which recipes are requested**
([Recipe requests](#recipe-requests)) and **we keep what you search for**
([What people search for](#what-people-search-for)). Neither comes with an IP address or any id.

## Turn it off

```sh
keystand settings set anonymous_telemetry off
```

Or set `KEYSTAND_TELEMETRY=0` or `DO_NOT_TRACK=1` in your environment. A project can turn it off for itself with
`"policy": {"anonymous_telemetry": false}` in its `.keystand.json`. Off means no usage event is recorded or sent. It
doesn't stop [recipe requests](#recipe-requests) or [search terms](#what-people-search-for).

It is also off, with nothing recorded, written or sent, when Keystand's folder is inside the system temp folder (`/tmp`,
`/var/tmp`, macOS's `/var/folders`, `/dev/shm`, Windows' `AppData\Local\Temp`): that is a throwaway home a test or a
scratch run made, never a person's install. Our own test scripts (`tools/test_quick.sh`, `tools/test_release.sh`,
`tools/test_full.sh`, `tools/test.ts`, `tools/test_smoke.ts`, `deno task test-pw` and `test:serial`) also set
`DO_NOT_TRACK=1` and `KEYSTAND_TELEMETRY=0` for every test process and every CLI it starts.

Anyone (you, a script, an agent) can turn it off. Turning it back on is a loosening setting like the others in
`keystand settings`: only a person at a real terminal, typing `yes`, can do it
(`keystand settings set
anonymous_telemetry on`). An environment variable or a project file can only turn it off.

`keystand telemetry status` says whether it is on and why. `keystand telemetry show` prints the exact JSON the last
command sent.

The first command that records anything prints this once, to stderr (never into `--json` output), before it does
anything else:

> Keystand sends an anonymous usage event when a command finishes (command name, official site name, outcome, kinds of
> page seen, timings; no keys, accounts, URLs, IP or any ID). See exactly what: keystand telemetry show. Turn off:
> keystand settings set anonymous_telemetry off. Separately, we count which recipes are requested, even with telemetry
> off, and we keep what you search for (no IP or ID with either).

No event is sent before that notice has been shown. With telemetry off, or if you were shown an older notice, your next
`get`, `tour` or `search` prints the last sentence of it once, before anything is sent.

## What is sent

One event per command run, for these commands only: get, revoke, rotate, signin, sync, init, up, doctor, list, check,
import, copy, learn, heal, match, resolve, forget, discover, link, track, replace, identify, adopt, facts, label, perms,
where, stores, profiles, info, pair, session, readkey, save, feed, recipe, cloudflare, ledger, add, plan, dry-run,
terms, setup, tour, consent, update, settings, start, stop, autostart, teardown, sites, recipes, unstick, search.
Nothing for `serve`, `mcp`, `telemetry`, help, or the commands that drive a browser tab for an agent (`open`, `click`,
`fill` and the like).

The event goes out however the command ends. One that crashes has the code `exception`, one that waited too long has
`timeout`, and one you stopped with Ctrl-C, or backed out of by saying no to the consent question, has `cancelled`.

| Field         | What                                                                                                                                                                                                                                                          | Values                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ts`          | the day it ran, UTC (never the hour: hours would show one install's working hours, a hint of its time zone)                                                                                                                                                   | `2026-12-07`                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `action`      | the command name (never its arguments)                                                                                                                                                                                                                        | the list above                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `step`        | how it ended up                                                                                                                                                                                                                                               | `reuse`, `adopt`, `mint`, `deliver`, `check`, `revoke`, `rotate`, `sync`, `signin`, `import`, `copy`, `none`, or null                                                                                                                                                                                                                                                                                                                                            |
| `outcome`     | the result                                                                                                                                                                                                                                                    | `ok`, `needs_human`, `partial`, `error`                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `kind`        | Keystand's fixed error code, never an error message. A get, revoke or rotate that ended `needs_human` or `error` always has one                                                                                                                               | e.g. `needs-login`, `step-failed`, `locked`, `helper-down`, `needs-approval`, `label-taken`, `consent`, `not-paired`; any other code is `other`; or null                                                                                                                                                                                                                                                                                                         |
| `site`        | the site's name, only when it is in the official library (the sites in `sites/registry.json` built into Keystand, plus the verified recipe feed)                                                                                                              | e.g. `openai`; any other site, such as a recipe you taught Keystand for an internal tool, is `other`; or null                                                                                                                                                                                                                                                                                                                                                    |
| `store`       | the store **type** a key went to                                                                                                                                                                                                                              | e.g. `keychain`, `op`, `env`, `doppler`; never a vault, item, project or path; or null                                                                                                                                                                                                                                                                                                                                                                           |
| `duration`    | how long the command took                                                                                                                                                                                                                                     | `<10s`, `10-60s`, `>60s`                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `version`     | the Keystand release, without any pre-release or build tag (a custom tag could name a company)                                                                                                                                                                | `2.0.0` (a `2.0.0-phase4` build sends `2.0.0`)                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `os`          | the operating system                                                                                                                                                                                                                                          | `macos`, `linux`, `windows`                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `browser`     | the browser the paired extension runs in                                                                                                                                                                                                                      | `chrome`, `edge`, `other`, `none` (Brave and Arc report Chrome's user agent, so they show as `chrome`)                                                                                                                                                                                                                                                                                                                                                           |
| `install_age` | days since Keystand first recorded an event on this machine, as a bucket                                                                                                                                                                                      | `0`, `1-7`, `8-30`, `30+`                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `first_key`   | true only on the event where the first key ever is created and delivered on this machine                                                                                                                                                                      | `true`, `false`                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `pages`       | the kinds of page a browser run passed through, in order (at most 20; a repeat of the previous kind isn't added again); empty for commands with no browser run                                                                                                | a list of: `login`, `signup`, `password-form`, `email-code-form`, `code-boxes`, `magic-link-sent`, `provider-chooser`, `provider-consent`, `provider-login`, `provider-passkey`, `provider-2fa`, `passkey`, `2fa`, `captcha`, `terms`, `cookie-banner`, `paywall`, `reauth`, `keys-page`, `create-dialog`, `key-revealed`, `revoke-dialog`, `popup-opened`, `popup-blocked`, `popup-adopted`, `popup-closed`, `signed-in`, `off-domain`, `page-error`, `unknown` |
| `route`       | how the run signed in, if it had to                                                                                                                                                                                                                           | `sso-google`, `sso-github`, `sso-microsoft`, `sso-other`, `email-code`, `magic-link`, `autofill`, `none`, or null                                                                                                                                                                                                                                                                                                                                                |
| `stop`        | why the sign-in routine stopped (its fixed reason, as in the key's history)                                                                                                                                                                                   | e.g. `captcha`, `passkey`, `phone`, `chooser-several`, `no-code`, `popup-blocked`, `policy` (the full list is `STOPS` in the schema); or null                                                                                                                                                                                                                                                                                                                    |
| `t_run`       | how long the command took, finer                                                                                                                                                                                                                              | `<1s`, `1-3s`, `3-10s`, `10-30s`, `30-120s`, `>120s`                                                                                                                                                                                                                                                                                                                                                                                                             |
| `t_signin`    | from the first sign-in page to signed in                                                                                                                                                                                                                      | the same buckets, or null                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `t_mail`      | waiting for an emailed code or sign-in link                                                                                                                                                                                                                   | the same buckets, or null                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `t_human`     | waiting for you (to sign in, or to confirm your password)                                                                                                                                                                                                     | the same buckets, or null                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `steps`       | steps the browser run took (recipe steps and sign-in pages acted on)                                                                                                                                                                                          | a whole number 0 to 40 (more is recorded as 40), or null                                                                                                                                                                                                                                                                                                                                                                                                         |
| `retries`     | repeats in that run (a click tried again, a provider page pressed again)                                                                                                                                                                                      | a whole number 0 to 10 (more is recorded as 10), or null                                                                                                                                                                                                                                                                                                                                                                                                         |
| `failed_step` | the recipe step a get, revoke or rotate that didn't go through stopped at, when the run said                                                                                                                                                                  | a whole number 0 to 40 (more is recorded as 40), or null                                                                                                                                                                                                                                                                                                                                                                                                         |
| `account`     | what a `get` or `signin` did about the site account, when the run could tell (also when it failed)                                                                                                                                                            | `signed_up`, `signed_in`, `already_in`, or null                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `test`        | true only on a maintainer's machine, one where the dev test log `~/.keystand/devlog.jsonl` exists, so our own test runs can be left out of the numbers                                                                                                        | `true`, `false` (null in events from before 1.0.17)                                                                                                                                                                                                                                                                                                                                                                                                              |
| `recipe`      | for a `get`, `revoke` or `rotate` on an official site: the day that site's official recipe was last tested, so we can tell whether a fix worked                                                                                                               | `2026-12-05`; null for your own recipes, other commands, or when unknown                                                                                                                                                                                                                                                                                                                                                                                         |
| `first`       | for a `get`, `revoke` or `rotate`: true if this is the first time today that site failed on this computer (failures of the page itself and other failures are counted apart), so one person retrying doesn't look like an outage. Worked out on your computer | `true`, `false`; null for other commands                                                                                                                                                                                                                                                                                                                                                                                                                         |

`account` comes from the Playwright runner's own word for the run (the one in the key's history), or, with the Keystand
extension, from the run's page kinds. The run details (`pages` to `retries`) come from browser runs: `get` (when it
creates a key), `revoke` (on the site) and `signin`. The extension picks each page's kind from a fixed list while it
works (what the sign-in routine found on the page, plus two yes/no checks: is it a sign-up page, is the code split over
one box per digit), and hands the words, milliseconds and counts to the helper on `127.0.0.1` with the job's answer; the
helper turns the times into buckets and checks every value against the lists above; the CLI checks them again before it
queues the event, and takes them off the helper's answer before printing anything. No URL, title, page text, label,
account or key is ever part of them.

Never sent: your IP address (the server doesn't read or store it), any install, user, machine, batch or per-command id,
keys or any part of one, accounts, emails, URLs, hostnames, the name of a site that isn't in the official library, file
paths, page text or titles, labels, Chrome profiles (`--profile`), command arguments, environment variable names, vault
or item names, error messages, a version's pre-release or build tag, any time finer than the day. Every field is checked
against these lists before an event is sent, and again by the server, which drops any field it doesn't know and any run
detail outside its list, and rejects the whole batch if any other field doesn't fit.

An example, exactly as sent:

```json
{
  "schema": "keystand.telemetry/1",
  "events": [
    {
      "ts": "2026-12-07",
      "action": "get",
      "step": "mint",
      "outcome": "ok",
      "kind": null,
      "site": "openai",
      "store": "keychain",
      "duration": "10-60s",
      "version": "2.0.0",
      "os": "macos",
      "browser": "chrome",
      "install_age": "0",
      "first_key": true,
      "pages": ["login", "provider-chooser", "signed-in", "keys-page", "create-dialog", "key-revealed"],
      "route": "sso-google",
      "stop": null,
      "t_run": "30-120s",
      "t_signin": "3-10s",
      "t_mail": null,
      "t_human": null,
      "steps": 9,
      "retries": 0,
      "failed_step": null,
      "account": "signed_in",
      "test": false,
      "recipe": "2026-12-05",
      "first": false
    }
  ]
}
```

## How it is sent

- When a command finishes, after it has printed its result, its event goes in one HTTPS POST to
  `https://telemetry.keystand.dev/v1/events` (the first one of the day) or `.../v1/events/now` (the rest; the server
  counts the first as one active install for the day), with the user agent `keystand` (no version, nothing else). The
  addresses are built into Keystand; no setting or environment variable changes them.
- It is fire-and-forget: at most about a second (half a second after a Ctrl-C), no retry. If it fails, that event is
  dropped. It never fails a command or changes its exit code.
- `~/.keystand/telemetry.json` (readable only by you) holds what this takes: the date Keystand first ran here (used only
  for `install_age`), which sites already failed today (for `first`) and the last event sent (for
  `keystand telemetry show`). None of it is sent except as the fields above.
- The compiled `keystand` binary may reach `telemetry.keystand.dev` only because it is in its baked network permissions
  (`keystand permissions` lists them).

## The server

The receiver is a small Cloudflare Worker, and its source is in this repository:
[telemetry/worker/src/receiver.ts](../telemetry/worker/src/receiver.ts) (the entry point `src/index.ts` only exports its
handlers), with the shared field rules in [src/core/telemetry_schema.ts](../src/core/telemetry_schema.ts) and the table
in [telemetry/worker/migrations/](../telemetry/worker/migrations/) (`0001_init.sql`, `0002_run_details.sql` for the run
details, `0003_anonymous.sql`, which removed the per-command id and the hour and made row ids random,
`0004_get_health.sql` for `failed_step`, `account` and `test`, `0005_status.sql` for `recipe`, `first`, the status page
and the search counts, `0006_batches_test.sql` for `test` on the daily install row).

- It accepts events on `POST /v1/events` and `POST /v1/events/now`, at most 256 KB and 500 events per batch, a search
  count on `POST /v1/search`, and answers `GET /v1/status`. Everything else gets 404.
- It drops every field it doesn't know (in the batch or an event) without storing it, and sets a run detail that is
  missing (an older client) or outside its list to empty; an older client's hour becomes its day, its version tag is cut
  off, and a site that isn't in the official library becomes `other`. Any other field that doesn't fit rejects the whole
  batch.
- It reads no header except `Content-Type` and `Content-Length`: never the IP address, the country, network or data
  centre Cloudflare attaches to a request, or the user agent. Cloudflare, which runs it, sees the IP to deliver the
  request and to apply a per-IP rate limit at its edge, as for any website it hosts. The Worker writes no logs: it never
  prints, has no analytics binding, and its request logs, Logpush and observability are off. We never attach a live log
  stream (`wrangler tail`) to it, because one would show request headers.
- It stores each event as one row with the day it arrived. A `get`, `revoke` or `rotate` also keeps the **hour** it
  arrived, which the status page needs to say "in the last 24 hours"; the daily job erases that hour after 48 hours.
  Because events arrive as commands finish, that hour is about when the command ran. An install's first send of the day
  also adds one row (the day, version, OS, install age bucket and `test`, all copied from the batch's last event; no new
  field is sent) so we can count daily active installs, without maintainers' machines, and without any id. Row ids are
  random, so nothing in a row or in the order of rows says which rows came from the same computer.
- A daily job deletes everything older than **180 days**.

### How anonymous it is

- **Nothing joins two events.** There is no install, run or batch id, rows have random ids, and the install's first day
  is kept only on your computer. `install_age` is one of four wide buckets.
- **While a request is arriving** Cloudflare sees the IP address it comes from, as for any website, and could tell that
  two requests came from the same address. We don't read or keep the address.
- **Small groups.** While few people use Keystand, a rare combination (say Windows, Edge and an older version) could be
  the only one of its kind on a given day. That can tell us "one install on Windows had trouble with this site", never
  who: there is no name, account, address, IP or machine id to tie it to. We look only at totals and trends.
- These numbers are anonymous signals. Anyone could send a well-formed batch, and nothing can tell a real install from a
  fake one, so we read them as trends, watch for bursts from one version or OS, and never treat them as exact counts.

## The status page

[keystand.dev/status/](https://keystand.dev/status/) shows whether Keystand is working on each site. It reads
`GET https://telemetry.keystand.dev/v1/status` ([telemetry/worker/src/status.ts](../telemetry/worker/src/status.ts)),
which is public, cached for five minutes and returns aggregates only, over the last 24 hours:

- **What counts.** A success is a `get`, `revoke` or `rotate` that did something on the site (a reused key proves
  nothing). A failure is the day's first from a computer (`first`) whose code says the page didn't match the recipe
  (`PAGE_FAULT_KINDS` in the schema, such as `step-failed` or `selector-miss`). A sign-in, a CAPTCHA, a phone code, an
  approval, a locked store, a crash or a Ctrl-C never counts against a site. Maintainers' machines (`test`) never count.
- **States.** `broken`: at least 3 first failures and fewer than half of the counted runs worked. `working`: at least 5
  counted runs, at least 3 of them successes, and at least half worked. Anything else is `quiet`: too little to say.
- **Small numbers stay hidden.** A site with fewer than 5 counted runs is not in the answer at all unless it is broken,
  and then without counts. Counts are ranges (`0-2`, `3-9`, `10-24`, `25-99`, `100+`), never numbers.
- **Never fake green.** The answer says when it was made and whether any run arrived in the window at all. The page says
  so when the data is missing, old or unreachable.
- **These are anonymous signals.** Anyone can post a well-formed event, so someone determined could make a site look
  broken or fine. The thresholds, the edge rate limit and the override below are the answer to that.

### Overriding a site (maintainer)

There is no endpoint for this. The maintainer writes one row to D1, and it stops applying at `until` (UTC):

```sh
cd telemetry/worker
# mark a site broken (or 'working') until a time
npx -y wrangler@4 d1 execute keystand_telemetry --remote -c wrangler.local.toml --command \
  "INSERT OR REPLACE INTO status_overrides VALUES ('openai', 'broken', '2026-12-20T09:00')"
# back to automatic
npx -y wrangler@4 d1 execute keystand_telemetry --remote -c wrangler.local.toml --command \
  "DELETE FROM status_overrides WHERE site = 'openai'"
```

It shows within five minutes (the cache).

### Not built yet

Scheduled canary checks (run `get` up to the create click on each site every night and feed the result in) and alerting
(mail or a message when a site turns `broken`).

## Recipe requests

At the start of every `keystand get` for a site in the official library, the CLI sends
`POST https://telemetry.keystand.dev/v1/latest` with `{"command": "get", "site": "openai"}` and gets back
`{"version": 123}`, the newest recipe feed's version ([src/core/latest.ts](../src/core/latest.ts)). `keystand tour` asks
the same way, once, as `tour`; `keystand search` as `search` (with its term, below).

- It asks even when the recipe is cached, and with `anonymous_telemetry off`: it is a request for something (is my
  recipe current?), and the server counts it.
- If the version is newer than the one on this computer, the CLI pulls the feed through the ordinary signed path
  (signature, anti-rollback, block list) before the run starts. Recipe content never comes from this server.
- It waits at most a second for the answer (and at most five for a pull). A server that is down or slow changes nothing:
  the command carries on with the cached recipe and says nothing.
- Your own recipe for a site, and any site that isn't in the official library, send nothing at all.
- The server keeps one number per day, command and site (`recipe_requests`), for 180 days (`dry-run` is its own command,
  counted apart from `get`). It doesn't read or store the IP address or user agent, and there is no id.

The hourly feed check by `keystand serve` is unchanged.

## What people search for

We keep search terms, to see what people want that we don't have. A search on keystand.dev sends
`{"term": "speech to text", "target": "/get/deepgram/"}` to `POST /v1/search`: once, when a result is opened or the box
is left, never per keystroke, and not at all with Do Not Track or Global Privacy Control on. `keystand search` sends its
term with its recipe request, with the first official site it found or `no-result`.

- The term is lowercased, trimmed and cut at 80 characters.
- If it contains anything shaped like a key (the [patterns/](../patterns) catalog, key prefixes, long mixed tokens), an
  email address or a URL, the whole term is sent as `[redacted]`. The same check
  ([src/core/search_term.ts](../src/core/search_term.ts)) runs in the client before sending and in the Worker before
  storing. It is a filter, not a proof.
- The server keeps one number per day, source (web or cli), term and target (`search_terms`), for 180 days. No IP
  address, user agent or id with it.

## The website

- **Search.** See [What people search for](#what-people-search-for).
- **Installer downloads.** A separate small Worker ([telemetry/installs/](../telemetry/installs/src/index.ts)) sits in
  front of `keystand.dev/install.sh` and `/install.ps1` and adds one to that day's count for the file. It returns the
  file exactly as the site serves it, and if counting fails nothing changes. `HEAD` requests, partial downloads and
  opening the script in a browser tab don't count. No IP address, user agent or anything else about the request is
  stored. Counts are kept 180 days, like the search counts.
- **The recipe feed** (recipes.keystand.dev) is on GitHub Pages, so we see no requests to it today. The smallest way to
  count pulls: keep GitHub Pages as the origin and turn on Cloudflare's proxy for that one DNS record (SSL mode Full
  (strict), no caching rules that change `recipes.json` or `.sig`), then read requests for `/v1/recipes.json` per day in
  the zone's analytics. No code, nothing stored by us. The privacy policy's feed row would name Cloudflare first.

## Try it locally, read the numbers

- `deno run -A tools/telemetry_local_e2e.ts` runs the whole path on your computer: the Worker under
  `wrangler dev --local` with a throwaway local D1 (migrations applied), Keystand's own telemetry code sending real
  events to it through a test-only transport (the built-in address is never changed), then checks that the stored rows
  hold exactly the fields above, that a bad batch is refused and unknown fields are dropped, the status answer, an
  override, the search counts, and that the daily purge works. Needs Node (`npx` fetches wrangler); it deploys nothing
  and never touches the real database.
- `deno run -A tools/telemetry_report.ts` prints the basic totals (daily active installs, outcomes per site, failure
  kinds per site, the top sign-in stop reasons) from the local D1; `--remote` reads the deployed one, only when asked.
  It runs SELECTs only.

## Questions

Open an issue at github.com/keystandhq/keystand. The privacy policy is at [legal/privacy.md](../legal/privacy.md).
