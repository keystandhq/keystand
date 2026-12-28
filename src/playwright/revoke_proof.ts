// The proof that a delete worked, after the delete press is confirmed and the dialog is closed (decided 2026-12-18 by the
// maintainer, docs/revoke-simple.md). Cheapest sufficient evidence, no 10-minute wait:
//   (a) request: the network request the confirm press made. A 2xx to a DELETE/POST/PATCH/PUT on the recipe's own domains
//       whose URL or body names OUR site id or our label (whole, or its random part) = the server confirmed the delete.
//       A 2xx DELETE that names another id and not ours = the wrong key (needs a person); said only when the ledger
//       holds the site's id for ours, since without it nobody knows whose id the request named.
//   (b) check: an immediate `keystand check` of the stored key (the helper does it; the runner never has the key).
//       401/403 = dead. 2xx = the key still works = FAILURE (reported, never retried, stores kept). Beats (a) and (c).
//   (c) list: our row gone from a reloaded list that shows something (the existing rule, revoke.ts).
//   (d) otherwise "unverified": pressed, stores kept until a later check sees 401 (the two-strike rule stays only here).
// Any one of (a), (b), (c) is enough. Request bodies are looked at in memory and never kept: only the verdict is.
import { SITE_KEY_ID_RE } from "../core/facts.ts";

export type Proof = "request" | "check" | "list" | "unverified";
export type RequestVerdict = "ok" | "wrong-key" | "none";

export interface ProofIds {
  /** the site's own id for the key, from the ledger */
  siteId?: string | null;
  /** our key's name on the site */
  label?: string | null;
}

export interface SeenRequest {
  method: string;
  url: string;
  status: number;
  /** the request body as text, when there was one (looked at, never stored) */
  body?: string | null;
  /** worked out in memory at once by the watcher, so the body need not be kept */
  ours?: boolean;
}

const MUTATING = new Set(["DELETE", "POST", "PATCH", "PUT"]);

/** The part of a generated name that is ours alone: ks-k7f2-myapp -> k7f2, keystand-myapp-k7f2 -> k7f2. Null for a name
 * Keystand did not make (a person's label has no random part). */
export function uniquePart(label: string | null | undefined): string | null {
  const s = String(label ?? "");
  const isSuffix = (x: string) => /^[a-z0-9]{4}$/.test(x) && /[a-z]/.test(x) && /\d/.test(x);
  const fresh = s.match(/^ks[-_]([a-z0-9]{4})(?:[-_].*)?$/);
  if (fresh && isSuffix(fresh[1])) return fresh[1];
  const tail = s.match(/^keystand[-_].*[-_]([a-z0-9]{4})$/);
  if (tail && isSuffix(tail[1])) return tail[1];
  return null;
}

const decoded = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};
const has = (hay: string, needle: string) => needle.length > 0 && hay.toLowerCase().includes(needle.toLowerCase());
/** the random part must stand alone, not sit inside a longer word or number */
const hasToken = (hay: string, tok: string) => new RegExp(`(^|[^a-z0-9])${tok}([^a-z0-9]|$)`, "i").test(hay);

/** Does this request name our key? By the site's id, our whole name, or the random part of a name we made. */
export function namesOurs(r: SeenRequest, ids: ProofIds): boolean {
  if (r.ours === true) return true;
  const hay = `${decoded(r.url)}\n${r.body ?? ""}`;
  const id = String(ids.siteId ?? "");
  if (id.length >= 3 && SITE_KEY_ID_RE.test(id)) {
    const path = decoded(r.url.split("?")[0]).split("/").filter(Boolean);
    if (path.includes(id) || hasToken(hay, id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))) return true;
  }
  const label = String(ids.label ?? "");
  if (label.length >= 4 && has(hay, label)) return true;
  const u = uniquePart(label);
  return !!u && hasToken(hay, u);
}

/** What the requests the press made say. "ok": a 2xx mutating request names ours. "wrong-key": none does, but a 2xx DELETE
 * names another key's id (its last path segment is an id that is not ours, and ours is known). Otherwise "none". `onDomain` limits it to
 * the recipe's own hosts. */
export function judgeRequests(
  seen: SeenRequest[],
  ids: ProofIds,
  onDomain: (url: string) => boolean = () => true,
): RequestVerdict {
  const mine = seen.filter((r) =>
    MUTATING.has(r.method.toUpperCase()) && r.status >= 200 && r.status < 300 && onDomain(r.url)
  );
  if (mine.some((r) => namesOurs(r, ids))) return "ok";
  if (!ids.siteId && !uniquePart(ids.label) && !ids.label) return "none";
  // "Another key" can only be said against the site's own id for ours. Without one (no id was read at creation) a
  // DELETE to .../tokens/<id> says nothing about whose id that is (Pulumi: our own row's delete, called the wrong key):
  // the check of the stored key and the reloaded list decide instead.
  const ours = String(ids.siteId ?? "");
  if (ours.length < 3 || !SITE_KEY_ID_RE.test(ours)) return "none";
  for (const r of mine) {
    if (r.method.toUpperCase() !== "DELETE") continue;
    const last = decoded(r.url.split("?")[0]).split("/").filter(Boolean).at(-1) ?? "";
    if (last.length >= 4 && SITE_KEY_ID_RE.test(last) && /\d/.test(last) && last !== ids.siteId) return "wrong-key";
  }
  return "none";
}

interface WatchedResponse {
  url(): string;
  status(): number;
  request(): { method(): string; postData?(): string | null };
}

/** Listens to the page's responses from now on and keeps only a verdict. Nothing is stored but method, address and
 * status, and the body is dropped as soon as it was looked at. */
export function watchRequests(page: unknown, ids: ProofIds, onDomain: (url: string) => boolean) {
  const p = page as {
    on?(ev: "response", fn: (r: WatchedResponse) => void): unknown;
    off?(ev: "response", fn: (r: WatchedResponse) => void): unknown;
  };
  // keep only what matters: a mutating answer, with its bearing on our key worked out at once so no body is held
  const kept: SeenRequest[] = [];
  const on = (r: WatchedResponse) => {
    try {
      const q = r.request();
      const method = q.method().toUpperCase();
      if (!MUTATING.has(method)) return;
      const url = r.url();
      if (!onDomain(url)) return;
      let body: string | null = null;
      try {
        body = q.postData?.() ?? null;
      } catch { /* no readable body */ }
      const keep: SeenRequest = { method, url, status: r.status(), body: null };
      keep.ours = namesOurs({ ...keep, body }, ids);
      kept.push(keep);
    } catch { /* not a response that can be read */ }
  };
  p.on?.("response", on);
  return {
    verdict: (): RequestVerdict => judgeRequests(kept, ids, onDomain),
    off: () => void p.off?.("response", on),
  };
}

export type CheckAnswer = boolean | null;

export interface ProofDecision {
  /** the key is proven gone: stores may be deleted */
  done: boolean;
  /** the key still works: a failure, never retried, stores kept */
  failure: boolean;
  proof: Proof;
}

/** The runner's word (revoked on a request or a reloaded list, or unverified) and the immediate check of the stored key
 * (true: still works, false: 401/403, null: no clear answer) decide together. */
export function decideProof(runner: { revoked: boolean; proof?: Proof | null }, check: CheckAnswer): ProofDecision {
  if (check === true) return { done: false, failure: true, proof: "check" };
  if (runner.revoked && runner.proof === "request") return { done: true, failure: false, proof: "request" };
  if (check === false) return { done: true, failure: false, proof: "check" };
  if (runner.revoked) return { done: true, failure: false, proof: "list" };
  return { done: false, failure: false, proof: "unverified" };
}

/** Waits before each recheck of a key that still answered 2xx right after a delete that looked successful (the site's own
 * propagation or cache lag). Total 26 s. Only used by the helper; tests may pass their own. */
export const RECHECK_DELAYS_MS: readonly number[] = [3000, 8000, 15000];
/** The wait between rechecks after the usual ones, for a recipe with `revoke.checkLag`. */
export const LAG_STEP_MS = 30000;
/** The recheck waits for this recipe: RECHECK_DELAYS_MS, then, with `revoke.checkLag` (whole seconds, 30 to 600; since
 * 1.1.8, Kong Konnect), LAG_STEP_MS waits until that many seconds have passed in all. Anything else: the usual waits. */
export function recheckDelays(recipe: unknown): number[] {
  const out = [...RECHECK_DELAYS_MS];
  const rv = recipe && typeof recipe === "object" ? (recipe as { revoke?: unknown }).revoke : null;
  const lag = rv && typeof rv === "object" ? (rv as { checkLag?: unknown }).checkLag : null;
  if (typeof lag !== "number" || !Number.isInteger(lag) || lag < 30 || lag > 600) return out;
  let total = out.reduce((a, b) => a + b, 0);
  while (total < lag * 1000) {
    out.push(LAG_STEP_MS);
    total += LAG_STEP_MS;
  }
  return out;
}
