// tools/archive.ts: release archives are byte-for-byte reproducible (same files, any mtimes, any order on disk) and
// still unpack with the system tar/unzip, keeping the executable bit.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { sourceDateEpoch, tarGz, tarHeader, zipSorted } from "../../tools/archive.ts";
import { copyExtension, extensionKeep } from "../../tools/release.ts";

async function sha(path: string) {
  const d = await crypto.subtle.digest("SHA-256", await Deno.readFile(path));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function tree(root: string, mtime: number, order: string[]) {
  const base = `${root}/keystand-1.0.0-linux-x64`;
  await Deno.mkdir(`${base}/sub`, { recursive: true });
  for (const n of order) {
    await Deno.writeTextFile(`${base}/${n}`, `contents of ${n}\n`.repeat(n.length * 40));
    await Deno.chmod(`${base}/${n}`, n.startsWith("keystand") ? 0o755 : 0o600);
    await Deno.utime(`${base}/${n}`, mtime, mtime);
  }
  return base;
}

const run = (cmd: string, args: string[], cwd?: string) =>
  new Deno.Command(cmd, { args, cwd, stdout: "piped", stderr: "piped" }).output();

Deno.test("archive: tar.gz and zip are reproducible and unpack with the system tools", async () => {
  const a = await Deno.makeTempDir({ prefix: "keystand-arch-a-" });
  const b = await Deno.makeTempDir({ prefix: "keystand-arch-b-" });
  try {
    // same files, written in a different order, with different mtimes and modes on disk
    await tree(a, 1_700_000_000, ["keystand", "LICENSE", "sub/README.txt", "keystand-helper"]);
    await tree(b, 1_800_000_000, ["keystand-helper", "sub/README.txt", "LICENSE", "keystand"]);
    for (const d of [a, b]) await tarGz(d, "keystand-1.0.0-linux-x64", `${d}/out.tar.gz`, 1_765_000_000);
    assertEquals(await sha(`${a}/out.tar.gz`), await sha(`${b}/out.tar.gz`));
    const x = `${a}/x`;
    await Deno.mkdir(x);
    const t = await run("tar", ["-xzf", `${a}/out.tar.gz`, "-C", x]);
    assertEquals(t.code, 0, new TextDecoder().decode(t.stderr));
    const st = await Deno.stat(`${x}/keystand-1.0.0-linux-x64/keystand`);
    assert(((st.mode ?? 0) & 0o777) === 0o755, "executable kept");
    assertEquals(((await Deno.stat(`${x}/keystand-1.0.0-linux-x64/LICENSE`)).mode ?? 0) & 0o777, 0o644);
    assertEquals(st.mtime?.getTime(), 1_765_000_000_000);
    assertEquals(
      await Deno.readTextFile(`${x}/keystand-1.0.0-linux-x64/sub/README.txt`),
      await Deno.readTextFile(`${b}/keystand-1.0.0-linux-x64/sub/README.txt`),
    );
    const list = new TextDecoder().decode((await run("tar", ["-tzf", `${a}/out.tar.gz`])).stdout).trim().split("\n");
    assertEquals(list[0], "keystand-1.0.0-linux-x64/");
    if ((await run("sh", ["-c", "command -v zip && command -v unzip"])).code === 0) {
      for (const d of [a, b]) await zipSorted(d, `${d}/out.zip`, 1_765_000_000, (r) => r.startsWith("keystand-1.0.0"));
      assertEquals(await sha(`${a}/out.zip`), await sha(`${b}/out.zip`));
      const z = new TextDecoder().decode((await run("unzip", ["-Z1", `${a}/out.zip`])).stdout).trim().split("\n");
      assertEquals(z, [
        "keystand-1.0.0-linux-x64/LICENSE",
        "keystand-1.0.0-linux-x64/keystand",
        "keystand-1.0.0-linux-x64/keystand-helper",
        "keystand-1.0.0-linux-x64/sub/README.txt",
      ]);
    }
  } finally {
    await Deno.remove(a, { recursive: true });
    await Deno.remove(b, { recursive: true });
  }
});

Deno.test("archive: ustar header checksum, the extension filter and SOURCE_DATE_EPOCH", async () => {
  const h = tarHeader("a/b", { size: 5, mode: 0o644, mtime: 0, dir: false });
  const sum = h.reduce((n, x, i) => n + (i >= 148 && i < 156 ? 32 : x), 0);
  assertEquals(parseInt(new TextDecoder().decode(h.subarray(148, 154)), 8), sum);
  let threw = false;
  try {
    tarHeader("x".repeat(101), { size: 0, mode: 0, mtime: 0, dir: false });
  } catch {
    threw = true;
  }
  assert(threw, "a name over 100 bytes is refused, not truncated");
  for (const keep of ["manifest.json", "background.js", "icons/16.png"]) assert(extensionKeep(keep), keep);
  for (const drop of [".DS_Store", "icons/.x", ".git/config", "a.ts", "a.js.map", "README.md", "x.test.js"]) {
    assert(!extensionKeep(drop), drop);
  }
  const prev = Deno.env.get("SOURCE_DATE_EPOCH");
  try {
    Deno.env.set("SOURCE_DATE_EPOCH", "1765000000");
    assertEquals(await sourceDateEpoch(ROOT), 1765000000);
  } finally {
    if (prev === undefined) Deno.env.delete("SOURCE_DATE_EPOCH");
    else Deno.env.set("SOURCE_DATE_EPOCH", prev);
  }
});

Deno.test("archive: every archive carries the unpacked extension: the store zip's files, nothing else", async () => {
  const d = await Deno.makeTempDir({ prefix: "keystand-ext-copy-" });
  try {
    const files = await copyExtension(`${ROOT}/extension`, `${d}/extension`);
    assert(files.includes("manifest.json") && files.includes("welcome.html") && files.includes("background.js"));
    assert(files.every(extensionKeep), "only what the store upload keeps");
    for (const f of files) assert((await Deno.stat(`${d}/extension/${f}`)).isFile, f);
    assert(files.every((f) => `keystand-10.10.10-rc.1-windows-x64/extension/${f}`.length <= 100), "fits a ustar name");
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});
