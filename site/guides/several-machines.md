---
title: "Several machines"
nav: "Several machines"
order: 7
desc: "Use the same keys on a laptop, a desktop, a VM or a cloud agent. The vault carries each key and its facts; a new machine adopts them, and nothing is created twice."
lede: "Keystand runs where Chrome is, but your keys are needed everywhere. The vault moves the values; Keystand writes each key's facts and history next to it, so every machine knows what the key is."
---

## How it works

Moving secrets between machines is your vault's job. Keystand never sends a key anywhere itself. When it puts a key in
1Password, Bitwarden, Vault, Infisical, AWS or GCP Secrets Manager, or Doppler, it also writes the key's facts next to
it: the site, the account, the name, when it expires, where else it went and a short history. Never the value's hint, a
hash or a file path.

So another machine can list, check and reuse that key without making a new one.

## Name your machines

The history says which machine did what. By default each machine is named after its short hostname; to choose a name,
set it in `~/.keystand/config.json`:

```
{"machine_label": "laptop"}
```

## A second computer with Chrome

Install Keystand, start the helper and pair the extension there too. Then:

```
keystand get groq --to op:vault=Dev
```

finds the key the first machine left in the vault and reuses it. If both machines ask at the same moment, the first
leaves a marker in the vault and the second waits for that key instead of making another.

## A new laptop

Start tracking everything a vault already holds:

```
keystand adopt --from op
keystand list
```

[`adopt`](cmd:adopt) builds Keystand's records from the facts. It doesn't trust them to revoke anything: the first
`rotate` or `revoke` of each adopted key asks a person to confirm its row on the site once:

```
keystand match <id> --pick
```

## Machines without a browser

A VM, a container or a cloud agent gets keys through the vault's own runner (`doppler run`, `op run`). With Keystand
installed there too:

```
keystand list
keystand check
```

show the keys from the vault's facts (marked "read from 1Password", say) and test that they still work. Rotating or
revoking needs a machine with Chrome.

## No shared vault

With `.env` files only, machines don't know about each other. Copy the facts (never values) by hand:

```
keystand facts export keystand-facts.json
keystand facts import keystand-facts.json
```

Imported keys are listed as living elsewhere: never used, checked or revoked on this machine.

## Related

- The design, store by store: [Several machines (concept)](/docs/concepts/multi-machine/).
- Every flag: [`keystand adopt`](cmd:adopt), [`keystand facts`](cmd:facts), [`keystand match`](cmd:match).
