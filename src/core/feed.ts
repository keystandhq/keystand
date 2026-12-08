// The signed recipe feed (verify_bundle()/version_ok() in keystand-py, extension/bundled.js): an
// Ed25519 signature (WebCrypto) over the exact bytes of recipes.json under a pinned key, then every
// recipe's hash. Pure (WebCrypto only): bundled into the extension too.
import { recipeHash } from "./pyjson.ts";
import { DATE_PLUS_RE_G } from "./patterns.ts";
import { isObj, type Obj, pyStr, truthy } from "./recipe/lint_v1.ts";

/** {keyId: base64 raw public key}. "UNSET" = placeholder: with no real key listed the feed is disabled (same as the Python build). */
export const TRUSTED_KEYS: Record<string, string> = {
  UNSET: "",
  // keystand-main-1 — the feed signing key (tools/feed_publish.ts --keygen; seed in
  // ~/.keystand/feed-signing.private.json, never committed; fingerprint
  // sha256:894a:62aa:370d:1ec3:a0c4:54cc:59eb:32f9). Rotate: keygen a new id, list both here, in the
  // keyrack script and extension/bundled.js, publish feeds signed by both, then drop the old id.
  "keystand-main-1": "9C0uEoevqa6dHpbR2VmkhZmt/tQYGWPX73sMlzkJ8zk=",
};
export const FEED_FORMAT = 1;
export const FEED_MIN_ENGINE = 2;
export const SHIP_LEVELS = ["canary", "minted", "lifecycle"];
export const FEED_URL = "https://indraneelk.github.io/keystand-recipes/v1/recipes.json";

export class FeedError extends Error {}

export function trustedKeys(keys?: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(keys ?? TRUSTED_KEYS).filter(([k, v]) => k !== "UNSET" && v));
}

export const feedEnabled = (keys?: Record<string, string>) => Object.keys(trustedKeys(keys)).length > 0;

/** Python base64.b64decode(s, validate=True): standard alphabet, correct padding, nothing else. */
export function b64decodeStrict(s: unknown): Uint8Array {
  if (typeof s !== "string" || s.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) {
    throw new FeedError("bad base64");
  }
  const bin = atob(s);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export async function ed25519Verify(pub: Uint8Array, msg: Uint8Array, sig: Uint8Array): Promise<boolean> {
  try {
    const k = await crypto.subtle.importKey("raw", pub as BufferSource, { name: "Ed25519" }, false, ["verify"]);
    return await crypto.subtle.verify("Ed25519", k, sig as BufferSource, msg as BufferSource);
  } catch {
    return false;
  }
}

/** The parsed bundle if a listed signature verifies under a pinned key and every recipe matches its hash. */
export async function verifyBundle(
  data: Uint8Array,
  sig: string | Uint8Array,
  trusted?: Record<string, string>,
): Promise<Obj> {
  const keys = trustedKeys(trusted);
  if (!Object.keys(keys).length) throw new FeedError("no trusted feed key configured (feed disabled)");
  let sigs: unknown;
  try {
    sigs = JSON.parse(typeof sig === "string" ? sig : new TextDecoder().decode(sig)).sigs;
    if (sigs === undefined) throw new Error();
  } catch {
    throw new FeedError("signature file is malformed");
  }
  let ok = false;
  for (const s of Array.isArray(sigs) ? sigs : []) {
    if (!isObj(s) || s.alg !== "Ed25519" || !Object.hasOwn(keys, s.keyId)) continue;
    let pub: Uint8Array, raw: Uint8Array;
    try {
      pub = b64decodeStrict(keys[s.keyId]);
      raw = b64decodeStrict(s.sig ?? "");
    } catch {
      continue;
    }
    if (await ed25519Verify(pub, data, raw)) {
      ok = true;
      break;
    }
  }
  if (!ok) throw new FeedError("no valid signature from a trusted key");
  let b: unknown;
  try {
    b = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data));
  } catch {
    throw new FeedError("bundle is not JSON");
  }
  if (!isObj(b) || b.format !== FEED_FORMAT || !Number.isInteger(b.version) || !isObj(b.recipes)) {
    throw new FeedError("unknown bundle format");
  }
  for (const [site, e] of Object.entries(b.recipes as Obj)) {
    if (!isObj(e) || !isObj(e.recipe) || e.recipe.site !== site) throw new FeedError(`bad entry for ${site}`);
    if (await recipeHash(e.recipe) !== e.hash) throw new FeedError(`hash mismatch for ${site}`);
  }
  return b;
}

/** Anti-rollback: never accept a feed older than the last good one. */
export function versionOk(v: number, last: number | null | undefined): boolean {
  return last === null || last === undefined || Number(v) >= Number(last);
}

const steps = (r: Obj): Obj[] => (Array.isArray(r.steps) ? r.steps : []).filter(isObj);
const revoke = (r: Obj): Obj => (isObj(r.revoke) ? r.revoke : {});
const check = (r: Obj): Obj => (isObj(r.check) ? r.check : {});

/** ENGINE_FEATURES in keystand-py: which engine a v1 recipe needs. */
export const ENGINE_FEATURES: [number, string, (r: Obj) => boolean][] = [
  [2, "domains guard", (r) => truthy(r.domains)],
  [2, "revoke.menuItem", (r) => truthy(revoke(r).menuItem)],
  [2, "revoke.confirmButton", (r) => truthy(revoke(r).confirmButton)],
  [2, "check.method/body", (r) => ("method" in check(r) ? check(r).method : "GET") !== "GET" || "body" in check(r)],
  [3, "readKey.from response", (r) => steps(r).some((s) => s.from === "response")],
  [3, "label lists / textRe", (r) =>
    steps(r).some((s) => Array.isArray(s.text) || "textRe" in s) ||
    ["rowButton", "menuItem", "confirmButton"].some((k) => Array.isArray(revoke(r)[k]))],
  [3, "pick", (r) => steps(r).some((s) => "pick" in s)],
  [3, "click.expect", (r) => steps(r).some((s) => "expect" in s)],
  [3, "select action", (r) => steps(r).some((s) => s.action === "select")],
  [
    3,
    "{date+N}",
    (r) => steps(r).some((s) => new RegExp(DATE_PLUS_RE_G.source).test(pyStr(truthy(s.value) ? s.value : ""))),
  ],
  [
    4,
    "revoke.rowButtonSelector",
    (r) => revoke(r).rowButtonSelector !== undefined && revoke(r).rowButtonSelector !== null,
  ],
  [4, "revoke.rowText", (r) => revoke(r).rowText !== undefined && revoke(r).rowText !== null],
  // Engine 7: typed confirmations and the reveal click (an older engine would ignore them and fail later).
  [7, "revoke.confirmType", (r) => revoke(r).confirmType !== undefined && revoke(r).confirmType !== null],
  // Engine 8: permission checkboxes from `get --perm` (gated on the recipe field too: v2 steps are flattened).
  [8, "checkPerms", (r) => "permsAllowed" in r || steps(r).some((s) => s.action === "checkPerms")],
  // Engine 9: readKey.reveal (dialog or row-scoped) is handled; engine 8 silently drops it. v1 field or v2 parameter.
  [
    9,
    "readKey.reveal",
    (r) => steps(r).some((s) => "reveal" in s || (isObj(s.parameters) && "reveal" in s.parameters)),
  ],
];

export function recipeMinEngine(r: Obj): number {
  return Math.max(1, ...ENGINE_FEATURES.filter(([, , t]) => t(r ?? {})).map(([e]) => e));
}

/** Drop free-text fields (note, notes, docs) before shipping a recipe. */
export function stripFreeText(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(stripFreeText);
  if (isObj(x)) {
    return Object.fromEntries(
      Object.entries(x).filter(([k]) => !["note", "notes", "docs"].includes(k)).map(([k, v]) => [k, stripFreeText(v)]),
    );
  }
  return x;
}
