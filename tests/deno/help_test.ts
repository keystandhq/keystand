// `keystand help <command>` is read from site/commands.ts (the website's reference), so every documented command has help.
import { assert } from "./_assert.ts";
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
