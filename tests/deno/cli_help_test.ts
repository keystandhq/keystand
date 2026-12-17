// Every command explains itself: `keystand <command> --help` (and -h) prints what it does and an example, and never runs
// the command (`get -h` once asked for a key for a site called "-h").
import { REF } from "../../site/commands.ts";
import { main, parseArgs } from "../../src/cli/main.ts";
import { lookup, renderHelp } from "../../src/cli/help.ts";

const assert = (ok: unknown, msg: string) => {
  if (!ok) throw new Error(msg);
};

Deno.test("every command's help says what it does and gives an example", () => {
  for (const [cmd, r] of Object.entries(REF)) {
    assert(r.summary.length > 10, `${cmd}: no summary`);
    assert(r.examples.length > 0, `${cmd}: no example`);
    const text = renderHelp(cmd, lookup(cmd)!);
    assert(text.includes("\nExamples:\n  "), `${cmd}: no Examples block`);
  }
});

Deno.test("-h is --help, and a two-word command has its own help", async () => {
  assert(parseArgs(["get", "-h"]).flags["--help"], "-h");
  const lines: string[] = [], log = console.log;
  console.log = (s?: unknown) => void lines.push(String(s));
  try {
    for (const argv of [["help", "recipe", "test", "--json"], ["recipe", "test", "--help", "--json"]]) {
      lines.length = 0;
      assert(await main(argv) === 0, argv.join(" "));
      assert(JSON.parse(lines.join("\n")).command === "recipe test", `${argv.join(" ")}: ${lines.join(" ")}`);
    }
  } finally {
    console.log = log;
  }
});
