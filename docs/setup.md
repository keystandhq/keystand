# `keystand setup`: the first run on a machine

Status: built (`src/cli/setup.ts`, tests `tests/deno/setup_test.ts`).

Once per machine: `keystand setup`. Then, per project: `keystand init` ([onboarding-init.md](onboarding-init.md)), and
`keystand plan <sites>` before a batch of keys. Six short steps; Enter skips any of them.

1. **Chrome and helper.** Is the helper running (if not: `keystand start`, or `deno task
   serve` from a checkout; the
   CLI can't start it, its binary may not run other programs)? Is Chrome connected? Either Microsoft's Playwright
   Extension is paired (`keystand pair playwright`, after step 2) or the Keystand extension is: it asks for the 6-digit
   code the Keystand popup shows and pairs it (`POST /pair/confirm`, like `keystand pair
   <code>`). It lists the
   paired Chrome profiles and which are connected.
2. **Allow automation.** The same agreement the extension asks for on its setup page, given here by typing `yes` after
   the text is shown (`keystand consent` does the same alone; `keystand consent withdraw` takes it back). The Playwright
   way has no setup page and will not pair or run until it is given. One line goes in `~/.keystand/consents.json`.
3. **Approvals.** The current values (`mint_approval`, `revoke_approval`, `sign_in`, `sign_up`, `accept_terms`) and the
   choice: keep the safe defaults, or `t` for `trusted-defaults`, which runs
   `keystand settings set --all
   trusted-defaults` with its own description and its own "Type yes"
   ([settings.md](settings.md)).
4. **Anonymous telemetry.** On by default, stated plainly; `off` turns it off (`settings set anonymous_telemetry off`;
   [telemetry.md](telemetry.md)).
5. **Your coding agent.** Claude Code is detected when `~/.claude/` exists or `claude` is on `PATH`. It asks before
   every shell command, so setup offers to allow Keystand's commands, and only those:
   - `u`: `~/.claude/settings.json` (every project), `p`: `<git top>/.claude/settings.json` (this repo only), Enter:
     skip. Then "Type yes to add ..." at a real terminal.
   - Added to `permissions.allow`: exactly `Bash(keystand:*)`. Never anything broader. Already there (or
     `Bash(keystand *)`, or all of `Bash`): nothing is written.
   - The file is parsed and written back with its own indent, key order and trailing newline; the old file is copied to
     `settings.json.keystand-bak` first. A symlinked settings file is written through the link. Invalid JSON (or a
     `permissions`/`allow` that isn't an object/list of strings) is refused: nothing written, the snippet printed.
   - It prints what it added and how to undo it (delete those entries from `permissions.allow`).
   - Other agents get a pointer, never an edit: Cursor (its command allowlist,
     <https://cursor.com/docs/agent/tools/terminal>), Codex CLI (a `prefix_rule` in `~/.codex/rules/`,
     <https://developers.openai.com/codex/rules>), Gemini CLI (a policy rule with `commandPrefix "keystand"`,
     <https://geminicli.com/docs/reference/policy-engine>).
6. **Next:** with no extension connected, it opens <https://keystand.dev/setup/> (on a Mac, at a terminal; otherwise it
   prints the address): where to get the extension and what to do with it. Then `keystand init` in each project and
   `keystand plan <site>...`.

## Why allowing `keystand` in Claude Code is safe

- A keystand command can't loosen a setting: that needs a human at a real terminal typing `yes`, never `--json`, never
  an agent's shell.
- `mint_approval` and `revoke_approval` still apply: a popup or terminal approval is still asked for.
- No command shows an agent a key value; `keystand add` refuses without a terminal.
- Claude Code still asks when `keystand` is chained (`&&`, `;`), piped, or inside `$(...)`: agents should call
  `keystand` on its own (the skill says so).

## Without a terminal, and `--json`

An agent's shell (no TTY) or `--json` changes nothing and asks nothing. Text: where the machine stands, plus the JSON
snippet to add by hand:

```json
{
  "permissions": {
    "allow": ["Bash(keystand:*)"]
  }
}
```

`--json` (`keystand.setup/1`): `ran`, `helper`, `paired`, `profiles`, `settings`, `trustedDefaults`, `telemetry`,
`claudeCode` (`detected`, `allowed`, `files` with `~`-relative paths, `snippet`) and `human`. Exit 2 while something is
left for the human (helper down, nothing paired, Claude Code without the rule), else 0.

## What it writes

- `~/.keystand/setup.json` (0600) after a run at a terminal:
  `{"schema": "keystand.setup/1", "at": ..., "version":
  ...}`. Nothing personal. `keystand init` (text) prints one
  line suggesting `keystand setup` until this file exists.
- On yes: the one Claude Code settings file chosen, and its `.keystand-bak` copy.
- Through `settings`: `~/.keystand/config.json`, only after settings' own yes (or a tightening such as telemetry off).

`keystand doctor` shows a Claude Code line when `~/.claude` exists: `ok` when the user, project or project-local
settings allow keystand, else `warn` with `keystand setup (step 5)`.

## Installing with Homebrew

```sh
brew install keystandhq/tap/keystand
keystand start
```

The formula installs the same signed release archives as `install.sh`. Recent Homebrew versions ask you to trust a
third-party tap the first time; if yours says so, run the `brew trust` command it prints for `keystandhq/tap`.
