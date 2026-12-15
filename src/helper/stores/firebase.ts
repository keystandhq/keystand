// Firebase (Cloud Functions for Firebase) secrets via `firebase functions:secrets:*` (kgstores/firebase.py).
// `functions:secrets:set NAME --data-file -` reads the value from stdin; `functions:secrets:access NAME` prints the
// latest value (read in memory only, to match by fingerprint; never shown); `functions:secrets:destroy NAME --force`
// deletes. Functions that use a secret must be redeployed to get a new value. The CLI can't list every secret, so
// listing checks the names the repo uses (opts._names, from defineSecret).
import {
  Caps,
  type HeldRow,
  type KeyCtx,
  type OptionSpec,
  type Pointer,
  pointer,
  Secret,
  Store,
  StoreError,
  StoreStatus,
  validate,
} from "./base.ts";
import { get, isObj, isUpper, lastPart, rstripBytes, scopeOf, truthy } from "./_py.ts";

export class FirebaseStore extends Store {
  static override storeName = "firebase";
  static override title = "Firebase Functions secret";
  static override caps = new Caps({ read: true, find: false, delete: true, scoped_to_project: true });
  static override binary = "firebase";
  static override authEnv = ["GOOGLE_APPLICATION_CREDENTIALS", "FIREBASE_TOKEN"];
  static override verifiedDocs = true;
  static override docs = "https://firebase.google.com/docs/functions/config-env#secret-manager";
  static override options: Record<string, OptionSpec> = { project: ["name", ["global", "project", "inline"]] };
  static override installHint = "npm i -g firebase-tools";
  static override loginHint = "run `firebase login`";
  static override timeout = 60.0;
  static override detectRules = [
    { file: "firebase.json", why: "firebase.json", opts: { project: [".firebaserc", "json", "projects.default"] } },
  ];
  static override listBy = "value" as const;
  static override after = "redeploy" as const;
  static override afterNote = "functions that use the secret get the new value when redeployed";

  target(project: unknown = null): string[] {
    const p = project || this.opt("project");
    if (!p) {
      throw new StoreError("firebase: set the project (--to firebase:project=ID; .firebaserc has it)", {
        kind: "invalid",
      });
    }
    return ["--project", validate("name", p)!, "--non-interactive"];
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    let d: unknown;
    try {
      const r = await this.cli(["login:list", "--json"], { timeout: 30 });
      d = r.text().trim().startsWith("{") ? r.json() : {};
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `not logged in (${e.kind})`, this.cls.loginHint);
    }
    if (isObj(d) && d.status === "success" && !truthy(d.result)) {
      return new StoreStatus(true, false, "not logged in", this.cls.loginHint);
    }
    return new StoreStatus(true, true, "logged in");
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const t = this.target();
    await this.cli(["functions:secrets:set", ctx.var, "--data-file", "-", ...t], { stdin: secret, secrets: [secret] });
    return pointer(this.name, `firebase:${t[1]}:${ctx.var}`, { project: t[1] });
  }

  private parse(ptr: Pointer): [unknown, string] {
    this.checkPointer(ptr);
    return [scopeOf(ptr).project, validate("var", lastPart(String(ptr.loc), ":"))!];
  }

  private async access(project: unknown, variable: string): Promise<Secret | null> {
    let out: Uint8Array;
    try {
      out = (await this.cli(["functions:secrets:access", variable, ...this.target(project)])).out;
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") return null;
      throw e;
    }
    const v = rstripBytes(out, "\r\n");
    return v.length ? new Secret(v) : null;
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    const s = await this.access(...this.parse(ptr));
    if (s === null) throw new StoreError("firebase: secret not found", { kind: "not_found" });
    return s;
  }

  override async delete(ptr: Pointer, ctx: KeyCtx | null): Promise<string> {
    const [project, variable] = this.parse(ptr);
    const cur = await this.access(project, variable);
    if (cur === null) return "absent";
    if (ctx && (await cur.sha256()) !== ctx.sha256) return "left_alone"; // holds another value now: not ours to delete
    await this.cli(["functions:secrets:destroy", variable, "--force", ...this.target(project)]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    return `Firebase project ${scopeOf(ptr).project}: ${lastPart(String(ptr.loc), ":")}`;
  }

  override async listHeld(): Promise<HeldRow[]> {
    const out: HeldRow[] = [];
    for (const name of (this.opts._names || []) as unknown[]) {
      if (typeof name !== "string" || !isUpper(name)) continue;
      if ((await this.access(null, validate("var", name)!)) !== null) out.push({ name });
    }
    return out;
  }

  override async heldSecret(row: HeldRow): Promise<Secret> {
    const s = await this.access(null, validate("var", row.name)!);
    if (s === null) throw new StoreError("firebase: secret not found", { kind: "not_found" });
    return s;
  }

  override afterCommand(ptr: Pointer | null = null): string {
    const p = get(scopeOf(ptr), "project") || this.opt("project");
    return "firebase deploy --only functions" + (p ? ` --project ${validate("name", p)}` : "");
  }
}

export const STORES = [FirebaseStore];
