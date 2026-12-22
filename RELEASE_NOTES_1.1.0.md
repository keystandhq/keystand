# Keystand 1.1.0

Most people come to this release from 1.0.44, the last version on npm. These notes cover everything since then (1.0.45
to 1.1.0), grouped by theme.

Upgrade: `keystand update`, or `brew upgrade keystand`, or `npm install -g keystand`, or the install script again.

## New

- **Pairing says what it waits for.** `keystand pair playwright` now prints where the token is (puzzle-piece icon >
  Playwright Extension > Copy) and waits for that click by itself. Pasting the token at the hidden prompt ends the wait
  too.
- **Cloudflare in two explicit steps.** `keystand get cloudflare --creator` makes Keystand's token creator once per
  Cloudflare login (a token that may only make other tokens), named `ks-cf-N`, and keeps it in the project's stores as
  `CLOUDFLARE_TOKEN_CREATOR`. Then `keystand get cloudflare --preset wrangler`, or `--perm ... --scope ...`, makes the
  tokens you need through Cloudflare's API, with no browser. Several logins each get their own creator, chosen strictly.
  <!-- ks-cf-N assumes branch cf-short-labels has landed; on origin/dev at writing the label is keystand-creator[-<profile>]. -->
- **Your agent can set Keystand up for you.** Tell it "set up keystand". It must first explain what the yes turns on and
  what Keystand never does, then it may answer `keystand setup`, consent, approvals and a loosening in
  `keystand settings` for you, with an explicit `--yes`. The Copy click in Chrome stays yours. Checklist:
  [docs/agents.md](docs/agents.md).
  <!-- the get/revoke --yes part assumes branch agent-answers-code has landed. -->
- **Engine 16 recipes.** A revoke can open its key list through up to three links in order (`revoke.openVia`), and press
  a delete inside a side panel (`revoke.panel`). Playwright only.
- **More sites.** The signed recipe feed has recipes for 165 sites (feed of 2026-12-20). The 43 added since 1.0.44:
  agentset, aiand, anchorbrowser, atlascloud, bitrise, blaxel, camb, chainstack, clearml, currents, dovetail, edgee,
  flagsmith, fortytwo, glitchtip, imagerouter, instatus, ionet, jupiter, kernel, knock, llmgateway, logflare, naga,
  nocodb, nylas, plane, prefect, qase, rollbar, schematichq, scrapecreators, scrapegraphai, shadeform, singlestore,
  speechify, sync, tally, theirstack, twelvelabs, ultravox, vapi and windmill. A recipe means the steps were written and
  checked on the site; it is not a promise that every run works.
- **`check.rejectedIf`.** A site that answers 2xx with a body saying the key is refused (Railway) counts as rejected.

## Changed

- **Extension:** the Keystand extension (engine 17) now runs `revoke.openVia` (one link, which it used to ignore, or a
  list pressed in order) and `revoke.goneStatus` the way the Playwright runner does; the helper sends those revokes only
  to an engine-17 extension. Engine 18 adds `revoke.inlineConfirm`, `overlayConfirm` and `expire`; engine 19 adds a
  revoke through several pages or a panel (`revoke.rowOpen` + `after`, `revoke.panel`) and `revoke.method: "auto"`, with
  the Playwright runner's own page checks and panel finder (`src/core/revoke_hops.ts`). From engine 20 it also makes a
  two-part key (`keyParts`: the id and the secret, read by the same code as the Playwright runner), rotates a
  regenerate-only site and reads a check's `check.vars`; an older extension is told to update instead. Engine 21
  finishes a delete the site confirms by email (`revoke.emailConfirm`: the same strict mail rules, only with your
  `email_codes` / `magic_links` on) and reads the list-response proof (the site's own keys-list answer, in memory only).
  What it still leaves to Playwright: [docs/extension-parity.md](docs/extension-parity.md).

- **Sign-up handles more first-run pages:** a username built from your email, dropdown, drawn-menu and radio questions
  on the form after "Continue with Google", a form with no terms box, a terms box named by `aria-labelledby`, a "Create
  account" finish page, a sign-up link worded as the whole question ("Don't have an account? Sign up"), provider buttons
  without a link and in any wording. Each gets the same generic answers as before; nothing personal is typed.
- **Sign-in is more careful about what counted as success:** a provider press that lands back on its own sign-in screen
  is "no effect", not "signed in"; a Google chooser that ignores the press stops the sign-in; a phone number or SMS code
  asked for after the provider stops as `phone`.
- **Revoke finds and proves the right row in more layouts:** it opens the list the rehearsal found the row on, waits
  about 18 seconds for a slow list to draw, closes an open Intercom chat before pressing, treats a capitalised key name
  as ours, and reads a real button with a "skeleton" class as loaded.
  <!-- if branch revoke-clear-match lands, add: "A mask alone never makes a clear match: a row matched only by the
  key's masked shape asks once before it is deleted." -->
- **Recipes run from the signed feed.** The engine reads recipes only from the signed, verified feed (or your own), and
  a recipe needing a newer engine is skipped, not run.
- **Fewer false stops:** one decision on whether a CAPTCHA is visible, payment only when a card is asked for, and a
  press beside a floating box is no longer read as blocked.
- **Short keys:** a key under 20 characters is read when the site's own strict pattern matches it (Segmind).

## Fixed

- `.env` store: two writes at once could fail a revoke mid-cleanup. Each write now uses its own temp file and one `.env`
  rewrite runs at a time.
- The Keystand extension never queued a revoke that needs an `openVia` list or a two-part key; both are now refused
  before a job is made, with a reason (Playwright runs them).
- A proven sign-up is kept when a later step of the run fails, so the next try signs in instead of signing up again.
- Telemetry is never sent from a throwaway home (a temp folder) and our own test scripts turn it off.

## Security

- **Independent review.** An independent AI security review of the code (several models, December 2026) recommended
  Keystand **with conditions**, not without them. The conditions, in our words:
  - Use a **dedicated Chrome profile** for Keystand, not the one with your main mail, banking and work accounts. With
    the Playwright Extension, its token can control that whole profile.
  - Prefer the **Keychain or 1Password** as the store over `.env` if agents should not be able to read the key file.
  - **If an AI agent operates Keystand, run the agent sandboxed**, away from `~/.keystand`. An agent with full shell
    access as your user can change what the approvals protect, so the approval prompts are only a real boundary for a
    sandboxed agent.
  - Turn **telemetry off** (`keystand settings set anonymous_telemetry off`) if you'd rather not share usage data, and
    leave emailed codes off unless that profile's mailbox is one you are fine having Keystand read for codes.
- Personal identifiers were scrubbed from the public tree, and maintainer-only tools moved to a private repo.
- Unchanged hard limits: Keystand never types, reads or stores a password, never solves a CAPTCHA, never pays or picks a
  paid plan, leaves phone/SMS codes, passkeys and authenticator codes to you, and never gives real personal data. The
  agent never sees a key value.
- Verify a download: "Verifying Keystand" in [SECURITY.md](SECURITY.md).

## Known limits

- Recipes break when sites change. A recipe in the feed has been checked on the site, but we publish no success rate
  here.
- Drive and learn don't run through Playwright yet. Most engine 14 to 16 revoke features run only on Playwright, not on
  the Keystand extension.
- Linux has no Playwright Extension path in `keystand setup` yet; use the Keystand extension (from the Chrome Web
  Store).
- Windows builds exist but haven't been run on real Windows hardware ([docs/windows.md](docs/windows.md)).
- The Keystand extension is in the Chrome Web Store
  (https://chromewebstore.google.com/detail/keystand/kjnfpkchlpgdimenlbmpjmocgojcmlid); "Load unpacked" from a checkout
  is the developer path only.
- Some sites can't delete their keys, only expire them: `keystand revoke` says `revoke_unsupported` there.
- Homebrew and npm get 1.1.0 when the maintainer publishes it; until then they install an older version.
