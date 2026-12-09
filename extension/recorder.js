// Learn mode. While recording, every click and any key that appears on the
// page is reported to the background, which turns them into a recipe.
// Injected on demand into the recording tab only (background.js injectRecorder), never a manifest content script.
(() => {
  if (globalThis.__ksRecorder) return; // injected again after a same-document update: once per page
  globalThis.__ksRecorder = true;
  const KEY_RE = /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;

  let recording = false;
  chrome.storage.local.get("recording").then((s) => { recording = !!s.recording; if (recording) startScan(); });
  chrome.storage.onChanged.addListener((c) => {
    if (c.recording) { recording = !!c.recording.newValue; if (recording) startScan(); }
  });

  function selectorFor(el) {
    if (el.id && !/\d{3,}/.test(el.id)) return "#" + CSS.escape(el.id);
    const parts = [];
    for (let n = el; n && n.nodeType === 1 && parts.length < 5; n = n.parentElement) {
      let p = n.tagName.toLowerCase();
      const testid = n.getAttribute("data-testid");
      if (testid) { parts.unshift(`${p}[data-testid="${testid}"]`); break; }
      const sibs = n.parentElement ? [...n.parentElement.children].filter((s) => s.tagName === n.tagName) : [];
      if (sibs.length > 1) p += `:nth-of-type(${sibs.indexOf(n) + 1})`;
      parts.unshift(p);
    }
    return parts.join(" > ");
  }

  const clickable = (el) => el.closest("button, a, [role=button], [role=menuitem], [role=tab], input[type=submit], label");
  const textOf = (el) => (el.innerText || el.value || el.getAttribute("aria-label") || el.title || "").trim().slice(0, 60);

  document.addEventListener("click", (e) => {
    if (!recording) return;
    const el = clickable(e.target) || e.target;
    chrome.runtime.sendMessage({
      type: "rec-step",
      step: { action: "click", text: textOf(el), selector: selectorFor(el) }, // no page URL: recipes get shared
    });
  }, true);

  document.addEventListener("change", (e) => {
    if (!recording) return;
    const el = e.target;
    if (!el.matches("input:not([type=password]), textarea, select")) return;
    if (el.value.match(KEY_RE)) return; // never record a key as a typed value
    chrome.runtime.sendMessage({
      type: "rec-step",
      step: { action: "fill", selector: selectorFor(el), label: el.name || el.placeholder || "", value: el.value },
    });
  }, true);

  window.addEventListener("message", (e) => {
    // clipboard-hook.js (learn mode only) posts the copied key's prefix, never the key itself
    if (!recording || e.source !== window || e.origin !== location.origin || !e.data || e.data.__keystand !== "clip") return;
    const prefix = typeof e.data.prefix === "string" && /^[A-Za-z_\-]{0,24}$/.test(e.data.prefix) ? e.data.prefix : "";
    chrome.runtime.sendMessage({ type: "rec-key", via: "clipboard", prefix });
  });

  function prefixOf(key) {
    const m = key.match(/^([A-Za-z]+[_\-](?:[A-Za-z]+[_\-])?)/);
    return m ? m[1] : "";
  }

  let scanning = false;
  const seen = new Set();
  function startScan() {
    if (scanning) return;
    scanning = true;
    // Baseline: strings already on the page are not the new key.
    collect().forEach(({ value }) => seen.add(value));
    new MutationObserver(() => {
      if (!recording) return;
      for (const { value, el } of collect()) {
        if (seen.has(value)) continue;
        seen.add(value);
        chrome.runtime.sendMessage({ type: "rec-key", via: "dom", selector: selectorFor(el), prefix: prefixOf(value) });
      }
    }).observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true });
  }

  function collect() {
    const out = [];
    document.querySelectorAll("input, textarea").forEach((el) => {
      (el.value.match(KEY_RE) || []).forEach((value) => out.push({ value, el }));
    });
    document.querySelectorAll("code, pre, kbd, span, div, p, td").forEach((el) => {
      if (el.children.length > 2) return;
      (el.textContent.match(KEY_RE) || []).forEach((value) => out.push({ value, el }));
    });
    return out;
  }
})();
