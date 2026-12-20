// `deno task publish:npm [--dry-run] [--no-wait]`: publish this release's npm packages from this machine, with one
// passkey tap per package and no tokens. Run it after the GitHub release (v<version>) is published and signed.
//
// What it does, in a temporary clean worktree of origin/main (never your working folder):
//   1. downloads the signed GitHub release v<deno.json version> and verifies its signature and every checksum;
//   2. stages the npm packages from it (`deno task release npm`), platform packages first, `keystand` last;
//   3. skips any package already on npm at that version; publishes the rest with `npm publish`;
//   4. waits for each to appear on the registry (new packages take a few minutes to about 20) and prints the result.
//
// The passkey: the account has two-factor on writes, so npm answers a publish with a web-login link. npm only follows
// that flow in an interactive terminal, so this runs `npm publish` inside a pseudo-terminal (macOS/Linux `script`),
// presses ENTER for it (npm opens the link in your default browser; the link is printed too), and npm itself waits
// for your tap and retries. No token or code ever passes through this program. `--dry-run` does steps 1-3 as a
// `npm publish --dry-run` (no login, no tap) and publishes nothing.
//
// Needs: `npm login` done on this machine once (a session, not a token), `gh`, `deno`. Part of a release:
// .claude/skills/keystand-release/SKILL.md; docs/release.md.

const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const dryRun = Deno.args.includes("--dry-run");
const noWait = Deno.args.includes("--no-wait");
if (Deno.args.some((a) => !["--dry-run", "--no-wait"].includes(a))) {
  console.error("usage: deno task publish:npm [--dry-run] [--no-wait]");
  Deno.exit(2);
}
const ORDER = ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64", "win32-x64", "keystand"];
const say = (s: string) => console.log(`publish:npm: ${s}`);

async function run(cmd: string, a: string[], cwd = ROOT, quiet = true): Promise<string> {
  const r = await new Deno.Command(cmd, { args: a, cwd, stdout: "piped", stderr: quiet ? "piped" : "inherit" })
    .output();
  if (!r.success) throw new Error(`${cmd} ${a.join(" ")} failed: ${new TextDecoder().decode(r.stderr).slice(-300)}`);
  return new TextDecoder().decode(r.stdout).trim();
}
async function stream(cmd: string, a: string[], cwd: string): Promise<void> {
  const r = await new Deno.Command(cmd, { args: a, cwd, stdout: "inherit", stderr: "inherit" }).output();
  if (!r.success) throw new Error(`${cmd} ${a.join(" ")} failed (exit ${r.code})`);
}
const onNpm = async (name: string, version: string): Promise<boolean> => {
  // from a neutral folder, so this repo's own npm config can't change the answer
  const r = await new Deno.Command("npm", {
    args: ["view", `${name}@${version}`, "version"],
    cwd: "/",
    stdout: "piped",
    stderr: "null",
  })
    .output();
  return r.success && new TextDecoder().decode(r.stdout).trim() === version;
};

/** With NODE_AUTH_TOKEN in the environment (an npm automation token, e.g. from Doppler), publish with it: no passkey, no
 * pseudo-terminal. The token goes in through an .npmrc that only names the variable; it is never printed or written. */
async function publishWithToken(dir: string): Promise<boolean> {
  const rc = `${dir}/../.npmrc-token`;
  await Deno.writeTextFile(rc, "//registry.npmjs.org/:_authToken=${NODE_AUTH_TOKEN}\n", { mode: 0o600 });
  try {
    const r = await new Deno.Command("npm", {
      args: ["publish", "--access", "public", "--userconfig", rc],
      cwd: dir,
      stdout: "inherit",
      stderr: "inherit",
    }).output();
    return r.success;
  } finally {
    await Deno.remove(rc).catch(() => {});
  }
}

/** `npm publish` in a pseudo-terminal, with ENTER pressed once for its "open in the browser" prompt. */
async function publishInPty(dir: string): Promise<boolean> {
  const linux = Deno.build.os === "linux";
  const child = new Deno.Command("script", {
    args: linux
      ? ["-qec", "npm publish --access public", "/dev/null"] // util-linux script
      : ["-q", "/dev/null", "npm", "publish", "--access", "public"], // BSD/macOS script
    cwd: dir,
    stdin: "piped",
    stdout: "inherit",
    stderr: "inherit",
  }).spawn();
  const w = child.stdin.getWriter();
  await new Promise((r) => setTimeout(r, 4000)); // let npm reach its prompt (a stray ENTER is harmless)
  await w.write(new TextEncoder().encode("\n")).catch(() => {});
  const st = await child.status;
  await w.close().catch(() => {});
  return st.success;
}

await run("git", ["fetch", "-q", "origin"]);
const sha = await run("git", ["rev-parse", "--verify", "origin/main^{commit}"]);
const tmp = await Deno.makeTempDir({ prefix: "keystand-publish-npm-" });
const tree = `${tmp}/keystand`;
await run("git", ["worktree", "add", "-q", "--detach", tree, sha]);
let failed = false;
try {
  const version = JSON.parse(await Deno.readTextFile(`${tree}/deno.json`)).version as string;
  say(`version ${version} (origin/main ${sha.slice(0, 7)})`);
  await Deno.mkdir(`${tree}/dist/release`, { recursive: true });
  await run("gh", [
    "release",
    "download",
    `v${version}`,
    "--repo",
    "keystandhq/keystand",
    "--dir",
    `${tree}/dist/release`,
  ], ROOT);
  await stream("deno", ["task", "recipes"], tree); // the recipes clone is not in git; the site build reads it
  await stream("deno", ["task", "release", "verify"], tree); // the signature, then every checksum
  await stream("deno", ["task", "release", "npm"], tree); // stages dist/release/npm/<pkg>
  const todo: { dir: string; name: string }[] = [];
  for (const p of ORDER) {
    const dir = `${tree}/dist/release/npm/${p}`;
    const pj = JSON.parse(await Deno.readTextFile(`${dir}/package.json`));
    if (pj.version !== version) throw new Error(`${pj.name} is ${pj.version}, not ${version}`);
    if (await onNpm(pj.name, version)) say(`${pj.name}@${version} is already on npm: skipped`);
    else todo.push({ dir, name: pj.name });
  }
  if (!todo.length) say("nothing to publish");
  for (const t of todo) {
    if (dryRun) {
      await stream("npm", ["publish", "--access", "public", "--dry-run"], t.dir);
      continue;
    }
    say(
      Deno.env.get("NODE_AUTH_TOKEN")
        ? `publishing ${t.name}@${version} with the npm token`
        : `publishing ${t.name}@${version}: approve with your passkey when npm's page opens`,
    );
    if (!await (Deno.env.get("NODE_AUTH_TOKEN") ? publishWithToken(t.dir) : publishInPty(t.dir))) {
      throw new Error(`npm publish failed for ${t.name}; nothing after it was published`);
    }
  }
  if (dryRun) say("dry run: nothing published");
  else if (!noWait) {
    for (const t of todo) {
      let ok = false;
      for (let i = 0; i < 60 && !ok; i++) {
        if (i) await new Promise((r) => setTimeout(r, 30000));
        ok = await onNpm(t.name, version);
      }
      say(
        `${t.name}@${version}: ${
          ok ? "live on npm" : "not on npm yet (npm can take a while); run deno task ship later"
        }`,
      );
      if (!ok) failed = true;
    }
  }
} finally {
  await run("git", ["worktree", "remove", "--force", tree]).catch(() => {});
  await Deno.remove(tmp, { recursive: true }).catch(() => {});
}
if (failed) Deno.exit(1);
