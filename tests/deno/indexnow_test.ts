// IndexNow after a site deploy (tools/indexnow.ts): which URLs are sent, the request shape, and that a failure never
// throws. A fake fetch; no network.
import { assert, assertEquals } from "./_assert.ts";
import { changedUrls, INDEXNOW_ENDPOINT, INDEXNOW_KEY, INDEXNOW_MAX_URLS, pingIndexNow } from "../../tools/indexnow.ts";

const NOW = new Date("2026-12-17T10:00:00Z");
const SITEMAP = `<?xml version="1.0"?><urlset>
  <url><loc>https://keystand.dev/</loc><lastmod>2026-12-17</lastmod></url>
  <url><loc>https://keystand.dev/get/groq/</loc><lastmod>2026-12-16</lastmod></url>
  <url><loc>https://keystand.dev/get/old/</loc><lastmod>2026-12-01</lastmod></url>
  <url><loc>https://keystand.dev/terms/</loc></url>
  <url><loc>https://other.example/x/</loc><lastmod>2026-12-17</lastmod></url>
</urlset>`;

Deno.test("indexnow: the key file is served from site/static and matches the key", async () => {
  assert(/^[0-9a-f]{32}$/.test(INDEXNOW_KEY));
  const txt = await Deno.readTextFile(new URL(`../../site/static/${INDEXNOW_KEY}.txt`, import.meta.url));
  assertEquals(txt.trim(), INDEXNOW_KEY);
});

Deno.test("indexnow: only this host's pages with a lastmod of today or yesterday", () => {
  assertEquals(changedUrls(SITEMAP, NOW), ["https://keystand.dev/", "https://keystand.dev/get/groq/"]);
});

Deno.test("indexnow: capped", () => {
  const many = Array.from(
    { length: 12_000 },
    (_, i) => `<url><loc>https://keystand.dev/p${i}/</loc><lastmod>2026-12-17</lastmod></url>`,
  ).join("");
  assertEquals(changedUrls(`<urlset>${many}</urlset>`, NOW).length, INDEXNOW_MAX_URLS);
});

Deno.test("indexnow: posts host, key, keyLocation and urlList", async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  const f = ((url: string, init: RequestInit) => {
    seen.push({ url, init });
    return Promise.resolve(new Response("", { status: 202 }));
  }) as unknown as typeof fetch;
  const r = await pingIndexNow(["https://keystand.dev/"], f);
  assert(r.ok);
  assertEquals(r.sent, 1);
  assertEquals(seen.length, 1);
  assertEquals(seen[0].url, INDEXNOW_ENDPOINT);
  assertEquals(seen[0].init.method, "POST");
  assertEquals(JSON.parse(String(seen[0].init.body)), {
    host: "keystand.dev",
    key: INDEXNOW_KEY,
    keyLocation: `https://keystand.dev/${INDEXNOW_KEY}.txt`,
    urlList: ["https://keystand.dev/"],
  });
});

Deno.test("indexnow: nothing to send sends nothing; a bad status or a thrown fetch only reports", async () => {
  let calls = 0;
  const bad = (() => {
    calls++;
    return Promise.resolve(new Response("", { status: 429 }));
  }) as unknown as typeof fetch;
  const boom = (() => {
    calls++;
    return Promise.reject(new Error("offline"));
  }) as unknown as typeof fetch;
  assertEquals((await pingIndexNow([], bad)).sent, 0);
  assertEquals(calls, 0);
  const a = await pingIndexNow(["https://keystand.dev/"], bad);
  assert(!a.ok);
  assertEquals(a.status, 429);
  const b = await pingIndexNow(["https://keystand.dev/"], boom);
  assert(!b.ok);
  assert(b.note.includes("offline"));
});

Deno.test("indexnow: deploy:site pings only after a live deploy, never on --dry-run", async () => {
  const src = await Deno.readTextFile(new URL("../../tools/deploy_site.ts", import.meta.url));
  const dry = src.indexOf("if (dryRun) {"), ping = src.indexOf("pingIndexNow(");
  assert(dry >= 0 && ping > dry, "the ping must sit in the not-dry-run branch");
  assert(src.indexOf("if (live) {") < ping);
});
