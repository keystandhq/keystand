---
title: "Use Keystand with the Playwright Extension"
nav: "Without our extension"
order: 1.5
desc: "Get API keys with the keystand CLI and Microsoft's Playwright Extension, without installing the Keystand Chrome extension. Five steps on a Mac."
lede: "The other way to connect Chrome: instead of the Keystand extension (recommended, in the Chrome Web Store), Keystand can work in your Chrome through Microsoft's Playwright Extension, which is also in the Chrome Web Store. Five steps, about two minutes."
---

## What you need

- Chrome on macOS or Windows. (On Linux, use the [Keystand extension](https://chromewebstore.google.com/detail/keystand/kjnfpkchlpgdimenlbmpjmocgojcmlid).)
- Keystand 1.1.0 or newer, which this guide describes: `keystand --version`. Older copies: run `keystand update`
  or the installer again.

## 1. Install Keystand

```
curl -fsSL https://keystand.dev/install.sh | sh
```

That puts three programs side by side: `keystand`, `keystand-helper` and `keystand-playwright`. Upgrading from 1.0.4 or
older? Run the installer again: the older `keystand update` doesn't know about the third one.

## 2. Install the Playwright Extension

[Add it from the Chrome Web Store](https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm),
in the Chrome profile where you're signed in to the sites you want keys from.

## 3. Allow Keystand to work in Chrome

```
keystand setup
```

It starts Keystand and asks you once to allow automation. Skip the extension code it offers: that's for the other way.

## 4. Pair

```
keystand pair playwright
```

Keystand opens the Playwright Extension's page and tells you what it is waiting for: click the puzzle-piece icon in
Chrome's toolbar, then **Playwright Extension**, then **Copy** next to the token. That's all: Keystand picks the token
up, clears your clipboard, keeps the token in your Keychain and connects once to check it. If the copy doesn't reach it,
paste the token at the hidden prompt under those lines instead (it won't show) and press Enter; whichever comes first
wins.

Not your first Chrome profile? Add `--profile "Profile 1"` (the folder name; `chrome://version` shows it as *Profile
Path*).

## 5. Get a key

In your project:

```
keystand get groq
```

It asks `Create a new groq key now? Type yes:`. Type `yes`. Keystand opens a tab, makes the key, checks it works and
puts it in your project. You see the variable name, never the key.

To delete it again, on the site and everywhere Keystand put it:

```
keystand list
keystand revoke <id> --yes
```

It asks once more, and you type `yes`.

## When your agent asks for a key

By default a new key needs your yes, so the agent stops and tells you the command to run. If you'd rather it didn't
ask, turn that off yourself, at a terminal:

```
keystand settings set mint_approval trusted
```

## Good to know

- **The token is powerful.** Anything that has it can drive that Chrome profile, every tab. Keystand only acts on the
  site in the recipe, but the token itself has no such limit. Use a Chrome profile without your bank or your mail if
  that matters to you. Cut it off any time: `keystand pair revoke playwright`, or regenerate it in the extension.
- **The yes is a terminal prompt.** It stops an agent that only runs commands. It can't stop a program that fakes a
  terminal. The Keystand extension's popup is the stronger ask.
- **One thing at a time.** Chrome lets one program use the Playwright Extension at once. If another tool is connected,
  close it and run the command again.
- **Not everything works yet.** `get`, `list`, `check` and most revokes do. Sites whose delete button opens a separate
  confirmation page, and teaching Keystand a new site, still need the Keystand extension.
