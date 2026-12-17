// keystand-playwright: the Playwright runner as a binary of its own, shipped beside keystand and keystand-helper, so using the
// Playwright Extension needs no checkout and no Deno. The helper starts it with one job on stdin (tools/pw_job.ts);
// `keystand pair playwright` runs `keystand-playwright ping` with the Chrome profile folder on stdin.
import "./pw_linux.ts"; // first: playwright-core probes /proc as it loads
import core from "npm:playwright-core@1.66.0";
import { main } from "./pw_job.ts";
import { connectExtension, pingJob, useCore } from "./pw_connect.ts";

useCore(core);
if (Deno.args[0] === "ping") {
  const job = pingJob(await new Response(Deno.stdin.readable).text());
  try {
    const s = await connectExtension({ ...job, timeoutMs: 25_000, retry: true });
    await s.close();
    Deno.exit(0);
  } catch {
    Deno.exit(1);
  }
} else {
  await main();
}
