# Keystand on Windows

Target: **Windows 10 1809 or later and Windows 11, x64**, Windows PowerShell 5.1 or later, Chrome (or another Chromium
browser the extension supports). First run on real Windows on 2026-12-15 ([Verified](#verified-on-windows)); what that
run did not cover is listed under [Unverified](#unverified). The test plan at the end is for a human on a real machine.

## What was POSIX-only

The audit of `src/`, `tools/`, `extension/` and `site/` before this work. Line numbers are those of commit `7cbca65`.
"Fix" is what the Windows work changed; the shared helpers live in `src/core/platform.ts`.

| #  | Where                                                                                                                                                                                                                              | POSIX assumption                                                                                                                                                                             | Fix                                                                                                                                                                                                                                                                                                                                                                                                            |
| -- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1  | `src/core/compat.ts:45` (`userHome`), `src/core/config.ts:129`, `src/helper/scan.ts:179`, `src/cli/next.ts:126`                                                                                                                    | The home folder is `$HOME`. Windows has `%USERPROFILE%` (and `HOME` only under Git Bash, as an MSYS path).                                                                                   | `homeDir()` in `platform.ts`: `USERPROFILE`, then `HOMEDRIVE`+`HOMEPATH`, then `HOME` on Windows; `HOME` only elsewhere. Data stays in `~/.keystand`, i.e. `%USERPROFILE%\.keystand`.                                                                                                                                                                                                                          |
| 2  | `src/core/path.ts` (all of it), `src/core/fs.ts:12` (`guard`), `src/core/fs.ts:186` (symlink target)                                                                                                                               | Paths split on `/`, absolute means starts with `/`, comparison is case-sensitive. A `C:\Users\me` would resolve as relative to the cwd.                                                      | `path.ts` understands drive roots (`C:/`), UNC (`//server/share/`), `\` input and the `\\?\` prefix `realPath` may return; `within` ignores case on Windows. Paths are handled with `/` inside Keystand (Deno accepts both).                                                                                                                                                                                   |
| 3  | 15 places `x.startsWith("/")` as "is absolute" (`src/helper/server.ts:1004,1023,1054,1268`, `drive.ts:143,197,233`, `manual.ts:150,173`, `phase3.ts:187`, `phase4.ts:286,659,990`, `stores/env_file.ts:101`, `stores/base.ts:394`) | A project folder or env file from the CLI is dropped on Windows (it looks relative), so the helper loses the project root.                                                                   | `isAbsolute()` from `path.ts` everywhere.                                                                                                                                                                                                                                                                                                                                                                      |
| 4  | `src/core/ledger.ts:15` (`PATHLIKE`), `src/core/db.ts:49-62` (the SQLite `CHECK` mirror)                                                                                                                                           | The ledger refuses path-like text: `/Users/`, `/home/`, `/private/`, `/tmp/`, `/var/`, `~/` and `C:\` (a drive with backslashes, already there). Missing: `C:/`, UNC `\\server\share`, `~\`. | `PATHLIKE` and the SQL `GLOB` heads extended (kept equal by `tests/deno/db_test.ts`).                                                                                                                                                                                                                                                                                                                          |
| 5  | `src/core/fs.ts:91,106,133,252,254,279,335` and `tempFile0600` (`Deno.chmod`, `mode: 0o600`)                                                                                                                                       | `chmod` 0600/0700. `Deno.chmod` is not supported on Windows (it throws), and `mode` in `open`/`mkdir` is ignored.                                                                            | `secure()` in `fs.ts`: chmod on POSIX; on Windows `icacls <path> /inheritance:r /grant:r <you>:F` (`(OI)(CI)F` for a folder), run by the runner's registered ACL hook. Best effort: under `%USERPROFILE%` the default ACL already excludes other users.                                                                                                                                                        |
| 6  | `src/core/fs.ts:317` (`isExecutableFile`)                                                                                                                                                                                          | An executable has an exec bit in `stat().mode`. On Windows `mode` is null.                                                                                                                   | A file with an executable extension counts.                                                                                                                                                                                                                                                                                                                                                                    |
| 7  | `src/helper/stores/runner.ts:12-13,105`                                                                                                                                                                                            | `PATH` is split on `:`; the binary is `name`; the default PATH is `/bin:/usr/bin`; the child env is `PATH HOME USER LOGNAME LANG LC_ALL TMPDIR`.                                             | `;` on Windows; `name` tried with `.exe`, `.com`, `.cmd`, `.bat` from `%PATHEXT%` (a real `.exe` first); default PATH from `%SystemRoot%`; the base env adds `SystemRoot USERPROFILE APPDATA LOCALAPPDATA PATHEXT COMSPEC TEMP TMP ...` (no secret among them). A `.cmd` shim (npm-installed CLIs such as `bw`, `vercel`) runs through `cmd.exe`, so it only gets plain argument characters (`batchArgsSafe`). |
| 8  | `src/helper/stores/runner.ts:175`, `src/helper/recovery.ts:38`, `src/cli/dryrun.ts:127` (`kill("SIGKILL")`)                                                                                                                        | A timeout kills the child (and on POSIX the child is the only process that matters). A Windows child can leave grandchildren.                                                                | `taskkill /T /F /PID` from `%SystemRoot%\System32` (absolute path) in the runner; the two short probes keep the plain kill.                                                                                                                                                                                                                                                                                    |
| 9  | `src/helper/stores/keychain.ts`, `secret_tool.ts`, `src/helper/recovery.ts`, `src/helper/fingerprint.ts:117`, `src/cli/dryrun.ts:165-210`                                                                                          | The recovery store is macOS `security` or Linux `secret-tool`.                                                                                                                               | New `wincred` store (Windows Credential Manager through PowerShell, secret on stdin); `platformRecovery()` returns it on Windows. The fingerprint salt (not a key) uses its 0600 file there (ACL-restricted).                                                                                                                                                                                                  |
| 10 | `src/cli/next.ts:126-133` (`cmdServe`)                                                                                                                                                                                             | The helper must start in `$HOME` (its baked write permission is relative), compared as `realPath(cwd) === realPath(home)`.                                                                   | Home from `homeDir()`, compared case-insensitively with `\` and `/` treated alike on Windows (`sameFolder`).                                                                                                                                                                                                                                                                                                   |
| 11 | `src/cli/add.ts:160` (`clipboardTools`)                                                                                                                                                                                            | `pbpaste`/`wl-paste`/`xclip`/`xsel`.                                                                                                                                                         | Windows: PowerShell `Get-Clipboard -Raw` / `Set-Clipboard -Value $null`, by `powershell.exe`'s absolute path.                                                                                                                                                                                                                                                                                                  |
| 12 | `src/permissions.ts:112-289`                                                                                                                                                                                                       | `--allow-run` names without `.exe`; `security,secret-tool,pb*,xclip...`; `--allow-env=HOME,...`.                                                                                             | `windowsFlags()`: the Windows build drops the POSIX-only tools, adds `powershell icacls taskkill schtasks`, each also as `name.exe` and `name.cmd`, and the Windows env names. macOS and Linux flags are unchanged (the CLI also gets `launchctl,systemctl` for `autostart`). `tools/compile.ts` bakes the right set per target.                                                                               |
| 13 | `src/helper/scan.ts:116-154` (`DENY`)                                                                                                                                                                                              | The never-scan list names macOS and Linux places only.                                                                                                                                       | `AppData\Local\Google`, Edge, Brave, Mozilla, Thunderbird, `Microsoft\Credentials`, `Microsoft\Protect`, ... added.                                                                                                                                                                                                                                                                                            |
| 14 | `src/helper/stores/env_file.ts:35` (`FORBIDDEN_DIRS`), `src/core/idents.ts:21` (`ENV_DENY_EXACT`)                                                                                                                                  | No Windows folders or variables in either list.                                                                                                                                              | `AppData` forbidden for env files; `USERPROFILE APPDATA LOCALAPPDATA PATHEXT COMSPEC SYSTEMROOT WINDIR TEMP TMP USERNAME` reserved as variable names.                                                                                                                                                                                                                                                          |
| 15 | `src/cli/profiles.ts:339-344` (doctor's file-mode check)                                                                                                                                                                           | Reads `stat().mode` and says `chmod 600`.                                                                                                                                                    | Windows has no mode, so the check is skipped there (mode is null). The ACL is not inspected; the manual test plan checks it with `icacls`.                                                                                                                                                                                                                                                                     |
| 16 | (none found)                                                                                                                                                                                                                       | Chrome profile folders: no code lists browser profile directories on disk.                                                                                                                   | Nothing to fix: the extension reports its own profile when it pairs, and no code lists browser profile directories on disk. `platform.ts chromeUserDataDirs()` records where each OS keeps them (for docs and tests only), including `%LOCALAPPDATA%\Google\Chrome\User Data` and `Chrome for Testing`.                                                                                                        |
| 17 | `site/install.sh:26-31,141`                                                                                                                                                                                                        | `uname`, `tar`, `pgrep`, `nohup`, `~/.local/bin`; Windows refused.                                                                                                                           | `site/install.ps1` (below).                                                                                                                                                                                                                                                                                                                                                                                    |
| 18 | `tools/release.ts:57,165-170,288-295`                                                                                                                                                                                              | The release already cross-compiles `windows-x64` to a `.zip` and the README inside says `cd ~ && keystand-helper serve`.                                                                     | README for Windows says PowerShell; the zip is unchanged.                                                                                                                                                                                                                                                                                                                                                      |
| 19 | `extension/welcome.html:35,41`, `extension/update.js:12`, `docs/store-listing.md:129`                                                                                                                                              | One install command, `curl ...                                                                                                                                                               | sh`.                                                                                                                                                                                                                                                                                                                                                                                                           |
| 20 | Line endings                                                                                                                                                                                                                       | Generated files and `.env` are written with `\n`.                                                                                                                                            | Unchanged: `env_file.ts` already splits on `\r\n`, and PowerShell 5.1 reads LF scripts. `install.ps1` is ASCII only so the console code page cannot damage it.                                                                                                                                                                                                                                                 |
| 21 | `tools/*.ts` (`HOME`, `chmod`, `osascript`, `unzip` in `release.ts`, git hooks)                                                                                                                                                    | Maintainer tooling.                                                                                                                                                                          | Out of scope: building Keystand is supported on macOS and Linux only. The compiled Windows binaries are cross-built there.                                                                                                                                                                                                                                                                                     |

Not changed on purpose: the extension itself (no OS-specific code), the recipes, the helper's HTTP surface.

## How it works on Windows

**Install.** In PowerShell: `irm https://keystand.dev/install.ps1 | iex` (source: `site/install.ps1`).

It downloads `keystand-<version>-windows-x64.zip` from the GitHub release, refuses unless `SHA256SUMS` carries a valid
signature by the pinned Keystand release key (checked with the `ssh-keygen -Y verify` that ships with Windows' optional
OpenSSH Client, 8.1 or later; no verifier, no install, never a skip), checks the zip's SHA-256, and installs
`keystand.exe` and `keystand-helper.exe` into `%LOCALAPPDATA%\Keystand\bin` and the unpacked Chrome extension into
`%LOCALAPPDATA%\Keystand\extension` (until the Web Store listing is live). It adds the bin folder to your **user** PATH
(never the machine PATH), then runs `keystand start`, the same command a person types: it registers the start-at-sign-in
item (below) and starts the helper now, hidden, from your home folder (if that fails, the installer starts it hidden for
this session and says so). "Keystand is running" means the helper it just installed (matched by its path); a helper from
another folder is named with its process id and left alone. It then prints the four steps (also on the setup page and in
the zip's README.txt): Load unpacked with that folder, Allow automation, `keystand pair <code>`, `keystand tour`, and
opens `chrome://extensions`. A failure ends with a terminating error (exit code 1 as a script), so an agent running it
sees the failure. No administrator rights, no http, only `github.com` (GitHub redirects release files to its own
download hosts) and `keystand.dev` for the page links. Settings use PowerShell syntax, in the same window:
`$env:KEYSTAND_VERSION='2.0.0'; irm https://keystand.dev/install.ps1 | iex` (also `KEYSTAND_INSTALL_DIR`,
`KEYSTAND_NO_START='1'`). Windows 10 1809 ships OpenSSH 7.7, which has no `-Y verify`: turn on a newer OpenSSH Client
(Windows 10 1909 and later have 8.1), or verify by hand ([SECURITY.md](../SECURITY.md#verifying-keystand)).

**Words and paths for people.** Help text and doctor lines go through `forPeople`/`showPath`/`ownerOnly`
(`src/core/platform.ts`): on Windows `~/.keystand/tour` reads `%USERPROFILE%\.keystand\tour`, home-folder paths get
`%USERPROFILE%` and backslashes, and "0600" reads "owner-only". Not yet everywhere: the tour's saved-audio path
(`src/cli/tour.ts`) still prints the internal `/` form.

**Data and paths.** `%USERPROFILE%\.keystand` (the same `~/.keystand`). Paths are handled with `/` inside Keystand; `\`,
drive letters, UNC and the `\\?\` prefix are accepted ([src/core/path.ts](../src/core/path.ts)). The ledger refuses
path-like text in all of those forms. The helper must start in your home folder, compared case-insensitively.

**Files private to you.** There is no chmod. Keystand's 0600/0700 calls become
`icacls <path> /inheritance:r /grant:r <you>:F` (folders: `(OI)(CI)F`), run from `%SystemRoot%\System32` by the store
runner's hook. If `icacls` can't run, the file stays where Windows put it: inside `%USERPROFILE%`, whose default ACL
already excludes other users. `keystand doctor` does not yet inspect ACLs (see the test plan).

**The recovery store** is the **Windows Credential Manager** (`wincred`), through Windows PowerShell 5.1: a Generic
credential `keystand/<site>:<id>`, comment `keystand:<id>` (the marker and the ledger id; `delete` checks it), persisted
for this user and this machine. The key goes to PowerShell on **stdin only**; the script (a fixed text plus validated
names, passed as `-EncodedCommand`) holds no secret. It is read back in base64 on stdout, in memory. Same rules as the
other recovery stores: a failed delivery parks the key there with a `temp` pointer, `sync` deletes that copy, and with
no usable recovery store Keystand refuses to mint. Limit: 2560 bytes (the Credential Manager's).

**Programs Keystand runs** go through the same runner as on macOS and Linux (no shell, absolute path, env built from
scratch, timeout kills the whole tree with `taskkill /T /F`). A name is resolved through `%PATHEXT%`, `.exe` before
`.cmd`. A `.cmd` shim (npm-installed `bw`, `vercel`, ...) runs through `cmd.exe`, so it only receives plain argument
characters. `powershell`, `icacls`, `taskkill`, `schtasks`, `reg` are started by absolute path under `%SystemRoot%`. The
Windows binaries are compiled with `windowsFlags()` ([src/permissions.ts](../src/permissions.ts)): no `security`,
`secret-tool`, `pbcopy`, `xclip`; those four System32 tools plus the store CLIs, each by name, `.exe` and `.cmd`; the
env names a console program needs. `deno task release build --targets windows-x64` bakes it.

**Clipboard** (`keystand add --from-clipboard`): PowerShell `Get-Clipboard -Raw`, cleared with
`Set-Clipboard -Value $null`.

**Start at sign-in:** `keystand autostart on|off|status` (all three OSes). Windows: a per-user Scheduled Task
`Keystand Helper` at logon (limited rights, your account), defined in XML (`schtasks /Create /XML`, a UTF-16 file in
`~/.keystand/run/` deleted right after) so that it starts `keystand-helper.exe serve` itself with your home folder as
its working folder: no PowerShell in between, and the helper is built windowless (`deno compile --no-terminal`), so no
console shows. (Until 2026-12-15 the task ran `powershell -w hidden -c Start-Process ...`; Microsoft Defender flagged
that launcher as `Trojan:Win32/Commando.B!ml` and blocked every `keystand start`, found on a Windows 11 VM.) When your
account can't create a task, your own `HKCU\...\Run` entry, which still needs the PowerShell launcher to set the working
folder. macOS: `~/Library/LaunchAgents/dev.keystand.helper.plist`. Linux:
`~/.config/systemd/user/keystand-helper.service`. `off` removes exactly that. `keystand start` is `autostart
on` plus
"running now": on Windows, where a logon task only runs at the next sign-in, it runs that task now (`schtasks /Run`)
when the helper isn't answering yet (macOS and Linux start theirs when loaded). The installers run `keystand start`.
`keystand setup` asks once (default yes) and remembers the answer in `~/.keystand/setup.json`.

**The setup page** (`extension/welcome.html`) shows `curl ... | sh` on macOS and Linux and `irm ... | iex` on Windows.

## Supported

Windows 10 1809 or later and Windows 11, x64; Windows PowerShell 5.1 or later (built in); Chrome. Not supported: ARM64
Windows (the x64 build may run under emulation; the installer refuses), Windows 7/8, 32-bit, Constrained Language Mode
(blocks the Credential Manager script: `keystand doctor` reports the recovery store as not ready), building Keystand
from source on Windows (the release is cross-compiled on macOS or Linux).

## Verified on Windows

2026-12-15, Windows Server 2022 (21H2, x64) on a Google Compute Engine VM, Windows PowerShell 5.1, the v1.0.0 code
cross-compiled with `deno task release build --targets windows-x64`, Chrome 159 and Edge:

- `install.ps1` against a local copy of a signed release: the signature checked with Windows' own `ssh-keygen -Y verify`
  (OpenSSH for Windows 9.5), the zip's SHA-256, both `.exe` installed into `%LOCALAPPDATA%\Keystand\bin`, the user PATH
  updated and the machine PATH untouched.
- `keystand.exe` and `keystand-helper.exe` start, `--version`, `--help`, `permissions` (the Windows flag set is baked).
- `keystand autostart on|status`: the `Keystand Helper` Scheduled Task is created and starts the helper in the desktop
  session from the home folder; `doctor` sees it on 127.0.0.1:8798.
- The Credential Manager (`wincred`) in the desktop session: probe, write a fake value from stdin, read it back byte for
  byte with its marker, delete, read again (not found). Over SSH (a network logon) it answers Windows error 1312 (no
  logon session): Keystand now says so plainly. The helper, which does the deliveries, runs in the desktop session.
- `~/.keystand` stays private to the user (SYSTEM, Administrators and the user only, inherited from the profile). Found
  and fixed: a process started over SSH sees `USERDOMAIN=WORKGROUP`, so the `icacls` grant named no account and silently
  failed; the bare user name is now tried next.
- The extension in Edge (loaded unpacked): the setup page shows the PowerShell one-liner, Allow automation,
  `keystand
  pair <code>`, then a drive session (`session start`, `open`, `look`) through the extension in its own tab.
- Fixed on the way: `doctor` no longer asks for `chmod 600` on Windows (Deno reports a made-up 0o666 mode there), and
  the Credential Manager script no longer writes PowerShell progress records (CLIXML) into its error text.
- The Deno test suite does not run on Windows: about 60% of the tests assume POSIX (shell-script fakes for the store
  CLIs, `HOME` instead of `USERPROFILE`, the macOS Keychain fake, `git`, `cp`). The product checks above are the Windows
  evidence; the suite runs on macOS and Linux.

## Unverified

Not covered by the 2026-12-15 run (numbers 2, 3, 7 and 8 were checked in part; see above):

1. `install.ps1` runs: every cmdlet and .NET call in it (redirect handling with `HttpWebRequest`,
   `Start-Process
   -RedirectStandardInput`, `ZipFile.ExtractToDirectory`, the HKCU PATH write and the change
   broadcast), and that the installed `ssh-keygen -Y verify` accepts the release signature.
2. The compiled `keystand.exe` and `keystand-helper.exe` start and use the baked permissions: in particular how Deno
   matches `--allow-run` names on Windows (the flags list `name`, `name.exe`, `name.cmd`), and whether `--allow-env`
   needs the names added in `WINDOWS_ENV`; and that `cmdServe` recognises the compiled helper (it checks the embedded
   module URL and, as a second test written for Windows, the executable's file name), so the "start me in your home
   folder" rule applies.
3. The PowerShell Credential Manager script: `Add-Type` of the P/Invoke wrapper, the `[ref]` out parameters, reading
   standard input with `[Console]::OpenStandardInput()` under `-EncodedCommand`, the exit codes, that the value
   round-trips byte for byte.
4. `icacls` makes `~/.keystand` files private as intended and nothing Keystand needs is locked out (a folder with
   inheritance removed gets only your grant).
5. `Deno.realPath` output on Windows (a `\\?\` prefix is handled, never seen), `Deno.stat().mode` being null, symlink
   creation (needs Developer Mode or elevation; only the old `~/.keyrack` migration uses it and a failure is a warning).
6. Taskkill ends a timed-out store CLI and its children; a `.cmd` shim runs with the checked arguments.
7. The Scheduled Task (`/SC ONLOGON` without administrator rights; its 261-character `/TR` limit; the brief PowerShell
   window at logon) and the `reg add` fallback with the quoted command; that the helper started this way sees
   `%USERPROFILE%` as its working folder.
8. `keystand pair playwright` keeps the token in the Credential Manager, or in `%USERPROFILE%\.keystand\playwright.json`
   (icacls owner-only) where that fails: unverified on hardware.
9. The Chrome extension's pairing and every recipe on Windows: the extension is OS-neutral, but nothing was run.
10. Antivirus or SmartScreen reactions to an unsigned `keystand.exe` (the binaries are not Authenticode-signed).
11. `keystand setup`'s autostart question, the LaunchAgent and the systemd unit on their OS (the files and command lines
    are tested; the login itself is not).

## Known limits

- The binaries are **not Authenticode-signed**: SmartScreen may warn. The release signature (Ed25519, checked by the
  installer) is the integrity check.
- `keystand doctor` doesn't inspect ACLs or tell whether the Scheduled Task ran.
- The Credential Manager holds 2560 bytes per value, and shows the credential to the signed-in user in the Control Panel
  (as every Windows credential), unlike a password manager's vault.
- `keystand-helper` has a console subsystem: the Scheduled Task and the Run key start it through a short-lived hidden
  PowerShell window; a flash at sign-in is possible.
- `keystand learn`, the click lab and every maintainer tool are macOS/Linux-first and untested here.

## Manual test plan

For a human with a Windows 10 or 11 x64 machine (a fresh user account is best) and Chrome. Report each step as pass or
fail with the text shown. Don't use a key you care about for step 8.

1. **Install.** In PowerShell (not as administrator): `irm https://keystand.dev/install.ps1 | iex`. Expect: the
   signature and checksum lines, "Installed ...", "Chrome extension (unpacked): ...\Keystand\extension", "Keystand is
   running, and starts again when you sign in.", the four next steps, and a `chrome://extensions` tab. Run it once more
   with another install's helper running (or `$env:KEYSTAND_INSTALL_DIR` elsewhere): it names that helper instead of
   saying running. Break it (e.g. `$env:KEYSTAND_VERSION='0.0.0'`): red text, then a terminating error (`$?` false).
   Check `Get-Command keystand` in a _new_ window, `keystand --version`, `keystand doctor` (the helper line is ok; the
   recovery store line says `wincred` ready). Check the machine PATH is untouched:
   `[Environment]::GetEnvironmentVariable('Path','Machine')` has no Keystand entry. Also try a machine without a new
   enough OpenSSH (or temporarily rename `ssh-keygen.exe`): it must refuse and say why.
2. **Permissions.** `icacls $env:USERPROFILE\.keystand` and `icacls $env:USERPROFILE\.keystand\keystand.db` list only
   your account (no `Everyone`, no `Users`). `Get-Content $env:USERPROFILE\.keystand\helper.log` has no key.
3. **Start at sign-in.** `keystand autostart on`; `keystand autostart status` says `on (Scheduled Task)` (or the Run
   key); `schtasks /Query /TN "Keystand Helper"`. Sign out and in: `Get-Process keystand-helper` shows it running, and
   `keystand doctor` is happy without you starting anything. `keystand autostart off`: the task (and
   `reg query
   HKCU\Software\Microsoft\Windows\CurrentVersion\Run /v KeystandHelper`) are gone.
4. **Pair.** Install the extension (Load unpacked from `%LOCALAPPDATA%\Keystand\extension`, or the store build), click
   "Allow automation" on the setup page, run `keystand pair <code>`. `keystand pair list` shows the profile.
5. **Recovery store.** `keystand stores` lists `wincred` ready. Open Control Panel > Credential Manager > Windows
   Credentials: no Keystand entry yet.
6. **A MapTiler-style get, end to end.** In a project folder with a `.gitignore`: `keystand get maptiler --dry-run`,
   then `keystand get maptiler` (a site you are logged in to, with `mint_approval popup`: approve in the popup). Expect
   `MAPTILER_KEY` written to `.env`, the key never printed, a ledger row (`keystand list`), and, if you pass
   `--to env,wincred`, a `keystand/maptiler:<id>` credential in the Credential Manager.
7. **Reuse and read back.** `keystand get maptiler` again: it reuses the key (no new key made).
   `keystand check maptiler` says valid.
8. **Revoke.** `keystand revoke <id>` (popup approval): the key is gone from the site's keys page, from `.env`, and the
   Credential Manager entry is deleted; `keystand list` shows it revoked.
9. **Failure path.** Make delivery to `.env` fail (a read-only `.env`) with `--to env`: the key must land in the
   Credential Manager as a `temp` copy, `keystand get` exits 3, and `keystand sync` after fixing the file delivers it
   and removes the temporary credential.
10. **Clipboard.** Copy a made-up string, `keystand add <site> --from-clipboard --dry-run`: reads it, never prints it.
11. **Uninstall.** `keystand autostart off`; stop the helper (`Stop-Process -Name keystand-helper`); delete
    `%LOCALAPPDATA%\Keystand`; remove that folder from your user PATH (Settings > System > About > Advanced system
    settings > Environment Variables); optionally delete `%USERPROFILE%\.keystand`. Check no `keystand/...` credential
    is left.

To update, run the same install command again: `irm https://keystand.dev/install.ps1 | iex` (it stops the running
helper, replaces the files and starts it again).

## Decisions about the project rules

The rules in [CLAUDE.md](../CLAUDE.md) were kept. Where Windows forced a reading:

- **"runner.ts is the only subprocess path for stores."** `icacls` and `taskkill` are not stores; they are started by
  `runner.ts` too (its ACL hook and its kill), because `src/core/fs.ts` may not spawn and the core test forbids other
  modules from spawning. `keystand autostart` uses the runner. `dryrun.ts` and `recovery.ts` keep their own short
  probes, as before, and gained the wincred read through the same script.
- **"No `KEYSTAND_*` env var selects a store."** Unchanged. The installer's `KEYSTAND_INSTALL_DIR`, `KEYSTAND_VERSION`
  and `KEYSTAND_NO_START` mirror `install.sh` and only affect the install.
- **0600/0700.** On Windows "private" means an ACL with only your account, applied with icacls where possible and
  otherwise left to the profile folder's default ACL. Documented, and listed as unverified.
- **"The Keychain is always the safety net."** `wincred` is the recovery store on Windows, with the same `temp` pointer
  and `sync` behaviour; the fingerprint salt (not a key) stays in its 0600 file there.
- **The signed release.** The installer verifies with `ssh-keygen -Y verify` only (no `openssl` fallback on Windows),
  and refuses without it.
