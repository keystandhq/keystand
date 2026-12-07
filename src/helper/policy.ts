// The sign-in policy a get job carries (docs/agent-sign-in.md#settings): the global config's "policy", then the routed
// Chrome profile's own values ("profilePolicy"; none when the job isn't routed to a profile), tightened by the
// project's .keystand.json. Anything broken fails closed (everything off). Port of keystand-py job_policy.
import * as fs from "../core/fs.ts";
import { join, resolve as resolvePath } from "../core/path.ts";
import { loadProject } from "../core/config.ts";
import { projectRoot } from "./flow.ts";
import * as P from "../core/policy.ts";

export async function jobPolicy(
  home: string,
  start: string | null,
  profile: string | null = null,
  pulled = false,
): Promise<P.Policy> {
  try {
    const f = join(home, "config.json");
    const d = (await fs.exists(f)) ? JSON.parse(await fs.readText(f)) : {};
    let proj: unknown = undefined;
    if (start) {
      // The project the command ran in: allow its folder through the fs guard first, as Project.at does; without
      // this every read was FsDenied and the whole policy failed closed (sign-in refused despite the settings).
      fs.allow(resolvePath(start));
      const root = await projectRoot(start);
      fs.allow(root);
      proj = (await loadProject(root)).policy;
    }
    return pulled ? P.forPuller(d, profile, proj) : P.forConfig(d, profile, proj);
  } catch (e) {
    console.error(`keystand: sign-in policy failed closed (${(e as Error)?.constructor?.name ?? "Error"})`);
    return P.deny();
  }
}
