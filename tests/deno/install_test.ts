// site/install.sh against a fake release in a local folder (the test-only file:// override), and the release
// tool's pure parts (tools/release.ts: SHA256SUMS, the Homebrew formula, the npm platform packages). Nothing here
// downloads anything: the one "real host" case runs with a fake curl first on PATH that records its arguments.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT, tempHome } from "./_helpers.ts";
import { archiveName, parseSums, platformPackage, renderFormula, TARGETS } from "../../tools/release.ts";

const SCRIPT = `${ROOT}/site/install.sh`;
const VERSION = "9.9.9-test.1";
const os = Deno.build.os === "darwin" ? "darwin" : "linux";
const arch = Deno.build.arch === "aarch64" ? "arm64" : "x64";
const target = `${os}-${arch}`;
const supported = Deno.build.os === "darwin" || Deno.build.os === "linux";
// dash when there is one (Debian/Ubuntu sh; stricter POSIX than macOS sh, which is bash), else sh
const SH = Deno.build.os !== "windows" && (await Deno.stat("/bin/dash").then(() => true, () => false))
  ? "/bin/dash"
  : "sh";

async function sha256(path: string) {
  const d = await crypto.subtle.digest("SHA-256", await Deno.readFile(path));
  return Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, "0")).join("");
}

async function sh(cmd: string, args: string[], env: Record<string, string>, cwd?: string) {
  const r = await new Deno.Command(cmd, { args, env, clearEnv: true, cwd, stdout: "piped", stderr: "piped" })
    .output();
  const dec = new TextDecoder();
  return { code: r.code, stdout: dec.decode(r.stdout), stderr: dec.decode(r.stderr) };
}

/** A fake GitHub release folder: <root>/download/v<ver>/{archive,SHA256SUMS} and <root>/latest. */
async function fakeRelease(opts: { badSum?: boolean; noLine?: boolean } = {}) {
  const root = await Deno.makeTempDir({ prefix: "keystand-fake-release-" });
  const name = `keystand-${VERSION}-${target}`;
  const stage = `${root}/stage/${name}`;
  await Deno.mkdir(stage, { recursive: true });
  for (const b of ["keystand", "keystand-helper"]) {
    await Deno.writeTextFile(`${stage}/${b}`, `#!/bin/sh\necho "${b} ${VERSION} (fake)"\n`);
    await Deno.chmod(`${stage}/${b}`, 0o755);
  }
  const rel = `${root}/download/v${VERSION}`;
  await Deno.mkdir(rel, { recursive: true });
  const t = await sh("tar", ["-czf", `${rel}/${name}.tar.gz`, name], { PATH: Deno.env.get("PATH")! }, `${root}/stage`);
  assertEquals(t.code, 0, t.stderr);
  let sum = await sha256(`${rel}/${name}.tar.gz`);
  if (opts.badSum) sum = sum.replace(/^./, (c) => c === "0" ? "1" : "0");
  const lines = [`${"ab".repeat(32)}  keystand-${VERSION}-other-target.tar.gz`];
  if (!opts.noLine) lines.push(`${sum}  ${name}.tar.gz`);
  await Deno.writeTextFile(`${rel}/SHA256SUMS`, lines.join("\n") + "\n");
  await Deno.writeTextFile(`${root}/latest`, `v${VERSION}\n`);
  return root;
}

function env(home: string, extra: Record<string, string> = {}) {
  return { HOME: home, PATH: Deno.env.get("PATH")!, ...extra };
}

Deno.test({ name: "install.sh: parses as POSIX sh (and shellcheck, when installed)" }, async () => {
  const n = await sh(SH, ["-n", SCRIPT], env("/nonexistent"));
  assertEquals(n.code, 0, n.stderr);
  const has = await sh("sh", ["-c", "command -v shellcheck"], env("/nonexistent"));
  if (has.code === 0) {
    const s = await sh("shellcheck", ["-s", "sh", SCRIPT], env("/nonexistent"));
    assertEquals(s.code, 0, s.stdout + s.stderr);
  }
});

Deno.test({ name: "install.sh: installs a verified release into the install dir", ignore: !supported }, async () => {
  const rel = await fakeRelease();
  const home = await tempHome();
  try {
    const dir = `${home}/bin dir`; // a space in the path must not matter
    for (const pin of [{ KEYSTAND_VERSION: VERSION }, {}] as Record<string, string>[]) { // pinned, then "latest"
      const r = await sh(
        SH,
        [SCRIPT],
        env(home, {
          KEYSTAND_INSTALL_TEST: "1",
          KEYSTAND_INSTALL_TEST_BASE: `file://${rel}`,
          KEYSTAND_INSTALL_DIR: dir,
          ...pin,
        }),
      );
      assertEquals(r.code, 0, r.stdout + r.stderr);
      assert(r.stdout.includes("Checksum OK"), r.stdout);
      for (const b of ["keystand", "keystand-helper"]) {
        const st = await Deno.stat(`${dir}/${b}`);
        assert(st.isFile && (st.mode! & 0o111) !== 0, `${b} is executable`);
      }
      assert(r.stdout.includes(`keystand ${VERSION} (fake)`), "runs the installed binary");
      for (const next of ["doctor", "pair <code>", "keystand-helper serve", "Chrome extension"]) {
        assert(r.stdout.includes(next), `next step ${next}: ${r.stdout}`);
      }
      assert(r.stdout.includes("is not on your PATH"), r.stdout);
    }
    // the default dir is ~/.local/bin, and nothing else is written into HOME
    const d = await sh(
      SH,
      [SCRIPT],
      env(home, { KEYSTAND_INSTALL_TEST: "1", KEYSTAND_INSTALL_TEST_BASE: `file://${rel}` }),
    );
    assertEquals(d.code, 0, d.stderr);
    assert((await Deno.stat(`${home}/.local/bin/keystand`)).isFile);
    const top = [];
    for await (const e of Deno.readDir(home)) top.push(e.name);
    assertEquals(top.sort(), [".local", "bin dir"]);
  } finally {
    await Deno.remove(rel, { recursive: true });
    await Deno.remove(home, { recursive: true });
  }
});

Deno.test({ name: "install.sh: a wrong or missing checksum installs nothing", ignore: !supported }, async () => {
  for (const opts of [{ badSum: true }, { noLine: true }]) {
    const rel = await fakeRelease(opts);
    const home = await tempHome();
    try {
      const r = await sh(
        SH,
        [SCRIPT],
        env(home, {
          KEYSTAND_INSTALL_TEST: "1",
          KEYSTAND_INSTALL_TEST_BASE: `file://${rel}`,
          KEYSTAND_VERSION: VERSION,
        }),
      );
      assertEquals(r.code, 1, r.stdout);
      assert(/checksum mismatch|no valid line/.test(r.stderr), r.stderr);
      assert(r.stderr.includes("not installing"), r.stderr);
      assert(!(await Deno.stat(`${home}/.local/bin/keystand`).then(() => true, () => false)), "nothing installed");
    } finally {
      await Deno.remove(rel, { recursive: true });
      await Deno.remove(home, { recursive: true });
    }
  }
});

Deno.test(
  { name: "install.sh: the test override is ignored without KEYSTAND_INSTALL_TEST=1", ignore: !supported },
  async () => {
    const home = await tempHome();
    try {
      // a fake curl first on PATH records what the script asks for, and fails (no network in tests)
      const fake = `${home}/fakebin`;
      await Deno.mkdir(fake);
      await Deno.writeTextFile(`${fake}/curl`, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${home}/curl.log"\nexit 22\n`);
      await Deno.chmod(`${fake}/curl`, 0o755);
      const path = `${fake}:${Deno.env.get("PATH")}`;
      for (const extra of [{}, { KEYSTAND_INSTALL_TEST: "0" }] as Record<string, string>[]) {
        await Deno.remove(`${home}/curl.log`).catch(() => {});
        const r = await sh(SH, [SCRIPT], {
          ...env(home),
          PATH: path,
          KEYSTAND_INSTALL_TEST_BASE: "file:///tmp/evil",
          KEYSTAND_VERSION: VERSION,
          ...extra,
        });
        assertEquals(r.code, 1);
        const log = await Deno.readTextFile(`${home}/curl.log`);
        assert(log.includes(`https://github.com/indraneelk/keystand/releases/download/v${VERSION}/SHA256SUMS`), log);
        assert(log.includes("--proto =https") && log.includes("--proto-redir =https"), log);
        assert(!log.includes("file://"), log);
      }
      // "latest" asks github.com too
      await Deno.remove(`${home}/curl.log`).catch(() => {});
      const l = await sh(SH, [SCRIPT], { ...env(home), PATH: path });
      assertEquals(l.code, 1);
      assert(
        (await Deno.readTextFile(`${home}/curl.log`)).includes(
          "https://github.com/indraneelk/keystand/releases/latest",
        ),
      );
    } finally {
      await Deno.remove(home, { recursive: true });
    }
  },
);

Deno.test(
  { name: "install.sh: refuses an http(s) test base and a malformed KEYSTAND_VERSION", ignore: !supported },
  async () => {
    const home = await tempHome();
    try {
      for (const base of ["https://example.com/releases", "http://127.0.0.1:1/x", "file:relative"]) {
        const r = await sh(SH, [SCRIPT], env(home, { KEYSTAND_INSTALL_TEST: "1", KEYSTAND_INSTALL_TEST_BASE: base }));
        assertEquals(r.code, 1);
        assert(r.stderr.includes("must be a file:// URL"), r.stderr);
      }
      const rel = await fakeRelease();
      try {
        for (const v of ["1.0;touch x", "../../etc", "latest", "1.0 2"]) {
          const r = await sh(
            SH,
            [SCRIPT],
            env(home, { KEYSTAND_INSTALL_TEST: "1", KEYSTAND_INSTALL_TEST_BASE: `file://${rel}`, KEYSTAND_VERSION: v }),
          );
          assertEquals(r.code, 1, v);
          assert(r.stderr.includes("not a version"), r.stderr);
        }
      } finally {
        await Deno.remove(rel, { recursive: true });
      }
      assert(!(await Deno.stat(`${home}/.local`).then(() => true, () => false)), "nothing installed");
    } finally {
      await Deno.remove(home, { recursive: true });
    }
  },
);

Deno.test("install.sh: no sudo, and the only download host is github.com over HTTPS", async () => {
  const text = await Deno.readTextFile(SCRIPT);
  const code = text.split("\n").filter((l) => !l.trimStart().startsWith("#")).join("\n");
  assert(!/\bsudo\b/.test(code), "never sudo");
  assert(!/http:\/\//.test(code), "no plain http");
  const hosts = new Set([...code.matchAll(/https:\/\/([^/"'\s$]+)/g)].map((m) => m[1]));
  assertEquals([...hosts].sort(), ["github.com", "keystand.dev"]); // keystand.dev only in printed next steps
  assert(code.includes('base="https://github.com/$REPO/releases"'));
  // the only env vars it reads: the documented two, HOME/PATH, and the test pair
  const vars = new Set([...code.matchAll(/\$\{?(KEYSTAND_[A-Z_]+)/g)].map((m) => m[1]));
  assertEquals([...vars].sort(), [
    "KEYSTAND_INSTALL_DIR",
    "KEYSTAND_INSTALL_TEST",
    "KEYSTAND_INSTALL_TEST_BASE",
    "KEYSTAND_VERSION",
  ]);
});

Deno.test("release: SHA256SUMS parsing, the Homebrew formula and the npm platform packages", async () => {
  const sums = parseSums(
    Object.keys(TARGETS).map((t, i) => `${String(i).repeat(64)}  ${archiveName("1.2.3", t)}`).join("\n") +
      "\nnot a line\n",
  );
  assertEquals(sums.size, Object.keys(TARGETS).length);
  const rb = renderFormula(await Deno.readTextFile(`${ROOT}/packaging/homebrew/keystand.rb`), "1.2.3", sums);
  assert(!rb.includes("@@"));
  assert(rb.includes('version "1.2.3"'));
  assert(rb.includes("/releases/download/v1.2.3/keystand-1.2.3-darwin-arm64.tar.gz"));
  assert(rb.includes(`sha256 "${"0".repeat(64)}"`)); // darwin-arm64 is the first target
  let threw = false;
  try {
    renderFormula("x @@SHA256_DARWIN_ARM64@@", "1.2.3", new Map());
  } catch {
    threw = true;
  }
  assert(threw, "a missing checksum fails the formula");
  const p = platformPackage("windows-x64", "1.2.3");
  assertEquals([p.name, p.os, p.cpu], ["@keystand/win32-x64", ["win32"], ["x64"]]);
  const wrapper = JSON.parse(await Deno.readTextFile(`${ROOT}/packages/npm/keystand/package.json`));
  assertEquals(wrapper.scripts, undefined, "no install scripts in the npm wrapper");
  assertEquals(Object.keys(wrapper.bin).sort(), ["keystand", "keystand-helper"]);
});
