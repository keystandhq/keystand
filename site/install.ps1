# Keystand installer for Windows, served at https://keystand.dev/install.ps1 (copied there by site/build.ts).
#
#   irm https://keystand.dev/install.ps1 | iex
#
# Windows 10 1809 or later / Windows 11, x64, PowerShell 5.1 or later. Downloads the windows-x64 zip from the latest
# GitHub release of keystandhq/keystand (or the one KEYSTAND_VERSION names), checks the release's SHA256SUMS against
# the Keystand release key pinned below (an Ed25519 signature, checked with ssh-keygen -Y verify; no usable
# ssh-keygen, no install), checks the zip's SHA-256 against SHA256SUMS (no match, no install), and puts keystand.exe
# and keystand-helper.exe into %LOCALAPPDATA%\Keystand\bin and the unpacked Chrome extension into
# %LOCALAPPDATA%\Keystand\extension (for "Load unpacked" until the Chrome Web Store listing is live). It adds the bin
# folder to YOUR user PATH (never the machine PATH), then runs `keystand start`, exactly what you would type: the
# helper starts now, hidden, from your home folder, and again each time you sign in (a per-user Scheduled Task, else
# your HKCU Run entry; `keystand stop` undoes it). It needs no administrator rights, never uses http, and talks to
# github.com only (GitHub itself redirects release files to its own download hosts). A failure ends with an error
# (exit code 1 when run as a script). Verifying by hand: SECURITY.md "Verifying Keystand".
#
# Settings (PowerShell sets them first, in the same window):
#   $env:KEYSTAND_VERSION='2.0.0'; irm https://keystand.dev/install.ps1 | iex       that release, not the latest
#   $env:KEYSTAND_INSTALL_DIR='D:\tools\keystand'; irm https://keystand.dev/install.ps1 | iex   another folder
#   $env:KEYSTAND_NO_START='1'; irm https://keystand.dev/install.ps1 | iex           install only: do not start it
#
# This file is plain ASCII on purpose (Windows PowerShell 5.1 reads a download in the console's code page).

function Install-Keystand {
  $ErrorActionPreference = 'Stop'
  Set-StrictMode -Version 2

  $Repo = 'keystandhq/keystand'
  # The release signing key keystand-release-1 (tools/release_sign.ts RELEASE_KEYS; `deno task release pins` prints
  # this form; tests/deno/install_test.ts keeps it equal to site/install.sh). Fingerprint
  # sha256:651b:34ee:eabf:d6d6:3583:423b:c700:70e7, OpenSSH SHA256:DNPc+b9nSfBCeIa7uZ7KmQD3l4PQzfLK942FaAraLw0.
  $ReleaseSshKey = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIN9031sJ4Uh/YFAnk6u4xsjV8Cs6RdpXoOHfuwUb+V0Y'
  $HelpVerify = "https://github.com/$Repo/blob/main/SECURITY.md#verifying-keystand"

  function Say($m) { Write-Host $m }
  function Die($m) { throw "keystand install: $m" }

  if ($PSVersionTable.PSVersion -lt [version]'5.1') { Die 'needs Windows PowerShell 5.1 or later' }
  if ($env:OS -ne 'Windows_NT') { Die 'this installer is for Windows; on macOS and Linux use: curl -fsSL https://keystand.dev/install.sh | sh' }
  $arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
  if ($arch -ne 'AMD64') { Die "no Keystand build for Windows on $arch yet (x64 only)" }
  if (-not $env:USERPROFILE -or -not $env:LOCALAPPDATA) { Die 'USERPROFILE or LOCALAPPDATA is not set' }
  [Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

  $dir = if ($env:KEYSTAND_INSTALL_DIR) { $env:KEYSTAND_INSTALL_DIR } else { Join-Path $env:LOCALAPPDATA 'Keystand\bin' }
  $dir = [IO.Path]::GetFullPath($dir)
  $extDir = Join-Path $env:LOCALAPPDATA 'Keystand\extension'
  $haveExt = $false

  # ---- which release
  $version = if ($env:KEYSTAND_VERSION) { $env:KEYSTAND_VERSION } else { '' }
  $version = $version.TrimStart('v')
  if (-not $version) {
    # github.com/<repo>/releases/latest answers with a redirect to .../releases/tag/v<version>
    $req = [Net.HttpWebRequest]::Create("https://github.com/$Repo/releases/latest")
    $req.AllowAutoRedirect = $false
    $req.UserAgent = 'keystand-install'
    $resp = $req.GetResponse()
    $loc = [string]$resp.Headers['Location']
    $resp.Close()
    $prefix = "https://github.com/$Repo/releases/tag/v"
    if (-not $loc.StartsWith($prefix)) { Die 'could not find the latest release (set KEYSTAND_VERSION)' }
    $version = $loc.Substring($prefix.Length)
    # "latest" comes from an unsigned redirect: an old release is validly signed, so refuse to be sent back to one
    $minVersion = [version]'1.0.11'
    if ($version -notmatch '^\d+\.\d+\.\d+$') { Die "GitHub says the latest Keystand is $version, which isn't a normal release; not installing" }
    if ( [version]$version -lt $minVersion) {
      Die "GitHub says the latest Keystand is $version, but this installer expects $minVersion or newer; not installing"
    }
  }
  if ($version -notmatch '^[0-9][0-9A-Za-z.\-]*$') { Die "not a version: $version" }

  $name = "keystand-$version-windows-x64"
  $archive = "$name.zip"
  $url = "https://github.com/$Repo/releases/download/v$version"
  Say "Installing Keystand $version (windows-x64) into $dir"

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ('keystand-install-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    function Get-Release($file, $optional) {
      try {
        Invoke-WebRequest -UseBasicParsing -Uri "$url/$file" -OutFile (Join-Path $tmp $file) -UserAgent 'keystand-install'
      } catch {
        if (-not $optional) { Die "could not download $file for $version" }
      }
    }
    Get-Release 'SHA256SUMS' $false
    Get-Release 'SHA256SUMS.sig' $true
    Get-Release 'SHA256SUMS.ed25519' $true

    # ---- SHA256SUMS must carry a valid signature by the pinned release key, else nothing is installed (fail closed)
    $sums = Join-Path $tmp 'SHA256SUMS'
    $sig = Join-Path $tmp 'SHA256SUMS.sig'
    if (-not (Test-Path $sig) -or (Get-Item $sig).Length -eq 0) {
      Die "release $version has no signature (SHA256SUMS.sig); not installing. See $HelpVerify"
    }
    $sshKeygen = Join-Path $env:SystemRoot 'System32\OpenSSH\ssh-keygen.exe'
    if (-not (Test-Path $sshKeygen)) {
      $found = Get-Command ssh-keygen.exe -ErrorAction SilentlyContinue
      $sshKeygen = if ($found) { $found.Source } else { '' }
    }
    if (-not $sshKeygen) {
      Die "needs ssh-keygen (OpenSSH 8.1 or later) to check the release signature; not installing.`n  Turn on Settings > Apps > Optional features > OpenSSH Client (Windows 10 version 1909 or later has 8.1), then run this again.`n  Or verify by hand: $HelpVerify"
    }
    $allowed = Join-Path $tmp 'allowed_signers'
    [IO.File]::WriteAllText($allowed, "keystand-release namespaces=`"keystand-release`" $ReleaseSshKey`n", (New-Object Text.UTF8Encoding($false)))
    $verifyOut = Join-Path $tmp 'verify.out'
    $verifyErr = Join-Path $tmp 'verify.err'
    $p = Start-Process -FilePath $sshKeygen -Wait -PassThru -NoNewWindow `
      -ArgumentList @('-Y', 'verify', '-f', "`"$allowed`"", '-I', 'keystand-release', '-n', 'keystand-release', '-s', "`"$sig`"") `
      -RedirectStandardInput $sums -RedirectStandardOutput $verifyOut -RedirectStandardError $verifyErr
    if ($p.ExitCode -ne 0) {
      Die "the signature on SHA256SUMS did not verify with the pinned Keystand release key; not installing.`n  Either the download was changed, or this ssh-keygen is older than OpenSSH 8.1 (check: ssh -V).`n  Verify by hand: $HelpVerify"
    }
    Say 'Signature OK (SHA256SUMS, Keystand release key, checked with ssh-keygen)'

    # ---- the zip, against SHA256SUMS
    Get-Release $archive $false
    $want = $null
    foreach ($line in [IO.File]::ReadAllLines($sums)) {
      $parts = $line.Trim() -split '\s+', 2
      if ($parts.Count -eq 2 -and $parts[1].TrimStart('*') -eq $archive) { $want = $parts[0].ToLowerInvariant() }
    }
    if (-not $want -or $want -notmatch '^[0-9a-f]{64}$') { Die "SHA256SUMS has no valid line for $archive; not installing" }
    $got = (Get-FileHash -Algorithm SHA256 -Path (Join-Path $tmp $archive)).Hash.ToLowerInvariant()
    if ($got -ne $want) { Die "checksum mismatch for $archive (expected $want, got $got); not installing" }
    Say "Checksum OK ($archive)"

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $x = Join-Path $tmp 'x'
    [IO.Compression.ZipFile]::ExtractToDirectory((Join-Path $tmp $archive), $x)
    $bins = @('keystand.exe', 'keystand-helper.exe')
    foreach ($b in $bins) {
      if (-not (Test-Path (Join-Path $x "$name\$b"))) { Die "$archive has no $b" }
    }
    # the Playwright Extension's program, when the zip has it (older ones don't)
    if (Test-Path (Join-Path $x "$name\keystand-playwright.exe")) { $bins += 'keystand-playwright.exe' }
    $extSrc = Join-Path $x "$name\extension"

    # ---- install (a running helper holds its file open: stop it, install, start it again below)
    $wasRunning = @(Get-Process -Name 'keystand-helper' -ErrorAction SilentlyContinue |
        Where-Object { $_.Path -and $_.Path.StartsWith($dir, [StringComparison]::OrdinalIgnoreCase) })
    foreach ($proc in $wasRunning) { Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue }
    if ($wasRunning.Count -gt 0) { Start-Sleep -Milliseconds 700 }
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
    foreach ($b in $bins) {
      Copy-Item -Force (Join-Path $x "$name\$b") (Join-Path $dir ".$b.new")
      Move-Item -Force (Join-Path $dir ".$b.new") (Join-Path $dir $b)
    }
    Say "Installed $dir\keystand.exe and $dir\keystand-helper.exe"
    & (Join-Path $dir 'keystand.exe') --version
    if ($LASTEXITCODE -ne 0) { Die "$dir\keystand.exe does not run on this computer" }

    # ---- the unpacked extension (same files as the Web Store zip; releases before it was bundled have none)
    if (Test-Path (Join-Path $extSrc 'manifest.json')) {
      $extNew = "$extDir.new"
      if (Test-Path $extNew) { Remove-Item -Recurse -Force $extNew }
      New-Item -ItemType Directory -Force -Path (Split-Path $extDir) | Out-Null
      Copy-Item -Recurse -Force $extSrc $extNew
      if (Test-Path $extDir) { Remove-Item -Recurse -Force $extDir }
      Move-Item -Force $extNew $extDir
      $haveExt = $true
      Say "Chrome extension (unpacked): $extDir"
    }
  } finally {
    Remove-Item -Recurse -Force -Path $tmp -ErrorAction SilentlyContinue
  }

  # ---- your user PATH (the registry value is read unexpanded and written back as an expandable string)
  $envKey = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  try {
    $old = [string]$envKey.GetValue('Path', '', [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
    $have = @($old -split ';' | Where-Object { $_ } | ForEach-Object { $_.TrimEnd('\') })
    if ($have -notcontains $dir.TrimEnd('\')) {
      $new = if ($old) { "$dir;$old" } else { $dir }
      $envKey.SetValue('Path', $new, [Microsoft.Win32.RegistryValueKind]::ExpandString)
      # tell running programs the environment changed (the usual way to do it without a reboot)
      [Environment]::SetEnvironmentVariable('KEYSTAND_PATH_REFRESH', '1', 'User')
      [Environment]::SetEnvironmentVariable('KEYSTAND_PATH_REFRESH', $null, 'User')
      Say "Added $dir to your PATH (new terminals see it)"
    }
  } finally {
    $envKey.Close()
  }
  if (($env:Path -split ';') -notcontains $dir) { $env:Path = "$dir;$env:Path" }

  # ---- start it: `keystand start` (now, and at every sign-in), else hidden for this session only
  $helperExe = Join-Path $dir 'keystand-helper.exe'
  $ours = { @(Get-Process -Name 'keystand-helper' -ErrorAction SilentlyContinue |
      Where-Object { $_.Path -and $_.Path -ieq $helperExe }) }
  # a helper from another folder (an older install) holds the port: say so, never stop it behind your back
  $others = @(Get-Process -Name 'keystand-helper' -ErrorAction SilentlyContinue |
      Where-Object { -not $_.Path -or $_.Path -ine $helperExe })
  $running = $false
  $atLogin = $false
  # (KEYSTAND_NO_START skips this, except that a helper this install stopped to replace its file is started again)
  if ((-not $env:KEYSTAND_NO_START) -or $wasRunning.Count -gt 0) {
    if ($others.Count -gt 0) {
      $p0 = $others[0]
      $where = if ($p0.Path) { $p0.Path } else { 'another folder' }
      Say ''
      Say "Another Keystand helper is running ($where, process $($p0.Id)), not the one just installed."
      Say "  Stop it: Stop-Process -Id $($p0.Id)   then run: keystand start"
    } else {
      $data = Join-Path $env:USERPROFILE '.keystand'
      New-Item -ItemType Directory -Force -Path $data | Out-Null
      Push-Location $env:USERPROFILE
      try {
        & (Join-Path $dir 'keystand.exe') start | Out-Null
        $atLogin = ($LASTEXITCODE -eq 0)
      } catch {
        $atLogin = $false
      } finally {
        Pop-Location
      }
      if (@(& $ours).Count -eq 0) {
        Start-Process -FilePath (Join-Path $dir 'keystand-helper.exe') -ArgumentList 'serve' `
          -WorkingDirectory $env:USERPROFILE -WindowStyle Hidden `
          -RedirectStandardOutput (Join-Path $data 'helper.log') -RedirectStandardError (Join-Path $data 'helper.err.log')
        Start-Sleep -Seconds 2
      }
      $running = (@(& $ours).Count -gt 0)
    }
  }
  Say ''
  if ($running -and $atLogin) {
    Say 'Keystand is running, and starts again when you sign in. Turn that off: keystand stop'
  } elseif ($running) {
    Say 'Keystand is running (for this session; to start it at every sign-in too: keystand start)'
  } elseif ($others.Count -eq 0) {
    Say 'Start it: keystand start'
  }

  # ---- the same four steps the setup page and README.txt show (tests/deno/install_test.ts keeps them in step)
  Say ''
  Say 'Next:'
  if ($haveExt) {
    Say '  1. Add the extension to Chrome: open chrome://extensions, turn on Developer mode (top right),'
    Say "     click Load unpacked and pick this folder: $extDir"
    Say '     (paste that path into the folder box of the picker)'
  } else {
    Say '  1. Add the Keystand extension to Chrome: https://keystand.dev/docs/#install'
  }
  Say '  2. On the Keystand setup page that opens, click Allow automation.'
  Say '  3. Pair: keystand pair <code>   (the code is on the setup page)'
  Say '  4. Your first key: keystand tour'
  Say '  Stuck? keystand doctor   (open a new terminal first if keystand is not found yet)'
  if ($haveExt -and -not $env:KEYSTAND_NO_START) {
    # Chrome opens chrome:// pages only from its own command line; "chrome" resolves through Windows' App Paths
    try { Start-Process -FilePath 'chrome' -ArgumentList 'chrome://extensions' -ErrorAction Stop } catch { }
  }
}

try {
  Install-Keystand
} catch {
  Write-Host ($_.Exception.Message) -ForegroundColor Red
  # `irm | iex` runs this in your own window: `exit` would close it, so the error goes on as a terminating error (an
  # agent or script sees a failure, not success); run as a file (powershell -File install.ps1) it exits 1.
  if ($MyInvocation.MyCommand.Path) { exit 1 }
  throw 'keystand install failed (see the line above)'
}
