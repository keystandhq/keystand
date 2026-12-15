// Build extension/injection.js (global KRI) from src/core/injection.ts, with the same bundler wrapper as the other
// extension scripts (tools/build_extension.ts `build`). Kept as its own script so the prompt-injection module can be
// rebuilt without touching the main TARGETS list:  deno run -A tools/build_injection.ts [--check]
// tests/deno/injection_test.ts runs the --check (the committed file must be current); tests/injection.test.js runs it.
import { build } from "./build_extension.ts";

const ROOT = new URL("..", import.meta.url).pathname;
export const INJECTION_TARGET: [string, string, string[], string] = [
  "src/core/injection.ts",
  "extension/injection.js",
  [
    "UNTRUSTED_NOTICE",
    "stripInvisible",
    "canon",
    "instructionHits",
    "classifyText",
    "envelope",
    "sanitizeSnapshot",
    "learnStepProblem",
    "scoreRecipe",
    "keyProblem",
    "shortKeyRegexMin",
    "shortKeyFits",
    "pickKey",
    "webmcpToolProblem",
    "briefTextHits",
    "hiddenTextProbe",
  ],
  "KRI",
];

/** The bundle text (what extension/injection.js must contain). */
export async function buildInjection(): Promise<string> {
  const [src, , names, ns] = INJECTION_TARGET;
  return await build(src, names, ns);
}

if (import.meta.main) {
  const js = await buildInjection();
  const path = `${ROOT}${INJECTION_TARGET[1]}`;
  let cur = "";
  try {
    cur = await Deno.readTextFile(path);
  } catch { /* new file */ }
  if (Deno.args.includes("--check")) {
    if (cur !== js) {
      console.error(`${INJECTION_TARGET[1]} is out of date: run deno run -A tools/build_injection.ts`);
      Deno.exit(1);
    }
    console.log(`${INJECTION_TARGET[1]} up to date`);
  } else if (cur !== js) {
    await Deno.writeTextFile(path, js);
    console.log(`wrote ${INJECTION_TARGET[1]}`);
  } else console.log(`${INJECTION_TARGET[1]} up to date`);
}
