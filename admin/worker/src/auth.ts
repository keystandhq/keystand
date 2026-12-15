// Verifies the Cloudflare Access token (Cf-Access-Jwt-Assertion): RS256 signature against the team's published keys,
// audience, expiry, and the one allowed email. Anything else is refused. No token, no page, no data.
interface AuthEnv {
  TEAM_DOMAIN: string;
  POLICY_AUD: string;
  ALLOWED_EMAIL: string;
}

let keyCache: { at: number; keys: JsonWebKey[] } | null = null;

const b64url = (s: string): Uint8Array<ArrayBuffer> => {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(s.length / 4) * 4, "="));
  return Uint8Array.from(b, (c) => c.charCodeAt(0)) as Uint8Array<ArrayBuffer>;
};

async function keys(env: AuthEnv, force = false): Promise<JsonWebKey[]> {
  if (!force && keyCache && Date.now() - keyCache.at < 3600_000) return keyCache.keys;
  const r = await fetch(`https://${env.TEAM_DOMAIN}/cdn-cgi/access/certs`);
  if (!r.ok) throw new Error("certs");
  const j = await r.json() as { keys: JsonWebKey[] };
  keyCache = { at: Date.now(), keys: j.keys };
  return j.keys;
}

/** The verified email, or null. */
export async function verify(req: Request, env: AuthEnv): Promise<string | null> {
  const t = req.headers.get("Cf-Access-Jwt-Assertion");
  if (!t || !env.TEAM_DOMAIN || env.POLICY_AUD.startsWith("REPLACE")) return null;
  const parts = t.split(".");
  if (parts.length !== 3) return null;
  try {
    const head = JSON.parse(new TextDecoder().decode(b64url(parts[0])));
    const body = JSON.parse(new TextDecoder().decode(b64url(parts[1])));
    if (head.alg !== "RS256") return null;
    let jwk = (await keys(env)).find((k) => (k as { kid?: string }).kid === head.kid);
    if (!jwk) jwk = (await keys(env, true)).find((k) => (k as { kid?: string }).kid === head.kid);
    if (!jwk) return null;
    const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, [
      "verify",
    ]);
    const ok = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      key,
      b64url(parts[2]),
      new TextEncoder().encode(parts[0] + "." + parts[1]),
    );
    if (!ok) return null;
    const aud = Array.isArray(body.aud) ? body.aud : [body.aud];
    if (!aud.includes(env.POLICY_AUD)) return null;
    if (body.iss !== `https://${env.TEAM_DOMAIN}`) return null;
    if (typeof body.exp !== "number" || body.exp * 1000 < Date.now()) return null;
    const email = String(body.email ?? "").toLowerCase();
    return email && email === env.ALLOWED_EMAIL.toLowerCase() ? email : null;
  } catch {
    return null;
  }
}
