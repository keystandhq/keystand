// Runs in the page's own JS world. Many key pages only expose the key via a
// "Copy" button, so we remember what the page writes to the clipboard.
(() => {
  if (window.__keystandHooked) return;
  window.__keystandHooked = true;
  window.__keystandClip = [];
  // Learn mode only (background.js injectRecorder sets window.__ksLearnClip in the recording tab): tell recorder.js
  // (ISOLATED world, which can't read this world's globals) that a key-like string was copied, with its PREFIX only
  // (e.g. "hf_"), never the copied text, posted to this page's own origin, never "*". Outside learn mode nothing is
  // posted: the engine reads window.__keystandClip directly.
  const KEY_RE = /(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/;
  const prefixOf = (key) => {
    const m = key.match(/^([A-Za-z]+[_\-](?:[A-Za-z]+[_\-])?)/);
    return m ? m[1] : "";
  };
  const remember = (text) => {
    if (typeof text !== "string" || !text) return;
    window.__keystandClip.push(text);
    if (window.__ksLearnClip !== true) return;
    const m = text.match(KEY_RE);
    const origin = location.origin;
    if (m && origin && origin !== "null") {
      try { window.postMessage({ __keystand: "clip", prefix: prefixOf(m[0]) }, origin); } catch (_) {}
    }
  };
  try {
    const orig = navigator.clipboard && navigator.clipboard.writeText;
    if (orig) {
      navigator.clipboard.writeText = function (text) {
        remember(text);
        return orig.call(navigator.clipboard, text);
      };
    }
  } catch (_) {}
  // Modern copy API: write(ClipboardItem) carries the text as a (Promise of) Blob, not a string —
  // HF's token modal (learned live 2026-12-06) exposes the key ONLY through this path. The text is
  // read out of the item before the call, so it is remembered even when the browser then refuses
  // the write for lack of user activation (synthetic clicks).
  try {
    const origWrite = navigator.clipboard && navigator.clipboard.write;
    if (origWrite) {
      navigator.clipboard.write = function (items) {
        try {
          for (const it of items || []) {
            try {
              const p = it && it.getType && it.getType("text/plain");
              if (p && p.then) p.then((b) => (b && b.text ? b.text().then(remember).catch(() => {}) : null)).catch(() => {});
            } catch (_) {}
          }
        } catch (_) {}
        return origWrite.call(navigator.clipboard, items);
      };
    }
  } catch (_) {}
  // Native confirm()/alert() popups freeze automation. Record them, and during
  // a Keystand action (window.__ksAutoConfirm set by Keystand for one step),
  // answer "OK" only if the message contains the expected text.
  window.__ksDialogs = [];
  const origConfirm = window.confirm;
  window.confirm = function (msg) {
    window.__ksDialogs.push({ type: "confirm", msg: String(msg) });
    const want = window.__ksAutoConfirm;
    if (want) {
      window.__ksAutoConfirm = null;
      return String(msg).toLowerCase().includes(String(want).toLowerCase());
    }
    return origConfirm.call(window, msg);
  };
  const origAlert = window.alert;
  window.alert = function (msg) {
    window.__ksDialogs.push({ type: "alert", msg: String(msg) });
    if (window.__ksAutoConfirm !== undefined && window.__ksAutoConfirm !== null) return;
    return origAlert.call(window, msg);
  };
  document.addEventListener("copy", () => {
    const sel = String(document.getSelection() || "");
    if (sel) remember(sel);
  }, true);
})();
