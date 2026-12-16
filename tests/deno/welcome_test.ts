import { assertEquals } from "./_assert.ts";
import { nextMove, welcomeValues } from "../../src/playwright/welcome.ts";

Deno.test("welcome: skip wins; else the most neutral answer; then advance; plans, cards and teams are never pressed", () => {
  assertEquals(nextMove({ options: [], buttons: ["Continue", "Skip for now"] }), {
    kind: "skip",
    text: "Skip for now",
  });
  assertEquals(
    nextMove({
      options: [
        "Enterprise / large company",
        "Startup or AI product development",
        "Solo developer or indie builder",
        "I’m not sure yet — just exploring",
      ],
      buttons: [],
    }),
    { kind: "option", text: "I’m not sure yet — just exploring" },
  );
  assertEquals(
    nextMove({
      options: [],
      buttons: ["I'm building a small or personal project", "I'm building for scale or commercial use", "Chat with us"],
    })?.text,
    "I'm building a small or personal project",
  );
  assertEquals(nextMove({ options: [], buttons: ["Continue"] }), { kind: "advance", text: "Continue" });
  assertEquals(
    nextMove({ options: [], buttons: ["Upgrade to Pro", "Add a card", "Invite your team", "Choose a plan"] }),
    null,
  );
  assertEquals(nextMove({ options: ["Marketing", "Sales", "Engineering"], buttons: ["Next"] }), null); // no neutral answer: a person picks
  assertEquals(nextMove({ options: [], buttons: ["Skip trial", "Start free trial"] })?.text, undefined); // a "trial" button is money-adjacent: not pressed
});

Deno.test("welcome: after an answer was chosen only a way forward is pressed, not another answer", () => {
  assertEquals(
    nextMove({
      options: [],
      buttons: ["I'm building a small or personal project", "Start for free", "Chat with us"],
      afterOption: true,
    }),
    { kind: "advance", text: "Start for free" },
  );
  assertEquals(
    nextMove({ options: [], buttons: ["I'm building a small or personal project"], afterOption: true }),
    null,
  );
});

Deno.test("welcome: 'how will you use it' is answered as one person, never as an organization (OpenRouter's first sign-in)", () => {
  const options = [
    "Individual Build side projects, explore models, and prototype ideas",
    "Organization Collaborate with your team and manage usage centrally",
  ];
  assertEquals(nextMove({ options, buttons: ["Back", "Next"] }), { kind: "option", text: options[0] });
  assertEquals(nextMove({ options, buttons: ["Back", "Next"], afterOption: true })?.kind, "option");
  assertEquals(nextMove({ options: [], buttons: ["Back", "Next"], afterOption: true }), {
    kind: "advance",
    text: "Next",
  });
  assertEquals(nextMove({ options: ["Just me", "My company"], buttons: ["Continue"] }), {
    kind: "option",
    text: "Just me",
  });
});

Deno.test("welcome: names go into name fields; one workspace or account name is filled on a setup page only", () => {
  const n = { first: "Jane", last: "Doe" };
  assertEquals(welcomeValues(["firstName", "last_name", "Full name *"], n, "/"), ["Jane", "Doe", "Jane Doe"]);
  assertEquals(welcomeValues(["Workplace name"], n, "/workplace/create"), ["Jane Doe test"]);
  assertEquals(welcomeValues(["Workplace name"], n, "/settings"), [null]);
  assertEquals(welcomeValues(["Account ID", "Company Name (Optional)", "First Name", "Last Name"], n, "/onboarding"), [
    "jane-doe-test",
    null,
    "Jane",
    "Doe",
  ]);
  assertEquals(welcomeValues(["Organization name", "Workspace name"], n, "/onboarding"), [null, null]); // two: a person picks
  assertEquals(
    welcomeValues(
      ["Card number", "API key name", "Team name", "Referral code", "Work email", "Phone"],
      n,
      "/onboarding",
    ),
    [null, null, null, null, null, null],
  );
  assertEquals(welcomeValues(["Account name on card"], n, "/onboarding"), [null]);
});

Deno.test("welcome: 'where did you hear about us' is answered Somewhere else", () => {
  assertEquals(nextMove({ options: [], buttons: ["Google search", "Reddit", "Somewhere else", "Continue"] }), {
    kind: "option",
    text: "Somewhere else",
  });
});

Deno.test("welcome: joining someone's organization is never an answer (PostHog's sign-up form)", () => {
  assertEquals(nextMove({ options: [], buttons: ["Trying to join an existing organization?"] }), null);
});

Deno.test("welcome: an answer that gives up credits is never pressed", async () => {
  const { nextMove } = await import("../../src/playwright/welcome.ts");
  for (
    const b of [
      "Yes, I don't want the $10 in credits anyway!",
      "Skip and give up my free credits",
      "Continue and lose $5",
    ]
  ) {
    const m = nextMove({ options: [], buttons: [b] });
    if (m) throw new Error(`pressed: ${b}`);
    if (nextMove({ options: [b], buttons: ["Continue"] })?.text === b) throw new Error(`chosen: ${b}`);
  }
});

Deno.test("welcome: a form headed Create a workspace gets its one Name filled, whatever the address", () => {
  const n = { first: "Jane", last: "Doe" };
  const at = "/settings/account/security";
  assertEquals(welcomeValues(["name Name", "urlKey URL"], n, at, "Create a workspace"), ["Jane Doe test", null]);
  assertEquals(welcomeValues(["name Name", "urlKey URL"], n, at, "API keys"), [null, null]);
  assertEquals(welcomeValues(["name Name", "keyName Key name", "name Label name"], n, at, "Create a workspace"), [
    null,
    null,
    null,
  ]);
});
