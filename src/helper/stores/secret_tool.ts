// Linux Secret Service via `secret-tool` (kgstores/secret_tool.py; the default recovery store on Linux).
// store reads the secret from stdin; attributes are the Keystand marker and id. secret-tool(1): lookup exits 1 with
// no output when not found; search prints attributes on stderr. Items from before the rename carry the KeyGal
// spelling (service=keygal, keygal_id, keygal_site, managed_by=keygal; keyrack in principle): read, found and
// cleared too, never written.
import {
  Caps,
  type KeyCtx,
  type Pointer,
  pointer,
  type Query,
  Secret,
  Store,
  STORED_NAME,
  STORED_NAMES,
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

  /** The attributes an item carries; `spelling` = keystand for new items, keyrack/keygal for old ones. */
  attrs(site: string, keyId: string, spelling: string = STORED_NAME): string[] {
    return [
      "service",
      spelling,
      "account",
      accountOf(site, keyId),
      `${spelling}_id`,
      keyId,
      `${spelling}_site`,
      site,
      "managed_by",
      spelling,
    ];
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    const r = await this.run([this.binary!, "lookup", "service", "keystand-probe", "account", "none"], {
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
    if (secret.revealStr().endsWith("\n")) { // lookup output is stripped of its final newline
      throw new StoreError("secret-tool: the key ends in a line break; it wouldn't read back the same", {
        kind: "refused",
      });
    }
    await this.cli(
      ["store", `--label=keystand ${accountOf(ctx.site, ctx.key_id)}`, ...this.attrs(ctx.site, ctx.key_id)],
      { stdin: secret, secrets: [secret] },
    );
    const p = pointer(this.name, accountOf(ctx.site, ctx.key_id));
    if (await Store.matches(await this.lookup(ctx.site, ctx.key_id), ctx.sha256)) p.verified = p.at;
    return p;
  }

  /** The value under any spelling, new first. */
  private async lookup(site: string, kid: string): Promise<Secret | null> {
    for (const spelling of STORED_NAMES) {
      const r = await this.cli(["lookup", ...this.attrs(site, kid, spelling)], { ok: [0, 1] });
      if (r.rc === 1 || !r.out.length) continue;
      return new Secret(rstripBytes(r.out, "\n"));
    }
    return null;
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
    const ids: string[] = [];
    for (const n of STORED_NAMES) {
      const r = await this.cli(["search", "--all", "service", n, `${n}_site`, q.site, "managed_by", n], {
        ok: [0, 1],
      });
      ids.push(...[...r.errText().matchAll(new RegExp(`attribute\\.${n}_id = ([0-9a-f]{12})`, "g"))].map((m) => m[1]));
    }
    return [...new Set(ids)].map((k) => pointer(this.name, accountOf(q.site, k), null, { key_id: k }));
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    const [site, kid] = this.parse(ptr);
    if (kid !== ctx.key_id) {
      throw new StoreError("secret-tool: pointer doesn't belong to this key", { kind: "refused" });
    }
    // only items with one of our markers + this id match; clear every spelling that holds one
    let deleted = false;
    for (const spelling of STORED_NAMES) {
      const r = await this.cli(["lookup", ...this.attrs(site, kid, spelling)], { ok: [0, 1] });
      if (r.rc === 1 || !r.out.length) continue;
      await this.cli(["clear", ...this.attrs(site, kid, spelling)]);
      deleted = true;
    }
    return deleted ? "deleted" : "absent";
  }

  override describe(ptr: Pointer): string {
    return `Secret Service: ${STORED_NAME} ${ptr.loc}`;
  }
}

export const STORES = [SecretToolStore];
