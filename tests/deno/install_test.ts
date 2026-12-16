// site/install.sh against a fake release in a local folder (the test-only file:// override), and the release
// tool's pure parts (tools/release.ts: SHA256SUMS, the Homebrew formula, the npm platform packages). Nothing here
// downloads anything: the one "real host" case runs with a fake curl first on PATH that records its arguments.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT, tempHome } from "./_helpers.ts";
import { archiveName, parseSums, platformPackage, renderFormula, TARGETS } from "../../tools/release.ts";
import { signSums, spkiB64, sshPublicKey } from "../../tools/release_sign.ts";
import { publicB64FromSeed } from "../../tools/feed_publish.ts";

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

// A throwaway release key for the fake releases (never a real one): install.sh takes its two pinned forms from
// KEYSTAND_INSTALL_TEST_SSH_KEY / _SPKI, honoured only with the file:// test base.
const TEST_SEED = crypto.getRandomValues(new Uint8Array(32));
const TEST_KEY = { keyId: "test-release", seed: TEST_SEED, publicB64: await publicB64FromSeed(TEST_SEED) };
const OTHER_SEED = crypto.getRandomValues(new Uint8Array(32));
const OTHER_KEY = { keyId: "test-release", seed: OTHER_SEED, publicB64: await publicB64FromSeed(OTHER_SEED) };
const TEST_PINS = {
  KEYSTAND_INSTALL_TEST_SSH_KEY: sshPublicKey(TEST_KEY.publicB64),
  KEYSTAND_INSTALL_TEST_SPKI: spkiB64(TEST_KEY.publicB64),
};

/** An openssl that can verify Ed25519 (OpenSSL >= 1.1.1; not macOS's LibreSSL), or "". */
async function ed25519Openssl(): Promise<string> {
  for (const c of ["openssl", "/opt/homebrew/bin/openssl", "/usr/local/bin/openssl", "/usr/bin/openssl"]) {
    try {
      const r = await new Deno.Command(c, {
        args: ["genpkey", "-algorithm", "ed25519"],
        stdout: "null",
        stderr: "null",
      })
        .output();
      if (r.success) return c;
    } catch { /* not there */ }
  }
  return "";
}
const OPENSSL = await ed25519Openssl();
/** ssh-keygen with -Y verify (OpenSSH >= 8.1): it accepts a signature made by the test key. */
async function sshKeygenVerifies(): Promise<boolean> {
  const d = await Deno.makeTempDir({ prefix: "keystand-sshsig-probe-" });
  try {
    const msg = new TextEncoder().encode("probe\n");
    await Deno.writeFile(`${d}/m`, msg);
    await Deno.writeTextFile(`${d}/m.sig`, (await signSums(TEST_KEY, msg)).sshsig);
    await Deno.writeTextFile(`${d}/a`, `keystand-release ${sshPublicKey(TEST_KEY.publicB64)}\n`);
    const r = await new Deno.Command("sh", {
      args: ["-c", `ssh-keygen -Y verify -f a -I keystand-release -n keystand-release -s m.sig < m`],
      cwd: d,
      stdout: "null",
      stderr: "null",
    }).output();
    return r.success;
  } catch {
    return false;
  } finally {
    await Deno.remove(d, { recursive: true });
  }
}
const SSH_KEYGEN = await sshKeygenVerifies();

type Sig = "both" | "none" | "other-key" | "ssh-only" | "raw-only";

/** A fake GitHub release folder: <root>/download/v<ver>/{archive,SHA256SUMS(.sig,.ed25519)} and <root>/latest. */
async function fakeRelease(
  opts: { badSum?: boolean; noLine?: boolean; sig?: Sig; tamperSums?: boolean; ext?: boolean } = {},
) {
  const root = await Deno.makeTempDir({ prefix: "keystand-fake-release-" });
  const name = `keystand-${VERSION}-${target}`;
  const stage = `${root}/stage/${name}`;
  await Deno.mkdir(stage, { recursive: true });
  for (const b of ["keystand", "keystand-helper"]) {
    await Deno.writeTextFile(`${stage}/${b}`, `#!/bin/sh\necho "${b} ${VERSION} (fake)"\n`);
    await Deno.chmod(`${stage}/${b}`, 0o755);
  }
  if (opts.ext) { // the unpacked extension, as tools/release.ts packs it
    await Deno.mkdir(`${stage}/extension/icons`, { recursive: true });
    await Deno.writeTextFile(`${stage}/extension/manifest.json`, '{"manifest_version": 3}\n');
    await Deno.writeTextFile(`${stage}/extension/icons/16.png`, "png\n");
  }
  const rel = `${root}/download/v${VERSION}`;
  await Deno.mkdir(rel, { recursive: true });
  const t = await sh("tar", ["-czf", `${rel}/${name}.tar.gz`, name], { PATH: Deno.env.get("PATH")! }, `${root}/stage`);
  assertEquals(t.code, 0, t.stderr);
  let sum = await sha256(`${rel}/${name}.tar.gz`);
  if (opts.badSum) sum = sum.replace(/^./, (c) => c === "0" ? "1" : "0");
  const lines = [`${"ab".repeat(32)}  keystand-${VERSION}-other-target.tar.gz`];
  if (!opts.noLine) lines.push(`${sum}  ${name}.tar.gz`);
  const sums = new TextEncoder().encode(lines.join("\n") + "\n");
  await Deno.writeFile(`${rel}/SHA256SUMS`, sums);
  const sig = opts.sig ?? "both";
  if (sig !== "none") {
    const s = await signSums(sig === "other-key" ? OTHER_KEY : TEST_KEY, sums);
    if (sig !== "raw-only") await Deno.writeTextFile(`${rel}/SHA256SUMS.sig`, s.sshsig);
    if (sig !== "ssh-only") await Deno.writeFile(`${rel}/SHA256SUMS.ed25519`, s.raw);
  }
  // a changed line after signing: the signature no longer covers what is served
  if (opts.tamperSums) {
    await Deno.writeTextFile(`${rel}/SHA256SUMS`, `${"cd".repeat(32)}  evil.tar.gz\n`, { append: true });
  }
  await Deno.writeTextFile(`${root}/latest`, `v${VERSION}\n`);
  return root;
}

function env(home: string, extra: Record<string, string> = {}) {
  return { HOME: home, PATH: Deno.env.get("PATH")!, ...TEST_PINS, ...extra };
}

/** A PATH with fake failing tools first ("ssh-keygen" an old OpenSSH, "openssl" a LibreSSL), and maybe a good openssl. */
async function pathWith(home: string, o: { failing: string[]; openssl?: string }): Promise<string> {
  const d = `${home}/verifybin`;
  await Deno.mkdir(d, { recursive: true });
  for (const t of o.failing) {
    await Deno.writeTextFile(`${d}/${t}`, "#!/bin/sh\necho 'unsupported' >&2\nexit 1\n");
    await Deno.chmod(`${d}/${t}`, 0o755);
  }
  if (o.openssl) await Deno.symlink(o.openssl, `${d}/openssl`);
  return `${d}:${Deno.env.get("PATH")}`;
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

Deno.test({
  name: "install.sh: installs a verified release into the install dir",
  ignore: !supported || !(SSH_KEYGEN || OPENSSL),
}, async () => {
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
      assert(r.stdout.includes("Signature OK") && r.stdout.includes("Checksum OK"), r.stdout);
      for (const b of ["keystand", "keystand-helper"]) {
        const st = await Deno.stat(`${dir}/${b}`);
        assert(st.isFile && (st.mode! & 0o111) !== 0, `${b} is executable`);
      }
      assert(r.stdout.includes(`keystand ${VERSION} (fake)`), "runs the installed binary");
      for (
        const next of ["doctor", "pair <code>", "keystand start", "extension to Chrome", "Allow automation", "tour"]
      ) {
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

Deno.test({
  name: "install.sh: the bundled extension goes to ~/.local/share/keystand/extension and the next steps name it",
  ignore: !supported || !(SSH_KEYGEN || OPENSSL),
}, async () => {
  const rel = await fakeRelease({ ext: true });
  const home = await tempHome();
  try {
    for (const round of [1, 2]) { // a second install replaces the folder
      const r = await sh(
        SH,
        [SCRIPT],
        env(home, { KEYSTAND_INSTALL_TEST: "1", KEYSTAND_INSTALL_TEST_BASE: `file://${rel}` }),
      );
      assertEquals(r.code, 0, r.stdout + r.stderr);
      const ext = `${home}/.local/share/keystand/extension`;
      assert((await Deno.stat(`${ext}/manifest.json`)).isFile, `round ${round}`);
      assert((await Deno.stat(`${ext}/icons/16.png`)).isFile);
      assert(r.stdout.includes(`click Load unpacked and pick this folder: ${ext}`), r.stdout);
      assert(r.stdout.includes("open chrome://extensions, turn on Developer mode"), r.stdout);
      const left = [];
      for await (const e of Deno.readDir(`${home}/.local/share/keystand`)) left.push(e.name);
      assertEquals(left, ["extension"], "no temporary copy left behind");
    }
  } finally {
    await Deno.remove(rel, { recursive: true });
    await Deno.remove(home, { recursive: true });
  }
});

Deno.test({
  name: "install.sh: a wrong or missing checksum installs nothing",
  ignore: !supported || !(SSH_KEYGEN || OPENSSL),
}, async () => {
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

/** Run install.sh against a fake release; returns the run and whether keystand was installed. */
async function installFrom(rel: string, home: string, extra: Record<string, string> = {}) {
  const r = await sh(
    SH,
    [SCRIPT],
    env(home, {
      KEYSTAND_INSTALL_TEST: "1",
      KEYSTAND_INSTALL_TEST_BASE: `file://${rel}`,
      KEYSTAND_VERSION: VERSION,
      ...extra,
    }),
  );
  const installed = await Deno.stat(`${home}/.local/bin/keystand`).then(() => true, () => false);
  return { ...r, installed };
}

Deno.test(
  { name: "install.sh: SHA256SUMS must be signed by the pinned key, else nothing is installed", ignore: !supported },
  async () => {
    const cases: [string, Parameters<typeof fakeRelease>[0], RegExp][] = [
      ["unsigned", { sig: "none" }, /has no signature/],
      ["signed by another key", { sig: "other-key" }, /did not verify with the pinned Keystand release key/],
      ["SHA256SUMS changed after signing", { tamperSums: true }, /did not verify with the pinned Keystand release key/],
    ];
    for (const [what, opts, re] of cases) {
      const rel = await fakeRelease(opts);
      const home = await tempHome();
      try {
        const r = await installFrom(rel, home);
        assertEquals(r.code, 1, `${what}: ${r.stdout}`);
        assert(re.test(r.stderr), `${what}: ${r.stderr}`);
        assert(r.stderr.includes("not installing") && r.stderr.includes("SECURITY.md#verifying-keystand"), r.stderr);
        assert(!r.stdout.includes("Checksum OK"), `${what}: the archive is not even looked at`);
        assert(!r.installed, `${what}: nothing installed`);
      } finally {
        await Deno.remove(rel, { recursive: true });
        await Deno.remove(home, { recursive: true });
      }
    }
    // the test pins are honoured only in the file:// test mode; the real pins are the ones in the script
    const text = await Deno.readTextFile(SCRIPT);
    const uses = text.split("\n").filter((l) => /KEYSTAND_INSTALL_TEST_(SSH_KEY|SPKI)/.test(l));
    assertEquals(uses.length, 2);
    const start = text.indexOf('if [ "${KEYSTAND_INSTALL_TEST:-}" = 1 ]');
    const block = text.slice(start, text.indexOf("\n  fi\n", start));
    for (const u of uses) assert(block.includes(u), `${u} is inside the test-mode block`);
  },
);

Deno.test(
  {
    name: "install.sh: ssh-keygen alone verifies (openssl a LibreSSL without Ed25519)",
    ignore: !supported || !SSH_KEYGEN,
  },
  async () => {
    for (const sig of ["both", "ssh-only"] as Sig[]) {
      const rel = await fakeRelease({ sig });
      const home = await tempHome();
      try {
        const r = await installFrom(rel, home, { PATH: await pathWith(home, { failing: ["openssl"] }) });
        assertEquals(r.code, 0, r.stdout + r.stderr);
        assert(r.stdout.includes("checked with ssh-keygen"), r.stdout);
        assert(r.installed);
      } finally {
        await Deno.remove(rel, { recursive: true });
        await Deno.remove(home, { recursive: true });
      }
    }
  },
);

Deno.test(
  { name: "install.sh: openssl verifies when ssh-keygen can't (OpenSSH < 8.1)", ignore: !supported || !OPENSSL },
  async () => {
    for (const sig of ["both", "raw-only", "other-key"] as Sig[]) {
      const rel = await fakeRelease({ sig });
      const home = await tempHome();
      try {
        const path = await pathWith(home, { failing: ["ssh-keygen"], openssl: OPENSSL });
        const r = await installFrom(rel, home, { PATH: path });
        if (sig === "other-key") {
          assertEquals(r.code, 1, r.stdout);
          assert(r.stderr.includes("tried ssh-keygen and openssl"), r.stderr);
          assert(!r.installed);
        } else {
          assertEquals(r.code, 0, r.stdout + r.stderr);
          assert(r.stdout.includes("checked with openssl"), r.stdout);
          assert(r.installed);
        }
      } finally {
        await Deno.remove(rel, { recursive: true });
        await Deno.remove(home, { recursive: true });
      }
    }
  },
);

Deno.test({ name: "install.sh: neither verifier works: a clear refusal", ignore: !supported }, async () => {
  const rel = await fakeRelease();
  const home = await tempHome();
  try {
    const r = await installFrom(rel, home, { PATH: await pathWith(home, { failing: ["ssh-keygen", "openssl"] }) });
    assertEquals(r.code, 1, r.stdout);
    assert(r.stderr.includes("older than OpenSSH 8.1") && r.stderr.includes("not installing"), r.stderr);
    assert(!r.installed);
  } finally {
    await Deno.remove(rel, { recursive: true });
    await Deno.remove(home, { recursive: true });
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
        assert(log.includes(`https://github.com/keystandhq/keystand/releases/download/v${VERSION}/SHA256SUMS`), log);
        assert(log.includes("--proto =https") && log.includes("--proto-redir =https"), log);
        assert(!log.includes("file://"), log);
      }
      // "latest" asks github.com too
      await Deno.remove(`${home}/curl.log`).catch(() => {});
      const l = await sh(SH, [SCRIPT], { ...env(home), PATH: path });
      assertEquals(l.code, 1);
      assert(
        (await Deno.readTextFile(`${home}/curl.log`)).includes(
          "https://github.com/keystandhq/keystand/releases/latest",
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
    "KEYSTAND_INSTALL_TEST_SPKI",
    "KEYSTAND_INSTALL_TEST_SSH_KEY",
    "KEYSTAND_NO_START",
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

// ---------------------------------------------------------------------------------------------------------------
// site/install.ps1 (Windows). It can't run here (no PowerShell), so these are static checks of the text the user's
// PowerShell will run: where it connects, what it may change, what it reads, and that verification comes first.
const PS1 = `${ROOT}/site/install.ps1`;
const codeLines = (t: string) => t.split("\n").filter((l) => !l.trim().startsWith("#"));

Deno.test("install.ps1: ASCII only, no http, only github.com and keystand.dev, https everywhere", async () => {
  const t = await Deno.readTextFile(PS1);
  assert(
    [...t].every((ch) => ch.charCodeAt(0) < 128),
    "non-ASCII byte (Windows PowerShell 5.1 reads a download in the console code page)",
  );
  assert(!/http:\/\//i.test(t), "an http:// URL");
  assert(!/\bftp:\/\//i.test(t));
  const hosts = new Set([...t.matchAll(/https:\/\/([^\/\s"'`$)?#]+)/g)].map((m) => m[1]));
  for (const h of hosts) assert(["github.com", "keystand.dev"].includes(h), `host ${h}`);
  assert(hosts.has("github.com"));
  for (
    const bad of ["-SkipCertificateCheck", "ServerCertificateValidationCallback", "SecurityProtocolType]::Ssl", "Tls11"]
  ) assert(!t.includes(bad), bad);
  assert(t.includes("SecurityProtocolType]::Tls12"));
});

Deno.test("install.ps1: no administrator rights, no machine-wide change, no execution-policy change", async () => {
  const code = codeLines(await Deno.readTextFile(PS1)).join("\n");
  for (
    const bad of [
      "RunAs",
      "-Verb",
      "Set-ExecutionPolicy",
      "HKLM",
      "'Machine'",
      '"Machine"',
      "EnvironmentVariableTarget]::Machine",
      "Invoke-Expression",
      "iex ",
      "Set-MpPreference",
      "Add-MpPreference",
      "New-Service",
      "sc.exe",
      "schtasks",
      "Program Files",
      "ProgramData",
      "Unblock-File",
    ]
  ) assert(!code.includes(bad), `install.ps1 must not contain ${bad}`);
  assert(code.includes("[Microsoft.Win32.Registry]::CurrentUser"), "the user's PATH (HKCU) only");
  assert(code.includes("'Environment'") && code.includes("'User'"));
});

Deno.test("install.ps1: reads only documented environment variables", async () => {
  const t = await Deno.readTextFile(PS1);
  const used = new Set([...t.matchAll(/\$env:([A-Za-z_0-9]+)/g)].map((m) => m[1]));
  const system = [
    "USERPROFILE",
    "LOCALAPPDATA",
    "SystemRoot",
    "PROCESSOR_ARCHITECTURE",
    "PROCESSOR_ARCHITEW6432",
    "OS",
    "Path",
  ];
  const documented = ["KEYSTAND_VERSION", "KEYSTAND_INSTALL_DIR", "KEYSTAND_NO_START"];
  for (const v of used) assert(system.includes(v) || documented.includes(v), `undocumented $env:${v}`);
  const header = t.split("\n").slice(0, 30).join("\n");
  for (const v of documented) {
    assert(header.includes(`$env:${v}='`), `${v} is documented in the header, in PowerShell syntax`);
    assert(!new RegExp(`^#\\s+${v}=`, "m").test(header), `${v}=... is sh syntax, not PowerShell`);
  }
  assert(!/KEYSTAND_INSTALL_TEST/.test(t), "no test back door in the Windows installer");
});

Deno.test("install.ps1: pins the same release key as install.sh, verifies before it downloads the zip or installs", async () => {
  const t = await Deno.readTextFile(PS1), sh = await Deno.readTextFile(SCRIPT);
  const pinSh = sh.match(/^RELEASE_SSH_KEY="(ssh-ed25519 [A-Za-z0-9+/]+)"$/m)?.[1];
  const pinPs = t.match(/\$ReleaseSshKey = '(ssh-ed25519 [A-Za-z0-9+/]+)'/)?.[1];
  assert(pinSh && pinPs, "both pin a key");
  assertEquals(pinPs, pinSh);
  const at = (s: string) => t.indexOf(s);
  assert(
    at("'-Y', 'verify'") > 0 && at("'-n', 'keystand-release'") > 0,
    "ssh-keygen -Y verify, namespace keystand-release",
  );
  assert(at("did not verify") > at("'-Y', 'verify'"), "a failed verification stops the install");
  assert(
    at("has no signature") > 0 && at("needs ssh-keygen") > 0,
    "a missing signature or ssh-keygen refuses, never skips",
  );
  // order: verify, then fetch the archive, then compare its hash, then extract, then copy into place, then PATH, then start
  const order = [
    "Signature OK",
    "Get-Release $archive $false",
    "Get-FileHash",
    "ExtractToDirectory",
    "Move-Item",
    "SetValue('Path'",
    "Start-Process -FilePath (Join-Path $dir 'keystand-helper.exe')",
  ];
  let last = -1;
  for (const s of order) {
    const i = at(s);
    assert(i > last, `${s} out of order or missing`);
    last = i;
  }
  assert(
    t.includes("-WorkingDirectory $env:USERPROFILE") && t.includes("-WindowStyle Hidden"),
    "helper starts hidden in the home folder",
  );
});

Deno.test("install.ps1: the site build serves it", async () => {
  assert((await Deno.readTextFile(`${ROOT}/site/build.ts`)).includes('put("install.ps1"'));
});

Deno.test("install.ps1: a failure is a failure (exit 1 or a terminating error), never a red line and exit 0", async () => {
  const t = await Deno.readTextFile(PS1);
  const tail = t.slice(t.lastIndexOf("try {\n  Install-Keystand"));
  assert(tail.includes("exit 1") && tail.includes("throw "), tail);
});

Deno.test("install.ps1: Keystand is 'running' only when the helper it installed runs; start = keystand start", async () => {
  const code = codeLines(await Deno.readTextFile(PS1)).join("\n");
  assert(code.includes("$_.Path -ieq $helperExe"), "the running helper is matched by its path");
  assert(code.includes("Another Keystand helper is running"), "a helper from another folder is named, not counted");
  assert(code.includes("(Join-Path $dir 'keystand.exe') start"), "the same `keystand start` a person types");
  assert(!/Stop-Process[^\n]*\$others/.test(code), "another install's helper is never stopped behind your back");
});

// One sequence everywhere a new user reads it (UX review 29): extension, Allow automation, pair, tour.
Deno.test("install.sh, install.ps1, the archive README and the setup page print the same four steps", async () => {
  const { archiveReadme } = await import("../../tools/release.ts");
  const texts: Record<string, string> = {
    "install.sh": await Deno.readTextFile(SCRIPT),
    "install.ps1": await Deno.readTextFile(PS1),
    "README.txt (windows)": archiveReadme("1.2.3", "windows-x64"),
    "README.txt (linux)": archiveReadme("1.2.3", "linux-x64"),
    "homebrew": await Deno.readTextFile(`${ROOT}/packaging/homebrew/keystand.rb`),
  };
  const steps = [
    "1. Add the extension to Chrome: open chrome://extensions, turn on Developer mode (top right),",
    "click Load unpacked and pick",
    "2. On the Keystand setup page that opens, click Allow automation.",
    "pair <code>   (the code is on the setup page)",
    "4. Your first key: ",
  ];
  for (const [where, t] of Object.entries(texts)) {
    let last = -1;
    for (const s of steps) {
      const i = t.indexOf(s, last + 1);
      assert(i > last, `${where}: "${s}" missing or out of order`);
      last = i;
    }
    assert(/4\. Your first key: (\$cmd |keystand )tour/.test(t), `${where}: step 4 is keystand tour`);
  }
  const page = await Deno.readTextFile(`${ROOT}/extension/welcome.html`);
  const order = ['id="step-install"', "Allow automation", "keystand pair", "keystand tour"];
  let last = -1;
  for (const s of order) {
    const i = page.indexOf(s, last + 1);
    assert(i > last, `welcome.html: ${s} missing or out of order`);
    last = i;
  }
});

Deno.test("install.sh and the formula put the Playwright steps first where the runner is installed", async () => {
  for (const f of [SCRIPT, `${ROOT}/packaging/homebrew/keystand.rb`]) {
    const t = await Deno.readTextFile(f);
    const pw = t.indexOf("pair playwright"), ours = t.indexOf("pair <code>   (the code is on the setup page)");
    assert(pw > 0 && pw < ours, String(f));
  }
});

Deno.test("install.ps1: a scriptblock's output is wrapped in @() before .Count (StrictMode: one process is not an array)", async () => {
  const src = await Deno.readTextFile(new URL("../../site/install.ps1", import.meta.url));
  const bad = src.split("\n").filter((l) => /(^|[^@])\(\s*&\s*\$\w+\s*\)\.Count/.test(l));
  if (bad.length) throw new Error(`unwrapped: ${bad.join(" | ")}`);
});
