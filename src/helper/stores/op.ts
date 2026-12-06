// 1Password via `op` (kgstores/op.py; desktop-app integration or a service account: OP_SERVICE_ACCOUNT_TOKEN).
//   op item create --vault V --category "API Credential" --title T --tags keygal --format json -   (JSON on stdin)
//   op item list --vault V --tags keygal --format json
//   op item get <id> --vault V --format json --reveal
//   op item delete <id> --vault V [--archive]
//   op whoami
// Items: title keygal/<site>/<id>, tag "keygal", fields credential (CONCEALED), keygal_id, keygal_site.
import {
  Caps,
  DEFAULT_FOLDER,
  FIELD_ID,
  FIELD_PERMS,
  FIELD_SITE,
  itemName,
  type KeyCtx,
  MARKER,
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

  common(): string[] {
    const a = ["--vault", this.vaultName()];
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

  private async items(): Promise<any[]> {
    const r = await this.cli(["item", "list", "--tags", MARKER, "--format", "json", ...this.common()]);
    const d = or(r.json(), []);
    return Array.isArray(d) ? d : [];
  }

  private async getItem(itemId: string): Promise<any> {
    validate("opaque", itemId);
    return or((await this.cli(["item", "get", itemId, "--format", "json", "--reveal", ...this.common()])).json(), {});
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
        OpStore.field(item, FIELD_ID) === ctx.key_id &&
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
    const v = OpStore.field(await this.getItem(ptr.loc), "credential");
    if (!v) throw new StoreError("op: item has no credential", { kind: "not_found" });
    return new Secret(v);
  }

  override async find(q: Query): Promise<Pointer[]> {
    const out: Pointer[] = [];
    for (const i of await this.items()) {
      const parsed = parseItemName(get(i, "title"));
      if (parsed && parsed[0] === q.site && (or(get(i, "tags"), []) as unknown[]).includes(MARKER)) {
        out.push(
          pointer(this.name, validate("opaque", i.id)!, { vault: this.vaultName(), title: i.title }, {
            key_id: parsed[1],
          }),
        );
      }
    }
    return out;
  }

  override async meta(ptr: Pointer): Promise<string | null> {
    this.checkPointer(ptr);
    return OpStore.field(await this.getItem(ptr.loc), FIELD_PERMS);
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    this.checkPointer(ptr);
    let item: any;
    try {
      item = await this.getItem(ptr.loc);
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") return "absent";
      throw e;
    }
    if (!(or(get(item, "tags"), []) as unknown[]).includes(MARKER) || OpStore.field(item, FIELD_ID) !== ctx.key_id) {
      throw new StoreError("op: item isn't Keystand's (tag/id mismatch); left alone", { kind: "refused" });
    }
    await this.cli(["item", "delete", ptr.loc, ...this.common(), ...(this.opt("archive") ? ["--archive"] : [])]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    const sc = scopeOf(ptr);
    return `1Password: ${sc.vault ?? "?"} / ${sc.title ?? ptr.loc}`;
  }
}

export const STORES = [OpStore];
