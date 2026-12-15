# Keystand landscape: research report (2026-12-12)

This report answers three questions and checks each answer against Keystand's code as reviewed on the same day.
Detail and sources are in the four findings files in this folder. Claims marked unconfirmed there are unconfirmed
here too.

## Summary

1. **Stores.** Keystand's existing adapters use the documented non-argv method for every store checked. The gaps are
   stores it does not cover: gopass, KeePassXC, Proton Pass and LastPass among password managers; GitLab CI
   variables, Kubernetes, AWS Parameter Store, OpenBao, Convex and Modal among the rest.
2. **Competitors.** Nothing found combines signed recipes, key creation in the user's own browser, a ledger with
   revoke on the site, and a value the agent never sees. The pressure comes from a different direction: gateways that
   inject existing keys, and vendors moving to OAuth for agents.
3. **Security.** Keystand's localhost defences match accepted practice. Four gaps remain open against that practice:
   no expiry on the signed feed, approvals an agent running as the same user can bypass, the page-world network hook,
   and the extension's publishing account.

## 1. Stores

### Existing adapters

The review ran every adapter against the installed CLI or the vendor's docs. Full live round trips were possible
only for HashiCorp Vault (throwaway dev server), macOS Keychain and `pass`. The rest were checked against `--help`,
docs and corrected fakes.

Research leads that turned out to matter in code:

- Azure Key Vault's soft delete and AWS's scheduled deletion both block re-creating a name; the adapters now report
  this as a conflict with the command that clears it.
- Deploy CLIs read a folder link (`vercel link`, `railway link`, `netlify link`); the adapters ran in the helper's
  folder and now run in the project root.
- `wrangler secret put` deploys immediately and Railway redeploys unless told not to; the adapters already say so or
  avoid it.

Research leads that did not apply: Infisical's CLI command rename (the adapter uses the REST API), and old secret
versions staying readable in AWS and GCP (Keystand's ids come from the value hash, so a re-store writes the same
value).

Still unverified because no account or CLI was available: 1Password and Bitwarden writes, Infisical, Azure, Netlify,
Railway, latchkey, and every deploy platform's real write path.

### Stores to add, in order

| Store | Why | Effort |
|---|---|---|
| gopass | pass-compatible, reads stdin | Small: reuse the `pass` adapter |
| GitLab CI/CD variables | `glab variable set K < file`; the obvious gap beside GitHub | Small |
| OpenBao | Same commands as Vault (`bao` is already an allowed binary) | Small |
| KeePassXC | `add -p` reads stdin; unlock with a key file | Medium: file locking, no tags |
| AWS Parameter Store | `--cli-input-json file://` | Small: shares the AWS adapter's auth |
| Kubernetes Secrets | `--from-file` | Medium: namespace and context selection |
| Proton Pass | `--from-template -` on stdin | Medium: new CLI, no tags |
| Convex, Modal, Pulumi ESC, Phase | stdin or file | Small each; demand unknown |

Do not build through their CLIs: Bitwarden Secrets Manager, CircleCI, Deno Deploy, Akeyless (argv only), Dashlane
(read-only), Enpass and RoboForm (no CLI).

## 2. Competitors and threats

- **Closest in shape:** Chromeflow drives the user's real Chrome to grab keys, with no recipes, ledger or masking,
  and 3 stars. Latchkey (Imbue) captures credentials from a login in its own browser for a fixed service list and
  injects them at call time; it does not create or revoke keys. Keystand already delivers into Latchkey.
- **Largest by traction:** OneCLI (3,685 stars, YC) and Infisical's agent proxy. Both broker keys the user already
  has. They compete for "the agent never sees the key", not for getting the key.
- **Vendors:** hosted OAuth MCP servers exist at GitHub, Linear, Notion, Sentry, Stripe, Supabase, Vercel, Neon,
  Atlassian and Cloudflare. That gives an agent access; it does not put a key in an app's `.env`, which is what
  Keystand delivers. Anthropic and OpenAI still create ordinary keys only in their consoles.
- **Logins:** 1Password for Claude fills logins without the model seeing them. It could clear the re-authentication
  walls where Keystand hands back to the human, and it is a complement as much as a threat.
- **Incident worth citing:** Composio's May 2026 breach, where a cloud token vault leaked keys it could not revoke
  for customers. It supports Keystand's local-only ledger and site-side revoke.
- **Limit of the approach:** GitHub requires re-authentication before creating a token. Other sites are untested.

Implication: the moat CLAUDE.md names (recipes, ledger, safe revoke) holds up. The recipe-learning review found the
weak point inside it: revoke flows are written by hand for 78 of 81 recipes, so breadth is limited by maintainer
time, not by the engine.

## 3. Security against accepted practice

| Defence | Accepted practice | Keystand |
|---|---|---|
| Loopback bind, Host and Origin checks, required header, pairing token | All required together | Present; reviewed and sound |
| Non-JSON content types | Reject them | Not checked, but not exploitable: the required header forces a preflight that is refused |
| WebSocket handshake | Origin, Host and token | Present |
| Token storage | 0600, rotated on re-pair | Extension tokens hashed and replaced on re-pair; the CLI token never rotates |
| Signed feed | Version counter plus expiry | **Counter only.** An attacker who blocks updates can hold a client on an old feed |
| Human approval | Out of the agent's reach | **Bypassable** by an agent running as the same user, which can read the CLI token or edit `config.json` |
| Page-world network hook | Capture natives early, validate the value | Armed by nonce, URL prefix and time; hardening against a hostile page not reviewed in depth |
| Extension messaging | No `externally_connectable`, check the sender | None declared; content-script senders are now refused for privileged messages |
| Click targets | Guard against overlays and wrong dialogs | A regression that clicked promo-dialog buttons was found and fixed |
| Email codes | Bound to the site being signed in to | **Partly open:** an agent can still name any sender |
| Publishing account | Hardware 2FA, no long-lived store key in CI | Outside the code; not reviewed |
| Remote-code policy | All logic in the package | Recipes are data. One helper route still serves a recipe to the extension for popup runs, which contradicts the documented rule's wording |

Native messaging would remove the network listener altogether and bind the channel to one extension ID. It is a
larger change and would not stop local malware, so it is an option to weigh, not a fix.

Terms of service: none of the vendor terms read addresses a user automating their own logged-in account to create a
key. This is an open legal question, not a finding either way.

## Recommended next steps

1. Add a signed `expires` to the feed bundle and refuse or warn on a stale feed.
2. Move human approval somewhere a same-user agent cannot forge it, such as the extension popup.
3. Bind the email-code job to the session's site.
4. Decide the `/recipes` route: drop the popup fetch, or reword the rule.
5. Build revoke learning into `learn test`; it removes the largest hand-fix in the recipe history.
6. Add gopass, GitLab and OpenBao adapters.
7. Run the live store tests and a trusted-defaults run on real sites; unit tests cannot settle either.

## Limits of this research

- Research agents had no page-fetch tool and read primary pages with `curl`; some pages were blocked and are marked.
- Usage rankings are estimates. No download or market-share data was found.
- CLI versions were not read for the secret-manager group.
- Nothing here was tested against a real site or a real cloud account.
