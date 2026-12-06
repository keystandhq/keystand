// Azure Key Vault via `az` (kgstores/azure_kv.py; EXPERIMENTAL: the JSON shapes Keystand parses aren't shown in the
// docs, and `secret delete` is marked deprecated there).
//   az keyvault secret set --vault-name V --name N --file F --encoding utf-8 --tags k=v ...   (0600 temp file)
//   az keyvault secret show --vault-name V --name N -o json
//   az keyvault secret list --vault-name V -o json
//   az keyvault secret delete --vault-name V --name N   [+ purge if stores.azure-kv.purge]
// Name keygal-<site>-<id> (only letters, digits, '-'), tags managed_by/keygal_id/keygal_site.
import {
  Caps,
  FIELD_ID,
  FIELD_SITE,
  type KeyCtx,
  MARKER,
  type OptionSpec,
  type Pointer,
  pointer,
  type Query,
  Secret,
  Store,
  STORED_NAME,
  StoreError,
  StoreStatus,
  validate,
} from "./base.ts";
import { type Result, withSecretFile } from "./runner.ts";
import { get, lastPart, needHome, or, scopeOf } from "./_py.ts";

export const NAME_RE = new RegExp(`^${STORED_NAME}-([a-z0-9-]{1,64})-([0-9a-f]{12})$`);

export class AzureKvStore extends Store {
  static override storeName = "azure-kv";
  static override title = "Azure Key Vault";
  static override caps = new Caps({ read: true, find: true, delete: true });
  static override binary = "az";
  static override authEnv = ["AZURE_CONFIG_DIR"];
  static override verifiedDocs = false;
  static override experimental = true;
  static override docs = "https://learn.microsoft.com/en-us/cli/azure/keyvault/secret?view=azure-cli-latest";
  static override options: Record<string, OptionSpec> = {
    vault: ["name", ["global", "project", "inline"]],
    purge: ["bool", ["global"]],
  };
  static override installHint = "install the Azure CLI (az)";
  static override loginHint = "run `az login`";
  static override timeout = 40.0;
  static override listBy = "value" as const; // pointer read / find
  static override after = "restart" as const;
  static override afterNote = "apps that cached the secret need a restart or redeploy";

  vault(): string {
    const v = this.opt("vault");
    if (!v) throw new StoreError("azure-kv: set stores.azure-kv.vault", { kind: "invalid" });
    return v;
  }

  static sname(site: string, kid: string): string {
    return `${STORED_NAME}-${validate("site", site)!.replaceAll("_", "-")}-${validate("key_id", kid)}`;
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      await this.cli(["account", "show", "-o", "json"], { timeout: 15 });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `not logged in (${e.kind})`, this.cls.loginHint);
    }
    if (!this.opt("vault")) return new StoreStatus(true, false, "logged in; no vault set", "set stores.azure-kv.vault");
    return new StoreStatus(true, true, `vault ${this.opt("vault")}`);
  }

  override errorKind(r: Result) {
    const e = r.errText();
    if (e.includes("SecretNotFound") || e.includes("was not found")) return "not_found" as const;
    if (e.includes("az login")) return "not_ready" as const;
    if (e.includes("Forbidden")) return "denied" as const;
    return super.errorKind(r);
  }

  private async show(name: string): Promise<any> {
    try {
      return or(
        (await this.cli(["keyvault", "secret", "show", "--vault-name", this.vault(), "--name", name, "-o", "json"]))
          .json(),
        {},
      );
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") return null;
      throw e;
    }
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const name = AzureKvStore.sname(ctx.site, ctx.key_id);
    await withSecretFile(secret, needHome(this.home, this.name), async (f) => {
      await this.cli(
        [
          "keyvault",
          "secret",
          "set",
          "--vault-name",
          this.vault(),
          "--name",
          name,
          "--file",
          f,
          "--encoding",
          "utf-8",
          "--tags",
          `managed_by=${MARKER}`,
          `${FIELD_ID}=${ctx.key_id}`,
          `${FIELD_SITE}=${ctx.site}`,
          "-o",
          "none",
        ],
        { secrets: [secret] },
      );
    });
    return pointer(this.name, name, { vault: this.vault() });
  }

  private nameOf(ptr: Pointer): string {
    this.checkPointer(ptr);
    if (!NAME_RE.test(ptr.loc)) throw new StoreError("azure-kv: malformed pointer", { kind: "invalid" });
    return ptr.loc;
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    const d = await this.show(this.nameOf(ptr));
    if (!d || !get(d, "value")) throw new StoreError("azure-kv: no value", { kind: "not_found" });
    return new Secret(d.value);
  }

  override async find(q: Query): Promise<Pointer[]> {
    const d = or(
      (await this.cli(["keyvault", "secret", "list", "--vault-name", this.vault(), "-o", "json"])).json(),
      [],
    );
    const out: Pointer[] = [];
    for (const s of Array.isArray(d) ? d : []) {
      const t = or(get(s, "tags"), {});
      const name = lastPart(String(get(s, "name") || get(s, "id") || "").replace(/\/+$/, ""), "/");
      if (get(t, "managed_by") === MARKER && get(t, FIELD_SITE) === q.site && NAME_RE.test(name)) {
        out.push(pointer(this.name, name, { vault: this.vault() }, { key_id: get(t, FIELD_ID) }));
      }
    }
    return out;
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    const name = this.nameOf(ptr);
    const cur = await this.show(name);
    if (!cur) return "absent";
    const t = or(get(cur, "tags"), {});
    if (get(t, "managed_by") !== MARKER || get(t, FIELD_ID) !== ctx.key_id) {
      throw new StoreError("azure-kv: secret isn't Keystand's (tag mismatch); left alone", { kind: "refused" });
    }
    await this.cli(["keyvault", "secret", "delete", "--vault-name", this.vault(), "--name", name, "-o", "none"]);
    if (this.opt("purge")) {
      await this.cli(["keyvault", "secret", "purge", "--vault-name", this.vault(), "--name", name]);
    }
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `Azure Key Vault: ${scopeOf(ptr).vault}/${ptr.loc}`;
  }
}

export const STORES = [AzureKvStore];
