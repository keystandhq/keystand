// Runs in the page's own JS world. Many key pages only expose the key via a
// "Copy" button, so we remember what the page writes to the clipboard.
(() => {
  if (window.__keyrackHooked) return;
  window.__keyrackHooked = true;
  window.__keyrackClip = [];
  const remember = (text) => {
    if (typeof text !== "string" || !text) return;
    window.__keyrackClip.push(text);
    window.postMessage({ __keyrack: "clip", text }, "*");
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
  // Native confirm()/alert() popups freeze automation. Record them, and during
  // a Keyrack action (window.__ksAutoConfirm set by Keyrack for one step),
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
