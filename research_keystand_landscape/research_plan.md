# Research plan: Keystand landscape (2026-12-12)

## Main question

Where does Keystand stand against the outside world on three fronts, and what should change in the product as a
result?

1. Which password vaults and secret managers exist, how does each accept a secret safely, and which does Keystand
   not hand off to yet?
2. How do competing tools get API keys to AI agents, and what do they do that Keystand does not?
3. What are the known attacks and accepted practices for a browser extension that automates a logged-in browser
   through a localhost helper?

## Subtopics

| # | File | Scope | Produces |
|---|---|---|---|
| 1 | `findings_password_managers.md` | Consumer and team password managers with a CLI or local API (1Password, Bitwarden, Proton Pass, Dashlane, KeePassXC, LastPass, NordPass, Keeper, Enpass, pass, gopass, Apple Passwords, others found) | Per tool: CLI/API, how a secret goes in without argv, read-back, tagging, unlock model, usage share |
| 2 | `findings_secret_managers.md` | Team and cloud secret managers and deploy-platform secrets (Doppler, Infisical, HashiCorp Vault, OpenBao, AWS, GCP, Azure, Akeyless, Phase, dotenvx, SOPS, Pulumi ESC, Vercel, Netlify, Cloudflare, Fly, Railway, Render, Supabase, Firebase, GitHub, GitLab CI, Heroku, others found) | Same per-tool table, plus redeploy side effects and write-only behaviour |
| 3 | `findings_competitors.md` | Tools that get or broker credentials for AI agents (AgentKeys, authsome, OneCLI/TwoCLI, latchkey, 1Password agentic features, Claude in Chrome, Composio, Arcade, Nango, vendor OAuth MCP servers, agent self-signup) | Per tool: method, trust model, coverage, pricing, what it does that Keystand does not, and the reverse |
| 4 | `findings_browser_automation_security.md` | Attacks and practice for extensions driving a logged-in browser: localhost helper attacks (DNS rebinding, CSRF, 0.0.0.0, Private Network Access), native messaging vs localhost HTTP, prompt injection against browser agents, chrome.debugger risks, Chrome Web Store policy (remote code, permissions), password-manager extension vulnerabilities as precedent | Attack list with sources, the accepted defence for each, and policy rules with quotes |

## Combining the results

Keystand's current adapters: `.env`, macOS Keychain, secret-tool, 1Password, Bitwarden, pass, Doppler, HashiCorp
Vault, Infisical, AWS Secrets Manager, GCP Secret Manager, Azure Key Vault, GitHub Actions secrets, Vercel, Netlify,
Cloudflare (wrangler), Fly, Railway, Render, Supabase, Firebase, latchkey.

- Subtopics 1 and 2 are compared with that list to give a ranked list of missing stores and a note of any adapter
  whose secret-input method differs from the documented one.
- Subtopic 3 gives a comparison table and the threats that have moved since CLAUDE.md's "Threats" line was written.
- Subtopic 4 is checked against Keystand's rules (localhost bind, `X-Keystand` header, Origin/Host checks, pairing,
  no remote code, on-demand content scripts) to list defences that are missing or weaker than accepted practice.

The report is `research_report.md` in this folder.
