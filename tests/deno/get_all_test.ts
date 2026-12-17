// `keystand get` with no site (src/cli/get_all.ts): one question, one line per key, and never a setup without a person.
// deno-lint-ignore-file no-explicit-any no-control-regex
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, tempHome } from "./_helpers.ts";
import { cmdGetAll, type GetAllDeps, resultLines } from "../../src/cli/get_all.ts";
import type { Ctx } from "../../src/cli/next.ts";

allowTestRoots();

const PLAN = {
  needed: [{ var: "OPENAI_API_KEY", site: "openai", sources: ["app.py"] }],
  config: { stores: ["env"], sites: { openai: {} } },
  write: { changes: true, gitignore: "missing" },
};

async function run(o: {
  tty?: boolean;
  answer?: string | null;
  flags?: Record<string, true>;
  plan?: any;
  configured?: boolean;
  results?: any[];
}) {
  const dir = await Deno.realPath(await tempHome());
  allowTestRoots(dir);
  await Deno.mkdir(`${dir}/.git`);
  if (o.configured) await Deno.writeTextFile(`${dir}/.keystand.json`, '{"sites":{"openai":{}}}');
  const out: string[] = [], calls: string[] = [];
  const c = { home: dir, places: null, out: (s = "") => out.push(s), err: (s: string) => out.push(s) } as any as Ctx;
  const d: GetAllDeps = {
    term: {
      stdinTty: () => o.tty !== false,
      stdoutTty: () => o.tty !== false,
      ask: (q) => (out.push(q), o.answer === undefined ? "" : o.answer),
    },
    init: (ic, _p, f) => {
      calls.push(f["--yes"] ? "init --yes" : "init plan");
      if (f["--json"]) ic.out(JSON.stringify(o.plan ?? PLAN));
      return Promise.resolve(0);
    },
    up: (uc) => {
      calls.push("up");
      uc.out(JSON.stringify(o.results ?? [{ site: "openai", status: "ok" }]));
      uc.err("keystand: run your app: npm start");
      return Promise.resolve(0);
    },
  };
  const was = Deno.cwd();
  Deno.chdir(dir);
  try {
    return { code: await cmdGetAll(c, o.flags ?? {}, d), text: out.join("\n"), calls };
  } finally {
    Deno.chdir(was);
  }
}

Deno.test("get with no site: shows what the code needs, Enter sets it up and gets the keys", async () => {
  const r = await run({});
  assertEquals(r.code, 0);
  assertEquals(r.calls, ["init plan", "init --yes", "up"]);
  for (
    const s of ["Your code needs 1 key", "app.py", "put it in .env?", "Press Enter for yes", "All set.", "npm start"]
  ) {
    assert(r.text.includes(s), `${s}\n${r.text}`);
  }
  assert(!r.text.includes("keystand:"), r.text);
  assert(!r.text.includes("{"), "no JSON on screen");
});

Deno.test("get with no site: n or Ctrl-D writes nothing and gets nothing", async () => {
  for (const answer of ["n", null]) {
    const r = await run({ answer });
    assertEquals(r.calls, ["init plan"]);
    assert(r.text.includes("Nothing changed."), r.text);
  }
});

Deno.test("get with no site: the question names every place a key will go", async () => {
  const plan = { ...PLAN, config: { stores: ["env"], sites: { openai: { stores: ["env", "gh-secret"] } } } };
  const r = await run({ plan, answer: "n" });
  assert(r.text.includes("put it in .env and GitHub Actions?"), r.text);
});

Deno.test("get with no site: a project already set up isn't asked anything", async () => {
  const r = await run({ configured: true, plan: { ...PLAN, write: { changes: false, gitignore: "ok" } } });
  assertEquals(r.calls, ["init plan", "up"]);
  assert(!r.text.includes("Press Enter"), r.text);
});

Deno.test("get with no site: without a terminal it never sets a project up", async () => {
  const fresh = await run({ tty: false });
  assertEquals([fresh.code, fresh.calls], [2, []]);
  const set = await run({ tty: false, configured: true });
  assertEquals(set.calls, ["up"]);
  const json = await run({ flags: { "--json": true } });
  assertEquals(json.calls, ["up"]);
});

Deno.test("get with no site: a vault to choose is left to init", async () => {
  const r = await run({ plan: { ...PLAN, op_vault: { pending: true } } });
  assertEquals([r.code, r.calls], [2, ["init plan"]]);
  assert(r.text.includes("keystand init"), r.text);
});

Deno.test("get with no site: yellow is what needs you, red is what broke", () => {
  const names = new Map([["a", "Anthropic"], ["b", "Hugging Face"], ["c", "Tavily"]]);
  const ui = { width: 80, color: true };
  const t = resultLines(
    ui,
    [
      { site: "a", status: "ok" },
      { site: "b", status: "needs_human", human: { action: "sign in, in Chrome" } },
      { site: "c", status: "error", error: "the site didn't load" },
    ],
    names,
    "npm start",
  ).join("\n");
  assert(t.includes("\x1b[32m✓\x1b[0m Anthropic"), t);
  assert(/\x1b\[33m! Hugging Face +sign in, in Chrome/.test(t), t);
  assert(/\x1b\[31m✗ Tavily +the site didn't load/.test(t), t);
  assert(t.includes("1 of 3 ready"), t);
  assert(!t.includes("All set"), t);
});

Deno.test("get with no site: one thing in the way of every key is said once", () => {
  const stuck = (site: string) => ({
    site,
    status: "needs_human",
    human: { action: "Start Keystand: keystand start" },
  });
  const t = resultLines(null, [stuck("a"), stuck("b")], new Map(), null).join("\n");
  assertEquals(t.split("Start Keystand").length, 2, t);
});
