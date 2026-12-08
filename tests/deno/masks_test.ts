// src/core/masks.ts against tests/fixtures/masks/reference.ts (the research reference, as an oracle): every
// parse/fit vector and grading case, a cross product of vector displays × every catalog type's fake value,
// generated displays, random grading matrices, and grade()'s §4.2 match records.
import { expandFakeSpec, type KeyType } from "../../src/core/catalog.ts";
import {
  type Candidate,
  fits,
  grade,
  gradeMatrix,
  type MaskKeyType,
  parseDisplay,
  type ParsedMask,
  pyRound1,
  type SiteRow,
} from "../../src/core/masks.ts";
import { assert, assertEquals } from "./_assert.ts";
import { catalog, FIX, refOracle, rng } from "./_masks_helpers.ts";

const VEC = JSON.parse(await Deno.readTextFile(`${FIX}/masks/vectors.json`));

function withOverride(kt: KeyType, o?: Record<string, unknown>): MaskKeyType {
  return o ? { ...kt, display: { ...(kt.display ?? {}), ...o } } : kt;
}

/** Reference answers as JSON: compare as JSON values (41.7 / 0.0 / null), keys and all. */
function same(ts: ParsedMask, py: unknown, msg: string) {
  assertEquals(JSON.parse(JSON.stringify(ts)), py, msg);
}

Deno.test("masks: every vectors.json parse/fit case gives the reference's answer (and the vector's expectation)", async () => {
  const cat = await catalog();
  const py = (await refOracle({ vectors: true })).vectors;
  assertEquals(py.length, VEC.vectors.length);
  assertEquals(VEC.vectors.length, 27);
  for (const [i, t] of VEC.vectors.entries()) {
    const p = py[i];
    const kt = withOverride(cat.get(t.keyType)!, t.displayOverride);
    const disp = "display" in t ? t.display : expandFakeSpec(t.displaySpec, kt as KeyType);
    assertEquals(disp, p.display, `${t.id} display`);
    const pr = parseDisplay(disp, kt);
    same(pr, p.parse, `${t.id} parse`);
    for (const [k, want] of Object.entries(t.expect)) {
      assertEquals((pr as unknown as Record<string, unknown>)[k], want, `${t.id} expect.${k}`);
    }
    const fv = (t.fits ?? []).map((s: any) => expandFakeSpec(s, kt as KeyType));
    const mv = (t.misfits ?? []).map((s: any) => expandFakeSpec(s, cat.get(s.keyType ?? t.keyType)!));
    assertEquals(fv, p.fitValues, `${t.id} fit values`);
    assertEquals(mv, p.misfitValues, `${t.id} misfit values`);
    assertEquals(fv.map((v: string) => fits(v, pr, kt)), p.fits, `${t.id} fits`);
    assertEquals(mv.map((v: string) => fits(v, pr, kt)), p.misfits, `${t.id} misfits`);
    assert(fv.every((v: string) => fits(v, pr, kt)), `${t.id}: a fit value doesn't fit`);
    assert(!mv.some((v: string) => fits(v, pr, kt)), `${t.id}: a misfit value fits`);
  }
});

Deno.test("masks: every grading case gives the reference's grade and the wanted one", async () => {
  const cases = VEC.grading;
  assertEquals(cases.length, 12);
  const py = (await refOracle({ grades: cases })).grades;
  for (const [i, g] of cases.entries()) {
    const ts = gradeMatrix(g.n, g.m, g.fit, g.bits, g);
    assertEquals(ts, py[i], `${g.id} vs reference`);
    assertEquals(ts, g.want, `${g.id} want`);
  }
});

Deno.test("masks: vector displays × every key type's fake values: fits() agrees with the reference", async () => {
  const cat = await catalog();
  const st: Record<string, string[]> = (await refOracle({ selfTests: true })).selfTests;
  for (const kt of cat.types) {
    assertEquals(kt.selfTest!.matches.map((s) => expandFakeSpec(s, kt)), st[kt.id], `${kt.id} expansion`);
  }
  const values = Object.values(st).flat();
  const reqs: { display: string; keyType: string; override?: unknown; value: string }[] = [];
  const parses: { display: string; keyType: string; override?: unknown }[] = [];
  for (const t of VEC.vectors) {
    const kt = withOverride(cat.get(t.keyType)!, t.displayOverride);
    const display = "display" in t ? t.display : expandFakeSpec(t.displaySpec, kt as KeyType);
    for (const value of values) reqs.push({ display, keyType: t.keyType, override: t.displayOverride, value });
    // the same display parsed as every other key type (prefix collisions, alphabet checks)
    for (const o of cat.types) parses.push({ display, keyType: o.id });
  }
  const py = await refOracle({ fits: reqs, parses });
  let n = 0;
  reqs.forEach((r, i) => {
    const kt = withOverride(cat.get(r.keyType)!, r.override as Record<string, unknown>);
    const ts = fits(r.value, parseDisplay(r.display, kt), kt);
    assertEquals(ts, py.fits[i] ?? false, `fit ${r.keyType} ${r.display}`);
    n++;
  });
  parses.forEach((p, i) =>
    same(parseDisplay(p.display, cat.get(p.keyType)!), py.parses[i], `${p.keyType} ${p.display}`)
  );
  assert(n > 1500 && parses.length > 1500);
});

const GLYPHS = ["*", "**********", "•••", "●●", "...", "....", "…", " … ", "…****", "·∙◦⋅", "\u200b**\u200b", "xxxxx"];

Deno.test("masks: generated displays (heads, tails, glyphs, folding, x-runs, zero-width) parse and fit as the reference", async () => {
  const cat = await catalog();
  const st: Record<string, string[]> = (await refOracle({ selfTests: true })).selfTests;
  const R = rng(20261205);
  const parses: { display: string; keyType: string; override?: Record<string, unknown> }[] = [];
  const fitReqs: { display: string; keyType: string; override?: Record<string, unknown>; value: string }[] = [];
  for (const kt of cat.types) {
    for (const v of st[kt.id]) {
      for (let k = 0; k < 12; k++) {
        const pre = kt.prefixes.find((p) => v.startsWith(p)) ?? "";
        const body = v.slice(pre.length);
        const h = R.int(Math.min(9, body.length));
        const t = R.int(Math.min(6, body.length - h));
        let display = pre.slice(0, R.int(3) ? pre.length : R.int(pre.length + 1)) + body.slice(0, h) + R.pick(GLYPHS) +
          (R.int(5) ? "" : body.slice(h, h + 2) + R.pick(GLYPHS)) + body.slice(body.length - t);
        const override: Record<string, unknown> = {};
        if (!R.int(4)) {
          override.caseFolded = true;
          display = R.int(2) ? display.toUpperCase() : display.toLowerCase();
        }
        if (!R.int(5)) override.xIsMask = true;
        if (!R.int(6)) override.maskCountExact = true;
        if (!R.int(8)) override.shape = "LABEL_PLUS_TAIL";
        if (!R.int(10)) display = `my key (${body.slice(-3)})`;
        if (!R.int(10)) display = ` ${display}\u2060 `;
        const o = Object.keys(override).length ? override : undefined;
        parses.push({ display, keyType: kt.id, override: o });
        const other = R.pick(cat.types);
        parses.push({ display, keyType: other.id });
        const mutated = v.slice(0, -1) + (v.endsWith("0") ? "1" : "0");
        for (const value of [v, mutated, R.pick(Object.values(st).flat())]) {
          fitReqs.push({ display, keyType: kt.id, override: o, value });
        }
      }
    }
  }
  const py = await refOracle({ parses, fits: fitReqs });
  parses.forEach((p, i) =>
    same(parseDisplay(p.display, withOverride(cat.get(p.keyType)!, p.override)), py.parses[i], JSON.stringify(p))
  );
  let crashes = 0;
  fitReqs.forEach((f, i) => {
    const kt = withOverride(cat.get(f.keyType)!, f.override);
    if (py.fits[i] === null) crashes++;
    assertEquals(fits(f.value, parseDisplay(f.display, kt), kt), py.fits[i] ?? false, JSON.stringify(f.display));
  });
  assert(parses.length > 1000 && fitReqs.length > 2000);
  assertEquals(crashes, 0);
});

Deno.test("masks: random grading matrices give the reference's grade", async () => {
  const R = rng(7);
  const BITS = [0, 12, 16, 19.9, 20, 23.8, 26.6, 28, 30, 36, 41.7, 64];
  const cases = [];
  for (let k = 0; k < 600; k++) {
    const n = 1 + R.int(6), m = 1 + R.int(6);
    const fit = Array.from(
      { length: R.int(n + 1) },
      () => Array.from({ length: R.int(m + 1) }, () => R.int(3) ? 0 : 1),
    );
    cases.push({
      n,
      m,
      fit,
      bits: R.pick(BITS),
      hardConflict: !R.int(5),
      softConflict: !R.int(4),
      exact: !R.int(12),
    });
  }
  const py = (await refOracle({ grades: cases })).grades;
  cases.forEach((g, i) => assertEquals(gradeMatrix(g.n, g.m, g.fit, g.bits, g), py[i], JSON.stringify(g)));
  assertEquals([0.25, 0.75, 2.25, 41.65, 29.75, 1.45].map(pyRound1), [0.2, 0.8, 2.2, 41.6, 29.8, 1.4]);
});

// ---- grade(): records ----

const NOW = "2026-12-05T09:01:00Z";

async function lumaValues() {
  const cat = await catalog();
  const kt = cat.get("luma.api")!;
  const v = (head: string) => expandFakeSpec({ head, len: 50 }, kt);
  return { cat, kt, v };
}

function noValues(records: unknown, values: string[]) {
  const s = JSON.stringify(records);
  for (const v of values) assert(!s.includes(v), "a match record holds a value");
}

Deno.test("grade: the §3.5 Luma example is STRONG with §4.2 evidence; records never hold a value", async () => {
  const { cat, v } = await lumaValues();
  const a = v("Fk7Qz2a"), b = v("Pq81Zz0");
  const cands: Candidate[] = [
    { value: a, keyType: "luma.api", place: { kind: "env", pointer: { project: "p_1", var: "LUMA_API_KEY" } } },
    { value: a, keyType: "luma.api", place: { kind: "env", pointer: { project: "p_2", var: "LUMA_API_KEY" } } },
    { value: b, keyType: "luma.api", place: { store: "1password", name: "luma old" } },
  ];
  const rows: SiteRow[] = [
    { entry: "k_1", keyType: "luma.api", display: "luma-api-Fk7Qz2a**********", created: "2026-11-02T10:31:00Z" },
    { entry: "k_2", keyType: "luma.api", display: "luma-api-AAAAAAA**********" },
    { entry: "k_3", keyType: "luma.api", display: "luma-api-BBBBBBB**********" },
  ];
  const recs = grade(cands, rows, (id) => cat.get(id), { now: NOW });
  noValues(recs, [a, b]);
  assertEquals(recs.length, 2, "one candidate per distinct value");
  const [ra, rb] = recs;
  assertEquals(ra.entry, "k_1");
  assertEquals(ra.grade, "STRONG");
  assertEquals(ra.candidate.places.length, 2);
  assertEquals(ra.evidence.find((e) => e.type === "mask-fit"), { type: "mask-fit", bits: 41.7, shape: "PREFIX_HEAD" });
  const u = ra.evidence.find((e) => e.type === "uniqueness")!;
  assertEquals([u.n, u.m, u.rivals], [2, 3, 0]);
  assert((u.eFalse as number) < 1e-11);
  assertEquals(ra.evidence.find((e) => e.type === "time"), { type: "time", result: "absent" });
  assertEquals(ra.matcher, 1);
  assertEquals(ra.computedAt, NOW);
  assertEquals([rb.entry, rb.grade], [null, "NONE"]);
});

Deno.test("grade: AMBIGUOUS both ways, CONFLICT by git time or value-derived id, soft mtime/label → PROBABLE, partial cap", async () => {
  const { cat, v } = await lumaValues();
  const lt = (id: string) => cat.get(id);
  const a = v("Fk7Qz2a"), b = v("Fk7Qz2b");
  const place = { kind: "env", pointer: { project: "p_1", var: "LUMA_API_KEY" } };
  // prefix-only display: one value fits two rows
  let r = grade(
    [{ value: a, keyType: "luma.api", place }],
    [
      { entry: "k_1", keyType: "luma.api", display: "luma-api-••••" },
      { entry: "k_2", keyType: "luma.api", display: "luma-api-••••" },
    ],
    lt,
    { now: NOW },
  );
  assertEquals(r.map((x) => [x.entry, x.grade, x.alternatives]), [["k_1", "AMBIGUOUS", ["k_2"]], [
    "k_2",
    "AMBIGUOUS",
    ["k_1"],
  ]]);
  // two values fit one row
  r = grade(
    [{ value: a, keyType: "luma.api", place }, { value: b, keyType: "luma.api", place: { history: "zsh" } }],
    [
      { entry: "k_1", keyType: "luma.api", display: "luma-api-Fk7Qz…" },
    ],
    lt,
    { now: NOW },
  );
  assertEquals(r.map((x) => x.grade), ["AMBIGUOUS", "AMBIGUOUS"]);
  const row = { entry: "k_1", keyType: "luma.api", display: "luma-api-Fk7Qz2a***", created: "2026-11-20T00:00:00Z" };
  const seen = (
    at: string,
    source: "git" | "mtime",
  ) => [{ value: a, keyType: "luma.api", place, firstSeen: { at, source } }];
  assertEquals(grade(seen("2026-11-10T00:00:00Z", "git"), [row], lt, { now: NOW })[0].grade, "CONFLICT");
  assertEquals(grade(seen("2026-11-18T12:00:00Z", "git"), [row], lt, { now: NOW })[0].grade, "STRONG", "within 48 h");
  assertEquals(grade(seen("2026-11-10T00:00:00Z", "mtime"), [row], lt, { now: NOW })[0].grade, "PROBABLE");
  const t = grade(seen("2026-11-21T00:00:00Z", "git"), [row], lt, { now: NOW })[0].evidence.find((e) =>
    e.type === "time"
  );
  assertEquals(t, { type: "time", result: "consistent", localFirstSeen: "git", deltaDays: 1 });
  const labelled = [{ value: a, keyType: "luma.api", place, label: "ci runner" }];
  assertEquals(grade(labelled, [{ ...row, siteLabel: "prod" }], lt, { now: NOW })[0].grade, "PROBABLE");
  assertEquals(grade(labelled, [{ ...row, siteLabel: "CI_Runner" }], lt, { now: NOW })[0].grade, "STRONG");
  assertEquals(grade(labelled, [row], lt, { now: NOW, partial: true })[0].grade, "PROBABLE");
  const dead = grade(labelled, [{ ...row, status: "revoked" }], lt, { now: NOW })[0];
  assertEquals(dead.evidence.at(-1), { type: "status", status: "revoked", note: "fits a dead key" });
  noValues(r, [a, b]);
});

Deno.test("grade: ID_VISIBLE / value-derived ids are EXACT (AWS, z.ai); a differing value-derived id is CONFLICT", async () => {
  const cat = await catalog();
  const lt = (id: string) => cat.get(id);
  const aws = cat.get("aws.accesskey.id")!;
  const id1 = expandFakeSpec({ len: 20 }, aws), id2 = expandFakeSpec({ len: 20, head: "ZZZZ" }, aws);
  const place = { kind: "env", pointer: { project: "p_1", var: "AWS_ACCESS_KEY_ID" } };
  // the AWS console shows the full id: the row's display parses as ID_VISIBLE
  let r = grade(
    [{ value: id1, keyType: "aws.accesskey.id", place }],
    [
      { entry: "k_1", keyType: "aws.accesskey.id", display: id2 },
      { entry: "k_2", keyType: "aws.accesskey.id", display: id1 },
    ],
    lt,
    { now: NOW },
  );
  assertEquals(r.map((x) => [x.entry, x.grade]), [["k_2", "EXACT"]]);
  assertEquals(r[0].evidence[0], { type: "site-id", result: "equal", bits: 80 });
  // z.ai: masked id display + value-derived siteKeyId
  const zai = cat.get("zai.api")!;
  const z = expandFakeSpec({ len: 49, fill: "feedfacefeedfacefeedfacefeedface.FAKE0fake0FAKE0f" }, zai);
  const zid = z.slice(0, 32);
  const otherId = "feed" + "0".repeat(24) + "face";
  r = grade(
    [{ value: z, keyType: "zai.api", place: { store: "keychain", name: "zai" } }],
    [
      { entry: "k_1", keyType: "zai.api", display: "feed...face", siteKeyId: zid, siteKeyIdKind: "value-derived" },
    ],
    lt,
    { now: NOW },
  );
  assertEquals(r.map((x) => x.grade), ["EXACT"]);
  r = grade(
    [{ value: z, keyType: "zai.api", place: { store: "keychain", name: "zai" } }],
    [
      { entry: "k_1", keyType: "zai.api", display: "feed...face", siteKeyId: otherId, siteKeyIdKind: "value-derived" },
    ],
    lt,
    { now: NOW },
  );
  assertEquals(r.map((x) => x.grade), ["CONFLICT"]);
  // fingerprint equality (a key Keyrack made) is EXACT even with a 0-bit display
  r = grade(
    [{ value: z, keyType: "zai.api", place: { git: "p_1" }, fp: "hmac:1" }],
    [
      { entry: "k_9", keyType: "zai.api", display: null, fingerprint: "hmac:1" },
    ],
    lt,
    { now: NOW },
  );
  assertEquals(r.map((x) => [x.entry, x.grade, x.evidence[0].type]), [["k_9", "EXACT", "fingerprint"]]);
  noValues(r, [z]);
});

Deno.test("grade: grades equal the reference over random Luma haystacks (fit graph from the reference's fits)", async () => {
  const { cat, kt, v } = await lumaValues();
  const R = rng(42);
  const ALNUM = [..."ABCDEFGHJKabcdefgh0123"];
  const scenarios = [];
  const fitReqs: { display: string; keyType: string; value: string }[] = [];
  for (let s = 0; s < 60; s++) {
    const heads = Array.from({ length: 1 + R.int(5) }, () => Array.from({ length: 7 }, () => R.pick(ALNUM)).join(""));
    const values = [...new Set(heads.map((h) => v(h)))];
    const displays = Array.from({ length: 1 + R.int(5) }, () => {
      const h = R.int(2) ? R.pick(heads) : Array.from({ length: 7 }, () => R.pick(ALNUM)).join("");
      return "luma-api-" + h.slice(0, R.pick([0, 2, 3, 5, 7])) + "****";
    });
    scenarios.push({ values, displays });
    for (const value of values) for (const display of displays) fitReqs.push({ display, keyType: "luma.api", value });
  }
  const refFits: boolean[] = (await refOracle({ fits: fitReqs })).fits;
  const grades = [];
  let k = 0;
  for (const sc of scenarios) {
    const F = sc.values.map(() => sc.displays.map(() => (refFits[k++] ? 1 : 0)));
    for (let i = 0; i < sc.values.length; i++) {
      const fitRows = F[i].map((x, j) => (x ? j : -1)).filter((j) => j >= 0);
      const bits = fitRows.length === 1 ? parseDisplay(sc.displays[fitRows[0]], kt).bits! : 0;
      grades.push({ n: sc.values.length, m: sc.displays.length, fit: [F[i], ...F.filter((_, x) => x !== i)], bits });
    }
  }
  const want: string[] = (await refOracle({ grades })).grades;
  let w = 0;
  for (const sc of scenarios) {
    const recs = grade(
      sc.values.map((value) => ({ value, keyType: "luma.api", place: { history: "zsh" } })),
      sc.displays.map((display, j) => ({ entry: `k_${j}`, keyType: "luma.api", display })),
      (id) => cat.get(id),
      { now: NOW },
    );
    // records come per candidate in input order; a candidate's records all carry its grade (or one NONE)
    const perCand: string[] = [];
    let last: unknown = null;
    for (const rec of recs) {
      if (rec.candidate !== last) perCand.push(rec.grade);
      last = rec.candidate;
    }
    for (const g of perCand) assertEquals(g, want[w++]);
    noValues(recs, sc.values);
  }
  assertEquals(w, want.length);
});
