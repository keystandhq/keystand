// The signed recipe feed, pulled by the helper (pull_feed in keystand-py): fetch -> Ed25519 verify against
// the pinned keys -> anti-rollback -> atomic writes into ~/.keystand/feed/. Never throws. Disabled while
// TRUSTED_KEYS holds the placeholder (exactly as the Python build). Both helpers may pull: writes are atomic
// renames of the same verified bytes, and the version only moves forward.
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
import { FEED_URL, FeedError, trustedKeys, verifyBundle, versionOk } from "../core/feed.ts";
import { env } from "../core/compat.ts";
import { BLOCK_CACHE, parseBlocklist } from "../core/blocklist.ts";

export interface PullResult {
  ok: boolean;
  status: "disabled" | "fetch-failed" | "invalid" | "rollback" | "current" | "updated";
  version?: number;
  previous?: number | null;
  error?: string;
}

export const feedUrl = () => env("FEED_URL") || FEED_URL;

export async function feedState(feedDir: string): Promise<Record<string, unknown>> {
  try {
    return JSON.parse(await fs.readText(join(feedDir, "state.json")));
  } catch {
    return {};
  }
}

const sha256 = async (b: Uint8Array) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", b as BufferSource))].map((x) =>
    x.toString(16).padStart(2, "0")
  )
    .join("");

/** 304 (the server says our cached copy is still the one) comes back as null, never as bytes. */
async function fetchBytes(
  fetchFn: typeof fetch,
  url: string,
  etag?: string,
): Promise<{ bytes: Uint8Array | null; etag: string | null }> {
  const headers: Record<string, string> = { "Cache-Control": "no-cache" };
  if (etag) headers["If-None-Match"] = etag;
  const r = await fetchFn(url, { headers, signal: AbortSignal.timeout(20000) });
  if (r.status === 304 && etag) {
    await r.body?.cancel();
    return { bytes: null, etag };
  }
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const b = new Uint8Array(await r.arrayBuffer());
  if (b.length > 8 << 20) throw new Error("too large");
  return { bytes: b, etag: r.headers.get("etag") };
}

export async function pullFeed(
  feedDir: string,
  o: { fetchFn?: typeof fetch; trusted?: Record<string, string>; url?: string } = {},
): Promise<PullResult> {
  if (!Object.keys(trustedKeys(o.trusted)).length) {
    return { ok: false, status: "disabled", error: "no trusted feed key configured yet" };
  }
  const fetchFn = o.fetchFn ?? fetch;
  const url = o.url ?? feedUrl();
  // Cache first: the verified copy in feedDir is what every lookup uses. A pull only asks the server whether it
  // changed (ETag), then compares hashes, and downloads, verifies and replaces the cache only when it did.
  const state = await feedState(feedDir);
  const cached = await fs.exists(join(feedDir, "recipes.json")) && await fs.exists(join(feedDir, "recipes.json.sig"));
  let data: Uint8Array, sig: Uint8Array, etag: string | null;
  try {
    const got = await fetchBytes(fetchFn, url, cached && typeof state.etag === "string" ? state.etag : undefined);
    if (got.bytes === null) return { ok: true, status: "current", version: state.lastVersion as number };
    data = got.bytes;
    etag = got.etag;
    if (cached && typeof state.sha256 === "string" && state.sha256 === await sha256(data)) {
      if (etag && etag !== state.etag) { // same bytes under a new tag: remember the tag, keep the cache
        await fs.writeAtomic0600(join(feedDir, "state.json"), JSON.stringify({ ...state, etag }) + "\n");
      }
      return { ok: true, status: "current", version: state.lastVersion as number };
    }
    sig = (await fetchBytes(fetchFn, url + ".sig")).bytes!;
  } catch (e) {
    return { ok: false, status: "fetch-failed", error: (e as Error).name };
  }
  let b;
  try {
    b = await verifyBundle(data, sig, o.trusted);
  } catch (e) {
    return { ok: false, status: "invalid", error: e instanceof FeedError ? e.message : String(e) };
  }
  const last = state.lastVersion as number | undefined;
  if (!versionOk(b.version, last)) {
    return { ok: false, status: "rollback", error: `feed version ${b.version} is older than ${last}` };
  }
  await fs.mkdirp(feedDir, 0o700);
  const dec = new TextDecoder();
  await fs.writeAtomic0600(join(feedDir, "recipes.json"), dec.decode(data));
  await fs.writeAtomic0600(join(feedDir, "recipes.json.sig"), dec.decode(sig));
  // the signed block list in force (src/core/blocklist.ts): a bundle that carries a valid `blocklist` (an empty one
  // included) is also kept as the block cache, so a later bundle without the field never lifts a block; verified
  // again on every read, like recipes.json
  if (parseBlocklist(b.blocklist) !== null) {
    await fs.writeAtomic0600(join(feedDir, BLOCK_CACHE), dec.decode(data));
    await fs.writeAtomic0600(join(feedDir, BLOCK_CACHE + ".sig"), dec.decode(sig));
  }
  await fs.writeAtomic0600(
    join(feedDir, "state.json"),
    JSON.stringify({
      lastVersion: b.version,
      sha256: await sha256(data),
      ...(etag ? { etag } : {}),
      fetchedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00"),
    }) +
      "\n",
  );
  return { ok: true, status: last === b.version ? "current" : "updated", version: b.version, previous: last ?? null };
}
