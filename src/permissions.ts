// The one source of the permissions baked into compiled binaries (tools/compile.ts reads this;
// `keystand permissions` prints what was baked). docs/keystand-v2-plan.md §0 explains why file access
// can't be narrowed to ~/.keystand at build time and what guards it instead (src/core/fs.ts).

export interface Profile {
  name: string;
  why: string;
  flags: string[];
}

/** Phase 1 (`keystand`): recipe lint/convert/show/list/import, ledger list, licenses. No network, no subprocesses. */
export const PHASE1: Profile = {
  name: "phase1",
  why: "read ~/.keystand (ledger, your recipes) and the files you name; write only under the current folder " +
    "(recipe convert/import --out); no network, no subprocesses, no system info",
  flags: [
    "--no-prompt",
    "--allow-read", // unscoped: Deno can't bake $HOME; every read goes through src/core/fs.ts's allowlist
    "--allow-write=.", // the current folder only, resolved when the binary starts
    "--allow-env=HOME,NO_COLOR,TERM,KEYSTAND_*,KEYRACK_*,KEYGAL_*",
  ],
};

/** Hosts a check/api-mint call may reach (Phase 2+; listed here so the plan and the build agree). */
export const FEED_HOST = "recipes.keystand.dev";
export const NEXT_PORT = 8798; // keystand's helper
export const HELPER_NEXT = `127.0.0.1:${NEXT_PORT}`;
/** Check hosts baked one release AHEAD of their recipe reaching the locked recipes commit, by recipe id. A recipe
 * can only be proven on the published version (CLAUDE.md section 3) if its check host is already in that release, so a
 * host may ride here while its recipe is still on a keystand-recipes branch. tests/deno/helper_test.ts fails once the
 * recipe is in recipes/ (move the host to the plain list) and every host here must also be in CHECK_HOSTS. */
export const CHECK_HOSTS_AHEAD: Readonly<Record<string, string>> = {
  cometapi: "api.cometapi.com", // keystand-recipes fix-handoff-1222 (a0af088)
  courier: "api.courier.com", // keystand-recipes fix-handoff-1222 (a0af088)
  goldrush: "api.covalenthq.com", // keystand-recipes fix-handoff-1222 (a0af088)
  notte: "api.notte.cc", // the 2026-12-22 handoff copy (not on a recipes branch yet)
  nscale: "inference.api.nscale.com", // keystand-recipes fix-handoff-1222 (a0af088)
  databuddy: "api.databuddy.cc", // navigator S5 loop 10 draft (not on a recipes branch yet)
  morph: "api.morphllm.com", // navigator S5 loop 10 draft (not on a recipes branch yet)
  bazaarlink: "api.bazaarlink.ai", // navigator S5 loop 10 draft (not on a recipes branch yet)
  mixlayer: "mixlayer.ai", // navigator S5 loop 10 draft (not on a recipes branch yet)
};

/** The host of every first-party recipe's check.url (tests/deno/helper_test.ts fails when recipes/ drifts), plus
 * CHECK_HOSTS_AHEAD. A recipe whose check host isn't here is checked by the extension (a `check` job), never by the
 * helper. */
export const CHECK_HOSTS: readonly string[] = [
  "api.cometapi.com",
  "api.courier.com",
  "api.covalenthq.com",
  "api.notte.cc",
  "inference.api.nscale.com",
  "api.onkernel.com",
  "tavusapi.com",
  "dovetail.com",
  "api.theirstack.com",
  "api.aiand.com",
  "api.currents.dev",
  "api.shadeform.ai",
  "api.llmgateway.io",
  "api.bitrise.io",
  "api.scrapecreators.com",
  "api.schematichq.com",
  "api.logflare.app",
  "app.glitchtip.com",
  "api.instatus.com",
  "api.prefect.cloud",
  "api.flagsmith.com",
  "api.jup.ag",
  "api.imagerouter.io",
  "api.atlascloud.ai",
  "api.singlestore.com",
  "api.clear.ml",
  "api.intelligence.io.solutions",
  "client.camb.ai",
  "api.agentset.ai",
  "api.qase.io",
  "api.plane.so",
  "api.twelvelabs.io",
  "app.nocodb.com",
  "app.windmill.dev",
  "api.speechify.ai",
  "api.fortytwo.network",
  "api.naga.ac",
  "edgee.io",
  "api.us.nylas.com",
  "api.knock.app",
  "api.rollbar.com",
  "v2-api.scrapegraphai.com",
  "api.anchorbrowser.io",
  "api.blaxel.ai",
  "api.chainstack.com",
  "api.sync.so",
  "api.tally.so",
  "api.ultravox.ai",
  "api.vapi.ai",
  "api.crowdin.com",
  "api.letta.com",
  "api.prisma.io",
  "api.pulumi.com",
  "api.sanity.io",
  "api.wavespeed.ai",
  "statsigapi.net",
  "api.browser-use.com",
  "api.segmind.com",
  "api.supadata.ai",
  "api.lmnr.ai",
  "api.hyperbolic.xyz",
  "api.upstash.com",
  "api.maptiler.com",
  "cloud.langfuse.com",
  "api.emailoctopus.com",
  "api.ngrok.com",
  "api.sambanova.ai",
  "api.cal.com",
  "api.turso.tech",
  "next-api.useplunk.com",
  "api.smallest.ai",
  "api.checklyhq.com",
  "router.requesty.ai",
  "api.steel.dev",
  "api.supermemory.ai",
  "api.agentmail.to",
  "api.spider.cloud",
  "context7.com",
  "api.bfl.ai",
  "asr.api.speechmatics.com",
  "api.cartesia.ai",
  "healthchecks.io", // navigator (S5) site: Healthchecks check host, from its API docs
  "api.openstatus.dev", // navigator (S5) site: loop 2 OpenStatus check host, from its OpenAPI document
  "cap.so", // cap (published 2026-12-27): check host /api/v1/auth/status, from its CLI source
  "app.typebot.com", // navigator (S5) site: loop 6 Typebot check host (/api/v1/workspaces), from its API docs
  "kan.bn", // navigator (S5) site: loop 6 Kan check host (/api/v1/users/me), from its API docs
  "api.fish.audio", // navigator (S5) site: loop 8 Fish Audio check host (/apikey/self), from its API docs
  "global.api.konghq.com", // navigator (S5) site: loop 8 Kong Konnect check host (/v3/users/me), from its API docs
  "app.teable.ai", // navigator (S5) site: loop 9 Teable check host (/api/auth/user), from its API docs
  "app.tolgee.io", // navigator (S5) site: loop 9 Tolgee check host (/v2/user), from its repo's PAT test
  "api.databuddy.cc", // navigator (S5) site: loop 10 databuddy check host, from its API docs
  "api.morphllm.com", // navigator (S5) site: loop 10 morph check host, from its API docs
  "api.bazaarlink.ai", // navigator (S5) site: loop 10 bazaarlink check host, from its API docs
  "mixlayer.ai", // navigator (S5) site: loop 10 mixlayer check host, from its API docs
  "api.novita.ai",
  "agents.lumalabs.ai",
  "uptime.betterstack.com",
  "api.stability.ai",
  "app.daytona.io",
  "api.hyperbrowser.ai",
  "api.cloud.llamaindex.ai",
  "api.xata.tech",
  "tokenharbor.ai",
  "api.getpostman.com",
  "api.honeycomb.io",
  "api.convex.dev",
  "api.anthropic.com",
  "api.apify.com",
  "api.assemblyai.com",
  "api.braintrust.dev",
  "api.moonshot.ai",
  "rest.alpha.fal.ai",
  "api.cerebras.ai",
  "api.clerk.com",
  "api.cloudflare.com",
  "api.cohere.com",
  "api.cursor.com",
  "api.deepgram.com",
  "api.deepinfra.com",
  "api.deepseek.com",
  "api.doppler.com",
  "api.elevenlabs.io",
  "api.exa.ai",
  "api.firecrawl.dev",
  "api.fireworks.ai",
  "api.godaddy.com",
  "api.groq.com",
  "api.linear.app",
  "api.mistral.ai",
  "api.netlify.com",
  "api.parallel.ai",
  "api.orcarouter.ai",
  "apihub.agnes-ai.com",
  "api.llm.kiwi",
  "api.vlm.run",
  "api.mixedbread.com",
  "gen.pollinations.ai",
  "api.upstage.ai",
  "api.friendli.ai",
  "us.posthog.com",
  "api.dev.runwayml.com",
  "api.figma.com",
  "synap402.com",
  "www.comet.com",
  "gnews.io",
  "api.twelvedata.com",
  "api.render.com",
  "api.weatherapi.com",
  "api.workos.com",
  "api.axiom.co",
  "api.baseten.co",
  "api.qdrant.io",
  "cloud.appwrite.io",
  "api.polar.sh",
  "gitlab.com",
  "backend.composio.dev",
  "api.airtable.com",
  "api.trigger.dev",
  "api.e2b.dev",
  "backboard.railway.app",
  "logfire-api.pydantic.dev",
  "api.openai.com",
  "api.pinecone.io",
  "api.replicate.com",
  "api.resend.com",
  "registry.npmjs.org",
  "api.supabase.com",
  "api.tavily.com",
  "api.together.ai",
  "api.vercel.com",
  "api.virlo.ai",
  "api.voyageai.com",
  "api.z.ai",
  "console.neon.tech",
  "console.weaviate.cloud",
  "generativelanguage.googleapis.com",
  "huggingface.co",
  "openrouter.ai",
  "proxy.webshare.io",
  "sentry.io",
  "api.tomorrow.io",
  "api.newrelic.com",
  "api.smith.langchain.com",
];
// DO_NOT_TRACK: read only to turn anonymous telemetry off (docs/telemetry.md)
const ENV =
  "--allow-env=HOME,USER,LOGNAME,LANG,LC_ALL,TMPDIR,PATH,NO_COLOR,TERM,DO_NOT_TRACK,KEYSTAND_*,KEYRACK_*,KEYGAL_*";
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
  "node", // latchkey: runs latchkey's exported runCli with the key on stdin (src/helper/stores/latchkey.ts)
  "onecli",
  "authsome",
  "git",
];
/** `keystand add --from-clipboard` (the CLI only, never the helper): read the clipboard once, then offer to clear it.
 * DISPLAY / WAYLAND_DISPLAY let the Linux tools find the session's clipboard. */
export const CLIPBOARD_CLIS = ["pbpaste", "pbcopy", "wl-paste", "wl-copy", "xclip", "xsel"];
/** `keystand autostart` (the CLI only): the login item's own tool. macOS LaunchAgent, Linux systemd --user; on
 * Windows the Scheduled Task tool is in WINDOWS_RUN. */
export const AUTOSTART_CLIS = ["launchctl", "systemctl"];
const CLIPBOARD_ENV = ["WAYLAND_DISPLAY"]; // DISPLAY and XDG_RUNTIME_DIR are already in STORE_AUTH_ENV

/** Phase 2 CLI (`keystand`, run in a project): talks to its helper on 127.0.0.1:8798; runs `security` /
 * `secret-tool` only for the dry-run's recovery-store readiness and `git` for the project root. */
export const PHASE2_CLI: Profile = {
  name: "phase2-cli",
  why: "read ~/.keystand (ledger, recipes, your CLI token) and the files you name; write only under the current " +
    `folder; network only to the keystand helper (${HELPER_NEXT}); run only security, secret-tool, git`,
  flags: [
    "--no-prompt",
    "--allow-read",
    "--allow-write=.",
    `--allow-net=${HELPER_NEXT}`,
    "--allow-run=security,secret-tool,git",
    ENV,
  ],
};

/** Phase 2 helper (`keystand-helper serve`, started in $HOME so `.keystand` is ~/.keystand; it refuses to start
 * anywhere else). Network: its own port, the feed host, the recipes' check hosts. Runs only the recovery stores. */
export const PHASE2_HELPER: Profile = {
  name: "phase2-helper",
  why:
    `serve ${HELPER_NEXT}; read ~/.keystand; write only ~/.keystand (and an old ~/.keyrack or ~/.keygal); network: the signed feed and the ` +
    "recipes' check endpoints; run only security and secret-tool (check reads the recovery store)",
  flags: [
    "--no-prompt",
    "--allow-read",
    "--allow-write=.keystand,.keyrack,.keygal", // the old names: read and written where a scoped binary finds them
    `--allow-net=${HELPER_NEXT},${FEED_HOST},${CHECK_HOSTS.join(",")}`,
    "--allow-run=security,secret-tool",
    ENV,
  ],
};

/** Every store's auth variables (src/core/stores_table.json): a child CLI may get them, never anything else. */
export const STORE_AUTH_ENV: readonly string[] = [
  "AUTHSOME_BASE_URL",
  "AUTHSOME_HOME",
  "AWS_ACCESS_KEY_ID",
  "AWS_CONFIG_FILE",
  "AWS_DEFAULT_REGION",
  "AWS_PROFILE",
  "AWS_REGION",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "AWS_SHARED_CREDENTIALS_FILE",
  "AZURE_CONFIG_DIR",
  "BAO_ADDR",
  "BAO_TOKEN",
  "BITWARDENCLI_APPDATA_DIR",
  "BW_SESSION",
  "CLOUDFLARE_ACCOUNT_ID",
  "CLOUDFLARE_API_TOKEN",
  "CLOUDSDK_ACTIVE_CONFIG_NAME",
  "CLOUDSDK_CONFIG",
  "CLOUDSDK_CORE_PROJECT",
  "DBUS_SESSION_BUS_ADDRESS",
  "DISPLAY",
  "DOPPLER_CONFIG_DIR",
  "DOPPLER_TOKEN",
  "FIREBASE_TOKEN",
  "FLY_ACCESS_TOKEN",
  "FLY_API_TOKEN",
  "GH_CONFIG_DIR",
  "GH_HOST",
  "GH_TOKEN",
  "GNUPGHOME",
  "GOOGLE_APPLICATION_CREDENTIALS",
  "GPG_AGENT_INFO",
  "INFISICAL_TOKEN",
  "INFISICAL_UNIVERSAL_AUTH_ACCESS_TOKEN",
  "LATCHKEY_DIRECTORY",
  "LATCHKEY_ENCRYPTION_KEY",
  "NETLIFY_AUTH_TOKEN",
  "NETLIFY_SITE_ID",
  "NODE_EXTRA_CA_CERTS",
  "ONECLI_API_HOST",
  "ONECLI_API_KEY",
  "OP_ACCOUNT",
  "OP_BIOMETRIC_UNLOCK_ENABLED",
  "OP_CONFIG_DIR",
  "OP_SERVICE_ACCOUNT_TOKEN",
  "PASSWORD_STORE_DIR",
  "PASSWORD_STORE_GPG_OPTS",
  "RAILWAY_API_TOKEN",
  "RAILWAY_TOKEN",
  "RENDER_API_KEY",
  "SUPABASE_ACCESS_TOKEN",
  "VAULT_ADDR",
  "VAULT_NAMESPACE",
  "VAULT_TOKEN",
  "VERCEL_ORG_ID",
  "VERCEL_PROJECT_ID",
  "VERCEL_TOKEN",
  "XDG_CONFIG_HOME",
  "XDG_RUNTIME_DIR",
];
/** Anonymous usage events (src/core/telemetry_schema.ts HOST; docs/telemetry.md): the CLI only, never the helper. */
export const TELEMETRY_HOST = "telemetry.keystand.dev";
/** Where `keystand update` downloads a release: github.com, and the host its release downloads redirect to
 * (src/core/self_update.ts refuses any other). The helper never contacts them. */
export const RELEASE_HOSTS = ["github.com", "release-assets.githubusercontent.com"];
/** Infisical Cloud, US (the default) and EU (`stores.infisical.domain`), from Infisical's docs. */
export const INFISICAL_CLOUD_HOSTS = ["app.infisical.com", "eu.infisical.com"];
/** REST stores (Infisical Cloud, Render, Netlify, a local dev Vault/OpenBao); self-hosted addresses need a local build. */
export const STORE_REST_HOSTS = [...INFISICAL_CLOUD_HOSTS, "api.render.com", "api.netlify.com", "127.0.0.1:8200"];
const ENV4 = `${ENV},${STORE_AUTH_ENV.join(",")}`;
const NET4 = [HELPER_NEXT, FEED_HOST, ...CHECK_HOSTS, ...API_MINT_HOSTS, ...STORE_REST_HOSTS]
  .filter((h, i, a) => a.indexOf(h) === i);

/** Playwright as the browser (docs/browser-backend.md): the helper runs the `deno` a human recorded at `keystand pair
 * playwright --runner` (tools/pw_job.ts, a cleared environment, the job on stdin) and passes it only these: the extension's
 * token, deno's cache folder and the system drive. The CLI reads the token only in `pair playwright` (to see it is there). */
export const PLAYWRIGHT_RUN = ["deno", "keystand-playwright"];
export const PLAYWRIGHT_ENV = [
  "PLAYWRIGHT_MCP_EXTENSION_TOKEN",
  "DENO_DIR",
  "SystemDrive",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",
];

/** Phase 4 CLI (`keystand`): as in the Python build, the stores, the ledger (SQLite + ledger.json) and the
 * local scan run in this process; only browser jobs go to the helper. Exception to plan §0 until Phase 6 splits the
 * binaries again: write is unscoped (Deno can't bake ~/.keystand), and every write goes through src/core/fs.ts. */
export const PHASE4_CLI: Profile = {
  name: "phase4-cli",
  why: "read and write ~/.keystand (ledger, keystand.db) and your project's .env files, only through Keystand's " +
    "folder guard; network: the keystand helper, the recipes' check endpoints, Cloudflare's API, the REST " +
    "stores, GitHub's release downloads (keystand update, only when you run it) and the anonymous telemetry endpoint (one event as a command finishes; keystand telemetry status); run only the store CLIs, git and the clipboard tools (keystand add --from-clipboard), and ps to find which Chromes are running (keystand pair playwright); system info: the hostname only (the default machine label in key facts)",
  flags: [
    "--no-prompt",
    "--allow-read",
    "--allow-write",
    `--allow-net=${[...NET4, TELEMETRY_HOST, ...RELEASE_HOSTS].join(",")}`,
    `--allow-run=${[...STORE_CLIS, "open", "ps", ...CLIPBOARD_CLIS, ...AUTOSTART_CLIS].join(",")}`,
    `${ENV4},${CLIPBOARD_ENV.join(",")},${PLAYWRIGHT_ENV[0]}`,
    "--allow-sys=hostname",
  ],
};

/** Phase 4 helper (`keystand-helper serve`, started in $HOME): mints through the extension and delivers to the
 * stores (incl. a project's .env), so the same write/run/net set as the CLI plus its own port. */
export const PHASE4_HELPER: Profile = {
  name: "phase4-helper",
  why: `serve ${HELPER_NEXT}; read and write ~/.keystand and projects' .env files only through Keystand's folder ` +
    "guard; network: the signed feed, the recipes' check endpoints, Cloudflare's API, the REST stores; run only " +
    "the store CLIs and git; system info: the hostname only (the default machine label in key facts)",
  flags: [
    "--no-prompt",
    "--allow-read",
    "--allow-write",
    `--allow-net=${NET4.join(",")}`,
    `--allow-run=${[...STORE_CLIS, ...PLAYWRIGHT_RUN].join(",")}`,
    `${ENV4},${PLAYWRIGHT_ENV.join(",")}`,
    "--allow-sys=hostname",
  ],
};

/** `keystand-playwright` (tools/pw_bin.ts): runs one Playwright job and exits. It starts the relay the Playwright Extension
 * connects to and opens Chrome, so it is not scoped like the other two; only the helper and `pair playwright` start it. */
export const PLAYWRIGHT_BIN: Profile = {
  name: "playwright",
  why:
    "drive your own Chrome through the Playwright Extension for one job: read the extension's token from where you " +
    "keep it, open a local relay, start Chrome, load the site's page",
  flags: ["--no-prompt", "--allow-read", "--allow-write", "--allow-net", "--allow-run", "--allow-env", "--allow-sys"],
};

export const PROFILES: Record<string, Profile> = {
  playwright: PLAYWRIGHT_BIN,
  phase1: PHASE1,
  "phase2-cli": PHASE2_CLI,
  "phase2-helper": PHASE2_HELPER,
  "phase4-cli": PHASE4_CLI,
  "phase4-helper": PHASE4_HELPER,
};

// ---------------------------------------------------------------- Windows (docs/windows.md)
// The flags above are what macOS and Linux binaries get. The windows-x64 binaries get `windowsFlags(...)`: the POSIX-only
// tools are dropped, the Windows ones added, every program also by its .exe and .cmd name (Windows resolves a bare name
// by PATHEXT; how Deno matches --allow-run names there is unverified on hardware), and the environment variables a
// Windows console program needs. Everything else (read, write, net, sys) is the same.
const POSIX_ONLY_RUN = [
  ...AUTOSTART_CLIS,
  "security",
  "secret-tool",
  ...CLIPBOARD_CLIS,
  "open",
  "ps",
];
/** System32 tools Keystand runs on Windows: PowerShell 5.1 (the wincred recovery store, the clipboard, nothing else),
 * icacls (restrict ~/.keystand files to you), taskkill (end a timed-out child's tree), schtasks (the login item). Each is
 * started by its absolute path under %SystemRoot%, never found through PATH (src/core/platform.ts system32()). */
export const WINDOWS_RUN = ["powershell", "icacls", "taskkill"];
/** Only the CLI sets up the login item (a Scheduled Task, or the per-user Run key through reg). */
export const WINDOWS_CLI_RUN = ["schtasks", "reg"];
export const WINDOWS_ENV = [
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "ProgramData",
  "ProgramFiles",
  "ProgramFiles(x86)",
  "PATHEXT",
  "COMSPEC",
  "SystemRoot",
  "windir",
  "TEMP",
  "TMP",
  "USERNAME",
  "USERDOMAIN",
];
export function windowsFlags(flags: string[], cli = false): string[] {
  return flags.map((f) => {
    if (f.startsWith("--allow-run=")) {
      const names = f.slice("--allow-run=".length).split(",").filter((n) => !POSIX_ONLY_RUN.includes(n));
      const all = [...names, ...WINDOWS_RUN, ...(cli ? WINDOWS_CLI_RUN : [])].flatMap((
        n,
      ) => [n, `${n}.exe`, `${n}.cmd`]);
      return "--allow-run=" + [...new Set(all)].join(",");
    }
    if (f.startsWith("--allow-env=")) {
      const have = f.slice("--allow-env=".length).split(",");
      return "--allow-env=" + [...new Set([...have, ...WINDOWS_ENV])].join(",");
    }
    return f;
  });
}
/** The flags to compile `profile` with for `os` ("windows", else the macOS/Linux set). */
export function flagsFor(p: Profile, os?: string): string[] {
  return os === "windows" ? windowsFlags(p.flags, p.name.endsWith("-cli")) : p.flags;
}
