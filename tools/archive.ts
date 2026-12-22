// Reproducible release archives (tools/release.ts build): the same inputs give the same bytes on any machine.
// What used to differ between two builds of the same commit: the mtime `deno compile` records for every embedded
// source file (its VFS keeps one per file, and a fresh clone or a regenerated src/generated/build_info.ts changes
// it), and the tar/gzip/zip metadata (mtimes, owner, file order, gzip header). So: every embedded source file and
// every archived file gets one fixed mtime (SOURCE_DATE_EPOCH, else the HEAD commit time), the tar is written here
// (ustar, sorted, uid/gid 0, fixed modes) and gzipped by Deno's CompressionStream (no name or time in the header),
// and zips get a sorted file list, no extra fields, no directory entries and UTC timestamps.
// SECURITY.md "Build from source and compare" says what this does and doesn't make reproducible.

const enc = new TextEncoder();

/** SOURCE_DATE_EPOCH, else the HEAD commit's time, else 1980-01-01 (the earliest a zip can store). */
export async function sourceDateEpoch(root: string): Promise<number> {
  const env = Deno.env.get("SOURCE_DATE_EPOCH");
  if (env && /^\d+$/.test(env)) return Number(env);
  try {
    const r = await new Deno.Command("git", { args: ["log", "-1", "--format=%ct"], cwd: root, stderr: "null" })
      .output();
    const t = new TextDecoder().decode(r.stdout).trim();
    if (r.success && /^\d+$/.test(t)) return Number(t);
  } catch { /* no git */ }
  return 315532800;
}

/** Every file and folder under each root (not following links), sorted. */
export async function walk(root: string, rel = ""): Promise<{ rel: string; isDir: boolean }[]> {
  const out: { rel: string; isDir: boolean }[] = [];
  const entries: Deno.DirEntry[] = [];
  for await (const e of Deno.readDir(rel ? `${root}/${rel}` : root)) entries.push(e);
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const e of entries) {
    if (e.isSymlink) continue;
    const r = rel ? `${rel}/${e.name}` : e.name;
    out.push({ rel: r, isDir: e.isDirectory });
    if (e.isDirectory) out.push(...await walk(root, r));
  }
  return out;
}

/** Set one mtime (seconds) on every file and folder under each root, and the roots themselves. */
export async function setMtimes(roots: string[], epoch: number): Promise<void> {
  for (const root of roots) {
    for (const e of await walk(root)) await Deno.utime(`${root}/${e.rel}`, epoch, epoch);
    await Deno.utime(root, epoch, epoch);
  }
}

function octal(n: number, width: number): string {
  const s = n.toString(8);
  if (s.length > width - 1) throw new Error(`tar field overflow: ${n}`);
  return s.padStart(width - 1, "0") + "\0";
}

/** One ustar header block. */
export function tarHeader(name: string, o: { size: number; mode: number; mtime: number; dir: boolean }): Uint8Array {
  const h = new Uint8Array(512);
  const put = (s: string, at: number) => h.set(enc.encode(s), at);
  const nameBytes = enc.encode(name);
  if (nameBytes.length > 100) throw new Error(`tar name too long: ${name}`);
  h.set(nameBytes, 0);
  put(octal(o.mode, 8), 100);
  put(octal(0, 8), 108); // uid
  put(octal(0, 8), 116); // gid
  put(octal(o.size, 12), 124);
  put(octal(o.mtime, 12), 136);
  put("        ", 148); // checksum placeholder: 8 spaces
  put(o.dir ? "5" : "0", 156);
  put("ustar\0", 257);
  put("00", 263);
  put(octal(0, 8), 329); // devmajor
  put(octal(0, 8), 337); // devminor
  const sum = h.reduce((a, b) => a + b, 0);
  put(sum.toString(8).padStart(6, "0") + "\0 ", 148);
  return h;
}

/** <dir>/<base> as a reproducible .tar.gz at `out`: sorted, owner 0, executables 0755, the rest 0644. */
export async function tarGz(dir: string, base: string, out: string, mtime: number): Promise<void> {
  const parts: Uint8Array[] = [tarHeader(`${base}/`, { size: 0, mode: 0o755, mtime, dir: true })];
  for (const e of await walk(`${dir}/${base}`)) {
    const name = `${base}/${e.rel}${e.isDir ? "/" : ""}`;
    if (e.isDir) {
      parts.push(tarHeader(name, { size: 0, mode: 0o755, mtime, dir: true }));
      continue;
    }
    const data = await Deno.readFile(`${dir}/${base}/${e.rel}`);
    const exec = ((await Deno.stat(`${dir}/${base}/${e.rel}`)).mode ?? 0) & 0o111;
    parts.push(tarHeader(name, { size: data.length, mode: exec ? 0o755 : 0o644, mtime, dir: false }));
    parts.push(data);
    if (data.length % 512) parts.push(new Uint8Array(512 - (data.length % 512)));
  }
  parts.push(new Uint8Array(1024)); // end of archive
  const stream = ReadableStream.from(parts as BufferSource[]).pipeThrough(new CompressionStream("gzip"));
  await Deno.writeFile(out, stream);
}

/** `zip` of the files under cwd that `keep` accepts, reproducibly: sorted list, -X (no extra fields), -D (no
 * folder entries), TZ=UTC (zip stores local time). The files' mtimes are set to `mtime` first. */
export async function zipSorted(cwd: string, out: string, mtime: number, keep: (rel: string) => boolean = () => true) {
  await setMtimes([cwd], mtime);
  const files = (await walk(cwd)).filter((e) => !e.isDir && keep(e.rel)).map((e) => e.rel);
  const p = new Deno.Command("zip", {
    args: ["-q", "-X", "-D", out, "-@"],
    cwd,
    env: { TZ: "UTC" },
    stdin: "piped",
    stdout: "inherit",
    stderr: "inherit",
  }).spawn();
  const w = p.stdin.getWriter();
  await w.write(enc.encode(files.join("\n") + "\n"));
  await w.close();
  if (!(await p.status).success) throw new Error(`zip ${out} failed`);
}
