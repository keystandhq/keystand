# Keystand on Windows

Target: **Windows 10 1809 or later and Windows 11, x64**, Windows PowerShell 5.1 or later, Chrome (or another Chromium
browser the extension supports). Nothing in this document has been run on Windows yet. Every claim below is either
"built so that it must work" (by reading the platform's documentation) or listed under [Unverified](#unverified). The
test plan at the end is for a human on a real machine.

## What was POSIX-only

The audit of `src/`, `tools/`, `extension/` and `site/` before this work. Line numbers are those of commit `7cbca65`.
"Fix" is what the Windows work changed; the shared helpers live in `src/core/platform.ts`.

| # | Where | POSIX assumption | Fix |
|---|---|---|---|
| 1 | `src/core/compat.ts:45` (`userHome`), `src/core/config.ts:129`, `src/helper/scan.ts:179`, `src/cli/next.ts:126` | The home folder is `$HOME`. Windows has `%USERPROFILE%` (and `HOME` only under Git Bash, as an MSYS path). | `homeDir()` in `platform.ts`: `USERPROFILE`, then `HOMEDRIVE`+`HOMEPATH`, then `HOME` on Windows; `HOME` only elsewhere. Data stays in `~/.keystand`, i.e. `%USERPROFILE%\.keystand`. |
| 2 | `src/core/path.ts` (all of it), `src/core/fs.ts:12` (`guard`), `src/core/fs.ts:186` (symlink target) | Paths split on `/`, absolute means starts with `/`, comparison is case-sensitive. A `C:\Users\me` would resolve as relative to the cwd. | `path.ts` understands drive roots (`C:/`), UNC (`//server/share/`), `\` input and the `\\?\` prefix `realPath` may return; `within` ignores case on Windows. Paths are handled with `/` inside Keystand (Deno accepts both). |
| 3 | 15 places `x.startsWith("/")` as "is absolute" (`src/helper/server.ts:1004,1023,1054,1268`, `drive.ts:143,197,233`, `manual.ts:150,173`, `phase3.ts:187`, `phase4.ts:286,659,990`, `stores/env_file.ts:101`, `stores/base.ts:394`) | A project folder or env file from the CLI is dropped on Windows (it looks relative), so the helper loses the project root. | `isAbsolute()` from `path.ts` everywhere. |
| 4 | `src/core/ledger.ts:15` (`PATHLIKE`), `src/core/db.ts:49-62` (the SQLite `CHECK` mirror) | The ledger refuses path-like text: `/Users/`, `/home/`, `/private/`, `/tmp/`, `/var/`, `~/` and `C:\` (a drive with backslashes, already there). Missing: `C:/`, UNC `\\server\share`, `~\`. | `PATHLIKE` and the SQL `GLOB` heads extended (kept equal by `tests/deno/db_test.ts`). |
| 5 | `src/core/fs.ts:91,106,133,252,254,279,335` and `tempFile0600` (`Deno.chmod`, `mode: 0o600`) | `chmod` 0600/0700. `Deno.chmod` is not supported on Windows (it throws), and `mode` in `open`/`mkdir` is ignored. | `secure()` in `fs.ts`: chmod on POSIX; on Windows `icacls <path> /inheritance:r /grant:r <you>:F` (`(OI)(CI)F` for a folder), run by the runner's registered ACL hook. Best effort: under `%USERPROFILE%` the default ACL already excludes other users. |
| 6 | `src/core/fs.ts:317` (`isExecutableFile`) | An executable has an exec bit in `stat().mode`. On Windows `mode` is null. | A file with an executable extension counts. |
| 7 | `src/helper/stores/runner.ts:12-13,105` | `PATH` is split on `:`; the binary is `name`; the default PATH is `/bin:/usr/bin`; the child env is `PATH HOME USER LOGNAME LANG LC_ALL TMPDIR`. | `;` on Windows; `name` tried with `.exe`, `.com`, `.cmd`, `.bat` from `%PATHEXT%` (a real `.exe` first); default PATH from `%SystemRoot%`; the base env adds `SystemRoot USERPROFILE APPDATA LOCALAPPDATA PATHEXT COMSPEC TEMP TMP ...` (no secret among them). A `.cmd` shim (npm-installed CLIs such as `bw`, `vercel`) runs through `cmd.exe`, so it only gets plain argument characters (`batchArgsSafe`). |
| 8 | `src/helper/stores/runner.ts:175`, `src/helper/recovery.ts:38`, `src/cli/dryrun.ts:127` (`kill("SIGKILL")`) | A timeout kills the child (and on POSIX the child is the only process that matters). A Windows child can leave grandchildren. | `taskkill /T /F /PID` from `%SystemRoot%\System32` (absolute path) in the runner; the two short probes keep the plain kill. |
| 9 | `src/helper/stores/keychain.ts`, `secret_tool.ts`, `src/helper/recovery.ts`, `src/helper/fingerprint.ts:117`, `src/cli/dryrun.ts:165-210` | The recovery store is macOS `security` or Linux `secret-tool`. | New `wincred` store (Windows Credential Manager through PowerShell, secret on stdin); `platformRecovery()` returns it on Windows. The fingerprint salt (not a key) uses its 0600 file there (ACL-restricted). |
| 10 | `src/cli/next.ts:126-133` (`cmdServe`) | The helper must start in `$HOME` (its baked write permission is relative), compared as `realPath(cwd) === realPath(home)`. | Home from `homeDir()`, compared case-insensitively with `\` and `/` treated alike on Windows (`sameFolder`). |
| 11 | `src/cli/add.ts:160` (`clipboardTools`) | `pbpaste`/`wl-paste`/`xclip`/`xsel`. | Windows: PowerShell `Get-Clipboard -Raw` / `Set-Clipboard -Value $null`, by `powershell.exe`'s absolute path. |
| 12 | `src/permissions.ts:112-289` | `--allow-run` names without `.exe`; `security,secret-tool,pb*,xclip...`; `--allow-env=HOME,...`. | `windowsFlags()`: the Windows build drops the POSIX-only tools, adds `powershell icacls taskkill schtasks`, each also as `name.exe` and `name.cmd`, and the Windows env names. macOS and Linux flags are unchanged (the CLI also gets `launchctl,systemctl` for `autostart`). `tools/compile.ts` bakes the right set per target. |
| 13 | `src/helper/scan.ts:116-154` (`DENY`) | The never-scan list names macOS and Linux places only. | `AppData\Local\Google`, Edge, Brave, Mozilla, Thunderbird, `Microsoft\Credentials`, `Microsoft\Protect`, ... added. |
| 14 | `src/helper/stores/env_file.ts:35` (`FORBIDDEN_DIRS`), `src/core/idents.ts:21` (`ENV_DENY_EXACT`) | No Windows folders or variables in either list. | `AppData` forbidden for env files; `USERPROFILE APPDATA LOCALAPPDATA PATHEXT COMSPEC SYSTEMROOT WINDIR TEMP TMP USERNAME` reserved as variable names. |
| 15 | `src/cli/profiles.ts:339-344` (doctor's file-mode check) | Reads `stat().mode` and says `chmod 600`. | Windows has no mode, so the check is skipped there (mode is null). The ACL is not inspected; the manual test plan checks it with `icacls`. |
| 16 | (none found) | Chrome profile folders: no code lists browser profile directories on disk. | Nothing to fix: the extension reports its own profile when it pairs, and no code lists browser profile directories on disk. `platform.ts chromeUserDataDirs()` records where each OS keeps them (for docs and tests only), including `%LOCALAPPDATA%\Google\Chrome\User Data` and `Chrome for Testing`. |
| 17 | `site/install.sh:26-31,141` | `uname`, `tar`, `pgrep`, `nohup`, `~/.local/bin`; Windows refused. | `site/install.ps1` (below). |
| 18 | `tools/release.ts:57,165-170,288-295` | The release already cross-compiles `windows-x64` to a `.zip` and the README inside says `cd ~ && keystand-helper serve`. | README for Windows says PowerShell; the zip is unchanged. |
| 19 | `extension/welcome.html:35,41`, `extension/update.js:12`, `docs/store-listing.md:129` | One install command, `curl ... | sh`. | OS-specific one-liner (`irm ... | iex` on Windows). |
| 20 | Line endings | Generated files and `.env` are written with `\n`. | Unchanged: `env_file.ts` already splits on `\r\n`, and PowerShell 5.1 reads LF scripts. `install.ps1` is ASCII only so the console code page cannot damage it. |
| 21 | `tools/*.ts` (`HOME`, `chmod`, `osascript`, `unzip` in `release.ts`, git hooks) | Maintainer tooling. | Out of scope: building Keystand is supported on macOS and Linux only. The compiled Windows binaries are cross-built there. |

Not changed on purpose: the extension itself (no OS-specific code), the recipes, the helper's HTTP surface.

(Phases 1 to 5 sections follow as the work lands.)
