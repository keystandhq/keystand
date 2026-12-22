// The Python build's answers, frozen when it was removed (keystand-py at commit 2ce80ba, its last). Each file in
// tests/fixtures/golden/<test>.json maps "<oracle command>:<digest of one input>" to what Python answered for exactly
// that input. A test looks its inputs up: an input that changed since the freeze (an edited repo recipe, say) has no
// frozen answer and is not compared; inputs built only from the test's own constants and fixtures always have one.
// When a behaviour change is intended, edit the frozen answer by hand (the diff then shows what changed and why).
import { asPython } from "./_assert.ts";
import { FIX } from "./_helpers.ts";
import { canonical, sha256Hex } from "../../src/core/pyjson.ts";

/** One spelling (Keystand/Keyrack, as assertEquals compares) and canonical JSON. */
function fold(x: unknown): unknown {
  if (typeof x === "string") return asPython(x);
  if (Array.isArray(x)) return x.map(fold);
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [asPython(k), fold(v)]));
  return x === undefined ? null : x;
}
export const digest = async (x: unknown): Promise<string> => (await sha256Hex(canonical(fold(x)))).slice(0, 16);

const cache = new Map<string, Record<string, unknown>>();
function table(file: string): Record<string, unknown> {
  let t = cache.get(file);
  if (!t) {
    t = JSON.parse(Deno.readTextFileSync(`${FIX}/golden/${file}.json`)).answers as Record<string, unknown>;
    cache.set(file, t);
  }
  return t;
}

/** The frozen answer for each input (undefined: none, the input changed since the freeze). */
export async function frozenEach<T = any>(file: string, cmd: string, inputs: unknown[]): Promise<(T | undefined)[]> {
  const t = table(file);
  const out: (T | undefined)[] = [];
  for (const i of inputs) {
    const k = `${cmd}:${await digest(i)}`;
    out.push(t[k] as T | undefined);
  }
  return out;
}

/** frozenEach for inputs that never change (the test's own constants and fixtures): every answer must be there. */
export async function frozenAll<T = any>(file: string, cmd: string, inputs: unknown[]): Promise<T[]> {
  const out = await frozenEach<T>(file, cmd, inputs);
  const missing = out.findIndex((x) => x === undefined);
  if (missing >= 0) {
    throw new Error(`${file}: no frozen ${cmd} answer for input #${missing}; did the test's fixed inputs change?`);
  }
  return out as T[];
}
