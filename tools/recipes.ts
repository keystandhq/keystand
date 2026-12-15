// `deno task recipes`: get the recipe library from its own git repo (keystandhq/keystand-recipes) into recipes/.
//
// The recipes are not tracked here. recipes.lock.json pins the exact keystand-recipes commit (and its git tree) this
// repo is built and tested against, and recipes/ is a git clone of keystand-recipes checked out at that commit. The
// tests, the site and the feed read recipes/ as before. A developer/CI tool only: the shipped binaries never run it
// and still get official recipes only from the signed feed and the bundled snapshot.
//
//   deno task recipes            (= ensure) make recipes/ the locked commit; silent when it already is
//   deno task recipes status     say which state recipes/ is in; exit 0 only when it is the locked commit
//   deno task recipes update     move the lock to the newest commit on keystand-recipes main and say what changed
//   deno task recipes reset      put a clean recipes/ back on the locked commit (refuses when it has edits)
//
// Where the commit comes from, first that has it: recipes/ itself, a sibling clone (../keystand-recipes beside this
// checkout or beside the main checkout of a worktree), the main checkout's recipes/ (for worktrees), then a bare
// cache in this repo's git dir (.git/keystand-recipes.git), fetched from GitHub with your normal git credentials only
// when no local copy has the commit.
//
// States: missing (fetched), current (silent), stale (a clean clone on another detached commit: moved to the lock),
// unlocked (edits, or a branch you switched to: left alone, one warning line; tests/deno/recipes_lock_test.ts fails
// and names it), not-a-clone (refused). Recipe authors edit inside recipes/ (it is a keystand-recipes clone), commit
// and push there, then run `deno task recipes update` here (docs/recipes.md "Where recipes live").

export const ROOT = new URL("..", import.meta.url).pathname.replace(/\/$/, "");
const DEFAULT_REPO = "keystandhq/keystand-recipes";

export interface Lock {
  repo: string; // owner/name on GitHub
  commit: string;
  tree: string;
}

export type Kind = "no-lock" | "missing" | "not-a-clone" | "current" | "stale" | "unlocked";

export interface State {
  kind: Kind;
  lock: Lock | null;
  head?: string; // recipes/ HEAD commit
  branch?: string | null; // its branch, null when detached
  dirty?: boolean; // the working files differ from HEAD (edits, new or deleted files)
  changed?: string[]; // files that differ from the locked commit, when that commit is present locally
}

export interface Opts {
  root?: string; // the keystand checkout (default: this one)
  url?: string; // where keystand-recipes is cloned from (default: from the lock's repo and origin's scheme)
  sources?: string[]; // local git repos to try before the network (default: siblings, see above)
  cache?: string; // the bare cache (default: <git common dir>/keystand-recipes.git)
  log?: (line: string) => void; // one-line messages (default: stderr)
}

export class RecipesError extends Error {}

// ------------------------------------------------------------------ git

interface Run {
  code: number;
  out: string;
  err: string;
}

/** What git needs for your usual credentials (credential helpers, ssh agent), nothing else; never a prompt. */
const PASS_ENV = [
  "PATH",
  "HOME",
  "USER",
  "LOGNAME",
  "LANG",
  "TMPDIR",
  "XDG_CONFIG_HOME",
  "SSH_AUTH_SOCK",
  "GIT_SSH_COMMAND",
];

async function git(args: string[], cwd?: string, env?: Record<string, string>): Promise<Run> {
  const base: Record<string, string> = { GIT_TERMINAL_PROMPT: "0" };
  for (const k of PASS_ENV) {
    const v = Deno.env.get(k);
    if (v !== undefined) base[k] = v;
  }
  const o = await new Deno.Command("git", {
    args: cwd ? ["-C", cwd, ...args] : args,
    stdin: "null",
    stdout: "piped",
    stderr: "piped",
    clearEnv: true,
    env: { ...base, ...env },
  }).output();
  const d = new TextDecoder();
  return { code: o.code, out: d.decode(o.stdout).trim(), err: d.decode(o.stderr).trim() };
}

async function gitOk(args: string[], cwd?: string, env?: Record<string, string>): Promise<string> {
  const r = await git(args, cwd, env);
  if (r.code !== 0) throw new RecipesError(`git ${args[0]} failed: ${r.err.split("\n").pop() || `exit ${r.code}`}`);
  return r.out;
}

async function exists(p: string): Promise<boolean> {
  try {
    await Deno.lstat(p);
    return true;
  } catch {
    return false;
  }
}

async function hasFiles(dir: string): Promise<boolean> {
  for await (const e of Deno.readDir(dir)) {
    if (!e.isDirectory || await hasFiles(`${dir}/${e.name}`)) return true;
  }
  return false;
}

/** A git repo of its own (a clone, or a bare repo), never a folder inside another repo (git -C would use that one). */
async function isRepo(dir: string): Promise<boolean> {
  return (await exists(`${dir}/.git`)) || ((await exists(`${dir}/HEAD`)) && (await exists(`${dir}/objects`)));
}

async function hasCommit(repo: string, commit: string): Promise<boolean> {
  return (await isRepo(repo)) && (await git(["cat-file", "-e", `${commit}^{commit}`], repo)).code === 0;
}

/** The git tree of the working files as they are now (edits, new and deleted files included), via a throwaway index. */
async function worktreeTree(dir: string): Promise<string> {
  const gitDir = await gitOk(["rev-parse", "--absolute-git-dir"], dir);
  const tmp = await Deno.makeTempFile({ prefix: "keystand-recipes-index-" });
  try {
    if (await exists(`${gitDir}/index`)) await Deno.copyFile(`${gitDir}/index`, tmp);
    else await Deno.remove(tmp);
    await gitOk(["add", "-A"], dir, { GIT_INDEX_FILE: tmp });
    return await gitOk(["write-tree"], dir, { GIT_INDEX_FILE: tmp });
  } finally {
    await Deno.remove(tmp).catch(() => {});
  }
}

// ------------------------------------------------------------------ lock and places

const short = (c: string | undefined) => (c ?? "").slice(0, 7);
const HEX40 = /^[0-9a-f]{40}$/;

export async function readLock(root = ROOT): Promise<Lock | null> {
  let j: any;
  try {
    j = JSON.parse(await Deno.readTextFile(`${root}/recipes.lock.json`));
  } catch {
    return null;
  }
  if (!j || !HEX40.test(j.commit ?? "") || !HEX40.test(j.tree ?? "")) {
    throw new RecipesError("recipes.lock.json is malformed (it needs a 40-hex commit and tree)");
  }
  const repo = typeof j.repo === "string" && /^[\w.-]+\/[\w.-]+$/.test(j.repo) ? j.repo : DEFAULT_REPO;
  return { repo, commit: j.commit, tree: j.tree };
}

async function writeLock(root: string, l: Lock): Promise<void> {
  await Deno.writeTextFile(
    `${root}/recipes.lock.json`,
    JSON.stringify({ repo: l.repo, commit: l.commit, tree: l.tree }, null, 2) + "\n",
  );
}

/** The clone URL: the lock's repo, over the same scheme as this checkout's origin (so your usual credentials work). */
async function cloneUrl(root: string, l: Lock, o: Opts): Promise<string> {
  if (o.url) return o.url;
  const origin = (await git(["remote", "get-url", "origin"], root)).out;
  if (origin.startsWith("git@")) return `git@github.com:${l.repo}.git`;
  if (origin.startsWith("ssh://")) return `ssh://git@github.com/${l.repo}.git`;
  return `https://github.com/${l.repo}.git`;
}

async function commonDir(root: string): Promise<string | null> {
  const r = await git(["rev-parse", "--git-common-dir"], root);
  if (r.code !== 0 || !r.out) return null;
  return r.out.startsWith("/") ? r.out : `${root}/${r.out}`;
}

async function places(root: string, o: Opts): Promise<{ sources: string[]; cache: string }> {
  const common = await commonDir(root);
  const mainCheckout = common ? common.replace(/\/\.git\/?$/, "") : null;
  const sources = o.sources ?? [
    `${root}/../keystand-recipes`,
    ...(mainCheckout && mainCheckout !== root
      ? [`${mainCheckout}/../keystand-recipes`, `${mainCheckout}/recipes`]
      : []),
  ];
  const home = Deno.env.get("HOME") ?? "/tmp";
  const cache = o.cache ??
    (common
      ? `${common}/keystand-recipes.git`
      : `${Deno.env.get("XDG_CACHE_HOME") ?? `${home}/.cache`}/keystand-dev/keystand-recipes.git`);
  return { sources: [...new Set(sources)], cache };
}

// ------------------------------------------------------------------ state

export async function recipesState(root = ROOT): Promise<State> {
  const lock = await readLock(root);
  if (!lock) return { kind: "no-lock", lock };
  const dir = `${root}/recipes`;
  if (!(await exists(dir))) return { kind: "missing", lock };
  if (!(await exists(`${dir}/.git`))) return { kind: (await hasFiles(dir)) ? "not-a-clone" : "missing", lock };
  const head = (await git(["rev-parse", "HEAD"], dir)).out;
  const sym = await git(["symbolic-ref", "-q", "--short", "HEAD"], dir);
  const branch = sym.code === 0 ? sym.out : null;
  const tree = await worktreeTree(dir);
  if (tree === lock.tree) return { kind: "current", lock, head, branch, dirty: false };
  const headTree = (await git(["rev-parse", "HEAD^{tree}"], dir)).out;
  const dirty = tree !== headTree;
  let changed: string[] | undefined;
  if (await hasCommit(dir, lock.commit)) {
    const d = await git(["diff-tree", "-r", "--name-only", lock.tree, tree], dir);
    if (d.code === 0) changed = d.out.split("\n").filter(Boolean);
  }
  return { kind: !dirty && branch === null ? "stale" : "unlocked", lock, head, branch, dirty, changed };
}

function names(list: string[] | undefined, max = 6): string {
  if (!list?.length) return "";
  return list.slice(0, max).join(", ") + (list.length > max ? ` and ${list.length - max} more` : "");
}

/** One line for a person: what state recipes/ is in and what to run. */
export function describe(s: State): string {
  const want = `the lock (recipes.lock.json) pins keystand-recipes ${short(s.lock?.commit)}`;
  switch (s.kind) {
    case "no-lock":
      return "recipes: recipes.lock.json is missing; it pins the keystand-recipes commit this repo uses";
    case "missing":
      return `recipes: recipes/ has not been fetched; run: deno task recipes (${want})`;
    case "not-a-clone":
      return "recipes: recipes/ is not a keystand-recipes clone; move it away, then run: deno task recipes " +
        "(edit recipes in keystand-recipes: recipes/ is its clone)";
    case "current":
      return `recipes: recipes/ is the locked commit ${short(s.lock?.commit)}`;
    case "stale":
      return `recipes: recipes/ is at ${short(s.head)}, ${want}; run: deno task recipes`;
    case "unlocked": {
      const where = s.branch ? `on branch ${s.branch} at ${short(s.head)}` : `at ${short(s.head)}`;
      const what = s.dirty ? "has uncommitted edits" : "is not the locked commit";
      const files = s.changed?.length ? ` (differs in ${names(s.changed)})` : "";
      return `recipes: recipes/ ${what}, ${where}${files}; ${want}. Edit recipes in keystand-recipes: recipes/ is ` +
        "its clone, so commit and push there, then run: deno task recipes update (or discard with " +
        "git -C recipes checkout -- . and run: deno task recipes reset)";
    }
  }
}

// ------------------------------------------------------------------ fetch

function unreachable(url: string, l: Lock): never {
  throw new RecipesError(
    `recipes: cannot get keystand-recipes commit ${short(l.commit)} (offline, or no access to ${url}). Check your ` +
      `git access, or clone it beside this repo (git clone ${url} ../keystand-recipes), then run: deno task recipes`,
  );
}

/** Get the locked commit into recipes/ (which must not exist or be empty). */
async function materialise(root: string, l: Lock, o: Opts): Promise<void> {
  const dir = `${root}/recipes`;
  const url = await cloneUrl(root, l, o);
  const p = await places(root, o);
  let src: string | null = null;
  for (const s of p.sources) if (src === null && await hasCommit(s, l.commit)) src = s;
  if (src === null) {
    if (!(await exists(p.cache))) {
      const r = await git(["clone", "--quiet", "--bare", url, p.cache]);
      if (r.code !== 0) unreachable(url, l);
    } else if (!(await hasCommit(p.cache, l.commit))) {
      await git(["fetch", "--quiet", url, "+refs/heads/*:refs/heads/*"], p.cache);
    }
    if (!(await hasCommit(p.cache, l.commit))) unreachable(url, l);
    src = p.cache;
  }
  if (await exists(dir)) await Deno.remove(dir, { recursive: true }); // empty (checked by the caller)
  await gitOk(["clone", "--quiet", "--no-checkout", src, dir]);
  await gitOk(["remote", "set-url", "origin", url], dir);
  // commits made in recipes/ get this repo's pre-commit hook (the PII check, noreply author email)
  if (await exists(`${root}/tools/git-hooks/pre-commit`)) {
    await gitOk(["config", "core.hooksPath", `${root}/tools/git-hooks`], dir);
  }
  await gitOk(["checkout", "--quiet", "--detach", l.commit], dir);
}

/** Check out the locked commit in an existing clean clone, fetching it from origin if the clone lacks it. */
async function moveTo(root: string, l: Lock, o: Opts): Promise<void> {
  const dir = `${root}/recipes`;
  if (!(await hasCommit(dir, l.commit))) {
    for (const s of (await places(root, o)).sources) {
      if (!(await hasCommit(dir, l.commit)) && await hasCommit(s, l.commit)) {
        await git(["fetch", "--quiet", s, "+refs/heads/*:refs/remotes/local/*"], dir);
      }
    }
  }
  if (!(await hasCommit(dir, l.commit))) await git(["fetch", "--quiet", "origin"], dir);
  if (!(await hasCommit(dir, l.commit))) unreachable(await cloneUrl(root, l, o), l);
  await gitOk(["checkout", "--quiet", "--detach", l.commit], dir);
}

async function verified(root: string): Promise<void> {
  const s = await recipesState(root);
  if (s.kind !== "current") {
    throw new RecipesError(`recipes: recipes/ does not match the lock's tree ${short(s.lock?.tree)} after checkout`);
  }
}

// ------------------------------------------------------------------ commands

/** Make recipes/ the locked commit when that is safe; leave an author's edits alone (one warning line). */
export async function ensure(o: Opts = {}): Promise<State> {
  const root = o.root ?? ROOT;
  const log = o.log ?? ((m: string) => console.error(m));
  const s = await recipesState(root);
  switch (s.kind) {
    case "current":
      return s;
    case "no-lock":
    case "not-a-clone":
      throw new RecipesError(describe(s));
    case "missing":
      await materialise(root, s.lock!, o);
      await verified(root);
      log(
        `recipes: fetched keystand-recipes ${short(s.lock!.commit)} into recipes/ (the commit recipes.lock.json pins)`,
      );
      return await recipesState(root);
    case "stale":
      await moveTo(root, s.lock!, o);
      await verified(root);
      log(`recipes: moved recipes/ from ${short(s.head)} to the locked commit ${short(s.lock!.commit)}`);
      return await recipesState(root);
    case "unlocked":
      log(describe(s));
      return s;
  }
}

/** Put a clean recipes/ back on the locked commit (a branch you were on is kept, just no longer checked out). */
export async function reset(o: Opts = {}): Promise<State> {
  const root = o.root ?? ROOT;
  const log = o.log ?? ((m: string) => console.error(m));
  const s = await recipesState(root);
  if (s.kind === "unlocked" && s.dirty) {
    throw new RecipesError(
      "recipes: recipes/ has uncommitted edits; commit them (and push) in recipes/, or discard them with " +
        "git -C recipes checkout -- . (and remove new files), then run: deno task recipes reset",
    );
  }
  if (s.kind === "unlocked") {
    await moveTo(root, s.lock!, o);
    await verified(root);
    log(`recipes: recipes/ is back on the locked commit ${short(s.lock!.commit)}`);
    return await recipesState(root);
  }
  return await ensure(o);
}

export interface Update {
  from: string;
  to: string;
  commits: number;
  added: string[];
  removed: string[];
  changed: string[];
  other: string[];
}

const SITE_FILE = /^(v2\/)?([a-z0-9][a-z0-9-]*)\.json$/;

/** Sites added, removed and changed between two commits, from `git diff --name-status` lines. */
export function classify(nameStatus: string): Omit<Update, "from" | "to" | "commits"> {
  const add = new Set<string>(), rm = new Set<string>(), ch = new Set<string>(), other = new Set<string>();
  for (const line of nameStatus.split("\n").filter(Boolean)) {
    const [st, path] = line.split("\t");
    const m = (path ?? "").match(SITE_FILE);
    if (!m) {
      other.add(path);
      continue;
    }
    const site = m[2];
    if (!m[1] && st.startsWith("A")) add.add(site);
    else if (!m[1] && st.startsWith("D")) rm.add(site);
    else ch.add(site);
  }
  for (const s of [...add, ...rm]) ch.delete(s);
  const sort = (x: Set<string>) => [...x].sort();
  return { added: sort(add), removed: sort(rm), changed: sort(ch), other: sort(other) };
}

/** Move the lock to the newest commit on keystand-recipes main and check it out. */
export async function update(o: Opts = {}): Promise<Update> {
  const root = o.root ?? ROOT;
  const log = o.log ?? ((m: string) => console.log(m));
  let s = await recipesState(root);
  if (s.kind === "missing") s = await ensure({ ...o, log: () => {} });
  if (s.kind === "no-lock" || s.kind === "not-a-clone") throw new RecipesError(describe(s));
  if (s.dirty) {
    throw new RecipesError(
      "recipes: recipes/ has uncommitted edits; commit and push them in recipes/ first, then run: " +
        "deno task recipes update",
    );
  }
  const dir = `${root}/recipes`;
  const l = s.lock!;
  const url = await cloneUrl(root, l, o);
  await gitOk(["remote", "set-url", "origin", url], dir);
  const f = await git(["fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main"], dir);
  if (f.code !== 0) unreachable(url, l);
  const to = await gitOk(["rev-parse", "refs/remotes/origin/main"], dir);
  const ahead = Number(await gitOk(["rev-list", "--count", "refs/remotes/origin/main..HEAD"], dir));
  if (ahead > 0) {
    throw new RecipesError(
      `recipes: recipes/ has ${ahead} commit${ahead > 1 ? "s" : ""} not on keystand-recipes main; push ` +
        "first (git -C recipes push origin HEAD:main), then run: deno task recipes update",
    );
  }
  const known = await hasCommit(dir, l.commit);
  const diff = known ? await gitOk(["diff", "--name-status", "--no-renames", l.commit, to], dir) : "";
  const commits = known ? Number(await gitOk(["rev-list", "--count", `${l.commit}..${to}`], dir)) : 0;
  const u: Update = { from: l.commit, to, commits, ...classify(diff) };
  if (to !== l.commit) {
    await writeLock(root, { repo: l.repo, commit: to, tree: await gitOk(["rev-parse", `${to}^{tree}`], dir) });
  }
  const now = await recipesState(root);
  if (now.kind === "stale") await moveTo(root, now.lock!, o);
  if (to === l.commit) {
    log(`recipes lock: already the newest keystand-recipes commit ${short(to)}`);
    return u;
  }
  log(`recipes lock: ${short(l.commit)} -> ${short(to)} (${commits} commit${commits === 1 ? "" : "s"})`);
  log(`  added:   ${u.added.join(", ") || "none"}`);
  log(`  removed: ${u.removed.join(", ") || "none"}`);
  log(`  changed: ${u.changed.join(", ") || "none"}`);
  if (u.other.length) log(`  other files: ${u.other.join(", ")}`);
  log("Now run tools/test_full.sh (frozen goldens and hashes may need updating) and commit recipes.lock.json.");
  return u;
}

if (import.meta.main) {
  const cmd = Deno.args[0] ?? "ensure";
  try {
    if (cmd === "ensure") await ensure();
    else if (cmd === "status") {
      const s = await recipesState();
      console.log(describe(s));
      Deno.exit(s.kind === "current" ? 0 : 1);
    } else if (cmd === "update") await update();
    else if (cmd === "reset") await reset();
    else {
      console.error("usage: deno task recipes [ensure|status|update|reset]");
      Deno.exit(2);
    }
  } catch (e) {
    if (!(e instanceof RecipesError)) throw e;
    console.error(e.message);
    Deno.exit(1);
  }
}
