// What a person sees at a terminal (src/cli/ui.ts, screens.ts): every screen fits the width without losing ids or
// commands, and nothing changes for pipes, --json, agents or TERM=dumb. Fake data only; temp HOME.
import { assert, AssertionError } from "./_assert.ts";
import { allowTestRoots, deadPort, ROOT, tempHome, tsCli } from "./_helpers.ts";
import { emit, emitGet, wantsEnvNotice } from "../../src/cli/phase4.ts";
import type { Ctx } from "../../src/cli/next.ts";
import * as screens from "../../src/cli/screens.ts";
import { cols, command, type Ui, uiFor, wrap } from "../../src/cli/ui.ts";
import { human, result } from "../../src/core/result.ts";
import { listText } from "../../src/core/ledger.ts";
import { ledgerFor } from "../../src/core/db.ts";
import { lookup, summaries } from "../../src/cli/help.ts";

allowTestRoots();

const WIDTHS = [30, 40, 60, 80, 120];
const ui = (width: number, color = false): Ui => ({ width, color });
/** the screen's text with wrapping undone: spaces and line continuations gone */
const squash = (s: string) => s.replace(/ \\\n/g, "").replace(/\s+/g, "");

function fits(lines: string[], width: number, what: string, has: string[] = []) {
  for (const l of lines) {
    if (cols(l) > width) throw new AssertionError(`${what} at ${width}: ${cols(l)} columns: ${JSON.stringify(l)}`);
    assert(!l.includes("\n"), `${what} at ${width}: a newline inside a line`);
  }
  const all = squash(lines.join("\n"));
  for (const h of has) assert(all.includes(squash(h)), `${what} at ${width}: lost ${JSON.stringify(h)}`);
}

const ENTRIES = [
  {
    id: "a1b2c3d4e5f6",
    site: "openrouter",
    status: "active",
    label: "a-rather-long-label-for-a-continuous-integration-runner-that-never-ends",
    account: "someone.with.a.long.address@subdomain.example.com",
    profile: "work@example.com",
    hint: "sk-or-v1-abcd…wxyz",
    siteLabel: "漢字のとても長い名前 keystand-app",
    createdAt: "2026-12-04T07:00:00+00:00",
    validUntil: "2026-12-20",
    validity: "valid",
    checkedAt: "2026-12-10T00:00:00+00:00",
    perms: ["inference:*"],
    scope: { workspace: "default" },
    pointers: [{ store: "keychain" }, { store: "env" }],
    pending: [{ store: "op" }],
  },
  { id: "0f0e0d0c0b0a", site: "groq", status: "revoked", label: "old", hint: "(18 chars)", pointers: [] },
];
const TODAY = new Date(Date.UTC(2026, 11, 15));

Deno.test("ui: a terminal gets a Ui; pipes and TERM=dumb don't; NO_COLOR drops the color; width is bounded", () => {
  const t = { tty: true, columns: 60, term: "xterm-256color", noColor: false };
  assert(uiFor(t)?.width === 60 && uiFor(t)?.color === true);
  assert(uiFor({ ...t, tty: false }) === null);
  assert(uiFor({ ...t, term: "dumb" }) === null);
  assert(uiFor({ ...t, noColor: true })?.color === false);
  assert(uiFor({ ...t, columns: 400 })?.width === 100);
  assert(uiFor({ ...t, columns: null })?.width === 80);
  const painted = screens.home(ui(60, true), "1.0.0");
  assert(painted.join("").includes("\x1b["));
  assert(!screens.home(ui(60), "1.0.0").join("").includes("\x1b["));
  fits(painted, 60, "colored home");
});

Deno.test("ui: wrap keeps every character; a long word is broken; a long command continues with a backslash", () => {
  const url = "https://example.com/" + "x".repeat(90);
  for (const w of WIDTHS) {
    fits(wrap(ui(w), `see ${url} and run \`keystand sync\``, { first: "  → " }), w, "wrap", [url, "keystand sync"]);
    const cmd = "keystand settings set mint_approval trusted --profile someone@example.com";
    const lines = command(ui(w), cmd, 2);
    fits(lines, w, "command", [cmd]);
    if (lines.length > 1) assert(lines.slice(0, -1).every((l) => l.endsWith(" \\")));
  }
  // text from a site or the helper can't move the cursor or recolor the screen
  assert(!wrap(ui(80), "a\x1b[2Jb\rc").join("").includes("\x1b"));
});

Deno.test("ui: every screen fits 30-120 columns and keeps ids, names and commands", () => {
  const vault = {
    rows: [{
      id: "99aa88bb77cc",
      site: "deepgram",
      label: "from-laptop",
      state: "active",
      account: "dev@example.com",
      readFrom: "op",
      readFromTitle: "1Password",
    }],
    titles: { op: "1Password" },
  };
  const res = result("needs_human", {
    site: "cloudflare",
    human: human(
      "Start Keystand: keystand start (and keep Chrome open)",
      "keystand get cloudflare",
    ),
  });
  res.byHand = { popup: "keystand add cloudflare --browser", terminal: "keystand add cloudflare" };
  res.notes = ["If Keystand can't get it, the human adds the key themselves", "a note of the helper's"];
  const ok = result("partial", {
    action: "minted",
    site: "openrouter",
    entry: ENTRIES[0],
    variable: "OPENROUTER_API_KEY",
    delivered: [{ store: "env", to: "env:.env", result: "written" }],
    pending: [{ store: "op", message: "1Password is locked", fix: "op signin" }],
  });
  const many = result("needs_human", {
    site: "groq",
    candidates: [{ key_id: "111122223333", label: "one", account: "a@example.com" }],
  });
  const lines: ["ok" | "warn" | "fail", string, string | null][] = [
    ["ok", "config ok (config.json, mode 0o600)", null],
    ["fail", "Keystand isn't running", "keystand start"],
    ["warn", "no Keystand extension connected", "open Chrome with the Keystand extension loaded"],
  ];
  const stores = [
    { store: "env", mode: "read-write", ready: true, installed: true, detail: "a file", default: true },
    { store: "op", mode: "read-write", ready: false, installed: true, detail: "signed out", next: "op signin" },
    { store: "vault", mode: "read-write", ready: false, installed: false, detail: "no CLI", next: "brew install x" },
  ];
  const profs = [{ profile: "someone.with.a.long.address@example.com", connected: true, lastPoll: 2, engine: 1 }];
  const rows = [{
    site: "openrouter",
    profile: profs[0].profile,
    account: "account.name@openrouter.example.com",
    state: "signed-in",
    ageSeconds: 100,
    source: "manual",
  }];
  for (const w of WIDTHS) {
    const u = ui(w);
    fits(screens.home(u, "1.0.0"), w, "home", [
      "keystand get <site>",
      "keystand get openai",
      "keystand doctor",
      "keystand help --all",
      "signed in",
      screens.SAFETY,
    ]);
    fits(screens.list(u, ENTRIES, false, vault, TODAY), w, "list", [
      "a1b2c3d4e5f6",
      "0f0e0d0c0b0a",
      "99aa88bb77cc",
      ENTRIES[0].label!,
      ENTRIES[0].account!,
      "keystand adopt --from op",
      "keystand sync",
      "keystand rotate a1b2c3d4e5f6",
      "expires in 5d",
      "1 key on 1 site, plus 1 revoked",
      "1Password",
      "needs you",
    ]);
    fits(screens.list(u, [], false, null), w, "empty list", ["keystand tour"]);
    fits(screens.list(u, [], true, null), w, "empty filter", ["keystand list"]);
    fits(screens.doctor(u, lines), w, "doctor", ["keystand start", "1 thing is broken", "open Chrome"]);
    fits(screens.getOut(u, ok), w, "get", ["a1b2c3d4e5f6", "OPENROUTER_API_KEY", "env:.env"]);
    fits(screens.getOut(u, { ...ok, status: "ok" }), w, "get ok", ["keystand list", "Made a new openrouter key"]);
    fits(screens.getErr(u, ok, String), w, "get partial", ["op signin", "keystand sync", "1Password is locked"]);
    fits(screens.getErr(u, res, String), w, "needs human", [
      "keystand get cloudflare",
      "keystand add cloudflare --browser",
      "keystand plan cloudflare",
      "Start Keystand",
    ]);
    fits(screens.getOut(u, res), w, "needs human notes", ["a note of the helper's"]);
    fits(screens.getErr(u, many, (c) => `${c.key_id}  ${c.label}`), w, "candidates", [
      "111122223333",
      "keystand get groq --id <id>",
    ]);
    fits(screens.stores(u, stores, false), w, "stores", ["op signin", "keystand stores --all", "vault"]);
    fits(screens.stores(u, stores, true), w, "stores --all", ["brew install x"]);
    fits(screens.profiles(u, profs, rows, 12, () => "idle (polled 2s ago)"), w, "profiles", [
      profs[0].profile,
      "keystand reload",
    ]);
    fits(screens.profiles(u, [], [], 12, String), w, "no profiles", ["keystand pair <code>"]);
    fits(screens.siteTable(u, rows, null), w, "site table", [rows[0].account, rows[0].profile, "pinned"]);
    fits(screens.commandHelp(u, "get", lookup("get")!), w, "help get", ["--profile EMAIL", "keystand help"]);
    fits(screens.helpIndex(u, summaries()), w, "help --all", summaries().map(([k]) => k));
    fits(screens.unknownCommand(u, "x".repeat(200)), w, "unknown", ["keystand help"]);
  }
});

Deno.test("ui: list names everything that needs a person, each with its command", () => {
  const key = (id: string, more: Record<string, unknown>) => ({ id, site: "groq", status: "active", ...more });
  const out = screens.list(
    ui(80),
    [
      key("pending-1a2b3c4d", { status: "pending" }),
      key("aaaa0001", { validity: "invalid" }),
      key("aaaa0002", { validUntil: "2026-12-01" }),
      key("aaaa0003", { rotation: { state: "writing" } }),
      key("aaaa0004", { status: "retiring", rotation: { state: "retiring", graceUntil: "2026-12-01T00:00:00Z" } }),
      key("aaaa0005", { status: "revoked", pending: [{ op: "delete", store: "op" }] }),
      key("aaaa0006", { pending: [{ op: "store", store: "env" }] }),
    ],
    false,
    { rows: [], titles: { op: "1Password", env: ".env file" } },
    TODAY,
  ).join("\n");
  const todo = squash(out.slice(out.indexOf("Needs you (7)")));
  for (
    const s of [
      "keystand forget pending-1a2b3c4d",
      "keystand get groq --new",
      "keystand rotate aaaa0002",
      "keystand rotate --resume aaaa0003",
      "keystand rotate --finish aaaa0004",
      "an old copy is still in 1Password",
      "not saved in .env file yet",
      "in that project's folder",
    ]
  ) assert(todo.includes(squash(s)), `lost ${s}:\n${out}`);
});

Deno.test("ui: get's result without a terminal (and with --json) is the plain output, byte for byte", () => {
  const res = result("needs_human", { site: "groq", human: human("do a thing", "keystand get groq") });
  res.notes = ["a note"];
  const run = (fn: typeof emit, extra: Partial<Ctx>, json: boolean) => {
    const got: string[] = [];
    const c = { out: (s = "") => got.push("1 " + s), err: (s: string) => got.push("2 " + s), ...extra } as Ctx;
    assert(fn(c, res, json) === 2);
    return got.join("\n");
  };
  assert(run(emitGet, {}, false) === run(emit, {}, false));
  assert(run(emitGet, {}, false).startsWith("1 keystand: a note\n2 keystand: needs a human: do a thing"));
  assert(run(emitGet, { ui: ui(60), uiErr: ui(60) }, true) === run(emit, {}, true));
  // one stream redirected: that one stays plain, and the by-hand notes aren't lost
  res.byHand = { popup: "keystand add groq --browser", terminal: "keystand add groq" };
  res.notes = ["If Keystand can't get it, the human adds the key themselves"];
  assert(run(emitGet, { ui: ui(60) }, false).includes("1 If Keystand can't get it"));
  assert(run(emitGet, { uiErr: ui(60) }, false).includes("1 keystand: If Keystand can't get it"));
});

Deno.test("ui: a piped run prints the plain text (bare keystand, help, list, doctor)", async () => {
  const home = await tempHome();
  await Deno.mkdir(`${home}/.keystand`, { mode: 0o700 });
  await Deno.copyFile(`${ROOT}/tests/fixtures/deno/ledger.json`, `${home}/.keystand/ledger.json`);
  const env = { TERM: "xterm-256color", KEYSTAND_NEXT_PORT: String(deadPort()) };
  const run = (...a: string[]) => tsCli(a, home, home, { env });
  const bare = await run();
  assert(bare.code === 2 && bare.stdout.startsWith("keystand ") && bare.stdout.includes("\nusage:\n"));
  assert((await run("help")).stdout === bare.stdout);
  assert((await run("help", "get")).stdout.startsWith("keystand get\n  "));
  const list = await run("list", "--local");
  const lg = ledgerFor(`${home}/.keystand`); // the rows as the CLI reads them
  const entries = await lg.load();
  (lg as unknown as { close?: () => void }).close?.();
  assert(list.stdout === listText(entries, false).join("\n") + "\n", list.stdout);
  const doctor = await run("doctor");
  assert(doctor.stdout.startsWith("Keystand doctor\n  "));
  for (const r of [bare, list, doctor]) assert(!(r.stdout + r.stderr).includes("\x1b["));
  await Deno.remove(home, { recursive: true });
});

Deno.test("get: the .env notice is for a key that went only to .env (and the recovery store), never a vault", () => {
  const ok = (stores: string[], status = "ok") => ({
    status,
    key_id: "abc123",
    delivered: stores.map((store) => ({ store, to: store })),
  });
  assert(wantsEnvNotice(ok(["keychain", "env"]), "keychain"));
  assert(wantsEnvNotice(ok(["env"]), "wincred"));
  assert(wantsEnvNotice(ok(["wincred", "env"], "partial"), "wincred"));
  assert(!wantsEnvNotice(ok(["keychain", "env", "doppler"]), "keychain"), "a vault was chosen");
  assert(!wantsEnvNotice(ok(["keychain", "op"]), "keychain"), "no .env");
  assert(!wantsEnvNotice(ok(["env"], "needs_human"), "keychain"));
  assert(!wantsEnvNotice({ status: "ok", delivered: [{ store: "env" }] }, "keychain"), "no key");
});
