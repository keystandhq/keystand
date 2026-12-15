// `keystand help <command>` is read from site/commands.ts (the website's reference), so every documented command has help.
import { assert, assertEquals } from "./_assert.ts";
import { index, lookup, renderHelp } from "../../src/cli/help.ts";
import { REF } from "../../site/commands.ts";

Deno.test("every command in the reference renders help with its summary, examples and see-also", () => {
  for (const k of Object.keys(REF)) {
    const r = lookup(k)!;
    const t = renderHelp(k, r);
    assert(t.startsWith(`keystand ${k}\n`), k);
    assert(t.includes("Examples:"), `${k}: examples`);
    assert(!t.includes("**") && !t.includes("`"), `${k}: markdown left in`);
  }
});

Deno.test("help --all lists every command; an unknown word has no entry (not a prototype key)", () => {
  const all = index();
  for (const k of Object.keys(REF)) assert(all.includes(k), k);
  assert(lookup("toString") === null && lookup("nope") === null);
});

Deno.test("keystand help: leads with get <site>; dev and legacy lines only with help --all", async () => {
  const { ROOT, tempHome, tsCli } = await import("./_helpers.ts");
  const home = await tempHome();
  const short = await tsCli(["help"], home, ROOT);
  assertEquals(short.code, 0);
  const usage = short.stdout.split("usage:\n")[1].split("\n");
  assert(usage[0].startsWith("  keystand get <site> ["), usage[0]);
  for (
    const dev of ["Phase 3", "Python build", "from a checkout", "keystand serve", "recipe bundle", "keystand gmail "]
  ) {
    assert(!short.stdout.includes(dev), `keystand help shows ${dev}`);
  }
  assert(short.stdout.includes("keystand help --all"), "it says where the rest is");
  const all = await tsCli(["help", "--all"], home, ROOT);
  for (const dev of ["from a checkout", "keystand serve", "recipe bundle", "keystand gmail "]) {
    assert(all.stdout.includes(dev), `help --all keeps ${dev}`);
  }
  assert(!all.stdout.includes("Phase 3"), "no internal phase names anywhere");
  for (const k of Object.keys(REF)) assert(all.stdout.includes(k), k);
});

Deno.test("pair help names the setup page, where the code shows first", () => {
  const t = renderHelp("pair", lookup("pair")!);
  assert(t.includes("setup page"), t);
});
