// A fake Keystand helper, in-process: the same long-poll protocol background.js speaks to the real helper, on a
// random 127.0.0.1 port (the lab's copy of the extension is pointed at it instead of 8798): GET /next (X-Keystand,
// profile and engine headers), POST /ack, POST /result, and pairing: POST /pair/request registers the extension's
// token (the lab approves it at once, as `keystand pair <code>` would) and every later call must carry
// X-Keystand-Token.
// run(cmd, args) queues a job exactly as the helper does and resolves with the extension's result body.
"use strict";
const http = require("node:http");

class FakeHelper {
  constructor(kind) {
    this.kind = kind; // "next"
    this.queue = [];
    this.waiting = new Map(); // job id -> {resolve, timer}
    this.acks = new Map(); // job id -> ms from hand-out to ack
    this.handedAt = new Map();
    this.token = null;
    this.seenHeaders = [];
    this.nextId = 1;
    this.problems = []; // protocol violations the extension made (tests assert this stays empty)
  }

  async start() {
    this.srv = http.createServer((req, res) => this.handle(req, res));
    await new Promise((r) => this.srv.listen(0, "127.0.0.1", r));
    this.port = this.srv.address().port;
    this.url = `http://127.0.0.1:${this.port}`;
    return this;
  }

  stop() {
    for (const w of this.waiting.values()) clearTimeout(w.timer);
    return new Promise((r) => { this.srv.closeAllConnections?.(); this.srv.close(() => r()); });
  }

  // Queue a job; resolves with the extension's /result body ({id, ...data} or {id, error, errorInfo}).
  run(cmd, args = {}, { timeout = 90000, site } = {}) {
    const id = `lab-${this.kind}-${this.nextId++}`;
    const job = { id, cmd, args, ...(site ? { site } : {}) };
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error(`job ${cmd} (${id}) got no result in ${timeout} ms`)); }, timeout);
      this.waiting.set(id, { resolve, timer });
      this.queue.push(job);
      this.kick();
    });
  }

  kick() {
    const w = this.pollers || [];
    while (w.length && this.queue.length) w.shift()(this.queue.shift());
  }

  async handle(req, res) {
    let body = "";
    for await (const c of req) body += c;
    const json = () => { try { return JSON.parse(body || "{}"); } catch (_) { return {}; } };
    const send = (status, obj) => { res.writeHead(status, { "content-type": "application/json" }); res.end(obj === undefined ? "" : JSON.stringify(obj)); };
    const p = new URL(req.url, this.url).pathname;
    // The keepalive WebSocket can't carry headers (its hello carries the token): the lab has no /ws, and that's fine.
    if (p === "/ws") return send(404, { error: "no keepalive in the lab" });
    if (!req.headers["x-keystand"]) { this.problems.push(`${p} without X-Keystand`); return send(403, { error: "missing header" }); }
    const origin = req.headers.origin;
    if (origin && !origin.startsWith("chrome-extension://")) { this.problems.push(`${p} from web origin ${origin}`); return send(403, { error: "origin" }); }
    if (p === "/health") return send(200, { ok: true, lab: true });
    if (this.kind === "next" && p === "/pair/request") {
      const b = json();
      if (!/^[0-9a-f]{64}$/.test(String(b.token || ""))) { this.problems.push("pair without a 64-hex token"); return send(400, {}); }
      this.token = b.token;
      this.pairedProfile = b.profile;
      return send(200, { paired: true });
    }
    if (this.kind === "next" && req.headers["x-keystand-token"] !== this.token) return send(401, { error: "not paired" });
    if (p === "/next") {
      this.seenHeaders.push({ profile: req.headers["x-keystand-profile"], engine: req.headers["x-keystand-engine"] });
      const job = this.queue.shift() || await new Promise((resolve) => {
        this.pollers = this.pollers || [];
        const t = setTimeout(() => { const i = this.pollers.indexOf(fn); if (i >= 0) this.pollers.splice(i, 1); resolve(null); }, 1500);
        const fn = (j) => { clearTimeout(t); resolve(j); };
        this.pollers.push(fn);
      });
      if (!job) return send(204);
      this.handedAt.set(job.id, Date.now());
      return send(200, job);
    }
    if (p === "/ack") {
      const { id } = json();
      if (this.handedAt.has(id)) this.acks.set(id, Date.now() - this.handedAt.get(id));
      return send(200, { ok: true });
    }
    if (p === "/result") {
      const b = json();
      const w = this.waiting.get(b.id);
      if (w) { clearTimeout(w.timer); this.waiting.delete(b.id); w.resolve(b); }
      return send(200, { ok: true });
    }
    if (p.startsWith("/recipes/")) return send(404, { error: "no recipe (lab)" });
    return send(404, { error: "not in the lab helper" });
  }
}

module.exports = { FakeHelper };
