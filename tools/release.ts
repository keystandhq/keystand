// Release artifacts, built locally or in .github/workflows/release.yml. Publishes nothing.
//
//   deno task release build [--targets darwin-arm64,linux-x64] [--out dist/release]
//       Cross-compile keystand + keystand-helper for every target (deno compile --target, the profiles' baked
//       permissions from src/permissions.ts, exactly as tools/compile.ts), pack each target as
//       keystand-<version>-<target>.tar.gz (.zip for Windows), the extension as keystand-extension-<version>.zip
//       (the Chrome Web Store upload), and write SHA256SUMS.
//   deno task release sums [--out dist/release]      rewrite SHA256SUMS (after macOS signing re-packs archives)
//   deno task release formula [--out dist/release]   Homebrew formula from packaging/homebrew/keystand.rb + SHA256SUMS
//   deno task release npm [--out dist/release]       stage npm packages into <out>/npm/ (checksums verified first)
//   deno task release version                        print the version
//
// The version's one source of truth is deno.json "version" (tools/compile.ts VERSION); a release tag is v<version>.
// docs/release.md is the launch checklist.
import { compileOne, OUT, VERSION } from "./compile.ts";

const ROOT = new URL("..", import.meta.url).pathname;

export interface Target {
  /** deno compile --target */
  deno: string;
  /** npm os/cpu (process.platform / process.arch) */
  os: string;
  cpu: string;
  ext: "tar.gz" | "zip";
}

/** Archive target names are <os>-<arch>, the names install.sh and the Homebrew formula use. */
export const TARGETS: Record<string, Target> = {
  "darwin-arm64": { deno: "aarch64-apple-darwin", os: "darwin", cpu: "arm64", ext: "tar.gz" },
  "darwin-x64": { deno: "x86_64-apple-darwin", os: "darwin", cpu: "x64", ext: "tar.gz" },
  "linux-x64": { deno: "x86_64-unknown-linux-gnu", os: "linux", cpu: "x64", ext: "tar.gz" },
  "linux-arm64": { deno: "aarch64-unknown-linux-gnu", os: "linux", cpu: "arm64", ext: "tar.gz" },
  "windows-x64": { deno: "x86_64-pc-windows-msvc", os: "win32", cpu: "x64", ext: "zip" },
};

/** The two binaries, helper first so the CLI's generated build_info.ts is the one left in the tree. */
const PROFILES = ["phase4-helper", "phase4-cli"];

export const archiveBase = (version: string, target: string) => `keystand-${version}-${target}`;
export const archiveName = (version: string, target: string) =>
  `${archiveBase(version, target)}.${TARGETS[target].ext}`;
export const extensionZip = (version: string) => `keystand-extension-${version}.zip`;

/** Files in extension/ that never go into the store upload. */
const EXTENSION_EXCLUDE = [".*", "*/.*", "*.ts", "*.map", "*.md", "*.test.js"];

async function run(cmd: string, args: string[], cwd?: string) {
  const r = await new Deno.Command(cmd, { args, cwd, stdout: "inherit", stderr: "inherit" }).output();
  if (!r.success) throw new Error(`${cmd} ${args.join(" ")} failed`);
}

export async function sha256(path: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", await Deno.readFile(path));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** `sha256sum` format: "<hex>  <name>", sorted by name: every archive and the extension zip. */
export async function writeSums(out: string): Promise<string> {
  const names: string[] = [];
  for await (const e of Deno.readDir(out)) {
    if (e.isFile && /^keystand-.+\.(tar\.gz|zip)$/.test(e.name)) names.push(e.name);
  }
  if (!names.length) throw new Error(`no archives in ${out}`);
  names.sort();
  const lines = [];
  for (const n of names) lines.push(`${await sha256(`${out}/${n}`)}  ${n}`);
  const text = lines.join("\n") + "\n";
  await Deno.writeTextFile(`${out}/SHA256SUMS`, text);
  return text;
}

const SUM_LINE = /^([0-9a-f]{64}) [ *]?(\S+)$/;

export function parseSums(text: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of text.split("\n")) {
    const x = line.trim().match(SUM_LINE);
    if (x) m.set(x[2], x[1]);
  }
  return m;
}

async function build(out: string, targets: string[]) {
  await Deno.remove(out, { recursive: true }).catch(() => {});
  const stage = `${out}/stage`;
  await Deno.mkdir(stage, { recursive: true });
  for (const profile of PROFILES) {
    for (const t of targets) {
      const dir = `${stage}/${archiveBase(VERSION, t)}`;
      await Deno.mkdir(dir, { recursive: true });
      await compileOne(profile, false, { target: TARGETS[t].deno, out: `${dir}/${OUT[profile]}` });
    }
  }
  for (const t of targets) {
    const base = archiveBase(VERSION, t);
    for (const f of ["LICENSE", "THIRD_PARTY_NOTICES"]) await Deno.copyFile(`${ROOT}${f}`, `${stage}/${base}/${f}`);
    await Deno.writeTextFile(
      `${stage}/${base}/README.txt`,
      `Keystand ${VERSION} (${t})\n\n` +
        "Put keystand and keystand-helper on your PATH, then run `keystand doctor`.\n" +
        "Install the Chrome extension, start the helper from your home folder (cd ~ && keystand-helper serve)\n" +
        "and pair it: keystand pair <code>. Docs: https://keystand.dev/docs/\n",
    );
    if (TARGETS[t].ext === "zip") await run("zip", ["-q", "-r", "-X", `../${base}.zip`, base], stage);
    else await run("tar", ["-czf", `../${base}.tar.gz`, base], stage);
  }
  // The Chrome Web Store upload: the extension folder's contents at the zip root.
  await run(
    "zip",
    ["-q", "-r", "-X", `${out}/${extensionZip(VERSION)}`, ".", "-x", ...EXTENSION_EXCLUDE],
    `${ROOT}extension`,
  );
  await Deno.remove(stage, { recursive: true });
  console.log(await writeSums(out));
}

/** Fill packaging/homebrew/keystand.rb's placeholders from SHA256SUMS. */
export function renderFormula(template: string, version: string, sums: Map<string, string>): string {
  let text = template.replaceAll("@@VERSION@@", version);
  for (const t of ["darwin-arm64", "darwin-x64", "linux-x64", "linux-arm64"]) {
    const sum = sums.get(archiveName(version, t));
    if (!sum) throw new Error(`SHA256SUMS has no ${archiveName(version, t)}`);
    text = text.replaceAll(`@@SHA256_${t.toUpperCase().replace("-", "_")}@@`, sum);
  }
  if (text.includes("@@")) throw new Error("unfilled placeholder in the formula");
  return text;
}

async function readSums(out: string) {
  return parseSums(await Deno.readTextFile(`${out}/SHA256SUMS`));
}

async function formula(out: string) {
  const text = renderFormula(
    await Deno.readTextFile(`${ROOT}packaging/homebrew/keystand.rb`),
    VERSION,
    await readSums(out),
  );
  await Deno.writeTextFile(`${out}/keystand.rb`, text);
  console.log(`${out}/keystand.rb`);
}

/** npm package.json for one platform package (the esbuild/biome pattern: os/cpu pick the one npm installs). */
export function platformPackage(target: string, version: string) {
  const t = TARGETS[target];
  return {
    name: `@keystand/${t.os}-${t.cpu}`,
    version,
    description: `The Keystand binaries for ${t.os}-${t.cpu}. Install the keystand package, not this one.`,
    homepage: "https://keystand.dev",
    repository: { type: "git", url: "git+https://github.com/indraneelk/keystand.git" },
    license: "Apache-2.0",
    os: [t.os],
    cpu: [t.cpu],
    preferUnplugged: true,
    files: ["bin/", "LICENSE", "THIRD_PARTY_NOTICES"],
  };
}

/** Stage <out>/npm/keystand (the wrapper) and <out>/npm/<os>-<cpu> (one per archive), checksums verified first. */
async function npm(out: string) {
  const sums = await readSums(out);
  const dest = `${out}/npm`;
  await Deno.remove(dest, { recursive: true }).catch(() => {});
  await Deno.mkdir(dest, { recursive: true });
  const optional: Record<string, string> = {};
  for (const target of Object.keys(TARGETS)) {
    const name = archiveName(VERSION, target);
    const file = `${out}/${name}`;
    if (!(await Deno.stat(file).then(() => true, () => false))) {
      console.log(`skip ${target}: no ${name}`);
      continue;
    }
    if (sums.get(name) !== await sha256(file)) throw new Error(`checksum mismatch: ${name}`);
    const t = TARGETS[target];
    const pkgDir = `${dest}/${t.os}-${t.cpu}`;
    const tmp = await Deno.makeTempDir();
    try {
      if (t.ext === "zip") await run("unzip", ["-q", file, "-d", tmp]);
      else await run("tar", ["-xzf", file, "-C", tmp]);
      const src = `${tmp}/${archiveBase(VERSION, target)}`;
      await Deno.mkdir(`${pkgDir}/bin`, { recursive: true });
      const exe = t.os === "win32" ? ".exe" : "";
      for (const b of ["keystand", "keystand-helper"]) {
        await Deno.copyFile(`${src}/${b}${exe}`, `${pkgDir}/bin/${b}${exe}`);
        await Deno.chmod(`${pkgDir}/bin/${b}${exe}`, 0o755).catch(() => {});
      }
      for (const f of ["LICENSE", "THIRD_PARTY_NOTICES"]) await Deno.copyFile(`${src}/${f}`, `${pkgDir}/${f}`);
    } finally {
      await Deno.remove(tmp, { recursive: true });
    }
    const pj = platformPackage(target, VERSION);
    await Deno.writeTextFile(`${pkgDir}/package.json`, JSON.stringify(pj, null, 2) + "\n");
    await Deno.writeTextFile(
      `${pkgDir}/README.md`,
      `# ${pj.name}\n\nThe Keystand ${VERSION} binaries for ${t.os}-${t.cpu}. ` +
        "Install [`keystand`](https://www.npmjs.com/package/keystand) instead; it picks this package for you.\n",
    );
    optional[pj.name] = VERSION;
  }
  // The wrapper: packages/npm/keystand with the version and the exact platform versions filled in.
  const wrap = `${dest}/keystand`;
  await run("cp", ["-R", `${ROOT}packages/npm/keystand`, wrap]);
  for (const f of ["LICENSE", "THIRD_PARTY_NOTICES"]) await Deno.copyFile(`${ROOT}${f}`, `${wrap}/${f}`);
  const pj = JSON.parse(await Deno.readTextFile(`${wrap}/package.json`));
  pj.version = VERSION;
  pj.optionalDependencies = optional;
  await Deno.writeTextFile(`${wrap}/package.json`, JSON.stringify(pj, null, 2) + "\n");
  console.log(`staged ${Object.keys(optional).length + 1} npm packages in ${dest}`);
}

function flag(name: string): string | undefined {
  const i = Deno.args.indexOf(name);
  return i >= 0 ? Deno.args[i + 1] : undefined;
}

if (import.meta.main) {
  const cmd = Deno.args[0] ?? "build";
  const out = flag("--out") ?? `${ROOT}dist/release`;
  if (!/^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$/.test(VERSION)) throw new Error(`bad version ${VERSION}`);
  if (cmd === "version") console.log(VERSION);
  else if (cmd === "build") {
    const targets = (flag("--targets") ?? Object.keys(TARGETS).join(",")).split(",");
    for (const t of targets) if (!TARGETS[t]) throw new Error(`unknown target ${t} (${Object.keys(TARGETS)})`);
    await build(out, targets);
  } else if (cmd === "sums") console.log(await writeSums(out));
  else if (cmd === "formula") await formula(out);
  else if (cmd === "npm") await npm(out);
  else {
    console.error("usage: deno task release [build|sums|formula|npm|version] [--targets a,b] [--out DIR]");
    Deno.exit(2);
  }
}
