// Replay-only canary through Playwright (never clicks a create button):
//   deno run -A tools/pw_canary.ts --fresh groq daytona ...        a signed-out Chrome profile (tests the page and the login detection)
//   deno run -A tools/pw_canary.ts --extension groq daytona ...    the user's own Chrome via the Playwright Extension (needs a click on its
//                                                                  connect page, or the token paired with `keystand pair playwright`)
//   add --profile "Profile 1" for the Chrome profile folder (default: Default); --all for every v2 recipe. KEYSTAND_PW_CORE names a local playwright-core module (default: npm playwright-core 1.66.0).
import { planRecipe } from "../src/playwright/plan.ts";
import { runPlan } from "../src/playwright/run.ts";
import { layersWords } from "../src/core/layers.ts";
import { connectExtension, launchFresh, type Session } from "./pw_connect.ts";

const args = Deno.args;
const mode = args.includes("--extension") ? "extension" : "fresh";
const pi = args.indexOf("--profile"); // --profile "Profile 17": the Chrome profile folder whose Playwright Extension to use
const profile = pi >= 0 ? args[pi + 1] : undefined;
const ci = args.indexOf("--chrome-dir"); // Chrome's own user-data folder when it is not the standard one
const chromeDir = ci >= 0 ? args[ci + 1] : undefined;
let sites = args.filter((a, i) => !a.startsWith("--") && !(pi >= 0 && i === pi + 1) && !(ci >= 0 && i === ci + 1));
const root = new URL("../recipes/v2/", import.meta.url);
if (args.includes("--all")) {
  sites = [...Deno.readDirSync(root)].filter((e) => e.name.endsWith(".json")).map((e) => e.name.slice(0, -5)).sort();
}
if (!sites.length) {
  console.error("usage: pw_canary.ts [--fresh|--extension] [--all] <site>...");
  Deno.exit(2);
}
const dir = mode === "fresh" ? await Deno.makeTempDir({ prefix: "keystand-pw-" }) : null;
const s: Session = mode === "fresh"
  ? await launchFresh(dir!)
  : await connectExtension({ profileDirectory: profile, userDataDir: chromeDir });
const counts: Record<string, number> = {};
for (const site of sites) {
  const plan = planRecipe(JSON.parse(await Deno.readTextFile(new URL(`${site}.json`, root))));
  const t0 = Date.now();
  const r = await runPlan(s.page, plan, { mode: "canary" });
  const why = r.layers ? layersWords(r.layers) : null;
  counts[r.status] = (counts[r.status] ?? 0) + 1;
  console.log(
    `${site.padEnd(16)} ${r.status.padEnd(12)} ${String(Math.round((Date.now() - t0) / 1000)).padStart(3)}s ${
      r.error ?? ""
    }${why ? ` [${why}]` : ""}`.trimEnd(),
  );
}
console.log(JSON.stringify(counts));
await s.close();
if (dir) await Deno.remove(dir, { recursive: true }).catch(() => {});
