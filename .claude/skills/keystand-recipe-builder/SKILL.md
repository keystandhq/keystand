---
name: keystand-recipe-builder
description: Use when building, teaching, fixing or widening a Keystand recipe for a site, or when a get/revoke fails on a site and the cause may be the recipe (sign-in, sign-up, onboarding screens, create, read, check, revoke). Covers observing the whole flow first, writing it flexibly, borrowing from similar recipes, and proving it on a fresh account in both engines.
---

# Building a Keystand recipe, start to end

A recipe is declarative data (no secrets, no code) that has to carry a **brand-new account** all the way from the
login page to a key that works, and later to that key's revocation. Most failures are not in the create click: they
are a sign-in route nobody named, a first-time screen nobody expected, or a revoke row nobody could pin. So observe
the whole path first, write it second.

Formats and fields: `docs/recipes.md` ("Recipe format", "Teaching a new site"). Hard rules: `CLAUDE.md`. Do not
repeat them here; do not break them.

## Hard stops (never a recipe feature)

CAPTCHAs and bot checks (waiting for a passive check to clear is fine, touching it is not: stop with `needs_human`);
passwords; payment details or paid plans; phone/SMS codes, passkeys, authenticator codes; any key value in a recipe,
note, fixture or commit (use `hf_abcd…wxyz`-style placeholders, `jane.doe@example.com`); the final create click
without a human's approval or `mint_approval trusted`; an onboarding "Skip" that forfeits credits (exa's role
picker: the human decides). Questions about the company, role, team or use case get a generic answer (Keystand is an
ease-of-use tool); phone, birth date, address, password and other real personal data stay the human's, and the run says so.

## 1. Observe before writing anything

Walk the site as a new user would, in a session (`keystand session start <site>`, `open`, `snapshot`/`look`,
`rows`), or by `keystand learn start`. For every screen, write down (in the recipe's `note` and your working
notes, never page text with secrets):

| Phase | Ask | Where it goes |
|---|---|---|
| Entry | Which URL is right for a *new* account (not a deep link that only works after setup)? | `startUrl`, `keysPage`, `loginPatterns` |
| Sign-in | Which routes exist: provider SSO (Google, GitHub, Microsoft), emailed code, magic link, password only? Does a CAPTCHA sit behind a button? Which route is first choice? | `signIn {sso?, emailCode? {from, since?}, note?}` (nothing else is allowed; a `gmailCode` step brings its own `emailVerify`). Prefer SSO over email. A recipe can't state a route order or a magic-link field |
| Sign-up | Same screen as sign-in or separate? Terms or consent boxes? | policy settings (`sign_up`, `accept_terms`), noted in `verified.notes` |
| Onboarding | Every first-time screen between login and the dashboard: create organisation, create project, welcome dialog, survey, role picker, plan choice, "invite your team". For each: is it skippable, does skipping cost anything, does it ask about the person? Is the create control present but disabled until a gate (team, terms, billing) is done? | `optional: true` on a `click` or `fill` only (not `goto`/`select`), before the mint (engine 13); fill values are `{label}`, `{date}` or a short literal. Company/role/team/use-case questions get a generic answer; phone, birth date, address and password have no field: they go in `note` and stay the human's |
| Navigate | The shortest honest route to the keys page, and what differs by account type (Individual vs Organization, region, plan)? | steps, `{scope:NAME}` for a choice the user makes |
| Create | Is there a dialog? Name field? Permissions or expiry boxes? Does one click mint with no dialog? Is a bot check holding back Submit (it clears on its own, wait; the runner waits up to 60 s)? | `fill {label}`, `checkPerms`, the one `mints` click |
| Read | Shown once in a dialog, behind an eye/Show button, only on the clipboard, returned by a response? | `readKey` (`reveal`, `from: "response"`, `existing`); `capturePrompt` goes on the mints *click* |
| Check | Which cheap authenticated GET proves the key (200 vs 401)? Which header? | `check` |
| Revoke | Row identity: the site's key id, a masked display, our label plus key suffix, or (only when the site shows no mask) our label alone via `rowText`? Menu or direct button? Confirm dialog, a name to type (`confirmType`), a native confirm or a confirm page (`mode: "page"`)? Are columns hidden at narrow widths? One key per user (`oneKey`)? | `revoke` block, `rowText`, `confirmType`, `nativeConfirm`. The rules are CLAUDE.md's "Revoke" section, not this table |
| Layers | Cookie banner, promo modal, in-page dialog, iframe, popup window, native dialog over anything above? | nothing to write: both engines handle them. A failed step carries the layer report (`errorInfo.layers`; `pw_canary` prints it in `[...]`) saying what stood in the way |

Also check whether a control that is *there* is disabled or inert (cursor on a new account: found, visible, not covered, click timed out). A first-time gate is the usual cause.

Use the engines' own reports instead of guessing: `keystand look` / `snapshot`, `rows`, the `errorInfo.layers`
sentence on a failed step, `keystand info <site>` (the brief), `keystand recipe playwright <site>` (what the
Playwright runner will do).

**Any time you sign up, capture what the person signing up is agreeing to and has to give.** A sign-up is often one
shot, so get it the first time: agreement text and links, checkboxes (and whether pre-ticked), Google scopes, required
fields and questions, and how the account can be deleted (button, email address, or no way found). `deno task learn-muse`
records most of it; `deno task recipe-phases --terms <site> <recording.jsonl>` writes the terms into the recipe and
`keystand terms <site>` shows them.

**Never delete a test account if the site says that email can't sign up again** (Firecrawl: "After deletion, you can't
create a new account with this email"). Read the delete warning before confirming, here and in anything you tell another
agent (Muse) to do. If it says that, stop, leave the account, and record the wording: it is worth showing users.

## 2. Borrow before inventing (general over specific)

1. Find the nearest existing recipes: `grep -l` the dashboard vendor or flow in `recipes/*.json` (Clerk, WorkOS,
   Stytch, Auth0 sign-in pages; the same "API Keys → Create → name → copy" shape; the same table component).
   `keystand recipe list`, `keystand recipe show <similar>`.
2. Start from the closest one and change only what this site differs on. Reuse its alternatives lists, `optional`
   setup steps, `revoke` shape and `nativeConfirm` wording.
   Concrete searches: `grep -l '"optional": true' recipes/*.json` (onboarding precedents);
   `grep -l 'clerk\|/sign-in' recipes/*.json` (same auth vendor, via `loginPatterns`);
   `grep -l '"rowText"\|"mode": "page"\|"confirmType"' recipes/*.json` (revoke shapes); then `keystand recipe show`
   on each hit and `keystand recipe playwright <site>` (what the Playwright runner will do).
   Borrowing is for *writing* a recipe. At run time Keystand never falls back to another recipe.
3. Prefer **general wording over a positional or generated selector**: `text` with up to 8 alternatives
   (`["Create API key","New key","Create secret key"]`), `textRe` anchored, accessible names first. Never a UI
   library's generated id or a row position (revoke identity: CLAUDE.md "Revoke").
4. If three recipes solve the same screen three ways, the engine or classifier should learn that screen
   (`urlKind` + `tests/fixtures/page-kinds.json`, the layers module, `doStep`), and the recipes get simpler. A
   recipe that needs a trick the engine could do for everyone is a bug report on the engine.

## 3. Write it flexibly

- Whenever you watch a new sign-up, keep what it asked the person to agree to: `deno task recipe-phases --terms <site>
  <learn-muse recording.jsonl>` (`keystand terms <site>` shows it). Never write terms from docs or memory.
- Write it **in phases**: `recipes/phases/<site>.json` with `signUp`, `signIn`, `onboarding`, `create`, `revoke`,
  `deleteAccount` (`docs/recipes.md`, "Writing a recipe in phases"), then `deno task recipe-phases`. Onboarding is
  different on every site: one line in `signUp.screens` per screen seen, one `onboarding` step per screen to clear.
  Always look for the delete-account page too and write it into `deleteAccount` (or `not-offered`, with where you looked).
  **Deleting is not always reversible.** Postman lets the same Google account sign up again at once; Firecrawl never lets
  it back. Read the site's `deleteAccount` note first, and don't delete a test account on a site where signing up again
  hasn't been shown to work unless the human says that account can be lost.
- Every control that could be worded two ways gets alternatives. Every first-time screen gets an `optional: true`
  step, never on or after the mint.
- Anything the user chooses is a `{scope:NAME}` or `{scope:NAME|Default}`, not a hardcoded branch.
- State what differs per account type in `note` ("Individual vs Organization: choose X") and, if the recipe can't
  express it, say so plainly in `verified.notes`; do not hide it in a fragile selector.
- Revoke is half the recipe: choose the strongest row identity the page allows, record it at creation (`learn mint`
  reports `revokeRow`), and test at a narrow window width too (hidden columns broke Groq's pin).
- The mint is never retried; a step that can run twice must be safe twice.
- When the create button is in a dialog, pin the `mints` click to that dialog's own submit button. "Create" alone also
  matches the button behind the dialog (Honeycomb) and an onboarding wizard's "Create account" (AgentMail).
- Revoke a key *after it has been used* (run `check` first): some sites then ask for its name typed (AgentMail).
- Not expressible yet (conditionals on a recognised screen, per-variant branches, a wait for a bot check)? Do not
  fake it with a brittle step. Write what you saw into `note`, make the nearest safe recipe, and add it to the
  engine backlog (`docs/roadmap.md`) with the screen's description (counts and words, no page text).

## 4. Prove it on a fresh account, in both engines, side by side

Same conditions for both: **one engine per Chrome profile** (they must not share a profile), on the same sites.
Profile names and the test machine are in `CLAUDE.local.md`, never in this file. Known gap: the Playwright sign-in
uses the built-in default policy (`sign_up` and `accept_terms` on), not the user's settings (`tools/pw_get.ts`
passes no `policy`), so the two engines are not yet under the same sign-in rules; say so in `verified.notes`.

1. Replay without minting first: `keystand recipe test <site>` (extension) and, for Playwright, `deno task pw-canary
   --extension <site>` on an already signed-in profile (it never signs in; `--profile` is the Chrome profile *folder*,
   `--chrome-dir` the user-data folder). To include sign-in, use `deno task pw-get <site> --extension --profile
   <email>` without `--yes`. Compare status, step reached and seconds.
2. Then, only with the human's approval to mint (or `mint_approval trusted`): `keystand get <site> --new` with a
   label `ks-test-<site>-<n>`, then `get` again (must reuse), `check`, `revoke <id> --yes`, with `keystand check <id>`
   before and after (the agent never sees the key, so never call the site's API with it). Page-mode revokes are not built for Playwright yet.
3. A sign-in stop is final: report it, never retry in a loop, never press through it. If a run needs the human
   (sign-in, bot check), say exactly which step and wait.
4. Record in `verified`: `level` as actually seen (`canary`, `minted`, `key` = sign in + create + delete the key, `start-to-revoke` = the same from sign-up, `lifecycle` = sign-up through account deletion), `at`, and in `notes` whether
   the run **started from a new account**, which route signed in, and which onboarding screens appeared.

## Not expressible in a recipe today (say so, don't fake it)

An `optional` `goto` or `select`; a branch on which screen appeared; a wait step in v1 (the Playwright plan has one,
v1 recipes don't); fill values beyond `{label}`, `{date}` or a short literal (an org or project name a form wants);
a sign-in route order or a magic-link field; answers to questions about the person. Write what you saw in `note`,
keep the nearest safe recipe, and add the gap to `docs/roadmap.md`.

## 5. Every failure becomes a fix

For a failed step: take the screenshot or the layer report, the addresses visited and the stop reason; classify
the cause as **recipe** (wording, optional step, start URL, revoke identity), **engine** (a layer, a hidden column,
a wait), or **classifier** (a page misread, add it to `tests/fixtures/page-kinds.json`); fix at the right level with
a regression test; rerun the same site until it passes in both engines. Do not note a failure and move on.

## 6. Publish

Recipes live in `keystandhq/keystand-recipes` (the `recipes/` clone). Edit there, run `keystand recipe convert` and
`keystand recipe lint`, `deno task pii`, commit and push in `recipes/`, then `deno task recipes update` here and
commit the lock. Never leave unverified edits in the clone: they make `recipes_lock_test` fail and are not shared.
Do not push or release without the maintainer's yes.

## Checklist before calling a recipe done

- [ ] Walked from a new account; start URL works for one
- [ ] Sign-in route named (SSO first), sign-up and terms behaviour noted
- [ ] Every domain is in `sites/registry.json` (the domain ceiling drops others, and the key check with them)
- [ ] Every first-time screen is an `optional` step or a documented human question
- [ ] Create, read, check proven; `keystand check` valid before and dead after the revoke
- [ ] Revoke row identity is strong, tested at a narrow width, native/page confirm handled
- [ ] Passes in the Keystand extension **and** Playwright on separate profiles, or the difference is written down
- [ ] No key, email or personal data anywhere; lint and pii clean; `verified` says what was really seen
