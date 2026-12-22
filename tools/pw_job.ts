// The helper's Playwright runner (src/helper/pwjob.ts starts it): ONE get job in, ONE JSON line out.
//   stdin:  {"site","label","perms"?,"scopes"?,"profileEmail"?,"chromeDir"?,"keyRegex"?}
//   stdout: {"ok":true,"key":"…","check":"valid|invalid|unknown","steps":N}          (the key goes to the helper, nowhere else)
//        or {"error":"…","errorInfo":{"kind","step","action"}}                       (no key)
// It signs in if the page asks (the profile's own account), replays the recipe through the user's signed-in Chrome by the
// Playwright Extension, mints, and hands the key back on stdout once. It is not an agent surface: only the helper runs it,
// and the key is never printed anywhere else (stderr carries one redacted line at most).
import { getKey, type GetResult } from "./pw_get.ts";
import { connectExtension, endSession } from "./pw_connect.ts";
import { callEngine, type RevokeArgs, revokeRow } from "../src/playwright/revoke_row.ts";
import { buildCapsule, writeCapsule } from "../src/core/capsule.ts";
import { urlOn } from "../src/core/pyurl.ts";
import { cleanLayers, layersWords } from "../src/core/layers.ts";
import { loadEngineSource, type Named, settledList } from "../src/playwright/rows.ts";
import { cleanPolicy } from "./pw_signin.ts";
import { loadSigninFns } from "./pw_signin.ts";
import { emailCodeReader, magicLinkReader } from "./pw_gmail.ts";
import type { RevokeMail } from "../src/playwright/revoke_email.ts";

interface Job {
  site: string;
  label: string;
  recipe?: Record<string, unknown>;
  perms?: string[];
  scopes?: Record<string, string>;
  profileEmail?: string;
  chromeDir?: string;
  profileDirectory?: string;
  /** the helper's sign-in policy for this profile; missing or malformed = the strictest */
  policy?: unknown;
  /** the site's strict short-key regex (helper keyRegexFor), only for keys under the generic shape */
  keyRegex?: unknown;
}

/** The Chrome profile folder `keystand pair playwright` recorded in ~/.keystand/browser.json (the helper does not pass it). */
async function pairedProfile(named?: unknown): Promise<string | undefined> {
  // the helper says which paired profile the job is for
  if (typeof named === "string" && /^(Default|Profile \d{1,3})$/.test(named)) return named;
  try {
    const home = Deno.env.get("KEYSTAND_HOME") ?? `${Deno.env.get("HOME") ?? ""}/.keystand`;
    const p = JSON.parse(await Deno.readTextFile(`${home}/browser.json`))?.playwright?.profile;
    return typeof p === "string" && /^[A-Za-z0-9 ._-]{1,64}$/.test(p) ? p : undefined;
  } catch {
    return undefined;
  }
}

/** The Google account the paired Chrome profile is signed in to, from Chrome's own profile list (Local State); the
 * sign-in routine uses it to pick that exact account row, so it is needed for a site that signs in by Google. */
export async function pairedProfileEmail(chromeDir?: string, profile?: string): Promise<string | undefined> {
  try {
    const home = Deno.env.get("KEYSTAND_HOME") ?? `${Deno.env.get("HOME") ?? ""}/.keystand`;
    const all = JSON.parse(await Deno.readTextFile(`${home}/browser.json`)) ?? {};
    const b = [all.playwright, ...(Array.isArray(all.others) ? all.others : [])].find((p) =>
      p && (!profile || p.profile === profile)
    ) ?? all.playwright ?? {}; // a profile nobody paired: the default pairing's Chrome
    const prof = profile ?? b.profile;
    const dir = chromeDir ?? (typeof b.chromeDir === "string" && b.chromeDir ? b.chromeDir : null) ??
      (Deno.build.os === "darwin" ? `${Deno.env.get("HOME")}/Library/Application Support/Google/Chrome` : null) ??
      null;
    if (!dir || typeof prof !== "string") {
      return undefined;
    }
    const st = JSON.parse(await Deno.readTextFile(`${dir}/Local State`));
    const email = st?.profile?.info_cache?.[prof]?.user_name;
    return typeof email === "string" && /^[^@\s]{1,64}@[^@\s]{1,255}$/.test(email) ? email : undefined;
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
  extra: { layers?: unknown; prompt?: string; human?: string; budget?: boolean } = {},
): { error: string; errorInfo: { kind: string; step: number | null; action: string | null; [k: string]: unknown } } {
  const d = (detail ?? "").slice(0, 200);
  if (extra.budget && status === "signin-stopped") {
    // the pre-create budget (tools/pw_get.ts PRE_CREATE_BUDGET_MS): the run never reached its create click, so nothing was
    // made and running again is safe once the screen it stood on is done. The screen kind is a fixed word
    const screen = /^[a-z][a-z-]{1,30}$/.test(d) ? d : "unknown";
    return {
      error:
        `Keystand stopped after about 5 minutes without reaching the create button, on a screen it could not get past (${screen}): finish it in the open Chrome tab, then run the same command again`,
      errorInfo: { kind: "needs-login", step: null, action: screen },
    };
  }
  const screen = /^screen-([a-z-]{1,30})$/.exec(extra.human ?? "")?.[1];
  if (screen) {
    // engine_loop on: the reach loop met a screen that is a person's (a CAPTCHA, a phone, a card, a passkey, a password,
    // the person's own details). It stops before the create click, always: nothing was made, and running again is safe.
    return {
      error:
        `a screen only you can do is in the way (${screen}): do it in the open Chrome tab, then run the same command again`,
      errorInfo: { kind: "needs-login", step: null, action: screen },
    };
  }
  if (extra.human === "banner-accept-only") {
    // a banner that offers nothing but accept covers the control. Keystand never accepts one, and nothing was pressed on
    // the covered control (the create button included), so running again is safe once a person has dealt with it.
    return {
      error:
        "a banner that only offers accept covers the page (banner-accept-only): Keystand never accepts one; decide it in the open Chrome tab, then run the same command again",
      errorInfo: { kind: "needs-login", step: null, action: "banner-accept-only" },
    };
  }
  if (extra.human === "create-pressed") {
    // a create button pressed in place of the recipe's missing "open the form" control made a key at once
    // (src/playwright/alt_target.ts): the create has happened. Never a needs-login stop, never run again by itself.
    return {
      error:
        "the page's own create button made a key at once, before the recipe's create step (create-pressed): look at the site's key list in the open Chrome tab; do not run get again until you have",
      errorInfo: {
        kind: "post-create-code",
        step: steps ? steps - 1 : null,
        action: "create-pressed",
        createPressed: true,
        retry: false,
      },
    };
  }
  if (extra.human) {
    // an emailed code the run may not read, could not find or was refused: the person's. The create press may already have
    // happened, so this is NOT a needs-login stop: a caller that treats that as "sign in and run get again" would mint twice.
    const human = /^[a-z0-9-]{1,40}$/.test(extra.human) ? extra.human : "email-code";
    return {
      error:
        `the site asked for an emailed code Keystand could not use (${human}): the create button may already have been pressed, so look at the site's key list in the open Chrome tab and finish the code there; do not run get again until you have`,
      errorInfo: {
        kind: "post-create-code",
        step: steps ? steps - 1 : null,
        action: human,
        createPressed: true,
        retry: false,
      },
    };
  }
  if (extra.prompt) {
    // a native prompt the runner could not answer: the helper's own kind, the prompt's kind only
    return {
      error: d || "a native prompt stopped the run",
      errorInfo: { kind: "native-prompt", step: steps ? steps - 1 : null, action: null, prompt: extra.prompt },
    };
  }
  if (status === "needs-login") {
    return {
      // a new account's "fill in your last name" or "verify your email" is not a plain sign-in: say which it was
      error: (cleanLayers(extra.layers)?.page ?? "login") === "login"
        ? "the site wants a sign-in in the open Chrome tab: sign in there, then run the same command again"
        : `${
          layersWords(cleanLayers(extra.layers))
        }: deal with it in the open Chrome tab, then run the same command again`,
      errorInfo: { kind: "needs-login", step: null, action: null },
    };
  }
  if (status === "signin-stopped" && (d === "phone" || d === "onboarding")) {
    return {
      error: d === "phone"
        ? "the site asks for a phone number before it shows its keys (phone): do that in the open Chrome tab, then run the same command again"
        : "the site's first-time setup for a new account is in the way (onboarding): finish it in the open Chrome tab, then run the same command again",
      errorInfo: { kind: "needs-login", step: null, action: d },
    };
  }
  if (status === "signin-stopped" && (d === "survey" || d === "person-question")) {
    // nothing was created (the run never got past its first controls): running again is safe once the screen is done
    return {
      error: d === "survey"
        ? "the site's sign-up questions are in the way and Keystand had no generic answer for one (survey): answer them in the open Chrome tab, then run the same command again"
        : "the site asks for your own details before it shows its keys (person-question): fill them in the open Chrome tab, then run the same command again",
      errorInfo: { kind: "needs-login", step: null, action: d },
    };
  }
  if (status === "signin-stopped" && d === "policy") {
    return {
      error:
        "Keystand's sign-in stopped at a step your settings do not allow (policy): `keystand settings` shows them (a new account needs sign_up, an emailed link magic_links, an emailed code email_codes); or finish it in Chrome, then run the same command again",
      errorInfo: { kind: "needs-login", step: null, action: "signin" },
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
    errorInfo: {
      kind: minted ? "no-key" : "step-failed",
      step: steps ? steps - 1 : null,
      action: null,
      ...(extra.layers ? { layers: extra.layers } : {}),
    },
  };
}

/** How the run signed in, as the usage event's route word (core/telemetry_schema.ts ROUTES), from the sign-in routine's
 * fixed-word steps: a provider it pressed through, an emailed code or link, Chrome's autofill; "none" when it pressed
 * nothing. Never an address or page text. */
export function routeWord(steps: readonly string[] | null | undefined): string {
  const s = steps ?? [];
  const any = (re: RegExp) => s.some((x) => re.test(x));
  if (any(/^mail -> magic-link\/clicked/)) return "magic-link";
  if (any(/-> email-code\/(clicked|filled)/)) return "email-code";
  if (any(/-> autofill\/(clicked|filled)/)) return "autofill";
  for (const p of ["google", "github", "microsoft"]) {
    if (any(new RegExp(`^provider:${p} -> [a-z-]+/(clicked|native-click|filled|trusted)`))) return `sso-${p}`;
  }
  if (any(/-> sso\/(clicked|native-click)|^provider(:[a-z]+)? -> [a-z-]+\/(clicked|native-click|filled|trusted)/)) {
    return "sso-other";
  }
  return "none";
}

/** Why a failed run stopped, in one fixed word for the maintainers' dev log (the helper keeps it only when it is on its
 * closed lists: core/telemetry_schema.ts STOPS or DEV_STOPS). null for a run that did not fail. Never page text. */
export function stopWord(r: Pick<GetResult, "status" | "detail" | "layers" | "budget" | "midRecipe">): string | null {
  if (r.status === "minted" || r.status === "ran" || r.status === "canary-ok") return null;
  const word = (v: unknown) => typeof v === "string" && /^[a-z][a-z0-9-]{1,30}$/.test(v) ? v : null;
  if (r.status === "signin-stopped") return word(r.detail) ?? "unknown";
  if (r.status === "needs-login") return r.midRecipe ? "mid-recipe-signin" : cleanLayers(r.layers)?.page ?? "login";
  const page = cleanLayers(r.layers)?.page;
  if (page) return page;
  if (/\btarget not found\b/i.test(r.detail ?? "")) return "target-not-found";
  if (/\btime(d)? ?out\b/i.test(r.detail ?? "")) return "timeout";
  return "step-failed";
}

const siteOf = (raw: Record<string, unknown>): string | undefined =>
  typeof raw.site === "string" && /^[a-z0-9][a-z0-9-]{0,40}$/.test(raw.site) ? raw.site : undefined;

/** One `keystand revoke` job (the helper's `{cmd: "revoke", args}`): the one JSON answer and the exit code. `connect` is
 * the paired Chrome; tests hand in a page of their own and run everything else as it is. */
export async function revokeCommand(
  raw: Record<string, unknown>,
  connect: typeof connectExtension = connectExtension,
): Promise<{ out: Record<string, unknown>; code: number }> {
  const args = raw.args as RevokeArgs | undefined;
  if (!args || typeof args.url !== "string") {
    return {
      out: { error: "bad job: no revoke arguments", errorInfo: { kind: "bad-job", step: null, action: "revoke" } },
      code: 2,
    };
  }
  const engine = await loadEngineSource();
  if (!engine) {
    return {
      out: {
        error: "the runner's checkout has no extension/engine.js",
        errorInfo: { kind: "step-failed", step: null, action: "revoke" },
      },
      code: 1,
    };
  }
  let s;
  let ok = false;
  let forPerson = false;
  try {
    s = await connect({
      site: siteOf(raw),
      userDataDir: typeof raw.chromeDir === "string" ? raw.chromeDir : undefined,
      profileDirectory: await pairedProfile(raw.profileDirectory),
    });
    // deno-lint-ignore no-explicit-any
    const r = await revokeRow(s.page as any, engine, args, { mail: await revokeMail(s.page, args, raw) });
    if ("error" in r) {
      forPerson = r.errorInfo.kind === "needs-login";
      // method auto: the names of the controls it saw (words only) go into a capsule beside the dev log, when that is on
      if (r.errorInfo.method === "auto" && r.errorInfo.controls?.length) {
        const home = Deno.env.get("KEYSTAND_HOME") ?? `${Deno.env.get("HOME") ?? ""}/.keystand`;
        await writeCapsule(
          home,
          buildCapsule({
            domain: args.domains?.[0] ?? "unknown",
            step: null,
            goal: "revoke",
            status: "error",
            where: "keys",
            stop: r.errorInfo.why ?? null,
            snap: { controls: r.errorInfo.controls, counts: {}, inputKinds: [], signs: {} },
          }),
        ).catch(() => {});
      }
      return { out: r, code: 1 };
    }
    ok = true;
    return { out: { ok: true, data: r }, code: 0 };
  } catch (e) {
    const m = String((e as Error)?.message ?? e).replace(/\s+/g, " ").slice(0, 160);
    return {
      out: {
        error: `the Playwright revoke failed: ${m}`,
        errorInfo: { kind: "step-failed", step: null, action: "revoke" },
      },
      code: 1,
    };
  } finally {
    // closed; left open only when the site wants a sign-in there
    if (s) await endSession(s, ok, forPerson).catch(() => {});
  }
}

async function runRevoke(raw: Record<string, unknown>): Promise<void> {
  const r = await revokeCommand(raw);
  out(r.out);
  Deno.exit(r.code);
}

/** The site's own key list as the page shows it (what `keystand match` reads): masked displays, ids and row text, no key.
 * Nothing is clicked. The same answer the extension's `keyrows` job gives: {data:{status, rows}}. */
async function runRows(raw: Record<string, unknown>): Promise<void> {
  const url = typeof raw.url === "string" ? raw.url : "";
  const domains = Array.isArray(raw.domains) ? raw.domains.filter((d): d is string => typeof d === "string") : [];
  const keyRe = typeof raw.keyRe === "string" && raw.keyRe.length <= 1200 ? raw.keyRe : undefined;
  const str = (v: unknown) => typeof v === "string" && v && v.length <= 400 ? v : null;
  const button = str(raw.rowButton), selector = str(raw.rowButtonSelector), label = str(raw.label);
  const named: Named | null = label && (button || selector) ? { label, button, selector } : null;
  const engine = await loadEngineSource();
  if (!url || !domains.length || !urlOn(url, domains) || !engine) {
    out({ error: "bad rows job", errorInfo: { kind: "bad-job", step: null, action: "rows" } });
    Deno.exit(2);
  }
  let s;
  let code = 1;
  let done = false; // the list was read
  let forPerson = false; // the site wants a sign-in: that page is left for the person
  try {
    s = await connectExtension({
      site: siteOf(raw),
      userDataDir: typeof raw.chromeDir === "string" ? raw.chromeDir : undefined,
      profileDirectory: await pairedProfile(raw.profileDirectory),
    });
    const page = s.page;
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    // deno-lint-ignore no-explicit-any
    const call = (o: unknown) => callEngine<any>(page as any, engine, "listKeyRows", o).catch(() => null);
    const rows = await settledList(
      // deno-lint-ignore no-explicit-any
      page as any,
      async () => {
        const r = await call({ pageOnly: true, ...(keyRe ? { keyRe } : {}) });
        return Array.isArray(r) ? r : null;
      },
      named,
    );
    if (!urlOn(page.url(), domains)) {
      forPerson = true; // sent off the site: a provider's sign-in
      out({ ok: true, data: { status: "off" } });
    } else if (await callEngine<boolean>(page as never, engine, "looksLikeLogin", null).catch(() => false)) {
      forPerson = true;
      out({ ok: true, data: { status: "needs-login" } });
    } else {
      out({ ok: true, data: { status: "ok", complete: !!rows, rows: rows ?? [] } });
      done = true;
    }
    code = 0;
    return;
  } catch (e) {
    const m = String((e as Error)?.message ?? e).replace(/\s+/g, " ").slice(0, 160);
    out({
      error: `the Playwright rows read failed: ${m}`,
      errorInfo: { kind: "step-failed", step: null, action: "rows" },
    });
    code = 1;
    return;
  } finally {
    if (s) await endSession(s, done, forPerson).catch(() => {}); // Deno.exit skips a finally: exit only after the tabs are dealt with
    Deno.exit(code);
  }
}

if (import.meta.main) await main();

export async function main(): Promise<void> {
  let job: Job;
  let raw: Record<string, unknown> = {};
  try {
    raw = JSON.parse(new TextDecoder().decode(await new Response(Deno.stdin.readable).arrayBuffer()));
    if (raw.cmd === "revoke") await runRevoke(raw);
    if (raw.cmd === "rows") await runRows(raw);
    job = raw as unknown as Job;
    if (!/^[a-z0-9][a-z0-9-]{0,40}$/.test(job.site) || !/^[A-Za-z0-9._-]{1,128}$/.test(job.label)) {
      throw new Error("bad site or label");
    }
    // never fall back to a file: the helper resolved this recipe (signature, domain ceiling, block list)
    if (!job.recipe || typeof job.recipe !== "object" || job.recipe.site !== job.site) {
      throw new Error("the job carries no recipe for this site");
    }
  } catch (e) {
    out({ error: `bad job: ${(e as Error).message}`, errorInfo: { kind: "bad-job", step: null, action: null } });
    Deno.exit(2);
  }
  let key: string | null = null;
  let idPart: string | null = null; // a two-part key's id (keyParts): on the same pipe as the key, nowhere else
  try {
    const r = await getKey({
      site: job.site,
      label: job.label,
      recipe: job.recipe,
      mode: "extension",
      profileEmail: job.profileEmail ?? (await pairedProfileEmail(job.chromeDir, job.profileDirectory)),
      chromeDir: job.chromeDir,
      profileDirectory: job.profileDirectory ?? (await pairedProfile()),
      perms: job.perms?.length ? job.perms : undefined,
      scopes: job.scopes && Object.keys(job.scopes).length ? job.scopes : undefined,
      keyRegex: typeof job.keyRegex === "string" && job.keyRegex.length <= 300 ? job.keyRegex : null,
      policy: cleanPolicy(job.policy),
      mint: true,
      keepTabOnFailure: true,
      // the helper stores the key (reuse, ledger, stores): nothing is delivered from here
      deliver: (_s, _l, k, parts) => {
        key = k;
        idPart = parts?.id ?? null;
        return Promise.resolve({ ok: true });
      },
    });
    if (key) {
      out({
        ok: true,
        key,
        ...(idPart ? { parts: { id: idPart } } : {}),
        check: r.check ?? "unknown",
        steps: r.steps,
        ...(r.account ? { account: r.account } : {}),
        route: routeWord(r.signin),
        ...(r.terms ? { terms: r.terms } : {}),
        ...(r.pin ? { pin: r.pin } : {}),
        ...(r.siteKeyIdHint ? { siteKeyIdHint: r.siteKeyIdHint } : {}),
        ...(r.checkVars ? { checkVars: r.checkVars } : {}),
        ...(r.rehearsal ? { rehearsal: r.rehearsal } : {}),
        ...(r.termsSeen ? { termsSeen: r.termsSeen } : {}),
      });
      Deno.exit(0);
    }
    out({
      ...errorFor(r.status, r.detail, r.steps, r.status === "minted" || r.status === "ran", {
        layers: r.layers,
        prompt: r.prompt,
        human: r.human,
        budget: r.budget,
      }),
      // what the run did about the account and the terms before it failed: the helper keeps them on the pending row
      ...(r.account ? { account: r.account } : {}),
      ...(r.terms ? { terms: r.terms } : {}),
      // fixed words for the maintainers' dev log (the helper checks them against closed lists)
      route: routeWord(r.signin),
      ...(stopWord(r) ? { stop: stopWord(r) } : {}),
      ...(r.termsSeen ? { termsSeen: r.termsSeen } : {}),
    });
    Deno.exit(1);
  } catch (e) {
    const m = String((e as Error)?.message ?? e).replace(/\s+/g, " ").slice(0, 200);
    out({ error: `the Playwright run failed: ${m}`, errorInfo: { kind: "step-failed", step: null, action: null } });
    Deno.exit(1);
  }
}

/** The mail readers for a delete the site finishes by an emailed confirmation (`revoke.emailConfirm`): the sign-in readers
 * (tools/pw_gmail.ts), each only while the person's own setting allows it (email_codes for a code, magic_links for a link;
 * no policy on the job = neither). They read the paired profile's own Gmail tab, as a sign-in does: the recipe's sender on
 * the recipe's domains, after our press, nothing else. null = no reader: the delete ends "pressed, not proven". */
export async function revokeMail(
  page: unknown,
  args: RevokeArgs,
  raw: Record<string, unknown>,
): Promise<RevokeMail | null> {
  if (args.emailConfirm == null) return null;
  const policy = cleanPolicy(raw.policy);
  if (!policy.email_codes && !policy.magic_links) return null;
  const email = typeof raw.profileEmail === "string" && raw.profileEmail ? raw.profileEmail : await pairedProfileEmail(
    typeof raw.chromeDir === "string" ? raw.chromeDir : undefined,
    await pairedProfile(raw.profileDirectory),
  );
  if (!email) return null;
  // deno-lint-ignore no-explicit-any
  const tab = async () => await (page as any).context().newPage();
  return {
    ...(policy.email_codes ? { code: emailCodeReader(tab, args.domains, email) } : {}),
    ...(policy.magic_links
      ? {
        link: magicLinkReader(
          tab,
          await loadSigninFns(new URL("../extension/", import.meta.url)),
          args.domains,
          email,
        ),
      }
      : {}),
  };
}
