// ~/.keystand/ledger.json (kgstores/ledger.py): metadata and pointers only, no secrets, no file paths.
// Same file, same fields, same bytes on save (Python json.dumps(indent=2) + "\n", 0600, atomic, flock on
// ledger.json.lock), so the Python helper and this build can share it. Old ledgers are read forever
// (pointer/pending "sink" -> "store"); a v1 ledger is read as it is but not written until migrateV1() (run
// once by the helper's flows: src/helper/phase4.ts flowFor) upgrades it, adopting each key's Keychain item.
import * as fs from "./fs.ts";
import { dumps } from "./pyjson.ts";
import * as perms from "./perms.ts";
import { glob } from "./labels.ts";
import * as facts from "./facts.ts";
import { agentText } from "./injection.ts";

export type Entry = Record<string, any>;

// Also Windows: C:/ (a drive with forward slashes), \\server (UNC) and ~\ (in the JSON text a backslash is doubled).
export const PATHLIKE =
  /(^|[\s"'=])(\/Users\/|\/home\/|\/private\/|\/tmp\/|\/var\/|[A-Za-z]:\\\\|[A-Za-z]:\/|\\\\\\\\|~\/|~\\\\)/;

export class LedgerError extends Error {}

/** What a write of a v1 (pre-pointer) ledger says: any flow (sync, get, import...) migrates it first. */
export const V1_MESSAGE = "this ledger is in the old format (v1); run `keystand sync` once to migrate it";
export const V1_BAK = ".v1.bak";

const isV1 = (e: unknown) => !!e && typeof e === "object" && !Array.isArray(e) && (e as Entry).v !== 2;

/** v1 -> v2 (pointers), once: back the file up first (<ledger>.v1.bak, 0600, never overwritten), then give every v1
 * row v2, empty pointers/pending, and, for an active or invalid key whose Keychain item exists (keychainHas: v1
 * predates the rename, so the item is under service keygal), that item as an adopted keychain pointer. Idempotent;
 * returns how many rows it upgraded. A ledger that can't be parsed is left alone (0). */
export async function migrateV1(
  path: string,
  keychainHas: ((site: string, id: string) => Promise<boolean>) | null = null,
): Promise<number> {
  if (!(await fs.exists(path))) return 0;
  let entries: Entry[];
  try {
    entries = parse(await fs.readText(path));
  } catch {
    return 0;
  }
  if (!entries.some(isV1)) return 0;
  const bak = path + V1_BAK;
  if (!(await fs.exists(bak))) await fs.writeAtomic0600Bytes(bak, await fs.readBytes(path));
  return await fs.withLock(path + ".lock", async () => {
    const all = parse(await fs.readText(path));
    let n = 0;
    for (const e of all) {
      if (!isV1(e)) continue;
      e.v = 2;
      if (!Array.isArray(e.pointers)) e.pointers = [];
      if (!Array.isArray(e.pending)) e.pending = [];
      if (
        ["active", "invalid"].includes(e.status) && keychainHas && typeof e.site === "string" &&
        typeof e.id === "string" && !e.pointers.some((p: Entry) => p?.store === "keychain")
      ) {
        let has = false;
        try {
          has = await keychainHas(e.site, e.id);
        } catch { /* a locked or missing Keychain: no pointer */ }
        if (has) {
          e.pointers.push({
            store: "keychain",
            loc: `${e.site}:${e.id}`,
            scope: { service: "keygal" },
            at: e.createdAt || "",
            adopted: true,
          });
        }
      }
      n++;
    }
    await fs.writeAtomic0600(path, serialize(all));
    return n;
  });
}

function storeField(item: unknown): unknown {
  if (item && typeof item === "object" && "sink" in item) {
    const o = item as Record<string, unknown>;
    const old = o.sink;
    delete o.sink;
    if (!("store" in o)) o.store = old;
  }
  return item;
}

/** Field renames, applied on every load. */
export function upgradeEntry(e: unknown): Entry {
  if (e && typeof e === "object" && !Array.isArray(e)) {
    const o = e as Entry;
    for (const k of ["pointers", "pending"]) if (Array.isArray(o[k])) o[k] = o[k].map(storeField);
  }
  return e as Entry;
}

export function parse(text: string): Entry[] {
  const d = JSON.parse(text || "[]");
  return Array.isArray(d) ? d.map(upgradeEntry) : [];
}

/** The exact text Ledger.save writes. Refuses paths and invalid perms. */
export function serialize(entries: Entry[]): string {
  for (const e of entries) {
    for (const p of e.pointers ?? []) {
      if (PATHLIKE.test(dumps(p))) throw new LedgerError("refusing to write a file path into the ledger");
    }
    perms.validateEntry(e);
  }
  return dumps(entries, { indent: 2 }) + "\n";
}

export class Ledger {
  constructor(readonly path: string) {}

  async load(): Promise<Entry[]> {
    if (!(await fs.exists(this.path))) return [];
    return parse(await fs.readText(this.path));
  }

  async needsMigration(): Promise<boolean> {
    try {
      return (await this.load()).some((e) => e && typeof e === "object" && e.v !== 2);
    } catch {
      return false;
    }
  }

  async save(entries: Entry[]): Promise<void> {
    if (entries.some((e) => e && typeof e === "object" && e.v !== 2)) {
      throw new LedgerError(V1_MESSAGE);
    }
    const text = serialize(entries);
    const dir = this.path.slice(0, this.path.lastIndexOf("/"));
    await fs.mkdirp(dir, 0o700);
    await fs.writeAtomic0600(this.path, text);
  }

  /** Lock (flock on ledger.json.lock, shared with the Python build), load, let fn edit, save. */
  async edit<T>(fn: (entries: Entry[]) => T | Promise<T>): Promise<T> {
    return await fs.withLock(this.path + ".lock", async () => {
      const entries = await this.load();
      const out = await fn(entries);
      await this.save(entries);
      return out;
    });
  }
}

// ---------- `keystand list` ----------
function localToday(): Date {
  const n = new Date();
  return new Date(Date.UTC(n.getFullYear(), n.getMonth(), n.getDate()));
}

/** Python date.fromisoformat for "YYYY-MM-DD" (3.11 also takes YYYYMMDD and week dates; ledgers only hold the first). */
function parseDate(s: string): Date | null {
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/) ?? s.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (!m) return null;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3]));
  if (d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3] || +m[1] < 1) return null;
  return d;
}

/** ['EXPIRED' | 'expires in Nd' | '', soon?] for a ledger entry with validUntil (keystand-py expiry_note). */
export function expiryNote(e: Entry, today: Date = localToday(), soon = 14): [string, boolean] {
  const vu = e.validUntil;
  if (!vu) return ["", false];
  const d0 = typeof vu === "string" ? parseDate(vu.slice(0, 10)) : null;
  if (!d0) return ["", false];
  const d = Math.round((d0.getTime() - today.getTime()) / 86400000);
  if (d < 0) return ["EXPIRED", true];
  return [`expires in ${d}d`, d <= soon];
}

export function permsFields(e: Entry): Entry {
  const k = perms.known(e);
  return {
    perms: k ? (e.perms ?? null) : null,
    scope: k ? (e.scope ?? null) : null,
    permsSource: e.permsSource ?? null,
    permsAt: e.permsAt ?? null,
  };
}

const LIST_FIELDS = [
  "id",
  "label",
  "site",
  "status",
  "hint",
  "account",
  "createdAt",
  "validUntil",
  "validity",
  "checkedAt",
  "siteLabel",
];

export interface ListFilter {
  perms?: string[];
  scope?: perms.Scope;
  label?: string | null;
  tag?: string | null;
}

export function filterEntries(entries: Entry[], f: ListFilter): Entry[] {
  let out = entries;
  if ((f.perms && f.perms.length) || (f.scope && Object.keys(f.scope).length)) {
    out = out.filter((e) => perms.matches(e, f.perms ?? [], f.scope ?? {}));
  }
  if (f.label !== undefined && f.label !== null) out = glob(out, f.label);
  if (f.tag !== undefined && f.tag !== null && f.tag.trim()) {
    const wanted = f.tag.trim().toLowerCase().replace(/ /g, "_");
    out = out.filter((e) => {
      const activeTags = tagsOf(e);
      return activeTags.includes(wanted) || activeTags.map(humanTag).includes(f.tag!.trim().toLowerCase());
    });
  }
  return out;
}

/** The `keystand list --json` document (keystand.list/1). */
export function listJson(entries: Entry[], today?: Date): Entry {
  return {
    schema: "keystand.list/1",
    keys: entries.map((e) => ({
      ...Object.fromEntries(LIST_FIELDS.map((k) => [k, e[k] ?? null])),
      hint: null, // for agents: never a fragment of a key (the text list shows it); kept as a field for readers
      stores: (e.pointers ?? []).map((p: Entry) => p.store),
      expiringSoon: expiryNote(e, today)[1] && e.status === "active",
      ...permsFields(e),
      ...Object.fromEntries(ORIGIN_FIELDS.filter((k) => e[k]).map((k) => [k, e[k]])),
      ...(e.profile ? { profile: e.profile } : {}), // the Chrome profile that made the key
      ...(e.revokeUnsupported ? { revoke: "unsupported", revokeNote: e.revokeUnsupported } : {}), // the site can't delete it
      ...(tagsOf(e).length ? { tags: tagsOf(e), displayTags: tagsOf(e).map(humanTag) } : {}),
    })),
  };
}

/** list rows written since docs/multi-machine.md carry where the key and this copy came from. */
const ORIGIN_FIELDS = ["madeOn", "via", "sharedSource"];

/** Only for rows written since multi-machine (madeOn/via): older rows show what they always did. */
export function originOf(e: Entry, titles: Record<string, string> = {}): string {
  if (!(e.madeOn || e.via)) return "";
  return facts.originText(e.madeOn, facts.sourceOf(e), e.via ? facts.viaOf(e) : null, titles);
}

/** Keys known only from vault facts (keystand.list/1 `fromVaults` rows), for the text list. */
export interface VaultRows {
  rows: Entry[] | null;
  errors: Entry[];
  titles: Record<string, string>;
}

const ljust = (s: string, n: number) => s + " ".repeat(Math.max(0, n - [...s].length));

/** The `keystand list` text, line for line. */
export function listText(entries: Entry[], filtered: boolean, today?: Date, vault: VaultRows | null = null): string[] {
  const out: string[] = [];
  const vrows = vault?.rows ?? [];
  if (!entries.length && !vrows.length) out.push(filtered ? "(no keys match)" : "(ledger empty)");
  for (const e of entries) {
    const where = (e.pointers ?? []).map((p: Entry) => p.store).join(",") || "-";
    const pend = (e.pending ?? []).map((x: Entry) => x.store).join(",");
    const exp = expiryNote(e, today)[0];
    const val = e.validity;
    let name = e.label || "(no label)";
    if (e.siteLabel && e.siteLabel !== e.label) name += ` (on site: ${agentText(e.siteLabel, 80)})`; // page text
    const chrome = e.profile && e.profile !== e.account ? `  [chrome: ${e.profile}]` : "";
    out.push(
      `${e.id}  ${ljust(name, 28)} ${ljust(e.site ?? "?", 10)} ${ljust(e.status ?? "?", 8)} ${
        ljust(e.hint || "-", 28)
      } ` +
        `${e.account || "-"}${chrome}  ${e.createdAt ?? ""}  -> ${where}  [perms: ${
          perms.describe(e, "not recorded")
        }]` +
        (pend ? `  [pending: ${pend}]` : "") + (exp ? `  [${exp}]` : "") +
        (e.revokeUnsupported ? "  [cannot be revoked here]" : "") +
        (val ? `  [check: ${val} ${String(e.checkedAt || "").slice(0, 10)}]` : "") +
        (tagsOf(e).length ? `  [${historyText(tagsOf(e))}]` : "") +
        (originOf(e, vault?.titles ?? {}) ? `  [${originOf(e, vault?.titles ?? {})}]` : ""),
    );
  }
  for (const v of vrows) {
    out.push(
      `${v.id}  ${ljust(v.label || "(no label)", 28)} ${ljust(v.site, 10)} ${ljust(v.state || "?", 8)} ` +
        `${v.account || "-"}  ${v.createdAt || ""}  [read from ${v.readFromTitle}` +
        (v.madeOn || v.source ? `; ${facts.originText(v.madeOn, v.source)}` : "") +
        `; not in this machine's ledger: keystand adopt --from ${v.readFrom}]`,
    );
  }
  const soon = entries.filter((e) => e.status === "active" && expiryNote(e, today)[1]);
  if (soon.length) {
    out.push("", "expiring soon (make a new one with `keystand get <site> --new`, then revoke the old):");
    for (const e of soon) out.push(`  ${e.id}  ${e.site}  ${expiryNote(e, today)[0]} (${e.validUntil})`);
  }
  return out;
}

// Tags: a display and filter view over what the ledger already records (the key's history events and its
// `source`), computed when a list is shown and never written to the ledger. A row may also carry explicit `tags`
// (short lowercase words). Nothing is guessed from the site's name.
export const TAG_LABELS: Record<string, string> = {
  sign_in: "signed in",
  sso: "provider sign-in",
  sso_google: "google sso",
  sso_github: "github sso",
  sso_microsoft: "microsoft sso",
  email_code: "email code",
  magic_link: "magic link",
  autofill: "browser-filled password",
  accept_terms: "terms accepted",
  basic_consent: "basic consent",
  broad_consent: "broad consent",
  auto_approved: "approved by setting",
  autonomous: "api-created",
};
const TAG_RE = /^[a-z][a-z0-9_]{0,31}$/;
const SIGNIN_ROUTE_TAGS: Record<string, string> = {
  sso: "sso",
  chooser: "sso",
  "email-code": "email_code",
  "magic-link": "magic_link",
  autofill: "autofill",
};
const CONSENT_PROVIDER_RE = /\s(google|github|microsoft)$/;

export function humanTag(tag: string): string {
  return TAG_LABELS[tag] || tag.replace(/_/g, " ");
}

const PROVIDERS: Record<string, string> = { google: "Google", github: "GitHub", microsoft: "Microsoft" };
const SIGNED_IN = [
  "sign_in",
  "sso",
  "sso_google",
  "sso_github",
  "sso_microsoft",
  "email_code",
  "magic_link",
  "autofill",
];

/** A key's tags as one short history line for the text list: the sign-in once ("signed in with Google", not "signed
 * in, provider sign-in, google sso"), a basic-identity consent folded into it, then what else happened ("approved by
 * your settings"). `list --json` keeps every tag. */
export function historyText(tags: string[]): string {
  const t = new Set(tags);
  const parts: string[] = [];
  if (SIGNED_IN.some((x) => t.has(x))) {
    const p = Object.keys(PROVIDERS).find((x) => t.has(`sso_${x}`));
    const how = p
      ? `with ${PROVIDERS[p]}`
      : t.has("sso")
      ? "with a provider"
      : t.has("email_code")
      ? "with an email code"
      : t.has("magic_link")
      ? "with a magic link"
      : t.has("autofill")
      ? "with a browser-filled password"
      : "";
    parts.push(`signed in${how ? ` ${how}` : ""}`);
  }
  if (t.has("broad_consent")) parts.push("broad consent accepted");
  if (t.has("accept_terms")) parts.push("terms accepted");
  if (t.has("auto_approved")) parts.push("approved by your settings");
  const shown = new Set([...SIGNED_IN, "basic_consent", "broad_consent", "accept_terms", "auto_approved"]);
  for (const x of tags) if (!shown.has(x)) parts.push(humanTag(x));
  return parts.join("; ");
}

export function tagsOf(entry: Entry): string[] {
  const tags = new Set<string>();
  if (Array.isArray(entry.tags)) {
    for (const t of entry.tags) if (typeof t === "string" && TAG_RE.test(t)) tags.add(t);
  }
  if (entry.source === "api") tags.add("autonomous"); // made through the site's API (src/helper/apimint.ts)
  // history events are {at, machine, event, detail} (facts.event(); sign-in details from signin.history())
  for (const ev of Array.isArray(entry.history) ? entry.history : []) {
    if (!ev || typeof ev !== "object" || Array.isArray(ev)) continue;
    const kind = typeof ev.event === "string" ? ev.event : "";
    const det = typeof ev.detail === "string" ? ev.detail : "";
    if (kind === "signin") {
      const [route, outcome] = det.split(" ");
      if (outcome !== "ok") continue; // a stopped sign-in signed nobody in
      tags.add("sign_in");
      if (SIGNIN_ROUTE_TAGS[route]) tags.add(SIGNIN_ROUTE_TAGS[route]);
    } else if (kind === "terms accepted") {
      tags.add("accept_terms");
    } else if (kind === "consent accepted") {
      tags.add(det.startsWith("(basic identity)") ? "basic_consent" : "broad_consent");
      const p = det.match(CONSENT_PROVIDER_RE);
      if (p) tags.add(`sso_${p[1]}`);
    } else if (kind === "mint approved by setting") {
      tags.add("auto_approved");
    }
  }
  return [...tags].sort();
}
