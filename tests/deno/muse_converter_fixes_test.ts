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

import { stableId } from "../../src/core/recipe/muse_phases.ts";

Deno.test("generated ids are not selectors (Statsig's React ids), plain names are", () => {
  for (
    const id of [
      "0.3623169221640370",
      "0.05431627062901956",
      "1703012345678",
      "3f2b8c1e-9d4a-4e6b-8a7c-1b2c3d4e5f60",
      ":r1:",
      "mantine-lgm3zq4mb",
      "headlessui-input-12",
      "base-ui-_r_2l_",
    ]
  ) assertEquals(stableId(id), undefined, id);
  for (const id of ["new-api-key-name", "company", "api-key-2", "input1"]) assertEquals(stableId(id), id, id);
});

Deno.test("a key-name field with a generated id takes its name, placeholder or label instead; with none the conversion says why", () => {
  const rowsWith = (el: NonNullable<RecRow["el"]>, text?: string) =>
    recording([st({ text: "Done" })]).map((r) =>
      r.do === "fill" ? { ...r, text, el: { tag: "textarea", id: "0.05431627062901956", ...el } } : r
    );
  const sel = (el: NonNullable<RecRow["el"]>, text?: string) =>
    phasesFromRecording(rowsWith(el, text)).create.find((s) => s.action === "fill")?.selector;
  assertEquals(sel({ placeholder: "Key name" }), '[placeholder="Key name"]');
  assertEquals(sel({ aria: "Key name" }), '[aria-label="Key name"]');
  assertEquals(sel({ name: "keyName" }), '[name="keyName"]');
  assertEquals(sel({}, "Key name"), '[placeholder="Key name"]'); // the textbox's accessible name
  let said = "";
  try {
    sel({});
  } catch (e) {
    said = (e as Error).message;
  }
  assert(said.includes("no stable selector") && !said.includes("0.0543"), said);
});

Deno.test("a create pressed, a chip removed, then pressed again: one mint (the last), the chip left out, the row delete is the revoke (Vapi, real order)", () => {
  const p = phasesFromRecording(recording([
    st({ text: "Remove *", role: "button", phase: "create", el: { tag: "span", aria: "Remove *", inDialog: true } }),
    st({ text: "Create Private Token", creates_key: true, el: { tag: "button", inDialog: true } }),
    st({ text: "Close", el: { tag: "button", inDialog: true } }),
    st({ text: undefined, phase: "delete", objective: "delete_key", el: { tag: "button", inDialog: false } }),
    st({ text: "Delete API Key", phase: "delete", objective: "delete_key", el: { tag: "button", inDialog: true } }),
  ]));
  assertEquals(p.create.filter((s) => s.mints).length, 1);
  assert(!p.create.some((s) => /remove/i.test(s.text ?? "")));
  assert(p.notes.some((n) => n.includes("Remove *")));
  assertEquals(p.revoke?.confirmButton, "Delete API Key");
  assertEquals(p.revoke?.rowButtonSelector, "td:last-child button:has(svg)");
});

Deno.test("a control named with the person's email is found by its attributes or left out, never kept (NocoDB account menu)", () => {
  const menu = (el: NonNullable<RecRow["el"]>) =>
    phasesFromRecording([
      { kind: "run", label: L, domain: "example.dev" },
      st({ text: "J Jane Doe jane@example.com", role: "button", el }),
      st({ text: "API Tokens", role: "link" }),
      st({ text: "Add Key" }),
      st({ do: "fill", role: "textbox", text: "Name", value: L, el: { tag: "input", name: "name" } }),
      st({ text: "Create token", creates_key: true }),
      { kind: "done", page: P },
    ]);
  const withAttr = menu({ tag: "div", testid: "account-menu" });
  assertEquals(withAttr.create[0].selector, '[data-testid="account-menu"]');
  assert(!JSON.stringify(withAttr).includes("@") && !JSON.stringify(withAttr).includes("Jane"));
  const bare = menu({ tag: "div" });
  assertEquals(bare.create[0].text, "API Tokens");
  assert(!JSON.stringify(bare).includes("@") && !JSON.stringify(bare).includes("Jane"));
  assert(bare.notes.some((n) => n.includes("account menu")));
});

Deno.test("a name of only zero-width characters is no name: attributes find the control, else the step is left out, said (Pinata)", () => {
  const ZW = "​";
  const conv = (el: NonNullable<RecRow["el"]>) =>
    phasesFromRecording([
      { kind: "run", label: L, domain: "example.dev" },
      st({ text: "API Keys", role: "link" }),
      st({ text: ZW, el }),
      st({ text: "Add Key" }),
      st({ do: "fill", role: "textbox", text: "Name", value: L, el: { tag: "input", name: "name" } }),
      st({ text: `Create${ZW}`, creates_key: true }),
      st({ text: ZW, el: { tag: "button" } }),
      { kind: "done", page: P },
    ]);
  const withAttr = conv({ tag: "button", aria: "Menu" });
  assertEquals(withAttr.create.map((s) => s.selector ?? s.text).slice(0, 2), ["API Keys", '[aria-label="Menu"]']);
  const bare = conv({ tag: "button" });
  assert(bare.notes.some((n) => n.includes("invisible name")));
  for (const p of [withAttr, bare]) {
    assert(!/[​-‏⁠﻿]/.test(JSON.stringify(p)), "no invisible characters kept");
    assertEquals(p.create.find((s) => s.mints)?.text, "Create");
  }
});

// Three shapes from Muse runs of 2026-12-19 (words only, no real ids): Jupiter's look around through "Members", NocoDB's long
// test id on the row's action button, Windmill's guide selector on a made-up element id.
Deno.test("a navigation press into a risky area is left out, said; the way on stays (Jupiter shape)", () => {
  const p = phasesFromRecording(
    recording([]).flatMap((r, i) =>
      i === 1
        ? [st({ text: "Members", role: "link", page: "app.example.dev/team", after: "app.example.dev/members" }), r]
        : [r]
    ),
  );
  const words = [...p.onboarding, ...p.create].map((s) => s.text);
  assert(!words.includes("Members"), words.join(","));
  assert(words.includes("API Keys"), words.join(","));
  assert(p.notes.some((n) => n.includes("'Members'") && n.includes("risky area")), p.notes.join(" | "));
});

Deno.test("destructive wording on the way to the mint is never dropped by the converter (the lint refuses it)", () => {
  const p = phasesFromRecording(recording([]).flatMap((r, i) => i === 1 ? [st({ text: "Delete project" }), r] : [r]));
  assert([...p.onboarding, ...p.create].some((s) => s.text === "Delete project"));
});

Deno.test("a long test id is cut at a word boundary, keeping the whole first 19 characters when they end a word (NocoDB shape)", () => {
  const p = phasesFromRecording(recording([
    st({ text: "Done" }),
    st({
      text: "",
      row: L,
      objective: "delete_key",
      el: { tag: "button", testid: "nc-token-row-action-icon", inRow: L },
    }),
    st({ text: "Delete", role: "menuitem", row: L }),
    st({ text: "Delete Token", el: { tag: "button", inDialog: true } }),
  ]));
  assertEquals(p.revoke?.rowButtonSelector, '[data-testid^="nc-token-row-action"]');
});

Deno.test("the guide's selector on a made-up element id is not kept (Windmill shape)", () => {
  const nav = (selector: string) =>
    phasesFromRecording(
      recording([]).flatMap((r, i) =>
        i === 1
          ? [
            st({
              text: "",
              role: "menuitem",
              selector,
              selectorOk: "ok",
              el: { tag: "button", id: selector.slice(1) },
            }),
            r,
          ]
          : [r]
      ),
    );
  const made = nav("#U9xTgh1Iio");
  assert(![...made.onboarding, ...made.create].some((s) => s.selector === "#U9xTgh1Iio"));
  const named = nav("#account-menu");
  assert([...named.onboarding, ...named.create].some((s) => s.selector === "#account-menu"));
});

Deno.test("the revoke note names our key {label}, never this run's key name (Naga, Edgee shape)", () => {
  const p = phasesFromRecording(recording([
    st({ text: "Done" }),
    st({ text: `Actions for ${L}`, row: L, el: { tag: "button", inRow: L } }),
    st({ text: "Delete", role: "menuitem", row: L }),
    st({ text: "Delete", el: { tag: "button", inDialog: true } }),
  ]));
  assert(!JSON.stringify(p).includes(L), JSON.stringify(p.revoke));
});
