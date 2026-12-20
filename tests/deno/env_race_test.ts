// Two requests on one project's .env at once (a parallel batch from one folder: one revoke deleting its line while
// another get or revoke writes the same file). Regression (singlestore, 1.0.57): every write used the same
// ".env.tmp", one rename took it away while the other still chmod'ed it, and the revoke failed with NotFound after
// the key was already deleted on the site. Writes also read-modify-write the file, so without a lock one could drop
// the other's line.
import { assert, assertEquals } from "./_assert.ts";
import { allowTestRoots } from "./_helpers.ts";
import * as fs from "../../src/core/fs.ts";
import { readLines, withFileLock, writeEnv } from "../../src/helper/stores/env_file.ts";
import { Secret } from "../../src/helper/stores/base.ts";

Deno.test("concurrent atomic writes of one file never share a tmp file or fail", async () => {
  const dir = await Deno.makeTempDir();
  allowTestRoots(dir);
  const p = `${dir}/.env`;
  await Promise.all(Array.from({ length: 12 }, (_, i) => fs.writeAtomic0600(p, `V${i}=x\n`)));
  const left = [...Deno.readDirSync(dir)].map((e) => e.name).sort();
  assertEquals(left, [".env"]); // no tmp left behind
  if (Deno.build.os !== "windows") assertEquals(Deno.statSync(p).mode! & 0o777, 0o600);
  assert(fs.tmpName(p) !== fs.tmpName(p));
  await Deno.remove(dir, { recursive: true });
});

Deno.test("concurrent writeEnv calls on one .env keep every variable", async () => {
  const dir = await Deno.makeTempDir();
  allowTestRoots(dir);
  const p = `${dir}/.env`;
  const vars = Array.from({ length: 10 }, (_, i) => `TEST_${i}_KEY`);
  await Promise.all(vars.map((v, i) => writeEnv(p, v, new Secret(`fake-value-${i}`))));
  const names = (await readLines(p)).map((l) => l.split("=")[0]).sort();
  assertEquals(names, [...vars].sort());
  await Deno.remove(dir, { recursive: true });
});

Deno.test("withFileLock runs one at a time per file and survives a throw", async () => {
  const order: string[] = [];
  const slow = (tag: string, ms: number, fail = false) =>
    withFileLock("/x/.env", async () => {
      order.push(`${tag}+`);
      await new Promise((r) => setTimeout(r, ms));
      order.push(`${tag}-`);
      if (fail) throw new Error("boom");
      return tag;
    });
  const [a, b, c] = await Promise.allSettled([slow("a", 20, true), slow("b", 5), slow("c", 1)]);
  assertEquals(order, ["a+", "a-", "b+", "b-", "c+", "c-"]);
  assertEquals(a.status, "rejected");
  assertEquals([b.status, c.status], ["fulfilled", "fulfilled"]);
});
