// `deno task deploy:site [--dry-run] [--ref REF]`: build keystand.dev from a pushed commit and deploy it from this
// machine to the Cloudflare Pages project keystand-site (what .github/workflows/site.yml does, without GitHub
// Actions). It builds in a temporary clean worktree of origin/main (or --ref), never in the working folder, so
// uncommitted or unpushed changes can't reach the live site. Steps: fetch, worktree, recipes at the lock, the site
// and install tests, `deno task site`, `wrangler pages deploy` (wrangler's own login: `wrangler login` once), then a
// check that keystand.dev serves this build's /install.sh. --dry-run stops before the deploy.
// After a successful deploy it tells IndexNow (Bing and others) about pages whose sitemap lastmod is within the last
// day (tools/indexnow.ts; a failed ping only warns). Never on --dry-run.
// Part of a release: .claude/skills/keystand-release/SKILL.md; docs/release.md.

import { changedUrls, pingIndexNow } from "./indexnow.ts";

const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const PROJECT = "keystand-site";
const SITE = Deno.env.get("SITE_URL") ?? "https://keystand.dev";
const args = Deno.args;
const dryRun = args.includes("--dry-run");
const refAt = args.indexOf("--ref");
const ref = refAt >= 0 ? args[refAt + 1] : "origin/main";

async function run(cmd: string, a: string[], cwd = ROOT, quiet = false): Promise<string> {
  const r = await new Deno.Command(cmd, {
    args: a,
    cwd,
    stdout: "piped",
    stderr: quiet ? "piped" : "inherit",
  }).output();
  const out = new TextDecoder().decode(r.stdout);
  if (!r.success) {
    if (quiet) console.error(new TextDecoder().decode(r.stderr));
    throw new Error(`${cmd} ${a.join(" ")} failed (exit ${r.code})`);
  }
  return out;
}

async function stream(cmd: string, a: string[], cwd: string): Promise<void> {
  const r = await new Deno.Command(cmd, { args: a, cwd, stdout: "inherit", stderr: "inherit" }).output();
  if (!r.success) throw new Error(`${cmd} ${a.join(" ")} failed (exit ${r.code})`);
}

function say(s: string) {
  console.log(`deploy:site: ${s}`);
}

if (!ref || ref.startsWith("--")) {
  console.error("usage: deno task deploy:site [--dry-run] [--ref REF]");
  Deno.exit(2);
}

// Before building: can this machine's wrangler deploy to keystand-site? Its login (or CLOUDFLARE_API_TOKEN +
// CLOUDFLARE_ACCOUNT_ID in the environment) must be the Cloudflare account that owns the project, which may not be
// the account `wrangler login` was last used for.
if (!dryRun) {
  const list = await run("wrangler", ["pages", "project", "list"], Deno.env.get("HOME") ?? "/", true).catch(() => "");
  if (!new RegExp(`\\b${PROJECT}\\b`).test(list)) {
    console.error(
      `deploy:site: this wrangler can't see the Pages project ${PROJECT}. Either \`wrangler login\` with the ` +
        `Cloudflare account that owns keystand.dev, or run with CLOUDFLARE_API_TOKEN (Cloudflare Pages: Edit) and ` +
        `CLOUDFLARE_ACCOUNT_ID for that account: \`doppler run -p keystand -c dev --only-secrets ` +
        `CLOUDFLARE_API_TOKEN,CLOUDFLARE_ACCOUNT_ID -- deno task deploy:site\` (the keystand-wrangler token).`,
    );
    Deno.exit(1);
  }
}

await run("git", ["fetch", "-q", "origin"]);
const sha = (await run("git", ["rev-parse", "--verify", `${ref}^{commit}`], ROOT, true)).trim();
const subject = (await run("git", ["log", "-1", "--format=%s", sha])).trim();
say(`building ${sha.slice(0, 7)} (${ref}): ${subject}`);

const tmp = await Deno.makeTempDir({ prefix: "keystand-deploy-site-" });
const tree = `${tmp}/keystand`;
await run("git", ["worktree", "add", "-q", "--detach", tree, sha]);
try {
  await stream("deno", ["task", "-q", "recipes"], tree);
  await stream("deno", [
    "test",
    "--no-prompt",
    "--allow-read",
    "--allow-write",
    "--allow-env",
    "--allow-run",
    "--allow-net=127.0.0.1",
    "--allow-sys=hostname,osRelease",
    "tests/deno/site_test.ts",
    "tests/deno/install_test.ts",
  ], tree);
  await stream("deno", ["task", "site"], tree);
  if (dryRun) {
    say(`dry run: built and tested ${sha.slice(0, 7)}; not deployed`);
  } else {
    await stream("wrangler", [
      "pages",
      "deploy",
      "site/dist",
      `--project-name=${PROJECT}`,
      "--branch=main",
      `--commit-hash=${sha}`,
      `--commit-message=${subject.slice(0, 200)}`,
    ], tree);
    // the new deployment is live once keystand.dev serves this build's homepage and install.sh
    const get = async (path: string) => {
      const res = await fetch(`${SITE}${path}?deploy=${sha.slice(0, 7)}`, { headers: { "cache-control": "no-cache" } });
      return res.ok ? await res.text() : null;
    };
    const wantHome = await Deno.readTextFile(`${tree}/site/dist/index.html`);
    const wantInstall = await Deno.readTextFile(`${tree}/site/dist/install.sh`);
    let live = false;
    for (let i = 0; i < 12 && !live; i++) {
      if (i) await new Promise((r) => setTimeout(r, 5000));
      live = (await get("/")) === wantHome && (await get("/install.sh")) === wantInstall;
    }
    if (live) {
      say(`deployed ${sha.slice(0, 7)}: ${SITE} serves this build. Next: deno task ship`);
      try {
        const urls = changedUrls(await Deno.readTextFile(`${tree}/site/dist/sitemap.xml`));
        const r = await pingIndexNow(urls);
        say(r.ok ? `IndexNow: ${r.note}` : `warning: ${r.note} (the deploy is fine)`);
      } catch (e) {
        say(`warning: IndexNow skipped: ${(e as Error).message} (the deploy is fine)`);
      }
    } else {
      say(`deployed ${sha.slice(0, 7)}, but ${SITE} doesn't serve this exact build after a minute.`);
      say("check the keystand-site deployment in the Cloudflare Pages dashboard, then deno task ship");
      Deno.exit(1);
    }
  }
} finally {
  await run("git", ["worktree", "remove", "--force", tree]).catch(() => {});
  await Deno.remove(tmp, { recursive: true }).catch(() => {});
}
