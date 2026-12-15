// Replay-only canary through Playwright (never clicks a create button):
//   deno run -A tools/pw_canary.ts --fresh groq daytona ...        a signed-out Chrome profile (tests the page and the login detection)
//   deno run -A tools/pw_canary.ts --extension groq daytona ...    the user's own Chrome via the Playwright Extension (needs a click on its
//                                                                  connect page, or the token paired with `keystand pair playwright`)
//   add --all for every v2 recipe. KEYSTAND_PW_CORE names a local playwright-core module (default: npm playwright-core 1.66.0).
import { planRecipe } from "../src/playwright/plan.ts";
import { runPlan } from "../src/playwright/run.ts";
import { connectExtension, launchFresh, type Session } from "./pw_connect.ts";

const args = Deno.args;
const mode = args.includes("--extension") ? "extension" : "fresh";
let sites = args.filter((a) => !a.startsWith("--"));
const root = new URL("../recipes/v2/", import.meta.url);
if (args.includes("--all")) {
  sites = [...Deno.readDirSync(root)].filter((e) => e.name.endsWith(".json")).map((e) => e.name.slice(0, -5)).sort();
}
if (!sites.length) {
  console.error("usage: pw_canary.ts [--fresh|--extension] [--all] <site>...");
  Deno.exit(2);
}
const dir = mode === "fresh" ? await Deno.makeTempDir({ prefix: "keystand-pw-" }) : null;
const s: Session = mode === "fresh" ? await launchFresh(dir!) : await connectExtension();
const counts: Record<string, number> = {};
for (const site of sites) {
  const plan = planRecipe(JSON.parse(await Deno.readTextFile(new URL(`${site}.json`, root))));
  const r = await runPlan(s.page, plan, { mode: "canary" });
  counts[r.status] = (counts[r.status] ?? 0) + 1;
  console.log(`${site.padEnd(16)} ${r.status.padEnd(12)} ${r.error ?? ""}`.trimEnd());
}
console.log(JSON.stringify(counts));
await s.close();
if (dir) await Deno.remove(dir, { recursive: true }).catch(() => {});
