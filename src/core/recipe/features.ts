// Which engine a recipe needs. One table, one derivation: the feed stamp (tools/feed_publish.ts),
// the job gate (helper/sitekeys.ts jobMinEngine) and the dryrun listing (cli/dryrun.ts minEngineOf)
// all read the same answer, so a gated field can never ship to an extension that would silently
// drop it (the readKey.reveal lesson: an older engine dropped the field and captured the site's
// masked display as a real key). Pure Deno: this module is never bundled into the extension — the
// extension only ever compares one number (recipe minEngine <= its ENGINE).
//
// Rows carry a `path` (dotted field path, `[]` = any array element) wherever the gate is
// "field present", so tests can prove completeness (every lint-known field is either gated here
// or on the UNGATED list) instead of trusting a hand-maintained list in three files. The
// predicates are the source of truth and are transcribed verbatim from the old feed.ts table —
// including its key-presence (`in`) vs truthy distinctions — so behavior for existing recipes is
// unchanged (parity-tested over every repo recipe).
import { DATE_PLUS_RE_G } from "../patterns.ts";
import { isObj, type Obj, pyStr, truthy } from "./lint_v1.ts";
import { isV2 } from "./types.ts";
import { openViaIsList } from "./open_via.ts";

const steps = (r: Obj): Obj[] => (Array.isArray(r.steps) ? r.steps.filter(isObj) : []);
const revoke = (r: Obj): Obj => (isObj(r.revoke) ? r.revoke : {});
const check = (r: Obj): Obj => (isObj(r.check) ? r.check : {});

export interface FeatureRow {
  /** The engine that first understood this field; an older extension mis-runs it. */
  engine: number;
  /** Human name (the ENGINE_FEATURES label; shown in engine errors). */
  name: string;
  /** Dotted paths of the fields this row gates (content-gated fields listed too). Docs/tests only. */
  paths: string[];
  test: (r: Obj) => boolean;
}

/** The engine that reads a key shorter than the generic shape when the job's keyRegex is strict (see the last row). */
export const SHORT_KEY_ENGINE = 11;
/** The engine that runs a revoke whose row control is a link to a confirm page (revoke.mode "page"). */
export const PAGE_REVOKE_ENGINE = 12;
/** The engine that skips a first-time setup step (step.optional) whose control isn't on the page. */
export const OPTIONAL_STEP_ENGINE = 13;

/** The engine that knows a revoke which confirms or proves itself another way (expire, goneStatus, inlineConfirm,
 * overlayConfirm). The Playwright runner implements them; the extension at this engine refuses such a job unstarted. */
export const REVOKE_PROOF_ENGINE = 14;

/** The engine that knows `revoke.emailConfirm` (decided 2026-12-19): the delete is finished by an emailed link or code,
 * read by the Playwright runner. An older engine would press the delete and then call the still-listed row a failure. */
export const REVOKE_EMAIL_ENGINE = 15;

/** The engine that knows `revoke.method: "auto"` (decided 2026-12-19): the recipe names no control, the Playwright runner
 * reads our row and picks the delete itself. An older engine would look for a row button the recipe does not name. */
export const REVOKE_AUTO_ENGINE = 15;

/** The engine that knows a key made of two parts (keyParts: an id and a secret, docs/two-part-keys.md). An older
 * helper or extension would run such a recipe as a one-value recipe: read one of the two strings, or neither, after the
 * create click. Gated in ENGINE_FEATURES since ENGINE 15: an installed copy that is older never takes such a recipe. */
export const TWO_PART_ENGINE = 15;

/** The engine that reads `revoke.openVia` as a list of up to 3 links pressed in order (Rollbar, Qdrant: the key list is
 * two clicks from the only address that loads). Engine 15 hands the list to getByText and never reaches the list. Gated in
 * ENGINE_FEATURES since ENGINE 16. */
export const OPEN_VIA_LIST_ENGINE = 16;

/** The engine that knows `revoke.panel` (a multi-page revoke whose rowOpen opens a panel for our key in the list or
 * beside it: the later clicks and the "is this about our key" check are read inside that panel alone). */
export const REVOKE_PANEL_ENGINE = 16;

/** The Keystand EXTENSION engine that runs `revoke.goneStatus` (engine 14) and `revoke.openVia`, one link or a list (engine
 * 16), as the Playwright runner does (docs/extension-parity.md). No recipe field gates at 17 (the Playwright runner and the
 * feed stamps keep 14 and 16): the helper alone raises the need of a revoke job it sends to an extension (an engine-16
 * extension refuses goneStatus by name and never read openVia, not even the one-link form). */
export const EXT_REVOKE_PARITY_ENGINE = 17;

/** The extension engine that runs the confirm layers: `revoke.inlineConfirm`, `overlayConfirm` and `expire` (engine 14
 * recipe fields), with the Playwright runner's in-page checks (src/core/revoke_page.ts). */
export const EXT_CONFIRM_LAYERS_ENGINE = 18;

/** The extension engine that runs a revoke through several pages or a panel: `revoke.rowOpen` + `after` (engine 14) and
 * `revoke.panel` (engine 16), with the Playwright runner's reading, page checks and panel finder (src/core/revoke_hops.ts);
 * and `revoke.method: "auto"` (engine 15), with its picks and in-page readers (src/core/revoke_auto_pick.ts,
 * src/core/row_controls_page.ts). */
export const EXT_MULTI_PAGE_ENGINE = 19;

/** The extension engine that runs `revoke.emailConfirm` (engine 15 recipe field; decided 2026-12-19, store listing
 * approved 2026-12-21) with the get side's strict Gmail row rules, and reads the list-response proof (net-hook.js, no
 * recipe field: an older extension proves by the list alone). */
export const EXT_EMAIL_CONFIRM_ENGINE = 21;

/** Per revoke field, the extension engine that first runs it (the Playwright runner runs them from their feature rows). */
export const EXT_REVOKE_FIELDS: [string, number][] = [
  ["goneStatus", EXT_REVOKE_PARITY_ENGINE],
  ["openVia", EXT_REVOKE_PARITY_ENGINE],
  ["inlineConfirm", EXT_CONFIRM_LAYERS_ENGINE],
  ["overlayConfirm", EXT_CONFIRM_LAYERS_ENGINE],
  ["expire", EXT_CONFIRM_LAYERS_ENGINE],
  ["rowOpen", EXT_MULTI_PAGE_ENGINE],
  ["after", EXT_MULTI_PAGE_ENGINE],
  ["panel", EXT_MULTI_PAGE_ENGINE],
  ["method", EXT_MULTI_PAGE_ENGINE],
  ["emailConfirm", EXT_EMAIL_CONFIRM_ENGINE],
];

/** The extension engine a revoke needs for the fields only newer extensions run (0: none of them). */
export function extRevokeNeed(revoke: unknown): number {
  const rv = isObj(revoke) ? revoke : {};
  const has = (k: string) => rv[k] !== undefined && rv[k] !== null && rv[k] !== false;
  return Math.max(0, ...EXT_REVOKE_FIELDS.filter(([k]) => has(k)).map(([, n]) => n));
}

/** The Keystand EXTENSION engine that runs the get side the Playwright runner already ran (docs/extension-parity.md): a
 * two-part key (`keyParts`, recipe engine 15), a regenerate-only site's rotation (`regenerate`, a `create` run marked
 * `regenerating`, recipe engine 14) and `check.vars` (read in the page after the mint). No recipe field gates at 20 (the
 * feed stamps are unchanged): the helper alone raises the need of a get job it sends to an extension, so an older one is
 * told "needs Keystand engine 20" instead of reading one part of two, refusing the rotation or leaving the check's vars
 * unread. Engine 19 is the revoke side's (rowOpen + after, panel, method auto: EXT_MULTI_PAGE_ENGINE). */
export const EXT_GET_PARITY_ENGINE = 20;

/** Per get-side recipe field, the extension engine that first runs it. */
export const EXT_GET_FIELDS: [string, number][] = [
  ["keyParts", EXT_GET_PARITY_ENGINE],
  ["regenerating", EXT_GET_PARITY_ENGINE],
  ["check.vars", EXT_GET_PARITY_ENGINE],
];

/** The extension engine a get job for this (rendered, possibly create-run) recipe needs for the fields only newer
 * extensions run (0: none of them). */
export function extGetNeed(recipe: unknown): number {
  const r = isObj(recipe) ? recipe : {};
  const at = (path: string): unknown =>
    path.split(".").reduce<unknown>((o, k) => (isObj(o) ? (o as Obj)[k] : undefined), r);
  const has = (path: string) => {
    const v = at(path);
    return v !== undefined && v !== null && v !== false;
  };
  return Math.max(0, ...EXT_GET_FIELDS.filter(([k]) => has(k)).map(([, n]) => n));
}

/** ENGINE_FEATURES in keystand-py: which engine a v1 recipe needs. Behavior-identical to the old feed.ts table. */
export const ENGINE_FEATURES: FeatureRow[] = [
  {
    engine: 2,
    name: "domains guard",
    paths: ["domains"],
    test: (r) => truthy(r.domains),
  },
  {
    engine: 2,
    name: "revoke.menuItem",
    paths: ["revoke.menuItem"],
    test: (r) => truthy(revoke(r).menuItem),
  },
  {
    engine: 2,
    name: "revoke.confirmButton",
    paths: ["revoke.confirmButton"],
    test: (r) => truthy(revoke(r).confirmButton),
  },
  {
    engine: 2,
    name: "check.method/body",
    paths: ["check.method", "check.body"],
    test: (r) => ("method" in check(r) ? check(r).method : "GET") !== "GET" || "body" in check(r),
  },
  {
    engine: 3,
    name: "readKey.from response",
    paths: ["steps[].readKey.from"],
    test: (r) => steps(r).some((s) => s.from === "response"),
  },
  {
    engine: 3,
    name: "label lists / textRe",
    paths: ["steps[].text", "steps[].textRe", "revoke.rowButton", "revoke.menuItem", "revoke.confirmButton"],
    test: (r) =>
      steps(r).some((s) => Array.isArray(s.text) || "textRe" in s) ||
      ["rowButton", "menuItem", "confirmButton"].some((k) => Array.isArray(revoke(r)[k])),
  },
  {
    engine: 3,
    name: "pick",
    paths: ["steps[].pick"],
    test: (r) => steps(r).some((s) => "pick" in s),
  },
  {
    engine: 3,
    name: "click.expect",
    paths: ["steps[].expect"],
    test: (r) => steps(r).some((s) => "expect" in s),
  },
  {
    engine: 3,
    name: "select action",
    paths: [], // gate is on the action value ("select"); the action field itself is core
    test: (r) => steps(r).some((s) => s.action === "select"),
  },
  {
    engine: 3,
    name: "{date+N}",
    paths: ["steps[].value"], // gate is on the value matching the {date+N} pattern
    test: (r) => steps(r).some((s) => new RegExp(DATE_PLUS_RE_G.source).test(pyStr(truthy(s.value) ? s.value : ""))),
  },
  {
    engine: 4,
    name: "revoke.rowButtonSelector",
    paths: ["revoke.rowButtonSelector"],
    test: (r) => revoke(r).rowButtonSelector !== undefined && revoke(r).rowButtonSelector !== null,
  },
  {
    engine: 4,
    name: "revoke.rowText",
    paths: ["revoke.rowText"],
    test: (r) => revoke(r).rowText !== undefined && revoke(r).rowText !== null,
  },
  {
    // Engine 7: typed confirmations and the reveal click (an older engine would ignore them and fail later).
    engine: 7,
    name: "revoke.confirmType",
    paths: ["revoke.confirmType"],
    test: (r) => revoke(r).confirmType !== undefined && revoke(r).confirmType !== null,
  },
  {
    // Engine 8: permission checkboxes from `get --perm` (gated on the recipe field too: v2 steps are flattened).
    engine: 8,
    name: "checkPerms",
    paths: ["permsAllowed"],
    test: (r) => "permsAllowed" in r || steps(r).some((s) => s.action === "checkPerms"),
  },
  {
    // Engine 9: readKey.reveal (dialog or row-scoped) is handled; engine 8 silently drops it. v1 field or v2 parameter.
    engine: 9,
    name: "readKey.reveal",
    paths: ["steps[].readKey.reveal", "steps[].reveal"],
    test: (r) => steps(r).some((s) => "reveal" in s || (isObj(s.parameters) && "reveal" in s.parameters)),
  },
  {
    // Engine 9 (was missing from the old table): a native JS confirm() is answered via CDP
    // (Page.handleJavaScriptDialog); an older engine ignores the field and the revoke stalls
    // at the dialog. Same silent-drop class as readKey.reveal.
    engine: 9,
    name: "revoke.nativeConfirm",
    paths: ["revoke.nativeConfirm"],
    test: (r) => truthy(revoke(r).nativeConfirm),
  },
  {
    // Engine 9: form-encoded check bodies (token-exchange endpoints); an older engine sends
    // JSON and the check fails opaquely. Helper-side today, gated anyway to keep the stamp honest.
    engine: 9,
    name: "check.bodyType",
    paths: ["check.bodyType"],
    test: (r) => "bodyType" in check(r),
  },
  {
    // Engine 9: literal extra check headers (e.g. X-Runway-Version); an older engine drops them.
    engine: 9,
    name: "check.headers",
    paths: ["check.headers"],
    test: (r) => "headers" in check(r),
  },
  {
    // Engine 10: the mint click's copy-fallback window.prompt text is the key (Comet). Engine 9 has the native-prompt
    // guard too, but it cancels that prompt and stops the run. v1 field or v2 parameter.
    engine: 10,
    name: "click.capturePrompt",
    paths: ["steps[].capturePrompt"],
    test: (r) => steps(r).some((s) => "capturePrompt" in s || (isObj(s.parameters) && "capturePrompt" in s.parameters)),
  },
  {
    // Engine 10: readKey.existing reads a site's one existing key, which engine 9 hides behind the before-mint
    // baseline (and would then fail "no key appeared"). v1 field or v2 parameter.
    engine: 10,
    name: "readKey.existing",
    paths: ["steps[].readKey.existing", "steps[].existing"],
    test: (r) => steps(r).some((s) => "existing" in s || (isObj(s.parameters) && "existing" in s.parameters)),
  },
  {
    // Engine 11: a key shorter than the generic 24+ shape (MapTiler: 20 base62) is read and accepted when the job's
    // keyRegex (the site's patterns/<site>.json regex, or its brief's) is strict: anchored, bounded, 16+ characters
    // (injection.ts shortKeyRegexMin). Engine 10 refuses such a key after the run ("not key-shaped"). Not a recipe
    // field: the helper gates the JOB on it (phase4 jobNeed), so this row never matches a recipe on its own.
    engine: SHORT_KEY_ENGINE,
    name: "short keys (strict keyRegex)",
    paths: [],
    test: () => false,
  },
  {
    // Engine 12: revoke.mode "page": the row's control is a link to a page with one confirm button. Engine 11 would
    // look for a row BUTTON, ignore the mode, and fail (or click the wrong control); confirmPageText is read only there.
    engine: PAGE_REVOKE_ENGINE,
    name: "revoke.mode page",
    paths: ["revoke.mode", "revoke.confirmPageText"],
    test: (r) =>
      revoke(r).mode !== undefined && revoke(r).mode !== null || revoke(r).confirmPageText !== undefined &&
        revoke(r).confirmPageText !== null,
  },
  {
    // Engine 12 (helper-side data, gated so the stamp stays honest): a one-key site that rotates by revoking first, then
    // creating (recipe.oneKey + recipe.create). Its revoke is always page mode or an older mode; the create flow's steps
    // are ordinary, but only an engine that also records a one-key row (existing run) lets the rotation pin the old key.
    engine: PAGE_REVOKE_ENGINE,
    name: "oneKey / create",
    paths: ["oneKey", "create"],
    test: (r) => "oneKey" in r || "create" in r,
  },
  {
    // Engine 14: a regenerate-only one-key site (recipe.regenerate). Rotation presses its button once; the Playwright
    // runner implements it, the extension path refuses such a rotation unstarted (the helper says so).
    engine: REVOKE_PROOF_ENGINE,
    name: "oneKey / regenerate",
    paths: ["regenerate"],
    test: (r) => "regenerate" in r,
  },
  {
    // Engine 13: a first-time setup step (a new account's "create an organization" page) that runs when its control is
    // on the page and is skipped when it isn't. Engine 12 would fail the step on an account that has already done it.
    engine: OPTIONAL_STEP_ENGINE,
    name: "step.optional",
    paths: ["steps[].optional"],
    test: (r) => steps(r).some((s) => "optional" in s),
  },
  {
    // Engine 14: a site with no delete, only an expiry. Engine 13 would press the row's control and the confirm as if
    // they deleted the key, and look for the row to go.
    engine: REVOKE_PROOF_ENGINE,
    name: "revoke.expire",
    paths: ["revoke.expire"],
    test: (r) => revoke(r).expire !== undefined && revoke(r).expire !== null,
  },
  {
    // Engine 14: a revoke through several pages (the row's View, the key's own page, Edit, Delete, a confirm). Engine 13
    // finds no row button and refuses; the extension refuses it by name. The Playwright runner alone implements it.
    engine: REVOKE_PROOF_ENGINE,
    name: "revoke.rowOpen / after",
    paths: ["revoke.rowOpen", "revoke.after"],
    test: (r) => truthy(revoke(r).rowOpen) || truthy(revoke(r).after),
  },
  {
    // Engine 14: the site keeps a revoked key's row. Engine 13 takes any row saying "revoked", "inactive" or "disabled"
    // anywhere in its text as proof, and knows nothing of having to see OUR row ended. The Keystand extension runs it from
    // its engine 17 (EXT_REVOKE_PARITY_ENGINE).
    engine: REVOKE_PROOF_ENGINE,
    name: "revoke.goneStatus",
    paths: ["revoke.goneStatus"],
    test: (r) => revoke(r).goneStatus !== undefined && revoke(r).goneStatus !== null,
  },
  {
    // Engine 14: the confirm is drawn in the key's row, not in a dialog. Engine 13 presses the row's control and then
    // looks for a dialog.
    engine: REVOKE_PROOF_ENGINE,
    name: "revoke.inlineConfirm",
    paths: ["revoke.inlineConfirm"],
    test: (r) => truthy(revoke(r).inlineConfirm),
  },
  {
    // Engine 14: Deepgram's confirm, an overlay with no dialog role. Its rules live in the Playwright runner alone.
    engine: REVOKE_PROOF_ENGINE,
    name: "revoke.overlayConfirm",
    paths: ["revoke.overlayConfirm"],
    test: (r) => revoke(r).overlayConfirm !== undefined && revoke(r).overlayConfirm !== null,
  },
  {
    // Engine 15: the site finishes the delete only after an emailed confirmation. Engine 14 presses the delete, sees the
    // row still listed and reports a failed revoke. The Playwright runner alone implements it; the helper refuses the
    // extension path by name before any job.
    engine: REVOKE_EMAIL_ENGINE,
    name: "revoke.emailConfirm",
    paths: ["revoke.emailConfirm"],
    test: (r) => revoke(r).emailConfirm !== undefined && revoke(r).emailConfirm !== null,
  },
  {
    // Engine 15: the recipe names no delete control (method auto). Engine 14 finds no row button and refuses. The
    // Playwright runner alone implements it; the helper answers needs_human for the extension path before any job.
    engine: REVOKE_AUTO_ENGINE,
    name: "revoke.method",
    paths: ["revoke.method", "revoke.words", "revoke.verify", "revoke.recorded"],
    test: (r) => revoke(r).method !== undefined && revoke(r).method !== null,
  },
  {
    // Engine 15: a key that is an id and a secret. An engine that does not know keyParts reads the page for ONE new
    // key-like string after the create click, finds two (or takes the wrong one), and leaves a key nobody stored.
    engine: TWO_PART_ENGINE,
    name: "keyParts (a two-part key)",
    paths: ["keyParts"],
    test: (r) => r.keyParts !== undefined && r.keyParts !== null,
  },
  {
    // Engine 16: revoke.openVia as a list (up to 3 links pressed in order). Engine 15 passes the array to getByText,
    // presses nothing and refuses with the list not loaded. The plain string form stays ungated (every engine reads it).
    // The Keystand extension presses it from its engine 17 (EXT_REVOKE_PARITY_ENGINE, gated by the helper per job).
    engine: OPEN_VIA_LIST_ENGINE,
    name: "revoke.openVia list",
    paths: [],
    test: (r) => openViaIsList(revoke(r).openVia),
  },
  {
    // Engine 16: the multi-page revoke's rowOpen opens a panel (inside the list, under our row, or beside the list) and
    // the `after` clicks are looked for, and the page judged, only inside that panel (Instatus, GoldRush). Engine 15
    // ignores the field, reads the whole page, sees the other keys' names beside the panel and refuses after the one
    // rowOpen press. The Playwright runner alone implements it; the helper refuses the extension path before any job.
    engine: REVOKE_PANEL_ENGINE,
    name: "revoke.panel",
    paths: ["revoke.panel"],
    test: (r) => revoke(r).panel !== undefined && revoke(r).panel !== null && revoke(r).panel !== false,
  },
];

/** Features of the engine after the served one (`ENGINE` in src/core/resolve.ts): built and tested, not yet shipped.
 * Empty now: ENGINE is 16 and every engine 16 row lives in ENGINE_FEATURES. A feature for engine 17 goes here and
 * gates exactly like the rows above (the feed skips it and `publishGate` refuses it until ENGINE is raised); at the
 * release that raises ENGINE, move its rows into ENGINE_FEATURES and its paths off UNGATED. */
export const NEXT_ENGINE_FEATURES: FeatureRow[] = [];

export function recipeMinEngine(r: Obj): number {
  const rows = [...ENGINE_FEATURES, ...NEXT_ENGINE_FEATURES];
  return Math.max(1, ...rows.filter((row) => row.test(r ?? {})).map((row) => row.engine));
}

/**
 * The engine a job needs, v1 or v2 recipe. v2 recipes are checked on their parameters (v2 step
 * fields live in `parameters`, exactly like helper/sitekeys.ts did); this never goes through
 * v2ToV1, which returns null for non-invertible recipes and would silently floor the answer at 6.
 */
export function minEngineFor(recipe: unknown): number {
  const r = (recipe ?? {}) as Obj;
  if (isV2(r)) {
    const flat: Obj = {
      ...r,
      steps: (Array.isArray(r.steps) ? r.steps : []).map((s: unknown) => {
        const so = (s ?? {}) as Obj;
        // a plain v2 step's own keystand fields (step.optional rides there on a click or change) count too
        const x = isObj(so.keystand) ? so.keystand : isObj(so.keyrack) ? so.keyrack : {};
        return { ...(x as Obj), ...((isObj(so.parameters) ? so.parameters : {}) as Obj) };
      }),
    };
    return Math.max(6, recipeMinEngine(flat));
  }
  return recipeMinEngine(r);
}

/**
 * The publishing gate: the engine a v1 recipe needs must not exceed the extension we actually
 * ship. Throws when a gate lands above the cap (a missing ENGINE_FEATURES row or a forgotten
 * ENGINE bump); returns the recipe's min engine for stamping.
 */
export function publishGate(r: Obj, cap: number): number {
  const need = recipeMinEngine(r);
  if (need > cap) {
    throw new Error(`recipe '${r.site}' needs engine ${need} but the extension cap is ${cap}`);
  }
  return need;
}

/**
 * Lint-known fields that are deliberately NOT engine-gated: every engine version that can parse
 * the recipe shape understands them (or the recipe refuses on another gate first). The
 * completeness test in tests/deno/features_test.ts checks: lint-known field ⊆ gated paths ∪ UNGATED.
 */
export const UNGATED: string[] = [
  // Playwright runner only; an engine that does not know it opens keysPage, finds no row and refuses the revoke
  // the helper answers a revoke with this sentence before any job exists: no engine runs it
  "revoke.unsupported",
  // one-slot revoke (Playwright only; on since 1.1.5): the helper hands it to the finder only
  // after the stored key answers its baked check 2xx, and drops whatever the recipe put there otherwise. An engine that
  // doesn't know it finds no row by name, id or mask and refuses or asks, as without the field: nothing is mis-run
  "revoke.slot",
  // read by the helper's proof check only (since 1.1.8): it asks the check again for that many seconds. An engine that
  // doesn't know it asks for 26 s and calls a key that still answers 2xx a failure, as before: nothing is mis-run
  "revoke.checkLag",
  // read by the Playwright runner at the mint and filled into the check by the helper; an extension is given the URL,
  // value and headers already resolved, so no engine reads it
  "check.vars",
  // documentation only (how a recording saw the key work): no engine and no check reads it
  "check.hint",
  // read by the helper's check only (its host is on CHECK_HOSTS); an engine that doesn't know it counts the 2xx as
  // valid, which is how every client answered before the field, so nothing is mis-run
  "check.rejectedIf",
  "revoke.openVia",
  "revoke.listSelector",
  // v1 step fields every engine reads (action itself is core; a value gate may still apply)
  "steps[].action",
  "steps[].note",
  "steps[].mints",
  "steps[].selector",
  "steps[].option",
  "steps[].url",
  "steps[].prefix",
  "steps[].urlPrefix",
  "steps[].since",
  "steps[].u",
  "steps[].want",
  "steps[].timeout",
  "steps[].hosts",
  "steps[].scope",
  "steps[].from",
  "steps[].keystand",
  "steps[].keyrack",
  // v2 step envelope + driver fields (v2 format itself already gates at engine 6)
  "steps[].type",
  "steps[].target",
  "steps[].frame",
  "steps[].assertedEvents",
  "steps[].selectors",
  "steps[].offsetX",
  "steps[].offsetY",
  "steps[].button",
  "steps[].deviceType",
  "steps[].duration",
  "steps[].key",
  "steps[].x",
  "steps[].y",
  "steps[].operator",
  "steps[].count",
  "steps[].visible",
  "steps[].width",
  "steps[].height",
  "steps[].deviceScaleFactor",
  "steps[].isMobile",
  "steps[].hasTouch",
  "steps[].isLandscape",
  "steps[].name",
  "steps[].parameters",
  // readKey.reveal sub-fields (the reveal field itself gates; these describe the reveal click)
  "steps[].readKey.reveal.text",
  "steps[].readKey.reveal.selector",
  "steps[].readKey.reveal.scope",
  // check / revoke / signIn / account / verified / expiry fields that never gate
  "check.url",
  "check.header",
  "check.value",
  "check.note",
  "revoke.note",
  "signIn.sso",
  "signIn.emailCode",
  "signIn.note",
  "signIn.from",
  "signIn.since",
  "account.page",
  "account.url",
  "account.field",
  "account.note",
  "verified.level",
  "verified.at",
  "verified.notes",
  "expiry.days",
  "expiry.note",
  // top-level fields (steps/revoke/check/… containers are enumerated above; apiSteps runs in the
  // helper itself (apimint), so it gates on the CLI version, not the extension engine)
  "site",
  "envVar",
  "envAliases",
  "startUrl",
  "keysPage",
  "loginPatterns",
  "steps",
  "revoke",
  "check",
  "account",
  "learnedBy",
  "learnedAt",
  "verified",
  "docs",
  "note",
  "loginCookie",
  "reauthPatterns",
  "expiry",
  "perms",
  "labelFormat", // helper-side: the label is made before the job is sent
  "apiMint",
  "emailVerify",
  "emailVerify.method",
  "emailVerify.from",
  "emailVerify.note",
  "signIn",
  "kind",
  "apiSteps",
  "format",
  "title",
];
