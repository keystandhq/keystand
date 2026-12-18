# Job supervision: how the helper and the extension stay in step

Written 2026-12-15, after a MapTiler revoke left the extension silent for 35 minutes and `keystand profiles` said
`busy: revoke maptiler` the whole time. This is the design that stops that class of failure.

## The three channels (unchanged in purpose)

| Channel                                                  | Carries                                                                         | Says about health                                                           |
| -------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| HTTP long-poll: `GET /next`, `POST /ack`, `POST /result` | All the work: jobs out, answers back. Nothing else.                             | The extension's job loop is asking for work                                 |
| Keepalive WebSocket: `GET /ws`                           | The pulse, and two control messages (below). No jobs, results, keys or secrets. | The extension's service worker is alive, and **what its job loop is doing** |
| Chrome alarm, every 30 s                                 | Restarts the poll loop if it ended                                              | nothing                                                                     |

The extension is one JavaScript thread. Its job loop is a single sequential `for (;;)`: it takes a job and runs it
**inside** the loop, so while a job runs it does not poll. A job that never ends silences the loop. A WebSocket message
handler is a separate event, so it still runs while the loop is stuck: that is why the socket is the right place for
control and truth, and the wrong place for work.

## What went wrong, and the three gaps

1. **No time limit on a job in the extension.** A page call Chrome never answers (an `executeScript` whose page
   navigated mid-call: MapTiler's revoke submits a form) waited forever. The keepalive socket then kept the stuck
   service worker alive, so Chrome never reset it.
2. **The helper believed its own note.** "busy" was `doing`, a note set when a job was handed out and cleared only by
   the extension's next poll. A profile in `doing` also counted as "connected" forever.
3. **No way to reach a stuck extension.** A caller timing out dropped the helper's copy of the job, but the extension
   kept running it. `keystand reload` went through the job queue, behind the stuck job.

## The design

### Time: the helper's number is the single source of truth

Nothing new is invented about how long a job may take. The helper already waits a per-kind time for each job (360 s for
a key run, 120 s for a revoke, 240 s for sign-in, 30 to 90 s for small calls). It now stamps that on the job
(`deadlineMs`). The extension's backstop for a job is that **plus 60 s**; a helper too old to send it gets a generous
fixed backstop (12 min for a key run, 6 for a revoke, 8 for sign-in, 4 for anything else). Two further bounds, both
generous, turn a hang into an ordinary error inside the job so its `finally` blocks run:

- a page script call (`inPage`): 90 s (they answer in milliseconds; the loops that wait for a page do many short calls)
- a debugger call: 30 s
- the loop's own requests to the helper: 60 s for the long-poll (it waits 25), 15 s for `/ack` and `/result`

### The supervisor (extension)

Every job runs under `superviseJob`: **whichever ends first, the job or an abort.** An abort comes from the helper over
the socket, or from the backstop deadline. An aborted run is _abandoned_, the way a native-prompt run already is:

- its tabs go into `stuckTabs`, so `refuseIfStuck` refuses any later action in them (a late-resuming run cannot go on
  clicking);
- the debugger is detached, the run counters and `revokeBusy` are reset (each owned by a token, so a late `finally`
  cannot free a newer run's flag, and counters never go below zero);
- its tabs **stay open**: they are the human's evidence, and the tab hygiene rules (docs/tabs.md section 6) reap them;
- the answer to the helper is `errorInfo.kind` `job-timeout` or `job-aborted`, with the words "if it already acted on
  the site, check there" (an abort cannot know whether a click had landed);
- the loop goes straight back to polling.

### The pulse (extension to helper)

`{"t":"ka","j":null | {"id","c","s","at"},"lp":<ms>}`: the job being run (id, command, site, start) or none, and how
long since the loop last turned. Sent every 20 s, when a job starts, when it ends, and as the answer to every helper
message. It is always far under the socket's 512-byte limit.

### The helper's view (`src/helper/extstate.ts`, pure)

Two sources, reconciled: the helper's note (what it handed out, with its own wait) and the pulse (what the extension
says). The pulse wins when they differ and stands alone when there is no note (a helper restarted mid-job).

| State     | When                                                                                |
| --------- | ----------------------------------------------------------------------------------- |
| `offline` | no poll within 40 s and no pulse within 45 s (a job lost past its limit counts too) |
| `idle`    | alive, no job                                                                       |
| `busy`    | a job, within its wait plus 60 s (never judged stuck under 90 s)                    |
| `stuck`   | a job past that, while the extension still pulses                                   |

A fresh pulse that says "no job" clears a stale note (after 0.5 s, so a pulse sent just before the job was taken is not
believed). `/result` clears the note at once; it no longer waits for the next poll. `connected()` follows the state, not
the note.

### Control messages (helper to extension, same socket)

`{"t":"abort","job":"<id>","why":"..."}` and `{"t":"reload"}`. Neither carries work or secrets, and both only take
capability away. They are used by:

- **dispatch**: when a caller stops waiting (its time is up) and the job is running in an extension, the helper aborts
  it there at once. Nobody wants that answer any more. A job never handed out is simply withdrawn, as before.
- **supervision** (every 5 s): a `stuck` job gets an abort; 30 s later, if still stuck, a reload; 90 s after that, a
  line in the log saying to restart Chrome. Freed at any point, the record is forgotten.
- **`keystand unstick`**: frees a profile whose job is **stuck**: abort it; if the profile does not go idle in 8 s,
  reload; wait up to 25 s for it to come back. A job that is merely busy is someone's work in progress, so it is left
  alone and the command says so; `--now` cancels it anyway. `keystand reload` also goes over the socket now (it used to
  queue behind the stuck job), and falls back to a job only when there is no socket.

### What the human sees

`keystand profiles`: `idle (polled 6s ago)`, `busy: revoke maptiler (12 s)`, or
`STUCK: revoke maptiler for 4 min; the helper is cancelling it (keystand unstick to do it now)`.

## What this does not change

- Jobs, results, keys and secrets never travel on the socket.
- A revoke or mint is never retried because of an abort: the abort reports an uncertain outcome and the existing rules
  (check the site, `keystand match`, revoke again) apply. A mint is still never repeated.
- The tab rules, the budgets of 4 owned tabs, the discard after 3 minutes and the close after 10, are unchanged.

## Tests

`tests/supervision.test.js` (extension: deadlines, abort by id, abandonment, late answers, the pulse, control messages,
bounded page calls, the real poll loop with a hung job) and `tests/deno/supervision_test.ts` (the pure rules, and the
Helper with a fake extension that polls over HTTP and holds a real WebSocket).
