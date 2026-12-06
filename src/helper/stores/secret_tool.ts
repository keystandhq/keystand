// Linux Secret Service via `secret-tool` (kgstores/secret_tool.py; the default recovery store on Linux).
// store reads the secret from stdin; attributes are the Keystand marker and id. secret-tool(1): lookup exits 1 with
// no output when not found; search prints attributes on stderr.
import {
  Caps,
  FIELD_ID,
  FIELD_SITE,
  type KeyCtx,
  MARKER,
  type Pointer,
  pointer,
  type Query,
  Secret,
  Store,
  STORED_NAME,
  StoreError,
  type StoreInit,
  StoreStatus,
  validate,
} from "./base.ts";
import { accountOf } from "./keychain.ts";
import { blank, rstripBytes } from "./_py.ts";

export class SecretToolStore extends Store {
  static override storeName = "secret-tool";
  static override title = "Secret Service (secret-tool)";
  static override caps = new Caps({ read: true, find: true, delete: true, recovery: true });
  static override binary = "secret-tool";
  static override verifiedDocs = true;
  static override docs = "https://manpages.debian.org/testing/libsecret-tools/secret-tool.1.en.html";
  static override authEnv = ["DBUS_SESSION_BUS_ADDRESS", "XDG_RUNTIME_DIR", "DISPLAY"];
  static override installHint = "install libsecret-tools (apt install libsecret-tools)";
  static override loginHint = "unlock your keyring (log in to the desktop session)";
  static override listBy = "value" as const; // pointer read / find
  static override after = "none" as const;
  static override afterNote = "programs read the keyring when they need the key";

  constructor(opts: Record<string, any> | null = null, init: StoreInit = {}) {
    const env = { ...(init.env ?? {}) };
    for (const k of SecretToolStore.authEnv) { // the session bus address is how secret-tool finds the keyring
      const v = Deno.env.get(k);
      if (v !== undefined && !(k in env)) env[k] = v;
    }
    super(opts, { ...init, env });
  }

  attrs(site: string, keyId: string): string[] {
    return [
      "service",
      STORED_NAME,
      "account",
      accountOf(site, keyId),
      FIELD_ID,
      keyId,
      FIELD_SITE,
      site,
      "managed_by",
      MARKER,
    ];
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    const r = await this.run([this.binary!, "lookup", "service", "keyrack-probe", "account", "none"], {
      env: this.childEnv(),
      timeout: 5,
      binary: this.opts._bin ?? null,
    });
    if (r.timedOut) {
      return new StoreStatus(true, false, "secret-tool didn't answer (keyring locked?)", this.cls.loginHint);
    }
    if (![0, 1].includes(r.rc) || !blank(r.err)) {
      return new StoreStatus(true, false, "no Secret Service reachable", this.cls.loginHint);
    }
    return new StoreStatus(true, true, "Secret Service reachable");
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    await this.cli(
      ["store", `--label=keyrack ${accountOf(ctx.site, ctx.key_id)}`, ...this.attrs(ctx.site, ctx.key_id)],
      { stdin: secret, secrets: [secret] },
    );
    const p = pointer(this.name, accountOf(ctx.site, ctx.key_id));
    if (await Store.matches(await this.lookup(ctx.site, ctx.key_id), ctx.sha256)) p.verified = p.at;
    return p;
  }

  private async lookup(site: string, kid: string): Promise<Secret | null> {
    const r = await this.cli(["lookup", ...this.attrs(site, kid)], { ok: [0, 1] });
    if (r.rc === 1 || !r.out.length) return null;
    return new Secret(rstripBytes(r.out, "\n"));
  }

  private parse(ptr: Pointer): [string, string] {
    this.checkPointer(ptr);
    const loc = String(ptr.loc), i = loc.indexOf(":");
    const [site, kid] = i < 0 ? [loc, ""] : [loc.slice(0, i), loc.slice(i + 1)];
    return [validate("site", site)!, validate("key_id", kid)!];
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    const s = await this.lookup(...this.parse(ptr));
    if (s === null) throw new StoreError("secret-tool: item not found", { kind: "not_found" });
    return s;
  }

  override async find(q: Query): Promise<Pointer[]> {
    const r = await this.cli(["search", "--all", "service", STORED_NAME, FIELD_SITE, q.site, "managed_by", MARKER], {
      ok: [0, 1],
    });
    const ids = [...r.errText().matchAll(new RegExp(`attribute\\.${FIELD_ID} = ([0-9a-f]{12})`, "g"))].map((m) => m[1]);
    return [...new Set(ids)].map((k) => pointer(this.name, accountOf(q.site, k), null, { key_id: k }));
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    const [site, kid] = this.parse(ptr);
    if (kid !== ctx.key_id) {
      throw new StoreError("secret-tool: pointer doesn't belong to this key", { kind: "refused" });
    }
    if ((await this.lookup(site, kid)) === null) return "absent"; // only items with our marker + id match
    await this.cli(["clear", ...this.attrs(site, kid)]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `Secret Service: ${STORED_NAME} ${ptr.loc}`;
  }
}

export const STORES = [SecretToolStore];
