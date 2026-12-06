// Minimal assertions (no @std dependency).
import { canonical } from "../../src/core/pyjson.ts";

export class AssertionError extends Error {}

export function assert(cond: unknown, msg = "assertion failed"): asserts cond {
  if (!cond) throw new AssertionError(msg);
}

/** The differential tests compare this build's output with the Python build's (`keyrack`). The rename to Keystand
 * changed only the product name in messages, so strings are compared in the Python spelling (the naming itself is
 * asserted in binary_test.ts, mcp_test.ts and core_test.ts). */
const asPython = (s: string) => s.replaceAll("keystand", "keyrack").replaceAll("Keystand", "Keyrack");

function norm(x: unknown): unknown {
  if (typeof x === "string") return asPython(x);
  if (x instanceof Set) return { __set: [...x].map(norm).sort((a, b) => canonical(a) < canonical(b) ? -1 : 1) };
  if (x instanceof Map) return { __map: [...x].map(([k, v]) => [norm(k), norm(v)]) };
  if (Array.isArray(x)) return x.map(norm);
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, norm(v)]));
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
