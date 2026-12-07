// Click lab recorder: the first script of every fixture page (served as /__lab/rec.js). Records every input event
// with isTrusted and the data-lab names of the target and its ancestors (shadow DOM included, via composedPath),
// then posts the batch to the lab server so nothing is lost when the click navigates away.
(function () {
  if (window.__labRec) return;
  window.__labRec = true;
  const TYPES = ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick", "auxclick", "contextmenu", "keydown", "input", "change", "submit"];
  let queue = [];
  let timer = null;
  const flush = () => {
    timer = null;
    if (!queue.length) return;
    const body = JSON.stringify(queue);
    queue = [];
    // sendBeacon, not fetch/XHR: net-hook.js counts the page's fetch/XHR requests, and the engine reads that count
    // to decide whether a click "did anything" (mint-no-effect, clickUntil). The recorder must not look like activity.
    try { navigator.sendBeacon("/__lab/ev", body); } catch (_) {}
  };
  const describe = (el) => {
    if (!el || el.nodeType !== 1) return String(el && el.nodeName || "?");
    const id = el.id ? "#" + el.id : "";
    return el.tagName.toLowerCase() + id;
  };
  for (const type of TYPES) {
    window.addEventListener(type, (e) => {
      const p = typeof e.composedPath === "function" ? e.composedPath() : [e.target];
      const labs = p.filter((n) => n && n.nodeType === 1 && n.hasAttribute("data-lab")).map((n) => n.getAttribute("data-lab"));
      queue.push({ type, trusted: e.isTrusted, lab: labs[0] || null, labs, el: describe(p[0]),
        path: location.pathname, frame: window.top === window ? "top" : "sub", t: Date.now() });
      if (!timer) timer = setTimeout(flush, 0);
    }, { capture: true, passive: true });
  }
  window.addEventListener("pagehide", flush);
})();
