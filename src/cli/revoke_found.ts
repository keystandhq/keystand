// `keystand revoke --site <site> --discovered`: a walk-through for the keys Keystand did NOT make (the rows
// `keystand discover` recorded, origin "discovered"). Decided by the maintainer 2026-12-17; docs/settings.md, docs/cli.md.
//   1. runs `discover <site>` (read-only: nothing on the site changes);
//   2. lists the live found keys: name, the mask as the site shows it, created / last used when known, and whether
//      Keystand can revoke it (pinned by the site's own key id) or you must "revoke by hand";
//   3. at a real terminal, asks y/N for each revocable key (the card says how long ago it was used and that apps
//      using it will stop working), revokes the ones you accept ONE AT A TIME through the normal `revoke` path
//      (every row-identity check there), and never retries one.
// An agent (--json, or no terminal) gets the list and needs_human (exit 2); nothing is revoked.
// A standing setting (revoke_approval) never answers these questions.
import { dumps } from "../core/pyjson.ts";
import { ledgerFor } from "../core/db.ts";
import { forAgent, human, result } from "../core/result.ts";
import { resolveRecipe } from "../core/resolve.ts";
import { foundKeyCard, isFoundKey, lastUsedMs, quietFor30Days } from "../helper/sitekeys.ts";
import { siteLabel } from "../core/labels.ts";
import { type Ctx, UsageError } from "./next.ts";
import { cmdRevoke, driverOf } from "./phase4.ts";
import { cmdDiscover } from "./lifecycle.ts";

type Obj = Record<string, any>;
type Flags = Record<string, string | true>;

/** The seams a test replaces: who is at the keyboard, the questions, discover and the one-key revoke. */
export const io = {
  isHuman: (f: Flags): boolean => driverOf(f) === "human",
  ask: (q: string): string | null => prompt(q),
  /** discover <site> with its output swallowed: its exit code */
  discover: async (c: Ctx, site: string, f: Flags): Promise<number> => {
    const quiet: Ctx = { ...c, ui: null, uiErr: null, out: () => {}, err: () => {} };
    const flags: Flags = typeof f["--account"] === "string" ? { "--account": f["--account"] } : {};
    return await cmdDiscover(quiet, [site], flags);
  },
  /** the normal revoke of one key, already confirmed at this terminal */
  revoke: async (c: Ctx, e: Obj): Promise<{ exit: number; said: string }> => {
    const said: string[] = [];
    const quiet: Ctx = { ...c, ui: null, uiErr: null, out: () => {}, err: (s) => said.push(s) };
    const exit = await cmdRevoke(quiet, [e.id], { "--yes": true }, { confirmedAtTty: true });
    return { exit, said: said.join(" ").replace(/\s+/g, " ").trim().slice(0, 200) };
  },
  keysPage: async (c: Ctx, e: Obj): Promise<string | null> => {
    const l = e.siteRecord?.listUrl;
    if (typeof l === "string" && /^https:\/\//.test(l)) return l;
    try {
      const [r] = await resolveRecipe(String(e.site), c.places);
      return typeof r?.keysPage === "string" ? r.keysPage : null;
    } catch {
      return null;
    }
  },
};

export interface FoundRow {
  id: string;
  site: string;
  account: string | null;
  name: string | null;
  /** the mask exactly as the site shows it */
  display: string | null;
  created: string | null;
  lastUsed: string | null;
  /** days since the site says it was used; null = never or not said */
  usedDaysAgo: number | null;
  /** pinned by the site's own key id: Keystand can revoke it once you say yes; else revoke it by hand */
  revocable: boolean;
  recentUse: boolean;
  outcome?: "revoked" | "skipped" | "declined" | "revoke-by-hand";
  detail?: string;
}

const day = (v: unknown): string | null => {
  const s = typeof v === "string" ? v : typeof (v as Obj)?.at === "string" ? (v as Obj).at : null;
  return s ? s.slice(0, 10) : null;
};

/** The live found keys of one site (and account), as rows to show. Pure over the entries. */
export function foundRows(entries: Obj[], site: string, account: string | null, nowMs = Date.now()): FoundRow[] {
  return entries
    .filter((e) =>
      e.site === site && isFoundKey(e) && e.status === "active" && (account === null || (e.account ?? null) === account)
    )
    .map((e) => {
      const lu = lastUsedMs(e);
      return {
        id: e.id,
        site: e.site,
        account: e.account ?? null,
        name: siteLabel(e) || e.label || null,
        display: e.siteRecord?.display ?? null,
        created: day(e.row?.createdOnSite),
        lastUsed: lu === null ? null : lu === 0 ? "never" : new Date(lu).toISOString().slice(0, 10),
        usedDaysAgo: lu === null || lu === 0 ? null : Math.max(0, Math.floor((nowMs - lu) / 86400000)),
        revocable: typeof e.siteRecord?.siteKeyId === "string" && e.siteRecord.siteKeyId !== "",
        recentUse: !quietFor30Days(lu, nowMs),
      };
    });
}

const line = (r: FoundRow) =>
  `${r.name ?? "(no name)"}  ${r.display ?? "(no mask shown)"}  created ${r.created ?? "?"}  last used ${
    r.lastUsed ?? "not shown"
  }  ${r.revocable ? "revocable" : "revoke by hand (the site shows no id Keystand can pin the row by)"}`;

export async function cmdRevokeFound(c: Ctx, pos: string[], f: Flags): Promise<number> {
  const site = typeof f["--site"] === "string" ? f["--site"] : null;
  if (!site || pos.length) throw new UsageError("revoke --site <site> --discovered [--account A] [--json]");
  const account = typeof f["--account"] === "string" ? f["--account"] : null;
  const asJson = !!f["--json"];
  const finish = (status: "ok" | "partial" | "needs_human" | "error", rows: FoundRow[], o: Obj, text: string[]) => {
    const res = Object.assign(result(status, { action: o.action ?? "revoke-discovered", site, ...o }), {
      schema: "keystand.revoke-found/1",
      keys: rows,
    });
    if (asJson) c.out(dumps(forAgent(res), { indent: 2 }));
    else {
      for (const t of text) c.out(t);
      if (res.error) c.err(`keystand: ${res.error}`);
    }
    return res.exit;
  };

  const dx = await io.discover(c, site, f);
  if (dx !== 0) {
    return finish("error", [], {
      action: "refused",
      error: `couldn't read ${site}'s keys page (discover exited ${dx}); sign in to ${site} in Chrome and try again`,
    }, []);
  }
  const lg = ledgerFor(c.home);
  let entries: Obj[];
  try {
    entries = await lg.load();
  } finally {
    (lg as any).close?.();
  }
  const rows = foundRows(entries, site, account);
  const text = rows.length
    ? [`${site}: ${rows.length} key(s) Keystand didn't make:`, ...rows.map((r) => `  ${line(r)}`)]
    : [`${site}: no live keys that Keystand didn't make.`];
  if (!rows.length) return finish("ok", rows, { action: "nothing-to-revoke" }, text);

  if (!io.isHuman(f)) {
    return finish("needs_human", rows, {
      action: "listed",
      error: "revoking keys you made yourself needs you at a terminal: nothing was revoked",
      human: human(
        `Show the user this list. They run it in a terminal and answer y/N for each key`,
        `keystand revoke --site ${site} --discovered`,
      ),
    }, text);
  }

  for (const t of text) c.out(t);
  c.out("Revoking can't be undone. For each key you'll see when the site says it was last used.");
  const byId = new Map(entries.map((e) => [e.id, e]));
  let revoked = 0, failed = false, byHand = 0;
  for (const r of rows) {
    const e = byId.get(r.id)!;
    if (!r.revocable) {
      r.outcome = "revoke-by-hand";
      byHand++;
      const page = await io.keysPage(c, e);
      c.out(`revoke by hand: ${r.name ?? r.id}${page ? `  delete it on ${page}` : ""}`);
      continue;
    }
    const card = foundKeyCard(e);
    c.out("");
    c.out(card.title);
    c.out(`  ${card.detail}`);
    const a = (io.ask(`Revoke this key on ${site}? [y/N] `) ?? "").trim().toLowerCase();
    if (a !== "y" && a !== "yes") {
      r.outcome = "skipped";
      c.out("  skipped");
      continue;
    }
    let out: { exit: number; said: string };
    try {
      out = await io.revoke(c, e);
    } catch (x) {
      out = { exit: 1, said: x instanceof Error ? x.message.slice(0, 160) : "failed" };
    }
    if (out.exit === 0 || out.exit === 3) {
      r.outcome = "revoked";
      revoked++;
      c.out(`  revoked${out.exit === 3 ? " (some store copies pending: keystand sync)" : ""}`);
    } else {
      // a refusal or a failure is final: never retried
      r.outcome = "revoke-by-hand";
      r.detail = out.said || "the revoke was refused or failed";
      byHand++;
      if (out.exit === 1) failed = true;
      const page = await io.keysPage(c, e);
      c.out(`  not revoked: ${r.detail}`);
      c.out(`  ${page ? `delete it on ${page}` : `delete it on ${site}'s keys page`} if you're sure`);
    }
  }
  c.out("");
  c.out(`${revoked} revoked, ${rows.length - revoked - byHand} skipped, ${byHand} to do by hand.`);
  return finish(failed ? "partial" : "ok", rows, { action: "revoke-discovered" }, []);
}
