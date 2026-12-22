# Recordings

Sanitized replays of a site's key flow, for `tests/engine.test.js` (no browser, no network).

```
{
  "name": "...", "about": "what was recorded and how it was sanitized",
  "url": "https://<site>/<keys page>",
  "recipe": { "domains": [...], "steps": [...] },            // the recipe steps under test
  "dom": ["body", {...}, ...],                               // element tree (tests/minidom.js format)
  "actions": { "<name>": { "show": "<selector>", "hide": "<selector>", "insert": ["<parent>", <tree>], "respond": <i>,
                           "failTimes": <n>, "setText": ["<selector>", "<text>"] } },
  "responses": [ { "url", "method", "status", "contentType", "body" } ],
  "expect": { "key": "...", "clicks": { "<step index>": <n> }, "error": "<kind>" }
}
```

- An element's `"on:click": "<action>"` runs that action: un-hide/hide elements, add new ones (a key must
  not sit hidden in the page before the click), answer with recorded
  response `i` through the page's (hooked) `fetch`, set text. `failTimes: n` ignores the first n clicks
  (a React button rendered before its handler is attached).
- **No real keys, ever.** Keys are written as placeholders the harness expands into obviously fake
  values: `@@FAKEKEY(<prefix>,<total length>)@@` → `<prefix>fake0fake0…`, `@@FAKEHEX(<n>)@@` → `feedface0…`.
  Replace every key, account name, email and internal ID when you add a recording; keep only the
  structure (button labels, element roles, response shape).
