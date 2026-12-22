// `keystand about [--json]` (keystand.about/1): what an agent needs to know first, with no helper, no browser and no
// files read. Where to start, what each exit code means, the commands by purpose, and the schemas answers carry.
// The long form is `keystand skill-md`; every command's details are in `keystand help`.
import { dumps } from "../core/pyjson.ts";

export const SCHEMA = "keystand.about/1";

/** The first lines of the bare `keystand` usage (agents read those first). */
export const START_HERE = [
  "new here? `keystand about` is the short start (agents: `keystand about --json`); `keystand help <command>` has the details.",
  "need an API and don't know which? `keystand search <what it should do>`.",
  "before several keys, run `keystand plan <sites or VARs> --json`: it lists what needs the human first.",
];

const COMMANDS: Record<string, string[]> = {
  "start here": ["about", "skill-md", "plan", "doctor", "tour"],
  "find an API": ["search <what it should do> --json"],
  "get a key": ["get <site>", "get", "get <site> --dry-run", "add <site> --browser"],
  "track and clean up": ["list", "check", "rotate <id> --dry-run", "revoke <id> --dry-run", "sync"],
  "see what a site can do": ["info <site>", "sites --json", "plan --all --json"],
  "teach a new site": ["learn start <site>", "session start <site>", "recipe test <site>"],
  "setup and approvals": ["setup", "settings --json", "profiles --json", "pair"],
};

export function about(version: string, engine: number): Record<string, unknown> {
  return {
    schema: SCHEMA,
    name: "keystand",
    version,
    engine,
    summary: "Gets an API key from the user's logged-in Chrome in one command and puts it where the app reads it. " +
      "The agent never sees the key.",
    start_here: [
      "keystand about --json   (this)",
      "keystand skill-md       (rules and commands for agents)",
      "keystand search <what> --json   (when you need an API and don't know which)",
      "keystand plan <sites or VARs> --json   (before a batch: what is ready, what the human does first; read-only)",
      "keystand get <site> --dry-run --json   (one site: what would happen)",
      "keystand get <site> --json",
    ],
    human_only: [
      "passwords, phone/SMS codes, authenticator codes, passkeys",
      "CAPTCHAs",
      "payment details and paid plans",
      "loosening any setting (a person at a terminal typing yes)",
      "choosing between several matching keys or accounts",
    ],
    exit_codes: {
      "0": "ok (plan: some sites can start now, listed in startNow; the rest still need the human)",
      "1": "error",
      "2": "the human has something to do (needs_human)",
      "3": "partial delivery",
    },
    results: "Answers are JSON with --json: keystand.result/1, status ok|partial|needs_human|error. Never a key value.",
    commands: COMMANDS,
    schemas: ["keystand.result/1", "keystand.plan/1", "keystand.about/1", "keystand.settings/1", "keystand.search/1"],
    docs:
      "keystand help <command> (details, flags, examples); keystand help --all (every command); keystand skill-md (the agent skill)",
  };
}

export function renderAbout(version: string, engine: number, json: boolean): string {
  const a = about(version, engine) as Record<string, any>;
  if (json) return dumps(a, { indent: 2, ensureAscii: false });
  const L = [`keystand ${version} (engine ${engine}): ${a.summary}`, "", "Start here:"];
  for (const s of a.start_here) L.push(`  ${s}`);
  L.push("", "Only a human does these:");
  for (const s of a.human_only) L.push(`  - ${s}`);
  L.push("", "Exit codes: 0 ok, 1 error, 2 the human has something to do, 3 partial delivery", "", "Commands:");
  for (const [k, v] of Object.entries(COMMANDS)) L.push(`  ${k}: ${v.map((x) => `keystand ${x}`).join(" | ")}`);
  L.push(
    "",
    "Details on any command: keystand help <command>; all of them: keystand help --all. The agent skill: keystand skill-md.",
  );
  return L.join("\n");
}
