// Build the extension's shared JS from TypeScript (no dependencies): `deno task build`.
//   src/extension/snapshot.ts -> extension/snapshot.js   (importScripts in background.js; require() in node tests)
//   src/extension/replay.ts   -> extension/replay.js     (one global, KR6, so its module code can't clash with
//                                                         the other scripts' top-level names; require() in tests)
// `deno bundle` strips types into one ES module; this script turns its `export {…}` into plain globals plus
// a CommonJS export, the same shape as the other extension/*.js files. `--check` fails if the committed
// file is out of date (CI and tests use it).
const ROOT = new URL("..", import.meta.url).pathname;
// [source, output, exported names, namespace global (null = the names become plain globals)]
export const TARGETS: [string, string, string[], string | null][] = [
  ["src/extension/snapshot.ts", "extension/snapshot.js", ["snapshotPage"], null],
  ["src/extension/replay.ts", "extension/replay.js", [
    "FORMAT_V2",
    "isV2Recipe",
    "stepOp",
    "mintIndexV2",
    "readOpV2",
    "locateArgs",
    "doStepFor",
    "onDomains",
    "driveOpenProblem",
    "tabState",
    "fillProblem",
    "renderFill",
    "sensitiveHost",
    "loginOnlyHost",
    "hostOf",
    "v2Locate",
    "refTarget",
    "clearMark",
    "pageEvent",
    "keyOverlay",
    "healable",
    "webmcpScan",
    "webmcpCall",
    "webmcpVet",
    "CREATE_KEY_SOURCE",
    "gmailSearchUrl",
    "gmailSearchRows",
    "gmailOpenRow",
    "gmailLinks",
    "gmailBodyText",
    "gmailOpenThread",
    "gmailExpandNewest",
    "senderMatches",
    "gmailOpenedSender",
    "pickGmailRow",
    "pickGmailLink",
    "extractGmailCode",
    "substituteCode",
    "permsToTick",
    "mintLikeClick",
    "mintGateMessage",
    "hoverReveal",
    "hoverRuleReveals",
    "settleTarget",
    "declineConsent",
    "createFormOpen",
    "mintAftermath",
    "markMasked",
  ], "KR6"],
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

export async function build(src: string, names: string[], ns: string | null = null): Promise<string> {
  let js = await bundle(src);
  js = js.replace(/^export\s*\{[^}]*\};?\s*$/m, "").trimEnd();
  const head = `// GENERATED from ${src} by tools/build_extension.ts (deno task build). Do not edit by hand.\n`;
  if (!ns) {
    return head + `${js}\n\nif (typeof module !== "undefined") {\n  module.exports = { ${names.join(", ")} };\n}\n`;
  }
  const body = js.split("\n").map((l) => (l ? "  " + l : l)).join("\n");
  return head + `var ${ns} = (() => {\n${body}\n  return { ${names.join(", ")} };\n})();\n\n` +
    `if (typeof module !== "undefined") {\n  module.exports = ${ns};\n}\n`;
}

if (import.meta.main) {
  const check = Deno.args.includes("--check");
  let stale = 0;
  for (const [src, dst, names, ns] of TARGETS) {
    const js = await build(src, names, ns);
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
