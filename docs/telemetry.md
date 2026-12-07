# Anonymous telemetry

The `keystand` command-line tool sends a few anonymous usage events, so we can see which sites and steps break and
fix them first. It is on by default and off with one command. The Chrome extension sends nothing. The helper
(`keystand serve`) sends nothing. The legacy `keystand-py` sends nothing.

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

> Keystand sends anonymous usage events (command, site, outcome; no keys, accounts, IP or ID). See exactly what:
> keystand telemetry show. Turn off: keystand settings set anonymous_telemetry off

## What is sent

One event per command run, for these commands only: get, revoke, rotate, signin, sync, init, up, doctor, list, check,
import, copy, learn, heal, match, resolve, forget, discover, link, track, replace, identify, adopt, facts, label,
perms, where, stores, profiles, info, pair, session, readkey, save, feed, recipe, cloudflare, ledger. Nothing for
`serve`, `mcp`, `settings`, `telemetry` or the drive commands.

| Field | What | Values |
|---|---|---|
| `ts` | when, rounded down to the hour, UTC | `2026-12-07T13:00:00Z` |
| `action` | the command name (never its arguments) | the list above |
| `step` | how it ended up | `reuse`, `adopt`, `mint`, `deliver`, `check`, `revoke`, `rotate`, `sync`, `signin`, `import`, `copy`, `none`, or null |
| `outcome` | the result | `ok`, `needs_human`, `partial`, `error` |
| `kind` | Keystand's fixed error code, never an error message | e.g. `needs-login`, `step-failed`, `locked`, `helper-down`; any other code is `other`; or null |
| `site` | the recipe's site name | e.g. `openai`; a name that isn't plain (too long, too many digits, not a slug) is `other`; or null |
| `store` | the store **type** a key went to | e.g. `keychain`, `op`, `env`, `doppler`; never a vault, item, project or path; or null |
| `duration` | how long the command took | `<10s`, `10-60s`, `>60s` |
| `version` | the Keystand version | `2.0.0` |
| `os` | the operating system | `macos`, `linux`, `windows` |
| `browser` | the browser the paired extension runs in | `chrome`, `edge`, `other`, `none` (Brave and Arc report Chrome's user agent, so they show as `chrome`) |
| `run` | a random id made for this one command, never stored or reused | 16 hex characters |
| `install_age` | days since Keystand first recorded an event on this machine, as a bucket | `0`, `1-7`, `8-30`, `30+` |
| `first_key` | true only on the event where the first key ever is created and delivered on this machine | `true`, `false` |

Never sent: your IP address (the server doesn't read or store it), any install, user or machine id, keys or any part
of one, accounts, emails, URLs, file paths, page text, command arguments, environment variable names, vault or item
names, error messages. Every field is checked against these lists before an event is queued, again before a batch is
sent, and again by the server, which rejects the whole batch if any field doesn't fit.

An example batch, exactly as sent:

```json
{"schema":"keystand.telemetry/1","events":[{"ts":"2026-12-07T13:00:00Z","action":"get","step":"mint","outcome":"ok","kind":null,"site":"openai","store":"keychain","duration":"10-60s","version":"2.0.0","os":"macos","browser":"chrome","run":"9f2c4e1a7b3d5c60","install_age":"0","first_key":true},{"ts":"2026-12-07T14:00:00Z","action":"get","step":null,"outcome":"needs_human","kind":"needs-login","site":"anthropic","store":null,"duration":"<10s","version":"2.0.0","os":"macos","browser":"chrome","run":"04ab9e77c1d2f3e8","install_age":"0","first_key":false}]}
```

## How it is sent

- Events wait in `~/.keystand/telemetry.json` (readable only by you). That file also holds the date Keystand first
  recorded an event there, used only to compute `install_age` locally; the date itself is never sent.
- At most once a day (the first time a day after the first event), the queue goes out in one HTTPS POST to
  `https://telemetry.keystand.dev/v1/events` with the user agent `keystand/<version>`. The address is built into
  Keystand; no setting or environment variable changes it.
- It is fire-and-forget: a two-second timeout, no retry. If it fails, that batch is dropped. It never slows down or
  fails a command. If more than 200 events pile up, the queue is dropped.
- The compiled `keystand` binary may reach `telemetry.keystand.dev` only because it is in its baked network
  permissions (`keystand permissions` lists them).

## The server

The receiver is a small Cloudflare Worker, and its source is in this repository:
[telemetry/worker/src/index.ts](../telemetry/worker/src/index.ts), with the shared field rules in
[src/core/telemetry_schema.ts](../src/core/telemetry_schema.ts) and the table in
[telemetry/worker/migrations/0001_init.sql](../telemetry/worker/migrations/0001_init.sql).

- It accepts only `POST /v1/events`, at most 256 KB and 500 events per batch. Everything else gets 404.
- It reads no header except `Content-Type` and `Content-Length`. It never reads or stores the IP address. Cloudflare,
  which runs it, sees the IP to deliver the request and to apply a per-IP rate limit at its edge, as for any website
  it hosts; the Worker's request logs are off.
- It stores each event as one row with the day it arrived, plus one row per batch (the day, version, OS and install
  age bucket) so we can count daily active installs without any id.
- A daily job deletes everything older than **180 days**.

These numbers are anonymous signals. Anyone could send a well-formed batch, and nothing can tell a real install from a
fake one, so we read them as trends, watch for bursts from one version or OS, and never treat them as exact counts.

## Questions

Open an issue at github.com/indraneelk/keystand. The privacy policy is at [legal/privacy.md](../legal/privacy.md).
