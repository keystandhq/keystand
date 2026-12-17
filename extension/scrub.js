// Sharing helpers for the popup: the recipe scrubber (same rules and test fixtures as
// scrubRecipe() in src/core/scrub.ts) and prefilled GitHub issue links. Nothing is sent
// anywhere until the user submits the issue themselves. Loaded by popup.html; Node tests
// load it with require().

const ISSUES_REPO = "keystandhq/keystand"; // keep in step with ISSUES_REPO in src/cli/port.ts
const SHARE_URL_LIMIT = 7000; // longer prefilled links get cut off; fall back to the clipboard

const SCRUB_EMAIL_RE = /[A-Za-z0-9_.+-]+@[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)+/g;
const SCRUB_UUID_RE = /[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g;
const SCRUB_KEY_RE = /(?:dp\.(?:pt|st)\.|snx_proj_)[A-Za-z0-9_.\-]{22,}[A-Za-z0-9_\-]|(?=[A-Za-z0-9_\-.]*\d)(?=[A-Za-z0-9_\-.]*[A-Za-z])[A-Za-z0-9](?:[A-Za-z0-9_\-]|\.(?=[A-Za-z0-9_\-]{8})){23,}/g;
const SCRUB_DIGITS_RE = /[0-9]{8,}/g;
const SCRUB_PLACEHOLDER_RE = /\{[A-Za-z_]+\}/g;
const SHARE_KEYS = ["site", "domains", "envVar", "startUrl", "keysPage", "loginPatterns", "steps", "check", "revoke",
  "account", "learnedBy", "learnedAt", "verified", "loginCookie", "reauthPatterns", "expiry"];
const SHARE_STEP_KEYS = {
  click: ["action", "text", "textRe", "selector", "pick", "expect", "mints"],
  fill: ["action", "selector", "value"],
  select: ["action", "selector", "option", "pick"],
  goto: ["action", "url"],
  readKey: ["action", "prefix", "selector", "from", "urlPrefix"],
};
const SHARE_SUB_KEYS = {
  check: ["url", "header", "value", "method", "body"],
  revoke: ["rowButton", "rowButtonSelector", "rowText", "menuItem", "confirmButton", "nativeConfirm"],
  expiry: ["days"],
  account: ["page", "url", "field"],
};

const pick = (o, keys) => Object.fromEntries(Object.entries(o).filter(([k]) => keys.includes(k)));
const safeLiteral = (v) => {
  const s = v.replace(SCRUB_PLACEHOLDER_RE, "");
  return s.length <= 64 && !s.includes("@") && !s.includes("://") && !new RegExp(SCRUB_KEY_RE.source).test(s);
};
const scrubStr = (s) => s.replace(SCRUB_EMAIL_RE, "[email]").replace(SCRUB_UUID_RE, "[id]")
  .replace(SCRUB_KEY_RE, "[key]").replace(SCRUB_DIGITS_RE, "[digits]");
function scrubDeep(x) {
  if (typeof x === "string") return scrubStr(x);
  if (Array.isArray(x)) return x.map(scrubDeep);
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, scrubDeep(v)]));
  return x;
}

// A copy of a recipe that is safe to share: known fields only, no free text, no recorder
// leftovers, unsafe fill values replaced by {label}, emails/keys/ids masked.
function scrubRecipe(r) {
  r = r && typeof r === "object" ? r : {};
  const out = {};
  for (const k of SHARE_KEYS) {
    if (!(k in r)) continue;
    let v = r[k];
    if (k === "steps") {
      v = (Array.isArray(v) ? v : []).filter((s) => s && typeof s === "object" && SHARE_STEP_KEYS[s.action]).map((s) => {
        const t = pick(s, SHARE_STEP_KEYS[s.action]);
        if (t.action === "fill" && !(typeof t.value === "string" && safeLiteral(t.value))) t.value = "{label}";
        return t;
      });
    } else if (SHARE_SUB_KEYS[k] && v && typeof v === "object") {
      v = pick(v, SHARE_SUB_KEYS[k]);
      if (k === "account" && !Object.keys(v).length) continue;
    } else if (k === "verified" && v && typeof v === "object") {
      v = Object.fromEntries(Object.entries(pick(v, ["level", "at"])).map(([kk, vv]) => [kk, kk === "at" ? String(vv).slice(0, 10) : vv]));
    } else if (k === "learnedAt") {
      v = String(v).slice(0, 10);
    }
    out[k] = v;
  }
  if (!("learnedBy" in out)) out.learnedBy = "human";
  return scrubDeep(out);
}

function issueUrl(template, title, fields = {}) {
  const q = new URLSearchParams({ template, title });
  for (const [k, v] of Object.entries(fields)) if (v != null) q.set(k, String(v));
  return `https://github.com/${ISSUES_REPO}/issues/new?${q}`;
}

// {url, fits}: a prefilled recipe-submission issue; without the JSON when it would be too long.
function submitUrl(site, scrubbed) {
  const url = issueUrl("recipe-submission.yml", `[recipe] ${site}`, { site, recipe: JSON.stringify(scrubbed, null, 2) });
  return url.length <= SHARE_URL_LIMIT ? { url, fits: true } : { url: issueUrl("recipe-submission.yml", `[recipe] ${site}`, { site }), fits: false };
}

// A prefilled "broken recipe" issue: identifiers only, never page URLs, buttons, emails or keys.
function reportUrl(site, meta, info, env) {
  meta = meta || {}; info = info || {}; env = env || {};
  return issueUrl("broken-recipe.yml", `[broken] ${site}`, {
    site, version: meta.version, hash: meta.hash, source: meta.source,
    step: info.step, action: info.action, kind: info.kind,
    engine: env.engine, extension: env.extension, chrome: env.chrome,
  });
}

const requestUrl = () => issueUrl("request-site.yml", "[request] ");

if (typeof module !== "undefined") {
  module.exports = { ISSUES_REPO, scrubRecipe, issueUrl, submitUrl, reportUrl, requestUrl };
}
