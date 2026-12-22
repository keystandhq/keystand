// The compiled Playwright runner died on Linux before reading its job: playwright-core probes /proc as it loads, which
// Deno allows only with --allow-all. tools/pw_linux.ts hides those paths, and only works if it is imported first.
import { assert } from "./_assert.ts";

Deno.test("keystand-playwright hides /proc from playwright-core before loading it", () => {
  const src = Deno.readTextFileSync(new URL("../../tools/pw_bin.ts", import.meta.url));
  const shim = src.indexOf('import "./pw_linux.ts"'), core = src.indexOf('from "npm:playwright-core');
  assert(shim >= 0 && core >= 0 && shim < core);
});
