// A get through Playwright instead of the Keystand extension (docs/browser-backend.md). The helper does everything it does
// for an extension mint (reuse, approval, ledger, stores, check); only the browser step differs: this starts the runner
// (keystand-playwright, or tools/pw_job.ts under deno in the checkout `keystand pair playwright --runner` recorded, when
// this process may run that) with one job on stdin and reads one JSON line back. The runner needs playwright-core, which the compiled binaries do not carry (zero dependencies).
// The key comes back on the pipe once, into this process's memory: never a command line, never the child's environment,
// never a log. The child's environment is built from scratch (a short allowlist), not inherited.
import { isRevokeWhy } from "../core/revoke_why.ts";
import { partValueOk } from "../core/recipe/parts.ts";
import { type BrowserConfig, chromeAccount, pwPairings, readBrowser } from "../cli/browser.ts";
import { outputOf, resolveBin } from "./stores/runner.ts";
import { v1ToV2 } from "../core/recipe/convert.ts";
import { isV2 } from "../core/recipe/types.ts";
import { cleanLayers } from "../core/layers.ts";
import { PW_TOKEN_ENV } from "../core/pwtoken.ts";
import { ACCOUNT_WORDS } from "../core/signin.ts";
import { saveTermsRecord } from "../playwright/terms_record.ts";
import { noticesOf } from "../core/notices.ts";
import { SITE_KEY_ID_RE } from "../core/facts.ts";
import { accountWord, DEV_STOPS, ROUTES, STOPS } from "../core/telemetry_schema.ts";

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
  /** the site's strict key regex when it vouches for keys under the generic shape (Segmind's 19): the runner reads those */
  keyRegex?: string | null;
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
  // Linux: a runner that has to start Chrome (it was closed) needs the desktop session, or Chrome opens nothing
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
  "XDG_RUNTIME_DIR",
  "DBUS_SESSION_BUS_ADDRESS",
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

/** The OS or this process's permissions refused to start the program (not allowed, not there, its folder gone). */
const neverStarted = (e: unknown) =>
  e instanceof Deno.errors.NotCapable || e instanceof Deno.errors.PermissionDenied || e instanceof Deno.errors.NotFound;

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
  let hard: ReturnType<typeof setTimeout> | undefined;
  const kill = (sig: Deno.Signal) => {
    try {
      p.kill(sig);
    } catch { /* gone */ }
  };
  const timer = setTimeout(() => {
    timedOut = true;
    // asked to stop first, so the runner can close its tabs; killed if it hasn't gone in a few seconds
    kill(Deno.build.os === "windows" ? "SIGKILL" : "SIGTERM");
    hard = setTimeout(() => kill("SIGKILL"), 8000);
  }, o.ms);
  const w = p.stdin.getWriter();
  await w.write(new TextEncoder().encode(o.stdin));
  await w.close();
  const r = await outputOf(p);
  clearTimeout(timer);
  clearTimeout(hard);
  return {
    out: new TextDecoder().decode(r.stdout),
    err: new TextDecoder().decode(r.stderr),
    code: r.code,
    timedOut,
  };
};

/** The paired Chrome profile a run uses. `named` is what the user said (`--profile`); `made` is the profile a key's
 * ledger row says made it (a revoke and `match` run there and nowhere else). A folder name means that pairing. An email
 * means the one pairing that recorded it at pairing time AND whose Chrome profile is signed in as it now; a pairing with
 * no recorded account never matches an email. Anything else is refused: never another Chrome, never "the only one". */
export async function pwProfileFor(
  cfg: BrowserConfig,
  o: { named?: string | null; made?: string | null; account?: string | null },
  signedIn: (profile: string, chromeDir: string | null) => Promise<string | null> = chromeAccount,
): Promise<{ profile: string | null } | { error: string }> {
  const all = pwPairings(cfg);
  const list = () => all.map((p) => p.account ?? p.profile).join(", ");
  const pairWith = (name: string) =>
    `keystand pair playwright --profile ${
      /^(Default|Profile \d{1,3}|[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190})$/.test(name)
        ? `"${name}"`
        : "<email or folder>"
    }`;
  const find = async (name: string) => {
    const n = name.toLowerCase();
    if (!n.includes("@")) return all.find((p) => p.profile.toLowerCase() === n) ?? null;
    const hits = [];
    for (const p of all) {
      if (p.account?.toLowerCase() !== n) continue;
      if ((await signedIn(p.profile, p.chromeDir ?? null))?.toLowerCase() === n) hits.push(p);
    }
    return hits.length === 1 ? hits[0] : null;
  };
  if (o.account) {
    // `get --account`: the run may only happen in the Chrome that is verifiably that account
    if (!o.account.includes("@")) {
      return {
        error: "with Playwright, --account can only be checked as the email a paired Chrome profile is signed in as, " +
          "so nothing was run: keystand get <site> --profile <email>",
      };
    }
    const p = await find(o.account);
    if (!p) {
      return {
        error:
          `no Playwright pairing is verifiably signed in as that account (paired: ${list()}), so nothing was run: ${
            pairWith(o.account)
          }`,
      };
    }
    if (o.named && (await find(o.named))?.profile !== p.profile) {
      return { error: "--profile and --account are not the same paired Chrome, so nothing was run" };
    }
    return { profile: p.profile };
  }
  let made: string | null = null;
  if (o.made) {
    const p = await find(o.made);
    if (!p) {
      return { error: `this key was made in Chrome ${o.made}, which isn't paired any more: ${pairWith(o.made)}` };
    }
    made = p.profile;
  }
  if (o.named) {
    const p = await find(o.named);
    if (!p) {
      return {
        error: `no Playwright pairing for that Chrome profile (paired: ${list()}), so nothing was run: ${
          pairWith(o.named)
        }`,
      };
    }
    if (made && made !== p.profile) {
      return { error: `this key was made in Chrome ${o.made}, not the profile named: leave --profile out` };
    }
    return { profile: p.profile };
  }
  if (made) return { profile: made };
  if (o.made === null && all.length > 1) {
    return {
      error:
        `this key's record doesn't say which Chrome made it, and several are paired (${list()}), so nothing was run. ` +
        "If you know which one made it, say so: --profile <email>",
    };
  }
  return { profile: cfg.playwright?.profile ?? null };
}

type PwOpts = {
  /** the paired Chrome profile folder to run in; absent = the default pairing */
  profile?: string | null;
  /** the site a revoke or rows read is for: its run closes the tab an earlier run for that site stopped on */
  site?: string;
  seconds?: number;
  spawn?: Spawn;
  env?: (n: string) => string | undefined;
  findBin?: () => Promise<string | null>;
  /** the person's sign-in policy (jobPolicy): a revoke sends its mail part only for a recipe with revoke.emailConfirm */
  policy?: Record<string, unknown>;
};

const findRunnerBin = () => resolveBin("keystand-playwright");

/** Does that Chrome answer to its token (or to `token`)? For `keystand pair playwright`. null: no runner to ask with. */
export async function pwPing(
  o: { profile: string; chromeDir: string | null; token: string | null },
  home: string,
): Promise<boolean | null> {
  try {
    const bin = await findRunnerBin();
    if (!bin) return null;
    const p = new Deno.Command(bin, {
      args: ["ping"],
      cwd: home,
      clearEnv: true,
      env: childEnv((n) => {
        try {
          return Deno.env.get(n);
        } catch {
          return undefined;
        }
      }),
      stdin: "piped",
      stdout: "null",
      stderr: "null",
      signal: AbortSignal.timeout(45_000),
    }).spawn();
    const w = p.stdin.getWriter();
    await w.write(new TextEncoder().encode(JSON.stringify({
      profile: o.profile,
      ...(o.chromeDir ? { chromeDir: o.chromeDir } : {}),
      ...(o.token ? { token: o.token } : {}),
    })));
    await w.close();
    return (await p.status).success;
  } catch {
    return null;
  }
}

/** Starts the runner with one payload on stdin; its one JSON line back, or the failure result to return as is. */
async function pwRun(
  home: string,
  payload: Obj,
  o: PwOpts,
  ms: number,
): Promise<{ d: Obj } | { fail: Obj }> {
  const cfg = await readBrowser(home);
  const pw = o.profile ? pwPairings(cfg).find((p) => p.profile === o.profile) : cfg.playwright;
  if (o.profile && !pw) return { fail: fail("that Chrome profile is not paired (keystand pair list)", "bad-job") };
  const stdin = pw && JSON.stringify({
    ...payload,
    profileDirectory: pw.profile,
    ...(pw.chromeDir ? { chromeDir: pw.chromeDir } : {}),
  });
  const start = async (cmd: string, args: string[], cwd: string) => {
    try {
      return await (o.spawn ?? realSpawn)(cmd, args, {
        cwd,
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
        stdin: stdin!,
        ms,
      });
    } catch (e) {
      if (neverStarted(e)) return null;
      throw e;
    }
  };
  // A checkout recorded at pairing (development), else the keystand-playwright binary installed beside the helper. The
  // installed helper may not run a recorded deno (no --allow-run for it), and a checkout can move: only when the process
  // never started, so nothing has run yet, the job goes to the binary.
  let r = pw?.runner
    ? await start(pw.runner.deno, ["run", "-A", "--no-prompt", "tools/pw_job.ts"], pw.runner.dir)
    : null;
  if (pw && !r) {
    const bin = await (o.findBin ?? findRunnerBin)();
    if (bin) r = await start(bin, [], home);
  }
  if (!r) {
    // `neverRan`: no process was started at all, so nothing was clicked. A get drops its pending row on this and on
    // nothing a runner says: errorOf() below never copies the field from the runner's answer.
    return {
      fail: {
        neverRan: true,
        ...fail(
          pw?.runner
            ? "this Playwright pairing runs from a Keystand checkout, which this helper can't start, and keystand-playwright " +
              "could not be run: reinstall Keystand (it ships beside `keystand`), then run `keystand start`"
            : "the browser is Playwright but keystand-playwright was not found: run `keystand pair playwright` in your terminal " +
              "and it will offer to add it",
          "no-runner",
        ),
      },
    };
  }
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

/** What the runner says it did, as the job's trace: the account word, the sign-in route and why the run stopped, each a
 * fixed word from a closed list (core/telemetry_schema.ts cleanTrace checks them again). A stop the usage event's list
 * does not know (a new account's screen, the pre-create budget) goes only to the maintainers' dev log (dev_stop). */
export const traceOf = (d: Obj): { trace?: Obj } => {
  const account = accountWord(d.account);
  const route = inList(ROUTES, d.route) ? d.route as string : null;
  const stop = inList(STOPS, d.stop) ? d.stop as string : null;
  const devStop = !stop && inList(DEV_STOPS, d.stop) ? d.stop as string : null;
  const t: Obj = {
    ...(account ? { account } : {}),
    ...(route ? { route } : {}),
    ...(stop ? { stop } : {}),
    ...(devStop ? { dev_stop: devStop } : {}),
  };
  return Object.keys(t).length ? { trace: t } : {};
};
const inList = (l: readonly string[], v: unknown): boolean => typeof v === "string" && l.includes(v);

/** The simple finder's report cut to fixed words and a number (src/core/rowfind.ts): tool names, a score, a flag. */
export function cleanFound(v: any): { tools: string[]; by: string; score: number; clear: boolean } | null {
  if (!v || typeof v !== "object" || !Array.isArray(v.tools)) return null;
  const tool = (x: unknown) =>
    ["id", "name-whole", "name-cut", "name", "mask", "new-row", "only-row"].includes(String(x));
  const score = Number(v.score);
  return {
    tools: v.tools.filter(tool).map(String),
    by: tool(v.by) ? String(v.by) : "",
    score: Number.isFinite(score) ? Math.min(1, Math.max(0, score)) : 0,
    clear: v.clear === true,
  };
}

/** The similarity rule's report cut to its fixed shape (src/core/similarity.ts): an action word, scores, signal names, and
 * for the top row its fingerprint, its own words (the page's text, a key-like token already masked there) and its date. */
export function cleanSimilar(x: unknown): Obj | null {
  if (!x || typeof x !== "object") return null;
  const o = x as Obj;
  const row = (r: unknown, full: boolean): Obj | null => {
    if (!r || typeof r !== "object") return null;
    const v = r as Obj;
    const score = typeof v.score === "number" && v.score >= 0 && v.score <= 1 ? Math.round(v.score * 100) / 100 : null;
    if (score === null) return null;
    return {
      score,
      signals: (Array.isArray(v.signals) ? v.signals : []).filter((t) =>
        typeof t === "string" && /^[a-z-]{1,24}$/.test(t)
      )
        .slice(0, 16),
      ...(full
        ? {
          fp: typeof v.fp === "string" && /^[0-9a-f]{8}$/.test(v.fp) ? v.fp : null,
          words: typeof v.words === "string" ? v.words.replace(/\s+/g, " ").slice(0, 140) : "",
          display: typeof v.display === "string" ? v.display.slice(0, 60) : null,
          date: typeof v.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v.date) ? v.date : null,
        }
        : {}),
    };
  };
  const action = ["delete", "ask", "tie", "none"].includes(String(o.action)) ? String(o.action) : null;
  const top = row(o.top, true);
  return action ? { action, top, second: row(o.second, false) } : null;
}

/** The runner's reason code and control names (src/core/revoke_why.ts): a fixed word, and short names cut to plain words. */
const whyOf = (v: Obj | null | undefined): Obj => ({
  ...(isRevokeWhy(v?.why) ? { why: v!.why } : {}),
  ...(v?.method === "auto" ? { method: "auto" } : {}),
  ...(Array.isArray(v?.controls)
    ? {
      controls: v!.controls.slice(0, 12).map((x: unknown) =>
        String(x ?? "").replace(/[^\p{L}\p{N} ()'-]+/gu, " ").trim().slice(0, 40)
      ),
    }
    : {}),
});

export const errorOf = (d: Obj): Obj => ({
  ...traceOf(d),
  // a failed run's account and terms (a sign-up proven before a later step failed): the helper writes them on the pending
  // row it leaves (phase4.ts failedRunHistory). Fixed words and a terms page's address on the recipe's domains only
  ...signinEvents(d),
  error: typeof d.error === "string" ? d.error.slice(0, 240) : "the Playwright run failed",
  errorInfo: d.errorInfo && typeof d.errorInfo === "object"
    ? {
      kind: String(d.errorInfo.kind ?? "step-failed"),
      step: d.errorInfo.step ?? null,
      action: d.errorInfo.action ?? null,
      ...(cleanLayers(d.errorInfo.layers) ? { layers: cleanLayers(d.errorInfo.layers) } : {}),
      ...(typeof d.errorInfo.prompt === "string" ? { prompt: d.errorInfo.prompt.slice(0, 20) } : {}),
      ...(cleanSimilar(d.errorInfo.similar) ? { similar: cleanSimilar(d.errorInfo.similar) } : {}),
      ...(cleanFound(d.errorInfo.found) ? { found: cleanFound(d.errorInfo.found) } : {}),
      ...whyOf(d.errorInfo),
      ...(Array.isArray(d.errorInfo.candidates)
        ? { candidates: d.errorInfo.candidates.slice(0, 8).map((x: unknown) => String(x ?? "").slice(0, 80)) }
        : {}),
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
  const x = await pwRun(
    home,
    {
      cmd: "revoke",
      args,
      ...(o.site ? { site: o.site } : {}),
      // only a recipe whose delete ends with an emailed confirmation carries the mail settings (email_codes, magic_links)
      ...(o.policy && args.emailConfirm ? { policy: signinPart(o.policy) } : {}),
    },
    o,
    (o.seconds ?? 180) * 1000,
  );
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
        ...(t.expireSet === true ? { expireSet: true } : {}),
        ...(cleanSimilar(t.similar) ? { similar: cleanSimilar(t.similar) } : {}),
        ...(cleanFound(t.found) ? { found: cleanFound(t.found) } : {}),
        ...(t.alreadyGone === true ? { alreadyGone: true } : {}),
        ...(t.unverified === true && t.emailPending === true ? { emailPending: true } : {}),
        ...(t.unverified === true ? { unverified: true } : {}),
        ...(["request", "list", "unverified"].includes(String(t.proof)) ? { proof: String(t.proof) } : {}),
        ...(isRevokeWhy(t.why) ? { why: t.why } : {}),
      },
    };
  }
  return errorOf(d);
}

/** The site's key list through Playwright, shaped like the extension's `keyrows` answer: {data:{status, rows}} or
 * {error, errorInfo}. Nothing is clicked; rows hold masked displays and ids the site shows, never a key. */
export async function pwRows(
  home: string,
  args: {
    url: string;
    domains: string[];
    keyRe?: string;
    /** our key's name on the site and the recipe's row control: a keys list with no table and no masks is read by them */
    label?: string;
    rowButton?: string;
    rowButtonSelector?: string;
  },
  o: PwOpts = {},
): Promise<Obj> {
  const x = await pwRun(
    home,
    { cmd: "rows", ...args, ...(o.site ? { site: o.site } : {}) },
    o,
    (o.seconds ?? 120) * 1000,
  );
  if ("fail" in x) return x.fail;
  const d = x.d;
  if (d.ok === true && d.data && typeof d.data === "object") return { data: d.data };
  return errorOf(d);
}

/** Only the sign-in fields cross to the runner (no approvals, no store settings). */
export function signinPart(p: Record<string, unknown>): Record<string, unknown> {
  const o: Record<string, unknown> = {};
  for (const k of ["sign_in", "sign_up", "accept_terms", "email_codes", "magic_links", "consent"]) o[k] = p[k];
  o.age_confirmed = p.age_confirmed === true;
  // which providers the person lets Keystand use: it only narrows what the runner tries
  if (Array.isArray(p.sso_providers)) o.sso_providers = p.sso_providers.filter((x) => typeof x === "string");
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
      ...(job.keyRegex ? { keyRegex: job.keyRegex } : {}),
    },
    o,
    (o.seconds ?? 360) * 1000,
  );
  if ("fail" in x) return x.fail;
  const d = x.d;
  // what the sign-up asked for, kept on this machine only (cleaned again here; never fails the get)
  if (d.termsSeen) await saveTermsRecord(home, job.site, d.termsSeen);
  if (d.ok === true && typeof d.key === "string") {
    // the row the new key has on the site's keys page (masked display, ids the site shows): what the extension reports
    // too, so the ledger pins the row and a revoke can find it
    const pin = d.pin && typeof d.pin === "object" ? d.pin as Obj : null;
    const rows = pin && Array.isArray(pin.newRows)
      ? (pin.newRows as unknown[]).filter((x) => x && typeof x === "object")
      : [];
    // a two-part key's id (keyParts): handed on beside the key and taken out of everything else the run reports (the
    // site's list shows it in the key's row, and the ledger keeps rows): never a row text, an id or a URL in a result
    const idPart = d.parts && typeof d.parts === "object" && partValueOk((d.parts as Obj).id)
      ? String((d.parts as Obj).id)
      : null;
    return withoutPart(idPart, {
      key: d.key,
      ...(d.check ? { pwCheck: d.check } : {}),
      pw: true,
      // signed up, signed in, already had a session or unknown: for the key's history (core/signin.ts)
      ...signinEvents(d),
      ...traceOf(d),
      ...(d.rehearsal && typeof d.rehearsal === "object"
        ? {
          rehearsal: {
            found: (d.rehearsal as Obj).found === true,
            url: typeof (d.rehearsal as Obj).url === "string" ? (d.rehearsal as Obj).url : null,
          },
        }
        : {}),
      ...(d.checkVars && typeof d.checkVars === "object" ? { checkVars: d.checkVars } : {}),
      // a fixed notice kind from the runner (a card-free trial started): the kind only, never page words
      ...(noticesOf(d.notices ?? []).length ? { notice: noticesOf(d.notices ?? [])[0] } : {}),
      ...(typeof d.siteKeyIdHint === "string" && SITE_KEY_ID_RE.test(d.siteKeyIdHint)
        ? { siteKeyIdHint: d.siteKeyIdHint }
        : {}),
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
    });
  }
  return errorOf(d);
}

/** The mint result with a two-part key's id only in `idPart`: every other string that holds it loses it, and a site key
 * id that was it is dropped. With no id part the result is returned as it is. */
export function withoutPart(idPart: string | null, r: Obj): Obj {
  if (!idPart) return r;
  const scrub = (x: unknown): unknown =>
    typeof x === "string"
      ? x.split(idPart).join("[ID]")
      : Array.isArray(x)
      ? x.map(scrub)
      : x && typeof x === "object"
      ? Object.fromEntries(Object.entries(x as Obj).map(([k, v]) => [k, scrub(v)]))
      : x;
  const { key, ...rest } = r;
  const hint = rest.siteKeyIdHint;
  const out = scrub(rest) as Obj;
  if (typeof hint === "string" && hint.includes(idPart)) delete out.siteKeyIdHint;
  return { ...out, key, idPart };
}

/** What the runner says about the account and any terms it accepted, as the extension's history events. */
export function signinEvents(d: Obj): { signin?: Obj[] } {
  const e: Obj[] = [];
  if (typeof d.account === "string" && Object.hasOwn(ACCOUNT_WORDS, d.account)) {
    e.push({ event: "account", how: d.account });
  }
  if (typeof d.terms === "string" && d.terms) e.push({ event: "terms accepted", url: d.terms });
  return e.length ? { signin: e } : {};
}
