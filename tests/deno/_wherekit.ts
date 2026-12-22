// Shared by scan_test.ts, where_test.ts: fake keys, the "no key piece in output" check, git in a temp repo.
import { assert } from "./_assert.ts";
import { runEnv } from "./_helpers.ts";

const hexu = () => crypto.randomUUID().replaceAll("-", "");
export const KEY = "kgw_" + hexu() + "Q7" + hexu().slice(0, 10);
export const KEY2 = "kgw_" + hexu() + "R8" + hexu().slice(0, 10);

/** flow.key_hint: at most 8 leading + 4 trailing characters, whatever the prefix */
export function keyHint(key: string, _prefix = ""): string {
  const cp = [...key];
  if (cp.length < 20) return `(${cp.length} chars)`;
  return `${cp.slice(0, 8).join("")}…${cp.slice(-4).join("")}`;
}

/** The value and long chunks of it: none may appear in output. */
export function assertClean(...texts: string[]) {
  for (const t of texts) {
    for (const k of [KEY, KEY2]) {
      for (const p of [k, k.slice(4, -4), k.slice(10, 30), k.slice(-16)]) assert(!t.includes(p), "a key piece leaked");
    }
  }
}

export async function gitIn(d: string, ...args: string[]) {
  const r = await runEnv("git", ["-C", d, ...args], {
    PATH: Deno.env.get("PATH") ?? "/usr/bin:/bin",
    HOME: d,
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
    GIT_CONFIG_NOSYSTEM: "1",
  }, d);
  if (r.code !== 0) throw new Error(r.stderr);
}
