// Configuration: which stores a key goes to (kgstores/config.py). The global ~/.keystand/config.json is the
// only file that may define stores, endpoints, binaries or env forwarding; a project .keystand.json may only
// choose among enabled stores. Old key names (sinks, sink_options) still load. No KEYSTAND_* (or older KEYRACK_*) env var is read.
import * as fs from "./fs.ts";
import { isAbsolute, join } from "./path.ts";
import { homeDir, isWindows } from "./platform.ts";
import { pyRepr } from "./pyrepr.ts";
import { codePointCompare, dumps } from "./pyjson.ts";
import { InvalidIdent, valid, validate } from "./idents.ts";
import * as perms from "./perms.ts";
import * as facts from "./facts.ts";
import { ID_REF_RE, shapeOk } from "./labels.ts";
import { urlsplit } from "./pyurl.ts";
import { projectFile } from "./compat.ts";
import table from "./stores_table.json" with { type: "json" };

export interface StoreInfo {
  title: string;
  caps: {
    read: boolean;
    find: boolean;
    delete: boolean;
    write_only: boolean;
    scoped_to_project: boolean;
    recovery: boolean;
    detect_only: boolean;
  };
  experimental: boolean;
  options: Record<string, [string, string[]]>;
  auth_env: string[];
  binary: string | null;
  consumes: string;
}
export const STORES: Record<string, StoreInfo> = (table as any).stores;
export const ORDER: string[] = (table as any).order;

export const GLOBAL_KEYS = new Set([
  "version",
  "install_salt",
  "recovery",
  "default",
  "sites",
  "stores",
  "reuse_from",
  "allow_argv_secrets", // retired 2026-12-09 (no store takes a key on its command line); still accepted, ignored
  "where",
  "machine_label",
  "keychain",
]);
export const GLOBAL_STORE_KEYS = new Set(["bin", "forward_env"]);
export const PROJECT_KEYS = new Set(["version", "stores", "sites", "store_options", "strict", "env_file", "keychain"]);
export const PROJECT_SITE_KEYS = new Set(["stores", "var", "perms", "scope", "label", "id"]);
export const LEGACY_KEYS: Record<string, string> = { sinks: "stores", sink_options: "store_options" };
// Sign-in settings (src/core/policy.ts): set globally; a project file may only tighten them.
GLOBAL_KEYS.add("policy");
GLOBAL_KEYS.add("profilePolicy"); // per Chrome profile; global config only
GLOBAL_KEYS.add("default_profile"); // which Chrome profile runs a command that names none (src/core/defaultprofile.ts)
GLOBAL_KEYS.add("background_tabs"); // Playwright runs in background tabs (src/core/backgroundtabs.ts)
GLOBAL_KEYS.add("answers"); // the answers the user's agent gave for them with --yes (src/cli/settings.ts)
GLOBAL_KEYS.add("engine_loop"); // off | shadow | on: the engine loop beside a Playwright run (src/core/engineloop.ts)
PROJECT_KEYS.add("policy");
PROJECT_KEYS.add("browser"); // "keystand" | "playwright": which paired browser this project uses (it pairs nothing)

export class ConfigError extends Error {}

type Obj = Record<string, any>;
const isObj = (x: unknown): x is Obj => !!x && typeof x === "object" && !Array.isArray(x);
const sortedStr = (xs: Iterable<string>) => [...xs].sort(codePointCompare).join(", ");

function renameLegacy(d: unknown, where: string): void {
  if (!isObj(d)) return;
  for (const [old, now] of Object.entries(LEGACY_KEYS)) {
    if (old in d) {
      if (now in d) throw new ConfigError(`${where}: give ${pyRepr(now)} or the old ${pyRepr(old)}, not both`);
      d[now] = d[old];
      delete d[old];
    }
  }
}

/** A config or project object with legacy key names (top level and per site) renamed, in place. */
export function normalize<T>(d: T, where = "config"): T {
  renameLegacy(d, where);
  const sites = isObj(d) ? (d as Obj).sites : null;
  if (isObj(sites)) { for (const [name, e] of Object.entries(sites)) renameLegacy(e, `${where}: sites.${name}`); }
  return d;
}

export function platformRecovery(os: string = Deno.build.os): string | null {
  if (os === "darwin") return "keychain";
  if (os === "linux") return "secret-tool";
  if (os === "windows") return "wincred";
  return null;
}

/** vault.check_addr: https://host[:port] (http only for 127.0.0.1/localhost). */
export function checkAddr(addr: unknown): string {
  const u = urlsplit(typeof addr === "string" ? addr : "");
  const local = ["127.0.0.1", "localhost", "::1"].includes(u.hostname ?? "");
  if (
    !["https", "http"].includes(u.scheme) || (u.scheme === "http" && !local) || !u.hostname || u.username ||
    u.password ||
    u.query || u.fragment
  ) {
    throw new ConfigError("endpoint must be https://host[:port] (http only for 127.0.0.1/localhost)");
  }
  return (addr as string).replace(/\/+$/, "");
}

function checkOpt(store: StoreInfo, key: string, value: unknown, where: string): void {
  const kind = store.options[key][0];
  if (kind === "bool") {
    if (typeof value !== "boolean") throw new ConfigError(`${where}.${key} must be true/false`);
  } else if (kind === "int") {
    if (typeof value !== "number" || !Number.isInteger(value)) {
      throw new ConfigError(`${where}.${key} must be a number`);
    }
  } else if (kind === "url") checkAddr(value);
  else {
    try {
      validate(kind, value);
    } catch (e) {
      if (e instanceof InvalidIdent) throw new ConfigError(`${where}.${key}: ${e.message}`);
      throw e;
    }
  }
}

const isAbs = (p: string) => isAbsolute(p);
const expandUser = (p: string, home: string) =>
  p === "~" ? home : p.startsWith("~/") || (isWindows && p.startsWith("~\\")) ? home + p.slice(1) : p;
const stripSlash = (p: string) => p.replace(isWindows ? /[\\/]+$/ : /\/+$/, "");

export class Config {
  data: Obj;
  readonly path: string;

  constructor(readonly home: string, data: Obj, readonly userHome: string = homeDir() ?? "/") {
    this.path = join(home, "config.json");
    this.data = normalize(data, "config.json");
    this.check();
  }

  /** Load ~/.keystand/config.json; like the Python build, a missing/short install_salt is created and saved. */
  static async load(home: string, opts: { writeSalt?: boolean } = {}): Promise<Config> {
    const path = join(home, "config.json");
    let d: Obj;
    if (await fs.exists(path)) {
      try {
        d = JSON.parse(await fs.readText(path));
      } catch {
        throw new ConfigError("config.json is not valid JSON");
      }
      if (!isObj(d)) throw new ConfigError("config must be a JSON object");
    } else d = { version: 1 };
    if (typeof d.install_salt !== "string" || d.install_salt.length < 16) {
      d.install_salt = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join(
        "",
      );
      if (opts.writeSalt !== false) {
        try {
          await fs.writeAtomic0600(path, dumps(d, { indent: 2 }) + "\n");
        } catch { /* like Python: keep going */ }
      }
    }
    return new Config(home, d);
  }

  private check(): void {
    const d = this.data;
    const unknown = Object.keys(d).filter((k) => !GLOBAL_KEYS.has(k));
    if (unknown.length) throw new ConfigError(`unknown config keys: ${sortedStr(unknown)}`);
    for (const name of [...this.listed()].sort(codePointCompare)) {
      if (!Object.hasOwn(STORES, name)) throw new ConfigError(`unknown store ${pyRepr(name)} in config`);
    }
    const stores = d.stores ?? {};
    if (!isObj(stores)) throw new ConfigError("stores must be an object");
    for (const [name, o] of Object.entries(stores)) {
      if (!isObj(o)) throw new ConfigError(`stores.${name} must be an object`);
      const cls = STORES[name];
      const bad = Object.keys(o).filter((k) => !GLOBAL_STORE_KEYS.has(k) && !(k in cls.options));
      if (bad.length) throw new ConfigError(`stores.${name}: unknown option(s) ${sortedStr(bad)}`);
      if ("bin" in o && !(typeof o.bin === "string" && isAbs(o.bin))) {
        throw new ConfigError(`stores.${name}.bin must be an absolute path`);
      }
      for (const v of o.forward_env ?? []) {
        if (!cls.auth_env.includes(v)) {
          throw new ConfigError(`stores.${name}.forward_env: ${v} is not an auth variable of ${name}`);
        }
      }
      for (const [k, v] of Object.entries(o)) if (k in cls.options) checkOpt(cls, k, v, `stores.${name}`);
    }
    const w = d.where;
    if (w !== undefined && w !== null) {
      if (!isObj(w) || Object.keys(w).some((k) => k !== "paths" && k !== "exclude")) {
        throw new ConfigError('where must be {"paths": [...], "exclude": [...]}');
      }
      for (const k of ["paths", "exclude"]) {
        const v = w[k] || [];
        if (
          !Array.isArray(v) || v.length > 50 ||
          !v.every((x) =>
            typeof x === "string" && x.length > 0 && x.length < 512 && !x.includes("\x00") &&
            (x.startsWith("~/") || (isWindows && x.startsWith("~\\")) || isAbs(x))
          )
        ) throw new ConfigError(`where.${k} must be a list of absolute or ~/ paths`);
        if (
          k === "paths" &&
          v.some((x: string) => ["/", this.userHome].includes(stripSlash(expandUser(x, this.userHome)) || "/"))
        ) {
          throw new ConfigError("where.paths can't be / or your whole home folder");
        }
      }
    }
    if ("keychain" in d && typeof d.keychain !== "boolean") {
      throw new ConfigError("keychain must be true or false (false: no Keychain copy unless a delivery fails)");
    }
    const m = d.machine_label;
    if (m !== undefined && m !== null) { // docs/multi-machine.md: names this machine in vault facts and history
      if (typeof m !== "string" || !facts.MACHINE_RE.test(m) || facts.keylike(m)) {
        throw new ConfigError("machine_label must be letters, digits, . _ - (max 63 chars), like laptop");
      }
    }
    const r = d.recovery;
    if (r !== undefined && r !== null) {
      if (!Object.hasOwn(STORES, r) || !STORES[r].caps.read || STORES[r].caps.detect_only) {
        throw new ConfigError("recovery must be a store that can read keys back (keychain, secret-tool, ...)");
      }
    }
  }

  listed(): Set<string> {
    const d = this.data;
    const out = new Set<string>([...Object.keys(d.stores ?? {}), ...(d.default ?? []), ...(d.reuse_from ?? [])]);
    for (const s of Object.values(d.sites ?? {})) for (const n of (s as Obj)?.stores ?? []) out.add(n);
    if (d.recovery) out.add(d.recovery);
    return out;
  }

  enabled(): Set<string> {
    return new Set([...this.listed(), ...this.builtinDefault()]);
  }

  get salt(): string {
    return this.data.install_salt;
  }

  recovery(): string | null {
    return this.data.recovery || platformRecovery();
  }

  /** The Keychain (secret-tool on Linux, or the configured recovery store) gets a copy of every key unless the global
   * config says "keychain": false (a project's .keystand.json may say otherwise for itself). */
  keychain(): boolean {
    return this.data.keychain !== false;
  }

  builtinDefault(): string[] {
    const r = this.recovery();
    return ["env", ...(r ? [r] : [])];
  }

  storeOpts(name: string): Obj {
    const o = { ...((this.data.stores ?? {})[name] ?? {}) };
    const out: Obj = Object.fromEntries(Object.entries(o).filter(([k]) => !GLOBAL_STORE_KEYS.has(k)));
    if (o.bin) out._bin = o.bin;
    return out;
  }

  forwardEnv(name: string): string[] {
    return [...(((this.data.stores ?? {})[name] ?? {}).forward_env ?? [])];
  }

  machineLabel(): string {
    return facts.machineLabel(this.data);
  }

  reuseFrom(): string[] {
    return [...(this.data.reuse_from ?? [])];
  }

  /** "p-" + sha256(install_salt + resolved project root)[:8] */
  async projectId(root: string): Promise<string> {
    const real = await fs.realPath(root);
    const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(this.salt + real));
    return "p-" + [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 8);
  }
}

export function checkProject(d: unknown): Obj {
  if (!isObj(d)) throw new ConfigError(".keystand.json must be a JSON object");
  normalize(d, ".keystand.json");
  const bad = Object.keys(d).filter((k) => !PROJECT_KEYS.has(k));
  if (bad.length) {
    throw new ConfigError(
      `.keystand.json: not allowed here: ${
        sortedStr(bad)
      } (a project file can only choose among stores your global config enables)`,
    );
  }
  const sites = d.sites;
  if (sites !== undefined && sites !== null) {
    if (!isObj(sites)) throw new ConfigError(".keystand.json: sites must be an object");
    for (const [site, e] of Object.entries(sites)) {
      if (!valid("site", site)) throw new ConfigError(`.keystand.json: ${pyRepr(site)} is not a site name`);
      if (e === null) continue;
      if (!isObj(e)) throw new ConfigError(`.keystand.json: sites.${site} must be an object`);
      const b = Object.keys(e).filter((k) => !PROJECT_SITE_KEYS.has(k));
      if (b.length) throw new ConfigError(`.keystand.json: sites.${site}: not allowed here: ${sortedStr(b)}`);
      if ("var" in e && !valid("var", e.var)) {
        throw new ConfigError(`.keystand.json: sites.${site}.var is not an allowed variable name`);
      }
      try {
        if ("perms" in e) perms.checkPerms(e.perms);
        if ("scope" in e) perms.checkScope(e.scope);
      } catch (x) {
        if (x instanceof perms.PermsError) throw new ConfigError(`.keystand.json: sites.${site}: ${x.message}`);
        throw x;
      }
      if ("label" in e && !shapeOk(e.label)) {
        throw new ConfigError(
          `.keystand.json: sites.${site}.label must be a key name: letters, digits, . _ - (max 128 chars)`,
        );
      }
      if ("id" in e && !(typeof e.id === "string" && ID_REF_RE.test(e.id))) {
        throw new ConfigError(`.keystand.json: sites.${site}.id must be a key id (4-12 hex characters)`);
      }
      if ("label" in e && "id" in e) throw new ConfigError(`.keystand.json: sites.${site}: give label or id, not both`);
    }
  }
  if ("env_file" in d && !valid("file", d.env_file)) {
    throw new ConfigError(".keystand.json: env_file must be a .env* file name");
  }
  if ("keychain" in d && typeof d.keychain !== "boolean") {
    throw new ConfigError(".keystand.json: keychain must be true or false");
  }
  if ("browser" in d && d.browser !== "keystand" && d.browser !== "playwright") {
    throw new ConfigError('.keystand.json: browser must be "keystand" or "playwright"');
  }
  return d;
}

export async function loadProject(root: string): Promise<Obj> {
  const f = await projectFile(root);
  if (!(await fs.exists(f))) return {};
  let d: unknown;
  try {
    d = JSON.parse(await fs.readText(f));
  } catch {
    throw new ConfigError(`${f.slice(f.lastIndexOf("/") + 1)} is not valid JSON`);
  }
  return checkProject(d);
}

export type Target = [string, Obj];

/** Product names people type for a store (the website says `--to 1password`); the store's own name is canonical. */
export const STORE_ALIASES: Record<string, string> = { "1password": "op", onepassword: "op", bitwarden: "bw" };

/** '1Password' -> 'op', 'Bitwarden' -> 'bw'; any other name unchanged (kgstores.config.canonical_store). */
export function canonicalStore(name: string): string {
  return STORE_ALIASES[name.trim().toLowerCase()] ?? name.trim();
}

/** 'env,op:vault=Work,account=x,gh-secret:repo=me/app' -> [[name, {opts}]]; 1password/bitwarden = op/bw */
export function parseTo(spec: string): Target[] {
  const out: Target[] = [];
  for (const tok of (spec || "").split(",").map((t) => t.trim()).filter(Boolean)) {
    if (tok.includes("=") && (!tok.includes(":") || tok.indexOf("=") < tok.indexOf(":"))) {
      if (!out.length) throw new ConfigError(`--to: option ${pyRepr(tok)} has no store before it`);
      const i = tok.indexOf("=");
      out[out.length - 1][1][tok.slice(0, i).trim()] = tok.slice(i + 1).trim();
      continue;
    }
    const c = tok.indexOf(":");
    const name = c >= 0 ? tok.slice(0, c) : tok, rest = c >= 0 ? tok.slice(c + 1) : "";
    const opts: Obj = {};
    if (rest) {
      if (!rest.includes("=")) throw new ConfigError(`--to: expected name:key=value, got ${pyRepr(tok)}`);
      const i = rest.indexOf("=");
      opts[rest.slice(0, i).trim()] = rest.slice(i + 1).trim();
    }
    out.push([canonicalStore(name), opts]);
  }
  if (!out.length) throw new ConfigError("--to: no stores given");
  return out;
}

export interface Plan {
  /** in delivery order; the Keychain (recovery store) first when it is one of them */
  targets: Target[];
  /** the Keychain / secret-tool (or the configured recovery store): a target unless turned off, and always the
   * safety net that holds a new key temporarily when every chosen delivery fails */
  recovery: string | null;
  source: string;
  strict: boolean;
  /** the Keychain is one of the targets (on unless "keychain": false) */
  keychain?: boolean;
  /** per store, the options this project (.keystand.json) or --to chose: a folder's own link to the store
   * (`doppler setup`) wins over the global config, never over these (Flow.plan) */
  pinned?: Record<string, string[]>;
}

/** Resolve the delivery set for one key (kgstores.config.plan). */
export function plan(cfg: Config, site: string, o: { to?: string | Target[] | null; project?: Obj | null } = {}): Plan {
  validate("site", site);
  const project = o.project ?? {};
  const g = cfg.data;
  const strict = project.strict === true;
  let picked: Target[] | null = null, source = "";
  if (o.to) {
    picked = typeof o.to === "string" ? parseTo(o.to) : [...o.to];
    source = "cli";
  } else {
    const psite = ((project.sites ?? {})[site] ?? {}).stores;
    for (
      const [lst, src] of [
        [psite, "project"],
        [project.stores, "project"],
        [(((g.sites ?? {})[site]) ?? {}).stores, "global-site"],
        [g.default, "global"],
      ] as [unknown, string][]
    ) {
      if (Array.isArray(lst) ? lst.length : lst) {
        if (!Array.isArray(lst) || !lst.every((x) => typeof x === "string")) {
          throw new ConfigError(`${src}: stores must be a list of names`);
        }
        picked = lst.map((n): Target => [n, {}]);
        source = src;
        break;
      }
    }
    if (picked === null) {
      picked = [["env", {}]];
      source = "builtin";
    }
  }
  const enabled = cfg.enabled(), listed = cfg.listed();
  const popts = project.store_options ?? {};
  if (!isObj(popts)) throw new ConfigError(".keystand.json: store_options must be an object");
  const out: Target[] = [];
  const pinnedBy: Record<string, string[]> = {};
  const seen = new Set<string>();
  for (const [name0, inline] of picked) {
    const name = canonicalStore(name0);
    const cls = STORES[name];
    if (!cls) throw new ConfigError(`unknown store ${pyRepr(name)} (see \`keystand stores\`)`);
    if (cls.caps.detect_only) throw new ConfigError(`${name} can't store keys; ${cls.consumes}`);
    if (cls.experimental && !listed.has(name)) {
      throw new ConfigError(
        `${name} is experimental (flags not verified against its docs); list it in ~/.keystand/config.json to use it`,
      );
    }
    if (source === "project" && !enabled.has(name)) {
      throw new ConfigError(`.keystand.json selects ${name}, which your global config doesn't enable`);
    }
    const opts = cfg.storeOpts(name);
    const pinned: string[] = []; // Plan.pinned
    const po = popts[name] ?? {};
    if (Object.keys(po).length) {
      if (!enabled.has(name)) {
        throw new ConfigError(`.keystand.json: store_options for ${name}, which your global config doesn't enable`);
      }
      for (const [k, v] of Object.entries(po)) {
        if (!(k in cls.options) || !cls.options[k][1].includes("project")) {
          throw new ConfigError(`.keystand.json: ${name}.${k} can't be set by a project`);
        }
        checkOpt(cls, k, v, `store_options.${name}`);
        opts[k] = v;
        pinned.push(k);
      }
    }
    for (const [k, v] of Object.entries(inline)) {
      if (!(k in cls.options) || !cls.options[k][1].includes("inline")) {
        throw new ConfigError(`--to: ${name}:${k} isn't an option you can set inline`);
      }
      checkOpt(cls, k, v, `--to ${name}`);
      opts[k] = v;
      pinned.push(k);
    }
    if (pinned.length) pinnedBy[name] = pinned;
    if (seen.has(name)) throw new ConfigError(`${name} listed twice`);
    seen.add(name);
    out.push([name, opts]);
  }
  const rec = cfg.recovery();
  const on = typeof project.keychain === "boolean" ? project.keychain : cfg.keychain(); // project, else global
  if (rec && on && !seen.has(rec)) {
    out.unshift([rec, cfg.storeOpts(rec)]);
    seen.add(rec);
  } else if (rec && seen.has(rec)) { // listed by hand: it stays, first
    const first = out.filter(([n]) => n === rec), rest = out.filter(([n]) => n !== rec);
    out.splice(0, out.length, ...first, ...rest);
  }
  if (project.env_file && seen.has("env") && !valid("file", project.env_file)) {
    throw new ConfigError(".keystand.json: env_file must be a .env* file name");
  }
  return { targets: out, recovery: rec, source, strict, keychain: !!rec && seen.has(rec), pinned: pinnedBy };
}
