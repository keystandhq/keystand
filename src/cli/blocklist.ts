// `keystand feed blocklist [--json]`: the signed block list in force on this machine (read-only; no helper needed).
// There is deliberately no command to lift or ignore a block: only a newer signed feed does (docs/recipes.md).
import { dumps } from "../core/pyjson.ts";
import { activeBlocklist, BLOCK_REASONS } from "../core/blocklist.ts";
import type { Ctx } from "./next.ts";

/** `trusted`: other pinned feed keys (tests only; default TRUSTED_KEYS). */
export async function cmdFeedBlocklist(
  c: Ctx,
  flags: Record<string, string | true>,
  trusted?: Record<string, string>,
): Promise<number> {
  const list = await activeBlocklist(c.places, trusted);
  if (flags["--json"]) {
    c.out(dumps({ schema: "keystand.blocklist/1", version: list.version, source: list.source, entries: list.entries }, {
      indent: 2,
    }));
    return 0;
  }
  if (!list.entries.length) {
    c.out(
      list.version === null
        ? "keystand: no blocks in force (no signed block list on this machine yet)"
        : `keystand: no blocks in force (signed feed version ${list.version})`,
    );
    return 0;
  }
  c.out(
    `keystand: ${list.entries.length} block(s) in force (signed feed version ${list.version}, from ${list.source}):`,
  );
  for (const e of list.entries) {
    const what = [
      e.site === "*" ? "any site" : e.site,
      e.recipe ? `recipe ${e.recipe.slice(7, 19)}…` : "",
      e.domain ? `on ${e.domain}` : "",
    ].filter(Boolean).join(" ");
    c.out(`  ${what.padEnd(36)} ${e.reason.padEnd(14)} since ${e.since}  ${BLOCK_REASONS[e.reason]}`);
  }
  c.out("keystand: Keystand runs nothing there and sends no key there. A block lifts only when a newer signed feed");
  c.out("keystand: removes it; there is no local override.");
  return 0;
}
