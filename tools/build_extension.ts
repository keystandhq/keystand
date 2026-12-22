// Build the extension's shared JS from TypeScript (no dependencies): `deno task build`.
//   src/extension/snapshot.ts -> extension/snapshot.js   (importScripts in background.js; require() in node tests)
//   src/extension/replay.ts   -> extension/replay.js     (one global, KR6, so its module code can't clash with
//                                                         the other scripts' top-level names; require() in tests)
//   src/core/captcha.ts       -> inside extension/signin.js's signInPage, between its "generated" lines (INLINE)
//   src/core/consent_fields.ts -> the same, inside signInPage's consentRules (consent.ts's field rules)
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
    "gmailOpenedMessage",
    "gmailAccount",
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
    "openViaSteps",
    "openViaProblem",
    "pinInlinePage",
    "inlineConfirmPage",
    "overlayConfirmPage",
    "markDialogsPage",
    "expirePage",
    "OVERLAY_CONFIRM",
    "overlayAllowed",
    "revokesMany",
    "BULK_RE_SOURCE",
    "multiPageOf",
    "judgeHopPage",
    "pageWordsPage",
    "hopControlPage",
    "markPanelBefore",
    "findPanel",
    "AUTO_SENTENCE",
    "NAMED_METHOD_FIELDS",
    "classify",
    "isUnderstandBox",
    "pickConfirm",
    "pickMenuItem",
    "pickRowControl",
    "saysDelete",
    "typedWord",
    "randPart",
    "listControls",
    "markBefore",
    "openedLayer",
    "pageLook",
    // get-side parity (engine 20)
    "base64SecretOk",
    "checkVarsFromRecipe",
    "CAPTCHA_SEL",
    "captchaOnPage",
    "cleanEmailConfirm",
    "EMAIL_CONFIRM_SINCE_MIN",
    "emailCodePage",
    "pageButtonPage",
    "revokeLinkOk",
    "subjectOk",
    "readCheckVars",
    "findKeyRowInPage",
    "idPartPage",
    "idTokensOf",
    "idTokensPage",
    "keyPartsOf",
    "partsPairOk",
    "pickIdPart",
    "pickTwoPartSecret",
    "wholeChunksPage",
    "wholeSecretsOf",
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

// Code an in-page function needs that can't be loaded beside it: signInPage is serialised into the page on its own, so the
// one CAPTCHA decision (src/core/captcha.ts) is copied INTO it, between these two lines, as plain JS.
// [source, output, the first line, the last line]
// The sign-up rule set's field rules (src/core/consent.ts through src/core/consent_fields.ts: which question a field asks,
// a field's hard limit, a sign-up's own submit) are copied the same way, inside an arrow function there so their names
// stay their own. Only what those three use is bundled (no test-account tier reaches the extension).
export const INLINE: [string, string, string, string][] = [[
  "src/core/captcha.ts",
  "extension/signin.js",
  "  // ---- generated from src/core/captcha.ts by deno task build (edit it there, not here) ----",
  "  // ---- end of generated src/core/captcha.ts ----",
], [
  "src/core/listtrace.ts",
  "extension/net-hook.js",
  "  // ---- generated from src/core/listtrace.ts by deno task build (edit it there, not here) ----",
  "  // ---- end of generated src/core/listtrace.ts ----",
], [
  "src/core/consent_fields.ts",
  "extension/signin.js",
  "  // ---- generated from src/core/consent_fields.ts by deno task build (edit src/core/consent.ts, not here) ----",
  "  // ---- end of generated src/core/consent_fields.ts ----",
]];

/** `cur` with the region between `first` and `last` replaced by the bundled `src` (types stripped), indented 2. */
export async function inline(cur: string, src: string, first: string, last: string): Promise<string> {
  const a = cur.indexOf(first + "\n"), b = cur.indexOf(last, a + 1);
  if (a < 0 || b < 0) throw new Error(`the generated-region lines for ${src} are missing`);
  const js = (await bundle(src)).replace(/^export\s*\{[^}]*\};?\s*$/m, "").replace(/^\/\/ src\/.*\n/m, "").trim();
  const body = js.split("\n").map((l) => (l ? "  " + l : l)).join("\n");
  return cur.slice(0, a) + first + "\n" + body + "\n" + cur.slice(b);
}

if (import.meta.main) {
  const check = Deno.args.includes("--check");
  let stale = 0;
  for (const [src, dst, first, last] of INLINE) {
    const path = `${ROOT}${dst}`;
    const cur = await Deno.readTextFile(path);
    const js = await inline(cur, src, first, last);
    if (check) {
      if (cur !== js) {
        console.error(`${dst} (its copy of ${src}) is out of date: run deno task build`);
        stale++;
      }
    } else if (cur !== js) {
      await Deno.writeTextFile(path, js);
      console.log(`wrote ${dst} (its copy of ${src})`);
    } else console.log(`${dst} (its copy of ${src}) up to date`);
  }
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
