// A fake for every CLI a store shells out to. Tests put wrappers named after the real tools (security, op, bw, gh,
// ...) first on PATH; each wrapper runs:  deno run fakecli.ts <state-dir> <tool> args...  (tests/deno/_fakes.ts
// writeWrapper: an absolute Deno path and DENO_DIR, so it works under the stores runner's scratch env).
//
// It records every call (argv, stdin, env) to <state>/calls.jsonl, keeps a tiny per-tool store in <state>/<tool>.json
// that mimics the real tool's behaviour and output format, and obeys a scenario file <state>/scenario.json:
// {"<tool>": {"mode": "locked|logged_out|denied|error|timeout|leak", "match": "<substring of the joined argv>"}}.
// Never talks to a real vault: the store is a JSON file in a temp dir. No imports: it starts fast.
// deno-lint-ignore-file no-explicit-any

const [STATE, TOOL, ...ARGS] = Deno.args;
const STDIN: Uint8Array = await (async () => {
  try {
    return new Uint8Array(await new Response(Deno.stdin.readable).arrayBuffer());
  } catch {
    return new Uint8Array();
  }
})();
const text = (b: Uint8Array) => new TextDecoder().decode(b); // like errors="replace"
const strict = (b: Uint8Array) => new TextDecoder("utf-8", { fatal: true }).decode(b);
const STDIN_TEXT = text(STDIN);
/** How a missing flag prints inside a key (the fake's state keys were Python f-strings: None). */
const ps = (v: string | null) => v === null ? "None" : v;

function exists(p: string): boolean {
  try {
    Deno.statSync(p);
    return true;
  } catch {
    return false;
  }
}

function load(name: string): any {
  const p = `${STATE}/${name}.json`;
  return exists(p) ? JSON.parse(Deno.readTextFileSync(p)) : {};
}

function save(name: string, d: unknown) {
  Deno.writeTextFileSync(`${STATE}/${name}.json`, JSON.stringify(d, null, 1));
}

function record() {
  // The env the store passed, as the wrapper saw it: Deno's own additions (DENO_DIR from the wrapper, the node shim
  // and its PATH entry) are taken out, and PATH is put back from FAKECLI_PATH ("P<path>", or "U" when unset).
  const env = Deno.env.toObject();
  for (const k of ["DENO_DIR", "DENO_NODE_SHIM_ACTIVE", "FAKECLI_PATH"]) delete env[k];
  const saved = Deno.env.get("FAKECLI_PATH");
  if (saved !== undefined) {
    delete env.PATH;
    if (saved.startsWith("P")) env.PATH = saved.slice(1);
  }
  Deno.writeTextFileSync(
    `${STATE}/calls.jsonl`,
    JSON.stringify({ tool: TOOL, argv: ARGS, stdin: STDIN_TEXT, env }) + "\n",
    { append: true },
  );
}

function flag(name: string, def: string | null = null, args: string[] = ARGS): string | null {
  for (let i = 0; i < args.length; i++) {
    const x = args[i];
    if (x === name && i + 1 < args.length) return args[i + 1];
    if (x.startsWith(name + "=")) return x.slice(name.length + 1);
  }
  return def;
}

function writeAll(f: { writeSync(p: Uint8Array): number }, s: string) {
  let b = new TextEncoder().encode(s);
  while (b.length) b = b.subarray(f.writeSync(b));
}

/** Truthiness of the output as the original fake had it: "", [] and {} print nothing. */
function truthy(v: unknown): boolean {
  if (v === undefined || v === null || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === "object") return Object.keys(v as object).length > 0;
  return true;
}

function out(rc = 0, stdout: unknown = "", stderr = ""): never {
  if (truthy(stdout)) writeAll(Deno.stdout, typeof stdout === "string" ? stdout : JSON.stringify(stdout));
  if (stderr) writeAll(Deno.stderr, stderr);
  Deno.exit(rc);
}

function fail(msg: string): never {
  throw new Error(msg);
}

function eq(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((x, i) => x === b[i]);
}
const is = (...w: string[]) => eq(ARGS.slice(0, w.length), w);
const hex = (n: number) => crypto.randomUUID().replaceAll("-", "").slice(0, n);
const now = () => new Date().toISOString().slice(0, 19) + "Z";

const MESSAGES: Record<string, Record<string, [number, string]>> = {
  security: { locked: [36, "security: User interaction is not allowed.\n"] },
  op: {
    logged_out: [1, "[ERROR] 2026/12/04 10:11:12 You are not currently signed in. Please run `op signin --help`\n"],
    locked: [1, "[ERROR] 2026/12/04 10:11:12 authorization prompt dismissed, please try again\n"],
    // seen live (op 2.43.0, nothing set up): no [ERROR] prefix, the fix is the first line, the last line is noise
    no_accounts: [
      1,
      "No accounts configured for use with 1Password CLI.\n\n - Turn on the 1Password desktop app integration to sign in.\n - Add an account manually with 'op account add'.\n - Use 1Password CLI with a Connect server by setting the 'OP_CONNECT_HOST' and 'OP_CONNECT_TOKEN' environment variables.\n",
    ],
  },
  bw: { locked: [1, "Vault is locked.\n"], logged_out: [1, "You are not logged in.\n"] },
  doppler: { logged_out: [1, "Doppler Error: you must provide a token\n"] },
  aws: {
    logged_out: [253, 'Unable to locate credentials. You can configure credentials by running "aws configure".\n'],
    denied: [254, "An error occurred (AccessDeniedException) when calling the operation\n"],
  },
  gcloud: {
    logged_out: [
      1,
      "ERROR: (gcloud) You do not currently have an active account selected. Please run: gcloud auth login\n",
    ],
  },
  az: { logged_out: [1, "ERROR: Please run 'az login' to setup account.\n"] },
  gh: { logged_out: [1, "You are not logged into any GitHub hosts. To log in, run: gh auth login\n"] },
  vercel: {
    logged_out: [1, "Error: The specified token is not valid. Use `vercel login` to generate a new token.\n"],
  },
  wrangler: {
    logged_out: [1, "You are not authenticated. Please run `wrangler login`.\n"],
    // real: `secret list` for a Worker that isn't deployed
    missing_worker: [1, "✘ [ERROR] This Worker does not exist on your account. [code: 10007]\n"],
  },
  fly: { logged_out: [1, "Error: no access token available. Please login with 'flyctl auth login'\n"] },
};

async function scenario() {
  const p = `${STATE}/scenario.json`;
  if (!exists(p)) return;
  const sc = (JSON.parse(Deno.readTextFileSync(p)) || {})[TOOL];
  if (!sc || (sc.match && !ARGS.join(" ").includes(sc.match))) return;
  const mode = sc.mode;
  if (TOOL === "authsome" && mode === "unclaimed") { // authsome 0.7.2 before its claim: all but `daemon` wait for it
    if (eq(ARGS, ["daemon", "status"])) out(0, JSON.stringify({ v: 1, running: true }) + "\n");
    Deno.stdout.writeSync(new TextEncoder().encode("Waiting for agent to be claimed...\n"));
    await new Promise((r) => setTimeout(r, 60_000));
  }
  if (TOOL === "authsome" && mode === "down") { // authsome 0.7.2 with its daemon stopped
    if (eq(ARGS, ["daemon", "status"])) out(0, JSON.stringify({ v: 1, running: false }) + "\n");
    out(1, JSON.stringify({ v: 1, error: "DaemonUnavailableError", message: "All connection attempts failed" }) + "\n");
  }
  if (mode === "timeout") await new Promise((r) => setTimeout(r, 60_000));
  if (mode === "leak") { // a misbehaving tool that echoes what it was given into its error output
    out(1, STDIN_TEXT, "error: bad value " + STDIN_TEXT + " " + ARGS.join(" ") + "\n");
  }
  if (TOOL === "wrangler" && mode === "logged_out" && eq(ARGS, ["whoami"])) { // real 4.33: exit 0, text only
    out(0, "Getting User settings...\nYou are not authenticated. Please run `wrangler login`.\n");
  }
  const m = MESSAGES[TOOL]?.[mode];
  if (m) out(m[0], "", m[1]);
  if (mode === "denied") out(1, "", "Error: permission denied\n");
  if (["error", "locked", "logged_out"].includes(mode)) out(1, "", `${TOOL}: error (${mode})\n`);
}

/** shlex.split as POSIX shells split (no comments). */
function shlexSplit(s: string): string[] {
  const toks: string[] = [];
  let cur: string | null = null;
  let i = 0;
  while (i < s.length) {
    const c = s[i];
    if (/\s/.test(c)) {
      if (cur !== null) toks.push(cur);
      cur = null;
      i++;
    } else if (c === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) fail("No closing quotation");
      cur = (cur ?? "") + s.slice(i + 1, j);
      i = j + 1;
    } else if (c === '"') {
      let v = "";
      i++;
      for (;;) {
        if (i >= s.length) fail("No closing quotation");
        const d = s[i];
        if (d === '"') break;
        if (d === "\\" && i + 1 < s.length && '\\"'.includes(s[i + 1])) {
          v += s[i + 1];
          i += 2;
        } else {
          v += d;
          i++;
        }
      }
      cur = (cur ?? "") + v;
      i++;
    } else if (c === "\\") {
      if (i + 1 >= s.length) fail("No escaped character");
      cur = (cur ?? "") + s[i + 1];
      i += 2;
    } else {
      cur = (cur ?? "") + c;
      i++;
    }
  }
  if (cur !== null) toks.push(cur);
  return toks;
}

function fromHex(h: string): string {
  if (h.length % 2 || /[^0-9a-fA-F]/.test(h)) fail("non-hexadecimal number found in fromhex()");
  const b = new Uint8Array(h.length / 2);
  for (let i = 0; i < b.length; i++) b[i] = parseInt(h.slice(2 * i, 2 * i + 2), 16);
  return strict(b);
}

const b64json = () => JSON.parse(strict(Uint8Array.from(atob(STDIN_TEXT.trim()), (c) => c.charCodeAt(0))));

function pairs(list: string[], sep: string): Record<string, string> {
  const o: Record<string, string> = {};
  for (const x of list) {
    const j = x.indexOf(sep);
    if (j < 0) fail("not enough values to unpack");
    o[x.slice(0, j)] = x.slice(j + 1);
  }
  return o;
}

function listAfter(flagName: string, stop: (t: string) => boolean): string[] {
  const i = ARGS.indexOf(flagName);
  if (i < 0) fail(`${flagName} is not in list`);
  const r: string[] = [];
  for (const t of ARGS.slice(i + 1)) {
    if (stop(t)) break;
    r.push(t);
  }
  return r;
}

// ---------------- emulators ----------------
function security() {
  const d = load("security");
  const items = d.items ??= {};
  if (is("default-keychain")) out(0, '    "/fake/login.keychain-db"\n');
  if (is("-i")) {
    for (const line of strict(STDIN).split(/\r\n|\r|\n/)) {
      const tok = shlexSplit(line);
      if (!tok.length) continue;
      if (tok[0] !== "add-generic-password") out(0, "", `Unknown command "${tok[0]}"\n`);
      const svc = flag("-s", null, tok), acct = flag("-a", null, tok), hexv = flag("-X", null, tok);
      if (!(svc && acct && hexv) || tok.length !== 12) { // exactly the options Keystand sends
        out(0, "", "add-generic-password: unexpected arguments\n");
      }
      items[`${svc}|${acct}`] = { value: fromHex(hexv), label: flag("-l", null, tok), comment: flag("-j", null, tok) };
    }
    save("security", d);
    out(0);
  }
  const svc = flag("-s"), acct = flag("-a");
  const k = `${ps(svc)}|${ps(acct)}`;
  const nf = "security: SecKeychainSearchCopyNext: The specified item could not be found in the keychain.\n";
  if (ARGS[0] === "find-generic-password") {
    if (!(k in items)) out(44, "", nf);
    // the real tool prints anything but printable ASCII as hex with -w (macOS 15)
    const v: string = items[k].value;
    const shown = /^[\x20-\x7e]*$/.test(v)
      ? v
      : [...new TextEncoder().encode(v)].map((x) => x.toString(16).padStart(2, "0")).join("");
    out(
      0,
      ARGS.includes("-w") ? shown + "\n" : `keychain: "/fake"\nclass: "genp"\n    "acct"<blob>="${acct}"\n`,
    );
  }
  if (ARGS[0] === "delete-generic-password") {
    if (!(k in items)) out(44, "", nf);
    delete items[k];
    save("security", d);
    out(0, "password has been deleted.\n");
  }
  out(1, "", "fake security: unsupported\n");
}

function attrs(a: string[]): Record<string, string> {
  const o: Record<string, string> = {};
  for (let i = 0; i + 1 < a.length; i += 2) o[a[i]] = a[i + 1];
  return o;
}

const sameAttrs = (a: Record<string, string>, b: Record<string, string>) =>
  Object.keys(a).length === Object.keys(b).length && Object.keys(a).every((k) => k in b && a[k] === b[k]);

function secretTool() {
  const d = load("secret-tool");
  const items: any[] = d.items ??= [];
  const cmd = ARGS[0], rest = ARGS.slice(1);
  if (cmd === "store") {
    const l = rest.find((x) => x.startsWith("--label="));
    const label = l ? l.slice("--label=".length) : "";
    const at = attrs(rest.filter((x) => !x.startsWith("--")));
    d.items = [...items.filter((i) => !sameAttrs(i.attrs, at)), { label, attrs: at, secret: strict(STDIN) }];
    save("secret-tool", d);
    out(0);
  }
  const flags = rest.filter((x) => x.startsWith("--"));
  const want = attrs(rest.filter((x) => !x.startsWith("--")));
  const hits = items.filter((i) => Object.entries(want).every(([k, v]) => i.attrs[k] === v));
  if (cmd === "lookup") {
    if (!hits.length) out(1);
    out(0, hits[0].secret);
  }
  if (cmd === "search") {
    let so = "", se = "";
    for (const i of flags.includes("--all") ? hits : hits.slice(0, 1)) {
      so += `[/${hex(4)}]\nlabel = ${i.label}\nsecret = ${i.secret}\n`;
      se += Object.entries(i.attrs).map(([k, v]) => `attribute.${k} = ${v}\n`).join("");
    }
    out(0, so, se);
  }
  if (cmd === "clear") {
    d.items = items.filter((i) => !hits.includes(i));
    save("secret-tool", d);
    out(0);
  }
  out(1, "", "fake secret-tool: unsupported\n");
}

function op() {
  const d = load("op");
  const items = d.items ??= {};
  const vault = flag("--vault");
  // "vaults": the vaults that exist (op can't create one). Unset: every vault exists, and `vault list` shows the
  // default names plus every vault an item sits in.
  const vaults: string[] | null = d.vaults ?? null;
  if (is("whoami")) out(0, { user_type: "SERVICE_ACCOUNT" });
  if (is("vault", "list")) {
    const names = vaults !== null
      ? vaults
      : [...new Set(["Keystand", "Keyrack", "KeyGal", ...Object.values(items).map((it: any) => it.vault)])].sort();
    out(0, names.map((n, i) => ({ id: `v${String(i).padStart(25, "0")}`, name: n, content_version: 1 })));
  }
  if (vaults !== null && vault !== null && !vaults.includes(vault)) {
    out(
      1,
      "",
      `[ERROR] 2026/12/04 10:11:12 "${vault}" isn't a vault in this account. Specify the vault with its UUID or name.\n`,
    );
  }
  if (is("item", "list")) {
    const tag = flag("--tags");
    out(
      0,
      Object.entries(items).filter(([, it]: any) => it.vault === vault && (!tag || it.tags.includes(tag)))
        .map(([i, it]: any) => ({ id: i, title: it.title, tags: it.tags, vault: { name: it.vault } })),
    );
  }
  if (is("item", "create")) {
    if (ARGS[ARGS.length - 1] !== "-") fail("template must come from stdin");
    const t = JSON.parse(STDIN_TEXT);
    const iid = hex(26);
    items[iid] = {
      title: flag("--title") || t.title,
      tags: (flag("--tags") || "").split(","),
      vault,
      fields: t.fields,
      category: flag("--category"),
      sections: t.sections || [],
    };
    save("op", d);
    out(0, { id: iid, title: items[iid].title, vault: { name: vault } });
  }
  if (is("item", "edit")) { // the edited item JSON piped on stdin (op 2.x)
    const iid = ARGS[2];
    if (!(iid in items) || items[iid].vault !== vault) {
      out(1, "", `[ERROR] 2026/12/04 10:11:12 "${iid}" isn't an item in the "${ps(vault)}" vault.\n`);
    }
    const t = JSON.parse(STDIN_TEXT);
    if (t.fields.some((f: any) => String(f.value ?? "").startsWith("[use 'op item get"))) fail("concealed value");
    items[iid].fields = t.fields;
    items[iid].sections = t.sections || [];
    save("op", d);
    out(0, { id: iid, title: items[iid].title });
  }
  if (is("item", "get") || is("item", "delete")) {
    const iid = ARGS[2];
    if (!(iid in items) || items[iid].vault !== vault) {
      out(
        1,
        "",
        `[ERROR] 2026/12/04 10:11:12 "${iid}" isn't an item in the "${
          ps(vault)
        }" vault. Specify the item with its UUID, name, or domain.\n`,
      );
    }
    if (ARGS[1] === "delete") {
      delete items[iid];
      save("op", d);
      out(0);
    }
    const it = items[iid];
    out(0, {
      id: iid,
      title: it.title,
      tags: it.tags,
      fields: it.fields,
      ...(truthy(it.sections) ? { sections: it.sections } : {}),
    });
  }
  out(1, "", "fake op: unsupported\n");
}

function bw() {
  const d = load("bw");
  const folders = d.folders ??= {}, items = d.items ??= {};
  if (is("status")) out(0, { status: "unlocked", userEmail: "user@example.com" });
  if (is("list", "folders")) {
    const s = (flag("--search") || "").toLowerCase();
    out(
      0,
      Object.entries(folders).filter(([, n]: any) => n.toLowerCase().includes(s)).map(([i, n]) => ({ id: i, name: n })),
    );
  }
  if (is("create", "folder")) {
    const f = b64json();
    const fid = crypto.randomUUID();
    folders[fid] = f.name;
    save("bw", d);
    out(0, { id: fid, name: f.name });
  }
  if (is("list", "items")) {
    const s = flag("--search") || "", fid = flag("--folderid");
    out( // real bw lists the trash only with --trash
      0,
      Object.values(items).filter((it: any) => it.name.includes(s) && (!fid || it.folderId === fid) && !it.deletedDate),
    );
  }
  if (is("create", "item")) {
    const it = b64json();
    it.id = crypto.randomUUID();
    items[it.id] = it;
    save("bw", d);
    out(0, it);
  }
  if (is("edit", "item")) {
    if (!(ARGS[2] in items)) out(1, "", "Not found.\n");
    const it = b64json();
    it.id = ARGS[2];
    items[ARGS[2]] = it;
    save("bw", d);
    out(0, it);
  }
  if (is("get", "item") || is("delete", "item")) {
    if (!(ARGS[2] in items)) out(1, "", "Not found.\n");
    if (ARGS[0] === "delete") {
      if (ARGS.includes("--permanent")) delete items[ARGS[2]];
      else items[ARGS[2]].deletedDate = "2026-12-04T00:00:00.000Z"; // real bw (2026.11): the trash; get still works
      save("bw", d);
      out(0);
    }
    out(0, items[ARGS[2]]);
  }
  out(1, "", "fake bw: unsupported\n");
}

function pass() {
  const store = Deno.env.get("PASSWORD_STORE_DIR") || `${Deno.env.get("HOME") ?? fail("HOME")}/.password-store`;
  const name = ARGS[ARGS.length - 1];
  const f = `${store}/${name}.gpg`;
  if (ARGS[0] === "insert") {
    if (!eq(ARGS.slice(1, 4), ["-m", "-f", "--"])) fail(JSON.stringify(ARGS));
    Deno.mkdirSync(f.slice(0, f.lastIndexOf("/")), { recursive: true });
    Deno.writeFileSync(f, STDIN);
    out(0);
  }
  if (!exists(f)) out(1, "", `Error: ${name} is not in the password store.\n`);
  if (ARGS[0] === "show") out(0, strict(Deno.readFileSync(f)));
  if (ARGS[0] === "rm") {
    Deno.removeSync(f);
    out(0, `removed '${f}'\n`);
  }
  out(1, "", "fake pass: unsupported\n");
}

function doppler() {
  const d = load("doppler");
  if (is("me")) out(0, { name: "fake", type: "personal" });
  const p = ps(flag("-p")), c = ps(flag("-c"));
  if (is("secrets", "set")) {
    if (!(ARGS.includes("--silent") && ARGS.includes("--no-interactive"))) fail("flags");
    d[`${p}/${c}/${ARGS[2]}`] = strict(STDIN);
    save("doppler", d);
    out(0);
  }
  if (is("secrets", "--only-names")) { // names only, as the real CLI prints them with --json: {"NAME": {}, ...}
    const names: Record<string, unknown> = {};
    for (const key of Object.keys(d)) if (key.startsWith(`${p}/${c}/`)) names[key.slice(`${p}/${c}/`.length)] = {};
    out(0, JSON.stringify(names));
  }
  const k = ARGS.length > 2 ? `${p}/${c}/${ARGS[2]}` : "";
  if (is("secrets", "get") || is("secrets", "delete")) {
    if (!(k in d)) out(1, "", `Doppler Error: Could not find requested secret: ${ARGS[2]}\n`);
    if (ARGS[1] === "delete") {
      delete d[k];
      save("doppler", d);
      out(0);
    }
    out(0, d[k]);
  }
  out(1, "", "fake doppler: unsupported\n");
}

const fileArg = (v: string | null) => Deno.readTextFileSync((v ?? fail("file")).slice("file://".length));

function aws() {
  const d = load("aws");
  const s = d.secrets ??= {};
  const nf = (): never =>
    out(
      254,
      "",
      "\nAn error occurred (ResourceNotFoundException) when calling the operation: Secrets Manager can't find the specified secret.\n",
    );
  if (is("sts", "get-caller-identity")) {
    out(0, { Account: "000000000000", Arn: "arn:aws:iam::000000000000:user/fake" });
  }
  const op_ = ARGS.length > 1 ? ARGS[1] : "";
  const sid = flag("--secret-id") || flag("--name");
  if (op_ === "create-secret") {
    const val = fileArg(flag("--secret-string"));
    const tags = listAfter("--tags", (t) => t.startsWith("--")).map((t) => {
      const kv = pairs(t.split(","), "=");
      return { Key: kv.Key ?? fail("Key"), Value: kv.Value ?? fail("Value") };
    });
    s[ps(sid)] = { Name: sid, SecretString: val, Tags: tags };
    save("aws", d);
    out(0, { ARN: "arn:aws:secretsmanager:x:000000000000:secret:" + ps(sid), Name: sid });
  }
  if (op_ === "list-secrets") {
    const f = ARGS.find((x) => x.startsWith("Key=name,"));
    const prefix = f ? f.slice(f.indexOf("Values=") + "Values=".length) : "";
    out(0, {
      SecretList: Object.entries(s).filter(([k, v]: any) => k.startsWith(prefix) && !v.DeletedDate)
        .map(([k, v]: any) => ({ Name: k, Tags: v.Tags })),
    });
  }
  if (sid === null || !(sid in s)) nf();
  const sec = s[sid!];
  if (op_ === "tag-resource") {
    const neu: Record<string, string> = {};
    for (const t of JSON.parse(flag("--tags")!)) neu[t.Key] = t.Value;
    sec.Tags = [
      ...sec.Tags.filter((t: any) => !(t.Key in neu)),
      ...Object.entries(neu).map(([k, v]) => ({ Key: k, Value: v })),
    ];
    save("aws", d);
    out(0);
  }
  if (op_ === "untag-resource") {
    const gone = listAfter("--tag-keys", (t) => t.startsWith("--"));
    sec.Tags = sec.Tags.filter((t: any) => !gone.includes(t.Key));
    save("aws", d);
    out(0);
  }
  if (op_ === "put-secret-value") {
    sec.SecretString = fileArg(flag("--secret-string"));
    save("aws", d);
    out(0, { Name: sid });
  }
  if (op_ === "describe-secret") {
    const { SecretString: _, ...rest } = sec;
    out(0, rest);
  }
  if (op_ === "get-secret-value") {
    if (sec.DeletedDate) out(254, "", "An error occurred (InvalidRequestException): marked for deletion\n");
    out(0, { Name: sid, SecretString: sec.SecretString });
  }
  if (op_ === "delete-secret") {
    if (ARGS.includes("--force-delete-without-recovery")) delete s[sid!];
    else sec.DeletedDate = "2026-12-04T00:00:00Z";
    save("aws", d);
    out(0, { Name: sid });
  }
  out(1, "", "fake aws: unsupported\n");
}

function gcloud() {
  const d = load("gcloud");
  const s = d.secrets ??= {};
  if (is("auth", "print-access-token")) out(0, "ya29.fake-token\n");
  const nf = (): never =>
    out(1, "", "ERROR: (gcloud.secrets) NOT_FOUND: Secret [projects/p/secrets/x] not found or has no versions.\n");
  const project = ps(flag("--project"));
  if (is("secrets", "list")) {
    const flt = flag("--filter") || "";
    const conds = Object.entries(pairs(flt.split(" AND ").map((c) => c.trim().slice("labels.".length)), "="));
    out(
      0,
      Object.entries(s).filter(([, v]: any) => conds.every(([a, b]) => v.labels[a] === b))
        .map(([k, v]: any) => ({ name: `projects/${project}/secrets/${k}`, labels: v.labels })),
    );
  }
  if (is("secrets", "create")) {
    s[ARGS[2]] = { labels: pairs(flag("--labels")!.split(","), "="), versions: [strict(STDIN)] };
    save("gcloud", d);
    out(0, "", `Created version [1] of the secret [${ARGS[2]}].\n`);
  }
  if (is("secrets", "versions", "add")) {
    if (!(ARGS[3] in s)) nf();
    s[ARGS[3]].versions.push(strict(STDIN));
    save("gcloud", d);
    out(0);
  }
  if (is("secrets", "versions", "access")) {
    const sid = flag("--secret");
    if (sid === null || !(sid in s)) nf();
    out(0, s[sid!].versions[s[sid!].versions.length - 1]);
  }
  const sid = ARGS.length > 2 ? ARGS[2] : "";
  if (!(sid in s)) nf();
  if (is("secrets", "update")) {
    const lab = s[sid].labels;
    const up = flag("--update-labels"), rm = flag("--remove-labels");
    if (up) Object.assign(lab, pairs(up.split(","), "="));
    for (const k of rm ? rm.split(",") : []) delete lab[k];
    save("gcloud", d);
    out(0, "", `Updated secret [${sid}].\n`);
  }
  if (is("secrets", "describe")) out(0, { name: `projects/${project}/secrets/${sid}`, labels: s[sid].labels });
  if (is("secrets", "delete")) {
    delete s[sid];
    save("gcloud", d);
    out(0, "", `Deleted secret [${sid}].\n`);
  }
  out(1, "", "fake gcloud: unsupported\n");
}

function az() {
  const d = load("az");
  const s = d.secrets ??= {};
  if (is("account", "show")) out(0, { name: "fake-subscription" });
  const name = flag("--name");
  const sub = ARGS.length > 2 ? ARGS[2] : "";
  if (sub === "set") {
    const tags: Record<string, string | null> = pairs(listAfter("--tags", (t) => t.startsWith("-")), "=");
    tags["file-encoding"] = flag("--encoding");
    s[ps(name)] = { value: Deno.readTextFileSync(flag("--file")!), tags };
    save("az", d);
    out(0);
  }
  if (sub === "list") {
    out(
      0,
      Object.entries(s).map(([k, v]: any) => ({ id: `https://v.vault.azure.net/secrets/${k}`, name: k, tags: v.tags })),
    );
  }
  if (name === null || !(name in s)) {
    out(1, "", `ERROR: (SecretNotFound) A secret with (name/id) ${ps(name)} was not found in this key vault.\n`);
  }
  if (sub === "show") {
    out(0, { id: `https://v.vault.azure.net/secrets/${name}/1`, value: s[name].value, tags: s[name].tags });
  }
  if (sub === "delete" || sub === "purge") {
    delete s[name];
    save("az", d);
    out(0);
  }
  out(1, "", "fake az: unsupported\n");
}

function gh() {
  const d = load("gh");
  const s = d.secrets ??= {};
  if (is("auth", "status")) out(0, "", "github.com\n  ✓ Logged in to github.com account fake\n");
  const repo = flag("--repo") ?? fail("--repo");
  // repo-level keys unchanged
  const where = repo + ["--env", "--app"].filter((n) => flag(n)).map((n) => `#${n}=${flag(n)}`).join("");
  if (is("secret", "set")) {
    if (ARGS.includes("--body") || ARGS.includes("-b")) fail("--body");
    s[`${where}|${ARGS[2]}`] = { value: strict(STDIN), updatedAt: d.clock || now() };
    save("gh", d);
    out(0, "", `✓ Set Actions secret ${ARGS[2]} for ${repo}\n`);
  }
  if (is("secret", "list")) {
    out(
      0,
      Object.entries(s).filter(([k]) => k.startsWith(where + "|"))
        .map(([k, v]: any) => ({ name: k.slice(k.indexOf("|") + 1), updatedAt: v.updatedAt })),
    );
  }
  if (is("secret", "delete")) {
    const k = `${where}|${ARGS[2]}`;
    if (!(k in s)) out(1, "", "failed to delete secret: HTTP 404: Not Found\n");
    delete s[k];
    save("gh", d);
    out(0);
  }
  out(1, "", "fake gh: unsupported\n");
}

function vercel() {
  const d = load("vercel");
  if (is("whoami")) out(0, "fake\n");
  const k = `${ps(flag("--project"))}|${ps(flag("--environment"))}|${ARGS.length > 2 ? ARGS[2] : ""}`;
  if (is("env", "add")) {
    if (ARGS.includes("--value")) fail("--value");
    // real CLI (68.6): no TTY needs --yes and --non-interactive; an existing variable needs --force
    if (!ARGS.includes("--yes") || !ARGS.includes("--non-interactive")) fail("vercel: would prompt");
    if (k in d && !ARGS.includes("--force")) {
      out(1, "", `Error: The variable "${ARGS[2]}" has already been added to the Environment. Use --force.\n`);
    }
    d[k] = strict(STDIN);
    save("vercel", d);
    out(0, "", "Added Environment Variable\n");
  }
  if (is("env", "remove")) {
    if (!ARGS.includes("--yes") && !ARGS.includes("--confirm-name")) fail("vercel: would prompt");
    if (!(k in d)) out(1, "", `Error: The Environment Variable "${ARGS[2]}" was not found.\n`);
    delete d[k];
    save("vercel", d);
    out(0);
  }
  out(1, "", "fake vercel: unsupported\n");
}

function wrangler() {
  const d = load("wrangler");
  if (is("whoami")) { // like wrangler 4.33: no --json flag; exit 0 either way
    if (ARGS.length > 1) out(1, "", `✘ [ERROR] Unknown argument: ${ARGS[1].replace(/^-+/, "")}\n`);
    out(
      0,
      "Getting User settings...\n👋 You are logged in with an OAuth Token, associated with the email user@example.com.\n",
    );
  }
  const w = ps(flag("--name"));
  if (is("secret", "put")) {
    d[`${w}|${ARGS[2]}`] = strict(STDIN);
    save("wrangler", d);
    out(0, "✨ Success! Uploaded secret\n");
  }
  if (is("secret", "list")) {
    out(
      0,
      Object.keys(d).filter((k) => k.startsWith(w + "|")).map((k) => ({
        name: k.slice(k.indexOf("|") + 1),
        type: "secret_text",
      })),
    );
  }
  if (is("secret", "delete")) {
    delete d[`${w}|${ARGS[2]}`];
    save("wrangler", d);
    out(0);
  }
  out(1, "", "fake wrangler: unsupported\n");
}

function clockNow(): string {
  return load("clock").now || now();
}

function fly() {
  const d = load("fly");
  if (is("auth", "whoami")) out(0, "user@example.com\n");
  const app = ps(flag("-a"));
  if (is("secrets", "set")) {
    const j = ARGS[2].indexOf("=");
    if (j < 0) fail("not enough values to unpack");
    const name = ARGS[2].slice(0, j), dash = ARGS[2].slice(j + 1);
    if (dash !== "-") fail("value must come from stdin");
    d[`${app}|${name}`] = strict(STDIN);
    save("fly", d);
    out(0);
  }
  if (is("secrets", "list")) {
    const clock = load("clock").fly || {};
    out(
      0,
      Object.keys(d).filter((k) => k.startsWith(app + "|")).map((k) => ({
        name: k.slice(k.indexOf("|") + 1),
        digest: "x",
        status: "Staged",
        updated_at: clock[k] || clockNow(),
      })),
    );
  }
  if (is("secrets", "unset")) {
    delete d[`${app}|${ARGS[2]}`];
    save("fly", d);
    out(0);
  }
  if (is("secrets", "deploy")) out(0, "", "Deploying secrets\n");
  out(1, "", "fake fly: unsupported\n");
}

const LATCHKEY_SERVICES = ["openrouter", "github", "slack", "stripe", "linear", "notion", "huggingface"];

function latchkey() {
  if (is("--version")) out(0, "latchkey 0.0.0-fake\n");
  if (is("auth", "set")) fail("fake latchkey: a credential on the command line"); // Keystand embeds it via node
  out(1, "", "fake latchkey: unsupported\n");
}

/** `node --input-type=commonjs -e <EMBED> -- <latchkey bin> probe|set [service]` (src/helper/stores/latchkey.ts):
 * the script is ignored; the fake does what latchkey's runCli(["auth", "set", service, "-H", <stdin>]) would.
 * Scenario {"node": {"mode": "old"}}: a latchkey without runCli (exit 4). */
function node() {
  if (!(ARGS[0] === "--input-type=commonjs" && ARGS[1] === "-e" && ARGS[3] === "--")) {
    fail("fake node: unexpected argv");
  }
  if (!ARGS[4]?.startsWith("/") || !ARGS[4].endsWith("/latchkey")) out(3, "", "latchkey package not found\n");
  const sc = exists(`${STATE}/scenario.json`) ? JSON.parse(Deno.readTextFileSync(`${STATE}/scenario.json`)).node : null;
  if (sc?.mode === "old") out(4, "", "this latchkey is too old to embed (no runCli)\n");
  const [mode, svc] = ARGS.slice(5);
  if (mode === "probe" && ARGS.length === 6) out(0, "0.0.0-fake\n");
  if (mode === "set" && ARGS.length === 7) {
    if (!STDIN_TEXT.startsWith("Authorization: Bearer ")) fail("fake node: no header on stdin");
    if (!LATCHKEY_SERVICES.includes(svc)) {
      out(1, "", `Error: Unknown service: ${svc}\nUse 'latchkey services list' to see available services.\n`);
    }
    const d = load("latchkey");
    d[svc] = STDIN_TEXT;
    save("latchkey", d);
    out(0, "Credentials stored.\n");
  }
  fail("fake node: unsupported");
}

async function sha256hex(s: string): Promise<string> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
  return [...h].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const ENV_LINE = /^([A-Z][A-Z0-9_]*)='(.*)'$/;

async function supabase() {
  const d = load("supabase");
  if (is("projects", "list")) out(0, "[]");
  const ref = flag("--project-ref");
  const s = d[ref || ""] ??= {};
  if (is("secrets", "set")) {
    const f = flag("--env-file");
    if (!f || !ARGS.includes("--yes") || ARGS.slice(2).some((a) => a.includes("=") && !a.startsWith("--"))) {
      fail("fake supabase: a value on the command line");
    }
    for (const line of Deno.readTextFileSync(f).split(/\r\n|\r|\n/)) {
      if (line === "") continue;
      const m = line.match(ENV_LINE);
      if (!m) fail("fake supabase: unexpected env-file line");
      s[m[1]] = { value: m[2], updated_at: clockNow() };
    }
    save("supabase", d);
    out(0, "Finished supabase secrets set.\n");
  }
  if (is("secrets", "list")) {
    const rows = [];
    for (const k of Object.keys(s).sort()) {
      rows.push({ name: k, value: await sha256hex(s[k].value), updated_at: s[k].updated_at });
    }
    out(0, rows);
  }
  if (is("secrets", "unset")) {
    delete s[ARGS[2]];
    save("supabase", d);
    out(0, "Finished supabase secrets unset.\n");
  }
  out(1, "", "fake supabase: unsupported\n");
}

function firebase() {
  const d = load("firebase");
  if (is("login:list")) out(0, { status: "success", result: [{ user: { email: "user@example.com" } }] });
  const k = `${ps(flag("--project"))}|${ARGS.length > 1 ? ARGS[1] : ""}`;
  if (ARGS[0] === "functions:secrets:set") {
    if (flag("--data-file") !== "-") fail("--data-file");
    // real set.ts: without --non-interactive it may prompt to redeploy; --force redeploys the functions
    if (!ARGS.includes("--non-interactive") || ARGS.includes("--force")) fail("firebase: would prompt or redeploy");
    d[k] = { value: strict(STDIN), updated: clockNow() };
    save("firebase", d);
    out(0, "", "+ Created a new secret version\n");
  }
  if (ARGS[0] === "functions:secrets:access") {
    if (!(k in d)) out(1, "", `Error: Secret ${ARGS[1]} not found in project.\n`);
    out(0, d[k].value + "\n");
  }
  if (ARGS[0] === "functions:secrets:destroy") {
    if (!ARGS.includes("--force")) fail("--force");
    delete d[k];
    save("firebase", d);
    out(0);
  }
  out(1, "", "fake firebase: unsupported\n");
}

function railway() {
  const d = load("railway");
  if (is("whoami")) out(0, "Logged in as user@example.com\n");
  const s = d[`${ps(flag("--service"))}|${flag("--environment") || ""}`] ??= {};
  if (is("variable", "set")) {
    if (!(ARGS.includes("--stdin") && ARGS.includes("--skip-deploys"))) fail("flags");
    s[ARGS[2]] = strict(STDIN);
    save("railway", d);
    out(0);
  }
  if (is("variable", "list")) out(0, s);
  if (is("variable", "delete")) {
    delete s[ARGS[2]];
    save("railway", d);
    out(0);
  }
  out(1, "", "fake railway: unsupported\n");
}

function netlify() {
  const d = load("netlify");
  if (is("status", "--json")) out(0, { account: { Email: "user@example.com" }, siteData: { "site-id": "site-1" } });
  if (is("status")) out(0, "Current Netlify User\nEmail: user@example.com\n");
  if (is("env:set")) fail("fake netlify: a value on the command line"); // env:set takes the value only as an argument
  if (is("env:import") && ARGS.length === 2) { // dotenv.parse of the file; every context and scope
    for (const line of Deno.readTextFileSync(ARGS[1]).split(/\r\n|\r|\n/)) {
      if (line === "") continue;
      const m = line.match(ENV_LINE);
      if (!m) fail("fake netlify: unexpected env-file line");
      d[m[1]] = m[2];
    }
    save("netlify", d);
    out(0, d);
  }
  if (is("env:list")) out(0, d);
  if (is("env:unset")) {
    if (!ARGS.includes("--force")) fail("fake netlify: would prompt"); // no TTY: needs --force
    delete d[ARGS[1]];
    save("netlify", d);
    out(0);
  }
  out(1, "", "fake netlify: unsupported\n");
}

// OneCLI (onecli-cli v3): a vault's services {id, name, hosts, header, value}; values never printed. Exit codes as the
// real CLI: 2 auth required, 3 not found, 4 conflict. The value comes only from stdin (one final line ending dropped).
function onecli() {
  const d = load("onecli");
  d.vaults ??= { Agents: [] };
  const vault = flag("--vault");
  const err = (rc: number, code: string, message: string) => out(rc, "", JSON.stringify({ error: { code, message } }));
  const row = (x: any) => ({
    id: x.id,
    vault_id: x.vault,
    kind: "api_key",
    name: x.name,
    hosts: [x.host],
    state: "ok",
  });
  if (is("whoami")) out(0, { email: "user@example.com" });
  if (is("vaults", "services", "list")) {
    if (!vault || !(vault in d.vaults)) err(3, "NOT_FOUND", "vault not found");
    out(0, JSON.stringify(d.vaults[vault!].map(row)));
  }
  if (is("vaults", "services", "add")) {
    if (!vault || !(vault in d.vaults)) err(3, "NOT_FOUND", "vault not found");
    const name = flag("--name"), host = flag("--host");
    if (!name || !host) err(1, "VALIDATION_ERROR", "an API key needs --name and --host");
    const value = STDIN_TEXT.replace(/\r?\n$/, "");
    if (!value.trim()) err(1, "VALIDATION_ERROR", "no value: give it on standard input");
    if (ARGS.some((a) => a.includes(value))) fail("fake onecli: a value on the command line");
    if (d.vaults[vault!].some((x: any) => x.name === name)) err(4, "CONFLICT", "a service with that name exists");
    const x = { id: "svc_" + hex(10), vault, name, host, header: flag("--header"), value };
    d.vaults[vault!].push(x);
    save("onecli", d);
    out(0, JSON.stringify(row(x)));
  }
  if (is("vaults", "services", "delete")) {
    if (!ARGS.includes("--yes")) err(1, "CONFIRMATION_REQUIRED", "it needs --yes");
    for (const v of Object.keys(d.vaults)) {
      const i = d.vaults[v].findIndex((x: any) => x.id === ARGS[3]);
      if (i >= 0) {
        d.vaults[v].splice(i, 1);
        save("onecli", d);
        out(0, { id: ARGS[3], deleted: true });
      }
    }
    err(3, "NOT_FOUND", "service not found");
  }
  out(1, "", "fake onecli: unsupported\n");
}

// authsome 0.7.2: providers with the env var their api key is read from; `onboard` reads the dotenv files in its working
// folder and its environment (the environment wins), and without --scan-only imports with force (overwriting a
// different stored key). Each onboard records its working folder and whether a .env was there (state "cwds").
const AUTHSOME_FILES = [".env", ".env.local", ".env.development", ".env.test", ".env.production", ".env.prod"];
function authsome() {
  const d = load("authsome");
  d.providers ??= {
    openai: { env_var: "OPENAI_API_KEY", key: null },
    example: { env_var: "EXAMPLE_API_KEY", key: null },
    github: { env_var: null, key: null }, // an OAuth provider: no env mapping
  };
  if (is("--version")) out(0, "authsome, version 0.7.2\n");
  // authsome 0.7.2: {"v": 1, "running": bool, ...} (scenario mode "down": a stopped daemon)
  if (is("daemon", "status")) out(0, JSON.stringify({ v: 1, running: true }) + "\n");
  if (is("whoami")) {
    out(0, JSON.stringify({ v: 1, authsome_version: "0.7.2", registration_status: "registered" }) + "\n");
  }
  if (is("onboard")) {
    const cwd = Deno.cwd();
    const scanned: Record<string, string> = {};
    for (const f of AUTHSOME_FILES) {
      if (!exists(`${cwd}/${f}`)) continue;
      for (const raw of Deno.readTextFileSync(`${cwd}/${f}`).split(/\r?\n/)) {
        const l = raw.trim();
        if (!l || l.startsWith("#") || !l.includes("=")) continue;
        const i = l.indexOf("=");
        let v = l.slice(i + 1).trim();
        if (v.length >= 2 && v[0] === v.at(-1) && `'"`.includes(v[0])) v = v.slice(1, -1);
        scanned[l.slice(0, i).trim()] = v;
      }
    }
    for (const [k, v] of Object.entries(Deno.env.toObject())) scanned[k] = v;
    d.cwds = [...(d.cwds ?? []), { cwd, env_file: exists(`${cwd}/.env`) }];
    const scan = ARGS.includes("--scan-only");
    const results: any[] = [];
    for (const [name, p] of Object.entries<any>(d.providers)) {
      if (!p.env_var) {
        results.push({ provider: name, status: p.key ? "no_env_mapping_authsome_present" : "no_env_mapping" });
        continue;
      }
      const v = scanned[p.env_var]?.trim() || null;
      const status = v && p.key
        ? (v === p.key ? "env_and_authsome_match" : "env_and_authsome_different")
        : v
        ? "env_only"
        : p.key
        ? "authsome_only"
        : "both_missing";
      results.push({ provider: name, status, env_var: p.env_var, source: v ? ".env" : null });
      if (!scan && v) {
        if (status === "env_and_authsome_match") {
          results.push({ provider: name, status: "skipped_unchanged", env_var: p.env_var });
        } else {
          p.key = v; // force=True: a different stored key is replaced
          results.push({ provider: name, status: "imported", env_var: p.env_var });
        }
      }
    }
    save("authsome", d);
    out(0, JSON.stringify({ v: 1, status: "onboarded", import: !scan, results }, null, 2));
  }
  if (is("logout") && ARGS.length === 2) {
    const p = d.providers[ARGS[1]];
    if (!p) out(1, JSON.stringify({ v: 1, error: "ProviderNotFoundError", message: `no provider ${ARGS[1]}` }));
    p.key = null;
    save("authsome", d);
    out(0, JSON.stringify({ v: 1, status: "logged_out", provider: ARGS[1], connection: "default" }));
  }
  out(1, "", "fake authsome: unsupported\n");
}

const EMU: Record<string, () => unknown> = {
  supabase,
  firebase,
  railway,
  netlify,
  security,
  "secret-tool": secretTool,
  op,
  bw,
  pass,
  doppler,
  aws,
  gcloud,
  az,
  gh,
  vercel,
  wrangler,
  fly,
  flyctl: fly,
  authsome,
  onecli,
  latchkey,
  node,
};

record();
await scenario();
await EMU[TOOL]();
