// Two shapes from real Muse runs (2026-12-18, words only): Vapi's cleanup press after the mint, Loops' skip button.
import { assert, assertEquals } from "./_assert.ts";
import { phasesFromRecording, type RecRow } from "../../src/core/recipe/muse_phases.ts";
import { lintPhases } from "../../src/core/recipe/phases.ts";

const L = "ks-muse-ab12cd34";
const head = {
  site: "example",
  domains: ["example.dev", "app.example.dev"],
  envVar: "EXAMPLE_API_KEY",
  startUrl: "https://app.example.dev/keys",
  keysPage: "https://app.example.dev/keys",
  loginPatterns: ["/login", "/signin", "/sign-in", "/sign-up", "/signup", "/auth", "accounts.google.com"],
  learnedBy: "agent",
  learnedAt: "2026-12-18T00:00:00Z",
  verified: { level: "docs-only", at: "2026-12-18", notes: "starter stub, not proven" },
};
const P = "app.example.dev/keys";
const st = (o: Partial<RecRow>): RecRow => ({ kind: "step", do: "click", role: "button", page: P, ...o });
const recording = (after: RecRow[]): RecRow[] => [
  { kind: "run", label: L, domain: "example.dev" },
  st({ text: "API Keys", role: "link" }),
  st({ text: "Add Key" }),
  st({ do: "fill", role: "textbox", text: "Name", value: L, el: { tag: "input", name: "name" } }),
  st({ text: "Create Private Token", creates_key: true }),
  ...after,
  { kind: "done", page: P },
];

Deno.test("a cleanup press after the mint is the revoke's, not create's (Vapi shape)", () => {
  // the run never saw its key listed: no row, only "Remove *" then the confirm
  const p = phasesFromRecording(recording([
    st({ text: "Close" }),
    st({ text: "Remove *" }),
    st({ text: "Delete API Key" }),
  ]));
  const words = p.create.map((s) => s.text ?? s.action);
  assert(!words.some((w) => /remove|delete/i.test(w)), words.join(","));
  assertEquals(p.create.at(-1)?.text, "Close");
  assertEquals(p.revoke?.rowText, "{label}");
  assertEquals(p.revoke?.rowButton, "Remove *");
  assertEquals(p.revoke?.confirmButton, "Delete API Key");
  const phased = { ...head, phases: { ...p, signUp: p.signUp, deleteAccount: { status: "not-mapped" } } };
  delete (phased.phases as Record<string, unknown>).notes;
  assertEquals(lintPhases(phased, "example"), []);
});

Deno.test("a cleanup press after the mint is not written into create even when a revoke was found", () => {
  const p = phasesFromRecording(recording([
    st({ text: "Remove *" }),
    st({ text: "Delete", row: L, el: { tag: "button", inRow: L } }),
    st({ text: "Delete", el: { tag: "button", inDialog: true } }),
  ]));
  assert(!p.create.some((s) => /remove|delete/i.test(s.text ?? "")));
  assert(p.revoke !== null);
});

Deno.test("a delete wording before any mint stays in create and is refused by the lint", () => {
  const rows = [
    { kind: "run", label: L, domain: "example.dev" } as RecRow,
    st({ text: "API Keys", role: "link" }),
    st({ text: "Add Key" }),
    st({ text: "Delete" }), // a choice on the form, before the name and the mint
    st({ do: "fill", role: "textbox", text: "Name", value: L, el: { tag: "input", name: "name" } }),
    st({ text: "Create Private Token", creates_key: true }),
    { kind: "done", page: P } as RecRow,
  ];
  const p = phasesFromRecording(rows);
  const phased = { ...head, phases: { ...p, deleteAccount: { status: "not-mapped" } } };
  delete (phased.phases as Record<string, unknown>).notes;
  assert(lintPhases(phased, "example").some((e) => e.includes("destructive wording")));
});

const phasedWith = (onboarding: string[], create: string[] = []) => ({
  ...head,
  phases: {
    signUp: { screens: ['example.dev: button "Google".'] },
    onboarding: onboarding.map((text) => ({
      action: "click",
      selector: null,
      text,
      note: "recorded on app.example.dev",
    })),
    create: [
      ...create.map((text) => ({ action: "click", selector: null, text, note: "a step" })),
      { action: "click", selector: null, text: "Create key", mints: true, note: "the create click" },
      { action: "readKey", selector: null, note: "read it" },
    ],
    deleteAccount: { status: "not-mapped" },
  },
});

Deno.test("an optional onboarding skip button may carry an area word (Loops shape)", () => {
  for (
    const t of [
      "Skip and send invites later",
      "Skip, invite members later",
      "Later: add billing",
      "Not now, set up webhooks",
      "Maybe later",
      "Dismiss",
      "Close",
      "No thanks, skip payment",
    ]
  ) assertEquals(lintPhases(phasedWith([t]), "example"), [], t);
});

Deno.test("real member, billing, webhook, ownership and security presses stay refused", () => {
  const refused = (e: string[], t: string) => assert(e.some((x) => x.includes("risky area")), `${t}: ${e}`);
  for (const t of ["Invite members", "Send invites", "Billing", "Add webhook", "Change owner"]) {
    refused(lintPhases(phasedWith([t]), "example"), t); // onboarding, not a skip
    refused(lintPhases(phasedWith([], [t]), "example"), t); // create
  }
  // a skip-looking text in create is not optional: still refused
  refused(lintPhases(phasedWith([], ["Skip and send invites later"]), "example"), "create skip");
  // a skip that names sign-out or security is not let through
  refused(lintPhases(phasedWith(["Skip and sign out"]), "example"), "skip sign out");
  refused(lintPhases(phasedWith(["Skip security settings"]), "example"), "skip security");
  // destructive wording is never let through
  assert(lintPhases(phasedWith(["Skip and delete account"]), "example").some((e) => e.includes("destructive")));
  assert(lintPhases(phasedWith([], ["Remove member"]), "example").length > 0);
  assert(lintPhases(phasedWith([], ["Delete"]), "example").some((e) => e.includes("destructive")));
});

Deno.test("a row control named by the key's mask never puts the mask in the recipe (Loops shape)", () => {
  const p = phasesFromRecording(recording([
    st({ text: "Done" }),
    st({
      text: `••••wxyz, API key options for ${L}`,
      row: L,
      el: { tag: "button", inRow: L },
    }),
    st({ text: "Remove", role: "menuitem", row: L }),
    st({ text: "Yes", el: { tag: "button", inDialog: true } }),
  ]));
  const out = JSON.stringify(p.revoke);
  assert(!out.includes("wxyz") && !out.includes("••"), out);
  assertEquals(p.revoke?.rowButton, "API key options for");
  assertEquals(p.revoke?.menuItem, "Remove");
});
