// A v2 recipe (Chrome DevTools Recorder / @puppeteer/replay steps plus keystand.* custom steps) mapped to Playwright
// calls. Pure: no browser, no network. `planRecipe` gives the typed plan the runner executes; `toScript` prints the same
// plan as a Playwright script, so a person can read exactly which calls a recipe makes.
import type { RecipeV2, SelectorAlt } from "../core/recipe/types.ts";
import { parseAlt } from "../core/recipe/selectors.ts";
import { hasKeyParts, type IdPartRead, keyPartsOf, keyPartsShapeProblem } from "../core/recipe/parts.ts";

/** One way to find an element. A step lists several; the first that finds a visible element wins. */
export type Loc =
  | { kind: "role"; role: string; name: string } // aria/Name[role="button"]
  | { kind: "name"; name: string } // aria/Name: any control whose accessible name or aria-label matches
  | { kind: "text"; text: string } // text/Visible text
  | { kind: "css"; css: string }
  | { kind: "xpath"; xpath: string }
  | { kind: "chain"; hosts: string[]; leaf: Loc } // a frame or shadow-root chain: the hosts (CSS) in order, then the control
  | { kind: "textRe"; re: string }; // no selector, only a text pattern (may hold {scope:name} placeholders)

export interface Pickable {
  pick?: "first" | "last" | number;
  textRe?: string;
}

export type PwStep =
  | { op: "goto"; url: string }
  | { op: "click"; locs: Loc[]; expect?: string; dbl?: boolean; optional?: boolean } & Pickable
  | { op: "hover"; locs: Loc[] }
  | { op: "fill"; locs: Loc[]; value: string; optional?: boolean }
  | { op: "press"; key: string; down: boolean }
  | { op: "scroll"; locs: Loc[]; x: number; y: number }
  | { op: "waitFor"; locs: Loc[]; visible: boolean }
  | { op: "select"; locs: Loc[]; option: string[] } & Pickable
  | { op: "viewport"; width: number; height: number }
  | { op: "mint"; locs: Loc[]; capturePrompt?: boolean } & Pickable
  | {
    op: "readKey";
    prefix: string | null;
    locs: Loc[]; // read only this element (empty: the whole page)
    from: "dom" | "response";
    urlPrefix?: string;
    reveal?: { text?: string | string[]; selector?: string; scope?: string }; // a button to press first ("Show key", an eye icon)
    existing?: boolean; // a site with one key per user: the key was on the page before the click
  }
  | { op: "checkPerms" } // tick the permission boxes the caller asked for, untick the rest
  | { op: "gmailCode"; from?: string; since?: number; want?: string }
  | { op: "unsupported"; what: string };

export interface PwPlan {
  site: string;
  domains: string[];
  startUrl: string;
  keysPage?: string;
  loginPatterns: string[];
  /** the recipe's revoke row control: how a keys list without a table or masks is read when the new row is pinned */
  rowFind?: { button: string | null; selector: string | null };
  /** a regenerate-only site's native confirm(): answered OK on the mint click only for text containing this */
  nativeConfirm?: string;
  /** a regenerate run only: the exact labels of its Regenerate button and confirm, which the destructive-wording refusal
   * lets through (a plain click on "Regenerate..." is refused everywhere else) */
  regenerateLabels?: string[];
  /** the permission labels a get may ask for, and the default set (checkPerms) */
  permsAllowed: string[];
  perms: string[];
  /** check.vars: non-secret values read from the page after the mint by their label words */
  checkVars?: Record<string, { from: "page" | "url"; near?: string; match?: string }>;
  /** a two-part key's id part (keyParts, docs/two-part-keys.md): read in the readKey step, from the same dialog, by
   * one CSS selector or by the label words near it. The readKey step then reads the secret as it reads any key. */
  idPart?: IdPartRead;
  steps: PwStep[];
  /** step numbers the Playwright runner cannot do yet (sign-in codes, permission checkboxes, frame chains...) */
  unsupported: { i: number; what: string }[];
}

export function toLoc(alt: SelectorAlt): Loc | null {
  const p = parseAlt(alt);
  if (p.chain) {
    // every part but the last is a host (an iframe or a shadow root's host, a CSS selector); the last is the control
    const parts = (Array.isArray(alt) ? alt : [alt]) as string[];
    const hosts = parts.slice(0, -1).map((h) => parseAlt(h));
    if (hosts.some((h) => h.kind !== "css" && h.kind !== "pierce")) return null; // a host named any other way: not mapped
    const leaf = toLoc(parts[parts.length - 1]);
    return leaf && leaf.kind !== "chain" ? { kind: "chain", hosts: hosts.map((h) => h.value), leaf } : null;
  }
  switch (p.kind) {
    case "aria":
      return p.role ? { kind: "role", role: p.role, name: p.value.trim() } : { kind: "name", name: p.value.trim() };
    case "text":
      return { kind: "text", text: p.value.trim() };
    case "xpath":
      return { kind: "xpath", xpath: p.value };
    default:
      return { kind: "css", css: p.value }; // css and pierce/ (Playwright's css already pierces open shadow roots)
  }
}

export function toLocs(sels: SelectorAlt[] | undefined, textRe?: string): Loc[] {
  const locs = (sels ?? []).map(toLoc).filter((x): x is Loc => x !== null);
  return !locs.length && textRe ? [{ kind: "textRe", re: textRe }] : locs;
}

const labelList = (l: unknown): string[] => (Array.isArray(l) ? l.map(String) : l == null ? [] : [String(l)]);

export function planRecipe(r: RecipeV2): PwPlan {
  const unsupported: { i: number; what: string }[] = [];
  const steps: PwStep[] = [];
  for (const [i, raw] of r.steps.entries()) {
    const s = raw as any;
    const x = s.keystand ?? s.keyrack ?? {};
    const pk: Pickable = {
      ...(x.pick !== undefined ? { pick: x.pick } : {}),
      ...(x.textRe ? { textRe: x.textRe } : {}),
    };
    const bad = (what: string) => {
      unsupported.push({ i, what });
      steps.push({ op: "unsupported", what });
    };
    const need = (sels: SelectorAlt[] | undefined, what: string, re?: string): Loc[] | null => {
      const locs = toLocs(sels, re);
      if (!locs.length) {
        bad(`${what}: no selector Playwright can use`);
        return null;
      }
      return locs;
    };
    if (s.type === "navigate") steps.push({ op: "goto", url: s.url });
    else if (s.type === "click" || s.type === "doubleClick") {
      const locs = need(s.selectors, s.type, x.textRe);
      if (locs) {
        steps.push({
          op: "click",
          locs,
          ...(x.expect ? { expect: x.expect } : {}),
          ...(s.type === "doubleClick" ? { dbl: true } : {}),
          ...(x.optional ? { optional: true } : {}), // a first-time setup step: skipped when its control is not there (engine 13)
          ...pk,
        });
      }
    } else if (s.type === "hover") {
      const locs = need(s.selectors, "hover");
      if (locs) steps.push({ op: "hover", locs });
    } else if (s.type === "change") {
      const locs = need(s.selectors, "change");
      if (locs) {
        steps.push({ op: "fill", locs, value: String(s.value ?? ""), ...(x.optional ? { optional: true } : {}) });
      }
    } else if (s.type === "keyDown" || s.type === "keyUp") {
      steps.push({ op: "press", key: String(s.key), down: s.type === "keyDown" });
    } else if (s.type === "scroll") {
      steps.push({ op: "scroll", locs: toLocs(s.selectors), x: Number(s.x ?? 0), y: Number(s.y ?? 0) });
    } else if (s.type === "waitForElement") {
      const locs = need(s.selectors, "waitForElement");
      if (locs) steps.push({ op: "waitFor", locs, visible: s.visible !== false });
    } else if (s.type === "setViewport") {
      steps.push({ op: "viewport", width: Number(s.width ?? 1280), height: Number(s.height ?? 800) });
    } else if (s.type === "customStep") {
      const p = s.parameters ?? {};
      if (s.name === "keystand.fill") {
        const locs = need(p.selectors, "fill");
        if (locs) {
          steps.push({
            op: "fill",
            locs,
            value: String(p.value ?? ""),
            ...(x.optional || p.optional ? { optional: true } : {}),
          });
        }
      } else if (s.name === "keystand.mint") {
        const locs = need(p.selectors, "mint", p.textRe ?? x.textRe);
        if (locs) {
          steps.push({
            op: "mint",
            locs,
            ...(p.capturePrompt ? { capturePrompt: true } : {}),
            ...(p.pick !== undefined ? { pick: p.pick } : {}),
            ...(p.textRe ? { textRe: p.textRe } : {}),
          });
        }
      } else if (s.name === "keystand.readKey") {
        steps.push({
          op: "readKey",
          prefix: p.prefix ?? null,
          locs: toLocs(p.selectors),
          from: p.from === "response" ? "response" : "dom",
          ...(p.urlPrefix ? { urlPrefix: p.urlPrefix } : {}),
          ...(p.reveal ? { reveal: p.reveal } : {}),
          ...(p.existing ? { existing: true } : {}),
        });
      } else if (s.name === "keystand.checkPerms") {
        steps.push({ op: "checkPerms" });
      } else if (s.name === "keystand.gmailCode") {
        steps.push({
          op: "gmailCode",
          ...(p.from ? { from: String(p.from) } : {}),
          ...(p.since ? { since: Number(p.since) } : {}),
          ...(p.want ? { want: String(p.want) } : {}),
        });
      } else if (s.name === "keystand.select") {
        const locs = need(p.selectors, "select", p.textRe);
        if (locs) {
          steps.push({
            op: "select",
            locs,
            option: labelList(p.option),
            ...(p.pick !== undefined ? { pick: p.pick } : {}),
          });
        }
      } else bad(String(s.name));
    } else bad(String(s.type));
  }
  // a two-part key (keyParts): declared wrongly, or with a readKey that takes the key some other way than from the
  // dialog the create click opened, the plan is refused before anything runs (never run as a one-value recipe)
  let idPart: IdPartRead | undefined;
  if (hasKeyParts(r)) {
    const rk = steps.filter((x) => x.op === "readKey") as Extract<PwStep, { op: "readKey" }>[];
    const why = keyPartsShapeProblem(r) ??
      (rk.length !== 1
        ? "keyParts: needs exactly one readKey step"
        : rk[0].existing || rk[0].from === "response" || rk[0].reveal?.scope === "row"
        ? "keyParts: the readKey step must read the new key from the page after the create click"
        : null);
    if (why) unsupported.push({ i: Math.max(0, steps.findIndex((x) => x.op === "readKey")), what: why });
    else {
      const { envVar: _, ...read } = keyPartsOf(r)!.id;
      idPart = read;
    }
  }
  return {
    site: r.site,
    domains: r.domains,
    startUrl: r.startUrl,
    ...(idPart ? { idPart } : {}),
    ...(r.keysPage ? { keysPage: r.keysPage } : {}),
    loginPatterns: r.loginPatterns ?? [],
    ...rowFindOf((r as any).revoke),
    ...((r as any).regenerating === true && (r as any).oneKey === true && (r as any).regenerate
      ? {
        regenerateLabels: [...labelList((r as any).regenerate.button), ...labelList((r as any).regenerate.confirm)]
          .map((x) => x.replace(/\s+/g, " ").trim().toLowerCase()),
      }
      : {}),
    ...(typeof (r as any).regenerate?.nativeConfirm === "string" && (r as any).oneKey === true &&
        (r as any).regenerating === true
      ? { nativeConfirm: (r as any).regenerate.nativeConfirm }
      : {}),
    permsAllowed: ((r as any).permsAllowed as string[] | undefined) ?? [],
    perms: ((r as any).perms as string[] | undefined) ?? [],
    ...checkVarsOf((r as any).check?.vars),
    steps,
    unsupported,
  };
}

function checkVarsOf(v: any): Pick<PwPlan, "checkVars"> {
  if (!v || typeof v !== "object") return {};
  const out: NonNullable<PwPlan["checkVars"]> = {};
  for (const [n, d] of Object.entries(v as Record<string, any>)) {
    const match = typeof d?.match === "string" && d.match ? d.match : undefined;
    if (d?.from === "page" && typeof d.near === "string" && d.near) {
      out[n] = { from: "page", near: d.near, ...(match ? { match } : {}) };
    } else if (d?.from === "url" && match) out[n] = { from: "url", match };
  }
  return Object.keys(out).length ? { checkVars: out } : {};
}

function rowFindOf(v: any): Pick<PwPlan, "rowFind"> {
  const b = Array.isArray(v?.rowButton) && v.rowButton.length === 1 ? v.rowButton[0] : v?.rowButton;
  const button = typeof b === "string" && b ? b : null;
  const selector = typeof v?.rowButtonSelector === "string" && v.rowButtonSelector ? v.rowButtonSelector : null;
  return button || selector ? { rowFind: { button, selector } } : {};
}

// ---- the same plan as Playwright source ----
const q = (s: string) => JSON.stringify(s);
const ROLES = ["button", "link", "tab", "option", "menuitem", "checkbox", "textbox", "combobox", "switch", "radio"];

export function locExpr(l: Loc, page = "page"): string {
  switch (l.kind) {
    case "role":
      return `${page}.getByRole(${q(l.role)}, { name: ${q(l.name)} })`;
    case "name":
      return `byName(${page}, ${q(l.name)})`;
    case "text":
      return `${page}.getByText(${q(l.text)})`;
    case "xpath":
      return `${page}.locator(${q("xpath=" + l.xpath)})`;
    case "css":
      return `${page}.locator(${q(l.css)})`;
    case "textRe":
      return `${page}.getByText(new RegExp(${q(l.re)}, "i"))`;
    case "chain": {
      let root = page;
      for (const h of l.hosts) {
        root = /(^|[^a-z])i?frame([^a-z]|$)/i.test(h) ? `${root}.frameLocator(${q(h)})` : `${root}.locator(${q(h)})`;
      }
      return locExpr(l.leaf, root);
    }
  }
}

/** A readable Playwright script for one recipe. `{label}` in values becomes the LABEL constant. */
export function toScript(plan: PwPlan): string {
  const L: string[] = [];
  const first = (locs: Loc[]) => locs.map((l) => `  ${locExpr(l)}`).join(",\n");
  L.push(
    `// ${plan.site}: generated from the Keystand v2 recipe. The create button is located, not clicked, unless MINT=1.`,
  );
  L.push(`import { chromium } from "playwright";`);
  L.push(`const LABEL = process.env.LABEL ?? "keystand-test-" + Math.random().toString(36).slice(2, 6);`);
  L.push(`// pick the first of several alternative locators that shows a visible element`);
  L.push(`async function find(page, alts) {`);
  L.push(`  for (let t = 0; t < 32; t++) {`);
  L.push(
    `    for (const a of alts) { const n = await a.count(); for (let i = 0; i < Math.min(n, 5); i++) if (await a.nth(i).isVisible()) return a.nth(i); }`,
  );
  L.push(`    await new Promise((r) => setTimeout(r, 250));`);
  L.push(`  }`);
  L.push(`  throw new Error("element not found");`);
  L.push(`}`);
  L.push(`// aria/<name> with no role: a control whose aria-label or accessible name matches`);
  L.push(`const ROLES = ${JSON.stringify(ROLES)};`);
  L.push(
    `const byName = (page, name) => ROLES.reduce((l, r) => l.or(page.getByRole(r, { name })), page.locator(\`[aria-label=\${JSON.stringify(name)}]\`));`,
  );
  L.push(`const browser = await chromium.launch({ channel: "chrome" });`);
  L.push(`const page = await (await browser.newContext()).newPage();`);
  L.push(`await page.goto(${q(plan.startUrl)});`);
  for (const [i, s] of plan.steps.entries()) {
    L.push(`// step ${i}: ${s.op}`);
    switch (s.op) {
      case "goto":
        L.push(`await page.goto(${q(s.url)});`);
        break;
      case "click":
        L.push(`await (await find(page, [\n${first(s.locs)}\n])).${s.dbl ? "dblclick" : "click"}();`);
        if (s.expect) L.push(`await page.locator(${q(s.expect)}).first().waitFor({ timeout: 4000 }).catch(() => {});`);
        break;
      case "hover":
        L.push(`await (await find(page, [\n${first(s.locs)}\n])).hover();`);
        break;
      case "fill":
        L.push(`await (await find(page, [\n${first(s.locs)}\n])).fill(${q(s.value)}.replace("{label}", LABEL));`);
        break;
      case "press":
        L.push(`await page.keyboard.${s.down ? "down" : "up"}(${q(s.key)});`);
        break;
      case "scroll":
        L.push(`await page.mouse.wheel(${s.x}, ${s.y});`);
        break;
      case "waitFor":
        L.push(`await (await find(page, [\n${first(s.locs)}\n]));`);
        break;
      case "select":
        L.push(`await (await find(page, [\n${first(s.locs)}\n])).selectOption({ label: ${q(s.option[0] ?? "")} });`);
        break;
      case "viewport":
        L.push(`await page.setViewportSize({ width: ${s.width}, height: ${s.height} });`);
        break;
      case "mint":
        L.push(`const mint = await find(page, [\n${first(s.locs)}\n]);`);
        L.push(
          `if (process.env.MINT !== "1") { console.log("canary: create button located, not clicked"); await browser.close(); process.exit(0); }`,
        );
        L.push(`await mint.click();`);
        break;
      case "readKey":
        L.push(
          `// readKey: take the one new string that starts with ${
            q(s.prefix ?? "")
          } (Keystand's runner does this in src/playwright/run.ts)`,
        );
        break;
      case "unsupported":
        L.push(`throw new Error(${q("unsupported step: " + s.what)});`);
        break;
    }
  }
  L.push(`await browser.close();`);
  return L.join("\n") + "\n";
}
