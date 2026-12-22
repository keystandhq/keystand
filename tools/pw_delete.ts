// deno run -A tools/pw_delete.ts <site> --yes [--extension] [--profile-dir FOLDER]
// Deletes the TEST account the browser is signed in to, by the recipe's phases.deleteAccount.run (recipes/phases/<site>.json).
// For whoever tests a recipe, never for a shipped one: deleteAccount does not compile into recipes/<site>.json. Without --yes it
// only prints the steps. Every step stays on the recipe's own domains; ends when the last step is pressed and the page is signed out
// or off the dashboard.
import { urlOn } from "../src/core/pyurl.ts";
import { connectExtension, endSession, launchFresh } from "./pw_connect.ts";

const ROOT = new URL("../", import.meta.url), a = Deno.args;
const site = a.find((x) => !x.startsWith("--") && a[a.indexOf(x) - 1] !== "--profile-dir");
if (!site) {
  console.error("usage: pw_delete.ts <site> --yes [--extension] [--profile-dir FOLDER]");
  Deno.exit(2);
}
const phases = JSON.parse(await Deno.readTextFile(new URL(`recipes/phases/${site}.json`, ROOT)));
const d = phases.phases.deleteAccount, domains: string[] = phases.domains;
if (!d?.run?.length || !d.url) {
  console.error(`${site}: no machine-readable deleteAccount.run in the phases`);
  Deno.exit(1);
}
if (!a.includes("--yes")) {
  console.log(
    `would open ${d.url} and press:\n` +
      d.run.map((x: { do: string; role?: string; text: string; value?: string }) =>
        `  ${x.do} ${x.role ?? ""} "${x.text}"${x.value ? ` = "${x.value}"` : ""}`
      ).join("\n"),
  );
  Deno.exit(0);
}
const dir = a.includes("--extension") ? null : await Deno.makeTempDir({ prefix: "keystand-pw-" });
const s = dir ? await launchFresh(dir) : await connectExtension({
  site,
  profileDirectory: a.indexOf("--profile-dir") >= 0 ? a[a.indexOf("--profile-dir") + 1] : undefined,
});
// deno-lint-ignore no-explicit-any
const page = s.page as any;
let n = 0, err = "";
try {
  await page.goto(d.url, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3000);
  for (const x of d.run as { do: string; role?: string; text: string; value?: string }[]) {
    if (!urlOn(page.url(), domains)) {
      throw new Error(`left the recipe's domains at step ${n + 1}: ${new URL(page.url()).host}`);
    }
    // deno-lint-ignore no-explicit-any
    let loc: any = null;
    for (let t = 0; t < 8 && !loc; t++) {
      const tries = [
        x.role && page.getByRole(x.role, { name: x.text, exact: true }),
        x.role && page.getByRole(x.role, { name: x.text }),
        x.do === "fill" && page.getByRole("textbox", { name: x.text }),
        page.getByText(x.text, { exact: true }),
      ].filter(Boolean);
      for (const l of tries) {
        if (await l.last().isVisible().catch(() => false)) {
          loc = l.last();
          break;
        }
      }
      if (!loc) await page.waitForTimeout(1500);
    }
    if (!loc) throw new Error(`step ${n + 1}: ${x.do} "${x.text}" not found`);
    if (x.do === "fill") await loc.fill(x.value ?? "", { timeout: 8000 });
    else await loc.click({ timeout: 8000 });
    n++;
    await page.waitForTimeout(2500);
  }
} catch (e) {
  err = String(e).split("\n")[0];
} finally {
  await endSession(s, !err, false);
  if (dir) await Deno.remove(dir, { recursive: true }).catch(() => {});
}
console.log(
  JSON.stringify({ status: err ? "error" : "done", steps: n, of: d.run.length, ...(err ? { reason: err } : {}) }),
);
Deno.exit(err ? 1 : 0);
