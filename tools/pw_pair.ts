// deno run -A tools/pw_pair.ts          read the Playwright Extension's token at a prompt that shows nothing and keep it in the Keychain
// deno run -A tools/pw_pair.ts --forget  remove it
// The token lets a local program drive the signed-in Chrome without the extension's connect click: run this yourself, in your own
// terminal, never through an agent.
import { forgetKeychainToken, keychainToken, saveKeychainToken } from "./pw_connect.ts";

if (Deno.args.includes("--forget")) {
  console.log((await forgetKeychainToken()) ? "forgotten" : "nothing stored");
  Deno.exit(0);
}
if (Deno.args.includes("--status")) {
  console.log((await keychainToken()) ? "a token is stored" : "no token stored");
  Deno.exit(0);
}
if (!Deno.stdin.isTerminal()) {
  console.error("pw_pair: run this in your own terminal (it asks for the token with nothing shown)");
  Deno.exit(2);
}
console.log("In Chrome open the Playwright Extension and copy its token. Paste it here (nothing shows), then Enter:");
Deno.stdin.setRaw(true);
let token = "";
const buf = new Uint8Array(1024);
for (let done = false; !done;) {
  const n = await Deno.stdin.read(buf);
  if (n === null) break;
  for (const ch of new TextDecoder().decode(buf.subarray(0, n))) {
    if (ch === "\r" || ch === "\n") done = true;
    else if (ch === "\u0003") {
      Deno.stdin.setRaw(false);
      Deno.exit(130);
    } else if (ch === "\u007f") token = token.slice(0, -1);
    else token += ch;
  }
}
Deno.stdin.setRaw(false);
console.log("");
if (!token.trim()) {
  console.error("nothing entered");
  Deno.exit(1);
}
console.log(
  (await saveKeychainToken(token.trim()))
    ? "stored in the Keychain (service keystand-pw-extension-token)"
    : "could not store it (the token has a space or a quote in it?)",
);
