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
import { get, needHome, or, pyDumps } from "./_py.ts";
import * as facts from "../../core/facts.ts";

/** A name no Keystand secret has: status asks for it to prove region, credentials and permission. */
const PROBE = "keystand/probe/000000000000";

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
  static override loginHint = "run `aws sso login` (or `aws login`, or `aws configure`)";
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

  /** The profile and region the CLI will use, for messages (names only). */
  where(): { profile: string; region: string } {
    return {
      profile: this.opt("profile") || this.env.AWS_PROFILE || "default",
      region: this.opt("region") || this.env.AWS_REGION || this.env.AWS_DEFAULT_REGION || "the profile's region",
    };
  }

  /** How long AWS keeps a deleted secret (the recovery window; 0 = deleted at once). */
  recoveryDays(): number {
    const days = this.opt("recovery_window_days");
    return days === null || days === undefined ? 7 : days === 0 ? 0 : Math.max(7, Math.min(30, days));
  }

  loginFor(): string {
    const p = this.where().profile;
    return `run \`aws sso login --profile ${p}\` (or \`aws configure --profile ${p}\` for access keys)`;
  }

  override deletedNote(): string | null {
    const d = this.recoveryDays();
    return d
      ? `AWS keeps it scheduled for deletion for ${d} days (the recovery window; \`aws secretsmanager ` +
        "restore-secret` brings it back until then), and the name can't be reused before that"
      : "deleted at once (no recovery window)";
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    const w = this.where();
    const at = `profile ${w.profile}, region ${w.region}`;
    let who: any;
    try {
      who = or((await this.cli(["sts", "get-caller-identity", ...this.common()], { timeout: 15 })).json(), {});
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(
        true,
        false,
        `no AWS credentials for ${at} (${e.kind})`,
        this.loginFor(),
      );
    }
    // sts needs no region and no Secrets Manager permission: ask Secrets Manager itself for a secret that is never
    // there. ResourceNotFound is the good answer; no region, a wrong profile or AccessDenied say what to fix.
    try {
      await this.cli(["secretsmanager", "describe-secret", "--secret-id", PROBE, ...this.common()], { timeout: 15 });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      if (e.kind !== "not_found") return new StoreStatus(true, false, `${e.message} (${at})`, e.fix);
    }
    return new StoreStatus(true, true, `account ${get(who, "Account") ?? "?"} (${at})`);
  }

  override fixFor(kind: string): string | null {
    if (kind === "conflict") {
      return "that name is scheduled for deletion: run `aws secretsmanager restore-secret --secret-id <name>`, or wait out the recovery window";
    }
    if (kind === "not_ready") return this.loginFor();
    if (kind === "invalid") {
      const w = this.where();
      return `set stores.aws-sm.region (or AWS_REGION) and check stores.aws-sm.profile (now: profile ${w.profile}, ` +
        `region ${w.region})`;
    }
    if (kind === "denied") {
      return "allow secretsmanager:CreateSecret, GetSecretValue, PutSecretValue, DescribeSecret, TagResource, ListSecrets and DeleteSecret";
    }
    return super.fixFor(kind);
  }

  override errorKind(r: Result) {
    const e = r.errText();
    if (/scheduled for deletion/i.test(e) && !e.includes("ResourceNotFoundException")) return "conflict" as const;
    if (e.includes("ResourceNotFoundException") || e.includes("marked for deletion")) return "not_found" as const;
    // aws CLI v2.43: rc 253 is a configuration error, NoRegion or NoCredentials; a missing profile is rc 255
    if (e.includes("NoRegion") || e.includes("must specify a region")) return "invalid" as const;
    if (/config profile \(.*\) could not be found/.test(e)) return "invalid" as const;
    if (
      e.includes("ExpiredToken") || e.includes("Unable to locate credentials") || e.includes("NoCredentials") ||
      e.includes("InvalidClientTokenId") || e.includes("UnrecognizedClientException") || /\bSSO\b/i.test(e) ||
      e.includes("aws login") || e.includes("aws configure")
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
    const days = this.recoveryDays();
    const extra = days === 0 ? ["--force-delete-without-recovery"] : ["--recovery-window-in-days", String(days)];
    await this.cli(["secretsmanager", "delete-secret", "--secret-id", name, ...extra, ...this.common()]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `AWS Secrets Manager: ${ptr.loc}`;
  }

  // ---- key facts: tags (values up to 256 chars of letters, digits, spaces and _ . : / = + - @; no history) ----
  static override markerItem = true;
  static override markerKeep = true; // a deleted secret's name stays reserved for the recovery window
  static readonly TAG_VALUE = /^[\p{L}\p{N}_ .:/=+\-@]{1,256}$/u;

  static factTags(f: Record<string, any> | null): Record<string, string> {
    const flat = facts.flat(f, { maxLen: 256, history: false, skip: facts.OWN_FIELDS });
    if ("keystand_delivered" in flat) flat.keystand_delivered = flat.keystand_delivered.replaceAll(", ", " ");
    return Object.fromEntries(Object.entries(flat).filter(([, v]) => AwsSmStore.TAG_VALUE.test(v)));
  }

  override async writeFacts(ptr: Pointer, ctx: KeyCtx, f: Record<string, any>): Promise<void> {
    const name = this.nameOf(ptr);
    const cur = await this.describeSecret(name);
    const t = AwsSmStore.tags(cur);
    if (!cur || get(cur, "DeletedDate") || !isMarker(t.managed_by) || fieldOf((n) => t[n], "id") !== ctx.key_id) {
      throw new StoreError("aws-sm: secret isn't Keystand's (tag mismatch); facts not written", { kind: "refused" });
    }
    const v = await this.read(ptr);
    if (!(await Store.matches(v, ctx.sha256))) {
      throw new StoreError("aws-sm: secret holds another value; facts not written", { kind: "refused" });
    }
    const fresh = AwsSmStore.factTags(f);
    const gone = Object.keys(t).filter((k) => facts.isFactField(k) && !facts.OWN_FIELDS.includes(k) && !(k in fresh));
    if (Object.keys(fresh).length) {
      await this.cli([
        "secretsmanager",
        "tag-resource",
        "--secret-id",
        name,
        "--tags",
        pyDumps(Object.entries(fresh).map(([k, x]) => ({ Key: k, Value: x }))),
        ...this.common(),
      ], { secrets: [v] });
    }
    if (gone.length) {
      await this.cli(
        ["secretsmanager", "untag-resource", "--secret-id", name, "--tag-keys", ...gone, ...this.common()],
        {
          secrets: [v],
        },
      );
    }
  }

  override async readFacts(ptr: Pointer): Promise<Record<string, any> | null> {
    const t = AwsSmStore.tags(await this.describeSecret(this.nameOf(ptr)));
    if (!isMarker(t.managed_by)) return null;
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(t)) {
      if (facts.isFactField(k) && typeof v === "string" && k !== FIELD_PERMS) out[k] = v;
    }
    if ("keystand_delivered" in out) {
      out.keystand_delivered = out.keystand_delivered.split(/\s+/).filter(Boolean).join(", ");
    }
    return out;
  }

  override async findAll(): Promise<Pointer[]> {
    const out: Pointer[] = [];
    for (const prefix of STORED_NAMES) {
      const d = or(
        (await this.cli([
          "secretsmanager",
          "list-secrets",
          "--filters",
          `Key=name,Values=${prefix}/`,
          `Key=tag-key,Values=${prefix}_id`,
          ...this.common(),
        ])).json(),
        {},
      );
      for (const s of or(get(d, "SecretList"), []) as unknown[]) {
        const parsed = parseItemName(get(s, "Name"));
        if (parsed && isMarker(AwsSmStore.tags(s).managed_by)) {
          out.push(pointer(this.name, get(s, "Name"), this.regionScope(), { key_id: parsed[1], site: parsed[0] }));
        }
      }
    }
    return out;
  }
}

export const STORES = [AwsSmStore];
