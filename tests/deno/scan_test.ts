// The local scanner (src/helper/scan.ts; tests/test_where.py ScannerTest): fixture trees with fake keys in temp
// folders, a fake home (never the real ~/.zsh_history), and the Python Scanner as the oracle on the same fixture.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots, ROOT, runEnv, tempHome } from "./_helpers.ts";
import { assertClean, gitIn, KEY, KEY2, keyHint } from "./_wherekit.ts";
import * as FP from "../../src/helper/fingerprint.ts";
import * as S from "../../src/helper/scan.ts";
import { Secret } from "../../src/helper/stores/base.ts";

allowTestRoots();
FP.settings.defaultBackend = "file";

async function fixture() {
  const home = await tempHome();
  const fakehome = `${home}/h`;
  await Deno.mkdir(`${fakehome}/.config/tool`, { recursive: true });
  const repo = `${home}/repo`;
  await Deno.mkdir(repo);
  const salt = crypto.getRandomValues(new Uint8Array(32));
  const sha = await new Secret(KEY).sha256();
  const e = { id: sha.slice(0, 12), sha256: sha, hint: keyHint(KEY, "kgw_"), fingerprint: await FP.compute(salt, KEY) };
  return { home, fakehome, repo, salt, e };
}

async function writeTree(repo: string, fakehome: string) {
  await Deno.writeTextFile(`${repo}/.env`, `OTHER=1\nexport EXAMPLE_API_KEY='${KEY}'\n`);
  await Deno.mkdir(`${repo}/config`);
  await Deno.writeTextFile(`${repo}/config/settings.json`, JSON.stringify({ api: { apiKey: KEY } }, null, 1));
  await Deno.writeTextFile(
    `${repo}/decoy.py`,
    `X = '${KEY.slice(0, -1)}${KEY.endsWith("0") ? "1" : "0"}'\nY = '${KEY.slice(0, 20)}'\n`,
  ); // wrong hash
  await Deno.mkdir(`${repo}/node_modules`);
  await Deno.writeTextFile(`${repo}/node_modules/x.js`, `k='${KEY}'`); // skipped dir
  await Deno.writeTextFile(`${fakehome}/.zsh_history`, `: 1700000000:0;export EXAMPLE_API_KEY=${KEY}\n: 1:0;ls\n`);
  await Deno.writeTextFile(`${fakehome}/.config/tool/cfg.yaml`, `token: ${KEY}\n`);
}

const base = (p: string) => p.slice(p.lastIndexOf("/") + 1);

Deno.test("scan: finds, confirms by fingerprint and reports only locations", async () => {
  const { fakehome, repo, salt, e } = await fixture();
  await writeTree(repo, fakehome);
  const sc = new S.Scanner([new S.Target(e, salt)], { home: fakehome });
  await sc.scanRepo(repo);
  await sc.scanHome();
  const rep = sc.report();
  const got = rep.hits.map((h) => [base(h.path), h.line, h.var, h.kind]).sort();
  assertEquals(
    got,
    [
      [".env", 2, "EXAMPLE_API_KEY", "repo"],
      ["settings.json", 3, "apiKey", "repo"],
      [".zsh_history", 1, "EXAMPLE_API_KEY", "shell-history"],
      ["cfg.yaml", 1, "token", "config"],
    ].sort(),
  );
  assert(rep.hits.every((h) => h.key_id === e.id));
  assertEquals(rep.findings.map((f) => f.finding), ["key in shell history"]);
  assertClean(JSON.stringify(rep));
});

Deno.test("scan: an unreadable file is reported, not silent", async () => {
  if (Deno.env.get("USER") === "root") return; // root reads everything (no --allow-sys=uid in the test task)
  const { fakehome, repo, salt, e } = await fixture();
  const f = `${repo}/.env.local`;
  await Deno.writeTextFile(f, `EXAMPLE_API_KEY=${KEY}\n`);
  await Deno.chmod(f, 0);
  try {
    const sc = new S.Scanner([new S.Target(e, salt)], { home: fakehome });
    await sc.scanRepo(repo);
    const rep = sc.report();
    assertEquals(rep.hits, []);
    assertEquals(await Deno.realPath(rep.unreadable[0].path), await Deno.realPath(f));
    assertEquals(rep.unreadable[0].error, S.UNREADABLE);
  } finally {
    await Deno.chmod(f, 0o600);
  }
});

Deno.test("scan: DENY places are never scanned, even when the config names them", async () => {
  const { fakehome, salt, e } = await fixture();
  const mail = `${fakehome}/Library/Mail`;
  await Deno.mkdir(mail, { recursive: true });
  await Deno.writeTextFile(`${mail}/m.txt`, KEY);
  const sc = new S.Scanner([new S.Target(e, salt)], { home: fakehome, extraPaths: [mail, `${mail}/m.txt`] });
  await sc.scanHome();
  assertEquals(sc.report().hits, []);
  assert(S.denied(`${mail}/m.txt`, [fakehome]));
  assert(!S.denied(`${fakehome}/work/m.txt`, [fakehome]));
  // excluded paths too
  await Deno.mkdir(`${fakehome}/work`);
  await Deno.writeTextFile(`${fakehome}/work/k.env`, `K=${KEY}\n`);
  const sc2 = new S.Scanner([new S.Target(e, salt)], {
    home: fakehome,
    extraPaths: [`${fakehome}/work`],
    exclude: [`${fakehome}/work/k.env`],
  });
  await sc2.scanHome();
  assertEquals(sc2.report().hits, []);
});

Deno.test("scan: git history (pickaxe, confirmed by hash; commit:path:line)", async () => {
  const { fakehome, repo, salt, e } = await fixture();
  await gitIn(repo, "init", "-q");
  await Deno.writeTextFile(`${repo}/settings.py`, `API_KEY = "${KEY}"\n`);
  await gitIn(repo, "add", ".");
  await gitIn(repo, "commit", "-q", "-m", "add");
  await Deno.writeTextFile(`${repo}/settings.py`, "API_KEY = os.environ['API_KEY']\n");
  await gitIn(repo, "commit", "-q", "-am", "remove");
  const sc = new S.Scanner([new S.Target(e, salt)], { home: fakehome });
  await sc.scanGitHistory(repo);
  const rep = sc.report();
  assertEquals(rep.hits.length, 1);
  const h = rep.hits[0];
  assert(h.path.startsWith("git:") && h.path.endsWith(":settings.py"));
  assertEquals([h.line, h.var, h.kind], [1, "API_KEY", "git-history"]);
  assertEquals(rep.findings[0].finding, "key in git history");
  assertClean(JSON.stringify(rep));
  // a failing git is "couldn't read", never "no copies"
  const sc2 = new S.Scanner([new S.Target(e, salt)], { home: fakehome });
  await sc2.scanGitHistory(repo, (_r, args) => Promise.resolve(args[0] === "rev-parse" ? [0, new Uint8Array()] : null));
  assertEquals(sc2.report().unreadable[0].why, "git log timed out or failed");
});

Deno.test("scan: sha256 fallback and short keys (length hint)", async () => {
  const { fakehome, repo } = await fixture();
  const short = "abc123XYZ";
  const sha = await new Secret(short).sha256();
  const e = { id: sha.slice(0, 12), sha256: sha, hint: keyHint(short) };
  await Deno.writeTextFile(`${repo}/a.env`, `SHORT_TOKEN=${short}\nNOPE=abc123XYQ\n`);
  const sc = new S.Scanner([new S.Target(e, null)], { home: fakehome });
  await sc.scanRepo(repo);
  assertEquals(sc.report().hits.map((h) => [h.line, h.var]), [[1, "SHORT_TOKEN"]]);
});

Deno.test("scan: helpers match Python (splitlines, var_name, candidates, Target)", () => {
  assertEquals(S.splitlines("a\r\nb\rc\nd\x0be\x0cf g\n"), ["a", "b", "c", "d", "e", "f", "g"]);
  assertEquals(S.splitlines(""), []);
  assertEquals(S.splitlines("a\n\n"), ["a", ""]);
  assertEquals(S.varName("export FOO_KEY='", 16), "FOO_KEY");
  assertEquals(S.varName('  "apiKey": "', 13), "apiKey");
  assertEquals(S.varName("curl --header ", 14), "header"); // as Python
  assertEquals(S.varName("x", 0), null);
  const t = new S.Target({ id: "a".repeat(12), sha256: "x", hint: "sk-abcdef…WXYZ" });
  assert(t.usable());
  assertEquals([...S.candidates("k=sk-abcdef12WXYZ34WXYZ'", t)].map(([i, c]) => [i, c]), [
    [2, "sk-abcdef12WXYZ"],
    [2, "sk-abcdef12WXYZ34WXYZ"],
  ]);
  assert(!new S.Target({ id: "a".repeat(12), sha256: "x", hint: "sk-ab…WXYZ" }).usable()); // head too short
  assert(!new S.Target({ id: "a".repeat(12), hint: "sk-abcdef…WXYZ" }).usable()); // nothing to confirm with
  assert(!new S.Target({ id: "a".repeat(12), fingerprint: "h1:x", hint: "sk-abcdef…WXYZ" }, null).usable());
});

/** The Python Scanner on the same fixture (HOME = the fake home), as JSON. */
async function pyScan(fakehome: string, repo: string, salt: Uint8Array, entries: unknown[], git: boolean) {
  const code = `
import sys, json
sys.path.insert(0, ${JSON.stringify(ROOT)})
from kgstores import scan as S
d = json.load(sys.stdin)
salt = bytes.fromhex(d["salt"]) if d["salt"] else None
sc = S.Scanner([S.Target(e, salt) for e in d["entries"]], home=d["home"])
sc.scan_repo(d["repo"])
if d["git"]:
    sc.scan_git_history(d["repo"])
sc.scan_home()
print(json.dumps(sc.report()))
`;
  const r = await runEnv(
    "python3",
    ["-c", code],
    { PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin", HOME: fakehome },
    repo,
    JSON.stringify({
      salt: FP.toHex(salt),
      entries,
      home: fakehome,
      repo,
      git,
    }),
  );
  if (r.code !== 0) throw new Error(r.stderr);
  return JSON.parse(r.stdout);
}

Deno.test("scan: differential against the Python Scanner (repo, git history, home places, short keys)", async () => {
  const { fakehome, repo, salt, e } = await fixture();
  await writeTree(repo, fakehome);
  await gitIn(repo, "init", "-q");
  await Deno.writeTextFile(`${repo}/old.py`, `TOKEN = "${KEY}"  # oops\n`);
  await gitIn(repo, "add", "old.py");
  await gitIn(repo, "commit", "-q", "-m", "x");
  await Deno.writeTextFile(`${repo}/old.py`, "TOKEN = None\n");
  await gitIn(repo, "commit", "-q", "-am", "y");
  await Deno.mkdir(`${repo}/sub/deeper/.hidden`, { recursive: true });
  await Deno.writeTextFile(`${repo}/sub/deeper/.hidden/x.env`, `A=1\nB = ${KEY}\n`);
  await Deno.writeTextFile(`${repo}/sub/Dockerfile`, `ENV KEY ${KEY}\n`);
  await Deno.writeTextFile(`${repo}/sub/bin.dat`, `${KEY}\n`); // not a text name: skipped
  await Deno.writeTextFile(`${repo}/sub/nul.txt`, `\x00${KEY}\n`); // binary: skipped
  await Deno.symlink(`${repo}/.env`, `${repo}/sub/link.env`); // links are not followed
  await Deno.mkdir(`${fakehome}/.aws`);
  await Deno.writeTextFile(`${fakehome}/.aws/credentials`, `[default]\nkey = ${KEY}\r\nother=${KEY2}\n`);
  await Deno.writeTextFile(`${fakehome}/.bash_history`, `ls\nexport X=${KEY}\n`);
  await Deno.writeTextFile(`${fakehome}/.config/tool/deep.json`, `{"a": "${KEY}"}`);
  await Deno.mkdir(`${fakehome}/.config/a/b/c/d`, { recursive: true });
  await Deno.writeTextFile(`${fakehome}/.config/a/b/c/d/too-deep.yaml`, `k: ${KEY}\n`); // past depth 3
  await Deno.writeTextFile(`${fakehome}/.config/a/b/c/ok.yaml`, `k: ${KEY}\n`);
  const short = "zz9QxY12abc";
  const ssha = await new Secret(short).sha256();
  await Deno.writeTextFile(`${repo}/s.env`, `S=${short}\nT=zz9QxY12abd\n`);
  const entries = [e, { id: ssha.slice(0, 12), sha256: ssha, hint: keyHint(short) }];

  const sc = new S.Scanner(entries.map((x) => new S.Target(x, salt)), { home: fakehome });
  await sc.scanRepo(repo);
  await sc.scanGitHistory(repo);
  await sc.scanHome();
  const ts = sc.report();
  const py = await pyScan(fakehome, repo, salt, entries, true);
  assertEquals(ts, py);
  assert(ts.hits.length >= 9, `hits: ${ts.hits.length}`);
  assertClean(JSON.stringify(ts));
});
