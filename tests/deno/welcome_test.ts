import { assertEquals } from "./_assert.ts";
import { isWaitlist, nextMove, welcomeValues } from "../../src/playwright/welcome.ts";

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
  assertEquals(nextMove({ options: [], buttons: ["Reddit", "Somewhere else", "Continue"] }), {
    kind: "option",
    text: "Somewhere else",
  });
  assertEquals(
    nextMove({ options: ["Reddit", "Google search", "Somewhere else"], buttons: [] })?.text,
    "Google search",
  );
});

Deno.test("welcome: joining someone's organization is never an answer (PostHog's sign-up form)", () => {
  assertEquals(nextMove({ options: [], buttons: ["Trying to join an existing organization?"] }), null);
});

Deno.test("welcome: a waitlist or an access application is recognised, an ordinary welcome form is not", () => {
  const yes: [string, string][] = [
    ["https://app.example.com/waiting_room", "Your company's name Submit"],
    ["https://app.example.com/", "We need more information to approve your account. Submit"],
    ["https://app.example.com/request-access", "Apply"],
    ["https://app.example.com/home", "Join the waitlist"],
    ["https://app.example.com/home", "You're on the waitlist"],
  ];
  for (const [u, t] of yes) assertEquals(isWaitlist(u, t), true, u + " " + t);
  assertEquals(isWaitlist("https://app.example.com/onboarding", "What brings you here? Skip Submit"), false);
  assertEquals(
    isWaitlist("https://app.example.com/welcome", "Create your workspace. Access your API keys. Continue"),
    false,
  );
});

Deno.test("welcome: an experience question takes the beginner answer, and I'm ready is a way forward", () => {
  const options = ["I build and ship projects regularly", "I’m new to development", "I can architect complex projects"];
  assertEquals(nextMove({ options, buttons: [] })?.text, "I’m new to development");
  assertEquals(nextMove({ options: [], buttons: ["Back", "I’m ready to build"], afterOption: true }), {
    kind: "advance",
    text: "I’m ready to build",
  });
});

Deno.test("welcome: asked 'are you sure' after a skip that costs the credits, stay", () => {
  assertEquals(
    nextMove({ options: [], buttons: ["Skip", "Yes, I don't want the $10 in credits anyway!", "No, I'll stay!"] }),
    {
      kind: "skip",
      text: "No, I'll stay!",
    },
  );
});

Deno.test("welcome: asked how the product will be used, the API", () => {
  assertEquals(
    nextMove({
      options: ["Use the MCP Give your AI tools search", "Build with the API Create your own agents"],
      buttons: [],
    })?.text,
    "Build with the API Create your own agents",
  );
});

Deno.test("welcome: a second question on the same screen is answered when nothing leads on yet", () => {
  const buttons = ["Build with the API", "Use the MCP", "Web search tool", "Coding agent"];
  assertEquals(
    nextMove({ options: [], buttons, afterOption: true, chosen: ["Build with the API"] })?.text,
    "Coding agent",
  );
  assertEquals(
    nextMove({ options: [], buttons: [...buttons, "Continue"], afterOption: true, chosen: ["Build with the API"] })
      ?.kind,
    "advance",
  );
  assertEquals(nextMove({ options: [], buttons, afterOption: true }), null);
});

Deno.test("welcome: a keyboard hint or arrow in Continue is still Continue", () => {
  for (const b of ["Continue ⌘ ↵", "Next →", "Get started arrow_forward"]) {
    assertEquals(nextMove({ options: [], buttons: ["Back ESC", b], afterOption: true }), { kind: "advance", text: b });
  }
});

Deno.test("welcome: an organization-creation address is a setup page", async () => {
  const { welcomeValues } = await import("../../src/playwright/welcome.ts");
  const n = { first: "Ada", last: "Lovelace" };
  assertEquals(welcomeValues(["organization name"], n, "/organization/confirm-creation"), ["Ada Lovelace test"]);
  assertEquals(welcomeValues(["organization name"], n, "/organization/members"), [null]);
});

Deno.test("welcome: nothing that makes or removes a key is an answer", () => {
  for (
    const b of [
      "Create personal API key",
      "Generate token",
      "Other keys",
      "Revoke personal token",
      "Delete personal project",
    ]
  ) {
    assertEquals(nextMove({ options: [], buttons: [b] }), null, b);
    assertEquals(nextMove({ options: [b], buttons: [] }), null, b);
  }
});

Deno.test('welcome: "Skip this step" is a skip, ahead of Continue (Cohere)', () => {
  const mv = nextMove({ options: [], buttons: ["Continue", "Back", "Skip this step"] });
  if (mv?.kind !== "skip" || mv.text !== "Skip this step") throw new Error(JSON.stringify(mv));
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

Deno.test("welcome: Skip to console is a skip; Continue to <product> is a way on, Continue to a provider is not", () => {
  const s = nextMove({ options: [], buttons: ["ADD PAYMENT METHOD", "SKIP TO CONSOLE"] });
  if (s?.kind !== "skip" || s.text !== "SKIP TO CONSOLE") throw new Error(JSON.stringify(s));
  if (nextMove({ options: [], buttons: ["Skip to content"] }) !== null) throw new Error("a11y link");
  const c = nextMove({ options: [], buttons: ["Continue to Axiom"], afterOption: true });
  if (c?.kind !== "advance") throw new Error(JSON.stringify(c));
  if (nextMove({ options: [], buttons: ["Continue to GitHub"], afterOption: true }) !== null) {
    throw new Error("provider");
  }
});

Deno.test("a Skip with an arrow drawn in it is still a Skip", () => {
  assertEquals(nextMove({ options: [], buttons: ["Build yourself", "Skip →"] }), { kind: "skip", text: "Skip →" });
});

Deno.test("Finish Set Up ends a setup questionnaire", () => {
  assertEquals(nextMove({ options: [], buttons: ["Sign out", "Finish Set Up"] }), {
    kind: "advance",
    text: "Finish Set Up",
  });
});

Deno.test("a bare keysPage gets the address the key was made on as its list; anything else gets none", async () => {
  const { keysListUrl } = await import("../../tools/pw_get.ts");
  const d = ["doppler.com"], key = "zzqqxx99887766";
  const at = "https://dashboard.doppler.com/workplace/w/projects/p/configs/dev/access";
  assertEquals(keysListUrl(at + "?x=1#y", "https://dashboard.doppler.com/", d, key), at);
  assertEquals(keysListUrl(at, "https://dashboard.doppler.com/tokens", d, key), null);
  assertEquals(keysListUrl("https://elsewhere.test/a", "https://dashboard.doppler.com/", d, key), null);
  assertEquals(keysListUrl(`https://dashboard.doppler.com/k/${key}`, "https://dashboard.doppler.com/", d, key), null);
});
