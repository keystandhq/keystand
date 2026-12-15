// `deno task deploy:feed [--dry-run]`: build, sign and publish the recipe feed (recipes.keystand.dev) from this
// machine, the way deploy:site does for keystand.dev. The recipes come from the MAIN branch of
// keystandhq/keystand-recipes (never a side branch, never the lock); the tooling comes from origin/main of this repo.
// Both are checked out fresh in a temp folder, so nothing uncommitted can reach the feed. Steps: fetch, lint and
// sign (tools/feed_publish.ts: refuses a recipe that fails lint, self-verifies the signature and every hash), copy
// v1/ onto the gh-pages branch of keystand-recipes, push, then check recipes.keystand.dev serves exactly those bytes.
// The signing key never leaves ~/.keystand (feed_publish reads it itself). --dry-run stops before the push.
// Part of a release: .claude/skills/keystand-release/SKILL.md; docs/release.md.

const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const REPO = "https://github.com/keystandhq/keystand-recipes.git";
const FEED = Deno.env.get("KEYSTAND_FEED_URL") ?? "https://recipes.keystand.dev/v1/recipes.json";
const IDENT = ["-c", "user.name=indraneelk", "-c", "user.email=10608798+indraneelk@users.noreply.github.com"];
const dryRun = Deno.args.includes("--dry-run");
if (Deno.args.some((a) => a !== "--dry-run")) {
  console.error("usage: deno task deploy:feed [--dry-run]");
  Deno.exit(2);
}

async function run(cmd: string, a: string[], cwd = ROOT): Promise<string> {
  const r = await new Deno.Command(cmd, { args: a, cwd, stdout: "piped", stderr: "inherit" }).output();
  if (!r.success) throw new Error(`${cmd} ${a.join(" ")} failed (exit ${r.code})`);
  return new TextDecoder().decode(r.stdout).trim();
}
async function stream(cmd: string, a: string[], cwd: string): Promise<void> {
  const r = await new Deno.Command(cmd, { args: a, cwd, stdout: "inherit", stderr: "inherit" }).output();
  if (!r.success) throw new Error(`${cmd} ${a.join(" ")} failed (exit ${r.code})`);
}
const say = (s: string) => console.log(`deploy:feed: ${s}`);

await run("git", ["fetch", "-q", "origin"]);
const tool = await run("git", ["rev-parse", "--verify", "origin/main^{commit}"]);
const tmp = await Deno.makeTempDir({ prefix: "keystand-deploy-feed-" });
const tree = `${tmp}/keystand`;
await run("git", ["worktree", "add", "-q", "--detach", tree, tool]);
try {
  // the recipes: a clone of keystand-recipes at the tip of its main branch, placed where the tools expect recipes/
  await run("git", ["clone", "-q", "--branch", "main", REPO, `${tree}/recipes`]);
  const sha = await run("git", ["rev-parse", "HEAD"], `${tree}/recipes`);
  const subject = await run("git", ["log", "-1", "--format=%s", sha], `${tree}/recipes`);
  say(`recipes: keystand-recipes main ${sha.slice(0, 7)}: ${subject}`);
  say(`tools: keystand origin/main ${tool.slice(0, 7)}`);

  const out = `${tmp}/out`;
  await stream("deno", ["run", "-A", "tools/feed_publish.ts", "--out", out, "--commit", sha], tree);
  const bundle = await Deno.readFile(`${out}/v1/recipes.json`);
  const sig = await Deno.readFile(`${out}/v1/recipes.json.sig`);
  const info = JSON.parse(new TextDecoder().decode(bundle));
  const sites = Object.keys(info.recipes ?? {});
  say(`signed version ${info.version}: ${sites.length} recipes`);

  const live = await fetch(FEED, { headers: { "cache-control": "no-cache" } }).then((r) => r.ok ? r.json() : null)
    .catch(() => null);
  if (live) {
    const was = Object.keys(live.recipes ?? {});
    const added = sites.filter((s) => !was.includes(s));
    const gone = was.filter((s) => !sites.includes(s));
    const changed = sites.filter((s) => was.includes(s) && live.recipes[s].hash !== info.recipes[s].hash);
    say(`live is version ${live.version} (${was.length} recipes)`);
    say(`  added:   ${added.join(", ") || "none"}`);
    say(`  removed: ${gone.join(", ") || "none"}`);
    say(`  changed: ${changed.join(", ") || "none"}`);
    if (Number(info.version) <= Number(live.version)) throw new Error("the new version is not newer than the live one");
  }
  if (dryRun) {
    say("dry run: built, signed and verified; nothing pushed");
  } else {
    const pages = `${tmp}/pages`;
    await run("git", ["clone", "-q", "--branch", "gh-pages", REPO, pages]);
    await Deno.mkdir(`${pages}/v1`, { recursive: true });
    await Deno.writeFile(`${pages}/v1/recipes.json`, bundle);
    await Deno.writeFile(`${pages}/v1/recipes.json.sig`, sig);
    await run("git", ["add", "v1"], pages);
    await run(
      "git",
      [...IDENT, "commit", "-q", "-m", `feed ${info.version}: keystand-recipes main ${sha.slice(0, 7)}`],
      pages,
    );
    await run("git", ["push", "-q", "origin", "gh-pages"], pages);
    let ok = false;
    for (let i = 0; i < 24 && !ok; i++) {
      if (i) await new Promise((r) => setTimeout(r, 10000));
      const r = await fetch(`${FEED}?d=${Date.now()}`, { headers: { "cache-control": "no-cache" } }).catch(() => null);
      ok = !!r && r.ok &&
        new TextDecoder().decode(new Uint8Array(await r.arrayBuffer())) === new TextDecoder().decode(bundle);
    }
    if (ok) say(`published: recipes.keystand.dev serves version ${info.version}. Next: deno task ship`);
    else {
      say("pushed, but recipes.keystand.dev doesn't serve the new bundle yet (GitHub Pages can take a few minutes).");
      say("run deno task ship in a few minutes");
      Deno.exit(1);
    }
  }
} finally {
  await run("git", ["worktree", "remove", "--force", tree]).catch(() => {});
  await Deno.remove(tmp, { recursive: true }).catch(() => {});
}
