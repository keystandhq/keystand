// Recipe types, formats v1 and v2 (docs/keystand-v2-plan.md §2, schema/recipe*.schema.json).
import { FORMAT_V2, isFormatV2 } from "./names.ts";
export { FORMAT_V2 };

export type Label = string | string[];
export type Pick = "first" | "last" | number;

export interface Check {
  url: string;
  header?: string;
  value?: string;
  method?: "GET" | "POST";
  body?: string;
  note?: string;
}

export interface Revoke {
  rowButton?: Label | null;
  rowButtonSelector?: string;
  rowText?: string;
  menuItem?: Label | null;
  confirmButton?: Label | null;
  nativeConfirm?: string | null;
  /** engine 12: "page" = the row's own link opens a page with one confirm button (confirmButton), no menu or dialog */
  mode?: "page";
  /** engine 12: anchored regex a short block of the confirm page must match in full (mode page) */
  confirmPageText?: string;
  /** engine 14 (Playwright only): the control in OUR row that opens the key's own page or panel (a link, View, the name) */
  rowOpen?: HopTarget;
  /** engine 14 (Playwright only): 1 to 4 single clicks made there in order; the last one confirms */
  after?: { click: string | HopTarget }[];
  /** engine 15 (Playwright only): the site finishes the delete only after an emailed confirmation (email_confirm.ts) */
  emailConfirm?: {
    from: string;
    kind: "link" | "code";
    subjectRe?: string | null;
    since?: "press";
    button?: string | null;
    note?: string;
  } | null;
  note?: string;
}
export type HopTarget = { text: string } | { textRe: string } | { selector: string };

/** engine 12: how a one-key site's key is made for a rotation (the old one is revoked first) */
/** engine 14: a one-key site whose only way to change the key is a Regenerate button (no delete, no name field).
 * `keystand rotate` presses it once (the mint click); the old key dies by the site's own rule. */
export interface Regenerate {
  url?: string;
  /** the Regenerate button (when `confirm` is set this only opens the dialog) */
  button: Label;
  /** the confirm button in the dialog the button opens: the one mint click */
  confirm?: Label;
  /** a native confirm()'s text, answered OK only for this exact text on the mint click */
  nativeConfirm?: string;
  /** the one element that holds the new key (else the page is read as a create run reads it) */
  keySelector?: string;
  note?: string;
}

export interface Create {
  url: string;
  nameSelector?: string;
  submit: Label;
  keySelector?: string;
  note?: string;
}

/** Everything but the steps: identical in v1 and v2. */
export interface RecipeMeta {
  site: string;
  domains: string[];
  envVar: string;
  envAliases?: string[];
  perms?: string[];
  apiMint?: "cloudflare";
  startUrl: string;
  keysPage?: string;
  loginPatterns?: string[];
  loginCookie?: string;
  reauthPatterns?: string[];
  /** docs/agent-sign-in.md: SSO providers to try and the sender of an emailed sign-in code (engine: extension/signin.js) */
  signIn?: { sso?: ("github" | "google" | "microsoft")[]; emailCode?: { from: string; since?: number }; note?: string };
  expiry?: { days: number; note?: string };
  check?: Check;
  revoke?: Revoke | null;
  /** engine 12: one active key per account; rotate revokes the old key, then creates the new one (create) */
  oneKey?: true;
  create?: Create;
  /** engine 14: one key per account, changed only by a Regenerate button; `keystand rotate` presses it, revoke refuses */
  regenerate?: Regenerate;
  /** the helper makes the key's label fit a form that takes only lowercase letters, digits and underscore */
  labelFormat?: "snake";
  account?: { page?: string; url?: string; field?: string; note?: string } | null;
  learnedBy: "agent" | "human" | "maintainer";
  learnedAt?: string;
  verified: {
    level: "docs-only" | "canary" | "minted" | "key" | "start-to-revoke" | "lifecycle";
    at?: string;
    notes?: string;
  };
  docs?: string[];
  note?: string;
}

// ---------- v1 ----------
export type StepV1 =
  | {
    action: "click";
    text?: Label | null;
    textRe?: string;
    selector?: string | null;
    pick?: Pick;
    expect?: string;
    mints?: true;
    note?: string;
  }
  | { action: "fill"; selector: string; value: string; note?: string }
  | { action: "select"; selector: string; option?: Label; pick?: Pick; note?: string }
  | { action: "goto"; url: string; note?: string }
  | {
    action: "readKey";
    prefix?: string | null;
    selector?: string | null;
    from?: "dom" | "response";
    urlPrefix?: string;
    note?: string;
  };

export interface RecipeV1 extends RecipeMeta {
  steps: StepV1[];
}

// ---------- v2 (Chrome DevTools Recorder steps + keystand custom steps; old keyrack.* names: ./names.ts) ----------
/** One alternative: a selector string, or a chain of them (shadow DOM / frames), as Recorder exports them. */
export type SelectorAlt = string | string[];

export interface Extras {
  note?: string;
  pick?: Pick;
  textRe?: string;
  expect?: string;
}

interface Base {
  target?: string;
  frame?: number[];
  timeout?: number;
  assertedEvents?: unknown[];
  keystand?: Extras;
  /** the extras field before the 2026-12-06 rename (read, never written) */
  keyrack?: Extras;
}

export type StdStepV2 =
  | (Base & { type: "navigate"; url: string })
  | (Base & {
    type: "click" | "doubleClick";
    selectors: SelectorAlt[];
    offsetX?: number;
    offsetY?: number;
    button?: string;
    deviceType?: string;
    duration?: number;
  })
  | (Base & { type: "hover"; selectors: SelectorAlt[] })
  | (Base & { type: "change"; selectors: SelectorAlt[]; value: string })
  | (Base & { type: "keyDown" | "keyUp"; key: string })
  | (Base & { type: "scroll"; selectors?: SelectorAlt[]; x?: number; y?: number })
  | (Base & { type: "waitForElement"; selectors: SelectorAlt[]; operator?: string; count?: number; visible?: boolean })
  | (Base & {
    type: "setViewport";
    width?: number;
    height?: number;
    deviceScaleFactor?: number;
    isMobile?: boolean;
    hasTouch?: boolean;
    isLandscape?: boolean;
  });

export interface MintParams extends Extras {
  selectors: SelectorAlt[];
}
export interface ReadKeyParams {
  prefix?: string | null;
  selectors?: SelectorAlt[];
  from?: "dom" | "response";
  urlPrefix?: string;
  note?: string;
}
export interface FillParams {
  selectors: SelectorAlt[];
  value: string;
  note?: string;
}
export interface SelectParams {
  selectors: SelectorAlt[];
  option?: Label;
  pick?: Pick;
  note?: string;
}

export type CustomStepV2 =
  | { type: "customStep"; name: "keystand.mint"; parameters: MintParams; target?: string; timeout?: number }
  | { type: "customStep"; name: "keystand.readKey"; parameters: ReadKeyParams; target?: string; timeout?: number }
  | { type: "customStep"; name: "keystand.fill"; parameters: FillParams; target?: string; timeout?: number }
  | { type: "customStep"; name: "keystand.select"; parameters: SelectParams; target?: string; timeout?: number };

export type StepV2 = StdStepV2 | CustomStepV2;

export interface RecipeV2 extends RecipeMeta {
  format: typeof FORMAT_V2 | "keyrack.recipe/2";
  title?: string;
  steps: StepV2[];
}

export type Recipe = RecipeV1 | RecipeV2;

export function isV2(r: unknown): r is RecipeV2 {
  return !!r && typeof r === "object" && isFormatV2((r as { format?: unknown }).format);
}
