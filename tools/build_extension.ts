// Build the extension's shared JS from TypeScript (no dependencies): `deno task build`.
//   src/extension/snapshot.ts -> extension/snapshot.js   (importScripts in background.js; require() in node tests)
// `deno bundle` strips types into one ES module; this script turns its `export {…}` into plain globals plus
// a CommonJS export, the same shape as the other extension/*.js files. `--check` fails if the committed
// file is out of date (CI and tests use it).
const ROOT = new URL("..", import.meta.url).pathname;
const TARGETS: [string, string, string[]][] = [
  ["src/extension/snapshot.ts", "extension/snapshot.js", ["snapshotPage"]],
];

async function bundle(src: string): Promise<string> {
  const out = await new Deno.Command("deno", {
    args: ["bundle", "--quiet", "--platform", "browser", "--format", "esm", `${ROOT}${src}`],
    stdout: "piped",
    stderr: "piped",
  }).output();
  if (!out.success) throw new Error(`deno bundle ${src} failed:\n${new TextDecoder().decode(out.stderr)}`);
  return new TextDecoder().decode(out.stdout);
}

export async function build(src: string, names: string[]): Promise<string> {
  let js = await bundle(src);
  js = js.replace(/^export\s*\{[^}]*\};?\s*$/m, "").trimEnd();
  return `// GENERATED from ${src} by tools/build_extension.ts (deno task build). Do not edit by hand.\n` +
    `${js}\n\nif (typeof module !== "undefined") {\n  module.exports = { ${names.join(", ")} };\n}\n`;
}

if (import.meta.main) {
  const check = Deno.args.includes("--check");
  let stale = 0;
  for (const [src, dst, names] of TARGETS) {
    const js = await build(src, names);
    const path = `${ROOT}${dst}`;
    let cur = "";
    try {
      cur = await Deno.readTextFile(path);
    } catch { /* new file */ }
    if (check) {
      if (cur !== js) {
        console.error(`${dst} is out of date: run deno task build`);
        stale++;
      }
    } else if (cur !== js) {
      await Deno.writeTextFile(path, js);
      console.log(`wrote ${dst}`);
    } else console.log(`${dst} up to date`);
  }
  Deno.exit(stale ? 1 : 0);
}
