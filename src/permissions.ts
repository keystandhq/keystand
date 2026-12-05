// The one source of the permissions baked into compiled binaries (tools/compile.ts reads this;
// `keyrack-next permissions` prints what was baked). docs/keyrack-v2-plan.md §0 explains why file access
// can't be narrowed to ~/.keyrack at build time and what guards it instead (src/core/fs.ts).

export interface Profile {
  name: string;
  why: string;
  flags: string[];
}

/** Phase 1 (`keyrack-next`): recipe lint/convert/show/list/import, ledger list, licenses. No network, no subprocesses. */
export const PHASE1: Profile = {
  name: "phase1",
  why: "read ~/.keyrack (ledger, your recipes) and the files you name; write only under the current folder " +
    "(recipe convert/import --out); no network, no subprocesses, no system info",
  flags: [
    "--no-prompt",
    "--allow-read", // unscoped: Deno can't bake $HOME; every read goes through src/core/fs.ts's allowlist
    "--allow-write=.", // the current folder only, resolved when the binary starts
    "--allow-env=HOME,NO_COLOR,KEYRACK_*,KEYGAL_*",
  ],
};

/** Hosts a check/api-mint call may reach (Phase 2+; listed here so the plan and the build agree). */
export const FEED_HOST = "indraneelk.github.io";
export const HELPER = "127.0.0.1:8799"; // the Python helper
export const NEXT_PORT = 8798; // keyrack-next's helper (Phase 2-4: runs next to the Python one)
export const HELPER_NEXT = `127.0.0.1:${NEXT_PORT}`;
/** The host of every first-party recipe's check.url (tests/deno/helper_test.ts fails when recipes/ drifts). A
 * recipe whose check host isn't here is checked by the extension (a `check` job), never by the helper. */
export const CHECK_HOSTS: readonly string[] = [
  "agents.lumalabs.ai",
  "api.anthropic.com",
  "api.cloudflare.com",
  "api.cohere.com",
  "api.deepgram.com",
  "api.deepseek.com",
  "api.elevenlabs.io",
  "api.exa.ai",
  "api.firecrawl.dev",
  "api.fireworks.ai",
  "api.groq.com",
  "api.mistral.ai",
  "api.openai.com",
  "api.replicate.com",
  "api.resend.com",
  "api.supabase.com",
  "api.tavily.com",
  "api.together.xyz",
  "api.virlo.ai",
  "api.z.ai",
  "huggingface.co",
  "openrouter.ai",
];
const ENV = "--allow-env=HOME,USER,LOGNAME,LANG,LC_ALL,TMPDIR,PATH,NO_COLOR,KEYRACK_*,KEYGAL_*";
export const API_MINT_HOSTS = ["api.cloudflare.com"];
export const STORE_CLIS = [
  "security",
  "secret-tool",
  "op",
  "bw",
  "pass",
  "gh",
  "vercel",
  "fly",
  "flyctl",
  "wrangler",
  "doppler",
  "infisical",
  "vault",
  "bao",
  "aws",
  "gcloud",
  "az",
  "supabase",
  "firebase",
  "railway",
  "netlify",
  "git",
];

/** Phase 2 CLI (`keyrack-next`, run in a project): talks to its helper on 127.0.0.1:8798; runs `security` /
 * `secret-tool` only for the dry-run's recovery-store readiness and `git` for the project root. */
export const PHASE2_CLI: Profile = {
  name: "phase2-cli",
  why: "read ~/.keyrack (ledger, recipes, your CLI token) and the files you name; write only under the current " +
    `folder; network only to the keyrack-next helper (${HELPER_NEXT}); run only security, secret-tool, git`,
  flags: [
    "--no-prompt",
    "--allow-read",
    "--allow-write=.",
    `--allow-net=${HELPER_NEXT}`,
    "--allow-run=security,secret-tool,git",
    ENV,
  ],
};

/** Phase 2 helper (`keyrack-next-helper serve`, started in $HOME so `.keyrack` is ~/.keyrack; it refuses to start
 * anywhere else). Network: its own port, the feed host, the recipes' check hosts. Runs only the recovery stores. */
export const PHASE2_HELPER: Profile = {
  name: "phase2-helper",
  why: `serve ${HELPER_NEXT}; read ~/.keyrack; write only ~/.keyrack and ~/.keygal; network: the signed feed and the ` +
    "recipes' check endpoints; run only security and secret-tool (check reads the recovery store)",
  flags: [
    "--no-prompt",
    "--allow-read",
    "--allow-write=.keyrack,.keygal",
    `--allow-net=${HELPER_NEXT},${FEED_HOST},${CHECK_HOSTS.join(",")}`,
    "--allow-run=security,secret-tool",
    ENV,
  ],
};

export const PROFILES: Record<string, Profile> = {
  phase1: PHASE1,
  "phase2-cli": PHASE2_CLI,
  "phase2-helper": PHASE2_HELPER,
};
