// One site's key through Playwright, end to end:  deno run -A tools/pw_get.ts <site> [--label L] [--fresh|--extension] [--profile EMAIL] [--perm P]... [--yes]
//   sign in (the recipe's SSO, the profile's own account) if the page asks  ->  replay the recipe  ->  mint (only with --yes)
//   ->  the recipe's check  ->  hand the key to `keystand add --stdin` (ledger, stores, label) through a pipe.
// Without --yes it is a canary: it replays up to the create button and stops. The key is never printed or put on a command line.
import { planRecipe } from "../src/playwright/plan.ts";
import { runPlan, type RunResult } from "../src/playwright/run.ts";
import { connectExtension, endSession, launchFresh, type Session } from "./pw_connect.ts";
import { cleanPolicy, loadSigninFns, type SigninPolicy, signInSSO } from "./pw_signin.ts";
import { checkKey, type CheckVerdict } from "./pw_check.ts";
import { emailCodeReader } from "./pw_gmail.ts";
import { jobPolicy } from "../src/helper/policy.ts";
import { nextMove } from "../src/playwright/welcome.ts";
import { urlOn } from "../src/core/pyurl.ts";
import * as fs from "../src/core/fs.ts";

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
  mint: boolean;
  /** the sign-in policy for this profile (the helper's jobPolicy); none = the strictest: no sign-in at all */
  policy?: SigninPolicy;
  /** receives the key; default: `keystand add <site> --label L --stdin --json` */
  deliver?: (site: string, label: string, key: string) => Promise<{ ok: boolean; note?: string }>;
  session?: Session;
  /** the fetch the recipe check uses (tests inject a fake) */
  fetchFn?: typeof fetch;
}
export interface GetResult {
  /** the sign-in routine's fixed-word steps ("site -> sso/stopped (no-route)"), when it stopped */
  signin?: string[];
  site: string;
  label: string;
  status: RunResult["status"] | "signin-stopped";
  detail?: string;
  check?: CheckVerdict;
  delivered?: boolean;
  steps: number;
  /** the new key's row on the site's keys page (what the site shows; never a key) */
  pin?: RunResult["pin"];
  /** what was in the way when the run failed (counts and fixed words); a native prompt's kind */
  layers?: RunResult["layers"];
  prompt?: string;
}

export async function deliverViaKeystand(
  site: string,
  label: string,
  key: string,
): Promise<{ ok: boolean; note?: string }> {
  const p = new Deno.Command("keystand", {
    args: ["add", site, "--label", label, "--stdin", "--json"],
    stdin: "piped",
    stdout: "piped",
    stderr: "piped",
  }).spawn();
  const w = p.stdin.getWriter();
  await w.write(new TextEncoder().encode(key + "\n"));
  await w.close();
  const out = await p.output();
  return { ok: out.success, note: out.success ? undefined : new TextDecoder().decode(out.stderr).slice(0, 200) };
}

export async function getKey(o: GetOpts): Promise<GetResult> {
  // deno-lint-ignore no-explicit-any
  const recipe: any = o.recipe ??
    JSON.parse(await Deno.readTextFile(new URL(`recipes/v2/${o.site}.json`, ROOT)));
  const plan = planRecipe(recipe);
  const label = o.label ?? `ks-test-${o.site}`;
  const own = !o.session;
  const dir = o.mode === "fresh" && own ? await Deno.makeTempDir({ prefix: "keystand-pw-" }) : null;
  const s = o.session ??
    (o.mode === "fresh"
      ? await launchFresh(dir!)
      : await connectExtension({ userDataDir: o.chromeDir, profileDirectory: o.profileDirectory }));
  let ok = false;
  try {
    const fns = await loadSigninFns(new URL("extension/", ROOT));
    const emailCode = plan.steps.some((x) => x.op === "gmailCode") && o.profileEmail
      ? emailCodeReader(
        // deno-lint-ignore no-explicit-any
        async () => await (s.page as any).context().newPage(),
        fns.signInGmailRows.toString(),
      )
      : undefined;
    const run = () =>
      runPlan(s.page, plan, {
        label,
        mode: o.mint ? "mint" : "canary",
        approveMint: () => Promise.resolve(o.mint),
        perms: o.perms,
        emailCode,
      });
    let r = await run();
    let signin: string[] | null = null;
    if (r.status === "needs-login" && o.profileEmail) {
      // deno-lint-ignore no-explicit-any
      const si = await signInSSO(s.page as any, plan, fns, {
        profile: o.profileEmail,
        providers: recipe.signIn?.sso ?? ["google"], // a recipe that names none: the profile's own Google account, like the extension
        policy: o.policy,
      });
      if (!si.ok) {
        return {
          site: o.site,
          label,
          status: "signin-stopped",
          detail: si.reason,
          steps: si.steps.length,
          signin: si.steps,
        };
      }
      r = await run();
      signin = si.steps;
    }
    // a new account lands on welcome questions before the product: skip them or pick the most neutral answer (never type, never
    // anything about plans, cards or teams), then replay once more
    if (r.status === "error" && (r.failedAt ?? 0) <= 1 && o.profileEmail) {
      // deno-lint-ignore no-explicit-any
      const moves = await answerWelcome(s.page as any, plan.domains);
      if (moves.length) {
        signin = [...(signin ?? []), ...moves.map((m) => `welcome: ${m}`)];
        r = await run();
      }
    }
    await logShadow(o.site, r.shadow);
    ok = r.status === "minted" || r.status === "ran" || r.status === "canary-ok";
    const out: GetResult = {
      site: o.site,
      label,
      status: r.status,
      ...(r.error ? { detail: r.error } : {}),
      steps: r.log.length,
      ...(signin && r.status === "needs-login" ? { signin } : {}), // signed in by the routine, signed out by the replay
    };
    if (r.pin) out.pin = r.pin;
    if (r.layers) out.layers = r.layers;
    if (r.prompt) out.prompt = r.prompt;
    const key = r.status === "minted" ? r.takeKey() : null;
    if (key) {
      out.check = await checkKey(recipe, key, o.fetchFn);
      const d = await (o.deliver ?? deliverViaKeystand)(o.site, label, key);
      out.delivered = d.ok;
      if (!d.ok && d.note) out.detail = d.note;
    }
    return out;
  } finally {
    if (own) {
      await endSession(s, ok, o.keepTabOnFailure === true);
      if (dir) await Deno.remove(dir, { recursive: true }).catch(() => {});
    }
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
    a[a.indexOf(x) - 1] !== "--profile-dir"
  );
  if (!site) {
    console.error(
      "usage: pw_get.ts <site> [--label L] [--fresh|--extension] [--profile EMAIL] [--profile-dir FOLDER] [--chrome-dir DIR] [--perm P]... [--yes]",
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
  });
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

/** Presses through welcome questions on the recipe's own domains. Returns what it pressed (kind and words), at most 6 presses. */
export async function answerWelcome(page: WPage, domains: string[]): Promise<string[]> {
  const done: string[] = [];
  let optionChosen = false;
  for (let i = 0; i < 6; i++) {
    if (!urlOn(page.url(), domains)) break;
    const seen = await page.evaluate(() => {
      const vis = (e: Element) => (e as HTMLElement).offsetParent !== null;
      const txt = (e: Element) => ((e as HTMLElement).innerText || e.getAttribute("aria-label") || "").trim();
      // a radio's words: its label (wrapped or by for=), its aria-label, else its parent's text; the input itself may be hidden
      const words = (r: Element) => {
        const i = r as HTMLInputElement;
        return ((i.labels && i.labels[0] && i.labels[0].innerText) || r.getAttribute("aria-label") ||
          (r.closest("label") as HTMLElement | null)?.innerText ||
          (r.parentElement as HTMLElement | null)?.innerText || "").trim();
      };
      const options = Array.from(document.querySelectorAll("input[type=radio],[role=radio]")).map(words).filter(
        Boolean,
      );
      // while a dialog or modal is up, only its own controls count: the page behind it is covered anyway
      const overlay = Array.from(
        document.querySelectorAll("[role=dialog],[role=alertdialog],[aria-modal=true],dialog[open]"),
      ).filter(vis);
      const scope: ParentNode[] = overlay.length ? overlay : [document];
      const buttons = scope.flatMap((r) => Array.from(r.querySelectorAll("button,[role=button],input[type=submit]")))
        .filter(vis).map((
          e,
        ) => txt(e) || (e as HTMLInputElement).value || "");
      return { options, buttons };
    }).catch(() => null);
    if (!seen) break;
    const mv = nextMove(optionChosen ? { options: [], buttons: seen.buttons, afterOption: true } : seen);
    if (!mv) break;
    try {
      if (mv.kind === "option" && seen.options.length) {
        // press the radio itself (a card's text is often split across elements, and its click handler is on the input)
        const at = seen.options.map((x) => x.replace(/\s+/g, " ").trim()).indexOf(mv.text);
        if (at < 0) break;
        await page.evaluate((i: number) => {
          const r = document.querySelectorAll("input[type=radio],[role=radio]")[i] as HTMLElement | undefined;
          r?.click();
        }, at);
      } else await page.getByRole("button", { name: mv.text, exact: true }).first().click({ timeout: 4000 });
    } catch {
      break;
    }
    done.push(`${mv.kind} "${mv.text.slice(0, 40)}"`);
    optionChosen = mv.kind === "option" ? true : false;
    await page.waitForTimeout(2200);
  }
  return done;
}
