# Keystand CLI reference

The command list of Keystand (`keystand`; `keystand --help` prints the usage, led by `keystand get <site>`; the lines
for working on Keystand itself, such as `serve` from a checkout, recipe and feed maintenance and the `gmail` note, show
only with `keystand help --all`, which also lists every command). `--to` takes a store's own name or its product name:
`--to 1password` is `op`, `--to bitwarden` is `bw`. `--to onecli:vault=V` and `--to authsome` deliver to OneCLI's
gateway and to authsome (write-only, experimental: list them in the global config first; [stores](stores.md)). The
Python build (`keystand-py`) was removed on 2026-12-08; its Gmail API commands (`gmail`, D27) were not carried over
(emailed codes are read by the extension, only to type them on a sign-in page), nor its unscoped legacy drive (any tab,
CSS selectors, agent `screenshot`): the drive surface is session-bound and works by snapshot refs.

## At a terminal

When a person runs `keystand`, `help`, `list`, `doctor`, `get`, `profiles` or `stores` at a terminal, the answer is laid
out to fit its width: what happened, what it means and what to type next. A pipe, a file, `--json` or `TERM=dumb` gets
the plain text instead (the format to script against is `--json`); `NO_COLOR` turns the colors off. Each stream is
decided on its own (`src/cli/ui.ts`, `screens.ts`).

## Commands

```
keystand start | stop                  # run Keystand in the background, now and at every login; or stop it
keystand serve                         # from a checkout: the same, in this terminal
keystand get <site> [--new] [--env .env] [--var NAME] [--to env,op:vault=Work] [--json] [--perm p1,p2] [--scope k=v]
                                     # reuse (ledger pointers) -> adopt (Keystand items in read-capable stores) -> mint
                                     # --perm/--scope: only keys recorded with them (src/core/perms.ts); a recipe
                                     # with permsAllowed (godaddy) ticks exactly those boxes on a new key (engine 8)
                                     # result: read_with[] (how the app reads each store: env_file | runner command |
                                     # deploy | none = "Keystand cannot make your app read this"); exit 2 before any
                                     # mint with action store_not_ready (store, reason, nothing_created, safe_to_rerun)
                                     # or name_taken (a Doppler/Infisical/.env name holds a value Keystand didn't
                                     # make: left alone; choose another --var, delete it there, or keystand import)
                                     # A run that stopped on a sign-in (the 4-minute wait, a site's sign-up questions,
                                     # or a step before the create click that found sign-in buttons instead) is exit 2
                                     # with action needs-login and human.action filled in; never "re-learn it" / heal
                                     # --json: hint is null (the masked display is in the text output and the
                                     # ledger only); the recovery store's copy is under backup[], not read_with[];
                                     # delivered[].write is written | already (already: kept for older readers); the
                                     # env row carries path (the .env's absolute path; output only, never the ledger).
                                     # While it waits on Chrome, one line on stderr every 30 s (also with --json).
                                     # A failure carries byHand / "add it by hand" only when Keystand can't make the
                                     # key (a broken or blocked recipe, no recipe), never on a safe_to_rerun failure.
                                     # A new key is named keystand-<project>-<4 random>, like keystand-myapp-k7f2
                                     # (tour: keystand-tour-<4>; rotate keeps the readable part, new suffix). No two keys
                                     # on a site share a name: a taken --label is refused before anything is made.
keystand get <site> --label NAME | --id ID   # pick a key by name (none -> mint with that name) / by id (never mints)
keystand get <site> --yes             # with no popup to ask in (Playwright, no Keystand extension) a new key needs a yes:
                                     # at a terminal it is asked; --yes gives it in advance (you, or your agent for you
                                     # after asking you; decided 2026-12-20). Sent as answered_by "flag", recorded in the
                                     # key's history as "mint approved by --yes", never as a person. Sent once.
keystand search [words] [--json]     # which API to use: sites by what they do (text to speech, llm, email), free tier
                                     # where known, and the get command; sites Keystand can't get a key from yet say so.
                                     # No words: the categories. keystand.search/1
keystand plan [<site|VAR>...] [--file list.txt] [--profile EMAIL] [--json]
                                     # no names: the env vars this project's code and .env files name
                                     # before a batch of gets: READY (reuse / sign in with ... and make one),
                                     # YOU FIRST (numbered steps), CAN'T, NOT LEARNED YET, then one deduplicated
                                     # "Before you start" checklist (helper, pairing, settings, approvals). Combines the
                                     # recipe and its level, the ledger (one live key -> reuse, like get), sites/access.json
                                     # (endToEnd, routes, blockers, humanSteps; missing -> recipe/registry facts only),
                                     # the settings for that profile and sites.json. VAR names map through recipe envVar,
                                     # envAliases and the pattern catalog. Read-only: no site, no tab, no mint.
                                     # Text: READY is one line per method ("sign in with Google if needed, then
                                     # make the key: a, b, c"); YOU FIRST names each site and the checklist steps it
                                     # waits for; the checklist holds every step, printed once.
                                     # keystand.plan/1 (schema/plan.v1.schema.json): status ok (all ready, nothing
                                     # blocking), partly_ready (startNow lists the ready sites an agent can get now;
                                     # the rest wait for the human) or needs_human (none can start).
                                     # Exit 0 ok or partly_ready, 2 needs_human, 1 error
keystand add <site> [--label L] [--account A] [--var V] [--to T] [--env F] [--prefix P] [--json]
                                     # a key you already have (everything else failed, or you made it by hand),
                                     # typed or pasted at a prompt with echo off: nothing shows, not even dots or a
                                     # length. Never from argv or an env var: a key on the command line is refused (and
                                     # treated as exposed). No terminal on stdin (an agent's shell, Claude Code's `!`)
                                     # -> exit 2 unless --stdin is given (piping from a password manager:
                                     # `op read op://Dev/x/credential | keystand add x --stdin`). Checked like a paste
                                     # in the popup (prefix, key pattern, the recipe's check on its own host), then
                                     # delivered like a mint (stores ready first, Keychain safety net, ledger row with
                                     # origin "manual", owner unknown). Prints the variable, the hint and where it went
keystand add <site> --from-clipboard [--clear-clipboard|--keep-clipboard]
                                     # read the clipboard once (pbpaste; wl-paste, xclip or xsel), then offer to clear it
keystand add <site> --browser [--profile EMAIL] [--wait SEC]
                                     # safest: a paste box in the Keystand popup ("Add your <site> key"); the key goes
                                     # popup -> extension -> helper (POST /manual, single-use token) and never through
                                     # this terminal; the command waits (default 600 s) and prints the outcome
keystand label <id|prefix> NEW [--json]  # rename in the ledger (keystand.label/1); unique per site+account among live keys
keystand perms <key_id|site> [--set p1,p2] [--add p] [--rm p] [--scope k=v] [--unscope k] [--json]
                                     # show/record a key's perms and scope (not checked with the site)
keystand consent [withdraw] [--json] [--yes]  # allow Keystand to use your Chrome (Enter for yes at a terminal; the Playwright way needs it)
                                     # --yes with no terminal: your agent answers for you after explaining the steps
                                     # (2026-12-20): the checklist first, the row says answeredBy "agent"
keystand terms <site> [--full] [--json]   # what signing up for the site means agreeing to, in Keystand's own words; what
                                      # nobody watched is "not checked yet". --full: the site's recorded wording and links
keystand pair playwright   # finds the Chromes that have the Playwright Extension (Chrome, Beta, Canary, Chromium, any running --user-data-dir); several: asks which
# no extension in that profile: opens its Chrome Web Store page there, waits for "Add to Chrome", then goes on (macOS, Windows)
# then it waits for the token: click Copy in the extension (puzzle-piece icon > Playwright Extension > Copy) and Keystand
# takes it from the clipboard, or paste it at the hidden prompt under those lines; whichever comes first (docs/browser-backend.md)
keystand pair playwright --profile Default --chrome-dir "C:\chromes\work"   # or name the Chrome: its profile folder and its user-data folder
keystand pair playwright --profile "Profile 1"   # the token goes to the Keychain / Credential Manager / secret-tool
keystand pair playwright --to file:PATH|doppler:project=P,config=C|keychain   # or choose where
keystand setup [--json] [--yes [--autonomy 1|2|3] [--browser extension|playwright]]   # once per machine: consent, which way drives Chrome (the Keystand
                                     # extension, Enter, or the Playwright Extension; macOS/Windows; asked once while
                                     # nothing is paired), what agents may do without asking, and
                                     # Bash(keystand:*) in Claude Code's permissions.allow after a TTY yes
                                     # (--json / no terminal: report + snippet + checklist, writes nothing; docs/setup.md)
                                     # --yes with no terminal: your agent answers consent and the 1/2/3 choice (default 1)
                                     # after explaining the steps, recorded answered_by "agent"; never the Claude Code rule;
                                     # Chrome: --browser extension|playwright is the user's answer (default
                                     # extension, the Keystand extension; playwright on macOS/Windows only); the
                                     # checklist prints first, before anything is recorded. Exit 2 at a terminal
                                     # while Keystand isn't running or there is no consent (every step left is listed)
keystand tour [deepgram|weather] [--city NAME] [--profile EMAIL] [--json] [--reset]
                                     # first run: get a first key, then use it once (docs below). Deepgram says one
                                     # line (audio saved under ~/.keystand/tour, Play button on the setup page);
                                     # WeatherAPI gives the weather where you are. --json / no terminal: the steps
keystand init [path] [--yes] [--json]  # scan a repo or app folder -> keys needed, vault, run command; writes .keystand.json on y/--yes
             [--store S] [--wiring runner|env] [--apply-wiring] [--op-vault V]
                                     # also: how secrets are stored/read now, a recommended store with reasons, the
                                     # run-script diff for the vault's runner (applied only with --apply-wiring or a
                                     # TTY yes, and only when the store is ready), and whether every name the code
                                     # reads is provided (docs/onboarding-init.md). No path: the nearest folder with a
                                     # .keystand.json or app manifest, up to the git root (monorepo apps).
                                     # op:// references naming a vault: proposed as stores.op.vault (JSON op_vault:
                                     # found, proposed, sentence, choices), written only with --op-vault V (or a TTY
                                     # yes); several vaults: listed, none picked; a pending choice exits 2
keystand copy <id|label|VAR|--all> --from S --to T [--migrate] [--include-untracked] [--site S] [--yes] [--json]
                                     # copy keys between stores through their adapters (keystand.copy/1); a plan
                                     # (exit 2) unless confirmed; --migrate removes the source only after the target
                                     # is verified and only a copy provably Keystand's; untracked .env keys need a TTY
                                     # yes or --include-untracked --yes and are recorded as imported
keystand up [--dry-run] [--json] [--new]   # get every site in .keystand.json: reuse pass, one readiness gate, then mints
                                     # (results carry read_with[]: how the app reads each store; a store that isn't
                                     # ready -> action store_not_ready with store, reason, nothing_created)
keystand stores [--json]                # every store: installed / ready / mode, one next action per line
keystand doctor [--json]               # is Keystand running, is Chrome paired, config, Keychain, stores, pending work
                                     # (+ one warning when a newer CLI is released, with the update command).
                                     # The ledger line counts keys, not pending rows; an interrupted mint (a
                                     # pending row older than 10 minutes: the run may have made a key) is one
                                     # warning naming each site, date and row id, with `keystand forget <id>` for
                                     # a row whose keys page shows no stray key; a younger one is "being made now"
keystand update [--check] [--json]     # update Keystand. Install-script installs (~/.local/bin): when the signed
                                     # feed names a newer release, download the release the signed
                                     # feed names from github.com/keystandhq/keystand, verify it like install.sh
                                     # (both SHA256SUMS signatures by the pinned release key, then the archive's
                                     # SHA-256; any failure changes nothing, exit 1), swap in keystand,
                                     # keystand-helper and ~/.local/share/keystand/extension, restart the helper
                                     # when it runs at login, ask the extension to reload. src/core/self_update.ts
                                     # Homebrew, npm or a checkout: prints its command (brew upgrade keystand |
                                     # npm install -g keystand | git pull [&& deno task compile]); exit 0.
                                     # --check: the report only (this CLI and each connected extension against the
                                     # latest released versions; downloads and changes nothing). --install: the
                                     # 1.0.2 spelling, same as the plain command.
                                     # --json: report only: keystand.result/1 + `versions` (keystand.versions/1)
keystand settings [--json] [--profile EMAIL]   # every setting (sign-in and approvals): effective value and where each
                                     # came from (default / global / profile / project); no --profile: global + each profile's own.
                                     # Text: plain words by group ("Create accounts  no"), the raw name, value and
                                     # source dimmed beside (docs/settings.md); --json unchanged
keystand settings set <name> <value> [--profile EMAIL]   # sign_in, sign_up, accept_terms, email_codes, magic_links on|off;
                                     # sso_providers google,github|none; mint_approval popup|terminal|trusted;
                                     # revoke_approval popup|trusted_own|trusted; delete_click_approval, recipe_review
                                     # popup|trusted; consent basic_only|any. --profile: that Chrome profile only
keystand settings set --all trusted-defaults [--profile EMAIL]   # sign-in/up, terms, codes, links on; mint trusted,
                                     # revoke trusted_own, delete clicks trusted: one yes (not consent any)
keystand settings unset <name> --profile EMAIL | --all-profiles   # drop a profile's own value (follows global again)
keystand settings set anonymous_telemetry off   # no anonymous usage events from this machine (per machine; on again:
                                     # you at a terminal). Also KEYSTAND_TELEMETRY=0 or DO_NOT_TRACK=1. Recipe request
                                     # counts and search terms are separate (docs/telemetry.md)
keystand telemetry show [--json]       # the exact anonymous usage event the last command sent
keystand telemetry status [--json]     # on or off, and why (setting, project, env)
                                     # loosening any profile's effective value: you at a terminal, typing "yes", or
                                     # --yes with no terminal from your agent after explaining it (recorded in
                                     # config.json answers as "agent"); --json, env vars, .keystand.json alone: never;
                                     # tightening works anywhere. Global config only;
                                     # .keystand.json may only tighten
keystand signin [--route sso|email|autofill|auto] [--email-from SENDER] [--json]
                                     # drive: sign in on the session's tab with the policy-gated routine get jobs use
                                     # (SSO + this profile's account in the chooser, emailed code or link, a
                                     # Chrome-filled password; sign-up only with sign_up). Prints fixed events
                                     # (`signin: <route> ok|stopped (<reason>)`), never page text. --email-from: the
                                     # code's sender when the recipe has no signIn.emailCode.from; without it the
                                     # email route finds the sender after its own send-code press and prints
                                     # `sender: <domain>` (learn finish writes it into the recipe)
keystand sync [<id>] [--json]          # retry failed deliveries/deletions (run inside the project for .env)
keystand where <id|label> [--json] [--no-scan] [--no-git] [--repo [path]] [--in PATH...]
                                     # deliveries checked live + store listings + local scan (path/line/var/id only)
keystand where --repo [path] [--json]  # every key name the repo needs/has -> store -> ledger key + certainty
keystand where --backfill              # fingerprints for older ledger rows (values read in memory)
keystand rotate <id|label> [--dry-run] [--grace 3d] [--include-unconfirmed] [--redeploy] [--repo P] [--json]
keystand rotate --expiring 14d | --finish | --resume [id]   # keystand.rotate/1; exit 0/2/3/1 (id: unique id/prefix/label)
                                     # a one-key site (recipe oneKey, e.g. maptiler): the old key is revoked on the site FIRST
                                     # (stores untouched), then created again; no grace period; a failed create is never retried
keystand list [--json] [--perm p] [--scope k=v] [--label glob] | import [--label] [--perm] [--scope]
                                     # ledger (destinations, pending, expiry, last check, perms); import = Keychain + ledger (Keychain off: the chosen stores that can read it back, else exit 2)
                                     # text line: [perms: ...] ("not recorded" when unknown) and one history line
                                     # ("signed in with Google; approved by your settings"); --json: hint is null
keystand list --check                  # check every key first (through the helper), then list
keystand list [--local]                # also keys known only from vault facts ("read from 1Password"; --json: fromVaults)
keystand list --tag sign_in            # tags are read from the key's history and source, never stored: sign_in, sso,
                                     # sso_google, email_code, magic_link, accept_terms, basic_consent, auto_approved,
                                     # autonomous (api-created); the human form works too ("terms accepted")
keystand check [<id>|<site>] [--json]  # validity via the recipe's check endpoint -> ledger validity/checkedAt
                                     # (invalid only after two "unauthorised" answers 10+ min apart: checkFailedAt)
                                     # also keys known only from vault facts (readFrom); writes back only invalid -> live
keystand get|revoke … --dry-run        # keystand.dryrun/1: recipe, profile routing, stores, ledger; no job, nothing done
keystand skill-md                      # print skills/keystand/SKILL.md
keystand match <id>                    # find this key's row on the site (mask fit / site key ID / rowText); shows the finder's tools for the best row and what a revoke would do;
                                     # marks it revoked-on-site only when the list carries site ids, ours is missing and no row shows
                                     # our mask or name (a list without ids never proves gone; since 1.1.7)
keystand match <id> --pick [--json]    # a human at a terminal picks the row (strong, never certain); pre-selects
                                     # the row with the vault's site key id; needed once per key adopted
                                     # from a vault before rotate/revoke (else needs_human, reason confirm_row)
keystand revoke <id> --yes [--sure] [--json]    # revoke on the site; the row is found by the simple finder (docs/revoke-simple.md):
                                       # a clear match deletes with no question; a low-probability best row asks once ("are you sure":
                                       # a typed yes at a terminal, or --sure, from you or the agent you are driving);
                                       # with no popup to ask in, the revoke's own yes: typed at a terminal, or (no
                                       # terminal, or --json) the --yes on this command, recorded as "revoke approved by --yes";
                                       # that includes a key Keystand didn't make that was used recently (the per-key yes;
                                       # accepted by the maintainer 2026-12-20): --json without --yes shows its card first;
                                       # a tie lists the candidates for `match --pick`; a key
                                       # already gone from the site is recorded as revoked; a list that never loads, for a key
                                       # whose own `check` already says dead (invalid, two answers, made 10+ minutes after the mint),
                                       # is closed as revoked with action "closed-dead" (no row was pressed or seen; not a deletion
                                       # claim; matchedBy "dead-check"); unknown or valid never; keystand.result/1
                                       # a pending-<8 hex> id (an interrupted get): needs_human, reason pending_row, nothing runs:
                                       # Keystand never stored that key; look on the keys page for the name it chose, delete it
                                       # there, then `forget <id> --yes` (or revoke the live key of that name it points at);
                                       # `match` on a pending id says the same (since 1.1.7)
keystand revoke --site <site> --discovered [--account A] [--json]
                                     # keys Keystand didn't make (decided 2026-12-17): runs `discover <site>` (read-only), lists the
                                     # live found keys (name, the mask as the site shows it, created / last used when
                                     # known, "revocable" = pinned by the site's own key id, else "revoke by hand"), then at a
                                     # terminal asks y/N per revocable key (it says "used N days ago; apps using it will stop
                                     # working") and revokes each yes one at a time through the normal revoke (never retried).
                                     # --json or no terminal: the list (keystand.revoke-found/1) and exit 2, nothing revoked.
                                     # `revoke <id>` of one found key at a terminal asks the same question; a standing
                                     # revoke_approval never answers it for a key used in the last 30 days
                                     # delivered[].result per copy: deleted|absent|superseded|left_alone (another value
                                     # there now: nothing deleted, pointer dropped, `why`); AWS copies note the recovery window
# several machines (docs/multi-machine.md; both builds):
keystand adopt --from <store> [--json]        # ledger rows from a vault's key facts (keystand.adopt/1): no row identity,
                                            # via vault:<store>, history + an adopted event; each item's id checked against its value
keystand facts export <file> [--json]         # facts + full history of every key, 0600; no values, hints, hashes, paths, siteRecord
keystand facts import <file> [--json]         # rows with status `elsewhere`: listed, never used, checked or revoked here
                                            # (`facts`, not `ledger`: `ledger export|import` is the SQLite <-> JSON sync)
# global config "machine_label": "laptop" names this machine in facts and history (default: the short hostname)
# recipes (lint/list/show/rm/submit/bundle don't need the helper; pull asks it):
keystand recipe lint [files] [--user]  # the rules every shared recipe passes (exit 1 on errors)
keystand recipe list [--json]          # every usable recipe: source, feed version, level, what it shadows
keystand recipe show <site>            # the exact recipe `get` would run, with its meta
keystand recipe probe-check <site>     # its check with a made-up key: 401/403 exit 0, 2xx (public) exit 1, else 3
keystand recipe test [<site>|--all] [--json [--with-account]] [--dry-run]   # canary (recipe test <site> [--v2]: the v2 engine)
keystand sites test …                  # alias of recipe test
keystand recipe rm <site>              # delete your own recipe so the official one takes over
keystand recipe submit <site>          # scrubbed JSON + prefilled issue link (a lead for the maintainer)
keystand recipe pull [--snapshot extension/]   # fetch + verify the feed now (= keystand feed pull)
keystand recipe bundle [--out dist/] [--include-drafts] [--version N] [--commit SHA]   # build recipes.json (CI;
                                     # version and commit from the flags; tools/feed_publish.ts also signs)
keystand recipes                       # alias: site names only
keystand get <site> --creator [--paste] [--account LOGIN]
                                     # sites whose keys are minted through their own API from a master key (recipe
                                     # apiMint) always take two explicit steps (decided 2026-12-20 by the maintainer:
                                     # "Important to standardize"): step 1, `get <site> --creator`, makes or checks
                                     # the master key (through the browser recipe; same consent, settings and
                                     # approvals as any key; an agent may ask); step 2, `get <site> ...`, mints the
                                     # key you want through the API with it and never opens a browser (no master key
                                     # yet: needs_human, the exact step-1 command in human.then). The master key goes
                                     # to the project's stores like any key, under its own variable, never printed,
                                     # never handed out. --paste: a person gives it at a hidden prompt instead (stdin
                                     # must be a terminal; otherwise needs_human, reason paste_needs_tty, nothing
                                     # read). Today only cloudflare has one; any other site answers an error.
keystand get cloudflare --creator [--account LOGIN|ACCOUNT] [--profile P] [--paste]
                                     # step 1: Keystand's token creator (User > API Tokens > Edit), one per Cloudflare
                                     # login, as CLOUDFLARE_TOKEN_CREATOR (never CLOUDFLARE_API_TOKEN, so an app never
                                     # picks it up); records its account ids (a creator that can't list them: read
                                     # from dash.cloudflare.com in its Chrome profile). A creator
                                     # label as --label is an alias of --creator. One creator per login / Chrome
                                     # profile: --profile and --account pick it (strict, both steps). Its label:
                                     # ks-cf-1, ks-cf-2, ... (the next free index; the login is in the ledger, not
                                     # the name); older keystand-creator[-<profile>] / keystand-token-creator ones
                                     # keep working
keystand get cloudflare [--preset wrangler | --perm p,...] [--scope account=,zone=,ttl=,ip=] [--label L]
                       [--account LOGIN|ACCOUNT]
                                     # step 2, through the API (no browser). No creator for that login: needs_human,
                                     # reason cloudflare_creator_needed, human.then `keystand get cloudflare --creator
                                     # [--account X]`. --account / --scope account= choose among several creators.
                                     # no --perm = the wrangler preset (a broad token wrangler can use:
                                     # Workers, routes, KV, R2, D1, Pages, Queues, tail, Zone/Zone Settings/DNS/SSL,
                                     # Email Routing, Account Settings/User Details/Memberships Read; groups the
                                     # account lacks are skipped and named in notes); 90 days; also writes
                                     # CLOUDFLARE_ACCOUNT_ID (public) next to CLOUDFLARE_API_TOKEN in the .env
keystand cloudflare ids [--account LOGIN] [--json]   # the account ids Keystand can find; what the creator can read
keystand reload                        # reload the extension after code changes (the helper asks it)
keystand autostart on|off|status       # start Keystand at sign-in (LaunchAgent, systemd user unit, Windows Scheduled Task); setup asks once
# drive mode (an agent learns a site; inside `session start <site>`, by snapshot refs):
keystand info | open <url> | snapshot | look | rows | click <ref> [--mint] | fill <ref> <value>
                                     # a plain click on a create-key control ("Create API Key", "+ New" on a keys
                                     # page) is refused (409 needs-mint): use --mint, which a human approves.
                                     # Every open/click/fill passes the learn step check (403 drive-refused): no
                                     # delete/revoke/billing/members-like click (a key row's delete is rowclick), no
                                     # fill into an email/URL/webhook field, nothing a human can't see. Page text in
                                     # answers and errors is one line, capped; text addressed to an AI is removed
keystand session start <site> --domains a.com,b.com   # a new site's hosts, or hosts added to a known site's (a redirect
                                     # host); this session only, same checks (no mail/bank/provider/platform/IP)
keystand session status [--session NAME]   # the session's tab: active, visible, window, what happened to it (docs/tabs.md)
# --session NAME (any case; stored lowercase): this agent's own session and tab, for session, drive and learn commands
keystand readkey [--prefix P] [--var V] [--env F] [--to T] [--label L]   # the key the approved `click <ref> --mint`
                                     # made, into the stores; only a key that appeared after that click counts
keystand rowclick <siteKeyId> "<text>" [--confirm text|NONE] [--name KEYNAME]   # delete/revoke-like text: approved in
                                     # the popup; an id the row shows only as text (rows: textIds) needs --name, the
                                     # key's name, in that one row and no other
keystand openlink "<text>" | tabs | closetabs [hosts] | tidytabs | clear   # the session's domains only
keystand save <site> [--var V]         # write your own recipe from the learn session (= learn finish)
keystand pair <code> | pair list | pair revoke <profile|--all>   # pair the extension with this helper: <code> is
                                     # the 6-digit code in the Keystand extension's popup (or its setup page);
                                     # `pair` / `pair list` with nothing paired lists both ways (this one and
                                     # `pair playwright`), how to get each, and both pair commands
keystand signin [--route sso|email|autofill|auto] [--email-from S]   # sign in on the session tab (policy-gated)
keystand debug screenshot <file.png>   # human only: a PNG of the session tab, keys covered
# learning and healing (docs/recipes.md#teaching-a-new-site)
keystand learn start <site> [--start-url U] [--domains D] | learn mint <ref> [--prefix P] | learn finish [--env-var V]
keystand learn test <site> [--done] | learn undo | learn show
keystand heal <site> [--scope k=v] | heal apply <ref>   # replay up to the mint; fix a broken step (your copy only)
keystand recipe lint [files] [--user] [--strict] [--tier local|community|verified] [--json]
keystand recipe convert [files] [--out DIR] [--check] | recipe import <recording.json> --site S --mint N
keystand recipe show <site> | recipe list [--json]
keystand brief lint [files] [--json] | brief show <site> | info <site> [--json]   # per-site docs facts
keystand feed pull                     # fetch + verify the signed feed now
keystand feed blocklist [--json]       # the signed block list in force here (read-only; docs/recipes.md "The block list")
# agents and integrations
keystand mcp                           # the MCP server on stdio (claude mcp add keystand -- keystand mcp)
keystand webmcp mint <tool>            # a site's own WebMCP create-key tool (KEYSTAND_WEBMCP=1; approval)
keystand skill-md                      # print the agent skill
# key lifecycle (docs/key-lifecycle-ux.md)
keystand discover | identify | link | track | replace   # keys you made yourself: find, pin, track, replace
keystand match <id> [--pick] | resolve <id> | forget <id|label> [--yes] [--revoked-by-hand] [--json]
keystand ledger …                      # the SQLite ledger: status and its sync with ledger.json
keystand telemetry show [--json] | telemetry status [--json]   # the anonymous usage events queued here
keystand teardown [--revoke-keys] [--remove-data] [--json]   # dry run: what Keystand made and what would go (docs/teardown.md)
keystand unstick [--now] [--profile EMAIL]   # free a Keystand extension stuck on a job
keystand help <command> | <command> --help   # what a command does, its flags and examples
keystand licenses | permissions | --version
```

## The first-run tour

`keystand tour` takes a new user from install to a first key and a result they can see or hear. It picks for you: a tour
whose site already has a Keystand key (instant), else the first of Deepgram (hear it) and WeatherAPI (ask it the
weather) that this Chrome profile can use, and says why. The key comes from `keystand get` as always, so every approval
applies (`mint_approval`, and `sign_up` is off until `keystand setup`'s yes: with no account on the site it returns
`needs_human` with the exact sentence for the user). Then the CLI itself makes one call with the key, read through the
same store path `keystand check` uses and sent only in a request header (Deepgram `Authorization: Token`, WeatherAPI
`key`), never printed or put in a URL, argv or env.

- **Deepgram**: text-to-speech says "Welcome to Keystand. Autofetch hundreds of API keys in a fast and secure way." The
  mp3 is saved to `~/.keystand/tour/welcome.mp3` (not a secret) and handed to the helper, so the Keystand setup page in
  Chrome shows a Play button (autoplay needs a click). Without the extension, open the saved file.
- **WeatherAPI**: `current.json` with `q=auto:ip` (WeatherAPI finds you by IP; no location permission). One line: "It's
  11°C and cloudy in Chicago." No usable location: `keystand tour weather --city NAME`.
- A failed demo call (401, 402, 429, 5xx, timeout) is one plain line that says the key was delivered; a free-tier limit
  is said to be one. Exit 3 (`partial`): key delivered, demo failed.
- **State** is `tour` in `~/.keystand/setup.json` (`state` not-started|in-progress|done, `stage`, `site`, `at`; other
  fields are kept). It turns `done` after the first successful demo; `--reset` starts over. The helper shows it, with
  the number of active keys, to the setup page and popup. First time = not done and no active key.
- **Agents**: `keystand tour --json` (or no terminal) prints `keystand.tour/1` with two `steps`
  (`[{id, say, run?, expect}]`): `tour` runs `keystand tour <site> --json` (it gets the key itself; exit 2: relay
  `human.action`, wait for the user, run `human.then` once, never in a loop), then `tell-user`.
  `keystand tour <site>
  --json` returns `instant` (a key Keystand already had; the same meaning in both outputs),
  `delivered_to` (also on the instant path, from the ledger, with the .env's absolute path), `tell_user` (the sentence
  for the user: where the key is, with that path) and `line` or `audio.path`; its `steps` hold only what is left (tell
  the user).

## Several Chrome profiles

- Keystand can be loaded in more than one Chrome profile. Each copy sends its profile email (`X-Keystand-Profile`) when
  it polls, and the helper only hands it jobs for that profile. The profile a poll speaks for is its **pairing's** (the
  profile the extension named when it was paired): a header naming another profile is ignored and logged, so one paired
  copy never pulls another profile's jobs; a copy paired while Chrome had no signed-in profile (`unknown`) takes the
  first profile it then names, once, if no other pairing has it. To move a copy to another profile, pair it again.
  `/ack` and `/result` are accepted only from the copy the job was handed to.
- `keystand profiles [--json]` (`keystand.profiles/1`) lists one line per profile (connected or just seen before): how
  many sites it is signed in to and which sites are pinned to it. `keystand profiles <email>` shows that profile's sites
  and `keystand profiles --site NAME` shows one site across profiles: site account, state (signed-in / signed-out /
  unknown), when it was checked, source (scan / mint / pinned). `--json` carries every profile (with firstSeen/lastSeen)
  and every row, narrowed by the same two arguments. A first `/next` poll from an unknown profile records it in
  `sites.json`.
- Two files in `~/.keystand/`. `profiles.json` (`{site: profile}`) is hand-written or set with
  `keystand profiles set|unset <site> [profile]`: **manual, authoritative, never written by a scan or a run**.
  `sites.json` (`keystand.sites/1`, `src/core/siteprofiles.ts`) is learned:
  `{profiles: {email: {firstSeen, lastSeen}}, sites: {site: [{profile, account, state, checkedAt, source}]}}`, one row
  per (site, profile); a bare `{site: [rows]}` or `{site: "profile"}` file is migrated on load. No cookie values, keys
  or page URLs.
- Routing (`kgsites.route`, via `pick_profile`; never guesses): `--profile` (or `KEYSTAND_PROFILE`); with
  `--account <site login>` (on `get`/`up`/`rotate`) the one connected profile recorded signed-in as that login; else the
  manual `profiles.json` entry if that profile is connected; else the one connected profile recorded signed-in; several
  signed in -> 409 `kind: ambiguous` listing profile + site account and how to choose (`get` exits 2 `needs_human`;
  `res.profiles` has the candidates); none signed in with several connected -> 409 telling the human to sign in, then
  `profiles scan`; a single connected profile is used as before. **A drive session picks its profile once:**
  `session start <site> [--profile EMAIL]` (or `KEYSTAND_PROFILE`) runs this same routing at start; an ambiguous or
  unmatched choice stops there with how to choose, never later. The profile is stored in the session, so `open`,
  `click`, `look`… all run in it and never re-route; a `--profile` naming a different one is refused
  (`kind: session-profile`), and a pinned profile that is no longer connected is an error, never replaced by another.
  Every browser command prints `profile: <email>` on stderr (and has `profile` in `--json`), and `session start` warns
  when that profile's extension is older than the helper. `learn start` does the same. Only `info`, which needs no
  session, takes `--profile`/`KEYSTAND_PROFILE` per call; `info --session NAME` asks about that session's own profile (a
  `--profile` still wins), so several connected profiles need no `--profile` there. `revoke` prefers the profile the
  ledger says made the key.
- **Default profile:** `keystand settings set default_profile <email>` (a human at a terminal) makes a command that
  names no `--profile` run in that profile when several are connected, so agents never need to name one. It comes after
  `--profile`, `--account` and the site's `profiles set` pin, before the "one signed in" inference, and is only
  consulted with more than one connected profile. If it isn't connected: 409 `kind:
  default-not-connected` (`get`
  exits 2), never another profile. Playwright: with several pairings and no `--profile`, the default picks the pairing
  (not paired: kind `profile`). Clear it: `keystand settings unset default_profile`.
- `keystand profiles scan [site...]` (default: every recipe) sends a **`probe` job** (engine 5) to each connected
  profile, one profile and one site at a time. `probeSite` in `background.js` never creates or clicks anything: recipe
  `loginCookie` presence first (no tab); else one background tab on `keysPage` (or `startUrl`), closed afterwards,
  checked against `loginPatterns` and `looksLikeLogin`; the site account is read when the recipe has `account` info. 30
  s per site. A start page that is not the keys page can only prove signed-out (else `unknown`). The pure decision is
  `classifyProbe` in `extension/probe.js` (tests: `tests/probe.test.js`); mail/calendar/banking hosts are refused
  (`sensitiveHost`). An extension older than engine 5 is skipped with a message.
- Learning: every successful mint and revoke records `{site, profile, account, source: mint}`; a canary (`sites test`)
  records scan results; a run that ends at a login page (`needs-login`) records signed-out for that profile, so the next
  routing sees it. `sites test` no longer writes `profiles.json`.

## Which account is logged in

- `pageAccount` tries, in order: the recipe's `account: {url, field}` (the site's own whoami endpoint, called with the
  session); Clerk's in-page user; an email on the page or in avatar attributes; Firebase's IndexedDB user.
- The site account can differ from the Chrome profile (e.g. OpenRouter opened in a work Chrome profile can be signed in
  with a personal account). The ledger stores the site account.

## Notices after a get

When the run passed a free-trial screen (a plan or onboarding screen with trial wording and no card or payment field
ever shown; `trialSignal` in `src/core/notices.ts`), the result carries `notices: ["trial"]` (a fixed kind, never page
text; the field is absent otherwise), the ledger row gets `notice: "trial"`, and the CLI prints one line after the
success lines:
`keystand: Note: this site started a free trial of its paid plan (no card was entered). Check the plan if
you want to keep it free.`
A screen that asks for card or payment details is still a hard stop, never a notice.

## Settings

`keystand settings` shows the `policy` block of `~/.keystand/config.json` with each value's source (default, global
config, or the project's `.keystand.json`). Before `keystand setup`: `sign_in` on, `sign_up` off, `accept_terms` off,
`email_codes` on, `magic_links` off; the one yes in `keystand setup` turns sign-in, sign-up, accept-terms, codes and
magic links on together (`keystand settings` is how a person tightens any of them later), `sso_providers` google,
github, microsoft, `mint_approval` popup, `revoke_approval` popup, `delete_click_approval` popup, `recipe_review` popup,
`consent` basic_only. Every human-approval gate, the hard limits and the rules (loosen only at a TTY, projects and env
only tighten, jobs without a policy get the strictest): [settings.md](settings.md); the sign-in ones in detail:
[agent-sign-in.md](agent-sign-in.md#settings).

```
$ keystand settings set mint_approval trusted
For every Chrome profile without its own value: mint_approval = trusted: an agent may create keys without asking; each one is recorded in the key's history.
Type yes to allow it: yes
mint_approval = trusted
$ keystand click e4 --mint                       # no popup now; the output says why
ok: https://app.example.com/keys
  mint approved by setting (trusted)
```

With `mint_approval terminal`, `click --mint`, `learn mint` and `webmcp mint` ask the person at the terminal to type
`yes` (refused without one, and always over MCP).

```
$ keystand settings set sign_up on
sign_up = on: Keystand may create an account on a site when there isn't one (SSO or this profile's email + an emailed code).
Type yes to allow it: yes
sign_up = on
$ keystand settings set sso_providers google      # narrowing works anywhere, agents included
```

A project can only tighten: `.keystand.json` `{"policy": {"sign_up": false, "sso_providers": ["google"]}}`.

The drive surface follows the same settings on sign-in pages
([agent-sign-in.md](agent-sign-in.md#driving-sign-in-pages)): a drive command that lands on one prints what the policy
allows and what to run next, e.g.

```
$ keystand snapshot
sign-in page (sign-in): The tab is on a sign-in page and this Chrome profile's policy has sign_in off, ...
  policy: sign_in off, sign_up off, accept_terms off, email_codes on, magic_links off, sso_providers google,github,microsoft
  next: the human signs in, then keystand snapshot
$ keystand signin --route sso
signin: ok
  signin: sso ok
next: keystand snapshot (back on the site)
```

### Per Chrome profile

A Work profile and a personal one can differ. `config.json` `"profilePolicy": {"<profile email>": {<any subset>}}`
(global config only) replaces the global values for jobs routed to that profile, looser or tighter; the project file
still only tightens the result. Profiles must be ones Keystand knows (`keystand profiles`: `sites.json` or
`profiles.json`); another email is refused with the list, and `--force-unknown-profile` works only at a terminal.

```
$ keystand settings set sign_up off --profile WORK_EMAIL     # tightening: anywhere
$ keystand settings set magic_links on --profile PERSONAL_EMAIL     # loosening: you, at a terminal, type yes
$ keystand settings --profile WORK_EMAIL                     # that profile's values and where each came from
$ keystand settings unset sign_up --profile WORK_EMAIL       # back to the global value (loosening if global is looser)
$ keystand settings unset sign_up --all-profiles
```

Any change that makes the effective value looser for any profile (or for a job routed to no profile) is loosening: a
global `set` loosens every profile without its own value; removing a profile's own value loosens when the global one is
looser. Only the `--profile` flag picks the profile here, never `KEYSTAND_PROFILE`.
