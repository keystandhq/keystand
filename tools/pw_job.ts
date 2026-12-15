// The helper's Playwright runner (src/helper/pwjob.ts starts it): ONE get job in, ONE JSON line out.
//   stdin:  {"site","label","perms"?,"scopes"?,"profileEmail"?,"chromeDir"?}
//   stdout: {"ok":true,"key":"…","check":"valid|invalid|unknown","steps":N}          (the key goes to the helper, nowhere else)
//        or {"error":"…","errorInfo":{"kind","step","action"}}                       (no key)
// It signs in if the page asks (the profile's own account), replays the recipe through the user's signed-in Chrome by the
// Playwright Extension, mints, and hands the key back on stdout once. It is not an agent surface: only the helper runs it,
// and the key is never printed anywhere else (stderr carries one redacted line at most).
import { getKey } from "./pw_get.ts";

interface Job {
  site: string;
  label: string;
  perms?: string[];
  scopes?: Record<string, string>;
  profileEmail?: string;
  chromeDir?: string;
  profileDirectory?: string;
}

/** The Chrome profile folder `keystand pair playwright` recorded in ~/.keystand/browser.json (the helper does not pass it). */
async function pairedProfile(): Promise<string | undefined> {
  try {
    const home = Deno.env.get("KEYSTAND_HOME") ?? `${Deno.env.get("HOME") ?? ""}/.keystand`;
    const p = JSON.parse(await Deno.readTextFile(`${home}/browser.json`))?.playwright?.profile;
    return typeof p === "string" && /^[A-Za-z0-9 ._-]{1,64}$/.test(p) ? p : undefined;
  } catch {
    return undefined;
  }
}

const out = (o: Record<string, unknown>) => console.log(JSON.stringify(o));

/** RunResult / GetResult status -> the error kinds the helper already routes on (needs-login, step-failed, no-key...). */
export function errorFor(
  status: string,
  detail: string | undefined,
  steps: number,
  minted: boolean,
): { error: string; errorInfo: { kind: string; step: number | null; action: string | null } } {
  const d = (detail ?? "").slice(0, 200);
  if (status === "needs-login") {
    return {
      error: "the site wants a sign-in in the open Chrome tab: sign in there, then run the same command again",
      errorInfo: { kind: "needs-login", step: null, action: null },
    };
  }
  if (status === "signin-stopped") {
    return {
      error: `Keystand's sign-in stopped (${d || "needs you"}): finish it in Chrome, then run the same command again`,
      errorInfo: { kind: "needs-login", step: null, action: "signin" },
    };
  }
  return {
    error: d || `the recipe did not finish (${status})`,
    errorInfo: { kind: minted ? "no-key" : "step-failed", step: steps ? steps - 1 : null, action: null },
  };
}

if (import.meta.main) {
  let job: Job;
  try {
    job = JSON.parse(new TextDecoder().decode(await new Response(Deno.stdin.readable).arrayBuffer()));
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(job.site) || !/^[A-Za-z0-9._-]{1,128}$/.test(job.label)) {
      throw new Error("bad site or label");
    }
  } catch (e) {
    out({ error: `bad job: ${(e as Error).message}`, errorInfo: { kind: "bad-job", step: null, action: null } });
    Deno.exit(2);
  }
  let key: string | null = null;
  try {
    const r = await getKey({
      site: job.site,
      label: job.label,
      mode: "extension",
      profileEmail: job.profileEmail,
      chromeDir: job.chromeDir,
      profileDirectory: job.profileDirectory ?? (await pairedProfile()),
      perms: job.perms?.length ? job.perms : undefined,
      scopes: job.scopes && Object.keys(job.scopes).length ? job.scopes : undefined,
      mint: true,
      // the helper stores the key (reuse, ledger, stores): nothing is delivered from here
      deliver: (_s, _l, k) => {
        key = k;
        return Promise.resolve({ ok: true });
      },
    });
    if (key) {
      out({ ok: true, key, check: r.check ?? "unknown", steps: r.steps, ...(r.pin ? { pin: r.pin } : {}) });
      Deno.exit(0);
    }
    out(errorFor(r.status, r.detail, r.steps, r.status === "minted" || r.status === "ran"));
    Deno.exit(1);
  } catch (e) {
    const m = String((e as Error)?.message ?? e).replace(/\s+/g, " ").slice(0, 200);
    out({ error: `the Playwright run failed: ${m}`, errorInfo: { kind: "step-failed", step: null, action: null } });
    Deno.exit(1);
  }
}
