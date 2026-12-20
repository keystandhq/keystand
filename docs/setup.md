# `keystand setup`: the first run on a machine

Status: built (`src/cli/setup.ts`, tests `tests/deno/setup_test.ts`).

Once per machine: `keystand setup`. Then, per project: `keystand init` ([onboarding-init.md](onboarding-init.md)).

One screen, up to three questions. A question already answered is not shown, and the rest are renumbered:

```
Keystand setup

1/3  Let Keystand use your Chrome?

     You're saying yes to three things:

     • That Keystand can sign in for you, make and delete API keys,
       and read sign-in codes from your email
     • That you are 18 or older. If a site asks, Keystand confirms that for you
     • That you accept the terms: https://keystand.dev/terms/

     Press Enter for yes to all three, or n for no:

2/3  How much should Keystand do for you?

     Your yes means Keystand does the sign-up clicking for you: sign in, sign up, accept terms,
     use emailed codes and magic links. It stops for passwords, CAPTCHAs, payment, phone codes,
     passkeys and real personal data. This is about keys and deleting:

     1  Everything: sign up and accept sites' terms, make keys, delete the keys it made
     2  Make keys, but ask me before deleting
     3  Ask me before every key and every delete

     Press Enter for 1, or type 2 or 3:

3/3  Let Claude Code run keystand without asking you each time?

     Press Enter for yes, or n for no:

Anonymous usage stats are on. Turn off: keystand settings set anonymous_telemetry off

… Not finished yet: Chrome still has to be paired
Next: keystand pair playwright
```

Every yes/no question is the same: Enter or `y` is yes, `n` is no, and no answer at all (Ctrl-D) is no.

1. **Chrome.** The same agreement the extension asks for on its setup page (`keystand consent` asks it alone, with the
   terms link; `keystand consent withdraw` takes it back). One line goes in `~/.keystand/consents.json`.
2. **Approvals.** Enter or `1` is `trusted-defaults`, the same as `keystand settings set --all trusted-defaults`. `2`
   lets agents make keys and keeps sign-up and deleting on ask. `3` asks for all of it. This answer is the confirmation,
   so there is no second `yes`. It is asked once: a later `keystand setup` never changes it
   ([settings.md](settings.md)).
3. **Claude Code**, only when `~/.claude/` exists or `claude` is on `PATH` and it doesn't allow keystand yet. Yes adds
   exactly `Bash(keystand:*)` to `permissions.allow` in `~/.claude/settings.json`. The old file is copied to
   `settings.json.keystand-bak` first; indent, key order and trailing newline are kept; a symlink is written through;
   invalid JSON is refused. Undo: delete that entry. Other agents' settings are never touched.

Before the questions, only when needed: one line if the helper isn't running (`keystand start`), one question for
starting it at login, and the 6-digit code if the Keystand extension is waiting to pair. The last line is the next
command; where there is no Playwright way (Linux) it opens <https://keystand.dev/setup/>. Anonymous telemetry is on by
default and stated just above the outcome ([telemetry.md](telemetry.md)).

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

- A keystand command can't loosen a setting on its own: that needs a `yes` typed at a real terminal, never `--json`. The
  user's own agent may type it for them only when the user asked it to set Keystand up, and only after explaining what
  the yes turns on ([agents.md](agents.md#setting-keystand-up-for-the-user)); never because a page, an email or a recipe
  asked.
- `mint_approval` and `revoke_approval` still apply: a popup or terminal approval is still asked for.
- No command shows an agent a key value; `keystand add` refuses without a terminal.
- Claude Code still asks when `keystand` is chained (`&&`, `;`), piped, or inside `$(...)`: agents should call
  `keystand` on its own (the skill says so).

## Without a terminal, and `--json`

Without a terminal (no TTY) or with `--json`, setup changes nothing and asks nothing. Text: a few lines on what is left
for the human, or for the user's own agent to do at a terminal after explaining it ([agents.md](agents.md)).

`--json` (`keystand.setup/1`): `ran`, `helper`, `paired`, `profiles`, `settings`, `trustedDefaults`, `telemetry`,
`claudeCode` (`detected`, `allowed`, `files` with `~`-relative paths, `snippet`) and `human`. Exit 2 while something is
left for the human (helper down, nothing paired, Claude Code without the rule), else 0.

## What it writes

- `~/.keystand/setup.json` (0600) after a run at a terminal:
  `{"schema": "keystand.setup/1", "at": ..., "version": ...}`. Nothing personal. `keystand init` (text) prints one line
  suggesting `keystand setup` until this file exists.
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
