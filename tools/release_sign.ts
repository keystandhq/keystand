// Sign and verify a release's SHA256SUMS with the release key (Ed25519, zero dependencies: WebCrypto). Used by
// tools/release.ts (`sign`, `verify`, `keygen`, `pins`); site/install.sh verifies the same files with stock tools.
//
// A release carries two signatures over the exact bytes of SHA256SUMS, made by the same key:
//   SHA256SUMS.sig      an OpenSSH "SSHSIG" signature (namespace keystand-release): `ssh-keygen -Y verify`
//                       (OpenSSH >= 8.1: every macOS since 10.15, Ubuntu >= 20.04, Debian >= 11, RHEL >= 9)
//   SHA256SUMS.ed25519  the plain Ed25519 signature, 64 raw bytes: `openssl pkeyutl -verify -rawin` (OpenSSL
//                       >= 1.1.1; macOS's LibreSSL can't do Ed25519, which is why the SSHSIG one exists)
// The pinned public key lives in RELEASE_KEYS below and, in the two derived forms, in site/install.sh
// (tests/deno/release_sign_test.ts keeps them equal). The private seed is never in the repo: it comes from
// KEYSTAND_RELEASE_SIGNING_KEY ("keyId:<base64 seed>") or a key file (--key-file, default
// ~/.keystand/release-signing.private.json), the same two ways as the feed key (tools/feed_publish.ts).
// The release key is a different key from the feed key: one leaking doesn't let anyone sign the other.
import { b64decodeStrict, ed25519Verify, FeedError } from "../src/core/feed.ts";
import { b64encode, type FeedKey, fingerprint, signBundle, signingKeysFromEnv } from "./feed_publish.ts";

/** {keyId: base64 raw 32-byte public key}: the keys a release may be signed with (rotation: list both). */
export const RELEASE_KEYS: Record<string, string> = {
  // keystand-release-1: made 2026-12-09 with `deno task release keygen` (seed in the maintainer's
  // ~/.keystand/release-signing.private.json, never committed); fingerprint
  // sha256:651b:34ee:eabf:d6d6:3583:423b:c700:70e7, OpenSSH SHA256:DNPc+b9nSfBCeIa7uZ7KmQD3l4PQzfLK942FaAraLw0.
  // Rotate: keygen a new id, list both here, sign with the new one, change install.sh's pins, drop the old id.
  "keystand-release-1": "33TfWwnhSH9gUCeTq7jGyNXwKzpF2leg4d+7BRv5XRg=",
};
export const SSHSIG_NAMESPACE = "keystand-release";
export const SIGNER = "keystand-release";
export const RELEASE_KEY_ENV = "KEYSTAND_RELEASE_SIGNING_KEY";

const enc = new TextEncoder();

function u32(n: number): Uint8Array {
  return Uint8Array.of(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** SSH wire "string": uint32 length + bytes. */
function sshString(b: Uint8Array | string): Uint8Array {
  const bytes = typeof b === "string" ? enc.encode(b) : b;
  return concat(u32(bytes.length), bytes);
}

function rawPub(publicB64: string): Uint8Array {
  const pub = b64decodeStrict(publicB64);
  if (pub.length !== 32) throw new FeedError("an Ed25519 public key is 32 raw bytes");
  return pub;
}

/** The OpenSSH public key blob and line: "ssh-ed25519 AAAA…". */
export function sshPublicKey(publicB64: string): string {
  return `ssh-ed25519 ${b64encode(concat(sshString("ssh-ed25519"), sshString(rawPub(publicB64))))}`;
}

/** One allowed_signers line for `ssh-keygen -Y verify -f FILE -I keystand-release -n keystand-release`. */
export function allowedSigners(publicB64: string): string {
  return `${SIGNER} namespaces="${SSHSIG_NAMESPACE}" ${sshPublicKey(publicB64)}`;
}

// RFC 8410 SubjectPublicKeyInfo for Ed25519: these 12 bytes, then the 32-byte key.
const SPKI_PREFIX = Uint8Array.of(0x30, 0x2a, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x03, 0x21, 0x00);

/** The base64 of the 44-byte DER SubjectPublicKeyInfo: the one body line of an OpenSSL PEM public key. */
export function spkiB64(publicB64: string): string {
  return b64encode(concat(SPKI_PREFIX, rawPub(publicB64)));
}

export function spkiPem(publicB64: string): string {
  return `-----BEGIN PUBLIC KEY-----\n${spkiB64(publicB64)}\n-----END PUBLIC KEY-----\n`;
}

/** OpenSSH's fingerprint (what `ssh-keygen -l` and `-Y verify` print): SHA256:<unpadded base64>. */
export async function sshFingerprint(publicB64: string): Promise<string> {
  const blob = concat(sshString("ssh-ed25519"), sshString(rawPub(publicB64)));
  const d = new Uint8Array(await crypto.subtle.digest("SHA-256", blob as BufferSource));
  return `SHA256:${b64encode(d).replace(/=+$/, "")}`;
}

/** Every form of one pinned key, for install.sh, SECURITY.md and a human comparing by eye. */
export async function keyForms(keyId: string, publicB64: string) {
  return {
    keyId,
    publicB64,
    fingerprint: await fingerprint(publicB64), // the same "sha256:…" form the feed key's is given in
    sshFingerprint: await sshFingerprint(publicB64),
    sshPublicKey: sshPublicKey(publicB64),
    allowedSigners: allowedSigners(publicB64),
    spkiB64: spkiB64(publicB64),
  };
}

/** PROTOCOL.sshsig: the bytes the Ed25519 signature covers (magic, namespace, reserved, hash alg, H(message)). */
async function sshsigSignedData(message: Uint8Array, namespace: string): Promise<Uint8Array> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-512", message as BufferSource));
  return concat(enc.encode("SSHSIG"), sshString(namespace), sshString(""), sshString("sha512"), sshString(h));
}

async function edSign(key: FeedKey, data: Uint8Array): Promise<Uint8Array> {
  const { sigText } = await signBundle(data, [key]);
  return b64decodeStrict(JSON.parse(sigText).sigs[0].sig);
}

/** An armored OpenSSH signature ("-----BEGIN SSH SIGNATURE-----"), byte-for-byte what `ssh-keygen -Y sign` makes. */
export async function sshsigSign(key: FeedKey, message: Uint8Array, namespace = SSHSIG_NAMESPACE): Promise<string> {
  const sig = await edSign(key, await sshsigSignedData(message, namespace));
  const blob = concat(
    enc.encode("SSHSIG"),
    u32(1),
    sshString(concat(sshString("ssh-ed25519"), sshString(rawPub(key.publicB64)))),
    sshString(namespace),
    sshString(""),
    sshString("sha512"),
    sshString(concat(sshString("ssh-ed25519"), sshString(sig))),
  );
  const b64 = b64encode(blob);
  const lines = b64.match(/.{1,70}/g) ?? [];
  return `-----BEGIN SSH SIGNATURE-----\n${lines.join("\n")}\n-----END SSH SIGNATURE-----\n`;
}

/** Read one SSH wire string at o; throws on a short buffer. */
function readString(b: Uint8Array, o: number): [Uint8Array, number] {
  if (o + 4 > b.length) throw new FeedError("truncated SSH signature");
  const n = ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  if (o + 4 + n > b.length) throw new FeedError("truncated SSH signature");
  return [b.subarray(o + 4, o + 4 + n), o + 4 + n];
}

const dec = new TextDecoder();

/** The keyId whose pinned key made this armored SSHSIG over message, or null. Strict: one format, our namespace. */
export async function sshsigVerify(
  armored: string,
  message: Uint8Array,
  keys: Record<string, string> = RELEASE_KEYS,
  namespace = SSHSIG_NAMESPACE,
): Promise<string | null> {
  const m = armored.trim().match(/^-----BEGIN SSH SIGNATURE-----\n([A-Za-z0-9+/=\n]+)\n-----END SSH SIGNATURE-----$/);
  if (!m) return null;
  let blob: Uint8Array;
  try {
    blob = b64decodeStrict(m[1].replaceAll("\n", ""));
    if (dec.decode(blob.subarray(0, 6)) !== "SSHSIG") return null;
    if (blob[6] !== 0 || blob[7] !== 0 || blob[8] !== 0 || blob[9] !== 1) return null;
    let o = 10, pk, ns, reserved, alg, sigBlob;
    [pk, o] = readString(blob, o);
    [ns, o] = readString(blob, o);
    [reserved, o] = readString(blob, o);
    [alg, o] = readString(blob, o);
    [sigBlob, o] = readString(blob, o);
    if (o !== blob.length || dec.decode(ns) !== namespace || reserved.length || dec.decode(alg) !== "sha512") {
      return null;
    }
    let p = 0, kt, kb, st, sb;
    [kt, p] = readString(pk, 0);
    [kb, p] = readString(pk, p);
    if (p !== pk.length || dec.decode(kt) !== "ssh-ed25519" || kb.length !== 32) return null;
    [st, p] = readString(sigBlob, 0);
    [sb, p] = readString(sigBlob, p);
    if (p !== sigBlob.length || dec.decode(st) !== "ssh-ed25519" || sb.length !== 64) return null;
    const keyB64 = b64encode(kb);
    const keyId = Object.keys(keys).find((k) => keys[k] === keyB64);
    if (!keyId) return null;
    return await ed25519Verify(kb, await sshsigSignedData(message, namespace), sb) ? keyId : null;
  } catch {
    return null;
  }
}

/** The keyId whose pinned key made this raw 64-byte Ed25519 signature over message, or null. */
export async function rawVerify(
  sig: Uint8Array,
  message: Uint8Array,
  keys: Record<string, string> = RELEASE_KEYS,
): Promise<string | null> {
  if (sig.length !== 64) return null;
  for (const [keyId, pub] of Object.entries(keys)) {
    try {
      if (await ed25519Verify(rawPub(pub), message, sig)) return keyId;
    } catch { /* a malformed pin verifies nothing */ }
  }
  return null;
}

/** Both signature files for SHA256SUMS bytes. */
export async function signSums(key: FeedKey, sums: Uint8Array): Promise<{ sshsig: string; raw: Uint8Array }> {
  return { sshsig: await sshsigSign(key, sums), raw: await edSign(key, sums) };
}

/** Both signatures must verify under a pinned key, else throws (fail closed). Returns the signing keyId. */
export async function verifySums(
  sums: Uint8Array,
  sshsig: string,
  raw: Uint8Array,
  keys: Record<string, string> = RELEASE_KEYS,
): Promise<string> {
  const a = await sshsigVerify(sshsig, sums, keys);
  if (!a) throw new FeedError("SHA256SUMS.sig is not a valid signature by a pinned release key");
  const b = await rawVerify(raw, sums, keys);
  if (!b) throw new FeedError("SHA256SUMS.ed25519 is not a valid signature by a pinned release key");
  return a;
}

/** KEYSTAND_RELEASE_SIGNING_KEY ("keyId:<seed>"): exactly one key, or none. */
export async function releaseKeyFromEnv(): Promise<FeedKey | undefined> {
  const keys = await signingKeysFromEnv([RELEASE_KEY_ENV]);
  if (keys.length > 1) throw new FeedError(`${RELEASE_KEY_ENV} must hold exactly one key`);
  return keys[0];
}
