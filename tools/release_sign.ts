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
import { b64decodeStrict, FeedError } from "../src/core/feed.ts";
import {
  concat,
  rawPub,
  RELEASE_KEYS,
  SIGNER,
  SSHSIG_NAMESPACE,
  sshsigSignedData,
  sshString,
  u32,
} from "../src/core/release_verify.ts";
export {
  rawVerify,
  RELEASE_KEYS,
  SIGNER,
  SSHSIG_NAMESPACE,
  sshsigVerify,
  verifySums,
} from "../src/core/release_verify.ts";
import { b64encode, type FeedKey, fingerprint, signBundle, signingKeysFromEnv } from "./feed_publish.ts";

export const RELEASE_KEY_ENV = "KEYSTAND_RELEASE_SIGNING_KEY";

const enc = new TextEncoder();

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

/** Both signature files for SHA256SUMS bytes. */
export async function signSums(key: FeedKey, sums: Uint8Array): Promise<{ sshsig: string; raw: Uint8Array }> {
  return { sshsig: await sshsigSign(key, sums), raw: await edSign(key, sums) };
}

/** KEYSTAND_RELEASE_SIGNING_KEY ("keyId:<seed>"): exactly one key, or none. */
export async function releaseKeyFromEnv(): Promise<FeedKey | undefined> {
  const keys = await signingKeysFromEnv([RELEASE_KEY_ENV]);
  if (keys.length > 1) throw new FeedError(`${RELEASE_KEY_ENV} must hold exactly one key`);
  return keys[0];
}
