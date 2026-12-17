// Release artifacts, built locally or in .github/workflows/release.yml. Publishes nothing.
//
//   deno task release build [--targets darwin-arm64,linux-x64] [--out dist/release]
//       Cross-compile keystand + keystand-helper for every target (deno compile --target, the profiles' baked
//       permissions from src/permissions.ts, exactly as tools/compile.ts), pack each target as
//       keystand-<version>-<target>.tar.gz (.zip for Windows), the extension as keystand-extension-<version>.zip
//       (the Chrome Web Store upload), and write SHA256SUMS. Each archive also carries the unpacked extension in
//       extension/ (the same files as the store zip) until the store listing is live: the installers put it in a
//       fixed folder and print it for "Load unpacked" (site/install.sh, site/install.ps1; docs/release.md).
//   deno task release sums [--out dist/release]      rewrite SHA256SUMS (after macOS signing re-packs archives);
//                                                    drops a stale SHA256SUMS.sig/.ed25519
//   deno task release sign [--out dist/release] [--key-file F]
//       Sign SHA256SUMS with the release key: SHA256SUMS.sig (OpenSSH SSHSIG) + SHA256SUMS.ed25519 (raw Ed25519),
//       then verify both against the pinned RELEASE_KEYS. The key: --key-file, else KEYSTAND_RELEASE_SIGNING_KEY
//       ("keyId:<base64 seed>"), else ~/.keystand/release-signing.private.json. tools/release_sign.ts has the format.
//   deno task release verify [--out dist/release]    check both signatures and every listed file's checksum
//   deno task release formula [--out dist/release] [--unsigned]   Homebrew formula from packaging/homebrew/keystand.rb
//   deno task release npm [--out dist/release] [--unsigned]       stage npm packages into <out>/npm/
//       Both verify the release signature first (and npm every checksum); --unsigned skips the signature (dry
//       runs without the release key only: never for what gets published).
//   deno task release keygen [--key-file F] [--key-id keystand-release-2]   a new release key (seed never printed)
//   deno task release pins [--key-file F]            every derived form of the pinned key(s) (install.sh, SECURITY.md)
//   deno task release version                        print the version
//   deno task release latest [--cli X.Y.Z] [--extension X.Y.Z] [--min-cli X.Y.Z] [--min-extension X.Y.Z]
//       write release/latest.json (default: deno.json and manifest versions) AFTER the release is published; the
//       next signed feed carries it as `release`, which the update card and `keystand update` compare against
//
// The version's one source of truth is deno.json "version" (tools/compile.ts VERSION); a release tag is v<version>.
// docs/release.md is the launch checklist; SECURITY.md "Verifying Keystand" is the user's side.
import { compileOne, OUT, VERSION } from "./compile.ts";
import { sourceDateEpoch, tarGz, walk, zipSorted } from "./archive.ts";
import * as fs from "../src/core/fs.ts";
import { FeedError } from "../src/core/feed.ts";
import { parseRelease } from "../src/core/update.ts";
import { keygen, loadKeyFile } from "./feed_publish.ts";
import { keyForms, RELEASE_KEYS, releaseKeyFromEnv, signSums, verifySums } from "./release_sign.ts";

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

/** Files in extension/ that never go into the store upload: dotfiles and dot folders, .ts, .map, .md, tests. */
export const extensionKeep = (rel: string) =>
  !rel.split("/").some((s) => s.startsWith(".")) && !/\.(ts|map|md|test\.js)$/.test(rel);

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
  // signatures over an older SHA256SUMS would only fail later, confusingly: drop them now
  for (const f of SIG_FILES) await Deno.remove(`${out}/${f}`).catch(() => {});
  await Deno.writeTextFile(`${out}/SHA256SUMS`, text);
  return text;
}

export const SIG_FILES = ["SHA256SUMS.sig", "SHA256SUMS.ed25519"];

/** Sign <out>/SHA256SUMS (both forms) and self-verify against `pinned` (default RELEASE_KEYS). */
export async function signRelease(
  out: string,
  key: { keyId: string; seed: Uint8Array; publicB64: string },
  pinned: Record<string, string> = RELEASE_KEYS,
): Promise<string> {
  if (!Object.values(pinned).includes(key.publicB64)) {
    throw new FeedError(`the key ${key.keyId} is not one of the pinned release keys (tools/release_sign.ts)`);
  }
  const sums = await Deno.readFile(`${out}/SHA256SUMS`);
  const { sshsig, raw } = await signSums(key, sums);
  await verifySums(sums, sshsig, raw, pinned); // never write a signature the installers would refuse
  await Deno.writeTextFile(`${out}/SHA256SUMS.sig`, sshsig);
  await Deno.writeFile(`${out}/SHA256SUMS.ed25519`, raw);
  return key.keyId;
}

/** Both signatures over <out>/SHA256SUMS verify under `pinned`; throws (fail closed) otherwise. */
export async function verifyRelease(out: string, pinned: Record<string, string> = RELEASE_KEYS): Promise<string> {
  const sums = await Deno.readFile(`${out}/SHA256SUMS`);
  let sshsig: string, raw: Uint8Array;
  try {
    sshsig = await Deno.readTextFile(`${out}/SHA256SUMS.sig`);
    raw = await Deno.readFile(`${out}/SHA256SUMS.ed25519`);
  } catch {
    throw new FeedError(`${out} has no SHA256SUMS.sig / SHA256SUMS.ed25519 (sign it: deno task release sign)`);
  }
  return await verifySums(sums, sshsig, raw, pinned);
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

/** Copy the files of `src` (an extension folder) that `extensionKeep` accepts into `dest`. Returns their paths. */
export async function copyExtension(src: string, dest: string): Promise<string[]> {
  const files = (await walk(src)).filter((e) => !e.isDir && extensionKeep(e.rel)).map((e) => e.rel);
  for (const rel of files) {
    await Deno.mkdir(`${dest}/${rel}`.replace(/\/[^/]+$/, ""), { recursive: true });
    await Deno.copyFile(`${src}/${rel}`, `${dest}/${rel}`);
  }
  return files;
}

async function build(out: string, targets: string[]) {
  await Deno.remove(out, { recursive: true }).catch(() => {});
  const stage = `${out}/stage`;
  await Deno.mkdir(stage, { recursive: true });
  // The Chrome Web Store upload's files (a copy, so the checkout's mtimes stay as they are)
  await run("cp", ["-R", `${ROOT}extension`, `${stage}/extension`]);
  // one fixed time for every embedded source file and archived file: reproducible bytes (tools/archive.ts)
  const mtime = await sourceDateEpoch(ROOT);
  for (const profile of PROFILES) {
    for (const t of targets) {
      const dir = `${stage}/${archiveBase(VERSION, t)}`;
      await Deno.mkdir(dir, { recursive: true });
      await compileOne(profile, false, { target: TARGETS[t].deno, out: `${dir}/${OUT[profile]}`, mtime });
    }
  }
  // keystand-playwright (tools/pw_bin.ts): in every archive, so pairing the Playwright Extension works however it was installed
  for (const t of targets) {
    const dir = `${stage}/${archiveBase(VERSION, t)}`;
    await compileOne("playwright", false, { target: TARGETS[t].deno, out: `${dir}/${OUT.playwright}`, mtime });
  }
  for (const t of targets) {
    const base = archiveBase(VERSION, t);
    for (const f of ["LICENSE", "THIRD_PARTY_NOTICES"]) await Deno.copyFile(`${ROOT}${f}`, `${stage}/${base}/${f}`);
    await copyExtension(`${stage}/extension`, `${stage}/${base}/extension`);
    await Deno.writeTextFile(`${stage}/${base}/README.txt`, archiveReadme(VERSION, t));
    for (const e of await walk(`${stage}/${base}`)) {
      if (!e.isDir) await Deno.chmod(`${stage}/${base}/${e.rel}`, /^keystand/.test(e.rel) ? 0o755 : 0o644);
    }
    if (TARGETS[t].ext === "zip") {
      await zipSorted(stage, `${out}/${base}.zip`, mtime, (rel) => rel.startsWith(`${base}/`));
    } else await tarGz(stage, base, `${out}/${base}.tar.gz`, mtime);
  }
  // The Chrome Web Store upload: the extension folder's contents at the zip root.
  await zipSorted(`${stage}/extension`, `${out}/${extensionZip(VERSION)}`, mtime, extensionKeep);
  await Deno.remove(stage, { recursive: true });
  console.log(await writeSums(out));
}

/** The README.txt in each archive: the same four steps the installers and the setup page print. */
export function archiveReadme(version: string, target: string): string {
  const win = TARGETS[target].os === "win32";
  return `Keystand ${version} (${target})\n\n` +
    (win
      ? "Easier: irm https://keystand.dev/install.ps1 | iex   (PowerShell; it also checks the release signature).\n" +
        "By hand: put keystand.exe, keystand-helper.exe and keystand-playwright.exe in a folder on your PATH, then run: keystand start\n"
      : "Easier: curl -fsSL https://keystand.dev/install.sh | sh   (it also checks the release signature).\n" +
        "By hand: put keystand, keystand-helper and keystand-playwright on your PATH, then run: keystand start\n") +
    (TARGETS[target].os === "darwin"
      ? "\nNo extension from us needed: install Microsoft's Playwright Extension in Chrome and run: keystand pair playwright\n" +
        "Guide: https://keystand.dev/docs/playwright/\n\nOr, with the Keystand extension:\n"
      : "\nThen:\n") +
    "  1. Add the extension to Chrome: open chrome://extensions, turn on Developer mode (top right),\n" +
    "     click Load unpacked and pick the extension folder next to this file.\n" +
    "  2. On the Keystand setup page that opens, click Allow automation.\n" +
    "  3. Pair: keystand pair <code>   (the code is on the setup page)\n" +
    "  4. Your first key: keystand tour\n" +
    `\nDocs: https://keystand.dev/docs/${win ? " (Windows: docs/windows.md)" : ""}\n`;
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

/** The release signature gate for formula/npm: verified, or skipped only when the caller said --unsigned. */
async function signatureGate(out: string, unsigned: boolean) {
  if (unsigned) {
    console.log("WARNING: --unsigned: the release signature was NOT checked (dry run only; never publish this)");
    return;
  }
  console.log(`SHA256SUMS signature OK (${await verifyRelease(out)})`);
}

async function verifyAll(out: string) {
  console.log(`SHA256SUMS signature OK (${await verifyRelease(out)})`);
  for (const [name, sum] of await readSums(out)) {
    const file = `${out}/${name}`;
    if (!(await Deno.stat(file).then(() => true, () => false))) {
      console.log(`absent  ${name}`);
      continue;
    }
    if (await sha256(file) !== sum) throw new FeedError(`checksum mismatch: ${name}`);
    console.log(`ok      ${name}`);
  }
}

/** A key file (the guarded fs reads only folders it was told about). */
async function readKeyFile(path: string) {
  fs.allow(path);
  return await loadKeyFile(path);
}

async function sign(out: string, keyFile?: string) {
  const key = keyFile
    ? await readKeyFile(keyFile)
    : await releaseKeyFromEnv() ?? await readKeyFile(`${Deno.env.get("HOME")}/.keystand/release-signing.private.json`);
  console.log(`signed ${out}/SHA256SUMS with ${await signRelease(out, key)}: SHA256SUMS.sig, SHA256SUMS.ed25519`);
}

async function printPins(keys: Record<string, string>) {
  for (const [keyId, pub] of Object.entries(keys)) {
    const f = await keyForms(keyId, pub);
    console.log(`key id           ${f.keyId}`);
    console.log(`public (base64)  ${f.publicB64}`);
    console.log(`fingerprint      ${f.fingerprint}`);
    console.log(`ssh fingerprint  ${f.sshFingerprint}   (what ssh-keygen -Y verify prints)`);
    console.log(`install.sh       RELEASE_SSH_KEY="${f.sshPublicKey}"`);
    console.log(`install.sh       RELEASE_SPKI="${f.spkiB64}"`);
    console.log(`install.ps1      $ReleaseSshKey = '${f.sshPublicKey}'`);
    console.log(`allowed_signers  ${f.allowedSigners}`);
  }
}

async function formula(out: string, unsigned: boolean) {
  await signatureGate(out, unsigned);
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
    repository: { type: "git", url: "git+https://github.com/keystandhq/keystand.git" },
    license: "Apache-2.0",
    os: [t.os],
    cpu: [t.cpu],
    preferUnplugged: true,
    files: ["bin/", "LICENSE", "THIRD_PARTY_NOTICES"],
  };
}

/** Stage <out>/npm/keystand (the wrapper) and <out>/npm/<os>-<cpu> (one per archive), checksums verified first. */
async function npm(out: string, unsigned: boolean) {
  await signatureGate(out, unsigned);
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
      const pw = `${src}/keystand-playwright${exe}`;
      if (await Deno.stat(pw).then(() => true, () => false)) {
        await Deno.copyFile(pw, `${pkgDir}/bin/keystand-playwright${exe}`);
        await Deno.chmod(`${pkgDir}/bin/keystand-playwright${exe}`, 0o755).catch(() => {});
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

/** release/latest.json: the versions the signed feed announces as released (src/core/update.ts parseRelease), for the
 * update card and `keystand update`. Run only after the release is published (docs/release.md). Defaults: deno.json's
 * version and extension/manifest.json's; a prerelease is refused (GitHub's "latest" skips them). Returns the text. */
export async function writeLatest(
  root: string,
  o: { cli?: string; extension?: string; minCli?: string; minExtension?: string } = {},
): Promise<string> {
  const manifest = JSON.parse(await Deno.readTextFile(`${root}extension/manifest.json`));
  const block: Record<string, string> = { cli: o.cli ?? VERSION, extension: o.extension ?? String(manifest.version) };
  if (o.minCli) block.minCli = o.minCli;
  if (o.minExtension) block.minExtension = o.minExtension;
  const r = parseRelease(block);
  if (!r) {
    throw new FeedError(
      `not a valid release block: ${JSON.stringify(block)} (cli X.Y.Z without a -suffix, extension 1-4 numbers, ` +
        "each minimum at most its latest)",
    );
  }
  const text = JSON.stringify(r, null, 2) + "\n";
  await Deno.mkdir(`${root}release`, { recursive: true });
  await Deno.writeTextFile(`${root}release/latest.json`, text);
  return text;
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
  else if (cmd === "latest") {
    try {
      const text = await writeLatest(ROOT, {
        cli: flag("--cli"),
        extension: flag("--extension"),
        minCli: flag("--min-cli"),
        minExtension: flag("--min-extension"),
      });
      console.log(
        `wrote release/latest.json:\n${text}Commit it, then build, sign and publish the feed (deno task feed).`,
      );
    } catch (e) {
      if (!(e instanceof FeedError)) throw e;
      console.error(`release: ${e.message}`);
      Deno.exit(1);
    }
  } else if (["sign", "verify", "keygen", "pins", "formula", "npm"].includes(cmd)) {
    const keyFile = flag("--key-file");
    const unsigned = Deno.args.includes("--unsigned");
    try {
      if (cmd === "sign") await sign(out, keyFile);
      else if (cmd === "verify") await verifyAll(out);
      else if (cmd === "formula") await formula(out, unsigned);
      else if (cmd === "npm") await npm(out, unsigned);
      else if (cmd === "pins") {
        const k = keyFile ? await readKeyFile(keyFile) : undefined;
        await printPins(k ? { [k.keyId]: k.publicB64 } : RELEASE_KEYS);
      } else {
        // keygen: the seed goes to a 0600 file and is never printed (tools/feed_publish.ts keygen, another file)
        const privatePath = keyFile ?? `${Deno.env.get("HOME")}/.keystand/release-signing.private.json`;
        fs.allow(privatePath.slice(0, privatePath.lastIndexOf("/")));
        const k = await keygen({
          keyId: flag("--key-id") ?? "keystand-release-1",
          privatePath,
          publicPath: privatePath.replace(/\.private\.json$/, "") + ".public.json",
        });
        console.log(`release signing key written to ${privatePath} (0600; the seed is never printed).`);
        console.log("Pin it: RELEASE_KEYS in tools/release_sign.ts, then `deno task release pins` for install.sh.");
        await printPins({ [k.keyId]: k.publicB64 });
      }
    } catch (e) {
      if (!(e instanceof FeedError)) throw e;
      console.error(`release: ${e.message}`);
      Deno.exit(1);
    }
  } else {
    console.error(
      "usage: deno task release [build|sums|sign|verify|formula|npm|keygen|pins|latest|version] [--targets a,b] [--out DIR]",
    );
    Deno.exit(2);
  }
}
