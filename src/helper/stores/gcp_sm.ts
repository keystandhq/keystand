// Google Secret Manager via `gcloud` (kgstores/gcp_sm.py).
//   gcloud secrets create ID --replication-policy=automatic --labels=k=v,... --data-file=- --project=P
//   gcloud secrets versions add ID --data-file=-          (value on stdin)
//   gcloud secrets versions access latest --secret=ID
//   gcloud secrets list --filter=labels.k=v --format=json
//   gcloud secrets delete ID --quiet
// Secret id keystand-<site>-<id>; labels managed_by=keystand, keystand_id, keystand_site, and keystand_perms_0..7
// (perms/scope as "b32-" + lowercase base32 split into 63-char pieces; left off when it needs more than 8 labels).
// Secrets from before the rename (keygal-<site>-<id>, keygal_* labels) are still found, read and deleted.
import { decode, encodeB32 } from "../../core/perms.ts";
import {
  Caps,
  FIELD_ID,
  FIELD_PERMS,
  FIELD_SITE,
  fieldNames,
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
import type { Result } from "./runner.ts";
import { get, lastPart, or, rstripBytes, scopeOf } from "./_py.ts";
import * as facts from "../../core/facts.ts";

export const PERM_LABELS = 8; // perms/scope labels at most (GCP allows 64 labels per secret)
export const ID_RE = new RegExp(`^(?:${STORED_NAMES.join("|")})-([a-z0-9][a-z0-9_-]{0,63})-([0-9a-f]{12})$`);

/** A secret id no Keystand secret has: status asks for it to prove project, API and permission. */
const PROBE = "keystand-probe-000000000000";

export class GcpSmStore extends Store {
  static override storeName = "gcp-sm";
  static override title = "Google Secret Manager";
  static override caps = new Caps({ read: true, find: true, delete: true });
  static override binary = "gcloud";
  static override authEnv = [
    "CLOUDSDK_CONFIG",
    "CLOUDSDK_CORE_PROJECT",
    "GOOGLE_APPLICATION_CREDENTIALS",
    "CLOUDSDK_ACTIVE_CONFIG_NAME",
  ];
  static override verifiedDocs = true;
  static override docs = "https://docs.cloud.google.com/sdk/gcloud/reference/secrets/create";
  static override options: Record<string, OptionSpec> = { project: ["name", ["global", "project", "inline"]] };
  static override installHint = "install the Google Cloud SDK (gcloud)";
  // gcloud uses its own login; client libraries in an app use Application Default Credentials, a separate login
  static override loginHint = "run `gcloud auth login` (Keystand uses gcloud's own login; " +
    "`gcloud auth application-default login` is a separate login, the one your app's Google client libraries read)";
  static override timeout = 30.0;
  static override listBy = "value" as const; // pointer read / find
  static override after = "restart" as const;
  static override afterNote = "apps that cached the secret need a restart or redeploy";

  common(): string[] {
    const p = this.opt("project");
    if (!p) throw new StoreError("gcp-sm: set stores.gcp-sm.project (or --to gcp-sm:project=P)", { kind: "invalid" });
    return ["--project", p, "--quiet"];
  }

  static sid(site: string, kid: string): string {
    return `${STORED_NAME}-${validate("site", site)}-${validate("key_id", kid)}`;
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      await this.cli(["auth", "print-access-token", "--quiet"], { timeout: 15 }); // output discarded, never shown
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `not logged in (${e.kind})`, this.cls.loginHint);
    }
    if (!this.opt("project")) {
      return new StoreStatus(true, false, "logged in; no project set", "set stores.gcp-sm.project");
    }
    // A token can be fine while the project, the API or the permission isn't: ask Secret Manager for a secret that is
    // never there. NOT_FOUND is the good answer.
    try {
      await this.cli(["secrets", "describe", PROBE, "--format=json", ...this.common()], { timeout: 20 });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      if (e.kind !== "not_found") return new StoreStatus(true, false, e.message, e.fix);
    }
    return new StoreStatus(true, true, `project ${this.opt("project")}`);
  }

  private apiOff = false; // set by errorKind for the call that failed, read by fixFor right after

  override errorKind(r: Result) {
    const e = r.errText(), low = e.toLowerCase();
    this.apiOff = false;
    // the API switched off answers PERMISSION_DENIED with reason SERVICE_DISABLED: look for it first
    if (e.includes("SERVICE_DISABLED") || low.includes("has not been used in project")) {
      this.apiOff = true;
      return "not_ready" as const;
    }
    if (
      e.includes("gcloud auth login") || e.includes("gcloud auth application-default login") ||
      low.includes("reauthentication") || low.includes("problem refreshing your current auth tokens") ||
      low.includes("active account selected")
    ) return "not_ready" as const;
    if (e.includes("NOT_FOUND") || low.includes("not found")) return "not_found" as const;
    if (e.includes("PERMISSION_DENIED")) return "denied" as const;
    return super.errorKind(r);
  }

  override fixFor(kind: string): string | null {
    if (this.apiOff) {
      return `gcloud services enable secretmanager.googleapis.com --project ${this.opt("project") ?? "<project>"}`;
    }
    if (kind === "denied") {
      return "grant your gcloud account, on the project, a custom role with secretmanager.secrets.create, .get, " +
        ".list, .update, .delete, secretmanager.versions.add and .access (the one predefined role with all of them " +
        "is roles/secretmanager.admin; for reading only, roles/secretmanager.secretAccessor is enough)";
    }
    return super.fixFor(kind);
  }

  private async describeSecret(sid: string): Promise<any> {
    try {
      return or((await this.cli(["secrets", "describe", sid, "--format=json", ...this.common()])).json(), {});
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") return null;
      throw e;
    }
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const sid = GcpSmStore.sid(ctx.site, ctx.key_id);
    const cur = await this.describeSecret(sid);
    if (cur) {
      const lab = or(get(cur, "labels"), {});
      if (fieldOf((n) => get(lab, n), "id") !== ctx.key_id) {
        throw new StoreError("gcp-sm: a secret with that id isn't Keystand's", { kind: "conflict" });
      }
      await this.cli(["secrets", "versions", "add", sid, "--data-file=-", ...this.common()], {
        stdin: secret,
        secrets: [secret],
      });
    } else {
      let extra = "";
      if (ctx.meta) {
        const b = encodeB32(...decode(ctx.meta)!);
        const parts: string[] = [];
        for (let i = 0; i < b.length; i += 63) parts.push(b.slice(i, i + 63));
        if (parts.length <= PERM_LABELS) extra = parts.map((v, i) => `,${FIELD_PERMS}_${i}=${v}`).join("");
      }
      await this.cli(
        [
          "secrets",
          "create",
          sid,
          "--replication-policy=automatic",
          `--labels=managed_by=${MARKER},${FIELD_ID}=${ctx.key_id},${FIELD_SITE}=${ctx.site}${extra}`,
          "--data-file=-",
          ...this.common(),
        ],
        { stdin: secret, secrets: [secret] },
      );
    }
    return pointer(this.name, sid, { project: this.opt("project") });
  }

  private sidOf(ptr: Pointer): string {
    this.checkPointer(ptr);
    if (!ID_RE.test(ptr.loc)) throw new StoreError("gcp-sm: malformed pointer", { kind: "invalid" });
    return ptr.loc;
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    const r = await this.cli([
      "secrets",
      "versions",
      "access",
      "latest",
      `--secret=${this.sidOf(ptr)}`,
      ...this.common(),
    ]);
    return new Secret(rstripBytes(r.out, "\n"));
  }

  override async find(q: Query): Promise<Pointer[]> {
    const out: Pointer[] = [], seen = new Set<string>();
    const siteFields = fieldNames("site");
    for (const [i, marker] of STORED_NAMES.entries()) {
      const d = or(
        (await this.cli([
          "secrets",
          "list",
          `--filter=labels.${siteFields[i]}=${q.site} AND labels.managed_by=${marker}`,
          "--format=json",
          ...this.common(),
        ])).json(),
        [],
      );
      for (const s of Array.isArray(d) ? d : []) {
        const sid = lastPart(String(get(s, "name") || ""), "/");
        const m = sid.match(ID_RE);
        if (m && m[1] === q.site && !seen.has(sid)) {
          seen.add(sid);
          out.push(pointer(this.name, sid, { project: this.opt("project") }, { key_id: m[2] }));
        }
      }
    }
    return out;
  }

  override async meta(ptr: Pointer): Promise<string | null> {
    const lab = or(get(or(await this.describeSecret(this.sidOf(ptr)), {}), "labels"), {});
    for (const field of fieldNames("perms")) {
      const parts: string[] = [];
      for (let i = 0; i < PERM_LABELS; i++) {
        const v = get(lab, `${field}_${i}`);
        if (v === undefined || v === null) break;
        parts.push(v);
      }
      if (parts.length) return parts.join("");
    }
    return null;
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    const sid = this.sidOf(ptr);
    const cur = await this.describeSecret(sid);
    if (!cur) return "absent";
    const lab = or(get(cur, "labels"), {});
    if (!isMarker(get(lab, "managed_by")) || fieldOf((n) => get(lab, n), "id") !== ctx.key_id) {
      throw new StoreError("gcp-sm: secret isn't Keystand's (label mismatch); left alone", { kind: "refused" });
    }
    await this.cli(["secrets", "delete", sid, ...this.common()]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `Google Secret Manager: ${scopeOf(ptr).project}/${ptr.loc}`;
  }

  // ---- key facts: labels (ids, dates, states; lowercase [a-z0-9_-] up to 63; times as 20261206t100200z) ----
  static override markerItem = true;
  static readonly LABEL_FACTS = [
    "keystand_site_key_id",
    "keystand_created",
    "keystand_expires",
    "keystand_state",
    "keystand_source",
    "keystand_minting",
    "keystand_updated",
  ];
  static readonly LABEL_VALUE = /^[a-z0-9_-]{1,63}$/;

  private static timeLabel(v: string): string | null {
    const t = facts.parseTime(v);
    return t
      ? t.toISOString().replace(/\.\d{3}Z$/, "z").replaceAll("-", "").replaceAll(":", "").replace("T", "t")
      : null;
  }

  private static timeBack(v: string | null | undefined): string | null {
    const m = (v ?? "").match(/^(\d{4})(\d{2})(\d{2})t(\d{2})(\d{2})(\d{2})z$/);
    return m ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z` : null;
  }

  static factLabels(f: Record<string, any> | null): Record<string, string> {
    const out: Record<string, string> = {};
    for (
      let [k, v] of Object.entries(
        facts.flat(f, { maxLen: 100, history: false, only: GcpSmStore.LABEL_FACTS }),
      ) as Array<[string, string | null]>
    ) {
      if (k === "keystand_updated") v = GcpSmStore.timeLabel(v!);
      else if (k === "keystand_minting") {
        const i = v!.indexOf(" ");
        const m = (i < 0 ? v! : v!.slice(0, i)).toLowerCase();
        const t = GcpSmStore.timeLabel(i < 0 ? "" : v!.slice(i + 1));
        v = t && /^[a-z0-9-]{1,40}$/.test(m) ? `${m}_${t}` : null;
      }
      if (v && GcpSmStore.LABEL_VALUE.test(v)) out[k] = v;
    }
    return out;
  }

  override async writeFacts(ptr: Pointer, ctx: KeyCtx, f: Record<string, any>): Promise<void> {
    const sid = this.sidOf(ptr);
    const cur = await this.describeSecret(sid);
    const lab = or(get(or(cur, {}), "labels"), {});
    if (!cur || !isMarker(get(lab, "managed_by")) || fieldOf((n) => get(lab, n), "id") !== ctx.key_id) {
      throw new StoreError("gcp-sm: secret isn't Keystand's (label mismatch); facts not written", { kind: "refused" });
    }
    const v = await this.read(ptr);
    if (!(await Store.matches(v, ctx.sha256))) {
      throw new StoreError("gcp-sm: secret holds another value; facts not written", { kind: "refused" });
    }
    const fresh = GcpSmStore.factLabels(f);
    const gone = Object.keys(lab).filter((k) => GcpSmStore.LABEL_FACTS.includes(k) && !(k in fresh));
    const args = ["secrets", "update", sid];
    if (Object.keys(fresh).length) {
      args.push("--update-labels=" + Object.entries(fresh).map(([k, x]) => `${k}=${x}`).join(","));
    }
    if (gone.length) args.push("--remove-labels=" + gone.join(","));
    if (Object.keys(fresh).length || gone.length) await this.cli([...args, ...this.common()], { secrets: [v] });
  }

  override async readFacts(ptr: Pointer): Promise<Record<string, any> | null> {
    const lab = or(get(or(await this.describeSecret(this.sidOf(ptr)), {}), "labels"), {});
    if (!isMarker(get(lab, "managed_by"))) return null;
    const out: Record<string, any> = {};
    for (const k of [FIELD_ID, FIELD_SITE, ...GcpSmStore.LABEL_FACTS]) {
      if (typeof get(lab, k) === "string") out[k] = get(lab, k);
    }
    if ("keystand_updated" in out) out.keystand_updated = GcpSmStore.timeBack(out.keystand_updated);
    if ("keystand_minting" in out) {
      const s = out.keystand_minting as string, i = s.lastIndexOf("_");
      const m = i < 0 ? "" : s.slice(0, i), t = GcpSmStore.timeBack(i < 0 ? s : s.slice(i + 1));
      out.keystand_minting = m && t ? `${m} ${t}` : null;
    }
    return Object.fromEntries(Object.entries(out).filter(([, x]) => x));
  }

  override async findAll(): Promise<Pointer[]> {
    const out: Pointer[] = [], seen = new Set<string>();
    for (const marker of STORED_NAMES) {
      const d = or(
        (await this.cli(["secrets", "list", `--filter=labels.managed_by=${marker}`, "--format=json", ...this.common()]))
          .json(),
        [],
      );
      for (const s of Array.isArray(d) ? d : []) {
        const sid = lastPart(String(get(s, "name") || ""), "/");
        const m = sid.match(ID_RE);
        if (m && !seen.has(sid)) {
          seen.add(sid);
          out.push(pointer(this.name, sid, { project: this.opt("project") }, { key_id: m[2], site: m[1] }));
        }
      }
    }
    return out;
  }
}

export const STORES = [GcpSmStore];
