// Can Keystand reach Chrome with the paired token? `keystand pair playwright` runs this after saving it. Opens one tab and closes it.
// stdin: the Chrome profile folder. Exit 0 connected, 1 not. Prints nothing.
import { connectExtension } from "./pw_connect.ts";

const profile = (await new Response(Deno.stdin.readable).text()).trim();
try {
  const s = await connectExtension({ profileDirectory: profile, timeoutMs: 25_000 });
  await s.close();
  Deno.exit(0);
} catch {
  Deno.exit(1);
}
