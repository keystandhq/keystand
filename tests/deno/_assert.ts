// Minimal assertions (no @std dependency).
import { canonical } from "../../src/core/pyjson.ts";

export class AssertionError extends Error {}

export function assert(cond: unknown, msg = "assertion failed"): asserts cond {
  if (!cond) throw new AssertionError(msg);
}

/** The frozen goldens (tests/fixtures/golden/) hold what the removed Python build (`keystand-py`, `keyrack` before
 * its rename) answered. Both renames to Keystand change only names (messages, schema names like keystand.result/1, the data
 * dir, the project file, recipe v2 step names and extras keys), so strings AND object keys are compared in one
 * spelling, the Keyrack one: this works against a Python build on either side of its rename. The naming itself is
 * asserted in binary_test.ts, mcp_test.ts, core_test.ts and compat_test.ts. */
export const asPython = (s: string) =>
  s.replaceAll("keystand-py", "keyrack").replaceAll("keystand", "keyrack").replaceAll("Keystand", "Keyrack")
    .replaceAll("KEYSTAND", "KEYRACK");

export function norm(x: unknown): unknown {
  if (typeof x === "string") return asPython(x);
  if (x instanceof Set) return { __set: [...x].map(norm).sort((a, b) => canonical(a) < canonical(b) ? -1 : 1) };
  if (x instanceof Map) return { __map: [...x].map(([k, v]) => [norm(k), norm(v)]) };
  if (Array.isArray(x)) return x.map(norm);
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [asPython(k), norm(v)]));
  return x === undefined ? null : x;
}

export function assertEquals(actual: unknown, expected: unknown, msg = ""): void {
  const a = canonical(norm(actual)), e = canonical(norm(expected));
  if (a !== e) throw new AssertionError(`${msg ? msg + ": " : ""}not equal\n  actual:   ${a}\n  expected: ${e}`);
}

export async function assertRejects(fn: () => Promise<unknown>, match?: string): Promise<void> {
  try {
    await fn();
  } catch (e) {
    if (match && !String((e as Error).message).includes(match)) {
      throw new AssertionError(`rejected with "${(e as Error).message}", wanted "${match}"`);
    }
    return;
  }
  throw new AssertionError("expected a rejection");
}

export function assertThrows(fn: () => unknown, match?: string): void {
  try {
    fn();
  } catch (e) {
    if (match && !String((e as Error).message).includes(match)) {
      throw new AssertionError(`threw "${(e as Error).message}", wanted "${match}"`);
    }
    return;
  }
  throw new AssertionError("expected a throw");
}

/** assertEquals without the Keyrack-spelling fold: for tests about the names themselves. */
export function assertExact(actual: unknown, expected: unknown, msg = ""): void {
  const a = canonical(actual ?? null), e = canonical(expected ?? null);
  if (a !== e) throw new AssertionError(`${msg ? msg + ": " : ""}not equal\n  actual:   ${a}\n  expected: ${e}`);
}
