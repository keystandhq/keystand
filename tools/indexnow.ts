// IndexNow (https://www.indexnow.org): after a site deploy, tell Bing (and the other IndexNow engines) which pages
// changed. The key is public by design: it is served at https://keystand.dev/<key>.txt (site/static/<key>.txt), which
// is how the engine checks that we own the host. Used by tools/deploy_site.ts; a failed ping only warns.

export const INDEXNOW_KEY = "5d7258f19744f51908dade376c04139a";
export const INDEXNOW_HOST = "keystand.dev";
export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
/** The protocol's limit for one request. */
export const INDEXNOW_MAX_URLS = 10_000;

/** The sitemap's page URLs whose <lastmod> (a date) is within the last day (today or yesterday), on this host only. */
export function changedUrls(sitemapXml: string, now = new Date(), host = INDEXNOW_HOST, max = INDEXNOW_MAX_URLS) {
  const day = (d: Date) => d.toISOString().slice(0, 10);
  const recent = new Set([day(now), day(new Date(now.getTime() - 24 * 3600 * 1000))]);
  const urls: string[] = [];
  for (const m of sitemapXml.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
    const loc = m[1].match(/<loc>([^<]+)<\/loc>/)?.[1]?.trim();
    const mod = m[1].match(/<lastmod>([^<]+)<\/lastmod>/)?.[1]?.trim().slice(0, 10);
    if (!loc || !mod || !recent.has(mod)) continue;
    try {
      if (new URL(loc).host !== host) continue;
    } catch {
      continue;
    }
    urls.push(loc);
    if (urls.length >= max) break;
  }
  return urls;
}

/** POST the URLs to IndexNow. Never throws: returns { ok, status?, sent, note }. */
export async function pingIndexNow(
  urls: string[],
  fetchFn: typeof fetch = fetch,
  opts: { key?: string; host?: string; endpoint?: string } = {},
): Promise<{ ok: boolean; sent: number; status?: number; note: string }> {
  const key = opts.key ?? INDEXNOW_KEY, host = opts.host ?? INDEXNOW_HOST;
  if (!urls.length) return { ok: true, sent: 0, note: "no page changed in the last day; nothing to submit" };
  const list = urls.slice(0, INDEXNOW_MAX_URLS);
  try {
    const res = await fetchFn(opts.endpoint ?? INDEXNOW_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/json; charset=utf-8" },
      body: JSON.stringify({ host, key, keyLocation: `https://${host}/${key}.txt`, urlList: list }),
      signal: AbortSignal.timeout(20_000),
    });
    // 200 and 202 are both accepted (202: received, key validation pending)
    if (res.status === 200 || res.status === 202) {
      return { ok: true, sent: list.length, status: res.status, note: `submitted ${list.length} URL(s)` };
    }
    return { ok: false, sent: 0, status: res.status, note: `IndexNow answered ${res.status}` };
  } catch (e) {
    return { ok: false, sent: 0, note: `IndexNow ping failed: ${(e as Error).message}` };
  }
}
