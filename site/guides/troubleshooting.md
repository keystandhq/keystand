---
title: "Questions and troubleshooting"
nav: "FAQ and troubleshooting"
order: 10
desc: "Does Keystand see my passwords, what happens when a site changes, and what to do when a command stops. Short answers, and the one command that fixes each problem."
lede: "The questions people ask first, then the messages you might see and what to do about each. Start with `keystand doctor`: it checks the whole setup and says what to do next."
---

## Questions

**Does Keystand see my passwords?** No. It never types, reads or stores a password. You stay signed in to your sites in
Chrome, and Keystand works in that browser. Phone and text codes, passkeys, authenticator codes, CAPTCHAs and anything
to do with payment always stay with you.

**Does my AI agent see the key?** No. The key goes straight into the places you chose (a `.env` file, your vault, or the
Keychain). The agent gets the variable name, a short hint and where the key went. There is no command that shows the
value.

**Where does the key go?** By default into your project's `.env` (kept out of git, readable only by you) and a recovery
copy in the macOS Keychain or the Linux keyring. Use `--to` to send it to a vault instead. See
[Use a vault](/docs/guides/vaults/).

**Will it make keys without asking me?** Not unless you tell it to. By default Keystand asks you in the Keystand popup
before it creates a key. You can change that with `keystand settings`, and only you can, at a terminal. See
[settings](/docs/concepts/settings/).

**Will it sign up for sites for me?** Only if you allow it. Signing in is on by default. Creating accounts and accepting
a site's terms are off until you turn them on. Paid plans are never chosen for you.

**What does it send out of my computer?** Keys go only to your chosen stores and to the issuing site, to check that the
key works. Keystand also sends anonymous usage data: what failed and where, never a key, account, address or page text.
See exactly what with `keystand telemetry show`. Turn it off with `keystand settings set anonymous_telemetry off`.
Separately, we count which recipes are requested, even with telemetry off, and we keep what you search for.

**What if a site changes its page?** Keystand stops and says why instead of guessing. It never clicks the create button
a second time. When a site changes, we fix the recipe and publish it. Your copy checks for new recipes every hour. The
error includes a "Report broken" link that sends only the site's name and the step, nothing else.

**Which browser does it need?** Chrome, with the Keystand extension, in the profile where you're signed in to the site.
Several Chrome profiles are fine: Keystand never guesses between them. See
[Chrome profiles](/docs/guides/chrome-profiles/).

**Does it work on Windows?** Builds for Windows 10 and 11 are published, but they haven't been tested on real hardware
yet. Mac and Linux are the tested systems.

**How do I update it?** Run `keystand update`. For a Homebrew or npm install it prints the right command for that
install. For the install script, it also restarts Keystand and reloads the extension.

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
