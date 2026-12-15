// Reads `doppler configs tokens create --json` on stdin (tools/live_stores.sh), writes the token to the 0600 file named
// in the first argument and prints only the token's slug (which revokes it on exit). Never prints the token; prints
// nothing when the answer has no token, so the caller skips Doppler.
const d = JSON.parse(await new Response(Deno.stdin.readable).text());
const key = typeof d?.key === "string" ? d.key : typeof d?.token === "string" ? d.token : "";
if (key && typeof d?.slug === "string") {
  Deno.writeTextFileSync(Deno.args[0], key, { mode: 0o600 });
  console.log(d.slug);
}
