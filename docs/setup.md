# `keystand setup`: the first run on a machine

Status: built (`src/cli/setup.ts`, tests `tests/deno/setup_test.ts`).

Once per machine: `keystand setup`. Then, per project: `keystand init` ([onboarding-init.md](onboarding-init.md)).

One screen, up to four questions. A question already answered is not shown, and the rest are renumbered:

```
Keystand setup

1/4  Let Keystand use your Chrome?

     You're saying yes to three things:

     • That Keystand can sign in for you, make and delete API keys,
       and read sign-in codes from your email
     • That you are 18 or older. If a site asks, Keystand confirms that for you
     • That you accept the terms: https://keystand.dev/terms/

     Press Enter for yes to all three, or n for no:

2/4  Which way should Keystand drive your Chrome?

     1  Keystand extension: recommended; acts only on the sites in recipes (a few sites can only delete keys with 2)
     2  Playwright Extension: Microsoft's; its token can control your whole Chrome profile
     Press Enter for 1 (the Keystand extension), or type 2:

3/4  How much should Keystand do for you?

     Your yes means Keystand does the sign-up clicking for you: sign in, sign up, accept terms,
     use emailed codes and magic links. It stops for passwords, CAPTCHAs, payment, phone codes,
     passkeys and real personal data. This is about keys and deleting:

     1  Everything: sign up and accept sites' terms, make keys, delete the keys it made
     2  Make keys, but ask me before deleting
     3  Ask me before every key and every delete

     Press Enter for 1, or type 2 or 3:

4/4  Let Claude Code run keystand without asking you each time?

     Press Enter for yes, or n for no:

Anonymous usage stats are on. Turn off: keystand settings set anonymous_telemetry off

… Not finished yet: Chrome still has to be paired
Next: add the Keystand extension to Chrome (https://chromewebstore.google.com/detail/keystand/kjnfpkchlpgdimenlbmpjmocgojcmlid), then keystand pair <the 6-digit code in the Keystand extension's popup>
```

With 2 it ends `Next: keystand pair playwright`. When more than pairing is left (Keystand isn't running, no consent),
every step is listed in order and the run exits 2:

```
  1. start Keystand: keystand start
  2. add the Keystand extension to Chrome (https://chromewebstore.google.com/detail/keystand/kjnfpkchlpgdimenlbmpjmocgojcmlid), then keystand pair <the 6-digit code in the Keystand extension's popup>

✗ Not ready: 2 steps left
Next: keystand start
```

A `n` at the consent (or Ctrl-D, or three answers it didn't understand) is said in words ("You didn't allow Keystand to
use your Chrome, so it can't do anything yet. Nothing else is asked now."), the other questions are skipped, and it ends
`✗ Not set up: you didn't allow Keystand to use your Chrome` / `Next: keystand consent`, exit 2. A skipped Chrome
question says "Skipped: no way chosen"; a skipped 1/2/3 question says "Skipped: nothing was changed". Exit 0 only when
nothing is left, or only pairing Chrome (the person's own step, `…`).

Every yes/no question is the same: Enter or `y` is yes, `n` is no, and no answer at all (Ctrl-D) is no.

1. **Chrome.** The same agreement the extension asks for on its setup page (`keystand consent` asks it alone, with the
   terms link; `keystand consent withdraw` takes it back). One line goes in `~/.keystand/consents.json`.
2. **Which way drives Chrome**, only while nothing is paired, on macOS and Windows, and asked once (kept as `browser` in
   `~/.keystand/setup.json`). `1` (Enter, the documented default, [browser-backend.md](browser-backend.md)) is the
   Keystand extension: it can only act on the sites in recipes and has the narrowest access; some newer revoke modes run
   only on Playwright. `2` is Microsoft's Playwright Extension, whose token can control the whole Chrome profile. The
   answer pairs nothing: the outcome line gives that way's pair command, and the last pairing decides which one runs.
   Linux has only the Keystand extension, so it isn't asked there. Ctrl-D or three wrong answers: "Skipped: no way
   chosen", and both ways are listed at the end with both pair commands.
3. **Approvals.** Enter or `1` is `trusted-defaults`, the same as `keystand settings set --all trusted-defaults`. `2`
   lets agents make keys and keeps sign-up and deleting on ask. `3` asks for all of it. This answer is the confirmation,
   so there is no second `yes`. It is asked once: a later `keystand setup` never changes it
   ([settings.md](settings.md)).
4. **Claude Code**, only when `~/.claude/` exists or `claude` is on `PATH` and it doesn't allow keystand yet. Yes adds
   exactly `Bash(keystand:*)` to `permissions.allow` in `~/.claude/settings.json`. The old file is copied to
   `settings.json.keystand-bak` first; indent, key order and trailing newline are kept; a symlink is written through;
   invalid JSON is refused. Undo: delete that entry. Other agents' settings are never touched.

Before the questions, only when needed: one line if the helper isn't running (`keystand start`), one question for
starting it at login, and the 6-digit code if the Keystand extension is waiting to pair. The last line is the next
command; where there is no Playwright way (Linux) it opens the Keystand extension's Chrome Web Store page. Anonymous
telemetry is on by default and stated just above the outcome ([telemetry.md](telemetry.md)).

## What every run ends with

`setup`, `consent`, `pair playwright`, `pair list`, `pair revoke playwright` and `update` end, for a person, with one
outcome line and one `Next:` line (`src/cli/outcome.ts`; colour only on a terminal without `NO_COLOR`):

```
✓ Paired with jane.doe@example.com
Next: keystand init   (in your project folder)
```

`✓` done, `✗` not done (and why), `…` waiting for something. `pair playwright` prints `✓` only when that Chrome answered
to the token just then. The happy path names no paths, profile folders or places a token is kept. Someone whose browser
is the Playwright Extension reads nothing about the Keystand extension, its popup or `keystand reload` in these
commands, `doctor` or their help, and someone on the Keystand extension reads nothing about Playwright tokens. `--json`
is unchanged.

## Why allowing `keystand` in Claude Code is safe

- `--json`, an env var or a project file can't loosen a setting. A loosening is a typed `yes` at a terminal, or your
  agent's explicit `--yes` after it explained the step to you (decided 2026-12-20): with this rule allowed, Claude Code
  won't ask you before such a command, so your agent's word is the answer. It is recorded as the agent's (`config.json`
  `answers`). The rule itself is never added by an agent: setup adds it only on a yes at a terminal.
- `mint_approval` and `revoke_approval` still apply: a popup or terminal approval is still asked for.
- No command shows an agent a key value; `keystand add` refuses without a terminal.
- Claude Code still asks when `keystand` is chained (`&&`, `;`), piped, or inside `$(...)`: agents should call
  `keystand` on its own (the skill says so).

## Without a terminal, and `--json`

An agent's shell (no TTY) or `--json` changes nothing and asks nothing. Text: a few lines on what is left for the human;
with nothing paired, both ways to drive Chrome, each with how to get it and its pair command:

```
- Chrome isn't paired
  Keystand drives your Chrome one of two ways. Pick one:
    1. Keystand extension (recommended; it can only act on the sites in recipes and has the narrowest access to Chrome; some newer revoke modes run only on Playwright)
       Get it: add it to Chrome from https://chromewebstore.google.com/detail/keystand/kjnfpkchlpgdimenlbmpjmocgojcmlid (steps: https://keystand.dev/setup/)
       Then:   keystand pair <the 6-digit code in the Keystand extension's popup>
    2. Playwright Extension (Microsoft's; the token it gives can control your whole Chrome profile)
       Get it: add it to Chrome from https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm
       Then:   keystand pair playwright   (then click Copy in Chrome, or paste the token)
```

`keystand doctor` and `keystand pair` / `pair list` say the same when nothing is paired (`pair list` then exits 2). The
`human` line tells an agent to explain each step, ask the 1/2/3 choice and which way to drive Chrome, then run
`keystand setup --yes --autonomy <1|2|3> --browser <extension|playwright>`.

`setup --yes` (the user's agent) prints the checklist first, before anything is recorded ("You ran this with --yes, so
you are answering for the user. Tell them these points now if you haven't yet:"), then what it recorded, including the
way: `Chrome: the Keystand extension (the default; ask the user, and pass --browser playwright for the other way)`, or
`(answered by your agent (--browser))`, and the other way's pair command. `--browser extension|playwright` records the
user's answer (`playwright` only on macOS and Windows; anything else changes nothing, exit 2). Pairing stays the user's
step. `--json` adds `browser` and `browserBy` (`flag`, `earlier`, `default`).

`--json` (`keystand.setup/1`): `ran`, `helper`, `paired`, `profiles`, `settings`, `trustedDefaults`, `telemetry`,
`claudeCode` (`detected`, `allowed`, `files` with `~`-relative paths, `snippet`), `human`, and with nothing paired
`chromeWays` (`id`, `name`, `why`, `short`, `get`, `next` for each way). Exit 2 while something is left for the human
(helper down, nothing paired, Claude Code without the rule), else 0.

## What it writes

- `~/.keystand/setup.json` (0600) after a run at a terminal:
  `{"schema": "keystand.setup/1", "at": ..., "version": ..., "browser": "keystand"|"playwright"}`. Nothing personal.
  `keystand init` (text) prints one line suggesting `keystand setup` until this file exists.
- On yes: `~/.claude/settings.json` and its `.keystand-bak` copy.
- Through `settings`: `~/.keystand/config.json`, only after settings' own yes.

`keystand doctor` shows a Claude Code line when `~/.claude` exists: `ok` when the user, project or project-local
settings allow keystand, else `warn` with `keystand setup`.

## Installing with Homebrew

```sh
brew install keystandhq/tap/keystand
keystand start
```

The formula installs the same signed release archives as `install.sh`. Recent Homebrew versions ask you to trust a
third-party tap the first time; if yours says so, run the `brew trust` command it prints for `keystandhq/tap`.
