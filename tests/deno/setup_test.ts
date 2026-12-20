// `keystand setup` (src/cli/setup.ts): the Claude Code settings merge, the TTY gate (no terminal or --json: the
// snippet, nothing written), user vs project scope, pairing in step 1, the setup record, `doctor`'s Claude Code line
// and `init`'s hint. Every HOME here is a temp folder: never the real ~/.claude or ~/.keystand.
import { assert, assertEquals, assertThrows } from "./_assert.ts";
import { allowTestRoots, deadPort, fakeTools, tempHome, tsCli } from "./_helpers.ts";
import type { Term } from "../../src/cli/settings.ts";
import { HelperDown } from "../../src/cli/next.ts";
import { AGENT_SETUP_CHECKLIST } from "../../src/cli/consent.ts";
import {
  chromeWayLines,
  KEYSTAND_STORE_URL,
  PAIR_EXT_CMD,
  PAIR_PW_CMD,
  pairNext,
  PW_STORE_URL,
} from "../../src/cli/chromes.ts";
import {
  BACKUP_SUFFIX,
  cmdSetup,
  coversKeystand,
  mergeAllow,
  RULE,
  SettingsJsonError,
  SETUP_URL,
  type SetupIO,
  snippet,
  writeAllow,
} from "../../src/cli/setup.ts";

allowTestRoots();
type Obj = Record<string, any>;

// ---------------------------------------------------------------- the merge (pure)
const OTHER = "Bash(git log:*)"; // a rule someone else added

Deno.test("setup merge: a missing file becomes just our rule", () => {
  const r = mergeAllow(null, [RULE]);
  assertEquals(r.added, [RULE]);
  assertEquals(JSON.parse(r.text), { permissions: { allow: [RULE] } });
  assert(r.text.endsWith("\n"));
});

Deno.test("setup merge: an existing allow list keeps its entries, order, other keys and indent", () => {
  const orig = JSON.stringify(
    {
      model: "opus",
      permissions: { allow: ["Bash(git status:*)", "Read(~/notes/**)"], deny: ["Bash(rm:*)"], defaultMode: "default" },
      hooks: { Stop: [{ hooks: [{ type: "command", command: "say done" }] }] },
      env: { FOO: "1" },
    },
    null,
    4,
  ); // no trailing newline, 4-space indent
  const r = mergeAllow(orig, [RULE, OTHER]);
  assertEquals(r.added, [RULE, OTHER]);
  const before = JSON.parse(orig), after = JSON.parse(r.text);
  assertEquals(after.permissions.allow, ["Bash(git status:*)", "Read(~/notes/**)", RULE, OTHER]);
  after.permissions.allow = before.permissions.allow;
  assertEquals(after, before, "everything else untouched");
  assertEquals(Object.keys(JSON.parse(r.text)), ["model", "permissions", "hooks", "env"], "key order kept");
  assert(r.text.includes('\n    "model"'), "4-space indent kept");
  assert(!r.text.endsWith("\n"), "no trailing newline added");
  // only the allow lines differ from the original text
  const a = orig.split("\n"), b = r.text.split("\n");
  assertEquals(b.length, a.length + 2);
});

Deno.test("setup merge: idempotent, no duplicates; nothing changes when the rule is there", () => {
  const once = mergeAllow('{\n  "permissions": {\n    "allow": ["Bash(keystand:*)"]\n  }\n}\n', [RULE]);
  assertEquals(once.added, []);
  assertEquals(once.text, '{\n  "permissions": {\n    "allow": ["Bash(keystand:*)"]\n  }\n}\n', "byte for byte");
  const two = mergeAllow(mergeAllow("{}", [RULE]).text, [RULE, OTHER]);
  assertEquals(two.added, [OTHER]);
  assertEquals(JSON.parse(two.text).permissions.allow, [RULE, OTHER]);
});

Deno.test("setup merge: invalid JSON or a shape we won't touch is refused", () => {
  for (
    const bad of [
      "{nope",
      "[1,2]",
      '"x"',
      '{"permissions": []}',
      '{"permissions": {"allow": "Bash"}}',
      '{"permissions": {"allow": [1]}}',
    ]
  ) {
    assertThrows(() => mergeAllow(bad, [RULE]));
  }
  assertEquals(JSON.parse(mergeAllow("", [RULE]).text), { permissions: { allow: [RULE] } }, "an empty file is {}");
});

Deno.test("setup: coversKeystand knows our rule, its newer spelling and all-of-Bash, nothing narrower", () => {
  assert(coversKeystand([RULE]));
  assert(coversKeystand(["Bash(keystand *)"]));
  assert(coversKeystand(["Bash"]));
  assert(!coversKeystand(["Bash(keystand get:*)"]));
  assert(!coversKeystand(["Bash(keystand-py:*)"]));
  assert(!coversKeystand(undefined));
  assertEquals(JSON.parse(snippet([RULE])), { permissions: { allow: [RULE] } });
});

Deno.test("setup writeAllow: backup first, then the merge; again: nothing; invalid JSON: nothing written", async () => {
  const d = await tempHome();
  const f = `${d}/.claude/settings.json`;
  await Deno.mkdir(`${d}/.claude`);
  const orig = '{\n  "theme": "dark",\n  "permissions": {\n    "allow": [\n      "Bash(ls:*)"\n    ]\n  }\n}\n';
  await Deno.writeTextFile(f, orig);
  const r = await writeAllow(f, [RULE]);
  assertEquals(r, { added: [RULE], backup: f + BACKUP_SUFFIX });
  assertEquals(await Deno.readTextFile(f + BACKUP_SUFFIX), orig, "the backup is the file as it was");
  assertEquals(
    await Deno.readTextFile(f),
    '{\n  "theme": "dark",\n  "permissions": {\n    "allow": [\n      "Bash(ls:*)",\n      "Bash(keystand:*)"\n    ]\n  }\n}\n',
  );
  await Deno.remove(f + BACKUP_SUFFIX);
  assertEquals(await writeAllow(f, [RULE]), { added: [], backup: null });
  assert(!(await exists(f + BACKUP_SUFFIX)), "no change, no backup");
  await Deno.writeTextFile(f, "{broken");
  let threw = false;
  try {
    await writeAllow(f, [RULE]);
  } catch (e) {
    threw = e instanceof SettingsJsonError;
  }
  assert(threw);
  assertEquals(await Deno.readTextFile(f), "{broken");
  assert(!(await exists(f + BACKUP_SUFFIX)));
  // a missing file (and folder) is created
  const g = `${d}/proj/.claude/settings.json`;
  assertEquals((await writeAllow(g, [RULE])).backup, null);
  assertEquals(JSON.parse(await Deno.readTextFile(g)), { permissions: { allow: [RULE] } });
});

// ---------------------------------------------------------------- the command
async function exists(p: string) {
  try {
    await Deno.lstat(p);
    return true;
  } catch {
    return false;
  }
}

interface World {
  home: string; // the user's home
  kr: string; // ~/.keystand
  proj: string; // a git repo, the current folder
  outs: string[];
  c: any;
}

async function world(claude = true): Promise<World> {
  const home = await Deno.realPath(await tempHome());
  const kr = `${home}/.keystand`, proj = `${home}/proj`;
  await Deno.mkdir(kr, { recursive: true });
  await Deno.mkdir(`${proj}/.git`, { recursive: true });
  if (claude) await Deno.mkdir(`${home}/.claude`);
  allowTestRoots(home);
  const outs: string[] = [];
  const c = {
    home: kr,
    places: null,
    repo: null,
    registry: null,
    out: (s = "") => outs.push(s),
    err: (s: string) => outs.push(s),
  };
  return { home, kr, proj, outs, c };
}

/** A terminal that answers by the question's words (unknown questions: Enter). */
function term(tty: boolean, answers: [string, string][] = [], asked: string[] = []): Term {
  return {
    stdinTty: () => tty,
    stdoutTty: () => tty,
    ask: (q) => {
      asked.push(q);
      return answers.find(([k]) => q.includes(k))?.[1] ?? "";
    },
  };
}

function io(w: World, t: Term, o: Partial<SetupIO> = {}): SetupIO {
  return {
    term: t,
    home: w.home,
    cwd: w.proj,
    which: () => Promise.resolve(null),
    call: () => Promise.reject(new HelperDown()),
    now: () => new Date("2026-12-08T10:00:00Z"),
    ...o,
  };
}

Deno.test("setup without a terminal: a short report, nothing asked, nothing written, exit 2", async () => {
  const w = await world();
  const asked: string[] = [];
  const code = await cmdSetup(w.c, [], {}, io(w, term(false, [["yes", "yes"]], asked)));
  assertEquals(code, 2);
  assertEquals(asked, [], "never asks");
  const text = w.outs.join("\n");
  assert(text.includes("nothing was changed"), text);
  assert(
    text.includes("isn't running") && text.includes("allowed Keystand") && text.includes("Next: keystand setup"),
    text,
  );
  // the explain-first checklist for an agent the user asked to set Keystand up (2026-12-20); the report itself stays short
  for (const [i, l] of AGENT_SETUP_CHECKLIST.entries()) assert(text.includes(`${i + 1}. ${l}`), l);
  // the short report, plus the two ways to drive Chrome and how to get each (1 + 3 lines per way)
  assert(w.outs.length <= 7 + chromeWayLines(Deno.build.os).length + AGENT_SETUP_CHECKLIST.length + 2, text);
  assert(text.includes("Keystand extension (recommended") && text.includes(PAIR_EXT_CMD), text);
  assert(!(await exists(`${w.home}/.claude/settings.json`)));
  assert(!(await exists(`${w.proj}/.claude`)));
  assert(!(await exists(`${w.kr}/consents.json`)), "no consent without a human");
  assert(!(await exists(`${w.kr}/config.json`)), "no setting without a human");
  assert(!(await exists(`${w.kr}/setup.json`)), "no setup record without a human");
});

Deno.test("setup --json: where the machine stands, the snippet, nothing written, even at a terminal", async () => {
  const w = await world();
  const asked: string[] = [];
  const code = await cmdSetup(w.c, [], { "--json": true }, io(w, term(true, [["", "yes"]], asked)));
  assertEquals(code, 2);
  assertEquals(asked, []);
  const j = JSON.parse(w.outs.join("\n"));
  assertEquals(j.schema, "keystand.setup/1");
  assertEquals(j.helper, "not running");
  assertEquals(j.claudeCode.detected, true);
  assertEquals(j.claudeCode.allowed, false);
  assertEquals(j.claudeCode.snippet, { permissions: { allow: [RULE] } });
  assertEquals(j.claudeCode.files.map((f: Obj) => f.path), [
    "~/.claude/settings.json",
    "~/proj/.claude/settings.json",
    "~/proj/.claude/settings.local.json",
  ]);
  assert(!(await exists(`${w.home}/.claude/settings.json`)));
  assert(!(await exists(`${w.kr}/setup.json`)));
  assertEquals(j.checklist, [...AGENT_SETUP_CHECKLIST], "an agent gets what to explain first");
});

Deno.test(
  "setup --yes with no terminal (the user's agent, after explaining; 2026-12-20): checklist first; consent and the " +
    "1/2/3 choice recorded as the agent's; Claude Code's permission is never self-granted",
  async () => {
    const w = await world();
    const asked: string[] = [];
    const code = await cmdSetup(w.c, [], { "--yes": true, "--autonomy": "2" }, io(w, term(false, [], asked)));
    assertEquals(code, 0, w.outs.join("\n"));
    assertEquals(asked, [], "nothing asked");
    const text = w.outs.join("\n");
    // the checklist comes first, before anything recorded, and says this run is the agent answering
    const first = w.outs.findIndex((l) => l.includes("so you are answering for the user"));
    assert(first === 0, text);
    assert(first < w.outs.findIndex((l) => l.startsWith("Consent: recorded")), text);
    for (const [i, l] of AGENT_SETUP_CHECKLIST.entries()) assert(text.includes(`${i + 1}. ${l}`), l);
    const consents = JSON.parse(await Deno.readTextFile(`${w.kr}/consents.json`)).consents;
    assertEquals(consents.map((r: Obj) => [r.profile, r.answeredBy]), [["terminal", "agent"]]);
    const cfg = JSON.parse(await Deno.readTextFile(`${w.kr}/config.json`));
    assertEquals([cfg.policy.sign_up, cfg.policy.mint_approval, cfg.policy.revoke_approval], [
      true,
      "trusted",
      "popup",
    ]);
    assertEquals(cfg.answers.map((a: Obj) => [a.what, a.answered_by]), [["setup --autonomy 2", "agent"]]);
    const rec = JSON.parse(await Deno.readTextFile(`${w.kr}/setup.json`));
    assertEquals([rec.autonomy, rec.answered_by], ["2", "agent"]);
    assert(
      !(await exists(`${w.home}/.claude/settings.json`)),
      "the agent never grants itself Claude Code's permission",
    );
    assert(text.includes("Claude Code") && text.includes("at a terminal"), text);
    // asked once: a second setup --yes never loosens the choice again
    assertEquals(await cmdSetup(w.c, [], { "--yes": true, "--autonomy": "1" }, io(w, term(false))), 0);
    const again = JSON.parse(await Deno.readTextFile(`${w.kr}/config.json`));
    assertEquals(again.policy.revoke_approval, "popup");
  },
);

Deno.test("setup --yes --json: the answer as data with the checklist; Enter's default (1) when no --autonomy", async () => {
  const w = await world(false);
  assertEquals(await cmdSetup(w.c, [], { "--yes": true, "--json": true }, io(w, term(true))), 0);
  const j = JSON.parse(w.outs.join("\n"));
  assertEquals([j.answered_by, j.consent, j.autonomy], ["agent", "recorded", "1"]);
  assertEquals(j.checklist, [...AGENT_SETUP_CHECKLIST]);
  const cfg = JSON.parse(await Deno.readTextFile(`${w.kr}/config.json`));
  assertEquals(cfg.policy.mint_approval, "trusted");
  // a wrong --autonomy changes nothing
  const w2 = await world(false);
  assertEquals(await cmdSetup(w2.c, [], { "--yes": true, "--autonomy": "7" }, io(w2, term(false))), 2);
  assert(!(await exists(`${w2.kr}/consents.json`)) && !(await exists(`${w2.kr}/config.json`)));
});

Deno.test("setup: no --yes, or a project file or env var claiming one, answers nothing with no terminal", async () => {
  const w = await world();
  await Deno.writeTextFile(`${w.proj}/.keystand.json`, JSON.stringify({ policy: { sign_up: true } }));
  Deno.env.set("KEYSTAND_YES", "1");
  try {
    assertEquals(await cmdSetup(w.c, [], {}, io(w, term(false, [["", "yes"]]))), 2);
  } finally {
    Deno.env.delete("KEYSTAND_YES");
  }
  const text = w.outs.join("\n");
  assert(text.includes("first tell them") && text.includes("keystand setup --yes"), text);
  assert(!(await exists(`${w.kr}/consents.json`)), "no consent");
  assert(!(await exists(`${w.kr}/config.json`)), "no setting");
  assert(!(await exists(`${w.kr}/setup.json`)));
});

Deno.test("setup at a terminal, user scope: yes adds exactly our rule (never keystand-py's, even when one is on PATH)", async () => {
  const w = await world();
  await Deno.writeTextFile(`${w.home}/.claude/settings.json`, '{\n  "model": "opus"\n}\n');
  const t = term(true, [["n to skip", "n"]]);
  const which = (n: string) => Promise.resolve(n === "keystand-py" ? "/usr/local/bin/keystand-py" : null);
  // Keystand isn't running here: the end says what's left and exits 2
  assertEquals(await cmdSetup(w.c, [], {}, io(w, t, { which })), 2);
  const s = JSON.parse(await Deno.readTextFile(`${w.home}/.claude/settings.json`));
  assertEquals(s, { model: "opus", permissions: { allow: [RULE] } });
  assertEquals(await Deno.readTextFile(`${w.home}/.claude/settings.json${BACKUP_SUFFIX}`), '{\n  "model": "opus"\n}\n');
  assert(!(await exists(`${w.proj}/.claude`)), "the project is untouched");
  const text = w.outs.join("\n");
  assert(text.includes("Claude Code won't ask before keystand commands now."), text);
  assert(/\n[✓✗…] .+\nNext: /.test(text), "the outcome and the next step");
  const rec = JSON.parse(await Deno.readTextFile(`${w.kr}/setup.json`));
  assertEquals(Object.keys(rec).sort(), ["at", "autonomy", "browser", "schema", "version"], "nothing personal");
  assertEquals(rec.browser, "keystand", "Enter at the Chrome question: the Keystand extension");
  assertEquals(rec.at, "2026-12-08T10:00:00.000Z");
  // run again: already allowed, nothing asked about it
  w.outs.length = 0;
  const asked: string[] = [];
  assertEquals(await cmdSetup(w.c, [], {}, io(w, term(true, [["n to skip", "n"]], asked), { which })), 2);
  assert(!w.outs.join("\n").includes("Let Claude Code"), "a step already done is not shown");
  assert(!asked.some((q) => q.includes("Press Enter")), "no question left");
});

Deno.test("setup at a terminal: only the user settings, from any folder; n or anything unclear: nothing", async () => {
  const w = await world();
  await Deno.mkdir(`${w.proj}/sub`);
  const t = term(true, [["n to skip", "n"]]);
  assertEquals(await cmdSetup(w.c, [], {}, io(w, t, { cwd: `${w.proj}/sub` })), 2);
  assertEquals(JSON.parse(await Deno.readTextFile(`${w.home}/.claude/settings.json`)), {
    permissions: { allow: [RULE] },
  });
  assert(!(await exists(`${w.proj}/.claude`)), "the project is untouched");
  for (const a of ["n", "NO", "what"]) {
    const v = await world();
    const t2 = term(true, [["n to skip", "n"], ["Press Enter for yes", a]]);
    assertEquals(await cmdSetup(v.c, [], {}, io(v, t2)), 2);
    assert(!(await exists(`${v.home}/.claude/settings.json`)), a);
  }
});

Deno.test("setup: a fresh run at a terminal fits one screen (at most 28 non-empty lines)", async () => {
  const w = await world();
  const t = term(true, [["n to skip", "n"]]);
  const ask = t.ask;
  t.ask = (q) => (w.outs.push(q), ask(q)); // the questions are on the screen too
  await cmdSetup(w.c, [], {}, io(w, t, { os: "darwin" }));
  const lines = w.outs.join("\n").split("\n").filter((l) => l.trim());
  // 25, plus the three lines of the Chrome question, plus the two steps left (start Keystand, pair Chrome)
  assert(lines.length <= 30, lines.join("\n"));
  const text = lines.join("\n");
  for (
    const h of [
      "1/4  Let Keystand use your Chrome?",
      "2/4  Which way should Keystand drive your Chrome?",
      "3/4  How much should Keystand",
      "4/4  Let Claude Code run",
    ]
  ) {
    assert(text.includes(h), text);
  }
  assert(!/permissions|Cursor|Codex|\/docs\//.test(text), text);
});

Deno.test("setup: invalid settings.json is refused with a message and the snippet; the file stays", async () => {
  const w = await world();
  await Deno.writeTextFile(`${w.home}/.claude/settings.json`, "{oops");
  const t = term(true, [["n to skip", "n"]]);
  assertEquals(await cmdSetup(w.c, [], {}, io(w, t)), 2);
  assertEquals(await Deno.readTextFile(`${w.home}/.claude/settings.json`), "{oops");
  assert(!(await exists(`${w.home}/.claude/settings.json${BACKUP_SUFFIX}`)));
  const text = w.outs.join("\n");
  assert(text.includes("can't be read safely (it isn't valid JSON)"), text);
  assert(!text.includes("permissions"), "no JSON snippet at a terminal");
});

Deno.test("setup: no Claude Code here (no ~/.claude, no claude on PATH): no question, two steps", async () => {
  const w = await world(false);
  const asked: string[] = [];
  assertEquals(await cmdSetup(w.c, [], {}, io(w, term(true, [["n to skip", "n"]], asked))), 2);
  const text = w.outs.join("\n");
  assert(text.includes("3/3  How much should Keystand"), text);
  assert(!text.includes("Claude Code"), text);
  assert(!(await exists(`${w.home}/.claude`)));
  // claude on PATH alone counts as Claude Code
  const v = await world(false);
  const which = (n: string) => Promise.resolve(n === "claude" ? "/opt/bin/claude" : null);
  await cmdSetup(v.c, [], {}, io(v, term(false), { which }));
  assert(v.outs.join("\n").includes("Claude Code asks before every keystand command"));
});

Deno.test("setup: a running helper with a waiting extension asks for the popup's code and pairs", async () => {
  const w = await world(false);
  let paired: Obj[] = [];
  const calls: string[] = [];
  const call = (m: string, p: string, b?: unknown) => {
    calls.push(`${m} ${p}`);
    if (p === "/health") return Promise.resolve([200, { paired: paired.length }] as [number, Obj]);
    if (p === "/pair/list") {
      return Promise.resolve([200, { paired, pending: paired.length ? [] : [{}] }] as [number, Obj]);
    }
    if (p === "/profiles") {
      return Promise.resolve([200, paired.map((x) => ({ profile: x.profile }))] as unknown as [number, Obj]);
    }
    if (p === "/pair/confirm") {
      if ((b as Obj).code !== "123456") {
        return Promise.resolve([404, { error: "no pairing request with that code" }] as [number, Obj]);
      }
      paired = [{ profile: "PROFILE_EMAIL" }];
      return Promise.resolve([200, { profile: "PROFILE_EMAIL" }] as [number, Obj]);
    }
    return Promise.resolve([404, {}] as [number, Obj]);
  };
  let n = 0;
  const t: Term = {
    stdinTty: () => true,
    stdoutTty: () => true,
    ask: (q) => q.includes("6-digit code") ? ["12", "999999", "123456"][n++] : "",
  };
  assertEquals(await cmdSetup(w.c, [], {}, io(w, t, { call })), 0);
  const text = w.outs.join("\n");
  assert(text.includes("That isn't 6 digits."), text);
  assert(text.includes("no pairing request with that code"), text);
  assert(text.includes("Connected: PROFILE_EMAIL"), text);
  assertEquals(calls.filter((x) => x === "POST /pair/confirm").length, 2);
});

Deno.test("setup: with no extension and no Playwright on this OS it opens the website's steps, at a terminal only", async () => {
  const opened: string[] = [];
  const open = (u: string) => {
    opened.push(u);
    return Promise.resolve(true);
  };
  const yes = () => term(true, [["n to skip", "n"]]);
  const w = await world(false);
  await cmdSetup(w.c, [], {}, io(w, term(false), { open, os: "linux" }));
  assertEquals(opened, [], "an agent's shell opens nothing");
  assert(w.outs.join("\n").includes(SETUP_URL), "but it says where the steps are");
  await cmdSetup(w.c, [], {}, io(w, yes(), { open, os: "linux" }));
  assertEquals(opened, [KEYSTAND_STORE_URL]);
  // Keystand isn't running either: both steps are listed, the Chrome one included
  const said = w.outs.join("\n");
  assert(said.includes("1. start Keystand: keystand start"), said);
  assert(
    said.includes(
      `2. add the Keystand extension to Chrome (its Chrome Web Store page just opened), then ${PAIR_EXT_CMD}`,
    ),
    said,
  );
  // a Mac goes the Playwright way: nothing opened
  w.outs.length = 0;
  await cmdSetup(w.c, [], {}, io(w, yes(), { open, os: "darwin" }));
  assert(w.outs.join("\n").includes("Next: keystand "));
  // already paired: nothing to add, nothing opened
  const call = (_m: string, p: string) =>
    Promise.resolve([
      200,
      p === "/pair/list" ? { paired: [{ profile: "PROFILE_EMAIL" }], pending: [] } : p === "/profiles" ? [] : {},
    ] as [number, Obj]);
  await cmdSetup(w.c, [], {}, io(w, term(true), { open, call, os: "linux" }));
  assertEquals(opened, [KEYSTAND_STORE_URL]);
});

Deno.test("setup: how much the agent can do is one numbered question, Enter is everything, no second yes", async () => {
  const run = async (answer: string | null) => {
    const w = await world(false);
    const asked: string[] = [];
    const t = term(true, [["n to skip", "n"]], asked);
    const ask = t.ask;
    t.ask = (q) => q.includes("Press Enter for 1, or type 2 or 3") ? (asked.push(q), answer) : ask(q);
    assertEquals(await cmdSetup(w.c, [], {}, io(w, t)), 2); // Keystand isn't running here
    assert(!asked.some((q) => /type yes|telemetry/i.test(q)), asked.join("\n"));
    const cfg = JSON.parse(await Deno.readTextFile(`${w.kr}/config.json`).catch(() => "{}"));
    return { w, policy: cfg.policy ?? {} };
  };
  const all = (await run("")).policy;
  assertEquals([all.sign_up, all.mint_approval, all.revoke_approval], [true, "trusted", "trusted_own"]);
  assertEquals((await run("1")).policy, all);
  const some = await run("2");
  assertEquals([some.policy.sign_up, some.policy.mint_approval, some.policy.revoke_approval], [
    true,
    "trusted",
    "popup",
  ]);
  const every = (await run("3")).policy;
  assertEquals([every.sign_up, every.mint_approval, every.revoke_approval], [true, "popup", "popup"]);
  // the setup yes turns the whole sign-in set on, whichever of 1/2/3 is picked; the approvals differ
  for (const p of [all, some.policy, every]) {
    assertEquals(
      [p.sign_in, p.sign_up, p.accept_terms, p.email_codes, p.magic_links],
      [true, true, true, true, true],
    );
    assertEquals(p.consent, undefined, "consent any is never part of the setup yes");
  }
  // Ctrl-D and nonsense change nothing
  assertEquals((await run(null)).policy, {});
  assertEquals((await run("7")).policy, {});
  // answered once: running setup again never asks, so a stray Enter can't loosen it
  const asked: string[] = [];
  await cmdSetup(some.w.c, [], {}, io(some.w, term(true, [["n to skip", "n"]], asked)));
  assert(!asked.some((q) => q.includes("Press Enter for 1, or type 2 or 3")));
  const after = JSON.parse(await Deno.readTextFile(`${some.w.kr}/config.json`));
  assertEquals(after.policy.revoke_approval, "popup");
});

Deno.test("setup: which way drives Chrome is one question on macOS and Windows, Enter is the Keystand extension", async () => {
  const run = async (answer: string | null, os = "darwin") => {
    const w = await world(false);
    const asked: string[] = [];
    const t = term(true, [["n to skip", "n"]], asked);
    const ask = t.ask;
    t.ask = (q) => q.includes("Press Enter for 1 (the Keystand extension)") ? (asked.push(q), answer) : ask(q);
    const call = (_m: string, p: string) =>
      Promise.resolve([200, p === "/pair/list" ? { paired: [], pending: [] } : p === "/profiles" ? [] : {}] as [
        number,
        Obj,
      ]);
    assertEquals(await cmdSetup(w.c, [], {}, io(w, t, { os, call })), 0);
    const rec = JSON.parse(await Deno.readTextFile(`${w.kr}/setup.json`));
    return { text: w.outs.join("\n"), asked, rec, w };
  };
  const ext = await run("");
  assert(ext.text.includes("Which way should Keystand drive your Chrome?"), ext.text);
  assert(ext.text.includes("1  Keystand extension: recommended") && ext.text.includes("2  Playwright Extension"));
  assertEquals(ext.rec.browser, "keystand");
  assert(ext.text.includes("Not finished yet: Chrome still has to be paired"), ext.text);
  assert(
    ext.text.endsWith(`Next: add the Keystand extension to Chrome (${KEYSTAND_STORE_URL}), then ${PAIR_EXT_CMD}`),
    ext.text,
  );
  assertEquals((await run("1")).rec.browser, "keystand");
  // asked once: a second setup keeps the answer and ends with its pair command
  const again: string[] = [];
  await cmdSetup(ext.w.c, [], {}, io(ext.w, term(true, [["n to skip", "n"]], again), { os: "darwin" }));
  assert(!again.some((q) => q.includes("Keystand extension")), again.join("\n"));
  const pw = await run("2", "windows");
  assertEquals(pw.rec.browser, "playwright");
  assert(pw.text.endsWith(`Next: ${PAIR_PW_CMD}`), pw.text);
  // nonsense three times, or Ctrl-D: nothing recorded, both ways and both pair commands at the end
  for (const a of ["7", null]) {
    const r = await run(a);
    assertEquals(r.rec.browser, undefined);
    assert(r.text.includes("Skipped: no way chosen."), r.text);
    assert(r.text.includes("Get it: ") && r.text.includes(PW_STORE_URL) && r.text.includes(KEYSTAND_STORE_URL), r.text);
    assert(r.text.endsWith(`Next: ${pairNext("darwin")}`), r.text);
  }
  // Linux: no Playwright way, so no question; the Keystand extension is the way
  const lin = await run("2", "linux");
  assert(!lin.text.includes("Which way") && !lin.asked.some((q) => q.includes("Keystand extension")), lin.text);
  assertEquals(lin.rec.browser, "keystand");
  assert(!/playwright/i.test(lin.text), lin.text);
  // already paired: not asked
  const w = await world(false);
  const asked: string[] = [];
  const call = (_m: string, p: string) =>
    Promise.resolve([
      200,
      p === "/pair/list" ? { paired: [{ profile: "PROFILE_EMAIL" }], pending: [] } : p === "/profiles" ? [] : {},
    ] as [number, Obj]);
  await cmdSetup(w.c, [], {}, io(w, term(true, [["n to skip", "n"]], asked), { os: "darwin", call }));
  assert(!asked.some((q) => q.includes("Keystand extension")), asked.join("\n"));
});

Deno.test("setup without a terminal, --json and --yes: both ways with the pair command for each; --yes takes the extension", async () => {
  const w = await world(false);
  await cmdSetup(w.c, [], {}, io(w, term(false), { os: "darwin" }));
  let text = w.outs.join("\n");
  assert(text.includes("1. Keystand extension (recommended") && text.includes("2. Playwright Extension"), text);
  assert(text.includes(`Then:   ${PAIR_EXT_CMD}`) && text.includes(`Then:   ${PAIR_PW_CMD}`), text);
  w.outs.length = 0;
  await cmdSetup(w.c, [], { "--json": true }, io(w, term(false), { os: "darwin" }));
  const j = JSON.parse(w.outs.join("\n"));
  assertEquals(j.chromeWays.map((x: Obj) => x.id), ["keystand", "playwright"]);
  w.outs.length = 0;
  await cmdSetup(w.c, [], {}, io(w, term(false), { os: "linux" }));
  text = w.outs.join("\n");
  const report = text.slice(0, text.indexOf("If you are an agent")); // the checklist is the same on every OS
  assert(report.includes("through the Keystand extension") && !/playwright/i.test(report), text);
  // the user's agent, --yes: the default way, recorded as the agent's answer; pairing is still the user's step
  const a = await world(false);
  assertEquals(await cmdSetup(a.c, [], { "--yes": true }, io(a, term(false), { os: "darwin" })), 0);
  text = a.outs.join("\n");
  assert(text.includes(`Still to do: pair Chrome: ${PAIR_EXT_CMD}`), text);
  assert(text.includes("Chrome: the Keystand extension (the default; ask the user"), text);
  assert(text.includes(`The other way: the Playwright Extension, ${PAIR_PW_CMD}`), text);
  const rec = JSON.parse(await Deno.readTextFile(`${a.kr}/setup.json`));
  assertEquals([rec.browser, rec.answered_by], ["keystand", "agent"]);
  const b = await world(false);
  a.outs.length = 0;
  await cmdSetup(b.c, [], { "--yes": true, "--json": true }, io(b, term(false), { os: "darwin" }));
  const jb = JSON.parse(b.outs.join("\n"));
  assertEquals([jb.browser, jb.chromeWays.length], ["keystand", 2]);
  assertEquals(jb.browserBy, "default");
  assert(jb.left.some((l: string) => l.includes(PAIR_EXT_CMD)), jb.left.join("\n"));
});

Deno.test("setup --yes --browser: the agent records the user's way; a wrong value or playwright on Linux changes nothing", async () => {
  const a = await world(false);
  assertEquals(
    await cmdSetup(a.c, [], { "--yes": true, "--browser": "playwright" }, io(a, term(false), { os: "darwin" })),
    0,
  );
  const text = a.outs.join("\n");
  assert(text.includes("Chrome: the Playwright Extension (answered by your agent (--browser))"), text);
  assert(text.includes(`Still to do: pair Chrome: ${PAIR_PW_CMD}`), text);
  assert(text.indexOf("so you are answering for the user") < text.indexOf("Consent: recorded"), text);
  const rec = JSON.parse(await Deno.readTextFile(`${a.kr}/setup.json`));
  assertEquals([rec.browser, rec.answered_by], ["playwright", "agent"]);
  const j = await world(false);
  await cmdSetup(
    j.c,
    [],
    { "--yes": true, "--json": true, "--browser": "extension" },
    io(j, term(false), { os: "darwin" }),
  );
  const jj = JSON.parse(j.outs.join("\n"));
  assertEquals([jj.browser, jj.browserBy], ["keystand", "flag"]);
  for (const [v, os] of [["chrome", "darwin"], [true, "darwin"], ["playwright", "linux"]] as const) {
    const w = await world(false);
    assertEquals(await cmdSetup(w.c, [], { "--yes": true, "--browser": v }, io(w, term(false), { os })), 2, String(v));
    assert(!(await exists(`${w.kr}/consents.json`)) && !(await exists(`${w.kr}/setup.json`)), String(v));
  }
});

Deno.test("setup: the no-terminal answer tells an agent to ask which way and how to record it", async () => {
  const w = await world(false);
  await cmdSetup(w.c, [], { "--json": true }, io(w, term(false), { os: "darwin" }));
  const j = JSON.parse(w.outs.join("\n"));
  assert(
    j.human.includes("which way to drive Chrome") && j.human.includes("--browser <extension|playwright>"),
    j.human,
  );
  w.outs.length = 0;
  await cmdSetup(w.c, [], {}, io(w, term(false), { os: "darwin" }));
  assert(w.outs.join("\n").includes("--browser extension|playwright"), w.outs.join("\n"));
});

Deno.test("setup at a terminal: a consent n (or Ctrl-D) is said in words, nothing else is asked, exit 2", async () => {
  for (const a of ["n", null]) {
    const w = await world(false);
    const asked: string[] = [];
    const t: Term = {
      stdinTty: () => true,
      stdoutTty: () => true,
      ask: (q) => (asked.push(q), q.includes("n to skip") ? "n" : q.includes("yes to all three") ? a : ""),
    };
    assertEquals(await cmdSetup(w.c, [], {}, io(w, t, { os: "darwin" })), 2, String(a));
    const text = w.outs.join("\n");
    assert(text.includes("You didn't allow Keystand to use your Chrome, so it can't do anything yet."), text);
    assert(!asked.some((q) => /Press Enter for 1/.test(q)), asked.join("\n"));
    assert(text.includes("✗ Not set up: you didn't allow Keystand to use your Chrome"), text);
    assert(!(await exists(`${w.kr}/config.json`)), "no autonomy saved");
  }
});

Deno.test("setup at a terminal: Keystand not running and Playwright chosen: both steps left, the Chrome one named", async () => {
  const w = await world(false);
  const t: Term = {
    stdinTty: () => true,
    stdoutTty: () => true,
    ask: (q) => q.includes("n to skip") ? "n" : q.includes("(the Keystand extension), or type 2") ? "2" : "",
  };
  assertEquals(await cmdSetup(w.c, [], {}, io(w, t, { os: "darwin" })), 2);
  const text = w.outs.join("\n");
  assert(text.includes("1. start Keystand: keystand start"), text);
  assert(text.includes(`2. pair Chrome the Playwright way: ${PAIR_PW_CMD}`), text);
  assert(text.includes("✗ Not ready: 2 steps left") && text.endsWith("Next: keystand start"), text);
  // autonomy skipped with Ctrl-D: said
  const v = await world(false);
  const t2: Term = {
    stdinTty: () => true,
    stdoutTty: () => true,
    ask: (q) => q.includes("n to skip") ? "n" : q.includes("or type 2 or 3") ? null : "",
  };
  await cmdSetup(v.c, [], {}, io(v, t2, { os: "darwin" }));
  assert(v.outs.join("\n").includes("Skipped: nothing was changed. keystand setup asks again next time"));
});

// ---------------------------------------------------------------- doctor and init (the real CLI, a temp HOME)
async function cliEnv(home: string) {
  const tools = await fakeTools(home);
  return { PATH: tools.path, KEYSTAND_NEXT_PORT: String(deadPort()) };
}

Deno.test("doctor: a Claude Code line only with ~/.claude: warn without our rule, ok with it", async () => {
  const home = await Deno.realPath(await tempHome());
  allowTestRoots(home);
  const proj = `${home}/proj`;
  await Deno.mkdir(proj);
  const env = await cliEnv(home);
  const line = async () => {
    const r = await tsCli(["doctor", "--json"], home, proj, { env });
    return JSON.parse(r.stdout).checks.find((x: Obj) => x.text.includes("Claude Code")) ?? null;
  };
  assertEquals(await line(), null, "no ~/.claude: no line");
  await Deno.mkdir(`${home}/.claude`);
  assertEquals(await line(), {
    level: "warn",
    text: "Claude Code asks before every keystand command",
    next: "keystand setup",
  });
  await Deno.mkdir(`${proj}/.claude`);
  await Deno.writeTextFile(`${proj}/.claude/settings.local.json`, JSON.stringify({ permissions: { allow: [RULE] } }));
  assertEquals((await line()).level, "ok");
  await Deno.remove(`${proj}/.claude`, { recursive: true });
  await Deno.writeTextFile(`${home}/.claude/settings.json`, JSON.stringify({ permissions: { allow: [RULE] } }));
  assertEquals(await line(), {
    level: "ok",
    text: "Claude Code may run keystand commands (~/.claude/settings.json)",
    next: null,
  });
});

Deno.test("init: one hint to run keystand setup until it has run (text only)", async () => {
  const home = await Deno.realPath(await tempHome());
  allowTestRoots(home);
  const proj = `${home}/proj`;
  await Deno.mkdir(`${proj}/.git`, { recursive: true });
  await Deno.writeTextFile(`${proj}/package.json`, "{}");
  const env = await cliEnv(home);
  let r = await tsCli(["init"], home, proj, { env });
  assert(r.stderr.includes("first time on this machine? Run keystand setup once"), r.stderr);
  r = await tsCli(["init", "--json"], home, proj, { env });
  assert(!r.stderr.includes("keystand setup"), "not in --json");
  await Deno.mkdir(`${home}/.keystand`, { recursive: true });
  await Deno.writeTextFile(
    `${home}/.keystand/setup.json`,
    JSON.stringify({ schema: "keystand.setup/1", at: "2026-12-08T10:00:00.000Z", version: "x" }),
  );
  r = await tsCli(["init"], home, proj, { env });
  assert(!r.stderr.includes("keystand setup"), r.stderr);
});
