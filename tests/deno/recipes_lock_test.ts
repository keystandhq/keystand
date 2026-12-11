// recipes/ is fetched from indraneelk/keystand-recipes at the commit recipes.lock.json pins (tools/recipes.ts,
// `deno task recipes`). The first test is the guard every other recipe-reading test relies on: it fails, naming the
// state, when recipes/ was edited or moved off the lock. The rest drive the tool against throwaway git repos.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { classify, describe, ensure, readLock, RecipesError, recipesState, update } from "../../tools/recipes.ts";

Deno.test("recipes/ is exactly the keystand-recipes commit recipes.lock.json pins", async () => {
  const s = await recipesState(ROOT);
  if (s.kind !== "current") throw new Error(describe(s));
});

Deno.test("recipes are not tracked here: recipes/ is gitignored and nothing under it is in the index", async () => {
  const ignore = await Deno.readTextFile(`${ROOT}/.gitignore`);
  assert(ignore.split("\n").includes("/recipes/"));
  const r = await new Deno.Command("git", { args: ["-C", ROOT, "ls-files", "recipes"], stdout: "piped" }).output();
  assertEquals(new TextDecoder().decode(r.stdout).trim(), "");
  assert(await readLock(ROOT), "recipes.lock.json");
});

// ------------------------------------------------------------------ the tool, on throwaway repos

async function sh(cwd: string, ...args: string[]): Promise<string> {
  const o = await new Deno.Command("git", {
    args: ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (o.code !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(o.stderr)}`);
  return new TextDecoder().decode(o.stdout).trim();
}

async function commit(repo: string, files: Record<string, string | null>, msg: string): Promise<string> {
  for (const [p, body] of Object.entries(files)) {
    if (body === null) await Deno.remove(`${repo}/${p}`);
    else {
      await Deno.mkdir(`${repo}/${p}`.replace(/\/[^/]+$/, ""), { recursive: true });
      await Deno.writeTextFile(`${repo}/${p}`, body);
    }
  }
  await sh(repo, "add", "-A");
  await sh(repo, "commit", "-q", "-m", msg);
  return await sh(repo, "rev-parse", "HEAD");
}

async function lockTo(root: string, remote: string, c: string): Promise<void> {
  const tree = await sh(remote, "rev-parse", `${c}^{tree}`);
  await Deno.writeTextFile(`${root}/recipes.lock.json`, JSON.stringify({ repo: "o/r", commit: c, tree }) + "\n");
}

async function setup() {
  const d = await Deno.makeTempDir({ prefix: "keystand-recipes-test-" });
  const remote = `${d}/remote`, root = `${d}/root`;
  await Deno.mkdir(remote);
  await Deno.mkdir(root);
  await sh(remote, "init", "-q");
  await sh(remote, "checkout", "-q", "-b", "main");
  const c1 = await commit(remote, { "a.json": "{}\n", "b.json": "{}\n", "v2/a.json": "{}\n", "LICENSE": "x\n" }, "one");
  await lockTo(root, remote, c1);
  const logs: string[] = [];
  const o = { root, url: remote, sources: [] as string[], cache: `${d}/cache.git`, log: (m: string) => logs.push(m) };
  return { d, remote, root, c1, logs, o };
}

Deno.test("recipes tool: fetch once, silent when current, an edit is named and left alone, update reports sites", async () => {
  const { d, remote, root, c1, logs, o } = await setup();
  try {
    assertEquals((await recipesState(root)).kind, "missing");
    assertEquals((await ensure(o)).kind, "current");
    assertEquals(logs.length, 1);
    assert(logs[0].includes("fetched"), logs[0]);
    assertEquals(await Deno.readTextFile(`${root}/recipes/a.json`), "{}\n");
    await ensure(o);
    assertEquals(logs.length, 1, "silent when already current");

    // a hand edit: the state names it and the tool keeps it
    await Deno.writeTextFile(`${root}/recipes/a.json`, '{"edited": true}\n');
    const s = await recipesState(root);
    assertEquals([s.kind, s.dirty, s.changed], ["unlocked", true, ["a.json"]]);
    assert(describe(s).includes("keystand-recipes") && describe(s).includes("a.json"), describe(s));
    await ensure(o);
    assertEquals(logs.length, 2);
    assertEquals(await Deno.readTextFile(`${root}/recipes/a.json`), '{"edited": true}\n');
    // a new untracked file counts too
    await sh(`${root}/recipes`, "checkout", "--", ".");
    await Deno.writeTextFile(`${root}/recipes/new.json`, "{}\n");
    assertEquals((await recipesState(root)).kind, "unlocked");
    await Deno.remove(`${root}/recipes/new.json`);
    assertEquals((await recipesState(root)).kind, "current");

    // keystand-recipes moves on: update moves the lock and says what changed
    const c2 = await commit(remote, { "c.json": "{}\n", "b.json": null, "v2/a.json": '{"v": 2}\n' }, "two");
    const u = await update(o);
    assertEquals([u.from, u.to, u.commits], [c1, c2, 1]);
    assertEquals([u.added, u.removed, u.changed], [["c"], ["b"], ["a"]]);
    assertEquals((await readLock(root))!.commit, c2);
    assertEquals((await recipesState(root)).kind, "current");

    // the lock goes back (e.g. an older checkout of this repo): a clean detached clone follows it
    await lockTo(root, remote, c1);
    assertEquals((await recipesState(root)).kind, "stale");
    assertEquals((await ensure(o)).kind, "current");
    assert(await Deno.stat(`${root}/recipes/b.json`).then(() => true));
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

Deno.test("recipes tool: unreachable repo with no local copy fails in one line saying what to run", async () => {
  const { d, o } = await setup();
  try {
    let msg = "";
    try {
      await ensure({ ...o, url: `${d}/nowhere` });
    } catch (e) {
      assert(e instanceof RecipesError);
      msg = e.message;
    }
    assert(msg.includes("cannot get keystand-recipes commit") && msg.includes("deno task recipes"), msg);
    assert(!msg.includes("\n"));
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

Deno.test("recipes tool: a local clone that has the commit is used before the network", async () => {
  const { d, remote, root, o } = await setup();
  try {
    await ensure({ ...o, url: `${d}/nowhere`, sources: [remote] });
    assertEquals((await recipesState(root)).kind, "current");
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

Deno.test("recipes tool: a recipes/ folder that is not a clone is refused, never overwritten", async () => {
  const { d, root, o } = await setup();
  try {
    await Deno.mkdir(`${root}/recipes`);
    await Deno.writeTextFile(`${root}/recipes/a.json`, "{}\n");
    assertEquals((await recipesState(root)).kind, "not-a-clone");
    let threw = false;
    await ensure(o).catch((e) => threw = e instanceof RecipesError);
    assert(threw);
    assertEquals(await Deno.readTextFile(`${root}/recipes/a.json`), "{}\n");
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

Deno.test("recipes tool: classify sorts v1 adds/removes and folds v2 changes into changed", () => {
  assertEquals(classify("A\tx.json\nD\ty.json\nM\tv2/z.json\nA\tv2/x.json\nM\tREADME.md\n"), {
    added: ["x"],
    removed: ["y"],
    changed: ["z"],
    other: ["README.md"],
  });
});
