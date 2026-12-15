// How the app reads a key Keystand delivered: the `read_with` list on get / up / rotate results (additive to
// keystand.result/1), one row per delivered store. Honest, not helpful: a store that nothing in this project loads into
// the app's environment says so (kind "none", app_reads false) instead of suggesting the app reads it.
// Never a command that prints a value (no `op read`, `bw get`, `vault kv get`, `aws secretsmanager get-secret-value`,
// `gcloud secrets versions access`): only run commands that hand the key to the app, and identifiers.
// deno-lint-ignore-file no-explicit-any
import { basename, join } from "../core/path.ts";
import { type ProjectKind, projectKind, runCommand, type StartCommand, startCommand } from "./projectplan.ts";
import { isFile, readSmall } from "./projectscan.ts";
import type { Pointer, Store } from "./stores/base.ts";

export const CANNOT = "Keystand cannot make your app read this";

/** Hosting and CI stores: the deployed app (or the workflow) reads the value after a redeploy, not the local app. */
const DEPLOY = new Set([
  "vercel",
  "netlify",
  "fly",
  "railway",
  "render",
  "firebase",
  "wrangler",
  "gh-secret",
  "supabase",
]);
const RECOVERY = new Set(["keychain", "secret-tool", "wincred"]);
const OP_TEMPLATES = [".env.tpl", ".env.template"];

export interface ReadWith {
  store: string;
  kind: "env_file" | "runner" | "deploy" | "none";
  app_reads: boolean;
  command?: string;
  how?: string;
  file?: string;
  after?: Record<string, any>;
  note?: string;
}

const reEsc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** The op template in `root` whose `VAR=op://<vault>/<item id>/...` line points at this item, or null. */
async function opTemplate(root: string | null, varName: string, itemId: string): Promise<string | null> {
  if (!root) return null;
  const line = new RegExp(
    `^\\s*(?:export\\s+)?${reEsc(varName)}\\s*=\\s*['"]?op://[^/\\s]+/${reEsc(itemId)}/`,
    "m",
  );
  for (const n of OP_TEMPLATES) {
    const f = join(root, n);
    if (!(await isFile(f))) continue;
    if (line.test((await readSmall(f)) ?? "")) return n;
  }
  return null;
}

/** One row per delivered store (first pointer of that store), in delivery order. */
export async function readWith(
  delivered: any[],
  pointers: Pointer[],
  varName: string,
  root: string | null,
  envFile: string | null,
  registry: Record<string, typeof Store>,
): Promise<ReadWith[]> {
  let start: StartCommand | null = null;
  let kind: ProjectKind | null = null;
  if (root) {
    try {
      start = await startCommand(root);
    } catch {
      start = null;
    }
    kind = await projectKind(root).catch(() => null);
  }
  const cmd = start?.cmd || "<your start command>";
  const out: ReadWith[] = [];
  const seen = new Set<string>();
  for (const d of delivered ?? []) {
    const store = String(d?.store ?? "");
    if (!store || seen.has(store)) continue;
    seen.add(store);
    const p = pointers.find((q) => q?.store === store) ?? null;
    const sc: Record<string, any> = p?.scope ?? {};
    const cls = registry[store];
    const title = cls?.title ?? store;
    if (store === "env") {
      const file = envFile ? basename(envFile) : typeof sc.file === "string" ? sc.file : ".env";
      const r = runCommand(["env"], start, file, null, null, kind);
      out.push({ store, kind: "env_file", app_reads: true, file, command: r.command, how: r.how });
    } else if (store === "doppler") {
      const r = runCommand(["doppler"], start);
      const scope = sc.project && sc.config ? ` --project ${sc.project} --config ${sc.config}` : "";
      out.push({
        store,
        kind: "runner",
        app_reads: true,
        command: r.command.replace("doppler run", "doppler run" + scope),
        how: r.how,
      });
    } else if (store === "infisical") {
      const r = runCommand(["infisical"], start, ".env", null, sc.environment ?? null);
      const path = typeof sc.path === "string" && sc.path !== "/" ? ` --path=${sc.path}` : "";
      const pid = sc.project_id ? ` --projectId=${sc.project_id}` : "";
      out.push({
        store,
        kind: "runner",
        app_reads: true,
        command: r.command.replace("infisical run", "infisical run" + pid + path),
        how: r.how,
      });
    } else if (store === "onecli") {
      // the gateway adds the key to the app's calls to the site's API host; the env var itself is not set
      const vault = typeof sc.vault === "string" ? ` --vault ${JSON.stringify(sc.vault)}` : "";
      out.push({
        store,
        kind: "runner",
        app_reads: true,
        command: `onecli exec${vault} -- ${cmd}`,
        how: `OneCLI's gateway adds the key to the app's calls to ${sc.host ?? "the site's API host"} ` +
          "(the app never holds it; a person starting an agent uses `onecli run` instead)",
      });
    } else if (store === "authsome") {
      out.push({
        store,
        kind: "runner",
        app_reads: true,
        command: `authsome run -- ${cmd}`,
        how: "authsome adds the key to the app's calls (the app never holds it)",
      });
    } else if (store === "op") {
      const tpl = p ? await opTemplate(root, varName, String(p.loc)) : null;
      if (tpl) {
        const r = runCommand(["op"], start, ".env", tpl);
        out.push({ store, kind: "runner", app_reads: true, command: r.command, how: r.how, file: tpl });
      } else {
        const ref = p && sc.vault
          ? `${varName}=op://${sc.vault}/${p.loc}/credential`
          : `${varName}=op://<vault>/<item id>/credential`;
        out.push({
          store,
          kind: "none",
          app_reads: false,
          note: `${CANNOT}: no .env.tpl line here points at this 1Password item. Add \`${ref}\` to .env.tpl and ` +
            `start the app with \`op run --env-file .env.tpl -- ${cmd}\`, or deliver to .env as well (--to env).`,
        });
      }
    } else if (DEPLOY.has(store) && cls) {
      let after: Record<string, any> | undefined;
      try {
        after = new cls({}).afterUpdate(p);
      } catch {
        after = undefined;
      }
      out.push({
        store,
        kind: "deploy",
        app_reads: true,
        note: `the deployed app reads it from ${title}, not the app on this machine` +
          (after?.kind === "redeploy" ? "; it needs a redeploy" : ""),
        ...(after ? { after } : {}),
      });
    } else if (RECOVERY.has(store)) {
      out.push({
        store,
        kind: "none",
        app_reads: false,
        note: `${CANNOT}: the ${title} copy is Keystand's own safety net (for when another copy is lost), not ` +
          "something your app loads.",
      });
    } else {
      out.push({
        store,
        kind: "none",
        app_reads: false,
        note: `${CANNOT}: ${title} holds it, but nothing in this project loads it into your app's environment. ` +
          `Deliver to .env as well (--to env) or a store with a runner (Doppler, Infisical), or change your app ` +
          `to read it from ${title} itself.`,
      });
    }
  }
  return out;
}

/** The recovery store's row (Keychain / Credential Manager / Secret Service) is Keystand's own safety net, never what an
 * app loads, so get and up put it under `backup` ({store, note}), not `read_with`: an agent reading read_with sees
 * only places an app could read. When it is the only place delivered, read_with keeps it (the honest "none" row, so
 * "no row has app_reads: true" still holds). */
export function splitBackup(
  rows: ReadWith[],
): { read_with: ReadWith[]; backup: Array<{ store: string; note: string }> } {
  const app = rows.filter((r) => !RECOVERY.has(r.store));
  if (!app.length) return { read_with: rows, backup: [] };
  const backup = rows.filter((r) => RECOVERY.has(r.store)).map((r) => ({ store: r.store, note: r.note ?? "" }));
  return { read_with: app, backup };
}

/** Whether any delivered place reaches the app (the SKILL rule: none does -> stop and tell the user). */
export function reachesApp(rows: ReadWith[]): boolean {
  return rows.some((r) => r.app_reads);
}
