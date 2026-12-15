// deno run -A tools/pw_revoke.ts <site> --label L [--fresh|--extension] [--yes]
// A key's revoke through Playwright for recipes that find the row by the key's name alone (revoke.rowText = "{label}"), so the key
// itself is never needed. Without --yes nothing is clicked. For a recipe that needs the key's tail, use `keystand revoke`.
import { type RevokeResult, runRevoke } from "../src/playwright/revoke.ts";
import { connectExtension, launchFresh } from "./pw_connect.ts";

const ROOT = new URL("../", import.meta.url).pathname;
const a = Deno.args;
const flag = (n: string) => {
  const i = a.indexOf(n);
  return i >= 0 ? a[i + 1] : undefined;
};
const site = a.find((x) => !x.startsWith("--") && a[a.indexOf(x) - 1] !== "--label");
const label = flag("--label");
if (!site || !label) {
  console.error("usage: pw_revoke.ts <site> --label L [--fresh|--extension] [--yes]");
  Deno.exit(2);
}
const recipe = JSON.parse(await Deno.readTextFile(`${ROOT}recipes/${site}.json`));
const rt: string | undefined = recipe.revoke?.rowText;
if (!recipe.revoke || !recipe.keysPage) {
  console.error(`${site}: the recipe has no revoke`);
  Deno.exit(1);
}
if (rt && /\{last\d\}/.test(rt)) {
  console.error(`${site}: this recipe finds the row by the key's tail; use keystand revoke`);
  Deno.exit(1);
}
const dir = a.includes("--extension") ? null : await Deno.makeTempDir({ prefix: "keystand-pw-" });
const s = dir ? await launchFresh(dir) : await connectExtension();
let r: RevokeResult;
try {
  // deno-lint-ignore no-explicit-any
  r = await runRevoke(s.page as any, {
    site,
    domains: recipe.domains,
    keysPage: recipe.keysPage,
    loginPatterns: recipe.loginPatterns,
    revoke: recipe.revoke,
  }, {
    label,
    key: "placeholder-not-used", // a name-only row text never reads the key
    approve: () => Promise.resolve(a.includes("--yes")),
  });
} finally {
  await s.close();
  if (dir) await Deno.remove(dir, { recursive: true }).catch(() => {});
}
console.log(JSON.stringify(r, null, 2));
Deno.exit(r.status === "revoked" ? 0 : 1);
