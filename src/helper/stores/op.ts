// 1Password via `op` (kgstores/op.py; desktop-app integration or a service account: OP_SERVICE_ACCOUNT_TOKEN).
//   op item create --vault V --category "API Credential" --title T --tags keystand --format json -   (JSON on stdin)
//   op item list --vault V --tags <marker> --format json   (each marker: keystand, keyrack, keygal)
//   op item get <id> --vault V --format json --reveal
//   op item delete <id> --vault V [--archive]
//   op whoami
// Items: title keystand/<site>/<id>, tag "keystand", fields credential (CONCEALED), keystand_id, keystand_site.
// Items from before the rename (title keygal/..., tag "keygal", keygal_* fields, default vault "KeyGal") are still
// found, read and deleted; with no vault option set, the old default vaults are searched too.
import {
  Caps,
  DEFAULT_FOLDER,
  DEFAULT_FOLDERS,
  FIELD_ID,
  FIELD_PERMS,
  FIELD_SITE,
  fieldOf,
  isMarker,
  itemName,
  type KeyCtx,
  MARKER,
  MARKERS,
  type OptionSpec,
  parseItemName,
  type Pointer,
  pointer,
  type Query,
  Secret,
  Store,
  StoreError,
  StoreStatus,
  validate,
} from "./base.ts";
import type { Result } from "./runner.ts";
import { get, or, pyDumps, scopeOf } from "./_py.ts";

export class OpStore extends Store {
  static override storeName = "op";
  static override title = "1Password";
  static override caps = new Caps({ read: true, find: true, delete: true });
  static override binary = "op";
  static override authEnv = [
    "OP_SERVICE_ACCOUNT_TOKEN",
    "OP_ACCOUNT",
    "OP_BIOMETRIC_UNLOCK_ENABLED",
    "OP_CONFIG_DIR",
    "XDG_CONFIG_HOME",
  ];
  static override verifiedDocs = true;
  static override docs = "https://www.1password.dev/cli/reference/management-commands/item";
  static override options: Record<string, OptionSpec> = {
    vault: ["vault", ["global", "project", "inline"]],
    account: ["account", ["global"]],
    archive: ["bool", ["global"]],
  };
  static override installHint = "brew install 1password-cli (then Settings > Developer > Integrate with 1Password CLI)";
  static override loginHint = "unlock 1Password (or set OP_SERVICE_ACCOUNT_TOKEN and list it in stores.op.forward_env)";
  static override timeout = 30.0;
  static override listBy = "value" as const; // pointer read / find
  static override after = "restart" as const;
  static override afterNote = "`op run` / `op read` pick it up on the next start";

  private vaultName(): string {
    return this.opt("vault") || DEFAULT_FOLDER;
  }

  /** Where find looks: the configured vault, else the default and the pre-rename defaults. */
  private readVaults(): string[] {
    return this.opt("vault") ? [this.opt("vault")] : [...DEFAULT_FOLDERS];
  }

  /** The vault a pointer names (old pointers name the old default vault), else the configured one. */
  private vaultOf(ptr: Pointer): string {
    const v = scopeOf(ptr).vault;
    return typeof v === "string" && v ? validate("vault", v)! : this.vaultName();
  }

  common(vault = this.vaultName()): string[] {
    const a = ["--vault", vault];
    if (this.opt("account")) a.push("--account", this.opt("account"));
    return a;
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      await this.cli(["whoami", ...(this.opt("account") ? ["--account", this.opt("account")] : [])], { timeout: 10 });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `not signed in (${e.kind})`, this.cls.loginHint);
    }
    return new StoreStatus(true, true, `signed in; vault ${this.vaultName()}`);
  }

  override errorKind(r: Result) {
    const e = r.errText().toLowerCase();
    if (e.includes("isn't an item") || e.includes("not found") || e.includes("no item")) return "not_found" as const;
    if (
      [
        "not currently signed in",
        "no accounts configured",
        "authorization prompt dismissed",
        "lostconnectiontoapp",
        "signin",
      ]
        .some((w) => e.includes(w))
    ) return "not_ready" as const;
    return super.errorKind(r);
  }

  /** Items tagged with any of our markers in `vault`, each once (an old vault that doesn't exist lists nothing). */
  private async items(vault = this.vaultName(), tolerateMissing = false): Promise<any[]> {
    const out: any[] = [], seen = new Set<string>();
    for (const tag of MARKERS) {
      let r: Result;
      try {
        r = await this.cli(["item", "list", "--tags", tag, "--format", "json", ...this.common(vault)]);
      } catch (e) {
        if (tolerateMissing && e instanceof StoreError && e.kind === "not_found") return out;
        throw e;
      }
      const d = or(r.json(), []);
      for (const i of Array.isArray(d) ? d : []) {
        if (i && typeof i.id === "string" && !seen.has(i.id)) {
          seen.add(i.id);
          out.push(i);
        }
      }
    }
    return out;
  }

  private async getItem(itemId: string, vault = this.vaultName()): Promise<any> {
    validate("opaque", itemId);
    return or(
      (await this.cli(["item", "get", itemId, "--format", "json", "--reveal", ...this.common(vault)])).json(),
      {},
    );
  }

  private static ours(item: any): boolean {
    return (or(get(item, "tags"), []) as unknown[]).some(isMarker);
  }

  static field(item: any, label: string): any {
    for (const f of or(get(item, "fields"), [])) {
      if (get(f, "label") === label || get(f, "id") === label) return get(f, "value") ?? null;
    }
    return null;
  }

  private template(ctx: KeyCtx, secret: Secret): Uint8Array {
    return new TextEncoder().encode(pyDumps({
      title: itemName(ctx.site, ctx.key_id),
      fields: [
        { id: "credential", label: "credential", type: "CONCEALED", value: secret.revealStr() },
        { id: FIELD_ID, label: FIELD_ID, type: "STRING", value: ctx.key_id },
        { id: FIELD_SITE, label: FIELD_SITE, type: "STRING", value: ctx.site },
        ...(ctx.meta ? [{ id: FIELD_PERMS, label: FIELD_PERMS, type: "STRING", value: ctx.meta }] : []),
      ],
    }));
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const title = itemName(ctx.site, ctx.key_id);
    const existing = (await this.items()).find((i) => get(i, "title") === title);
    if (existing) {
      const item = await this.getItem(existing.id);
      if (
        fieldOf((n) => OpStore.field(item, n), "id") === ctx.key_id &&
        await Store.matches(new Secret(or(OpStore.field(item, "credential"), "")), ctx.sha256)
      ) {
        return pointer(this.name, existing.id, { vault: this.vaultName(), title }, { verified: null });
      }
    }
    const r = await this.cli(
      [
        "item",
        "create",
        "--category",
        "API Credential",
        "--title",
        title,
        "--tags",
        MARKER,
        "--format",
        "json",
        ...this.common(),
        "-",
      ],
      { stdin: new Secret(this.template(ctx, secret)), secrets: [secret] },
    );
    const iid = get(or(r.json(), {}), "id");
    if (!iid) throw new StoreError("op: created the item but got no id back", { kind: "error" });
    return pointer(this.name, validate("opaque", iid)!, { vault: this.vaultName(), title });
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    this.checkPointer(ptr);
    const v = OpStore.field(await this.getItem(ptr.loc, this.vaultOf(ptr)), "credential");
    if (!v) throw new StoreError("op: item has no credential", { kind: "not_found" });
    return new Secret(v);
  }

  override async find(q: Query): Promise<Pointer[]> {
    const out: Pointer[] = [];
    const vaults = this.readVaults();
    for (const vault of vaults) {
      // the old default vaults may not exist: that's "nothing there", not an error
      for (const i of await this.items(vault, vault !== vaults[0])) {
        const parsed = parseItemName(get(i, "title"));
        if (parsed && parsed[0] === q.site && OpStore.ours(i)) {
          out.push(
            pointer(this.name, validate("opaque", i.id)!, { vault, title: i.title }, {
              key_id: parsed[1],
            }),
          );
        }
      }
    }
    return out;
  }

  override async meta(ptr: Pointer): Promise<string | null> {
    this.checkPointer(ptr);
    const item = await this.getItem(ptr.loc, this.vaultOf(ptr));
    return fieldOf((n) => OpStore.field(item, n), "perms");
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    this.checkPointer(ptr);
    let item: any;
    try {
      item = await this.getItem(ptr.loc, this.vaultOf(ptr));
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") return "absent";
      throw e;
    }
    if (!OpStore.ours(item) || fieldOf((n) => OpStore.field(item, n), "id") !== ctx.key_id) {
      throw new StoreError("op: item isn't Keystand's (tag/id mismatch); left alone", { kind: "refused" });
    }
    await this.cli([
      "item",
      "delete",
      ptr.loc,
      ...this.common(this.vaultOf(ptr)),
      ...(this.opt("archive") ? ["--archive"] : []),
    ]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    const sc = scopeOf(ptr);
    return `1Password: ${sc.vault ?? "?"} / ${sc.title ?? ptr.loc}`;
  }
}

export const STORES = [OpStore];
