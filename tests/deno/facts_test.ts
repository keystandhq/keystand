// Key facts (src/core/facts.ts; docs/multi-machine.md): the allowlist serialiser, the
// parser, the row gate and history trimming, against the Python build's frozen answers (tests/deno/_frozen.ts) plus
// unit tests. Fake keys only.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals, assertExact } from "./_assert.ts";
import { frozenAll } from "./_frozen.ts";
import * as F from "../../src/core/facts.ts";
import { Secret } from "../../src/helper/stores/base.ts";

// fixed (the frozen Python answers are keyed by their inputs) and obviously fake
const KEY = "kgf_" + "0123456789abcdef".repeat(2) + "fedcba987654" + "Zq9";
const SHA = await new Secret(KEY).sha256();
const KID = SHA.slice(0, 12);
const HINT = KEY.slice(0, 12) + "…" + KEY.slice(-4);
const NOW = new Date(Date.UTC(2026, 11, 6, 10, 2));

function fullEntry(over: Record<string, any> = {}): Record<string, any> {
  return {
    id: KID,
    site: "groq",
    status: "active",
    label: "keystand-recipe-bot",
    account: "me@example.com",
    profile: "me@example.com",
    hint: HINT,
    sha256: SHA,
    fingerprint: "h1:" + "ab".repeat(16),
    createdAt: "2026-12-06T10:00:00+00:00",
    validUntil: "2027-03-06",
    source: "extension",
    v: 2,
    var: "GROQ_API_KEY",
    madeOn: "laptop",
    via: "site",
    notes: "page said: your key is " + KEY,
    siteRecord: {
      display: KEY.slice(0, 8) + "...." + KEY.slice(-4),
      siteKeyId: "key_01HZX",
      rowText: `bot ${KEY.slice(-6)}`,
      matchedBy: "diff-at-creation",
      confidence: "certain",
      rowBy: "siteKeyId",
    },
    pointers: [
      { store: "env", loc: "env:p-0000abcd:GROQ_API_KEY", scope: {}, name: "GROQ_API_KEY" },
      { store: "op", loc: "abcdefabcdefabcdefabcdefab", scope: { vault: "Keystand" }, name: "GROQ_API_KEY" },
      { store: "gh-secret", loc: "me/app:GROQ_API_KEY", scope: {}, name: "GROQ_API_KEY" },
    ],
    pending: [{ op: "store", store: "vault", message: "/Users/me/.keystand failed" }],
    perms: ["chat:write"],
    scope: {},
    permsSource: "recipe",
    permsAt: "2026-12-06T10:00:00+00:00",
    history: [
      {
        at: "2026-12-06T10:00:00Z",
        machine: "laptop",
        event: "minted",
        detail: "from groq (account me@example.com) -> env, keychain, op",
      },
      { at: "2026-12-06T10:00:01Z", machine: "laptop", event: "minted", detail: "leak " + KEY },
      { at: "2026-12-06T10:00:02Z", machine: "laptop", event: "minted", detail: "/Users/me/app" },
    ],
    ...over,
  };
}

/** The allowlist test: nothing that is or derives from the key, no hash, no hint/display, no path, no page text. */
function assertClean(obj: unknown) {
  const text = JSON.stringify(obj);
  for (
    const bad of [
      KEY,
      KEY.slice(0, 12),
      KEY.slice(-12),
      KEY.slice(4, 24),
      SHA,
      SHA.slice(0, 24),
      HINT,
      "h1:",
      "/Users/",
      "/home/",
      "/tmp/",
      "page said",
      "rowText",
      "display",
      "fingerprint",
      "sha256",
      "siteRecord",
      "hint",
    ]
  ) assert(!text.includes(bad), `facts leak ${bad.slice(0, 6)}…`);
  if (obj && typeof obj === "object" && !Array.isArray(obj)) {
    for (const [k, v] of Object.entries(obj)) {
      assert(F.isFactField(k), k);
      for (const x of Array.isArray(v) ? v : [v]) {
        assert(!F.keylike(x), `${k} keylike`);
        assert(!F.pathlike(x), `${k} pathlike`);
      }
    }
  }
}

// ---------------------------------------------------------------- the Python build's answers (frozen)
type Case = { fn: string; args?: unknown[]; kw?: Record<string, unknown> };

/** The TS side of one oracle case: same function, same argument conventions (datetimes as ISO text). */
function ts(c: Case): { ok: boolean; value?: unknown; error?: string } {
  const a = c.args ?? [], kw = c.kw ?? {};
  const t = (v: unknown) => (typeof v === "string" ? F.parseTime(v)! : undefined);
  try {
    switch (c.fn) {
      case "build":
        return {
          ok: true,
          value: F.build(a[0] as any, {
            now: t(kw.now),
            extraDelivered: kw.extra_delivered as any,
            minting: kw.minting as any,
            today: kw.today as any,
          }),
        };
      case "parse":
        return { ok: true, value: F.parse(a[0]) };
      case "flat":
        return {
          ok: true,
          value: F.flat(a[0] as any, {
            maxLen: kw.max_len as any,
            history: kw.history as any,
            only: kw.only as any,
            skip: kw.skip as any,
          }),
        };
      case "needs_row_confirm":
        return { ok: true, value: F.needsRowConfirm(a[0] as any) };
      case "history_lines":
        return {
          ok: true,
          value: a.length > 1 ? F.historyLines(a[0] as any, a[1] as number) : F.historyLines(a[0] as any),
        };
      case "state_of":
        return { ok: true, value: F.stateOf(a[0] as any, (a[1] as string) ?? null) };
      case "source_of":
        return { ok: true, value: F.sourceOf(a[0] as any) };
      case "via_of":
        return { ok: true, value: F.viaOf(a[0] as any) };
      case "delivered_of":
        return { ok: true, value: F.deliveredOf(a[0], (a[1] as any) ?? []) };
      case "keylike":
        return { ok: true, value: F.keylike(a[0]) };
      case "pathlike":
        return { ok: true, value: F.pathlike(a[0]) };
      case "minting_of": {
        const r = F.mintingOf(a[0] as any, (a[1] as string) ?? null, t(a[2]) ?? null);
        return { ok: true, value: r ? [r[0], F.iso(r[1])] : null };
      }
      case "clean_machine":
        return { ok: true, value: F.cleanMachine(a[0]) };
      case "machine_label":
        return { ok: true, value: F.machineLabel(a[0] as any, kw.hostname as any) };
      case "row_from_facts":
        return {
          ok: true,
          value: F.rowFromFacts(a[0] as any, { via: kw.via as any, machine: kw.machine as any, at: kw.at as any }),
        };
      case "events_from_lines":
        return { ok: true, value: F.eventsFromLines(a[0]) };
      case "detail":
        return { ok: true, value: F.detail(...a) };
      case "same":
        return { ok: true, value: F.same(a[0] as any, a[1] as any) };
      case "date_ok":
        return { ok: true, value: F.dateOk(a[0]) };
      case "minting_ok":
        return { ok: true, value: F.mintingOk(a[0]) };
      case "event": {
        const e = a[0] as any;
        F.event(e, a[1], a[2] as string, (a[3] as string) ?? null, (a[4] as string) ?? null);
        return { ok: true, value: e };
      }
    }
  } catch (x) {
    return { ok: false, error: (x as Error).constructor.name };
  }
  throw new Error(`no TS mapping for ${c.fn}`);
}

const NOWS = "2026-12-06T10:02:00Z";
const mint = (mins: number) => F.iso(new Date(NOW.getTime() + mins * 60000));
const elsewhere = { status: "elsewhere", siteKeyIdHint: "key_01HZX" };
const many = (n: number) =>
  fullEntry({
    history: Array.from({ length: n }, (_, i) => ({
      at: `2026-12-${String(i + 1).padStart(2, "0")}T00:00:00Z`,
      machine: "laptop",
      event: "state changed",
      detail: `n${i + 1}`,
    })),
  });

const CASES: Case[] = [
  { fn: "build", args: [fullEntry()], kw: { now: NOWS, today: "2026-12-06" } },
  { fn: "build", args: [fullEntry({ status: "retiring" })], kw: { now: NOWS } },
  {
    fn: "build",
    args: [fullEntry({ status: "active", validUntil: "2026-12-10" })],
    kw: { now: NOWS, today: "2026-12-06" },
  },
  {
    fn: "build",
    args: [
      fullEntry({
        label: KEY.slice(0, 40).replaceAll("_", "x"),
        account: KEY.slice(4, 30),
        siteRecord: { siteKeyId: KEY },
        siteKeyIdHint: KEY,
      }),
    ],
    kw: { now: NOWS },
  },
  {
    fn: "build",
    args: [fullEntry()],
    kw: { now: NOWS, extra_delivered: [["vault", "GROQ_API_KEY"], ["op", "GROQ_API_KEY"]], minting: `laptop ${NOWS}` },
  },
  {
    fn: "build",
    args: [fullEntry({ siteRecord: null, siteKeyIdHint: "abc:def", origin: "discovered" })],
    kw: { now: NOWS },
  },
  {
    fn: "build",
    args: [{ id: KID, site: "groq", status: "elsewhere", sharedState: "rotating", source: "manual" }],
    kw: { now: NOWS },
  },
  { fn: "build", args: [{ id: KID, site: "groq", perms: ["*"], scope: { project: "p1" } }], kw: { now: NOWS } },
  { fn: "build", args: [many(15)], kw: { now: NOWS } },
  { fn: "build", args: [null], kw: { now: NOWS } },
  { fn: "parse", args: [F.flat(F.build(fullEntry(), { now: NOW }))] },
  {
    fn: "parse",
    args: [{
      keystand_id: KID,
      keystand_site: "groq",
      keystand_state: "pwned",
      keystand_source: "magic",
      keystand_created: "2026-13-45",
      keystand_expires: 20270306,
      keystand_label: KEY,
      keystand_account: "/Users/me",
      keystand_value: KEY,
      keystand_hint: HINT,
      credential: KEY,
      keystand_delivered: "env:/Users/me/.env",
      keystand_minting: "laptop yesterday",
      keystand_history: "2026-12-06  laptop  minted\nnot a line\n2026-12-06  laptop  sold the key " + KEY,
      keystand_updated: "soon",
      keystand_site_key_id: "x".repeat(300),
    }],
  },
  { fn: "parse", args: [{ keystand_site: "groq" }] },
  { fn: "parse", args: [{ keystand_id: "nothex", keystand_site: "groq" }] },
  { fn: "parse", args: [null] },
  { fn: "parse", args: [["keystand_id"]] },
  {
    fn: "parse",
    args: [{
      keystand_id: KID,
      keystand_site: "groq",
      keystand_created: "2026-02-29",
      keystand_expires: "2028-02-29",
      keystand_updated: "2026-12-06T10:02+05:30",
      keystand_minting: "desk 2026-12-06T10:00",
      keystand_history: Array.from({ length: 14 }, (_, i) => `2026-12-06  desk  rotated -> n${i}`),
      keystand_perms: "chat:write;project=p1",
      keystand_delivered: "env:GROQ_API_KEY, gh-secret:me/app",
    }],
  },
  { fn: "flat", args: [F.build(many(15), { now: NOW })], kw: { max_len: 120 } },
  {
    fn: "flat",
    args: [F.build(fullEntry(), { now: NOW })],
    kw: { skip: ["keystand_id", "keystand_site", "keystand_perms"], history: false },
  },
  { fn: "flat", args: [F.build(fullEntry(), { now: NOW })], kw: { only: ["keystand_state", "keystand_created"] } },
  { fn: "history_lines", args: [many(15)] },
  { fn: "history_lines", args: [many(15), 0] },
  { fn: "history_lines", args: [many(3), 2] },
  { fn: "needs_row_confirm", args: [fullEntry()] },
  { fn: "needs_row_confirm", args: [fullEntry({ via: "vault:op", siteRecord: null })] },
  {
    fn: "needs_row_confirm",
    args: [
      fullEntry({
        via: "vault:op",
        siteRecord: { matchedBy: "mask-fits-one-row", confidence: "strong", rowBy: "display" },
      }),
    ],
  },
  {
    fn: "needs_row_confirm",
    args: [
      fullEntry({ via: "vault:op", siteRecord: { matchedBy: "human-pick", confidence: "strong", rowBy: "siteKeyId" } }),
    ],
  },
  {
    fn: "needs_row_confirm",
    args: [fullEntry({ via: "vault:op", siteRecord: { matchedBy: "human-pick", confidence: "weak", rowBy: "x" } })],
  },
  { fn: "needs_row_confirm", args: [{ ...fullEntry({ via: undefined }), source: "adopted:bw", siteRecord: null }] },
  {
    fn: "needs_row_confirm",
    args: [{ ...fullEntry({ via: undefined }), source: "adopted:keychain", siteRecord: null }],
  },
  { fn: "needs_row_confirm", args: [elsewhere] },
  { fn: "needs_row_confirm", args: [null] },
  { fn: "state_of", args: [{ status: "active" }, "2026-12-06"] },
  { fn: "state_of", args: [{ status: "active", validUntil: "2026-12-20" }, "2026-12-06"] },
  { fn: "state_of", args: [{ status: "active", validUntil: "2026-12-21T00:00:00Z" }, "2026-12-06"] },
  { fn: "state_of", args: [{ status: "gone" }, "2026-12-06"] },
  { fn: "state_of", args: [{ status: "elsewhere", sharedState: "nope" }, "2026-12-06"] },
  { fn: "state_of", args: [{ status: "orphan" }, "2026-12-06"] },
  { fn: "source_of", args: [{ source: "cloudflare" }] },
  { fn: "source_of", args: [{ source: "adopted:op" }] },
  { fn: "source_of", args: [{ valueKnown: false }] },
  { fn: "via_of", args: [{ source: "adopted:secret-tool" }] },
  { fn: "via_of", args: [{ source: "adopted:Bad Name" }] },
  { fn: "via_of", args: [{ via: "vault:aws-sm" }] },
  { fn: "via_of", args: [{ via: "vault:/Users/x", source: "manual" }] },
  { fn: "delivered_of", args: [fullEntry().pointers, [["vault", null], ["x", "/Users/me/.env"]]] },
  { fn: "keylike", args: ["keystand-proj-2026-12-06"] },
  { fn: "keylike", args: ["5f0c6a1e-2b3d-4c8e-9a7f-1d2e3f4a5b6c"] },
  { fn: "keylike", args: [KEY] },
  { fn: "keylike", args: [KEY.slice(4, 26)] },
  { fn: "keylike", args: ["abcdefghij0123456789"] },
  { fn: "keylike", args: [7] },
  { fn: "pathlike", args: ["see ~/x"] },
  { fn: "pathlike", args: ["C:\\Users"] },
  { fn: "pathlike", args: ["a=/tmp/x"] },
  { fn: "pathlike", args: ["env:/var"] },
  { fn: "minting_of", args: [{ keystand_minting: "desk " + mint(-3) }, "laptop", NOWS] },
  { fn: "minting_of", args: [{ keystand_minting: "desk " + mint(-3) }, "desk", NOWS] },
  { fn: "minting_of", args: [{ keystand_minting: "desk " + mint(-11) }, "laptop", NOWS] },
  { fn: "minting_of", args: [{ keystand_minting: "desk " + mint(5) }, "laptop", NOWS] },
  { fn: "minting_of", args: [{ keystand_minting: "desk " + mint(0.5) }, "laptop", NOWS] },
  { fn: "minting_of", args: [{ keystand_minting: "desk not-a-time" }, "laptop", NOWS] },
  { fn: "clean_machine", args: ["Neels-MacBook-Pro.local"] },
  { fn: "clean_machine", args: ["--my box__"] },
  { fn: "clean_machine", args: ["$$$"] },
  { fn: "clean_machine", args: ["x".repeat(80)] },
  { fn: "machine_label", args: [{ machine_label: "laptop" }], kw: { hostname: "x" } },
  { fn: "machine_label", args: [{}], kw: { hostname: "Neels-MacBook-Pro.local" } },
  { fn: "machine_label", args: [{ machine_label: "bad label!" }], kw: { hostname: "desk" } },
  { fn: "machine_label", args: [{}], kw: { hostname: "$$$" } },
  { fn: "machine_label", args: [{ machine_label: "desk" }] },
  {
    fn: "row_from_facts",
    args: [F.parse(F.flat(F.build(fullEntry(), { now: NOW })))],
    kw: { via: "vault:op", machine: "desk", at: "2026-12-07T00:00:00+00:00" },
  },
  {
    fn: "row_from_facts",
    args: [{ keystand_id: KID, keystand_site: "groq", keystand_state: "rotating" }],
    kw: { via: "import", machine: "desk", at: "2026-12-07T00:00:00+00:00" },
  },
  { fn: "events_from_lines", args: [["2026-12-06  desk  row confirmed on groq", "2026-12-06  desk  bogus", 5]] },
  { fn: "detail", args: ["from", "groq", KEY, "/Users/me", null, "-> env"] },
  { fn: "same", args: [{ a: "1", keystand_updated: "x" }, { a: "1", keystand_updated: "y" }] },
  { fn: "same", args: [{ a: ["1"] }, { a: ["2"] }] },
  { fn: "date_ok", args: ["2026-02-29"] },
  { fn: "date_ok", args: ["2024-02-29"] },
  { fn: "minting_ok", args: ["desk 2026-12-06T25:00Z"] },
  { fn: "event", args: [{}, "desk", "row confirmed", "on groq by a human pick", "2026-12-06T10:02:00Z"] },
  { fn: "event", args: [{ history: [] }, "bad machine!", "revoked", "leak " + KEY, "2026-12-06T10:02:00Z"] },
  { fn: "event", args: [{}, "desk", "exploded", null, "2026-12-06T10:02:00Z"] },
];

Deno.test("facts: build/parse/flat/row gate/history trimming match the Python build (frozen)", async () => {
  const py = await frozenAll<{ ok: boolean; value?: unknown; error?: string }>("facts_test", "facts", CASES);
  assertEquals(py.length, CASES.length);
  CASES.forEach((c, i) => {
    const mine = ts(c);
    const theirs = py[i];
    if (!theirs.ok) {
      assert(!mine.ok, `case ${i} (${c.fn}): Python failed (${theirs.error}), TS didn't`);
      return;
    }
    assertExact(mine, theirs, `case ${i} (${c.fn})`);
  });
});

Deno.test("facts: with no label set, the machine label is this machine's hostname, cleaned", () => {
  assertExact(ts({ fn: "machine_label", args: [{}] }), {
    ok: true,
    value: F.machineLabel({}, Deno.hostname()),
  });
  assertExact(F.machineLabel({}, "Neels-MacBook-Pro.local"), F.cleanMachine("Neels-MacBook-Pro.local"));
});

// ---------------------------------------------------------------- unit tests
Deno.test("facts: the allowlist only, field by field", () => {
  const f = F.build(fullEntry(), { now: NOW, today: "2026-12-06" });
  assertClean(f);
  assertExact(f.keystand_id, KID);
  assertExact(f.keystand_site, "groq");
  assertExact(f.keystand_account, "me@example.com");
  assertExact(f.keystand_label, "keystand-recipe-bot");
  assertExact(f.keystand_site_key_id, "key_01HZX");
  assertExact([f.keystand_created, f.keystand_expires], ["2026-12-06", "2027-03-06"]);
  assertExact(f.keystand_state, "live");
  assertExact(f.keystand_perms, "chat:write;");
  assertExact(f.keystand_source, "site");
  assertExact(f.keystand_made_on, "laptop");
  assertExact(f.keystand_delivered, "env:GROQ_API_KEY, op:GROQ_API_KEY, gh-secret:GROQ_API_KEY");
  assertExact(f.keystand_history, [
    "2026-12-06  laptop  minted from groq (account me@example.com) -> env, keychain, op",
    "2026-12-06  laptop  minted",
    "2026-12-06  laptop  minted",
  ]);
  assertExact(f.keystand_updated, "2026-12-06T10:02:00Z");
  assert(!("keystand_minting" in f));
});

Deno.test("facts: a fake key in every field it could leak through never reaches the facts", () => {
  const evil = fullEntry({
    label: KEY.slice(0, 40).replaceAll("_", "x"),
    account: KEY.slice(4, 30),
    siteRecord: { siteKeyId: KEY, display: KEY, rowText: KEY },
    siteKeyIdHint: KEY,
    madeOn: KEY.slice(0, 30),
    validUntil: KEY,
    createdAt: "/Users/me/" + KEY,
    pointers: [{ store: "env", loc: "/Users/me/.env", name: KEY }, { store: KEY, name: "X" }],
    sharedSource: KEY,
    history: [{ at: "2026-12-06T00:00:00Z", machine: KEY.slice(0, 30), event: "minted" }, {
      at: "2026-12-06",
      machine: "laptop",
      event: "minted",
      detail: KEY,
    }],
  });
  const f = F.build(evil, { now: NOW, extraDelivered: [["op", KEY]], minting: KEY });
  assertClean(f);
  assertClean(F.flat(f));
  assertClean(F.parse({ ...F.flat(f), keystand_label: KEY, keystand_hint: HINT, keystand_sha256: SHA }));
  for (const k of ["keystand_label", "keystand_account", "keystand_site_key_id", "keystand_made_on"]) {
    assert(!(k in f), k);
  }
});

Deno.test("facts: the vault keeps the last ten events; the ledger keeps all", () => {
  const f = F.build(many(15), { now: NOW });
  assertExact(f.keystand_history.length, 10);
  assert(f.keystand_history[0].endsWith("n6"));
  assertExact(F.historyLines(many(15), 0).length, 15);
  // a store with a byte limit drops the oldest lines first
  const fl = F.flat(f, { maxLen: 120 });
  assert(new TextEncoder().encode(fl.keystand_history).length <= 120);
  assert(fl.keystand_history.endsWith("n15"));
});

Deno.test("facts: never authorise a revoke (the row gate)", () => {
  assert(!F.needsRowConfirm(fullEntry()));
  const adopted = fullEntry({ via: "vault:op", siteRecord: null, siteKeyIdHint: "key_01HZX" });
  assert(F.needsRowConfirm(adopted)); // the vault's site key id is only a hint
  const auto = fullEntry({
    via: "vault:op",
    siteRecord: { matchedBy: "mask-fits-one-row", confidence: "strong", rowBy: "display" },
  });
  assert(F.needsRowConfirm(auto)); // an automatic match isn't the human tap
  const picked = fullEntry({
    via: "vault:op",
    siteRecord: { matchedBy: "human-pick", confidence: "strong", rowBy: "siteKeyId", siteKeyId: "key_01HZX" },
  });
  assert(!F.needsRowConfirm(picked));
  assert(F.needsRowConfirm({ status: "elsewhere", siteKeyIdHint: "key_01HZX" }));
  // a row rebuilt from facts carries no row identity, so it always needs the human pick first
  const e = F.rowFromFacts(F.parse(F.flat(F.build(fullEntry(), { now: NOW })))!, { via: "vault:op", machine: "desk" });
  for (const k of ["siteRecord", "sha256", "hint"]) assert(!(k in e), k);
  assertExact(e.siteKeyIdHint, "key_01HZX");
  assertExact([e.sharedSource, e.madeOn, e.via], ["site", "laptop", "vault:op"]);
  assertExact(e.history[0].event, "minted");
  assert(F.needsRowConfirm(e));
});

Deno.test("facts: minting markers (fresh, own, stale, future, garbage)", () => {
  const at = (m: number) => ({ keystand_minting: "desk " + mint(m) });
  assertExact(F.mintingOf(at(-3), "laptop", NOW)?.[0], "desk");
  assertExact(F.mintingOf(at(-3), "desk", NOW), null);
  assertExact(F.mintingOf(at(-11), "laptop", NOW), null);
  assertExact(F.mintingOf(at(5), "laptop", NOW), null);
  assertExact(F.mintingOf({ keystand_minting: "desk not-a-time" }, "laptop", NOW), null);
});

Deno.test("facts: the default machine label is the short hostname (the baked profiles allow reading it)", async () => {
  const { PROFILES } = await import("../../src/permissions.ts");
  for (const p of ["phase4-cli", "phase4-helper"]) assert(PROFILES[p].flags.includes("--allow-sys=hostname"), p);
  assertExact(F.machineLabel({}), F.cleanMachine(Deno.hostname()) || "machine");
  assertExact(F.machineLabel({ machine_label: "desk" }), "desk"); // the config still wins
});

Deno.test("facts: machine label from config or hostname", () => {
  assertExact(F.machineLabel({ machine_label: "laptop" }, "x"), "laptop");
  assertExact(F.machineLabel({}, "Neels-MacBook-Pro.local"), "Neels-MacBook-Pro");
  assertExact(F.machineLabel({ machine_label: "bad label!" }, "desk"), "desk");
  assertExact(F.machineLabel({}, "$$$"), "machine");
});
