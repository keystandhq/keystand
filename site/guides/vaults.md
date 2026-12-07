---
title: "Use a vault (Doppler, 1Password)"
nav: "Use a vault"
order: 2
desc: "Send keys to Doppler or 1Password instead of a .env file, move the keys you already have with copy --migrate, and run your app with doppler run or op run."
lede: "A `.env` file works, but a vault keeps one copy of each key for every machine and every teammate. Keystand writes into the vault you already use; the vault hands keys to your app."
---

## Which vault

Let Keystand look at the project first. `init` reads names only, never values:

```
keystand init
```

It reports which keys the code needs, how it reads them today (dotenv, `process.env`, `os.environ`…), where they live
now, and a store to use, with reasons:

- **A vault is already in use** (Doppler, Infisical, 1Password references, HashiCorp Vault, AWS or GCP): keep it.
- **Only `.env`, or nothing**: Doppler. Its free Developer plan works, and `doppler run -- <cmd>` injects the variables
  so your code doesn't change. 1Password is the alternative when its CLI is installed and signed in here, and Infisical
  (free, open source) another.
- **A mobile app** (Flutter, React Native): keep a build-time `.env`, and remember that anything compiled into an app
  binary is public. Server keys belong on a server.
- **Hosting found** (Vercel, Netlify, Fly, Cloudflare): deploy secrets go there too, plus a vault for local work.

The choice is yours; `init` never applies it by itself.

## 1. Set the vault up for Keystand

Install the vault's CLI and sign in (`doppler login`, or `op signin`). Then check:

```
keystand stores
```

Each store shows whether it's installed and ready, and the next step if it isn't.

Keystand only writes to stores your global config enables. Add the vault to `~/.keystand/config.json`:

```
{
  "default": ["env", "doppler"],
  "stores": {
    "doppler": {"project": "myapp", "config": "dev"},
    "op": {"vault": "Dev"}
  }
}
```

Doppler needs a project and a config; 1Password needs a vault. A project can override them in its own `.keystand.json`,
which is safe to commit (it can only choose among stores the global config enables):

```
keystand init --store doppler --yes
```

## 2. Get new keys into the vault

Once a project's `.keystand.json` names the vault, every `get` and `up` in that folder uses it. For a single call, name
it with `--to`:

```
keystand get openai --to doppler:project=myapp,config=dev
keystand get groq --to op:vault=Dev
```

A recovery copy also goes to the macOS Keychain (or the Linux keyring) unless you turned that off, so a key the site
shows only once is never lost.

## 3. Move the keys you already have

[`copy`](cmd:copy) moves keys from one store to another without printing them. It shows the plan first:

```
keystand copy --all --from env --to doppler
```

Nothing happens until you confirm at the terminal, or pass `--yes`. Keys Keystand made are copied straight away. A
`.env` line Keystand didn't make is copied only after you say yes at a terminal (an agent can pass
`--include-untracked --yes` once you've agreed), and from then on Keystand tracks it like an import.

When you're happy, move rather than copy:

```
keystand copy --all --from env --to doppler --migrate --yes
```

`--migrate` removes the old copy only after the new one has been read back from the vault and matches. It deletes only
what is provably Keystand's (a `.env` line only if its value is still the key Keystand recorded), and the recovery copy
always stays.

## 4. Run your app with the vault

Keystand places keys; the vault delivers them. Run your app under the vault's own runner:

```
doppler run -- npm run dev
op run --env-file=.env.tpl -- npm run dev
```

`init` can make that change for you: it shows a diff of your run scripts (the `dev` scripts in `package.json`, never
`start`; `Makefile` dev targets; `Procfile.dev`) and a short "Secrets" section for the README. For 1Password it writes a
`.env.tpl` with `op://` references only, never values. It applies the diff only when you agree:

```
keystand init --store doppler --apply-wiring
```

Application code is never edited. If you'd rather keep a local `.env` that Keystand refreshes from the vault, use
`--wiring env` instead and refresh with `keystand copy --all --from doppler --to env --yes`.

## 5. Get the rest

```
keystand up --dry-run
keystand up
```

[`up`](cmd:up) gets every key `.keystand.json` lists: it reuses what's there, checks every store is ready (nothing is
made while one isn't), then creates only what's missing.

## Related

- Every store and its options: [Stores and vaults](/docs/concepts/stores/).
- The same keys on another machine: [Several machines](/docs/guides/several-machines/).
