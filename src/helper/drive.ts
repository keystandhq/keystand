// The rest of the drive surface on keystand's helper (8798), session-bound like open/snapshot/click/fill: what the
// Python build's legacy drive commands did, with the hardened shape (docs/cli.md):
//
//   click <ref> --mint   the create-key click: asks the human in the Keystand popup first, and the extension takes
//                        the "before" picture (every key-like string on the page) right before it clicks
//   readkey              the key that appeared AFTER that mint click (compared with the before picture, not with
//                        the page as it was before the latest drive click), delivered to the stores here; the agent
//                        gets only the env var name, a hint and where it went. Needs a --mint click first.
//   rowclick <id> <text> a button inside exactly one key row (the site's key id); delete/revoke-like text asks the
//                        human in the popup first; the extension refuses ambiguity (listKeyRows click)
//   openlink <text>      navigate the session tab to a link's own URL, only if that URL is on the session's domains
//                        (never a sensitive or sign-in-only host)
//   tabs | closetabs [hosts] | tidytabs   only tabs on the session's domains; the work tab is never closed
//   clear                forget the page's run state
//   reload               (not session-bound) the paired extension reloads itself
//
// No response here ever carries a key value (noKeys on everything that came from a page).
import { resolveRecipe } from "../core/resolve.ts";
import { ledgerFor } from "../core/db.ts";
import * as labels from "../core/labels.ts";
import { ConfigError } from "../core/config.ts";
import { keyRe, pyMatch, SITE_RE } from "../core/patterns.ts";
import { keyRegexOf } from "../learn/hooks.ts";
import type { Obj } from "../core/recipe/lint_v1.ts";
import { InvalidIdent, Secret, StoreError, valid } from "./stores/base.ts";
import { Project } from "./flow.ts";
import { gatedApprove, noKeys, sessionProfile } from "./phase3.ts";
import { closeFlow, flowFor } from "./phase4.ts";
import { CREATOR_NOTE, CREATOR_VAR, isCreatorRequest } from "./apimint/cloudflare.ts";
import type { Helper, Session } from "./server.ts";
import * as fs from "../core/fs.ts";
import { isAbsolute, join } from "../core/path.ts";
import { loginOnlyHost, sensitiveHost } from "../core/sensitive.ts";

type Res = [number, Obj];

/** Labels whose click deletes or rotates something (the extension's DESTRUCTIVE). */
export const DESTRUCTIVE =
  /\b(delete|revoke|remove|destroy|disable|deactivate|rotate|regenerate|roll|trash|archive|discard)\b|\b(?<!never\s)(?<!no\s)expire\b|i understand/i;
/** Labels whose click can give another app access to the user's account. An agent clicks one only after the human
 *  approves it in the popup. */
export const GRANT =
  /^\s*(authori[sz]e|grant|approve|install|allow)\b|^.{0,40}\b(authori[sz]e|grant access|allow access)\s*$/i;
export const EXTRA_DRIVE = ["clear", "rowclick", "openlink", "readkey", "tabs", "closetabs", "tidytabs"];

const HOST_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const onDomains = (host: string, domains: string[]) => domains.some((d) => host === d || host.endsWith("." + d));

/** Whole identity-provider / platform domains a learning session may never claim as a site's own (their sign-in
 * pages are reached only as the site's redirect, where `keystand signin` acts). */
const PLATFORM_ROOTS = [
  "google.com",
  "github.com",
  "microsoft.com",
  "microsoftonline.com",
  "live.com",
  "apple.com",
  "icloud.com",
  "okta.com",
  "auth0.com",
  "googleusercontent.com",
  "gstatic.com",
  "cloudflare.com",
  "amazonaws.com",
];

/**
 * `session start <site> --domains a.com,b.com`: the domains a learning session for a site Keystand doesn't know acts
 * on (they stay in the session; nothing is written to the registry). Hostnames only, at most 8; never a sensitive
 * host (mail, banking ...), a provider sign-in host, a whole platform domain, a bare public suffix or an IP. Returns
 * the cleaned list, or why not.
 */
export function sessionDomains(given: unknown): string[] | string {
  const raw = Array.isArray(given) ? given : typeof given === "string" ? given.split(",") : null;
  if (!raw) return "--domains: a comma-separated list of hostnames (example.com,api.example.com)";
  const out: string[] = [];
  for (const x of raw) {
    const d = String(x).trim().toLowerCase().replace(/\.$/, "");
    if (!d) continue;
    if (d.length > 253 || !HOST_RE.test(d)) {
      return `--domains: ${d.slice(0, 60)} is not a hostname (no scheme, path or port)`;
    }
    if (/^[0-9.]+$/.test(d)) return `--domains: ${d} is an IP address; name the site's hostname`;
    if (/^(com?|net|org|gov|edu|ac|ne|or|go)\.[a-z]{2}$/.test(d)) {
      return `--domains: ${d} is a public suffix, not a site`;
    }
    if (PLATFORM_ROOTS.includes(d)) return `--domains: ${d} is a whole platform's domain, not one site's`;
    if (loginOnlyHost(`https://${d}/`)) {
      return `--domains: ${d} is a provider sign-in host (reached as a redirect only)`;
    }
    if (sensitiveHost(`https://${d}/`)) {
      return `--domains: ${d} is a sensitive site (mail, calendar, banking, passwords)`;
    }
    if (!out.includes(d)) out.push(d);
  }
  if (!out.length) return "--domains: name at least one hostname";
  if (out.length > 8) return "--domains: at most 8 hostnames";
  return out;
}

async function briefRegex(h: Helper, site: string): Promise<string | null> {
  for (const dir of [join(h.o.home, "briefs"), ...(h.o.repo ? [join(h.o.repo, "briefs")] : [])]) {
    try {
      const f = join(dir, `${site}.json`);
      if (await fs.exists(f)) return keyRegexOf(JSON.parse(await fs.readText(f)));
    } catch { /* no brief: no regex */ }
  }
  return null;
}

/** Checks and job args for the extra drive commands, before the job goes to the extension. [status, body] to refuse,
 * else the args to add. */
export async function driveExtraPre(h: Helper, s: Session, cmd: string, b: Obj, args: Obj): Promise<Res | null> {
  if (s.learn && ["rowclick", "readkey"].includes(cmd)) {
    return [409, {
      error: `${cmd} isn't part of learning (learn mint reads the key; nothing is deleted while learning)`,
    }];
  }
  if (cmd === "rowclick") {
    const id = b.siteKeyId, text = b.text;
    if (typeof id !== "string" || !id || id.length > 200 || keyRe("").test(id)) {
      return [400, { error: "rowclick <site key id> <button text>: the row's own id (from keystand rows)" }];
    }
    if (typeof text !== "string" || !text.trim() || text.length > 80) {
      return [400, { error: "rowclick needs the button text" }];
    }
    args.siteKeyId = id;
    args.text = text;
    // the key's name on the site: lets an id the row shows only as text (listKeyRows textIds) pin it, never alone
    if (b.name != null) {
      const nm = b.name;
      if (typeof nm !== "string" || !nm.trim() || nm.length > 80 || keyRe("").test(nm)) {
        return [400, { error: "rowclick --name: the key's name as the row shows it (at most 80 characters)" }];
      }
      args.name = nm;
    }
    if (b.confirm != null) {
      // --confirm answers a native confirm(): whole words of at least 3 characters, never a bare ok/yes/true (security
      // review 2026-12-21 M4: "--confirm e" answered "Delete this key?"), and a rowclick that answers one always asks
      const c = typeof b.confirm === "string" ? b.confirm.trim() : "";
      if (c.length < 3 || c.length > 80 || /^(ok|okay|yes|y|true|confirm)$/i.test(c)) {
        return [400, {
          error: "rowclick --confirm: the words the site's confirm popup says (3 to 80 characters, not ok/yes)",
        }];
      }
      args.autoConfirm = c;
    }
    if (DESTRUCTIVE.test(text) || b.confirm != null) { // a revoke the human didn't make
      // delete_click_approval (docs/settings.md) may stand in for the popup click; the row is still found by its own
      // id and the button must be the only match in it
      const ok = await gatedApprove(h, {
        kind: "drive-rowclick",
        site: s.site,
        title: `Click "${text.slice(0, 60)}" in the ${s.site} key row ${id.slice(0, 40)}`,
        detail: "An agent is driving this site. This click can delete or change a key; approve only if you meant it.",
      }, {
        setting: "delete_click_approval",
        trusted: (m) => m === "trusted",
        profile: sessionProfile(s, b),
        cwd: s.cwd ?? (typeof b.cwd === "string" && isAbsolute(b.cwd) ? b.cwd : null),
        hostile: !!s.hostile,
      });
      if (!ok.ok) return [403, { error: `rowclick not approved: ${ok.why}`, approved: false }];
    }
  }
  if (cmd === "openlink") {
    if (typeof b.text !== "string" || !b.text.trim() || b.text.length > 120) {
      return [400, { error: "openlink <link text>" }];
    }
    args.text = b.text;
  }
  if (cmd === "closetabs") {
    const hosts = (Array.isArray(b.hosts) ? b.hosts : s.domains).map((x: unknown) => String(x).toLowerCase().trim());
    const bad = hosts.filter((x: string) => !HOST_RE.test(x) || !onDomains(x, s.domains));
    if (bad.length || !hosts.length) {
      return [403, { error: `closetabs: only hosts on ${s.site}'s domains (${s.domains.join(", ")})` }];
    }
    args.hosts = hosts;
  }
  if (cmd === "readkey") {
    if (!s.mintAt) {
      return [409, {
        error: "readkey takes only a key that appeared after the create click: click it with " +
          "`keystand click <ref> --mint` first (the human approves it in the Keystand popup)",
      }];
    }
    const prefix = typeof b.prefix === "string" ? b.prefix : "";
    if (prefix && (prefix.length > 32 || !/^[A-Za-z0-9_.\-]+$/.test(prefix))) {
      return [400, { error: "--prefix: the few fixed characters keys start with (like gsk_)" }];
    }
    args.prefix = prefix;
    args.keyRegex = await briefRegex(h, s.site);
  }
  return null;
}

/** `click <ref> --mint`: mint_approval decides (docs/settings.md): popup = the human approves the create click in the
 * popup; terminal = the CLI asked a person at its TTY (terminal_yes); trusted = no question, recorded in the key's
 * history at readkey. The job then carries mint: {prefix}. */
export async function mintClickPre(h: Helper, s: Session, b: Obj, args: Obj): Promise<Res | null> {
  if (s.learn) return [409, { error: "while learning, the create click is `keystand learn mint <ref>`" }];
  const taken = await nameTaken(h, s);
  if (taken) return taken;
  const name = s.snap?.refs?.[String(b.ref)]?.name ?? "?";
  const ok = await gatedApprove(h, {
    kind: "drive-mint",
    site: s.site,
    title: (s.hostile ? "WARNING: a page in this session hid instructions to an AI agent. " : "") +
      `Create a ${s.site} key: click "${String(name).slice(0, 80)}" on ${s.domains[0]}`,
    detail:
      "An agent is driving this site. The new key goes to your stores (keystand readkey); the agent never sees it.",
  }, {
    setting: "mint_approval",
    trusted: (m) => m === "trusted",
    profile: sessionProfile(s, b),
    cwd: s.cwd ?? (typeof b.cwd === "string" && isAbsolute(b.cwd) ? b.cwd : null),
    hostile: !!s.hostile,
    terminalYes: b.terminal_yes === true,
  });
  if (!ok.ok) {
    return [403, {
      error: `mint click not approved: ${ok.why}`,
      approved: false,
      ...(ok.terminal ? { kind: "needs-terminal" } : {}),
    }];
  }
  args.mint = {
    prefix: typeof b.prefix === "string" ? b.prefix : "",
    // the site's exact key shape (patterns/<site>.json): drive readkey needs it for keys under the
    // generic scan minimum (e.g. maptiler's 20 chars)
    ...(typeof b.keyRegex === "string" && b.keyRegex && b.keyRegex.length <= 200 ? { keyRegex: b.keyRegex } : {}),
  };
  s.mintApproval = ok.by ?? null; // readkey records "mint approved by setting (trusted)" in the key's history
  return null;
}

/** Before the create click: the session's {label} is the new key's name, and no two keys on a site may share one (a
 * second key from the same session would). */
async function nameTaken(h: Helper, s: Session): Promise<Res | null> {
  if (!s.label) return null;
  const lg = ledgerFor(h.o.home);
  let known: Obj[];
  try {
    known = await lg.load();
  } finally {
    (lg as { close?: () => void }).close?.();
  }
  const [recipe] = await resolveRecipe(s.site, { ...h.o.places, warn: () => {} });
  const clash = labels.nameClash(known, s.site, s.label, labels.nameAlone(recipe));
  if (!clash) return null;
  const free = labels.suggestLabel(known, s.site, s.label, recipe);
  return [409, {
    error: `a ${s.site} key may already be named ${s.label}; nothing was made. ${free} is free: ` +
      `keystand session end, then keystand session start ${s.site} --label ${free}`,
    kind: "label-taken",
  }];
}

/** readkey's answer: the key goes to the stores (never back to the caller). */
export async function deliverReadKey(h: Helper, s: Session, b: Obj, r: Obj): Promise<Res> {
  const key = typeof r.key === "string" ? r.key.trim() : "";
  delete r.key;
  if (!key) return [502, { error: "No new key found on the page" }];
  const site = pyMatch(SITE_RE, s.site) ? s.site : "unknown";
  // no --label: the session's own {label}, the name its fill steps typed on the site, so the ledger and the site's row
  // agree (a revoke checks that the confirm dialog names our key; a drive-made key with no label never passed it)
  const label = typeof b.label === "string" && b.label
    ? b.label
    : typeof s.label === "string" && s.label
    ? s.label
    : null;
  const creator = isCreatorRequest(site, typeof b.label === "string" && b.label ? b.label : null);
  const [recipe] = await resolveRecipe(site, { ...h.o.places, warn: () => {} });
  const varName = creator
    ? CREATOR_VAR
    : typeof b.var === "string" && b.var
    ? b.var
    : recipe?.envVar || `${site.toUpperCase().replaceAll("-", "_")}_API_KEY`;
  if (!valid("var", varName)) return [400, { error: `variable name ${varName} isn't allowed; pass --var NAME` }];
  const env = typeof b.env === "string" && isAbsolute(b.env) ? b.env : null;
  const fwd: Obj = {};
  for (const [k, v] of Object.entries(b.fwd_env ?? {})) if (typeof v === "string") fwd[k] = v;
  let fl;
  try {
    fl = await flowFor(h.o.home, { forwarded: fwd, fetchFn: h.o.fetchFn, places: h.o.places });
  } catch (x) {
    if (x instanceof ConfigError) return [400, { error: `~/.keystand/config.json: ${x.message}` }];
    throw x;
  }
  try {
    const proj = await Project.at(fl.cfg, { envFile: env });
    const to = typeof b.to === "string" && b.to ? b.to : null;
    const pl = await fl.plan(site, to, proj);
    if (pl.targets.some(([n]) => n === "env") && !env) return [400, { error: "env store needs a .env path (--env)" }];
    const res = await fl.recordNew(site, new Secret(key), pl, proj, varName, {
      label,
      prefix: typeof b.prefix === "string" ? b.prefix : "",
      account: typeof r.account === "string" ? r.account : null,
      profile: typeof r.profile === "string" ? r.profile : null,
      source: "drive",
    });
    if (creator) res.notes = [...(res.notes ?? []), CREATOR_NOTE];
    if (s.mintApproval && res.key_id) { // docs/settings.md: the setting that approved the create click
      await fl.addEvent(res.key_id, "mint approved by setting", `(${s.mintApproval})`).catch(() => {});
      res.approval = `mint approved by setting (${s.mintApproval})`;
    }
    if (res.key_id && Array.isArray(s.signinEvents) && s.signinEvents.length) {
      const { history: signinHistory } = await import("../core/signin.ts");
      for (const [kind, det] of signinHistory(s.signinEvents, site, s.domains ?? [])) {
        await fl.addEvent(res.key_id, kind, det).catch(() => {});
      }
    }
    s.mintAt = undefined; // one mint click, one key
    s.mintApproval = null;
    s.signinEvents = undefined; // they belong to this key's history, not the next one's
    return [200, { ok: ["ok", "partial"].includes(res.status), result: res }];
  } catch (x) {
    if (x instanceof ConfigError || x instanceof InvalidIdent || x instanceof StoreError) {
      return [400, { error: (x as Error).message }];
    }
    throw x;
  } finally {
    closeFlow(fl);
  }
}

/** POST /reload: the paired extension reloads itself (after code changes). */
export async function reloadRoute(h: Helper, b: Obj): Promise<Res> {
  const rt = await h.route(typeof b.profile === "string" ? b.profile : null, null);
  if (rt.error) return [409, { error: rt.error, kind: rt.kind, profiles: rt.candidates }];
  if (!rt.target) return [409, { error: "no paired Keystand extension is connected" }];
  // over the keepalive socket when there is one: it reaches the extension even while its job loop is busy or stuck
  // (a reload sent as a job waits behind that job). Without a socket, as a job like any other.
  if (h.sendToExtension(rt.target, { t: "reload" })) return [200, { reloading: true, via: "socket" }];
  const r = await h.dispatch("reload", {}, { profile: rt.target, seconds: 20 });
  return r.error ? [r.timeout ? 504 : 502, { error: r.error }] : [200, noKeys(r.data ?? { reloading: true })];
}

/** POST /extension/unstick: cancel a stuck or running job in the profile's extension; reload it if it stays busy. */
export async function unstickRoute(h: Helper, b: Obj): Promise<Res> {
  const rt = await h.route(typeof b.profile === "string" ? b.profile : null, null);
  if (rt.error) return [409, { error: rt.error, kind: rt.kind, profiles: rt.candidates }];
  if (!rt.target) return [409, { error: "no paired Keystand extension is connected" }];
  const r = await h.unstick(rt.target, b.force === true);
  return [r.action === "failed" ? 502 : 200, r];
}
