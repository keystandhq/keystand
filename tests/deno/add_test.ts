// keystand add <site>: a key the human already has, never through argv, env or the agent. The value comes from a
// no-echo terminal prompt (a fake terminal here), the clipboard (a fake pbpaste/pbcopy first on PATH, through the
// store runner), or explicit --stdin; anything else is refused. It is validated (prefix, key pattern, the recipe's
// check) and delivered like a mint, with a ledger row of origin "manual". Temp HOME, fake store CLIs, a dead helper
// port; the key value never appears in output, prompts or the ledger.
// deno-lint-ignore-file no-explicit-any
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, deadPort, fakeTools } from "./_helpers.ts";
import { cmdAdd, type KeyIn, readHidden } from "../../src/cli/add.ts";
import { byHand, withByHand } from "../../src/cli/phase4.ts";
import { result } from "../../src/core/result.ts";
import { CHECK_HOSTS, CLIPBOARD_CLIS, PHASE4_CLI, PHASE4_HELPER } from "../../src/permissions.ts";
import { ceilingForTests } from "../../src/core/ceiling.ts";

allowTestRoots();
type Obj = Record<string, any>;

/** Expand a recordings-style placeholder, @@FAKEKEY(prefix,len)@@, into an obviously fake key of that length. */
function fakeKey(marker: string, fill = "fake0"): string {
  const m = marker.match(/^@@FAKEKEY\(([^,]*),(\d+)\)@@$/);
  if (!m) throw new Error("not a FAKEKEY marker");
  const body = fill.repeat(64).slice(0, Number(m[2]) - m[1].length - 2) + "9z";
  return m[1] + body;
}
const KEY = fakeKey("@@FAKEKEY(mk_,45)@@");
const DEAD = fakeKey("@@FAKEKEY(mk_,45)@@", "dead0");
const enc = new TextEncoder();

const RECIPE = {
  site: "mockdash",
  domains: ["mockdash.dev"],
  envVar: "MOCKDASH_API_KEY",
  startUrl: "https://app.mockdash.dev/keys",
  keysPage: "https://app.mockdash.dev/keys",
  loginPatterns: ["/login"],
  steps: [
    { action: "click", text: "Create API key" },
    { action: "fill", selector: "#kname", value: "{label}" },
    { action: "click", text: "Create key", selector: "#mint", mints: true },
    { action: "readKey", prefix: "mk_" },
  ],
  check: { url: "https://api.mockdash.dev/v1/me", header: "Authorization", value: "Bearer {key}" },
  revoke: { rowButton: "Revoke" },
  learnedBy: "agent",
  learnedAt: "2026-12-05T00:00:00Z",
  verified: { level: "minted", at: "2026-12-05T00:00:00Z" },
};

/** A fake terminal: `chunks` arrive one read at a time; setRaw calls are recorded. */
function term(chunks: string[], tty = true): KeyIn & { raw: boolean[] } {
  const q = chunks.map((c) => enc.encode(c));
  const raw: boolean[] = [];
  return {
    raw,
    isTerminal: () => tty,
    setRaw: (on: boolean) => void raw.push(on),
    read: (b: Uint8Array) => {
      const c = q.shift();
      if (!c) return Promise.resolve(null);
      b.set(c);
      return Promise.resolve(c.length);
    },
  };
}

async function rig(recipe: Obj = RECIPE) {
  const home = await Deno.makeTempDir({ prefix: "keystand-deno-add-" });
  allowTestRoots(home);
  const kr = `${home}/.keyrack`;
  await Deno.mkdir(`${kr}/recipes`, { recursive: true });
  await Deno.writeTextFile(`${kr}/recipes/mockdash.json`, JSON.stringify(recipe));
  const fake = await fakeTools(home);
  // the clipboard: pbpaste prints the file, pbcopy records what it was given (its length only)
  await Deno.writeTextFile(`${home}/clip`, KEY);
  await Deno.writeTextFile(`${home}/fakebin/pbpaste`, `#!/bin/sh\ncat "${home}/clip"\n`);
  await Deno.writeTextFile(
    `${home}/fakebin/pbcopy`,
    `#!/bin/sh\nn=$(wc -c | tr -d ' ')\necho "pbcopy $n" >> "${home}/clipcalls"\n: > "${home}/clip"\n`,
  );
  await Deno.chmod(`${home}/fakebin/pbpaste`, 0o755);
  await Deno.chmod(`${home}/fakebin/pbcopy`, 0o755);
  const proj = `${home}/proj`;
  await Deno.mkdir(proj);
  await new Deno.Command("git", { args: ["init", "-q", proj] }).output();
  const saved = {
    PATH: Deno.env.get("PATH") ?? "",
    HOME: Deno.env.get("HOME"),
    cwd: Deno.cwd(),
    port: Deno.env.get("KEYSTAND_NEXT_PORT"),
  };
  Deno.env.set("PATH", fake.path);
  Deno.env.set("HOME", home);
  Deno.env.set("KEYSTAND_NEXT_PORT", String(deadPort())); // no helper: the check is "unknown", never skipped silently
  Deno.chdir(proj);
  const out: string[] = [], err: string[] = [], prompts: string[] = [];
  const ctx = {
    home: kr,
    places: { userRecipes: `${kr}/recipes`, devRecipes: null, feedDir: `${kr}/feed`, bundled: null },
    repo: null,
    registry: null,
    out: (s = "") => void out.push(s),
    err: (s: string) => void err.push(s),
  };
  const add = async (pos: string[], flags: Obj, input: KeyIn, deps: Obj = {}) => {
    out.length = 0;
    err.length = 0;
    prompts.length = 0;
    const code = await cmdAdd(ctx as any, pos, flags, {
      input,
      platform: "darwin",
      prompt: (s: string) => void prompts.push(s),
      ...deps,
    });
    return { code, out: out.join("\n"), err: err.join("\n"), prompts: prompts.join("") };
  };
  const ledger = async (): Promise<Obj[]> => {
    try {
      return JSON.parse(await Deno.readTextFile(`${kr}/ledger.json`));
    } catch {
      return [];
    }
  };
  const close = () => {
    Deno.chdir(saved.cwd);
    Deno.env.set("PATH", saved.PATH);
    if (saved.HOME) Deno.env.set("HOME", saved.HOME);
    if (saved.port === undefined) Deno.env.delete("KEYSTAND_NEXT_PORT");
    else Deno.env.set("KEYSTAND_NEXT_PORT", saved.port);
  };
  return { home, kr, proj, add, ledger, close };
}

const noKey = (...texts: string[]) => {
  for (const t of texts) {
    assert(!t.includes(KEY), "the key value leaked");
    assert(!t.includes(KEY.slice(3, 20)), "part of the key leaked");
  }
};

Deno.test("readHidden: echo off, nothing shown, edits and escape sequences handled, raw mode restored", async () => {
  // typed with a typo fixed by Backspace, pasted with bracketed-paste markers, then Enter
  const t = term([KEY.slice(0, 10) + "X\x7f", "\x1b[200~" + KEY.slice(10) + "\x1b[201~", "\r"]);
  const got = await readHidden(t);
  assertEquals(new TextDecoder().decode(got!), KEY);
  assertEquals(t.raw, [true, false], "raw mode on while reading, then back off");
  // Ctrl-U clears the line; arrow keys are dropped
  const u = await readHidden(term(["garbage\x15", "\x1b[D" + KEY + "\n"]));
  assertEquals(new TextDecoder().decode(u!), KEY);
  // Ctrl-C cancels; Ctrl-D on an empty line cancels; EOF with nothing typed cancels
  const c = term([KEY.slice(0, 8), "\x03"]);
  assertEquals(await readHidden(c), null);
  assertEquals(c.raw, [true, false], "raw mode is restored after a cancel too");
  assertEquals(await readHidden(term(["\x04"])), null);
  assertEquals(await readHidden(term([])), null);
});

Deno.test({
  name: "add: a key typed at the hidden prompt is checked and delivered like a mint (origin manual), never printed",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const r = await rig();
    try {
      const res = await r.add(["mockdash"], { "--label": "laptop", "--account": "me@example.com" }, term([KEY + "\r"]));
      assertEquals(res.code, 0, res.err + res.out);
      // the prompt says what to do and shows nothing of the value (not even its length)
      assert(res.prompts.includes("Nothing will show"), res.prompts);
      assert(res.prompts.includes("starts with mk_"), res.prompts);
      assert(!/\*/.test(res.prompts) && !res.prompts.includes(String(KEY.length)), res.prompts);
      // the output: the variable, the hint, where it went
      assert(res.out.includes("added your key") && res.out.includes("-> MOCKDASH_API_KEY"), res.out);
      assert(res.out.includes("✓ .env: MOCKDASH_API_KEY") && res.out.includes("✓ Keychain"), res.out);
      noKey(res.out, res.err, res.prompts);
      const es = await r.ledger();
      assertEquals(es.length, 1);
      const e = es[0];
      assertEquals(
        [e.status, e.site, e.source, e.origin, e.owner, e.management, e.valueKnown, e.label, e.account, e.var],
        [
          "active",
          "mockdash",
          "manual",
          "manual",
          "unknown",
          "tracked",
          true,
          "laptop",
          "me@example.com",
          "MOCKDASH_API_KEY",
        ],
      );
      assert(/^[0-9a-f]{64}$/.test(e.sha256) && e.id === e.sha256.slice(0, 12), "id and sha256");
      // hint: at most the first 8 characters, an ellipsis, the last 4 (whatever the prefix)
      assertEquals(e.hint, `${KEY.slice(0, 8)}…${KEY.slice(-4)}`);
      assertEquals(e.history?.[0]?.event, "pasted");
      const raw = await Deno.readTextFile(`${r.kr}/ledger.json`);
      assert(!raw.includes(KEY), "the ledger holds no value");
      assert(!/"(loc|path)":\s*"\//.test(raw), "the ledger holds no file path");
      const env = await Deno.readTextFile(`${r.proj}/.env`);
      assert(env.includes(`MOCKDASH_API_KEY=${KEY}`), ".env got the key");
      // --json: the keystand.result/1 envelope, still no value
      const j = await r.add(["mockdash"], { "--json": true, "--var": "OTHER_KEY" }, term([KEY + "\r"]));
      const doc = JSON.parse(j.out);
      assertEquals([doc.schema, doc.status, doc.action, doc.var], ["keystand.result/1", "ok", "added", "OTHER_KEY"]);
      noKey(j.out, j.err);
    } finally {
      r.close();
    }
  },
});

Deno.test({
  name: "add: refuses argv, env and a missing terminal (an agent's shell, Claude Code's `!`) unless --stdin",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const r = await rig();
    try {
      // a key on the command line, positional or as a flag: refused, and never echoed back
      for (const [pos, flags] of [[["mockdash", KEY], {}], [["mockdash"], { "--key": KEY }]] as const) {
        const a = await r.add([...pos], { ...flags }, term([KEY + "\r"]));
        assertEquals(a.code, 1, a.err);
        assert(a.err.includes("never takes a key on the command line"), a.err);
        assert(a.err.includes("treat it as exposed"), a.err);
        noKey(a.out, a.err);
      }
      // no terminal on stdin and no --stdin: refused before anything is read, even with a key in the environment
      Deno.env.set("KEYSTAND_KEY", KEY);
      Deno.env.set("MOCKDASH_API_KEY", KEY);
      try {
        const n = await r.add(["mockdash"], {}, term([KEY + "\n"], false));
        assertEquals(n.code, 2, n.err);
        assert(n.err.includes("separate terminal"), n.err);
        assert(n.err.includes("keystand add mockdash --browser"), n.err);
        assert(n.err.includes("Never paste a key into an AI chat"), n.err);
        noKey(n.out, n.err);
      } finally {
        Deno.env.delete("KEYSTAND_KEY");
        Deno.env.delete("MOCKDASH_API_KEY");
      }
      assertEquals(await r.ledger(), [], "nothing was saved");
      // --stdin, piped (a password manager CLI): accepted
      const p = await r.add(["mockdash"], { "--stdin": true }, term([KEY + "\n"], false));
      assertEquals(p.code, 0, p.err + p.out);
      noKey(p.out, p.err);
      assertEquals((await r.ledger()).length, 1);
    } finally {
      r.close();
    }
  },
});

Deno.test({
  name: "add --from-clipboard: read through the runner (fake pbpaste), then cleared on request",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    const r = await rig();
    try {
      const a = await r.add(["mockdash"], { "--from-clipboard": true, "--clear-clipboard": true }, term([], false));
      assertEquals(a.code, 0, a.err + a.out);
      assert(a.out.includes("clipboard cleared"), a.out);
      noKey(a.out, a.err);
      assertEquals((await Deno.readTextFile(`${r.home}/clipcalls`)).trim(), "pbcopy 0", "cleared with an empty copy");
      const es = await r.ledger();
      assertEquals([es.length, es[0].origin], [1, "manual"]);
      // at a terminal it asks; "n" keeps the clipboard
      await Deno.writeTextFile(`${r.home}/clip`, KEY);
      const b = await r.add(["mockdash"], { "--from-clipboard": true }, term(["n\n"]));
      assertEquals(b.code, 0, b.err + b.out);
      assert(b.prompts.includes("Clear the clipboard now?"), b.prompts);
      assert(b.out.includes("still on the clipboard"), b.out);
      // an empty clipboard
      await Deno.writeTextFile(`${r.home}/clip`, "");
      const c = await r.add(["mockdash"], { "--from-clipboard": true }, term([], false));
      assertEquals(c.code, 1);
      assert(c.err.includes("clipboard is empty"), c.err);
    } finally {
      r.close();
    }
  },
});

Deno.test({
  name: "add: validation (prefix, key pattern, the recipe's check on its own host) saves nothing on a bad key",
  sanitizeResources: false,
  sanitizeOps: false,
  fn: async () => {
    // a check host baked into the binary: the check runs here, through the injected fetch
    const host = CHECK_HOSTS[0];
    const recipe = {
      ...RECIPE,
      domains: ["mockdash.dev", host.split(".").slice(-2).join(".")],
      check: { url: `https://${host}/v1/me`, header: "Authorization", value: "Bearer {key}" },
    };
    ceilingForTests("mockdash", recipe.domains); // the made-up site gets checks as a registry site would
    const r = await rig(recipe);
    const seen: string[] = [];
    const fetchFn = ((u: string, init: Obj) => {
      seen.push(new URL(u).hostname);
      const auth = String(init.headers.Authorization ?? "");
      return Promise.resolve(new Response("{}", { status: auth.includes("dead0") ? 401 : 200 }));
    }) as unknown as typeof fetch;
    try {
      const bad = await r.add(["mockdash"], {}, term(["not a key\r"]));
      assertEquals(bad.code, 1);
      assert(bad.err.includes("doesn't look like a mockdash key"), bad.err);
      const pre = await r.add(["mockdash"], {}, term(["zz_" + "ab12Cd".repeat(6) + "\r"]));
      assertEquals(pre.code, 1);
      assert(pre.err.includes("should start with mk_"), pre.err);
      const dead = await r.add(["mockdash"], {}, term([DEAD + "\r"]), { fetchFn });
      assertEquals(dead.code, 1);
      assert(dead.err.includes("says this key doesn't work"), dead.err);
      assert(!dead.err.includes(DEAD), "the dead key isn't echoed");
      assertEquals(await r.ledger(), [], "nothing saved for a bad key");
      const ok = await r.add(["mockdash"], {}, term([KEY + "\r"]), { fetchFn });
      assertEquals(ok.code, 0, ok.err + ok.out);
      assert(ok.out.includes("mockdash accepted the key"), ok.out);
      assertEquals([...new Set(seen)], [host], "the key went only to the recipe's check host");
      noKey(ok.out, ok.err);
    } finally {
      r.close();
    }
  },
});

Deno.test("a get Keystand can't do names both by-hand routes; a rerun-fixable failure or a choice doesn't", () => {
  const nh = withByHand(
    result("needs_human", { site: "mockdash", human: { who: "human", action: "x" } }),
    "mockdash",
    true,
  );
  assert(nh.notes.includes(byHand("mockdash")));
  assertEquals(nh.byHand, { popup: "keystand add mockdash --browser", terminal: "keystand add mockdash" });
  assert(byHand("mockdash").includes("in their own terminal (with the Keystand extension"));
  assert(byHand("mockdash").includes("`keystand add mockdash` in their own terminal"));
  const er = withByHand(result("error", { site: "mockdash", error: "boom" }), "mockdash", true);
  assert(er.notes.includes(byHand("mockdash")));
  const pick = withByHand(result("needs_human", { site: "mockdash", candidates: [{ key_id: "a" }] }), "mockdash", true);
  assertEquals(pick.notes, []);
  const ok = withByHand(result("ok", { site: "mockdash" }), "mockdash", true);
  assertEquals(ok.notes, []);
  // the Windows run: a store timeout (nothing made, safe to rerun) and a sign-in got "paste it by hand" too
  const st = Object.assign(result("needs_human", { site: "mockdash", human: { who: "human", action: "x" } }), {
    action: "store_not_ready",
    nothing_created: true,
    safe_to_rerun: true,
  });
  assertEquals([withByHand(st, "mockdash", true).byHand, st.notes], [undefined, []]);
  const login = withByHand(
    result("needs_human", { site: "mockdash", human: { who: "human", action: "x" } }),
    "mockdash",
  );
  assertEquals([login.byHand, login.notes], [undefined, []], "not marked as a broken recipe: no by-hand note");
});

Deno.test("the clipboard tools run only from the CLI binary, never the helper", () => {
  const run = (p: { flags: string[] }) => p.flags.find((f) => f.startsWith("--allow-run=")) ?? "";
  for (const t of CLIPBOARD_CLIS) {
    assert(run(PHASE4_CLI).split(/[=,]/).includes(t), t);
    assert(!run(PHASE4_HELPER).split(/[=,]/).includes(t), t);
  }
});
