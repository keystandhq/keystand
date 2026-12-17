# Running the Playwright backend on a Windows machine

For a second Claude Code session (or a person) on a Windows VM. Everything here is read-only until you add `--yes` to a
command. Status and design: [playwright.md](playwright.md), [browser-backend.md](browser-backend.md).

## What you need

- Windows 10 or 11, Google Chrome, signed in to the Google account the sites should use (the profile Keystand will
  drive).
- Deno 2.x (`winget install DenoLand.Deno`), git.
- The **Playwright Extension** in that Chrome profile (Chrome Web Store, id `mmlmfjhmonkocbjadbfplnigmagldckm`). Open
  its page, press **Copy** next to the token: it copies one line, `PLAYWRIGHT_MCP_EXTENSION_TOKEN=<43 characters>`.
- Optional: the `keystand` CLI on PATH (only `pw_get --yes` needs it, to store a minted key).

## Set up

```powershell
git clone https://github.com/keystandhq/keystand.git
cd keystand
deno task recipes          # fetches the recipe library (recipes/) at the commit this repo pins
# the token: paste the line the extension copied into the environment of THIS shell (do not echo it, do not commit it)
$env:PLAYWRIGHT_MCP_EXTENSION_TOKEN = Read-Host -MaskInput "token line"   # or just the 43 characters
# run the tests that start Chrome (playwright-core is downloaded by Deno on first use)
$env:KEYSTAND_PW_LIVE = "1"
```

The token is the only secret. `keystand pair playwright` keeps it in a file, like on every other system: `.env.pw` at the project root when you run it
inside a project where git ignores that file, else `%USERPROFILE%\.keystand\playwright\<profile>.env` (owner-only, set
with icacls). It first uses a token already in the environment or in Doppler (`PLAYWRIGHT_MCP_EXTENSION_TOKEN`), and
`--to file:PATH` or `--to doppler:...` choose another place. Never print it or paste it into a chat.

## 1. The tests (no real site, no token)

```powershell
deno task test-pw
```

They run Chrome on stand-in pages. All should pass (`ok | 21 passed`, give or take). Report any failure with its error
text.

## 2. A replay-only canary on a signed-out browser (no token)

```powershell
deno task pw-canary --fresh groq agentmail daytona novita xata
```

Each site should print `needs-login` (a fresh profile is signed out). `error` lines with a step number mean the page did
not show what the recipe expects: note them.

## 3. A canary through your signed-in Chrome (needs the token)

```powershell
deno task pw-canary --extension groq daytona xata llamacloud
```

Chrome opens a connect tab for the Playwright Extension. With the token set it connects without a click, otherwise press
Connect. Expected: `canary-ok` for a site you are signed in to (the replay got up to the create button and stopped;
**nothing is created**), `needs-login` for one you are not. `--all` runs every recipe (about 100, a few minutes).

Report: the counts line at the end and every site that is `error` with its message.

## 4. Making a key (only when asked, and only with --yes)

```powershell
deno task pw-get groq --extension --profile <chrome-account-email> --label ks-test-groq          # canary only
deno task pw-get groq --extension --profile <chrome-account-email> --label ks-test-groq --yes    # mints, checks, stores via keystand add
```

`--profile` is the Chrome profile's Google account email (the sign-in step presses only that account). The key is passed
to `keystand add --stdin` through a pipe; the output never contains it. To remove a test key made with a recipe whose
revoke needs only the key's name: `deno task pw-revoke <site> --label <label> --extension --yes`. Otherwise use
`keystand revoke`.

## Rules for the session running this

- Do not mint (`--yes`) on a site unless the person asked for that site. Test keys are named `ks-test-<site>-<n>`.
- Never print, log, echo or paste the token or a key. Do not run `set` or `Get-ChildItem Env:` in a way that shows them.
- Do not solve a CAPTCHA, type a password, or enter payment details; stop and say so.
- Sign-in stops (passkey, CAPTCHA, broad consent, off-domain page) are final: report the reason, do not retry.

## Known gaps

Real-site runs through the Playwright Extension are untested so far (stand-in pages only). Emailed-code sign-in, native
confirm dialogs, and `keystand get` driving this runner through the helper are not built.
