---
title: "Questions and troubleshooting"
nav: "FAQ and troubleshooting"
order: 10
desc: "Does Keystand see my passwords, what happens when a site changes, and what to do when a command stops. Short answers, and the one command that fixes each problem."
lede: "The questions people ask first, then the messages you might see and what to do about each. Start with `keystand doctor`: it checks the whole setup and says what to do next."
---

## Questions

Whether your agent sees the key, what we collect and the rest are in the [FAQ](/faq/).

## Start here when something is wrong

```
keystand doctor
```

Every line should start with `ok`. A line that says `warn` or `fail` usually ends with the command that fixes it.

## Messages and what to do

**"The extension didn't answer. Is Chrome open with Keystand paired?"** Chrome has to be open, in the profile where you
installed the extension, and paired with Keystand. Open Chrome, then run `keystand doctor`. If it says the extension
isn't paired, run `keystand pair`: the extension's setup page shows a 6-digit code, and you type it into the terminal.
You do this once per Chrome profile.

**"No connected Chrome profile is known to be signed in to <site>"** Keystand picks the profile for you only when
exactly one is signed in to that site. Sign in to the site in the Chrome profile that has the extension, or name the
profile: `keystand get <site> --profile EMAIL`.

**A tab opened and nothing is happening.** The site wants you to sign in, and Keystand is waiting for you. The Chrome
window comes to the front. Sign in yourself and it carries on. Keystand can use Google, GitHub or Microsoft sign-in
buttons, sign-in codes sent to your Gmail, and Chrome's saved passwords, depending on your settings. It stops for
CAPTCHAs, phone codes and passkeys.

**Exit code 2: "needs a person".** Read the message. It is one of: sign in, unlock your vault, pick one of several
matching keys, or finish by hand. Do that, then run the same command again.

**Exit code 3: the key works, but some stores didn't get it.** Run `keystand sync` inside the project. It retries the
stores that failed, such as a locked vault.

**"A key may already exist, so Keystand did not try again."** A run that fails after the create click may have made a
key, so Keystand never clicks again. Open the Keystand popup and paste the key from the site's page into its box. It
goes straight to your stores. If the popup has no box, run `keystand add <site> --browser`.

**Keystand won't make a key because one already exists.** It found a live key but couldn't reach the store that holds
it, so it won't create a duplicate. Unlock the store (for example, sign in to your vault) and run the command again. To
get a second key on purpose, add `--new`.

**"Update needed" in the extension popup, or a "too old" message.** Your extension and your command-line tool are too
far apart. Run `keystand update`, and update the extension from the Chrome Web Store. The popup shows `UPD` when a newer
version is out and `OLD` when yours can't run current recipes.

**It worked yesterday and stops today.** Run `keystand check`. It asks each site whether its keys still work. A site can
also have changed its keys page: use the "Report broken" link in the error, or
[open an issue](https://github.com/keystandhq/keystand/issues).

**After an upgrade, nothing responds.** The background app may still be the old version. Run `keystand start` to restart
it.

## Still stuck?

Run `keystand doctor` and send us the output. It contains no keys. Issues go to
[github.com/keystandhq/keystand](https://github.com/keystandhq/keystand/issues).

## Next

- The whole first run: [Get your first key](/docs/guides/first-key/).
- What agents may do without asking: [settings](/docs/concepts/settings/).
- Replace or remove a key: [Rotate and revoke safely](/docs/guides/rotate-revoke/).
