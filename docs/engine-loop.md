# The engine loop: snapshot, screen classifier, reach loop

Written 2026-12-18 for 1.0.37. Playwright runner only (the Keystand extension is not changed). It comes from the
recipe-engine rethink: a recipe is an ordered script, a page is a state, and the screens before the keys page (a banner,
a survey, a welcome dialog) look the same on every site. They are the engine's work, not a recipe field.

There is no language model in any of this. Every decision is a pure function of a snapshot and is tested offline.

| File                           | What                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------- |
| `src/playwright/snapshot.ts`   | one compact, named view of a page; its line form; the diff of two looks          |
| `src/playwright/screen.ts`     | the classifier: 21 fixed screen kinds, a confidence, the rule's name             |
| `src/playwright/reach.ts`      | the policy table, the never-pressed words, the generic answers, the bounded loop |
| `src/playwright/reach_page.ts` | the loop's hands on a real page (find the control again, press it once)          |
| `src/playwright/loop.ts`       | the first classifier (kept for comparison) and the shadow report                 |
| `src/core/engineloop.ts`       | the `engine_loop` setting                                                        |
| `tests/fixtures/screens/`      | words-only synthetic screens, one file per kind (92 tuned, 63 written blind)     |

## The snapshot

`takeSnapshot(page)` gives a `Snap` or null. Two sources, one shape:

- **aria**: `page.ariaSnapshotJSON({ mode: "ai" })` (playwright-core 1.66). Roles, accessible names, states, dialog,
  menu and iframe containment, and a ref per node. One small DOM look runs beside it for what the aria tree does not
  say: an input's kind (password, email, tel, one-time code, card), a CAPTCHA frame, and which controls sit in a cookie
  banner.
- **dom**: the DOM walk with `nameOf()` (`name_of.ts`). The fallback when the page object has no `ariaSnapshotJSON`,
  when it throws, or when it does not answer inside the budget. It does not look inside frames or closed shadow roots.

It is words only. The aria tree carries what was typed into a field, a password too: that is dropped while the tree is
read, and only `empty` or `filled` stays. Every name and text goes through `words()`: key-like strings become
`<masked>`, emails `<email>`, long digit runs `<digits>`. Caps: 120 controls, 10 headings, 14 short texts, 40 rows, 80
characters a name, 6000 characters as text.

The line form (`toLines`, `parseLines`; the fixtures are written in it):

```
heading "API keys"
text "You have no API keys yet."
row "prod <masked> Created Nov 2"
[3] checkbox "I agree to the Terms" unticked required
[7] button "Create key" disabled (dialog "Create API Key")
[9] button "Reject all" (banner)
```

States: `ticked` / `unticked`, `empty` / `filled`, `required`, `disabled`, `expanded`,
`type=password|email|tel|otp|card`, `group=N` (the radios of one question). Containers: `dialog`, `menu`, `iframe`,
`banner`.

`diffSnaps(a, b)` says what a press did: containers opened and closed, controls added, removed and toggled, and for
lists `new row` and `gone row`. `diffLines` prints it (`opened dialog "Create API Key"`, `new row "ks-a1b2 <masked>"`).

### What the Playwright Extension bridge allows

The runner reaches the user's Chrome with `chromium.connectOverCDP("extension://chrome/<profile>")`. The aria snapshot
is made by Playwright's own script in the page, over the same channel as `page.evaluate` and locators.

| Checked on                                                              | Result                                                                             |
| ----------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| a launched throwaway Chrome, core 1.66.0-alpha-2026-12-10               | `ariaSnapshotJSON` (ai) answers in 40 to 70 ms on a small page; `getByRef` presses |
| the same Chrome attached to over plain CDP (`connectOverCDP` to a port) | the same; a cross-origin iframe's controls are in the tree and its ref resolves    |
| the Playwright Extension bridge itself                                  | **not checked** (no run on a paired Chrome was allowed for this work)              |

So the bridge is unproven, not known to fail. If it refuses the aria snapshot, or is slow, the DOM walk answers and the
shadow line says `src=dom`: the next runs will show which source real pages get. Not usable through the bridge, and not
used: tracing, HAR, video and screenshots (they would write page content to disk), new contexts and launch options.

## The classifier

`classifyScreen(snap)` gives `{ kind, conf, rule }`. When a dialog is open the dialog is the screen. The order is the
safety rule: what is a person's, and what must not be touched, is named before anything the loop could act on.

| Kind                | What it is                                             | The loop                                                                                                                |
| ------------------- | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------- |
| `captcha`           | a CAPTCHA or bot check                                 | stops: a person's                                                                                                       |
| `payment`           | a card, a paid plan, credits to buy                    | stops: a person's                                                                                                       |
| `phone`             | a phone number or an SMS code                          | stops: a person's                                                                                                       |
| `passkey`           | a passkey, a security key, an authenticator code       | stops: a person's                                                                                                       |
| `key-shown-once`    | a new key is on show                                   | stops: nothing is pressed                                                                                               |
| `cookie-banner`     | a cookie or consent banner                             | declines or closes; never accepts                                                                                       |
| `account-picker`    | which account or organization                          | stops: a person's                                                                                                       |
| `wall`              | a waitlist, an application, a work-email wall          | stops: a person's                                                                                                       |
| `emailed-wait`      | a code or a link was emailed                           | stops: the mail reader's                                                                                                |
| `password-only`     | a password and no provider button                      | stops: a person's                                                                                                       |
| `sign-in-chooser`   | provider buttons and/or an email field                 | stops: the sign-in routine's (see below)                                                                                |
| `error`             | an error page, a rate limit                            | stops                                                                                                                   |
| `create-key-dialog` | the form that makes a key                              | stops: reached                                                                                                          |
| `person-question`   | real personal data: a birth date, an address, a phone  | stops: a person's                                                                                                       |
| `terms`             | a required terms box, an 18+ box, a lone accept button | ticks or presses, with `sign_up` and `accept_terms`; an 18+ box only with the person's own age statement, else it stops |
| `create-org`        | name a workspace, organization, project                | Skip if offered; else its own blank start or a prefilled Continue (`sign_up`); else stops                               |
| `survey`            | an onboarding question with choices                    | one generic answer, then the way on                                                                                     |
| `blocked-by-cover`  | another dialog over the page                           | closes it by a close word                                                                                               |
| `keys-page`         | the goal                                               | stops: reached                                                                                                          |
| `welcome`           | only a way on (Skip, Continue)                         | Skip, else Continue                                                                                                     |
| `unknown`           | none of those                                          | goes to the recipe's keys page, twice at most                                                                           |

### Measured

`deno test -A tests/deno/screen_test.ts` prints the confusion summary. How the numbers were made:

- **Tuned set** (`tests/fixtures/screens/*.json`, 92 screens, at least 4 a kind): written with the classifier, from the
  page listings in the run logs (Gladia, Kernel, Valyu, Weaviate, Bytez, Reducto) and the routing table. 92 of 92. This
  number only says the rules are consistent with the cases they were written for.
- **Blind set** (`tests/fixtures/screens/holdout/*.json`, 63 screens, 3 a kind): written by a separate agent that was
  given the kind definitions and the line grammar and was told not to read the classifier. **First run, classifier
  frozen: 60 of 63 (95.2%).** The three misses (a key dialog with no "shown once" words read as a cover; a keys page
  with a search box read as the create form; an open role dropdown read as a person's question) were then fixed, so the
  set now reads 63 of 63 and is no longer blind.

Both sets are synthetic. Nothing here was measured on a live site: that is what the shadow report is for.

Which box or button counts as terms, which is an optional consent that stays off (marketing, data sharing, cookies) and
which is the person's (a robot check, real personal data) is decided by one rule set, `src/core/consent.ts`, shared with
the Muse guide (decided 2026-12-18; corpus of real screens in `tests/fixtures/consent/corpus.json`). A code box typed
`tel` on an emailed-code screen is a code box; a phone field stops the run only when the page requires it; a field
merely labelled "Work email" is not a wall. A company, country or industry choice is a survey question like any other.
When a screen the loop went on from says a card-free trial started, the run carries the `trial` notice.

## The reach loop

`runReach(io, ctx)`: snapshot, classify, one move from the policy table (`POLICY` in `reach.ts`), snapshot again.

- **Bounded.** 12 moves at most (`MAX_MOVES`; asking for more gives 12). The screen must change after a move. The same
  move on the same screen a second time ends it. A screen named with a confidence under 0.6 gets no move.
- **Reversible moves only**: decline a banner, close a cover, tick a required terms box, one generic answer, open a
  question's dropdown, Skip, Continue, go to the recipe's own keys page.
- **Never pressed** (`NEVER_PRESS`, checked on every move by `allowed`): create, generate, new key, anything naming a
  key, secret or token; delete, remove, revoke, regenerate, rotate, roll, reset; pay, buy, upgrade, subscribe, trial,
  card, billing; invite, join, import, connect, deploy, publish, send; sign out; accept, allow, authorize, "... all".
- **Nothing is typed.** There is no fill move: no password, no code, no name, no guess.
- **Stops for a person** on `captcha`, `phone`, `payment`, `passkey`, `password-only`, `person-question`, `wall`,
  `account-picker`. In a run this is `needs_human` with `human: screen-<kind>`.
- **A covered press** goes to the covered-control resolver (`src/playwright/cover.ts`) before the loop gives up: when
  the press could not be made, the resolver says what covers the control and clears it by its own safe means (a banner's
  decline, a promo's close, a chat widget's close, Escape for a menu, a scroll), then the control is tried once more: it
  is pressed once at most. A banner that only offers accept ends the run for a person as `banner-accept-only`; anything
  else the resolver refuses ends the loop with `press-failed`.
- **Own domains only.** Off the recipe's domains nothing is done.
- **Sign-in is not the loop's.** A `sign-in-chooser` ends the loop with `sign-in` and the runner's own sign-in routine
  takes it (`tools/pw_signin.ts`: the profile's own account, basic consent, never a raw move on a provider's page). The
  policy table can press the site's provider button by name (`providerPress`, the recipe's provider order, `sign_in` and
  `sign_up` as gates), and that is tested, but the runner does not turn it on.

### The generic answers (maintainer decision 2026-12-18)

Skip where the page lets you. Else one answer, never the person's own:

| Question                                   | Answer, first that is offered                                   |
| ------------------------------------------ | --------------------------------------------------------------- |
| how did you hear about us                  | Other; a search engine; "somewhere else"; the first option      |
| use case, goals, interests, what you build | a personal project; Other; just exploring; **the first option** |
| role                                       | Developer; Independent; Other; Engineer; else the first option  |
| team size                                  | Just me; Independent or Solo; else the first option             |
| experience, an opinion                     | Other or the neutral one; else the middle option                |
| anything else not about the person         | not sure / just exploring; Other; the first option              |
| the person (company, industry, age, phone) | never: the person's                                             |

Never a marketing or contact box, never an age, never an option whose words are on the never-pressed list.

## The setting

`engine_loop` in `~/.keystand/config.json` (a hand edit; no command sets it; a bad value reads as `off`).

- `off`: nothing.
- `shadow` (default): the report, where `~/.keystand/devlog.jsonl` exists, **and the recovery** (since 1.0.38, with or
  without a dev log).
- `on`: the recovery has the loop's whole policy table, and the loop also runs before step 0 of a plain recipe.

### The recovery (1.0.38)

On real 1.0.37 runs the shadow report named the screen and the move while the run still failed with "the control was
there but could not be pressed (covered by an overlay)". So the loop now acts where a recipe's step is stuck:

1. **A step before the create click** (click, fill, hover, select, wait) that failed with `target not found`, `covered`,
   `could not be pressed`, `did not appear` or `element never appeared`: the loop makes its moves, then the **same step
   runs once more** and the recipe goes on. Once per step. If the loop made no move, the step's own failure stands.
2. **The create button, seen to be covered before anything is pressed on it.** This is a look, not a press: the
   covered-control resolver goes first, what it leaves goes to the loop, once. Then the create press happens once, as
   always. Once the create click was tried, nothing here runs again: a failure at or after it is never recovered.

Never once an emailed code is in play, never off the recipe's domains, never in a revoke.

In `shadow` the recovery has its own table (`RECOVER_ACTS`), 8 moves a recovery, 12 a run. It follows the maintainer's
decision of 2026-12-18 ([invariants](invariants.md), "What a sign-up asks": an ease of use tool that accepts terms, says
18+ and gives generic answers to survey questions), and every consent decision is `src/core/consent.ts`'s:

| Screen                                                                                   | The recovery                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| cookie banner                                                                            | decline only; one that only offers accept ends the run as `banner-accept-only`                                                                                                                                                                                    |
| first-run, welcome, promo cover                                                          | close or skip by a plain word (`PLAIN_AWAY`), else the screen's own Continue / Next / Get started; never Cancel, never a form's Save or Submit; not closed over the person's own details                                                                          |
| required terms box                                                                       | ticked with `sign_up` and `accept_terms`, then that form's own Continue                                                                                                                                                                                           |
| "I am 18 or over" box                                                                    | ticked only when the person's own consent has the statement (`age_confirmed` in the job policy; not a setting) and both settings are on; never a birth date, an "under 18" or a parent's consent; without it the run stops there, before the terms box is touched |
| marketing, research, data, remember-me boxes                                             | never ticked                                                                                                                                                                                                                                                      |
| onboarding or survey question                                                            | Skip if offered; else one generic answer (below), then the screen's own Continue                                                                                                                                                                                  |
| the person's own details (a field to type in: name, company, phone, birth date, address) | nothing: the loop types nothing                                                                                                                                                                                                                                   |
| CAPTCHA, phone, card, passkey, password, emailed code                                    | nothing: the step's own failure stands (in `on` the run ends for a person, naming the kind)                                                                                                                                                                       |
| an unknown page                                                                          | the recipe's keys page, only while the recipe has pressed nothing (in `on`: always)                                                                                                                                                                               |

Never a create, delete, pay or accept-all control, in any mode.

A dialog's own close control that cannot be pressed (after the covered-control resolver had its turn) gets one Escape
instead: the same request to the same dialog; if the screen does not change the loop ends. A press that could not be
made is recorded with one fixed word (`why=gone`, `changed`, `not-pressable`, `cover-has-form`, `cover-no-control`,
`cover-still-covered`, `off-domain`, `other`), never the control's name.

`on` adds: going to the recipe's keys page from an unknown page, the stop that names a person's screen, and the loop
before step 0 of a plain recipe (`plainReach`: steps before the create click are only goto, wait, plain click and fill,
none optional; 83 of 118 recipes when measured at 1.0.37's lock).

The run's log gets a `reach` line each time (`fallback: 1 moves, ended reached-keys-page`), and the dev log an
`engine-reach` record. The setting approves nothing: the create click still needs its approval, a terms box still needs
`sign_up` and `accept_terms`.

- `shadow` (default): report only, and only where `~/.keystand/devlog.jsonl` exists.
- `on`: the loop also acts, in three places and never at or after the create click:
  1. **Before step 0, for a plain recipe** (`plainReach`): one whose steps before the create click are only goto, wait,
     plain click and fill, none optional. 83 of the 118 recipes at the locked commit. A recipe that carries its own
     optional steps for first-run screens keeps them and does not get this.
  2. **As a recovery, once per step**: a plain click before the create click that failed with `click target not found`,
     `covered` or `could not be pressed`. The loop makes its moves, then the same step runs once more and the recipe
     goes on. If the loop made no move, the step's own failure stands. Never the create click, never after it, never
     once an emailed code is in play.

  3. **As the finisher of a sign-up** (`src/playwright/signup_reach.ts`, added 2026-12-18 after six near-passes): the
     sign-in routine stopped on a page of the site's own with one of its soft reasons (`no-route`, `sso-no-effect`,
     `signup-form`, `too-many-steps`, `no-submit`, `terms-not-signup`), and the welcome answers and the "Complete
     signup" page had nothing for it. The loop gets that page, at most twice a run, 12 moves each: a required terms box
     is ticked and the page's one Continue pressed (`terms-ticked`), a sign-up's own submit is pressed (`signup-submit`:
     "Complete sign up"), a survey gets its generic answer. A terms tick, the Continue after it and a sign-up submit all
     need `sign_up` AND `accept_terms`, and are written to the run's steps as `site -> terms/clicked`, so the terms
     record and the account outcome read them. Never after a stop that is a person's (captcha, passkey, phone, password,
     consent), never on a provider's page, nothing typed. Then the recipe runs again.

  One budget of 12 moves covers places 1 and 2. The run's log gets a `reach` line each time
  (`start: 1 moves, ended
  reached-keys-page`), and the dev log an `engine-reach` record.

The setting approves nothing: the create click still needs its approval, a terms box still needs `sign_up` and
`accept_terms`.

**Railway, 2026-12-19 (one read-only look, stopped before create).** The layer over its tokens page that the loop
"closed" with no change is not a tour: it is a terms dialog with two buttons, Dismiss and "Agree and continue", and
Dismiss does not close it. The consent rules now count Dismiss with Close and Cancel as no other way on
(`src/core/consent.ts`), so the screen reads as `terms` and its accept button is pressed only with `sign_up` and
`accept_terms`; without them nothing is pressed. Proven on a stand-in page; not rerun on Railway.

### A control that is there but cannot be pressed (the press why)

The most common failure on real runs after 1.0.38 was "the control was there but could not be pressed (locator.click:
Timeout 15000ms exceeded)". Playwright waits for a control to be visible, stable, enabled and to take the pointer at its
centre, and says only "timeout" when one of those never holds. `src/playwright/press_why.ts` looks at the control once
and names the reason in one fixed word, checked in Playwright's own order:

| Word             | What it means                                                        | What is done (any step but the create click)                                                                                                   |
| ---------------- | -------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `not-attached`   | the element left the page                                            | a plain click looks the control up once more: drawn anew it is pressed once; gone, an `optional` step is skipped and any other fails as before |
| `hidden`         | no box, or not drawn                                                 | the real control it belongs to is pressed, if there is exactly one                                                                             |
| `disabled`       | disabled, `aria-disabled`, or in a disabled fieldset                 | wait up to 5 s; then the loop may tick the one required terms or 18+ box its form waits on                                                     |
| `unstable`       | it moves or resizes                                                  | wait 1.2 s, press again                                                                                                                        |
| `pointer-events` | the page made it inert (a drawn face over the real control)          | the real control is pressed: the label's control, the button around it, or the control under it                                                |
| `offscreen`      | its centre is outside the window or clipped by a scrolling container | scroll it into view, press again                                                                                                               |
| `covered`        | something else takes the pointer at its centre                       | the cover resolver (`cover.ts`); if that clears nothing, hover (a menu that shows under the pointer)                                           |
| `none`           | nothing stands in the way now                                        | press again                                                                                                                                    |

The order is fixed and bounded: the first press gets 8 s, then at most four rounds of "name the reason, do its one
thing, press again" (about 15 s more), then **one scripted click** (`dispatchEvent("click")`, an ordinary untrusted
event, not trusted input) on the control itself. The scripted click is made only when the control is drawn, enabled,
attached and takes the pointer, and what is on it is a plain neighbour in the page: never under a banner, a dialog, a
frame or any layer laid over the page, never on a control the page made inert or disabled, never in a rotate run, never
a double click, and never a control with delete-like words (`refuseDestructive` runs before it, and before the real
control behind a face is pressed).

**The create click gets none of this.** It is pressed once. What can be done for it is done by looking, before the
press: a cover is cleared (as before), a create button out of view is scrolled to, and a create button that is greyed
gets the same one tick of a required terms box (Asana's "Create token" is greyed until its API terms box is ticked). The
tick is the loop's own `tick` move with its two settings (`sign_up`, `accept_terms`) and the consent rules
(`src/core/consent.ts`); a marketing box is never ticked, a button is never pressed, a person's screen (CAPTCHA, card,
code) is left alone. Once the create press was tried, nothing more is pressed: the failure names the reason.

A greyed control at a click step is still waited for up to 180 s as before (Weaviate's "+ New key"); the tick is tried
once, after 5 s.

The failure reads `step N: the control was there but could not be pressed (<word>)` (or `covered by a <layer>` as
before). Each press that needed help adds one line to the run's `pressWhy`, written to the dev log as action
`press-why`: `step=6 why=disabled tried=wait+tick end=unblocked`,
`step=1 why=covered tried=cover+hover+scripted
end=pressed`, `step=2 why=unstable tried=none end=failed mint=1`. Fixed
words and numbers only.

Not covered: a control inside a closed menu is not "found" at all (the runner finds only visible controls), so it still
fails as `click target not found` and goes to the recovery above. Proven on stand-in pages only
(`tests/deno/pw_press_why_test.ts`), not yet on a real site.

### A target that is not there

Added 2026-12-19 on branch `target-not-found`. On new accounts the most common failure of a learned recipe was
`step N: click target not found` with no key made. The recovery above did run on every one of them (1.0.38 to 1.0.42)
and made **no move**. What the dev log and the Muse listings say the page showed:

| Site (step)       | What was on the page                                                                                                                         | Why the loop made no move                                                |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| asana (0)         | the new account's setup: "Let's create your first project" (a name box, a greyed Continue, "Start with blank project", Back; 7 controls)     | `create-org`: Skip only, and there is none                               |
| valyu (11, and 0) | the setup's "Read and accept": "SCROLL TO BOTTOM", a terms box greyed until then, a greyed "Finish setup"                                    | read as `blocked-by-cover` at 0.6; "Finish setup" was not a terms way on |
| linkup (9)        | 89 to 92 controls read as `sign-in-chooser`; Muse saw "Welcome aboard" there (organization name, two dropdowns, Submit). Not known for sure. | `sign-in` is the sign-in routine's                                       |
| cursor (1)        | the create form, open (`create-key-dialog`, 24 controls); the recipe's own choice in it is not offered                                       | reached: nothing to do (a recipe matter)                                 |
| appwrite (0)      | an error heading inside the console (113 controls): the recipe's address has no keys page for a new account                                  | `error` (a recipe matter)                                                |
| baseten (0)       | "we need more information to approve your account" (5 controls)                                                                              | `wall`: a person's                                                       |

What changed, all before the create click and with nothing typed:

- **The recovery's table.** `create-org` with no Skip: the screen's own start that needs no name ("Start with blank
  project"), or its Continue when every name box is already filled by the site; only with `sign_up`; never Save, never a
  create button. `terms`: a box greyed until the agreement is scrolled gets the page's own "scroll to bottom" button,
  then the tick and the way on as before ("Finish setup" and "Complete setup" are ways on now), behind `sign_up` and
  `accept_terms`. `welcome`: a setup's last button named after the site ("Go to Asana" on app.asana.com) is a way on.
- **Back to the keys page.** A default-mode recovery may go to the recipe's own keys page from a page it does not know,
  only while the recipe itself has pressed or typed nothing yet (`gotoKeys`): a new account's setup ends somewhere else.
  Once a step of the recipe did something, a recovery goes nowhere.
- **The same control under other words** (`src/playwright/alt_target.ts`, pure; `pressAlt` in `run.ts`). When a plain
  click's target is still not there after the loop, one more look:

  | Rule             | When                                                                                                             | Done             |
  | ---------------- | ---------------------------------------------------------------------------------------------------------------- | ---------------- |
  | `same-words`     | one control whose name is the recipe's words but for case, punctuation, a plus sign or a plural                  | pressed once     |
  | `create-synonym` | the step opens the create form; the page is the keys page (0.8 or more), no form on it; one create-a-key control | pressed once     |
  | `create-bare`    | the same, and the only candidate is a bare Create, Generate, New or Add                                          | pressed once     |
  | `keys-nav`       | the step goes to the keys page; one link, tab or button names keys, tokens, secrets or credentials               | pressed once     |
  | `form-open`      | the step opens the create form and the form is already showing                                                   | the step is done |
  | `already-there`  | the step goes to the keys page and this is it                                                                    | the step is done |

  Two that fit is none (one with the recipe's own noun wins). Never: delete, remove, revoke, regenerate, rotate, roll,
  reset, expire; money, people, accepting, a workspace; a disabled control; a banner's; anything on a person's screen, a
  sign-in screen or a screen showing a key. In the form that makes a key no create-like button is ever a stand-in, so
  the create button is pressed by the create step alone. A home page that is "keys" only by its quick-start button
  (0.65) gets no press. After a `create-synonym` or `create-bare` press the page is looked at once: a key on show means
  that button made it, and the run ends as `create-pressed` (the same answer as a stop after the create click: no
  retry). The dev log's `press-why` gets `step=N why=not-found alt=<rule|none>`.

Proven on stand-in pages only (`tests/deno/alt_target_test.ts`, `reach_test.ts`, five tests named "target not found" in
`pw_reach_test.ts`). Not run on any real site: no site counts as working because of it.

### 1.0.43 on a first visit (2026-12-19, branch `tnf2`)

Three first-visit runs on the released 1.0.43, then one read-only look at each page on the same profile:

| Site   | What the page showed                                                                                                                                                                                  | What changed                                                                                                                                                               |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| valyu  | after its setup, a dialog "A one-time offer" over the keys page: "See plans" and "Try it free first", no close control; the page under it is inert                                                    | an offer's own "no" (`OFFER_AWAY`: try it free first, continue with free, hide offer, not interested...) closes a cover; "See plans" is never pressed                      |
| linkup | the run was on the site's documentation (89 controls, read as `sign-in-chooser`): an optional step's "Other" had matched part of a longer link on the home page, which opened the docs in another tab | an optional step's words as a mere part of a longer link are not its control (`aboutLabel` in `run.ts`); a step that is not optional matches as before                     |
| asana  | the create click worked; the recipe's reveal ("View details") is the new row's button under the dialog that shows the token, so its press timed out and ended the run                                 | after the create click a reveal that is covered is not pressed, and one that cannot be pressed no longer ends the run: the page and the create click's own answer are read |

Not checked: whether Asana's token is then read whole (it may hold characters the page reader splits on). Stand-in pages
only (three tests named "first visit" in `pw_reach_test.ts`).

### Sign-in routes, a passed keys page, a survey with no move (2026-12-19, branch `signin-classes`)

Runs of the released 1.0.43 on fresh profiles (two machines), no key made in any of them. What could be learned: the dev
log's fixed words, and a dry look at each site's signed-out sign-in page with the routine's own `signInPage` and every
click turned off (a throwaway Chrome, no account, nothing pressed). What a new account sees after the provider could not
be looked at.

| Site                                            | What the page offers (signed out)                                                         | What the routine did                                                                                    |
| ----------------------------------------------- | ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| replicate                                       | one link, "Sign in with GitHub"; the recipe names no provider                             | `no-route`: the Playwright path tried Google only                                                       |
| betterstack                                     | an email box, "Send me a magic link", a password, enterprise SSO; no provider             | `no-route`; the mail route was closed (`magic_links` off)                                               |
| turso, openai, deepseek, cal, maptiler, doppler | a Google button (an icon with an alt, a bare "Google", a `role=button` div, below a form) | the button IS found and would be pressed: these runs stopped after the provider, on a page not seen yet |
| gitlab, emailoctopus                            | (the throwaway Chrome was held at Cloudflare's "Performing security verification")        | that page read as `no-route`; earlier runs: GitLab ends at its phone or card identity check             |

What changed:

- **Providers.** A recipe that names no provider now gets Google first, then GitHub and Microsoft, as the extension's
  `signInProviders` always did (`providersFor`, `tools/pw_signin.ts`). Only Google counts as the recipe's there, so a
  press of another one needs `sign_up` (the routine's own rule for a provider the recipe does not list). The person's
  `sso_providers` now reaches the Playwright runner and narrows the list. One press, no second provider after a first.
- **Truer stops.** A page whose only way in is the visitor's email, with the mail route closed, ends `policy` (the
  recipe names the sender) or `email-code-unconfigured`, not `no-route`. A bot-check page that stands in for the sign-in
  page is looked at again for about 25 s, nothing pressed, and then ends `captcha`.
- **The routine's steps in the dev log.** One `signin-steps` record per run whose routine ran:
  `end=<reason> n=<count>
  steps=site.sso.clicked,google.chooser.clicked,...` (`signinDetail`,
  `src/playwright/loop_log.ts`). Fixed words only: no address ("signed in at <host/path>" is `signed-in`), no answer, no
  page text. This is what was missing to say why turso, openai, deepseek, cal and maptiler stopped.
- **A provider press with "no effect"** (`sso-no-effect`: Apify on the slower Mac, 1.0.44, twice, 277 s and 291 s;
  DeepSeek). Signed out, both pages show one Google button of the site's own (a `button`, a `div`), found and pressed;
  neither draws Google's own button frame. Both sites open Google from script. What the runner did: it looked for the
  provider's window once, 2.5 s after the press, and never again, so a window that showed Google later than that (it
  opens blank or on the site's redirect page first) was not followed; the routine then pressed again with a real click
  and ended `sso-no-effect` with Google waiting in its own window. Now a window that appeared after our press is looked
  for on every look and followed when it shows the provider; while one is open and not there yet, nothing is pressed a
  second time; pages open before the press and the mail readers' tabs are never taken for it. The press is watched as in
  the extension (`popupWatch`: counts of the page's `window.open` calls and of those answered null, no argument): a
  blocked one that the real click does not get past ends `popup-blocked`, which names `sso_popups`. Google's own
  rendered button (a frame from accounts.google.com/gsi/button, which the page cannot press) gets one real click when it
  is the only one and nothing else is a route, by the settings of the site's own Google button; nothing inside the frame
  is read. That this is what happened on Apify is a reading of the code against two timings, not something seen: the
  1.0.44 runs logged no sign-in steps.
- **A control the page holds** (`could not be pressed (pointer-events)`: Magic Hour step 6 and AI21 step 0, 1.0.44, the
  person's own learned recipes). `pointer-events: none` is inherited, so the control's own style does not say who set
  it, and the runner treated every case as a decoration: four tries at "the real control it belongs to", no wait of its
  own. `heldByInPage` (`press_why.ts`) now says who: `self` (the control or a part of its own button: the decoration
  case, as before), `page` (a wrapper, or `inert`: the page holds that part while it loads or animates) or `dialog` (a
  dialog is open that the control is not in). A page-held control is waited for up to 20 s and pressed only once the
  page lets go (`tried=wait-held`); behind a dialog nothing is pressed and there is no wait (`tried=held-dialog`), and
  the error says which. Never a scripted click on a held control (unchanged). Magic Hour's screen read as a sign-in
  chooser at 0.85 when its step failed, so that one was most likely the page behind a sign-in dialog, which this change
  only names; AI21's screen was not recognised.
- **A leading step on the keys page** (`nav-passed`, `alt_target.ts`; Doppler: the reader said keys page at 0.95, the
  recipe's second click, a tab on the way, was not there, and the get ended). A plain click among the recipe's leading
  clicks (`leadClick`: before any fill, select or create, and never the last of them, which opens the form) whose
  control is not there is passed over when the page is the keys page at 0.9 or more with no dialog up. Never a step
  whose words choose something for the key (a scope, a role, an expiry, anything with a digit), never a delete-like one,
  at most two a run. After a pass nothing is pressed under other words for the rest of the run (`exact`): the recipe's
  own opener and create step must be there as written.
- **Surveys.** A recovery skips only by a plain word; a skip under other words ("I'll do this later") used to end it and
  now the question gets its generic answer. Answers drawn as buttons: when the loop's answer is still showing, the
  screen changed and there is no way on, one more answer is given from the buttons not yet chosen (`answer-more`, at
  most three in all). A heading that asks for a birthday, an age or a home address over anything left to fill is
  `person-question`. A `no-safe-move` on a question screen says what was missing
  (`why=skip-not-plain | box-open |
  no-answer | no-way-on`). A run that ends there says "the site's sign-up questions
  are in the way (survey)" or "the site asks for your own details (person-question)" in place of "step 0: click target
  not found".
- **A key in hand comes back.** Synap, on both machines: the key was read 21 s into the run and the helper ended the run
  at 360 s ("still waiting in Chrome after 6 minutes"). Nothing in the log says what took the rest; after the read there
  are only the new key's check (asked again for up to 200 s while it answers 401) and the closing of the tabs. Both are
  bounded now: the check stops asking again when the run's 300 s are nearly used, and closing the tabs holds a result
  back 20 s at most.

Proven on stand-in pages and fake DOMs only (`alt_target_test.ts`, `reach_test.ts`, `pw_reach_test.ts`,
`pw_signin_test.ts`, `pw_tools_test.ts`, `tests/signin.test.js`, the screen fixtures). Not run on any real site: no site
counts as working because of it. Not known: what Figma's question screen showed (the loop made one move and ended
`no-safe-move`; the two survey changes are the two ways that can happen with a question drawn as buttons), and why
Doppler's tab was not there.

## The shadow report

For each recipe step of a normal run, where the dev log is on: one `engine-shadow` record with what the loop **would**
have done and what the recipe then **did**. Fixed words and counts only, never a name, an address or page text:

```
step=3 recipe=click screen=cookie-banner move=press n=7 kind=cookie-banner conf=90 would=decline src=aria did=ok agree=loop-extra
```

`screen`/`move` are the first classifier's (kept one release for comparison); `kind`/`conf`/`would` the new one's; `src`
is aria or dom; `did` is ok, skip (an optional step that was not there) or fail. `agree` is one of:

| Word              | The recipe's step | The loop                                  | Counts as |
| ----------------- | ----------------- | ----------------------------------------- | --------- |
| `both-goal`       | worked            | says the keys page or its form is reached | agree     |
| `same-target`     | worked            | would press the same control              | agree     |
| `both-idle`       | not there         | had nothing to do                         | agree     |
| `both-stop`       | failed            | names a screen that is a person's         | agree     |
| `both-stuck`      | failed            | had no move                               | agree     |
| `loop-extra`      | worked            | would have pressed something else         | disagree  |
| `loop-false-stop` | worked            | would have stopped for a person           | disagree  |
| `loop-missed`     | failed            | says the goal is reached                  | disagree  |
| `loop-would-help` | failed            | had a move                                | help      |
| `loop-blind`      | worked            | did not know the screen                   | blind     |
| `no-look`         | any               | off-domain, or not read in 300 ms         | no look   |

One `engine-shadow-run` record per run sums them: `steps=7 agree=5 disagree=1 help=0 blind=1 falsestop=0 nolook=0`. Over
the next 50 runs the numbers to watch are `falsestop` (must be 0 before `on` is trusted on a site), `disagree`, and
`nolook` with `src` (does the bridge give aria snapshots inside 300 ms).

## Not done, not proven

- No live site and no paired Chrome was touched. Everything above is fake pages in a throwaway Chrome and fixtures.
- The aria snapshot through the Playwright Extension bridge is unproven (see the table above).
- The recovery and `on` have never acted on a real site: the three screens it was built for (a first-run dialog over a
  tokens page, a terms dialog over a create button, an accept-only cookie banner) are stand-in pages shaped from the
  shadow report's words, not the sites' own pages. No site counts as working because of it.
- No network alarm during reach (a non-GET to a key or billing path), no `settle()` on quiet network: fixed short waits.
- `create-org` is never answered (no name is typed). A survey answer that opens a required text box ends the loop.
