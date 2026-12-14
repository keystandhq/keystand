# Keystand

**Get your keys in one tap.**

AI agents get stuck on API keys. Keystand gets a key from your already-logged-in browser in one command, puts it
where your app reads it, and the agent never sees the value.

- **Try anything.** An agent can try many APIs without you doing the sign-up chores for each one.
- **Track and clean up.** Keystand remembers every key it made (which site, which account, which row on the site's
  key page). It reuses keys that still work, rotates them, and deletes them on the site itself when you are done.
- **A page per site.** [keystand.dev](https://keystand.dev) lists the sites Keystand supports.

Your job: stay logged in to the sites you use, and decide in `keystand settings` what agents may do without asking.

## Quick start

1. **Install the command.** Releases are not published yet. From a checkout of this repo, with
   [Deno](https://deno.com) 2: `deno task compile` puts `keystand` and `keystand-helper` in `dist/`.
   ([docs/release.md](docs/release.md) covers the installer, npm and Homebrew for later.) On Windows 10/11 x64 the
   release installer will be `irm https://keystand.dev/install.ps1 | iex` in PowerShell; it has not been run on Windows
   yet: see [docs/windows.md](docs/windows.md).
2. **Add the Chrome extension and pair it.** In Chrome, open `chrome://extensions`, turn on Developer mode, choose
   **Load unpacked** and pick the `extension/` folder. Then run `keystand setup` once: it starts the helper, pairs
   the extension and asks what agents may do ([docs/setup.md](docs/setup.md)).
3. **Get a key.** In your project: `keystand get groq`. The key goes to the project's `.env` file (and your
   Keychain), and Keystand prints only the name, `GROQ_API_KEY`, and where it went. `keystand init` sets up a whole project.

## What it does, and what it never does

Keystand will:

- open the site's key page in your own browser, press the buttons a recipe lists, and read the new key;
- save the key where you choose: `.env`, the Keychain, 1Password, Bitwarden, Doppler, Vault, cloud secret managers,
  deploy secrets and more ([docs/stores.md](docs/stores.md));
- sign in or sign up for you only when your settings allow it ([docs/settings.md](docs/settings.md)).

Keystand never:

- shows a key to the agent. It prints the variable name and where the key went, never the value;
- types, reads or stores a password;
- solves or gets around a CAPTCHA;
- enters payment details or accepts a paid plan;
- clicks or types on a website other than the recipe's own site and its sign-in pages.

Phone codes, passkeys and authenticator codes stay with you too.

## Where recipes come from

A recipe is a small data file that lists the clicks to create a key on one site. The recipes live in their own
repo, [indraneelk/keystand-recipes](https://github.com/indraneelk/keystand-recipes). The maintainer tests each one
in their own account, then they are signed and published as a feed that Keystand checks before it uses them.
Recipes you teach Keystand yourself (`keystand learn`) stay on your computer and always win.

## Documentation

- [Using Keystand](docs/guide.md): privacy, where keys go, permissions, profiles, rotating, the ledger, revoking.
- [Commands](docs/cli.md): every command and flag.
- [Settings](docs/settings.md): what agents may do without asking.
- [Stores](docs/stores.md): where keys can go.
- [Recipes](docs/recipes.md): the format, the signed feed, teaching a new site.
- [Telemetry](docs/telemetry.md): the anonymous usage data and how to turn it off.
- [Upgrading from Keyrack or KeyGal](docs/upgrading.md), [early notes](docs/history.md),
  [roadmap](docs/roadmap.md).
- Working on Keystand: [CONTRIBUTING.md](CONTRIBUTING.md), [docs/repo-layout.md](docs/repo-layout.md),
  [docs/testing.md](docs/testing.md). Run `tools/test_quick.sh` while you work and `tools/test_full.sh` before you
  push; both fetch the recipes for you (`deno task recipes`).

## Checking Keystand

Don't take our word for it. [AUDIT.md](AUDIT.md) tells you (or your AI agent) what to check, and `deno task audit`
prints the evidence. To check that a download really came from us, see "Verifying Keystand" in
[SECURITY.md](SECURITY.md). To report a security problem, see [SECURITY.md](SECURITY.md) too.

## Licence

The code is under the Apache-2.0 licence ([LICENSE](LICENSE)). The recipes are under CC-BY-4.0, in
[indraneelk/keystand-recipes](https://github.com/indraneelk/keystand-recipes).
