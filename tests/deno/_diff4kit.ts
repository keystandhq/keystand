// The Phase 4 fixture (diff4_test.ts, profiles_test.ts, differences_test.ts): one temp HOME rebuilt before each run
// (config.json, ledger.json with a spread of entries, a git project with .env files, fake Keychain state), the fake
// store CLIs first on PATH for every process, the helper on a dead port, and the normalisation allowed for the
// documented intentional differences. keystand's answers are compared with what the Python build answered on the
// same fixture, frozen as goldens (tests/fixtures/golden/diff4/) when it was removed (2026-12-08).
import { oldWords } from "./_oldwords.ts";
import { assertEquals } from "./_assert.ts";
import { allowTestRoots, deadPort, ROOT, type Run, tempHome, tsCli } from "./_helpers.ts";
import { FAKE_TOOLS, writeWrapper } from "./_fakes.ts";
import { startHelper } from "../../src/helper/server.ts";
import { golden } from "./_golden.ts";
import { ENV_WARNING } from "../../src/helper/stores/env_file.ts";
import { machineLabel } from "../../src/core/facts.ts";

allowTestRoots();
type Obj = Record<string, any>;

// ---------------------------------------------------------------- fixture
export const SALT = "0123456789abcdef0123456789abcdef"; // config install_salt: project ids are the same on both sides
export const FP_SALT = "5a".repeat(32); // the fingerprint salt in the fake Keychain (hex)
// key values: built at runtime, never key-shaped literals in the source
export const V = (tag: string) => `${tag}_` + `${tag}Q7w9`.repeat(8);
export const VAL = {
  A: V("gsk"),
  B: V("gskb"),
  C: V("sk-or-c"),
  D: V("sk-or-d"),
  D2: V("sk-or-dd"),
  E: V("sk-or-e"),
  F: V("zaif"),
  K: V("acme"),
  X: V("imp"),
  S1: V("ant1"),
  S2: V("mis2"),
};
export const ID = {
  A: "a1a1a1a1a1a1",
  B: "b2b2b2b2b2b2",
  C: "c3c3c3c3c3c3",
  D: "d4d4d4d4d4d4",
  D2: "d5d5d5d5d5d5",
  E: "e5e5e5e5e5e5",
  F: "f6f6f6f6f6f6",
  K: "acacacacacac",
  P: "9a9a9a9a9a9a",
  I: "1b1b1b1b1b1b",
  S1: "beef00001111",
  S2: "beef00002222",
};
export const FIXTURE_IDS = new Set(Object.values(ID));

export async function sha256(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface World {
  base: string;
  home: string;
  kr: string;
  proj: string;
  state: string;
  pid: string;
  env: Record<string, string>;
}

let world: World | null = null;

export async function makeWorld(): Promise<World> {
  if (world) return world;
  const base = await Deno.realPath(await tempHome());
  allowTestRoots(base);
  const home = `${base}/home`, bin = `${base}/fakebin`, state = `${home}/fakestate`;
  await Deno.mkdir(bin, { recursive: true });
  for (const t of FAKE_TOOLS) await writeWrapper(bin, state, t);
  const proj = `${home}/proj`;
  const pid = "p-" + (await sha256(SALT + proj)).slice(0, 8);
  const tsPort = deadPort();
  world = {
    base,
    home,
    kr: `${home}/.keyrack`,
    proj,
    state,
    pid,
    // the fakes first on PATH for every process (the real `security` must never run); dead helper ports
    env: {
      PATH: `${bin}:${Deno.env.get("PATH") ?? "/usr/bin:/bin"}`,
      KEYRACK_NEXT_PORT: String(tsPort),
      KEYRACK_PY_PORT: String(deadPort()), // never a live helper on the old 8799 (a doctor that still looks)
    },
  };
  return world;
}

export const T0 = "2026-11-01T10:00:00+00:00";

export function ptr(store: string, loc: string, extra: Obj = {}): Obj {
  return { store, loc, scope: {}, at: T0, ...extra };
}

export async function entries(w: World): Promise<Obj[]> {
  const e = async (k: keyof typeof ID, o: Obj): Promise<Obj> => {
    const v = (VAL as Obj)[k];
    return {
      v: 2,
      id: ID[k],
      status: "active",
      label: null,
      account: null,
      hint: v ? `${v.slice(0, 4)}…${v.slice(-4)}` : "(no hint)",
      sha256: v ? await sha256(v) : "0".repeat(64),
      createdAt: T0,
      source: "extension",
      pointers: [],
      pending: [],
      ...o,
    };
  };
  return [
    await e("A", {
      site: "groq",
      label: "ci",
      account: "dev@example.com",
      var: "GROQ_API_KEY",
      validUntil: "2099-01-01",
      validity: "valid",
      checkedAt: "2026-12-01T00:00:00+00:00",
      perms: ["chat:write"],
      scope: { project: "golf" },
      permsSource: "recipe",
      permsAt: T0,
      // pinned to its row on the site: keystand's rotate gate lets an agent rotate it (key-lifecycle-ux §3.1)
      siteRecord: { display: null, rowBy: "rowText", confidence: "certain" },
      pointers: [
        ptr("keychain", `groq:${ID.A}`),
        ptr("env", `env:${w.pid}:GROQ_API_KEY`, { scope: { project: w.pid }, name: "GROQ_API_KEY" }),
      ],
    }),
    await e("B", {
      site: "groq",
      label: "dev",
      var: "GROQ_DEV_KEY",
      pointers: [ptr("keychain", `groq:${ID.B}`)],
      pending: [{
        op: "store",
        store: "env",
        opts: {},
        var: "GROQ_DEV_KEY",
        project: w.pid,
        error: "locked",
        file: ".env",
        fix: null,
        message: "env: locked",
        at: T0,
      }],
    }),
    await e("C", {
      site: "openrouter",
      status: "revoked",
      label: "old",
      siteLabel: "keyrack-old-2026-10-01",
      pointers: [ptr("keychain", `openrouter:${ID.C}`)],
      pending: [{ op: "delete", store: "keychain", loc: `openrouter:${ID.C}`, error: "locked", at: T0 }],
    }),
    await e("D", {
      site: "openrouter",
      status: "retiring",
      label: "main",
      pointers: [ptr("keychain", `openrouter:${ID.D}`)],
      rotation: {
        id: "rot-d",
        state: "retiring",
        startedAt: T0,
        writtenAt: T0,
        newId: ID.E,
        graceUntil: "2026-11-04T10:00:00+00:00",
        targets: [],
        unconfirmed: [],
      },
    }),
    await e("D2", {
      site: "openrouter",
      status: "retiring",
      label: "side",
      pointers: [ptr("keychain", `openrouter:${ID.D2}`)],
      rotation: {
        id: "rot-d2",
        state: "retiring",
        startedAt: T0,
        writtenAt: T0,
        newId: null,
        graceUntil: "2099-01-01T00:00:00+00:00",
        graceSet: true,
        targets: [],
        unconfirmed: [],
      },
    }),
    await e("E", {
      site: "openrouter",
      label: "main",
      rotatedFrom: ID.D,
      pointers: [ptr("keychain", `openrouter:${ID.E}`)],
    }),
    await e("F", {
      site: "zai",
      status: "retiring",
      label: "zz",
      pointers: [ptr("keychain", `zai:${ID.F}`)],
      rotation: { id: "rot-f", state: "minting", startedAt: T0, targets: [], unconfirmed: [] },
    }),
    await e("K", {
      site: "acme",
      label: "acme-key",
      var: "ACME_KEY",
      validUntil: EXPIRY_K,
      siteRecord: { display: null, rowBy: "rowText", confidence: "certain" },
      pointers: [ptr("keychain", `acme:${ID.K}`)],
    }),
    await e("P", { site: "mistral", status: "pending", label: null }),
    await e("I", { site: "deepseek", status: "invalid", label: "bad", validity: "invalid" }),
    await e("S1", { site: "anthropic", label: "shared", pointers: [ptr("keychain", `anthropic:${ID.S1}`)] }),
    await e("S2", {
      site: "mistral",
      label: "shared",
      perms: [],
      scope: {},
      permsSource: "user",
      permsAt: T0,
      pointers: [ptr("keychain", `mistral:${ID.S2}`)],
    }),
  ];
}

export async function git(cwd: string, home: string, ...args: string[]) {
  const o = await new Deno.Command("git", {
    args: ["-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", ...args],
    cwd,
    env: { HOME: home, PATH: Deno.env.get("PATH") ?? "" },
    clearEnv: true,
    stdout: "null",
    stderr: "piped",
  }).output();
  if (o.code !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(o.stderr)}`);
}

/** Wipe and rebuild HOME from the fixture (same paths every time). */
export async function build(w: World, seed: Record<string, string> = {}) {
  await Deno.remove(w.home, { recursive: true }).catch(() => {});
  await Deno.mkdir(w.kr, { recursive: true });
  await Deno.mkdir(w.state, { recursive: true });
  await Deno.writeTextFile(
    `${w.kr}/config.json`,
    JSON.stringify({ version: 1, install_salt: SALT, recovery: "keychain", default: ["env", "keychain"] }, null, 1),
  );
  await Deno.chmod(`${w.kr}/config.json`, 0o600);
  await Deno.writeTextFile(`${w.kr}/ledger.json`, JSON.stringify(await entries(w), null, 1));
  // the salt under the new name and the pre-rename one, so either build (before or after the 2026-12-06 rename)
  // reads it without copying it over (the copy itself is tested in fingerprint_test.ts)
  const items: Obj = {
    "keystand-fingerprint|salt:install": { value: FP_SALT },
    "keyrack-fingerprint|salt:install": { value: FP_SALT },
  };
  for (const k of ["A", "B", "C", "D", "D2", "E", "F", "K", "S1", "S2"] as const) {
    const site = { A: "groq", B: "groq", C: "openrouter", D: "openrouter", D2: "openrouter", E: "openrouter" }[
      k as string
    ] ?? { F: "zai", K: "acme", S1: "anthropic", S2: "mistral" }[k as string];
    items[`keyrack|${site}:${ID[k]}`] = { value: VAL[k] };
  }
  await Deno.writeTextFile(`${w.state}/security.json`, JSON.stringify({ items }));
  await Deno.mkdir(w.proj, { recursive: true });
  await git(w.proj, w.home, "init", "-q");
  await Deno.writeTextFile(`${w.proj}/.gitignore`, ".env\n.env.local\n");
  await Deno.writeTextFile(`${w.proj}/app.py`, "import os\nkey = os.environ['GROQ_API_KEY']\n");
  await git(w.proj, w.home, "add", ".");
  await git(w.proj, w.home, "commit", "-q", "-m", "init");
  await Deno.writeTextFile(`${w.proj}/.env`, `GROQ_API_KEY=${VAL.A}\nIMPORT_ME="${VAL.X}"\nOTHER=1\n`);
  for (const [name, text] of Object.entries(seed)) await Deno.writeTextFile(`${w.kr}/${name}`, text); // extra ~/.keyrack files
}

// ---------------------------------------------------------------- normalisation
// NORMALISED (the documented intentional differences only):
//  - ISO timestamps -> "<time>" (each side runs at its own moment); random values each side makes on its own:
//    a new rotation's 8-hex id, new key ids (fixture ids are kept)
//  - the helper's name / port / command in human texts: "keystand serve" vs "keyrack serve", the
//    "keystand helper" vs "Keyrack helper", 8798 vs 8799, "the extension paired" vs "the extension" (D10, D12)
//  - keystand init's one-line "Run keystand setup once" hint on stderr before setup ever ran (D36)
//  - the .env caution line (ENV_WARNING) in `stores` and `init`, text and JSON (D38)
//  - `init`'s 1Password vault proposal (JSON `op_vault`, its text block) (D41)
//  - the `stores` rows of authsome and onecli, write-only stores now, not detect-only (D43)
//  - ledger entries TS creates: its extra lifecycle fields origin, owner, ownerEvidence, management, valueKnown (D19)
//  - the default 1Password vault / Bitwarden folder: "KeyGal" in a Python build from before the 2026-12-06 rename,
//    "Keystand" after it (store names are folded to the Python spelling by _assert.ts)
export const ISO = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})?/g;
export const LIFECYCLE_FIELDS = ["origin", "owner", "ownerEvidence", "management", "valueKnown"];

/** Drop every line carrying the .env caution (D38): the Python build never printed it. */
export const dropEnvWarning = (s: string) => s.split("\n").filter((l) => !l.includes(ENV_WARNING)).join("\n");

/** Drop `init`'s 1Password vault proposal (D41): the JSON `op_vault` block and the text block (a blank line, then a
 * "1Password vault:" / "1Password: this repo's" line and its indented lines). */
export function dropOpVault(s: string): string {
  const out: string[] = [];
  let skip: "json" | "text" | null = null;
  for (const l of s.split("\n")) {
    if (skip === "json") {
      if (l === "  }," || l === "  }") skip = null;
      continue;
    }
    if (skip === "text") {
      if (l.startsWith("  ")) continue;
      skip = null;
    }
    if (l === '  "op_vault": {') {
      skip = "json";
      continue;
    }
    if (l.startsWith("1Password vault: ") || l.startsWith("1Password: this repo's op:// references")) {
      if (out.length && out[out.length - 1] === "") out.pop();
      skip = "text";
      continue;
    }
    out.push(l);
  }
  return out.join("\n");
}

/** Key K expires 4 days from today (the goldens were frozen on 2026-12-08 with it expiring on 2026-12-12), so the
 * `--expiring` windows answer the same on any day; the date is put back to the frozen one in the output. */
export const EXPIRY_K = new Date(Date.now() + 4 * 86400_000).toISOString().slice(0, 10);

// This machine's own label (its cleaned hostname, or "machine"), whatever it is, reads "<machine>": the goldens carry
// the placeholder, so no real hostname is kept in them. Whole labels only, never inside the placeholder itself.
const MACHINE_ANY = new RegExp(
  `(?<![<\\w-])${machineLabel().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![>\\w-])`,
  "g",
);

export function normText(s: string, w: World): string {
  return oldWords(dropEnvWarning(s)).replaceAll(EXPIRY_K, "2026-12-12").replace(
    /^keystand: first time on this machine\?.*\n/m,
    "",
  ) // keystand init's setup hint (D36)
    .replace(ISO, "<time>")
    // the expiry note counts days from today; the goldens were frozen on 2026-12-08 (expiryNote: ledger_test.ts)
    .replace(/\[(?:expires in \d+d|EXPIRED)\]/g, "[<expiry>]")
    .replace(/\bexpires in \d+d \(/g, "expires in <n>d (") // the expiring list's countdown (the date stays)
    .replaceAll(w.base, "<base>")
    // every machine's own label reads the same (the goldens hold the placeholder)
    .replace(MACHINE_ANY, "<machine>")
    // the list's perms bracket says what it is since 2026-12-15 ("[perms: ...]", "not recorded" for "perms ?")
    .replace(
      /(-> \S+ {2})\[(?!perms: )([^\]]*)\]/g,
      (_m, a, p) => `${a}[perms: ${p === "perms ?" ? "not recorded" : p}]`,
    )
    // clearer vault and cloud wording (2026-12-15), put back to the frozen words
    .replaceAll("unlocked; your personal vault, folder", "unlocked; folder")
    .replaceAll("no machine-identity token", "no token")
    .replace(
      /(Keystand|Keyrack) doesn't use a plain `infisical login`;.*?stores\.infisical\.forward_env/g,
      "export INFISICAL_TOKEN (a machine-identity access token) and list it in stores.infisical.forward_env",
    )
    .replaceAll(", region the profile's region)", ")")
    .replaceAll(" (profile default)", "")
    .replaceAll("Start the keystand helper", "Start the Keyrack helper")
    .replaceAll("open with the extension paired)", "open with the extension)")
    .replaceAll("keystand serve", "keyrack serve")
    .replaceAll("keystand get", "keyrack get")
    .replaceAll("keystand revoke", "keyrack revoke")
    .replaceAll("keystand rotate", "keyrack rotate")
    .replaceAll("8798", "8799")
    .replace(/\b(vault|folder) KeyGal\b/g, "$1 Keystand");
}

export function norm(x: any, w: World, newIds: Map<string, string>): any {
  if (typeof x === "string") {
    let s = normText(x, w);
    s = s.replace(/\b[0-9a-f]{12}\b/g, (m) => {
      if (FIXTURE_IDS.has(m)) return m;
      if (!newIds.has(m)) newIds.set(m, `<new-id-${newIds.size}>`);
      return newIds.get(m)!;
    });
    return s;
  }
  if (Array.isArray(x)) return x.map((v) => norm(v, w, newIds));
  if (x && typeof x === "object") {
    // D43: authsome and onecli were detect-only in the Python build; they are write-only stores now (their `stores` row)
    if (["authsome", "onecli"].includes((x as Obj).store) && "mode" in x) return { store: (x as Obj).store };
    return Object.fromEntries(
      Object.entries(x).filter(([k, v]) => !(k === "warning" && v === ENV_WARNING)).map(([k, v]) => { // D38
        // a new rotation's id is random on each side (8 hex), like a timestamp
        if (k === "rotation" && v && typeof v === "object" && /^[0-9a-f]{8}$/.test((v as Obj).id ?? "")) {
          return [k, norm({ ...(v as Obj), id: "<rotation-id>" }, w, newIds)];
        }
        return [k, norm(v, w, newIds)];
      }),
    );
  }
  return x;
}

/** Ledger: drop the lifecycle fields keystand writes on entries it creates (D19). */
export function dropLedgerExtras(entries: Obj[]): Obj[] {
  return entries.map((e) => Object.fromEntries(Object.entries(e).filter(([k]) => !LIFECYCLE_FIELDS.includes(k))));
}

// ---------------------------------------------------------------- running both sides
export interface Step {
  args: string[];
  cwd?: "proj" | "root";
  /** "json": stdout parsed and compared; "text": stdout/stderr compared as text */
  kind?: "json" | "text";
}

export interface SideOut {
  runs: Run[];
  ledger: Obj[];
  files: Record<string, string>;
  /** the names in ~/.keyrack after the steps */
  krFiles: string[];
}

/** keystand's helper in this process on a random port, reading the fake Keychain; any fetch fails (no
 * network). For `check`, which keystand runs in its helper (D6). */
export async function tsHelper(w: World): Promise<{ port: number; stop: () => Promise<void> }> {
  const oldPath = Deno.env.get("PATH")!;
  Deno.env.set("PATH", w.env.PATH);
  const h = await startHelper({
    home: w.kr,
    places: { userRecipes: `${w.kr}/recipes`, devRecipes: `${ROOT}/recipes`, feedDir: `${w.kr}/feed`, bundled: null },
    registry: null,
    repo: ROOT,
    port: 0,
    feedEverySeconds: null,
    fetchFn: (() => Promise.reject(new Error("no network in tests"))) as typeof fetch,
    log: () => {},
  });
  return {
    port: h.port,
    stop: async () => {
      await h.stop();
      Deno.env.set("PATH", oldPath);
    },
  };
}

export async function side(
  w: World,
  steps: Step[],
  files: string[],
  helper = false,
  seed: Record<string, string> = {},
): Promise<SideOut> {
  await build(w, seed);
  const runs: Run[] = [];
  const h = helper ? await tsHelper(w) : null;
  try {
    for (const s of steps) {
      const cwd = s.cwd === "root" ? ROOT : w.proj;
      const env = h ? { ...w.env, KEYRACK_NEXT_PORT: String(h.port) } : w.env;
      runs.push(await tsCli(s.args, w.home, cwd, { env }));
    }
  } finally {
    await h?.stop();
  }
  const ledger = JSON.parse(await Deno.readTextFile(`${w.kr}/ledger.json`));
  const out: Record<string, string> = {};
  for (const f of files) out[f] = await Deno.readTextFile(`${w.home}/${f}`).catch(() => "<missing>");
  const krFiles: string[] = [];
  for await (const e of Deno.readDir(w.kr)) krFiles.push(e.name);
  return { runs, ledger, files: out, krFiles: krFiles.sort() };
}

/** Run the steps through keystand on a freshly built HOME; `py` is what the Python build answered on the same
 * fixture (a golden in tests/fixtures/golden/diff4/, named by a hash of the steps, files and seed). */
export async function both(
  steps: Step[],
  files: string[] = [],
  o: { tsHelper?: boolean; seed?: Record<string, string> } = {},
) {
  const w = await makeWorld();
  const key = (await sha256(JSON.stringify({ steps, files, seed: o.seed ?? {} }))).slice(0, 16);
  // the temp folder and the project id (a hash of the project's path) were other values when the golden was made
  // (and the masked hints' shared tail is a placeholder: a mixed-case run the PII check would flag)
  const py: SideOut = await golden(`diff4/${key}`, { "<<BASE>>": w.base, "<<PID>>": w.pid, "<<V_TAIL>>": "Q7w9" });
  const ts = await side(w, steps, files, o.tsHelper, o.seed);
  return { w, py, ts };
}

/** keystand alone on the fixture (for behaviours the Python build never had). */
export async function tsOnly(
  steps: Step[],
  files: string[] = [],
  o: { tsHelper?: boolean; seed?: Record<string, string> } = {},
) {
  const w = await makeWorld();
  return { w, ts: await side(w, steps, files, o.tsHelper, o.seed) };
}

/** --json output carries `hint: null` for agents since 2026-12-15 (src/core/result.ts forAgent, list --json): the
 * frozen answers' masked hints are put to null too. The text output and the ledger still compare them. */
export function noHints(x: any): any {
  if (Array.isArray(x)) return x.map(noHints);
  if (x && typeof x === "object") {
    return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, k === "hint" ? null : noHints(v)]));
  }
  return x;
}

export function view(r: Run, kind: "json" | "text", w: World, ids: Map<string, string>): Obj {
  if (kind === "json") {
    let j: any;
    try {
      j = JSON.parse(r.stdout);
    } catch {
      return { code: r.code, stdout: normText(r.stdout, w), stderr: normText(r.stderr, w) };
    }
    return { code: r.code, json: norm(noHints(j), w, ids) };
  }
  return { code: r.code, stdout: norm(r.stdout, w, ids), stderr: norm(r.stderr, w, ids) };
}

/** Assert every step and the final ledger are equal (normalised). `skip`: step indexes compared elsewhere. */
export function compare(
  steps: Step[],
  r: { w: World; py: SideOut; ts: SideOut },
  o: { skip?: number[]; ledger?: boolean } = {},
) {
  const pyIds = new Map<string, string>(), tsIds = new Map<string, string>();
  if (Deno.env.get("DIFF4_DEBUG")) {
    steps.forEach((s, i) => console.log(s.args.join(" "), "\n PY", r.py.runs[i], "\n TS", r.ts.runs[i]));
  }
  steps.forEach((s, i) => {
    if (o.skip?.includes(i)) return;
    const kind = s.kind ?? (s.args.includes("--json") ? "json" : "text");
    assertEquals(
      view(r.ts.runs[i], kind, r.w, tsIds),
      view(r.py.runs[i], kind, r.w, pyIds),
      `step ${i}: ${s.args.join(" ")}\n  py stderr: ${r.py.runs[i].stderr}\n  ts stderr: ${r.ts.runs[i].stderr}`,
    );
  });
  if (o.ledger !== false) {
    assertEquals(
      norm(dropLedgerExtras(r.ts.ledger), r.w, tsIds),
      norm(r.py.ledger, r.w, pyIds),
      "ledger.json after the steps",
    );
  }
  for (const f of Object.keys(r.py.files)) {
    assertEquals(norm(r.ts.files[f], r.w, tsIds), norm(r.py.files[f], r.w, pyIds), f);
  }
}
