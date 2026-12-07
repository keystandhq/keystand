---
title: "Cloudflare and Wrangler"
nav: "Cloudflare and Wrangler"
order: 5
desc: "Set up the token creator once, then one command gives Wrangler a token and the account id in .env. Narrower tokens with exactly the permissions a job needs, and Workers secrets as a store."
lede: "Cloudflare is different from most sites: Keystand makes its tokens through Cloudflare's API, not by clicking. One command gives Wrangler a token and the account id it needs; narrower tokens get exactly the permissions you ask for, and the real grant is read back and recorded."
---

## 1. Give Keystand its token creator

Keystand needs one Cloudflare token whose only power is making other tokens: the token creator. Set it up once per
Cloudflare login:

```
keystand cloudflare setup
```

This makes the creator in your signed-in browser. If you'd rather make it yourself on Cloudflare's dashboard, paste it
at a hidden prompt instead (never into a chat):

```
keystand cloudflare setup --paste
```

The creator lives only in the macOS Keychain (or the Linux keyring). It is never handed out by an ordinary `get`, and
never rotated. With several Cloudflare logins, set one up for each and choose with `--account`:

```
keystand cloudflare setup --account LOGIN
```

## 2. Get a token for Wrangler

From your project folder:

```
keystand get cloudflare --account LOGIN
wrangler deploy
```

With no `--perm`, `get cloudflare` uses `--preset wrangler`: a broad token Wrangler can fully use on that account
(Workers scripts and routes, KV, R2, D1, Pages, Queues, tail, Zone, DNS, SSL, Email Routing, and read access to account
settings), valid 90 days. Permission groups the account doesn't offer are skipped and named in the result's notes.
`--account` picks the Cloudflare login when you have several; with one, leave it out.

Keystand writes `CLOUDFLARE_API_TOKEN` and, next to it, `CLOUDFLARE_ACCOUNT_ID` into the project's `.env`, so `wrangler`
works straight from it. The account id is a public identifier, not a secret. With another store (`--to
doppler`), the
token goes there and the result notes the account id for you to set.

You never look the account id up. If the token creator can't list your accounts itself, Keystand opens the Cloudflare
dashboard in that Chrome profile in a background tab, reads the account id from the page, closes the tab and remembers
the id on the creator, so later `get`s just work.

## 3. Narrower tokens, by what they may do

When a job needs less than Wrangler's preset, ask for exactly that. Look up the permission names first rather than
guessing:

```
keystand perms --known cloudflare
```

Then ask for the least the job needs, scoped as tightly as you can:

```
keystand get cloudflare --perm r2:read --scope bucket=media --label media-reader
keystand get cloudflare --perm dns:edit --scope zone=example.com
keystand get cloudflare --perm workers:edit --scope account=ACCOUNT_NAME --label deploy
```

Permissions are short names (`r2:read`, `dns:edit`, `workers:edit`; `:write` means the same as `:edit`) or Cloudflare's
exact permission group names. Scopes: `account=<name or id>`, `zone=<domain>`, `bucket=<name>`, `ip=<cidr>` and
`ttl=90d` (the default; `ttl=none` only if you really want a token that never expires).

Keystand reuses a token only when one is recorded with every permission and scope you asked for. Otherwise it makes a
new one and says why. What Cloudflare actually granted is read back, so `keystand perms <id>` shows the truth;
`keystand perms <id> --verify` re-reads it any time.

For R2 through an S3 SDK, add `--format s3`: you get `R2_ACCESS_KEY_ID` and `R2_SECRET_ACCESS_KEY` instead of one token.

## 4. Workers secrets as a store

Keystand can also put any key straight into a Worker's secrets, as a write-only store:

```
keystand get openai --to wrangler:worker=my-worker
```

`keystand init` finds the Worker's name in `wrangler.toml` or `wrangler.json`. Each `wrangler secret put` deploys a new
Worker version, so expect one per key.

The store runs `wrangler` with its own login (`wrangler login`), or with `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` when you list them for it in `~/.keystand/config.json`:

```
{"stores": {"wrangler": {"forward_env": ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID"]}}}
```

## Revoke

```
keystand revoke <id> --yes
```

deletes the token at Cloudflare through its API, then every stored copy. Ask the human first.

## Related

- Every flag: [`keystand cloudflare`](cmd:cloudflare), [`keystand get`](cmd:get), [`keystand perms`](cmd:perms).
- Keys with permissions on other sites: [The ledger](/docs/concepts/ledger/).
