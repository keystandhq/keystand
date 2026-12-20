// keystand Phase 2 commands: the helper (serve), pairing, drive sessions and the ref-based drive surface,
// check, recipe test (canary, v1 or v2), get --dry-run, and site briefs (brief lint|show, info <site>).
// The CLI reaches the helper only on 127.0.0.1:8798 with the per-install CLI token (~/.keystand/next/cli.token).
import * as fs from "../core/fs.ts";
import {
  cmdPairPlaywright,
  pairListPlaywright,
  type PwIO,
  type PwPairing,
  realPwIO,
  revokePlaywright,
  setBackend,
  usesBrowser,
} from "./browser.ts";
import { done, failed } from "./outcome.ts";
import { chromeWayLines, EXT_CODE, PAIR_EXT_CMD, PAIR_PW_CMD, pairNext } from "./chromes.ts";
import { join, resolve, stem, withinFor } from "../core/path.ts";
import { homeDir, isWindows } from "../core/platform.ts";
import { env, schemaIs } from "../core/compat.ts";
import { dumps } from "../core/pyjson.ts";
import * as perms from "../core/perms.ts";
import { lintBrief } from "../core/brief.ts";
import type { Registry } from "../core/recipe/lint_v2.ts";
import type { Obj } from "../core/recipe/lint_v1.ts";
import type { Places } from "../core/resolve.ts";
import { NEXT_PORT } from "../permissions.ts";
import * as T from "../core/telemetry.ts";
import { PROFILE } from "../generated/build_info.ts";
import { dryGetReport } from "./dryrun.ts";
import { freshen } from "../core/latest.ts";
import { loadAccess } from "../core/access.ts";
import { forAgent, untrusted, UNTRUSTED_NOTICE } from "../learn/hooks.ts";
import type { Ui } from "./ui.ts";

export interface Ctx {
  home: string;
  places: Places;
  repo: string | null;
  registry: Registry | null;
  out: (s?: string) => void;
  err: (s: string) => void;
  /** set when stdout / stderr is a terminal a person reads (src/cli/ui.ts); unset: the plain text */
  ui?: Ui | null;
  uiErr?: Ui | null;
}

export class HelperDown extends Error {}
export class UsageError extends Error {}

export const port = () => Number(env("NEXT_PORT") || NEXT_PORT);

async function cliToken(home: string): Promise<string | null> {
  try {
    const t = (await fs.readText(join(home, "next", "cli.token"))).trim();
    return /^[0-9a-f]{64}$/.test(t) ? t : null;
  } catch {
    return null;
  }
}

/** One call to the helper: [status, body]. HelperDown when nothing listens. */
export async function call(home: string, method: string, path: string, body?: unknown, timeoutMs = 300000) {
  const token = await cliToken(home);
  let r: Response;
  try {
    r = await fetch(`http://127.0.0.1:${port()}${path}`, {
      method,
      // both spellings for one release, so a helper started before the rename still answers
      headers: {
        "X-Keystand": "1",
        "X-Keyrack": "1",
        "Content-Type": "application/json",
        ...(token ? { "X-Keystand-Token": token, "X-Keyrack-Token": token } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (e) {
    if ((e as Error).name === "TimeoutError") throw e;
    throw new HelperDown();
  }
  const text = await r.text();
  let data: any = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = { error: text.slice(0, 200) };
  }
  return [r.status, data] as [number, any];
}

const DOWN = "keystand: Keystand isn't running. Start it: keystand start";

/** Is the helper there? Any answer counts; `tries` waits for one that is just starting. */
export async function answers(c: Ctx, tries = 1): Promise<boolean> {
  for (let i = 0; i < tries; i++) {
    try {
      await call(c.home, "GET", "/pair/list");
      return true;
    } catch (e) {
      if (!(e instanceof HelperDown)) return true;
      if (i + 1 < tries) await new Promise((done) => setTimeout(done, 250));
    }
  }
  return false;
}

async function req(c: Ctx, method: string, path: string, body?: unknown): Promise<[number, any] | null> {
  try {
    return await call(c.home, method, path, body);
  } catch (e) {
    if (e instanceof HelperDown) {
      c.err(DOWN);
      return null;
    }
    throw e;
  }
}

/** A create-key request (click --mint, learn mint, webmcp mint) under mint_approval (docs/settings.md). When the
 * mode is terminal the helper refuses with kind needs-terminal before anything is clicked; at a real TTY (never with
 * --json) this asks the person, and on "yes" sends the same request once more with terminal_yes. Kept to a terminal
 * on purpose (not the --yes that `get` and `revoke` take for the user's agent): here the agent is driving the page
 * itself, so a create click it asks for may have been steered by that page's text (docs/invariants.md "What the
 * approvals are for"). */
async function mintRequest(c: Ctx, path: string, body: Obj, asJson: boolean): Promise<[number, any] | null> {
  let r = await req(c, "POST", path, body);
  if (
    r && r[0] === 403 && r[1]?.kind === "needs-terminal" && !asJson && Deno.stdin.isTerminal() &&
    Deno.stdout.isTerminal()
  ) {
    const ans = prompt("mint_approval is terminal: create the key now? Type yes:");
    if ((ans ?? "").trim() === "yes") r = await req(c, "POST", path, { ...body, terminal_yes: true });
  }
  return r;
}

function report(c: Ctx, st: number, data: any, asJson: boolean, text: (d: any) => string[]): number {
  if (st >= 400) {
    if (asJson) c.out(JSON.stringify({ ok: false, status: st, ...(data ?? {}) }, null, 2));
    else c.err(`keystand: ${data?.error ?? `helper said ${st}`}`);
    return st === 401 || st === 403 ? 1 : st === 409 || st === 410 ? 2 : 1;
  }
  if (asJson) c.out(JSON.stringify(data, null, 2));
  else for (const l of text(data)) c.out(l);
  return 0;
}

// ---------- serve ----------
/** Same folder: equal after normalising (and, on Windows, ignoring case and `\` versus `/`). */
export function sameFolder(a: string, b: string, win: boolean = isWindows): boolean {
  return win ? withinFor(a, b, true) && withinFor(b, a, true) : a === b;
}

export async function cmdServe(c: Ctx, flags: Record<string, string | true>): Promise<number> {
  const { startHelper } = await import("../helper/server.ts");
  const prof: string = PROFILE;
  // from source the build profile doesn't apply. A compiled binary is recognised by its embedded module URL or, in case
  // Windows spells that differently (unverified), by its own file name: keystand(.exe) or keystand-helper(.exe), never deno
  const compiled = import.meta.url.includes("/deno-compile-") ||
    /(^|[\\/])keystand(-helper)?(\.exe)?$/i.test(Deno.execPath());
  // the installed `keystand` itself may not listen: point at `start` (no side effects from an old command)
  if (compiled && (prof === "phase2-cli" || prof === "phase4-cli" || prof === "phase1")) {
    c.err("keystand: to run Keystand, use: keystand start");
    return 1;
  }
  if (compiled && (prof === "phase2-helper" || prof === "phase4-helper")) {
    // baked write permission is `.keystand,.keyrack,.keygal` relative to the start folder: it must be $HOME (plan §11 risk 1)
    const home = homeDir() ?? ""; // $HOME; %USERPROFILE% on Windows
    fs.allow(home);
    fs.allow(Deno.cwd());
    if (!home || !sameFolder(await fs.realPath(Deno.cwd()), await fs.realPath(home))) {
      c.err(
        `keystand-helper: start me in your home folder (cd ~), so .keystand is ~/.keystand (now in ${Deno.cwd()})`,
      );
      return 1;
    }
  }
  const p = typeof flags["--port"] === "string" ? Number(flags["--port"]) : port();
  const h = await startHelper({ home: c.home, places: c.places, registry: c.registry, repo: c.repo, port: p });
  c.out(`keystand: listening on http://127.0.0.1:${h.port} `);
  c.out(
    `keystand: ${h.paired.length} paired extension(s). To pair one: ${PAIR_EXT_CMD} (or the Playwright way: ` +
      `${PAIR_PW_CMD})`,
  );
  await h.server!.finished;
  return 0;
}

// ---------- pairing ----------
/** Which browser `keystand get` uses in this folder: the project's "browser" in .keystand.json, else the last pairing
 * (helper/phase4.ts browserIsPlaywright, the same answer the helper gives). null: nothing is paired either way. */
export async function getBrowser(
  home: string,
  cwd: string,
  pwPaired: boolean,
): Promise<"keystand" | "playwright"> {
  if (!pwPaired) return "keystand";
  const { browserIsPlaywright } = await import("../helper/phase4.ts");
  return (await browserIsPlaywright(home, cwd)) ? "playwright" : "keystand";
}

export const KIND_EXT = "Keystand extension", KIND_PW = "Playwright Extension";

/** `pair list`'s rows: every pairing of both kinds, each with its kind, and which one `keystand get` uses. */
export async function pairRows(
  pw: PwPairing[],
  ext: Obj[],
  uses: "keystand" | "playwright",
  nameOf: (p: PwPairing) => Promise<string>,
): Promise<string[]> {
  const cells: [string, string, string][] = [];
  for (const [i, p] of pw.entries()) {
    cells.push([await nameOf(p), KIND_PW, uses === "playwright" && i === 0 ? "keystand get uses this" : "paired"]);
  }
  for (const [i, p] of ext.entries()) {
    const name = String(p?.profile ?? "?");
    cells.push([
      name === "unknown" ? "this Chrome (no Google account signed in)" : name,
      KIND_EXT,
      uses === "keystand" && i === 0 ? "keystand get uses this" : "paired",
    ]);
  }
  const w = Math.max(0, ...cells.map((x) => x[0].length));
  return cells.map(([n, k, u]) => `  ${n.padEnd(w)}   ${k.padEnd(KIND_PW.length)}   ${u}`);
}

/** With both kinds paired: how to change which one `get` uses. */
export function switchLine(uses: "keystand" | "playwright", pw: boolean, ext: boolean): string | null {
  if (!pw || !ext) return null;
  return uses === "playwright"
    ? "Switch to the Keystand extension: keystand pair revoke playwright (forgets the Playwright token); for one " +
      'project only: "browser": "keystand" in its .keystand.json'
    : "Switch to the Playwright Extension: keystand pair playwright (pairs it again and makes it the browser); for " +
      'one project only: "browser": "playwright" in its .keystand.json';
}

export async function cmdPair(
  c: Ctx,
  pos: string[],
  flags: Record<string, string | true>,
  io: PwIO = realPwIO(),
): Promise<number> {
  const sub = pos[0];
  const asJson = !!flags["--json"];
  const nameOf = async (p: PwPairing) => (await io.account?.(p.profile, p.chromeDir ?? null)) ?? p.account ?? p.profile;
  if (sub === "playwright") return await cmdPairPlaywright(c, flags, io);
  if (sub === "list" || sub === undefined) {
    const r = await req(c, "GET", "/pair/list");
    if (!r) return 1;
    const pw = await pairListPlaywright(c, io);
    if (pw.json) r[1] = { ...r[1], playwright: pw.json, ...(pw.others.length ? { playwrightOthers: pw.others } : {}) };
    if (asJson || r[0] >= 400) return report(c, r[0], r[1], asJson, () => []);
    const all = pw.json ? [pw.json, ...pw.others] : [];
    const ext: Obj[] = Array.isArray(r[1].paired) ? r[1].paired : [];
    const getUses = await getBrowser(c.home, Deno.cwd(), all.length > 0);
    const rows = await pairRows(all, ext, getUses, nameOf);
    for (const l of rows) c.out(l);
    const sw = switchLine(getUses, all.length > 0, ext.length > 0);
    if (sw) c.out(sw);
    const waiting = getUses === "playwright" ? 0 : r[1].pending.length;
    if (rows.length) {
      done(
        c,
        rows.length === 1 ? "1 Chrome is paired" : `${rows.length} Chromes are paired`,
        "keystand init   (in your project folder)",
      );
    } else if (waiting) {
      done(c, "The Keystand extension is waiting for you to finish pairing", PAIR_EXT_CMD, "wait");
    } else {
      for (const l of ["", ...chromeWayLines(Deno.build.os)]) c.out(l);
      failed(c, "No Chrome is paired yet", pairNext(Deno.build.os));
      return 2;
    }
    return 0;
  }
  if (sub === "revoke") {
    const who = pos[1];
    if (!who && !flags["--all"]) throw new UsageError("pair revoke <profile|playwright|--all>");
    if (who === "playwright") {
      const which = typeof flags["--profile"] === "string" ? flags["--profile"] : null;
      const have = await pairListPlaywright(c, io);
      const all = have.json ? [have.json, ...have.others] : [];
      const names: string[] = [];
      for (const p of all) names.push(await nameOf(p));
      if (which === null && have.others.length && !flags["--all"]) {
        c.err(`You have ${all.length} Chromes paired:\n${names.map((n) => `  ${n}`).join("\n")}`);
        failed(
          c,
          "Nothing unpaired yet: Keystand doesn't know which one you mean",
          `keystand pair revoke playwright --profile ${names[0]}   (or --all for every one)`,
        );
        return 2;
      }
      const n = await revokePlaywright(c, io, which);
      const hit = which === null
        ? 0
        : all.findIndex((p, i) =>
          [p.profile, p.account, names[i]].some((x) => x?.toLowerCase() === which.toLowerCase())
        );
      const gone = n > 1 ? `all ${n} Chromes` : names[hit] ?? "that Chrome";
      if (n) {
        const left = n > 1 ? 0 : all.length - 1;
        if (left) c.out(`Still paired: ${names.filter((_, i) => i !== hit).join(", ")}`);
        done(
          c,
          `Unpaired from ${gone}`,
          left ? "keystand pair list" : "keystand pair playwright   (only if you want to pair again)",
        );
      } else if (which === null) {
        done(c, "Nothing to unpair: no Chrome was paired", "keystand pair playwright   (if you want to pair one)");
      } else failed(c, `Nothing unpaired: no paired Chrome is called ${which}`, "keystand pair list");
      return 0;
    }
    if (who === "--all" || flags["--all"]) await revokePlaywright(c);
    const r = await req(
      c,
      "POST",
      "/pair/revoke",
      who === "--all" || flags["--all"] ? { all: true } : { profile: who },
    );
    if (!r) return 1;
    return report(c, r[0], r[1], asJson, (d) => [`removed ${d.removed} pairing(s)`]);
  }
  if (!/^\d{6}$/.test(sub)) {
    const uses = await usesBrowser(c.home);
    failed(
      c,
      "Not paired: that isn't something `keystand pair` knows",
      uses === "keystand" ? PAIR_EXT_CMD : uses === "playwright" ? "keystand pair playwright" : pairNext(Deno.build.os),
    );
    return 2;
  }
  const r = await req(c, "POST", "/pair/confirm", { code: sub, ...(flags["--replace"] ? { replace: true } : {}) });
  if (!r) return 1;
  if (r[0] < 300) await setBackend(c.home, "keystand").catch(() => {}); // the last pairing decides the browser
  if (!asJson && r[0] === 404) { // no extension is waiting with that code: the same outcome block as the other misses
    failed(
      c,
      "Not paired: no Keystand extension is waiting with that code (it shows a new one every few minutes)",
      `open the Keystand extension's popup, then ${PAIR_EXT_CMD}   (the code it shows now)`,
    );
    return 2;
  }
  if (asJson || r[0] >= 400) return report(c, r[0], r[1], asJson, () => []);
  if (r[1].extension) {
    c.out(
      `The extension's id is ${
        r[1].extension
      }. Not Keystand in chrome://extensions? Undo it: keystand pair revoke --all`,
    );
  }
  done(c, `Paired with ${r[1].profile}`, "keystand init   (in your project folder)");
  return 0;
}

// ---------- sessions and the drive surface ----------
/** One line for a `tab` block: "active, visible, window focused (normal); events: switched-away". */
export function tabLine(t: any): string {
  if (!t || typeof t !== "object") return "unknown";
  if (t.none) return "none yet (keystand open <url>)";
  if (t.closed) return "closed (keystand open <url> starts a new one)";
  const parts = [
    t.active ? "active" : "background tab",
    String(t.visibility ?? "unknown"),
    t.window ? `window ${t.window.focused ? "focused" : "not focused"} (${t.window.state})` : "no window",
    ...(t.discarded ? ["discarded"] : []),
    ...(t.loading ? ["loading"] : []),
    ...(t.host ? [`on ${t.host}`] : []),
  ];
  return parts.join(", ") + (Array.isArray(t.events) && t.events.length ? `; since last: ${t.events.join(", ")}` : "");
}

export async function cmdSession(c: Ctx, pos: string[], flags: Record<string, string | true>): Promise<number> {
  const asJson = !!flags["--json"];
  const sub = pos[0];
  if (sub === "start") {
    const site = pos[1];
    if (!site) throw new UsageError("session start <site> [--label L] [--domains a.com,b.com] [--profile EMAIL]");
    const profile = typeof flags["--profile"] === "string" ? flags["--profile"] : env("PROFILE");
    const r = await req(c, "POST", "/session/start", {
      cwd: Deno.cwd(),
      site,
      ...(profile ? { profile } : {}),
      ...(typeof flags["--session"] === "string" ? { session: flags["--session"] } : {}),
      ...(typeof flags["--label"] === "string" ? { label: flags["--label"] } : {}),
      // a site with no registry entry or recipe yet (learning it): the domains it may act on, this session only
      ...(typeof flags["--domains"] === "string" ? { domains: flags["--domains"] } : {}),
    });
    if (!r) return 1;
    return report(c, r[0], r[1], asJson, (d) => [
      `session ${d.session}: ${d.site} (${d.domains.join(", ")}), {label} = ${d.label}, ${
        Math.round(d.expiresIn / 60)
      } min idle limit`,
      ...(d.profile ? [`profile: ${d.profile} (every command in this session runs there)`] : []),
      ...(d.warning ? [`  warning: ${d.warning}`] : []),
      "drive: keystand open <url on those domains> | snapshot | click <ref> | fill <ref> <value> | session end",
    ]);
  }
  if (sub === "end") {
    const r = await req(
      c,
      "POST",
      "/session/end",
      typeof flags["--session"] === "string" ? { session: flags["--session"] } : {},
    );
    if (!r) return 1;
    return report(c, r[0], r[1], asJson, (d) => [d.ended ? `ended ${d.ended}` : "no session"]);
  }
  const named = typeof flags["--session"] === "string" ? flags["--session"] : null;
  const r = await req(c, "GET", named ? `/session?id=${encodeURIComponent(named)}` : "/session");
  if (!r) return 1;
  if (sub === "status" && r[0] === 200) {
    // the session's tab as the extension's sensors see it (docs/tabs.md §1): fixed fields, never page text
    const t = await req(c, "POST", "/drive/tab", {
      ...(named ? { session: named } : {}),
      ...(typeof flags["--profile"] === "string" ? { profile: flags["--profile"] } : {}),
    });
    if (!t) return 1;
    const body = { ...r[1], ...(t[0] === 200 ? { tab: t[1].tab ?? null } : { tabError: t[1].error ?? "unknown" }) };
    return report(c, 200, body, asJson, (d) => [
      `session ${d.session}: ${d.site} (${d.domains.join(", ")}), {label} = ${d.label}`,
      d.tab ? `  tab: ${tabLine(d.tab)}` : `  tab: unknown (${d.tabError})`,
    ]);
  }
  return report(
    c,
    r[0],
    r[1],
    asJson,
    (d) => [`session ${d.session}: ${d.site} (${d.domains.join(", ")}), {label} = ${d.label}`],
  );
}

export async function cmdDrive(
  c: Ctx,
  cmd: string,
  pos: string[],
  flags: Record<string, string | true>,
): Promise<number> {
  const asJson = !!flags["--json"];
  const b: Obj = { cwd: Deno.cwd() }; // the project's .keystand.json may tighten the sign-in policy
  // a session runs in the profile it started in, so a drive command needs no profile (a --profile naming another
  // one is refused by the helper); only `info`, which has no session, takes KEYSTAND_PROFILE
  if (typeof flags["--profile"] === "string") b.profile = flags["--profile"];
  else if (cmd === "info" && env("PROFILE")) b.profile = env("PROFILE");
  if (typeof flags["--epoch"] === "string") b.epoch = flags["--epoch"];
  if (typeof flags["--session"] === "string") b.session = flags["--session"]; // a named session: this agent's own tab
  if (cmd === "info" && b.session && typeof flags["--profile"] !== "string") {
    // `info --session X` asks about the session's own Chrome profile (the one it was started in), so several connected
    // profiles need no --profile; a session that doesn't exist is said, not routed around
    const s = await req(c, "GET", `/session?id=${encodeURIComponent(b.session)}`);
    if (!s) return 1;
    if (s[0] >= 400) return report(c, s[0], s[1], asJson, () => []);
    if (typeof s[1]?.profile === "string" && s[1].profile) b.profile = s[1].profile;
  }
  if (cmd === "signin") {
    if (pos.length) throw new UsageError("signin [--route sso|email|autofill|auto] [--email-from SENDER]");
    if (typeof flags["--route"] === "string") b.route = flags["--route"];
    if (typeof flags["--email-from"] === "string") b.emailFrom = flags["--email-from"];
  }
  if (cmd === "open") {
    if (!pos[0]) throw new UsageError("open <https url on the session's domains>");
    b.url = pos[0];
  }
  if (cmd === "click" || cmd === "fill") {
    if (!pos[0]) {
      throw new UsageError(`${cmd} <ref>${cmd === "fill" ? " <value>" : ""}  (refs come from keystand snapshot)`);
    }
    b.ref = pos[0];
    if (cmd === "click" && flags["--mint"]) { // the create-key click: mint_approval decides who approves it
      b.mint = true;
      if (typeof flags["--prefix"] === "string") b.prefix = flags["--prefix"];
      c.err("keystand: creating a key (mint_approval: the Keystand popup may ask for Approve)…");
    }
  }
  if (cmd === "fill") {
    if (pos[1] === undefined) {
      throw new UsageError("fill <ref> <value>  ({label}, {date}, {date+N} or a short plain text)");
    }
    b.value = pos[1];
  }
  const r = b.mint ? await mintRequest(c, `/drive/${cmd}`, b, asJson) : await req(c, "POST", `/drive/${cmd}`, b);
  if (!r) return 1;
  if (cmd === "signin" && r[1] && typeof r[1] === "object" && "trace" in r[1]) { // telemetry only; never printed
    T.note({ trace: r[1].trace });
    delete r[1].trace;
  }
  // prompt-injection §5.3: page text goes out inside the untrusted-data envelope (JSON too)
  const body = (cmd === "snapshot" || cmd === "look") && r[0] < 400 ? forAgent(r[1], cmd) : r[1];
  // which Chrome profile ran it, on every browser command (stderr, so a snapshot or look on stdout stays clean)
  if (!asJson && cmd !== "info" && typeof r[1]?.profile === "string") c.err(`profile: ${r[1].profile}`);
  return report(c, r[0], body, asJson, (d) => {
    if (d.status === "login") return loginLines(d);
    if (cmd === "signin") {
      return [
        `signin: ${d.status}${d.note ? ` (${d.note})` : ""}`,
        ...(d.events ?? []).map((e: string) => `  ${e}`),
        `next: ${d.next}`,
      ];
    }
    if (cmd === "snapshot") {
      return [
        `# ${d.url}  epoch ${d.epoch}${d.truncated ? "  (truncated)" : ""}${d.hostile ? "  (HOSTILE PAGE)" : ""}`,
        `# ${UNTRUSTED_NOTICE}`,
        d.text,
      ];
    }
    if (cmd === "look") return [`# ${UNTRUSTED_NOTICE}`, JSON.stringify(d, null, 2)];
    if (cmd === "info") {
      return [`Chrome profile ${d.profile || "(not signed in to Chrome)"}, extension ${d.version}, engine ${d.engine}`];
    }
    if (cmd === "rows") return [JSON.stringify(d, null, 2)];
    return [
      d.status === "ok" ? `ok: ${d.url}` : `tab is ${d.status}${d.message ? `: ${d.message}` : ""}`,
      ...(b.mint && d.approval ? [`  ${d.approval}`] : []),
      ...(d.warning ? [`  warning: ${d.warning}`] : []),
    ];
  });
}

/** A drive answer on a sign-in page: the fixed message, what the policy allows, and what to run next. */
export function loginLines(d: any): string[] {
  const p = d.policy ?? {};
  const on = (k: string) => (p[k] ? "on" : "off");
  return [
    `sign-in page${d.where === "provider" ? ` (${d.provider})` : d.page ? ` (${d.page})` : ""}: ${d.message}`,
    ...(d.policy
      ? [
        `  policy: sign_in ${on("sign_in")}, sign_up ${on("sign_up")}, accept_terms ${on("accept_terms")}, ` +
        `email_codes ${on("email_codes")}, magic_links ${on("magic_links")}, sso_providers ${
          (p.sso_providers ?? []).join(",") || "none"
        }`,
      ]
      : []),
    `  next: ${d.next ?? "the human signs in, then keystand snapshot"}`,
    ...(d.learn ? [`  learn: ${d.learn}`] : []),
  ];
}

/** Removed: it printed the newest emailed code from any sender to whoever ran it, including a steered agent. */
export function cmdGmailCode(c: Ctx): number {
  c.err(
    "keystand gmail-code was removed: Keystand doesn't hand emailed codes out. On a site's sign-in page, " +
      "`keystand signin --route email` reads the code and types it itself.",
  );
  return 1;
}

/** Human-only: a screenshot for debugging, never for agents (no MCP tool, TTY confirmation, keys covered first). */
export async function cmdDebugScreenshot(c: Ctx, pos: string[]): Promise<number> {
  const file = pos[0];
  if (!file || !file.endsWith(".png")) throw new UsageError("debug screenshot <file.png>");
  if (!Deno.stdin.isTerminal() || !Deno.stdout.isTerminal()) {
    c.err("keystand: debug screenshot is for a human at a terminal (agents use snapshot); refused");
    return 1;
  }
  const answer = prompt("Capture the Keystand work tab (key-like text is covered first)? Type yes:");
  if (answer !== "yes") return 1;
  const r = await req(c, "POST", "/debug/screenshot", { confirm: "human" });
  if (!r) return 1;
  if (r[0] >= 400) return report(c, r[0], r[1], false, () => []);
  const m = String(r[1].png ?? "").match(/^data:image\/png;base64,(.*)$/);
  if (!m) {
    c.err("keystand: no image came back");
    return 1;
  }
  const dst = resolve(file);
  const bin = Uint8Array.from(atob(m[1]), (ch) => ch.charCodeAt(0));
  fs.allow(Deno.cwd());
  await fs.writeBytes(dst, bin); // baked --allow-write=. : only under the current folder
  c.out(`wrote ${dst} (${r[1].masked ?? 0} key-like element(s) covered)`);
  return 0;
}

// ---------- check / recipe test / feed ----------
export async function cmdCheck(c: Ctx, pos: string[], flags: Record<string, string | true>): Promise<number> {
  const r = await req(c, "POST", "/check", { ...(pos[0] ? { id: pos[0] } : {}), cwd: Deno.cwd() });
  if (!r) return 1;
  if (r[0] === 200 && r[1]?.status) { // the key reference didn't name exactly one key (G13)
    const many = r[1].status === "needs_human";
    if (flags["--json"]) c.out(JSON.stringify(r[1], null, 2));
    else {
      c.err(`keystand: ${r[1].error}`);
      for (const x of many ? r[1].candidates : []) {
        c.err(`  ${x.key_id}  ${String(x.label || "(no label)").padEnd(28)} ${String(x.account || "-").padEnd(24)}`);
      }
    }
    return many ? 2 : 1;
  }
  return report(
    c,
    r[0],
    r[1],
    !!flags["--json"],
    (d) =>
      d.checks.length
        ? d.checks.map((x: Obj) =>
          `${x.key_id}  ${String(x.site).padEnd(10)} ${String(x.validity).padEnd(8)}` +
          (x.readFrom ? `  (read from ${x.readFrom})` : "") + (x.why ? `  (${x.why})` : "") +
          (x.revoke === "unsupported" ? "  [cannot be revoked here]" : "")
        )
        : ["keystand: no active keys to check"],
  );
}

export async function cmdRecipeTest(
  c: Ctx,
  pos: string[],
  flags: Record<string, string | true>,
  multi: Record<string, string[]> = {},
): Promise<number> {
  const site = pos[0];
  if (!site) {
    throw new UsageError(
      "recipe test <site> [--v2] [--profile P] [--json]  (replays up to, not including, the mint click)",
    );
  }
  const r = await req(c, "POST", "/request", {
    cmd: "canary",
    site,
    scope: scopeArg(multi),
    format: flags["--v2"] ? "v2" : undefined,
    ...(typeof flags["--profile"] === "string" ? { profile: flags["--profile"] } : {}),
  });
  if (!r) return 1;
  const code = report(c, r[0], r[1], !!flags["--json"], (d) => {
    const x = d.data ?? {};
    return [
      `${site} (${d.format}): ${x.status}${x.failedAt != null ? ` at step ${x.failedAt}` : ""}${
        x.reason ? ` (${x.reason})` : ""
      }`,
      ...(x.steps ?? []).map((s: Obj) =>
        `  ${s.ok ? "ok " : "BAD"} step ${s.i} ${s.type ?? s.action}${s.mints ? " (mint: located, not clicked)" : ""}`
      ),
      ...(x.keyRows != null ? [`  key rows on the keys page: ${x.keyRows}`] : []),
    ];
  });
  return code || (r[1]?.data?.status === "ok" ? 0 : r[1]?.data?.status === "needs-login" ? 2 : 1);
}

export async function cmdFeedPull(c: Ctx, flags: Record<string, string | true>): Promise<number> {
  const r = await req(c, "POST", "/feed/pull", {});
  if (!r) return 1;
  return report(
    c,
    r[0],
    r[1],
    !!flags["--json"],
    (d) => [`feed: ${d.status}${d.version ? ` (version ${d.version})` : ""}${d.error ? `: ${d.error}` : ""}`],
  );
}

// ---------- get --dry-run ----------
export async function cmdGetDry(
  c: Ctx,
  pos: string[],
  flags: Record<string, string | true>,
  multi: Record<string, string[]>,
): Promise<number> {
  const site = pos[0];
  if (!site) {
    throw new UsageError(
      "get <site> --dry-run [--var V] [--env F] [--to T] [--new] [--perm p] [--scope k=v] [--label L | --id ID]",
    );
  }
  if (!flags["--dry-run"]) {
    c.err(
      "keystand: get without --dry-run mints through the helper (keystand get <site>)",
    );
    return 2;
  }
  let P: string[] = [], S: perms.Scope = {};
  const cfAsk = site === "cloudflare" ? [...(multi["--perm"] ?? []), ...(multi["--scope"] ?? [])] : [];
  try {
    if (site !== "cloudflare") { // Cloudflare's own parser checks its --perm/--scope/--preset when it plans the mint
      P = perms.parsePerms(multi["--perm"]);
      S = perms.parseScope(multi["--scope"]);
    }
  } catch (x) {
    if (!(x instanceof perms.PermsError)) throw x;
    c.out(
      JSON.stringify(
        { schema: "keystand.dryrun/1", cmd: "get", site, status: "error", problems: [x.message] },
        null,
        2,
      ),
    );
    return 1;
  }
  const s = (k: string) => (typeof flags[k] === "string" ? flags[k] as string : null);
  await freshen({ command: "dry-run", site }, c.places); // counted apart from a get
  const rep = await dryGetReport({
    access: (await loadAccess(c.repo)).access?.sites[site] ?? null,
    home: c.home,
    places: c.places,
    site,
    variable: s("--var"),
    env: s("--env") ?? ".env",
    to: s("--to"),
    isNew: !!flags["--new"],
    perms: P,
    scope: S,
    cfAsk: s("--preset") ? [...cfAsk, `preset=${s("--preset")}`] : cfAsk,
    label: s("--label"),
    id: s("--id"),
    profile: s("--profile") ?? env("PROFILE") ?? null,
    helper: async () => {
      try {
        const [st, d] = await call(c.home, "GET", "/profiles", undefined, 3000);
        return st === 200 && Array.isArray(d) ? d : [];
      } catch {
        return null;
      }
    },
  });
  c.out(dumps(rep, { indent: 2 }));
  return ({ ok: 0, needs_human: 2, error: 1 } as Record<string, number>)[rep.status];
}

// ---------- site briefs ----------
async function briefFiles(c: Ctx, pos: string[]): Promise<string[]> {
  for (const p of pos) fs.allow(resolve(p));
  if (pos.length) return pos.map((p) => resolve(p));
  if (!c.repo) return [];
  const dir = join(c.repo, "briefs");
  return (await fs.list(dir, ".json")).map((f) => join(dir, f));
}

export async function cmdBriefLint(c: Ctx, pos: string[], flags: Record<string, string | true>): Promise<number> {
  const files = await briefFiles(c, pos);
  if (!files.length) {
    c.out("keystand: no briefs to lint");
    return 0;
  }
  const res: Obj[] = [];
  for (const f of files) {
    let b: unknown;
    try {
      b = JSON.parse(await fs.readText(f));
    } catch {
      res.push({ file: f, site: stem(f), errors: ["not valid JSON"], warnings: [] });
      continue;
    }
    const [errors, warnings] = lintBrief(b, stem(f), { registry: c.registry });
    res.push({ file: f, site: stem(f), errors, warnings });
  }
  const bad = res.filter((r) => r.errors.length).length;
  if (flags["--json"]) {
    c.out(
      JSON.stringify(
        { schema: "keystand.brieflint/1", files: res, pass: res.length - bad, total: res.length },
        null,
        2,
      ),
    );
    return bad ? 1 : 0;
  }
  for (const r of res) {
    c.out(
      `${r.errors.length ? "✗" : "✓"} ${r.site}${
        r.warnings.length ? ` (${r.warnings.length} warning${r.warnings.length !== 1 ? "s" : ""})` : ""
      }`,
    );
    for (const m of r.errors) c.out(`    error: ${m}`);
    for (const m of r.warnings) c.out(`    warn:  ${m}`);
  }
  c.out(`${res.length - bad}/${res.length} briefs pass`);
  return bad ? 1 : 0;
}

export async function loadBrief(c: Ctx, site: string): Promise<Obj | null> {
  for (const dir of [join(c.home, "briefs"), ...(c.repo ? [join(c.repo, "briefs")] : [])]) {
    const f = join(dir, `${site}.json`);
    if (await fs.exists(f)) {
      const b = JSON.parse(await fs.readText(f));
      const [errs] = lintBrief(b, site, { registry: c.registry });
      if (errs.length) {
        c.err(`keystand: ${f} fails brief lint (${errs[0]}); ignored`);
        continue;
      }
      return b;
    }
  }
  return null;
}

export async function cmdBriefShow(c: Ctx, pos: string[]): Promise<number> {
  const site = pos[0];
  if (!site) throw new UsageError("brief show <site>");
  const b = await loadBrief(c, site);
  if (!b) {
    c.err(`keystand: no brief for ${site}`);
    return 1;
  }
  c.out(dumps(b, { indent: 2, ensureAscii: false }));
  return 0;
}

const v = (b: Obj, f: string) => (b[f] && typeof b[f] === "object" ? b[f].value : undefined);
const conf = (b: Obj, f: string) => (b[f]?.confidence && b[f].confidence !== "docs" ? ` [${b[f].confidence}]` : "");

/** `keystand info <site>`: what a key from this site will be able to do, before anything is minted. */
export async function cmdInfoSite(c: Ctx, site: string, flags: Record<string, string | true>): Promise<number> {
  const b = await loadBrief(c, site);
  if (!b) {
    c.err(
      `keystand: no brief for ${site} yet (briefs/<site>.json); keystand recipe show ${site} has the recipe`,
    );
    return 1;
  }
  const kt = v(b, "keyTypes"), kf = v(b, "keyFormat"), pm = v(b, "perms"), ex = v(b, "expiry"), sl = v(b, "spendLimit");
  const info: Obj = {
    schema: "keystand.info/1",
    site,
    name: b.name,
    keysPage: v(b, "dashboard")?.keysPage ?? null,
    keyTypes: kt?.types?.map((t: Obj) => t.kind) ?? null,
    preferForAgents: kt?.preferForAgents ?? null,
    prefix: kf?.prefix ?? kf?.prefixes ?? null,
    shownOnce: v(b, "shownOnce") ?? null,
    perms: pm ? { model: pm.model, options: pm.options ?? [] } : null,
    expiry: ex ?? null,
    spendLimit: sl ?? null,
    envVar: v(b, "envVars")?.primary ?? null,
    check: v(b, "check")?.url ?? null,
    managementApi: v(b, "managementApi")?.exists ?? null,
    disagreements: (b.disagreements ?? []).map((d: Obj) => d.field),
    updated: b.updated,
  };
  if (flags["--json"]) {
    c.out(JSON.stringify(info, null, 2));
    return 0;
  }
  const yn = (x: unknown) => (x === true ? "yes" : x === false ? "no" : "unknown");
  c.out(`${b.name} (${site}), brief of ${b.updated}`);
  c.out(`  keys page:     ${info.keysPage ?? "?"}`);
  c.out(
    `  key types:     ${(info.keyTypes ?? ["?"]).join(", ")}; for agents: ${info.preferForAgents ?? "?"}${
      conf(b, "keyTypes")
    }`,
  );
  c.out(
    `  format:        ${[].concat(info.prefix ?? "?").join(" | ")}${conf(b, "keyFormat")}; shown once: ${
      yn(info.shownOnce)
    }${conf(b, "shownOnce")}`,
  );
  c.out(
    `  permissions:   ${
      pm
        ? `${pm.model}${
          pm.options?.length ? ` (${pm.options.slice(0, 6).join(", ")}${pm.options.length > 6 ? ", …" : ""})` : ""
        }`
        : "not documented"
    }`,
  );
  c.out(
    `  expiry:        ${
      ex
        ? [...(ex.options ?? []), ex.neverExpires ? "(can be set to never expire)" : ""].filter(Boolean).join(", ") ||
          "?"
        : "not documented"
    }${conf(b, "expiry")}`,
  );
  c.out(
    `  spend limit:   ${
      sl
        ? (sl.perKey ? `per key${sl.options?.length ? ` (${sl.options.join(", ")})` : ""}` : "not per key")
        : "not documented"
    }${conf(b, "spendLimit")}`,
  );
  c.out(`  env var:       ${info.envVar ?? "?"}`);
  c.out(`  check:         ${info.check ?? "none"}${conf(b, "check")}`);
  c.out(`  key API:       ${yn(info.managementApi)}`);
  if (info.disagreements.length) {
    c.out(`  docs disagree with what Keystand saw on: ${info.disagreements.join(", ")} (observed wins)`);
  }
  return 0;
}

// ---------- Phase 3: learn, heal, mcp ----------
function scopeArg(multi: Record<string, string[]>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const kv of multi["--scope"] ?? []) {
    const i = kv.indexOf("=");
    if (i < 1) throw new UsageError("--scope NAME=value");
    out[kv.slice(0, i)] = kv.slice(i + 1);
  }
  return out;
}

const lines = (d: any): string[] => [JSON.stringify(d, null, 2)];

/** keystand learn start <site> [--start-url U] | mint <ref> [--prefix P] | finish [--env-var V] [--no-test]
 *  | test <site> [--done] | undo | show */
export async function cmdLearn(
  c: Ctx,
  pos: string[],
  flags: Record<string, string | true>,
): Promise<number> {
  const asJson = !!flags["--json"];
  const sub = pos[0];
  const s = (k: string) => (typeof flags[k] === "string" ? flags[k] as string : undefined);
  // --session NAME: the agent's own named session, for every learn subcommand (start creates it under that name)
  const sess = s("--session") ? { session: s("--session") } : {};
  let r: [number, any] | null = null;
  let text: (d: any) => string[] = lines;
  switch (sub) {
    case "start":
      if (!pos[1]) {
        throw new UsageError("learn start <site> [--start-url https://…] [--label L] [--domains a.com,b.com]");
      }
      r = await req(c, "POST", "/learn/start", {
        site: pos[1],
        startUrl: s("--start-url"),
        domains: s("--domains"),
        label: s("--label"),
        profile: s("--profile") ?? env("PROFILE"),
        ...sess,
      });
      text = (d) => [
        `learning ${d.site} (${d.domains.join(", ")}) in session ${d.session}; {label} = ${d.label}`,
        `  brief priors: keys page ${d.priors.keysPage ?? "?"}, key prefix ${d.priors.prefix ?? "?"}, check ${
          d.priors.check?.url ?? "none"
        }`,
        d.opened
          ? `  opened: ${d.opened.status ?? d.opened.error}`
          : "  (nothing opened: keystand open <keys page url>)",
        "  next: keystand snapshot | click <ref> | fill <ref> <value> | learn mint <ref> | learn finish",
      ];
      break;
    case "mint":
      if (!pos[1]) throw new UsageError("learn mint <ref> [--prefix P]  (mint_approval decides who approves it)");
      c.err("keystand: creating a key (mint_approval: the Keystand popup may ask for Approve)…");
      r = await mintRequest(c, "/learn/mint", {
        ref: pos[1],
        prefix: s("--prefix"),
        profile: s("--profile"),
        cwd: Deno.cwd(),
        ...sess,
      }, !!flags["--json"]);
      text = (d) =>
        d.opened ? [...(d.approval ? [d.approval] : []), `opened the create form: ${d.note}`] : [
          ...(d.approval ? [d.approval] : []),
          d.keyFound
            ? `mint clicked; a key appeared (${d.keyLength} chars${
              d.prefixOk === false ? ", unexpected prefix" : ""
            }); the extension holds it for the live test`
            : `mint clicked; no key appeared yet (${d.note ?? ""})`,
          `  ${d.recorded} steps recorded`,
        ];
      break;
    case "finish":
      r = await req(c, "POST", "/learn/finish", {
        envVar: s("--env-var"),
        test: !flags["--no-test"],
        cwd: Deno.cwd(), // the project's .keystand.json may tighten recipe_review
        ...sess,
      });
      text = (d) => [
        `saved ${d.saved} (${d.steps} steps, ${d.verified}, user tier)`,
        ...d.lint.warnings.map((w: string) => `  warn: ${w}`),
        ...d.next.map((n: any) => `  next: ${n.do}  (${n.why})`),
      ];
      break;
    case "test":
      if (!pos[1]) throw new UsageError("learn test <site> [--full | --done]");
      r = await req(c, "POST", "/learn/test", {
        site: pos[1],
        done: !!flags["--done"],
        full: !!flags["--full"],
        profile: s("--profile"),
      });
      text = (d) =>
        schemaIs(d.schema, "keystand.learntest/2")
          ? [
            `${d.site}: ${d.status} (test key ${d.label}; never stored)`,
            `  create: ${d.create?.status}${d.create?.why ? ` (${d.create.why})` : ""}`,
            `  check: ${d.check?.valid === true ? "valid" : d.check?.valid === false ? "INVALID" : "unknown"}`,
            `  revoke: ${d.revoke?.human ? d.revoke.human.action : d.revoke?.error ?? d.revoke?.status}`,
          ]
          : [
            `${d.site}: ${d.status}`,
            `  replay to the mint: ${d.replay.status}${
              d.replay.failedAt != null ? ` (failed at step ${d.replay.failedAt})` : ""
            }`,
            `  check of the test key: ${
              d.check.valid === true ? "valid" : d.check.valid === false ? "INVALID" : `unknown (${d.check.why})`
            }`,
            `  revoke: ${d.revoke.human ? d.revoke.human.action : d.revoke.note ?? d.revoke.status}`,
          ];
      if (r === null) return 1;
      {
        const code = report(c, r[0], r[1], asJson, text);
        return code || (r[1].status === "ok" ? 0 : r[1].status === "needs_human" ? 2 : 1);
      }
    case "undo":
      r = await req(c, "POST", "/learn/undo", { ...sess });
      break;
    case "show":
    case undefined:
      r = await req(c, "GET", sess.session ? `/learn?id=${encodeURIComponent(sess.session)}` : "/learn");
      break;
    default:
      throw new UsageError("learn start <site> | mint <ref> | finish | test <site> | undo | show");
  }
  if (!r) return 1;
  if (r[0] === 422 && !asJson) {
    c.err(`keystand: ${r[1].error}`);
    for (const e of r[1].lint?.errors ?? []) c.err(`  error: ${e}`);
    return 1;
  }
  return report(c, r[0], r[1], asJson, text);
}

/** keystand heal <site> [--scope k=v] (replay with healing) | heal apply <ref> [--site S] */
export async function cmdHeal(
  c: Ctx,
  pos: string[],
  flags: Record<string, string | true>,
  multi: Record<string, string[]>,
): Promise<number> {
  const asJson = !!flags["--json"];
  if (pos[0] === "apply") {
    if (!pos[1]) throw new UsageError("heal apply <ref> [--site S]");
    const r = await req(c, "POST", "/heal/apply", {
      cwd: Deno.cwd(), // the project's .keystand.json may tighten recipe_review
      ref: pos[1],
      site: typeof flags["--site"] === "string" ? flags["--site"] : undefined,
    });
    if (!r) return 1;
    return report(
      c,
      r[0],
      r[1],
      asJson,
      (d) => [`healed step ${d.step} of ${d.site}: ${d.note}`, `  saved ${d.saved}`],
    );
  }
  const site = pos[0];
  if (!site) throw new UsageError("heal <site> [--scope NAME=value] | heal apply <ref>");
  const r = await req(c, "POST", "/heal/run", {
    site,
    scope: scopeArg(multi),
    profile: typeof flags["--profile"] === "string" ? flags["--profile"] : undefined,
  });
  if (!r) return 1;
  const healBody = r[0] < 400 && r[1]?.status === "heal" ? forAgent(r[1], "heal") : r[1]; // §5.3
  const code = report(c, r[0], healBody, asJson, (d) =>
    d.status === "heal"
      ? [
        `${site}: step ${d.step} (${d.action}) found nothing; stopped before it${
          d.mint ? " (the mint: nothing was clicked)" : ""
        }`,
        `  it wanted: ${JSON.stringify(d.failedSelectors)}`,
        `# ${d.url}  epoch ${d.epoch}${d.hostile ? "  (HOSTILE PAGE)" : ""}`,
        `# ${UNTRUSTED_NOTICE}`,
        untrusted("heal", d.url, String(d.text ?? "")),
        "  pick the element: keystand heal apply <ref>",
      ]
      : [`${site}: ${d.status}${d.failedAt != null ? ` at step ${d.failedAt}` : ""}`]);
  return code || (r[1]?.status === "ok" ? 0 : r[1]?.status === "heal" ? 2 : 1);
}

/** keystand mcp: the MCP server on stdio (add it to Claude Code with `claude mcp add`). */
export async function cmdMcp(c: Ctx, flags: Record<string, string | true>): Promise<number> {
  const { McpServer } = await import("../mcp/server.ts");
  const ctx = {
    home: c.home,
    places: c.places,
    repo: c.repo,
    profile: typeof flags["--profile"] === "string" ? flags["--profile"] : env("PROFILE") ?? null,
    call: async (method: string, path: string, body?: unknown): Promise<[number, any]> => {
      try {
        return await call(c.home, method, path, body, 15 * 60 * 1000);
      } catch (e) {
        if (e instanceof HelperDown) return [0, null];
        throw e;
      }
    },
    brief: (site: string) => loadBrief({ ...c, err: () => {} }, site),
    // Phase 4: link/rotate/replace/discover/identify/track/get/where run in this process with --json (agent driver)
    cli: async (cmd: string, pos: string[], f: Record<string, string | true>, multi: Record<string, string[]> = {}) => {
      const lines: string[] = [];
      const cc: Ctx = { ...c, out: (s = "") => lines.push(s), err: () => {} };
      const p4 = await import("./phase4.ts");
      const lc = await import("./lifecycle.ts");
      const table: Record<string, () => Promise<number>> = {
        get: () => p4.cmdGet(cc, pos, f, multi),
        plan: async () => (await import("./plan.ts")).cmdPlan(cc, pos, f),
        where: () => p4.cmdWhere(cc, pos, f, multi),
        rotate: () => p4.cmdRotate(cc, pos, f, multi),
        link: () => lc.cmdLink(cc, pos, f),
        replace: () => lc.cmdReplace(cc, pos, f),
        discover: () => lc.cmdDiscover(cc, pos, f),
        identify: () => lc.cmdIdentify(cc, pos, f),
        track: () => lc.cmdTrack(cc, pos, f),
      };
      const run = table[cmd];
      if (!run) return { code: 1, json: { status: "error", error: `unknown command ${cmd}` } };
      let code: number;
      try {
        code = await run();
      } catch (x) {
        return { code: 1, json: { status: "error", error: (x as Error).message } };
      }
      const text = lines.join("\n");
      let json: unknown = null;
      try {
        json = JSON.parse(text);
      } catch {
        // several JSON documents (rotate of several keys): the last one
        const k = text.lastIndexOf("\n{");
        try {
          json = JSON.parse(k >= 0 ? text.slice(k + 1) : text);
        } catch {
          json = { status: code === 0 ? "ok" : "error", output: text.slice(0, 2000) };
        }
      }
      return { code, json };
    },
  };
  const srv = new McpServer(ctx, (m) => console.error(m));
  const enc = new TextEncoder();
  await srv.serve(Deno.stdin.readable, async (s) => {
    const b = enc.encode(s);
    let off = 0;
    while (off < b.length) off += await Deno.stdout.write(b.subarray(off));
  });
  return 0;
}

/** keystand webmcp mint <tool> (KEYSTAND_WEBMCP=1 on the helper; in a session; mint_approval decides). */
export async function cmdWebmcp(c: Ctx, pos: string[], flags: Record<string, string | true>): Promise<number> {
  if (pos[0] !== "mint" || !pos[1]) throw new UsageError("webmcp mint <tool name from the snapshot>");
  const r = await mintRequest(c, "/webmcp/mint", { tool: pos[1], cwd: Deno.cwd() }, !!flags["--json"]);
  if (!r) return 1;
  return report(c, r[0], r[1], !!flags["--json"], (d) => [
    d.status === "ok"
      ? `the site's tool made a key (${d.keyLength} chars); the extension holds it`
      : `${d.status}: ${d.why ?? ""}`,
  ]);
}
