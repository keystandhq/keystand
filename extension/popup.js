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
    const row = h("div", { class: "row" });
    if (r.retryable) row.append(h("button", { class: "primary", onclick: () => runSite(n) }, "Retry with updated recipe"));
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

async function render() {
  const s = await send({ type: "status" });

  fill($("server"),
    h("span", { class: "dot", style: `background:${s.server ? "#2a2" : "#bbb"}` }),
    s.server ? "Agent helper connected" : "Agent helper not running (run: keygal serve)");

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
      h("div", { class: "muted" }, "Open the site's dashboard (logged in), press Learn, then make an API key the normal way. KeyGal records the steps once and repeats them for your agents."),
      h("div", { class: "row" },
        h("button", { class: "primary", onclick: async () => {
          const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
          await send({ type: "start-recording", tab: { id: tab.id, url: tab.url } });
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

$("request").href = requestUrl();
render();
