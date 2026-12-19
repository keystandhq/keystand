# Native browser prompts

Some of what a site can bring up is not page DOM but Chrome's own UI: JavaScript dialogs, "Leave site?", permission
bubbles, pickers, the HTTP sign-in box, download and password bubbles, protocol prompts. The engine can't see or press
any of it, and some of it freezes the page, which used to leave a run waiting forever. This page says, case by case,
what Chrome does, what the extension can see, what Keystand does now, and what is left to the human. No OS accessibility
is used anywhere: only `chrome.debugger` (tab target), `chrome.tabs`, `chrome.scripting` and `chrome.contentSettings`,
all of which the extension already has.

Measured 2026-12-12 in the native-prompt lab ([testing.md](testing.md#native-prompt-lab)) with Playwright's Chromium
(Chrome for Testing 159.0.8154.6), `--headless=new`, the real extension loaded and no automation client on any page.

## What Keystand does (the guard)

`background.js`, "native prompts" section. For every `get` run tab and every `revoke` tab:

1. **Attach before anything can open.** Right after the run makes its tab, `guardTab` attaches `chrome.debugger` and
   sends `Page.enable`, `Page.setInterceptFileChooserDialog {enabled}` and `Fetch.enable` (documents only,
   `handleAuthRequests`). It detaches in the run's `finally`. If attaching fails (DevTools or another debugger on the
   tab), the watchdog below still covers the tab.
2. **Answer JS dialogs by one rule** (`nativeAnswer`, never blind):
   - `alert`: closed (it has only OK); the run goes on.
   - `confirm`: Cancel, unless the recipe's `revoke.nativeConfirm` (or a drive click's `nativeConfirm`) is text of at
     least 3 characters, not "ok"/"true"/"yes", that the message contains. Then OK, once. An unexpected confirm stops
     the run. On the Playwright runner, a recipe with `revoke.method: "auto"` (decided 2026-12-19) answers OK without
     that text, once, only when the confirm opened from the delete press made in our key's row and its message says
     delete, revoke or remove and not all, every or selected. Any other is Cancel and the revoke stops
     (`native-prompt`).
   - `prompt`: Cancel, never filled. An unexpected one stops the run. One exception reads (never fills) it: a mints
     click with `capturePrompt` (engine 10, [recipes.md](recipes.md#recipe-format-lint-enforced)) arms the guard for
     that one click; the first `prompt` from a frame on the recipe's domains (https) has its default text kept as the
     captured key (a copy-to-clipboard fallback, `window.prompt(message, key)`: Comet) and is still answered Cancel. Not
     armed, disarmed, another domain, a second prompt, or an alert/confirm/beforeunload: the rule above.
   - `beforeunload`: Leave only while Keystand itself is navigating or closing that tab (`leavingTab`, 15 s, set by the
     run's goto steps, its return to the start page, the magic-link open, the revoke's reload and the closing of a
     finished run's tab). Otherwise Stay, and the run stops.
3. **File pickers** (`<input type=file>`, `showOpenFilePicker`, `showSaveFilePicker`, `showDirectoryPicker`) are
   intercepted: no OS picker opens, no file is ever given, and the run stops (`file-chooser`).
4. **HTTP auth** (a 401 with `WWW-Authenticate` on a page load): `Fetch.authRequired` is answered `CancelAuth` (no
   credentials, ever; the 401 page shows) and the run stops (`http-auth`). Every other paused request is continued
   untouched.
5. **Watchdog.** Every 2 s the tab must run a one-line script within 2.5 s. Three misses in a row (eight while the tab
   is still loading): detach the debugger, show another tab of the same window for 0.4 s, come back. Chrome's
   `TabModalDialogManager` closes a JS dialog whose tab is hidden (confirm and prompt as Cancel, alert as OK), but only
   when no debugger is attached, hence the detach. The run then stops with `dialog` if that cured it, else
   `unresponsive`. Three probes in a row that land on Chrome's own error page (a certificate interstitial, a network
   error) stop it with `error-page`: a certificate error is reported, never bypassed.
6. **A stopped run stays stopped.** The run's tab goes into `stuckTabs`: `inPage` and `trustedClick` refuse it, and the
   run's goto refuses it, so a run abandoned on a frozen tab can't resume clicking if the human later closes the prompt.
   The tab stays open for the human (as any failed run's tab does).
7. **Reporting.** The run fails with `RunError("native-prompt")` and `errorInfo.prompt` = one of
   `alert, confirm,
   prompt, beforeunload, file-chooser, http-auth, error-page, dialog, unresponsive` (never page
   text). A stop at or after the create click gets the mint step's index, so it is "finish by hand", never retried. The
   helper turns it into `needs_human` (`action: "native-prompt"`, exit 2) with a plain message; `revoke` answers
   `needs_human` with reason `native-prompt`. The popup's error line names the prompt.

Costs: while a run's tab is guarded Chrome shows its "Keystand started debugging this browser" bar (it was shown before
only for a trusted click). `Fetch` pauses each document request for one round trip to the service worker. Both end when
the run ends. One switch to a neighbouring tab of the same window (0.4 s) happens only when a tab has stopped answering
for about 10 s.

## The matrix

Modal level: **renderer** = the page's thread is blocked (every `chrome.scripting` call hangs); **tab-modal** = a
`WebContentsModalDialogManager` dialog: the page runs and takes scripted clicks, but `IgnoreInputEvents` drops real
(CDP) input; **bubble** = non-modal browser UI, the page is fully drivable underneath; **none headless** = headless
answered it at once, so the bubble could not be observed.

"Bare" = no debugger attached (how every run worked before). "Guard" = attached first, as above. Each row was measured
with the extension's own `chrome.scripting` / `chrome.debugger` calls, every call bounded by a timeout. In every case
other tabs, a tab in another window and `chrome.tabs` stayed responsive: nothing here is browser-modal for the
extension.

| Case                                                                                     | Modal level                                                                        | Bare: tab                                                                               | Guard: what the extension sees                                                            | What Keystand does                                                                    | Proven headless                                   |
| ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `alert()`                                                                                | renderer (tab-modal dialog)                                                        | hangs                                                                                   | `Page.javascriptDialogOpening(alert)`                                                     | closes it, run goes on                                                                | yes (guard.test)                                  |
| `confirm()`                                                                              | renderer                                                                           | hangs                                                                                   | `javascriptDialogOpening(confirm)`                                                        | Cancel unless expected text; stop                                                     | yes                                               |
| `prompt()`                                                                               | renderer                                                                           | hangs                                                                                   | `javascriptDialogOpening(prompt)`                                                         | Cancel; stop                                                                          | yes                                               |
| `prompt(msg, key)` on a `capturePrompt` mint click                                       | renderer                                                                           | hangs                                                                                   | `javascriptDialogOpening(prompt)`, `defaultPrompt`, `url`                                 | on the recipe's domains: text kept as the key, Cancel, run goes on; else Cancel; stop | yes (guard.test: copy, no flag, other-site frame) |
| any of the three, opened before attach                                                   | renderer                                                                           | hangs                                                                                   | nothing; `Page.enable` itself hangs, `handleJavaScriptDialog` says "No dialog is showing" | watchdog: detach, tab switch closes it (Cancel), stop `dialog`                        | yes                                               |
| `beforeunload`, navigation                                                               | renderer, not closed by a tab switch or a new navigation                           | hangs, `chrome.tabs.update` and `remove` blocked                                        | `javascriptDialogOpening(beforeunload)`                                                   | Leave if Keystand is leaving, else Stay + stop                                        | yes                                               |
| `beforeunload`, `chrome.tabs.remove`                                                     | same                                                                               | tab stays open                                                                          | same                                                                                      | Leave if Keystand closes it                                                           | yes                                               |
| `window.open` blocked                                                                    | none (omnibox icon)                                                                | ok, `null` returned                                                                     | `Page.windowOpen`                                                                         | `sso_popups` rule (existing)                                                          | yes (`contentSettings.popups` allow → opened)     |
| `<input type=file>`, `showOpen/Save/DirectoryPicker`                                     | OS picker (tab-modal sheet on macOS)                                               | ok (headless: AbortError)                                                               | `Page.fileChooserOpened`                                                                  | intercepted, never answered, stop                                                     | yes                                               |
| geolocation, notifications, camera, microphone, clipboard-read, MIDI, persistent-storage | bubble                                                                             | ok (headless denies at once; visible: pending, page drivable)                           | nothing                                                                                   | nothing needed: the page stays drivable                                               | visible pass                                      |
| `getDisplayMedia`                                                                        | tab-modal picker                                                                   | ok, pending; real clicks dropped, scripted clicks work                                  | nothing                                                                                   | watchdog not triggered; a run fails on its next step                                  | yes (probe: script only)                          |
| WebUSB / serial / HID / Bluetooth choosers                                               | bubble                                                                             | ok, pending                                                                             | nothing (`DeviceAccess` is not allowed to extensions)                                     | nothing needed                                                                        | liveness only                                     |
| fullscreen                                                                               | toast                                                                              | ok, entered without a prompt                                                            | nothing                                                                                   | nothing needed (`contentSettings.fullscreen` is a no-op now)                          | yes                                               |
| pointer lock                                                                             | toast                                                                              | ok, locked; real clicks go to the lock target                                           | nothing                                                                                   | nothing needed                                                                        | yes                                               |
| download, several downloads, risky type                                                  | bubble                                                                             | ok                                                                                      | `Page.downloadWillBegin/Progress`                                                         | nothing needed (`Page/Browser.setDownloadBehavior` refused to extensions)             | liveness only                                     |
| password save / change                                                                   | bubble                                                                             | ok                                                                                      | navigation events only                                                                    | nothing needed                                                                        | liveness only                                     |
| HTTP Basic auth                                                                          | tab-modal login dialog (headless: cancelled, error page)                           | ok (error page)                                                                         | `Fetch.authRequired`                                                                      | `CancelAuth`, stop `http-auth`                                                        | yes                                               |
| client certificate request                                                               | tab-modal selector                                                                 | ok (headless: no cert, continued)                                                       | nothing                                                                                   | nothing; a run fails on its next step                                                 | liveness only                                     |
| certificate error                                                                        | interstitial                                                                       | scripts refused ("showing error page")                                                  | nothing (`Security` is not allowed to extensions)                                         | watchdog: stop `error-page`, never bypass                                             | yes                                               |
| `registerProtocolHandler`                                                                | bubble                                                                             | ok                                                                                      | nothing                                                                                   | nothing needed                                                                        | liveness only                                     |
| external protocol link (`custom://`, `mailto:`)                                          | tab-modal dialog                                                                   | ok                                                                                      | navigation started, then nothing                                                          | nothing needed                                                                        | liveness only                                     |
| `window.print()`                                                                         | renderer: print preview blocks the page (visible pass), not closed by a tab switch | headless returns at once; visible: hangs                                                | nothing                                                                                   | watchdog stops `unresponsive`                                                         | visible pass                                      |
| `<select>`, date and colour pickers                                                      | popup widget (macOS: native menu / panel)                                          | ok                                                                                      | nothing                                                                                   | nothing needed                                                                        | liveness only                                     |
| PWA install                                                                              | omnibox                                                                            | no `beforeinstallprompt` on the lab host                                                | nothing                                                                                   | nothing needed                                                                        | n/a                                               |
| WebAuthn create                                                                          | tab-modal dialog                                                                   | ok, pending; real clicks dropped                                                        | nothing (`WebAuthn.enable` works but would replace the user's authenticators: not used)   | passkeys are the human's (hard limit)                                                 | yes                                               |
| FedCM                                                                                    | bubble / dialog                                                                    | ok, pending (guard: NetworkError, no account)                                           | nothing (`FedCm` not allowed to extensions)                                               | nothing needed                                                                        | liveness only                                     |
| Web Share                                                                                | OS sheet                                                                           | ok, pending                                                                             | nothing                                                                                   | nothing needed                                                                        | liveness only                                     |
| autofill suggestions                                                                     | popup                                                                              | skipped: a fresh profile has no saved address or card                                   |                                                                                           |                                                                                       | no                                                |
| Translate bar                                                                            | bubble                                                                             | skipped: needs Google's translate service (the lab maps every non-lab host to NOTFOUND) |                                                                                           |                                                                                       | no                                                |

What `chrome.debugger` allows an extension on a tab target (measured): `Page.*` (including `handleJavaScriptDialog`,
`setInterceptFileChooserDialog`, `navigate`), `Fetch.*`, `Input.*`, `Emulation.*`, `WebAuthn.*`, `Storage.getCookies`,
`Target.setAutoAttach`. Refused: every `Browser.*` (`setDownloadBehavior`, `grantPermissions`, `setPermission`,
`getVersion`), `Page.setDownloadBehavior` ("Cannot access browser-level commands"), `Security.*` (so no
`certificateError` events and no way to ignore one, which we want), `DeviceAccess.*`, `FedCm.*`, `SystemInfo.*`,
`Target.getTargets` / `setDiscoverTargets`.

## Why (Chromium source)

- `components/javascript_dialogs/tab_modal_dialog_manager.cc`: `RunJavaScriptDialog` shows alert/confirm/prompt
  tab-modally; the renderer waits on the reply. `OnVisibilityChanged(HIDDEN)` → `HandleTabSwitchAway(kTabHidden)`
  answers an alert OK and closes a confirm/prompt as Cancel, **but returns early when a debugger is attached**. A dialog
  from a tab that isn't the foremost one is not shown at all (alert answered at once, confirm/prompt suppressed), again
  unless a debugger is attached. `DidStartNavigation` closes the dialog for reloads and history navigations.
  beforeunload goes through `RunBeforeUnloadDialog`, which the same file never closes on a tab switch: that is why only
  the attached-first guard can answer it.
- `content/browser/devtools/protocol/page_handler.cc`: `Page.handleJavaScriptDialog` needs the dialog that
  `DidRunJavaScriptDialog` reported to this session; a dialog that opened before `Page.enable` was never reported, so
  the command fails ("No dialog is showing"), and `Page.enable` waits on the blocked renderer.
- `components/web_modal/web_contents_modal_dialog_manager.cc`: `BlockWebContentsInteraction(true)` takes
  `IgnoreInputEvents` on the WebContents while a tab-modal dialog (HTTP auth, external protocol, screen-share picker,
  WebAuthn, print preview, client-certificate selector) is up. The page still runs, so scripts and `element.click()`
  work underneath, but trusted CDP input is dropped (matrix: `getDisplayMedia`, WebAuthn). These dialogs close when the
  tab commits a navigation to another site.
- Bubbles (`PermissionRequestManager`, the download bubble, the password bubble, chooser bubbles) are views anchored to
  the toolbar: they block nothing, and the page is fully drivable under them ("operate underneath"). They stay drawn
  over the human's window until dismissed or the tab navigates.

## Only by policy or flag (not something the extension can do)

Each of these shows "Your browser is managed by your organization" in Chrome's menu and `chrome://management`, which is
why Keystand doesn't ask for them. Names checked against `components/policy/resources/templates/policies.yaml`
(2026-12-12).

| To stop                     | Policy                                                                                                                                                                                   |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| permission bubbles          | `DefaultGeolocationSetting`, `DefaultNotificationsSetting`, `AudioCaptureAllowed`, `VideoCaptureAllowed`, `DefaultClipboardSetting`, `DefaultWindowManagementSetting` (2 = block)        |
| device choosers             | `DefaultWebUsbGuardSetting`, `DefaultSerialGuardSetting`, `DefaultWebHidGuardSetting`, `DefaultWebBluetoothGuardSetting`                                                                 |
| file pickers                | `AllowFileSelectionDialogs` (false); `DefaultFileSystemReadGuardSetting`, `DefaultFileSystemWriteGuardSetting`                                                                           |
| pop-up blocking             | `DefaultPopupsSetting`, `PopupsAllowedForUrls`                                                                                                                                           |
| downloads                   | `DefaultAutomaticDownloadsSetting`, `AutomaticDownloadsAllowedForUrls`, `AutomaticDownloadsBlockedForUrls`, `DownloadRestrictions`, `PromptForDownloadLocation`, `DownloadBubbleEnabled` |
| password / autofill bubbles | `PasswordManagerEnabled`, `PasswordLeakDetectionEnabled`, `AutofillAddressEnabled`, `AutofillCreditCardEnabled`                                                                          |
| Translate                   | `TranslateEnabled`                                                                                                                                                                       |
| external protocols          | `AutoLaunchProtocolsFromOrigins`, `ExternalProtocolDialogShowAlwaysOpenCheckbox`                                                                                                         |
| protocol handlers           | `RegisteredProtocolHandlers`                                                                                                                                                             |
| print                       | `PrintingEnabled`, `DisablePrintPreview`                                                                                                                                                 |
| screen capture, fullscreen  | `ScreenCaptureAllowed`, `FullscreenAllowed`                                                                                                                                              |
| HTTP auth                   | `AllowCrossOriginAuthPrompt`, `BasicAuthOverHttpEnabled`, `AuthServerAllowlist`                                                                                                          |
| client certificates         | `AutoSelectCertificateForUrls`                                                                                                                                                           |
| certificate errors          | `SSLErrorOverrideAllowed` (false: no "Proceed"; never set to bypass)                                                                                                                     |

No policy suppresses JavaScript dialogs or beforeunload (only `DefaultJavaScriptSetting`, which turns script off).
Lab-only flags used: `--headless=new`, `--host-resolver-rules`, `--ignore-certificate-errors-spki-list` (the fixture
certificate only, so the bad-certificate host still shows the real interstitial). Never on a person's browser.

## What can't be done without OS accessibility

Said plainly: the extension cannot press, read or close any **bubble** (permission, chooser, download, password,
Translate, protocol handler) or **OS sheet** (file picker if not intercepted, Web Share, the macOS colour panel, print
dialog). It cannot answer a **tab-modal** dialog Chrome draws itself (HTTP auth beyond Cancel, client-certificate
selector, external-protocol dialog, screen-share picker, WebAuthn, print preview), and it cannot answer a
**beforeunload** that opened while no debugger was attached. What it can do is: not cause them, keep driving the page
under the non-modal ones, cancel what CDP lets it cancel, detect the rest and hand the tab to the human with a clear
message. Bubbles left over from a run stay on the human's screen until they dismiss them or the tab navigates.

## Visible-window pass (2026-12-12)

`tests/e2e/native/visible.js` (`npm run visible`, macOS): Playwright's Chromium launched in the background with
`open -g -n -a "<…/Google Chrome for Testing.app>" --args --user-data-dir=<temp> --remote-debugging-port=<free>
--load-extension=<lab copy> about:blank`,
driven over CDP through the extension's worker only, `lsappinfo front` compared before the launch and after every case
(the pass stops at the first change), closed with `Browser.close`, then anything naming the temp profile killed. One
run, 14 cases, bare and with a `contentSettings` block rule: focus never moved (but the front app was `loginwindow`
throughout, i.e. the screen was locked, so this says little about stealing focus from an app in use), leak check clean.

| Case                                                                  | Visible result                                                                                                                                                                                      |
| --------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| notifications, camera, clipboard-read                                 | the request stays **pending** (the bubble is up); the page stays fully drivable, real clicks included. With a per-origin `contentSettings` **block** rule the request is denied at once, no bubble. |
| geolocation                                                           | denied at once even bare (no location provider in the lab)                                                                                                                                          |
| `window.print()`                                                      | **renderer hang**: print preview blocks the page; the tab switch does not close it. The guard's watchdog stops the run `unresponsive`.                                                              |
| HTTP Basic auth                                                       | Chrome's own error page in the tab (scripts refused); the guard's `Fetch.authRequired` catches it first                                                                                             |
| external protocol                                                     | the page stays drivable; the debugger session is detached by the protocol launch ("Detached while handling command"), so a guard loses its attachment there (the watchdog still covers the tab)     |
| `getDisplayMedia`, WebAuthn                                           | pending; scripted clicks work, **real clicks are dropped** (tab-modal `IgnoreInputEvents`)                                                                                                          |
| downloads (plain, several, risky type), password save, WebUSB chooser | the page stays fully drivable                                                                                                                                                                       |

Not adopted: per-run `contentSettings` block rules. They do stop the permission bubbles, but no run needs that (a bubble
never freezes the page), and CLAUDE.md's Chrome Web Store invariant is that `contentSettings.popups` is the only browser
setting the extension changes.

Still needs a human at a visible, unlocked screen (maintainer, later): whether launching or a bubble takes focus from an
app in use; the download bubble's "multiple downloads" and dangerous-download prompts as drawn; the password-save
bubble; the Translate bar (needs Google's service); the autofill dropdown (needs a saved address); what the HTTP auth
dialog looks like when Chrome shows one instead of the error page.

## For the maintainer, on Old Mac

- The lab is dev-only and headless: `cd tests/e2e && npm run setup` once, then `npm run native` (the guard tests, about
  4 minutes) and `npm run matrix` (every case, about 25 minutes; JSON with
  `node native/matrix.js --json
  .out/native-matrix.json`). Both use Playwright's Chromium only, one browser at a time,
  a temp profile they delete, and fail with "LEAK" if a browser process outlives the run. On Old Mac (Intel, macOS 12),
  if Playwright's Chromium won't install or start there, pin an older `playwright` in a local copy of
  `tests/e2e/package.json`; the lab needs nothing newer than Chrome 137 (the extension's minimum).
- The visible-window checks above are best done there, where stealing focus doesn't interrupt anyone.
- A live check on a real site: none of the curated sites shows a native dialog today. If one does, the run now answers
  `needs_human` with `action: "native-prompt"` instead of hanging until the helper's 360 s timeout; look at the kept
  tab.
- `nativeConfirm: "OK"` no longer accepts anything (it never matched a text): a recipe that needs a native confirm
  accepted must name text from its message, as every first-party recipe already does.
