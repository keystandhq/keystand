# Tabs, focus and visibility

How the extension finds, watches and shows the tab it works in. Decided 2026-12-08 after learning runs on fal, DeepInfra
and Hyperbolic were refused with `target is not visible to a human (opacity:0)` on controls a person could see.

## What went wrong (evidence)

Click lab, real Chromium with renderer backgrounding on (`labSuite(..., { backgrounding: true })`; Playwright turns it
off by default and keeps every page it attaches to "visible" through focus emulation, so the lab now starts that browser
itself and connects with `noDefaults`):

| Work tab                                        | `document.visibilityState` | requestAnimationFrame | CSS transition / Web Animation |
| ----------------------------------------------- | -------------------------- | --------------------- | ------------------------------ |
| active in its window                            | visible                    | runs                  | completes                      |
| another tab active in the same (visible) window | hidden                     | **never fires**       | completes                      |
| window minimised                                | hidden                     | **never fires**       | completes                      |

So a background tab in a visible window is enough. CSS transitions and the Web Animations API still finish, but anything
started from `requestAnimationFrame` never starts: framer-motion / Motion enter animations (`initial
{opacity: 0}`,
started from its frame loop), Headless UI transitions (class swap on the next frame), react-spring. The dialog or button
sits at opacity 0 for as long as the tab is hidden, and the visibility check (correctly) says a human can't see it. A
work tab becomes a background tab whenever the human clicks another tab in that window, a `get` job or another session
opens a tab there, or (8798 only, fixed here) a second named session navigated the same tab: the extension ignored the
session id and every named session shared one work tab.

## 1. Sensors

Per work tab the extension keeps an event log from `chrome.tabs.onActivated`, `onRemoved`, `onReplaced`, `onAttached`,
`onUpdated` (discarded, frozen) and `chrome.windows.onFocusChanged`, and reads a cheap in-page probe
(`document.visibilityState`, `document.hasFocus()`) when it answers. Every drive answer (`open`, `snapshot`, `look`,
`click`, `fill`, `learn mint`) carries a `tab` block, and `keystand session status` asks for it on its own:

```
tab: { session, active, window: {focused, state}, visibility, focused, discarded, frozen, loading, host,
       events: ["switched-away", "other-session", "moved-window", "replaced", "discarded", "shown", "restored",
                "popup-opened", "popup-adopted", "popup-closed", "popup-blocked"] }
```

Sign-in popups (2026-12-08, [agent-sign-in.md](agent-sign-in.md#popup-sign-in-2026-12-08)): while `keystand signin` (or
a get job's sign-in) watches a provider press, `chrome.tabs.onCreated` notes a tab whose `openerTabId` is the work tab;
the work tab's log gets `popup-opened` when the routine adopts it, `popup-adopted` when it takes over a provider popup
that was already open from the work tab (the human's own press), `popup-closed` when it is gone, and `popup-blocked`
when the page's `window.open` came back null. `keystand signin` answers carry the tab block. The popup itself is never a
work tab: no drive command reaches it, only the provider routine. A blocked popup stops the sign-in with
`signin: sso stopped (popup-blocked)`, a popup closed while the work tab is still a sign-in page with `popup-closed`.

Fixed fields and fixed event names only: no titles, no URLs (the host is already part of `open`'s answers), no page
text. Errors use fixed kinds:

| Kind                 | When                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------ |
| `tab-closed`         | the session's tab is gone (closed by the human, crashed); `keystand open <url>` starts a new one |
| `tab-navigated-away` | the tab is no longer on the session's domains (was `off-session`)                                |
| `tab-discarded`      | Chrome discarded the tab to save memory; `open` again                                            |
| `tab-hidden`         | the tab could not be shown (see 3) within the time limit; nothing was clicked or typed           |
| `wrong-tab`          | the stored tab belongs to a job or another session; nothing was done                             |

## 2. Ownership

- Every drive command resolves its tab by the session id the helper sends (`session.id`), never "the active tab". The
  default (unnamed) session keeps `nextTabId`; a named session has `nextTab:<id>`. Two named sessions in one window each
  have their own tab.
- Only `open` creates a tab. Any other command on a session whose tab is gone fails `tab-closed` (it used to make a
  blank tab and report "not on the site's domains").
- A tab Chrome replaces (prerender, `onReplaced`) is re-pointed to the new id. A tab dragged to another window keeps its
  id; the next action uses its new window.
- A tab owned by another session (or a get/revoke job) is never used: `wrong-tab`.

## 3. Focus policy

The page must be drawn for a click, fill, mint or key read to see what a person sees. Before any of those, if the page
reports `hidden`:

1. Make the tab the active tab of its own window (`tabs.update({active: true})`), and un-minimise the window. This
   doesn't take OS focus from another window or app.
2. Only if the page is still hidden (its window is covered or on another space), focus that Chrome window.
3. Wait (at most 3 s in all) for `visible`, then two animation frames. Still hidden: refuse with `tab-hidden`; nothing
   was clicked or typed.

After the action (and after a mint, after its key read) the human's previous tab is made active again, and the window
they had focused gets focus back, but only if our tab is still the active one (the human may have moved on themselves)
and the previous tab still exists. `open` still makes the tab active, as before: a person signing in needs to see it.
Read-only commands (`snapshot`, `look`, `rows`) never switch tabs; they report `visibility` in the `tab` block.

Not done: a dedicated Keystand window (a new window takes focus on macOS and is hidden as soon as another window covers
it, so it doesn't remove step 2) and tab groups (need the `tabGroups` permission for a title; a later store-listing
change).

## 4. Visibility check

A target is judged after the page settles, not at the first look:

1. The tab is shown (3).
2. If the target or an ancestor is at opacity 0 / visibility hidden: wait two frames, then for the running or pending
   finite animations on the target's ancestor chain (at most 2 s), then look again every 150 ms for up to 1.2 s (a
   frame-loop fade has no Animation object).
3. Still hidden: hover it (`hoverReveal`), then the page's own `:hover` rules (`hoverRuleReveals`), as before.
4. Still hidden: refused, `target is not visible to a human (opacity:0)`.

A decoy that is deliberately invisible (opacity 0 with no animation or transition toward visible and no hover rule)
stays at 0 through every step and is refused. Nothing is forced visible: animations are waited for, never finished
early, and no style is changed. This runs for drive `click` and `fill`, learn clicks and fills, and `learn mint`, in
that order after the mint gate.

## 6. Tab hygiene (2026-12-11)

Keystand must not leave tabs behind. Evidence: a recipe-collection run (many `session start` + drive runs, plus get runs
that failed) left dozens of tabs open in the human's own Chrome; the browser grew to ~11 GB and the Mac swapped. The
causes, all in `extension/background.js`:

- `session end` (and a session idling out at 30 min) only deleted the helper's record. The extension's work tab
  (`nextTab:<session>`) was never closed, and `closetabs` / `tidytabs` deliberately keep it.
- A get/mint run that **failed** kept its tab forever ("finish by hand"), with nothing to take it away later.
- Nothing swept tabs when a helper died or an agent crashed.

Rules now (tightened 2026-12-13: leftover tabs were still costing the human RAM and clutter):

1. **`session end` closes the session's work tab** and the sign-in popups it opened (`openerTabId`): the helper sends an
   `endsession` drive job (best effort, 10 s, none when no extension is connected); a session that idles out does the
   same. Tabs the human opened on the same site are never touched.
2. **A hard budget: Keystand owns at most `MAX_OWNED_TABS` (4) tabs at once** (work tabs plus failed-run tabs). Opening
   a new one over the budget closes the oldest idle owned tab first. A tab the human is looking at is skipped.
3. **A failed run's tab is kept for the human, but cheaply and briefly.** Every get/mint tab is recorded in `tabLedger`.
   A success removes its tab as before. A failed run's tab is **discarded after `DISCARD_AFTER_MS` (3 min)**
   (`chrome.tabs.discard`: the tab stays in the strip and reloads when clicked, the renderer's memory and CPU are freed)
   and **closed after `JOB_KEEP_MS` (10 min)**, with at most `MAX_KEPT_JOBS` (2) kept at once (oldest first, never one
   younger than 2 min).
4. **Idle work tabs go.** Each drive command stamps `workAt:<session>`; a work tab unused for `WORK_IDLE_MS` (20 min) is
   closed by the reaper, so a crashed agent or a dead helper can't strand one.
5. **Never the human's tabs.** A tab that is active in the focused window is spared for up to an hour, pinned tabs are
   never closed or discarded, and only tabs Keystand itself opened (ledger, work tabs, popups they opened) are ever
   candidates.
6. **Browser start wipes the bookkeeping** (`runtime.onStartup`): tab ids restart with the browser, so a stored id could
   otherwise name an unrelated tab of the human's (this also protects drive from navigating one).

The reaper (`reapTabs`) runs on the existing 30 s `poll` alarm; the budget (`enforceBudget`) runs whenever a tab is
opened. Tests: `tests/tabhygiene.test.js` (extension, fake Chrome with a real tab list, 16 tests) and
`tests/deno/session_end_tab_test.ts` (helper). Agents should still end every session: `keystand session end` (and
`closetabs` for stray tabs on the site while working).

## A failed run's tab

Closed at once when there is nothing for the human to do in it (a step that couldn't run, a bad recipe, a page that
never loaded), before the create click and with no sign-in along the way. Otherwise it stays up to 10 minutes: sign-in,
a browser prompt, anything at or after the create click (the key may be on screen only once). A refused or failed revoke
keeps its tab too.
