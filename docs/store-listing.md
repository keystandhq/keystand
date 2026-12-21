# Chrome Web Store listing

Published: https://chromewebstore.google.com/detail/keystand/kjnfpkchlpgdimenlbmpjmocgojcmlid (extension id
`kjnfpkchlpgdimenlbmpjmocgojcmlid`, public; `KEYSTAND_STORE_URL` in `src/cli/chromes.ts`; a paired extension with
another id is a developer copy, loaded unpacked).

What we submit for the Keystand extension (`extension/`, version 1.1.0): the single purpose, every permission with the
code that uses it, the data-use answers, the reviewer test instructions and the listing text. Keep this file in step
with `extension/manifest.json`: `tests/consent.test.js` fails if a manifest permission has no entry here.

## Single purpose

Keystand gets API keys for the user from websites they are already signed in to, and hands each key to the Keystand
helper running on the user's own computer, which saves it where the user chose (their vault, keychain or `.env` file).
It also revokes and rotates the keys it made, on the same websites, when the user asks.

The extension does nothing on its own: every action starts from the user's local `keystand` command (or their AI agent
running it) through the helper on `127.0.0.1`, or from a click in the extension's popup.

> **Proposed change, not yet approved by the maintainer (2026-12-21, security review M1):** the popup no longer makes a
> key (its "Get key" was removed; a key is made only through the helper). Proposed wording for the sentence above: "The
> extension does nothing on its own: every key is made, checked or revoked from the user's local `keystand` command (or
> their AI agent running it) through the helper on `127.0.0.1`; the extension's popup only answers approvals, pairs and
> teaches a site." The Store text stays as submitted until the maintainer approves the new sentence.

## Permissions

| Permission                                                                                          | Why                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Where in the code                                                                                                                                                                     |
| --------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<all_urls>` (host)                                                                                 | Keystand works on whichever API-key dashboard the user asks for (165 sites in the signed recipe feed on 2026-12-20, more as recipes are added) and on that site's sign-in pages. A fixed list would need an extension update, and a re-approval by every user, for each new site. It is also how the extension reaches the local helper on `http://127.0.0.1` (the helper sends no CORS headers). The engine acts only on the running recipe's own `domains`, their sign-in pages and the Google, GitHub and Microsoft sign-in pages, and the user's Gmail only after the consent and with emailed codes on; every other page is refused in code (see "Where the extension acts" below).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `background.js` `onDomain`, `domainState`, `runRecipeV1` / `runRecipeV2`; `signin.js` `signInWhere`; `replay.js` `driveOpenProblem`, `tabState`; `probe.js` `sensitiveHost`           |
| `tabs`                                                                                              | Open the site's key page in its own tab, read the tab's URL to tell a key page from a sign-in page or an off-domain redirect (the run stops off the recipe's domains), and close the tabs a run opened.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `background.js` `waitLoaded`, `isLoginPage`, `domainState`, `workTab`, `closetabs`                                                                                                    |
| `scripting`                                                                                         | Run the engine's page functions (find a button, read the new key, list key rows) in the key page with `chrome.scripting.executeScript`, injected on demand during a run. Register `net-hook.js` and `clipboard-hook.js` only for the domains Keystand has run on (`registerContentScripts`, never Gmail or the sign-in providers); inject `recorder.js` only into the tab the user is teaching. There are no always-on content scripts. During a revoke the user asked for, `net-hook.js` reads the JSON answer of the site's own keys-list request, in memory only, to see whether the deleted key is still listed; nothing of it is stored or sent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | `background.js` `inPage`, `inSignIn`, `hookSites`, `injectRecorder`                                                                                                                   |
| `storage`                                                                                           | The user's consent, the pairing token with the local helper, recipes the user taught in this browser, and pending "finish by hand" items (site and token only, never a key).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              | `background.js` `get`/`set`; `welcome.js`; `popup.js`                                                                                                                                 |
| `alarms`                                                                                            | Wake the service worker every 30 seconds to reconnect to the local helper.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | `background.js` `chrome.alarms.create("poll")`                                                                                                                                        |
| `identity`, `identity.email`                                                                        | `chrome.identity.getProfileUserInfo` is the only way to know which Chrome profile this is. The helper routes each job to the right profile when the user runs Keystand in several (it never guesses), and the sign-in routine picks the user's own account, and only an exact match, in a Google or Microsoft account chooser. The email stays on the computer (sent only to the helper on `127.0.0.1`).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | `background.js` `profileEmail`, `pollNextLoop`, `trySignIn`                                                                                                                           |
| `debugger`                                                                                          | Some dashboards (Hugging Face's token page, for one) ignore script clicks on their Delete button. To revoke a key the user asked to revoke, after a plain click and a full pointer sequence had no effect, the extension attaches to that one tab and sends one real mouse click at the Delete control the row and dialog checks already pinned, then detaches in `finally`. With the user's own `trusted_clicks: chooser` setting, it also sends one such click on the user's exact-email account row or the single Continue button of a Google/GitHub/Microsoft sign-in page that ignored a script click (the point is confirmed with `elementFromPoint` first). Never for creating keys, typing, passwords or anything else. During a revoke the user asked for, `net-hook.js` reads the JSON answer of the site's own keys-list request, in memory only, to see whether the deleted key is still listed; nothing of it is stored or sent. While a key run or revoke works in its own tab, the extension also stays attached to that one tab so a JavaScript dialog or "Leave site?" box can't freeze it: a dialog is answered Cancel (OK only for a revoke's confirm whose text the recipe names, "Leave" only when Keystand itself navigates or closes the tab), a file picker is cancelled without a file, a browser sign-in box is cancelled without credentials, and the run stops for the user to look; it detaches when the run ends. Chrome can't make `debugger` optional, so it is required. | `background.js` `trustedClick`, revoke (`revokeStep` escalation), `trySignIn` (`trusted_clicks`), native prompts (`guardTab`, `nativeAnswer`; [native-prompts.md](native-prompts.md)) |
| `contentSettings`                                                                                   | Some sites (Kimi, Jina, Moonshot) open "Continue with Google/GitHub/Microsoft" in a pop-up window, and Chrome's pop-up blocker stops a window that a script's click opens. Only when the user has turned on the `sso_popups` setting themselves (in a terminal; off by default), the sign-in routine allows pop-ups for the one site it is signing in to (its exact `https://` address, never Google, GitHub, Microsoft, mail or bank sites) just for the one click on that site's sign-in button, then puts the user's own pop-up setting back right away (and on the next start if the browser closed in between). It reads the pop-up setting for that one address first and changes no other content setting.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | `background.js` `allowSitePopups`, `restoreSitePopups`, `popupRuleBoot`, `trySignIn` (`sso_popups`)                                                                                   |
| `cookies` (optional, off until the user clicks "Use session cookies for login checks" in the popup) | Check whether a recipe's named session cookie is present, to tell "signed in" from "signed out" without opening a tab. Presence only: the cookie's value is never read, stored or sent.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `background.js` `sessionCookiePresent`                                                                                                                                                |

### Where the extension acts

`<all_urls>` is what Chrome grants; what the extension does is narrower, enforced in code:

- **A recipe acts only on its own `domains`.** Every step checks the tab first: `domainState` / `onDomain`
  (`background.js`) refuse a goto, click or fill anywhere else (`off-domain`), v2 recipes the same through `replay.js`
  `onDomains`, and the helper's drive surface refuses to open any URL off the session's domains (`driveOpenProblem`).
  The local helper never sends a key to a check URL off those domains.
- **Sign-in pages:** the site's own (on its domains), plus the sign-in, account-chooser and basic-identity consent pages
  of Google, GitHub and Microsoft (`signInProvider` / `signInWhere` in `signin.js`, exact hostnames). Only what the
  user's `keystand settings` allow. Never a password, CAPTCHA, phone code, passkey or payment.
- **Gmail:** only after the user agreed to automation (which names reading email codes) **and** with the CLI's
  `email_codes` / `magic_links` setting on, during a run, the newest message from the recipe's sender only, to take a
  sign-in code or link, or the one confirmation a site emails to finish a delete Keystand pressed. Used once in the run;
  never stored, never sent anywhere but that site (`gmailFetch`, `signInMagicLinkFetch`, `revokeMailFetch`).
- **Refused outright:** mail, calendar, banking and brokerage hosts for drive and probe (`sensitiveHost`, `probe.js`).

## Remote code

**No remote code.** Every script is in the package. The extension does not fetch recipes, the feed or anything else from
the network: recipes are declarative JSON (steps such as "click the button labelled Create", "read the new key") that
the engine in the package interprets. A verified snapshot of the first-party recipes ships inside the package
(`recipes.json` + `.sig`, checked by `bundled.js`); newer recipes reach the extension only inside a job from the user's
local helper, which downloads and verifies the signed feed itself. Nothing in a recipe is evaluated as code; `textRe`
patterns are lint-limited, anchored data.

**Updates:** the popup's update card learns about new versions only from the local helper (`GET /ext/version` on
`127.0.0.1`, which reads them from the signed feed it already verifies) and from Chrome's own update machinery
(`chrome.runtime.onUpdateAvailable`). Its "Update now" button calls `chrome.runtime.requestUpdateCheck()` and then
`chrome.runtime.reload()`, only after the user's click and never while a run is going. These need no permission and
fetch nothing; a CLI update is a fixed command the user runs in a terminal (`update.js`, `background.js`
`extUpdateNow`).

## Data use (the Privacy practices tab)

What the extension handles, all of it only to do what the user asked, none of it sent to us by the extension (the CLI's
anonymous usage events carry the page-kind words and time buckets below, docs/telemetry.md):

| Category                            | What                                                                                                                                                                                                    | Where it goes                                                                                                                                                                                                                                                                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Authentication information          | API keys the extension creates or reads on the user's dashboards                                                                                                                                        | Only to the Keystand helper on `127.0.0.1`, which saves it in the user's chosen store. Never stored by the extension, never shown to the agent, never sent to us.                                                                                                                                                                                                |
| Personally identifiable information | The Chrome profile's email address; the account email a dashboard shows                                                                                                                                 | Only to the local helper (job routing, the ledger's "which account" note)                                                                                                                                                                                                                                                                                        |
| Personal communications             | With emailed codes on (`keystand settings`): the newest message from one recipe-named sender, to take a sign-in code or link, or the one confirmation a site emails to finish a delete Keystand pressed | Used once in the run; never stored, never sent anywhere but that site                                                                                                                                                                                                                                                                                            |
| Website content                     | Buttons, fields and key rows on the recipe's pages                                                                                                                                                      | Used in the page; masked snapshots (key-like text hidden) go to the local helper. For a get, revoke or sign-in job, the kind of each page as a fixed word (`login`, `captcha`, `keys-page`...) and time buckets also go to the local helper; the CLI includes them in its anonymous usage events unless they are off (docs/telemetry.md). No URL, text or title. |

Certifications (all true): we do not sell or transfer user data to third parties outside the approved use cases; we do
not use or transfer user data for purposes unrelated to the single purpose; we do not use or transfer user data to
determine creditworthiness or for lending.

**Limited Use statement** (also in `legal/privacy.md` §6): The use of information received from Google APIs and from the
user's browser adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements. Keystand uses
it only to get, deliver, check, rotate or revoke the user's API keys and to sign the user in to do so; it passes it only
to the Keystand helper on the user's own computer and, as masked snapshots, to the AI agent the user runs; it does not
transfer it to us, use it for advertising, or sell it, and no human at Keystand reads it.

**In-extension disclosure and consent:** on install (and whenever the consent version changes) `welcome.html` opens: the
setup page, four steps (install and start, allow automation, pair, get your first key). Step 2 is the one consent: the
disclosure in full, then the **Allow automation** button under it:

> Automation includes signing in, signing up, and reading email codes to sign up. Reading emailed sign-in codes from
> Gmail is part of the automation you agree to when you set it up: to take a sign-in code or link, or the one
> confirmation a site emails to finish a delete Keystand pressed. Used once in the run; never stored, never sent
> anywhere but that site. It reads only the pages a key you asked for needs, never a password. Keys go safely into your
> chosen vault. Your keys never come to us. Only anonymous usage counts from the command-line tool, which you can turn
> off. While a key run is going, Chrome shows "Keystand started debugging this browser". Keystand uses it to answer
> pop-up dialogs so a run never hangs. Everything can be switched off from the CLI. By allowing automation you agree to
> the Terms of Service and the Privacy Policy (links to keystand.dev/terms/ and keystand.dev/privacy/; the bundled
> `terms.html` and `privacy.html` stay in the package as offline copies)

**Step 4, the first-run tour** (`welcome.html`, `tour.js`; after pairing only): two cards, "Hear your agent talk"
(`keystand tour deepgram`) and "Ask your agent about the weather" (`keystand tour weather`), each with a copy button,
plus a line to give the agent. It shows the helper's live record of the tour (signing in, delivering, done) and, when
done, collapses to a small "Keystand is ready" panel with the result: a weather line, or a Play button for the one mp3
the helper holds (the setup page asks the background for it; the background makes one GET to the helper on 127.0.0.1
with the pairing token, extension origin only; the page plays it in an `<audio>` element from a `blob:` URL). The
extension makes no other request and runs no code the helper sends: the key and the demo call stay in the CLI, and
nothing on the page is a key. The popup shows a one-line banner while the tour isn't done.

Until it is clicked the extension takes no job, doesn't pair with (or even look for) the helper, handles no key, opens
no page and never opens Gmail (`consented()` in `background.js`; `CONSENT_VERSION` `automation-4`). `automation-4`
(2026-12-21, decided by the maintainer) adds the two sentences of the listing, word for word, as "Your Gmail": "Reading
emailed sign-in codes from Gmail is part of the automation you agree to when you set it up: to take a sign-in code or
link, or the one confirmation a site emails to finish a delete Keystand pressed. Used once in the run; never stored,
never sent anywhere but that site." Every earlier agreement (`automation-1` to `automation-3`, the split `disclosure-1`
plus a separate Gmail switch) no longer counts: the record is kept, the setup page and the popup say the agreement
changed and ask once more, a job is refused with that reason, the helper refuses `get` and every job for that profile
with reason `consent_renew` (instead of waiting), and `keystand doctor` warns "Consent needs renewing on the Keystand
extension's page". `automation-3` (2026-12-17) added "You are 18 or older. When a site asks during sign-up, Keystand
confirms that for you."; `automation-2` (2026-12-12) added the debugger-bar line. What automation may do afterwards is
the CLI's `keystand settings` (`sign_in`, `sign_up`, `email_codes`, `magic_links`, ...). Once paired, the extension
sends the record (`{version, at, termsVersion}`) to the helper's `POST /consent` (paired extension only), which keeps it
in `~/.keystand/consents.json` with the Chrome profile from the pairing; `keystand doctor` shows it. The Privacy Policy
(bundled) gives the details: what is read, the profile email, the debugger bar.

## Security notes for the reviewer

- **The local connection can't be driven by websites, or by programs without the pairing token.** The helper binds
  `127.0.0.1` only, refuses any request whose `Origin` is a web origin (only `chrome-extension://` or none), checks the
  `Host` header, and requires the `X-Keystand` header. The `keystand` helper (port 8798) additionally requires a pairing
  token that the human confirms once by typing the 6-digit code the extension shows (`keystand pair <code>`); without it
  every call gets 401. The extension also keeps one WebSocket open to the helper (`ws://127.0.0.1:8798/ws`) so Chrome
  116+ does not stop its service worker after 30 seconds idle. It carries no jobs, results or keys: the helper accepts
  it only from a `chrome-extension://` origin on its own `Host`, the first message (within 5 s, at most 512 bytes) must
  be the pairing token, and the socket is closed if the pairing is removed. Jobs still travel over `/next`, `/ack` and
  `/result`. The attacks reported on other agent tools (Browser MCP, Claude Code IDE CVE-2025-52882, "ClawJacked") were
  unauthenticated localhost listeners; this design rules that class out. `/request` (start a job) is CLI-only.
- **Prompt injection:** recipes are signed, declarative data from the maintainer, never page content. Page text is never
  turned into engine instructions: the engine looks for the labels the recipe names, and text a human can't see (hidden,
  off-screen, in comments) is flagged, not followed. The agent never sees a key: it gets the env var name and where the
  key went.
- **The debugger bar.** Chrome shows "Keystand started debugging this browser" while a key run or revoke is working in
  its own tab (the native-prompt guard: dialogs answered Cancel, never typed into) and while one of the trusted clicks
  above happens (a revoke's Delete click that failed the normal way, or, with `trusted_clicks: chooser`, one click on a
  provider sign-in page). The extension detaches when that job ends, and the bar goes away. The bundled Privacy Policy
  (linked from the consent) explains it.

## Test instructions (the "Test instructions" field)

```
Keystand's extension works with the Keystand command-line tool on the same computer; on its own it only shows its setup
page and "Start Keystand" in its popup. To test:

1. Install the extension and click "I agree" in step 2 of the setup page that opens.
2. In a terminal (macOS or Linux):  curl -fsSL https://keystand.dev/install.sh | sh
   In PowerShell (Windows):  irm https://keystand.dev/install.ps1 | iex
   (the setup page shows the one for your computer)
3. Start Keystand:  keystand start      (it keeps running, and starts again at every login)
4. The setup page (step 3) and the Keystand icon show a 6-digit code. In a second terminal:  keystand pair <code>
   (After pairing, step 4 of the setup page offers a first-key tour; a reviewer can skip it.)
5. Sign in to https://huggingface.co in this Chrome profile (a free account works).
6. In a project folder:  keystand get huggingface
   Keystand opens Hugging Face's Access Tokens page, creates a token, and saves it to .env in that folder.
   The terminal prints only the variable name (HF_TOKEN) and where it went, never the token.
7. Clean up:  keystand list   then   keystand revoke <id>
   The token is deleted on Hugging Face (Chrome may briefly show the debugging bar for the Delete click) and from .env.

The toolbar icon shows the state: grey with ! (agree first), grey SET (helper not running), PAIR, plain (ready), RUN,
amber (needs you: sign in, approve), ERR. Docs: https://keystand.dev/docs/
```

## Listing text

**Name:** Keystand

**Summary (132 characters max; the store takes it from the manifest's `description`, so change it there):** Fetches API
keys from the sites you use, signing in or up for you, via open-source recipes. Keys go to your vault, never to agents.

**Description:**

> Getting an API key is the one chore every project starts with, and it's the one your AI agent can't do for you. Open
> the site. Sign in. Find the page. Click through the menus. Copy the key. Paste it somewhere safe. Then do it again for
> the next service. Keystand does all of that, in one command, in the Chrome you already use.
>
> Run `keystand get openai`, or let your agent run it. Keystand opens that site's API keys page in your own browser,
> creates the key, and saves it where your project reads it: a `.env` file, your keychain, or a vault such as 1Password,
> Doppler or Bitwarden. Your agent only ever sees the variable name. It never sees the key.
>
> Keystand works with the free, open-source Keystand app on your computer (install it first: keystand.dev). Without the
> app, this extension does nothing.
>
> WHAT IT DOES
>
> - Has recipes for 165 sites today, and the list grows as people teach it new ones.
> - Signs in for you when you allow it: Google, GitHub or Microsoft sign-in, a code sent to your email, or a password
>   Chrome has already saved. Signing up for a new account happens only after your one yes during setup.
> - Remembers every key it made: which site, which account, which row on the site's key page. It reuses a working key,
>   rotates one before it expires, and revokes it on the site itself when you're done, so nothing is left lying around.
> - Asks before it does anything you haven't allowed. You decide what agents may do without asking, in one settings
>   command.
>
> OPEN, AND ON YOUR SIDE
>
> - Every site is a recipe: a small, readable file that says which page to open and what to click. No hidden code.
>   Recipes are open source (github.com/keystandhq/keystand-recipes), signed by us, and run only on the site's own
>   domains. The extension never downloads or runs code from anywhere.
> - It never types or reads a password. CAPTCHAs, phone codes, passkeys and payments always stay with you.
> - Keys travel only from the site through Keystand on your own computer (127.0.0.1) into the vault you chose. The
>   extension sends nothing to Keystand's authors: no account, no analytics. (The separate `keystand` command-line tool
>   sends anonymous usage events, including fixed words for the kinds of page a job went through and how long it took;
>   off with one command.)
> - Reading emailed sign-in codes from Gmail is part of the automation you agree to when you set it up: to take a
>   sign-in code or link, or the one confirmation a site emails to finish a delete Keystand pressed. Used once in the
>   run; never stored, never sent anywhere but that site. Turn it off any time with
>   `keystand settings set email_codes off`.
>
> We built Keystand because agents are getting good at everything except getting started. We'd like that to be one tap.
>
> Open source: github.com/keystandhq/keystand · Privacy: keystand.dev/privacy/

**Category:** Developer Tools. **Language:** English.
