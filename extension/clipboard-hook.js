// Runs in the page's own JS world. Many key pages only expose the key via a
// "Copy" button, so we remember what the page writes to the clipboard.
(() => {
  if (window.__keystandHooked) return;
  window.__keystandHooked = true;
  window.__keystandClip = [];
  const remember = (text) => {
    if (typeof text !== "string" || !text) return;
    window.__keystandClip.push(text);
    window.postMessage({ __keystand: "clip", text }, "*");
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
