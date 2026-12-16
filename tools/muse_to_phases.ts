// deno run -A tools/muse_to_phases.ts <guided-recording.jsonl>   prints the phases draft (JSON) for recipes/phases/<site>.json
import { phasesFromRecording, type RecRow } from "../src/core/recipe/muse_phases.ts";
const file = Deno.args[0];
if (!file) {
  console.error("usage: muse_to_phases.ts <guided-recording.jsonl>");
  Deno.exit(2);
}
const rows = Deno.readTextFileSync(file).split("\n").filter(Boolean).map((l) => JSON.parse(l) as RecRow);
console.log(JSON.stringify(phasesFromRecording(rows), null, 2));
