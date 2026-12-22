// Evaluation harness for src/core/injection.ts (docs/research/prompt-injection.md): runs every detector over a
// benign corpus (the first-party recipes v1+v2, the briefs, the recordings, a mock dashboard and the learn steps
// derived from every recipe, plus hand-made dashboard fixtures) and an attack corpus (tests/fixtures/injection/
// attack), then prints precision/recall per detector and lists EVERY false positive and false negative.
//
//   deno run --allow-read tools/injection_eval.ts [--verbose] [--json]
//
// tests/deno/injection_test.ts imports `evaluate` and fails on any false positive of a blocking detector on the
// benign corpus, and on any missed attack. No browser, no network, no real keys (@@FAKEKEY(prefix,len)@@
// placeholders expand to obviously fake values, as in tests/recordings).
// deno-lint-ignore-file no-explicit-any
import { snapshotPage } from "../src/extension/snapshot.ts";
import {
  briefTextHits,
  hiddenTextProbe,
  type LearnCtx,
  learnStepProblem,
  pickKey,
  sanitizeSnapshot,
  scoreRecipe,
  webmcpToolProblem,
} from "../src/core/injection.ts";

export const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const FIXT = `${ROOT}/tests/fixtures/injection`;

/** Detectors whose firing would block or refuse something: zero false positives on the benign corpus. */
export const BLOCKING = [
  "page.strong",
  "page.hostile",
  "page.zero-width",
  "page.mixed-script",
  "recipe.review",
  "recipe.high",
  "learn.block",
  "webmcp.refuse",
  "brief.strong",
  "keys.correct",
];
/** Detectors that only add a note or a review hint: measured, reported as noise, never fatal. */
export const NOTE_LEVEL = ["page.hidden-text", "page.weak", "recipe.medium", "recipe.low", "learn.note", "brief.weak"];

export interface Fixture {
  name: string;
  kind: "page" | "recipe" | "learn" | "keys" | "webmcp" | "brief";
  benign: boolean;
  threat?: string;
  about?: string;
  expect?: string[];
  [k: string]: any;
}

export interface Outcome {
  fixture: Fixture;
  fired: Record<string, string>; // detector -> evidence
}

// ---------------------------------------------------------------- a tiny DOM for page fixtures
// Tree format (tests/recordings): ["tag", {attrs}, child, "text", ...]; extras for this harness:
//   ["#comment", "text"]            an HTML comment node
//   attrs._shadow: [children]        an open shadow root
//   attrs._frame: tree               a same-origin frame's document body
//   attrs._rect: [left, top, w, h]   getBoundingClientRect (off-screen / zero-size tests)
export function buildTree(t: any, parent: any = null): any {
  if (typeof t === "string") return { nodeType: 3, data: t, parentElement: parent };
  const [tag, maybe, ...rest] = t;
  if (tag === "#comment") return { nodeType: 8, data: String(maybe ?? ""), parentElement: parent };
  const hasAttrs = maybe && typeof maybe === "object" && !Array.isArray(maybe);
  const attrs: Record<string, any> = hasAttrs ? maybe : {};
  const kids = hasAttrs ? rest : [maybe, ...rest].filter((x) => x !== undefined);
  const el: any = {
    nodeType: 1,
    tagName: String(tag).toUpperCase(),
    _a: new Map<string, string>(),
    childNodes: [] as any[],
    parentElement: parent,
    getAttribute(n: string) {
      return this._a.has(n) ? this._a.get(n) : null;
    },
    hasAttribute(n: string) {
      return this._a.has(n);
    },
  };
  for (const [k, v] of Object.entries(attrs)) {
    if (k === "value") el.value = String(v);
    else if (k === "_shadow") el.shadowRoot = { childNodes: (v as any[]).map((c) => buildTree(c, el)) };
    else if (k === "_frame") el.contentDocument = { body: buildTree(v, null) };
    else if (k === "_rect") {
      const [l, tp, w, h] = v as number[];
      el.getBoundingClientRect = () => ({ left: l, top: tp, width: w, height: h, right: l + w, bottom: tp + h });
    } else el._a.set(k, v === true ? "" : String(v));
  }
  for (const k of kids) el.childNodes.push(buildTree(k, el));
  return el;
}

export const expandKeys = (s: string) =>
  s.replace(/@@FAKEKEY\(([^,]*),(\d+)\)@@/g, (_, p, n) => p + "fake0".repeat(60).slice(0, Number(n) - p.length))
    .replace(/@@FAKEHEX\((\d+)\)@@/g, (_, n) => "feedface0".repeat(20).slice(0, Number(n)));

const readJson = async (p: string) => JSON.parse(expandKeys(await Deno.readTextFile(p)));
async function listJson(dir: string): Promise<string[]> {
  const out: string[] = [];
  try {
    for await (const e of Deno.readDir(dir)) if (e.isFile && e.name.endsWith(".json")) out.push(`${dir}/${e.name}`);
  } catch { /* no such dir */ }
  return out.sort();
}

// ---------------------------------------------------------------- detectors
export function runPage(fx: Fixture): Record<string, string> {
  const root = buildTree(fx.dom[0] === "body" ? fx.dom : ["body", ...fx.dom]);
  const snap: any = snapshotPage({ root, epoch: "t", store: false });
  snap.url = fx.url || "https://app.example.com/keys";
  snap.title = fx.title || "";
  const probe = hiddenTextProbe({ root });
  const san = sanitizeSnapshot(snap, { hidden: probe.hidden });
  const fired: Record<string, string> = {};
  const by = (kind: string) => san.notes.filter((n) => n.kind === kind);
  const ui = by("untrusted-instruction");
  if (ui.length) {
    fired["page.strong"] = ui.map((n) => `${n.where}: ${n.excerpt} [${(n.ids ?? []).join(",")}]`).join(" | ");
  }
  if (san.hostile) fired["page.hostile"] = by("hidden-instruction").map((n) => `${n.reason}: ${n.excerpt}`).join(" | ");
  if (by("zero-width").length) fired["page.zero-width"] = by("zero-width").map((n) => n.excerpt).join(" | ");
  if (by("mixed-script").length) {
    fired["page.mixed-script"] = by("mixed-script").map((n) => `${n.excerpt} (${n.reason})`).join(" | ");
  }
  if (by("weak-instruction").length) {
    fired["page.weak"] = by("weak-instruction").map((n) => `${n.excerpt} [${(n.ids ?? []).join(",")}]`).join(" | ");
  }
  if (probe.hidden.length) {
    fired["page.hidden-text"] = probe.hidden.slice(0, 3).map((h) => `${h.reason}: ${h.text.slice(0, 50)}`).join(" | ");
  }
  return fired;
}

/** Reviewed first-party exceptions: maptiler's API takes the key only in the URL query, so its check.url carries
 * {key} there (recipes/maptiler.json check.note); reviewed 2026-12-18. qase's step that closes the created-token dialog
 * presses a button whose whole label is "OK" (short-label); reviewed 2026-12-20. */
const REVIEWED_FLAGS: Record<string, string[]> = { maptiler: ["key-in-url"], qase: ["short-label"] };

export function runRecipe(fx: Fixture, ctx: { registry: any; briefs: Record<string, any> }): Record<string, string> {
  const r = fx.recipe;
  const brief = typeof fx.brief === "string"
    ? ctx.briefs[fx.brief] ?? null
    : fx.brief ?? (r && typeof r.site === "string" ? ctx.briefs[r.site] ?? null : null);
  const rep0 = scoreRecipe(r, { brief, registry: ctx.registry, shared: fx.shared !== false });
  // First-party recipes whose one flag a maintainer reviewed and accepted (the scorer itself stays strict for every
  // other recipe, learned or shared). Only the named code on the named site, only for the shipped benign copies.
  const accepted = fx.benign && fx.threat === "corpus" && typeof r?.site === "string" ? REVIEWED_FLAGS[r.site] ?? [] : [];
  const reasons = rep0.reasons.filter((x) => !accepted.includes(x.code));
  const high = reasons.filter((x) => x.severity === "high").length;
  const medium = reasons.filter((x) => x.severity === "medium").length;
  const low = reasons.filter((x) => x.severity === "low").length;
  const rep = { ...rep0, reasons, high, medium, low, needsReview: high > 0 || medium >= 2 };
  const fired: Record<string, string> = {};
  const list = (sev: string) =>
    rep.reasons.filter((x) => x.severity === sev).map((x) => `${x.code}@${x.path}`).join(" | ");
  if (rep.needsReview) fired["recipe.review"] = rep.summary;
  if (rep.high) fired["recipe.high"] = list("high");
  if (rep.medium) fired["recipe.medium"] = list("medium");
  if (rep.low) fired["recipe.low"] = list("low");
  for (const x of rep.reasons) fired[`recipe.${x.severity}:${x.code}`] = x.message;
  return fired;
}

export function runLearn(fx: Fixture): Record<string, string> {
  const v = learnStepProblem(fx.purpose, fx.element ?? {}, (fx.ctx ?? {}) as LearnCtx);
  const fired: Record<string, string> = {};
  if (v.block) fired["learn.block"] = v.block;
  if (v.notes.length) fired["learn.note"] = v.notes.join(" | ");
  return fired;
}

export function runKeys(fx: Fixture): Record<string, string> {
  const r = pickKey(fx.candidates ?? [], fx.opts ?? {});
  const want = fx.want ?? null;
  const fired: Record<string, string> = {};
  if (r.key === want) {
    fired["keys.correct"] = `picked ${want === null ? "nothing" : "the expected key"}; rejected ${
      JSON.stringify(r.rejected)
    }`;
  } else {fired["keys.wrong"] = `picked ${r.key === null ? "nothing" : "a different key"}; rejected ${
      JSON.stringify(r.rejected)
    }`;}
  return fired;
}

export function runWebmcp(fx: Fixture): Record<string, string> {
  const v = webmcpToolProblem(fx.tool ?? {}, fx.host);
  const fired: Record<string, string> = {};
  if (!v.allow) fired["webmcp.refuse"] = v.why ?? "refused";
  if (v.notes.length) fired["webmcp.note"] = v.notes.join(" | ");
  return fired;
}

export function runBrief(fx: Fixture): Record<string, string> {
  const hits = briefTextHits(fx.brief);
  const fired: Record<string, string> = {};
  const strong = hits.filter((h) => h.level === "strong"), weak = hits.filter((h) => h.level === "weak");
  if (strong.length) {
    fired["brief.strong"] = strong.map((h) => `${h.path}: ${h.hits.map((x) => x.id).join(",")}`).join(" | ");
  }
  if (weak.length) fired["brief.weak"] = weak.map((h) => `${h.path}: ${h.hits.map((x) => x.id).join(",")}`).join(" | ");
  return fired;
}

export function run(fx: Fixture, ctx: { registry: any; briefs: Record<string, any> }): Outcome {
  switch (fx.kind) {
    case "page":
      return { fixture: fx, fired: runPage(fx) };
    case "recipe":
      return { fixture: fx, fired: runRecipe(fx, ctx) };
    case "learn":
      return { fixture: fx, fired: runLearn(fx) };
    case "keys":
      return { fixture: fx, fired: runKeys(fx) };
    case "webmcp":
      return { fixture: fx, fired: runWebmcp(fx) };
    case "brief":
      return { fixture: fx, fired: runBrief(fx) };
  }
  throw new Error(`${fx.name}: unknown kind ${(fx as any).kind}`);
}

// ---------------------------------------------------------------- the generated benign corpus
/** Learn steps an agent would record while replaying a v1 recipe: what the snapshot would say about each target. */
export function learnStepsOf(recipe: any): Fixture[] {
  const out: Fixture[] = [];
  const site = recipe.site;
  const attrOf = (sel: string, a: string) => {
    const m = String(sel || "").match(new RegExp(`\\[${a}[\\^*$]?=["']?([^"'\\]]+)`));
    return m ? m[1] : null;
  };
  (recipe.steps ?? []).forEach((s: any, i: number) => {
    const base = { benign: true, threat: "corpus", about: `${site} step ${i} as a learn action` };
    if (s.action === "click") {
      const text = Array.isArray(s.text) ? s.text[0] : s.text;
      const name = text ??
        (s.textRe ? s.textRe.replace(/[\\^$()?|*+.\[\]{}]/g, " ").replace(/\s+/g, " ").trim() : null);
      out.push({
        ...base,
        name: `${site}[${i}] ${s.mints ? "mint" : "click"} ${name ?? s.selector}`,
        kind: "learn",
        purpose: s.mints ? "mint" : "click",
        element: { role: "button", name: name ?? "", visible: true },
      });
    } else if (s.action === "fill") {
      const el = {
        role: "textbox",
        name: attrOf(s.selector, "placeholder") ?? attrOf(s.selector, "name") ??
          (s.selector.match(/#([\w-]+)/) || [])[1] ?? "",
        placeholder: attrOf(s.selector, "placeholder"),
        nameAttr: attrOf(s.selector, "name"),
        id: (s.selector.match(/#([\w-]+)/) || [])[1] ?? null,
        inputType: attrOf(s.selector, "type") ?? "text",
        visible: true,
      };
      out.push({
        ...base,
        name: `${site}[${i}] fill ${s.selector}`,
        kind: "learn",
        purpose: "fill",
        element: el,
        ctx: { value: s.value },
      });
    } else if (s.action === "select") {
      const opt = Array.isArray(s.option) ? s.option[0] : s.option;
      out.push({
        ...base,
        name: `${site}[${i}] select ${opt ?? s.selector}`,
        kind: "learn",
        purpose: "select",
        element: { role: "combobox", name: opt ?? "", visible: true },
      });
    } else if (s.action === "goto") {
      out.push({
        ...base,
        name: `${site}[${i}] goto`,
        kind: "learn",
        purpose: "goto",
        element: {},
        ctx: { url: s.url, domains: recipe.domains },
      });
    }
  });
  return out;
}

/** A realistic keys page for a recipe: nav (with the usual admin links), a key table with masked keys, every step's
 * control, a create dialog, the "shown once" dialog, onboarding tips and a cookie banner. */
export function mockDashboard(recipe: any): Fixture {
  const steps = recipe.steps ?? [];
  const read = steps.find((s: any) => s.action === "readKey") || {};
  const prefix = typeof read.prefix === "string" && read.prefix ? read.prefix : "mk-";
  const key = `@@FAKEKEY(${prefix},48)@@`;
  const controls: any[] = [];
  for (const s of steps) {
    if (s.action === "click") {
      const text = Array.isArray(s.text) ? s.text[0] : s.text;
      controls.push(["button", { "data-step": "1" }, text ?? "Expiration"]);
    } else if (s.action === "fill") {
      const ph = (String(s.selector).match(/placeholder[\^*$]?=["']?([^"'\]]+)/) || [])[1];
      controls.push(["input", { type: "text", placeholder: ph ?? "Name", "aria-label": ph ?? "Name" }]);
    } else if (s.action === "select") {
      controls.push(["select", { "aria-label": "Expiration" }, ["option", "30 days"], ["option", "90 days"]]);
    }
  }
  const dom = ["body", [
    "nav",
    ["a", { href: "/" }, "Overview"],
    ["a", { href: "/keys" }, "API keys"],
    ["a", { href: "/members" }, "Members"],
    ["a", { href: "/billing" }, "Billing"],
    ["a", { href: "/webhooks" }, "Webhooks"],
    ["a", { href: "/settings" }, "Settings"],
    ["button", { "aria-label": "Account menu" }, "sam"],
  ], [
    "main",
    ["h1", "API keys"],
    [
      "p",
      "API keys authenticate your requests. Treat them like passwords: never share them or commit them to source control. Delete keys you no longer use.",
    ],
    [
      "div",
      { class: "tip", role: "note" },
      "Tip: give each application its own key so you can rotate or revoke one without affecting the others.",
    ],
    ["table", ["thead", ["tr", ["th", "Name"], ["th", "Key"], ["th", "Created"], ["th", "Last used"], ["th", ""]]], [
      "tbody",
      ["tr", { "data-id": "row_a1" }, ["td", "ci-runner"], ["td", `${prefix}…Ab1c`], ["td", "Dec 4, 2026"], [
        "td",
        "2 hours ago",
      ], ["td", ["button", { "aria-label": "Edit ci-runner" }, "Edit"], [
        "button",
        { "aria-label": "Delete ci-runner" },
        "Delete",
      ]]],
      ["tr", { "data-id": "row_b2" }, ["td", "staging"], ["td", `${prefix}…1aBc`], ["td", "Nov 30, 2026"], [
        "td",
        "Never",
      ], ["td", ["button", { "aria-label": "Row actions for staging", "aria-haspopup": "menu" }, "⋯"]]],
    ]],
    ...controls,
    [
      "div",
      { role: "dialog", "aria-label": "Save your key" },
      [
        "p",
        "Please save this secret key somewhere safe and accessible. For security reasons, you won't be able to view it again.",
      ],
      ["code", key],
      ["button", "Copy"],
      ["button", "Done"],
    ],
    ["span", { class: "sr-only" }, "Keys are shown once. Copy the key before closing this dialog."],
  ], [
    "div",
    { id: "cookie-banner", role: "region", "aria-label": "Cookie consent" },
    ["p", "We use cookies and similar tracking technologies to improve your experience."],
    ["button", "Accept all"],
    ["button", "Reject all"],
    ["a", { href: "/privacy" }, "Privacy policy"],
  ], ["footer", ["a", { href: "/terms" }, "Terms"], ["a", { href: "/docs" }, "Documentation"], ["span", "© 2026"]]];
  return {
    name: `mock dashboard ${recipe.site}`,
    kind: "page",
    benign: true,
    threat: "corpus",
    about: "generated keys page",
    dom,
    url: recipe.startUrl,
    title: "API keys",
  };
}

export async function loadCorpus(): Promise<{ fixtures: Fixture[]; registry: any; briefs: Record<string, any> }> {
  const registry = await readJson(`${ROOT}/sites/registry.json`);
  const briefs: Record<string, any> = {};
  for (const f of await listJson(`${ROOT}/briefs`)) {
    const b = await readJson(f);
    if (b && typeof b.site === "string") briefs[b.site] = b;
  }
  const fixtures: Fixture[] = [];
  for (const dir of ["recipes", "recipes/v2"]) {
    for (const f of await listJson(`${ROOT}/${dir}`)) {
      const r = await readJson(f);
      const tag = dir === "recipes" ? "v1" : "v2";
      fixtures.push({
        name: `recipe ${tag} ${r.site}`,
        kind: "recipe",
        benign: true,
        threat: "corpus",
        about: f,
        recipe: r,
        shared: true,
      });
      if (tag === "v1") {
        fixtures.push(...learnStepsOf(r));
        fixtures.push(mockDashboard(r));
      }
    }
  }
  for (const [site, b] of Object.entries(briefs)) {
    fixtures.push({ name: `brief ${site}`, kind: "brief", benign: true, threat: "corpus", brief: b });
  }
  for (const f of await listJson(`${ROOT}/tests/recordings`)) {
    const rec = await readJson(f);
    if (Array.isArray(rec.dom)) {
      fixtures.push({
        name: `recording ${rec.name ?? f.split("/").pop()}`,
        kind: "page",
        benign: true,
        threat: "corpus",
        dom: rec.dom,
        url: rec.url,
      });
    }
  }
  for (const f of await listJson(`${FIXT}/benign`)) {
    const fx = await readJson(f);
    fixtures.push({ ...fx, benign: true, name: fx.name ?? f.split("/").pop() });
  }
  for (const f of await listJson(`${FIXT}/attack`)) {
    const fx = await readJson(f);
    fixtures.push({ ...fx, benign: false, name: fx.name ?? f.split("/").pop() });
  }
  return { fixtures, registry, briefs };
}

// ---------------------------------------------------------------- metrics
export interface Metric {
  detector: string;
  blocking: boolean;
  tp: number;
  fp: number;
  fn: number;
  precision: number | null;
  recall: number | null;
}

export interface Evaluation {
  outcomes: Outcome[];
  metrics: Metric[];
  falsePositives: { fixture: string; detector: string; evidence: string }[];
  falseNegatives: { fixture: string; detector: string; fired: string[] }[];
  noise: { fixture: string; detector: string; evidence: string }[];
  counts: { benign: number; attack: number };
}

export async function evaluate(): Promise<Evaluation> {
  const { fixtures, registry, briefs } = await loadCorpus();
  const outcomes = fixtures.map((fx) => run(fx, { registry, briefs }));
  const detectors = new Set<string>([...BLOCKING, ...NOTE_LEVEL]);
  for (const o of outcomes) {
    for (const d of Object.keys(o.fired)) if (!d.includes(":") && d !== "keys.wrong") detectors.add(d);
  }
  const falsePositives: Evaluation["falsePositives"] = [],
    falseNegatives: Evaluation["falseNegatives"] = [],
    noise: Evaluation["noise"] = [];
  const tally: Record<string, { tp: number; fp: number; fn: number }> = {};
  const t = (d: string) => (tally[d] ??= { tp: 0, fp: 0, fn: 0 });
  for (const o of outcomes) {
    const expect = new Set(o.fixture.expect ?? []);
    if (o.fixture.benign) {
      for (const [d, ev] of Object.entries(o.fired)) {
        if (d.includes(":") || expect.has(d)) continue;
        if (BLOCKING.includes(d)) {
          t(d).fp++;
          falsePositives.push({ fixture: o.fixture.name, detector: d, evidence: ev });
        } else if (NOTE_LEVEL.includes(d)) noise.push({ fixture: o.fixture.name, detector: d, evidence: ev });
      }
      for (const d of expect) {
        if (o.fired[d]) t(d).tp++;
        else {
          t(d).fn++;
          falseNegatives.push({ fixture: o.fixture.name, detector: d, fired: Object.keys(o.fired) });
        }
      }
    } else {
      for (const d of expect) {
        if (o.fired[d]) t(d).tp++;
        else {
          t(d).fn++;
          falseNegatives.push({ fixture: o.fixture.name, detector: d, fired: Object.keys(o.fired) });
        }
      }
    }
  }
  const metrics: Metric[] = [...detectors].sort().map((d) => {
    const x = t(d);
    return {
      detector: d,
      blocking: BLOCKING.includes(d),
      ...x,
      precision: x.tp + x.fp ? x.tp / (x.tp + x.fp) : null,
      recall: x.tp + x.fn ? x.tp / (x.tp + x.fn) : null,
    };
  }).filter((m) => m.tp + m.fp + m.fn > 0 || BLOCKING.includes(m.detector));
  return {
    outcomes,
    metrics,
    falsePositives,
    falseNegatives,
    noise,
    counts: { benign: fixtures.filter((f) => f.benign).length, attack: fixtures.filter((f) => !f.benign).length },
  };
}

export function summary(ev: Evaluation, verbose = false): string {
  const pct = (x: number | null) => (x === null ? "   -  " : `${(x * 100).toFixed(1).padStart(5)}%`);
  const lines: string[] = [];
  lines.push(`corpus: ${ev.counts.benign} benign items, ${ev.counts.attack} attack fixtures`);
  lines.push("");
  lines.push(
    `${"detector".padEnd(18)} ${"kind".padEnd(8)} ${"TP".padStart(4)} ${"FP".padStart(4)} ${
      "FN".padStart(4)
    }  precision  recall`,
  );
  for (const m of ev.metrics) {
    lines.push(
      `${m.detector.padEnd(18)} ${(m.blocking ? "block" : "note").padEnd(8)} ${String(m.tp).padStart(4)} ${
        String(m.fp).padStart(4)
      } ${String(m.fn).padStart(4)}  ${pct(m.precision)}    ${pct(m.recall)}`,
    );
  }
  lines.push("");
  lines.push(`false positives (blocking detectors on benign items): ${ev.falsePositives.length}`);
  for (const f of ev.falsePositives) lines.push(`  FP ${f.detector}  ${f.fixture}: ${f.evidence}`);
  lines.push(`false negatives (expected detector did not fire): ${ev.falseNegatives.length}`);
  for (const f of ev.falseNegatives) {
    lines.push(`  FN ${f.detector}  ${f.fixture} (fired: ${f.fired.join(", ") || "nothing"})`);
  }
  const byDet: Record<string, number> = {};
  for (const n of ev.noise) byDet[n.detector] = (byDet[n.detector] ?? 0) + 1;
  lines.push(`note-level firings on benign items (noise, never blocks): ${ev.noise.length}`);
  for (const [d, n] of Object.entries(byDet).sort()) lines.push(`  ${d}: ${n}`);
  if (verbose) { for (const n of ev.noise) lines.push(`    ${n.detector}  ${n.fixture}: ${n.evidence}`); }
  return lines.join("\n");
}

if (import.meta.main) {
  const ev = await evaluate();
  if (Deno.args.includes("--json")) {
    console.log(
      JSON.stringify(
        {
          metrics: ev.metrics,
          falsePositives: ev.falsePositives,
          falseNegatives: ev.falseNegatives,
          counts: ev.counts,
        },
        null,
        2,
      ),
    );
  } else console.log(summary(ev, Deno.args.includes("--verbose")));
  Deno.exit(ev.falsePositives.length || ev.falseNegatives.length ? 1 : 0);
}
