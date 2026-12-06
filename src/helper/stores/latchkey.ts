// Latchkey (github.com/imbue-ai/latchkey) via `latchkey auth set` (kgstores/latchkey.py; write-only, opt-in,
// experimental). `latchkey auth set <service> -H "Authorization: Bearer <key>"` takes the credential only on the
// command line, so Keystand refuses this store unless the global config sets `"allow_argv_secrets": true` and lists
// `latchkey` (the flow then passes opts._allow_argv). `auth set` only accepts a built-in or registered service
// ("Unknown service" otherwise); the service defaults to the site name. A Latchkey credential carries no Keystand
// marker or id, so on revoke the pointer is dropped and the user is given `latchkey auth clear <service>`.
import {
  Caps,
  type KeyCtx,
  type Kind,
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
import { concat, scopeOf } from "./_py.ts";

export const ALLOW_FIX =
  'set "allow_argv_secrets": true and list "latchkey" in ~/.keystand/config.json (the key goes on its command line)';

/** bytes.strip() */
function stripBytes(b: Uint8Array): Uint8Array {
  const ws = new Set([0x20, 0x09, 0x0a, 0x0d, 0x0b, 0x0c]);
  let s = 0, e = b.length;
  while (s < e && ws.has(b[s])) s++;
  while (e > s && ws.has(b[e - 1])) e--;
  return b.subarray(s, e);
}

export class LatchkeyStore extends Store {
  static override storeName = "latchkey";
  static override title = "Latchkey";
  static override caps = new Caps({ write_only: true, delete: true, argv_secret: true });
  static override binary = "latchkey";
  static override authEnv = ["LATCHKEY_DIRECTORY", "LATCHKEY_ENCRYPTION_KEY"];
  static override verifiedDocs = false;
  static override experimental = true;
  static override docs = "https://github.com/imbue-ai/latchkey";
  static override options: Record<string, OptionSpec> = { service: ["name", ["global", "project", "inline"]] };
  static override installHint = "npm install -g latchkey";
  static override consumes = "Latchkey keeps credentials in its own store and injects them: `latchkey curl ...`";

  allowed(): boolean {
    return this.opts._allow_argv === true; // set by the flow only from the global config
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    if (!this.allowed()) {
      return new StoreStatus(
        true,
        false,
        "installed; detect only (Latchkey takes keys on the command line)",
        ALLOW_FIX,
      );
    }
    try {
      await this.cli(["--version"], { timeout: 10 });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `installed; ${e.kind}`, null);
    }
    return new StoreStatus(true, true, "installed; allowed to take keys on its command line (allow_argv_secrets)");
  }

  override errorKind(r: Result): Kind {
    if ((r.errText() + r.text()).includes("Unknown service")) return "unsupported";
    return super.errorKind(r);
  }

  override fixFor(kind: string): string | null {
    if (kind === "unsupported") {
      return "set stores.latchkey.service to a built-in Latchkey service (`latchkey services list`) or run " +
        "`latchkey services register <name> --base-api-url https://...`";
    }
    return super.fixFor(kind);
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    if (!this.allowed()) {
      throw new StoreError("latchkey: refused: it only takes a key on the command line", {
        kind: "refused",
        fix: ALLOW_FIX,
      });
    }
    const svc = validate("name", this.opt("service") || ctx.site)!;
    const header = new Secret(concat("Authorization: Bearer ", stripBytes(secret.reveal())));
    await this.cli(["auth", "set", svc, "-H", header.revealStr()], { secrets: [secret, header], argvSecretOk: true });
    return pointer(this.name, `latchkey:${svc}`, { service: svc });
  }

  override delete(ptr: Pointer, _ctx: KeyCtx | null): Promise<string> {
    this.checkPointer(ptr);
    const svc = scopeOf(ptr).service;
    const how = svc ? `\`latchkey auth clear ${validate("name", svc)}\`` : "`latchkey auth clear <service>`";
    return Promise.resolve(
      `left in Latchkey (it can't be checked as Keystand's; the key is already revoked on the site): ${how}`,
    );
  }

  override describe(ptr: Pointer): string {
    return `Latchkey service ${scopeOf(ptr).service}`;
  }
}

export const STORES = [LatchkeyStore];
