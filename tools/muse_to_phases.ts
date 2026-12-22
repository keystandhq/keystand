// deno run -A tools/muse_to_phases.ts <guided-recording.jsonl>            print the phases draft (JSON)
// deno run -A tools/muse_to_phases.ts <guided-recording.jsonl> <site>     write it into recipes/phases/<site>.json: a new file, or only
//   the parts an existing file still lacks (create is never replaced), then compile with `deno task recipe-phases`.
// The delete is written as `revoke.method: "auto"` (engine 15: the engine reads the key's row itself; what the recording
// pressed is kept under `recorded` as documentation). `--named-revoke` writes the controls by name, as before.
import { phasesFromRecording, type RecRow } from "../src/core/recipe/muse_phases.ts";
import { splitPhases } from "../src/core/recipe/phases.ts";
const named = Deno.args.includes("--named-revoke");
const [file, site] = Deno.args.filter((a) => a !== "--named-revoke");
if (!file) {
  console.error("usage: muse_to_phases.ts <guided-recording.jsonl> [site]");
  Deno.exit(2);
}
const rows = Deno.readTextFileSync(file).split("\n").filter(Boolean).map((l) => JSON.parse(l) as RecRow);
const d = phasesFromRecording(rows, { revoke: named ? "named" : "auto" });
if (!site) {
  console.log(JSON.stringify(d, null, 2));
  Deno.exit(0);
}
const root = new URL("../recipes/", import.meta.url), out = new URL(`phases/${site}.json`, root);
const read = async (u: URL) => JSON.parse(await Deno.readTextFile(u));
const p = await read(out).catch(async () => {
  const flat = await read(new URL(`${site}.json`, root)).catch(() => null);
  return flat ? splitPhases(flat) : null;
});
if (!p) throw new Error(`no recipe for ${site}: start one with deno task recipe-phases --new ${site}`);
const ph = p.phases, did: string[] = [];
if (!ph.signUp.screens?.length && d.signUp.screens.length) {
  (ph.signUp.screens = d.signUp.screens, did.push("signUp.screens"));
}
if (!ph.onboarding?.length && d.onboarding.length) (ph.onboarding = d.onboarding, did.push("onboarding"));
if (!ph.create?.length && d.create.length) (ph.create = d.create, did.push("create"));
if (!ph.revoke && d.revoke) (ph.revoke = d.revoke, did.push("revoke"));
if ((!ph.deleteAccount || ph.deleteAccount.status === "not-mapped") && d.deleteAccount.status === "mapped") {
  (ph.deleteAccount = d.deleteAccount, did.push("deleteAccount"));
}
await Deno.writeTextFile(out, JSON.stringify(p, null, 2) + "\n");
console.log(`${site}: wrote ${did.join(", ") || "nothing new"}${d.notes.length ? ` (${d.notes.join("; ")})` : ""}`);
