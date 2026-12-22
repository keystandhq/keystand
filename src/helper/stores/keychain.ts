// macOS Keychain via `security` (kgstores/keychain.py; the default recovery store on macOS).
//
// Writes go through `security -i` with the command on stdin, so nothing secret is in argv. The value is passed as
// hex (`-X`), and every other interpolated piece is checked against a strict allowlist first.
// Items: service "keystand", account "<site>:<id>", label "keystand <site>:<id>", comment "keystand:<id>".
// Keys made before the renames live under service "keyrack" (Keyrack, until 2026-12-06) or "keygal" (KeyGal)
// (OLD_SERVICES): read and deleted, never written.
import {
  Caps,
  type KeyCtx,
  type OptionSpec,
  type Pointer,
  pointer,
  Secret,
  Store,
  StoreError,
  StoreStatus,
  validate,
} from "./base.ts";
import type { Result } from "./runner.ts";
import { rstripBytes, scopeOf } from "./_py.ts";

export const STRICT = /^[A-Za-z0-9_.:-]{1,140}$/;
export const NOT_FOUND = 44; // errSecItemNotFound exit status of `security`
export const SERVICE = "keystand";
/** Before the renames (Keyrack, then KeyGal): read and deleted, never written. */
export const OLD_SERVICES = ["keyrack", "keygal"] as const;

/** Quote one token for `security -i`. Only allowlisted characters ever get here. */
export function q(s: string): string {
  if (!STRICT.test(s.replaceAll(" ", "_")) || s.includes('"') || s.includes("\\") || s.includes("\n")) {
    throw new StoreError("keychain: unexpected characters; refusing", { kind: "refused" });
  }
  return `"${s}"`;
}

export function accountOf(site: string, keyId: string): string {
  return `${validate("site", site)}:${validate("key_id", keyId)}`;
}

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

export class KeychainStore extends Store {
  static override storeName = "keychain";
  static override title = "macOS Keychain";
  static override caps = new Caps({ read: true, find: false, delete: true, recovery: true });
  static override binary = "security";
  static override verifiedDocs = true;
  static override docs = "man security";
  static override options: Record<string, OptionSpec> = { service: ["name", ["global"]] };
  static override installHint = "macOS only (the `security` tool)";
  static override loginHint = "unlock your login keychain (security unlock-keychain)";
  static override listBy = "value" as const; // pointer read / find
  static override after = "none" as const;
  static override afterNote = "programs read the Keychain when they need the key";

  service(): string {
    return this.opt("service") || SERVICE;
  }

  /** Where to look for an existing item, in order (writes use only service()). */
  services(): string[] {
    const out: string[] = [];
    for (const s of [this.service(), SERVICE, ...OLD_SERVICES]) if (!out.includes(s)) out.push(s);
    return out;
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      await this.cli(["default-keychain"], { timeout: 20 });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, e.message, this.cls.loginHint);
    }
    return new StoreStatus(true, true, `service "${this.service()}"`);
  }

  storeCmd(account: string, secret: Secret): Uint8Array {
    const svc = this.service();
    const hexv = hex(secret.reveal());
    const kid = account.split(":")[1];
    const cmd = `add-generic-password -U -s ${q(svc)} -a ${q(account)} -l ${q("keystand " + account)} ` +
      `-j ${q("keystand:" + kid)} -X ${hexv}\n`;
    return new TextEncoder().encode(cmd);
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const acct = accountOf(ctx.site, ctx.key_id);
    // `security find-generic-password -w` prints anything but printable ASCII as hex, which can't be told apart from
    // a hex key; so refuse such a value rather than hand back the wrong one later (seen live, macOS 15)
    if (secret.reveal().some((b) => b < 0x20 || b > 0x7e)) {
      throw new StoreError("keychain: the key has characters the Keychain can't hand back reliably", {
        kind: "refused",
      });
    }
    const r = await this.cli(["-i"], { stdin: this.storeCmd(acct, secret), secrets: [secret] });
    if (r.errText().trim()) {
      throw new StoreError(`keychain: write failed (${r.safeErr([secret])})`, { kind: this.errorKind(r) });
    }
    const p = pointer(this.name, acct, { service: this.service() });
    if (await Store.matches(await this.readAcct(acct), ctx.sha256)) p.verified = p.at;
    return p;
  }

  private async readAcct(acct: string): Promise<Secret | null> {
    for (const svc of this.services()) {
      const r = await this.cli(["find-generic-password", "-s", svc, "-a", acct, "-w"], { ok: [0, NOT_FOUND] });
      if (r.rc === NOT_FOUND) continue;
      const v = rstripBytes(r.out, "\n");
      return v.length ? new Secret(v) : null;
    }
    return null;
  }

  private acct(ptr: Pointer): string {
    this.checkPointer(ptr);
    const loc = String(ptr.loc), i = loc.indexOf(":");
    return i < 0 ? accountOf(loc, "") : accountOf(loc.slice(0, i), loc.slice(i + 1));
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    const s = await this.readAcct(this.acct(ptr));
    if (s === null) throw new StoreError("keychain: item not found", { kind: "not_found" });
    return s;
  }

  async exists(site: string, keyId: string): Promise<boolean> {
    const acct = accountOf(site, keyId);
    for (const svc of this.services()) {
      if ((await this.cli(["find-generic-password", "-s", svc, "-a", acct], { ok: [0, NOT_FOUND] })).rc === 0) {
        return true;
      }
    }
    return false;
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    const acct = this.acct(ptr);
    if (acct.split(":")[1] !== ctx.key_id) { // the account name is the Keystand marker + id
      throw new StoreError("keychain: pointer doesn't belong to this key", { kind: "refused" });
    }
    const gone: boolean[] = [];
    for (const svc of this.services()) {
      gone.push(
        (await this.cli(["delete-generic-password", "-s", svc, "-a", acct], { ok: [0, NOT_FOUND] })).rc !== NOT_FOUND,
      );
    }
    return gone.some(Boolean) ? "deleted" : "absent";
  }

  override errorKind(r: Result) {
    if (r.rc === NOT_FOUND) return "not_found" as const;
    const e = r.errText().toLowerCase();
    if (e.includes("interaction is not allowed") || e.includes("locked") || r.rc === 36) return "locked" as const;
    return super.errorKind(r);
  }

  override describe(ptr: Pointer): string {
    const sc = scopeOf(ptr);
    return `Keychain: ${"service" in sc ? sc.service : SERVICE} / ${ptr.loc}`;
  }
}

export const STORES = [KeychainStore];
