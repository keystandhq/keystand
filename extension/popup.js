const send = (m) => chrome.runtime.sendMessage(m);
const $ = (id) => document.getElementById(id);
const mask = (k) => k.slice(0, 8) + "…" + k.slice(-4);

// Tiny DOM builder: h("div", {class: "row"}, "text", childNode, ...). Never uses innerHTML.
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null) el.append(kid);
  return el;
}
// every level flattened (a card is [title, [lines], [cmds], button]: a nested array appended as-is printed "[object HTMLDivElement],…")
const fill = (el, ...kids) => { el.replaceChildren(...kids.flat(Infinity).filter((k) => k != null)); };
const say = (t) => { $("msg").textContent = t; };

const chromeMajor = () => ((navigator.userAgent.match(/Chrome\/(\d+)/) || [])[1] || null);
const openTab = (url) => chrome.tabs.create({ url });

async function runSite(n) {
  say("Running…");
  const r = await send({ type: "run", site: n });
  if (!r.ok) {
    say(r.error);
    if (r.manual) return renderManual();
    const row = h("div", { class: "row" });
    if (r.recipeMeta && r.recipeMeta.source !== "user") {
      // Identifiers only: no page URLs, button text, emails or keys go into the report.
      const env = { engine: r.engine, extension: chrome.runtime.getManifest().version, chrome: chromeMajor() };
      row.append(h("button", { onclick: () => openTab(reportUrl(n, r.recipeMeta, r.errorInfo, env)) }, "Report broken"));
    }
    if (row.children.length) $("msg").append(row);
    return;
  }
  await navigator.clipboard.writeText(r.key).catch(() => {});
  say(`Got ${mask(r.key)} (copied to clipboard)`);
}

// Finish by hand: a run stopped at or after the "create" click, so a key may exist on the site.
// The human copies it from the dashboard and pastes it here; the helper validates it and delivers
// it like an automated key (recovery store, ledger, stores). The box is a password field and the
// value only goes to the background, then to the local helper.
async function renderManual() {
  const { items, cookies } = await send({ type: "manual-list" });
  const box = $("manual");
  const list = Object.values(items || {});
  box.hidden = !list.length;
  fill(box, list.map((it) => {
    const input = h("input", { type: "password", autocomplete: "off", spellcheck: "false",
      placeholder: it.prefix ? `paste the key (starts with ${it.prefix})` : "paste the key" });
    const note = h("div", { class: "muted" });
    return h("div", {},
      h("b", {}, it.kind === "add" ? `Add your ${it.site} key` : `Finish ${it.site} by hand`),
      it.kind === "add"
        ? h("div", { class: "muted" }, "Paste the key here. It goes safely into your chosen vault, never to your AI agent. ",
          it.url ? h("a", { href: "#", onclick: (e) => { e.preventDefault(); openTab(it.url); } }, "Open the keys page") : "",
          it.prefix ? ` It starts with ${it.prefix}.` : "")
        : h("div", { class: "muted" }, "Keystand got as far as creating the key but couldn't read it. ",
          it.url ? h("a", { href: "#", onclick: (e) => { e.preventDefault(); openTab(it.url); } }, "Open the keys page") : "Open the site's keys page",
          ", copy the new key (or make one), and paste it here." + (it.prefix ? ` It starts with ${it.prefix}.` : "")),
      input,
      h("div", { class: "row" },
        h("button", { class: "primary", onclick: async () => {
          const r = await send({ type: "manual-submit", site: it.site, key: input.value });
          input.value = "";
          if (r.ok) { say(`${it.site}: ${r.summary}`); renderManual(); } else note.textContent = r.error;
        } }, "Save key"),
        h("button", { onclick: async () => { await send({ type: "manual-dismiss", site: it.site }); renderManual(); } }, "Dismiss")),
      note);
  }));
  const c = $("cookies");
  c.hidden = !!cookies;
  fill(c, h("button", { onclick: async () => {
    const ok = await chrome.permissions.request({ permissions: ["cookies"] }).catch(() => false);
    say(ok ? "Keystand can now tell you're logged in by the site's session cookie (presence only, never its value)." : "Not allowed; login checks keep using the page.");
    renderManual();
  } }, "Use session cookies for login checks"));
}

// Share a recipe you taught as a lead for the maintainer: review the scrubbed JSON first.
function showShare(site, recipe) {
  const scrubbed = scrubRecipe(recipe);
  const json = JSON.stringify(scrubbed, null, 2);
  const box = $("share");
  box.hidden = false;
  fill(box,
    h("b", {}, `Share "${site}"`),
    h("div", { class: "muted" }, "This is exactly what gets shared: steps and button text, with emails, keys and IDs removed. " +
      "The maintainer re-checks it in their own account; nothing you send is published as-is."),
    h("textarea", { readonly: "" }, json),
    h("div", { class: "row" },
      h("button", { class: "primary", onclick: async () => {
        const { url, fits } = submitUrl(site, scrubbed);
        if (!fits) {
          await navigator.clipboard.writeText(json).catch(() => {});
          say("The recipe is too long for a link: it's on your clipboard. Paste it into the Recipe field.");
        }
        openTab(url);
      } }, "Open GitHub issue"),
      h("button", { onclick: () => { box.hidden = true; } }, "Close")));
}

// The popup is the toolbar state in words: what is going on, the one next action, the autonomy level (read-only;
// the CLI's `keystand settings` changes it), Stop while a run goes, and the docs. Everything else is under "More".
const SERVE_CMD = "keystand start";
const DOCS_URL = "https://keystand.dev/docs/";
const setupPage = () => openTab(chrome.runtime.getURL("welcome.html"));
const CHIP = { consent: "Setup", setup: "Not running", pair: "Pair", ready: "Ready", working: "Working", you: "Needs you", error: "Stopped", rec: "Learning",
  incompatible: "Update needed", update: "Update" };
const UPDATE_SAID = { restarting: "Restarting Keystand with the new version…", downloading: "Chrome is downloading the update; Keystand restarts when it's ready.",
  throttled: "Chrome checked for updates a moment ago. Try again in a few minutes.", no_update: "Chrome has no newer version yet. Store updates can take a day to arrive.",
  busy: "A key run is going. Update after it ends.", unpacked: "This is a developer copy: run git pull, then keystand reload.", "check-failed": "Chrome couldn't check for updates." };

// The update card (extension/update.js updateCards: data only): a newer extension or CLI, or a pair that doesn't match.
function renderUpdate(u, state) {
  const cards = updateCards(u).filter((c) => !(c.id === "incompatible" && state === "incompatible"));
  const box = $("update");
  box.hidden = !cards.length;
  fill(box, cards.map((c) => [
    h("div", { class: "title" }, c.title, c.pill ? h("span", { class: "pill" }, c.pill) : null),
    c.lines.map((t) => h("div", { class: "muted" }, t)),
    c.cmds.map(cmdRow),
    c.button ? h("div", { class: "row" }, h("button", Object.assign({ class: "primary", onclick: async (e) => {
      e.target.disabled = true;
      const r = await send({ type: c.button.msg }).catch(() => null);
      say(UPDATE_SAID[(r && (r.status || r.reason)) || "check-failed"] || "");
      e.target.disabled = false;
    } }, c.button.disabled ? { disabled: "" } : {}), c.button.label)) : null,
  ]));
}
const AUTONOMY = { full: "Full autonomy", ask: "Asks before new keys", custom: "Custom autonomy" };
const ERRORS = { "needs-login": "you weren't signed in", "needs-consent": "automation isn't agreed yet", "no-recipe": "no recipe for that site",
  "off-domain": "the site sent the tab elsewhere", "selector-miss": "a button wasn't found", "no-key": "no key appeared",
  "native-prompt": "a browser prompt stopped it" };
// docs/native-prompts.md: which prompt (a fixed kind, never page text)
const PROMPTS = { alert: "an alert", confirm: "a confirm box", prompt: "a text prompt", beforeunload: "a \u201cLeave site?\u201d box",
  "file-chooser": "a file picker", "http-auth": "a password box from the browser", "error-page": "a browser error page", dialog: "a dialog box", unresponsive: "the page stopped answering" };

function cmdRow(text) {
  return h("div", { class: "cmd" }, h("code", {}, text),
    h("button", { onclick: (e) => navigator.clipboard.writeText(text).then(() => { e.target.textContent = "Copied"; }).catch(() => {}) }, "Copy"));
}

function renderNow(s) {
  const st = s.state || "ready";
  $("chip").dataset.s = st;
  $("chip-text").textContent = CHIP[st] || st;
  const title = (t, pill) => h("div", { class: "title" }, t, pill ? h("span", { class: "pill" }, pill) : null);
  const line = (...t) => h("div", { class: "muted" }, ...t);
  const stop = s.runs ? h("div", { class: "row" }, h("button", { class: "stop", onclick: async () => {
    const r = await send({ type: "stop-runs" });
    say(r && r.ok ? "Stopping at the next step." : "Nothing to stop.");
  } }, s.stopping ? "Stopping…" : "Stop")) : null;
  const views = {
    consent: () => s.consentRenew
      ? [title("Agree again", "Action needed"),
        line("Keystand's agreement changed: it now says Keystand can read a sign-in code or link, or a site's delete confirmation, from your Gmail tab, used once and never stored. Nothing runs until you agree again on the setup page."),
        h("div", { class: "row" }, h("button", { class: "primary", onclick: setupPage }, "Open setup"))]
      : [title("Finish setup", "Action needed"), line("Agree to automation on the setup page."),
        h("div", { class: "row" }, h("button", { class: "primary", onclick: setupPage }, "Open setup"))],
    setup: () => [title("Start Keystand"), line("Run this in a terminal:"), cmdRow(SERVE_CMD),
      line("Not installed yet? ", h("a", { href: "#", onclick: (e) => { e.preventDefault(); setupPage(); } }, "Open setup"))],
    pair: () => [title("Pair this browser", "Action needed"), line("Run in a terminal:"),
      s.nextPairCode ? cmdRow(`keystand pair ${s.nextPairCode}`) : line("Making a code…"),
      line("Only run this if you installed Keystand on this computer yourself.")],
    ready: () => [title("Ready"), line("Your agent can run ", h("code", {}, "keystand get <site>"), ".")],
    working: () => [title("Getting a key"), line("Keystand is working in a tab of this browser."), stop],
    you: () => [title("Needs you", "Action needed"),
      line(s.human === "LOGIN" ? "Sign in on the tab Keystand opened." : s.human ? "Finish the step on the tab Keystand opened."
        : "See below."), stop],
    error: () => [title("The last run stopped"),
      line(`${ERRORS[s.error && s.error.kind] || (s.error && s.error.kind) || "unknown"}${s.error && PROMPTS[s.error.prompt] ? `: ${PROMPTS[s.error.prompt]}` : ""}${s.error && s.error.site ? ` (${s.error.site})` : ""}`),
      h("div", { class: "row" }, h("button", { onclick: async () => { await send({ type: "dismiss-error" }); render(); } }, "Dismiss"))],
    rec: () => [title("Learning this site"), line("Make a key as usual, then save the recipe under More.")],
    incompatible: () => {
      const c = updateCards(s.update).find((x) => x.id === "incompatible");
      // one card when both apply: the update first; a run that stopped is said here, not in a second card
      return [title("Update needed", "Action needed"), line(c ? c.lines[0] : "Run keystand update in a terminal."),
        ...(c ? c.lines.slice(1).map((t) => line(t)) : []), ...(c ? c.cmds.map(cmdRow) : []),
        ...(s.error ? [line("The last run stopped too. Update first, then run it again."),
          h("div", { class: "row" }, h("button", { onclick: async () => { await send({ type: "dismiss-error" }); render(); } }, "Dismiss"))] : [])];
    },
  };
  views.update = views.ready; // ready, and the update card below says what is new
  fill($("now"), (views[st] || views.ready)());
  renderUpdate(s.update, st);
  // One line while the first-run tour (extension/tour.js, docs/tour.md) isn't done: the setup page has the two choices.
  const tv = tourView(s);
  $("tour").hidden = !tv.banner || !["ready", "update"].includes(st);
  if (!$("tour").hidden) {
    fill($("tour"), "First key: run ", h("code", {}, "keystand tour"), " (or ", h("a", { href: "#", onclick: (e) => { e.preventDefault(); setupPage(); } }, "pick one here"), ").");
  }
  const a = AUTONOMY[s.autonomy];
  $("autonomy").hidden = !a;
  if (a) fill($("autonomy"), `${a} · change with `, h("code", {}, "keystand settings"));
}

async function render() {
  const s = await send({ type: "status" });
  renderNow(s);
  if (!s.consent) {
    $("more").hidden = true;
    return;
  }
  $("more").hidden = false;
  if (s.recording) $("more").open = true;

  if (s.recording) {
    const steps = (s.rec && s.rec.steps) || [];
    const site = h("input", { placeholder: "site name, e.g. virlo" });
    const envVar = h("input", { placeholder: "env var, e.g. VIRLO_API_KEY (optional)" });
    fill($("learn"),
      h("b", {}, "Learning…"),
      h("div", { class: "muted" }, "Do the API-key flow as usual: open settings, click create, copy the key."),
      h("ol", {}, steps.map((x) => h("li", {}, `${x.action} ${x.text || x.label || ""}`))),
      h("div", {}, s.rec && s.rec.key ? `✅ Key spotted (${s.rec.key.via})` : "⏳ No key seen yet"),
      site, envVar,
      h("div", { class: "row" },
        h("button", { class: "primary", onclick: async () => {
          const r = await send({ type: "stop-recording", site: site.value.trim(), envVar: envVar.value.trim() });
          say(r.ok ? `Saved recipe "${r.recipe.site}" (${r.recipe.steps.length} steps).` + (r.warning ? `\n${r.warning}` : "") : r.error);
          render();
        } }, "Save recipe"),
        h("button", { onclick: async () => {
          await chrome.storage.local.set({ recording: false });
          await chrome.storage.local.remove("rec");
          render();
        } }, "Cancel")));
  } else {
    fill($("learn"),
      h("b", {}, "Teach a new site"),
      h("div", { class: "muted" }, "Open the site's dashboard (logged in), press Learn, then make an API key the normal way. Keystand records the steps once and repeats them for your agents."),
      h("div", { class: "row" },
        h("button", { class: "primary", onclick: async () => {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          const r = await send({ type: "start-recording", tab: { id: tab.id, url: tab.url } });
          if (r && r.ok === false) return say(r.error);
          window.close();
        } }, "Learn on this tab")));
  }

  const names = Object.keys(s.recipes);
  if (!names.length) return fill($("recipes"), "None yet.");
  fill($("recipes"), names.map((n) => h("div", { class: "row" },
    h("span", {}, h("b", {}, n), " → ", h("code", {}, s.recipes[n].envVar)),
    h("span", {},
      h("button", { onclick: () => runSite(n) }, "Get key"),
      " ",
      h("button", { onclick: () => showShare(n, s.recipes[n]) }, "Share"),
      " ",
      h("button", { onclick: async () => { await send({ type: "delete-recipe", site: n }); render(); } }, "✕")))));
}

// Approvals (keystand, lifecycle decision 2): a risky agent action waits for a click here. Only this popup can
// answer; the card says what will happen, and closing the popup or waiting answers nothing (it times out = denied).
async function renderApprovals() {
  const r = await send({ type: "approvals" }).catch(() => null);
  const items = (r && r.items) || [];
  const box = $("approvals");
  box.hidden = !items.length;
  fill(box, items.map((it) => h("div", {},
    h("b", {}, "An agent asks: approve?"),
    h("div", {}, it.title),
    it.detail ? h("div", { class: "muted" }, it.detail) : null,
    h("div", { class: "muted" }, `${it.site ? it.site + " · " : ""}waits ${Math.max(0, Math.round((it.until - Date.now()) / 1000))}s, then counts as denied`),
    h("div", { class: "row" },
      h("button", { class: "primary", onclick: async () => { await send({ type: "approval-answer", id: it.id, approved: true }); renderApprovals(); } }, "Approve"),
      h("button", { onclick: async () => { await send({ type: "approval-answer", id: it.id, approved: false }); renderApprovals(); } }, "Deny")))));
}


$("request").href = requestUrl();
$("docs").addEventListener("click", (e) => { e.preventDefault(); openTab(DOCS_URL); });
$("setup").addEventListener("click", (e) => { e.preventDefault(); setupPage(); });
render();
renderManual();
renderApprovals();
// The state moves while the popup is open (a run starts, a sign-in waits, pairing completes): only the top card follows
// it, so the learn form's inputs are never wiped.
setInterval(async () => { try { renderNow(await send({ type: "status" })); } catch (_) {} }, 2000);
