// `deno task ship [--json]`: is everything that carries a Keystand version lined up? Read-only: it looks at git,
// the GitHub release, the live website, npm and the recipe feed, then prints what is done, what is behind (with the
// command that fixes it) and what only a person can check. It publishes nothing and needs no keys.
//
// The order of a release (docs/release.md has the details): 1) tests pass (tools/test_full.sh), 2) bump the version in
// deno.json and extension/manifest.json, 3) push, 4) deno task release build, sign, verify, 5) gh release create,
// 6) deploy the site, 7) npm publish (a person: it asks for a one-time code), 8) feed, 9) Chrome Web Store.
// `deno task ship` after each step shows which line is still red.
const ROOT = new URL("..", import.meta.url).pathname;
const REPO = "keystandhq/keystand";
const SITE = Deno.env.get("SITE_URL") ?? "https://keystand.dev";
const FEED = "https://recipes.keystand.dev/v1/recipes.json";
const TARGETS = ["darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"];
const NPM = ["keystand", ...TARGETS.map((t) => `@keystand/${t}`), "@keystand/win32-x64"];

export type State = "ok" | "behind" | "todo" | "unknown";
export interface Check {
  area: string;
  state: State;
  what: string;
  fix?: string;
}
const row = (area: string, state: State, what: string, fix?: string): Check => ({ area, state, what, fix });

const read = async (p: string) => await Deno.readTextFile(`${ROOT}${p}`);
async function get(url: string, headers: Record<string, string> = {}): Promise<{ status: number; text: string }> {
  try {
    const r = await fetch(url, {
      headers: { "user-agent": "keystand-ship", ...headers },
      signal: AbortSignal.timeout(15000),
    });
    return { status: r.status, text: await r.text() };
  } catch {
    return { status: 0, text: "" };
  }
}
async function git(...args: string[]): Promise<string> {
  const o = await new Deno.Command("git", { args, cwd: ROOT, clearEnv: true, env: {}, stdout: "piped", stderr: "null" })
    .output();
  return new TextDecoder().decode(o.stdout).trim();
}

/** The versions the files carry, and whether they all agree. */
export function versionsAgree(v: Record<string, string>): { ok: boolean; detail: string } {
  const set = new Set(Object.values(v));
  return { ok: set.size === 1, detail: Object.entries(v).map(([k, x]) => `${k} ${x}`).join(", ") };
}

/** What the GitHub release is missing: every archive, the extension, and the signed checksums. */
export function missingAssets(version: string, names: string[]): string[] {
  const want = [
    ...TARGETS.map((t) => `keystand-${version}-${t}.tar.gz`),
    `keystand-extension-${version}.zip`,
    "SHA256SUMS",
    "SHA256SUMS.sig",
    "SHA256SUMS.ed25519",
  ];
  return want.filter((n) => !names.includes(n));
}

export async function checks(): Promise<Check[]> {
  const out: Check[] = [];
  const version = JSON.parse(await read("deno.json")).version as string;
  const tag = `v${version}`;

  // 1. the version, everywhere it is written
  const found = {
    "deno.json": version,
    "extension manifest": JSON.parse(await read("extension/manifest.json")).version,
    "compiled": /VERSION = "([^"]+)"/.exec(await read("src/generated/build_info.ts"))?.[1] ?? "?",
  };
  const va = versionsAgree(found);
  out.push(
    va.ok ? row("Version", "ok", `${version} everywhere (${va.detail})`) : row(
      "Version",
      "behind",
      `files disagree: ${va.detail}`,
      "edit deno.json and extension/manifest.json, then deno task build",
    ),
  );

  // 2. git
  const dirty = (await git("status", "--porcelain")).split("\n").filter(Boolean).length;
  const ahead = await git("rev-list", "--count", "origin/main..HEAD");
  out.push(
    dirty === 0 && ahead === "0"
      ? row("Git", "ok", `clean, nothing unpushed (${(await git("rev-parse", "--short", "HEAD"))})`)
      : row(
        "Git",
        "behind",
        `${dirty} changed file(s), ${ahead} commit(s) not pushed`,
        "commit, then git push origin main",
      ),
  );

  // 3. GitHub release
  const rel = await get(`https://api.github.com/repos/${REPO}/releases/tags/${tag}`);
  if (rel.status === 404) {
    out.push(
      row(
        "GitHub release",
        "behind",
        `no release ${tag}`,
        "deno task release build, sign, verify; gh release create " + tag,
      ),
    );
  } else if (rel.status !== 200) out.push(row("GitHub release", "unknown", `GitHub answered ${rel.status}`));
  else {
    const j = JSON.parse(rel.text);
    const miss = missingAssets(version, (j.assets ?? []).map((a: { name: string }) => a.name));
    out.push(
      j.draft || miss.length
        ? row(
          "GitHub release",
          "behind",
          j.draft ? `${tag} is still a draft` : `${tag} lacks ${miss.join(", ")}`,
          "gh release upload " + tag + " <files>",
        )
        : row("GitHub release", "ok", `${tag} published with every archive and the signed checksums`),
    );
    const latest = await get(`https://api.github.com/repos/${REPO}/releases/latest`);
    const lt = latest.status === 200 ? JSON.parse(latest.text).tag_name : null;
    out.push(
      lt === tag ? row("Installer gets", "ok", `curl | sh installs ${version} (latest release is ${lt})`) : row(
        "Installer gets",
        "behind",
        `latest release is ${lt ?? "unknown"}, not ${tag}`,
        "publish " + tag + " as the latest release",
      ),
    );
  }

  // 4. the website: the files it serves as copies of sources
  for (const [path, src] of [["/install.sh", "site/install.sh"], ["/skill.md", "skills/keystand/SKILL.md"]] as const) {
    const live = await get(`${SITE}${path}`);
    if (live.status !== 200) {
      out.push(row("Website", "behind", `${path} answers ${live.status}`, "deno task deploy:site"));
    } else {out.push(
        live.text.trim() === (await read(src)).trim()
          ? row("Website", "ok", `${path} matches ${src}`)
          : row("Website", "behind", `${path} is older than ${src}`, "deno task deploy:site"),
      );}
  }
  const setup = await get(`${SITE}/setup/`);
  out.push(
    setup.status === 200
      ? row("Website", "ok", "/setup/ is live")
      : row("Website", "behind", `/setup/ answers ${setup.status}`, "deploy the site"),
  );

  // 5. npm
  for (const name of NPM) {
    const r = await get(`https://registry.npmjs.org/${name.replace("/", "%2f")}`);
    const latest = r.status === 200 ? JSON.parse(r.text)["dist-tags"]?.latest : null;
    out.push(
      latest === version ? row("npm", "ok", `${name} ${latest}`) : row(
        "npm",
        r.status === 404 || r.status === 200 ? "behind" : "unknown",
        `${name}: ${latest ?? "not published"}`,
        "deno task publish:npm (--dry-run first; one passkey tap per package)",
      ),
    );
  }

  // 6. the recipe feed against the pinned recipes
  const lock = JSON.parse(await read("recipes.lock.json"));
  const feed = await get(FEED);
  if (feed.status !== 200) out.push(row("Recipe feed", "unknown", `feed answers ${feed.status}`));
  else {
    const fc = JSON.parse(feed.text).commit as string;
    out.push(
      fc === lock.commit ? row("Recipe feed", "ok", `serves the pinned recipes (${fc.slice(0, 7)})`) : row(
        "Recipe feed",
        "behind",
        `serves ${String(fc).slice(0, 7)}, recipes.lock.json pins ${String(lock.commit).slice(0, 7)}`,
        "deno task deploy:feed (builds from keystand-recipes main; --dry-run first)",
      ),
    );
  }
  out.push(
    String(lock.repo).startsWith("keystandhq/") ? row("Recipe lock", "ok", `pins ${lock.repo}`) : row(
      "Recipe lock",
      "behind",
      `recipes.lock.json still names ${lock.repo}`,
      "set repo to keystandhq/keystand-recipes (deno task recipes update)",
    ),
  );

  // 7. what only a person can see
  out.push(
    row(
      "Chrome Web Store",
      "todo",
      `${version} uploaded and published? (dist/release/keystand-extension-${version}.zip)`,
      "Chrome Web Store dashboard",
    ),
    row(
      "Context7",
      "todo",
      "indexed after the last docs change? (context7.com, keystandhq/keystand)",
      "doppler run -p keystand -c dev --only-secrets CONTEXT7_API_KEY -- deno task refresh:context7",
    ),
  );
  // the Homebrew tap: the formula's version in keystandhq/homebrew-tap
  const tap = await get("https://raw.githubusercontent.com/keystandhq/homebrew-tap/main/Formula/keystand.rb");
  const tapVersion = tap.status === 200 ? tap.text.match(/^\s*version "([^"]+)"/m)?.[1] ?? null : null;
  out.push(
    tapVersion === version ? row("Homebrew tap", "ok", `formula at ${tapVersion}`) : row(
      "Homebrew tap",
      tap.status === 200 || tap.status === 404 ? "behind" : "unknown",
      `formula at ${tapVersion ?? "none"}, release is ${version}`,
      "deno task release formula (in the signed dist/release), copy keystand.rb to Formula/ in keystandhq/homebrew-tap, push",
    ),
  );
  return out;
}

if (import.meta.main) {
  const list = await checks();
  if (Deno.args.includes("--json")) console.log(JSON.stringify(list, null, 2));
  else {
    const mark: Record<State, string> = { ok: "✓", behind: "✗", todo: "?", unknown: "·" };
    for (const c of list) {
      console.log(`${mark[c.state]} ${c.area.padEnd(17)} ${c.what}`);
      if (c.fix && c.state !== "ok") console.log(`  ${" ".repeat(17)} → ${c.fix}`);
    }
    const behind = list.filter((c) => c.state === "behind").length;
    console.log(
      `\n${
        behind ? `${behind} thing(s) behind.` : "Everything checkable is lined up."
      } ? = only a person can check it.`,
    );
    Deno.exit(behind ? 1 : 0);
  }
}
