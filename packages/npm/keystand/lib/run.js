"use strict";
// Run the platform binary npm installed as an optional dependency (@keystand/<platform>-<arch>; the
// esbuild/biome pattern). No install scripts and no downloads: if npm skipped the platform package, say so.
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");

function binaryPath(name) {
  const pkg = `@keystand/${process.platform}-${process.arch}`;
  const exe = process.platform === "win32" ? `${name}.exe` : name;
  try {
    return require.resolve(`${pkg}/bin/${exe}`);
  } catch {
    process.stderr.write(
      `keystand: no binary for ${process.platform}-${process.arch} (package ${pkg} is not installed).\n` +
        "npm installs it as an optional dependency: reinstall without --omit=optional / --no-optional,\n" +
        "or install another way: https://keystand.dev/docs/#install\n",
    );
    process.exit(1);
  }
}

module.exports = function run(name) {
  const bin = binaryPath(name);
  // keystand-playwright ships beside these two and they find it by name, but npm only links the two into PATH
  const path = require("node:path");
  const env = { ...process.env };
  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") || "PATH";
  env[key] = [env[key], path.dirname(bin)].filter(Boolean).join(path.delimiter);
  let r = spawnSync(bin, process.argv.slice(2), { stdio: "inherit", env });
  if (r.error && r.error.code === "EACCES") {
    // some package managers drop the executable bit
    fs.chmodSync(bin, 0o755);
    r = spawnSync(bin, process.argv.slice(2), { stdio: "inherit", env });
  }
  if (r.error) {
    process.stderr.write(`keystand: could not start ${bin}: ${r.error.message}\n`);
    process.exit(1);
  }
  if (r.signal) process.kill(process.pid, r.signal);
  process.exit(r.status === null ? 1 : r.status);
};

module.exports.binaryPath = binaryPath;
