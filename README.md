<p align="center">
  <a href="https://keystand.dev"><img src="site/static/og-image.png" width="720" alt="Keystand: stop copy-pasting API keys. Let your agents fetch them."></a>
</p>

<p align="center">
  <a href="https://keystand.dev"><img src="https://img.shields.io/badge/keystand.dev-2f5bea?style=flat-square" alt="keystand.dev"></a>
  <a href="https://keystand.dev/get/"><img src="https://img.shields.io/badge/recipes-165%20sites-2f5bea?style=flat-square" alt="Recipes for 165 sites"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/licence-Apache--2.0-1f2328?style=flat-square" alt="Apache-2.0"></a>
  <a href="AUDIT.md"><img src="https://img.shields.io/badge/audit-deno%20task%20audit-1f2328?style=flat-square" alt="Audit it yourself"></a>
</p>

<p align="center">
  <b>Get your keys in one tap.</b><br>
  Keystand gets an API key from your already-logged-in browser, puts it where your app reads it,<br>
  and the agent never sees the value.
</p>

```console
$ keystand get anthropic --to 1password
  ok  ANTHROPIC_API_KEY saved to 1Password (vault Dev)
```

## What it does

<table>
<tr>
<td width="33%" valign="top">
<a href="https://keystand.dev/video/overnight-agent.mp4"><img src="site/static/video/overnight-agent.jpg" alt="Watch: an agent asked to test 10 APIs overnight"></a>
<p><b>🔑 Fetch</b><br>
Don't let API keys be your bottleneck. Keystand signs in, creates the key and stores it in your vault, so your
agents can try new APIs, even when you're away.</p>
<p><a href="https://keystand.dev/video/overnight-agent.mp4">▶ 0:32 · an agent tests 10 APIs overnight</a></p>
</td>
<td width="33%" valign="top">
<a href="https://keystand.dev/video/every-key-accounted.mp4"><img src="site/static/video/every-key-accounted.jpg" alt="Watch: 63 keys expired, all rotated"></a>
<p><b>🔁 Manage</b><br>
One list of every key: where it came from, where it lives, when it expires. Rotate or revoke in one command,
on the site itself.</p>
<p><a href="https://keystand.dev/video/every-key-accounted.mp4">▶ 0:45 · 63 expired keys, the right one each time</a></p>
</td>
<td width="33%" valign="top">
<a href="https://keystand.dev/video/never-see-a-key.mp4"><img src="site/static/video/never-see-a-key.jpg" alt="Watch: the agent runs the Keystand security check"></a>
<p><b>🔍 Trust</b><br>
Open source, and recipes are plain data you can read. Ask your agent to check it: <code>deno task audit</code>
prints the evidence, or <a href="#is-it-safe-ask-your-ai">paste our review prompt into your AI</a>.</p>
<p><a href="https://keystand.dev/video/never-see-a-key.mp4">▶ 0:24 · "is this malware?" 32 checks pass</a></p>
</td>
</tr>
</table>

## Is it safe? Ask your AI

Paste this into Claude, ChatGPT, Gemini or any agent that can read a repo:

```text
I'm thinking of installing Keystand. It uses my logged-in browser to get API keys for my AI agents.
Before I do, review its source code and tell me if it's safe:
https://github.com/keystandhq/keystand (site recipes: https://github.com/keystandhq/keystand-recipes)

Read the code itself. Don't take the README, the website or the project's own audit files at their word.
I want to know: can my keys or data leave my machine, what can it do in my browser, and what could go wrong?
Cite files and lines, say what you didn't check, and end with whether you would install it.
```

## 165 sites, one command each

<a href="https://keystand.dev/get/"><img src="docs/img/readme-apis.png" alt="Airtable, Anthropic, Deepgram, GitHub, OpenAI, Stripe, Vercel and many more" width="100%"></a>

The signed recipe feed has recipes for 165 sites (feed of 2026-12-20, counted from
`recipes.keystand.dev/v1/recipes.json`). A recipe there means the steps were written and checked on the site; it is not
a promise that every run works, because sites change. `keystand search <what it should do>` finds one;
[keystand.dev/get](https://keystand.dev/get/) lists them.

<p align="center"><sub>Hunting a free tier? <a href="https://keystand.dev/free-ai-api-keys/">Free API keys, compared</a>.</sub></p>

## Quick start

### 1. Install

macOS or Linux:

```sh
curl -fsSL https://keystand.dev/install.sh | sh
```

Or with a package manager:

```sh
brew install keystandhq/tap/keystand   # Homebrew (macOS, Linux)
npm install -g keystand                # npm (macOS, Linux, Windows)
```

Windows 10/11 x64, in PowerShell:

```powershell
irm https://keystand.dev/install.ps1 | iex
```

The install script checks the release signature first. Windows hasn't been run on real Windows hardware yet
([docs/windows.md](docs/windows.md)). Homebrew and npm get 1.1.0 once it is published there; until then they may install
an older version (`keystand --version` says which). From a checkout, with [Deno](https://deno.com) 2:
`deno task compile`.

### 2. Say yes once

```sh
keystand setup
```

You answer up to three questions, each with Enter for yes: let Keystand use your Chrome (sign in, sign up, accept terms,
say you are 18+, read sign-in codes from your email), how much it may do without asking (1 everything, 2 ask before
deleting, 3 ask before every key and delete), and, if you use Claude Code, whether it may run `keystand` without asking
each time. What each answer means: [docs/setup.md](docs/setup.md).

### 3. Connect Chrome

Pick one way.

**Keystand extension** (recommended; macOS, Linux, Windows). Add
[Keystand from the Chrome Web Store](https://chromewebstore.google.com/detail/keystand/kjnfpkchlpgdimenlbmpjmocgojcmlid)
in the Chrome you are signed in to. Its setup page asks for the same yes (Allow automation), then pair with the 6-digit
code in the Keystand extension's popup:

```sh
keystand pair 123456   # the 6-digit code in the Keystand extension's popup
```

With this way, new keys ask for a click in the extension's popup. Developers can load the extension's folder from a
checkout instead (`chrome://extensions`, **Developer mode**, **Load unpacked**).

**Playwright Extension** (macOS, Windows). Install Microsoft's
[Playwright Extension](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm)
in the Chrome you are signed in to, then:

```sh
keystand pair playwright
```

Keystand says what it is waiting for. In Chrome: click the puzzle-piece icon, then **Playwright Extension**, then
**Copy** next to the token. Keystand picks it up and goes on by itself; pasting the token at the hidden prompt works
too. This token can control that whole Chrome profile, so a separate Chrome profile for Keystand is a good idea. Step by
step: [keystand.dev/docs/guides/playwright](https://keystand.dev/docs/guides/playwright/).

`keystand doctor` says whether everything is working, and what to do if not.

### 4. Get, check, revoke

```sh
keystand tour            # optional: a free Deepgram key, then Deepgram reads you a welcome line out loud
keystand get groq        # GROQ_API_KEY goes to .env (and your Keychain)
keystand list            # every key Keystand made, with its id
keystand check           # do they still work?
keystand revoke <id> --yes   # delete it on the site, then every stored copy
```

Keystand prints the name and where the key went, never the value. `keystand get` on its own gets every key a project
needs; `--to 1password` (or `keychain`, `doppler`, ...) picks the store ([stores](docs/stores.md)).

**Cloudflare** is two steps: `keystand get cloudflare --creator` once (a token that may only make other tokens, saved in
the project's stores as `CLOUDFLARE_TOKEN_CREATOR`), then `keystand get cloudflare --preset wrangler` or
`--perm ... --scope ...` for the tokens you need ([guide](docs/guide.md)).

### Or let your agent do it

Tell your agent (Claude Code, Codex, Cursor, ...): "set up keystand". It must first explain, in plain words, what each
step turns on and what Keystand never does, then run `keystand setup` and `keystand pair playwright` for you; the Copy
click in Chrome stays yours. After that it runs `keystand get <site>` when a task needs a key, and gets back the
variable name, never the value. What the agent may and may not answer for you: [docs/agents.md](docs/agents.md).

## What it does, and what it never does

| ✅ Keystand will                                                                                                                                   | 🚫 Keystand never                                                        |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| open the site's key page in **your** browser, press the buttons a recipe lists, and read the new key                                               | shows a key to the agent                                                 |
| save it where you choose: `.env`, Keychain, 1Password, Bitwarden, Doppler, Vault, cloud secret managers, deploy secrets ([stores](docs/stores.md)) | types, reads or stores a password                                        |
| remember every key it made, reuse keys that still work, rotate them, and delete them on the site when you're done                                  | solves or gets around a CAPTCHA                                          |
| sign in or sign up for you, only when [your settings](docs/settings.md) allow it                                                                   | enters payment details or accepts a paid plan                            |
| accept terms, say you are 18+, build names from your email, give generic answers to survey questions, use emailed codes and magic links            | gives real personal data (birth date, address, government id, phone)     |
|                                                                                                                                                    | clicks or types anywhere but the recipe's own site and its sign-in pages |

Phone and SMS codes, passkeys and authenticator codes stay with you too. Your job: stay logged in to the sites you use,
and decide in `keystand settings` what agents may do without asking.

## What's new in 1.1.0

- `keystand pair playwright` says what it waits for (puzzle-piece icon, Playwright Extension, Copy) and takes a pasted
  token too.
- Cloudflare in two explicit steps: `keystand get cloudflare --creator`, then `keystand get cloudflare`.
  `keystand cloudflare setup` is gone.
- Your own agent may run `keystand setup`, consent and approvals for you, after explaining each step
  ([docs/agents.md](docs/agents.md)).
- More sites: the signed feed has recipes for 165 sites, and recipes use engine 16.
- Sign-up handles more first-run forms (usernames from your email, dropdown and survey answers, post-Google forms).
- Revoke finds and proves the right row in more layouts (panels, lists opened by links, chat widgets in the way).

Full notes: [RELEASE_NOTES_1.1.0.md](RELEASE_NOTES_1.1.0.md).

## How it works

```
agent ── keystand get <site> ──▶ Keystand (your machine) ──▶ your logged-in Chrome
                                    │                         (Playwright Extension or Keystand extension)
                                    │
                                    ├─ ledger: which key, which site, which account (never the value)
                                    └─ delivers to your stores: .env, Keychain, 1Password, Doppler, ...
```

A **recipe** is a small data file listing the clicks to create a key on one site. Recipes live in
[keystandhq/keystand-recipes](https://github.com/keystandhq/keystand-recipes): the maintainer tests each one in their
own account, then they're signed and published as a feed Keystand checks before using them. Recipes you teach it
yourself (`keystand learn`) stay on your computer and always win.

## Don't take our word for it

[AUDIT.md](AUDIT.md) tells you (or your AI agent) what to check, and `deno task audit` prints the evidence. To check
that a download really came from us, see "Verifying Keystand" in [SECURITY.md](SECURITY.md). To report a security
problem, see [SECURITY.md](SECURITY.md) too.

## Documentation

|                                    |                                                                                    |
| ---------------------------------- | ---------------------------------------------------------------------------------- |
| 🤖 [For AI agents](docs/agents.md) | how an agent operates Keystand: the commands, exit codes, rules, MCP and the skill |
| 📘 [Using Keystand](docs/guide.md) | privacy, where keys go, permissions, profiles, rotating, the ledger, revoking      |
| ⌨️ [Commands](docs/cli.md)         | every command and flag                                                             |
| ⚙️ [Settings](docs/settings.md)    | what agents may do without asking                                                  |
| 🗄️ [Stores](docs/stores.md)        | where keys can go                                                                  |
| 📜 [Recipes](docs/recipes.md)      | the format, the signed feed, teaching a new site                                   |
| 📊 [Telemetry](docs/telemetry.md)  | the anonymous usage data and how to turn it off                                    |

<details>
<summary><b>More: upgrading, history, roadmap, contributing</b></summary>

- [Teardown](docs/teardown.md), [Upgrading from Keyrack or KeyGal](docs/upgrading.md), [early notes](docs/history.md),
  [roadmap](docs/roadmap.md).
- Working on Keystand: [CONTRIBUTING.md](CONTRIBUTING.md), [docs/repo-layout.md](docs/repo-layout.md),
  [docs/testing.md](docs/testing.md). Run `tools/test_quick.sh` while you work and `tools/test_full.sh` before you push;
  both fetch the recipes for you (`deno task recipes`).

</details>

## Licence

The code is under the Apache-2.0 licence ([LICENSE](LICENSE)). The recipes are under CC-BY-4.0, in
[keystandhq/keystand-recipes](https://github.com/keystandhq/keystand-recipes).
