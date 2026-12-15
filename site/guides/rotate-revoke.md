---
title: "Rotate and revoke safely"
nav: "Rotate and revoke"
order: 8
desc: "Replace a key everywhere it lives with a grace period, then retire the old one; or revoke a key on the site and remove every copy. What Keystand checks first, and what it leaves to you."
lede: "Rotating puts a new key everywhere the old one was and retires the old one later. Revoking kills a key on the site itself and cleans up every copy. Both change things you depend on, so ask the human first."
---

## Find every copy first

```
keystand where <id>
```

[`where`](cmd:where) lists the vault items, deploy secrets and local files that hold the key, each with how sure
Keystand is. Files macOS won't let it read are listed as "couldn't read: grant access", never as "no copies". A key in
shell or git history is reported too: the fix for that is rotating.

## Rotate

See the plan, show it to the human, then run it:

```
keystand rotate <id> --dry-run
keystand rotate <id>
```

Keystand makes a new key, writes it to every place it is sure about, and lists what's left: places it isn't sure hold
this key (only the human decides on `--include-unconfirmed`), and copies to update by hand. It also says what makes each
place pick up the new value, such as a restart or a redeploy command.

Before anything is touched, every store it will write must be ready. If one is locked or signed out, it exits 2 and
nothing is made.

The old key keeps working for a grace period: 3 days, or 7 for sites that don't show when a key was last used. Later:

```
keystand rotate --finish
```

revokes retired keys whose grace has passed, skipping any that are still in use. A rotation that stopped part way
carries on with `keystand rotate --resume`. To rotate everything expiring soon: `keystand rotate --expiring 14d`.

## Revoke

```
keystand revoke <id> --dry-run
keystand revoke <id> --yes
```

The website goes first. Only if that works are the stored copies deleted, the recovery copy last. Every check must pass
before Keystand clicks:

- it knows exactly which row on the site's keys page is this key, and exactly one row matches;
- the row's name and masked key match what Keystand recorded;
- the confirm dialog shows this key and no other.

Anything off stops the run, and a revoke is never retried. A key Keystand didn't make, or one still in use, also needs
your click in the Keystand popup. A key known only from a vault needs a person to confirm its row first
(`keystand match <id> --pick`).

Copies are deleted only when they're provably Keystand's: a vault item with its marker, a `.env` line whose value is
still that key.

## You revoked it yourself

```
keystand forget <id> --revoked-by-hand --yes
```

drops it from Keystand's records without touching the site.

## Related

- Every flag: [`keystand rotate`](cmd:rotate), [`keystand revoke`](cmd:revoke), [`keystand where`](cmd:where).
- Keys that expire or sit unused: [`keystand track`](cmd:track).
