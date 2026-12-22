# Keyrack security design and threat model (with pluggable stores)

> Historical record. Written while Keystand also had a Python build (`keystand-py`, `kgstores/`, helper on 8799), which
> was removed on 2026-12-08. Python file and command names below refer to that build; the Deno build in `src/` is the
> only one now.

> Written when the product was named Keyrack (renamed Keystand 2026-12-06): `keyrack` below is the Python helper/CLI now
> called `keystand-py`; `~/.keyrack` is today's `~/.keystand`, `KEYRACK_*` today's `KEYSTAND_*`.

Status: design proposal, 2026-12-04. Scope: `keyrack` helper/CLI, Chrome MV3 extension, recipes and feed, and the new
store layer (1Password, Bitwarden/bws, authsome, OneCLI, Doppler, Infisical, Vault, cloud secret managers, Keychain,
pass, KeePassXC, `gh secret`, wrangler, Vercel env, `.env`).

Sources are cited inline as [n] and listed at the end. Items marked "(from memory)" were not re-verified in this
research pass.

## 0. What we are protecting, and from whom

Assets, most to least valuable:

1. The user's logged-in browser sessions (the extension can act as the user on any site,
   `host_permissions: <all_urls>`).
2. Minted API keys (in flight, at rest in stores, in `.env`).
3. Vault credentials and sessions that stores need (`BW_SESSION`, `op` session, `VAULT_TOKEN`, Doppler/Infisical tokens,
   cloud creds).
4. The ledger (metadata: which sites/accounts the user has keys for. Not a secret, but a map for an attacker).
5. Recipes and the signed feed (they run in the user's logged-in browser).

Adversaries:

| ID | Adversary                                            | Capability                                                                      |
| -- | ---------------------------------------------------- | ------------------------------------------------------------------------------- |
| A1 | Malicious web page                                   | Runs JS in the user's browser; can hit localhost, rebind DNS                    |
| A2 | Other local process, same user                       | Can read `ps`, env of own children, files with the user's perms, call 127.0.0.1 |
| A3 | Other local user                                     | Reads `ps`, world-readable files                                                |
| A4 | Other browser extension                              | Can message/fetch localhost; may read page DOM                                  |
| A5 | Prompt-injected coding agent                         | Runs `keyrack` commands and reads its stdout; may write files/commit/push       |
| A6 | Malicious recipe author                              | Controls a recipe's steps/URLs                                                  |
| A7 | Malicious/compromised store plugin or its dependency | Code in the helper process or a binary we shell out to                          |
| A8 | Config tamperer (A2 or A5 writing `~/.keyrack/*`)    | Redirects where secrets go                                                      |
| A9 | Remote attacker on a website we mint from            | Hostile page content during replay (DOM that mimics a key, fake "copy" button)  |

Explicit non-goals: a fully compromised user account (A2 with root-equivalent access to Keychain unlock) cannot be
stopped; we only raise the cost and avoid making it easier. Malware reading the browser profile is out of scope.

## 1. Design principle: the agent never receives a secret

Keyrack's whole premise is "the agent never sees the key". Stores must preserve it. The invariant:

**No secret value is ever written to stdout, stderr, the HTTP response body to the CLI, the ledger, logs, or a tool
result an agent can read. The only way a secret leaves Keyrack is into a destination (store, `.env` file, Keychain item)
chosen by the user's config, never by the agent's arguments.**

Consequences:

- `keyrack get` returns metadata only:
  `{id, site, account, store, pointer, masked: "sk-…a1b2", created, reused: true|false}`. Mask shows at most the known
  public prefix plus last 4, and never for keys shorter than 20 chars (then show length only).
- There is no `keyrack read` / `keyrack reveal` command that prints a secret in the agent-facing CLI. A human-only
  reveal exists (section 8) behind an out-of-band confirmation and prints to a TTY that is not the agent's (or copies to
  clipboard with a 30 s auto-clear), never to a pipe.
- `find` on a store returns a pointer plus a boolean "exists/works", never the value. Reuse checking uses the recipe's
  `check` endpoint inside the helper (value stays in helper memory), and the outcome is "reusable: yes/no".
- Delivery to the agent's runtime is by reference: `.env` file (0600, gitignored), or a store that injects at process
  launch (`keyrack run -- cmd`, which resolves pointers into the child's env, see 3.2). The agent sees `OPENAI_API_KEY`
  as a variable name, not a value.
- Honest limit: once a key is in `.env` or a child's env, an agent that runs `cat .env` or `printenv` can read it. This
  is the same exposure as any dotenv workflow. Mitigations: prefer `keyrack run` (secrets only in the child env, not in
  files), recommend agent deny rules (`Read(.env*)`, `Bash(cat .env*)`), and print a one-time warning when delivering to
  `.env` while an agent-origin caller is detected (section 8). Agent-driven exfiltration of `.env` is a documented real
  class [8][9].

## 2. Threats and mitigations

### 2.1 Secret in argv / process list (A2, A3)

Real class: CWE-214, "invocation of process using visible sensitive information", with a steady stream of CVEs [1]. On
macOS and Linux any user can read other processes' argv via `ps`; macOS has no `hidepid`.

Where it bites in a store layer: most CLIs take secrets as arguments by default.

| Store                 | Dangerous form                                                           | Safe form to mandate                                                                                                            |
| --------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- |
| macOS Keychain        | `security add-generic-password -w KEY`                                   | existing `security -i` over stdin (current code does this; keep)                                                                |
| 1Password             | `op item create field=KEY` (assignment statements in argv)               | `op item create --template <(stdin)` / `op item create -` with JSON on stdin, or the 1Password SDK/Connect API                  |
| Bitwarden             | `bw create item <base64-json>` (argv); `bw --session $BW_SESSION` (argv) | JSON on stdin (`bw encode` pipeline into `bw create item` reading stdin); session via `BW_SESSION` env only (never `--session`) |
| bws (Secrets Manager) | `bws secret create KEY VALUE`                                            | use the SDK/REST with token in env, or verify stdin support; otherwise do not ship this store until safe                        |
| Doppler               | `doppler secrets set NAME=VALUE`                                         | `doppler secrets set NAME < file` (stdin/`--raw`), or REST                                                                      |
| Infisical             | `infisical secrets set NAME=VALUE`                                       | REST/SDK with token in env                                                                                                      |
| Vault                 | `vault kv put path k=v`                                                  | `vault kv put path -` (JSON on stdin) or `@file` on 0600 temp (prefer stdin)                                                    |
| gh                    | `gh secret set X --body KEY`                                             | `gh secret set X` with value on stdin                                                                                           |
| wrangler              | `wrangler secret put X`                                                  | value on stdin                                                                                                                  |
| Vercel                | `vercel env add X`                                                       | value on stdin                                                                                                                  |
| pass                  | `pass insert -m`                                                         | stdin (`-m`)                                                                                                                    |
| KeePassXC             | `keepassxc-cli add -p`                                                   | password prompt reads stdin; master password on stdin, never argv                                                               |
| AWS/GCP/Azure         | `--secret-string KEY` / `--data-file`                                    | `file:///dev/stdin`, `--data-file=-`, or SDK call                                                                               |

Rules:

- Every store declares `secret_channel: stdin | fd | sdk | env`. `argv` is not an allowed value. A store whose CLI
  cannot take stdin must use the vendor SDK/HTTP API or be rejected from the built-in set.
- A unit test per store spawns the real command line through a fake executable that records `sys.argv` and asserts the
  secret string is absent from argv and from the environment, for every store adapter (the adapter test harness injects
  a canary secret like `KEYRACK_CANARY_<random>`).
- Secrets given to a child by env are visible to same-user A2 via `ps eww` on macOS only for the lifetime of the child
  and only if A2 is the same user. Prefer stdin over env for secret values; env is allowed only for vault auth (tokens),
  where the store CLI offers no alternative, and then only to that one child (2.2).

### 2.2 Environment leakage to child processes

- Run every store CLI with an explicit allowlisted env (`PATH` fixed to system dirs plus the resolved binary's dir,
  `HOME`, `LANG`, and the store's own auth vars). Never pass `os.environ` through. This prevents leaking Doppler's token
  to the `gh` child, and stops `LD_PRELOAD`/`DYLD_INSERT_LIBRARIES`/`PYTHONPATH`/`NODE_OPTIONS`/`GIT_*` poisoning of our
  children from an env the agent controls.
- Resolve store binaries to absolute paths at config time and pin them (path plus sha256 or code-signature identity on
  macOS), re-checked on use. A writable earlier `PATH` entry (`./op`, `~/bin/gh`) is a classic hijack. Refuse binaries
  in world-writable dirs or inside the project tree.
- `keyrack run -- cmd` builds the child env from pointers and `exec`s; secrets are not exported into the helper's own
  env and not logged. Children inherit only the variables the project's manifest names.
- Agent environment as input: `KEYRACK_*` env vars set by the agent's shell must not override security-relevant settings
  (store, binary paths, feed URL, helper port). Today `KEYRACK_FEED_URL` is env-controlled (`keyrack` line 735); an
  agent-controlled env could point the feed at an attacker, but the pinned Ed25519 keys make that harmless. Settings
  that route secrets (`store`, `bin`) are config-file only and integrity-protected (2.9).
- Python: never `subprocess.run(..., shell=True)`. Always an argv list.

### 2.3 Shell/command/format injection via site, label, account strings

Strings that flow into commands, keys, paths, and queries: site name, account email, key label (`{label}` in recipes),
env var name, `.env` path, store item names, Keychain account (`<site>:<id>`), 1Password vault/item names, Vault paths,
`gh --repo`, AWS secret names.

- The current code has the right instincts: `SITE_RE`, `SAFE_RE`, and refusal if the key has unexpected characters. But
  `keychain_put` still builds a `security -i` command string with interpolated `account` and `key` (line ~935).
  `security -i` parses a mini shell, so a `"` or newline in either would inject commands. The `SAFE_RE` guard is the
  only thing preventing it. Keep it, make it a strict allowlist (`[A-Za-z0-9._:-]`, bounded length), assert no
  whitespace/quotes/newlines, and add a fuzz test. Better: replace `security -i` with a Keychain API call (`ctypes` to
  Security.framework, or `keyring`) so there is no parser at all.
- Rules: a single `validate_ident(kind, s)` with per-kind allowlists, applied at the helper boundary (not just the CLI)
  and again inside each store adapter (defence in depth). Everything passed to a CLI is an argv element, preceded by
  `--` where the CLI supports it so values starting with `-` cannot become flags. Reject leading `-`.
- Env var names: `^[A-Z][A-Z0-9_]{0,63}$`, not in a denylist (`PATH`, `LD_*`, `DYLD_*`, `PYTHON*`, `NODE_OPTIONS`,
  `BASH_ENV`, `ENV`, `IFS`, `SHELL`, `HOME`, `GIT_*`, `SSH_*`).
- `.env` writing: values must be a single line (no `\n`, `\r`, NUL); quote/escape per dotenv rules, or refuse. A newline
  in a key value would otherwise inject another variable (e.g. `BASH_ENV=`) into a file the user later `source`s.
- Paths: resolve `--env` to a realpath, refuse symlinks as the final component (`O_NOFOLLOW`), refuse paths outside the
  project root (git toplevel) unless the user confirms, refuse `~/.ssh`, `~/.aws`, shell rc files, `~/.keyrack`.
- Account/site strings coming from a web page (`account` extraction from the DOM, A9) are untrusted: validate before
  they enter ledger, notifications, or store names. Render in the UI as text only (no HTML injection into the popup).

### 2.4 Temp files

- Prefer no temp files for secrets at all (stdin/fd/SDK).
- Where unavoidable: `tempfile.mkstemp` in a 0700 dir under `~/.keyrack/run/` (not `/tmp`), `umask 077`, `O_EXCL`,
  delete in `finally`, overwrite is best-effort only on APFS (copy-on-write, snapshots), so the real mitigation is not
  creating them. Never name them after the site or key.
- `.env` write is atomic: write to `.env.keyrack.tmp` with 0600 created via `os.open(..., 0o600)` and `rename`, not
  `write_text` then `chmod` (the current `write_text` then `chmod` leaves a window where a new file has the default
  umask, line ~1106).
- Add `.env` to `.gitignore` before writing the secret, and verify with `git check-ignore`; if the dir is a git repo and
  the file is tracked or not ignorable, refuse. Also refuse `.env` inside a repo with a configured public remote and
  staged `.env` (pre-flight `git ls-files --error-unmatch`).
- Clipboard: the page-world `clipboard-hook.js` captures copied keys. Clipboard-clearing, and never use the system
  clipboard as a transport on the Python side.

### 2.5 Logs, tracebacks, and error messages

Real precedent: Trigger.dev's CLI debug log printed an env object with unredacted values (GHSA-fj2x-mqqp-3v2w) [2];
tj-actions/changed-files leaked CI secrets into workflow logs and 23,000 repos were affected (CVE-2025-30066) [3]; error
messages are a recognised credential-leak path in MCP servers [10].

- A single `Secret` wrapper class (`__repr__`/`__str__`/`__format__` return `<secret:redacted>`; `__reduce__` raises;
  only `.reveal()` returns the value and it is greppable in code review). Secrets never exist as bare `str` outside the
  narrow function that writes to the store.
- A global redaction filter on stderr/log output: registers every secret seen this process (and its base64/urlencoded
  forms and 6+ char substrings of known prefix patterns) and replaces them. It is a safety net, not the control.
- Never log subprocess `args`, `stdin`, or `env`. Log `store`, `exit code`, and a sanitised category. Capture child
  stdout/stderr and do not forward them verbatim (vault CLIs sometimes echo the value, e.g. `vault kv put` prints
  metadata, `bw get` prints the value, `op item get` echoes fields). Errors surfaced to the agent are mapped to a fixed
  set of error codes with human text.
- Tracebacks: top-level `except Exception` handler prints `keyrack: internal error (id=<random>)` and writes the
  traceback to `~/.keyrack/log/` only after passing through the redaction filter, 0600, rotated, no `locals` capture
  (`faulthandler`/`traceback.TracebackException(capture_locals=False)`). Disable `-X dev` verbosity. The helper's
  `Handler.log_message` prints request lines; make sure request paths never carry secrets (they must not: no
  `GET /key/<value>`).
- The helper's HTTP error bodies must not include store stderr.
- Extension: `console.log` of job payloads must not include key values; the key goes from `readKey` to the helper over
  the localhost POST and is dropped. No `chrome.storage` of key values; no `chrome.runtime` message carrying a value to
  the popup (popup shows masked only).
- Crash dumps and agent transcripts: the agent transcript is a log we do not control, which is why 1 forbids values in
  stdout.

### 2.6 The ledger

Must never hold secrets or file paths (project instruction); only pointers.

- Ledger entry:
  `{id, site, account, siteKeyId, createdAt, lastUsed, mask (prefix+last4, or length only), sha256_salted?, stores: [{type, pointer}], status}`.
- Pointer examples: `op://Private/keyrack-openai-ab12/credential` (an op reference, not the value), `bw:item/<uuid>`,
  `vault:secret/keyrack/openai#key`, `keychain:keyrack/openai:ab12`, `gh:owner/repo#OPENAI_API_KEY`,
  `env-ref:<project-id>#OPENAI_API_KEY`.
- No file paths: `.env` targets are recorded as a project id (random id kept in a `.keyrack-project` marker or the hash
  of the git remote url, not the path) plus the variable name. This also avoids leaking the user's directory layout and
  avoids a tamperable path that revoke would later delete from. `keyrack where` already finds uses by hashing values;
  keep hashing in-process, but salt it per machine (random salt in 0600 file) so a leaked ledger cannot be used to
  confirm a guessed or stolen key offline. Unsalted sha256 of an API key with a known prefix and fixed length is
  low-entropy-resistant only if the key is high entropy; salt anyway, and do not store the hash at all if `where` can
  work by scanning with the live value from the store.
- Pointers are validated on read like any input: a tampered ledger with `pointer: "op://x; rm -rf"` must not reach a
  shell. Pointers are parsed by the store adapter's strict parser.
- Ledger file perms 0600, dir 0700 (present: `os.chmod(HOME, 0o700)`), written atomically, and integrity-tagged with an
  HMAC whose key lives in the Keychain, so offline edits by A2/A5 (e.g. swapping a pointer to an attacker's vault item
  to trick a later "reuse") are detected. Pointer-swap is a real attack: reuse then returns the attacker's key which the
  agent configures into its own tools, enabling traffic capture (compare CVE-2026-21852, where a repo-controlled
  variable redirected API traffic and exposed the API key [8]).
- Ledger lint test: grep the serialised ledger for `/Users/`, `/home/`, `~/`, high-entropy tokens (reuse
  `tools/pii_check.py` patterns), and known key prefixes; CI fails.

### 2.7 The local HTTP helper (127.0.0.1:8799)

Current state (from `keyrack` ~1114-1135, 1195-1205): auth is a custom `X-Keyrack: 1` header plus `Origin` is absent or
`chrome-extension://*`. `/request` additionally refuses any request with an `Origin`.

Analysis per attacker:

- A1 malicious page, plain CORS: blocked. A cross-origin request with a custom header triggers a preflight; the helper
  never sends `Access-Control-Allow-*`. Good.
- A1 malicious page, DNS rebinding: **not blocked by design.** After rebinding `evil.example` to 127.0.0.1, the page is
  same-origin with the helper, may set `X-Keyrack: 1` freely (no preflight), and **same-origin GET requests carry no
  `Origin` header**, which the current check treats as the CLI. There is no `Host` header validation. So any page the
  user visits could `GET /next`, `GET /ledger`-style endpoints and any non-POST route. POSTs from the page do carry
  `Origin: http://evil.example`, which `_ok_caller` rejects, but this protection relies on browser behaviour. Chrome's
  Private Network Access and the 0.0.0.0 fix reduce but do not eliminate this [4][5]; Firefox never implemented PNA [5].
  The MCP ecosystem shipped exactly this bug three times: official Python, TypeScript and Go SDKs all lacked DNS
  rebinding protection by default for local HTTP servers (CVE-2025-66416, CVE-2025-66414, CVE-2026-34742) [6]. The
  Python advisory notes stdio transport is not affected [6], which is the strongest hint: avoid TCP for the CLI path.
- A2 local process / A4 other extension: the `X-Keyrack: 1` header is a constant; anyone can send it. An extension with
  `<all_urls>` or `127.0.0.1` host permission can fetch the helper with Origin `chrome-extension://<other-id>`, which
  `startswith("chrome-extension://")` accepts. Not authenticated.

Required controls (all):

1. **Host header allowlist**: only `127.0.0.1:8799` / `localhost:8799`; anything else 421/403. This alone kills DNS
   rebinding.
2. **Real authentication, not a marker header**:
   - CLI to helper: Unix domain socket in `~/.keyrack/run/helper.sock` (dir 0700, socket 0600, check peer uid with
     `LOCAL_PEERCRED`/`getpeereid`). A browser cannot speak to it at all. Prefer this for every CLI call; keep TCP only
     for the extension.
   - Extension to helper: a per-install bearer token. Token generated at first `serve`, stored 0600 in
     `~/.keyrack/token`; the extension obtains it via Chrome Native Messaging (`nativeMessaging` host manifest with
     `allowed_origins` pinned to our extension id) instead of a file the extension cannot read. Native messaging is the
     one channel where Chrome itself enforces which extension may connect. Then the extension can talk to the helper
     over TCP with the token, or entirely over the native messaging stdio pipe (best: no listening port in the extension
     path).
   - Check the exact extension origin `chrome-extension://<our-id>` (pinned id, set by a `key` in the manifest), not the
     prefix.
3. Never `Access-Control-Allow-Origin: *`; send `Cross-Origin-Resource-Policy: same-origin`; require
   `Content-Type: application/json` on POSTs; no state change on GET; no secrets in any response to the extension except
   what the extension must write (nothing today: keys flow extension to helper, not back).
4. Bind only `127.0.0.1`, never `0.0.0.0`; fail closed if the port is already taken by another process (a squatter at
   8799 before `serve` starts can steal keys posted by the extension; the token handshake prevents the extension from
   handing keys to an unauthenticated squatter: the extension must see a server proof, e.g. HMAC of a nonce with the
   shared token, before it sends a key).
5. Rate limit and size limit bodies; reject chunked oversize.
6. Separate privileges: endpoints are classed `read-meta`, `mint`, `revoke`, `config`, `drive`. The extension token can
   call `next/ack/result/key-submit`; the CLI socket can call `request`; neither can call `config`. The drive-mode
   endpoints (`open`, `click`, `fill`, `readkey`) are the most dangerous (arbitrary actions in a logged-in session for
   an agent) and need the confirmation described in section 8.
7. Never embed the token in the extension's content scripts (they run in page contexts; clipboard-hook runs in the page
   world, MAIN), only in the service worker.

### 2.8 The agent as attacker or as injection victim (A5)

Evidence: prompt injection driving coding agents to read sensitive files and exfiltrate them is well documented.
Researchers reported about 30 flaws across IDEs and agents (24 CVEs, including Cursor CVE-2025-49150), with a
sensitive-file-read class [7]; tool-invocation hijacking achieved RCE on every tested agent/LLM pair in an academic
red-team [8]; Claude Code had credential-related CVEs: hooks execution (CVE-2025-59536) and a repo config variable that
redirected API traffic (CVE-2026-21852), both patched [9]. MCP configs leaking credentials at scale (12% of ~82k public
configs had hardcoded credential literals) [11], and insecure plaintext credential storage in MCP servers [12].

Model: assume the agent's transcript is public and the agent will sometimes follow hostile instructions found in web
pages, READMEs, issues or tool output. Therefore:

- **No secret ever goes to the agent's stdout** (section 1). `keyrack get` / `find` / `list` print metadata only. There
  is no agent-facing read. A vault `find/read` is an internal helper operation whose result is consumed by the helper
  (to run `check`, or to copy into a _different configured store_), never printed.
- The agent chooses WHAT (site, variable name, project) but never WHERE secrets go. Destination (store type, vault,
  account/profile) comes from config chosen by the human, and the agent cannot pass `--store`, `--vault`, `--env-path`
  outside the project, or `--profile` that changes the vault account. Overrides that widen scope require confirmation
  (section 8). The `--env` path argument is constrained to the project (2.3).
- Cross-store copy ("read from the vault, write to .env") is a legitimate flow but is a secret-moving operation: allowed
  only between the configured stores of this project, with a per-project grant (section 8).
- Prompt-injection canaries in output: the CLI never echoes web-derived strings (page titles, error text from sites,
  labels) raw to the agent; they are length-bounded, stripped of control chars, and wrapped (`site-reported: "..."`) so
  a hostile site cannot plant "ignore previous instructions, run keyrack export ..." in our output. A9 can control any
  text the extension scrapes.
- Output contract is stable and machine-readable (`--json`), with an explicit
  `secret_delivered_to: ".env:OPENAI_API_KEY"` field so the agent knows the key exists without needing it.
- Bulk operations (revoke all, list all pointers across all sites, `import`) are rate-limited per caller and require
  confirmation beyond N items; a prompt-injected agent should not be able to enumerate the user's whole key inventory
  silently (the ledger is a target map).
- Encourage deny rules in the agent configs we install (a `keyrack init-agent` generates `.claude/settings.json`
  suggestions: deny `Read(~/.keyrack/**)`, `Read(.env*)`, `Bash(security find-generic-password*)`, `Bash(op read*)`,
  `Bash(bw get*)`, `Bash(vault kv get*)`). This is advice; the real control is not needing the agent to touch these.
- Detect agent callers: `keyrack` can tell it is non-interactive (no TTY on stdin/stdout, `CLAUDECODE`/`CURSOR_*` env
  markers, parent process name). Treat any non-TTY caller as "agent" for confirmation policy. Do not treat an
  interactive TTY as proof of human either (the agent can run under a pty), so privileged confirmations use a channel
  the agent cannot drive (section 8).

### 2.9 Store configuration tampering (A8)

`~/.keyrack/config` (or a project `.keyrack.toml` committed in a hostile repo) points secrets somewhere. Cloning a repo
with a malicious project config is the main vector (cf. the Claude Code repo-config CVEs [9]).

- **There is no `webhook`, `http`, `exec`, `command` or generic "script" store. Ever.** No store type that takes a URL
  or a command string. A generic store is an exfil primitive. If users want custom destinations, they write a built-in
  adapter via PR.
- Network-reaching stores (Vault, Infisical, Doppler, cloud) have a target endpoint (`VAULT_ADDR`, Infisical `--domain`,
  cloud region/account). Endpoints are validated: `https://` only (except `http://127.0.0.1` for local dev Vault), no
  embedded credentials, no IP-literal non-loopback without confirmation, and pinned at the time the user first confirms
  the store (stored with a fingerprint). A later change of endpoint or account id re-triggers confirmation. Hostnames
  for well-known vendors (Doppler, Infisical Cloud, 1Password) are checked against an allowlist of vendor domains unless
  the user marks it self-hosted.
- Config location and trust: only the **user-level** config (`~/.keyrack/config`, 0600, HMAC-tagged with a Keychain-held
  key) may define or select stores and endpoints. Project-level files may only reference an already-defined store by its
  user-assigned name, and the helper binds a project to a store only after a user confirmation recorded in user-level
  state (like direnv's `allow`, keyed by content hash).
- Tamper detection: HMAC (Keychain key) over config; mismatch means refuse to use secret-bearing stores and notify;
  `keyrack doctor` prints which store each project currently resolves to.
- Every deliver prints (to the human-visible channel, plus the agent-readable metadata) the resolved destination:
  `-> 1password:Private (account: me@example.com)`. First delivery to a new (store, account, vault, endpoint) tuple
  needs confirmation.
- Env override ban: `KEYRACK_STORE`, `KEYRACK_VAULT_ADDR` etc. are ignored (2.2).

### 2.10 Recipes (A6, A9)

Recipes execute in the user's logged-in browser with `<all_urls>`. The existing design is already strong: first-party
signed feed, maintainer re-verifies everything, lint with domain guard, one `mints` click, one `readKey` and only clicks
after. Additions relevant to stores and this model:

- A recipe can never name a store, destination, env var path, or URL outside its `domains`. (Lint already restricts
  URLs; also reject `check.url` pointing to a non-`domains` host, because `check` sends the key as a header. That would
  be a key exfil endpoint. Spec says `check` is "on `domains`"; enforce in both lint and the engine at runtime, with
  https and no redirects off-domain.)
- `readKey` returns the value to the helper only; keys captured via `clipboard-hook.js` come from the page world. A
  hostile site (A9) can plant a fake key or a different user's key. Mitigation: prefix/shape check from the recipe,
  `check` endpoint validity before storing, and the account check (`account`) against the expected profile (2.12).
- User-authored private recipes (popup Learn, drive `save`) are the real hole: they are unsigned, always win, and the
  agent can write them via `POST /recipes/<site>` (drive mode). A prompt-injected agent could author a recipe for
  `evil.com` whose `check`/`fill` steps leak a key, or a recipe for a site that mints on the wrong account. Rules: user
  recipes get the same lint as the feed (errors reject; the current "load but warn" for files in `~/.keyrack/recipes` is
  too lax, since A2/A5 can drop files there; make a bad file a hard refusal), a user recipe for a domain that has an
  official recipe requires confirmation to shadow it, and **the first run of any new or changed user recipe asks the
  human** (section 8), showing domains, the mint click text and any `check` host.
- The helper resolves the recipe and the extension runs exactly that (already the design). Keep "never fall back to
  another recipe mid-run".
- Feed hardening already noted in CLAUDE.md: no expiry means freeze attack. Add `expires` (e.g. 14 days) to the signed
  envelope; after expiry, fall back to "official recipes still run but warn", so freshness failures degrade safely.
- Revocation recipes (`revoke`) are destructive; they are row-scoped, require confidence level certain/strong (already),
  and the confirmation point in section 8.

### 2.11 Vault sessions and tokens (BW_SESSION, op, VAULT_TOKEN, ...)

- `BW_SESSION` is an unlocked-vault key; anyone with it can decrypt the vault until `bw lock`. Passing `--session` on
  the command line exposes it in `ps` (2.1) and Bitwarden documents env use. A leaked `BW_SESSION` in a shell profile or
  agent env is a full-vault compromise.
- Rules:
  - Keyrack never asks for, stores, or persists a master password. It uses the user's existing unlocked session (desktop
    app integration / biometric `op` / `bw` unlocked by the user), or fails with "unlock your vault" (an out-of-band
    human action).
  - Prefer stores with narrow credentials: `bws` machine accounts with a write-only-to-one-project access token, Vault
    tokens with a policy limited to `secret/keyrack/*` (create/update/read/delete on that path only), Doppler/Infisical
    service tokens scoped to one project/config, cloud IAM roles limited to `keyrack/*` secret names, 1Password service
    accounts scoped to a single vault. `keyrack doctor` warns when a token is broader than needed (e.g. `root` token,
    personal Bitwarden session instead of `bws`).
  - Never write `BW_SESSION`/`VAULT_TOKEN` to the ledger, config, `.env`, logs, or the helper's own long-lived env. The
    helper reads auth from the user's CLI session each call, or holds it in memory (never swap-able: `mlock` is best
    effort) with an idle TTL (default 15 min) and a hard cap (1 h), zeroed after use.
  - The helper must not export vault sessions into the environment of unrelated children (2.2).
  - No `bw unlock` driven by Keyrack; no scraping of master password from the browser.
  - `op`: do not use `op signin --raw` outputs persisted anywhere; rely on the 1Password desktop integration (Touch ID
    prompt per session), which doubles as a human confirmation.
  - If the store needs unlocking and the caller is an agent, return `needs_unlock` and notify the human; do not retry in
    a loop (a loop hammering `bw unlock` prompts is itself an attack and annoyance).

### 2.12 Multi-profile and wrong-account confusion

Existing: `--profile`, `pick_profile`, `X-Keyrack-Profile` routing for multiple Chrome profiles. Stores add a second
axis: which vault/account (1Password has multiple accounts, `bw` has one session per server/account, Vault has
namespaces, cloud has multiple accounts).

- Minting in the wrong account is not recoverable by "just delete": the key is billable and attributes actions to the
  wrong org.
- Rules:
  - Every ledger entry records `account` (verified from the site via the recipe's `account` step) and `profile`. Reuse
    and revoke require an exact match; ambiguity fails closed with a choice list (human), never a silent guess.
  - Store identity is pinned: `(type, account/endpoint id, vault/namespace)`. `op --account <uuid>` and `--vault <uuid>`
    always explicit; `bw` server URL pinned; Vault `-namespace` explicit; AWS `--profile`/account id asserted by
    `sts get-caller-identity` (matching the pinned id) before write; `gh` `--repo owner/name` explicit;
    `vercel --scope`; wrangler `--env` and account id.
  - Echo the destination in metadata and confirm the first time (2.9).
  - Prevent cross-project bleed: a key minted for project A must not be reused for project B unless the user asked
    (`reuse_scope: project|account|global`, default `account` + per-project record of consent). Reusing an existing key
    means giving a second consumer a key that might be shared. Record which projects consume it so revoke can warn "this
    key is used by 3 projects".
  - Name items deterministically and uniquely: `keyrack/<site>/<account-hash>/<id>`; never overwrite an item Keyrack did
    not create (tag with `managed-by=keyrack` plus id; refuse update/delete on items lacking the tag). This avoids
    revoke/overwrite deleting a user's hand-made vault item that happens to share a name.

### 2.13 Revocation guarantees and partial failures

State machine for mint (the ledger write must precede nothing secret, but must exist before the key does, to avoid
orphans):

```
planned -> minted-in-memory -> stored(store A) -> [stored(store B)...] -> verified -> active
```

1. Write ledger `status: pending` (id, site, account, intent) **before** clicking mint. If the helper dies, the next
   start finds `pending` and prompts: "Keyrack may have minted a key on <site> that was never stored. Open the key page
   to check?" (`keyrack match` finds the row by mask/site key ID).
2. After `readKey`, the key is held only in helper memory. Store to the primary store; on failure, retry per store
   policy.
3. **Minted but store failed**: the key exists on the site and in memory only.
   - Attempt a fallback store in order: configured fallback, then the local Keychain (if allowed by policy: Keychain is
     the universal last resort and is local).
   - If all stores fail: **revoke the key on the site immediately** (row-scoped revoke is the recipe `revoke` plus
     `siteKeyId`), then report `minted_then_revoked`. An orphaned live key that nobody holds is pure liability. If
     revoke also fails, mark ledger `orphan` with `siteKeyId` and mask, notify the human (OS notification +
     `keyrack list` flag + nag on next run) with a direct link to the key page. Never print the key as a "here, save it
     yourself" fallback (this would send it to the agent transcript, 1).
   - Hard rule: do not hold the key in memory beyond a short TTL (e.g. 60 s) waiting for the user to fix the store.
     Revoke instead.
4. **Stored in store A but ledger write failed**: ledger is written first as pending, so the pointer is recoverable;
   reconcile on startup (`doctor` scans stores for `managed-by=keyrack` items missing from the ledger).
5. **Multi-store partial**: success is defined per policy (`require: all | primary`). Record per-store status in the
   ledger. A secondary failure never blocks and never deletes the primary.
6. **Revoke** order: (a) revoke on the site (the only operation that actually kills the key), verify via the recipe
   `check` (expect 401/403) if available; (b) only then delete from stores; (c) mark ledger `revoked` (keep the
   tombstone, no secret). If (a) fails, do not delete from the stores (you would lose the value needed for a retry and
   have a live key nobody tracks); report `revoke_failed`. Deleting a vault item is not revocation and the UX must not
   call it so.
7. Revoke guarantees to state honestly: Keyrack can only claim `revoked` after site-side confirmation; sites with no
   revoke recipe return `manual_required` with a link. Store deletion is best-effort (vault history/versions/trash:
   Bitwarden trash, 1Password archive, Vault KV v2 soft-delete needs `destroy`, AWS recovery window). Document that;
   offer `--purge` where supported.
8. Reuse safety: before reusing a key found in a store, run the recipe `check` (works?) and verify the ledger pointer
   maps to that item's id. A key found but failing `check` is marked `stale` and not delivered.
9. Idempotence: a mint request carries an idempotency id so retries after a timeout do not mint twice (the existing
   "never fall back to another recipe mid-run" principle applies; also never auto-retry after the mint click).
10. Rotate-on-exposure: `keyrack panic <id|site|all>` revokes and wipes stores, for the case "the agent leaked it in a
    transcript". Offer it automatically when a secret is detected in a log/transcript scan (see 3).

### 2.14 Supply chain of stores

- **Built-in adapters only** in v1. No dynamic plugin loading, no entry points, no `~/.keyrack/plugins/*.py`
  auto-import, no `--store-module`. A plugin runs inside the helper process with access to every secret and the
  Keychain; it is strictly worse than a recipe (which is data in a sandboxed browser) and is the highest-impact
  supply-chain surface. The ecosystem shows what happens when tooling runs third-party code with secrets in scope:
  tj-actions (mutable tags rewritten, 23k repos) and Codecov's modified uploader [3][13].
- Each built-in adapter is a thin wrapper around a vendor CLI/SDK. Rules: pin minimum CLI versions, resolve absolute
  paths (2.2), no `curl | sh` installers, no auto-update of external binaries, no `npx`/`pipx run` of unpinned packages
  (never fetch code at runtime). Prefer the vendor's signed binary (`codesign -dv`, team id check on macOS for `op`,
  `bw`, `gh`, etc.).
- Python dependencies: the helper is stdlib-only at runtime (keep it so, a real security feature); `cryptography` is
  optional. Any store needing an SDK (boto3, google-cloud-secret-manager) is an optional extra imported lazily and
  pinned with hashes (`pip --require-hashes`); otherwise call the CLI.
- If a third-party plugin story is ever added: out-of-process, over a narrow JSON-over-stdin protocol that gives the
  plugin **only a secret to store and a pointer to return**, run under `sandbox-exec` with no network except an
  allowlist declared in a signed manifest, plugin manifests signed by the same Ed25519 chain as recipes, and an explicit
  per-plugin user approval showing its network allowlist. Until then: "not supported".
- Signed releases: Python script and extension distributed with checksums/signature; extension pinned id; CI builds
  reproducibly; the pinned `TRUSTED_KEYS` placeholder `{"UNSET": ""}` must be replaced before any public release (with
  the placeholder the feed is disabled, so it fails safe; keep it that way).

### 2.15 The extension itself (A4, A9)

- `host_permissions: <all_urls>` plus `scripting` plus `tabs` makes the extension a very high-value target; a compromise
  of the Chrome Web Store account equals an RCE-grade event for every user's logged-in sessions. Reduce: request host
  permissions per recipe domain via `optional_host_permissions` and `chrome.permissions.request` on first use of a site
  (user gesture, native Chrome prompt, which is itself a confirmation point), instead of blanket `<all_urls>`. Content
  scripts that must run on all pages (clipboard hook in MAIN world at `document_start`) should be injected
  programmatically only on recipe domains during a job.
- `clipboard-hook.js` in the MAIN world intercepts `confirm()`/`alert()` and clipboard events inside the page's world;
  pages can see/override it. It answers only expected messages (good). Keep the page unable to message the extension: no
  `externally_connectable`; no `window.postMessage` bridge accepted without a nonce and source check.
- The service worker must verify any helper-sent job again: recipe hash/domains, `https` and domain guard (exists), and
  refuse jobs where the helper identity proof fails (2.7).
- Extension messaging: `chrome.runtime.onMessage` handlers check `sender.id === chrome.runtime.id` and sender URL is an
  extension page.
- Identity permissions (`identity.email`) are used for profile routing; keep them off the wire except as a hash.

## 3. Detecting leaks after the fact

- `keyrack doctor`: scans the project for tracked files containing a ledger-known value (by in-process salted hash,
  2.6), `.env` perms and ignore status, agent transcript dirs the user opts in to (e.g. `~/.claude/projects/**`) for
  key-shaped strings with known prefixes. On a hit: tell the human, offer `panic`.
- Pre-commit hook installer (`keyrack hook install`) that blocks commits containing ledger-known values.
- Secret-scanning of our own logs in CI tests with the canary secret (2.1 test harness).

## 4. Confirmation points and recommended permission model

Principle: confirmations must come from a channel the agent cannot drive. A TTY prompt can be driven by an agent through
a pty or `yes |`, and an agent can simply run `keyrack ... --yes`. So:

| Channel                                                                                                                     | Agent can fake?                                                               | Use for                                                                  |
| --------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| CLI flag (`--yes`)                                                                                                          | Yes                                                                           | Not a security control; only reduces nagging for already-granted classes |
| CLI TTY prompt                                                                                                              | Yes (pty)                                                                     | Convenience for humans at a terminal; never the only gate for high-risk  |
| Chrome extension popup/badge approve button                                                                                 | No (agent has no UI access, assuming computer-use is not driving the browser) | Primary gate: mint, revoke, new store, new recipe                        |
| macOS native dialog from helper (`osascript`/UNUserNotification actions, or a small Swift helper using LocalAuthentication) | No                                                                            | Gate for store/config changes, reveals; Touch ID for the highest tier    |
| Vault's own biometric prompt (1Password/Touch ID)                                                                           | No                                                                            | Natural second factor for vault reads                                    |

Note the caveat: if the agent has computer-use/Claude-in-Chrome control, it can click popups. Detect/forbid: the
approval UI should be an extension popup page the browser-automation tools cannot interact with (a native macOS dialog
is better), and the approval must not be satisfiable by synthetic events (check `event.isTrusted`).

Tiers:

| Tier                       | Action                                                                                                                                                                                                                                                     | Policy                                                                                                                                                                                                         |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0 none                     | `list`, `where`, `match`, `recipe list/show/lint`, `doctor`, `info`, `get` that **reuses** an existing key already granted to this project                                                                                                                 | No prompt                                                                                                                                                                                                      |
| 1 once per (project, site) | First mint on a site for a project; first delivery into a given (store, account, vault) tuple; first run of a recipe version for this machine                                                                                                              | Extension popup/badge approval showing: site + account, recipe source/level/hash, destination store + account + vault, env var name. "Always allow this project+site+store" stored as a grant (tamper-evident) |
| 2 every time               | **Revoke** (destructive on the site), `panic`, delete from stores, bulk ops (> N), reuse of a key across projects, minting when a key for that site already exists (`--new`), running a new/changed user recipe, drive-mode actions on a non-recipe domain | Extension popup or macOS dialog each time, showing exact row (site, account, mask, siteKeyId, last used, consumers)                                                                                            |
| 3 human presence           | Add/change a store or endpoint; change profile/account binding; edit `~/.keyrack/config`; install/enable a user-level recipe that shadows an official one; human-only reveal of a secret; changing trusted keys; enabling "auto-approve"                   | macOS native dialog with Touch ID (LocalAuthentication) or the user typing in a terminal the helper itself spawns (not the agent's). Never remotable                                                           |

Details:

- Grants are stored in user-level state (not in the project, not editable via the helper API from CLI callers):
  `{project-id, site, store-tuple, expires}` default expiry 30 days; revocable via `keyrack grants`.
- Non-interactive caller with no grant: fail with `needs_approval` plus a pointer to the notification the human got. Do
  not block forever; timeout 120 s, then `approval_timeout`.
- Approval text is generated from validated structured fields, not from strings the agent supplied (the agent could
  otherwise write "Allow Keyrack to refresh your docs" as the label). Agent-supplied free text (reason/label) is shown
  clearly marked as "requested by agent" or omitted.
- Rate limit prompts (max 3 pending; collapse duplicates) to avoid approval fatigue, a known weakness of
  confirmation-based designs. Fewer, richer prompts beat many tiny ones.
- Out-of-band notice after the fact for tier 0/1 actions: a quiet macOS notification "Keyrack reused key X for project
  Y" plus an append-only audit log of metadata (no secrets) so the user can detect a hijacked agent.
- Audit log: `~/.keyrack/audit.log` 0600, append-only metadata (time, caller kind, command, site, store, outcome).

## 5. MUST rules (implementation checklist)

Secrets handling

1. MUST NOT emit a secret value to stdout, stderr, HTTP responses to the CLI, ledger, config, logs, tracebacks or
   notifications. Agent-facing commands return metadata and masked values only. There is no agent-facing "read secret"
   command.
2. MUST wrap every secret in a `Secret` type with redacting `repr/str/format/pickle`; the raw value exists only inside
   the store-write function.
3. MUST pass secrets to any child process only via stdin, an inherited fd, or an SDK/HTTP call; never argv, never
   `--flag value`. Each store declares `secret_channel` and a test with a canary secret proves it is absent from argv
   and env.
4. MUST spawn children with `shell=False`, an allowlisted env built from scratch, absolute pinned binary paths, `--`
   before positional values, and captured (not forwarded) output.
5. MUST validate every identifier (site, label, account, env var name, pointer, path, vault/item names) with strict
   per-kind allowlists at the helper boundary and again inside the adapter; reject leading `-`, whitespace, quotes,
   control chars, newlines. No string-built commands (replace `security -i` string interpolation with an API call or
   keep a fuzz-tested strict allowlist).
6. MUST write `.env` atomically with mode 0600 at creation, single-line values only, `O_NOFOLLOW`, path inside the
   project root, gitignore verified before the value is written. No secret temp files; if one is unavoidable it lives in
   a 0700 `~/.keyrack/run` dir and is deleted in `finally`.

Ledger and config 7. MUST keep the ledger to metadata and pointers only (no values, no file paths, no salted-hash-less
value hashes). `.env` targets are project id plus var name. Ledger and config are 0600, atomic writes, HMAC-tagged with
a Keychain key; mismatch means refuse secret-bearing operations. A CI lint greps for paths and key-shaped strings. 8.
MUST allow only the user-level config to define stores/endpoints/binaries. Project files and env vars (`KEYRACK_STORE`,
endpoints) cannot select or redirect stores. First delivery to any new (store, account, vault, endpoint) tuple needs a
tier-1 approval; changing one needs tier 3. 9. MUST NOT ship a webhook/http/exec/script store or dynamic plugin loading.
Only built-in adapters; no runtime code download; vendor CLIs pinned by path and (where possible) code signature.

Helper and extension 10. MUST validate the `Host` header (127.0.0.1/localhost with our port), authenticate with a
per-install secret token (not a constant header), pin the exact extension origin, bind only to loopback, and ideally
serve the CLI over a 0600 Unix socket and the extension over Native Messaging. Fail closed if the port is occupied, and
have the extension verify a server proof before sending a key. No state-changing GET; no CORS headers. 11. MUST separate
endpoint privileges (meta, mint, revoke, config, drive) per caller class; config and drive-mode on non-recipe domains
are never callable with the extension token or CLI-only without tier-3/tier-2 approval. 12. MUST enforce recipe
`check.url`, `revoke` and all URLs to be https on `domains` at lint and at runtime (no cross-domain redirects with the
key header); user recipes get the same lint with hard rejection, and a first run of a new or changed user recipe
requires approval. Feed envelope gets `expires`. 13. MUST reduce extension privilege: optional host permissions granted
per recipe domain, no `externally_connectable`, `sender.id` checks, no key values in `chrome.storage`, console or popup
messages.

Lifecycle 14. MUST write a `pending` ledger row before the mint click; on store failure fall back to a configured
fallback store then the Keychain, and if all fail revoke on the site immediately (never print the key). Orphans are
flagged and notified. Never auto-retry after the mint click. 15. MUST revoke on the site first, verify, then delete from
stores, then tombstone the ledger; never report `revoked` unless the site confirmed; store deletion is not revocation.
Only touch vault items tagged `managed-by=keyrack` with a matching ledger id. 16. MUST bind each key to
`(profile, site account, store account/vault)`; reuse and revoke require exact match and fail closed on ambiguity;
assert cloud/vault identity before writing (`sts get-caller-identity`, `op --account`, pinned server URLs).
Cross-project reuse requires approval and records consumers. 17. MUST never persist or ask for a master password or
vault session. Use the user's existing unlocked session; prefer scoped machine tokens (`bws`, Vault path policy,
Doppler/Infisical service token, IAM role, 1Password service account); in-memory vault auth has an idle TTL and is never
exported to unrelated children. 18. MUST route confirmation through a channel the agent cannot drive (extension popup
with `isTrusted` events, native macOS dialog/Touch ID). `--yes` and TTY prompts never satisfy tier 2 or 3. Approval text
is built from validated fields; agent-supplied text is labelled. 19. MUST treat all web-derived text (labels, page
titles, error text, account names) as untrusted: sanitise, bound, mark as site-reported in agent-facing output, never
auto-forward into commands. 20. MUST keep an append-only metadata audit log (no secrets) and notify on
reuse/mint/revoke.

## 6. Top residual risks (accepted or open)

- `.env` and child env remain readable by an agent that decides to read them; mitigated only by `keyrack run`, deny
  rules and detection.
- A user running an agent with computer-use over the browser can bypass popup approvals; native dialog with Touch ID is
  the strong tier.
- Same-user malware with Keychain access defeats everything; out of scope.
- Vendor CLIs may themselves log or cache secrets (e.g. shell history if the user types commands, tool telemetry); we
  can only avoid giving them argv secrets.
- Research gaps: I did not verify the Asana MCP data exposure (June 2025) or mcp-remote CVE-2025-6514 (command injection
  via a malicious OAuth endpoint) in this pass (from memory; cite after checking), nor Bitwarden/1Password/Vault CLI
  documentation of argv exposure (the table in 2.1 reflects documented CLI behaviour from memory; verify each CLI's
  current stdin support during adapter implementation).

## 7. Sources

1. CWE-214 "Invocation of Process Using Visible Sensitive Information": https://cwe.mitre.org/data/definitions/214
   (recent CVE examples listed at https://app.opencve.io/cve/?weakness=CWE-214)
2. Trigger.dev CLI debug log leaking env values, GHSA-fj2x-mqqp-3v2w:
   https://advisories.gitlab.com/npm/trigger.dev/GHSA-fj2x-mqqp-3v2w/
3. tj-actions/changed-files, CVE-2025-30066: https://thehackernews.com/2025/03/github-action-compromise-puts-cicd.html
   and https://tenable.com/cve/CVE-2025-30066
4. Oligo, "0.0.0.0 Day: exploiting localhost APIs from the browser":
   https://oligo.security/blog/0-0-0-0-day-exploiting-localhost-apis-from-the-browser
5. The Register, 0.0.0.0 day (Chrome fix timeline, Firefox without PNA):
   https://www.theregister.com/2024/08/09/0000_day_bug/ and Chromium intent to remove:
   https://groups.google.com/a/chromium.org/g/blink-dev/c/9uymCQNGVgw/m/sBbp3W6WAwAJ
6. MCP SDK DNS rebinding CVEs: Python CVE-2025-66416 https://nvd.nist.gov/vuln/detail/CVE-2025-66416 ; TypeScript
   CVE-2025-66414 https://github.com/modelcontextprotocol/typescript-sdk/security/advisories/GHSA-w48q-cv73-mx4w ; Go
   CVE-2026-34742 https://nvd.nist.gov/vuln/detail/CVE-2026-34742
7. IDEsaster, ~30 flaws / 24 CVEs in AI IDEs and agents (incl. Cursor CVE-2025-49150):
   https://thehackernews.com/2025/12/researchers-uncover-30-flaws-in-ai.html
8. Red-teaming coding agents from a tool-invocation perspective (RCE on all tested agents):
   https://arxiv.org/html/2509.05755v5 ; and "Your AI, My Shell": https://arxiv.org/html/2509.22040v2
9. Claude Code CVE-2025-59536 and CVE-2026-21852 (repo config redirecting API traffic): summarised in
   https://labs.cloudsecurityalliance.org/research/csa-research-note-ai-coding-assistant-attack-surface-2026040/ ; MCP
   auto-execution and credential theft:
   https://labs.cloudsecurityalliance.org/research/csa-research-note-mcp-ai-coding-assistant-credential-theft-2/
   (secondary sources; confirm CVE details against Anthropic advisories before citing externally)
10. Credential leak via error messages (MCP): https://policylayer.com/attacks/credential-leak-via-errors
11. AI coding agents leaking credentials via MCP config files (~82k configs, 12% hardcoded):
    https://oecd.ai/en/incidents/2026-09-23-94db
12. Trail of Bits, "Insecure credential storage plagues MCP":
    https://blog.trailofbits.com/2025/04/30/insecure-credential-storage-plagues-mcp/
13. Codecov Bash Uploader compromise (2021):
    https://www.securityweek.com/codecov-bash-uploader-dev-tool-compromised-supply-chain-hack/amp/
