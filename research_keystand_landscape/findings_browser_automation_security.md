# Findings: browser automation security (2026-12-12)

Collected by a research agent (WebSearch plus direct page reads). "UNCONFIRMED" means the claim was seen only in a
search summary or a third-party page, not read at the primary source. "Analysis" means the agent's reasoning, not a
sourced fact.

## 0. Localhost helpers: attacks from web pages

- **Chrome Local Network Access.** Permission prompt launched in Chrome 142 for `fetch()`, subresources and subframe
  navigation from public sites to local or loopback addresses. WebSockets and WebTransport were added in Chrome 147.
  Chrome 145 split the permission into `local-network` and `loopback-network`. Requests from insecure contexts are
  silently rejected. Private Network Access preflights were put on hold and replaced by this.
  Sources: https://developer.chrome.com/blog/local-network-access (June 9, 2025; updated 2025-09-29),
  https://developer.chrome.com/release-notes/145 , https://developer.chrome.com/release-notes/147 ,
  https://developer.chrome.com/blog/private-network-access-update-2024-03
- **Extensions and that prompt.** Google's adoption guide is quoted by a third party as: "We do not currently have
  plans to apply LNA restrictions to extensions. Currently, extensions that have the necessary host permissions are
  allowed to make local network requests." Content scripts are unclear. UNCONFIRMED at primary.
  https://extensionlaunch.com/blog/chrome-local-network-access-extensions
- **0.0.0.0 Day** (Oligo, Aug 7, 2024): public sites reached localhost services through `0.0.0.0` on macOS and Linux.
  Chrome blocked it from 128, complete by 133 (not re-verified). Recommendations include "Verify the HOST header of
  the request to protect against DNS rebinding attacks" and "add a minimal layer of authorization, even when running
  on localhost". https://www.oligo.security/blog/0-0-0-0-day-exploiting-localhost-apis-from-the-browser
- **Incidents.**
  - MCP Inspector, CVE-2025-49596 (June 2025): cross-site request or DNS rebinding to an unauthenticated local proxy
    gave code execution. Fix: session token on by default plus allowed-origin checks.
    https://www.oligo.security/blog/critical-rce-vulnerability-in-anthropic-mcp-inspector-cve-2025-49596
  - Claude Code VS Code extension, CVE-2025-52882 (Aug 2025): a site opened WebSockets to the unauthenticated local
    server after brute-forcing the port. Fix: auth token checked on connection. "this binding provided no protection
    against browser-initiated connections from malicious websites".
    https://securitylabs.datadoghq.com/articles/claude-mcp-cve-2025-52882/
  - MCP TypeScript SDK, CVE-2025-66414 (Dec 2025): DNS rebinding protection off by default.
    https://github.com/modelcontextprotocol/typescript-sdk/security/advisories/GHSA-w48q-cv73-mx4w
  - Transmission, CVE-2018-5702: a custom session header was defeated by DNS rebinding. Fix: Host allowlist.
    https://github.com/transmission/transmission/pull/468
  - OpenCode, CVE-2026-22812: the endpoint "parsed a text/plain form POST as JSON, which browsers can send without
    CORS preflight". https://bluebear.io/blog/what-coding-agent-cves-teach-harness-writers/ (third party)
- **Consensus defence.** "Bind the server to loopback, require a session token, and validate Origin, Host and content
  type." (bluebear, above). GitHub: "adding simple authentication for all sensitive and critical endpoints will
  prevent this attack"; "remember to check the Host header as an extra security measure."
  https://github.blog/security/application-security/localhost-dangers-cors-and-dns-rebinding/ (Apr 3, 2025).
  MCP spec: "Servers MUST validate the Origin header on all incoming connections to prevent DNS rebinding attacks".
  https://modelcontextprotocol.io/specification/2025-06-18/basic/transports
- Loopback bind alone, a random port alone, or a custom header alone are each called insufficient by at least one
  source. Zoom (2019) and Ollama (CVE-2024-28224) pages could not be fetched.

## 1. Native messaging versus localhost HTTP

- Chrome binds native messaging to extension IDs through the host manifest's `allowed_origins` (no wildcards), uses
  stdio, and passes the caller origin as the first argument.
  https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging
- 1Password and Bitwarden use native messaging; KeePassXC adds its own protocol. Dashlane not researched.
- KeePassXC: public keys exchanged, then every message NaCl-box encrypted with incrementing nonces; a permanent
  identification key made at `associate` authenticates later sessions; fresh session key pairs per launch.
  https://raw.githubusercontent.com/keepassxreboot/keepassxc-browser/develop/keepassxc-protocol.md
- 1Password's DEF CON 2024 advisory: native messaging has "No integrity checks... to make sure that the helper
  process is talking to a particular browser extension". https://support.1password.com/kb/202408b/
- Bitwarden CVE-2023-27706 was a storage flaw (biometric key readable by other local processes), fixed in 2023.4.0.
- Analysis: native messaging has no network listener, so no rebinding, CORS or local-network-prompt exposure, and it
  is bound to one extension ID; it needs an installed host manifest, and local malware can still impersonate the
  browser. A bearer token on localhost HTTP gives no protection from a local process that can read the token.
- Store policy: no official statement found on whether data from a local helper is treated differently from data from
  a remote server. The rule is framed as logic versus data, so helper-delivered recipes should be assumed to face the
  same test (analysis).

## 2. Precedent: password-manager and wallet extensions

- **DOM-based extension clickjacking** (Marek Tóth, DEF CON 33, Aug 2025): a hostile page makes extension-injected
  UI invisible or overlays it, so a click on a decoy triggers autofill. 10 of 11 managers leaked credentials, 9 of 11
  TOTP. Defences listed: closed Shadow DOM, MutationObserver for style changes, overlay and parent-opacity detection,
  explicit confirmation. https://www.nudgesecurity.com/post/dom-based-extension-clickjacking-vulnerabilities-in-popular-browser-extensions
  Relevance: Keystand injects no autofill UI, but its replayed and trusted clicks act on DOM the site controls.
- **Content-script message spoofing** (LastPass, Tavis Ormandy, March 2017): a script "will proxy unauthenticated
  window messages to the extension". UNCONFIRMED at primary. Defence: never relay `window.postMessage` to privileged
  code without source checks and a nonce.
- **externally_connectable** "exposes the messaging API to any page that matches the match patterns you specify."
  https://developer.chrome.com/docs/extensions/develop/concepts/messaging

## 3. Prompt injection against AI browser agents

Keystand's replay engine is deterministic, so page text cannot redirect it; the exposure is the calling AI agent
(through `look` / `snapshot` output) and the email-code step (analysis).

- Comet: hidden instructions in a Reddit comment exposed a Gmail one-time code (Brave, 2025-08-20).
  https://brave.com/blog/comet-prompt-injection/ ; near-invisible text in screenshots (2025-10-21)
  https://brave.com/blog/unseeable-prompt-injections/
- HashJack (Cato Networks, 2025-11-25): instructions after `#` in a URL. UNCONFIRMED at primary.
- Anthropic (Nov 2025): against an adaptive attacker with 100 attempts, 1.4% success with safeguards and 8.0% with
  the model alone; "prompt injection is far from a solved problem".
  https://www.anthropic.com/research/prompt-injection-defenses
- OpenAI (2025-12-22): unlikely to be fully solved; recommends logged-out mode and reviewing confirmations.
  https://openai.com/index/hardening-atlas-against-prompt-injection
- Accepted defences: classifiers on untrusted content, permissions and confirmations, human approval for
  consequential actions.

## 4. chrome.debugger, trusted input, store review

- "When your extension attaches to a debugging target, Chrome displays a warning bar in every browser window in the
  current profile. Users can dismiss the bar only by clicking Cancel, which ends the debugging session."
  https://developer.chrome.com/docs/extensions/reference/api/debugger
- Enterprise: stricter debugger enforcement in managed browsers was announced 2026-09-08 for Chrome 155 and rolled
  back 2026-11-04. Managed browsers may block attach, so a human-step fallback is needed.
  https://developer.chrome.com/blog/debugger-enterprise-policy-restrictions
- Review: rejection code "Purple Potassium" means excessive permissions.
  https://developer.chrome.com/docs/webstore/troubleshooting

## 5. Reading secrets from pages

- To intercept page network calls the hook must run in the MAIN world at `document_start`. "the MAIN world context
  is untrusted, you cannot trust anything that comes out of it from the extension's point of view."
  https://bugzilla.mozilla.org/show_bug.cgi?id=1736575 (summary)
- A hostile page that runs first, or that replaces `JSON.parse` / `Response.prototype.text`, could see or alter
  values. No published attack on an extension hook was found (analysis). Mitigations: capture native references at
  `document_start`, keep the value only in a closure, treat the output as untrusted, validate it against the recipe's
  key pattern.
- `chrome.webRequest` events are "informational and handled asynchronously" and expose no bodies.
  https://developer.chrome.com/docs/extensions/reference/api/webRequest . The only alternative is the debugger's
  Network domain, which shows the warning bar.

## 6. Chrome Web Store policy

- Forbidden: "Building an interpreter to run complex commands fetched from a remote source, even if those commands
  are fetched as data". Allowed: "Fetching a remote configuration file for A/B testing or determining enabled
  features, where all logic for the functionality is contained within the extension package". External resources
  "must not contain any logic." The Debugger API is a documented exception.
  https://developer.chrome.com/docs/webstore/program-policies/mv3-requirements
- Remote hosted code "does not include data or things like JSON or CSS."
  https://developer.chrome.com/docs/extensions/develop/migrate/remote-hosted-code
- Permissions: "Request access to the narrowest permissions necessary".
  https://developer.chrome.com/docs/webstore/program-policies/permissions
- Disclosure: "The prominent disclosure and consent must occur within the Product's user interface." Authentication
  information and web browsing activity count as user data, even when processed only locally. The secure-transmission
  rule "does not apply to transmissions between a Chrome extension or app and a native program on the same computer."
  https://developer.chrome.com/docs/webstore/program-policies/user-data-faq
- Settings: "Any changes to device settings must be made with the user's knowledge and consent and be easily
  reversible by the user." https://developer.chrome.com/docs/webstore/program-policies/policies
- "Do not facilitate unauthorized access to content on websites, such as circumventing paywalls or login
  restrictions." https://developer.chrome.com/docs/webstore/program-policies/malicious-and-prohibited
- July 1, 2026 update, enforced August 1, 2026: collected data "must now be strictly necessary to the extension's
  disclosed single purpose", and a new policy disallows "extensions designed to circumvent safety guardrails, usage
  restrictions, or other protective measures implemented by AI-powered services."
  https://developer.chrome.com/blog/cws-policy-updates-2026
- 2-Step Verification is required for all developer accounts.

## 7. Terms of service (consumer or general terms, read 2026-12-12)

- OpenAI: do not "Automatically or programmatically extract data or Output" or "bypass any protective measures".
  https://openai.com/policies/terms-of-use/
- Anthropic consumer terms: no access "through automated or non-human means, whether through a bot, script, or
  otherwise" except via an API key or where explicitly permitted. https://www.anthropic.com/legal/consumer-terms
- AWS Acceptable Use Policy: no clause on automating your own console. https://aws.amazon.com/aup/
- None of these addresses a user automating their own logged-in account to create a key. Open legal question.

## 8. Supply chain and signed feeds

- Cyberhaven (2024-12-24): OAuth phish of an employee published a malicious extension version; at least 36
  extensions hit in the campaign. UNCONFIRMED at primary.
- Trust Wallet (2025-12-24): a leaked Chrome Web Store API key published a malicious version that passed review
  automatically; about $7M lost. UNCONFIRMED at primary.
- A signed feed does not protect the extension package if the publishing account falls.
- The Update Framework: "Clients MUST NOT replace a metadata file with a version number less than the one currently
  trusted." "Clients MUST NOT trust an expired file." A version counter alone does not stop an indefinite freeze (old
  valid data served forever), a mirror withholding updates, or a stolen key signing a very large version number.
  https://theupdateframework.github.io/specification/latest/

## Checklist against Keystand

C = in Keystand's documented defences. N = not documented; check the code.

| # | Defence | Status |
|---|---|---|
| 1 | Loopback-only bind | C |
| 2 | Required custom header (insufficient alone) | C |
| 3 | Reject web Origin | C |
| 4 | Host header allowlist | C |
| 5 | Pairing token | C |
| 6 | Token high entropy, 0600, rotated on re-pair | N |
| 7 | Require `Content-Type: application/json`; reject text/plain and form types | N |
| 8 | Message encryption or session keys beyond a bearer token | N |
| 9 | WebSocket handshake checks Origin, Host and token | C |
| 10 | Weigh native messaging against localhost HTTP | N |
| 11 | Confirm extension fetches are exempt from Chrome's loopback prompt | N |
| 12 | Signed recipes the extension never fetches | C |
| 13 | Recipes stay data; all step semantics in the package | partly C |
| 14 | Feed `expires` plus anti-rollback, key rotation | N (only anti-rollback documented) |
| 15 | Short-lived timestamp to detect a stale feed | N |
| 16 | Hardware 2FA, no long-lived store API key in CI, staged rollout | N |
| 17 | Content scripts only on demand | C |
| 18 | Actions confined to the recipe's domains | C |
| 19 | Nonce- and source-checked page-world messages | partly C |
| 20 | Hook hardening: natives captured at document_start, closure, shape validation | N |
| 21 | No `externally_connectable`; validate `sender.id` | N |
| 22 | Debugger only for specific clicks, detach in `finally` | C; fallback when policy blocks attach: N |
| 23 | Click-target integrity against opacity and overlay tricks | partly C |
| 24 | Page text masked before reaching the calling agent; popup when hidden instructions seen | C |
| 25 | Email-code step limited to a pinned sender and one message | C |
| 26 | In-product consent, minimal and justified permissions | C |
| 27 | Terms-of-service review per site before shipping a recipe | N |
