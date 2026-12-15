// `pass`, the standard unix password manager (kgstores/pass_.py).
//   pass insert -m -f -- NAME   (stdin to EOF)    pass show -- NAME    pass rm -f -- NAME
//   not found: "Error: NAME is not in the password store." exit 1. `pass ls` prints a tree; find walks the store
//   folder instead.
// Entry keystand/<site>/<id>: line 1 the key, then managed_by / keystand_id / keystand_site lines. Entries from
// before the rename (keygal/<site>/<id>, keygal_* lines; keyrack/ in principle) are still found, read and deleted.
// The store folder lives outside Keystand's folders, so this adapter allows exactly the paths it reads there
// (<store>/.gpg-id and <store>/keystand, <store>/keyrack, <store>/keygal) with fs.allow before looking.
import * as fs from "../../core/fs.ts";
import { userHome } from "../../core/compat.ts";
import { join } from "../../core/path.ts";
import {
  Caps,
  FIELD_ID,
  FIELD_SITE,
  fieldNames,
  itemName,
  type KeyCtx,
  MARKER,
  MARKERS,
  parseItemName,
  type Pointer,
  pointer,
  type Query,
  Secret,
  Store,
  STORED_NAMES,
  StoreError,
  StoreStatus,
  valid,
} from "./base.ts";
import type { Result } from "./runner.ts";
import { concat } from "./_py.ts";
import * as facts from "../../core/facts.ts";

export class PassStore extends Store {
  static override storeName = "pass";
  static override title = "pass";
  static override caps = new Caps({ read: true, find: true, delete: true });
  static override binary = "pass";
  static override authEnv = ["PASSWORD_STORE_DIR", "GNUPGHOME", "GPG_AGENT_INFO", "PASSWORD_STORE_GPG_OPTS"];
  static override verifiedDocs = true;
  static override docs = "https://git.zx2c4.com/password-store/plain/src/password-store.sh";
  static override installHint = "install pass (brew install pass / apt install pass), then `pass init <gpg-id>`";
  static override loginHint = "unlock your GPG key (gpg-agent) so pass can decrypt without a prompt";
  static override listBy = "value" as const; // pointer read / find
  static override after = "restart" as const;
  static override afterNote = "picked up on the next start";

  storeDir(): string {
    const d = this.env.PASSWORD_STORE_DIR || Deno.env.get("PASSWORD_STORE_DIR");
    return d ? d : join(userHome(), ".password-store");
  }

  /** The two places in the password store this adapter reads (and nothing else there). */
  private allowStore(): string {
    const d = this.storeDir();
    fs.allow(join(d, ".gpg-id"));
    for (const n of STORED_NAMES) fs.allow(join(d, n));
    return d;
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    if (!(await fs.exists(join(this.allowStore(), ".gpg-id")))) {
      return new StoreStatus(true, false, "password store not initialised", "run `pass init <gpg-id>`");
    }
    return new StoreStatus(true, true, "password store found (GPG may prompt if the agent is locked)");
  }

  override errorKind(r: Result) {
    if (r.errText().includes("is not in the password store")) return "not_found" as const;
    return super.errorKind(r);
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const name = itemName(ctx.site, ctx.key_id);
    // the key is line 1 of the entry; a line break would make read() return only part of it
    if (/[\r\n]/.test(secret.revealStr())) {
      throw new StoreError("pass: the key has a line break; pass can't hold it as the first line", { kind: "refused" });
    }
    const body = concat(
      secret.reveal(),
      `\nmanaged_by: ${MARKER}\n${FIELD_ID}: ${ctx.key_id}\n${FIELD_SITE}: ${ctx.site}\n` +
        PassStore.factLines(ctx.facts),
    );
    await this.cli(["insert", "-m", "-f", "--", name], { stdin: new Secret(body), secrets: [secret] });
    return pointer(this.name, name);
  }

  private async show(name: string): Promise<string[]> {
    const r = await this.cli(["show", "--", name], { timeout: 30 });
    return r.text().split("\n");
  }

  private nameOf(ptr: Pointer): string {
    this.checkPointer(ptr);
    if (!parseItemName(ptr.loc)) throw new StoreError("pass: malformed pointer", { kind: "invalid" });
    return ptr.loc;
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    const lines = await this.show(this.nameOf(ptr));
    if (!lines.length || !lines[0]) throw new StoreError("pass: entry is empty", { kind: "not_found" });
    return new Secret(lines[0]);
  }

  override async find(q: Query): Promise<Pointer[]> {
    const root = this.allowStore();
    const out: Pointer[] = [];
    for (const stored of STORED_NAMES) {
      const d = join(root, stored, q.site);
      if (!(await fs.isDir(d))) continue;
      for (const e of (await fs.readDir(d)) ?? []) {
        if (!e.name.endsWith(".gpg")) continue;
        const stem = e.name.slice(0, -4);
        if (valid("key_id", stem)) {
          out.push(pointer(this.name, `${itemName(q.site, stem).replace(/^[^/]+/, stored)}`, null, { key_id: stem }));
        }
      }
    }
    return out;
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    const name = this.nameOf(ptr);
    let lines: string[];
    try {
      lines = await this.show(name);
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") return "absent";
      throw e;
    }
    if (
      !MARKERS.some((m) => lines.includes(`managed_by: ${m}`)) ||
      !fieldNames("id").some((f) => lines.includes(`${f}: ${ctx.key_id}`))
    ) {
      throw new StoreError("pass: entry isn't Keystand's (marker/id mismatch); left alone", { kind: "refused" });
    }
    await this.cli(["rm", "-f", "--", name]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `pass: ${ptr.loc}`;
  }

  // ---- key facts: metadata lines 2+ ----
  static override factsOnCreate = true;
  static override markerItem = true;

  /** Key facts as metadata lines (history: one `keystand_history:` line per event). */
  private static factLines(f: Record<string, any> | null): string {
    let out = "";
    for (const [k, v] of Object.entries(facts.flat(f, { skip: [FIELD_ID, FIELD_SITE] }))) {
      for (const line of k === "keystand_history" ? v.split("\n") : [v]) out += `${k}: ${line}\n`;
    }
    return out;
  }

  override async writeFacts(ptr: Pointer, ctx: KeyCtx, f: Record<string, any>): Promise<void> {
    const name = this.nameOf(ptr);
    const lines = await this.show(name);
    if (
      !lines.length ||
      !STORED_NAMES.some((m) => lines.includes(`managed_by: ${m}`) && lines.includes(`${m}_id: ${ctx.key_id}`)) ||
      !(await Store.matches(new Secret(lines[0]), ctx.sha256))
    ) {
      throw new StoreError("pass: entry isn't Keystand's (marker/id/value mismatch); facts not written", {
        kind: "refused",
      });
    }
    const value = new Secret(lines[0]);
    const keep = lines.slice(1).filter((l) => {
      const k = l.split(":", 1)[0];
      return l && !(facts.isFactField(k) && ![FIELD_ID, FIELD_SITE].includes(k));
    });
    const body = concat(value.reveal(), "\n" + keep.join("\n") + "\n" + PassStore.factLines(f));
    await this.cli(["insert", "-m", "-f", "--", name], { stdin: new Secret(body), secrets: [value] });
  }

  override async readFacts(ptr: Pointer): Promise<Record<string, any> | null> {
    const lines = await this.show(this.nameOf(ptr));
    if (!STORED_NAMES.some((m) => lines.includes(`managed_by: ${m}`))) return null;
    const out: Record<string, any> = {};
    for (const l of lines.slice(1)) {
      const i = l.indexOf(": ");
      if (i < 0) continue;
      const k = l.slice(0, i), v = l.slice(i + 2);
      if (!facts.isFactField(k)) continue;
      if (k === "keystand_history") (out[k] ??= []).push(v);
      else out[k] = v;
    }
    return out;
  }

  override async findAll(): Promise<Pointer[]> {
    const root = this.allowStore();
    const out: Pointer[] = [];
    for (const prefix of STORED_NAMES) {
      const base = join(root, prefix);
      if (!(await fs.isDir(base))) continue;
      const sites = ((await fs.readDir(base)) ?? []).filter((e) => e.isDir && valid("site", e.name)).map((e) => e.name)
        .sort();
      for (const site of sites) {
        const files = ((await fs.readDir(join(base, site))) ?? []).map((e) => e.name).filter((n) => n.endsWith(".gpg"))
          .sort();
        for (const f of files) {
          const stem = f.slice(0, -4);
          if (valid("key_id", stem)) {
            out.push(pointer(this.name, `${prefix}/${site}/${stem}`, null, { key_id: stem, site }));
          }
        }
      }
    }
    return out;
  }
}

export const STORES = [PassStore];
