// A get through Playwright instead of the Keystand extension (docs/browser-backend.md). The helper does everything it does
// for an extension mint (reuse, approval, ledger, stores, check); only the browser step differs: this starts the runner
// (tools/pw_job.ts under deno, in the checkout `keystand pair playwright --runner` recorded) with one job on stdin and
// reads one JSON line back. The runner needs playwright-core, which the compiled binaries do not carry (zero dependencies).
// The key comes back on the pipe once, into this process's memory: never a command line, never the child's environment,
// never a log. The child's environment is built from scratch (a short allowlist), not inherited.
import { readBrowser } from "../cli/browser.ts";
import { resolveBin } from "./stores/runner.ts";
import { v1ToV2 } from "../core/recipe/convert.ts";
import { isV2 } from "../core/recipe/types.ts";
import { cleanLayers } from "../core/layers.ts";
import { PW_TOKEN_ENV } from "../core/pwtoken.ts";

type Obj = Record<string, any>;

export interface PwJob {
  site: string;
  label: string;
  /** the recipe the helper resolved (user / signed feed, domain ceiling, block list): the runner runs this one only */
  recipe: Obj;
  perms?: string[];
  scopes?: Record<string, string>;
  profileEmail?: string | null;
  /** the profile's sign-in policy (jobPolicy), the same one an extension job carries */
  policy?: Record<string, unknown>;
}

/** What the child may see: the OS basics it needs to find Chrome and deno's cache, plus the extension's token and Doppler's
 * auth when the vault is the environment or Doppler. Never a key, never anything else of ours. */
const ENV_ALLOW = [
  "PATH",
  "HOME",
  "USERPROFILE",
  "LOCALAPPDATA",
  "APPDATA",
  "TEMP",
  "TMP",
  "TMPDIR",
  "SystemRoot",
  "windir",
  "COMSPEC",
  "PATHEXT",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "ProgramData",
  "DENO_DIR",
  "SystemDrive",
  "USERNAME",
  "USER",
  "LANG",
  PW_TOKEN_ENV,
  "DOPPLER_TOKEN",
  "DOPPLER_CONFIG_DIR",
];
export function childEnv(get: (n: string) => string | undefined): Record<string, string> {
  const e: Record<string, string> = {};
  for (const n of ENV_ALLOW) {
    const v = get(n);
    if (typeof v === "string") e[n] = v;
  }
  return e;
}

const fail = (error: string, kind: string): Obj => ({ error, errorInfo: { kind, step: null, action: null } });

export type Spawn = (
  cmd: string,
  args: string[],
  o: { cwd: string; env: Record<string, string>; stdin: string; ms: number },
) => Promise<{ out: string; err: string; code: number; timedOut: boolean }>;

/** The real spawn: absolute deno, no shell, cleared environment, the job on stdin, killed at the deadline. */
export const realSpawn: Spawn = async (cmd, args, o) => {
  const p = new Deno.Command(cmd, {
    args,
    cwd: o.cwd,
    clearEnv: true,
    env: o.env,
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    try {
      p.kill("SIGKILL");
    } catch { /* gone */ }
  }, o.ms);
  const w = p.stdin.getWriter();
  await w.write(new TextEncoder().encode(o.stdin));
  await w.close();
  const r = await p.output();
  clearTimeout(timer);
  return {
    out: new TextDecoder().decode(r.stdout),
    err: new TextDecoder().decode(r.stderr),
    code: r.code,
    timedOut,
  };
};

type PwOpts = {
  seconds?: number;
  spawn?: Spawn;
  env?: (n: string) => string | undefined;
  findBin?: () => Promise<string | null>;
};

const findRunnerBin = () => resolveBin("keystand-playwright");

/** Starts the runner with one payload on stdin; its one JSON line back, or the failure result to return as is. */
async function pwRun(
  home: string,
  payload: Obj,
  o: PwOpts,
  ms: number,
): Promise<{ d: Obj } | { fail: Obj }> {
  const cfg = await readBrowser(home);
  const pw = cfg.playwright;
  // a checkout recorded at pairing (development), else the keystand-playwright binary installed beside the helper
  const bin = pw && !pw.runner ? await (o.findBin ?? findRunnerBin)() : null;
  if (!pw || (!pw.runner && !bin)) {
    return {
      fail: fail(
        "the browser is Playwright but keystand-playwright was not found: reinstall Keystand (it ships beside `keystand`), " +
          "then run `keystand start`",
        "no-runner",
      ),
    };
  }
  const stdin = JSON.stringify({ ...payload, ...(pw.chromeDir ? { chromeDir: pw.chromeDir } : {}) });
  const r = await (o.spawn ?? realSpawn)(
    pw.runner ? pw.runner.deno : bin!,
    pw.runner ? ["run", "-A", "--no-prompt", "tools/pw_job.ts"] : [],
    {
      cwd: pw.runner ? pw.runner.dir : home,
      // a name the helper's own permissions don't list reads as absent, never an error
      env: childEnv(
        o.env ?? ((n) => {
          try {
            return Deno.env.get(n);
          } catch {
            return undefined;
          }
        }),
      ),
      stdin,
      ms,
    },
  );
  if (r.timedOut) {
    return {
      fail: {
        timeout: true,
        error: "Playwright did not finish in time",
        errorInfo: { kind: "page-timeout", step: null, action: null },
      },
    };
  }
  const line = r.out.split("\n").map((x) => x.trim()).filter(Boolean).pop() ?? "";
  let d: Obj | null = null;
  try {
    d = JSON.parse(line);
  } catch { /* not JSON */ }
  if (!d || typeof d !== "object") {
    const why = r.err.replace(/\s+/g, " ").slice(0, 160);
    return {
      fail: fail(`the Playwright runner gave no answer (exit ${r.code}${why ? `: ${why}` : ""})`, "step-failed"),
    };
  }
  return { d };
}

const errorOf = (d: Obj): Obj => ({
  error: typeof d.error === "string" ? d.error.slice(0, 240) : "the Playwright run failed",
  errorInfo: d.errorInfo && typeof d.errorInfo === "object"
    ? {
      kind: String(d.errorInfo.kind ?? "step-failed"),
      step: d.errorInfo.step ?? null,
      action: d.errorInfo.action ?? null,
      ...(cleanLayers(d.errorInfo.layers) ? { layers: cleanLayers(d.errorInfo.layers) } : {}),
      ...(typeof d.errorInfo.prompt === "string" ? { prompt: d.errorInfo.prompt.slice(0, 20) } : {}),
    }
    : { kind: "step-failed", step: null, action: null },
});

/** One row-scoped revoke through Playwright, shaped like the extension's: {data:{revoked,display,rowText}} or
 * {error, errorInfo}. `args` is revokeJobArgs' (row identity, expectations, buttons, domains), nothing of a key. */
export async function pwRevoke(
  home: string,
  args: Obj,
  o: PwOpts = {},
): Promise<Obj> {
  const x = await pwRun(home, { cmd: "revoke", args }, o, (o.seconds ?? 180) * 1000);
  if ("fail" in x) return x.fail;
  const d = x.d;
  if (d.ok === true && d.data && typeof d.data === "object") {
    const t = d.data as Obj;
    return {
      data: {
        revoked: t.revoked === true,
        display: typeof t.display === "string" ? t.display : null,
        rowText: typeof t.rowText === "string" ? t.rowText : null,
        ...(typeof t.by === "string" ? { by: t.by } : {}),
        confirmLost: t.confirmLost === true,
      },
    };
  }
  return errorOf(d);
}

/** The site's key list through Playwright, shaped like the extension's `keyrows` answer: {data:{status, rows}} or
 * {error, errorInfo}. Nothing is clicked; rows hold masked displays and ids the site shows, never a key. */
export async function pwRows(
  home: string,
  args: { url: string; domains: string[]; keyRe?: string },
  o: PwOpts = {},
): Promise<Obj> {
  const x = await pwRun(home, { cmd: "rows", ...args }, o, (o.seconds ?? 120) * 1000);
  if ("fail" in x) return x.fail;
  const d = x.d;
  if (d.ok === true && d.data && typeof d.data === "object") return { data: d.data };
  return errorOf(d);
}

/** Only the sign-in fields cross to the runner (no approvals, no store settings). */
export function signinPart(p: Record<string, unknown>): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const k of ["sign_in", "sign_up", "accept_terms", "email_codes", "magic_links", "consent"]) o[k] = p[k];
  return o;
}

/** The result of one Playwright get, shaped like the Keystand extension's: {key, check?} or {error, errorInfo}. */
export async function pwMint(
  home: string,
  job: PwJob,
  o: PwOpts = {},
): Promise<Obj> {
  const x = await pwRun(
    home,
    {
      site: job.site,
      label: job.label,
      recipe: isV2(job.recipe) ? job.recipe : v1ToV2(job.recipe),
      ...(job.perms?.length ? { perms: job.perms } : {}),
      ...(job.scopes && Object.keys(job.scopes).length ? { scopes: job.scopes } : {}),
      ...(job.profileEmail ? { profileEmail: job.profileEmail } : {}),
      ...(job.policy ? { policy: signinPart(job.policy) } : {}),
    },
    o,
    (o.seconds ?? 360) * 1000,
  );
  if ("fail" in x) return x.fail;
  const d = x.d;
  if (d.ok === true && typeof d.key === "string") {
    // the row the new key has on the site's keys page (masked display, ids the site shows): what the extension reports
    // too, so the ledger pins the row and a revoke can find it
    const pin = d.pin && typeof d.pin === "object" ? d.pin as Obj : null;
    const rows = pin && Array.isArray(pin.newRows)
      ? (pin.newRows as unknown[]).filter((x) => x && typeof x === "object")
      : [];
    return {
      key: d.key,
      ...(d.check ? { pwCheck: d.check } : {}),
      pw: true,
      ...(pin
        ? {
          newRows: rows.slice(0, 5),
          sawBefore: pin.sawBefore === true,
          rowDisplays: Array.isArray(pin.rowDisplays)
            ? (pin.rowDisplays as unknown[]).filter((x) => typeof x === "string").slice(0, 200)
            : [],
          ...(typeof pin.listUrl === "string" ? { listUrl: pin.listUrl } : {}),
        }
        : {}),
    };
  }
  return errorOf(d);
}
