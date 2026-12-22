// deno run -A tools/pw_revoke.ts <site> --label L [--fresh|--extension] [--profile-dir FOLDER] [--env FILE] [--yes]
// --env: the .env a `pw_get` just delivered to. A site that shows a masked key in the row is pinned by it; the value is read
// here, matched against the row's mask and never printed.
// A key's revoke through Playwright for recipes that find the row by the key's name alone (revoke.rowText = "{label}"), so the key
// itself is never needed. Without --yes nothing is clicked. For a recipe that needs the key's tail, use `keystand revoke`.
import { type RevokeResult, runRevoke } from "../src/playwright/revoke.ts";
import { revokeRow } from "../src/playwright/revoke_row.ts";
import { loadEngineSource } from "../src/playwright/rows.ts";
import { checkStatus } from "./pw_check.ts";
import { connectExtension, endSession, launchFresh } from "./pw_connect.ts";

const ROOT = new URL("../", import.meta.url);
const a = Deno.args;
const flag = (n: string) => {
  const i = a.indexOf(n);
  return i >= 0 ? a[i + 1] : undefined;
};
const site = a.find((x) =>
  !x.startsWith("--") && !["--label", "--url", "--env", "--profile-dir"].includes(a[a.indexOf(x) - 1])
);
const label = flag("--label");
if (!site || !label) {
  console.error("usage: pw_revoke.ts <site> --label L [--fresh|--extension] [--yes]");
  Deno.exit(2);
}
const recipe = JSON.parse(await Deno.readTextFile(new URL(`recipes/${site}.json`, ROOT)));
// --by-name: clean up a test key of ours whose value was never delivered (no mask or suffix to pin by); ks-test- labels only
if (a.includes("--by-name")) {
  if (!label.startsWith("ks-test-")) {
    console.error("--by-name is only for ks-test-* keys");
    Deno.exit(2);
  }
  recipe.revoke = { ...recipe.revoke, rowText: "{label}" };
}
// --url: the keys list, for a site whose keys live inside a project (the recipe's keysPage can't name the project)
if (flag("--url")) recipe.keysPage = flag("--url");
const rt: string | undefined = recipe.revoke?.rowText;
if (!recipe.revoke || !recipe.keysPage) {
  console.error(`${site}: the recipe has no revoke`);
  Deno.exit(1);
}
if (rt && /\{last\d\}/.test(rt) && !flag("--env")) {
  console.error(`${site}: this recipe finds the row by the key's tail; use keystand revoke`);
  Deno.exit(1);
}
let key = "placeholder-not-used"; // a name-only row text never reads the key
const envFile = flag("--env");
if (envFile) {
  const line = (await Deno.readTextFile(envFile)).split("\n").find((l) =>
    l.replace(/^export /, "").startsWith(recipe.envVar + "=")
  );
  const v = line?.slice(line.indexOf("=") + 1).trim().replace(/^(["'])(.*)\1$/, "$2");
  if (!v) {
    console.error(`${envFile} has no ${recipe.envVar}`);
    Deno.exit(1);
  }
  key = v;
}
const dir = a.includes("--extension") ? null : await Deno.makeTempDir({ prefix: "keystand-pw-" });
const s = dir ? await launchFresh(dir) : await connectExtension({
  site,
  profileDirectory: a.indexOf("--profile-dir") >= 0 ? a[a.indexOf("--profile-dir") + 1] : undefined,
});
let r: RevokeResult | null = null;
try {
  if (recipe.revoke.method === "auto") {
    // method auto: the engine reads our row and picks its delete control (revoke_row.ts -> revoke_auto.ts), as the CLI does;
    // runRevoke below knows only the named controls ("the recipe names no row button": notte, goldrush, 2026-12-22)
    const engine = await loadEngineSource();
    if (!engine) r = { status: "refused", reason: "this checkout has no extension/engine.js" } as RevokeResult;
    else if (!a.includes("--yes")) {
      r = { status: "needs-human", reason: "method auto presses the delete: pass --yes" } as RevokeResult;
    } else {
      const tail = (rt ?? "").match(/\{last(\d)\}/);
      const rowText = (rt ?? "{label}").replaceAll("{label}", label).replace(
        /\{last\d\}/,
        tail ? key.slice(-Number(tail[1])) : "",
      );
      // deno-lint-ignore no-explicit-any
      const out = await revokeRow(s.page as any, engine, {
        url: recipe.keysPage,
        domains: recipe.domains,
        site,
        rowText,
        name: label,
        method: "auto",
        words: recipe.revoke.words ?? null,
        verify: recipe.revoke.verify ?? null,
      });
      r = "error" in out
        ? { status: out.errorInfo.kind === "needs-login" ? "needs-login" : "refused", reason: out.error } as RevokeResult
        : out.revoked
        ? { status: "revoked" } as RevokeResult
        : {
          status: out.alreadyGone ? "already-gone" : "refused",
          reason: out.alreadyGone ? "no row looks like our key (already gone?)" : "not revoked",
        } as RevokeResult;
    }
  } else {
    // deno-lint-ignore no-explicit-any
    r = await runRevoke(s.page as any, {
      site,
      domains: recipe.domains,
      keysPage: recipe.keysPage,
      loginPatterns: recipe.loginPatterns,
      revoke: recipe.revoke,
    }, {
      label,
      key,
      approve: () => Promise.resolve(a.includes("--yes")),
      // only with the key itself: what an expiry is proved by
      ...(envFile && recipe.check ? { works: () => checkStatus(recipe, key) } : {}),
    });
  }
} finally {
  await endSession(s, r?.status === "revoked" || !a.includes("--yes"), !dir && r?.status === "needs-login");
  if (dir) await Deno.remove(dir, { recursive: true }).catch(() => {});
}
console.log(JSON.stringify(r, null, 2));
Deno.exit(r.status === "revoked" ? 0 : 1);
