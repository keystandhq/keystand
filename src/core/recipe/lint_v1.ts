// Recipe lint, format v1: a line-for-line port of lint_recipe()/lint_files() in keystand-py (the Python build). Same
// rules, same order, same messages (tests/deno/diff_test.ts compares them with the Python output).
// The head/tail parts are shared with lint_v2. Pure: bundled into the extension too.
import { navFlag } from "../../playwright/nav_flags.ts";
import {
  COOKIE_NAME_RE,
  DATE_PLUS_RE_G,
  DESTRUCTIVE_RE,
  DIGITS_RE,
  EMAIL_RE,
  ENVVAR_RE,
  findAll,
  HOST_RE,
  KEY_RE,
  NO_EXPIRY_RE,
  PLACEHOLDER_RE,
  PLACEHOLDER_RE_G,
  pyMatch,
  revokesMany,
  ROWTEXT_LAST_RE_G,
  SITE_RE,
  UUID_RE,
  UUID_RE_G,
} from "../patterns.ts";
import { urlOn } from "../pyurl.ts";
import { CHECK_ENV_ALLOW, checkUrlTemplateOk, disallowedEnvRefs } from "../ceiling.ts";
import { pyRepr, pyTuple } from "../pyrepr.ts";
import { codePointCompare } from "../pyjson.ts";
import { checkPerms, PermsError } from "../perms.ts";
import { isStep } from "./names.ts";
import { keyPartsShapeProblem } from "./parts.ts";
import { emailConfirmProblems } from "./email_confirm.ts";
import { openViaProblem } from "./open_via.ts";

export type Obj = Record<string, any>;
export type LintResult = [string[], string[]];

export const API_MINT = "cloudflare";
export const ENV_DENY = new Set([
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITLAB_TOKEN",
  "NPM_TOKEN",
  "PYPI_TOKEN",
  "CARGO_REGISTRY_TOKEN",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "KEYRACK_FEED_SIGNING_KEY",
  "KEYGAL_FEED_SIGNING_KEY",
  "HOMEBREW_GITHUB_API_TOKEN",
]);
export const SHARED_HOSTS = new Set([
  "github.io",
  "vercel.app",
  "netlify.app",
  "pages.dev",
  "web.app",
  "firebaseapp.com",
  "herokuapp.com",
  "appspot.com",
  "azurewebsites.net",
  "cloudfront.net",
  "amazonaws.com",
]);
export const LEVELS = ["docs-only", "canary", "minted", "key", "start-to-revoke", "lifecycle"];
export const LEARNED_BY = ["agent", "human", "maintainer"];
export const TOP_KEYS = new Set([
  "site",
  "envVar",
  "envAliases",
  "startUrl",
  "keysPage",
  "loginPatterns",
  "steps",
  "check",
  "revoke",
  "account",
  "domains",
  "learnedBy",
  "learnedAt",
  "verified",
  "docs",
  "note",
  "loginCookie",
  "reauthPatterns",
  "expiry",
  "perms",
  "permsAllowed",
  "apiMint",
  "emailVerify",
  "signIn",
  "kind",
  "apiSteps",
  "oneKey",
  "create",
  "regenerate",
  "labelFormat",
  "keyParts",
]);
// docs/agent-sign-in.md: how an agent may sign in (no password routes)
export const SIGNIN_KEYS = new Set(["sso", "emailCode", "note"]);
export const SIGNIN_SSO = ["github", "google", "microsoft"];
export const SIGNIN_EMAIL_KEYS = new Set(["from", "since"]);
export const STEP_KEYS: Record<string, Set<string>> = {
  click: new Set([
    "action",
    "text",
    "textRe",
    "selector",
    "pick",
    "expect",
    "mints",
    "capturePrompt",
    "optional",
    "note",
  ]),
  fill: new Set(["action", "selector", "value", "optional", "note"]),
  select: new Set(["action", "selector", "option", "pick", "note"]),
  goto: new Set(["action", "url", "note"]),
  readKey: new Set(["action", "prefix", "selector", "from", "urlPrefix", "reveal", "existing", "note"]),
  gmailCode: new Set(["action", "from", "since", "u", "want", "timeout", "hosts", "note"]),
  checkPerms: new Set(["action", "scope", "note"]),
};
export const REVEAL_KEYS = new Set(["text", "selector", "scope"]);
// the key's name, or the fixed words a confirm dialog asks to have typed: one word (max 20 letters), or up to six words
// of letters, 40 characters in all (Gladia's "revoke API key"). Never a digit, never punctuation.
export const CONFIRM_TYPE_RE = /^(?:\{label\}|\{siteLabel\}|[A-Za-z]{1,20}|(?=.{3,40}$)[A-Za-z]+(?: [A-Za-z]+){1,5})$/;
export const EXPIRY_KEYS = new Set(["days", "note"]);
export const CHECK_KEYS = new Set([
  "url",
  "header",
  "value",
  "method",
  "body",
  "bodyType",
  "headers",
  "vars",
  "hint",
  "rejectedIf",
  "note",
]);

// check.headers: a few extra, fixed, non-secret request headers some APIs require (Runway: X-Runway-Version). Names
// from a narrow pattern, never one the client or the auth header owns; values literal (no {key}, no $ENV, no
// template), short and plain. The key only ever goes in check.header / check.value.
export const CHECK_HEADER_NAME_RE = /^[A-Za-z][A-Za-z0-9-]{1,40}$/;
export const CHECK_HEADER_VALUE_RE = /^(?:[A-Za-z0-9 ._:\/=,;+-]|\{var:[A-Za-z][A-Za-z0-9]{0,30}\}){1,100}$/;
const CHECK_HEADER_RESERVED =
  /^(authorization|proxy-.*|cookie|set-cookie|host|content-length|content-type|transfer-encoding|connection|user-agent|origin|referer|sec-.*|x-forwarded-.*|x-real-ip|forwarded|te|upgrade|keep-alive|expect)$/i;
export function checkHeadersProblems(h: unknown, authHeader: string): string[] {
  if (!isObj(h)) return ["check.headers: an object of header name -> literal value"];
  const names = Object.keys(h);
  const E: string[] = [];
  if (names.length > 4) E.push("check.headers: at most 4");
  for (const n of names) {
    const v = (h as Obj)[n];
    if (!CHECK_HEADER_NAME_RE.test(n)) E.push(`check.headers: bad header name '${n.slice(0, 50)}'`);
    else if (CHECK_HEADER_RESERVED.test(n) || n.toLowerCase() === String(authHeader).toLowerCase()) {
      E.push(`check.headers: '${n}' isn't allowed (the client or check.header sets it)`);
    }
    if (!isStr(v) || !CHECK_HEADER_VALUE_RE.test(v)) {
      E.push(
        `check.headers.${n.slice(0, 50)}: a literal value (letters, digits, spaces and . _ : / = , ; + -; at most 100)`,
      );
    }
  }
  return E;
}
/** check.vars: {name: {from: "page", near: "label words", match?: "regex"}} or {from: "url", match: "regex with a group"}: at most 3 non-secret values read from the
 * page after the mint; every `{var:name}` the check uses is declared, and every declared var is used. */
export function checkVarsProblems(v: unknown, used: Set<string>): string[] {
  const E: string[] = [];
  const names = isObj(v) ? Object.keys(v) : [];
  if (v !== undefined && v !== null && !isObj(v)) return ["check.vars: an object of name -> {from, near}"];
  if (names.length > 3) E.push("check.vars: at most 3");
  for (const n of names) {
    const d = (v as Obj)[n];
    if (!/^[A-Za-z][A-Za-z0-9]{0,30}$/.test(n)) E.push(`check.vars: bad name '${n.slice(0, 40)}'`);
    if (!isObj(d) || (d.from !== "page" && d.from !== "url")) {
      E.push(`check.vars.${n.slice(0, 40)}: from must be "page" or "url"`);
      continue;
    }
    for (const k of Object.keys(d)) {
      if (!["from", "near", "match"].includes(k)) E.push(`check.vars.${n.slice(0, 40)}: unknown field '${k}'`);
    }
    if (d.from === "url") {
      if (!isStr(d.match) || !/\((?!\?)/.test(d.match)) {
        E.push(`check.vars.${n.slice(0, 40)}.match: a regex with one capture group, run on the page address`);
      }
      if ("near" in d) E.push(`check.vars.${n.slice(0, 40)}: near is only for from "page"`);
    } else if (!isStr(d.near) || d.near.length < 3 || d.near.length > 40 || /[\r\n]/.test(d.near)) {
      E.push(`check.vars.${n.slice(0, 40)}.near: the label words next to the value (3 to 40 characters)`);
    }
    if ("match" in d) {
      if (!isStr(d.match) || d.match.length > 60) {
        E.push(`check.vars.${n.slice(0, 40)}.match: a regex of at most 60 characters`);
      } else {
        try {
          new RegExp(d.match);
        } catch {
          E.push(`check.vars.${n.slice(0, 40)}.match: not a valid regex`);
        }
      }
    }
  }
  for (const u of used) if (!names.includes(u)) E.push(`check: {var:${u.slice(0, 40)}} is not declared in check.vars`);
  for (const n of names) if (!used.has(n)) E.push(`check.vars.${n.slice(0, 40)}: declared but never used`);
  return E;
}
/** An id part's variable: named as a key's is, or ending in _ID or _SID (MUX_TOKEN_ID, TWILIO_ACCOUNT_SID). */
export const ID_VAR_RE = /^[A-Z][A-Z0-9_]{0,62}_(?:ID|SID|KEY|TOKEN|SECRET)$/;
export const idVarOk = (v: unknown): boolean => isStr(v) && ID_VAR_RE.test(v) && !ENV_DENY.has(v);

export const KEY_PART_KEYS = new Set(["name", "envVar", "selector", "near", "match", "shownBefore"]);

/** keyParts (src/core/recipe/parts.ts, docs/two-part-keys.md): a key that is an id and a secret. Exactly two parts, the
 * id then the secret; the secret is the recipe's own key (its envVar, its readKey step), the id is read from the same
 * dialog by one CSS selector or by the label words near it. `{part:id}` may sit only in check.value. */
export function keyPartsProblems(r: Obj): string[] {
  const E: string[] = [];
  const chk = isObj(r.check) ? r.check : null;
  const uses = (t: unknown) => isStr(t) && t.includes("{part:");
  if (r.keyParts === undefined || r.keyParts === null) {
    if (chk && [chk.url, chk.value, chk.body, JSON.stringify(chk.headers ?? "")].some(uses)) {
      E.push("check: {part:id} needs the recipe to declare keyParts");
    }
    return E;
  }
  const shape = keyPartsShapeProblem(r);
  if (shape) return [shape];
  const [id, secret] = r.keyParts as Obj[];
  for (const k of sortedDiff(id, KEY_PART_KEYS)) E.push(`keyParts[0]: unknown field '${k}'`);
  for (const k of sortedDiff(secret, new Set(["name", "envVar"]))) {
    E.push(`keyParts[1]: unknown field '${k}' (the secret is read by the readKey step)`);
  }
  if (!idVarOk(id.envVar)) E.push("keyParts[0].envVar: a name ending in _ID, _SID, _KEY, _TOKEN or _SECRET");
  if ("selector" in id) {
    const prob = rowSelectorProblem(id.selector);
    if (prob) E.push(`keyParts[0].selector: ${prob}`);
  } else if (!isStr(id.near) || plen(id.near.trim()) < 3 || plen(id.near) > 40 || !safeLiteral(id.near)) {
    E.push("keyParts[0].near: the label words next to the id (3 to 40 plain characters)");
  }
  if ("match" in id) {
    const prob = plen(String(id.match)) > 60 ? "a regex of at most 60 characters" : regexProblem(id.match);
    if (prob) E.push(`keyParts[0].match: ${prob}`);
  }
  if ("shownBefore" in id && id.shownBefore !== true) E.push("keyParts[0].shownBefore: true, or leave it out");
  if (Array.isArray(r.envAliases) && r.envAliases.includes(id.envVar)) {
    E.push("keyParts[0].envVar: not also an alias of the secret's variable");
  }
  // the id is read where the readKey step reads the new key: a dialog the create click opened
  const reads = (Array.isArray(r.steps) ? r.steps : []).filter((s) =>
    isObj(s) && (s.action === "readKey" || isStep(s, "readKey"))
  )
    .map((s) => (isObj((s as Obj).parameters) ? (s as Obj).parameters : s) as Obj);
  if (reads.length !== 1) E.push("keyParts: needs exactly one readKey step");
  for (const st of reads) {
    if (truthy(st.existing)) E.push("keyParts: not with readKey.existing");
    if (st.from === "response") E.push('keyParts: not with readKey from "response"');
    if (isObj(st.reveal) && st.reveal.scope === "row") E.push('keyParts: not with readKey.reveal.scope "row"');
  }
  for (const k of ["oneKey", "regenerate", "apiMint", "apiSteps"]) {
    if (truthy(r[k])) E.push(`keyParts: not with ${k}`);
  }
  if (r.kind === "api") E.push('keyParts: not with kind "api"');
  if (chk) {
    for (const [where, t] of [["url", chk.url], ["body", chk.body], ["headers", JSON.stringify(chk.headers ?? "")]]) {
      if (uses(t)) E.push(`check.${where}: {part:id} may sit only in check.value`);
    }
    for (const m of pyStr(chk.value ?? "").matchAll(/\{part:([^}]*)\}/g)) {
      if (m[1] !== "id") E.push("check.value: only {part:id} (the secret part is {key})");
    }
  }
  return E;
}

/** revoke.unsupported: one short plain sentence for the person (no URL, no line break, no second sentence). */
export function unsupportedProblem(v: unknown): string | null {
  if (!isStr(v) || !v.trim()) return "a sentence (not empty)";
  if (v.length > 200) return "at most 200 characters";
  if (v !== v.trim() || /[\r\n\t]/.test(v)) return "one line, no leading or trailing space";
  if (/https?:|www\.|:\/\//i.test(v)) return "no URL";
  if (/[.!?]\s+\S/.test(v)) return "one sentence";
  return null;
}
/** A revoke that goes through several pages (engine 14, Playwright only): `rowOpen` is the control inside OUR row that opens
 * the key's own page or panel (text, textRe or selector), `after` the 1 to 4 single clicks made there in order, the last of
 * which confirms. Written as `{click: "Edit"}` (a label) or `{click: {text|textRe|selector}}`. Returns the problems. */
export const MULTI_HOP_MAX = 4;
export function hopTarget(v: unknown): { text?: string; textRe?: string; selector?: string } | null {
  if (isStr(v)) return { text: v };
  if (!isObj(v)) return null;
  const ks = Object.keys(v);
  if (ks.length !== 1 || !["text", "textRe", "selector"].includes(ks[0]) || !isStr(v[ks[0]])) return null;
  return { [ks[0]]: v[ks[0]] } as { text?: string; textRe?: string; selector?: string };
}
export function multiHopProblems(rv: Obj): string[] {
  const E: string[] = [];
  const one = (where: string, v: unknown) => {
    const t = hopTarget(v);
    if (!t) {
      E.push(`${where}: a label, or an object with exactly one of text, textRe or selector`);
      return;
    }
    if (t.text !== undefined && (!t.text.trim() || plen(t.text) > 80)) E.push(`${where}.text: 1 to 80 characters`);
    if (t.textRe !== undefined) {
      const prob = regexProblem(t.textRe);
      if (prob) E.push(`${where}.textRe: ${prob}`);
    }
    if (t.selector !== undefined) {
      const prob = rowSelectorProblem(t.selector);
      if (prob) E.push(`${where}.selector: ${prob}`);
    }
    for (const w of [t.text, t.textRe].filter(isStr)) {
      if (revokesMany(w)) {
        E.push(`${where}: '${w}' revokes or deletes more than one key; a revoke is one key's own row`);
      }
    }
  };
  const ro = rv.rowOpen;
  if (!isObj(ro)) E.push("revoke.rowOpen: an object with exactly one of text, textRe or selector");
  else {
    one("revoke.rowOpen", ro);
    // opening the key's page is never the delete itself: wording like that belongs in `after`
    for (const w of [ro.text, ro.textRe].filter(isStr)) {
      if (DESTRUCTIVE_RE.test(w)) E.push(`revoke.rowOpen: '${w}' is destructive wording; it only opens the key's page`);
    }
  }
  const af = rv.after;
  if (!Array.isArray(af) || af.length < 1 || af.length > MULTI_HOP_MAX) {
    E.push(`revoke.after: 1 to ${MULTI_HOP_MAX} clicks, the last one the confirm`);
  } else {
    af.forEach((st, i) => {
      if (!isObj(st) || Object.keys(st).join() !== "click") E.push(`revoke.after[${i}]: exactly {"click": ...}`);
      else one(`revoke.after[${i}].click`, st.click);
    });
  }
  for (
    const k of [
      "rowButton",
      "rowButtonSelector",
      "menuItem",
      "confirmButton",
      "confirmType",
      "mode",
      "confirmPageText",
      "inlineConfirm",
      "overlayConfirm",
      "expire",
      "goneStatus",
    ]
  ) {
    if (rv[k] !== undefined && rv[k] !== null) {
      E.push(`revoke.rowOpen: not with ${k} (the clicks of a multi-page revoke are rowOpen and after)`);
    }
  }
  return E;
}
export const EMAIL_VERIFY_KEYS = new Set(["method", "from", "note"]);
export const REVOKE_KEYS = new Set([
  "unsupported",
  "rowButton",
  "rowButtonSelector",
  "rowText",
  "menuItem",
  "confirmButton",
  "confirmType",
  "nativeConfirm",
  "openVia",
  "listSelector",
  "goneStatus",
  "inlineConfirm",
  "overlayConfirm",
  "expire",
  "mode",
  // engine 15, Playwright only: the delete is finished by an emailed link or code (src/core/recipe/email_confirm.ts)
  "emailConfirm",
  "confirmPageText",
  "rowOpen",
  "after",
  // engine 16, Playwright only: rowOpen opens a panel for our key (in the list or beside it); after is read inside it
  "panel",
  "note",
  // engine 15, Playwright only: the engine reads our row and picks the delete control itself (docs/recipes.md)
  "method",
  "words",
  "verify",
  "recorded",
  // one-slot revoke (on since 1.1.5): a one-slot site's row words; the finder uses them only after a live check (rowfind Known.slot)
  "slot",
  // since 1.1.8 (Kong Konnect): seconds the site takes to stop accepting a deleted key; the helper's proof check is asked
  // again for that long (nothing is pressed again; still 2xx at the end is still a failure)
  "checkLag",
]);
/** The revoke fields that name a control or a confirm shape: the recipe's own method. None goes with `method: "auto"`. */
export const REVOKE_NAMED_KEYS = [
  "rowButton",
  "rowButtonSelector",
  "menuItem",
  "confirmButton",
  "rowOpen",
  "after",
  "panel",
  "mode",
  "confirmPageText",
  "inlineConfirm",
  "overlayConfirm",
  "expire",
  "goneStatus",
  "listSelector",
];
/** What `revoke.recorded` may keep of a recording's delete, as documentation only: no engine reads it. */
export const REVOKE_RECORDED_KEYS = new Set([
  "rowButton",
  "rowButtonSelector",
  "menuItem",
  "confirmButton",
  "confirmType",
  "nativeConfirm",
  "note",
]);
export const VERIFY_ACTIONS = [
  "goto",
  "reload",
  "wait-list-drawn",
  "expect-absent",
  "expect-text",
  "expect-count-drops",
];

/** `revoke.verify`: how to check the key is gone, as the steps Muse verified its own delete by (the guide writes them:
 * keystand-internal tools/muse/verify.ts). A closed, ordered list of read-only steps, nothing is pressed:
 * {action: "goto", path} (a path only), {action: "reload"}, {action: "wait-list-drawn"},
 * {action: "expect-absent", text: "{label}"}, {action: "expect-text", text} (max 60 plain characters, {label} allowed),
 * {action: "expect-count-drops"}. At least one expect-* step. The engine counts it as proof only when our key was
 * looked for on a page loaded after the press: words alone (a toast) never are. */
export function verifyProblems(v: unknown): string[] {
  const E: string[] = [];
  if (!Array.isArray(v) || v.length < 1 || v.length > 8) return ["revoke.verify: a list of 1 to 8 steps"];
  let expects = 0;
  v.forEach((st, i) => {
    const p = `revoke.verify[${i}]`;
    if (!isObj(st) || !VERIFY_ACTIONS.includes(st.action as string)) {
      E.push(`${p}.action: one of ${VERIFY_ACTIONS.join(", ")}`);
      return;
    }
    const a = st.action as string;
    const allowed = a === "goto"
      ? ["action", "path"]
      : a === "expect-absent" || a === "expect-text"
      ? ["action", "text"]
      : ["action"];
    for (const k of Object.keys(st)) if (!allowed.includes(k)) E.push(`${p}.${k}: not a field of ${a}`);
    // a path only: no host, no query, no fragment
    if (a === "goto" && !(isStr(st.path) && /^\/[A-Za-z0-9_\-./]{0,119}$/.test(st.path) && !/\/\//.test(st.path))) {
      E.push(`${p}.path: a path on the keys page's host (starts with /, max 120, no host, query or fragment)`);
    }
    if (a === "expect-absent" && st.text !== undefined && st.text !== "{label}") {
      E.push(`${p}.text: only "{label}" (our key's name; the engine also looks for its mask and id)`);
    }
    if (
      a === "expect-text" &&
      !(isStr(st.text) && st.text.length >= 2 && st.text.length <= 60 &&
        /^[\p{L}\p{N} .,!?'’:()-]+$/u.test(st.text.replaceAll("{label}", "x")) && !/https?:|www\./i.test(st.text))
    ) E.push(`${p}.text: 2 to 60 plain characters the page shows ({label} allowed)`);
    if (a.startsWith("expect-")) expects++;
  });
  if (!E.length && !expects) E.push("revoke.verify: needs at least one expect-* step");
  return E;
}

/** `revoke.method: "auto"` (engine 15; decided 2026-12-19): the recipe names no control. Only closed, declarative
 * exceptions go with it: rowText, openVia, words, confirmType, nativeConfirm, verify, recorded, note. */
export function autoRevokeProblems(rv: Obj): string[] {
  const E: string[] = [];
  const has = (k: string) => rv[k] !== undefined && rv[k] !== null;
  if (rv.method !== "auto") return ['revoke.method: only "auto" (or leave it out)'];
  for (const k of REVOKE_NAMED_KEYS) {
    if (has(k)) E.push(`revoke.method auto: not with ${k} (one method per recipe: auto reads the row itself)`);
  }
  if (has("rowText")) {
    const prob = rowTextProblem(rv.rowText);
    if (prob) E.push(`revoke.rowText: ${prob}`);
  }
  if (has("words")) {
    const w = rv.words;
    if (
      !Array.isArray(w) || !w.length || w.length > 6 || !w.every((x) => isStr(x) && /^[\p{L}][\p{L} ]{1,29}$/u.test(x))
    ) {
      E.push("revoke.words: 1 to 6 delete words in the site's language, letters only (max 30 each)");
    } else {
      for (const x of w as string[]) {
        if (revokesMany(x)) E.push(`revoke.words: '${x}' revokes or deletes more than one key`);
        if (/regenerat|rotat|reset|\broll|renew/i.test(x)) {
          E.push(`revoke.words: '${x}' replaces a key, it does not delete one`);
        }
      }
    }
  }
  if (has("confirmType") && !(isStr(rv.confirmType) && CONFIRM_TYPE_RE.test(rv.confirmType))) {
    E.push('revoke.confirmType: "{label}", "{siteLabel}" or one word of letters (max 20)');
  }
  if (has("nativeConfirm") && !(isStr(rv.nativeConfirm) && rv.nativeConfirm.length <= 200)) {
    E.push("revoke.nativeConfirm: must be a string or null");
  }
  if (has("openVia")) {
    const prob = openViaProblem(rv.openVia);
    if (prob) E.push(prob);
  }
  if (has("verify")) E.push(...verifyProblems(rv.verify));
  if (has("recorded")) {
    const rec = rv.recorded;
    const okValue = (v: unknown) => isStr(v) && v.length <= 300 && !/https?:|:\/\//i.test(v);
    if (
      !isObj(rec) || Object.keys(rec).some((k) => !REVOKE_RECORDED_KEYS.has(k)) ||
      !Object.values(rec).every(okValue)
    ) {
      E.push(
        `revoke.recorded: what a recording pressed, as words (${
          [...REVOKE_RECORDED_KEYS].join(", ")
        }); documentation only`,
      );
    }
  }
  return E;
}
/** `create` (engine 12): how a one-key site's key is made for a rotation (revoke first, then create). */
export const CREATE_KEYS = new Set(["url", "nameSelector", "submit", "keySelector", "note"]);
/** `regenerate` (engine 14): a one-key site changed only by a Regenerate button. */
export const REGENERATE_KEYS = new Set(["url", "button", "confirm", "nativeConfirm", "keySelector", "note"]);
export const ACCOUNT_KEYS = new Set(["page", "url", "field", "note"]);
export const VERIFIED_KEYS = new Set(["level", "at", "notes"]);

// ---------- Python semantics helpers ----------
export const isObj = (x: unknown): x is Obj => !!x && typeof x === "object" && !Array.isArray(x);
export const isStr = (x: unknown): x is string => typeof x === "string";
export const isInt = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x);
export const plen = (s: string) => [...s].length; // Python len() counts code points

/** Python truthiness. */
export function truthy(x: unknown): boolean {
  if (x === null || x === undefined || x === false || x === 0 || x === "") return false;
  if (Array.isArray(x)) return x.length > 0;
  if (isObj(x)) return Object.keys(x).length > 0;
  return true;
}

/** Python str(x) for JSON values. */
export function pyStr(x: unknown): string {
  return typeof x === "string" ? x : pyRepr(x);
}

const sortedDiff = (o: Obj, allowed: Set<string>) =>
  Object.keys(o).filter((k) => !allowed.has(k)).sort(codePointCompare);
const sub = (re: RegExp, s: string) =>
  s.replace(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g"), "");

// ---------- the helper rules ----------
export function labelAlts(v: unknown): string[] {
  if (isStr(v)) return [v];
  if (Array.isArray(v)) return v.filter(isStr);
  return [];
}

export function labelProblem(v: unknown): string | null {
  if (isStr(v)) return null;
  if (Array.isArray(v) && v.length >= 1 && v.length <= 8 && v.every((x) => isStr(x) && plen(x) > 0 && plen(x) <= 80)) {
    return null;
  }
  return "must be a string or a list of 1-8 short strings";
}

// Escapes Python's re accepts; anything else after a backslash (\p, \e, \c...) fails there.
const PY_ESCAPES = new Set("abBdDfnrsStvwWZAxuUN0123456789".split(""));

export function regexProblem(input: unknown): string | null {
  if (!isStr(input) || !(plen(input) > 0 && plen(input) <= 100)) return "must be a regex of 1-100 characters";
  // a {scope:NAME} / {scope:NAME|Default} placeholder is filled by the helper with a plain escaped word pattern
  const src: string = input.replace(/\{scope:[a-z][a-z0-9_]{0,31}(?:\|[^{}|]{1,40})?\}/g, "x");
  if (/\(\?(?!:)/.test(src)) return "only (?:...) groups are allowed";
  if (/\\[1-9]|\\k</.test(src)) return "no backreferences";
  if (/(?<!\\)[{}]/.test(src)) return "no {} quantifiers";
  const stack: boolean[] = [];
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    if (c === "\\") {
      i += 2;
      continue;
    }
    if (c === "[") {
      const j = src.indexOf("]", i + 1);
      i = (j > 0 ? j : src.length) + 1;
      continue;
    }
    if (c === "(") stack.push(false);
    else if ("*+?".includes(c) && stack.length && !(c === "?" && i > 0 && src[i - 1] === "(")) {
      stack[stack.length - 1] = true;
    } else if (c === ")" && stack.length) {
      const inner = stack.pop()!;
      if (inner && i + 1 < src.length && "*+".includes(src[i + 1])) {
        return "a repeated group must not contain a quantifier (catastrophic backtracking)";
      }
      if (inner && stack.length) stack[stack.length - 1] = true;
    }
    i += 1;
  }
  // Python's re.compile: unknown letter escapes are errors there. Also require that the engine (JS) compiles it.
  for (const m of src.matchAll(/\\(.)/gs)) if (/[A-Za-z]/.test(m[1]) && !PY_ESCAPES.has(m[1])) return "doesn't compile";
  try {
    new RegExp(src, "i");
  } catch {
    return "doesn't compile";
  }
  return null;
}

export function safeLiteral(v: string): boolean {
  return plen(v) <= 64 && !v.includes("@") && !v.includes("://") && !KEY_RE.test(v);
}

export function envvarOk(v: unknown): boolean {
  return isStr(v) && pyMatch(ENVVAR_RE, v) && !ENV_DENY.has(v);
}

export function* strings(x: unknown, path = ""): Generator<[string, string]> {
  if (isStr(x)) yield [path, x];
  else if (isObj(x)) { for (const [k, v] of Object.entries(x)) yield* strings(v, path ? `${path}.${k}` : k); }
  else if (Array.isArray(x)) { for (let i = 0; i < x.length; i++) yield* strings(x[i], `${path}[${i}]`); }
}

/** null if sel is an acceptable checkPerms.scope: the CSS selector of the permission list (one element). */
export function permsScopeProblem(sel: unknown): string | null {
  if (!isStr(sel) || !(plen(sel) > 0 && plen(sel) <= 200)) return "a CSS selector of 1-200 characters";
  if ([EMAIL_RE, KEY_RE, UUID_RE, DIGITS_RE].some((x) => x.test(sel)) || sel.includes("://")) {
    return "no emails, keys, ids, long digit runs or URLs (it is shared)";
  }
  return null;
}

/** permsAllowed + the checkPerms step (engine 8): the permission checkboxes the extension ticks from `get --perm`.
 * permsAllowed lists the only labels it may tick; `perms` is what it ticks when get names none. v1 and v2 steps. */
export function permsAllowedRules(c: Ctx, steps: unknown[]): void {
  const { r, E } = c;
  const cp: number[] = [];
  let mintAt: number | null = null;
  steps.forEach((s, i) => {
    if (!isObj(s)) return;
    if (s.action === "checkPerms" || isStep(s, "checkPerms")) cp.push(i);
    if (mintAt === null && (s.mints === true || isStep(s, "mint"))) mintAt = i;
  });
  const pa = r.permsAllowed;
  if (pa !== undefined && pa !== null) {
    try {
      if (!(Array.isArray(pa) && pa.length && pa.every(isStr)) || new Set(pa).size !== pa.length) {
        throw new PermsError("must be a non-empty list without repeats");
      }
      checkPerms(pa);
      if (pa.some((x: string) => x.includes("*"))) throw new PermsError("exact checkbox labels, no *");
    } catch (x) {
      if (!(x instanceof PermsError)) throw x;
      E.push(`permsAllowed: ${x.message}`);
    }
    if (!cp.length) E.push("permsAllowed: only with a checkPerms step (the checkbox labels that step may tick)");
  }
  if (cp.length > 1) E.push(`steps: at most one checkPerms step (found ${cp.length})`);
  for (const i of cp) {
    if (pa === undefined || pa === null) {
      E.push(`steps[${i}]: checkPerms needs permsAllowed (the checkbox labels it may tick)`);
    }
    if (mintAt !== null && i > mintAt) E.push(`steps[${i}]: checkPerms must come before the mints step`);
  }
  if (cp.length && Array.isArray(pa)) {
    const pm = r.perms;
    if (pm === undefined || pm === null) {
      E.push("perms: a checkPerms recipe needs default perms (ticked when get names none)");
    } else if (Array.isArray(pm) && pm.some((x) => !pa.includes(x))) {
      E.push("perms: every default perm must be in permsAllowed");
    }
  }
}

/** Playwright-only selector syntax: not CSS, so document.querySelector throws on it and the step or row button matches
 * nothing (WeatherAPI's "button:has-text('Delete')" refused every revoke; found 2026-12-15). Use the step's `text`, or
 * a CSS attribute of the element itself. */
export function notCssProblem(sel: unknown): string | null {
  if (!isStr(sel)) return null;
  if (/:(has-text|text|text-is|text-matches|visible|nth-match)\(|:visible\b|>>|^(text|css|xpath)=/i.test(sel)) {
    return "Playwright-only syntax (:has-text, :text, :visible, >>) is not CSS and matches nothing in the page; use the step's text, or a CSS attribute";
  }
  return null;
}

export function rowSelectorProblem(sel: unknown): string | null {
  if (!isStr(sel) || !(plen(sel) > 0 && plen(sel) <= 100)) return "a CSS selector of 1-100 characters";
  const nc = notCssProblem(sel);
  if (nc) return nc;
  if (sel.split(":has(").length - 1 > 1) return "at most one :has( (keep it short; it runs inside one row)";
  if (sel.includes(",")) return "one selector, not a list (it must match exactly one element in the row)";
  if ([EMAIL_RE, KEY_RE, UUID_RE, DIGITS_RE].some((x) => x.test(sel)) || sel.includes("://")) {
    return "no emails, keys, ids, long digit runs or URLs (it is shared)";
  }
  if (/\[[^\]]*[*^$|~]?=\s*['"]?[^\]'"]{20,}/u.test(sel)) {
    return "attribute values must be short (no per-account values)";
  }
  return null;
}

export function rowTextProblem(t: unknown): string | null {
  if (!isStr(t) || !(plen(t) > 0 && plen(t) <= 120)) return "a string of 1-120 characters";
  // {label} once, and at most one {lastN}: a site that shows only a key's name (no mask) is found by that name,
  // which Keystand chose and which exactly one row must show (the revoke refuses on zero or several rows).
  if (t.split("{label}").length - 1 !== 1 || findAll(ROWTEXT_LAST_RE_G, t).length > 1) {
    return 'must contain {label} once and at most one {lastN} (N 3-8), e.g. "{label}({last3})" or "{label}"';
  }
  const rest = sub(ROWTEXT_LAST_RE_G, t.replace("{label}", ""));
  if (PLACEHOLDER_RE.test(rest)) return "only {label} and {lastN} are supported";
  if (!safeLiteral(rest)) return "the literal parts must be short, with no @, URLs or key-like text";
  return null;
}

export function renderRowText(tpl: unknown, label: string, key: string): string | null {
  if (!(isStr(tpl) && label && key) || rowTextProblem(tpl)) return null;
  const m = (tpl as string).match(/\{last([3-8])\}/);
  const out = (tpl as string).replace("{label}", label);
  return m ? out.replace(ROWTEXT_LAST_RE_G, key.trim().slice(-Number(m[1]))) : out;
}

// ---------- lint ----------
export interface Ctx {
  r: Obj;
  E: string[];
  W: string[];
  doms: string[];
}

export function needUrl(c: Ctx, path: string, v: unknown, required = true): void {
  if ((v === null || v === undefined) && !required) return;
  if (!isStr(v) || !urlOn(v, c.doms)) {
    c.E.push(`${path}: must be an https URL on ${c.doms.length ? pyRepr(c.doms) : "the recipe domains"}`);
  }
}

/** Everything lint_recipe checks before `steps` (unknown fields come from `topKeys`). */
export function lintHead(r: Obj, site: string | null, topKeys: Set<string>, required: string[]): Ctx {
  const c: Ctx = { r, E: [], W: [], doms: [] };
  const { E } = c;
  for (const k of sortedDiff(r, topKeys)) E.push(`unknown field '${k}'`);
  for (const k of required) if (!(k in r)) E.push(`missing '${k}'`);
  const s = r.site;
  if (!isStr(s) || !pyMatch(SITE_RE, s)) E.push("site: must match " + SITE_RE.source);
  else if (site !== null && s !== site) E.push(`site: '${s}' doesn't match the file name '${site}'`);
  let doms = r.domains;
  if (!(Array.isArray(doms) && doms.length && doms.every(isStr))) {
    E.push("domains: must be a non-empty list of hostnames");
    doms = [];
  }
  for (const d of doms) {
    if (!pyMatch(HOST_RE, d)) E.push(`domains: '${d}' is not a lowercase hostname`);
    else if (SHARED_HOSTS.has(d)) E.push(`domains: '${d}' is shared hosting; list the site's own subdomain`);
  }
  c.doms = doms;
  needUrl(c, "startUrl", r.startUrl);
  needUrl(c, "keysPage", r.keysPage, false);
  if ("envVar" in r && !envvarOk(r.envVar)) {
    E.push("envVar: must look like NAME_KEY / NAME_TOKEN / NAME_SECRET and not be a reserved name");
  }
  const al = r.envAliases;
  if (al !== undefined && al !== null) {
    if (!(Array.isArray(al) && al.length > 0 && al.length <= 8 && al.every(envvarOk))) {
      E.push("envAliases: must be a list of up to 8 names like NAME_KEY / NAME_TOKEN / NAME_SECRET");
    } else if (al.includes(r.envVar) || new Set(al).size !== al.length) {
      E.push("envAliases: repeats a name (or the envVar)");
    }
  }
  if ("apiMint" in r && r.apiMint !== API_MINT) E.push(`apiMint: must be "${API_MINT}"`);
  const pm = r.perms;
  if (pm !== undefined && pm !== null) {
    try {
      if (!(Array.isArray(pm) && pm.length) || new Set(pm).size !== pm.length) {
        throw new PermsError("must be a non-empty list without repeats");
      }
      checkPerms(pm);
    } catch (x) {
      if (!(x instanceof PermsError)) throw x;
      E.push(`perms: ${x.message}`);
    }
  }
  const lp = r.loginPatterns;
  if (
    lp !== undefined && lp !== null &&
    !(Array.isArray(lp) && lp.every((p) => isStr(p) && plen(p) > 0 && plen(p) <= 100))
  ) {
    E.push("loginPatterns: must be a list of short strings");
  }
  return c;
}

// Prompt-injection hardening (keystand-py's INVISIBLE_RE / fold_confusables / RISKY_UI_RE; docs/research/prompt-injection.md):
// zero-width/bidi characters and Cyrillic/Greek look-alikes would otherwise slip "De\u200blete" or "Rеvоkе" past the
// word lists. Kept here, not in patterns.ts, so the extension bundles (which include patterns.ts) don't change.
export const INVISIBLE_RE = /[\u00ad\u180e\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/u;
const INVISIBLE_RE_G = new RegExp(INVISIBLE_RE.source, "gu");
const CONFUSABLE_FROM = "аеорсухіјѕԁԛԝАВЕКМНОРСТХІЈЅαεορτυχνικΑΒΕΗΙΚΜΝΟΡΤΥΧΖ";
const CONFUSABLE_TO = "aeopcyxijsdqwABEKMHOPCTXIJSaeoptuxvikABEHIKMNOPTYXZ";
const CONFUSABLES = new Map([...CONFUSABLE_FROM].map((ch, i) => [ch, CONFUSABLE_TO[i]]));
const CONFUSABLE_RE_G = new RegExp(`[${CONFUSABLE_FROM}]`, "gu");

/** keystand-py's fold_confusables: drop invisible characters, then map look-alike letters to Latin. */
export function foldConfusables(s: string): string {
  return s.replace(INVISIBLE_RE_G, "").replace(CONFUSABLE_RE_G, (ch) => CONFUSABLES.get(ch)!);
}

// Python's `re.I` also matches U+0130 (İ) and U+0131 (ı) to "i" (JS's /iu doesn't); both are word characters
// either way, so mapping them to "i" before a JS test gives Python's verdict for the word-list patterns below.
const PY_I_RE_G = /[\u0130\u0131]/g;
const pyI = (s: string) => s.replace(PY_I_RE_G, "i");
// Python's \s for str patterns (JS's \s differs: it has U+FEFF, lacks U+001C-U+001F and U+0085).
const PY_S = "[\\t\\n\\v\\f\\r\\x1c-\\x1f \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000]";
const SEP = `(?:${PY_S}|[_-])?`;
// Areas a mint flow never needs to touch (word starts; selectors and labels).
export const RISKY_UI_RE = new RegExp(
  `(?:^|[^a-z])(?:danger|owner(?:ship)?|members?(?![\\p{L}\\p{N}_])|invite|billing|payment|webhook|` +
    `sign${SEP}out|log${SEP}out|delete${SEP}account|security${SEP}settings)`,
  "iu",
);

/** NO_EXPIRY_RE with Python's case folding (see pyI). */
export const noExpiry = (s: string) => NO_EXPIRY_RE.test(pyI(s));

// A CSS selector's element-state tests ([disabled], [aria-disabled], :disabled) read a control's state, they don't
// name an action: a created key is often shown in a disabled input. Only these exact forms are dropped before the
// destructive-word test; attribute values, classes and ids ([aria-label*=Delete], .disable-btn) are still checked.
const CSS_STATE_RE_G =
  /\[\s*(?:aria-)?disabled\s*(?:=\s*(?:"(?:true|false|disabled)?"|'(?:true|false|disabled)?'|true|false|disabled)\s*)?\]|:disabled(?![\w-])/giu;

/** The checks on the words a step clicks/types (shared by v1 and v2 steps). */
// An optional onboarding button that only skips ("Skip and send invites later"): the words after Skip name what is NOT
// done. Only the area words a skip label carries are let through; sign-out, ownership, security and the rest still refuse.
const SKIP_ONLY_RE = /^\s*(?:skip|later|not now|maybe later|dismiss|close|no,? thanks?)(?![\p{L}\p{N}])/iu;
const SKIP_AREA_RE_G = /invites?|members?|billing|payment|webhooks?/giu;
export const skipOnly = (t: string) => SKIP_ONLY_RE.test(pyI(foldConfusables(t)));

// SETTINGS_HUB (on since 1.1.5): a click/step label that is EXACTLY a combined settings
// hub ("Settings & Members", Typebot's only way to its account settings, which open on "My account") is no risky area by itself.
// Anything more (an invite, a member's row, billing) still refuses.
const SETTINGS_HUB_RE = /^\s*settings\s*(?:&|and)\s*members\s*$/iu;
const settingsHubOk = (folded: string) => SETTINGS_HUB_RE.test(folded) && navFlag("SETTINGS_HUB");
/** The same exception for lint v2's risk words (a step's aria/text words, never a selector): one rule in both lints. */
export const settingsHubLabel = (t: string) => settingsHubOk(pyI(foldConfusables(t)));

export function wordRules(
  c: Ctx,
  words: [string, string][],
  isSelector: (where: string) => boolean,
  skipOk = false,
): void {
  for (const [where, t] of words) {
    if (INVISIBLE_RE.test(t)) c.E.push(`${where}: contains invisible or direction-changing characters`);
    const folded = pyI(foldConfusables(t));
    if (DESTRUCTIVE_RE.test(isSelector(where) ? folded.replace(CSS_STATE_RE_G, " ") : folded)) {
      c.E.push(`${where}: destructive wording ('${t}') outside revoke`);
    } else if (
      !(!isSelector(where) && settingsHubOk(folded)) &&
      RISKY_UI_RE.test(skipOk && !isSelector(where) && skipOnly(t) ? folded.replace(SKIP_AREA_RE_G, " ") : folded)
    ) {
      c.E.push(
        `${where}: targets a risky area ('${t}': members, billing, webhooks, ownership, security, sign-out) outside revoke`,
      );
    }
    if (!isSelector(where) && noExpiry(t)) {
      c.W.push(`${where}: chooses '${t}'; prefer an expiry and a spend limit (a leaked agent key does less harm)`);
    }
  }
}

export function pickRule(c: Ctx, p: string, st: Obj): void {
  if (!("pick" in st)) return;
  const pk = st.pick;
  if (!(pk === "first" || pk === "last" || (isInt(pk) && pk >= 0 && pk <= 50))) {
    c.E.push(`${p}.pick: "first", "last" or an index 0-50`);
  } else if (!truthy(st.note)) {
    c.W.push(`${p}.pick: picks by position; add a note saying which option that is on the live site`);
  }
}

export function fillValueRules(c: Ctx, p: string, v: unknown): void {
  if (!isStr(v)) {
    c.E.push(`${p}.value: must be a string`);
    return;
  }
  if (!safeLiteral(sub(PLACEHOLDER_RE_G, sub(DATE_PLUS_RE_G, v)))) {
    c.E.push(`${p}.value: use {label}, {date}, {date+N} or a short literal (no @, URLs or key-like text)`);
  } else {
    for (const m of findAll(PLACEHOLDER_RE_G, v)) {
      // {code}: filled at run time by a keystand.gmailCode step earlier in the recipe (never typed by an agent)
      if (m[0] !== "{label}" && m[0] !== "{date}" && m[0] !== "{code}") {
        c.W.push(`${p}.value: unsupported placeholder ${m[0]}`);
      }
    }
    for (const m of findAll(DATE_PLUS_RE_G, v)) {
      const n = Number(m[1]);
      if (!(n >= 1 && n <= 3650)) c.E.push(`${p}.value: {date+N} needs 1 <= N <= 3650`);
    }
  }
}

// keystand.gmailCode (v1: gmailCode): the profile's own inbox is read for an emailed verification code or confirmation
// link (the step opens a Gmail search; the drive surface itself stays out of mail).
export function gmailCodeRules(c: Ctx, p: string, st: Obj): void {
  if ("from" in st && st.from !== null && (!isStr(st.from) || plen(st.from) > 120)) {
    c.E.push(`${p}.from: a sender fragment (string, 1-120 characters) or null`);
  }
  for (const [k, lo, hi] of [["since", 1, 120], ["u", 0, 9], ["timeout", 5000, 60000]] as const) {
    if (k in st && !(isInt(st[k]) && st[k] >= lo && st[k] <= hi)) c.E.push(`${p}.${k}: needs ${lo}-${hi}`);
  }
  if ("want" in st && st.want !== "code" && st.want !== "link") c.E.push(`${p}.want: "code" or "link"`);
  if ("hosts" in st) {
    const hs = st.hosts;
    if (!Array.isArray(hs) || !hs.length || hs.length > 8 || !hs.every((h) => isStr(h) && HOST_RE.test(h))) {
      c.E.push(`${p}.hosts: 1-8 hostnames the emailed link may be opened on`);
    } else if (st.want !== "link") {
      c.W.push(`${p}.hosts: only used with want: "link"`);
    }
  }
  c.W.push(
    `${p}: reads the profile's own inbox for an emailed code/link — that Chrome profile must be signed in to Gmail`,
  );
}

export function readKeyRules(c: Ctx, p: string, st: Obj): void {
  const frm = "from" in st ? st.from : "dom";
  if (frm !== "dom" && frm !== "response") c.E.push(`${p}.from: "dom" or "response"`);
  else if (frm === "response") {
    needUrl(c, `${p}.urlPrefix`, st.urlPrefix);
    if (isStr(st.urlPrefix) && !/^https:\/\/[^/]+\//.test(st.urlPrefix)) {
      c.E.push(`${p}.urlPrefix: include a path (https://host/...)`);
    }
    if (!truthy(st.prefix)) {
      c.W.push(`${p}: reading from a response without a key prefix takes the longest key-like string`);
    }
  } else if ("urlPrefix" in st) c.E.push(`${p}.urlPrefix: only with from: "response"`);
  // readKey.reveal (engine 7): one show/reveal/copy control, clicked inside the dialog the mint opened.
  if ("reveal" in st) {
    const rv = st.reveal;
    if (
      !isObj(rv) || !Object.keys(rv).length || Object.keys(rv).some((k) => !REVEAL_KEYS.has(k)) ||
      ("text" in rv) === ("selector" in rv)
    ) {
      c.E.push(`${p}.reveal: {"text": label} or {"selector": css} (one of them)`);
    } else if ("scope" in rv && rv.scope !== "row") {
      c.E.push(`${p}.reveal.scope: only "row" (the new key's row instead of its dialog)`);
    } else if ("text" in rv) {
      const prob = labelProblem(rv.text);
      if (prob) c.E.push(`${p}.reveal.text: ${prob}`);
      else if (
        labelAlts(rv.text).some((t) => {
          const f = foldConfusables(t);
          return DESTRUCTIVE_RE.test(f) || RISKY_UI_RE.test(f) || INVISIBLE_RE.test(t);
        })
      ) c.E.push(`${p}.reveal.text: only a show/reveal/copy control`);
    } else {
      const prob = rowSelectorProblem(rv.selector);
      if (prob) c.E.push(`${p}.reveal.selector: ${prob}`);
    }
  }
}

// Engine 10, click.capturePrompt: only on the mints click (its copy-fallback prompt's text is the key).
export function capturePromptRule(c: Ctx, p: string, v: unknown, isMint: boolean): void {
  if (v !== true) c.E.push(`${p}.capturePrompt: must be true (or absent)`);
  else if (!isMint) c.E.push(`${p}.capturePrompt: only on the mints click`);
}

// Engine 10, readKey.existing: the site's one existing key, read from the one element readKey's selector names or
// from the mint click's captured prompt; never with a response read or a reveal (both assume a new key).
// The mints click of such a recipe only shows or copies the key: a label that creates, regenerates or rolls one would
// replace the user's one key (Comet's "Generate new API key", Twelve Data's "Regenerate API key...").
export const EXISTING_MINT_BAD_RE =
  /\b(re-?)?generat|\bnew\b|\bcreate|\badd\b|\brotat|\broll|\breset|\brefresh|\breplace/i;
export function existingRule(
  c: Ctx,
  p: string,
  st: Obj,
  hasSelector: boolean,
  mintCaptures: boolean,
  mintWords: string[] = [],
): void {
  if (!("existing" in st)) return;
  if (st.existing !== true) return void c.E.push(`${p}.existing: must be true (or absent)`);
  if (mintWords.some((w) => EXISTING_MINT_BAD_RE.test(foldConfusables(w)))) {
    c.E.push(`${p}.existing: the mints click may only show or copy the existing key (no generate/new/create words)`);
  }
  if ((st.from ?? "dom") !== "dom" || "reveal" in st) c.E.push(`${p}.existing: not with from "response" or reveal`);
  if (!hasSelector && !mintCaptures) {
    c.E.push(`${p}.existing: needs a selector (the one element holding the key) or capturePrompt on the mints click`);
  }
}

export function mintOrderRules(
  c: Ctx,
  mints: number[],
  reads: number[],
  nSteps: number,
  isClick: (i: number) => boolean | null,
  isApi = false,
): void {
  if (isApi && !mints.length && !reads.length) return; // the mint is the apiSteps POST, not a browser click
  if (mints.length !== 1) c.E.push(`steps: exactly one click must be marked mints:true (found ${mints.length})`);
  if (reads.length !== 1) c.E.push(`steps: exactly one readKey step (found ${reads.length})`);
  else if (mints.length && reads[0] < mints[0]) c.E.push("steps: readKey must come after the mints step");
  if (reads.length) {
    for (let i = reads[0] + 1; i < nSteps; i++) {
      if (isClick(i) === false) c.W.push(`steps[${i}]: only clicks run after readKey; this step is ignored`);
    }
  }
}

// Engine 13, step.optional: a first-time setup step (a new account's "create an organization" or project page) that
// runs when its control is on the page and is skipped when it isn't. Only before the mint, never the mint itself.
export function optionalRule(c: Ctx, optionals: number[], mints: number[]): void {
  for (const i of optionals) {
    if (!mints.length || i > mints[0]) {
      c.E.push(`steps[${i}].optional: only steps before the mints click may be optional`);
    }
  }
}

// A step note that describes a new account's first-time screen (an onboarding panel, a welcome dialog, a default-region
// prompt) is a lesson a person reads and the engine ignores: it must also be a step, an `optional` one, or a recipe that
// worked on an old account fails on a fresh one (recipes must work from sign-up).
const FIRST_TIME_NOTE =
  /\b(onboarding|welcome (?:dialog|panel|modal|page|screen)|first[- ]time|new (?:account|organi[sz]ation|user)|set default region)\b/i;
export function firstTimeRule(c: Ctx, steps: unknown[], optionals: number[]): void {
  if (optionals.length) return;
  steps.forEach((st, i) => {
    if (isObj(st) && isStr(st.note) && FIRST_TIME_NOTE.test(st.note)) {
      c.W.push(
        `steps[${i}].note: describes first-time setup but no step is optional; add one (engine 13) so a new account works`,
      );
    }
  });
}

function lintStepsV1(c: Ctx): void {
  const { r, E } = c;
  let steps = r.steps;
  const isApi = r.kind === "api";
  if (!Array.isArray(steps) || (!steps.length && !isApi)) {
    // a kind: "api" recipe has no browser steps: its mint is the apiSteps POST the helper runs
    E.push("steps: must be a non-empty list");
    steps = [];
  }
  const mints: number[] = [], reads: number[] = [], optionals: number[] = [];
  steps.forEach((st: unknown, i: number) => {
    const p = `steps[${i}]`;
    if (isObj(st) && "optional" in st) {
      if (st.optional !== true) E.push(`${p}.optional: must be true (or absent)`);
      else if (st.mints === true) E.push(`${p}.optional: never on the mints click`);
      else optionals.push(i);
    }
    if (!isObj(st) || !isStr(st.action) || !Object.hasOwn(STEP_KEYS, st.action)) {
      E.push(`${p}: action must be one of ['checkPerms', 'click', 'fill', 'gmailCode', 'goto', 'readKey', 'select']`);
      return;
    }
    const act: string = st.action;
    for (const k of sortedDiff(st, STEP_KEYS[act])) E.push(`${p}: unknown field '${k}' for ${act}`);
    for (const k of ["selector", "prefix"]) {
      if (k in st && st[k] !== null && !isStr(st[k])) E.push(`${p}.${k}: must be a string or null`);
    }
    if (st.text !== undefined && st.text !== null) {
      const prob = labelProblem(st.text);
      if (prob) E.push(`${p}.text: ${prob}`);
    }
    if ("textRe" in st) {
      const prob = regexProblem(st.textRe);
      if (prob) E.push(`${p}.textRe: ${prob}`);
    }
    {
      const prob = notCssProblem(st.selector);
      if (prob) E.push(`${p}.selector: ${prob}`);
    }
    pickRule(c, p, st);
    if (act === "click") {
      if (!(truthy(st.text) || truthy(st.selector) || truthy(st.textRe))) {
        E.push(`${p}: click needs text, textRe or selector`);
      }
      if ("expect" in st && !(isStr(st.expect) && plen(st.expect) > 0 && plen(st.expect) <= 200)) {
        E.push(`${p}.expect: a CSS selector (1-200 characters)`);
      }
      if ("mints" in st) {
        if (st.mints !== true) E.push(`${p}.mints: must be true (or absent)`);
        else mints.push(i);
      }
      if ("capturePrompt" in st) capturePromptRule(c, p, st.capturePrompt, st.mints === true);
    } else if (act === "fill") {
      if (!isStr(st.selector) || !st.selector) E.push(`${p}: fill needs a selector`);
      fillValueRules(c, p, st.value);
    } else if (act === "select") {
      if (!isStr(st.selector) || !st.selector) E.push(`${p}: select needs a selector`);
      if (st.option !== undefined && st.option !== null) {
        const prob = labelProblem(st.option);
        if (prob) E.push(`${p}.option: ${prob}`);
      } else if (!("pick" in st)) E.push(`${p}: select needs an option or a pick`);
    } else if (act === "goto") {
      needUrl(c, `${p}.url`, st.url);
    } else if (act === "gmailCode") {
      gmailCodeRules(c, p, st);
    } else if (act === "checkPerms") {
      const prob = "scope" in st ? permsScopeProblem(st.scope) : null;
      if (prob) E.push(`${p}.scope: ${prob}`);
    } else if (act === "readKey") {
      reads.push(i);
      readKeyRules(c, p, st);
    }
    if (act === "click" || act === "fill" || act === "select") {
      const words: [string, string][] = [
        ...labelAlts(st.text).map((t): [string, string] => [`${p}.text`, t]),
        ...labelAlts(st.option).map((t): [string, string] => [`${p}.option`, t]),
        ...["selector", "textRe"].filter((k) => isStr(st[k])).map((k): [string, string] => [`${p}.${k}`, st[k]]),
      ];
      // only an optional (onboarding) click that just skips may carry an area word like "invites"
      wordRules(c, words, (w) => w.endsWith("selector"), act === "click" && st.optional === true);
      if (act === "fill" && isStr(st.value) && noExpiry(st.value)) {
        c.W.push(`${p}.value: '${st.value}' looks like no expiry / no limit`);
      }
    }
  });
  mintOrderRules(c, mints, reads, steps.length, (i) => isObj(steps[i]) ? steps[i].action === "click" : null, isApi);
  optionalRule(c, optionals, mints);
  firstTimeRule(c, steps, optionals);
  if (reads.length === 1 && mints.length === 1) {
    const rd = steps[reads[0]] as Obj, mt = steps[mints[0]] as Obj;
    const words = [...labelAlts(mt.text), ...["selector", "textRe"].filter((k) => isStr(mt[k])).map((k) => mt[k])];
    existingRule(c, `steps[${reads[0]}]`, rd, truthy(rd.selector), mt.capturePrompt === true, words);
  }
}

const API_STEP_KEYS = new Set(["action", "url", "body", "capture", "prefix", "note"]);

/** kind: "api" recipes: no browser, no extension job - the helper itself runs the declarative http steps
 *  (agent-auth signups like polar.sh). The steps stay data: urls on the recipe's own domains, {label} the
 *  only placeholder, and the last step's captured field is the key. */
export function apiStepsRules(c: Ctx): void {
  const { r, E } = c;
  if ("kind" in r && r.kind !== "api" && r.kind !== "browser") E.push("kind: must be 'api' or 'browser'");
  const isApi = r.kind === "api";
  const has = "apiSteps" in r;
  if (has && !isApi) {
    E.push("apiSteps: only a kind: 'api' recipe has apiSteps");
    return;
  }
  if (!isApi) return;
  const steps = r.apiSteps;
  if (!Array.isArray(steps) || !steps.length) {
    E.push("apiSteps: must be a non-empty list");
    return;
  }
  steps.forEach((st: unknown, i: number) => {
    const p = `apiSteps[${i}]`;
    if (!isObj(st)) {
      E.push(`${p}: must be an object`);
      return;
    }
    for (const k of sortedDiff(st, API_STEP_KEYS)) E.push(`${p}: unknown field '${k}'`);
    if (st.action !== undefined && st.action !== "post" && st.action !== "get") {
      E.push(`${p}.action: must be 'post' or 'get'`);
    }
    if ("prefix" in st && (!isStr(st.prefix) || !/^[A-Za-z0-9_]{1,12}$/.test(st.prefix))) {
      E.push(`${p}.prefix: 1-12 word characters, like a readKey prefix`);
    }
    const isPost = (st.action ?? "post") === "post";
    if (isPost && !("body" in st)) E.push(`${p}: post needs a body`);
    if ("body" in st) {
      if (!isPost) E.push(`${p}.body: only a post step has a body`);
      const b = st.body;
      if (typeof b === "string" && b.includes("{key}")) E.push(`${p}.body: {key} in a mint body would send the key`);
      if (b === null || (typeof b !== "string" && !isObj(b))) E.push(`${p}.body: must be a string or an object`);
    }
    // the same rule as a python twin, string for string: an api step may only ever talk to the recipe's own host
    if (!isStr(st.url) || !urlOn(st.url, c.doms)) E.push(`${p}.url: must be an https URL on the recipe domains`);
    const last = i === steps.length - 1;
    if ("capture" in st) {
      if (!isStr(st.capture) || !st.capture) E.push(`${p}.capture: must be a field name`);
      if (!last) E.push(`${p}.capture: only the last step captures the key`);
    } else if (last) E.push(`${p}: the last step needs capture (the field that holds the key)`);
  });
}

/** Everything lint_recipe checks after `steps`, then the PII walk over every string. */
export function lintTail(c: Ctx): void {
  const { r, E, W } = c;
  // Per-site record of what the site emails when a key is made: what Keystand has to fetch, and from whom.
  const stepGmail = (Array.isArray(r.steps) ? r.steps : []).some((s) =>
    isObj(s) && (s.action === "gmailCode" || isStep(s, "gmailCode"))
  );
  const ev = r.emailVerify;
  if (ev !== undefined && ev !== null) {
    if (!isObj(ev)) E.push("emailVerify: must be an object");
    else {
      for (const k of sortedDiff(ev, EMAIL_VERIFY_KEYS)) E.push(`emailVerify: unknown field '${k}'`);
      if (ev.method !== "code" && ev.method !== "link" && ev.method !== "none") {
        E.push(`emailVerify.method: "code", "link" or "none"`);
      }
      if ("from" in ev && ev.from !== null && (!isStr(ev.from) || plen(ev.from) > 120)) {
        E.push("emailVerify.from: a sender fragment or null");
      }
      if ((ev.method === "code" || ev.method === "link") && !stepGmail) {
        E.push(`emailVerify.method: "${ev.method}" but no gmailCode step runs`);
      }
      if (ev.method === "none" && stepGmail) E.push('emailVerify.method: "none" but a gmailCode step runs');
    }
  } else if (stepGmail) {
    W.push('a gmailCode step runs: add an emailVerify block ({method: "code"|"link", from, note})');
  }
  permsAllowedRules(c, Array.isArray(r.steps) ? r.steps : []);
  const chk = r.check;
  if (chk !== undefined && chk !== null) {
    if (!isObj(chk)) E.push("check: must be an object");
    else {
      for (const k of sortedDiff(chk, CHECK_KEYS)) E.push(`check: unknown field '${k}'`);
      if (!isStr(chk.url) || !checkUrlTemplateOk(chk.url, c.doms)) needUrl(c, "check.url", chk.url);
      // env refs: only the harmless names on CHECK_ENV_ALLOW (src/core/ceiling.ts), never a store's auth variable
      const envIn: [string, unknown][] = [["check.url", chk.url], ["check.value", chk.value], ["check.body", chk.body]];
      if (isObj(chk.headers)) {
        for (const [n, v] of Object.entries(chk.headers)) envIn.push([`check.headers.${n}`, v]);
      }
      for (const [where, v] of envIn) {
        const bad = isStr(v) ? disallowedEnvRefs(v) : [];
        if (bad.length) {
          E.push(
            `${where.slice(0, 80)}: env var ${bad.map((n) => "$" + n).join(", ")} isn't allowed ` +
              `(a check may name only ${[...CHECK_ENV_ALLOW].map((n) => "$" + n).join(", ")})`,
          );
        }
      }
      if (
        !pyStr("value" in chk ? chk.value : "Bearer {key}").includes("{key}") &&
        !pyStr(chk.body ?? "").includes("{key}")
      ) {
        // {key} may sit in the body instead of the header value: a token-exchange check posts the key
        E.push("check.value: must contain {key}");
      }
      const method = "method" in chk ? chk.method : "GET";
      if (method !== "GET" && method !== "POST") E.push("check.method: GET or POST");
      if ("body" in chk && (chk.method !== "POST" || !isStr(chk.body))) {
        E.push("check.body: a string, only with method POST");
      }
      for (const k of ["header", "value", "body"]) {
        for (const m of findAll(PLACEHOLDER_RE_G, pyStr(truthy(chk[k]) ? chk[k] : ""))) {
          if (m[0] !== "{key}" && m[0] !== "{profileEmail}" && !m[0].startsWith("{var:")) {
            W.push(`check.${k}: unsupported placeholder ${m[0]}`);
          }
        }
      }
      if (isStr(chk.url) && (chk.url.match(/^[a-z]+:\/\/[^/?#]*/i)?.[0] ?? chk.url).includes("{key}")) {
        E.push("check.url: {key} may sit in the path or query, never in the host");
      }
      const usedVars = new Set<string>();
      for (const t of [chk.url, chk.value, ...(isObj(chk.headers) ? Object.values(chk.headers) : [])]) {
        if (isStr(t)) { for (const m of t.matchAll(/\{var:([A-Za-z0-9]*)\}/g)) usedVars.add(m[1]); }
      }
      E.push(...checkVarsProblems(chk.vars, usedVars));
      // check.hint: a plain phrase for a person (how the recording saw the key work). Documentation only: nothing reads it.
      if (
        chk.hint !== undefined && chk.hint !== null &&
        !(isStr(chk.hint) && chk.hint.length <= 100 && !/[\n\r]/.test(chk.hint) && !/https?:|www\./i.test(chk.hint))
      ) E.push("check.hint: a plain phrase (max 100 characters, one line, no URL)");
      if ("headers" in chk) {
        E.push(...checkHeadersProblems(chk.headers, isStr(chk.header) ? chk.header : "Authorization"));
      }
      // check.rejectedIf: the fixed text a 2xx answer carries when the API refuses the key (Railway's GraphQL: 200 with
      // "Not Authorized"). Plain words, never a placeholder: nothing of the key goes in it.
      if (
        "rejectedIf" in chk &&
        !(isStr(chk.rejectedIf) && /^[A-Za-z][A-Za-z0-9 _.:'-]{2,59}$/.test(chk.rejectedIf))
      ) E.push("check.rejectedIf: plain text of 3-60 characters (letters, digits, spaces, _ . : ' -)");
    }
  }
  E.push(...keyPartsProblems(r));
  const rv = r.revoke;
  if (rv !== undefined && rv !== null) {
    if (!isObj(rv)) E.push("revoke: must be an object or null");
    else {
      for (const k of sortedDiff(rv, REVOKE_KEYS)) {
        E.push(`revoke: unknown field '${k}'` + (k === "confirm" ? " (use confirmButton)" : ""));
      }
      // a delete the site finishes by an emailed confirmation (decided 2026-12-19): its own rules, whatever the method
      if (rv.emailConfirm !== undefined && rv.emailConfirm !== null && !("unsupported" in rv)) {
        E.push(...emailConfirmProblems(rv.emailConfirm, r));
        if (isObj(rv.emailConfirm) && isStr(rv.emailConfirm.subjectRe)) {
          const prob = regexProblem(rv.emailConfirm.subjectRe);
          if (prob) E.push(`revoke.emailConfirm.subjectRe: ${prob}`);
        }
        if (!isObj(r.check)) {
          W.push(
            "revoke.emailConfirm: no check, so a delete whose mail never arrives can never be settled by `keystand check`",
          );
        }
      }
      // since 1.1.8 (Kong Konnect): the helper's proof check is asked again for that many seconds
      if (rv.checkLag !== undefined && rv.checkLag !== null) {
        const lag = rv.checkLag;
        if (typeof lag !== "number" || !Number.isInteger(lag) || lag < 30 || lag > 600) {
          E.push("revoke.checkLag: whole seconds, 30 to 600");
        } else if (!isObj(r.check)) E.push("revoke.checkLag: only with a check (it waits for the check to say 401)");
      }
      if ("unsupported" in rv) {
        // the site's keys cannot be deleted from here (WorkOS: only expired): the helper answers with this sentence and
        // never opens a browser, so nothing else of a revoke may be in the block
        const prob = unsupportedProblem(rv.unsupported);
        if (prob) E.push(`revoke.unsupported: ${prob}`);
        const others = Object.keys(rv).filter((k) => k !== "unsupported" && REVOKE_KEYS.has(k)).sort();
        if (others.length) E.push(`revoke.unsupported: stands alone, not with ${others.join(", ")}`);
        // a recipe that cannot delete its key never proves start to revoke: key (get + check) is its top level
        const lvl = isObj(r.verified) ? r.verified.level : null;
        if (lvl === "start-to-revoke" || lvl === "lifecycle") {
          E.push(
            "revoke.unsupported: verified.level can be at most key (a key that cannot be revoked never reaches " + lvl +
              ")",
          );
        }
      } else if (rv.method !== undefined && rv.method !== null) {
        E.push(...autoRevokeProblems(rv));
      } else {
        for (const k of ["words", "verify", "recorded"]) {
          if (rv[k] !== undefined && rv[k] !== null) E.push(`revoke.${k}: only with method auto`);
        }
        const sel = rv.rowButtonSelector;
        if (sel !== undefined && sel !== null) {
          const prob = rowSelectorProblem(sel);
          if (prob) E.push(`revoke.rowButtonSelector: ${prob}`);
        }
        const multiHop = rv.rowOpen !== undefined && rv.rowOpen !== null;
        if (multiHop) E.push(...multiHopProblems(rv));
        else if (rv.after !== undefined && rv.after !== null) E.push("revoke.after: only with revoke.rowOpen");
        if (rv.panel !== undefined && rv.panel !== null) {
          // engine 16, Playwright only: what rowOpen opened is a panel for our key; `after` is read inside it alone
          if (rv.panel !== true) E.push("revoke.panel: true (or leave it out)");
          else if (!multiHop) E.push("revoke.panel: only with revoke.rowOpen and after (the panel rowOpen opens)");
        }
        if (
          !multiHop && (sel === undefined || sel === null) && (!truthy(rv.rowButton) || labelProblem(rv.rowButton))
        ) {
          if (c.r.kind !== "api") {
            E.push("revoke.rowButton: required (a string or a list of strings) unless rowButtonSelector is given");
          }
          // a kind: "api" recipe has no dashboard row: its note explains how the credential dies
        } else if (rv.rowButton !== undefined && rv.rowButton !== null && labelProblem(rv.rowButton)) {
          E.push("revoke.rowButton: must be a string, a list of strings, or null");
        }
        if (rv.rowText !== undefined && rv.rowText !== null) {
          const prob = rowTextProblem(rv.rowText);
          if (prob) E.push(`revoke.rowText: ${prob}`);
        }
        for (const k of ["menuItem", "confirmButton"]) {
          if (rv[k] !== undefined && rv[k] !== null && labelProblem(rv[k])) {
            E.push(`revoke.${k}: must be a string, a list of strings, or null`);
          }
        }
        const ct = rv.confirmType;
        if (ct !== undefined && ct !== null && !(isStr(ct) && CONFIRM_TYPE_RE.test(ct))) {
          // the sentence stays word for word what the frozen Python lint says (tests/deno/engine7_test.ts compares them)
          E.push('revoke.confirmType: "{label}", "{siteLabel}" or one word of letters (max 20)');
        } else if (ct !== undefined && ct !== null && !truthy(rv.confirmButton)) {
          E.push("revoke.confirmType: needs a confirmButton (typed, then that button is clicked)");
        }
        if (rv.nativeConfirm !== undefined && rv.nativeConfirm !== null && !isStr(rv.nativeConfirm)) {
          E.push("revoke.nativeConfirm: must be a string or null");
        }
        if (rv.overlayConfirm !== undefined && rv.overlayConfirm !== null) {
          if (
            r.site !== "deepgram" || rv.overlayConfirm !==
              "Delete this API key? This will remove access for all apps and integrations that use this key." ||
            rv.confirmButton !== "Delete key" || rv.menuItem || rv.confirmType || rv.nativeConfirm || rv.inlineConfirm
          ) {
            E.push(
              "revoke.overlayConfirm: deepgram only, with its exact confirm sentence and confirmButton Delete key",
            );
          }
        }
        if (rv.inlineConfirm !== undefined && rv.inlineConfirm !== null) {
          if (rv.inlineConfirm !== true && rv.inlineConfirm !== false) E.push("revoke.inlineConfirm: true or false");
          else if (rv.inlineConfirm && (!rv.confirmButton || rv.menuItem || rv.confirmType || rv.nativeConfirm)) {
            E.push("revoke.inlineConfirm: goes with confirmButton alone (no menuItem, confirmType or nativeConfirm)");
          }
        }
        if (
          rv.goneStatus !== undefined && rv.goneStatus !== null &&
          !(isStr(rv.goneStatus) && /^(revoked|deleted|disabled)$/i.test(rv.goneStatus as string))
        ) {
          E.push("revoke.goneStatus: Revoked, Deleted or Disabled (what our row says once the site has ended the key)");
        }
        if (rv.expire !== undefined && rv.expire !== null) {
          const ex = rv.expire;
          if (
            !isObj(ex) || Object.keys(ex).join() !== "option" || !isStr(ex.option) || !ex.option.trim() ||
            (ex.option as string).length > 40
          ) {
            E.push('revoke.expire: { "option": "<the dropdown entry that ends the key at once, max 40>" }');
          }
          if (
            !truthy(rv.confirmButton) || rv.menuItem || rv.nativeConfirm || rv.inlineConfirm || rv.overlayConfirm ||
            rv.goneStatus || (rv.mode !== undefined && rv.mode !== null)
          ) {
            E.push(
              "revoke.expire: goes with rowButton and confirmButton (and confirmType) alone: no menuItem, nativeConfirm, inlineConfirm, overlayConfirm, goneStatus or mode",
            );
          }
          if (!isObj(r.check)) E.push("revoke.expire: needs a check (only the key answering 401 proves an expiry)");
        }
        if (
          rv.listSelector !== undefined && rv.listSelector !== null &&
          !(isStr(rv.listSelector) && rv.listSelector.length > 0 && rv.listSelector.length <= 120)
        ) {
          E.push("revoke.listSelector: a CSS selector for the keys list itself (max 120), or leave it out");
        }
        // one link, or up to 3 pressed in order (engine 16); navigation only, never delete-like wording
        if (rv.openVia !== undefined && rv.openVia !== null) {
          const prob = openViaProblem(rv.openVia);
          if (prob) E.push(prob);
        }
        // engine 12: the row's own link opens a page with one confirm button
        if (rv.mode !== undefined && rv.mode !== null) {
          if (rv.mode !== "page") E.push('revoke.mode: only "page" (or leave it out)');
          else {
            if (!truthy(rv.confirmButton)) {
              E.push("revoke.mode page: needs a confirmButton (the one button on the confirm page)");
            }
            for (const k of ["menuItem", "nativeConfirm", "confirmType", "rowButtonSelector"]) {
              if (rv[k] !== undefined && rv[k] !== null) {
                E.push(`revoke.mode page: no ${k} (the row's link is the control)`);
              }
            }
          }
        }
        if (rv.slot !== undefined && rv.slot !== null) {
          if (typeof rv.slot !== "string" || !/^[A-Za-z][A-Za-z ()-]{1,38}$/.test(rv.slot)) {
            E.push("revoke.slot: the row's fixed words (letters, spaces, brackets; at most 39)");
          } else if (rv.method === "auto" || !rv.rowButton) E.push("revoke.slot: only with a named rowButton");
        }
        if (rv.confirmPageText !== undefined && rv.confirmPageText !== null) {
          const prob = regexProblem(rv.confirmPageText);
          if (prob) E.push(`revoke.confirmPageText: ${prob}`);
          else if (rv.mode !== "page") E.push("revoke.confirmPageText: only with mode page");
        }
        for (const k of ["rowButton", "menuItem", "confirmButton", "nativeConfirm"]) {
          for (const alt of labelAlts(rv[k])) {
            for (const m of findAll(PLACEHOLDER_RE_G, alt)) W.push(`revoke.${k}: unsupported placeholder ${m[0]}`);
            if (k !== "nativeConfirm" && revokesMany(alt)) {
              E.push(`revoke.${k}: '${alt}' revokes or deletes more than one key; a revoke is one key's own row`);
            }
          }
        }
      }
    }
  }
  if ("labelFormat" in r && r.labelFormat !== "snake") {
    E.push('labelFormat: only "snake" (lowercase letters, digits and underscore)');
  }
  // engine 12: a one-key site rotates by revoking first, then creating (docs/recipes.md "one-key sites")
  if ("oneKey" in r && r.oneKey !== true) E.push("oneKey: must be true (or leave it out)");
  const cr = r.create;
  if (cr !== undefined && cr !== null) {
    if (!isObj(cr)) E.push("create: must be an object");
    else {
      for (const k of sortedDiff(cr, CREATE_KEYS)) E.push(`create: unknown field '${k}'`);
      needUrl(c, "create.url", cr.url);
      const prob = labelProblem(cr.submit);
      if (!truthy(cr.submit) || prob) E.push(`create.submit: ${prob || "required (the button that creates the key)"}`);
      for (const k of ["nameSelector", "keySelector"]) {
        if (cr[k] !== undefined && cr[k] !== null) {
          const sp = rowSelectorProblem(cr[k]);
          if (sp) E.push(`create.${k}: ${sp}`);
        }
      }
      wordRules(c, [
        ...labelAlts(cr.submit).map((t): [string, string] => ["create.submit", t]),
        ...["nameSelector", "keySelector"].filter((k) => isStr(cr[k])).map((
          k,
        ): [string, string] => [`create.${k}`, cr[k]]),
      ], (w) => w.endsWith("Selector"));
    }
  }
  // engine 14: a site with no delete, only a Regenerate button (docs/recipes.md "Regenerate-only sites")
  const rg = r.regenerate;
  if (rg !== undefined && rg !== null) {
    if (!isObj(rg)) E.push("regenerate: must be an object");
    else {
      for (const k of sortedDiff(rg, REGENERATE_KEYS)) E.push(`regenerate: unknown field '${k}'`);
      needUrl(c, "regenerate.url", rg.url, false);
      for (const k of ["button", "confirm"]) {
        if (k === "confirm" && (rg.confirm === undefined || rg.confirm === null)) continue;
        const prob = labelProblem(rg[k]);
        if (!truthy(rg[k]) || prob) E.push(`regenerate.${k}: ${prob || "required (the button's label)"}`);
      }
      if (rg.nativeConfirm !== undefined && rg.nativeConfirm !== null) {
        if (!isStr(rg.nativeConfirm) || plen(rg.nativeConfirm) < 4 || plen(rg.nativeConfirm) > 200) {
          E.push("regenerate.nativeConfirm: the prompt's text (4 to 200 characters)");
        } else if (truthy(rg.confirm)) E.push("regenerate.nativeConfirm: not with confirm (one or the other)");
      }
      if (rg.keySelector !== undefined && rg.keySelector !== null) {
        const sp = rowSelectorProblem(rg.keySelector);
        if (sp) E.push(`regenerate.keySelector: ${sp}`);
      }
    }
    if (r.oneKey !== true) E.push("regenerate: only with oneKey: true");
    if (isObj(cr)) E.push("regenerate: not with create (a site has one way to change its key)");
    if (isObj(rv)) E.push("regenerate: not with a revoke block (a regenerate-only site has no delete)");
  } else if (r.oneKey === true) {
    if (!isObj(cr)) E.push("oneKey: needs a create block (how the key is made after the old one is revoked)");
    if (!isObj(rv)) E.push("oneKey: needs a revoke block (the old key is revoked first)");
  } else if (isObj(cr)) {
    E.push("create: only with oneKey: true");
  }
  const acc = r.account;
  if (acc !== undefined && acc !== null) {
    if (!isObj(acc)) E.push("account: must be an object");
    else {
      for (const k of sortedDiff(acc, ACCOUNT_KEYS)) E.push(`account: unknown field '${k}'`);
      needUrl(c, "account.page", acc.page, false);
      needUrl(c, "account.url", acc.url, false);
    }
  }
  const lc = r.loginCookie;
  if (lc !== undefined && lc !== null && !(isStr(lc) && pyMatch(COOKIE_NAME_RE, lc))) {
    E.push("loginCookie: a cookie name (letters, digits, _ . -; up to 64)");
  }
  const rp = r.reauthPatterns;
  if (
    rp !== undefined && rp !== null &&
    !(Array.isArray(rp) && rp.length <= 10 && rp.every((x) => isStr(x) && plen(x) > 0 && plen(x) <= 100))
  ) {
    E.push("reauthPatterns: a list of up to 10 short strings (URL parts or page text)");
  }
  const si = r.signIn;
  if (si !== undefined && si !== null) {
    if (!isObj(si)) E.push("signIn: must be an object");
    else {
      for (const k of sortedDiff(si, SIGNIN_KEYS)) E.push(`signIn: unknown field '${k}'`);
      if (!("sso" in si) && !("emailCode" in si)) E.push("signIn: needs sso or emailCode");
      const sso = si.sso;
      if (
        "sso" in si &&
        !(Array.isArray(sso) && sso.length > 0 && sso.length <= 3 && new Set(sso.map(String)).size === sso.length &&
          sso.every((x) => isStr(x) && SIGNIN_SSO.includes(x)))
      ) {
        E.push("signIn.sso: a list of providers from github, google, microsoft (no repeats)");
      }
      const ec = si.emailCode;
      if (
        "emailCode" in si &&
        !(isObj(ec) && !sortedDiff(ec, SIGNIN_EMAIL_KEYS).length && isStr(ec.from) && plen(ec.from) > 0 &&
          plen(ec.from) <= 120 && (!("since" in ec) || (isInt(ec.since) && ec.since >= 1 && ec.since <= 60)))
      ) {
        E.push("signIn.emailCode: {from: a sender fragment (1-120 characters), since: 1-60 minutes (optional)}");
      }
    }
  }
  const ex = r.expiry;
  if (ex !== undefined && ex !== null) {
    if (!isObj(ex) || sortedDiff(ex, EXPIRY_KEYS).length || !(isInt(ex.days) && ex.days >= 1 && ex.days <= 3650)) {
      E.push("expiry: {days: 1-3650} (how long a key made by this recipe lasts)");
    }
  }
  if ("learnedBy" in r && !LEARNED_BY.includes(r.learnedBy)) E.push(`learnedBy: one of ${pyTuple(LEARNED_BY)}`);
  if ("verified" in r) {
    const ver = r.verified;
    if (!isObj(ver) || !LEVELS.includes(ver.level)) E.push(`verified.level: one of ${pyTuple(LEVELS)}`);
    else {
      for (const k of sortedDiff(ver, VERIFIED_KEYS)) E.push(`verified: unknown field '${k}'`);
      if (ver.level === "docs-only") W.push("verified.level is docs-only: never replayed; won't ship in the feed");
    }
  }
  const docs = r.docs;
  if (
    docs !== undefined && docs !== null &&
    !(Array.isArray(docs) && docs.every((d) => isStr(d) && d.startsWith("https://")))
  ) {
    E.push("docs: must be a list of https URLs");
  }
  for (const [path, v] of strings(r)) {
    const scan = path.startsWith("docs") ? v.replace(UUID_RE_G, "") : v;
    if (EMAIL_RE.test(scan)) E.push(`${path}: contains an email address`);
    if (UUID_RE.test(scan)) E.push(`${path}: contains a UUID`);
    else if (KEY_RE.test(scan)) E.push(`${path}: contains a key-like string`);
    if (DIGITS_RE.test(scan)) E.push(`${path}: contains a long digit run`);
  }
}

export const REQUIRED_V1 = ["site", "envVar", "startUrl", "steps", "domains", "learnedBy", "verified"];

/** (errors, warnings) for one v1 recipe. `site` is the file's stem, if any. */
export function lintV1(r: unknown, site: string | null = null): LintResult {
  if (!isObj(r)) return [["recipe is not a JSON object"], []];
  const c = lintHead(r, site, TOP_KEYS, REQUIRED_V1);
  lintStepsV1(c);
  apiStepsRules(c);
  lintTail(c);
  return [c.E, c.W];
}

/** The env var names a recipe claims (envVar + envAliases), for the library-wide uniqueness check. */
export function claimedVars(r: unknown): string[] {
  if (!isObj(r)) return [];
  const names = [r.envVar, ...(Array.isArray(r.envAliases) ? r.envAliases : [])];
  // a two-part key's id variable is the recipe's too (keyParts, src/core/recipe/parts.ts)
  const idVar = Array.isArray(r.keyParts) && isObj(r.keyParts[0]) ? r.keyParts[0].envVar : null;
  return [...names, idVar].filter(isStr);
}
