# Findings: competitors and threats (2026-12-12)

Collected by a research agent; sources fetched 2026-12-12, GitHub stars read with `gh`. About 35 products looked at.
"Unconfirmed" means not read at a primary source. Download and usage figures quoted from vendors are self-reported.

## Headline

No product found combines all four of: signed reusable per-site recipes, key creation in the user's own logged-in
browser, a ledger with revoke on the site, and the agent never seeing the value.

"TwoCLI" was not found anywhere. "AgentKeys" is three unrelated projects.

## Comparison

| Product | How the credential is obtained | Agent sees it? | Lifecycle | Traction |
|---|---|---|---|---|
| Chromeflow | Agent drives the user's real Chrome, improvising | Probably yes | None | 3 stars, MIT, created 2026-02-26 |
| Latchkey (Imbue) | Browser login captured in its own window, or pasted | No (injected at call time) | Valid/invalid, scopes; no create or revoke | 134 stars, MIT, created 2026-01-15 |
| authsome | OAuth2 or user-entered key | No (HTTP proxy) | OAuth refresh | 112 stars, MIT |
| OneCLI | User adds keys; gateway injects | No | Audit, session expiry | 3,685 stars, Apache-2.0, YC |
| Infisical Agent Vault / Agent Proxy | Proxy over an existing vault | No | Brokers existing secrets | 2,633 stars; preview 2026-04-22 |
| AgentKeys.io | User stores keys; per-agent proxy tokens | No | Revokes the proxy token only | Unknown |
| Gonzih/agent-keys | Sign-up URLs plus a store | Yes | None | 0 stars, dormant |
| 1Password for Claude | Biometric approval, fills logins in the page | No (vendor claim) | Logins, not keys | Beta 2026-07-16, macOS |
| Bitwarden MCP and Agent Access SDK | Human-approved vault access | MCP can return plaintext | n/a | Post dated 2026-05-05 |
| Composio, Nango, Arcade, Pipedream, Auth0 Token Vault | Managed OAuth, cloud token vault | No | OAuth refresh | Composio 31.5k stars, Nango 13.4k |

## Direct answers

**(a) Is anyone else creating dashboard keys through the user's logged-in browser with reusable recipes?**
Not found. Chromeflow has the same shape without recipes, ledger or masking: "Let your AI coding agent (Claude Code
or Codex CLI) drive your real Chrome — clicks, fills forms, grabs API keys, writes them to .env."
https://github.com/NeoDrew/chromeflow . Latchkey captures credentials from a human login in its own browser for a
fixed list: "Open a browser login pop-up window and store the resulting API credentials... Only some services
support this option." https://github.com/imbue-ai/latchkey . Private projects would not show up.

**(b) How fast are vendors making dashboard-only keys unnecessary?**
Fast for developer-tool SaaS, slow for model and data vendors.

- For: official hosted OAuth MCP servers at GitHub, Linear, Notion, Sentry, Stripe, Supabase, Vercel, Neon,
  Atlassian and Cloudflare (community list, https://github.com/jaw9c/awesome-remote-mcp-servers). `auth.md` (WorkOS,
  created 2026-05-20, 676 stars, pre-1.0) is an agent-registration protocol with `register_uri`, `claim_uri` and
  `revocation_uri`; no independent adopter list found. Firecrawl, Mem0 and AgentMail have their own agent sign-up
  APIs.
- Against: Anthropic's Admin API lists and updates keys but "To view or create your own API keys, go to API keys in
  the Claude Console". OpenAI's reference shows admin keys and service accounts but no project-key creation
  (inferred). OAuth for MCP gives the agent access; it does not put a key in the user's app `.env`. A May 2026 paper
  (arXiv 2605.22333, secondary) counted 7,973 remote MCP servers, about 40% with no auth and 2,428 with OAuth.

**(c) Which sites need re-authentication before key creation?**
GitHub confirmed: creating personal access tokens requires sudo-mode re-authentication.
https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/sudo-mode . Google Cloud's
re-authentication list covers billing and IAM changes; API-key creation was not on the list seen. AWS: no evidence
that key creation forces it, though an organisation's MFA policy can. Stripe, Vercel, Cloudflare, OpenAI and
Anthropic: not established; needs live testing. Anthropic organisation admins can disable key creation.

## Threats, ranked

1. Injection gateways (OneCLI, Latchkey) together with vendor OAuth MCP servers.
2. Claude in Chrome with 1Password handling logins: "1Password fills the credential directly on the page, so Claude
   never sees your password or one-time code." It handles logins, not key creation, and could clear re-auth gates
   where Keystand stops.
3. `auth.md`, if adopted.
4. Chromeflow adding masking and a ledger.

## Other details

- **OneCLI**: "open-source vault for the keys your AI agents use... The agent never gets the key itself." Docs say
  "not a sandbox"; HTTP(S) only. Hacker News criticism of the proxy approach (secondary). https://github.com/onecli/onecli
- **Latchkey**: treats many MCP servers "as plain JSON-based HTTP APIs that happen to have good, standardized browser
  login flows". README warns agents "will be able to perform most of the actions you can".
- **Composio** disclosed a breach on 2026-05-21: "some Composio API keys may have been leaked"; it could not revoke
  customers' API-key connections for them. https://composio.dev/blog/composio-may-2026-security-incident . The
  strongest incident in the category and an argument for a local-only design.
- **Browser Use** (123k stars): cloud profiles sync cookies "to skip the login".
- Not examined or unconfirmed: pricing for most products, Doppler and HashiCorp agent features, Stytch, Descope.
