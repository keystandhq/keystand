// Sign (and check) the Keystand recipe feed. Zero dependencies: Ed25519 is WebCrypto.
//
//   deno task sign-bundle keygen --key-id k2026a [--out k2026a.seed]
//       Make a signing key OFFLINE. Writes "keyId:<base64 seed>" to --out (0600) and prints the public key to paste
//       into TRUSTED_KEYS (src/core/feed.ts and extension/bundled.js). Store the seed file's content in a password
//       manager and in the KEYSTAND_FEED_SIGNING_KEY secret (GitHub Environment `publish`), then delete the file.
//
//   KEYSTAND_FEED_SIGNING_KEY="k2026a:<seed>[,k2027a:<seed>]" deno task sign-bundle sign dist/recipes.json
//       Writes dist/recipes.json.sig, one signature per key (rotation: sign with old and new).
//
//   deno task sign-bundle verify dist/recipes.json [--sig F] [--pub k2026a:<base64 pub>]...
//       Verify with src/core/feed.ts verifyBundle (signature + every recipe hash) against --pub keys (default: the
//       pinned TRUSTED_KEYS). `node tools/verify_bundle.js` is the second, independent verifier (the extension's).
//
//   deno task sign-bundle pubkey   # public key(s) for the seed(s) in KEYSTAND_FEED_SIGNING_KEY (else KEYRACK_/KEYGAL_)
//
// The bundle itself: `keystand recipe bundle --out dist` (or tools/feed_publish.ts, which bundles and signs in one go).
import { FeedError, verifyBundle } from "../src/core/feed.ts";
import { dumps } from "../src/core/pyjson.ts";
import { b64encode, publicB64FromSeed, signBundle, signingKeysFromEnv } from "./feed_publish.ts";

function opt(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

export async function main(args: string[], print = console.log): Promise<number> {
  const [cmd, ...rest] = args;
  const pos = rest.filter((a, i) =>
    !a.startsWith("--") && !["--out", "--sig", "--pub", "--key-id"].includes(rest[i - 1])
  );
  switch (cmd) {
    case "keygen": {
      const keyId = opt(rest, "--key-id");
      if (!keyId) throw new FeedError("keygen needs --key-id");
      const out = opt(rest, "--out") ?? `${keyId}.seed`;
      const seed = crypto.getRandomValues(new Uint8Array(32));
      let f: Deno.FsFile;
      try {
        f = await Deno.open(out, { write: true, createNew: true, mode: 0o600 });
      } catch (e) {
        if (e instanceof Deno.errors.AlreadyExists) throw new FeedError(`${out} exists; refusing to overwrite`);
        throw e;
      }
      try {
        await f.write(new TextEncoder().encode(`${keyId}:${b64encode(seed)}\n`));
      } finally {
        f.close();
      }
      print(`private seed written to ${out} (chmod 600). Move it to your password manager and the`);
      print("KEYSTAND_FEED_SIGNING_KEY secret, then delete the file. Public key for TRUSTED_KEYS:");
      print(dumps({ [keyId]: await publicB64FromSeed(seed) }));
      return 0;
    }
    case "pubkey": {
      const keys = await signingKeysFromEnv();
      print(dumps(Object.fromEntries(keys.map((k) => [k.keyId, k.publicB64]))));
      return 0;
    }
    case "sign": {
      const bundle = pos[0];
      if (!bundle) throw new FeedError("sign needs the bundle path");
      const keys = await signingKeysFromEnv();
      if (!keys.length) throw new FeedError("KEYSTAND_FEED_SIGNING_KEY is not set");
      const { sigText } = await signBundle(await Deno.readFile(bundle), keys);
      const out = opt(rest, "--out") ?? `${bundle}.sig`;
      await Deno.writeTextFile(out, sigText);
      print(`signed ${bundle} with ${keys.map((k) => k.keyId).join(", ")} -> ${out}`);
      return 0;
    }
    case "verify": {
      const bundle = pos[0];
      if (!bundle) throw new FeedError("verify needs the bundle path");
      const pubs = rest.flatMap((a, i) => rest[i - 1] === "--pub" ? [a] : []);
      const trusted = pubs.length
        ? Object.fromEntries(pubs.map((p) => [p.slice(0, p.indexOf(":")), p.slice(p.indexOf(":") + 1)]))
        : undefined;
      const sig = await Deno.readTextFile(opt(rest, "--sig") ?? `${bundle}.sig`);
      let b;
      try {
        b = await verifyBundle(await Deno.readFile(bundle), sig, trusted);
      } catch (e) {
        throw new FeedError(`verify FAILED: ${(e as Error).message}`);
      }
      print(`verified version ${b.version} (${Object.keys(b.recipes).length} recipes)`);
      return 0;
    }
  }
  throw new FeedError("usage: sign_bundle.ts keygen|sign|verify|pubkey (see the top of tools/sign_bundle.ts)");
}

if (import.meta.main) {
  try {
    Deno.exit(await main(Deno.args));
  } catch (e) {
    if (!(e instanceof FeedError)) throw e;
    console.error(`sign_bundle: ${e.message}`);
    Deno.exit(1);
  }
}
