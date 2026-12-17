---
title: My nightly Claude runs kept getting stuck on API keys
date: 2026-12-17
desc: Why I built Keystand, a CLI that signs up, signs in and fetches API keys, so my agents can keep going.
---
I am a dev and I wanted to solve a problem that had been annoying me: hand-fetching and copy-pasting API keys.

Every time I wanted to try a new tool and test it, it would be a pain to go and sign up and get API keys. That is where most of my nightly Claude runs would get stuck.

LLM browser automation can sign up and do things, but I found it risky because it was basically reading my API keys.

So I decided to build Keystand: a CLI that uses preset recipes to sign up, sign in and fetch keys. It uses Playwright to drive your Chrome profile, with just one command. It is safe because the recipes are programmatic, no LLM involved. It works with your password storage: Doppler, Bitwarden, Keychain, whatever you prefer. And it is open source, so you can check it yourself for any security issues!

With this I can fetch 10 different API keys for the same capability and test them all. I can easily rotate my keys, and I do not need to manage a huge Excel sheet of them.

Please try it out and let me know what you think. Don't see an API fetch recipe on Keystand? [Let me know and I will add it!](https://github.com/keystandhq/keystand/issues)

Neel
