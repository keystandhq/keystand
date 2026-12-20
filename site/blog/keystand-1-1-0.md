---
title: What's new in Keystand 1.1.0
date: 2026-12-20
desc: Keystand 1.1.0: many more sites, a clearer Chrome pairing, Cloudflare in two plain steps, and your own agent can set Keystand up for you after it explains each step.
---
Keystand 1.1.0 is out. It is the same idea as before: one command gets an API key from a site in your own Chrome and puts it where your app reads it, and your agent never sees the value. What changed is how many sites it knows and how much smoother the first ten minutes are.

**Many more sites.** The recipe library has grown a lot since the last update of this site. The home page now counts the sites whose recipe has made a key in our own runs, straight from the library, so the number is never typed by hand. Each site page says how far it was tested: steps, key, sign-up and key, or sign-up to account deletion. The newest pages are online but stay out of the list and out of search until a person has read them.

**Pairing says what it waits for.** `keystand pair playwright` used to say "Click Copy" and leave you to find it. Now it names the path: the puzzle-piece icon in Chrome's toolbar, then Playwright Extension, then Copy next to the token. Keystand picks the copy up by itself. If that doesn't work for you, paste the token at the hidden prompt under those lines instead; whichever comes first wins.

**Cloudflare in two plain steps.** `keystand cloudflare setup` is gone. Step one, once per Cloudflare login, is `keystand get cloudflare --creator`: it makes Keystand's token creator, a token that can only make other tokens, and keeps it in your project's stores under its own name, so your app never picks it up by mistake. Step two is the token you actually want: `keystand get cloudflare` for a Wrangler-ready one, or `--perm` and `--scope` for exactly the permissions a job needs. The [Cloudflare guide](/docs/guides/cloudflare/) has the details.

**Your agent can set it up for you.** If you ask your own coding agent to install and set up Keystand, it may now answer `keystand setup`, the consent question and your approvals for you. The rule: it first explains each step in plain words, what the yes turns on and what Keystand never does, and only then answers. Its yes is yours, so only ask when you mean it. Pairing stays your own Copy click in Chrome, and the hard limits stay hard: no passwords, CAPTCHAs, payment, phone codes or real personal data.

**Sign-ups get further on their own.** More of the forms that follow "Sign in with Google" are filled the way setup allowed: a username built from your email, generic answers to drop-down survey questions, the terms box ticked. Deleting a key got sturdier too, for example by closing a chat bubble that sat on top of the delete button.

The catch, said plainly: an independent review of the code recommended Keystand with conditions. The main one for agent users is to run your agent sandboxed, because Keystand's approvals guard you against web pages, recipes and emails, not against an agent that runs as you. [Security and trust](/docs/guides/security/) explains it.

To update, run the installer again:

```
curl -fsSL https://keystand.dev/install.sh | sh
```

Or `keystand update`, `brew upgrade keystand` or `npm install -g keystand`, whichever way you installed it. Then `keystand --version` should say 1.1.0. New here? Start at [Setup](/setup/).
