// Runs a PwPlan (src/playwright/plan.ts) on a Playwright page. The page is described by the few methods used here, so any
// Playwright Page fits: a launched browser, a CDP attach, or the Playwright Extension in the user's own Chrome.
//
// The rules the Keystand extension enforces and this runner keeps:
//   * every action happens on the recipe's own https domains (urlOn), checked before each step
//   * a plain click on destructive wording (delete, revoke, regenerate...) is refused: the recipe's revoke is its own flow
//   * the create click (mint) is its own step: canary mode locates it and never clicks; mint mode needs approveMint
//   * readKey takes only ONE key-like string that was not on the page before the mint click and fits the prefix
//   * the key never leaves memory through this module's results: only length and a masked form are returned; the caller
//     takes the value once with result.takeKey()
import { findKeyRow } from "./row_finder.ts";
import { readCheckVars } from "./checkvars.ts";
import { base64SecretOk, type IdPartRead, partValueOk } from "../core/recipe/parts.ts";
import { DESTRUCTIVE_RE } from "../core/patterns.ts";
import { type HeldBy, heldByInPage, markAssociated, pressDetail, type PressWhy, whyNot } from "./press_why.ts";

/** The longest a control the page holds (pointer-events: none from a wrapper, `inert`) is waited for before its press. */
export const HELD_WAIT_MS = 20_000;
import { urlOn } from "../core/pyurl.ts";
import { LOGIN_ONLY_HOSTS } from "../core/sensitive.ts";
import { CAPTCHA_SEL, captchaOnPage } from "../core/captcha.ts";
import { defaultLabel } from "../core/labels.ts";
import { shortKeyFits, shortKeyRegexMin } from "../core/injection.ts";
import {
  emptyListShown,
  isKeysList,
  type KeyRow,
  type ListBefore,
  listPageOf,
  listPicture,
  type ListSeen,
  loadEngineSource,
  type Named,
  namedRows,
  pinRows,
  type RowPin,
} from "./rows.ts";
import type { Layers } from "../core/layers.ts";
import { type LayerPage, type LayerWatch, type Root, watchLayers } from "./layers.ts";
import { type Loc, type PwPlan, type PwStep } from "./plan.ts";
import { buildCapsule, writeCapsule } from "../core/capsule.ts";
import { settings as devlogSettings } from "../core/devlog.ts";
import { snapshotPage } from "./capsule.ts";
import { CAPTURE_MAX_BODIES, keepBody, keyFromCapture, siteIdFromCapture } from "./capture.ts";
import { agreeWord, type LoopSettings, type ShadowLine, shadowLine } from "./loop.ts";
import {
  type Act,
  HUMAN_STOPS,
  MAX_MOVES,
  type ReachDecision,
  reachDetail,
  type ReachResult,
  RECOVER_ACTS,
  RECOVER_MOVES,
  runReach,
} from "./reach.ts";
import { pageIO, type ReachPage } from "./reach_page.ts";
import { type Alt, altFor } from "./alt_target.ts";
import { joinedTokens, pickShown, readShown, type Shown } from "./pick_key.ts";
import { classifyScreen } from "./screen.ts";
import { type Snap, type SnapPage, takeSnapshot, toLines } from "./snapshot.ts";

export interface PwLocator {
  count(): Promise<number>;
  nth(i: number): PwLocator;
  last(): PwLocator;
  locator(sel: string): PwLocator;
  getByRole(role: string, o: { name: string | RegExp; exact?: boolean }): PwLocator;
  getByText(t: string | RegExp, o?: { exact?: boolean }): PwLocator;
  first(): PwLocator;
  or(other: PwLocator): PwLocator;
  isVisible(): Promise<boolean>;
  boundingBox?(): Promise<{ width: number; height: number } | null>;
  click(o?: { timeout?: number; position?: { x: number; y: number } }): Promise<void>;
  dblclick(o?: { timeout?: number; position?: { x: number; y: number } }): Promise<void>;
  hover(o?: { timeout?: number }): Promise<void>;
  fill(v: string, o?: { timeout?: number }): Promise<void>;
  innerText(): Promise<string>;
  inputValue(o?: { timeout?: number }): Promise<string>;
  check(o?: { timeout?: number }): Promise<void>;
  uncheck(o?: { timeout?: number }): Promise<void>;
  isChecked(): Promise<boolean>;
  getAttribute(n: string): Promise<string | null>;
  waitFor(o?: { timeout?: number }): Promise<void>;
  selectOption(v: { label: string }, o?: { timeout?: number }): Promise<unknown>;
}
export interface ShadowLook {
  at: "start" | "failed";
  /** what decides today (the recipe's loginPatterns) */
  old: "login" | "not-login";
  url: string;
  page: string;
}
export interface PwResponse {
  url(): string;
  text(): Promise<string>;
}
export interface PwPage {
  on(ev: "response", fn: (r: PwResponse) => void): unknown;
  off(ev: "response", fn: (r: PwResponse) => void): unknown;
  goto(url: string, o?: { waitUntil?: string; timeout?: number }): Promise<unknown>;
  url(): string;
  locator(sel: string): PwLocator;
  getByRole(role: string, o: { name: string; exact?: boolean }): PwLocator;
  getByText(t: string | RegExp, o?: { exact?: boolean }): PwLocator;
  evaluate<T, A = undefined>(fn: (arg: A) => T, arg?: A): Promise<T>;
  waitForTimeout(ms: number): Promise<void>;
  keyboard: { down(k: string): Promise<void>; up(k: string): Promise<void> };
  mouse: { wheel(x: number, y: number): Promise<void> };
  setViewportSize(s: { width: number; height: number }): Promise<void>;
  /** present on a real Playwright page: the layer watcher uses them (popups, native dialogs, frames) */
  frames?(): unknown[];
  isClosed?(): boolean;
}

export type RunStatus = "canary-ok" | "minted" | "needs-login" | "error" | "ran";
export interface StepLog {
  i: number;
  op: string;
  ok: boolean;
  note?: string;
}
export interface RunResult {
  status: RunStatus;
  error?: string;
  /** the step number a failure belongs to */
  failedAt?: number;
  /** the run failed with at most one step done (optional steps that weren't there don't count) and before any create click:
   * signing in or answering welcome questions and running again is safe */
  untouched?: boolean;
  /** needs-login from a sign-in page met after the recipe pressed something, before its create click (midRecipeSignIn) */
  midRecipe?: boolean;
  log: StepLog[];
  keyLength?: number;
  keyMask?: string;
  /** the new key's row on the site's keys page (masked display and ids the site shows; never a key), when one was seen */
  pin?: RowPin | null;
  /** the site's own id for the new key, read from the create response's record that carried our label (decided 2026-12-18:
   * the ledger keeps it as the certain siteKeyId; always read after a mint, not only when the page read failed) */
  siteKeyIdHint?: string;
  /** non-secret values read from the page for the recipe's check (check.vars): short letters/digits only */
  checkVars?: Record<string, string>;
  /** report only, after a mint: could the new key's row and delete control be found by its name? */
  rehearsal?: { found: boolean; url: string } | null;
  /** what was in the way when the run failed (counts and fixed words only; src/core/layers.ts) */
  layers?: Layers | null;
  /** engine_loop shadow: one line per step boundary, fixed words and counts only (the caller writes them to the dev log) */
  engineShadow?: ShadowLine[];
  /** engine_loop on: one line per time the reach loop ran (where, how many moves, how it ended): fixed words and counts */
  engineReach?: string[];
  /** one line per press that Playwright could not make at once: the step, the fixed reason (press_why.ts), what was tried
   * and how it ended. Fixed words and counts only (the caller writes them to the dev log). */
  pressWhy?: string[];
  /** fixed kinds only (src/core/notices.ts): "trial" when a screen the reach loop passed said a card-free trial started */
  notices?: string[];
  /** shadow comparison: the runner's own sign-in verdict beside the classifier's answer, fixed words only */
  shadow?: ShadowLook[];
  /** a native prompt (alert, confirm, prompt) stopped the run: its kind only */
  prompt?: string;
  /** an emailed code is needed and the run can't read or use it (fixed words: email-code, email-code-rejected); the create press may already have happened */
  human?: string;
  /** the run accepted the site's terms on this page as part of its create press (TERMS_MINTS) */
  terms?: string;
  /** hands the key over once; afterwards it is gone from memory */
  takeKey(): string | null;
  /** a two-part key's id part (plan.idPart), handed over once like the key; null for every other recipe */
  takeIdPart?(): string | null;
}

export interface RunOpts {
  label?: string;
  mode?: "canary" | "mint";
  approveMint?: (site: string) => Promise<boolean>;
  /** the permission labels wanted (checkPerms); default: the recipe's own `perms` */
  perms?: string[];
  /** reads the newest emailed code (gmailCode); null when none arrives. Returns only the code. */
  emailCode?: (q: { from?: string; since?: number; want?: string; after?: number }) => Promise<string | null>;
  /** values for {scope:name} placeholders in a recipe step (get --scope name=value) */
  scopes?: Record<string, string>;
  /** the site's strict key regex (patterns/<site>.json), handed on only when it vouches for keys shorter than the generic
   * shape (Segmind: 19 characters); the read then counts such a key too. None: the generic shape alone. */
  keyRegex?: string | null;
  stepTimeoutMs?: number;
  /** the person's sign_up and accept_terms settings are both on: a TERMS_MINTS box may be ticked */
  acceptTerms?: boolean;
  /** the extension's in-page code (extension/engine.js) used to read the keys list; default: read from this checkout */
  engineSource?: string | null;
  /** the data folder, for the failure record (default: KEYSTAND_HOME or ~/.keystand) */
  home?: string;
  /** engine_loop shadow (src/playwright/loop.ts): at each step boundary classify the page and say what the loop would do.
   * Report only: nothing is clicked and the run is not changed. Off when absent. */
  engineShadow?: { settings: LoopSettings; email?: string };
  /** engine_loop (src/core/engineloop.ts). `report`: write the shadow lines (what the loop WOULD do beside what the recipe
   * did). `recover` (default true): the reach loop (src/playwright/reach.ts) ACTS as a bounded recovery, once per step,
   * when a step before the create click could not target or press its control (RECOVERABLE), and once when the create
   * button itself is seen to be covered BEFORE anything is pressed on it; never once the create click was tried. In mode
   * `shadow` the recovery has its own table (RECOVER_ACTS: no navigation); `mode: "on"` gives it the whole policy table and also
   * runs the loop before the first step of a recipe with no steps of its own for first-run screens (plainReach). */
  engineLoop?: {
    mode: "shadow" | "on";
    report?: boolean;
    recover?: boolean;
    settings: LoopSettings;
    email?: string;
    /** recipe work only (tools/pw_get.ts with KEYSTAND_PW_WHERE=1, never a job): each screen the reach loop saw, as
     * snapshot lines (control names; typed values and key-like text are already left out by the snapshot) */
    dump?: (lines: string[]) => void;
  };
}

/** A recipe with no steps of its own for getting there: everything before its create click is a goto, a wait, a plain
 * click or a fill, none of them optional. Only such a recipe gets the reach loop before its first step; one that carries
 * its own optional steps for first-run screens keeps them, and gets the loop only as the bounded recovery. */
export function plainReach(plan: PwPlan): boolean {
  const m = plan.steps.findIndex((s) => s.op === "mint");
  if (m < 0) return false;
  return plan.steps.slice(0, m).every((s) =>
    s.op === "goto" || s.op === "waitFor" || s.op === "viewport" ||
    ((s.op === "click" || s.op === "fill") && !s.optional)
  );
}

/** Is step `i` one of the recipe's leading clicks: a plain click before any fill, select, hover, key press or create,
 * and not the last such click (that one opens the form, or picks what the create click makes)? Only these may be passed
 * over when the page is already the keys page (alt_target.ts `nav-passed`). Never an optional step (those skip themselves),
 * never a double click or one that waits for something. */
export function leadClick(plan: PwPlan, i: number): boolean {
  const s = plan.steps[i];
  if (!s || s.op !== "click" || s.optional || s.dbl || s.expect) return false;
  const pass = new Set(["click", "goto", "waitFor", "viewport", "scroll"]);
  const hard = plan.steps.findIndex((x) => !pass.has(x.op));
  if (hard < 0 || i >= hard || plan.steps[hard].op === "readKey") return false;
  let last = -1;
  for (let k = 0; k < hard; k++) {
    if (plan.steps[k].op === "click" && !(plan.steps[k] as { optional?: boolean }).optional) last = k;
  }
  return i < last;
}

/** The step failures the reach loop may try to recover from (and no others). */
export const RECOVERABLE =
  /(click|fill|hover|select) target not found|covered|could not be pressed|did not appear|element never appeared/;
const RECOVER_OPS: ReadonlySet<string> = new Set(["click", "fill", "hover", "select", "waitFor"]);

/** Sites whose create press for a new account is the Continue under one required terms box. The box is ticked only when
 * its whole text is the one the maintainer approved for that site, and only with sign_up and accept_terms on; any other
 * wording stops the run. Nothing else on the page (a marketing box) is touched, and Continue is the run's mint. */
export const TERMS_MINTS: Record<string, { at: RegExp; words: string; button: string; terms: string }> = {
  "google-ai-studio": {
    at: /^https:\/\/aistudio\.google\.com\/app\/onboarding/,
    words:
      "I acknowledge that I am at least 18 years old, and that I am a developer using the service for professional or business purposes to build products for users 18+",
    button: "Continue",
    terms: "https://aistudio.google.com/app/onboarding",
  },
};

const ROLES = ["button", "link", "tab", "option", "menuitem", "checkbox", "textbox", "combobox", "switch", "radio"];
const KEYISH = /[A-Za-z0-9][A-Za-z0-9_\-.]{19,}/g;
/** Key-like strings in `t`: KEYISH's 20+ characters, and, when the site's own strict key regex vouches for shorter keys
 * (`short`: patterns/<site>.json, e.g. Segmind's SG_ and 16 hex, 19 in all), whole tokens under 20 that match it in full
 * and are no plain word (shortKeyFits, the extension engine's rule since engine 11). No `short`: KEYISH alone. */
export function keyish(t: string, short: string | null): string[] {
  const out: string[] = [...(t.match(KEYISH) ?? [])];
  if (!short) return out;
  // whole tokens only: never a slice of a longer string
  for (const m of t.match(/[A-Za-z0-9_.~+/=-]+/g) ?? []) if (m.length < 20 && shortKeyFits(m, short)) out.push(m);
  return out;
}
/** A site's masked display ("ab_cd...wxyz", with enough dots to be long) has a key's characters and is never the key. */
const masked = (s: string) => s.includes("...");

export function locator(page: Root, l: Loc, scopes: Record<string, string> = {}, exact = false): PwLocator {
  switch (l.kind) {
    case "chain": {
      // a frame or shadow-root chain: each host in turn (an iframe is entered, a shadow host is a plain locator: Playwright's
      // CSS already pierces open shadow roots), then the control inside the last one
      let root: Root = page;
      for (const h of l.hosts) {
        root = /(^|[^a-z])i?frame([^a-z]|$)/i.test(h) && root.frameLocator
          ? root.frameLocator(h)
          : (root.locator(h) as unknown as Root);
      }
      return locator(root, l.leaf, scopes, exact);
    }
    case "role":
      return page.getByRole(l.role, { name: l.name, exact });
    case "name": {
      let loc = page.locator(`[aria-label=${JSON.stringify(l.name)}]`);
      for (const r of ROLES) loc = loc.or(page.getByRole(r, { name: l.name, exact }));
      return loc;
    }
    case "text":
      return page.getByText(l.text, { exact });
    case "xpath":
      return page.locator("xpath=" + l.xpath);
    case "css":
      return page.locator(l.css);
    case "textRe": {
      // {scope:name} becomes the value the caller gave, escaped so it is matched as plain text
      const re = l.re.replace(/\{scope:([a-z_]+)\}/g, (_m, k: string) => {
        if (!(k in scopes)) throw new Error(`this step needs --scope ${k}=<value>`);
        return scopes[k].replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      });
      return page.getByText(new RegExp(re, "i"));
    }
  }
}

/** A control's label that the page hides at this window width (`sr-only`: a 1 px clipped span inside the button) is not
 * what a person presses: the button, link or menu item around it is (Daytona's "Create API Key" at a narrow width). The
 * same for a radio or tick box drawn by its label, the control itself a clipped 1 px span (Cloudflare's "7 days"). */
async function pressable(el: PwLocator): Promise<PwLocator> {
  const box = await el.boundingBox?.().catch(() => null);
  if (!box || (box.width > 3 && box.height > 3)) return el;
  const up = el.locator(
    "xpath=ancestor::*[self::button or self::a or self::label or @role='button' or @role='menuitem' or @role='tab'][1]",
  );
  return (await up.count().catch(() => 0)) === 1 ? up : el;
}

/** Does a link's text say about what the step's words say? The words must be whole words in it, and the text not much
 * longer than they are ("Skip" is "Skip for now"; "Other" is not "LangChain and other frameworks"). No text: yes. */
export function aboutLabel(labels: string[], said: string): boolean {
  const t = said.replace(/\s+/g, " ").trim().toLowerCase();
  if (!t || !labels.length) return true;
  return labels.some((raw) => {
    const l = raw.replace(/\s+/g, " ").trim().toLowerCase();
    if (!l) return false;
    const at = t.indexOf(l);
    if (at < 0) return false;
    const edge = (c: string | undefined) => c === undefined || !/[a-z0-9]/.test(c);
    return edge(t[at - 1]) && edge(t[at + l.length]) && t.length <= Math.max(l.length * 2, l.length + 10);
  });
}

/** The first alternative that shows a visible element (after textRe / pick). */
async function find(
  page: PwPage,
  locs: Loc[],
  o: {
    pick?: "first" | "last" | number;
    textRe?: string;
    timeoutMs: number;
    scopes?: Record<string, string>;
    /** where to look, in order (open dialogs, the page, its frames); default: the page */
    roots?: () => Promise<Root[]>;
    /** called once when the control has not shown for 2.5 s: close a promo modal or decline a banner */
    onStall?: () => Promise<boolean>;
    /** an optional step: its words as a mere PART of a longer link are not its control (see `aboutLabel`) */
    tight?: boolean;
  },
): Promise<PwLocator | null> {
  const re = o.textRe ? new RegExp(o.textRe, "i") : null;
  // A recipe that names both a selector and a label means "that element, labelled so", as the extension reads it: the
  // selector is tried first and must carry the label. The label alone comes after ("API Key" is also in an "API Keys" link).
  const labels = locs.flatMap((l) =>
    l.kind === "name" || l.kind === "role" ? [l.name] : l.kind === "text" ? [l.text] : []
  )
    .filter((x): x is string => !!x).map((x) => x.toLowerCase());
  const isSel = (l: Loc) => l.kind === "css" || l.kind === "chain" || l.kind === "xpath";
  const ordered = labels.length ? [...locs.filter(isSel), ...locs.filter((l) => !isSel(l))] : locs;
  // a label is tried as the whole name before it is tried as part of one: "API key" is the button, not the "API keys"
  // link above it in the sidebar (Pinecone)
  const tries = ordered.flatMap((l): Array<{ l: Loc; exact: boolean }> =>
    l.kind === "name" || l.kind === "role" || l.kind === "text"
      ? [{ l, exact: true }, { l, exact: false }]
      : [{ l, exact: false }]
  );
  const labelled = async (el: PwLocator) => {
    const at = el as unknown as { getAttribute?: (n: string) => Promise<string | null> };
    if (!at.getAttribute) return true;
    const said = `${await el.innerText().catch(() => "")} ${
      await at.getAttribute("aria-label").catch(() => "") ?? ""
    } ${await at.getAttribute("title").catch(() => "") ?? ""}`.replace(/\s+/g, " ").toLowerCase();
    return labels.some((x) => said.includes(x));
  };
  const t0 = Date.now();
  let stalled = false;
  do {
    const roots = o.roots ? await o.roots().catch(() => [page as unknown as Root]) : [page as unknown as Root];
    for (const root of roots) {
      for (const { l, exact } of tries) {
        const loc = locator(root, l, o.scopes, exact);
        const n = Math.min(await loc.count().catch(() => 0), 12);
        const vis: PwLocator[] = [];
        for (let i = 0; i < n; i++) {
          const el = loc.nth(i);
          if (!(await el.isVisible().catch(() => false))) continue;
          if (re && !re.test(await el.innerText().catch(() => ""))) continue;
          if (labels.length && isSel(l) && !(await labelled(el))) continue;
          // a page's "Skip to content" link is "visible" (a 1 px box) and cannot be pressed: a recipe's Skip is not it
          if (
            (l.kind === "name" || l.kind === "role" || l.kind === "text") && !exact &&
            !labels.some((x) => x.startsWith("skip to")) &&
            /^\s*skip (to\b|navigation)/i.test(await el.innerText().catch(() => ""))
          ) continue;
          // An optional step's control is often not there (a first-visit question's "Other"). Its words inside a longer
          // link somewhere else on the page are not it: pressing that link leaves the page (Linkup's home, whose link
          // to its docs has the word in it, 2026-12-19). A link is taken only when it says about what the step says.
          if (o.tight && !exact && (l.kind === "name" || l.kind === "role" || l.kind === "text")) {
            const a = el.locator("xpath=ancestor-or-self::a[@href][1]");
            if ((await a.count().catch(() => 0)) === 1) {
              const said = `${await a.innerText().catch(() => "")}`.trim() ||
                (await a.getAttribute("aria-label").catch(() => "") ?? "");
              if (!aboutLabel(labels, said)) continue;
            }
          }
          vis.push(el);
        }
        if (vis.length) {
          const hit = o.pick === "last"
            ? vis[vis.length - 1]
            : typeof o.pick === "number"
            ? vis[o.pick] ?? null
            : vis[0];
          return hit ? await pressable(hit) : null;
        }
      }
    }
    if (!stalled && o.onStall && Date.now() - t0 > 2500) {
      stalled = true;
      await o.onStall().catch(() => false);
    }
    await page.waitForTimeout(250);
  } while (Date.now() - t0 < o.timeoutMs);
  return null;
}

/** A site that hands its key over through a "Copy" button never shows it as text. Like the Keystand extension's
 * clipboard-hook.js: remember what the page writes to the clipboard (under a name only this run knows) and do NOT pass
 * it on to the operating system's clipboard, where a clipboard manager or the next paste would see it. */
async function hookClipboard(page: PwPage, nonce: string): Promise<void> {
  await page.evaluate((n: string) => {
    const w = window as unknown as Record<string, unknown>;
    if (w[n]) return;
    const store: string[] = [];
    Object.defineProperty(w, n, { value: store, enumerable: false });
    const keep = (t: unknown) => {
      if (typeof t === "string" && t.length > 0 && t.length < 4000) store.push(t);
    };
    const cb = navigator.clipboard as unknown as { writeText?: (t: string) => Promise<void> } | undefined;
    if (cb && typeof cb.writeText === "function") {
      cb.writeText = (t: string) => {
        keep(t);
        return Promise.resolve();
      };
    }
    // a key fetched on the press is often written as a ClipboardItem, so the copy keeps its user gesture (Upstage)
    const rich = navigator.clipboard as unknown as { write?: (items: unknown[]) => Promise<void> } | undefined;
    if (rich && typeof rich.write === "function") {
      rich.write = async (items: unknown[]) => {
        for (const it of items as { types: string[]; getType(t: string): Promise<Blob> }[]) {
          if (it.types?.includes("text/plain")) keep(await (await it.getType("text/plain")).text());
        }
      };
    }
    // the older route: select the text, then document.execCommand("copy")
    document.addEventListener("copy", () => {
      const a = document.activeElement as HTMLInputElement | null;
      keep(String(globalThis.getSelection?.() ?? ""));
      if (a && typeof a.value === "string" && a.selectionStart !== a.selectionEnd) {
        keep(a.value.slice(a.selectionStart ?? 0, a.selectionEnd ?? 0));
      }
    }, true);
  }, nonce);
}

async function copied(
  page: PwPage,
  nonce: string,
  prefix: string | null,
  short: string | null = null,
): Promise<string[]> {
  const texts = await page.evaluate((n: string) => {
    const v = (window as unknown as Record<string, unknown>)[n];
    return Array.isArray(v) ? (v as string[]).slice() : [];
  }, nonce).catch(() => [] as string[]);
  const out: string[] = [];
  for (const t of texts) {
    for (const m of keyish(t, short)) if (!masked(m) && (!prefix || m.startsWith(prefix))) out.push(m);
  }
  return out;
}

async function candidates(page: PwPage, prefix: string | null, short: string | null = null): Promise<Set<string>> {
  const chunks = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll("input:not([type=hidden]),textarea"))) {
      // not type=hidden: nobody is shown that, and a bot check fills one with a long token just after the create click
      out.push((el as HTMLInputElement).value || "");
    }
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      // a framework streams its data into new <script> tags after the create click, tokens and all: not shown, not the key
      if (n.parentElement?.closest("script, style, noscript, template")) continue;
      out.push(n.nodeValue || "");
    }
    return out;
  });
  const set = new Set<string>();
  for (const c of chunks) {
    for (const m of keyish(c, short)) if (!masked(m) && (!prefix || m.startsWith(prefix))) set.add(m);
  }
  // a key joined with colons (Astra: Word:id:secret) is one value; its pieces above are inside it and stop counting
  for (const t of joinedTokens(chunks, prefix)) set.add(t);
  return set;
}

/** Does the page offer to sign in? A visible control or heading that says so, or a sentence asking for it. The words
 * alone prove nothing: a new account's home page shows `e2b auth login` in a quickstart (E2B, after a sign-up). */
async function signedOutText(page: PwPage): Promise<boolean> {
  try {
    return await page.evaluate(() => {
      const offer = /\b(sign in|log in|login|continue with google|sign up)\b/i;
      const shown = (e: Element) => (e as HTMLElement).checkVisibility?.() ?? true;
      for (
        const e of Array.from(
          document.querySelectorAll<HTMLElement>(
            "button, a, [role=button], [role=link], input[type=submit], input[type=button], h1, h2, h3, [role=heading]",
          ),
        )
      ) {
        if (e.closest("pre, code") || !shown(e)) continue;
        const t = (e.innerText || (e as HTMLInputElement).value || e.getAttribute("aria-label") || "").trim();
        if (t.length <= 80 && offer.test(t)) return true;
      }
      return /\b(please|need to|must|have to) (sign|log) ?in\b|\b(signed|logged) out\b|\bsession (has )?expired\b/i
        .test((document.body?.innerText ?? "").slice(0, 4000));
    });
  } catch {
    return false;
  }
}

/** key-like strings in captured response bodies: a JSON field named value/key/token/secret first, else any fitting string. */
function fromBodies(bodies: string[], prefix: string | null): string[] {
  const out: string[] = [];
  const fits = (v: unknown): v is string =>
    typeof v === "string" && v.length >= 20 && (!prefix || v.startsWith(prefix));
  const walk = (v: unknown, named: boolean) => {
    if (fits(v)) {
      if (named) out.push(v);
    } else if (Array.isArray(v)) v.forEach((x) => walk(x, named));
    else if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) walk(x, /^(value|key|token|secret|api_?key|access_?token)$/i.test(k));
    }
  };
  for (const b of bodies) {
    try {
      walk(JSON.parse(b), false);
    } catch {
      for (const m of b.match(KEYISH) ?? []) if (!prefix || m.startsWith(prefix)) out.push(m);
    }
  }
  return out;
}

/** key-like strings in just the named element (value or text). */
async function fromElement(
  page: PwPage,
  locs: Loc[],
  prefix: string | null,
  before: Set<string>,
  short: string | null = null,
): Promise<string[]> {
  const el = await find(page, locs, { timeoutMs: 600 });
  if (!el) return [];
  const value = await el.inputValue({ timeout: 800 }).catch(() => "");
  const text = await el.innerText().catch(() => "");
  // a key made of two halves with a colon (fal: id:secret): the named element holds it and nothing else, so it is one key
  const whole = (value || text).trim();
  if (
    /^[A-Za-z0-9_.-]{8,}:[A-Za-z0-9_.-]{16,}$/.test(whole) && (!prefix || whole.startsWith(prefix)) &&
    !before.has(whole)
  ) return [whole];
  const raw = `${value} ${text}`;
  return keyish(raw, short).filter((k) => (!prefix || k.startsWith(prefix)) && !before.has(k));
}

/** Watch the readKey element from just before the create click: a site's reveal can be gone again within milliseconds
 * (Postman closes the dialog for a new account's first key). Only values with the recipe's prefix, kept in the page. */
async function watchReveal(page: PwPage, nonce: string, css: string[], prefix: string): Promise<void> {
  const js = `((a) => { if (window[a.n]) return; const store = [];
    Object.defineProperty(window, a.n, { value: store, enumerable: false });
    const look = () => { for (const s of a.css) { let els = []; try { els = document.querySelectorAll(s); } catch { continue; }
      for (const el of els) { if (el.type === "password") continue; const v = String(el.value || el.textContent || "").trim();
        if (v.startsWith(a.p) && v.length < 4000 && store.length < 20 && !store.includes(v)) store.push(v); } } };
    new MutationObserver(look).observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
  })(${JSON.stringify({ n: nonce, css, p: prefix })})`;
  await (page as unknown as { evaluate(js: string): Promise<unknown> }).evaluate(js);
}

/** A two-part key only (plan.idPart): its secret may be base64 (Mux), which KEYISH cuts at every `+` and `/`. The whole
 * value of a field, or a text node that is one unbroken token, shaped like such a secret and with no piece of it on
 * the page before the create click. The pieces KEYISH found are inside it, so they stop counting as keys of their own. */
async function wholeSecrets(page: PwPage, before: Set<string>): Promise<string[]> {
  const chunks = await page.evaluate(() => {
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll("input:not([type=hidden]),textarea"))) {
      out.push(((el as HTMLInputElement).value || "").trim());
    }
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      if (n.parentElement?.closest("script, style, noscript, template")) continue;
      out.push((n.nodeValue || "").trim());
    }
    return out.filter((s) => s.length >= 24 && s.length <= 1100 && !/\s/.test(s));
  }).catch(() => [] as string[]);
  return [...new Set(chunks)].filter((c) =>
    base64SecretOk(c) && !masked(c) && !(c.match(KEYISH) ?? []).some((piece) => before.has(piece))
  );
}

/** A two-part key only: every id-shaped token on the page (its text and its fields' values) before the create click,
 * so an older key's id in the list is never taken for the new key's. Kept in this process for the run, never returned. */
async function idTokens(page: PwPage): Promise<Set<string>> {
  const text = await page.evaluate(() => {
    const out = [document.body?.innerText ?? ""];
    for (const el of Array.from(document.querySelectorAll("input:not([type=hidden]):not([type=password]),textarea"))) {
      out.push((el as HTMLInputElement).value || "");
    }
    return out.join("\n");
  }).catch(() => "");
  return new Set(text.match(/[A-Za-z0-9][A-Za-z0-9_.-]{7,127}/g) ?? []);
}

/** A two-part key's id part (plan.idPart, docs/two-part-keys.md), from the page as it stands: the one visible element
 * the recipe's selector names (its value, else its text), or the value by the recipe's label words (a field whose
 * label, aria-label, placeholder, name or id holds them, else the token that follows them in the page text). Exactly one
 * value that is shaped like an id part, or null: never a guess between two. Read only; the value stays in this process. */
export async function readIdPart(page: PwPage, part: IdPartRead, not?: Set<string> | null): Promise<string | null> {
  const got = await (page as unknown as {
    evaluate(
      f: (a: { selector: string; near: string }) => { values: string[]; text: string },
      a: { selector: string; near: string },
    ): Promise<{ values: string[]; text: string }>;
  }).evaluate((a) => {
    const shown = (e: Element) => (e as HTMLElement).checkVisibility?.() ?? e.getClientRects().length > 0;
    const valueOf = (e: Element) =>
      String((e as HTMLInputElement).value ?? "").trim() || String((e as HTMLElement).innerText ?? "").trim();
    const values: string[] = [];
    if (a.selector) {
      let els: Element[] = [];
      try {
        els = Array.from(document.querySelectorAll(a.selector));
      } catch {
        return { values, text: "" };
      }
      for (const el of els) if (shown(el) && valueOf(el)) values.push(valueOf(el));
      return { values, text: "" };
    }
    const want = a.near.toLowerCase().replace(/\s+/g, " ").trim();
    const fields = Array.from(document.querySelectorAll("input:not([type=hidden]):not([type=password]), textarea"));
    for (const el of fields) {
      if (!shown(el)) continue;
      const f = el as HTMLInputElement;
      const by = (f.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean)
        .map((id) => document.getElementById(id)?.textContent ?? "");
      const words = [
        f.getAttribute("aria-label"),
        f.getAttribute("placeholder"),
        f.getAttribute("name"),
        f.id,
        ...Array.from(f.labels ?? []).map((l) => l.textContent),
        ...by,
      ].map((w) => String(w ?? "")).join(" ").toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
      if (words.includes(want) && f.value.trim()) values.push(f.value.trim());
    }
    return { values, text: values.length ? "" : document.body?.innerText ?? "" };
  }, { selector: part.selector ?? "", near: part.near ?? "" }).catch(() => ({ values: [] as string[], text: "" }));
  // `not`: what was on the page before the create click (idTokens). Another key's id is not the new key's.
  const fresh = (v: string) => !not?.has(v);
  const found = new Set(got.values.filter((v) => partValueOk(v, part.match) && fresh(v)));
  if (!found.size && part.near && got.text) {
    // the words, then the value on the same line or the next: every place the words stand (a table header may come first)
    const esc = part.near.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+");
    const re = new RegExp(`${esc}[\\s:=\\-]{0,12}([A-Za-z0-9][A-Za-z0-9_.-]{7,127})(?![A-Za-z0-9_.-])`, "gi");
    for (const m of got.text.matchAll(re)) if (partValueOk(m[1], part.match) && fresh(m[1])) found.add(m[1]);
  }
  return found.size === 1 ? [...found][0] : null;
}

const mask = (k: string) => `${k.slice(0, Math.min(6, k.length))}…${k.slice(-3)}`;

/** How long the create button may take to appear (a bot check that clears on its own). */
const MINT_WAIT_MS = 60000;

/** A press that found its control but could not press it (something sat on top). The kind of cover, never page text. */
class NativeStop extends Error {
  constructor(readonly prompt: string) {
    super(`native ${prompt} prompt`);
  }
}

/** A recipe's mail sender as a Gmail search term: an address or a domain with at least two labels, never a leading "-"
 *  (that would negate the search) or a bare local part (that would search that name at every domain). */
export const SENDER_OK =
  /^([A-Za-z0-9][A-Za-z0-9._-]*@)?[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

/** A CAPTCHA the person can see on the page: no mail is waited for behind one (a hard limit: never solved or bypassed).
 *  The one decision (src/core/captcha.ts), shared with the screen classifier and the extension's sign-in routine:
 *  invisible badges (reCAPTCHA v3, size=invisible) and hidden or parked widgets don't count; a shown challenge does. */
export async function captchaShown(page: PwPage): Promise<boolean> {
  return await page.evaluate(captchaOnPage, { sel: CAPTCHA_SEL, words: true }).catch(() => false);
}

/** The run needs a person for an emailed code (settings off, no reader, no code came, the site refused it). Fixed words only. */
class HumanStop extends Error {
  constructor(msg: string, readonly why: string) {
    super(msg);
  }
}

class CoverError extends Error {
  constructor(msg: string, readonly cover: Layers["coveredBy"] | null) {
    super(msg);
  }
}

/** A Playwright message cut to its first line: its call log names selectors and page parts. */
const plain = (m: string) => m.split("\n")[0].replace(/\s+/g, " ").trim().slice(0, 200);

/** A step-up screen in front of the create form's answer. */
export const WANTS_SIGN_IN_AGAIN =
  /sign out and (sign|log) ?in again|(sign|log) ?in again to (continue|create)|re-?authenticate to (continue|create)|verify your (email|identity) to continue/i;

/** Runs the plan. When it stops (any result but minted, ran or canary-ok) and only where the dev log is on, one scrubbed
 * failure record is written beside it (src/core/capsule.ts): never part of the result, never an error text. */
export async function runPlan(page0: PwPage, plan: PwPlan, o: RunOpts = {}): Promise<RunResult> {
  const track: { page: PwPage; step: number } = { page: page0, step: -1 };
  const r = await runPlanInner(page0, plan, o, track);
  if (r.status !== "minted" && r.status !== "ran" && r.status !== "canary-ok") {
    try {
      const home = o.home ?? Deno.env.get("KEYSTAND_HOME") ?? `${Deno.env.get("HOME") ?? ""}/.keystand`;
      if ((await devlogSettings(home)).on) {
        const at = r.failedAt ?? (track.step >= 0 ? track.step : null);
        const step = at !== null ? plan.steps[at] : undefined;
        const url = track.page.url();
        const where = needsLogin(url, plan)
          ? "login"
          : !urlOn(url, plan.domains)
          ? "off-domain"
          : plan.keysPage && url.split(/[?#]/)[0] === plan.keysPage.split(/[?#]/)[0]
          ? "keys"
          : "other";
        await writeCapsule(
          home,
          buildCapsule({
            domain: plan.domains[0] ?? "unknown",
            step: at,
            goal: step?.op ?? null,
            status: r.status,
            where,
            stop: r.error ?? null,
            snap: await snapshotPage(track.page),
          }),
        );
      }
    } catch { /* the failure record never breaks a run */ }
  }
  return r;
}

async function runPlanInner(
  page0: PwPage,
  plan: PwPlan,
  o: RunOpts,
  track: { page: PwPage; step: number },
): Promise<RunResult> {
  let page = page0;
  const label = o.label ?? defaultLabel("test");
  const mode = o.mode ?? "canary";
  // an optional step is judged absent only on a page that has drawn: an app still on its splash shows none of its
  // controls (Weaviate's console), and skipping there skips the first-time setup the account needs
  const rendered = async () => {
    for (const t0 = Date.now(); Date.now() - t0 < 25_000;) {
      const n = await page.evaluate(() => (document.body?.innerText ?? "").trim().length).catch(() => 999);
      if (typeof n !== "number" || n >= 40) return;
      await page.waitForTimeout(800);
    }
  };
  const timeoutMs = o.stepTimeoutMs ?? 8000;
  const scopes = o.scopes ?? {};
  // a strict regex for keys under the generic 20 (shortKeyRegexMin): the reads below count such keys; anything else is ignored
  const shortRe = (shortKeyRegexMin(o.keyRegex) ?? 99) < 20 ? o.keyRegex! : null;
  const log: StepLog[] = [];
  let key = null as string | null; // set inside runStep
  let idPart = null as string | null; // a two-part key's id (plan.idPart), read in the readKey step beside the key
  let idsBefore = null as Set<string> | null; // id-shaped tokens on the page before the create click (idTokens)
  let before = null as Set<string> | null;
  let minted = false;
  let prompted: string | null = null; // capturePrompt: the create click's prompt() text, dropped once read
  let rowsBefore = null as KeyRow[] | null; // the keys list as it was at the create click
  let rowsSeen: ListSeen = null; // what that picture read of the list, if anything
  let mintPage = "";
  let named = null as Named | null; // set at the create click when no row showed the new key's name yet
  const nameUnseen = async (): Promise<Named | null> => {
    const n: Named = { label, button: plan.rowFind?.button ?? null, selector: plan.rowFind?.selector ?? null };
    return plan.rowFind && (await namedRows(page, n))?.length === 0 ? n : null;
  };
  const namedBefore = async () => {
    named = await nameUnseen();
  };
  // the recipe's keys list, pictured once while the run is on it and before the create click: a site that creates on a
  // page of its own has no rows there to compare with
  let listBefore = null as ListBefore | null;
  const noteList = async () => {
    if (mintTried || mode !== "mint" || !engine) return;
    const at = page.url();
    if (!urlOn(at, plan.domains)) return;
    // the recipe's keys list, or a page that says it is an empty list of keys (a new account's list, on an address
    // only this account has)
    const onList = !!plan.keysPage && isKeysList(at, plan.keysPage);
    if (!onList && !(await emptyListShown(page))) return;
    // taken again before each step while the run is on the list: the last look before the create form opened is the one
    // that counts (the first may be of a list still loading)
    const pic = await listPicture(page, engine, plan.rowFind ?? null);
    if (!pic || (!onList && pic.seen !== "empty")) return;
    if ((listBefore?.rows.length && !pic.rows.length) || (listBefore?.seen && !pic.seen)) return;
    const url = plan.keysPage && listPageOf(at) === listPageOf(plan.keysPage) ? plan.keysPage : listPageOf(at);
    listBefore = { url, ...pic, named: await nameUnseen() };
  };
  let code = null as string | null; // the emailed code, for {code} in a later fill: typed once, then cleared
  const runStart = Date.now(); // mail from before this run is never ours
  let inCodeFlow = false; // an emailed code was asked for: a create press may have happened, so a stop here is a person's
  let mailAfter = runStart; // mail must be newer than this; moves on after each code read
  let codeTyped = false; // a {code} was typed: the site's verdict is read after it and after the next step (submit)
  // the site refused the code just typed (invalid, expired, ...): fixed words only, nothing of the page is kept
  const codeRefused = async (): Promise<boolean> =>
    await page.evaluate(() => {
      // only what is drawn: a hidden error template is not the site's verdict
      const shown = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
      const t = Array.from(document.querySelectorAll("[role=alert], [aria-live=assertive], [class*=error i]"))
        .filter(shown).map((e) => (e as HTMLElement).innerText ?? "").join(" ");
      return Array.from(document.querySelectorAll("[aria-invalid=true]")).some(shown) ||
        /\b(invalid|incorrect|wrong|expired|did(n't| not) match|try again)\b/i.test(t);
    }).catch(() => false);
  let noCodeAsked = false;
  const clipNonce = "__ks" +
    Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, "0")).join("");
  const seenBodies: string[] = []; // response bodies kept for readKey from a network response (urlPrefix)
  let onResp: ((r: PwResponse) => void) | null = null;
  // The mint window's answers (src/playwright/capture.ts): held in memory only, only bodies that carry our label, from just
  // before the create click until the key is read; consulted only when the normal read ends without a key.
  const captured: string[] = [];
  const pendingReads: Promise<unknown>[] = []; // bodies still being read: awaited before the fallback looks
  let onCapture: ((r: PwResponse) => void) | null = null;
  let siteKeyIdHint: string | null = null;
  const stopCapture = () => {
    if (onCapture) page.off("response", onCapture);
    onCapture = null;
  };
  /** the key from the create response, when `e` is one of the two "no key / two keys" ends of the page read; else `e` is thrown */
  const fromCapture = async (e: unknown, prefix: string | null): Promise<string> => {
    if (e instanceof Error && /no new key appeared|not guessing/.test(e.message)) {
      await Promise.allSettled(pendingReads);
      const got = keyFromCapture(captured, label, { prefix, before: before ?? new Set() });
      if (got) {
        if (got.id) siteKeyIdHint = got.id;
        return got.key;
      }
    }
    throw e;
  };
  let cur = -1;
  let skipped = 0; // optional steps whose control wasn't there
  let navPassed = 0; // leading clicks passed over because the page already was the keys page (alt_target.ts nav-passed)
  let mintTried = false; // set before the create click is pressed: from then on nothing is run again
  let pressed = false; // set before the first click, fill, select or key press on the page
  const untouched = () => !mintTried && cur - skipped <= 1;
  let acted = false; // a step of the recipe itself pressed or typed something (an optional step that was not there did not)
  const shadow: ShadowLook[] = [];
  const loopLines: ShadowLine[] = [];
  // engine_loop shadow: look at the page at a step boundary and note what the loop would do. Never throws, clicks nothing,
  // and takes at most 300 ms (snapshotPage gives up then); the run goes on the same whatever it finds.
  const loopOpt = o.engineLoop ??
    (o.engineShadow ? { mode: "shadow" as const, report: true, recover: false, ...o.engineShadow } : null);
  const loopReport = !!loopOpt && loopOpt.report !== false;
  const loopOn = loopOpt?.mode === "on";
  const loopRecover = !!loopOpt && loopOpt.recover !== false;
  const mintAt = plan.steps.findIndex((s) => s.op === "mint");
  type Looked = { line: ShadowLine; d: ReachDecision | null } | null;
  const loopLook = async (i: number, op: string): Promise<Looked> => {
    if (!loopOpt || !loopReport || loopLines.length >= 60) return null;
    try {
      const t0 = Date.now();
      const none = (screen: "off-domain" | "unread"): Looked => {
        const line: ShadowLine = { step: i, recipe: op, screen, move: "none", controls: 0, ms: Date.now() - t0 };
        line.kind = screen;
        loopLines.push(line);
        return { line, d: null };
      };
      if (!urlOn(page.url(), plan.domains)) return none("off-domain");
      const snap = await takeSnapshot(page as unknown as SnapPage, { budgetMs: 300 });
      if (!snap) return none("unread");
      const got = shadowLine(
        snap,
        {
          settings: loopOpt.settings,
          email: loopOpt.email,
          domains: plan.domains,
          keysPage: plan.keysPage ?? plan.startUrl,
        },
        i,
        op,
        Date.now() - t0,
      );
      loopLines.push(got.line);
      return got;
    } catch { /* the loop is a bystander: nothing it hits may touch the run */ }
    return null;
  };
  /** After the step: what the recipe did there, beside what the loop would have done. Compared in memory; only fixed words
   * go into the line. */
  const loopMark = (looked: Looked, s: PwStep, did: "ok" | "skip" | "fail") => {
    if (!looked || looked.line.did) return;
    try {
      const want = "locs" in s
        ? s.locs.flatMap((l) => l.kind === "name" || l.kind === "role" ? [l.name] : l.kind === "text" ? [l.text] : [])
          .filter((x): x is string => !!x).map((x) => x.toLowerCase().trim())
        : [];
      const target = looked.d?.move?.node?.name.toLowerCase().trim() ?? "";
      const same = looked.d?.move?.act === "goto-keys"
        ? s.op === "goto"
        : !!target && want.some((w) => w === target || w.includes(target) || target.includes(w));
      looked.line.did = did;
      looked.line.agree = agreeWord(looked.line, did, same);
    } catch { /* a report only */ }
  };
  // engine_loop on: the reach loop's own runs. One budget of moves for the whole run; never at or after the create click.
  const reachLines: string[] = [];
  const pressLines: string[] = [];
  const unblocked = new Set<number>();
  let reachLeft = MAX_MOVES;
  const recovered = new Set<number>();
  // for people working on recipes (tools/pw_get.ts with KEYSTAND_PW_WHERE=1, never in a job): each screen the loop saw
  const seen = <T extends { look(): Promise<Snap | null> }>(io: T): T => {
    if (!loopOpt?.dump) return io;
    const look0 = io.look.bind(io);
    io.look = async () => {
      const s = await look0();
      if (s) loopOpt.dump!(["-- the loop looks --", ...toLines(s)]);
      return s;
    };
    return io;
  };
  const reach = async (where: "start" | "fallback", i: number, only?: readonly Act[]): Promise<ReachResult> => {
    const keysPage = plan.keysPage ?? plan.startUrl;
    // the loop is a helper, never a new way for a run to fail: whatever it throws, the recipe goes on as written
    const r: ReachResult = await runReach(
      seen(pageIO(() => page as unknown as ReachPage, {
        domains: plan.domains,
        keysPage,
        navigate: (go) => watch.navigate(go),
        cover: async (el) => (await watch.coveredBy(el as PwLocator)) ? watch.resolveCover(el as PwLocator) : null,
        settle: async () => {
          await watch.settle();
          page = watch.page() as unknown as PwPage;
        },
      })),
      {
        settings: loopOpt?.settings ?? {},
        domains: plan.domains,
        keysPage,
        providerPress: false,
        // a recovery outside mode `on` has its own table (RECOVER_ACTS): no navigation, no provider press
        // ... except to the recipe's own keys page, and only while the recipe itself has pressed nothing yet
        ...(only ? { only: [...only], greyed: true } : loopOn ? {} : { only: RECOVER_ACTS, gotoKeys: !acted }),
      },
      loopOn ? reachLeft : Math.min(reachLeft, RECOVER_MOVES),
    ).catch((): ReachResult => ({ stop: "press-failed", kind: "unread", moves: [], conf: 0 }));
    reachLeft -= r.moves.length;
    if (r.trial) trialSeen = true;
    // the loop accepted the site's terms (a box, an age statement or the accept button): recorded like any other acceptance
    if (r.moves.some((m) => m.kind === "terms") && !termsAccepted) termsAccepted = page.url().split(/[?#]/)[0];
    if (reachLines.length < 8) reachLines.push(reachDetail(where, i, r));
    log.push({ i, op: "reach", ok: true, note: `${where}: ${r.moves.length} moves, ended ${r.stop}` });
    return r;
  };
  /** A screen that is a person's, seen by the loop with high confidence: the run ends there and names the kind. */
  const personStop = (r: ReachResult, i: number) => {
    if (r.stop === "banner-accept-only") {
      throw new HumanStop(
        `step ${i}: the control was covered by a banner that only offers accept`,
        "banner-accept-only",
      );
    }
    // only in mode `on`: in the default mode a recovery never turns a step's failure into another kind of stop, so the
    // run's own answers (a signed-out page is needs-login and goes to the sign-in routine) stay what they were
    if (loopOn && HUMAN_STOPS.has(r.stop) && r.conf >= 0.85) {
      throw new HumanStop(`step ${i}: a ${r.stop} screen is in the way (a person's to do)`, `screen-${r.stop}`);
    }
  };
  let termsAccepted = null as string | null;
  let trialSeen = false;
  let stopped = false; // the run did not do its job: the page it stopped on stays open for the session's owner to keep
  const done = (
    status: RunStatus,
    extra: Partial<RunResult> = {},
  ): RunResult => (track.page = page,
    track.step = cur,
    stopped = status !== "minted" && status !== "ran" && status !== "canary-ok",
    {
      status,
      log,
      ...(shadow.length ? { shadow } : {}),
      ...(loopLines.length ? { engineShadow: loopLines } : {}),
      ...(reachLines.length ? { engineReach: reachLines } : {}),
      ...(pressLines.length ? { pressWhy: pressLines } : {}),
      ...(termsAccepted ? { terms: termsAccepted } : {}),
      ...(trialSeen ? { notices: ["trial"] } : {}),
      ...extra,
      takeKey() {
        const k = key;
        key = null;
        return k;
      },
      takeIdPart() {
        const v = idPart;
        idPart = null;
        return v;
      },
    });
  const engine = o.engineSource !== undefined ? o.engineSource : await loadEngineSource();
  // popups, native prompts, dialogs, banners, frames (src/playwright/layers.ts)
  const watch: LayerWatch = watchLayers(page0 as unknown as LayerPage, {
    recipe: { startUrl: plan.startUrl, keysPage: plan.keysPage ?? null },
    domains: plan.domains,
    nativeConfirm: plan.nativeConfirm ?? null,
    engine,
  });
  const look = (locs: Loc[], f: Parameters<typeof find>[2]) =>
    find(page, locs, { ...f, roots: () => watch.roots(), onStall: () => watch.clearOne() });
  let cover: Layers["coveredBy"] | null = null;
  const guard = (what: string) => {
    if (!urlOn(page.url(), plan.domains)) {
      throw new Error(`off the recipe's domains before ${what}: ${hostOf(page.url())}`);
    }
  };
  try {
    if (plan.unsupported.length) {
      return done("error", {
        error: `the plan has steps this runner cannot do: ${
          plan.unsupported.map((u) => `${u.i} ${u.what}`).join("; ")
        }`,
        failedAt: plan.unsupported[0].i,
      });
    }
    if (!urlOn(plan.startUrl, plan.domains)) throw new Error("the recipe's start page is not on its own domains");
    await watch.navigate(() => page.goto(plan.startUrl, { waitUntil: "domcontentloaded" }));
    await page.waitForTimeout(1200);
    await watch.tidy();
    const note = async (at: ShadowLook["at"]) => {
      const l = await watch.look();
      if (l) shadow.push({ at, old: needsLogin(page.url(), plan) ? "login" : "not-login", ...l });
    };
    await note("start");
    // a startUrl that is the login page sends a signed-in visitor on to the app after a moment (comet): give it that
    for (let n = 0; n < 4 && atLogin(page.url(), plan); n++) await page.waitForTimeout(1500);
    if (atLogin(page.url(), plan)) {
      return done("needs-login", { error: `signed out (${hostOf(page.url())})`, layers: await watch.report() });
    }

    // engine_loop on, and a recipe with no steps of its own for first-run screens: the reach loop clears what stands before
    // the keys page (a banner, a cover, welcome and survey screens), bounded; the recipe then runs as written
    if (loopOn && plainReach(plan) && urlOn(page.url(), plan.domains)) {
      const r = await reach("start", 0);
      personStop(r, 0);
    }
    let toRead = false; // the create press was the terms page's Continue: the recipe's own create steps are not run
    for (const [i, s] of plan.steps.entries()) {
      cur = i;
      await noteList();
      const looked = await loopLook(i, s.op);
      const skippedBefore = skipped;
      if (!mintTried) {
        const g = await termsMint(i);
        if (g === "canary") return done("canary-ok");
        if (g === "minted") toRead = true;
        else if (g) return done("error", { error: `step ${i}: ${g}`, failedAt: i });
      }
      if (toRead && s.op !== "readKey") {
        if (key) break;
        continue;
      }
      if (s.op === "click" || s.op === "fill" || s.op === "select" || s.op === "mint") await watch.tidy();
      try {
        try {
          await runStep(s, i);
        } catch (e) {
          loopMark(looked, s, "fail");
          // the bounded recovery: a step before the create click whose control was not there, was covered or did nothing.
          // The loop makes its reversible moves, then the SAME step runs once more. Never the create step (that one is
          // looked at before its press, see "mint"), never once the create click was tried.
          const said = plain(String((e as Error).message ?? e));
          if (
            !(loopRecover && RECOVER_OPS.has(s.op) && !mintTried && !key && !inCodeFlow && mintAt >= 0 && i < mintAt &&
              !recovered.has(i) && reachLeft > 0 && RECOVERABLE.test(said) && !(e instanceof HumanStop) &&
              !(e instanceof NativeStop) && urlOn(page.url(), plan.domains))
          ) throw e;
          recovered.add(i);
          const r = await reach("fallback", i);
          personStop(r, i);
          let failed: unknown = e;
          if (r.moves.length) {
            await watch.tidy();
            failed = await runStep(s, i).then(() => null, (e2) => e2);
            if (!failed) {
              log.push({ i, op: "reach", ok: true, note: "fallback: the recipe's step went through after the loop" });
            }
          }
          // The control is still not there (the loop had its turn): the same control under other words, or a step whose
          // job is already done (alt_target.ts). A plain click only; one press at most; never the create step.
          if (failed) {
            const still = /click target not found/.test(plain(String((failed as Error).message ?? failed)));
            if (!(s.op === "click" && still && await pressAlt(s, i))) throw failed;
          }
        }
        if (skipped === skippedBefore && s.op !== "goto" && s.op !== "waitFor" && s.op !== "viewport") acted = true;
        loopMark(looked, s, skipped > skippedBefore ? "skip" : "ok");
        if (codeTyped && (s.op === "click" || s.op === "press")) {
          // the submit has happened: judged again (the flag stays, so a later stop is still the person's)
          await page.waitForTimeout(1500);
          if (await codeRefused()) {
            throw new HumanStop(`step ${i}: the site refused the emailed code`, "email-code-rejected");
          }
        }
      } catch (e) {
        if (e instanceof HumanStop || e instanceof NativeStop) throw e;
        code = null;
        // any stop once an emailed code is in play and before the key is read is the person's: the create may be pressed
        if (inCodeFlow && !key) {
          if (codeTyped && await codeRefused()) {
            throw new HumanStop(`step ${i}: the site refused the emailed code`, "email-code-rejected");
          }
          throw new HumanStop(`step ${i}: stopped after the emailed code`, "email-code");
        }
        // a click after the key is read is tidy-up (close the dialog): if it isn't there, we still have the key
        if (!(key && s.op === "click")) throw e;
        log.push({ i, op: "click", ok: true, note: "tidy-up skipped" });
        break;
      }
      await page.waitForTimeout(150);
      await watch.settle(); // a click may have opened a page: follow it on the recipe's domains, close any other
      page = watch.page() as unknown as PwPage;
      const stopped = watch.nativeStop();
      if (stopped) throw new NativeStop(stopped);
      if (log.at(-1)?.note === "canary-stop") return done("canary-ok");
    }
    // non-secret values the recipe's check needs (check.vars), read from the page the mint left: names of fields, never the key
    let checkVars: Record<string, string> | null = null;
    if (minted && key && plan.checkVars) {
      const text = await (page as unknown as { evaluate(f: () => string): Promise<string> })
        .evaluate(() => document.body?.innerText ?? "").catch(() => "");
      checkVars = readCheckVars(text, plan.checkVars, page.url());
    }
    let pin: RowPin | null = null;
    if (minted && key && engine) {
      pin = await pinRows(
        page,
        engine,
        rowsBefore,
        mintPage,
        plan.keysPage ?? null,
        (u) => urlOn(u, plan.domains),
        named,
        listBefore,
        plan.rowFind ? { label, ...plan.rowFind } : null,
        rowsSeen,
      ).catch(() => null);
    }
    // the create answer's own id for the key it made (next to our label): the ledger's certain row identity, whether or not
    // the page showed the key (docs/revoke-simple.md). Read from what was held in memory; nothing else is kept.
    if (minted && key && label && !siteKeyIdHint) {
      await Promise.allSettled(pendingReads);
      siteKeyIdHint = siteIdFromCapture(captured, label, key);
      if (idPart && siteKeyIdHint === idPart) siteKeyIdHint = null; // a two-part key's id is never a result field
    }
    let rehearsal: { found: boolean; url: string } | null = null;
    if (minted && key && engine && label) rehearsal = await rehearse(page, label, plan).catch(() => null);
    return done(
      minted ? "minted" : "ran",
      key
        ? {
          keyLength: key.length,
          keyMask: mask(key),
          pin,
          ...(rehearsal ? { rehearsal } : {}),
          ...(siteKeyIdHint ? { siteKeyIdHint } : {}),
          ...(checkVars ? { checkVars } : {}),
        }
        : {},
    );
  } catch (e) {
    if (e instanceof NativeStop) {
      return done("error", {
        error: `a native ${e.prompt} prompt stopped the run (nothing was answered)`,
        failedAt: cur,
        prompt: e.prompt,
        layers: await watch.report(),
      });
    }
    const msg = plain(String((e as Error).message ?? e));
    if (e instanceof HumanStop) {
      return done("error", { error: msg, failedAt: cur, human: e.why, layers: await watch.report() });
    }
    const seen = await watch.look();
    if (seen) shadow.push({ at: "failed", old: needsLogin(page.url(), plan) ? "login" : "not-login", ...seen });
    if (e instanceof CoverError) cover = e.cover;
    // an app that draws itself first and sends a signed-out visitor to its login page seconds later (grok.com): a step
    // before the create click failed, so look for about 10 s whether it was really a sign-in
    if (untouched() && !(e instanceof NativeStop)) {
      for (let n = 0; n < 7; n++) {
        // a login page under a front-door keys page counts only while nothing at all was pressed
        if (needsLogin(page.url(), plan) || (!pressed && lateLogin(page.url(), plan))) {
          return done("needs-login", { error: `signed out (${hostOf(page.url())})`, layers: await watch.report() });
        }
        await page.waitForTimeout(1500).catch(() => {});
      }
    }
    // a page that never showed the recipe's first control, but offers to sign in, is a signed-out page that redirects late
    if (/not found/.test(msg) && untouched() && await signedOutText(page)) {
      return done("needs-login", { error: `signed out (${hostOf(page.url())})`, layers: await watch.report() });
    }
    // a sign-in chooser in the middle of the recipe (a new account asked to sign in again after its first screens: linkup
    // step 9, magichour step 6): handed back to the sign-in routine as a sign-in, never as "click target not found". Only
    // before the create click and never in an emailed-code flow, so running the steps again makes nothing twice;
    // tools/pw_get.ts signs in once and runs them again
    if (!untouched() && !mintTried && !inCodeFlow) {
      const at = page.url();
      const look = !atLogin(at, plan) && !loginPath(at, plan) && !providerSignIn(at) && urlOn(at, plan.domains)
        ? await takeSnapshot(page as unknown as SnapPage, { budgetMs: 2500 }).catch(() => null)
        : null;
      const screen = look ? classifyScreen(look).kind : null;
      if (
        midRecipeSignIn({
          mintTried,
          inCodeFlow,
          url: at,
          plan,
          screen,
          offersSignIn: screen === "sign-in-chooser" && await signedOutText(page),
        })
      ) {
        return done("needs-login", {
          error: `a sign-in page in the middle of the recipe (${hostOf(at)})`,
          midRecipe: true,
          layers: await watch.report(),
        });
      }
    }
    return done("error", {
      error: msg,
      failedAt: cur,
      ...(untouched() ? { untouched: true } : {}),
      layers: await watch.report(cover),
    });
  } finally {
    await watch.close(stopped ? watch.page() : null).catch(() => {});
  }

  /** TERMS_MINTS. null = not that page; "minted" = the box was ticked and Continue pressed once; "canary"; any other string is
   * why the run stops, with nothing pressed unless it says so. */
  async function termsMint(i: number): Promise<string | null> {
    const g = TERMS_MINTS[plan.site];
    if (!g || !g.at.test(page.url())) return null;
    const p = page as unknown as { evaluate<T, A>(f: (a: A) => T, a: A): Promise<T> };
    const read = () =>
      p.evaluate((words: string) => {
        const norm = (t: string | null | undefined) =>
          (t ?? "").replace(/\s+/g, " ").trim().replace(/^\*\s*/, "").replace(/\.$/, "");
        const boxes = Array.from(document.querySelectorAll<HTMLInputElement>("input[type=checkbox]"))
          .filter((b) => b.getClientRects().length > 0);
        document.querySelectorAll("[data-ks-terms-box]").forEach((e) => e.removeAttribute("data-ks-terms-box"));
        const hit = boxes.filter((b) => {
          const said = [b.getAttribute("aria-label"), ...Array.from(b.labels ?? [], (l) => l.innerText)]
            .map(norm).filter(Boolean);
          return said.length > 0 && said.every((t) => t === words);
        });
        if (hit.length === 1) hit[0].setAttribute("data-ks-terms-box", "");
        return {
          boxes: boxes.length,
          hits: hit.length,
          ticked: hit.length === 1 && hit[0].checked,
          others: boxes.filter((b) => b.checked && !hit.includes(b)).length,
        };
      }, g.words);
    let seen = await read();
    for (let n = 0; n < 6 && !seen.boxes && g.at.test(page.url()); n++) {
      // the welcome screens before the box have none; the box itself can take a moment to draw
      await page.waitForTimeout(700);
      seen = await read();
    }
    if (!seen.boxes) return null;
    if (seen.hits !== 1) {
      return "terms: the page's box does not say the words approved for this site; nothing was ticked";
    }
    if (mode === "canary") return "canary";
    if (!o.acceptTerms) {
      return "terms: the site asks to accept its terms, and sign_up and accept_terms are not both on; nothing was ticked";
    }
    if (seen.others || seen.ticked) return "terms: a box on the page is already ticked; nothing was pressed";
    if (!(await (o.approveMint ?? (() => Promise.resolve(false)))(plan.site))) {
      return "minting was not approved; nothing was ticked";
    }
    guard("the terms box");
    await page.locator("[data-ks-terms-box]").check({ timeout: 15000 });
    seen = await read();
    if (!seen.ticked || seen.others) return "terms: the box did not tick by itself alone; Continue was not pressed";
    const btn = page.getByRole("button", { name: g.button, exact: false });
    if ((await btn.count()) !== 1) return "terms: not exactly one Continue button; it was not pressed";
    const rk = plan.steps.find((x) => x.op === "readKey") as Extract<PwStep, { op: "readKey" }> | undefined;
    before = await candidates(page, rk?.prefix ?? null, shortRe);
    if (plan.idPart && !plan.idPart.shownBefore) idsBefore = await idTokens(page);
    await hookClipboard(page, clipNonce).catch(() => {});
    if (engine) {
      mintPage = listPageOf(page.url());
      const pic = await listPicture(page, engine, plan.rowFind ?? null);
      rowsBefore = pic?.rows ?? null;
      rowsSeen = pic?.seen ?? null;
      await namedBefore();
    }
    mintTried = true;
    minted = true; // whatever the press does, it is not repeated
    termsAccepted = g.terms;
    await press(btn, false, i, true);
    log.push({ i, op: "mint", ok: true, note: "terms accepted; clicked once, never retried" });
    await page.waitForTimeout(2500);
    return "minted";
  }

  /** readKey.reveal.scope "row": the key is behind an eye or Show button in a list of keys. Only the row that shows our
   * key's name may be revealed or read: every other row's button uncovers a key the account already had, which is "new"
   * to the page too (Webshare: the first eye on the page was the account's own key, delivered as the new one). The row
   * is the smallest box around our name that holds a reveal control, and it must hold exactly one. A row that never shows
   * its key and hands it over only when its masked cell is pressed (AssemblyAI) is read from what that one press wrote to
   * the run's clipboard hook: one new key-like string, and only what was written after the press. */
  async function readOwnRow(s: Extract<PwStep, { op: "readKey" }>, i: number): Promise<string> {
    const r = s.reveal!;
    const words = [(r.text ?? "") as string | string[]].flat()
      .map((t) => t.replaceAll("{label}", label).toLowerCase()).filter(Boolean);
    const tag = clipNonce + "row";
    const look = (press: boolean) =>
      page.evaluate((a: { label: string; tag: string; sel: string | null; words: string[]; press: boolean }) => {
        const shown = (e: Element) => e.getClientRects().length > 0;
        const isCtrl = (e: Element) =>
          a.sel ? e.matches(a.sel) : e.matches("button, [role=button], a") &&
            a.words.some((w) =>
              [e.getAttribute("aria-label"), e.getAttribute("title"), (e as HTMLElement).innerText]
                .some((t) => (t ?? "").toLowerCase().includes(w))
            );
        const controls = (e: Element) => Array.from(e.querySelectorAll("*")).filter((x) => shown(x) && isCtrl(x));
        const named = Array.from(document.body.querySelectorAll<HTMLElement>("*")).filter((e) =>
          shown(e) && (e.innerText ?? "").trim() === a.label &&
          !Array.from(e.children).some((c) => ((c as HTMLElement).innerText ?? "").trim() === a.label)
        );
        if (named.length !== 1) return null;
        let row: HTMLElement | null = named[0];
        while (row && !controls(row).length) row = row.parentElement;
        if (!row || row === document.body || row === document.documentElement) return null;
        const c = controls(row).filter((x, _j, all) => !all.some((o) => o !== x && x.contains(o)));
        if (c.length !== 1) return null;
        if (a.press) {
          document.querySelectorAll(`[${a.tag}]`).forEach((e) => e.removeAttribute(a.tag));
          c[0].setAttribute(a.tag, "");
        }
        return [
          row.innerText,
          ...Array.from(row.querySelectorAll("input,textarea")).map((x) => (x as HTMLInputElement).value),
        ].join(" ");
      }, { label, tag, sel: r.selector ?? null, words, press });
    let pressed = false;
    let copiedBefore = new Set<string>();
    const t0 = Date.now();
    while (Date.now() - t0 < 25000) {
      const text = await look(!pressed).catch(() => null);
      if (text !== null && !pressed) {
        const el = page.locator(`[${tag}]`);
        if (await el.count().catch(() => 0) === 1) {
          await refuseDestructive(el, i);
          await hookClipboard(page, clipNonce).catch(() => {});
          copiedBefore = new Set(await copied(page, clipNonce, s.prefix, shortRe));
          await el.click({ timeout: 15000 });
          pressed = true;
        }
      } else if (text !== null) {
        const clip = [...new Set(await copied(page, clipNonce, s.prefix, shortRe))].filter((k) =>
          k !== label && !copiedBefore.has(k) && !before!.has(k)
        );
        if (clip.length === 1) return clip[0];
        if (clip.length > 1) {
          throw new Error(`step ${i}: the key's row copied ${clip.length} key-like strings; not guessing`);
        }
        const found = [...new Set(text.match(KEYISH) ?? [])].filter((k) =>
          k !== label && (!s.prefix || k.startsWith(s.prefix)) && !before!.has(k)
        );
        if (found.length === 1) return found[0];
        if (found.length > 1) {
          throw new Error(`step ${i}: ${found.length} new key-like strings in the key's row; not guessing`);
        }
      }
      await page.waitForTimeout(400);
    }
    throw new Error(
      pressed
        ? `step ${i}: no new key appeared after the create click (our row's reveal showed none)`
        : `step ${i}: no new key appeared after the create click (no single row shows the new key's name with its reveal button; nothing was revealed)`,
    );
  }

  /** A control that stays greyed: the bounded recovery may tick the one required box its form waits on (a terms or 18+
   * box, by the consent rules), once per step and only before the create click. Returns whether the loop moved. The
   * control itself is not pressed here. */
  async function unblock(el: PwLocator, i: number): Promise<boolean> {
    if (
      !loopRecover || unblocked.has(i) || mintTried || key || inCodeFlow || mintAt < 0 || i > mintAt ||
      reachLeft <= 0 ||
      !urlOn(page.url(), plan.domains)
    ) return false;
    if (await whyNot(el as unknown as Parameters<typeof whyNot>[0]) !== "disabled") return false;
    unblocked.add(i);
    const r = await reach("fallback", i, ["tick"]);
    if (pressLines.length < 12) {
      pressLines.push(
        pressDetail(i, "disabled", ["wait", "tick"], r.moves.length ? "unblocked" : "failed", i === mintAt),
      );
    }
    if (r.moves.length) await page.waitForTimeout(600);
    return r.moves.length > 0;
  }

  /** A plain click before the create click whose control is not on the page, after the reach loop had its turn: one more
   * look, and the one control `altFor` names is pressed once (the same words another way, another wording of "create a
   * key" on the keys page, another wording of the link to it), or the step counts as done because what it is for is
   * already on the screen. True: the step is settled. Never delete-like words (altFor, then refuseDestructive on the
   * element), never on a person's screen, never a create-like button inside the form that makes a key. */
  async function pressAlt(s: Extract<PwStep, { op: "click" }>, i: number): Promise<boolean> {
    if (mintTried || key || inCodeFlow || mintAt < 0 || i >= mintAt || s.dbl || s.expect) return false;
    // never in a rotate run (its create press is a Regenerate), never off the recipe's domains
    if (plan.regenerateLabels?.length || !urlOn(page.url(), plan.domains)) return false;
    const wordsOf = (locs: Loc[]) =>
      locs.flatMap((l) => l.kind === "name" || l.kind === "role" ? [l.name] : l.kind === "text" ? [l.text] : [])
        .filter((x): x is string => !!x);
    const want = wordsOf(s.locs);
    const m = plan.steps[mintAt];
    const snap = await takeSnapshot(page as unknown as SnapPage, { tag: true, budgetMs: 2500 }).catch(() => null);
    if (!snap) return false;
    const alt: Alt | null = altFor(snap, want, {
      mint: "locs" in m ? wordsOf(m.locs) : [],
      lead: leadClick(plan, i) && navPassed < 2,
      exact: navPassed > 0,
    });
    if (pressLines.length < 12) pressLines.push(`step=${i} why=not-found alt=${alt ? alt.rule : "none"}`);
    if (!alt) return false;
    if (alt.act === "skip") {
      if (alt.rule === "nav-passed") navPassed++;
      log.push({ i, op: "click", ok: true, note: `alt: ${alt.rule}` });
      return true;
    }
    const ref = alt.node.ref ?? "";
    // a ref or a tag is letters and digits only: nothing from the page is put into a selector
    if (!/^[a-z0-9]{1,12}$/i.test(ref)) return false;
    const p = page as unknown as { getByRef?(ref: string): PwLocator };
    const el = snap.source === "aria"
      ? (p.getByRef ? p.getByRef(ref) : page.locator(`aria-ref=${ref}`))
      : page.locator(`[data-ks-snap="${ref}"]`);
    if (await el.count().catch(() => 0) !== 1 || !await el.isVisible().catch(() => false)) return false;
    await refuseDestructive(el, i);
    pressed = true;
    await watch.sameTab(el);
    await press(el, false, i, false);
    log.push({ i, op: "click", ok: true, note: `alt: ${alt.rule}` });
    if (alt.rule === "create-synonym" || alt.rule === "create-bare") {
      // That button was the page's own "create a key", pressed to open the form. A site that makes the key on that one
      // press shows it now: then the create HAS happened, outside the recipe's create step. Nothing more is pressed and
      // the run says so (never a second create).
      await page.waitForTimeout(1200);
      const now = await takeSnapshot(page as unknown as SnapPage, { budgetMs: 2500 }).catch(() => null);
      if (now && classifyScreen(now).kind === "key-shown-once") {
        mintTried = true;
        throw new HumanStop(
          `step ${i}: the page's create button made a key at once (not the recipe's create step); nothing more was pressed`,
          "create-pressed",
        );
      }
    }
    return true;
  }

  async function pressShow(i: number): Promise<boolean> {
    const b = page.locator("[role=dialog], [role=alertdialog], dialog[open], [aria-modal=true]")
      .getByRole("button", { name: /^(show|reveal)( (value|key|api key|token|secret|secret key))?$/i }) as unknown as {
        count(): Promise<number>;
        first(): PwLocator;
      };
    if (await b.count().catch(() => 0) !== 1) return false;
    const el = b.first();
    if (!await el.isVisible().catch(() => false)) return false;
    await refuseDestructive(el, i);
    await el.click({ timeout: 3000 }).catch(() => {});
    return true;
  }

  async function pressCopy(i: number): Promise<boolean> {
    type Many = { count(): Promise<number>; first(): PwLocator };
    const dialogs = "[role=dialog], [role=alertdialog], dialog[open], [aria-modal=true]";
    let b = page.locator(dialogs).getByRole("button", {
      name: /^copy( (value|key|api key|token|secret|secret key|to clipboard))?$/i,
    }) as unknown as Many;
    let n = await b.count().catch(() => 0);
    if (n === 0) {
      // an icon button with no name at all, known only by its test id (Apify)
      const by = ["data-test", "data-testid"].map((a) => `button[${a}*="copy" i]`).join(", ");
      b = page.locator(dialogs).locator(by) as unknown as Many;
      n = await b.count().catch(() => 0);
    }
    if (n !== 1) return false;
    const el = b.first();
    if (!await el.isVisible().catch(() => false)) return false;
    await refuseDestructive(el, i);
    await el.click({ timeout: 3000 }).catch(() => {});
    return true;
  }

  async function runStep(s: PwStep, i: number) {
    const ok = (note?: string) => log.push({ i, op: s.op, ok: true, ...(note ? { note } : {}) });
    if (s.op !== "goto") guard(`step ${i}`);
    switch (s.op) {
      case "goto":
        if (!urlOn(s.url, plan.domains)) throw new Error(`step ${i}: goto leaves the recipe's domains`);
        for (let t = 0;; t++) {
          try {
            await watch.navigate(() => page.goto(s.url, { waitUntil: "domcontentloaded" }));
            return ok();
          } catch (e) {
            // the site's own redirect (a sign-in landing) got there first: let it finish, then go once more
            if (t >= 2 || !/interrupted by another navigation|ERR_ABORTED/.test(String((e as Error).message))) throw e;
            await page.waitForTimeout(2500);
          }
        }
      case "click": {
        for (let attempt = 0; attempt < (s.expect ? 3 : 1); attempt++) {
          if (s.optional) await rendered();
          const el = await look(s.locs, {
            ...pickOf(s),
            timeoutMs: s.optional ? Math.min(timeoutMs, 5000) : timeoutMs,
            scopes,
            tight: !!s.optional,
          });
          if (!el && s.optional) return skipped++, ok(); // not there on this account: nothing to skip
          if (!el) throw new Error(`step ${i}: click target not found`);
          // a button the site holds disabled until something is ready (Weaviate: "+ New key" until a new database is up)
          // is waited for; nothing is pressed meanwhile
          const off = el as unknown as { isEnabled?(): Promise<boolean> };
          for (
            const t0 = Date.now();
            off.isEnabled && !(await off.isEnabled().catch(() => true)) && Date.now() - t0 < 180_000;
          ) {
            // still greyed after 5 s: it may wait on a required box of its own form (the terms box beside it). The loop
            // may tick that one box, once; then the wait goes on as before.
            if (Date.now() - t0 >= 5000 && await unblock(el, i)) continue;
            await page.waitForTimeout(1500);
          }
          await refuseDestructive(el, i);
          pressed = true;
          await watch.sameTab(el);
          const to = s.expect ? null : await linkTo(el);
          try {
            await press(el, !!s.dbl, i, false);
          } catch (e) {
            // The control left the document before it could be pressed (the page re-rendered or moved on: Sanity's
            // "All organizations" goes when a new project's page opens). Nothing was pressed, so look once more: the
            // control drawn anew is pressed once; one that is gone is what an optional step calls "not there".
            if (!(e instanceof CoverError) || !/\(not-attached\)$/.test(e.message) || s.expect) throw e;
            await page.waitForTimeout(800);
            const again = await look(s.locs, { ...pickOf(s), timeoutMs: Math.min(timeoutMs, 5000), scopes });
            if (!again && s.optional) return skipped++, ok("gone");
            if (!again) throw e;
            await refuseDestructive(again, i);
            await watch.sameTab(again);
            await press(again, !!s.dbl, i, false);
          }
          if (to) await arrive(to, i);
          if (!s.expect) break;
          const seen = await page.locator(s.expect).first().waitFor({ timeout: 1800 }).then(() => true, () => false);
          if (seen) break;
          if (attempt === 2) throw new Error(`step ${i}: expected ${s.expect} did not appear`);
        }
        return ok();
      }
      case "hover": {
        const el = await look(s.locs, { timeoutMs, scopes });
        if (!el) throw new Error(`step ${i}: hover target not found`);
        pressed = true;
        await el.hover({ timeout: 15000 });
        return ok();
      }
      case "fill": {
        if (noCodeAsked && s.value.includes("{code}")) return ok();
        const el = await look(s.locs, { timeoutMs: s.optional ? Math.min(timeoutMs, 5000) : timeoutMs, scopes });
        if (!el && s.optional) return skipped++, ok(); // a first-time setup box, not there on this account
        if (!el) {
          if (s.value.includes("{code}")) {
            code = null;
            inCodeFlow = true;
          }
          throw new Error(`step ${i}: fill target not found`);
        }
        if (s.value.includes("{code}")) inCodeFlow = true;
        if (s.value.includes("{code}") && !code) throw new Error(`step ${i}: {code} before any emailed code was read`);
        const usesCode = s.value.includes("{code}");
        let v = s.value.replaceAll("{label}", label).replaceAll("{code}", code ?? "");
        if (usesCode) code = null; // one use only: never typed twice, never kept
        if (/@|:\/\//.test(v)) throw new Error(`step ${i}: refused to type text that looks like an email or a URL`);
        pressed = true;
        if (usesCode) {
          // Playwright's own error text carries the typed value in its call log: it is never forwarded
          try {
            await el.fill(v, { timeout: 15000 });
          } catch {
            throw new HumanStop(`step ${i}: could not fill emailed code`, "email-code");
          } finally {
            v = "";
          }
          codeTyped = true;
          // a refused code is the person's: never typed again, never another create press
          await page.waitForTimeout(2500);
          if (await codeRefused()) {
            codeTyped = false;
            throw new HumanStop(`step ${i}: the site refused the emailed code`, "email-code-rejected");
          }
          return ok();
        }
        await el.fill(v, { timeout: 15000 });
        return ok();
      }
      case "select": {
        const el = await look(s.locs, { ...pickOf(s), timeoutMs, scopes });
        if (!el) throw new Error(`step ${i}: select target not found`);
        pressed = true;
        await el.selectOption({ label: s.option[0] ?? "" }, { timeout: 15000 });
        return ok();
      }
      case "press":
        pressed = true;
        await (s.down ? page.keyboard.down(s.key) : page.keyboard.up(s.key));
        return ok();
      case "scroll":
        await page.mouse.wheel(s.x, s.y);
        return ok();
      case "waitFor": {
        const el = await look(s.locs, { timeoutMs, scopes });
        if (!el) throw new Error(`step ${i}: element never appeared`);
        return ok();
      }
      case "viewport":
        await page.setViewportSize({ width: s.width, height: s.height });
        return ok();
      case "mint": {
        // The create button can be held back by a site's own bot check that settles by itself (Groq's Cloudflare check
        // clears after ~30 s and only then shows Submit). Waiting is all that is done about it: the check is never
        // touched, and nothing is clicked until the button is there.
        const el = await look(s.locs, { ...pickOf(s), timeoutMs: Math.max(timeoutMs, MINT_WAIT_MS), scopes });
        if (!el) throw new Error(`step ${i}: the create button was not found`);
        // The create button is there but something sits on it. Nothing has been pressed on it yet (this is a look), so
        // this is still before the create click: the resolver clears what it safely can, and what it leaves goes to the
        // bounded recovery, once. Afterwards the press below happens once, as always, and is never repeated.
        // A create button that is greyed until a required box of its form is ticked (the terms box beside it): the loop
        // may tick that box, once. Still a look: nothing is pressed on the create button here.
        if (!mintTried && !key) {
          const w0 = await whyNot(el as unknown as Parameters<typeof whyNot>[0]);
          if (w0 === "disabled") {
            for (const t0 = Date.now(); Date.now() - t0 < 5000;) {
              await page.waitForTimeout(500);
              if (await whyNot(el as unknown as Parameters<typeof whyNot>[0]) !== "disabled") break;
            }
            await unblock(el, i);
          } else if (w0 === "offscreen") {
            await (el as unknown as { scrollIntoViewIfNeeded?(o?: { timeout?: number }): Promise<void> })
              .scrollIntoViewIfNeeded?.({ timeout: 2000 }).catch(() => {});
          }
        }
        if (loopRecover && !recovered.has(i) && !mintTried && !key && !inCodeFlow && reachLeft > 0) {
          recovered.add(i);
          if (await watch.coveredBy(el) && urlOn(page.url(), plan.domains)) {
            const res = await watch.resolveCover(el);
            if (res.refused === "only-accept") {
              throw new HumanStop(
                `step ${i}: the control was covered by a banner that only offers accept`,
                "banner-accept-only",
              );
            }
            if (await watch.coveredBy(el)) {
              const r = await reach("fallback", i);
              personStop(r, i);
              if (r.moves.length) await watch.tidy();
            }
          }
        }
        if (mode === "canary") {
          log.push({ i, op: "mint", ok: true, note: "canary-stop" });
          return;
        }
        if (!(await (o.approveMint ?? (() => Promise.resolve(false)))(plan.site))) {
          throw new Error(`step ${i}: minting was not approved`);
        }
        const rk = plan.steps.find((x) => x.op === "readKey") as Extract<PwStep, { op: "readKey" }> | undefined;
        before = rk?.existing ? new Set<string>() : await candidates(page, rk?.prefix ?? null, shortRe);
        if (plan.idPart && !plan.idPart.shownBefore) idsBefore = await idTokens(page);
        if (rk?.from === "response") {
          const pre = rk.urlPrefix ?? "";
          if (!pre || !urlOn(pre, plan.domains)) {
            throw new Error(`step ${i}: the response prefix is not on the recipe's domains`);
          }
          onResp = (r) => {
            if (r.url().startsWith(pre)) r.text().then((t) => seenBodies.push(t), () => {});
          };
          page.on("response", onResp);
        }
        if (!captured.length && !onCapture) {
          onCapture = (r) => {
            if (captured.length >= CAPTURE_MAX_BODIES || !urlOn(r.url(), plan.domains)) return;
            pendingReads.push(
              r.text().then((t) => {
                const kept = keepBody(t, label);
                if (kept && captured.length < CAPTURE_MAX_BODIES) captured.push(kept);
              }, () => {}),
            );
          };
          page.on("response", onCapture);
        }
        if (rk && rk.from !== "response") await hookClipboard(page, clipNonce).catch(() => {});
        const css = rk && rk.from !== "response" && !rk.existing && rk.prefix
          ? rk.locs.flatMap((l) => l.kind === "css" ? [l.css] : [])
          : [];
        if (css.length) await watchReveal(page, clipNonce + "w", css, rk!.prefix!).catch(() => {});
        if (engine) {
          mintPage = listPageOf(page.url());
          const pic = await listPicture(page, engine, plan.rowFind ?? null);
          rowsBefore = pic?.rows ?? null;
          rowsSeen = pic?.seen ?? null;
          await namedBefore();
        }
        mintTried = true;
        if (s.capturePrompt) {
          minted = true; // whatever the click does, it is not repeated
          // a real click may be allowed to copy, and then the site never shows its prompt: refuse the copy in the page, as
          // a scripted click is refused in the extension (and the key stays off the system clipboard)
          await (page as unknown as { evaluate(js: string): Promise<unknown> }).evaluate(
            `(() => { const x = document.execCommand.bind(document);
              document.execCommand = (c, ...a) => String(c).toLowerCase() === "copy" ? false : x(c, ...a);
              if (navigator.clipboard) navigator.clipboard.writeText = () => Promise.reject(new Error("refused"));
              window.clipboardData = undefined; })()`,
          ).catch(() => {});
          prompted = await watch.withPromptCapture(() => press(el, false, i, true));
        } else await press(el, false, i, true); // the create click is never repeated: a failed press reports what covered it
        minted = true;
        return ok("clicked once, never retried");
      }
      case "readKey": {
        if (!minted || !before) throw new Error(`step ${i}: readKey before the create click`);
        if (s.reveal?.scope === "row") {
          try {
            key = await readOwnRow(s, i);
          } catch (e) {
            key = await fromCapture(e, s.prefix ?? null);
          }
          stopCapture();
          return ok(`${key.length} chars`);
        }
        if (s.reveal) {
          // an icon button is named only by its aria-label or title: look for the words there too
          // one wording or several (Pinecone: "Copy", "Copy API key", "Copy key"), tried in order
          const words = [s.reveal.text ?? ""].flat().map((t) => t.replaceAll("{label}", label).replace(/["\\]/g, ""));
          const opts: PwLocator[] = s.reveal.selector
            ? [page.locator(s.reveal.selector).first()]
            // controls before words: the dialog's own "Copy it now" sentence is not its Copy button (Pinecone)
            : [
              ...words.map((q) => page.locator(`[aria-label*="${q}" i], [title*="${q}" i]`).first()),
              ...words.map((q) => page.getByText(q, { exact: false }).first()),
            ];
          let el = opts[0];
          // the dialog that holds it appears a moment after the create click: wait for it, don't test once
          for (let w = 0; w < 24; w++) {
            let seen = false;
            for (const o of opts) {
              if (await o.isVisible().catch(() => false)) {
                el = o;
                seen = true;
                break;
              }
            }
            if (seen) break;
            await page.waitForTimeout(250);
          }
          if (await el.isVisible().catch(() => false)) {
            await refuseDestructive(el, i);
            // The create click has happened: a reveal that cannot be pressed must not end the run before the key is
            // looked for. One that lies under the dialog the create opened is not that dialog's control (Asana: the
            // recipe's "View details" is the new row's, behind the dialog that shows the token): it is left alone.
            // Either way the page, the clipboard hook and the create click's own answer are read below.
            if (await watch.coveredBy(el).catch(() => null)) {
              log.push({ i, op: "reveal", ok: true, note: "covered: not pressed" });
            } else {
              const done = await el.click({ timeout: 15000 }).then(() => true, () => false);
              if (!done) log.push({ i, op: "reveal", ok: true, note: "could not be pressed" });
              await page.waitForTimeout(300);
            }
          }
        }
        if (s.existing && prompted !== null) {
          // a one-key site's Copy: only what that click's own prompt held, and only if it is one key-shaped string
          const v = prompted.trim();
          prompted = null;
          if (
            /^[A-Za-z0-9_.~+/=-]{24,1024}$/.test(v) && /[A-Za-z]/.test(v) && /\d/.test(v) &&
            v.startsWith(s.prefix ?? "")
          ) {
            key = v;
            return ok(`${key.length} chars`);
          }
          throw new Error(`step ${i}: the Copy prompt did not hold a key`);
        }
        if (s.existing && !s.locs.length) {
          throw new Error(`step ${i}: the Copy click showed no prompt to read the key from`); // never the rest of the page
        }
        const t0 = Date.now();
        let unmasked = !!s.reveal || s.existing || s.from === "response";
        // only with a prefix to know the key by: what a Copy button writes is otherwise anybody's text
        let copyTried = !!s.reveal || s.existing || s.from === "response" || !!s.locs.length || !s.prefix;
        while (!key && Date.now() - t0 < 15000) {
          // the same dialog with no Show at all, only its one Copy (Trigger.dev): pressed once, into the run's own hook
          if (!copyTried && Date.now() - t0 > 6000) copyTried = await pressCopy(i);
          // A one-time dialog that shows the new key masked until its own Show button is pressed (Resend). A recording
          // never has this click, since nobody guiding a run needs the value. Once, and only the one such button.
          if (!unmasked && Date.now() - t0 > 3000) unmasked = await pressShow(i);
          // a two-part key: the id is read first, by the recipe's own words for it, so the one new key-like string
          // that is left is the secret (for 10 s nothing is decided without it; after that the id is waited for below)
          if (plan.idPart && !idPart) {
            idPart = await readIdPart(page, plan.idPart, idsBefore).catch(() => null);
            if (!idPart && Date.now() - t0 < 10000) {
              await page.waitForTimeout(400);
              continue;
            }
          }
          let found: string[];
          if (s.from === "response") found = fromBodies(seenBodies, s.prefix).filter((k) => !before!.has(k));
          else if (s.locs.length) {
            found = await fromElement(page, s.locs, s.prefix, before!, shortRe);
            // the reveal came and went before we looked: what its element held while it was up
            if (!found.length && s.prefix) {
              found = (await copied(page, clipNonce + "w", s.prefix, shortRe)).filter((k) => !before!.has(k));
            }
          } else {
            found = [
              ...(await candidates(page, s.prefix, shortRe)),
              ...(await copied(page, clipNonce, s.prefix, shortRe)),
            ].filter((k) => !before!.has(k));
          }
          // a dialog that shows a key's id beside the full key (Honeycomb: id, and id+secret): a string that is wholly
          // inside another candidate is not a second key
          // a two-part key's secret may be base64: the whole token counts, its pieces do not (rule below)
          if (plan.idPart && s.from !== "response") found.push(...await wholeSecrets(page, before!));
          const all = [...new Set(found)].filter((k) => k !== idPart);
          const uniq = all.filter((k) => !all.some((o) => o !== k && o.includes(k)));
          if (uniq.length === 1) key = uniq[0];
          else if (uniq.length > 1) {
            // several new values: the create click's own answer decides when it can; else the one the page itself
            // singles out (inside the open dialog, or the only one it calls a token or key); else stop as before.
            // The page's own marks are never used for a named element or a two-part key.
            const several = new Error(
              `step ${i}: ${uniq.length} new key-like strings; not guessing which one is the key`,
            );
            try {
              key = await fromCapture(several, s.prefix ?? null);
            } catch (e) {
              const one = s.from === "response" || s.locs.length || plan.idPart ? null : pickShown(
                uniq,
                await (page as unknown as { evaluate(f: () => Shown[]): Promise<Shown[]> })
                  .evaluate(readShown).catch(() => [] as Shown[]),
              );
              if (!one) throw e;
              key = one.key;
              log.push({
                i,
                op: "readKey",
                ok: true,
                note: `several new values: took the one the page marks (${one.rule})`,
              });
            }
          } else await page.waitForTimeout(400);
        }
        if (onResp) page.off("response", onResp);
        if (!key) {
          // the page showed no key: the create click's own answer may have (our label's record, exactly one key in it)
          await Promise.allSettled(pendingReads);
          const got = keyFromCapture(captured, label, { prefix: s.prefix ?? null, before: before ?? new Set() });
          if (got) {
            key = got.key;
            if (got.id) siteKeyIdHint = got.id;
          }
        }
        stopCapture();
        if (!key) {
          // Some sites let a session go stale for creating keys and say so only now (TokenHarbor, after sitting idle).
          // Nothing is retried: the run ends with words the person can act on.
          const said = await (page as unknown as { evaluate(f: () => string): Promise<string> })
            .evaluate(() => document.body?.innerText ?? "").catch(() => "");
          if (WANTS_SIGN_IN_AGAIN.test(said.replace(/\s+/g, " "))) {
            throw new Error(
              `step ${i}: the site wants you to sign in again before it makes a key: sign out and in on the site, then run the same command again`,
            );
          }
          throw new Error(`step ${i}: no new key appeared after the create click`);
        }
        if (plan.idPart) {
          // the secret is in hand: its id must be too, or the pair is no key. Nothing is pressed again.
          for (const t1 = Date.now(); !idPart && Date.now() - t1 < 8000;) {
            idPart = await readIdPart(page, plan.idPart, idsBefore).catch(() => null);
            if (!idPart) await page.waitForTimeout(400);
          }
          if (!idPart || idPart === key || key.includes(idPart)) {
            idPart = null;
            key = null;
            throw new Error(`step ${i}: the new key's id part was not found beside it (a two-part key needs both)`);
          }
          // the id is one of the two parts: it is not also kept as the site's row id
          if (siteKeyIdHint === idPart) siteKeyIdHint = null;
          return ok(`${key.length} chars and its id part`);
        }
        return ok(`${key.length} chars`);
      }
      case "checkPerms": {
        const allowed = plan.permsAllowed;
        const want = o.perms ?? plan.perms;
        if (!allowed.length) throw new Error(`step ${i}: the recipe lists no permissions it may tick (permsAllowed)`);
        const outside = want.filter((w) => !allowed.includes(w));
        if (outside.length) throw new Error(`step ${i}: refused, not an allowed permission: ${outside.join(", ")}`);
        pressed = true;
        for (const label of allowed) {
          const box = page.getByRole("checkbox", { name: label, exact: true });
          if (!(await box.count().catch(() => 0))) throw new Error(`step ${i}: no checkbox named ${label}`);
          await (want.includes(label)
            ? box.first().check({ timeout: 15000 })
            : box.first().uncheck({ timeout: 15000 }));
          if ((await box.first().isChecked()) !== want.includes(label)) {
            throw new Error(`step ${i}: ${label} did not ${want.includes(label) ? "tick" : "untick"}`);
          }
        }
        return ok(`${want.length} of ${allowed.length} ticked`);
      }
      case "gmailCode": {
        // a site may ask for the code only sometimes (Clerk): no box for it within 12 s = nothing to read or type
        const box = plan.steps[i + 1];
        if (
          box?.op === "fill" && box.value.includes("{code}") && !(await look(box.locs, { timeoutMs: 12_000, scopes }))
        ) {
          noCodeAsked = true;
          return ok("no code asked");
        }
        // no reader = the person's settings keep mail closed (email_codes off): nothing was read, the person types it
        if (!o.emailCode) {
          throw new HumanStop(`step ${i}: this recipe needs an emailed code and no reader was given`, "email-code");
        }
        const from = String(s.from ?? "").trim();
        if (!SENDER_OK.test(from)) {
          throw new HumanStop(`step ${i}: no usable sender named for the emailed code`, "email-code");
        }
        inCodeFlow = true;
        // never wait for mail behind a CAPTCHA: the code isn't sent until the person solves it
        if (await captchaShown(page)) throw new HumanStop(`step ${i}: a CAPTCHA is shown`, "email-code");
        const asked = Date.now();
        const c = await o.emailCode({ from, since: s.since, want: s.want, after: mailAfter }).catch(() => null);
        mailAfter = asked; // a later code step wants mail newer than this one's request
        if (!c || !/^[A-Za-z0-9]{4,10}$/.test(c)) throw new HumanStop(`step ${i}: no emailed code found`, "email-code");
        code = c;
        return ok("code read");
      }
      case "unsupported":
        throw new Error(`step ${i}: ${s.what}`);
    }
  }

  /** One press. When Playwright cannot make it, the reason is named in one fixed word (press_why.ts) and, for any step but
   * the create click, the one thing that fits the reason is tried, in a fixed order and bounded: wait for a greyed
   * control, scroll it into view, let an animation end, clear what covers it (cover.ts), press the real control behind a
   * decoration, and last ONE scripted click on the control itself. The create click is pressed once and never helped
   * after the press was tried: what can be done for it is done before, by looking (the "mint" step). */
  async function press(el: PwLocator, dbl: boolean, i: number, mint: boolean) {
    // `at`: a point of the control in plain view, beside a floating box on part of it (cover.ts "passed")
    const go = (ms: number, on: PwLocator = el, at?: { x: number; y: number }) => {
      const o = at ? { timeout: ms, position: at } : { timeout: ms };
      return dbl ? on.dblclick(o) : on.click(o);
    };
    const any = el as unknown as {
      evaluate(fn: (e: Element) => unknown): Promise<unknown>;
      scrollIntoViewIfNeeded?(o?: { timeout?: number }): Promise<void>;
      dispatchEvent?(type: string): Promise<void>;
    };
    const tried: string[] = [];
    let first: PressWhy | null = null;
    let held: HeldBy = "no";
    const note = (why: PressWhy, end: "pressed" | "failed") => {
      if (pressLines.length < 12) pressLines.push(pressDetail(i, why, tried, end, mint));
      log.push({ i, op: "press-why", ok: end === "pressed", note: `why=${why} tried=${tried.join("+") || "none"}` });
    };
    const acceptOnly = () =>
      new HumanStop(`step ${i}: the control was covered by a banner that only offers accept`, "banner-accept-only");
    // The create click is never repeated, but looking first is not a press: when a banner or a promo modal sits on the
    // control (the page showed it after the form opened), close that one layer, then press once. Nothing is clicked on
    // the control until then, so a covered mint is never a second mint. (The extension does the same before a click.)
    let res: Awaited<ReturnType<LayerWatch["resolveCover"]>> | null = null;
    if (mint) {
      const c0 = await watch.coveredBy(el);
      if (c0) res = await watch.resolveCover(el);
      try {
        // still one press: beside the floating box when the resolver found the control's plain-view point
        return await go(15000, el, res?.cleared === "passed" ? res.at : undefined);
      } catch (e) {
        const why = await whyNot(any);
        const c = await watch.coveredBy(el);
        note(why, "failed");
        if (c && res?.refused === "only-accept") throw acceptOnly();
        const said = c ? `covered by ${c === "element" ? "another element" : `a ${c}`}` : why !== "none" ? why : plain(
          String((e as Error).message ?? e),
        );
        throw new CoverError(`step ${i}: the control was there but could not be pressed (${said})`, c);
      }
    }
    let last = "";
    try {
      return await go(8000);
    } catch (e) {
      last = plain(String((e as Error).message ?? e));
    }
    let why: PressWhy = "none", cover: Awaited<ReturnType<LayerWatch["coveredBy"]>> = null;
    for (let round = 0; round < 4; round++) {
      why = await whyNot(any);
      first ??= why;
      cover = why === "covered" ? await watch.coveredBy(el) : null;
      if (why === "not-attached") break;
      if (why === "disabled") {
        // something else has to be done first (a required box, a field): wait a little, then leave it to the loop
        tried.push("wait");
        for (const t0 = Date.now(); Date.now() - t0 < 5000 && (await whyNot(any)) === "disabled";) {
          await page.waitForTimeout(500);
        }
        if ((await whyNot(any)) === "disabled") break;
      } else if (why === "offscreen") {
        tried.push("scroll");
        await any.scrollIntoViewIfNeeded?.({ timeout: 2000 }).catch(() => {});
        await any.evaluate((x) => x.scrollIntoView({ block: "center", inline: "center" })).catch(() => {});
        await page.waitForTimeout(300);
      } else if (why === "unstable") {
        tried.push("settle");
        await page.waitForTimeout(1200);
      } else if (why === "covered") {
        tried.push("cover");
        res = await watch.resolveCover(el);
        if (res.refused === "only-accept") {
          note(first, "failed");
          throw acceptOnly();
        }
        if (res.cleared === "passed" && res.at) {
          tried.push("beside");
          const ok = await go(2500, el, res.at).then(() => true, (e) => (last = plain(String(e?.message ?? e)), false));
          if (ok) return note(first ?? why, "pressed");
        }
        if (!res.cleared) {
          // a menu or a row's own controls that only show under the pointer
          tried.push("hover");
          await el.hover({ timeout: 1500 }).catch(() => {});
        }
      } else if (
        why === "pointer-events" && (held = await any.evaluate(heldByInPage).catch(() => "self") as HeldBy) === "dialog"
      ) {
        tried.push("held-dialog"); // the page behind an open dialog: its answer comes first; nothing is pressed through it
        break;
      } else if (why === "pointer-events" && held === "page") {
        // the page holds this part (a loading or saving state, an animation's inert wrapper): wait for it to let go, up
        // to a bound, then the ordinary press below. Never a press while it is held.
        tried.push("wait-held");
        for (const t0 = Date.now(); Date.now() - t0 < HELD_WAIT_MS;) {
          await page.waitForTimeout(500);
          if ((await whyNot(any)) !== "pointer-events") break;
        }
        if ((await whyNot(any)) === "pointer-events") break;
      } else if (why === "pointer-events" || why === "hidden") {
        // a decoration that cannot take the pointer: the real control it belongs to (a label's input, the button around
        // an inert icon) is pressed instead, once
        tried.push("control");
        if (await any.evaluate(markAssociated).catch(() => false)) {
          const real = page.locator('[data-ks-press="1"]');
          if (await real.count().catch(() => 0) === 1) {
            await refuseDestructive(real, i);
            const ok = await go(4000, real).then(() => true, () => false);
            await page.evaluate(() =>
              document.querySelectorAll("[data-ks-press]").forEach((n) => n.removeAttribute("data-ks-press"))
            ).catch(() => {});
            if (ok) return note(first, "pressed");
          }
        }
        if (why === "hidden") break;
      }
      const ok = await go(round === 0 ? 4000 : 2500).then(
        () => true,
        (e) => (last = plain(String(e?.message ?? e)), false),
      );
      if (ok) return note(first ?? why, "pressed");
      if (tried.length >= 6) break;
    }
    why = await whyNot(any);
    cover = why === "covered" ? await watch.coveredBy(el) : cover;
    // Last, ONE scripted click on the control itself: only where the control is live (drawn, enabled, attached, taking
    // the pointer) and what is on it is a plain neighbour in the page, never a banner, a dialog, a frame or any layer
    // laid over the page (those want an answer or mean the page is busy), never a control the page made inert, never
    // in a rotate run, never a control with destructive words.
    const scripted = !dbl && !plan.regenerateLabels?.length && any.dispatchEvent &&
      (why === "none" || why === "unstable" || why === "offscreen" || (why === "covered" && cover === "element"));
    if (scripted) {
      tried.push("scripted");
      await refuseDestructive(el, i);
      const ok = await any.dispatchEvent!("click").then(() => true, () => false);
      if (ok) return note(first ?? why, "pressed");
    }
    note(first ?? why, "failed");
    if (cover && res?.refused === "only-accept") throw acceptOnly();
    const said = cover
      ? `covered by ${cover === "element" ? "another element" : `a ${cover}`}`
      : why === "pointer-events" && held === "dialog"
      ? "pointer-events: an open dialog holds the page"
      : why === "pointer-events" && held === "page"
      ? "pointer-events: the page still held it after the wait"
      : why !== "none"
      ? why
      : last || "timeout";
    throw new CoverError(`step ${i}: the control was there but could not be pressed (${said})`, cover);
  }

  /** The address a link leads to, when pressing it should take this tab to another path; else null. */
  async function linkTo(el: PwLocator): Promise<string | null> {
    const a = el.locator("xpath=ancestor-or-self::a[@href][1]");
    if ((await a.count().catch(() => 0)) !== 1) return null;
    if (/^_(?!self$)/i.test(await a.getAttribute("target").catch(() => null) ?? "")) return null;
    try {
      const now = new URL(page.url()), to = new URL(await a.getAttribute("href").catch(() => null) ?? "", now);
      return to.origin === now.origin && to.pathname !== now.pathname ? now.pathname : null;
    } catch {
      return null;
    }
  }

  /** After a link to another page: nothing more is looked for until the page has moved. A single-page app keeps the old
   * page up for a moment, and the next step's control may be there too and mean something else (Composio: "Create API
   * key" on the page before the keys list makes a key at once, without asking). */
  async function arrive(from: string, i: number) {
    for (const t0 = Date.now(); Date.now() - t0 < Math.max(timeoutMs, 15000);) {
      let path = from;
      try {
        path = new URL(watch.page().url()).pathname;
      } catch { /* between pages */ }
      if (path !== from) return void await page.waitForTimeout(700);
      const dialog = page.locator("[role=dialog], [role=alertdialog], dialog[open]").first();
      if (await dialog.isVisible().catch(() => false)) return;
      await watch.settle();
      await page.waitForTimeout(250);
    }
    throw new Error(`step ${i}: the link was pressed and its page never opened; nothing more was pressed`);
  }

  async function refuseDestructive(el: PwLocator, i: number) {
    const t = `${await el.innerText().catch(() => "")} ${await el.getAttribute("aria-label").catch(() => "")}`.trim();
    // a regenerate run's own two controls, matched whole (never a longer label that merely contains the words)
    const own = (await el.innerText().catch(() => "")).replace(/\s+/g, " ").trim().toLowerCase();
    if (own && plan.regenerateLabels?.includes(own)) return;
    if (DESTRUCTIVE_RE.test(t)) throw new Error(`step ${i}: refused, destructive wording ('${t.slice(0, 30)}')`);
  }
}

// a step found by its text pattern alone (no selectors) already used textRe to find the element: do not filter by it again
const pickOf = (s: { pick?: "first" | "last" | number; textRe?: string; locs?: Loc[] }) => ({
  ...(s.pick !== undefined ? { pick: s.pick } : {}),
  ...(s.textRe && s.locs?.[0]?.kind !== "textRe" ? { textRe: s.textRe } : {}),
});

function hostOf(u: string): string {
  try {
    return new URL(u).hostname;
  } catch {
    return "?";
  }
}

/** A provider's own sign-in or account-chooser page (Google, Microsoft, Apple, GitHub's login), by its address. */
export function providerSignIn(url: string): boolean {
  try {
    const u = new URL(url);
    const h = u.hostname.toLowerCase();
    if (LOGIN_ONLY_HOSTS.some((d) => h === d || h.endsWith("." + d))) return true;
    return h === "github.com" && /^\/(login|session|sessions\/|login\/oauth\/authorize)/.test(u.pathname);
  } catch {
    return false;
  }
}

/** Whether a step that failed after the recipe pressed something stands on a sign-in page that the sign-in routine
 * should get (needs-login), not a "target not found" failure. Never once the create click was tried or an emailed code
 * was asked for (a create may have happened). The page is a sign-in page by its address (the recipe's login patterns, a
 * sign-in path, a provider's page), or by the screen classifier's sign-in chooser on the site's own domain together
 * with words that offer a sign-in. */
export function midRecipeSignIn(o: {
  mintTried: boolean;
  inCodeFlow: boolean;
  url: string;
  plan: PwPlan;
  screen: string | null;
  offersSignIn: boolean;
}): boolean {
  if (o.mintTried || o.inCodeFlow) return false;
  if (atLogin(o.url, o.plan) || loginPath(o.url, o.plan) || providerSignIn(o.url)) return true;
  return o.screen === "sign-in-chooser" && o.offersSignIn && urlOn(o.url, o.plan.domains);
}

/** Signed out: the page is on one of the recipe's login patterns and not on its keys page. */
export function needsLogin(url: string, plan: PwPlan): boolean {
  const keys = plan.keysPage ?? plan.startUrl;
  let onKeys = false;
  try {
    const a = new URL(url), b = new URL(keys);
    onKeys = a.hostname === b.hostname && a.pathname.startsWith(b.pathname.replace(/\/$/, ""));
  } catch { /* not a URL */ }
  return !onKeys && plan.loginPatterns.some((p) => url.includes(p));
}

/** After a mint, with the key in hand: can the new key's row and its delete control be found by the key's name? Looks at
 * the page the run ended on, then once at the recipe's keys page. Nothing is clicked; the answer changes nothing here. */
async function rehearse(
  page: PwPage,
  label: string,
  plan: { keysPage?: string | null; domains: string[] },
): Promise<{ found: boolean; url: string } | null> {
  const look = async (tries: number) => {
    for (let i = 0; i < tries; i++) {
      if (urlOn(page.url(), plan.domains) && (await findKeyRow(page, label)).ok) return true;
      await page.waitForTimeout(800);
    }
    return false;
  };
  if (await look(3)) return { found: true, url: page.url() };
  if (!plan.keysPage || !urlOn(plan.keysPage, plan.domains)) return { found: false, url: page.url() };
  await page.goto(plan.keysPage, { waitUntil: "domcontentloaded" }).catch(() => {});
  return { found: await look(8), url: page.url() };
}

/** `needsLogin` reads everything under the keys page's path as the keys page. When the keys page is the site's front
 * door ("/", Weaviate) that is the whole host, login page included: there, a path that is one of the recipe's own login
 * patterns is a login page. */
export function lateLogin(url: string, plan: Pick<PwPlan, "keysPage" | "startUrl" | "loginPatterns">): boolean {
  try {
    const a = new URL(url), b = new URL(plan.keysPage ?? plan.startUrl);
    if (a.hostname !== b.hostname || b.pathname !== "/") return false;
    const path = a.pathname.replace(/\/$/, "");
    return !!path && plan.loginPatterns.some((p) => {
      const q = p.replace(/\/$/, "");
      return q.startsWith("/") && q.length > 1 && (path === q || path.startsWith(q + "/"));
    });
  } catch {
    return false;
  }
}

export const atLogin = (url: string, plan: PwPlan): boolean => needsLogin(url, plan) || lateLogin(url, plan);

/** An address whose path names a sign-in or sign-up page by a whole segment, whatever the recipe's own login patterns
 * say ("/users/sign_in", "/users/sign_up": Hunter, whose recipe listed only the hyphen spellings, 2026-12-18). Used only
 * to refuse the words "signed in at": nobody is signed in while standing on such a page. The recipe's keys page is never one. */
export function loginPath(url: string, plan?: Pick<PwPlan, "keysPage" | "startUrl">): boolean {
  try {
    const u = new URL(url);
    const keys = plan ? (plan.keysPage ?? plan.startUrl).split(/[?#]/)[0] : "";
    if (keys && url.split(/[?#]/)[0] === keys) return false;
    return /(^|\/)(sign[-_]?(in|up)|log[-_]?in|register|registration)(\/|$)/i.test(u.pathname);
  } catch {
    return false;
  }
}

/** An address that is a new account's first-time setup, not the product: nobody is "signed in" for a recipe's purposes there. */
export function setupPath(url: string): boolean {
  try {
    return /(^|\/)(onboarding|welcome|getting-started|about-you|profile-setup|(organi[sz]ations?|orgs?|workspaces?)\/(new|create)|create[-_](default[-_])?(org|organi[sz]ation|workspace))(\/|$)/i
      .test(new URL(url).pathname);
  } catch {
    return false;
  }
}
