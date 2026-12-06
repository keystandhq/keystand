// `pass`, the standard unix password manager (kgstores/pass_.py).
//   pass insert -m -f -- NAME   (stdin to EOF)    pass show -- NAME    pass rm -f -- NAME
//   not found: "Error: NAME is not in the password store." exit 1. `pass ls` prints a tree; find walks the store
//   folder instead.
// Entry keygal/<site>/<id>: line 1 the key, then managed_by / keygal_id / keygal_site lines.
// The store folder lives outside Keystand's folders, so this adapter allows exactly the two paths it reads there
// (<store>/.gpg-id and <store>/keygal) with fs.allow before looking.
import * as fs from "../../core/fs.ts";
import { userHome } from "../../core/compat.ts";
import { join } from "../../core/path.ts";
import {
  Caps,
  FIELD_ID,
  FIELD_SITE,
  itemName,
  type KeyCtx,
  MARKER,
  parseItemName,
  type Pointer,
  pointer,
  type Query,
  Secret,
  Store,
  STORED_NAME,
  StoreError,
  StoreStatus,
  valid,
} from "./base.ts";
import type { Result } from "./runner.ts";
import { concat } from "./_py.ts";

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
    fs.allow(join(d, STORED_NAME));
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
    const body = concat(
      secret.reveal(),
      `\nmanaged_by: ${MARKER}\n${FIELD_ID}: ${ctx.key_id}\n${FIELD_SITE}: ${ctx.site}\n`,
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
    const d = join(this.allowStore(), STORED_NAME, q.site);
    const out: Pointer[] = [];
    if (await fs.isDir(d)) {
      for (const e of (await fs.readDir(d)) ?? []) {
        if (!e.name.endsWith(".gpg")) continue;
        const stem = e.name.slice(0, -4);
        if (valid("key_id", stem)) out.push(pointer(this.name, itemName(q.site, stem), null, { key_id: stem }));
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
    if (!lines.includes(`managed_by: ${MARKER}`) || !lines.includes(`${FIELD_ID}: ${ctx.key_id}`)) {
      throw new StoreError("pass: entry isn't Keystand's (marker/id mismatch); left alone", { kind: "refused" });
    }
    await this.cli(["rm", "-f", "--", name]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `pass: ${ptr.loc}`;
  }
}

export const STORES = [PassStore];
