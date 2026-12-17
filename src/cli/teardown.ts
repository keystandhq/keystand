// `keystand teardown`: tear down Keystand on this machine: revoke the keys it made and remove its data (only when you ask).
//   keystand teardown                 a dry run: lists every live key Keystand made, what else would go, changes nothing
//   keystand teardown --revoke-keys   after one `yes` at a terminal: revokes each Keystand-made key on its site, one
//                                      at a time, through the normal `revoke` path (every gate it has), which also
//                                      clears that key's store copies by the usual rules (marker + ledger id, hash)
//   keystand teardown --remove-data   after a second `yes`: the login start, Playwright token and ~/.keystand files
//                                      Keystand wrote (anything else in that folder stays)
// Never forced: a key `revoke` refuses is listed as "revoke by hand" with its keys page and left as it is; a key Keystand
// only found (discovered) or was given (imported) is never revoked; a revoke is never retried. Never --json or an agent
// for the destructive parts (exit 2, nothing done). Docs: docs/teardown.md.
import * as fs from "../core/fs.ts";
import { dirname, join } from "../core/path.ts";
import { homeDir } from "../core/platform.ts";
import { ledgerFor } from "../core/db.ts";
import { dumps } from "../core/pyjson.ts";
import { forAgent, human, result } from "../core/result.ts";
import { resolveRecipe } from "../core/resolve.ts";
import { originOf } from "../helper/sitekeys.ts";
import { autostartOff, autostartState } from "./autostart.ts";
import { revokePlaywright } from "./browser.ts";
import { type Ctx, UsageError } from "./next.ts";
import { cmdRevoke, driverOf } from "./phase4.ts";

type Obj = Record<string, any>;
type Flags = Record<string, string | true>;

/** The names in ~/.keystand that Keystand itself writes (the helper, ledger, config, feed, recipes, logs). Anything else
 * in that folder (a maintainer's signing keys, your own notes) is not ours and stays. */
export const OURS =
  /^(briefs|browser\.json|classifier-shadow\.jsonl|cloudflare\.json|config\.json(\.bak.*)?|consents\.json|devlog.*|feed|helper\.log|keystand\.db.*|keyrack\.db.*|keygal\.db.*|learn|ledger\.json.*|next|playwright\.json|profiles\.json|recipes|run|setup\.json|sites\.json|telemetry\.json.*|tour)$/;

/** The seams a test replaces: who is at the keyboard, the questions, the revoke, the login start and the keys page. */
export const io = {
  isHuman: (f: Flags): boolean => driverOf(f) === "human",
  ask: (q: string): string | null => prompt(q),
  /** the normal revoke of one key: its exit code and the one line it said (never a value) */
  revoke: async (c: Ctx, e: Obj): Promise<{ exit: number; said: string }> => {
    const said: string[] = [];
    const quiet: Ctx = { ...c, ui: null, uiErr: null, out: () => {}, err: (s) => said.push(s) };
    const exit = await cmdRevoke(quiet, [e.id], { "--yes": true });
    return { exit, said: said.join(" ").replace(/\s+/g, " ").trim().slice(0, 200) };
  },
  autostartState,
  autostartOff,
  forgetPlaywright: (c: Ctx): Promise<number> => revokePlaywright(c),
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
  /** the data folder Keystand uses (c.home), and the old-name links that point at it */
  legacyLinks: (c: Ctx): string[] => {
    const h = homeDir();
    return h ? [".keyrack", ".keygal"].map((n) => join(h, n)).filter((p) => p !== c.home) : [];
  },
};

const live = (e: Obj) => !["revoked", "gone"].includes(e.status);

interface Row {
  id: string;
  site: string;
  label: string | null;
  account: string | null;
  stores: string[];
  /** revoke: will be tried; skip: never revoked, with why */
  plan: "revoke" | "skip";
  why?: string;
  /** what happened (after --revoke-keys) */
  outcome?: "revoked" | "revoke-by-hand";
  detail?: string;
  keysPage?: string | null;
}

export function planKeys(entries: Obj[]): Row[] {
  return entries.filter(live).map((e) => {
    const origin = originOf(e);
    const row: Row = {
      id: e.id,
      site: e.site,
      label: e.label ?? null,
      account: e.account ?? null,
      stores: [...new Set<string>((e.pointers ?? []).map((p: Obj) => String(p.store)))].sort(),
      plan: "revoke",
    };
    if (origin === "discovered" || e.valueKnown === false) {
      row.plan = "skip";
      row.why = "Keystand only found this key, you made it: never revoked";
    } else if (origin !== "created") {
      row.plan = "skip";
      row.why = "Keystand didn't make this key (imported or adopted): left alone";
    }
    return row;
  });
}

const line = (r: Row) =>
  `${r.id}  ${r.site}  ${r.label ?? "(no label)"}${r.account ? `  ${r.account}` : ""}` +
  (r.stores.length ? `  in: ${r.stores.join(", ")}` : "");

async function dataPlan(c: Ctx): Promise<{ remove: string[]; keep: string[]; links: string[] }> {
  fs.allow(c.home);
  const ents = (await fs.readDir(c.home)) ?? [];
  const remove = ents.filter((e) => OURS.test(e.name)).map((e) => e.name);
  const keep = ents.filter((e) => !OURS.test(e.name)).map((e) => e.name);
  const links: string[] = [];
  for (const l of io.legacyLinks(c)) {
    fs.allow(dirname(l));
    if (await fs.isSymlink(l)) links.push(l);
  }
  return { remove, keep, links };
}

/** How to uninstall the program itself, per install route (the one place that word belongs). */
export const BINARY_HELP = [
  "Homebrew:  brew uninstall keystand",
  "npm:       npm uninstall -g keystand",
  "curl:      rm ~/.local/bin/keystand ~/.local/bin/keystand-helper ~/.local/bin/keystand-playwright   (or the folder you set with KEYSTAND_INSTALL_DIR)",
  "Windows:   delete %LOCALAPPDATA%\\Keystand, then remove %LOCALAPPDATA%\\Keystand\\bin from your user PATH",
  "Chrome:    chrome://extensions, find Keystand, Remove (Load-unpacked or Web Store, same)",
  "Check:     macOS: security find-generic-password -s keystand   (no 'keystand' item should be left)",
];

export async function cmdTeardown(c: Ctx, pos: string[], f: Flags): Promise<number> {
  if (pos.length) throw new UsageError("teardown [--revoke-keys] [--remove-data] [--json]");
  const asJson = !!f["--json"];
  const wantKeys = !!f["--revoke-keys"], wantData = !!f["--remove-data"];
  const finish = (status: "ok" | "partial" | "needs_human" | "error", o: Obj, extra: Obj, text: string[]): number => {
    const res = Object.assign(result(status, { action: o.action ?? "teardown", ...o }), { teardown: extra });
    if (asJson) c.out(dumps(forAgent(res), { indent: 2 }));
    else {
      for (const t of text) c.out(t);
      if (res.error) c.err(`keystand: ${res.error}`);
      for (const n of res.notes) c.err(`keystand: ${n}`);
    }
    return res.exit;
  };

  const lg = ledgerFor(c.home);
  let entries: Obj[];
  try {
    entries = await lg.load();
  } finally {
    (lg as any).close?.();
  }
  const keys = planKeys(entries);
  const toRevoke = keys.filter((k) => k.plan === "revoke");
  const auto = await io.autostartState().catch(() => null);
  const data = await dataPlan(c);
  const summary = () => ({
    dry_run: !wantKeys && !wantData,
    keys: keys.map((k) => ({ ...k })),
    login_start: auto?.state === "on" ? auto.mechanism : null,
    data_dir: { remove: data.remove, left_in_place: data.keep, old_name_links: data.links.length },
    remove_binary: BINARY_HELP,
  });
  const plan = (): { keys: string[]; data: string[] } => {
    const o: string[] = [];
    o.push(
      toRevoke.length
        ? `Keystand made ${toRevoke.length} live key${
          toRevoke.length === 1 ? "" : "s"
        } that --revoke-keys would revoke on ${
          toRevoke.length === 1 ? "its site" : "their sites"
        }, then delete from the stores it put ${toRevoke.length === 1 ? "it" : "them"} in:`
        : "Keystand made no live keys that --revoke-keys would revoke.",
    );
    for (const k of toRevoke) o.push(`  ${line(k)}`);
    const skipped = keys.filter((k) => k.plan === "skip");
    if (skipped.length) o.push("Never revoked:");
    for (const k of skipped) o.push(`  ${line(k)}   (${k.why})`);
    const d: string[] = [];
    d.push("--remove-data would also remove:");
    d.push(`  login start: ${auto?.state === "on" ? auto.mechanism : "not on"}`);
    d.push("  Playwright pairing token (if any), extension pairings");
    d.push(`  in ${c.home}: ${data.remove.length ? data.remove.join(", ") : "nothing of ours"}`);
    if (data.keep.length) d.push(`  left in place (not ours): ${data.keep.join(", ")}`);
    return { keys: o, data: d };
  };

  // ---- dry run
  if (!wantKeys && !wantData) {
    return finish(
      "ok",
      {
        action: "dry-run",
        notes: [],
        human: human(
          "Nothing was changed. To revoke the keys, then remove everything",
          "keystand teardown --revoke-keys --remove-data",
        ),
      },
      summary(),
      [
        ...plan().keys,
        ...plan().data,
        "",
        "Nothing was changed. To go on: keystand teardown --revoke-keys [--remove-data]",
        "Then uninstall the program itself:",
        ...BINARY_HELP.map((l) => `  ${l}`),
      ],
    );
  }

  // ---- the destructive parts need a person at a terminal
  if (!io.isHuman(f)) {
    return finish(
      "needs_human",
      {
        action: "refused",
        error: "teardown revokes keys and deletes files: it needs a person at a terminal (not --json, not an agent)",
        human: human("Run it yourself in a terminal", "keystand teardown --revoke-keys --remove-data"),
      },
      summary(),
      [],
    );
  }

  const notes: string[] = [];
  let anyHand = false, failed = false;
  if (wantKeys) {
    for (const l of plan().keys) c.out(l);
    c.out("Revoking can't be undone and anything still using these keys will stop working. Each key goes through the");
    c.out(
      "normal revoke (Chrome may ask you to approve each in the Keystand popup); one that can't be revoked safely is left.",
    );
    if (toRevoke.length) {
      const a = (io.ask("Type yes to revoke these keys: ") ?? "").trim();
      if (a !== "yes") {
        return finish(
          "needs_human",
          { action: "declined", error: "nothing was changed (type yes to confirm)" },
          summary(),
          [],
        );
      }
    }
    for (const k of toRevoke) {
      const e = entries.find((x) => x.id === k.id)!;
      let r: { exit: number; said: string };
      try {
        r = await io.revoke(c, e);
      } catch (x) {
        r = { exit: 1, said: x instanceof Error ? x.message.slice(0, 160) : "failed" };
      }
      if (r.exit === 0 || r.exit === 3) {
        k.outcome = "revoked";
        if (r.exit === 3) k.detail = "revoked on the site; some store copies are still pending (keystand sync)";
        c.out(`revoked: ${line(k)}${k.detail ? ` (${k.detail})` : ""}`);
      } else {
        k.outcome = "revoke-by-hand";
        k.detail = r.said || "the revoke was refused or failed";
        k.keysPage = await io.keysPage(c, e);
        anyHand = true;
        if (r.exit === 1) failed = true;
        c.out(`revoke by hand: ${line(k)}`);
        c.out(`    ${k.detail}`);
        c.out(
          `    ${
            k.keysPage ? `delete it on ${k.keysPage}` : `delete it on ${k.site}'s keys page`
          }; its store copies are untouched`,
        );
      }
    }
    for (const k of keys.filter((x) => x.plan === "skip")) notes.push(`${line(k)}: ${k.why}`);
  }

  if (wantData) {
    const left = keys.filter((k) => k.outcome !== "revoked");
    c.out("");
    c.out(`This removes the login start, the Playwright token and the files Keystand wrote in ${c.home}.`);
    if (left.length) {
      c.out(
        `${left.length} live key${left.length === 1 ? "" : "s"} stay on the site and in the stores; ` +
          "deleting the ledger removes Keystand's record of them.",
      );
    }
    const a = (io.ask("Type yes to remove Keystand's data: ") ?? "").trim();
    if (a !== "yes") {
      notes.push("data left in place (type yes to remove it)");
      return finish("needs_human", { action: "declined", notes }, summary(), []);
    }
    try {
      if (await io.autostartOff()) c.out("login start removed");
    } catch {
      notes.push("couldn't remove the login start; run `keystand autostart off`");
      failed = true;
    }
    try {
      const n = await io.forgetPlaywright(c);
      if (n) c.out(`Playwright pairing removed (${n})`);
    } catch {
      notes.push("couldn't remove the Playwright token; run `keystand pair revoke --all`");
    }
    for (const n of data.remove) {
      try {
        await fs.removeTree(join(c.home, n));
      } catch {
        notes.push(`couldn't remove ${n}`);
        failed = true;
      }
    }
    for (const l of data.links) {
      try {
        await fs.remove(l);
      } catch { /* a link we can't remove is harmless */ }
    }
    try {
      await fs.remove(c.home); // only succeeds when nothing is left in it
    } catch { /* not empty: what's left is not ours */ }
    c.out(`removed from ${c.home}: ${data.remove.join(", ") || "nothing"}`);
    if (data.keep.length) c.out(`left (not ours): ${data.keep.join(", ")}`);
  }

  c.out("");
  c.out("Now uninstall the program itself:");
  for (const l of BINARY_HELP) c.out(`  ${l}`);
  const status = failed ? "error" : anyHand ? "needs_human" : "ok";
  return finish(
    status,
    {
      action: "teardown",
      notes,
      error: failed ? "something couldn't be done; see above" : null,
      human: anyHand ? human("Delete the keys listed under 'revoke by hand' on their sites' keys pages") : null,
    },
    summary(),
    [],
  );
}
