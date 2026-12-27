// One site's key through Playwright, end to end:  deno run -A tools/pw_get.ts <site> [--label L] [--fresh|--extension] [--profile EMAIL] [--perm P]... [--yes]
//   sign in (the recipe's SSO, the profile's own account) if the page asks  ->  replay the recipe  ->  mint (only with --yes)
//   ->  the recipe's check  ->  hand the key to `keystand add --stdin` (ledger, stores, label) through a pipe.
// Without --yes it is a canary: it replays up to the create button and stops. The key is never printed or put on a command line.
import { declineBanners } from "../src/playwright/layers.ts";
import { planRecipe } from "../src/playwright/plan.ts";
import { type PwPage, runPlan, type RunResult, setupPath } from "../src/playwright/run.ts";
import { connectExtension, endSession, launchFresh, type Session } from "./pw_connect.ts";
import {
  acceptTermsGate,
  accountOf,
  type AccountOutcome,
  ageGateSteps,
  cleanPolicy,
  DENY_POLICY,
  finishTermsPage,
  loadSigninFns,
  pressPrefilledSetup,
  providersFor,
  type SigninPolicy,
  signInSSO,
  termsTextShown,
} from "./pw_signin.ts";
import { checkNewKey, type CheckVerdict } from "./pw_check.ts";
import { emailCodeReader, magicLinkReader } from "./pw_gmail.ts";
import type { SigninMail } from "./pw_signin.ts";
import { jobPolicy } from "../src/helper/policy.ts";
import {
  ADVANCE,
  BLOCK,
  isApplication,
  isWaitlist,
  nextMove,
  SKIP,
  STAY,
  welcomeValues,
} from "../src/playwright/welcome.ts";
import { pickAnswer } from "../src/playwright/reach.ts";
import { classifyScreen, topicOf } from "../src/playwright/screen.ts";
import { type SnapNode, type SnapPage, takeSnapshot } from "../src/playwright/snapshot.ts";
import { urlOn } from "../src/core/pyurl.ts";
import { defaultLabel } from "../src/core/labels.ts";
import * as fs from "../src/core/fs.ts";
import { loopMode, shadowOn } from "../src/core/engineloop.ts";
import { type FinishOut, finishSignUp, SOFT_STOP } from "../src/playwright/signup_reach.ts";
import { pageIO, type ReachPage } from "../src/playwright/reach_page.ts";
import { logEngineShadow, logSignin } from "../src/playwright/loop_log.ts";
import { saveTermsRecord, type TermsRecord, termsWatch } from "../src/playwright/terms_record.ts";

/** Classifier shadow log: on a machine where ~/.keystand/classifier-shadow.jsonl exists, one line per look, comparing what
 * decides today with what the combined classifier says. A site name and fixed words only; never an address or page text. */
async function logShadow(site: string, looks: RunResult["shadow"]): Promise<void> {
  if (!looks?.length) return;
  try {
    const home = Deno.env.get("KEYSTAND_HOME") ?? `${Deno.env.get("HOME") ?? ""}/.keystand`;
    const f = `${home}/classifier-shadow.jsonl`;
    await Deno.stat(f);
    const ts = new Date().toISOString();
    await Deno.writeTextFile(f, looks.map((l) => JSON.stringify({ ts, site, ...l }) + "\n").join(""), { append: true });
  } catch { /* not turned on */ }
}

const ROOT = new URL("../", import.meta.url); // a URL, so it is right on Windows too

/** What the sign-in routine calls a new account's own questions when it has no route for them: such a page, when it is
 * a first-time page (`firstTimePage`), goes to the welcome answers. "no-submit": the page's Continue is greyed until its
 * questions are answered (Mem0 serves them at /login). */
export const FIRST_TIME_REASONS = /^(sso-no-effect|no-route|too-many-steps|no-submit)$/;
/** This run pressed the site's provider button (in the page or with a real click): what it lands on next may be a new
 * account's finish step. */
export const pressedProvider = (steps: readonly string[]): boolean =>
  steps.some((x) => /-> sso\/(clicked|native-click)/.test(x));

export interface GetOpts {
  /** leave the tab open when the run fails, so a person can see the page it stopped on */
  keepTabOnFailure?: boolean;
  site: string;
  /** the resolved recipe (v2). Without one the checkout's recipes/v2 file is read: dev tools only */
  recipe?: Record<string, unknown>;
  label?: string;
  mode: "fresh" | "extension";
  profileEmail?: string;
  /** Chrome's own user-data folder when it is not the standard one (the pairing records it) */
  chromeDir?: string;
  /** the Chrome profile folder ("Profile 17") whose Playwright Extension to use (default: the folder `keystand pair playwright` recorded, else Default) */
  profileDirectory?: string;
  perms?: string[];
  /** values for {scope:name} placeholders (the site's organization, project) */
  scopes?: Record<string, string>;
  /** the site's strict short-key regex (the helper's, patterns/<site>.json), for a key under the generic shape */
  keyRegex?: string | null;
  mint: boolean;
  /** the sign-in policy for this profile (the helper's jobPolicy); none = the strictest: no sign-in at all */
  policy?: SigninPolicy;
  /** receives the key; default: `keystand add <site> --label L --stdin --json` */
  /** `parts`: a two-part key's id part (keyParts), handed over with the key and nowhere else */
  deliver?: (
    site: string,
    label: string,
    key: string,
    parts?: { id: string },
  ) => Promise<{ ok: boolean; note?: string }>;
  session?: Session;
  /** the fetch the recipe check uses (tests inject a fake) */
  fetchFn?: typeof fetch;
  /** dev tools and tests only: the engine_loop mode for this run instead of the one in ~/.keystand/config.json */
  engineLoop?: "off" | "shadow" | "on";
}
export interface GetResult {
  listUrl?: string;
  /** KEYSTAND_PW_WHERE only: the screen a failed run ended on */
  where?: string;
  /** the sign-in routine's fixed-word steps ("site -> sso/stopped (no-route)"), when it stopped */
  signin?: string[];
  /** whether this run signed up, signed in, found a session, or can't tell (fixed words). A failed run carries it only
   * when it proved a new account (signed_up): the helper keeps that on the pending row */
  account?: AccountOutcome;
  /** the pre-create budget ended the run (PRE_CREATE_BUDGET_MS); `detail` is the screen kind it stood on */
  budget?: boolean;
  /** the recipe met a sign-in page after it had pressed something (and before its create click) */
  midRecipe?: boolean;
  site: string;
  label: string;
  status: RunResult["status"] | "signin-stopped";
  detail?: string;
  check?: CheckVerdict;
  delivered?: boolean;
  steps: number;
  /** the new key's row on the site's keys page (what the site shows; never a key) */
  pin?: RunResult["pin"];
  rehearsal?: RunResult["rehearsal"];
  siteKeyIdHint?: RunResult["siteKeyIdHint"];
  checkVars?: RunResult["checkVars"];
  /** what was in the way when the run failed (counts and fixed words); a native prompt's kind */
  layers?: RunResult["layers"];
  prompt?: string;
  /** an emailed code is the person's (the create press may already have happened): fixed words */
  human?: string;
  /** the terms page the run accepted with its create press */
  /** fixed notice kinds from the run (src/core/notices.ts) */
  notices?: string[];
  terms?: string;
  /** what the sign-in or sign-up was seen to ask for, for ~/.keystand/terms/<site>.json */
  termsSeen?: TermsRecord;
}

export async function deliverViaKeystand(
  site: string,
  label: string,
  key: string,
  /** what the recipe that made the key says it starts with ("" = it says nothing). Without it `add` judges the key by
   * whatever recipe this machine resolves for the site, which may be an older one for another kind of key */
  prefix?: string,
): Promise<{ ok: boolean; note?: string }> {
  const p = new Deno.Command("keystand", {
    args: addArgs(site, label, prefix),
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = p.stdin.getWriter();
  await w.write(new TextEncoder().encode(key + "\n"));
  await w.close();
  const out = await p.output();
  // keystand never prints the key, so its own words about a refusal are safe to pass on
  const said = `${new TextDecoder().decode(out.stderr)} ${new TextDecoder().decode(out.stdout)}`.replace(/\s+/g, " ")
    .trim();
  return { ok: out.success, note: out.success ? undefined : said.replaceAll(key, "<key>").slice(0, 300) };
}

export const addArgs = (site: string, label: string, prefix?: string): string[] => [
  "add",
  site,
  "--label",
  label,
  ...(prefix === undefined ? [] : ["--prefix", prefix]),
  "--stdin",
  "--json",
];

/** A get's own time from its start to the key handed back: the helper ends a run at 360 s (src/helper/phase4.ts), and a
 * key that was made but is still being checked or tidied up then is lost (Synap, 2026-12-19: the key was read 21 s in and
 * the run was ended at 360 s). After the create click nothing may outlast this. */
export const GET_BUDGET_MS = 300_000;
/** A get's own time before its create click: a new account's survey or onboarding that no routine gets past would
 * otherwise wait for the helper's 360 s end, and the screen it stood on would be lost. At this point a run that has not
 * pressed its create button ends with that screen's kind (a fixed word), its tab left open for the person. Nothing is
 * made after it: the create press is refused from then on. */
export const PRE_CREATE_BUDGET_MS = 300_000;

/** `work`, unless it is still going after `ms` and `stop()` agrees to end it (it says no once the create button was
 * pressed: from there GET_BUDGET_MS rules); then `result()`. `stop` runs synchronously, so it and the create press can
 * never both win. Whatever `work` does after it was ended is dropped. */
export function preCreateBudget<T>(
  work: Promise<T>,
  o: { ms: number; stop: () => boolean; result: () => Promise<T> },
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled || !o.stop()) return;
      settled = true;
      o.result().then(resolve, reject);
    }, Math.max(0, o.ms));
    work.then(
      (v) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

/** The kind of screen the page shows (src/playwright/screen.ts), as one fixed word; "unknown" when it can't be read in
 * a few seconds. Read only. */
export async function screenKind(page: unknown): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const snap = await Promise.race([
    takeSnapshot(page as SnapPage, { budgetMs: 2500 }).catch(() => null),
    new Promise<null>((r) => timer = setTimeout(() => r(null), 5000)),
  ]);
  clearTimeout(timer);
  return snap ? classifyScreen(snap).kind : "unknown";
}

/** The longest the tabs' closing may hold up a result. */
export const CLOSE_MS = 20_000;

export async function getKey(o: GetOpts): Promise<GetResult> {
  // deno-lint-ignore no-explicit-any
  const recipe: any = o.recipe ??
    JSON.parse(await Deno.readTextFile(new URL(`recipes/v2/${o.site}.json`, ROOT)));
  const plan = planRecipe(recipe);
  const startedAt = Date.now();
  const label = o.label ?? defaultLabel("test");
  // a two-part key (keyParts) is stored by the helper only: a mint with nowhere to put both parts is not started
  if (plan.idPart && o.mint && !o.deliver) {
    return {
      site: o.site,
      label,
      status: "error",
      detail: "a two-part key is made only through `keystand get` (the helper stores both parts); nothing was opened",
      steps: 0,
    };
  }
  const own = !o.session;
  const dir = o.mode === "fresh" && own ? await Deno.makeTempDir({ prefix: "keystand-pw-" }) : null;
  const s = o.session ??
    (o.mode === "fresh"
      ? await launchFresh(dir!)
      : await connectExtension({ site: o.site, userDataDir: o.chromeDir, profileDirectory: o.profileDirectory }));
  let ok = false;
  let forPerson = false; // the page has something for a person: a sign-in, a native prompt, a key that may be showing
  let createPressed = false;
  let ended = false; // the pre-create budget ended the run: no create press from here on
  let signin: string[] | null = null; // the sign-in routine's and welcome answers' fixed-word steps, so far
  const watch = termsWatch(plan.domains, o.profileEmail);
  const observe = (p: unknown) => watch.look(p);
  const flow = async (): Promise<GetResult> => {
    const fns = await loadSigninFns(new URL("extension/", ROOT));
    // Gmail is read only while the person's settings allow emailed codes (no policy = not allowed)
    const emailCode = o.policy?.email_codes === true && plan.steps.some((x) => x.op === "gmailCode") && o.profileEmail
      ? emailCodeReader(
        // deno-lint-ignore no-explicit-any
        async () => await (s.page as any).context().newPage(),
        plan.domains,
        o.profileEmail,
      )
      : undefined;
    // the site's sign-in by emailed code or link: only the recipe's named sender, and each reader only while its own setting
    // is on (no policy = none); the runner holds no mail credentials, it reads the person's own Gmail tab like the extension
    const mailFrom = String((recipe.signIn as { emailCode?: { from?: string } } | undefined)?.emailCode?.from ?? "")
      .toLowerCase();
    const mailSince = Number((recipe.signIn as { emailCode?: { since?: number } } | undefined)?.emailCode?.since) || 10;
    // deno-lint-ignore no-explicit-any
    const gmailTab = async () => await (s.page as any).context().newPage();
    // both settings off (or unset) = no mail reader at all, so nothing can trigger or read a sign-in email
    const mail: SigninMail | undefined =
      mailFrom.trim() && o.profileEmail && (o.policy?.email_codes === true || o.policy?.magic_links === true)
        ? {
          from: mailFrom.trim(),
          since: mailSince,
          ...(o.policy?.email_codes === true ? { code: emailCodeReader(gmailTab, plan.domains, o.profileEmail) } : {}),
          ...(o.policy?.magic_links === true
            ? { link: magicLinkReader(gmailTab, fns, plan.domains, o.profileEmail) }
            : {}),
        }
        : undefined;
    // the email route is the sign-in when the recipe lists no provider: `sso: []`, or (what recipe lint allows) a recipe
    // whose signIn names only the emailed code / link sender (Healthchecks.io, 2026-12-27), as the extension's own run
    // already allows it; a provider button on the page is still tried first (signInPage's order)
    const emailRoute = Array.isArray(recipe.signIn?.sso) ? recipe.signIn!.sso!.length === 0 : !!mailFrom.trim();
    const run = () =>
      runPlan(s.page, plan, {
        label,
        mode: o.mint ? "mint" : "canary",
        approveMint: () => {
          // the pre-create budget already answered for this run: nothing is created after it
          if (ended) return Promise.resolve(false);
          // asked for right before the create click: from here the page may be the only place the key is
          if (o.mint) {
            createPressed = true;
            s.hold?.();
          }
          return Promise.resolve(o.mint);
        },
        perms: o.perms,
        scopes: o.scopes,
        keyRegex: o.keyRegex ?? null,
        emailCode,
        acceptTerms: !!(o.policy?.sign_up && o.policy.accept_terms),
        // engine_loop (src/core/engineloop.ts): shadow reports only, and only where the dev log exists; on also lets the
        // reach loop make its bounded, reversible moves before the create click (docs/engine-loop.md)
        ...(loop
          ? {
            engineLoop: {
              ...loop,
              settings: {
                sign_in: o.policy?.sign_in === true,
                sign_up: o.policy?.sign_up === true,
                accept_terms: o.policy?.accept_terms === true,
                email_codes: o.policy?.email_codes === true,
                magic_links: o.policy?.magic_links === true,
                age_confirmed: o.policy?.age_confirmed === true,
              },
              email: o.profileEmail,
              // for people working on recipes only (never in a job): the screens the loop saw, to the terminal
              ...(Deno.env.get("KEYSTAND_PW_WHERE") === "1"
                ? { dump: (lines: string[]) => console.error(lines.join("\n")) }
                : {}),
            },
          }
          : {}),
      });
    const loop = o.engineLoop
      ? (o.engineLoop === "off" ? null : { mode: o.engineLoop, report: shadowOn() })
      : loopMode();
    // engine_loop on: the sign-in routine stopped on a page of the site's own that it has no route for (a new account's
    // "Complete sign up", a terms box over a Continue, a welcome question). The reach loop gets it, at most twice a run:
    // the fixed policy table, the person's sign_up and accept_terms as gates, nothing typed, never the provider's page.
    let finishLeft = 2;
    const finish = async (): Promise<FinishOut | null> => {
      // deno-lint-ignore no-explicit-any
      const p = () => s.page as any as ReachPage;
      if (loop?.mode !== "on" || finishLeft <= 0 || !o.profileEmail || !urlOn(p().url(), plan.domains)) return null;
      finishLeft--;
      await observe(s.page);
      const keysPage = plan.keysPage ?? plan.startUrl;
      return await finishSignUp(
        pageIO(p, { domains: plan.domains, keysPage }),
        {
          settings: {
            sign_in: o.policy?.sign_in === true,
            sign_up: o.policy?.sign_up === true,
            accept_terms: o.policy?.accept_terms === true,
          },
          domains: plan.domains,
          keysPage,
        },
      );
    };
    const signupForm = async (page: unknown): Promise<string[]> =>
      o.policy?.sign_up && o.policy.accept_terms && o.profileEmail
        ? (await observe(page), await finishSignupForm(page as FormPage, plan.domains, o.profileEmail))
        : [];
    let r = await run();
    if (r.status === "needs-login" && o.profileEmail) {
      // deno-lint-ignore no-explicit-any
      const si = await signInSSO(s.page as any, plan, fns, {
        profile: o.profileEmail,
        // a recipe that names none: Google first, then the other providers the page offers (pw_signin.ts providersFor)
        ...providersFor(recipe.signIn?.sso, o.policy),
        policy: o.policy,
        observe,
        mail,
        emailRoute,
      });
      // Google is done and the site shows its own form for a new account (name, organization): the welcome answers know those
      // The routine only knows sign-in pages, so the same page is "signup-form" to it on one site, "sso-no-effect" on the
      // next (Xata's "Update Account Information"), "no-route" on a third (Speechmatics' /onboarding, already signed in)
      // and "no-submit" on a fourth (Mem0's "tell us a bit about yourself" at /login: its Continue is greyed until the
      // questions are answered).
      const form = !si.ok && o.policy?.sign_up &&
          (si.reason === "signup-form" ||
            FIRST_TIME_REASONS.test(si.reason ?? "") &&
              // deno-lint-ignore no-explicit-any
              await firstTimePage(s.page as any))
        // deno-lint-ignore no-explicit-any
        ? await answerWelcome(s.page as any, plan.domains, o.profileEmail, !!o.policy.accept_terms, observe, o.policy)
        : [];
      // a sign-up's last step that the routine has no route for: first the one page the default path knows (a "Complete
      // sign up" button over its terms), then, with engine_loop on, the reach loop
      const soft = !si.ok && !form.length && SOFT_STOP.test(si.reason ?? "");
      const last = soft
        ? (await observe(s.page),
          await finishTermsPage(s.page, plan.domains, fns, o.policy, { providerSignup: pressedProvider(si.steps) }))
        : null;
      const lastDone = !!last && last.found && !last.stop;
      const fin0 = soft && !lastDone ? await finish() : null;
      const fin = lastDone && last.found ? { moved: true, steps: last.steps } : fin0;
      if (!si.ok && !form.length && !fin?.moved) {
        // for people working on recipes, like a failed run below: the screen sign-in gave up on
        const where = Deno.env.get("KEYSTAND_PW_WHERE") === "1"
          // deno-lint-ignore no-explicit-any
          ? await whereAmI(s.page as any)
          : null;
        forPerson = true;
        await logSignin(o.site, [...si.steps, ...(fin?.steps ?? [])], si.reason ?? "stopped");
        return {
          site: o.site,
          label,
          status: "signin-stopped",
          detail: si.reason,
          steps: si.steps.length,
          signin: [...si.steps, ...(fin?.steps ?? [])],
          termsSeen: watch.record(si.steps, false) ?? undefined,
          ...(where ? { where } : {}),
        };
      }
      const made = await signupForm(s.page);
      r = await run();
      signin = [...si.steps, ...form.map((m) => `welcome: ${m}`), ...(fin?.steps ?? []), ...made];
      // some sites draw the keys page for a moment and only then send a new account to their terms (Voyage): the same
      // routine gets one more look, still as this run's sign-up. Nothing has been created: a run is never signed out after its create click
      if (r.status === "needs-login" && si.steps.some((x) => /sso\/(clicked|native-click)/.test(x))) {
        // deno-lint-ignore no-explicit-any
        const again = await signInSSO(s.page as any, plan, fns, {
          profile: o.profileEmail,
          ...providersFor(recipe.signIn?.sso, o.policy),
          policy: o.policy,
          signup: true,
          signupDone: si.steps.some((x) => x.includes("signup-link/clicked")),
          observe,
        });
        signin = [...signin, ...again.steps];
        if (again.ok) {
          signin = [...signin, ...await signupForm(s.page)];
          r = await run();
        } else if (SOFT_STOP.test(again.reason ?? "")) {
          // the second look found no route either (Roboflow's "Confirm Your Account Info": one terms box over a Continue)
          const fin2 = await finish();
          if (fin2) signin = [...signin, ...fin2.steps];
          if (fin2?.moved) r = await run();
        }
      }
    }
    // a new account's last step, terms boxes over a "Complete signup" button (Upstage's /term): before anything below
    // that knows only one box, or one press, can touch it
    if (
      (r.status === "needs-login" || (r.status === "error" && r.untouched && !r.prompt && !r.human)) && o.profileEmail
    ) {
      await observe(s.page);
      const fin = await finishTermsPage(s.page, plan.domains, fns, o.policy, {
        providerSignup: pressedProvider(signin ?? []),
      });
      if (fin.found) {
        signin = [...(signin ?? []), ...fin.steps];
        if (fin.stop) {
          forPerson = true;
          return {
            site: o.site,
            label,
            status: "signin-stopped",
            detail: fin.stop,
            steps: r.log.length,
            signin,
            termsSeen: watch.record(signin, false) ?? undefined,
          };
        }
        r = await run();
      }
    }
    // the site's terms, asked for on top of the keys page itself. Also a step that was covered while the page asks for the
    // terms (Railway: a cookie dialog, the terms dialog and a passing overlay, 2026-12-18): the banner is declined first (never
    // accepted), then the same routine gets its look, once. Terms are never pressed by a recipe step.
    if (
      r.status === "error" && r.untouched && o.profileEmail &&
      (r.layers?.page === "terms" || (!!r.layers?.coveredBy && await termsTextShown(s.page)))
    ) {
      const signup = !!signin?.some((x) => /sso\/(clicked|native-click)/.test(x));
      // deno-lint-ignore no-explicit-any
      await declineBanners(s.page as any).catch(() => 0);
      await observe(s.page);
      if (await acceptTermsGate(s.page, plan.domains, fns, { profile: o.profileEmail, policy: o.policy, signup })) {
        signin = [...(signin ?? []), "site -> terms/clicked"];
        r = await run();
      } else if (r.status === "error" && r.untouched && !o.policy?.accept_terms) {
        // the user's settings do not allow accepting terms: nothing was pressed; the person does it
        forPerson = true;
        return {
          site: o.site,
          label,
          status: "signin-stopped",
          detail: "terms",
          steps: r.log.length,
          ...(signin ? { signin } : {}),
          termsSeen: watch.record(signin ?? [], false) ?? undefined,
        };
      }
    }
    // a sign-up's "I am 18 or over", which the welcome answers below never tick
    if (r.status === "error" && r.untouched && o.profileEmail) {
      const signup = !!signin?.some((x) => /sso\/(clicked|native-click)/.test(x));
      await observe(s.page);
      const age = await ageGateSteps(s.page, plan.domains, fns, { profile: o.profileEmail, policy: o.policy, signup });
      if (age.length) signin = [...(signin ?? []), ...age];
    }
    // a new account lands on welcome questions before the product: skip them or pick the most neutral answer (never type, never
    // anything about plans, cards or teams), then replay once more
    // an onboarding can be several screens with a redirect between them: look again, as long as each round did something
    for (let round = 0; round < 3 && o.profileEmail; round++) {
      // a recipe whose login patterns cover the onboarding address reads the next setup screen as signed out
      // or the sign-in itself came to rest on one, which the recipe also reads as signed out (Anthropic's /onboarding)
      const setup = setupAfterSignIn(r.status, signin) &&
        // deno-lint-ignore no-explicit-any
        await firstTimePage(s.page as any);
      if (!setup && !(r.status === "error" && r.untouched)) break;
      if (setup) {
        // the setup page's own "I am 18 or over and agree to the terms" box, which holds its Continue disabled (Anthropic)
        const signup = !!signin?.some((x) => /sso\/(clicked|native-click)/.test(x));
        await observe(s.page);
        const age = await ageGateSteps(s.page, plan.domains, fns, {
          profile: o.profileEmail,
          policy: o.policy,
          signup,
        });
        if (age.length) {
          signin = [...(signin ?? []), ...age];
          r = await run();
          continue;
        }
      }
      // deno-lint-ignore no-explicit-any
      const moves = await answerWelcome(
        s.page as any,
        plan.domains,
        o.policy?.sign_up ? o.profileEmail : undefined,
        !!(o.policy?.sign_up && o.policy.accept_terms),
        observe,
        o.policy,
      );
      if (!moves.length) {
        // nothing to answer, right after a first-time sign-up: a new account's page can take longer to draw its button
        // than a step waits (Apify). Nothing was touched, so the steps are run once more.
        if (!retryAfterSignUp(round, r.status, signin)) break;
        // deno-lint-ignore no-explicit-any
        await (s.page as any).waitForTimeout(6000);
      }
      signin = [...(signin ?? []), ...moves.map((m) => `welcome: ${m}`)];
      r = await run();
    }
    // an account an earlier run left on its "create your organization" page, everything filled in by the site: the same
    // one press the sign-in gives it, once, and the steps once more
    if (
      r.status === "error" && r.untouched && !r.prompt && !r.human && !createPressed && o.policy?.sign_up &&
      setupPath((s.page as unknown as WPage).url()) && urlOn((s.page as unknown as WPage).url(), plan.domains) &&
      await pressPrefilledSetup(s.page)
    ) {
      signin = [...(signin ?? []), "site -> onboarding/clicked"];
      await (s.page as unknown as WPage).waitForTimeout(6000);
      r = await run();
    }
    await logShadow(o.site, r.shadow);
    await logEngineShadow(o.site, r.engineShadow, undefined, r.engineReach, r.pressWhy);
    // what the sign-in routine did, for a run that went on to the recipe's steps (fixed words; the dev log only)
    await logSignin(o.site, signin, r.status);
    // the first controls never showed because the page is a new account's setup: the person is told which, not "step 0"
    if (r.status === "error" && r.untouched && !r.prompt && !r.human && !createPressed) {
      // the page's own facts first (a phone to verify), then what the reach loop ended on (a question screen it had no
      // generic answer for, or one that asks the person's own details), then the address
      const page0 = await setupBlock(s.page as unknown as WPage, plan.domains);
      const block = page0 === "phone" ? page0 : questionBlock(r.engineReach) ?? page0;
      if (block) {
        forPerson = true;
        return {
          site: o.site,
          label,
          status: "signin-stopped",
          detail: block,
          steps: r.log.length,
          ...(signin ? { signin } : {}),
          termsSeen: watch.record(signin, false) ?? undefined,
        };
      }
    }
    // for people working on recipes (KEYSTAND_PW_WHERE=1, never in a job): the screen a failed run, or a canary that
    // stopped at the create button, is standing on
    const where = (r.status === "error" || r.status === "canary-ok") && Deno.env.get("KEYSTAND_PW_WHERE") === "1"
      // deno-lint-ignore no-explicit-any
      ? await whereAmI(s.page as any)
      : null;
    ok = r.status === "minted" || r.status === "ran" || r.status === "canary-ok";
    forPerson = r.status === "needs-login" || !!r.prompt || !!r.human;
    const out: GetResult = {
      site: o.site,
      label,
      // a stop for an emailed code is an error, never "needs-login": that one is retried and the create may be pressed
      status: r.human && r.status === "needs-login" ? "error" : r.status,
      ...(r.status === "needs-login" ? {} : { account: accountOf(signin) }),
      ...(r.midRecipe ? { midRecipe: true } : {}),
      ...(r.error ? { detail: r.error } : {}),
      steps: r.log.length,
      // what the sign-in routine and the welcome answers did, in fixed words: the evidence that a run signed in or up itself
      ...(signin ? { signin } : {}),
    };
    if (where) out.where = where;
    if (r.pin) out.pin = r.pin;
    if (r.rehearsal) out.rehearsal = r.rehearsal;
    if (r.siteKeyIdHint) out.siteKeyIdHint = r.siteKeyIdHint;
    if (r.checkVars) out.checkVars = r.checkVars;
    if (r.layers) out.layers = r.layers;
    if (r.prompt) out.prompt = r.prompt;
    if (r.human) out.human = r.human;
    if (r.terms) out.terms = r.terms;
    if (r.notices?.length) out.notices = r.notices;
    const termsSeen = watch.record(signin, r.status === "minted");
    if (termsSeen) out.termsSeen = termsSeen;
    const key = r.status === "minted" ? r.takeKey() : null;
    if (key) {
      // a site whose keysPage is only its front door (Doppler: the list is under a workplace and a config): the address the
      // key was made on is where its row is, for pw_revoke --url. Origin and path only, on the recipe's domains
      // deno-lint-ignore no-explicit-any
      const at = keysListUrl((s.page as any).url?.() ?? "", recipe.keysPage, plan.domains, key);
      if (at) out.listUrl = at;
      // a new key that answers 401 is asked again after a wait, but never past the run's own time: the key comes first
      out.check = await checkNewKey(
        recipe,
        key,
        o.fetchFn,
        o.fetchFn ? [] : undefined,
        undefined,
        startedAt + GET_BUDGET_MS,
      );
      const rk = plan.steps.find((x) => x.op === "readKey");
      const idPart = r.takeIdPart?.() ?? null;
      const d = o.deliver
        ? await o.deliver(o.site, label, key, idPart ? { id: idPart } : undefined)
        // `keystand add --stdin` takes one value: a two-part key is stored only by the helper (keystand get)
        : plan.idPart
        ? { ok: false, note: "a two-part key is stored only through `keystand get` (the helper); nothing was stored" }
        : await deliverViaKeystand(o.site, label, key, rk?.op === "readKey" ? rk.prefix ?? "" : "");
      out.delivered = d.ok;
      if (!d.ok) ok = false; // nobody has the key: the page that shows it stays
      if (!d.ok && d.note) out.detail = d.note;
    }
    return out;
  };
  try {
    const res = await preCreateBudget(flow(), {
      ms: PRE_CREATE_BUDGET_MS - (Date.now() - startedAt),
      stop: () => {
        if (createPressed) return false;
        ended = true;
        return true;
      },
      // the screen it stood on stays open for the person (endSession below reads `ended`)
      result: async (): Promise<GetResult> => {
        return {
          site: o.site,
          label,
          status: "signin-stopped",
          detail: await screenKind(s.page),
          budget: true,
          steps: 0,
          ...(signin ? { signin: [...signin] } : {}),
        };
      },
    });
    // a run that proved a new account says so even when it failed later: the helper keeps it on the pending row
    if (!res.account && accountOf(res.signin) === "signed_up") res.account = "signed_up";
    return res;
  } finally {
    if (own) {
      // closing the run's tabs never holds a result back for long (a tab that will not close stays; the next run for
      // this site closes what an earlier one left)
      let timer: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        endSession(s, ok && !ended, o.keepTabOnFailure === true && (forPerson || createPressed || ended)).catch(
          () => {},
        ),
        new Promise<void>((r) => timer = setTimeout(r, CLOSE_MS)),
      ]);
      clearTimeout(timer);
      if (dir) await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
  }
}

/** The reach loop's own last word on a run that found none of its first controls (run.ts `engineReach`, fixed words):
 * it ended on a question screen with no safe move (`survey`), or on one that asks the person's own details
 * (`person-question`). The person is told that, at once, in place of "step 0: click target not found". null = neither. */
export function questionBlock(lines: string[] | undefined): "survey" | "person-question" | null {
  const last = lines?.at(-1) ?? "";
  if (/\bend=person-question\b/.test(last) || /\bon=person-question\b/.test(last)) return "person-question";
  if (/\bend=(no-safe-move|no-change|move-limit|press-failed)\b/.test(last) && /\bon=survey\b/.test(last)) {
    return "survey";
  }
  return null;
}

/** What keeps a run that found none of its first controls from the keys page, when the page says so: a phone number to
 * verify, or first-time setup. null = neither. Read only. */
export async function setupBlock(page: WPage, domains: string[]): Promise<"phone" | "onboarding" | null> {
  const url = page.url();
  if (!urlOn(url, domains)) return null;
  const phone = await page.evaluate(() => {
    const shown = (e: Element) => e.getClientRects().length > 0;
    const text = (document.body?.innerText ?? "").replace(/\s+/g, " ");
    return /\bphone( number)?\b/i.test(text) &&
      /\b(send (the |a )?(code|sms)|verify (your )?(phone|number)|text me)\b/i.test(text) &&
      Array.from(document.querySelectorAll("input")).some(shown);
  }).catch(() => false);
  if (phone === true) return "phone";
  return setupPath(url) ? "onboarding" : null;
}

type FormPage = {
  url(): string;
  waitForTimeout(ms: number): Promise<void>;
  evaluate(f: (a: string[]) => boolean, a: string[]): Promise<boolean>;
};

/** A site's own "finish creating your organization" form after a provider sign-up (Sentry): the person's name, a test
 * organization name, a US data location, the terms box, "no" to email updates, Continue once. Only for a run whose
 * settings allow sign-up and accepting terms. Anything else the form requires (a phone, a card, a password, an age, a
 * field not listed here) and nothing at all is touched. */
export async function finishSignupForm(page: FormPage, domains: string[], email: string): Promise<string[]> {
  if (!urlOn(page.url(), domains)) return [];
  const n = namesFrom(email);
  const done = await page.evaluate(([first, last]: string[]) => {
    const shown = (e: Element) => e.getClientRects().length > 0;
    const text = (document.body?.innerText ?? "").replace(/\s+/g, " ");
    if (!/\bto finish creating your (organi[sz]ation|(user )?account)\b/i.test(text)) return false;
    const words = (e: Element) =>
      `${(e as HTMLInputElement).name ?? ""} ${e.id} ${e.getAttribute("placeholder") ?? ""} ${
        Array.from((e as HTMLInputElement).labels ?? []).map((l) => l.innerText).join(" ")
      }`.replace(/[_-]+/g, " ").replace(/\s+/g, " ");
    const fields = Array.from(document.querySelectorAll<HTMLInputElement>("input, select, textarea")).filter((e) =>
      e.type !== "hidden" && shown(e)
    );
    const plan: (() => void)[] = [];
    const set = (e: HTMLInputElement | HTMLSelectElement, v: string) => () => {
      e.value = v;
      e.dispatchEvent(new Event("input", { bubbles: true }));
      e.dispatchEvent(new Event("change", { bubbles: true }));
    };
    let terms = 0;
    const radios = new Map<string, HTMLInputElement[]>();
    for (const e of fields) {
      const w = words(e);
      if (/password|phone|tel\b|card|cvc|\bage\b|birth/i.test(`${w} ${e.type}`)) return false;
      if (e.type === "checkbox") {
        if (/\bi agree to the terms\b/i.test(w) && !/marketing|updates|emails?|years|older/i.test(w)) {
          terms++;
          if (!e.checked) plan.push(() => e.click());
        } else if (e.required) return false;
      } else if (e.type === "radio") {
        radios.set(e.name, [...(radios.get(e.name) ?? []), e]);
      } else if (e instanceof HTMLSelectElement) {
        const us = Array.from(e.options).filter((o) => /united states/i.test(o.text));
        if (us.length !== 1) return false;
        plan.push(set(e, us[0].value));
      } else if (e.value || e.readOnly) {
        continue;
      } else if (/organi[sz]ation|company/i.test(w)) {
        plan.push(set(e, `${first} ${last} test`));
      } else if (/\bname\b/i.test(w) && !/user ?name/i.test(w)) {
        plan.push(set(e, `${first} ${last}`));
      } else return false;
    }
    for (const group of radios.values()) {
      if (group.some((r) => r.checked)) continue;
      const no = group.filter((r) => /(^|\s)no\b/i.test(words(r)));
      if (no.length !== 1) return false;
      plan.push(() => no[0].click());
    }
    const go = Array.from(document.querySelectorAll<HTMLButtonElement>("button[type=submit], input[type=submit]"))
      .filter((b) => shown(b) && /^(continue|create (organization|account))$/i.test((b.innerText || b.value).trim()));
    if (terms !== 1 || go.length !== 1) return false;
    plan.forEach((f) => f());
    go[0].click();
    return true;
  }, [n.first, n.last]).catch(() => false);
  if (!done) return [];
  await page.waitForTimeout(6000);
  return ["terms/clicked", "welcome: finished the site's sign-up form"];
}

/** Where a new key's row is, when the recipe's keysPage is a bare front door; null otherwise. Never a part of the key. */
export function keysListUrl(at: string, keysPage: unknown, domains: string[], key: string): string | null {
  try {
    const k = new URL(String(keysPage)), u = new URL(at);
    if (k.pathname !== "/" || u.pathname === "/" || u.protocol !== "https:" || !urlOn(at, domains)) return null;
    const out = u.origin + u.pathname;
    for (let i = 0; i + 5 <= key.length; i++) if (decodeURIComponent(out).includes(key.slice(i, i + 5))) return null;
    return out;
  } catch {
    return null;
  }
}

if (import.meta.main) {
  const a = Deno.args;
  const flag = (n: string) => {
    const i = a.indexOf(n);
    return i >= 0 ? a[i + 1] : undefined;
  };
  const site = a.find((x) =>
    !x.startsWith("--") && a[a.indexOf(x) - 1] !== "--label" && a[a.indexOf(x) - 1] !== "--profile" &&
    a[a.indexOf(x) - 1] !== "--perm" && a[a.indexOf(x) - 1] !== "--chrome-dir" &&
    a[a.indexOf(x) - 1] !== "--profile-dir" && a[a.indexOf(x) - 1] !== "--engine-loop"
  );
  if (!site) {
    console.error(
      "usage: pw_get.ts <site> [--label L] [--fresh|--extension] [--profile EMAIL] [--profile-dir FOLDER] [--chrome-dir DIR] [--perm P]... [--engine-loop on|shadow|off] [--yes]",
    );
    Deno.exit(2);
  }
  const perms = a.flatMap((x, i) => (x === "--perm" ? [a[i + 1]] : []));
  const scopes = Object.fromEntries(
    a.flatMap((
      x,
      i,
    ) => (x === "--scope" && a[i + 1]?.includes("=")
      ? [a[i + 1].split(/=(.*)/s).slice(0, 2) as [string, string]]
      : [])
    ),
  );
  const home = Deno.env.get("KEYSTAND_HOME") ??
    `${Deno.env.get("HOME") ?? Deno.env.get("USERPROFILE") ?? ""}/.keystand`;
  fs.allow(home); // the settings live there; without this the policy read is refused and fails closed
  const r = await getKey({
    site,
    label: flag("--label"),
    policy: cleanPolicy(await jobPolicy(home, Deno.cwd(), flag("--profile") ?? null)), // the user's own settings, as for a helper job
    mode: a.includes("--extension") ? "extension" : "fresh",
    profileEmail: flag("--profile"),
    chromeDir: flag("--chrome-dir"),
    profileDirectory: flag("--profile-dir"),
    perms: perms.length ? perms : undefined,
    scopes: Object.keys(scopes).length ? scopes : undefined,
    mint: a.includes("--yes"),
    keepTabOnFailure: a.includes("--extension"),
    // --engine-loop on|shadow|off: this run only (working on a recipe); a helper job reads the person's own setting
    ...(/^(on|shadow|off)$/.test(flag("--engine-loop") ?? "")
      ? { engineLoop: flag("--engine-loop") as "on" | "shadow" | "off" }
      : {}),
  });
  if (r.termsSeen) await saveTermsRecord(home, site, r.termsSeen);
  console.log(JSON.stringify(r, null, 2));
  Deno.exit(r.status === "minted" || r.status === "canary-ok" ? 0 : 1);
}

interface WPage {
  url(): string;
  waitForTimeout(ms: number): Promise<void>;
  evaluate<T>(fn: () => T): Promise<T>;
  evaluate<T, A>(fn: (a: A) => T, a: A): Promise<T>;
  getByText(t: string, o?: { exact?: boolean }): { first(): { click(o?: { timeout?: number }): Promise<void> } };
  getByRole(
    r: string,
    o: { name: string; exact?: boolean },
  ): { first(): { click(o?: { timeout?: number }): Promise<void> } };
}

/** A name for a welcome form, from the account's email: "jane.doe@example.com" -> Jane Doe; one word gets "Tester". */
export function namesFrom(email: string): { first: string; last: string } {
  const w = email.split("@")[0].split(/[^\p{L}]+/u).filter((x) => x.length > 1).slice(0, 2)
    .map((x) => x[0].toUpperCase() + x.slice(1).toLowerCase());
  return { first: w[0] ?? "Keystand", last: w[1] ?? "Tester" };
}

/** Fills the empty fields a new account's welcome form asks for (the person's name; on a setup page, the one workspace or
 * account name) and nothing else: welcomeValue decides from each field's own words. Returns how many it filled. */
async function fillNames(page: WPage, n: { first: string; last: string }): Promise<number> {
  const fields = await page.evaluate(() => {
    document.querySelectorAll("[data-ks-welcome]").forEach((e) => e.removeAttribute("data-ks-welcome"));
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll<HTMLInputElement>("input"))) {
      if (!["text", ""].includes(el.getAttribute("type") ?? "") || el.offsetParent === null || el.value.trim()) {
        continue;
      }
      if (el.disabled || el.readOnly) continue;
      const by = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) =>
        id ? document.getElementById(id)?.innerText ?? "" : ""
      ).join(" ");
      let words = [
        el.name,
        el.id,
        el.placeholder,
        el.getAttribute("aria-label"),
        el.getAttribute("autocomplete"),
        el.labels?.[0]?.innerText,
        by,
      ].join(" ");
      if (!el.labels?.length && !by.trim()) {
        // a label drawn beside the field without for=: the nearest box that holds this field and no other
        let box = el.parentElement;
        for (let up = 0; box && up < 3; up++, box = box.parentElement) {
          if (box.querySelectorAll("input,textarea,select").length !== 1) break;
          const t = (box.innerText ?? "").trim();
          if (t) {
            if (t.length <= 80) words += " " + t;
            break;
          }
        }
      }
      el.setAttribute("data-ks-welcome", String(out.length));
      out.push(words);
    }
    return out;
  }).catch(() => [] as string[]);
  const heading = await page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>("h1,h2,[role=heading]")).filter((e) => e.offsetParent !== null)
      .map((e) => (e.innerText || "").replace(/\s+/g, " ").trim()).find(Boolean) ?? ""
  ).catch(() => "");
  const values = welcomeValues(fields, n, new URL(page.url()).pathname, String(heading ?? ""));
  if (!values.some(Boolean)) return 0;
  return page.evaluate((vs: (string | null)[]) => {
    let filled = 0;
    vs.forEach((v, i) => {
      const el = document.querySelector<HTMLInputElement>(`input[data-ks-welcome="${i}"]`);
      if (!v || !el) return;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, v);
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      filled++;
    });
    return filled;
  }, values).catch(() => 0);
}

/** Host, path and the visible controls' labels, with addresses and long tokens masked. */
function whereAmI(page: WPage): Promise<string | null> {
  return page.evaluate(() => {
    const clean = (t: string) =>
      t.replace(/[\w.+-]+@[\w.-]+/g, "<email>").replace(/[A-Za-z0-9_\-.*•]{20,}/g, "<id>").replace(/\s+/g, " ").trim();
    const seen = Array.from(document.querySelectorAll<HTMLElement>("h1,h2,button,a,[role=button],label"))
      .filter((e) => e.offsetParent !== null).map((e) => clean(e.innerText || "").slice(0, 40)).filter(Boolean);
    // the form in front (a dialog, else the page): each field by its own name or placeholder, never its value, with what
    // holds a submit back (required and empty, marked invalid, greyed); and the buttons that are greyed
    const front =
      document.querySelector<HTMLElement>("[role=dialog], [role=alertdialog], dialog[open], [aria-modal=true]") ??
        document.body;
    const fields = Array.from(
      front.querySelectorAll<HTMLInputElement>(
        "input,textarea,select,[role=combobox],[role=checkbox],[role=radio],[role=switch]",
      ),
    )
      .filter((e) => e.getClientRects().length > 0 && e.type !== "hidden").slice(0, 24).map((e) => {
        const name = clean(
          e.getAttribute("aria-label") || e.getAttribute("name") || e.getAttribute("placeholder") || e.id || "",
        ).slice(0, 30);
        const boxed = e.type === "checkbox" || e.type === "radio" ||
          /checkbox|radio|switch/.test(e.getAttribute("role") ?? "");
        const flags = [
          e.required || e.getAttribute("aria-required") === "true" ? "required" : "",
          boxed
            ? (e.checked || e.getAttribute("aria-checked") === "true" ? "ticked" : "unticked")
            : (typeof e.value === "string" && !e.value.length ? "empty" : ""),
          e.getAttribute("aria-invalid") === "true" ? "invalid" : "",
          e.disabled ? "greyed" : "",
        ].filter(Boolean).join(",");
        return `${e.tagName.toLowerCase()}${e.type && e.tagName === "INPUT" ? ":" + e.type : ""}[${name}]${
          flags ? "(" + flags + ")" : ""
        }`;
      });
    const greyed = Array.from(document.querySelectorAll<HTMLButtonElement>("button,[role=button]"))
      .filter((e) => e.offsetParent !== null && (e.disabled || e.getAttribute("aria-disabled") === "true"))
      .map((e) => clean(e.innerText || e.getAttribute("aria-label") || "").slice(0, 40)).filter(Boolean).slice(0, 8);
    return `${location.host}${clean(location.pathname)} sees: ${[...new Set(seen)].slice(0, 18).join(" | ")}` +
      (fields.length ? ` ; fields${front === document.body ? "" : " (dialog)"}: ${fields.join(" | ")}` : "") +
      (greyed.length ? ` ; greyed: ${[...new Set(greyed)].join(" | ")}` : "");
  }).catch(() => null);
}

/** Press the button called `text`: by its accessible name, or else the one visible button whose own words are exactly that (a
 * design system's button can carry another accessible name: Cohere's Continue). */
async function pressNamed(page: WPage, text: string): Promise<boolean> {
  if (
    await page.getByRole("button", { name: text, exact: true }).first().click({ timeout: 4000 })
      .then(() => true, () => false)
  ) return true;
  const tagged = await page.evaluate((t: string) => {
    const norm = (x: string) => x.replace(/\s+/g, " ").trim();
    const hits = Array.from(document.querySelectorAll<HTMLElement>("button,[role=button],input[type=submit]"))
      .filter((e) => e.offsetParent !== null && norm(e.innerText || (e as HTMLInputElement).value || "") === norm(t));
    document.querySelectorAll("[data-ks-press]").forEach((e) => e.removeAttribute("data-ks-press"));
    if (hits.length !== 1) return false;
    hits[0].setAttribute("data-ks-press", "1");
    return true;
  }, text).catch(() => false);
  if (!tagged) return false;
  return await (page as unknown as { locator(s: string): { click(o: { timeout: number }): Promise<void> } })
    .locator("[data-ks-press]").click({ timeout: 4000 }).then(() => true, () => false);
}

/** Presses through welcome questions on the recipe's own domains; with `email` (sign-up allowed) it also fills empty name fields.
 * Returns what it did (kind and words), at most 6 presses. */
/** A page of the site's own that asks a new account something: no password field, no "continue with" a provider, nothing
 * that reads as a way to sign in. Only such a page is handed to the welcome answers when sign-in gave up on it. */
export function firstTimePage(page: WPage): Promise<boolean> {
  return page.evaluate(() => {
    const shown = (e: Element) => e.getClientRects().length > 0;
    if (Array.from(document.querySelectorAll("input[type=password]")).some(shown)) return false;
    const controls = Array.from(document.querySelectorAll<HTMLElement>("button,a,[role=button],input[type=submit]"))
      .filter(shown).map((e) =>
        (e.innerText || e.getAttribute("aria-label") || (e as HTMLInputElement).value || "")
          .replace(/\s+/g, " ").trim()
      );
    return !controls.some((t) =>
      /^((sign|log) ?(in|up)|register)$/i.test(t) || /\bwith (google|github|microsoft|apple|sso|email)\b/i.test(t)
    );
  }).catch(() => false);
}

/** A "what is your role?" dropdown still on its placeholder, on a welcome form (PostHog): opened, and "Other" taken when
 * the list has exactly one. Nothing else about a dropdown is touched. */
async function pickRole(page: WPage): Promise<boolean> {
  // deno-lint-ignore no-explicit-any
  const p = page as any;
  // by its placeholder text: the accessible name is often the question's label
  const trigger = p.locator?.("button, [role=combobox]").filter({ hasText: /^\s*select (your |a )?role\s*$/i });
  if (!trigger || await trigger.count().catch(() => 0) !== 1) return false;
  if (!await trigger.click({ timeout: 3000 }).then(() => true, () => false)) return false;
  await page.waitForTimeout(700);
  const other = p.getByRole("option", { name: "Other", exact: true }).or(
    p.getByRole("menuitem", { name: "Other", exact: true }),
  ).or(p.getByRole("button", { name: "Other", exact: true }));
  if (await other.count().catch(() => 0) !== 1) {
    await p.keyboard?.press?.("Escape").catch(() => {});
    return false;
  }
  return await other.click({ timeout: 3000 }).then(() => true, () => false);
}

/** Questions of a new account's own form that are closed dropdowns still on their placeholder (Mux's sign-up, 2026-12-19:
 * "What are you planning to do with video?" and "How did you learn about Mux?", both required before its Create account).
 * Each is opened once and given the one generic answer the reach loop would give (pickAnswer: the maintainer's 2026-12-18
 * table; a question about the person gets none). Only a dropdown inside a form that has a submit button, never one in the
 * site's navigation, and never one that already shows a choice. When a referral question's "Other" opens one new text box,
 * that box gets "Web search" (as Doppler's does); nothing else is typed. Returns how many were answered. */
export async function answerDropdowns(page: WPage): Promise<number> {
  // deno-lint-ignore no-explicit-any
  const p = page as any;
  if (!p.locator) return 0;
  const tried = new Set<string>();
  let n = 0;
  for (let round = 0; round < 4; round++) {
    const said: string | null = await page.evaluate((skip: string[]) => {
      const shown = (e: Element) => e.getClientRects().length > 0;
      const norm = (t: string) => t.replace(/\s+/g, " ").trim();
      document.querySelectorAll("[data-ks-dd]").forEach((e) => e.removeAttribute("data-ks-dd"));
      const all = Array.from(document.querySelectorAll<HTMLElement>("[role=combobox]"));
      for (let i = 0; i < all.length; i++) {
        const e = all[i];
        if (e.matches("input, textarea") || !shown(e) || e.closest("nav, header, footer")) continue;
        if ((e as HTMLButtonElement).disabled || e.getAttribute("aria-disabled") === "true") continue;
        if (e.getAttribute("aria-expanded") === "true") continue;
        const form = e.closest("form");
        if (!form || !form.querySelector("button[type=submit], input[type=submit]")) continue;
        const own = norm(e.innerText || "");
        // still on its placeholder: the widget says so, or its words are the question or a "Select ..."
        if (!(e.hasAttribute("data-placeholder") || !own || /\?$/.test(own) || /^(select|choose|pick)\b/i.test(own))) {
          continue;
        }
        const by = (e.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) =>
          id ? document.getElementById(id)?.innerText ?? "" : ""
        ).join(" ");
        const label = e.id
          ? document.querySelector<HTMLElement>(`label[for="${CSS.escape(e.id)}"]`)?.innerText ?? ""
          : "";
        const words = `${i} ${norm(`${e.getAttribute("aria-label") ?? ""} ${by} ${label} ${own}`).slice(0, 200)}`;
        if (skip.includes(words)) continue;
        e.setAttribute("data-ks-dd", "");
        // the text boxes already on screen: a box that Other opens is one that was not
        document.querySelectorAll("[data-ks-dd-old]").forEach((x) => x.removeAttribute("data-ks-dd-old"));
        form.querySelectorAll("input, textarea").forEach((x) => shown(x) && x.setAttribute("data-ks-dd-old", ""));
        return words;
      }
      return null;
    }, [...tried]).catch(() => null);
    if (!said) break;
    tried.add(said);
    const asks = said.replace(/^\d+ /, "");
    // money, plans, people and keys are never answered for the person (welcome.ts)
    if (BLOCK.test(asks)) continue;
    if (!await p.locator("[data-ks-dd]").click({ timeout: 3000 }).then(() => true, () => false)) continue;
    await page.waitForTimeout(700);
    const opts: { name: string; off: boolean }[] = await page.evaluate(() => {
      document.querySelectorAll("[data-ks-ddo]").forEach((e) => e.removeAttribute("data-ks-ddo"));
      return Array.from(document.querySelectorAll<HTMLElement>("[role=option]"))
        .filter((e) => e.getClientRects().length > 0).slice(0, 40).map((e, j) => {
          e.setAttribute("data-ks-ddo", String(j));
          return {
            name: (e.innerText || e.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim().slice(0, 120),
            off: e.getAttribute("aria-disabled") === "true" || e.hasAttribute("data-disabled"),
          };
        });
    }).catch(() => []);
    const nodes = opts.map((o, j) =>
      ({ n: j + 1, role: "option", name: o.name, disabled: o.off, in: "page" }) as SnapNode
    );
    const topic = topicOf(asks, nodes);
    // one listed answer is no question; a list where every answer is blocked is the person's
    const pick = nodes.length >= 2
      ? pickAnswer({ topic, style: "option", options: nodes.filter((o) => !BLOCK.test(o.name)), answered: false })
      : null;
    if (
      !pick ||
      !await p.locator(`[data-ks-ddo="${pick.n - 1}"]`).click({ timeout: 3000 }).then(() => true, () => false)
    ) {
      await p.keyboard?.press?.("Escape").catch(() => {});
      continue;
    }
    n++;
    await page.waitForTimeout(600);
    if (topic === "referral" && /\b(other|something else|somewhere else)\b/i.test(pick.name)) {
      await page.evaluate(() => {
        const fresh = Array.from(document.querySelectorAll<HTMLInputElement>("form input, form textarea")).filter((e) =>
          e.getClientRects().length > 0 && !e.hasAttribute("data-ks-dd-old") && !e.value && !e.disabled &&
          !e.readOnly &&
          (e.tagName === "TEXTAREA" || ["text", ""].includes(e.getAttribute("type") ?? "")) &&
          !e.matches("[role=combobox]") &&
          !/card|cvc|cvv|key|token|secret|code|otp|phone|e-?mail|url|website|password|user ?name/i.test(
            `${e.name} ${e.id} ${e.placeholder} ${e.getAttribute("aria-label") ?? ""}`,
          )
        );
        if (fresh.length !== 1) return;
        const proto = fresh[0].tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(fresh[0], "Web search");
        fresh[0].dispatchEvent(new Event("input", { bubbles: true }));
        fresh[0].dispatchEvent(new Event("change", { bubbles: true }));
      }).catch(() => {});
    }
  }
  await page.evaluate(() =>
    document.querySelectorAll("[data-ks-dd],[data-ks-ddo],[data-ks-dd-old]").forEach((e) => {
      e.removeAttribute("data-ks-dd");
      e.removeAttribute("data-ks-ddo");
      e.removeAttribute("data-ks-dd-old");
    })
  ).catch(() => {});
  return n;
}

/** pages whose sign-up form this process sent, by the address it was sent from: never sent from there again */
const signupSent = new WeakMap<object, string>();

/** The one "Create account" submit of a new account's own form (Mux's sign-up, after the provider), pressed once, and only
 * when the form asks for nothing more: no password or email box, no required field left empty, no required box unticked,
 * no dropdown still on its placeholder. The caller has checked sign_up and accept_terms: the press makes the account and
 * agrees to the site's terms ("By clicking Create account above, you agree to our Terms of Service"). */
async function pressSignupSubmit(page: WPage): Promise<boolean> {
  // deno-lint-ignore no-explicit-any
  const p = page as any;
  if (!p.locator || signupSent.get(p) === page.url()) return false;
  const ready = await page.evaluate(() => {
    const shown = (e: Element) => e.getClientRects().length > 0;
    document.querySelectorAll("[data-ks-signup]").forEach((e) => e.removeAttribute("data-ks-signup"));
    const go = Array.from(
      document.querySelectorAll<HTMLButtonElement>("form button[type=submit], form input[type=submit]"),
    )
      .filter((b) =>
        shown(b) &&
        /^(create (my |your |an? )?(free )?account|(complete|finish) (your )?(sign[ -]?up|registration))$/i.test(
          (b.innerText || b.value || "").replace(/\s+/g, " ").trim(),
        )
      );
    if (go.length !== 1 || go[0].disabled || go[0].getAttribute("aria-disabled") === "true") return false;
    const form = go[0].closest("form")!;
    const fields = Array.from(form.querySelectorAll<HTMLInputElement>("input, textarea, select")).filter((e) =>
      shown(e) && e.type !== "hidden"
    );
    // a form that asks who the person is (an address, a password) is the sign-in routine's or the person's, not this
    if (fields.some((e) => /password|email|tel/.test(e.type))) return false;
    const need = (e: Element) => (e as HTMLInputElement).required || e.getAttribute("aria-required") === "true";
    if (
      fields.some((e) => need(e) && (/checkbox|radio/.test(e.type) ? !e.checked : !e.value.trim()))
    ) return false;
    if (Array.from(form.querySelectorAll("[role=combobox][data-placeholder]")).some(shown)) return false;
    if (
      Array.from(form.querySelectorAll("[role=checkbox][aria-required=true]")).some((e) =>
        shown(e) && e.getAttribute("aria-checked") !== "true"
      )
    ) return false;
    go[0].setAttribute("data-ks-signup", "");
    return true;
  }).catch(() => false);
  if (!ready) return false;
  signupSent.set(p, page.url());
  return await p.locator("[data-ks-signup]").click({ timeout: 5000 }).then(() => true, () => false);
}

/** Ticks the one unticked "I agree to the Terms" box of a new account's form (the user's accept_terms setting). A box that also
 * says anything about age, marketing or mail is not that box. */
function tickTerms(page: WPage): Promise<boolean> {
  return page.evaluate(() => {
    // a drawn checkbox keeps a native input beside it for the form (Fireworks): the two are one box
    const twin = (b: Element) =>
      b.matches("input:not([role])") && !!b.parentElement?.querySelector("[role=checkbox]:not(input)");
    const boxes = Array.from(document.querySelectorAll<HTMLElement>("input[type=checkbox],[role=checkbox]")).filter(
      (b) => {
        if (twin(b)) return false;
        if ((b as HTMLInputElement).checked || b.getAttribute("aria-checked") === "true") return false;
        let l: HTMLElement | null = (b as HTMLInputElement).labels?.[0] ?? b.closest("label") ?? b.parentElement;
        // a drawn checkbox: its words are in the nearest box that holds it and no other
        for (let up = 0; l && !l.innerText?.trim() && up < 3; up++) {
          const p: HTMLElement | null = l.parentElement;
          l = p && Array.from(p.querySelectorAll("input[type=checkbox],[role=checkbox]")).filter((x) => !twin(x))
                .length === 1
            ? p
            : null;
        }
        const t = (l?.innerText || b.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
        return t.length < 240 && /\b(I (agree|accept)|agree to)\b.*\bterms\b/i.test(t) &&
          !/\b(1[368]|age|years old|older|marketing|newsletter|updates|emails?|offers)\b/i.test(t);
      },
    );
    document.querySelectorAll("[data-ks-terms]").forEach((e) => e.removeAttribute("data-ks-terms"));
    if (boxes.length !== 1) return false;
    boxes[0].setAttribute("data-ks-terms", "");
    return true;
  }).then(async (found) => {
    if (!found) return false;
    // a real click: some drawn checkboxes ignore a scripted one (Fireworks). A box with no size of its own gets the script's.
    // deno-lint-ignore no-explicit-any
    const box = (page as any).locator?.("[data-ks-terms]");
    if (box && await box.click({ timeout: 3000 }).then(() => true, () => false)) return true;
    return await page.evaluate(() => {
      const b = document.querySelector<HTMLElement>("[data-ks-terms]");
      b?.click();
      return !!b;
    });
  }).catch(() => false);
}

export async function answerWelcome(
  page: WPage,
  domains: string[],
  email?: string,
  terms = false,
  /** looks at each screen before anything on it is ticked or pressed; read-only */
  observe?: (page: unknown) => Promise<void>,
  /** for a "Complete signup" page, which also needs the age statement; without it such a page is left alone */
  policy: SigninPolicy = DENY_POLICY,
): Promise<string[]> {
  const done: string[] = [];
  // an app that has only just drawn its form wipes what is typed or ticked before it has taken over the page (Fireworks)
  await page.waitForTimeout(3000);
  let optionChosen = false;
  let waits = 0;
  const chosen = new Set<string>();
  // a control that could not be pressed (a site banner's Dismiss behind the welcome overlay, OpenRouter) is left out of the
  // next look instead of ending the questions
  const dead = new Set<string>();
  let lastSkip: { screen: string; text: string } | null = null;
  for (let i = 0; i < 6 + dead.size && dead.size < 5; i++) {
    if (!urlOn(page.url(), domains)) break;
    await observe?.(page);
    const said = await page.evaluate(() => (document.body?.innerText ?? "").slice(0, 4000)).catch(() => "");
    if (isApplication(page.url(), String(said ?? "")) || isWaitlist(page.url(), String(said ?? ""))) {
      done.push("stopped: a waitlist or access application");
      break;
    }
    // a question about the person age or birth date is theirs to answer (OpenAI): nothing is pressed on that screen
    const asksAge = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLInputElement>("input, select")).some((e) =>
        e.getClientRects().length > 0 && !/checkbox|radio|hidden/.test(e.type) &&
        /^\s*(your )?(age|birth ?(day|date)|date of birth)\b/i.test(
          e.labels?.[0]?.innerText || e.getAttribute("aria-label") || e.placeholder || e.name || "",
        )
      )
    ).catch(() => false);
    if (asksAge === true) {
      done.push("stopped: an age question");
      break;
    }
    // a sign-up's last step has its own rules for every box and its one button; nothing below touches that page
    const fin = await finishTermsPage(
      page as unknown as PwPage,
      domains,
      { signInWhere: () => "site" },
      email && terms ? policy : DENY_POLICY,
    );
    if (fin.found) {
      done.push(...fin.steps.map((x) => x.replace(/^site -> /, "")));
      if (fin.stop) {
        done.push(`stopped: ${fin.stop}`);
        break;
      }
      continue;
    }
    if (email && terms && await tickTerms(page)) {
      done.push("terms/clicked");
      await page.waitForTimeout(400);
    }
    if (email && await pickRole(page)) done.push(`option "Other" (role)`);
    // a sign-up form's questions drawn as closed dropdowns (Mux): one generic answer each, as for any welcome question
    const answered = email ? await answerDropdowns(page) : 0;
    if (answered) done.push(`answered ${answered} dropdown question${answered > 1 ? "s" : ""}`);
    if (email && await fillNames(page, namesFrom(email))) {
      done.push("filled the setup fields");
      await page.waitForTimeout(600);
      let go = "";
      for (
        const name of ["Continue", "Next", "Create organization", "Create workspace", "Create workplace", "Create"]
      ) {
        if (dead.has(name)) continue;
        // a bare "Create" only as the button of an organization form
        if (
          name === "Create" &&
          !await page.evaluate(() => /create (an |your )?(organi[sz]ation|workspace)/i.test(document.body.innerText))
            .catch(() => false)
        ) continue;
        if (
          await (name === "Continue"
            ? pressNamed(page, name)
            : page.getByRole("button", { name, exact: true }).first().click({ timeout: 1200 })
              .then(() => true, () => false))
        ) {
          go = name;
          break;
        }
      }
      if (go) {
        done.push(`button "${go}"`);
        await page.waitForTimeout(2500);
        continue;
      }
    }
    // the form's own "Create account", once everything it asks is answered: the press makes the account and agrees to the
    // site's terms, so only with the person's sign_up AND accept_terms, and once
    if (email && terms && policy.sign_up && policy.accept_terms && await pressSignupSubmit(page)) {
      done.push("terms/clicked", "sent the sign-up form");
      await page.waitForTimeout(4000);
      continue;
    }
    const seen = await page.evaluate(() => {
      const vis = (e: Element) => (e as HTMLElement).offsetParent !== null;
      const txt = (e: Element) => ((e as HTMLElement).innerText || e.getAttribute("aria-label") || "").trim();
      const RADIO = "input[type=radio],[role=radio]";
      document.querySelectorAll("[data-ks-option]").forEach((e) => e.removeAttribute("data-ks-option"));
      // a drawn radio (role=radio) with its hidden native input beside it is one option, not two
      const drawn = document.querySelector("[role=radio]:not(input)");
      const all = Array.from(document.querySelectorAll<HTMLElement>(RADIO)).filter((r) =>
        !(drawn && r.matches("input") && (r.parentElement?.querySelector("[role=radio]:not(input)"))) &&
        // a later step's radios wait in the page undrawn (Exa): an option counts when it or its label is on screen
        [r, ...Array.from((r as HTMLInputElement).labels ?? []), r.closest("label")].some((e) =>
          !!e && Array.from(e.getClientRects()).some((b) => b.width > 0 && b.height > 0)
        )
      );
      // an option's words: its own text, its label (wrapped or by for=), its aria-label; a parent's text only while that
      // parent holds no other option
      const words = (r: HTMLElement) => {
        const i = r as HTMLInputElement;
        const own = (!r.matches("input") && r.innerText) || (i.labels && i.labels[0] && i.labels[0].innerText) ||
          r.getAttribute("aria-label") || (r.closest("label") as HTMLElement | null)?.innerText || "";
        if (own.trim()) return own.trim();
        const p = r.parentElement;
        return p && p.querySelectorAll(RADIO).length === 1 ? p.innerText.trim() : "";
      };
      const groupOf = (r: HTMLElement) =>
        r.closest("[role=radiogroup]") ?? (r.getAttribute("name") || r.closest("fieldset") || "one");
      const picked = (r: HTMLElement) => (r as HTMLInputElement).checked || r.getAttribute("aria-checked") === "true";
      const groups = new Map<unknown, HTMLElement[]>();
      for (const r of all) groups.set(groupOf(r), [...(groups.get(groupOf(r)) ?? []), r]);
      // a form can ask several questions on one screen: they are answered one group at a time, then it is sent
      const open = [...groups.values()].find((g) => !g.some(picked)) ?? [];
      const options: string[] = [];
      for (const r of open) {
        const w = words(r);
        if (!w) continue;
        r.setAttribute("data-ks-option", String(options.length));
        options.push(w);
      }
      // a default the site chose stands, unless the choice is about a plan or money: then nothing leads on from here
      const answered = groups.size > 0 && !open.length;
      const paid = answered &&
        /[$€£]|\b(pay|paid|plans?|pricing|per month|trial|upgrade|subscri\w*|credits?|billing)\b/i.test(
          all.map((r) => words(r)).join(" "),
        );
      // while a dialog or modal is up, only its own controls count: the page behind it is covered anyway
      const overlay = Array.from(
        document.querySelectorAll("[role=dialog],[role=alertdialog],[aria-modal=true],dialog[open]"),
        // a dialog with nothing in it to press is not a modal (Fireworks keeps a closed consent box in the page)
      ).filter((d) =>
        vis(d) &&
        Array.from(d.querySelectorAll<HTMLElement>("button,[role=button],input[type=submit]")).some((b) => // and it is really what is on screen: a closed consent box can keep its buttons laid out, unseen
        {
          const r = b.getBoundingClientRect();
          if (!r.width || !txt(b)) return false;
          const hit = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
          return !!hit && (b === hit || b.contains(hit));
        })
      );
      const scope: ParentNode[] = overlay.length ? overlay : [document];
      const buttons = scope.flatMap((r) => Array.from(r.querySelectorAll("button,[role=button],input[type=submit]")))
        .filter((e) => vis(e) && !(e as HTMLButtonElement).disabled && e.getAttribute("aria-disabled") !== "true").map((
          e,
        ) => txt(e) || (e as HTMLInputElement).value || "");
      // the screen's words too: the steps of one questionnaire often share a URL and their buttons (Cohere, 1 of 3)
      const words500 = scope.map((r) => (r === document ? document.body : r as HTMLElement)?.innerText ?? "").join(" ")
        .replace(/\s+/g, " ").slice(0, 500);
      return { options, answered, paid, buttons, words: words500 };
    }).catch(() => null);
    if (!seen) break;
    // a Skip that leaves the same screen up did nothing (Exa draws one over required questions): look past it next time
    const screen = JSON.stringify([page.url(), seen]);
    if (lastSkip && screen === lastSkip.screen) dead.add(lastSkip.text);
    lastSkip = null;
    let buttons = seen.buttons.filter((b) => !dead.has(b.replace(/\s+/g, " ").trim()));
    // a plan or a price is already selected: going on would take it, so only a way past the screen may be pressed
    if (seen.paid) buttons = buttons.filter((b) => !ADVANCE.test(b.trim()));
    const mv = nextMove(
      seen.options.length ? { options: seen.options, buttons } : {
        options: [],
        buttons,
        afterOption: seen.answered || optionChosen,
        chosen: [...chosen],
      },
    );
    if (!mv) {
      // the next step of a wizard can take seconds to draw after a press (Fireworks): look twice more before giving up
      if (done.length && waits++ < 2) {
        await page.waitForTimeout(2500);
        continue;
      }
      break;
    }
    try {
      if (mv.kind === "option" && seen.options.length) {
        // press the radio itself (a card's text is often split across elements, and its click handler is on the input)
        const at = seen.options.map((x) => x.replace(/\s+/g, " ").trim()).indexOf(mv.text);
        if (at < 0) break;
        await page.evaluate((i: number) => {
          const r = document.querySelector<HTMLElement>(`[data-ks-option="${i}"]`);
          r?.click();
        }, at);
      } else if (!await pressNamed(page, mv.text)) throw new Error("not pressed");
    } catch {
      dead.add(mv.text);
      continue;
    }
    if (mv.kind === "skip") lastSkip = { screen, text: mv.text };
    // the skip asked whether we were sure and we stayed: it is not pressed again
    if (STAY.test(mv.text)) {
      lastSkip = null;
      // (the question is usually a dialog, so the Skip itself is not among the buttons seen now)
      for (const d of done) {
        const b = d.match(/^skip "(.*)"$/)?.[1];
        if (b && SKIP.test(b)) dead.add(b);
      }
    }
    done.push(`${mv.kind} "${mv.text.slice(0, 40)}"`);
    optionChosen = mv.kind === "option" ? true : false;
    if (mv.kind === "option") chosen.add(mv.text);
    await page.waitForTimeout(2200);
  }
  return done;
}

/** Once, for an untouched failure straight after a consent this run gave (a first-time sign-up). */
/** A run the recipe reads as signed out, right after a sign-in that came to rest on a new account's setup, or that this
 * run's own steps show made a new account (a provider consent, a terms or first-time press: accountOf "signed_up"). A
 * setup screen at an address the recipe lists as a login pattern (Anthropic's /create, 2026-12-19: Google, consent, two
 * terms presses, then a question screen) is still the new account's, so the welcome answers get it (the caller also
 * checks that the page offers no sign-in: firstTimePage). Pure. */
export function setupAfterSignIn(status: string, signin?: readonly string[] | null): boolean {
  if (status !== "needs-login" || !signin?.length) return false;
  return signin.some((x) =>
    /^welcome: |^setup at |^signed in at [^/]+\/(onboarding|welcome|getting-started)(\/|$)/.test(x)
  ) || accountOf(signin) === "signed_up";
}

export function retryAfterSignUp(round: number, status: string, signin?: string[] | null): boolean {
  return round === 0 && status === "error" && !!signin?.some((x) => /-> consent\/clicked$/.test(x));
}
