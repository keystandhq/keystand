// The keyrack.result/1 envelope (kgstores/flow.py `result` / `human`), used by revoke --json in the Python build
// (G12) and by keyrack-next's MCP tools. Never carries a key value. Pure.
// deno-lint-ignore-file no-explicit-any
export const RESULT_SCHEMA = "keyrack.result/1";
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
  return r;
}
