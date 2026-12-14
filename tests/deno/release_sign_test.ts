// The release signature over SHA256SUMS (tools/release_sign.ts, tools/release.ts sign/verify): both forms verify
// under the pinned key and fail closed on a changed byte, another key, another namespace or a malformed file; the
// SSHSIG form interoperates with OpenSSH both ways; the pins in install.sh and SECURITY.md are the ones in
// RELEASE_KEYS (and the feed key's fingerprint is TRUSTED_KEYS'). Every key here is a throwaway made in the test.
import { assert, assertEquals, assertRejects } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { TRUSTED_KEYS } from "../../src/core/feed.ts";
import { fingerprint, publicB64FromSeed } from "../../tools/feed_publish.ts";
import {
  allowedSigners,
  keyForms,
  rawVerify,
  RELEASE_KEY_ENV,
  RELEASE_KEYS,
  releaseKeyFromEnv,
  signSums,
  spkiB64,
  sshFingerprint,
  sshPublicKey,
  sshsigSign,
  sshsigVerify,
  verifySums,
} from "../../tools/release_sign.ts";
import { SIG_FILES, signRelease, verifyRelease, writeSums } from "../../tools/release.ts";

const enc = new TextEncoder();

async function throwaway(keyId = "test-release") {
  const seed = crypto.getRandomValues(new Uint8Array(32));
  return { keyId, seed, publicB64: await publicB64FromSeed(seed) };
}

const SUMS = enc.encode(`${"ab".repeat(32)}  keystand-1.0.0-darwin-arm64.tar.gz\n`);

Deno.test("release sign: both forms verify under the pinned key and fail closed otherwise", async () => {
  const k = await throwaway(), other = await throwaway();
  const pins = { [k.keyId]: k.publicB64 };
  const { sshsig, raw } = await signSums(k, SUMS);
  assert(sshsig.startsWith("-----BEGIN SSH SIGNATURE-----\n") && sshsig.endsWith("-----END SSH SIGNATURE-----\n"));
  assert(sshsig.split("\n").every((l) => l.length <= 70));
  assertEquals(raw.length, 64);
  assertEquals(await verifySums(SUMS, sshsig, raw, pins), k.keyId);
  // Ed25519 is deterministic: the same key and bytes give the same signature files (a re-sign is a no-op)
  assertEquals((await signSums(k, SUMS)).sshsig, sshsig);

  const changed = enc.encode(new TextDecoder().decode(SUMS).replace("ab", "ac"));
  assertEquals(await sshsigVerify(sshsig, changed, pins), null);
  assertEquals(await rawVerify(raw, changed, pins), null);
  assertEquals(await sshsigVerify(sshsig, SUMS, { x: other.publicB64 }), null, "another pinned key");
  assertEquals(await rawVerify(raw, SUMS, { x: other.publicB64 }), null);
  assertEquals(await sshsigVerify(await sshsigSign(k, SUMS, "file"), SUMS, pins), null, "another namespace");
  assertEquals(await sshsigVerify(await sshsigSign(other, SUMS), SUMS, pins), null, "a valid sig by an unpinned key");
  for (const bad of ["", "garbage", sshsig.replace("SSH SIGNATURE", "PGP SIGNATURE"), sshsig.slice(0, 120)]) {
    assertEquals(await sshsigVerify(bad, SUMS, pins), null);
  }
  assertEquals(await rawVerify(raw.slice(0, 63), SUMS, pins), null);
  const flipped = raw.slice();
  flipped[10] ^= 1;
  assertEquals(await rawVerify(flipped, SUMS, pins), null);
  await assertRejects(() => verifySums(SUMS, sshsig, flipped, pins), "SHA256SUMS.ed25519");
  await assertRejects(() => verifySums(changed, sshsig, raw, pins), "SHA256SUMS.sig");
});

async function has(cmd: string): Promise<boolean> {
  return await new Deno.Command("sh", { args: ["-c", `command -v ${cmd}`], stdout: "null" }).output()
    .then((r) => r.success, () => false);
}

Deno.test("release sign: SSHSIG interoperates with OpenSSH's ssh-keygen -Y both ways", async () => {
  if (!(await has("ssh-keygen"))) return;
  const d = await Deno.makeTempDir({ prefix: "keystand-sshsig-" });
  try {
    await Deno.writeFile(`${d}/SHA256SUMS`, SUMS);
    // ours -> ssh-keygen -Y verify
    const k = await throwaway();
    await Deno.writeTextFile(`${d}/ours.sig`, (await signSums(k, SUMS)).sshsig);
    await Deno.writeTextFile(`${d}/allowed`, allowedSigners(k.publicB64) + "\n");
    const v = await new Deno.Command("sh", {
      args: ["-c", "ssh-keygen -Y verify -f allowed -I keystand-release -n keystand-release -s ours.sig < SHA256SUMS"],
      cwd: d,
      stdout: "piped",
      stderr: "piped",
    }).output();
    const out = new TextDecoder().decode(v.stdout) + new TextDecoder().decode(v.stderr);
    if (/Unsupported operation|unknown option|illegal option/.test(out)) return; // OpenSSH < 8.1
    assert(v.success, out);
    assert(out.includes(await sshFingerprint(k.publicB64)), `ssh-keygen prints our fingerprint: ${out}`);

    // ssh-keygen -Y sign -> ours (a throwaway OpenSSH key, no passphrase)
    const g = await new Deno.Command("ssh-keygen", {
      args: ["-q", "-t", "ed25519", "-N", "", "-C", "test", "-f", `${d}/id`],
      stdout: "null",
      stderr: "null",
    }).output();
    assert(g.success);
    const s = await new Deno.Command("ssh-keygen", {
      args: ["-Y", "sign", "-f", `${d}/id`, "-n", "keystand-release", `${d}/SHA256SUMS`],
      stdout: "null",
      stderr: "null",
    }).output();
    assert(s.success);
    const blob = atob((await Deno.readTextFile(`${d}/id.pub`)).split(" ")[1]);
    const pub = btoa(blob.slice(blob.length - 32));
    assertEquals(sshPublicKey(pub), (await Deno.readTextFile(`${d}/id.pub`)).split(" ").slice(0, 2).join(" "));
    const theirs = await Deno.readTextFile(`${d}/SHA256SUMS.sig`);
    assertEquals(await sshsigVerify(theirs, SUMS, { openssh: pub }), "openssh");
    assertEquals(await sshsigVerify(theirs, SUMS, { mine: k.publicB64 }), null);
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

Deno.test("release sign: install.sh and SECURITY.md pin exactly RELEASE_KEYS; SECURITY.md has the feed key too", async () => {
  const ids = Object.keys(RELEASE_KEYS);
  assertEquals(ids.length, 1, "one active release key (install.sh pins one; rotation is documented)");
  const f = await keyForms(ids[0], RELEASE_KEYS[ids[0]]);
  assert(/^[A-Za-z0-9+/]{43}=$/.test(f.publicB64), "a real 32-byte key is pinned, not a placeholder");
  const sh = await Deno.readTextFile(`${ROOT}/site/install.sh`);
  assert(sh.includes(`\nRELEASE_SSH_KEY="${f.sshPublicKey}"\n`), "install.sh RELEASE_SSH_KEY");
  assert(sh.includes(`\nRELEASE_SPKI="${f.spkiB64}"\n`), "install.sh RELEASE_SPKI");
  assertEquals(f.spkiB64, spkiB64(f.publicB64));
  for (const fp of [f.fingerprint, f.sshFingerprint]) assert(sh.includes(fp), `install.sh names ${fp}`);
  const ps = await Deno.readTextFile(`${ROOT}/site/install.ps1`);
  assert(ps.includes(`\n  $ReleaseSshKey = '${f.sshPublicKey}'\n`), "install.ps1 $ReleaseSshKey");
  for (const fp of [f.fingerprint, f.sshFingerprint]) assert(ps.includes(fp), `install.ps1 names ${fp}`);
  const sec = await Deno.readTextFile(`${ROOT}/SECURITY.md`);
  assert(sec.includes("## Verifying Keystand"));
  for (const x of [f.fingerprint, f.sshFingerprint, f.allowedSigners, f.publicB64]) {
    assert(sec.includes(x), `SECURITY.md has ${x}`);
  }
  for (const [id, pub] of Object.entries(TRUSTED_KEYS).filter(([id, v]) => id !== "UNSET" && v)) {
    assert(sec.includes(id) && sec.includes(await fingerprint(pub)), `SECURITY.md has the feed key ${id}`);
    assert(pub !== f.publicB64, "the release key is not the feed key");
  }
});

Deno.test("release sign: tools/release.ts signs, verifies, refuses an unpinned key, and drops stale signatures", async () => {
  const d = await Deno.makeTempDir({ prefix: "keystand-release-sign-" });
  try {
    await Deno.writeTextFile(`${d}/keystand-1.0.0-linux-x64.tar.gz`, "fake archive\n");
    await writeSums(d);
    const k = await throwaway();
    const pins = { [k.keyId]: k.publicB64 };
    await assertRejects(() => verifyRelease(d, pins), "no SHA256SUMS.sig");
    const stranger = await throwaway();
    await assertRejects(() => signRelease(d, stranger, pins), "not one of the pinned");
    assertEquals(await signRelease(d, k, pins), k.keyId);
    assertEquals(await verifyRelease(d, pins), k.keyId);
    await assertRejects(() => verifyRelease(d)); // not the real pinned key
    // a re-pack after signing (macOS signing re-tars): `sums` drops the now-stale signatures
    await Deno.writeTextFile(`${d}/keystand-1.0.0-linux-x64.tar.gz`, "re-packed\n");
    await writeSums(d);
    for (const f of SIG_FILES) assert(!(await Deno.stat(`${d}/${f}`).then(() => true, () => false)), `${f} dropped`);
    // a SHA256SUMS edited after signing fails
    await signRelease(d, k, pins);
    await Deno.writeTextFile(`${d}/SHA256SUMS`, `${"0".repeat(64)}  x.tar.gz\n`, { append: true });
    await assertRejects(() => verifyRelease(d, pins), "SHA256SUMS.sig");
  } finally {
    await Deno.remove(d, { recursive: true });
  }
});

Deno.test("release sign: KEYSTAND_RELEASE_SIGNING_KEY is one keyId:<seed>", async () => {
  const k = await throwaway("rel-a");
  const b64 = btoa(String.fromCharCode(...k.seed));
  try {
    Deno.env.delete(RELEASE_KEY_ENV);
    assertEquals(await releaseKeyFromEnv(), undefined);
    Deno.env.set(RELEASE_KEY_ENV, `rel-a:${b64}`);
    const got = await releaseKeyFromEnv();
    assertEquals([got?.keyId, got?.publicB64], ["rel-a", k.publicB64]);
    Deno.env.set(RELEASE_KEY_ENV, `rel-a:${b64},rel-b:${b64}`);
    await assertRejects(() => releaseKeyFromEnv(), "exactly one");
    Deno.env.set(RELEASE_KEY_ENV, "rel-a:not-base64");
    await assertRejects(() => releaseKeyFromEnv(), RELEASE_KEY_ENV);
  } finally {
    Deno.env.delete(RELEASE_KEY_ENV);
  }
});
