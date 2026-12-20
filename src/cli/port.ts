// The last keystand-py commands, ported so nobody needs the Python build: `cloudflare setup`, `recipes`, `sites`,
// `list --check` (in main.ts), `recipe rm|submit|pull|bundle`, `recipe test --all`, `reload`, and `gmail` (a
// pointer to the in-extension `gmail-code` route; D27). Output matches keystand-py where the two are comparable
// (tests/deno/port_test.ts).
import * as fs from "../core/fs.ts";
import { join, resolve } from "../core/path.ts";
import { dumps } from "../core/pyjson.ts";
import { pyMatch, SITE_RE } from "../core/patterns.ts";
import { listRecipes, resolveRecipe } from "../core/resolve.ts";
import { scrubRecipe } from "../core/scrub.ts";
import { FeedError, verifyBundle } from "../core/feed.ts";
import { result } from "../core/result.ts";
import { ConfigError } from "../core/config.ts";
import { env } from "../core/compat.ts";
import { closeFlow, flowFor } from "../helper/phase4.ts";
import type { Flow } from "../helper/flow.ts";
import { Secret } from "../helper/stores/base.ts";
import { cloudflareDetector, emit, requestGet } from "./phase4.ts";
import { call, cmdRecipeTest, type Ctx, HelperDown, loginLines, UsageError } from "./next.ts";

type Flags = Record<string, string | true>;
const str = (f: Flags, k: string) => (typeof f[k] === "string" ? f[k] as string : null);

export const ISSUES_REPO = "keystandhq/keystand"; // where share/report/request issues go (keystand-py ISSUES_REPO)

/** Python urllib.parse.quote_plus(s, safe=""): only A-Z a-z 0-9 _ . - ~ stay, space -> '+'. */
export function quotePlus(s: string): string {
  return [...new TextEncoder().encode(s)].map((b) => {
    const ch = String.fromCharCode(b);
    if (/[A-Za-z0-9_.~-]/.test(ch)) return ch;
    if (b === 0x20) return "+";
    return "%" + b.toString(16).toUpperCase().padStart(2, "0");
  }).join("");
}

/** keystand-py issue_url: a prefilled GitHub issue form. */
export function issueUrl(template: string, title: string, fields: Record<string, unknown>): string {
  const q: Array<[string, string]> = [["template", template], ["title", title]];
  for (const [k, v] of Object.entries(fields)) if (v !== null && v !== undefined) q.push([k, String(v)]);
  return `https://github.com/${ISSUES_REPO}/issues/new?` +
    q.map(([k, v]) => `${quotePlus(k)}=${quotePlus(v)}`).join("&");
}

/** keystand-py submit_url: [url, fits]; without the JSON when it would be too long for a link. */
export function submitUrl(site: string, scrubbed: unknown, limit = 7000): [string, boolean] {
  const body = dumps(scrubbed, { indent: 2, ensureAscii: false });
  const u = issueUrl("recipe-submission.yml", `[recipe] ${site}`, { site, recipe: body });
  return u.length <= limit ? [u, true] : [issueUrl("recipe-submission.yml", `[recipe] ${site}`, { site }), false];
}

// ---------- recipes / sites ----------
/** `keystand recipes`: site names only (alias of `recipe list`). */
export async function cmdRecipes(c: Ctx): Promise<number> {
  const rows = await listRecipes(c.places);
  c.out(rows.map((x) => x.site).join("\n") || "(none)");
  return 0;
}

/** `keystand sites test <site>|--all` = `recipe test`; `keystand sites` alone = `recipes`. */
export async function cmdSites(c: Ctx, pos: string[], f: Flags, m: Record<string, string[]>): Promise<number> {
  if (pos[0] !== "test") return await cmdRecipes(c);
  return await cmdRecipeTestAll(c, pos.slice(1), f, m);
}

/** `recipe test <site>` or `--all` (every site with a recipe, one after another; the worst exit code wins). */
export async function cmdRecipeTestAll(
  c: Ctx,
  pos: string[],
  f: Flags,
  m: Record<string, string[]>,
): Promise<number> {
  if (!f["--all"]) return await cmdRecipeTest(c, pos, f, m);
  let worst = 0;
  for (const x of await listRecipes(c.places)) worst = Math.max(worst, await cmdRecipeTest(c, [x.site], f, m));
  return worst;
}

// ---------- recipe rm / submit ----------
export async function cmdRecipeRm(c: Ctx, pos: string[]): Promise<number> {
  const site = pos[0];
  if (!site) throw new UsageError("recipe rm <site>");
  const f = join(c.places.userRecipes, `${site}.json`);
  if (!pyMatch(SITE_RE, site) || !(await fs.exists(f))) {
    c.err(`keystand: you have no own recipe for ${site} (nothing to remove)`);
    return 1;
  }
  await fs.remove(f);
  const [r, meta] = await resolveRecipe(site, c.places);
  c.out(`keystand: removed ${f}. ` + (r ? `Now using the ${meta!.source} recipe.` : "No other recipe for it."));
  c.out("keystand: if you also learned it in the popup, delete it there too (✕ next to the site).");
  return 0;
}

export async function cmdRecipeSubmit(c: Ctx, pos: string[]): Promise<number> {
  const site = pos[0];
  if (!site) throw new UsageError("recipe submit <site>");
  const f = join(c.places.userRecipes, `${site}.json`);
  if (!pyMatch(SITE_RE, site) || !(await fs.exists(f))) {
    c.err(`keystand: you have no own recipe for ${site} in ${c.places.userRecipes}`);
    return 1;
  }
  const s = scrubRecipe(JSON.parse(await fs.readText(f)));
  c.out("This is exactly what would be shared (scrubbed; review it):\n");
  c.out(dumps(s, { indent: 2, ensureAscii: false }));
  const [u, fits] = submitUrl(site, s);
  c.out(
    "\nNothing is sent until you submit the issue. The maintainer re-verifies it in their own account; " +
      "nothing submitted is signed as-is.",
  );
  c.out(fits ? `Open: ${u}` : `The recipe is too long for a link: open ${u} and paste the JSON above into the form.`);
  return 0;
}

// ---------- recipe pull / bundle ----------
/** `recipe pull [--snapshot DIR]`: the helper fetches and verifies the signed feed; --snapshot copies the verified
 * cache (releases: extension/). */
export async function cmdRecipePull(c: Ctx, f: Flags): Promise<number> {
  let st: number, d: any;
  try {
    [st, d] = await call(c.home, "POST", "/feed/pull", {});
  } catch (x) {
    if (!(x instanceof HelperDown)) throw x;
    c.err("keystand: Keystand isn't running. Start it: keystand start");
    return 1;
  }
  if (st >= 400) {
    c.err(`keystand: ${d?.error ?? `helper said ${st}`}`);
    return 1;
  }
  c.out(`keystand: feed ${d.status}` + (d.version ? `: version ${d.version}` : "") + (d.error ? ` (${d.error})` : ""));
  if (d.status === "disabled") {
    c.err("keystand: no trusted feed key yet; paste the real public key into TRUSTED_KEYS first");
    return 1;
  }
  const snap = str(f, "--snapshot");
  if (snap) {
    const src = join(c.places.feedDir, "recipes.json");
    let ver: unknown;
    try {
      ver = (await verifyBundle(await fs.readBytes(src), await fs.readBytes(src + ".sig"))).version;
    } catch {
      c.err("keystand: no verified feed in the cache to snapshot");
      return 1;
    }
    const dst = resolve(snap);
    fs.allow(dst);
    await fs.mkdirp(dst);
    for (const name of ["recipes.json", "recipes.json.sig"]) {
      await fs.writeBytes(join(dst, name), await fs.readBytes(join(c.places.feedDir, name)));
    }
    c.out(`keystand: snapshot version ${ver} copied to ${snap}/recipes.json(.sig)`);
  }
  return d.ok ? 0 : 1;
}

/** `recipe bundle [--out dist] [--include-drafts] [--version YYYYMMDDHHMM] [--commit SHA]`: the unsigned feed file
 * (tools/feed_publish.ts builds and signs it). Python takes the version and commit from git; this build never runs
 * git, so a reproducible release passes both. */
export async function cmdRecipeBundle(c: Ctx, f: Flags): Promise<number> {
  if (!c.repo) {
    c.err("keystand: recipe bundle runs in a Keystand checkout (it bundles the repo's recipes/)");
    return 1;
  }
  const v = str(f, "--feed-version"); // main.ts renames this command's --version
  if (v !== null && !/^\d{12}$/.test(v)) throw new UsageError("--version YYYYMMDDHHMM");
  const pub = await import("../../tools/feed_publish.ts");
  let built: { bytes: Uint8Array; bundle: any };
  try {
    built = await pub.buildBundle({
      recipesDir: join(c.repo, "recipes"),
      includeDrafts: !!f["--include-drafts"],
      ...(v ? { version: Number(v) } : {}),
      ...(str(f, "--commit") ? { commit: str(f, "--commit")! } : {}),
    });
  } catch (x) {
    if (x instanceof FeedError) {
      c.err(`keystand: bundle failed: ${x.message}`);
      return 1;
    }
    throw x;
  }
  const outDir = str(f, "--out") ?? "dist";
  const dst = resolve(outDir);
  fs.allow(dst);
  await fs.mkdirp(dst);
  await fs.writeBytes(join(dst, "recipes.json"), built.bytes);
  const sites = Object.keys(built.bundle.recipes).sort();
  c.out(
    `keystand: wrote ${join(outDir, "recipes.json")}: version ${built.bundle.version}, ${sites.length} recipes ` +
      `(${sites.join(", ")})`,
  );
  return 0;
}

// ---------- the rest of the drive surface (session-bound; src/helper/drive.ts) ----------
const DRIVE_USAGE: Record<string, string> = {
  readkey: "readkey [--prefix P] [--var V] [--env F] [--to T] [--label L]  (after `click <ref> --mint`)",
  rowclick:
    "rowclick <site key id> <button text> [--confirm TEXT|NONE] [--name KEYNAME]  (ids from keystand rows; an id the row shows only as text needs --name, the key's name in that row)",
  openlink: "openlink <link text>  (only to a URL on the session's domains)",
  closetabs: "closetabs [host,host...]  (hosts on the session's domains; default: all of them)",
};

/** readkey | rowclick | openlink | tabs | closetabs | tidytabs | clear, in the current drive session. */
export async function cmdDriveExtra(c: Ctx, cmd: string, pos: string[], f: Flags): Promise<number> {
  const asJson = !!f["--json"];
  const b: Record<string, unknown> = {};
  if (str(f, "--profile")) b.profile = str(f, "--profile");
  if (str(f, "--session")) b.session = str(f, "--session"); // a named session: this agent's own tab
  if (cmd === "rowclick") {
    if (pos.length < 2) throw new UsageError(DRIVE_USAGE.rowclick);
    [b.siteKeyId, b.text] = pos;
    if (str(f, "--confirm")) b.confirm = str(f, "--confirm");
    if (str(f, "--name")) b.name = str(f, "--name");
    if (/\b(delete|revoke|remove|destroy|disable|deactivate|rotate|regenerate|roll)\b/i.test(pos[1])) {
      c.err("keystand: waiting for Approve in the Keystand popup…");
    }
  }
  if (cmd === "openlink") {
    if (!pos[0]) throw new UsageError(DRIVE_USAGE.openlink);
    b.text = pos.join(" ");
  }
  if (cmd === "closetabs" && pos[0]) b.hosts = pos[0].split(",").map((h) => h.trim()).filter(Boolean);
  let fl = null;
  if (cmd === "readkey") {
    for (const k of ["--prefix", "--var", "--to", "--label", "--key-regex"]) if (str(f, k)) b[k.slice(2)] = str(f, k);
    b.env = resolve(str(f, "--env") ?? ".env");
    try {
      fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
      b.fwd_env = (await import("./phase4.ts")).forwardedEnv(fl);
    } catch (x) {
      if (!(x instanceof ConfigError)) throw x;
      return emit(c, result("error", { error: `~/.keystand/config.json: ${x.message}` }), asJson);
    } finally {
      if (fl) closeFlow(fl);
    }
  }
  let st: number, d: any;
  try {
    [st, d] = await call(c.home, "POST", `/drive/${cmd}`, b, 200_000);
  } catch (x) {
    if (!(x instanceof HelperDown)) throw x;
    c.err("keystand: Keystand isn't running. Start it: keystand start");
    return 1;
  }
  if (cmd === "readkey" && st === 200 && d?.result) return emit(c, d.result, asJson); // never the key
  if (st >= 400) {
    if (asJson) c.out(JSON.stringify({ ok: false, status: st, ...(d ?? {}) }, null, 2));
    else c.err(`keystand: ${d?.error ?? `helper said ${st}`}`);
    return st === 409 || st === 403 ? 2 : 1;
  }
  if (asJson) c.out(JSON.stringify(d, null, 2));
  else if (d?.status === "login") { for (const l of loginLines(d)) c.out(l); }
  else if (cmd === "tabs") {
    for (const t of d.tabs ?? []) {
      c.out(`${t.work ? "*" : " "} ${t.host}${t.path}  ${t.title}${t.active ? " (active)" : ""}`);
    }
    if (!d.tabs?.length) c.out("(no tabs on this session's domains)");
  } else if (cmd === "closetabs" || cmd === "tidytabs") c.out(`closed ${d.closed?.length ?? 0} tab(s)`);
  else c.out(JSON.stringify(d, null, 2));
  return 0;
}

/** `keystand save <site> [--var V]`: write the user recipe from this session. On keystand that is the learn
 * session's recording (`learn finish`): steps come from snapshot refs, the mint from `learn mint`. */
export async function cmdSave(c: Ctx, pos: string[], f: Flags): Promise<number> {
  const site = pos[0];
  if (!site) throw new UsageError("save <site> [--var ENV_VAR]");
  let st: number, d: any;
  try {
    [st, d] = await call(c.home, "GET", "/learn");
  } catch (x) {
    if (!(x instanceof HelperDown)) throw x;
    c.err("keystand: Keystand isn't running. Start it: keystand start");
    return 1;
  }
  if (st !== 200) {
    c.err(
      "keystand: save writes what a learn session recorded: keystand learn start <site>, then open/snapshot/click/" +
        "fill, learn mint <ref>, and save (= learn finish)",
    );
    return 1;
  }
  if (d.site !== site) {
    c.err(`keystand: this session is learning ${d.site}, not ${site}`);
    return 1;
  }
  const { cmdLearn } = await import("./next.ts");
  return await cmdLearn(c, ["finish"], { ...f, ...(str(f, "--var") ? { "--env-var": str(f, "--var")! } : {}) });
}

// ---------- reload ----------
/** `keystand reload`: the paired extension reloads itself (picks up code changes). */
export async function cmdReload(c: Ctx, f: Flags): Promise<number> {
  const prof = str(f, "--profile") ?? env("PROFILE") ?? null;
  let st: number, d: any;
  try {
    [st, d] = await call(c.home, "POST", "/reload", prof ? { profile: prof } : {}, 30_000);
  } catch (x) {
    if (!(x instanceof HelperDown)) throw x;
    c.err("keystand: Keystand isn't running. Start it: keystand start");
    return 1;
  }
  if (st >= 400) {
    c.err(`keystand: ${d?.error ?? `helper said ${st}`}`);
    return 1;
  }
  c.out(dumps(d, { indent: 2 }));
  return 0;
}

/** `keystand unstick`: cancel the job the extension is stuck on (or running); if it stays busy, reload the extension. */
export async function cmdUnstick(c: Ctx, f: Flags): Promise<number> {
  const prof = str(f, "--profile") ?? env("PROFILE") ?? null;
  let st: number, d: any;
  try {
    [st, d] = await call(c.home, "POST", "/extension/unstick", {
      ...(prof ? { profile: prof } : {}),
      ...(f["--now"] ? { force: true } : {}),
    }, 60_000);
  } catch (x) {
    if (!(x instanceof HelperDown)) throw x;
    c.err("keystand: Keystand isn't running. Start it: keystand start");
    return 1;
  }
  if (f["--json"]) {
    c.out(dumps(d, { indent: 2 }));
    return st >= 400 ? 1 : 0;
  }
  if (st >= 400 && !d?.action) {
    c.err(`keystand: ${d?.error ?? `helper said ${st}`}`);
    return 1;
  }
  const what: Record<string, string> = {
    none: "nothing to do: the extension is idle (or not connected)",
    busy: `the extension is busy, not stuck (${d?.job ?? "a job"}, ${
      d?.busyFor ?? "?"
    } s): it is someone's work in progress. keystand unstick --now cancels it anyway`,
    aborted: `cancelled the stuck ${d?.job ?? "job"}; the extension is free again`,
    reloaded: `the cancel did not free it, so the extension was reloaded; it is back and idle`,
    failed: `could not free it: ${d?.hint ?? "restart Chrome"}`,
  };
  c.out(`${d?.profile ?? ""}: ${what[d?.action] ?? dumps(d)}`.trim());
  return d?.action === "failed" ? 1 : 0;
}

// ---------- gmail (D27) ----------
/** keystand-py `gmail connect|check|status|disconnect` was a Gmail API client (your own Google OAuth client, a
 * refresh token in the Keychain). keystand doesn't port it: the extension's `gmailCode` route reads the newest
 * verification code from the profile's own, already signed-in Gmail with no OAuth setup, no stored Google token and
 * no network permission for Google APIs in this binary. */
export const GMAIL_POINTER = "keystand: there is no `gmail` command in this build (no Google OAuth client or " +
  "stored Gmail token). On a site's sign-in page, `keystand signin --route email` reads the emailed code and types " +
  "it itself; a recipe's `gmailCode` step does the same.";

export function cmdGmail(c: Ctx): number {
  c.err(GMAIL_POINTER);
  return 2;
}

// ---------- cloudflare setup ----------
/** A line from the terminal without echo (stdin when it isn't one). Never printed, never logged. */
export async function readHidden(promptText: string): Promise<Secret | null> {
  const buf: number[] = [];
  const one = new Uint8Array(1);
  const tty = Deno.stdin.isTerminal();
  if (tty) {
    Deno.stderr.writeSync(new TextEncoder().encode(promptText));
    Deno.stdin.setRaw(true);
  }
  try {
    for (;;) {
      const n = await Deno.stdin.read(one);
      if (n === null || one[0] === 10 || (tty && one[0] === 13)) break;
      if (tty && one[0] === 3) return null; // Ctrl-C
      if (tty && (one[0] === 127 || one[0] === 8)) buf.pop();
      else buf.push(one[0]);
    }
  } finally {
    if (tty) {
      Deno.stdin.setRaw(false);
      Deno.stderr.writeSync(new TextEncoder().encode("\n"));
    }
  }
  const s = new TextDecoder().decode(new Uint8Array(buf)).trim();
  buf.fill(0);
  return s ? new Secret(s) : null;
}

/** Can the Cloudflare token creator be pasted here? Only by a person at a terminal: stdin is one (an agent's pipe is
 * never read for it). */
export function canPromptHere(): boolean {
  try {
    return Deno.stdin.isTerminal();
  } catch {
    return false;
  }
}

/** `keystand get cloudflare ...` (src/helper/apimint/cloudflare.ts getWithCreator): the requested token through the
 * API; with no token creator for this Cloudflare login, the creator first (the browser recipe, delivered only to the
 * recovery store; `--paste`: a person's hidden prompt), in the same command. `--label keystand-token-creator` makes
 * or checks the creator alone. */
export async function cloudflareGet(
  c: Ctx,
  fl: Flow,
  f: Flags,
  m: Record<string, string[]>,
  o: { label: string | null; keyId: string | null },
): Promise<Record<string, unknown>> {
  const cf = await import("../helper/apimint/cloudflare.ts");
  const account = str(f, "--account");
  const prof = str(f, "--profile") ?? env("PROFILE") ?? null;
  const rec = fl.cfg.recovery();
  const browser = async () => {
    if (!rec) return result("error", { site: "cloudflare", error: "no recovery store (Keychain / secret-tool)" });
    return await requestGet(c, fl, cf.SITE, {
      env: join(Deno.cwd(), ".env"),
      var: cf.CREATOR_VAR,
      to: rec, // the creator lives only in the recovery store (the helper enforces it too)
      label: cf.CREATOR_LABEL,
      profile: prof,
      ...(account && account.includes("@") ? { account } : {}), // a login routes the Chrome profile
    }, true);
  };
  return await cf.getWithCreator(fl, {
    perms: m["--perm"] ?? [],
    scope: m["--scope"] ?? [],
    env: str(f, "--env") ?? ".env",
    varName: str(f, "--var"),
    isNew: !!f["--new"],
    to: str(f, "--to"),
    cwd: Deno.cwd(),
    label: o.label,
    keyId: o.keyId,
    format: str(f, "--format"),
    account, // one token creator per Cloudflare login
    hints: [prof],
    preset: str(f, "--preset"), // no --perm and no --preset: the wrangler preset
    // a creator that can't list accounts: read the account id from dash.cloudflare.com in its Chrome profile
    detectAccounts: cloudflareDetector(c, prof),
    browser,
    paste: !!f["--paste"],
    canPrompt: canPromptHere(),
    readToken: () => readHidden("Cloudflare token-creator token (hidden): "),
    say: (msg: string) => c.err(`keystand: ${msg}`),
  });
}

/** The deprecated `cloudflare setup` says this once, then runs the creator stage of `get cloudflare`. */
export const SETUP_DEPRECATED =
  "keystand: `cloudflare setup` is deprecated: use `keystand get cloudflare ...` (it makes " +
  "the token creator first when there is none; `--label keystand-token-creator` makes or checks only the creator)";

/** `keystand cloudflare setup [--paste] [--account LOGIN|ACCOUNT] [--json]` (deprecated alias of
 * `keystand get cloudflare --label keystand-token-creator ...`) and `keystand cloudflare ids`. */
export async function cmdCloudflare(c: Ctx, pos: string[], f: Flags): Promise<number> {
  if (pos[0] !== "setup" && pos[0] !== "ids") {
    throw new UsageError(
      "cloudflare ids [--account LOGIN] [--json] (the token creator: keystand get cloudflare ...)",
    );
  }
  const asJson = !!f["--json"];
  if (pos[0] === "setup") c.err(SETUP_DEPRECATED);
  let fl;
  try {
    fl = await flowFor(c.home, { cwd: Deno.cwd(), places: c.places });
  } catch (x) {
    if (x instanceof ConfigError) {
      return emit(c, result("error", { site: "cloudflare", error: `~/.keystand/config.json: ${x.message}` }), asJson);
    }
    throw x;
  }
  try {
    const cf = await import("../helper/apimint/cloudflare.ts");
    const account = str(f, "--account");
    if (pos[0] === "ids") {
      const detectAccounts = cloudflareDetector(c, str(f, "--profile") ?? env("PROFILE") ?? null);
      const acct = account && account.includes("@") ? account : undefined;
      return emit(c, await cf.cliIds(new cf.Cloudflare(fl, { detectAccounts, account: acct })), asJson);
    }
    return emit(c, await cloudflareGet(c, fl, f, {}, { label: cf.CREATOR_LABEL, keyId: null }), asJson);
  } finally {
    closeFlow(fl);
  }
}
