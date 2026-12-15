// OneCLI (https://onecli.sh, the Go `onecli` CLI; write-only, experimental). A vault holds "services": a key plus the
// host it is for. Agents never hold the key: `onecli exec --vault V -- cmd` sends the command's calls through OneCLI's
// gateway, which adds the key to each call to that host (as `Authorization: Bearer <key>` unless the service names a
// header). Commands (onecli-cli v3 source and https://onecli.sh/docs/cli/onecli-cli.md, 2026-12-15):
//   onecli whoami                                                          (exit 2 AUTH_REQUIRED when signed out)
//   onecli vaults services list --vault V --json                           ([{id, name, hosts, ...}]; never a value)
//   onecli vaults services add --vault V --name N --host H [--header X] --json   (the value on stdin, never an arg)
//   onecli vaults services delete <service id> --yes --json                (restorable from the vault page for 30 days)
// Exit codes: 2 auth required, 3 not found, 4 conflict, 5 forbidden.
// The service is named keystand-<site>-<key id> (the marker); Keystand deletes only a service with exactly that name,
// for the ledger key being deleted. The host and header come from the site's recipe: its key check's URL host (on the
// recipe's domains, after the domain ceiling) and how the check sends the key. A site whose check Keystand doesn't
// know, or that wants the key in a format OneCLI's CLI can't set (`Token <key>`, Basic auth), can't go to OneCLI.
// Before a mint, a service someone else added for the same host blocks it (OneCLI's gateway would refuse calls that
// two services could serve), like a name another value holds in Doppler.
import { checkUrlAllowed } from "../../core/ceiling.ts";
import {
  Caps,
  type KeyCtx,
  type Kind,
  MARKERS,
  type OptionSpec,
  type Owner,
  type Pointer,
  pointer,
  Secret,
  Store,
  StoreError,
  StoreStatus,
  valid,
  validate,
} from "./base.ts";
import type { Result } from "./runner.ts";
import { isObj, scopeOf } from "./_py.ts";

/** How the key goes on the wire: to `host`, in `header` as it is, or (header null) as `Authorization: Bearer`. */
export interface Injection {
  host: string;
  header: string | null;
}

const HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/;
const HEADER = /^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/;

/** The injection for a site from its resolved recipe's `check`, or a sentence saying why OneCLI can't take it. */
export function injectionOf(site: string, recipe: Record<string, any> | null): Injection | string {
  if (!recipe) return `Keystand has no recipe for ${site}, so it doesn't know which API host the key is for`;
  const c = recipe.check;
  const url = isObj(c) ? c.url : null;
  if (typeof url !== "string" || !url) {
    return `the ${site} recipe has no key check, so Keystand doesn't know which API host OneCLI should add the key to`;
  }
  if (url.includes("$") || url.includes("{")) {
    return `the ${site} API host depends on your account (a tenant host), which OneCLI can't be given here`;
  }
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return `the ${site} recipe's check URL isn't a URL`;
  }
  const host = u.hostname.toLowerCase();
  if (u.protocol !== "https:" || u.port || !HOST.test(host) || !checkUrlAllowed(recipe, url, url)) {
    return `the ${site} recipe's API host isn't one Keystand may send its key to`;
  }
  const header = typeof c.header === "string" ? c.header : "", value = typeof c.value === "string" ? c.value : "";
  if (header.toLowerCase() === "authorization" && value === "Bearer {key}") return { host, header: null };
  if (value === "{key}" && HEADER.test(header)) return { host, header };
  return `${site} wants the key in a form OneCLI's CLI can't set (only a Bearer token, or the key as it is in one ` +
    "header): add it in the OneCLI dashboard instead";
}

/** [site, key_id] from a service name keystand-<site>-<12 hex> (any marker spelling), else null. */
export function parseServiceName(name: unknown): [string, string] | null {
  if (typeof name !== "string") return null;
  const m = name.match(new RegExp(`^(?:${MARKERS.join("|")})-([a-z0-9][a-z0-9_-]{0,63})-([0-9a-f]{12})$`));
  return m ? [m[1], m[2]] : null;
}

export function serviceName(site: string, keyId: string): string {
  return validate("name", `keystand-${validate("site", site)}-${validate("key_id", keyId)}`)!;
}

interface Service {
  id: string;
  name: string;
  hosts: string[];
}

export class OnecliStore extends Store {
  static override storeName = "onecli";
  static override title = "OneCLI";
  static override caps = new Caps({ write_only: true, delete: true });
  static override binary = "onecli";
  static override authEnv = ["ONECLI_API_KEY", "ONECLI_API_HOST"];
  static override verifiedDocs = true;
  static override experimental = true;
  static override docs = "https://onecli.sh/docs/cli/onecli-cli.md";
  static override options: Record<string, OptionSpec> = { vault: ["vault", ["global", "project", "inline"]] };
  static override installHint = "see https://onecli.sh (the onecli CLI)";
  static override loginHint = "run `onecli login` (or set ONECLI_API_KEY and list it in stores.onecli.forward_env)";
  static override consumes = "OneCLI's gateway adds the key to calls to the site's API host: " +
    "`onecli exec --vault V -- cmd` (agents) or `onecli run --vault V -- cmd` (a person)";
  static override timeout = 30.0;

  private vault(): string {
    const v = this.opt("vault");
    if (!v) throw new StoreError("onecli: set stores.onecli.vault (or --to onecli:vault=NAME)", { kind: "invalid" });
    return v;
  }

  override errorKind(r: Result): Kind {
    if (r.rc === 2) return "not_ready";
    if (r.rc === 3) return "not_found";
    if (r.rc === 4) return "conflict";
    if (r.rc === 5) return "denied";
    return super.errorKind(r);
  }

  override fixFor(kind: string): string | null {
    if (kind === "not_found") return "check stores.onecli.vault (`onecli vaults list`)";
    if (kind === "denied") return "this OneCLI sign-in can't manage that vault's services (a machine auth key can't)";
    return super.fixFor(kind);
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    try {
      await this.cli(["whoami", "--json"], { timeout: 15 });
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `not logged in (${e.kind})`, this.cls.loginHint);
    }
    const v = this.opt("vault");
    if (!v) {
      return new StoreStatus(
        true,
        false,
        "logged in; no vault set",
        "set stores.onecli.vault in ~/.keystand/config.json",
      );
    }
    try {
      await this.services(v);
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, e.message, e.fix || "check stores.onecli.vault");
    }
    return new StoreStatus(true, true, `logged in; vault ${v}`);
  }

  /** The vault's services (names, ids, hosts; OneCLI never returns a value). */
  async services(vault: string): Promise<Service[]> {
    const j = (await this.cli(["vaults", "services", "list", "--vault", vault, "--json"], { timeout: 20 })).json();
    const rows = Array.isArray(j) ? j : isObj(j) ? (j.data ?? j.services ?? j.items ?? []) : [];
    if (!Array.isArray(rows)) throw new StoreError("onecli: unexpected output from services list", { kind: "error" });
    return rows.filter(isObj).map((r) => ({
      id: typeof r.id === "string" ? r.id : "",
      name: typeof r.name === "string" ? r.name : "",
      hosts: Array.isArray(r.hosts)
        ? r.hosts.filter((h: unknown) => typeof h === "string").map((h: string) => h.toLowerCase())
        : [],
    }));
  }

  /** The injection for this site, or a StoreError(unsupported) saying why OneCLI can't take its key. */
  async injection(site: string): Promise<Injection> {
    const r = this.recipeFor ? await this.recipeFor(site) : null;
    const inj = injectionOf(site, r);
    if (typeof inj === "string") {
      throw new StoreError(`onecli: ${inj}`, {
        kind: "unsupported",
        fix: "deliver this key to another store (--to env, or a vault with a runner such as Doppler)",
      });
    }
    return inj;
  }

  override async readyFor(site: string, _varName: string): Promise<string | null> {
    try {
      await this.injection(site);
    } catch (e) {
      if (e instanceof StoreError) return e.message;
      throw e;
    }
    return null;
  }

  /** A service someone else added for this host: OneCLI's gateway refuses calls two services could serve. */
  private foreign(svcs: Service[], host: string): Service | null {
    return svcs.find((s) => s.hosts.includes(host) && !parseServiceName(s.name)) ?? null;
  }

  override async nameTaken(
    _varName: string,
    _owners: Owner[],
    _envFile: string | null = null,
    site: string | null = null,
  ): Promise<string | null> {
    if (!site) return null;
    let inj: Injection;
    try {
      inj = await this.injection(site);
    } catch {
      return null; // readyFor says why
    }
    const v = this.vault();
    const f = this.foreign(await this.services(v), inj.host);
    return f ? `OneCLI vault ${v} (service ${JSON.stringify(f.name.slice(0, 80))} for ${inj.host})` : null;
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const v = this.vault();
    const inj = await this.injection(ctx.site);
    const name = serviceName(ctx.site, ctx.key_id);
    const svcs = await this.services(v);
    const f = this.foreign(svcs, inj.host);
    if (f) {
      throw new StoreError(
        `onecli: vault ${v} already has a service for ${inj.host} that isn't Keystand's; left alone`,
        {
          kind: "refused",
          fix: `delete or move that service in OneCLI yourself, or choose another vault (stores.onecli.vault)`,
        },
      );
    }
    let id: string | null = svcs.find((s) => s.name === name)?.id ?? null; // already there (a sync after a lost answer)
    if (!id) {
      // the value on stdin with no line ending (OneCLI drops one final line ending from a pipe; none is sent)
      const value = new Secret(secret.revealStr().trim());
      const r = await this.cli(
        [
          "vaults",
          "services",
          "add",
          "--vault",
          v,
          "--name",
          name,
          "--host",
          inj.host,
          ...(inj.header ? ["--header", inj.header] : []),
          "--json",
        ],
        { stdin: value, secrets: [secret, value] },
      );
      let j: any = null;
      try {
        j = r.json();
      } catch { /* looked up below */ }
      id = isObj(j) && typeof j.id === "string" ? j.id : null;
      if (!id) id = (await this.services(v)).find((s) => s.name === name)?.id ?? null;
    }
    const p = pointer(this.name, `onecli:${name}`, { vault: v, service: name, host: inj.host }, {
      service_id: id && valid("name", id) ? id : null,
    });
    const others = svcs.filter((s) => s.name !== name && s.hosts.includes(inj.host) && parseServiceName(s.name));
    if (others.length) {
      p._note = `OneCLI vault ${v} now has ${others.length + 1} Keystand keys for ${inj.host}; calls through ` +
        "`onecli exec` need --service-id until the older one is removed (keystand revoke, or rotate --finish)";
    }
    return p;
  }

  override async delete(ptr: Pointer, ctx: KeyCtx | null): Promise<string> {
    this.checkPointer(ptr);
    const sc = scopeOf(ptr);
    const v = validate("vault", sc.vault)!;
    const name = validate("name", sc.service)!;
    const mine = parseServiceName(name);
    // only the service named for this very ledger key: never one without our marker, never another key's
    if (!mine || !ctx || mine[1] !== ctx.key_id || mine[0] !== ctx.site) return "left_alone";
    const hits = (await this.services(v)).filter((s) => s.name === name);
    if (!hits.length) return "absent";
    if (hits.length > 1 || !valid("name", hits[0].id)) {
      throw new StoreError(`onecli: vault ${v} has ${hits.length} services named ${name}; delete it there yourself`, {
        kind: "conflict",
      });
    }
    await this.cli(["vaults", "services", "delete", hits[0].id, "--yes", "--json"]);
    return "deleted";
  }

  override deletedNote(): string | null {
    return "OneCLI keeps a deleted service restorable from the vault's page for 30 days";
  }

  override describe(ptr: Pointer): string {
    const sc = scopeOf(ptr);
    return `OneCLI vault ${sc.vault}: ${sc.service} (for ${sc.host})`;
  }
}

export const STORES = [OnecliStore];
