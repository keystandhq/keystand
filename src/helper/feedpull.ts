// The signed recipe feed, pulled by the helper (pull_feed in the keyrack script): fetch -> Ed25519 verify against
// the pinned keys -> anti-rollback -> atomic writes into ~/.keyrack/feed/. Never throws. Disabled while
// TRUSTED_KEYS holds the placeholder (exactly as the Python build). Both helpers may pull: writes are atomic
// renames of the same verified bytes, and the version only moves forward.
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
import { FEED_URL, FeedError, trustedKeys, verifyBundle, versionOk } from "../core/feed.ts";
import { env } from "../core/compat.ts";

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

async function fetchBytes(fetchFn: typeof fetch, url: string): Promise<Uint8Array> {
  const r = await fetchFn(url, { headers: { "Cache-Control": "no-cache" }, signal: AbortSignal.timeout(20000) });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  const b = new Uint8Array(await r.arrayBuffer());
  if (b.length > 8 << 20) throw new Error("too large");
  return b;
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
  let data: Uint8Array, sig: Uint8Array;
  try {
    data = await fetchBytes(fetchFn, url);
    sig = await fetchBytes(fetchFn, url + ".sig");
  } catch (e) {
    return { ok: false, status: "fetch-failed", error: (e as Error).name };
  }
  let b;
  try {
    b = await verifyBundle(data, sig, o.trusted);
  } catch (e) {
    return { ok: false, status: "invalid", error: e instanceof FeedError ? e.message : String(e) };
  }
  const last = (await feedState(feedDir)).lastVersion as number | undefined;
  if (!versionOk(b.version, last)) {
    return { ok: false, status: "rollback", error: `feed version ${b.version} is older than ${last}` };
  }
  await fs.mkdirp(feedDir, 0o700);
  const dec = new TextDecoder();
  await fs.writeAtomic0600(join(feedDir, "recipes.json"), dec.decode(data));
  await fs.writeAtomic0600(join(feedDir, "recipes.json.sig"), dec.decode(sig));
  await fs.writeAtomic0600(
    join(feedDir, "state.json"),
    JSON.stringify({ lastVersion: b.version, fetchedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "+00:00") }) +
      "\n",
  );
  return { ok: true, status: last === b.version ? "current" : "updated", version: b.version, previous: last ?? null };
}
