// `keystand update` replaces the release's programs, and Deno refuses any write, rename or delete of a program that is
// in --allow-run. Every other test runs with -A and can't see that, so this one runs applyUpdate with the CLI's real flag.
import { assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { PHASE4_CLI } from "../../src/permissions.ts";

Deno.test({
  name: "keystand update can replace all three programs with the permissions keystand ships with",
  ignore: Deno.build.os === "windows",
  fn: async () => {
    const dir = await Deno.makeTempDir();
    try {
      const bin = `${dir}/bin`, names = ["keystand", "keystand-helper", "keystand-playwright"];
      await Deno.mkdir(bin);
      for (const n of names) {
        await Deno.writeTextFile(`${bin}/${n}`, "#!/bin/sh\n# old\n");
        await Deno.chmod(`${bin}/${n}`, 0o755);
      }
      const root = String(ROOT).replace(/\/+$/, "");
      await Deno.writeTextFile(
        `${dir}/t.ts`,
        `${"import"} * as fs from "${root}/src/core/fs.ts";
${"import"} { applyUpdate } from "${root}/src/core/self_update.ts";
fs.allow(${JSON.stringify(dir)});
const files = new Map(${JSON.stringify(names)}.map((n) => [n, { data: new TextEncoder().encode("new"), mode: 0o755 }]));
try {
  await applyUpdate({ version: "9.9.9", name: "t", files }, { binDir: ${JSON.stringify(bin)}, extDir: ${
          JSON.stringify(`${dir}/ext`)
        } });
  console.log("ok");
} catch (e) {
  console.log((e as Error).name + ": " + (e as Error).message);
}
`,
      );
      const run = PHASE4_CLI.flags.find((f) => f.startsWith("--allow-run="))!;
      const o = await new Deno.Command(Deno.execPath(), {
        args: [
          "run",
          "--no-prompt",
          "--no-config",
          "--allow-read",
          "--allow-write",
          "--allow-env",
          "--allow-sys",
          run,
          `${dir}/t.ts`,
        ],
        env: { PATH: `${bin}:/usr/bin:/bin` },
      }).output();
      assertEquals(new TextDecoder().decode(o.stdout).trim(), "ok");
      for (const n of names) assertEquals(await Deno.readTextFile(`${bin}/${n}`), "new", n);
    } finally {
      await Deno.remove(dir, { recursive: true });
    }
  },
});
