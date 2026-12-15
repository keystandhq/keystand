// Latchkey (github.com/imbue-ai/latchkey; write-only, experimental). Its CLI takes a credential only on the command
// line (`latchkey auth set <service> -H "Authorization: Bearer <key>"`), so Keystand doesn't run that command.
// Latchkey's package also exports `runCli(args)`, which runs a latchkey command inside the calling Node process
// (README "Embedding"). Keystand runs Node with the fixed script EMBED below: its arguments are the latchkey binary,
// a mode and the service name (no secret); it finds the latchkey package beside the binary (the npm bin is a symlink
// to <pkg>/dist/src/cli.js; the package.json must name "latchkey"), reads the header from stdin and calls
// runCli(["auth", "set", service, "-H", header]). The key is only in stdin and in that process's memory, never in
// argv or env. `auth set` only accepts a built-in or registered service ("Unknown service" otherwise); the service
// defaults to the site name. A Latchkey credential carries no Keystand marker or id, so on revoke the pointer is
// dropped and the user is given `latchkey auth clear <service>`.
import {
  Caps,
  type KeyCtx,
  type Kind,
  type OptionSpec,
  type Pointer,
  pointer,
  resolverRef,
  Secret,
  Store,
  StoreError,
  StoreStatus,
  validate,
} from "./base.ts";
import type { Result } from "./runner.ts";
import { concat, scopeOf } from "./_py.ts";

/** The program Node runs (`node --input-type=commonjs -e EMBED -- <latchkey bin> probe|set [service]`). Fixed text:
 * nothing from a config, recipe or site goes into it. Exit 3: no latchkey package; 4: too old to embed. CommonJS
 * so `require` works on every Node latchkey supports (>= 20); latchkey itself (ESM) is loaded with import(). */
export const EMBED = [
  'process.on("SIGUSR1", () => {});', // as latchkey's own cli.js: no inspector on a same-user `kill -USR1`
  'const { realpathSync, readFileSync } = require("node:fs");',
  'const { dirname, join } = require("node:path");',
  'const { pathToFileURL } = require("node:url");',
  "(async () => {",
  "const [bin, mode, service] = process.argv.slice(1);",
  'const fail = (code, msg) => { process.stderr.write(msg + "\\n"); process.exit(code); };',
  "let dir = null, pkg = null;",
  "try {",
  "  dir = dirname(realpathSync(bin));",
  '  pkg = JSON.parse(readFileSync(join(dir, "..", "..", "package.json"), "utf8"));',
  "} catch { /* checked below */ }",
  'if (!pkg || pkg.name !== "latchkey") fail(3, "latchkey package not found beside its binary");',
  'const lk = await import(pathToFileURL(join(dir, "index.js")).href);',
  'if (typeof lk.runCli !== "function") fail(4, "this latchkey is too old to embed (no runCli)");',
  'if (mode === "probe") { process.stdout.write(String(pkg.version) + "\\n"); process.exit(0); }',
  'if (mode !== "set" || !service) fail(2, "usage: set <service>");',
  "const chunks = [];",
  "for await (const c of process.stdin) chunks.push(c);",
  'const header = Buffer.concat(chunks).toString("utf8");',
  'const r = await lk.runCli(["auth", "set", service, "-H", header]);',
  "process.stdout.write(r.stdout);",
  "process.stderr.write(r.stderr);",
  "process.exit(r.exitCode);",
  "})();",
].join("\n");

export const UPDATE_FIX = "install or update Latchkey with npm (`npm install -g latchkey`): Keystand needs the npm " +
  "package, a version that exports runCli, and node on PATH";

/** bytes.strip() */
function stripBytes(b: Uint8Array): Uint8Array {
  const ws = new Set([0x20, 0x09, 0x0a, 0x0d, 0x0b, 0x0c]);
  let s = 0, e = b.length;
  while (s < e && ws.has(b[s])) s++;
  while (e > s && ws.has(b[e - 1])) e--;
  return b.subarray(s, e);
}

export class LatchkeyStore extends Store {
  static override storeName = "latchkey";
  static override title = "Latchkey";
  static override caps = new Caps({ write_only: true, delete: true });
  static override binary = "latchkey";
  static override authEnv = ["LATCHKEY_DIRECTORY", "LATCHKEY_ENCRYPTION_KEY"];
  static override verifiedDocs = false;
  static override experimental = true;
  static override docs = "https://github.com/imbue-ai/latchkey";
  static override options: Record<string, OptionSpec> = { service: ["name", ["global", "project", "inline"]] };
  static override installHint = "npm install -g latchkey";
  static override consumes = "Latchkey keeps credentials in its own store and injects them: `latchkey curl ...`";

  /** [node, latchkey] as absolute paths, or a StoreError(unavailable). */
  private async programs(): Promise<[string, string]> {
    const lk = await this.which();
    if (!lk) throw new StoreError("latchkey not found", { kind: "unavailable", fix: this.cls.installHint });
    const node = await resolverRef.fn("node", null);
    if (!node) throw new StoreError("latchkey: node not found", { kind: "unavailable", fix: this.cls.installHint });
    return [node, lk];
  }

  private embed(node: string, lk: string, args: string[], o: { stdin?: Secret; secrets?: Secret[] } = {}) {
    return this.cli(["--input-type=commonjs", "-e", EMBED, "--", lk, ...args], {
      exe: node,
      timeout: 30,
      stdin: o.stdin ?? null,
      secrets: o.secrets ?? [],
    });
  }

  override async status(): Promise<StoreStatus> {
    if (!(await this.which())) return this.notInstalled();
    let node: string, lk: string;
    try {
      [node, lk] = await this.programs();
      await this.embed(node, lk, ["probe"]);
    } catch (e) {
      if (!(e instanceof StoreError)) throw e;
      return new StoreStatus(true, false, `installed; ${e.message.replace(/^latchkey: /, "")}`, e.fix);
    }
    return new StoreStatus(true, true, "installed; the key goes to Latchkey through stdin");
  }

  override errorKind(r: Result): Kind {
    if (r.rc === 3 || r.rc === 4) return "unavailable"; // EMBED: no latchkey package, or one too old to embed
    if ((r.errText() + r.text()).includes("Unknown service")) return "unsupported";
    return super.errorKind(r);
  }

  override fixFor(kind: string): string | null {
    if (kind === "unsupported") {
      return "set stores.latchkey.service to a built-in Latchkey service (`latchkey services list`) or run " +
        "`latchkey services register <name> --base-api-url https://...`";
    }
    if (kind === "unavailable") return UPDATE_FIX;
    return super.fixFor(kind);
  }

  override async store(ctx: KeyCtx, secret: Secret): Promise<Pointer> {
    const svc = validate("name", this.opt("service") || ctx.site)!;
    const [node, lk] = await this.programs();
    const header = new Secret(concat("Authorization: Bearer ", stripBytes(secret.reveal())));
    await this.embed(node, lk, ["set", svc], { stdin: header, secrets: [secret, header] });
    return pointer(this.name, `latchkey:${svc}`, { service: svc });
  }

  override delete(ptr: Pointer, _ctx: KeyCtx | null): Promise<string> {
    this.checkPointer(ptr);
    const svc = scopeOf(ptr).service;
    const how = svc ? `\`latchkey auth clear ${validate("name", svc)}\`` : "`latchkey auth clear <service>`";
    return Promise.resolve(
      `left in Latchkey (it can't be checked as Keystand's; the key is already revoked on the site): ${how}`,
    );
  }

  override describe(ptr: Pointer): string {
    return `Latchkey service ${scopeOf(ptr).service}`;
  }
}

export const STORES = [LatchkeyStore];
