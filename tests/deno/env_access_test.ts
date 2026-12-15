// A compiled keystand binary may read only the environment variables its profile names (--allow-env=<list>), so
// listing the whole environment throws NotCapable there. Only flow.storeEnv() may try it (it falls back to reading
// the allowlisted names one by one). Regression: doctor/init store probes called Deno.env.toObject() directly and
// every store looked broken in the installed binary (keychain "probe failed (NotCapable)"), so mints were refused.
import { assertEquals } from "./_assert.ts";

Deno.test("only flow.storeEnv lists the whole environment", async () => {
  const offenders: string[] = [];
  const walk = async (dir: string) => {
    for await (const e of Deno.readDir(dir)) {
      const p = `${dir}/${e.name}`;
      if (e.isDirectory) await walk(p);
      else if (p.endsWith(".ts")) {
        const lines = (await Deno.readTextFile(p)).split("\n");
        lines.forEach((l, i) => {
          if (
            l.includes("Deno.env.toObject()") &&
            !(p.endsWith("helper/flow.ts") && /return Deno\.env\.toObject\(\)/.test(l))
          ) {
            offenders.push(`${p}:${i + 1}`);
          }
        });
      }
    }
  };
  await walk(new URL("../../src", import.meta.url).pathname);
  assertEquals(offenders, []);
});
