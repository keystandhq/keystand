// The release signature check over a release's SHA256SUMS (Ed25519, WebCrypto, no dependencies): the pinned
// release keys and the two verifiers. Shared by the release tool (tools/release_sign.ts re-exports all of it, and
// signs) and by `keystand update --install` (src/core/self_update.ts), so there is one list of pinned keys.
// site/install.sh and install.ps1 pin the same key in their own forms (tests/deno/release_sign_test.ts).
import { b64decodeStrict, ed25519Verify, FeedError } from "./feed.ts";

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

export const enc = new TextEncoder();

export function u32(n: number): Uint8Array {
  return Uint8Array.of(n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255);
}

export function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** SSH wire "string": uint32 length + bytes. */
export function sshString(b: Uint8Array | string): Uint8Array {
  const bytes = typeof b === "string" ? enc.encode(b) : b;
  return concat(u32(bytes.length), bytes);
}

export function rawPub(publicB64: string): Uint8Array {
  const pub = b64decodeStrict(publicB64);
  if (pub.length !== 32) throw new FeedError("an Ed25519 public key is 32 raw bytes");
  return pub;
}

/** Standard base64 (with padding) of bytes. */
export function b64(b: Uint8Array): string {
  let s = "";
  for (const x of b) s += String.fromCharCode(x);
  return btoa(s);
}

/** PROTOCOL.sshsig: the bytes the Ed25519 signature covers (magic, namespace, reserved, hash alg, H(message)). */
export async function sshsigSignedData(message: Uint8Array, namespace: string): Promise<Uint8Array> {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-512", message as BufferSource));
  return concat(enc.encode("SSHSIG"), sshString(namespace), sshString(""), sshString("sha512"), sshString(h));
}

/** Read one SSH wire string at o; throws on a short buffer. */
export function readString(b: Uint8Array, o: number): [Uint8Array, number] {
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
    const keyB64 = b64(kb);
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
