// Deploy-platform stores against fakes that now behave like the real CLIs (no TTY: prompts fail, an existing Vercel
// variable needs --force, firebase must not redeploy, a missing Worker is not silently created).
import { assert, assertEquals } from "./_assert.ts";
import { caught, fakeTest } from "./_fakes.ts";
import { KeyCtx, Secret, StoreError } from "../../src/helper/stores/base.ts";
import { make } from "../../src/helper/stores/registry.ts";
import { Result } from "../../src/helper/stores/runner.ts";

const KEY = "kgt_" + crypto.randomUUID().replaceAll("-", "") + "Zq9";

async function ctx(value = KEY, variable = "EXAMPLE_API_KEY") {
  const sha = await new Secret(value).sha256();
  return new KeyCtx({ key_id: sha.slice(0, 12), site: "example", var: variable, sha256: sha });
}

fakeTest("vercel: overwrite needs --force, nothing prompts, the key is only on stdin", async (f) => {
  const s = make("vercel", { project: "app", environment: "preview" }, { home: f.home });
  const p1 = await s.store(await ctx(), new Secret(KEY));
  const k2 = KEY + "2";
  const p2 = await s.store(await ctx(k2), new Secret(k2)); // same name again: replaced, not an error
  assertEquals(p1.loc, p2.loc);
  const adds = (await f.calls("vercel")).filter((c) => c.argv[0] === "env" && c.argv[1] === "add");
  assertEquals(adds.length, 2);
  for (const c of adds) {
    for (const flag of ["--sensitive", "--force", "--yes", "--non-interactive"]) assert(c.argv.includes(flag), flag);
    assertEquals(c.argv[c.argv.indexOf("--environment") + 1], "preview");
    assert(!JSON.stringify(c.argv).includes(KEY) && !JSON.stringify(c.env).includes(KEY));
  }
  assertEquals(adds[1].stdin, k2);
  assertEquals(await s.delete(p2, null), "deleted");
  assertEquals(await s.delete(p2, null), "absent");
});

fakeTest("wrangler: a missing Worker is refused before `secret put` could create it", async (f) => {
  const s = make("wrangler", { worker: "typo-worker" }, { home: f.home });
  await f.scenario({ wrangler: { mode: "missing_worker", match: "secret list" } });
  const c = await ctx();
  const e = await caught(() => s.store(c, new Secret(KEY)));
  assert(e instanceof StoreError && e.kind === "not_found", String(e));
  assert(!(await f.calls("wrangler")).some((c) => c.argv[1] === "put"));
});

fakeTest("firebase: set never passes --force (no redeploy of the user's functions)", async (f) => {
  const s = make("firebase", { project: "proj" }, { home: f.home });
  await s.store(await ctx(), new Secret(KEY));
  const set = (await f.calls("firebase")).find((c) => c.argv[0] === "functions:secrets:set")!;
  assert(set.argv.includes("--non-interactive") && !set.argv.includes("--force"));
  assertEquals(set.stdin, KEY);
  assertEquals(await s.delete(await s.store(await ctx(), new Secret(KEY)), await ctx()), "deleted");
});

fakeTest("netlify: env:unset can't prompt (--force) and the key goes in by a 0600 file", async (f) => {
  const s = make("netlify", {}, { home: f.home });
  const p = await s.store(await ctx(), new Secret(KEY));
  assertEquals(await s.delete(p, await ctx()), "deleted");
  const calls = await f.calls("netlify");
  assert(calls.some((c) => c.argv[0] === "env:unset" && c.argv.includes("--force")));
  assert(!JSON.stringify(calls.map((c) => [c.argv, c.env])).includes(KEY));
});

fakeTest("deploy stores run their CLI in the project root (the folder's link)", async (f) => {
  const seen: Array<string | null | undefined> = [];
  const runner = (_argv: string[], o: any = {}) => {
    seen.push(o.cwd);
    return Promise.resolve(new Result(0, new TextEncoder().encode("{}"), new Uint8Array(), false));
  };
  for (
    const [name, opts] of [["vercel", { project: "app" }], ["railway", { service: "web" }], ["fly", {
      app: "a",
    }]] as const
  ) {
    const s = make(name, { ...opts, _root: "/work/app" }, { home: f.home, runner });
    await s.store(await ctx(), new Secret(KEY)).catch(() => {});
  }
  assert(seen.length >= 3 && seen.every((c) => c === "/work/app"), JSON.stringify(seen));
  const g = make("gh-secret", { repo: "me/app", _root: "/work/app" }, { home: f.home, runner });
  seen.length = 0;
  await g.store(await ctx(), new Secret(KEY)).catch(() => {});
  assertEquals(seen, [null]); // gh names the repo explicitly: no cwd needed
});

fakeTest("gh-secret: a 404 says what to check", async (f) => {
  await f.scenario({ gh: { mode: "error", match: "secret set" } });
  const s = make("gh-secret", { repo: "me/app" }, { home: f.home });
  assertEquals(s.fixFor("not_found")?.includes("gh auth status"), true);
});
