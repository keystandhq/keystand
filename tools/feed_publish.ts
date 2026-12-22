// Build and sign the recipe feed in one dependency-free step: lint recipes/*.json, keep SHIP_LEVELS, strip free
// text, serialize to the exact feed bytes (json.dumps(sort_keys=True, indent=1, ensure_ascii=False) + "\n", the
// format the Python bundler wrote; proven byte-identical before it was removed), sign with Ed25519 over those bytes and
// write <out>/v1/recipes.json + .sig: the path under FEED_URL. The shipped verifiers (verifyBundle() in
// src/core/feed.ts and extension/bundled.js) accept the result unchanged; publish is a copy into the keystand-recipes
// Pages repo. `keystand recipe bundle` writes the same bytes unsigned; tools/sign_bundle.ts signs and verifies them.
// Zero third-party dependencies: Ed25519 is Deno WebCrypto, the same API the verifiers use.
//
//   deno task feed --keygen [--key-id keystand-main-1]
//       One-time: write the signing key to ~/.keystand/ (an unmoved ~/.keyrack is used instead):
//       feed-signing.private.json (0600; the seed is never printed or logged) and feed-signing.public.json, and print
//       the public key for TRUSTED_KEYS (src/core/feed.ts, extension/bundled.js). The seed as "keyId:<base64>" is the
//       KEYSTAND_FEED_SIGNING_KEY value tools/sign_bundle.ts takes, so CI and this tool can share a key.
//
//   deno task feed [--out dist] [--version 202612051030] [--commit sha] [--include-drafts]
//       [--key-file ~/.keystand/feed-signing.private.json] [--block site[:reason]]... [--blocklist FILE]
//       Build, sign, self-verify (src/core/feed.ts verifyBundle: signature + every recipe hash) and
//       write <out>/v1/recipes.json(.sig). The signing key is --key-file, else KEYSTAND_FEED_SIGNING_KEY (then
//       KEYRACK_/KEYGAL_) ("keyId:<seed>[,...]", one signature each: rotation signs with old and new), else
//       ~/.keystand/feed-signing.private.json. --version pins the feed version (default: now, UTC) and --commit the
//       commit recorded in it (default "unknown"); CI passes both (the HEAD commit and its time) for a reproducible
//       build.
//       The signed block list (src/core/blocklist.ts, the kill-switch; runbook in docs/release.md): the tracked
//       release/blocklist.json (a JSON array of {site, recipe?, domain?, reason, since}; --blocklist FILE instead)
//       plus each --block site[:reason] (reason default "other", since = today, UTC). When either is given the bundle
//       carries `blocklist` (an empty array lifts every block); with neither it carries none and installed helpers
//       keep the list they have. A recipe the list blocks is left out of the bundle, and the build refuses a bundle
//       that would ship a recipe its own list blocks.
import * as fs from "../src/core/fs.ts";
import { basename, dirname, join, resolve } from "../src/core/path.ts";
import {
  b64decodeStrict,
  FEED_MIN_ENGINE,
  FeedError,
  publishGate,
  SHIP_LEVELS,
  stripFreeText,
  verifyBundle,
} from "../src/core/feed.ts";
import { isObj, type Obj } from "../src/core/recipe/lint_v1.ts";
import { parseTerms, type SignUpTerms } from "../src/core/recipe/phases.ts";
import { ENGINE } from "../src/core/resolve.ts";
import { lintFiles } from "../src/core/recipe/lint_files.ts";
import { dumps, recipeHash, sha256Hex } from "../src/core/pyjson.ts";
import { parseRelease, type Release } from "../src/core/update.ts";
import {
  BLOCK_REASONS,
  type BlockEntry,
  matchBlock,
  parseBlockEntry,
  parseBlocklist,
  selfBlocked,
} from "../src/core/blocklist.ts";

export const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
export const DEFAULT_KEY_ID = "keystand-main-1";
const enc = new TextEncoder();
// RFC 8410 Ed25519 PKCS#8 prefix: the 48-byte DER is these 16 bytes followed by the 32-byte seed.
const PKCS8_PREFIX = Uint8Array.from(
  Array.from({ length: 16 }, (_, i) => parseInt("302e020100300506032b657004220420".slice(i * 2, i * 2 + 2), 16)),
);

export interface FeedKey {
  keyId: string;
  seed: Uint8Array;
  publicB64: string;
}

export function b64encode(b: Uint8Array): string {
  let s = "";
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
  return btoa(s);
}

function b64urlDecode(s: string): Uint8Array {
  return b64decodeStrict(s.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (s.length % 4)) % 4));
}

/** "sha256:hhhh:hhhh:…" over the raw 32-byte public key: short, comparable by eye. */
export async function fingerprint(publicB64: string): Promise<string> {
  const hex = await sha256Hex(b64decodeStrict(publicB64));
  return "sha256:" + hex.slice(0, 32).match(/.{4}/g)!.join(":");
}

async function importPriv(seed: Uint8Array, extractable: boolean): Promise<CryptoKey> {
  const pkcs8 = new Uint8Array(48);
  pkcs8.set(PKCS8_PREFIX);
  pkcs8.set(seed, 16);
  return await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, extractable, ["sign"]);
}

/** The raw public key for a seed (WebCrypto only hands it out through the JWK export). */
export async function publicB64FromSeed(seed: Uint8Array): Promise<string> {
  const j = await crypto.subtle.exportKey("jwk", await importPriv(seed, true)) as JsonWebKey;
  return b64encode(b64urlDecode(j.x ?? ""));
}

function defaultKeyFile(): string {
  const home = Deno.env.get("HOME");
  if (!home) throw new FeedError("no HOME in the environment; pass --key-file");
  // ~/.keystand (after the rename); a not-yet-moved ~/.keyrack still works.
  for (const d of [".keystand", ".keyrack"]) {
    try {
      Deno.statSync(`${home}/${d}`);
      return `${home}/${d}/feed-signing.private.json`;
    } catch { /* next */ }
  }
  return `${home}/.keystand/feed-signing.private.json`;
}

/** ~/.keystand/feed-signing.private.json + .public.json: a fresh Ed25519 keypair. The seed is never printed. */
export async function keygen(o: {
  keyId: string;
  privatePath: string;
  publicPath: string;
}): Promise<{ keyId: string; publicB64: string; fingerprint: string }> {
  if (await fs.exists(o.privatePath)) {
    throw new FeedError(`${o.privatePath} exists; refusing to overwrite (delete it first if you really mean it)`);
  }
  const kp = await crypto.subtle.generateKey({ name: "Ed25519" }, true, ["sign", "verify"]) as CryptoKeyPair;
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey("pkcs8", kp.privateKey));
  const publicB64 = b64encode(new Uint8Array(await crypto.subtle.exportKey("raw", kp.publicKey)));
  const seed = b64encode(pkcs8.slice(pkcs8.length - 32));
  const created = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const fp = await fingerprint(publicB64);
  await fs.mkdirp(dirname(o.privatePath), 0o700);
  await fs.writeAtomic0600(
    o.privatePath,
    dumps({ format: 1, keyId: o.keyId, alg: "Ed25519", seed, public: publicB64, created }, { indent: 1 }) + "\n",
  );
  await fs.writeText(
    o.publicPath,
    dumps({ format: 1, keyId: o.keyId, alg: "Ed25519", public: publicB64, fingerprint: fp, created }, { indent: 1 }) +
      "\n",
  );
  return { keyId: o.keyId, publicB64, fingerprint: fp };
}

/** The private key file (format 1): seed + its public half, both 32 raw bytes, never printed. */
export async function loadKeyFile(path: string): Promise<FeedKey> {
  let j: unknown;
  try {
    j = JSON.parse(await fs.readText(path));
  } catch {
    throw new FeedError(`${path} is not readable JSON`);
  }
  if (!isObj(j) || j.alg !== "Ed25519") throw new FeedError(`${path} is not a feed-signing private key file`);
  if (typeof j.keyId !== "string" || typeof j.seed !== "string" || typeof j.public !== "string") {
    throw new FeedError(`${path} is missing keyId/seed/public`);
  }
  const seed = b64decodeStrict(j.seed), pub = b64decodeStrict(j.public);
  if (seed.length !== 32 || pub.length !== 32) throw new FeedError(`${path}: seed and public must be 32 raw bytes`);
  return { keyId: j.keyId, seed, publicB64: b64encode(pub) };
}

/** KEYSTAND_FEED_SIGNING_KEY (then KEYRACK_/KEYGAL_), or the first set of `names`: one FeedKey per "keyId:<seed>",
 * rotation order kept; [] if unset. tools/release_sign.ts reads KEYSTAND_RELEASE_SIGNING_KEY through it. */
export async function signingKeysFromEnv(
  names = ["KEYSTAND_FEED_SIGNING_KEY", "KEYRACK_FEED_SIGNING_KEY", "KEYGAL_FEED_SIGNING_KEY"],
): Promise<FeedKey[]> {
  const name = names[0];
  const env = (names.map((n) => Deno.env.get(n)).find((v) => v) || "").trim();
  const out: FeedKey[] = [];
  for (const part of env.replaceAll("\n", ",").split(",").map((p) => p.trim()).filter(Boolean)) {
    const i = part.indexOf(":");
    const keyId = i < 0 ? "" : part.slice(0, i);
    let seed: Uint8Array;
    try {
      seed = b64decodeStrict(part.slice(i + 1));
    } catch {
      throw new FeedError(`${name} must be keyId:<base64 32-byte seed>[,…]`);
    }
    if (!keyId || seed.length !== 32) {
      throw new FeedError(`${name} must be keyId:<base64 32-byte seed>[,…]`);
    }
    out.push({ keyId, seed, publicB64: await publicB64FromSeed(seed) });
  }
  return out;
}

/** --key-file, else KEYSTAND_FEED_SIGNING_KEY (then KEYRACK_/KEYGAL_), else ~/.keystand/feed-signing.private.json. */
export async function signingKeys(keyFile?: string): Promise<FeedKey[]> {
  if (keyFile) return [await loadKeyFile(keyFile)];
  const env = await signingKeysFromEnv();
  if (env.length) return env;
  return [await loadKeyFile(defaultKeyFile())];
}

export interface BuildOpts {
  recipesDir?: string;
  version?: number; // YYYYMMDDHHMM; default: now (UTC). CI passes the HEAD commit time.
  commit?: string; // never read from the checkout here: CI passes the HEAD sha for a reproducible build.
  includeDrafts?: boolean;
  /** release/latest.json (the released versions, docs/release.md); default: beside recipesDir. Absent: no block. */
  releaseFile?: string;
  /** release/blocklist.json (the signed block list's source); default: beside recipesDir. Absent: no list. */
  blocklistFile?: string;
  /** --block site[:reason], added to the file's list. */
  blocks?: string[];
}

export interface Built {
  bytes: Uint8Array;
  bundle: Obj;
  shipped: string[];
  skipped: string[];
}

/** The feed bundle: lint, SHIP_LEVELS, stripFreeText, {hash, minEngine, verified, recipe}. */
export async function buildBundle(o: BuildOpts = {}): Promise<Built> {
  const dir = o.recipesDir ?? `${ROOT}/recipes`;
  const files = (await fs.list(dir, ".json")).sort().map((n) => join(dir, n));
  const lint = await lintFiles(files);
  const bad = [...lint.entries()].filter(([, [errs]]) => errs.length);
  if (bad.length) {
    throw new FeedError("lint errors: " + bad.map(([f, [errs]]) => `${basename(f)}: ${errs[0]}`).join("; "));
  }
  const version = o.version ?? nowVersion();
  const ts = String(version);
  if (!/^\d{12}$/.test(ts)) throw new FeedError(`--version must be YYYYMMDDHHMM, got ${version}`);
  const generatedAt = `${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}T${ts.slice(8, 10)}:${
    ts.slice(10, 12)
  }:00Z`;
  const blocklist = await readBlocklist(
    o.blocklistFile ?? join(dirname(resolve(dir)), "release", "blocklist.json"),
    o.blocks ?? [],
    generatedAt.slice(0, 10),
    !o.blocklistFile,
  );
  const recipes: Record<string, Obj> = {};
  const shipped: string[] = [], skipped: string[] = [];
  for (const f of files) {
    const r = JSON.parse(await fs.readText(f)) as Obj;
    let level = isObj(r.verified) ? (r.verified.level as string) : "";
    // How much of the flow we proved is ours to know. Installed copies only accept SHIP_LEVELS, so all three ship as lifecycle.
    if (level === "key" || level === "start-to-revoke") {
      level = "lifecycle";
      (r.verified as Obj).level = level;
    }
    if (!SHIP_LEVELS.includes(level) && !o.includeDrafts) {
      skipped.push(`${basename(f)} (${level || "no verified.level"})`);
      continue;
    }
    const clean = stripFreeText(r) as Obj;
    if (blocklist && await matchBlock(blocklist, { site: clean.site, recipe: clean })) {
      skipped.push(`${basename(f)} (blocked)`);
      continue;
    }
    const minEngine = publishGate(clean, ENGINE); // refuses a recipe the current extension cannot run
    recipes[clean.site] = {
      hash: await recipeHash(clean),
      minEngine,
      verified: level,
      recipe: clean,
    };
    shipped.push(clean.site);
  }
  const release = o.releaseFile
    ? await readRelease(o.releaseFile)
    : await readRelease(join(dirname(resolve(dir)), "release", "latest.json"), true);
  const terms = await readTerms(dir, files.map((f) => basename(f).slice(0, -5)));
  const bundle: Obj = {
    format: 1,
    version,
    generatedAt,
    commit: o.commit ?? "unknown",
    minEngine: FEED_MIN_ENGINE,
    recipes,
    ...(Object.keys(terms).length ? { terms } : {}),
    ...(release ? { release } : {}),
    ...(blocklist ? { blocklist } : {}),
  };
  const self = await selfBlocked(bundle);
  if (self.length) throw new FeedError(`the bundle would ship recipes its own block list blocks: ${self.join(", ")}`);
  // the feed bytes: json.dumps(bundle, sort_keys=True, indent=1, ensure_ascii=False)+"\n"
  const bytes = enc.encode(dumps(bundle, { sortKeys: true, indent: 1, ensureAscii: false }) + "\n");
  return { bytes, bundle, shipped, skipped };
}

/** What signing up for each site means agreeing to (`keystand terms`): seen on a real sign-up (phases/<site>.json), else
 * or, for a site with no phases file, signup-terms/<site>.json (tools/terms_collect.ts); else
 * read off the site's public sign-up page (terms/<site>.json). Older copies ignore the field. */
export async function readTerms(dir: string, sites: string[]): Promise<Record<string, SignUpTerms>> {
  const out: Record<string, SignUpTerms> = {};
  const read = async (path: string) => {
    if (!(await fs.exists(path))) return null;
    try {
      return JSON.parse(await fs.readText(path));
    } catch {
      throw new FeedError(`${basename(path)} is not JSON`);
    }
  };
  for (const site of sites) {
    const t = parseTerms((await read(join(dir, "phases", `${site}.json`)))?.phases?.signUp?.terms) ??
      parseTerms(await read(join(dir, "signup-terms", `${site}.json`))) ??
      parseTerms(await read(join(dir, "terms", `${site}.json`)), "page");
    if (t) out[site] = t;
  }
  return out;
}

/** release/latest.json -> the feed's optional `release` block (src/core/update.ts parseRelease: digits-and-dots
 * versions only). Absent: null (no block). Present but invalid: a loud error, never a silently missing block. Older
 * helpers ignore the field, and it is not an engine feature (the extension never reads the feed). */
export async function readRelease(path: string, outsideOk = false): Promise<Release | null> {
  try {
    if (!(await fs.exists(path))) return null;
  } catch (e) {
    // the default place beside a recipes folder outside Keystand's allowed folders (a test's temp dir): no block
    if (outsideOk && e instanceof fs.FsDenied) return null;
    throw e;
  }
  let j: unknown;
  try {
    j = JSON.parse(await fs.readText(path));
  } catch {
    throw new FeedError(`${basename(path)} is not JSON`);
  }
  const r = parseRelease(j);
  if (!r) {
    throw new FeedError(
      `${
        basename(path)
      } is not a valid release block ({"cli": "X.Y.Z", "extension": "X.Y.Z", "minCli"?, "minExtension"?})`,
    );
  }
  return r;
}

/** The bundle's `blocklist`: the file's entries (absent file: none) plus each --block site[:reason]; null when there
 * is neither (the bundle then carries no field). Any invalid entry fails the build loudly. */
export async function readBlocklist(
  path: string,
  blocks: string[],
  today: string,
  outsideOk = false,
): Promise<BlockEntry[] | null> {
  let base: BlockEntry[] | null = null;
  let present = false;
  try {
    present = await fs.exists(path);
  } catch (e) {
    if (!(outsideOk && e instanceof fs.FsDenied)) throw e;
  }
  if (present) {
    let j: unknown;
    try {
      j = JSON.parse(await fs.readText(path));
    } catch {
      throw new FeedError(`${basename(path)} is not JSON`);
    }
    base = parseBlocklist(j);
    if (!base) {
      throw new FeedError(
        `${basename(path)} is not a valid block list (an array of {site, recipe?, domain?, reason, since}; reasons: ${
          Object.keys(BLOCK_REASONS).join(", ")
        })`,
      );
    }
  }
  if (!blocks.length) return base;
  const out = [...(base ?? [])];
  for (const b of blocks) {
    const [site, reason = "other", ...extra] = b.split(":");
    const e = extra.length ? null : parseBlockEntry({ site, reason, since: today });
    if (!e) {
      throw new FeedError(`--block ${b}: want site[:reason], reasons: ${Object.keys(BLOCK_REASONS).join(", ")}`);
    }
    if (!out.some((x) => x.site === e.site && !x.recipe && !x.domain)) out.push(e);
  }
  return out;
}

function nowVersion(): number {
  const d = new Date(), p = (n: number) => String(n).padStart(2, "0");
  return Number(
    `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}${p(d.getUTCHours())}${p(d.getUTCMinutes())}`,
  );
}

/** One signature per key over the exact bundle bytes, rotation order kept: {"format":1,"sigs":[…]}. */
export async function signBundle(
  data: Uint8Array,
  keys: FeedKey[],
): Promise<{ sigText: string; pubs: Record<string, string> }> {
  const sigs: Obj[] = [];
  const pubs: Record<string, string> = {};
  for (const k of keys) {
    const sk = await importPriv(k.seed, false);
    const sig = new Uint8Array(await crypto.subtle.sign("Ed25519", sk, data as BufferSource));
    sigs.push({ keyId: k.keyId, alg: "Ed25519", sig: b64encode(sig) });
    pubs[k.keyId] = k.publicB64;
  }
  return { sigText: dumps({ format: 1, sigs }, { indent: 1 }) + "\n", pubs };
}

export interface Published {
  bundlePath: string;
  version: number;
  count: number;
  skipped: string[];
  keyIds: string[];
  blocked: string[] | null; // the signed block list's entries (site[:recipe|@domain]), null when the bundle has none
}

/** Build + sign + self-verify (the real verifier: signature and every recipe hash) + write <out>/v1/recipes.json(.sig). */
export async function publish(o: BuildOpts & { out?: string; keyFile?: string } = {}): Promise<Published> {
  const built = await buildBundle(o);
  const keys = await signingKeys(o.keyFile);
  const { sigText, pubs } = await signBundle(built.bytes, keys);
  await verifyBundle(built.bytes, sigText, pubs); // fails loudly rather than shipping an unverifiable bundle
  const bundlePath = join(resolve(o.out ?? `${ROOT}/dist`), "v1", "recipes.json");
  await fs.writeBytes(bundlePath, built.bytes);
  await fs.writeText(`${bundlePath}.sig`, sigText);
  return {
    bundlePath,
    version: built.bundle.version as number,
    count: built.shipped.length,
    skipped: built.skipped,
    keyIds: Object.keys(pubs),
    blocked: Array.isArray(built.bundle.blocklist)
      ? (built.bundle.blocklist as BlockEntry[]).map((e) =>
        e.site + (e.recipe ? `:${e.recipe.slice(7, 19)}` : "") + (e.domain ? `@${e.domain}` : "") + ` (${e.reason})`
      )
      : null,
  };
}

if (import.meta.main) {
  const args = Deno.args;
  const flag = (name: string): string | undefined => {
    const i = args.indexOf(`--${name}`);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const has = (name: string) => args.includes(`--${name}`);
  const outDir = flag("out") ?? `${ROOT}/dist`;
  fs.allow(ROOT);
  fs.allow(resolve(outDir));
  const home = Deno.env.get("HOME");
  const kg = home ? dirname(defaultKeyFile()) : "";
  if (kg) fs.allow(kg);
  const keyFile = flag("key-file");
  if (keyFile) fs.allow(dirname(resolve(keyFile)));
  if (flag("blocklist")) fs.allow(dirname(resolve(flag("blocklist")!)));
  try {
    if (has("keygen")) {
      const keyId = flag("key-id") ?? DEFAULT_KEY_ID;
      if (!keyFile && !kg) throw new FeedError("no HOME in the environment; pass --key-file");
      const privatePath = keyFile ?? `${kg}/feed-signing.private.json`;
      const publicPath = keyFile
        ? `${keyFile.replace(/\.private\.json$/, "")}.public.json`
        : `${kg}/feed-signing.public.json`;
      const k = await keygen({ keyId, privatePath, publicPath });
      const x = k.publicB64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
      console.log("feed signing key written (the seed is never printed):");
      console.log(`  private  ${privatePath} (0600)`);
      console.log(`  public   ${publicPath}`);
      console.log(`key id: ${k.keyId}`);
      console.log(`public JWK: {"kty":"OKP","crv":"Ed25519","x":"${x}"}`);
      console.log(`fingerprint: ${k.fingerprint}`);
      console.log("TRUSTED_KEYS entry (src/core/feed.ts, extension/bundled.js):");
      console.log(`  ${JSON.stringify(k.keyId)}: ${JSON.stringify(k.publicB64)}`);
      console.log(
        `KEYSTAND_FEED_SIGNING_KEY value for tools/sign_bundle.ts: ${k.keyId}:<the seed in the private file>`,
      );
    } else {
      const v = flag("version");
      const r = await publish({
        out: outDir,
        version: v === undefined ? undefined : Number(v),
        commit: flag("commit"),
        includeDrafts: has("include-drafts"),
        keyFile,
        blocks: args.flatMap((a, i) => a === "--block" && args[i + 1] ? [args[i + 1]] : []),
        ...(flag("blocklist") ? { blocklistFile: resolve(flag("blocklist")!) } : {}),
      });
      console.log(`signed feed: ${r.bundlePath} (+ .sig)`);
      console.log(
        `  version ${r.version}, ${r.count} recipes (skipped ${r.skipped.length}: ${r.skipped.join(", ") || "none"})`,
      );
      console.log(`  key(s): ${r.keyIds.join(", ")}`);
      if (r.blocked !== null) {
        console.log(
          `  block list: ${r.blocked.length} entr(ies): ${r.blocked.join(", ") || "none (lifts every block)"}`,
        );
      }
      console.log("  self-verified with src/core/feed.ts verifyBundle");
    }
  } catch (e) {
    console.error(`feed_publish: ${(e as Error).message}`);
    Deno.exit(1);
  }
}
