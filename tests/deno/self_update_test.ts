// `keystand update` (src/core/self_update.ts, src/cli/update.ts): the release download is verified the
// same way site/install.sh does it (both signatures over SHA256SUMS by a pinned key, then the archive's SHA-256), the
// archive is unpacked in TypeScript (no tar), and only then are the binaries and the extension folder swapped in.
// Fake releases signed by throwaway keys, served from memory: nothing here touches the network or a real install.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots } from "./_helpers.ts";
import {
  applyUpdate,
  fetchVerifiedRelease,
  RELEASE_BASE,
  releaseTarget,
  untarGz,
  UpdateError,
} from "../../src/core/self_update.ts";
import { signSums } from "../../tools/release_sign.ts";
import { publicB64FromSeed } from "../../tools/feed_publish.ts";
import { RELEASE_KEYS } from "../../src/core/release_verify.ts";
import * as fs from "../../src/core/fs.ts";

allowTestRoots();
const enc = new TextEncoder();
const VERSION = "9.9.9";
const TARGET = "darwin-arm64";
const NAME = `keystand-${VERSION}-${TARGET}`;

async function key() {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  return { keyId: "test-release", seed, publicB64: await publicB64FromSeed(seed) };
}
const KEY = await key();
const OTHER = await key();
const PINS = { [KEY.keyId]: KEY.publicB64 };

// ---------------------------------------------------------------- a minimal ustar writer for the fakes
function tarEntry(path: string, data: Uint8Array | null, mode = 0o644, type = data ? "0" : "5"): Uint8Array {
  const h = new Uint8Array(512);
  const put = (s: string, off: number) => h.set(enc.encode(s), off);
  const oct = (n: number, len: number) => n.toString(8).padStart(len - 1, "0") + "\0";
  put(path, 0);
  put(oct(mode, 8), 100);
  put(oct(0, 8), 108);
  put(oct(0, 8), 116);
  put(oct(data?.length ?? 0, 12), 124);
  put(oct(0, 12), 136);
  put("        ", 148);
  put(type, 156);
  put("ustar\0", 257);
  put("00", 263);
  put(oct(h.reduce((a, b) => a + b, 0), 7) + " ", 148);
  if (!data) return h;
  const body = new Uint8Array(Math.ceil(data.length / 512) * 512);
  body.set(data);
  const out = new Uint8Array(512 + body.length);
  out.set(h);
  out.set(body, 512);
  return out;
}

async function tarGz(entries: Uint8Array[]): Promise<Uint8Array> {
  const parts = [...entries, new Uint8Array(1024)];
  const raw = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) raw.set(p, o), o += p.length;
  const s = new Blob([raw]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Uint8Array(await new Response(s).arrayBuffer());
}

const GOOD = () => [
  tarEntry(`${NAME}/`, null, 0o755),
  tarEntry(`${NAME}/keystand`, enc.encode("new cli\n"), 0o755),
  tarEntry(`${NAME}/keystand-helper`, enc.encode("new helper\n"), 0o755),
  tarEntry(`${NAME}/extension/`, null, 0o755),
  tarEntry(`${NAME}/extension/manifest.json`, enc.encode('{"version":"9.9.9"}\n')),
  tarEntry(`${NAME}/extension/icons/16.png`, enc.encode("png\n")),
];

const hex = async (b: Uint8Array) =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource)),
    (x) => x.toString(16).padStart(2, "0"),
  ).join("");

/** A fake release as a URL -> bytes map, at the real GitHub URLs (the code never takes a base from outside). */
async function fakeRelease(o: {
  entries?: Uint8Array[];
  signer?: typeof KEY;
  badSum?: boolean;
  noRaw?: boolean;
  tamper?: boolean;
} = {}) {
  const archive = await tarGz(o.entries ?? GOOD());
  let sum = await hex(archive);
  if (o.badSum) sum = sum.replace(/^./, (c) => c === "0" ? "1" : "0");
  const sums = enc.encode(`${"ab".repeat(32)}  keystand-${VERSION}-linux-x64.tar.gz\n${sum}  ${NAME}.tar.gz\n`);
  const s = await signSums(o.signer ?? KEY, sums);
  const url = `${RELEASE_BASE}/download/v${VERSION}`;
  const files = new Map<string, Uint8Array>([
    [`${url}/SHA256SUMS`, o.tamper ? enc.encode(new TextDecoder().decode(sums) + `${"cd".repeat(32)}  x\n`) : sums],
    [`${url}/SHA256SUMS.sig`, enc.encode(s.sshsig)],
    [`${url}/${NAME}.tar.gz`, archive],
  ]);
  if (!o.noRaw) files.set(`${url}/SHA256SUMS.ed25519`, s.raw);
  const asked: string[] = [];
  const fetchBytes = (u: string) => {
    asked.push(u);
    const b = files.get(u);
    return b ? Promise.resolve(b) : Promise.reject(new UpdateError(`404 ${u}`));
  };
  return { fetchBytes, asked };
}

const get = (r: Awaited<ReturnType<typeof fakeRelease>>, keys = PINS) =>
  fetchVerifiedRelease({ version: VERSION, target: TARGET, fetchBytes: r.fetchBytes, keys });

/** fn must throw an UpdateError (whose message contains `has`, when given). */
async function refused(fn: () => Promise<unknown>, has = "", why = "") {
  try {
    await fn();
  } catch (e) {
    assert(e instanceof UpdateError, `${why}: not an UpdateError: ${e}`);
    assert(e.message.includes(has), `${why}: ${e.message} (wanted "${has}")`);
    return;
  }
  throw new Error(`${why}: expected a refusal`);
}

// ---------------------------------------------------------------- target and pins

Deno.test("self-update: release target names match the release archives (and install.sh)", () => {
  assertEquals(releaseTarget("darwin", "aarch64"), "darwin-arm64");
  assertEquals(releaseTarget("darwin", "x86_64"), "darwin-x64");
  assertEquals(releaseTarget("linux", "x86_64"), "linux-x64");
  assertEquals(releaseTarget("linux", "aarch64"), "linux-arm64");
  assertEquals(releaseTarget("windows", "x86_64"), null);
});

Deno.test("self-update: the pinned release keys are tools/release_sign.ts's (one list, re-exported)", async () => {
  const tools = await import("../../tools/release_sign.ts");
  assertEquals(tools.RELEASE_KEYS, RELEASE_KEYS);
  assert(Object.keys(RELEASE_KEYS).length >= 1);
});

// ---------------------------------------------------------------- verification

Deno.test("self-update: a correctly signed release unpacks to the binaries and the extension", async () => {
  const r = await fakeRelease();
  const rel = await get(r);
  assertEquals(new TextDecoder().decode(rel.files.get("keystand")!.data), "new cli\n");
  assertEquals(rel.files.get("keystand")!.mode & 0o111, 0o111);
  assert(rel.files.has("keystand-helper"));
  assert(rel.files.has("extension/manifest.json"));
  assert(rel.files.has("extension/icons/16.png"));
  // signatures are checked before the archive is even downloaded
  assert(
    r.asked.indexOf(`${RELEASE_BASE}/download/v${VERSION}/${NAME}.tar.gz`) > r.asked.indexOf(
      `${RELEASE_BASE}/download/v${VERSION}/SHA256SUMS.ed25519`,
    ),
  );
  for (const u of r.asked) assert(u.startsWith("https://github.com/keystandhq/keystand/releases/download/"), u);
});

Deno.test("self-update: signed by a key that isn't pinned -> refused, archive never downloaded", async () => {
  const r = await fakeRelease({ signer: OTHER });
  await refused(() => get(r), "signature");
  assert(!r.asked.some((u) => u.endsWith(".tar.gz")));
});

Deno.test("self-update: the real pins refuse a release signed by a test key", async () => {
  const r = await fakeRelease();
  await refused(() => get(r, RELEASE_KEYS), "signature");
});

Deno.test("self-update: SHA256SUMS changed after signing -> refused", async () => {
  const r = await fakeRelease({ tamper: true });
  await refused(() => get(r), "signature");
});

Deno.test("self-update: one of the two signatures missing -> refused", async () => {
  const r = await fakeRelease({ noRaw: true });
  await refused(() => get(r), "signature");
});

Deno.test("self-update: archive checksum mismatch -> refused", async () => {
  const r = await fakeRelease({ badSum: true });
  await refused(() => get(r), "checksum");
});

Deno.test("self-update: a version that isn't digits and dots -> refused before any download", async () => {
  const r = await fakeRelease();
  for (const v of ["../1.0.0", "1.0.0/../../x", "v1", "", "1.0.0?x"]) {
    await refused(
      () => fetchVerifiedRelease({ version: v, target: TARGET, fetchBytes: r.fetchBytes, keys: PINS }),
      "version",
      v,
    );
  }
  assertEquals(r.asked, []);
});

// ---------------------------------------------------------------- the archive itself (signed, but still checked)

Deno.test("self-update: archive paths outside its folder, symlinks or missing binaries -> refused", async () => {
  const bad: [string, Uint8Array[]][] = [
    ["dot-dot", [...GOOD(), tarEntry(`${NAME}/../../evil`, enc.encode("x"))]],
    ["absolute", [...GOOD(), tarEntry(`/etc/evil`, enc.encode("x"))]],
    ["other folder", [...GOOD(), tarEntry(`elsewhere/evil`, enc.encode("x"))]],
    ["symlink", [...GOOD(), tarEntry(`${NAME}/link`, null, 0o777, "2")]],
    ["no helper", GOOD().filter((_, i) => i !== 2)],
  ];
  for (const [why, entries] of bad) {
    const r = await fakeRelease({ entries });
    await refused(() => get(r), "not installing", why);
  }
});

Deno.test("self-update: untarGz reads what tar -czf makes (directories, modes, long-ish names)", async () => {
  const d = await Deno.makeTempDir({ prefix: "keystand-untar-" });
  try {
    await Deno.mkdir(`${d}/s/pkg/extension/a-rather-long-folder-name-for-the-test`, { recursive: true });
    await Deno.writeTextFile(`${d}/s/pkg/bin`, "bin\n");
    await Deno.chmod(`${d}/s/pkg/bin`, 0o755);
    await Deno.writeTextFile(`${d}/s/pkg/extension/a-rather-long-folder-name-for-the-test/f.js`, "x".repeat(1500));
    const r = await new Deno.Command("tar", { args: ["-czf", `${d}/a.tgz`, "pkg"], cwd: `${d}/s` }).output();
    assert(r.success);
    const got = await untarGz(await Deno.readFile(`${d}/a.tgz`));
    const files = got.filter((e) => e.type === "file");
    assertEquals(files.map((e) => e.path).sort(), [
      "pkg/bin",
      "pkg/extension/a-rather-long-folder-name-for-the-test/f.js",
    ]);
    assertEquals(files.find((e) => e.path === "pkg/bin")!.mode & 0o755, 0o755);
    assertEquals(files.find((e) => e.path.endsWith("f.js"))!.data.length, 1500);
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

// ---------------------------------------------------------------- installing

Deno.test("self-update: applyUpdate swaps the binaries and replaces the extension folder", async () => {
  const d = await Deno.makeTempDir({ prefix: "keystand-apply-" });
  fs.allow(d);
  try {
    const bin = `${d}/bin`, ext = `${d}/share/keystand/extension`;
    await Deno.mkdir(bin, { recursive: true });
    await Deno.mkdir(`${ext}/old`, { recursive: true });
    await Deno.writeTextFile(`${bin}/keystand`, "old cli\n");
    await Deno.writeTextFile(`${bin}/keystand-helper`, "old helper\n");
    await Deno.writeTextFile(`${ext}/old/stale.js`, "stale\n");
    const rel = await get(await fakeRelease());
    const done = await applyUpdate(rel, { binDir: bin, extDir: ext });
    assertEquals(await Deno.readTextFile(`${bin}/keystand`), "new cli\n");
    assertEquals(await Deno.readTextFile(`${bin}/keystand-helper`), "new helper\n");
    assertEquals((await Deno.stat(`${bin}/keystand`)).mode! & 0o777, 0o755);
    assertEquals(await Deno.readTextFile(`${ext}/manifest.json`), '{"version":"9.9.9"}\n');
    assertEquals(await Deno.readTextFile(`${ext}/icons/16.png`), "png\n");
    assert(!(await fs.exists(`${ext}/old/stale.js`)), "the old extension's files are gone");
    assertEquals(done.extension, ext);
    // nothing left behind next to them
    const left = [...Deno.readDirSync(bin)].map((e) => e.name).sort();
    assertEquals(left, ["keystand", "keystand-helper"]);
    assertEquals([...Deno.readDirSync(`${d}/share/keystand`)].map((e) => e.name), ["extension"]);
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

// ---------------------------------------------------------------- `keystand update` (installs; --check / --json only report)

import { cmdUpdate, type UpdateDeps } from "../../src/cli/update.ts";
import { versionReport } from "../../src/core/update.ts";
import type { Ctx } from "../../src/cli/next.ts";

function ctx(home: string) {
  const lines: string[] = [];
  const c = { home, out: (s = "") => lines.push(s), err: (s: string) => lines.push(s) } as unknown as Ctx;
  return { c, lines };
}

const reportFor = (channel: "curl" | "brew", latest: string | null) => () =>
  Promise.resolve(versionReport({
    cli: "1.0.0",
    engine: 1,
    release: latest ? { cli: latest } : null,
    feedVersion: 1,
    channel,
  }));

async function installDeps(d: string, o: Partial<UpdateDeps> = {}) {
  const calls: string[] = [];
  const r = await fakeRelease();
  const deps: Partial<UpdateDeps> = {
    report: reportFor("curl", VERSION),
    helper: () => Promise.resolve(null), // never the helper running on this machine
    target: TARGET,
    binDir: `${d}/bin`,
    extDir: `${d}/share/keystand/extension`,
    keys: PINS,
    fetchBytes: r.fetchBytes,
    restartHelper: () => (calls.push("restart"), Promise.resolve(true)),
    reloadExtension: () => (calls.push("reload"), Promise.resolve(true)),
    ...o,
  };
  return { deps, calls, asked: r.asked };
}

Deno.test("keystand update: a curl install gets the signed release, the helper restarted, the extension reloaded", async () => {
  const d = await Deno.makeTempDir({ prefix: "keystand-install-" });
  fs.allow(d);
  try {
    await Deno.mkdir(`${d}/bin`);
    await Deno.writeTextFile(`${d}/bin/keystand`, "old cli\n");
    await Deno.writeTextFile(`${d}/bin/keystand-helper`, "old helper\n");
    const { deps, calls } = await installDeps(d);
    const { c, lines } = ctx(d);
    assertEquals(await cmdUpdate(c, {}, deps), 0, lines.join("\n"));
    assertEquals(await Deno.readTextFile(`${d}/bin/keystand`), "new cli\n");
    assertEquals(await Deno.readTextFile(`${d}/share/keystand/extension/manifest.json`), '{"version":"9.9.9"}\n');
    assertEquals(calls, ["restart", "reload"]);
    assert(
      lines.join("\n").includes(
        `Keystand ${VERSION} is up to date`.replace(`${VERSION} is up to date`, `is up to date (${VERSION})`),
      ),
      lines.join("\n"),
    );
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

Deno.test("keystand update: Homebrew/npm/checkout installs get their own command and nothing is downloaded", async () => {
  const d = await Deno.makeTempDir({ prefix: "keystand-install-" });
  fs.allow(d);
  try {
    const { deps, calls, asked } = await installDeps(d, { report: reportFor("brew", VERSION) });
    const { c, lines } = ctx(d);
    assertEquals(await cmdUpdate(c, {}, deps), 0);
    assert(lines.join("\n").includes("brew upgrade keystand"), lines.join("\n"));
    assertEquals([asked, calls], [[], []]);
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

Deno.test("keystand update: already up to date, or latest unknown -> report only, nothing downloaded", async () => {
  const d = await Deno.makeTempDir({ prefix: "keystand-install-" });
  fs.allow(d);
  try {
    for (
      const [latest, says] of [["1.0.0", "✓ Keystand is up to date (1.0.0)\nNext: nothing to do"], [
        null,
        "… Couldn't check for a newer Keystand",
      ]] as const
    ) {
      const { deps, asked } = await installDeps(d, { report: reportFor("curl", latest) });
      const { c, lines } = ctx(d);
      assertEquals(await cmdUpdate(c, {}, deps), 0, lines.join("\n"));
      assert(lines.join("\n").includes(says), lines.join("\n"));
      assertEquals(asked, []);
    }
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

Deno.test("keystand update: a bad signature changes nothing and exits 1", async () => {
  const d = await Deno.makeTempDir({ prefix: "keystand-install-" });
  fs.allow(d);
  try {
    await Deno.mkdir(`${d}/bin`);
    await Deno.writeTextFile(`${d}/bin/keystand`, "old cli\n");
    const { deps, calls } = await installDeps(d, { keys: { other: OTHER.publicB64 } });
    const { c, lines } = ctx(d);
    assertEquals(await cmdUpdate(c, {}, deps), 1);
    assert(lines.join("\n").includes("not installing"), lines.join("\n"));
    assertEquals(await Deno.readTextFile(`${d}/bin/keystand`), "old cli\n");
    assertEquals([...Deno.readDirSync(`${d}/bin`)].map((e) => e.name), ["keystand"]);
    assertEquals(calls, []);
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

Deno.test("keystand update --check / --json: report only, even with a newer release; --install still installs", async () => {
  const d = await Deno.makeTempDir({ prefix: "keystand-install-" });
  fs.allow(d);
  try {
    for (const f of [{ "--check": true }, { "--json": true }] as Record<string, true>[]) {
      const { deps, asked, calls } = await installDeps(d);
      const { c, lines } = ctx(d);
      assertEquals(await cmdUpdate(c, f, deps), 0);
      assert(lines.join("\n").includes("keystand update"), lines.join("\n"));
      assertEquals([asked, calls], [[], []]);
    }
    await Deno.mkdir(`${d}/bin`);
    const { deps } = await installDeps(d);
    const { c, lines } = ctx(d);
    assertEquals(await cmdUpdate(c, { "--install": true }, deps), 0, lines.join("\n"));
    assertEquals(await Deno.readTextFile(`${d}/bin/keystand`), "new cli\n");
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});
