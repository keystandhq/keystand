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
const fill = (el, ...kids) => { el.replaceChildren(...kids.flat()); };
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
      h("b", {}, `Finish ${it.site} by hand`),
      h("div", { class: "muted" }, "Keystand got as far as creating the key but couldn't read it. ",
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

// Keystand works with a helper on this computer (127.0.0.1). Without it the extension does nothing on its own, and
// the popup says so plainly, with the install command and the docs.
const INSTALL_CMD = "curl -fsSL https://keystand.dev/install.sh | sh";
const DOCS_URL = "https://keystand.dev/docs/";
function renderHelperMissing() {
  const box = $("helper");
  box.hidden = false;
  fill(box,
    h("b", {}, "Helper not running: install keystand"),
    h("div", { class: "muted" }, "Keystand's extension works for the keystand command-line helper on this computer. Install it once:"),
    h("code", {}, INSTALL_CMD),
    h("div", { class: "muted" }, "then start the helper (it stays running) and pair this browser:"),
    h("code", {}, "keystand-helper serve"),
    h("div", { class: "row" },
      h("a", { href: "#", onclick: (e) => { e.preventDefault(); openTab(DOCS_URL); } }, "Setup guide"),
      h("button", { onclick: () => navigator.clipboard.writeText(INSTALL_CMD).then(() => say("Install command copied.")).catch(() => {}) }, "Copy command")));
}

// The disclosure (welcome.html) must be agreed to before anything else works.
function renderConsent() {
  const box = $("consent");
  box.hidden = false;
  fill(box,
    h("b", {}, "Review what Keystand does"),
    h("div", { class: "muted" }, "Before it gets any key, Keystand shows exactly what it reads in your browser and where keys go. Nothing works until you agree."),
    h("div", { class: "row" }, h("button", { class: "primary", onclick: () => openTab(chrome.runtime.getURL("welcome.html")) }, "Review and agree")));
}

// Reading sign-in codes from Gmail: its own consent, off by default, in addition to `keystand settings` email_codes.
// Turning it on shows exactly what is read and needs a second, explicit click.
const GMAIL_DISCLOSURE = "Keystand will open your Gmail in a background tab only while a key run you or your agent " +
  "started is signing in to a site that emailed a code or sign-in link, and only when `keystand settings` allows emailed " +
  "codes. It reads only the newest message from the sender that site's recipe names, takes the code or link, and closes " +
  "the tab. It never reads other mail, never stores or sends anything from Gmail anywhere, and never sends it to Keystand's authors.";
const setGmail = (on) => chrome.storage.local.set({ gmailConsent: { version: "gmail-1", on, at: new Date().toISOString() } });
function renderGmail(on, asking = false) {
  const box = $("gmail");
  box.hidden = false;
  if (on) {
    return fill(box, h("b", {}, "Gmail sign-in codes: on"),
      h("div", { class: "muted" }, "Keystand may read the newest message from a site's own sender during a sign-in it is running."),
      h("div", { class: "row" }, h("button", { onclick: async () => { await setGmail(false); say("Gmail sign-in codes: off."); renderGmail(false); } }, "Turn off")));
  }
  if (asking) {
    return fill(box, h("b", {}, "Read sign-in codes from Gmail?"),
      h("div", { class: "muted" }, GMAIL_DISCLOSURE),
      h("div", { class: "row" },
        h("button", { class: "primary", onclick: async () => { await setGmail(true); say("Gmail sign-in codes: on."); renderGmail(true); } }, "I agree: read my sign-in codes"),
        h("button", { onclick: () => renderGmail(false) }, "Cancel")));
  }
  fill(box, h("b", {}, "Gmail sign-in codes: off"),
    h("div", { class: "muted" }, "Keystand never opens Gmail; a site that emails a code waits for you."),
    h("div", { class: "row" }, h("button", { onclick: () => renderGmail(false, true) }, "Turn on…")));
}

async function render() {
  const s = await send({ type: "status" });

  // two helpers: keystand (Deno, 8798) and keystand-py (Python, 8799); name the one that answers
  const up = [s.nextServer && "keystand", s.server && "keystand-py"].filter(Boolean);
  fill($("server"),
    h("span", { class: "dot", style: `background:${up.length ? "#2a2" : "#bbb"}` }),
    up.length ? `Agent helper connected (${up.join(", ")})` : "Agent helper not running");
  $("helper").hidden = true;
  if (!up.length) renderHelperMissing();
  if (!s.consent) {
    renderConsent();
    for (const id of ["learn", "learned", "gmail"]) $(id).hidden = true;
    return;
  }
  $("consent").hidden = true;
  renderGmail(s.gmail);
  // keystand (the Deno helper on 8798) asks to pair once: the human confirms this code in a terminal.
  if (s.nextPairCode) {
    $("pair").hidden = false;
    fill($("pair"), h("b", {}, "Pair keystand"), h("div", {}, "Run in a terminal: "),
      h("code", {}, `keystand pair ${s.nextPairCode}`),
      h("div", { class: "muted" }, "Only pair if you just started keystand yourself."));
  }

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
          chrome.action.setBadgeText({ text: "" });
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
render();
renderManual();
renderApprovals();
