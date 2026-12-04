# Sinks landscape: where KeyGal can store, find, read and delete a minted key

Researched 2026-12-04 from official docs. Purpose: pluggable "sinks" so a minted API key can be (a) stored in the user's secret manager, (b) looked up there before minting a new one, (c) read back, and (d) deleted on revoke. Python stdlib only (subprocess or urllib).

Legend. **Verified** = read in official docs during this research (or run locally). **Unverified** = from memory or only secondary sources; confirm with `--help` before coding. Where a doc page was fetched but did not cover a detail, that is said explicitly.

## 0. Cross-cutting design rules for the sink interface

1. **Never put the secret in argv.** argv is visible to other local processes (`ps`) and shell history. 1Password docs say this literally: "Command arguments can be visible to other processes on your machine." AWS and GCP docs carry the same warning. Preferred channels, best first: stdin; a 0600 temp file (or `memfd`/FIFO); an env var for the child process only (still visible to same-user via `/proc/<pid>/environ` on Linux, so a weaker choice); HTTP request body.
2. **Tools that only accept the value in argv** (`bws`, `netlify env:set`, `security -w VALUE`, `az keyvault secret set --value`, `sops set`, `railway variables --set`, `cmdkey`): either use their REST API from Python instead (body, not argv), or use the file/stdin alternative where one exists, or flag the sink as "argv-exposed" and require explicit opt-in.
3. **Tagging model differs a lot.** Native tags/labels: 1Password, Bitwarden PM (custom fields only, no real tags; folders), AWS SM, GCP SM (labels), Azure KV (tags), Vault KV v2 (custom_metadata), Infisical (tags + secretMetadata), Keeper (custom fields), Proton Pass (extra fields). Notes/comment only: bws (note), Doppler (secret note, unverified syntax), Infisical (comment), `security` (-j comment), KeePassXC (Notes + custom attributes). None: `pass` (convention: put metadata in lines 2+ of the file), env-var hosts (Vercel, Fly, GH, CF, Supabase), `.env`/dotenvx, SOPS (sibling keys). Proposed KeyGal metadata record, stored in the best available place (tags, custom fields, note, or sibling JSON):
   `{managed_by: "keygal", site, account, created: "2026-12-04T10:00:00Z", key_id: "<row id on site>", recipe: "<site>"}`.
4. **Naming scheme for FIND.** Use a deterministic name so FIND works even when the backend has no tags: `keygal/<site>/<account>` (path style) or `KEYGAL__<SITE>__<ACCOUNT>` for flat namespaces (env vars, AWS names allow `/_+=.@-`; GCP only `[A-Za-z0-9_-]`, max 255; Azure KV names only `[A-Za-z0-9-]`). Tags then act as a second confirmation, not the primary key.
5. **Detection ladder per sink**: `shutil.which(bin)` (installed) -> a cheap authenticated read-only call with a short timeout (authenticated/unlocked) -> a no-op write permission check only on first use. Always run subprocesses with stdin closed or supplied, `timeout=`, and `--no-interaction`-style flags, because several tools block on a TTY prompt and hang an agent.
6. **Two classes of sink.** *Vault sinks* (hold the key long-term, support READ): 1Password, Bitwarden, bws, Doppler, Infisical, Vault, AWS/GCP/Azure, Keychain, secret-tool, pass, KeePassXC, Keeper, Proton Pass. *Deploy-target sinks* (write-only: value cannot be read back; FIND = name exists only): Vercel (sensitive), GH Actions, Cloudflare Workers, Fly, Supabase, Netlify (mostly), Railway (readable via API for owner). For deploy targets KeyGal can't "reuse an existing key" from the sink; it must keep the value elsewhere (a vault sink or Keychain) and use the deploy target only as a push destination.

---

## 1. Password managers and developer secret managers

### 1.1 1Password (`op` CLI)
Docs: https://developer.1password.com/docs/cli/ (now redirects to https://www.1password.dev/cli/), item-create https://www.1password.dev/cli/item-create/, service accounts https://www.1password.dev/service-accounts/use-with-1password-cli/, desktop app integration https://www.1password.dev/cli/app-integration/

**Three auth modes**
- **Desktop-app integration (human, biometric).** Settings > Developer > "Integrate with 1Password CLI". Any `op` command triggers a Touch ID / Apple Watch / Windows Hello / PolKit prompt. Verified: docs do not state session duration nor headless behaviour. Pitfall: an agent run from a terminal with no GUI session, or while the app is locked, blocks on a prompt. Errors `LostConnectionToApp` / "No accounts configured" mean the app is not running or the integration is off. `OP_BIOMETRIC_UNLOCK_ENABLED=true|false` toggles it. Not usable from Linux-side WSL (use Windows `op.exe`).
- **Service account (headless).** `OP_SERVICE_ACCOUNT_TOKEN=<token>`, CLI >= 2.18.0. Verified: supported commands include `op read`, `op run`, `op item`, `op document`, `op vault create`; unsupported: `op connect`, `op group`, `op vault edit`, most `op user`. `op item`/`op document` need `--vault` when the account sees more than one vault. Service accounts have hourly and daily request limits (values not on the page; see rate-limits page). Cost per command: `op item create` = 1 read + 1 write, `op item get` = 3 reads, `op item list --vault <id>` = 2-3 requests. Use IDs, not names, to save requests. Service accounts cannot see the Personal/Private vault (unverified here; widely documented), so the user must make a dedicated vault ("KeyGal") and grant it.
- **Connect server** (self-hosted REST, `OP_CONNECT_HOST` + `OP_CONNECT_TOKEN`). Overrides service-account env vars if both are set (verified). Needs Docker deployment; low priority for a desktop tool. REST: `/v1/vaults/{id}/items` CRUD (unverified details).

**Detection**: `which op`; `op whoami` (unverified for service accounts: docs point to `op user get --me` which shows type `SERVICE_ACCOUNT`); with app integration `op account list` / `op vault list` triggers the biometric prompt. Use `op vault list --format json` with a timeout of ~10s as the combined installed+authenticated probe.

**STORE** (secret not in argv, verified): build the item JSON in Python and pipe to stdin with `-`:
```
op item create --vault KeyGal --tags keygal,site:virlo - < item.json     # '-' reads template JSON from stdin
```
Obtain a skeleton with `op item template get "API Credential"`; fill `fields[]` (`{"id":"credential","type":"CONCEALED","value":...}`, plus custom fields `{"label":"site","type":"STRING","value":"virlo"}`, `created`, `account`, `key_id`). Verified: `--tags a,b` comma list, `--category`, `--title`, `--url`, `--vault`; assignment statements (`'field[type]=value'`) are argv-exposed so avoid them for the key. Stdin template combined with `--tags` is supported (assignment overrides template).
**FIND**: `op item list --vault KeyGal --tags keygal --format json` (flags `--tags`, `--vault`, `--categories`, `--format json` are standard; the item-list page returned 404 at the guessed URL so the exact flag list is unverified). Then filter by title `keygal/<site>/<account>` in Python.
**READ**: `op item get <id> --vault KeyGal --fields label=credential --reveal` or `op read "op://KeyGal/<item>/credential"` (service-account supported, verified). `op read` is the cheapest; prefer IDs.
**DELETE**: `op item delete <id> --vault KeyGal [--archive]` (`--archive` moves to Archive; flags unverified: item-delete page 404).
**Metadata**: tags (verified) + custom fields + URL field. Best-in-class.
**Pitfalls**: interactive biometric prompt; service account needs vault grant and `--vault`; many `op` commands print a "[ERROR]" and wait for signin if no auth; set `OP_FORMAT=json`; first write via app integration may prompt every call if the lock timer expired.
**Priority: 5/5.** Very popular with devs; stdin-JSON store is clean; native tags.

### 1.2 Bitwarden Password Manager (`bw`)
Docs: https://bitwarden.com/help/cli/ (verified).
- **Auth**: `bw login --apikey` with `BW_CLIENTID`/`BW_CLIENTSECRET` (verified) still needs `bw unlock` afterwards. `bw unlock --passwordenv BW_PASSWORD` or `--passwordfile <path>` (first line) returns a session key; export `BW_SESSION` or pass `--session`. `--nointeraction` disables prompts; add `--raw` to get just the key (`bw unlock --raw`). Session keys do not survive a new terminal and die on `bw lock/logout`. Users in an org via trusted devices cannot use the CLI to read vault data. FIDO2/Duo 2FA unsupported.
- **Detection**: `bw status` -> JSON `status` in `unlocked|locked|unauthenticated` (verified). KeyGal can only proceed when `unlocked`; otherwise tell the user to run `bw unlock` and set `BW_SESSION` (KeyGal shouldn't hold the master password).
- **STORE** (no argv secret, verified): `bw get template item | jq ... | bw encode | bw create item`. In Python: build item JSON, base64 it (that is all `bw encode` does), pass as stdin to `bw create item` (the CLI accepts the encoded JSON as arg or stdin; stdin form shown piped; verified by example). Item type 1 login (`login.password` = key) or type 2 secure note. Custom fields: `fields: [{"name":"site","value":"virlo","type":0}]` with type 0 text, 1 hidden, 2 boolean (verified), field syntax in JSON itself is unverified on the page but is the vault item schema.
- **FIND**: `bw list items --search "keygal/virlo" [--folderid <id>]` (`--search` AND filters, verified). No real tag concept: use a folder named "KeyGal" plus the name convention plus a custom field `managed_by=keygal`.
- **READ**: `bw get password <id>` (verified: errors if search matches more than one; use exact id) or `bw get item <id>`.
- **DELETE**: `bw delete item <id>` goes to Trash for 30 days; `--permanent` is irreversible; `bw restore item <id>` (verified).
- **Pitfalls**: needs `bw sync` after server-side changes (writes push automatically, verified); local state under `~/Library/Application Support/Bitwarden CLI`; lock timeout; large vaults make `list` slow; BW_SESSION must be passed to the subprocess env (not argv).
- **Priority: 3.5/5.** Popular, but the unlock/session step is the friction for agents.

### 1.3 Bitwarden Secrets Manager (`bws`)
Docs: https://bitwarden.com/help/secrets-manager-cli/ (verified).
- **Auth**: `BWS_ACCESS_TOKEN` env or `-t` (machine-account token). Headless friendly. Secrets Manager is a separate paid add-on for individuals/orgs (unverified pricing; free tier for personal exists per Bitwarden marketing, not checked).
- **STORE**: `bws secret create <KEY> <VALUE> <PROJECT_ID> [--note "<NOTE>"]`. **Verified: the value is a positional argument; the docs show no stdin option** -> secret ends up in argv. Workaround: use the Bitwarden Secrets Manager REST API (needs SDK-style key wrapping: client-side encryption with the machine account's key, so not realistic with stdlib). Treat `bws` as argv-exposed or skip.
- **FIND**: `bws secret list [PROJECT_ID]` returns JSON including key, note; filter in Python by key `KEYGAL__VIRLO__ACCOUNT`.
- **READ**: `bws secret get <SECRET_ID>`; `-o env|json|none|tsv`.
- **DELETE**: `bws secret delete <SECRET_ID>...`. **Edit**: `bws secret edit <ID> --value ...` (argv again).
- **Metadata**: `--note` free text (put the JSON metadata there); projects as grouping.
- **Pitfalls**: state files in `~/.config/bws/state` can keep a revoked token alive until expiry (verified); `bws secret list` older syntax `bws list secrets` is deprecated.
- **Priority: 2/5** (argv exposure + niche).

### 1.4 authsome
Repo https://github.com/agentrhq/authsome, PyPI https://pypi.org/project/authsome/ (verified existence; MIT; versions 0.2.x to 0.6.x seen, 0.6.2 yanked).
**What it is** (verified): an open-source, local-first credential broker/gateway for AI agents. You log in once (OAuth2 browser PKCE, device code for SSH/CI, or API-key entry via a "browser bridge"); credentials are encrypted at rest and refreshed; `authsome run -- <cmd>` routes the child through a local auth proxy that injects headers, so secrets stay out of the env. Has framework adapters (LangChain, OpenAI Agents SDK, Anthropic SDK, Cursor). Newer versions add an optional self-hosted Docker daemon (`authsome onboard --base-url`).
**Commands documented in the README (verified)**: `authsome onboard` (first-time setup, includes importing API keys from `.env`), `authsome login <provider>`, `authsome run -- <cmd>`. **Not documented in the README: any `store`/`get`/`list`/`delete` subcommand, stdin input, or metadata.** Docs site authsome.ai/docs and `authsome --help` may have more.
**Implication**: authsome is a proxy-injection tool keyed by provider definitions, not a generic secret store with a CRUD API. A KeyGal sink for it would at best be "write into `.env` then run `authsome onboard` import" (unverified that re-import is idempotent) or a provider-specific API-key `login`. **Unverified**: whether `authsome login <provider> --api-key -` exists. Recommend: investigate `authsome --help` on a real install before committing; otherwise treat as a *consumer* of the `.env` sink, not a separate sink.
**Priority: 2/5 until a non-interactive store command is confirmed.**

### 1.5 OneCLI
Repo https://github.com/onecli/onecli (Apache-2.0, YC-backed; star/download counts are self-reported, not verified). Not to be confused with the many forks listed under other owners.
**What it is** (verified): an open-source vault and HTTPS credential gateway for AI agents: "Store once. Inject anywhere. Agents never see the keys." A Rust gateway proxies agent HTTP calls and attaches the real key at the network layer; secrets are scoped to a host and a vault; per-tool permission (always allow / needs approval (3 min timeout) / never). Self-hosted dashboard at `http://localhost:10254`; Docker Compose.
**CLI (verified from README)**: `onecli status`, `onecli items`, `onecli check <METHOD> <URL>`, `onecli exec -- <cmd>`, `onecli request <name>` (asks a human to add a missing item), `onecli connect`, `onecli attach`. **No command creates, deletes or reveals a secret**; the page says "no command returns a secret value". Items are added via the dashboard. Connect uses a vault token `oc_connect_...` shown once.
**Implication**: no documented programmatic write API; the API server (TypeScript) "serves the dashboard, CLI, and SDK" but endpoints are not listed in the README (see `docs/self-hosting.md`, Node SDK repo; unverified). It cannot be a READ sink by design. It could be a STORE-only sink if a REST create endpoint exists (**unverified**). Note the repo's own CLAUDE.md mentions "TwoCLI" as a multi-agent gateway; could not verify what that is (possibly a hosted variant; not researched).
**Priority: 2/5** (hot topic for agent users, but no write API found).

### 1.6 Doppler
Docs: https://docs.doppler.com/docs/cli, https://docs.doppler.com/docs/setting-secrets (verified).
- **Auth**: service token piped on stdin `echo 'dp.st.prd.xxx' | doppler configure set token --scope /` (verified, avoids argv). Global `-t/--token` flag exists (argv exposure). Personal: `doppler login` is interactive/browser. A `DOPPLER_TOKEN` env var is the standard headless method (**not mentioned on the fetched pages; widely documented elsewhere, unverified here**). Service tokens are read/write-scoped to one config; a personal token can create projects.
- **Detection**: `which doppler`; `doppler me --json` or `doppler secrets --only-names -p P -c C --json` (unverified exact forms).
- **STORE** (verified): `printf %s "$KEY" | doppler secrets set VIRLO_API_KEY --silent -p P -c C` (stdin supported; `--silent` stops echoing the value; `--visibility masked|restricted`; `--type`). Interactive pitfall: `doppler secrets set KEY` with no stdin prompts (needs "newline then period" to finish).
- **FIND**: `doppler secrets get NAME --plain` (verified for read); list names: `doppler secrets --only-names --json` (unverified). Names are flat, upper-snake: use `KEYGAL_VIRLO_API_KEY`-style.
- **READ**: `doppler secrets get NAME --plain`; `doppler secrets download --no-file --format=json` (verified; without `--no-file` it writes an encrypted fallback file).
- **DELETE**: `doppler secrets delete NAME -y` (**unverified; the page did not cover delete**).
- **Metadata**: secret notes (`doppler secrets notes set`, **unverified**); no tags. Put metadata in a companion secret `KEYGAL_META_<NAME>` or the note.
- **Priority: 4/5.** Popular with indie devs, stdin store, simple. Flat namespace is the cost.

### 1.7 Infisical
Docs: https://infisical.com/docs/cli/reference-agents (long page; secrets section not read), API https://infisical.com/docs/api-reference/endpoints/secrets/create (verified for create).
- **REST create (verified)**: `POST /api/v4/secrets/{secretName}` (note: v4, name in path). Body: required `projectId`, `environment` (slug), `secretValue`; optional `secretPath` (default `/`), `secretComment`, `secretMetadata` (up to 50 key/value items), `tagIds`, `type` (`shared|personal`). Auth `Authorization: Bearer <JWT access token>`. Base URLs `https://us.infisical.com`, `https://eu.infisical.com`, or self-hosted. List/get/delete paths not on that page: expected `GET /api/v4/secrets` (query projectId, environment, secretPath), `GET /api/v4/secrets/{name}`, `DELETE /api/v4/secrets/{name}` (**unverified**, check llms.txt index https://infisical.com/docs/llms.txt).
- **Token**: machine identity Universal Auth: `POST /api/v1/auth/universal-auth/login` with `clientId`, `clientSecret` -> `accessToken` (**unverified path, standard**). CLI: `infisical login --method=universal-auth --client-id --client-secret --silent --plain` prints a token; `INFISICAL_TOKEN` env is the fallback (verified env name). `--silent` hides update notices (verified).
- **CLI**: `infisical secrets set KEY=value` is argv (unverified; there is a `--file` option, unverified); prefer REST from Python.
- **Metadata**: `secretMetadata` key/values + `tagIds` + `secretComment` (verified). Best native metadata among dev secret managers.
- **Priority: 3.5/5.** Strong open-source following, great metadata and REST; setup (project id, machine identity) is heavier.

### 1.8 HashiCorp Vault / OpenBao (KV v2)
Docs: https://developer.hashicorp.com/vault/api-docs/secret/kv/kv-v2 and https://developer.hashicorp.com/vault/docs/commands/kv/put (verified).
- **Auth**: `X-Vault-Token: <token>` header; `VAULT_ADDR`, `VAULT_TOKEN` env for the CLI (the fetched CLI page does not mention them; standard). Namespaces (Enterprise/HCP) via `X-Vault-Namespace` header (**not on the page; unverified**). Detection: `GET /v1/sys/health` (no auth, unauthenticated) then `GET /v1/auth/token/lookup-self` (auth check).
- **STORE**: `POST /v1/secret/data/keygal/virlo/acct` body `{"options":{"cas":0},"data":{"api_key":"...","site":"virlo"}}` (verified; `cas:0` = only if absent). CLI: `echo -n "$KEY" | vault kv put -mount=secret keygal/virlo api_key=-` (verified: `key=-` reads stdin; `@file` reads JSON file).
- **FIND**: `LIST /v1/secret/metadata/keygal/` (verified; in Python use `GET ...?list=true`; folders end `/`; token needs `list` on `metadata/`). Then `GET /v1/secret/metadata/<path>` to read `custom_metadata`.
- **READ**: `GET /v1/secret/data/keygal/virlo/acct` (latest; `?version=N`).
- **DELETE**: soft `DELETE /secret/data/<p>` (latest version) or `POST /secret/delete/<p>` `{versions:[..]}`; permanent `PUT /secret/destroy/<p>`; wipe everything `DELETE /secret/metadata/<p>` (all verified). For revoke use metadata delete.
- **Metadata**: `custom_metadata` via `POST /secret/metadata/<p>` `{"custom_metadata":{...}}`; PATCH with `application/merge-patch+json` for partial updates (verified).
- **Pitfalls**: KV mount may be v1, not v2 (check `GET /v1/sys/internal/ui/mounts/secret`); token TTL; `cas_required`. stdlib `urllib` is enough; no CLI needed.
- **Priority: 3/5** (popular in teams, rare for solo agent users; REST is easy).

### 1.9 AWS Secrets Manager
Docs: https://docs.aws.amazon.com/cli/latest/reference/secretsmanager/create-secret.html (verified), risk guide https://docs.aws.amazon.com/secretsmanager/latest/userguide/security_cli-exposure-risks.html (linked, not read).
- **Auth**: standard credential chain (`AWS_PROFILE`, env keys, SSO, instance role). Detection: `aws sts get-caller-identity` (unverified here, standard). Pure-stdlib HTTP needs SigV4 signing (doable but ~50 lines); simpler is `aws` CLI via subprocess. boto3 is a heavy dependency; avoid.
- **STORE**: `aws secretsmanager create-secret --name keygal/virlo/acct --secret-string file://secret.txt --tags Key=managed_by,Value=keygal Key=site,Value=virlo --description "..."` (verified options: `--secret-string`, `--tags` JSON or shorthand `Key=..,Value=..`, `--description`, `--kms-key-id`). `--cli-input-json file://req.json` also takes everything from a file (verified) so nothing sensitive is in argv. Use `file://` with a 0600 temp file. CLI also supports `--secret-string` from stdin? Not documented; use `file://`. Update an existing: `put-secret-value --secret-id ... --secret-string file://...` (unverified here, standard).
- **FIND**: `aws secretsmanager list-secrets --filters Key=tag-key,Values=managed_by Key=name,Values=keygal/virlo` (unverified syntax, standard) or `describe-secret --secret-id <name>` for an exact name.
- **READ**: `aws secretsmanager get-secret-value --secret-id <name> --query SecretString --output text`.
- **DELETE**: `delete-secret --secret-id <name> --recovery-window-in-days 7` or `--force-delete-without-recovery` (unverified here). A same-name create is blocked while a secret is scheduled for deletion; use force delete or a unique suffix.
- **Metadata**: tags (key 128, value 256 chars, case-sensitive; verified) + description (2048 chars). Note: tags can change IAM permissions (ABAC), verified warning.
- **Pitfalls**: costs about $0.40 per secret per month (unverified, from memory); CloudTrail logs request params except SecretString (verified); max 65536 bytes (verified); region mandatory.
- **Priority: 3/5.**

### 1.10 Google Secret Manager
Docs: https://docs.cloud.google.com/secret-manager/docs/creating-and-accessing-secrets, https://docs.cloud.google.com/secret-manager/docs/add-secret-version (verified in part).
- **Auth**: ADC / `gcloud auth login`; REST bearer from `gcloud auth print-access-token` (verified). Needs `roles/secretmanager.admin` to create (verified).
- **STORE**: two steps. Create container: `gcloud secrets create ID --replication-policy=automatic --labels=managed_by=keygal,site=virlo` (labels flag unverified; the labels docs page 404'd) or REST `POST https://secretmanager.googleapis.com/v1/projects/P/secrets?secretId=ID` with body `{"replication":{"automatic":{}},"labels":{...}}` (create verified, labels field is in the API schema, unverified here). Add value: `printf %s "$KEY" | gcloud secrets versions add ID --data-file=-` (verified; the docs themselves discourage `echo` pipelines due to history) or REST `POST .../secrets/ID:addVersion` with `{"payload":{"data":"<base64>"}}` (verified).
- **FIND**: `gcloud secrets list --filter="labels.managed_by=keygal AND name~virlo"` (unverified) or REST `GET .../secrets?filter=labels.managed_by%3Dkeygal` (unverified).
- **READ**: `gcloud secrets versions access latest --secret=ID`; REST `GET .../secrets/ID/versions/latest:access` -> base64 `payload.data` (unverified exact).
- **DELETE**: `gcloud secrets delete ID --quiet`; REST `DELETE .../secrets/ID`.
- **Metadata**: labels (lowercase letters, digits, `_` `-`; so dates must be encoded like `2026-12-04`; no colons/uppercase) + annotations (unverified).
- **Priority: 2.5/5.**

### 1.11 Azure Key Vault
Docs: https://learn.microsoft.com/en-us/cli/azure/keyvault/secret?view=azure-cli-latest (verified).
- **Auth**: `az login` (or service principal env); RBAC role "Key Vault Secrets Officer" (unverified here). Detection: `az account show`.
- **STORE**: `az keyvault secret set --name keygal-virlo-acct --vault-name V --file /path/secret --encoding utf-8 --tags managed_by=keygal site=virlo` (verified). **`--value` is argv; use `--file`.** Caveat: `--file` + `--encoding` saves a `file-encoding` tag (verified) and "`--value` cannot be used with `--file`". Also `--content-type`, `--expires`, `--not-before`, `--disabled`.
- **FIND**: `az keyvault secret list --vault-name V` (returns names, attributes, tags; **not values**, verified) then filter on tags in Python; `list-versions`.
- **READ**: `az keyvault secret show --name N --vault-name V --query value -o tsv` (`show`, `download --file` verified).
- **DELETE**: `az keyvault secret delete` is marked **Deprecated** in the doc table (verified), with a warning that with soft-delete on you cannot re-create the same name until purged: follow with `az keyvault secret purge --name N --vault-name V` (verified; needs purge permission and purge-protection off). Key point for revoke: names are blocked until purge.
- **Metadata**: tags (key/value), content type. Names: letters, digits, hyphen only (unverified, from memory).
- **Priority: 2/5.**

---

## 2. OS keystores and local file-based stores

### 2.1 macOS Keychain (`security`)
Verified locally (`security add-generic-password -h`, `man security`, macOS 24.6.0).
- **STORE**: `security add-generic-password -a <account> -s <service> -l <label> -j <comment> -U -w` with **`-w` as the LAST option and no value** -> prompts on the TTY (man page: "Put at end of command to be prompted (recommended)"). `-w VALUE` and `-p` are flagged insecure (argv). `-X <hex>` also puts the secret in argv. **Problem for non-TTY**: prompt reads from /dev/tty, not stdin, so a subprocess without a TTY fails or hangs. Options: (a) run via a pty (`pty` stdlib module, `pty.spawn`/openpty) and feed the password to the prompt twice (it asks to retype; unverified that retype prompt appears with `-U`); (b) accept argv exposure for a few milliseconds (what KeyGal does today, presumably); (c) use `ctypes` + Security.framework `SecItemAdd`/`SecItemCopyMatching` (stdlib, no argv, supports kSecAttrComment/label; verified API existence only from memory). Option (c) is the clean one. `-U` updates in place; `-T ""` removes the default app trust; `-A` allows any app (avoid).
- **FIND**: `security find-generic-password -a <acct> -s <service>` (exit 44 when not found, unverified) prints attributes; `-g`/`-w` prints password (triggers an access prompt dialog for items created by a different app).
- **READ**: `security find-generic-password -a A -s S -w`. First read from a different binary (e.g. python vs security) shows an "Allow / Always Allow" GUI dialog; blocks headless runs. Using the same `security` binary for write and read avoids it.
- **DELETE**: `security delete-generic-password -a A -s S`.
- **Metadata**: `-j` comment (put JSON here: site/account/created), `-l` label, `-D` kind (set to "KeyGal API key"), `-G` generic attribute. No tags. Can search by label/kind (`-l`, `-D`).
- **Pitfalls**: locked keychain prompts in GUI; `security` on SSH sessions fails if the login keychain is locked (`security unlock-keychain`); iCloud keychain not reachable via this CLI.
- **Priority: 4/5 (macOS only, already in KeyGal; fix the argv path).**

### 2.2 Linux Secret Service (`secret-tool`, libsecret)
Docs: man page `secret-tool(1)`, GNOME libsecret; **not fetched, all unverified, from memory.**
- **STORE**: `printf %s "$KEY" | secret-tool store --label="KeyGal virlo/acct" service keygal site virlo account acct managed_by keygal created 2026-12-04` (password read from stdin when not a TTY). Attributes are arbitrary key/value pairs (strings; the lookup key).
- **FIND**: `secret-tool search --all managed_by keygal` (prints attrs and secret; `lookup` prints only the secret for an exact attribute match).
- **READ**: `secret-tool lookup service keygal site virlo account acct`.
- **DELETE**: `secret-tool clear service keygal site virlo account acct`.
- **Metadata**: attributes are exactly the tagging mechanism. Excellent.
- **Pitfalls**: needs a running D-Bus session and an unlocked keyring (GNOME Keyring or KWallet's SS bridge); headless/SSH/servers often have none -> hangs on an unlock prompt; the package (`libsecret-tools`) is often absent.
- **Priority: 3/5 (Linux desktop only).**

### 2.3 Windows Credential Manager
Docs: Microsoft `cmdkey` and `CredWrite` API; **not fetched, unverified.**
- `cmdkey /generic:keygal/virlo /user:acct /pass:<secret>` puts the secret in argv; `cmdkey /list`, `cmdkey /delete:keygal/virlo`. cmdkey cannot read passwords back.
- Clean way from Python stdlib: `ctypes` calling `advapi32.CredWriteW`, `CredReadW`, `CredDeleteW`, `CredEnumerateW` (supports a `Comment` field and `TargetName` filter pattern `keygal/*`). No argv exposure. Or PowerShell `CredentialManager` module (third-party).
- **Priority: 2/5** (small share of coding-agent users; do via ctypes if Windows support arrives).

### 2.4 `pass` (the standard unix password manager)
Docs: https://www.passwordstore.org/ (man `pass(1)`); **not fetched, unverified.**
- **Auth/detect**: `which pass`; `pass` needs `~/.password-store` initialised with a GPG key; gpg-agent must have the key unlocked (pinentry prompt = interactive pitfall; with a passphrase-less key or a cached agent it is silent).
- **STORE**: `printf '%s\n' "$KEY" | pass insert -m -f keygal/virlo/acct` (`-m` multiline reads stdin to EOF; `-f` overwrites without prompting). Put metadata on lines 2+ (`site: virlo`, `created: ...`) as a de-facto convention (first line is the password; `pass-otp`/browserpass follow this).
- **FIND**: `pass ls keygal/` (tree output) or look at `~/.password-store/keygal/**/*.gpg` filenames; `pass grep` decrypts everything (slow, avoid).
- **READ**: `pass show keygal/virlo/acct | head -1`. **DELETE**: `pass rm -f keygal/virlo/acct`.
- **Metadata**: none native; in-file lines. Git integration auto-commits (if the store is a git repo) which records every change.
- **Priority: 2.5/5** (loved by CLI folks, small base).

### 2.5 KeePassXC (`keepassxc-cli`)
Docs: https://keepassxc.org/docs/ (man `keepassxc-cli`); **not fetched, unverified.**
- **Auth**: the DB password is read from stdin (first line) when stdin is not a TTY; or key file `-k`. No daemon; the CLI opens the .kdbx on each call (slow KDF, ~1s). Locking is not a concern (file-based), but concurrent writes with the GUI can conflict.
- **STORE**: `keepassxc-cli add DB.kdbx keygal/virlo -u acct --url https://virlo.ai -p` : `-p` prompts for the entry password (**interactive**). Reading both passwords from stdin means two lines (DB password, then entry password) (unverified behaviour). `keepassxc-cli edit ... --notes ...`, custom attributes are not settable from the CLI (unverified), so use Notes for metadata.
- **FIND**: `keepassxc-cli search DB.kdbx keygal` or `ls DB.kdbx keygal/`. **READ**: `keepassxc-cli show DB.kdbx keygal/virlo -a Password -q` (`-s` for protected attrs). **DELETE**: `keepassxc-cli rm DB.kdbx keygal/virlo` (moves to Recycle Bin; `rm` twice or empty the bin).
- **Pitfalls**: stdin juggling, DB password handling (KeyGal must not store it), GUI lock on file.
- **Priority: 2/5.**

### 2.6 dotenvx (encrypted .env)
Docs: https://dotenvx.com/docs/quickstart (only encrypt/run verified).
- Verified: `dotenvx encrypt [-f .env.production]` encrypts values in place; private keys go to `.env.keys` as `DOTENV_PRIVATE_KEY[_ENV]` (gitignore it); `dotenvx run -- <cmd>` decrypts and injects.
- Unverified: `dotenvx set KEY value` (writes an encrypted value; value in argv), `dotenvx get KEY`, `dotenvx get` for all, deleting a var (edit the file). From Python the `.env` format is simple; one could append `KEY=value` and call `dotenvx encrypt -k KEY` (flag unverified).
- It is a variation of KeyGal's existing `.env` sink with at-rest encryption. Metadata: comment lines above the var (`# keygal: site=virlo created=...`).
- **Priority: 3/5** (high interest, since it fixes plaintext `.env`; low effort if `set` works with stdin; verify).

### 2.7 SOPS (Mozilla/CNCF)
Docs: https://github.com/getsops/sops (**not fetched, unverified**).
- Encrypts values in YAML/JSON/dotenv with age/KMS/GPG. Python flow: decrypt to memory (`sops -d file`), merge, `sops -e` via stdin with `--input-type`/`--output-type` and `--filename-override` (all unverified), write back. `sops set file '["key"]' '"value"'` puts the value in argv. Read: `sops -d --extract '["key"]' file`. Delete: `sops unset` (unverified existence).
- Needs an age key (`SOPS_AGE_KEY_FILE`) or KMS creds; interactive only if `$EDITOR` mode used (avoid `sops file` edit mode).
- **Priority: 2/5** (for GitOps users; more machinery than dotenvx).

### 2.8 Keeper Secrets Manager (KSM)
Docs: https://docs.keeper.io/en/keeper-secrets-manager/ ; CLI page 404'd, **everything here is unverified, from memory**: `ksm profile init --token <one-time-token>` (device bound), Python SDK `keeper-secrets-manager-core` (PyPI), CLI `ksm secret get/list/notation`, create via SDK `secrets_manager.create_secret(folder_uid, record)`. Needs a pre-shared one-time access token and a shared folder; separate paid add-on.
- **Priority: 1.5/5.**

### 2.9 Proton Pass CLI (`pass-cli`)
Repo https://github.com/ProtonPass/pass-cli, docs https://protonpass.github.io/pass-cli/, blog https://proton.me/blog/proton-pass-cli. Brew formula `proton-pass-cli` (GPL-3.0-or-later). Available on paid plans (Pass Plus/Family/Professional and bundles) per Proton.
- **Verified**: `pass-cli login` exists; items via `pass-cli item create <TYPE>` (types: login, note, credit-card, identity, wifi, custom, ssh-key); `--vault-name` or `--share-id`; `--get-template` prints JSON; `--from-template FILE|-` reads **stdin** with `-`; templates accept `extra_fields` `[{kind: text|hidden|totp, title, value}]`; `item list [VAULT] --output json --filter-type --filter-state`; `item view pass://SHARE/ITEM[/FIELD]` or `--item-title/--item-id --field`; `item delete --share-id --item-id` is **permanent**; secrets can be injected via `pass://vault/item/field` references.
- **Unverified**: non-interactive login (PAT or env var; the fetched page covers only `pass-cli login`), tags (page says nothing about tags; use `extra_fields` for metadata).
- **Priority: 2.5/5** (new and trending, template-from-stdin is a clean fit; blocked on headless login confirmation).

---

## 3. Deploy-target sinks (write-only / not-readable)

For all of these, values cannot be read back by the API (or only sensitive-type ones cannot), so they cannot back FIND-and-reuse by themselves.

| Target | STORE (stdin) | FIND | DELETE | Auth / detect | Notes |
|---|---|---|---|---|---|
| **GitHub Actions** (`gh secret set`) | `gh secret set NAME` reads **stdin** if no `--body`; `--body` is argv; `-f .env` or `-f -` for bulk; `--repo OWNER/REPO`, `--env`, `--org`, `--user`, `--app actions\|codespaces\|dependabot\|agents` (verified, https://cli.github.com/manual/gh_secret_set) | `gh secret list [--repo ..] [--json name,updatedAt]` names only (verified list exists; value never returned) | `gh secret delete NAME` (unverified page; standard) | `gh auth status`; scopes `repo`, `read:org`; org secrets need `admin:org` (verified, https://docs.github.com/en/actions/...using-secrets-in-github-actions) | Value is encrypted locally with the repo's public key before upload (verified). No metadata. |
| **Vercel** (`vercel env`) | `vercel env add NAME --environment production < file` reads value from **stdin**; `--value` is argv; `--sensitive` (Secret type); `--force` overwrite, `--yes`, `--non-interactive`, `--token`, `--scope` (verified, https://vercel.com/docs/cli/env) | `vercel env list [--environment E]` | `vercel env remove NAME --environment E --yes` | `vercel whoami`; project must be linked (`.vercel/`) or use REST API `https://api.vercel.com/v10/projects/{id}/env` (unverified path) | Docs warn `echo val \| vercel env add` leaves value in shell history. Secret type values cannot be read back. Without `--environment` and a TTY it prompts to pick environments. |
| **Cloudflare Workers** (`wrangler secret`) | `echo -n "$K" \| npx wrangler secret put NAME --name WORKER` (stdin supported, verified); `secret bulk` reads JSON/.env file or **stdin** (up to 100) | `wrangler secret list` (names + type `secret_text`; `--format pretty`) | `wrangler secret delete NAME` | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` env (not on the page; standard, unverified); `wrangler whoami` | Each put/delete **creates and deploys a new Worker version immediately** (verified); use `wrangler versions secret put` to avoid. `--env` selects environment. |
| **Fly.io** (`fly secrets`) | `cat cert \| fly secrets set NAME=-` (stdin, piped only, max 64 KiB; verified https://docs.fly.io/flyctl/secrets-set); `--stage` avoids restarting machines, then `fly secrets deploy`; `-a APP` | `fly secrets list -a APP` (names, digests; unverified) | `fly secrets unset NAME -a APP` (unverified) | `FLY_API_TOKEN`; `fly auth whoami` | Default behaviour restarts the machines on each set; use `--stage` + one deploy. |
| **Supabase** (`supabase secrets`) | `supabase secrets set NAME=VAL --project-ref REF` (argv) or `--env-file file` (file route); stdin unverified | `supabase secrets list --project-ref REF` | `supabase secrets unset NAME` | `SUPABASE_ACCESS_TOKEN` (verified: replaces `login` in CI); non-interactive hosted commands need `--yes` or `SUPABASE_YES` (verified); the `secrets` section of the CLI page was cut off, so the exact flags are unverified | These are Edge Function secrets. Supabase MCP exposes `create_edge_function_secret` (seen in this environment) as an alternative. |
| **Netlify** | `netlify env:set KEY value` (argv; **unverified**) or REST `PATCH /api/v1/accounts/{account_id}/env/{key}` body (unverified) | `netlify env:list --json` | `netlify env:unset KEY` | `NETLIFY_AUTH_TOKEN`; `netlify status` | Not researched in depth. |
| **Railway** | `railway variables --set "KEY=VAL"` (argv; unverified), GraphQL API `variableUpsert` mutation with project token `RAILWAY_TOKEN` (unverified) | `railway variables --json` (readable) | `railway variables --unset`? (unverified) | `railway whoami` | Not researched in depth. Because reading is allowed, Railway could in principle support FIND. |

Deploy-target recommendation: expose them as optional "push" sinks only (STORE + DELETE + "exists?"), always with a vault sink as system of record. GH Actions, Vercel, Cloudflare, Fly are the likeliest for coding-agent users.

---

## 4. Suggested sink interface (what the research implies)

```
class Sink:
    name: str
    readable: bool                 # False for deploy targets
    def detect() -> Status         # NOT_INSTALLED | NOT_AUTHED | READY (+ human hint)
    def find(site, account) -> Optional[Ref]       # by deterministic name, then tags
    def store(site, account, secret, meta) -> Ref  # secret via stdin/file/body only
    def read(ref) -> str                           # raises if not readable
    def delete(ref) -> None
```
- `meta` = `{managed_by, site, account, created, key_id}`; each sink maps to tags/labels/custom fields/note.
- `Ref` is opaque and persisted in KeyGal's own key ledger (item id for 1Password/Bitwarden/bws/Infisical, name for the rest) so delete-on-revoke never has to search.
- A `find` hit is only reusable if the stored key still passes the recipe's `check` (the existing live check), otherwise treat as stale and replace (store with overwrite semantics: `cas`/`-U`/`--force`/put-secret-value).
- Run sink subprocesses with: `stdin=PIPE`, `env` scrubbed to only what the tool needs, `timeout=15`, `start_new_session=True`, and never log argv for sinks with value-in-argv.

## 5. Priority ranking (popularity among AI-coding-agent developers x ease of non-interactive CRUD)

Score = popularity (1-5) x ease (1-5) normalised to a /5 headline. "Ease" counts: stdin/file input, native tags, headless auth, FIND support, READ support.

| Rank | Sink | Pop | Ease | Headline | One-line reason |
|---|---|---|---|---|---|
| 1 | **1Password (`op`)** | 5 | 4 | 5 | stdin JSON template, tags, service accounts, `op read`; biometric prompt is the only snag |
| 2 | **macOS Keychain** | 4 | 4 | 4 | already used; fix via ctypes/pty to stay out of argv; comment field for metadata |
| 3 | **Doppler** | 4 | 4 | 4 | stdin store, `--plain` read; flat namespace, delete/notes unverified |
| 4 | **Vault / OpenBao KV v2** | 3 | 5 | 3.5 | pure REST, custom_metadata, list + soft/hard delete; fewer solo users |
| 5 | **Infisical** | 3 | 4 | 3.5 | REST with `secretMetadata` and tags; machine identity setup |
| 6 | **Bitwarden PM (`bw`)** | 4 | 2.5 | 3.5 | very popular; session/unlock friction; no tags |
| 7 | **GitHub Actions secrets** | 5 | 3 | 3.5 | stdin store, but write-only (push target only) |
| 8 | **dotenvx** | 3.5 | 3 | 3 | encrypts the existing `.env` flow; `set` and stdin unverified |
| 9 | **Vercel / Cloudflare / Fly env** | 4 | 2.5 | 3 | stdin supported, write-only, redeploy side effects |
| 10 | **AWS Secrets Manager** | 3.5 | 3 | 3 | file:// input, tags; needs AWS creds; cost per secret |
| 11 | Linux `secret-tool` | 3 | 3.5 | 3 | attributes = tags; needs a live D-Bus keyring |
| 12 | GCP Secret Manager | 2.5 | 3 | 2.5 | two-step create+version; labels |
| 13 | Proton Pass CLI | 2.5 | 2.5 | 2.5 | stdin template, but headless login unverified |
| 14 | `pass` | 2.5 | 3 | 2.5 | simple stdin; gpg pinentry; no metadata |
| 15 | Azure Key Vault | 2 | 2.5 | 2 | `--file` ok; soft-delete blocks re-create until purge |
| 16 | Bitwarden Secrets Manager (`bws`) | 2 | 2 | 2 | value only in argv |
| 17 | OneCLI | 2.5 | 1 | 2 | no documented write API; consumer/gateway, not a store |
| 18 | authsome | 2 | 1.5 | 2 | credential broker; no documented store CLI; consumer of `.env` |
| 19 | KeePassXC | 2 | 2 | 2 | interactive password prompts |
| 20 | SOPS | 2 | 2 | 2 | file-level encryption; heavy |
| 21 | Windows Credential Manager | 2 | 2 | 2 | ctypes only |
| 22 | Keeper KSM | 1.5 | 1.5 | 1.5 | token bootstrapping |
| 23 | Netlify / Railway / Supabase | 2.5 | 2 | 2 | mostly argv-only, not verified |

Suggested build order: (1) refactor `.env` and Keychain behind the Sink interface; (2) 1Password; (3) Doppler; (4) Vault REST; (5) Bitwarden `bw`; (6) GH Actions push sink; (7) dotenvx.

## 6. Things I could not verify (needs a quick `--help` or doc pass before coding)

- authsome: any CLI command that stores an API key non-interactively; where it stores files; metadata.
- OneCLI: any REST/CLI endpoint to create, list or delete items; "TwoCLI" (mentioned in KeyGal's CLAUDE.md) not found by search.
- 1Password: `op item list/get/delete` exact flags (docs pages for those 404'd at guessed URLs, note the docs moved from developer.1password.com to www.1password.dev); desktop-app session duration; whether service accounts can use the Personal vault; `op whoami` behaviour with service accounts.
- Doppler: `secrets delete`, notes, `DOPPLER_TOKEN`, JSON stdin.
- Infisical: CLI `secrets set/get/delete` syntax; list/get/delete REST paths; login endpoint.
- AWS: `list-secrets` filters, `put-secret-value`, `delete-secret` flags, pricing. GCP: labels flags, filter syntax, access endpoint. Azure: RBAC roles, naming rules.
- `security`: whether the `-w` prompt works over a pty without a TTY for a Python child; exit codes; ACL dialog behaviour.
- secret-tool, pass, keepassxc-cli, SOPS, dotenvx `set/get`, Keeper, Windows APIs, Netlify, Railway, Supabase secrets flags, `gh secret delete`, Vercel REST path, Fly `list/unset`: from memory or partial docs only.
- Proton Pass: non-interactive login and tag support.
- Pricing and star counts quoted from search summaries (OneCLI, Proton plan tiers) are secondary-source.

## 7. Sources

- 1Password: https://www.1password.dev/cli/item-create/ ; https://www.1password.dev/service-accounts/use-with-1password-cli/ ; https://www.1password.dev/cli/app-integration/
- Bitwarden: https://bitwarden.com/help/cli/ ; https://bitwarden.com/help/secrets-manager-cli/
- authsome: https://github.com/agentrhq/authsome ; https://pypi.org/project/authsome/
- OneCLI: https://github.com/onecli/onecli ; https://www.ycombinator.com/companies/onecli
- Proton Pass CLI: https://github.com/ProtonPass/pass-cli ; https://protonpass.github.io/pass-cli/ ; https://protonpass.github.io/pass-cli/commands/item/ ; https://proton.me/blog/proton-pass-cli
- Doppler: https://docs.doppler.com/docs/cli ; https://docs.doppler.com/docs/setting-secrets
- Infisical: https://infisical.com/docs/api-reference/endpoints/secrets/create ; https://infisical.com/docs/cli/reference-agents ; https://infisical.com/docs/llms.txt
- Vault: https://developer.hashicorp.com/vault/api-docs/secret/kv/kv-v2 ; https://developer.hashicorp.com/vault/docs/commands/kv/put
- AWS: https://docs.aws.amazon.com/cli/latest/reference/secretsmanager/create-secret.html
- GCP: https://docs.cloud.google.com/secret-manager/docs/creating-and-accessing-secrets ; https://docs.cloud.google.com/secret-manager/docs/add-secret-version
- Azure: https://learn.microsoft.com/en-us/cli/azure/keyvault/secret?view=azure-cli-latest
- macOS: local `security add-generic-password -h` and `man security` (Darwin 24.6.0); https://ss64.com/mac/security.html (summary only)
- GitHub: https://cli.github.com/manual/gh_secret_set ; https://docs.github.com/en/actions/security-for-github-actions/security-guides/using-secrets-in-github-actions
- Vercel: https://vercel.com/docs/cli/env
- Cloudflare: https://developers.cloudflare.com/workers/wrangler/commands/workers/
- Fly: https://docs.fly.io/flyctl/secrets-set
- Supabase: https://supabase.com/docs/reference/cli/supabase-secrets-set (page truncated before secrets section)
- dotenvx: https://dotenvx.com/docs/quickstart
