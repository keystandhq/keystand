// The click lab's fixture server: one HTTPS server on 127.0.0.1 (random port) that answers for every fixture
// hostname. The lab browser maps those names (app.keylab.test, accounts.google.com, js.stripe.com, ...) to this port
// with --host-resolver-rules, so pages keep their real-looking https origins (no port in the URL: the extension's
// provider and domain checks see exactly what they see live) and nothing ever leaves 127.0.0.1.
//
// Every HTML page gets /__lab/rec.js first in <head>: it records each pointer/mouse/click/key/input event with
// isTrusted and the target's data-lab name, and posts it back here, so a test can say exactly which element got
// which events, even across navigations.
"use strict";
const https = require("node:https");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");

// A throwaway self-signed certificate (the lab browser runs with --ignore-certificate-errors). Made per run in a
// temp folder, never committed.
function makeCert(dir) {
  const key = path.join(dir, "lab.key"), crt = path.join(dir, "lab.crt");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", crt, "-days", "2",
    "-subj", "/CN=keystand-click-lab"], { stdio: "ignore" });
  return { key: fs.readFileSync(key), cert: fs.readFileSync(crt) };
}

const REC_JS = fs.readFileSync(path.join(__dirname, "rec.js"), "utf8");

class FixtureServer {
  constructor() {
    this.hosts = new Map(); // host -> handler(req, url, body) => {status, headers, body} | string | null
    this.events = [];
    this.hits = []; // every request: {host, path, method}
  }

  async start() {
    this.dir = fs.mkdtempSync(path.join(os.tmpdir(), "keystand-lab-"));
    const { key, cert } = makeCert(this.dir);
    this.srv = https.createServer({ key, cert }, (req, res) => this.handle(req, res));
    await new Promise((r) => this.srv.listen(0, "127.0.0.1", r));
    this.port = this.srv.address().port;
    return this;
  }

  stop() {
    return new Promise((r) => { this.srv.closeAllConnections?.(); this.srv.close(() => r()); });
  }

  reset() {
    this.hosts.clear();
    this.events = [];
    this.hits = [];
  }

  // Register a host. handler(req: {method, url: URL, body, cookies}) -> string (HTML) | {status, headers, body, json}.
  host(name, handler) { this.hosts.set(name, handler); }

  async handle(req, res) {
    const host = String(req.headers.host || "").split(":")[0].toLowerCase();
    const url = new URL(req.url, `https://${host}`);
    let body = "";
    for await (const c of req) body += c;
    if (url.pathname === "/__lab/rec.js") return send(res, 200, { "content-type": "text/javascript" }, REC_JS);
    if (url.pathname === "/__lab/blank") return send(res, 200, { "content-type": "text/html" }, "<!doctype html><title>blank</title>");
    if (url.pathname === "/__lab/ev" && req.method === "POST") {
      try { for (const e of JSON.parse(body)) this.events.push({ host, ...e }); } catch (_) {}
      return send(res, 204, {}, "");
    }
    this.hits.push({ host, path: url.pathname, method: req.method });
    const h = this.hosts.get(host);
    if (!h) return send(res, 404, { "content-type": "text/plain" }, "no such lab host");
    const cookies = Object.fromEntries(String(req.headers.cookie || "").split(/;\s*/).filter(Boolean).map((c) => c.split("=")));
    let out;
    try { out = await h({ method: req.method, url, body, cookies, headers: req.headers }); }
    catch (e) { return send(res, 500, { "content-type": "text/plain" }, String(e && e.stack || e)); }
    if (out == null) return send(res, 404, { "content-type": "text/plain" }, "not found");
    if (typeof out === "string") out = { body: out };
    const headers = { "cache-control": "no-store", ...(out.headers || {}) };
    if (out.json !== undefined) return send(res, out.status || 200, { "content-type": "application/json", ...headers }, JSON.stringify(out.json));
    if (out.redirect) return send(res, out.status || 302, { location: out.redirect, ...headers }, "");
    if (Buffer.isBuffer(out.body)) return send(res, out.status || 200, headers, out.body);
    let html = String(out.body || "");
    if (!headers["content-type"]) {
      headers["content-type"] = "text/html; charset=utf-8";
      html = html.includes("<head>") ? html.replace("<head>", '<head><script src="/__lab/rec.js"></script>')
        : '<script src="/__lab/rec.js"></script>' + html;
    }
    return send(res, out.status || 200, headers, html);
  }

  // ---- what happened ----
  // Events whose target (or an ancestor) is data-lab=<name>; type filters ("click", "pointerdown", ...).
  ev(name, type) {
    return this.events.filter((e) => (name == null || e.lab === name || (e.labs || []).includes(name)) && (!type || e.type === type));
  }
  // Activations of a control: the clicks it received (scripted or trusted).
  clicks(name) { return this.ev(name, "click"); }
  // Any press at all: a click, or a pointer/mouse down (some controls act on pointerdown).
  pressed(name) { return this.events.filter((e) => (e.lab === name || (e.labs || []).includes(name)) && /^(click|pointerdown|mousedown|pointerup|mouseup)$/.test(e.type)); }
  hitCount(host, p, method) { return this.hits.filter((h) => h.host === host && h.path === p && (!method || h.method === method)).length; }
}

function send(res, status, headers, body) {
  res.writeHead(status, headers);
  res.end(body);
}

module.exports = { FixtureServer };
