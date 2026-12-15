// Bitwarden Password Manager via `bw` (kgstores/bw.py; needs an unlocked session: BW_SESSION).
// `bw status` JSON, `bw create item` / `bw create folder` reading base64 JSON from stdin, `bw list items --search
// --folderid`, `bw get item`, `bw delete item [--permanent]`, `--nointeraction`. Keystand never runs `bw unlock`.
// Items: folder "Keystand", name keystand/<site>/<id>, login.password = key, custom fields managed_by=keystand,
// keystand_id, keystand_site. Items from before the rename (folder "KeyGal", keygal/... names, managed_by=keygal,
// keygal_* fields) are still found, read and deleted; with no folder option, the old default folders are searched.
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
  validate,
} from "./base.ts";
import type { Result } from "./runner.ts";
import { b64, get, or, pyDumps, scopeOf } from "./_py.ts";
import * as facts from "../../core/facts.ts";

const enc = (obj: unknown): Uint8Array => new TextEncoder().encode(b64(pyDumps(obj)));

export class BwStore extends Store {
  static override storeName = "bw";
  static override title = "Bitwarden";
  static override caps = new Caps({ read: true, find: true, delete: true });
  static override binary = "bw";
  // CA: self-hosted servers on a private CA
  static override authEnv = ["BW_SESSION", "BITWARDENCLI_APPDATA_DIR", "NODE_EXTRA_CA_CERTS"];
  static override verifiedDocs = true;
  static override docs = "https://bitwarden.com/help/cli/";
  static override options: Record<string, OptionSpec> = {
    folder: ["vault", ["global", "project", "inline"]],
    permanent: ["bool", ["global"]],
  };
  static override installHint = "install the Bitwarden CLI (npm i -g @bitwarden/cli or brew install bitwarden-cli)";
  static override loginHint = "In the terminal where your agent runs: export BW_SESSION=$(bw unlock --raw), and " +
    "list BW_SESSION in stores.bw.forward_env. Another terminal will not work.";
  static override timeout = 30.0;
  static override listBy = "value" as const; // pointer read / find
  static override after = "restart" as const;
  static override afterNote = "picked up on the next start";

  folderName(): string {
    return this.opt("folder") || DEFAULT_FOLDER;
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    let st: unknown;
    try {
      st = get(or((await this.cli(["status", "--nointeraction"], { timeout: 10 })).json(), {}), "status");
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, e.message, this.cls.loginHint);
    }
    // `bw` is the Password Manager: items go to your personal vault (not shared with an organization)
    if (st === "unlocked") {
      return new StoreStatus(true, true, `unlocked; your personal vault, folder ${this.folderName()}`);
    }
    if (st === "locked") {
      return new StoreStatus(true, false, "Bitwarden is locked (your personal vault)", this.cls.loginHint);
    }
    return new StoreStatus(true, false, "not logged in", "run `bw login`, then: " + this.cls.loginHint);
  }

  override errorKind(r: Result) {
    const e = (r.errText() + r.text()).toLowerCase();
    if (e.includes("not found")) return "not_found" as const;
    if (e.includes("you are not logged in")) return "not_ready" as const;
    if (
      e.includes("vault is locked") || e.includes("master password") || e.includes("session key is invalid")
    ) return "locked" as const;
    return super.errorKind(r);
  }

  override fixFor(kind: string): string | null {
    if (kind === "not_ready") return "run `bw login`, then: " + this.cls.loginHint;
    return super.fixFor(kind);
  }

  private async folderId(create: boolean, name = this.folderName()): Promise<string | null> {
    for (const f of or((await this.cli(["list", "folders", "--search", name, "--nointeraction"])).json(), [])) {
      if (get(f, "name") === name) return validate("opaque", f.id)!;
    }
    if (!create) return null;
    const f = or((await this.cli(["create", "folder", "--nointeraction"], { stdin: enc({ name }) })).json(), {});
    return validate("opaque", get(f, "id"))!;
  }

  private async items(fid: string, search: string): Promise<any[]> {
    const d = or(
      (await this.cli(["list", "items", "--folderid", fid, "--search", search, "--nointeraction"])).json(),
      [],
    );
    return Array.isArray(d) ? d : [];
  }

  static f(item: any, name: string): any {
    const hit = (or(get(item, "fields"), []) as any[]).find((f) => get(f, "name") === name);
    return hit === undefined ? null : get(hit, "value") ?? null;
  }

  private ours(item: any, kid: string): boolean {
    return isMarker(BwStore.f(item, "managed_by")) && fieldOf((n) => BwStore.f(item, n), "id") === kid;
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const fid = (await this.folderId(true))!;
    const name = itemName(ctx.site, ctx.key_id);
    for (const it of await this.items(fid, name)) {
      if (
        get(it, "name") === name && this.ours(it, ctx.key_id) &&
        await Store.matches(new Secret(or(get(or(get(it, "login"), {}), "password"), "")), ctx.sha256)
      ) {
        return pointer(this.name, validate("opaque", it.id)!, { folder: this.folderName(), name });
      }
    }
    const item = {
      type: 1,
      name,
      folderId: fid,
      notes: "Managed by Keystand",
      favorite: false,
      login: { username: null, password: secret.revealStr(), uris: [] },
      fields: [
        { name: "managed_by", value: MARKER, type: 0 },
        { name: FIELD_ID, value: ctx.key_id, type: 0 },
        { name: FIELD_SITE, value: ctx.site, type: 0 },
        ...(ctx.meta ? [{ name: FIELD_PERMS, value: ctx.meta, type: 0 }] : []),
        ...BwStore.factFields(facts.flat(ctx.facts, { skip: facts.OWN_FIELDS })),
      ],
    };
    const out = or(
      (await this.cli(["create", "item", "--nointeraction"], { stdin: new Secret(enc(item)), secrets: [secret] }))
        .json(),
      {},
    );
    if (!get(out, "id")) throw new StoreError("bw: created the item but got no id back");
    return pointer(this.name, validate("opaque", out.id)!, { folder: this.folderName(), name });
  }

  private async getItem(iid: string): Promise<any> {
    const it = or((await this.cli(["get", "item", validate("opaque", iid)!, "--nointeraction"])).json(), {});
    if (get(it, "deletedDate")) { // `bw get item` still returns items in the trash (seen live, bw 2026.11)
      throw new StoreError("bw: item is in the trash", { kind: "not_found" });
    }
    return it;
  }

  override async read(ptr: Pointer, _ctx: KeyCtx | null = null): Promise<Secret> {
    this.checkPointer(ptr);
    const pw = get(or(get(await this.getItem(ptr.loc), "login"), {}), "password");
    if (!pw) throw new StoreError("bw: item has no password", { kind: "not_found" });
    return new Secret(pw);
  }

  override async find(q: Query): Promise<Pointer[]> {
    const out: Pointer[] = [], seen = new Set<string>();
    const folders = this.opt("folder") ? [this.opt("folder")] : [...DEFAULT_FOLDERS];
    for (const folder of folders) {
      const fid = await this.folderId(false, folder);
      if (!fid) continue;
      for (const stored of STORED_NAMES) {
        for (const it of await this.items(fid, `${stored}/${q.site}/`)) {
          const parsed = parseItemName(get(it, "name"));
          if (parsed && parsed[0] === q.site && this.ours(it, parsed[1]) && !seen.has(it.id)) {
            seen.add(it.id);
            out.push(
              pointer(this.name, validate("opaque", it.id)!, { folder, name: it.name }, {
                key_id: parsed[1],
              }),
            );
          }
        }
      }
    }
    return out;
  }

  override async meta(ptr: Pointer): Promise<string | null> {
    this.checkPointer(ptr);
    const it = await this.getItem(ptr.loc);
    return fieldOf((n) => BwStore.f(it, n), "perms");
  }

  override async delete(ptr: Pointer, ctx: KeyCtx): Promise<string> {
    this.checkPointer(ptr);
    let it: any;
    try {
      it = await this.getItem(ptr.loc);
    } catch (e) {
      if (e instanceof StoreError && e.kind === "not_found") return "absent";
      throw e;
    }
    if (!this.ours(it, ctx.key_id)) {
      throw new StoreError("bw: item isn't Keystand's (marker/id mismatch); left alone", { kind: "refused" });
    }
    await this.cli(["delete", "item", ptr.loc, "--nointeraction", ...(this.opt("permanent") ? ["--permanent"] : [])]);
    return "deleted";
  }

  override describe(ptr: Pointer): string {
    const sc = scopeOf(ptr);
    return `Bitwarden (personal vault): ${sc.folder ?? "?"} / ${sc.name ?? ptr.loc}`;
  }

  // ---- key facts: custom fields next to the marker ----
  static override factsOnCreate = true;
  static override markerItem = true;

  private static factFields(flat: Record<string, string>): any[] {
    return Object.entries(flat).map(([k, v]) => ({ name: k, value: v, type: 0 }));
  }

  override async writeFacts(ptr: Pointer, ctx: KeyCtx, f: Record<string, any>): Promise<void> {
    this.checkPointer(ptr);
    const it = await this.getItem(ptr.loc);
    const pw = new Secret(or(get(or(get(it, "login"), {}), "password"), ""));
    if (!this.ours(it, ctx.key_id) || !(await Store.matches(pw, ctx.sha256))) {
      throw new StoreError("bw: item isn't Keystand's (marker/id/value mismatch); facts not written", {
        kind: "refused",
      });
    }
    const keep = (or(get(it, "fields"), []) as any[]).filter((x) =>
      !(facts.isFactField(get(x, "name")) && !facts.OWN_FIELDS.includes(get(x, "name")))
    );
    it.fields = [...keep, ...BwStore.factFields(facts.flat(f, { skip: facts.OWN_FIELDS }))];
    await this.cli(["edit", "item", ptr.loc, "--nointeraction"], { stdin: new Secret(enc(it)), secrets: [pw] });
  }

  override async readFacts(ptr: Pointer): Promise<Record<string, any> | null> {
    this.checkPointer(ptr);
    const it = await this.getItem(ptr.loc);
    if (!isMarker(BwStore.f(it, "managed_by"))) return null;
    const out: Record<string, any> = {};
    for (const x of or(get(it, "fields"), []) as any[]) {
      const k = get(x, "name"), v = get(x, "value");
      if (facts.isFactField(k) && typeof v === "string") out[k] = v;
    }
    return out;
  }

  override async findAll(): Promise<Pointer[]> {
    const out: Pointer[] = [], seen = new Set<string>();
    const folders = this.opt("folder") ? [this.opt("folder")] : [...DEFAULT_FOLDERS];
    for (const folder of folders) {
      const fid = await this.folderId(false, folder);
      if (!fid) continue;
      for (const prefix of STORED_NAMES) {
        for (const it of await this.items(fid, `${prefix}/`)) {
          const parsed = parseItemName(get(it, "name"));
          if (parsed && this.ours(it, parsed[1]) && !seen.has(it.id)) {
            seen.add(it.id);
            out.push(pointer(this.name, validate("opaque", it.id)!, { folder, name: it.name }, {
              key_id: parsed[1],
              site: parsed[0],
            }));
          }
        }
      }
    }
    return out;
  }
}

export const STORES = [BwStore];
