// Evaluated inside the lab copy's service worker by the native-prompt matrix (never shipped, never in the product
// extension): measurement helpers that use only what the extension itself has (chrome.tabs/scripting/debugger/
// contentSettings). Every call is bounded by a timeout, so a frozen tab is a measured "hang", not a stuck lab.
(() => {
  if (self.__nl) return;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const within = (p, ms) => Promise.race([Promise.resolve(p).then((v) => ({ ok: true, v }), (e) => ({ ok: false, err: String(e && e.message || e) })), sleep(ms).then(() => ({ hang: true }))]);
  const ev = [];
  chrome.debugger.onEvent.addListener((src, method, params) => {
    const p = {};
    if (params) for (const k of ["type", "url", "mode", "frameId", "id", "dialogType", "accounts", "suggestedFilename", "requestId", "backendNodeId", "authChallenge", "errorText", "hasBrowserHandler"]) if (params[k] !== undefined) p[k] = typeof params[k] === "object" ? (k === "authChallenge" ? params[k].source : "[obj]") : String(params[k]).slice(0, 60);
    ev.push({ tabId: src.tabId, method, p, t: Date.now() });
    // Fetch is enabled only to see auth challenges: every other paused request goes on untouched; an auth challenge
    // is cancelled (no credentials are ever supplied).
    if (method === "Fetch.requestPaused") chrome.debugger.sendCommand(src, "Fetch.continueRequest", { requestId: params.requestId }).catch(() => {});
    if (method === "Fetch.authRequired" && self.__nl.cancelAuth) chrome.debugger.sendCommand(src, "Fetch.continueWithAuth", { requestId: params.requestId, authChallengeResponse: { response: "CancelAuth" } }).catch(() => {});
    if (method === "DeviceAccess.deviceRequestPrompted" && self.__nl.cancelDevice) chrome.debugger.sendCommand(src, "DeviceAccess.cancelPrompt", { id: params.id }).catch(() => {});
    if (method === "FedCm.dialogShown" && self.__nl.cancelFedcm) chrome.debugger.sendCommand(src, "FedCm.dismissDialog", { dialogId: params.dialogId }).catch(() => {});
  });
  const attached = new Set();
  chrome.debugger.onDetach.addListener((src, reason) => { attached.delete(src.tabId); ev.push({ tabId: src.tabId, method: "onDetach", p: { reason }, t: Date.now() }); });

  self.__nl = {
    ev, cancelAuth: true, cancelDevice: true, cancelFedcm: true,
    events(tabId, since = 0) { return ev.filter((e) => e.tabId === tabId && e.t >= since).map((e) => e.method + (e.p.type ? `(${e.p.type})` : e.p.mode ? `(${e.p.mode})` : e.p.reason ? `(${e.p.reason})` : "")); },
    async open(url, o = {}) {
      const tab = o.window ? (await chrome.windows.create({ url, focused: false })).tabs[0] : await chrome.tabs.create({ url, active: true });
      for (let i = 0; i < 60; i++) { const t = await chrome.tabs.get(tab.id).catch(() => null); if (t && t.status === "complete") break; await sleep(150); }
      await sleep(300);
      return tab.id;
    },
    async alive(tabId, ms = 2500) {
      const r = await within(chrome.scripting.executeScript({ target: { tabId }, world: "ISOLATED", func: () => 1 }), ms);
      return r.hang ? "hang" : r.ok ? "ok" : "err:" + r.err.slice(0, 70);
    },
    async state(tabId) {
      const r = await within(chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: () => ({ state: window.__state, probe: (window.__probe || []).join(","), h: innerHeight, url: location.pathname, full: !!document.fullscreenElement, lock: !!document.pointerLockElement }) }), 2500);
      return r.hang ? { hang: true } : r.ok ? r.v[0].result : { err: r.err.slice(0, 80) };
    },
    async activate(tabId) {
      const r = await within(chrome.tabs.update(tabId, { active: true }), 2500);
      return r.hang ? "hang" : r.ok ? "ok" : "err:" + r.err.slice(0, 60);
    },
    async attach(tabId, cmds = [["Page.enable", {}]]) {
      const out = {};
      if (!attached.has(tabId)) {
        const r = await within(chrome.debugger.attach({ tabId }, "1.3"), 3000);
        if (!r.ok) return { attach: r.hang ? "hang" : r.err };
        attached.add(tabId);
      }
      for (const [m, p] of cmds) {
        const r = await within(chrome.debugger.sendCommand({ tabId }, m, p || {}), 3000);
        out[m] = r.hang ? "hang" : r.ok ? "ok" : "err:" + r.err.slice(0, 80);
      }
      return out;
    },
    async cmd(tabId, m, p = {}, ms = 3000) {
      const r = await within(chrome.debugger.sendCommand({ tabId }, m, p), ms);
      return r.hang ? "hang" : r.ok ? (r.v && Object.keys(r.v).length ? JSON.stringify(r.v).slice(0, 120) : "ok") : "err:" + r.err.slice(0, 90);
    },
    async detach(tabId) { attached.delete(tabId); const r = await within(chrome.debugger.detach({ tabId }), 3000); return r.hang ? "hang" : r.ok ? "ok" : "err:" + r.err.slice(0, 60); },
    async rect(tabId, sel) {
      const r = await within(chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: (s) => { const b = document.querySelector(s).getBoundingClientRect(); return { x: b.x + b.width / 2, y: b.y + b.height / 2 }; }, args: [sel] }), 2500);
      return r.ok ? r.v[0].result : null;
    },
    // Fire-and-forget scripted click (no user activation): the click may open a dialog that blocks the page.
    async scriptClick(tabId, sel) {
      const r = await within(chrome.scripting.executeScript({ target: { tabId }, world: "MAIN", func: (s) => { setTimeout(() => document.querySelector(s).click(), 30); return 1; }, args: [sel] }), 2500);
      return r.hang ? "hang" : r.ok ? "ok" : "err:" + r.err.slice(0, 60);
    },
    // A trusted click (CDP Input through chrome.debugger), as background.js trustedClick does. Needs attach first.
    async trustedClick(tabId, sel, at) {
      at = at || await this.rect(tabId, sel);
      if (!at) return "no-rect";
      const send = (type, extra) => within(chrome.debugger.sendCommand({ tabId }, "Input.dispatchMouseEvent", { type, x: at.x, y: at.y, button: "left", clickCount: 1, pointerType: "mouse", ...extra }), 2500);
      await send("mouseMoved", { button: "none", buttons: 0 });
      await send("mousePressed", { buttons: 1 });
      const up = await send("mouseReleased", { buttons: 0 });
      return up.hang ? "release-hang" : up.ok ? "ok" : "err:" + up.err.slice(0, 60);
    },
    async key(tabId, key, code, vk) {
      const send = (type) => within(chrome.debugger.sendCommand({ tabId }, "Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode: vk }), 2500);
      await send("rawKeyDown");
      const r = await send("keyUp");
      return r.hang ? "hang" : r.ok ? "ok" : "err:" + r.err.slice(0, 60);
    },
    async navigate(tabId, url) { const r = await within(chrome.tabs.update(tabId, { url }), 3000); return r.hang ? "hang" : r.ok ? "ok" : "err:" + r.err.slice(0, 60); },
    async url(tabId) { const t = await chrome.tabs.get(tabId).catch(() => null); return t ? { url: t.url, pending: t.pendingUrl || null, status: t.status, title: t.title } : null; },
    async close(tabId, ms = 3000) {
      await within(chrome.tabs.remove(tabId), ms);
      await sleep(500);
      const t = await chrome.tabs.get(tabId).catch(() => null);
      return t ? "still-open" : "closed";
    },
    async closeAllBut(keep) { for (const t of await chrome.tabs.query({})) if (!keep.includes(t.id)) await within(chrome.tabs.remove(t.id), 2000); },
    async cs(kind, setting) {
      const api = chrome.contentSettings[kind];
      if (!api) return "no-api";
      if (setting === "clear") { const r = await within(api.clear({ scope: "regular" }), 2000); return r.ok ? "cleared" : "err"; }
      const r = await within(api.set({ primaryPattern: "https://native.keylab.test/*", setting, scope: "regular" }), 2000);
      return r.ok ? "set" : "err:" + (r.err || "hang").slice(0, 80);
    },
    sleep,
  };
})();
