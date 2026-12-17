// Can Keystand reach Chrome with the paired token? `keystand pair playwright` runs this after saving it. Opens one tab and closes it.
// stdin: the Chrome profile folder, or {"profile","chromeDir"?,"token"?} (a token to try before it is bound to that profile).
// Exit 0 connected, 1 not. Prints nothing.
import { connectExtension, pingJob } from "./pw_connect.ts";

const job = pingJob(await new Response(Deno.stdin.readable).text());
try {
  const s = await connectExtension({ ...job, timeoutMs: 25_000 });
  await s.close();
  Deno.exit(0);
} catch {
  Deno.exit(1);
}
