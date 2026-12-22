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
  // While a Keystand run is past its create click on this tab (engine.js markPreMint calls __ksClipHold, at most 3
  // minutes), a page's copy is remembered here but NOT forwarded to the operating system's clipboard: a key a "Copy"
  // button writes must not sit in the OS clipboard (clipboard managers, other apps, the next paste), and a page can't
  // use Keystand's clicks to plant text there. The hold is a closure: a page script can only start it (or let it
  // lapse), never read what was held. Outside a run, copies go through as usual.
  let holdUntil = 0;
  const held = () => Date.now() < holdUntil;
  try {
    Object.defineProperty(window, "__ksClipHold", {
      value: (ms) => {
        holdUntil = Date.now() + Math.max(0, Math.min(Number(ms) || 0, 180000));
        // a run that never reads the key (it failed) still doesn't leave it here: emptied when the hold ends
        if (typeof setTimeout === "function") setTimeout(() => { if (!held() && window.__ksLearnClip !== true) window.__keystandClip.length = 0; }, holdUntil - Date.now() + 50);
        return true;
      },
      writable: false, configurable: false, enumerable: false,
    });
  } catch (_) {}
  const remember = (text) => {
    if (typeof text !== "string" || !text) return;
    // only during a Keystand run or a learn recording: at any other time what you copy on this site is not kept
    if (!held() && window.__ksLearnClip !== true) return;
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
        if (held()) return Promise.resolve(); // remembered for readKey only (above)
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
        if (held()) return Promise.resolve();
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
      // OK only for the expected words, whole (never inside another word), at least 3 characters and never a bare
      // ok/yes/true (security review 2026-12-21 M4; the debugger path's nativeAnswer has the same rule)
      const w = String(want).replace(/\s+/g, " ").trim().toLowerCase();
      if (w.length < 3 || /^(ok|okay|yes|y|true|confirm)$/.test(w)) return false;
      const m = String(msg).replace(/\s+/g, " ").toLowerCase();
      for (let i = m.indexOf(w); i >= 0; i = m.indexOf(w, i + 1)) {
        const b = m[i - 1] || " ", c = m[i + w.length] || " ";
        if (!/[\p{L}\p{N}_]/u.test(b) && !/[\p{L}\p{N}_]/u.test(c)) return true;
      }
      return false;
    }
    return origConfirm.call(window, msg);
  };
  const origAlert = window.alert;
  window.alert = function (msg) {
    window.__ksDialogs.push({ type: "alert", msg: String(msg) });
    if (window.__ksAutoConfirm !== undefined && window.__ksAutoConfirm !== null) return;
    return origAlert.call(window, msg);
  };
  document.addEventListener("copy", (ev) => {
    const sel = String(document.getSelection() || "");
    if (sel) remember(sel);
    // held: the selection's copy (execCommand("copy") of a hidden textarea) writes nothing to the OS clipboard
    if (held()) { try { ev.preventDefault(); ev.stopImmediatePropagation(); } catch (_) {} }
  }, true);
})();
