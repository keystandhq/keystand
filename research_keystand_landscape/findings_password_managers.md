# Findings: password managers (2026-12-12)

Collected by a research agent from official docs and source. "Unconfirmed" means not read at a primary source.
Unconfirmed for every tool: the exit code and message when locked or signed out, and the pricing tier needed for
CLI use. Usage ranking is the agent's estimate; no download counts were found.

## Summary

| Tool | Version | Secret via stdin, file or body | Tag and find | Delete | Verdict | Keystand adapter |
|---|---|---|---|---|---|---|
| 1Password `op` | v2.x (exact unconfirmed) | Yes: JSON template on stdin (`op item create -`) | Native `--tags` | `op item delete [--archive]` | Best fit | yes |
| Bitwarden `bw` | 2026.11.1 | Yes: base64 JSON piped to `bw create item`; also `bw serve` REST body | No tags; folder, custom field or notes | `bw delete item <id> [--permanent]` | Works; stdin form inferred from examples | yes |
| macOS `security` | macOS 15.7.2 | Yes: commands on stdin with `security -i` (tested) | Comment `-j`, label `-l` | `delete-generic-password` | Works | yes |
| `secret-tool` | libsecret main | Yes: reads stdin when not a tty (source) | Arbitrary attributes | `clear` | Best Linux option | yes |
| `pass` | 1.7.4 | Yes: `insert -m` reads stdin to EOF | Path plus body line | `pass rm` | Works | yes |
| gopass | v1.17.8 (verify) | Yes: stdin to `gopass insert` | Key:value body | `gopass rm` | Works | no |
| KeePassXC `keepassxc-cli` | 2.8.0 (may be stale) | Yes: `add -p` reads the entry password from stdin (source) | Group, title, notes; no tags | `rm` (recycle bin first) | Works; unlock with a key file | no |
| Proton Pass `pass-cli` | 2.8.1 | Yes: `item create login --from-template -` | No tags; dedicated vault or folder | `item delete` (permanent) | Works | no |
| LastPass `lpass` | 1.6.2 | Yes: `add --non-interactive` reads fields from stdin | Folder name only | `lpass rm` | Works; project looks low-activity | no |
| Keeper Commander | 18.1.12 | Partial: secret in command text fed on stdin with batch mode (unconfirmed) | Custom fields, folders | `rm` | Heavy Python dependency | no |
| Bitwarden Secrets Manager `bws` | 2.1.0 | No: value is a positional argument only | Project, `--note` | `bws secret delete` | Fails the rule; SDK might work | no |
| Windows Credential Manager | n/a | `CredWrite` API only; `cmdkey /pass` is argv | TargetName prefix, Comment | `CredDelete` | Needs FFI, not `cmdkey` | no |
| Dashlane `dcli` | 6.2649.1 | No write interface ("For now accessing your vault is read only.") | | | Not usable | no |
| NordPass | unconfirmed | CLI announced; docs blocked | | | Unconfirmed | no |
| Enpass | n/a | No official CLI | | | Not usable | no |
| RoboForm | n/a | No CLI found (shallow search) | | | Not usable | no |
| Apple Passwords / iCloud Keychain | n/a | No CLI or API; `security` reaches only the file keychain | | | Not usable | no |

Usage ranking (estimate): 1Password; Bitwarden; OS built-ins; pass and gopass; KeePassXC; LastPass; Keeper; Proton
Pass.

## 1Password `op`

- Docs: "Command arguments can be visible to other processes on your machine. If you're assigning sensitive values,
  use an item JSON template instead." and "You can also create an item from standard input using a template:
  `op item template get Login | op item create --vault Tutorial -`". Piping cannot be combined with `--template`.
  https://developer.1password.com/docs/cli/item-create.md
- Edit also takes stdin: `cat updatedLogin.json | op item edit oldLogin`.
- Read: `op item get <id> --fields label=password --format json`, or `op read op://vault/item/field`.
- Tags: `--tags a,b` on create and edit; `op item list --tags X --format=json`.
- Auth: desktop-app integration, or a service account token in `OP_SERVICE_ACCOUNT_TOKEN` (the manager's credential,
  not the secret).
- Service-account rate limits: Business 10,000 reads and 1,000 writes per hour per token; Teams, Families and
  individual 1,000 reads and 100 writes. Error "(429) Too Many Requests".
  https://developer.1password.com/docs/service-accounts/rate-limits.md
- Quirk: JSON templates don't support passkeys; editing such an item with a template overwrites the passkey.

## Bitwarden `bw`

- "bw create (item|attachment|folder|org-collection) <encodedJson>"; the documented examples pipe:
  `bw get template item | jq ... | bw encode | bw create item`. That stdin is read when the argument is omitted is
  inferred from the examples, not stated. https://bitwarden.com/help/cli/
- Edit: `bw get item <id> | jq ... | bw encode | bw edit item <id>`.
- No tags. Filters `--folderid`, `--collectionid`, `--search`. Whether `--search` matches custom fields or notes is
  unconfirmed.
- Delete goes to Trash for 30 days; `--permanent` is irrecoverable.
- Session: `BW_SESSION` env or `--session` (argv). `bw status` returns JSON with `unlocked`, `locked` or
  `unauthenticated`. `--nointeraction` avoids prompts.
- `bw serve` (default port 8087, localhost) is a REST API taking item JSON in the body.
- Quirk: `bw sync` is needed to see changes from other clients.

## macOS `security`

- man page: "-w password  Specify password to be added. Put at end of command to be prompted (recommended)"; "If the
  -i or -p options are provided, security will enter interactive mode and allow the user to enter multiple commands
  on stdin."
- Tested on a throwaway keychain (deleted afterwards): piping
  `add-generic-password -a acct -s svc -j "created-by-keystand" -w VALUE <keychain>` into `security -i` stored the
  item with no secret in the process's argv; `find-generic-password -j created-by-keystand` found it;
  `delete-generic-password -s svc -j ...` removed it.
- The secret is in the interactive command text, so that text must never be logged.

## `secret-tool` (libsecret)

- Source: `if (isatty (0)) value = read_password_tty (); else value = read_password_stdin ();`
  https://raw.githubusercontent.com/GNOME/libsecret/main/tool/secret-tool.c
- Attributes are arbitrary key/value pairs matched by `lookup`, `search` and `clear`. `clear` deletes every item that
  matches, so attributes must be exact.

## `pass` and gopass

- pass: "insert [--echo|--multiline] [--force] pass-name ... This will read the new password from standard in. ...
  If --multiline is specified, lines will be read until EOF". A locked gpg-agent may hang on pinentry (unconfirmed).
- gopass: "Read data from STDIN and insert (or append) to a secret". Exit codes: 3 exists and overwrite declined,
  12 could not encrypt, 18 stdin I/O error.

## KeePassXC `keepassxc-cli`

- `add db.kdbx entry -p` reads the entry password as a line on stdin (from `Utils::getPassword` in source). The
  database password is also read from stdin, so unlocking with `-k keyfile --no-password` is cleaner.
- `show -s -a Password db entry` reads back; `search` finds; `rm` moves to the recycle bin, then deletes.
- No tag or custom-attribute option in the man page. Concurrent writers to the same file are the caller's problem.

## Proton Pass `pass-cli`

- Docs example: `echo '{"title":"Test Login","username":"user","password":"pass","urls":["https://test.com"]}' |
  pass-cli item create login --share-id "abc123def" --from-template -`.
  https://protonpass.github.io/pass-cli/commands/item/
- `--password` exists but is argv. Update by `--field NAME=VALUE` is argv, so update means template or
  delete-and-recreate.
- No tag option or field search. Delete is permanent.

## LastPass `lpass`

- "lpass add [--sync=auto|now|no] [--non-interactive] {--name|--username,-u|--password,-p|--url|--notes|
  --field=FIELD|--note-type=NOTETYPE} NAME"; the flags choose which field comes from stdin.
- `lpass show -p NAME`, `lpass rm`, `lpass status`. No tags; folders through `group/item` names.

## Bitwarden Secrets Manager `bws`

- "bws secret create <KEY> <VALUE> <PROJECT_ID>". The clap definition is
  `Create { key: String, value: String, project_id: Uuid, note: Option<String> }` with no stdin or file variant.
  https://raw.githubusercontent.com/bitwarden/sdk-sm/main/crates/bws/src/cli.rs

## Keeper Commander

- `record-add --title "T" --record-type "login" [FIELDS...]` with fields on the command line. A search result says
  batch commands can be piped with `keeper --batch-mode -` (unconfirmed at the primary page). Device approval may
  block unattended use (unconfirmed).

## Windows Credential Manager

- `cmdkey /pass:<secret>` is argv. Win32 `CredWrite` keeps the blob in memory; it would need FFI. Not tested.
