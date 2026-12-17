// playwright-core probes /proc and /sys as it loads (is this WSL, is this Docker). Deno gives those paths only to a
// program with --allow-all, so on Linux the compiled runner died before reading its job. To it they don't exist.
// Imported before playwright-core, for its side effect.
import fs from "node:fs";

if (Deno.build.os === "linux") {
  const hidden = (p: unknown) => typeof p === "string" && /^\/(proc|sys)(\/|$)/.test(p);
  const absent = (p: unknown) => Object.assign(new Error(`ENOENT: ${p}`), { code: "ENOENT" });
  // deno-lint-ignore no-explicit-any
  const m = fs as any;
  const { existsSync, readFileSync, statSync } = m;
  m.existsSync = (p: unknown) => !hidden(p) && existsSync(p);
  m.readFileSync = (p: unknown, ...rest: unknown[]) => {
    if (hidden(p)) throw absent(p);
    return readFileSync(p, ...rest);
  };
  m.statSync = (p: unknown, ...rest: unknown[]) => {
    if (hidden(p)) throw absent(p);
    return statSync(p, ...rest);
  };
}
