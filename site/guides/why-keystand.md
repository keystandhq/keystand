---
title: "Why not just copy the key?"
nav: "Why Keystand"
order: 13
desc: "Keystand against copy-paste, a password manager, a secrets manager, and an agent with a browser: what each does and where Keystand fits."
lede: "Anyone can make an API key in a dashboard, and anyone can store one in a vault. Keystand does the part in between: it gets the key from the site, and puts it where your app already reads it."
---

## Copy and paste

By hand, a key means finding the site's keys page, creating a key, copying it before the page hides it, and pasting it
into the right place. Do that for a few sites and a few projects and you also have a pile of keys you can't tell apart.
Keystand does the same steps in your own signed-in Chrome, writes the key where your app reads it and records what it
made. Run `keystand get <site>` again and it reuses the key instead of making another.

## A password manager (1Password, Bitwarden)

A password manager keeps a key you already have. It doesn't get one from the site. Keystand makes the key and then
delivers it into your vault (1Password and Bitwarden are both supported), so you keep the vault you use today.

## A secrets manager (Doppler, Vault, cloud secret managers)

These store and serve secrets to your apps. They also start after you have the key. Keystand gets the key and puts it
into the one you use then remembers where it went so it can rotate or revoke it
later.

## An AI agent with a browser

An agent can click through a dashboard, but it would see the key it reads, and each run starts from nothing. With
Keystand the agent runs one command and never sees the value. Each site's steps are learned once, signed, and then
replayed, so the next run doesn't depend on the agent figuring the page out again.

## Sites that offer agent sign-up or OAuth

Where a site gives agents their own accounts or tokens, use that. Keystand is for the many sites that only give you a
dashboard and a button. It also keeps a record of every key it made, so you can check and revoke them on the site itself.

## Where Keystand doesn't fit

- It is not a password manager or a gateway. It delivers into the ones you have.
- It needs Chrome, signed in to the site.
- It never solves CAPTCHAs, enters payment details or picks a paid plan for you.

Start with [Get your first key](/docs/guides/first-key/).

The post that started this: [My nightly Claude runs kept getting stuck on API keys](/blog/nightly-claude-runs-api-keys/).
