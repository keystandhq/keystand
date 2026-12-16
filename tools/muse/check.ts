// How to tell that a site's key works: proposed from the site's docs, trusted only after the real key passes and a fake fails.
import { checkKey } from "../pw_check.ts";
import { urlOn } from "../../src/core/pyurl.ts";

export interface Check {
  url: string;
  header: string;
  value: string;
  method: "GET";
}

/** A proposal is usable only as an https GET on the site's own hosts, with the key in a header. */
export function parseCheck(text: string, domains: string[]): Check | null {
  const m = text.match(/\{[^{}]*"url"[^]*?\}(?=[^}]*$)/);
  if (!m) return null;
  let c: Record<string, unknown>;
  try {
    c = JSON.parse(m[0].replaceAll('"{key}"', '"{key}"'));
  } catch {
    return null;
  }
  const { url, header, value } = c;
  if (typeof url !== "string" || typeof header !== "string" || typeof value !== "string") return null;
  if (!url.startsWith("https://") || !urlOn(url, domains) || url.includes("{key}")) return null;
  if (!/^[A-Za-z][A-Za-z0-9-]*$/.test(header) || !value.includes("{key}")) return null;
  return { url, header, value, method: "GET" };
}

export async function lookUpCheck(domain: string, domains: string[]): Promise<Check | null> {
  const prompt =
    `Read the official API docs for ${domain}. Find the cheapest read-only GET request that succeeds with a valid ` +
    `API key and returns 401 or 403 with an invalid one. The key must go in a request header, never the URL; if the docs only show it as a query parameter, answer with a header of the same name, many APIs accept that and it will be tested. ` +
    `Answer with only this JSON: {"url":"https://...","header":"...","value":"...{key}..."} where {key} is literally {key}.`;
  const out = await new Deno.Command("claude", {
    args: ["-p", prompt, "--allowedTools", "WebSearch,WebFetch"],
    cwd: await Deno.makeTempDir({ prefix: "keystand-check-" }),
    stdin: "null",
    stdout: "piped",
    stderr: "null",
    signal: AbortSignal.timeout(180_000),
  }).output().catch(() => null);
  return out?.success ? parseCheck(new TextDecoder().decode(out.stdout), domains) : null;
}

export type Proof = "proven" | "key-rejected" | "fake-accepted" | "inconclusive";

export async function proveCheck(
  check: Check,
  domains: string[],
  key: string,
  fetchFn: typeof fetch = fetch,
): Promise<Proof> {
  const fake = await checkKey({ domains, check }, "keystand-not-a-real-key", fetchFn);
  if (fake === "valid") return "fake-accepted";
  const real = await checkKey({ domains, check }, key, fetchFn);
  if (real === "invalid") return "key-rejected";
  return real === "valid" && fake === "invalid" ? "proven" : "inconclusive";
}
