# Tear down Keystand

`keystand teardown` tears down Keystand on a computer: it revokes the keys Keystand made and removes its data. It does
not remove the program itself (see the last section). It never does anything destructive until you ask for it and type
`yes` at a terminal, and what it can't do safely it hands back to you.

## See what would go

```
keystand teardown
```

A dry run. It lists every live key Keystand made (site, label, account, which stores hold a copy; never a value), the
keys it will never revoke, and what `--remove-data` would delete. It changes nothing, and an agent may run it
(`--json`).

## Revoke the keys Keystand made

```
keystand teardown --revoke-keys
```

Prints the list, then asks you to type `yes`. Then, one key at a time, each key goes through the normal
[`keystand revoke`](/docs/commands/): the key is deleted on its own site first, then every stored copy through its
store, recovery store last. Every check `revoke` has still applies, including your `revoke_approval` setting (Chrome may
ask you to approve each key in the Keystand popup).

- A key that can't be revoked safely (the row on the site can't be pinned, Chrome isn't running, you declined, the site
  refused) is listed as **revoke by hand** with the site's keys page, and left exactly as it is, with its store copies.
  Nothing is forced and nothing is retried.
- A key Keystand only **found** on a site (you made it) is never revoked. Neither is a key you **imported** or Keystand
  adopted from a vault: Keystand didn't make it.
- Store copies are removed only by the usual rules: items carrying a Keystand marker and the key's ledger id, a `.env`
  line only if its value still matches the ledger's hash.

The exit code is 0 when every key was revoked, 2 when some are left to revoke by hand.

## Remove Keystand's own files

```
keystand teardown --remove-data
```

After a second `yes`, removes the login start (the LaunchAgent, systemd unit or Windows task), the Playwright token, the
extension pairings and the files Keystand wrote in `~/.keystand` (the ledger, config, consents, recipe feed, logs).
Anything else in that folder is left, and the command says what. If keys are still live (you didn't revoke them, or some
are left to revoke by hand), it says so first: deleting the ledger removes Keystand's record of them.

You can give both flags at once: the keys first, then the data.

## Uninstall the program

Keystand can't delete the program that is running it. After `teardown`, uninstall it the way you installed it:

| How you installed it | Remove it                                                                                                                                    |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| Homebrew             | `brew uninstall keystand`                                                                                                                    |
| npm                  | `npm uninstall -g keystand`                                                                                                                  |
| curl installer       | `rm ~/.local/bin/keystand ~/.local/bin/keystand-helper ~/.local/bin/keystand-playwright` (or the folder you set with `KEYSTAND_INSTALL_DIR`) |
| Windows              | delete `%LOCALAPPDATA%\Keystand`, then remove `%LOCALAPPDATA%\Keystand\bin` from your user PATH                                              |

The Chrome extension: `chrome://extensions`, find Keystand, **Remove**.

Last check on a Mac: `security find-generic-password -s keystand` should find nothing. Anything left is a key whose site
copy you still have to delete by hand.
