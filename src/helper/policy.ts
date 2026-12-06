// The sign-in policy a get job carries (docs/agent-sign-in.md#settings): the global config's "policy", tightened by
// the project's .keystand.json. Anything broken fails closed (everything off). Port of keystand-py job_policy.
import * as fs from "../core/fs.ts";
import { join } from "../core/path.ts";
import { loadProject } from "../core/config.ts";
import { projectRoot } from "./flow.ts";
import * as P from "../core/policy.ts";

export async function jobPolicy(home: string, start: string | null): Promise<P.Policy> {
  try {
    const f = join(home, "config.json");
    const d = (await fs.exists(f)) ? JSON.parse(await fs.readText(f)) : {};
    if (typeof d !== "object" || d === null || Array.isArray(d)) return P.deny();
    const g = d.policy;
    const proj = start ? (await loadProject(await projectRoot(start))).policy : undefined;
    return P.forJob(g, proj);
  } catch {
    return P.deny();
  }
}
