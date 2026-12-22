// keystand-installs: counts downloads of https://keystand.dev/install.sh and /install.ps1, one number per day and file
// (docs/telemetry.md "The website"). It sits on those two paths only, in front of Cloudflare Pages, and the one thing
// it must never do is break or change an install:
// - the response is the origin's own object, returned untouched: no header, status or byte is read into a new one;
// - anything that throws here sends the request on to the origin as if this Worker didn't exist
//   (passThroughOnException; the routes are also set to fail open, see wrangler.toml);
// - counting happens after the answer (waitUntil), and a failed count is dropped.
// Nothing about the request is stored or logged: no IP, no user agent, no header. This file exports the handler only.
const FILES: Record<string, string> = { "/install.sh": "install.sh", "/install.ps1": "install.ps1" };

const COUNT_SQL =
  "INSERT INTO install_counts (day, file, n) VALUES (?, ?, 1) ON CONFLICT (day, file) DO UPDATE SET n = n + 1";

interface Env {
  DB: { prepare(sql: string): { bind(...v: unknown[]): { run(): Promise<unknown> } } };
}
interface Ctx {
  waitUntil(p: Promise<unknown>): void;
  passThroughOnException(): void;
}

/** The file to count for this request and its answer, or null. Obvious non-installs don't count: HEAD and any other
 * method but GET, an answer that isn't a whole 200, a partial download, and someone opening the script in a browser
 * tab to read it. */
function countable(req: Request, res: Response): string | null {
  if (req.method !== "GET" || res.status !== 200 || req.headers.has("range")) return null;
  if (req.headers.get("sec-fetch-dest") === "document") return null;
  return FILES[new URL(req.url).pathname] ?? null;
}

async function count(env: Env, file: string): Promise<void> {
  await env.DB.prepare(COUNT_SQL).bind(new Date().toISOString().slice(0, 10), file).run();
}

export default {
  async fetch(req: Request, env: Env, ctx: Ctx): Promise<Response> {
    ctx.passThroughOnException();
    const res = await fetch(req);
    try {
      const file = countable(req, res);
      if (file) ctx.waitUntil(count(env, file).catch(() => {}));
    } catch { /* not counted */ }
    return res;
  },
};
