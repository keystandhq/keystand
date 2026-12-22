// The keystand.result/1 envelope (kgstores/flow.py `result` / `human`), used by revoke --json in the Python build
// (G12) and by keystand's MCP tools. Never carries a key value. Pure.
// deno-lint-ignore-file no-explicit-any
import { noticesOf } from "./notices.ts";
export const RESULT_SCHEMA = "keystand.result/1";
export const EXIT: Record<string, number> = { ok: 0, partial: 3, needs_human: 2, error: 1 };

export interface Human {
  who: "human";
  action: string;
  then?: string;
}

export const human = (action: string, then?: string): Human => ({ who: "human", action, ...(then ? { then } : {}) });

export function result(
  status: "ok" | "partial" | "needs_human" | "error",
  o: {
    action?: string;
    site?: string | null;
    entry?: any;
    variable?: string | null;
    delivered?: unknown[];
    pending?: unknown[];
    human?: Human | null;
    error?: string | null;
    notes?: string[];
    candidates?: unknown[] | null;
    notices?: unknown[]; // fixed kinds only (src/core/notices.ts); the field is there only when there is one
  } = {},
): Record<string, any> {
  const e = o.entry ?? {};
  const known = !!o.entry && ("perms" in e || "scope" in e);
  const r: Record<string, any> = {
    schema: RESULT_SCHEMA,
    status,
    action: o.action ?? "none",
    site: o.site ?? null,
    key_id: e.id ?? null,
    label: e.label ?? null,
    hint: e.hint ?? null,
    var: o.variable ?? null,
    delivered: [...(o.delivered ?? [])],
    pending: [...(o.pending ?? [])],
    human: o.human ?? null,
    error: o.error ?? null,
    notes: [...(o.notes ?? [])],
    exit: EXIT[status],
    perms: known ? e.perms ?? null : null,
    scope: known ? e.scope ?? null : null,
  };
  if (o.candidates != null) r.candidates = [...o.candidates];
  const notices = noticesOf(o.notices ?? [], e.notice);
  if (notices.length) r.notices = notices;
  return r;
}

/** What --json prints for an agent: the envelope with `hint` (the masked key display) set to null, here and in
 * `candidates`. An agent picks keys by id and label; a fragment of a key is of no use to it. The field stays (null, as
 * it always could be) so keystand.result/1 readers don't break; the hint stays in the human text, `keystand list`
 * and the ledger. */
export function forAgent<T>(res: T): T {
  if (!res || typeof res !== "object" || Array.isArray(res)) return res;
  const out: Record<string, any> = { ...(res as Record<string, any>) };
  if ("hint" in out) out.hint = null;
  // an agent never gets what could answer "Are you sure?": the shown row's fingerprint and the terminal's one-time nonce
  if (out.similar && typeof out.similar === "object") {
    const { confirm_nonce: _n, ...sim } = out.similar as Record<string, any>;
    out.similar = sim.top && typeof sim.top === "object" ? { ...sim, top: { ...sim.top, fp: null } } : sim;
  }
  if (Array.isArray(out.candidates)) {
    out.candidates = out.candidates.map((c: unknown) =>
      c && typeof c === "object" && "hint" in (c as object) ? { ...(c as object), hint: null } : c
    );
  }
  return out as T;
}
