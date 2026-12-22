import { readBrowser, usesBrowser } from "./browser.ts";
// keystand `profiles` (list, scan, set, unset) and `doctor`: ports of cmd_profiles* and cmd_doctor in the Python
// `keystand-py` (same keystand.profiles/1, keystand.profiles.scan/1 and keystand.doctor/1 JSON, same texts and exit codes;
// the helper is keystand's own on 8798). profiles.json is hand-written and authoritative: only `profiles set|unset`
// writes it, never a scan or a run. sites.json is learned (the helper writes it; this file only reads it).
// deno-lint-ignore-file no-explicit-any
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
import { env } from "../core/compat.ts";
import { codePointCompare, dumps } from "../core/pyjson.ts";
import { pyRepr } from "../core/pyrepr.ts";
import { pyMatch, SITE_RE } from "../core/patterns.ts";
import * as sites from "../core/siteprofiles.ts";
import { ConfigError } from "../core/config.ts";
import { ledgerFor } from "../core/db.ts";
import { ENGINE_NEXT as ENGINE } from "../helper/server.ts";
import { closeFlow, flowFor } from "../helper/phase4.ts";
import {
  type ConsentRow,
  EXT_VERSIONS,
  extRenewProfiles,
  readConsents,
  TERMINAL_PROFILE,
  TERMINAL_VERSIONS,
} from "../helper/consent.ts";
import { call, type Ctx, getBrowser, HelperDown, switchLine } from "./next.ts";
import * as screens from "./screens.ts";
import { wrap } from "./ui.ts";
import { storeStatuses } from "./phase4.ts";
import { STORES } from "../helper/stores/registry.ts";
import { storeLabel } from "../helper/stores/verified.ts";
import { userHome } from "../core/compat.ts";
import { isWindows } from "../core/platform.ts";
import { claudeFiles } from "./setup.ts";
import { chromeWays, devCopy, extUpdateHow, pairNext } from "./chromes.ts";
import { doctorUpdateLine } from "./update.ts";
import { localVersionReport } from "../helper/versions.ts";

type Obj = Record<string, any>;
type Flags = Record<string, string | true>;

/** The extension's `probe` job arrived with engine 5 (Python PROBE_ENGINE). */
export const PROBE_ENGINE = 5;

const str = (f: Flags, k: string) => (typeof f[k] === "string" ? f[k] as string : null);
const profileOpt = (f: Flags) => str(f, "--profile") ?? env("PROFILE") ?? null;

/** [{profile, lastPoll, doing, engine, ...}] from the helper, or null if it isn't running (Python live_profiles). */
export async function liveProfiles(c: Ctx, timeoutMs = 5000): Promise<Obj[] | null> {
  try {
    const [, live] = await call(c.home, "GET", "/profiles", undefined, timeoutMs);
    return Array.isArray(live) ? live : [];
  } catch (e) {
    if (e instanceof HelperDown || (e as Error).name === "TimeoutError") return null;
    throw e;
  }
}

async function readJson(path: string): Promise<unknown> {
  try {
    return JSON.parse(await fs.readText(path));
  } catch {
    return null;
  }
}

/** Python site_profiles(): profiles.json as written (anything unreadable is {}). */
async function manualProfiles(c: Ctx): Promise<Obj> {
  const m = await readJson(join(c.home, "profiles.json"));
  return m && typeof m === "object" && !Array.isArray(m) ? m as Obj : {};
}

async function sitesLoad(c: Ctx): Promise<sites.SitesDoc> {
  return sites.normalize(await readJson(join(c.home, "sites.json")));
}

/** keystand.profiles/1: the Chrome profiles Keystand knows, and which site each is signed in to. */
export async function profilesReport(c: Ctx, live: Obj[] | null): Promise<Obj> {
  const store = await sitesLoad(c), manual = await manualProfiles(c);
  const by = new Map<string, Obj>((live ?? []).map((x) => [x.profile as string, x]));
  const profs: Obj[] = [];
  for (const p of [...new Set([...Object.keys(store.profiles), ...by.keys()])].sort(codePointCompare)) {
    const x = by.get(p) ?? {}, k = store.profiles[p] ?? {};
    const d = x.doing;
    profs.push({
      profile: p,
      connected: by.has(p),
      lastPoll: x.lastPoll ?? null,
      engine: x.engine ?? null,
      doing: d ? { cmd: d.cmd ?? null, site: d.site ?? null } : null,
      // the helper's view (idle | busy | stuck, from the poll and the pulse): only when it reports one, so the JSON a
      // helper that is down or older gives is unchanged
      ...(x.state ? { state: x.state, busyFor: x.busyFor ?? null, pulseAge: x.pulseAge ?? null } : {}),
      firstSeen: k.firstSeen ?? null,
      lastSeen: k.lastSeen ?? null,
    });
  }
  const rows = sites.rowsFor(store, manual as sites.Manual).map((r) => ({
    ...r,
    ageSeconds: sites.ageSeconds(r.checkedAt),
  }));
  return {
    schema: "keystand.profiles/1",
    helper: live !== null ? "running" : "not running",
    profiles: profs,
    sites: rows,
  };
}

/** A table of per-site rows. `drop` leaves out the column the view is already about. */
function printSiteTable(c: Ctx, rows: Obj[], drop: "site" | "profile" | null = null) {
  if (!rows.length) return;
  if (c.ui) return screens.siteTable(c.ui, rows, drop).forEach((l) => c.out(l));
  const cols = ([["site", "SITE"], ["profile", "PROFILE"], ["account", "SITE ACCOUNT"], ["state", "STATE"]] as const)
    .filter(([k]) => k !== drop);
  const w: Obj = {};
  for (const [k, head] of cols) w[k] = Math.max(head.length, ...rows.map((r) => String(r[k] || "-").length));
  c.out(cols.map(([k, head]) => head.padEnd(w[k])).join("  ") + "  CHECKED      SOURCE");
  for (const r of rows) {
    // a `manual` row is the profile the user pinned for that site
    const src = r.source === "manual" ? "pinned" + (r.via ? ` (${r.via})` : "") : r.source;
    c.out(
      cols.map(([k]) => String(r[k] || "-").padEnd(w[k])).join("  ") +
        `  ${sites.ageText(r.ageSeconds).padEnd(11)}  ${src}`,
    );
  }
}

/** One line per profile: what it is, whether it is here, how many sites it is signed in to, and which are pinned to it. */
function printProfiles(c: Ctx, profs: Obj[], rows: Obj[]) {
  if (c.ui) return screens.profiles(c.ui, profs, rows, ENGINE, profileStateText).forEach((l) => c.out(l));
  const names = profs.map((x) => String(x.profile));
  const width = Math.max(0, ...names.map((n) => n.length));
  for (const x of profs) {
    const mine = rows.filter((r) => r.profile === x.profile);
    const signed = mine.filter((r) => r.state === "signed-in").length;
    const pinned = mine.filter((r) => r.source === "manual").map((r) => String(r.site));
    c.out(
      `${String(x.profile).padEnd(width)}  ${profileStateText(x).padEnd(20)}  ${String(signed).padStart(3)} site${
        signed === 1 ? " " : "s"
      } signed in` +
        (pinned.length ? `  pinned: ${pinned.join(", ")}` : "") +
        (x.state === "stuck" ? "  keystand unstick" : "") +
        (x.engine && x.engine < ENGINE ? `  old extension (engine ${x.engine}): keystand reload` : ""),
    );
  }
}

const ageText = (
  secs: number | null,
) => (secs == null ? "?" : secs < 120 ? `${secs} s` : `${Math.round(secs / 60)} min`);

/** The state column of `keystand profiles` for one profile's entry (idle, busy with how long, STUCK, not connected). */
export function profileStateText(x: Obj): string {
  const d = x.doing;
  const job = d ? `${d.cmd} ${d.site || ""}`.trim() : "";
  if (!x.connected) return "not connected";
  if (x.state === "stuck") {
    return `STUCK: ${job} (${ageText(x.busyFor)})`;
  }
  if (x.state === "busy" || d) return `busy: ${job}${x.busyFor != null ? ` (${ageText(x.busyFor)})` : ""}`;
  return `idle (polled ${x.lastPoll}s ago)`;
}

export async function cmdProfiles(c: Ctx, pos: string[], f: Flags): Promise<number> {
  const sub = pos[0];
  if (sub === "scan") return await scan(c, pos.slice(1), f);
  if (sub === "set") return await setProfile(c, pos.slice(1));
  if (sub === "unset") return await unsetProfile(c, pos.slice(1));
  const live = await liveProfiles(c, 3000);
  const rep = await profilesReport(c, live);
  // `profiles <email>` is one profile and its sites; `--site NAME` is one site across profiles.
  const site = str(f, "--site");
  const all: string[] = rep.profiles.map((x: Obj) => String(x.profile));
  const hits = sub ? sites.matchProfile(sub, all) : null;
  if (hits && hits.length !== 1) {
    c.err(`keystand: '${sub}' doesn't name one known Chrome profile (known: ${all.join(", ") || "none yet"})`);
    return 1;
  }
  const pick = hits?.[0] ?? null;
  const rows: Obj[] = rep.sites.filter((r: Obj) => (!pick || r.profile === pick) && (!site || r.site === site));
  if (f["--json"]) {
    const profs = pick ? rep.profiles.filter((x: Obj) => x.profile === pick) : rep.profiles;
    c.out(dumps({ ...rep, profiles: profs, sites: rows }, { indent: 2 }));
    return 0;
  }
  // at a terminal these notes wrap to it
  const say = (s: string) => {
    if (!c.ui) return c.out(s);
    if (s.startsWith("\n")) c.out();
    wrap(c.ui, s).forEach((l) => c.out(l));
  };
  if (live === null) say("(Keystand isn't running: keystand start; showing what was saved)");
  else if (!live.length) say("(no Chrome connected; to pair one: keystand pair playwright)");
  if (pick) {
    printProfiles(c, rep.profiles.filter((x: Obj) => x.profile === pick), rows);
    if (rows.length) {
      c.out();
      printSiteTable(c, rows, "profile");
    } else say(`\n(nothing recorded${site ? ` for ${site}` : ""} in this profile: keystand profiles scan)`);
    return 0;
  }
  if (site) {
    if (rows.length) printSiteTable(c, rows, "site");
    else say(`(nothing recorded for ${site}: keystand profiles scan ${site})`);
    return 0;
  }
  printProfiles(c, rep.profiles, rep.sites);
  if (rep.sites.length) {
    const b = c.ui ? "`" : ""; // at a terminal the backticks keep each command on one line
    say(
      `\nOne profile's sites: ${b}keystand profiles <email>${b}. One site across profiles: ${b}keystand profiles --site NAME${b}.`,
    );
  } else if (rep.profiles.length) say("\n(no site logins recorded yet: keystand profiles scan)");
  return 0;
}

async function scan(c: Ctx, wanted: string[], f: Flags): Promise<number> {
  const asJson = !!f["--json"];
  const live = await liveProfiles(c);
  if (live === null) {
    c.err("keystand: Keystand is not running. Start it with `keystand start`.");
    return 1;
  }
  const [, listed] = await call(c.home, "GET", "/recipes");
  const known: string[] = (listed ?? []).map((x: Obj) => x.site);
  const siteList = wanted.length ? [...new Set(wanted)] : known;
  const bad = siteList.filter((s) => !known.includes(s));
  if (bad.length) {
    c.err(`keystand: no recipe for ${bad.join(", ")} (keystand recipe list)`);
    return 1;
  }
  const want = profileOpt(f);
  let names = live.map((x) => x.profile as string);
  if (want) names = sites.matchProfile(want, names);
  if (!names.length) {
    c.err("keystand: no Chrome profile with Keystand is connected" + (want ? ` matching '${want}'` : ""));
    return 1;
  }
  const eng = new Map<string, number>(live.map((x) => [x.profile as string, x.engine || 1]));
  const results: Obj[] = [];
  let errors = 0;
  for (const prof of names) { // one profile at a time, one site at a time: never several tabs at once
    if ((eng.get(prof) ?? 1) < PROBE_ENGINE) {
      const msg = `extension engine ${
        eng.get(prof) ?? 1
      } can't scan (needs ${PROBE_ENGINE}): reload Keystand in that profile`;
      results.push({ profile: prof, site: null, state: null, error: msg });
      errors++;
      if (!asJson) c.err(`keystand: ${prof}: ${msg}`);
      continue;
    }
    for (const site of siteList) {
      if (!asJson) c.err(`keystand: scanning ${site} in ${prof}…`);
      const [code, r] = await call(c.home, "POST", "/request", { cmd: "probe", site, profile: prof }, 120_000);
      if (code !== 200) {
        errors++;
        results.push({ profile: prof, site, state: null, error: String((r ?? {}).error ?? code) });
        if (!asJson) c.err(`keystand:   failed: ${results[results.length - 1].error}`);
        continue;
      }
      const d = r.data;
      results.push({ profile: prof, site, state: d.state, account: d.account ?? null, why: d.why ?? null });
    }
  }
  if (asJson) c.out(dumps({ schema: "keystand.profiles.scan/1", results }, { indent: 2 }));
  else {
    const rep = await profilesReport(c, live);
    printSiteTable(c, rep.sites.filter((r: Obj) => siteList.includes(r.site) && names.includes(r.profile)));
    const unk = results.filter((r) => r.state === "unknown");
    if (unk.length) {
      c.out(
        `\n${unk.length} check(s) were inconclusive (state unknown): the site has no login cookie or account info in its ` +
          "recipe, or the page didn't settle in time.",
      );
    }
  }
  return results.length && errors === results.length ? 1 : 0;
}

async function saveManual(c: Ctx, m: Obj) {
  await fs.mkdirp(c.home, 0o700);
  await fs.writeText(join(c.home, "profiles.json"), dumps(m, { indent: 2 }) + "\n");
}

async function setProfile(c: Ctx, pos: string[]): Promise<number> {
  const [site, profile] = pos;
  if (!site || !profile) {
    c.err("usage: keystand profiles set <site> <profile>");
    return 2;
  }
  if (!pyMatch(SITE_RE, site)) {
    c.err(`keystand: bad site name ${pyRepr(site)}`);
    return 1;
  }
  const live = (await liveProfiles(c, 3000)) ?? [];
  const known = [...new Set([...Object.keys((await sitesLoad(c)).profiles), ...live.map((x) => x.profile as string)])]
    .sort(codePointCompare);
  const hits = sites.matchProfile(profile, known);
  if (hits.length !== 1) {
    c.err(
      `keystand: '${profile}' doesn't name one known Chrome profile (known: ${known.join(", ") || "none yet"})`,
    );
    return 1;
  }
  const m = await manualProfiles(c);
  m[site] = hits[0];
  await saveManual(c, m);
  c.out(`keystand: ${site} will use ${hits[0]} (saved in ${join(c.home, "profiles.json")}; a scan never changes it)`);
  return 0;
}

async function unsetProfile(c: Ctx, pos: string[]): Promise<number> {
  const [site, profile] = pos;
  if (!site) {
    c.err("usage: keystand profiles unset <site> [profile]");
    return 2;
  }
  const m = await manualProfiles(c);
  if (!(site in m)) {
    c.err(`keystand: no saved profile for ${site}`);
    return 1;
  }
  if (profile && !sites.matchProfile(profile, [m[site]]).length) {
    c.err(`keystand: ${site} is saved as ${m[site]}, not '${profile}'; nothing changed`);
    return 1;
  }
  const gone = m[site];
  delete m[site];
  await saveManual(c, m);
  c.out(`keystand: ${site} no longer pinned to ${gone}`);
  return 0;
}

// ---------------------------------------------------------------- doctor
/** A store's doctor line in everyday words. */
function storeText(cls: Obj, st: Obj, backup: boolean): string {
  const name = String(cls.title || cls.storeName);
  if (!st.ready) return `${name} isn't ready (${storeLabel(cls.storeName)}): ${st.detail}`;
  if (cls.storeName === "env") return `The .env file store is ready. ${screens.SAFETY}`;
  return `${name} is ready (${storeLabel(cls.storeName)})` +
    (backup ? ". It also keeps a backup copy of each key" : "");
}

/** What is waiting for `keystand sync`, and what goes without until it runs (nothing else retries it). */
function waitingText(entries: Obj[]): string {
  const items = entries.flatMap((e) => Array.isArray(e.pending) ? e.pending : []);
  const has = (op: string) => items.some((x: Obj) => (x?.op ?? "store") === op);
  const without = [
    has("store") && "a key is missing from a store you chose",
    has("delete") && "an old copy stays where it is",
    has("facts") && "notes about a key in a vault stay out of date",
  ].filter(Boolean).join(", and ");
  const n = items.length === 1 ? "1 save or deletion is" : `${items.length} saves or deletions are`;
  return `${n} still waiting. Keystand won't retry on its own: until ` +
    `\`keystand sync\` runs, ${without}`;
}
type Level = "ok" | "warn" | "fail";
/** The fourth part is what a person at a terminal reads instead (text, next); --json and pipes use the first three. */
export type Line = [Level, string, string | null, [string, string | null]?];

/** A get job runs at most 360 s (src/helper/phase4.ts); a pending row younger than this may be a mint in progress. */
export const MINTING_NOW_MS = 10 * 60 * 1000;

/** The doctor's ledger lines. Keys are counted without the pending rows (a pending row is written before every mint
 * and stays only when the run may have made a key: src/helper/flow.ts dropOrFlag), which get their own line naming
 * each site and the row id, so the human checks those keys pages only and `keystand forget`s a row whose page shows
 * no stray key. A row younger than MINTING_NOW_MS is a mint that may still be running: not "interrupted". */
export function ledgerLines(entries: Obj[], now = Date.now()): Line[] {
  const lines: Line[] = [];
  const pend = entries.reduce((n, e) => n + (Array.isArray(e.pending) ? e.pending.length : 0), 0);
  const rows = entries.filter((e) => e?.status === "pending");
  const keys = entries.length - rows.length;
  const age = (e: Obj) => now - (Date.parse(String(e.createdAt ?? "")) || 0);
  const running = rows.filter((e) => age(e) < MINTING_NOW_MS);
  const stale = rows.filter((e) => age(e) >= MINTING_NOW_MS);
  lines.push([
    pend ? "warn" : "ok",
    `ledger: ${keys} key${keys === 1 ? "" : "s"}, ${pend} pending deliveries/deletions`,
    pend ? "keystand sync" : null,
    pend
      ? [waitingText(entries), "run `keystand sync`"]
      : [`Keys on record: ${keys}. Nothing is waiting to be saved or deleted`, null],
  ]);
  if (running.length) {
    const s = [...new Set(running.map((e) => String(e.site)))].join(", ");
    lines.push([
      "ok",
      `being made now: ${s}`,
      null,
      [`A key is being made right now (${s})`, null],
    ]);
  }
  if (stale.length) {
    const which = stale.map((e) => `${e.site} (${String(e.createdAt ?? "?").slice(0, 10)}, ${e.id})`).join("; ");
    const one = stale.length === 1;
    lines.push([
      "warn",
      `${stale.length} interrupted mint${one ? "" : "s"}, stopped at or after the create step or at an unknown ` +
      `point: ${which}`,
      `check ${one ? "that site's" : "those sites'"} keys page for a key Keystand never stored; none there: ` +
      `keystand forget ${one ? stale[0].id : "<id>"}`,
      [
        `${one ? "A run" : `${stale.length} runs`} stopped where a key may already have been made: ${which}`,
        `look on ${one ? "that site's" : "each site's"} keys page; if there's no key from that day, ` +
        `\`keystand forget ${one ? stale[0].id : "<id>"}\``,
      ],
    ]);
  }
  return lines;
}

/** A person who paired the Playwright way is told about that, never about the Keystand extension, its codes or
 * `keystand reload`, unless a Keystand extension is paired too (`extPaired`): then both stay, each with its kind.
 * Text only: `--json` keeps every check. */
export async function forThisBrowser(home: string, lines: Line[], extPaired = 0): Promise<void> {
  if ((await usesBrowser(home)) !== "playwright" && !(extPaired && (await readBrowser(home)).playwright)) return;
  const theirs = extPaired
    ? /no Chrome is paired yet/
    : /extension (connected|is out of date)|no Keystand extension connected|no Chrome is paired yet|in .* is out of date|^Consent: agreed .*automation-/;
  const b = await readBrowser(home);
  const who = b.playwright?.account ?? "your Chrome";
  const kept = lines.filter((l) => !theirs.test(l[1]));
  lines.splice(0, lines.length, ...kept);
  const text = `Chrome is paired: Playwright Extension (${who}; not tested by doctor)`;
  lines.splice(1, 0, ["ok", text, null, [text, null]]);
}

/** One consent line (never one per record): the terminal's yes, else the Keystand extension's page, else what to run. */
export function consentLine(rows: ConsentRow[], pwPaired: boolean): Line {
  const term = rows.filter((r) => r.profile === TERMINAL_PROFILE && TERMINAL_VERSIONS.includes(r.version)).at(-1);
  const ext = rows.filter((r) => r.profile !== TERMINAL_PROFILE && EXT_VERSIONS.includes(r.version));
  // the Keystand extension agreed only to an older text (before automation-4, 2026-12-21): it does nothing until the
  // person agrees again on its setup page, so this comes first (unless only the Playwright way is used)
  const renew = extRenewProfiles(rows);
  if (renew.length && !pwPaired) {
    return [
      "warn",
      `Consent needs renewing on the Keystand extension's page (${renew.join(", ")}): its agreement changed ` +
      "(it now says Keystand reads a sign-in code or link from Gmail)",
      "click the Keystand icon in Chrome, Open setup, Allow automation",
      [
        "Keystand's agreement changed: agree again in Chrome",
        "click the Keystand icon, Open setup, Allow automation",
      ],
    ];
  }
  const also = ext.length
    ? `; also on the Keystand extension's page in ${[...new Set(ext.map((r) => r.profile))].join(", ")}`
    : "";
  if (term) {
    const via = term.answeredBy === "agent" ? ", answered by your agent with --yes" : "";
    const t = `Consent: agreed ${term.agreedAt.slice(0, 10)} in your terminal${via}${also}`;
    return ["ok", t, null, [`You allowed Keystand to use your Chrome on ${term.agreedAt.slice(0, 10)}`, null]];
  }
  if (ext.length && !pwPaired) {
    const last = ext[ext.length - 1];
    const t = `Consent: agreed ${last.agreedAt.slice(0, 10)} on the Keystand extension's page (${last.profile})`;
    return ["ok", t, null, [`You allowed Keystand to use your Chrome on ${last.agreedAt.slice(0, 10)}`, null]];
  }
  if (ext.length) {
    return [
      "warn",
      "Consent: given on the Keystand extension's page, but the Playwright way needs it in a terminal",
      "keystand consent",
      ["The Playwright way needs your yes in a terminal", "run `keystand consent`"],
    ];
  }
  return ["fail", "You haven't allowed Keystand to use your Chrome", "keystand setup   (or keystand consent)", [
    "You haven't allowed Keystand to use your Chrome yet",
    "run `keystand setup` (or `keystand consent`)",
  ]];
}

export async function cmdDoctor(c: Ctx, f: Flags): Promise<number> {
  const lines: Line[] = [];
  const HOST = "127.0.0.1", PORT = Number(env("NEXT_PORT") || 8798) || 8798;
  // nothing paired: both ways and their pair commands (the Keystand extension first, the documented default)
  const pairCmd = pairNext(Deno.build.os);
  const extIds = new Map<string, string>(); // profile -> the paired extension's id (Web Store copy or developer's)
  let extPaired = 0;

  try {
    const [code, health] = await call(c.home, "GET", "/health", undefined, 3000);
    lines.push(
      code === 200
        ? ["ok", `Keystand is running on ${HOST}:${PORT}`, null, ["Keystand is running", null]]
        : ["fail", `Keystand answered ${code}`, "restart it: keystand stop, then keystand start"],
    );
    let live: Obj[] = [];
    try {
      const [, l] = await call(c.home, "GET", "/profiles", undefined, 3000);
      live = Array.isArray(l) ? l : [];
      const [, pl] = await call(c.home, "GET", "/pair/list", undefined, 3000);
      for (const p of Array.isArray(pl?.paired) ? pl.paired : []) {
        if (typeof p?.extension === "string") extIds.set(String(p.profile), p.extension);
      }
    } catch (e) {
      if (!(e instanceof HelperDown)) throw e;
    }
    extPaired = code === 200 && health && typeof health.paired === "number" ? health.paired : 0;
    lines.push(
      live.length
        ? ["ok", `extension connected (${live.length} Chrome profile(s))`, null, [
          `Chrome is connected (profiles: ${live.length})`,
          null,
        ]]
        : code === 200 && health && health.paired === 0
        ? ["warn", "no Chrome is paired yet", pairCmd, [
          chromeWays(Deno.build.os).length > 1
            ? "Chrome isn't paired yet: the Keystand extension (recommended) or the Playwright Extension"
            : "Chrome isn't paired yet: it needs the Keystand extension",
          `run \`${pairCmd}\``,
        ]]
        : ["warn", "no Keystand extension connected", "open Chrome with the Keystand extension loaded", [
          "Chrome isn't connected to Keystand",
          "open Chrome with the Keystand extension loaded",
        ]],
    );
    for (const x of live) {
      if ((x.engine || 1) < ENGINE) {
        lines.push([
          "warn",
          `the Keystand extension in ${x.profile} is out of date (engine ${
            x.engine || 1
          }; this build runs engine ${ENGINE}): drive commands it doesn't know fail`,
          extUpdateHow(devCopy(extIds.get(String(x.profile)) ?? null)),
          [
            `The Keystand extension in ${x.profile} is out of date, so some commands will fail`,
            extUpdateHow(devCopy(extIds.get(String(x.profile)) ?? null)),
          ],
        ]);
      }
    }
  } catch (e) {
    if (!(e instanceof HelperDown) && (e as Error).name !== "TimeoutError") throw e;
    lines.push(["fail", "Keystand is not running", "keystand start", [
      "Keystand isn't running",
      "run `keystand start` once; it also starts when you log in",
    ]]);
  }
  // A newer CLI released (the signed feed's release block; shown only then): the one command, `keystand update` for more.
  const upd = doctorUpdateLine(await localVersionReport(c.places));
  if (upd) lines.push(["warn", upd[0], upd[1]]);
  // The consent: one line, whichever way it was given (src/helper/consent.ts); missing is said, with the command.
  const br = await readBrowser(c.home);
  lines.push(consentLine(await readConsents(c.home), !!br.playwright));
  // Which browser `keystand get` uses here, when anything is paired, and how to switch when both kinds are.
  if (br.playwright || extPaired) {
    const uses = await getBrowser(c.home, Deno.cwd(), !!br.playwright);
    const kind = uses === "playwright"
      ? `the Playwright Extension (${br.playwright?.account ?? br.playwright?.profile ?? "your Chrome"})`
      : "the Keystand extension";
    lines.push(["ok", `keystand get uses ${kind}`, switchLine(uses, !!br.playwright, extPaired > 0)]);
  }

  // Claude Code (only when ~/.claude exists): may it run keystand without asking? (keystand setup adds the rule)
  const home = userHome();
  const ccDir = join(home, ".claude");
  fs.allow(ccDir);
  if (await fs.isDir(ccDir)) {
    const hit = (await claudeFiles(home, Deno.cwd())).find((x) => x.covers);
    lines.push(
      hit
        ? ["ok", `Claude Code may run keystand commands (${hit.path.replace(home + "/", "~/")})`, null]
        : ["warn", "Claude Code asks before every keystand command", "keystand setup"],
    );
  }

  let fl: Awaited<ReturnType<typeof flowFor>> | null = null;
  try {
    fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
    const cfg = fl.cfg;
    const exists = await fs.exists(cfg.path);
    // Windows has no file modes (Deno reports a made-up 0o666 there); privacy is the folder's ACL (docs/windows.md).
    const m = exists && !isWindows ? (await fs.stat(cfg.path))?.mode : null;
    const mode = m == null ? null : `0o${(m & 0o777).toString(8)}`;
    const good = mode === null || mode === "0o600";
    lines.push([
      good ? "ok" : "warn",
      `config ok (${exists ? "config.json" : "defaults"}` + (mode ? `, mode ${mode}` : "") + ")",
      good ? null : "chmod 600 ~/.keystand/config.json",
      good
        ? [exists ? "Your settings file is fine" : "Using the default settings", null]
        : ["Your settings file should be readable and writable by you only", "run `chmod 600 ~/.keystand/config.json`"],
    ]);
    const rec = cfg.recovery();
    const names = [
      ...new Set([
        ...(rec ? [rec] : []),
        ...(cfg.data.default || cfg.builtinDefault()),
        ...[...cfg.listed()].sort(codePointCompare),
      ]),
    ];
    for (const [cls, st] of await storeStatuses(fl, names.filter((n) => n in STORES))) {
      const role = cls.storeName === rec ? " (recovery store)" : "";
      lines.push([
        st.ready ? "ok" : (cls.storeName === rec ? "fail" : "warn"),
        `store ${cls.storeName}${role} [${storeLabel(cls.storeName)}]: ${st.detail}`,
        st.ready ? null : st.fix,
        [storeText(cls, st, cls.storeName === rec), st.ready ? null : st.fix],
      ]);
    }
    if (!rec) {
      lines.push([
        "warn",
        "no Keychain on this platform: no copy by default and no safety net; Keystand mints only " +
        "when a chosen store can read the key back",
        'set "recovery" in ~/.keystand/config.json',
        [
          "There is no system keychain here, so there's no backup copy of your keys. Keystand makes a key only when " +
          "a store you chose can give it back",
          'set "recovery" in ~/.keystand/config.json',
        ],
      ]);
    }
  } catch (x) {
    if (!(x instanceof ConfigError)) throw x;
    lines.push(["fail", `config: ${x.message}`, "fix ~/.keystand/config.json"]);
  } finally {
    if (fl) closeFlow(fl);
  }
  const lg = ledgerFor(c.home);
  let entries: Obj[];
  try {
    entries = await lg.load();
  } finally {
    (lg as any).close?.();
  }
  lines.push(...ledgerLines(entries));
  if (!f["--json"]) await forThisBrowser(c.home, lines, extPaired);
  if (f["--json"]) {
    c.out(dumps({ schema: "keystand.doctor/1", checks: lines.map(([l, t, n]) => ({ level: l, text: t, next: n })) }, {
      indent: 2,
    }));
  } else if (c.ui) {
    const read = lines.map(([l, t, n, said]) =>
      [l, ...(said ?? [t, n])] as ["ok" | "warn" | "fail", string, string | null]
    );
    for (const l of screens.doctor(c.ui, read)) c.out(l);
  } else {
    c.out("Keystand doctor");
    for (const [l, t, n] of lines) c.out(`  ${l.padEnd(5)} ${t}` + (n ? `  -> ${n}` : ""));
  }
  return lines.some(([l]) => l === "fail") ? 1 : 0;
}
