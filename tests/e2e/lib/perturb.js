// Seeded perturbation of fixture pages. A fixture builds its HTML through a Perturb object: with no seed it is the
// plain page (identity wraps, first label, default delays); with a seed it varies what real sites vary and an engine
// must not depend on: wrapper divs, generated class names, label wording, element order, render delays, hidden
// decoys with the same label, extra iframes, and (picked by the runner) viewport, zoom and dark mode.
// The same seed always builds the same pages, so a failure prints the seed and LAB_SEED=<seed> replays it.
"use strict";

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Hidden copies of a control, the ways real pages hide things. Every one of them must never be clicked.
const DECOY_STYLES = [
  ["display-none", "display:none"],
  ["hidden-attr", null], // the hidden attribute
  ["collapsed-details", null], // inside a closed <details>
  ["zero-size-wrapper", "display:block;width:0;height:0;overflow:hidden"],
];

class Perturb {
  constructor(seed) {
    this.seed = seed == null ? null : Number(seed) >>> 0;
    this.rnd = this.seed == null ? null : mulberry32(this.seed);
    this.n = 0;
    this.notes = []; // what was varied, printed with a failure
  }
  get on() { return this.rnd !== null; }
  r() { return this.rnd ? this.rnd() : 0; }
  int(lo, hi) { return this.on ? lo + Math.floor(this.r() * (hi - lo + 1)) : lo; }
  chance(p) { return this.on && this.r() < p; }
  // One of a list of equivalent wordings; the plain page uses the first.
  pick(list, what) {
    const v = this.on ? list[Math.floor(this.r() * list.length)] : list[0];
    if (this.on && what) this.notes.push(`${what}=${JSON.stringify(v)}`);
    return v;
  }
  shuffle(arr) {
    const a = arr.slice();
    if (!this.on) return a;
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(this.r() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  }
  // A CSS-in-JS style class name (css-1x9f2a, sc-AxjAm ...).
  cls() {
    if (!this.on) return "c" + (this.n++);
    const pre = ["css-", "sc-", "_", "tw-", "MuiBox-root css-"][this.int(0, 4)];
    return pre + Math.floor(this.r() * 36 ** 6).toString(36);
  }
  // 0-3 wrapper divs around a fragment (styled-components soup).
  wrap(html) {
    const n = this.on ? this.int(0, 3) : 0;
    let out = html;
    for (let i = 0; i < n; i++) out = `<div class="${this.cls()}">${out}</div>`;
    return out;
  }
  // A render delay in ms: the plain page uses `plain`, a seeded one anything from 0 to max.
  delay(plain = 0, max = 2000) { return this.on ? this.int(0, max) : plain; }
  // Hidden copies of a control (same tag, same label, data-lab=decoy). count 0 on the plain page.
  decoys(tag, label, attrs = "") {
    if (!this.on || !this.chance(0.7)) return "";
    const out = [];
    for (let i = this.int(1, 2); i > 0; i--) {
      const [kind, style] = DECOY_STYLES[this.int(0, DECOY_STYLES.length - 1)];
      const el = `<${tag} data-lab="decoy" data-decoy="${kind}" ${attrs}${style ? ` style="${style}"` : ""}${kind === "hidden-attr" ? " hidden" : ""}>${label}</${tag}>`;
      out.push(kind === "collapsed-details" ? `<details><summary>More</summary>${el}</details>`
        : kind === "zero-size-wrapper" ? `<div style="${style}">${el.replace(` style="${style}"`, "")}</div>` : el);
      this.notes.push(`decoy:${kind}:${label}`);
    }
    return out.join("");
  }
  // Same-origin and third-party-looking iframes that have nothing to do with the flow.
  iframes() {
    if (!this.on || !this.chance(0.5)) return "";
    const n = this.int(1, 2);
    this.notes.push(`iframes:${n}`);
    return Array.from({ length: n }, (_, i) => i % 2
      ? `<iframe src="about:blank" title="chat widget" style="position:fixed;bottom:0;right:0;width:60px;height:60px;border:0"></iframe>`
      : `<iframe src="/__lab/blank" title="analytics" style="width:1px;height:1px;border:0;position:absolute;left:-50px"></iframe>`).join("");
  }
  // Page-level look: zoom and dark mode (CSS), set once per page.
  pageStyle() {
    if (!this.on) return "";
    const zoom = this.pick([1, 1, 0.8, 1.25, 1.5], "zoom");
    const dark = this.chance(0.4);
    if (dark) this.notes.push("dark");
    return `<style>${zoom !== 1 ? `html{zoom:${zoom}}` : ""}${dark ? "body{background:#111;color:#eee}button{background:#333;color:#eee}" : ""}</style>`;
  }
  // Browser-level variation for a whole run: viewport, device scale and color scheme.
  static browserOpts(seed) {
    const p = new Perturb(seed);
    const viewport = p.pick([{ width: 1280, height: 800 }, { width: 1440, height: 900 }, { width: 1024, height: 700 }, { width: 800, height: 900 }], "viewport");
    return { viewport, deviceScaleFactor: p.pick([1, 2], "dpr"), colorScheme: p.pick(["light", "dark"], "scheme"), notes: p.notes };
  }
}

module.exports = { Perturb, mulberry32 };
