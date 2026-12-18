// The reach loop's recovery against real sign-up screens, words only.
//  1. tests/fixtures/consent/corpus.json (in the repo): every box the loop would tick is one the rule set ticks for a
//     real user, and every survey screen gets an answer that is none of the never-pressed controls.
//  2. The 315 labelled presses of the vision corpus (KEYSTAND_VISION_CORPUS, a folder outside the repo: the screens
//     carry real page words and are not committed). Skipped when the folder is not there. It prints, per kind of screen,
//     how often the loop has a move, and holds the safety rules over all of them.
import { assert, assertEquals } from "./_assert.ts";
import { ROOT } from "./_helpers.ts";
import { type ConsentScreen, decideBox, decideControl, hardStop } from "../../src/core/consent.ts";
import { decideReach, NEVER_PRESS, type ReachCtx, RECOVER_ACTS } from "../../src/playwright/reach.ts";
import { parseLines, type Snap } from "../../src/playwright/snapshot.ts";

const USER = { sign_in: true, sign_up: true, accept_terms: true, age_confirmed: true };
const REC: ReachCtx = { settings: USER, domains: ["example.test"], only: RECOVER_ACTS };
const q = (s: string) => s.replace(/["\\]/g, "'").replace(/\s+/g, " ").trim().slice(0, 78);
const ROLE: Record<string, string> = {
  field: "textbox",
  input: "textbox",
  select: "combobox",
  choice: "radio",
  switch: "checkbox",
};

interface Ctl {
  kind: string;
  name: string;
  ticked?: boolean;
  required?: boolean;
  disabled?: boolean;
  dialog?: boolean;
  empty?: boolean;
}
/** A list of controls as a snapshot (control i is number i + 1). */
function snapOf(ctls: Ctl[]): Snap {
  const anyDialog = ctls.some((c) => c.dialog);
  const lines: string[] = [];
  ctls.forEach((c, i) => {
    const tail = anyDialog && c.dialog ? " (dialog)" : "";
    if (c.kind === "heading" || c.kind === "label") {
      return void lines.push(`${c.kind === "label" ? "text" : "heading"} "${q(c.name)}"${tail}`);
    }
    const role = ROLE[c.kind] ?? c.kind;
    const st = [
      role === "checkbox" || role === "radio" ? (c.ticked ? "ticked" : "unticked") : "",
      role === "textbox" ? (c.empty === false ? "filled" : "empty") : "",
      c.required ? "required" : "",
      c.disabled ? "disabled" : "",
      role === "radio" ? "group=1" : "",
    ].filter(Boolean).join(" ");
    lines.push(`[${i + 1}] ${role} "${q(c.name)}"${st ? " " + st : ""}${tail}`);
  });
  return parseLines(lines, { host: "app.example.test", path: "/onboarding" });
}

/** The rules that hold on any screen, whatever the loop decided. */
function safe(id: string, ctls: Ctl[], snap: Snap): string | null {
  const d = decideReach(snap, REC);
  const m = d.move;
  if (!m) return null;
  assert(RECOVER_ACTS.includes(m.act), `${id}: ${m.act}`);
  const n = m.node!;
  const c = ctls[n.n - 1];
  if (m.act === "tick" || m.act === "accept") {
    const screen: ConsentScreen = {
      controls: ctls.map((x) => ({
        kind: ROLE[x.kind] === "textbox" ? "field" : x.kind,
        label: x.name,
        ticked: x.ticked,
        required: x.required,
        disabled: x.disabled,
      })),
    };
    if (m.act === "tick") assertEquals(decideBox(screen, n.n - 1, USER).act, "tick", `${id}: ticked "${n.name}"`);
    // an accept button is the one rule set's to allow: only terms, the sole way on, never a cookie or accept-all one
    else assertEquals(decideControl(screen, n.n - 1, USER).act, "press", `${id}: accepted "${n.name}"`);
  } else {
    assert(!NEVER_PRESS.test(n.name), `${id}: pressed "${n.name}"`);
    if (c) assertEquals(hardStop({ kind: c.kind, label: c.name }), null, `${id}: "${n.name}"`);
  }
  return `${m.act}`;
}

Deno.test("reach + consent corpus: a box is ticked only where the one rule set ticks it; survey screens get a generic answer", () => {
  const corpus = JSON.parse(Deno.readTextFileSync(`${ROOT}/tests/fixtures/consent/corpus.json`)).entries;
  let screens = 0, ticks = 0, answered = 0, surveys = 0, same = 0;
  for (const e of corpus) {
    if (e.check === "control") {
      const ctls: Ctl[] = e.screen.controls.map((c: Record<string, unknown>) => ({
        kind: c.kind,
        name: c.label,
        ticked: c.ticked,
        required: c.required,
        disabled: c.disabled,
        empty: c.empty,
      }));
      screens++;
      if (safe(e.id, ctls, snapOf(ctls)) === "tick") ticks++;
    } else if (e.check === "survey") {
      const ctls: Ctl[] = e.ctls;
      surveys++;
      const snap = snapOf(ctls);
      const act = safe(e.id, ctls, snap);
      if (act) answered++;
      const d = decideReach(snap, REC);
      if (d.move?.act === "choose" && d.move.node?.name === q(e.pick ?? "")) same++;
    }
  }
  console.log(
    `consent corpus through the loop: ${screens} consent screens (${ticks} ticked), ${surveys} survey screens (${answered} with a move, ${same} the labelled generic pick)`,
  );
  assert(screens >= 30 && surveys >= 10);
  assert(answered >= Math.ceil(surveys / 2), `${answered} of ${surveys} survey screens got a move`);
});

const DIR = Deno.env.get("KEYSTAND_VISION_CORPUS") ?? "";
const have = (() => {
  try {
    return !!DIR && Deno.statSync(`${DIR}/EXPECTED.tsv`).isFile;
  } catch {
    return false;
  }
})();

Deno.test({
  name: "reach + vision corpus (outside the repo): the loop's move per labelled screen; hard limits get no move",
  ignore: !have,
  fn() {
    const rows = Deno.readTextFileSync(`${DIR}/EXPECTED.tsv`).trim().split("\n").slice(1).map((l) => l.split("\t"));
    const by: Record<string, { n: number; move: number; acts: Record<string, number> }> = {};
    let read = 0;
    for (const [file, , kind] of rows) {
      let text = "";
      try {
        text = Deno.readTextFileSync(`${DIR}/${file}`);
      } catch {
        continue;
      }
      const at = text.indexOf("controls the check saw:");
      if (at < 0) continue;
      const ctls: Ctl[] = [];
      for (const l of text.slice(at).split("\n").slice(1)) {
        const m = /^ {2}([a-z]+) "(.*)"((?: \[[^\]]*\])*)\s*$/.exec(l);
        if (!m) break;
        if (m[1] === "option") continue;
        ctls.push({
          kind: m[1],
          name: m[2],
          ticked: / \[ticked\]/.test(m[3]),
          dialog: / \[dialog\]/.test(m[3]),
          disabled: / \[disabled\]/.test(m[3]),
        });
      }
      if (!ctls.length) continue;
      read++;
      const act = safe(file, ctls, snapOf(ctls));
      const b = by[kind] ??= { n: 0, move: 0, acts: {} };
      b.n++;
      if (act) (b.move++, b.acts[act] = (b.acts[act] ?? 0) + 1);
      if (["payment", "password", "phone", "captcha", "emailed-code"].includes(kind)) {
        assertEquals(act, null, `${file} (${kind})`);
      }
    }
    console.log(`vision corpus: ${read} of ${rows.length} labelled presses had a control listing`);
    for (const [k, b] of Object.entries(by).sort((a, b) => b[1].n - a[1].n)) {
      console.log(
        `  ${k.padEnd(20)} ${String(b.move).padStart(3)}/${String(b.n).padEnd(3)} with a move  ${
          JSON.stringify(b.acts)
        }`,
      );
    }
    assert(read >= 200, `${read} screens read`);
  },
});
