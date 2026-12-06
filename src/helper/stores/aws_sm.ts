// AWS Secrets Manager via the `aws` CLI v2 (kgstores/aws_sm.py).
// The value goes in a 0600 temp file (`--secret-string file://...`), deleted right after; never argv. Name
// keystand/<site>/<id>, tags managed_by/keystand_id/keystand_site (+ keystand_perms: perms/scope as "b32-" base32,
// since tag values can't hold `*`, `,` or `;`). Secrets from before the rename (keygal/... names, keygal_* tags) are
// still found, read and deleted. Revoke schedules deletion with a recovery window
// (stores.aws-sm.recovery_window_days, default 7; 0 = delete without recovery). `stores.aws-sm.endpoint` (global
// config only; https, or http for localhost) is passed as `--endpoint-url`.
import { checkAddr, ConfigError } from "../../core/config.ts";
import { decode, encodeB32 } from "../../core/perms.ts";
import {
  Caps,
  FIELD_ID,
  FIELD_PERMS,
  FIELD_SITE,
  fieldNames,
  fieldOf,
  isMarker,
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
  STORED_NAMES,
  StoreError,
  StoreStatus,
} from "./base.ts";
import { type Result, withSecretFile } from "./runner.ts";
import { get, needHome, or } from "./_py.ts";

export class AwsSmStore extends Store {
  static override storeName = "aws-sm";
  static override title = "AWS Secrets Manager";
  static override caps = new Caps({ read: true, find: true, delete: true });
  static override binary = "aws";
  static override authEnv = [
    "AWS_PROFILE",
    "AWS_REGION",
    "AWS_DEFAULT_REGION",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "AWS_CONFIG_FILE",
    "AWS_SHARED_CREDENTIALS_FILE",
  ];
  static override verifiedDocs = true;
  static override docs = "https://docs.aws.amazon.com/cli/latest/reference/secretsmanager/create-secret.html";
  static override options: Record<string, OptionSpec> = {
    region: ["region", ["global", "project", "inline"]],
    profile: ["name", ["global"]],
    recovery_window_days: ["int", ["global"]],
    endpoint: ["url", ["global"]],
  };
  static override installHint = "install the AWS CLI v2 and run `aws configure` or `aws sso login`";
  static override loginHint = "run `aws sso login` (or `aws configure`)";
  static override timeout = 30.0;
  static override listBy = "value" as const; // pointer read / find
  static override after = "restart" as const;
  static override afterNote = "apps that cached the secret need a restart or redeploy";

  endpoint(): string | null {
    const e = this.opts.endpoint;
    if (!e) return null;
    try {
      return checkAddr(e);
    } catch (x) {
      if (x instanceof ConfigError) throw new StoreError(`aws-sm: ${x.message}`, { kind: "invalid" });
      throw x;
    }
  }

  common(): string[] {
    const a = ["--output", "json"];
    const ep = this.endpoint();
    if (ep) a.push("--endpoint-url", ep);
    if (this.opt("region")) a.push("--region", this.opt("region"));
    if (this.opt("profile")) a.push("--profile", this.opt("profile"));
    return a;
  }

  private regionScope(): Record<string, any> {
    return this.opt("region") ? { region: this.opt("region") } : {};
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    let who: any;
    try {
      who = or((await this.cli(["sts", "get-caller-identity", ...this.common()], { timeout: 15 })).json(), {});
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `no AWS credentials (${e.kind})`, this.cls.loginHint);
    }
    return new StoreStatus(true, true, `account ${get(who, "Account") ?? "?"}`);
  }

  override errorKind(r: Result) {
    const e = r.errText();
    if (e.includes("ResourceNotFoundException") || e.includes("marked for deletion")) return "not_found" as const;
    if (
      r.rc === 253 || e.includes("ExpiredToken") || e.includes("Unable to locate credentials") ||
      e.toLowerCase().includes("sso")
    ) return "not_ready" as const;
    if (e.includes("AccessDenied")) return "denied" as const;
    return super.errorKind(r);
  }

  private async describeSecret(name: string): Promise<any> {
    try {
      return or(
        (await this.cli(["secretsmanager", "describe-secret", "--secret-id", name, ...this.common()])).json(),
        {},
      );
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") return null;
      throw e;
    }
  }

  static tags(d: unknown): Record<string, any> {
    const out: Record<string, any> = {};
    for (const t of or(get(or(d, {}), "Tags"), []) as unknown[]) out[get(t, "Key")] = get(t, "Value");
    return out;
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const name = itemName(ctx.site, ctx.key_id);
    const cur = await this.describeSecret(name);
    await withSecretFile(secret, needHome(this.home, this.name), async (f) => {
      if (cur && !get(cur, "DeletedDate")) {
        const t = AwsSmStore.tags(cur);
        if (fieldOf((n) => t[n], "id") !== ctx.key_id) {
          throw new StoreError("aws-sm: a secret with that name isn't Keystand's", { kind: "conflict" });
        }
        await this.cli(
          [
            "secretsmanager",
            "put-secret-value",
            "--secret-id",
            name,
            "--secret-string",
            `file://${f}`,
            ...this.common(),
          ],
          { secrets: [secret] },
        );
      } else {
        const tags = [
          `Key=managed_by,Value=${MARKER}`,
          `Key=${FIELD_ID},Value=${ctx.key_id}`,
          `Key=${FIELD_SITE},Value=${ctx.site}`,
        ];
        if (ctx.meta) {
          const b = encodeB32(...decode(ctx.meta)!);
          if (b.length <= 256) tags.push(`Key=${FIELD_PERMS},Value=${b}`);
        }
        await this.cli(
          [
            "secretsmanager",
            "create-secret",
            "--name",
            name,
            "--secret-string",
            `file://${f}`,
            "--description",
            "Managed by Keystand",
            "--tags",
            ...tags,
            ...this.common(),
          ],
          { secrets: [secret] },
        );
      }
    });
    return pointer(this.name, name, this.regionScope());
  }

  private nameOf(ptr: Pointer): string {
    this.checkPointer(ptr);
    if (!parseItemName(ptr.loc)) throw new StoreError("aws-sm: malformed pointer", { kind: "invalid" });
    return ptr.loc;
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    const d = or(
      (await this.cli(["secretsmanager", "get-secret-value", "--secret-id", this.nameOf(ptr), ...this.common()]))
        .json(),
      {},
    );
    if (!get(d, "SecretString")) throw new StoreError("aws-sm: no value", { kind: "not_found" });
    return new Secret(d.SecretString);
  }

  override async find(q: Query): Promise<Pointer[]> {
    const out: Pointer[] = [], seen = new Set<string>();
    const idFields = fieldNames("id");
    for (const [i, stored] of STORED_NAMES.entries()) {
      const d = or(
        (await this.cli([
          "secretsmanager",
          "list-secrets",
          "--filters",
          `Key=name,Values=${stored}/${q.site}/`,
          `Key=tag-key,Values=${idFields[i]}`,
          ...this.common(),
        ])).json(),
        {},
      );
      for (const s of or(get(d, "SecretList"), []) as unknown[]) {
        const name = get(s, "Name");
        const parsed = parseItemName(name);
        if (parsed && parsed[0] === q.site && isMarker(AwsSmStore.tags(s).managed_by) && !seen.has(name)) {
          seen.add(name);
          out.push(pointer(this.name, name, this.regionScope(), { key_id: parsed[1] }));
        }
      }
    }
    return out;
  }

  override async meta(ptr: Pointer): Promise<string | null> {
    const t = AwsSmStore.tags(await this.describeSecret(this.nameOf(ptr)));
    return fieldOf((n) => t[n], "perms");
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    const name = this.nameOf(ptr);
    const cur = await this.describeSecret(name);
    if (!cur || get(cur, "DeletedDate")) return "absent";
    const t = AwsSmStore.tags(cur);
    if (!isMarker(t.managed_by) || fieldOf((n) => t[n], "id") !== ctx.key_id) {
      throw new StoreError("aws-sm: secret isn't Keystand's (tag mismatch); left alone", { kind: "refused" });
    }
    let days = this.opt("recovery_window_days");
    days = days === null ? 7 : days;
    const extra = days === 0
      ? ["--force-delete-without-recovery"]
      : ["--recovery-window-in-days", String(Math.max(7, Math.min(30, days)))];
    await this.cli(["secretsmanager", "delete-secret", "--secret-id", name, ...extra, ...this.common()]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `AWS Secrets Manager: ${ptr.loc}`;
  }
}

export const STORES = [AwsSmStore];
