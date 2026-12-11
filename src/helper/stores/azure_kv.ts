// Azure Key Vault via `az` (kgstores/azure_kv.py; EXPERIMENTAL: the JSON shapes Keystand parses aren't shown in the
// docs, and `secret delete` is marked deprecated there).
//   az keyvault secret set --vault-name V --name N --file F --encoding utf-8 --tags k=v ...   (0600 temp file)
//   az keyvault secret show --vault-name V --name N -o json
//   az keyvault secret list --vault-name V -o json
//   az keyvault secret delete --vault-name V --name N   [+ purge if stores.azure-kv.purge]
// Name keystand-<site>-<id> (only letters, digits, '-'), tags managed_by/keystand_id/keystand_site. Secrets from
// before the rename (keygal-<site>-<id>, keygal_* tags) are still found, read and deleted.
import {
  Caps,
  FIELD_ID,
  FIELD_SITE,
  fieldOf,
  isMarker,
  type KeyCtx,
  MARKER,
  type OptionSpec,
  type Pointer,
  pointer,
  type Query,
  Secret,
  Store,
  STORED_NAME,
  STORED_NAMES,
  StoreError,
  StoreStatus,
  validate,
} from "./base.ts";
import { type Result, withSecretFile } from "./runner.ts";
import { get, lastPart, needHome, or, rstripBytes, scopeOf } from "./_py.ts";

export const NAME_RE = new RegExp(`^(?:${STORED_NAMES.join("|")})-([a-z0-9-]{1,64})-([0-9a-f]{12})$`);

/** A name no Keystand secret has: status asks for it to prove the login can reach the vault. */
const PROBE = "keystand-probe-000000000000";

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
    // a login can be fine while the vault name, the network or the access policy isn't: ask for a secret that is never
    // there. SecretNotFound is the good answer.
    try {
      await this.cli(["keyvault", "secret", "show", "--vault-name", this.vault(), "--name", PROBE, "-o", "none"], {
        timeout: 20,
      });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      if (e.kind !== "not_found") return new StoreStatus(true, false, e.message, e.fix);
    }
    return new StoreStatus(true, true, `vault ${this.opt("vault")}`);
  }

  override errorKind(r: Result) {
    const e = r.errText();
    // soft delete: the name stays taken until the deleted secret is purged or recovered
    if (/ObjectIsDeletedButRecoverable|deleted but recoverable|currently in a deleted/i.test(e)) {
      return "conflict" as const;
    }
    if (e.includes("SecretNotFound") || e.includes("was not found")) return "not_found" as const;
    // expired or missing login: "Please run 'az login'", "Interactive authentication is needed", AADSTS70043 ...
    if (e.includes("az login") || e.includes("AADSTS") || e.includes("Interactive authentication")) {
      return "not_ready" as const;
    }
    if (e.includes("Forbidden") || e.includes("AuthorizationFailed")) return "denied" as const;
    if (/Failed to resolve|Name or service not known|nodename nor servname|getaddrinfo|Max retries exceeded/i.test(e)) {
      return "unreachable" as const; // a vault name that doesn't resolve (or no network)
    }
    return super.errorKind(r);
  }

  override fixFor(kind: string): string | null {
    if (kind === "conflict") {
      return `that name is soft-deleted: run \`az keyvault secret purge --vault-name ${
        this.opt("vault") ?? "<vault>"
      } --name <name>\` (or \`recover\`), or set stores.azure-kv.purge`;
    }
    if (kind === "unreachable") return "check stores.azure-kv.vault (the vault's name, not its URL) and the network";
    if (kind === "denied") {
      return "give this login the Key Vault Secrets Officer role (or a get/set/list/delete access policy) on the vault";
    }
    return super.fixFor(kind);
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
    const name = this.nameOf(ptr);
    const d = await this.show(name);
    if (!d) throw new StoreError("azure-kv: no value", { kind: "not_found" });
    if (!get(d, "value") && !("value" in d)) {
      // newer az builds leave the value out of `show` unless asked (`--as-plain-text`); older ones don't know the flag
      const r = await this.cli([
        "keyvault",
        "secret",
        "show",
        "--vault-name",
        this.vault(),
        "--name",
        name,
        "--as-plain-text",
      ]);
      const t = rstripBytes(r.out, "\n");
      if (!t.length) throw new StoreError("azure-kv: no value", { kind: "not_found" });
      return new Secret(t);
    }
    if (!get(d, "value")) throw new StoreError("azure-kv: no value", { kind: "not_found" });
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
      if (isMarker(get(t, "managed_by")) && fieldOf((n) => get(t, n), "site") === q.site && NAME_RE.test(name)) {
        out.push(pointer(this.name, name, { vault: this.vault() }, { key_id: fieldOf((n) => get(t, n), "id") }));
      }
    }
    return out;
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    const name = this.nameOf(ptr);
    const cur = await this.show(name);
    if (!cur) return "absent";
    const t = or(get(cur, "tags"), {});
    if (!isMarker(get(t, "managed_by")) || fieldOf((n) => get(t, n), "id") !== ctx.key_id) {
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
