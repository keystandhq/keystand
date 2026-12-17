// The sign-in policy a get job carries (docs/agent-sign-in.md#settings): the global config's "policy", then the routed
// Chrome profile's own values ("profilePolicy"; none when the job isn't routed to a profile), tightened by the
// project's .keystand.json. Anything broken fails closed (everything off). Port of keystand-py job_policy.
import * as fs from "../core/fs.ts";
import { join, resolve as resolvePath } from "../core/path.ts";
import { loadProject } from "../core/config.ts";
import { projectRoot } from "./flow.ts";
import * as P from "../core/policy.ts";
import { extensionAgeConfirmed, terminalAgeConfirmed } from "./consent.ts";

/** The policy plus `age_confirmed`: not a setting. True only when the person's own recorded consent has the "I am 18
 * or older" statement: this Chrome profile's automation-3 row (an extension job), or the terminal-2 row (the Playwright
 * way, `pulled` false). Nothing in config.json, .keystand.json or the environment can set it. */
export type JobPolicy = P.Policy & { age_confirmed: boolean };

export async function jobPolicy(
  home: string,
  start: string | null,
  profile: string | null = null,
  pulled = false,
): Promise<JobPolicy> {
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
    const pol = pulled ? P.forPuller(d, profile, proj) : P.forConfig(d, profile, proj);
    const age_confirmed = pulled ? await extensionAgeConfirmed(home, profile) : await terminalAgeConfirmed(home);
    return { ...pol, age_confirmed };
  } catch (e) {
    console.error(`keystand: sign-in policy failed closed (${(e as Error)?.constructor?.name ?? "Error"})`);
    return { ...P.deny(), age_confirmed: false };
  }
}
