// The sign-in policy a get job carries (docs/agent-sign-in.md#settings): the global config's "policy", then the routed
// Chrome profile's own values ("profilePolicy"; none when the job isn't routed to a profile), tightened by the
// project's .keystand.json. Anything broken fails closed (everything off). Port of keystand-py job_policy.
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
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
    const proj = start ? (await loadProject(await projectRoot(start))).policy : undefined;
    return pulled ? P.forPuller(d, profile, proj) : P.forConfig(d, profile, proj);
  } catch {
    return P.deny();
  }
}
