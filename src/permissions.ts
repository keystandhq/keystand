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
export const HELPER = "127.0.0.1:8799";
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

export const PROFILES: Record<string, Profile> = { phase1: PHASE1 };
