// 1Password via `op` (kgstores/op.py; desktop-app integration or a service account: OP_SERVICE_ACCOUNT_TOKEN).
//   op item create --vault V --category "API Credential" --title T --tags keystand --format json -   (JSON on stdin)
//   op item list --vault V --tags <marker> --format json   (each marker: keystand, keyrack, keygal)
//   op item get <id> --vault V --format json --reveal
//   op item delete <id> --vault V [--archive]
//   op whoami
//   op vault list --format json   (no vault configured: which default vault exists; `op` can't create vaults)
// Items: title keystand/<site>/<id>, tag "keystand", fields credential (CONCEALED), keystand_id, keystand_site.
// Items from before the rename (title keygal/..., tag "keygal", keygal_* fields, default vault "KeyGal") are still
// found, read and deleted; with no vault option set, the old default vaults are searched too. With no vault
// configured, new items go to the first of Keystand, Keyrack, KeyGal that exists; with none, op is not ready.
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
import { redact, type Result } from "./runner.ts";
import { get, or, pyDumps, scopeOf } from "./_py.ts";
import * as facts from "../../core/facts.ts";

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
  static override loginHint = "unlock 1Password (Touch ID or the desktop app), then rerun";
  /** Only when op has no account at all (no desktop app integration): the service-account route, config included. */
  static readonly NO_ACCOUNT_FIX =
    "in the 1Password app turn on Settings > Developer > Integrate with 1Password CLI; " +
    "without the app, set OP_SERVICE_ACCOUNT_TOKEN and list it in stores.op.forward_env";
  static override timeout = 30.0;
  static override listBy = "value" as const; // pointer read / find
  static override after = "restart" as const;
  static override afterNote = "`op run` / `op read` pick it up on the next start";

  static readonly NO_VAULT_FIX = `create a vault named ${DEFAULT_FOLDER} in 1Password, or set stores.op.vault`;
  private writeVaultCache: string | null = null;

  private vaultName(): string {
    return this.opt("vault") || DEFAULT_FOLDER;
  }

  /** Where new items go: the configured vault, else the first default (Keystand, Keyrack, KeyGal) that exists. */
  async writeVault(): Promise<string | null> {
    if (this.opt("vault")) return this.opt("vault");
    if (this.writeVaultCache === null) {
      const r = await this.cli(
        ["vault", "list", "--format", "json", ...(this.opt("account") ? ["--account", this.opt("account")] : [])],
        { timeout: 15 },
      );
      const d = or(r.json(), []);
      const names = new Set((Array.isArray(d) ? d : []).map((v: any) => get(v, "name")));
      this.writeVaultCache = DEFAULT_FOLDERS.find((v) => names.has(v)) ?? "";
    }
    return this.writeVaultCache || null;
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
      if (e.kind === "timeout") {
        return new StoreStatus(
          true,
          false,
          "1Password didn't answer (an approval prompt may be waiting)",
          "approve the 1Password prompt (Touch ID / unlock the app), then retry",
        );
      }
      const noAccount = /no accounts configured/i.test(e.message);
      return new StoreStatus(
        true,
        false,
        `not signed in: ${e.message.replace(/^op: /, "")}`,
        noAccount ? OpStore.NO_ACCOUNT_FIX : this.cls.loginHint,
        "signed_out",
      );
    }
    let vault: string | null;
    try {
      vault = await this.writeVault();
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `couldn't list vaults (${e.kind})`, OpStore.NO_VAULT_FIX);
    }
    if (!vault) {
      return new StoreStatus(true, false, `signed in; no vault named ${DEFAULT_FOLDER}`, OpStore.NO_VAULT_FIX);
    }
    return new StoreStatus(true, true, `signed in; vault ${vault}`);
  }

  /** op prints a `[ERROR] <date> <message>` line; its "no accounts" text is several lines with the fix first. */
  override reason(r: Result, secrets: Secret[] = []): string {
    const lines = r.errText().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const err = [...lines].reverse().find((l) => l.startsWith("[ERROR]")) ?? lines[0];
    return err
      ? redact(err.replace(/^\[ERROR\]\s+\d{4}\/\d\d\/\d\d \d\d:\d\d:\d\d\s+/, ""), [...secrets, ...r.secrets]).slice(
        0,
        200,
      )
      : r.safeErr(secrets);
  }

  override errorKind(r: Result) {
    const e = r.errText().toLowerCase();
    if (
      e.includes("isn't an item") || e.includes("isn't a vault") || e.includes("not found") || e.includes("no item")
    ) {
      return "not_found" as const;
    }
    if (
      [
        "not currently signed in",
        "no accounts configured",
        "no account found",
        "session expired",
        "authorization prompt dismissed",
        "authorization timeout",
        "lostconnectiontoapp",
        "signin",
      ]
        .some((w) => e.includes(w))
    ) return "not_ready" as const;
    return super.errorKind(r);
  }

  /** Items tagged with any of our markers in `vault`, each once. */
  private async items(vault = this.vaultName()): Promise<any[]> {
    const out: any[] = [], seen = new Set<string>();
    for (const tag of MARKERS) {
      const r: Result = await this.cli(["item", "list", "--tags", tag, "--format", "json", ...this.common(vault)]);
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
        ...OpStore.factFields(facts.flat(ctx.facts, { skip: facts.OWN_FIELDS })),
      ],
      ...(ctx.facts ? { sections: [OpStore.SECTION] } : {}),
    }));
  }

  static readonly SECTION = { id: "keystand", label: "Keystand" };

  private static factFields(flat: Record<string, string>): any[] {
    return Object.entries(flat).map(([k, v]) => ({
      id: k,
      label: k,
      type: "STRING",
      value: v,
      section: { id: OpStore.SECTION.id },
    }));
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const title = itemName(ctx.site, ctx.key_id);
    const vault = await this.writeVault();
    if (!vault) {
      throw new StoreError(`op: no vault named ${DEFAULT_FOLDER}; ${OpStore.NO_VAULT_FIX}`, { kind: "not_ready" });
    }
    const existing = (await this.items(vault)).find((i) => get(i, "title") === title);
    if (existing) {
      const item = await this.getItem(existing.id, vault);
      if (
        fieldOf((n) => OpStore.field(item, n), "id") === ctx.key_id &&
        await Store.matches(new Secret(or(OpStore.field(item, "credential"), "")), ctx.sha256)
      ) {
        return pointer(this.name, existing.id, { vault, title }, { verified: null });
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
        ...this.common(vault),
        "-",
      ],
      { stdin: new Secret(this.template(ctx, secret)), secrets: [secret] },
    );
    const iid = get(or(r.json(), {}), "id");
    if (!iid) throw new StoreError("op: created the item but got no id back", { kind: "error" });
    return pointer(this.name, validate("opaque", iid)!, { vault, title });
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    this.checkPointer(ptr);
    const v = OpStore.field(await this.getItem(ptr.loc, this.vaultOf(ptr)), "credential");
    if (!v) throw new StoreError("op: item has no credential", { kind: "not_found" });
    return new Secret(v);
  }

  override async find(q: Query): Promise<Pointer[]> {
    const out: Pointer[] = [], failed: StoreError[] = [];
    const vaults = this.readVaults();
    for (const vault of vaults) {
      // as kgstores/op.py: with no vault configured, a default vault that doesn't exist (or can't be listed) is
      // skipped; only a configured vault failing, or every default failing, is an error (else adoption would silently
      // never happen and a duplicate key would be minted)
      let items: any[];
      try {
        items = await this.items(vault);
      } catch (e) {
        if (!(e instanceof StoreError)) throw e;
        failed.push(e);
        continue;
      }
      for (const i of items) {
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
    if (failed.length && (this.opt("vault") || failed.length === vaults.length)) throw failed[failed.length - 1];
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

  // ---- key facts: fields in a "Keystand" section (keystand_id/site/perms stay where create put them) ----
  static override factsOnCreate = true;
  static override markerItem = true;

  private static async isOurs(item: any, ctx: KeyCtx): Promise<boolean> {
    const cred = or(OpStore.field(item, "credential"), "");
    return OpStore.ours(item) && fieldOf((n) => OpStore.field(item, n), "id") === ctx.key_id &&
      await Store.matches(new Secret(cred), ctx.sha256);
  }

  override async writeFacts(ptr: Pointer, ctx: KeyCtx, f: Record<string, any>): Promise<void> {
    this.checkPointer(ptr);
    const vault = this.vaultOf(ptr);
    const item = await this.getItem(ptr.loc, vault);
    if (!(await OpStore.isOurs(item, ctx))) {
      throw new StoreError("op: item isn't Keystand's (tag/id/value mismatch); facts not written", { kind: "refused" });
    }
    const cred = new Secret(or(OpStore.field(item, "credential"), ""));
    const fresh = facts.flat(f, { skip: facts.OWN_FIELDS });
    const fields = (or(get(item, "fields"), []) as any[]).filter((x) =>
      !(facts.isFactField(get(x, "label")) && !facts.OWN_FIELDS.includes(get(x, "label")))
    );
    item.fields = [...fields, ...OpStore.factFields(fresh)];
    const secs = (or(get(item, "sections"), []) as any[]).filter((x) =>
      x && typeof x === "object" && !Array.isArray(x) && x.id !== OpStore.SECTION.id
    );
    item.sections = [...secs, ...(Object.keys(fresh).length ? [OpStore.SECTION] : [])];
    await this.cli(["item", "edit", ptr.loc, "--format", "json", ...this.common(vault)], {
      stdin: new Secret(pyDumps(item)),
      secrets: [cred],
    });
  }

  override async readFacts(ptr: Pointer): Promise<Record<string, any> | null> {
    this.checkPointer(ptr);
    const item = await this.getItem(ptr.loc, this.vaultOf(ptr));
    if (!OpStore.ours(item)) return null;
    const out: Record<string, any> = {};
    for (const x of or(get(item, "fields"), []) as any[]) {
      const k = get(x, "label"), v = get(x, "value");
      if (facts.isFactField(k) && typeof v === "string") out[k] = v;
    }
    return out;
  }

  override async findAll(): Promise<Pointer[]> {
    const out: Pointer[] = [], seen = new Set<string>(), failed: StoreError[] = [];
    const vaults = this.readVaults();
    for (const vault of vaults) {
      let items: any[];
      try {
        items = await this.items(vault);
      } catch (e) {
        if (!(e instanceof StoreError)) throw e;
        failed.push(e);
        continue;
      }
      for (const i of items) {
        const parsed = parseItemName(get(i, "title"));
        if (parsed && OpStore.ours(i) && !seen.has(i.id)) {
          seen.add(i.id);
          out.push(pointer(this.name, validate("opaque", i.id)!, { vault, title: i.title }, {
            key_id: parsed[1],
            site: parsed[0],
          }));
        }
      }
    }
    if (failed.length && (this.opt("vault") || failed.length === vaults.length)) throw failed[failed.length - 1];
    return out;
  }
}

export const STORES = [OpStore];
